import { ProviderError } from './provider-errors.js';

export const ALIGNMENT_PROVIDER = Symbol('ALIGNMENT_PROVIDER');

export interface NormalizedWord {
  word: string;
  start: number;
  end: number;
}

export interface AlignmentInput {
  text: string;
  audio: Buffer;
  mimeType: string;
  voice: string;
  speed: number;
}

export interface AlignmentResult {
  words: NormalizedWord[];
  durationSeconds?: number;
}

/**
 * Application-level forced-alignment contract.
 *
 * Implementations must align the exact audio bytes supplied in
 * {@link AlignmentInput.audio} — never a re-synthesis — and must prove it:
 * the AI Engine's `/tts/align` endpoint returns the SHA-256 of the bytes
 * it aligned, and adapters verify it against the stored asset before any
 * timestamps are persisted. `voice`/`speed` are retained on the input for
 * caller context (they describe how the stored asset was synthesized);
 * alignment itself depends only on the supplied bytes and text.
 */
export interface AlignmentProvider {
  readonly provider: string;
  align(input: AlignmentInput): Promise<AlignmentResult>;
}

export interface NormalizedAlignment {
  formatVersion: 1;
  words: NormalizedWord[];
}

export function normalizeAlignmentWords(raw: unknown): NormalizedWord[] {
  if (!Array.isArray(raw)) {
    throw new ProviderError('Alignment provider returned no word array', {
      code: 'INVALID_ALIGNMENT',
    });
  }
  return raw.map((entry, index) => {
    const item = entry as { word?: unknown; start?: unknown; end?: unknown };
    const word = typeof item.word === 'string' ? item.word : '';
    const start = typeof item.start === 'number' ? item.start : NaN;
    const end = typeof item.end === 'number' ? item.end : NaN;
    if (word.length === 0 || !Number.isFinite(start) || !Number.isFinite(end)) {
      throw new ProviderError(`Alignment word at index ${index} is malformed`, {
        code: 'INVALID_ALIGNMENT',
      });
    }
    return { word, start, end };
  });
}

/**
 * Validates ordering and bounds. Timestamps are never invented or repaired:
 * invalid output fails the attempt so the stage retry policy can act.
 */
export function validateAlignmentWords(
  words: readonly NormalizedWord[],
  durationSeconds?: number,
): void {
  if (words.length === 0) {
    throw new ProviderError('Alignment returned no words', {
      code: 'INVALID_ALIGNMENT',
    });
  }
  let previousStart = 0;
  for (const [index, word] of words.entries()) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end)) {
      throw new ProviderError(`Word ${index} has non-finite timestamps`, {
        code: 'INVALID_ALIGNMENT',
      });
    }
    if (word.start < 0 || word.end < word.start) {
      throw new ProviderError(`Word ${index} has invalid time range`, {
        code: 'INVALID_ALIGNMENT',
      });
    }
    if (index > 0 && word.start < previousStart) {
      throw new ProviderError(`Word ${index} is out of order`, {
        code: 'INVALID_ALIGNMENT',
      });
    }
    if (
      durationSeconds !== undefined &&
      Number.isFinite(durationSeconds) &&
      word.end > durationSeconds + 0.5
    ) {
      throw new ProviderError(`Word ${index} ends after the audio duration`, {
        code: 'INVALID_ALIGNMENT',
      });
    }
    previousStart = word.start;
  }
}

export function normalizeAlignment(
  rawWords: unknown,
  durationSeconds?: number,
): NormalizedAlignment {
  const words = normalizeAlignmentWords(rawWords);
  validateAlignmentWords(words, durationSeconds);
  return { formatVersion: 1, words };
}
