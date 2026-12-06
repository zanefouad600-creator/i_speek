import type { AlignmentWord } from '../api/reader.types';

/**
 * Karaoke synchronization — pure logic, no React, no timers.
 *
 * Ground rules (contracts §7.5/§9.2):
 * - Backend timestamps are authoritative and used exactly as given
 *   (seconds from the start of the page audio file). This module never
 *   invents, interpolates, or re-aligns timestamps.
 * - The original page text is never modified: segmentation only splits it
 *   into whitespace/word segments that reassemble byte-for-byte.
 * - Alignment words are matched to text words sequentially on a
 *   punctuation-insensitive normalized form (display tokenization may
 *   differ from the provider's). Unmatched tokens simply stay unhighlighted.
 */

/** Vertical gap between sentence blocks in the reader (kept in sync with styles). */
export const SENTENCE_GAP_PX = 12;

export interface WhitespaceSegment {
  kind: 'whitespace';
  raw: string;
}

export interface WordSegment {
  kind: 'word';
  /** Exact slice of the original page text. */
  raw: string;
  normalized: string;
  sentenceIndex: number;
  /** Index into the backend alignment array, or null when unmatched. */
  alignmentIndex: number | null;
  /** Backend interval in seconds, or null when unmatched/invalid. */
  start: number | null;
  end: number | null;
}

export type DisplaySegment = WhitespaceSegment | WordSegment;

export type WordVisualState = 'active' | 'played' | 'upcoming';

