import { BadRequestException, Injectable } from '@nestjs/common';
import {
  ContentStatus,
  ContentVersionStatus,
  ProcessingStageStatus,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { AUDIT_ACTIONS } from '../../audit/audit-actions.js';

/**
 * Cancels in-flight processing of the latest unpublished version. Leases
 * are cleared so any running worker fails its conditional completion and
 * can never commit. A previously published version stays readable.
 */
@Injectable()
export class CancelContentUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async execute(input: {
    contentId: string;
    actorId: string;
  }): Promise<{ cancelled: boolean }> {
    const content = await this.prisma.content.findUnique({
      where: { id: input.contentId },
      select: { id: true, publishedVersionId: true, status: true },
    });
    if (!content) {
      throw new BadRequestException('Content not found');
    }

    return this.prisma.$transaction(async (tx) => {
      const version = await tx.contentVersion.findFirst({
        where: {
          contentId: input.contentId,
          status: {
            notIn: [ContentVersionStatus.READY, ContentVersionStatus.CANCELLED],
          },
        },
        orderBy: { versionNumber: 'desc' },
        select: { id: true },
      });

      if (version) {
        await tx.pageProcessingStage.updateMany({
          where: {
            page: { versionId: version.id },
            status: {
              in: [
                ProcessingStageStatus.PENDING,
                ProcessingStageStatus.RUNNING,
                ProcessingStageStatus.RETRY_WAIT,
              ],
            },
          },
          data: {
            status: ProcessingStageStatus.CANCELLED,
            leaseOwner: null,
            leaseToken: null,
            leaseExpiresAt: null,
            nextRetryAt: null,
          },
        });
        await tx.contentVersion.update({
          where: { id: version.id },
          data: { status: ContentVersionStatus.CANCELLED },
        });
      }

      await tx.content.update({
        where: { id: input.contentId },
        data: {
          status: content.publishedVersionId
            ? ContentStatus.READY
            : ContentStatus.CANCELLED,
        },
      });

      await this.audit.record(
        {
          actorId: input.actorId,
          action: AUDIT_ACTIONS.CONTENT_CANCELLED,
          targetType: 'Content',
          targetId: input.contentId,
          after: { versionId: version?.id ?? null },
        },
        tx,
      );
      return { cancelled: true };
    });
  }
}
