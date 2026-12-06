/* eslint-disable @typescript-eslint/require-await -- hand-rolled in-memory fakes resolve immediately by design */
import {
  countWords,
  splitTextIntoChunks,
} from '../../src/modules/contents/extraction/page-splitter.js';
import {
  hasValidSignature,
  validateUploadFile,
} from '../../src/modules/contents/validation/file-validation.js';
import {
  classifyProcessingError,
  computeBackoffMs,
} from '../../src/modules/contents/processing/retry-policy.js';
import { ProviderError } from '../../src/modules/contents/providers/provider-errors.js';
import {
  normalizeAlignment,
  validateAlignmentWords,
} from '../../src/modules/contents/providers/alignment.provider.js';
import { synthesisFingerprint } from '../../src/modules/contents/providers/audio-synthesis.provider.js';
import {
  deriveProgress,
  deriveVersionOutcome,
  pageStatusFromStages,
} from '../../src/modules/contents/processing/reconciliation.service.js';
import {
  ProcessingStageStatus,
  ProcessingStageType,
} from '../../src/generated/prisma/enums.js';
import { UploadContentUseCase } from '../../src/modules/contents/use-cases/upload-content.use-case.js';
import { OutboxService } from '../../src/modules/contents/processing/outbox.service.js';
import { AlignPageAudioUseCase } from '../../src/modules/contents/use-cases/align-page-audio.use-case.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { ConfigService } from '@nestjs/config';
import type { StorageService } from '../../src/modules/contents/storage/storage.service.js';
import type { StageClaimService } from '../../src/modules/contents/processing/stage-claim.service.js';
import type { AlignmentProvider } from '../../src/modules/contents/providers/alignment.provider.js';

const configFake = {
  get: (_key: string, fallback?: unknown) => fallback,
} as unknown as ConfigService;

describe('page splitter', () => {
  it('keeps chunks within the limit and never merges across paragraphs', () => {
    const text = 'First paragraph stays together.\n\nSecond paragraph here.';
    const chunks = splitTextIntoChunks(text, 1000);
    expect(chunks).toEqual([
      'First paragraph stays together.',
      'Second paragraph here.',
    ]);
  });

  it('respects sentence boundaries when packing a paragraph', () => {
    const text = 'One two three. Four five six. Seven eight nine.';
    const chunks = splitTextIntoChunks(text, 20);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(20);
    }
    expect(chunks.join(' ')).toBe(text);
  });

  it('splits an overlong sentence at word boundaries', () => {
    const word = 'word';
    const text = Array.from({ length: 30 }, () => word).join(' ') + '.';
    const chunks = splitTextIntoChunks(text, 25);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(25);
      expect(chunk).not.toContain('..');
    }
  });

  it('counts words', () => {
    expect(countWords('  hello   brave world ')).toBe(3);
    expect(countWords('   ')).toBe(0);
  });
});

describe('file validation', () => {
  it('accepts a real PDF signature and rejects mismatches', () => {
    const pdf = Buffer.from('%PDF-1.7\nsome body', 'latin1');
    expect(hasValidSignature('pdf', pdf)).toBe(true);
    expect(hasValidSignature('pdf', Buffer.from('not a pdf'))).toBe(false);
    expect(
      validateUploadFile(
        {
          buffer: pdf,
          mimetype: 'application/pdf',
          originalname: 'a.pdf',
          size: pdf.length,
        },
        1024 * 1024,
      ).extension,
    ).toBe('pdf');
  });

  it('rejects text files containing NUL bytes', () => {
    const bad = Buffer.from([0x68, 0x00, 0x69]);
    expect(hasValidSignature('txt', bad)).toBe(false);
  });

  it('rejects oversize and wrong-mime uploads', () => {
    const pdf = Buffer.from('%PDF-1.7 body', 'latin1');
    expect(() =>
      validateUploadFile(
        {
          buffer: pdf,
          mimetype: 'application/pdf',
          originalname: 'a.pdf',
          size: pdf.length,
        },
        4,
      ),
    ).toThrow();
    expect(() =>
      validateUploadFile(
        {
          buffer: pdf,
          mimetype: 'text/plain',
          originalname: 'a.pdf',
          size: pdf.length,
        },
        1024,
      ),
    ).toThrow();
  });
});

