import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module.js';
import { UsageService } from './usage.service.js';

@Module({
  imports: [SubscriptionsModule],
  providers: [UsageService],
  exports: [UsageService],
})
export class UsageModule {}
