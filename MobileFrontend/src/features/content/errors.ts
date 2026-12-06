import { ApiError, getBackendErrorCode, getValidationErrors } from '@/api/client';

/**
 * Maps upload/status failures to user-facing copy without leaking internal
 * details. Branches on the backend machine code in the response body
 * (`error.data.code`), mirroring `features/auth/errors.ts`.
 *
 * Backend behavior absorbed here (contracts §7.5):
 * - 400 VALIDATION_ERROR (title/file problems; details.errors[])
 * - 401 UNAUTHORIZED (expired session after refresh handling)
 * - 403 FORBIDDEN (missing `contents:upload`) / ACCOUNT_SUSPENDED
 * - 415 unsupported media type (mapped by the backend filter with a
 *   VALIDATION_ERROR-family code — hence the status check comes first)
 * - 429 RATE_LIMITED, network failures (status 0), 5xx
 */
export function getUploadErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'The upload failed. Please try again.';
  }

  if (error.status === 415) {
    return 'Unsupported file type. Please choose a PDF, DOCX or TXT document — the file content must match its extension.';
  }

  const backendCode = getBackendErrorCode(error);

  if (backendCode === 'RATE_LIMITED' || error.status === 429) {
    return 'Too many requests. Please wait a minute, then try again.';
  }

  if (backendCode === 'VALIDATION_ERROR' || error.status === 400) {
    const fieldErrors = getValidationErrors(error);
    return fieldErrors.length > 0
      ? fieldErrors.join(' ')
      : 'Please check the title and file, then try again.';
  }

  if (error.status === 401) {
    return 'Your session has expired. Please log in again.';
  }

  if (error.status === 403) {
    return backendCode === 'ACCOUNT_SUSPENDED'
      ? error.message
      : 'You do not have permission to upload content. This action requires administrator access (contents:upload).';
  }

  if (error.status === 404) {
    return 'This content could not be found.';
  }

  if (error.status >= 500) {
    return 'The server ran into a problem. Please try again later.';
  }

  // Network failures (status 0) carry an honest connectivity message.
  return error.message || 'The upload failed. Please try again.';
}
