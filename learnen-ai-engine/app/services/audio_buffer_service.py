"""Bounded PCM buffers and energy-based utterance segmentation.

NeMo-Speech 0.3.1 only emits one final per WebSocket commit unless the server
was started with ``--endpointing``. The AI Engine therefore runs its own
endpointing: it keeps a short pre-roll, detects trailing silence, and asks NeMo
to commit exactly one utterance at a time while the socket stays open.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass
from typing import Deque

import numpy as np

from app.core.config import Settings


class AudioFrameError(ValueError):
    """The client sent an invalid PCM frame."""


@dataclass(frozen=True)
class SegmentationConfig:
    sample_rate: int = 16000
    silence_ms: int = 800
    pre_roll_ms: int = 250
    post_roll_ms: int = 150
    min_utterance_ms: int = 300
    max_utterance_ms: int = 15000
    vad_threshold: float = 0.015
    adaptive: bool = True
    noise_multiplier: float = 3.0
    analysis_frame_ms: int = 100

    @classmethod
    def from_settings(cls, settings: Settings) -> "SegmentationConfig":
        return cls(
            sample_rate=settings.nemo_sample_rate,
            silence_ms=settings.streaming_silence_ms,
            pre_roll_ms=settings.streaming_pre_roll_ms,
            post_roll_ms=settings.streaming_post_roll_ms,
            min_utterance_ms=settings.streaming_min_utterance_ms,
            max_utterance_ms=settings.streaming_max_utterance_ms,
            vad_threshold=settings.streaming_vad_threshold,
            adaptive=settings.streaming_vad_adaptive,
            noise_multiplier=settings.streaming_vad_noise_multiplier,
            analysis_frame_ms=settings.streaming_analysis_frame_ms,
        )

    def __post_init__(self) -> None:
        if self.sample_rate <= 0:
            raise ValueError("sample_rate must be positive.")
        if self.silence_ms < 0 or self.pre_roll_ms < 0 or self.post_roll_ms < 0:
            raise ValueError("Segmentation durations must not be negative.")
        if self.max_utterance_ms < self.min_utterance_ms:
            raise ValueError("max_utterance_ms must be >= min_utterance_ms.")
        if self.analysis_frame_ms <= 0:
            raise ValueError("analysis_frame_ms must be positive.")
        if not (0.0 <= self.vad_threshold <= 1.0):
            raise ValueError("vad_threshold must be between 0 and 1.")
        if self.adaptive and self.noise_multiplier < 1.0:
            raise ValueError("noise_multiplier must be >= 1.0.")


@dataclass(frozen=True)
class UtteranceStart:
    utterance_id: str


@dataclass(frozen=True)
class UtteranceEnd:
    utterance_id: str
    pcm: bytes
    duration_seconds: float
    speech_seconds: float
    forced: bool = False


SegmenterEvent = UtteranceStart | UtteranceEnd


Frame = tuple[bytes, bool]


def _rms(frame: bytes) -> float:
    samples = np.frombuffer(frame, dtype="<i2").astype(np.float32) / 32768.0
    if samples.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(samples))))


class UtteranceSegmenter:
    """Turn a continuous PCM16 stream into bounded utterances.

    The segmenter is intentionally independent from WebSockets and models so it
    can be unit-tested. It does not persist audio: frames live only in the
    rolling pre-roll and the active utterance buffer.
    """

    def __init__(
        self, config: SegmentationConfig, *, id_prefix: str = "u"
    ) -> None:
        self.config = config
        self.id_prefix = id_prefix
        self._analysis_samples = max(
            1, config.sample_rate * config.analysis_frame_ms // 1000
        )
        self._pre_roll_samples = config.sample_rate * config.pre_roll_ms // 1000
        self._endpoint_samples = (
            config.sample_rate * (config.silence_ms + config.post_roll_ms) // 1000
        )
        self._max_samples = config.sample_rate * config.max_utterance_ms // 1000

        self._rolling: Deque[Frame] = deque()
        self._rolling_samples = 0
        self._active: list[Frame] | None = None
        self._active_samples = 0
        self._speech_samples = 0
        self._silence_samples = 0
        self._active_id: str | None = None
        self._counter = 0
        self._noise_floor = 0.0

    @property
    def active_utterance_id(self) -> str | None:
        return self._active_id

    def reset(self) -> None:
        self._rolling.clear()
        self._rolling_samples = 0
        self._active = None
        self._active_samples = 0
        self._speech_samples = 0
        self._silence_samples = 0
        self._active_id = None
        self._noise_floor = 0.0
        self._counter = 0

    # ------------------------------------------------------------------ public
    def process(self, pcm: bytes) -> list[SegmenterEvent]:
        """Consume any number of PCM16LE samples and return boundary events."""
        if not pcm:
            return []
        if len(pcm) % 2:
            raise AudioFrameError("PCM16 frames must contain an even number of bytes.")

        events: list[SegmenterEvent] = []
        chunk_bytes = self._analysis_samples * 2
        for start in range(0, len(pcm), chunk_bytes):
            events.extend(self._process_frame(pcm[start : start + chunk_bytes]))
        return events

    # ---------------------------------------------------------------- internal
    def _threshold(self) -> float:
        if not self.config.adaptive:
            return self.config.vad_threshold
        return max(
            self.config.vad_threshold,
            self._noise_floor * self.config.noise_multiplier,
        )

    def _update_noise_floor(self, rms: float) -> None:
        if self._noise_floor <= 0.0:
            self._noise_floor = rms
        else:
            self._noise_floor = 0.95 * self._noise_floor + 0.05 * rms

    def _trim_rolling(self) -> None:
        while (
            len(self._rolling) > 1
            and self._rolling_samples - (len(self._rolling[0][0]) // 2)
            >= self._pre_roll_samples
        ):
            frame, _ = self._rolling.popleft()
            self._rolling_samples -= len(frame) // 2

    def _start_utterance(self) -> UtteranceStart:
        self._counter += 1
        self._active_id = f"{self.id_prefix}-u{self._counter}"
        self._active = list(self._rolling)
        self._rolling.clear()
        self._rolling_samples = 0
        self._active_samples = sum(len(frame) // 2 for frame, _ in self._active)
        self._speech_samples = sum(
            len(frame) // 2 for frame, speech in self._active if speech
        )
        self._silence_samples = 0
        return UtteranceStart(self._active_id)

    def _end_utterance(self, *, forced: bool) -> UtteranceEnd:
        assert self._active is not None and self._active_id is not None
        pcm = b"".join(frame for frame, _ in self._active)
        duration = self._active_samples / self.config.sample_rate
        speech_seconds = self._speech_samples / self.config.sample_rate
        event = UtteranceEnd(
            utterance_id=self._active_id,
            pcm=pcm,
            duration_seconds=round(duration, 4),
            speech_seconds=round(speech_seconds, 4),
            forced=forced,
        )
        self._active = None
        self._active_id = None
        self._active_samples = 0
        self._speech_samples = 0
        self._silence_samples = 0
        # Do not carry audio across the commit: the next onset rebuilds its
        # pre-roll from fresh frames, so a segment can never be assessed twice.
        self._rolling.clear()
        self._rolling_samples = 0
        return event

    def _process_frame(self, frame: bytes) -> list[SegmenterEvent]:
        samples = len(frame) // 2
        if samples == 0:
            return []
        rms = _rms(frame)
        speech = rms >= self._threshold()

        if self._active is None:
            self._rolling.append((frame, speech))
            self._rolling_samples += samples
            self._trim_rolling()
            if not speech:
                self._update_noise_floor(rms)
                return []
            start = self._start_utterance()
            return [start]

        self._active.append((frame, speech))
        self._active_samples += samples
        if speech:
            self._speech_samples += samples
            self._silence_samples = 0
        else:
            self._silence_samples += samples
            self._update_noise_floor(rms)

        forced = self._active_samples >= self._max_samples
        if forced or self._silence_samples >= self._endpoint_samples:
            return [self._end_utterance(forced=forced)]
        return []


def pcm16_duration_seconds(pcm: bytes, sample_rate: int) -> float:
    return round((len(pcm) // 2) / sample_rate, 3)


def frames_for_duration(ms: int, sample_rate: int = 16000) -> int:
    """Helper for tests/clients: number of PCM16 bytes in ``ms`` milliseconds."""
    return int(math.ceil(sample_rate * ms / 1000.0)) * 2
