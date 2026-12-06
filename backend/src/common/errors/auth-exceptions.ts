import { HttpStatus } from '@nestjs/common';
import { AppException, ERROR_CODES } from './app.exception.js';

/**
 * Login failure that does not leak whether the email or the password was wrong.
 * Always surfaces as 401 with the machine-readable code INVALID_CREDENTIALS.
 */
export class InvalidCredentialsException extends AppException {
  constructor(message = 'Invalid email or password.') {
    super(HttpStatus.UNAUTHORIZED, ERROR_CODES.INVALID_CREDENTIALS, message);
  }
}

/** Access token presented to a protected route that is not valid anymore. */
export class ExpiredAccessTokenException extends AppException {
  constructor() {
    super(
      HttpStatus.UNAUTHORIZED,
      ERROR_CODES.UNAUTHORIZED,
      'The access token is invalid.',
    );
  }
}

/**
 * Refresh token that is invalid, expired, revoked, or reused after rotation.
 * Always surfaces as 401 UNAUTHORIZED without leaking which check failed.
 */
export class InvalidRefreshTokenException extends AppException {
  constructor(message = 'Invalid refresh token.') {
    super(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, message);
  }
}
