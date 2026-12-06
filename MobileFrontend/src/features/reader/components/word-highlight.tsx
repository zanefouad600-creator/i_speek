import { memo } from 'react';
import { StyleSheet, Text } from 'react-native';

import { colors } from '@/theme';

import type { WordVisualState } from '../services/reading-sync.service';

export interface WordHighlightProps {
  /** Exact slice of the original page text (never normalized for display). */
  raw: string;
  state: WordVisualState;
  /** Backend start time in seconds; enables tap-to-seek when set. */
  seekTargetSeconds: number | null;
  onWordSeek?: (seconds: number) => void;
}

/**
 * One highlighted word. Memoized on primitive props (raw/state/seek target)
 * so playback ticks only re-render words whose state changed.
 */
export const WordHighlight = memo(function WordHighlight({
  raw,
  state,
  seekTargetSeconds,
  onWordSeek,
}: WordHighlightProps) {
  const style =
    state === 'active' ? styles.active : state === 'played' ? styles.played : styles.upcoming;

  const handlePress =
    seekTargetSeconds !== null && onWordSeek ? () => onWordSeek(seekTargetSeconds) : undefined;

  return (
    <Text style={style} onPress={handlePress}>
      {raw}
    </Text>
  );
});

const styles = StyleSheet.create({
  upcoming: {
    color: colors.light.text,
  },
  played: {
    color: colors.light.textMuted,
  },
  active: {
    color: '#ffffff',
    backgroundColor: colors.light.primary,
    fontWeight: '700',
    borderRadius: 4,
    overflow: 'hidden',
  },
});
