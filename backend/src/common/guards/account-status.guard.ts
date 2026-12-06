import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { AccountStatus } from '../../generated/prisma/enums.js';
import { RouteSecurityService } from '../authorization/route-security.service.js';
import {
  AccountSuspendedException,
  UnauthorizedAccessException,
} from '../../common/errors/authorization-exceptions.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';

@Injectable()
export class AccountStatusGuard implements CanActivate {
  constructor(private readonly routeSecurity: RouteSecurityService) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }

    const metadata = this.routeSecurity.resolve(
      context.getHandler(),
      context.getClass(),
    );

    if (metadata.isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
    }>();
    const user = request.user;

    if (!user) {
      throw new UnauthorizedAccessException();
    }

    if (user.status === AccountStatus.SUSPENDED) {
      throw new AccountSuspendedException();
    }

    if (user.status === AccountStatus.DELETED) {
      throw new UnauthorizedAccessException();
    }

    return true;
  }
}
