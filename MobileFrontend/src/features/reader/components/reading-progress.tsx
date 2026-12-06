import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { colors } from '@/theme';

export interface ReadingProgressProps {
  positionSeconds: number;
  durationSeconds: number;
  /** When provided, the bar is tappable-to-seek. */
  onSeek?: (seconds: number) => void;
  disabled?: boolean;
}

/** Seekable playback progress bar (tap position → seek). */
export function ReadingProgress({
  positionSeconds,
  durationSeconds,
  onSeek,
  disabled = false,
}: ReadingProgressProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const progress =
    durationSeconds > 0 ? Math.min(1, Math.max(0, positionSeconds / durationSeconds)) : 0;

  return (
    <Pressable
      testID="audio-seek-bar"
      accessibilityRole="adjustable"
      accessibilityLabel="Seek"
      accessibilityState={{ disabled: disabled || !onSeek }}
      disabled={disabled || !onSeek}
      onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
      onPress={(event) => {
        if (!onSeek || disabled || trackWidth <= 0 || durationSeconds <= 0) {
          return;
        }
        const ratio = Math.min(1, Math.max(0, event.nativeEvent.locationX / trackWidth));
        onSeek(ratio * durationSeconds);
      }}
      style={styles.track}
    >
      <View style={[styles.fill, { width: `${progress * 100}%` }]} />
      <View style={[styles.knob, { left: `${progress * 100}%` }]} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    height: 24,
    justifyContent: 'center',
  },
  fill: {
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.light.primary,
  },
  knob: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    marginLeft: -7,
    backgroundColor: colors.light.primary,
  },
});
