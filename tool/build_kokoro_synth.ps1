# Builds the kokoro-synth sidecar (rust/kokoro-synth) and copies the exe into
# assets/kokoro/, where the desktop build picks it up.
#
#   pwsh tool/build_kokoro_synth.ps1            # skip (loudly) without cargo
#   pwsh tool/build_kokoro_synth.ps1 -Required  # fail without cargo
#
# windows/CMakeLists.txt runs this (non-required) as part of every build,
# including the Debug build behind `flutter run -d windows`, so a plain run on
# a machine with cargo comes up with Kokoro voices and no manual step. Set
# COMMANDSLATE_SKIP_KOKORO_BUILD=1 to opt out of that; -Required ignores it.
#
# Needs a Rust toolchain (cargo on PATH). The exe statically links ONNX
# Runtime, so nothing else is copied. The first build downloads the ORT static
# libraries; later builds are incremental.
#
# TWO PROFILES. -Required builds [profile.release] (fat LTO), exactly as it
# always has - that is the binary that ships. Without it the script builds
# [profile.dev-release] (release minus fat LTO, see Cargo.toml), which turns a
# source-change relink from ~25s into ~2s on the dev loop. Each lands in its
# own target/<profile>/ dir, so switching between them never rebuilds the
# other, and KokoroSidecarResolver probes both.
#
# A NO-OP BUILD DOES NO WORK BEYOND cargo's OWN UP-TO-DATE CHECK. The licence
# guard's `cargo tree` only reruns in the dev hook when Cargo.toml or
# Cargo.lock changed since it last passed, and the staged exe is only
# re-copied when it differs, so a fresh timestamp on a 55 MB asset does not
# make the build copy it again. -Required always runs the guard.
#
# SCCACHE. When sccache is on PATH and RUSTC_WRAPPER is not already set, the
# build goes through it, so a fresh worktree's first build reuses the deps
# every other checkout already compiled. It is never required: without it
# cargo runs as usual. COMMANDSLATE_NO_SCCACHE=1 opts out.
# A CARGO_TARGET_DIR shared between worktrees is not used: cargo holds one
# lock per target dir, so two worktrees
# building at once queue behind each other, and two checkouts on different
# Cargo.lock revisions keep evicting each other's artefacts. sccache shares
# the compiled crates without sharing the directory.
#
# -Required is what the packaging path passes (tool/build_installer.ps1 and
# the CI build jobs, all of which provision rustup already): there, a missing
# toolchain must stop the build rather than ship a release with no Kokoro.
# Without it a developer's build still succeeds and simply has no Kokoro
# voices - the warning below is the only notice they get, so it names the
# command that fixes it.
#
# ARCHITECTURE: cargo builds for THIS host only, and nothing downstream thins
# or fattens the result per-arch. A bundle built on one arch carries a sidecar
# that will not start on another; the runtime says so explicitly rather than
# failing obscurely (see KokoroSynthEngine's spawn-failure log). Cross-arch
# packaging is outstanding work, not something this script solves.

param([switch]$Required)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$crateDir = Join-Path $repoRoot 'rust\kokoro-synth'
$assetDir = Join-Path $repoRoot 'assets\kokoro'
$cargoProfile = if ($Required) { 'release' } else { 'dev-release' }

# Every non-fatal exit goes through here so the reason, the consequence and
# the way out are always stated together - a dev who skims past one line of
# build output is the situation this whole change exists to fix.
function Write-SkipNotice([string]$Reason) {
    Write-Warning ("kokoro-synth sidecar NOT built: $Reason")
    Write-Warning ('  -> This build has NO Kokoro voices; read-aloud falls back to the OS voice where the platform has one.')
    Write-Warning ('  -> Fix: install rustup, then run  pwsh tool/build_kokoro_synth.ps1')
    Write-Warning ('  -> Silence this permanently with  COMMANDSLATE_SKIP_KOKORO_BUILD=1')
}

# Hashes with .NET directly rather than Get-FileHash, which lives in an
# autoloaded module that a foreign PSModulePath (a pwsh 7 parent's, handed
# down through MSBuild) can hide from Windows PowerShell 5.1.
function Get-Sha256([byte[]]$Bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '') }
    finally { $sha.Dispose() }
}

function Get-FileSha256([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $sha.Dispose() }
}

# Opt-out for a dev who does not want the compile in their build loop. The
# packaging paths pass -Required and ignore it: a release must never lose
# Kokoro to an env var someone set months ago and forgot.
if (-not $Required -and $env:COMMANDSLATE_SKIP_KOKORO_BUILD) {
    Write-SkipNotice ("COMMANDSLATE_SKIP_KOKORO_BUILD=$env:COMMANDSLATE_SKIP_KOKORO_BUILD is set")
    exit 0
}

# -Required builds the binary that ships, so it must not pick up the
# CARGO_PROFILE_RELEASE_* overrides tool/setup_windows_dev.ps1 puts in a dev's
# user environment (thin LTO instead of the fat LTO in Cargo.toml). Without
# -Required the build uses [profile.dev-release], which sets its own lto and
# codegen-units, so the overrides change nothing there.
if ($Required) {
    Get-ChildItem Env: | Where-Object { $_.Name -like 'CARGO_PROFILE_RELEASE_*' } |
        ForEach-Object { Remove-Item "Env:$($_.Name)" }
}

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    $msg = 'cargo not found on PATH - install a Rust toolchain (rustup) first.'
    if ($Required) {
        Write-Error "kokoro-synth: $msg"
        exit 1
    }
    Write-SkipNotice $msg
    exit 0
}

