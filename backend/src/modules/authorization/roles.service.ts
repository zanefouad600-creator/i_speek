import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AUDIT_ACTIONS } from '../audit/audit-actions.js';
import { AuditService } from '../audit/audit.service.js';

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async listRoles() {
    return this.prisma.role.findMany({
      orderBy: { name: 'asc' },
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
    });
  }

  async listPermissions() {
    return this.prisma.permission.findMany({ orderBy: { key: 'asc' } });
  }

  async getRoleById(id: string) {
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: { permissions: { include: { permission: true } } },
    });
    if (!role) {
      throw new NotFoundException('Role not found.');
    }
    return role;
  }

  async createRole(
    input: { name: string; description?: string },
    actorId: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const role = await tx.role.create({
          data: {
            name: input.name,
            description: input.description ?? null,
          },
        });

        await this.audit.record(
          {
            actorId,
            action: AUDIT_ACTIONS.ROLE_CREATED,
            targetType: 'role',
            targetId: role.id,
            after: role,
          },
          tx,
        );

        return role;
      });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: string }).code === 'P2002'
      ) {
        throw new ConflictException('A role with this name already exists.');
      }
      throw error;
    }
  }

  async replaceRolePermissions(
    roleId: string,
    permissionKeys: string[],
    actorId: string,
  ) {
    if (new Set(permissionKeys).size !== permissionKeys.length) {
      throw new BadRequestException(
        'Duplicate permission keys are not allowed.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const role = await tx.role.findUnique({ where: { id: roleId } });
      if (!role) {
        throw new NotFoundException('Role not found.');
      }

      const permissions = await tx.permission.findMany({
        where: { key: { in: permissionKeys } },
      });
      if (permissions.length !== permissionKeys.length) {
        const found = new Set(permissions.map((item) => item.key));
        const missing = permissionKeys.filter((key) => !found.has(key));
        throw new BadRequestException(
          `Unknown permissions: ${missing.join(', ')}`,
        );
      }

      const before = await tx.rolePermission.findMany({
        where: { roleId },
        include: { permission: true },
      });

      await tx.rolePermission.deleteMany({ where: { roleId } });
      if (permissions.length > 0) {
        await tx.rolePermission.createMany({
          data: permissions.map((permission) => ({
            roleId,
            permissionId: permission.id,
          })),
        });
      }

      await this.audit.record(
        {
          actorId,
          action: AUDIT_ACTIONS.ROLE_PERMISSIONS_REPLACED,
          targetType: 'role',
          targetId: roleId,
          before: before.map((item) => item.permission.key),
          after: permissions.map((item) => item.key),
        },
        tx,
      );

      return tx.role.findUniqueOrThrow({
        where: { id: roleId },
        include: { permissions: { include: { permission: true } } },
      });
    });
  }
}
