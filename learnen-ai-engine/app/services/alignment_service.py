from __future__ import annotations

import asyncio
from dataclasses import dataclass

import numpy as np

from app.pipelines.alignment_pipeline import AlignmentPipeline, WordTiming


@dataclass(frozen=True)
class AlignmentResult:
    words: list[WordTiming]
    duration: float


class AlignmentService:
    """يستقبل أي صوت + نصاً معروفاً. مستقل تماماً عن Kokoro."""

    def __init__(self, pipeline: AlignmentPipeline) -> None:
        self._pipeline = pipeline

    def align(self, audio: np.ndarray, sample_rate: int, text: str) -> AlignmentResult:
        words = self._pipeline.run(audio, sample_rate, text)
        return AlignmentResult(words=words, duration=round(len(audio) / sample_rate, 3))

    async def align_async(
        self, audio: np.ndarray, sample_rate: int, text: str
    ) -> AlignmentResult:
        return await asyncio.to_thread(self.align, audio, sample_rate, text)