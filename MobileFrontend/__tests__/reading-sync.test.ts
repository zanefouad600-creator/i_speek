import type { AlignmentWord } from '@/features/reader/api/reader.types';
import {
  buildDisplayTokens,
  computeScrollOffset,
  findActiveWordIndex,
  formatPlaybackTime,
  getCurrentSentenceIndex,
  getTokenVisualStates,
  groupSegmentsBySentence,
  normalizeWord,
  type WordSegment,
} from '@/features/reader/services/reading-sync.service';

function words(...entries: [string, number, number][]): AlignmentWord[] {
  return entries.map(([word, start, end]) => ({ word, start, end }));
}

describe('normalizeWord', () => {
  it('lowercases and strips edge punctuation/quotes only', () => {
    expect(normalizeWord('Hello,')).toBe('hello');
    expect(normalizeWord('"World."')).toBe('world');
    expect(normalizeWord('(read)')).toBe('read');
    expect(normalizeWord("don't")).toBe("don't");
    expect(normalizeWord('...')).toBe('');
  });
});

describe('buildDisplayTokens', () => {
  it('reassembles the original text byte-for-byte', () => {
    const text = 'Learning  English\nis  fun!';
    const tokens = buildDisplayTokens(text, words(['Learning', 0, 1], ['English', 1, 2]));
    expect(tokens.map((t) => t.raw).join('')).toBe(text);
  });

  it('matches alignment words despite attached punctuation', () => {
    const tokens = buildDisplayTokens(
      'Hello, brave new world.',
      words(['Hello', 0, 0.5], ['brave', 0.5, 1], ['new', 1, 1.4], ['world', 1.4, 2]),
    );
    const wordTokens = tokens.filter((t): t is WordSegment => t.kind === 'word');
    expect(wordTokens.map((t) => [t.raw, t.alignmentIndex])).toEqual([
      ['Hello,', 0],
      ['brave', 1],
      ['new', 2],
      ['world.', 3],
    ]);
    expect(wordTokens[3].end).toBe(2);
  });

  it('recovers from a provider mismatch via lookahead instead of desyncing', () => {
    const tokens = buildDisplayTokens('a b c', words(['a', 0, 1], ['x', 1, 2], ['c', 2, 3]));
    const wordTokens = tokens.filter((t): t is WordSegment => t.kind === 'word');
    expect(wordTokens.map((t) => t.alignmentIndex)).toEqual([0, null, 2]);
  });

  it('leaves tokens unassigned when alignment is missing or shorter', () => {
    const noAlignment = buildDisplayTokens('One two', null);
    expect(noAlignment.filter((t) => t.kind === 'word').every((t) => t.start === null)).toBe(true);

    const short = buildDisplayTokens('One two three', words(['One', 0, 1]));
    const wordTokens = short.filter((t): t is WordSegment => t.kind === 'word');
    expect(wordTokens.map((t) => t.alignmentIndex)).toEqual([0, null, null]);
  });

  it('zero-duration entries are matched-but-unaligned (index kept, no timing)', () => {
    const tokens = buildDisplayTokens('broken word', words(['broken', 1, 1], ['word', 1, 2]));
    const wordTokens = tokens.filter((t): t is WordSegment => t.kind === 'word');
    // The zero-duration entry consumes its slot so later words stay in
    // sync, but carries no interval and can never become active.
    expect(wordTokens[0].alignmentIndex).toBe(0);
    expect(wordTokens[0].start).toBeNull();
    expect(wordTokens[0].end).toBeNull();
    expect(wordTokens[1].alignmentIndex).toBe(1);
    expect(wordTokens[1].start).toBe(1);
  });

  it('assigns sentence indexes at sentence-ending punctuation', () => {
    const tokens = buildDisplayTokens('First sentence. Second one! Third?', null);
    const wordTokens = tokens.filter((t): t is WordSegment => t.kind === 'word');
    expect(wordTokens.map((t) => t.sentenceIndex)).toEqual([0, 0, 1, 1, 2]);
  });
});

