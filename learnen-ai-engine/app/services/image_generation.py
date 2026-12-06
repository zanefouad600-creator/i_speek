from __future__ import annotations

import logging
from urllib.parse import urlparse, urlunparse

import httpx
from pydantic import ValidationError

from app.core.config import Settings
from app.schemas.image_generation import ImageGenerationResponse

logger = logging.getLogger(__name__)


class ImageGenerationError(RuntimeError):
    """Base error for vocabulary image generation."""


class ImageGenerationConfigError(ImageGenerationError):
    """The external Kaggle image-generation server is not configured."""


class ImageGenerationTimeoutError(ImageGenerationError):
    """The external Kaggle image-generation server timed out."""


class ImageGenerationConnectionError(ImageGenerationError):
    """The external Kaggle image-generation server could not be reached."""


class ImageGenerationUpstreamError(ImageGenerationError):
    """The external Kaggle image-generation server returned an error status."""


class ImageGenerationResponseError(ImageGenerationError):
    """The external Kaggle image-generation server returned an invalid response."""


class ImageGenerationService:
    """Single HTTP client for the external Qwen + SANA Kaggle server.

    The service owns all networking. It never loads Qwen or SANA locally and
    never logs the configured URL, which may contain a signed access token.
    """

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def _endpoint_url(self) -> str:
        raw = self._settings.kaggle_ai_url.strip()
        if not raw:
            raise ImageGenerationConfigError(
                "Kaggle image generation is not configured."
            )

        parsed = urlparse(raw)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ImageGenerationConfigError(
                "Kaggle image generation URL must be an absolute HTTP(S) URL."
            )

        path = self._settings.kaggle_ai_generate_path.strip() or "/generate"
        if not path.startswith("/"):
            path = f"/{path}"

        # Join on the path component so query-string tokens survive intact.
        new_path = f"{parsed.path.rstrip('/')}{path}"
        return urlunparse(parsed._replace(path=new_path))

    async def generate(self, word: str) -> ImageGenerationResponse:
        """Forward a vocabulary word to Kaggle and validate its response."""
        url = self._endpoint_url()

        headers = {"Accept": "application/json"}
        api_key = self._settings.kaggle_ai_api_key.strip()
        if api_key:
            headers["X-API-Key"] = api_key

        try:
            async with httpx.AsyncClient(
                timeout=self._settings.kaggle_ai_timeout
            ) as client:
                response = await client.post(
                    url,
                    json={"word": word},
                    headers=headers,
                )
                response.raise_for_status()
        except httpx.TimeoutException as exc:
            logger.warning("Image generation timed out for word %r.", word)
            raise ImageGenerationTimeoutError(
                "Kaggle image generation timed out."
            ) from exc
        except httpx.HTTPStatusError as exc:
            # Log only the status code; the URL may contain a signed token.
            logger.error(
                "Image generation server returned HTTP %s for word %r.",
                exc.response.status_code,
                word,
            )
            raise ImageGenerationUpstreamError(
                "Kaggle image generation failed."
            ) from exc
        except httpx.RequestError as exc:
            logger.warning(
                "Image generation connection failed for word %r (%s).",
                word,
                type(exc).__name__,
            )
            raise ImageGenerationConnectionError(
                "Could not connect to the Kaggle image generation server."
            ) from exc
        except httpx.HTTPError as exc:
            logger.warning(
                "Image generation request failed for word %r (%s).",
                word,
                type(exc).__name__,
            )
            raise ImageGenerationConnectionError(
                "Could not complete the Kaggle image generation request."
            ) from exc

        try:
            payload = response.json()
        except ValueError as exc:
            logger.error(
                "Image generation server returned invalid JSON for word %r.", word
            )
            raise ImageGenerationResponseError(
                "Kaggle returned invalid JSON."
            ) from exc

        try:
            return ImageGenerationResponse.model_validate(payload)
        except ValidationError as exc:
            logger.error(
                "Image generation server returned an invalid response for word %r.",
                word,
            )
            raise ImageGenerationResponseError(
                "Kaggle returned an invalid image response."
            ) from exc
