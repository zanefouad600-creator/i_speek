import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { AccountStatus } from '../../generated/prisma/enums.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  LastAdminProtectedException,
  ResourceNotFoundForActorException,
} from '../../common/errors/authorization-exceptions.js';
import { PERMISSIONS } from '../../common/authorization/permission-keys.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditService } from '../audit/audit.service.js';
import { OwnershipPolicyService } from '../authorization/ownership-policy.service.js';
import { SubscriptionsService } from '../subscriptions/subscriptions.service.js';
import type {
  ChangeUserStatusDto,
  CreateUserDto,
  ListUsersQueryDto,
  UpdateProfileDto,
} from './dto/user.dto.js';

const ADMIN_ROLE = 'ADMIN';
const DEFAULT_ROLE = 'USER';

/**
 * Explicit API shape for user records. `passwordHash` and any future
 * credential columns are deliberately excluded — services must return
 * this shape, never the raw Prisma `User` entity.
 */
export interface UserResponse {
  id: string;
  email: string;
  displayName: string | null;
  roleId: string;
  status: AccountStatus;
  createdAt: Date;
  updatedAt: Date;
  role?: unknown;
  subscriptions?: unknown;
}

interface UserRecordLike {
  id: string;
  email: string;
  displayName: string | null;
  roleId: string;
  status: AccountStatus;
  createdAt: Date;
  updatedAt: Date;
  role?: unknown;
  subscriptions?: unknown;
}

