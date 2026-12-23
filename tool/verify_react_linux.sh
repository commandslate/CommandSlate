#!/usr/bin/env bash
# Install the React desktop client's .deb into this clean image, start it, and
# check its sidecars run here; then start the AppImage. ci/react.yml runs it in
# ubuntu:22.04, ubuntu:24.04 and debian:trixie with nothing else installed:
# the build image has every -dev
# package, so only a clean install finds a missing runtime library.
#
# Usage: tool/verify_react_linux.sh [seconds]   (as root, in a container)
set -euo pipefail

seconds="${1:-20}"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export DEBIAN_FRONTEND=noninteractive

# xvfb for a display, dbus-x11 for a session bus, and Node only to read the
# channel's names. Nothing else: anything more would start hiding the
# failures this exists to find.
bash "$repo_root/tool/ci_apt_install.sh" xvfb xauth dbus-x11 curl xz-utils ca-certificates
if ! command -v node >/dev/null 2>&1; then
  # shellcheck source=fetch_node.sh
  source "$repo_root/tool/fetch_node.sh"
fi
# shellcheck source=react_release_common.sh
source "$repo_root/tool/react_release_common.sh"
react_release_init
release="$repo_root/client/release"
deb="$release/$react_stem-$react_version-amd64.deb"
appimage="$release/$react_stem-$react_version-x86_64.AppImage"
[[ -f "$deb" ]] || { echo "verify: no $deb" >&2; ls -la "$release" >&2 || true; exit 1; }
[[ -f "$appimage" ]] || { echo "verify: no $appimage" >&2; exit 1; }

# apt, not dpkg -i, so the Depends are resolved the way a user's install does.
bash "$repo_root/tool/ci_apt_install.sh" "$deb"
res="/opt/$react_product/resources"

test -x "$res/cs-engine"
# The agents' tool server is the engine's own: a stdio server, so EOF in is a
# clean exit.
echo | timeout 10 "$res/cs-engine" mcp >/dev/null
timeout 10 "$res/slate" --version >/dev/null
test -x "$res/slate-agent"
timeout 10 "$res/whisper/whisper-cli" --help >/dev/null 2>&1
test -x "$res/whisper/whisper-server"
# --g2p-check phonemizes stdin without the model (a first-use download).
g2p="$(echo hello | timeout 30 "$res/kokoro/kokoro-synth" --g2p-check)"
case "$g2p" in hello*) ;; *) echo "verify: kokoro-synth --g2p-check gave '$g2p'" >&2; exit 1 ;; esac
test -f "$res/package-type"
echo "verify: sidecars present and runnable"

# Start the app on a scratch home and data root and wait for its engine.
launch() {
  local label="$1"
  shift
  local scratch
  scratch="$(mktemp -d)"
  mkdir -p "$scratch/home" "$scratch/data"
  # As root (a container) Chromium refuses to run sandboxed.
  HOME="$scratch/home" COMMANDSLATE_DATA_DIR="$scratch/data" \
    xvfb-run --auto-servernum dbus-run-session -- "$@" --no-sandbox >"$scratch/app.log" 2>&1 &
  local pid=$! i
  for ((i = 1; i <= seconds; i++)); do
    sleep 1
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "verify: $label exited ${i}s after launch. Its output:" >&2
      cat "$scratch/app.log" >&2
      exit 1
    fi
  done
  if [[ ! -f "$scratch/data/daemon.endpoint" ]]; then
    echo "verify: $label's bundled cs-engine never published an endpoint" >&2
    cat "$scratch/app.log" >&2
    exit 1
  fi
  kill "$pid" 2>/dev/null || true
  pkill -f "$scratch/data" 2>/dev/null || true
  echo "verify: $label stayed up ${seconds}s and its engine is serving"
}

# /usr/bin/<name> is the link the launcher's Exec runs.
launch ".deb" "/usr/bin/$react_linux_name"

# The AppImage, on the libraries the .deb just pulled in. No FUSE in a
# container, so it runs extracted; and a copy with the AppImage magic in the
# ELF padding zeroed, which binfmt emulators otherwise refuse.
cp "$appimage" /tmp/verify.AppImage
chmod +x /tmp/verify.AppImage
printf '\0\0\0' | dd of=/tmp/verify.AppImage bs=1 seek=8 conv=notrunc status=none
APPIMAGE_EXTRACT_AND_RUN=1 launch "AppImage" /tmp/verify.AppImage