describe('findActiveWordIndex', () => {
  const alignment = words(['Learning', 0.3, 0.85], ['English', 0.86, 1.4], ['now', 1.5, 2]);

  it('returns -1 before the first word and in long silence, but holds the previous word in short gaps', () => {
    expect(findActiveWordIndex(alignment, 0)).toBe(-1);
    expect(findActiveWordIndex(alignment, 0.29)).toBe(-1);
    // 5ms after "Learning" ends (0.85), in a 10ms gap to "English":
    // previous word stays active.
    expect(findActiveWordIndex(alignment, 0.855)).toBe(0);
    // 50ms after "English" ends (1.4), in a 100ms gap to "now" (≤150ms):
    // previous word stays active.
    expect(findActiveWordIndex(alignment, 1.45)).toBe(1);
    expect(findActiveWordIndex(alignment, 99)).toBe(-1);
  });

  it('gap policy: micro-gaps hold the previous word, longer silence clears it', () => {
    const microGap = words(['a', 0, 0.3], ['b', 0.45, 0.6]); // exactly 150ms
    expect(findActiveWordIndex(microGap, 0.3)).toBe(0);
    expect(findActiveWordIndex(microGap, 0.44)).toBe(0);
    expect(findActiveWordIndex(microGap, 0.449)).toBe(0);
    expect(findActiveWordIndex(microGap, 0.45)).toBe(1);

    const silence = words(['a', 0, 0.3], ['b', 0.451, 0.6]); // 151ms gap
    expect(findActiveWordIndex(silence, 0.3)).toBe(-1);
    expect(findActiveWordIndex(silence, 0.4)).toBe(-1);
    expect(findActiveWordIndex(silence, 0.451)).toBe(1); // seek into next word

    const longSilence = words(['a', 0, 0.3], ['b', 1.0, 1.3]);
    expect(findActiveWordIndex(longSilence, 0.55)).toBe(-1);
    expect(findActiveWordIndex(longSilence, 0.9)).toBe(-1);
    expect(findActiveWordIndex(longSilence, 1.0)).toBe(1); // seek into next word
  });

  it('short words (<100ms) are each sampled active under 33ms status ticks at any phase', () => {
    // 20 words, 50ms each, spaced 80ms apart — the corpus pattern that
    // the old 100ms tick skipped ~35% of the time.
    const shortWords: AlignmentWord[] = Array.from({ length: 20 }, (_, i) => ({
      word: `w${i}`,
      start: i * 0.08,
      end: i * 0.08 + 0.05,
    }));
    for (const phase of [0, 0.011, 0.022]) {
      const seen = new Set<number>();
      for (let t = phase; t < 20 * 0.08; t += 0.033) {
        const active = findActiveWordIndex(shortWords, t);
        if (active >= 0) seen.add(active);
      }
      expect([...seen].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    }
  });

  it('zero-duration numeric tokens never become active and do not shift neighbours', () => {
    const alignment = words(
      ['wept.', 18.2, 18.663],
      ['14.', 18.663, 18.663],
      ['The', 19.483, 19.563],
    );
    const tokens = buildDisplayTokens('wept. 14. The', alignment);
    const wordTokens = tokens.filter((t): t is WordSegment => t.kind === 'word');
    // Numeric token is matched-but-unaligned: slot consumed, no timing,
    // neighbours unaffected.
    expect(wordTokens.map((t) => t.alignmentIndex)).toEqual([0, 1, 2]);
    expect(wordTokens[1].start).toBeNull();
    // Inside the previous word it is active…
    expect(findActiveWordIndex(alignment, 18.662)).toBe(0);
    // …at the numeric token's collapsed instant nothing is active (the
    // valid-to-valid gap of 820ms is silence, so no hold is fabricated)…
    expect(findActiveWordIndex(alignment, 18.663)).toBe(-1);
    // …through the long silence it stays clear…
    expect(findActiveWordIndex(alignment, 19.0)).toBe(-1);
    // …and the next word activates normally.
    expect(findActiveWordIndex(alignment, 19.5)).toBe(2);

    // A zero-duration token between two valid words 100ms apart does not
    // become active itself, but the micro-gap policy still applies
    // between the surrounding valid intervals.
    const withZero = words(['a', 1, 1.2], ['14.', 1.25, 1.25], ['b', 1.3, 1.5]);
    expect(findActiveWordIndex(withZero, 1.25)).toBe(0);
    expect(findActiveWordIndex(withZero, 1.27)).toBe(0);
    expect(findActiveWordIndex(withZero, 1.3)).toBe(2);
  });

  it('matches contractions and hyphenated words', () => {
    const tokens = buildDisplayTokens(
      "I don't know the white-robed captain's name.",
      words(
        ['I', 0, 0.2],
        ["don't", 0.2, 0.5],
        ['know', 0.5, 0.8],
        ['the', 0.8, 0.9],
        ['white-robed', 0.9, 1.3],
        ["captain's", 1.3, 1.7],
        ['name.', 1.7, 2],
      ),
    );
    const wordTokens = tokens.filter((t): t is WordSegment => t.kind === 'word');
    expect(wordTokens.map((t) => t.alignmentIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('returns the containing word at start, middle, and exact boundaries', () => {
    expect(findActiveWordIndex(alignment, 0.3)).toBe(0);
    expect(findActiveWordIndex(alignment, 1.2)).toBe(1);
    expect(findActiveWordIndex(alignment, 0.86)).toBe(1);
    expect(findActiveWordIndex(alignment, 1.999)).toBe(2);
  });

  it('handles empty/null alignment and invalid intervals', () => {
    expect(findActiveWordIndex([], 1)).toBe(-1);
    expect(findActiveWordIndex(null, 1)).toBe(-1);
    expect(findActiveWordIndex(undefined, 1)).toBe(-1);
    // Words arrive chronologically from the backend; an invalid interval
    // (end <= start) at the same start must never become active.
    expect(findActiveWordIndex(words(['bad', 1, 1], ['ok', 1, 3]), 1.5)).toBe(1);
  });

  it('picks the last containing word when intervals overlap', () => {
    const overlapping = words(['a', 0, 2], ['b', 1, 3]);
    expect(findActiveWordIndex(overlapping, 1.5)).toBe(1);
  });
});

describe('getTokenVisualStates + getCurrentSentenceIndex', () => {
  const text = 'Learning English. Now we read.';
  const alignment = words(
    ['Learning', 0.3, 0.85],
    ['English', 0.86, 1.4],
    ['Now', 1.5, 1.8],
    ['we', 1.8, 2],
    ['read', 2, 2.5],
  );
  const tokens = buildDisplayTokens(text, alignment);

  it('marks played/active/upcoming from exact backend intervals', () => {
    const states = getTokenVisualStates(tokens, 1.2, findActiveWordIndex(alignment, 1.2));
    const wordStates = tokens
      .map((token, i) => (token.kind === 'word' ? states[i] : null))
      .filter((s) => s !== null);
    expect(wordStates).toEqual(['played', 'active', 'upcoming', 'upcoming', 'upcoming']);
  });

  it('current sentence follows the active word, then the next word in gaps', () => {
    expect(getCurrentSentenceIndex(tokens, 1, 1.2)).toBe(0);
    expect(getCurrentSentenceIndex(tokens, -1, 1.45)).toBe(1);
    expect(getCurrentSentenceIndex(tokens, -1, 0)).toBe(0);
    expect(getCurrentSentenceIndex(tokens, -1, 99)).toBe(1);
  });

  it('groups segments into sentences without losing words', () => {
    const sentences = groupSegmentsBySentence(tokens);
    expect(sentences).toHaveLength(2);
    expect(sentences[0].map((s) => s.raw).join('')).toBe('Learning English. ');
    expect(sentences[1].map((s) => s.raw).join('')).toBe('Now we read.');
  });
});

describe('computeScrollOffset', () => {
  it('sums previous heights plus gaps, clamped at zero', () => {
    expect(computeScrollOffset([100, 50, 80], 0)).toBe(0);
    expect(computeScrollOffset([100, 50, 80], 1)).toBe(100 + 12 - 16);
    expect(computeScrollOffset([100, 50, 80], 2)).toBe(100 + 12 + 50 + 12 - 16);
    expect(computeScrollOffset([10], 1)).toBe(6);
    expect(computeScrollOffset([], 3)).toBe(0);
  });
});

describe('formatPlaybackTime', () => {
  it('formats m:ss and h:mm:ss, guards invalid values', () => {
    expect(formatPlaybackTime(0)).toBe('0:00');
    expect(formatPlaybackTime(5)).toBe('0:05');
    expect(formatPlaybackTime(65)).toBe('1:05');
    expect(formatPlaybackTime(600)).toBe('10:00');
    expect(formatPlaybackTime(3661)).toBe('1:01:01');
    expect(formatPlaybackTime(-3)).toBe('0:00');
    expect(formatPlaybackTime(Number.NaN)).toBe('0:00');
  });
});
