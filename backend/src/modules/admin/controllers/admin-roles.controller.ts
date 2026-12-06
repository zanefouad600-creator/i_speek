import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../../common/authorization/permission-keys.js';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../../../common/types/authenticated-user.js';
import { RolesService } from '../../authorization/roles.service.js';
import { CreateRoleDto, ReplaceRolePermissionsDto } from '../dto/admin.dto.js';

@ApiTags('admin/roles')
@ApiBearerAuth()
@Controller('admin')
export class AdminRolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('roles')
  @RequirePermissions(PERMISSIONS.ROLES_READ)
  list() {
    return this.roles.listRoles();
  }

  @Get('permissions')
  @RequirePermissions(PERMISSIONS.ROLES_READ)
  listPermissions() {
    return this.roles.listPermissions();
  }

  @Post('roles')
  @RequirePermissions(PERMISSIONS.ROLES_MANAGE)
  create(@CurrentUser() actor: AuthenticatedUser, @Body() dto: CreateRoleDto) {
    return this.roles.createRole(dto, actor.id);
  }

  @Put('roles/:id/permissions')
  @RequirePermissions(PERMISSIONS.ROLES_MANAGE)
  replacePermissions(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplaceRolePermissionsDto,
  ) {
    return this.roles.replaceRolePermissions(id, dto.permissionKeys, actor.id);
  }
}
