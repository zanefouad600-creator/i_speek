import { act, fireEvent, render, userEvent, waitFor } from '@testing-library/react-native';
import { Pressable, Text, View } from 'react-native';

import type { ReadingPage } from '@/features/reader/api/reader.types';
import { useReadingAudioPlayer } from '@/features/reader/hooks/use-reading-audio-player';

const mockUnsubscribe = jest.fn(() => {
  mockListeners.clear();
});
const mockListeners = new Set<(status: Record<string, unknown>) => void>();

const mockStatus: Record<string, unknown> = {
  isLoaded: false,
  isPlaying: false,
  isBuffering: false,
  currentTimeSeconds: 0,
  durationSeconds: 0,
  playbackRate: 1,
  errorMessage: null,
};

const mockService = {
  load: jest.fn(async (..._args: unknown[]) => undefined),
  play: jest.fn(),
  pause: jest.fn(),
  seekTo: jest.fn(async () => undefined),
  setPlaybackRate: jest.fn(),
  subscribe: jest.fn((listener: (status: Record<string, unknown>) => void) => {
    mockListeners.add(listener);
    return mockUnsubscribe;
  }),
  getStatus: jest.fn(() => ({ ...mockStatus })),
  release: jest.fn(),
};

const mockConfigure = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('@/features/audio/audio-service', () => ({
  configureAudioSessionForPlayback: (...args: unknown[]) => mockConfigure(...args),
  createExpoAudioService: jest.fn(() => mockService),
}));

// AppState is provided by the react-native Jest environment, so no
// react-native mock is needed (requireActual there breaks TurboModule setup).

function emitStatus(partial: Record<string, unknown>) {
  Object.assign(mockStatus, partial);
  mockListeners.forEach((listener) => listener({ ...mockStatus }));
}

function makePage(pageNumber: number, url: string | null): ReadingPage {
  return {
    pageNumber,
    text: 'Hello world.',
    status: 'COMPLETED',
    charCount: 12,
    wordCount: 2,
    audio: url
      ? {
          url,
          mimeType: 'audio/wav',
          format: 'wav',
          durationSeconds: 6,
          sizeBytes: 1000,
          sampleRate: 24000,
        }
      : null,
    alignment: null,
  };
}

const refetchPage = jest.fn(async (): Promise<ReadingPage | undefined> => undefined);

interface ProbeProps {
  page: ReadingPage | undefined;
  dataUpdatedAt: number;
}

function Probe({ page, dataUpdatedAt }: ProbeProps) {
  const audio = useReadingAudioPlayer({ page, pageDataUpdatedAt: dataUpdatedAt, refetchPage });
  return (
    <View>
      <Text testID="is-playing">{String(audio.isPlaying)}</Text>
      <Text testID="position">{audio.currentTimeSeconds}</Text>
      <Text testID="duration">{audio.durationSeconds}</Text>
      <Text testID="rate">{audio.playbackRate}</Text>
      <Text testID="error">{audio.errorMessage ?? 'none'}</Text>
      <Pressable
        testID="toggle"
        onPress={() => {
          void audio.togglePlay();
        }}
      >
        <Text>toggle</Text>
      </Pressable>
      <Pressable
        testID="seek"
        onPress={() => {
          void audio.seekTo(999);
        }}
      >
        <Text>seek</Text>
      </Pressable>
      <Pressable testID="set-rate" onPress={() => audio.setPlaybackRate(1.5)}>
        <Text>rate</Text>
      </Pressable>
    </View>
  );
}

async function renderPlayer(initialPage: ReadingPage | undefined, updatedAt = Date.now()) {
  const utils = await render(<Probe page={initialPage} dataUpdatedAt={updatedAt} />);
  const rerenderPage = (page: ReadingPage | undefined, at = Date.now()) =>
    utils.rerender(<Probe page={page} dataUpdatedAt={at} />);
  // Augment (don't spread) so RNTL's query methods stay bound to the result.
  return Object.assign(utils, { rerenderPage });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  Object.assign(mockStatus, {
    isLoaded: false,
    isPlaying: false,
    isBuffering: false,
    currentTimeSeconds: 0,
    durationSeconds: 0,
    playbackRate: 1,
    errorMessage: null,
  });
  mockService.load.mockResolvedValue(undefined);
  refetchPage.mockResolvedValue(undefined);
});

