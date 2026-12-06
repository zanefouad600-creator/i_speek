/**
 * Shared API transport types. Feature-specific request/response DTOs live
 * next to their feature module (e.g. `src/features/auth/...`) and are built
 * from the verified backend contract.
 */

/**
 * Error body returned by the backend exception filter for every error
 * response: `{statusCode, code, message, timestamp, path, requestId}` plus
 * `details` on validation/quota errors. Branch on `code`, not on transport
 * details — see `getBackendErrorCode` in `../api/client.ts`.
 */
export interface ApiErrorBody {
  statusCode?: number;
  /** Backend machine-readable error code, e.g. `UNAUTHORIZED`. */
  code?: string;
  message?: string | string[];
  error?: string;
  details?: { errors?: string[]; [key: string]: unknown } | Record<string, unknown>;
  requestId?: string;
  [key: string]: unknown;
}
