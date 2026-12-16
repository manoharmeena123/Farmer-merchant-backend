import { Type } from 'class-transformer';
import { IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { Status } from '@prisma/client';

export class CreateCustomerDto {
  @IsString() @IsNotEmpty({ message: 'Business name is required' }) @MaxLength(150)
  businessName: string;

  @IsOptional() @IsString() @MaxLength(120) contactPerson?: string;

  @IsString() @Matches(/^[0-9+\-\s]{10,15}$/, { message: 'Enter a valid mobile number' })
  mobile: string;

  @IsOptional() @IsString() altMobile?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() villageCity?: string;
  @IsOptional() @IsString() district?: string;

  @IsOptional() @Matches(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, { message: 'Enter a valid 15-character GST number' })
  gstNumber?: string;

  @IsOptional() @Matches(/^[A-Z]{5}\d{4}[A-Z]$/, { message: 'Enter a valid 10-character PAN' })
  panNumber?: string;

  @IsOptional() @IsNumber() @Type(() => Number) openingBalance?: number;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsEnum(Status) status?: Status;
}

export class UpdateCustomerDto extends PartialType(CreateCustomerDto) {}

export class CustomerQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsEnum(Status) status?: Status;
  @IsOptional() @IsString() sortBy?: string = 'createdAt';
  @IsOptional() @IsString() sortOrder?: 'asc' | 'desc' = 'desc';
}
