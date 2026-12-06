import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../../common/authorization/permission-keys.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../../../common/types/authenticated-user.js';
import {
  GrantSubscriptionDto,
  RenewSubscriptionDto,
  UpgradeSubscriptionDto,
} from '../../subscriptions/dto/subscription.dto.js';
import { SubscriptionsService } from '../../subscriptions/subscriptions.service.js';

@ApiTags('admin/subscriptions')
@ApiBearerAuth()
@Controller('admin')
export class AdminSubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get('users/:userId/subscriptions')
  @RequirePermissions(PERMISSIONS.SUBSCRIPTIONS_READ)
  listForUser(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.subscriptions.listForUser(userId);
  }

  @Post('users/:userId/subscriptions/grant')
  @RequirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE)
  grant(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: GrantSubscriptionDto,
  ) {
    return this.subscriptions.grantSubscription(actor.id, userId, dto);
  }

  @Post('users/:userId/subscriptions/upgrade')
  @RequirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE)
  upgrade(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpgradeSubscriptionDto,
  ) {
    return this.subscriptions.upgradeSubscription(actor.id, userId, dto);
  }

  @Post('subscriptions/:id/cancel')
  @RequirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE)
  cancel(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.subscriptions.cancelSubscription(actor.id, id);
  }

  @Post('subscriptions/:id/renew')
  @RequirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE)
  renew(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RenewSubscriptionDto,
  ) {
    return this.subscriptions.renewSubscription(actor.id, id, dto);
  }
}
