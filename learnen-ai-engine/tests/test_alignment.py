import numpy as np
import pytest

from app.core.audio import resample
from app.pipelines.alignment_pipeline import AlignmentError, AlignmentPipeline
from tests.fakes import VOCAB, FakeAlignmentEngine


class ScriptedEngine(FakeAlignmentEngine):
    """emissions تعطي كل رمز 10 frames بالترتيب: A B | C D."""

    def emissions(self, audio):
        order = ["A", "B", "|", "C", "D"]
        frames = 60
        lp = np.full((frames, len(VOCAB)), np.log(0.001), dtype=np.float32)
        for k, ch in enumerate(order):
            lp[k * 10 : (k + 1) * 10, VOCAB[ch]] = np.log(0.99)
        lp[50:, 0] = np.log(0.99)  # blank في النهاية
        return lp


AUDIO = np.zeros(60 * 320, dtype=np.float32)  # 1.2s عند 16k


def test_resample_24k_to_16k_length():
    out = resample(np.zeros(24000, dtype=np.float32), 24000, 16000)
    assert len(out) == 16000


def test_word_timings_from_scripted_emissions():
    pipe = AlignmentPipeline(ScriptedEngine(None))
    words = pipe.run(AUDIO, 16000, "AB CD")
    assert [w.word for w in words] == ["AB", "CD"]
    assert (words[0].start, words[0].end) == (0.0, 0.4)
    assert (words[1].start, words[1].end) == (0.6, 1.0)


def test_punctuation_kept_and_number_word_gets_boundary_timing():
    pipe = AlignmentPipeline(ScriptedEngine(None))
    words = pipe.run(AUDIO, 16000, "AB, 2026 CD")
    assert words[0].word == "AB,"
    # Numeric tokens are now spelled into alignable letters, so they get a
    # real interval instead of the old zero-duration boundary timing.
    assert words[1].word == "2026"
    assert words[1].end > words[1].start
    assert words[1].start >= words[0].start


def test_no_alignable_text_raises():
    pipe = AlignmentPipeline(FakeAlignmentEngine(None))
    with pytest.raises(AlignmentError):
        pipe.run(AUDIO, 16000, "!!! ???")


def test_audio_too_short_raises():
    pipe = AlignmentPipeline(FakeAlignmentEngine(None))
    with pytest.raises(AlignmentError):
        pipe.run(np.zeros(640, dtype=np.float32), 16000, "hello world")


def test_decode_wav_bytes_roundtrip_and_validation():
    from app.core.audio import decode_wav_bytes, to_wav_bytes

    original = (np.sin(np.linspace(0, 12, 24000)) * 0.5).astype(np.float32)
    decoded, sample_rate = decode_wav_bytes(to_wav_bytes(original, 24000))
    assert sample_rate == 24000
    assert len(decoded) == 24000
    assert np.allclose(decoded, original, atol=2 / 32768)

    with pytest.raises(ValueError):
        decode_wav_bytes(b"")
    with pytest.raises(ValueError):
        decode_wav_bytes(b"not a wav file at all")


def test_numeric_token_letters_spelling():
    from app.pipelines.alignment_pipeline import numeric_token_letters

    assert numeric_token_letters("14.") == "FOURTEEN"
    assert numeric_token_letters("2026") == "TWENTY TWENTY SIX"
    assert numeric_token_letters("3.5") == "THREE POINT FIVE"
    assert numeric_token_letters("1,202") == "ONE THOUSAND TWO HUNDRED TWO"
    assert numeric_token_letters("1202") == "TWELVE OH TWO"
    assert numeric_token_letters("1st") == "FIRST"
    assert numeric_token_letters("23rd") == "TWENTY THIRD"
    assert numeric_token_letters("hello") is None
    assert numeric_token_letters("—") is None
    assert numeric_token_letters("1000000") is None
    # Standalone 4-digit numbers use the year reading the TTS frontend
    # (misaki -> num2words to='year') actually speaks.
    assert numeric_token_letters("1900") == "NINETEEN HUNDRED"
    assert numeric_token_letters("2005") == "TWO THOUSAND FIVE"
    assert numeric_token_letters("1010") == "TEN TEN"


class NumericScriptedEngine(FakeAlignmentEngine):
    """Emissions for token sequence: A B | F O U R T E E N | C D."""

    def emissions(self, audio):
        order = ["A", "B", "|", "F", "O", "U", "R", "T", "E", "E", "N", "|", "C", "D"]
        per_token = 3
        frames = len(order) * per_token + 30
        lp = np.full((frames, len(VOCAB)), np.log(0.001), dtype=np.float32)
        for k, ch in enumerate(order):
            lp[k * per_token:(k + 1) * per_token, VOCAB[ch]] = np.log(0.99)
        lp[len(order) * per_token:, 0] = np.log(0.99)
        return lp


def test_numeric_token_gets_real_interval_not_zero_duration():
    pipe = AlignmentPipeline(NumericScriptedEngine(None))
    audio = np.zeros(72 * 320, dtype=np.float32)  # 1.44s at 16k
    words = pipe.run(audio, 16000, "AB 14 CD")
    assert [w.word for w in words] == ["AB", "14", "CD"]
    numeric = words[1]
    assert numeric.end > numeric.start  # real interval, not boundary timing
    assert words[0].end <= numeric.start + 1e-9
    assert numeric.end <= words[2].start + 1e-9
