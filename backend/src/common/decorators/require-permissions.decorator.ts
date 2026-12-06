import { SetMetadata } from '@nestjs/common';
import { AUTHORIZATION_METADATA } from '../authorization/metadata.js';
import type { PermissionKey } from '../authorization/permission-keys.js';

/**
 * Requires every listed permission. Multiple @RequirePermissions decorators
 * on the same handler are additive.
 */
export const RequirePermissions = (
  ...permissions: PermissionKey[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHORIZATION_METADATA.PERMISSIONS, permissions);
