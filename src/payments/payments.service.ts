import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SequenceService } from '../common/services/sequence.service';
import { LedgerService } from '../common/services/ledger.service';
import { AuditService } from '../common/services/audit.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, round2 } from '../common/utils/money';
import { endOfDay, parseDateInput, startOfDay } from '../common/utils/dates';
import { AuthUser } from '../common/decorators/auth.decorators';
import { CancelTransactionDto } from '../purchases/dto/purchase.dto';
import { CreatePaymentDto, OutstandingQueryDto, PaymentQueryDto } from './dto/payment.dto';

type Tx = Prisma.TransactionClient;

interface SettledParty {
  farmerId: string | null;
  customerId: string | null;
  partyName: string;
}

/** Ledger description for the payment/receipt entry. */
function paymentEntryDescription(isFarmerPayment: boolean, paymentNo: string, partyName: string, paymentMode: string): string {
  const verb = isFarmerPayment ? 'Payment' : 'Receipt';
  const relation = isFarmerPayment ? 'to' : 'from';
  return `${verb} ${paymentNo} ${relation} ${partyName} (${paymentMode})`;
}

/** Notification body, extended with the advance note when part of the amount stayed unallocated. */
function paymentFlowMessage(isFarmerPayment: boolean, amount: Prisma.Decimal, partyName: string, paymentMode: string, remaining: Prisma.Decimal): string {
  const verb = isFarmerPayment ? 'paid to' : 'received from';
  const base = `₹${amount.toString()} ${verb} ${partyName} via ${paymentMode}.`;
  if (!remaining.gt(0)) return base;
  return `${base} ₹${remaining.toString()} kept as advance.`;
}

/** Guard for an explicitly selected purchase receiving a payment allocation. */
function assertPurchasePayable(target: { status: string; remainingAmount: Prisma.Decimal; purchaseNo: string }): void {
  if (target.status !== 'CONFIRMED') throw new BadRequestException('Payments can only be allocated to confirmed purchases');
  if (D(target.remainingAmount).lte(0)) throw new BadRequestException(`Purchase ${target.purchaseNo} is already fully paid`);
}

/** Guard for an explicitly selected invoice receiving a receipt allocation. */
function assertInvoicePayable(target: { status: string; remainingAmount: Prisma.Decimal; invoiceNo: string }): void {
  if (target.status !== 'CONFIRMED') throw new BadRequestException('Receipts can only be allocated to confirmed invoices');
  if (D(target.remainingAmount).lte(0)) throw new BadRequestException(`Invoice ${target.invoiceNo} is already fully paid`);
}

/** Short audit summary of the payment direction. */
function paymentAuditSummary(isFarmerPayment: boolean, amount: Prisma.Decimal, partyName: string): string {
  if (isFarmerPayment) return `Paid ₹${amount.toString()} to ${partyName}`;
  return `Received ₹${amount.toString()} from ${partyName}`;
}

