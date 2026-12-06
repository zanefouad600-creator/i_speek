import { AxiosError, type AxiosAdapter } from 'axios';

import { ApiError, createApiClient } from '@/api/client';
import type { TokenProvider } from '@/lib/token-storage';

class FakeTokenProvider implements TokenProvider {
  accessToken: string | null = 'old-access';
  refreshToken: string | null = 'old-refresh';
  events: string[] = [];

  getAccessToken = async () => this.accessToken;
  getRefreshToken = async () => this.refreshToken;
  setAccessToken = async (token: string) => {
    this.accessToken = token;
    this.events.push(`setAccess:${token}`);
  };
  setRefreshToken = async (token: string) => {
    this.refreshToken = token;
    this.events.push(`setRefresh:${token}`);
  };
  clearTokens = async () => {
    this.accessToken = null;
    this.refreshToken = null;
  };
}

function httpError(config: Parameters<AxiosAdapter>[0], status: number, body: object): AxiosError {
  return new AxiosError(
    `Request failed with status code ${status}`,
    status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
    config,
    undefined,
    { data: body, status, statusText: '', headers: {}, config },
  );
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface HarnessOptions {
  refreshDelayMs?: number;
  refreshFails?: boolean;
  alwaysUnauthorized?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const provider = new FakeTokenProvider();
  const onSessionExpired = jest.fn(async () => undefined);
  let refreshCalls = 0;
  let protectedCalls = 0;

  const adapter: AxiosAdapter = async (config) => {
    const url = config.url ?? '';

    if (url.endsWith('/auth/refresh')) {
      refreshCalls += 1;
      provider.events.push('refresh-start');
      if (options.refreshDelayMs) {
        await delay(options.refreshDelayMs);
      }
      if (options.refreshFails) {
        throw httpError(config, 401, {
          statusCode: 401,
          code: 'UNAUTHORIZED',
          message: 'Invalid refresh token.',
        });
      }
      provider.events.push('refresh-success');
      return {
        data: {
          user: { id: 'u1', email: 'a@example.com' },
          tokens: {
            accessToken: 'new-access',
            refreshToken: 'new-refresh',
            tokenType: 'Bearer',
            expiresIn: 900,
          },
        },
        status: 201,
        statusText: 'Created',
        headers: {},
        config,
      };
    }

    if (url.endsWith('/users/me')) {
      protectedCalls += 1;
      provider.events.push(`me:${config.headers.Authorization ?? 'none'}`);
      const authorized = config.headers.Authorization === 'Bearer new-access';
      if (authorized && !options.alwaysUnauthorized) {
        return {
          data: { email: 'a@example.com' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      throw httpError(config, 401, {
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'The access token is invalid.',
      });
    }

    // Credential endpoints: record the call, always fail with caller-chosen errors.
    provider.events.push(`other:${url}`);
    throw httpError(config, 401, {
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password.',
    });
  };

  const client = createApiClient({
    baseURL: 'http://example.test/api/v1',
    tokenProvider: provider,
    adapter,
    onSessionExpired,
  });

  return {
    client,
    provider,
    onSessionExpired,
    getRefreshCalls: () => refreshCalls,
    getProtectedCalls: () => protectedCalls,
  };
}

describe('single-flight refresh interceptor', () => {
  it('shares one refresh across concurrent 401s and persists tokens before retrying', async () => {
    const { client, provider, getRefreshCalls, getProtectedCalls } = createHarness({
      refreshDelayMs: 30,
    });

    const results = await Promise.all([
      client.get('/users/me'),
      client.get('/users/me'),
      client.get('/users/me'),
    ]);

    expect(results).toHaveLength(3);
    expect(getRefreshCalls()).toBe(1);
    // 3 initial attempts + 3 retries, retries only with the new token.
    expect(getProtectedCalls()).toBe(6);
    expect(provider.accessToken).toBe('new-access');
    expect(provider.refreshToken).toBe('new-refresh');

    const firstRetryIndex = provider.events.findIndex((event) => event === 'me:Bearer new-access');
    const persistRefreshIndex = provider.events.indexOf('setRefresh:new-refresh');
    const persistAccessIndex = provider.events.indexOf('setAccess:new-access');
    expect(persistRefreshIndex).toBeGreaterThan(-1);
    expect(persistAccessIndex).toBeGreaterThan(-1);
    expect(firstRetryIndex).toBeGreaterThan(persistRefreshIndex);
    expect(firstRetryIndex).toBeGreaterThan(persistAccessIndex);
  });

  it('retries an original request at most once', async () => {
    const { client, getRefreshCalls, getProtectedCalls } = createHarness({
      alwaysUnauthorized: true,
    });

    await expect(client.get('/users/me')).rejects.toBeInstanceOf(ApiError);
    expect(getRefreshCalls()).toBe(1);
    // initial + exactly one retry — no infinite loop.
    expect(getProtectedCalls()).toBe(2);
  });

  it('clears the session via the handler and does not retry when refresh fails', async () => {
    const { client, onSessionExpired, getProtectedCalls } = createHarness({
      refreshFails: true,
    });

    const failure = await client.get('/users/me').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(401);
    expect((failure as ApiError).message).toBe('The access token is invalid.');
    expect(onSessionExpired).toHaveBeenCalled();
    expect(getProtectedCalls()).toBe(1);
  });

  it('never refreshes for credential or refresh endpoints themselves', async () => {
    const { client, getRefreshCalls } = createHarness();

    await expect(
      client.post('/auth/login', { email: 'a@example.com', password: 'password-1' }),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      client.post('/auth/change-password', {
        currentPassword: 'password-1',
        newPassword: 'password-2',
      }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(getRefreshCalls()).toBe(0);
  });

  it('discards a refresh that completes after invalidation (logout race)', async () => {
    const provider = new FakeTokenProvider();
    const refreshControl: {
      resolve:
        | ((value: {
            data: object;
            status: number;
            statusText: string;
            headers: Record<string, string>;
            config: Parameters<AxiosAdapter>[0];
          }) => void)
        | null;
    } = { resolve: null };

    const adapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      if (url.endsWith('/auth/refresh')) {
        return new Promise((resolve) => {
          refreshControl.resolve = resolve;
        });
      }
      throw httpError(config, 401, {
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'The access token is invalid.',
      });
    };

    const client = createApiClient({
      baseURL: 'http://example.test/api/v1',
      tokenProvider: provider,
      adapter,
    });

    const request = client.get('/users/me');
    // Let the request reach the refresh in flight.
    await delay(20);
    expect(refreshControl.resolve).not.toBeNull();

    client.invalidateInFlightRefresh();
    refreshControl.resolve?.({
      data: {
        user: { id: 'u1', email: 'a@example.com' },
        tokens: {
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          tokenType: 'Bearer',
          expiresIn: 900,
        },
      },
      status: 201,
      statusText: 'Created',
      headers: {},
      config: {} as Parameters<AxiosAdapter>[0],
    });

    await expect(request).rejects.toBeInstanceOf(ApiError);
    // Rotated tokens were discarded, not persisted over the signed-out state.
    expect(provider.accessToken).toBe('old-access');
    expect(provider.refreshToken).toBe('old-refresh');
  });
});
