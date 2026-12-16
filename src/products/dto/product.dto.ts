import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { CalculationType, Status, WeightUnit } from '@prisma/client';

export class CreateCategoryDto {
  @IsString() @IsNotEmpty({ message: 'Category name is required' }) @MaxLength(80)
  name: string;
  @IsOptional() @IsString() description?: string;
}

export class UpdateCategoryDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @IsString() description?: string;
}

export class CreateProductDto {
  @IsString() @IsNotEmpty({ message: 'Product name is required' }) @MaxLength(120)
  name: string;

  @IsOptional() @IsString() localName?: string;
  @IsOptional() @IsString() productCode?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() imageUrl?: string;

  @IsOptional() @IsEnum(WeightUnit) unit?: WeightUnit;
  @IsOptional() @IsEnum(CalculationType) defaultCommissionType?: CalculationType;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultCommissionValue?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultMandiFee?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultMarketCharges?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultLabourCharges?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) minSellingRate?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) lowStockThreshold?: number;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsEnum(Status) status?: Status;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120) name?: string;
  @IsOptional() @IsString() localName?: string;
  @IsOptional() @IsString() productCode?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() imageUrl?: string;
  @IsOptional() @IsEnum(WeightUnit) unit?: WeightUnit;
  @IsOptional() @IsEnum(CalculationType) defaultCommissionType?: CalculationType;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultCommissionValue?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultMandiFee?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultMarketCharges?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) defaultLabourCharges?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) minSellingRate?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) lowStockThreshold?: number;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsEnum(Status) status?: Status;
}

export class ProductQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsEnum(Status) status?: Status;
  @IsOptional() @IsString() sortBy?: string = 'createdAt';
  @IsOptional() @IsString() sortOrder?: 'asc' | 'desc' = 'desc';
}

export class AdjustStockDto {
  @IsString() @IsNotEmpty() productId: string;
  @IsNumber() @Type(() => Number) quantityQuintal: number;
  @IsString() @IsNotEmpty({ message: 'Reason is required for stock adjustment' }) reason: string;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) ratePerQuintal?: number;
  @IsOptional() @IsBoolean() allowNegativeStock?: boolean;
}
