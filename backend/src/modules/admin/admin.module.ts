import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module.js';
import { UsersModule } from '../users/users.module.js';
import { AdminAuditController } from './controllers/admin-audit.controller.js';
import { AdminPlansController } from './controllers/admin-plans.controller.js';
import { AdminRolesController } from './controllers/admin-roles.controller.js';
import { AdminSubscriptionsController } from './controllers/admin-subscriptions.controller.js';
import { AdminUsersController } from './controllers/admin-users.controller.js';

@Module({
  imports: [
    UsersModule,
    PlansModule,
    SubscriptionsModule,
    AuthorizationModule,
    AuditModule,
  ],
  controllers: [
    AdminUsersController,
    AdminRolesController,
    AdminPlansController,
    AdminSubscriptionsController,
    AdminAuditController,
  ],
})
export class AdminModule {}
