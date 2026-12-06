import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { colors, fontSizes, radii, spacing } from '@/theme';

export type BannerKind = 'error' | 'info' | 'success';

export interface BannerProps {
  message: string | null | undefined;
  kind?: BannerKind;
}

/** Inline message banner for form-level (non-field) feedback. Renders nothing when empty. */
export function Banner({ message, kind = 'error' }: BannerProps) {
  if (!message) {
    return null;
  }

  return (
    <View style={[styles.base, kindStyles[kind].container]} accessibilityLiveRegion="polite">
      <Text style={[styles.text, kindStyles[kind].text]}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  text: {
    fontSize: fontSizes.sm,
  },
  errorContainer: { backgroundColor: colors.light.dangerSurface, borderColor: colors.light.danger },
  errorText: { color: colors.light.danger },
  infoContainer: { backgroundColor: colors.light.surface, borderColor: colors.light.border },
  infoText: { color: colors.light.text },
  successContainer: { backgroundColor: colors.light.surface, borderColor: colors.light.success },
  successText: { color: colors.light.success },
});

const kindStyles: Record<
  BannerKind,
  { container: StyleProp<ViewStyle>; text: StyleProp<TextStyle> }
> = {
  error: { container: styles.errorContainer, text: styles.errorText },
  info: { container: styles.infoContainer, text: styles.infoText },
  success: { container: styles.successContainer, text: styles.successText },
};
