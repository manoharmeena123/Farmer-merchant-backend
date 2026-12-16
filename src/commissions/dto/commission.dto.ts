import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { CalculationType, DeductionType, TransactionType } from '@prisma/client';

export class CreateCommissionRuleDto {
  @IsOptional() @IsString() productId?: string;
  @IsEnum(TransactionType) transactionType: TransactionType;
  @IsEnum(DeductionType) chargeType: DeductionType;
  @IsEnum(CalculationType) calculationType: CalculationType;
  @IsNumber() @Min(0) @Type(() => Number) value: number;
  @IsOptional() @IsString() label?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateCommissionRuleDto {
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsEnum(TransactionType) transactionType?: TransactionType;
  @IsOptional() @IsEnum(DeductionType) chargeType?: DeductionType;
  @IsOptional() @IsEnum(CalculationType) calculationType?: CalculationType;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) value?: number;
  @IsOptional() @IsString() label?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CommissionQueryDto {
  @IsOptional() @IsEnum(TransactionType) transactionType?: TransactionType;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() chargeType?: DeductionType;
}

export class ResolveCommissionDto {
  @IsString() @IsNotEmpty() productId: string;
  @IsEnum(TransactionType) transactionType: TransactionType;
}
