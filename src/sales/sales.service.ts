import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PaymentMode, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SequenceService } from '../common/services/sequence.service';
import { LedgerService } from '../common/services/ledger.service';
import { StockLedgerService } from '../common/services/stock-ledger.service';
import { AuditService } from '../common/services/audit.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, round2, round3 } from '../common/utils/money';
import { endOfDay, parseDateInput, startOfDay } from '../common/utils/dates';
import { AuthUser } from '../common/decorators/auth.decorators';
import { CancelTransactionDto } from '../purchases/dto/purchase.dto';
import { CreateSaleDto, SaleItemDto, SaleQueryDto, UpdateSaleDto } from './dto/sale.dto';

interface CalcSale {
  items: Array<{ productId: string; grade: string | null; quantityQuintal: Prisma.Decimal; ratePerQuintal: Prisma.Decimal; grossAmount: Prisma.Decimal }>;
  grossAmount: Prisma.Decimal;
  totalCharges: Prisma.Decimal;
  charges: { commission: Prisma.Decimal; labourCharges: Prisma.Decimal; transportationCharges: Prisma.Decimal; otherExpenses: Prisma.Decimal };
  netAmount: Prisma.Decimal;
  totalQuantity: Prisma.Decimal;
}

/** Maps a persisted sale item row back to the editable DTO shape. */
function saleItemToDto(it: { productId: string; grade: string | null; quantityQuintal: Prisma.Decimal; ratePerQuintal: Prisma.Decimal }): SaleItemDto {
  return {
    productId: it.productId,
    grade: it.grade || undefined,
    quantityQuintal: Number(it.quantityQuintal),
    ratePerQuintal: Number(it.ratePerQuintal),
  };
}

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequence: SequenceService,
    private readonly ledger: LedgerService,
    private readonly stock: StockLedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsHelper,
  ) {}

  /** All edit-time guards for a sale: existence, status, immutable fields and stock-override permission. */
  private assertSaleEditable(
    user: AuthUser,
    existing: { status: string; customerId: string } | null,
    dto: UpdateSaleDto,
  ) {
    if (!existing) throw new NotFoundException('Sale not found');
    if (existing.status === 'CANCELLED') throw new BadRequestException('Cancelled sales cannot be edited');
    if (dto.customerId && dto.customerId !== existing.customerId) {
      throw new BadRequestException('Customer cannot be changed on a confirmed invoice. Cancel and recreate it instead.');
    }
    if (dto.amountReceived && dto.amountReceived > 0) {
      throw new BadRequestException('Use the Payments section to record additional receipts against this invoice');
    }
    if (dto.allowNegativeStock && !this.canOverrideStock(user)) {
      throw new ForbiddenException('You are not authorized to allow selling more than available stock');
    }
  }

  private canOverrideStock(user: AuthUser) {
    return user.role === 'SUPER_ADMIN' || user.role === 'MERCHANT' || user.permissions?.includes('inventory.override');
  }

  private paymentStatusFor(net: Prisma.Decimal, received: Prisma.Decimal): PaymentStatus {
    if (net.lte(0) || received.gte(net)) return 'PAID';
    if (received.gt(0)) return 'PARTIALLY_PAID';
    return 'PENDING';
  }

  calculate(items: SaleItemDto[], charges: { commission?: number; labourCharges?: number; transportationCharges?: number; otherExpenses?: number }): CalcSale {
    if (!items?.length) throw new BadRequestException('Add at least one product');
    let grossAmount = D(0);
    let totalQuantity = D(0);
    const calcItems = items.map((item) => {
      const qty = round3(item.quantityQuintal);
      const rate = round2(item.ratePerQuintal);
      if (qty.lte(0)) throw new BadRequestException('Item quantity must be greater than zero');
      if (rate.lt(0)) throw new BadRequestException('Item rate cannot be negative');
      const amount = round2(qty.mul(rate));
      grossAmount = grossAmount.plus(amount);
      totalQuantity = totalQuantity.plus(qty);
      return {
        productId: item.productId,
        grade: item.grade?.trim() || null,
        quantityQuintal: qty,
        ratePerQuintal: rate,
        grossAmount: amount,
      };
    });
    grossAmount = round2(grossAmount);
    totalQuantity = round3(totalQuantity);

    const commission = round2(charges.commission ?? 0);
    const labourCharges = round2(charges.labourCharges ?? 0);
    const transportationCharges = round2(charges.transportationCharges ?? 0);
    const otherExpenses = round2(charges.otherExpenses ?? 0);
    const totalCharges = round2(commission.plus(labourCharges).plus(transportationCharges).plus(otherExpenses));
    const netAmount = round2(grossAmount.minus(totalCharges));
    if (netAmount.lt(0)) throw new BadRequestException('Total charges cannot exceed the gross sales amount');

    return { items: calcItems, grossAmount, totalCharges, charges: { commission, labourCharges, transportationCharges, otherExpenses }, netAmount, totalQuantity };
  }

  private async assertCustomer(businessId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({ where: { id: customerId, businessId } });
    if (!customer) throw new BadRequestException('Invalid customer');
    return customer;
  }

  private async assertProducts(businessId: string, items: { productId: string }[]) {
    const ids = Array.from(new Set(items.map((i) => i.productId)));
    const products = await this.prisma.product.findMany({ where: { businessId, id: { in: ids } }, select: { id: true } });
    if (products.length !== ids.length) throw new BadRequestException('One or more selected products are invalid');
  }

  private async checkLowStock(tx: Prisma.TransactionClient, businessId: string, productIds: string[]) {
    const unique = Array.from(new Set(productIds));
    if (!unique.length) return;
    const business = await tx.business.findUnique({ where: { id: businessId } });
    const products = await tx.product.findMany({
      where: { id: { in: unique }, businessId },
      include: { inventory: true },
    });
    const alerts: Array<{ productName: string; available: string; threshold: Prisma.Decimal }> = [];
    for (const product of products) {
      const inv = product.inventory;
      if (!inv) continue;
      const threshold = D(product.lowStockThreshold ?? business?.lowStockThreshold ?? 0);
      if (threshold.lte(0)) continue;
      if (D(inv.availableStock).lte(threshold)) {
        alerts.push({ productName: product.name, available: inv.availableStock.toString(), threshold });
      }
    }
    await Promise.all(
      alerts.map((alert) =>
        this.notifications.notify(
          {
            businessId,
            title: 'Stock running low',
            message: `${alert.productName} has only ${alert.available} QTL available (alert threshold ${alert.threshold.toString()} QTL).`,
            type: 'STOCK_LOW',
            link: '/inventory',
          },
          tx,
        ),
      ),
    );
  }

  private async createInitialReceipt(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    sale: { id: string; invoiceNo: string; customerId: string; netAmount: Prisma.Decimal; saleDate: Date },
    customerName: string,
    receipt: { amountReceived: number; mode: PaymentMode; paymentDate: Date; reference?: string },
  ) {
    const { amountReceived, mode, paymentDate, reference } = receipt;
    const amount = round2(amountReceived);
    if (amount.lte(0)) return null;
    const net = D(sale.netAmount);
    const allocated = amount.gt(net) ? net : amount;
    const isAdvance = amount.gt(net);
    const business = await tx.business.findUnique({ where: { id: user.businessId } });
    const paymentNo = await this.sequence.nextCode(user.businessId, 'payment', business?.receiptPrefix || 'RCPT', tx, 5);

    const payment = await tx.payment.create({
      data: {
        businessId: user.businessId,
        paymentNo,
        direction: 'CUSTOMER_RECEIPT',
        customerId: sale.customerId,
        amount,
        paymentMode: mode,
        paymentDate,
        referenceNumber: reference?.trim() || null,
        notes: `Receipt against invoice ${sale.invoiceNo}`,
        status: 'CONFIRMED',
        isAdvance,
        createdById: user.id,
      },
    });
    if (allocated.gt(0)) {
      await tx.paymentAllocation.create({ data: { paymentId: payment.id, saleId: sale.id, amount: round2(allocated) } });
    }
    const remaining = round2(net.minus(allocated));
    await tx.sale.update({
      where: { id: sale.id },
      data: { receivedAmount: round2(allocated), remainingAmount: remaining, paymentStatus: this.paymentStatusFor(net, allocated) },
    });
    await this.ledger.addCustomerEntry(tx, {
      businessId: user.businessId,
      customerId: sale.customerId,
      transactionDate: paymentDate,
      type: 'RECEIPT',
      referenceType: 'PAYMENT',
      referenceId: payment.id,
      description: `Receipt ${paymentNo} from ${customerName} (${mode})`,
      credit: amount,
      createdById: user.id,
    });
    await this.audit.log(
      {
        businessId: user.businessId, userId: user.id, action: 'CREATE', entity: 'Payment', entityId: payment.id,
        description: `Receipt ${paymentNo} of ₹${amount.toString()} recorded from ${customerName}`,
        newValues: { paymentNo, amount: amount.toString(), mode, saleId: sale.id, direction: 'CUSTOMER_RECEIPT' },
      },
      tx,
    );
    return payment;
  }

  private async rebalanceAllocations(tx: Prisma.TransactionClient, saleId: string, netAmount: Prisma.Decimal) {
    const allocations = await tx.paymentAllocation.findMany({
      where: { saleId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    let cap = D(netAmount);
    let received = D(0);
    const affected = new Set<string>();
    const writes: Promise<unknown>[] = [];
    for (const alloc of allocations) {
      const amt = D(alloc.amount);
      let keep = D(0);
      if (cap.gt(0)) keep = amt.lte(cap) ? amt : cap;
      keep = round2(keep);
      if (!keep.eq(amt)) {
        affected.add(alloc.paymentId);
        writes.push(
          keep.lte(0)
            ? tx.paymentAllocation.delete({ where: { id: alloc.id } })
            : tx.paymentAllocation.update({ where: { id: alloc.id }, data: { amount: keep } }),
        );
      }
      received = received.plus(keep);
      cap = cap.minus(keep);
    }
    await Promise.all(writes);
    await this.refreshAdvanceFlags(tx, Array.from(affected));
    return round2(received);
  }

  private async refreshAdvanceFlags(tx: Prisma.TransactionClient, paymentIds: string[]) {
    const uniqueIds = Array.from(new Set(paymentIds));
    if (!uniqueIds.length) return;
    const payments = await tx.payment.findMany({
      where: { id: { in: uniqueIds } },
      include: { allocations: true },
    });
    await Promise.all(
      payments.map((payment) => {
        const totalAllocated = payment.allocations.reduce((acc, a) => acc.plus(D(a.amount)), D(0));
        return tx.payment.update({ where: { id: payment.id }, data: { isAdvance: totalAllocated.lt(D(payment.amount)) } });
      }),
    );
  }

  // ------------------------- Queries -------------------------

  async findAll(user: AuthUser, query: SaleQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.SaleWhereInput = {
      businessId: user.businessId,
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
      ...(query.productId ? { items: { some: { productId: query.productId } } } : {}),
      ...(query.from || query.to
        ? {
            saleDate: {
              ...(query.from ? { gte: startOfDay(query.from) } : {}),
              ...(query.to ? { lte: endOfDay(query.to) } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { invoiceNo: { contains: search, mode: 'insensitive' } },
              { customer: { businessName: { contains: search, mode: 'insensitive' } } },
              { customer: { contactPerson: { contains: search, mode: 'insensitive' } } },
              { customer: { mobile: { contains: search } } },
            ],
          }
        : {}),
    };
    const allowedSort = new Set(['saleDate', 'createdAt', 'netAmount', 'invoiceNo', 'paymentStatus']);
    const sortBy = allowedSort.has(query.sortBy || '') ? query.sortBy : 'saleDate';
    const sortOrder: Prisma.SortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [total, sales, aggregate] = await Promise.all([
      this.prisma.sale.count({ where }),
      this.prisma.sale.findMany({
        where,
        include: {
          customer: { select: { id: true, businessName: true, contactPerson: true, customerCode: true, mobile: true } },
          items: { include: { product: { select: { id: true, name: true, unit: true } } } },
        },
        orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.sale.aggregate({
        where: { ...where, status: query.status ? query.status : { not: 'CANCELLED' } },
        _sum: { grossAmount: true, totalCharges: true, netAmount: true, receivedAmount: true, remainingAmount: true, totalQuantity: true },
        _count: true,
      }),
    ]);

    return {
      data: sales,
      summary: {
        count: aggregate._count,
        grossAmount: Number(aggregate._sum.grossAmount || 0),
        totalCharges: Number(aggregate._sum.totalCharges || 0),
        netAmount: Number(aggregate._sum.netAmount || 0),
        receivedAmount: Number(aggregate._sum.receivedAmount || 0),
        remainingAmount: Number(aggregate._sum.remainingAmount || 0),
        totalQuantity: Number(aggregate._sum.totalQuantity || 0),
      },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async findOne(user: AuthUser, id: string) {
    const sale = await this.prisma.sale.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        business: true,
        customer: true,
        items: { include: { product: true } },
        allocations: { include: { payment: true }, orderBy: { createdAt: 'asc' } },
        createdBy: { select: { id: true, name: true, email: true } },
        updatedBy: { select: { id: true, name: true, email: true } },
      },
    });
    if (!sale) throw new NotFoundException('Sale not found');
    const cogs = sale.items.reduce((acc, item) => acc.plus(D(item.costAmount)), D(0));
    const profit = round2(D(sale.netAmount).minus(cogs));
    return { ...sale, profit: { cogs: round2(cogs), grossProfit: profit } };
  }

  // ------------------------- Commands -------------------------

  async create(user: AuthUser, dto: CreateSaleDto) {
    const customer = await this.assertCustomer(user.businessId, dto.customerId);
    await this.assertProducts(user.businessId, dto.items);
    const calc = this.calculate(dto.items, dto);
    const saleDate = parseDateInput(dto.saleDate);
    if (!saleDate) throw new BadRequestException('Invalid sale date');
    if (dto.allowNegativeStock && !this.canOverrideStock(user)) {
      throw new ForbiddenException('You are not authorized to allow selling more than available stock');
    }
    const allowNegative = !!dto.allowNegativeStock && this.canOverrideStock(user);
    const business = await this.prisma.business.findUnique({ where: { id: user.businessId } });

    const saleId = await this.prisma.$transaction(async (tx) => {
      const invoiceNo = await this.sequence.nextCode(user.businessId, 'sale', business?.invoicePrefix || 'INV', tx, 5);
      const sale = await tx.sale.create({
        data: {
          businessId: user.businessId,
          invoiceNo,
          customerId: dto.customerId,
          saleDate,
          status: 'CONFIRMED',
          confirmedAt: new Date(),
          notes: dto.notes?.trim() || null,
          grossAmount: calc.grossAmount,
          commission: calc.charges.commission,
          labourCharges: calc.charges.labourCharges,
          transportationCharges: calc.charges.transportationCharges,
          otherExpenses: calc.charges.otherExpenses,
          totalCharges: calc.totalCharges,
          netAmount: calc.netAmount,
          receivedAmount: D(0),
          remainingAmount: calc.netAmount,
          paymentStatus: calc.netAmount.lte(0) ? 'PAID' : 'PENDING',
          totalQuantity: calc.totalQuantity,
          createdById: user.id,
        },
      });

      // Sequential FIFO cost/stock application must stay ordered per item; chain instead of awaiting in a loop
      await calc.items.reduce(
        (chain, item) =>
          chain.then(async () => {
            const { costRate, costAmount } = await this.stock.applySaleItem(tx, {
              businessId: user.businessId,
              productId: item.productId,
              quantityQuintal: item.quantityQuintal,
              ratePerQuintal: item.ratePerQuintal,
              referenceId: sale.id,
              referenceNo: invoiceNo,
              createdById: user.id,
              allowNegativeStock: allowNegative,
            });
            await tx.saleItem.create({ data: { ...item, saleId: sale.id, costRate, costAmount } });
          }),
        Promise.resolve(),
      );

      await this.ledger.addCustomerEntry(tx, {
        businessId: user.businessId,
        customerId: sale.customerId,
        transactionDate: saleDate,
        type: 'SALE',
        referenceType: 'SALE',
        referenceId: sale.id,
        description: `Sale invoice ${invoiceNo} - ${calc.totalQuantity.toString()} QTL`,
        debit: calc.netAmount,
        createdById: user.id,
      });

      const received = round2(dto.amountReceived || 0);
      if (received.gt(0)) {
        await this.createInitialReceipt(tx, user, sale, customer.businessName, {
          amountReceived: received.toNumber(),
          mode: dto.paymentMode || 'CASH',
          paymentDate: parseDateInput(dto.paymentDate) || saleDate,
          reference: dto.transactionRef,
        });
      }

      await this.checkLowStock(tx, user.businessId, calc.items.map((i) => i.productId));

      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: 'Sales transaction completed',
          message: `Invoice ${invoiceNo} to ${customer.businessName}: ${calc.totalQuantity.toString()} QTL for ₹${calc.netAmount.toString()}.`,
          type: 'SALES',
          link: `/sales/${sale.id}`,
        },
        tx,
      );
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CREATE', entity: 'Sale', entityId: sale.id,
          description: `Sale invoice ${invoiceNo} created for ${customer.businessName}`,
          newValues: {
            invoiceNo, customerId: sale.customerId, grossAmount: calc.grossAmount.toString(),
            totalCharges: calc.totalCharges.toString(), netAmount: calc.netAmount.toString(),
            totalQuantity: calc.totalQuantity.toString(),
          },
        },
        tx,
      );
      return sale.id;
    });

    return this.findOne(user, saleId);
  }

  async update(user: AuthUser, id: string, dto: UpdateSaleDto) {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.sale.findFirst({
        where: { id, businessId: user.businessId },
        include: { items: true, customer: { select: { id: true, businessName: true } } },
      });
      this.assertSaleEditable(user, existing, dto);
      const allowNegative = (dto.allowNegativeStock ?? false) && this.canOverrideStock(user);

      const itemInputs: SaleItemDto[] = dto.items ?? existing.items.map(saleItemToDto);
      if (dto.items) await this.assertProducts(user.businessId, itemInputs);

      const finalCalc = this.calculate(itemInputs, {
        commission: dto.commission ?? Number(existing.commission),
        labourCharges: dto.labourCharges ?? Number(existing.labourCharges),
        transportationCharges: dto.transportationCharges ?? Number(existing.transportationCharges),
        otherExpenses: dto.otherExpenses ?? Number(existing.otherExpenses),
      });

      const newDate = dto.saleDate ? parseDateInput(dto.saleDate) || existing.saleDate : existing.saleDate;

      // Rebuild stock and COGS only when items change
      if (dto.items) {
        await existing.items.reduce(
          (chain, oldItem) =>
            chain.then(() =>
              this.stock.reverseSaleItem(tx, {
                businessId: user.businessId,
                productId: oldItem.productId,
                quantityQuintal: oldItem.quantityQuintal,
                referenceId: id,
                createdById: user.id,
                notes: `Sale ${existing.invoiceNo} updated - old stock returned`,
              }),
            ),
          Promise.resolve(),
        );
        await tx.saleItem.deleteMany({ where: { saleId: id } });
        await finalCalc.items.reduce(
          (chain, item) =>
            chain.then(async () => {
              const { costRate, costAmount } = await this.stock.applySaleItem(tx, {
                businessId: user.businessId,
                productId: item.productId,
                quantityQuintal: item.quantityQuintal,
                ratePerQuintal: item.ratePerQuintal,
                referenceId: id,
                referenceNo: existing.invoiceNo,
                createdById: user.id,
                allowNegativeStock: allowNegative,
              });
              await tx.saleItem.create({ data: { ...item, saleId: id, costRate, costAmount } });
            }),
          Promise.resolve(),
        );
      }

      const receivedAmount = await this.rebalanceAllocations(tx, id, finalCalc.netAmount);
      const remainingAmount = round2(finalCalc.netAmount.minus(receivedAmount));
      const paymentStatus = this.paymentStatusFor(finalCalc.netAmount, receivedAmount);

      await tx.sale.update({
        where: { id },
        data: {
          saleDate: newDate,
          notes: dto.notes !== undefined ? dto.notes?.trim() || null : existing.notes,
          grossAmount: finalCalc.grossAmount,
          commission: finalCalc.charges.commission,
          labourCharges: finalCalc.charges.labourCharges,
          transportationCharges: finalCalc.charges.transportationCharges,
          otherExpenses: finalCalc.charges.otherExpenses,
          totalCharges: finalCalc.totalCharges,
          netAmount: finalCalc.netAmount,
          totalQuantity: finalCalc.totalQuantity,
          receivedAmount,
          remainingAmount,
          paymentStatus,
          updatedById: user.id,
        },
      });

      const ledgerEntry = await tx.customerLedger.findFirst({
        where: { businessId: user.businessId, referenceType: 'SALE', referenceId: id, type: 'SALE' },
      });
      if (ledgerEntry) {
        await tx.customerLedger.update({
          where: { id: ledgerEntry.id },
          data: {
            transactionDate: newDate,
            debit: round2(finalCalc.netAmount),
            credit: D(0),
            description: `Sale invoice ${existing.invoiceNo} - ${finalCalc.totalQuantity.toString()} QTL`,
          },
        });
      } else {
        await tx.customerLedger.create({
          data: {
            businessId: user.businessId, customerId: existing.customerId, transactionDate: newDate, type: 'SALE',
            referenceType: 'SALE', referenceId: id,
            description: `Sale invoice ${existing.invoiceNo} - ${finalCalc.totalQuantity.toString()} QTL`,
            debit: round2(finalCalc.netAmount), credit: D(0), createdById: user.id,
          },
        });
      }
      await this.ledger.recalcCustomerLedger(tx, user.businessId, existing.customerId);

      if (dto.items) await this.checkLowStock(tx, user.businessId, finalCalc.items.map((i) => i.productId));

      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'UPDATE', entity: 'Sale', entityId: id,
          description: `Updated sale invoice ${existing.invoiceNo}`,
          oldValues: {
            grossAmount: existing.grossAmount.toString(), totalCharges: existing.totalCharges.toString(),
            netAmount: existing.netAmount.toString(), totalQuantity: existing.totalQuantity.toString(),
          },
          newValues: {
            grossAmount: finalCalc.grossAmount.toString(), totalCharges: finalCalc.totalCharges.toString(),
            netAmount: finalCalc.netAmount.toString(), totalQuantity: finalCalc.totalQuantity.toString(),
          },
        },
        tx,
      );
    });

    return this.findOne(user, id);
  }

  async cancel(user: AuthUser, id: string, dto: CancelTransactionDto) {
    await this.prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findFirst({
        where: { id, businessId: user.businessId },
        include: { items: true, allocations: true, customer: { select: { businessName: true } } },
      });
      if (!sale) throw new NotFoundException('Sale not found');
      if (sale.status === 'CANCELLED') throw new BadRequestException('Sale is already cancelled');

      await sale.items.reduce(
        (chain, item) =>
          chain.then(() =>
            this.stock.reverseSaleItem(tx, {
              businessId: user.businessId, productId: item.productId, quantityQuintal: item.quantityQuintal,
              referenceId: sale.id, createdById: user.id, notes: `Sale ${sale.invoiceNo} cancelled`,
            }),
          ),
        Promise.resolve(),
      );

      if (D(sale.netAmount).gt(0)) {
        await tx.customerLedger.create({
          data: {
            businessId: user.businessId, customerId: sale.customerId, transactionDate: new Date(), type: 'REVERSAL',
            referenceType: 'SALE', referenceId: sale.id,
            description: `Sale invoice ${sale.invoiceNo} cancelled - reversal`,
            credit: round2(sale.netAmount), debit: D(0), createdById: user.id,
          },
        });
        await this.ledger.recalcCustomerLedger(tx, user.businessId, sale.customerId);
      }

      const affectedPaymentIds = sale.allocations.map((a) => a.paymentId);
      await tx.paymentAllocation.deleteMany({ where: { saleId: id } });
      await this.refreshAdvanceFlags(tx, affectedPaymentIds);

      await tx.sale.update({
        where: { id },
        data: {
          status: 'CANCELLED', paymentStatus: 'CANCELLED', receivedAmount: D(0), remainingAmount: D(0),
          cancelledAt: new Date(), cancelReason: dto.reason.trim(), updatedById: user.id,
        },
      });

      await this.notifications.notify(
        {
          businessId: user.businessId,
          title: 'Sale cancelled',
          message: `Invoice ${sale.invoiceNo} was cancelled. Reason: ${dto.reason.trim()}.`,
          type: 'TRANSACTION',
          link: `/sales/${sale.id}`,
        },
        tx,
      );
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CANCEL', entity: 'Sale', entityId: id,
          description: `Cancelled sale invoice ${sale.invoiceNo}: ${dto.reason.trim()}`,
          oldValues: { status: sale.status, netAmount: sale.netAmount.toString() },
          newValues: { status: 'CANCELLED', cancelReason: dto.reason.trim() },
        },
        tx,
      );
    });
    return this.findOne(user, id);
  }
}
