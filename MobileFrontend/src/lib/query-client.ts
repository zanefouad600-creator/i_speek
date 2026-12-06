import { QueryClient } from '@tanstack/react-query';

import { ApiError } from '@/api/client';

/**
 * TanStack Query client factory.
 *
 * Defaults are deliberately conservative for a mobile app backed by a local
 * development server:
 * - queries retry twice, except for client errors (4xx) which will not heal
 *   by retrying unchanged;
 * - mutations never retry automatically (they are not assumed idempotent);
 * - data is considered fresh for 60 seconds;
 * - no refetch on window focus (there is no window focus concept equivalent
 *   wired yet; AppState-based refetching belongs to a later feature phase).
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        retry: (failureCount, error) => {
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
            return false;
          }
          return failureCount < 2;
        },
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}
