import { useQuery } from '@tanstack/react-query';

import { getReadingPage } from '../api/reader.api';

/**
 * One reading page (`GET /contents/:id/pages/:pageNumber`): text, signed
 * audio URL, and word alignment.
 *
 * Signed URLs live ~15 minutes (backend default TTL). `staleTime` (5 min)
 * keeps us comfortably inside that window, and the audio hook refetches
 * the page for a fresh URL before playing data older than ~10 minutes.
 * Cached pages make Previous/Next navigation instant without duplicate
 * downloads; no placeholder data is kept across pages, so one page's
 * timestamps can never be shown against another page's audio.
 */
export const READING_PAGE_STALE_TIME_MS = 5 * 60_000;

export function useReadingPage(contentId: string, pageNumber: number) {
  return useQuery({
    queryKey: ['reading-page', contentId, pageNumber],
    queryFn: () => getReadingPage(contentId, pageNumber),
    enabled: contentId.length > 0 && pageNumber >= 1,
    staleTime: READING_PAGE_STALE_TIME_MS,
  });
}
