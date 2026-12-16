"""Async client for NVIDIA NeMo-Speech realtime streaming ASR.

The server exposes a project-specific WebSocket protocol (see
``share/doc/nemo-speech/docs/api.md``):

1. connect -> server sends ``session.created``
2. optional ``session.update`` -> server answers ``session.updated``
3. binary little-endian PCM16 frames (16 kHz mono for the shipped model)
4. ``input_audio_buffer.commit``
5. ``conversation.item.input_audio_transcription.delta`` partials
6. ``conversation.item.input_audio_transcription.completed`` final

This module deliberately keeps the raw final event so callers can inspect the
real payload instead of assuming a shape. It never logs or persists audio.
"""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass, field
from typing import Any, Iterable

import numpy as np

from app.core.audio import decode_wav_bytes, resample

try:  # websockets >= 13 exposes the asyncio implementation here
    from websockets.asyncio.client import connect as ws_connect
except ImportError:  # pragma: no cover - older websockets
    from websockets import connect as ws_connect  # type: ignore[no-redef]

try:  # websockets >= 13
    from websockets.exceptions import ConnectionClosed
except ImportError:  # pragma: no cover - older websockets
    ConnectionClosed = OSError  # type: ignore[assignment,misc]

COMPLETED_EVENT = "conversation.item.input_audio_transcription.completed"
DELTA_EVENT = "conversation.item.input_audio_transcription.delta"


class NemoASRError(RuntimeError):
    """NeMo ASR request failed (transport, protocol, or server error)."""


class NemoASRTimeout(NemoASRError):
    """NeMo did not deliver a final transcript within the configured timeout."""


class NemoASRProtocolError(NemoASRError):
    """NeMo returned an unexpected event sequence or payload."""


@dataclass(frozen=True)
class NemoWord:
    text: str
    start: float | None = None
    end: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return {"text": self.text, "start": self.start, "end": self.end}


@dataclass
class NemoTranscription:
    transcript: str
    words: list[NemoWord] = field(default_factory=list)
    partials: list[str] = field(default_factory=list)
    delta_events: int = 0
    latency_ms: float = 0.0
    connect_ms: float = 0.0
    audio_seconds: float | None = None
    model: str | None = None
    sample_rate: int | None = None
    session_created: dict[str, Any] | None = None
    session_updated: dict[str, Any] | None = None
    event_types: list[str] = field(default_factory=list)
    commit_acknowledged: bool = False
    commit_sent: bool = False
    raw_completed_event: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "transcript": self.transcript,
            "words": [w.to_dict() for w in self.words],
            "partials": list(self.partials),
            "delta_events": self.delta_events,
            "latency_ms": round(self.latency_ms, 2),
            "connect_ms": round(self.connect_ms, 2),
            "audio_seconds": self.audio_seconds,
            "model": self.model,
            "sample_rate": self.sample_rate,
            "session_created": self.session_created,
            "session_updated": self.session_updated,
            "event_types": list(self.event_types),
            "commit_acknowledged": self.commit_acknowledged,
            "commit_sent": self.commit_sent,
            "raw_completed_event": self.raw_completed_event,
        }


# --------------------------------------------------------------------- audio
def pcm16le(audio: np.ndarray) -> bytes:
    """Convert float32 samples in [-1, 1] to signed 16-bit little-endian PCM."""
    samples = np.asarray(audio, dtype=np.float32)
    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype(np.int16)
    return pcm.astype("<i2", copy=False).tobytes()


def wav_to_pcm16(wav_bytes: bytes, target_sample_rate: int = 16000) -> tuple[bytes, float]:
    """Decode a WAV file, downmix/resample it, and return PCM16LE bytes + seconds."""
    audio, sample_rate = decode_wav_bytes(wav_bytes)
    audio = resample(audio, sample_rate, target_sample_rate)
    seconds = round(len(audio) / target_sample_rate, 3)
    return pcm16le(audio), seconds


# ------------------------------------------------------------------- parsing
def _payload_nodes(event: dict[str, Any]) -> Iterable[dict[str, Any]]:
    yield event
    item = event.get("item")
    if isinstance(item, dict):
        yield item
        for part in item.get("content") or []:
            if isinstance(part, dict):
                yield part


