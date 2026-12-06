import { Injectable } from '@nestjs/common';
import { ProviderError } from '../providers/provider-errors.js';
import {
  ensureExtractableText,
  type DocumentExtractor,
  type ExtractedPage,
} from './text-extractors.js';

interface PdfTextItem {
  str?: unknown;
  hasEOL?: unknown;
}

interface PdfPageLike {
  getTextContent(): Promise<{ items: PdfTextItem[] }>;
}

interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
  destroy?: () => Promise<void>;
}

interface PdfJsModule {
  getDocument(params: { data: Uint8Array; disableFontFace?: boolean }): {
    promise: Promise<unknown>;
  };
}

/**
 * PDF extractor built on pdf.js. Native page boundaries and page numbering
 * are preserved; empty pages are returned with empty text so preparation can
 * detect OCR-only documents instead of silently producing no content.
 */
@Injectable()
export class PdfDocumentExtractor implements DocumentExtractor {
  async extract(buffer: Buffer): Promise<ExtractedPage[]> {
    let pdfjs: PdfJsModule;
    try {
      pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    } catch (error) {
      throw new ProviderError(
        `PDF engine failed to load: ${error instanceof Error ? error.message : String(error)}`,
        { code: 'CONFIGURATION_ERROR' },
      );
    }

    let document: PdfDocumentLike;
    try {
      document = (await pdfjs.getDocument({
        data: new Uint8Array(buffer),
        // Font faces are unnecessary for text extraction and their bundled
        // font data cannot be fetched via file:// URLs in Node.
        disableFontFace: true,
      }).promise) as PdfDocumentLike;
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'PasswordException') {
        throw new ProviderError('PDF is encrypted and cannot be processed', {
          code: 'ENCRYPTED_DOCUMENT',
        });
      }
      throw new ProviderError(
        `PDF could not be read: ${error instanceof Error ? error.message : String(error)}`,
        { code: 'EMPTY_DOCUMENT' },
      );
    }

    try {
      const pages: ExtractedPage[] = [];
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
        const page = await document.getPage(pageNumber);
        const content = await page.getTextContent();
        pages.push({
          sourcePageNumber: pageNumber,
          text: itemsToText(content.items),
        });
      }
      ensureExtractableText(pages);
      return pages;
    } finally {
      try {
        await document.destroy?.();
      } catch {
        // Cleanup is best-effort; extraction results above are authoritative.
      }
    }
  }
}

function itemsToText(items: readonly PdfTextItem[]): string {
  const parts: string[] = [];
  for (const item of items) {
    if (typeof item.str !== 'string') {
      continue;
    }
    parts.push(item.str);
    if (item.hasEOL === true) {
      parts.push('\n');
    } else {
      parts.push(' ');
    }
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
