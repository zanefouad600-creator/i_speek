import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core import lifespan as lifespan_module
from app.core.config import Settings
from app.main import app
from app.services import image_generation as image_service_module

KAGGLE_URL = "https://kaggle.test/proxy"
ENDPOINT = f"{KAGGLE_URL}/generate"


class FakeResponse:
    def __init__(self, status_code=200, payload=None, json_error=None):
        self.status_code = status_code
        self._payload = payload
        self._json_error = json_error
        self.text = "" if payload is None else json.dumps(payload)

    def json(self):
        if self._json_error is not None:
            raise self._json_error
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            request = httpx.Request("POST", ENDPOINT)
            response = httpx.Response(self.status_code, request=request)
            raise httpx.HTTPStatusError(
                "upstream error", request=request, response=response
            )


class FakeAsyncClient:
    response = None
    error = None
    calls = []

    def __init__(self, *args, **kwargs):
        self.timeout = kwargs.get("timeout")

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def post(self, url, json=None, headers=None):
        FakeAsyncClient.calls.append(
            {"url": url, "json": json, "headers": headers, "timeout": self.timeout}
        )
        if FakeAsyncClient.error is not None:
            raise FakeAsyncClient.error
        return FakeAsyncClient.response


@pytest.fixture
def fake_http(monkeypatch):
    FakeAsyncClient.response = None
    FakeAsyncClient.error = None
    FakeAsyncClient.calls = []
    monkeypatch.setattr(
        image_service_module.httpx, "AsyncClient", FakeAsyncClient
    )
    return FakeAsyncClient


def make_client(monkeypatch, settings: Settings) -> TestClient:
    monkeypatch.setattr(lifespan_module, "get_settings", lambda: settings)
    return TestClient(app)


@pytest.fixture
def client(monkeypatch, fake_http):
    settings = Settings(kaggle_ai_url=KAGGLE_URL, kaggle_ai_timeout=12.5)
    with make_client(monkeypatch, settings) as test_client:
        yield test_client


@pytest.fixture
def client_without_url(monkeypatch, fake_http):
    settings = Settings(kaggle_ai_url="")
    with make_client(monkeypatch, settings) as test_client:
        yield test_client


def success_payload(**overrides):
    payload = {
        "word": "apple",
        "prompt": "A red apple on a wooden table.",
        "status": "success",
        "image_url": "https://kaggle.test/images/apple.png",
    }
    payload.update(overrides)
    return payload


def test_generate_success_returns_validated_response(client, fake_http):
    fake_http.response = FakeResponse(payload=success_payload())

    response = client.post("/api/v1/images/generate", json={"word": "  apple  "})

    assert response.status_code == 200
    body = response.json()
    assert body["word"] == "apple"
    assert body["prompt"] == "A red apple on a wooden table."
    assert body["status"] == "success"
    assert body["image_url"] == "https://kaggle.test/images/apple.png"
    assert fake_http.calls == [
        {
            "url": ENDPOINT,
            "json": {"word": "apple"},
            "headers": {"Accept": "application/json"},
            "timeout": 12.5,
        }
    ]


def test_configured_api_key_is_sent_as_header(monkeypatch, fake_http):
    settings = Settings(
        kaggle_ai_url=KAGGLE_URL,
        kaggle_ai_api_key="test-secret",
    )
    fake_http.response = FakeResponse(payload=success_payload())

    with make_client(monkeypatch, settings) as test_client:
        response = test_client.post(
            "/api/v1/images/generate", json={"word": "apple"}
        )

    assert response.status_code == 200
    assert fake_http.calls[0]["headers"] == {
        "Accept": "application/json",
        "X-API-Key": "test-secret",
    }


def test_generate_preserves_extra_response_fields(client, fake_http):
    fake_http.response = FakeResponse(payload=success_payload(seed=42))

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 200
    assert response.json()["seed"] == 42


def test_generate_success_with_base64_image(client, fake_http):
    fake_http.response = FakeResponse(
        payload=success_payload(
            image_url=None,
            image_base64="iVBORw0KGgoAAAANSUhEUg==",
            content_type="image/png",
        )
    )

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 200
    body = response.json()
    assert body["image_url"] is None
    assert body["image_base64"] == "iVBORw0KGgoAAAANSUhEUg=="
    assert body["content_type"] == "image/png"


@pytest.mark.parametrize("word", ["", "   "])
def test_invalid_word_returns_422(client, fake_http, word):
    response = client.post("/api/v1/images/generate", json={"word": word})

    assert response.status_code == 422
    assert fake_http.calls == []


def test_missing_configuration_returns_503(client_without_url, fake_http):
    response = client_without_url.post(
        "/api/v1/images/generate", json={"word": "apple"}
    )

    assert response.status_code == 503
    assert fake_http.calls == []


def test_query_string_token_is_preserved_without_leaking(monkeypatch, fake_http):
    settings = Settings(
        kaggle_ai_url="https://kaggle.test/proxy?token=secret-token"
    )
    fake_http.response = FakeResponse(payload=success_payload())

    with make_client(monkeypatch, settings) as test_client:
        response = test_client.post(
            "/api/v1/images/generate", json={"word": "apple"}
        )

    assert response.status_code == 200
    assert fake_http.calls[0]["url"] == (
        "https://kaggle.test/proxy/generate?token=secret-token"
    )
    assert "secret-token" not in response.text


def test_invalid_url_configuration_returns_503(monkeypatch, fake_http):
    settings = Settings(kaggle_ai_url="not-a-valid-url")
    with make_client(monkeypatch, settings) as test_client:
        response = test_client.post(
            "/api/v1/images/generate", json={"word": "apple"}
        )

    assert response.status_code == 503
    assert fake_http.calls == []


def test_kaggle_timeout_returns_504(client, fake_http):
    fake_http.error = httpx.TimeoutException("timed out")

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 504
    assert response.json()["detail"] == "Image generation timed out."


def test_kaggle_connection_error_returns_502(client, fake_http):
    fake_http.error = httpx.ConnectError("connection refused")

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 502
    assert response.json()["detail"] == (
        "Could not connect to the image generation server."
    )


def test_kaggle_http_error_returns_502(client, fake_http):
    fake_http.response = FakeResponse(status_code=500, payload={"error": "boom"})

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 502
    assert response.json()["detail"] == "Image generation server failed."


def test_invalid_json_returns_502(client, fake_http):
    fake_http.response = FakeResponse(
        json_error=json.JSONDecodeError("bad json", "doc", 0)
    )

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 502
    assert response.json()["detail"] == (
        "Invalid response from the image generation server."
    )


def test_invalid_response_schema_returns_502(client, fake_http):
    fake_http.response = FakeResponse(payload={"word": "apple"})

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 502
    assert response.json()["detail"] == (
        "Invalid response from the image generation server."
    )


def test_errors_do_not_expose_kaggle_url(client, fake_http):
    fake_http.error = httpx.ConnectError("connection refused")

    response = client.post("/api/v1/images/generate", json={"word": "apple"})

    assert response.status_code == 502
    assert KAGGLE_URL not in response.text
    assert "kaggle.test" not in response.text


def test_router_is_registered_and_old_route_is_gone():
    paths = app.openapi()["paths"]

    assert "/api/v1/images/generate" in paths
    assert "/images/generate" not in paths


def test_existing_tts_and_pronunciation_routes_still_registered():
    paths = app.openapi()["paths"]

    assert "/tts/generate" in paths
    assert "/tts/generate-and-align" in paths
    assert "/api/v1/pronunciation/assess" in paths
    assert "/api/v1/pronunciation/health" in paths
    assert "/api/v1/pronunciation/model-info" in paths
