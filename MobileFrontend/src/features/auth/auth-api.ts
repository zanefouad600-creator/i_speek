import { apiClient, type ApiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';

import type {
  AuthSessionResponse,
  ChangePasswordRequest,
  ForgotPasswordRequest,
  LoginRequest,
  MessageResponse,
  RegisterRequest,
  ResetPasswordRequest,
  SafeUser,
  UserProfile,
} from './types';

/**
 * Typed authentication API methods — one per backend auth endpoint
 * (`POST /auth/*`, `GET /auth/me`, plus `GET /users/me` for profile fields
 * the auth `me` payload does not carry).
 *
 * Every function accepts an injectable client (default: the shared
 * `apiClient` with its automatic single-flight refresh interceptor) so
 * tests can drive them with a fake adapter. Successful POSTs return 201
 * from the backend; axios treats any 2xx as success, and empty 201 bodies
 * (logout/change-password) resolve to `undefined` data.
 */

export async function register(
  request: RegisterRequest,
  client: ApiClient = apiClient,
): Promise<AuthSessionResponse> {
  const response = await client.post<AuthSessionResponse>(endpoints.register, request);
  return response.data;
}

export async function login(
  request: LoginRequest,
  client: ApiClient = apiClient,
): Promise<AuthSessionResponse> {
  const response = await client.post<AuthSessionResponse>(endpoints.login, request);
  return response.data;
}

/**
 * Refreshes the access token through the shared single-flight mechanism
 * (concurrent callers share one `POST /auth/refresh`; the rotated pair is
 * persisted before this resolves). Normal API calls never need this — the
 * response interceptor refreshes automatically on a 401.
 */
export async function refreshSession(client: ApiClient = apiClient): Promise<string> {
  return client.refreshAccessToken();
}

/**
 * Revokes only the current session. `skipAuthRefresh` guarantees a 401 here
 * (expired access token) fails fast instead of rotating the refresh token
 * the caller snapshotted for this call. The endpoint is idempotent for a
 * still-valid refresh token; the auth store always clears local tokens.
 */
export async function logout(refreshToken: string, client: ApiClient = apiClient): Promise<void> {
  await client.post(endpoints.logout, { refreshToken }, { skipAuthRefresh: true });
}

/** Revokes every refresh session for the user. May refresh-and-retry once if the access token expired. */
export async function logoutAll(client: ApiClient = apiClient): Promise<void> {
  await client.post(endpoints.logoutAll);
}

export async function getMe(client: ApiClient = apiClient): Promise<SafeUser> {
  const response = await client.get<SafeUser>(endpoints.me);
  return response.data;
}

/** Full safe profile (`status`, `role`, `createdAt`, …) for the profile screen. */
export async function getProfile(client: ApiClient = apiClient): Promise<UserProfile> {
  const response = await client.get<UserProfile>(endpoints.usersMe);
  return response.data;
}

export async function forgotPassword(
  request: ForgotPasswordRequest,
  client: ApiClient = apiClient,
): Promise<MessageResponse> {
  const response = await client.post<MessageResponse>(endpoints.forgotPassword, request);
  return response.data;
}

export async function resetPassword(
  request: ResetPasswordRequest,
  client: ApiClient = apiClient,
): Promise<MessageResponse> {
  const response = await client.post<MessageResponse>(endpoints.resetPassword, request);
  return response.data;
}

/**
 * Changes the password (current password is mandatory). On success the
 * backend revokes ALL refresh sessions — callers must clear the local
 * session and require re-login (see auth store `handlePasswordChanged`).
 */
export async function changePassword(
  request: ChangePasswordRequest,
  client: ApiClient = apiClient,
): Promise<void> {
  await client.post(endpoints.changePassword, request);
}
