/**
 * Client-side document checks mirroring the backend upload rules
 * (`modules/contents/contents.constants.ts`, `validation/file-validation.ts`):
 * PDF/DOCX/TXT only, max 50 MB by default. These checks exist for fast,
 * honest UX — the backend remains authoritative (it also verifies the
 * declared MIME type and the file's magic bytes, which the client cannot).
 */

export const MAX_UPLOAD_SIZE_BYTES = 50 * 1024 * 1024;

export const ALLOWED_EXTENSIONS = ['pdf', 'docx', 'txt'] as const;
export type AllowedExtension = (typeof ALLOWED_EXTENSIONS)[number];

/** Exact MIME types the backend accepts per extension. */
export const MIME_TYPE_BY_EXTENSION: Record<AllowedExtension, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
};

export const ALLOWED_MIME_TYPES: string[] = ALLOWED_EXTENSIONS.map(
  (extension) => MIME_TYPE_BY_EXTENSION[extension],
);

export function getFileExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase();
  const dotIndex = trimmed.lastIndexOf('.');
  if (dotIndex <= 0) {
    return '';
  }
  return trimmed.slice(dotIndex + 1);
}

export function isAllowedExtension(extension: string): extension is AllowedExtension {
  return (ALLOWED_EXTENSIONS as readonly string[]).includes(extension);
}

export type FileValidationResult =
  { ok: true; extension: AllowedExtension } | { ok: false; message: string };

export function validateSelectedFile(file: {
  name: string;
  size?: number | null;
}): FileValidationResult {
  const extension = getFileExtension(file.name);

  if (!isAllowedExtension(extension)) {
    return {
      ok: false,
      message: `Unsupported file type "${extension ? `.${extension}` : '(no extension)'}" for "${file.name}". Please choose a PDF, DOCX or TXT document.`,
    };
  }

  if (typeof file.size === 'number') {
    if (file.size === 0) {
      return { ok: false, message: 'The selected file is empty.' };
    }
    if (file.size > MAX_UPLOAD_SIZE_BYTES) {
      return {
        ok: false,
        message: `File is too large (${formatFileSize(file.size)}). The maximum upload size is ${formatFileSize(MAX_UPLOAD_SIZE_BYTES)}.`,
      };
    }
  }

  return { ok: true, extension };
}

/**
 * Resolves the multipart MIME type. Android pickers sometimes report
 * `application/octet-stream` for `.txt`; the backend requires the exact
 * type per extension, so fall back to the canonical type for known
 * extensions in that case (backend signature checks still apply).
 */
export function resolveMimeType(fileName: string, mimeType?: string | null): string {
  if (mimeType && mimeType !== 'application/octet-stream') {
    return mimeType;
  }
  const extension = getFileExtension(fileName);
  if (isAllowedExtension(extension)) {
    return MIME_TYPE_BY_EXTENSION[extension];
  }
  return mimeType ?? 'application/octet-stream';
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes) || bytes < 0) {
    return 'Unknown size';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'] as const;
  let value = bytes;
  let unitIndex = -1;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unitIndex]}`;
}
