import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SubscriptionSource } from '../../../generated/prisma/enums.js';

const PLAN_CODE = /^[A-Z][A-Z0-9_]*$/;

export class GrantSubscriptionDto {
  @IsString()
  @Matches(PLAN_CODE, {
    message: 'planCode must be uppercase letters, digits, or underscores',
  })
  @MaxLength(40)
  planCode!: string;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  expiresAt?: Date;

  @IsOptional()
  @IsEnum(SubscriptionSource)
  source?: SubscriptionSource;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  externalRef?: string;
}

export class UpgradeSubscriptionDto {
  @IsString()
  @Matches(PLAN_CODE, {
    message: 'planCode must be uppercase letters, digits, or underscores',
  })
  @MaxLength(40)
  planCode!: string;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  currentPeriodEnd?: Date;

  @IsOptional()
  @IsEnum(SubscriptionSource)
  source?: SubscriptionSource;
}

export class RenewSubscriptionDto {
  @IsInt()
  @Min(1)
  @Max(3650)
  days!: number;
}
