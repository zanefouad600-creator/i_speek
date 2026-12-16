"""Unit tests for the streaming speech service (mocked NeMo and Pronunciada).

These tests exercise the backend streaming engine end to end without needing
the real NeMo server or Pronunciada model. A fake NeMo realtime socket and a
fake pronunciation service stand in for the real models.
"""

from __future__ import annotations

import asyncio
from typing import Any

import numpy as np
import pytest

from app.core.config import Settings
from app.providers.nemo_asr import NemoASRError, NemoRealtimeSession
from app.schemas.streaming_speech import (
    PronunciationCompletedEvent,
    PronunciationFailedEvent,
    PronunciationSkippedEvent,
    SessionErrorEvent,
    SessionReadyEvent,
    TranscriptionCompletedEvent,
    TranscriptionStartedEvent,
)
from app.services.pronunciation_service import PronunciationInputError, PronunciationService
from app.services.streaming_speech_service import (
    AssessmentJob,
    StreamingError,
    StreamingSession,
    StreamingSpeechService,
    StreamConfig,
)
from app.services.utterance_manager import PendingUtterance, UtteranceManager


# ------------------------------------------------------------------- fakes


class FakeNemoRealtimeSession:
    """A controllable fake NeMo socket for unit tests."""

    def __init__(self) -> None:
        self.connected = False
        self.sample_rate = 16000
        self.sent_audio: list[bytes] = []
        self.commits = 0
        self.closed = False
        self._outgoing: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.fail_connect = False
        self.fail_send = False
        self.fail_recv = False

    @property
    def model(self) -> str | None:
        return "fake-nemo-model"

    async def connect(self) -> dict[str, Any]:
        if self.fail_connect:
            raise NemoASRError("fake connect failure")
        self.connected = True
        return {"type": "session.created", "session": {"model": "fake-nemo-model"}}

    async def send_audio(self, pcm: bytes) -> None:
        if self.fail_send:
            raise NemoASRError("fake send failure")
        self.sent_audio.append(pcm)

    async def commit(self) -> None:
        self.commits += 1

    async def recv_event(self, timeout: float | None = None) -> dict[str, Any]:
        if self.fail_recv:
            raise NemoASRError("fake recv failure")
        try:
            return await asyncio.wait_for(self._outgoing.get(), timeout=timeout or 5)
        except asyncio.TimeoutError as exc:
            raise TimeoutError("fake timeout") from exc

    async def close(self) -> None:
        self.closed = True
        self.connected = False

    def push_delta(self, delta: str) -> None:
        self._outgoing.put_nowait(
            {
                "type": "conversation.item.input_audio_transcription.delta",
                "delta": delta,
            }
        )

    def push_completed(self, transcript: str) -> None:
        self._outgoing.put_nowait(
            {
                "type": "conversation.item.input_audio_transcription.completed",
                "transcript": transcript,
                "words": [],
            }
        )

    def push_completed_for(self, utterance_id: str, transcript: str) -> None:
        """Push a completed event; the service matches it to the pending utterance."""
        self.push_completed(transcript)

    def push_committed(self) -> None:
        self._outgoing.put_nowait({"type": "input_audio_buffer.committed"})


class FakePronunciationService:
    """A fake pronunciation service that records what it was asked to assess."""

    def __init__(self) -> None:
        self.jobs: list[AssessmentJob] = []
        self.fail = False
        self.fail_input = False
        self.result: dict[str, Any] = {
            "language": "en",
            "reference_text": "",
            "sentence": {"score": 92.5, "prob": 0.925, "strictness": 0.5},
            "words": [],
            "coaching": [],
            "warnings": [],
            "metadata": {},
        }

    async def assess_async(
        self,
        audio: bytes,
        reference_text: str,
        language: str | None = None,
        strictness: float | None = None,
    ) -> Any:
        self.jobs.append(
            AssessmentJob(
                utterance_id="fake",
                pcm=audio,
                reference_text=reference_text,
                strictness=strictness,
            )
        )
        if self.fail:
            raise RuntimeError("fake pronunciation failure")
        if self.fail_input:
            raise PronunciationInputError("fake invalid input")

        from app.schemas.pronunciation import (
            ProcessingMetadata,
            PronunciationResponse,
            SentenceAssessment,
        )

        return PronunciationResponse(
            language="en",
            reference_text=reference_text,
            sentence=SentenceAssessment(
                prob=0.925,
                score=92.5,
                strictness=0.5,
            ),
            words=[],
            coaching=[],
            warnings=[],
            metadata=ProcessingMetadata(
                model="zipa-small-crctc-500k",
                precision=None,
                language="en",
                audio_duration=1.0,
                audio_sample_rate=16000,
                audio_channels=1,
                processing_ms=100.0,
            ),
        )


# ------------------------------------------------------------------- helpers


