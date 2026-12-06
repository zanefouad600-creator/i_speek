from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.security import configure_api_key_auth


def _app() -> FastAPI:
    """Tiny app so the middleware can be exercised without the model lifespan."""

    app = FastAPI()

    @app.get("/health")
    def health():
        return {"status": "ready"}

    @app.get("/private")
    def private():
        return {"ok": True}

    configure_api_key_auth(app)
    return app


def test_auth_disabled_when_key_empty(monkeypatch):
    monkeypatch.delenv("AI_ENGINE_API_KEY", raising=False)
    with TestClient(_app()) as client:
        assert client.get("/private").status_code == 200


def test_operational_endpoints_stay_open(monkeypatch):
    monkeypatch.setenv("AI_ENGINE_API_KEY", "secret-value")
    with TestClient(_app()) as client:
        assert client.get("/health").status_code == 200
        # FastAPI registers /docs by default; what matters is that it is not
        # rejected by the key check.
        assert client.get("/docs").status_code != 401
        assert client.get("/openapi.json").status_code != 401


def test_private_endpoint_requires_key(monkeypatch):
    monkeypatch.setenv("AI_ENGINE_API_KEY", "secret-value")
    with TestClient(_app()) as client:
        assert client.get("/private").status_code == 401
        assert client.get("/private", headers={"X-API-Key": "wrong"}).status_code == 401
        ok = client.get("/private", headers={"X-API-Key": "secret-value"})
        assert ok.status_code == 200
        assert ok.json() == {"ok": True}


def test_non_ascii_key_is_rejected_not_crashing(monkeypatch):
    monkeypatch.setenv("AI_ENGINE_API_KEY", "secret-value")
    with TestClient(_app()) as client:
        # httpx only sends ASCII str headers; bytes are passed through and
        # Starlette decodes them as latin-1, which makes the provided value
        # non-ASCII. compare_digest must reject it instead of raising.
        response = client.get("/private", headers={"X-API-Key": b"cl\xe9"})
        assert response.status_code == 401
