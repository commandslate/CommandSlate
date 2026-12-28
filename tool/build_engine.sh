#!/usr/bin/env bash
# Builds cs-engine (rust/engine), the session host on macOS, Linux and Windows, and
# optionally copies it to where the app looks for it.
#
#   bash tool/build_engine.sh [output-path]
#
# output-path is the file to write: beside the app executable, where the
# app looks for it -
# Contents/MacOS/cs-engine in the .app, or the Linux bundle's folder. Omit it
# to build and check only.
#
# ARM64 ONLY on macOS, like the rest of the macOS build; the host arch on
# Linux and on Windows (Git Bash; the file is cs-engine.exe, and Windows names
# a missing DLL itself when the gate below runs it).
#
# Gates, each fatal: the arch, no library a clean machine lacks, and a real
# run - `serve` against a scratch data dir until it publishes its endpoint,
# then `stop`. A binary that fails any of them would leave every pane
# in-process, losing it on quit, and nothing else would say so.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
crate="$repo_root/rust/engine"
out="${1:-}"

command -v cargo >/dev/null 2>&1 || { echo "cargo not found on PATH" >&2; exit 1; }

# The build id (tool/engine_build_id.sh), which the app compares with the
# running engine's to relabel it instead of upgrading it when an update did
# not change it. CI only: a local build gets none, whatever the environment
# says, and so does a dirty tree.
engine_build_id() {
  if [[ "${CI:-}" == "true" ]]; then
    bash "$repo_root/tool/engine_build_id.sh" "$1"
  fi
}

case "$(uname -s)" in
  Darwin)
    target="aarch64-apple-darwin"
    rustup target add "$target" >/dev/null 2>&1 || true
    CS_ENGINE_BUILD_ID="$(engine_build_id "$target")"
    export CS_ENGINE_BUILD_ID
    echo "Building cs-engine ($target, release)..."
    (cd "$crate" && cargo build --release --locked --target "$target")
    exe="$crate/target/$target/release/cs-engine"
    archs="$(lipo -archs "$exe")"
    if [[ "$archs" != "arm64" ]]; then
      echo "  ! $exe is [$archs], expected arm64" >&2
      exit 1
    fi
    bad_deps="$(otool -L "$exe" | tail -n +2 \
      | sed -E 's/^[[:space:]]+//; s/ \(compatibility version.*$//' \
      | grep -v -e '^/usr/lib/' -e '^/System/Library/' || true)"
    ;;
  Linux)
    CS_ENGINE_BUILD_ID="$(engine_build_id "$(cd "$crate" && rustc -vV | sed -n 's/^host: //p')")"
    export CS_ENGINE_BUILD_ID
    echo "Building cs-engine (host, release)..."
    (cd "$crate" && cargo build --release --locked)
    exe="$crate/target/release/cs-engine"
    bad_deps="$(ldd "$exe" | grep 'not found' || true)"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    CS_ENGINE_BUILD_ID="$(engine_build_id "$(cd "$crate" && rustc -vV | sed -n 's/^host: //p')")"
    export CS_ENGINE_BUILD_ID
    echo "Building cs-engine (host, release)..."
    (cd "$crate" && cargo build --release --locked)
    exe="$crate/target/release/cs-engine.exe"
    bad_deps=""
    ;;
  *)
    echo "build_engine.sh: macOS, Linux and Windows (Git Bash) only" >&2
    exit 1
    ;;
esac

said_id="$("$exe" --build-id)"
if [[ "$said_id" != "$CS_ENGINE_BUILD_ID" ]]; then
  echo "  ! $exe says build id '$said_id', built as '$CS_ENGINE_BUILD_ID'" >&2
  exit 1
fi
if [[ -n "$CS_ENGINE_BUILD_ID" ]]; then
  echo "  ok  engine build id $CS_ENGINE_BUILD_ID"
else
  echo "  --  no engine build id (a local or dirty build): an app update always upgrades this engine"
fi

if [[ -n "$bad_deps" ]]; then
  echo "  ! $exe links libraries a clean machine does not have:" >&2
  sed 's/^/  !   /' <<<"$bad_deps" >&2
  exit 1
fi

data_dir="$(mktemp -d -t cs_engine_check.XXXXXX)"
"$exe" serve --data-dir "$data_dir" --idle-minutes 1 --app-version check \
  >"$data_dir/out.log" 2>&1 &
pid=$!
waited=0
while (( waited < 100 )); do
  [[ -f "$data_dir/daemon.endpoint" ]] && break
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.1
  waited=$((waited + 1))
done
if [[ ! -f "$data_dir/daemon.endpoint" ]]; then
  kill -9 "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  echo "  ! cs-engine never published its endpoint. Its output:" >&2
  sed 's/^/  !   /' "$data_dir/out.log" >&2 || true
  rm -rf "$data_dir"
  exit 1
fi
"$exe" stop --data-dir "$data_dir" >/dev/null
waited=0
while kill -0 "$pid" 2>/dev/null && (( waited < 50 )); do
  sleep 0.1
  waited=$((waited + 1))
done
if kill -0 "$pid" 2>/dev/null; then
  kill -9 "$pid" 2>/dev/null || true
  echo "  ! cs-engine did not exit on stop" >&2
  rm -rf "$data_dir"
  exit 1
fi
wait "$pid" 2>/dev/null || true
rm -rf "$data_dir"
echo "  ok  $exe (served, published its endpoint, stopped)"

# `slatectl` on every agent pane's PATH is this binary's `cli` mode.
if ! "$exe" cli help | grep -q '^Usage: slatectl '; then
  echo "  ! cs-engine cli help did not print slatectl's usage" >&2
  exit 1
fi
echo "  ok  $exe cli (slatectl)"

if [[ -n "$out" ]]; then
  mkdir -p "$(dirname "$out")"
  cp "$exe" "$out"
  chmod 755 "$out"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    # package_dmg.sh re-signs every Mach-O; this ad-hoc seal is for a bundle
    # run without packaging (Apple Silicon kills an unsigned executable).
    codesign --force --sign - "$out"
  fi
  echo "  Bundled into $out"
fi
