import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hash } from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { moneyNum } from '../common/utils/money';
import { AuthUser } from '../common/decorators/auth.decorators';
import { BusinessQueryDto, CreateBusinessDto, UpdateBusinessDto } from './dto/business.dto';
import { buildBusinessProfileUpdate } from '../common/utils/business-profile.mapper';

@Injectable()
export class BusinessesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private serialize(business: any) {
    return {
      ...business,
      defaultCommissionRate: Number(business.defaultCommissionRate ?? 0),
      defaultMandiFeeRate: Number(business.defaultMandiFeeRate ?? 0),
      lowStockThreshold: Number(business.lowStockThreshold ?? 0),
    };
  }

  private async businessStats(businessId: string) {
    const [purchaseAgg, saleAgg, pendingPurchaseAgg, pendingSaleAgg] = await Promise.all([
      this.prisma.purchase.aggregate({
        where: { businessId, status: 'CONFIRMED' },
        _sum: { netAmount: true, totalQuantity: true },
        _count: true,
      }),
      this.prisma.sale.aggregate({
        where: { businessId, status: 'CONFIRMED' },
        _sum: { netAmount: true, totalQuantity: true },
        _count: true,
      }),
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
    ]);
    return {
      purchases: {
        count: purchaseAgg._count,
        netAmount: moneyNum(purchaseAgg._sum.netAmount),
        quantity: moneyNum(purchaseAgg._sum.totalQuantity),
        pendingAmount: moneyNum(pendingPurchaseAgg._sum.remainingAmount),
        pendingCount: pendingPurchaseAgg._count,
      },
      sales: {
        count: saleAgg._count,
        netAmount: moneyNum(saleAgg._sum.netAmount),
        quantity: moneyNum(saleAgg._sum.totalQuantity),
        outstandingAmount: moneyNum(pendingSaleAgg._sum.remainingAmount),
        outstandingCount: pendingSaleAgg._count,
      },
    };
  }

  async list(query: BusinessQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.BusinessWhereInput = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { merchantName: { contains: search, mode: 'insensitive' } },
            { mandiName: { contains: search, mode: 'insensitive' } },
            { mobile: { contains: search, mode: 'insensitive' } },
            { users: { some: { email: { contains: search, mode: 'insensitive' } } } },
          ],
        }
      : {};

    const [total, businesses] = await Promise.all([
      this.prisma.business.count({ where }),
      this.prisma.business.findMany({
        where,
        include: {
          _count: { select: { users: true, farmers: true, customers: true, products: true, purchases: true, sales: true } },
          users: {
            where: { role: { name: 'MERCHANT' } },
            select: { id: true, name: true, email: true, phone: true, status: true },
            orderBy: { createdAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const data = await Promise.all(
      businesses.map(async (b) => {
        const stats = await this.businessStats(b.id);
        const owner = b.users[0] || null;
        return {
          ...this.serialize(b),
          owner,
          counts: b._count,
          stats,
        };
      }),
    );

    return {
      data,
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async options() {
    const businesses = await this.prisma.business.findMany({
      select: { id: true, name: true, merchantName: true },
      orderBy: { name: 'asc' },
    });
    return { data: businesses };
  }

  async findOne(id: string) {
    const business = await this.prisma.business.findUnique({
      where: { id },
      include: {
        settings: true,
        users: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            status: true,
            lastLoginAt: true,
            createdAt: true,
            role: { select: { name: true, label: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        _count: { select: { farmers: true, customers: true, products: true, users: true } },
      },
    });
    if (!business) throw new NotFoundException('Business not found');
    const stats = await this.businessStats(business.id);
    const recentLogs = await this.prisma.auditLog.findMany({
      where: { businessId: id },
      include: { user: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    return {
      ...this.serialize(business),
      users: business.users.map((u) => ({ ...u, role: u.role.name, roleLabel: u.role.label })),
      settings: business.settings
        ? {
            ...business.settings,
            notificationPreferences: { ...(business.settings.notificationPreferences as object || {}) },
            printSettings: { ...(business.settings.printSettings as object || {}) },
          }
        : null,
      counts: business._count,
      stats,
      recentLogs: recentLogs.map((l) => ({
        id: l.id,
        action: l.action,
        entity: l.entity,
        description: l.description,
        userName: l.user?.name || 'System',
        createdAt: l.createdAt,
      })),
    };
  }

  async create(currentUser: AuthUser, dto: CreateBusinessDto) {
    const ownerEmail = dto.ownerEmail.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email: ownerEmail } });
    if (existing) throw new BadRequestException('A user with this owner email already exists');

    const merchantRole = await this.prisma.role.findUnique({ where: { name: 'MERCHANT' } });
    if (!merchantRole) throw new BadRequestException('Roles are not seeded. Please run the seed script first.');

    if (dto.financialYear && !/^\d{4}-\d{2,4}$/.test(dto.financialYear.trim())) {
      throw new BadRequestException('Financial year must look like 2026-27');
    }

    const passwordHash = await hash(dto.ownerPassword, 10);
    const created = await this.prisma.$transaction(async (tx) => {
      const business = await tx.business.create({
        data: {
          name: dto.name.trim(),
          merchantName: dto.merchantName.trim(),
          mandiName: dto.mandiName?.trim() || null,
          address: dto.address?.trim() || null,
          mobile: dto.mobile?.trim() || null,
          gstNumber: dto.gstNumber?.trim().toUpperCase() || null,
          panNumber: dto.panNumber?.trim().toUpperCase() || null,
          financialYear: dto.financialYear?.trim() || '2026-27',
          defaultLanguage: dto.defaultLanguage?.trim() || 'en',
          defaultCommissionRate: dto.defaultCommissionRate ?? 0,
          defaultMandiFeeRate: dto.defaultMandiFeeRate ?? 0,
          lowStockThreshold: dto.lowStockThreshold ?? 10,
          settings: {
            create: {
              notificationPreferences: { paymentPending: true, paymentOverdue: true, lowStock: true, purchase: true, sale: true, dailyReport: false },
              printSettings: { paperSize: 'A4', showLogo: true, showGst: true, showFooter: true, copies: 1 },
              footerNote: 'Thank you for your business.',
              lowStockAlerts: true,
              paymentReminderDays: 7,
            },
          },
        },
      });
      await tx.user.create({
        data: {
          businessId: business.id,
          email: ownerEmail,
          passwordHash,
          name: dto.ownerName.trim(),
          phone: dto.ownerPhone?.trim() || null,
          roleId: merchantRole.id,
        },
      });
      return business;
    });

    await this.audit.log({
      businessId: created.id,
      userId: currentUser.id,
      action: 'CREATE',
      entity: 'Business',
      entityId: created.id,
      description: `Created business ${created.name} with owner ${dto.ownerName} (${ownerEmail})`,
      newValues: { name: created.name, merchantName: created.merchantName, ownerEmail },
    });

    return this.findOne(created.id);
  }

  async update(currentUser: AuthUser, id: string, dto: UpdateBusinessDto) {
    const existing = await this.prisma.business.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Business not found');

    const data = buildBusinessProfileUpdate(dto);

    const updated = await this.prisma.business.update({ where: { id }, data });
    await this.audit.log({
      businessId: id,
      userId: currentUser.id,
      action: 'UPDATE',
      entity: 'Business',
      entityId: id,
      description: `Super Admin updated business ${updated.name}`,
      oldValues: { name: existing.name, merchantName: existing.merchantName, financialYear: existing.financialYear },
      newValues: { name: updated.name, merchantName: updated.merchantName, financialYear: updated.financialYear },
    });
    return this.findOne(id);
  }
}
