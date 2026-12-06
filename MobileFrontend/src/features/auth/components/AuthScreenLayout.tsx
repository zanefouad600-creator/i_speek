import type { PropsWithChildren } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Screen } from '@/components/common/Screen';
import { colors, fontSizes, spacing } from '@/theme';

export interface AuthScreenLayoutProps extends PropsWithChildren {
  title: string;
  subtitle?: string;
}

/** Shared scaffold for auth/form screens: safe area, keyboard avoidance, scroll. */
export function AuthScreenLayout({ title, subtitle, children }: AuthScreenLayoutProps) {
  return (
    <Screen>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.header}>
            <Text style={styles.appName}>LearnEN</Text>
            <Text style={styles.title}>{title}</Text>
            {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
          </View>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: spacing.lg,
    gap: spacing.lg,
  },
  header: {
    gap: spacing.xs,
  },
  appName: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
    letterSpacing: 0.5,
    color: colors.light.primary,
  },
  title: {
    fontSize: fontSizes.xl,
    fontWeight: '700',
    color: colors.light.text,
  },
  subtitle: {
    fontSize: fontSizes.md,
    color: colors.light.textMuted,
  },
});
