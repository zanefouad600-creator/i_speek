import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ContentVersionStatus,
  ProcessingStageType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { OUTBOX_EVENTS } from '../contents.constants.js';
import { OutboxService } from '../processing/outbox.service.js';
import { StageClaimService } from '../processing/stage-claim.service.js';
import { LeaseHeartbeat } from '../processing/lease-heartbeat.js';
import {
  classifyProcessingError,
  nextRetryDelayMs,
} from '../processing/retry-policy.js';
import { ProviderError } from '../providers/provider-errors.js';
import {
  ALIGNMENT_PROVIDER,
  type AlignmentProvider,
} from '../providers/alignment.provider.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.service.js';

export interface AlignPageInput {
  contentId: string;
  versionId: string;
  pageId: string;
  correlationId: string;
  workerId: string;
}

export type AlignOutcome =
  | { status: 'completed' }
  | { status: 'skipped'; reason: string }
  | { status: 'retry_scheduled' }
  | { status: 'failed_terminal' };

/**
 * Aligns one page independently of synthesis. The stage references the exact
 * AudioAsset it describes; on failure the audio asset and the COMPLETED
 * synthesis stage are preserved and only alignment is retried.
 */
@Injectable()
export class AlignPageAudioUseCase {
  private readonly logger = new Logger(AlignPageAudioUseCase.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly claims: StageClaimService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService,
    @Inject(ALIGNMENT_PROVIDER)
    private readonly alignment: AlignmentProvider,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  async execute(input: AlignPageInput): Promise<AlignOutcome> {
    const stage = await this.prisma.pageProcessingStage.findFirst({
      where: { pageId: input.pageId, type: ProcessingStageType.ALIGNMENT },
      select: { id: true },
    });
    if (!stage) {
      return { status: 'skipped', reason: 'stage_not_found' };
    }

    const claim = await this.claims.claimStage({
      stageId: stage.id,
      stageType: ProcessingStageType.ALIGNMENT,
      workerId: input.workerId,
    });
    if (!claim) {
      return { status: 'skipped', reason: 'not_claimable' };
    }

    const leaseMs = this.config.get<number>('CONTENT_LEASE_MS', 120_000);
    const heartbeat = new LeaseHeartbeat(
      () => this.claims.renewLease(claim.stageId, claim.leaseToken),
      Math.max(1000, Math.floor(leaseMs / 3)),
    );

    try {
      const page = await this.prisma.contentPage.findUnique({
        where: { id: input.pageId },
        select: {
          text: true,
          version: { select: { id: true, status: true } },
        },
      });
      if (!page || page.version.id !== input.versionId) {
        await this.claims.releaseStage(claim.stageId, claim.leaseToken);
        return { status: 'skipped', reason: 'page_not_found' };
      }
      if (page.version.status === ContentVersionStatus.CANCELLED) {
        await this.claims.releaseStage(claim.stageId, claim.leaseToken);
        return { status: 'skipped', reason: 'cancelled' };
      }

      const asset = await this.prisma.audioAsset.findFirst({
        where: { pageId: input.pageId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, storageKey: true, mimeType: true, voice: true },
      });
      if (!asset) {
        throw new ProviderError(
          'Synthesis completed but no audio asset exists for alignment',
          { code: 'CONFIGURATION_ERROR' },
        );
      }

      const audio = await this.storage.getBuffer(asset.storageKey);
      const voice = this.config.get<string>('CONTENT_TTS_VOICE', 'af_heart');
      const speed = this.config.get<number>('CONTENT_TTS_SPEED', 1.0);
      const result = await this.alignment.align({
        text: page.text,
        audio,
        mimeType: asset.mimeType,
        voice: asset.voice || voice,
        speed,
      });

      await this.prisma.$transaction(async (tx) => {
        await tx.pageAlignment.upsert({
          where: { audioAssetId: asset.id },
          create: {
            pageId: input.pageId,
            audioAssetId: asset.id,
            formatVersion: 1,
            words: result.words as unknown as Prisma.InputJsonValue,
            wordCount: result.words.length,
          },
          update: {
            formatVersion: 1,
            words: result.words as unknown as Prisma.InputJsonValue,
            wordCount: result.words.length,
          },
        });
        const completed = await this.claims.completeStage(
          tx,
          claim.stageId,
          claim.leaseToken,
        );
        if (!completed || heartbeat.lost) {
          throw new ProviderError('Lease lost during alignment commit', {
            code: 'LEASE_LOST',
          });
        }
        await this.claims.completeAttempt(tx, claim.attemptId);
        await this.outbox.enqueue(tx, OUTBOX_EVENTS.RECONCILE_REQUESTED, {
          contentId: input.contentId,
          versionId: input.versionId,
          correlationId: input.correlationId,
        });
      });
      return { status: 'completed' };
    } catch (error) {
      const classified = classifyProcessingError(error);
      const code = (classified as { code: string }).code;
      if (code === 'LEASE_LOST' || heartbeat.lost) {
        this.logger.warn(
          `Alignment lease lost for page ${input.pageId}; discarding result`,
        );
        await this.claims.completeAttempt(
          this.prisma,
          claim.attemptId,
          'Lease lost',
        );
        return { status: 'skipped', reason: 'lease_lost' };
      }
      const baseMs = this.config.get<number>('CONTENT_RETRY_BASE_MS', 5000);
      const delay = nextRetryDelayMs(classified, claim.attemptNumber, baseMs);
      const recorded = await this.claims.failStage({
        stageId: claim.stageId,
        leaseToken: claim.leaseToken,
        error: classified,
        attemptNumber: claim.attemptNumber,
        maxAttempts: claim.maxAttempts,
        retryDelayMs: delay,
      });
      await this.claims.completeAttempt(
        this.prisma,
        claim.attemptId,
        classified.message,
      );
      if (!recorded) {
        return { status: 'skipped', reason: 'lease_lost' };
      }
      const terminal =
        !classified.retryable || claim.attemptNumber >= claim.maxAttempts;
      if (terminal) {
        await this.enqueueReconcile(input);
        return { status: 'failed_terminal' };
      }
      this.logger.debug(
        `Alignment for page ${input.pageId} will retry (${classified.code})`,
      );
      return { status: 'retry_scheduled' };
    } finally {
      heartbeat.stop();
    }
  }

  private async enqueueReconcile(input: AlignPageInput): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.outbox.enqueue(tx, OUTBOX_EVENTS.RECONCILE_REQUESTED, {
        contentId: input.contentId,
        versionId: input.versionId,
        correlationId: input.correlationId,
      });
    });
  }
}
