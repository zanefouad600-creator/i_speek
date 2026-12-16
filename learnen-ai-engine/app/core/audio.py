from __future__ import annotations

import io
import wave
from math import gcd

import numpy as np
from scipy.signal import resample_poly


def resample(audio: np.ndarray, orig_sr: int, target_sr: int) -> np.ndarray:
    """إعادة أخذ العينات (مثلاً 24 kHz → 16 kHz)."""
    audio = np.asarray(audio, dtype=np.float32)
    if orig_sr == target_sr:
        return audio
    g = gcd(orig_sr, target_sr)
    return resample_poly(audio, target_sr // g, orig_sr // g).astype(np.float32)


def decode_wav_bytes(data: bytes) -> tuple[np.ndarray, int]:
    """Decode WAV bytes to a mono float32 array and its sample rate.

    Supports 8/16/32-bit PCM, mono or multi-channel (downmixed by mean).
    Raises ValueError for anything that is not a readable, non-empty WAV.
    """
    if not data:
        raise ValueError("Audio file is empty.")
    try:
        with wave.open(io.BytesIO(data), "rb") as f:
            channels = f.getnchannels()
            sampwidth = f.getsampwidth()
            sample_rate = f.getframerate()
            frames = f.readframes(f.getnframes())
    except (wave.Error, EOFError) as exc:
        raise ValueError(f"Audio is not a valid WAV file: {exc}") from exc

    if sample_rate <= 0 or channels <= 0:
        raise ValueError("Audio WAV header is invalid.")
    if sampwidth == 1:
        samples = (np.frombuffer(frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sampwidth == 2:
        samples = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        samples = np.frombuffer(frames, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth} bytes.")

    if channels > 1:
        usable = (samples.size // channels) * channels
        samples = samples[:usable].reshape(-1, channels).mean(axis=1)
    samples = samples.astype(np.float32)
    if samples.size == 0:
        raise ValueError("Audio file contains no samples.")
    return samples, sample_rate


def to_wav_bytes(audio: np.ndarray, sample_rate: int) -> bytes:
    """تحويل مصفوفة float32 (-1..1) إلى ملف WAV أحادي 16-bit."""
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(sample_rate)
        f.writeframes(pcm.tobytes())
    return buf.getvalue()


def pcm16le_to_wav_bytes(pcm: bytes, sample_rate: int) -> bytes:
    """Wrap raw little-endian PCM16 samples in a mono WAV container.

    This is the streaming path: the client sends PCM16, the backend keeps the
    exact original samples and wraps them for Pronunciada without re-synthesis.
    """
    if not pcm:
        raise ValueError("PCM audio is empty.")
    if len(pcm) % 2:
        raise ValueError("PCM16 audio must contain an even number of bytes.")
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    return to_wav_bytes(samples, sample_rate)