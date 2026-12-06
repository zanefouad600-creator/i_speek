import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { EntitlementType } from '../../generated/prisma/enums.js';
import { RouteSecurityService } from '../authorization/route-security.service.js';
import { SubscriptionsService } from '../../modules/subscriptions/subscriptions.service.js';
import {
  PermissionDeniedException,
  PlanUpgradeRequiredException,
} from '../errors/authorization-exceptions.js';
import type { AuthenticatedUser } from '../types/authenticated-user.js';

@Injectable()
export class EntitlementsGuard implements CanActivate {
  constructor(
    private readonly routeSecurity: RouteSecurityService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const metadata = this.routeSecurity.resolve(
      context.getHandler(),
      context.getClass(),
    );

    if (metadata.entitlements.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
    }>();
    if (!request.user) {
      throw new PermissionDeniedException();
    }

    const access = await this.subscriptions.resolveEffectiveAccess(
      request.user.id,
    );

    for (const key of metadata.entitlements) {
      const entitlement = this.subscriptions.getEntitlement(access, key);

      if (!entitlement) {
        throw new PlanUpgradeRequiredException();
      }

      if (
        entitlement.type === EntitlementType.FEATURE &&
        entitlement.booleanValue !== true
      ) {
        throw new PlanUpgradeRequiredException();
      }
    }

    return true;
  }
}
