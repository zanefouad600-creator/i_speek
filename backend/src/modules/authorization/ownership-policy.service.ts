import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import {
  PERMISSIONS,
  type PermissionKey,
} from '../../common/authorization/permission-keys.js';
import { ResourceNotFoundForActorException } from '../../common/errors/authorization-exceptions.js';
import { AuthorizationService } from './authorization.service.js';

/**
 * Ownership is a separate layer from RBAC and entitlements. A user may access
 * their own resource; a cross-user access is allowed only when the preset
 * administrative override permission is actually granted by the database.
 *
 * A denied owner check returns 404 rather than 403 so the API does not reveal
 * whether another user's resource exists.
 */
@Injectable()
export class OwnershipPolicyService {
  constructor(private readonly authorization: AuthorizationService) {}

  async assertUserResourceAccess(
    actor: AuthenticatedUser,
    targetUserId: string,
    overridePermission: PermissionKey = PERMISSIONS.USERS_READ,
  ): Promise<void> {
    if (actor.id === targetUserId) {
      return;
    }

    const canOverride = await this.authorization.hasPermission(
      actor,
      overridePermission,
    );
    if (!canOverride) {
      throw new ResourceNotFoundForActorException();
    }
  }

  async canAccessUserResource(
    actor: AuthenticatedUser,
    targetUserId: string,
    overridePermission: PermissionKey = PERMISSIONS.USERS_READ,
  ): Promise<boolean> {
    try {
      await this.assertUserResourceAccess(
        actor,
        targetUserId,
        overridePermission,
      );
      return true;
    } catch (error) {
      if (error instanceof ResourceNotFoundForActorException) {
        return false;
      }
      throw error;
    }
  }
}
