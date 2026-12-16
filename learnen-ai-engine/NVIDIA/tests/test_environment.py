from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

BASE_DIR = Path(__file__).resolve().parents[1]


def load_config() -> dict:
    return json.loads((BASE_DIR / "config" / "nemotron.json").read_text(encoding="utf-8"))


def test_python_version_matches_engine_range() -> None:
    assert (3, 11) <= sys.version_info[:2] <= (3, 12)


def test_config_selects_nemotron_english_and_cpu_runtime() -> None:
    config = load_config()

    assert config["model"]["id"] == "nvidia/nemotron-speech-streaming-en-0.6b"
    assert config["model"]["alias"] == "nemotron-en"
    assert config["model"]["language"] == "en"
    assert config["model"]["sample_rate_hz"] == 16000
    assert config["runtime"]["name"] == "NeMo-Speech.cpp"
    assert config["runtime"]["version"] == "0.3.1"
    assert config["runtime"]["device"] == "cpu"
    assert config["streaming"]["chunk_ms"] == 160


def test_env_example_contains_required_keys() -> None:
    text = (BASE_DIR / ".env.example").read_text(encoding="utf-8")
    required = {
        "NEMO_SPEECH_BIN",
        "NEMO_SPEECH_MODEL_DIR",
        "NEMOTRON_MODEL",
        "NEMOTRON_MODEL_ALIAS",
        "NEMOTRON_DEVICE",
        "NEMOTRON_SAMPLE_RATE",
        "NVIDIA_SAMPLES_DIR",
        "NVIDIA_RESULTS_DIR",
    }
    for key in required:
        assert key in text, f"missing {key} from .env.example"


def test_nemo_speech_reports_expected_version() -> None:
    executable = shutil.which(os.environ.get("NEMO_SPEECH_BIN", "nemo-speech"))
    if executable is None:
        pytest.skip("nemo-speech is not on PATH")

    result = subprocess.run(
        [executable, "--version"],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert result.returncode == 0
    assert result.stdout.strip().endswith("0.3.1")


def test_selected_model_is_cached_with_expected_size() -> None:
    config = load_config()
    local_app_data = os.environ.get("LOCALAPPDATA")
    if not local_app_data:
        pytest.skip("LOCALAPPDATA is not available")

    cache_value = os.environ.get(
        "NEMO_SPEECH_MODEL_DIR",
        str(Path(local_app_data) / "NeMoSpeech" / "models"),
    )
    cache = Path(os.path.expandvars(os.path.expanduser(cache_value)))
    artifact = config["model"]["artifact"]

    matches = list(cache.rglob(artifact)) if cache.is_dir() else []
    if not matches:
        pytest.skip(f"{artifact} is not cached under {cache}")

    assert matches[0].stat().st_size == config["model"]["size_bytes"]
