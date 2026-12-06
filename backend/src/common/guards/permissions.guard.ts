import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { RouteSecurityService } from '../authorization/route-security.service.js';
import { AuthorizationService } from '../../modules/authorization/authorization.service.js';
import { PermissionDeniedException } from '../errors/authorization-exceptions.js';
import type { AuthenticatedUser } from '../types/authenticated-user.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly routeSecurity: RouteSecurityService,
    private readonly authorization: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const metadata = this.routeSecurity.resolve(
      context.getHandler(),
      context.getClass(),
    );

    if (metadata.permissions.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
    }>();
    if (!request.user) {
      throw new PermissionDeniedException();
    }

    const allowed = await this.authorization.hasAllPermissions(
      request.user.roleId,
      metadata.permissions,
    );

    if (!allowed) {
      throw new PermissionDeniedException();
    }

    return true;
  }
}
