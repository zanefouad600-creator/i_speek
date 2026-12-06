#!/usr/bin/env pwsh
#Requires -Version 5.1
<#
.SYNOPSIS
  LearnEN development wrapper for the Docker Compose stack.

.DESCRIPTION
  Runs the infrastructure + backend (+ optional AI engine, Mailpit) in Docker
  and keeps Expo/Metro on the host (Metro must stay host-native).

  Safe by design: `down` never passes `-v`, so named volumes and data survive.
  `.env` files are never overwritten by this script.

.EXAMPLES
  ./dev.ps1 up                 # infra + backend + Mailpit (development)
  ./dev.ps1 up -Ai             # also start the CPU AI engine
  ./dev.ps1 up -Ai -Build      # rebuild images first
  ./dev.ps1 logs backend       # follow backend logs
  ./dev.ps1 migrate            # apply Prisma migrations
  ./dev.ps1 models             # copy ./learnen-ai-engine/models into the volume
  ./dev.ps1 mobile-url         # print the EXPO_PUBLIC_API_URL for a phone
  ./dev.ps1 down               # stop containers (data is preserved)
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet(
        'up', 'down', 'ps', 'logs', 'restart', 'migrate', 'seed',
        'models', 'models-status', 'mobile-url', 'config', 'doctor', 'shell', 'help'
    )]
    [string]$Command = 'help',

    # Rebuild images before starting (up only).
    [switch]$Build,

    # Enable the `ai` profile (CPU AI engine).
    [switch]$Ai,

    # Add compose.gpu.yaml (NVIDIA device reservation). Requires a CUDA
    # TORCH_BACKEND and a working NVIDIA container runtime; untested here.
    [switch]$Gpu,

    # Allow `models` to overwrite an already-seeded model volume.
    [switch]$Force,

    # Recreate anonymous volumes (node_modules/dist caches). Use after changing
    # dependencies or the build target; it does NOT touch named data volumes.
    [switch]$Renew,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest
)

# Native Docker commands write progress and container status to stderr. With
# `Stop`, Windows PowerShell 5.1 turns that into a terminating error, so keep
# this at Continue and check $LASTEXITCODE explicitly instead.
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$VolumeName = 'learnen-infra_ai_models'   # project name + volume key from compose.yaml

function Write-Step($message) { Write-Host "==> $message" -ForegroundColor Cyan }
function Write-Warn($message) { Write-Host "!!  $message" -ForegroundColor Yellow }

function Get-ComposeArgs {
    $files = @('-f', (Join-Path $Root 'compose.yaml'), '-f', (Join-Path $Root 'compose.dev.yaml'))
    if ($Gpu) { $files += @('-f', (Join-Path $Root 'compose.gpu.yaml')) }
    $profiles = @('--profile', 'dev')
    if ($Ai) { $profiles += @('--profile', 'ai') }
    return @('compose') + $files + $profiles
}

function Invoke-Compose {
    param([string[]]$ComposeArgs)
    Push-Location $Root
    try {
        $all = (Get-ComposeArgs) + $ComposeArgs
        & docker @all
        if ($LASTEXITCODE -ne 0) { throw "docker compose exited with code $LASTEXITCODE" }
    }
    finally { Pop-Location }
}

function Assert-Docker {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw 'Docker is not installed or not on PATH.'
    }
    & docker info *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Docker daemon is not running.' }
}

function Assert-EnvFile {
    $envPath = Join-Path $Root '.env'
    if (-not (Test-Path $envPath)) {
        throw "Missing .env. Copy .env.example to .env and fill in the change-me values."
    }
}

function Get-LanIp {
    $candidates = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -notlike '127.*' -and
            $_.IPAddress -notlike '169.254*' -and
            $_.IPAddress -notlike '172.1[7-9].*' -and
            $_.IPAddress -notlike '172.2[0-9].*' -and
            $_.IPAddress -notlike '172.3[0-1].*'
        } |
        Sort-Object -Property @{ Expression = { if ($_.InterfaceAlias -like '*Wi-Fi*') { 0 } else { 1 } } }
    if ($candidates) { return $candidates[0].IPAddress }
    return $null
}

