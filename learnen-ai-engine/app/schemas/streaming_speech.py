"""Pydantic contract for the real-time streaming speech WebSocket."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.schemas.speech_assessment import NeMoWordTimestamp


# ------------------------------------------------------------------ client -> server
class StreamSessionConfig(BaseModel):
    """First control message. Audio must not be sent before this is accepted."""

    sample_rate: int = 16000
    format: Literal["pcm16le"] = "pcm16le"
    channels: int = 1
    frame_ms: int = 100
    language: str = "en"
    reference_text: str | None = None
    strictness: float | None = Field(default=None, ge=0.0, le=1.0)


class ReferenceUpdate(BaseModel):
    """Change the reference text used for the current or next utterance."""

    type: Literal["reference.update"]
    reference_text: str = ""


class PingMessage(BaseModel):
    type: Literal["ping"]


class CloseMessage(BaseModel):
    type: Literal["session.close"]
    reason: str = "client_closed"


# ------------------------------------------------------------------ server -> client
class StreamAudioFormat(BaseModel):
    format: Literal["pcm16le"] = "pcm16le"
    sample_rate: int = 16000
    channels: int = 1
    frame_ms: int = 100


class StreamLimits(BaseModel):
    max_sessions: int
    max_session_seconds: float
    max_utterance_seconds: float
    silence_ms: int
    pre_roll_ms: int
    post_roll_ms: int
    min_utterance_ms: int
    max_frame_bytes: int


class SessionStartedEvent(BaseModel):
    type: Literal["session.started"] = "session.started"
    session_id: str
    audio: StreamAudioFormat
    limits: StreamLimits
    assessment_requires_reference_text: bool = True


class SessionReadyEvent(BaseModel):
    type: Literal["session.ready"] = "session.ready"
    session_id: str
    nemo_model: str | None = None
    nemo_sample_rate: int = 16000
    language: str
    reference_text: str | None = None


class TranscriptionStartedEvent(BaseModel):
    type: Literal["transcription.started"] = "transcription.started"
    session_id: str
    utterance_id: str


class TranscriptionDeltaEvent(BaseModel):
    type: Literal["transcription.delta"] = "transcription.delta"
    session_id: str
    utterance_id: str
    delta: str
    text: str
    audio_seconds: float


class TranscriptionCompletedEvent(BaseModel):
    type: Literal["transcription.completed"] = "transcription.completed"
    session_id: str
    utterance_id: str
    text: str
    words: list[NeMoWordTimestamp] = Field(default_factory=list)
    audio_seconds: float
    reference_text: str | None = None


class TranscriptionFailedEvent(BaseModel):
    type: Literal["transcription.failed"] = "transcription.failed"
    session_id: str
    utterance_id: str
    code: str
    error: str


class PronunciationProcessingEvent(BaseModel):
    type: Literal["pronunciation.processing"] = "pronunciation.processing"
    session_id: str
    utterance_id: str


class PronunciationCompletedEvent(BaseModel):
    type: Literal["pronunciation.completed"] = "pronunciation.completed"
    session_id: str
    utterance_id: str
    reference_text: str
    result: dict[str, Any]


class PronunciationFailedEvent(BaseModel):
    type: Literal["pronunciation.failed"] = "pronunciation.failed"
    session_id: str
    utterance_id: str
    code: str
    error: str


class PronunciationSkippedEvent(BaseModel):
    type: Literal["pronunciation.skipped"] = "pronunciation.skipped"
    session_id: str
    utterance_id: str
    code: str
    reason: str


class SessionErrorEvent(BaseModel):
    type: Literal["session.error"] = "session.error"
    session_id: str
    code: str
    message: str
    fatal: bool = True


class SessionEndedEvent(BaseModel):
    type: Literal["session.ended"] = "session.ended"
    session_id: str
    reason: str


class ReferenceUpdatedEvent(BaseModel):
    type: Literal["reference.updated"] = "reference.updated"
    session_id: str
    reference_text: str | None = None
    applies_to: Literal["active", "next"] = "next"


class PongEvent(BaseModel):
    type: Literal["pong"] = "pong"
    session_id: str = ""
