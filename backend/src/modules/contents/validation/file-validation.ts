import {
  BadRequestException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { extname } from 'node:path';
import {
  ALLOWED_FILE_TYPES,
  isAllowedExtension,
  type AllowedFileExtension,
} from '../contents.constants.js';

export interface UploadedFileLike {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

export interface ValidatedUpload {
  extension: AllowedFileExtension;
  mimeType: string;
}

/**
 * Validates presence, extension, declared MIME type, and the actual file
 * signature (magic bytes) so a renamed file cannot smuggle another format.
 */
export function validateUploadFile(
  file: UploadedFileLike | undefined,
  maxBytes: number,
): ValidatedUpload {
  if (!file) {
    throw new BadRequestException('File is required (multipart field "file")');
  }
  if (file.size === 0 || file.buffer.length === 0) {
    throw new BadRequestException('File is empty');
  }
  if (file.buffer.length > maxBytes) {
    throw new BadRequestException(
      `File exceeds the maximum upload size of ${maxBytes} bytes`,
    );
  }

  const extension = extname(file.originalname).slice(1).toLowerCase();
  if (!isAllowedExtension(extension)) {
    const allowed = Object.keys(ALLOWED_FILE_TYPES).join(', ');
    throw new UnsupportedMediaTypeException(
      `Unsupported file type. Allowed: ${allowed}`,
    );
  }
  const allowedMimes = ALLOWED_FILE_TYPES[extension] as readonly string[];
  if (!allowedMimes.includes(file.mimetype)) {
    throw new UnsupportedMediaTypeException(
      'File type does not match its extension',
    );
  }
  if (!hasValidSignature(extension, file.buffer)) {
    throw new UnsupportedMediaTypeException(
      'File content does not match its extension',
    );
  }

  return { extension, mimeType: allowedMimes[0] };
}

export function hasValidSignature(
  extension: AllowedFileExtension,
  buffer: Buffer,
): boolean {
  switch (extension) {
    case 'pdf':
      return buffer.subarray(0, 5).toString('latin1') === '%PDF-';
    case 'docx':
      // DOCX is a ZIP package.
      return (
        buffer.length > 4 &&
        buffer[0] === 0x50 &&
        buffer[1] === 0x4b &&
        (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
      );
    case 'txt': {
      const sample = buffer.subarray(0, 8192);
      if (sample.includes(0)) {
        return false;
      }
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(sample);
        return true;
      } catch {
        return false;
      }
    }
  }
}
