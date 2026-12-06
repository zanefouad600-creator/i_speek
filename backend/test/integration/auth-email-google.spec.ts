import { execSync } from 'node:child_process';
import { ValidationPipe, UnauthorizedException } from '@nestjs/common';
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
import { EmailService } from '../../src/modules/auth/email/email.service.js';
import { GoogleAuthService } from '../../src/modules/auth/services/google-auth.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { AccountStatus } from '../../src/generated/prisma/enums.js';

interface SentMail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

const GENERIC_FORGOT_MESSAGE =
  'If an account exists for this email, password reset instructions will be sent.';

describe('Email OTP recovery, notifications & Google auth (integration)', () => {
  let pg: StartedPostgreSqlContainer;
  let redis: StartedTestContainer;
  let app: INestApplication;
  let prisma: PrismaService;

  const sentMails: SentMail[] = [];
  let emailShouldFail = false;

  const googlePayloads: Record<
    string,
    { sub: string; email: string; email_verified: boolean; name?: string }
  > = {
    'g-new': {
      sub: 'g-sub-1',
      email: 'GUser@Test.dev',
      email_verified: true,
      name: 'G User',
    },
    'g-unverified': {
      sub: 'g-sub-9',
      email: ' unverified@test.dev'.trim(),
      email_verified: false,
    },
    'g-collision': {
      sub: 'g-sub-2',
      email: 'col@test.dev',
      email_verified: true,
      name: 'Col User',
    },
    'g-mismatch': {
      sub: 'g-sub-3',
      email: 'other@test.dev',
      email_verified: true,
    },
  };

  let registerRefresh: string;
  let currentAccess: string;
  let googleUserId: string;
  let colUserId: string;
  let colAccess: string;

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
    process.env.PASSWORD_RESET_OTP_TTL_SECONDS = '600';
    process.env.PASSWORD_RESET_RESEND_COOLDOWN_SECONDS = '2';
    process.env.PASSWORD_RESET_MAX_ATTEMPTS = '3';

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

    const fakeEmail = {
      sendPasswordResetCode: async (to: string, code: string) => {
        await Promise.resolve();
        if (emailShouldFail) return false;
        sentMails.push({
          to,
          subject: 'Your LearnEN verification code',
          html: `<p>Your verification code is: ${code}</p>`,
          text: `code ${code}`,
        });
        return true;
      },
      sendPasswordChanged: async (to: string) => {
        await Promise.resolve();
        if (emailShouldFail) return false;
        sentMails.push({
          to,
          subject: 'Your LearnEN password was changed',
          html: '<p>Your password was changed.</p>',
          text: 'changed',
        });
        return true;
      },
    };

    const fakeGoogle = {
      verifyIdToken: async (idToken: string) => {
        await Promise.resolve();
        const payload = googlePayloads[idToken];
        if (!payload) {
          throw new UnauthorizedException('Invalid Google ID token.');
        }
        if (!payload.email_verified) {
          throw new UnauthorizedException('Google email is not verified.');
        }
        return {
          sub: payload.sub,
          email: payload.email.trim().toLowerCase(),
          name: payload.name,
        };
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
      .overrideProvider(EmailService)
      .useValue(fakeEmail)
      .overrideProvider(GoogleAuthService)
      .useValue(fakeGoogle)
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
  }, 300000);

  afterAll(async () => {
    await app?.close();
    await redis?.stop();
    await pg?.stop();
  });

  function extractCode(mail: SentMail): string {
    const match =
      /code is: (\d{6})/.exec(mail.html) ?? /code (\d{6})/.exec(mail.text);
    if (!match)
      throw new Error('verification code not found in captured email');
    return match[1];
  }

  it('OTP lifecycle: request, cooldown, lockout, verify, reset, session invalidation', async () => {
    const registered = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: 'otp@test.dev',
        password: 'supersecret123',
        displayName: 'Otp User',
      })
      .expect(201);
    registerRefresh = registered.body.tokens.refreshToken as string;

    // Unknown email: identical generic response, no mail.
    const unknown = await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'nobody@test.dev' })
      .expect(201);
    expect(unknown.body.message).toBe(GENERIC_FORGOT_MESSAGE);
    expect(sentMails).toHaveLength(0);

    // Known email: same response, one captured OTP mail, hashed storage.
    const known = await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'otp@test.dev' })
      .expect(201);
    expect(known.body.message).toBe(GENERIC_FORGOT_MESSAGE);
    expect(sentMails).toHaveLength(1);
    const code1 = extractCode(sentMails[0]);
    expect(code1).toMatch(/^\d{6}$/);

    const challenge1 = await prisma.passwordResetChallenge.findFirstOrThrow({
      orderBy: { createdAt: 'desc' },
    });
    expect(challenge1.codeHash).not.toBe(code1);
    expect(challenge1.status).toBe('PENDING');

    // Immediate resend is suppressed by the cooldown.
    await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'otp@test.dev' })
      .expect(201);
    expect(sentMails).toHaveLength(1);

    // Wrong codes burn attempts (max 3 in this suite), then lockout.
    const wrongCode = code1 === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/password-reset/verify-code')
        .send({ email: 'otp@test.dev', code: wrongCode })
        .expect(401);
      expect(res.body.message).toBe('Invalid or expired verification code.');
    }
    // Even the correct code is now rejected (locked).
    await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/verify-code')
      .send({ email: 'otp@test.dev', code: code1 })
      .expect(401);

    // Fresh code after lockout; previous challenge superseded.
    await request(app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'otp@test.dev' })
      .expect(201);
    expect(sentMails).toHaveLength(2);
    const code2 = extractCode(sentMails[1]);

    const verified = await request(app.getHttpServer())
      .post('/api/v1/auth/password-reset/verify-code')
      .send({ email: 'otp@test.dev', code: code2 })
      .expect(201);
    const resetToken = verified.body.resetToken as string;
    expect(verified.body.expiresIn).toBe(600);

    // Bogus token rejected; real token works exactly once.
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: 'bogus-token', newPassword: 'resetsecret999' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: resetToken, newPassword: 'resetsecret999' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ token: resetToken, newPassword: 'another-secret1' })
      .expect(401);

    // Pre-reset refresh session was revoked by the reset.
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: registerRefresh })
      .expect(401);

    // Old password dead, new password works.
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'otp@test.dev', password: 'supersecret123' })
      .expect(401);
    const relogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'otp@test.dev', password: 'resetsecret999' })
      .expect(201);
    currentAccess = relogin.body.tokens.accessToken as string;
  }, 180000);

  it('change-password sends a security notification; mail failure never rolls back', async () => {
    const before = sentMails.length;
    await request(app.getHttpServer())
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${currentAccess}`)
      .send({
        currentPassword: 'resetsecret999',
        newPassword: 'thirdsecret789',
      })
      .expect(201);
    expect(sentMails.length).toBe(before + 1);
    expect(sentMails[sentMails.length - 1].subject).toContain(
      'password was changed',
    );

    emailShouldFail = true;
    await request(app.getHttpServer())
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${currentAccess}`)
      .send({
        currentPassword: 'thirdsecret789',
        newPassword: 'fourthsecret000',
      })
      .expect(201);
    emailShouldFail = false;

    const relogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'otp@test.dev', password: 'fourthsecret000' })
      .expect(201);
    currentAccess = relogin.body.tokens.accessToken as string;
  }, 120000);

  it('google: unverified email is rejected', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: 'g-unverified' })
      .expect(401);
  }, 120000);

  it('google: new identity registers a passwordless account; repeat login reuses it', async () => {
    const first = await request(app.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: 'g-new' })
      .expect(201);
    expect(first.body.user.email).toBe('guser@test.dev');
    expect(first.body.tokens.accessToken).toBeTruthy();
    googleUserId = first.body.user.id as string;

    const row = await prisma.user.findUniqueOrThrow({
      where: { id: googleUserId },
    });
    expect(row.passwordHash).toBeNull();

    const linked = await prisma.externalAccount.findUniqueOrThrow({
      where: {
        provider_providerUserId: {
          provider: 'google',
          providerUserId: 'g-sub-1',
        },
      },
    });
    expect(linked.userId).toBe(googleUserId);

    const second = await request(app.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: 'g-new' })
      .expect(201);
    expect(second.body.user.id).toBe(googleUserId);

    // Password login is impossible for a Google-only account.
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'guser@test.dev', password: 'whatever123' })
      .expect(401);
  }, 120000);

  it('google: email collision never auto-links; explicit link flow works', async () => {
    const registered = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email: 'col@test.dev', password: 'supersecret123' })
      .expect(201);
    colUserId = registered.body.user.id as string;
    colAccess = registered.body.tokens.accessToken as string;

    // Collision with the password account: refused, guidance to link.
    const collision = await request(app.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: 'g-collision' })
      .expect(409);
    expect(collision.body.code).toBe('CONFLICT');

    // Mismatched-email link attempt is forbidden.
    await request(app.getHttpServer())
      .post('/api/v1/auth/google/link')
      .set('Authorization', `Bearer ${colAccess}`)
      .send({ idToken: 'g-mismatch' })
      .expect(403);

    // Authenticated + matching verified email links securely.
    const linked = await request(app.getHttpServer())
      .post('/api/v1/auth/google/link')
      .set('Authorization', `Bearer ${colAccess}`)
      .send({ idToken: 'g-collision' })
      .expect(201);
    expect(linked.body).toMatchObject({ linked: true, provider: 'google' });

    // The Google token now signs into the same LearnEN account.
    const viaGoogle = await request(app.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: 'g-collision' })
      .expect(201);
    expect(viaGoogle.body.user.id).toBe(colUserId);

    // LearnEN logout kills the Google-issued LearnEN session.
    const gRefresh = viaGoogle.body.tokens.refreshToken as string;
    const gAccess = viaGoogle.body.tokens.accessToken as string;
    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${gAccess}`)
      .send({ refreshToken: gRefresh })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: gRefresh })
      .expect(401);
  }, 120000);

  it('google: suspended accounts receive no tokens', async () => {
    await prisma.user.update({
      where: { id: googleUserId },
      data: { status: AccountStatus.SUSPENDED },
    });
    // The google route is throttled 5/min and earlier tests consumed the
    // window; retry through 429s until the window resets, then assert 403.
    let status = 0;
    let body: { code?: string } = {};
    for (let attempt = 0; attempt < 10; attempt++) {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/google')
        .send({ idToken: 'g-new' });
      status = res.status;
      body = res.body as { code?: string };
      if (status !== 429) break;
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }
    expect(status).toBe(403);
    expect(body.code).toBe('ACCOUNT_SUSPENDED');
  }, 180000);
});