describe('retry policy', () => {
  it('classifies provider failures', () => {
    expect(
      classifyProcessingError(
        new ProviderError('slow down', { status: 429, retryAfterMs: 2000 }),
      ),
    ).toMatchObject({
      code: 'PROVIDER_RATE_LIMITED',
      retryable: true,
      retryAfterMs: 2000,
    });
    expect(
      classifyProcessingError(new ProviderError('down', { status: 503 })),
    ).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
    expect(
      classifyProcessingError(new ProviderError('bad voice', { status: 400 })),
    ).toMatchObject({ code: 'PROVIDER_BAD_REQUEST', retryable: false });
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(classifyProcessingError(abort)).toMatchObject({
      code: 'PROVIDER_TIMEOUT',
      retryable: true,
    });
    expect(
      classifyProcessingError(
        new ProviderError('junk', { code: 'INVALID_ALIGNMENT' }),
      ),
    ).toMatchObject({ code: 'INVALID_ALIGNMENT', retryable: false });
  });

  it('computes exponential backoff deterministically and honors Retry-After', () => {
    const noJitter = { random: () => 0 };
    expect(computeBackoffMs({ baseMs: 1000, attempt: 1, ...noJitter })).toBe(
      1000,
    );
    expect(computeBackoffMs({ baseMs: 1000, attempt: 2, ...noJitter })).toBe(
      2000,
    );
    expect(computeBackoffMs({ baseMs: 1000, attempt: 3, ...noJitter })).toBe(
      4000,
    );
    expect(
      computeBackoffMs({
        baseMs: 1000,
        attempt: 1,
        retryAfterMs: 12345,
        ...noJitter,
      }),
    ).toBe(12345);
  });
});

describe('alignment normalization and validation', () => {
  it('accepts well-ordered words within duration', () => {
    const normalized = normalizeAlignment(
      [
        { word: 'Hello', start: 0, end: 0.3 },
        { word: 'world', start: 0.35, end: 0.9 },
      ],
      1.0,
    );
    expect(normalized.formatVersion).toBe(1);
    expect(normalized.words).toHaveLength(2);
  });

  it('rejects inverted ranges, out-of-order words, and overruns', () => {
    expect(() =>
      validateAlignmentWords([{ word: 'x', start: 0.5, end: 0.4 }], 2),
    ).toThrow();
    expect(() =>
      validateAlignmentWords(
        [
          { word: 'a', start: 0.5, end: 0.6 },
          { word: 'b', start: 0.2, end: 0.3 },
        ],
        2,
      ),
    ).toThrow();
    expect(() =>
      validateAlignmentWords([{ word: 'x', start: 0, end: 5 }], 2),
    ).toThrow();
    expect(() =>
      normalizeAlignment([{ word: 'x', start: -1, end: 0.2 }]),
    ).toThrow();
    expect(() => normalizeAlignment('nope')).toThrow();
  });
});

describe('synthesis fingerprint', () => {
  const base = {
    text: 'Hello world',
    provider: 'ai-engine',
    model: 'kokoro',
    voice: 'af_heart',
    language: 'en',
    format: 'wav',
    speed: 1,
  };

  it('is deterministic and settings-sensitive', () => {
    expect(synthesisFingerprint(base)).toBe(synthesisFingerprint({ ...base }));
    expect(synthesisFingerprint(base)).not.toBe(
      synthesisFingerprint({ ...base, voice: 'am_adam' }),
    );
    expect(synthesisFingerprint(base)).not.toBe(
      synthesisFingerprint({ ...base, text: 'Hello world!' }),
    );
  });
});

describe('progress derivation', () => {
  const stage = (
    pageId: string,
    type: ProcessingStageType,
    status: ProcessingStageStatus,
  ) => ({ pageId, type, status });

  it('marks a page complete only when both stages completed', () => {
    const stages = [
      stage(
        'p1',
        ProcessingStageType.AUDIO_SYNTHESIS,
        ProcessingStageStatus.COMPLETED,
      ),
      stage(
        'p1',
        ProcessingStageType.ALIGNMENT,
        ProcessingStageStatus.COMPLETED,
      ),
      stage(
        'p2',
        ProcessingStageType.AUDIO_SYNTHESIS,
        ProcessingStageStatus.COMPLETED,
      ),
      stage('p2', ProcessingStageType.ALIGNMENT, ProcessingStageStatus.FAILED),
    ];
    const progress = deriveProgress(['p1', 'p2'], stages);
    expect(progress.completedPages).toBe(1);
    expect(progress.failedPages).toBe(1);
    expect(deriveVersionOutcome(progress, 0)).toBe('PARTIALLY_FAILED');
    expect(pageStatusFromStages(stages.slice(0, 2))).toBe('COMPLETED');
    expect(pageStatusFromStages(stages.slice(2))).toBe('FAILED');
  });

  it('requires all pages complete for READY', () => {
    const stages = [
      stage(
        'p1',
        ProcessingStageType.AUDIO_SYNTHESIS,
        ProcessingStageStatus.COMPLETED,
      ),
      stage(
        'p1',
        ProcessingStageType.ALIGNMENT,
        ProcessingStageStatus.COMPLETED,
      ),
    ];
    const progress = deriveProgress(['p1'], stages);
    expect(deriveVersionOutcome(progress, 0)).toBe('READY');
  });
});

