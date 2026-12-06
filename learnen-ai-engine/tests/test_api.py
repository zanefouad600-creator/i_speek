from fastapi.testclient import TestClient

from app.main import app


def test_health_ready():
    with TestClient(app) as client:
        assert client.get("/health").json() == {"status": "ready"}


def test_generate_and_align_returns_audio_and_words():
    with TestClient(app) as client:
        r = client.post("/tts/generate-and-align", json={"text": "Hello how are you"})
        assert r.status_code == 200
        data = r.json()
        assert data["sample_rate"] == 24000
        assert data["audio_base64"]
        words = data["words"]
        assert [w["word"] for w in words] == ["Hello", "how", "are", "you"]
        starts = [w["start"] for w in words]
        assert starts == sorted(starts)
        assert all(w["end"] >= w["start"] for w in words)


def test_empty_text_rejected():
    with TestClient(app) as client:
        assert client.post("/tts/generate-and-align", json={"text": ""}).status_code == 422
        assert client.post("/tts/generate-and-align", json={"text": "   "}).status_code == 422


def _wav_bytes(seconds: float = 1.0) -> bytes:
    import numpy as np
    from app.core.audio import to_wav_bytes

    return to_wav_bytes(np.zeros(int(24000 * seconds), dtype=np.float32), 24000)


def test_align_supplied_audio_returns_hash_of_exact_bytes():
    import hashlib

    wav = _wav_bytes()
    with TestClient(app) as client:
        r = client.post(
            "/tts/align",
            data={"text": "Hello how are you"},
            files={"audio": ("page.wav", wav, "audio/wav")},
        )
        assert r.status_code == 200
        data = r.json()
        assert data["audio_sha256"] == hashlib.sha256(wav).hexdigest()
        assert data["sample_rate"] == 24000
        assert data["duration"] > 0
        assert [w["word"] for w in data["words"]] == ["Hello", "how", "are", "you"]


def test_align_rejects_non_wav_and_empty_audio():
    with TestClient(app) as client:
        not_wav = client.post(
            "/tts/align",
            data={"text": "Hello there"},
            files={"audio": ("a.wav", b"this is not wav audio", "audio/wav")},
        )
        assert not_wav.status_code == 400

        empty = client.post(
            "/tts/align",
            data={"text": "Hello there"},
            files={"audio": ("a.wav", b"", "audio/wav")},
        )
        assert empty.status_code == 400


def test_align_rejects_blank_text():
    wav = _wav_bytes()
    with TestClient(app) as client:
        r = client.post(
            "/tts/align",
            data={"text": "   "},
            files={"audio": ("a.wav", wav, "audio/wav")},
        )
        assert r.status_code == 422
