# LearnEN AI Engine — API Integration Reference

This document describes the HTTP contract of the AI Engine so the LearnEN
Backend can integrate with it without inspecting the implementation.

- **Base URL:** deployment-dependent. Examples use `http://localhost:8080`.
- **Authentication:** optional shared secret. When `AI_ENGINE_API_KEY` is set,
  every endpoint except `/`, `/health` and the docs routes requires an
  `X-API-Key` header with that exact value. The NestJS backend sends it
  server-to-server; it is never exposed to mobile clients. When the variable is
  empty, authentication is disabled (local development only).
- **Request/response format:** JSON unless explicitly stated otherwise.
- **Timestamps:** seconds (float).
- **Probabilities:** `0.0` – `1.0`.
- **Scores:** `0.0` – `100.0`.
- **OpenAPI/Swagger:** `/docs` and `/openapi.json` when `LEARNEN_AI_DOCS` is
  enabled (the Docker stack disables them by default).

## Endpoint index

| # | API | Method | Path |
|---|---|---|---|
| 1 | Text-to-Speech | `POST` | `/tts/generate` |
| 2 | Text-to-Speech + Word Alignment | `POST` | `/tts/generate-and-align` |
| 3 | Pronunciation Assessment | `POST` | `/api/v1/pronunciation/assess` |
| 4 | Pronunciation Health | `GET` | `/api/v1/pronunciation/health` |
| 5 | Pronunciation Model Info | `GET` | `/api/v1/pronunciation/model-info` |
| 6 | Vocabulary Image Generation | `POST` | `/api/v1/images/generate` |
| 7 | Engine Health | `GET` | `/health` |
| 8 | Engine Root | `GET` | `/` |

---

## Common error format

Errors raised by the application use FastAPI's standard shape:

```json
{
  "detail": "Human-readable error message."
}
```

Request-validation errors (`422`) use the standard validation list:

```json
{
  "detail": [
    {
      "type": "string_too_short",
      "loc": ["body", "text"],
      "msg": "String should have at least 1 character",
      "input": "",
      "ctx": {"min_length": 1}
    }
  ]
}
```

> The pronunciation `assess` endpoint converts validation errors into a single
> string in `detail` (for example
> `"reference_text: String should have at least 1 character"`).

---

## 1. Text-to-Speech

**Purpose:** Convert text into spoken audio.

**Method and endpoint:** `POST /tts/generate`

**Authentication:** none.

### Input

`Content-Type: application/json`

| Field | Type | Required | Constraints | Example |
|---|---|---|---|---|
| `text` | string | Yes | 1–2000 characters; must not be blank/whitespace-only | `"Hello, welcome to LearnEN."` |
| `voice` | string | No | Default `"af_heart"`; must be a voice available on the server | `"af_heart"` |
| `speed` | number | No | Default `1.0`; greater than `0` and at most `2.0` | `1.0` |

```json
{
  "text": "Hello, welcome to LearnEN.",
  "voice": "af_heart",
  "speed": 1.0
}
```

### Output

On success the endpoint returns **binary WAV audio**, not JSON.

| Item | Value |
|---|---|
| Status | `200 OK` |
| `Content-Type` | `audio/wav` |
| `Content-Disposition` | `attachment; filename="kokoro-output.wav"` |
| Body | Raw WAV bytes (`RIFF....WAVE`) |

```http
HTTP/1.1 200 OK
Content-Type: audio/wav
Content-Disposition: attachment; filename="kokoro-output.wav"

<binary WAV data>
```

### Error responses

| Status | When | Body example |
|---|---|---|
| `400` | Voice is not available locally, or another input error | `{"detail": "Voice 'xx' is not available locally. ..."}` |
| `422` | Missing/blank `text`, `text` too long, or `speed` out of range | Standard validation error |
| `500` | Audio generation failed, or produced empty audio | `{"detail": "TTS generation failed."}` |
| `503` | TTS engine is not ready | `{"detail": "Kokoro engine is not ready."}` |

### Example request

```bash
curl -X POST "http://localhost:8080/tts/generate" \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello, welcome to LearnEN.","voice":"af_heart","speed":1.0}' \
  --output speech.wav
```

---

## 2. Text-to-Speech + Word Alignment

