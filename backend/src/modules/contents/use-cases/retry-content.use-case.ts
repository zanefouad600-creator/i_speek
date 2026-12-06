import { BadRequestException, Injectable } from '@nestjs/common';
import {
  ContentStatus,
  ContentVersionStatus,
  ProcessingStageStatus,
  ProcessingStageType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { AUDIT_ACTIONS } from '../../audit/audit-actions.js';
import { OUTBOX_EVENTS } from '../contents.constants.js';
import { OutboxService } from '../processing/outbox.service.js';

export interface RetryContentInput {
  contentId: string;
  actorId: string;
  correlationId: string;
  pageId?: string;
}

/**
 * Resets only FAILED stages of the latest non-published version (or one
 * page). Completed synthesis/alignment is never reset: a failed alignment
 * retries alignment only, exactly as the stage separation requires.
 */
@Injectable()
export class RetryContentUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async execute(input: RetryContentInput): Promise<{ retriedStages: number }> {
    const content = await this.prisma.content.findUnique({
      where: { id: input.contentId },
      select: { id: true, publishedVersionId: true },
    });
    if (!content) {
      throw new BadRequestException('Content not found');
    }

    const version = await this.prisma.contentVersion.findFirst({
      where: {
        contentId: input.contentId,
        status: {
          in: [
            ContentVersionStatus.FAILED,
            ContentVersionStatus.PARTIALLY_FAILED,
            ContentVersionStatus.PROCESSING,
          ],
        },
        ...(input.pageId ? {} : {}),
      },
      orderBy: { versionNumber: 'desc' },
    });
    if (!version) {
      return { retriedStages: 0 };
    }

    return this.prisma.$transaction(async (tx) => {
      const stages = await tx.pageProcessingStage.findMany({
        where: {
          status: ProcessingStageStatus.FAILED,
          page: {
            versionId: version.id,
            ...(input.pageId ? { id: input.pageId } : {}),
          },
        },
        select: { id: true, pageId: true, type: true },
      });

      const synthesisByPage = new Map<string, string>();
      for (const s of stages) {
        if (s.type === ProcessingStageType.AUDIO_SYNTHESIS) {
          synthesisByPage.set(s.pageId, s.id);
        }
      }

      let retried = 0;
      for (const stage of stages) {
        if (stage.type === ProcessingStageType.ALIGNMENT) {
          // Only retry alignment when its synthesis is (still) completed.
          const synthesis = await tx.pageProcessingStage.findFirst({
            where: {
              pageId: stage.pageId,
              type: ProcessingStageType.AUDIO_SYNTHESIS,
            },
            select: { status: true },
          });
          if (synthesis?.status !== ProcessingStageStatus.COMPLETED) {
            continue;
          }
        }
        await tx.pageProcessingStage.update({
          where: { id: stage.id },
          data: {
            status: ProcessingStageStatus.PENDING,
            attemptCount: 0,
            leaseOwner: null,
            leaseToken: null,
            leaseExpiresAt: null,
            nextRetryAt: null,
            lastError: null,
            lastErrorCode: null,
            completedAt: null,
          },
        });
        retried++;
        await this.outbox.enqueue(
          tx,
          stage.type === ProcessingStageType.AUDIO_SYNTHESIS
            ? OUTBOX_EVENTS.SYNTHESIS_REQUESTED
            : OUTBOX_EVENTS.ALIGNMENT_REQUESTED,
          {
            contentId: input.contentId,
            versionId: version.id,
            pageId: stage.pageId,
            correlationId: input.correlationId,
          },
        );
      }

      if (retried > 0) {
        await tx.contentVersion.update({
          where: { id: version.id },
          data: {
            status: ContentVersionStatus.PROCESSING,
            errorSummary: null,
          },
        });
        await tx.content.update({
          where: { id: input.contentId },
          data: {
            status: content.publishedVersionId
              ? ContentStatus.READY
              : ContentStatus.PROCESSING,
          },
        });
        await this.audit.record(
          {
            actorId: input.actorId,
            action: AUDIT_ACTIONS.CONTENT_RETRIED,
            targetType: 'ContentVersion',
            targetId: version.id,
            after: { retriedStages: retried, pageId: input.pageId ?? null },
          },
          tx,
        );
      }
      return { retriedStages: retried };
    });
  }
}
