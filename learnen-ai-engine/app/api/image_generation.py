from fastapi import APIRouter, HTTPException, Request

from app.schemas.image_generation import (
    ImageGenerationRequest,
    ImageGenerationResponse,
)
from app.services.image_generation import (
    ImageGenerationConfigError,
    ImageGenerationConnectionError,
    ImageGenerationResponseError,
    ImageGenerationTimeoutError,
    ImageGenerationUpstreamError,
)

router = APIRouter(prefix="/api/v1/images", tags=["images"])


@router.post("/generate", response_model=ImageGenerationResponse)
async def generate_image(
    payload: ImageGenerationRequest,
    request: Request,
) -> ImageGenerationResponse:
    service = getattr(request.app.state, "image_generation_service", None)
    if service is None:
        raise HTTPException(
            status_code=503,
            detail="Image generation is not available.",
        )

    try:
        return await service.generate(payload.word)
    except ImageGenerationConfigError as exc:
        raise HTTPException(
            status_code=503,
            detail="Image generation is not configured.",
        ) from exc
    except ImageGenerationTimeoutError as exc:
        raise HTTPException(
            status_code=504,
            detail="Image generation timed out.",
        ) from exc
    except ImageGenerationConnectionError as exc:
        raise HTTPException(
            status_code=502,
            detail="Could not connect to the image generation server.",
        ) from exc
    except ImageGenerationUpstreamError as exc:
        raise HTTPException(
            status_code=502,
            detail="Image generation server failed.",
        ) from exc
    except ImageGenerationResponseError as exc:
        raise HTTPException(
            status_code=502,
            detail="Invalid response from the image generation server.",
        ) from exc
