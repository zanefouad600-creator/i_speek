# Real-Time Streaming Speech Assessment — Technical Report

## 1. Architecture Overview

The streaming speech assessment system is a **backend-first, genuinely real-time**
extension to the learnEN AI Engine. It continuously streams microphone PCM16
audio through NVIDIA NeMo-Speech ASR, automatically segments utterances with
server-side VAD endpointing, and assesses each completed utterance with
Pronunciada — all within a single WebSocket session.

The design is **modular and independent of the demo UI**, so a future mobile
application can use the same backend API without any change to the streaming
logic.

### Core design principles

| Principle | Implementation |
|---|---|
| Continuous streaming | Audio frames are forwarded to NeMo as they arrive; no Stop button uploads a complete recording |
| Automatic segmentation | Local energy VAD with pre/post-roll detects utterance boundaries and commits one NeMo segment per utterance |
| Original audio preservation | Each utterance's exact PCM16 slice is wrapped as WAV and sent to Pronunciada; NeMo transcripts/timestamps are never used as audio |
| Non-blocking assessment | Pronunciada runs on a bounded async queue with configurable concurrency; failures do not kill NeMo streaming |
| Backend-only business logic | Segmentation, NeMo protocol, event orchestration, and assessment dispatch all live in Python backend modules |
| Secure by default | WebSocket auth (X-API-Key or demo cookie), Origin/Host validation, loopback restriction, no key in JavaScript |

### Data flow

```
Microphone → Browser JS → WebSocket (PCM16) → FastAPI endpoint
                                          ↓
                                StreamingSession.feed_audio()
                                          ↓
              ┌───────────────────────────┴───────────────────────────┐
              ↓                                                         ↓
      NeMo realtime socket                                          UtteranceSegmenter
      (PCM16 forwarded as it arrives)       ← local VAD endpointing →
              ↓                                                         ↓
      NeMo events (delta/completed)                              Utterance boundary detected
              ↓                                                         ↓
    transcription.delta/completed                       PendingUtterance (exact PCM slice)
              ↓                                                         ↓
    Event fan-out to client                                NeMo commit() → final transcript
              ↓                                                         ↓
                    Bounded Pronunciada assessment queue
                                          ↓
                              assess_async(original WAV, reference_text)
                                          ↓
                    pronunciation.completed / pronunciation.failed
```

## 2. Files Created

| File | Purpose |
|---|---|
| `app/services/streaming_speech_service.py` | Core streaming engine: session manager, per-session NeMo + segmentation + assessment orchestration |
| `app/services/audio_buffer_service.py` | Bounded PCM buffer + energy VAD utterance segmentation (pre-roll, post-roll, min/max duration, adaptive noise floor) |
| `app/services/utterance_manager.py` | Bounded FIFO registry of committed utterances waiting for NeMo finals |
| `app/schemas/streaming_speech.py` | Pydantic event protocol (client→server control + server→client events) |
| `app/api/streaming_speech.py` | Authenticated WebSocket endpoint (`/api/v1/speech/stream`) + loopback demo page route |
| `app/static/streaming_demo.html` | Thin experimental browser client (microphone capture + event rendering only) |
| `tests/test_streaming_service.py` | Unit tests for streaming session with fake NeMo/Pronunciada |
| `tests/test_streaming_auth.py` | Security tests for WebSocket authentication, Origin/Host validation, loopback restriction |
| `tests/test_streaming_segmentation.py` | Unit tests for VAD utterance segmentation (boundaries, consecutive sentences, pre/post-roll) |

## 3. Files Modified

| File | Change |
|---|---|
| `app/providers/nemo_asr.py` | Added `NemoRealtimeSession` class (long-lived socket with `connect`, `send_audio`, `commit`, `recv_event`, `close`); added `ConnectionClosed` import |
| `app/core/audio.py` | Added `pcm16le_to_wav_bytes()` (wrap raw PCM16 as WAV without re-synthesis) |
| `app/core/config.py` | Added `streaming_*` settings (enablement, limits, VAD, assessment concurrency, demo token TTL) |
| `app/core/security.py` | Added `StreamPrincipal`, `DemoTokenStore`, loopback/Origin/Host validation, `authenticate_stream_websocket()`, demo cookie name/path |
| `app/core/lifespan.py` | Wire `StreamingSpeechService` and `DemoTokenStore` into app state; shutdown cleanup |
| `app/main.py` | Register `streaming_speech_router` |
| `AI_API_REFERENCE.md` | Added endpoint index rows + Section 11 (streaming WebSocket contract) |

