import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  SubscriptionSource,
  SubscriptionStatus,
  type EntitlementType,
  type PlanEntitlementValueType,
  type QuotaPeriod,
  type SubscriptionStatus as SubscriptionStatusValue,
} from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditService } from '../audit/audit.service.js';
import { PlansService } from '../plans/plans.service.js';
import type {
  GrantSubscriptionDto,
  RenewSubscriptionDto,
  UpgradeSubscriptionDto,
} from './dto/subscription.dto.js';
import {
  ACCESS_GRANTING_STATUSES,
  effectiveUntil,
  isSubscriptionDueForExpiration,
  isSubscriptionEffective,
} from './subscription-policy.js';

interface PlanEntitlementRow {
  entitlementId: string;
  valueType: PlanEntitlementValueType;
  booleanValue: boolean | null;
  numericValue: number | null;
  entitlement: {
    id: string;
    key: string;
    type: EntitlementType;
    period: QuotaPeriod;
  };
}

interface PlanRow {
  id: string;
  code: string;
  name: string;
  entitlements: PlanEntitlementRow[];
}

export interface EffectiveEntitlement {
  entitlementId: string;
  key: string;
  type: EntitlementType;
  period: QuotaPeriod;
  valueType: PlanEntitlementValueType;
  booleanValue: boolean | null;
  numericValue: number | null;
  unlimited: boolean;
}

export interface EffectiveAccess {
  subscriptionId: string | null;
  planId: string;
  planCode: string;
  planName: string;
  status: SubscriptionStatusValue | 'DEFAULT';
  effectiveUntil: Date | null;
  entitlements: EffectiveEntitlement[];
}

