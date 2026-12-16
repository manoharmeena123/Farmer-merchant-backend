import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Status } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SequenceService } from '../common/services/sequence.service';
import { CryptoService } from '../common/services/crypto.service';
import { AuditService } from '../common/services/audit.service';
import { LedgerService } from '../common/services/ledger.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, moneyNum, round2, sumDecimals } from '../common/utils/money';
import { CreateFarmerDto, FarmerQueryDto, UpdateFarmerDto } from './dto/farmer.dto';
import { AuthUser } from '../common/decorators/auth.decorators';
import { parseDateInput } from '../common/utils/dates';

/** Last instant of the given date (23:59:59.999), used as an inclusive upper bound for date filters. */
function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

@Injectable()
export class FarmersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequence: SequenceService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsHelper,
  ) {}

  private sanitize<T extends Record<string, any>>(farmer: T) {
    if (!farmer) return farmer;
    const { aadhaarEncrypted, bankAccountEncrypted, ...safe } = farmer as any;
    return safe;
  }

  async findAll(user: AuthUser, query: FarmerQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();

    const where: Prisma.FarmerWhereInput = {
      businessId: user.businessId,
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { mobile: { contains: search } },
              { farmerCode: { contains: search, mode: 'insensitive' } },
              { village: { contains: search, mode: 'insensitive' } },
              { district: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const allowedSort = new Set(['createdAt', 'name', 'farmerCode', 'village', 'registrationDate', 'status']);
    const sortBy = allowedSort.has(query.sortBy || '') ? query.sortBy : 'createdAt';
    const sortOrder: Prisma.SortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [total, farmers] = await Promise.all([
      this.prisma.farmer.count({ where }),
      this.prisma.farmer.findMany({
        where,
        orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const ids = farmers.map((f) => f.id);
    const aggByFarmer = new Map<string, { net: Prisma.Decimal; paid: Prisma.Decimal; pending: Prisma.Decimal; qty: Prisma.Decimal; last: Date | null }>();
    const productsByFarmer = new Map<string, Set<string>>();

    if (ids.length) {
      const grouped = await this.prisma.purchase.groupBy({
        by: ['farmerId'],
        where: { businessId: user.businessId, farmerId: { in: ids }, status: 'CONFIRMED' },
        _sum: { netAmount: true, paidAmount: true, remainingAmount: true, totalQuantity: true },
        _max: { transactionDate: true },
      });
      for (const g of grouped) {
        aggByFarmer.set(g.farmerId, {
          net: D(g._sum.netAmount),
          paid: D(g._sum.paidAmount),
          pending: D(g._sum.remainingAmount),
          qty: D(g._sum.totalQuantity),
          last: g._max.transactionDate,
        });
      }
      const items = await this.prisma.purchaseItem.findMany({
        where: { purchase: { businessId: user.businessId, status: 'CONFIRMED', farmerId: { in: ids } } },
        select: { productId: true, purchase: { select: { farmerId: true } } },
      });
      for (const it of items) {
        const set = productsByFarmer.get(it.purchase.farmerId) || new Set<string>();
        set.add(it.productId);
        productsByFarmer.set(it.purchase.farmerId, set);
      }
    }

    const data = farmers.map((farmer) => {
      const agg = aggByFarmer.get(farmer.id);
      return {
        ...this.sanitize(farmer),
        totalProducts: productsByFarmer.get(farmer.id)?.size || 0,
        totalQuantity: moneyNum(agg?.qty || 0),
        totalPurchaseAmount: moneyNum(agg?.net || 0),
        totalPaidAmount: moneyNum(agg?.paid || 0),
        pendingAmount: moneyNum(agg?.pending || 0),
        lastTransactionDate: agg?.last || null,
      };
    });

    return { data, meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  async findOne(user: AuthUser, id: string) {
    const farmer = await this.prisma.farmer.findFirst({ where: { id, businessId: user.businessId } });
    if (!farmer) throw new NotFoundException('Farmer not found');

    const [aggregate, purchases, payments, ledgerEntries, weighmentCount] = await Promise.all([
      this.prisma.purchase.aggregate({
        where: { businessId: user.businessId, farmerId: id, status: 'CONFIRMED' },
        _sum: { grossAmount: true, totalDeductions: true, netAmount: true, paidAmount: true, remainingAmount: true, totalQuantity: true },
        _count: true,
        _max: { transactionDate: true },
      }),
      this.prisma.purchase.findMany({
        where: { businessId: user.businessId, farmerId: id },
        orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
        take: 15,
        include: { items: { include: { product: { select: { id: true, name: true, unit: true } } } }, deductions: true },
      }),
      this.prisma.payment.findMany({
        where: { businessId: user.businessId, farmerId: id },
        orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        take: 15,
        include: { allocations: { include: { purchase: { select: { id: true, purchaseNo: true } } } } },
      }),
      this.prisma.farmerLedger.findMany({
        where: { businessId: user.businessId, farmerId: id },
        orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.weighmentRecord.count({ where: { businessId: user.businessId, farmerId: id } }),
    ]);

    const totalCredit = sumDecimals(ledgerEntries.map((e) => e.credit));
    const totalDebit = sumDecimals(ledgerEntries.map((e) => e.debit));
    const ledgerBalance = round2(totalCredit.minus(totalDebit));
    const advance = ledgerBalance.lt(0) ? ledgerBalance.abs() : D(0);

    const productAgg = new Map<string, { productId: string; name: string; unit: string; quantity: Prisma.Decimal; amount: Prisma.Decimal; count: number }>();
    const profilePurchases = await this.prisma.purchase.findMany({
      where: { businessId: user.businessId, farmerId: id, status: 'CONFIRMED' },
      select: { items: { include: { product: { select: { id: true, name: true, unit: true } } } } },
    });
    for (const p of profilePurchases) {
      for (const it of p.items) {
        const existing = productAgg.get(it.productId) || {
          productId: it.productId, name: it.product.name, unit: it.product.unit, quantity: D(0), amount: D(0), count: 0,
        };
        existing.quantity = existing.quantity.plus(it.quantityQuintal);
        existing.amount = existing.amount.plus(it.grossAmount);
        existing.count += 1;
        productAgg.set(it.productId, existing);
      }
    }

    return {
      ...this.sanitize(farmer),
      financialSummary: {
        totalPurchases: aggregate._count,
        totalQuantity: moneyNum(aggregate._sum.totalQuantity || 0),
        totalGrossAmount: moneyNum(aggregate._sum.grossAmount || 0),
        totalDeductions: moneyNum(aggregate._sum.totalDeductions || 0),
        totalPurchaseAmount: moneyNum(aggregate._sum.netAmount || 0),
        totalPaidAmount: moneyNum(aggregate._sum.paidAmount || 0),
        totalPendingAmount: moneyNum(aggregate._sum.remainingAmount || 0),
        totalAdvanceReceived: moneyNum(advance),
        currentBalance: moneyNum(ledgerBalance),
        totalCredit: moneyNum(totalCredit),
        totalDebit: moneyNum(totalDebit),
        lastTransactionDate: aggregate._max.transactionDate || null,
        weighmentCount,
      },
      productSummary: Array.from(productAgg.values()).map((p) => ({
        ...p,
        quantity: moneyNum(p.quantity),
        amount: moneyNum(p.amount),
      })),
      recentPurchases: purchases,
      recentPayments: payments,
    };
  }

  async create(user: AuthUser, dto: CreateFarmerDto) {
    const opening = round2(dto.openingBalance || 0);
    const registrationDate = parseDateInput(dto.registrationDate) || new Date();

    const created = await this.prisma.$transaction(async (tx) => {
      const farmerCode = await this.sequence.nextFarmerCode(user.businessId, tx);
      const aadhaar = this.crypto.protectAadhaar(dto.aadhaarNumber);
      const account = this.crypto.protectAccount(dto.bankAccountNumber);

      const farmer = await tx.farmer.create({
        data: {
          businessId: user.businessId,
          farmerCode,
          name: dto.name.trim(),
          fatherName: dto.fatherName?.trim() || null,
          mobile: dto.mobile.trim(),
          altMobile: dto.altMobile?.trim() || null,
          village: dto.village.trim(),
          postOffice: dto.postOffice || null,
          tehsil: dto.tehsil || null,
          district: dto.district || null,
          state: dto.state || null,
          pinCode: dto.pinCode || null,
          fullAddress: dto.fullAddress || null,
          ...aadhaar,
          bankAccountName: dto.bankAccountName || null,
          ...account,
          ifscCode: dto.ifscCode ? dto.ifscCode.toUpperCase() : null,
          bankName: dto.bankName || null,
          photoUrl: dto.photoUrl || null,
          notes: dto.notes || null,
          registrationDate,
          openingBalance: opening,
          status: dto.status || Status.ACTIVE,
        },
      });

      if (!opening.isZero()) {
        await this.ledger.addFarmerEntry(tx, {
          businessId: user.businessId,
          farmerId: farmer.id,
          transactionDate: registrationDate,
          type: 'OPENING',
          referenceType: 'FARMER',
          referenceId: farmer.id,
          description: opening.gt(0) ? 'Opening balance payable' : 'Opening advance paid',
          credit: opening.gt(0) ? opening : 0,
          debit: opening.lt(0) ? opening.abs() : 0,
          createdById: user.id,
        });
      }

      await this.audit.log(
        {
          businessId: user.businessId,
          userId: user.id,
          action: 'CREATE',
          entity: 'Farmer',
          entityId: farmer.id,
          description: `Registered farmer ${farmer.name} (${farmer.farmerCode})`,
          newValues: { farmerCode: farmer.farmerCode, name: farmer.name, mobile: farmer.mobile, village: farmer.village },
        },
        tx,
      );
      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: 'New farmer registered',
          message: `${farmer.name} (${farmer.farmerCode}) from ${farmer.village} was added.`,
          type: 'TRANSACTION',
          link: `/farmers/${farmer.id}`,
        },
        tx,
      );
      return farmer;
    });

    return this.sanitize(created);
  }

  async update(user: AuthUser, id: string, dto: UpdateFarmerDto) {
    const existing = await this.prisma.farmer.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Farmer not found');

    const data = this.buildFarmerUpdate(dto);

    const updated = await this.prisma.$transaction(async (tx) => {
      const farmer = await tx.farmer.update({ where: { id }, data });
      await this.audit.log(
        {
          businessId: user.businessId,
          userId: user.id,
          action: 'UPDATE',
          entity: 'Farmer',
          entityId: id,
          description: `Updated farmer ${farmer.name} (${farmer.farmerCode})`,
          oldValues: { name: existing.name, mobile: existing.mobile, village: existing.village, status: existing.status },
          newValues: { name: farmer.name, mobile: farmer.mobile, village: farmer.village, status: farmer.status },
        },
        tx,
      );
      return farmer;
    });

    return this.sanitize(updated);
  }

  /** Maps the editable DTO fields (incl. encrypted Aadhaar/bank values) to Prisma update data. */
  private buildFarmerUpdate(dto: UpdateFarmerDto): Prisma.FarmerUpdateInput {
    const data: Prisma.FarmerUpdateInput = {};
    const stringFields: (keyof UpdateFarmerDto)[] = [
      'name', 'fatherName', 'mobile', 'altMobile', 'village', 'postOffice', 'tehsil', 'district', 'state',
      'pinCode', 'fullAddress', 'bankAccountName', 'ifscCode', 'bankName', 'photoUrl', 'notes',
    ];
    for (const field of stringFields) {
      const value = (dto as any)[field];
      if (value !== undefined) (data as any)[field] = typeof value === 'string' ? value.trim() || null : value;
    }
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.mobile !== undefined) data.mobile = dto.mobile.trim();
    if (dto.village !== undefined) data.village = dto.village.trim();
    if (dto.ifscCode !== undefined && dto.ifscCode) data.ifscCode = dto.ifscCode.toUpperCase();
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.registrationDate !== undefined) {
      const d = parseDateInput(dto.registrationDate);
      if (d) data.registrationDate = d;
    }
    this.applySensitiveFields(data, 'aadhaarNumber', dto.aadhaarNumber, (v) => this.crypto.protectAadhaar(v));
    this.applySensitiveFields(data, 'bankAccountNumber', dto.bankAccountNumber, (v) => this.crypto.protectAccount(v));
    return data;
  }

  /** Stores a sensitive value encrypted + masked, or clears both columns when the value was emptied. */
  private applySensitiveFields(
    data: Prisma.FarmerUpdateInput,
    field: 'aadhaarNumber' | 'bankAccountNumber',
    value: string | undefined,
    protect: (v: string) => Record<string, unknown>,
  ) {
    if (value === undefined) return;
    if (!value) {
      data[field === 'aadhaarNumber' ? 'aadhaarEncrypted' : 'bankAccountEncrypted'] = null;
      data[field === 'aadhaarNumber' ? 'aadhaarMasked' : 'bankAccountMasked'] = null;
      return;
    }
    Object.assign(data, protect(value));
  }

  async deactivate(user: AuthUser, id: string) {
    const farmer = await this.prisma.farmer.findFirst({ where: { id, businessId: user.businessId } });
    if (!farmer) throw new NotFoundException('Farmer not found');
    await this.prisma.farmer.update({ where: { id }, data: { status: Status.INACTIVE } });
    await this.audit.log({
      businessId: user.businessId,
      userId: user.id,
      action: 'DEACTIVATE',
      entity: 'Farmer',
      entityId: id,
      description: `Deactivated farmer ${farmer.name} (${farmer.farmerCode})`,
    });
    return { message: 'Farmer marked inactive' };
  }

  async getLedger(user: AuthUser, id: string, from?: string, to?: string) {
    const farmer = await this.prisma.farmer.findFirst({ where: { id, businessId: user.businessId } });
    if (!farmer) throw new NotFoundException('Farmer not found');

    const all = await this.prisma.farmerLedger.findMany({
      where: { businessId: user.businessId, farmerId: id },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const fromDate = from ? parseDateInput(from) : undefined;
    const toDate = to ? parseDateInput(to) : undefined;
    const endOfTo = toDate ? endOfDay(toDate) : undefined;

    let openingBalance = D(0);
    const entries: typeof all = [];
    for (const entry of all) {
      if (fromDate && entry.transactionDate < fromDate) {
        openingBalance = openingBalance.plus(entry.credit).minus(entry.debit);
        continue;
      }
      if (endOfTo && entry.transactionDate > endOfTo) continue;
      entries.push(entry);
    }
    openingBalance = round2(openingBalance);

    const filteredCredit = sumDecimals(entries.map((e) => e.credit));
    const filteredDebit = sumDecimals(entries.map((e) => e.debit));
    const closingBalance = round2(openingBalance.plus(filteredCredit).minus(filteredDebit));

    return {
      farmer: this.sanitize(farmer),
      openingBalance: moneyNum(openingBalance),
      totalCredit: moneyNum(filteredCredit),
      totalDebit: moneyNum(filteredDebit),
      closingBalance: moneyNum(closingBalance),
      entries: entries.map((e) => ({
        ...e,
        debit: moneyNum(e.debit),
        credit: moneyNum(e.credit),
        runningBalance: moneyNum(e.runningBalance),
      })),
    };
  }

  async getPayments(user: AuthUser, id: string) {
    const farmer = await this.prisma.farmer.findFirst({ where: { id, businessId: user.businessId } });
    if (!farmer) throw new NotFoundException('Farmer not found');
    const payments = await this.prisma.payment.findMany({
      where: { businessId: user.businessId, farmerId: id },
      orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
      include: { allocations: { include: { purchase: { select: { id: true, purchaseNo: true } } } } },
    });
    return { data: payments };
  }

  /** Used by dashboard search and other modules for quick farmer lookup. */
  async options(user: AuthUser, search?: string) {
    const s = search?.trim();
    const rows = await this.prisma.farmer.findMany({
      where: {
        businessId: user.businessId,
        status: Status.ACTIVE,
        ...(s
          ? {
              OR: [
                { name: { contains: s, mode: 'insensitive' } },
                { mobile: { contains: s } },
                { farmerCode: { contains: s, mode: 'insensitive' } },
                { village: { contains: s, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 30,
      select: { id: true, farmerCode: true, name: true, mobile: true, village: true, district: true, status: true },
    });
    return { data: rows };
  }
}
