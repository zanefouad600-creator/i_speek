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