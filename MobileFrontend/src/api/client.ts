import {
  create as createAxiosInstance,
  isAxiosError,
  type AxiosAdapter,
  type AxiosError,
  type AxiosInstance,
  type InternalAxiosRequestConfig,
} from 'axios';

import { API_BASE_URL, API_TIMEOUT_MS } from '@/lib/env';
import { secureTokenStorage, type TokenProvider } from '@/lib/token-storage';

import { endpoints } from './endpoints';
import type { ApiErrorBody } from './types';

declare module 'axios' {
  interface AxiosRequestConfig {
    /** Set to-opt-out of automatic token refresh/retry for this request. */
    skipAuthRefresh?: boolean;
    /** Internal: marks a request that has already been retried once. */
    _retry?: boolean;
  }
}

/**
 * Normalized error type for every API failure.
 *
 * Feature code (and TanStack Query retry policy) can rely on `status` being
 * the HTTP status code, or `0` when no response was received (network error,
 * timeout, DNS, ...). The backend machine-readable error code (e.g.
 * `INVALID_CREDENTIALS`) is on the response body preserved in `data` — see
 * {@link getBackendErrorCode}. The raw axios error is preserved on `cause`.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly data: unknown;
  readonly cause: unknown;

  constructor(options: {
    message: string;
    status: number;
    code?: string;
    data?: unknown;
    cause?: unknown;
  }) {
    super(options.message);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
    this.data = options.data;
    this.cause = options.cause;
  }
}

/** Backend error body (`{statusCode, code, message, details?, ...}`) of an ApiError. */
export function getErrorBody(error: unknown): ApiErrorBody | undefined {
  if (error instanceof ApiError && error.data !== null && typeof error.data === 'object') {
    return error.data as ApiErrorBody;
  }
  return undefined;
}

