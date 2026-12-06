import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  Public,
  Authenticated,
} from '../../common/decorators/public.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service.js';
import { AuthChangePasswordDto } from './dto/auth-change-password.dto.js';
import { AuthForgotPasswordDto } from './dto/auth-forgot-password.dto.js';
import { AuthLoginDto } from './dto/auth-login.dto.js';
import { AuthRefreshDto } from './dto/auth-refresh.dto.js';
import { AuthRegisterDto } from './dto/auth-register.dto.js';
import { AuthResetPasswordDto } from './dto/auth-reset-password.dto.js';
import { AuthVerifyResetCodeDto } from './dto/auth-verify-reset-code.dto.js';
import { AuthGoogleDto } from './dto/auth-google.dto.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  async register(@Body() dto: AuthRegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('login')
  async login(@Body() dto: AuthLoginDto) {
    return this.auth.login(dto);
  }

  @Public()
  @Post('refresh')
  async refresh(@Body() dto: AuthRefreshDto) {
    return this.auth.refresh(dto);
  }

  @Authenticated()
  @Post('logout')
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AuthRefreshDto,
  ) {
    return this.auth.logout(user.id, dto.refreshToken);
  }

  @Authenticated()
  @Get('me')
  async getProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.getProfile(user.id);
  }

  @Authenticated()
  @Post('logout-all')
  async logoutAll(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.logoutAll(user.id);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('forgot-password')
  async forgotPassword(@Body() dto: AuthForgotPasswordDto) {
    return this.auth.forgotPassword(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('password-reset/verify-code')
  async verifyResetCode(@Body() dto: AuthVerifyResetCodeDto) {
    return this.auth.verifyPasswordResetCode(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('reset-password')
  async resetPassword(@Body() dto: AuthResetPasswordDto) {
    return this.auth.resetPassword(dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('google')
  async google(@Body() dto: AuthGoogleDto) {
    return this.auth.googleLogin(dto.idToken);
  }

  @Authenticated()
  @Post('google/link')
  async linkGoogle(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AuthGoogleDto,
  ) {
    return this.auth.linkGoogle(user.id, dto.idToken);
  }

  @Authenticated()
  @Post('change-password')
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AuthChangePasswordDto,
  ) {
    return this.auth.changePassword(user.id, dto);
  }
}
