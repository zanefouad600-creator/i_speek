/* eslint-disable @typescript-eslint/require-await -- stubbed verifier resolves immediately */
import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { GoogleAuthService } from '../../src/modules/auth/services/google-auth.service.js';

function fakeConfig(values: Record<string, unknown>): ConfigService {
  return {
    get: (key: string, fallback?: unknown) =>
      key in values ? values[key] : fallback,
  } as unknown as ConfigService;
}

function stubClient(
  service: GoogleAuthService,
  behavior: (idToken: string) => unknown,
): void {
  (service as unknown as { client: unknown }).client = {
    verifyIdToken: async ({ idToken }: { idToken: string }) => ({
      getPayload: () => behavior(idToken),
    }),
  };
}

const configured = () =>
  new GoogleAuthService(
    fakeConfig({
      GOOGLE_ANDROID_CLIENT_ID: 'android-client-id',
      GOOGLE_WEB_CLIENT_ID: 'web-client-id',
    }),
  );

const validPayload = {
  iss: 'https://accounts.google.com',
  sub: 'google-sub-1',
  email: 'Learner@Example.com',
  email_verified: true,
  name: 'Learner One',
};

describe('GoogleAuthService', () => {
  it('fails closed with 503 when no client IDs are configured', async () => {
    const service = new GoogleAuthService(fakeConfig({}));
    await expect(service.verifyIdToken('any')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('returns normalized identity for a valid token', async () => {
    const service = configured();
    stubClient(service, () => validPayload);

    const identity = await service.verifyIdToken('good-token');

    expect(identity).toEqual({
      sub: 'google-sub-1',
      email: 'learner@example.com',
      name: 'Learner One',
    });
  });

  it('rejects when Google verification throws (bad signature/expired/audience)', async () => {
    const service = configured();
    stubClient(service, () => {
      throw new Error('Token used too late / bad signature');
    });

    await expect(service.verifyIdToken('bad-token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects unverified emails and foreign issuers', async () => {
    const unverified = configured();
    stubClient(unverified, () => ({ ...validPayload, email_verified: false }));
    await expect(unverified.verifyIdToken('t')).rejects.toThrow(
      'Google email is not verified.',
    );

    const foreign = configured();
    stubClient(foreign, () => ({
      ...validPayload,
      iss: 'https://evil.example',
    }));
    await expect(foreign.verifyIdToken('t')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});
