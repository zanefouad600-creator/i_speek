"""Unified speech assessment endpoint: NeMo ASR + Pronunciada scoring."""

from __future__ import annotations

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

from app.schemas.speech_assessment import SpeechAssessmentResponse
from app.services.speech_assessment_service import SpeechAssessmentInputError

router = APIRouter(prefix="/api/v1/speech", tags=["speech"])


def _service(request: Request):
    service = getattr(request.app.state, "speech_assessment_service", None)
    if service is None:
        raise HTTPException(
            status_code=503, detail="Speech assessment is not available."
        )
    return service


@router.get("/health")
async def health(request: Request) -> dict:
    manager = getattr(request.app.state, "pronunciation_manager", None)
    service = getattr(request.app.state, "speech_assessment_service", None)
    settings = request.app.state.settings
    return {
        "status": "ready" if service is not None else "unavailable",
        "nemo": {
            "ws_url": settings.nemo_ws_url,
            "model": settings.nemo_asr_model,
            "sample_rate": settings.nemo_sample_rate,
        },
        "pronunciation": manager.status() if manager is not None else None,
    }


@router.post("/assess", response_model=SpeechAssessmentResponse)
async def assess(
    request: Request,
    audio: UploadFile = File(...),
    reference_text: str = Form(...),
    language: str = Form("en"),
    strictness: float | None = Form(None),
):
    """Transcribe with NeMo and score with Pronunciada using the same audio."""
    service = _service(request)

    max_bytes = request.app.state.settings.audio_max_bytes
    data = await audio.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(status_code=413, detail="Audio file is too large.")

    try:
        response = await service.assess(
            data, reference_text, language=language, strictness=strictness
        )
    except SpeechAssessmentInputError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if response.status == "failed":
        # Both models failed; keep the diagnostic body but signal the failure.
        return JSONResponse(
            status_code=503, content=response.model_dump(mode="json")
        )
    return response
