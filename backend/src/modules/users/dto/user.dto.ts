import { Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AccountStatus } from '../../../generated/prisma/enums.js';

const ROLE_NAME = /^[A-Z][A-Z0-9_]*$/;

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;
}

export class CreateUserDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsString()
  @Matches(ROLE_NAME, {
    message: 'roleName must be uppercase letters, digits, or underscores',
  })
  roleName?: string;

  /** Argon2 hash of the initial password. Optional so admin flows can set it later. */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  passwordHash?: string;
}

export class ChangeUserRoleDto {
  @IsString()
  @Matches(ROLE_NAME, {
    message: 'roleName must be uppercase letters, digits, or underscores',
  })
  roleName!: string;
}

export class ChangeUserStatusDto {
  @IsEnum(AccountStatus)
  status!: AccountStatus;
}

export class ListUsersQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @IsOptional()
  @IsEnum(AccountStatus)
  status?: AccountStatus;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  role?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
}