describe('UploadContentUseCase', () => {
  it('stores the original and creates content, version, and outbox event atomically', async () => {
    const putKeys: string[] = [];
    const deletedKeys: string[] = [];
    const created: string[] = [];
    const outboxEvents: Array<Record<string, unknown>> = [];

    const storage = {
      put: async (key: string) => {
        await Promise.resolve();
        putKeys.push(key);
        return { key, sizeBytes: 12, checksumSha256: 'abc' };
      },
      delete: async (key: string) => {
        await Promise.resolve();
        deletedKeys.push(key);
      },
    } as unknown as StorageService;

    const tx = {
      content: {
        create: async () => {
          created.push('content');
          return {};
        },
      },
      contentVersion: {
        create: async () => {
          created.push('version');
          return {};
        },
      },
      outboxEvent: {
        create: async (args: { data: Record<string, unknown> }) => {
          outboxEvents.push(args.data);
          return { id: 'evt-1' };
        },
      },
    };
    const prisma = {
      $transaction: async (cb: (client: unknown) => Promise<unknown>) => cb(tx),
    } as unknown as PrismaService;
    const audit = {
      record: async () => undefined,
    } as unknown as AuditService;

    const useCase = new UploadContentUseCase(
      prisma,
      new OutboxService(),
      audit,
      configFake,
      storage,
    );

    const buffer = Buffer.from('hello world\n', 'utf8');
    const result = await useCase.execute({
      userId: 'user-1',
      title: 'Greeting',
      file: {
        buffer,
        mimetype: 'text/plain',
        originalname: 'greeting.txt',
        size: buffer.length,
      },
      correlationId: 'corr-1',
    });

    expect(result.version).toBe(1);
    expect(result.status).toBe('PENDING');
    expect(putKeys).toHaveLength(1);
    expect(putKeys[0]).toContain('/versions/1/original.txt');
    expect(created).toEqual(['content', 'version']);
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0]?.eventType).toBe('content.extraction_requested');
    expect(deletedKeys).toHaveLength(0);
  });

  it('deletes the stored object when the transaction fails', async () => {
    const deletedKeys: string[] = [];
    const storage = {
      put: async (key: string) => ({ key, sizeBytes: 3, checksumSha256: 'x' }),
      delete: async (key: string) => {
        deletedKeys.push(key);
      },
    } as unknown as StorageService;
    const prisma = {
      $transaction: async () => {
        throw new Error('tx failed');
      },
    } as unknown as PrismaService;
    const audit = { record: async () => undefined } as unknown as AuditService;
    const useCase = new UploadContentUseCase(
      prisma,
      new OutboxService(),
      audit,
      configFake,
      storage,
    );
    const buffer = Buffer.from('abc', 'utf8');
    await expect(
      useCase.execute({
        userId: 'user-1',
        title: 'T',
        file: {
          buffer,
          mimetype: 'text/plain',
          originalname: 'a.txt',
          size: 3,
        },
        correlationId: 'c',
      }),
    ).rejects.toThrow('tx failed');
    expect(deletedKeys).toHaveLength(1);
  });
});

describe('AlignPageAudioUseCase failure isolation', () => {
  it('preserves completed synthesis and schedules only an alignment retry', async () => {
    const failCalls: unknown[] = [];
    const claims = {
      claimStage: async () => ({
        stageId: 'stage-1',
        pageId: 'page-1',
        stageType: ProcessingStageType.ALIGNMENT,
        leaseToken: 'tok',
        attemptId: 'attempt-1',
        attemptNumber: 1,
        maxAttempts: 3,
      }),
      renewLease: async () => true,
      completeAttempt: async () => undefined,
      releaseStage: async () => true,
      failStage: async (args: unknown) => {
        failCalls.push(args);
        return true;
      },
    } as unknown as StageClaimService;

    const prisma = {
      pageProcessingStage: {
        findFirst: async () => ({ id: 'stage-1' }),
      },
      contentPage: {
        findUnique: async () => ({
          text: 'Hello world',
          version: { id: 'v1', status: 'PROCESSING' },
        }),
      },
      audioAsset: {
        findFirst: async () => ({
          id: 'asset-1',
          storageKey: 'contents/x/audio.wav',
          mimeType: 'audio/wav',
          voice: 'af_heart',
        }),
      },
      $transaction: async (cb: (client: unknown) => Promise<unknown>) =>
        cb({
          pageAlignment: { upsert: async () => ({}) },
          outboxEvent: { create: async () => ({ id: 'e' }) },
        }),
    } as unknown as PrismaService;

    const alignment = {
      provider: 'ai-engine',
      align: async () => {
        throw new ProviderError('engine unavailable', { status: 503 });
      },
    } as unknown as AlignmentProvider;

    const storage = {
      getBuffer: async () => Buffer.from('RIFF....WAVE'),
    } as unknown as StorageService;

    const useCase = new AlignPageAudioUseCase(
      prisma,
      claims,
      new OutboxService(),
      configFake,
      alignment,
      storage,
    );

    const outcome = await useCase.execute({
      contentId: 'c1',
      versionId: 'v1',
      pageId: 'page-1',
      correlationId: 'corr',
      workerId: 'w1',
    });

    expect(outcome.status).toBe('retry_scheduled');
    expect(failCalls).toHaveLength(1);
    // The synthesis stage/asset are untouched: failure recorded only on the
    // alignment stage claim.
    expect((failCalls[0] as { stageId: string }).stageId).toBe('stage-1');
  });
});
