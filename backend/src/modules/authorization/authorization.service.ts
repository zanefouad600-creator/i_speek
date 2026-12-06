import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import type { PermissionKey } from '../../common/authorization/permission-keys.js';

/** Resolves effective RBAC permissions from the database. No caching yet. */
@Injectable()
export class AuthorizationService {
  constructor(private readonly prisma: PrismaService) {}

  async getPermissionKeysForRole(roleId: string): Promise<string[]> {
    const assignments = await this.prisma.rolePermission.findMany({
      where: { roleId },
      select: { permission: { select: { key: true } } },
    });

    return assignments.map((assignment) => assignment.permission.key);
  }

  async hasAllPermissions(
    roleId: string,
    required: readonly PermissionKey[],
  ): Promise<boolean> {
    if (required.length === 0) {
      return true;
    }

    const assignments = await this.prisma.rolePermission.findMany({
      where: {
        roleId,
        permission: { key: { in: [...required] } },
      },
      select: { permission: { select: { key: true } } },
    });

    const granted = new Set(
      assignments.map((assignment) => assignment.permission.key),
    );
    return required.every((permission) => granted.has(permission));
  }

  async hasPermission(
    actor: AuthenticatedUser,
    permission: PermissionKey,
  ): Promise<boolean> {
    return this.hasAllPermissions(actor.roleId, [permission]);
  }
}