describe('useReadingAudioPlayer', () => {
  it('loads the page audio paused with a fast update interval and tracks status', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));

    await waitFor(() =>
      expect(mockService.load).toHaveBeenCalledWith('https://storage.test/p1.wav', {
        updateIntervalMs: 33,
      }),
    );
    expect(mockService.play).not.toHaveBeenCalled();

    await act(async () => {
      emitStatus({ isLoaded: true, isPlaying: true, currentTimeSeconds: 1.2, durationSeconds: 6 });
    });

    expect(getByTestId('is-playing').props.children).toBe('true');
    expect(getByTestId('position').props.children).toBe(1.2);
    expect(getByTestId('duration').props.children).toBe(6);
  });

  it('togglePlay plays when paused and pauses when playing', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    fireEvent.press(getByTestId('toggle'));
    await waitFor(() => expect(mockService.play).toHaveBeenCalledTimes(1));

    await act(async () => {
      emitStatus({ isPlaying: true });
    });
    fireEvent.press(getByTestId('toggle'));
    expect(mockService.pause).toHaveBeenCalled();
  });

  it('stops the old page and loads the new page audio on page change', async () => {
    const { rerenderPage } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalledTimes(1));

    await act(async () => {
      emitStatus({ isPlaying: true, currentTimeSeconds: 3 });
    });
    mockService.pause.mockClear();

    rerenderPage(makePage(2, 'https://storage.test/p2.wav'));
    await waitFor(() =>
      expect(mockService.load).toHaveBeenCalledWith('https://storage.test/p2.wav', {
        updateIntervalMs: 33,
      }),
    );
    expect(mockService.pause).toHaveBeenCalled();
    const loadedUrls = mockService.load.mock.calls.map((call) => call[0]);
    expect(loadedUrls).toEqual(['https://storage.test/p1.wav', 'https://storage.test/p2.wav']);
  });

  it('refetches the page for a fresh signed URL before playing stale data', async () => {
    const staleUpdatedAt = Date.now() - 11 * 60_000;
    refetchPage.mockResolvedValue(makePage(1, 'https://storage.test/fresh.wav'));
    const { getByTestId } = await renderPlayer(
      makePage(1, 'https://storage.test/stale.wav'),
      staleUpdatedAt,
    );
    await waitFor(() => expect(mockService.load).toHaveBeenCalledTimes(1));

    fireEvent.press(getByTestId('toggle'));

    await waitFor(() => expect(mockService.play).toHaveBeenCalledTimes(1));
    expect(refetchPage).toHaveBeenCalledTimes(1);
    expect(mockService.load).toHaveBeenCalledWith('https://storage.test/fresh.wav', {
      updateIntervalMs: 33,
    });
  });

  it('clamps seeks to the known duration', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    fireEvent.press(getByTestId('seek'));
    await waitFor(() => expect(mockService.seekTo).toHaveBeenLastCalledWith(6));
  });

  it('applies the selected playback rate to the player', async () => {
    const user = userEvent.setup();
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    await user.press(getByTestId('set-rate'));

    expect(getByTestId('rate').props.children).toBe(1.5);
    expect(mockService.setPlaybackRate).toHaveBeenCalledWith(1.5);
  });

  it('surfaces a friendly message when loading fails', async () => {
    mockService.load.mockRejectedValueOnce(new Error('network unreachable'));
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));

    await waitFor(() =>
      expect(getByTestId('error').props.children).toContain('could not be loaded'),
    );
  });

  it('surfaces native playback errors as a friendly message', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    await act(async () => {
      emitStatus({ errorMessage: 'native boom detail' });
    });

    expect(getByTestId('error').props.children).toContain('could not be loaded');
    expect(getByTestId('error').props.children).not.toContain('native boom');
  });

  it('interpolates position between native ticks while playing, anchored to the last native sample', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    await act(async () => {
      emitStatus({ isLoaded: true, isPlaying: true, currentTimeSeconds: 1, durationSeconds: 30 });
    });

    // No further native ticks: interpolation alone must advance the
    // reported position (16ms timer, anchored at the native sample).
    await waitFor(
      () => {
        const pos = Number(getByTestId('position').props.children);
        expect(pos).toBeGreaterThan(1.05);
      },
      { timeout: 2000 },
    );
  });

  it('freezes the reported position while paused (no interpolation drift)', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    await act(async () => {
      emitStatus({ isLoaded: true, isPlaying: true, currentTimeSeconds: 1, durationSeconds: 30 });
    });
    await waitFor(() => {
      expect(Number(getByTestId('position').props.children)).toBeGreaterThan(1.05);
    });

    await act(async () => {
      emitStatus({ isPlaying: false, currentTimeSeconds: 1.2 });
    });
    expect(getByTestId('position').props.children).toBe(1.2);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(getByTestId('position').props.children).toBe(1.2);
  });

  it('does not extrapolate across a seek while playing', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    await act(async () => {
      emitStatus({ isLoaded: true, isPlaying: true, currentTimeSeconds: 1, durationSeconds: 30 });
    });

    fireEvent.press(getByTestId('seek'));
    await waitFor(() => expect(mockService.seekTo).toHaveBeenLastCalledWith(30));
    await waitFor(() => expect(getByTestId('position').props.children).toBe(30));

    // Anchor dropped: without a post-seek native tick the position must
    // not drift away from the seek target.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(getByTestId('position').props.children).toBe(30);

    await act(async () => {
      emitStatus({ currentTimeSeconds: 29.9 });
    });
    expect(getByTestId('position').props.children).toBe(29.9);
  });

  it('rebases interpolation on playback-rate change without a position jump', async () => {
    const { getByTestId } = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    await act(async () => {
      emitStatus({ isLoaded: true, isPlaying: true, currentTimeSeconds: 1, durationSeconds: 30 });
    });
    await waitFor(() => {
      expect(Number(getByTestId('position').props.children)).toBeGreaterThan(1.02);
    });

    fireEvent.press(getByTestId('set-rate'));
    await waitFor(() => expect(getByTestId('rate').props.children).toBe(1.5));
    const atChange = Number(getByTestId('position').props.children);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    // ~180ms of audio at 1.5x; allow slack, but it must clearly outrun 1x.
    expect(Number(getByTestId('position').props.children)).toBeGreaterThan(atChange + 0.12);
  });

  it('unsubscribes and releases the player on unmount', async () => {
    const utils = await renderPlayer(makePage(1, 'https://storage.test/p1.wav'));
    await waitFor(() => expect(mockService.load).toHaveBeenCalled());

    await utils.unmount();

    expect(mockUnsubscribe).toHaveBeenCalled();
    expect(mockService.release).toHaveBeenCalledTimes(1);
  });
});
