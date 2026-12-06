import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { SubscriptionExpirationService } from './subscription-expiration.service.js';
import { SubscriptionsController } from './subscriptions.controller.js';
import { SubscriptionsService } from './subscriptions.service.js';

@Module({
  imports: [PlansModule, AuditModule],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService, SubscriptionExpirationService],
  exports: [SubscriptionsService, SubscriptionExpirationService],
})
export class SubscriptionsModule {}
