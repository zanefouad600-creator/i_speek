from typing import Any

from pydantic import BaseModel, Field


class PronunciationRequest(BaseModel):
    reference_text: str = Field(min_length=1, max_length=2000)
    language: str = "en"
    strictness: float | None = Field(default=None, ge=0.0, le=1.0)


class PhoneAssessment(BaseModel):
    ipa: str
    prob: float
    start: float
    end: float
    heard: str | None = None  # الصوت الذي سُمع بدلاً من المتوقع ("" = محذوف)


class SyllableAssessment(BaseModel):
    text: str
    start: float
    end: float
    tone_expected: int | None = None
    tone_heard: int | None = None
    tone_prob: float | None = None
    stress_expected: int | None = None
    stress_prob: float | None = None
    prob: float | None = None


class WordAssessment(BaseModel):
    text: str
    prob: float
    score: float  # 0-100
    start: float
    end: float
    omitted: bool = False
    present_prob: float | None = None
    sounds_prob: float | None = None
    stress_prob: float | None = None
    tone_prob: float | None = None
    length_prob: float | None = None
    phones: list[PhoneAssessment] = []
    syllables: list[SyllableAssessment] = []


class SentenceAssessment(BaseModel):
    prob: float
    score: float  # 0-100
    strictness: float
    fluency: float | None = None
    completeness: float | None = None
    nativeness: float | None = None
    scores: dict[str, float] = {}


class ProcessingMetadata(BaseModel):
    model: str
    precision: str | None = None
    language: str
    audio_duration: float
    audio_sample_rate: int
    audio_channels: int
    processing_ms: float
    timing_ms: dict[str, float] = {}


class PronunciationResponse(BaseModel):
    language: str
    reference_text: str
    sentence: SentenceAssessment
    words: list[WordAssessment]
    coaching: list[dict[str, Any]] = []
    warnings: list[str] = []
    audio_quality: dict[str, Any] | None = None
    metadata: ProcessingMetadata


class PronunciationHealth(BaseModel):
    status: str  # idle | ready | error
    loaded_languages: list[str]
    errors: dict[str, str] = {}


class PronunciationModelInfo(BaseModel):
    library: str
    library_version: str | None = None
    model: str
    precision: str
    device: str
    cache_dir: str
    model_cached: bool | None = None
    default_language: str
    supported_languages: list[str]
    loaded_languages: list[str]
    lazy_loading: bool
    allow_download: bool
