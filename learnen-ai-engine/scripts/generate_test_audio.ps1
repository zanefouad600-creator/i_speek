#!/usr/bin/env pwsh
#Requires -Version 5.1
<#
.SYNOPSIS
  Generate the synthetic English test clip used by the first end-to-end test.

.DESCRIPTION
  Uses the built-in Windows SAPI voice (no network, no external service) and
  normalizes the result to 16 kHz mono PCM16 WAV with ffmpeg when available.
  The default target is tests/data/e2e_reference.wav.
#>
[CmdletBinding()]
param(
    [string]$OutFile = '',
    [string]$Text = 'The student is learning English because clear communication opens new opportunities.',
    [string]$VoiceName = ''
)

$ErrorActionPreference = 'Stop'
$EngineDir = Split-Path -Parent $PSScriptRoot
if (-not $OutFile) {
    $OutFile = Join-Path $EngineDir 'tests\data\e2e_reference.wav'
}

$outDir = Split-Path -Parent $OutFile
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled }
    if ($VoiceName) {
        $voice = $voices | Where-Object { $_.VoiceInfo.Name -eq $VoiceName } | Select-Object -First 1
    } else {
        $voice = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1
    }
    if (-not $voice) { throw 'No matching SAPI voice is installed.' }
    $synth.SelectVoice($voice.VoiceInfo.Name)
    Write-Host ("Voice: {0} ({1})" -f $voice.VoiceInfo.Name, $voice.VoiceInfo.Culture)

    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
        16000,
        [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
        [System.Speech.AudioFormat.AudioChannel]::Mono
    )
    $temp = [System.IO.Path]::ChangeExtension([System.IO.Path]::GetTempFileName(), '.wav')
    $synth.Rate = -1
    $synth.SetOutputToWaveFile($temp, $format)
    $synth.Speak($Text)
    $synth.SetOutputToNull()
}
finally {
    $synth.Dispose()
}

$ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ($ffmpeg) {
    & ffmpeg -hide_banner -loglevel error -y -i $temp -ar 16000 -ac 1 -c:a pcm_s16le $OutFile
    if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed with exit code $LASTEXITCODE." }
    Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue
} else {
    Move-Item -LiteralPath $temp -Destination $OutFile -Force
    Write-Warning 'ffmpeg not found; kept the raw SAPI WAV (expected 16 kHz mono PCM16).'
}

$file = Get-Item -LiteralPath $OutFile
Write-Host ("Wrote {0} ({1} bytes)" -f $file.FullName, $file.Length)
Write-Host ("Text: {0}" -f $Text)
