import { HttpException, type HttpStatus } from '@nestjs/common';

export const ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  FORBIDDEN: 'FORBIDDEN',
  PLAN_UPGRADE_REQUIRED: 'PLAN_UPGRADE_REQUIRED',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  CONFLICT: 'CONFLICT',
  LAST_ADMIN_PROTECTED: 'LAST_ADMIN_PROTECTED',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface AppExceptionBody {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

/** Base exception carrying the machine-readable code returned to clients. */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super({ code, message, details } satisfies AppExceptionBody, status);
  }
}
