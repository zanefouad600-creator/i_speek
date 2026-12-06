import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  TokenService,
  type RefreshTokenPayload,
  type AccessTokenPayload,
} from './token.service.js';
import { RedisService, type RefreshTokenRecord } from './redis.service.js';
import { InvalidRefreshTokenException } from '../../../common/errors/auth-exceptions.js';

export interface RefreshSession {
  refreshToken: string;
  accessToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
}

@Injectable()
export class RefreshTokenService {
  private readonly logger = new Logger(RefreshTokenService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly tokenService: TokenService,
  ) {}

  async issueTokensForUser(userId: string): Promise<RefreshSession> {
    const accessTokenPayload: Omit<AccessTokenPayload, 'iat' | 'exp'> = {
      sub: userId,
      jti: randomUUID(),
    };
    const accessToken =
      await this.tokenService.signAccessToken(accessTokenPayload);

    const refreshJti = randomUUID();
    const refreshToken = await this.tokenService.signRefreshToken({
      sub: userId,
      jti: refreshJti,
    });

    const refreshExpiresIn = this.tokenService.refreshTokenTtlSeconds;
    const hashedRefreshToken = this.hashToken(refreshToken);
    await this.redis.setRefreshToken(
      userId,
      refreshJti,
      hashedRefreshToken,
      refreshExpiresIn,
    );

    const accessExpiresIn = this.tokenService.accessTokenTtlSeconds;

    return {
      refreshToken,
      accessToken,
      expiresIn: accessExpiresIn,
      tokenType: 'Bearer',
    };
  }

  async validateAndRotate(refreshToken: string): Promise<RefreshSession> {
    let payload: RefreshTokenPayload;
    try {
      payload = await this.tokenService.verifyRefreshToken(refreshToken);
    } catch {
      throw new InvalidRefreshTokenException();
    }

    if (!payload.sub) {
      throw new InvalidRefreshTokenException();
    }

    const record: RefreshTokenRecord | null = await this.redis.getRefreshToken(
      payload.sub,
      payload.jti,
    );

    if (!record) {
      // Unknown or already-consumed token: treat as replay and revoke every
      // session for the user so a stolen refresh token cannot be used to mint
      // new ones without invalidating the rest of the family.
      await this.revokeAllSessions(payload.sub);
      throw new InvalidRefreshTokenException();
    }

    const isExpired = new Date(record.expiresAt).getTime() < Date.now();
    if (isExpired) {
      await this.redis.deleteRefreshToken(payload.sub, payload.jti);
      throw new InvalidRefreshTokenException();
    }

    const isHashMatch = this.constantTimeEquals(
      record.tokenHash,
      this.hashToken(refreshToken),
    );
    if (!isHashMatch) {
      await this.revokeAllSessions(payload.sub);
      throw new InvalidRefreshTokenException();
    }

    if (record.used) {
      await this.revokeAllSessions(payload.sub);
      throw new InvalidRefreshTokenException();
    }

    // Mark as used before issuing the rotated successor (single-use semantics).
    const remainingSeconds = Math.max(
      1,
      Math.floor((new Date(record.expiresAt).getTime() - Date.now()) / 1000),
    );
    await this.redis.markRefreshTokenUsed(
      payload.sub,
      payload.jti,
      remainingSeconds,
    );

    const session = await this.issueTokensForUser(payload.sub);

    return session;
  }

  async revoke(refreshToken: string): Promise<boolean> {
    let payload: RefreshTokenPayload;
    try {
      payload = await this.tokenService.verifyRefreshToken(refreshToken);
    } catch {
      return true; // Token invalid, nothing to revoke
    }

    if (!payload.sub) {
      return true;
    }

    const deleted = await this.redis.deleteRefreshToken(
      payload.sub,
      payload.jti,
    );
    return deleted;
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.redis.deleteAllRefreshTokensForUser(userId);
  }

  private async revokeAllSessions(userId: string): Promise<void> {
    await this.redis.deleteAllRefreshTokensForUser(userId);
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private constantTimeEquals(a: string, b: string): boolean {
    const bufferA = Buffer.from(a);
    const bufferB = Buffer.from(b);
    if (bufferA.length !== bufferB.length) {
      // Always compare even with different lengths to prevent timing attacks
      return false;
    }
    const result = timingSafeEqual(bufferA, bufferB);
    return result;
  }
}