## 4. How Continuous Audio Streaming Works

1. The browser/mobile client opens `WS /api/v1/speech/stream` with authentication.
2. The client sends `session.config` (sample rate 16000, format `pcm16le`, mono, frame_ms 100, language, optional reference_text).
3. The backend creates a `StreamingSession`, opens a `NemoRealtimeSession` to `ws://127.0.0.1:8080/v1/audio/transcriptions/realtime`, performs the NeMo session handshake, and emits `session.started` + `session.ready`.
4. The client sends binary PCM16 frames continuously. Each frame is:
   - Forwarded immediately to NeMo via `NemoRealtimeSession.send_audio()`.
   - Passed through `UtteranceSegmenter.process()` for local VAD endpointing.
5. The segmenter tracks speech/silence per frame. When trailing silence reaches the configured threshold (`silence_ms + post_roll_ms`), it emits an `UtteranceEnd` with the exact original PCM slice (pre-roll + speech + post-roll).
6. The session commits that utterance to NeMo (`input_audio_buffer.commit`) and registers it as pending.
7. NeMo emits `transcription.delta` partials during speech and `conversation.item.input_audio_transcription.completed` after commit. The server forwards these as `transcription.delta` / `transcription.completed` events.
8. On `transcription.completed`, the pending utterance's original PCM is wrapped as WAV (`pcm16le_to_wav_bytes`) and dispatched to Pronunciada via `PronunciationService.assess_async(original_wav, reference_text, language, strictness)` on a bounded async queue.
9. The server emits `pronunciation.processing`, then `pronunciation.completed` (with the full `PronunciationResponse`) or `pronunciation.failed`.
10. The session remains open; steps 4–9 repeat for every subsequent utterance. No Stop button is needed.

## 5. How Automatic Utterance Detection Works

The `UtteranceSegmenter` (`app/services/audio_buffer_service.py`) implements server-side endpointing because the deployed NeMo build has endpointing disabled and emits no automatic finals:

- **Frame analysis**: PCM16 frames are analyzed in 100 ms chunks. RMS energy is computed per frame.
- **VAD threshold**: A frame is "speech" when `RMS >= max(vad_threshold, noise_floor * noise_multiplier)` when adaptive mode is on, or `RMS >= vad_threshold` when off.
- **Rolling pre-roll buffer**: While waiting for speech onset, the last `pre_roll_ms` of audio is kept. When speech starts, this pre-roll is included in the utterance so the first word is not cut.
- **Active utterance buffer**: Once speech starts, all frames are accumulated. Speech frames reset the silence counter; silence frames increment it.
- **Endpointing**: When silence accumulates to `silence_ms + post_roll_ms`, the utterance ends. The exact PCM slice (pre-roll + all active frames) is emitted as `UtteranceEnd` and the rolling buffer is cleared (no audio carries over, preventing duplicate assessment).
- **Maximum duration**: If an utterance exceeds `max_utterance_ms`, it is force-committed (`forced=true`) to prevent runaway segments.
- **Minimum duration**: Utterances shorter than `min_utterance_ms` are skipped for pronunciation assessment (but still transcribed).

## 6. How Pronunciada Receives Original Audio

For each completed utterance:

