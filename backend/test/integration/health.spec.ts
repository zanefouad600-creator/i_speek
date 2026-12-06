import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import request from 'supertest';
import { REDIS_CLIENT } from '../../src/modules/auth/redis.constants.js';

describe('Health endpoint (integration)', () => {
  let container: StartedPostgreSqlContainer;
  let app: INestApplication;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine')
      .withDatabase('learnen_test')
      .withUsername('learnen')
      .withPassword('learnen_test_password')
      .start();

    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = container.getConnectionUri();

    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS_CLIENT)
      .useValue({
        connect: async () => {
          await Promise.resolve();
          return 'OK';
        },
        ping: async () => {
          await Promise.resolve();
          return 'PONG';
        },
        quit: async () => {
          await Promise.resolve();
          return 'OK';
        },
        set: async () => {
          await Promise.resolve();
          return 'OK';
        },
        get: async () => {
          await Promise.resolve();
          return null;
        },
        del: async () => {
          await Promise.resolve();
          return 0;
        },
        keys: async () => {
          await Promise.resolve();
          return [];
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await container?.stop();
  });

  it('GET /api/v1/health reports the database as up', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      details: { database: { status: 'up' } },
    });
  });

  it('returns the inbound request id in the response', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('x-request-id', 'integration-correlation-id')
      .expect(200);

    expect(response.headers['x-request-id']).toBe('integration-correlation-id');
  });
});
