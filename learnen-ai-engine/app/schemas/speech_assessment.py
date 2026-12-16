"""Unified ASR + pronunciation assessment contract."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.schemas.pronunciation import PronunciationResponse

ComponentStatus = Literal["completed", "failed", "skipped"]
OverallStatus = Literal["completed", "partial", "failed"]


class NeMoWordTimestamp(BaseModel):
    text: str
    start: float | None = None
    end: float | None = None


class NeMoASRResult(BaseModel):
    status: ComponentStatus
    transcript: str | None = None
    partial_events_count: int = 0
    partial_transcripts: list[str] = Field(default_factory=list)
    word_timestamps: list[NeMoWordTimestamp] = Field(default_factory=list)
    latency_ms: float | None = None
    connect_ms: float | None = None
    audio_seconds: float | None = None
    model: str | None = None
    sample_rate: int | None = None
    commit_acknowledged: bool = False
    commit_sent: bool = False
    event_types: list[str] = Field(default_factory=list)
    session_created: dict[str, Any] | None = None
    session_updated: dict[str, Any] | None = None
    raw_completed_event: dict[str, Any] | None = None
    error: str | None = None


class PronunciationResult(BaseModel):
    status: ComponentStatus
    result: PronunciationResponse | None = None
    latency_ms: float | None = None
    error: str | None = None


class TextComparison(BaseModel):
    reference_text: str
    recognized_text: str | None = None
    similarity: float | None = None
    reference_words: int = 0
    recognized_words: int = 0
    matched_words: int = 0
    missing_words: list[str] = Field(default_factory=list)
    extra_words: list[str] = Field(default_factory=list)
    error: str | None = None


class AssessmentMetadata(BaseModel):
    asr_model: str | None = None
    pronunciation_model: str
    device: str
    sample_rate: int
    duration_seconds: float
    total_latency_ms: float
    asr_latency_ms: float | None = None
    pronunciation_latency_ms: float | None = None


class SpeechAssessmentResponse(BaseModel):
    status: OverallStatus
    reference_text: str
    asr: NeMoASRResult
    pronunciation: PronunciationResult
    comparison: TextComparison
    metadata: AssessmentMetadata
