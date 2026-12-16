# NVIDIA Nemotron / NeMo-Speech.cpp Experiments

Isolated development environment for **NVIDIA Nemotron Streaming ASR** experiments
inside the LearnEN AI Engine repository.

> **Scope:** environment setup only.
> The first streaming integration test and the audio chunking pipeline are
> intentionally **not implemented**. Work is paused pending approval.

## Why this location

`learnen-ai-engine/NVIDIA/` sits beside the AI Engine application but outside its
Python package and dependency graph. This keeps experimental Nemotron tooling
from changing `app/`, `tests/`, `pyproject.toml`, `uv.lock`, the AI Engine model
cache, or the existing Pronunciada implementation.

The environment targets **Windows CPU** first. GPU support can be added later by
changing configuration once a CUDA-capable NeMo-Speech.cpp build is available.

## Directory layout

```text
learnen-ai-engine/NVIDIA/
├── README.md
├── requirements.txt          # direct Python dependencies (ranges)
├── requirements.lock.txt     # exact installed versions
├── .env.example              # committed configuration template
├── .env                      # local, ignored, created from .env.example
├── .gitignore
├── .venv/                    # isolated Python 3.12 environment (ignored)
├── config/
│   ├── nemotron.json         # selected model/runtime metadata
│   └── asr.cpu.example.yaml  # future NeMo-Speech.cpp CPU ASR config
├── scripts/
│   ├── setup.ps1             # recreate the environment
│   └── verify_env.py         # environment verification
├── tests/
│   └── test_environment.py   # configuration/runtime smoke tests
├── samples/                  # local WAV inputs (audio ignored)
└── results/                  # experiment outputs (ignored)
```

## Prerequisites

| Component | Required | Current |
|---|---|---|
| OS | Windows 10/11 | Windows |
| Python | 3.11–3.12 (AI Engine range) | **3.12.16** in `NVIDIA/.venv` |
| Package manager | `uv` | `0.13.12` |
| Native runtime | NeMo-Speech.cpp | **0.3.1** |
| Runtime path | on `PATH` or `NEMO_SPEECH_BIN` | `%LOCALAPPDATA%\Programs\NeMoSpeech\bin\nemo-speech.exe` |
| Model | `nvidia/nemotron-speech-streaming-en-0.6b` | cached and verified |
| Device | CPU | AMD Ryzen 5 PRO 4650U; no CUDA build |

The model is **not copied** into the repository. Both the CLI and this environment
use the existing NeMoSpeech cache.

## One-time setup

From `learnen-ai-engine/NVIDIA/`:

```powershell
uv venv --python 3.12 .venv
uv pip install --python .\.venv\Scripts\python.exe -r requirements.txt
Copy-Item .env.example .env
```

Or run the wrapper:

```powershell
.\scripts\setup.ps1
```

`setup.ps1` creates/reuses `NVIDIA/.venv`, installs the requirements, creates
`.env` if missing, and runs verification.

## Activate the environment

### PowerShell (recommended)

```powershell
Set-Location C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine\NVIDIA
. .\.venv\Scripts\Activate.ps1
$env:NEMO_SPEECH_MODEL_DIR = "$env:LOCALAPPDATA\NeMoSpeech\models"
```

The leading dot is required: activation must run in the current shell.

### Command Prompt

```bat
cd /d C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine\NVIDIA
.venv\Scripts\activate.bat
set NEMO_SPEECH_MODEL_DIR=%LOCALAPPDATA%\NeMoSpeech\models
```

### Git Bash

```bash
cd /c/Users/zanef/OneDrive/Desktop/AI-learnEN/learnen-ai-engine/NVIDIA
source .venv/Scripts/activate
export NEMO_SPEECH_MODEL_DIR="$LOCALAPPDATA/NeMoSpeech/models"
```

### Without activation

Use the interpreter directly:

```powershell
.\.venv\Scripts\python.exe scripts\verify_env.py
```

