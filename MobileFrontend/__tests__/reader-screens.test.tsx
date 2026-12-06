import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import { ContentCatalogueScreen } from '@/features/reader/screens/content-catalogue-screen';
import { ContentDetailsScreen } from '@/features/reader/screens/content-details-screen';
import { ReaderScreen } from '@/features/reader/screens/reader-screen';

const mockUseCatalogue = jest.fn();
const mockUseDetails = jest.fn();
const mockUsePages = jest.fn();
const mockUseReadingPage = jest.fn();
const mockUseAudioPlayer = jest.fn();
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
let mockRouteParams: Record<string, string> = {
  id: 'c1',
  pageNumber: '1',
  title: 'Greeting Lesson',
};

jest.mock('@/features/reader/hooks/use-content-catalogue', () => ({
  useContentCatalogue: (...args: unknown[]) => mockUseCatalogue(...args),
}));
jest.mock('@/features/reader/hooks/use-content-details', () => ({
  useContentDetails: (...args: unknown[]) => mockUseDetails(...args),
}));
jest.mock('@/features/reader/hooks/use-content-pages', () => ({
  useContentPages: (...args: unknown[]) => mockUsePages(...args),
}));
jest.mock('@/features/reader/hooks/use-reading-page', () => ({
  useReadingPage: (...args: unknown[]) => mockUseReadingPage(...args),
}));
jest.mock('@/features/reader/hooks/use-reading-audio-player', () => ({
  useReadingAudioPlayer: (...args: unknown[]) => mockUseAudioPlayer(...args),
}));
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockRouteParams,
}));

jest.setTimeout(30_000);

const initialMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

function renderWithProviders(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <SafeAreaProvider initialMetrics={initialMetrics}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </SafeAreaProvider>,
  );
}

const mockRefetch = jest.fn(async () => undefined);

function catalogueResult(overrides: Record<string, unknown> = {}) {
  return {
    items: [
      {
        id: 'c1',
        title: 'Greeting Lesson',
        status: 'READY',
        createdAt: '2026-12-05T12:00:00.000Z',
        publishedVersion: { id: 'v1', versionNumber: 1, status: 'READY', pageCount: 12 },
      },
    ],
    total: 1,
    isPending: false,
    isError: false,
    error: null,
    isRefetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: jest.fn(async () => undefined),
    refetch: mockRefetch,
    ...overrides,
  };
}

function detailsResult(latestVersion?: object) {
  return {
    data: {
      id: 'c1',
      title: 'Greeting Lesson',
      status: 'READY',
      createdById: 'u1',
      createdAt: '2026-12-05T12:00:00.000Z',
      updatedAt: '2026-12-05T12:00:00.000Z',
      publishedVersion: {
        id: 'v1',
        versionNumber: 1,
        status: 'READY',
        pageCount: 2,
        completedPageCount: 2,
        failedPageCount: 0,
        publishedAt: '2026-12-05T12:01:00.000Z',
        errorSummary: null,
        createdAt: '2026-12-05T12:00:00.000Z',
        updatedAt: '2026-12-05T12:00:00.000Z',
      },
      ...(latestVersion ? { latestVersion } : {}),
    },
    isPending: false,
    isError: false,
    error: null,
    isRefetching: false,
    refetch: jest.fn(async () => undefined),
  };
}

function pagesResult() {
  return {
    items: [
      {
        pageNumber: 1,
        status: 'COMPLETED',
        charCount: 92,
        wordCount: 16,
        hasAudio: true,
        hasAlignment: true,
      },
      {
        pageNumber: 2,
        status: 'COMPLETED',
        charCount: 80,
        wordCount: 14,
        hasAudio: false,
        hasAlignment: false,
      },
    ],
    total: 2,
    isPending: false,
    isError: false,
    error: null,
    isRefetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: jest.fn(async () => undefined),
    refetch: jest.fn(async () => undefined),
  };
}

