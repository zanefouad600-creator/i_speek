"""Orchestrates one recording through NeMo ASR and Pronunciada assessment.

The two models answer different questions and must stay independent:

* NeMo transcribes what the learner actually said (no reference text).
* Pronunciada scores how well that audio matches a *known* reference text.

Pronunciada receives the original audio and the reference text; it never
receives NeMo timestamps or the NeMo transcript.
"""

from __future__ import annotations

import asyncio
import difflib
import re
import time

from app.core.config import Settings
from app.models.pronunciation.pronunciada import MODEL_NAME
from app.providers.nemo_asr import NemoASRClient, NemoTranscription
from app.schemas.pronunciation import PronunciationResponse
from app.schemas.speech_assessment import (
    AssessmentMetadata,
    NeMoASRResult,
    NeMoWordTimestamp,
    PronunciationResult,
    SpeechAssessmentResponse,
    TextComparison,
)
from app.services.pronunciation_service import (
    PronunciationInputError,
    PronunciationService,
)
from app.utils.audio_utils import AudioValidationError, validate_wav

_WORD_RE = re.compile(r"[a-z0-9']+")


class SpeechAssessmentInputError(ValueError):
    """The uploaded audio or reference text is invalid."""


def _tokens(text: str) -> list[str]:
    return _WORD_RE.findall(text.lower())


def compare_text(reference: str, recognized: str | None) -> TextComparison:
    """Word-level comparison. ``recognized`` may be None when ASR failed."""
    reference_tokens = _tokens(reference)
    comparison = TextComparison(
        reference_text=reference,
        recognized_text=recognized,
        reference_words=len(reference_tokens),
    )
    if recognized is None:
        comparison.error = "ASR transcript is unavailable."
        return comparison

    recognized_tokens = _tokens(recognized)
    comparison.recognized_words = len(recognized_tokens)
    matcher = difflib.SequenceMatcher(None, reference_tokens, recognized_tokens)
    comparison.similarity = round(matcher.ratio(), 4)

    matched = 0
    missing: list[str] = []
    extra: list[str] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            matched += i2 - i1
        else:
            missing.extend(reference_tokens[i1:i2])
            extra.extend(recognized_tokens[j1:j2])
    comparison.matched_words = matched
    comparison.missing_words = missing
    comparison.extra_words = extra
    return comparison


class SpeechAssessmentService:
    """Runs both models for the same audio and returns one honest response."""

    def __init__(
        self,
        nemo_client: NemoASRClient,
        pronunciation_service: PronunciationService,
        settings: Settings,
    ) -> None:
        self._nemo = nemo_client
        self._pronunciation = pronunciation_service
        self._settings = settings

    async def assess(
        self,
        audio: bytes,
        reference_text: str,
        language: str | None = None,
        strictness: float | None = None,
    ) -> SpeechAssessmentResponse:
        started = time.perf_counter()
        text = (reference_text or "").strip()
        if not text:
            raise SpeechAssessmentInputError("reference_text must not be empty.")

        try:
            info = validate_wav(
                audio,
                max_bytes=self._settings.audio_max_bytes,
                min_seconds=self._settings.audio_min_seconds,
                max_seconds=self._settings.audio_max_seconds,
                min_sample_rate=self._settings.audio_min_sample_rate,
            )
        except AudioValidationError as exc:
            raise SpeechAssessmentInputError(str(exc)) from exc

        # Both calls are independent and CPU-bound in separate executors/loops,
        # so run them concurrently and preserve each result independently.
        asr_result, pronunciation_result = await asyncio.gather(
            self._run_asr(audio),
            self._run_pronunciation(audio, text, language, strictness),
        )

        recognized = asr_result.transcript if asr_result.status == "completed" else None
        comparison = compare_text(text, recognized)
        if asr_result.status != "completed" and asr_result.error:
            comparison.error = asr_result.error

        if asr_result.status == "completed" and pronunciation_result.status == "completed":
            overall = "completed"
        elif asr_result.status == "failed" and pronunciation_result.status == "failed":
            overall = "failed"
        else:
            overall = "partial"

        total_ms = round((time.perf_counter() - started) * 1000, 1)
        metadata = AssessmentMetadata(
            asr_model=asr_result.model or self._settings.nemo_asr_model,
            pronunciation_model=MODEL_NAME,
            device=self._settings.pronunciation_device,
            sample_rate=info.sample_rate,
            duration_seconds=info.duration,
            total_latency_ms=total_ms,
            asr_latency_ms=asr_result.latency_ms,
            pronunciation_latency_ms=pronunciation_result.latency_ms,
        )

        return SpeechAssessmentResponse(
            status=overall,
            reference_text=text,
            asr=asr_result,
            pronunciation=pronunciation_result,
            comparison=comparison,
            metadata=metadata,
        )

    # ------------------------------------------------------------ components
    async def _run_asr(self, audio: bytes) -> NeMoASRResult:
        try:
            transcript: NemoTranscription = await self._nemo.transcribe_wav(audio)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - surface the real error
            return NeMoASRResult(status="failed", error=f"{type(exc).__name__}: {exc}")

        return NeMoASRResult(
            status="completed",
            transcript=transcript.transcript,
            partial_events_count=transcript.delta_events,
            partial_transcripts=transcript.partials,
            word_timestamps=[
                NeMoWordTimestamp(text=w.text, start=w.start, end=w.end)
                for w in transcript.words
            ],
            latency_ms=round(transcript.latency_ms, 1),
            connect_ms=round(transcript.connect_ms, 1),
            audio_seconds=transcript.audio_seconds,
            model=transcript.model,
            sample_rate=transcript.sample_rate,
            commit_acknowledged=transcript.commit_acknowledged,
            commit_sent=transcript.commit_sent,
            event_types=transcript.event_types,
            session_created=transcript.session_created,
            session_updated=transcript.session_updated,
            raw_completed_event=transcript.raw_completed_event,
        )

    async def _run_pronunciation(
        self,
        audio: bytes,
        reference_text: str,
        language: str | None,
        strictness: float | None,
    ) -> PronunciationResult:
        started = time.perf_counter()
        try:
            result: PronunciationResponse = await self._pronunciation.assess_async(
                audio, reference_text, language, strictness
            )
        except asyncio.CancelledError:
            raise
        except PronunciationInputError as exc:
            return PronunciationResult(
                status="failed",
                latency_ms=round((time.perf_counter() - started) * 1000, 1),
                error=f"Invalid input: {exc}",
            )
        except Exception as exc:  # noqa: BLE001 - surface the real error
            return PronunciationResult(
                status="failed",
                latency_ms=round((time.perf_counter() - started) * 1000, 1),
                error=f"{type(exc).__name__}: {exc}",
            )

        return PronunciationResult(
            status="completed",
            result=result,
            latency_ms=round((time.perf_counter() - started) * 1000, 1),
        )
