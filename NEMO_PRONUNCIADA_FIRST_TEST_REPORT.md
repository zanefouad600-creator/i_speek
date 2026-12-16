# NeMo-Speech ↔ Pronunciada — First End-to-End Test Report

**Date:** 2026-12-11
**Scope:** local, synthetic-audio integration of NVIDIA NeMo-Speech streaming ASR
and Pronunciada pronunciation assessment inside the existing FastAPI AI Engine.
**Boundary:** no learner audio, no external audio service, no cloud calls, no
production security changes.

---

## A. Implementation

### A.1 Architecture implemented

```text
one 16 kHz mono PCM16 WAV + reference_text
        │
        ├───────────────────────────────┐
        │                               │
        ▼                               ▼
 NeMo-Speech WebSocket            Pronunciada (existing service)
 /v1/audio/transcriptions/realtime  Scorer.score(audio, reference_text)
        │                               │
        ▼                               ▼
 transcript + partials +           sentence / word / phone /
 word timestamps                   syllable / coaching / audio_quality
        │                               │
        └───────────────┬───────────────┘
                        ▼
        SpeechAssessmentService (independent statuses)
                        ▼
        POST /api/v1/speech/assess (unified JSON)
```

Design rules enforced in code:

- Pronunciada receives the **original audio** and the **explicit reference
  text**. It never receives the NeMo transcript or NeMo timestamps.
- Reference text, ASR transcript, and pronunciation assessment are three
  separate fields.
- Each model has its own `status` (`completed` / `failed` / `skipped`) and its
  own latency. A failure in one never hides the other.
- Both calls run concurrently with `asyncio.gather`; the pronunciation call is
  still executed in a worker thread by the existing service.
- No model-loading logic was duplicated.

### A.2 Files created

| File | Purpose |
|---|---|
| `learnen-ai-engine/app/providers/__init__.py` | Provider package marker |
| `learnen-ai-engine/app/providers/nemo_asr.py` | Typed async NeMo WebSocket client, PCM conversion, event parsing, timeouts |
| `learnen-ai-engine/app/schemas/speech_assessment.py` | Unified response contract (`asr`, `pronunciation`, `comparison`, `metadata`) |
| `learnen-ai-engine/app/services/speech_assessment_service.py` | Orchestrator and word-level comparison |
| `learnen-ai-engine/app/api/speech_assessment.py` | `POST /api/v1/speech/assess`, `GET /api/v1/speech/health` |
| `learnen-ai-engine/tests/test_nemo_asr.py` | Mocked/fake-server WebSocket protocol tests |
| `learnen-ai-engine/tests/test_speech_assessment.py` | Orchestrator, failure, validation, and API tests |
| `learnen-ai-engine/tests/integration/test_live_speech_pipeline.py` | Opt-in real-model integration test |
| `learnen-ai-engine/tests/data/e2e_reference.wav` | Synthetic English test clip (5.785 s) |
| `learnen-ai-engine/scripts/generate_test_audio.ps1` | Local SAPI audio generation + ffmpeg normalization |
| `learnen-ai-engine/scripts/run_dev.ps1` | Host-native AI Engine start on 127.0.0.1:8081 |
| `learnen-ai-engine/scripts/run_first_e2e.py` | Reproducible end-to-end runner |
| `learnen-ai-engine/scripts/probe_nemo.py` | Standalone NeMo probe for raw event inspection |
| `learnen-ai-engine/results/first_e2e_result.json` | Cold-run full response |
| `learnen-ai-engine/results/first_e2e_warm_result.json` | Warm-run full response |

### A.3 Files modified

