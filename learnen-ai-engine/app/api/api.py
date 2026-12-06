import base64
import hashlib
import logging

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, field_validator

from app.core.audio import decode_wav_bytes, to_wav_bytes
from app.schemas.Alignment import (
    AlignResponse,
    GenerateAndAlignRequest,
    GenerateAndAlignResponse,
    WordTimestamp,
)

logger = logging.getLogger(__name__)

router = APIRouter()


# ============================================================
# REQUEST SCHEMAS
# ============================================================

class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    voice: str = "af_heart"
    speed: float = Field(default=1.0, gt=0, le=2.0)

    @field_validator("text")
    @classmethod
    def text_must_not_be_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("text must not be empty or whitespace-only.")
        return value


# ============================================================
# GENERAL ENDPOINTS
# ============================================================

@router.get("/")
async def root():
    return {
        "message": "Learnen AI Engine is running",
        "status": "ok"
    }


@router.get("/health")
async def health(request: Request):
    if not getattr(request.app.state, "ready", False):
        return JSONResponse(
            status_code=503,
            content={"status": "not_ready"},
        )

    return {
        "status": "ready"
    }


# ============================================================
# KOKORO TEXT-TO-SPEECH
# ============================================================

@router.post("/tts/generate")
async def generate_speech(
    payload: TTSRequest,
    request: Request
):
    service = request.app.state.tts_service

    if service is None or not service.is_ready:
        raise HTTPException(
            status_code=503,
            detail="Kokoro engine is not ready."
        )

    try:
        audio = await run_in_threadpool(
            service.synthesize,
            payload.text,
            payload.voice,
            payload.speed
        )

        if audio.size == 0:
            raise HTTPException(
                status_code=500,
                detail="Kokoro generated empty audio."
            )

        wav_bytes = to_wav_bytes(audio, service.sample_rate)

        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "Content-Disposition": 'attachment; filename="kokoro-output.wav"'
            }
        )

    except HTTPException:
        raise

    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail=str(exc)
        ) from exc

    except Exception as exc:
        logger.exception("TTS generation failed.")

        raise HTTPException(
            status_code=500,
            detail="TTS generation failed."
        ) from exc


# ============================================================
# KOKORO TTS + WORD ALIGNMENT
# ============================================================

@router.post(
    "/tts/generate-and-align",
    response_model=GenerateAndAlignResponse,
)
async def generate_and_align(
    payload: GenerateAndAlignRequest,
    request: Request,
):
    tts_service = request.app.state.tts_service
    alignment_service = request.app.state.alignment_service

    if (
        not getattr(request.app.state, "ready", False)
        or tts_service is None
        or not tts_service.is_ready
        or alignment_service is None
    ):
        raise HTTPException(
            status_code=503,
            detail="TTS and alignment engines are not ready."
        )

    try:
        audio = await run_in_threadpool(
            tts_service.synthesize,
            payload.text,
            payload.voice,
            payload.speed,
        )

        if audio.size == 0:
            raise HTTPException(
                status_code=500,
                detail="Kokoro generated empty audio."
            )

        sample_rate = tts_service.sample_rate

        alignment = await alignment_service.align_async(
            audio,
            sample_rate,
            payload.text,
        )

        wav_bytes = to_wav_bytes(audio, sample_rate)

        return GenerateAndAlignResponse(
            audio_base64=base64.b64encode(wav_bytes).decode("ascii"),
            audio_format="wav",
            sample_rate=sample_rate,
            duration=alignment.duration,
            words=[
                WordTimestamp(
                    word=w.word,
                    start=w.start,
                    end=w.end
                )
                for w in alignment.words
            ],
        )

    except HTTPException:
        raise

    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail=str(exc)
        ) from exc

    except Exception as exc:
        logger.exception("TTS/alignment generation failed.")

        raise HTTPException(
            status_code=500,
            detail="TTS/alignment generation failed."
        ) from exc


# ============================================================
# WORD ALIGNMENT OF EXISTING AUDIO (no synthesis)
# ============================================================

@router.post("/tts/align", response_model=AlignResponse)
async def align_existing_audio(
    request: Request,
    text: str = Form(...),
    audio: UploadFile = File(...),
):
    """Align caller-supplied WAV bytes exactly as received.

    The response carries `audio_sha256` — the SHA-256 of the exact bytes
    that were aligned — so callers can prove the timestamps describe the
    audio they sent (e.g. a stored AudioAsset), not a re-synthesis.
    """
    alignment_service = request.app.state.alignment_service

    if alignment_service is None:
        raise HTTPException(
            status_code=503,
            detail="Alignment engine is not ready."
        )

    if not text or not text.strip():
        raise HTTPException(status_code=422, detail="Text must not be blank.")
    if len(text) > 2000:
        raise HTTPException(
            status_code=422, detail="Text exceeds the 2000 character limit."
        )

    raw_bytes = await audio.read()
    audio_sha256 = hashlib.sha256(raw_bytes).hexdigest()

    try:
        waveform, sample_rate = await run_in_threadpool(
            decode_wav_bytes, raw_bytes
        )
        alignment = await alignment_service.align_async(
            waveform,
            sample_rate,
            text,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Alignment of supplied audio failed.")
        raise HTTPException(
            status_code=500,
            detail="Alignment of supplied audio failed."
        ) from exc

    return AlignResponse(
        duration=alignment.duration,
        sample_rate=sample_rate,
        audio_sha256=audio_sha256,
        words=[
            WordTimestamp(word=w.word, start=w.start, end=w.end)
            for w in alignment.words
        ],
    )

