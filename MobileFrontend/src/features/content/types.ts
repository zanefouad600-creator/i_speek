/**
 * Content upload/status DTOs mirrored from the backend contract
 * (`docs/BACKEND_API_CONTRACTS.md` §7.5, `modules/contents/` controller,
 * DTOs, file validation, and the read use-case).
 */

export type ContentStatus =
  'PENDING' | 'PROCESSING' | 'READY' | 'PARTIALLY_FAILED' | 'FAILED' | 'CANCELLED';

export type ContentVersionStatus =
  | 'PENDING'
  | 'EXTRACTING'
  | 'PREPARING'
  | 'PROCESSING'
  | 'READY'
  | 'PARTIALLY_FAILED'
  | 'FAILED'
  | 'CANCELLED';

/** `202` response of `POST /contents`. */
export interface UploadContentResponse {
  id: string;
  version: number;
  status: ContentStatus;
}

/** Version projection returned inside `GET /contents/:id` (owner/admin view). */
export interface ContentVersion {
  id: string;
  versionNumber: number;
  status: ContentVersionStatus;
  pageCount: number;
  completedPageCount: number;
  failedPageCount: number;
  publishedAt: string | null;
  errorSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Response of `GET /contents/:contentId` for an owner/admin reader. */
export interface ContentDetails {
  id: string;
  title: string;
  status: ContentStatus;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  publishedVersion: ContentVersion | null;
  /** Present only for privileged readers (owner or ADMIN) — the uploader. */
  latestVersion?: ContentVersion | null;
}

/** A locally picked document, normalized for display and multipart upload. */
export interface SelectedDocument {
  uri: string;
  name: string;
  mimeType: string;
  size: number | null;
}
