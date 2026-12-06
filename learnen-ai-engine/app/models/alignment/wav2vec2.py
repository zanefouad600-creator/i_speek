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


class Wav2Vec2LoadError(RuntimeError):
    """فشل تحميل نموذج Wav2Vec2."""


class Wav2Vec2Engine:
    """تحميل Wav2Vec2 (CTC) واستخراج الـ emissions. لا يعرف شيئاً عن Kokoro."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._model: Any = None
        self._processor: Any = None
        self._device = "cpu"
        self._ready = False
        self._load_lock = threading.Lock()
        self._infer_lock = threading.Lock()

        self.sample_rate: int = settings.alignment_sample_rate
        self.char_to_id: dict[str, int] = {}
        self.blank_id: int = 0
        self.delimiter_id: int | None = None

    @property
    def is_ready(self) -> bool:
        return self._ready

    def _resolve_device(self) -> str:
        import torch

        return resolve_device(self._settings.alignment_device, torch)

    def load(self) -> None:
        with self._load_lock:
            if self._ready:
                logger.info("Wav2Vec2 already loaded; skipping.")
                return

            model_dir = Path(self._settings.alignment_model_dir)
            required = (
                "config.json",
                "vocab.json",
                "tokenizer_config.json",
                "preprocessor_config.json",
            )
            missing = [name for name in required if not (model_dir / name).is_file()]
            if not any(
                (model_dir / name).is_file()
                for name in ("model.safetensors", "pytorch_model.bin")
            ):
                missing.append("model.safetensors or pytorch_model.bin")
            if missing:
                raise Wav2Vec2LoadError(
                    f"Missing Wav2Vec2 files in {model_dir}: {', '.join(missing)}"
                )

            try:
                from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor

                self._device = self._resolve_device()
                logger.info("Loading Wav2Vec2 from %s on %s ...", model_dir, self._device)

                self._processor = Wav2Vec2Processor.from_pretrained(
                    str(model_dir), local_files_only=True
                )
                self._model = (
                    Wav2Vec2ForCTC.from_pretrained(
                        str(model_dir), local_files_only=True
                    )
                    .to(self._device)
                    .eval()
                )

                tokenizer = self._processor.tokenizer
                self.char_to_id = dict(tokenizer.get_vocab())
                self.blank_id = tokenizer.pad_token_id
                self.delimiter_id = self.char_to_id.get("|")
            except Exception as exc:  # noqa: BLE001
                self._cleanup()
                raise Wav2Vec2LoadError(f"Failed to load Wav2Vec2: {exc}") from exc

            self._ready = True
            logger.info("Wav2Vec2 is ready.")

    def emissions(self, audio_16k: np.ndarray) -> np.ndarray:
        """يعيد log-probabilities بشكل (frames, vocab)."""
        if not self._ready:
            raise RuntimeError("Wav2Vec2 engine is not ready.")

        import torch

        with self._infer_lock, torch.inference_mode():
            inputs = self._processor(
                audio_16k, sampling_rate=self.sample_rate, return_tensors="pt"
            )
            logits = self._model(inputs.input_values.to(self._device)).logits
            log_probs = torch.log_softmax(logits, dim=-1)[0]
            return log_probs.float().cpu().numpy()

    def _cleanup(self) -> None:
        self._model = None
        self._processor = None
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
            logger.info("Releasing Wav2Vec2 resources ...")
            self._cleanup()