import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CalculationType, DeductionType, PaymentMode, PaymentStatus, Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SequenceService } from '../common/services/sequence.service';
import { LedgerService } from '../common/services/ledger.service';
import { StockLedgerService } from '../common/services/stock-ledger.service';
import { AuditService } from '../common/services/audit.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, computeChargeAmount, round2, round3 } from '../common/utils/money';
import { endOfDay, parseDateInput, startOfDay } from '../common/utils/dates';
import { AuthUser } from '../common/decorators/auth.decorators';
import {
  CancelTransactionDto, CreatePurchaseDto, PurchaseDeductionDto, PurchaseItemDto, PurchaseQueryDto, UpdatePurchaseDto,
} from './dto/purchase.dto';

const CHARGE_LABELS: Record<string, string> = {
  COMMISSION: 'Commission',
  MANDI_FEE: 'Mandi Fee',
  LABOUR: 'Labour Charges',
  WEIGHMENT: 'Weighment Charges',
  TRANSPORTATION: 'Transportation Charges',
  CLEANING: 'Cleaning Charges',
  OTHER: 'Other Charges',
};

type PurchaseItemCalcRow = { productId: string; quantityQuintal: Prisma.Decimal; grossAmount: Prisma.Decimal };

type PurchaseItemRow = PurchaseItemCalcRow & {
  variety: string | null;
  grade: string | null;
  ratePerQuintal: Prisma.Decimal;
  bagCount: number;
  netWeightKg: Prisma.Decimal | null;
};

type PurchaseDeductionRow = { type: DeductionType; label: string; calculationType: CalculationType; value: Prisma.Decimal };

/** Maps a stored purchase item back to the editable DTO shape. */
function purchaseItemToDto(it: PurchaseItemRow): PurchaseItemDto {
  return {
    productId: it.productId,
    variety: it.variety || undefined,
    grade: it.grade || undefined,
    quantityQuintal: Number(it.quantityQuintal),
    ratePerQuintal: Number(it.ratePerQuintal),
    bagCount: it.bagCount,
    netWeightKg: it.netWeightKg !== null ? Number(it.netWeightKg) : undefined,
  };
}

/** Maps a stored deduction back to the editable DTO shape. */
function purchaseDeductionToDto(d: PurchaseDeductionRow): PurchaseDeductionDto {
  return { type: d.type, label: d.label || undefined, calculationType: d.calculationType, value: Number(d.value) };
}

/** Groups purchase item rows into per-product quantity and gross amount totals. */
function productTotals(rows: PurchaseItemCalcRow[]): Map<string, { qty: Prisma.Decimal; amount: Prisma.Decimal }> {
  const totals = new Map<string, { qty: Prisma.Decimal; amount: Prisma.Decimal }>();
  for (const row of rows) {
    const cur = totals.get(row.productId) || { qty: D(0), amount: D(0) };
    cur.qty = cur.qty.plus(row.quantityQuintal);
    cur.amount = cur.amount.plus(row.grossAmount);
    totals.set(row.productId, cur);
  }
  return totals;
}

/** Optional text edit: an omitted value keeps what is stored, a blank one clears it. */
function editedText(incoming: string | null | undefined, stored: string | null): string | null {
  if (incoming === undefined) return stored;
  if (incoming === null) return null;
  return incoming.trim() || null;
}

interface CalcResult {
  items: Array<{
    productId: string; variety: string | null; grade: string | null; quantityQuintal: Prisma.Decimal;
    ratePerQuintal: Prisma.Decimal; grossAmount: Prisma.Decimal; bagCount: number; netWeightKg: Prisma.Decimal | null;
  }>;
  deductions: Array<{
    type: DeductionType; label: string; calculationType: CalculationType; value: Prisma.Decimal; amount: Prisma.Decimal;
  }>;
  grossAmount: Prisma.Decimal;
  totalDeductions: Prisma.Decimal;
  netAmount: Prisma.Decimal;
  totalQuantity: Prisma.Decimal;
  totalBags: number;
}

