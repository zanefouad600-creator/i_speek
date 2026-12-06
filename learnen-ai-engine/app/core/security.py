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
import logging
import os

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)

API_KEY_ENV = "AI_ENGINE_API_KEY"
API_KEY_HEADER = "x-api-key"

# Operational endpoints stay open so container/orchestrator probes work without
# credentials. They expose no data and no model internals.
OPEN_PATHS = frozenset(
    {
        "/",
        "/health",
        "/docs",
        "/docs/oauth2-redirect",
        "/redoc",
        "/openapi.json",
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
