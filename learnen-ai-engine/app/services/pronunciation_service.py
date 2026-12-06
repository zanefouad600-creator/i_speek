from __future__ import annotations

import asyncio
import time

from app.core.config import Settings
from app.models.pronunciation.pronunciada import MODEL_NAME
from app.models.pronunciation.pronunciation_manager import (
    PronunciationManager,
    UnsupportedLanguageError,
)
from app.schemas.pronunciation import ProcessingMetadata, PronunciationResponse
from app.utils.audio_utils import AudioValidationError, validate_wav


class PronunciationInputError(ValueError):
    """مدخلات الطلب غير صالحة (نص / صوت / لغة)."""


class PronunciationService:
    """ينسّق: تحقق → الحصول على النموذج → التقييم → تجهيز النتيجة."""

    def __init__(self, manager: PronunciationManager, settings: Settings) -> None:
        self._manager = manager
        self._settings = settings

    def assess(
        self,
        audio: bytes,
        reference_text: str,
        language: str | None = None,
        strictness: float | None = None,
    ) -> PronunciationResponse:
        s = self._settings

        text = (reference_text or "").strip()
        if not text:
            raise PronunciationInputError("reference_text must not be empty.")
        if len(text) > s.pronunciation_max_text_chars:
            raise PronunciationInputError(
                f"reference_text is longer than {s.pronunciation_max_text_chars} characters."
            )

        try:
            info = validate_wav(
                audio,
                max_bytes=s.audio_max_bytes,
                min_seconds=s.audio_min_seconds,
                max_seconds=s.audio_max_seconds,
                min_sample_rate=s.audio_min_sample_rate,
            )
            lang = self._manager.normalize_language(language)
        except (AudioValidationError, UnsupportedLanguageError) as exc:
            raise PronunciationInputError(str(exc)) from exc

        adapter = self._manager.get(lang)  # Lazy: يحمّل عند أول طلب (قد يرفع PronunciationModelError)

        t0 = time.perf_counter()
        try:
            raw = adapter.assess(audio, text, strictness)
        except ValueError as exc:  # مثل: لا أصوات قابلة للتقييم في النص
            raise PronunciationInputError(str(exc)) from exc
        processing_ms = round((time.perf_counter() - t0) * 1000, 1)

        timing = raw.pop("timing_ms", {})
        return PronunciationResponse(
            **raw,
            metadata=ProcessingMetadata(
                model=MODEL_NAME,
                precision=getattr(adapter, "precision", None),
                language=lang,
                audio_duration=info.duration,
                audio_sample_rate=info.sample_rate,
                audio_channels=info.channels,
                processing_ms=processing_ms,
                timing_ms=timing,
            ),
        )

    async def assess_async(
        self,
        audio: bytes,
        reference_text: str,
        language: str | None = None,
        strictness: float | None = None,
    ) -> PronunciationResponse:
        return await asyncio.to_thread(
            self.assess, audio, reference_text, language, strictness
        )
