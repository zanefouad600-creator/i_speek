"""Reusable real-time speech assessment engine.

This module is deliberately independent from the browser demo:

* :class:`StreamingSpeechService` owns the bounded session registry.
* :class:`StreamingSession` owns one NeMo realtime socket, local endpointing,
  event fan-out, and a bounded Pronunciada assessment queue.

A caller only has to forward PCM16 frames and await emitted Pydantic events.
The mobile application can therefore reuse the same backend endpoint later
without any change to this code.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

from pydantic import BaseModel

from app.core.audio import pcm16le_to_wav_bytes
from app.core.config import Settings
from app.providers.nemo_asr import (
    COMPLETED_EVENT,
    DELTA_EVENT,
    NemoASRError,
    NemoASRTimeout,
    NemoRealtimeSession,
    extract_transcript,
    extract_words,
)
from app.schemas.speech_assessment import NeMoWordTimestamp
from app.schemas.streaming_speech import (
    PronunciationCompletedEvent,
    PronunciationFailedEvent,
    PronunciationProcessingEvent,
    PronunciationSkippedEvent,
    ReferenceUpdatedEvent,
    PongEvent,
    SessionErrorEvent,
    SessionReadyEvent,
    SessionStartedEvent,
    StreamAudioFormat,
    StreamLimits,
    TranscriptionCompletedEvent,
    TranscriptionDeltaEvent,
    TranscriptionFailedEvent,
    TranscriptionStartedEvent,
)
from app.services.audio_buffer_service import (
    AudioFrameError,
    SegmentationConfig,
    UtteranceEnd,
    UtteranceSegmenter,
    UtteranceStart,
)
from app.services.pronunciation_service import (
    PronunciationInputError,
    PronunciationService,
)
from app.services.utterance_manager import (
    PendingLimitError,
    PendingUtterance,
    UtteranceManager,
)

logger = logging.getLogger(__name__)

EmitFn = Callable[[BaseModel], Awaitable[None]]
NemoFactory = Callable[[Settings, str, int], NemoRealtimeSession]


class StreamingError(RuntimeError):
    """Base class for streaming configuration/lifecycle errors."""


class StreamingDisabledError(StreamingError):
    """Streaming is turned off in configuration."""


class StreamingCapacityError(StreamingError):
    """The maximum number of concurrent streaming sessions is reached."""


class StreamConfigError(StreamingError):
    """The client sent an unsupported session configuration."""


class StreamingSessionClosed(StreamingError):
    """The session ended and cannot accept more audio."""


class SessionLifetimeExceeded(StreamingError):
    """The client kept the session open for longer than the configured limit."""


@dataclass(frozen=True)
class StreamConfig:
    sample_rate: int = 16000
    frame_ms: int = 100
    language: str = "en"
    reference_text: str | None = None
    strictness: float | None = None


@dataclass(frozen=True)
class AssessmentJob:
    utterance_id: str
    pcm: bytes
    reference_text: str
    strictness: float | None


def _clean_reference(text: str | None) -> str | None:
    if text is None:
        return None
    stripped = text.strip()
    return stripped or None


def default_nemo_factory(
    settings: Settings, language: str, sample_rate: int
) -> NemoRealtimeSession:
    return NemoRealtimeSession(
        settings.nemo_ws_url,
        sample_rate=sample_rate,
        language=language,
        word_timestamps=True,
        connect_timeout_seconds=settings.nemo_connect_timeout_seconds,
    )


class StreamingSpeechService:
    """Bounded registry that creates and tears down streaming sessions."""

    def __init__(
        self,
        settings: Settings,
        pronunciation_service: PronunciationService,
        nemo_factory: NemoFactory | None = None,
    ) -> None:
        self.settings = settings
        self._pronunciation = pronunciation_service
        self._nemo_factory = nemo_factory or default_nemo_factory
        self._sessions: dict[str, StreamingSession] = {}
        self._lock = asyncio.Lock()

    @property
    def active_sessions(self) -> int:
        return len(self._sessions)

    def validate_config(self, config: StreamConfig) -> StreamConfig:
        s = self.settings
        if not s.streaming_enabled:
            raise StreamingDisabledError("Real-time speech streaming is disabled.")
        if config.sample_rate != s.nemo_sample_rate:
            raise StreamConfigError(
                f"Only {s.nemo_sample_rate} Hz PCM16 input is supported."
            )
        if config.frame_ms < 10 or config.frame_ms > 1000:
            raise StreamConfigError("frame_ms must be between 10 and 1000.")
        language = (config.language or "").strip() or "en"
        if len(language) > 16:
            raise StreamConfigError("language is too long.")
        reference = _clean_reference(config.reference_text)
        if reference is not None and len(reference) > s.pronunciation_max_text_chars:
            raise StreamConfigError(
                "reference_text is longer than "
                f"{s.pronunciation_max_text_chars} characters."
            )
        return StreamConfig(
            sample_rate=config.sample_rate,
            frame_ms=config.frame_ms,
            language=language,
            reference_text=reference,
            strictness=config.strictness,
        )

    def limits(self) -> StreamLimits:
        s = self.settings
        return StreamLimits(
            max_sessions=s.streaming_max_sessions,
            max_session_seconds=s.streaming_max_session_seconds,
            max_utterance_seconds=s.streaming_max_utterance_ms / 1000,
            silence_ms=s.streaming_silence_ms,
            pre_roll_ms=s.streaming_pre_roll_ms,
            post_roll_ms=s.streaming_post_roll_ms,
            min_utterance_ms=s.streaming_min_utterance_ms,
            max_frame_bytes=s.streaming_max_frame_bytes,
        )

    async def open_session(self, config: StreamConfig, emit: EmitFn) -> "StreamingSession":
        config = self.validate_config(config)
        async with self._lock:
            if len(self._sessions) >= self.settings.streaming_max_sessions:
                raise StreamingCapacityError(
                    "The maximum number of concurrent speech streams is reached."
                )
            session_id = f"s-{uuid.uuid4().hex[:12]}"
            session = StreamingSession(
                session_id=session_id,
                config=config,
                settings=self.settings,
                pronunciation_service=self._pronunciation,
                emit=emit,
                nemo=self._nemo_factory(
                    self.settings, config.language, config.sample_rate
                ),
            )
            self._sessions[session_id] = session
            try:
                await emit(
                    SessionStartedEvent(
                        session_id=session_id,
                        audio=StreamAudioFormat(
                            sample_rate=config.sample_rate,
                            frame_ms=config.frame_ms,
                        ),
                        limits=self.limits(),
                    )
                )
                await session.start()
            except Exception:
                self._sessions.pop(session_id, None)
                await session.close("start_failed")
                raise
            return session

    async def close_session(self, session: "StreamingSession", reason: str) -> None:
        async with self._lock:
            self._sessions.pop(session.session_id, None)
        await session.close(reason)

    async def shutdown(self) -> None:
        async with self._lock:
            sessions = list(self._sessions.values())
            self._sessions.clear()
        await asyncio.gather(
            *(session.close("server_shutdown") for session in sessions),
            return_exceptions=True,
        )


class StreamingSession:
    """One live microphone stream: NeMo in, segment boundaries, assessments out."""

    def __init__(
        self,
        *,
        session_id: str,
        config: StreamConfig,
        settings: Settings,
        pronunciation_service: PronunciationService,
        emit: EmitFn,
        nemo: NemoRealtimeSession,
    ) -> None:
        self.session_id = session_id
        self.config = config
        self._settings = settings
        self._pronunciation = pronunciation_service
        self._emit_fn = emit
        self._nemo = nemo

        self._segmenter = UtteranceSegmenter(
            SegmentationConfig.from_settings(settings), id_prefix=session_id
        )
        self._pending = UtteranceManager(settings.streaming_max_pending_finals)
        self._assessment_queue: asyncio.Queue[AssessmentJob] = asyncio.Queue(
            maxsize=settings.streaming_assessment_queue_size
        )
        self._reference_text = config.reference_text
        self._closed = False
        self._started_at = time.monotonic()
        self._stopped = asyncio.Event()
        self.fatal_error: tuple[str, str] | None = None
        self._reader_task: asyncio.Task[None] | None = None
        self._workers: list[asyncio.Task[None]] = []
        self._client_gone = False

        # Lightweight counters exposed for logs and tests.
        self.frames_received = 0
        self.bytes_received = 0
        self.utterances_committed = 0
        self.utterances_assessed = 0

    # ------------------------------------------------------------------ lifecycle
    @property
    def closed(self) -> bool:
        return self._closed

    @property
    def reference_text(self) -> str | None:
        return self._reference_text

    async def start(self) -> None:
        await self._nemo.connect()
        self._workers = [
            asyncio.create_task(
                self._assessment_worker(index),
                name=f"{self.session_id}-assessment-{index}",
            )
            for index in range(max(1, self._settings.streaming_assessment_concurrency))
        ]
        self._reader_task = asyncio.create_task(
            self._read_nemo_events(), name=f"{self.session_id}-nemo-reader"
        )
        await self._emit(
            SessionReadyEvent(
                session_id=self.session_id,
                nemo_model=self._nemo.model,
                nemo_sample_rate=self._nemo.sample_rate,
                language=self.config.language,
                reference_text=self._reference_text,
            )
        )

    async def wait_stopped(self) -> tuple[str, str] | None:
        """Wake the API receive loop when the session ends or fails fatally."""
        await self._stopped.wait()
        return self.fatal_error

    async def fail(self, code: str, message: str) -> None:
        """Public hook for transport errors detected outside the NeMo reader."""
        await self._fail(code, message)

    async def close(self, reason: str) -> None:
        if self._closed:
            return
        self._closed = True
        tasks: list[asyncio.Task[Any]] = []
        if self._reader_task is not None:
            tasks.append(self._reader_task)
            self._reader_task = None
        tasks.extend(self._workers)
        self._workers.clear()
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await self._nemo.close()
        # Drop every byte that was still waiting: audio never outlives a session.
        self._pending.drain()
        while True:
            try:
                self._assessment_queue.get_nowait()
            except asyncio.QueueEmpty:
                break
        self._stopped.set()

    # ------------------------------------------------------------------- inbound
    def set_reference(self, text: str | None) -> str | None:
        reference = _clean_reference(text)
        if reference is not None and len(reference) > self._settings.pronunciation_max_text_chars:
            raise StreamConfigError(
                "reference_text is longer than "
                f"{self._settings.pronunciation_max_text_chars} characters."
            )
        self._reference_text = reference
        return reference

    async def update_reference(self, text: str | None) -> str | None:
        reference = self.set_reference(text)
        await self._emit(
            ReferenceUpdatedEvent(
                session_id=self.session_id,
                reference_text=reference,
                applies_to="next",
            )
        )
        return reference

    async def ping(self) -> None:
        await self._emit(PongEvent(session_id=self.session_id))

    async def feed_audio(self, pcm: bytes) -> None:
        """Forward one client frame to NeMo and run local endpointing on it."""
        if self._closed:
            raise StreamingSessionClosed("The streaming session is closed.")
        if not pcm:
            return
        if len(pcm) % 2:
            raise AudioFrameError("PCM16 frames must contain an even number of bytes.")
        if len(pcm) > self._settings.streaming_max_frame_bytes:
            raise AudioFrameError(
                f"Frame is larger than {self._settings.streaming_max_frame_bytes} bytes."
            )
        if self._elapsed_seconds() > self._settings.streaming_max_session_seconds:
            raise SessionLifetimeExceeded(
                "The streaming session exceeded its maximum lifetime."
            )

        self.frames_received += 1
        self.bytes_received += len(pcm)

        # NeMo sees the stream exactly as it arrives, not at utterance boundaries.
        await self._nemo.send_audio(pcm)

        for event in self._segmenter.process(pcm):
            if isinstance(event, UtteranceStart):
                await self._emit(
                    TranscriptionStartedEvent(
                        session_id=self.session_id,
                        utterance_id=event.utterance_id,
                    )
                )
            else:
                await self._on_utterance_end(event)

    async def _on_utterance_end(self, event: UtteranceEnd) -> None:
        utterance = PendingUtterance(
            utterance_id=event.utterance_id,
            pcm=event.pcm,
            reference_text=self._reference_text,
            duration_seconds=event.duration_seconds,
            speech_seconds=event.speech_seconds,
        )
        try:
            self._pending.add(utterance)
        except PendingLimitError as exc:
            raise StreamingError(str(exc)) from exc
        try:
            await self._nemo.commit()
        except Exception:
            self._pending.remove(event.utterance_id)
            raise
        self.utterances_committed += 1

    # ------------------------------------------------------------------ NeMo loop
    async def _read_nemo_events(self) -> None:
        try:
            while not self._closed:
                timeout = (
                    self._settings.streaming_final_timeout_seconds
                    if len(self._pending)
                    else None
                )
                event = await self._nemo.recv_event(timeout)
                await self._handle_nemo_event(event)
        except asyncio.CancelledError:
            raise
        except NemoASRTimeout:
            await self._fail(
                "nemo_final_timeout",
                "NeMo did not deliver a transcript within the configured timeout.",
            )
        except NemoASRError as exc:
            await self._fail("nemo_error", str(exc))
        except Exception as exc:  # noqa: BLE001 - report, never crash silently
            logger.exception("Unexpected NeMo streaming failure.")
            await self._fail("nemo_internal_error", f"{type(exc).__name__}: {exc}")

    async def _handle_nemo_event(self, event: dict[str, Any]) -> None:
        event_type = str(event.get("type", ""))
        if event_type == DELTA_EVENT:
            pending = self._pending.peek_next()
            if pending is None:
                return
            delta = extract_transcript(event)
            if delta:
                pending.delta_events += 1
                pending.partial_text = _join_partial(pending.partial_text, delta)
            await self._emit(
                TranscriptionDeltaEvent(
                    session_id=self.session_id,
                    utterance_id=pending.utterance_id,
                    delta=delta,
                    text=pending.partial_text,
                    audio_seconds=pending.duration_seconds,
                )
            )
            return

        if event_type == "input_audio_buffer.committed":
            return

        if event_type == "input_audio_buffer.cleared":
            await self._fail(
                "nemo_buffer_cleared",
                "NeMo cleared its audio buffer before producing a transcript.",
            )
            return

        if event_type != COMPLETED_EVENT:
            return

        pending = self._pending.pop_next()
        if pending is None:
            logger.warning("NeMo final arrived with no pending utterance; ignoring.")
            return

        transcript = extract_transcript(event)
        words = [
            NeMoWordTimestamp(text=word.text, start=word.start, end=word.end)
            for word in extract_words(event)
        ]
        await self._emit(
            TranscriptionCompletedEvent(
                session_id=self.session_id,
                utterance_id=pending.utterance_id,
                text=transcript,
                words=words,
                audio_seconds=pending.duration_seconds,
                reference_text=pending.reference_text,
            )
        )
        await self._dispatch_assessment(pending)

    async def _dispatch_assessment(self, utterance: PendingUtterance) -> None:
        reference = _clean_reference(utterance.reference_text)
        if reference is None:
            await self._emit(
                PronunciationSkippedEvent(
                    session_id=self.session_id,
                    utterance_id=utterance.utterance_id,
                    code="no_reference_text",
                    reason="Send a reference text to receive a pronunciation score.",
                )
            )
            return
        if utterance.speech_seconds * 1000 < self._settings.streaming_min_utterance_ms:
            await self._emit(
                PronunciationSkippedEvent(
                    session_id=self.session_id,
                    utterance_id=utterance.utterance_id,
                    code="utterance_too_short",
                    reason="The detected speech is shorter than the minimum utterance.",
                )
            )
            return

        job = AssessmentJob(
            utterance_id=utterance.utterance_id,
            pcm=utterance.pcm,
            reference_text=reference,
            strictness=self.config.strictness,
        )
        try:
            self._assessment_queue.put_nowait(job)
        except asyncio.QueueFull:
            await self._emit(
                PronunciationSkippedEvent(
                    session_id=self.session_id,
                    utterance_id=utterance.utterance_id,
                    code="assessment_queue_full",
                    reason="The pronunciation queue is full; audio was discarded.",
                )
            )

    # ---------------------------------------------------------- assessment queue
    async def _assessment_worker(self, index: int) -> None:
        while not self._closed:
            job = await self._assessment_queue.get()
            try:
                await self._assess(job)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - a failure must not kill NeMo
                logger.exception("Unexpected assessment worker failure.")
            finally:
                self._assessment_queue.task_done()

    async def _assess(self, job: AssessmentJob) -> None:
        await self._emit(
            PronunciationProcessingEvent(
                session_id=self.session_id, utterance_id=job.utterance_id
            )
        )
        try:
            wav = pcm16le_to_wav_bytes(job.pcm, self.config.sample_rate)
            result = await asyncio.wait_for(
                self._pronunciation.assess_async(
                    wav,
                    job.reference_text,
                    self.config.language,
                    job.strictness,
                ),
                timeout=self._settings.streaming_assessment_timeout_seconds,
            )
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            await self._emit(
                PronunciationFailedEvent(
                    session_id=self.session_id,
                    utterance_id=job.utterance_id,
                    code="pronunciation_timeout",
                    error="Pronunciation assessment timed out.",
                )
            )
            return
        except PronunciationInputError as exc:
            await self._emit(
                PronunciationFailedEvent(
                    session_id=self.session_id,
                    utterance_id=job.utterance_id,
                    code="invalid_audio",
                    error=str(exc),
                )
            )
            return
        except Exception as exc:  # noqa: BLE001 - report without killing the stream
            await self._emit(
                PronunciationFailedEvent(
                    session_id=self.session_id,
                    utterance_id=job.utterance_id,
                    code="pronunciation_error",
                    error=f"{type(exc).__name__}: {exc}",
                )
            )
            return

        self.utterances_assessed += 1
        await self._emit(
            PronunciationCompletedEvent(
                session_id=self.session_id,
                utterance_id=job.utterance_id,
                reference_text=job.reference_text,
                result=result.model_dump(mode="json"),
            )
        )

    # -------------------------------------------------------------------- helpers
    def _elapsed_seconds(self) -> float:
        return time.monotonic() - self._started_at

    async def _emit(self, event: BaseModel) -> None:
        if self._client_gone:
            return
        try:
            await self._emit_fn(event)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the client vanished; stop writing
            self._client_gone = True
            self._stopped.set()

    async def _fail(self, code: str, message: str) -> None:
        if self._closed or self.fatal_error is not None:
            return
        self.fatal_error = (code, message)
        await self._emit(
            SessionErrorEvent(
                session_id=self.session_id,
                code=code,
                message=message,
                fatal=True,
            )
        )
        pending = self._pending.peek_next()
        if pending is not None:
            await self._emit(
                TranscriptionFailedEvent(
                    session_id=self.session_id,
                    utterance_id=pending.utterance_id,
                    code=code,
                    error=message,
                )
            )
        self._stopped.set()


def _join_partial(existing: str, delta: str) -> str:
    """Join NeMo delta pieces without doubling whitespace."""
    if not existing:
        return delta.strip() if delta.strip() else delta
    if delta[:1].isspace() or existing.endswith((" ", "\n")):
        return (existing + delta).strip()
    return f"{existing} {delta}".strip()
