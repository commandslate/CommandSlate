#!/usr/bin/env bash
# Build the React desktop client (client) for Linux x64 on its release
# tag's channel (tool/react_release_common.sh): an AppImage and a .deb,
# with cs-engine (which also serves the agents' tools), kokoro and whisper in
# the app's resources/.
#
# Usage: tool/package_react_linux.sh
#   (in CI, on ci/react.yml's jammy image; CI_COMMIT_TAG and CI_PIPELINE_IID
#   name the channel and version. Needs cargo, clang, cmake,
#   dpkg-dev and Node 23.6 or later.)
#
# Leaves client/release/ holding the AppImage, the .deb, the
# AppImage's blockmap and latest-linux.yml.
#
# Built on the oldest distro the packages target: every
# sidecar links that distro's glibc, so the build image sets the floor.
#
# SIGNING. Linux asks for no signature to open either package.
# tool/sign_linux_manifest.sh signs a checksum manifest when the
# SSL.com credentials are in the environment (tool/publish_react.sh), and
# electron-updater checks each download against the sha512 in
# latest-linux.yml, fetched over HTTPS.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=react_release_common.sh
source "$repo_root/tool/react_release_common.sh"
cd "$repo_root"

[[ "$(uname -s)-$(uname -m)" == "Linux-x86_64" ]] || { echo "react: this packages Linux x64; this is $(uname -s)-$(uname -m)" >&2; exit 1; }
react_check_node
react_release_init
client_dir="$repo_root/client"
resources="$client_dir/resources"

rm -rf "$resources" "$client_dir/release"
# cs-engine, gated on deps and a real run by its own script, at
# resources/cs-engine (main.ts's engineExecutable looks there first).
bash "$repo_root/tool/build_engine.sh" "$resources/cs-engine"
# Voice's runtimes, where main/voice/paths.ts looks first: resources/kokoro/
# and resources/whisper/. The models download on first use.
bash "$repo_root/tool/build_kokoro_synth.sh" --required
CC="${CC:-clang}" CXX="${CXX:-clang++}" bash "$repo_root/tool/fetch_whisper.sh" --target linux-x64
mkdir -p "$resources/kokoro" "$resources/whisper"
install -m 755 "$repo_root/assets/kokoro/kokoro-synth" "$resources/kokoro/"
install -m 755 "$repo_root/assets/whisper/linux-x64/whisper-cli" "$repo_root/assets/whisper/linux-x64/whisper-server" "$resources/whisper/"

react_build_client
cd "$client_dir"
builder=(npx electron-builder --config electron-builder.config.mjs --linux --x64 --publish never -c.extraMetadata.version="$react_version")

# First the unpacked app, so the .deb's Depends can be read off every ELF it
# ships (Electron and the sidecars) on this image's dpkg (deb_depends.sh);
# then the two packages from that same app.
"${builder[@]}" --dir
unpacked="$client_dir/release/linux-unpacked"
[[ -x "$unpacked/$react_linux_name" ]] || { echo "react: electron-builder made no $unpacked/$react_linux_name" >&2; ls -la release >&2; exit 1; }
CS_DEB_DEPENDS="$(bash "$repo_root/tool/deb_depends.sh" "$unpacked")"
[[ -n "$CS_DEB_DEPENDS" ]] || { echo "react: deb_depends.sh found no Depends" >&2; exit 1; }
export CS_DEB_DEPENDS
echo "react: Depends -> $CS_DEB_DEPENDS"
"${builder[@]}" --prepackaged "$unpacked"

for f in cs-engine kokoro/kokoro-synth whisper/whisper-cli whisper/whisper-server; do
  [[ -x "$unpacked/resources/$f" ]] || { echo "react: no $f in the app's resources" >&2; exit 1; }
done
[[ -f "$unpacked/resources/bundled-plugins/issues/plugin.json" ]] || { echo "react: no bundled-plugins/issues/plugin.json in the app's resources" >&2; exit 1; }
appimage="$client_dir/release/$react_stem-$react_version-x86_64.AppImage"
deb="$client_dir/release/$react_stem-$react_version-amd64.deb"
yml="$client_dir/release/latest-linux.yml"
for f in "$appimage" "$deb" "$yml"; do
  [[ -f "$f" ]] || { echo "react: missing $f" >&2; ls -la release >&2; exit 1; }
done
grep -qx "version: $react_version" "$yml" || { echo "react: latest-linux.yml is not for $react_version:" >&2; cat "$yml" >&2; exit 1; }
# Read off the engine the packages ship.
react_stamp_engine_build_id "$unpacked/resources/cs-engine" "$yml"
[[ "$(dpkg-deb -f "$deb" Package)" == "$react_linux_name" ]] || { echo "react: the .deb is not $react_linux_name" >&2; exit 1; }
# Debian sorts a prerelease with ~ (0.1.0~nightly.42 before 0.1.0), and
# electron-builder writes it so, with the pipeline's number as the Debian
# revision after the last -.
deb_version="$(dpkg-deb -f "$deb" Version)"
[[ "${deb_version%-*}" == "${react_version/-/\~}" ]] || { echo "react: the .deb is version $deb_version, not ${react_version/-/\~}" >&2; exit 1; }

echo "react: packaged $react_channel $react_version for Linux"
ls -la "$client_dir/release"