| File | Change |
|---|---|
| `learnen-ai-engine/app/core/config.py` | Added `nemo_*` settings and `api_host`/`api_port` (default 8081) |
| `learnen-ai-engine/app/core/lifespan.py` | Constructs `NemoASRClient` and `SpeechAssessmentService`; no connection at startup |
| `learnen-ai-engine/app/main.py` | Registers the speech-assessment router |
| `learnen-ai-engine/pyproject.toml` | Explicit `websockets>=13.0`; `live` pytest marker |
| `learnen-ai-engine/AI_API_REFERENCE.md` | New endpoint contract, port note, auth corrections |
| `.env` (git-ignored) | `AI_ENGINE_BASE_URL=http://localhost:8081`, `AI_ENGINE_PORT=8081` |
| `.env.example` | Same host-port change and layout explanation |

Unrelated work-in-progress files in `MobileFrontend/` and `backend/scripts/`
were **not** touched.

### A.4 Port configuration

| Context | NeMo | FastAPI AI Engine |
|---|---|---|
| Host-native development | `127.0.0.1:8080` | `127.0.0.1:8081` |
| Docker container | n/a | still `0.0.0.0:8080` internally |
| Docker host publish (`compose.dev.yaml`) | n/a | `${AI_ENGINE_PORT:-8080}:8080` → now `8081:8080` |
| Backend inside Compose | n/a | `http://ai-engine:8080` (unchanged) |
| Backend / scripts on host | n/a | `http://localhost:8081` |

The container-internal port was deliberately **not** changed; only the host
binding moved. `scripts/run_dev.ps1` reads `LEARNEN_API_PORT` (default 8081)
and imports `AI_ENGINE_API_KEY` from the root `.env` without printing it.

---

## B. Service Status (verified live)

### B.1 Actual process owners

PID files were not trusted. Listener ownership was resolved with
`Get-NetTCPConnection` + `Get-Process`.

| Service | Bind | PID | Process | Health |
|---|---|---|---:|---|---|
| NeMo-Speech | `127.0.0.1:8080` | `24608` | `nemo-speech-live.exe` | healthy |
| AI Engine | `127.0.0.1:8081` | `11532` | `python` (uvicorn) | healthy |

NeMo command line (unchanged):

```text
"...\NVIDIA\vendor\...\bin\nemo-speech-live.exe" serve
  --asr-model nemotron-en --device cpu --host 127.0.0.1 --port 8080 --no-ui
```

### B.2 NeMo responses

```text
GET /health
{"status":"ok","version":"0.3.1"}

GET /ready
{"capabilities":["asr"],"device":"cpu","ready":true}

GET /v1/models
{"data":[{
  "capability":"transcription",
  "device":"cpu",
  "id":"nemotron-speech-streaming-en-0.6b.q8_0.gguf",
  "object":"model",
  "owned_by":"local",
  "speaker_diarization":false,
  "streaming":true,
  "word_timestamps":true
}],"object":"list"}
```

### B.3 AI Engine responses

```text
GET /health
{"status":"ready"}

GET /api/v1/speech/health            (with X-API-Key)
{"status":"ready",
 "nemo":{"ws_url":"ws://127.0.0.1:8080/v1/audio/transcriptions/realtime",
         "model":"nemotron-speech-streaming-en-0.6b.q8_0.gguf",
         "sample_rate":16000},
 "pronunciation":{"status":"ready","loaded_languages":["en"],"errors":{}}}

GET /api/v1/pronunciation/model-info (with X-API-Key)
{"library":"pronunciada","library_version":"1.1.7",
 "model":"zipa-small-crctc-500k","precision":"default","device":"cpu",
 "cache_dir":"...\\models\\pronunciation","model_cached":true,
 "default_language":"en",
 "supported_languages":["en","zh","ja","es","fr","de","it","pt","ru","ko"],
 "loaded_languages":["en"],"lazy_loading":true,"allow_download":false}
```

### B.4 Authentication preserved

```text
GET /api/v1/speech/health          (no key) -> 401
GET /api/v1/speech/health          (key)    -> 200
```

Both services bind **loopback only** (`127.0.0.1`). Nothing is publicly exposed.

---

## C. Actual NeMo Results

### C.1 Connection and session events

- Route: `ws://127.0.0.1:8080/v1/audio/transcriptions/realtime`
- Connect time: **4.2–4.7 ms**