Deactivate an activated environment with:

```powershell
deactivate
```

## Verify the environment

```powershell
python --version
python scripts\verify_env.py --checksum
python -m pytest -q
nemo-speech --version
nemo-speech doctor --json
```

Expected result:

- Python reports **3.12.16** from `NVIDIA\.venv`.
- All verification checks pass.
- `pytest` reports **5 passed**.
- `nemo-speech` reports **0.3.1**.
- `doctor` reports CPU, ASR, HTTP, WebSocket, and integrated VAD capabilities.

Use `--json` for machine-readable verification output.

## Installed Python packages

Direct dependencies from `requirements.txt`:

| Package | Version | Purpose |
|---|---:|---|
| `numpy` | 2.5.5 | Audio arrays and future chunk handling |
| `soundfile` | 0.14.0 | WAV read/write |
| `httpx` | 0.29.0 | Future local HTTP API experiments |
| `python-dotenv` | 1.2.4 | `.env` configuration |
| `pytest` | 9.2.0 | Environment tests |

Transitive dependencies are pinned in `requirements.lock.txt`:

```text
anyio==4.16.0
certifi==2026.11.20
cffi==2.1.1
colorama==0.4.6
h11==0.16.0
httpcore==1.0.9
httpx==0.29.0
idna==3.21
iniconfig==2.3.1
numpy==2.5.5
packaging==26.4
pluggy==1.7.0
pycparser==3.12
pygments==2.21.0
pytest==9.2.0
python-dotenv==1.2.4
soundfile==0.14.0
typing-extensions==4.16.0
```

## Selected model and runtime

| Property | Value |
|---|---|
| Model ID | `nvidia/nemotron-speech-streaming-en-0.6b` |
| CLI alias | `nemotron-en` |
| Revision | `ebe59e5a817142986528bbbee5dba8db7b38ed50` |
| Artifact | `nemotron-speech-streaming-en-0.6b.q8_0.gguf` |
| Size | 699,872,960 bytes (667.45 MiB) |
| SHA-256 | `d9a01898d2a611c8764e23a1c2f45e70bbd5a425dc4de93692ac951dd603812d` |
| Tensors | 653 (`q8_0`, `f16`, `f32`) |
| Task / language | ASR / English |
| Model input | 16 kHz, mono (PCM 16-bit supplied) |
| Streaming chunk | 160 ms |
| RNNT right context | 1 (low-latency preset) |
| Runtime | NeMo-Speech.cpp 0.3.1 |
| License | NVIDIA Open Model License |

Cache location:

```text
%LOCALAPPDATA%\NeMoSpeech\models\nvidia\nemotron-speech-streaming-en-0.6b\
  ebe59e5a817142986528bbbee5dba8db7b38ed50\
    nemotron-speech-streaming-en-0.6b.q8_0.gguf
```

`NEMO_SPEECH_MODEL_DIR` changes the cache root. `NEMOTRON_MODEL_PATH` can point at
a specific GGUF file, but the default cache resolution is preferred.

## Configuration

Copy `.env.example` to `.env` and edit only if your installation differs.

| Variable | Default | Meaning |
|---|---|---|
| `NEMO_SPEECH_BIN` | `nemo-speech` | Native CLI name or absolute path |
| `NEMO_SPEECH_MODEL_DIR` | `${LOCALAPPDATA}/NeMoSpeech/models` | Shared model cache |
| `NEMOTRON_MODEL` | `nvidia/nemotron-speech-streaming-en-0.6b` | Selected repository |
| `NEMOTRON_MODEL_ALIAS` | `nemotron-en` | CLI short name |
| `NEMOTRON_MODEL_PATH` | empty | Optional explicit GGUF |
| `NEMOTRON_DEVICE` | `cpu` | Initial execution target |
| `NEMOTRON_LANGUAGE` | `en` | Language hint |
| `NEMOTRON_SAMPLE_RATE` | `16000` | Model input rate |
| `NEMOTRON_CHANNELS` | `1` | Mono input |
| `NEMOTRON_STREAM_CHUNK_MS` | `160` | Future streaming chunk |
| `NEMOTRON_RNNT_RIGHT_CONTEXT` | `1` | Future low-latency preset |
| `NVIDIA_SAMPLES_DIR` | `./samples` | Local inputs |
| `NVIDIA_RESULTS_DIR` | `./results` | Local outputs |
| `NVIDIA_HTTP_HOST` | `127.0.0.1` | Future local server |
| `NVIDIA_HTTP_PORT` | `8089` | Future local server port |

