import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import type { ContentJobPayload } from '../contents.constants.js';
import { CONTENT_QUEUES } from '../contents.constants.js';
import { ExtractContentUseCase } from '../use-cases/extract-content.use-case.js';
import { SynthesizePageAudioUseCase } from '../use-cases/synthesize-page-audio.use-case.js';
import { AlignPageAudioUseCase } from '../use-cases/align-page-audio.use-case.js';
import { ReconciliationService } from '../processing/reconciliation.service.js';

function workerId(queue: string): string {
  return `${queue}-${process.pid}`;
}

@Injectable()
@Processor(CONTENT_QUEUES.EXTRACTION)
export class ExtractionProcessor extends WorkerHost {
  private readonly logger = new Logger(ExtractionProcessor.name);

  constructor(
    private readonly extract: ExtractContentUseCase,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<ContentJobPayload>): Promise<void> {
    if (!this.config.get<boolean>('CONTENT_PROCESSING_ENABLED', true)) {
      return;
    }
    const outcome = await this.extract.execute({
      contentId: job.data.contentId,
      versionId: job.data.versionId,
      correlationId: job.data.correlationId,
    });
    this.logger.debug(`Extraction job ${job.id}: ${outcome.status}`);
  }
}

@Injectable()
@Processor(CONTENT_QUEUES.SYNTHESIS)
export class SynthesisProcessor extends WorkerHost {
  constructor(
    private readonly synthesize: SynthesizePageAudioUseCase,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<ContentJobPayload>): Promise<void> {
    if (!this.config.get<boolean>('CONTENT_PROCESSING_ENABLED', true)) {
      return;
    }
    if (!job.data.pageId) {
      return;
    }
    await this.synthesize.execute({
      contentId: job.data.contentId,
      versionId: job.data.versionId,
      pageId: job.data.pageId,
      correlationId: job.data.correlationId,
      workerId: workerId('synthesis'),
    });
  }
}

@Injectable()
@Processor(CONTENT_QUEUES.ALIGNMENT)
export class AlignmentProcessor extends WorkerHost {
  constructor(
    private readonly align: AlignPageAudioUseCase,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<ContentJobPayload>): Promise<void> {
    if (!this.config.get<boolean>('CONTENT_PROCESSING_ENABLED', true)) {
      return;
    }
    if (!job.data.pageId) {
      return;
    }
    await this.align.execute({
      contentId: job.data.contentId,
      versionId: job.data.versionId,
      pageId: job.data.pageId,
      correlationId: job.data.correlationId,
      workerId: workerId('alignment'),
    });
  }
}

@Injectable()
@Processor(CONTENT_QUEUES.MAINTENANCE)
export class MaintenanceProcessor extends WorkerHost {
  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<ContentJobPayload>): Promise<void> {
    if (!this.config.get<boolean>('CONTENT_PROCESSING_ENABLED', true)) {
      return;
    }
    await this.reconciliation.reconcileVersion(job.data.versionId);
  }
}
