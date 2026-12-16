import { BadRequestException, Injectable } from '@nestjs/common';
import { PaymentStatus, Prisma, TransactionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { ExportService, ExportTable } from '../exports/export.service';
import { AuditService } from '../common/services/audit.service';
import { D, round2, round3 } from '../common/utils/money';
import { addDays, endOfDay, monthKey, monthLabel, monthRange, parseDateInput, startOfDay, toDateOnly } from '../common/utils/dates';
import { AuthUser } from '../common/decorators/auth.decorators';
import { CreateExpenseDto } from './dto/report.dto';

const PAYMENT_MODE_LABELS: Record<string, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  BANK_TRANSFER: 'Bank Transfer',
  NEFT_RTGS: 'NEFT / RTGS',
  CHEQUE: 'Cheque',
  OTHER: 'Other',
};

const STATUS_LABELS: Record<string, string> = {
  PAID: 'Paid',
  PARTIALLY_PAID: 'Partially Paid',
  PENDING: 'Pending',
  CANCELLED: 'Cancelled',
  DRAFT: 'Draft',
  CONFIRMED: 'Confirmed',
};

type DateFilterClause = Record<string, never>;

/** Adds a report filter clause only when the query actually supplied a value. */
function when<T extends object>(active: unknown, clause: T): T | DateFilterClause {
  return active ? clause : {};
}

type CustomReportQuery = {
  from?: string;
  to?: string;
  farmerId?: string;
  customerId?: string;
  productId?: string;
  transactionType?: 'PURCHASE' | 'SALE';
  paymentStatus?: PaymentStatus;
  paymentMode?: string;
  includeCancelled?: string;
};

interface DateRange {
  from: string;
  to: string;
  fromDate: Date;
  toDate: Date;
}

type OverviewPurchaseRow = { transactionDate: Date; netAmount: Prisma.Decimal; totalQuantity: Prisma.Decimal; totalDeductions: Prisma.Decimal };

type OverviewSaleRow = { saleDate: Date; netAmount: Prisma.Decimal; totalQuantity: Prisma.Decimal; commission: Prisma.Decimal };

type ProductPurchaseGroup = { productId: string; _sum: { quantityQuintal: Prisma.Decimal | null; grossAmount: Prisma.Decimal | null } };

type ProductSaleGroup = { productId: string; _sum: { quantityQuintal: Prisma.Decimal | null; grossAmount: Prisma.Decimal | null; costAmount: Prisma.Decimal | null } };

type FarmerPurchaseGroup = {
  farmerId: string;
  _count: { _all: number };
  _sum: { netAmount: Prisma.Decimal | null; totalQuantity: Prisma.Decimal | null; paidAmount: Prisma.Decimal | null; remainingAmount: Prisma.Decimal | null };
};

type CustomerSaleGroup = {
  customerId: string;
  _count: { _all: number };
  _sum: { netAmount: Prisma.Decimal | null; totalQuantity: Prisma.Decimal | null; receivedAmount: Prisma.Decimal | null; remainingAmount: Prisma.Decimal | null };
};

type OverviewPaymentRow = { direction: string; paymentMode: string; amount: Prisma.Decimal };

function money(value: Prisma.Decimal | number | string | null | undefined): number {
  return round2(value ?? 0).toNumber();
}

function qty(value: Prisma.Decimal | number | string | null | undefined): number {
  return Number(round3(value ?? 0));
}

