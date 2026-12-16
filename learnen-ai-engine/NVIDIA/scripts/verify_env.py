#!/usr/bin/env python3
r"""Verify the isolated NVIDIA/Nemotron development environment.

Checks the Python version, Python dependencies, the native NeMo-Speech.cpp
runtime, the selected GGUF model in the shared cache, and the experiment layout.

Run from anywhere:
    .venv\Scripts\python.exe scripts\verify_env.py
    .venv\Scripts\python.exe scripts\verify_env.py --checksum
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from importlib import metadata
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parents[1]
CONFIG_PATH = BASE_DIR / "config" / "nemotron.json"
ENV_PATH = BASE_DIR / ".env"

# distribution name -> import name
REQUIRED_MODULES = {
    "numpy": "numpy",
    "soundfile": "soundfile",
    "httpx": "httpx",
    "python-dotenv": "dotenv",
    "pytest": "pytest",
}


def load_env() -> None:
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    load_dotenv(ENV_PATH, override=False)


def expand(value: str) -> Path:
    return Path(os.path.expandvars(os.path.expanduser(value)))


def run(command: list[str], timeout: int = 120) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


def find_runtime(requested: str) -> Path | None:
    candidate = expand(requested)
    if candidate.is_file():
        return candidate

    found = shutil.which(requested)
    if found:
        return Path(found)

    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        fallback = (
            Path(local_app_data)
            / "Programs"
            / "NeMoSpeech"
            / "bin"
            / "nemo-speech.exe"
        )
        if fallback.is_file():
            return fallback
    return None


def find_model(cache: Path, artifact: str) -> Path | None:
    override = os.environ.get("NEMOTRON_MODEL_PATH", "").strip()
    if override:
        candidate = expand(override)
        return candidate if candidate.is_file() else None

    if not cache.is_dir():
        return None

    expected = next(cache.rglob(artifact), None)
    if expected is not None:
        return expected
    return next(cache.rglob("*.gguf"), None)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def default_cache_dir() -> Path:
    configured = os.environ.get("NEMO_SPEECH_MODEL_DIR", "").strip()
    if configured:
        return expand(configured)

    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        return Path(local_app_data) / "NeMoSpeech" / "models"
    return BASE_DIR / "models"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--checksum",
        action="store_true",
        help="Verify the GGUF SHA-256 (reads the whole ~667 MiB file).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON instead of text.",
    )
    args = parser.parse_args()

    load_env()
    checks: list[dict[str, Any]] = []

    def add(name: str, ok: bool, detail: str) -> None:
        checks.append({"check": name, "ok": ok, "detail": detail})
        if not args.json:
            print(f"[{'OK  ' if ok else 'FAIL'}] {name}: {detail}")

    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    model_cfg = config["model"]
    runtime_cfg = config["runtime"]

    # ---------------------------------------------------------------- Python
    python_version = sys.version.split()[0]
    add(
        "python",
        (3, 11) <= sys.version_info[:2] <= (3, 12),
        f"{python_version} at {sys.executable}",
    )

    # ---------------------------------------------------------- dependencies
    for distribution, module in REQUIRED_MODULES.items():
        try:
            version = metadata.version(distribution)
        except metadata.PackageNotFoundError:
            version = None

        try:
            __import__(module)
            import_ok = True
        except Exception as exc:  # noqa: BLE001 - report, do not crash
            import_ok = False
            version = f"{version or '?'} (import failed: {exc})"

        add(
            f"dependency:{distribution}",
            bool(version and import_ok),
            version or "not installed",
        )

    # ------------------------------------------------------- selected model
    selected_model = os.environ.get("NEMOTRON_MODEL", model_cfg["id"]).strip()
    add(
        "selected model",
        selected_model in {model_cfg["id"], model_cfg["alias"]},
        selected_model,
    )
    add(
        "target device",
        os.environ.get("NEMOTRON_DEVICE", "cpu").strip().lower() == "cpu",
        os.environ.get("NEMOTRON_DEVICE", "cpu"),
    )

    # -------------------------------------------------------------- runtime
    requested_bin = os.environ.get("NEMO_SPEECH_BIN", runtime_cfg["command"])
    executable = find_runtime(requested_bin)
    if executable is None:
        add(
            "nemo-speech",
            False,
            f"not found (NEMO_SPEECH_BIN={requested_bin!r}); install it or add it to PATH",
        )
    else:
        version_proc = run([str(executable), "--version"])
        version_output = (version_proc.stdout or version_proc.stderr).strip()
        expected_version = runtime_cfg["version"]
        version_ok = (
            version_proc.returncode == 0
            and version_output.endswith(expected_version)
        )
        add(
            "nemo-speech",
            version_ok,
            f"{version_output or 'no version output'} at {executable}",
        )

        if version_ok:
            doctor = run([str(executable), "doctor", "--json"])
            try:
                doctor_info = json.loads(doctor.stdout)
            except json.JSONDecodeError:
                add("nemo-speech doctor", False, "doctor did not return valid JSON")
            else:
                features = doctor_info.get("features", {})
                add(
                    "runtime version",
                    doctor_info.get("version") == expected_version,
                    f"reported {doctor_info.get('version')}",
                )
                add("ASR feature", bool(features.get("asr")), "compiled in")
                add(
                    "HTTP API feature",
                    bool(features.get("http")),
                    "compiled in (for later streaming work)",
                )
                add(
                    "WebSocket feature",
                    bool(features.get("realtime_websocket")),
                    "compiled in (for later streaming work)",
                )
                devices = [
                    str(device.get("name"))
                    for device in doctor_info.get("devices", [])
                ]
                add(
                    "device inventory",
                    bool(devices),
                    ", ".join(devices) or "no devices reported",
                )

    # ---------------------------------------------------------- model cache
    cache_dir = default_cache_dir()
    add("model cache", cache_dir.is_dir(), str(cache_dir))

    model_path = find_model(cache_dir, model_cfg["artifact"])
    if model_path is None:
        add(
            "model artifact",
            False,
            f"{model_cfg['artifact']} not found under {cache_dir}; "
            f"run `nemo-speech pull {model_cfg['alias']}` once",
        )
    else:
        size = model_path.stat().st_size
        add(
            "model artifact",
            size == model_cfg["size_bytes"],
            f"{model_path} ({size:,} bytes)",
        )

        if args.checksum:
            digest = sha256_file(model_path)
            add(
                "model checksum",
                digest == model_cfg["sha256"],
                digest,
            )

        if executable is not None:
            info_proc = run(
                [str(executable), "model", "info", str(model_path), "--json"]
            )
            try:
                model_info = json.loads(info_proc.stdout)
            except json.JSONDecodeError:
                add(
                    "model compatibility",
                    False,
                    "model info did not return valid JSON",
                )
            else:
                add(
                    "model compatibility",
                    bool(model_info.get("runtime_compatible"))
                    and not model_info.get("errors"),
                    f"role={model_info.get('role')} "
                    f"errors={model_info.get('errors') or []}",
                )

    # --------------------------------------------------------------- layout
    for name in ("config", "scripts", "tests", "samples", "results"):
        path = BASE_DIR / name
        add(f"directory:{name}", path.is_dir(), str(path))

    if not ENV_PATH.is_file() and not args.json:
        print("[WARN] .env is not present; defaults and existing environment variables are used.")

    failures = [check for check in checks if not check["ok"]]

    if args.json:
        print(
            json.dumps(
                {"ok": not failures, "checks": checks},
                indent=2,
            )
        )
    else:
        print()
        if failures:
            print(f"{len(failures)} required check(s) failed.")
        else:
            print("All required checks passed.")

    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
