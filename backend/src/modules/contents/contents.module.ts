import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuditModule } from '../audit/audit.module.js';
import { CONTENT_QUEUES } from './contents.constants.js';
import { ContentsController } from './contents.controller.js';
import { DocumentExtractorDispatcher } from './extraction/document-extractor.js';
import { PdfDocumentExtractor } from './extraction/pdf-extractor.js';
import {
  DocxDocumentExtractor,
  TxtDocumentExtractor,
} from './extraction/text-extractors.js';
import { OutboxService } from './processing/outbox.service.js';
import { ReconciliationService } from './processing/reconciliation.service.js';
import { StageClaimService } from './processing/stage-claim.service.js';
import { ALIGNMENT_PROVIDER } from './providers/alignment.provider.js';
import { AUDIO_SYNTHESIS_PROVIDER } from './providers/audio-synthesis.provider.js';
import { AiEngineAlignmentProvider } from './providers/ai-engine-alignment.provider.js';
import { AiEngineAudioSynthesisProvider } from './providers/ai-engine-synthesis.provider.js';
import { MinioStorageService } from './storage/minio-storage.service.js';
import { STORAGE_SERVICE } from './storage/storage.service.js';
import { AlignPageAudioUseCase } from './use-cases/align-page-audio.use-case.js';
import { CancelContentUseCase } from './use-cases/cancel-content.use-case.js';
import { ExtractContentUseCase } from './use-cases/extract-content.use-case.js';
import { ReadContentUseCase } from './use-cases/read-content.use-case.js';
import { RetryContentUseCase } from './use-cases/retry-content.use-case.js';
import { SynthesizePageAudioUseCase } from './use-cases/synthesize-page-audio.use-case.js';
import { UploadContentUseCase } from './use-cases/upload-content.use-case.js';
import {
  AlignmentProcessor,
  ExtractionProcessor,
  MaintenanceProcessor,
  SynthesisProcessor,
} from './workers/content.processors.js';
import { OutboxDispatcherService } from './workers/outbox-dispatcher.service.js';
import { RecoverySchedulerService } from './workers/recovery-scheduler.service.js';

const QUEUE_NAMES = [
  CONTENT_QUEUES.EXTRACTION,
  CONTENT_QUEUES.PREPARATION,
  CONTENT_QUEUES.SYNTHESIS,
  CONTENT_QUEUES.ALIGNMENT,
  CONTENT_QUEUES.MAINTENANCE,
] as const;

@Module({
  imports: [
    ConfigModule,
    AuditModule,
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST', 'localhost'),
          port: config.get<number>('REDIS_PORT', 6379),
          password: config.get<string>('REDIS_PASSWORD') || undefined,
          maxRetriesPerRequest: null,
        },
      }),
    }),
    BullModule.registerQueue(...QUEUE_NAMES.map((name) => ({ name }))),
  ],
  controllers: [ContentsController],
  providers: [
    { provide: STORAGE_SERVICE, useClass: MinioStorageService },
    {
      provide: AUDIO_SYNTHESIS_PROVIDER,
      useClass: AiEngineAudioSynthesisProvider,
    },
    { provide: ALIGNMENT_PROVIDER, useClass: AiEngineAlignmentProvider },
    PdfDocumentExtractor,
    DocxDocumentExtractor,
    TxtDocumentExtractor,
    DocumentExtractorDispatcher,
    OutboxService,
    StageClaimService,
    ReconciliationService,
    UploadContentUseCase,
    ExtractContentUseCase,
    SynthesizePageAudioUseCase,
    AlignPageAudioUseCase,
    ReadContentUseCase,
    RetryContentUseCase,
    CancelContentUseCase,
    ExtractionProcessor,
    SynthesisProcessor,
    AlignmentProcessor,
    MaintenanceProcessor,
    OutboxDispatcherService,
    RecoverySchedulerService,
  ],
  exports: [STORAGE_SERVICE],
})
export class ContentsModule {}