**Purpose:** Generate spoken audio for a text and return the start/end time of
each word in that audio.

**Method and endpoint:** `POST /tts/generate-and-align`

**Authentication:** none.

### Input

`Content-Type: application/json`

| Field | Type | Required | Constraints | Example |
|---|---|---|---|---|
| `text` | string | Yes | 1–2000 characters; must not be blank/whitespace-only | `"Hello how are you"` |
| `voice` | string or null | No | Default `null` (server default voice) | `"af_heart"` |
| `speed` | number or null | No | Default `null` (server default speed); if provided, `0.5`–`2.0` | `1.0` |

```json
{
  "text": "Hello how are you",
  "voice": "af_heart",
  "speed": 1.0
}
```

### Output

`200 OK` — `application/json`

| Field | Type | Description | Example |
|---|---|---|---|
| `audio_base64` | string | Base64-encoded WAV audio | `"UklGRi..."` |
| `audio_format` | string | Always `"wav"` | `"wav"` |
| `sample_rate` | integer | Audio sample rate in Hz | `24000` |
| `duration` | number | Audio duration in seconds | `1.842` |
| `words` | array | Word timestamps | see below |
| `words[].word` | string | Word text as it appears in the input | `"Hello"` |
| `words[].start` | number | Start time in seconds | `0.0` |
| `words[].end` | number | End time in seconds | `0.32` |

```json
{
  "audio_base64": "UklGRiQAAABXQVZFZm10IBAAAAABAAEA...",
  "audio_format": "wav",
  "sample_rate": 24000,
  "duration": 1.842,
  "words": [
    {"word": "Hello", "start": 0.0, "end": 0.32},
    {"word": "how", "start": 0.36, "end": 0.55},
    {"word": "are", "start": 0.6, "end": 0.78},
    {"word": "you", "start": 0.82, "end": 1.05}
  ]
}
```

### Error responses

| Status | When | Body example |
|---|---|---|
| `400` | Invalid input detected during generation (for example an unavailable voice) | `{"detail": "Voice 'xx' is not available locally. ..."}` |
| `422` | Missing/blank `text`, `text` too long, or `speed` out of range | Standard validation error |
| `500` | Generation failed, or produced empty audio | `{"detail": "TTS/alignment generation failed."}` |
| `503` | TTS or alignment engine is not ready | `{"detail": "TTS and alignment engines are not ready."}` |

### Example request

```bash
curl -X POST "http://localhost:8080/tts/generate-and-align" \
  -H "Content-Type: application/json" \
  -d '{"text":"Hello how are you"}'
```

---

## 3. Pronunciation Assessment

**Purpose:** Assess a learner's spoken pronunciation against a reference text
and return sentence-, word-, phone-, and syllable-level results.

**Method and endpoint:** `POST /api/v1/pronunciation/assess`

**Authentication:** none.

### Input

`Content-Type: multipart/form-data`

| Field | Type | Required | Constraints | Example |
|---|---|---|---|---|
| `audio` | file | Yes | WAV file; mono or stereo; sample rate ≥ 8000 Hz; duration 0.3–30 s; max 10 MB | `clip.wav` |
| `reference_text` | string | Yes | 1–2000 characters at schema level; the service also enforces a configured limit (default 500 characters); must not be blank | `"Hello big world"` |
| `language` | string | No | Default `"en"`. Supported: `en`, `zh`, `ja`, `es`, `fr`, `de`, `it`, `pt`, `ru`, `ko`. Region suffixes are normalized (`en-US` → `en`) | `"en"` |
| `strictness` | number | No | `0.0`–`1.0`; default is the server default (`0.5` unless configured) | `0.5` |

```bash
curl -X POST "http://localhost:8080/api/v1/pronunciation/assess" \
  -F "audio=@clip.wav;type=audio/wav" \
  -F "reference_text=Hello big world" \
  -F "language=en" \
  -F "strictness=0.5"
```

### Output

`200 OK` — `application/json`

