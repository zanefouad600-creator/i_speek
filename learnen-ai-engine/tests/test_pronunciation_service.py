import numpy as np
import pytest

from app.core.audio import to_wav_bytes
from app.core.config import Settings
from app.models.pronunciation.pronunciada import PronunciationModelError
from app.models.pronunciation.pronunciation_manager import PronunciationManager
from app.services.pronunciation_service import PronunciationInputError, PronunciationService
from tests.fakes import FakePronunciationAdapter


def wav(seconds=1.0, sr=16000, channels=1) -> bytes:
    audio = np.zeros(int(seconds * sr), dtype=np.float32)
    return to_wav_bytes(audio, sr)


@pytest.fixture
def service():
    settings = Settings()
    return PronunciationService(PronunciationManager(settings), settings)


def test_assess_ok(service):
    res = service.assess(wav(), "Hello big world", "en")
    assert res.language == "en"
    assert [w.text for w in res.words] == ["Hello", "big", "world"]
    assert res.metadata.audio_duration == 1.0
    assert res.metadata.audio_sample_rate == 16000
    assert res.metadata.model == "zipa-small-crctc-500k"
    assert res.metadata.timing_ms == {"model": 1.5}


def test_model_loaded_once_across_requests(service):
    for _ in range(3):
        service.assess(wav(), "Hello", "en")
    assert FakePronunciationAdapter.load_calls == 1


@pytest.mark.parametrize("text", ["", "   "])
def test_empty_text_rejected(service, text):
    with pytest.raises(PronunciationInputError):
        service.assess(wav(), text, "en")


def test_too_long_text_rejected(service):
    with pytest.raises(PronunciationInputError):
        service.assess(wav(), "a " * 400, "en")


def test_invalid_audio_rejected(service):
    with pytest.raises(PronunciationInputError):
        service.assess(b"not a wav", "Hello", "en")


def test_audio_too_short_rejected(service):
    with pytest.raises(PronunciationInputError):
        service.assess(wav(0.1), "Hello", "en")


def test_audio_too_long_rejected(service):
    with pytest.raises(PronunciationInputError):
        service.assess(wav(31), "Hello", "en")


def test_unsupported_language_rejected(service):
    with pytest.raises(PronunciationInputError):
        service.assess(wav(), "Hello", "xx")


def test_scorer_value_error_becomes_input_error(service):
    with pytest.raises(PronunciationInputError):
        service.assess(wav(), "???", "en")


def test_model_failure_propagates(service):
    FakePronunciationAdapter.fail = True
    with pytest.raises(PronunciationModelError):
        service.assess(wav(), "Hello", "en")


def test_validation_happens_before_model_load(service):
    with pytest.raises(PronunciationInputError):
        service.assess(b"junk", "Hello", "en")
    assert FakePronunciationAdapter.load_calls == 0
