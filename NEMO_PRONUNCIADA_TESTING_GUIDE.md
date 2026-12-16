# NeMo-Speech + Pronunciada - Full Report and Testing Guide

**Last verified:** 2026-12-11
**Scope:** local, synthetic-audio integration of NVIDIA NeMo-Speech streaming ASR
and Pronunciada pronunciation assessment inside the existing FastAPI AI Engine.
**Status:** both services running on loopback; default tests and opt-in live test green.

---

## 1. What was built

One HTTP endpoint accepts a WAV file plus the text the learner was supposed to
say, and returns three separate things:

1. **Reference text** - what was expected (provided by the caller).
2. **ASR transcript** - what NeMo heard (no reference text is given to NeMo).
3. **Pronunciation assessment** - how well the audio matches the reference text
   (Pronunciada receives the original audio and the reference text only).

The endpoint is:

```text
POST /api/v1/speech/assess
GET  /api/v1/speech/health
```

Service layout:

| Service | Host bind | Purpose |
|---|---|---|
| NeMo-Speech 0.3.1 | `127.0.0.1:8080` | Local streaming ASR over WebSocket |
| FastAPI AI Engine | `127.0.0.1:8081` | Orchestrates ASR + pronunciation |
| Docker AI Engine | container `8080` | Unchanged internally; host publishes `8081:8080` |

---

## 2. Architecture

```text
                    one WAV + reference_text
                              |
              +---------------+---------------+
              |                               |
              v                               v
   NeMo-Speech WebSocket              Pronunciada (existing service)
   /v1/audio/transcriptions/realtime  scorer.score(audio, reference_text)
              |                               |
              v                               v
   transcript + partials +            sentence / word / phone /
   word timestamps                    syllable / coaching / audio_quality
              |                               |
              +---------------+---------------+
                              v
              SpeechAssessmentService (independent statuses)
                              v
              POST /api/v1/speech/assess (one JSON body)
```

Design rules enforced in code:

- Pronunciada never receives the NeMo transcript or NeMo timestamps.
- The reference text, transcript, and pronunciation result are separate fields.
- Each model has its own `status` and `latency_ms`; one failure does not hide the
  other result.
- Both models run concurrently with `asyncio.gather`.
- NeMo's WebSocket is opened per request; no connection or model is held at
  startup by the AI Engine.
- Pronunciada keeps its existing lazy-loading / cache behavior.

---

## 3. How it works

### 3.1 Request lifecycle

1. Client sends `multipart/form-data`:
   - `audio` - WAV file
   - `reference_text` - expected sentence
   - `language` - default `en`
   - `strictness` - optional, default from settings
   - header `X-API-Key` - required when `AI_ENGINE_API_KEY` is set
2. Authentication middleware checks the API key.
3. The route rejects audio larger than `audio_max_bytes` (10 MB) with HTTP 413.
4. `SpeechAssessmentService` checks that `reference_text` is non-empty and
   validates the WAV:
   - duration 0.3-30 seconds
   - sample rate at least 8 kHz
   - valid WAV container
5. Both models run at the same time:
   - **NeMo path:** decode WAV -> mono float32 -> resample to 16 kHz -> PCM16LE
     -> 100 ms frames -> WebSocket -> commit -> collect deltas until the
     `completed` event.
   - **Pronunciada path:** `PronunciationService.assess_async(...)` with the
     original WAV bytes and the explicit reference text.
6. The service compares reference text vs transcript word by word.
7. Overall status:
   - `completed` - both models succeeded
   - `partial` - exactly one succeeded
   - `failed` - both failed (HTTP 503, body still contains diagnostics)
8. Response includes per-model statuses, errors, latencies, and NeMo raw events.

### 3.2 NeMo WebSocket protocol used

```text
connect
  <- session.created
  -> session.update {sample_rate:16000, language:"en", word_timestamps:true}
  <- session.updated
  -> binary PCM16LE frames (100 ms each)
  -> input_audio_buffer.commit
  <- conversation.item.input_audio_transcription.delta   (repeated)
  <- conversation.item.input_audio_transcription.completed
```

Important nuance: this NeMo build does **not** emit an explicit
`input_audio_buffer.committed` event. The client therefore reports:

- `commit_sent: true`
- `commit_acknowledged: false`

The final transcript proves the commit was processed. The client does not fake
an acknowledgement.

### 3.3 How Pronunciada is used

- Model: `zipa-small-crctc-500k`, precision `q4`, CPU.
- The existing `PronunciationManager` / `PronunciationService` is reused; no
  second loader was added.
- Lazy loading: the English model loads on the first request, then stays warm.
- Offline mode: when `LEARNEN_PRONUNCIATION_ALLOW_DOWNLOAD=false`, the library
  uses only the cached model. The cache must already exist.
