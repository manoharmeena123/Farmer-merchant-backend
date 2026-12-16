import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { WeightUnit } from '@prisma/client';

export class UpdateSettingsDto {
  // Business profile
  @IsOptional() @IsString() @IsNotEmpty({ message: 'Business name cannot be empty' }) @MaxLength(150)
  name?: string;

  @IsOptional() @IsString() @IsNotEmpty({ message: 'Merchant name cannot be empty' }) @MaxLength(150)
  merchantName?: string;

  @IsOptional() @IsString() @MaxLength(150) mandiName?: string;
  @IsOptional() @IsString() @MaxLength(500) logoUrl?: string;
  @IsOptional() @IsString() @MaxLength(500) address?: string;
  @IsOptional() @IsString() @MaxLength(20) mobile?: string;
  @IsOptional() @IsString() @MaxLength(30) gstNumber?: string;
  @IsOptional() @IsString() @MaxLength(20) panNumber?: string;
  @IsOptional() @IsString() @MaxLength(20) financialYear?: string;
  @IsOptional() @IsString() @MaxLength(10) currency?: string;
  @IsOptional() @IsString() @MaxLength(10) defaultLanguage?: string;
  @IsOptional() @IsEnum(WeightUnit) defaultWeightUnit?: WeightUnit;

  @IsOptional() @IsNumber() @Min(0) @Max(100) @Type(() => Number)
  defaultCommissionRate?: number;

  @IsOptional() @IsNumber() @Min(0) @Max(100) @Type(() => Number)
  defaultMandiFeeRate?: number;

  @IsOptional() @IsString() @MaxLength(12) invoicePrefix?: string;
  @IsOptional() @IsString() @MaxLength(12) receiptPrefix?: string;
  @IsOptional() @IsString() @MaxLength(12) purchasePrefix?: string;
  @IsOptional() @IsString() @MaxLength(12) weighmentPrefix?: string;

  @IsOptional() @IsBoolean() @Type(() => Boolean)
  enableInventory?: boolean;

  @IsOptional() @IsNumber() @Min(0) @Type(() => Number)
  lowStockThreshold?: number;

  // Business settings
  @IsOptional() @IsObject() notificationPreferences?: Record<string, any>;
  @IsOptional() @IsObject() printSettings?: Record<string, any>;
  @IsOptional() @IsString() @MaxLength(1000) footerNote?: string;
  @IsOptional() @IsString() @MaxLength(4000) termsAndConditions?: string;

  @IsOptional() @IsBoolean() @Type(() => Boolean)
  lowStockAlerts?: boolean;

  @IsOptional() @IsInt() @Min(0) @Max(365) @Type(() => Number)
  paymentReminderDays?: number;
}
