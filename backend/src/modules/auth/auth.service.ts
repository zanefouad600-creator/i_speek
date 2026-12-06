import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createHash,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { AuthForgotPasswordDto } from './dto/auth-forgot-password.dto.js';
import { AuthLoginDto } from './dto/auth-login.dto.js';
import { AuthRefreshDto } from './dto/auth-refresh.dto.js';
import { AuthRegisterDto } from './dto/auth-register.dto.js';
import { AuthResetPasswordDto } from './dto/auth-reset-password.dto.js';
import { AuthChangePasswordDto } from './dto/auth-change-password.dto.js';
import { AuthVerifyResetCodeDto } from './dto/auth-verify-reset-code.dto.js';
import { PasswordResetChallengeStatus } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  AccountSuspendedException,
  UnauthorizedAccessException,
} from '../../common/errors/authorization-exceptions.js';
import { InvalidCredentialsException } from '../../common/errors/auth-exceptions.js';
import { PasswordService } from './services/password.service.js';
import { TokenService } from './services/token.service.js';
import { EmailService } from './email/email.service.js';
import { GoogleAuthService } from './services/google-auth.service.js';
import { RefreshTokenService } from './services/refresh-token.service.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditService } from '../audit/audit.service.js';
import { UsersService } from '../users/users.service.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export interface SafeUserResponse {
  id: string;
  email: string;
  displayName?: string;
}

