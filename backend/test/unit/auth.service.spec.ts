import { AccountSuspendedException } from '../../src/common/errors/authorization-exceptions.js';
import { InvalidCredentialsException } from '../../src/common/errors/auth-exceptions.js';
import {
  AuthService,
  type AuthTokens,
} from '../../src/modules/auth/auth.service.js';
import type { PasswordService } from '../../src/modules/auth/services/password.service.js';
import type { TokenService } from '../../src/modules/auth/services/token.service.js';
import type { RefreshTokenService } from '../../src/modules/auth/services/refresh-token.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { UsersService } from '../../src/modules/users/users.service.js';
import type { EmailService } from '../../src/modules/auth/email/email.service.js';
import type { GoogleAuthService } from '../../src/modules/auth/services/google-auth.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { AccountStatus } from '../../src/generated/prisma/enums.js';
import { ConfigService } from '@nestjs/config';

describe('AuthService', () => {
  let service: AuthService;

  const userId = '11111111-1111-1111-1111-111111111111';

  const activeUser = {
    id: userId,
    email: 'user@example.com',
    displayName: null,
    roleId: '22222222-2222-2222-2222-222222222222',
    passwordHash: 'argon-hash',
    status: AccountStatus.ACTIVE,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const hashCalls: string[] = [];
  const verifyCalls: Array<[string, string]> = [];
  const createUserCalls: Array<{ dto: unknown; actorId: string | null }> = [];

  let findUniqueResult: unknown;
  let verifyResult = true;
  let revokeResult = true;
  let revokeAllCalls = 0;

  const passwordService = {
    hash: async (password: string) => {
      hashCalls.push(password);
      await Promise.resolve();
      return `hashed:${password}`;
    },
    verify: async (password: string, hash: string) => {
      verifyCalls.push([password, hash]);
      await Promise.resolve();
      return verifyResult;
    },
    needsRehash: () => false,
  } as unknown as PasswordService;

  const tokenService = {
    verifyAccessToken: async () => {
      await Promise.resolve();
      return { sub: userId, jti: 'jti', iat: 1, exp: 2 };
    },
    verifyRefreshToken: async () => {
      await Promise.resolve();
      return {
        sub: userId,
        jti: 'new-jti',
        tokenUse: 'refresh' as const,
        iat: 1,
        exp: 2,
      };
    },
  } as unknown as TokenService;

  const refreshTokenService = {
    issueTokensForUser: async (id: string) => {
      await Promise.resolve();
      return {
        refreshToken: 'refresh-token',
        accessToken: `access-token-${id}`,
        expiresIn: 900,
        tokenType: 'Bearer' as const,
      };
    },
    validateAndRotate: async () => {
      await Promise.resolve();
      return {
        refreshToken: 'new-refresh-token',
        accessToken: 'new-access-token',
        expiresIn: 900,
        tokenType: 'Bearer' as const,
      };
    },
    revoke: async () => {
      await Promise.resolve();
      return revokeResult;
    },
    revokeAllForUser: async () => {
      await Promise.resolve();
      revokeAllCalls++;
      return undefined;
    },
  } as unknown as RefreshTokenService;

  const auditService = {
    record: async () => {
      await Promise.resolve();
    },
  } as unknown as AuditService;

  const usersService = {
    createUser: async (dto: unknown, actorId: string | null) => {
      createUserCalls.push({ dto, actorId });
      await Promise.resolve();
      return { ...activeUser };
    },
  } as unknown as UsersService;

  const emailService = {
    sendPasswordResetCode: async () => {
      await Promise.resolve();
      return true;
    },
    sendPasswordChanged: async () => {
      await Promise.resolve();
      return true;
    },
  } as unknown as EmailService;

  const googleService = {
    verifyIdToken: async () => {
      await Promise.resolve();
      return { sub: 'google-sub', email: 'user@example.com' };
    },
  } as unknown as GoogleAuthService;

  const prismaService = {
    user: {
      findUnique: async () => {
        await Promise.resolve();
        return findUniqueResult;
      },
      update: async () => {
        await Promise.resolve();
        return { ...activeUser };
      },
    },
  } as unknown as PrismaService;

  beforeEach(() => {
    hashCalls.length = 0;
    verifyCalls.length = 0;
    createUserCalls.length = 0;
    verifyResult = true;
    revokeResult = true;
    revokeAllCalls = 0;
    findUniqueResult = activeUser;

    service = new AuthService(
      prismaService,
      passwordService,
      tokenService,
      refreshTokenService,
      auditService,
      usersService,
      new ConfigService(),
      emailService,
      googleService,
    );
  });

  describe('register', () => {
    it('creates a USER account with a hashed password and issues tokens', async () => {
      const result = await service.register({
        email: 'User@Example.com',
        password: 'supersecret123',
        displayName: 'Zane',
      });

      expect(hashCalls).toEqual(['supersecret123']);
      expect(createUserCalls).toHaveLength(1);
      expect(createUserCalls[0]?.actorId).toBeNull();
      expect((createUserCalls[0]?.dto as { roleName?: string })?.roleName).toBe(
        'USER',
      );
      expect(result.tokens.accessToken).toBe(
        'access-token-11111111-1111-1111-1111-111111111111',
      );
      expect(result.tokens.refreshToken).toBe('refresh-token');
      expect(result.tokens.tokenType).toBe('Bearer');
      expect(result.tokens.expiresIn).toBe(900);
    });
  });

  describe('login', () => {
    it('rejects unknown emails with INVALID_CREDENTIALS', async () => {
      findUniqueResult = null;

      await expect(
        service.login({
          email: 'unknown@example.com',
          password: 'supersecret123',
        }),
      ).rejects.toBeInstanceOf(InvalidCredentialsException);
    });

    it('rejects a wrong password with INVALID_CREDENTIALS', async () => {
      verifyResult = false;

      await expect(
        service.login({
          email: 'user@example.com',
          password: 'wrong-password',
        }),
      ).rejects.toBeInstanceOf(InvalidCredentialsException);
      expect(verifyCalls).toEqual([['wrong-password', 'argon-hash']]);
    });

    it('issues tokens for an active user', async () => {
      const result = await service.login({
        email: 'user@example.com',
        password: 'supersecret123',
      });

      expect(verifyCalls).toEqual([['supersecret123', 'argon-hash']]);
      const tokens: AuthTokens = result.tokens;
      expect(tokens.accessToken).toBe(
        'access-token-11111111-1111-1111-1111-111111111111',
      );
      expect(tokens.refreshToken).toBe('refresh-token');
    });

    it('rejects a suspended account with ACCOUNT_SUSPENDED', async () => {
      findUniqueResult = { ...activeUser, status: AccountStatus.SUSPENDED };

      await expect(
        service.login({
          email: 'user@example.com',
          password: 'supersecret123',
        }),
      ).rejects.toBeInstanceOf(AccountSuspendedException);
    });
  });

  describe('refresh', () => {
    it('rotates the refresh token and returns a new session', async () => {
      const result = await service.refresh({
        refreshToken: 'refresh-token',
      });

      expect(result.tokens.accessToken).toBe('new-access-token');
      expect(result.tokens.refreshToken).toBe('new-refresh-token');
    });
  });

  describe('logout', () => {
    it('succeeds when the refresh record was already revoked (idempotent)', async () => {
      revokeResult = false;

      await expect(
        service.logout(userId, 'refresh-token'),
      ).resolves.toBeUndefined();
    });

    it('succeeds on first logout', async () => {
      revokeResult = true;

      await expect(
        service.logout(userId, 'refresh-token'),
      ).resolves.toBeUndefined();
    });
  });

  describe('changePassword', () => {
    it('rejects a wrong current password', async () => {
      verifyResult = false;

      await expect(
        service.changePassword(userId, {
          currentPassword: 'wrong-password',
          newPassword: 'brandnewsecret1',
        }),
      ).rejects.toThrow('Current password is incorrect.');
      expect(revokeAllCalls).toBe(0);
    });

    it('rotates the password and revokes all sessions on success', async () => {
      verifyResult = true;

      await service.changePassword(userId, {
        currentPassword: 'supersecret123',
        newPassword: 'brandnewsecret1',
      });

      expect(verifyCalls).toEqual([['supersecret123', 'argon-hash']]);
      expect(hashCalls).toEqual(['brandnewsecret1']);
      expect(revokeAllCalls).toBe(1);
    });
  });
});