/** Backend machine error code, e.g. `UNAUTHORIZED`, `INVALID_CREDENTIALS`. */
export function getBackendErrorCode(error: unknown): string | undefined {
  const code = getErrorBody(error)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Field validation messages from a `VALIDATION_ERROR` response, if present. */
export function getValidationErrors(error: unknown): string[] {
  const details = getErrorBody(error)?.details;
  if (details !== null && typeof details === 'object' && !Array.isArray(details)) {
    const errors = (details as { errors?: unknown }).errors;
    if (Array.isArray(errors)) {
      return errors.filter((entry): entry is string => typeof entry === 'string');
    }
  }
  return [];
}

function messageFromErrorBody(body: ApiErrorBody, fallback: string): string {
  if (typeof body.message === 'string' && body.message.trim() !== '') {
    return body.message;
  }
  if (Array.isArray(body.message) && body.message.length > 0) {
    return body.message.join('; ');
  }
  if (typeof body.error === 'string' && body.error.trim() !== '') {
    return body.error;
  }
  return fallback;
}

/** Converts any thrown value (axios or otherwise) into a normalized ApiError. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }

  if (isAxiosError(error)) {
    const axiosError = error as AxiosError<ApiErrorBody>;
    const status = axiosError.response?.status ?? 0;
    const body =
      axiosError.response?.data !== null && typeof axiosError.response?.data === 'object'
        ? axiosError.response.data
        : undefined;

    const message = body
      ? messageFromErrorBody(body, axiosError.message)
      : status === 0
        ? 'Network request failed. Check that the backend is reachable from this device.'
        : axiosError.message;

    return new ApiError({
      message,
      status,
      code: axiosError.code,
      data: axiosError.response?.data,
      cause: error,
    });
  }

  return new ApiError({
    message: error instanceof Error ? error.message : 'Unexpected API error',
    status: 0,
    cause: error,
  });
}

/**
 * Auth endpoints that must never trigger the refresh-and-retry interceptor:
 * the refresh endpoint itself, credential endpoints (their 401 means
 * "wrong credentials", not "expired access token"), and logout (handled
 * explicitly by the auth store with a token snapshot).
 *
 * Note `/auth/logout-all` is deliberately NOT listed: its access token may
 * legitimately be expired, so one refresh + retry is desirable there.
 * Matching is `endsWith` on the path so `/auth/logout-all` is not confused
 * with `/auth/logout`.
 */
const NO_REFRESH_PATHS = [
  endpoints.refresh,
  endpoints.login,
  endpoints.register,
  endpoints.logout,
  endpoints.forgotPassword,
  endpoints.resetPassword,
  endpoints.changePassword,
] as const;

function shouldSkipRefresh(config: InternalAxiosRequestConfig): boolean {
  if (config.skipAuthRefresh || config._retry) {
    return true;
  }
  const path = (config.url ?? '').split('?')[0];
  return NO_REFRESH_PATHS.some((segment) => path.endsWith(segment));
}

export interface ApiClientOptions {
  /** Defaults to `EXPO_PUBLIC_API_URL` (see `src/lib/env.ts`). */
  baseURL?: string;
  /** Defaults to {@link API_TIMEOUT_MS}. */
  timeout?: number;
  /**
   * Source/persistence of the auth tokens. Defaults to SecureStore-backed
   * storage. Refresh rotation persists the new pair through this provider
   * before any queued request is retried.
   */
  tokenProvider?: TokenProvider;
  /**
   * Called once when a refresh attempt fails and the session is therefore
   * dead (tokens already unusable). The auth store uses this to clear local
   * state and route to login. Must be idempotent.
   */
  onSessionExpired?: () => void | Promise<void>;
  /** Injectable for tests; production code never sets this. */
  adapter?: AxiosAdapter;
}

export interface ApiClient extends AxiosInstance {
  /**
   * Single-flight access-token refresh: concurrent callers share one
   * in-flight `POST /auth/refresh`. Resolves with the new access token.
   * The rotated token pair is persisted before this resolves.
   */
  refreshAccessToken: () => Promise<string>;
  /**
   * Invalidates any in-flight refresh: its result will be discarded instead
   * of persisted. Used by logout so a late refresh cannot resurrect a
   * signed-out session.
   */
  invalidateInFlightRefresh: () => void;
  /**
   * Registers the session-expired handler for this client (replaces any
   * `onSessionExpired` option). The auth store registers itself once at
   * startup; this keeps the store out of the client's import graph.
   */
  setSessionExpiredHandler: (handler: () => void | Promise<void>) => void;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const tokenProvider = options.tokenProvider ?? secureTokenStorage;
  const baseURL = options.baseURL ?? API_BASE_URL;
  const timeout = options.timeout ?? API_TIMEOUT_MS;

  // Bare instance for the refresh call itself: no interceptors, so it can
  // never recursively trigger refresh-and-retry.
  const bareClient = createAxiosInstance({
    baseURL,
    timeout,
    adapter: options.adapter,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
  });

  let refreshPromise: Promise<string> | null = null;
  let sessionGeneration = 0;
  let sessionExpiredHandler = options.onSessionExpired;

  async function performRefresh(generation: number): Promise<string> {
    const refreshToken = await tokenProvider.getRefreshToken();
    if (!refreshToken) {
      throw new ApiError({
        message: 'Session expired. Please log in again.',
        status: 401,
        code: 'NO_REFRESH_TOKEN',
      });
    }

    const response = await bareClient.post(endpoints.refresh, { refreshToken });
    const tokens = (response.data as { tokens?: unknown } | undefined)?.tokens as
      { accessToken?: unknown; refreshToken?: unknown } | undefined;

    if (
      typeof tokens?.accessToken !== 'string' ||
      typeof tokens.refreshToken !== 'string' ||
      tokens.accessToken === '' ||
      tokens.refreshToken === ''
    ) {
      throw new ApiError({
        message: 'Session expired. Please log in again.',
        status: 401,
        code: 'INVALID_REFRESH_RESPONSE',
      });
    }

    // Logout (or another invalidation) raced this refresh: discard the
    // rotated pair instead of resurrecting the session.
    if (generation !== sessionGeneration) {
      throw new ApiError({
        message: 'Session expired. Please log in again.',
        status: 401,
        code: 'REFRESH_INVALIDATED',
      });
    }

    // Persist BOTH rotated tokens before resolving, so queued retries and
    // any later refresh always present the freshest refresh token. The
    // backend burns the presented token: re-presenting it revokes every
    // session for the user (reuse detection), which is exactly why all
    // concurrent 401s must share this single flight.
    await tokenProvider.setRefreshToken(tokens.refreshToken);
    await tokenProvider.setAccessToken(tokens.accessToken);

    if (generation !== sessionGeneration) {
      throw new ApiError({
        message: 'Session expired. Please log in again.',
        status: 401,
        code: 'REFRESH_INVALIDATED',
      });
    }

    return tokens.accessToken;
  }

  function refreshAccessToken(): Promise<string> {
    if (!refreshPromise) {
      const generation = sessionGeneration;
      refreshPromise = performRefresh(generation).finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  }

  function invalidateInFlightRefresh(): void {
    sessionGeneration += 1;
  }

  const client = createAxiosInstance({
    baseURL,
    timeout,
    adapter: options.adapter,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
  }) as ApiClient;

  client.refreshAccessToken = refreshAccessToken;
  client.invalidateInFlightRefresh = invalidateInFlightRefresh;
  client.setSessionExpiredHandler = (handler) => {
    sessionExpiredHandler = handler;
  };

  // Inject the bearer token when one is stored. Never log the token, and
  // never overwrite an Authorization header the caller set explicitly
  // (the retry path sets the fresh token explicitly).
  client.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
    if (!config.headers.Authorization) {
      const accessToken = await tokenProvider.getAccessToken();
      if (accessToken) {
        config.headers.Authorization = `Bearer ${accessToken}`;
      }
    }
    return config;
  });

  client.interceptors.response.use(
    (response) => response,
    async (error: unknown) => {
      const apiError = toApiError(error);
      const config = (error as { config?: InternalAxiosRequestConfig } | undefined)?.config;

      if (!config || apiError.status !== 401 || shouldSkipRefresh(config)) {
        return Promise.reject(apiError);
      }

      try {
        const accessToken = await refreshAccessToken();
        config._retry = true;
        config.headers.Authorization = `Bearer ${accessToken}`;
        return await client(config);
      } catch {
        // Refresh failed (or was invalidated by logout): the session is dead.
        // Reject with the ORIGINAL 401 so callers see the backend's message;
        // the store clears local state via onSessionExpired. Idempotent.
        await sessionExpiredHandler?.();
        return Promise.reject(apiError);
      }
    },
  );

  return client;
}

/** Shared singleton client for feature modules. */
export const apiClient: ApiClient = createApiClient();
