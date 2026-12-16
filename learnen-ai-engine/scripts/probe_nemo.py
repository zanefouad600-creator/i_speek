#!/usr/bin/env python
"""Standalone NeMo-Speech probe for one WAV file (local server only).

Prints the full result as JSON, including the raw completed event. Useful to
inspect the real event payloads and timings without starting the AI Engine.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parents[1]
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from app.core.config import Settings  # noqa: E402
from app.providers.nemo_asr import NemoASRClient  # noqa: E402


async def run(audio: Path, settings: Settings) -> dict:
    client = NemoASRClient(
        settings.nemo_ws_url,
        sample_rate=settings.nemo_sample_rate,
        language=settings.nemo_language,
        timeout_seconds=settings.nemo_timeout_seconds,
        connect_timeout_seconds=settings.nemo_connect_timeout_seconds,
        frame_ms=settings.nemo_frame_ms,
    )
    result = await client.transcribe_wav(audio.read_bytes())
    return result.to_dict()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--audio", type=Path, default=ENGINE_DIR / "tests" / "data" / "e2e_reference.wav"
    )
    args = parser.parse_args()
    payload = asyncio.run(run(args.audio, Settings()))
    print(json.dumps(payload, indent=2, ensure_ascii=False))
    return 0 if payload.get("transcript") else 1


if __name__ == "__main__":
    sys.exit(main())
