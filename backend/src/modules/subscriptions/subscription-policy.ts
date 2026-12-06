import {
  SubscriptionStatus,
  type SubscriptionStatus as SubscriptionStatusValue,
} from '../../generated/prisma/enums.js';

export interface EffectiveSubscriptionLike {
  status: SubscriptionStatusValue;
  startedAt: Date;
  currentPeriodEnd: Date | null;
}

/**
 * Statuses that can currently grant product access. EXPIRED is history only.
 * CANCELED still grants access until the paid period ends. PAST_DUE grants
 * access during the configured grace window.
 */
export const ACCESS_GRANTING_STATUSES: readonly SubscriptionStatusValue[] = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.PAST_DUE,
  SubscriptionStatus.CANCELED,
];

/**
 * Returns the instant at which access ends for an effective subscription, or
 * null when the subscription does not grant access.
 */
export function effectiveUntil(
  subscription: EffectiveSubscriptionLike,
  now: Date,
  gracePeriodMs: number,
): Date | null {
  if (subscription.status === SubscriptionStatus.EXPIRED) {
    return null;
  }

  const periodEnd = subscription.currentPeriodEnd;

  switch (subscription.status) {
    case SubscriptionStatus.ACTIVE:
    case SubscriptionStatus.TRIALING:
      return periodEnd === null || now <= periodEnd
        ? (periodEnd ?? null)
        : null;
    case SubscriptionStatus.CANCELED:
      return periodEnd !== null && now <= periodEnd ? periodEnd : null;
    case SubscriptionStatus.PAST_DUE: {
      const base = periodEnd ?? subscription.startedAt;
      const graceEnd = new Date(base.getTime() + gracePeriodMs);
      return now <= graceEnd ? graceEnd : null;
    }
    default:
      return null;
  }
}

export function isSubscriptionEffective(
  subscription: EffectiveSubscriptionLike,
  now: Date,
  gracePeriodMs: number,
): boolean {
  return effectiveUntil(subscription, now, gracePeriodMs) !== null;
}

/** True when the session is beyond the paid period plus grace. */
export function isSubscriptionDueForExpiration(
  subscription: EffectiveSubscriptionLike,
  now: Date,
  gracePeriodMs: number,
): boolean {
  if (subscription.status === SubscriptionStatus.EXPIRED) {
    return false;
  }

  if (subscription.currentPeriodEnd === null) {
    return (
      subscription.status === SubscriptionStatus.PAST_DUE &&
      now > new Date(subscription.startedAt.getTime() + gracePeriodMs)
    );
  }

  const grace =
    subscription.status === SubscriptionStatus.PAST_DUE ? gracePeriodMs : 0;
  return now > new Date(subscription.currentPeriodEnd.getTime() + grace);
}
