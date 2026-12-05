import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from '../generated/prisma/client.js';

/**
 * Owns the PostgreSQL connection pool and the generated Prisma Client.
 *
 * Prisma 7 always talks to PostgreSQL through a driver adapter. Passing an
 * explicit `pg.Pool` keeps pool sizing and timeouts under application control.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: pg.Pool;

  constructor(config: ConfigService) {
    const pool = new pg.Pool({
      connectionString: config.getOrThrow<string>('DATABASE_URL'),
      max: config.get<number>('DB_POOL_MAX', 10),
      connectionTimeoutMillis: config.get<number>(
        'DB_CONNECTION_TIMEOUT_MS',
        5000,
      ),
      idleTimeoutMillis: config.get<number>('DB_IDLE_TIMEOUT_MS', 30000),
    });

    super({ adapter: new PrismaPg(pool) });
    this.pool = pool;
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    await this.pool.end();
  }
}
