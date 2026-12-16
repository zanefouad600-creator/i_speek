from __future__ import annotations

import gc
import json
import logging
import os
import threading
from pathlib import Path
from typing import Any

from app.core.config import Settings

logger = logging.getLogger(__name__)

MODEL_NAME = "zipa-small-crctc-500k"  # Ø§Ù„Ù†Ù…ÙˆØ°Ø¬ Ø§Ù„Ø§ÙØªØ±Ø§Ø¶ÙŠ ÙÙŠ Ù…ÙƒØªØ¨Ø© Pronunciada


class PronunciationModelError(RuntimeError):
    """ÙØ´Ù„ ØªØ­Ù…ÙŠÙ„ Ø£Ùˆ ØªØ´ØºÙŠÙ„ Ù†Ù…ÙˆØ°Ø¬ Pronunciada."""


# ----------------------------------------------------------------- helpers
def _json_default(obj: Any) -> Any:
    if hasattr(obj, "item"):  # numpy scalar
        return obj.item()
    if hasattr(obj, "tolist"):  # numpy array
        return obj.tolist()
    return str(obj)


def _jsonable(obj: Any) -> Any:
    return json.loads(json.dumps(obj, default=_json_default, ensure_ascii=False))


def _r(x: Any, n: int = 4) -> float | None:
    return None if x is None else round(float(x), n)


def _pct(x: Any) -> float | None:
    return None if x is None else round(float(x) * 100, 1)


def normalize_result(result: Any, coaching: list | None = None) -> dict:
    """ÙŠØ­ÙˆÙ‘Ù„ SentenceResult Ù…Ù† Ø§Ù„Ù…ÙƒØªØ¨Ø© Ø¥Ù„Ù‰ Ù‚Ø§Ù…ÙˆØ³ Ù…Ø·Ø§Ø¨Ù‚ Ù„Ù€ PronunciationResponse."""
    words = []
    for w in result.words:
        words.append(
            {
                "text": w.text,
                "prob": _r(w.prob),
                "score": _pct(w.prob),
                "start": _r(w.start, 3),
                "end": _r(w.end, 3),
                "omitted": bool(getattr(w, "omitted", False)),
                "present_prob": _r(getattr(w, "present_prob", None)),
                "sounds_prob": _r(getattr(w, "sounds_prob", None)),
                "stress_prob": _r(getattr(w, "stress_prob", None)),
                "tone_prob": _r(getattr(w, "tone_prob", None)),
                "length_prob": _r(getattr(w, "length_prob", None)),
                "phones": [
                    {
                        "ipa": p.ipa,
                        "prob": _r(p.prob),
                        "start": _r(p.start, 3),
                        "end": _r(p.end, 3),
                        "heard": p.heard,
                    }
                    for p in (w.phones or [])
                ],
                "syllables": [
                    {
                        "text": s.text,
                        "start": _r(s.start, 3),
                        "end": _r(s.end, 3),
                        "tone_expected": s.tone_expected,
                        "tone_heard": s.tone_heard,
                        "tone_prob": _r(s.tone_prob),
                        "stress_expected": s.stress_expected,
                        "stress_prob": _r(s.stress_prob),
                        "prob": _r(s.prob),
                    }
                    for s in (getattr(w, "syllables", None) or [])
                ],
            }
        )

    scores = {k: _r(v) for k, v in (result.scores or {}).items() if v is not None}
    return {
        "language": result.lang,
        "reference_text": result.text,
        "sentence": {
            "prob": _r(result.prob),
            "score": _pct(result.prob),
            "strictness": _r(result.strictness, 2),
            "fluency": _r(result.fluency),
            "completeness": _r(result.completeness),
            "nativeness": _r(getattr(result, "nativeness", None)),
            "scores": scores,
        },
        "words": words,
        "coaching": _jsonable(coaching or []),
        "warnings": [str(x) for x in (result.warnings or [])],
        "audio_quality": _jsonable(result.audio) if result.audio else None,
        "timing_ms": {k: round(float(v), 2) for k, v in (result.timing_ms or {}).items()},
    }


