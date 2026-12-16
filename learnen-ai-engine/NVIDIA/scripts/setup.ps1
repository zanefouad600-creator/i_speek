#!/usr/bin/env pwsh
#Requires -Version 5.1
<#
.SYNOPSIS
  Create the isolated NVIDIA/Nemotron Python environment.

.DESCRIPTION
  Uses uv with Python 3.12 (the version declared by learnen-ai-engine/.python-version)
  and installs NVIDIA/requirements.txt into NVIDIA/.venv. It never touches the
  AI Engine's own .venv, pyproject.toml, or uv.lock.

.EXAMPLE
  ./scripts/setup.ps1
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$NvidiaDir = Split-Path -Parent $PSScriptRoot
Push-Location $NvidiaDir
try {
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        throw "uv is not on PATH. Install uv first: https://docs.astral.sh/uv/"
    }

    if (-not (Test-Path '.venv')) {
        uv venv --python 3.12 .venv
    }

    uv pip install --python (Join-Path $NvidiaDir '.venv\Scripts\python.exe') -r requirements.txt

    if (-not (Test-Path '.env')) {
        Copy-Item '.env.example' '.env'
        Write-Host 'Created .env from .env.example.'
    }

    & (Join-Path $NvidiaDir '.venv\Scripts\python.exe') scripts\verify_env.py --checksum
    if ($LASTEXITCODE -ne 0) {
        throw 'Environment verification failed.'
    }
}
finally {
    Pop-Location
}
