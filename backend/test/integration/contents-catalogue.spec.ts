import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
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
import { TokenService } from '../../src/modules/auth/services/token.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import {
  AccountStatus,
  ContentStatus,
  ContentVersionStatus,
} from '../../src/generated/prisma/enums.js';

describe('GET /contents catalogue (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let app: INestApplication;
  let prisma: PrismaService;

  const tokens: Record<string, string> = {};
  let contentA: string;
  let contentB: string;
  let contentC: string;
  let contentD: string;

  async function makeUser(email: string, roleName: string): Promise<string> {
    const role = await prisma.role.findUniqueOrThrow({
      where: { name: roleName },
    });
    const user = await prisma.user.create({
      data: { email, passwordHash: 'unused-in-this-suite', roleId: role.id },
    });
    const tokenService = app.get(TokenService);
    tokens[email] = await tokenService.signAccessToken({
      sub: user.id,
      jti: randomUUID(),
    });
    return user.id;
  }

  async function makeContent(input: {
    title: string;
    creatorId: string;
    createdAt: Date;
    publishedPageCount?: number;
    extraVersionPageCount?: number;
  }): Promise<string> {
    const content = await prisma.content.create({
      data: {
        title: input.title,
        status:
          input.publishedPageCount !== undefined
            ? ContentStatus.READY
            : ContentStatus.PROCESSING,
        createdById: input.creatorId,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      },
    });
    let versionNumber = 0;
    const createVersion = async (
      pageCount: number,
      status: ContentVersionStatus,
    ): Promise<string> => {
      versionNumber += 1;
      const version = await prisma.contentVersion.create({
        data: {
          contentId: content.id,
          versionNumber,
          status,
          originalKey: `contents/${content.id}/versions/${versionNumber}/original.txt`,
          fileType: 'txt',
          mimeType: 'text/plain',
          sizeBytes: 100,
          checksumSha256: 'x',
          pageCount,
          completedPageCount:
            status === ContentVersionStatus.READY ? pageCount : 0,
        },
      });
      return version.id;
    };

    if (input.publishedPageCount !== undefined) {
      const publishedId = await createVersion(
        input.publishedPageCount,
        ContentVersionStatus.READY,
      );
      await prisma.content.update({
        where: { id: content.id },
        data: { publishedVersionId: publishedId },
      });
    }
    if (input.extraVersionPageCount !== undefined) {
      await createVersion(
        input.extraVersionPageCount,
        ContentVersionStatus.PROCESSING,
      );
    }
    return content.id;
  }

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
    process.env.EMAIL_ENABLED = 'false';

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

    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const readerId = await makeUser('reader@test.dev', 'USER');
    const ownerId = await makeUser('owner@test.dev', 'USER');
    const adminId = await makeUser('admin@test.dev', 'ADMIN');
    await makeUser('outsider@test.dev', 'USER');
    const suspendedId = await makeUser('suspended@test.dev', 'USER');
    await prisma.user.update({
      where: { id: suspendedId },
      data: { status: AccountStatus.SUSPENDED },
    });
    void readerId;

    contentA = await makeContent({
      title: 'Alpha published',
      creatorId: ownerId,
      createdAt: new Date(now - 2 * day),
      publishedPageCount: 12,
      extraVersionPageCount: 99,
    });
    contentB = await makeContent({
      title: 'Beta published',
      creatorId: adminId,
      createdAt: new Date(now - 1 * day),
      publishedPageCount: 3,
    });
    contentC = await makeContent({
      title: 'Gamma draft',
      creatorId: ownerId,
      createdAt: new Date(now - 3 * day),
      extraVersionPageCount: 5,
    });
    contentD = await makeContent({
      title: 'Delta admin draft',
      creatorId: adminId,
      createdAt: new Date(now - 4 * day),
      extraVersionPageCount: 7,
    });
  }, 300000);

  afterAll(async () => {
    await app?.close();
    await redis?.stop();
    await pg?.stop();
  });

  const get = (token?: string) => {
    let req = request(app.getHttpServer()).get('/api/v1/contents');
    if (token) req = req.set('Authorization', `Bearer ${token}`);
    return req;
  };

  it('requires authentication', async () => {
    await get().expect(401);
  });

  it('reader sees only published contents, newest first, with published page counts', async () => {
    const res = await get(tokens['reader@test.dev']).expect(200);
    expect(res.body.total).toBe(2);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([
      contentB,
      contentA,
    ]);
    const alpha = res.body.items.find((i: { id: string }) => i.id === contentA);
    // Page count comes from the PUBLISHED version (12), not the newer
    // unpublished v2 the fixture created with 99 pages.
    expect(alpha.publishedVersion.pageCount).toBe(12);
    expect(alpha.publishedVersion.status).toBe('READY');
    expect(alpha).not.toHaveProperty('latestVersion');
    const ids = res.body.items.map((i: { id: string }) => i.id);
    expect(ids).not.toContain(contentC);
    expect(ids).not.toContain(contentD);
  });

  it('paginates deterministically', async () => {
    const page1 = await get(tokens['reader@test.dev'])
      .query({ page: 1, size: 1 })
      .expect(200);
    expect(page1.body.items.map((i: { id: string }) => i.id)).toEqual([
      contentB,
    ]);
    expect(page1.body.total).toBe(2);

    const page2 = await get(tokens['reader@test.dev'])
      .query({ page: 2, size: 1 })
      .expect(200);
    expect(page2.body.items.map((i: { id: string }) => i.id)).toEqual([
      contentA,
    ]);

    const page3 = await get(tokens['reader@test.dev'])
      .query({ page: 3, size: 1 })
      .expect(200);
    expect(page3.body.items).toEqual([]);
    expect(page3.body.total).toBe(2);
  });

  it('rejects invalid pagination with 400', async () => {
    const queries = [{ page: 0 }, { size: 0 }, { size: 101 }, { page: 'abc' }];
    for (const query of queries) {
      const res = await get(tokens['reader@test.dev']).query(query).expect(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('owner also sees their own unpublished content with latestVersion', async () => {
    const res = await get(tokens['owner@test.dev']).expect(200);
    expect(res.body.total).toBe(3);
    const gamma = res.body.items.find((i: { id: string }) => i.id === contentC);
    expect(gamma.publishedVersion).toBeNull();
    expect(gamma.latestVersion.status).toBe('PROCESSING');
    expect(gamma.latestVersion.pageCount).toBe(5);
    // But not the admin's draft.
    expect(res.body.items.map((i: { id: string }) => i.id)).not.toContain(
      contentD,
    );
  });

  it('admin sees every content', async () => {
    const res = await get(tokens['admin@test.dev']).expect(200);
    expect(res.body.total).toBe(4);
    const ids = res.body.items.map((i: { id: string }) => i.id);
    expect(ids).toContain(contentD);
  });

  it('user with no owned content sees only the published catalogue', async () => {
    const res = await get(tokens['outsider@test.dev']).expect(200);
    expect(res.body.total).toBe(2);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([
      contentB,
      contentA,
    ]);
    expect(res.body.page).toBe(1);
    expect(res.body.size).toBe(20);
  });

  it('suspended users are rejected with 403 ACCOUNT_SUSPENDED', async () => {
    const res = await get(tokens['suspended@test.dev']).expect(403);
    expect(res.body.code).toBe('ACCOUNT_SUSPENDED');
  });
});
