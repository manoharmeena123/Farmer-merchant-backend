import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CalculationType, CommissionRule, DeductionType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { D } from '../common/utils/money';
import {
  CommissionQueryDto, CreateCommissionRuleDto, ResolveCommissionDto, UpdateCommissionRuleDto,
} from './dto/commission.dto';
import { AuthUser } from '../common/decorators/auth.decorators';

const CHARGE_LABELS: Record<string, string> = {
  COMMISSION: 'Commission',
  MANDI_FEE: 'Mandi Fee',
  LABOUR: 'Labour Charges',
  WEIGHMENT: 'Weighment Charges',
  TRANSPORTATION: 'Transportation Charges',
  CLEANING: 'Cleaning Charges',
  OTHER: 'Other Charges',
};

@Injectable()
export class CommissionsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async findAll(user: AuthUser, query: CommissionQueryDto) {
    const where: Prisma.CommissionRuleWhereInput = {
      businessId: user.businessId,
      ...(query.transactionType ? { transactionType: query.transactionType } : {}),
      ...(query.productId ? { OR: [{ productId: query.productId }, { productId: null }] } : {}),
      ...(query.chargeType ? { chargeType: query.chargeType } : {}),
    };
    const rules = await this.prisma.commissionRule.findMany({
      where,
      include: { product: { select: { id: true, name: true, productCode: true } } },
      orderBy: [{ transactionType: 'asc' }, { chargeType: 'asc' }, { productId: 'asc' }],
    });
    return { data: rules };
  }

  async create(user: AuthUser, dto: CreateCommissionRuleDto) {
    if (dto.productId) await this.assertProduct(user.businessId, dto.productId);
    const rule = await this.prisma.$transaction(async (tx) => {
      const created = await tx.commissionRule.create({
        data: {
          businessId: user.businessId,
          productId: dto.productId || null,
          transactionType: dto.transactionType,
          chargeType: dto.chargeType,
          calculationType: dto.calculationType,
          value: D(dto.value),
          label: dto.label?.trim() || CHARGE_LABELS[dto.chargeType],
          isActive: dto.isActive ?? true,
        },
        include: { product: { select: { id: true, name: true } } },
      });
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CREATE', entity: 'CommissionRule', entityId: created.id,
          description: `Created ${created.label} rule (${created.transactionType}, ${created.calculationType} ${created.value})`,
          newValues: { transactionType: created.transactionType, chargeType: created.chargeType, calculationType: created.calculationType, value: created.value.toString(), productId: created.productId },
        },
        tx,
      );
      return created;
    });
    return rule;
  }

  async update(user: AuthUser, id: string, dto: UpdateCommissionRuleDto) {
    const existing = await this.prisma.commissionRule.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Commission rule not found');
    if (dto.productId) await this.assertProduct(user.businessId, dto.productId);

    const rule = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.commissionRule.update({
        where: { id },
        data: {
          ...(dto.productId !== undefined ? { productId: dto.productId || null } : {}),
          ...(dto.transactionType !== undefined ? { transactionType: dto.transactionType } : {}),
          ...(dto.chargeType !== undefined ? { chargeType: dto.chargeType } : {}),
          ...(dto.calculationType !== undefined ? { calculationType: dto.calculationType } : {}),
          ...(dto.value !== undefined ? { value: D(dto.value) } : {}),
          ...(dto.label !== undefined ? { label: dto.label.trim() || CHARGE_LABELS[existing.chargeType] } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        include: { product: { select: { id: true, name: true } } },
      });
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'UPDATE', entity: 'CommissionRule', entityId: id,
          description: `Updated ${updated.label} rule (${updated.transactionType})`,
          oldValues: { calculationType: existing.calculationType, value: existing.value.toString(), isActive: existing.isActive, productId: existing.productId },
          newValues: { calculationType: updated.calculationType, value: updated.value.toString(), isActive: updated.isActive, productId: updated.productId },
        },
        tx,
      );
      return updated;
    });
    return rule;
  }

  async remove(user: AuthUser, id: string) {
    const existing = await this.prisma.commissionRule.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Commission rule not found');
    await this.prisma.commissionRule.delete({ where: { id } });
    await this.audit.log({
      businessId: user.businessId, userId: user.id, action: 'DELETE', entity: 'CommissionRule', entityId: id,
      description: `Deleted ${existing.label} rule (${existing.transactionType})`,
    });
    return { message: 'Commission rule deleted' };
  }

  /**
   * Resolve the effective charge rules for a product + transaction type.
   * Product defaults act as fallback; explicit product rules override global rules
   * which override product defaults for the same charge type.
   */
  async resolve(user: AuthUser, dto: ResolveCommissionDto) {
    const product = await this.prisma.product.findFirst({ where: { id: dto.productId, businessId: user.businessId } });
    if (!product) throw new BadRequestException('Invalid product');

    const rules = await this.prisma.commissionRule.findMany({
      where: {
        businessId: user.businessId,
        transactionType: dto.transactionType,
        isActive: true,
        OR: [{ productId: dto.productId }, { productId: null }],
      },
      orderBy: [{ productId: 'asc' }, { createdAt: 'asc' }],
    });

    const resolved = new Map<string, { chargeType: DeductionType; label: string; calculationType: CalculationType; value: number; source: string }>();

    // fallbacks from product defaults
    if (dto.transactionType === 'PURCHASE') {
      if (Number(product.defaultCommissionValue) > 0) {
        resolved.set('COMMISSION', {
          chargeType: 'COMMISSION', label: 'Commission', calculationType: product.defaultCommissionType,
          value: Number(product.defaultCommissionValue), source: 'product-default',
        });
      }
      if (Number(product.defaultMandiFee) > 0) {
        resolved.set('MANDI_FEE', {
          chargeType: 'MANDI_FEE', label: 'Mandi Fee', calculationType: 'PERCENTAGE',
          value: Number(product.defaultMandiFee), source: 'product-default',
        });
      }
      if (Number(product.defaultMarketCharges) > 0) {
        resolved.set('OTHER', {
          chargeType: 'OTHER', label: 'Market Charges', calculationType: 'PERCENTAGE',
          value: Number(product.defaultMarketCharges), source: 'product-default',
        });
      }
      if (Number(product.defaultLabourCharges) > 0) {
        resolved.set('LABOUR', {
          chargeType: 'LABOUR', label: 'Labour Charges', calculationType: 'PER_BAG',
          value: Number(product.defaultLabourCharges), source: 'product-default',
        });
      }
    } else if (Number(product.defaultCommissionValue) > 0) {
      resolved.set('COMMISSION', {
        chargeType: 'COMMISSION', label: 'Commission', calculationType: product.defaultCommissionType,
        value: Number(product.defaultCommissionValue), source: 'product-default',
      });
    }

    // global rules first, product-specific last so specific overrides global
    const sorted = [...(rules as CommissionRule[])].sort((a, b) => (a.productId ? 1 : 0) - (b.productId ? 1 : 0));
    for (const rule of sorted) {
      resolved.set(rule.chargeType, {
        chargeType: rule.chargeType,
        label: rule.label || CHARGE_LABELS[rule.chargeType],
        calculationType: rule.calculationType,
        value: Number(rule.value),
        source: rule.productId ? 'product-rule' : 'global-rule',
      });
    }

    return { productId: product.id, transactionType: dto.transactionType, rules: Array.from(resolved.values()) };
  }

  private async assertProduct(businessId: string, productId: string) {
    const product = await this.prisma.product.findFirst({ where: { id: productId, businessId } });
    if (!product) throw new BadRequestException('Invalid product');
  }
}