| Field | Type | Description |
|---|---|---|
| `language` | string | Normalized language used for assessment |
| `reference_text` | string | Reference text that was assessed |
| `sentence` | object | Sentence-level result |
| `sentence.prob` | number | Probability, `0.0`–`1.0` |
| `sentence.score` | number | Score, `0.0`–`100.0` |
| `sentence.strictness` | number | Effective strictness used |
| `sentence.fluency` | number or null | Fluency metric |
| `sentence.completeness` | number or null | Completeness metric |
| `sentence.nativeness` | number or null | Nativeness metric |
| `sentence.scores` | object | Additional named scores (`string` → `number`) |
| `words` | array | Word-level results |
| `words[].text` | string | Word text |
| `words[].prob` | number | Word probability |
| `words[].score` | number | Word score, `0.0`–`100.0` |
| `words[].start` / `.end` | number | Word timing in seconds |
| `words[].omitted` | boolean | Whether the word was omitted |
| `words[].present_prob` | number or null | Presence probability |
| `words[].sounds_prob` | number or null | Sounds probability |
| `words[].stress_prob` | number or null | Stress probability |
| `words[].tone_prob` | number or null | Tone probability |
| `words[].length_prob` | number or null | Length probability |
| `words[].phones` | array | Phone-level results |
| `words[].phones[].ipa` | string | Expected IPA phone |
| `words[].phones[].prob` | number | Phone probability |
| `words[].phones[].start` / `.end` | number | Phone timing in seconds |
| `words[].phones[].heard` | string or null | Phone actually heard; `""` means omitted |
| `words[].syllables` | array | Syllable-level results |
| `words[].syllables[].text` | string | Syllable text |
| `words[].syllables[].start` / `.end` | number | Syllable timing in seconds |
| `words[].syllables[].tone_expected` | integer or null | Expected tone |
| `words[].syllables[].tone_heard` | integer or null | Heard tone |
| `words[].syllables[].tone_prob` | number or null | Tone probability |
| `words[].syllables[].stress_expected` | integer or null | Expected stress |
| `words[].syllables[].stress_prob` | number or null | Stress probability |
| `words[].syllables[].prob` | number or null | Syllable probability |
| `coaching` | array of objects | Free-form coaching entries; may be empty |
| `warnings` | array of strings | Warnings; may be empty |
| `audio_quality` | object or null | Audio quality information; may be `null` |
| `metadata` | object | Processing metadata |
| `metadata.model` | string | Model identifier |
| `metadata.precision` | string or null | Precision used |
| `metadata.language` | string | Language used |
| `metadata.audio_duration` | number | Duration in seconds |
| `metadata.audio_sample_rate` | integer | Sample rate in Hz |
| `metadata.audio_channels` | integer | Number of channels |
| `metadata.processing_ms` | number | Processing time in milliseconds |
| `metadata.timing_ms` | object | Named timing values in milliseconds |

```json
{
  "language": "en",
  "reference_text": "Hello big world",
  "sentence": {
    "prob": 0.85,
    "score": 85.0,
    "strictness": 0.5,
    "fluency": 0.8,
    "completeness": 1.0,
    "nativeness": 0.4,
    "scores": {"accuracy": 0.8}
  },
  "words": [
    {
      "text": "Hello",
      "prob": 0.9,
      "score": 90.0,
      "start": 0.0,
      "end": 0.25,
      "omitted": false,
      "present_prob": null,
      "sounds_prob": null,
      "stress_prob": null,
      "tone_prob": null,
      "length_prob": null,
      "phones": [
        {"ipa": "h", "prob": 0.95, "start": 0.0, "end": 0.06, "heard": null}
      ],
      "syllables": []
    }
  ],
  "coaching": [],
  "warnings": [],
  "audio_quality": null,
  "metadata": {
    "model": "zipa-small-crctc-500k",
    "precision": "q4",
    "language": "en",
    "audio_duration": 1.0,
    "audio_sample_rate": 16000,
    "audio_channels": 1,
    "processing_ms": 42.5,
    "timing_ms": {"model": 1.5}
  }
}
```

> The first request for a given language may take longer because the
> pronunciation model is loaded lazily. If downloads are enabled and the model
> is not cached, that first request may also download it.

### Error responses

| Status | When | Body example |
|---|---|---|
| `413` | Audio file exceeds the configured maximum size (default 10 MB) | `{"detail": "Audio file is too large."}` |
| `422` | Missing audio, non-WAV/empty/invalid audio, audio too short/long, sample rate below 8000 Hz, blank/too-long `reference_text`, unsupported language, `strictness` out of range, or no scorable sounds | `{"detail": "Audio must be a WAV file."}` |
| `503` | Pronunciation model is not available or failed to load | `{"detail": "Failed to load Pronunciada for 'en': ..."}` |

