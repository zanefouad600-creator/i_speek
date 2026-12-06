import { execSync } from 'node:child_process';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import request from 'supertest';
import { REDIS_CLIENT } from '../../src/modules/auth/redis.constants.js';
import { STORAGE_SERVICE } from '../../src/modules/contents/storage/storage.service.js';
import { AUDIO_SYNTHESIS_PROVIDER } from '../../src/modules/contents/providers/audio-synthesis.provider.js';
import { ALIGNMENT_PROVIDER } from '../../src/modules/contents/providers/alignment.provider.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

interface Tokens {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
}

function expectNoPasswordHash(body: unknown): void {
  expect(JSON.stringify(body)).not.toContain('passwordHash');
}

describe('User privacy & auth security (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let app: INestApplication;
  let prisma: PrismaService;

  let userId: string;
  let accessToken: string;
  let refreshToken: string;
  let rotatedRefresh: string;
  let secondSession: Tokens;

  const password = 'supersecret123';
  const newPassword = 'brandnewsecret456';

  beforeAll(async () => {
    pg = await new PostgreSqlContainer('postgres:18-alpine')
      .withDatabase('learnen_test')
      .withUsername('learnen')
      .withPassword('learnen_test_password')
      .start();
    redis = await new GenericContainer('redis:8-alpine')
      .withExposedPorts(6379)
      .start();

    const databaseUrl = pg.getConnectionUri();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = databaseUrl;
    process.env.REDIS_HOST = redis.getHost();
    process.env.REDIS_PORT = String(redis.getMappedPort(6379));
    process.env.REDIS_PASSWORD = '';
    process.env.CONTENT_OUTBOX_INTERVAL_MS = '60000';
    process.env.CONTENT_RECOVERY_INTERVAL_MS = '60000';

    const rootDir = new URL('../..', import.meta.url).pathname.replace(
      /^\//,
      '',
    );
    execSync('pnpm exec prisma migrate deploy', {
      cwd: rootDir,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    execSync('node prisma/seed.mjs', {
      cwd: rootDir,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });

    // In-memory stand-in for the auth Redis client (refresh/reset tokens).
    const store = new Map<string, string>();
    const fakeRedisClient = {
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
      set: async (key: string, value: string) => {
        await Promise.resolve();
        store.set(key, value);
        return 'OK';
      },
      get: async (key: string) => {
        await Promise.resolve();
        return store.get(key) ?? null;
      },
      del: async (key: string) => {
        await Promise.resolve();
        return store.delete(key) ? 1 : 0;
      },
      keys: async (pattern: string) => {
        await Promise.resolve();
        const prefix = pattern.replace(/\*$/, '');
        return [...store.keys()].filter((k) => k.startsWith(prefix));
      },
    };

    const fakeStorage = {
      put: async (key: string, data: Buffer) => {
        await Promise.resolve();
        return { key, sizeBytes: data.length, checksumSha256: 'x' };
      },
      getBuffer: async () => {
        await Promise.resolve();
        throw new Error('not used in this suite');
      },
      getStream: async () => {
        await Promise.resolve();
        throw new Error('not used in this suite');
      },
      delete: async () => {
        await Promise.resolve();
      },
      exists: async () => {
        await Promise.resolve();
        return false;
      },
      head: async () => {
        await Promise.resolve();
        return null;
      },
      signedUrl: async (key: string) => {
        await Promise.resolve();
        return `inmemory://${key}`;
      },
      ensureBucket: async () => {
        await Promise.resolve();
        return undefined;
      },
    };

    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS_CLIENT)
      .useValue(fakeRedisClient)
      .overrideProvider(STORAGE_SERVICE)
      .useValue(fakeStorage)
      .overrideProvider(AUDIO_SYNTHESIS_PROVIDER)
      .useValue({
        provider: 'fake-tts',
        model: 'fake-1',
        synthesize: async () => {
          await Promise.resolve();
          throw new Error('not used in this suite');
        },
      })
      .overrideProvider(ALIGNMENT_PROVIDER)
      .useValue({
        provider: 'fake-align',
        align: async () => {
          await Promise.resolve();
          throw new Error('not used in this suite');
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    // Mirror main.ts so DTO validation (e.g. mandatory currentPassword)
    // is exercised exactly as in production.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    prisma = app.get(PrismaService);
  }, 300000);

  afterAll(async () => {
    await app?.close();
    await redis?.stop();
    await pg?.stop();
  });

  it('register + profile endpoints never expose passwordHash', async () => {
    const registered = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: 'Privacy@Test.dev',
        password,
        displayName: 'Privacy User',
      })
      .expect(201);
    expectNoPasswordHash(registered.body);
    userId = registered.body.user.id as string;
    accessToken = registered.body.tokens.accessToken as string;
    refreshToken = registered.body.tokens.refreshToken as string;

    const wrongLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'privacy@test.dev', password: 'wrong-password' })
      .expect(401);
    expect(wrongLogin.body.code).toBe('INVALID_CREDENTIALS');

    const me = await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expectNoPasswordHash(me.body);
    expect(me.body.role.name).toBe('USER');
    expect(Array.isArray(me.body.subscriptions)).toBe(true);

    const authMe = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(Object.keys(authMe.body).sort()).toEqual([
      'displayName',
      'email',
      'id',
    ]);

    const patched = await request(app.getHttpServer())
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ displayName: 'Renamed User' })
      .expect(200);
    expectNoPasswordHash(patched.body);
    expect(patched.body.displayName).toBe('Renamed User');

    const byId = await request(app.getHttpServer())
      .get(`/api/v1/users/${userId}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expectNoPasswordHash(byId.body);
  }, 120000);

  it('refresh rotates, reuse revokes all sessions, logout is idempotent', async () => {
    const rotated = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken })
      .expect(201);
    expectNoPasswordHash(rotated.body);
    rotatedRefresh = rotated.body.tokens.refreshToken as string;
    accessToken = rotated.body.tokens.accessToken as string;

    // Replaying the burnt token is detected…
    const reuse = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken })
      .expect(401);
    expect(reuse.body.code).toBe('UNAUTHORIZED');

    // …and the whole session family (incl. the rotated successor) dies.
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: rotatedRefresh })
      .expect(401);

    const relogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'privacy@test.dev', password })
      .expect(201);
    secondSession = relogin.body.tokens as Tokens;

    // Idempotent logout: second call with the same (now revoked) refresh
    // token and a still-valid access token succeeds again.
    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${secondSession.accessToken}`)
      .send({ refreshToken: secondSession.refreshToken })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${secondSession.accessToken}`)
      .send({ refreshToken: secondSession.refreshToken })
      .expect(201);
  }, 120000);

  it('change-password requires the current password and rotates credentials', async () => {
    // Access token from the second session is stateless and still valid.
    const token = secondSession.accessToken;

    const missing = await request(app.getHttpServer())
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ newPassword })
      .expect(400);
    expect(missing.body.code).toBe('VALIDATION_ERROR');

    const wrong = await request(app.getHttpServer())
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'wrong-password', newPassword })
      .expect(401);
    expect(wrong.body.message).toBe('Current password is incorrect.');

    await request(app.getHttpServer())
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: password, newPassword })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'privacy@test.dev', password })
      .expect(401);

    const relogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'privacy@test.dev', password: newPassword })
      .expect(201);
    accessToken = relogin.body.tokens.accessToken as string;
  }, 120000);

  it('admin user endpoints never expose passwordHash', async () => {
    const adminRole = await prisma.role.findUniqueOrThrow({
      where: { name: 'ADMIN' },
    });
    await prisma.user.update({
      where: { id: userId },
      data: { roleId: adminRole.id },
    });

    const list = await request(app.getHttpServer())
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expectNoPasswordHash(list.body);
    expect(list.body.items.length).toBeGreaterThan(0);

    const created = await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        email: 'second@test.dev',
        passwordHash:
          '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      })
      .expect(201);
    expectNoPasswordHash(created.body);
    const createdId = created.body.id as string;

    const fetched = await request(app.getHttpServer())
      .get(`/api/v1/admin/users/${createdId}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expectNoPasswordHash(fetched.body);

    const rolePatched = await request(app.getHttpServer())
      .patch(`/api/v1/admin/users/${createdId}/role`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ roleName: 'USER' })
      .expect(200);
    expectNoPasswordHash(rolePatched.body);
  }, 120000);
});