def _empty_settings() -> Settings:
    return Settings(
        nemo_ws_url="ws://127.0.0.1:8080/v1/audio/transcriptions/realtime",
        nemo_sample_rate=16000,
        nemo_language="en",
        nemo_connect_timeout_seconds=5.0,
        streaming_enabled=True,
        streaming_max_sessions=4,
        streaming_max_session_seconds=600.0,
        streaming_max_frame_bytes=65536,
        streaming_analysis_frame_ms=100,
        streaming_silence_ms=200,
        streaming_pre_roll_ms=100,
        streaming_post_roll_ms=50,
        streaming_min_utterance_ms=100,
        streaming_max_utterance_ms=2000,
        streaming_vad_threshold=0.01,
        streaming_vad_adaptive=False,
        streaming_vad_noise_multiplier=3.0,
        streaming_max_pending_finals=4,
        streaming_final_timeout_seconds=5.0,
        streaming_assessment_concurrency=1,
        streaming_assessment_queue_size=4,
        streaming_assessment_timeout_seconds=10.0,
        streaming_demo_enabled=True,
        streaming_demo_token_ttl_seconds=3600,
        pronunciation_max_text_chars=2000,
    )


async def _open_session_with_fakes(
    settings: Settings,
    nemo: FakeNemoRealtimeSession | None = None,
    pronunciation: FakePronunciationService | None = None,
):
    nemo = nemo or FakeNemoRealtimeSession()
    pronunciation = pronunciation or FakePronunciationService()

    def nemo_factory(_s: Settings, _lang: str, _rate: int) -> NemoRealtimeSession:
        return nemo  # type: ignore[return-value]

    service = StreamingSpeechService(settings, pronunciation, nemo_factory=nemo_factory)

    events: list[Any] = []

    async def emit(event):
        events.append(event)

    session = await service.open_session(
        StreamConfig(sample_rate=16000, frame_ms=100, language="en"), emit
    )
    return service, session, nemo, pronunciation, events


def _pcm(samples: int) -> bytes:
    return b"\x00\x00" * samples


def _speech_pcm(seconds: float = 0.5) -> bytes:
    t = np.arange(int(seconds * 16000), dtype=np.float32) / 16000
    tone = 0.2 * np.sin(2 * 3.14159 * 220 * t)
    return (tone * 32767).astype("<i2").tobytes()


async def _feed(session: StreamingSession) -> None:
    await session.feed_audio(_pcm(int(0.3 * 16000)))  # 300 ms silence
    await session.feed_audio(_speech_pcm(0.6))  # 600 ms speech
    await session.feed_audio(_pcm(int(0.5 * 16000)))  # 500 ms silence (endpoint)


# ------------------------------------------------------------------- tests


def _run(coro):
    return asyncio.run(coro)


def test_streaming_service_creates_and_closes_session():
    settings = _empty_settings()

    async def scenario():
        service, session, nemo, pronunciation, events = await _open_session_with_fakes(
            settings
        )
        assert nemo.connected
        assert service.active_sessions == 1
        ready_events = [e for e in events if isinstance(e, SessionReadyEvent)]
        assert len(ready_events) >= 1
        assert ready_events[0].session_id == session.session_id
        assert ready_events[0].nemo_model == "fake-nemo-model"

        await service.close_session(session, "test_done")
        assert nemo.closed
        assert service.active_sessions == 0

    _run(scenario())


def test_session_forwards_audio_to_nemo_and_segments():
    settings = _empty_settings()

    async def scenario():
        service, session, nemo, pronunciation, events = await _open_session_with_fakes(
            settings
        )
        await session.update_reference("hello world")

        await _feed(session)

        # The segmenter should have started an utterance and committed it.
        assert nemo.commits >= 1
        started = [e for e in events if isinstance(e, TranscriptionStartedEvent)]
        assert len(started) >= 1

        # Push a NeMo completed event to trigger assessment.
        nemo.push_completed("hello world")
        await asyncio.sleep(0.5)  # let the reader and worker process

        completed = [e for e in events if isinstance(e, TranscriptionCompletedEvent)]
        assert len(completed) >= 1
        assert completed[-1].utterance_id == started[0].utterance_id
        assert completed[-1].text == "hello world"

        assessed = [e for e in events if isinstance(e, PronunciationCompletedEvent)]
        assert len(assessed) >= 1
        assert assessed[-1].utterance_id == started[0].utterance_id

        await service.close_session(session, "test_done")

    _run(scenario())


def test_streaming_with_reference_text_assesses_original_audio():
    settings = _empty_settings()

    async def scenario():
        service, session, nemo, pronunciation, events = await _open_session_with_fakes(
            settings
        )
        await session.update_reference("The student is learning English")

        await _feed(session)

        started = [e for e in events if isinstance(e, TranscriptionStartedEvent)][-1]
        nemo.push_completed("The student is learning English")
        await asyncio.sleep(0.5)

        assert len(pronunciation.jobs) >= 1
        # Pronunciada must receive the original PCM audio, not the transcript.
        assert isinstance(pronunciation.jobs[-1].pcm, bytes)
        assert len(pronunciation.jobs[-1].pcm) > 0
        assert pronunciation.jobs[-1].reference_text == "The student is learning English"

        completed = [e for e in events if isinstance(e, PronunciationCompletedEvent)]
        assert len(completed) >= 1
        assert completed[-1].reference_text == "The student is learning English"

        await service.close_session(session, "test_done")

    _run(scenario())


