import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  EntitlementType,
  PlanEntitlementValueType,
  QuotaPeriod,
} from '../../../generated/prisma/enums.js';

export class CreatePlanDto {
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]*$/, {
    message: 'code must be uppercase letters, digits, or underscores',
  })
  @MaxLength(40)
  code!: string;

  @IsString()
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdatePlanDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpsertEntitlementDto {
  @IsString()
  @Matches(/^(feature|quota|limit):[a-z0-9_]+$/, {
    message: 'key must follow resource:action naming',
  })
  @MaxLength(120)
  key!: string;

  @IsEnum(EntitlementType)
  type!: EntitlementType;

  @IsEnum(QuotaPeriod)
  period!: QuotaPeriod;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class PlanEntitlementValueDto {
  @IsString()
  @MaxLength(120)
  entitlementKey!: string;

  @IsEnum(PlanEntitlementValueType)
  valueType!: PlanEntitlementValueType;

  @IsOptional()
  @IsBoolean()
  booleanValue?: boolean | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  numericValue?: number | null;
}

export class ReplacePlanEntitlementsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PlanEntitlementValueDto)
  entitlements!: PlanEntitlementValueDto[];
}
