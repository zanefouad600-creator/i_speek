from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import ValidationError

from app.models.pronunciation.pronunciada import PronunciationModelError
from app.schemas.pronunciation import (
    PronunciationHealth,
    PronunciationModelInfo,
    PronunciationRequest,
    PronunciationResponse,
)
from app.services.pronunciation_service import PronunciationInputError

router = APIRouter(prefix="/api/v1/pronunciation", tags=["pronunciation"])


def _manager(request: Request):
    manager = getattr(request.app.state, "pronunciation_manager", None)
    if manager is None:
        raise HTTPException(status_code=503, detail="Pronunciation is not available.")
    return manager


@router.post("/assess", response_model=PronunciationResponse)
async def assess(
    request: Request,
    audio: UploadFile = File(...),
    reference_text: str = Form(...),
    language: str = Form("en"),
    strictness: float | None = Form(None),
) -> PronunciationResponse:
    service = getattr(request.app.state, "pronunciation_service", None)
    if service is None:
        raise HTTPException(status_code=503, detail="Pronunciation is not available.")

    try:
        req = PronunciationRequest(
            reference_text=reference_text, language=language, strictness=strictness
        )
    except ValidationError as exc:
        detail = "; ".join(
            f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors()
        )
        raise HTTPException(status_code=422, detail=detail) from exc

    max_bytes = request.app.state.settings.audio_max_bytes
    data = await audio.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(status_code=413, detail="Audio file is too large.")

    try:
        return await service.assess_async(
            data, req.reference_text, req.language, req.strictness
        )
    except PronunciationInputError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except PronunciationModelError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("/health", response_model=PronunciationHealth)
async def health(request: Request) -> dict:
    return _manager(request).status()


@router.get("/model-info", response_model=PronunciationModelInfo)
async def model_info(request: Request) -> dict:
    return _manager(request).model_info()
