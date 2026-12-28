#!/usr/bin/env bash
# Build the React desktop client (client) for Windows x64 on its release
# tag's channel (tool/react_release_common.sh): an NSIS installer, with
# cs-engine.exe (which also serves the agents' tools), slate, kokoro and
# whisper in the app's resources/.
#
# Usage: tool/package_react_windows.sh
#   (in Git Bash, as GitHub's windows runners have it; CI_COMMIT_TAG and
#   CI_PIPELINE_IID name the channel and version. Needs cargo with the MSVC
#   toolchain, PowerShell and Node 23.6 or later.)
#
# Leaves client/release/ holding the installer, its blockmap and latest.yml.
#
# SIGNING. The installer and the app are NOT code signed yet: Windows
# SmartScreen warns on first run, and the operator chooses "More info > Run
# anyway". electron-updater checks each download against the sha512 in
# latest.yml, fetched over HTTPS, and with no publisher named in the config it
# asks for no signature.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=react_release_common.sh
source "$repo_root/tool/react_release_common.sh"
cd "$repo_root"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) ;;
  *) echo "react: this packages Windows x64; this is $(uname -s)" >&2; exit 1 ;;
esac
react_check_node
react_release_init
client_dir="$repo_root/client"
resources="$client_dir/resources"
# PowerShell 7 where there is one, else Windows's own.
ps="$(command -v pwsh || command -v powershell)"

rm -rf "$resources" "$client_dir/release"
mkdir -p "$resources/kokoro" "$resources/whisper"
# cs-engine.exe, gated on a real run by its own script, at
# resources/cs-engine.exe (main.ts's engineExecutable looks there first).
bash "$repo_root/tool/build_engine.sh" "$resources/cs-engine.exe"
bash "$repo_root/tool/build_slate.sh" "$resources"
# Voice's runtimes, where main/voice/paths.ts looks first: resources/kokoro/
# and resources/whisper/. The models download on first use.
"$ps" -NoProfile -ExecutionPolicy Bypass -File "$repo_root/tool/build_kokoro_synth.ps1" -Required
"$ps" -NoProfile -ExecutionPolicy Bypass -File "$repo_root/tool/fetch_whisper.ps1"
cp "$repo_root/assets/kokoro/kokoro-synth.exe" "$resources/kokoro/"
cp "$repo_root"/assets/whisper/windows-x64/* "$resources/whisper/"

react_build_client
cd "$client_dir"
npx electron-builder --config electron-builder.config.mjs --win --x64 --publish never -c.extraMetadata.version="$react_version"

unpacked="$client_dir/release/win-unpacked"
for f in cs-engine.exe slate.exe slate-agent.exe kokoro/kokoro-synth.exe whisper/whisper-cli.exe whisper/whisper-server.exe; do
  [[ -f "$unpacked/resources/$f" ]] || { echo "react: no $f in the app's resources" >&2; exit 1; }
done
[[ -f "$unpacked/resources/bundled-plugins/issues/plugin.json" ]] || { echo "react: no bundled-plugins/issues/plugin.json in the app's resources" >&2; exit 1; }
installer="$client_dir/release/$react_stem-$react_version-x64.exe"
yml="$client_dir/release/latest.yml"
for f in "$installer" "$yml"; do
  [[ -f "$f" ]] || { echo "react: missing $f" >&2; ls -la release >&2; exit 1; }
done
grep -qx "version: $react_version" "$yml" || { echo "react: latest.yml is not for $react_version:" >&2; cat "$yml" >&2; exit 1; }
# Read off the engine the installer ships.
react_stamp_engine_build_id "$unpacked/resources/cs-engine.exe" "$yml"

echo "react: packaged $react_channel $react_version for Windows (unsigned)"
ls -la "$client_dir/release"
