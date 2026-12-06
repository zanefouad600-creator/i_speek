import threading

import pytest

from app.core.config import Settings
from app.models.pronunciation.pronunciada import PronunciationModelError
from app.models.pronunciation.pronunciation_manager import (
    PronunciationManager,
    UnsupportedLanguageError,
)
from tests.fakes import FakePronunciationAdapter


def make_manager() -> PronunciationManager:
    return PronunciationManager(Settings())


def test_lazy_nothing_loaded_at_construction():
    m = make_manager()
    assert FakePronunciationAdapter.load_calls == 0
    assert m.status()["status"] == "idle"


def test_loads_once_and_reuses():
    m = make_manager()
    a1 = m.get("en")
    a2 = m.get("en")
    assert a1 is a2
    assert FakePronunciationAdapter.load_calls == 1
    assert m.status() == {"status": "ready", "loaded_languages": ["en"], "errors": {}}


def test_separate_adapter_per_language():
    m = make_manager()
    m.get("en")
    m.get("fr")
    assert FakePronunciationAdapter.load_calls == 2
    assert m.loaded_languages() == ["en", "fr"]


def test_concurrent_first_requests_load_once():
    m = make_manager()
    results = []
    threads = [threading.Thread(target=lambda: results.append(m.get("en"))) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert FakePronunciationAdapter.load_calls == 1
    assert len({id(r) for r in results}) == 1


def test_failure_is_recorded_and_retry_possible():
    m = make_manager()
    FakePronunciationAdapter.fail = True
    with pytest.raises(PronunciationModelError):
        m.get("en")
    assert m.status()["status"] == "error"
    assert "en" in m.status()["errors"]

    FakePronunciationAdapter.fail = False
    m.get("en")
    assert m.status()["status"] == "ready"
    assert m.status()["errors"] == {}


@pytest.mark.parametrize("raw,expected", [("en-US", "en"), ("PT_br", "pt"), (" fr ", "fr"), (None, "en")])
def test_normalize_language(raw, expected):
    assert make_manager().normalize_language(raw) == expected


def test_unsupported_language():
    with pytest.raises(UnsupportedLanguageError):
        make_manager().normalize_language("xx")


def test_close_releases_adapters():
    m = make_manager()
    adapter = m.get("en")
    m.close()
    assert adapter.closed is True
    assert m.loaded_languages() == []