---

## 4. Pronunciation Health

**Purpose:** Report the current pronunciation-model state without loading a
model.

**Method and endpoint:** `GET /api/v1/pronunciation/health`

**Authentication:** none.

### Input

None.

### Output

`200 OK` — `application/json`

| Field | Type | Description | Example |
|---|---|---|---|
| `status` | string | `"idle"`, `"ready"`, or `"error"` | `"ready"` |
| `loaded_languages` | array of strings | Languages currently loaded | `["en"]` |
| `errors` | object | Language → error message for failed loads | `{}` |

```json
{
  "status": "ready",
  "loaded_languages": ["en"],
  "errors": {}
}
```

### Error responses

| Status | When | Body example |
|---|---|---|
| `503` | Pronunciation manager is not available | `{"detail": "Pronunciation is not available."}` |

---

## 5. Pronunciation Model Info

**Purpose:** Return configuration and availability information about the
pronunciation model.

**Method and endpoint:** `GET /api/v1/pronunciation/model-info`

**Authentication:** none.

### Input

None.

### Output

`200 OK` — `application/json`

| Field | Type | Description | Example |
|---|---|---|---|
| `library` | string | Pronunciation library name | `"pronunciada"` |
| `library_version` | string or null | Installed library version | `"1.1.7"` |
| `model` | string | Model identifier | `"zipa-small-crctc-500k"` |
| `precision` | string | Precision setting, or `"default"` | `"default"` |
| `device` | string | Device setting | `"cpu"` |
| `cache_dir` | string | Model cache directory | `"C:\\...\\models\\pronunciation"` |
| `model_cached` | boolean or null | Whether the model is cached locally; `null` if unknown | `true` |
| `default_language` | string | Default language | `"en"` |
| `supported_languages` | array of strings | Supported language codes | `["en","zh","ja",...]` |
| `loaded_languages` | array of strings | Currently loaded languages | `[]` |
| `lazy_loading` | boolean | Whether the model loads on first request | `true` |
| `allow_download` | boolean | Whether the model may be downloaded | `true` |

```json
{
  "library": "pronunciada",
  "library_version": "1.1.7",
  "model": "zipa-small-crctc-500k",
  "precision": "default",
  "device": "cpu",
  "cache_dir": "C:\\Users\\user\\learnen-ai-engine\\models\\pronunciation",
  "model_cached": true,
  "default_language": "en",
  "supported_languages": ["en", "zh", "ja", "es", "fr", "de", "it", "pt", "ru", "ko"],
  "loaded_languages": [],
  "lazy_loading": true,
  "allow_download": true
}
```

### Error responses

| Status | When | Body example |
|---|---|---|
| `503` | Pronunciation manager is not available | `{"detail": "Pronunciation is not available."}` |

---

## 6. Vocabulary Image Generation

**Purpose:** Generate an educational illustration for a vocabulary word. The
AI Engine forwards the request to an external image-generation server.

**Method and endpoint:** `POST /api/v1/images/generate`

**Authentication:** none for the caller. Server-side, the AI Engine may send an
optional `X-API-Key` header to the external server if configured. That key is
not supplied by the LearnEN Backend.

### Input

`Content-Type: application/json`

| Field | Type | Required | Constraints | Example |
|---|---|---|---|---|
| `word` | string | Yes | 1–100 characters; leading/trailing whitespace is trimmed; must not be blank | `"apple"` |

```json
{
  "word": "apple"
}
```

### Output

`200 OK` — `application/json`

| Field | Type | Description | Example |
|---|---|---|---|
| `word` | string | Word that was generated | `"apple"` |
| `prompt` | string | Prompt used for image generation | `"clean flat-color educational illustration of a red apple, plain light background, no text"` |
| `status` | string | Generation status; default `"success"` | `"success"` |
| `image_url` | string or null | URL of the generated image | `null` |
| `image_base64` | string or null | Base64-encoded image bytes | `"iVBORw0KGgoAAAANSUhEUg..."` |
| `content_type` | string or null | MIME type of the image | `"image/png"` |

At least one of `image_url` or `image_base64` is always present. Extra fields
returned by the external server are preserved and passed through.

