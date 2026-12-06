import { create } from 'zustand';

import { ApiError, apiClient } from '@/api/client';
import {
  clearStoredUser,
  loadStoredUser,
  saveStoredUser,
  secureTokenStorage,
  type TokenProvider,
} from '@/lib/token-storage';

import * as authApi from './auth-api';
import type { AuthSessionResponse, LoginRequest, RegisterRequest, SafeUser } from './types';

/**
 * Authentication session state (Zustand — client session state only; the
 * profile record itself is server state owned by TanStack Query).
 *
 * Lifecycle:
 * - `initialize()` runs once at startup: if a refresh token exists it tries
 *   `GET /auth/me` (the API interceptor transparently refreshes an expired
 *   access token first). A stored user snapshot renders instantly while
 *   revalidation is in flight; a dead session (401/403 after refresh) clears
 *   local credentials and lands on login, while a transient network failure
 *   keeps the stored tokens for the next launch.
 * - `signIn`/`register` persist the rotated token pair + user snapshot to
 *   SecureStore before marking the session authenticated. (Register returns
 *   a live session from the backend — there is no email-verification step.)
 * - `signOut`/`signOutAll` invalidate any in-flight refresh FIRST (so a late
 *   refresh completion can never resurrect the session), then call the
 *   backend best-effort, then always clear local credentials.
 * - `handlePasswordChanged` performs local cleanup only: the backend has
 *   already revoked every refresh session, so the user must log in again.
 */

export type AuthStatus = 'initializing' | 'authenticated' | 'unauthenticated';

export interface AuthStoreState {
  status: AuthStatus;
  user: SafeUser | null;
  /** One-shot explanation shown on the login screen after forced sign-out. */
  notice: string | null;
  initialize: () => Promise<void>;
  signIn: (request: LoginRequest) => Promise<void>;
  register: (request: RegisterRequest) => Promise<void>;
  signOut: () => Promise<void>;
  signOutAll: () => Promise<void>;
  handlePasswordChanged: () => Promise<void>;
  clearLocalSession: (notice?: string) => Promise<void>;
}

const tokenProvider: TokenProvider = secureTokenStorage;

async function persistSession(session: AuthSessionResponse): Promise<void> {
  // Persist tokens before any caller can navigate into protected screens.
  await tokenProvider.setRefreshToken(session.tokens.refreshToken);
  await tokenProvider.setAccessToken(session.tokens.accessToken);
  await saveStoredUser(session.user);
}

export const useAuthStore = create<AuthStoreState>()((set, get) => {
  async function clearLocalSession(notice?: string): Promise<void> {
    apiClient.invalidateInFlightRefresh();
    await tokenProvider.clearTokens();
    await clearStoredUser();
    set({ status: 'unauthenticated', user: null, notice: notice ?? null });
  }

  return {
    status: 'initializing',
    user: null,
    notice: null,

    initialize: async () => {
      if (get().status !== 'initializing') {
        return;
      }
      try {
        const refreshToken = await tokenProvider.getRefreshToken();
        if (!refreshToken) {
          set({ status: 'unauthenticated', user: null });
          return;
        }

        const storedUser = await loadStoredUser<SafeUser>();
        if (storedUser) {
          // Instant restoration; revalidated below.
          set({ status: 'authenticated', user: storedUser });
        }

        try {
          const me = await authApi.getMe();
          // A logout/session-expiry may have won the race while awaiting.
          if (get().status === 'unauthenticated') {
            return;
          }
          await saveStoredUser(me);
          set({ status: 'authenticated', user: me });
        } catch (error) {
          const sessionDead =
            error instanceof ApiError && (error.status === 401 || error.status === 403);
          if (sessionDead) {
            await clearLocalSession();
          } else if (!storedUser) {
            // Cannot verify right now (e.g. offline) and nothing to show:
            // keep the stored tokens so the next launch can retry.
            set({ status: 'unauthenticated', user: null });
          }
          // else: offline with a stored snapshot — stay authenticated and
          // let queries surface the connectivity error with a retry.
        }
      } catch {
        set({ status: 'unauthenticated', user: null });
      }
    },

    signIn: async (request) => {
      set({ notice: null });
      const session = await authApi.login(request);
      await persistSession(session);
      set({ status: 'authenticated', user: session.user, notice: null });
    },

    register: async (request) => {
      set({ notice: null });
      const session = await authApi.register(request);
      await persistSession(session);
      set({ status: 'authenticated', user: session.user, notice: null });
    },

    signOut: async () => {
      const refreshToken = await tokenProvider.getRefreshToken().catch(() => null);
      apiClient.invalidateInFlightRefresh();
      try {
        if (refreshToken) {
          await authApi.logout(refreshToken);
        }
      } catch {
        // Best-effort server revocation; local cleanup always wins.
      } finally {
        await clearLocalSession();
      }
    },

    signOutAll: async () => {
      apiClient.invalidateInFlightRefresh();
      try {
        await authApi.logoutAll();
      } catch {
        // Best-effort server revocation; local cleanup always wins.
      } finally {
        await clearLocalSession();
      }
    },

    handlePasswordChanged: async () => {
      await clearLocalSession('Your password was changed. Please log in again.');
    },

    clearLocalSession,
  };
});

// When the API interceptor's single-flight refresh fails, the session is
// dead: clear local credentials (idempotent) and let route guards send the
// user to login. Registered once here so `api/client.ts` stays store-free.
apiClient.setSessionExpiredHandler(async () => {
  await useAuthStore.getState().clearLocalSession('Your session expired. Please log in again.');
});