@Injectable()
export class SubscriptionsService {
  private readonly gracePeriodMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly plans: PlansService,
    private readonly audit: AuditService,
  ) {
    const graceDays = this.config.get<number>(
      'SUBSCRIPTION_GRACE_PERIOD_DAYS',
      3,
    );
    this.gracePeriodMs = graceDays * 24 * 60 * 60 * 1000;
  }

  getGracePeriodMs(): number {
    return this.gracePeriodMs;
  }

  async listForUser(userId: string) {
    return this.prisma.subscription.findMany({
      where: { userId },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        plan: {
          include: {
            entitlements: { include: { entitlement: true } },
          },
        },
      },
    });
  }

  async getEffectiveSubscription(userId: string, now = new Date()) {
    const subscriptions = await this.prisma.subscription.findMany({
      where: {
        userId,
        status: { in: [...ACCESS_GRANTING_STATUSES] },
      },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      include: { plan: true },
    });

    for (const subscription of subscriptions) {
      const until = effectiveUntil(subscription, now, this.gracePeriodMs);
      if (until) {
        return { subscription, effectiveUntil: until };
      }
    }

    return null;
  }

  /**
   * Resolves the user's paid access. If no subscription currently grants
   * access, the active default plan is used, matching the "expiration restores
   * BASIC" rule without destroying history.
   */
  async resolveEffectiveAccess(
    userId: string,
    now = new Date(),
  ): Promise<EffectiveAccess> {
    const subscriptions = await this.prisma.subscription.findMany({
      where: {
        userId,
        status: { in: [...ACCESS_GRANTING_STATUSES] },
      },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        plan: {
          include: {
            entitlements: { include: { entitlement: true } },
          },
        },
      },
    });

    for (const subscription of subscriptions) {
      const until = effectiveUntil(subscription, now, this.gracePeriodMs);
      if (until) {
        return this.buildAccess(
          subscription.plan,
          subscription.id,
          subscription.status,
          until,
        );
      }
    }

    const defaultPlan = await this.prisma.plan.findFirst({
      where: { isDefault: true, isActive: true },
      include: {
        entitlements: { include: { entitlement: true } },
      },
    });

    if (!defaultPlan) {
      throw new Error('No active default plan is configured.');
    }

    return this.buildAccess(defaultPlan, null, 'DEFAULT', null);
  }

  getEntitlement(
    access: EffectiveAccess,
    key: string,
  ): EffectiveEntitlement | undefined {
    return access.entitlements.find((item) => item.key === key);
  }

  /**
   * Creates the default subscription inside a caller-provided transaction.
   * Used by user creation and by the expiration job when it falls back to the
   * default plan.
   */
  async createDefaultSubscription(
    tx: Prisma.TransactionClient,
    userId: string,
    actorId: string | null,
  ) {
    const existing = await tx.subscription.findFirst({
      where: { userId, status: { in: [...ACCESS_GRANTING_STATUSES] } },
    });
    if (existing) {
      return existing;
    }

    const plan = await tx.plan.findFirst({
      where: { isDefault: true, isActive: true },
    });
    if (!plan) {
      throw new Error('No active default plan is configured.');
    }

    const subscription = await tx.subscription.create({
      data: {
        userId,
        planId: plan.id,
        status: SubscriptionStatus.ACTIVE,
        source: SubscriptionSource.PROMO,
        externalRef: 'default-plan',
      },
    });

    await this.audit.record(
      {
        actorId,
        action: AUDIT_ACTIONS.SUBSCRIPTION_CREATED,
        targetType: 'subscription',
        targetId: subscription.id,
        after: subscription,
      },
      tx,
    );

    return subscription;
  }

  async grantSubscription(
    actorId: string,
    userId: string,
    dto: GrantSubscriptionDto,
  ) {
    const plan = await this.plans.getPlanByCodeOrThrow(dto.planCode);
    if (!plan.isActive) {
      throw new BadRequestException('The target plan is not active.');
    }

    const now = new Date();
    if (dto.expiresAt && dto.expiresAt <= now) {
      throw new BadRequestException(
        'expiresAt must be in the future when provided.',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const before = await this.findEffectiveInTransaction(tx, userId, now);
        await this.expireAccessSubscriptions(tx, userId);

        const subscription = await tx.subscription.create({
          data: {
            userId,
            planId: plan.id,
            status: SubscriptionStatus.ACTIVE,
            startedAt: now,
            currentPeriodEnd: dto.expiresAt ?? null,
            source: dto.source ?? SubscriptionSource.ADMIN_GRANT,
            externalRef: dto.externalRef ?? null,
          },
        });

        await this.audit.record(
          {
            actorId,
            action: AUDIT_ACTIONS.SUBSCRIPTION_GRANTED,
            targetType: 'subscription',
            targetId: subscription.id,
            before: before ?? undefined,
            after: subscription,
          },
          tx,
        );

        return subscription;
      });
    } catch (error) {
      this.rethrowUniqueViolation(
        error,
        'The user already has an effective subscription; retry the transition.',
      );
      throw error;
    }
  }

  async upgradeSubscription(
    actorId: string,
    userId: string,
    dto: UpgradeSubscriptionDto,
  ) {
    const plan = await this.plans.getPlanByCodeOrThrow(dto.planCode);
    if (!plan.isActive) {
      throw new BadRequestException('The target plan is not active.');
    }

    const now = new Date();
    const currentPeriodEnd = dto.currentPeriodEnd ?? addUtcMonths(now, 1);

    if (currentPeriodEnd <= now) {
      throw new BadRequestException('currentPeriodEnd must be in the future.');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const before = await this.findEffectiveInTransaction(tx, userId, now);
        if (before && before.planId === plan.id) {
          throw new ConflictException('The user is already on this plan.');
        }

        await this.expireAccessSubscriptions(tx, userId);

        const subscription = await tx.subscription.create({
          data: {
            userId,
            planId: plan.id,
            status: SubscriptionStatus.ACTIVE,
            startedAt: now,
            currentPeriodEnd,
            source: dto.source ?? SubscriptionSource.ADMIN_GRANT,
            externalRef: 'admin-upgrade',
          },
        });

        await this.audit.record(
          {
            actorId,
            action: AUDIT_ACTIONS.SUBSCRIPTION_UPGRADED,
            targetType: 'subscription',
            targetId: subscription.id,
            before: before ?? undefined,
            after: subscription,
          },
          tx,
        );

        return subscription;
      });
    } catch (error) {
      this.rethrowUniqueViolation(
        error,
        'The user already has an effective subscription; retry the transition.',
      );
      throw error;
    }
  }

  async cancelSubscription(
    actorId: string | null,
    subscriptionId: string,
    ownerUserId?: string,
  ) {
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const before = await tx.subscription.findUnique({
        where: { id: subscriptionId },
      });
      if (!before || (ownerUserId && before.userId !== ownerUserId)) {
        throw new NotFoundException('Subscription not found.');
      }
      if (before.status === SubscriptionStatus.EXPIRED) {
        throw new ConflictException(
          'An expired subscription cannot be canceled.',
        );
      }
      if (before.status === SubscriptionStatus.CANCELED) {
        return before;
      }

      const updated = await tx.subscription.update({
        where: { id: subscriptionId },
        data: {
          status: SubscriptionStatus.CANCELED,
          canceledAt: now,
          currentPeriodEnd: before.currentPeriodEnd ?? now,
        },
      });

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.SUBSCRIPTION_CANCELED,
          targetType: 'subscription',
          targetId: subscriptionId,
          before,
          after: updated,
        },
        tx,
      );

      return updated;
    });
  }

  async cancelCurrentForUser(actorId: string, userId: string) {
    const current = await this.getEffectiveSubscription(userId);
    if (!current) {
      throw new NotFoundException('No effective subscription found.');
    }
    return this.cancelSubscription(actorId, current.subscription.id, userId);
  }

  async renewSubscription(
    actorId: string,
    subscriptionId: string,
    dto: RenewSubscriptionDto,
  ) {
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const before = await tx.subscription.findUnique({
        where: { id: subscriptionId },
      });
      if (!before) {
        throw new NotFoundException('Subscription not found.');
      }

      const base =
        before.currentPeriodEnd && before.currentPeriodEnd > now
          ? before.currentPeriodEnd
          : now;
      const currentPeriodEnd = addUtcDays(base, dto.days);

      const updated = await tx.subscription.update({
        where: { id: subscriptionId },
        data: {
          status: SubscriptionStatus.ACTIVE,
          currentPeriodEnd,
          canceledAt: null,
        },
      });

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.SUBSCRIPTION_RENEWED,
          targetType: 'subscription',
          targetId: subscriptionId,
          before,
          after: updated,
        },
        tx,
      );

      return updated;
    });
  }

  /**
   * Expires due subscriptions and restores the default plan when no access
   * remains. Safe to run repeatedly; each row is transitioned once.
   */
  async expireDueSubscriptions(now = new Date()): Promise<number> {
    const lookahead = new Date(now.getTime() + this.gracePeriodMs);
    const candidates = await this.prisma.subscription.findMany({
      where: {
        status: { in: [...ACCESS_GRANTING_STATUSES] },
        OR: [
          { currentPeriodEnd: { not: null, lte: lookahead } },
          {
            currentPeriodEnd: null,
            status: SubscriptionStatus.PAST_DUE,
            startedAt: {
              lte: new Date(now.getTime() - this.gracePeriodMs),
            },
          },
        ],
      },
      orderBy: [{ startedAt: 'asc' }],
    });

    const due = candidates.filter((subscription) =>
      isSubscriptionDueForExpiration(subscription, now, this.gracePeriodMs),
    );

    const byUser = new Map<string, typeof due>();
    for (const subscription of due) {
      const list = byUser.get(subscription.userId) ?? [];
      list.push(subscription);
      byUser.set(subscription.userId, list);
    }

    let expiredCount = 0;

    for (const [userId, subscriptions] of byUser) {
      await this.prisma.$transaction(async (tx) => {
        for (const subscription of subscriptions) {
          const result = await tx.subscription.updateMany({
            where: {
              id: subscription.id,
              status: { in: [...ACCESS_GRANTING_STATUSES] },
            },
            data: { status: SubscriptionStatus.EXPIRED },
          });

          if (result.count === 0) {
            continue;
          }

          expiredCount += 1;
          await this.audit.record(
            {
              actorId: null,
              action: AUDIT_ACTIONS.SUBSCRIPTION_EXPIRED,
              targetType: 'subscription',
              targetId: subscription.id,
              before: subscription,
              after: { ...subscription, status: SubscriptionStatus.EXPIRED },
            },
            tx,
          );
        }

        const remaining = await this.findEffectiveInTransaction(
          tx,
          userId,
          now,
        );
        if (remaining) {
          return;
        }

        try {
          await this.createDefaultSubscription(tx, userId, null);
        } catch (error) {
          // Two expiration workers may race to restore the default plan. The
          // partial unique index makes one of them a no-op.
          if (!this.isUniqueViolation(error)) {
            throw error;
          }
        }
      });
    }

    return expiredCount;
  }

  private buildAccess(
    plan: PlanRow,
    subscriptionId: string | null,
    status: SubscriptionStatusValue | 'DEFAULT',
    until: Date | null,
  ): EffectiveAccess {
    return {
      subscriptionId,
      planId: plan.id,
      planCode: plan.code,
      planName: plan.name,
      status,
      effectiveUntil: until,
      entitlements: plan.entitlements.map((row) => ({
        entitlementId: row.entitlementId,
        key: row.entitlement.key,
        type: row.entitlement.type,
        period: row.entitlement.period,
        valueType: row.valueType,
        booleanValue: row.booleanValue,
        numericValue: row.numericValue,
        unlimited: row.valueType === 'UNLIMITED',
      })),
    };
  }

  private async findEffectiveInTransaction(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
  ) {
    const subscriptions = await tx.subscription.findMany({
      where: { userId, status: { in: [...ACCESS_GRANTING_STATUSES] } },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
    });

    return (
      subscriptions.find((subscription) =>
        isSubscriptionEffective(subscription, now, this.gracePeriodMs),
      ) ?? null
    );
  }

  private async expireAccessSubscriptions(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    await tx.subscription.updateMany({
      where: {
        userId,
        status: { in: [...ACCESS_GRANTING_STATUSES] },
      },
      data: { status: SubscriptionStatus.EXPIRED },
    });
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    );
  }

  private rethrowUniqueViolation(error: unknown, message: string): void {
    if (this.isUniqueViolation(error)) {
      throw new ConflictException(message);
    }
  }
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

function addUtcMonths(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}
