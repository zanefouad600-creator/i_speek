import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TerminusModule } from '@nestjs/terminus';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ClsModule } from 'nestjs-cls';
import { LoggerModule } from 'nestjs-pino';
import { AppController } from './app.controller.js';
import { buildClsOptions } from './config/cls.config.js';
import { validateEnv } from './config/env.validation.js';
import { buildPinoParams } from './config/logger.config.js';
import { AccountStatusGuard } from './common/guards/account-status.guard.js';
import { EntitlementsGuard } from './common/guards/entitlements.guard.js';
import { PermissionsGuard } from './common/guards/permissions.guard.js';
import { QuotaGuard } from './common/guards/quota.guard.js';
import { QuotaConsumptionInterceptor } from './common/interceptors/quota-consumption.interceptor.js';
import { ApiExceptionFilter } from './common/filters/api-exception.filter.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { ContentsModule } from './modules/contents/contents.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { JwtAuthenticationGuard } from './modules/auth/jwt-authentication.guard.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthorizationModule } from './modules/authorization/authorization.module.js';
import { FeaturesModule } from './modules/features/features.module.js';
import { PlansModule } from './modules/plans/plans.module.js';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module.js';
import { UsageModule } from './modules/usage/usage.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => buildPinoParams(config),
    }),
    ClsModule.forRootAsync({
      global: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => buildClsOptions(config),
    }),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [
        {
          ttl: config.get<number>('THROTTLE_TTL_MS', 60000),
          limit: config.get<number>('THROTTLE_LIMIT', 100),
        },
      ],
    }),
    TerminusModule,
    PrismaModule,
    AuthModule,
    AuditModule,
    AuthorizationModule,
    PlansModule,
    SubscriptionsModule,
    UsageModule,
    UsersModule,
    FeaturesModule,
    AdminModule,
    ContentsModule,
  ],
  controllers: [AppController],
  providers: [
    // Global guard order is significant: identity, account status, RBAC,
    // entitlements, then non-authoritative quota availability.
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthenticationGuard,
    },
    {
      provide: APP_GUARD,
      useClass: AccountStatusGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
    {
      provide: APP_GUARD,
      useClass: EntitlementsGuard,
    },
    {
      provide: APP_GUARD,
      useClass: QuotaGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: QuotaConsumptionInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: ApiExceptionFilter,
    },
  ],
})
export class AppModule {}
