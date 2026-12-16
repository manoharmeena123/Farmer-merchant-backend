import { Type } from 'class-transformer';
import {
  IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, MaxLength, IsDateString,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { Status } from '@prisma/client';

export class CreateFarmerDto {
  @IsString()
  @IsNotEmpty({ message: 'Farmer name is required' })
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  fatherName?: string;

  @IsString()
  @Matches(/^[0-9+\-\s]{10,15}$/, { message: 'Enter a valid mobile number' })
  mobile: string;

  @IsOptional()
  @IsString()
  altMobile?: string;

  @IsString()
  @IsNotEmpty({ message: 'Village is required' })
  village: string;

  @IsOptional() @IsString() postOffice?: string;
  @IsOptional() @IsString() tehsil?: string;
  @IsOptional() @IsString() district?: string;
  @IsOptional() @IsString() state?: string;

  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'PIN code must be 6 digits' })
  pinCode?: string;

  @IsOptional() @IsString() fullAddress?: string;

  @IsOptional()
  @Matches(/^\d{12}$/, { message: 'Aadhaar number must be 12 digits' })
  aadhaarNumber?: string;

  @IsOptional()
  @IsNumber()
  @Type(() => Number)
  openingBalance?: number;

  @IsOptional() @IsString() bankAccountName?: string;
  @IsOptional() @IsString() bankAccountNumber?: string;

  @IsOptional()
  @Matches(/^[A-Za-z]{4}0[A-Za-z0-9]{6}$/, { message: 'Enter a valid IFSC code' })
  ifscCode?: string;

  @IsOptional() @IsString() bankName?: string;
  @IsOptional() @IsString() photoUrl?: string;
  @IsOptional() @IsString() notes?: string;

  @IsOptional() @IsEnum(Status)
  status?: Status;

  @IsOptional() @IsDateString()
  registrationDate?: string;
}

export class UpdateFarmerDto extends PartialType(CreateFarmerDto) {}

export class FarmerQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsEnum(Status) status?: Status;
  @IsOptional() @IsString() sortBy?: string = 'createdAt';
  @IsOptional() @IsString() sortOrder?: 'asc' | 'desc' = 'desc';
}
