import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InventoryMovementType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StockLedgerService } from '../common/services/stock-ledger.service';
import { AuditService } from '../common/services/audit.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, round2, round3 } from '../common/utils/money';
import { endOfDay, parseDateInput } from '../common/utils/dates';
import { AuthUser } from '../common/decorators/auth.decorators';
import { AdjustStockDto } from '../products/dto/product.dto';

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockLedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsHelper,
  ) {}

  private canOverride(user: AuthUser) {
    return user.role === 'SUPER_ADMIN' || user.role === 'MERCHANT' || user.permissions?.includes('inventory.override');
  }

  async findAll(
    user: AuthUser,
    query: { search?: string; lowStockOnly?: string; page?: number; limit?: number; sortBy?: string; sortOrder?: string },
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const search = query.search?.trim();
    const business = await this.prisma.business.findUnique({ where: { id: user.businessId } });
    const defaultThreshold = D(business?.lowStockThreshold ?? 0);

    // Ensure every product has an inventory row so the stock dashboard is complete.
    const products = await this.prisma.product.findMany({
      where: { businessId: user.businessId },
      include: { inventory: true, category: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' },
    });

    const missing = products.filter((p) => !p.inventory);
    if (missing.length) {
      await this.prisma.inventory.createMany({
        data: missing.map((p) => ({ businessId: user.businessId, productId: p.id })),
        skipDuplicates: true,
      });
    }
    const inventories = await this.prisma.inventory.findMany({
      where: { businessId: user.businessId },
      include: { product: { include: { category: { select: { id: true, name: true } } } } },
      orderBy: { product: { name: 'asc' } },
    });

    let rows = inventories.map((inv) => {
      const threshold = D(inv.product.lowStockThreshold ?? defaultThreshold);
      const available = D(inv.availableStock);
      return {
        id: inv.id,
        productId: inv.productId,
        productCode: inv.product.productCode,
        productName: inv.product.name,
        localName: inv.product.localName,
        category: inv.product.category?.name || null,
        unit: inv.product.unit,
        status: inv.product.status,
        openingStock: round3(inv.openingStock),
        purchasedQty: round3(inv.purchasedQty),
        soldQty: round3(inv.soldQty),
        returnedQty: round3(inv.returnedQty),
        adjustmentQty: round3(inv.adjustmentQty),
        availableStock: round3(inv.availableStock),
        avgCostRate: Number(inv.avgCostRate),
        stockValue: round2(inv.stockValue),
        lowStockThreshold: threshold,
        isLowStock: threshold.gt(0) && available.lte(threshold) && available.gt(0),
        isOutOfStock: available.lte(0),
        updatedAt: inv.updatedAt,
      };
    });

    if (search) {
      const s = search.toLowerCase();
      rows = rows.filter(
        (r) =>
          r.productName.toLowerCase().includes(s) ||
          (r.localName || '').toLowerCase().includes(s) ||
          r.productCode.toLowerCase().includes(s) ||
          (r.category || '').toLowerCase().includes(s),
      );
    }
    if (query.lowStockOnly === 'true') rows = rows.filter((r) => r.isLowStock || r.isOutOfStock);

    const sortBy = query.sortBy || 'productName';
    const dir = query.sortOrder === 'desc' ? -1 : 1;
    rows.sort((a, b) => {
      if (sortBy === 'availableStock') return (Number(a.availableStock) - Number(b.availableStock)) * dir;
      if (sortBy === 'stockValue') return (Number(a.stockValue) - Number(b.stockValue)) * dir;
      return a.productName.localeCompare(b.productName) * dir;
    });

    const totalStockQty = rows.reduce((acc, r) => acc.plus(D(r.availableStock)), D(0));
    const totalStockValue = rows.reduce((acc, r) => acc.plus(D(r.stockValue)), D(0));
    const totalPurchased = rows.reduce((acc, r) => acc.plus(D(r.purchasedQty)), D(0));
    const totalSold = rows.reduce((acc, r) => acc.plus(D(r.soldQty)), D(0));
    const lowStockCount = rows.filter((r) => r.isLowStock).length;
    const outOfStockCount = rows.filter((r) => r.isOutOfStock).length;

    const total = rows.length;
    const paged = rows.slice((page - 1) * limit, page * limit);

    return {
      data: paged,
      summary: {
        totalProducts: total,
        totalStockQty: round3(totalStockQty),
        totalStockValue: round2(totalStockValue),
        totalPurchasedQty: round3(totalPurchased),
        totalSoldQty: round3(totalSold),
        lowStockCount,
        outOfStockCount,
      },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async movements(
    user: AuthUser,
    query: { productId?: string; type?: InventoryMovementType; from?: string; to?: string; page?: number; limit?: number },
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const where: Prisma.InventoryMovementWhereInput = {
      businessId: user.businessId,
      ...(query.productId ? { productId: query.productId } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: parseDateInput(query.from) } : {}),
              ...(query.to ? { lte: endOfDay(query.to) } : {}),
            },
          }
        : {}),
    };
    const [total, data, aggregate] = await Promise.all([
      this.prisma.inventoryMovement.count({ where }),
      this.prisma.inventoryMovement.findMany({
        where,
        include: {
          product: { select: { id: true, name: true, productCode: true, unit: true } },
          createdBy: { select: { id: true, name: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.inventoryMovement.aggregate({ where, _sum: { quantityQuintal: true, value: true } }),
    ]);
    return {
      data,
      summary: {
        totalQuantity: round3(aggregate._sum.quantityQuintal || 0),
        totalValue: round2(aggregate._sum.value || 0),
      },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async register(user: AuthUser, query: { from?: string; to?: string }) {
    const business = await this.prisma.business.findUnique({ where: { id: user.businessId } });
    const defaultThreshold = D(business?.lowStockThreshold ?? 0);
    const inventories = await this.prisma.inventory.findMany({
      where: { businessId: user.businessId },
      include: { product: { select: { id: true, name: true, productCode: true, unit: true, lowStockThreshold: true } } },
      orderBy: { product: { name: 'asc' } },
    });

    const movementWhere: Prisma.InventoryMovementWhereInput = {
      businessId: user.businessId,
      ...(query.from || query.to
        ? {
            createdAt: {
              ...(query.from ? { gte: parseDateInput(query.from) } : {}),
              ...(query.to ? { lte: endOfDay(query.to) } : {}),
            },
          }
        : {}),
    };
    const movements = await this.prisma.inventoryMovement.findMany({
      where: movementWhere,
      select: { productId: true, type: true, quantityQuintal: true },
    });
    const byProduct = new Map<string, { purchases: Prisma.Decimal; sales: Prisma.Decimal; returns: Prisma.Decimal; adjustments: Prisma.Decimal }>();
    for (const m of movements) {
      const cur = byProduct.get(m.productId) || { purchases: D(0), sales: D(0), returns: D(0), adjustments: D(0) };
      const qty = D(m.quantityQuintal);
      if (m.type === 'PURCHASE') cur.purchases = cur.purchases.plus(qty);
      else if (m.type === 'SALE') cur.sales = cur.sales.plus(qty.negated());
      else if (m.type === 'RETURN') cur.returns = cur.returns.plus(qty);
      else cur.adjustments = cur.adjustments.plus(qty);
      byProduct.set(m.productId, cur);
    }

    const rows = inventories.map((inv) => {
      const mv = byProduct.get(inv.productId) || { purchases: D(0), sales: D(0), returns: D(0), adjustments: D(0) };
      const closing = D(inv.availableStock);
      const netMovement = mv.purchases.minus(mv.sales).plus(mv.returns).plus(mv.adjustments);
      const periodOpening = round3(closing.minus(netMovement));
      const threshold = D(inv.product.lowStockThreshold ?? defaultThreshold);
      return {
        productId: inv.productId,
        productCode: inv.product.productCode,
        productName: inv.product.name,
        unit: inv.product.unit,
        openingStock: periodOpening,
        purchases: round3(mv.purchases),
        sales: round3(mv.sales),
        returns: round3(mv.returns),
        adjustments: round3(mv.adjustments),
        closingStock: round3(closing),
        avgCostRate: Number(inv.avgCostRate),
        stockValue: round2(inv.stockValue),
        isLowStock: threshold.gt(0) && D(inv.availableStock).lte(threshold),
      };
    });

    return { data: rows, from: query.from || null, to: query.to || null };
  }

  async adjust(user: AuthUser, dto: AdjustStockDto) {
    const product = await this.prisma.product.findFirst({ where: { id: dto.productId, businessId: user.businessId } });
    if (!product) throw new NotFoundException('Product not found');
    if (dto.allowNegativeStock && !this.canOverride(user)) {
      throw new ForbiddenException('You are not authorized to allow negative stock');
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const res = await this.stock.adjustStock(tx, {
        businessId: user.businessId,
        productId: dto.productId,
        quantityQuintal: dto.quantityQuintal,
        reason: dto.reason.trim(),
        ratePerQuintal: dto.ratePerQuintal,
        createdById: user.id,
        allowNegativeStock: !!dto.allowNegativeStock && this.canOverride(user),
      });
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'ADJUST', entity: 'Inventory', entityId: dto.productId,
          description: `Stock adjusted for ${product.name} by ${dto.quantityQuintal} QTL: ${dto.reason.trim()}`,
          oldValues: { productId: dto.productId },
          newValues: { quantity: dto.quantityQuintal, reason: dto.reason.trim(), availableStock: res.availableStock.toString(), avgCostRate: res.avgCostRate.toString() },
        },
        tx,
      );

      // Low stock / out of stock notification
      const business = await tx.business.findUnique({ where: { id: user.businessId } });
      const threshold = D(product.lowStockThreshold ?? business?.lowStockThreshold ?? 0);
      if (threshold.gt(0) && D(res.availableStock).lte(threshold)) {
        await this.notifications.notify(
          {
            businessId: user.businessId,
            title: 'Stock running low',
            message: `${product.name} has ${res.availableStock.toString()} QTL available (alert threshold ${threshold.toString()} QTL).`,
            type: 'STOCK_LOW',
            link: '/inventory',
          },
          tx,
        );
      }
      return res;
    });
    return { message: 'Stock adjusted successfully', ...result };
  }
}
