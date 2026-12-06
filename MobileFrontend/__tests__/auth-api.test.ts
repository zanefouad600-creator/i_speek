import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';

import { createApiClient } from '@/api/client';
import type { TokenProvider } from '@/lib/token-storage';

import * as authApi from '@/features/auth/auth-api';

const fakeTokenProvider: TokenProvider = {
  getAccessToken: async () => 'access-token-1',
  getRefreshToken: async () => 'refresh-token-1',
  setAccessToken: async () => undefined,
  setRefreshToken: async () => undefined,
  clearTokens: async () => undefined,
};

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
  authorization: string | undefined;
  skipAuthRefresh: boolean | undefined;
}

function recordingAdapter(calls: RecordedCall[], data: unknown): AxiosAdapter {
  return async (config: InternalAxiosRequestConfig) => {
    const headers = config.headers.toJSON();
    const authorization = headers.Authorization ?? headers.authorization;
    calls.push({
      url: config.url ?? '',
      method: (config.method ?? '').toUpperCase(),
      body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
      authorization: Array.isArray(authorization) ? authorization[0] : authorization,
      skipAuthRefresh: config.skipAuthRefresh,
    });
    return { data, status: 201, statusText: 'Created', headers: {}, config };
  };
}

const sessionBody = {
  user: { id: 'u1', email: 'learner@example.com', displayName: 'Zane' },
  tokens: {
    accessToken: 'access-token-1',
    refreshToken: 'refresh-token-1',
    tokenType: 'Bearer',
    expiresIn: 900,
  },
};

function makeClient(calls: RecordedCall[], data: unknown) {
  return createApiClient({
    baseURL: 'http://example.test/api/v1',
    tokenProvider: fakeTokenProvider,
    adapter: recordingAdapter(calls, data),
  });
}

describe('auth-api endpoints', () => {
  it('register posts email/password/displayName to /auth/register', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, sessionBody);

    const result = await authApi.register(
      { email: 'learner@example.com', password: 'correct-horse-9', displayName: 'Zane' },
      client,
    );

    expect(result).toEqual(sessionBody);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/auth/register',
      body: { email: 'learner@example.com', password: 'correct-horse-9', displayName: 'Zane' },
    });
  });

  it('login posts credentials to /auth/login', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, sessionBody);

    await authApi.login({ email: 'learner@example.com', password: 'correct-horse-9' }, client);

    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/auth/login',
      body: { email: 'learner@example.com', password: 'correct-horse-9' },
    });
  });

  it('getMe and getProfile hit /auth/me and /users/me with the bearer token', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, { id: 'u1', email: 'learner@example.com' });

    await authApi.getMe(client);
    await authApi.getProfile(client);

    expect(calls[0]).toMatchObject({ method: 'GET', url: '/auth/me' });
    expect(calls[0].authorization).toBe('Bearer access-token-1');
    expect(calls[1]).toMatchObject({ method: 'GET', url: '/users/me' });
  });

  it('logout sends the refresh token in the body and skips auto-refresh', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, undefined);

    await authApi.logout('refresh-token-1', client);

    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/auth/logout',
      body: { refreshToken: 'refresh-token-1' },
    });
    expect(calls[0].skipAuthRefresh).toBe(true);
  });

  it('logoutAll posts to /auth/logout-all', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, undefined);

    await authApi.logoutAll(client);

    expect(calls[0]).toMatchObject({ method: 'POST', url: '/auth/logout-all' });
  });

  it('forgotPassword and resetPassword send their contract payloads', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, { message: 'ok' });

    await authApi.forgotPassword({ email: 'learner@example.com' }, client);
    await authApi.resetPassword({ token: 'reset-token', newPassword: 'new-password-1' }, client);

    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/auth/forgot-password',
      body: { email: 'learner@example.com' },
    });
    expect(calls[1]).toMatchObject({
      method: 'POST',
      url: '/auth/reset-password',
      body: { token: 'reset-token', newPassword: 'new-password-1' },
    });
  });

  it('changePassword sends current and new passwords (current is mandatory)', async () => {
    const calls: RecordedCall[] = [];
    const client = makeClient(calls, undefined);

    await authApi.changePassword(
      { currentPassword: 'old-password-1', newPassword: 'new-password-1' },
      client,
    );

    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/auth/change-password',
      body: { currentPassword: 'old-password-1', newPassword: 'new-password-1' },
    });
  });
});
