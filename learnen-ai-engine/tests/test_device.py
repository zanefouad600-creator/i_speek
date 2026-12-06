import pytest

from app.core.device import resolve_device


class _FakeMps:
    def __init__(self, available: bool) -> None:
        self._available = available

    def is_available(self) -> bool:
        return self._available


class _FakeCuda:
    def __init__(self, available: bool) -> None:
        self._available = available

    def is_available(self) -> bool:
        return self._available


class _FakeTorch:
    def __init__(self, cuda: bool = False, mps: bool | None = None) -> None:
        self.cuda = _FakeCuda(cuda)
        if mps is None:
            self.backends = type("B", (), {})()
        else:
            self.backends = type("B", (), {"mps": _FakeMps(mps)})()


def test_auto_prefers_cuda():
    assert resolve_device("auto", _FakeTorch(cuda=True, mps=True)) == "cuda"


def test_auto_falls_back_to_mps_then_cpu():
    assert resolve_device("auto", _FakeTorch(cuda=False, mps=True)) == "mps"
    assert resolve_device("auto", _FakeTorch(cuda=False, mps=False)) == "cpu"


def test_auto_without_mps_backend_is_cpu():
    assert resolve_device("auto", _FakeTorch(cuda=False, mps=None)) == "cpu"


def test_empty_and_whitespace_mean_auto():
    assert resolve_device("", _FakeTorch(cuda=False)) == "cpu"
    assert resolve_device("  CPU ", _FakeTorch(cuda=False)) == "cpu"


def test_explicit_cpu_never_uses_gpu():
    assert resolve_device("cpu", _FakeTorch(cuda=True, mps=True)) == "cpu"


def test_explicit_cuda_fails_fast_when_unavailable():
    with pytest.raises(RuntimeError, match="CUDA"):
        resolve_device("cuda", _FakeTorch(cuda=False))


def test_explicit_mps_fails_fast_when_unavailable():
    with pytest.raises(RuntimeError, match="mps|Metal"):
        resolve_device("mps", _FakeTorch(cuda=False, mps=False))
    with pytest.raises(RuntimeError, match="mps|Metal"):
        resolve_device("mps", _FakeTorch(cuda=False, mps=None))


def test_unsupported_device_is_rejected():
    with pytest.raises(RuntimeError, match="Unsupported device"):
        resolve_device("tpu", _FakeTorch())
