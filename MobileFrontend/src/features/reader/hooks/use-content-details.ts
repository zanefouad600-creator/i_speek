import { useQuery } from '@tanstack/react-query';

import { getContentStatus } from '@/features/content/contents-api';

/**
 * Content details + processing state (`GET /contents/:id`).
 * Reuses the single typed details method from the content feature —
 * `latestVersion` is present only for owner/admin readers.
 */
export function useContentDetails(contentId: string) {
  return useQuery({
    queryKey: ['content-details', contentId],
    queryFn: () => getContentStatus(contentId),
    enabled: contentId.length > 0,
  });
}