`config/nemotron.json` contains immutable model/runtime metadata. The `.env` file
is local and ignored by Git.

## Isolation guarantees

- The AI Engine’s `.venv` (currently Python 3.11.9) is untouched.
- `learnen-ai-engine/pyproject.toml`, `uv.lock`, `app/`, and `tests/` are untouched.
- Pronunciada and its model cache are untouched.
- NeMo-Speech.cpp and its model cache are read-only dependencies.
- No Docker or new infrastructure is introduced.
- Generated audio, transcripts, and results are ignored by Git.

## Useful runtime commands

These do not start the streaming integration work:

```powershell
nemo-speech --version
nemo-speech doctor --json
nemo-speech model list --json
nemo-speech model info "$env:NEMO_SPEECH_MODEL_DIR\nvidia\nemotron-speech-streaming-en-0.6b\ebe59e5a817142986528bbbee5dba8db7b38ed50\nemotron-speech-streaming-en-0.6b.q8_0.gguf" --json
```

The model can be selected with either form:

```powershell
--model nemotron-en
--model nvidia/nemotron-speech-streaming-en-0.6b
```

## Local HTTP server (Windows CPU)

The helper script handles the common case and restores the verified binary if
antivirus has removed it:

```powershell
./scripts/start_server.ps1
```

It writes logs and a PID file to `results/serve-8080.*`. The equivalent manual
command is:

```powershell
& "$env:LOCALAPPDATA\Programs\NeMoSpeech\bin\nemo-speech.exe" serve `
    --asr-model nemotron-en --device cpu --host 127.0.0.1 --port 8080 --no-ui
```

Then check `GET /health`, `GET /ready`, `GET /version`, and `GET /v1/models`.
The realtime WebSocket route is `/v1/audio/transcriptions/realtime`; it is not
used yet.

### Known local issue: Avast One false positive

Avast One 26.11 flags the NeMo-Speech CLI as `IDP.Generic` and suspends or
quarantines it. This is a false positive: the binary comes from the official
v0.3.1 archive and was verified against the published SHA-256.

Observed on this machine (Avast One 26.11, Windows CPU):

- The CLI is deleted or suspended within seconds of loading the model.
- Exceptions added while Avast was running did **not** take effect on the
  installed `...\bin` folder or on `NVIDIA\vendor`.
- The machine had not been rebooted since the exceptions were added.

To fix it:

1. Avast One → Protection → Quarantine → restore `nemo-speech.exe`
   (`IDP.Generic`).
2. Avast One → Settings → General → Exceptions → add the folders
   `%LOCALAPPDATA%\Programs\NeMoSpeech` and
   `...\learnen-ai-engine\NVIDIA\vendor`.
3. Avast One → Settings → General → Blocked & Allowed apps → allow the
   `nemo-speech.exe` binary.
4. **Reboot Windows** so the exclusions and the cleared path block apply.
5. Run `./scripts/start_server.ps1`.

## Next step (requires approval)

The first implementation task will be a **single determinism-focused streaming
integration test** for the selected model on Windows CPU. It will decide between:

1. the native `nemo-speech transcribe --stream` path, or
2. the local HTTP / WebSocket API (`nemo-speech serve`).

The audio chunking pipeline remains a separate, later task.
