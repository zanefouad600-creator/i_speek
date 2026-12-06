import numpy as np

from app.models.alignment.wav2vec2 import Wav2Vec2LoadError
from app.models.tts.kokoro import KokoroLoadError

VOCAB = {
    "<pad>": 0,
    "|": 1,
    "'": 2,
    **{c: i + 3 for i, c in enumerate("ABCDEFGHIJKLMNOPQRSTUVWXYZ")},
}


class FakeTTSEngine:
    instances: list = []
    load_calls = 0
    fail = False
    sample_rate = 24000

    def __init__(self, settings):
        self.ready = False
        self.closed = False
        FakeTTSEngine.instances.append(self)

    @property
    def is_ready(self):
        return self.ready

    def load(self):
        FakeTTSEngine.load_calls += 1
        if FakeTTSEngine.fail:
            raise KokoroLoadError("boom")
        self.ready = True

    def synthesize(self, text, voice=None, speed=None):
        if not text.strip():
            raise ValueError("text must not be empty.")
        return np.zeros(24000, dtype=np.float32)  # ثانية واحدة

    def close(self):
        self.closed = True
        self.ready = False


class FakeAlignmentEngine:
    instances: list = []
    load_calls = 0
    fail = False
    sample_rate = 16000
    char_to_id = VOCAB
    blank_id = 0
    delimiter_id = 1

    def __init__(self, settings):
        self.ready = False
        self.closed = False
        FakeAlignmentEngine.instances.append(self)

    @property
    def is_ready(self):
        return self.ready

    def load(self):
        FakeAlignmentEngine.load_calls += 1
        if FakeAlignmentEngine.fail:
            raise Wav2Vec2LoadError("boom")
        self.ready = True

    def emissions(self, audio):
        frames = max(len(audio) // 320, 1)
        return np.full((frames, len(VOCAB)), -np.log(len(VOCAB)), dtype=np.float32)

    def close(self):
        self.closed = True
        self.ready = False


class FakePronunciationAdapter:
    """بديل لـ PronunciadaAdapter بلا نموذج حقيقي."""

    instances: list = []
    load_calls = 0
    fail = False
    precision = "q4"

    def __init__(self, settings, lang):
        self.lang = lang
        self.loaded = False
        self.closed = False
        FakePronunciationAdapter.instances.append(self)

    def load(self):
        import time

        time.sleep(0.05)  # يعطي فرصة لتداخل الخيوط في اختبار التزامن
        FakePronunciationAdapter.load_calls += 1
        if FakePronunciationAdapter.fail:
            from app.models.pronunciation.pronunciada import PronunciationModelError

            raise PronunciationModelError("boom")
        self.loaded = True

    def assess(self, audio, text, strictness=None):
        if text.strip() == "???":
            raise ValueError("no scorable sounds")
        words = [
            {
                "text": w,
                "prob": 0.9,
                "score": 90.0,
                "start": i * 0.3,
                "end": i * 0.3 + 0.25,
                "omitted": False,
                "phones": [{"ipa": "a", "prob": 0.9, "start": 0.0, "end": 0.1, "heard": None}],
            }
            for i, w in enumerate(text.split())
        ]
        return {
            "language": self.lang,
            "reference_text": text,
            "sentence": {
                "prob": 0.85,
                "score": 85.0,
                "strictness": strictness if strictness is not None else 0.5,
                "fluency": 0.8,
                "completeness": 1.0,
                "nativeness": 0.4,
                "scores": {"accuracy": 0.8},
            },
            "words": words,
            "coaching": [],
            "warnings": [],
            "audio_quality": None,
            "timing_ms": {"model": 1.5},
        }

    def close(self):
        self.closed = True
        self.loaded = False
