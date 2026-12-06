import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';

import {
  configureAudioSessionForPlayback,
  createExpoAudioService,
} from '@/features/audio/audio-service';

const mockNativeSubscription = { remove: jest.fn() };
const mockPlayer = {
  isLoaded: true,
  playing: false,
  isBuffering: false,
  currentTime: 12,
  duration: 60,
  playbackRate: 1,
  error: null,
  play: jest.fn(),
  pause: jest.fn(),
  seekTo: jest.fn(async () => undefined),
  replace: jest.fn(),
  remove: jest.fn(),
  addListener: jest.fn(() => mockNativeSubscription),
} as unknown as AudioPlayer;

jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(() => mockPlayer),
  setAudioModeAsync: jest.fn(async () => undefined),
}));

describe('createExpoAudioService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reports an unloaded status before load()', () => {
    const service = createExpoAudioService();
    expect(service.getStatus()).toEqual({
      isLoaded: false,
      isPlaying: false,
      isBuffering: false,
      currentTimeSeconds: 0,
      durationSeconds: 0,
      playbackRate: 1,
      errorMessage: null,
    });
  });

  it('throws when playback is requested before load()', () => {
    const service = createExpoAudioService();
    expect(() => service.play()).toThrow(/no source loaded/);
  });

  it('delegates load/play/pause/seek/release to the native player', async () => {
    const service = createExpoAudioService();

    await service.load('https://example.test/lesson.mp3');
    expect(createAudioPlayer).toHaveBeenCalledWith('https://example.test/lesson.mp3');

    service.play();
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);

    service.pause();
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);

    await service.seekTo(30);
    expect(mockPlayer.seekTo).toHaveBeenCalledWith(30);

    expect(service.getStatus()).toEqual({
      isLoaded: true,
      isPlaying: false,
      isBuffering: false,
      currentTimeSeconds: 12,
      durationSeconds: 60,
      playbackRate: 1,
      errorMessage: null,
    });

    service.release();
    expect(mockPlayer.remove).toHaveBeenCalledTimes(1);
    expect(service.getStatus().isLoaded).toBe(false);
  });

  it('passes updateInterval to the native player when requested', async () => {
    const service = createExpoAudioService();
    await service.load('https://example.test/lesson.mp3', { updateIntervalMs: 100 });
    expect(createAudioPlayer).toHaveBeenCalledWith('https://example.test/lesson.mp3', {
      updateInterval: 100,
    });
  });

  it('recreates the player when a later load changes updateIntervalMs', async () => {
    const service = createExpoAudioService();
    await service.load('https://example.test/one.mp3');
    await service.load('https://example.test/two.mp3', { updateIntervalMs: 33 });

    expect(createAudioPlayer).toHaveBeenCalledTimes(2);
    expect(createAudioPlayer).toHaveBeenLastCalledWith('https://example.test/two.mp3', {
      updateInterval: 33,
    });
    expect(mockPlayer.remove).toHaveBeenCalledTimes(1);
    expect(mockPlayer.replace).not.toHaveBeenCalled();

    await service.load('https://example.test/three.mp3', { updateIntervalMs: 33 });
    expect(createAudioPlayer).toHaveBeenCalledTimes(2);
    expect(mockPlayer.replace).toHaveBeenCalledWith('https://example.test/three.mp3');
  });

  it('forwards native status updates to subscribers and stops after unsubscribe/release', async () => {
    const service = createExpoAudioService();
    await service.load('https://example.test/lesson.mp3');

    const listener = jest.fn();
    const unsubscribe = service.subscribe(listener);

    const addListenerMock = mockPlayer.addListener as unknown as jest.Mock;
    const nativeHandler = addListenerMock.mock.calls[0]?.[1] as (status: object) => void;
    nativeHandler({
      isLoaded: true,
      playing: true,
      isBuffering: false,
      currentTime: 1.2,
      duration: 6,
      playbackRate: 1.25,
      error: null,
    });

    expect(listener).toHaveBeenCalledWith({
      isLoaded: true,
      isPlaying: true,
      isBuffering: false,
      currentTimeSeconds: 1.2,
      durationSeconds: 6,
      playbackRate: 1.25,
      errorMessage: null,
    });

    unsubscribe();
    nativeHandler({
      isLoaded: true,
      playing: false,
      isBuffering: false,
      currentTime: 2,
      duration: 6,
      playbackRate: 1,
      error: null,
    });
    expect(listener).toHaveBeenCalledTimes(1);

    service.release();
    expect(mockNativeSubscription.remove).toHaveBeenCalled();
  });

  it('clamps playback rate to 0.5x-2x', async () => {
    const service = createExpoAudioService();
    await service.load('https://example.test/lesson.mp3');

    service.setPlaybackRate(5);
    expect(mockPlayer.playbackRate).toBe(2);
    service.setPlaybackRate(0.1);
    expect(mockPlayer.playbackRate).toBe(0.5);
    service.setPlaybackRate(1.25);
    expect(mockPlayer.playbackRate).toBe(1.25);
  });

  it('replaces the source on subsequent load() calls', async () => {
    const service = createExpoAudioService();
    await service.load('https://example.test/one.mp3');
    await service.load('https://example.test/two.mp3');

    expect(createAudioPlayer).toHaveBeenCalledTimes(1);
    expect(mockPlayer.replace).toHaveBeenCalledWith('https://example.test/two.mp3');
  });
});

describe('configureAudioSessionForPlayback', () => {
  it('configures foreground-only playback for now', async () => {
    await configureAudioSessionForPlayback();
    expect(setAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        playsInSilentMode: true,
        shouldPlayInBackground: false,
      }),
    );
  });
});
