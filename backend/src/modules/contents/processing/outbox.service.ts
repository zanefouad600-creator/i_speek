import { Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '../../../generated/prisma/client.js';
import type {
  ContentJobPayload,
  OutboxEventType,
} from '../contents.constants.js';

export type OutboxClient =
  Pick<PrismaClient, 'outboxEvent'> | Prisma.TransactionClient;

export interface OutboxEnvelope {
  contentId: string;
  versionId: string;
  pageId?: string;
  correlationId: string;
}

/**
 * Transactional outbox writer. Events are inserted in the same database
 * transaction as the state change they describe, so a committed change can
 * never lose its queue notification (and an uncommitted one never sends it).
 */
@Injectable()
export class OutboxService {
  async enqueue(
    client: OutboxClient,
    eventType: OutboxEventType,
    envelope: OutboxEnvelope,
  ): Promise<string> {
    const payload: ContentJobPayload = {
      contentId: envelope.contentId,
      versionId: envelope.versionId,
      ...(envelope.pageId ? { pageId: envelope.pageId } : {}),
      correlationId: envelope.correlationId,
    };
    const created = await client.outboxEvent.create({
      data: {
        aggregateType: 'Content',
        aggregateId: envelope.contentId,
        versionId: envelope.versionId,
        eventType,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return created.id;
  }
}
