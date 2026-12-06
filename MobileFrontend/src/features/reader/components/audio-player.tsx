import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontSizes, spacing } from '@/theme';

import { formatPlaybackTime } from '../services/reading-sync.service';
import { ReadingProgress } from './reading-progress';

export interface AudioPlayerProps {
  isPlaying: boolean;
  isBuffering: boolean;
  isLoaded: boolean;
  positionSeconds: number;
  durationSeconds: number;
  playbackRate: number;
  disabled?: boolean;
  onTogglePlay: () => void;
  onSeek: (seconds: number) => void;
  onCyclePlaybackRate: () => void;
}

/**
 * Compact page-audio controls: play/pause, seekable progress with
 * elapsed/total time, and playback-rate cycling. Playback itself lives in
 * `useReadingAudioPlayer` (Feature audio service) — this component is
 * purely presentational.
 */
export function AudioPlayer({
  isPlaying,
  isBuffering,
  isLoaded,
  positionSeconds,
  durationSeconds,
  playbackRate,
  disabled = false,
  onTogglePlay,
  onSeek,
  onCyclePlaybackRate,
}: AudioPlayerProps) {
  return (
    <View style={styles.container}>
      <Pressable
        testID="audio-play-pause"
        accessibilityRole="button"
        accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
        accessibilityState={{ disabled, busy: isBuffering }}
        disabled={disabled}
        onPress={onTogglePlay}
        style={({ pressed }) => [
          styles.playButton,
          disabled && styles.disabled,
          pressed && !disabled && styles.pressed,
        ]}
      >
        {isBuffering && !isPlaying ? (
          <ActivityIndicator color="#ffffff" accessibilityLabel="Buffering" />
        ) : (
          <Text style={styles.playGlyph}>{isPlaying ? '❚❚' : '▶'}</Text>
        )}
      </Pressable>

      <View style={styles.center}>
        <ReadingProgress
          positionSeconds={positionSeconds}
          durationSeconds={durationSeconds}
          onSeek={onSeek}
          disabled={disabled || !isLoaded}
        />
        <View style={styles.timesRow}>
          <Text style={styles.time}>{formatPlaybackTime(positionSeconds)}</Text>
          <Text style={styles.time}>{formatPlaybackTime(durationSeconds)}</Text>
        </View>
      </View>

      <Pressable
        testID="audio-cycle-rate"
        accessibilityRole="button"
        accessibilityLabel="Playback speed"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onCyclePlaybackRate}
        style={({ pressed }) => [
          styles.rateButton,
          disabled && styles.disabled,
          pressed && !disabled && styles.pressed,
        ]}
      >
        <Text style={styles.rateLabel}>{playbackRate}x</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  playButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.light.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playGlyph: {
    color: '#ffffff',
    fontSize: 18,
    fontWeight: '700',
  },
  center: {
    flex: 1,
  },
  timesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  time: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
    fontVariant: ['tabular-nums'],
  },
  rateButton: {
    minWidth: 52,
    minHeight: 40,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  rateLabel: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
    color: colors.light.text,
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.75,
  },
});
