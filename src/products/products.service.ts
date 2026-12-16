import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Status } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SequenceService } from '../common/services/sequence.service';
import { AuditService } from '../common/services/audit.service';
import { D } from '../common/utils/money';
import {
  CreateCategoryDto, CreateProductDto, ProductQueryDto, UpdateCategoryDto, UpdateProductDto,
} from './dto/product.dto';
import { AuthUser } from '../common/decorators/auth.decorators';

/** Product DTO fields that map onto Prisma update columns 1:1. */
const PLAIN_FIELDS = ['unit', 'defaultCommissionType', 'status'] as const;
/** Optional text columns stored as null when cleared. */
const NULLABLE_TEXT_FIELDS = ['localName', 'imageUrl', 'description'] as const;
/** Decimal columns that always carry a value. */
const DECIMAL_FIELDS = ['defaultCommissionValue', 'defaultMandiFee', 'defaultMarketCharges', 'defaultLabourCharges'] as const;
/** Decimal columns that also accept an explicit null. */
const NULLABLE_DECIMAL_FIELDS = ['minSellingRate', 'lowStockThreshold'] as const;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequence: SequenceService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Categories ----------
  async listCategories(user: AuthUser) {
    const categories = await this.prisma.productCategory.findMany({
      where: { businessId: user.businessId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { products: true } } },
    });
    return { data: categories };
  }

  async createCategory(user: AuthUser, dto: CreateCategoryDto) {
    const category = await this.prisma.productCategory.create({
      data: { businessId: user.businessId, name: dto.name.trim(), description: dto.description || null },
    });
    await this.audit.log({
      businessId: user.businessId, userId: user.id, action: 'CREATE', entity: 'ProductCategory', entityId: category.id,
      description: `Created product category ${category.name}`,
    });
    return category;
  }

  async updateCategory(user: AuthUser, id: string, dto: UpdateCategoryDto) {
    const existing = await this.prisma.productCategory.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Category not found');
    const category = await this.prisma.productCategory.update({
      where: { id },
      data: { name: dto.name?.trim(), description: dto.description },
    });
    await this.audit.log({
      businessId: user.businessId, userId: user.id, action: 'UPDATE', entity: 'ProductCategory', entityId: id,
      description: `Updated product category ${category.name}`,
      oldValues: { name: existing.name, description: existing.description },
      newValues: { name: category.name, description: category.description },
    });
    return category;
  }

  async deleteCategory(user: AuthUser, id: string) {
    const existing = await this.prisma.productCategory.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Category not found');
    const count = await this.prisma.product.count({ where: { categoryId: id } });
    if (count > 0) throw new BadRequestException('Move or delete products in this category first');
    await this.prisma.productCategory.delete({ where: { id } });
    await this.audit.log({
      businessId: user.businessId, userId: user.id, action: 'DELETE', entity: 'ProductCategory', entityId: id,
      description: `Deleted product category ${existing.name}`,
    });
    return { message: 'Category deleted' };
  }

  // ---------- Products ----------
  async findAll(user: AuthUser, query: ProductQueryDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();
    const where: Prisma.ProductWhereInput = {
      businessId: user.businessId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { localName: { contains: search, mode: 'insensitive' } },
              { productCode: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const allowedSort = new Set(['createdAt', 'name', 'productCode', 'minSellingRate', 'status']);
    const sortBy = allowedSort.has(query.sortBy || '') ? query.sortBy : 'createdAt';
    const sortOrder: Prisma.SortOrder = query.sortOrder === 'asc' ? 'asc' : 'desc';

    const [total, products] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        include: {
          category: { select: { id: true, name: true } },
          inventory: { select: { availableStock: true, purchasedQty: true, soldQty: true, stockValue: true, avgCostRate: true } },
        },
        orderBy: [{ [sortBy]: sortOrder }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return { data: products, meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  async findOne(user: AuthUser, id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        category: true,
        inventory: true,
        commissionRules: true,
        _count: { select: { purchaseItems: true, saleItems: true } },
      },
    });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  async create(user: AuthUser, dto: CreateProductDto) {
    if (dto.categoryId) await this.assertCategory(user.businessId, dto.categoryId);
    const created = await this.prisma.$transaction(async (tx) => {
      let code = dto.productCode?.trim().toUpperCase();
      if (!code) {
        code = await this.sequence.nextProductCode(user.businessId, tx);
      } else {
        const exists = await tx.product.findUnique({ where: { businessId_productCode: { businessId: user.businessId, productCode: code } } });
        if (exists) throw new BadRequestException('Product code already exists');
      }
      const product = await tx.product.create({
        data: {
          businessId: user.businessId,
          productCode: code,
          name: dto.name.trim(),
          localName: dto.localName?.trim() || null,
          categoryId: dto.categoryId || null,
          imageUrl: dto.imageUrl || null,
          unit: dto.unit || 'QTL',
          defaultCommissionType: dto.defaultCommissionType || 'PERCENTAGE',
          defaultCommissionValue: D(dto.defaultCommissionValue ?? 0),
          defaultMandiFee: D(dto.defaultMandiFee ?? 0),
          defaultMarketCharges: D(dto.defaultMarketCharges ?? 0),
          defaultLabourCharges: D(dto.defaultLabourCharges ?? 0),
          minSellingRate: dto.minSellingRate !== undefined && dto.minSellingRate !== null ? D(dto.minSellingRate) : null,
          lowStockThreshold: dto.lowStockThreshold !== undefined && dto.lowStockThreshold !== null ? D(dto.lowStockThreshold) : null,
          description: dto.description || null,
          status: dto.status || Status.ACTIVE,
          inventory: { create: { businessId: user.businessId } },
        },
        include: { category: true, inventory: true },
      });
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'CREATE', entity: 'Product', entityId: product.id,
          description: `Created product ${product.name} (${product.productCode})`,
          newValues: { name: product.name, productCode: product.productCode, unit: product.unit },
        },
        tx,
      );
      return product;
    });
    return created;
  }

  async update(user: AuthUser, id: string, dto: UpdateProductDto) {
    const existing = await this.prisma.product.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Product not found');
    if (dto.categoryId) await this.assertCategory(user.businessId, dto.categoryId);

    const data = this.buildProductUpdate(dto, existing.productCode);

    const product = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({ where: { id }, data, include: { category: true, inventory: true } });
      await this.audit.log(
        {
          businessId: user.businessId, userId: user.id, action: 'UPDATE', entity: 'Product', entityId: id,
          description: `Updated product ${updated.name} (${updated.productCode})`,
          oldValues: { name: existing.name, status: existing.status, minSellingRate: existing.minSellingRate },
          newValues: { name: updated.name, status: updated.status, minSellingRate: updated.minSellingRate },
        },
        tx,
      );
      return updated;
    });
    return product;
  }

  async deactivate(user: AuthUser, id: string) {
    const existing = await this.prisma.product.findFirst({ where: { id, businessId: user.businessId } });
    if (!existing) throw new NotFoundException('Product not found');
    await this.prisma.product.update({ where: { id }, data: { status: Status.INACTIVE } });
    await this.audit.log({
      businessId: user.businessId, userId: user.id, action: 'DEACTIVATE', entity: 'Product', entityId: id,
      description: `Deactivated product ${existing.name}`,
    });
    return { message: 'Product marked inactive' };
  }

  /** Maps the editable DTO fields to Prisma update data, normalising decimals and codes. */
  private buildProductUpdate(dto: UpdateProductDto, currentProductCode: string): Prisma.ProductUpdateInput {
    const data: Prisma.ProductUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    for (const f of PLAIN_FIELDS) {
      if (dto[f] !== undefined) (data as any)[f] = dto[f];
    }
    Object.assign(data, this.mapNullableText(dto, NULLABLE_TEXT_FIELDS));
    Object.assign(data, this.mapDecimals(dto, DECIMAL_FIELDS));
    Object.assign(data, this.mapDecimals(dto, NULLABLE_DECIMAL_FIELDS, true));
    if (dto.categoryId !== undefined) {
      data.category = dto.categoryId ? { connect: { id: dto.categoryId } } : { disconnect: true };
    }
    const productCode = dto.productCode?.trim().toUpperCase();
    if (productCode && productCode !== currentProductCode) data.productCode = productCode;
    return data;
  }

  /** Present optional-text fields normalised to value-or-null. */
  private mapNullableText(dto: UpdateProductDto, fields: readonly string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      const v = (dto as any)[f];
      if (v !== undefined) out[f] = v || null;
    }
    return out;
  }

  /** Present decimal fields converted to Prisma Decimals (nulls kept when `allowNull`). */
  private mapDecimals(dto: UpdateProductDto, fields: readonly string[], allowNull = false): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      const v = (dto as any)[f];
      if (v === undefined) continue;
      out[f] = allowNull && v === null ? null : D(v);
    }
    return out;
  }

  private async assertCategory(businessId: string, categoryId: string) {
    const category = await this.prisma.productCategory.findFirst({ where: { id: categoryId, businessId } });
    if (!category) throw new BadRequestException('Invalid product category');
  }
}
