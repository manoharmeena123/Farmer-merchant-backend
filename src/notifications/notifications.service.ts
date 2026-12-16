import { Injectable, NotFoundException } from '@nestjs/common';
import { NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, moneyNum, round3 } from '../common/utils/money';
import { AuthUser } from '../common/decorators/auth.decorators';

const NOTIFICATION_TYPES = Object.values(NotificationType);

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly helper: NotificationsHelper,
  ) {}

  private scope(user: AuthUser): Prisma.NotificationWhereInput {
    return { businessId: user.businessId, OR: [{ userId: null }, { userId: user.id }] };
  }

  async list(
    user: AuthUser,
    query: { unreadOnly?: string; type?: string; page?: string; limit?: string },
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const unreadOnly = query.unreadOnly === 'true' || query.unreadOnly === '1';
    const type = query.type && NOTIFICATION_TYPES.includes(query.type as NotificationType) ? (query.type as NotificationType) : undefined;

    const where: Prisma.NotificationWhereInput = {
      ...this.scope(user),
      ...(unreadOnly ? { isRead: false } : {}),
      ...(type ? { type } : {}),
    };

    const [total, data, unreadCount, typeGroups] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.notification.count({ where: { ...this.scope(user), isRead: false } }),
      this.prisma.notification.groupBy({
        by: ['type'],
        where: this.scope(user),
        _count: { _all: true },
      }),
    ]);

    return {
      data,
      unreadCount,
      counts: typeGroups.reduce((acc, g) => {
        acc[g.type] = g._count._all;
        return acc;
      }, {} as Record<string, number>),
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async unreadCount(user: AuthUser) {
    const unreadCount = await this.prisma.notification.count({ where: { ...this.scope(user), isRead: false } });
    return { unreadCount };
  }

  async markRead(user: AuthUser, id: string) {
    const existing = await this.prisma.notification.findFirst({ where: { id, ...this.scope(user) } });
    if (!existing) throw new NotFoundException('Notification not found');
    return this.prisma.notification.update({ where: { id }, data: { isRead: true } });
  }

  async markUnread(user: AuthUser, id: string) {
    const existing = await this.prisma.notification.findFirst({ where: { id, ...this.scope(user) } });
    if (!existing) throw new NotFoundException('Notification not found');
    return this.prisma.notification.update({ where: { id }, data: { isRead: false } });
  }

  async markAllRead(user: AuthUser) {
    const result = await this.prisma.notification.updateMany({
      where: { ...this.scope(user), isRead: false },
      data: { isRead: true },
    });
    return { updated: result.count, unreadCount: 0 };
  }

  async remove(user: AuthUser, id: string) {
    const existing = await this.prisma.notification.findFirst({ where: { id, ...this.scope(user) } });
    if (!existing) throw new NotFoundException('Notification not found');
    await this.prisma.notification.delete({ where: { id } });
    return { message: 'Notification removed' };
  }

  /**
   * Generates fresh alerts for overdue farmer payments, overdue customer receipts and low stock.
   * Duplicate alerts of the same type and link created in the last 24 hours are skipped.
   */
  async refresh(user: AuthUser) {
    const businessId = user.businessId;
    const [business, settings, existingRecent] = await Promise.all([
      this.prisma.business.findUnique({ where: { id: businessId } }),
      this.prisma.businessSetting.findUnique({ where: { businessId } }),
      this.prisma.notification.findMany({
        where: { businessId, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
        select: { type: true, link: true },
      }),
    ]);
    const reminderDays = settings?.paymentReminderDays ?? 7;
    const cutoff = new Date(Date.now() - reminderDays * 24 * 60 * 60 * 1000);
    const lowStockAlerts = settings?.lowStockAlerts ?? true;
    const defaultThreshold = D(business?.lowStockThreshold ?? 0);
    const recentKeys = new Set(existingRecent.map((n) => `${n.type}|${n.link || ''}`));

    const candidates: Array<{ type: NotificationType; link: string; title: string; message: string }> = [];

    // Overdue farmer payments
    candidates.push(...(await this.farmerOverdueCandidates(businessId, cutoff, reminderDays)));

    // Overdue customer receipts
    candidates.push(...(await this.customerOverdueCandidates(businessId, cutoff, reminderDays)));

    // Low stock
    if (lowStockAlerts) {
      candidates.push(...(await this.lowStockCandidates(businessId, defaultThreshold)));
    }

    const fresh = candidates.filter((c) => !recentKeys.has(`${c.type}|${c.link}`));
    await this.helper.notifyMany(
      fresh.map((c) => ({ businessId, title: c.title, message: c.message, type: c.type, link: c.link })),
    );

    return {
      created: fresh.length,
      scanned: candidates.length,
      unreadCount: await this.prisma.notification.count({ where: { ...this.scope(user), isRead: false } }),
    };
  }

  /** Grouped overdue farmer payment alerts (capped at 15 farmers). */
  private async farmerOverdueCandidates(businessId: string, cutoff: Date, reminderDays: number) {
    const pendingPurchases = await this.prisma.purchase.findMany({
      where: { businessId, status: 'CONFIRMED', paymentStatus: { in: ['PENDING', 'PARTIALLY_PAID'] }, remainingAmount: { gt: 0 }, transactionDate: { lt: cutoff } },
      select: { farmerId: true, remainingAmount: true, farmer: { select: { name: true, farmerCode: true } } },
      orderBy: { transactionDate: 'asc' },
      take: 500,
    });
    const farmerPending = new Map<string, { name: string; code: string; amount: Prisma.Decimal; count: number }>();
    for (const p of pendingPurchases) {
      const cur = farmerPending.get(p.farmerId) || { name: p.farmer.name, code: p.farmer.farmerCode, amount: D(0), count: 0 };
      cur.amount = cur.amount.plus(p.remainingAmount);
      cur.count += 1;
      farmerPending.set(p.farmerId, cur);
    }
    const out: Array<{ type: NotificationType; link: string; title: string; message: string }> = [];
    for (const [farmerId, info] of Array.from(farmerPending).slice(0, 15)) {
      out.push({
        type: 'PAYMENT_OVERDUE',
        link: `/purchases?farmerId=${farmerId}`,
        title: `Pending farmer payment: ${info.name}`,
        message: `Rs. ${moneyNum(info.amount)} is pending for ${info.count} purchase(s) of ${info.name} (${info.code}) older than ${reminderDays} days.`,
      });
    }
    return out;
  }

  /** Grouped overdue customer receipt alerts (capped at 15 customers). */
  private async customerOverdueCandidates(businessId: string, cutoff: Date, reminderDays: number) {
    const pendingSales = await this.prisma.sale.findMany({
      where: { businessId, status: 'CONFIRMED', paymentStatus: { in: ['PENDING', 'PARTIALLY_PAID'] }, remainingAmount: { gt: 0 }, saleDate: { lt: cutoff } },
      select: { customerId: true, remainingAmount: true, customer: { select: { businessName: true, customerCode: true } } },
      orderBy: { saleDate: 'asc' },
      take: 500,
    });
    const customerPending = new Map<string, { name: string; code: string; amount: Prisma.Decimal; count: number }>();
    for (const s of pendingSales) {
      const cur = customerPending.get(s.customerId) || { name: s.customer.businessName, code: s.customer.customerCode, amount: D(0), count: 0 };
      cur.amount = cur.amount.plus(s.remainingAmount);
      cur.count += 1;
      customerPending.set(s.customerId, cur);
    }
    const out: Array<{ type: NotificationType; link: string; title: string; message: string }> = [];
    for (const [customerId, info] of Array.from(customerPending).slice(0, 15)) {
      out.push({
        type: 'PAYMENT_OVERDUE',
        link: `/sales?customerId=${customerId}`,
        title: `Outstanding receipt: ${info.name}`,
        message: `Rs. ${moneyNum(info.amount)} is outstanding from ${info.name} (${info.code}) across ${info.count} invoice(s) older than ${reminderDays} days.`,
      });
    }
    return out;
  }

  /** Low/out-of-stock alerts for products at or below their effective threshold (capped at 20). */
  private async lowStockCandidates(businessId: string, defaultThreshold: Prisma.Decimal) {
    const inventory = await this.prisma.inventory.findMany({
      where: { businessId, product: { status: 'ACTIVE' } },
      include: { product: { select: { id: true, name: true, productCode: true, lowStockThreshold: true, unit: true } } },
    });
    const out: Array<{ type: NotificationType; link: string; title: string; message: string }> = [];
    for (const inv of inventory) {
      if (out.length >= 20) break;
      const threshold = D(inv.product.lowStockThreshold ?? defaultThreshold);
      const available = D(inv.availableStock);
      if (threshold.lte(0) || available.gt(threshold)) continue;
      const outLabel = available.lte(0) ? 'Out of stock' : 'Low stock';
      out.push({
        type: 'STOCK_LOW',
        link: `/inventory?productId=${inv.product.id}`,
        title: `${outLabel}: ${inv.product.name}`,
        message: `${inv.product.name} (${inv.product.productCode}) has ${round3(available)} QTL available against a threshold of ${round3(threshold)} QTL.`,
      });
    }
    return out;
  }
}
