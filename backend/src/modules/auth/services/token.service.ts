import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

export interface AccessTokenPayload {
  sub: string;
  jti: string;
  iat: number;
  exp: number;
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string;
  tokenUse: 'refresh';
  iat: number;
  exp: number;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  get accessTokenSecret(): string {
    return this.configService.get<string>('JWT_ACCESS_SECRET')!;
  }

  get refreshTokenSecret(): string {
    return this.configService.get<string>('JWT_REFRESH_SECRET')!;
  }

  get accessTokenTtlSeconds(): number {
    const value = this.configService.get<string>(
      'JWT_ACCESS_EXPIRES_IN',
      '15m',
    );
    return this.parseJwtTtl(value) ?? 900;
  }

  get refreshTokenTtlSeconds(): number {
    const value = this.configService.get<string>(
      'JWT_REFRESH_EXPIRES_IN',
      '7d',
    );
    return this.parseJwtTtl(value) ?? 604800;
  }

  async signAccessToken(
    payload: Omit<AccessTokenPayload, 'iat' | 'exp'>,
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return this.jwtService.signAsync(
      {
        sub: payload.sub,
        jti: payload.jti,
        iat: now,
        exp: now + this.accessTokenTtlSeconds,
      },
      {
        secret: this.accessTokenSecret,
      },
    );
  }

  async signRefreshToken(payload: {
    sub: string;
    jti: string;
  }): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const token = await this.jwtService.signAsync(
      {
        sub: payload.sub,
        jti: payload.jti,
        tokenUse: 'refresh',
        iat: now,
        exp: now + this.refreshTokenTtlSeconds,
      },
      {
        secret: this.refreshTokenSecret,
      },
    );
    return token;
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(
      token,
      {
        secret: this.accessTokenSecret,
        algorithms: ['HS256'],
      },
    );
    if (!payload.sub) {
      throw new Error('Invalid access token');
    }
    return payload;
  }

  async verifyRefreshToken(token: string): Promise<RefreshTokenPayload> {
    const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
      token,
      {
        secret: this.refreshTokenSecret,
        algorithms: ['HS256'],
      },
    );
    if (!payload.sub || payload.tokenUse !== 'refresh') {
      throw new Error('Invalid refresh token');
    }
    return payload;
  }

  async verifyAccessTokenWithSecret(
    token: string,
    secret: string,
  ): Promise<AccessTokenPayload> {
    const payload = await this.jwtService.verifyAsync<AccessTokenPayload>(
      token,
      { secret, algorithms: ['HS256'] },
    );
    if (!payload.sub) {
      throw new Error('Invalid access token');
    }
    return payload;
  }

  async verifyRefreshTokenWithSecret(
    token: string,
    secret: string,
  ): Promise<RefreshTokenPayload> {
    const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
      token,
      { secret, algorithms: ['HS256'] },
    );
    if (!payload.sub || payload.tokenUse !== 'refresh') {
      throw new Error('Invalid refresh token');
    }
    return payload;
  }

  private parseJwtTtl(value: string): number | null {
    const match = /^(\d+)([smhd])$/.exec(value);
    if (!match) {
      return null;
    }
    const amount = parseInt(match[1], 10);
    const unit = match[2];
    const multiplier: Record<string, number> = {
      s: 1,
      m: 60,
      h: 3600,
      d: 86400,
    };
    return amount * (multiplier[unit] ?? 60);
  }
}
