/**
 * Authentication DTOs mirrored 1:1 from the backend contract
 * (`docs/BACKEND_API_CONTRACTS.md` §7.1/§7.2, `modules/auth/dto/*`,
 * `modules/users/users.service.ts`). Do not add fields the backend does not
 * send or accept — the backend rejects unknown fields with 400.
 */

/** `SafeUserResponse` returned inside register/login/refresh and by `GET /auth/me`. */
export interface SafeUser {
  id: string;
  email: string;
  /** Omitted by the backend when null. There is no first/last name field. */
  displayName?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  /** Access-token TTL in seconds (900 = 15 min by default). */
  expiresIn: number;
}

/** Shared success body of register / login / refresh (HTTP 201). */
export interface AuthSessionResponse {
  user: SafeUser;
  tokens: AuthTokens;
}

export type AccountStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED';

/**
 * Displayable subset of the `GET /users/me` safe DTO. The endpoint also
 * returns `roleId`, `updatedAt`, and a `subscriptions` relation — the
 * profile screen intentionally does not display subscription data.
 */
export interface UserProfile {
  id: string;
  email: string;
  displayName: string | null;
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
  role?: { id?: string; name?: string; description?: string | null } | null;
}

export interface RegisterRequest {
  email: string;
  password: string;
  displayName?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  token: string;
  newPassword: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface MessageResponse {
  message: string;
}
