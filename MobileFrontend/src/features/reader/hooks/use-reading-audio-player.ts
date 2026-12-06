import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import {
  configureAudioSessionForPlayback,
  createExpoAudioService,
  type AudioPlaybackStatus,
  type AudioService,
} from '@/features/audio/audio-service';

import type { ReadingPage } from '../api/reader.types';

const AUDIO_LOAD_ERROR_MESSAGE =
  'Audio could not be loaded. The storage server may be unreachable from this device.';
const AUDIO_URL_FRESHNESS_MS = 10 * 60_000;
/**
 * Native status cadence requested from expo-audio (Android honors it via a
 * delay loop in BaseAudioPlayer). 33ms keeps sub-100ms words sampled;
 * position between native ticks is interpolated from the last native
 * sample (anchored, rate-aware) rather than trusted to the next tick.
 */
const STATUS_UPDATE_INTERVAL_MS = 33;
const INTERPOLATION_INTERVAL_MS = 16;

export interface UseReadingAudioPlayerOptions {
  page: ReadingPage | undefined;
  /** TanStack `dataUpdatedAt` for the current page (signed-URL age). */
  pageDataUpdatedAt: number;
  /** Refetches the current page; resolves with fresh data when available. */
  refetchPage: () => Promise<ReadingPage | undefined>;
}

/**
 * Reader playback lifecycle on top of the shared {@link AudioService}:
 *
 * - subscribes to native status updates (~30/s at the requested 33ms
 *   cadence, plus anchored interpolation between ticks) for karaoke
 *   position;
 * - loads the current page's signed audio URL paused, resets sync and
 *   stops the previous page's audio on page change;
 * - before playing with a >10 min old page fetch, refetches the page and
 *   loads the fresh signed URL (TTL ~15 min) — signed URLs are never
 *   persisted beyond the query cache/session;
 * - pauses when the app leaves the foreground;
 * - releases the native player on unmount.
 */
