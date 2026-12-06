import { SetMetadata } from '@nestjs/common';
import { AUTHORIZATION_METADATA } from '../authorization/metadata.js';
import type { QuotaRequirement } from '../authorization/metadata.js';
import type { QuotaEntitlementKey } from '../authorization/entitlement-keys.js';

/**
 * Reserves quota for the request. The guard performs a fast availability
 * check; the interceptor performs the authoritative atomic reservation and
 * releases it if the handler fails.
 */
export const RequireQuota = (
  key: QuotaEntitlementKey,
  options: { amount?: number } = {},
): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHORIZATION_METADATA.QUOTA, {
    key,
    amount: options.amount ?? 1,
  } satisfies QuotaRequirement);
