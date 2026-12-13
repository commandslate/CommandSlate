# Fetches the pinned whisper.cpp release and stages the speech-to-text
# runtime into assets/whisper/<target>/, where the desktop build picks it up.
# The folder is gitignored, absence is graceful at runtime, and only
# packaging insists on it.
#
#   pwsh tool/fetch_whisper.ps1                       # windows-x64
#   pwsh tool/fetch_whisper.ps1 -Force                # re-stage even if present
#
# The archive is verified against the SHA-256 recorded below before anything
# is extracted; a mismatch DELETES the download and fails hard - a wrong hash
# is a supply-chain alarm, not a warning. Bumping the version means editing
# $WhisperVersion and $Sha256 together (the release page publishes the hash);
# that edit is the review point.
#
# ONLY 14 OF THE ARCHIVE'S 37 ENTRIES ARE STAGED. The release also ships
# benchmarks, the test suite, wchess, SDL2, the parakeet model runtime and a
# talk-llama demo - none of which CommandSlate calls, all of which would be
# shipped to every user and audited as third-party code we do not use. The
# staged set is the CLI, the warm server, whisper.dll and the ggml family the
# two link against (ggml.dll picks the ggml-cpu-* variant matching the host
# CPU at runtime, so all ten must be present).
#
# THE MODEL IS NOT FETCHED HERE. ggml-base.en.bin is ~142 MB and is downloaded
# on demand at runtime through VoiceDownloader into the app's data directory,
# the same way the Kokoro voice model is - it never enters the installer.
#
# whisper.cpp is MIT - see THIRD_PARTY_LICENCES.md.

param(
    [string[]]$Targets = @('windows-x64'),
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

$WhisperVersion = 'v1.9.1'

# target -> release asset, and the SHA-256 of that asset as published on
# https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.1
$Artifacts = @{
    'windows-x64' = @{
        Asset  = 'whisper-bin-x64.zip'
        Sha256 = '7d8be46ecd31828e1eb7a2ecdd0d6b314feafd82163038ab6092594b0a063539'
    }
}

# Files lifted out of the archive's Release/ folder. Everything else stays behind.
$Staged = @(
    'whisper-cli.exe',
    'whisper-server.exe',
    'whisper.dll',
    'ggml.dll',
    'ggml-base.dll',
    'ggml-cpu-alderlake.dll',
    'ggml-cpu-cannonlake.dll',
    'ggml-cpu-cascadelake.dll',
    'ggml-cpu-haswell.dll',
    'ggml-cpu-icelake.dll',
    'ggml-cpu-sandybridge.dll',
    'ggml-cpu-skylakex.dll',
    'ggml-cpu-sse42.dll',
    'ggml-cpu-x64.dll'
)

$repoRoot = Split-Path -Parent $PSScriptRoot

foreach ($target in $Targets) {
    $spec = $Artifacts[$target]
    if (-not $spec) { throw "fetch_whisper: unknown target '$target'" }

    $destDir = Join-Path $repoRoot (Join-Path 'assets/whisper' $target)
    $marker = Join-Path $destDir 'whisper-cli.exe'
    if ((Test-Path $marker) -and -not $Force) {
        Write-Host "whisper $WhisperVersion already staged for $target - skipping (use -Force to re-stage)"
        continue
    }

    $tmpZip = Join-Path $env:TEMP "whisper_${WhisperVersion}_$target.zip"
    $url = "https://github.com/ggml-org/whisper.cpp/releases/download/$WhisperVersion/$($spec.Asset)"

    Write-Host "downloading $url"
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -Uri $url -OutFile $tmpZip -UseBasicParsing

    $actual = (Get-FileHash -Path $tmpZip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $spec.Sha256.ToLowerInvariant()) {
        Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
        throw "fetch_whisper: SHA-256 mismatch for $($spec.Asset). expected $($spec.Sha256), got $actual. Download deleted."
    }
    Write-Host "  sha256 verified"

    $tmpDir = Join-Path $env:TEMP "whisper_extract_${WhisperVersion}_$target"
    if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force }
    Expand-Archive -Path $tmpZip -DestinationPath $tmpDir -Force

    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    $missing = @()
    foreach ($name in $Staged) {
        $src = Get-ChildItem -Path $tmpDir -Recurse -Filter $name -File | Select-Object -First 1
        if (-not $src) { $missing += $name; continue }
        Copy-Item -Path $src.FullName -Destination (Join-Path $destDir $name) -Force
    }
    if ($missing.Count -gt 0) {
        throw "fetch_whisper: the $WhisperVersion archive is missing $($missing -join ', ') - the release asset layout changed, so the staged set needs revisiting."
    }

    Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue
    Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue

    $bytes = (Get-ChildItem $destDir -File | Measure-Object -Property Length -Sum).Sum
    Write-Host ("staged {0} files ({1:N1} MB) into assets/whisper/{2}" -f $Staged.Count, ($bytes / 1MB), $target)
}
