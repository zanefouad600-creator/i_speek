import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Screen } from '@/components/common/Screen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { getAuthErrorMessage } from '@/features/auth/errors';
import { colors, fontSizes, radii, spacing } from '@/theme';

import { useContentDetails } from '../hooks/use-content-details';
import { useContentPages } from '../hooks/use-content-pages';

/**
 * Content details + page list. Processing internals (latest-version
 * counts/error summary) render only when the backend included
 * `latestVersion` (owner/admin); regular readers see published metadata.
 */
export function ContentDetailsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; title?: string }>();
  const contentId = Array.isArray(params.id) ? params.id[0] : params.id;
  const titleParam = Array.isArray(params.title) ? params.title[0] : params.title;

  const detailsQuery = useContentDetails(contentId ?? '');
  const pagesQuery = useContentPages(contentId ?? '');

  const details = detailsQuery.data;
  const title = details?.title ?? titleParam ?? 'Content';
  const latestVersion = details?.latestVersion ?? null;
  const publishedVersion = details?.publishedVersion ?? null;
  const totalPages =
    pagesQuery.total > 0 ? pagesQuery.total : (latestVersion ?? publishedVersion)?.pageCount;

  const firstReadablePage =
    pagesQuery.items.find((page) => page.status === 'COMPLETED') ?? pagesQuery.items[0];

  const openPage = (pageNumber: number) => {
    router.push({
      pathname: '/contents/[id]/pages/[pageNumber]',
      params: { id: contentId ?? '', pageNumber: String(pageNumber), title },
    });
  };

  const isRefreshing = detailsQuery.isRefetching || pagesQuery.isRefetching;

  return (
    <Screen>
      <Pressable
        accessibilityRole="link"
        testID="details-back"
        hitSlop={8}
        style={styles.backLink}
        onPress={() => router.back()}
      >
        <Text style={styles.backText}>← Back</Text>
      </Pressable>

      <FlatList
        data={pagesQuery.items}
        keyExtractor={(item) => String(item.pageNumber)}
        contentContainerStyle={styles.list}
        onEndReached={() => {
          if (pagesQuery.hasNextPage && !pagesQuery.isFetchingNextPage) {
            void pagesQuery.fetchNextPage();
          }
        }}
        onEndReachedThreshold={0.4}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing && !pagesQuery.isFetchingNextPage}
            onRefresh={() => {
              void detailsQuery.refetch();
              void pagesQuery.refetch();
            }}
          />
        }
        ListHeaderComponent={
          <View style={styles.headerSection}>
            <Text style={styles.title}>{title}</Text>

            {detailsQuery.isPending ? (
              <View style={styles.centeredRow}>
                <ActivityIndicator accessibilityLabel="Loading content details" />
                <Text style={styles.muted}>Loading details…</Text>
              </View>
            ) : detailsQuery.isError ? (
              <Banner message={getAuthErrorMessage(detailsQuery.error)} kind="error" />
            ) : details ? (
              <View style={styles.card}>
                <DetailRow label="Status" value={details.status} />
                <DetailRow
                  label="Total pages"
                  value={totalPages !== undefined ? String(totalPages) : '—'}
                />
                {publishedVersion ? (
                  <DetailRow
                    label="Published version"
                    value={`v${publishedVersion.versionNumber} · ${publishedVersion.pageCount} pages`}
                  />
                ) : null}
                {latestVersion ? (
                  <>
                    <DetailRow label="Processing" value={latestVersion.status} />
                    <DetailRow
                      label="Pages processed"
                      value={`${latestVersion.completedPageCount}/${latestVersion.pageCount}`}
                    />
                    <DetailRow label="Failed pages" value={String(latestVersion.failedPageCount)} />
                    {latestVersion.errorSummary ? (
                      <DetailRow label="Error summary" value={latestVersion.errorSummary} />
                    ) : null}
                  </>
                ) : null}
              </View>
            ) : null}

            <Button
              title="Start reading"
              testID="details-start-reading"
              disabled={!firstReadablePage || pagesQuery.isPending}
              onPress={() => {
                if (firstReadablePage) {
                  openPage(firstReadablePage.pageNumber);
                }
              }}
            />

            <Text style={styles.sectionTitle}>Pages</Text>
            {pagesQuery.isError && pagesQuery.items.length === 0 ? (
              <Banner message={getAuthErrorMessage(pagesQuery.error)} kind="error" />
            ) : undefined}
          </View>
        }
        ListEmptyComponent={
          pagesQuery.isPending ? (
            <View style={styles.centeredRow}>
              <ActivityIndicator accessibilityLabel="Loading pages" />
              <Text style={styles.muted}>Loading pages…</Text>
            </View>
          ) : !pagesQuery.isError ? (
            <Text style={styles.muted}>
              {details?.status === 'READY'
                ? 'No pages are available for this content yet.'
                : 'Pages will appear here once processing creates them.'}
            </Text>
          ) : undefined
        }
        ListFooterComponent={
          pagesQuery.isFetchingNextPage ? (
            <View style={styles.footerSpinner}>
              <ActivityIndicator accessibilityLabel="Loading more pages" />
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Page ${item.pageNumber}`}
            testID={`details-page-${item.pageNumber}`}
            onPress={() => openPage(item.pageNumber)}
            style={({ pressed }) => [styles.pageCard, pressed && styles.pressed]}
          >
            <Text style={styles.pageTitle}>Page {item.pageNumber}</Text>
            <Text style={styles.muted}>
              {item.status} · {item.wordCount} words
            </Text>
            <View style={styles.badgeRow}>
              <Text style={[styles.badge, item.hasAudio && styles.badgeActive]}>
                {item.hasAudio ? 'Audio ✓' : 'No audio'}
              </Text>
              <Text style={[styles.badge, item.hasAlignment && styles.badgeActive]}>
                {item.hasAlignment ? 'Highlighting ✓' : 'No highlighting'}
              </Text>
            </View>
          </Pressable>
        )}
      />
    </Screen>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backLink: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  backText: {
    fontSize: fontSizes.md,
    fontWeight: '600',
    color: colors.light.primary,
  },
  list: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xl,
    gap: spacing.md,
  },
  headerSection: {
    gap: spacing.md,
    paddingTop: spacing.sm,
  },
  title: {
    fontSize: fontSizes.xl,
    fontWeight: '700',
    color: colors.light.text,
  },
  sectionTitle: {
    fontSize: fontSizes.lg,
    fontWeight: '700',
    color: colors.light.text,
    marginTop: spacing.sm,
  },
  card: {
    borderWidth: 1,
    borderColor: colors.light.border,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.md,
    backgroundColor: colors.light.background,
  },
  detailRow: {
    gap: spacing.xs,
  },
  detailLabel: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    color: colors.light.textMuted,
  },
  detailValue: {
    fontSize: fontSizes.md,
    color: colors.light.text,
  },
  pageCard: {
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
  pageTitle: {
    fontSize: fontSizes.md,
    fontWeight: '700',
    color: colors.light.text,
  },
  badgeRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  badge: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
    borderWidth: 1,
    borderColor: colors.light.border,
    borderRadius: 999,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  badgeActive: {
    color: colors.light.success,
    borderColor: colors.light.success,
  },
  muted: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
  },
  centeredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
  },
  footerSpinner: {
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
});
