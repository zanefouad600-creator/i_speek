import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ContentStatus,
  ProcessingStageStatus,
  ProcessingStageType,
} from '../../../generated/prisma/enums.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../../../common/types/authenticated-user.js';
import {
  STORAGE_SERVICE,
  type StorageService,
} from '../storage/storage.service.js';

export interface PageListItem {
  pageNumber: number;
  status: string;
  charCount: number;
  wordCount: number;
  hasAudio: boolean;
  hasAlignment: boolean;
  stages?: Array<{
    type: string;
    status: string;
    attemptCount: number;
    lastErrorCode: string | null;
  }>;
}

export interface CatalogueVersionSummary {
  id: string;
  versionNumber: number;
  status: string;
  pageCount: number;
}

export interface CatalogueItem {
  id: string;
  title: string;
  status: string;
  createdAt: Date;
  publishedVersion: CatalogueVersionSummary | null;
  latestVersion?:
    | (CatalogueVersionSummary & {
        completedPageCount: number;
        failedPageCount: number;
      })
    | null;
}

function isPrivilegedReader(
  content: { createdById: string },
  user: AuthenticatedUser,
): boolean {
  return content.createdById === user.id || user.roleName === 'ADMIN';
}

/**
 * Reading-side queries. Regular readers only ever see the published
 * version; owners/admins additionally see the latest version's processing
 * state. Audio and alignment are exposed only when their stages completed,
 * with short-lived signed URLs for private objects.
 */
@Injectable()
export class ReadContentUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  async getContent(contentId: string, user: AuthenticatedUser) {
    const content = await this.loadVisibleContent(contentId, user);
    const privileged = isPrivilegedReader(content, user);

    const published = content.publishedVersionId
      ? await this.prisma.contentVersion.findUnique({
          where: { id: content.publishedVersionId },
          select: this.versionSelect(),
        })
      : null;
    const latest = privileged
      ? await this.prisma.contentVersion.findFirst({
          where: { contentId },
          orderBy: { versionNumber: 'desc' },
          select: this.versionSelect(),
        })
      : null;