/** Clamps a monetary decimal at zero, guarding against over-reversal. */
function nonNegative(value: Prisma.Decimal): Prisma.Decimal {
  return value.lt(0) ? D(0) : value;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequence: SequenceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsHelper,
  ) {}

  private statusFor(net: Prisma.Decimal, settled: Prisma.Decimal): PaymentStatus {
    if (net.lte(0) || settled.gte(net)) return 'PAID';
    if (settled.gt(0)) return 'PARTIALLY_PAID';
    return 'PENDING';
  }

  async findAll(user: AuthUser, query: PaymentQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.PaymentWhereInput = {
      businessId: user.businessId,
      ...(query.direction ? { direction: query.direction } : {}),
      ...(query.farmerId ? { farmerId: query.farmerId } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.paymentMode ? { paymentMode: query.paymentMode } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.from || query.to
        ? {
            paymentDate: {
              ...(query.from ? { gte: startOfDay(query.from) } : {}),
              ...(query.to ? { lte: endOfDay(query.to) } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { paymentNo: { contains: search, mode: 'insensitive' } },
              { referenceNumber: { contains: search, mode: 'insensitive' } },
              { farmer: { name: { contains: search, mode: 'insensitive' } } },
              { farmer: { mobile: { contains: search } } },
              { customer: { businessName: { contains: search, mode: 'insensitive' } } },
              { customer: { mobile: { contains: search } } },
            ],
          }
        : {}),
    };

    const [total, payments, aggregate] = await Promise.all([
      this.prisma.payment.count({ where }),
      this.prisma.payment.findMany({
        where,
        include: {
          farmer: { select: { id: true, name: true, farmerCode: true, mobile: true } },
          customer: { select: { id: true, businessName: true, customerCode: true, mobile: true } },
          createdBy: { select: { id: true, name: true } },
          allocations: {
            include: {
              purchase: { select: { id: true, purchaseNo: true } },
              sale: { select: { id: true, invoiceNo: true } },
            },
          },
        },
        orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.payment.aggregate({
        where: { ...where, status: query.status ? query.status : { not: 'CANCELLED' } },
        _sum: { amount: true },
        _count: true,
      }),
    ]);

    const farmerTotal = await this.prisma.payment.aggregate({
      where: { ...where, direction: 'FARMER_PAYMENT', status: { not: 'CANCELLED' } },
      _sum: { amount: true },
    });
    const customerTotal = await this.prisma.payment.aggregate({
      where: { ...where, direction: 'CUSTOMER_RECEIPT', status: { not: 'CANCELLED' } },
      _sum: { amount: true },
    });

    return {
      data: payments,
      summary: {
        count: aggregate._count,
        totalAmount: Number(aggregate._sum.amount || 0),
        totalFarmerPayments: Number(farmerTotal._sum.amount || 0),
        totalCustomerReceipts: Number(customerTotal._sum.amount || 0),
      },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async findOne(user: AuthUser, id: string) {
    const payment = await this.prisma.payment.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        business: true,
        farmer: true,
        customer: true,
        createdBy: { select: { id: true, name: true, email: true } },
        allocations: {
          include: {
            purchase: { select: { id: true, purchaseNo: true, transactionDate: true, netAmount: true } },
            sale: { select: { id: true, invoiceNo: true, saleDate: true, netAmount: true } },
          },
        },
      },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }

  async outstanding(user: AuthUser, query: OutstandingQueryDto) {
    if (query.direction === 'FARMER_PAYMENT') {
      if (!query.farmerId) throw new BadRequestException('farmerId is required');
      const farmer = await this.prisma.farmer.findFirst({ where: { id: query.farmerId, businessId: user.businessId } });
      if (!farmer) throw new NotFoundException('Farmer not found');
      const purchases = await this.prisma.purchase.findMany({
        where: { businessId: user.businessId, farmerId: query.farmerId, status: 'CONFIRMED', remainingAmount: { gt: 0 } },
        orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true, purchaseNo: true, transactionDate: true, netAmount: true, paidAmount: true,
          remainingAmount: true, paymentStatus: true, totalQuantity: true,
        },
      });
      const ledger = await this.prisma.farmerLedger.findMany({
        where: { businessId: user.businessId, farmerId: query.farmerId },
        orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });
      const balance = ledger.reduce((acc, e) => acc.plus(D(e.credit)).minus(D(e.debit)), D(0));
      const payments = await this.prisma.payment.findMany({
        where: { businessId: user.businessId, farmerId: query.farmerId, status: 'CONFIRMED', direction: 'FARMER_PAYMENT' },
        select: { amount: true, allocations: { select: { amount: true } } },
      });
      const unallocated = payments.reduce((acc, p) => {
        const alloc = p.allocations.reduce((a, b) => a.plus(D(b.amount)), D(0));
        return acc.plus(D(p.amount).minus(alloc));
      }, D(0));
      return {
        party: { id: farmer.id, name: farmer.name, code: farmer.farmerCode, mobile: farmer.mobile, village: farmer.village },
        ledgerBalance: round2(balance).toNumber(),
        unallocatedAdvance: round2(unallocated).toNumber(),
        invoices: purchases.map((p) => ({ ...p, remainingAmount: Number(p.remainingAmount), netAmount: Number(p.netAmount), paidAmount: Number(p.paidAmount) })),
      };
    }

    if (!query.customerId) throw new BadRequestException('customerId is required');
    const customer = await this.prisma.customer.findFirst({ where: { id: query.customerId, businessId: user.businessId } });
    if (!customer) throw new NotFoundException('Customer not found');
    const sales = await this.prisma.sale.findMany({
      where: { businessId: user.businessId, customerId: query.customerId, status: 'CONFIRMED', remainingAmount: { gt: 0 } },
      orderBy: [{ saleDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, invoiceNo: true, saleDate: true, netAmount: true, receivedAmount: true,
        remainingAmount: true, paymentStatus: true, totalQuantity: true,
      },
    });
    const ledger = await this.prisma.customerLedger.findMany({
      where: { businessId: user.businessId, customerId: query.customerId },
      orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const balance = ledger.reduce((acc, e) => acc.plus(D(e.debit)).minus(D(e.credit)), D(0));
    const payments = await this.prisma.payment.findMany({
      where: { businessId: user.businessId, customerId: query.customerId, status: 'CONFIRMED', direction: 'CUSTOMER_RECEIPT' },
      select: { amount: true, allocations: { select: { amount: true } } },
    });
    const unallocated = payments.reduce((acc, p) => {
      const alloc = p.allocations.reduce((a, b) => a.plus(D(b.amount)), D(0));
      return acc.plus(D(p.amount).minus(alloc));
    }, D(0));
    return {
      party: { id: customer.id, name: customer.businessName, code: customer.customerCode, mobile: customer.mobile, village: customer.villageCity },
      ledgerBalance: round2(balance).toNumber(),
      unallocatedAdvance: round2(unallocated).toNumber(),
      invoices: sales.map((s) => ({ ...s, remainingAmount: Number(s.remainingAmount), netAmount: Number(s.netAmount), receivedAmount: Number(s.receivedAmount) })),
    };
  }

  async create(user: AuthUser, dto: CreatePaymentDto) {
    const amount = round2(dto.amount);
    if (amount.lte(0)) throw new BadRequestException('Amount must be greater than zero');
    const paymentDate = parseDateInput(dto.paymentDate);
    if (!paymentDate) throw new BadRequestException('Invalid payment date');

    if (dto.direction === 'FARMER_PAYMENT') {
      if (!dto.farmerId) throw new BadRequestException('Farmer is required for a farmer payment');
      if (dto.customerId) throw new BadRequestException('Customer cannot be set on a farmer payment');
    } else {
      if (!dto.customerId) throw new BadRequestException('Customer is required for a customer receipt');
      if (dto.farmerId) throw new BadRequestException('Farmer cannot be set on a customer receipt');
    }

    const paymentId = await this.prisma.$transaction(async (tx) => {
      const business = await tx.business.findUnique({ where: { id: user.businessId } });
      const paymentNo = await this.sequence.nextCode(user.businessId, 'payment', business?.receiptPrefix || 'RCPT', tx, 5);
      const party = await this.resolveParty(tx, user, dto);

      const payment = await tx.payment.create({
        data: {
          businessId: user.businessId,
          paymentNo,
          direction: dto.direction,
          farmerId: party.farmerId,
          customerId: party.customerId,
          amount,
          paymentMode: dto.paymentMode,
          paymentDate,
          referenceNumber: dto.referenceNumber?.trim() || null,
          notes: dto.notes?.trim() || null,
          status: 'CONFIRMED',
          isAdvance: false,
          createdById: user.id,
        },
      });

      const isFarmerPayment = dto.direction === 'FARMER_PAYMENT';
      const settled = isFarmerPayment
        ? await this.settlePurchases(tx, payment.id, user, party.farmerId, dto, amount)
        : await this.settleSales(tx, payment.id, user, party.customerId, dto, amount);
      const { remaining, allocations } = settled;

      const entry = {
        transactionDate: paymentDate,
        referenceType: 'PAYMENT' as const,
        referenceId: payment.id,
        description: paymentEntryDescription(isFarmerPayment, paymentNo, party.partyName, dto.paymentMode),
        createdById: user.id,
      };
      if (isFarmerPayment) {
        await this.ledger.addFarmerEntry(tx, { businessId: user.businessId, farmerId: party.farmerId, ...entry, type: 'PAYMENT', debit: amount });
      } else {
        await this.ledger.addCustomerEntry(tx, { businessId: user.businessId, customerId: party.customerId, ...entry, type: 'RECEIPT', credit: amount });
      }

      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: isFarmerPayment ? 'Payment made to farmer' : 'Payment received from customer',
          message: paymentFlowMessage(isFarmerPayment, amount, party.partyName, dto.paymentMode, remaining),
          type: isFarmerPayment ? 'PAYMENT_PENDING' : 'SALES',
          link: `/payments/${payment.id}`,
        },
        tx,
      );

      await this.audit.log(
        {
          businessId: user.businessId,
          userId: user.id,
          action: 'CREATE',
          entity: 'Payment',
          entityId: payment.id,
          description: `${paymentAuditSummary(isFarmerPayment, amount, party.partyName)} (${paymentNo})`,
          newValues: {
            paymentNo, direction: dto.direction, amount: amount.toString(), mode: dto.paymentMode,
            allocations: allocations.map((a) => ({ ...a, amount: a.amount.toString() })),
            unallocatedAdvance: remaining.toString(),
          },
        },
        tx,
      );

      return payment.id;
    });

    return this.findOne(user, paymentId);
  }

  /** Loads the farmer or customer the payment is against and validates it exists. */
  private async resolveParty(tx: Tx, user: AuthUser, dto: CreatePaymentDto): Promise<SettledParty> {
    if (dto.direction === 'FARMER_PAYMENT') {
      const farmer = await tx.farmer.findFirst({ where: { id: dto.farmerId, businessId: user.businessId } });
      if (!farmer) throw new BadRequestException('Invalid farmer');
      return { farmerId: farmer.id, customerId: null, partyName: farmer.name };
    }
    const customer = await tx.customer.findFirst({ where: { id: dto.customerId, businessId: user.businessId } });
    if (!customer) throw new BadRequestException('Invalid customer');
    return { farmerId: null, customerId: customer.id, partyName: customer.businessName };
  }

  /** FIFO settlement of a farmer payment against purchases; leftover amount is flagged as advance. */
  private async settlePurchases(
    tx: Tx,
    paymentId: string,
    user: AuthUser,
    farmerId: string | null,
    dto: CreatePaymentDto,
    amount: Prisma.Decimal,
  ) {
    let remaining = amount;
    const allocations: Array<{ purchaseId?: string; saleId?: string; amount: Prisma.Decimal }> = [];

    const settle = async (purchase: { id: string; netAmount: Prisma.Decimal; paidAmount: Prisma.Decimal; remainingAmount: Prisma.Decimal }) => {
      const due = round2(purchase.remainingAmount);
      if (due.lte(0) || remaining.lte(0)) return;
      const allocAmt = remaining.gte(due) ? due : remaining;
      const paid = round2(D(purchase.paidAmount).plus(allocAmt));
      await tx.paymentAllocation.create({ data: { paymentId, purchaseId: purchase.id, amount: allocAmt } });
      await tx.purchase.update({
        where: { id: purchase.id },
        data: { paidAmount: paid, remainingAmount: round2(D(purchase.netAmount).minus(paid)), paymentStatus: this.statusFor(D(purchase.netAmount), paid) },
      });
      allocations.push({ purchaseId: purchase.id, amount: allocAmt });
      remaining = round2(remaining.minus(allocAmt));
    };

    if (dto.purchaseId) {
      const target = await tx.purchase.findFirst({ where: { id: dto.purchaseId, businessId: user.businessId, farmerId } });
      if (!target) throw new BadRequestException('Selected purchase does not belong to this farmer');
      assertPurchasePayable(target);
      await settle(target);
    }

    if (remaining.gt(0)) {
      const outstanding = await tx.purchase.findMany({
        where: {
          businessId: user.businessId, farmerId, status: 'CONFIRMED', remainingAmount: { gt: 0 },
          ...(dto.purchaseId ? { id: { not: dto.purchaseId } } : {}),
        },
        orderBy: [{ transactionDate: 'asc' }, { createdAt: 'asc' }],
      });
      for (const p of outstanding) {
        if (remaining.lte(0)) break;
        await settle(p);
      }
    }

    if (remaining.gt(0)) {
      await tx.payment.update({ where: { id: paymentId }, data: { isAdvance: true } });
    }
    return { remaining, allocations };
  }

  /** FIFO settlement of a customer receipt against invoices; leftover amount is flagged as advance. */
  private async settleSales(
    tx: Tx,
    paymentId: string,
    user: AuthUser,
    customerId: string | null,
    dto: CreatePaymentDto,
    amount: Prisma.Decimal,
  ) {
    let remaining = amount;
    const allocations: Array<{ purchaseId?: string; saleId?: string; amount: Prisma.Decimal }> = [];

    const settle = async (sale: { id: string; netAmount: Prisma.Decimal; receivedAmount: Prisma.Decimal; remainingAmount: Prisma.Decimal }) => {
      const due = round2(sale.remainingAmount);
      if (due.lte(0) || remaining.lte(0)) return;
      const allocAmt = remaining.gte(due) ? due : remaining;
      const received = round2(D(sale.receivedAmount).plus(allocAmt));
      await tx.paymentAllocation.create({ data: { paymentId, saleId: sale.id, amount: allocAmt } });
      await tx.sale.update({
        where: { id: sale.id },
        data: { receivedAmount: received, remainingAmount: round2(D(sale.netAmount).minus(received)), paymentStatus: this.statusFor(D(sale.netAmount), received) },
      });
      allocations.push({ saleId: sale.id, amount: allocAmt });
      remaining = round2(remaining.minus(allocAmt));
    };

    if (dto.saleId) {
      const target = await tx.sale.findFirst({ where: { id: dto.saleId, businessId: user.businessId, customerId } });
      if (!target) throw new BadRequestException('Selected invoice does not belong to this customer');
      assertInvoicePayable(target);
      await settle(target);
    }

    if (remaining.gt(0)) {
      const outstanding = await tx.sale.findMany({
        where: {
          businessId: user.businessId, customerId, status: 'CONFIRMED', remainingAmount: { gt: 0 },
          ...(dto.saleId ? { id: { not: dto.saleId } } : {}),
        },
        orderBy: [{ saleDate: 'asc' }, { createdAt: 'asc' }],
      });
      for (const s of outstanding) {
        if (remaining.lte(0)) break;
        await settle(s);
      }
    }

    if (remaining.gt(0)) {
      await tx.payment.update({ where: { id: paymentId }, data: { isAdvance: true } });
    }
    return { remaining, allocations };
  }

  async cancel(user: AuthUser, id: string, dto: CancelTransactionDto) {
    const reason = dto.reason.trim();
    await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findFirst({
        where: { id, businessId: user.businessId },
        include: { allocations: true, farmer: { select: { name: true } }, customer: { select: { businessName: true } } },
      });
      if (!payment) throw new NotFoundException('Payment not found');
      if (payment.status === 'CANCELLED') throw new BadRequestException('Payment is already cancelled');

      for (const alloc of payment.allocations) {
        if (alloc.purchaseId) await this.revertPurchaseAllocation(tx, alloc.purchaseId, alloc.amount);
        if (alloc.saleId) await this.revertSaleAllocation(tx, alloc.saleId, alloc.amount);
      }
      await tx.paymentAllocation.deleteMany({ where: { paymentId: id } });

      if (payment.direction === 'FARMER_PAYMENT' && payment.farmerId) {
        await this.ledger.addFarmerEntry(tx, {
          businessId: user.businessId,
          farmerId: payment.farmerId,
          transactionDate: new Date(),
          type: 'REVERSAL',
          referenceType: 'PAYMENT',
          referenceId: payment.id,
          description: `Payment ${payment.paymentNo} cancelled - reversal`,
          credit: payment.amount,
          createdById: user.id,
        });
      } else if (payment.direction === 'CUSTOMER_RECEIPT' && payment.customerId) {
        await this.ledger.addCustomerEntry(tx, {
          businessId: user.businessId,
          customerId: payment.customerId,
          transactionDate: new Date(),
          type: 'REVERSAL',
          referenceType: 'PAYMENT',
          referenceId: payment.id,
          description: `Receipt ${payment.paymentNo} cancelled - reversal`,
          debit: payment.amount,
          createdById: user.id,
        });
      }

      await tx.payment.update({
        where: { id },
        data: { status: 'CANCELLED', isAdvance: false, cancelledAt: new Date(), cancelReason: reason },
      });

      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: 'Payment cancelled',
          message: `${payment.paymentNo} of ₹${payment.amount.toString()} was cancelled. Reason: ${reason}.`,
          type: 'TRANSACTION',
          link: `/payments/${payment.id}`,
        },
        tx,
      );
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CANCEL', entity: 'Payment', entityId: id,
          description: `Cancelled payment ${payment.paymentNo}: ${reason}`,
          oldValues: { status: payment.status, amount: payment.amount.toString() },
          newValues: { status: 'CANCELLED', cancelReason: reason },
        },
        tx,
      );
    });

    return this.findOne(user, id);
  }

  /** Returns a purchase's paid/remaining figures after removing one payment allocation. */
  private async revertPurchaseAllocation(tx: Tx, purchaseId: string, allocAmount: Prisma.Decimal) {
    const purchase = await tx.purchase.findUnique({ where: { id: purchaseId } });
    if (!purchase || purchase.status === 'CANCELLED') return;
    const paid = nonNegative(round2(D(purchase.paidAmount).minus(D(allocAmount))));
    await tx.purchase.update({
      where: { id: purchase.id },
      data: {
        paidAmount: paid,
        remainingAmount: nonNegative(round2(D(purchase.netAmount).minus(paid))),
        paymentStatus: this.statusFor(D(purchase.netAmount), paid),
      },
    });
  }

  /** Returns a sale's received/remaining figures after removing one receipt allocation. */
  private async revertSaleAllocation(tx: Tx, saleId: string, allocAmount: Prisma.Decimal) {
    const sale = await tx.sale.findUnique({ where: { id: saleId } });
    if (!sale || sale.status === 'CANCELLED') return;
    const received = nonNegative(round2(D(sale.receivedAmount).minus(D(allocAmount))));
    await tx.sale.update({
      where: { id: sale.id },
      data: {
        receivedAmount: received,
        remainingAmount: nonNegative(round2(D(sale.netAmount).minus(received))),
        paymentStatus: this.statusFor(D(sale.netAmount), received),
      },
    });
  }
}
