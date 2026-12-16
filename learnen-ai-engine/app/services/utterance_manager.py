"""Small bounded registry for utterances waiting for a NeMo final.

NeMo answers ``input_audio_buffer.commit`` in order, so a FIFO is enough to pair
each final transcript with the exact PCM slice that produced it.
"""

from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass, field


class PendingLimitError(RuntimeError):
    """Too many committed utterances are waiting for NeMo finals."""


@dataclass
class PendingUtterance:
    utterance_id: str
    pcm: bytes
    reference_text: str | None
    duration_seconds: float
    speech_seconds: float
    created_at: float = field(default_factory=time.monotonic)
    partial_text: str = ""
    delta_events: int = 0

    def age_seconds(self) -> float:
        return time.monotonic() - self.created_at


class UtteranceManager:
    """FIFO of committed utterances; NeMo finals arrive in commit order."""

    def __init__(self, max_pending: int) -> None:
        if max_pending < 1:
            raise ValueError("max_pending must be >= 1.")
        self._max_pending = max_pending
        self._pending: deque[PendingUtterance] = deque()

    def __len__(self) -> int:
        return len(self._pending)

    def add(self, utterance: PendingUtterance) -> None:
        if len(self._pending) >= self._max_pending:
            raise PendingLimitError(
                f"More than {self._max_pending} utterances are waiting for NeMo."
            )
        self._pending.append(utterance)

    def peek_next(self) -> PendingUtterance | None:
        """The utterance the next NeMo event most likely belongs to."""
        if not self._pending:
            return None
        return self._pending[0]

    def pop_next(self) -> PendingUtterance | None:
        if not self._pending:
            return None
        return self._pending.popleft()

    def remove(self, utterance_id: str) -> bool:
        for index, utterance in enumerate(self._pending):
            if utterance.utterance_id == utterance_id:
                del self._pending[index]
                return True
        return False

    def oldest_age_seconds(self) -> float | None:
        if not self._pending:
            return None
        return self._pending[0].age_seconds()

    def drain(self) -> list[PendingUtterance]:
        items = list(self._pending)
        self._pending.clear()
        return items
