import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { WeightUnit } from '@prisma/client';

export class CreateBusinessDto {
  @IsString() @IsNotEmpty({ message: 'Business name is required' }) @MaxLength(150)
  name: string;

  @IsString() @IsNotEmpty({ message: 'Merchant name is required' }) @MaxLength(150)
  merchantName: string;

  @IsOptional() @IsString() @MaxLength(150) mandiName?: string;
  @IsOptional() @IsString() @MaxLength(500) address?: string;
  @IsOptional() @IsString() @MaxLength(20) mobile?: string;
  @IsOptional() @IsString() @MaxLength(30) gstNumber?: string;
  @IsOptional() @IsString() @MaxLength(20) panNumber?: string;
  @IsOptional() @IsString() @MaxLength(20) financialYear?: string;
  @IsOptional() @IsString() @MaxLength(10) defaultLanguage?: string;

  @IsOptional() @IsNumber() @Min(0) @Max(100) @Type(() => Number) defaultCommissionRate?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) @Type(() => Number) defaultMandiFeeRate?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) lowStockThreshold?: number;

  @IsString() @IsNotEmpty({ message: 'Owner name is required' }) @MaxLength(120)
  ownerName: string;

  @IsEmail({}, { message: 'Valid owner email is required' })
  ownerEmail: string;

  @IsString() @MinLength(6, { message: 'Owner password must be at least 6 characters' })
  ownerPassword: string;

  @IsOptional() @IsString() @MaxLength(20) ownerPhone?: string;
}

export class UpdateBusinessDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(150) name?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(150) merchantName?: string;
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
  @IsOptional() @IsNumber() @Min(0) @Max(100) @Type(() => Number) defaultCommissionRate?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) @Type(() => Number) defaultMandiFeeRate?: number;
  @IsOptional() @IsString() @MaxLength(12) invoicePrefix?: string;
  @IsOptional() @IsString() @MaxLength(12) receiptPrefix?: string;
  @IsOptional() @IsString() @MaxLength(12) purchasePrefix?: string;
  @IsOptional() @IsString() @MaxLength(12) weighmentPrefix?: string;
  @IsOptional() @IsBoolean() enableInventory?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) lowStockThreshold?: number;
}

export class BusinessQueryDto {
  @IsOptional() @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;

  @IsOptional() @IsString() search?: string;
}
