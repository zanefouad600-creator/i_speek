import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SubscriptionsService } from './subscriptions.service.js';

/**
 * Lightweight in-process expiration loop.
 *
 * A production deployment with multiple instances can run this in every
 * instance because each transition is guarded by a conditional update and the
 * partial unique index. Redis/BullMQ was deliberately not introduced for a
 * single maintenance task; the service is safe to run concurrently.
 */
@Injectable()
export class SubscriptionExpirationService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(SubscriptionExpirationService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  onModuleInit(): void {
    const enabled =
      this.config.get<boolean>('SUBSCRIPTION_EXPIRATION_ENABLED', true) &&
      this.config.get<string>('NODE_ENV', 'development') !== 'test';

    if (!enabled) {
      return;
    }

    const intervalMs = this.config.get<number>(
      'SUBSCRIPTION_EXPIRATION_INTERVAL_MS',
      60 * 60 * 1000,
    );

    this.timer = setInterval(() => {
      void this.runOnce();
    }, intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runOnce(): Promise<number> {
    try {
      const count = await this.subscriptions.expireDueSubscriptions();
      if (count > 0) {
        this.logger.log(`Expired ${count} subscription(s).`);
      }
      return count;
    } catch (error) {
      this.logger.error(
        'Subscription expiration run failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return 0;
    }
  }
}
