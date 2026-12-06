import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../common/authorization/permission-keys.js';
import { Authenticated } from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { RequireOwnership } from '../../common/decorators/require-ownership.decorator.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { UpdateProfileDto } from './dto/user.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('users')
@ApiBearerAuth()
@Authenticated()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  getProfile(@CurrentUser() actor: AuthenticatedUser) {
    return this.users.getProfile(actor.id);
  }

  @Patch('me')
  updateProfile(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.users.updateProfile(actor, dto);
  }

  /**
   * Self-access is always allowed. A cross-user read is allowed only when the
   * actor has users:read; otherwise the ownership policy returns 404.
   */
  @Get(':id')
  @RequireOwnership('user', {
    param: 'id',
    overridePermission: PERMISSIONS.USERS_READ,
  })
  getById(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.users.getUserForActor(actor, id);
  }
}
