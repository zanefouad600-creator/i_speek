/**
 * Central permission-key registry.
 *
 * Role-to-permission assignments live in PostgreSQL. This registry only
 * prevents spelling mistakes and gives authorization metadata a narrow type.
 * Adding a permission here does not grant it to anyone; the seed and the
 * administrative API perform the actual assignment.
 */
export const PERMISSIONS = {
  USERS_READ: 'users:read',
  USERS_UPDATE: 'users:update',
  USERS_MANAGE: 'users:manage',
  SUBSCRIPTIONS_READ: 'subscriptions:read',
  SUBSCRIPTIONS_MANAGE: 'subscriptions:manage',
  PLANS_READ: 'plans:read',
  PLANS_MANAGE: 'plans:manage',
  ROLES_READ: 'roles:read',
  ROLES_MANAGE: 'roles:manage',
  AUDIT_READ: 'audit:read',
  ANALYTICS_READ: 'analytics:read',
  CONTENTS_UPLOAD: 'contents:upload',
  CONTENTS_READ: 'contents:read',
  CONTENTS_MANAGE: 'contents:manage',
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: readonly PermissionKey[] =
  Object.values(PERMISSIONS);

export const PERMISSION_DESCRIPTIONS: Readonly<Record<PermissionKey, string>> =
  {
    [PERMISSIONS.USERS_READ]: 'Read user accounts and profiles.',
    [PERMISSIONS.USERS_UPDATE]: 'Update user account details.',
    [PERMISSIONS.USERS_MANAGE]:
      'Create users, change roles, and suspend or reactivate accounts.',
    [PERMISSIONS.SUBSCRIPTIONS_READ]: 'Read subscriptions and their history.',
    [PERMISSIONS.SUBSCRIPTIONS_MANAGE]:
      'Grant, upgrade, renew, cancel, and modify subscriptions.',
    [PERMISSIONS.PLANS_READ]: 'Read plans and entitlement configuration.',
    [PERMISSIONS.PLANS_MANAGE]: 'Create and modify plans and entitlements.',
    [PERMISSIONS.ROLES_READ]: 'Read roles and role-permission assignments.',
    [PERMISSIONS.ROLES_MANAGE]:
      'Create roles and change permission assignments.',
    [PERMISSIONS.AUDIT_READ]: 'Read the audit history.',
    [PERMISSIONS.ANALYTICS_READ]: 'Read product analytics.',
    [PERMISSIONS.CONTENTS_UPLOAD]: 'Upload documents for content processing.',
    [PERMISSIONS.CONTENTS_READ]: 'Read content processing status and pages.',
    [PERMISSIONS.CONTENTS_MANAGE]:
      'Retry, cancel, and manage content processing versions.',
  };

export function isPermissionKey(value: unknown): value is PermissionKey {
  return (
    typeof value === 'string' &&
    (ALL_PERMISSIONS as readonly string[]).includes(value)
  );
}
