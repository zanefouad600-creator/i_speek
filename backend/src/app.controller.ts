import {
  Controller,
  Get,
  Inject,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  type HealthCheckResult,
} from '@nestjs/terminus';
import { Public } from './common/decorators/public.decorator.js';
import { PrismaService } from './prisma/prisma.service.js';
import { RedisService } from './modules/auth/services/redis.service.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from './modules/contents/storage/storage.service.js';

@ApiTags('health')
@Public()
@Controller()
export class AppController {
  private readonly logger = new Logger(AppController.name);

  constructor(
    private readonly health: HealthCheckService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  /**
   * Legacy liveness/readiness probe kept for existing clients: it confirms the
   * process is up and PostgreSQL answers. Prefer `/health/live` for liveness
   * and `/health/ready` for deployment readiness gates.
   */
  @Get('health')
  @HealthCheck()
  @ApiOkResponse({ description: 'Service and database are reachable.' })
  check(): Promise<HealthCheckResult> {
    return this.health.check([
      async () => {
        await this.prisma.$queryRaw`SELECT 1`;
        return { database: { status: 'up' as const } };
      },
    ]);
  }

  /**
   * Liveness: the process is running and the event loop responds. This never
   * touches dependencies, so an unhealthy dependency does not cause the
   * orchestrator to kill a container that is otherwise able to recover.
   */
  @Get('health/live')
  @ApiOkResponse({ description: 'The process is alive.' })
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /**
   * Readiness: every dependency required to serve the API is reachable
   * (PostgreSQL, Redis, object storage). Details stay in the server logs; the
   * public response only states whether the service is ready, so internal
   * infrastructure layout is not disclosed.
   */
  @Get('health/ready')
  @ApiOkResponse({ description: 'All dependencies are reachable.' })
  @ApiServiceUnavailableResponse({
    description: 'At least one dependency is down.',
  })
  async ready(): Promise<{ status: 'ok' }> {
    const checks: Array<{ name: string; run: () => Promise<void> }> = [
      {
        name: 'database',
        run: async () => {
          await this.prisma.$queryRaw`SELECT 1`;
        },
      },
      {
        name: 'redis',
        run: async () => {
          if (!(await this.redis.ping())) {
            throw new Error('Redis did not answer PING');
          }
        },
      },
      {
        name: 'storage',
        run: async () => {
          await this.storage.ensureBucket();
        },
      },
    ];

    const failed: string[] = [];
    for (const check of checks) {
      try {
        await check.run();
      } catch (error) {
        failed.push(check.name);
        this.logger.warn(
          `Readiness check "${check.name}" failed: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }

    if (failed.length > 0) {
      // Thrown as a 503; ApiExceptionFilter replaces the message with a
      // generic one so dependency names never reach the client.
      throw new ServiceUnavailableException('Service is not ready.');
    }

    return { status: 'ok' };
  }
}