`session.created` (real):

```json
{"event_id":"event_23",
 "session":{"input_audio_format":"pcm16",
            "model":"nemotron-speech-streaming-en-0.6b.q8_0.gguf",
            "sample_rate":16000},
 "type":"session.created"}
```

`session.update` sent:

```json
{"type":"session.update",
 "session":{"sample_rate":16000,"language":"en","word_timestamps":true}}
```

`session.updated` (real):

```json
{"event_id":"event_24",
 "session":{"language":"en","sample_rate":16000,"word_timestamps":true},
 "type":"session.updated"}
```

### C.2 Audio path

- Input: `tests/data/e2e_reference.wav`
- Properties: WAV, 16 000 Hz, mono, signed 16-bit PCM, **5.785 s**, 185 198 bytes
- Client decodes → mono float32 → resamples to 16 kHz → PCM16LE → 100 ms frames
- Frames are sent as fast as possible (batch mode), then
  `input_audio_buffer.commit`

### C.3 Commit observation (important nuance)

- `commit_sent`: **true**
- `commit_acknowledged`: **false**
- Observed server sequence: `conversation.item.input_audio_transcription.delta`
  × 35 → `conversation.item.input_audio_transcription.completed`

This NeMo build did **not** emit an explicit `input_audio_buffer.committed`
event. The final transcript proves the commit was processed. The client reports
the ack honestly instead of claiming one that never arrived.

### C.4 Partials and final

- Delta events received: **35**
- Non-empty delta fragments: **15**
  (`The`, `student`, `is`, `learning`, `Eng`, `lish`, `because`, `clear`,
  `commun`, `icat`, `ion`, `opens`, `new`, `opportun`, `ities`)
- Final event fields: `type`, `event_id`, `transcript`, `words`,
  `audio_processed` = `5.784999847412109`

Final transcript (real):

```text
The student is learning English because clear communication opens new opportunities
```

Reference text:

```text
The student is learning English because clear communication opens new opportunities.
```

Difference: only the final period, which the normaliser strips.

### C.5 Word timestamps (real)

| Word | Start (s) | End (s) | Raw confidence |
|---|---:|---:|---:|
| The | 0.160 | 0.240 | 1 |
| student | 0.640 | 0.720 | 1 |
| is | 0.800 | 0.880 | 1 |
| learning | 1.120 | 1.200 | 1 |
| English | 1.520 | 1.680 | 1 |
| because | 2.080 | 2.160 | 1 |
| clear | 2.720 | 2.800 | 1 |
| communication | 2.960 | 3.440 | 1 |
| opens | 3.680 | 3.840 | 1 |
| new | 4.160 | 4.240 | 1 |
| opportunities | 4.320 | 4.720 | 1 |

Raw word objects use `word`, `start`, `end`, `confidence`; the client parses
those directly.

### C.6 NeMo latency

| Run | Final latency | Audio | Notes |
|---|---:|---:|---|
| Cold | 6 996.8 ms | 5.785 s | Pronunciada model was loading concurrently on the same CPU |
| Warm | 5 140.5 ms | 5.785 s | Both models warm |

Batch sending is faster than real time in wall-clock terms, but the server still
processes the full buffer. This is **not** a microphone-streaming latency test.

---

## D. Actual Pronunciada Results

### D.1 Model loading

| Property | Value |
|---|---|
| Model | `zipa-small-crctc-500k` |
| Precision | `q4` |
| Library | `pronunciada 1.1.7` |
| Cache | present (`model.q4...onnx`, 52 323 521 bytes; `tokens.txt`) |
| Downloads | **disabled** (`allow_download:false`) |
| Loading | lazy, per language |
| Loaded languages | `["en"]` |

Cold request (includes load): component latency **7 094.3 ms**, of which
inference `processing_ms` was **1 090.9 ms** → roughly **6.0 s one-time model
initialization**.

Warm request: component latency **382.0 ms**, inference **379.5 ms**.

### D.2 Sentence scores (real)

