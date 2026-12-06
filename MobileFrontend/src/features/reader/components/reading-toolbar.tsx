import { StyleSheet, View } from 'react-native';

import { colors, spacing } from '@/theme';

import { AudioPlayer, type AudioPlayerProps } from './audio-player';
import { PageNavigation, type PageNavigationProps } from './page-navigation';

export interface ReadingToolbarProps {
  audio: AudioPlayerProps;
  navigation: PageNavigationProps;
}

/** Bottom reader bar: page audio controls over page navigation. */
export function ReadingToolbar({ audio, navigation }: ReadingToolbarProps) {
  return (
    <View style={styles.container}>
      <AudioPlayer {...audio} />
      <PageNavigation {...navigation} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderTopWidth: 1,
    borderTopColor: colors.light.border,
    backgroundColor: colors.light.background,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.sm,
  },
});
