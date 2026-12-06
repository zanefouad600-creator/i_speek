import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';

import { Screen } from '@/components/common/Screen';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { getAuthErrorMessage } from '@/features/auth/errors';
import { colors, fontSizes, spacing } from '@/theme';

import { ReadingText } from '../components/reading-text';
import { ReadingToolbar } from '../components/reading-toolbar';
import { useContentDetails } from '../hooks/use-content-details';
import { useReadingAudioPlayer } from '../hooks/use-reading-audio-player';
import { useReadingPage } from '../hooks/use-reading-page';

const PLAYBACK_RATES = [1, 1.25, 1.5, 0.75] as const;

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function parsePageNumber(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

/**
 * Page-by-page reading screen.
 *
 * - Text always renders when present; audio/alignment problems degrade to
 *   banners, never a blocked reader.
 * - Page changes stop the previous page's audio immediately (hook resets),
 *   fetch the new page via TanStack cache, load its own signed audio URL,
 *   and start from position zero with that page's alignment only.
 * - Signed audio URLs are never persisted beyond the query cache; the
 *   audio hook refetches the page for a fresh URL before playing stale data.
 */
export function ReaderScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    id: string;
    pageNumber?: string | string[];
    title?: string;
  }>();
  const contentId = firstParam(params.id) ?? '';
  const titleParam = firstParam(params.title);

  const [currentPageNumber, setCurrentPageNumber] = useState(() =>
    parsePageNumber(firstParam(params.pageNumber)),
  );

  const pageQuery = useReadingPage(contentId, currentPageNumber);
  const detailsQuery = useContentDetails(contentId);
  const page = pageQuery.data;

  const refetchPage = useCallback(async () => {
    const result = await pageQuery.refetch();
    return result.data;
  }, [pageQuery]);

  const audio = useReadingAudioPlayer({
    page,
    pageDataUpdatedAt: pageQuery.dataUpdatedAt,
    refetchPage,
  });

  const scrollRef = useRef<ScrollViewInstance | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [currentPageNumber]);

  const totalPages =
    detailsQuery.data?.latestVersion?.pageCount ?? detailsQuery.data?.publishedVersion?.pageCount;
  const title = detailsQuery.data?.title ?? titleParam ?? 'Reading';

  const {
    pause: pauseAudio,
    play: playAudio,
    seekTo: seekAudio,
    setPlaybackRate: setPlaybackRateAudio,
    isPlaying: audioIsPlaying,
    playbackRate: currentPlaybackRate,
  } = audio;

  const goToPage = useCallback(
    (nextPage: number) => {
      pauseAudio();
      setCurrentPageNumber(nextPage);
    },
    [pauseAudio],
  );

  const canGoPrevious = currentPageNumber > 1;
  const canGoNext = totalPages === undefined || currentPageNumber < totalPages;

  const cyclePlaybackRate = useCallback(() => {
    const index = PLAYBACK_RATES.indexOf(currentPlaybackRate as (typeof PLAYBACK_RATES)[number]);
    const next = PLAYBACK_RATES[(index + 1) % PLAYBACK_RATES.length] ?? 1;
    setPlaybackRateAudio(next);
  }, [currentPlaybackRate, setPlaybackRateAudio]);

  const handleWordSeek = useCallback(
    (seconds: number) => {
      void seekAudio(seconds);
      if (!audioIsPlaying) {
        void playAudio();
      }
    },
    [audioIsPlaying, playAudio, seekAudio],
  );

  const hasText = Boolean(page?.text.trim());

  return (
    <Screen>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="link"
          testID="reader-back"
          hitSlop={8}
          onPress={() => router.back()}
        >
          <Text style={styles.backText}>← Back</Text>
        </Pressable>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.pageLabel}>
          Page {currentPageNumber}
          {totalPages !== undefined ? ` of ${totalPages}` : ''}
        </Text>
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        {pageQuery.isPending && !page ? (
          <View style={styles.centered}>
            <ActivityIndicator accessibilityLabel="Loading page" color={colors.light.primary} />
            <Text style={styles.muted}>Loading page…</Text>
          </View>
        ) : pageQuery.isError && !page ? (
          <View style={styles.section}>
            <Banner message={getAuthErrorMessage(pageQuery.error)} kind="error" />
            <Button
              title="Retry"
              variant="outline"
              loading={pageQuery.isFetching}
              onPress={() => {
                void pageQuery.refetch();
              }}
            />
            {currentPageNumber > 1 ? (
              <Button
                title="Previous page"
                variant="outline"
                testID="reader-error-prev-page"
                onPress={() => goToPage(currentPageNumber - 1)}
              />
            ) : null}
          </View>
        ) : page ? (
          <View style={styles.section}>
            {page.status === 'FAILED' ? (
              <Banner
                message="This page failed to process. Any text shown below may be incomplete."
                kind="error"
              />
            ) : page.status !== 'COMPLETED' ? (
              <Banner
                message={`This page is still being processed (${page.status}).`}
                kind="info"
              />
            ) : null}

            {!page.audio ? (
              <Banner
                message="Audio is not available for this page yet. You can keep reading the text."
                kind="info"
              />
            ) : null}
            {page.audio && !page.alignment ? (
              <Banner message="Word highlighting is not available for this page." kind="info" />
            ) : null}
            {page.audio && audio.errorMessage ? (
              <Banner message={audio.errorMessage} kind="error" />
            ) : null}

            {hasText ? (
              <ReadingText
                text={page.text}
                alignment={page.alignment}
                positionSeconds={audio.currentTimeSeconds}
                isPlaying={audio.isPlaying}
                onWordSeek={page.alignment ? handleWordSeek : undefined}
                scrollRef={scrollRef}
              />
            ) : (
              <Text style={styles.muted}>
                {page.status === 'COMPLETED'
                  ? 'This page has no readable text yet.'
                  : 'No readable text for this page yet.'}
              </Text>
            )}
          </View>
        ) : null}
      </ScrollView>

      {page ? (
        <ReadingToolbar
          audio={{
            isPlaying: audio.isPlaying,
            isBuffering: audio.isBuffering,
            isLoaded: audio.isLoaded,
            positionSeconds: audio.currentTimeSeconds,
            durationSeconds: audio.durationSeconds,
            playbackRate: audio.playbackRate,
            disabled: !page.audio,
            onTogglePlay: () => {
              void audio.togglePlay();
            },
            onSeek: (seconds) => {
              void audio.seekTo(seconds);
            },
            onCyclePlaybackRate: cyclePlaybackRate,
          }}
          navigation={{
            currentLabel: `Page ${currentPageNumber}${totalPages !== undefined ? ` / ${totalPages}` : ''}`,
            canGoPrevious,
            canGoNext,
            onPrevious: () => goToPage(currentPageNumber - 1),
            onNext: () => goToPage(currentPageNumber + 1),
          }}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
  },
  backText: {
    fontSize: fontSizes.md,
    fontWeight: '600',
    color: colors.light.primary,
  },
  title: {
    fontSize: fontSizes.lg,
    fontWeight: '700',
    color: colors.light.text,
  },
  pageLabel: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
  },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xl,
    flexGrow: 1,
  },
  section: {
    gap: spacing.md,
  },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xl,
  },
  muted: {
    fontSize: fontSizes.sm,
    color: colors.light.textMuted,
  },
});
