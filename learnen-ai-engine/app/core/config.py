from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """إعدادات المحرك. يمكن تجاوزها عبر متغيرات بيئة بادئتها LEARNEN_ أو ملف .env"""

    model_config = SettingsConfigDict(
        env_prefix="LEARNEN_", env_file=".env", extra="ignore"
    )

    app_name: str = "learnen-ai-engine"

    # --- Kokoro (TTS) ---
    kokoro_model_dir: Path = BASE_DIR / "models" / "kokoro-82m"
    kokoro_config_file: str = "config.json"
    kokoro_weights_file: str = "kokoro-v1_0.pth"
    kokoro_voices_dir: str = "voices"

    # "auto" | "cpu" | "cuda" | "mps"
    device: str = "auto"

    # a = American English, b = British English
    default_lang: str = "a"
    default_voice: str = "af_heart"
    default_speed: float = 1.0
    sample_rate: int = 24000

    # --- Wav2Vec2 (Forced Alignment) ---
    alignment_model_dir: Path = (
        BASE_DIR / "models" / "alignment" / "wav2vec2-base-960h"
    )
    alignment_device: str = "auto"
    alignment_sample_rate: int = 16000  # Wav2Vec2 يتوقع 16 kHz

    # --- NVIDIA NeMo-Speech (streaming ASR over WebSocket) ---
    # Points at the local CPU server. The server owns 8080; the AI Engine must
    # therefore bind a different host port (see api_port below).
    nemo_ws_url: str = "ws://127.0.0.1:8080/v1/audio/transcriptions/realtime"
    nemo_asr_model: str = "nemotron-speech-streaming-en-0.6b.q8_0.gguf"
    nemo_sample_rate: int = 16000
    nemo_language: str = "en"
    nemo_timeout_seconds: float = 120.0
    nemo_connect_timeout_seconds: float = 10.0
    nemo_frame_ms: int = 100

    # --- Real-time streaming speech assessment (WebSocket) ---
    # The backend streams PCM16 to NeMo continuously, endpoints utterances
    # locally with an energy VAD, and commits one NeMo segment per utterance.
    streaming_enabled: bool = True
    streaming_max_sessions: int = 4
    streaming_config_timeout_seconds: float = 15.0
    streaming_max_session_seconds: float = 600.0
    streaming_max_frame_bytes: int = 65536
    streaming_analysis_frame_ms: int = 100
    streaming_silence_ms: int = 800
    streaming_pre_roll_ms: int = 250
    streaming_post_roll_ms: int = 150
    streaming_min_utterance_ms: int = 300
    streaming_max_utterance_ms: int = 15000
    streaming_vad_threshold: float = 0.015
    streaming_vad_adaptive: bool = True
    streaming_vad_noise_multiplier: float = 3.0
    streaming_max_pending_finals: int = 4
    streaming_final_timeout_seconds: float = 30.0
    streaming_assessment_concurrency: int = 1
    streaming_assessment_queue_size: int = 4
    streaming_assessment_timeout_seconds: float = 120.0
    streaming_demo_enabled: bool = True
    streaming_demo_token_ttl_seconds: int = 3600

    # --- Local API bind (documentation; the uvicorn CLI flag wins) ---
    api_host: str = "127.0.0.1"
    api_port: int = 8081

    # --- Pronunciada (Pronunciation Assessment) ---
    # مجلد الـ cache الذي تخزّن فيه المكتبة النموذج (يُمرَّر لها عبر PRONUNCIADA_CACHE)
    pronunciation_model_dir: Path = BASE_DIR / "models" / "pronunciation"
    pronunciation_default_language: str = "en"
    pronunciation_precision: str | None = None  # None = الافتراضي (q4 على CPU)
    pronunciation_device: str = "cpu"
    pronunciation_threads: int | None = None
    pronunciation_strictness: float = 0.5
    pronunciation_preload: bool = False  # False = Lazy Loading عند أول طلب
    pronunciation_allow_download: bool = True  # False = لا اتصال بالشبكة أبداً
    pronunciation_max_text_chars: int = 500

    # --- Kaggle Image Generation (Qwen + SANA, external server) ---
    # Base URL of the running Kaggle server. May contain a signed token, so it
    # must never be logged. Empty means the feature is disabled (503).
    kaggle_ai_url: str = ""
    kaggle_ai_generate_path: str = "/generate"
    kaggle_ai_timeout: float = 300.0
    # Optional. When set, it is sent as the X-API-Key header to the Kaggle
    # server. Leave empty when the notebook server has no SANA_API_KEY.
    kaggle_ai_api_key: str = ""

    # --- حدود الصوت المرسل للتقييم ---
    audio_max_bytes: int = 10 * 1024 * 1024
    audio_min_seconds: float = 0.3
    audio_max_seconds: float = 30.0
    audio_min_sample_rate: int = 8000

    # هل يفشل التطبيق إن لم يُحمَّل أي نموذج (Kokoro / Wav2Vec2)؟ (نعم افتراضياً)
    fail_on_model_error: bool = True


@lru_cache
def get_settings() -> Settings:
    return Settings()