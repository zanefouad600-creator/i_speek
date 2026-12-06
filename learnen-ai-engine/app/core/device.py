"""Explicit torch device selection with a clear failure mode.

``auto`` keeps the historical behaviour (CUDA, then MPS, then CPU). An explicit
``cpu``/``cuda``/``mps`` request is validated up front so a GPU deployment that
is misconfigured fails immediately with an actionable message instead of
surfacing an opaque torch error during the first inference, and never silently
falls back to a different device than the operator asked for.
"""

from __future__ import annotations

from typing import Any

SUPPORTED_DEVICES = ("auto", "cpu", "cuda", "mps")


def resolve_device(requested: str, torch: Any) -> str:
    normalized = (requested or "auto").strip().lower()

    if normalized == "":
        normalized = "auto"

    if normalized not in SUPPORTED_DEVICES:
        raise RuntimeError(
            f"Unsupported device '{requested}'. "
            f"Expected one of: {', '.join(SUPPORTED_DEVICES)}."
        )

    if normalized == "auto":
        if torch.cuda.is_available():
            return "cuda"
        mps = getattr(torch.backends, "mps", None)
        if mps is not None and mps.is_available():
            return "mps"
        return "cpu"

    if normalized == "cuda" and not torch.cuda.is_available():
        raise RuntimeError(
            "Device 'cuda' was requested but CUDA is not available. Check that "
            "the NVIDIA driver and NVIDIA Container Toolkit are installed, that "
            "the container was started with a GPU reservation, and that the "
            "PyTorch build matches the installed CUDA runtime. Use CPU "
            "(LEARNEN_DEVICE=cpu) otherwise."
        )

    if normalized == "mps":
        mps = getattr(torch.backends, "mps", None)
        if mps is None or not mps.is_available():
            raise RuntimeError(
                "Device 'mps' was requested but the Metal backend is not "
                "available on this machine. Use CPU (LEARNEN_DEVICE=cpu) "
                "instead."
            )

    return normalized
