"""Unit tests for bounded PCM buffering and local VAD endpointing."""

from __future__ import annotations

import numpy as np
import pytest

from app.services.audio_buffer_service import (
    AudioFrameError,
    SegmentationConfig,
    UtteranceEnd,
    UtteranceSegmenter,
    UtteranceStart,
    frames_for_duration,
)
from app.services.utterance_manager import (
    PendingLimitError,
    PendingUtterance,
    UtteranceManager,
)

SR = 16000


def tone_pcm(seconds: float, amplitude: float = 0.2, frequency: float = 220.0) -> bytes:
    t = np.arange(int(seconds * SR), dtype=np.float32) / SR
    samples = amplitude * np.sin(2 * np.pi * frequency * t)
    return (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()


def silence_pcm(seconds: float) -> bytes:
    return np.zeros(int(seconds * SR), dtype="<i2").tobytes()


def config(**overrides) -> SegmentationConfig:
    values = dict(
        sample_rate=SR,
        silence_ms=200,
        pre_roll_ms=100,
        post_roll_ms=50,
        min_utterance_ms=100,
        max_utterance_ms=2000,
        vad_threshold=0.01,
        adaptive=False,
        analysis_frame_ms=100,
    )
    values.update(overrides)
    return SegmentationConfig(**values)


def test_frames_for_duration():
    assert frames_for_duration(100, SR) == 3200
    assert frames_for_duration(1, SR) == 32


def test_pure_silence_produces_no_events():
    segmenter = UtteranceSegmenter(config())
    assert segmenter.process(silence_pcm(2.0)) == []


def test_odd_pcm_length_is_rejected():
    segmenter = UtteranceSegmenter(config())
    with pytest.raises(AudioFrameError):
        segmenter.process(b"\x00\x01\x02")


def test_utterance_is_exactly_a_contiguous_original_slice():
    segmenter = UtteranceSegmenter(config())
    stream = silence_pcm(0.3) + tone_pcm(0.5) + silence_pcm(0.4)
    events = segmenter.process(stream)

    starts = [event for event in events if isinstance(event, UtteranceStart)]
    ends = [event for event in events if isinstance(event, UtteranceEnd)]
    assert len(starts) == 1 and len(ends) == 1
    end = ends[0]
    assert end.utterance_id == starts[0].utterance_id
    assert end.forced is False
    assert stream.find(end.pcm) >= 0  # no re-synthesis, no samples invented
    assert 0.6 <= end.duration_seconds <= 1.0
    assert end.speech_seconds >= 0.4


def test_multiple_utterances_in_one_stream_are_separate():
    segmenter = UtteranceSegmenter(config())
    stream = (
        silence_pcm(0.2)
        + tone_pcm(0.4)
        + silence_pcm(0.4)
        + tone_pcm(0.6, frequency=330)
        + silence_pcm(0.4)
    )
    events = segmenter.process(stream)
    ends = [event for event in events if isinstance(event, UtteranceEnd)]
    assert len(ends) == 2
    assert ends[0].utterance_id != ends[1].utterance_id
    assert ends[1].duration_seconds > ends[0].duration_seconds
    assert stream.find(ends[0].pcm) < stream.find(ends[0].pcm) + len(ends[0].pcm)
    # Utterance slices never overlap.
    assert stream.find(ends[0].pcm) + len(ends[0].pcm) <= stream.find(ends[1].pcm)


def test_long_speech_is_forced_to_the_maximum_duration():
    segmenter = UtteranceSegmenter(config(max_utterance_ms=500))
    events = segmenter.process(silence_pcm(0.2) + tone_pcm(1.2))
    ends = [event for event in events if isinstance(event, UtteranceEnd)]
    assert len(ends) >= 2
    assert ends[0].forced is True
    assert ends[0].duration_seconds <= 0.7


def test_adaptive_noise_floor_ignores_low_background_noise():
    quiet = (np.random.default_rng(1).standard_normal(int(0.3 * SR)) * 0.0005)
    quiet_pcm = (np.clip(quiet, -1, 1) * 32767).astype("<i2").tobytes()
    segmenter = UtteranceSegmenter(config(adaptive=True, noise_multiplier=3.0))
    assert segmenter.process(quiet_pcm) == []


def test_reset_clears_rolling_buffers():
    segmenter = UtteranceSegmenter(config())
    segmenter.process(silence_pcm(0.3))
    segmenter.reset()
    assert segmenter.active_utterance_id is None
    assert segmenter.process(silence_pcm(0.2)) == []


def test_utterance_manager_pairs_in_order_and_is_bounded():
    manager = UtteranceManager(max_pending=2)
    first = PendingUtterance("u1", b"a", "ref", 1.0, 0.9)
    second = PendingUtterance("u2", b"b", "ref", 1.0, 0.9)
    manager.add(first)
    manager.add(second)
    assert manager.peek_next() is first
    with pytest.raises(PendingLimitError):
        manager.add(PendingUtterance("u3", b"c", "ref", 1.0, 0.9))
    assert manager.pop_next() is first
    assert manager.remove("missing") is False
    assert manager.remove("u2") is True
    assert len(manager) == 0
