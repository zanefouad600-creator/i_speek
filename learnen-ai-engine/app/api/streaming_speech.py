"""Authenticated WebSocket endpoint and loopback demo page for live speech."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request, WebSocket
from fastapi.responses import HTMLResponse
from pydantic import ValidationError

from app.core.config import Settings, get_settings
from app.core.security import (
    DEMO_COOKIE_NAME,
    STREAM_DEMO_PATH,
    DemoTokenStore,
    StreamPrincipal,
    authenticate_stream_websocket,
    is_loopback_request,
)
from app.providers.nemo_asr import NemoASRError
from app.schemas.streaming_speech import (
    SessionEndedEvent,
    SessionErrorEvent,
    StreamSessionConfig,
)
from app.services.audio_buffer_service import AudioFrameError
from app.services.streaming_speech_service import (
    SessionLifetimeExceeded,
    StreamConfig,
    StreamConfigError,
    StreamingCapacityError,
    StreamingDisabledError,
    StreamingError,
    StreamingSession,
    StreamingSessionClosed,
    StreamingSpeechService,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["speech-streaming"])

STREAM_PATH = "/api/v1/speech/stream"
_DEMO_HTML = (Path(__file__).resolve().parents[1] / "static" / "streaming_demo.html").read_text(
    encoding="utf-8"
)


def _settings(request_or_websocket: Request | WebSocket) -> Settings:
    settings = getattr(request_or_websocket.app.state, "settings", None)
    return settings if isinstance(settings, Settings) else get_settings()


def _service(websocket: WebSocket) -> StreamingSpeechService | None:
    service = getattr(websocket.app.state, "streaming_service", None)
    return service if isinstance(service, StreamingSpeechService) else None


async def _safe_emit(emit, event) -> None:
    with contextlib.suppress(Exception):
        await emit(event)


async def _emit_error(
    emit,
    *,
    code: str,
    message: str,
    session_id: str = "",
    fatal: bool = True,
) -> None:
    await _safe_emit(
        emit,
        SessionErrorEvent(
            session_id=session_id, code=code, message=message, fatal=fatal
        ),
    )


def _first_validation_error(exc: ValidationError) -> str:
    errors = exc.errors()
    if not errors:
        return "Invalid session configuration."
    first = errors[0]
    location = ".".join(str(part) for part in first.get("loc", ()))
    message = str(first.get("msg", "invalid value"))
    return f"{location}: {message}" if location else message


def _parse_session_config(payload: dict[str, Any]) -> StreamSessionConfig:
    if payload.get("type") != "session.config":
        raise StreamConfigError(
            "The first message must be a session.config control message."
        )
    try:
        config = StreamSessionConfig.model_validate(payload)
    except ValidationError as exc:
        raise StreamConfigError(_first_validation_error(exc)) from exc
    if config.format != "pcm16le":
        raise StreamConfigError("Only pcm16le audio is supported.")
    if config.channels != 1:
        raise StreamConfigError("Only mono audio is supported.")
    return config


async def _receive_control(websocket: WebSocket, timeout: float) -> dict[str, Any]:
    message = await asyncio.wait_for(websocket.receive(), timeout=timeout)
    if message.get("type") == "websocket.disconnect":
        raise StreamingSessionClosed("Client disconnected during configuration.")
    text = message.get("text")
    if text is None:
        raise StreamConfigError("The first message must be JSON, not audio.")
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise StreamConfigError("The first message is not valid JSON.") from exc
    if not isinstance(payload, dict):
        raise StreamConfigError("The first message must be a JSON object.")
    return payload


async def _handle_control_message(
    session: StreamingSession, emit, text: str
) -> bool:
    """Apply one control message. Returns True when the client asks to close."""
    try:
        payload = json.loads(text)
    except json.JSONDecodeError:
        await _emit_error(
            emit,
            code="invalid_json",
            message="Control messages must be valid JSON.",
            session_id=session.session_id,
            fatal=False,
        )
        return False
    if not isinstance(payload, dict):
        await _emit_error(
            emit,
            code="invalid_message",
            message="Control messages must be JSON objects.",
            session_id=session.session_id,
            fatal=False,
        )
        return False

    message_type = payload.get("type")
    if message_type == "ping":
        await session.ping()
        return False
    if message_type in {"session.close", "session.finish"}:
        return True
    if message_type == "reference.update":
        try:
            await session.update_reference(payload.get("reference_text"))
        except StreamConfigError as exc:
            await _emit_error(
                emit,
                code="invalid_reference",
                message=str(exc),
                session_id=session.session_id,
                fatal=False,
            )
        return False

    await _emit_error(
        emit,
        code="unknown_message",
        message=f"Unknown control message type: {message_type!r}.",
        session_id=session.session_id,
        fatal=False,
    )
    return False


@router.websocket(STREAM_PATH)
async def stream_speech(websocket: WebSocket) -> None:
    principal: StreamPrincipal | None = authenticate_stream_websocket(websocket)
    if principal is None:
        # Reject before accepting: never create a session for an unauthenticated
        # socket, and never leak whether NeMo is reachable.
        await websocket.close(code=1008)
        return

    service = _service(websocket)
    settings = _settings(websocket)
    if service is None or not settings.streaming_enabled:
        await websocket.close(code=1013)
        return

    await websocket.accept()
    send_lock = asyncio.Lock()

    async def emit(event) -> None:
        async with send_lock:
            await websocket.send_text(event.model_dump_json())

    session: StreamingSession | None = None
    reason = "client_disconnect"
    try:
        try:
            payload = await _receive_control(
                websocket, settings.streaming_config_timeout_seconds
            )
            config = _parse_session_config(payload)
            session = await service.open_session(
                _stream_config_from_payload(config), emit
            )
        except asyncio.TimeoutError:
            await _emit_error(
                emit,
                code="config_timeout",
                message="No session.config message was received in time.",
            )
            await websocket.close(code=1008)
            return
        except StreamingCapacityError as exc:
            await _emit_error(emit, code="capacity_reached", message=str(exc))
            await websocket.close(code=1013)
            return
        except (StreamingDisabledError, StreamConfigError) as exc:
            await _emit_error(emit, code="invalid_config", message=str(exc))
            await websocket.close(code=1008)
            return
        except StreamingSessionClosed:
            return
        except NemoASRError as exc:
            logger.warning("NeMo streaming session could not start: %s", exc)
            await _emit_error(
                emit,
                code="nemo_unavailable",
                message="The speech engine is not available.",
            )
            await websocket.close(code=1011)
            return
        except Exception as exc:  # noqa: BLE001 - explicit structured error
            logger.exception("Could not start a streaming session.")
            await _emit_error(
                emit,
                code="start_failed",
                message=f"{type(exc).__name__}: {exc}",
            )
            await websocket.close(code=1011)
            return

        fatal_task = asyncio.create_task(
            session.wait_stopped(), name=f"{session.session_id}-stop-waiter"
        )
        try:
            while True:
                receive_task = asyncio.create_task(websocket.receive())
                done, _ = await asyncio.wait(
                    {receive_task, fatal_task},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if fatal_task in done:
                    receive_task.cancel()
                    await asyncio.gather(receive_task, return_exceptions=True)
                    reason = "backend_error"
                    break

                message = receive_task.result()
                message_type = message.get("type")
                if message_type == "websocket.disconnect":
                    reason = "client_disconnect"
                    break
                if message_type != "websocket.receive":
                    continue

                audio = message.get("bytes")
                if audio is not None:
                    try:
                        await session.feed_audio(audio)
                    except AudioFrameError as exc:
                        await session.fail("invalid_audio_frame", str(exc))
                        reason = "invalid_audio"
                        break
                    except SessionLifetimeExceeded as exc:
                        await session.fail("session_lifetime_exceeded", str(exc))
                        reason = "session_lifetime_exceeded"
                        break
                    except StreamingSessionClosed:
                        reason = "session_closed"
                        break
                    except (StreamingError, NemoASRError) as exc:
                        logger.warning("Streaming feed failed: %s", exc)
                        await session.fail("stream_error", str(exc))
                        reason = "stream_error"
                        break
                    except Exception as exc:  # noqa: BLE001
                        logger.exception("Unexpected streaming feed failure.")
                        await session.fail(
                            "internal_error", f"{type(exc).__name__}: {exc}"
                        )
                        reason = "internal_error"
                        break
                    continue

                text = message.get("text")
                if text is not None and await _handle_control_message(
                    session, emit, text
                ):
                    reason = "client_closed"
                    break
        finally:
            fatal_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await fatal_task
    finally:
        if session is not None:
            await service.close_session(session, reason)
            await _safe_emit(emit, SessionEndedEvent(session_id=session.session_id, reason=reason))
        with contextlib.suppress(Exception):
            await websocket.close()


def _stream_config_from_payload(config: StreamSessionConfig) -> StreamConfig:
    return StreamConfig(
        sample_rate=config.sample_rate,
        frame_ms=config.frame_ms,
        language=config.language,
        reference_text=config.reference_text,
        strictness=config.strictness,
    )


# --------------------------------------------------------------------- demo page
@router.get(STREAM_DEMO_PATH, include_in_schema=False, response_class=HTMLResponse)
async def streaming_demo(request: Request) -> HTMLResponse:
    """Serve the loopback-only demo and mint an HttpOnly WebSocket cookie.

    The API key is never embedded in the page. Browsers cannot set headers on a
    WebSocket handshake, so a short-lived same-origin cookie is used instead.
    """
    settings = _settings(request)
    if not settings.streaming_demo_enabled or not is_loopback_request(request):
        raise HTTPException(status_code=404)

    store = getattr(request.app.state, "stream_demo_tokens", None)
    if not isinstance(store, DemoTokenStore):
        store = DemoTokenStore(settings.streaming_demo_token_ttl_seconds)
        request.app.state.stream_demo_tokens = store

    response = HTMLResponse(_DEMO_HTML)
    response.set_cookie(
        key=DEMO_COOKIE_NAME,
        value=store.mint(),
        max_age=settings.streaming_demo_token_ttl_seconds,
        httponly=True,
        samesite="strict",
        secure=False,
        path=STREAM_PATH,
    )
    response.headers["Cache-Control"] = "no-store"
    return response
