from pydantic import BaseModel, Field, field_validator


class GenerateAndAlignRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    voice: str | None = None
    speed: float | None = Field(default=None, ge=0.5, le=2.0)

    @field_validator("text")
    @classmethod
    def text_must_not_be_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("text must not be empty or whitespace-only.")
        return value


class WordTimestamp(BaseModel):
    word: str
    start: float
    end: float


class GenerateAndAlignResponse(BaseModel):
    audio_base64: str
    audio_format: str = "wav"
    sample_rate: int
    duration: float
    words: list[WordTimestamp]


class AlignResponse(BaseModel):
    """Alignment of caller-supplied audio — no synthesis is performed."""

    duration: float
    sample_rate: int
    # SHA-256 of the exact audio bytes that were aligned. Callers compare
    # it against the hash of the bytes they sent to prove correspondence.
    audio_sha256: str
    words: list[WordTimestamp]
