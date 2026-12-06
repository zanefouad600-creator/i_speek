import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/ui/Button';
import { colors, fontSizes } from '@/theme';

export interface PageNavigationProps {
  currentLabel: string;
  canGoPrevious: boolean;
  canGoNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

/** Previous / current-page / Next row for the reader toolbar. */
export function PageNavigation({
  currentLabel,
  canGoPrevious,
  canGoNext,
  onPrevious,
  onNext,
}: PageNavigationProps) {
  return (
    <View style={styles.container}>
      <View style={styles.flexItem}>
        <Button
          title="Previous"
          variant="outline"
          testID="reader-prev-page"
          disabled={!canGoPrevious}
          onPress={onPrevious}
        />
      </View>
      <Text style={styles.label}>{currentLabel}</Text>
      <View style={styles.flexItem}>
        <Button
          title="Next"
          variant="outline"
          testID="reader-next-page"
          disabled={!canGoNext}
          onPress={onNext}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  flexItem: {
    flex: 1,
  },
  label: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    color: colors.light.textMuted,
  },
});
