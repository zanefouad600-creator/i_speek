import {
  PROCESSING_POLL_INTERVAL_MS,
  getStatusPollInterval,
  isTerminalStatus,
  resolveDisplayStatus,
  resolveDisplayVersion,
} from '@/features/content/processing-status';
import type { ContentDetails } from '@/features/content/types';

function detailsWith(latestStatus: string, publishedStatus?: string): ContentDetails {
  return {
    id: 'c1',
    title: 'Lesson',
    status: 'PROCESSING',
    createdById: 'u1',
    createdAt: '2026-12-05T12:00:00.000Z',
    updatedAt: '2026-12-05T12:00:00.000Z',
    publishedVersion: publishedStatus
      ? ({
          id: 'v0',
          versionNumber: 1,
          status: publishedStatus,
          pageCount: 1,
          completedPageCount: 1,
          failedPageCount: 0,
          publishedAt: '2026-12-05T12:00:00.000Z',
          errorSummary: null,
          createdAt: '2026-12-05T12:00:00.000Z',
          updatedAt: '2026-12-05T12:00:00.000Z',
        } as ContentDetails['publishedVersion'])
      : null,
    latestVersion: {
      id: 'v1',
      versionNumber: 2,
      status: latestStatus,
      pageCount: 10,
      completedPageCount: 4,
      failedPageCount: 1,
      publishedAt: null,
      errorSummary: null,
      createdAt: '2026-12-05T12:00:00.000Z',
      updatedAt: '2026-12-05T12:00:00.000Z',
    } as ContentDetails['latestVersion'],
  };
}

describe('isTerminalStatus', () => {
  it.each(['READY', 'PARTIALLY_FAILED', 'FAILED', 'CANCELLED'])('treats %s as terminal', (s) => {
    expect(isTerminalStatus(s)).toBe(true);
  });

  it.each(['PENDING', 'PROCESSING', 'EXTRACTING', 'PREPARING', undefined, null])(
    'treats %s as non-terminal',
    (s) => {
      expect(isTerminalStatus(s)).toBe(false);
    },
  );
});

describe('getStatusPollInterval', () => {
  it('polls while processing is active', () => {
    expect(getStatusPollInterval(detailsWith('PENDING'))).toBe(PROCESSING_POLL_INTERVAL_MS);
    expect(getStatusPollInterval(detailsWith('EXTRACTING'))).toBe(PROCESSING_POLL_INTERVAL_MS);
    expect(getStatusPollInterval(detailsWith('PROCESSING'))).toBe(PROCESSING_POLL_INTERVAL_MS);
    expect(getStatusPollInterval(undefined)).toBe(PROCESSING_POLL_INTERVAL_MS);
  });

  it('stops polling at terminal states', () => {
    expect(getStatusPollInterval(detailsWith('READY'))).toBe(false);
    expect(getStatusPollInterval(detailsWith('PARTIALLY_FAILED'))).toBe(false);
    expect(getStatusPollInterval(detailsWith('FAILED'))).toBe(false);
    expect(getStatusPollInterval(detailsWith('CANCELLED'))).toBe(false);
  });

  it('latestVersion status wins over the content-level status', () => {
    // Content says PROCESSING forever; version says READY -> must stop.
    expect(getStatusPollInterval(detailsWith('READY'))).toBe(false);
  });
});

describe('resolveDisplayVersion / resolveDisplayStatus', () => {
  it('prefers latestVersion over publishedVersion', () => {
    const details = detailsWith('PROCESSING', 'READY');
    expect(resolveDisplayVersion(details)?.versionNumber).toBe(2);
    expect(resolveDisplayStatus(details)).toBe('PROCESSING');
  });

  it('falls back to publishedVersion, then content status, then caller fallback', () => {
    const details = detailsWith('READY', 'READY');
    const withoutLatest: ContentDetails = {
      ...details,
      latestVersion: undefined,
      status: 'READY',
    };
    expect(resolveDisplayVersion(withoutLatest)?.versionNumber).toBe(1);
    expect(resolveDisplayStatus(withoutLatest)).toBe('READY');
    expect(resolveDisplayStatus(undefined, 'PENDING')).toBe('PENDING');
    expect(resolveDisplayVersion(undefined)).toBeNull();
  });
});