| Field | Value |
|---|---:|
| Sentence score | **99.0 / 100** |
| Probability | 0.9896 |
| Strictness | 0.5 |
| Fluency | 0.9341 |
| Completeness | 1.0 |
| Nativeness | 0.8697 |
| Accuracy (scores) | 0.8866 |
| Prosodic (scores) | 0.8741 |
| Total (scores) | 0.8415 |

### D.3 Word-level results (real)

| Word | Score | Start (s) | End (s) | Phones |
|---|---:|---:|---:|---:|
| The | 99.7 | 0.110 | 0.190 | 2 |
| student | 98.3 | 0.250 | 0.650 | 7 |
| is | 99.9 | 0.690 | 0.810 | 2 |
| learning | 99.2 | 0.870 | 1.210 | 5 |
| English | 96.8 | 1.290 | 1.610 | 6 |
| because | 97.9 | 1.650 | 2.110 | 5 |
| clear | 99.3 | 2.170 | 2.450 | 4 |
| communication | 96.6 | 2.510 | 3.330 | 12 |
| opens | 98.5 | 3.390 | 3.730 | 5 |
| new | 99.9 | 3.810 | 3.890 | 2 |
| opportunities | 96.6 | 4.050 | 4.890 | 10 |

Example phone detail (`communication`): `k, ə, m, j, u, n, ə, k, eɪ, ʃ, ə, n`
with per-phone probabilities 0.987–0.999. Syllable objects were also returned.

### D.4 Coaching (real)

Two entries, both for `opportunities`:

1. `substitution` — expected final `/z/`, heard `null`, `error_prob` 0.5596
2. `mispronounced_word` — `n_sounds_flagged: 1`, `error_prob` 0.5596

This is a plausible TTS artifact on the synthetic voice, not a learner error.

### D.5 Audio quality and warnings

```json
{"duration_s":5.785,"clipped_share":0.0,"peak_dbfs":-3.7019,
 "noise_db":-120.0,"speech_db":-24.562,"snr_db":105.1301,
 "speech_s":4.82,"speech_share":0.8339,"lead_sil_s":0.12,
 "trail_sil_s":0.845,"expected_s":4.608,"speech_ratio":1.046,
 "issues":[],"retry_recommended":false}
```

Warnings: `[]`.

### D.6 Inference timing breakdown (warm)

| Stage | ms |
|---|---:|
| g2p | 1.31 |
| audio check | 3.25 |
| align | 42.48 |
| features | 22.30 |
| delivery | 163.89 |
| calibrate | 67.67 |
| sentence head | 21.11 |
| prosody | 35.38 |
| assemble | 6.26 |
| **total** | **367.88** |

---

## E. Integration Results

### E.1 Three independent outputs

| Item | Value |
|---|---|
| Reference text | `The student is learning English because clear communication opens new opportunities.` |
| ASR transcript | `The student is learning English because clear communication opens new opportunities` |
| Pronunciation status | `completed` |
| Sentence score | `99.0` |

### E.2 Text comparison

```json
{"similarity":1.0,
 "reference_words":11,
 "recognized_words":11,
 "matched_words":11,
 "missing_words":[],
 "extra_words":[],
 "error":null}
```

### E.3 Unified response shape (abridged real output)

