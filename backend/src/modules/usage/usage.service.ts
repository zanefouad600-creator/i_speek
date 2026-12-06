import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { EntitlementType } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  PlanUpgradeRequiredException,
  QuotaExceededException,
} from '../../common/errors/authorization-exceptions.js';
import type { QuotaEntitlementKey } from '../../common/authorization/entitlement-keys.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';
import { getQuotaPeriodStart } from './quota-period.js';

export interface QuotaStatus {
  entitlementId: string;
  key: string;
  period: string;
  periodStart: Date;
  used: number;
  limit: number | null;
  remaining: number | null;
  unlimited: boolean;
}

export interface QuotaReservation {
  entitlementId: string;
  periodStart: Date;
  amount: number;
  used: number;
  limit: number | null;
  remaining: number | null;
  unlimited: boolean;
}

@Injectable()
export class UsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  async getQuotaStatus(
    userId: string,
    key: QuotaEntitlementKey,
    now = new Date(),
  ): Promise<QuotaStatus> {
    const access = await this.subscriptions.resolveEffectiveAccess(userId, now);
    const entitlement = this.subscriptions.getEntitlement(access, key);

    if (!entitlement || entitlement.type !== EntitlementType.QUOTA) {
      throw new PlanUpgradeRequiredException();
    }

    const periodStart = getQuotaPeriodStart(entitlement.period, now);
    const counter = await this.prisma.usageCounter.findUnique({
      where: {
        userId_entitlementId_periodStart: {
          userId,
          entitlementId: entitlement.entitlementId,
          periodStart,
        },
      },
    });

    const used = counter?.used ?? 0;
    const unlimited = entitlement.unlimited;
    const limit = unlimited ? null : (entitlement.numericValue ?? 0);

    return {
      entitlementId: entitlement.entitlementId,
      key,
      period: entitlement.period,
      periodStart,
      used,
      limit,
      remaining: limit === null ? null : Math.max(limit - used, 0),
      unlimited,
    };
  }

  /**
   * Atomically reserves allowance. The conditional UPDATE is the authority:
   * concurrent requests cannot push `used` above the configured limit.
   */
  async reserve(
    userId: string,
    key: QuotaEntitlementKey,
    amount: number,
    now = new Date(),
  ): Promise<QuotaReservation> {
    if (!Number.isInteger(amount) || amount < 1) {
      throw new BadRequestException('Quota amount must be a positive integer.');
    }

    const status = await this.getQuotaStatus(userId, key, now);

    if (status.limit !== null && amount > status.limit) {
      throw new QuotaExceededException({
        limit: status.limit,
        used: status.used,
        remaining: status.remaining ?? 0,
        period: status.period,
      });
    }

    const id = randomUUID();
    const rows =
      status.limit === null
        ? await this.prisma.$queryRaw<Array<{ used: number }>>`
            INSERT INTO "UsageCounter"
              ("id", "userId", "entitlementId", "periodStart", "used", "createdAt", "updatedAt")
            VALUES
              (${id}::uuid, ${userId}::uuid, ${status.entitlementId}::uuid, ${status.periodStart}::date, ${amount}, now(), now())
            ON CONFLICT ("userId", "entitlementId", "periodStart")
            DO UPDATE SET
              "used" = "UsageCounter"."used" + EXCLUDED."used",
              "updatedAt" = now()
            RETURNING "used"
          `
        : await this.prisma.$queryRaw<Array<{ used: number }>>`
            INSERT INTO "UsageCounter"
              ("id", "userId", "entitlementId", "periodStart", "used", "createdAt", "updatedAt")
            VALUES
              (${id}::uuid, ${userId}::uuid, ${status.entitlementId}::uuid, ${status.periodStart}::date, ${amount}, now(), now())
            ON CONFLICT ("userId", "entitlementId", "periodStart")
            DO UPDATE SET
              "used" = "UsageCounter"."used" + EXCLUDED."used",
              "updatedAt" = now()
            WHERE "UsageCounter"."used" + EXCLUDED."used" <= ${status.limit}
            RETURNING "used"
          `;

    if (rows.length === 0) {
      throw new QuotaExceededException({
        limit: status.limit ?? 0,
        used: status.used,
        remaining: 0,
        period: status.period,
      });
    }

    const used = rows[0].used;
    return {
      entitlementId: status.entitlementId,
      periodStart: status.periodStart,
      amount,
      used,
      limit: status.limit,
      remaining:
        status.limit === null ? null : Math.max(status.limit - used, 0),
      unlimited: status.limit === null,
    };
  }

  /**
   * Releases a reservation when the business operation fails. It targets the
   * exact counter row captured by reserve() so a period rollover cannot cause
   * a subtraction from the wrong period.
   */
  async release(userId: string, reservation: QuotaReservation): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "UsageCounter"
      SET "used" = GREATEST("used" - ${reservation.amount}, 0),
          "updatedAt" = now()
      WHERE "userId" = ${userId}::uuid
        AND "entitlementId" = ${reservation.entitlementId}::uuid
        AND "periodStart" = ${reservation.periodStart}::date
    `;
  }
}
