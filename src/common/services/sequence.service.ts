import { Injectable, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class SequenceService {
  constructor(private readonly prisma: PrismaService) {}

  /** Atomically increment and return the next number for a business document key. */
  async next(businessId: string, key: string, db: DbClient = this.prisma): Promise<number> {
    const counter = await db.counter.upsert({
      where: { businessId_key: { businessId, key } },
      create: { businessId, key, value: 1 },
      update: { value: { increment: 1 } },
    });
    return counter.value;
  }

  async nextCode(
    businessId: string,
    key: string,
    prefix: string,
    db: DbClient = this.prisma,
    digits = 5,
  ): Promise<string> {
    const n = await this.next(businessId, key, db);
    return `${prefix}-${String(n).padStart(digits, '0')}`;
  }

  async nextFarmerCode(businessId: string, db: DbClient): Promise<string> {
    return this.nextCode(businessId, 'farmer', 'FRM', db, 5);
  }

  async nextCustomerCode(businessId: string, db: DbClient): Promise<string> {
    return this.nextCode(businessId, 'customer', 'CUS', db, 5);
  }

  async nextProductCode(businessId: string, db: DbClient): Promise<string> {
    return this.nextCode(businessId, 'product', 'PRD', db, 4);
  }

  /** Ensure a counter is at least equal to a seeded numeric value. */
  async bumpTo(businessId: string, key: string, value: number, db: DbClient = this.prisma): Promise<void> {
    const existing = await db.counter.findUnique({ where: { businessId_key: { businessId, key } } });
    if (!existing) {
      await db.counter.create({ data: { businessId, key, value } });
    } else if (existing.value < value) {
      await db.counter.update({ where: { id: existing.id }, data: { value } });
    }
  }

  ensurePositive(value: number, field: string): void {
    if (!Number.isFinite(value) || value <= 0) throw new BadRequestException(`${field} must be greater than zero`);
  }
}