- Output: sentence scores, word scores, phones, syllables, coaching entries,
  audio quality, warnings, and timing metadata.

### 3.4 Text comparison

The transcript and reference are lowercased and tokenized with `[a-z0-9']+`,
then compared with `difflib.SequenceMatcher`. The response reports:

- `similarity` (0.0-1.0)
- `matched_words`
- `missing_words` (in reference, not in transcript)
- `extra_words` (in transcript, not in reference)

Punctuation and capitalization do not count against the match.

### 3.5 Why the clocks stay separate

NeMo and Pronunciada align independently. Example from the same clip:

| Word | NeMo start | Pronunciada start |
|---|---:|---:|
| The | 0.160 s | 0.110 s |
| communication | 2.960 s | 2.510 s |
| opportunities | 4.320 s | 4.050 s |

The integration never merges or reconciles these timestamps.

---

## 4. API contract

### 4.1 Health

```http
GET /api/v1/speech/health
X-API-Key: <key>
```

Returns NeMo URL/model/sample rate and Pronunciada manager status.

### 4.2 Assess

```http
POST /api/v1/speech/assess
X-API-Key: <key>
Content-Type: multipart/form-data

audio=<file>
reference_text=<expected sentence>
language=en
strictness=0.5          (optional)
```

Limits: max 10 MB, 0.3-30 s, sample rate >= 8 kHz, reference text <= 500 chars
(pronunciation setting).

Response shape:

```json
{
  "status": "completed | partial | failed",
  "reference_text": "...",
  "asr": {
    "status": "completed | failed | skipped",
    "transcript": "...",
    "partial_events_count": 35,
    "partial_transcripts": ["..."],
    "word_timestamps": [{"text": "The", "start": 0.16, "end": 0.24}],
    "latency_ms": 5140.5,
    "connect_ms": 4.2,
    "audio_seconds": 5.785,
    "model": "nemotron-speech-streaming-en-0.6b.q8_0.gguf",
    "sample_rate": 16000,
    "commit_sent": true,
    "commit_acknowledged": false,
    "event_types": ["..."],
    "session_created": {"...": "..."},
    "session_updated": {"...": "..."},
    "raw_completed_event": {"...": "..."},
    "error": null
  },
  "pronunciation": {
    "status": "completed | failed | skipped",
    "result": {
      "language": "en",
      "reference_text": "...",
      "sentence": {
        "prob": 0.9896,
        "score": 99.0,
        "strictness": 0.5,
        "fluency": 0.9341,
        "completeness": 1.0,
        "nativeness": 0.8697,
        "scores": {"accuracy": 0.8866, "fluency": 0.9341, "prosodic": 0.8741, "total": 0.8415}
      },
      "words": [{"text": "The", "score": 99.7, "phones": ["..."], "start": 0.11, "end": 0.19}],
      "coaching": ["..."],
      "warnings": [],
      "audio_quality": {"snr_db": 105.13, "issues": []},
      "metadata": {"model": "zipa-small-crctc-500k", "precision": "q4", "processing_ms": 379.5}
    },
    "latency_ms": 382.0,
    "error": null
  },
  "comparison": {
    "similarity": 1.0,
    "reference_words": 11,
    "recognized_words": 11,
    "matched_words": 11,
    "missing_words": [],
    "extra_words": [],
    "error": null
  },
  "metadata": {
    "asr_model": "nemotron-speech-streaming-en-0.6b.q8_0.gguf",
    "pronunciation_model": "zipa-small-crctc-500k",
    "device": "cpu",
    "sample_rate": 16000,
    "duration_seconds": 5.785,
    "total_latency_ms": 5152.0,
    "asr_latency_ms": 5140.5,
    "pronunciation_latency_ms": 382.0
  }
}
```

`asr.latency_ms` is measured from the commit send to the final transcript, not
from the start of the HTTP request. `metadata.total_latency_ms` is the whole
orchestrated request.

---

## 5. Verified results

### 5.1 Models and audio

| Item | Value |
|---|---|
| Audio | `tests/data/e2e_reference.wav` |
| Properties | 16 kHz, mono, PCM16, 5.785 s, 185,198 bytes |
| Source | Windows SAPI voice (Microsoft Zira en-US), local only |
| NeMo model | `nemotron-speech-streaming-en-0.6b.q8_0.gguf` |
| Pronunciada model | `zipa-small-crctc-500k`, q4, CPU |

### 5.2 NeMo output

```text
Reference: The student is learning English because clear communication opens new opportunities.
Transcript: The student is learning English because clear communication opens new opportunities
```

- 35 delta events
- 15 non-empty partial fragments
- 11 word timestamps
- `commit_sent: true`, `commit_acknowledged: false`
- Only difference: final period, ignored by the comparison