def extract_transcript(event: dict[str, Any]) -> str:
    """Pull the transcript out of a ``.completed`` event (defensive on shape)."""
    for node in _payload_nodes(event):
        for key in ("transcript", "text", "delta"):
            value = node.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


def _as_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def extract_words(event: dict[str, Any]) -> list[NemoWord]:
    """Extract word timestamps when the server includes them."""
    for node in _payload_nodes(event):
        words = node.get("words")
        if isinstance(words, list):
            parsed: list[NemoWord] = []
            for raw in words:
                if isinstance(raw, str):
                    parsed.append(NemoWord(text=raw))
                    continue
                if not isinstance(raw, dict):
                    continue
                text = (
                    raw.get("word")
                    or raw.get("text")
                    or raw.get("value")
                    or raw.get("token")
                )
                if not isinstance(text, str):
                    continue
                parsed.append(
                    NemoWord(
                        text=text,
                        start=_as_float(
                            raw.get("start", raw.get("start_time", raw.get("begin")))
                        ),
                        end=_as_float(
                            raw.get("end", raw.get("end_time", raw.get("finish")))
                        ),
                    )
                )
            if parsed:
                return parsed
    return []


# -------------------------------------------------------------------- client
class NemoASRClient:
    """One-shot streaming transcription over the NeMo WebSocket API."""

    def __init__(
        self,
        ws_url: str,
        *,
        sample_rate: int = 16000,
        language: str = "en",
        word_timestamps: bool = True,
        timeout_seconds: float = 120.0,
        connect_timeout_seconds: float = 10.0,
        frame_ms: int = 100,
        pace_send: bool = False,
    ) -> None:
        self.ws_url = ws_url
        self.sample_rate = sample_rate
        self.language = language
        self.word_timestamps = word_timestamps
        self.timeout_seconds = timeout_seconds
        self.connect_timeout_seconds = connect_timeout_seconds
        self.frame_ms = max(10, int(frame_ms))
        self.pace_send = pace_send

    # --------------------------------------------------------------- helpers
    @staticmethod
    async def _recv_json(socket: Any, timeout: float) -> dict[str, Any]:
        message = await asyncio.wait_for(socket.recv(), timeout=timeout)
        if isinstance(message, (bytes, bytearray)):
            # The transcription protocol is JSON-only server -> client.
            return {}
        try:
            payload = json.loads(message)
        except json.JSONDecodeError as exc:
            raise NemoASRProtocolError("NeMo sent a non-JSON event.") from exc
        if not isinstance(payload, dict):
            raise NemoASRProtocolError("NeMo sent a non-object event.")
        return payload

    def _session_update(self) -> dict[str, Any]:
        return {
            "type": "session.update",
            "session": {
                "sample_rate": self.sample_rate,
                "language": self.language,
                "word_timestamps": self.word_timestamps,
            },
        }

    def _frames(self, pcm: bytes) -> Iterable[bytes]:
        frame_bytes = max(2, int(self.sample_rate * self.frame_ms / 1000) * 2)
        # Keep an even number of bytes per frame so every frame is whole samples.
        frame_bytes -= frame_bytes % 2
        for start in range(0, len(pcm), frame_bytes):
            chunk = pcm[start : start + frame_bytes]
            if chunk:
                yield chunk

    @staticmethod
    def _raise_for_error(event: dict[str, Any]) -> None:
        if event.get("type") != "error":
            return
        error = event.get("error")
        if isinstance(error, dict):
            message = error.get("message") or error.get("code") or "unknown error"
        else:
            message = event.get("message") or event.get("code") or "unknown error"
        raise NemoASRError(f"NeMo error event: {message}")

    # ------------------------------------------------------------------- API
    async def transcribe_wav(self, wav_bytes: bytes) -> NemoTranscription:
        """Transcribe a complete WAV file through the streaming endpoint."""
        pcm, seconds = wav_to_pcm16(wav_bytes, self.sample_rate)
        return await self.transcribe_pcm16(pcm, audio_seconds=seconds)

    async def transcribe_pcm16(
        self, pcm: bytes, *, audio_seconds: float | None = None
    ) -> NemoTranscription:
        if not pcm:
            raise NemoASRError("No audio samples to transcribe.")

        started = time.perf_counter()
        created: dict[str, Any] | None = None
        updated: dict[str, Any] | None = None
        connect_ms = 0.0
        commit_acknowledged = False
        commit_sent = False
        partials: list[str] = []
        delta_events = 0
        event_types: list[str] = []
        final: dict[str, Any] | None = None

        try:
            async with ws_connect(
                self.ws_url,
                open_timeout=self.connect_timeout_seconds,
                close_timeout=5,
                max_size=2**24,
            ) as socket:
                created = await self._recv_json(socket, self.connect_timeout_seconds)
                self._raise_for_error(created)
                if created.get("type") != "session.created":
                    raise NemoASRProtocolError(
                        f"Expected session.created, got {created.get('type')!r}."
                    )
                connect_ms = (time.perf_counter() - started) * 1000

                await socket.send(json.dumps(self._session_update()))
                updated = await self._recv_json(socket, self.connect_timeout_seconds)
                self._raise_for_error(updated)
                if updated.get("type") != "session.updated":
                    raise NemoASRProtocolError(
                        f"Expected session.updated, got {updated.get('type')!r}."
                    )

                for frame in self._frames(pcm):
                    await socket.send(frame)
                    if self.pace_send:
                        await asyncio.sleep(self.frame_ms / 1000)

                commit_at = time.perf_counter()
                commit_sent = True
                await socket.send(json.dumps({"type": "input_audio_buffer.commit"}))

                deadline = commit_at + self.timeout_seconds
                while final is None:
                    remaining = deadline - time.perf_counter()
                    if remaining <= 0:
                        raise NemoASRTimeout(
                            "NeMo did not deliver a final transcript within "
                            f"{self.timeout_seconds:.0f}s."
                        )
                    event = await self._recv_json(socket, remaining)
                    if not event:
                        continue
                    etype = str(event.get("type", ""))
                    event_types.append(etype)
                    self._raise_for_error(event)

                    if etype == DELTA_EVENT:
                        delta_events += 1
                        delta = extract_transcript(event)
                        if delta:
                            partials.append(delta)
                    elif etype == "input_audio_buffer.committed":
                        commit_acknowledged = True
                    elif etype == COMPLETED_EVENT:
                        final = event
                    elif etype == "input_audio_buffer.cleared":
                        raise NemoASRError(
                            "NeMo cleared the audio buffer before transcription."
                        )

                latency_ms = (time.perf_counter() - commit_at) * 1000
        except asyncio.TimeoutError as exc:
            raise NemoASRTimeout(
                f"Timed out talking to NeMo at {self.ws_url}."
            ) from exc
        except OSError as exc:
            raise NemoASRError(
                f"Cannot reach NeMo at {self.ws_url}: {exc}"
            ) from exc

        session = (created or {}).get("session") or {}
        return NemoTranscription(
            transcript=extract_transcript(final or {}),
            words=extract_words(final or {}),
            partials=partials,
            delta_events=delta_events,
            latency_ms=latency_ms,
            connect_ms=connect_ms,
            audio_seconds=audio_seconds,
            model=session.get("model"),
            sample_rate=session.get("sample_rate"),
            session_created=created,
            session_updated=updated,
            event_types=event_types,
            commit_acknowledged=commit_acknowledged,
            commit_sent=commit_sent,
            raw_completed_event=final,
        )


