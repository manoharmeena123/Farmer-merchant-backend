import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { RoleName, Status } from '@prisma/client';

export class PermissionOverrideDto {
  @IsString() @IsNotEmpty()
  code: string;

  @IsBoolean()
  granted: boolean;
}

export class CreateUserDto {
  @IsString() @IsNotEmpty({ message: 'Name is required' }) @MaxLength(120)
  name: string;

  @IsEmail({}, { message: 'Valid email is required' })
  email: string;

  @IsString() @MinLength(6, { message: 'Password must be at least 6 characters' })
  password: string;

  @IsOptional() @IsString() @MaxLength(20)
  phone?: string;

  @IsEnum(RoleName, { message: 'Valid role is required' })
  role: RoleName;

  @IsOptional() @IsEnum(Status)
  status?: Status;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PermissionOverrideDto)
  permissionOverrides?: PermissionOverrideDto[];
}

export class UpdateUserDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120)
  name?: string;

  @IsOptional() @IsString() @MaxLength(20)
  phone?: string;

  @IsOptional() @IsEnum(RoleName)
  role?: RoleName;

  @IsOptional() @IsEnum(Status)
  status?: Status;

  @IsOptional() @IsString() @MinLength(6, { message: 'Password must be at least 6 characters' })
  password?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PermissionOverrideDto)
  permissionOverrides?: PermissionOverrideDto[];
}

export class UpdateUserPermissionsDto {
  @IsArray()
  @ArrayUnique((o: PermissionOverrideDto) => o.code)
  @ValidateNested({ each: true })
  @Type(() => PermissionOverrideDto)
  overrides: PermissionOverrideDto[];
}

export class UserQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 10;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsEnum(RoleName) role?: RoleName;
  @IsOptional() @IsEnum(Status) status?: Status;
}

export class AuditLogQueryDto {
  @IsOptional() @Type(() => Number) page?: number = 1;
  @IsOptional() @Type(() => Number) limit?: number = 20;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsString() entity?: string;
  @IsOptional() @IsString() action?: string;
  @IsOptional() @IsString() userId?: string;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
}
