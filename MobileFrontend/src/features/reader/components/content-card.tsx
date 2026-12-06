import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontSizes, radii, spacing } from '@/theme';

import type { CatalogueItem } from '../api/reader.types';

export interface ContentCardProps {
  item: CatalogueItem;
  onPress: () => void;
}

function statusColors(status: string): { backgroundColor: string; color: string } {
  switch (status) {
    case 'READY':
      return { backgroundColor: colors.light.surface, color: colors.light.success };
    case 'FAILED':
    case 'PARTIALLY_FAILED':
    case 'CANCELLED':
      return { backgroundColor: colors.light.dangerSurface, color: colors.light.danger };
    default:
      return { backgroundColor: colors.light.surface, color: colors.light.primary };
  }
}

/**
 * Catalogue entry: title, published page count, processing status, and —
 * only when the backend included `latestVersion` (owner/admin) — processing
 * progress counts.
 */
export function ContentCard({ item, onPress }: ContentCardProps) {
  const pageCount = item.publishedVersion?.pageCount ?? item.latestVersion?.pageCount;
  const latest = item.latestVersion;
  const progress =
    latest && latest.pageCount > 0
      ? Math.min(1, Math.max(0, latest.completedPageCount / latest.pageCount))
      : null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.title}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.headerRow}>
        <Text style={styles.title} numberOfLines={2}>
          {item.title}
        </Text>
        <View style={[styles.chip, statusColors(item.status)]}>
          <Text style={[styles.chipLabel, statusColors(item.status)]}>{item.status}</Text>
        </View>
      </View>

      <Text style={styles.meta}>
        {pageCount !== undefined ? `${pageCount} pages` : 'Pages unavailable yet'}
      </Text>

      {latest ? (
        <View style={styles.progressSection}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${(progress ?? 0) * 100}%` }]} />
          </View>
          <Text style={styles.meta}>
            {latest.completedPageCount}/{latest.pageCount} pages processed
            {latest.failedPageCount > 0 ? ` · ${latest.failedPageCount} failed` : ''}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: colors.light.border,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.xs,
    backgroundColor: colors.light.background,
  },
  pressed: {
    opacity: 0.75,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  title: {
    flex: 1,
    fontSize: fontSizes.md,
    fontWeight: '700',
    color: colors.light.text,
  },
  chip: {
    borderRadius: 999,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  chipLabel: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
  },
  meta: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
  },
  progressSection: {
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.light.surface,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.light.primary,
  },
});
