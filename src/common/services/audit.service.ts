import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

type DbClient = PrismaService | Prisma.TransactionClient;

export interface AuditInput {
  businessId: string;
  userId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  description: string;
  oldValues?: unknown;
  newValues?: unknown;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(input: AuditInput, db: DbClient = this.prisma): Promise<void> {
    await db.auditLog.create({
      data: {
        businessId: input.businessId,
        userId: input.userId || null,
        action: input.action,
        entity: input.entity,
        entityId: input.entityId || null,
        description: input.description,
        oldValues: input.oldValues === undefined ? undefined : (input.oldValues as Prisma.InputJsonValue),
        newValues: input.newValues === undefined ? undefined : (input.newValues as Prisma.InputJsonValue),
      },
    });
  }
}
