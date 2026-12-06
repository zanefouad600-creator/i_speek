import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  AppException,
  ERROR_CODES,
  type AppExceptionBody,
  type ErrorCode,
} from '../errors/app.exception.js';

interface ErrorResponseBody {
  statusCode: number;
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
  timestamp: string;
  path: string;
  requestId?: string;
}

/**
 * Normalizes every error into the public API contract:
 * `{ statusCode, code, message, details?, timestamp, path, requestId? }`.
 *
 * Unknown exceptions never leak internal messages. Validation errors are
 * converted from Nest's ValidationPipe shape into VALIDATION_ERROR details.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request & { id?: string }>();

    const normalized = this.normalize(exception);

    if (normalized.statusCode >= 500) {
      this.logger.error(
        `Unhandled exception on ${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    const body: ErrorResponseBody = {
      statusCode: normalized.statusCode,
      code: normalized.code,
      message: normalized.message,
      ...(normalized.details ? { details: normalized.details } : {}),
      timestamp: new Date().toISOString(),
      path: request.url,
      ...(request.id ? { requestId: request.id } : {}),
    };

    response.status(normalized.statusCode).json(body);
  }

  private normalize(exception: unknown): {
    statusCode: number;
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  } {
    if (exception instanceof AppException) {
      const body = exception.getResponse() as AppExceptionBody;
      return {
        statusCode: exception.getStatus(),
        code: body.code,
        message: body.message,
        ...(body.details ? { details: body.details } : {}),
      };
    }

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (statusCode === 400) {
        const validationMessages =
          typeof exceptionResponse === 'object' &&
          exceptionResponse !== null &&
          'message' in exceptionResponse
            ? exceptionResponse.message
            : exception.message;

        return {
          statusCode,
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'The request payload is invalid.',
          details: {
            errors: Array.isArray(validationMessages)
              ? validationMessages
              : [String(validationMessages)],
          },
        };
      }

      return {
        statusCode,
        code: this.mapStatus(statusCode),
        message:
          statusCode >= 500
            ? 'An unexpected error occurred.'
            : exception.message,
      };
    }

    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ERROR_CODES.INTERNAL_ERROR,
      message: 'An unexpected error occurred.',
    };
  }

  private mapStatus(statusCode: number): ErrorCode {
    switch (statusCode) {
      case 401:
        return ERROR_CODES.UNAUTHORIZED;
      case 403:
        return ERROR_CODES.FORBIDDEN;
      case 404:
        return ERROR_CODES.RESOURCE_NOT_FOUND;
      case 429:
        return ERROR_CODES.RATE_LIMITED;
      case 409:
        return ERROR_CODES.CONFLICT;
      default:
        return statusCode >= 500
          ? ERROR_CODES.INTERNAL_ERROR
          : ERROR_CODES.VALIDATION_ERROR;
    }
  }
}
