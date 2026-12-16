import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SequenceService } from '../common/services/sequence.service';
import { AuditService } from '../common/services/audit.service';
import { NotificationsHelper } from '../common/services/notifications.helper';
import { D, round3 } from '../common/utils/money';
import { endOfDay, parseDateInput, startOfDay } from '../common/utils/dates';
import { CreateWeighmentDto, UpdateWeighmentDto, WeighmentQueryDto } from './dto/weighment.dto';
import { AuthUser } from '../common/decorators/auth.decorators';

@Injectable()
export class WeighmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequence: SequenceService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsHelper,
  ) {}

  private canOverride(user: AuthUser) {
    return user.role === 'SUPER_ADMIN' || user.role === 'MERCHANT' || user.permissions?.includes('inventory.override');
  }

  private computeNet(user: AuthUser, gross: number, tare: number, overrideNet?: number, reason?: string) {
    const grossD = D(gross);
    const tareD = D(tare);
    if (grossD.lte(0)) throw new BadRequestException('Gross weight must be greater than zero');
    if (tareD.lt(0)) throw new BadRequestException('Tare weight cannot be negative');
    if (tareD.gt(grossD)) throw new BadRequestException('Tare weight cannot be greater than gross weight');
    const computed = round3(grossD.minus(tareD));
    if (overrideNet !== undefined && overrideNet !== null) {
      const manual = round3(overrideNet);
      if (manual.lte(0)) throw new BadRequestException('Net weight must be greater than zero');
      if (!manual.eq(computed)) {
        if (!this.canOverride(user)) {
          throw new ForbiddenException('Only an authorized user can manually adjust net weight');
        }
        if (!reason?.trim()) throw new BadRequestException('Override reason is required for manual net weight adjustment');
        return { net: manual, computed, overridden: true };
      }
    }
    return { net: computed, computed, overridden: false };
  }

  async findAll(user: AuthUser, query: WeighmentQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.WeighmentRecordWhereInput = {
      businessId: user.businessId,
      ...(query.farmerId ? { farmerId: query.farmerId } : {}),
      ...(query.unlinked === 'true' ? { purchaseId: null } : {}),
      ...(query.from || query.to
        ? {
            weighmentDate: {
              ...(query.from ? { gte: startOfDay(query.from) } : {}),
              ...(query.to ? { lte: endOfDay(query.to) } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { slipNumber: { contains: search, mode: 'insensitive' } },
              { vehicleNumber: { contains: search, mode: 'insensitive' } },
              { farmer: { name: { contains: search, mode: 'insensitive' } } },
              { farmer: { mobile: { contains: search } } },
            ],
          }
        : {}),
    };

    const [total, records, aggregate] = await Promise.all([
      this.prisma.weighmentRecord.count({ where }),
      this.prisma.weighmentRecord.findMany({
        where,
        include: {
          farmer: { select: { id: true, name: true, farmerCode: true, mobile: true, village: true } },
          product: { select: { id: true, name: true, unit: true } },
          operator: { select: { id: true, name: true } },
          purchase: { select: { id: true, purchaseNo: true, status: true } },
        },
        orderBy: [{ weighmentDate: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.weighmentRecord.aggregate({
        where,
        _sum: { grossWeightKg: true, tareWeightKg: true, netWeightKg: true, bagCount: true },
      }),
    ]);

    return {
      data: records,
      summary: {
        grossWeightKg: Number(aggregate._sum.grossWeightKg || 0),
        tareWeightKg: Number(aggregate._sum.tareWeightKg || 0),
        netWeightKg: Number(aggregate._sum.netWeightKg || 0),
        bagCount: aggregate._sum.bagCount || 0,
      },
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async findOne(user: AuthUser, id: string) {
    const record = await this.prisma.weighmentRecord.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        farmer: { select: { id: true, name: true, farmerCode: true, mobile: true, village: true, district: true } },
        product: { select: { id: true, name: true, unit: true } },
        operator: { select: { id: true, name: true } },
        purchase: { select: { id: true, purchaseNo: true, status: true } },
        business: { select: { name: true, mandiName: true, address: true, mobile: true } },
      },
    });
    if (!record) throw new NotFoundException('Weighment record not found');
    return record;
  }

  async create(user: AuthUser, dto: CreateWeighmentDto) {
    const farmer = await this.prisma.farmer.findFirst({ where: { id: dto.farmerId, businessId: user.businessId } });
    if (!farmer) throw new BadRequestException('Invalid farmer');
    if (dto.productId) {
      const product = await this.prisma.product.findFirst({ where: { id: dto.productId, businessId: user.businessId } });
      if (!product) throw new BadRequestException('Invalid product');
    }

    const { net, computed, overridden } = this.computeNet(user, dto.grossWeightKg, dto.tareWeightKg, dto.netWeightKg, dto.overrideReason);
    const business = await this.prisma.business.findUnique({ where: { id: user.businessId } });

    const record = await this.prisma.$transaction(async (tx) => {
      const slipNumber = await this.sequence.nextCode(
        user.businessId,
        'weighment',
        business?.weighmentPrefix || 'WGM',
        tx,
        5,
      );
      const created = await tx.weighmentRecord.create({
        data: {
          businessId: user.businessId,
          slipNumber,
          farmerId: dto.farmerId,
          productId: dto.productId || null,
          vehicleNumber: dto.vehicleNumber?.trim() || null,
          grossWeightKg: D(dto.grossWeightKg),
          tareWeightKg: D(dto.tareWeightKg),
          netWeightKg: net,
          bagCount: dto.bagCount || 0,
          weighmentDate: parseDateInput(dto.weighmentDate) || new Date(),
          operatorId: user.id,
          notes: dto.notes || null,
        },
        include: { farmer: { select: { name: true, farmerCode: true, mobile: true, village: true } }, product: true },
      });

      await this.audit.log(
        {
          businessId: user.businessId,
          userId: user.id,
          action: 'CREATE',
          entity: 'Weighment',
          entityId: created.id,
          description: `Weighment ${slipNumber} recorded for ${farmer.name}: net ${net.toString()} kg`,
          newValues: {
            slipNumber, grossWeightKg: dto.grossWeightKg, tareWeightKg: dto.tareWeightKg,
            computedNetWeightKg: computed.toString(), netWeightKg: net.toString(), overridden,
          },
        },
        tx,
      );
      if (overridden) {
        await this.notifications.notify(
          {
            businessId: user.businessId,
            title: 'Weighment net weight adjusted',
            message: `${slipNumber}: net weight changed from ${computed.toString()} kg to ${net.toString()} kg. Reason: ${dto.overrideReason}`,
            type: 'TRANSACTION',
            link: `/weighments/${created.id}`,
          },
          tx,
        );
      }
      return created;
    });

    return record;
  }

  async update(user: AuthUser, id: string, dto: UpdateWeighmentDto) {
    const existing = await this.prisma.weighmentRecord.findFirst({
      where: { id, businessId: user.businessId },
      include: { purchase: { select: { id: true, status: true, purchaseNo: true } } },
    });
    if (!existing) throw new NotFoundException('Weighment record not found');

    const weightChangeRequested =
      dto.grossWeightKg !== undefined || dto.tareWeightKg !== undefined || dto.netWeightKg !== undefined;
    if (existing.purchase && existing.purchase.status === 'CONFIRMED' && weightChangeRequested) {
      throw new BadRequestException(
        `This weighment is linked to confirmed purchase ${existing.purchase.purchaseNo}. Edit the purchase to adjust quantities instead.`,
      );
    }

    const gross = dto.grossWeightKg !== undefined ? dto.grossWeightKg : Number(existing.grossWeightKg);
    const tare = dto.tareWeightKg !== undefined ? dto.tareWeightKg : Number(existing.tareWeightKg);
    const { net, computed, overridden } = this.computeNet(user, gross, tare, dto.netWeightKg, dto.overrideReason);

    if (dto.farmerId) {
      const farmer = await this.prisma.farmer.findFirst({ where: { id: dto.farmerId, businessId: user.businessId } });
      if (!farmer) throw new BadRequestException('Invalid farmer');
    }
    if (dto.productId) {
      const product = await this.prisma.product.findFirst({ where: { id: dto.productId, businessId: user.businessId } });
      if (!product) throw new BadRequestException('Invalid product');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const record = await tx.weighmentRecord.update({
        where: { id },
        data: {
          ...(dto.farmerId !== undefined ? { farmerId: dto.farmerId } : {}),
          ...(dto.productId !== undefined ? { productId: dto.productId || null } : {}),
          ...(dto.vehicleNumber !== undefined ? { vehicleNumber: dto.vehicleNumber || null } : {}),
          grossWeightKg: D(gross),
          tareWeightKg: D(tare),
          netWeightKg: net,
          ...(dto.bagCount !== undefined ? { bagCount: dto.bagCount } : {}),
          ...(dto.weighmentDate !== undefined ? { weighmentDate: parseDateInput(dto.weighmentDate) || existing.weighmentDate } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes || null } : {}),
        },
        include: { farmer: true, product: true, operator: true },
      });
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'UPDATE', entity: 'Weighment', entityId: id,
          description: `Updated weighment ${existing.slipNumber}`,
          oldValues: { grossWeightKg: existing.grossWeightKg, tareWeightKg: existing.tareWeightKg, netWeightKg: existing.netWeightKg },
          newValues: {
            grossWeightKg: record.grossWeightKg, tareWeightKg: record.tareWeightKg, netWeightKg: record.netWeightKg,
            computedNetWeightKg: computed.toString(), overridden, overrideReason: dto.overrideReason || null,
          },
        },
        tx,
      );
      return record;
    });
    return updated;
  }
}
