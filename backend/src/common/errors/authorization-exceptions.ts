import { HttpStatus } from '@nestjs/common';
import { AppException, ERROR_CODES } from './app.exception.js';

export class UnauthorizedAccessException extends AppException {
  constructor(message = 'Authentication is required.') {
    super(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, message);
  }
}

export class AccountSuspendedException extends AppException {
  constructor() {
    super(
      HttpStatus.FORBIDDEN,
      ERROR_CODES.ACCOUNT_SUSPENDED,
      'This account has been suspended.',
    );
  }
}

export class PermissionDeniedException extends AppException {
  constructor() {
    super(
      HttpStatus.FORBIDDEN,
      ERROR_CODES.FORBIDDEN,
      'You do not have permission to perform this action.',
    );
  }
}

export class PlanUpgradeRequiredException extends AppException {
  constructor() {
    super(
      HttpStatus.FORBIDDEN,
      ERROR_CODES.PLAN_UPGRADE_REQUIRED,
      'Your current plan does not include this feature.',
    );
  }
}

export interface QuotaExceededDetails {
  limit: number;
  used: number;
  remaining: number;
  period: string;
}

export class QuotaExceededException extends AppException {
  constructor(details: QuotaExceededDetails) {
    super(
      HttpStatus.TOO_MANY_REQUESTS,
      ERROR_CODES.QUOTA_EXCEEDED,
      'The usage limit has been reached.',
      { ...details },
    );
  }
}

export class ResourceNotFoundForActorException extends AppException {
  constructor() {
    super(
      HttpStatus.NOT_FOUND,
      ERROR_CODES.RESOURCE_NOT_FOUND,
      'The requested resource was not found.',
    );
  }
}

export class LastAdminProtectedException extends AppException {
  constructor() {
    super(
      HttpStatus.CONFLICT,
      ERROR_CODES.LAST_ADMIN_PROTECTED,
      'The last active administrator cannot be demoted, suspended, or deleted.',
    );
  }
}
