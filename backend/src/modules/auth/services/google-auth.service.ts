import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';

export interface GoogleIdentity {
  /** Google subject identifier — stable per Google account. */
  sub: string;
  /** Verified email (lowercased). */
  email: string;
  name?: string;
}

/**
 * Verifies Google ID tokens with Google's official client library
 * (signature, issuer, audience, expiry) and additionally asserts a
 * verified email claim. Unconfigured deployments fail closed with 503.
 */
@Injectable()
export class GoogleAuthService {
  private readonly audiences: string[];
  private readonly client: OAuth2Client | null;

  constructor(config: ConfigService) {
    const android = config.get<string>('GOOGLE_ANDROID_CLIENT_ID', '');
    const web = config.get<string>('GOOGLE_WEB_CLIENT_ID', '');
    this.audiences = [android, web].filter(
      (value) => typeof value === 'string' && value.trim().length > 0,
    );
    this.client = this.audiences.length > 0 ? new OAuth2Client() : null;
  }

  async verifyIdToken(idToken: string): Promise<GoogleIdentity> {
    if (!this.client) {
      throw new ServiceUnavailableException(
        'Google authentication is not configured.',
      );
    }

    let payload: Record<string, unknown> | undefined;
    try {
      const ticket = await this.client.verifyIdToken({
        idToken,
        audience: this.audiences,
      });
      payload = ticket.getPayload() as Record<string, unknown> | undefined;
    } catch {
      throw new UnauthorizedException('Invalid Google ID token.');
    }

    const issuer = payload?.iss;
    if (
      issuer !== 'accounts.google.com' &&
      issuer !== 'https://accounts.google.com'
    ) {
      throw new UnauthorizedException('Invalid Google ID token.');
    }

    const emailVerified = payload?.email_verified;
    if (emailVerified !== true && emailVerified !== 'true') {
      throw new UnauthorizedException('Google email is not verified.');
    }

    const sub = payload?.sub;
    const email = payload?.email;
    if (typeof sub !== 'string' || sub.length === 0) {
      throw new UnauthorizedException('Invalid Google ID token.');
    }
    if (typeof email !== 'string' || email.length === 0) {
      throw new UnauthorizedException('Invalid Google ID token.');
    }

    const name = payload?.name;
    return {
      sub,
      email: email.trim().toLowerCase(),
      name:
        typeof name === 'string' && name.trim().length > 0
          ? name.trim().slice(0, 120)
          : undefined,
    };
  }
}
