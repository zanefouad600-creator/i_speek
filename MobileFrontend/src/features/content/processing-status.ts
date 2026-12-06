import type { ContentDetails, ContentStatus, ContentVersion } from './types';

/**
 * Processing-status polling rules (backend `ContentStatus` /
 * `ContentVersionStatus` enums). Polling is deliberately conservative and
 * stops permanently at terminal states; the backend exposes no progress
 * estimates, so none are invented here.
 */
export const PROCESSING_POLL_INTERVAL_MS = 5000;

export const TERMINAL_CONTENT_STATUSES = [
  'READY',
  'PARTIALLY_FAILED',
  'FAILED',
  'CANCELLED',
] as const;

export type TerminalContentStatus = (typeof TERMINAL_CONTENT_STATUSES)[number];

export function isTerminalStatus(
  status: string | null | undefined,
): status is TerminalContentStatus {
  return (
    status !== null &&
    status !== undefined &&
    (TERMINAL_CONTENT_STATUSES as readonly string[]).includes(status)
  );
}

/** Version object to display: latest (owner/admin) wins over published. */
export function resolveDisplayVersion(details: ContentDetails | undefined): ContentVersion | null {
  if (!details) {
    return null;
  }
  return details.latestVersion ?? details.publishedVersion ?? null;
}

/** Effective status to display/poll on: version status wins over content status. */
export function resolveDisplayStatus(
  details: ContentDetails | undefined,
  fallbackStatus?: ContentStatus | string,
): string | undefined {
  return resolveDisplayVersion(details)?.status ?? details?.status ?? fallbackStatus;
}

/**
 * TanStack Query `refetchInterval` resolver: keep polling every
 * {@link PROCESSING_POLL_INTERVAL_MS} while processing is active, stop at
 * terminal states. TanStack clears the timer on unmount automatically.
 */
export function getStatusPollInterval(details: ContentDetails | undefined): number | false {
  return isTerminalStatus(resolveDisplayStatus(details)) ? false : PROCESSING_POLL_INTERVAL_MS;
}
