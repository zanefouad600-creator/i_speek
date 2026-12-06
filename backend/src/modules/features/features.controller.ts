import { Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ENTITLEMENTS } from '../../common/authorization/entitlement-keys.js';
import { Authenticated } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequireEntitlements } from '../../common/decorators/require-entitlements.decorator.js';
import { RequireQuota } from '../../common/decorators/require-quota.decorator.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { UsageService } from '../usage/usage.service.js';

/**
 * Placeholder product surface used to exercise entitlement/quota enforcement
 * until the real learning modules land. These endpoints have no business side
 * effects beyond the quota reservation.
 */
@ApiTags('features')
@ApiBearerAuth()
@Authenticated()
@Controller('features')
export class FeaturesController {
  constructor(private readonly usage: UsageService) {}

  @Get('advanced-reports')
  @RequireEntitlements(ENTITLEMENTS.ADVANCED_REPORTS)
  advancedReports() {
    return { feature: ENTITLEMENTS.ADVANCED_REPORTS, available: true };
  }

  @Get('export')
  @RequireEntitlements(ENTITLEMENTS.EXPORT)
  exportData() {
    return { feature: ENTITLEMENTS.EXPORT, available: true };
  }

  @Get('ai-requests/usage')
  async aiRequestUsage(@CurrentUser() actor: AuthenticatedUser) {
    return this.usage.getQuotaStatus(
      actor.id,
      ENTITLEMENTS.MONTHLY_AI_REQUESTS,
    );
  }

  @Post('ai-requests')
  @RequireQuota(ENTITLEMENTS.MONTHLY_AI_REQUESTS)
  runAiRequest() {
    return { ok: true };
  }
}
