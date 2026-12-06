from __future__ import annotations

import logging
import re
from dataclasses import dataclass

import numpy as np

from app.core.audio import resample

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Numeric token spelling
#
# The wav2vec2 vocabulary has no digits, so tokens like "14." or "2026"
# normally receive zero-duration boundary timings and can never highlight.
# Kokoro, however, *speaks* those tokens as English number words
# ("fourteen", "twenty twenty-six"), so spelling the token into letters
# gives the CTC aligner real acoustic evidence for a genuine interval —
# no timestamps are invented.
# ---------------------------------------------------------------------------

_ONES = [
    "ZERO", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT",
    "NINE", "TEN", "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN",
    "SIXTEEN", "SEVENTEEN", "EIGHTEEN", "NINETEEN",
]
_TENS = ["", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY", "EIGHTY", "NINETY"]
_ORDINAL_IRREGULAR = {
    "ONE": "FIRST",
    "TWO": "SECOND",
    "THREE": "THIRD",
    "FIVE": "FIFTH",
    "EIGHT": "EIGHTH",
    "NINE": "NINTH",
    "TWELVE": "TWELFTH",
}
_NUMERIC_TOKEN_RE = re.compile(
    r"^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(st|nd|rd|th)?[.,;:!?…\"'”’)\]}>]*$"
)


def _cardinal(n: int) -> str:
    if n < 20:
        return _ONES[n]
    if n < 100:
        tens = _TENS[n // 10]
        return f"{tens} {_ONES[n % 10]}" if n % 10 else tens
    if n < 1000:
        rest = f" {_cardinal(n % 100)}" if n % 100 else ""
        return f"{_ONES[n // 100]} HUNDRED{rest}"
    rest = f" {_cardinal(n % 1000)}" if n % 1000 else ""
    return f"{_cardinal(n // 1000)} THOUSAND{rest}"


def _spoken_cardinal(n: int) -> str:
    """Cardinal as a TTS voice would read it, incl. year style for
    standalone 4-digit numbers ("2026" -> "TWENTY TWENTY SIX", "1900" ->
    "NINETEEN HUNDRED", "2005" -> "TWO THOUSAND FIVE").

    Mirrors num2words(to='year') — what misaki's get_number speaks for
    4-digit tokens — with "and" dropped the way misaki drops it during
    phonemization. Aligning a plain cardinal instead would mismatch the
    acoustics. Non-4-digit magnitudes use the plain cardinal.
    """
    if 1000 <= n <= 9999:
        if n == 1000:
            return "ONE THOUSAND"
        if n == 2000:
            return "TWO THOUSAND"
        hi, lo = divmod(n, 100)
        if lo == 0:
            return f"{_cardinal(hi)} HUNDRED"
        if hi == 10:
            if lo < 10:
                return f"ONE THOUSAND {_ONES[lo]}"
            return f"TEN {_cardinal(lo)}"
        if hi == 20:
            if lo < 10:
                return f"TWO THOUSAND {_ONES[lo]}"
            return f"TWENTY {_cardinal(lo)}"
        if lo < 10:
            return f"{_cardinal(hi)} OH {_ONES[lo]}"
        return f"{_cardinal(hi)} {_cardinal(lo)}"
    return _cardinal(n)


def _ordinal(n: int) -> str:
    parts = _spoken_cardinal(n).split()
    last = parts[-1]
    if last in _ORDINAL_IRREGULAR:
        parts[-1] = _ORDINAL_IRREGULAR[last]
    elif last.endswith("Y"):
        parts[-1] = last[:-1] + "IETH"
    else:
        parts[-1] = last + "TH"
    return " ".join(parts)


def numeric_token_letters(word: str) -> str | None:
    """Spelled-out form for purely numeric tokens, else None.

    Handles cardinals ("14." -> "FOURTEEN"), decimals ("3.5" ->
    "THREE POINT FIVE"), thousands separators ("1,202" -> "ONE THOUSAND
    TWO HUNDRED TWO") and simple ordinals ("1st" -> "FIRST",
    "23rd" -> "TWENTY THIRD"). Returns None for non-numeric tokens and
    out-of-range magnitudes (>= 1,000,000).
    """
    token = word.strip().strip("\"'“”‘’([{<")
    match = _NUMERIC_TOKEN_RE.match(token)
    if not match:
        return None
    int_part, frac_part, suffix = match.groups()
    if frac_part and suffix:
        return None
    try:
        value = int(int_part.replace(",", ""))
    except ValueError:
        return None
    if value > 999_999:
        return None
    # Comma-grouped tokens are quantities, not years ("1,202" reads as
    # "one thousand two hundred two"), so they skip the year convention.
    cardinal = _cardinal(value) if "," in int_part else _spoken_cardinal(value)
    if frac_part:
        digits = " ".join(_ONES[int(d)] for d in frac_part)
        return f"{cardinal} POINT {digits}"
    if suffix:
        return _ordinal(value)
    return cardinal

_NEG = -1e30

# Guard against pathological DP allocations (T x states) while still allowing
# the API's maximum text length on realistically long audio.
_MAX_DP_CELLS = 60_000_000


class AlignmentError(ValueError):
    """تعذر محاذاة النص مع الصوت."""


@dataclass(frozen=True)
class WordTiming:
    word: str
    start: float
    end: float


def ctc_viterbi(log_probs: np.ndarray, tokens: list[int], blank: int) -> np.ndarray:
    """CTC forced alignment (Viterbi). يعيد الحالة لكل frame.

    الحالات: الزوجية = blank، الفردية 2k+1 = الرمز رقم k.
    """
    T = log_probs.shape[0]
    L = len(tokens)
    S = 2 * L + 1

    labels = np.full(S, blank, dtype=np.int64)
    labels[1::2] = tokens

    allow_skip = np.zeros(S, dtype=bool)
    for s in range(3, S, 2):
        allow_skip[s] = labels[s] != labels[s - 2]

    dp = np.full((T, S), _NEG, dtype=np.float32)
    bp = np.zeros((T, S), dtype=np.int8)
    dp[0, 0] = log_probs[0, blank]
    dp[0, 1] = log_probs[0, labels[1]]

    idx = np.arange(S)
    for t in range(1, T):
        prev = dp[t - 1]
        c0 = prev
        c1 = np.concatenate(([_NEG], prev[:-1]))
        c2 = np.concatenate(([_NEG, _NEG], prev[:-2]))
        c2 = np.where(allow_skip, c2, _NEG)
        stack = np.stack([c0, c1, c2])
        best = stack.argmax(axis=0)
        dp[t] = stack[best, idx] + log_probs[t, labels]
        bp[t] = best

    s = S - 1 if dp[T - 1, S - 1] >= dp[T - 1, S - 2] else S - 2
    if dp[T - 1, s] <= _NEG / 2:
        raise AlignmentError("Audio is too short for the given text.")

    path = np.zeros(T, dtype=np.int64)
    for t in range(T - 1, -1, -1):
        path[t] = s
        s -= int(bp[t, s])
    return path


class AlignmentPipeline:
    """Resample → emissions → CTC alignment → توقيت الكلمات."""

    def __init__(self, engine) -> None:
        self._engine = engine

    def _normalize(self, word: str) -> list[int]:
        vocab = self._engine.char_to_id
        ids = []
        for ch in word.upper():
            if len(ch) == 1 and ch != "|" and ch in vocab:
                ids.append(vocab[ch])
        return ids

    def _validate_word(self, word: str) -> None:
        """Reject alphabetic characters the English model cannot represent.

        Punctuation, digits and symbols are intentionally tolerated: they stay
        in the returned words but do not contribute alignment tokens.
        """
        vocab = self._engine.char_to_id
        unsupported = {
            ch
            for ch in word.upper()
            if len(ch) == 1 and ch.isalpha() and ch not in vocab
        }
        if unsupported:
            chars = "".join(sorted(unsupported))
            raise AlignmentError(
                f"Word '{word}' contains characters not supported by the English "
                f"alignment model: {chars}"
            )

    def run(self, audio: np.ndarray, sample_rate: int, text: str) -> list[WordTiming]:
        words = text.split()
        if not words:
            raise AlignmentError("text must not be empty.")

        # 1) النص → رموز (مع فاصل الكلمات "|")
        tokens: list[int] = []
        token_word: list[int] = []  # رقم الكلمة لكل رمز، -1 للفاصل
        delim = self._engine.delimiter_id
        for wi, w in enumerate(words):
            self._validate_word(w)
            ids = self._normalize(w)
            if not ids:
                # Digits/punctuation have no wav2vec2 symbols, but the TTS
                # speaks number words aloud — align those letters instead
                # of collapsing the token to a zero-duration boundary.
                spoken = numeric_token_letters(w)
                if spoken:
                    ids = self._normalize(spoken)
            if not ids:
                logger.debug(
                    "Word %r has no alignable characters; using boundary timing.", w
                )
                continue
            if tokens and delim is not None:
                tokens.append(delim)
                token_word.append(-1)
            tokens.extend(ids)
            token_word.extend([wi] * len(ids))
        if not tokens:
            raise AlignmentError(
                "Text has no alignable characters (spell out numbers and symbols)."
            )

        # 2) Resample ثم emissions
        audio_16k = resample(audio, sample_rate, self._engine.sample_rate)
        if audio_16k.size == 0:
            raise AlignmentError("Audio is empty.")
        log_probs = self._engine.emissions(audio_16k)
        T = log_probs.shape[0]
        S = 2 * len(tokens) + 1
        if T * S > _MAX_DP_CELLS:
            raise AlignmentError("Audio and text are too long to align safely.")

        # 3) CTC Viterbi
        path = ctc_viterbi(log_probs, tokens, self._engine.blank_id)
        duration = audio_16k.size / self._engine.sample_rate
        frame_dur = duration / T

        # 4) frames → توقيت الكلمات
        first: dict[int, int] = {}
        last: dict[int, int] = {}
        for k, wi in enumerate(token_word):
            if wi < 0:
                continue
            frames = np.nonzero(path == 2 * k + 1)[0]
            if frames.size == 0:
                continue
            first[wi] = min(first.get(wi, frames[0]), int(frames[0]))
            last[wi] = max(last.get(wi, frames[-1]), int(frames[-1]))

        result: list[WordTiming] = []
        prev_end = 0.0
        rounded_duration = round(duration, 3)
        for wi, w in enumerate(words):
            if wi in first:
                start = min(max(round(first[wi] * frame_dur, 3), 0.0), rounded_duration)
                end = min(
                    max(round((last[wi] + 1) * frame_dur, 3), start),
                    rounded_duration,
                )
            else:  # كلمة بلا حروف قابلة للمحاذاة (رقم/رمز)
                start = end = prev_end
            result.append(WordTiming(word=w, start=start, end=end))
            prev_end = end
        return result