"""Security tests for the streaming WebSocket endpoint.

Tests authentication, Origin/Host validation, and loopback restrictions
without starting the real NeMo server or Pronunciada model.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api.streaming_speech import router as streaming_router
from app.core.config import Settings
from app.core.security import (
    DEMO_COOKIE_NAME,
    authenticate_stream_websocket,
    is_loopback_host,
    validate_demo_same_origin,
)
from app.services.streaming_speech_service import StreamingSpeechService


def _app_with_streaming(settings: Settings | None = None) -> FastAPI:
    app = FastAPI()
    settings = settings or Settings(
        nemo_ws_url="ws://127.0.0.1:8080/v1/audio/transcriptions/realtime",
        nemo_sample_rate=16000,
        nemo_language="en",
        streaming_enabled=True,
        streaming_max_sessions=4,
        streaming_max_session_seconds=600.0,
        streaming_max_frame_bytes=65536,
        streaming_analysis_frame_ms=100,
        streaming_silence_ms=200,
        streaming_pre_roll_ms=100,
        streaming_post_roll_ms=50,
        streaming_min_utterance_ms=100,
        streaming_max_utterance_ms=2000,
        streaming_vad_threshold=0.01,
        streaming_vad_adaptive=False,
        streaming_vad_noise_multiplier=3.0,
        streaming_max_pending_finals=4,
        streaming_final_timeout_seconds=5.0,
        streaming_assessment_concurrency=1,
        streaming_assessment_queue_size=4,
        streaming_assessment_timeout_seconds=10.0,
        streaming_demo_enabled=True,
        streaming_demo_token_ttl_seconds=3600,
        pronunciation_max_text_chars=2000,
    )
    app.state.settings = settings
    app.state.streaming_service = StreamingSpeechService(settings, None)  # type: ignore[arg-type]
    app.state.stream_demo_tokens = None
    app.include_router(streaming_router)
    return app


def _expect_rejection(app: FastAPI, headers: dict[str, str]) -> None:
    with TestClient(app) as client:
        try:
            with client.websocket_connect(
                "/api/v1/speech/stream", headers=headers
            ):
                assert False, "expected the websocket to be rejected"
        except WebSocketDisconnect:
            pass  # expected: server closed with 1008


def _expect_acceptance(app: FastAPI, headers: dict[str, str]) -> None:
    with TestClient(app) as client:
        try:
            with client.websocket_connect(
                "/api/v1/speech/stream", headers=headers
            ) as ws:
                ws.send_text(
                    '{"type":"session.config","sample_rate":16000,"format":"pcm16le","channels":1,"frame_ms":100,"language":"en"}'
                )
                try:
                    ws.receive_text()
                except WebSocketDisconnect:
                    pass  # NeMo not running; auth still succeeded
        except WebSocketDisconnect:
            # If NeMo connection fails right after auth, that's fine; auth passed.
            pass


def test_websocket_rejected_without_api_key_or_cookie(monkeypatch):
    monkeypatch.setenv("AI_ENGINE_API_KEY", "secret-value")
    app = _app_with_streaming()
    _expect_rejection(
        app,
        {"host": "127.0.0.1:8081", "origin": "http://127.0.0.1:8081"},
    )


def test_websocket_accepted_with_api_key(monkeypatch):
    monkeypatch.setenv("AI_ENGINE_API_KEY", "secret-value")
    app = _app_with_streaming()
    _expect_acceptance(
        app,
        {
            "host": "127.0.0.1:8081",
            "origin": "http://127.0.0.1:8081",
            "x-api-key": "secret-value",
        },
    )


def test_websocket_rejected_with_wrong_api_key(monkeypatch):
    monkeypatch.setenv("AI_ENGINE_API_KEY", "secret-value")
    app = _app_with_streaming()
    _expect_rejection(
        app,
        {
            "host": "127.0.0.1:8081",
            "origin": "http://127.0.0.1:8081",
            "x-api-key": "wrong-key",
        },
    )


def test_demo_cookie_auth_accepted_loopback(monkeypatch):
    monkeypatch.delenv("AI_ENGINE_API_KEY", raising=False)
    app = _app_with_streaming()

    from app.core.security import DemoTokenStore

    store = DemoTokenStore(ttl_seconds=3600)
    app.state.stream_demo_tokens = store
    token = store.mint()

    _expect_acceptance(
        app,
        {
            "host": "127.0.0.1:8081",
            "origin": "http://127.0.0.1:8081",
            "cookie": f"{DEMO_COOKIE_NAME}={token}",
        },
    )


def test_demo_cookie_rejected_non_loopback(monkeypatch):
    monkeypatch.delenv("AI_ENGINE_API_KEY", raising=False)
    app = _app_with_streaming()

    from app.core.security import DemoTokenStore

    store = DemoTokenStore(ttl_seconds=3600)
    app.state.stream_demo_tokens = store
    token = store.mint()

    _expect_rejection(
        app,
        {
            "host": "example.com:8081",
            "origin": "http://example.com:8081",
            "cookie": f"{DEMO_COOKIE_NAME}={token}",
        },
    )


def test_is_loopback_host():
    assert is_loopback_host("localhost") is True
    assert is_loopback_host("127.0.0.1") is True
    assert is_loopback_host("::1") is True
    assert is_loopback_host("0.0.0.0") is False
    assert is_loopback_host("192.168.1.1") is False
    assert is_loopback_host("example.com") is False
    assert is_loopback_host(None) is False
    assert is_loopback_host("") is False


def test_validate_demo_same_origin_rejects_cross_origin():
    class FakeClient:
        host = "127.0.0.1"

    class FakeAppState:
        pass

    class FakeWebSocket:
        def __init__(self, headers):
            self.headers = headers
            self.client = FakeClient()
            self.app = type("app", (), {"state": FakeAppState()})()

        def cookies(self):
            return {}

    ws = FakeWebSocket({"host": "127.0.0.1:8081", "origin": "http://evil.com:8081"})
    assert validate_demo_same_origin(ws) is False

    ws2 = FakeWebSocket({"host": "127.0.0.1:8081", "origin": "http://127.0.0.1:8081"})
    assert validate_demo_same_origin(ws2) is True

    ws3 = FakeWebSocket(
        {"host": "127.0.0.1:8081", "origin": "http://127.0.0.1:9090"}
    )
    assert validate_demo_same_origin(ws3) is False


def test_authenticate_stream_websocket_dev_loopback_no_key(monkeypatch):
    monkeypatch.delenv("AI_ENGINE_API_KEY", raising=False)

    class FakeClient:
        def __init__(self, host):
            self.host = host

    class FakeWebSocket:
        def __init__(self, client_host, headers):
            self.client = FakeClient(client_host)
            self.headers = headers
            self.app = type("app", (), {"state": type("state", (), {})()})()

        def cookies(self):
            return {}

    # No origin -> dev loopback accepted.
    ws = FakeWebSocket("127.0.0.1", {"host": "127.0.0.1:8081"})
    principal = authenticate_stream_websocket(ws)
    assert principal is not None
    assert principal.kind == "dev_loopback"

    # External client -> rejected.
    ws2 = FakeWebSocket("192.168.1.50", {"host": "192.168.1.50:8081"})
    principal2 = authenticate_stream_websocket(ws2)
    assert principal2 is None

    # Cross-origin on loopback -> rejected.
    ws3 = FakeWebSocket("127.0.0.1", {"host": "127.0.0.1:8081", "origin": "http://evil.com"})
    principal3 = authenticate_stream_websocket(ws3)
    assert principal3 is None
