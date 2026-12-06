import { Injectable } from '@nestjs/common';
import { ProviderError } from '../providers/provider-errors.js';

export interface ExtractedPage {
  /** Native page number for PDF; 1 for whole-document formats (DOCX/TXT). */
  sourcePageNumber: number;
  text: string;
}

export interface DocumentExtractor {
  extract(buffer: Buffer): Promise<ExtractedPage[]>;
}

export function ensureExtractableText(pages: readonly ExtractedPage[]): void {
  const hasText = pages.some((page) => page.text.trim().length > 0);
  if (!hasText) {
    throw new ProviderError(
      'Document contains no extractable text. OCR is required but is not supported.',
      { code: 'OCR_REQUIRED' },
    );
  }
}

@Injectable()
export class TxtDocumentExtractor implements DocumentExtractor {
  async extract(buffer: Buffer): Promise<ExtractedPage[]> {
    await Promise.resolve();
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      text = new TextDecoder('utf-8').decode(buffer);
    }
    const pages = [{ sourcePageNumber: 1, text }];
    ensureExtractableText(pages);
    return pages;
  }
}

@Injectable()
export class DocxDocumentExtractor implements DocumentExtractor {
  async extract(buffer: Buffer): Promise<ExtractedPage[]> {
    const mammoth = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer });
    const pages = [{ sourcePageNumber: 1, text: result.value }];
    ensureExtractableText(pages);
    return pages;
  }
}
