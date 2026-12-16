import { Type } from 'class-transformer';
import {
  ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Min,
  ValidateNested,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { CalculationType, DeductionType, PaymentMode, PaymentStatus, TransactionStatus } from '@prisma/client';

export class PurchaseItemDto {
  @IsString() @IsNotEmpty({ message: 'Product is required' })
  productId: string;

  @IsOptional() @IsString() variety?: string;
  @IsOptional() @IsString() grade?: string;

  @IsNumber() @Min(0.001, { message: 'Quantity must be greater than zero' }) @Type(() => Number)
  quantityQuintal: number;

  @IsNumber() @Min(0, { message: 'Rate cannot be negative' }) @Type(() => Number)
  ratePerQuintal: number;

  @IsOptional() @IsInt() @Min(0) @Type(() => Number)
  bagCount?: number;

  @IsOptional() @IsNumber() @Min(0) @Type(() => Number)
  netWeightKg?: number;
}

export class PurchaseDeductionDto {
  @IsEnum(DeductionType)
  type: DeductionType;

  @IsOptional() @IsString()
  label?: string;

  @IsOptional() @IsEnum(CalculationType)
  calculationType?: CalculationType;

  @IsOptional() @IsNumber() @Min(0) @Type(() => Number)
  value?: number;

  @IsOptional() @IsNumber() @Min(0) @Type(() => Number)
  amount?: number;
}

export class CreatePurchaseDto {
  @IsString() @IsNotEmpty({ message: 'Farmer is required' })
  farmerId: string;

  @IsDateString({}, { message: 'Valid transaction date is required' })
  transactionDate: string;

  @IsOptional() @IsString() transactionTime?: string;
  @IsOptional() @IsString() vehicleNumber?: string;
  @IsOptional() @IsString() gatePassNumber?: string;
  @IsOptional() @IsString() lotNumber?: string;
  @IsOptional() @IsString() notes?: string;

  @IsArray() @ArrayMinSize(1, { message: 'Add at least one product' })
  @ValidateNested({ each: true }) @Type(() => PurchaseItemDto)
  items: PurchaseItemDto[];

  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PurchaseDeductionDto)
  deductions?: PurchaseDeductionDto[];

  @IsOptional() @IsArray() @IsString({ each: true })
  weighmentIds?: string[];

  /** Save as draft without touching stock or ledgers. */
  @IsOptional() @IsBoolean()
  saveAsDraft?: boolean;

  /** Optional payment recorded together with a confirmed purchase. */
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number)
  amountPaid?: number;

  @IsOptional() @IsEnum(PaymentMode)
  paymentMode?: PaymentMode;

  @IsOptional() @IsDateString()
  paymentDate?: string;

  @IsOptional() @IsString()
  transactionRef?: string;
}

export class UpdatePurchaseDto extends PartialType(CreatePurchaseDto) {}

export class CancelTransactionDto {
  @IsString() @IsNotEmpty({ message: 'Cancellation reason is required' })
  reason: string;
}

export class PurchaseQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsEnum(TransactionStatus) status?: TransactionStatus;
  @IsOptional() @IsEnum(PaymentStatus) paymentStatus?: PaymentStatus;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() sortBy?: string = 'transactionDate';
  @IsOptional() @IsString() sortOrder?: 'asc' | 'desc' = 'desc';
}
