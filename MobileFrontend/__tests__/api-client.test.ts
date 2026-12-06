import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';

import { ApiError, createApiClient, toApiError } from '@/api/client';
import type { TokenProvider } from '@/lib/token-storage';

function fakeTokenProvider(accessToken: string | null): TokenProvider {
  return {
    getAccessToken: async () => accessToken,
    getRefreshToken: async () => null,
    setAccessToken: async () => undefined,
    setRefreshToken: async () => undefined,
    clearTokens: async () => undefined,
  };
}

function headerValue(config: InternalAxiosRequestConfig, name: string): string | undefined {
  const headers = config.headers.toJSON();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  const value = key ? headers[key] : undefined;
  return Array.isArray(value) ? value[0] : value;
}

describe('createApiClient', () => {
  it('injects the bearer token from the token provider', async () => {
    let seenConfig: InternalAxiosRequestConfig | undefined;
    const adapter: AxiosAdapter = async (config) => {
      seenConfig = config;
      return { data: { ok: true }, status: 200, statusText: 'OK', headers: {}, config };
    };

    const client = createApiClient({
      baseURL: 'http://example.test/api/v1',
      tokenProvider: fakeTokenProvider('secret-token'),
      adapter,
    });

    await client.get('/health');

    expect(seenConfig).toBeDefined();
    expect(headerValue(seenConfig as InternalAxiosRequestConfig, 'Authorization')).toBe(
      'Bearer secret-token',
    );
    expect(headerValue(seenConfig as InternalAxiosRequestConfig, 'Content-Type')).toContain(
      'application/json',
    );
  });

  it('omits the Authorization header when no token is stored', async () => {
    let seenConfig: InternalAxiosRequestConfig | undefined;
    const adapter: AxiosAdapter = async (config) => {
      seenConfig = config;
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
    };

    const client = createApiClient({
      baseURL: 'http://example.test/api/v1',
      tokenProvider: fakeTokenProvider(null),
      adapter,
    });

    await client.get('/health');

    expect(headerValue(seenConfig as InternalAxiosRequestConfig, 'Authorization')).toBeUndefined();
  });

  it('normalizes HTTP failures to ApiError with status and server message', async () => {
    const adapter: AxiosAdapter = async (config) => {
      throw new AxiosError(
        'Request failed with status code 401',
        'ERR_BAD_REQUEST',
        config,
        undefined,
        {
          data: { statusCode: 401, message: 'Unauthorized', error: 'Unauthorized' },
          status: 401,
          statusText: 'Unauthorized',
          headers: {},
          config,
        },
      );
    };

    const client = createApiClient({
      baseURL: 'http://example.test/api/v1',
      tokenProvider: fakeTokenProvider(null),
      adapter,
    });

    const failure = await client.get('/health').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(401);
    expect((failure as ApiError).message).toBe('Unauthorized');
  });
});

describe('toApiError', () => {
  it('maps network failures to status 0', () => {
    const error = toApiError(new AxiosError('Network Error', 'ERR_NETWORK'));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
  });

  it('passes ApiError instances through unchanged', () => {
    const original = new ApiError({ message: 'Boom', status: 500 });
    expect(toApiError(original)).toBe(original);
  });
});
