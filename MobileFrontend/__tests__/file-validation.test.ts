import {
  MAX_UPLOAD_SIZE_BYTES,
  formatFileSize,
  getFileExtension,
  resolveMimeType,
  validateSelectedFile,
} from '@/features/content/file-validation';

describe('getFileExtension', () => {
  it('extracts and lowercases the extension', () => {
    expect(getFileExtension('Lesson.PDF')).toBe('pdf');
    expect(getFileExtension('my lesson notes.txt')).toBe('txt');
    expect(getFileExtension('archive.tar.gz')).toBe('gz');
  });

  it('returns empty for extensionless and dotfile names', () => {
    expect(getFileExtension('README')).toBe('');
    expect(getFileExtension('.hidden')).toBe('');
    expect(getFileExtension('noext.')).toBe('');
  });
});

describe('validateSelectedFile', () => {
  it.each(['lesson.pdf', 'lesson.PDF', 'book.docx', 'notes.txt'])('accepts %s', (name) => {
    expect(validateSelectedFile({ name, size: 1024 }).ok).toBe(true);
  });

  it('rejects unsupported extensions', () => {
    const result = validateSelectedFile({ name: 'photo.png', size: 1024 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('Unsupported file type ".png"');
    }
    // .doc (legacy Word) is NOT accepted by the backend — only .docx.
    expect(validateSelectedFile({ name: 'old.doc', size: 1 }).ok).toBe(false);
    expect(validateSelectedFile({ name: 'no-extension', size: 1 }).ok).toBe(false);
  });

  it('rejects empty files', () => {
    const result = validateSelectedFile({ name: 'empty.txt', size: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('empty');
    }
  });

  it('accepts exactly 50 MB and rejects anything larger', () => {
    expect(validateSelectedFile({ name: 'big.pdf', size: MAX_UPLOAD_SIZE_BYTES }).ok).toBe(true);
    const tooBig = validateSelectedFile({ name: 'big.pdf', size: MAX_UPLOAD_SIZE_BYTES + 1 });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.message).toContain('too large');
    }
  });

  it('accepts unknown size (backend remains authoritative)', () => {
    expect(validateSelectedFile({ name: 'lesson.pdf', size: null }).ok).toBe(true);
    expect(validateSelectedFile({ name: 'lesson.pdf' }).ok).toBe(true);
  });
});

describe('resolveMimeType', () => {
  it('keeps a specific picker MIME type', () => {
    expect(resolveMimeType('a.pdf', 'application/pdf')).toBe('application/pdf');
  });

  it('falls back to the canonical backend type for generic picker types', () => {
    expect(resolveMimeType('notes.txt', 'application/octet-stream')).toBe('text/plain');
    expect(resolveMimeType('book.docx', null)).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(resolveMimeType('lesson.pdf', undefined)).toBe('application/pdf');
  });
});

describe('formatFileSize', () => {
  it('formats bytes and units readably', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2 KB');
    expect(formatFileSize(MAX_UPLOAD_SIZE_BYTES)).toBe('50 MB');
    expect(formatFileSize(1536)).toBe('1.5 KB');
  });

  it('handles unknown sizes', () => {
    expect(formatFileSize(null)).toBe('Unknown size');
    expect(formatFileSize(undefined)).toBe('Unknown size');
  });
});
