#!/usr/bin/env pwsh
#Requires -Version 5.1
<#
.SYNOPSIS
  Start the FastAPI AI Engine for local development on 127.0.0.1:8081.

.DESCRIPTION
  NeMo-Speech owns 127.0.0.1:8080, so the host-native AI Engine uses 8081.
  The port is configurable with LEARNEN_API_PORT or -Port. The root .env is
  read only to import AI_ENGINE_API_KEY (never printed) so the same shared
  secret the NestJS backend uses is enforced locally too.
#>
[CmdletBinding()]
param(
    [string]$HostAddress = '127.0.0.1',
    [int]$Port = 0
)

$ErrorActionPreference = 'Stop'
$EngineDir = Split-Path -Parent $PSScriptRoot

if ($Port -le 0) {
    if ($env:LEARNEN_API_PORT) { $Port = [int]$env:LEARNEN_API_PORT } else { $Port = 8081 }
}

$rootEnv = Join-Path (Split-Path -Parent $EngineDir) '.env'
if ((Test-Path $rootEnv) -and -not $env:AI_ENGINE_API_KEY) {
    foreach ($line in Get-Content -LiteralPath $rootEnv) {
        if ($line -match '^\s*AI_ENGINE_API_KEY\s*=\s*(.*)$') {
            $value = $matches[1].Trim().Trim('"').Trim("'")
            if ($value) {
                $env:AI_ENGINE_API_KEY = $value
                Write-Host 'Loaded AI_ENGINE_API_KEY from root .env (value not shown).'
            }
            break
        }
    }
}

if (-not $env:AI_ENGINE_API_KEY) {
    Write-Warning 'AI_ENGINE_API_KEY is not set; internal API authentication is disabled.'
}

$python = Join-Path $EngineDir '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { throw "AI Engine virtualenv not found: $python" }

Push-Location $EngineDir
try {
    Write-Host "Starting AI Engine on http://${HostAddress}:$Port ..."
    & $python -m uvicorn app.main:app --host $HostAddress --port $Port --workers 1
}
finally {
    Pop-Location
}
