import type { PermissionKey } from './permission-keys.js';
import type {
  EntitlementKey,
  QuotaEntitlementKey,
} from './entitlement-keys.js';

/**
 * Metadata keys used by the decorators, guards, and the route-security audit.
 * Keeping them in one place prevents guards and decorators from drifting.
 */
export const AUTHORIZATION_METADATA = {
  PUBLIC: 'authorization:public',
  AUTHENTICATED: 'authorization:authenticated',
  PERMISSIONS: 'authorization:permissions',
  ENTITLEMENTS: 'authorization:entitlements',
  QUOTA: 'authorization:quota',
  OWNERSHIP: 'authorization:ownership',
} as const;

export interface QuotaRequirement {
  key: QuotaEntitlementKey;
  amount: number;
}

export type OwnershipResource = 'user';

export interface OwnershipRequirement {
  resource: OwnershipResource;
  /** Route parameter that carries the target resource id. */
  param: string;
  /** Administrative permission that authorizes a cross-user read. */
  overridePermission: PermissionKey;
}

export interface ResolvedAuthorizationMetadata {
  /**
   * True only when the route is explicitly public **and** declares no other
   * security requirement. Contradictory metadata never makes a route public.
   */
  isPublic: boolean;
  isExplicitlyDeclared: boolean;
  authenticated: boolean;
  permissions: readonly PermissionKey[];
  entitlements: readonly EntitlementKey[];
  quota: QuotaRequirement | null;
  ownership: OwnershipRequirement | null;
  conflicts: readonly string[];
}
