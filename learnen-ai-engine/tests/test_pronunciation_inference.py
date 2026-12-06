import json

from pronunciada.types import PhoneResult, SentenceResult, SyllableResult, WordResult

from app.models.pronunciation.pronunciada import normalize_result


def sample_result() -> SentenceResult:
    return SentenceResult(
        lang="en",
        text="It was a float",
        prob=0.75,
        strictness=0.5,
        words=[
            WordResult(
                text="float",
                prob=0.1,
                start=1.0,
                end=1.5,
                phones=[
                    PhoneResult(ipa="f", prob=0.83, start=1.0, end=1.1),
                    PhoneResult(ipa="l", prob=0.27, start=1.1, end=1.2, heard=""),
                ],
                syllables=[SyllableResult(text="float", start=1.0, end=1.5)],
                present_prob=0.9,
            )
        ],
        fluency=0.85,
        completeness=1.0,
        warnings=["clipped"],
        scores={"accuracy": 0.76, "fluency": 0.85},
        timing_ms={"model": 12.3456},
        audio={"issues": [], "retry_recommended": False},
        nativeness=0.2,
    )


def test_normalize_maps_sentence_words_and_phones():
    out = normalize_result(sample_result(), coaching=[{"word": "float", "severity": 0.9}])
    assert out["language"] == "en"
    assert out["sentence"]["prob"] == 0.75
    assert out["sentence"]["score"] == 75.0
    assert out["sentence"]["scores"] == {"accuracy": 0.76, "fluency": 0.85}
    word = out["words"][0]
    assert word["score"] == 10.0
    assert word["phones"][1] == {"ipa": "l", "prob": 0.27, "start": 1.1, "end": 1.2, "heard": ""}
    assert out["coaching"][0]["word"] == "float"
    assert out["timing_ms"]["model"] == 12.35
    assert out["warnings"] == ["clipped"]


def test_normalized_output_is_json_serializable():
    json.dumps(normalize_result(sample_result()))


def test_none_values_stay_none():
    r = sample_result()
    r.fluency = None
    r.nativeness = None
    out = normalize_result(r)
    assert out["sentence"]["fluency"] is None
    assert out["sentence"]["nativeness"] is None
