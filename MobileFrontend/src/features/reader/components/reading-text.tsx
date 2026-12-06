import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

import { colors, fontSizes, radii, spacing } from '@/theme';

import type { WordAlignment } from '../api/reader.types';
import {
  SENTENCE_GAP_PX,
  buildDisplayTokens,
  computeScrollOffset,
  findActiveWordIndex,
  getCurrentSentenceIndex,
  getTokenVisualStates,
  groupSegmentsBySentence,
  type DisplaySegment,
} from '../services/reading-sync.service';
import { WordHighlight } from './word-highlight';

export interface ReadingTextProps {
  text: string;
  alignment: WordAlignment | null;
  positionSeconds: number;
  isPlaying: boolean;
  /** Seek-and-play target for tapped words (backend timestamps only). */
  onWordSeek?: (seconds: number) => void;
  scrollRef?: RefObject<ScrollViewInstance | null>;
}

/**
 * Page text with karaoke highlighting.
 *
 * Without alignment the raw text renders as one plain Text node (cheapest
 * path). With alignment, words render as memoized spans grouped into
 * sentence blocks; the active sentence is tinted, the active word is
 * filled, played words mute, upcoming words stay normal. While playing,
 * the view auto-scrolls to keep the active sentence near the top
 * (sentence heights are measured via onLayout; offsets are pure math).
 */
export function ReadingText({
  text,
  alignment,
  positionSeconds,
  isPlaying,
  onWordSeek,
  scrollRef,
}: ReadingTextProps) {
  const segments = useMemo(
    () => (alignment ? buildDisplayTokens(text, alignment.words) : null),
    [alignment, text],
  );

  // Visual states only change when playback crosses a timestamp boundary
  // (a segment start/end) or the active word changes. Bucketing the
  // position by boundary index lets the memos below skip recomputation on
  // every interpolated tick that crosses no boundary.
  const visualBoundaries = useMemo(() => {
    if (!segments) {
      return [];
    }
    const boundaries: number[] = [];
    for (const segment of segments) {
      if (segment.kind === 'word' && segment.start !== null) {
        boundaries.push(segment.start);
        if (segment.end !== null) {
          boundaries.push(segment.end);
        }
      }
    }
    boundaries.sort((a, b) => a - b);
    return boundaries;
  }, [segments]);

  const visualBoundaryIndex = useMemo(() => {
    let lo = 0;
    let hi = visualBoundaries.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (visualBoundaries[mid] <= positionSeconds) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }, [positionSeconds, visualBoundaries]);

  const statePositionSeconds =
    visualBoundaryIndex === 0 ? -1 : (visualBoundaries[visualBoundaryIndex - 1] ?? -1);

  const activeAlignmentIndex = useMemo(
    () => (alignment ? findActiveWordIndex(alignment.words, positionSeconds) : -1),
    [alignment, positionSeconds],
  );

  const visualStates = useMemo(
    () =>
      segments ? getTokenVisualStates(segments, statePositionSeconds, activeAlignmentIndex) : null,
    [activeAlignmentIndex, segments, statePositionSeconds],
  );

  const sentences = useMemo(
    () => (segments ? groupSegmentsBySentence(segments) : null),
    [segments],
  );

  const segmentIndexByToken = useMemo(() => {
    const indexByToken = new Map<DisplaySegment, number>();
    segments?.forEach((segment, index) => indexByToken.set(segment, index));
    return indexByToken;
  }, [segments]);

  const currentSentenceIndex = useMemo(
    () =>
      segments ? getCurrentSentenceIndex(segments, activeAlignmentIndex, statePositionSeconds) : 0,
    [activeAlignmentIndex, segments, statePositionSeconds],
  );

  const sentenceHeightsRef = useRef<number[]>([]);

  useEffect(() => {
    if (!isPlaying || !scrollRef?.current) {
      return;
    }
    scrollRef.current.scrollTo({
      y: computeScrollOffset(sentenceHeightsRef.current, currentSentenceIndex),
      animated: true,
    });
  }, [currentSentenceIndex, isPlaying, scrollRef]);

  if (!segments || !sentences || !visualStates) {
    return <Text style={styles.plainText}>{text}</Text>;
  }

  // Segment index in the flat array lives in segmentIndexByToken (memoized
  // with the segments) for aligned visual-state lookup.

  return (
    <View style={styles.sentences}>
      {sentences.map((sentenceSegments, sentenceIdx) => (
        <Text
          key={sentenceIdx}
          style={[styles.sentence, sentenceIdx === currentSentenceIndex && styles.sentenceActive]}
          onLayout={(event) => {
            sentenceHeightsRef.current[sentenceIdx] = event.nativeEvent.layout.height;
          }}
        >
          {sentenceSegments.map((segment, segmentIdx) => {
            if (segment.kind === 'whitespace') {
              return <Text key={segmentIdx}>{segment.raw}</Text>;
            }
            const flatIndex = segmentIndexByToken.get(segment) ?? -1;
            const state = flatIndex >= 0 ? (visualStates[flatIndex] ?? 'upcoming') : 'upcoming';
            return (
              <WordHighlight
                key={segmentIdx}
                raw={segment.raw}
                state={state}
                seekTargetSeconds={segment.start}
                onWordSeek={onWordSeek}
              />
            );
          })}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  plainText: {
    fontSize: fontSizes.lg,
    lineHeight: 30,
    color: colors.light.text,
  },
  sentences: {
    gap: SENTENCE_GAP_PX,
  },
  sentence: {
    fontSize: fontSizes.lg,
    lineHeight: 30,
    color: colors.light.text,
    borderRadius: radii.md,
    paddingHorizontal: spacing.xs,
  },
  sentenceActive: {
    backgroundColor: colors.light.surface,
  },
});
