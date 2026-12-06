import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Secure token storage abstraction backed by `expo-secure-store`.
 *
 * - Access and refresh tokens are stored separately.
 * - No token value is ever logged.
 * - There is deliberately NO AsyncStorage/plaintext fallback: on platforms
 *   where SecureStore is unavailable (e.g. web) reads return `null` and
 *   writes fail loudly instead of persisting secrets insecurely.
 * - Missing or unreadable tokens are handled safely (reads resolve to `null`).
 */

export const ACCESS_TOKEN_KEY = 'learnen.access-token';
export const REFRESH_TOKEN_KEY = 'learnen.refresh-token';
export const STORED_USER_KEY = 'learnen.user';

export interface TokenProvider {
  getAccessToken: () => Promise<string | null>;
  getRefreshToken: () => Promise<string | null>;
  setAccessToken: (token: string) => Promise<void>;
  setRefreshToken: (token: string) => Promise<void>;
  clearTokens: () => Promise<void>;
}

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  // iOS only; ignored on Android. Keeps the item device-bound while unlocked.
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

async function isSecureStoreAvailable(): Promise<boolean> {
  if (Platform.OS === 'web') {
    return false;
  }
  try {
    return await SecureStore.isAvailableAsync();
  } catch {
    return false;
  }
}

async function readToken(key: string): Promise<string | null> {
  if (!(await isSecureStoreAvailable())) {
    return null;
  }
  try {
    return await SecureStore.getItemAsync(key, SECURE_STORE_OPTIONS);
  } catch {
    // A missing/invalidated entry must not crash API calls; treat as signed out.
    return null;
  }
}

async function writeToken(key: string, token: string): Promise<void> {
  if (!(await isSecureStoreAvailable())) {
    throw new Error(
      'Secure token storage is unavailable on this platform; refusing to store tokens insecurely.',
    );
  }
  await SecureStore.setItemAsync(key, token, SECURE_STORE_OPTIONS);
}

async function deleteToken(key: string): Promise<void> {
  if (!(await isSecureStoreAvailable())) {
    return;
  }
  await SecureStore.deleteItemAsync(key, SECURE_STORE_OPTIONS);
}

/**
 * Last-known signed-in user snapshot, kept in SecureStore next to the tokens
 * so session restoration can render immediately while `/auth/me` revalidates
 * in the background. This is display data only — never a source of truth for
 * authorization, and it is cleared together with the tokens.
 */
export async function saveStoredUser(user: unknown): Promise<void> {
  if (!(await isSecureStoreAvailable())) {
    return;
  }
  await SecureStore.setItemAsync(STORED_USER_KEY, JSON.stringify(user), SECURE_STORE_OPTIONS);
}

export async function loadStoredUser<T>(): Promise<T | null> {
  const raw = await readToken(STORED_USER_KEY);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function clearStoredUser(): Promise<void> {
  await deleteToken(STORED_USER_KEY);
}

export const secureTokenStorage: TokenProvider = {
  getAccessToken: () => readToken(ACCESS_TOKEN_KEY),
  getRefreshToken: () => readToken(REFRESH_TOKEN_KEY),
  setAccessToken: (token) => writeToken(ACCESS_TOKEN_KEY, token),
  setRefreshToken: (token) => writeToken(REFRESH_TOKEN_KEY, token),
  clearTokens: async () => {
    await Promise.all([deleteToken(ACCESS_TOKEN_KEY), deleteToken(REFRESH_TOKEN_KEY)]);
  },
};
