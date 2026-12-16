import { Injectable } from '@nestjs/common';
import { NotificationType, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

type DbClient = PrismaService | Prisma.TransactionClient;

export interface NotifyInput {
  businessId: string;
  userId?: string | null;
  title: string;
  message: string;
  type: NotificationType;
  link?: string | null;
}

@Injectable()
export class NotificationsHelper {
  constructor(private readonly prisma: PrismaService) {}

  async notify(input: NotifyInput, db: DbClient = this.prisma) {
    return db.notification.create({
      data: {
        businessId: input.businessId,
        userId: input.userId || null,
        title: input.title,
        message: input.message,
        type: input.type,
        link: input.link || null,
      },
    });
  }

  async notifyMany(inputs: NotifyInput[], db: DbClient = this.prisma) {
    if (!inputs.length) return;
    await db.notification.createMany({
      data: inputs.map((i) => ({
        businessId: i.businessId,
        userId: i.userId || null,
        title: i.title,
        message: i.message,
        type: i.type,
        link: i.link || null,
      })),
    });
  }
}
