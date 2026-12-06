import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioStatus,
} from 'expo-audio';

/**
 * Audio service boundary for LearnEN lesson playback.
 *
 * Playback logic lives here, behind this interface, so UI components never
 * talk to `expo-audio` directly. The reader feature builds karaoke word
 * highlighting on {@link AudioService.subscribe} status updates.
 *
 * Expo Go support (SDK 58): `expo-audio` is bundled in Expo Go, so foreground
 * playback works during initial development. Sustained background playback
 * is configured via the `expo-audio` config plugin in app.json
 * (`enableBackgroundPlayback: true`) but only takes effect in a
 * standalone/development build — see README "Development Build transition".
 */

export interface AudioPlaybackStatus {
  isLoaded: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
  /** Current position in seconds. */
  currentTimeSeconds: number;
  /** Total duration in seconds (0 until known). */
  durationSeconds: number;
  playbackRate: number;
  /** Native playback error message, or null when healthy. */
  errorMessage: string | null;
}

export interface AudioLoadOptions {
  /**
   * How often (ms) the native player emits status updates. The reader
   * passes 33ms so sub-100ms words are sampled. Native cadence is set at
   * player creation; requesting a different interval on a later load
   * recreates the player with the new cadence.
   */
  updateIntervalMs?: number;
}

export interface AudioService {
  /** Loads (or replaces) the source without starting playback. */
  load: (source: string, options?: AudioLoadOptions) => Promise<void>;
  play: () => void;
  pause: () => void;
  /** Seeks to an absolute position in seconds. */
  seekTo: (seconds: number) => Promise<void>;
  /** Sets playback rate (clamped to a sane 0.5x–2x range). */
  setPlaybackRate: (rate: number) => void;
  /**
   * Subscribes to playback status updates (position, playing, buffering,
   * errors). Returns an unsubscribe function. Listeners are cleared on
   * {@link release}.
   */
  subscribe: (listener: (status: AudioPlaybackStatus) => void) => () => void;
  getStatus: () => AudioPlaybackStatus;
  /** Releases the native player; the service is unusable afterwards. */
  release: () => void;
}

const unloadedStatus: AudioPlaybackStatus = {
  isLoaded: false,
  isPlaying: false,
  isBuffering: false,
  currentTimeSeconds: 0,
  durationSeconds: 0,
  playbackRate: 1,
  errorMessage: null,
};

function mapAudioStatus(status: AudioStatus): AudioPlaybackStatus {
  return {
    isLoaded: status.isLoaded,
    isPlaying: status.playing,
    isBuffering: status.isBuffering,
    currentTimeSeconds: status.currentTime,
    durationSeconds: status.duration,
    playbackRate: status.playbackRate,
    errorMessage: status.error,
  };
}

function mapPlayerStatus(player: AudioPlayer): AudioPlaybackStatus {
  // The native `error` field is only carried by status-update events, not
  // exposed as a player property — snapshots report null and subscribers
  // receive the authoritative error via events.
  return {
    isLoaded: player.isLoaded,
    isPlaying: player.playing,
    isBuffering: player.isBuffering,
    currentTimeSeconds: player.currentTime,
    durationSeconds: player.duration,
    playbackRate: player.playbackRate,
    errorMessage: null,
  };
}

/**
 * Configures the shared audio session for foreground lesson playback.
 * Background playback (`shouldPlayInBackground: true`) is deliberately NOT
 * enabled yet; it requires the development-build phase (see README).
 */
export async function configureAudioSessionForPlayback(): Promise<void> {
  await setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: false,
    interruptionMode: 'doNotMix',
  });
}

export function createExpoAudioService(): AudioService {
  let player: AudioPlayer | null = null;
  let playerUpdateIntervalMs: number | undefined;
  let nativeSubscription: { remove: () => void } | null = null;
  const listeners = new Set<(status: AudioPlaybackStatus) => void>();

  const requirePlayer = (): AudioPlayer => {
    if (!player) {
      throw new Error('AudioService: no source loaded. Call load() first.');
    }
    return player;
  };

  const attachNativeListener = (candidate: AudioPlayer) => {
    nativeSubscription?.remove();
    nativeSubscription = candidate.addListener('playbackStatusUpdate', (status) => {
      const mapped = mapAudioStatus(status);
      listeners.forEach((listener) => listener(mapped));
    });
  };

  return {
    load: async (source, options) => {
      const requestedIntervalMs = options?.updateIntervalMs;
      if (!player) {
        player =
          requestedIntervalMs !== undefined
            ? createAudioPlayer(source, { updateInterval: requestedIntervalMs })
            : createAudioPlayer(source);
        playerUpdateIntervalMs = requestedIntervalMs;
        attachNativeListener(player);
      } else if (
        requestedIntervalMs !== undefined &&
        requestedIntervalMs !== playerUpdateIntervalMs
      ) {
        // Native cadence is fixed at creation and replace() cannot change
        // it — recreate the player so the requested interval is honored.
        const candidate = createAudioPlayer(source, { updateInterval: requestedIntervalMs });
        nativeSubscription?.remove();
        nativeSubscription = null;
        player.remove();
        player = candidate;
        playerUpdateIntervalMs = requestedIntervalMs;
        attachNativeListener(player);
      } else {
        player.replace(source);
      }
    },
    play: () => requirePlayer().play(),
    pause: () => requirePlayer().pause(),
    seekTo: async (seconds) => {
      await requirePlayer().seekTo(seconds);
    },
    setPlaybackRate: (rate) => {
      requirePlayer().playbackRate = Math.min(2, Math.max(0.5, rate));
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getStatus: () => {
      if (!player) {
        return unloadedStatus;
      }
      return mapPlayerStatus(player);
    },
    release: () => {
      nativeSubscription?.remove();
      nativeSubscription = null;
      listeners.clear();
      player?.remove();
      player = null;
      playerUpdateIntervalMs = undefined;
    },
  };
}
