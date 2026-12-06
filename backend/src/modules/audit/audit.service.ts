import { Injectable } from '@nestjs/common';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuditAction } from './audit-actions.js';

export interface AuditRecordInput {
  actorId: string | null;
  action: AuditAction;
  targetType: string;
  targetId: string | null;
  before?: unknown;
  after?: unknown;
}

export interface AuditListQuery {
  action?: string;
  targetType?: string;
  targetId?: string;
  actorId?: string;
  limit: number;
  offset: number;
}

/** A transaction client or the ordinary Prisma client. */
export type AuditClient =
  Pick<PrismaClient, 'auditLog'> | Prisma.TransactionClient;

/**
 * Append-only audit writer. The database trigger in the initial migration
 * rejects UPDATE and DELETE, so a compromised endpoint cannot rewrite history.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    input: AuditRecordInput,
    client: AuditClient = this.prisma,
  ): Promise<void> {
    await client.auditLog.create({
      data: {
        actorId: input.actorId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        before:
          input.before === undefined
            ? Prisma.DbNull
            : (input.before as Prisma.InputJsonValue),
        after:
          input.after === undefined
            ? Prisma.DbNull
            : (input.after as Prisma.InputJsonValue),
      },
    });
  }

  async list(query: AuditListQuery): Promise<{
    items: Awaited<ReturnType<PrismaService['auditLog']['findMany']>>;
    total: number;
  }> {
    const where: Prisma.AuditLogWhereInput = {
      ...(query.action ? { action: query.action } : {}),
      ...(query.targetType ? { targetType: query.targetType } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        skip: query.offset,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return { items, total };
  }
}
