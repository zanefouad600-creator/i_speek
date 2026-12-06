import { SetMetadata } from '@nestjs/common';
import { AUTHORIZATION_METADATA } from '../authorization/metadata.js';
import type {
  OwnershipRequirement,
  OwnershipResource,
} from '../authorization/metadata.js';
import { PERMISSIONS } from '../authorization/permission-keys.js';
import type { PermissionKey } from '../authorization/permission-keys.js';

/**
 * Declares that the route acts on an owned resource. The application service
 * must call OwnershipPolicyService with the same requirement before loading
 * private data. Non-owners receive RESOURCE_NOT_FOUND, never a 403 that would
 * confirm the resource exists.
 */
export const RequireOwnership = (
  resource: OwnershipResource,
  options: {
    param?: string;
    overridePermission?: PermissionKey;
  } = {},
): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHORIZATION_METADATA.OWNERSHIP, {
    resource,
    param: options.param ?? 'id',
    overridePermission: options.overridePermission ?? PERMISSIONS.USERS_READ,
  } satisfies OwnershipRequirement);
