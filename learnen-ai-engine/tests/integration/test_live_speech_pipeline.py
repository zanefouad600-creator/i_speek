"""Opt-in live integration test: real NeMo + real Pronunciada.

Skipped by default so `pytest` stays fast and hermetic. Run it against the
local services after starting NeMo (8080) and the AI Engine (8081):

    $env:LEARNEN_RUN_LIVE = '1'
    .venv\\Scripts\\python.exe -m pytest tests/integration -q -rs

Only the synthetic clip in tests/data is used. Nothing leaves localhost.
"""

from __future__ import annotations

import os
from pathlib import Path

import httpx
import pytest

ENGINE_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = ENGINE_DIR.parent
AUDIO = ENGINE_DIR / "tests" / "data" / "e2e_reference.wav"
BASE_URL = os.environ.get("LEARNEN_AI_BASE_URL", "http://127.0.0.1:8081")
REFERENCE_TEXT = (
    "The student is learning English because clear communication opens new "
    "opportunities."
)

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(
        os.environ.get("LEARNEN_RUN_LIVE") != "1",
        reason="set LEARNEN_RUN_LIVE=1 to run real local-model tests",
    ),
]


def _api_key() -> str | None:
    env_file = REPO_ROOT / ".env"
    if not env_file.is_file():
        return None
    for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        if line.strip().startswith("AI_ENGINE_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'") or None
    return None


def test_live_unified_assessment():
    if not AUDIO.is_file():
        pytest.skip(f"missing synthetic audio: {AUDIO}")

    key = _api_key()
    headers = {"X-API-Key": key} if key else {}
    with AUDIO.open("rb") as handle:
        response = httpx.post(
            f"{BASE_URL}/api/v1/speech/assess",
            files={"audio": (AUDIO.name, handle, "audio/wav")},
            data={"reference_text": REFERENCE_TEXT, "language": "en"},
            headers=headers,
            timeout=600,
        )

    assert response.status_code in (200, 503), response.text
    body = response.json()
    assert body["status"] in {"completed", "partial"}

    asr = body["asr"]
    assert asr["status"] == "completed", asr.get("error")
    assert asr["transcript"]
    assert asr["partial_events_count"] > 0
    assert len(asr["word_timestamps"]) >= 5

    pron = body["pronunciation"]
    assert pron["status"] == "completed", pron.get("error")
    result = pron["result"]
    assert result["sentence"]["score"] is not None
    assert len(result["words"]) >= 5
    assert any(word["phones"] for word in result["words"])

    assert body["comparison"]["similarity"] is not None
    assert body["comparison"]["similarity"] >= 0.9
    assert body["metadata"]["asr_model"]
    assert body["metadata"]["pronunciation_model"] == "zipa-small-crctc-500k"