switch ($Command) {

    'up' {
        Assert-Docker; Assert-EnvFile
        $upArgs = @('up', '-d')
        if ($Build) { $upArgs += '--build' }
        if ($Renew) { $upArgs += '--renew-anon-volumes' }
        Invoke-Compose $upArgs
        Write-Host ''
        Invoke-Compose @('ps')
        Write-Host ''
        Write-Step 'Backend API:  http://localhost:3000/api/v1'
        Write-Step 'Health:       http://localhost:3000/api/v1/health/ready'
        if (-not $Ai) { Write-Warn 'AI engine is NOT running. Content processing needs it: ./dev.ps1 up -Ai' }
        else { Write-Step 'AI engine:    http://localhost:8080/health (internal key required for API)' }
        Write-Step 'Mailpit UI:   http://localhost:8025'
        Write-Step 'MinIO API:    http://localhost:9000 (console: http://localhost:9001)'
        Write-Host ''
        Write-Step 'Expo/Metro stays on the host: cd MobileFrontend; pnpm start'
        Write-Step 'Phone API URL: ./dev.ps1 mobile-url'
    }

    'down' {
        Assert-Docker
        # NEVER add -v: named volumes hold the database, object storage and
        # model weights. Enable every profile so an AI/proxy container started
        # earlier is stopped too.
        Invoke-Compose @('--profile', 'ai', '--profile', 'proxy', 'down', '--remove-orphans')
    }

    'ps'   { Assert-Docker; Invoke-Compose @('ps') }
    'logs' {
        Assert-Docker
        $logsArgs = @('logs', '-f', '--tail=200') + $Rest
        Invoke-Compose $logsArgs
    }
    'restart' {
        Assert-Docker
        Invoke-Compose (@('restart') + $Rest)
    }
    'migrate' {
        Assert-Docker; Assert-EnvFile
        Invoke-Compose @('run', '--rm', 'migrate')
    }
    'seed' {
        Assert-Docker; Assert-EnvFile
        Invoke-Compose @('run', '--rm', '--no-deps', 'backend', 'node', 'prisma/seed.mjs')
    }
    'config' {
        Assert-Docker; Assert-EnvFile
        Invoke-Compose @('config', '--quiet')
        Write-Step 'Compose configuration is valid.'
    }
    'shell' {
        Assert-Docker
        Invoke-Compose @('exec', 'backend', 'sh')
    }

    'models' {
        Assert-Docker
        $source = Join-Path $Root 'learnen-ai-engine\models'
        if (-not (Test-Path $source)) { throw "Model directory not found: $source" }

        & docker volume create $VolumeName *> $null
        $existing = (& docker run --rm -v "${VolumeName}:/dest" alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc sh -c 'ls -A /dest 2>/dev/null | wc -l').Trim()
        if ($existing -ne '0' -and -not $Force) {
            Write-Warn "Volume '$VolumeName' already contains data ($existing entries)."
            Write-Warn 'Re-run with -Force to overwrite the model volume.'
            exit 0
        }

        Write-Step "Copying $source -> volume $VolumeName (about 1.5 GB)..."
        & docker run --rm `
            -v "${VolumeName}:/dest" `
            -v "${source}:/src:ro" `
            alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc sh -c 'cp -a /src/. /dest/ && chown -R 10001:10001 /dest && du -sh /dest && ls -1 /dest'
        if ($LASTEXITCODE -ne 0) { throw 'Model copy failed.' }
        Write-Step 'Models seeded. Start the engine with: ./dev.ps1 up -Ai'
    }

    'models-status' {
        Assert-Docker
        & docker volume inspect $VolumeName *> $null
        if ($LASTEXITCODE -ne 0) {
            Write-Warn "Volume '$VolumeName' does not exist yet. Run: ./dev.ps1 models"
            exit 0
        }
        & docker run --rm -v "${VolumeName}:/dest" alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc sh -c 'du -sh /dest; ls -1 /dest'
    }

    'mobile-url' {
        $ip = Get-LanIp
        if (-not $ip) { throw 'Could not detect a LAN IPv4 address.' }
        $url = "http://${ip}:3000/api/v1"
        Write-Host ''
        Write-Step 'Put this in MobileFrontend/.env (never commit it):'
        Write-Host "    EXPO_PUBLIC_API_URL=$url" -ForegroundColor Green
        Write-Host ''
        Write-Step 'Android emulator instead of a phone? Use http://10.0.2.2:3000/api/v1'
        Write-Step 'Then restart Expo with a cleared cache: cd MobileFrontend; pnpm start --clear'
        Write-Step 'Also ensure signed audio URLs work: S3_PUBLIC_ENDPOINT=http://' + $ip + ':9000'
    }

    'doctor' {
        Write-Step 'Docker'
        & docker version --format 'client={{.Client.Version}} server={{.Server.Version}}'
        & docker compose version
        Write-Host ''
        Write-Step 'Required files'
        foreach ($f in @('.env', 'compose.yaml', 'compose.dev.yaml')) {
            $p = Join-Path $Root $f
            if (Test-Path $p) { Write-Host "  ok   $f" -ForegroundColor Green }
            else { Write-Warn "missing $f" }
        }
        Write-Host ''
        Write-Step 'Host port usage (5433/6379/9000/9001/3000/8080/8025 should be free unless the stack is up)'
        foreach ($p in 5433, 6379, 9000, 9001, 3000, 8080, 8025) {
            $listener = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
            if ($listener) {
                $procId = $listener[0].OwningProcess
                $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
                Write-Host "  $p  in use by $($proc.ProcessName) ($procId)"
            }
            else { Write-Host "  $p  free" }
        }
        Write-Host ''
        Write-Step 'LAN address for mobile'
        $ip = Get-LanIp
        if ($ip) { Write-Host "  http://${ip}:3000/api/v1" } else { Write-Warn 'no LAN IPv4 detected' }
    }

    default {
        @'
Usage: ./dev.ps1 <command> [options]

Commands:
  up              infra + backend + Mailpit (-Ai for the AI engine, -Build to rebuild)
  down            stop containers (NEVER removes volumes)
  ps              container status
  logs [svc...]   follow logs
  restart [svc]   restart services
  migrate         apply Prisma migrations
  seed            run the Prisma seed
  models          copy learnen-ai-engine/models into the Docker volume
  models-status   show the model volume size/contents
  mobile-url      print EXPO_PUBLIC_API_URL for a physical phone
  config          validate the merged compose configuration
  doctor          environment checks
  shell           open a shell in the backend container

Options:
  -Ai      enable the `ai` profile (CPU AI engine)
  -Gpu     include compose.gpu.yaml (NVIDIA; needs TORCH_BACKEND + a CUDA image)
  -Build   rebuild images before `up`
  -Renew   recreate anonymous volumes (node_modules/dist); named data volumes are untouched
  -Force   allow `models` to overwrite an existing model volume
'@ | Write-Host
    }
}
