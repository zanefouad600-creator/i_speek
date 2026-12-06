export const CONTENT_QUEUES = {
  EXTRACTION: 'content-extraction',
  PREPARATION: 'content-preparation',
  SYNTHESIS: 'audio-synthesis',
  ALIGNMENT: 'audio-alignment',
  MAINTENANCE: 'content-maintenance',
} as const;

export const OUTBOX_EVENTS = {
  EXTRACTION_REQUESTED: 'content.extraction_requested',
  SYNTHESIS_REQUESTED: 'page.synthesis_requested',
  ALIGNMENT_REQUESTED: 'page.alignment_requested',
  RECONCILE_REQUESTED: 'version.reconcile_requested',
} as const;

export type OutboxEventType =
  (typeof OUTBOX_EVENTS)[keyof typeof OUTBOX_EVENTS];

export interface ContentJobPayload {
  contentId: string;
  versionId: string;
  pageId?: string;
  correlationId: string;
}

export const MAX_UPLOAD_SIZE_BYTES = 50 * 1024 * 1024;

export const ALLOWED_FILE_TYPES = {
  pdf: ['application/pdf'],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  txt: ['text/plain'],
} as const;

export type AllowedFileExtension = keyof typeof ALLOWED_FILE_TYPES;

export function isAllowedExtension(
  extension: string,
): extension is AllowedFileExtension {
  return Object.prototype.hasOwnProperty.call(ALLOWED_FILE_TYPES, extension);
}

/** Deterministic private storage key for an uploaded original document. */
export function originalObjectKey(
  contentId: string,
  versionNumber: number,
  extension: string,
): string {
  return `contents/${contentId}/versions/${versionNumber}/original.${extension}`;
}

/** Deterministic private storage key for generated page audio. */
export function audioObjectKey(
  contentId: string,
  versionNumber: number,
  pageNumber: number,
  fingerprint: string,
  format: string,
): string {
  return `contents/${contentId}/versions/${versionNumber}/pages/${pageNumber}/audio/${fingerprint.slice(0, 16)}.${format}`;
}