def model_is_cached(settings: Settings, precision: str | None = None) -> bool | None:
    """Ù‡Ù„ Ù…Ù„Ù Ø§Ù„Ù†Ù…ÙˆØ°Ø¬ Ù…ÙˆØ¬ÙˆØ¯ Ù…Ø­Ù„ÙŠØ§Ù‹ØŸ None Ø¥Ø°Ø§ ØªØ¹Ø°Ø± Ø§Ù„ÙØ­Øµ."""
    try:
        from pronunciada.acoustic import model_cached, resolve_precision

        prec = resolve_precision(
            precision or settings.pronunciation_precision,
            cuda=settings.pronunciation_device.startswith("cuda"),
        )
        return bool(model_cached(MODEL_NAME, prec, str(settings.pronunciation_model_dir)))
    except Exception:  # noqa: BLE001
        return None


# ----------------------------------------------------------------- adapter
class PronunciadaAdapter:
    """Adapter Ù„Ù…ÙƒØªØ¨Ø© Pronunciada: Scorer ÙˆØ§Ø­Ø¯ Ù„ÙƒÙ„ Ù„ØºØ©. Ù„Ø§ ÙŠØ¹Ø±Ù Ø´ÙŠØ¦Ø§Ù‹ Ø¹Ù† HTTP."""

    def __init__(self, settings: Settings, lang: str) -> None:
        self._settings = settings
        self.lang = lang
        self.precision: str | None = settings.pronunciation_precision
        self._scorer: Any = None
        self._infer_lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._scorer is not None

    def load(self) -> None:
        s = self._settings
        model_dir = Path(s.pronunciation_model_dir)
        model_dir.mkdir(parents=True, exist_ok=True)
        # Ø§Ù„Ù…ÙƒØªØ¨Ø© ØªÙ‚Ø±Ø£ Ù…Ø¬Ù„Ø¯ Ø§Ù„ØªØ®Ø²ÙŠÙ† Ù…Ù† Ù‡Ø°Ø§ Ø§Ù„Ù…ØªØºÙŠØ± Ø¹Ù†Ø¯ Ø§Ù„ØªØ­Ù…ÙŠÙ„
        os.environ["PRONUNCIADA_CACHE"] = str(model_dir)

        try:
            from pronunciada import Scorer
            from pronunciada.acoustic import resolve_precision

            self.precision = resolve_precision(
                s.pronunciation_precision, cuda=s.pronunciation_device.startswith("cuda")
            )
            if not s.pronunciation_allow_download and not model_is_cached(s, self.precision):
                raise PronunciationModelError(
                    f"Model not found in {model_dir} and downloads are disabled."
                )

            logger.info("Loading Pronunciada (%s, %s) ...", self.lang, self.precision)
            self._scorer = Scorer(
                self.lang,
                precision=s.pronunciation_precision,
                strictness=s.pronunciation_strictness,
                threads=s.pronunciation_threads,
                device=s.pronunciation_device,
            )
        except PronunciationModelError:
            raise
        except Exception as exc:  # noqa: BLE001
            self._scorer = None
            raise PronunciationModelError(
                f"Failed to load Pronunciada for '{self.lang}': {exc}"
            ) from exc

    def assess(
        self, audio: bytes, reference_text: str, strictness: float | None = None
    ) -> dict:
        if self._scorer is None:
            raise PronunciationModelError("Pronunciada is not loaded.")
        try:
            with self._infer_lock:
                result = self._scorer.score(audio, reference_text, strictness=strictness)
                logger.warning("RAW MODEL RESULT: prob=%r, scores=%r, words_count=%r", getattr(result, "prob", None), getattr(result, "scores", None), len(getattr(result, "words", []) or []))
                for i, word in enumerate((getattr(result, "words", []) or [])[:5]):
                    logger.warning("RAW WORD %s: text=%r prob=%r scores=%r", i, getattr(word, "text", None), getattr(word, "prob", None), getattr(word, "scores", None))
                    logger.warning("RAW WORD ATTRIBUTES %s: %r", i, getattr(word, "__dict__", None))
                try:
                    coaching = result.coaching()
                except Exception:  # noqa: BLE001
                    logger.warning("coaching() failed", exc_info=True)
                    coaching = []
        except ImportError as exc:  # Ù…Ø«Ù„ pronunciada[zh] Ø£Ùˆ pronunciada[ja]
            raise PronunciationModelError(str(exc)) from exc
        return normalize_result(result, coaching)

    def close(self) -> None:
        self._scorer = None
        gc.collect()