    return {
      id: content.id,
      title: content.title,
      status: content.status,
      createdById: content.createdById,
      createdAt: content.createdAt,
      updatedAt: content.updatedAt,
      publishedVersion: published,
      ...(privileged ? { latestVersion: latest } : {}),
    };
  }

  /**
   * Reader catalogue: published contents for regular users; owners also
   * see their own unpublished items, admins see everything. One query for
   * the page + one count (no N+1); page counts always come from the
   * specific version row being summarized.
   */
  async listContents(
    user: AuthenticatedUser,
    page: number,
    size: number,
  ): Promise<{
    items: CatalogueItem[];
    total: number;
    page: number;
    size: number;
  }> {
    const isAdmin = user.roleName === 'ADMIN';
    const where = isAdmin
      ? {}
      : {
          OR: [{ publishedVersionId: { not: null } }, { createdById: user.id }],
        };

    const [total, contents] = await Promise.all([
      this.prisma.content.count({ where }),
      this.prisma.content.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * size,
        take: size,
        select: {
          id: true,
          title: true,
          status: true,
          createdAt: true,
          createdById: true,
          publishedVersion: {
            select: {
              id: true,
              versionNumber: true,
              status: true,
              pageCount: true,
            },
          },
          versions: {
            orderBy: { versionNumber: 'desc' },
            take: 1,
            select: {
              id: true,
              versionNumber: true,
              status: true,
              pageCount: true,
              completedPageCount: true,
              failedPageCount: true,
            },
          },
        },
      }),
    ]);

    const items: CatalogueItem[] = contents.map((content) => {
      const privileged = isAdmin || content.createdById === user.id;
      const latest = content.versions[0] ?? null;
      return {
        id: content.id,
        title: content.title,
        status: content.status,
        createdAt: content.createdAt,
        publishedVersion: content.publishedVersion,
        ...(privileged && latest ? { latestVersion: latest } : {}),
      };
    });

    return { items, total, page, size };
  }

  async listPages(
    contentId: string,
    user: AuthenticatedUser,
    page: number,
    size: number,
  ): Promise<{
    items: PageListItem[];
    total: number;
    page: number;
    size: number;
  }> {
    const content = await this.loadVisibleContent(contentId, user);
    const versionId = await this.resolveVersionId(content, user);
    if (!versionId) {
      return { items: [], total: 0, page, size };
    }
    const privileged = isPrivilegedReader(content, user);

    const [total, pages] = await Promise.all([
      this.prisma.contentPage.count({ where: { versionId } }),
      this.prisma.contentPage.findMany({
        where: { versionId },
        orderBy: { pageNumber: 'asc' },
        skip: (page - 1) * size,
        take: size,
        select: {
          pageNumber: true,
          status: true,
          charCount: true,
          wordCount: true,
          stages: privileged
            ? {
                select: {
                  type: true,
                  status: true,
                  attemptCount: true,
                  lastErrorCode: true,
                },
              }
            : false,
          audioAssets: { select: { id: true }, take: 1 },
          alignments: { select: { id: true }, take: 1 },
        },
      }),
    ]);

    const items: PageListItem[] = pages.map((p) => ({
      pageNumber: p.pageNumber,
      status: p.status,
      charCount: p.charCount,
      wordCount: p.wordCount,
      hasAudio: p.audioAssets.length > 0,
      hasAlignment: p.alignments.length > 0,
      ...(privileged
        ? {
            stages: (p.stages as Array<Record<string, unknown>>).map((s) => ({
              type: String(s.type),
              status: String(s.status),
              attemptCount: Number(s.attemptCount),
              lastErrorCode: (s.lastErrorCode as string | null) ?? null,
            })),
          }
        : {}),
    }));

    return { items, total, page, size };
  }

  async getPage(
    contentId: string,
    user: AuthenticatedUser,
    pageNumber: number,
  ) {
    const content = await this.loadVisibleContent(contentId, user);
    const versionId = await this.resolveVersionId(content, user);
    if (!versionId) {
      throw new NotFoundException('Page not found');
    }
    const privileged = isPrivilegedReader(content, user);
    const ttl = this.config.get<number>('CONTENT_SIGNED_URL_TTL_SECONDS', 900);

    const page = await this.prisma.contentPage.findFirst({
      where: { versionId, pageNumber },
      select: {
        pageNumber: true,
        text: true,
        status: true,
        charCount: true,
        wordCount: true,
        stages: {
          select: { type: true, status: true },
        },
        audioAssets: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            storageKey: true,
            mimeType: true,
            format: true,
            durationSeconds: true,
            sizeBytes: true,
            sampleRate: true,
          },
        },
        alignments: {
          take: 1,
          select: { formatVersion: true, words: true, wordCount: true },
        },
      },
    });
    if (!page) {
      throw new NotFoundException('Page not found');
    }

    const stageStatus = new Map(
      page.stages.map((s) => [s.type, s.status] as const),
    );
    const synthesisDone =
      stageStatus.get(ProcessingStageType.AUDIO_SYNTHESIS) ===
      ProcessingStageStatus.COMPLETED;
    const alignmentDone =
      stageStatus.get(ProcessingStageType.ALIGNMENT) ===
      ProcessingStageStatus.COMPLETED;
    const asset = page.audioAssets[0];
    const alignment = page.alignments[0];

    return {
      pageNumber: page.pageNumber,
      text: page.text,
      status: page.status,
      charCount: page.charCount,
      wordCount: page.wordCount,
      audio:
        synthesisDone && asset
          ? {
              url: await this.storage.signedUrl(asset.storageKey, ttl),
              mimeType: asset.mimeType,
              format: asset.format,
              durationSeconds: asset.durationSeconds,
              sizeBytes: asset.sizeBytes,
              sampleRate: asset.sampleRate,
            }
          : null,
      alignment:
        alignmentDone && alignment
          ? {
              formatVersion: alignment.formatVersion,
              words: alignment.words,
              wordCount: alignment.wordCount,
            }
          : null,
      ...(privileged ? { stages: page.stages } : {}),
    };
  }

  private versionSelect() {
    return {
      id: true,
      versionNumber: true,
      status: true,
      pageCount: true,
      completedPageCount: true,
      failedPageCount: true,
      publishedAt: true,
      errorSummary: true,
      createdAt: true,
      updatedAt: true,
    } as const;
  }

  private async loadVisibleContent(
    contentId: string,
    user: AuthenticatedUser,
  ): Promise<{
    id: string;
    title: string;
    status: ContentStatus;
    createdById: string;
    publishedVersionId: string | null;
    createdAt: Date;
    updatedAt: Date;
  }> {
    const content = await this.prisma.content.findUnique({
      where: { id: contentId },
      select: {
        id: true,
        title: true,
        status: true,
        createdById: true,
        publishedVersionId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!content) {
      throw new NotFoundException('Content not found');
    }
    if (!isPrivilegedReader(content, user) && !content.publishedVersionId) {
      // Do not leak unpublished content existence to regular readers.
      throw new NotFoundException('Content not found');
    }
    return content;
  }

  private async resolveVersionId(
    content: {
      id: string;
      publishedVersionId: string | null;
      createdById: string;
    },
    user: AuthenticatedUser,
  ): Promise<string | null> {
    if (isPrivilegedReader(content, user)) {
      const latest = await this.prisma.contentVersion.findFirst({
        where: { contentId: content.id },
        orderBy: { versionNumber: 'desc' },
        select: { id: true },
      });
      return latest?.id ?? content.publishedVersionId;
    }
    return content.publishedVersionId;
  }
}
