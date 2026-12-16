"""Tests for the unified ASR + pronunciation orchestrator (mocked models)."""

from __future__ import annotations

import asyncio

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.core.audio import to_wav_bytes
from app.core.config import Settings
from app.main import app
from app.providers.nemo_asr import NemoTranscription, NemoWord
from app.schemas.pronunciation import (
    PhoneAssessment,
    ProcessingMetadata,
    PronunciationResponse,
    SentenceAssessment,
    WordAssessment,
)
from app.services.pronunciation_service import PronunciationInputError
from app.services.speech_assessment_service import (
    SpeechAssessmentInputError,
    SpeechAssessmentService,
    compare_text,
)


def wav(seconds: float = 1.0) -> bytes:
    return to_wav_bytes(np.zeros(int(seconds * 16000), dtype=np.float32), 16000)


def _pron_response(text: str) -> PronunciationResponse:
    return PronunciationResponse(
        language="en",
        reference_text=text,
        sentence=SentenceAssessment(
            prob=0.85,
            score=85.0,
            strictness=0.5,
            fluency=0.8,
            completeness=1.0,
            nativeness=0.4,
            scores={"accuracy": 0.8},
        ),
        words=[
            WordAssessment(
                text="hello",
                prob=0.9,
                score=90.0,
                start=0.0,
                end=0.4,
                phones=[
                    PhoneAssessment(ipa="h", prob=0.9, start=0.0, end=0.1)
                ],
            )
        ],
        coaching=[],
        warnings=[],
        audio_quality=None,
        metadata=ProcessingMetadata(
            model="zipa-small-crctc-500k",
            precision="q4",
            language="en",
            audio_duration=1.0,
            audio_sample_rate=16000,
            audio_channels=1,
            processing_ms=12.0,
            timing_ms={"model": 10.0},
        ),
    )


class FakeNemo:
    def __init__(self, transcript: str = "hello world", error: Exception | None = None):
        self._transcript = transcript
        self._error = error

    async def transcribe_wav(self, audio: bytes) -> NemoTranscription:
        if self._error:
            raise self._error
        return NemoTranscription(
            transcript=self._transcript,
            words=[
                NemoWord("hello", 0.0, 0.4),
                NemoWord("world", 0.5, 0.9),
            ],
            partials=["hello"],
            delta_events=1,
            latency_ms=123.4,
            connect_ms=5.0,
            audio_seconds=1.0,
            model="fake-nemo",
            sample_rate=16000,
            session_created={"type": "session.created"},
            session_updated={"type": "session.updated"},
            event_types=["input_audio_buffer.committed"],
            commit_acknowledged=True,
            commit_sent=True,
            raw_completed_event={"type": "completed", "transcript": self._transcript},
        )


class FakePronunciation:
    def __init__(self, text: str = "hello world", error: Exception | None = None):
        self._text = text
        self._error = error

    async def assess_async(self, audio, reference_text, language=None, strictness=None):
        if self._error:
            raise self._error
        return _pron_response(reference_text or self._text)


def service(nemo, pron) -> SpeechAssessmentService:
    return SpeechAssessmentService(nemo, pron, Settings())


def test_compare_text_reports_differences():
    result = compare_text("the student is learning", "the student learning english")
    assert result.reference_words == 4
    assert result.recognized_words == 4
    assert "is" in result.missing_words
    assert "english" in result.extra_words
    assert 0.0 < result.similarity < 1.0


def test_assess_success_keeps_three_distinct_outputs():
    response = asyncio.run(
        service(FakeNemo(), FakePronunciation()).assess(wav(), "hello world")
    )
    assert response.status == "completed"
    assert response.asr.status == "completed"
    assert response.asr.transcript == "hello world"
    assert response.asr.partial_events_count == 1
    assert len(response.asr.word_timestamps) == 2
    assert response.pronunciation.status == "completed"
    assert response.pronunciation.result.sentence.score == 85.0
    assert response.comparison.similarity == 1.0
    assert response.metadata.asr_model == "fake-nemo"
    assert response.metadata.pronunciation_model == "zipa-small-crctc-500k"


def test_assess_partial_when_pronunciation_fails():
    response = asyncio.run(
        service(
            FakeNemo(), FakePronunciation(error=RuntimeError("model exploded"))
        ).assess(wav(), "hello world")
    )
    assert response.status == "partial"
    assert response.asr.status == "completed"
    assert response.pronunciation.status == "failed"
    assert "model exploded" in response.pronunciation.error
    assert response.pronunciation.result is None
    assert response.comparison.similarity == 1.0


def test_assess_partial_when_asr_fails():
    response = asyncio.run(
        service(
            FakeNemo(error=RuntimeError("socket closed")), FakePronunciation()
        ).assess(wav(), "hello world")
    )
    assert response.status == "partial"
    assert response.asr.status == "failed"
    assert "socket closed" in response.asr.error
    assert response.pronunciation.status == "completed"
    assert response.comparison.recognized_text is None
    assert response.comparison.error == response.asr.error


def test_assess_failed_when_both_fail():
    response = asyncio.run(
        service(
            FakeNemo(error=RuntimeError("asr down")),
            FakePronunciation(error=RuntimeError("pron down")),
        ).assess(wav(), "hello world")
    )
    assert response.status == "failed"
    assert response.asr.status == "failed"
    assert response.pronunciation.status == "failed"


def test_assess_rejects_empty_reference_text():
    with pytest.raises(SpeechAssessmentInputError):
        asyncio.run(
            service(FakeNemo(), FakePronunciation()).assess(wav(), "   ")
        )


def test_assess_rejects_non_wav_audio():
    with pytest.raises(SpeechAssessmentInputError):
        asyncio.run(
            service(FakeNemo(), FakePronunciation()).assess(b"not a wav", "hello")
        )


def test_pronunciation_input_error_is_preserved_as_failed_component():
    response = asyncio.run(
        service(
            FakeNemo(),
            FakePronunciation(error=PronunciationInputError("no scorable sounds")),
        ).assess(wav(), "hello world")
    )
    assert response.pronunciation.status == "failed"
    assert response.pronunciation.error.startswith("Invalid input:")


def test_api_rejects_invalid_audio_before_calling_models(monkeypatch):
    monkeypatch.delenv("AI_ENGINE_API_KEY", raising=False)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/speech/assess",
            files={"audio": ("clip.wav", b"not a wav", "audio/wav")},
            data={"reference_text": "hello world"},
        )
    assert response.status_code == 422


def test_api_rejects_blank_reference_text(monkeypatch):
    monkeypatch.delenv("AI_ENGINE_API_KEY", raising=False)
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/speech/assess",
            files={"audio": ("clip.wav", wav(), "audio/wav")},
            data={"reference_text": "   "},
        )
    assert response.status_code == 422
