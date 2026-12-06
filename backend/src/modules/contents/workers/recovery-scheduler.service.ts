import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ContentVersionStatus,
  ProcessingStageStatus,
  ProcessingStageType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { OUTBOX_EVENTS } from '../contents.constants.js';
import { OutboxService } from '../processing/outbox.service.js';
import { randomUUID } from 'node:crypto';

/**
 * Reconstructs missing work from PostgreSQL, the source of truth. Runs on
 * an interval and only ever performs conditional transitions, so it is
 * safe under concurrent execution and never resets a valid running stage
 * or discards completed work.
 */
@Injectable()
export class RecoverySchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RecoverySchedulerService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.config.get<boolean>('CONTENT_PROCESSING_ENABLED', true)) {
      return;
    }
    const intervalMs = this.config.get<number>(
      'CONTENT_RECOVERY_INTERVAL_MS',
      30000,
    );
    this.timer = setInterval(() => {
      void this.recoverOnce().catch((error: unknown) => {
        this.logger.error(
          `Recovery pass failed: ${error instanceof Error ? error.message : String(error)}`,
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

  async recoverOnce(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const recoveredLeases = await this.recoverExpiredLeases();
      const rescheduled = await this.rescheduleDueStages();
      const stuckExtractions = await this.recoverStuckExtractions();
      const stuckVersions = await this.reconcileStuckVersions();
      if (
        recoveredLeases + rescheduled + stuckExtractions + stuckVersions >
        0
      ) {
        this.logger.log(
          `Recovery: leases=${recoveredLeases} stages=${rescheduled} extractions=${stuckExtractions} reconciliations=${stuckVersions}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Recovery pass failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  private async recoverExpiredLeases(): Promise<number> {
    const expired = await this.prisma.pageProcessingStage.findMany({
      where: {
        status: ProcessingStageStatus.RUNNING,
        leaseExpiresAt: { lt: new Date() },
      },
      select: {
        id: true,
        pageId: true,
        type: true,
        page: {
          select: { versionId: true, version: { select: { contentId: true } } },
        },
      },
      take: 100,
    });

    let recovered = 0;
    for (const stage of expired) {
      const done = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.pageProcessingStage.updateMany({
          where: {
            id: stage.id,
            status: ProcessingStageStatus.RUNNING,
            leaseExpiresAt: { lt: new Date() },
          },
          data: {
            status:
              stage.type === ProcessingStageType.AUDIO_SYNTHESIS
                ? ProcessingStageStatus.PENDING
                : ProcessingStageStatus.PENDING,
            leaseOwner: null,
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
        if (updated.count === 0) {
          return false;
        }
        await tx.processingAttempt.updateMany({
          where: { stageId: stage.id, status: 'RUNNING' },
          data: {
            status: 'FAILED',
            errorMessage: 'Lease expired; recovered by scheduler',
            finishedAt: new Date(),
          },
        });
        await this.outbox.enqueue(
          tx,
          stage.type === ProcessingStageType.AUDIO_SYNTHESIS
            ? OUTBOX_EVENTS.SYNTHESIS_REQUESTED
            : OUTBOX_EVENTS.ALIGNMENT_REQUESTED,
          {
            contentId: stage.page.version.contentId,
            versionId: stage.page.versionId,
            pageId: stage.pageId,
            correlationId: randomUUID(),
          },
        );
        return true;
      });
      if (done) {
        recovered++;
      }
    }
    return recovered;
  }

  private async rescheduleDueStages(): Promise<number> {
    const now = new Date();
    const stalePendingCutoff = new Date(now.getTime() - 60_000);
    const stages = await this.prisma.pageProcessingStage.findMany({
      where: {
        OR: [
          {
            status: ProcessingStageStatus.RETRY_WAIT,
            nextRetryAt: { lte: now },
          },
          {
            status: ProcessingStageStatus.PENDING,
            updatedAt: { lt: stalePendingCutoff },
          },
        ],
      },
      select: {
        id: true,
        pageId: true,
        type: true,
        page: {
          select: { versionId: true, version: { select: { contentId: true } } },
        },
      },
      take: 200,
    });

    let scheduled = 0;
    for (const stage of stages) {
      await this.prisma.$transaction(async (tx) => {
        await this.outbox.enqueue(
          tx,
          stage.type === ProcessingStageType.AUDIO_SYNTHESIS
            ? OUTBOX_EVENTS.SYNTHESIS_REQUESTED
            : OUTBOX_EVENTS.ALIGNMENT_REQUESTED,
          {
            contentId: stage.page.version.contentId,
            versionId: stage.page.versionId,
            pageId: stage.pageId,
            correlationId: randomUUID(),
          },
        );
        // Touch updatedAt so the same stage is not re-announced every pass
        // while its (duplicate-safe) job is still in flight.
        await tx.pageProcessingStage.updateMany({
          where: { id: stage.id },
          data: { updatedAt: new Date() },
        });
      });
      scheduled++;
    }
    return scheduled;
  }

  private async recoverStuckExtractions(): Promise<number> {
    const stuck = await this.prisma.contentVersion.findMany({
      where: {
        status: ContentVersionStatus.EXTRACTING,
        updatedAt: { lt: new Date(Date.now() - 5 * 60_000) },
        pages: { none: {} },
      },
      select: { id: true, contentId: true },
      take: 50,
    });
    for (const version of stuck) {
      await this.prisma.$transaction(async (tx) => {
        await tx.contentVersion.updateMany({
          where: { id: version.id, status: ContentVersionStatus.EXTRACTING },
          data: { status: ContentVersionStatus.PENDING },
        });
        await this.outbox.enqueue(tx, OUTBOX_EVENTS.EXTRACTION_REQUESTED, {
          contentId: version.contentId,
          versionId: version.id,
          correlationId: randomUUID(),
        });
      });
    }
    return stuck.length;
  }

  private async reconcileStuckVersions(): Promise<number> {
    const stuck = await this.prisma.contentVersion.findMany({
      where: {
        status: ContentVersionStatus.PROCESSING,
        updatedAt: { lt: new Date(Date.now() - 60_000) },
      },
      select: {
        id: true,
        contentId: true,
        pages: {
          select: {
            stages: { select: { status: true } },
          },
        },
      },
      take: 50,
    });

    let count = 0;
    for (const version of stuck) {
      const active = version.pages.some((page) =>
        page.stages.some(
          (s) =>
            s.status === ProcessingStageStatus.PENDING ||
            s.status === ProcessingStageStatus.RUNNING ||
            s.status === ProcessingStageStatus.RETRY_WAIT,
        ),
      );
      if (active) {
        continue;
      }
      await this.prisma.$transaction(async (tx) => {
        await this.outbox.enqueue(tx, OUTBOX_EVENTS.RECONCILE_REQUESTED, {
          contentId: version.contentId,
          versionId: version.id,
          correlationId: randomUUID(),
        });
      });
      count++;
    }
    return count;
  }
}
