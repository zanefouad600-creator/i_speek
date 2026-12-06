import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EntitlementType,
  PlanEntitlementValueType,
  QuotaPeriod,
  type EntitlementType as EntitlementTypeValue,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  CreatePlanDto,
  PlanEntitlementValueDto,
  UpdatePlanDto,
  UpsertEntitlementDto,
} from './dto/plan.dto.js';

interface NormalizedEntitlementValue {
  valueType: PlanEntitlementValueType;
  booleanValue: boolean | null;
  numericValue: number | null;
}

@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async listPlans() {
    return this.prisma.plan.findMany({
      orderBy: [{ isDefault: 'desc' }, { code: 'asc' }],
      include: {
        entitlements: {
          include: { entitlement: true },
          orderBy: { entitlement: { key: 'asc' } },
        },
      },
    });
  }

  async getPlanById(id: string) {
    const plan = await this.prisma.plan.findUnique({
      where: { id },
      include: {
        entitlements: {
          include: { entitlement: true },
          orderBy: { entitlement: { key: 'asc' } },
        },
      },
    });

    if (!plan) {
      throw new NotFoundException('Plan not found.');
    }

    return plan;
  }

  async getPlanByCode(code: string) {
    return this.prisma.plan.findUnique({ where: { code } });
  }

  async getPlanByCodeOrThrow(code: string) {
    const plan = await this.getPlanByCode(code);
    if (!plan) {
      throw new NotFoundException('Plan not found.');
    }
    return plan;
  }

  async getDefaultPlan() {
    return this.prisma.plan.findFirst({
      where: { isDefault: true, isActive: true },
    });
  }

  async getDefaultPlanOrThrow() {
    const plan = await this.getDefaultPlan();
    if (!plan) {
      throw new Error('No active default plan is configured.');
    }
    return plan;
  }

  async createPlan(dto: CreatePlanDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault === true) {
          await tx.plan.updateMany({
            where: { isDefault: true },
            data: { isDefault: false },
          });
        }

        const plan = await tx.plan.create({
          data: {
            code: dto.code,
            name: dto.name,
            isDefault: dto.isDefault ?? false,
            isActive: dto.isActive ?? true,
          },
        });

        await this.audit.record(
          {
            actorId,
            action: AUDIT_ACTIONS.PLAN_CREATED,
            targetType: 'plan',
            targetId: plan.id,
            after: plan,
          },
          tx,
        );

        return plan;
      });
    } catch (error) {
      this.rethrowUniqueViolation(
        error,
        'A plan with this code already exists.',
      );
      throw error;
    }
  }

  async updatePlan(id: string, dto: UpdatePlanDto, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.plan.findUnique({ where: { id } });
      if (!before) {
        throw new NotFoundException('Plan not found.');
      }

      const isDefault = dto.isDefault ?? before.isDefault;
      const isActive = dto.isActive ?? before.isActive;

      if (before.isDefault && dto.isActive === false) {
        throw new BadRequestException(
          'The default plan cannot be deactivated.',
        );
      }

      if (before.isDefault && dto.isDefault === false) {
        const otherDefault = await tx.plan.count({
          where: { isDefault: true, id: { not: id } },
        });
        if (otherDefault === 0) {
          throw new BadRequestException(
            'Another default plan must exist before this plan stops being the default.',
          );
        }
      }

      if (dto.isDefault === true) {
        await tx.plan.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }

      const plan = await tx.plan.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          isDefault,
          isActive,
        },
      });

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.PLAN_UPDATED,
          targetType: 'plan',
          targetId: id,
          before,
          after: plan,
        },
        tx,
      );

      return plan;
    });
  }

  async upsertEntitlement(dto: UpsertEntitlementDto, actorId: string) {
    if (dto.type !== EntitlementType.QUOTA && dto.period !== QuotaPeriod.NONE) {
      throw new BadRequestException(
        'Only QUOTA entitlements may use a non-NONE period.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const before = await tx.entitlement.findUnique({
        where: { key: dto.key },
      });

      if (
        before &&
        (before.type !== dto.type || before.period !== dto.period)
      ) {
        const assignments = await tx.planEntitlement.count({
          where: { entitlementId: before.id },
        });
        if (assignments > 0) {
          throw new ConflictException(
            'Remove plan assignments before changing an entitlement type or period.',
          );
        }
      }

      const entitlement = await tx.entitlement.upsert({
        where: { key: dto.key },
        create: {
          key: dto.key,
          type: dto.type,
          period: dto.period,
          description: dto.description ?? null,
        },
        update: {
          type: dto.type,
          period: dto.period,
          ...(dto.description !== undefined
            ? { description: dto.description }
            : {}),
        },
      });

      await this.audit.record(
        {
          actorId,
          action: before
            ? AUDIT_ACTIONS.ENTITLEMENT_UPDATED
            : AUDIT_ACTIONS.ENTITLEMENT_CREATED,
          targetType: 'entitlement',
          targetId: entitlement.id,
          before: before ?? undefined,
          after: entitlement,
        },
        tx,
      );

      return entitlement;
    });
  }

  async listEntitlements() {
    return this.prisma.entitlement.findMany({
      orderBy: { key: 'asc' },
      include: { plans: { include: { plan: true } } },
    });
  }

  async replacePlanEntitlements(
    planId: string,
    entries: PlanEntitlementValueDto[],
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const plan = await tx.plan.findUnique({ where: { id: planId } });
      if (!plan) {
        throw new NotFoundException('Plan not found.');
      }

      const keys = entries.map((entry) => entry.entitlementKey);
      if (new Set(keys).size !== keys.length) {
        throw new BadRequestException(
          'Each entitlement may appear only once per plan.',
        );
      }

      const entitlements = await tx.entitlement.findMany({
        where: { key: { in: keys } },
      });
      const byKey = new Map(entitlements.map((item) => [item.key, item]));

      const rows = entries.map((entry) => {
        const entitlement = byKey.get(entry.entitlementKey);
        if (!entitlement) {
          throw new BadRequestException(
            `Unknown entitlement: ${entry.entitlementKey}`,
          );
        }

        return {
          planId,
          entitlementId: entitlement.id,
          ...this.normalizeValue(entitlement.type, entry),
        };
      });

      const before = await tx.planEntitlement.findMany({
        where: { planId },
        include: { entitlement: true },
      });

      await tx.planEntitlement.deleteMany({ where: { planId } });
      if (rows.length > 0) {
        await tx.planEntitlement.createMany({ data: rows });
      }

      const after = rows.map((row) => ({
        entitlementKey:
          entitlements.find((item) => item.id === row.entitlementId)?.key ??
          row.entitlementId,
        valueType: row.valueType,
        booleanValue: row.booleanValue,
        numericValue: row.numericValue,
      }));

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.PLAN_ENTITLEMENTS_REPLACED,
          targetType: 'plan',
          targetId: planId,
          before: before.map((item) => ({
            entitlementKey: item.entitlement.key,
            valueType: item.valueType,
            booleanValue: item.booleanValue,
            numericValue: item.numericValue,
          })),
          after,
        },
        tx,
      );

      return tx.plan.findUniqueOrThrow({
        where: { id: planId },
        include: {
          entitlements: {
            include: { entitlement: true },
            orderBy: { entitlement: { key: 'asc' } },
          },
        },
      });
    });
  }

  /**
   * Validates that a stored value is compatible with its entitlement type.
   * Exposed so tests and future import tooling can reuse the same rule.
   */
  normalizeValue(
    type: EntitlementTypeValue,
    value: Pick<
      PlanEntitlementValueDto,
      'valueType' | 'booleanValue' | 'numericValue'
    >,
  ): NormalizedEntitlementValue {
    if (type === EntitlementType.FEATURE) {
      if (
        value.valueType !== PlanEntitlementValueType.BOOLEAN ||
        typeof value.booleanValue !== 'boolean' ||
        value.numericValue != null
      ) {
        throw new BadRequestException(
          'FEATURE entitlements require a BOOLEAN value.',
        );
      }

      return {
        valueType: PlanEntitlementValueType.BOOLEAN,
        booleanValue: value.booleanValue,
        numericValue: null,
      };
    }

    if (value.valueType === PlanEntitlementValueType.UNLIMITED) {
      if (value.booleanValue != null || value.numericValue != null) {
        throw new BadRequestException(
          'UNLIMITED entitlements must not include a value.',
        );
      }

      return {
        valueType: PlanEntitlementValueType.UNLIMITED,
        booleanValue: null,
        numericValue: null,
      };
    }

    if (
      value.valueType !== PlanEntitlementValueType.NUMBER ||
      !Number.isInteger(value.numericValue) ||
      (value.numericValue ?? -1) < 0 ||
      value.booleanValue != null
    ) {
      throw new BadRequestException(
        `${type} entitlements require a non-negative integer or UNLIMITED.`,
      );
    }

    return {
      valueType: PlanEntitlementValueType.NUMBER,
      booleanValue: null,
      numericValue: value.numericValue ?? null,
    };
  }

  private rethrowUniqueViolation(error: unknown, message: string): void {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      throw new ConflictException(message);
    }
  }
}