def test_missing_reference_text_skips_pronunciation():
    settings = _empty_settings()

    async def scenario():
        service, session, nemo, pronunciation, events = await _open_session_with_fakes(
            settings
        )

        await _feed(session)

        started = [e for e in events if isinstance(e, TranscriptionStartedEvent)][-1]
        nemo.push_completed("hello")
        await asyncio.sleep(0.5)

        skipped = [e for e in events if isinstance(e, PronunciationSkippedEvent)]
        assert len(skipped) >= 1
        assert skipped[-1].code == "no_reference_text"
        assert len(pronunciation.jobs) == 0

        await service.close_session(session, "test_done")

    _run(scenario())


def test_pronunciation_failure_does_not_kill_streaming():
    settings = _empty_settings()

    async def scenario():
        pronunciation = FakePronunciationService()
        pronunciation.fail = True
        service, session, nemo, _, events = await _open_session_with_fakes(
            settings, pronunciation=pronunciation
        )
        await session.update_reference("hello")

        await _feed(session)

        started = [e for e in events if isinstance(e, TranscriptionStartedEvent)][-1]
        nemo.push_completed("hello")
        await asyncio.sleep(0.5)

        failed = [e for e in events if isinstance(e, PronunciationFailedEvent)]
        assert len(failed) >= 1
        assert failed[-1].utterance_id == started.utterance_id
        assert failed[-1].code == "pronunciation_error"

        # The session is still alive: more audio can be sent and another utterance assessed.
        await _feed(session)

        started2 = [e for e in events if isinstance(e, TranscriptionStartedEvent)][-1]
        nemo.push_completed("again")
        await asyncio.sleep(0.5)

        assert len([e for e in events if isinstance(e, PronunciationFailedEvent)]) >= 2

        await service.close_session(session, "test_done")

    _run(scenario())


def test_nemo_error_is_reported_and_session_stops():
    settings = _empty_settings()

    async def scenario():
        nemo = FakeNemoRealtimeSession()
        nemo.fail_recv = True
        service, session, nemo, pronunciation, events = await _open_session_with_fakes(
            settings, nemo=nemo
        )

        await asyncio.sleep(0.2)
        assert any(isinstance(e, SessionErrorEvent) and e.fatal for e in events)

        await service.close_session(session, "test_done")

    _run(scenario())


def test_capacity_limit_rejected():
    settings = _empty_settings()
    settings.streaming_max_sessions = 1

    async def scenario():
        pronunciation = FakePronunciationService()

        def factory(_s, _l, _r):
            return FakeNemoRealtimeSession()  # type: ignore[return-value]

        service = StreamingSpeechService(settings, pronunciation, nemo_factory=factory)

        events1: list[Any] = []

        async def emit(event):
            events1.append(event)

        session1 = await service.open_session(
            StreamConfig(sample_rate=16000, frame_ms=100), emit
        )

        # Same service instance, at capacity: a second session must be rejected.
        with pytest.raises(StreamingError):
            await service.open_session(
                StreamConfig(sample_rate=16000, frame_ms=100), emit
            )

        await service.close_session(session1, "test_done")

    _run(scenario())


def test_streaming_disabled_rejected():
    settings = _empty_settings()
    settings.streaming_enabled = False

    async def scenario():
        service = StreamingSpeechService(settings, FakePronunciationService())
        events: list[Any] = []

        async def emit(event):
            events.append(event)

        with pytest.raises(StreamingError):
            await service.open_session(StreamConfig(sample_rate=16000, frame_ms=100), emit)

    _run(scenario())


def test_utterance_manager_add_and_pop_order():
    manager = UtteranceManager(max_pending=2)
    u1 = PendingUtterance("u1", b"a", "ref", 1.0, 0.9)
    u2 = PendingUtterance("u2", b"b", "ref", 1.0, 0.9)
    manager.add(u1)
    manager.add(u2)
    assert manager.peek_next() is u1
    assert manager.pop_next() is u1
    assert manager.pop_next() is u2
    assert manager.pop_next() is None
    assert manager.remove("nope") is False
    assert manager.remove("u2") is False


def test_invalid_pronunciation_input_skips_utterance():
    settings = _empty_settings()

    async def scenario():
        pronunciation = FakePronunciationService()
        pronunciation.fail_input = True
        service, session, nemo, pronunciation, events = await _open_session_with_fakes(
            settings, pronunciation=pronunciation
        )
        await session.update_reference("hello")

        await _feed(session)

        started = [e for e in events if isinstance(e, TranscriptionStartedEvent)][-1]
        nemo.push_completed("hello")
        await asyncio.sleep(0.5)

        failed = [e for e in events if isinstance(e, PronunciationFailedEvent)]
        assert len(failed) >= 1
        assert failed[-1].code == "invalid_audio"

        await service.close_session(session, "test_done")

    _run(scenario())
