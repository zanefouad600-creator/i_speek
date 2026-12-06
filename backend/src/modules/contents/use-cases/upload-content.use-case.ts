import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { ContentStatus } from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { AUDIT_ACTIONS } from '../../audit/audit-actions.js';
import { originalObjectKey, OUTBOX_EVENTS } from '../contents.constants.js';
import { OutboxService } from '../processing/outbox.service.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.service.js';
import { Inject } from '@nestjs/common';
import {
  validateUploadFile,
  type UploadedFileLike,
} from '../validation/file-validation.js';

export interface UploadContentInput {
  userId: string;
  title: string;
  file: UploadedFileLike | undefined;
  correlationId: string;
}

export interface UploadContentResult {
  id: string;
  version: number;
  versionId: string;
  status: ContentStatus;
}

/**
 * Durable upload finalization: validate -> store original privately ->
 * one transaction creating Content + ContentVersion + Outbox event (and
 * audit rows). Redis/BullMQ unavailability cannot lose the request because
 * the outbox row commits with the state change. No processing is done here.
 */
@Injectable()
export class UploadContentUseCase {
  private readonly logger = new Logger(UploadContentUseCase.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  async execute(input: UploadContentInput): Promise<UploadContentResult> {
    const maxBytes = this.config.get<number>(
      'CONTENT_MAX_UPLOAD_BYTES',
      50 * 1024 * 1024,
    );
    const { extension, mimeType } = validateUploadFile(input.file, maxBytes);
    const buffer = input.file!.buffer;

    const contentId = randomUUID();
    const versionId = randomUUID();
    const checksumSha256 = createHash('sha256').update(buffer).digest('hex');
    const originalKey = originalObjectKey(contentId, 1, extension);

    const stored = await this.storage.put(originalKey, buffer, mimeType);

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.content.create({
          data: {
            id: contentId,
            title: input.title,
            status: ContentStatus.PENDING,
            createdById: input.userId,
          },
        });
        await tx.contentVersion.create({
          data: {
            id: versionId,
            contentId,
            versionNumber: 1,
            originalKey: stored.key,
            fileType: extension,
            mimeType,
            sizeBytes: buffer.length,
            checksumSha256,
          },
        });
        await this.outbox.enqueue(tx, OUTBOX_EVENTS.EXTRACTION_REQUESTED, {
          contentId,
          versionId,
          correlationId: input.correlationId,
        });
        await this.audit.record(
          {
            actorId: input.userId,
            action: AUDIT_ACTIONS.CONTENT_UPLOADED,
            targetType: 'Content',
            targetId: contentId,
            after: { title: input.title, fileType: extension, version: 1 },
          },
          tx,
        );
        await this.audit.record(
          {
            actorId: input.userId,
            action: AUDIT_ACTIONS.CONTENT_VERSION_CREATED,
            targetType: 'ContentVersion',
            targetId: versionId,
            after: { contentId, versionNumber: 1 },
          },
          tx,
        );
      });
    } catch (error) {
      // The transaction did not commit: remove the orphaned object so a
      // repeated upload (new IDs) never accumulates unreachable files.
      await this.storage.delete(originalKey).catch(() => undefined);
      throw error;
    }

    this.logger.log(
      `Content ${contentId} v1 uploaded (${extension}, ${buffer.length} bytes) correlation=${input.correlationId}`,
    );
    return {
      id: contentId,
      version: 1,
      versionId,
      status: ContentStatus.PENDING,
    };
  }
}
