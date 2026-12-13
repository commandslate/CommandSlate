#!/usr/bin/env bash
# Builds dictation's Apple Speech helper (swift/apple-speech) and stages it
# in assets/apple-speech/, where client/src/main/voice/paths.ts finds it in a
# checkout and the macOS packaging copies it into the app. macOS only; needs
# the Xcode command line tools (swiftc with the macOS 26+ SDK).
#
#   bash tool/build_apple_speech.sh             # skip (loudly) without swiftc
#   bash tool/build_apple_speech.sh --required  # fail without swiftc
#
# The helper runs on macOS 14 and later and reports Apple Speech unavailable
# below macOS 26, where SpeechAnalyzer arrived. Built for this host's arch.
set -euo pipefail

required=0
[ "${1:-}" = "--required" ] && required=1

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
source_file="$repo_root/swift/apple-speech/main.swift"
asset_dir="$repo_root/assets/apple-speech"
staged="$asset_dir/apple-speech"

skip() {
  if [ "$required" -eq 1 ]; then
    echo "apple-speech: $1" >&2
    exit 1
  fi
  echo "WARNING: apple-speech helper NOT built: $1" >&2
  echo "WARNING:   -> Dictation offers whisper.cpp only in this build." >&2
  echo "WARNING:   -> Fix: xcode-select --install, then run  bash tool/build_apple_speech.sh" >&2
  exit 0
}

[ "$(uname -s)" = "Darwin" ] || { echo "apple-speech: macOS only, skipped."; exit 0; }
command -v xcrun >/dev/null || skip "xcrun not found."

# Up to date: the staged helper is newer than its source.
if [ "$required" -eq 0 ] && [ -x "$staged" ] && [ "$staged" -nt "$source_file" ]; then
  echo "assets/apple-speech/apple-speech already up to date."
  exit 0
fi

arch="$(uname -m)"
mkdir -p "$asset_dir"
echo "Building apple-speech ($arch)..."
if ! xcrun swiftc -O -swift-version 5 -target "$arch-apple-macos14" "$source_file" -o "$staged.tmp"; then
  rm -f "$staged.tmp"
  skip "swiftc failed (see above); it needs the macOS 26 SDK or later."
fi
mv -f "$staged.tmp" "$staged"
echo "Staged assets/apple-speech/apple-speech."
