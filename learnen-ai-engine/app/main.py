import logging
import os

from fastapi import FastAPI

from app.api.api import router
from app.api.image_generation import router as image_generation_router
from app.api.pronunciation import router as pronunciation_router
from app.api.speech_assessment import router as speech_assessment_router
from app.api.streaming_speech import router as streaming_speech_router
from app.core.lifespan import lifespan
from app.core.security import configure_api_key_auth

logging.basicConfig(level=logging.INFO)


def _docs_enabled() -> bool:
    """OpenAPI docs are a developer aid; disable them in locked-down setups."""
    value = os.environ.get("LEARNEN_AI_DOCS", "true").strip().lower()
    return value not in {"0", "false", "no", "off"}


docs_enabled = _docs_enabled()

app = FastAPI(
    title="Learnen AI Engine",
    lifespan=lifespan,
    docs_url="/docs" if docs_enabled else None,
    redoc_url=None,
    openapi_url="/openapi.json" if docs_enabled else None,
)

# Internal service-to-service authentication (X-API-Key) when configured.
configure_api_key_auth(app)

app.include_router(router)
app.include_router(pronunciation_router)
app.include_router(speech_assessment_router)
app.include_router(streaming_speech_router)
app.include_router(image_generation_router)