export function toUserResponse(user: UserRecordLike): UserResponse {
  const response: UserResponse = {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    roleId: user.roleId,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
  if (user.role !== undefined) {
    response.role = user.role;
  }
  if (user.subscriptions !== undefined) {
    response.subscriptions = user.subscriptions;
  }
  return response;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ownership: OwnershipPolicyService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        role: true,
        subscriptions: {
          orderBy: { startedAt: 'desc' },
          take: 1,
          include: { plan: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    return toUserResponse(user);
  }

  async updateProfile(actor: AuthenticatedUser, dto: UpdateProfileDto) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id: actor.id } });
      if (!before) {
        throw new NotFoundException('User not found.');
      }

      // Ownership is part of the query, not a post-fetch assertion.
      const updated = await tx.user.update({
        where: { id: actor.id },
        data: {
          ...(dto.displayName !== undefined
            ? { displayName: dto.displayName }
            : {}),
        },
      });

      await this.audit.record(
        {
          actorId: actor.id,
          action: AUDIT_ACTIONS.USER_PROFILE_UPDATED,
          targetType: 'user',
          targetId: actor.id,
          before: {
            displayName: before.displayName,
          },
          after: {
            displayName: updated.displayName,
          },
        },
        tx,
      );

      return toUserResponse(updated);
    });
  }

  async getUserForActor(actor: AuthenticatedUser, targetUserId: string) {
    await this.ownership.assertUserResourceAccess(
      actor,
      targetUserId,
      PERMISSIONS.USERS_READ,
    );

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      include: { role: true },
    });

    if (!user) {
      throw new ResourceNotFoundForActorException();
    }

    return toUserResponse(user);
  }

  async listUsers(query: ListUsersQueryDto) {
    const where: Prisma.UserWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.role ? { role: { name: query.role } } : {}),
      ...(query.search
        ? {
            OR: [
              { email: { contains: query.search, mode: 'insensitive' } },
              {
                displayName: {
                  contains: query.search,
                  mode: 'insensitive',
                },
              },
            ],
          }
        : {}),
    };

    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        include: { role: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.user.count({ where }),
    ]);

    return { items: items.map(toUserResponse), total };
  }

  async getByIdAdmin(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        role: true,
        subscriptions: {
          orderBy: { startedAt: 'desc' },
          include: { plan: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    return toUserResponse(user);
  }

  async createUser(
    dto: CreateUserDto,
    actorId: string | null,
    client?: Prisma.TransactionClient,
  ) {
    const run = async (tx: Prisma.TransactionClient) => {
      const role = await tx.role.findUnique({
        where: { name: dto.roleName ?? DEFAULT_ROLE },
      });
      if (!role) {
        throw new BadRequestException(
          `Unknown role: ${dto.roleName ?? DEFAULT_ROLE}`,
        );
      }

      const user = await tx.user.create({
        data: {
          email: dto.email.toLowerCase(),
          displayName: dto.displayName ?? null,
          roleId: role.id,
          passwordHash: dto.passwordHash ?? null,
        },
      });

      await this.subscriptions.createDefaultSubscription(tx, user.id, actorId);

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.USER_CREATED,
          targetType: 'user',
          targetId: user.id,
          after: {
            id: user.id,
            email: user.email,
            roleId: user.roleId,
            status: user.status,
          },
        },
        tx,
      );

      return toUserResponse(user);
    };

    try {
      return client
        ? await run(client)
        : await this.prisma.$transaction((tx) => run(tx));
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException('A user with this email already exists.');
      }
      throw error;
    }
  }

  async changeRole(actorId: string, userId: string, roleName: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAdminProtection(tx);

      const before = await tx.user.findUnique({
        where: { id: userId },
        include: { role: true },
      });
      if (!before) {
        throw new NotFoundException('User not found.');
      }

      const role = await tx.role.findUnique({ where: { name: roleName } });
      if (!role) {
        throw new BadRequestException(`Unknown role: ${roleName}`);
      }

      if (before.roleId === role.id) {
        return toUserResponse(before);
      }

      if (
        before.role.name === ADMIN_ROLE &&
        role.name !== ADMIN_ROLE &&
        before.status === AccountStatus.ACTIVE
      ) {
        await this.assertAnotherActiveAdminExists(tx, userId);
      }

      const updated = await tx.user.update({
        where: { id: userId },
        data: { roleId: role.id },
        include: { role: true },
      });

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.USER_ROLE_CHANGED,
          targetType: 'user',
          targetId: userId,
          before: { roleId: before.roleId, role: before.role.name },
          after: { roleId: updated.roleId, role: updated.role.name },
        },
        tx,
      );

      return toUserResponse(updated);
    });
  }

  async changeStatus(
    actorId: string,
    userId: string,
    dto: ChangeUserStatusDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAdminProtection(tx);

      const before = await tx.user.findUnique({
        where: { id: userId },
        include: { role: true },
      });
      if (!before) {
        throw new NotFoundException('User not found.');
      }

      if (before.status === dto.status) {
        return toUserResponse(before);
      }

      if (
        before.role.name === ADMIN_ROLE &&
        before.status === AccountStatus.ACTIVE &&
        dto.status !== AccountStatus.ACTIVE
      ) {
        await this.assertAnotherActiveAdminExists(tx, userId);
      }

      const updated = await tx.user.update({
        where: { id: userId },
        data: { status: dto.status },
        include: { role: true },
      });

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.USER_STATUS_CHANGED,
          targetType: 'user',
          targetId: userId,
          before: { status: before.status },
          after: { status: updated.status },
        },
        tx,
      );

      return toUserResponse(updated);
    });
  }

  /**
   * Serializes administrative mutations that can remove an active admin.
   * Without this lock, two concurrent demotions could each observe "another
   * admin exists" and leave zero admins.
   */
  private async lockAdminProtection(
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('learnen:admin-protection'))`;
  }

  private async assertAnotherActiveAdminExists(
    tx: Prisma.TransactionClient,
    excludedUserId: string,
  ): Promise<void> {
    const others = await tx.user.count({
      where: {
        id: { not: excludedUserId },
        status: AccountStatus.ACTIVE,
        role: { name: ADMIN_ROLE },
      },
    });

    if (others === 0) {
      throw new LastAdminProtectedException();
    }
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { code?: string }).code === 'P2002'
    );
  }
}
