import { Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Authenticated } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { SubscriptionsService } from './subscriptions.service.js';

@ApiTags('subscriptions')
@ApiBearerAuth()
@Authenticated()
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get('me')
  async getMine(@CurrentUser() actor: AuthenticatedUser) {
    const [current, history] = await Promise.all([
      this.subscriptions.resolveEffectiveAccess(actor.id),
      this.subscriptions.listForUser(actor.id),
    ]);

    return { current, history };
  }

  /** Cancellation preserves access until currentPeriodEnd. */
  @Post('me/cancel')
  cancelMine(@CurrentUser() actor: AuthenticatedUser) {
    return this.subscriptions.cancelCurrentForUser(actor.id, actor.id);
  }
}
