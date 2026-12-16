import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Min } from 'class-validator';

export class CreateWeighmentDto {
  @IsString() @IsNotEmpty({ message: 'Farmer is required' })
  farmerId: string;

  @IsOptional() @IsString()
  productId?: string;

  @IsOptional() @IsString()
  vehicleNumber?: string;

  @IsNumber() @Min(0.001, { message: 'Gross weight must be greater than zero' }) @Type(() => Number)
  grossWeightKg: number;

  @IsNumber() @Min(0) @Type(() => Number)
  tareWeightKg: number;

  @IsOptional() @IsInt() @Min(0) @Type(() => Number)
  bagCount?: number;

  @IsOptional() @IsDateString()
  weighmentDate?: string;

  @IsOptional() @IsString()
  notes?: string;

  /** Manual adjustment of computed net weight (requires inventory.override permission). */
  @IsOptional() @IsNumber() @Type(() => Number)
  netWeightKg?: number;

  @IsOptional() @IsString()
  overrideReason?: string;
}

export class UpdateWeighmentDto {
  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() productId?: string;
  @IsOptional() @IsString() vehicleNumber?: string;
  @IsOptional() @IsNumber() @Min(0.001) @Type(() => Number) grossWeightKg?: number;
  @IsOptional() @IsNumber() @Min(0) @Type(() => Number) tareWeightKg?: number;
  @IsOptional() @IsInt() @Min(0) @Type(() => Number) bagCount?: number;
  @IsOptional() @IsDateString() weighmentDate?: string;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsNumber() @Type(() => Number) netWeightKg?: number;
  @IsOptional() @IsString() overrideReason?: string;
}

export class WeighmentQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() unlinked?: string;
}
