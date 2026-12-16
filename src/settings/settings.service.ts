import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/services/audit.service';
import { AuthUser } from '../common/decorators/auth.decorators';
import { UpdateSettingsDto } from './dto/settings.dto';
import { buildBusinessProfileUpdate } from '../common/utils/business-profile.mapper';

/** Includes only DTO keys the user actually sent, for audit newValues. */
function pickDefined<T extends object>(dto: T, keys: (keyof T)[]): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keys) {
    if (dto[k] !== undefined) out[k] = dto[k];
  }
  return out;
}

/** Layered JSON merge: service defaults, then stored value, then the incoming patch. */
function mergeJson(defaults: object, existing: unknown, patch: object): Prisma.InputJsonValue {
  return { ...defaults, ...((existing as object) || {}), ...patch } as Prisma.InputJsonValue;
}

const DEFAULT_NOTIFICATION_PREFERENCES = {
  paymentPending: true,
  paymentOverdue: true,
  lowStock: true,
  purchase: true,
  sale: true,
  dailyReport: false,
};

const DEFAULT_PRINT_SETTINGS = {
  paperSize: 'A4',
  showLogo: true,
  showGst: true,
  showFooter: true,
  copies: 1,
};

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private serializeBusiness(business: any) {
    return {
      ...business,
      defaultCommissionRate: Number(business.defaultCommissionRate ?? 0),
      defaultMandiFeeRate: Number(business.defaultMandiFeeRate ?? 0),
      lowStockThreshold: Number(business.lowStockThreshold ?? 0),
    };
  }

  private serializeSetting(setting: any) {
    const notif = setting?.notificationPreferences && typeof setting.notificationPreferences === 'object'
      ? setting.notificationPreferences
      : {};
    const print = setting?.printSettings && typeof setting.printSettings === 'object' ? setting.printSettings : {};
    return {
      id: setting?.id || null,
      businessId: setting?.businessId || null,
      notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, ...notif },
      printSettings: { ...DEFAULT_PRINT_SETTINGS, ...print },
      footerNote: setting?.footerNote || '',
      termsAndConditions: setting?.termsAndConditions || '',
      lowStockAlerts: setting?.lowStockAlerts ?? true,
      paymentReminderDays: setting?.paymentReminderDays ?? 7,
      updatedAt: setting?.updatedAt || null,
    };
  }

  async get(user: AuthUser) {
    const [business, setting] = await Promise.all([
      this.prisma.business.findUnique({ where: { id: user.businessId } }),
      this.prisma.businessSetting.findUnique({ where: { businessId: user.businessId } }),
    ]);
    if (!business) throw new BadRequestException('Business not found for your account');
    return {
      business: this.serializeBusiness(business),
      settings: this.serializeSetting(setting),
      options: {
        weightUnits: ['KG', 'QTL', 'TON', 'BAG', 'PIECE'],
        languages: [
          { code: 'en', label: 'English' },
          { code: 'hi', label: 'हिंदी (Hindi)' },
        ],
        currencies: ['INR'],
        paymentModes: ['CASH', 'UPI', 'BANK_TRANSFER', 'NEFT_RTGS', 'CHEQUE', 'OTHER'],
      },
    };
  }

  async update(user: AuthUser, dto: UpdateSettingsDto) {
    const businessId = user.businessId;
    const [existingBusiness, existingSetting] = await Promise.all([
      this.prisma.business.findUnique({ where: { id: businessId } }),
      this.prisma.businessSetting.findUnique({ where: { businessId } }),
    ]);
    if (!existingBusiness) throw new BadRequestException('Business not found for your account');

    const businessData = buildBusinessProfileUpdate(dto);
    const settingData = this.buildSettingData(dto, existingSetting);

    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(businessData).length) {
        await tx.business.update({ where: { id: businessId }, data: businessData });
      }
      if (Object.keys(settingData).length) {
        await tx.businessSetting.upsert({
          where: { businessId },
          update: settingData,
          create: { business: { connect: { id: businessId } }, ...settingData } as Prisma.BusinessSettingCreateInput,
        });
      }
    });

    await this.audit.log({
      businessId,
      userId: user.id,
      action: 'UPDATE',
      entity: 'BusinessSettings',
      entityId: businessId,
      description: 'Updated business profile and settings',
      oldValues: {
        name: existingBusiness.name,
        merchantName: existingBusiness.merchantName,
        financialYear: existingBusiness.financialYear,
        defaultLanguage: existingBusiness.defaultLanguage,
        lowStockThreshold: existingBusiness.lowStockThreshold.toString(),
        paymentReminderDays: existingSetting?.paymentReminderDays ?? 7,
      },
      newValues: pickDefined(dto, [
        'name', 'merchantName', 'financialYear', 'defaultLanguage', 'lowStockThreshold', 'paymentReminderDays',
      ]),
    });

    return this.get(user);
  }

  /** Maps the settings-specific DTO fields to Prisma update data (JSON prefs merged with stored values). */
  private buildSettingData(
    dto: UpdateSettingsDto,
    existingSetting: { notificationPreferences?: unknown; printSettings?: unknown } | null,
  ): Prisma.BusinessSettingUpdateInput {
    const data: Prisma.BusinessSettingUpdateInput = {};
    if (dto.notificationPreferences !== undefined) {
      data.notificationPreferences = mergeJson(DEFAULT_NOTIFICATION_PREFERENCES, existingSetting?.notificationPreferences, dto.notificationPreferences);
    }
    if (dto.printSettings !== undefined) {
      data.printSettings = mergeJson(DEFAULT_PRINT_SETTINGS, existingSetting?.printSettings, dto.printSettings);
    }
    if (dto.footerNote !== undefined) data.footerNote = dto.footerNote.trim() || null;
    if (dto.termsAndConditions !== undefined) data.termsAndConditions = dto.termsAndConditions.trim() || null;
    if (dto.lowStockAlerts !== undefined) data.lowStockAlerts = dto.lowStockAlerts;
    if (dto.paymentReminderDays !== undefined) data.paymentReminderDays = dto.paymentReminderDays;
    return data;
  }
}
