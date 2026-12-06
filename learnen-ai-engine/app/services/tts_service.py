from __future__ import annotations

from typing import Any

import numpy as np

from app.models.tts.kokoro import KokoroEngine


class TTSService:
    """Service layer wrapper around a TTS engine."""

    def __init__(self, engine: KokoroEngine) -> None:
        self._engine = engine

    @property
    def is_ready(self) -> bool:
        return self._engine.is_ready

    @property
    def sample_rate(self) -> int:
        return self._engine.sample_rate

    def synthesize(
        self,
        text: str,
        voice: str | None = None,
        speed: float | None = None,
    ) -> np.ndarray:
        return self._engine.synthesize(text=text, voice=voice, speed=speed)

    def close(self) -> None:
        close = getattr(self._engine, "close", None)
        if callable(close):
            close()
