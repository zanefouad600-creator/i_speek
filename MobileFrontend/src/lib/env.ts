import { z } from 'zod';

/**
 * Runtime environment configuration.
 *
 * Only `EXPO_PUBLIC_*` variables are available in the app bundle. They are
 * inlined at build time by Expo, so they must never contain secrets.
 *
 * Physical-device note: on a real Android phone `localhost` is the phone
 * itself, not the developer's PC. For phone testing set
 * `EXPO_PUBLIC_API_URL` to the PC's LAN address (see `.env.example`).
 */

export const DEFAULT_API_BASE_URL = 'http://localhost:3000/api/v1';

/** Default per-request timeout for the API client, in milliseconds. */
export const API_TIMEOUT_MS = 15_000;

const apiBaseUrlSchema = z
  .string()
  .trim()
  .min(1, 'EXPO_PUBLIC_API_URL must not be empty')
  .refine(
    (value) => value.startsWith('http://') || value.startsWith('https://'),
    'EXPO_PUBLIC_API_URL must start with http:// or https://',
  )
  .transform((value) => value.replace(/\/+$/, ''));

/**
 * Parses and normalizes an API base URL. An unset/blank value falls back to
 * the local development default instead of failing app startup.
 */
export function parseApiBaseUrl(value: string | undefined): string {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_API_BASE_URL;
  }
  return apiBaseUrlSchema.parse(value);
}

export const API_BASE_URL: string = parseApiBaseUrl(process.env.EXPO_PUBLIC_API_URL);
