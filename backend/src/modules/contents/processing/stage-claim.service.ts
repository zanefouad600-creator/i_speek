import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type PrismaClient } from '../../../generated/prisma/client.js';
import { ProcessingStageType } from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { ClassifiedProcessingError } from './retry-policy.js';
import { randomUUID } from 'node:crypto';

export interface StageClaim {
  stageId: string;
  pageId: string;
  stageType: ProcessingStageType;
  leaseToken: string;
  attemptId: string;
  attemptNumber: number;
  maxAttempts: number;
}

interface StageRow {
  id: string;
  pageId: string;
  type: ProcessingStageType;
  attemptCount: number;
  maxAttempts: number;
}

type TxClient = Prisma.TransactionClient;

/**
 * Atomic stage ownership backed by PostgreSQL.
 *
 * Claiming uses `FOR UPDATE SKIP LOCKED` inside a transaction, assigns a
 * unique lease token, increments the attempt counter, and records a
 * ProcessingAttempt. Every later mutation (renew/complete/fail) is
 * conditional on still holding that lease token, so a worker whose lease
 * expired or was taken over can never persist results.
 */
@Injectable()
export class StageClaimService {
  private readonly logger = new Logger(StageClaimService.name);
  private readonly leaseMs: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.leaseMs = config.get<number>('CONTENT_LEASE_MS', 120_000);
  }

  async claimStage(input: {
    stageId: string;
    stageType: ProcessingStageType;
    workerId: string;
  }): Promise<StageClaim | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<StageRow[]>(Prisma.sql`
        SELECT id, "pageId", type, "attemptCount", "maxAttempts"
        FROM "PageProcessingStage"
        WHERE id = ${input.stageId}
          AND type = ${input.stageType}
          AND "attemptCount" < "maxAttempts"
          AND (
            status = 'PENDING'
            OR (status = 'RETRY_WAIT' AND "nextRetryAt" <= now())
            OR (status = 'RUNNING' AND "leaseExpiresAt" < now())
          )
        FOR UPDATE SKIP LOCKED
      `);
      const locked = rows[0];
      if (!locked) {
        return null;
      }

      if (input.stageType === ProcessingStageType.ALIGNMENT) {
        const synthesis = await tx.pageProcessingStage.findFirst({
          where: {
            pageId: locked.pageId,
            type: ProcessingStageType.AUDIO_SYNTHESIS,
          },
          select: { status: true },
        });
        if (synthesis?.status !== 'COMPLETED') {
          return null;
        }
      }

      const leaseToken = randomUUID();
      const attemptNumber = locked.attemptCount + 1;
      // Attempt numbers must stay unique across the stage's whole history,
      // even when a retry/reprocessing reset returns attemptCount to 0.
      const lastAttempt = await tx.processingAttempt.aggregate({
        where: { stageId: locked.id },
        _max: { attemptNumber: true },
      });
      const historyAttemptNumber = (lastAttempt._max.attemptNumber ?? 0) + 1;
      const finalAttemptNumber = Math.max(attemptNumber, historyAttemptNumber);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "PageProcessingStage"
        SET status = 'RUNNING',
            "attemptCount" = ${attemptNumber},
            "leaseOwner" = ${input.workerId},
            "leaseToken" = ${leaseToken},
            "leaseExpiresAt" = now() + (${this.leaseMs} * interval '1 millisecond'),
            "nextRetryAt" = NULL,
            "updatedAt" = now()
        WHERE id = ${locked.id}
      `);
      const attempt = await tx.processingAttempt.create({
        data: {
          stageId: locked.id,
          attemptNumber: finalAttemptNumber,
          workerId: input.workerId,
          leaseToken,
        },
        select: { id: true },
      });

      return {
        stageId: locked.id,
        pageId: locked.pageId,
        stageType: locked.type,
        leaseToken,
        attemptId: attempt.id,
        // Budget counter (reset by retry/reprocessing), distinct from the
        // immutable ProcessingAttempt.attemptNumber used for history keys.
        attemptNumber,
        maxAttempts: locked.maxAttempts,
      };
    });
  }

  /** Conditional heartbeat: only renews while the lease is still valid. */
  async renewLease(stageId: string, leaseToken: string): Promise<boolean> {
    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "PageProcessingStage"
      SET "leaseExpiresAt" = now() + (${this.leaseMs} * interval '1 millisecond'),
          "updatedAt" = now()
      WHERE id = ${stageId}
        AND "leaseToken" = ${leaseToken}
        AND status = 'RUNNING'
        AND "leaseExpiresAt" > now()
    `);
    return updated > 0;
  }

  async completeAttempt(
    client: TxClient | PrismaClient,
    attemptId: string,
    errorMessage?: string,
  ): Promise<void> {
    await client.processingAttempt.updateMany({
      where: { id: attemptId, status: 'RUNNING' },
      data: {
        status: errorMessage ? 'FAILED' : 'COMPLETED',
        errorMessage: errorMessage ?? null,
        finishedAt: new Date(),
      },
    });
  }

  /**
   * Conditional completion inside the caller's transaction. Returns false
   * when the lease was lost; the caller must then abandon its commit.
   */
  async completeStage(
    tx: TxClient,
    stageId: string,
    leaseToken: string,
  ): Promise<boolean> {
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE "PageProcessingStage"
      SET status = 'COMPLETED',
          "completedAt" = now(),
          "leaseOwner" = NULL,
          "leaseToken" = NULL,
          "leaseExpiresAt" = NULL,
          "nextRetryAt" = NULL,
          "lastError" = NULL,
          "lastErrorCode" = NULL,
          "updatedAt" = now()
      WHERE id = ${stageId}
        AND "leaseToken" = ${leaseToken}
        AND status = 'RUNNING'
    `);
    return updated > 0;
  }

  /**
   * Conditional failure handling. Retryable failures with attempts left go
   * to RETRY_WAIT with a database-computed retry time; everything else is
   * terminally FAILED. Returns false when the lease was already lost.
   */
  async failStage(input: {
    stageId: string;
    leaseToken: string;
    error: ClassifiedProcessingError;
    attemptNumber: number;
    maxAttempts: number;
    retryDelayMs: number | null;
  }): Promise<boolean> {
    const retryable =
      input.error.retryable && input.attemptNumber < input.maxAttempts;
    const delay = retryable ? (input.retryDelayMs ?? 0) : 0;

    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "PageProcessingStage"
      SET status = ${retryable ? 'RETRY_WAIT' : 'FAILED'}::"ProcessingStageStatus",
          "leaseOwner" = NULL,
          "leaseToken" = NULL,
          "leaseExpiresAt" = NULL,
          "nextRetryAt" = CASE WHEN ${retryable}
            THEN now() + (${delay} * interval '1 millisecond')
            ELSE NULL END,
          "lastError" = ${input.error.message},
          "lastErrorCode" = ${input.error.code},
          "updatedAt" = now()
      WHERE id = ${input.stageId}
        AND "leaseToken" = ${input.leaseToken}
        AND status = 'RUNNING'
    `);
    if (updated === 0) {
      this.logger.warn(
        `Stage ${input.stageId} failure not recorded: lease no longer held`,
      );
      return false;
    }
    return true;
  }

  /** Release a claim without consuming the attempt outcome (graceful stop). */
  async releaseStage(stageId: string, leaseToken: string): Promise<boolean> {
    const updated = await this.prisma.$executeRaw(Prisma.sql`
      UPDATE "PageProcessingStage"
      SET status = 'PENDING',
          "leaseOwner" = NULL,
          "leaseToken" = NULL,
          "leaseExpiresAt" = NULL,
          "updatedAt" = now()
      WHERE id = ${stageId}
        AND "leaseToken" = ${leaseToken}
        AND status = 'RUNNING'
    `);
    return updated > 0;
  }
}