# Opportunistic: only when the dev has installed it, never set over a
# wrapper they chose themselves. sccache caches per crate, so this is what
# makes a NEW worktree's first build cheap - cargo's own target/ is per
# checkout and starts empty every time.
if (-not $env:RUSTC_WRAPPER -and -not $env:COMMANDSLATE_NO_SCCACHE) {
    $sccache = Get-Command sccache -ErrorAction SilentlyContinue
    if ($sccache) {
        $env:RUSTC_WRAPPER = $sccache.Source
        Write-Host "Using sccache ($($sccache.Source)); COMMANDSLATE_NO_SCCACHE=1 opts out."
    }
}

Write-Host "Building kokoro-synth ($cargoProfile)..."
Push-Location $crateDir
try {
    # cargo is the incremental cache: an up-to-date crate makes this a
    # sub-second no-op, which is what keeps the build hook cheap on every run
    # after the first. Nothing here second-guesses it or forces a rebuild.
    # ort-sys places its DLLs beside the exe, and in `examples` and `deps` next
    # to that, three folders up from its build output. A newer cargo nests that
    # output one level deeper, so it lands on `build` and panics on the two
    # folders that are not there. Both layouts get them.
    foreach ($under in @("target\$cargoProfile", "target\$cargoProfile\build")) {
        foreach ($leaf in @('examples', 'deps')) {
            New-Item -ItemType Directory -Force (Join-Path $crateDir (Join-Path $under $leaf)) | Out-Null
        }
    }
    cargo build --profile $cargoProfile
    if ($LASTEXITCODE -ne 0) {
        # In the build-hook (non-required) mode a broken or half-downloaded
        # crate must not stop the app from building. Say so loudly and let the
        # rest of the build proceed without Kokoro.
        if (-not $Required) {
            Write-SkipNotice "cargo build failed with exit code $LASTEXITCODE (see the cargo output above)"
            exit 0
        }
        Write-Error "cargo build failed with exit code $LASTEXITCODE"
        exit 1
    }

    # The dependency graph is decided by Cargo.toml and Cargo.lock alone, so
    # the guard's answer can only change when one of them does. The dev hook
    # keeps a hash of both from the last PASSING run in target/ (gitignored,
    # and wiped along with the build it describes by `cargo clean`) and skips
    # `cargo tree` while it still matches. -Required never reads the stamp:
    # packaging runs the full guard every time, whatever a stamp says.
    $guardStamp = Join-Path $crateDir 'target\licence-guard.stamp'
    $manifestHash = Get-Sha256 (
        [IO.File]::ReadAllBytes((Join-Path $crateDir 'Cargo.toml')) +
        [IO.File]::ReadAllBytes((Join-Path $crateDir 'Cargo.lock')))
    $guardCurrent = (-not $Required) -and (Test-Path $guardStamp) -and
        ((Get-Content $guardStamp -Raw).Trim() -eq $manifestHash)

    if ($guardCurrent) {
        Write-Host "Licence guard: Cargo.toml/Cargo.lock unchanged since it last passed, skipping cargo tree."
    } else {
        Write-Host "Verifying no espeak in the dependency graph..."
        $tree = cargo tree 2>$null | Out-String
        if ($tree -match 'espeak') {
            # Not downgraded in non-required mode: this is a licensing guard, and
            # staging a GPL-tainted exe is worse than failing the build.
            Remove-Item $guardStamp -ErrorAction SilentlyContinue
            Write-Error ('LICENCE GUARD: espeak appears in kokoro-synth''s dependency ' +
                'tree. The entire point of this sidecar is a GPL-free TTS path; ' +
                'misaki-rs must be built with default-features = false. Refusing to ' +
                'stage the exe.')
            exit 1
        }
        Set-Content -Path $guardStamp -Value $manifestHash -NoNewline
    }
} finally {
    Pop-Location
}

$exe = Join-Path $crateDir "target\$cargoProfile\kokoro-synth.exe"
if (-not (Test-Path $exe)) {
    if (-not $Required) {
        Write-SkipNotice "expected build output not found: $exe"
        exit 0
    }
    Write-Error "expected build output not found: $exe"
    exit 1
}

New-Item -ItemType Directory -Force $assetDir | Out-Null
$staged = Join-Path $assetDir 'kokoro-synth.exe'
# Copy only when the staged exe differs. Copy-Item keeps the source's
# LastWriteTime, so an untouched build matches on size+mtime without reading
# 55 MB; a relink that produced identical bytes (new mtime, same size) falls
# through to a hash compare and is left alone too. Everything downstream -
# the asset bundler, install(CODE) in windows/CMakeLists.txt - keys on this
# file's timestamp, so not touching it is what keeps them quiet.
$src = Get-Item $exe
$dst = Get-Item $staged -ErrorAction SilentlyContinue
$same = $dst -and $dst.Length -eq $src.Length -and (
    $dst.LastWriteTimeUtc -eq $src.LastWriteTimeUtc -or
    (Get-FileSha256 $staged) -eq (Get-FileSha256 $exe))
$size = [math]::Round($src.Length / 1MB, 1)
if ($same) {
    Write-Host "assets/kokoro/kokoro-synth.exe already up to date ($cargoProfile, $size MB)."
} else {
    Copy-Item $exe $staged -Force
    Write-Host "Staged assets/kokoro/kokoro-synth.exe ($cargoProfile, $size MB)."
}
