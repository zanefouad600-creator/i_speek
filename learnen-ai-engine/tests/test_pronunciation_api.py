import numpy as np
from fastapi.testclient import TestClient

from app.core.audio import to_wav_bytes
from app.main import app
from tests.fakes import FakePronunciationAdapter


def wav_bytes(seconds=1.0) -> bytes:
    return to_wav_bytes(np.zeros(int(seconds * 16000), dtype=np.float32), 16000)


def post(client, *, audio=None, text="Hello big world", **extra):
    files = {"audio": ("clip.wav", audio if audio is not None else wav_bytes(), "audio/wav")}
    data = {"reference_text": text, **extra}
    return client.post("/api/v1/pronunciation/assess", files=files, data=data)


def test_assess_success():
    with TestClient(app) as client:
        r = post(client, language="en")
        assert r.status_code == 200
        body = r.json()
        assert body["sentence"]["score"] == 85.0
        assert [w["text"] for w in body["words"]] == ["Hello", "big", "world"]
        assert body["metadata"]["language"] == "en"


def test_language_defaults_to_en_and_strictness_passed():
    with TestClient(app) as client:
        r = post(client, strictness="0.9")
        assert r.status_code == 200
        assert r.json()["sentence"]["strictness"] == 0.9


def test_invalid_wav_returns_422():
    with TestClient(app) as client:
        assert post(client, audio=b"nope").status_code == 422


def test_empty_text_returns_422():
    with TestClient(app) as client:
        assert post(client, text="").status_code == 422


def test_strictness_out_of_range_returns_422():
    with TestClient(app) as client:
        assert post(client, strictness="2").status_code == 422


def test_missing_audio_returns_422():
    with TestClient(app) as client:
        r = client.post("/api/v1/pronunciation/assess", data={"reference_text": "Hi"})
        assert r.status_code == 422


def test_unsupported_language_returns_422():
    with TestClient(app) as client:
        assert post(client, language="xx").status_code == 422


def test_model_failure_returns_503():
    with TestClient(app) as client:
        FakePronunciationAdapter.fail = True
        assert post(client).status_code == 503


def test_health_idle_then_ready_after_first_request():
    with TestClient(app) as client:
        assert client.get("/api/v1/pronunciation/health").json()["status"] == "idle"
        post(client)
        body = client.get("/api/v1/pronunciation/health").json()
        assert body["status"] == "ready"
        assert body["loaded_languages"] == ["en"]


def test_model_info():
    with TestClient(app) as client:
        body = client.get("/api/v1/pronunciation/model-info").json()
        assert body["model"] == "zipa-small-crctc-500k"
        assert "en" in body["supported_languages"]
        assert body["lazy_loading"] is True


def test_tts_generate_endpoint_and_existing_routes_still_work():
    with TestClient(app) as client:
        r = client.post("/tts/generate", json={"text": "Hello"})
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("audio/wav")
        assert r.content[:4] == b"RIFF"
        r2 = client.post("/tts/generate-and-align", json={"text": "Hello world"})
        assert r2.status_code == 200
        assert client.get("/health").json() == {"status": "ready"}
