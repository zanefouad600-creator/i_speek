import pytest

from app.core import lifespan as lifespan_module
from app.models.pronunciation import pronunciation_manager as manager_module
from tests.fakes import FakeAlignmentEngine, FakePronunciationAdapter, FakeTTSEngine


@pytest.fixture(autouse=True)
def patch_engines(monkeypatch):
    for cls in (FakeTTSEngine, FakeAlignmentEngine, FakePronunciationAdapter):
        cls.instances, cls.load_calls, cls.fail = [], 0, False
    monkeypatch.setattr(lifespan_module, "KokoroEngine", FakeTTSEngine)
    monkeypatch.setattr(lifespan_module, "Wav2Vec2Engine", FakeAlignmentEngine)
    monkeypatch.setattr(manager_module, "PronunciadaAdapter", FakePronunciationAdapter)
