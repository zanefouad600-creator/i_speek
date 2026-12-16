"""Optional shared-secret authentication for the internal AI Engine API.

The engine is an internal service: it is only meant to be reached by the NestJS
backend over the private Docker network. When ``AI_ENGINE_API_KEY`` is set, every
request except the operational endpoints must present the same value in the
``X-API-Key`` header. The backend sends it from its own server-side environment;
it is never shipped to the mobile application.

When the variable is empty, authentication is disabled and a warning is logged.
That mode exists only for local development convenience; production deployments
must always set a key.
"""

from __future__ import annotations

import hmac
import ipaddress
import logging
import os
import secrets
import threading
import time
from dataclasses import dataclass
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.websockets import WebSocket

logger = logging.getLogger(__name__)

API_KEY_ENV = "AI_ENGINE_API_KEY"
API_KEY_HEADER = "x-api-key"
DEMO_COOKIE_NAME = "learnen_stream_demo"
STREAM_DEMO_PATH = "/api/v1/speech/streaming/demo"

# Operational endpoints stay open so container/orchestrator probes work without
# credentials. They expose no data and no model internals. The demo page is
# listed because it mints a loopback-only, HttpOnly WebSocket cookie; the route
# itself rejects non-loopback clients.
OPEN_PATHS = frozenset(
    {
        "/",
        "/health",
        "/docs",
        "/docs/oauth2-redirect",
        "/redoc",
        "/openapi.json",
        STREAM_DEMO_PATH,
    }
)

PLACEHOLDER_PREFIX = "change-me"


def configure_api_key_auth(app: FastAPI) -> None:
    """Install the X-API-Key middleware when a key is configured."""
    expected = os.environ.get(API_KEY_ENV, "").strip()

    if not expected:
        logger.warning(
            "AI_ENGINE_API_KEY is not set: internal API authentication is "
            "DISABLED. This is only acceptable for local development; never "
            "expose this service without a key."
        )
        return

    if expected.startswith(PLACEHOLDER_PREFIX):
        logger.warning(
            "AI_ENGINE_API_KEY still uses the placeholder value from "
            ".env.example. Replace it with a real secret before deploying."
        )

    @app.middleware("http")
    async def _require_api_key(request: Request, call_next):
        path = request.url.path
        if path in OPEN_PATHS or path.startswith("/docs"):
            return await call_next(request)

        provided = request.headers.get(API_KEY_HEADER, "")
        try:
            authenticated = hmac.compare_digest(provided, expected)
        except TypeError:
            # compare_digest rejects non-ASCII input; treat it as invalid.
            authenticated = False

        if not authenticated:
            return JSONResponse(
                status_code=401,
                content={"detail": "Invalid or missing API key."},
            )
        return await call_next(request)

    logger.info("AI Engine internal API key authentication is enabled.")


# --------------------------------------------------------------- streaming auth
@dataclass(frozen=True)
class StreamPrincipal:
    """How a WebSocket request authenticated."""

    kind: str  # api_key | demo_cookie | dev_loopback


class DemoTokenStore:
    """Short-lived, in-memory tokens for the loopback-only demo page.

    The API key is never written into HTML or JavaScript. The demo page gets an
    HttpOnly cookie; the WebSocket handshake carries it automatically.
    """

    def __init__(self, ttl_seconds: float = 3600.0) -> None:
        self.ttl_seconds = max(30.0, float(ttl_seconds))
        self._tokens: dict[str, float] = {}
        self._lock = threading.Lock()

    def mint(self) -> str:
        token = secrets.token_urlsafe(32)
        expires = time.time() + self.ttl_seconds
        with self._lock:
            self._prune_locked()
            self._tokens[token] = expires
        return token

    def validate(self, token: str | None) -> bool:
        if not token:
            return False
        now = time.time()
        with self._lock:
            expires = self._tokens.get(token)
            if expires is None:
                return False
            if expires < now:
                self._tokens.pop(token, None)
                return False
            return True

    def _prune_locked(self) -> None:
        now = time.time()
        for token, expires in list(self._tokens.items()):
            if expires < now:
                self._tokens.pop(token, None)


def _hostname(value: str | None) -> str | None:
    if not value:
        return None
    try:
        parsed = urlsplit(value if "://" in value else f"//{value}")
    except ValueError:
        return None
    return parsed.hostname


def is_loopback_host(host: str | None) -> bool:
    if not host:
        return False
    host = host.strip("[]").lower()
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def is_loopback_request(request: Request) -> bool:
    """True only for a browser on the same machine using a loopback Host."""
    if request.client is None or not is_loopback_host(request.client.host):
        return False
    return is_loopback_host(_hostname(request.headers.get("host")))


def validate_demo_same_origin(websocket: WebSocket) -> bool:
    """Validate Host, Origin, and loopback for cookie-authenticated sockets."""
    host_header = websocket.headers.get("host")
    origin = websocket.headers.get("origin")
    if not host_header or not origin:
        return False
    if websocket.client is None or not is_loopback_host(websocket.client.host):
        return False

    host = _hostname(host_header)
    if not is_loopback_host(host):
        return False
    try:
        parsed_origin = urlsplit(origin)
        parsed_host = urlsplit(f"//{host_header}")
    except ValueError:
        return False
    if parsed_origin.scheme not in {"http", "https"}:
        return False
    if parsed_origin.hostname != parsed_host.hostname:
        return False
    # Compare the explicit ports only: the demo is served over plain HTTP, and
    # every accepted endpoint is loopback, so the scheme itself is irrelevant.
    if parsed_origin.port != parsed_host.port:
        return False
    return is_loopback_host(parsed_origin.hostname)


def _presented_api_key(websocket: WebSocket) -> str:
    direct = websocket.headers.get(API_KEY_HEADER, "")
    if direct:
        return direct
    authorization = websocket.headers.get("authorization", "")
    prefix = "bearer "
    if authorization.lower().startswith(prefix):
        return authorization[len(prefix) :].strip()
    return ""


def authenticate_stream_websocket(websocket: WebSocket) -> StreamPrincipal | None:
    """Authenticate a WebSocket before accepting it.

    - Native/mobile clients: ``X-API-Key`` (or ``Authorization: Bearer``).
    - Local demo page: loopback + same-origin + valid HttpOnly cookie.
    - No key configured: loopback development only; a browser Origin must still
      be same-origin, so a random public page cannot open a local socket.
    """
    expected = os.environ.get(API_KEY_ENV, "").strip()
    provided = _presented_api_key(websocket)

    if expected:
        try:
            if provided and hmac.compare_digest(provided, expected):
                return StreamPrincipal("api_key")
        except TypeError:
            pass

        store = getattr(websocket.app.state, "stream_demo_tokens", None)
        token = websocket.cookies.get(DEMO_COOKIE_NAME)
        if (
            store is not None
            and store.validate(token)
            and validate_demo_same_origin(websocket)
        ):
            return StreamPrincipal("demo_cookie")
        return None

    # Development mode without a configured key.
    if websocket.client is None or not is_loopback_host(websocket.client.host):
        return None
    if websocket.headers.get("origin") and not validate_demo_same_origin(websocket):
        return None
    return StreamPrincipal("dev_loopback")
