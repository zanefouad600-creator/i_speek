import { SetMetadata } from '@nestjs/common';
import { AUTHORIZATION_METADATA } from '../authorization/metadata.js';
import type { EntitlementKey } from '../authorization/entitlement-keys.js';

/**
 * Requires every listed plan entitlement. A FEATURE entitlement must be true;
 * a QUOTA or LIMIT entitlement must exist in the effective plan, including an
 * explicit UNLIMITED value. Entitlements never grant administrative
 * permissions, and permissions never grant paid features.
 */
export const RequireEntitlements = (
  ...entitlements: EntitlementKey[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHORIZATION_METADATA.ENTITLEMENTS, entitlements);