export function useReadingAudioPlayer({
  page,
  pageDataUpdatedAt,
  refetchPage,
}: UseReadingAudioPlayerOptions) {
  // Stable per-mount service instance (lazy state initializer).
  const [service] = useState<AudioService>(createExpoAudioService);

  const [status, setStatus] = useState<AudioPlaybackStatus>(() => service.getStatus());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playbackRate, setPlaybackRateState] = useState(1);

  const loadedUrlRef = useRef<string | null>(null);
  const loadSequenceRef = useRef(0);
  const playbackRateRef = useRef(1);
  /**
   * Last native sample used for interpolation between status ticks.
   * Re-anchored on every native update, seek, and rate change so the
   * estimate never drifts across pauses/seeks/buffering.
   */
  const anchorRef = useRef<{
    positionSeconds: number;
    wallTimeMs: number;
    rate: number;
    durationSeconds: number;
  } | null>(null);
  const [interpolatedSeconds, setInterpolatedSeconds] = useState(0);

  const audioUrl = page?.audio?.url ?? null;
  const pageNumber = page?.pageNumber;

  // Configure the foreground audio session once.
  useEffect(() => {
    configureAudioSessionForPlayback().catch(() => undefined);
  }, []);

  // Subscribe for the service lifetime; release the player on unmount.
  // Every native sample re-anchors interpolation (and snaps the displayed
  // position to it); pause/buffering clears the anchor so nothing drifts.
  useEffect(() => {
    const unsubscribe = service.subscribe((nextStatus) => {
      if (nextStatus.isPlaying && !nextStatus.isBuffering && nextStatus.isLoaded) {
        anchorRef.current = {
          positionSeconds: nextStatus.currentTimeSeconds,
          wallTimeMs: Date.now(),
          rate: nextStatus.playbackRate > 0 ? nextStatus.playbackRate : playbackRateRef.current,
          durationSeconds: nextStatus.durationSeconds,
        };
        setInterpolatedSeconds(nextStatus.currentTimeSeconds);
      } else {
        anchorRef.current = null;
      }
      setStatus(nextStatus);
    });
    return () => {
      unsubscribe();
      service.release();
    };
  }, [service]);

  // Interpolate position between native ticks (16ms), anchored to the
  // last native sample and scaled by playback rate. Never used while
  // paused or buffering — those read the native position directly.
  useEffect(() => {
    if (!status.isPlaying || status.isBuffering) {
      return undefined;
    }
    const timer = setInterval(() => {
      const anchor = anchorRef.current;
      if (!anchor) {
        return;
      }
      const estimated =
        anchor.positionSeconds + ((Date.now() - anchor.wallTimeMs) / 1000) * anchor.rate;
      setInterpolatedSeconds(
        anchor.durationSeconds > 0
          ? Math.max(0, Math.min(estimated, anchor.durationSeconds))
          : Math.max(0, estimated),
      );
    }, INTERPOLATION_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [status.isPlaying, status.isBuffering]);

  // Reset synchronization state when the page changes (render-phase
  // adjustment pattern), and stop the previous page's audio in an effect.
  const [prevPageNumber, setPrevPageNumber] = useState(pageNumber);
  if (pageNumber !== prevPageNumber) {
    setPrevPageNumber(pageNumber);
    setLoadError(null);
    setInterpolatedSeconds(0);
    setStatus((prev) => ({ ...prev, isPlaying: false, currentTimeSeconds: 0 }));
  }

  useEffect(() => {
    loadSequenceRef.current += 1;
    loadedUrlRef.current = null;
    anchorRef.current = null;
    try {
      service.pause();
    } catch {
      // No source loaded yet — nothing to pause.
    }
  }, [pageNumber, service]);

  // Load (paused) the current page's audio whenever its URL arrives/changes.
  useEffect(() => {
    if (!audioUrl || loadedUrlRef.current === audioUrl) {
      return;
    }
    const sequence = loadSequenceRef.current + 1;
    loadSequenceRef.current = sequence;
    setLoadError(null);
    service
      .load(audioUrl, { updateIntervalMs: STATUS_UPDATE_INTERVAL_MS })
      .then(() => {
        if (loadSequenceRef.current !== sequence) {
          return;
        }
        loadedUrlRef.current = audioUrl;
        try {
          service.setPlaybackRate(playbackRateRef.current);
        } catch {
          // Player was replaced/released concurrently; next load reapplies.
        }
        setStatus(service.getStatus());
      })
      .catch(() => {
        if (loadSequenceRef.current === sequence) {
          setLoadError(AUDIO_LOAD_ERROR_MESSAGE);
        }
      });
  }, [audioUrl, service]);

  // Pause when the app leaves the foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') {
        try {
          service.pause();
        } catch {
          // Nothing loaded.
        }
      }
    });
    return () => subscription.remove();
  }, [service]);

  const ensureLoaded = useCallback(async (): Promise<boolean> => {
    const currentUrl = page?.audio?.url ?? null;
    if (!currentUrl) {
      return false;
    }
    if (loadedUrlRef.current === currentUrl) {
      return true;
    }
    await service.load(currentUrl, { updateIntervalMs: STATUS_UPDATE_INTERVAL_MS });
    loadedUrlRef.current = currentUrl;
    service.setPlaybackRate(playbackRateRef.current);
    return true;
  }, [page?.audio?.url, service]);

  const play = useCallback(async () => {
    try {
      setLoadError(null);
      const ready = await ensureLoaded();
      if (!ready) {
        return;
      }
      service.play();
    } catch {
      setLoadError(AUDIO_LOAD_ERROR_MESSAGE);
    }
  }, [ensureLoaded, service]);

  const pause = useCallback(() => {
    try {
      service.pause();
    } catch {
      // Nothing loaded.
    }
  }, [service]);

  const togglePlay = useCallback(async () => {
    if (status.isPlaying) {
      pause();
      return;
    }
    // Signed URLs expire (~15 min): refresh the page first when stale.
    if (
      audioUrl &&
      pageDataUpdatedAt > 0 &&
      Date.now() - pageDataUpdatedAt > AUDIO_URL_FRESHNESS_MS
    ) {
      try {
        const freshPage = await refetchPage();
        const freshUrl = freshPage?.audio?.url ?? null;
        if (freshUrl && freshUrl !== loadedUrlRef.current) {
          await service.load(freshUrl, { updateIntervalMs: STATUS_UPDATE_INTERVAL_MS });
          loadedUrlRef.current = freshUrl;
          service.setPlaybackRate(playbackRateRef.current);
        }
      } catch {
        setLoadError(AUDIO_LOAD_ERROR_MESSAGE);
        return;
      }
    }
    await play();
  }, [audioUrl, pageDataUpdatedAt, pause, play, refetchPage, service, status.isPlaying]);

  const seekTo = useCallback(
    async (seconds: number) => {
      const duration =
        status.durationSeconds > 0 ? status.durationSeconds : (page?.audio?.durationSeconds ?? 0);
      const clamped = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
      // Drop the interpolation anchor until the post-seek native status
      // re-anchors it — never extrapolate across a seek.
      anchorRef.current = null;
      setInterpolatedSeconds(clamped);
      try {
        await service.seekTo(clamped);
        setStatus(service.getStatus());
      } catch {
        // Seeking before load is a no-op for the UI.
      }
    },
    [page?.audio?.durationSeconds, service, status.durationSeconds],
  );

  const setPlaybackRate = useCallback(
    (rate: number) => {
      const clamped = Math.min(2, Math.max(0.5, rate));
      playbackRateRef.current = clamped;
      setPlaybackRateState(clamped);
      // Rebase the anchor at the current estimated position so the new
      // rate applies from now on without a position jump.
      const anchor = anchorRef.current;
      if (anchor) {
        const now = Date.now();
        anchorRef.current = {
          ...anchor,
          positionSeconds:
            anchor.positionSeconds + ((now - anchor.wallTimeMs) / 1000) * anchor.rate,
          wallTimeMs: now,
          rate: clamped,
        };
      }
      try {
        service.setPlaybackRate(clamped);
      } catch {
        // Applied again after the next load completes.
      }
    },
    [service],
  );

  const durationSeconds =
    status.durationSeconds > 0 ? status.durationSeconds : (page?.audio?.durationSeconds ?? 0);

  return {
    isPlaying: status.isPlaying,
    isLoaded: status.isLoaded,
    isBuffering: status.isBuffering,
    currentTimeSeconds:
      status.isPlaying && !status.isBuffering ? interpolatedSeconds : status.currentTimeSeconds,
    durationSeconds,
    playbackRate,
    errorMessage: loadError ?? (status.errorMessage ? AUDIO_LOAD_ERROR_MESSAGE : null),
    hasAudio: Boolean(page?.audio),
    togglePlay,
    play,
    pause,
    seekTo,
    setPlaybackRate,
  };
}
