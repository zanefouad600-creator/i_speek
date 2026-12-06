import { useInfiniteQuery } from '@tanstack/react-query';

import { CONTENT_PAGES_PAGE_SIZE, listContentPages } from '../api/reader.api';
import type { ContentPageListItem } from '../api/reader.types';

/**
 * Paginated page list metadata (`GET /contents/:id/pages`) — no text or
 * timestamps here by design. Accumulates pages for long contents.
 */
export function useContentPages(contentId: string, size: number = CONTENT_PAGES_PAGE_SIZE) {
  const query = useInfiniteQuery({
    queryKey: ['content-pages', contentId, size],
    queryFn: ({ pageParam }) => listContentPages(contentId, pageParam, size),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.size < lastPage.total ? lastPage.page + 1 : undefined,
    enabled: contentId.length > 0,
  });

  const items: ContentPageListItem[] = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;

  return { ...query, items, total };
}
