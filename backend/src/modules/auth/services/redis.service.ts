import { Injectable, Inject, Logger } from '@nestjs/common';
import type { RedisClientType } from '@redis/client';
import { REDIS_CLIENT } from '../redis.constants.js';

export interface RefreshTokenRecord {
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  tokenUse: string;
  used?: boolean;
}

export interface PasswordResetTokenRecord {
  tokenHash: string;
  email: string;
  createdAt: string;
  expiresAt: string;
}

@Injectable()
export class RedisService {
  private readonly logger = new Logger(RedisService.name);
  private readonly redis: RedisClientType;

  constructor(@Inject(REDIS_CLIENT) redis: RedisClientType) {
    this.redis = redis;
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }

  async onModuleInit(): Promise<void> {
    if (!this.redis.isReady) {
      await this.redis.connect();
    }
    const ping = await this.redis.ping();
    if (ping !== 'PONG') {
      throw new Error('Redis connection failed');
    }
    this.logger.log('Redis connection established');
  }

  /** Used by readiness probes; never logs or exposes credentials. */
  async ping(): Promise<boolean> {
    try {
      return (await this.redis.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async setRefreshToken(
    userId: string,
    refreshTokenJti: string,
    hashedToken: string,
    expiresInSeconds: number,
  ): Promise<void> {
    const key = `rt:${userId}:${refreshTokenJti}`;
    const value: RefreshTokenRecord = {
      tokenHash: hashedToken,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
      tokenUse: 'refresh',
      used: false,
    };
    await this.redis.set(key, JSON.stringify(value), { EX: expiresInSeconds });
  }

  async getRefreshToken(
    userId: string,
    refreshTokenJti: string,
  ): Promise<RefreshTokenRecord | null> {
    const key = `rt:${userId}:${refreshTokenJti}`;
    const value = await this.redis.get(key);
    if (!value) {
      return null;
    }
    try {
      return JSON.parse(value) as RefreshTokenRecord;
    } catch {
      return null;
    }
  }

  async deleteRefreshToken(
    userId: string,
    refreshTokenJti: string,
  ): Promise<boolean> {
    const key = `rt:${userId}:${refreshTokenJti}`;
    const result = await this.redis.del(key);
    return result > 0;
  }

  async markRefreshTokenUsed(
    userId: string,
    refreshTokenJti: string,
    expiresInSeconds: number,
  ): Promise<void> {
    const key = `rt:${userId}:${refreshTokenJti}`;
    const value = await this.redis.get(key);
    if (!value) {
      return;
    }
    try {
      const parsed = JSON.parse(value) as RefreshTokenRecord;
      parsed.used = true;
      await this.redis.set(key, JSON.stringify(parsed), {
        EX: Math.max(1, expiresInSeconds),
      });
    } catch {
      // Ignore malformed records; rotation treats them as invalid.
    }
  }

  async deleteAllRefreshTokensForUser(userId: string): Promise<number> {
    const pattern = `rt:${userId}:*`;
    const keys = await this.redis.keys(pattern);
    if (keys.length === 0) {
      return 0;
    }
    let deleted = 0;
    for (const key of keys) {
      const result = await this.redis.del(key);
      deleted += result ?? 0;
    }
    return deleted;
  }

  async setPasswordResetToken(
    tokenHash: string,
    email: string,
    expiresInSeconds: number,
  ): Promise<void> {
    const key = `pwd-reset:${tokenHash}`;
    const value: PasswordResetTokenRecord = {
      tokenHash,
      email,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
    };
    await this.redis.set(key, JSON.stringify(value), { EX: expiresInSeconds });
  }

  async getPasswordResetToken(
    tokenHash: string,
  ): Promise<PasswordResetTokenRecord | null> {
    const key = `pwd-reset:${tokenHash}`;
    const value = await this.redis.get(key);
    if (!value) {
      return null;
    }
    try {
      return JSON.parse(value) as PasswordResetTokenRecord;
    } catch {
      return null;
    }
  }

  async deletePasswordResetToken(tokenHash: string): Promise<boolean> {
    const key = `pwd-reset:${tokenHash}`;
    const result = await this.redis.del(key);
    return result > 0;
  }
}
