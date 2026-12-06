import { useRouter } from 'expo-router';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { Screen } from '@/components/common/Screen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { getAuthErrorMessage } from '@/features/auth/errors';
import { colors, fontSizes, spacing } from '@/theme';

import { ContentCard } from '../components/content-card';
import { useContentCatalogue } from '../hooks/use-content-catalogue';

/**
 * Reader catalogue (`GET /contents`): published contents for regular
 * users; owners/admins additionally see their processing items. Paginated
 * with infinite scroll; pull-to-refresh reloads loaded pages.
 */
export function ContentCatalogueScreen() {
  const router = useRouter();
  const catalogue = useContentCatalogue();

  return (
    <Screen>
      <View style={styles.header}>
        <Text style={styles.title}>Reading Library</Text>
        <Text style={styles.subtitle}>Choose a lesson to start reading and listening.</Text>
      </View>

      {catalogue.isPending ? (
        <View style={styles.centered}>
          <ActivityIndicator accessibilityLabel="Loading contents" color={colors.light.primary} />
          <Text style={styles.muted}>Loading contents…</Text>
        </View>
      ) : catalogue.isError && catalogue.items.length === 0 ? (
        <View style={styles.section}>
          <Banner message={getAuthErrorMessage(catalogue.error)} kind="error" />
          <Button
            title="Retry"
            variant="outline"
            loading={catalogue.isFetching}
            onPress={() => {
              void catalogue.refetch();
            }}
          />
        </View>
      ) : (
        <FlatList
          data={catalogue.items}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          onEndReached={() => {
            if (catalogue.hasNextPage && !catalogue.isFetchingNextPage) {
              void catalogue.fetchNextPage();
            }
          }}
          onEndReachedThreshold={0.4}
          refreshControl={
            <RefreshControl
              refreshing={catalogue.isRefetching && !catalogue.isFetchingNextPage}
              onRefresh={() => {
                void catalogue.refetch();
              }}
            />
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>No content available yet</Text>
              <Text style={styles.muted}>Published lessons will appear here. Pull to refresh.</Text>
            </View>
          }
          ListFooterComponent={
            catalogue.isFetchingNextPage ? (
              <View style={styles.footerSpinner}>
                <ActivityIndicator accessibilityLabel="Loading more contents" />
              </View>
            ) : undefined
          }
          renderItem={({ item }) => (
            <ContentCard
              item={item}
              onPress={() =>
                router.push({
                  pathname: '/contents/[id]',
                  params: { id: item.id, title: item.title },
                })
              }
            />
          )}
        />
      )}

      {catalogue.isError && catalogue.items.length > 0 ? (
        <View style={styles.footerBanner}>
          <Banner message={getAuthErrorMessage(catalogue.error)} kind="error" />
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.xs,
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
  list: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xl,
    gap: spacing.md,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  section: {
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
  },
  empty: {
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xl,
  },
  emptyTitle: {
    fontSize: fontSizes.md,
    fontWeight: '700',
    color: colors.light.text,
  },
  muted: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
    textAlign: 'center',
  },
  footerSpinner: {
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  footerBanner: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
});