Example with Base64 image:

```json
{
  "word": "apple",
  "prompt": "clean flat-color educational illustration of a red apple, plain light background, no text",
  "status": "success",
  "image_url": null,
  "image_base64": "iVBORw0KGgoAAAANSUhEUgAA...",
  "content_type": "image/png"
}
```

Example with image URL:

```json
{
  "word": "apple",
  "prompt": "clean flat-color educational illustration of a red apple, plain light background, no text",
  "status": "success",
  "image_url": "https://example.com/images/apple.png",
  "image_base64": null,
  "content_type": "image/png"
}
```

### Error responses

| Status | When | Body example |
|---|---|---|
| `422` | Missing/blank `word`, or `word` longer than 100 characters | Standard validation error |
| `502` | External server unreachable, returned a non-2xx status, returned invalid JSON, or returned an invalid response schema | `{"detail": "Could not connect to the image generation server."}` / `{"detail": "Image generation server failed."}` / `{"detail": "Invalid response from the image generation server."}` |
| `503` | Image generation is not configured (external URL missing or invalid) | `{"detail": "Image generation is not configured."}` |
| `504` | External server did not respond within the configured timeout (default 300 s) | `{"detail": "Image generation timed out."}` |

### Configuration required

The endpoint is only usable when the AI Engine is configured with the external
server base URL. The base URL must be an absolute `http://` or `https://` URL.

| Environment variable | Default | Meaning |
|---|---|---|
| `LEARNEN_KAGGLE_AI_URL` | empty | Base URL of the external image server. Empty disables the endpoint (`503`). |
| `LEARNEN_KAGGLE_AI_GENERATE_PATH` | `/generate` | Path appended to the base URL. |
| `LEARNEN_KAGGLE_AI_TIMEOUT` | `300.0` | Request timeout in seconds. |
| `LEARNEN_KAGGLE_AI_API_KEY` | empty | Optional key sent to the external server as `X-API-Key`. |

Set `LEARNEN_KAGGLE_AI_URL` to the base URL only. Do not append `/generate`;
the AI Engine appends it automatically.

### Example request

```bash
curl -X POST "http://localhost:8080/api/v1/images/generate" \
  -H "Content-Type: application/json" \
  -d '{"word":"apple"}'
```

---

## 7. Engine Health

**Purpose:** Report whether the TTS and alignment engines are ready.

**Method and endpoint:** `GET /health`

**Authentication:** none.

### Input

None.

### Output

`200 OK`:

```json
{
  "status": "ready"
}
```

`503 Service Unavailable` when not ready:

```json
{
  "status": "not_ready"
}
```

> This endpoint reflects TTS and alignment readiness only. Use
> `/api/v1/pronunciation/health` for pronunciation readiness and
> `/api/v1/images/generate` configuration for image generation.

---

## 8. Engine Root

**Purpose:** Basic liveness/identification endpoint.

**Method and endpoint:** `GET /`

**Authentication:** none.

### Input

None.

### Output

`200 OK`:

```json
{
  "message": "Learnen AI Engine is running",
  "status": "ok"
}
```

---

## Integration notes

- **No client authentication** is required by any endpoint in this AI Engine.
- **TTS output is binary WAV.** Do not parse it as JSON. The aligned variant
  returns WAV audio as a Base64 string inside JSON.
- **Word timestamps are relative to the returned audio** and are expressed in
  seconds.
- **Pronunciation assessment expects WAV audio** in `multipart/form-data`.
  Convert other formats to WAV before sending.
- **First pronunciation request per language may be slow** because the model is
  loaded on demand.
- **Image generation depends on an external server.** If it is not configured,
  the endpoint returns `503`; if the external server is unavailable or returns
  invalid data, it returns `502` or `504`.
- **Validation limits are enforced by the server.** The documented ranges above
  reflect the actual request models and service checks.

## Verification status

All eight endpoints documented above are implemented and registered in the
application. Automated tests cover the TTS, alignment, pronunciation, and image
generation contracts, including their error responses.

One external dependency remains environment-specific: real image generation
requires `LEARNEN_KAGGLE_AI_URL` to point at a running external image server.
Without that configuration the endpoint correctly returns `503`. No documented
endpoint is a stub or placeholder.