class NemoRealtimeSession:
    """Long-lived NeMo WebSocket used by the continuous streaming engine.

    Unlike :class:`NemoASRClient` (one WAV -> one final), this class keeps the
    socket open and accepts multiple ``input_audio_buffer.commit`` requests.
    The server finalises the audio received since the previous commit and keeps
    accepting frames afterwards; that behaviour was verified against the
    shipped 0.3.1 build.
    """

    def __init__(
        self,
        ws_url: str,
        *,
        sample_rate: int = 16000,
        language: str = "en",
        word_timestamps: bool = True,
        connect_timeout_seconds: float = 10.0,
        max_size: int = 2**24,
    ) -> None:
        self.ws_url = ws_url
        self.sample_rate = sample_rate
        self.language = language
        self.word_timestamps = word_timestamps
        self.connect_timeout_seconds = connect_timeout_seconds
        self.max_size = max_size
        self._socket: Any | None = None
        self.session_created: dict[str, Any] | None = None
        self.session_updated: dict[str, Any] | None = None

    @property
    def connected(self) -> bool:
        return self._socket is not None

    @property
    def model(self) -> str | None:
        session = (self.session_created or {}).get("session") or {}
        return session.get("model")

    def _session_update(self) -> dict[str, Any]:
        return {
            "type": "session.update",
            "session": {
                "sample_rate": self.sample_rate,
                "language": self.language,
                "word_timestamps": self.word_timestamps,
            },
        }

    async def _recv_json(self, timeout: float | None) -> dict[str, Any]:
        if self._socket is None:
            raise NemoASRError("NeMo streaming connection is not open.")
        while True:
            try:
                if timeout is None:
                    message = await self._socket.recv()
                else:
                    message = await asyncio.wait_for(self._socket.recv(), timeout)
            except asyncio.TimeoutError as exc:
                raise NemoASRTimeout("Timed out waiting for a NeMo event.") from exc
            except ConnectionClosed as exc:
                raise NemoASRError("NeMo closed the streaming connection.") from exc
            except OSError as exc:
                raise NemoASRError(f"Cannot reach NeMo at {self.ws_url}: {exc}") from exc

            if isinstance(message, (bytes, bytearray)):
                # The transcription protocol is JSON-only server -> client.
                continue
            try:
                payload = json.loads(message)
            except json.JSONDecodeError as exc:
                raise NemoASRProtocolError("NeMo sent a non-JSON event.") from exc
            if isinstance(payload, dict):
                return payload
            raise NemoASRProtocolError("NeMo sent a non-object event.")

    async def connect(self) -> dict[str, Any]:
        """Open the socket and perform the session handshake once."""
        if self._socket is not None:
            return self.session_created or {}
        try:
            self._socket = await ws_connect(
                self.ws_url,
                open_timeout=self.connect_timeout_seconds,
                close_timeout=5,
                max_size=self.max_size,
            )
            created = await self._recv_json(self.connect_timeout_seconds)
            NemoASRClient._raise_for_error(created)
            if created.get("type") != "session.created":
                raise NemoASRProtocolError(
                    f"Expected session.created, got {created.get('type')!r}."
                )
            await self._socket.send(json.dumps(self._session_update()))
            updated = await self._recv_json(self.connect_timeout_seconds)
            NemoASRClient._raise_for_error(updated)
            if updated.get("type") != "session.updated":
                raise NemoASRProtocolError(
                    f"Expected session.updated, got {updated.get('type')!r}."
                )
        except Exception:
            await self.close()
            raise
        self.session_created = created
        self.session_updated = updated
        return created

    async def send_audio(self, pcm: bytes) -> None:
        if self._socket is None:
            raise NemoASRError("NeMo streaming connection is not open.")
        try:
            await self._socket.send(pcm)
        except ConnectionClosed as exc:
            raise NemoASRError("NeMo closed the streaming connection.") from exc
        except OSError as exc:
            raise NemoASRError(f"Cannot reach NeMo at {self.ws_url}: {exc}") from exc

    async def commit(self) -> None:
        """Ask NeMo to finalise the audio received since the previous commit."""
        if self._socket is None:
            raise NemoASRError("NeMo streaming connection is not open.")
        try:
            await self._socket.send(
                json.dumps({"type": "input_audio_buffer.commit"})
            )
        except ConnectionClosed as exc:
            raise NemoASRError("NeMo closed the streaming connection.") from exc
        except OSError as exc:
            raise NemoASRError(f"Cannot reach NeMo at {self.ws_url}: {exc}") from exc

    async def recv_event(self, timeout: float | None = None) -> dict[str, Any]:
        """Return the next JSON event, raising on NeMo ``error`` events."""
        event = await self._recv_json(timeout)
        NemoASRClient._raise_for_error(event)
        return event

    async def close(self) -> None:
        socket, self._socket = self._socket, None
        if socket is not None:
            try:
                await socket.close()
            except Exception:  # noqa: BLE001 - cleanup must never mask the cause
                pass
