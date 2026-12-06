from __future__ import annotations

import io
from dataclasses import dataclass


class AudioValidationError(ValueError):
    """ملف الصوت غير صالح للتقييم."""


@dataclass(frozen=True)
class AudioInfo:
    sample_rate: int
    channels: int
    frames: int
    duration: float
    subtype: str


def validate_wav(
    data: bytes,
    *,
    max_bytes: int,
    min_seconds: float,
    max_seconds: float,
    min_sample_rate: int = 8000,
) -> AudioInfo:
    """يتحقق من أن البيانات ملف WAV مكتمل وضمن الحدود المسموحة."""
    import soundfile as sf

    if not data:
        raise AudioValidationError("Audio file is empty.")
    if len(data) > max_bytes:
        raise AudioValidationError(f"Audio file is larger than {max_bytes} bytes.")
    if data[:4] not in (b"RIFF", b"RF64") or data[8:12] != b"WAVE":
        raise AudioValidationError("Audio must be a WAV file.")

    try:
        info = sf.info(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        raise AudioValidationError(f"Cannot read WAV file: {exc}") from exc

    if info.format != "WAV":
        raise AudioValidationError("Audio must be a WAV file.")
    if info.channels not in (1, 2):
        raise AudioValidationError("Audio must be mono or stereo.")
    if info.samplerate < min_sample_rate:
        raise AudioValidationError(
            f"Sample rate {info.samplerate} Hz is below {min_sample_rate} Hz."
        )
    if info.frames <= 0:
        raise AudioValidationError("Audio contains no samples.")

    duration = info.frames / info.samplerate
    if duration < min_seconds:
        raise AudioValidationError(f"Audio is shorter than {min_seconds} s.")
    if duration > max_seconds:
        raise AudioValidationError(f"Audio is longer than {max_seconds} s.")

    return AudioInfo(
        sample_rate=int(info.samplerate),
        channels=int(info.channels),
        frames=int(info.frames),
        duration=round(duration, 3),
        subtype=str(info.subtype),
    )
