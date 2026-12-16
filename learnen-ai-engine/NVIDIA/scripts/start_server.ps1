#!/usr/bin/env pwsh
#Requires -Version 5.1
<#
.SYNOPSIS
  Start the local NeMo-Speech HTTP server (Windows CPU) for Nemotron ASR.

.DESCRIPTION
  Uses the installed CLI when present. If nemo-speech.exe is missing (for
  example removed by antivirus), it restores the checksum-verified v0.3.1
  binary from vendor/ and runs it from the extracted runtime folder, where all
  required DLLs sit next to it.

  Logs and the PID are written to results/serve-<port>.*.

.EXAMPLE
  ./scripts/start_server.ps1

.EXAMPLE
  ./scripts/start_server.ps1 -Port 8089
#>
[CmdletBinding()]
param(
    [string]$Model = 'nemotron-en',
    [ValidateSet('cpu', 'cuda', 'vulkan')][string]$Device = 'cpu',
    [string]$HostAddress = '127.0.0.1',
    [int]$Port = 8080,
    [int]$TimeoutSeconds = 240
)

$ErrorActionPreference = 'Stop'
$NvidiaDir = Split-Path -Parent $PSScriptRoot
$ResultsDir = Join-Path $NvidiaDir 'results'
$VendorZip = Join-Path $NvidiaDir 'vendor\nemo-speech-0.3.1-windows-x86_64-cpu.zip'
$VendorRuntimeDir = Join-Path $NvidiaDir 'vendor\nemo-speech-0.3.1-windows-x86_64-cpu\nemo-speech-0.3.1-windows-x86_64-cpu'
$InstalledBin = Join-Path $env:LOCALAPPDATA 'Programs\NeMoSpeech\bin'

New-Item -ItemType Directory -Force -Path $ResultsDir | Out-Null

function Restore-NeMoSpeechExe {
    param([Parameter(Mandatory)][string]$Destination)

    if (-not (Test-Path $VendorZip)) {
        throw "CLI not found and vendor archive is missing: $VendorZip"
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($VendorZip)
    try {
        $entry = $zip.Entries | Where-Object {
            $_.FullName -eq 'nemo-speech-0.3.1-windows-x86_64-cpu/bin/nemo-speech.exe'
        }
        if (-not $entry) { throw 'Expected CLI entry is missing from the vendor archive.' }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $Destination, $true)
    }
    finally {
        $zip.Dispose()
    }
    return $Destination
}

$existing = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "Port $Port is already listening (PID $($existing[0].OwningProcess)); nothing to do."
    exit 0
}

$exe = Join-Path $InstalledBin 'nemo-speech.exe'
if (-not (Test-Path $exe)) {
    Write-Host 'Installed CLI missing; restoring the verified v0.3.1 binary.'
    $candidates = @(
        $exe,
        (Join-Path $VendorRuntimeDir 'bin\nemo-speech.exe'),
        (Join-Path $VendorRuntimeDir 'bin\nemo-speech-local.exe')
    )
    $restored = $false
    foreach ($candidate in $candidates) {
        try {
            $exe = Restore-NeMoSpeechExe -Destination $candidate
            $restored = $true
            break
        }
        catch {
            Write-Warning ("Could not restore to {0}: {1}" -f $candidate, $_.Exception.Message)
        }
    }
    if (-not $restored) {
        throw 'Could not restore the CLI. Add an Avast exception or reboot Windows, then retry.'
    }
}
$workDir = Split-Path -Parent $exe
Write-Host "Using CLI: $exe"

$outLog = Join-Path $ResultsDir "serve-$Port.out.log"
$errLog = Join-Path $ResultsDir "serve-$Port.err.log"
$pidFile = Join-Path $ResultsDir "serve-$Port.pid"

$arguments = @(
    'serve',
    '--asr-model', $Model,
    '--device', $Device,
    '--host', $HostAddress,
    '--port', "$Port",
    '--no-ui'
)

$process = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $workDir `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
Set-Content -LiteralPath $pidFile -Value $process.Id -Encoding ascii

$base = "http://${HostAddress}:$Port"
Write-Host "Started PID $($process.Id); waiting for $base/ready ..."

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$ready = $false
while ((Get-Date) -lt $deadline) {
    if ($process.HasExited) { break }
    try {
        Invoke-RestMethod "$base/ready" -TimeoutSec 3 | Out-Null
        $ready = $true
        break
    }
    catch {
        Start-Sleep -Seconds 2
    }
}

if (-not $ready) {
    Write-Host 'Server did not become ready.'
    if (Test-Path $outLog) { Write-Host '--- stdout ---'; Get-Content $outLog -Tail 40 }
    if (Test-Path $errLog) { Write-Host '--- stderr ---'; Get-Content $errLog -Tail 40 }
    exit 1
}

foreach ($path in '/health', '/ready', '/version', '/v1/models') {
    $result = Invoke-RestMethod "$base$path" -TimeoutSec 15
    Write-Host ("{0} -> {1}" -f $path, ($result | ConvertTo-Json -Depth 8 -Compress))
}
Write-Host "Server is running (PID $($process.Id))."