```json
{
  "status": "completed",
  "reference_text": "The student is learning English because ...",
  "asr": {
    "status": "completed",
    "transcript": "The student is learning English because ...",
    "partial_events_count": 35,
    "partial_transcripts": ["The", "student", "..."],
    "word_timestamps": [{"text":"The","start":0.16,"end":0.24}, "..."],
    "latency_ms": 5140.5,
    "connect_ms": 4.2,
    "audio_seconds": 5.785,
    "model": "nemotron-speech-streaming-en-0.6b.q8_0.gguf",
    "sample_rate": 16000,
    "commit_sent": true,
    "commit_acknowledged": false,
    "event_types": ["conversation.item.input_audio_transcription.delta", "..."],
    "session_created": {"...": "..."},
    "session_updated": {"...": "..."},
    "raw_completed_event": {"audio_processed": 5.784999847412109, "...": "..."},
    "error": null
  },
  "pronunciation": {
    "status": "completed",
    "result": {
      "language": "en",
      "reference_text": "The student is learning English because ...",
      "sentence": {"prob":0.9896,"score":99.0,"fluency":0.9341,
                    "completeness":1.0,"nativeness":0.8697,"scores":{}},
      "words": [{"text":"The","score":99.7,"phones":["..."]}, "..."],
      "coaching": ["..."],
      "warnings": [],
      "audio_quality": {"snr_db":105.1301,"issues":[]},
      "metadata": {"model":"zipa-small-crctc-500k","precision":"q4",
                    "processing_ms":379.5,"timing_ms":{}}
    },
    "latency_ms": 382.0,
    "error": null
  },
  "comparison": {"similarity":1.0,"matched_words":11,"missing_words":[]},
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

Full JSON:
`learnen-ai-engine/results/first_e2e_result.json` (cold),
`learnen-ai-engine/results/first_e2e_warm_result.json` (warm).

### E.4 Independent clocks confirmed

The two models do not share a time base:

| Word | NeMo start | Pronunciada start |
|---|---:|---:|
| The | 0.160 | 0.110 |
| communication | 2.960 | 2.510 |
| opportunities | 4.320 | 4.050 |

Pronunciada computes its own alignment from the audio and reference text. The
integration keeps both timestamp sets separate and never feeds one into the
other.

---

## F. Test Results

### F.1 Mocked unit tests (hermetic)

```text
.venv\Scripts\python.exe -m pytest -q -rs
105 passed, 2 skipped in 4.76 s
```

Skips:

- `NVIDIA/tests/test_environment.py` — `nemo-speech` is not on PATH (pre-existing
  environment test; the running server uses the vendor path).
- `tests/integration/test_live_speech_pipeline.py` — live tests are opt-in.

Coverage added:

- PCM16LE byte layout and WAV resampling
- transcript/word extraction across top-level and nested event shapes
- fake-server happy path: `session.created`, `session.updated`, binary frames,
  commit, committed event, delta, completed, word timestamps
- error event → `NemoASRError`
- missing final → `NemoASRTimeout`
- orchestrator: success, ASR-only failure, pronunciation-only failure, both
  failure, empty reference text, non-WAV audio
- API: invalid audio and blank reference text return `422` before model calls
- text comparison (matched/missing/extra/similarity)

### F.2 Real integration test (opt-in)

```text
$env:LEARNEN_RUN_LIVE = '1'
.venv\Scripts\python.exe -m pytest tests/integration -q -rs
1 passed in 5.56 s
```

This test hits the real local NeMo and the real cached Pronunciada model. It is
skipped by default so ordinary test runs never depend on running services.

### F.3 Reproducible end-to-end command

```powershell
cd C:\Users\zanef\OneDrive\Desktop\AI-learnEN\learnen-ai-engine

# 1. Synthetic clip (no network)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\generate_test_audio.ps1

# 2. AI Engine on 8081 (NeMo keeps 8080)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run_dev.ps1