@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequence: SequenceService,
    private readonly ledger: LedgerService,
    private readonly stock: StockLedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsHelper,
  ) {}

  // ------------------------- Helpers -------------------------

  private paymentStatusFor(net: Prisma.Decimal, paid: Prisma.Decimal): PaymentStatus {
    if (net.lte(0) || paid.gte(net)) return 'PAID';
    if (paid.gt(0)) return 'PARTIALLY_PAID';
    return 'PENDING';
  }

  calculate(items: PurchaseItemDto[], deductions: PurchaseDeductionDto[] = []): CalcResult {
    if (!items?.length) throw new BadRequestException('Add at least one product');
    let grossAmount = D(0);
    let totalQuantity = D(0);
    let totalBags = 0;

    const calcItems = items.map((item) => {
      const qty = round3(item.quantityQuintal);
      const rate = round2(item.ratePerQuintal);
      if (qty.lte(0)) throw new BadRequestException('Item quantity must be greater than zero');
      if (rate.lt(0)) throw new BadRequestException('Item rate cannot be negative');
      const amount = round2(qty.mul(rate));
      const bags = Math.max(0, Math.trunc(Number(item.bagCount) || 0));
      grossAmount = grossAmount.plus(amount);
      totalQuantity = totalQuantity.plus(qty);
      totalBags += bags;
      return {
        productId: item.productId,
        variety: item.variety?.trim() || null,
        grade: item.grade?.trim() || null,
        quantityQuintal: qty,
        ratePerQuintal: rate,
        grossAmount: amount,
        bagCount: bags,
        netWeightKg: item.netWeightKg !== undefined && item.netWeightKg !== null ? round3(item.netWeightKg) : null,
      };
    });
    grossAmount = round2(grossAmount);
    totalQuantity = round3(totalQuantity);

    let totalDeductions = D(0);
    const calcDeductions = (deductions || []).map((ded) => {
      const calculationType: CalculationType = ded.calculationType || 'FIXED';
      const rawValue = ded.value ?? ded.amount ?? 0;
      const amount = computeChargeAmount(calculationType, rawValue, grossAmount, totalQuantity, totalBags);
      if (amount.lt(0)) throw new BadRequestException('Deduction amount cannot be negative');
      totalDeductions = totalDeductions.plus(amount);
      return {
        type: ded.type,
        label: ded.label?.trim() || CHARGE_LABELS[ded.type] || 'Charge',
        calculationType,
        value: round2(rawValue),
        amount,
      };
    });
    totalDeductions = round2(totalDeductions);
    const netAmount = round2(grossAmount.minus(totalDeductions));
    if (netAmount.lt(0)) throw new BadRequestException('Total deductions cannot exceed the gross purchase amount');

    return {
      items: calcItems,
      deductions: calcDeductions,
      grossAmount,
      totalDeductions,
      netAmount,
      totalQuantity,
      totalBags,
    };
  }

  private async assertProducts(businessId: string, items: { productId: string }[]) {
    const ids = Array.from(new Set(items.map((i) => i.productId)));
    const products = await this.prisma.product.findMany({ where: { businessId, id: { in: ids } }, select: { id: true } });
    if (products.length !== ids.length) throw new BadRequestException('One or more selected products are invalid');
  }

  private async assertFarmer(businessId: string, farmerId: string) {
    const farmer = await this.prisma.farmer.findFirst({ where: { id: farmerId, businessId } });
    if (!farmer) throw new BadRequestException('Invalid farmer');
    return farmer;
  }

  private async validateWeighments(
    tx: Prisma.TransactionClient,
    businessId: string,
    farmerId: string,
    ids: string[] | undefined,
    currentPurchaseId?: string,
  ): Promise<string[]> {
    const unique = Array.from(new Set((ids || []).filter(Boolean)));
    if (!unique.length) return [];
    const records = await tx.weighmentRecord.findMany({
      where: { businessId, id: { in: unique } },
      select: { id: true, farmerId: true, purchaseId: true, slipNumber: true },
    });
    if (records.length !== unique.length) throw new BadRequestException('One or more weighment records are invalid');
    for (const rec of records) {
      if (rec.farmerId !== farmerId) throw new BadRequestException(`Weighment ${rec.slipNumber} belongs to a different farmer`);
      if (rec.purchaseId && rec.purchaseId !== currentPurchaseId) {
        throw new BadRequestException(`Weighment ${rec.slipNumber} is already linked to another purchase`);
      }
    }
    return unique;
  }

  private async syncWeighments(
    tx: Prisma.TransactionClient,
    businessId: string,
    purchaseId: string,
    farmerId: string,
    ids: string[] | undefined,
  ) {
    const validIds = await this.validateWeighments(tx, businessId, farmerId, ids, purchaseId);
    await tx.weighmentRecord.updateMany({ where: { businessId, purchaseId }, data: { purchaseId: null } });
    if (validIds.length) {
      await tx.weighmentRecord.updateMany({ where: { businessId, id: { in: validIds } }, data: { purchaseId } });
    }
  }

  private async createInitialPayment(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    purchase: { id: string; purchaseNo: string; farmerId: string; netAmount: Prisma.Decimal; transactionDate: Date },
    input: { farmerName: string; amountPaid: number; mode: PaymentMode; paymentDate: Date; reference?: string },
  ) {
    const { farmerName, amountPaid, mode, paymentDate, reference } = input;
    const amount = round2(amountPaid);
    if (amount.lte(0)) return null;
    const net = D(purchase.netAmount);
    const allocated = amount.gt(net) ? net : amount;
    const isAdvance = amount.gt(net);
    const business = await tx.business.findUnique({ where: { id: user.businessId } });

    const paymentNo = await this.sequence.nextCode(user.businessId, 'payment', business?.receiptPrefix || 'RCPT', tx, 5);
    const payment = await tx.payment.create({
      data: {
        businessId: user.businessId,
        paymentNo,
        direction: 'FARMER_PAYMENT',
        farmerId: purchase.farmerId,
        amount,
        paymentMode: mode,
        paymentDate,
        referenceNumber: reference?.trim() || null,
        notes: `Payment against purchase ${purchase.purchaseNo}`,
        status: 'CONFIRMED',
        isAdvance,
        createdById: user.id,
      },
    });
    if (allocated.gt(0)) {
      await tx.paymentAllocation.create({ data: { paymentId: payment.id, purchaseId: purchase.id, amount: round2(allocated) } });
    }
    const remaining = round2(net.minus(allocated));
    await tx.purchase.update({
      where: { id: purchase.id },
      data: { paidAmount: round2(allocated), remainingAmount: remaining, paymentStatus: this.paymentStatusFor(net, allocated) },
    });
    await this.ledger.addFarmerEntry(tx, {
      businessId: user.businessId,
      farmerId: purchase.farmerId,
      transactionDate: paymentDate,
      type: 'PAYMENT',
      referenceType: 'PAYMENT',
      referenceId: payment.id,
      description: `Payment ${paymentNo} to ${farmerName} (${mode})`,
      debit: amount,
      createdById: user.id,
    });
    await this.audit.log(
      {
        businessId: user.businessId, userId: user.id, action: 'CREATE', entity: 'Payment', entityId: payment.id,
        description: `Payment ${paymentNo} of ₹${amount.toString()} recorded for ${farmerName}`,
        newValues: { paymentNo, amount: amount.toString(), mode, purchaseId: purchase.id },
      },
      tx,
    );
    await this.notifications.notify(
      {
        businessId: user.businessId,
        title: 'Payment made to farmer',
        message: `₹${amount.toString()} paid to ${farmerName} via ${mode} against ${purchase.purchaseNo}.`,
        type: 'PURCHASE',
        link: `/payments/${payment.id}`,
      },
      tx,
    );
    return payment;
  }

  private async updateConfirmedLedgerEntry(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    purchaseId: string,
    farmerId: string,
    transactionDate: Date,
    netAmount: Prisma.Decimal,
    description: string,
  ) {
    const existing = await tx.farmerLedger.findFirst({
      where: { businessId: user.businessId, referenceType: 'PURCHASE', referenceId: purchaseId, type: 'PURCHASE' },
    });
    if (existing) {
      await tx.farmerLedger.update({
        where: { id: existing.id },
        data: { transactionDate, credit: round2(netAmount), debit: 0, description },
      });
    } else {
      await tx.farmerLedger.create({
        data: {
          businessId: user.businessId, farmerId, transactionDate, type: 'PURCHASE', referenceType: 'PURCHASE',
          referenceId: purchaseId, description, credit: round2(netAmount), debit: 0, createdById: user.id,
        },
      });
    }
    await this.ledger.recalcFarmerLedger(tx, user.businessId, farmerId);
  }

  /** Re-apply existing payment allocations after a purchase amount changes. Returns total paid. */
  private async rebalanceAllocations(tx: Prisma.TransactionClient, purchaseId: string, netAmount: Prisma.Decimal) {
    const allocations = await tx.paymentAllocation.findMany({
      where: { purchaseId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    let cap = D(netAmount);
    let paid = D(0);
    const affectedPayments = new Set<string>();

    for (const alloc of allocations) {
      const amt = D(alloc.amount);
      let keep = D(0);
      if (cap.gt(0)) keep = amt.lte(cap) ? amt : cap;
      keep = round2(keep);
      if (!keep.eq(amt)) {
        affectedPayments.add(alloc.paymentId);
        if (keep.lte(0)) await tx.paymentAllocation.delete({ where: { id: alloc.id } });
        else await tx.paymentAllocation.update({ where: { id: alloc.id }, data: { amount: keep } });
      }
      paid = paid.plus(keep);
      cap = cap.minus(keep);
    }

    for (const paymentId of affectedPayments) {
      const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { allocations: true } });
      if (!payment) continue;
      const totalAllocated = payment.allocations.reduce((acc, a) => acc.plus(D(a.amount)), D(0));
      await tx.payment.update({
        where: { id: paymentId },
        data: { isAdvance: totalAllocated.lt(D(payment.amount)) },
      });
    }

    return round2(paid);
  }

  // ------------------------- Queries -------------------------

  async findAll(user: AuthUser, query: PurchaseQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.PurchaseWhereInput = {
      businessId: user.businessId,
      ...(query.farmerId ? { farmerId: query.farmerId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
      ...(query.productId ? { items: { some: { productId: query.productId } } } : {}),
      ...(query.from || query.to
        ? {
            transactionDate: {
              ...(query.from ? { gte: startOfDay(query.from) } : {}),
              ...(query.to ? { lte: endOfDay(query.to) } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { purchaseNo: { contains: search, mode: 'insensitive' } },
              { vehicleNumber: { contains: search, mode: 'insensitive' } },
              { gatePassNumber: { contains: search, mode: 'insensitive' } },
              { lotNumber: { contains: search, mode: 'insensitive' } },
              { farmer: { name: { contains: search, mode: 'insensitive' } } },
              { farmer: { mobile: { contains: search } } },
              { farmer: { farmerCode: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const allowedSort = new Set(['transactionDate', 'createdAt', 'netAmount', 'purchaseNo', 'paymentStatus']);
    const sortBy = allowedSort.has(query.sortBy || '') ? query.sortBy : 'transactionDate';
    const sortOrder: Prisma.SortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [total, purchases, aggregate] = await Promise.all([
      this.prisma.purchase.count({ where }),
      this.prisma.purchase.findMany({
        where,
        include: {
          farmer: { select: { id: true, name: true, farmerCode: true, mobile: true, village: true } },
          items: { include: { product: { select: { id: true, name: true, unit: true } } } },
          _count: { select: { weighments: true } },
        },
        orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.purchase.aggregate({
        where: { ...where, status: query.status ? query.status : { not: 'CANCELLED' } },
        _sum: { grossAmount: true, totalDeductions: true, netAmount: true, paidAmount: true, remainingAmount: true, totalQuantity: true },
        _count: true,
      }),
    ]);

    return {
      data: purchases,
      summary: {
        count: aggregate._count,
        grossAmount: Number(aggregate._sum.grossAmount || 0),
        totalDeductions: Number(aggregate._sum.totalDeductions || 0),
        netAmount: Number(aggregate._sum.netAmount || 0),
        paidAmount: Number(aggregate._sum.paidAmount || 0),
        remainingAmount: Number(aggregate._sum.remainingAmount || 0),
        totalQuantity: Number(aggregate._sum.totalQuantity || 0),
      },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async findOne(user: AuthUser, id: string) {
    const purchase = await this.prisma.purchase.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        business: true,
        farmer: true,
        items: { include: { product: true } },
        deductions: { orderBy: { createdAt: 'asc' } },
        weighments: { include: { operator: { select: { id: true, name: true } } } },
        allocations: { include: { payment: true }, orderBy: { createdAt: 'asc' } },
        createdBy: { select: { id: true, name: true, email: true } },
        updatedBy: { select: { id: true, name: true, email: true } },
      },
    });
    if (!purchase) throw new NotFoundException('Purchase not found');
    return purchase;
  }

  // ------------------------- Commands -------------------------

  async create(user: AuthUser, dto: CreatePurchaseDto) {
    const farmer = await this.assertFarmer(user.businessId, dto.farmerId);
    await this.assertProducts(user.businessId, dto.items);
    const calc = this.calculate(dto.items, dto.deductions || []);
    const isDraft = !!dto.saveAsDraft;
    const amountPaid = round2(dto.amountPaid || 0);
    if (isDraft && amountPaid.gt(0)) {
      throw new BadRequestException('Payment cannot be recorded on a draft purchase. Confirm the purchase first.');
    }
    const transactionDate = parseDateInput(dto.transactionDate);
    if (!transactionDate) throw new BadRequestException('Invalid transaction date');
    const business = await this.prisma.business.findUnique({ where: { id: user.businessId } });

    const purchaseId = await this.prisma.$transaction(async (tx) => {
      const purchaseNo = await this.sequence.nextCode(user.businessId, 'purchase', business?.purchasePrefix || 'PUR', tx, 5);
      const purchase = await tx.purchase.create({
        data: {
          businessId: user.businessId,
          purchaseNo,
          farmerId: dto.farmerId,
          transactionDate,
          transactionTime: dto.transactionTime || null,
          vehicleNumber: dto.vehicleNumber?.trim() || null,
          gatePassNumber: dto.gatePassNumber?.trim() || null,
          lotNumber: dto.lotNumber?.trim() || null,
          notes: dto.notes?.trim() || null,
          status: isDraft ? 'DRAFT' : 'CONFIRMED',
          confirmedAt: isDraft ? null : new Date(),
          grossAmount: calc.grossAmount,
          totalDeductions: calc.totalDeductions,
          netAmount: calc.netAmount,
          paidAmount: D(0),
          remainingAmount: calc.netAmount,
          paymentStatus: 'PENDING',
          totalQuantity: calc.totalQuantity,
          totalBags: calc.totalBags,
          createdById: user.id,
          items: { create: calc.items },
          deductions: { create: calc.deductions },
        },
      });

      if (dto.weighmentIds?.length) {
        await this.syncWeighments(tx, user.businessId, purchase.id, dto.farmerId, dto.weighmentIds);
      }

      if (!isDraft) {
        for (const item of calc.items) {
          await this.stock.applyPurchaseItem(tx, {
            businessId: user.businessId,
            productId: item.productId,
            quantityQuintal: item.quantityQuintal,
            amount: item.grossAmount,
            referenceId: purchase.id,
            referenceNo: purchaseNo,
            createdById: user.id,
          });
        }
        await this.ledger.addFarmerEntry(tx, {
          businessId: user.businessId,
          farmerId: purchase.farmerId,
          transactionDate,
          type: 'PURCHASE',
          referenceType: 'PURCHASE',
          referenceId: purchase.id,
          description: `Purchase ${purchaseNo} - ${calc.totalQuantity.toString()} QTL`,
          credit: calc.netAmount,
          createdById: user.id,
        });

        if (amountPaid.gt(0)) {
          await this.createInitialPayment(tx, user, purchase, {
            farmerName: farmer.name,
            amountPaid: amountPaid.toNumber(),
            mode: dto.paymentMode || 'CASH',
            paymentDate: parseDateInput(dto.paymentDate) || transactionDate,
            reference: dto.transactionRef,
          });
        }

        await this.notifications.notify(
          {
            businessId: user.businessId,
            title: 'New purchase recorded',
            message: `Purchase ${purchaseNo} from ${farmer.name}: ${calc.totalQuantity.toString()} QTL for ₹${calc.netAmount.toString()}.`,
            type: 'PURCHASE',
            link: `/purchases/${purchase.id}`,
          },
          tx,
        );
      }

      await this.audit.log(
        {
          businessId: user.businessId,
          userId: user.id,
          action: isDraft ? 'CREATE_DRAFT' : 'CREATE',
          entity: 'Purchase',
          entityId: purchase.id,
          description: `${isDraft ? 'Draft' : ''} Purchase ${purchaseNo} created for ${farmer.name}`.trim(),
          newValues: {
            purchaseNo, farmerId: purchase.farmerId, grossAmount: calc.grossAmount.toString(),
            totalDeductions: calc.totalDeductions.toString(), netAmount: calc.netAmount.toString(),
            totalQuantity: calc.totalQuantity.toString(), status: isDraft ? 'DRAFT' : 'CONFIRMED',
          },
        },
        tx,
      );

      return purchase.id;
    });

    return this.findOne(user, purchaseId);
  }

  async confirmDraft(user: AuthUser, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findFirst({
        where: { id, businessId: user.businessId },
        include: { items: true, farmer: { select: { name: true } } },
      });
      if (!purchase) throw new NotFoundException('Purchase not found');
      if (purchase.status !== 'DRAFT') throw new BadRequestException('Only draft purchases can be confirmed');

      await tx.purchase.update({
        where: { id },
        data: {
          status: 'CONFIRMED',
          confirmedAt: new Date(),
          updatedById: user.id,
          paidAmount: D(0),
          remainingAmount: purchase.netAmount,
          paymentStatus: D(purchase.netAmount).lte(0) ? 'PAID' : 'PENDING',
        },
      });

      for (const item of purchase.items) {
        await this.stock.applyPurchaseItem(tx, {
          businessId: user.businessId,
          productId: item.productId,
          quantityQuintal: item.quantityQuintal,
          amount: item.grossAmount,
          referenceId: purchase.id,
          referenceNo: purchase.purchaseNo,
          createdById: user.id,
        });
      }
      await this.ledger.addFarmerEntry(tx, {
        businessId: user.businessId,
        farmerId: purchase.farmerId,
        transactionDate: purchase.transactionDate,
        type: 'PURCHASE',
        referenceType: 'PURCHASE',
        referenceId: purchase.id,
        description: `Purchase ${purchase.purchaseNo} - ${purchase.totalQuantity.toString()} QTL`,
        credit: purchase.netAmount,
        createdById: user.id,
      });

      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: 'Purchase confirmed',
          message: `Draft purchase ${purchase.purchaseNo} from ${purchase.farmer.name} confirmed for ₹${purchase.netAmount.toString()}.`,
          type: 'PURCHASE',
          link: `/purchases/${purchase.id}`,
        },
        tx,
      );
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CONFIRM', entity: 'Purchase', entityId: id,
          description: `Confirmed draft purchase ${purchase.purchaseNo}`,
          oldValues: { status: 'DRAFT' }, newValues: { status: 'CONFIRMED' },
        },
        tx,
      );
    });
    return this.findOne(user, id);
  }

  /** The farmer can only be swapped while the purchase is still a draft. */
  private async assertFarmerChange(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    existing: { farmerId: string; status: string },
    farmerId: string | undefined,
  ) {
    if (!farmerId || farmerId === existing.farmerId) return;
    if (existing.status === 'CONFIRMED') {
      throw new BadRequestException('Farmer cannot be changed on a confirmed purchase. Cancel and recreate it instead.');
    }
    const farmer = await tx.farmer.findFirst({ where: { id: farmerId, businessId: user.businessId } });
    if (!farmer) throw new BadRequestException('Invalid farmer');
  }

  /** Recomputes totals, reusing the stored lines for whatever part of the edit was omitted. */
  private async recalcPurchase(
    user: AuthUser,
    existing: { items: PurchaseItemRow[]; deductions: PurchaseDeductionRow[] },
    dto: UpdatePurchaseDto,
  ): Promise<CalcResult> {
    const itemInputs: PurchaseItemDto[] = dto.items ?? existing.items.map(purchaseItemToDto);
    const deductionInputs: PurchaseDeductionDto[] = dto.deductions ?? existing.deductions.map(purchaseDeductionToDto);
    const calc = this.calculate(itemInputs, deductionInputs);
    if (dto.items) await this.assertProducts(user.businessId, calc.items);
    return calc;
  }

  /** Payment amounts are recorded through the Payments module, never through this edit. */
  private assertNoLatePayment(amountPaid: number | undefined, isDraft: boolean) {
    if (round2(amountPaid || 0).lte(0)) return;
    throw new BadRequestException(
      isDraft
        ? 'Confirm the draft purchase before recording a payment'
        : 'Use the Payments section to record additional payments against this purchase',
    );
  }

  /** Farmer and date stay frozen once the purchase leaves draft state. */
  private resolveEditTargets(
    existing: { status: string; farmerId: string; transactionDate: Date },
    dto: UpdatePurchaseDto,
  ) {
    const farmerId = existing.status === 'DRAFT' && dto.farmerId ? dto.farmerId : existing.farmerId;
    const transactionDate = dto.transactionDate ? parseDateInput(dto.transactionDate) || existing.transactionDate : existing.transactionDate;
    return { farmerId, transactionDate };
  }

  /** Re-adjusts stock for every product whose quantities changed on a confirmed purchase. */
  private async replaceItemStock(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    purchaseId: string,
    existing: { purchaseNo: string; items: PurchaseItemCalcRow[] },
    newItems: PurchaseItemCalcRow[],
  ) {
    const oldByProduct = productTotals(existing.items);
    const newByProduct = productTotals(newItems);
    const empty = { qty: D(0), amount: D(0) };
    for (const productId of new Set([...oldByProduct.keys(), ...newByProduct.keys()])) {
      const old = oldByProduct.get(productId) ?? empty;
      const neu = newByProduct.get(productId) ?? empty;
      await this.stock.replacePurchaseItem(tx, {
        businessId: user.businessId,
        productId,
        oldQuantityQuintal: old.qty,
        oldAmount: old.amount,
        newQuantityQuintal: neu.qty,
        newAmount: neu.amount,
        referenceId: purchaseId,
        referenceNo: existing.purchaseNo,
        createdById: user.id,
      });
    }
  }

  /** Rewrites child rows only when the edit actually submitted a new set. */
  private async replaceChildren(tx: Prisma.TransactionClient, purchaseId: string, dto: UpdatePurchaseDto, calc: CalcResult) {
    if (dto.items) {
      await tx.purchaseItem.deleteMany({ where: { purchaseId } });
      await tx.purchaseItem.createMany({ data: calc.items.map((it) => ({ ...it, purchaseId })) });
    }
    if (dto.deductions) {
      await tx.purchaseDeduction.deleteMany({ where: { purchaseId } });
      await tx.purchaseDeduction.createMany({ data: calc.deductions.map((d) => ({ ...d, purchaseId })) });
    }
  }

  async update(user: AuthUser, id: string, dto: UpdatePurchaseDto) {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.purchase.findFirst({
        where: { id, businessId: user.businessId },
        include: { items: true, deductions: true, farmer: { select: { id: true, name: true } } },
      });
      if (!existing) throw new NotFoundException('Purchase not found');
      if (existing.status === 'CANCELLED') throw new BadRequestException('Cancelled purchases cannot be edited');

      await this.assertFarmerChange(tx, user, existing, dto.farmerId);
      const calc = await this.recalcPurchase(user, existing, dto);
      const isDraft = existing.status === 'DRAFT';
      this.assertNoLatePayment(dto.amountPaid, isDraft);
      const { farmerId: newFarmerId, transactionDate: newDate } = this.resolveEditTargets(existing, dto);

      // Stock adjustments for confirmed purchases (delta based)
      if (!isDraft && dto.items) {
        await this.replaceItemStock(tx, user, id, existing, calc.items);
      }

      await this.replaceChildren(tx, id, dto, calc);

      if (dto.weighmentIds !== undefined) {
        await this.syncWeighments(tx, user.businessId, id, newFarmerId, dto.weighmentIds);
      }

      let paidAmount = D(existing.paidAmount);
      if (!isDraft) {
        paidAmount = await this.rebalanceAllocations(tx, id, calc.netAmount);
      }
      const remainingAmount = isDraft ? calc.netAmount : round2(calc.netAmount.minus(paidAmount));
      const paymentStatus = isDraft
        ? 'PENDING'
        : this.paymentStatusFor(calc.netAmount, paidAmount);

      await tx.purchase.update({
        where: { id },
        data: {
          farmerId: newFarmerId,
          transactionDate: newDate,
          transactionTime: editedText(dto.transactionTime, existing.transactionTime),
          vehicleNumber: editedText(dto.vehicleNumber, existing.vehicleNumber),
          gatePassNumber: editedText(dto.gatePassNumber, existing.gatePassNumber),
          lotNumber: editedText(dto.lotNumber, existing.lotNumber),
          notes: editedText(dto.notes, existing.notes),
          grossAmount: calc.grossAmount,
          totalDeductions: calc.totalDeductions,
          netAmount: calc.netAmount,
          totalQuantity: calc.totalQuantity,
          totalBags: calc.totalBags,
          paidAmount,
          remainingAmount,
          paymentStatus,
          updatedById: user.id,
        },
      });

      if (!isDraft) {
        await this.updateConfirmedLedgerEntry(
          tx, user, id, existing.farmerId, newDate, calc.netAmount,
          `Purchase ${existing.purchaseNo} - ${calc.totalQuantity.toString()} QTL`,
        );
      }

      await this.audit.log(
        {
          businessId: user.businessId,
          userId: user.id,
          action: 'UPDATE',
          entity: 'Purchase',
          entityId: id,
          description: `Updated purchase ${existing.purchaseNo}`,
          oldValues: {
            grossAmount: existing.grossAmount.toString(), totalDeductions: existing.totalDeductions.toString(),
            netAmount: existing.netAmount.toString(), totalQuantity: existing.totalQuantity.toString(),
            transactionDate: existing.transactionDate, paidAmount: existing.paidAmount.toString(),
          },
          newValues: {
            grossAmount: calc.grossAmount.toString(), totalDeductions: calc.totalDeductions.toString(),
            netAmount: calc.netAmount.toString(), totalQuantity: calc.totalQuantity.toString(),
            transactionDate: newDate, paidAmount: paidAmount.toString(),
          },
        },
        tx,
      );
    });

    return this.findOne(user, id);
  }

  async cancel(user: AuthUser, id: string, dto: CancelTransactionDto) {
    await this.prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findFirst({
        where: { id, businessId: user.businessId },
        include: { items: true, allocations: true },
      });
      if (!purchase) throw new NotFoundException('Purchase not found');
      if (purchase.status === 'CANCELLED') throw new BadRequestException('Purchase is already cancelled');

      if (purchase.status === 'CONFIRMED') {
        for (const item of purchase.items) {
          await this.stock.reversePurchaseItem(tx, {
            businessId: user.businessId,
            productId: item.productId,
            quantityQuintal: item.quantityQuintal,
            referenceId: purchase.id,
            createdById: user.id,
            notes: `Purchase ${purchase.purchaseNo} cancelled`,
          });
        }
        if (D(purchase.netAmount).gt(0)) {
          await tx.farmerLedger.create({
            data: {
              businessId: user.businessId,
              farmerId: purchase.farmerId,
              transactionDate: new Date(),
              type: 'REVERSAL',
              referenceType: 'PURCHASE',
              referenceId: purchase.id,
              description: `Purchase ${purchase.purchaseNo} cancelled - reversal`,
              debit: round2(purchase.netAmount),
              credit: D(0),
              createdById: user.id,
            },
          });
          await this.ledger.recalcFarmerLedger(tx, user.businessId, purchase.farmerId);
        }
        const affectedPaymentIds = Array.from(new Set(purchase.allocations.map((a) => a.paymentId)));
        await tx.paymentAllocation.deleteMany({ where: { purchaseId: id } });
        for (const paymentId of affectedPaymentIds) {
          const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { allocations: true } });
          if (!payment) continue;
          const totalAllocated = payment.allocations.reduce((acc, a) => acc.plus(D(a.amount)), D(0));
          await tx.payment.update({ where: { id: paymentId }, data: { isAdvance: totalAllocated.lt(D(payment.amount)) } });
        }
      }

      await tx.weighmentRecord.updateMany({ where: { businessId: user.businessId, purchaseId: id }, data: { purchaseId: null } });

      await tx.purchase.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          paymentStatus: 'CANCELLED',
          paidAmount: D(0),
          remainingAmount: D(0),
          cancelledAt: new Date(),
          cancelReason: dto.reason.trim(),
          updatedById: user.id,
        },
      });

      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: 'Purchase cancelled',
          message: `Purchase ${purchase.purchaseNo} was cancelled. Reason: ${dto.reason.trim()}.`,
          type: 'TRANSACTION',
          link: `/purchases/${purchase.id}`,
        },
        tx,
      );
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CANCEL', entity: 'Purchase', entityId: id,
          description: `Cancelled purchase ${purchase.purchaseNo}: ${dto.reason.trim()}`,
          oldValues: { status: purchase.status, netAmount: purchase.netAmount.toString() },
          newValues: { status: 'CANCELLED', cancelReason: dto.reason.trim() },
        },
        tx,
      );
    });

    return this.findOne(user, id);
  }
}
