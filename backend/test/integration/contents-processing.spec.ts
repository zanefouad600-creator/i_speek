import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
import { StageClaimService } from '../../src/modules/contents/processing/stage-claim.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { ProcessingStageType } from '../../src/generated/prisma/enums.js';

function buildWav(durationSeconds: number): Buffer {
  const sampleRate = 24000;
  const dataBytes = Math.floor(durationSeconds * sampleRate * 2);
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'latin1');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'latin1');
  buffer.write('fmt ', 12, 'latin1');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'latin1');
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

describe('Content processing pipeline (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let adminUserId: string;

  const objects = new Map<string, Buffer>();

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
    process.env.CONTENT_OUTBOX_INTERVAL_MS = '200';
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

    const fakeStorage = {
      put: async (key: string, data: Buffer) => {
        await Promise.resolve();
        objects.set(key, data);
        return { key, sizeBytes: data.length, checksumSha256: 'sum' };
      },
      getBuffer: async (key: string) => {
        await Promise.resolve();
        const found = objects.get(key);
        if (!found) throw new Error(`missing ${key}`);
        return found;
      },
      getStream: async (key: string) => {
        await Promise.resolve();
        throw new Error(`stream not supported in fake: ${key}`);
      },
      delete: async (key: string) => {
        await Promise.resolve();
        objects.delete(key);
      },
      exists: async (key: string) => {
        await Promise.resolve();
        return objects.has(key);
      },
      head: async (key: string) => {
        await Promise.resolve();
        const found = objects.get(key);
        return found ? { sizeBytes: found.length } : null;
      },
      signedUrl: async (key: string) => {
        await Promise.resolve();
        return `inmemory://${key}?sig=test`;
      },
      ensureBucket: async () => {
        await Promise.resolve();
        return undefined;
      },
    };

    const fakeSynthesis = {
      provider: 'fake-tts',
      model: 'fake-1',
      synthesize: async (input: { text: string }) => {
        await Promise.resolve();
        const words = input.text.trim().split(/\s+/).length;
        const duration = Math.max(1, words * 0.35);
        return {
          audio: buildWav(duration),
          mimeType: 'audio/wav',
          format: 'wav',
          durationSeconds: duration,
          sampleRate: 24000,
        };
      },
    };

    const fakeAlignment = {
      provider: 'fake-align',
      align: async (input: { text: string }) => {
        await Promise.resolve();
        const words = input.text.trim().split(/\s+/);
        return {
          words: words.map((word: string, i: number) => ({
            word,
            start: i * 0.3,
            end: i * 0.3 + 0.2,
          })),
          durationSeconds: Math.max(1, words.length * 0.35),
        };
      },
    };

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
      .overrideProvider(STORAGE_SERVICE)
      .useValue(fakeStorage)
      .overrideProvider(AUDIO_SYNTHESIS_PROVIDER)
      .useValue(fakeSynthesis)
      .overrideProvider(ALIGNMENT_PROVIDER)
      .useValue(fakeAlignment)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    prisma = app.get(PrismaService);

    const role = await prisma.role.create({
      data: { name: 'ADMIN', description: 'test admin' },
    });
    for (const key of ['contents:upload', 'contents:read', 'contents:manage']) {
      const permission = await prisma.permission.create({ data: { key } });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
    const user = await prisma.user.create({
      data: {
        email: 'admin@test.dev',
        passwordHash: 'unused',
        displayName: 'Admin',
        roleId: role.id,
      },
    });
    adminUserId = user.id;
    const tokens = app.get(TokenService);
    adminToken = await tokens.signAccessToken({
      sub: user.id,
      jti: randomUUID(),
    });
  }, 300000);

  afterAll(async () => {
    await app?.close();
    await redis?.stop();
    await pg?.stop();
  });

  it('processes an uploaded TXT end-to-end and publishes the version', async () => {
    const text =
      'Hello brave new world. Learning English is fun and rewarding every single day.';
    const upload = await request(app.getHttpServer())
      .post('/api/v1/contents')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('title', 'Greeting Lesson')
      .attach('file', Buffer.from(text, 'utf8'), {
        filename: 'greeting.txt',
        contentType: 'text/plain',
      })
      .expect(202);

    const contentId = upload.body.id as string;
    expect(contentId).toBeTruthy();

    // Original stored privately via the storage abstraction.
    const storedKeys = [...objects.keys()];
    expect(storedKeys.some((k) => k.includes('/original.txt'))).toBe(true);

    let publishedVersionId: string | null = null;
    for (let i = 0; i < 90 && !publishedVersionId; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const content = await prisma.content.findUnique({
        where: { id: contentId },
        select: { publishedVersionId: true },
      });
      publishedVersionId = content?.publishedVersionId ?? null;
    }
    expect(publishedVersionId).toBeTruthy();

    const detail = await request(app.getHttpServer())
      .get(`/api/v1/contents/${contentId}/pages/1`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(detail.body.text).toContain('Hello brave new world');
    expect(detail.body.audio.url).toContain('inmemory://');
    expect(detail.body.alignment.words.length).toBeGreaterThan(3);
    expect(detail.body.alignment.words[0].word).toBe('Hello');
  }, 180000);

  it('allows exactly one concurrent stage claim and fences stale leases', async () => {
    const content = await prisma.content.create({
      data: { title: 'Claim test', createdById: adminUserId },
    });
    const version = await prisma.contentVersion.create({
      data: {
        contentId: content.id,
        versionNumber: 1,
        originalKey: 'contents/x/original.txt',
        fileType: 'txt',
        mimeType: 'text/plain',
        sizeBytes: 10,
        checksumSha256: 'x',
      },
    });
    const page = await prisma.contentPage.create({
      data: {
        versionId: version.id,
        pageNumber: 1,
        text: 'Claim me please right now',
        charCount: 25,
        wordCount: 5,
      },
    });
    const stage = await prisma.pageProcessingStage.create({
      data: { pageId: page.id, type: ProcessingStageType.AUDIO_SYNTHESIS },
    });

    const claims = app.get(StageClaimService);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        claims.claimStage({
          stageId: stage.id,
          stageType: ProcessingStageType.AUDIO_SYNTHESIS,
          workerId: `w-${i}`,
        }),
      ),
    );
    const winners = results.filter((r) => r !== null);
    expect(winners).toHaveLength(1);
    const first = winners[0];

    // Expire the lease; a second claim must win with a different token.
    await prisma.pageProcessingStage.update({
      where: { id: stage.id },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    });
    const second = await claims.claimStage({
      stageId: stage.id,
      stageType: ProcessingStageType.AUDIO_SYNTHESIS,
      workerId: 'w-new',
    });
    expect(second).not.toBeNull();
    expect(second!.leaseToken).not.toBe(first.leaseToken);

    // The stale worker can no longer complete the stage.
    const staleCompleted = await prisma.$transaction((tx) =>
      claims.completeStage(tx, stage.id, first.leaseToken),
    );
    expect(staleCompleted).toBe(false);
    const freshCompleted = await prisma.$transaction((tx) =>
      claims.completeStage(tx, stage.id, second!.leaseToken),
    );
    expect(freshCompleted).toBe(true);
  }, 120000);
});
