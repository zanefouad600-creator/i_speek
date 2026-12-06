import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import lifespan as lifespan_module
from app.models.tts.kokoro import KokoroLoadError


class FakeEngine:
    instances: list["FakeEngine"] = []
    load_calls = 0
    fail = False

    def __init__(self, settings):
        self.ready = False
        self.closed = False
        self.sample_rate = 24000
        FakeEngine.instances.append(self)

    @property
    def is_ready(self):
        return self.ready

    def load(self):
        FakeEngine.load_calls += 1
        if FakeEngine.fail:
            raise KokoroLoadError("boom")
        self.ready = True

    def synthesize(self, text, voice=None, speed=None):
        return np.zeros(10, dtype=np.float32)

    def close(self):
        self.closed = True
        self.ready = False


@pytest.fixture(autouse=True)
def patch_engine(monkeypatch):
    FakeEngine.instances, FakeEngine.load_calls, FakeEngine.fail = [], 0, False
    monkeypatch.setattr(lifespan_module, "KokoroEngine", FakeEngine)


def make_app() -> FastAPI:
    return FastAPI(lifespan=lifespan_module.lifespan)


def test_starts_without_errors_and_is_ready():
    app = make_app()
    with TestClient(app):
        assert app.state.ready is True
        assert app.state.tts_service.is_ready


def test_model_loaded_once_and_not_reloaded_per_generation():
    app = make_app()
    with TestClient(app):
        for _ in range(3):
            app.state.tts_service.synthesize("hello")
        assert FakeEngine.load_calls == 1


def test_shutdown_releases_resources():
    app = make_app()
    with TestClient(app):
        engine = app.state.tts_engine
    assert engine.closed is True
    assert app.state.ready is False
    assert app.state.tts_service is None


def test_load_failure_prevents_startup():
    FakeEngine.fail = True
    app = make_app()
    with pytest.raises(KokoroLoadError):
        with TestClient(app):
            pass
    assert app.state.ready is False