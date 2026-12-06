import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ContentVersionStatus,
  ProcessingStageType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { audioObjectKey, OUTBOX_EVENTS } from '../contents.constants.js';
import { OutboxService } from '../processing/outbox.service.js';
import { StageClaimService } from '../processing/stage-claim.service.js';
import { LeaseHeartbeat } from '../processing/lease-heartbeat.js';
import {
  classifyProcessingError,
  nextRetryDelayMs,
} from '../processing/retry-policy.js';
import { ProviderError } from '../providers/provider-errors.js';
import {
  AUDIO_SYNTHESIS_PROVIDER,
  synthesisFingerprint,
  type AudioSynthesisProvider,
} from '../providers/audio-synthesis.provider.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.service.js';

export interface SynthesizePageInput {
  contentId: string;
  versionId: string;
  pageId: string;
  correlationId: string;
  workerId: string;
}

export type SynthesizeOutcome =
  | { status: 'completed'; reused: boolean }
  | { status: 'skipped'; reason: string }
  | { status: 'retry_scheduled' }
  | { status: 'failed_terminal' };

/**
 * Synthesizes one page's audio under a database lease. Successful audio is
 * persisted as an AudioAsset (deduplicated by deterministic fingerprint) in
 * the same transaction that completes the stage and schedules alignment,
 * so alignment can retry independently without repeating synthesis.
 */
@Injectable()
export class SynthesizePageAudioUseCase {
  private readonly logger = new Logger(SynthesizePageAudioUseCase.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly claims: StageClaimService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService,
    @Inject(AUDIO_SYNTHESIS_PROVIDER)
    private readonly synthesis: AudioSynthesisProvider,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  async execute(input: SynthesizePageInput): Promise<SynthesizeOutcome> {
    const stage = await this.prisma.pageProcessingStage.findFirst({
      where: {
        pageId: input.pageId,
        type: ProcessingStageType.AUDIO_SYNTHESIS,
      },
      select: { id: true },
    });
    if (!stage) {
      return { status: 'skipped', reason: 'stage_not_found' };
    }

    const claim = await this.claims.claimStage({
      stageId: stage.id,
      stageType: ProcessingStageType.AUDIO_SYNTHESIS,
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
          pageNumber: true,
          version: {
            select: {
              id: true,
              contentId: true,
              versionNumber: true,
              status: true,
            },
          },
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

      const voice = this.config.get<string>('CONTENT_TTS_VOICE', 'af_heart');
      const speed = this.config.get<number>('CONTENT_TTS_SPEED', 1.0);
      const fingerprint = synthesisFingerprint({
        text: page.text,
        provider: this.synthesis.provider,
        model: this.synthesis.model,
        voice,
        language: 'en',
        format: 'wav',
        speed,
      });

      const existing = await this.prisma.audioAsset.findUnique({
        where: { pageId_fingerprint: { pageId: input.pageId, fingerprint } },
        select: { id: true, storageKey: true, sizeBytes: true },
      });

      let reused = false;
      if (existing) {
        const head = await this.storage.head(existing.storageKey);
        reused = head !== null && head.sizeBytes === existing.sizeBytes;
      }

      if (!existing || !reused) {
        const result = await this.synthesis.synthesize({
          text: page.text,
          voice,
          speed,
          language: 'en',
        });
        const key = audioObjectKey(
          page.version.contentId,
          page.version.versionNumber,
          page.pageNumber,
          fingerprint,
          result.format,
        );
        const stored = await this.storage.put(
          key,
          result.audio,
          result.mimeType,
        );

        await this.prisma.$transaction(async (tx) => {
          await tx.audioAsset.upsert({
            where: {
              pageId_fingerprint: { pageId: input.pageId, fingerprint },
            },
            create: {
              pageId: input.pageId,
              storageKey: stored.key,
              mimeType: result.mimeType,
              format: result.format,
              sizeBytes: stored.sizeBytes,
              checksumSha256: stored.checksumSha256,
              durationSeconds: result.durationSeconds ?? null,
              sampleRate: result.sampleRate ?? null,
              provider: this.synthesis.provider,
              model: this.synthesis.model,
              voice,
              language: 'en',
              fingerprint,
            },
            update: {
              storageKey: stored.key,
              mimeType: result.mimeType,
              format: result.format,
              sizeBytes: stored.sizeBytes,
              checksumSha256: stored.checksumSha256,
              durationSeconds: result.durationSeconds ?? null,
              sampleRate: result.sampleRate ?? null,
              provider: this.synthesis.provider,
              model: this.synthesis.model,
              voice,
              language: 'en',
            },
          });
          const completed = await this.claims.completeStage(
            tx,
            claim.stageId,
            claim.leaseToken,
          );
          if (!completed || heartbeat.lost) {
            throw new ProviderError('Lease lost during synthesis commit', {
              code: 'LEASE_LOST',
            });
          }
          await this.claims.completeAttempt(tx, claim.attemptId);
          await this.outbox.enqueue(tx, OUTBOX_EVENTS.ALIGNMENT_REQUESTED, {
            contentId: input.contentId,
            versionId: input.versionId,
            pageId: input.pageId,
            correlationId: input.correlationId,
          });
        });
        return { status: 'completed', reused: false };
      }

      // Verified existing audio: complete the stage and schedule alignment
      // without calling the provider again.
      await this.prisma.$transaction(async (tx) => {
        const completed = await this.claims.completeStage(
          tx,
          claim.stageId,
          claim.leaseToken,
        );
        if (!completed || heartbeat.lost) {
          throw new ProviderError('Lease lost during synthesis commit', {
            code: 'LEASE_LOST',
          });
        }
        await this.claims.completeAttempt(tx, claim.attemptId);
        await this.outbox.enqueue(tx, OUTBOX_EVENTS.ALIGNMENT_REQUESTED, {
          contentId: input.contentId,
          versionId: input.versionId,
          pageId: input.pageId,
          correlationId: input.correlationId,
        });
      });
      return { status: 'completed', reused: true };
    } catch (error) {
      const classified = classifyProcessingError(error);
      const leaseLostCode = (classified as { code: string }).code;
      if (leaseLostCode === 'LEASE_LOST' || heartbeat.lost) {
        this.logger.warn(
          `Synthesis lease lost for page ${input.pageId}; discarding result`,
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
      return { status: 'retry_scheduled' };
    } finally {
      heartbeat.stop();
    }
  }

  private async enqueueReconcile(input: SynthesizePageInput): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.outbox.enqueue(tx, OUTBOX_EVENTS.RECONCILE_REQUESTED, {
        contentId: input.contentId,
        versionId: input.versionId,
        correlationId: input.correlationId,
      });
    });
  }
}
