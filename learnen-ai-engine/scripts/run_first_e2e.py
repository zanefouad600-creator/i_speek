#!/usr/bin/env python
"""First real end-to-end test: one WAV -> NeMo ASR + Pronunciada.

Runs against the local AI Engine (default http://127.0.0.1:8081). The shared
secret is read from the repository root .env and never printed. Only local
services are contacted; no audio leaves the machine.

Usage:
    .venv\\Scripts\\python.exe scripts/run_first_e2e.py
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import httpx

ENGINE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = ENGINE_DIR.parent
DEFAULT_AUDIO = ENGINE_DIR / "tests" / "data" / "e2e_reference.wav"
DEFAULT_OUTPUT = ENGINE_DIR / "results" / "first_e2e_result.json"
REFERENCE_TEXT = (
    "The student is learning English because clear communication opens new "
    "opportunities."
)


def read_api_key() -> str | None:
    env_file = REPO_ROOT / ".env"
    if not env_file.is_file():
        return None
    for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        if line.strip().startswith("AI_ENGINE_API_KEY="):
            value = line.split("=", 1)[1].strip().strip('"').strip("'")
            return value or None
    return None


def post(client: httpx.Client, base_url: str, audio: Path, headers: dict[str, str]) -> dict:
    with audio.open("rb") as handle:
        response = client.post(
            f"{base_url.rstrip('/')}/api/v1/speech/assess",
            files={"audio": (audio.name, handle, "audio/wav")},
            data={"reference_text": REFERENCE_TEXT, "language": "en"},
            headers=headers,
        )
    try:
        body = response.json()
    except ValueError:
        body = {"detail": response.text}
    if response.status_code >= 400:
        print(f"HTTP {response.status_code}: {json.dumps(body, indent=2)[:4000]}")
        if response.status_code != 503:
            response.raise_for_status()
    return body


def summarize(body: dict) -> None:
    asr = body.get("asr") or {}
    pron = body.get("pronunciation") or {}
    result = pron.get("result") or {}
    sentence = result.get("sentence") or {}
    comparison = body.get("comparison") or {}
    metadata = body.get("metadata") or {}

    print("\n=== Unified assessment ===")
    print(f"overall status          : {body.get('status')}")
    print(f"reference text          : {body.get('reference_text')}")

    print("\n=== NeMo ASR ===")
    print(f"status                  : {asr.get('status')}")
    print(f"transcript              : {asr.get('transcript')}")
    print(f"model                   : {asr.get('model')}")
    print(f"partial events          : {asr.get('partial_events_count')}")
    print(f"word timestamps         : {len(asr.get('word_timestamps') or [])}")
    print(f"commit acknowledged     : {asr.get('commit_acknowledged')}")
    print(f"commit sent             : {asr.get('commit_sent')}")
    print(f"ws connect ms           : {asr.get('connect_ms')}")
    print(f"final latency ms        : {asr.get('latency_ms')}")
    print(f"event types             : {asr.get('event_types')}")
    if asr.get("error"):
        print(f"error                   : {asr.get('error')}")

    print("\n=== Pronunciada ===")
    print(f"status                  : {pron.get('status')}")
    print(f"sentence score          : {sentence.get('score')}")
    print(f"fluency                 : {sentence.get('fluency')}")
    print(f"completeness            : {sentence.get('completeness')}")
    print(f"nativeness              : {sentence.get('nativeness')}")
    print(f"words                   : {len(result.get('words') or [])}")
    print(f"coaching entries        : {len(result.get('coaching') or [])}")
    print(f"warnings                : {len(result.get('warnings') or [])}")
    print(f"latency ms              : {pron.get('latency_ms')}")
    if pron.get("error"):
        print(f"error                   : {pron.get('error')}")

    print("\n=== Comparison ===")
    print(f"similarity              : {comparison.get('similarity')}")
    print(f"matched / ref words     : {comparison.get('matched_words')} / {comparison.get('reference_words')}")
    print(f"missing words           : {comparison.get('missing_words')}")
    print(f"extra words             : {comparison.get('extra_words')}")

    print("\n=== Metadata ===")
    for key in (
        "asr_model",
        "pronunciation_model",
        "device",
        "sample_rate",
        "duration_seconds",
        "total_latency_ms",
    ):
        print(f"{key:<24}: {metadata.get(key)}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8081")
    parser.add_argument("--audio", type=Path, default=DEFAULT_AUDIO)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--timeout", type=float, default=600.0)
    args = parser.parse_args()

    if not args.audio.is_file():
        print(f"Missing test audio: {args.audio}")
        print("Run scripts/generate_test_audio.ps1 first.")
        return 2

    api_key = read_api_key()
    headers = {"X-API-Key": api_key} if api_key else {}
    print(f"POST {args.base_url}/api/v1/speech/assess")
    print(f"audio: {args.audio} ({args.audio.stat().st_size} bytes)")
    print(f"auth  : {'X-API-Key (from root .env)' if api_key else 'disabled'}")

    with httpx.Client(timeout=args.timeout) as client:
        body = post(client, args.base_url, args.audio, headers)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(body, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    summarize(body)
    print(f"\nFull JSON saved to: {args.output}")
    return 0 if body.get("status") in {"completed", "partial"} else 1


if __name__ == "__main__":
    sys.exit(main())
