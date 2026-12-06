import {
  EntitlementType,
  QuotaPeriod,
  type EntitlementType as EntitlementTypeValue,
  type QuotaPeriod as QuotaPeriodValue,
} from '../../generated/prisma/enums.js';

/**
 * Central entitlement-key registry.
 *
 * Entitlement *definitions* and plan-specific *values* are stored in
 * PostgreSQL. This registry defines the keys the code may reference and the
 * shape each key must have. Product owners can tune values in the database
 * (through the admin API or seed) without a code change.
 */
export interface EntitlementDefinition {
  type: EntitlementTypeValue;
  period: QuotaPeriodValue;
  description: string;
}

export const ENTITLEMENTS = {
  ADVANCED_REPORTS: 'feature:advanced_reports',
  EXPORT: 'feature:export',
  PRIORITY_SUPPORT: 'feature:priority_support',
  MONTHLY_AI_REQUESTS: 'quota:monthly_ai_requests',
  MONTHLY_PROJECTS: 'quota:monthly_projects',
  MAX_FILE_SIZE: 'limit:max_file_size',
  MAX_PROJECTS: 'limit:max_projects',
} as const;

export type EntitlementKey = (typeof ENTITLEMENTS)[keyof typeof ENTITLEMENTS];

export const FEATURE_ENTITLEMENT_KEYS = [
  ENTITLEMENTS.ADVANCED_REPORTS,
  ENTITLEMENTS.EXPORT,
  ENTITLEMENTS.PRIORITY_SUPPORT,
] as const;

export const QUOTA_ENTITLEMENT_KEYS = [
  ENTITLEMENTS.MONTHLY_AI_REQUESTS,
  ENTITLEMENTS.MONTHLY_PROJECTS,
] as const;

export const LIMIT_ENTITLEMENT_KEYS = [
  ENTITLEMENTS.MAX_FILE_SIZE,
  ENTITLEMENTS.MAX_PROJECTS,
] as const;

export type FeatureEntitlementKey = (typeof FEATURE_ENTITLEMENT_KEYS)[number];
export type QuotaEntitlementKey = (typeof QUOTA_ENTITLEMENT_KEYS)[number];
export type LimitEntitlementKey = (typeof LIMIT_ENTITLEMENT_KEYS)[number];

export const ENTITLEMENT_DEFINITIONS: Readonly<
  Record<EntitlementKey, EntitlementDefinition>
> = {
  [ENTITLEMENTS.ADVANCED_REPORTS]: {
    type: EntitlementType.FEATURE,
    period: QuotaPeriod.NONE,
    description: 'Access advanced learning reports.',
  },
  [ENTITLEMENTS.EXPORT]: {
    type: EntitlementType.FEATURE,
    period: QuotaPeriod.NONE,
    description: 'Export learning data and reports.',
  },
  [ENTITLEMENTS.PRIORITY_SUPPORT]: {
    type: EntitlementType.FEATURE,
    period: QuotaPeriod.NONE,
    description: 'Priority customer support.',
  },
  [ENTITLEMENTS.MONTHLY_AI_REQUESTS]: {
    type: EntitlementType.QUOTA,
    period: QuotaPeriod.MONTHLY,
    description: 'AI requests available per calendar month.',
  },
  [ENTITLEMENTS.MONTHLY_PROJECTS]: {
    type: EntitlementType.QUOTA,
    period: QuotaPeriod.MONTHLY,
    description: 'Projects created per calendar month.',
  },
  [ENTITLEMENTS.MAX_FILE_SIZE]: {
    type: EntitlementType.LIMIT,
    period: QuotaPeriod.NONE,
    description: 'Maximum upload size in megabytes.',
  },
  [ENTITLEMENTS.MAX_PROJECTS]: {
    type: EntitlementType.LIMIT,
    period: QuotaPeriod.NONE,
    description: 'Maximum concurrently stored projects.',
  },
};

export const ALL_ENTITLEMENT_KEYS: readonly EntitlementKey[] =
  Object.values(ENTITLEMENTS);

export function isEntitlementKey(value: unknown): value is EntitlementKey {
  return (
    typeof value === 'string' &&
    (ALL_ENTITLEMENT_KEYS as readonly string[]).includes(value)
  );
}

export function isQuotaEntitlementKey(
  value: unknown,
): value is QuotaEntitlementKey {
  return (
    typeof value === 'string' &&
    (QUOTA_ENTITLEMENT_KEYS as readonly string[]).includes(value)
  );
}
