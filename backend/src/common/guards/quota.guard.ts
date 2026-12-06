import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { RouteSecurityService } from '../authorization/route-security.service.js';
import { UsageService } from '../../modules/usage/usage.service.js';
import {
  PermissionDeniedException,
  QuotaExceededException,
} from '../errors/authorization-exceptions.js';
import type { AuthenticatedUser } from '../types/authenticated-user.js';

/**
 * Fast availability check. The interceptor performs the authoritative atomic
 * reservation immediately before the handler runs.
 */
@Injectable()
export class QuotaGuard implements CanActivate {
  constructor(
    private readonly routeSecurity: RouteSecurityService,
    private readonly usage: UsageService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const metadata = this.routeSecurity.resolve(
      context.getHandler(),
      context.getClass(),
    );
    const quota = metadata.quota;
    if (!quota) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
    }>();
    if (!request.user) {
      throw new PermissionDeniedException();
    }

    const status = await this.usage.getQuotaStatus(request.user.id, quota.key);

    if (status.limit !== null && (status.remaining ?? 0) < quota.amount) {
      throw new QuotaExceededException({
        limit: status.limit,
        used: status.used,
        remaining: status.remaining ?? 0,
        period: status.period,
      });
    }

    return true;
  }
}