function dateLabel(value: Date | string): string {
  const d = value instanceof Date ? value : new Date(value);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Flattens a payment row into the custom report grid columns. */
function customPaymentRow(p: {
  id: string; paymentDate: Date; paymentNo: string; direction: string; amount: Prisma.Decimal; paymentMode: string;
  referenceNumber: string | null; isAdvance: boolean; status: string;
  farmer: { name: string; farmerCode: string } | null; customer: { businessName: string; customerCode: string } | null;
}) {
  const isFarmerPayment = p.direction === 'FARMER_PAYMENT';
  return {
    id: p.id,
    paymentDate: p.paymentDate,
    paymentNo: p.paymentNo,
    direction: p.direction,
    partyType: isFarmerPayment ? 'Farmer' : 'Customer',
    partyName: isFarmerPayment ? p.farmer?.name || '-' : p.customer?.businessName || '-',
    partyCode: isFarmerPayment ? p.farmer?.farmerCode || '' : p.customer?.customerCode || '',
    amount: money(p.amount),
    paymentMode: p.paymentMode,
    referenceNumber: p.referenceNumber,
    isAdvance: p.isAdvance,
    status: p.status,
  };
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly exports: ExportService,
    private readonly audit: AuditService,
  ) {}

  // ------------------------------ Helpers ------------------------------

  private resolveRange(from?: string, to?: string, defaultDays = 30): DateRange {
    const today = startOfDay();
    let fromDate = from ? parseDateInput(from) : addDays(today, -(defaultDays - 1));
    let toDateBase = to ? parseDateInput(to) : today;
    if (!fromDate) fromDate = addDays(today, -(defaultDays - 1));
    if (!toDateBase) toDateBase = today;
    if (fromDate > toDateBase) {
      const tmp = fromDate;
      fromDate = toDateBase;
      toDateBase = tmp;
    }
    return {
      from: toDateOnly(fromDate),
      to: toDateOnly(toDateBase),
      fromDate: startOfDay(toDateOnly(fromDate)),
      toDate: endOfDay(toDateOnly(toDateBase)),
    };
  }

  private listDays(range: DateRange): string[] {
    const days: string[] = [];
    const end = startOfDay(range.to);
    let cursor = startOfDay(range.from);
    let guard = 0;
    while (cursor <= end && guard < 400) {
      days.push(toDateOnly(cursor));
      cursor = addDays(cursor, 1);
      guard += 1;
    }
    return days;
  }

  private listMonths(range: DateRange): string[] {
    const months: string[] = [];
    let cursor = new Date(range.fromDate.getFullYear(), range.fromDate.getMonth(), 1);
    const end = new Date(range.toDate.getFullYear(), range.toDate.getMonth(), 1);
    let guard = 0;
    while (cursor <= end && guard < 60) {
      months.push(monthKey(cursor));
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
      guard += 1;
    }
    return months;
  }

  private async computePnl(businessId: string, fromDate: Date, toDate: Date) {
    const [salesAgg, cogsAgg, purchaseAgg, deductionGroups, expenseAgg] = await Promise.all([
      this.prisma.sale.aggregate({
        where: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } },
        _sum: { grossAmount: true, totalCharges: true, netAmount: true, receivedAmount: true, remainingAmount: true, totalQuantity: true },
        _count: true,
      }),
      this.prisma.saleItem.aggregate({
        where: { sale: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } } },
        _sum: { costAmount: true },
      }),
      this.prisma.purchase.aggregate({
        where: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } },
        _sum: { grossAmount: true, totalDeductions: true, netAmount: true, paidAmount: true, remainingAmount: true, totalQuantity: true },
        _count: true,
      }),
      this.prisma.purchaseDeduction.groupBy({
        by: ['type'],
        where: { purchase: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } } },
        _sum: { amount: true },
      }),
      this.prisma.expense.aggregate({
        where: { businessId, expenseDate: { gte: fromDate, lte: toDate } },
        _sum: { amount: true },
        _count: true,
      }),
    ]);

    const salesNet = D(salesAgg._sum.netAmount || 0);
    const cogs = D(cogsAgg._sum.costAmount || 0);
    const grossProfit = round2(salesNet.minus(cogs));
    const purchaseDeductions = D(purchaseAgg._sum.totalDeductions || 0);
    const expenses = D(expenseAgg._sum.amount || 0);
    const netProfit = round2(grossProfit.plus(purchaseDeductions).minus(expenses));
    const commission = D(deductionGroups.find((g) => g.type === 'COMMISSION')?._sum.amount || 0);

    return {
      sales: {
        count: salesAgg._count,
        quantity: qty(salesAgg._sum.totalQuantity),
        grossAmount: money(salesAgg._sum.grossAmount),
        totalCharges: money(salesAgg._sum.totalCharges),
        netAmount: money(salesNet),
        receivedAmount: money(salesAgg._sum.receivedAmount),
        remainingAmount: money(salesAgg._sum.remainingAmount),
      },
      purchases: {
        count: purchaseAgg._count,
        quantity: qty(purchaseAgg._sum.totalQuantity),
        grossAmount: money(purchaseAgg._sum.grossAmount),
        totalDeductions: money(purchaseDeductions),
        commissionEarned: money(commission),
        netAmount: money(purchaseAgg._sum.netAmount),
        paidAmount: money(purchaseAgg._sum.paidAmount),
        remainingAmount: money(purchaseAgg._sum.remainingAmount),
      },
      deductionBreakdown: deductionGroups.map((g) => ({
        type: g.type,
        amount: money(g._sum.amount),
      })),
      pnl: {
        salesNet: money(salesNet),
        cogs: money(cogs),
        grossProfit: money(grossProfit),
        purchaseDeductions: money(purchaseDeductions),
        purchaseCommission: money(commission),
        expenses: money(expenses),
        expenseCount: expenseAgg._count,
        netProfit: money(netProfit),
      },
    };
  }

  private async outstandingSummary(businessId: string) {
    const [purchaseAgg, saleAgg, farmerAdvance, customerAdvance] = await Promise.all([
      this.prisma.purchase.aggregate({
        where: { businessId, status: 'CONFIRMED', remainingAmount: { gt: 0 } },
        _sum: { remainingAmount: true },
        _count: true,
      }),
      this.prisma.sale.aggregate({
        where: { businessId, status: 'CONFIRMED', remainingAmount: { gt: 0 } },
        _sum: { remainingAmount: true },
        _count: true,
      }),
      this.prisma.payment.aggregate({
        where: { businessId, direction: 'FARMER_PAYMENT', status: 'CONFIRMED', isAdvance: true },
        _sum: { amount: true },
      }),
      this.prisma.payment.aggregate({
        where: { businessId, direction: 'CUSTOMER_RECEIPT', status: 'CONFIRMED', isAdvance: true },
        _sum: { amount: true },
      }),
    ]);
    return {
      farmerPayable: money(purchaseAgg._sum.remainingAmount),
      farmerPendingInvoices: purchaseAgg._count,
      customerReceivable: money(saleAgg._sum.remainingAmount),
      customerPendingInvoices: saleAgg._count,
      farmerPaymentsMarkedAdvance: money(farmerAdvance._sum.amount),
      customerReceiptsMarkedAdvance: money(customerAdvance._sum.amount),
    };
  }

  // ------------------------------ Overview ------------------------------

  async overview(user: AuthUser, query: { from?: string; to?: string }) {
    const businessId = user.businessId;
    const range = this.resolveRange(query.from, query.to, 30);
    const { fromDate, toDate } = range;

    const [pnlData, outstanding, paymentsAgg, purchases, sales, purchaseItemsGroups, saleItemsGroups, farmerGroups, customerGroups, paymentGroups, days] =
      await Promise.all([
        this.computePnl(businessId, fromDate, toDate),
        this.outstandingSummary(businessId),
        this.prisma.payment.groupBy({
          by: ['direction'],
          where: { businessId, status: 'CONFIRMED', paymentDate: { gte: fromDate, lte: toDate } },
          _sum: { amount: true },
          _count: { _all: true },
        }),
        this.prisma.purchase.findMany({
          where: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } },
          select: { transactionDate: true, netAmount: true, totalQuantity: true, totalDeductions: true },
        }),
        this.prisma.sale.findMany({
          where: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } },
          select: { saleDate: true, netAmount: true, totalQuantity: true, commission: true },
        }),
        this.prisma.purchaseItem.groupBy({
          by: ['productId'],
          where: { purchase: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } } },
          _sum: { quantityQuintal: true, grossAmount: true },
        }),
        this.prisma.saleItem.groupBy({
          by: ['productId'],
          where: { sale: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } } },
          _sum: { quantityQuintal: true, grossAmount: true, costAmount: true },
        }),
        this.prisma.purchase.groupBy({
          by: ['farmerId'],
          where: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } },
          _sum: { netAmount: true, totalQuantity: true, paidAmount: true, remainingAmount: true },
          _count: { _all: true },
          orderBy: { _sum: { netAmount: 'desc' } },
          take: 8,
        }),
        this.prisma.sale.groupBy({
          by: ['customerId'],
          where: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } },
          _sum: { netAmount: true, totalQuantity: true, receivedAmount: true, remainingAmount: true },
          _count: { _all: true },
          orderBy: { _sum: { netAmount: 'desc' } },
          take: 8,
        }),
        this.prisma.payment.findMany({
          where: { businessId, status: 'CONFIRMED', paymentDate: { gte: fromDate, lte: toDate } },
          select: { direction: true, paymentMode: true, amount: true },
        }),
        Promise.resolve(this.listDays(range)),
      ]);

    const inventoryRows = await this.prisma.inventory.findMany({
      where: { businessId },
      include: { product: { select: { lowStockThreshold: true } } },
    });
    const business = await this.prisma.business.findUnique({ where: { id: businessId }, select: { lowStockThreshold: true } });
    const { totalStockQty, stockValue, lowStockCount } = this.inventorySnapshot(inventoryRows, D(business?.lowStockThreshold ?? 0));

    const farmerPaidAgg = paymentsAgg.find((p) => p.direction === 'FARMER_PAYMENT');
    const customerReceivedAgg = paymentsAgg.find((p) => p.direction === 'CUSTOMER_RECEIPT');

    const daily = this.buildDailySeries(days, purchases, sales);

    // Monthly aggregation
    const monthly = this.buildMonthlySeries(this.listMonths(range), purchases, sales);

    // Product & party breakdowns
    const { productPurchases, productSales } = await this.productBreakdown(purchaseItemsGroups, saleItemsGroups);
    const { topFarmers, topCustomers } = await this.partyBreakdown(farmerGroups, customerGroups);

    // Payment mode + status breakdowns
    const paymentModes = this.paymentModeBreakdown(paymentGroups);

    const purchaseStatusGroups = await this.prisma.purchase.groupBy({
      by: ['paymentStatus'],
      where: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } },
      _count: { _all: true },
      _sum: { remainingAmount: true, netAmount: true },
    });

    return {
      range: { from: range.from, to: range.to },
      summary: {
        purchases: pnlData.purchases,
        sales: pnlData.sales,
        payments: {
          farmerPaid: money(farmerPaidAgg?._sum.amount),
          farmerPaymentCount: farmerPaidAgg?._count._all || 0,
          customerReceived: money(customerReceivedAgg?._sum.amount),
          customerReceiptCount: customerReceivedAgg?._count._all || 0,
        },
        pnl: pnlData.pnl,
        outstanding,
        inventory: {
          totalStockQty: qty(totalStockQty),
          stockValue: money(stockValue),
          lowStockCount,
        },
      },
      charts: {
        daily,
        monthly,
        productPurchases,
        productSales,
        topFarmers,
        topCustomers,
        paymentModes,
        deductionBreakdown: pnlData.deductionBreakdown,
        paymentStatus: purchaseStatusGroups.map((g) => ({
          status: g.paymentStatus,
          label: STATUS_LABELS[g.paymentStatus] || g.paymentStatus,
          count: g._count._all,
          outstanding: money(g._sum.remainingAmount),
          total: money(g._sum.netAmount),
        })),
      },
    };
  }

  // ------------------------------ Overview building blocks ------------------------------

  /** Stock totals and low-stock count for the overview cards. */
  private inventorySnapshot(
    rows: Array<{ availableStock: Prisma.Decimal; stockValue: Prisma.Decimal; product: { lowStockThreshold?: number | string | Prisma.Decimal | null } }>,
    defaultThreshold: Prisma.Decimal,
  ) {
    let totalStockQty = D(0);
    let stockValue = D(0);
    let lowStockCount = 0;
    for (const inv of rows) {
      totalStockQty = totalStockQty.plus(inv.availableStock);
      stockValue = stockValue.plus(inv.stockValue);
      const available = D(inv.availableStock);
      const threshold = D(inv.product.lowStockThreshold ?? defaultThreshold);
      if (threshold.gt(0) && available.lte(threshold)) lowStockCount += 1;
    }
    return { totalStockQty, stockValue, lowStockCount };
  }

  /** Purchases vs sales per day for the chart. */
  private buildDailySeries(days: string[], purchases: OverviewPurchaseRow[], sales: OverviewSaleRow[]) {
    const dayMap = new Map<string, { purchaseAmount: Prisma.Decimal; purchaseQty: Prisma.Decimal; saleAmount: Prisma.Decimal; saleQty: Prisma.Decimal; commission: Prisma.Decimal }>();
    for (const day of days) dayMap.set(day, { purchaseAmount: D(0), purchaseQty: D(0), saleAmount: D(0), saleQty: D(0), commission: D(0) });
    for (const p of purchases) {
      const row = dayMap.get(toDateOnly(p.transactionDate));
      if (row) {
        row.purchaseAmount = row.purchaseAmount.plus(p.netAmount);
        row.purchaseQty = row.purchaseQty.plus(p.totalQuantity);
      }
    }
    for (const s of sales) {
      const row = dayMap.get(toDateOnly(s.saleDate));
      if (row) {
        row.saleAmount = row.saleAmount.plus(s.netAmount);
        row.saleQty = row.saleQty.plus(s.totalQuantity);
        row.commission = row.commission.plus(s.commission);
      }
    }
    return Array.from(dayMap.entries()).map(([date, v]) => ({
      date,
      label: date.slice(8) + '/' + date.slice(5, 7),
      purchaseAmount: money(v.purchaseAmount),
      purchaseQty: qty(v.purchaseQty),
      saleAmount: money(v.saleAmount),
      saleQty: qty(v.saleQty),
    }));
  }

  /** Purchases vs sales per month for the chart. */
  private buildMonthlySeries(months: string[], purchases: OverviewPurchaseRow[], sales: OverviewSaleRow[]) {
    const monthMap = new Map<string, { purchaseAmount: Prisma.Decimal; saleAmount: Prisma.Decimal; revenue: Prisma.Decimal; commission: Prisma.Decimal }>();
    for (const m of months) monthMap.set(m, { purchaseAmount: D(0), saleAmount: D(0), revenue: D(0), commission: D(0) });
    for (const p of purchases) {
      const row = monthMap.get(monthKey(p.transactionDate));
      if (row) {
        row.purchaseAmount = row.purchaseAmount.plus(p.netAmount);
        row.commission = row.commission.plus(p.totalDeductions);
      }
    }
    for (const s of sales) {
      const row = monthMap.get(monthKey(s.saleDate));
      if (row) {
        row.saleAmount = row.saleAmount.plus(s.netAmount);
        row.revenue = row.revenue.plus(s.netAmount);
      }
    }
    return months.map((m) => {
      const v = monthMap.get(m);
      return {
        month: m,
        label: monthLabel(m),
        purchaseAmount: money(v.purchaseAmount),
        saleAmount: money(v.saleAmount),
        revenue: money(v.revenue),
        commission: money(v.commission),
      };
    });
  }

  /** Per-product purchase and sales lines, richest first. */
  private async productBreakdown(purchaseGroups: ProductPurchaseGroup[], saleGroups: ProductSaleGroup[]) {
    const productIds = Array.from(new Set([...purchaseGroups, ...saleGroups].map((g) => g.productId)));
    const products = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, localName: true } })
      : [];
    const productNames = new Map(products.map((p) => [p.id, p.name]));
    const productPurchases = purchaseGroups
      .map((g) => ({
        productId: g.productId,
        name: productNames.get(g.productId) || 'Unknown',
        quantity: qty(g._sum.quantityQuintal),
        amount: money(g._sum.grossAmount),
      }))
      .sort((a, b) => b.amount - a.amount);
    const productSales = saleGroups
      .map((g) => {
        const amount = D(g._sum.grossAmount || 0);
        const cost = D(g._sum.costAmount || 0);
        return {
          productId: g.productId,
          name: productNames.get(g.productId) || 'Unknown',
          quantity: qty(g._sum.quantityQuintal),
          amount: money(amount),
          cost: money(cost),
          margin: money(amount.minus(cost)),
        };
      })
      .sort((a, b) => b.amount - a.amount);
    return { productPurchases, productSales };
  }

  /** Top farmers and top customers of the range, with party details attached. */
  private async partyBreakdown(farmerGroups: FarmerPurchaseGroup[], customerGroups: CustomerSaleGroup[]) {
    const farmerIds = farmerGroups.map((g) => g.farmerId);
    const customerIds = customerGroups.map((g) => g.customerId);
    const [farmers, customers] = await Promise.all([
      farmerIds.length ? this.prisma.farmer.findMany({ where: { id: { in: farmerIds } }, select: { id: true, name: true, farmerCode: true, village: true } }) : Promise.resolve([]),
      customerIds.length ? this.prisma.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, businessName: true, customerCode: true, villageCity: true } }) : Promise.resolve([]),
    ]);
    const farmerMap = new Map(farmers.map((f) => [f.id, f]));
    const customerMap = new Map(customers.map((c) => [c.id, c]));

    const topFarmers = farmerGroups.map((g) => {
      const f = farmerMap.get(g.farmerId);
      return {
        id: g.farmerId,
        name: f?.name || 'Unknown',
        code: f?.farmerCode || '',
        village: f?.village || '',
        purchases: g._count._all,
        quantity: qty(g._sum.totalQuantity),
        netAmount: money(g._sum.netAmount),
        paidAmount: money(g._sum.paidAmount),
        pendingAmount: money(g._sum.remainingAmount),
      };
    });
    const topCustomers = customerGroups.map((g) => {
      const c = customerMap.get(g.customerId);
      return {
        id: g.customerId,
        name: c?.businessName || 'Unknown',
        code: c?.customerCode || '',
        city: c?.villageCity || '',
        invoices: g._count._all,
        quantity: qty(g._sum.totalQuantity),
        netAmount: money(g._sum.netAmount),
        receivedAmount: money(g._sum.receivedAmount),
        outstandingAmount: money(g._sum.remainingAmount),
      };
    });
    return { topFarmers, topCustomers };
  }

  /** Cash/UPI/bank totals split by payment direction. */
  private paymentModeBreakdown(payments: OverviewPaymentRow[]) {
    const modeMap = new Map<string, { mode: string; farmerPaid: Prisma.Decimal; customerReceived: Prisma.Decimal; total: Prisma.Decimal; count: number }>();
    for (const p of payments) {
      const cur = modeMap.get(p.paymentMode) || { mode: p.paymentMode, farmerPaid: D(0), customerReceived: D(0), total: D(0), count: 0 };
      const amt = D(p.amount);
      if (p.direction === 'FARMER_PAYMENT') cur.farmerPaid = cur.farmerPaid.plus(amt);
      else cur.customerReceived = cur.customerReceived.plus(amt);
      cur.total = cur.total.plus(amt);
      cur.count += 1;
      modeMap.set(p.paymentMode, cur);
    }
    return Array.from(modeMap.values()).map((m) => ({
      mode: m.mode,
      label: PAYMENT_MODE_LABELS[m.mode] || m.mode,
      farmerPaid: money(m.farmerPaid),
      customerReceived: money(m.customerReceived),
      total: money(m.total),
      count: m.count,
    }));
  }

  // ------------------------------ Daily Report ------------------------------

  async daily(user: AuthUser, query: { date?: string }) {
    const businessId = user.businessId;
    const dateStr = query.date && parseDateInput(query.date) ? toDateOnly(parseDateInput(query.date)!) : toDateOnly(new Date());
    const fromDate = startOfDay(dateStr);
    const toDate = endOfDay(dateStr);

    const [purchases, sales, payments, movements, pnlData, outstanding, business] = await Promise.all([
      this.prisma.purchase.findMany({
        where: { businessId, transactionDate: { gte: fromDate, lte: toDate } },
        include: {
          farmer: { select: { id: true, name: true, farmerCode: true, mobile: true, village: true } },
          items: { include: { product: { select: { id: true, name: true } } } },
          createdBy: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }],
      }),
      this.prisma.sale.findMany({
        where: { businessId, saleDate: { gte: fromDate, lte: toDate } },
        include: {
          customer: { select: { id: true, businessName: true, customerCode: true, mobile: true } },
          items: { include: { product: { select: { id: true, name: true } } } },
          createdBy: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }],
      }),
      this.prisma.payment.findMany({
        where: { businessId, paymentDate: { gte: fromDate, lte: toDate } },
        include: {
          farmer: { select: { id: true, name: true, farmerCode: true } },
          customer: { select: { id: true, businessName: true, customerCode: true } },
          createdBy: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }],
      }),
      this.prisma.inventoryMovement.findMany({
        where: { businessId, createdAt: { gte: fromDate, lte: toDate } },
        include: {
          product: { select: { id: true, name: true, productCode: true } },
          createdBy: { select: { name: true } },
        },
        orderBy: [{ createdAt: 'desc' }],
        take: 300,
      }),
      this.computePnl(businessId, fromDate, toDate),
      this.outstandingSummary(businessId),
      this.prisma.business.findUnique({ where: { id: businessId } }),
    ]);

    const confirmedPurchases = purchases.filter((p) => p.status === 'CONFIRMED');
    const confirmedSales = sales.filter((s) => s.status === 'CONFIRMED');
    const confirmedPayments = payments.filter((p) => p.status === 'CONFIRMED');

    const purchaseTotals = confirmedPurchases.reduce(
      (acc, p) => ({
        quantity: acc.quantity.plus(p.totalQuantity),
        grossAmount: acc.grossAmount.plus(p.grossAmount),
        totalDeductions: acc.totalDeductions.plus(p.totalDeductions),
        netAmount: acc.netAmount.plus(p.netAmount),
        paidAmount: acc.paidAmount.plus(p.paidAmount),
        remainingAmount: acc.remainingAmount.plus(p.remainingAmount),
      }),
      { quantity: D(0), grossAmount: D(0), totalDeductions: D(0), netAmount: D(0), paidAmount: D(0), remainingAmount: D(0) },
    );
    const saleTotals = confirmedSales.reduce(
      (acc, s) => ({
        quantity: acc.quantity.plus(s.totalQuantity),
        grossAmount: acc.grossAmount.plus(s.grossAmount),
        totalCharges: acc.totalCharges.plus(s.totalCharges),
        netAmount: acc.netAmount.plus(s.netAmount),
        receivedAmount: acc.receivedAmount.plus(s.receivedAmount),
        remainingAmount: acc.remainingAmount.plus(s.remainingAmount),
      }),
      { quantity: D(0), grossAmount: D(0), totalCharges: D(0), netAmount: D(0), receivedAmount: D(0), remainingAmount: D(0) },
    );
    const farmerPayments = confirmedPayments.filter((p) => p.direction === 'FARMER_PAYMENT');
    const customerReceipts = confirmedPayments.filter((p) => p.direction === 'CUSTOMER_RECEIPT');
    const farmerPaidToday = farmerPayments.reduce((acc, p) => acc.plus(p.amount), D(0));
    const customerReceivedToday = customerReceipts.reduce((acc, p) => acc.plus(p.amount), D(0));

    const stockSummary = movements.reduce(
      (acc, m) => {
        const q = D(m.quantityQuintal);
        if (m.type === 'PURCHASE') acc.purchases = acc.purchases.plus(q);
        else if (m.type === 'SALE') acc.sales = acc.sales.plus(q.negated());
        else if (m.type === 'RETURN') acc.returns = acc.returns.plus(q);
        else if (m.type === 'ADJUSTMENT_IN' || m.type === 'ADJUSTMENT_OUT' || m.type === 'OPENING') acc.adjustments = acc.adjustments.plus(q);
        return acc;
      },
      { purchases: D(0), sales: D(0), returns: D(0), adjustments: D(0) },
    );

    return {
      date: dateStr,
      business: business ? { name: business.name, merchantName: business.merchantName, mandiName: business.mandiName, address: business.address, mobile: business.mobile, gstNumber: business.gstNumber } : null,
      summary: {
        purchases: {
          count: confirmedPurchases.length,
          quantity: qty(purchaseTotals.quantity),
          grossAmount: money(purchaseTotals.grossAmount),
          totalDeductions: money(purchaseTotals.totalDeductions),
          netAmount: money(purchaseTotals.netAmount),
          paidAmount: money(purchaseTotals.paidAmount),
          remainingAmount: money(purchaseTotals.remainingAmount),
        },
        sales: {
          count: confirmedSales.length,
          quantity: qty(saleTotals.quantity),
          grossAmount: money(saleTotals.grossAmount),
          totalCharges: money(saleTotals.totalCharges),
          netAmount: money(saleTotals.netAmount),
          receivedAmount: money(saleTotals.receivedAmount),
          remainingAmount: money(saleTotals.remainingAmount),
        },
        payments: {
          farmerPaid: money(farmerPaidToday),
          farmerPaymentCount: farmerPayments.length,
          customerReceived: money(customerReceivedToday),
          customerReceiptCount: customerReceipts.length,
          count: payments.length,
        },
        pnl: pnlData.pnl,
        stock: {
          purchasesQty: qty(stockSummary.purchases),
          salesQty: qty(stockSummary.sales),
          returnsQty: qty(stockSummary.returns),
          adjustmentsQty: qty(stockSummary.adjustments),
          netMovementQty: qty(stockSummary.purchases.minus(stockSummary.sales).plus(stockSummary.returns).plus(stockSummary.adjustments)),
        },
        outstanding,
      },
      purchases: purchases.map((p) => ({
        id: p.id,
        purchaseNo: p.purchaseNo,
        transactionDate: p.transactionDate,
        transactionTime: p.transactionTime,
        farmerName: p.farmer.name,
        farmerCode: p.farmer.farmerCode,
        village: p.farmer.village,
        mobile: p.farmer.mobile,
        productNames: p.items.map((i) => i.product.name).join(', '),
        quantity: qty(p.totalQuantity),
        grossAmount: money(p.grossAmount),
        totalDeductions: money(p.totalDeductions),
        netAmount: money(p.netAmount),
        paidAmount: money(p.paidAmount),
        remainingAmount: money(p.remainingAmount),
        paymentStatus: p.paymentStatus,
        status: p.status,
        createdBy: p.createdBy?.name || '-',
      })),
      sales: sales.map((s) => ({
        id: s.id,
        invoiceNo: s.invoiceNo,
        saleDate: s.saleDate,
        customerName: s.customer.businessName,
        customerCode: s.customer.customerCode,
        productNames: s.items.map((i) => i.product.name).join(', '),
        quantity: qty(s.totalQuantity),
        grossAmount: money(s.grossAmount),
        totalCharges: money(s.totalCharges),
        netAmount: money(s.netAmount),
        receivedAmount: money(s.receivedAmount),
        remainingAmount: money(s.remainingAmount),
        paymentStatus: s.paymentStatus,
        status: s.status,
        createdBy: s.createdBy?.name || '-',
      })),
      payments: payments.map((p) => ({
        id: p.id,
        paymentNo: p.paymentNo,
        paymentDate: p.paymentDate,
        direction: p.direction,
        partyName: p.direction === 'FARMER_PAYMENT' ? p.farmer?.name : p.customer?.businessName,
        partyCode: p.direction === 'FARMER_PAYMENT' ? p.farmer?.farmerCode : p.customer?.customerCode,
        amount: money(p.amount),
        paymentMode: p.paymentMode,
        referenceNumber: p.referenceNumber,
        status: p.status,
        isAdvance: p.isAdvance,
        createdBy: p.createdBy?.name || '-',
      })),
      stockMovements: movements.map((m) => ({
        id: m.id,
        createdAt: m.createdAt,
        productName: m.product.name,
        productCode: m.product.productCode,
        type: m.type,
        quantityQuintal: qty(m.quantityQuintal),
        ratePerQuintal: m.ratePerQuintal !== null ? money(m.ratePerQuintal) : null,
        value: m.value !== null ? money(m.value) : null,
        referenceType: m.referenceType,
        referenceId: m.referenceId,
        notes: m.notes,
        createdBy: m.createdBy?.name || '-',
      })),
      profit: pnlData.pnl,
    };
  }

  // ------------------------------ Monthly Report ------------------------------

  async monthly(user: AuthUser, query: { month?: string }) {
    const businessId = user.businessId;
    const rangeInfo = monthRange(query.month);
    const fromDate = rangeInfo.start;
    const toDate = rangeInfo.end;
    const month = rangeInfo.label;

    const [pnlData, payments, saleItems, farmerGroups, customerGroups, purchaseGroups, saleGroups, business] = await Promise.all([
      this.computePnl(businessId, fromDate, toDate),
      this.prisma.payment.findMany({
        where: { businessId, status: 'CONFIRMED', paymentDate: { gte: fromDate, lte: toDate } },
        select: { direction: true, paymentMode: true, amount: true, isAdvance: true },
      }),
      this.prisma.saleItem.findMany({
        where: { sale: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } } },
        select: { productId: true, costAmount: true, sale: { select: { saleDate: true } } },
      }),
      this.prisma.purchase.groupBy({
        by: ['farmerId'],
        where: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } },
        _count: { _all: true },
        _sum: { totalQuantity: true, grossAmount: true, totalDeductions: true, netAmount: true, paidAmount: true, remainingAmount: true },
        orderBy: { _sum: { netAmount: 'desc' } },
      }),
      this.prisma.sale.groupBy({
        by: ['customerId'],
        where: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } },
        _count: { _all: true },
        _sum: { totalQuantity: true, grossAmount: true, totalCharges: true, netAmount: true, receivedAmount: true, remainingAmount: true },
        orderBy: { _sum: { netAmount: 'desc' } },
      }),
      this.prisma.purchaseItem.groupBy({
        by: ['productId'],
        where: { purchase: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } } },
        _sum: { quantityQuintal: true, grossAmount: true },
      }),
      this.prisma.saleItem.groupBy({
        by: ['productId'],
        where: { sale: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } } },
        _sum: { quantityQuintal: true, grossAmount: true, costAmount: true },
      }),
      this.prisma.business.findUnique({ where: { id: businessId } }),
    ]);

    // Daily series for the month
    const daysInMonth = toDate.getDate();
    const dayMap = new Map<string, { purchaseAmount: Prisma.Decimal; purchaseQty: Prisma.Decimal; saleAmount: Prisma.Decimal; saleQty: Prisma.Decimal; cogs: Prisma.Decimal }>();
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${month}-${String(d).padStart(2, '0')}`;
      dayMap.set(key, { purchaseAmount: D(0), purchaseQty: D(0), saleAmount: D(0), saleQty: D(0), cogs: D(0) });
    }
    const [monthPurchases, monthSales] = await Promise.all([
      this.prisma.purchase.findMany({
        where: { businessId, status: 'CONFIRMED', transactionDate: { gte: fromDate, lte: toDate } },
        select: { transactionDate: true, netAmount: true, totalQuantity: true },
      }),
      this.prisma.sale.findMany({
        where: { businessId, status: 'CONFIRMED', saleDate: { gte: fromDate, lte: toDate } },
        select: { saleDate: true, netAmount: true, totalQuantity: true },
      }),
    ]);
    for (const p of monthPurchases) {
      const row = dayMap.get(toDateOnly(p.transactionDate));
      if (row) {
        row.purchaseAmount = row.purchaseAmount.plus(p.netAmount);
        row.purchaseQty = row.purchaseQty.plus(p.totalQuantity);
      }
    }
    for (const s of monthSales) {
      const row = dayMap.get(toDateOnly(s.saleDate));
      if (row) {
        row.saleAmount = row.saleAmount.plus(s.netAmount);
        row.saleQty = row.saleQty.plus(s.totalQuantity);
      }
    }
    for (const item of saleItems) {
      const row = dayMap.get(toDateOnly(item.sale.saleDate));
      if (row) row.cogs = row.cogs.plus(item.costAmount);
    }
    const dailyBreakdown = Array.from(dayMap.entries()).map(([date, v]) => ({
      date,
      day: Number(date.slice(8)),
      purchaseAmount: money(v.purchaseAmount),
      purchaseQty: qty(v.purchaseQty),
      saleAmount: money(v.saleAmount),
      saleQty: qty(v.saleQty),
      grossProfit: money(D(v.saleAmount).minus(v.cogs)),
    }));

    // Payment summary by mode and direction
    const paymentRows = payments.map((p) => ({
      direction: p.direction,
      mode: p.paymentMode,
      amount: D(p.amount),
      isAdvance: p.isAdvance,
    }));
    const modes = Array.from(new Set(paymentRows.map((p) => p.mode)));
    const paymentByMode = modes.map((mode) => {
      const rows = paymentRows.filter((p) => p.mode === mode);
      const farmerPaid = rows.filter((r) => r.direction === 'FARMER_PAYMENT').reduce((a, r) => a.plus(r.amount), D(0));
      const customerReceived = rows.filter((r) => r.direction === 'CUSTOMER_RECEIPT').reduce((a, r) => a.plus(r.amount), D(0));
      return {
        mode,
        label: PAYMENT_MODE_LABELS[mode] || mode,
        count: rows.length,
        farmerPaid: money(farmerPaid),
        customerReceived: money(customerReceived),
        total: money(farmerPaid.plus(customerReceived)),
      };
    });
    const farmerPayments = paymentRows.filter((r) => r.direction === 'FARMER_PAYMENT');
    const customerReceipts = paymentRows.filter((r) => r.direction === 'CUSTOMER_RECEIPT');
    const farmerPaidTotal = farmerPayments.reduce((a, r) => a.plus(r.amount), D(0));
    const customerReceivedTotal = customerReceipts.reduce((a, r) => a.plus(r.amount), D(0));

    const [farmerIds, customerIds, productIds] = [
      farmerGroups.map((g) => g.farmerId),
      customerGroups.map((g) => g.customerId),
      Array.from(new Set([...purchaseGroups, ...saleGroups].map((g) => g.productId))),
    ];
    const [farmers, customers, products] = await Promise.all([
      farmerIds.length ? this.prisma.farmer.findMany({ where: { id: { in: farmerIds } }, select: { id: true, name: true, farmerCode: true, village: true } }) : Promise.resolve([]),
      customerIds.length ? this.prisma.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, businessName: true, customerCode: true, villageCity: true } }) : Promise.resolve([]),
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, productCode: true } }) : Promise.resolve([]),
    ]);
    const farmerMap = new Map(farmers.map((f) => [f.id, f]));
    const customerMap = new Map(customers.map((c) => [c.id, c]));
    const productMap = new Map(products.map((p) => [p.id, p]));

    const farmerWise = farmerGroups.map((g) => {
      const f = farmerMap.get(g.farmerId);
      return {
        farmerId: g.farmerId,
        farmerName: f?.name || 'Unknown',
        farmerCode: f?.farmerCode || '',
        village: f?.village || '',
        purchases: g._count._all,
        quantity: qty(g._sum.totalQuantity),
        grossAmount: money(g._sum.grossAmount),
        totalDeductions: money(g._sum.totalDeductions),
        netAmount: money(g._sum.netAmount),
        paidAmount: money(g._sum.paidAmount),
        remainingAmount: money(g._sum.remainingAmount),
      };
    });
    const customerWise = customerGroups.map((g) => {
      const c = customerMap.get(g.customerId);
      return {
        customerId: g.customerId,
        customerName: c?.businessName || 'Unknown',
        customerCode: c?.customerCode || '',
        city: c?.villageCity || '',
        invoices: g._count._all,
        quantity: qty(g._sum.totalQuantity),
        grossAmount: money(g._sum.grossAmount),
        totalCharges: money(g._sum.totalCharges),
        netAmount: money(g._sum.netAmount),
        receivedAmount: money(g._sum.receivedAmount),
        remainingAmount: money(g._sum.remainingAmount),
      };
    });

    const productWise = productIds
      .map((productId) => {
        const p = productMap.get(productId);
        const pur = purchaseGroups.find((g) => g.productId === productId);
        const sal = saleGroups.find((g) => g.productId === productId);
        const salesAmount = D(sal?._sum.grossAmount || 0);
        const cost = D(sal?._sum.costAmount || 0);
        return {
          productId,
          productName: p?.name || 'Unknown',
          productCode: p?.productCode || '',
          purchaseQty: qty(pur?._sum.quantityQuintal),
          purchaseAmount: money(pur?._sum.grossAmount),
          salesQty: qty(sal?._sum.quantityQuintal),
          salesAmount: money(salesAmount),
          costAmount: money(cost),
          margin: money(salesAmount.minus(cost)),
        };
      })
      .sort((a, b) => b.salesAmount + b.purchaseAmount - (a.salesAmount + a.purchaseAmount));

    return {
      month,
      label: monthLabel(month),
      from: toDateOnly(fromDate),
      to: toDateOnly(toDate),
      business: business ? { name: business.name, merchantName: business.merchantName, mandiName: business.mandiName, address: business.address, mobile: business.mobile, gstNumber: business.gstNumber } : null,
      summary: {
        purchases: pnlData.purchases,
        sales: pnlData.sales,
        payments: {
          farmerPaid: money(farmerPaidTotal),
          farmerPaymentCount: farmerPayments.length,
          farmerAdvance: money(farmerPayments.filter((r) => r.isAdvance).reduce((a, r) => a.plus(r.amount), D(0))),
          customerReceived: money(customerReceivedTotal),
          customerReceiptCount: customerReceipts.length,
          customerAdvance: money(customerReceipts.filter((r) => r.isAdvance).reduce((a, r) => a.plus(r.amount), D(0))),
          total: money(farmerPaidTotal.plus(customerReceivedTotal)),
          count: paymentRows.length,
        },
        pnl: pnlData.pnl,
        deductionBreakdown: pnlData.deductionBreakdown,
      },
      dailyBreakdown,
      farmerWise,
      productWise,
      customerWise,
      paymentSummary: {
        byMode: paymentByMode,
        farmerPayments: {
          count: farmerPayments.length,
          total: money(farmerPaidTotal),
        },
        customerReceipts: {
          count: customerReceipts.length,
          total: money(customerReceivedTotal),
        },
      },
    };
  }

  // ------------------------------ Custom Report ------------------------------

  async custom(user: AuthUser, query: CustomReportQuery) {
    const businessId = user.businessId;
    const range = this.resolveRange(query.from, query.to, 30);
    const { purchaseWhere, saleWhere, paymentWhere, paymentStatusFilter, includePurchases, includeSales, includeCancelled } =
      this.buildCustomFilters(businessId, range, query);

    const [purchasesRaw, salesRaw, paymentsRaw] = await Promise.all([
      includePurchases
        ? this.prisma.purchase.findMany({
            where: purchaseWhere,
            include: {
              farmer: { select: { id: true, name: true, farmerCode: true, village: true, mobile: true } },
              items: { include: { product: { select: { id: true, name: true } } } },
            },
            orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
            take: 2000,
          })
        : Promise.resolve([]),
      includeSales
        ? this.prisma.sale.findMany({
            where: saleWhere,
            include: {
              customer: { select: { id: true, businessName: true, customerCode: true, villageCity: true } },
              items: { include: { product: { select: { id: true, name: true } } } },
            },
            orderBy: [{ saleDate: 'desc' }, { createdAt: 'desc' }],
            take: 2000,
          })
        : Promise.resolve([]),
      this.prisma.payment.findMany({
        where: paymentWhere,
        include: {
          farmer: { select: { id: true, name: true, farmerCode: true } },
          customer: { select: { id: true, businessName: true, customerCode: true } },
        },
        orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        take: 2000,
      }),
    ]);

    const purchases = purchasesRaw.map((p) => ({
      id: p.id,
      transactionDate: p.transactionDate,
      purchaseNo: p.purchaseNo,
      farmerId: p.farmer.id,
      farmerName: p.farmer.name,
      farmerCode: p.farmer.farmerCode,
      village: p.farmer.village,
      mobile: p.farmer.mobile,
      products: p.items.map((i) => i.product.name).join(', '),
      quantity: qty(p.totalQuantity),
      grossAmount: money(p.grossAmount),
      totalDeductions: money(p.totalDeductions),
      netAmount: money(p.netAmount),
      paidAmount: money(p.paidAmount),
      remainingAmount: money(p.remainingAmount),
      paymentStatus: p.paymentStatus as PaymentStatus,
      status: p.status,
    }));
    const sales = salesRaw.map((s) => ({
      id: s.id,
      saleDate: s.saleDate,
      invoiceNo: s.invoiceNo,
      customerId: s.customer.id,
      customerName: s.customer.businessName,
      customerCode: s.customer.customerCode,
      city: s.customer.villageCity,
      products: s.items.map((i) => i.product.name).join(', '),
      quantity: qty(s.totalQuantity),
      grossAmount: money(s.grossAmount),
      totalCharges: money(s.totalCharges),
      netAmount: money(s.netAmount),
      receivedAmount: money(s.receivedAmount),
      remainingAmount: money(s.remainingAmount),
      paymentStatus: s.paymentStatus as PaymentStatus,
      status: s.status,
    }));
    const payments = paymentsRaw.map(customPaymentRow);

    const purchaseSum = purchasesRaw.reduce(
      (acc, p) => ({
        quantity: acc.quantity.plus(p.totalQuantity),
        grossAmount: acc.grossAmount.plus(p.grossAmount),
        totalDeductions: acc.totalDeductions.plus(p.totalDeductions),
        netAmount: acc.netAmount.plus(p.netAmount),
        paidAmount: acc.paidAmount.plus(p.paidAmount),
        remainingAmount: acc.remainingAmount.plus(p.remainingAmount),
      }),
      { quantity: D(0), grossAmount: D(0), totalDeductions: D(0), netAmount: D(0), paidAmount: D(0), remainingAmount: D(0) },
    );
    const saleSum = salesRaw.reduce(
      (acc, s) => ({
        quantity: acc.quantity.plus(s.totalQuantity),
        grossAmount: acc.grossAmount.plus(s.grossAmount),
        totalCharges: acc.totalCharges.plus(s.totalCharges),
        netAmount: acc.netAmount.plus(s.netAmount),
        receivedAmount: acc.receivedAmount.plus(s.receivedAmount),
        remainingAmount: acc.remainingAmount.plus(s.remainingAmount),
      }),
      { quantity: D(0), grossAmount: D(0), totalCharges: D(0), netAmount: D(0), receivedAmount: D(0), remainingAmount: D(0) },
    );
    const farmerPaid = paymentsRaw.filter((p) => p.direction === 'FARMER_PAYMENT').reduce((a, p) => a.plus(p.amount), D(0));
    const customerReceived = paymentsRaw.filter((p) => p.direction === 'CUSTOMER_RECEIPT').reduce((a, p) => a.plus(p.amount), D(0));

    const profit = await this.customProfitAggregates(businessId, range, purchasesRaw.map((p) => p.id), salesRaw.map((s) => s.id));
    const grossProfit = round2(saleSum.netAmount.minus(profit.cogs));
    const netProfit = round2(grossProfit.plus(purchaseSum.totalDeductions).minus(profit.expenses));

    return {
      filters: await this.customFilterLabels(businessId, range, query, paymentStatusFilter, includeCancelled),
      summary: {
        purchases: {
          count: purchasesRaw.length,
          quantity: qty(purchaseSum.quantity),
          grossAmount: money(purchaseSum.grossAmount),
          totalDeductions: money(purchaseSum.totalDeductions),
          netAmount: money(purchaseSum.netAmount),
          paidAmount: money(purchaseSum.paidAmount),
          remainingAmount: money(purchaseSum.remainingAmount),
        },
        sales: {
          count: salesRaw.length,
          quantity: qty(saleSum.quantity),
          grossAmount: money(saleSum.grossAmount),
          totalCharges: money(saleSum.totalCharges),
          netAmount: money(saleSum.netAmount),
          receivedAmount: money(saleSum.receivedAmount),
          remainingAmount: money(saleSum.remainingAmount),
        },
        payments: {
          farmerPaid: money(farmerPaid),
          customerReceived: money(customerReceived),
          total: money(farmerPaid.plus(customerReceived)),
          count: paymentsRaw.length,
        },
        pnl: {
          salesNet: money(saleSum.netAmount),
          cogs: money(profit.cogs),
          grossProfit: money(grossProfit),
          purchaseDeductions: money(purchaseSum.totalDeductions),
          purchaseCommission: money(profit.commission),
          expenses: money(profit.expenses),
          expenseCount: profit.expenseCount,
          netProfit: money(netProfit),
        },
      },
      purchases,
      sales,
      payments,
    };
  }

  /** Turns the custom report query into per-entity Prisma filters, dropping the unused ones. */
  private buildCustomFilters(businessId: string, range: DateRange, query: CustomReportQuery): {
    purchaseWhere: Prisma.PurchaseWhereInput;
    saleWhere: Prisma.SaleWhereInput;
    paymentWhere: Prisma.PaymentWhereInput;
    paymentStatusFilter?: PaymentStatus;
    includePurchases: boolean;
    includeSales: boolean;
    includeCancelled: boolean;
  } {
    const includeCancelled = query.includeCancelled === 'true';
    const statusFilter = includeCancelled ? undefined : { not: TransactionStatus.CANCELLED };
    let paymentStatusFilter: PaymentStatus | undefined = query.paymentStatus;
    if (paymentStatusFilter && !Object.values(PaymentStatus).includes(paymentStatusFilter)) {
      paymentStatusFilter = undefined;
    }
    const productClause = when(query.productId, { items: { some: { productId: query.productId } } });
    return {
      includeCancelled,
      paymentStatusFilter,
      includePurchases: !query.transactionType || query.transactionType === 'PURCHASE',
      includeSales: !query.transactionType || query.transactionType === 'SALE',
      purchaseWhere: {
        businessId,
        transactionDate: { gte: range.fromDate, lte: range.toDate },
        ...when(statusFilter, { status: statusFilter }),
        ...when(query.farmerId, { farmerId: query.farmerId }),
        ...productClause,
        ...when(paymentStatusFilter, { paymentStatus: paymentStatusFilter }),
      },
      saleWhere: {
        businessId,
        saleDate: { gte: range.fromDate, lte: range.toDate },
        ...when(statusFilter, { status: statusFilter }),
        ...when(query.customerId, { customerId: query.customerId }),
        ...productClause,
        ...when(paymentStatusFilter, { paymentStatus: paymentStatusFilter }),
      },
      paymentWhere: {
        businessId,
        paymentDate: { gte: range.fromDate, lte: range.toDate },
        ...(query.transactionType === 'PURCHASE' ? { direction: 'FARMER_PAYMENT' } : {}),
        ...(query.transactionType === 'SALE' ? { direction: 'CUSTOMER_RECEIPT' } : {}),
        ...(query.farmerId ? { farmerId: query.farmerId } : {}),
        ...(query.customerId ? { customerId: query.customerId } : {}),
        ...(query.paymentMode && PAYMENT_MODE_LABELS[query.paymentMode] ? { paymentMode: query.paymentMode as any } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      },
    };
  }

  /** Cost, commission and expense aggregates behind the custom report P&L block. */
  private async customProfitAggregates(businessId: string, range: DateRange, purchaseIds: string[], saleIds: string[]) {
    const [cogsAgg, commissionAgg, expenseAgg] = await Promise.all([
      saleIds.length
        ? this.prisma.saleItem.aggregate({ where: { saleId: { in: saleIds } }, _sum: { costAmount: true } })
        : Promise.resolve({ _sum: { costAmount: D(0) } } as any),
      purchaseIds.length
        ? this.prisma.purchaseDeduction.aggregate({ where: { purchaseId: { in: purchaseIds }, type: 'COMMISSION' }, _sum: { amount: true } })
        : Promise.resolve({ _sum: { amount: D(0) } } as any),
      this.prisma.expense.aggregate({ where: { businessId, expenseDate: { gte: range.fromDate, lte: range.toDate } }, _sum: { amount: true }, _count: true }),
    ]);
    return {
      cogs: D(cogsAgg._sum.costAmount || 0),
      expenses: D(expenseAgg._sum.amount || 0),
      commission: commissionAgg._sum.amount,
      expenseCount: expenseAgg._count,
    };
  }

  /** Applied filter values with the selected party names resolved for the UI. */
  private async customFilterLabels(
    businessId: string,
    range: DateRange,
    query: CustomReportQuery,
    paymentStatusFilter: PaymentStatus | undefined,
    includeCancelled: boolean,
  ) {
    const [farmer, customer, product] = await Promise.all([
      query.farmerId ? this.prisma.farmer.findFirst({ where: { id: query.farmerId, businessId }, select: { id: true, name: true, farmerCode: true } }) : Promise.resolve(null),
      query.customerId ? this.prisma.customer.findFirst({ where: { id: query.customerId, businessId }, select: { id: true, businessName: true, customerCode: true } }) : Promise.resolve(null),
      query.productId ? this.prisma.product.findFirst({ where: { id: query.productId, businessId }, select: { id: true, name: true, productCode: true } }) : Promise.resolve(null),
    ]);
    return {
      from: range.from,
      to: range.to,
      farmerId: query.farmerId || null,
      farmerName: farmer ? `${farmer.name} (${farmer.farmerCode})` : null,
      customerId: query.customerId || null,
      customerName: customer ? `${customer.businessName} (${customer.customerCode})` : null,
      productId: query.productId || null,
      productName: product ? product.name : null,
      transactionType: query.transactionType || null,
      paymentStatus: paymentStatusFilter || null,
      paymentMode: query.paymentMode || null,
      includeCancelled,
    };
  }

  // ------------------------------ Expenses ------------------------------

  async listExpenses(user: AuthUser, query: { from?: string; to?: string }) {
    const range = this.resolveRange(query.from, query.to, 30);
    const [data, aggregate] = await Promise.all([
      this.prisma.expense.findMany({
        where: { businessId: user.businessId, expenseDate: { gte: range.fromDate, lte: range.toDate } },
        include: { createdBy: { select: { id: true, name: true } } },
        orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
      }),
      this.prisma.expense.aggregate({
        where: { businessId: user.businessId, expenseDate: { gte: range.fromDate, lte: range.toDate } },
        _sum: { amount: true },
        _count: true,
      }),
    ]);
    return {
      data,
      summary: { count: aggregate._count, totalAmount: money(aggregate._sum.amount) },
      range: { from: range.from, to: range.to },
    };
  }

  async createExpense(user: AuthUser, dto: CreateExpenseDto) {
    const amount = round2(dto.amount);
    if (amount.lte(0)) throw new BadRequestException('Amount must be greater than zero');
    const expenseDate = parseDateInput(dto.expenseDate);
    if (!expenseDate) throw new BadRequestException('Invalid expense date');
    const expense = await this.prisma.expense.create({
      data: {
        businessId: user.businessId,
        category: dto.category.trim(),
        description: dto.description?.trim() || null,
        amount,
        expenseDate,
        paymentMode: dto.paymentMode || 'CASH',
        referenceNumber: dto.referenceNumber?.trim() || null,
        createdById: user.id,
      },
    });
    await this.audit.log({
      businessId: user.businessId,
      userId: user.id,
      action: 'CREATE',
      entity: 'Expense',
      entityId: expense.id,
      description: `Recorded expense of ₹${amount.toString()} under ${expense.category}`,
      newValues: { category: expense.category, amount: amount.toString(), expenseDate: toDateOnly(expenseDate) },
    });
    return expense;
  }

  // ------------------------------ Export ------------------------------

  async exportReport(
    user: AuthUser,
    query: {
      report?: string;
      format?: string;
      date?: string;
      month?: string;
      from?: string;
      to?: string;
      farmerId?: string;
      customerId?: string;
      productId?: string;
      transactionType?: 'PURCHASE' | 'SALE';
      paymentStatus?: PaymentStatus;
      paymentMode?: string;
      includeCancelled?: string;
    },
  ) {
    const business = await this.prisma.business.findUnique({ where: { id: user.businessId } });
    const reportType = (query.report || 'daily').toLowerCase();
    const format = (query.format || 'xlsx').toLowerCase();
    if (!['csv', 'xlsx', 'excel', 'pdf'].includes(format)) throw new BadRequestException('Unsupported export format');
    const businessHeader = business
      ? { name: business.name, merchantName: business.merchantName, mandiName: business.mandiName, address: business.address, mobile: business.mobile, gstNumber: business.gstNumber }
      : null;

    // Assigned by exactly one report-type branch below; the final else throws.
    let tables: ExportTable[];
    let title: string;
    let subtitle: string | undefined;
    let meta: Array<[string, string]>;
    let fileName: string;

    if (reportType === 'daily') {
      const data = await this.daily(user, { date: query.date });
      title = 'Daily Business Report';
      subtitle = dateLabel(data.date);
      fileName = `Daily-Report-${data.date}`;
      meta = [
        ['Date', dateLabel(data.date)],
        ['Total Purchases', String(data.summary.purchases.count)],
        ['Total Sales', String(data.summary.sales.count)],
        ['Net Purchases', String(data.summary.purchases.netAmount)],
        ['Net Sales', String(data.summary.sales.netAmount)],
      ];
      tables = [
        {
          title: 'Daily Summary',
          sheetName: 'Summary',
          columns: [
            { header: 'Metric', key: 'metric', width: 2.2 },
            { header: 'Value', key: 'value', width: 1.4, align: 'right' },
          ],
          rows: [
            { metric: 'Purchases Count', value: data.summary.purchases.count },
            { metric: 'Purchase Quantity (QTL)', value: data.summary.purchases.quantity },
            { metric: 'Purchase Gross Amount (Rs.)', value: data.summary.purchases.grossAmount },
            { metric: 'Purchase Deductions (Rs.)', value: data.summary.purchases.totalDeductions },
            { metric: 'Purchase Net Payable (Rs.)', value: data.summary.purchases.netAmount },
            { metric: 'Purchase Paid (Rs.)', value: data.summary.purchases.paidAmount },
            { metric: 'Purchase Pending (Rs.)', value: data.summary.purchases.remainingAmount },
            { metric: 'Sales Count', value: data.summary.sales.count },
            { metric: 'Sales Quantity (QTL)', value: data.summary.sales.quantity },
            { metric: 'Sales Gross Amount (Rs.)', value: data.summary.sales.grossAmount },
            { metric: 'Sales Charges (Rs.)', value: data.summary.sales.totalCharges },
            { metric: 'Sales Net Amount (Rs.)', value: data.summary.sales.netAmount },
            { metric: 'Sales Received (Rs.)', value: data.summary.sales.receivedAmount },
            { metric: 'Sales Outstanding (Rs.)', value: data.summary.sales.remainingAmount },
            { metric: 'Farmer Payments (Rs.)', value: data.summary.payments.farmerPaid },
            { metric: 'Customer Receipts (Rs.)', value: data.summary.payments.customerReceived },
            { metric: 'Cost of Goods Sold (Rs.)', value: data.summary.pnl.cogs },
            { metric: 'Gross Profit (Rs.)', value: data.summary.pnl.grossProfit },
            { metric: 'Purchase Deductions Income (Rs.)', value: data.summary.pnl.purchaseDeductions },
            { metric: 'Business Expenses (Rs.)', value: data.summary.pnl.expenses },
            { metric: 'Net Profit (Rs.)', value: data.summary.pnl.netProfit },
            { metric: 'Farmer Payable Outstanding (Rs.)', value: data.summary.outstanding.farmerPayable },
            { metric: 'Customer Receivable Outstanding (Rs.)', value: data.summary.outstanding.customerReceivable },
          ],
        },
        {
          title: 'Daily Farmer Purchases',
          sheetName: 'Purchases',
          columns: [
            { header: 'Purchase No', key: 'purchaseNo', width: 1.2 },
            { header: 'Farmer', key: 'farmerName', width: 1.6 },
            { header: 'Village', key: 'village', width: 1.1 },
            { header: 'Products', key: 'productNames', width: 1.6 },
            { header: 'Qty (Qtl)', key: 'quantity', width: 0.8, align: 'right', type: 'qty' },
            { header: 'Gross (Rs.)', key: 'grossAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Deductions (Rs.)', key: 'totalDeductions', width: 1.1, align: 'right', type: 'money' },
            { header: 'Net (Rs.)', key: 'netAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Paid (Rs.)', key: 'paidAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Balance (Rs.)', key: 'remainingAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Status', key: 'statusLabel', width: 0.8 },
          ],
          rows: data.purchases.map((p) => ({ ...p, statusLabel: STATUS_LABELS[p.status] || p.status })),
          totals: {
            purchaseNo: 'Total',
            quantity: data.summary.purchases.quantity,
            grossAmount: data.summary.purchases.grossAmount,
            totalDeductions: data.summary.purchases.totalDeductions,
            netAmount: data.summary.purchases.netAmount,
            paidAmount: data.summary.purchases.paidAmount,
            remainingAmount: data.summary.purchases.remainingAmount,
          },
        },
        {
          title: 'Daily Sales',
          sheetName: 'Sales',
          columns: [
            { header: 'Invoice No', key: 'invoiceNo', width: 1.2 },
            { header: 'Customer', key: 'customerName', width: 1.6 },
            { header: 'Products', key: 'productNames', width: 1.6 },
            { header: 'Qty (Qtl)', key: 'quantity', width: 0.8, align: 'right', type: 'qty' },
            { header: 'Gross (Rs.)', key: 'grossAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Charges (Rs.)', key: 'totalCharges', width: 1, align: 'right', type: 'money' },
            { header: 'Net (Rs.)', key: 'netAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Received (Rs.)', key: 'receivedAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Balance (Rs.)', key: 'remainingAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Status', key: 'statusLabel', width: 0.8 },
          ],
          rows: data.sales.map((s) => ({ ...s, statusLabel: STATUS_LABELS[s.status] || s.status })),
          totals: {
            invoiceNo: 'Total',
            quantity: data.summary.sales.quantity,
            grossAmount: data.summary.sales.grossAmount,
            totalCharges: data.summary.sales.totalCharges,
            netAmount: data.summary.sales.netAmount,
            receivedAmount: data.summary.sales.receivedAmount,
            remainingAmount: data.summary.sales.remainingAmount,
          },
        },
        {
          title: 'Daily Payments',
          sheetName: 'Payments',
          columns: [
            { header: 'Receipt No', key: 'paymentNo', width: 1.2 },
            { header: 'Type', key: 'typeLabel', width: 1.1 },
            { header: 'Party', key: 'partyName', width: 1.6 },
            { header: 'Mode', key: 'modeLabel', width: 1 },
            { header: 'Amount (Rs.)', key: 'amount', width: 1.2, align: 'right', type: 'money' },
            { header: 'Reference', key: 'referenceNumber', width: 1.2 },
            { header: 'Status', key: 'statusLabel', width: 0.8 },
          ],
          rows: data.payments.map((p) => ({
            ...p,
            typeLabel: p.direction === 'FARMER_PAYMENT' ? 'Farmer Payment' : 'Customer Receipt',
            modeLabel: PAYMENT_MODE_LABELS[p.paymentMode] || p.paymentMode,
            statusLabel: STATUS_LABELS[p.status] || p.status,
          })),
          totals: {
            paymentNo: 'Total',
            amount: data.summary.payments.farmerPaid + data.summary.payments.customerReceived,
          },
        },
      ];
    } else if (reportType === 'monthly') {
      const data = await this.monthly(user, { month: query.month });
      title = 'Monthly Business Report';
      subtitle = data.label;
      fileName = `Monthly-Report-${data.month}`;
      meta = [
        ['Period', `${dateLabel(data.from)} to ${dateLabel(data.to)}`],
        ['Purchases', String(data.summary.purchases.count)],
        ['Sales', String(data.summary.sales.count)],
      ];
      tables = [
        {
          title: 'Monthly Summary',
          sheetName: 'Summary',
          columns: [
            { header: 'Metric', key: 'metric', width: 2.2 },
            { header: 'Value', key: 'value', width: 1.4, align: 'right' },
          ],
          rows: [
            { metric: 'Purchase Count', value: data.summary.purchases.count },
            { metric: 'Purchase Quantity (QTL)', value: data.summary.purchases.quantity },
            { metric: 'Purchase Gross Amount (Rs.)', value: data.summary.purchases.grossAmount },
            { metric: 'Purchase Deductions (Rs.)', value: data.summary.purchases.totalDeductions },
            { metric: 'Purchase Net Payable (Rs.)', value: data.summary.purchases.netAmount },
            { metric: 'Purchase Paid (Rs.)', value: data.summary.purchases.paidAmount },
            { metric: 'Purchase Pending (Rs.)', value: data.summary.purchases.remainingAmount },
            { metric: 'Sales Count', value: data.summary.sales.count },
            { metric: 'Sales Quantity (QTL)', value: data.summary.sales.quantity },
            { metric: 'Sales Gross Amount (Rs.)', value: data.summary.sales.grossAmount },
            { metric: 'Sales Charges (Rs.)', value: data.summary.sales.totalCharges },
            { metric: 'Sales Net Amount (Rs.)', value: data.summary.sales.netAmount },
            { metric: 'Sales Received (Rs.)', value: data.summary.sales.receivedAmount },
            { metric: 'Sales Outstanding (Rs.)', value: data.summary.sales.remainingAmount },
            { metric: 'Farmer Payments (Rs.)', value: data.summary.payments.farmerPaid },
            { metric: 'Customer Receipts (Rs.)', value: data.summary.payments.customerReceived },
            { metric: 'Cost of Goods Sold (Rs.)', value: data.summary.pnl.cogs },
            { metric: 'Gross Profit (Rs.)', value: data.summary.pnl.grossProfit },
            { metric: 'Purchase Deductions Income (Rs.)', value: data.summary.pnl.purchaseDeductions },
            { metric: 'Purchase Commission (Rs.)', value: data.summary.pnl.purchaseCommission },
            { metric: 'Business Expenses (Rs.)', value: data.summary.pnl.expenses },
            { metric: 'Net Profit (Rs.)', value: data.summary.pnl.netProfit },
          ],
        },
        {
          title: 'Daily Breakdown',
          sheetName: 'Daily',
          columns: [
            { header: 'Date', key: 'date', width: 1.1 },
            { header: 'Purchase Qty', key: 'purchaseQty', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Purchase Amount (Rs.)', key: 'purchaseAmount', width: 1.2, align: 'right', type: 'money' },
            { header: 'Sales Qty', key: 'saleQty', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Sales Amount (Rs.)', key: 'saleAmount', width: 1.2, align: 'right', type: 'money' },
            { header: 'Gross Profit (Rs.)', key: 'grossProfit', width: 1.2, align: 'right', type: 'money' },
          ],
          rows: data.dailyBreakdown.map((d) => ({ ...d, date: dateLabel(d.date) })),
        },
        {
          title: 'Farmer-wise Purchases',
          sheetName: 'Farmers',
          columns: [
            { header: 'Farmer Code', key: 'farmerCode', width: 1 },
            { header: 'Farmer', key: 'farmerName', width: 1.6 },
            { header: 'Village', key: 'village', width: 1.1 },
            { header: 'Purchases', key: 'purchases', width: 0.7, align: 'right', type: 'number' },
            { header: 'Qty (Qtl)', key: 'quantity', width: 0.8, align: 'right', type: 'qty' },
            { header: 'Gross (Rs.)', key: 'grossAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Deductions (Rs.)', key: 'totalDeductions', width: 1.1, align: 'right', type: 'money' },
            { header: 'Net (Rs.)', key: 'netAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Paid (Rs.)', key: 'paidAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Pending (Rs.)', key: 'remainingAmount', width: 1.1, align: 'right', type: 'money' },
          ],
          rows: data.farmerWise,
          totals: {
            farmerName: 'Total',
            purchases: data.summary.purchases.count,
            quantity: data.summary.purchases.quantity,
            grossAmount: data.summary.purchases.grossAmount,
            totalDeductions: data.summary.purchases.totalDeductions,
            netAmount: data.summary.purchases.netAmount,
            paidAmount: data.summary.purchases.paidAmount,
            remainingAmount: data.summary.purchases.remainingAmount,
          },
        },
        {
          title: 'Product-wise Summary',
          sheetName: 'Products',
          columns: [
            { header: 'Product Code', key: 'productCode', width: 1 },
            { header: 'Product', key: 'productName', width: 1.6 },
            { header: 'Purchase Qty', key: 'purchaseQty', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Purchase Amount (Rs.)', key: 'purchaseAmount', width: 1.2, align: 'right', type: 'money' },
            { header: 'Sales Qty', key: 'salesQty', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Sales Amount (Rs.)', key: 'salesAmount', width: 1.2, align: 'right', type: 'money' },
            { header: 'Cost (Rs.)', key: 'costAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Margin (Rs.)', key: 'margin', width: 1.1, align: 'right', type: 'money' },
          ],
          rows: data.productWise,
        },
        {
          title: 'Customer-wise Sales',
          sheetName: 'Customers',
          columns: [
            { header: 'Customer Code', key: 'customerCode', width: 1 },
            { header: 'Customer', key: 'customerName', width: 1.6 },
            { header: 'City', key: 'city', width: 1 },
            { header: 'Invoices', key: 'invoices', width: 0.7, align: 'right', type: 'number' },
            { header: 'Qty (Qtl)', key: 'quantity', width: 0.8, align: 'right', type: 'qty' },
            { header: 'Gross (Rs.)', key: 'grossAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Charges (Rs.)', key: 'totalCharges', width: 1, align: 'right', type: 'money' },
            { header: 'Net (Rs.)', key: 'netAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Received (Rs.)', key: 'receivedAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Outstanding (Rs.)', key: 'remainingAmount', width: 1.1, align: 'right', type: 'money' },
          ],
          rows: data.customerWise,
          totals: {
            customerName: 'Total',
            invoices: data.summary.sales.count,
            quantity: data.summary.sales.quantity,
            grossAmount: data.summary.sales.grossAmount,
            totalCharges: data.summary.sales.totalCharges,
            netAmount: data.summary.sales.netAmount,
            receivedAmount: data.summary.sales.receivedAmount,
            remainingAmount: data.summary.sales.remainingAmount,
          },
        },
        {
          title: 'Payment Summary',
          sheetName: 'Payments',
          columns: [
            { header: 'Payment Mode', key: 'label', width: 1.3 },
            { header: 'Transactions', key: 'count', width: 0.8, align: 'right', type: 'number' },
            { header: 'Farmer Paid (Rs.)', key: 'farmerPaid', width: 1.3, align: 'right', type: 'money' },
            { header: 'Customer Received (Rs.)', key: 'customerReceived', width: 1.4, align: 'right', type: 'money' },
            { header: 'Total (Rs.)', key: 'total', width: 1.2, align: 'right', type: 'money' },
          ],
          rows: data.paymentSummary.byMode,
          totals: {
            label: 'Total',
            count: data.summary.payments.count,
            farmerPaid: data.summary.payments.farmerPaid,
            customerReceived: data.summary.payments.customerReceived,
            total: data.summary.payments.total,
          },
        },
      ];
    } else if (reportType === 'custom') {
      const data = await this.custom(user, query);
      title = 'Custom Business Report';
      subtitle = `${dateLabel(data.filters.from)} to ${dateLabel(data.filters.to)}`;
      fileName = `Custom-Report-${data.filters.from}-to-${data.filters.to}`;
      meta = [
        ['Period', `${dateLabel(data.filters.from)} to ${dateLabel(data.filters.to)}`],
        ['Farmer', data.filters.farmerName || 'All'],
        ['Customer', data.filters.customerName || 'All'],
        ['Product', data.filters.productName || 'All'],
      ];
      tables = [
        {
          title: 'Summary',
          sheetName: 'Summary',
          columns: [
            { header: 'Metric', key: 'metric', width: 2.2 },
            { header: 'Value', key: 'value', width: 1.4, align: 'right' },
          ],
          rows: [
            { metric: 'Purchase Count', value: data.summary.purchases.count },
            { metric: 'Purchase Quantity (QTL)', value: data.summary.purchases.quantity },
            { metric: 'Purchase Gross Amount (Rs.)', value: data.summary.purchases.grossAmount },
            { metric: 'Purchase Deductions (Rs.)', value: data.summary.purchases.totalDeductions },
            { metric: 'Purchase Net Amount (Rs.)', value: data.summary.purchases.netAmount },
            { metric: 'Purchase Paid (Rs.)', value: data.summary.purchases.paidAmount },
            { metric: 'Purchase Pending (Rs.)', value: data.summary.purchases.remainingAmount },
            { metric: 'Sales Count', value: data.summary.sales.count },
            { metric: 'Sales Quantity (QTL)', value: data.summary.sales.quantity },
            { metric: 'Sales Gross Amount (Rs.)', value: data.summary.sales.grossAmount },
            { metric: 'Sales Net Amount (Rs.)', value: data.summary.sales.netAmount },
            { metric: 'Sales Received (Rs.)', value: data.summary.sales.receivedAmount },
            { metric: 'Sales Outstanding (Rs.)', value: data.summary.sales.remainingAmount },
            { metric: 'Farmer Paid (Rs.)', value: data.summary.payments.farmerPaid },
            { metric: 'Customer Received (Rs.)', value: data.summary.payments.customerReceived },
            { metric: 'Net Profit (Rs.)', value: data.summary.pnl.netProfit },
          ],
        },
        {
          title: 'Purchases',
          sheetName: 'Purchases',
          columns: [
            { header: 'Date', key: 'dateLabel', width: 1.1 },
            { header: 'Purchase No', key: 'purchaseNo', width: 1.2 },
            { header: 'Farmer', key: 'farmerName', width: 1.5 },
            { header: 'Village', key: 'village', width: 1 },
            { header: 'Products', key: 'products', width: 1.5 },
            { header: 'Qty', key: 'quantity', width: 0.8, align: 'right', type: 'qty' },
            { header: 'Gross (Rs.)', key: 'grossAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Deductions (Rs.)', key: 'totalDeductions', width: 1.1, align: 'right', type: 'money' },
            { header: 'Net (Rs.)', key: 'netAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Paid (Rs.)', key: 'paidAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Balance (Rs.)', key: 'remainingAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Payment', key: 'paymentStatusLabel', width: 0.9 },
          ],
          rows: data.purchases.map((p) => ({
            ...p,
            dateLabel: dateLabel(p.transactionDate),
            paymentStatusLabel: STATUS_LABELS[p.paymentStatus] || p.paymentStatus,
          })),
          totals: {
            purchaseNo: 'Total',
            quantity: data.summary.purchases.quantity,
            grossAmount: data.summary.purchases.grossAmount,
            totalDeductions: data.summary.purchases.totalDeductions,
            netAmount: data.summary.purchases.netAmount,
            paidAmount: data.summary.purchases.paidAmount,
            remainingAmount: data.summary.purchases.remainingAmount,
          },
        },
        {
          title: 'Sales',
          sheetName: 'Sales',
          columns: [
            { header: 'Date', key: 'dateLabel', width: 1.1 },
            { header: 'Invoice No', key: 'invoiceNo', width: 1.2 },
            { header: 'Customer', key: 'customerName', width: 1.5 },
            { header: 'Products', key: 'products', width: 1.5 },
            { header: 'Qty', key: 'quantity', width: 0.8, align: 'right', type: 'qty' },
            { header: 'Gross (Rs.)', key: 'grossAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Charges (Rs.)', key: 'totalCharges', width: 1, align: 'right', type: 'money' },
            { header: 'Net (Rs.)', key: 'netAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Received (Rs.)', key: 'receivedAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Balance (Rs.)', key: 'remainingAmount', width: 1.1, align: 'right', type: 'money' },
            { header: 'Payment', key: 'paymentStatusLabel', width: 0.9 },
          ],
          rows: data.sales.map((s) => ({
            ...s,
            dateLabel: dateLabel(s.saleDate),
            paymentStatusLabel: STATUS_LABELS[s.paymentStatus] || s.paymentStatus,
          })),
          totals: {
            invoiceNo: 'Total',
            quantity: data.summary.sales.quantity,
            grossAmount: data.summary.sales.grossAmount,
            totalCharges: data.summary.sales.totalCharges,
            netAmount: data.summary.sales.netAmount,
            receivedAmount: data.summary.sales.receivedAmount,
            remainingAmount: data.summary.sales.remainingAmount,
          },
        },
        {
          title: 'Payments',
          sheetName: 'Payments',
          columns: [
            { header: 'Date', key: 'dateLabel', width: 1.1 },
            { header: 'Receipt No', key: 'paymentNo', width: 1.2 },
            { header: 'Type', key: 'directionLabel', width: 1.1 },
            { header: 'Party', key: 'partyName', width: 1.5 },
            { header: 'Mode', key: 'modeLabel', width: 1 },
            { header: 'Amount (Rs.)', key: 'amount', width: 1.2, align: 'right', type: 'money' },
            { header: 'Reference', key: 'referenceNumber', width: 1.2 },
          ],
          rows: data.payments.map((p) => ({
            ...p,
            dateLabel: dateLabel(p.paymentDate),
            directionLabel: p.direction === 'FARMER_PAYMENT' ? 'Farmer Payment' : 'Customer Receipt',
            modeLabel: PAYMENT_MODE_LABELS[p.paymentMode] || p.paymentMode,
          })),
          totals: {
            paymentNo: 'Total',
            amount: data.summary.payments.total,
          },
        },
      ];
    } else if (reportType === 'stock') {
      const register = await this.inventory.register(user, { from: query.from, to: query.to });
      title = 'Stock Register Report';
      subtitle = `${query.from ? dateLabel(query.from) : 'Beginning'} to ${query.to ? dateLabel(query.to) : dateLabel(new Date())}`;
      fileName = `Stock-Register-${toDateOnly(new Date())}`;
      meta = [
        ['From', query.from || 'Beginning'],
        ['To', query.to || dateLabel(new Date())],
      ];
      tables = [
        {
          title: 'Stock Register',
          sheetName: 'Stock Register',
          columns: [
            { header: 'Product Code', key: 'productCode', width: 1 },
            { header: 'Product', key: 'productName', width: 1.6 },
            { header: 'Unit', key: 'unit', width: 0.6 },
            { header: 'Opening', key: 'openingStock', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Purchases', key: 'purchases', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Sales', key: 'sales', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Returns', key: 'returns', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Adjustments', key: 'adjustments', width: 1, align: 'right', type: 'qty' },
            { header: 'Closing', key: 'closingStock', width: 0.9, align: 'right', type: 'qty' },
            { header: 'Avg Cost', key: 'avgCostRate', width: 1, align: 'right', type: 'money' },
            { header: 'Stock Value (Rs.)', key: 'stockValue', width: 1.2, align: 'right', type: 'money' },
          ],
          rows: register.data,
        },
      ];
    } else {
      throw new BadRequestException('Unsupported report type. Use daily, monthly, custom or stock.');
    }

    const exportHeader = { title, subtitle, business: businessHeader, generatedBy: user.name, meta };
    const ext = format === 'excel' ? 'xlsx' : format;
    const baseName = `${fileName}.${ext}`;
    if (format === 'csv') {
      return { buffer: this.exports.toCsv(tables), fileName: baseName, mime: 'text/csv; charset=utf-8' };
    }
    if (format === 'pdf') {
      return { buffer: await this.exports.toPdf(tables, exportHeader), fileName: baseName, mime: 'application/pdf' };
    }
    return {
      buffer: await this.exports.toExcel(tables, { business: businessHeader, reportTitle: title }),
      fileName: baseName,
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }
}
