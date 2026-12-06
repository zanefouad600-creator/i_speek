# Optional GPU setup (AI engine)

> **Status: untested on real GPU hardware in this repository.** The CPU path is
> the default and the only path validated here. Treat the GPU overlay as a
> documented starting point and verify each step on the target machine.

## Prerequisites

- NVIDIA GPU with a recent driver
- NVIDIA Container Toolkit (Linux) or Docker Desktop with GPU support (Windows/WSL2)
- A torch build whose CUDA channel matches the driver

Verify the host can expose the GPU to containers:

```bash
docker run --rm --gpus all nvidia/cuda:12.4.0-base-ubuntu22.04 nvidia-smi
```

If that fails, fix the driver/toolkit before touching LearnEN.

## Build and run

The image installs torch from the CPU wheel index by default
(`TORCH_BACKEND=cpu`). For GPU, select a CUDA channel supported by `uv` for the
pinned torch version:

```powershell
# A value in .env wins over the overlay defaults, so set both explicitly.
$env:TORCH_BACKEND = "cu128"          # choose a channel that exists for your torch
$env:AI_ENGINE_DEVICE = "cuda"
$env:AI_ENGINE_ALIGNMENT_DEVICE = "cuda"
./dev.ps1 up -Ai -Build -Gpu          # -Gpu adds compose.gpu.yaml
```

```bash
export TORCH_BACKEND=cu128
export AI_ENGINE_DEVICE=cuda AI_ENGINE_ALIGNMENT_DEVICE=cuda
./dev.sh up --ai --build --gpu
```

The `-Gpu` / `--gpu` flag only adds the overlay. `TORCH_BACKEND` is required
there when it is not already in `.env` (`compose.gpu.yaml` fails closed), and
the host must expose the GPU to Docker. If `.env` still sets
`AI_ENGINE_DEVICE=cpu`, the engine runs on CPU even with the overlay, so either
override it in the shell (as above) or remove those lines from `.env`.

The overlay sets:

- `LEARNEN_DEVICE=cuda` and `LEARNEN_ALIGNMENT_DEVICE=cuda`
- an NVIDIA device reservation (`deploy.resources.reservations.devices`)

## Device selection behaviour

`LEARNEN_DEVICE` / `LEARNEN_ALIGNMENT_DEVICE` accept `auto`, `cpu`, `cuda`,
`mps`.

- `auto` picks CUDA, then MPS, then CPU.
- An explicit `cuda` **fails fast** with an actionable message if CUDA is not
  available, instead of silently falling back to CPU.
- Unsupported values fail at startup.

This is implemented in `learnen-ai-engine/app/core/device.py` and used by both
the Kokoro and Wav2Vec2 engines.

## Verifying

```bash
docker compose -f compose.yaml -f compose.dev.yaml -f compose.gpu.yaml \
  --profile dev --profile ai exec ai-engine python -c \
  "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'cpu')"
```

Then call a synthesis endpoint through the backend (with the shared key) and
confirm the engine logs report `cuda`.

## Notes and risks

- GPU wheels are much larger; the first build downloads several GB.
- The models volume is shared between CPU and GPU runs; no re-seed is needed.
- If the CUDA channel and driver mismatch, torch raises at import/initial
  inference. Use `LEARNEN_DEVICE=cpu` to confirm the rest of the stack first.
- Never publish the AI-engine port. It is an internal service; it authenticates
  backend calls with `X-API-Key` when `AI_ENGINE_API_KEY` is set.
- Oracle Cloud GPU shapes are x86_64 hosts, not Ampere ARM64: a GPU future
  means a different (x86) host/shape. The `linux/arm64` images from
  `.github/workflows/docker.yml` are CPU builds for the ARM VPS.