/**
 * Valid Argon2id hash (same parameters as PasswordService) used to spend
 * equivalent verification time when a login email does not exist or has
 * no password, blunting user-enumeration timing side channels.
 */
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$v69UwirGwVF7s1LiYNAAIg$eiEOQryt+hIXPADM6q93nzs6HHIihuWDQG8uzmgZ5S0';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly password: PasswordService,
    private readonly token: TokenService,
    private readonly refreshToken: RefreshTokenService,
    private readonly audit: AuditService,
    private readonly users: UsersService,
    private readonly configService: ConfigService,
    private readonly email: EmailService,
    private readonly google: GoogleAuthService,
  ) {}

  async register(
    dto: AuthRegisterDto,
  ): Promise<{ user: SafeUserResponse; tokens: AuthTokens }> {
    const email = dto.email.trim().toLowerCase();
    const displayName = dto.displayName?.trim() || undefined;

    const passwordHash = await this.password.hash(dto.password);
    const user = await this.users.createUser(
      {
        email,
        displayName,
        passwordHash,
        roleName: 'USER',
      },
      null,
    );

    const tokens = await this.issueTokensForUser(user.id);

    await this.audit.record({
      actorId: user.id,
      action: AUDIT_ACTIONS.USER_CREATED,
      targetType: 'user',
      targetId: user.id,
      after: { email, displayName },
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName ?? undefined,
      },
      tokens,
    };
  }

  async login(
    dto: AuthLoginDto,
  ): Promise<{ user: SafeUserResponse; tokens: AuthTokens }> {
    const email = dto.email.trim().toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { role: true },
    });

    if (!user || !user.passwordHash) {
      // Spend equivalent Argon2 time so unknown emails are
      // indistinguishable from wrong passwords by timing as well as body.
      await this.password.verify(dto.password, DUMMY_PASSWORD_HASH);
      throw new InvalidCredentialsException();
    }

    const isValid = await this.password.verify(dto.password, user.passwordHash);
    if (!isValid) {
      throw new InvalidCredentialsException();
    }

    if (user.status !== 'ACTIVE') {
      if (user.status === 'SUSPENDED') {
        throw new AccountSuspendedException();
      }
      throw new UnauthorizedAccessException();
    }

    const tokens = await this.issueTokensForUser(user.id);

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName ?? undefined,
      },
      tokens,
    };
  }

  async refresh(
    dto: AuthRefreshDto,
  ): Promise<{ user: SafeUserResponse; tokens: AuthTokens }> {
    const session = await this.refreshToken.validateAndRotate(dto.refreshToken);
    const payload = await this.token.verifyRefreshToken(dto.refreshToken);

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { role: true },
    });

    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedAccessException();
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName ?? undefined,
      },
      tokens: session,
    };
  }

  async logout(userId: string, refreshToken: string): Promise<void> {
    const payload = await this.token.verifyRefreshToken(refreshToken);
    if (payload.sub !== userId) {
      throw new UnauthorizedException(
        'Refresh token does not belong to the current user.',
      );
    }

    const revoked = await this.refreshToken.revoke(refreshToken);

    // Idempotent: the caller proved ownership of a valid, unexpired
    // refresh token for this user; if its record is already gone (prior
    // logout) the desired end state already holds, so succeed. This makes
    // mobile logout retries safe without weakening invalidation: the
    // access token is still required and sub must still match.
    await this.audit.record({
      actorId: userId,
      action: AUDIT_ACTIONS.USER_LOGOUT,
      targetType: 'user',
      targetId: userId,
      after: { revoked },
    });
  }

  async logoutAll(userId: string): Promise<void> {
    await this.refreshToken.revokeAllForUser(userId);

    await this.audit.record({
      actorId: userId,
      action: AUDIT_ACTIONS.USER_LOGOUT,
      targetType: 'user',
      targetId: userId,
      after: { revokedAll: true },
    });
  }

  async changePassword(
    userId: string,
    dto: AuthChangePasswordDto,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedAccessException();
    }

    // The current password is mandatory (DTO-enforced): a stolen access
    // token alone must not be enough to rotate the account password.
    const isValid = user.passwordHash
      ? await this.password.verify(dto.currentPassword, user.passwordHash)
      : false;
    if (!isValid) {
      throw new UnauthorizedException('Current password is incorrect.');
    }

    const passwordHash = await this.password.hash(dto.newPassword);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });

    await this.refreshToken.revokeAllForUser(userId);

    await this.audit.record({
      actorId: userId,
      action: AUDIT_ACTIONS.USER_PASSWORD_CHANGED,
      targetType: 'user',
      targetId: userId,
      after: { passwordRotated: true },
    });

    // Best-effort security notification: delivery failure must never roll
    // back (or fail) a password change that already succeeded.
    await this.email.sendPasswordChanged(user.email, new Date()).catch(() => {
      this.logger.warn('Password-changed notification failed to send');
    });
  }

  /**
   * Step 1 of recovery: issue a 6-digit OTP by email. The response is
   * identical whether or not the account exists (enumeration-resistant);
   * a resend inside the cooldown window silently keeps the existing code.
   */
  async forgotPassword(
    dto: AuthForgotPasswordDto,
  ): Promise<{ message: string }> {
    const email = dto.email.trim().toLowerCase();
    const generic = {
      message:
        'If an account exists for this email, password reset instructions will be sent.',
    };

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      return generic;
    }

    const cooldownSeconds = this.configService.get<number>(
      'PASSWORD_RESET_RESEND_COOLDOWN_SECONDS',
      60,
    );
    const latest = await this.prisma.passwordResetChallenge.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    });
    if (
      latest &&
      latest.status === PasswordResetChallengeStatus.PENDING &&
      Date.now() - latest.createdAt.getTime() < cooldownSeconds * 1000
    ) {
      this.logger.debug(
        `Password reset OTP resend suppressed by cooldown for user ${user.id}`,
      );
      return generic;
    }

    const ttlSeconds = this.otpTtlSeconds;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const codeHash = this.hashToken(`otp:${user.id}:${code}`);

    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetChallenge.updateMany({
        where: {
          userId: user.id,
          status: {
            in: [
              PasswordResetChallengeStatus.PENDING,
              PasswordResetChallengeStatus.VERIFIED,
            ],
          },
        },
        data: { status: PasswordResetChallengeStatus.SUPERSEDED },
      });
      await tx.passwordResetChallenge.create({
        data: {
          userId: user.id,
          codeHash,
          expiresAt: new Date(Date.now() + ttlSeconds * 1000),
        },
      });
    });

    const sent = await this.email.sendPasswordResetCode(
      email,
      code,
      ttlSeconds,
    );
    if (!sent) {
      this.logger.warn(
        `Password reset email delivery failed for user ${user.id}`,
      );
    }
    return generic;
  }

  /**
   * Step 2 of recovery: exchange a correct OTP for a short-lived,
   * single-use reset authorization token. Wrong codes increment the
   * attempt counter atomically; reaching the maximum locks the challenge.
   */
  async verifyPasswordResetCode(
    dto: AuthVerifyResetCodeDto,
  ): Promise<{ resetToken: string; expiresIn: number }> {
    const email = dto.email.trim().toLowerCase();
    const invalid = () =>
      new UnauthorizedException('Invalid or expired verification code.');

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      throw invalid();
    }

    const ttlSeconds = this.otpTtlSeconds;
    const maxAttempts = this.configService.get<number>(
      'PASSWORD_RESET_MAX_ATTEMPTS',
      5,
    );

    // The transaction commits attempt bookkeeping before the generic
    // error is thrown outside it — throwing inside would roll the
    // increment back and allow unlimited guesses.
    const outcome = await this.prisma.$transaction(
      async (tx): Promise<{ ok: true; resetToken: string } | { ok: false }> => {
        const challenge = await tx.passwordResetChallenge.findFirst({
          where: {
            userId: user.id,
            status: PasswordResetChallengeStatus.PENDING,
          },
          orderBy: { createdAt: 'desc' },
        });
        if (!challenge) {
          return { ok: false };
        }
        if (challenge.expiresAt.getTime() < Date.now()) {
          await tx.passwordResetChallenge.updateMany({
            where: {
              id: challenge.id,
              status: PasswordResetChallengeStatus.PENDING,
            },
            data: { status: PasswordResetChallengeStatus.EXPIRED },
          });
          return { ok: false };
        }
        if (challenge.attempts >= maxAttempts) {
          await tx.passwordResetChallenge.updateMany({
            where: {
              id: challenge.id,
              status: PasswordResetChallengeStatus.PENDING,
            },
            data: { status: PasswordResetChallengeStatus.LOCKED },
          });
          return { ok: false };
        }

        const candidateHash = this.hashToken(`otp:${user.id}:${dto.code}`);
        if (!this.constantTimeHexEqual(candidateHash, challenge.codeHash)) {
          const attempts = challenge.attempts + 1;
          await tx.passwordResetChallenge.updateMany({
            where: {
              id: challenge.id,
              status: PasswordResetChallengeStatus.PENDING,
            },
            data: {
              attempts,
              ...(attempts >= maxAttempts
                ? { status: PasswordResetChallengeStatus.LOCKED }
                : {}),
            },
          });
          return { ok: false };
        }

        const resetToken = randomUUID();
        const consumed = await tx.passwordResetChallenge.updateMany({
          where: {
            id: challenge.id,
            status: PasswordResetChallengeStatus.PENDING,
          },
          data: {
            status: PasswordResetChallengeStatus.VERIFIED,
            resetTokenHash: this.hashToken(`reset:${resetToken}`),
            resetTokenExpiresAt: new Date(Date.now() + ttlSeconds * 1000),
          },
        });
        if (consumed.count !== 1) {
          return { ok: false };
        }
        return { ok: true, resetToken };
      },
    );

    if (!outcome.ok) {
      throw invalid();
    }
    return { resetToken: outcome.resetToken, expiresIn: ttlSeconds };
  }

  /**
   * Step 3 of recovery: consume the reset authorization token and set the
   * new password. Consumption is a conditional status transition inside
   * the transaction, so the token can never be replayed.
   */
  async resetPassword(dto: AuthResetPasswordDto): Promise<{ message: string }> {
    const tokenHash = this.hashToken(`reset:${dto.token}`);
    const invalid = () =>
      new UnauthorizedException('Invalid or expired password reset token.');

    const userId = await this.prisma.$transaction(async (tx) => {
      const challenge = await tx.passwordResetChallenge.findFirst({
        where: { resetTokenHash: tokenHash },
      });
      if (
        !challenge ||
        challenge.status !== PasswordResetChallengeStatus.VERIFIED ||
        !challenge.resetTokenExpiresAt ||
        challenge.resetTokenExpiresAt.getTime() < Date.now()
      ) {
        throw invalid();
      }

      const consumed = await tx.passwordResetChallenge.updateMany({
        where: {
          id: challenge.id,
          status: PasswordResetChallengeStatus.VERIFIED,
        },
        data: {
          status: PasswordResetChallengeStatus.CONSUMED,
          consumedAt: new Date(),
        },
      });
      if (consumed.count !== 1) {
        throw invalid();
      }

      const user = await tx.user.findUnique({
        where: { id: challenge.userId },
      });
      if (!user) {
        throw invalid();
      }

      const passwordHash = await this.password.hash(dto.newPassword);
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash },
      });
      await this.audit.record(
        {
          actorId: user.id,
          action: AUDIT_ACTIONS.USER_PASSWORD_CHANGED,
          targetType: 'user',
          targetId: user.id,
          after: { passwordReset: true },
        },
        tx,
      );
      return user.id;
    });

    await this.refreshToken.revokeAllForUser(userId);
    return { message: 'Password has been reset successfully.' };
  }

  /**
   * Google sign-in/sign-up. Verified by GoogleAuthService; the LearnEN
   * session issued here is exactly the password-login session. An email
   * that already belongs to a password account is **never** auto-linked:
   * the user must sign in with the password and link explicitly.
   */
  async googleLogin(
    idToken: string,
  ): Promise<{ user: SafeUserResponse; tokens: AuthTokens }> {
    const identity = await this.google.verifyIdToken(idToken);

    const linked = await this.prisma.externalAccount.findUnique({
      where: {
        provider_providerUserId: {
          provider: 'google',
          providerUserId: identity.sub,
        },
      },
      include: { user: true },
    });

    if (linked) {
      this.assertAccountActive(linked.user.status);
      const tokens = await this.issueTokensForUser(linked.user.id);
      return {
        user: {
          id: linked.user.id,
          email: linked.user.email,
          displayName: linked.user.displayName ?? undefined,
        },
        tokens,
      };
    }

    const existingByEmail = await this.prisma.user.findUnique({
      where: { email: identity.email },
    });
    if (existingByEmail) {
      throw new ConflictException(
        'An account with this email already exists. Sign in with your password, then link Google from your account settings.',
      );
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const user = await this.users.createUser(
        {
          email: identity.email,
          displayName: identity.name,
          roleName: 'USER',
        },
        null,
        tx,
      );
      await tx.externalAccount.create({
        data: {
          userId: user.id,
          provider: 'google',
          providerUserId: identity.sub,
          email: identity.email,
        },
      });
      await this.audit.record(
        {
          actorId: user.id,
          action: AUDIT_ACTIONS.USER_CREATED,
          targetType: 'user',
          targetId: user.id,
          after: { email: identity.email, provider: 'google' },
        },
        tx,
      );
      return user;
    });

    const tokens = await this.issueTokensForUser(created.id);
    return {
      user: {
        id: created.id,
        email: created.email,
        displayName: created.displayName ?? undefined,
      },
      tokens,
    };
  }

  /**
   * Link Google to the currently authenticated LearnEN account. Requires
   * an authenticated session (proof of LearnEN ownership) plus a verified
   * Google token for the **same email** — linking is never automatic.
   */
  async linkGoogle(
    userId: string,
    idToken: string,
  ): Promise<{ linked: true; provider: 'google'; email: string }> {
    const identity = await this.google.verifyIdToken(idToken);

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new UnauthorizedAccessException();
    }
    if (user.email.toLowerCase() !== identity.email) {
      throw new ForbiddenException(
        'Google account email does not match your LearnEN account email.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const subOwner = await tx.externalAccount.findUnique({
        where: {
          provider_providerUserId: {
            provider: 'google',
            providerUserId: identity.sub,
          },
        },
      });
      if (subOwner && subOwner.userId !== userId) {
        throw new ConflictException(
          'This Google account is already linked to another LearnEN account.',
        );
      }
      const existingForUser = await tx.externalAccount.findUnique({
        where: {
          userId_provider: { userId, provider: 'google' },
        },
      });
      if (existingForUser) {
        throw new ConflictException(
          'This LearnEN account already has a linked Google account.',
        );
      }
      await tx.externalAccount.create({
        data: {
          userId,
          provider: 'google',
          providerUserId: identity.sub,
          email: identity.email,
        },
      });
      await this.audit.record(
        {
          actorId: userId,
          action: AUDIT_ACTIONS.EXTERNAL_ACCOUNT_LINKED,
          targetType: 'user',
          targetId: userId,
          after: { provider: 'google', email: identity.email },
        },
        tx,
      );
    });

    return { linked: true, provider: 'google', email: identity.email };
  }

  async getProfile(userId: string): Promise<SafeUserResponse> {
    const user = await this.users.getProfile(userId);

    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName ?? undefined,
    };
  }

  private async issueTokensForUser(userId: string): Promise<AuthTokens> {
    const session = await this.refreshToken.issueTokensForUser(userId);

    return {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      tokenType: session.tokenType,
      expiresIn: session.expiresIn,
    };
  }

  private get otpTtlSeconds(): number {
    return this.configService.get<number>(
      'PASSWORD_RESET_OTP_TTL_SECONDS',
      600,
    );
  }

  private assertAccountActive(status: string): void {
    if (status === 'SUSPENDED') {
      throw new AccountSuspendedException();
    }
    if (status !== 'ACTIVE') {
      throw new UnauthorizedAccessException();
    }
  }

  private constantTimeHexEqual(a: string, b: string): boolean {
    const bufferA = Buffer.from(a);
    const bufferB = Buffer.from(b);
    if (bufferA.length !== bufferB.length) {
      return false;
    }
    return timingSafeEqual(bufferA, bufferB);
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
