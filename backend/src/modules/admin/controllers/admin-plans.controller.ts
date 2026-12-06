import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../../common/authorization/permission-keys.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../../../common/types/authenticated-user.js';
import {
  CreatePlanDto,
  ReplacePlanEntitlementsDto,
  UpdatePlanDto,
  UpsertEntitlementDto,
} from '../../plans/dto/plan.dto.js';
import { PlansService } from '../../plans/plans.service.js';

@ApiTags('admin/plans')
@ApiBearerAuth()
@Controller('admin')
export class AdminPlansController {
  constructor(private readonly plans: PlansService) {}

  @Get('plans')
  @RequirePermissions(PERMISSIONS.PLANS_READ)
  list() {
    return this.plans.listPlans();
  }

  @Get('plans/:id')
  @RequirePermissions(PERMISSIONS.PLANS_READ)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.plans.getPlanById(id);
  }

  @Post('plans')
  @RequirePermissions(PERMISSIONS.PLANS_MANAGE)
  create(@CurrentUser() actor: AuthenticatedUser, @Body() dto: CreatePlanDto) {
    return this.plans.createPlan(dto, actor.id);
  }

  @Patch('plans/:id')
  @RequirePermissions(PERMISSIONS.PLANS_MANAGE)
  update(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlanDto,
  ) {
    return this.plans.updatePlan(id, dto, actor.id);
  }

  @Put('plans/:id/entitlements')
  @RequirePermissions(PERMISSIONS.PLANS_MANAGE)
  replaceEntitlements(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplacePlanEntitlementsDto,
  ) {
    return this.plans.replacePlanEntitlements(id, dto.entitlements, actor.id);
  }

  @Get('entitlements')
  @RequirePermissions(PERMISSIONS.PLANS_READ)
  listEntitlements() {
    return this.plans.listEntitlements();
  }

  @Post('entitlements')
  @RequirePermissions(PERMISSIONS.PLANS_MANAGE)
  upsertEntitlement(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: UpsertEntitlementDto,
  ) {
    return this.plans.upsertEntitlement(dto, actor.id);
  }
}
