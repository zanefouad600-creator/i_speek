from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ImageGenerationRequest(BaseModel):
    word: str = Field(min_length=1, max_length=100)

    @field_validator("word")
    @classmethod
    def word_must_not_be_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("word must not be empty or whitespace-only.")
        return value


class ImageGenerationResponse(BaseModel):
    """Validated response from the external Kaggle image-generation server.

    The remote server may return the generated image either as a URL or as
    base64 data. At least one of those fields is required. Extra fields are
    preserved so the response can evolve without breaking the local API.
    """

    model_config = ConfigDict(extra="allow")

    word: str
    prompt: str
    status: str = "success"
    image_url: str | None = None
    image_base64: str | None = None
    content_type: str | None = None

    @model_validator(mode="after")
    def image_payload_required(self) -> "ImageGenerationResponse":
        if not self.image_url and not self.image_base64:
            raise ValueError("response must include image_url or image_base64.")
        return self
