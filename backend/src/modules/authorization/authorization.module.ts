import { Module } from '@nestjs/common';
import { RouteSecurityService } from '../../common/authorization/route-security.service.js';
import { AuditModule } from '../audit/audit.module.js';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module.js';
import { AuthorizationService } from './authorization.service.js';
import { OwnershipPolicyService } from './ownership-policy.service.js';
import { RolesService } from './roles.service.js';

@Module({
  imports: [SubscriptionsModule, AuditModule],
  providers: [
    AuthorizationService,
    OwnershipPolicyService,
    RolesService,
    RouteSecurityService,
  ],
  exports: [
    AuthorizationService,
    OwnershipPolicyService,
    RolesService,
    RouteSecurityService,
  ],
})
export class AuthorizationModule {}
