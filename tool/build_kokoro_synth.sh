#!/usr/bin/env bash
# Builds the kokoro-synth sidecar (rust/kokoro-synth) and copies the binary into assets/kokoro/, where the desktop build picks it up.
# macOS/Linux sibling of build_kokoro_synth.ps1; needs cargo on PATH.
#
#   bash tool/build_kokoro_synth.sh             # skip (loudly) without cargo
#   bash tool/build_kokoro_synth.sh --required  # fail without cargo
#
# --required is what the packaging path passes (the CI build jobs, which
# provision rustup already): there, a missing toolchain must stop the build
# rather than ship a release with no Kokoro. Without it a developer's build
# still succeeds with no Kokoro voices, and the warning below is their only
# notice - so it names the command that fixes it.
#
# ARCHITECTURE: cargo builds for THIS host only, and nothing downstream thins
# or fattens the result per-arch. A bundle built on one arch carries a
# sidecar that will not start on another; the runtime says so explicitly
# rather than failing obscurely (see KokoroSynthEngine's spawn-failure log).
# Cross-arch packaging is outstanding work, not something this script solves.
#
# Profiles, the licence-guard stamp, the copy-only-when-changed staging and
# the opportunistic sccache all work exactly as in build_kokoro_synth.ps1;
# its header says why. In short: --required builds [profile.release] (fat
# LTO) and always runs the guard; the dev hook builds [profile.dev-release]
# and skips `cargo tree` while Cargo.toml/Cargo.lock are unchanged since it
# last passed.
set -euo pipefail

required=0
[ "${1:-}" = "--required" ] && required=1

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
crate_dir="$repo_root/rust/kokoro-synth"
asset_dir="$repo_root/assets/kokoro"
if [ "$required" -eq 1 ]; then profile=release; else profile=dev-release; fi

# Every non-fatal exit goes through here so the reason, the consequence and
# the way out are always stated together.
skip_notice() {
  echo "WARNING: kokoro-synth sidecar NOT built: $1" >&2
  echo "WARNING:   -> This build has NO Kokoro voices; read-aloud falls back to the OS voice where the platform has one." >&2
  echo "WARNING:   -> Fix: install rustup, then run  bash tool/build_kokoro_synth.sh" >&2
  echo "WARNING:   -> Silence this permanently with  COMMANDSLATE_SKIP_KOKORO_BUILD=1" >&2
}

# Opt-out for a dev who does not want the compile in their build loop. The
# packaging paths pass --required and ignore it: a release must never lose
# Kokoro to an env var someone set months ago and forgot.
if [ "$required" -eq 0 ] && [ -n "${COMMANDSLATE_SKIP_KOKORO_BUILD:-}" ]; then
  skip_notice "COMMANDSLATE_SKIP_KOKORO_BUILD=$COMMANDSLATE_SKIP_KOKORO_BUILD is set"
  exit 0
fi

if ! command -v cargo >/dev/null; then
  msg="cargo not found on PATH - install a Rust toolchain (rustup) first."
  if [ "$required" -eq 1 ]; then
    echo "kokoro-synth: $msg" >&2
    exit 1
  fi
  skip_notice "$msg"
  exit 0
fi

# Opportunistic, never required, never over a wrapper the dev chose.
if [ -z "${RUSTC_WRAPPER:-}" ] && [ -z "${COMMANDSLATE_NO_SCCACHE:-}" ]     && command -v sccache >/dev/null; then
  RUSTC_WRAPPER="$(command -v sccache)"
  export RUSTC_WRAPPER
  echo "Using sccache ($RUSTC_WRAPPER); COMMANDSLATE_NO_SCCACHE=1 opts out."
fi

echo "Building kokoro-synth ($profile)..."
# cargo is the incremental cache: an up-to-date crate makes this a sub-second
# no-op, which is what keeps the build hook cheap after the first run. In the
# build-hook (non-required) mode a cargo failure must not stop the app from
# building, so it degrades to the same loud skip.
if ! (cd "$crate_dir" && cargo build --profile "$profile"); then
  if [ "$required" -eq 0 ]; then
    skip_notice "cargo build failed (see the cargo output above)"
    exit 0
  fi
  echo "kokoro-synth: cargo build failed." >&2
  exit 1
fi

# The guard's answer only changes with Cargo.toml or Cargo.lock, so the dev
# hook skips `cargo tree` while their hash matches the last PASSING run.
# --required never reads the stamp.
guard_stamp="$crate_dir/target/licence-guard.stamp"
if command -v sha256sum >/dev/null; then sha=(sha256sum); else sha=(shasum -a 256); fi
manifest_hash="$(cat "$crate_dir/Cargo.toml" "$crate_dir/Cargo.lock" | "${sha[@]}" | cut -d' ' -f1)"
if [ "$required" -eq 0 ] && [ -f "$guard_stamp" ]     && [ "$(cat "$guard_stamp")" = "$manifest_hash" ]; then
  echo "Licence guard: Cargo.toml/Cargo.lock unchanged since it last passed, skipping cargo tree."
else
  # The licence guard is NOT downgraded in non-required mode: staging a
  # GPL-tainted exe is worse than failing the build.
  echo "Verifying no espeak in the dependency graph..."
  if (cd "$crate_dir" && cargo tree) | grep -qi espeak; then
    rm -f "$guard_stamp"
    echo "LICENCE GUARD: espeak appears in kokoro-synth's dependency tree." >&2
    echo "misaki-rs must be built with default-features = false. Refusing to stage." >&2
    exit 1
  fi
  printf '%s' "$manifest_hash" > "$guard_stamp"
fi

exe="$crate_dir/target/$profile/kokoro-synth"
if [ ! -f "$exe" ]; then
  if [ "$required" -eq 0 ]; then
    skip_notice "expected build output not found: $exe"
    exit 0
  fi
  echo "expected build output not found: $exe" >&2
  exit 1
fi

mkdir -p "$asset_dir"
# Copy only when the bytes differ, and keep the source mtime when it does
# (cp -p), so an unchanged sidecar never re-triggers the asset bundler or
# the install step downstream of it.
staged="$asset_dir/kokoro-synth"
if [ -f "$staged" ] && cmp -s "$exe" "$staged"; then
  echo "assets/kokoro/kokoro-synth already up to date ($profile)."
else
  cp -fp "$exe" "$staged"
  echo "Staged assets/kokoro/kokoro-synth ($profile)."
fi
