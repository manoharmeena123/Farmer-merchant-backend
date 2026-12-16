import { Injectable } from '@nestjs/common';
import { Prisma, TransactionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../common/decorators/auth.decorators';
import { D, moneyNum, round3 } from '../common/utils/money';
import { addDays, monthKey, monthLabel, startOfDay, toDateOnly } from '../common/utils/dates';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async stats(user: AuthUser) {
    const businessId = user.businessId;
    const todayStart = startOfDay();
    const todayEnd = new Date(todayStart.getFullYear(), todayStart.getMonth(), todayStart.getDate(), 23, 59, 59, 999);
    const dailyStart = addDays(todayStart, -13);
    const monthlyStart = new Date(todayStart.getFullYear(), todayStart.getMonth() - 5, 1, 0, 0, 0, 0);

    const confirmedPurchase = { businessId, status: TransactionStatus.CONFIRMED };
    const confirmedSale = { businessId, status: TransactionStatus.CONFIRMED };

    const [
      totalFarmers,
      activeFarmers,
      totalCustomers,
      todayPurchaseAgg,
      todaySaleAgg,
      purchaseAgg,
      saleAgg,
      farmerPaymentAgg,
      customerReceiptAgg,
      commissionAgg,
      inventoryRows,
      purchaseStatusGroups,
      unreadNotifications,
      business,
      recentActivities,
      recentPurchases,
      recentSales,
      pendingPurchaseCount,
      pendingSaleCount,
    ] = await Promise.all([
      this.prisma.farmer.count({ where: { businessId } }),
      this.prisma.farmer.count({ where: { businessId, status: 'ACTIVE' } }),
      this.prisma.customer.count({ where: { businessId } }),
      this.prisma.purchase.aggregate({
        where: { ...confirmedPurchase, transactionDate: { gte: todayStart, lte: todayEnd } },
        _count: true,
        _sum: { netAmount: true, totalQuantity: true, grossAmount: true },
      }),
      this.prisma.sale.aggregate({
        where: { ...confirmedSale, saleDate: { gte: todayStart, lte: todayEnd } },
        _count: true,
        _sum: { netAmount: true, totalQuantity: true, grossAmount: true },
      }),
      this.prisma.purchase.aggregate({
        where: confirmedPurchase,
        _count: true,
        _sum: { grossAmount: true, totalDeductions: true, netAmount: true, paidAmount: true, remainingAmount: true, totalQuantity: true },
      }),
      this.prisma.sale.aggregate({
        where: confirmedSale,
        _count: true,
        _sum: { grossAmount: true, totalCharges: true, netAmount: true, receivedAmount: true, remainingAmount: true, totalQuantity: true },
      }),
      this.prisma.payment.aggregate({
        where: { businessId, direction: 'FARMER_PAYMENT', status: TransactionStatus.CONFIRMED },
        _sum: { amount: true },
        _count: true,
      }),
      this.prisma.payment.aggregate({
        where: { businessId, direction: 'CUSTOMER_RECEIPT', status: TransactionStatus.CONFIRMED },
        _sum: { amount: true },
        _count: true,
      }),
      this.prisma.purchaseDeduction.aggregate({
        where: { type: 'COMMISSION', purchase: { businessId, status: TransactionStatus.CONFIRMED } },
        _sum: { amount: true },
      }),
      this.prisma.inventory.findMany({
        where: { businessId },
        include: { product: { select: { name: true, lowStockThreshold: true, status: true } } },
      }),
      this.prisma.purchase.groupBy({
        by: ['paymentStatus'],
        where: confirmedPurchase,
        _count: { _all: true },
        _sum: { remainingAmount: true, netAmount: true },
      }),
      this.prisma.notification.count({
        where: { businessId, isRead: false, OR: [{ userId: null }, { userId: user.id }] },
      }),
      this.prisma.business.findUnique({ where: { id: businessId }, select: { lowStockThreshold: true } }),
      this.prisma.auditLog.findMany({
        where: { businessId },
        include: { user: { select: { id: true, name: true, role: { select: { label: true } } } } },
        orderBy: { createdAt: 'desc' },
        take: 12,
      }),
      this.prisma.purchase.findMany({
        where: { businessId },
        include: { farmer: { select: { id: true, name: true, village: true } } },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      this.prisma.sale.findMany({
        where: { businessId },
        include: { customer: { select: { id: true, businessName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      this.prisma.purchase.count({ where: { ...confirmedPurchase, remainingAmount: { gt: 0 } } }),
      this.prisma.sale.count({ where: { ...confirmedSale, remainingAmount: { gt: 0 } } }),
    ]);

    const { availableStockQty, stockValue, lowStockCount, outOfStockCount } = this.inventorySummary(inventoryRows, D(business?.lowStockThreshold ?? 0));

    // ---------- Charts: daily purchases vs sales (last 14 days) ----------
    const dailyPurchaseSales = await this.buildDailyChart(confirmedPurchase, confirmedSale, dailyStart);

    // ---------- Charts: monthly purchases vs sales / revenue & commission ----------
    const [monthlyPurchases, monthlySales, monthlyCommissions] = await Promise.all([
      this.prisma.purchase.findMany({
        where: { ...confirmedPurchase, transactionDate: { gte: monthlyStart } },
        select: { transactionDate: true, netAmount: true, totalQuantity: true },
      }),
      this.prisma.sale.findMany({
        where: { ...confirmedSale, saleDate: { gte: monthlyStart } },
        select: { saleDate: true, netAmount: true, totalQuantity: true },
      }),
      this.prisma.purchaseDeduction.findMany({
        where: {
          type: 'COMMISSION',
          purchase: { businessId, status: TransactionStatus.CONFIRMED, transactionDate: { gte: monthlyStart } },
        },
        select: { amount: true, purchase: { select: { transactionDate: true } } },
      }),
    ]);

    const monthlyPurchaseSales = this.buildMonthlySeries(monthlyStart, monthlyPurchases, monthlySales, monthlyCommissions);

    // ---------- Charts: product-wise purchase & sales distribution ----------
    const [purchaseByProduct, saleByProduct] = await Promise.all([
      this.prisma.purchaseItem.groupBy({
        by: ['productId'],
        where: { purchase: { businessId, status: TransactionStatus.CONFIRMED } },
        _sum: { quantityQuintal: true, grossAmount: true },
      }),
      this.prisma.saleItem.groupBy({
        by: ['productId'],
        where: { sale: { businessId, status: TransactionStatus.CONFIRMED } },
        _sum: { quantityQuintal: true, grossAmount: true },
      }),
    ]);
    const productIds = Array.from(new Set([...purchaseByProduct, ...saleByProduct].map((r) => r.productId)));
    const products = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true, localName: true } })
      : [];
    const productName = new Map(products.map((p) => [p.id, p.name]));
    const productPurchaseDistribution = purchaseByProduct
      .map((r) => ({
        productId: r.productId,
        name: productName.get(r.productId) || 'Unknown',
        quantity: Number(round3(r._sum.quantityQuintal || 0)),
        amount: moneyNum(r._sum.grossAmount || 0),
      }))
      .sort((a, b) => b.quantity - a.quantity);
    const productSalesDistribution = saleByProduct
      .map((r) => ({
        productId: r.productId,
        name: productName.get(r.productId) || 'Unknown',
        quantity: Number(round3(r._sum.quantityQuintal || 0)),
        amount: moneyNum(r._sum.grossAmount || 0),
      }))
      .sort((a, b) => b.quantity - a.quantity);

    // ---------- Farmer payment status distribution ----------
    const farmerPaymentStatus = purchaseStatusGroups.map((g) => ({
      status: g.paymentStatus,
      count: g._count._all,
      amount: moneyNum(g._sum.remainingAmount || 0),
      totalNet: moneyNum(g._sum.netAmount || 0),
    }));

    const activities = recentActivities.map((a) => ({
      id: a.id,
      action: a.action,
      entity: a.entity,
      entityId: a.entityId,
      description: a.description,
      createdAt: a.createdAt,
      user: a.user ? { id: a.user.id, name: a.user.name, role: a.user.role?.label } : null,
    }));

    return {
      stats: {
        totalFarmers,
        activeFarmers,
        totalCustomers,
        todayPurchases: {
          count: todayPurchaseAgg._count,
          quantity: Number(round3(todayPurchaseAgg._sum.totalQuantity || 0)),
          amount: moneyNum(todayPurchaseAgg._sum.netAmount || 0),
          grossAmount: moneyNum(todayPurchaseAgg._sum.grossAmount || 0),
        },
        todaySales: {
          count: todaySaleAgg._count,
          quantity: Number(round3(todaySaleAgg._sum.totalQuantity || 0)),
          amount: moneyNum(todaySaleAgg._sum.netAmount || 0),
          grossAmount: moneyNum(todaySaleAgg._sum.grossAmount || 0),
        },
        totalPurchases: purchaseAgg._count,
        totalSales: saleAgg._count,
        totalPurchaseAmount: moneyNum(purchaseAgg._sum.netAmount || 0),
        totalSalesAmount: moneyNum(saleAgg._sum.netAmount || 0),
        totalPurchaseQuantity: Number(round3(purchaseAgg._sum.totalQuantity || 0)),
        totalSalesQuantity: Number(round3(saleAgg._sum.totalQuantity || 0)),
        totalPurchaseDeductions: moneyNum(purchaseAgg._sum.totalDeductions || 0),
        totalPendingFarmerPayments: moneyNum(purchaseAgg._sum.remainingAmount || 0),
        totalPaidToFarmers: moneyNum(farmerPaymentAgg._sum.amount || 0),
        totalPaidToFarmersCount: farmerPaymentAgg._count,
        totalReceivedFromCustomers: moneyNum(customerReceiptAgg._sum.amount || 0),
        totalReceivedCount: customerReceiptAgg._count,
        totalOutstandingCustomerPayments: moneyNum(saleAgg._sum.remainingAmount || 0),
        totalCommissionEarned: moneyNum(commissionAgg._sum.amount || 0),
        availableStockQty: Number(round3(availableStockQty)),
        stockValue: moneyNum(stockValue),
        lowStockCount,
        outOfStockCount,
        pendingPurchaseCount,
        pendingSaleCount,
        unreadNotifications,
      },
      charts: {
        dailyPurchaseSales,
        monthlyPurchaseSales,
        monthlyRevenueCommission: monthlyPurchaseSales.map(({ month, label, revenue, commission, saleAmount }) => ({
          month,
          label,
          revenue,
          commission,
          saleAmount,
        })),
        productPurchaseDistribution,
        productSalesDistribution,
        farmerPaymentStatus,
      },
      recentActivities: activities,
      recentPurchases: recentPurchases.map((p) => ({
        id: p.id,
        purchaseNo: p.purchaseNo,
        farmerName: p.farmer.name,
        village: p.farmer.village,
        transactionDate: p.transactionDate,
        netAmount: moneyNum(p.netAmount),
        paymentStatus: p.paymentStatus,
        status: p.status,
      })),
      recentSales: recentSales.map((s) => ({
        id: s.id,
        invoiceNo: s.invoiceNo,
        customerName: s.customer.businessName,
        saleDate: s.saleDate,
        netAmount: moneyNum(s.netAmount),
        paymentStatus: s.paymentStatus,
        status: s.status,
      })),
    };
  }

  /** Totals and low/out-of-stock counts from inventory rows against the business default threshold. */
  private inventorySummary(inventoryRows: any[], defaultThreshold: Prisma.Decimal) {
    let availableStockQty = D(0);
    let stockValue = D(0);
    let lowStockCount = 0;
    let outOfStockCount = 0;
    for (const inv of inventoryRows) {
      const available = D(inv.availableStock);
      const threshold = D(inv.product.lowStockThreshold ?? defaultThreshold);
      availableStockQty = availableStockQty.plus(available);
      stockValue = stockValue.plus(inv.stockValue);
      if (available.lte(0)) outOfStockCount += 1;
      else if (threshold.gt(0) && available.lte(threshold)) lowStockCount += 1;
    }
    return { availableStockQty, stockValue, lowStockCount, outOfStockCount };
  }

  /** Purchases vs sales per day for the 14 days starting at `dailyStart`. */
  private async buildDailyChart(
    confirmedPurchase: object,
    confirmedSale: object,
    dailyStart: Date,
  ) {
    const [dailyPurchases, dailySales] = await Promise.all([
      this.prisma.purchase.findMany({
        where: { ...confirmedPurchase, transactionDate: { gte: dailyStart } },
        select: { transactionDate: true, netAmount: true, totalQuantity: true },
      }),
      this.prisma.sale.findMany({
        where: { ...confirmedSale, saleDate: { gte: dailyStart } },
        select: { saleDate: true, netAmount: true, totalQuantity: true },
      }),
    ]);

    const dailyMap = new Map<string, { purchaseAmount: Prisma.Decimal; purchaseQty: Prisma.Decimal; saleAmount: Prisma.Decimal; saleQty: Prisma.Decimal }>();
    for (let i = 0; i < 14; i++) {
      const key = toDateOnly(addDays(dailyStart, i));
      dailyMap.set(key, { purchaseAmount: D(0), purchaseQty: D(0), saleAmount: D(0), saleQty: D(0) });
    }
    for (const p of dailyPurchases) {
      const row = dailyMap.get(toDateOnly(p.transactionDate));
      if (row) {
        row.purchaseAmount = row.purchaseAmount.plus(p.netAmount);
        row.purchaseQty = row.purchaseQty.plus(p.totalQuantity);
      }
    }
    for (const s of dailySales) {
      const row = dailyMap.get(toDateOnly(s.saleDate));
      if (row) {
        row.saleAmount = row.saleAmount.plus(s.netAmount);
        row.saleQty = row.saleQty.plus(s.totalQuantity);
      }
    }
    return Array.from(dailyMap.entries()).map(([date, v]) => {
      const [, m, d] = date.split('-');
      return {
        date,
        label: `${d}/${m}`,
        purchaseAmount: moneyNum(v.purchaseAmount),
        purchaseQty: Number(round3(v.purchaseQty)),
        saleAmount: moneyNum(v.saleAmount),
        saleQty: Number(round3(v.saleQty)),
      };
    });
  }

  /** Purchases/sales/commission accumulated per month over the 6 months starting at `monthlyStart`. */
  private buildMonthlySeries(monthlyStart: Date, monthlyPurchases: any[], monthlySales: any[], monthlyCommissions: any[]) {
    const monthKeys: string[] = [];
    for (let i = 0; i < 6; i++) {
      monthKeys.push(monthKey(new Date(monthlyStart.getFullYear(), monthlyStart.getMonth() + i, 1)));
    }
    const monthMap = new Map<string, { purchaseAmount: Prisma.Decimal; purchaseQty: Prisma.Decimal; saleAmount: Prisma.Decimal; saleQty: Prisma.Decimal; commission: Prisma.Decimal }>();
    for (const k of monthKeys) {
      monthMap.set(k, { purchaseAmount: D(0), purchaseQty: D(0), saleAmount: D(0), saleQty: D(0), commission: D(0) });
    }
    for (const p of monthlyPurchases) {
      const row = monthMap.get(monthKey(p.transactionDate));
      if (row) {
        row.purchaseAmount = row.purchaseAmount.plus(p.netAmount);
        row.purchaseQty = row.purchaseQty.plus(p.totalQuantity);
      }
    }
    for (const s of monthlySales) {
      const row = monthMap.get(monthKey(s.saleDate));
      if (row) {
        row.saleAmount = row.saleAmount.plus(s.netAmount);
        row.saleQty = row.saleQty.plus(s.totalQuantity);
      }
    }
    for (const c of monthlyCommissions) {
      const row = monthMap.get(monthKey(c.purchase.transactionDate));
      if (row) row.commission = row.commission.plus(c.amount);
    }
    return monthKeys.map((key) => {
      const v = monthMap.get(key);
      return {
        month: key,
        label: monthLabel(key),
        purchaseAmount: moneyNum(v.purchaseAmount),
        purchaseQty: Number(round3(v.purchaseQty)),
        saleAmount: moneyNum(v.saleAmount),
        saleQty: Number(round3(v.saleQty)),
        revenue: moneyNum(v.saleAmount),
        commission: moneyNum(v.commission),
      };
    });
  }

  async globalSearch(user: AuthUser, q: string) {
    const term = (q || '').trim();
    if (!term) return { farmers: [], customers: [], products: [], purchases: [], sales: [], payments: [] };
    const businessId = user.businessId;
    const contains = { contains: term, mode: 'insensitive' as const };

    const [farmers, customers, products, purchases, sales, payments] = await Promise.all([
      this.prisma.farmer.findMany({
        where: { businessId, OR: [{ name: contains }, { mobile: contains }, { farmerCode: contains }, { village: contains }] },
        select: { id: true, farmerCode: true, name: true, mobile: true, village: true },
        take: 5,
        orderBy: { name: 'asc' },
      }),
      this.prisma.customer.findMany({
        where: { businessId, OR: [{ businessName: contains }, { contactPerson: contains }, { mobile: contains }, { customerCode: contains }] },
        select: { id: true, customerCode: true, businessName: true, contactPerson: true, mobile: true },
        take: 5,
        orderBy: { businessName: 'asc' },
      }),
      this.prisma.product.findMany({
        where: { businessId, OR: [{ name: contains }, { localName: contains }, { productCode: contains }] },
        select: { id: true, productCode: true, name: true, localName: true, unit: true },
        take: 5,
        orderBy: { name: 'asc' },
      }),
      this.prisma.purchase.findMany({
        where: { businessId, OR: [{ purchaseNo: contains }, { gatePassNumber: contains }, { lotNumber: contains }, { farmer: { name: contains } }] },
        select: { id: true, purchaseNo: true, transactionDate: true, netAmount: true, status: true, farmer: { select: { name: true } } },
        take: 5,
        orderBy: { transactionDate: 'desc' },
      }),
      this.prisma.sale.findMany({
        where: { businessId, OR: [{ invoiceNo: contains }, { customer: { businessName: contains } }] },
        select: { id: true, invoiceNo: true, saleDate: true, netAmount: true, status: true, customer: { select: { businessName: true } } },
        take: 5,
        orderBy: { saleDate: 'desc' },
      }),
      this.prisma.payment.findMany({
        where: { businessId, OR: [{ paymentNo: contains }, { referenceNumber: contains }, { farmer: { name: contains } }, { customer: { businessName: contains } }] },
        select: { id: true, paymentNo: true, direction: true, amount: true, paymentDate: true, farmer: { select: { name: true } }, customer: { select: { businessName: true } } },
        take: 5,
        orderBy: { paymentDate: 'desc' },
      }),
    ]);

    return { farmers, customers, products, purchases, sales, payments };
  }
}
