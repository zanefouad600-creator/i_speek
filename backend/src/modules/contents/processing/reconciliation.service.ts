import { Injectable, Logger } from '@nestjs/common';
import {
  ContentStatus,
  ContentVersionStatus,
  PageStatus,
  ProcessingStageStatus,
  ProcessingStageType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../../modules/audit/audit.service.js';
import { AUDIT_ACTIONS } from '../../../modules/audit/audit-actions.js';

export interface StageSnapshot {
  pageId: string;
  type: ProcessingStageType;
  status: ProcessingStageStatus;
}

export interface DerivedProgress {
  totalPages: number;
  completedPages: number;
  failedPages: number;
  processingPages: number;
  pendingPages: number;
  synthesisCompleted: number;
  alignmentCompleted: number;
}

export type DerivedVersionOutcome =
  'PROCESSING' | 'READY' | 'PARTIALLY_FAILED' | 'FAILED';

/** Pure derivation of page/version progress from stage snapshots. */
export function deriveProgress(
  pageIds: readonly string[],
  stages: readonly StageSnapshot[],
): DerivedProgress {
  const byPage = new Map<string, StageSnapshot[]>();
  let synthesisCompleted = 0;
  let alignmentCompleted = 0;
  for (const stage of stages) {
    const list = byPage.get(stage.pageId) ?? [];
    list.push(stage);
    byPage.set(stage.pageId, list);
    if (stage.status === ProcessingStageStatus.COMPLETED) {
      if (stage.type === ProcessingStageType.AUDIO_SYNTHESIS) {
        synthesisCompleted++;
      } else {
        alignmentCompleted++;
      }
    }
  }

  let completedPages = 0;
  let failedPages = 0;
  let processingPages = 0;
  let pendingPages = 0;

  for (const pageId of pageIds) {
    const pageStages = byPage.get(pageId) ?? [];
    const completed = pageStages.filter(
      (s) => s.status === ProcessingStageStatus.COMPLETED,
    ).length;
    const failed = pageStages.some(
      (s) => s.status === ProcessingStageStatus.FAILED,
    );
    const active = pageStages.some(
      (s) =>
        s.status === ProcessingStageStatus.RUNNING ||
        s.status === ProcessingStageStatus.RETRY_WAIT,
    );
    if (
      pageStages.length > 0 &&
      completed === pageStages.length &&
      pageStages.length >= 2
    ) {
      completedPages++;
    } else if (failed && !active) {
      failedPages++;
    } else if (active) {
      processingPages++;
    } else {
      pendingPages++;
    }
  }

  return {
    totalPages: pageIds.length,
    completedPages,
    failedPages,
    processingPages,
    pendingPages,
    synthesisCompleted,
    alignmentCompleted,
  };
}

export function deriveVersionOutcome(
  progress: DerivedProgress,
  activeStages: number,
): DerivedVersionOutcome {
  if (
    progress.totalPages > 0 &&
    progress.completedPages === progress.totalPages
  ) {
    return 'READY';
  }
  if (
    activeStages > 0 ||
    progress.pendingPages > 0 ||
    progress.processingPages > 0
  ) {
    return 'PROCESSING';
  }
  if (progress.failedPages > 0 && progress.completedPages > 0) {
    return 'PARTIALLY_FAILED';
  }
  if (progress.failedPages > 0) {
    return 'FAILED';
  }
  return 'PROCESSING';
}

export function pageStatusFromStages(
  stages: readonly StageSnapshot[],
): PageStatus {
  if (stages.length === 0) {
    return PageStatus.PENDING;
  }
  const completed = stages.filter(
    (s) => s.status === ProcessingStageStatus.COMPLETED,
  ).length;
  if (completed === stages.length) {
    return PageStatus.COMPLETED;
  }
  const active = stages.some(
    (s) =>
      s.status === ProcessingStageStatus.RUNNING ||
      s.status === ProcessingStageStatus.RETRY_WAIT ||
      s.status === ProcessingStageStatus.PENDING,
  );
  if (
    !active &&
    stages.some((s) => s.status === ProcessingStageStatus.FAILED)
  ) {
    return PageStatus.FAILED;
  }
  return completed > 0 ||
    stages.some((s) => s.status === ProcessingStageStatus.RUNNING)
    ? PageStatus.PROCESSING
    : PageStatus.PENDING;
}

/**
 * Recomputes durable progress from stage records (never from in-memory
 * counters) and applies the publication policy: a version becomes READY
 * and published only when every required stage of every page completed.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async reconcileVersion(versionId: string): Promise<DerivedProgress | null> {
    const version = await this.prisma.contentVersion.findUnique({
      where: { id: versionId },
      select: {
        id: true,
        contentId: true,
        status: true,
        errorSummary: true,
      },
    });
    if (!version) {
      return null;
    }
    if (version.status === ContentVersionStatus.CANCELLED) {
      return null;
    }

    const [pages, stages] = await Promise.all([
      this.prisma.contentPage.findMany({
        where: { versionId },
        select: { id: true, status: true },
      }),
      this.prisma.pageProcessingStage.findMany({
        where: { page: { versionId } },
        select: { pageId: true, type: true, status: true },
      }),
    ]);

    const progress = deriveProgress(
      pages.map((p) => p.id),
      stages,
    );
    const activeStages = stages.filter(
      (s) =>
        s.status === ProcessingStageStatus.PENDING ||
        s.status === ProcessingStageStatus.RUNNING ||
        s.status === ProcessingStageStatus.RETRY_WAIT,
    ).length;
    const outcome = deriveVersionOutcome(progress, activeStages);

    const byPage = new Map<string, StageSnapshot[]>();
    for (const stage of stages) {
      const list = byPage.get(stage.pageId) ?? [];
      list.push(stage);
      byPage.set(stage.pageId, list);
    }

    const content = await this.prisma.content.findUnique({
      where: { id: version.contentId },
      select: { publishedVersionId: true, createdById: true },
    });

    await this.prisma.$transaction(async (tx) => {
      for (const page of pages) {
        const next = pageStatusFromStages(byPage.get(page.id) ?? []);
        if (next !== page.status) {
          await tx.contentPage.update({
            where: { id: page.id },
            data: { status: next },
          });
        }
      }

      const publishing = outcome === 'READY';
      const versionStatus =
        version.status === ContentVersionStatus.READY
          ? ContentVersionStatus.READY
          : outcome === 'READY'
            ? ContentVersionStatus.READY
            : outcome === 'PARTIALLY_FAILED'
              ? ContentVersionStatus.PARTIALLY_FAILED
              : outcome === 'FAILED'
                ? ContentVersionStatus.FAILED
                : ContentVersionStatus.PROCESSING;

      await tx.contentVersion.update({
        where: { id: versionId },
        data: {
          status: versionStatus,
          pageCount: progress.totalPages,
          completedPageCount: progress.completedPages,
          failedPageCount: progress.failedPages,
          ...(publishing ? { publishedAt: new Date() } : {}),
          ...(outcome === 'FAILED' || outcome === 'PARTIALLY_FAILED'
            ? {
                errorSummary:
                  version.errorSummary ??
                  'One or more pages failed processing. Retry to resume.',
              }
            : {}),
        },
      });

      const contentStatus: ContentStatus =
        publishing || content?.publishedVersionId
          ? ContentStatus.READY
          : outcome === 'PARTIALLY_FAILED'
            ? ContentStatus.PARTIALLY_FAILED
            : outcome === 'FAILED'
              ? ContentStatus.FAILED
              : ContentStatus.PROCESSING;

      await tx.content.update({
        where: { id: version.contentId },
        data: {
          status: contentStatus,
          ...(publishing ? { publishedVersionId: versionId } : {}),
        },
      });

      if (publishing && version.status !== ContentVersionStatus.READY) {
        await this.audit.record(
          {
            actorId: null,
            action: AUDIT_ACTIONS.CONTENT_VERSION_PUBLISHED,
            targetType: 'ContentVersion',
            targetId: versionId,
            after: { completedPages: progress.completedPages },
          },
          tx,
        );
        this.logger.log(
          `Content version ${versionId} published (${progress.completedPages} pages)`,
        );
      }
    });

    return progress;
  }
}
