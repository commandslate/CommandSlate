#!/usr/bin/env bash
# Builds `slate`, our own agent, and `slate-agent`, Claude Code with a smaller
# prompt (rust/slate), and copies both to a folder.
#
#   bash tool/build_slate.sh [output-folder]
#
# The folder is cs-engine's: the engine looks for an agent's CLI beside itself
# first. Omit it to build and check only.
#
# ARM64 ONLY on macOS, like cs-engine; the host arch on Linux. Fatal when a
# binary is another arch, links a library a clean machine lacks, or does not run.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
crate="$repo_root/rust/slate"
out="${1:-}"

case "$(uname -s)" in
  Darwin)
    target="aarch64-apple-darwin"
    rustup target add "$target" >/dev/null 2>&1 || true
    (cd "$crate" && cargo build --release --locked --target "$target")
    built="$crate/target/$target/release"
    ;;
  Linux)
    (cd "$crate" && cargo build --release --locked)
    built="$crate/target/release"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    (cd "$crate" && cargo build --release --locked)
    built="$crate/target/release"
    ext=".exe"
    ;;
  *)
    echo "build_slate.sh: macOS, Linux and Windows (Git Bash) only" >&2
    exit 1
    ;;
esac
ext="${ext:-}"

for name in slate slate-agent; do
  exe="$built/$name$ext"
  if [[ -n "$ext" ]]; then
    # Windows names a missing DLL itself when the run below starts it.
    bad_deps=""
  elif [[ "$(uname -s)" == "Darwin" ]]; then
    [[ "$(lipo -archs "$exe")" == "arm64" ]] || { echo "  ! $exe is not arm64" >&2; exit 1; }
    bad_deps="$(otool -L "$exe" | tail -n +2 | sed -E 's/^[[:space:]]+//; s/ \(compatibility version.*$//' \
      | grep -v -e '^/usr/lib/' -e '^/System/Library/' || true)"
  else
    bad_deps="$(ldd "$exe" | grep 'not found' || true)"
  fi
  [[ -z "$bad_deps" ]] || { echo "  ! $exe links libraries a clean machine does not have: $bad_deps" >&2; exit 1; }
done
"$built/slate$ext" --version >/dev/null
echo "  ok  slate and slate-agent"

if [[ -n "$out" ]]; then
  mkdir -p "$out"
  install -m 755 "$built/slate$ext" "$built/slate-agent$ext" "$out/"
  # Packaging signs them again; Apple Silicon kills an unsigned executable.
  [[ "$(uname -s)" != "Darwin" ]] || codesign --force --sign - "$out/slate" "$out/slate-agent"
  echo "  Bundled into $out"
fi
