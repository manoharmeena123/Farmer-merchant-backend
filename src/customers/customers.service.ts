import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Status } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SequenceService } from '../common/services/sequence.service';
import { AuditService } from '../common/services/audit.service';
import { LedgerService } from '../common/services/ledger.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, moneyNum, round2, sumDecimals } from '../common/utils/money';
import { parseDateInput } from '../common/utils/dates';
import { AuthUser } from '../common/decorators/auth.decorators';
import { CreateCustomerDto, CustomerQueryDto, UpdateCustomerDto } from './dto/customer.dto';

/** Last instant of the given date (23:59:59.999), used as an inclusive upper bound for date filters. */
function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequence: SequenceService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsHelper,
  ) {}

  async findAll(user: AuthUser, query: CustomerQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.CustomerWhereInput = {
      businessId: user.businessId,
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { businessName: { contains: search, mode: 'insensitive' } },
              { contactPerson: { contains: search, mode: 'insensitive' } },
              { mobile: { contains: search } },
              { customerCode: { contains: search, mode: 'insensitive' } },
              { villageCity: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const allowedSort = new Set(['createdAt', 'businessName', 'customerCode', 'villageCity', 'status']);
    const sortBy = allowedSort.has(query.sortBy || '') ? query.sortBy : 'createdAt';
    const sortOrder: Prisma.SortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [total, customers] = await Promise.all([
      this.prisma.customer.count({ where }),
      this.prisma.customer.findMany({
        where,
        orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    const ids = customers.map((c) => c.id);

    const salesAgg = new Map<string, { net: Prisma.Decimal; received: Prisma.Decimal; outstanding: Prisma.Decimal; qty: Prisma.Decimal; last: Date | null; count: number }>();
    const ledgerAgg = new Map<string, { debit: Prisma.Decimal; credit: Prisma.Decimal }>();
    if (ids.length) {
      const grouped = await this.prisma.sale.groupBy({
        by: ['customerId'],
        where: { businessId: user.businessId, customerId: { in: ids }, status: 'CONFIRMED' },
        _sum: { netAmount: true, receivedAmount: true, remainingAmount: true, totalQuantity: true },
        _max: { saleDate: true },
        _count: true,
      });
      for (const g of grouped) {
        salesAgg.set(g.customerId, {
          net: D(g._sum.netAmount), received: D(g._sum.receivedAmount), outstanding: D(g._sum.remainingAmount),
          qty: D(g._sum.totalQuantity), last: g._max.saleDate, count: g._count,
        });
      }
      const ledgers = await this.prisma.customerLedger.groupBy({
        by: ['customerId'],
        where: { businessId: user.businessId, customerId: { in: ids } },
        _sum: { debit: true, credit: true },
      });
      for (const l of ledgers) ledgerAgg.set(l.customerId, { debit: D(l._sum.debit), credit: D(l._sum.credit) });
    }

    const data = customers.map((c) => {
      const s = salesAgg.get(c.id);
      const l = ledgerAgg.get(c.id);
      const balance = l ? round2(l.debit.minus(l.credit)) : D(0);
      return {
        ...c,
        totalSalesCount: s?.count || 0,
        totalQuantity: moneyNum(s?.qty || 0),
        totalSalesAmount: moneyNum(s?.net || 0),
        totalReceivedAmount: moneyNum(s?.received || 0),
        outstandingAmount: moneyNum(s?.outstanding || 0),
        currentBalance: moneyNum(balance),
        advanceAmount: balance.lt(0) ? moneyNum(balance.abs()) : 0,
        lastSaleDate: s?.last || null,
      };
    });

    return { data, meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  async findOne(user: AuthUser, id: string) {
    const customer = await this.prisma.customer.findFirst({ where: { id, businessId: user.businessId } });
    if (!customer) throw new NotFoundException('Customer not found');

    const [aggregate, sales, payments, ledgerEntries] = await Promise.all([
      this.prisma.sale.aggregate({
        where: { businessId: user.businessId, customerId: id, status: 'CONFIRMED' },
        _sum: { grossAmount: true, totalCharges: true, netAmount: true, receivedAmount: true, remainingAmount: true, totalQuantity: true },
        _count: true,
        _max: { saleDate: true },
      }),
      this.prisma.sale.findMany({
        where: { businessId: user.businessId, customerId: id },
        orderBy: [{ saleDate: 'desc' }, { createdAt: 'desc' }],
        take: 15,
        include: { items: { include: { product: { select: { id: true, name: true, unit: true } } } } },
      }),
      this.prisma.payment.findMany({
        where: { businessId: user.businessId, customerId: id },
        orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        take: 15,
        include: { allocations: { include: { sale: { select: { id: true, invoiceNo: true } } } } },
      }),
      this.prisma.customerLedger.findMany({
        where: { businessId: user.businessId, customerId: id },
        orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);

    const totalDebit = sumDecimals(ledgerEntries.map((e) => e.debit));
    const totalCredit = sumDecimals(ledgerEntries.map((e) => e.credit));
    const balance = round2(totalDebit.minus(totalCredit));

    const productAgg = new Map<string, { productId: string; name: string; unit: string; quantity: Prisma.Decimal; amount: Prisma.Decimal; count: number }>();
    const profileSales = await this.prisma.sale.findMany({
      where: { businessId: user.businessId, customerId: id, status: 'CONFIRMED' },
      select: { items: { include: { product: { select: { id: true, name: true, unit: true } } } } },
    });
    for (const s of profileSales) {
      for (const it of s.items) {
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
      ...customer,
      financialSummary: {
        totalSalesCount: aggregate._count,
        totalQuantity: moneyNum(aggregate._sum.totalQuantity || 0),
        totalGrossSales: moneyNum(aggregate._sum.grossAmount || 0),
        totalCharges: moneyNum(aggregate._sum.totalCharges || 0),
        totalSalesAmount: moneyNum(aggregate._sum.netAmount || 0),
        totalReceivedAmount: moneyNum(aggregate._sum.receivedAmount || 0),
        totalOutstandingAmount: moneyNum(aggregate._sum.remainingAmount || 0),
        totalAdvanceReceived: balance.lt(0) ? moneyNum(balance.abs()) : 0,
        currentBalance: moneyNum(balance),
        totalDebit: moneyNum(totalDebit),
        totalCredit: moneyNum(totalCredit),
        lastSaleDate: aggregate._max.saleDate || null,
      },
      productSummary: Array.from(productAgg.values()).map((p) => ({
        ...p, quantity: moneyNum(p.quantity), amount: moneyNum(p.amount),
      })),
      recentSales: sales,
      recentPayments: payments,
    };
  }

  async create(user: AuthUser, dto: CreateCustomerDto) {
    const opening = round2(dto.openingBalance || 0);
    const created = await this.prisma.$transaction(async (tx) => {
      const customerCode = await this.sequence.nextCustomerCode(user.businessId, tx);
      const customer = await tx.customer.create({
        data: {
          businessId: user.businessId,
          customerCode,
          businessName: dto.businessName.trim(),
          contactPerson: dto.contactPerson?.trim() || null,
          mobile: dto.mobile.trim(),
          altMobile: dto.altMobile?.trim() || null,
          address: dto.address || null,
          villageCity: dto.villageCity || null,
          district: dto.district || null,
          gstNumber: dto.gstNumber ? dto.gstNumber.toUpperCase() : null,
          panNumber: dto.panNumber ? dto.panNumber.toUpperCase() : null,
          openingBalance: opening,
          notes: dto.notes || null,
          status: dto.status || Status.ACTIVE,
        },
      });

      if (!opening.isZero()) {
        await this.ledger.addCustomerEntry(tx, {
          businessId: user.businessId,
          customerId: customer.id,
          transactionDate: new Date(),
          type: 'OPENING',
          referenceType: 'CUSTOMER',
          referenceId: customer.id,
          description: opening.gt(0) ? 'Opening balance receivable' : 'Opening advance received',
          debit: opening.gt(0) ? opening : 0,
          credit: opening.lt(0) ? opening.abs() : 0,
          createdById: user.id,
        });
      }

      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CREATE', entity: 'Customer', entityId: customer.id,
          description: `Added customer ${customer.businessName} (${customer.customerCode})`,
          newValues: { customerCode, businessName: customer.businessName, mobile: customer.mobile },
        },
        tx,
      );
      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: 'New customer added',
          message: `${customer.businessName} (${customer.customerCode}) was added as a customer / trader.`,
          type: 'TRANSACTION',
          link: `/customers/${customer.id}`,
        },
        tx,
      );
      return customer;
    });
    return created;
  }

  /** Maps the editable DTO fields to Prisma update data, trimming/normalising values. */
  private buildUpdateData(dto: UpdateCustomerDto): Prisma.CustomerUpdateInput {
    const data: Prisma.CustomerUpdateInput = {};
    const fields: (keyof UpdateCustomerDto)[] = [
      'businessName', 'contactPerson', 'mobile', 'altMobile', 'address', 'villageCity', 'district',
      'gstNumber', 'panNumber', 'notes',
    ];
    for (const f of fields) {
      const v = (dto as any)[f];
      if (v !== undefined) (data as any)[f] = typeof v === 'string' ? v.trim() || null : v;
    }
    if (dto.businessName !== undefined) data.businessName = dto.businessName.trim();
    if (dto.mobile !== undefined) data.mobile = dto.mobile.trim();
    if (dto.gstNumber !== undefined) data.gstNumber = dto.gstNumber ? dto.gstNumber.toUpperCase() : null;
    if (dto.panNumber !== undefined) data.panNumber = dto.panNumber ? dto.panNumber.toUpperCase() : null;
    if (dto.status !== undefined) data.status = dto.status;
    return data;
  }

  async update(user: AuthUser, id: string, dto: UpdateCustomerDto) {
    const existing = await this.prisma.customer.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Customer not found');
    const data = this.buildUpdateData(dto);

    const updated = await this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.update({ where: { id }, data });
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'UPDATE', entity: 'Customer', entityId: id,
          description: `Updated customer ${customer.businessName} (${customer.customerCode})`,
          oldValues: { businessName: existing.businessName, mobile: existing.mobile, status: existing.status },
          newValues: { businessName: customer.businessName, mobile: customer.mobile, status: customer.status },
        },
        tx,
      );
      return customer;
    });
    return updated;
  }

  async deactivate(user: AuthUser, id: string) {
    const customer = await this.prisma.customer.findFirst({ where: { id, businessId: user.businessId } });
    if (!customer) throw new NotFoundException('Customer not found');
    await this.prisma.customer.update({ where: { id }, data: { status: Status.INACTIVE } });
    await this.audit.log({
      businessId: user.businessId, userId: user.id, action: 'DEACTIVATE', entity: 'Customer', entityId: id,
      description: `Deactivated customer ${customer.businessName} (${customer.customerCode})`,
    });
    return { message: 'Customer marked inactive' };
  }

  async getLedger(user: AuthUser, id: string, from?: string, to?: string) {
    const customer = await this.prisma.customer.findFirst({ where: { id, businessId: user.businessId } });
    if (!customer) throw new NotFoundException('Customer not found');
    const all = await this.prisma.customerLedger.findMany({
      where: { businessId: user.businessId, customerId: id },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const fromDate = from ? parseDateInput(from) : undefined;
    const toDate = to ? parseDateInput(to) : undefined;
    const endOfTo = toDate ? endOfDay(toDate) : undefined;

    let openingBalance = D(0);
    const entries: typeof all = [];
    for (const entry of all) {
      if (fromDate && entry.transactionDate < fromDate) {
        openingBalance = openingBalance.plus(entry.debit).minus(entry.credit);
        continue;
      }
      if (endOfTo && entry.transactionDate > endOfTo) continue;
      entries.push(entry);
    }
    openingBalance = round2(openingBalance);
    const totalDebit = sumDecimals(entries.map((e) => e.debit));
    const totalCredit = sumDecimals(entries.map((e) => e.credit));
    const closingBalance = round2(openingBalance.plus(totalDebit).minus(totalCredit));

    return {
      customer,
      openingBalance: moneyNum(openingBalance),
      totalDebit: moneyNum(totalDebit),
      totalCredit: moneyNum(totalCredit),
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
    const customer = await this.prisma.customer.findFirst({ where: { id, businessId: user.businessId } });
    if (!customer) throw new NotFoundException('Customer not found');
    const payments = await this.prisma.payment.findMany({
      where: { businessId: user.businessId, customerId: id },
      orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
      include: { allocations: { include: { sale: { select: { id: true, invoiceNo: true } } } } },
    });
    return { data: payments };
  }

  async options(user: AuthUser, search?: string) {
    const s = search?.trim();
    const rows = await this.prisma.customer.findMany({
      where: {
        businessId: user.businessId,
        status: Status.ACTIVE,
        ...(s
          ? {
              OR: [
                { businessName: { contains: s, mode: 'insensitive' } },
                { contactPerson: { contains: s, mode: 'insensitive' } },
                { mobile: { contains: s } },
                { customerCode: { contains: s, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { businessName: 'asc' },
      take: 30,
      select: { id: true, customerCode: true, businessName: true, contactPerson: true, mobile: true, villageCity: true, status: true },
    });
    return { data: rows };
  }
}