const mockSeekTo = jest.fn(async () => undefined);
const mockPlay = jest.fn(async () => undefined);
const mockPause = jest.fn();
const mockTogglePlay = jest.fn(async () => undefined);
const mockSetRate = jest.fn();

function audioResult(overrides: Record<string, unknown> = {}) {
  return {
    isPlaying: false,
    isLoaded: true,
    isBuffering: false,
    currentTimeSeconds: 0,
    durationSeconds: 6,
    playbackRate: 1,
    errorMessage: null,
    hasAudio: true,
    togglePlay: mockTogglePlay,
    play: mockPlay,
    pause: mockPause,
    seekTo: mockSeekTo,
    setPlaybackRate: mockSetRate,
    ...overrides,
  };
}

function readingPage(pageNumber: number, overrides: Record<string, unknown> = {}) {
  return {
    pageQuery: {
      data: {
        pageNumber,
        text: 'Learning English now.',
        status: 'COMPLETED',
        charCount: 22,
        wordCount: 3,
        audio: {
          url: 'https://storage.test/p1.wav',
          mimeType: 'audio/wav',
          format: 'wav',
          durationSeconds: 6,
          sizeBytes: 1000,
          sampleRate: 24000,
        },
        alignment: {
          formatVersion: 1,
          words: [
            { word: 'Learning', start: 0.3, end: 0.85 },
            { word: 'English', start: 0.86, end: 1.4 },
            { word: 'now', start: 1.5, end: 2 },
          ],
          wordCount: 3,
        },
        ...overrides,
      },
      isPending: false,
      isError: false,
      error: null,
      isFetching: false,
      dataUpdatedAt: Date.now(),
      refetch: jest.fn(async () => ({})),
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRouteParams = { id: 'c1', pageNumber: '1', title: 'Greeting Lesson' };
  mockUseCatalogue.mockReturnValue(catalogueResult());
  mockUseDetails.mockReturnValue(detailsResult());
  mockUsePages.mockReturnValue(pagesResult());
  mockUseReadingPage.mockImplementation(
    (_id: string, pageNumber: number) => readingPage(pageNumber).pageQuery,
  );
  mockUseAudioPlayer.mockReturnValue(audioResult());
});

describe('<ContentCatalogueScreen />', () => {
  it('renders catalogue cards with title and page count', async () => {
    const { findByText, getByText } = await renderWithProviders(<ContentCatalogueScreen />);

    expect(await findByText('Greeting Lesson')).toBeTruthy();
    expect(getByText('12 pages')).toBeTruthy();
    expect(getByText('READY')).toBeTruthy();
  });

  it('navigates to details with id + title params on card press', async () => {
    const user = userEvent.setup();
    const { findByText } = await renderWithProviders(<ContentCatalogueScreen />);

    await user.press(await findByText('Greeting Lesson'));

    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/contents/[id]',
      params: { id: 'c1', title: 'Greeting Lesson' },
    });
  });

  it('shows an empty state when there are no contents', async () => {
    mockUseCatalogue.mockReturnValue(catalogueResult({ items: [], total: 0 }));
    const { findByText } = await renderWithProviders(<ContentCatalogueScreen />);

    expect(await findByText('No content available yet')).toBeTruthy();
  });

  it('shows a network error with retry', async () => {
    const user = userEvent.setup();
    mockUseCatalogue.mockReturnValue(
      catalogueResult({
        items: [],
        total: 0,
        isError: true,
        error: new ApiError({
          message: 'Network request failed. Check that the backend is reachable from this device.',
          status: 0,
        }),
      }),
    );
    const { findByText, getByText } = await renderWithProviders(<ContentCatalogueScreen />);

    expect(await findByText(/backend is reachable/)).toBeTruthy();
    await user.press(getByText('Retry'));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });
});

