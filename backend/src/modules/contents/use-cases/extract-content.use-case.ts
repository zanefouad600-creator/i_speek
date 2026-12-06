import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ContentStatus,
  ContentVersionStatus,
  ProcessingStageType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { AUDIT_ACTIONS } from '../../audit/audit-actions.js';
import { OUTBOX_EVENTS } from '../contents.constants.js';
import type { AllowedFileExtension } from '../contents.constants.js';
import { DocumentExtractorDispatcher } from '../extraction/document-extractor.js';
import {
  countWords,
  splitTextIntoChunks,
} from '../extraction/page-splitter.js';
import { OutboxService } from '../processing/outbox.service.js';
import {
  classifyProcessingError,
  type ClassifiedProcessingError,
} from '../processing/retry-policy.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.service.js';
import { ProviderError } from '../providers/provider-errors.js';

export interface ExtractContentInput {
  contentId: string;
  versionId: string;
  correlationId: string;
}

export type ExtractContentOutcome =
  | { status: 'prepared'; pageCount: number }
  | { status: 'already_prepared' }
  | { status: 'skipped'; reason: string };

/**
 * Extraction + page preparation. Idempotent: a version that already has
 * pages is left untouched, so duplicate BullMQ deliveries, dispatcher
 * crashes, and recovery re-publication are all safe.
 */
@Injectable()
export class ExtractContentUseCase {
  private readonly logger = new Logger(ExtractContentUseCase.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly extractor: DocumentExtractorDispatcher,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  async execute(input: ExtractContentInput): Promise<ExtractContentOutcome> {
    const version = await this.prisma.contentVersion.findUnique({
      where: { id: input.versionId },
      select: {
        id: true,
        contentId: true,
        status: true,
        fileType: true,
        originalKey: true,
      },
    });
    if (!version || version.contentId !== input.contentId) {
      return { status: 'skipped', reason: 'version_not_found' };
    }
    if (version.status === ContentVersionStatus.CANCELLED) {
      return { status: 'skipped', reason: 'cancelled' };
    }

    const existingPageCount = await this.prisma.contentPage.count({
      where: { versionId: version.id },
    });
    if (existingPageCount > 0) {
      return { status: 'already_prepared' };
    }

    // Claim the EXTRACTING transition; a concurrent duplicate delivery that
    // loses the race simply observes the in-progress state next time.
    const claimed = await this.prisma.contentVersion.updateMany({
      where: {
        id: version.id,
        status: {
          in: [ContentVersionStatus.PENDING, ContentVersionStatus.EXTRACTING],
        },
      },
      data: { status: ContentVersionStatus.EXTRACTING },
    });
    if (claimed.count === 0) {
      return { status: 'skipped', reason: 'not_pending' };
    }

    try {
      const buffer = await this.storage.getBuffer(version.originalKey);
      const extension = version.fileType as AllowedFileExtension;
      const extracted = await this.extractor.extract(extension, buffer);
      const maxChars = this.config.get<number>('CONTENT_PAGE_MAX_CHARS', 1500);
      const maxAttempts = this.config.get<number>(
        'CONTENT_STAGE_MAX_ATTEMPTS',
        3,
      );

      const logicalPages: string[] = [];
      for (const sourcePage of extracted) {
        for (const chunk of splitTextIntoChunks(sourcePage.text, maxChars)) {
          if (chunk.trim().length > 0) {
            logicalPages.push(chunk);
          }
        }
      }
      if (logicalPages.length === 0) {
        throw new ProviderError('Document produced no readable pages', {
          code: 'EMPTY_DOCUMENT',
        });
      }

      await this.prisma.$transaction(async (tx) => {
        for (const [index, text] of logicalPages.entries()) {
          const page = await tx.contentPage.create({
            data: {
              versionId: version.id,
              pageNumber: index + 1,
              text,
              charCount: text.length,
              wordCount: countWords(text),
            },
            select: { id: true },
          });
          await tx.pageProcessingStage.createMany({
            data: [
              {
                pageId: page.id,
                type: ProcessingStageType.AUDIO_SYNTHESIS,
                maxAttempts,
              },
              {
                pageId: page.id,
                type: ProcessingStageType.ALIGNMENT,
                maxAttempts,
              },
            ],
          });
          await this.outbox.enqueue(tx, OUTBOX_EVENTS.SYNTHESIS_REQUESTED, {
            contentId: version.contentId,
            versionId: version.id,
            pageId: page.id,
            correlationId: input.correlationId,
          });
        }

        await tx.contentVersion.update({
          where: { id: version.id },
          data: {
            status: ContentVersionStatus.PROCESSING,
            pageCount: logicalPages.length,
          },
        });
        const content = await tx.content.findUnique({
          where: { id: version.contentId },
          select: { publishedVersionId: true },
        });
        await tx.content.update({
          where: { id: version.contentId },
          data: {
            status: content?.publishedVersionId
              ? ContentStatus.READY
              : ContentStatus.PROCESSING,
          },
        });
        await this.audit.record(
          {
            actorId: null,
            action: AUDIT_ACTIONS.CONTENT_PROCESSING_STARTED,
            targetType: 'ContentVersion',
            targetId: version.id,
            after: { pageCount: logicalPages.length },
          },
          tx,
        );
      });

      this.logger.log(
        `Version ${version.id} prepared: ${logicalPages.length} pages`,
      );
      return { status: 'prepared', pageCount: logicalPages.length };
    } catch (error) {
      const classified = classifyProcessingError(error);
      await this.handleExtractionFailure(
        version.id,
        version.contentId,
        classified,
      );
      if (classified.retryable) {
        // Let BullMQ retry the delivery; recovery also re-publishes stuck
        // EXTRACTING versions, and re-execution is idempotent.
        throw error;
      }
      return { status: 'skipped', reason: classified.code };
    }
  }

  private async handleExtractionFailure(
    versionId: string,
    contentId: string,
    classified: ClassifiedProcessingError,
  ): Promise<void> {
    if (classified.retryable) {
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.contentVersion.updateMany({
        where: {
          id: versionId,
          status: { not: ContentVersionStatus.CANCELLED },
        },
        data: {
          status: ContentVersionStatus.FAILED,
          errorSummary: classified.message,
        },
      });
      const content = await tx.content.findUnique({
        where: { id: contentId },
        select: { publishedVersionId: true },
      });
      if (!content?.publishedVersionId) {
        await tx.content.update({
          where: { id: contentId },
          data: { status: ContentStatus.FAILED },
        });
      }
      await this.audit.record(
        {
          actorId: null,
          action: AUDIT_ACTIONS.CONTENT_PROCESSING_FAILED,
          targetType: 'ContentVersion',
          targetId: versionId,
          after: { code: classified.code, message: classified.message },
        },
        tx,
      );
    });
  }
}
