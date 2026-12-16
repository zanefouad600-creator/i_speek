"""Unit tests for the NeMo WebSocket client (no real model required).

The protocol test runs a local fake WebSocket server that mirrors the event
sequence documented in the vendor API reference.
"""

from __future__ import annotations

import asyncio
import json

import numpy as np
import pytest

from app.core.audio import to_wav_bytes
from app.providers.nemo_asr import (
    COMPLETED_EVENT,
    DELTA_EVENT,
    NemoASRError,
    NemoASRClient,
    NemoASRTimeout,
    extract_transcript,
    extract_words,
    pcm16le,
    wav_to_pcm16,
)

try:
    from websockets.asyncio.server import serve
except ImportError:  # pragma: no cover
    from websockets.server import serve  # type: ignore


def tone_wav(seconds: float = 1.0, sample_rate: int = 24000) -> bytes:
    t = np.linspace(0, seconds, int(seconds * sample_rate), endpoint=False)
    return to_wav_bytes(0.2 * np.sin(2 * np.pi * 440 * t), sample_rate)


def test_pcm16le_is_signed_little_endian():
    data = pcm16le(np.array([0.0, 1.0, -1.0], dtype=np.float32))
    assert len(data) == 6
    values = np.frombuffer(data, dtype="<i2")
    assert values[0] == 0
    assert values[1] == 32767
    assert values[2] == -32767


def test_wav_to_pcm16_resamples_to_16k():
    pcm, seconds = wav_to_pcm16(tone_wav(1.0, 24000), 16000)
    assert seconds == pytest.approx(1.0, abs=0.01)
    assert len(pcm) == seconds * 16000 * 2


def test_extract_transcript_accepts_top_level_and_nested_shapes():
    assert extract_transcript({"transcript": " hello "}) == "hello"
    assert extract_transcript({"text": "hello"}) == "hello"
    assert (
        extract_transcript({"item": {"content": [{"transcript": "hello there"}]}})
        == "hello there"
    )
    assert extract_transcript({"foo": "bar"}) == ""


def test_extract_words_supports_word_and_text_keys():
    words = extract_words(
        {
            "words": [
                {"word": "hello", "start": 0.0, "end": 0.4},
                {"text": "world", "start_time": 0.5, "end_time": 0.9},
                "!",
            ]
        }
    )
    assert [(w.text, w.start, w.end) for w in words] == [
        ("hello", 0.0, 0.4),
        ("world", 0.5, 0.9),
        ("!", None, None),
    ]


async def _happy_handler(socket, state):
    await socket.send(
        json.dumps(
            {
                "type": "session.created",
                "session": {"model": "fake-model", "sample_rate": 16000},
            }
        )
    )
    update = json.loads(await socket.recv())
    assert update["type"] == "session.update"
    await socket.send(
        json.dumps({"type": "session.updated", "session": update.get("session", {})})
    )

    while True:
        message = await socket.recv()
        if isinstance(message, (bytes, bytearray)):
            state["bytes"] += len(message)
            continue
        event = json.loads(message)
        if event.get("type") == "input_audio_buffer.commit":
            await socket.send(json.dumps({"type": "input_audio_buffer.committed"}))
            await socket.send(
                json.dumps({"type": DELTA_EVENT, "delta": "hello"})
            )
            await socket.send(
                json.dumps(
                    {
                        "type": COMPLETED_EVENT,
                        "transcript": "hello world",
                        "words": [
                            {"word": "hello", "start": 0.0, "end": 0.4},
                            {"word": "world", "start": 0.5, "end": 0.9},
                        ],
                    }
                )
            )
            return


def test_transcribe_wav_against_fake_server():
    state = {"bytes": 0}

    async def scenario():
        async with serve(lambda ws: _happy_handler(ws, state), "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            client = NemoASRClient(
                f"ws://127.0.0.1:{port}/v1/audio/transcriptions/realtime",
                timeout_seconds=10,
            )
            return await client.transcribe_wav(tone_wav(0.5, 16000))

    result = asyncio.run(scenario())
    assert state["bytes"] > 0
    assert result.transcript == "hello world"
    assert [w.text for w in result.words] == ["hello", "world"]
    assert result.partials == ["hello"]
    assert result.delta_events == 1
    assert result.commit_acknowledged is True
    assert result.commit_sent is True
    assert result.event_types == [
        "input_audio_buffer.committed",
        DELTA_EVENT,
        COMPLETED_EVENT,
    ]
    assert result.model == "fake-model"
    assert result.raw_completed_event["transcript"] == "hello world"


def test_transcribe_raises_on_error_event():
    async def handler(socket):
        await socket.send(
            json.dumps(
                {
                    "type": "session.created",
                    "session": {"model": "fake-model", "sample_rate": 16000},
                }
            )
        )
        await socket.recv()
        await socket.send(json.dumps({"type": "session.updated", "session": {}}))
        await socket.recv()
        await socket.recv()
        await socket.send(
            json.dumps(
                {
                    "type": "error",
                    "error": {"message": "bad audio", "code": "invalid_argument"},
                }
            )
        )

    async def scenario():
        async with serve(handler, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            client = NemoASRClient(
                f"ws://127.0.0.1:{port}/v1/audio/transcriptions/realtime",
                timeout_seconds=5,
            )
            await client.transcribe_wav(tone_wav(0.2, 16000))

    with pytest.raises(NemoASRError, match="bad audio"):
        asyncio.run(scenario())


def test_transcribe_times_out_without_final_event():
    async def handler(socket):
        await socket.send(
            json.dumps(
                {
                    "type": "session.created",
                    "session": {"model": "fake-model", "sample_rate": 16000},
                }
            )
        )
        await socket.recv()
        await socket.send(json.dumps({"type": "session.updated", "session": {}}))
        while True:
            message = await socket.recv()
            if not isinstance(message, (bytes, bytearray)):
                break
        await socket.send(json.dumps({"type": "input_audio_buffer.commit_acknowledged"}))
        await asyncio.sleep(2)

    async def scenario():
        async with serve(handler, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            client = NemoASRClient(
                f"ws://127.0.0.1:{port}/v1/audio/transcriptions/realtime",
                timeout_seconds=0.4,
            )
            await client.transcribe_wav(tone_wav(0.2, 16000))

    with pytest.raises(NemoASRTimeout):
        asyncio.run(scenario())
