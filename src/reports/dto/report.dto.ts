import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { PaymentMode, PaymentStatus } from '@prisma/client';

export class CreateExpenseDto {
  @IsString() @IsNotEmpty({ message: 'Expense category is required' })
  category: string;

  @IsOptional() @IsString()
  description?: string;

  @IsNumber() @Min(0.01, { message: 'Amount must be greater than zero' }) @Type(() => Number)
  amount: number;

  @IsDateString({}, { message: 'Valid expense date is required' })
  expenseDate: string;

  @IsOptional() @IsEnum(PaymentMode)
  paymentMode?: PaymentMode;

  @IsOptional() @IsString()
  referenceNumber?: string;
}

/** Optional filters accepted by the custom report endpoint. */
export class CustomReportQueryDto {
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() transactionType?: 'PURCHASE' | 'SALE';
  @IsOptional() @IsString() paymentStatus?: PaymentStatus;
  @IsOptional() @IsString() paymentMode?: string;
  @IsOptional() @IsString() includeCancelled?: string;
}