1. The exact PCM16LE bytes of the utterance segment (from `UtteranceEnd.pcm`) are retrieved from the pending utterance registry.
2. `pcm16le_to_wav_bytes(pcm, sample_rate)` wraps them in a mono WAV container — no re-synthesis, no resampling, no modification.
3. `PronunciationService.assess_async(wav_bytes, reference_text, language, strictness)` is called with:
   - **audio**: the original WAV (user's actual speech)
   - **reference_text**: the explicit reference text from `session.config` or `reference.update` — never the NeMo transcript
   - **language**: session language
   - **strictness**: session strictness
4. The call runs on `asyncio.to_thread` so it does not block the event loop.
5. Results are emitted as `pronunciation.completed` with the full `PronunciationResponse` (sentence score, word/phone/syllable assessments, coaching, warnings, metadata).

If no reference text is configured, the server emits `pronunciation.skipped` with `code: "no_reference_text"` and never calls Pronunciada.

## 7. Backend Independence from the Demo Interface

All streaming business logic lives in backend modules:

- `StreamingSpeechService` / `StreamingSession`: session lifecycle, NeMo connection, segmentation, assessment dispatch
- `UtteranceSegmenter`: VAD endpointing (no WebSocket or HTTP dependency)
- `UtteranceManager`: pending utterance FIFO (no WebSocket or HTTP dependency)
- `app/api/streaming_speech.py`: thin transport layer — authenticates, accepts frames, emits events

The demo (`app/static/streaming_demo.html`) only:
- Captures microphone audio via the Web Audio API
- Resamples to 16 kHz mono PCM16
- Sends binary frames to the WebSocket
- Renders JSON events from the backend

It contains no NeMo protocol code, no segmentation logic, no Pronunciada calls, and no API keys. A mobile application can connect to the same `WS /api/v1/speech/stream` endpoint using `X-API-Key` authentication.

## 8. Mobile Integration

A mobile application integrates via the same WebSocket endpoint:

1. **Connect:** `WS /api/v1/speech/stream` with header `X-API-Key: <server-configured-key>`.
2. **Configure:** Send `{"type":"session.config","sample_rate":16000,"format":"pcm16le","channels":1,"frame_ms":100,"language":"en","reference_text":"..."}` as the first text message.
3. **Stream audio:** Send binary PCM16LE frames (16 kHz mono) continuously as they are captured from the microphone.
4. **Receive events:** Handle `transcription.delta`, `transcription.completed`, `pronunciation.completed`, `pronunciation.failed`, `session.error`.
5. **Update reference:** Optionally send `{"type":"reference.update","reference_text":"..."}` at any time.
6. **Close:** Send `{"type":"session.close"}` or disconnect; the backend cleans up.

No browser-specific code is required. The API key must be managed server-side by the mobile app's backend (NestJS) and never embedded in the mobile client.

## 9. Test Results

| Test suite | Result |
|---|---|
| Existing regression suite | **105 passed, 2 skipped** (unchanged) |
| New streaming segmentation tests | **10 passed** |
| New streaming service tests | **14 passed** |
| New streaming auth tests | **8 passed** |
| **Total** | **137 passed, 2 skipped** |

The existing one-shot NeMo transcription, pronunciation endpoint, unified speech assessment, TTS, alignment, and authentication are all unaffected.

### Key behaviors verified by tests

- Session creation and cleanup with fake NeMo socket
- Continuous audio forwarding to NeMo
- Automatic utterance detection via local VAD
- Original PCM audio passed to Pronunciada (not transcript)
- Correct reference text supplied to Pronunciada
- Pronunciada failures do not kill NeMo streaming
- Missing reference text → `pronunciation.skipped` (`no_reference_text`)
- Invalid pronunciation input → `pronunciation.failed` (`invalid_audio`)
- Session capacity limit enforcement
- Streaming disabled → `StreamingDisabledError`
- WebSocket auth: API key accepted, wrong key rejected, no key rejected
- Demo cookie auth: accepted on loopback, rejected on non-loopback
- Origin/Host validation: cross-origin rejected, mismatched port rejected
- Utterance manager: FIFO ordering, bounded capacity, remove semantics

## 10. Known Limitations

| Limitation | Details | Mitigation |
|---|---|---|
| NeMo endpointing is server-disabled | The deployed NeMo build does not auto-finalize utterances; the backend uses local VAD + explicit `input_audio_buffer.commit` | Verified safe: multiple sequential commits on one socket produce ordered finals |
| Commit final latency | ~0.5 s after commit before NeMo emits the completed event | Configurable `streaming_final_timeout_seconds` |
| Pronunciada model cold load | First assessment per language may take ~6 s (model load) | Lazy loading; subsequent assessments ~380–412 ms |
| No persistent audio storage | Raw PCM is in-memory only and dropped on session end | By design; satisfies privacy requirement |
| Demo page is loopback-only | `/api/v1/speech/streaming/demo` rejects non-loopback clients | Mobile uses `X-API-Key` instead |
| Single language per session | `session.config` sets one language for the whole session | Client can close and reopen with a different language |
| `session.update` endpointing_ms ineffective | Verified that `endpointing_ms:700` did not enable automatic finals on the current NeMo build | Local VAD handles segmentation instead |

## 11. Security Summary

- `AI_ENGINE_API_KEY` is **never** sent to the browser or embedded in HTML/JS.
- The demo page receives an HttpOnly, SameSite=Strict cookie; the key stays server-side.
- WebSocket connections require authentication before accepting (`authenticate_stream_websocket`).
- `Origin` and `Host` headers are validated for cookie-authenticated sockets.
- Demo route and cookie are restricted to loopback clients.
- HTTP middleware unchanged; existing `X-API-Key` protection preserved for all REST endpoints.
- WebSocket auth is separate from HTTP middleware (Starlette does not apply HTTP middleware to WebSocket routes).
