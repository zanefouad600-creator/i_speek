import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, from, mergeMap, throwError, type Observable } from 'rxjs';
import { RouteSecurityService } from '../authorization/route-security.service.js';
import { UsageService } from '../../modules/usage/usage.service.js';
import type { AuthenticatedUser } from '../types/authenticated-user.js';

/**
 * Reserves quota immediately before the protected handler and releases it if
 * the handler fails. The database conditional update is the concurrency
 * authority, so two requests can never over-consume even if both passed the
 * non-authoritative guard check.
 */
@Injectable()
export class QuotaConsumptionInterceptor implements NestInterceptor {
  private readonly logger = new Logger(QuotaConsumptionInterceptor.name);

  constructor(
    private readonly routeSecurity: RouteSecurityService,
    private readonly usage: UsageService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const metadata = this.routeSecurity.resolve(
      context.getHandler(),
      context.getClass(),
    );
    const quota = metadata.quota;
    if (!quota) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
    }>();
    if (!request.user) {
      return next.handle();
    }

    const userId = request.user.id;
    const reservation = await this.usage.reserve(
      userId,
      quota.key,
      quota.amount,
    );

    return next
      .handle()
      .pipe(
        catchError((error: unknown) =>
          from(this.release(userId, reservation)).pipe(
            mergeMap(() => throwError(() => error)),
          ),
        ),
      );
  }

  private async release(
    userId: string,
    reservation: Awaited<ReturnType<UsageService['reserve']>>,
  ): Promise<void> {
    try {
      await this.usage.release(userId, reservation);
    } catch (error) {
      // Never replace the handler's error with a cleanup failure.
      this.logger.warn(
        `Failed to release quota reservation: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
