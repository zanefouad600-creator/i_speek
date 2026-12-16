# PowerShell Run Instructions — Streaming Speech Assessment

These commands start the NeMo-Speech server, the FastAPI AI Engine, and serve
the experimental streaming demo. All commands run in PowerShell on Windows.

> **Prerequisites:** The NeMo-Speech server binary and the AI Engine virtual
> environment must already be present on the machine. Service PIDs from prior
> runs may be stale; always check ports before starting.

---

## 0. Verify nothing is already running

```powershell
# Check if NeMo (port 8080) and AI Engine (port 8081) are already listening
Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue
```

If either returns a result, stop that process first or use a different port.

---

## 1. Start the NeMo-Speech server

The NeMo server provides the WebSocket at
`ws://127.0.0.1:8080/v1/audio/transcriptions/realtime`.

```powershell
# Adjust paths to your NeMo installation
$nemoDir = "C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine\NVIDIA\vendor\nemo-speech-0.3.1-windows-x86_64-cpu\nemo-speech-0.3.1-windows-x86_64-cpu"
$nemoExe = Join-Path $nemoDir "bin\nemo-speech-server.exe"  # adjust to actual executable name

# Start NeMo on loopback only, endpointing disabled (backend handles VAD)
Start-Process -FilePath $nemoExe -ArgumentList "--host", "127.0.0.1", "--port", "8080" -WindowStyle Minimized

# Wait for NeMo to be ready
Start-Sleep -Seconds 5
Test-NetConnection -ComputerName 127.0.0.1 -Port 8080
```

> The server must run without `--endpointing` so that the backend's local VAD
> + `input_audio_buffer.commit` performs utterance segmentation. Verify with
> `ws://127.0.0.1:8080/v1/realtime/health` if a health endpoint is available.

---

## 2. Configure environment variables

Create or update `.env` in `learnen-ai-engine/`. Streaming settings have safe
defaults; only override what you need:

```powershell
# Required: NeMo WebSocket URL
$env:LEARNEN_NEMO_WS_URL = "ws://127.0.0.1:8080/v1/audio/transcriptions/realtime"

# Optional: API key for mobile/authenticated clients (leave empty for local dev)
$env:AI_ENGINE_API_KEY = ""   # set a real secret for production/mobile

# Optional: streaming overrides (defaults are safe for local testing)
$env:LEARNEN_STREAMING_ENABLED = "true"
$env:LEARNEN_STREAMING_MAX_SESSIONS = "4"
$env:LEARNEN_STREAMING_SILENCE_MS = "800"
$env:LEARNEN_STREAMING_MAX_SESSION_SECONDS = "600"

# Pronunciada: disable downloads if model is already cached
$env:LEARNEN_PRONUNCIATION_ALLOW_DOWNLOAD = "false"
```

To make these persistent across PowerShell sessions, add them to your
`.env` file or system environment variables.

---

## 3. Start the FastAPI AI Engine

From the repository root:

```powershell
# Activate the virtual environment
. .\learnen-ai-engine\.venv\Scripts\Activate.ps1

# Change to the AI Engine directory
Set-Location .\learnen-ai-engine

# Start the engine on port 8081
python -m uvicorn app.main:app --host 127.0.0.1 --port 8081 --reload
```

The engine will:
- Load TTS (Kokoro) and alignment (Wav2Vec2) engines at startup
- Initialize Pronunciada lazily (loads on first assessment request)
- Register the streaming WebSocket at `ws://127.0.0.1:8081/api/v1/speech/stream`
- Register the demo page at `http://127.0.0.1:8081/api/v1/speech/streaming/demo`
- Log `"Real-time streaming speech assessment"` startup information

Verify startup:

```powershell
# Engine health (no auth required)
curl http://127.0.0.1:8081/health

# API docs (if LEARNEN_AI_DOCS is not disabled)
start http://127.0.0.1:8081/docs
```

---

## 4. Open the experimental streaming demo

The demo page is **loopback-only** and mints an HttpOnly demo cookie. It does
not contain the API key.

```powershell
# Open the demo in the default browser
start http://127.0.0.1:8081/api/v1/speech/streaming/demo
```

### Using the demo

1. Click **"Start microphone"** and grant microphone permission.
2. Type a **reference text** (e.g., `The student is learning English.`) and
   click **Update reference**.
3. Speak. The backend transcribes continuously and automatically scores each
   utterance — no Stop button is needed.
4. Watch partial transcription appear while speaking, then the final
   transcription and pronunciation score after each utterance.
5. Close the tab or refresh to end the session; the backend cleans up all
   in-memory audio.

> The demo is experimental only. All streaming logic is in the backend; the
> page only captures audio and renders events.

---

## 5. Mobile integration (authenticated)

Mobile clients connect to the same WebSocket with `X-API-Key`:

```powershell
# Example connection from a mobile app (conceptual)
# WSS URL:  wss://<ai-engine-host>/api/v1/speech/stream
# Header:   X-API-Key: <server-configured-secret>
# First message (text JSON):
#   {"type":"session.config","sample_rate":16000,"format":"pcm16le","channels":1,"frame_ms":100,"language":"en","reference_text":"..."}
# Then send binary PCM16LE frames continuously.
```

The API key is provisioned by your NestJS backend server-to-server and never
embedded in the mobile application.

---

## 6. Run the test suite

```powershell
. .\learnen-ai-engine\.venv\Scripts\Activate.ps1
Set-Location .\learnen-ai-engine

# Full regression suite (no live models needed)
python -m pytest -q

# Opt-in live integration test (requires NeMo + Pronunciada running)
$env:LEARNEN_RUN_LIVE = "1"
python -m pytest -q -k "live"
```

Expected result (mocked): `132 passed, 2 skipped`.

---

## 7. Stop all services

```powershell
# Stop uvicorn (Ctrl+C in its terminal, or find and stop the process)
Get-Process python | Where-Object { $_.ProcessName -eq "python" } | Stop-Process -Force

# Stop NeMo server
Get-Process nemo-speech* | Stop-Process -Force -ErrorAction SilentlyContinue
```

Or close the terminal windows running each service.

---

## 8. Ports and URLs summary

| Service | URL | Auth |
|---|---|---|
| NeMo-Speech server | `ws://127.0.0.1:8080/v1/audio/transcriptions/realtime` | none (local) |
| AI Engine REST | `http://127.0.0.1:8081` | `X-API-Key` when set |
| Streaming WebSocket | `ws://127.0.0.1:8081/api/v1/speech/stream` | `X-API-Key` or demo cookie |
| Demo page | `http://127.0.0.1:8081/api/v1/speech/streaming/demo` | loopback + cookie |
| API docs | `http://127.0.0.1:8081/docs` | none |
