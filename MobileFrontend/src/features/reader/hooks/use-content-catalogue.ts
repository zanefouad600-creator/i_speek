import { useInfiniteQuery } from '@tanstack/react-query';

import { CATALOGUE_PAGE_SIZE, listContents } from '../api/reader.api';
import type { CatalogueItem } from '../api/reader.types';

/**
 * Paginated reader catalogue (`GET /contents`). Pages accumulate via
 * `fetchNextPage` (FlatList `onEndReached`); `refetch` refreshes every
 * loaded page for pull-to-refresh.
 */
export function useContentCatalogue(size: number = CATALOGUE_PAGE_SIZE) {
  const query = useInfiniteQuery({
    queryKey: ['contents-catalogue', size],
    queryFn: ({ pageParam }) => listContents(pageParam, size),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page * lastPage.size < lastPage.total ? lastPage.page + 1 : undefined,
  });

  const items: CatalogueItem[] = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;

  return { ...query, items, total };
}
