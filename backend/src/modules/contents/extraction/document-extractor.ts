import { Injectable } from '@nestjs/common';
import type { AllowedFileExtension } from '../contents.constants.js';
import { PdfDocumentExtractor } from './pdf-extractor.js';
import {
  DocxDocumentExtractor,
  TxtDocumentExtractor,
  type DocumentExtractor,
  type ExtractedPage,
} from './text-extractors.js';

@Injectable()
export class DocumentExtractorDispatcher {
  constructor(
    private readonly pdf: PdfDocumentExtractor,
    private readonly docx: DocxDocumentExtractor,
    private readonly txt: TxtDocumentExtractor,
  ) {}

  async extract(
    extension: AllowedFileExtension,
    buffer: Buffer,
  ): Promise<ExtractedPage[]> {
    const extractor: DocumentExtractor =
      extension === 'pdf'
        ? this.pdf
        : extension === 'docx'
          ? this.docx
          : this.txt;
    return extractor.extract(buffer);
  }
}
