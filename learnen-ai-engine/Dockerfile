# syntax=docker/dockerfile:1

# LearnEN AI Engine — CPU-first image.
#
# Torch is installed from the PyTorch CPU wheel index by default
# (TORCH_BACKEND=cpu), so the image does not pull multi-gigabyte CUDA
# libraries or require NVIDIA drivers. GPU deployments can build with a CUDA
# channel supported by uv/your torch version (e.g. TORCH_BACKEND=cu128; see
# docs/GPU_SETUP.md). The CPU path is the supported default.
#
# Models are NOT baked into the image: they live in the /app/models volume
# (see docs/DEVELOPMENT.md#ai-engine-models) so rebuilds stay fast and the
# ~1.5 GB of weights survive container recreation.

# Base image pinned by multi-arch index digest (linux/amd64 + linux/arm64);
# Dependabot's docker ecosystem proposes refreshes.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    VIRTUAL_ENV=/app/.venv \
    PATH=/app/.venv/bin:$PATH

WORKDIR /app

# libgomp1: OpenMP runtime used by torch/ctranslate2
# libsndfile1: audio decoding behind soundfile
# espeak-ng: grapheme-to-phoneme fallback used by Kokoro/misaki
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        espeak-ng \
        libgomp1 \
        libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

# Pin uv itself so the resolver/installer is reproducible across rebuilds.
RUN pip install "uv==0.13.12"

# ---- Dependencies (cached independently of application code) ----
FROM base AS deps

ARG TORCH_BACKEND=cpu
ENV TORCH_BACKEND=${TORCH_BACKEND}

COPY pyproject.toml uv.lock ./

RUN uv export --frozen --no-dev --no-emit-project --no-hashes -o /tmp/requirements.txt \
    # The lock records PyTorch's default CUDA 13 dependencies because they are
    # resolved for linux. Drop them from the explicit list and let
    # `--torch-backend` install the wheel (and its real dependencies) for the
    # requested backend. This keeps the CPU image free of multi-GB CUDA libs.
    && grep -Ev '^(nvidia-|cuda-|triton==)' /tmp/requirements.txt > /tmp/requirements.clean.txt \
    && mv /tmp/requirements.clean.txt /tmp/requirements.txt \
    && uv venv /app/.venv \
    && uv pip install --python /app/.venv/bin/python --torch-backend="${TORCH_BACKEND}" -r /tmp/requirements.txt \
    && rm -f /tmp/requirements.txt

# ---- Runtime ----
FROM deps AS runtime

COPY app ./app

# Fail the build if the app.models package is missing from the image
# (regression guard for .dockerignore exclusions — see .dockerignore).
RUN python -c "import app.models; print('app.models import OK')"

RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin appuser \
    && mkdir -p /app/models /app/artifacts \
    && chown -R appuser:appuser /app

USER appuser
EXPOSE 8080

# Single worker on purpose: the models hold process-local state and guard
# inference with locks. Scale vertically or via GPU; do not add --workers.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--workers", "1", "--proxy-headers"]