# 3. Real end-to-end run
.venv\Scripts\python.exe scripts\run_first_e2e.py
```

Expected artifacts: `results/first_e2e_result.json`, console summary, exit code 0
for `completed`/`partial`.

### F.4 Failures found and fixed during this task

| Failure | Cause | Fix |
|---|---|---|
| 4 tests failed mid-implementation | A timestamp variable was overwritten by the boolean commit flag, making the deadline immediate | Split `commit_at` (time) from `commit_sent` (bool) |
| 2 orchestrator tests failed | Test fake still used the old dataclass field name after the rename to `commit_acknowledged` | Updated the fake |
| Final suite | — | **105 passed, 2 skipped; live 1 passed** |

No test failure was suppressed or marked green without execution.

### F.5 Limitations / not tested

- No microphone or real-time paced streaming; audio is sent as a complete batch.
- No multi-speaker, noisy, or accented speech.
- No concurrency/load test; both models share one CPU.
- No learner-facing UI/API in the backend or mobile app.
- Mobile still disables audio recording (`microphonePermission:false`,
  `recordAudioAndroid:false`, `enableBackgroundRecording:false`).
- Pronunciation word timestamps are not reconciled with NeMo timestamps.
- Only English was exercised; other Pronunciada languages were not loaded.
- The GPU path was not tested (CPU only).
- `AI_ENGINE_PORT` in `.env` now means the Docker **host** port; container
  internals remain 8080.

---

## G. Readiness Verdict

### **2. READY FOR SYNTHETIC TESTING ONLY**

Evidence:

- Real NeMo inference produced the exact sentence with 11 word timestamps and
  35 delta events, on the real server, over the real WebSocket.
- Real Pronunciada inference loaded `zipa-small-crctc-500k` from cache with
  downloads disabled and returned sentence, word, phone, syllable, coaching,
  and audio-quality data.
- The unified endpoint returned `completed`, similarity `1.0`, and both
  component statuses and latencies.
- API-key authentication is enforced (401 without it); both services are bound
  to loopback only.
- Automated tests are green: 105 passed, 2 skipped; opt-in live test 1 passed.

Why not “READY FOR FIRST LEARNER TEST”:

- Only one synthetic TTS clip has been exercised.
- There is no learner capture path yet: the mobile app has recording disabled and
  the backend exposes no speech-assessment route.
- No consent, retention, or learner-data handling has been designed for this
  pipeline.
- No noisy/accented speech, concurrency, or real-time microphone behavior has
  been tested.

The next safe step is a small set of synthetic variations (different voices,
lengths, and one deliberately mispronounced clip) plus a sequential-vs-concurrent
latency check. A learner test should wait until the capture path, consent, and
retention rules exist.

---

## H. Post-Restart Reproducibility Check

The host environment restarted after the main test session and cancelled both
long-running services. NeMo and the AI Engine were restarted from the same
commands, on the same loopback ports, and the same synthetic WAV was re-sent
three times. No code was changed between these runs.

Service recovery:

| Service | Endpoint | Result |
|---|---|---|
| NeMo-Speech | `http://127.0.0.1:8080/ready` | `200` in ~7 s, `{"capabilities":["asr"],"device":"cpu","ready":true}` |
| AI Engine | `http://127.0.0.1:8081/health` | `200` in ~50 s |
| Bind check | 8080 / 8081 | both listening only on `127.0.0.1` |

| Run | ASR latency | Pronunciada latency | Total | Transcript | Similarity |
|---|---:|---:|---:|---|---:|
| 1 (cold models) | 12,944.7 ms | 8,630.3 ms | 12,972.4 ms | exact | 1.0 |
| 2 (warm) | 10,539.0 ms | 412.3 ms | 10,554.0 ms | exact | 1.0 |
| 3 (warm) | 9,163.9 ms | 403.0 ms | 9,176.6 ms | exact | 1.0 |

All three runs returned `status: completed`, 35 delta events, 11 word
timestamps, 11/11 matched words, zero missing/extra words, and 11 pronunciation
words. Run 3's Pronunciada result was unchanged from the main session:
sentence score 99.0, fluency 0.9341, completeness 1.0, nativeness 0.8697.

ASR latency after the restart was higher than in the main session (9.2-12.9 s
versus 5.1-7.0 s) while Pronunciada stayed fast once warm. This is consistent
with CPU contention on the shared host, not a correctness regression; the
transcript, timestamps, and scores were identical. Raw responses are saved as
`learnen-ai-engine/results/post_restart_result.json`,
`post_restart_warm_result.json`, and `post_restart_warm2_result.json`.

The Section G verdict remains **READY FOR SYNTHETIC TESTING ONLY**; the
post-restart runs confirm reproducibility but add no learner or real-time
coverage.
