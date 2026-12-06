from __future__ import annotations

import gc
import logging
import threading
from pathlib import Path
from typing import Any

import numpy as np

from app.core.config import Settings
from app.core.device import resolve_device

logger = logging.getLogger(__name__)


class KokoroLoadError(RuntimeError):
    """فشل تحميل نموذج Kokoro."""


class KokoroEngine:
    """التعامل المباشر مع Kokoro: تحميل، احتفاظ بالذاكرة، توليد، تحرير."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._model: Any = None
        self._pipeline: Any = None
        self._ready = False
        self._load_lock = threading.Lock()
        self._infer_lock = threading.Lock()

    # ------------------------------------------------------------------ state
    @property
    def is_ready(self) -> bool:
        return self._ready

    @property
    def sample_rate(self) -> int:
        return self._settings.sample_rate

    # ------------------------------------------------------------------- load
    def _resolve_device(self) -> str:
        import torch

        return resolve_device(self._settings.device, torch)

    def load(self) -> None:
        """تحميل النموذج مرة واحدة فقط. استدعاءات لاحقة لا تفعل شيئاً."""
        with self._load_lock:
            if self._ready:
                logger.info("Kokoro already loaded; skipping.")
                return

            model_dir = Path(self._settings.kokoro_model_dir)
            config_path = model_dir / self._settings.kokoro_config_file
            weights_path = model_dir / self._settings.kokoro_weights_file

            for p in (config_path, weights_path):
                if not p.is_file():
                    raise KokoroLoadError(f"Missing Kokoro file: {p}")

            try:
                from kokoro import KModel, KPipeline

                device = self._resolve_device()
                logger.info("Loading Kokoro from %s on %s ...", model_dir, device)

                self._model = (
                    KModel(
                        repo_id="hexgrad/Kokoro-82M",
                        config=str(config_path),
                        model=str(weights_path),
                    )
                    .to(device)
                    .eval()
                )
                # Use local model/voices; pass explicit repo_id to suppress warnings.
                # Voices are resolved to local .pt files in _voice_path(), so KPipeline
                # should not fetch remote voice assets during normal local inference.
                self._pipeline = KPipeline(
                    lang_code=self._settings.default_lang,
                    repo_id="hexgrad/Kokoro-82M",
                    model=self._model,
                    device=device,
                )
            except KokoroLoadError:
                raise
            except Exception as exc:  # noqa: BLE001
                self._cleanup()
                raise KokoroLoadError(f"Failed to load Kokoro: {exc}") from exc

            self._ready = True
            logger.info("Kokoro is ready.")

    # --------------------------------------------------------------- generate
    def _voice_path(self, voice: str) -> str:
        voices_dir = (
            Path(self._settings.kokoro_model_dir)
            / self._settings.kokoro_voices_dir
        )
        local = voices_dir / f"{voice}.pt"
        if local.is_file():
            return str(local)

        # Allow an explicit local .pt file as well, but never fall back to a
        # remote download: inference must work offline.
        candidate = Path(voice)
        if candidate.suffix == ".pt" and candidate.is_file():
            return str(candidate)

        available = sorted(p.stem for p in voices_dir.glob("*.pt"))
        detail = ", ".join(available) if available else "none found"
        raise ValueError(
            f"Voice '{voice}' is not available locally. "
            f"Available voices: {detail}. "
            f"Add the voice file to {voices_dir} or choose an available voice."
        )

    def synthesize(
        self,
        text: str,
        voice: str | None = None,
        speed: float | None = None,
    ) -> np.ndarray:
        """يولّد الصوت كاملاً كمصفوفة float32 بمعدل sample_rate."""
        if not self._ready:
            raise RuntimeError("Kokoro engine is not ready.")
        if not text or not text.strip():
            raise ValueError("text must not be empty.")

        voice = voice or self._settings.default_voice
        speed = speed or self._settings.default_speed

        chunks: list[np.ndarray] = []
        with self._infer_lock:  # النموذج الواحد لا يُستدعى بالتوازي
            for result in self._pipeline(text, voice=self._voice_path(voice), speed=speed):
                if result.audio is not None:
                    chunks.append(result.audio.detach().cpu().numpy())

        if not chunks:
            return np.zeros(0, dtype=np.float32)
        return np.concatenate(chunks).astype(np.float32)

    # ------------------------------------------------------------------ close
    def _cleanup(self) -> None:
        self._pipeline = None
        self._model = None
        self._ready = False
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:  # noqa: BLE001
            pass

    def close(self) -> None:
        with self._load_lock:
            logger.info("Releasing Kokoro resources ...")
            self._cleanup()