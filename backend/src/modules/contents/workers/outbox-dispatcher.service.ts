import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import {
  CONTENT_QUEUES,
  OUTBOX_EVENTS,
  type ContentJobPayload,
} from '../contents.constants.js';
import { computeBackoffMs } from '../processing/retry-policy.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.service.js';
import { Inject } from '@nestjs/common';

interface OutboxRow {
  id: string;
  eventType: string;
  payload: ContentJobPayload;
  attempts: number;
}

/**
 * Reliable database-to-queue bridge. Atomically claims unpublished events
 * with `FOR UPDATE SKIP LOCKED`, publishes to BullMQ with a deterministic
 * job id derived from the outbox row, and only then marks the row
 * PUBLISHED. A crash between publish and mark causes a harmless duplicate
 * delivery, which consumers tolerate idempotently.
 */
@Injectable()
export class OutboxDispatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxDispatcherService.name);
  private readonly dispatcherId = `outbox-${process.pid}-${randomUUID()}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
    @InjectQueue(CONTENT_QUEUES.EXTRACTION)
    private readonly extractionQueue: Queue<ContentJobPayload>,
    @InjectQueue(CONTENT_QUEUES.SYNTHESIS)
    private readonly synthesisQueue: Queue<ContentJobPayload>,
    @InjectQueue(CONTENT_QUEUES.ALIGNMENT)
    private readonly alignmentQueue: Queue<ContentJobPayload>,
    @InjectQueue(CONTENT_QUEUES.MAINTENANCE)
    private readonly maintenanceQueue: Queue<ContentJobPayload>,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.get<boolean>('CONTENT_PROCESSING_ENABLED', true)) {
      return;
    }
    await this.storage.ensureBucket().catch((error: unknown) => {
      this.logger.warn(
        `Storage bucket check failed at startup: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    const intervalMs = this.config.get<number>(
      'CONTENT_OUTBOX_INTERVAL_MS',
      1000,
    );
    this.timer = setInterval(() => {
      void this.dispatchOnce().catch((error: unknown) => {
        this.logger.error(
          `Outbox dispatch failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async dispatchOnce(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const batchSize = this.config.get<number>(
        'CONTENT_OUTBOX_BATCH_SIZE',
        20,
      );
      const claimed = await this.claimBatch(batchSize);
      let published = 0;
      for (const row of claimed) {
        try {
          await this.publish(row);
          await this.prisma.outboxEvent.updateMany({
            where: {
              id: row.id,
              claimedBy: this.dispatcherId,
              status: 'CLAIMED',
            },
            data: {
              status: 'PUBLISHED',
              publishedAt: new Date(),
              claimedBy: null,
              claimedUntil: null,
              lastError: null,
            },
          });
          published++;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          const delay = computeBackoffMs({
            baseMs: 1000,
            attempt: row.attempts + 1,
            capMs: 60_000,
          });
          await this.prisma.outboxEvent.updateMany({
            where: { id: row.id, claimedBy: this.dispatcherId },
            data: {
              status: 'PENDING',
              claimedBy: null,
              claimedUntil: null,
              nextAttemptAt: new Date(Date.now() + delay),
              lastError: message,
            },
          });
          this.logger.warn(
            `Outbox ${row.id} (${row.eventType}) publish failed: ${message}`,
          );
        }
      }
      return published;
    } finally {
      this.running = false;
    }
  }

  private async claimBatch(batchSize: number): Promise<OutboxRow[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<OutboxRow[]>(Prisma.sql`
        SELECT id, "eventType", payload, attempts
        FROM "OutboxEvent"
        WHERE "nextAttemptAt" <= now()
          AND (
            status = 'PENDING'
            OR (status = 'CLAIMED' AND "claimedUntil" < now())
          )
        ORDER BY "createdAt" ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `);
      for (const row of rows) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "OutboxEvent"
          SET status = 'CLAIMED',
              "claimedBy" = ${this.dispatcherId},
              "claimedUntil" = now() + interval '30 seconds',
              attempts = attempts + 1,
              "updatedAt" = now()
          WHERE id = ${row.id}
        `);
      }
      return rows;
    });
  }

  private async publish(row: OutboxRow): Promise<void> {
    const jobId = `outbox-${row.id}`;
    switch (row.eventType) {
      case OUTBOX_EVENTS.EXTRACTION_REQUESTED:
        await this.extractionQueue.add(row.eventType, row.payload, {
          jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: { count: 1000 },
          removeOnFail: { count: 1000 },
        });
        return;
      case OUTBOX_EVENTS.SYNTHESIS_REQUESTED:
        await this.synthesisQueue.add(row.eventType, row.payload, {
          jobId,
          removeOnComplete: { count: 1000 },
          removeOnFail: { count: 1000 },
        });
        return;
      case OUTBOX_EVENTS.ALIGNMENT_REQUESTED:
        await this.alignmentQueue.add(row.eventType, row.payload, {
          jobId,
          removeOnComplete: { count: 1000 },
          removeOnFail: { count: 1000 },
        });
        return;
      case OUTBOX_EVENTS.RECONCILE_REQUESTED:
        await this.maintenanceQueue.add(row.eventType, row.payload, {
          jobId,
          removeOnComplete: { count: 1000 },
          removeOnFail: { count: 1000 },
        });
        return;
      default:
        throw new Error(`Unknown outbox event type: ${row.eventType}`);
    }
  }
}
