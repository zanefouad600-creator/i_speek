from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI

from app.core.config import get_settings
from app.core.security import DemoTokenStore
from app.models.alignment.wav2vec2 import Wav2Vec2Engine, Wav2Vec2LoadError
from app.models.pronunciation.pronunciation_manager import PronunciationManager
from app.models.tts.kokoro import KokoroEngine, KokoroLoadError
from app.pipelines.alignment_pipeline import AlignmentPipeline
from app.providers.nemo_asr import NemoASRClient
from app.services.alignment_service import AlignmentService
from app.services.image_generation import ImageGenerationService
from app.services.pronunciation_service import PronunciationService
from app.services.speech_assessment_service import SpeechAssessmentService
from app.services.streaming_speech_service import StreamingSpeechService
from app.services.tts_service import TTSService

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    app.state.settings = settings
    # External HTTP service: no model is loaded locally.
    app.state.image_generation_service = ImageGenerationService(settings)
    app.state.tts_engine = None
    app.state.alignment_engine = None
    app.state.tts_service = None
    app.state.alignment_service = None
    app.state.pronunciation_manager = None
    app.state.pronunciation_service = None
    app.state.nemo_client = None
    app.state.speech_assessment_service = None
    app.state.streaming_service = None
    app.state.stream_demo_tokens = None
    app.state.ready = False

    # ---------- Startup: تحميل النماذج مرة واحدة ----------
    tts_engine = KokoroEngine(settings)
    alignment_engine = Wav2Vec2Engine(settings)

    loaded = []
    first_error: Exception | None = None
    for name, engine in (("Kokoro", tts_engine), ("Wav2Vec2", alignment_engine)):
        try:
            await asyncio.to_thread(engine.load)
            loaded.append(engine)
        except (KokoroLoadError, Wav2Vec2LoadError) as exc:
            logger.exception("%s failed to load.", name)
            engine.close()
            first_error = first_error or exc
            if settings.fail_on_model_error:
                break

    if first_error is not None and settings.fail_on_model_error:
        for engine in loaded:
            engine.close()
        raise first_error  # التطبيق لا يبدأ ولا يعلن الجاهزية

    if tts_engine.is_ready:
        app.state.tts_engine = tts_engine
        app.state.tts_service = TTSService(tts_engine)
    if alignment_engine.is_ready:
        app.state.alignment_engine = alignment_engine
        app.state.alignment_service = AlignmentService(AlignmentPipeline(alignment_engine))
    app.state.ready = tts_engine.is_ready and alignment_engine.is_ready

    # ---------- Pronunciada: Lazy Loading (لا يؤثر على ready) ----------
    pronunciation_manager = PronunciationManager(settings)
    app.state.pronunciation_manager = pronunciation_manager
    app.state.pronunciation_service = PronunciationService(pronunciation_manager, settings)
    if settings.pronunciation_preload:
        try:
            await asyncio.to_thread(
                pronunciation_manager.get, settings.pronunciation_default_language
            )
        except Exception:  # noqa: BLE001
            logger.warning("Pronunciada preload failed; will retry on first request.")

    # ---------- NeMo ASR client + unified speech assessment ----------
    # No connection is opened at startup; the WebSocket is created per request.
    nemo_client = NemoASRClient(
        settings.nemo_ws_url,
        sample_rate=settings.nemo_sample_rate,
        language=settings.nemo_language,
        timeout_seconds=settings.nemo_timeout_seconds,
        connect_timeout_seconds=settings.nemo_connect_timeout_seconds,
        frame_ms=settings.nemo_frame_ms,
    )
    app.state.nemo_client = nemo_client
    app.state.speech_assessment_service = SpeechAssessmentService(
        nemo_client, app.state.pronunciation_service, settings
    )

    # ---------- Real-time streaming speech assessment ----------
    # Sessions open their own NeMo socket lazily; this only creates the bounded
    # registry and the short-lived demo-token store.
    app.state.stream_demo_tokens = DemoTokenStore(
        settings.streaming_demo_token_ttl_seconds
    )
    app.state.streaming_service = StreamingSpeechService(
        settings, app.state.pronunciation_service
    )

    try:
        yield
    finally:
        # ---------- Shutdown ----------
        app.state.ready = False
        streaming_service = app.state.streaming_service
        if streaming_service is not None:
            await streaming_service.shutdown()
        for key in ("tts_engine", "alignment_engine"):
            engine = getattr(app.state, key)
            if engine is not None:
                await asyncio.to_thread(engine.close)
        if app.state.pronunciation_manager is not None:
            await asyncio.to_thread(app.state.pronunciation_manager.close)
        app.state.tts_service = None
        app.state.alignment_service = None
        app.state.pronunciation_service = None
        app.state.pronunciation_manager = None
        app.state.speech_assessment_service = None
        app.state.nemo_client = None
        app.state.streaming_service = None
        app.state.stream_demo_tokens = None
        app.state.image_generation_service = None
        app.state.tts_engine = None
        app.state.alignment_engine = None
        logger.info("Shutdown complete.")
