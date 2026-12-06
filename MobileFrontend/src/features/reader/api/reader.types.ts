/**
 * Reader DTOs mirrored from the verified backend contract
 * (`modules/contents/contents.controller.ts`, `dto/upload-content.dto.ts`,
 * `use-cases/read-content.use-case.ts`; catalogue shape also probed live).
 *
 * Visibility rule encoded in these types: `latestVersion` fields exist only
 * for privileged readers (owner or ADMIN). Regular readers receive the
 * published version only — never branch UI on data that may be absent.
 */

export type CatalogueVersionSummary = {
  id: string;
  versionNumber: number;
  status: string;
  pageCount: number;
};

export type CatalogueLatestVersionSummary = CatalogueVersionSummary & {
  completedPageCount: number;
  failedPageCount: number;
};

export interface CatalogueItem {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  publishedVersion: CatalogueVersionSummary | null;
  /** Present only for owner/admin readers. */
  latestVersion?: CatalogueLatestVersionSummary | null;
}

export interface CatalogueResponse {
  items: CatalogueItem[];
  total: number;
  page: number;
  size: number;
}

export interface ContentPageListItem {
  pageNumber: number;
  status: string;
  charCount: number;
  wordCount: number;
  hasAudio: boolean;
  hasAlignment: boolean;
}

export interface ContentPagesResponse {
  items: ContentPageListItem[];
  total: number;
  page: number;
  size: number;
}

export interface ReadingAudio {
  /** Short-lived signed storage URL — NEVER persist as a permanent URL. */
  url: string;
  mimeType: string;
  format: string;
  durationSeconds: number;
  sizeBytes: number;
  sampleRate: number;
}

export interface AlignmentWord {
  word: string;
  /** Seconds from the start of the page audio file. */
  start: number;
  end: number;
}

export interface WordAlignment {
  formatVersion: number;
  words: AlignmentWord[];
  wordCount: number;
}

export type ReadingPageStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | string;

/** Response of `GET /contents/:contentId/pages/:pageNumber`. */
export interface ReadingPage {
  pageNumber: number;
  text: string;
  status: ReadingPageStatus;
  charCount: number;
  wordCount: number;
  audio: ReadingAudio | null;
  alignment: WordAlignment | null;
}
