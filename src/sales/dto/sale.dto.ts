import { Type } from 'class-transformer';
import {
  ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, Min,
  ValidateNested,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { PaymentMode, PaymentStatus, TransactionStatus } from '@prisma/client';

export class SaleItemDto {
  @IsString() @IsNotEmpty({ message: 'Product is required' })
  productId: string;

  @IsOptional() @IsString() grade?: string;

  @IsNumber() @Min(0.001, { message: 'Quantity must be greater than zero' }) @Type(() => Number)
  quantityQuintal: number;

  @IsNumber() @Min(0, { message: 'Rate cannot be negative' }) @Type(() => Number)
  ratePerQuintal: number;
}

export class CreateSaleDto {
  @IsString() @IsNotEmpty({ message: 'Customer is required' })
  customerId: string;

  @IsDateString({}, { message: 'Valid sale date is required' })
  saleDate: string;

  @IsOptional() @IsString() notes?: string;

  @IsArray() @ArrayMinSize(1, { message: 'Add at least one product' })
  @ValidateNested({ each: true }) @Type(() => SaleItemDto)
  items: SaleItemDto[];

  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) commission?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) labourCharges?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) transportationCharges?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) otherExpenses?: number;

  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) amountReceived?: number;
  @IsOptional() @IsEnum(PaymentMode) paymentMode?: PaymentMode;
  @IsOptional() @IsDateString() paymentDate?: string;
  @IsOptional() @IsString() transactionRef?: string;

  /** Only honored for users with inventory.override permission. */
  @IsOptional() @IsBoolean() allowNegativeStock?: boolean;
}

export class UpdateSaleDto extends PartialType(CreateSaleDto) {}

export class SaleQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsEnum(TransactionStatus) status?: TransactionStatus;
  @IsOptional() @IsEnum(PaymentStatus) paymentStatus?: PaymentStatus;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() sortBy?: string = 'saleDate';
  @IsOptional() @IsString() sortOrder?: 'asc' | 'desc' = 'desc';
}
