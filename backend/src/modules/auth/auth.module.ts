import { Module, Logger } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { createClient, type RedisClientType } from '@redis/client';
import { JwtModule } from '@nestjs/jwt';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';
import { PasswordService } from './services/password.service.js';
import { TokenService } from './services/token.service.js';
import { RedisService } from './services/redis.service.js';
import { RefreshTokenService } from './services/refresh-token.service.js';
import { EmailService } from './email/email.service.js';
import { GoogleAuthService } from './services/google-auth.service.js';
import { AuditModule } from '../audit/audit.module.js';
import { UsersModule } from '../users/users.module.js';
import { REDIS_CLIENT } from './redis.constants.js';

@Module({
  imports: [
    ConfigModule,
    AuditModule,
    UsersModule,
    JwtModule.registerAsync({
      global: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): RedisClientType => {
        const client = createClient({
          url: `redis://${config.get<string>('REDIS_HOST')}:${config.get<number>('REDIS_PORT')}`,
          password: config.get<string>('REDIS_PASSWORD') || undefined,
          socket: {
            connectTimeout: 5000,
            reconnectStrategy: (retries: number) =>
              Math.min(retries * 100, 3000),
          },
        });
        client.on('error', (err: Error) => {
          new Logger('RedisClient').error(`Redis error: ${err.message}`);
        });
        return client;
      },
    },
    RedisService,
    PasswordService,
    TokenService,
    RefreshTokenService,
    EmailService,
    GoogleAuthService,
    AuthService,
  ],
  exports: [AuthService, RedisService, EmailService, GoogleAuthService],
})
export class AuthModule {}