/** Strips edge punctuation/quotes for comparison only — never for display. */
export function normalizeWord(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^["“”‘’([{<]+/, '')
    .replace(/["”’)\]}>,.;:!?…]+$/, '');
}

function isValidInterval(word: AlignmentWord): boolean {
  return (
    Number.isFinite(word.start) &&
    Number.isFinite(word.end) &&
    word.start >= 0 &&
    word.end > word.start
  );
}

/**
 * Zero-duration entries (e.g. legacy numeric chapter markers like "14."
 * persisted before the engine learned to spell numbers) are matchable as
 * *explicitly unaligned*: they consume their alignment slot so following
 * words stay in sync, but carry no interval and can never become active.
 * No timestamp is fabricated for them.
 */
function isMatchableEntry(word: AlignmentWord): boolean {
  return (
    Number.isFinite(word.start) &&
    Number.isFinite(word.end) &&
    word.start >= 0 &&
    word.end >= word.start
  );
}

function endsSentence(raw: string): boolean {
  const core = raw.replace(/["”’)\]}>]+$/, '');
  return /[.!?…]$/.test(core);
}

/**
 * Splits page text into display segments and assigns backend alignment
 * intervals to matching word segments (sequential, small lookahead so one
 * provider/tokenization mismatch does not desynchronize the rest).
 */
export function buildDisplayTokens(
  text: string,
  alignmentWords: AlignmentWord[] | null,
): DisplaySegment[] {
  const validWords = (alignmentWords ?? [])
    .map((word, index) => ({ word, index }))
    .filter(({ word }) => isMatchableEntry(word) && normalizeWord(word.word) !== '');

  const segments: DisplaySegment[] = [];
  let sentenceIndex = 0;
  let alignPointer = 0;

  for (const match of text.matchAll(/\s+|\S+/g)) {
    const raw = match[0];
    if (/^\s+$/.test(raw)) {
      segments.push({ kind: 'whitespace', raw });
      continue;
    }

    const normalized = normalizeWord(raw);
    let alignmentIndex: number | null = null;
    let start: number | null = null;
    let end: number | null = null;

    if (normalized !== '') {
      for (
        let lookahead = 0;
        lookahead <= 2 && alignPointer + lookahead < validWords.length;
        lookahead += 1
      ) {
        const candidate = validWords[alignPointer + lookahead];
        if (candidate && normalizeWord(candidate.word.word) === normalized) {
          alignmentIndex = candidate.index;
          if (isValidInterval(candidate.word)) {
            start = candidate.word.start;
            end = candidate.word.end;
          }
          // Zero-duration entries stay matched-but-unaligned: the alignment
          // index is recorded (keeping later words in sync), timing stays
          // null, and the word can never become active.
          alignPointer += lookahead + 1;
          break;
        }
      }
    }

    segments.push({
      kind: 'word',
      raw,
      normalized,
      sentenceIndex,
      alignmentIndex,
      start,
      end,
    });

    if (endsSentence(raw)) {
      sentenceIndex += 1;
    }
  }

  return segments;
}

/**
 * Micro-gap tolerance, in milliseconds. A gap between two valid word
 * intervals at or below this is bridged (the previous word stays
 * highlighted until the next word starts); longer gaps are acoustic
 * silence and highlight nothing. Missing/invalid intervals never
 * bridge a gap.
 */
export const GAP_HIGHLIGHT_TOLERANCE_MS = 150;

/**
 * Index of the alignment word active at the position:
 * - inside a valid interval `[start, end)` -> that word (exact backend
 *   timestamps, binary search over starts + short overlap scan);
 * - in a micro-gap (whole gap to the next valid word
 *   ≤ {@link GAP_HIGHLIGHT_TOLERANCE_MS}) right after a valid word ->
 *   that word;
 * - in longer silence, before the first word, or beside
 *   missing/invalid intervals -> -1 (nothing highlighted).
 * Zero-duration/invalid intervals never become active, including via
 * the gap path.
 */
export function findActiveWordIndex(
  words: readonly AlignmentWord[] | null | undefined,
  positionSeconds: number,
): number {
  if (!words || words.length === 0 || positionSeconds < 0) {
    return -1;
  }

  let lo = 0;
  let hi = words.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (words[mid].start <= positionSeconds) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  for (let i = candidate; i >= 0 && i >= candidate - 2; i -= 1) {
    const word = words[i];
    if (isValidInterval(word) && positionSeconds >= word.start && positionSeconds < word.end) {
      return i;
    }
  }

  // Gap policy: hold the previous valid word only when the whole gap
  // to the next valid word is a micro-gap (<= GAP_HIGHLIGHT_TOLERANCE_MS).
  // Longer gaps are acoustic silence and clear the highlight at once.
  // The first valid word at/before the position decides.
  for (let i = candidate; i >= 0 && i >= candidate - 2; i -= 1) {
    const word = words[i];
    if (!isValidInterval(word) || word.start > positionSeconds) {
      continue;
    }
    let nextStart = Number.POSITIVE_INFINITY;
    for (let j = i + 1; j < words.length; j += 1) {
      if (isValidInterval(words[j])) {
        nextStart = words[j].start;
        break;
      }
    }
    const gapMs = (nextStart - word.end) * 1000;
    return gapMs <= GAP_HIGHLIGHT_TOLERANCE_MS + 1e-9 ? i : -1;
  }
  return -1;
}

/**
 * Visual state per segment (whitespace → null). Assigned words derive from
 * their exact backend interval; unassigned words are "played" once the next
 * assigned word has started, otherwise "upcoming".
 */
export function getTokenVisualStates(
  segments: readonly DisplaySegment[],
  positionSeconds: number,
  activeAlignmentIndex: number,
): (WordVisualState | null)[] {
  // Suffix: start time of the next assigned word after each position.
  const nextAssignedStart: (number | null)[] = new Array(segments.length).fill(null);
  let nextStart: number | null = null;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    nextAssignedStart[i] = nextStart;
    const segment = segments[i];
    if (segment.kind === 'word' && segment.start !== null) {
      nextStart = segment.start;
    }
  }

  return segments.map((segment, index) => {
    if (segment.kind !== 'word') {
      return null;
    }
    if (segment.alignmentIndex !== null && segment.alignmentIndex === activeAlignmentIndex) {
      return 'active';
    }
    if (segment.start !== null && segment.end !== null) {
      return positionSeconds >= segment.end ? 'played' : 'upcoming';
    }
    const upcomingStart = nextAssignedStart[index];
    return upcomingStart !== null && positionSeconds >= upcomingStart ? 'played' : 'upcoming';
  });
}

/** Groups segments into sentences (leading whitespace of a sentence is dropped). */
export function groupSegmentsBySentence(segments: readonly DisplaySegment[]): DisplaySegment[][] {
  const sentences: DisplaySegment[][] = [];
  let current: DisplaySegment[] = [];
  let currentSentenceIndex: number | null = null;

  const flush = () => {
    if (current.some((segment) => segment.kind === 'word')) {
      sentences.push(current);
    }
    current = [];
  };

  for (const segment of segments) {
    if (segment.kind === 'word') {
      if (currentSentenceIndex !== null && segment.sentenceIndex !== currentSentenceIndex) {
        flush();
      }
      currentSentenceIndex = segment.sentenceIndex;
      current.push(segment);
    } else if (current.length > 0) {
      current.push(segment);
    }
  }
  flush();
  return sentences;
}

/**
 * Sentence to visually emphasize: the active word's sentence, else the next
 * upcoming word's sentence, else the last sentence.
 */
export function getCurrentSentenceIndex(
  segments: readonly DisplaySegment[],
  activeAlignmentIndex: number,
  positionSeconds: number,
): number {
  const words = segments.filter((segment): segment is WordSegment => segment.kind === 'word');
  if (words.length === 0) {
    return 0;
  }

  if (activeAlignmentIndex >= 0) {
    const active = words.find((word) => word.alignmentIndex === activeAlignmentIndex);
    if (active) {
      return active.sentenceIndex;
    }
  }

  const next = words.find((word) => word.start !== null && word.start > positionSeconds);
  if (next) {
    return next.sentenceIndex;
  }

  return words[words.length - 1].sentenceIndex;
}

/** Scroll offset that puts a sentence near the top of the viewport. */
export function computeScrollOffset(
  sentenceHeights: readonly number[],
  sentenceIndex: number,
  gapPx: number = SENTENCE_GAP_PX,
): number {
  let offset = 0;
  for (let i = 0; i < sentenceIndex && i < sentenceHeights.length; i += 1) {
    offset += (sentenceHeights[i] ?? 0) + gapPx;
  }
  return Math.max(0, offset - 16);
}

/** `m:ss` (or `h:mm:ss` past an hour) for player time labels. */
export function formatPlaybackTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return '0:00';
  }
  const whole = Math.floor(totalSeconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  }
  return `${minutes}:${ss}`;
}
