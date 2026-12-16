import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { PaymentDirection, PaymentMode, TransactionStatus } from '@prisma/client';

export class CreatePaymentDto {
  @IsEnum(PaymentDirection)
  direction: PaymentDirection;

  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() customerId?: string;

  @IsNumber() @Min(0.01, { message: 'Amount must be greater than zero' }) @Type(() => Number)
  amount: number;

  @IsEnum(PaymentMode)
  paymentMode: PaymentMode;

  @IsDateString({}, { message: 'Valid payment date is required' })
  paymentDate: string;

  @IsOptional() @IsString() referenceNumber?: string;
  @IsOptional() @IsString() notes?: string;

  /** Optional specific purchase (farmer payment) or sale (customer receipt) to settle first. */
  @IsOptional() @IsString() purchaseId?: string;
  @IsOptional() @IsString() saleId?: string;
}

export class PaymentQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsEnum(PaymentDirection) direction?: PaymentDirection;
  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsEnum(PaymentMode) paymentMode?: PaymentMode;
  @IsOptional() @IsEnum(TransactionStatus) status?: TransactionStatus;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
}

export class OutstandingQueryDto {
  @IsEnum(PaymentDirection) direction: PaymentDirection;
  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() customerId?: string;
}
