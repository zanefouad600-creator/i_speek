import { ApiError, getBackendErrorCode, getValidationErrors } from '@/api/client';

/**
 * Maps auth failures to user-facing copy. Backend machine codes come from
 * the response body (`ApiError.data.code`) — `ApiError.code` is the axios
 * transport code and must not be branched on (see contracts §4).
 */
export function getAuthErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Something went wrong. Please try again.';
  }

  const backendCode = getBackendErrorCode(error);

  if (backendCode === 'RATE_LIMITED' || error.status === 429) {
    return 'Too many attempts. Please wait a minute, then try again.';
  }

  if (backendCode === 'VALIDATION_ERROR' || error.status === 400) {
    const fieldErrors = getValidationErrors(error);
    return fieldErrors.length > 0
      ? fieldErrors.join(' ')
      : 'Please check the highlighted fields and try again.';
  }

  // Network failures (status 0) and backend messages (invalid credentials,
  // duplicate email, suspended account, incorrect current password, …)
  // already carry honest, user-readable text from the client/backend.
  return error.message || 'Something went wrong. Please try again.';
}

export function isBackendCode(error: unknown, code: string): boolean {
  return getBackendErrorCode(error) === code;
}