### 5.3 Pronunciada output

| Field | Value |
|---|---:|
| Sentence score | **99.0** |
| Probability | 0.9896 |
| Fluency | 0.9341 |
| Completeness | 1.0 |
| Nativeness | 0.8697 |
| Accuracy | 0.8866 |
| Prosodic | 0.8741 |
| Words returned | 11 |
| Coaching entries | 2 (both on `opportunities`) |
| Warnings | 0 |

Coaching detail: a `substitution` where the expected final `/z/` was not heard,
and a `mispronounced_word` entry, both with `error_prob` 0.5596. This is most
likely a synthetic-voice artifact, not a learner error.

### 5.4 Timing (observed)

| Run | ASR | Pronunciada | Total |
|---|---:|---:|---:|
| Main cold | 6,996.8 ms | 7,094.3 ms (inference 1,090.9 ms) | 7,097.6 ms |
| Main warm | 5,140.5 ms | 382.0 ms (inference 379.5 ms) | 5,152.0 ms |
| Post-restart cold | 12,944.7 ms | 8,630.3 ms | 12,972.4 ms |
| Post-restart warm | 10,539.0 ms | 412.3 ms | 10,554.0 ms |
| Post-restart warm | 9,163.9 ms | 403.0 ms | 9,176.6 ms |

The first Pronunciada request includes roughly 6 seconds of one-time model
initialization. NeMo is slower on this CPU than real time; the post-restart
increase is consistent with host CPU contention, not a correctness change.

### 5.5 Tests

```text
Default suite: 105 passed, 2 skipped in 6.36 s
Live suite:    1 passed in 10.82 s
```

The skips are the pre-existing `nemo-speech` PATH check and the opt-in live
test. No failure was suppressed.

---

## 6. How to test it

All commands are Windows PowerShell, from the repository root unless noted.

### 6.1 Prerequisites

- NeMo vendor build exists at
  `learnen-ai-engine\NVIDIA\vendor\nemo-speech-0.3.1-windows-x86_64-cpu\nemo-speech-0.3.1-windows-x86_64-cpu\bin`
- Python virtualenv exists at `learnen-ai-engine\.venv`
- Pronunciada model is already cached under
  `learnen-ai-engine\models\pronunciation`
- Root `.env` contains `AI_ENGINE_API_KEY`
- Ports 8080 and 8081 are free

### 6.2 Start NeMo (terminal 1)

```powershell
$nemoBin = 'C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine\NVIDIA\vendor\nemo-speech-0.3.1-windows-x86_64-cpu\nemo-speech-0.3.1-windows-x86_64-cpu\bin'
Push-Location $nemoBin
& '.\nemo-speech-live.exe' serve --asr-model nemotron-en --device cpu --host 127.0.0.1 --port 8080 --no-ui
```

Wait until this returns 200:

```powershell
Invoke-RestMethod 'http://127.0.0.1:8080/ready'
# {"capabilities":["asr"],"device":"cpu","ready":true}
```

### 6.3 Start the AI Engine (terminal 2)

```powershell
cd C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine
$env:LEARNEN_PRONUNCIATION_ALLOW_DOWNLOAD = 'false'
$env:LEARNEN_AI_DOCS = 'false'
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run_dev.ps1
```

`run_dev.ps1` binds `127.0.0.1:8081`, reads `AI_ENGINE_API_KEY` from the root
`.env`, and never prints the key. Wait for:

```powershell
Invoke-RestMethod 'http://127.0.0.1:8081/health'
# {"status":"ready"}
```

### 6.4 Generate the synthetic clip (optional, already present)

```powershell
cd C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\generate_test_audio.ps1
```

This uses the built-in Windows voice and ffmpeg; no network is used.

### 6.5 Run the full end-to-end test

```powershell
cd C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine
.\.venv\Scripts\python.exe scripts\run_first_e2e.py
```

Expected console summary:

```text
overall status          : completed
transcript              : The student is learning English because clear communication opens new opportunities
partial events          : 35
word timestamps         : 11
sentence score          : 99.0
similarity              : 1.0
```

The full JSON is saved to `results\first_e2e_result.json` by default. Use
`--output results\my_run.json` to keep a separate copy.

### 6.6 Call the endpoint manually

Load the key without printing it:

```powershell
$key = ((Get-Content 'C:\Users\zanef\OneDrive\Desktop\AI-learnEN\.env' |
  Where-Object { $_ -match '^AI_ENGINE_API_KEY=' }) -split '=', 2)[1].Trim().Trim('"').Trim("'")
```

Check auth is enforced:

```powershell
try { Invoke-RestMethod 'http://127.0.0.1:8081/api/v1/speech/health' } catch { $_.Exception.Response.StatusCode.value__ }   # 401
Invoke-RestMethod 'http://127.0.0.1:8081/api/v1/speech/health' -Headers @{ 'X-API-Key' = $key } | ConvertTo-Json -Depth 10
```

Send a custom clip and text with `curl.exe` (available on Windows 10/11):

```powershell
cd C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine
curl.exe -s -X POST 'http://127.0.0.1:8081/api/v1/speech/assess' `
  -H "X-API-Key: $key" `
  -F "audio=@tests/data/e2e_reference.wav;type=audio/wav" `
  -F "reference_text=The student is learning English because clear communication opens new opportunities." `
  -F "language=en" `
  -o results\manual_result.json
```

The reference text must match the speech in the file. For a new clip, generate
it with `generate_test_audio.ps1 -Text '<sentence>' -OutFile <path>`, then pass
the same sentence as `reference_text`.

PowerShell 7 alternative:

```powershell
Invoke-RestMethod -Method Post 'http://127.0.0.1:8081/api/v1/speech/assess' `
  -Headers @{ 'X-API-Key' = $key } `
  -Form @{ audio = Get-Item 'tests\data\e2e_reference.wav'; reference_text = 'The student is learning English because clear communication opens new opportunities.'; language = 'en' }
```

### 6.7 Run the automated tests

```powershell
cd C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine

# Hermetic mocked tests (no services required)
.\.venv\Scripts\python.exe -m pytest -q -rs

# Real local-model test (requires NeMo and AI Engine running)
$env:LEARNEN_RUN_LIVE = '1'
.\.venv\Scripts\python.exe -m pytest tests/integration -q -rs
```

### 6.8 Check what is listening

```powershell
Get-NetTCPConnection -LocalPort 8080,8081 -State Listen |
  Select-Object LocalAddress, LocalPort, OwningProcess
```

Both must show `127.0.0.1`, never `0.0.0.0`.

---

## 7. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `401` | Missing/wrong `X-API-Key` | Read `AI_ENGINE_API_KEY` from root `.env` |
| `422` with `reference_text must not be empty` | Blank text | Send the expected sentence |
| `422` about audio | Not WAV, < 0.3 s, > 30 s, < 8 kHz, corrupt | Re-export as 16 kHz mono PCM16 WAV |
| `413` | File > 10 MB | Shorten or compress the clip |
| `503` from `/assess` | Both models failed | Inspect `asr.error` and `pronunciation.error` in the body |
| `status: partial` | One model failed | Check the failed component's `error`; the other result is still valid |
| NeMo `/ready` fails | Server not started or still loading | Start it and wait; check the terminal output |
| AI Engine health fails | Startup failed or port busy | Read the terminal output; check `Get-NetTCPConnection` |
| Pronunciada complains about downloads | Cache missing while downloads disabled | Restore the cached model or allow download once |
| First request very slow | Cold model load / CPU contention | Warm it up; avoid concurrent heavy jobs |
| `AI Engine not available` in logs | Port 8080 vs 8081 confusion | NeMo owns 8080; AI Engine owns 8081 on the host |

---

## 8. Limitations and safety

- Only one synthetic TTS clip has been exercised.
- No microphone or real-time paced streaming; the WAV is sent as a fast batch.
- No learner capture path: mobile recording is still disabled, and this endpoint
  is a backend service, not a learner-facing flow.
- No noisy, accented, multi-speaker, or concurrent-load testing.
- No consent, retention, or learner-data handling design for this pipeline.
- English only in this test; Pronunciada supports more languages but they were
  not loaded.
- CPU only; the GPU path was not tested.
- No external or cloud audio services are called.
- Both services bind loopback only and keep the API-key check.
- NeMo's `commit_acknowledged` stays `false` because this build sends no
  acknowledgement event; this is reported honestly rather than faked.

---

## 9. Readiness verdict

### READY FOR SYNTHETIC TESTING ONLY

Evidence:

- Real NeMo inference produced the exact sentence with 11 word timestamps and
  35 delta events over the real WebSocket.
- Real Pronunciada inference loaded the cached q4 model with downloads disabled
  and returned sentence, word, phone, syllable, coaching, and audio-quality data.
- The unified endpoint returned `completed`, similarity `1.0`, and 11/11
  matched words.
- API-key authentication is enforced; both services are loopback only.
- Default tests: 105 passed, 2 skipped. Live test: 1 passed.
- Post-restart runs reproduced the same transcript and scores.

Why not ready for a first learner test:

- No learner capture path yet.
- No consent/retention design.
- No noisy/accented/concurrent/real-time coverage.
- Only one synthetic voice has been tested.

Next safe step: a small synthetic matrix (different voices, lengths, and one
deliberately mispronounced clip) plus a sequential-vs-concurrent latency check.
