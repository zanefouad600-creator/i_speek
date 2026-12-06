from __future__ import annotations

import logging
import re
import threading
from importlib import metadata
from typing import Any, Callable

from app.core.config import Settings
from app.models.pronunciation.pronunciada import (
    MODEL_NAME,
    PronunciadaAdapter,
    PronunciationModelError,
    model_is_cached,
)

logger = logging.getLogger(__name__)

SUPPORTED_LANGUAGES = ("en", "zh", "ja", "es", "fr", "de", "it", "pt", "ru", "ko")


class UnsupportedLanguageError(ValueError):
    """اللغة غير مدعومة."""


class PronunciationManager:
    """دورة حياة النموذج: Lazy Loading، نسخة واحدة لكل لغة، بلا تحميل متزامن مكرر."""

    def __init__(
        self,
        settings: Settings,
        adapter_factory: Callable[[Settings, str], Any] | None = None,
    ) -> None:
        self._settings = settings
        self._factory = adapter_factory or PronunciadaAdapter
        self._adapters: dict[str, Any] = {}
        self._errors: dict[str, str] = {}
        self._lang_locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()

    # ---------------------------------------------------------- languages
    @property
    def supported_languages(self) -> tuple[str, ...]:
        return SUPPORTED_LANGUAGES

    def normalize_language(self, language: str | None) -> str:
        raw = (language or self._settings.pronunciation_default_language).strip().lower()
        base = re.split(r"[-_]", raw)[0]
        if base not in SUPPORTED_LANGUAGES:
            raise UnsupportedLanguageError(
                f"Unsupported language '{language}'. Supported: {', '.join(SUPPORTED_LANGUAGES)}"
            )
        return base

    # --------------------------------------------------------------- load
    def _lock_for(self, lang: str) -> threading.Lock:
        with self._guard:
            return self._lang_locks.setdefault(lang, threading.Lock())

    def get(self, language: str | None = None) -> Any:
        """يعيد الـ adapter الجاهز، ويحمّله عند أول طلب فقط."""
        lang = self.normalize_language(language)
        adapter = self._adapters.get(lang)
        if adapter is not None:
            return adapter

        with self._lock_for(lang):  # طلبان متزامنان لنفس اللغة = تحميل واحد
            adapter = self._adapters.get(lang)
            if adapter is not None:
                return adapter

            adapter = self._factory(self._settings, lang)
            try:
                adapter.load()
            except Exception as exc:  # noqa: BLE001
                self._errors[lang] = str(exc)
                adapter.close()
                logger.exception("Pronunciada failed to load for '%s'.", lang)
                if isinstance(exc, PronunciationModelError):
                    raise
                raise PronunciationModelError(str(exc)) from exc

            self._errors.pop(lang, None)
            self._adapters[lang] = adapter
            logger.info("Pronunciada ready for '%s'.", lang)
            return adapter

    # ------------------------------------------------------------- status
    def loaded_languages(self) -> list[str]:
        return sorted(self._adapters)

    def status(self) -> dict:
        if self._errors and not self._adapters:
            state = "error"
        elif self._adapters:
            state = "ready"
        else:
            state = "idle"  # لم يُحمَّل شيء بعد (Lazy)
        return {
            "status": state,
            "loaded_languages": self.loaded_languages(),
            "errors": dict(self._errors),
        }

    def model_info(self) -> dict:
        s = self._settings
        try:
            version = metadata.version("pronunciada")
        except metadata.PackageNotFoundError:
            version = None
        return {
            "library": "pronunciada",
            "library_version": version,
            "model": MODEL_NAME,
            "precision": s.pronunciation_precision or "default",
            "device": s.pronunciation_device,
            "cache_dir": str(s.pronunciation_model_dir),
            "model_cached": model_is_cached(s),
            "default_language": s.pronunciation_default_language,
            "supported_languages": list(SUPPORTED_LANGUAGES),
            "loaded_languages": self.loaded_languages(),
            "lazy_loading": not s.pronunciation_preload,
            "allow_download": s.pronunciation_allow_download,
        }

    # -------------------------------------------------------------- close
    def close(self) -> None:
        for adapter in list(self._adapters.values()):
            adapter.close()
        self._adapters.clear()