describe('<ContentDetailsScreen />', () => {
  it('lists pages with audio/alignment badges and navigates to the reader', async () => {
    const user = userEvent.setup();
    const { findByText, getByTestId, getByText } = await renderWithProviders(
      <ContentDetailsScreen />,
    );

    expect(await findByText('Page 1')).toBeTruthy();
    expect(getByText('Page 2')).toBeTruthy();
    expect(getByText('Audio ✓')).toBeTruthy();
    expect(getByText('No audio')).toBeTruthy();

    await user.press(getByTestId('details-page-2'));
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/contents/[id]/pages/[pageNumber]',
      params: { id: 'c1', pageNumber: '2', title: 'Greeting Lesson' },
    });
  });

  it('shows processing counts only when latestVersion is present (privileged)', async () => {
    mockUseDetails.mockReturnValue(
      detailsResult({
        id: 'v2',
        versionNumber: 2,
        status: 'PROCESSING',
        pageCount: 12,
        completedPageCount: 5,
        failedPageCount: 1,
        publishedAt: null,
        errorSummary: null,
        createdAt: '2026-12-05T12:00:00.000Z',
        updatedAt: '2026-12-05T12:00:00.000Z',
      }),
    );
    const { findByText } = await renderWithProviders(<ContentDetailsScreen />);

    expect(await findByText('5/12')).toBeTruthy();
  });

  it('hides processing counts for regular readers (no latestVersion)', async () => {
    const { findByText, queryByText } = await renderWithProviders(<ContentDetailsScreen />);

    expect(await findByText('Page 1')).toBeTruthy();
    expect(queryByText('Pages processed')).toBeNull();
  });
});

describe('<ReaderScreen />', () => {
  it('highlights the played, active and upcoming words from backend timestamps', async () => {
    mockUseAudioPlayer.mockReturnValue(audioResult({ currentTimeSeconds: 1.2 }));
    const { findByText, getByText } = await renderWithProviders(<ReaderScreen />);

    const english = await findByText('English');
    // Active word gets the primary fill; the already-played word is muted.
    expect(JSON.stringify(english.props.style)).toContain('175cd3');
    expect(JSON.stringify(getByText('Learning').props.style)).toContain('475467');
    expect(JSON.stringify(getByText('now.').props.style)).not.toContain('175cd3');
  });

  it('seeks and plays when a timed word is tapped', async () => {
    const { findByText } = await renderWithProviders(<ReaderScreen />);

    fireEvent.press(await findByText('English'));

    await waitFor(() => expect(mockSeekTo).toHaveBeenCalledWith(0.86));
    expect(mockPlay).toHaveBeenCalledTimes(1);
  });

  it('navigates to the next page and requests its data', async () => {
    const user = userEvent.setup();
    const { findByText, getByTestId } = await renderWithProviders(<ReaderScreen />);
    await findByText('English');

    await user.press(getByTestId('reader-next-page'));

    await waitFor(() =>
      expect(mockUseReadingPage.mock.calls.some((call) => call[1] === 2)).toBe(true),
    );
  });

  it('keeps the text readable without audio and disables playback controls', async () => {
    mockUseReadingPage.mockImplementation(
      (_id: string, pageNumber: number) =>
        readingPage(pageNumber, { audio: null, alignment: null }).pageQuery,
    );
    mockUseAudioPlayer.mockReturnValue(audioResult({ hasAudio: false, isLoaded: false }));
    const { findByText, getByTestId, getByText } = await renderWithProviders(<ReaderScreen />);

    expect(await findByText(/Audio is not available/)).toBeTruthy();
    expect(getByText('Learning English now.')).toBeTruthy();
    expect(getByTestId('audio-play-pause').props.accessibilityState?.disabled).toBe(true);
  });

  it('shows a loading state while the page fetches', async () => {
    mockUseReadingPage.mockReturnValue({
      data: undefined,
      isPending: true,
      isError: false,
      error: null,
      isFetching: true,
      dataUpdatedAt: 0,
      refetch: jest.fn(async () => ({})),
    });
    const { findByText } = await renderWithProviders(<ReaderScreen />);

    expect(await findByText('Loading page…')).toBeTruthy();
  });
});
