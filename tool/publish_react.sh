#!/usr/bin/env bash
# Publish one platform of the React desktop client to its channel's GitHub
# release, which electron-updater in the installed app reads (the feed URL is
# in src/shared/release_channels.ts):
#
#   <stem>-<v>-arm64.{zip,dmg}[.blockmap]
#   latest-mac.yml                      <- macOS's pointer
#   <stem>-<v>-x86_64.AppImage[.blockmap]
#   <stem>-<v>-amd64.deb
#   <stem>-<v>-linux-sha256sums.jar     (when signed)
#   latest-linux.yml                    <- Linux's pointer
#   engine-build-id-{mac,linux}.txt     "<version> <engine build id>" of the
#                                       release the pointer names, for the next
#                                       publish's "engine unchanged since ..." line
#
# Each pointer carries engineBuildId (react_stamp_engine_build_id, at
# packaging), which the installed app compares with its running engine's.
#
# Stable goes to the release of its own tag (v<X.Y.Z>-stable), and GitHub's
# `latest` is the feed. The nightly goes to the one rolling `nightly` release,
# whose files are replaced. The files carry their version in the name, so a
# release never replaces an older one's bytes; only the pointer moves, and it is
# uploaded last.
#
# Usage: tool/publish_react.sh macos|linux
set -euo pipefail

platform="${1:-}"
[[ "$platform" == macos || "$platform" == linux ]] || { echo "usage: tool/publish_react.sh macos|linux" >&2; exit 2; }
repo_root="${CI_PROJECT_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
# shellcheck source=react_release_common.sh
source "$repo_root/tool/react_release_common.sh"

react_release_init
command -v gh >/dev/null || { echo "react: gh is not installed" >&2; exit 1; }
[[ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]] || { echo "react: GH_TOKEN is not set" >&2; exit 1; }
release="$repo_root/client/release"
prefix=""

need() {
  local f
  for f in "$@"; do
    [[ -f "$f" ]] || { echo "react: missing $f" >&2; ls -la "$release" >&2 || true; exit 1; }
  done
}
# The pointer must be this release and name the file it offers.
check_pointer() {
  local yml="$1" offered="$2"
  grep -qx "version: $react_version" "$yml" || { echo "react: ${yml##*/} is not for $react_version:" >&2; cat "$yml" >&2; exit 1; }
  grep -q "$offered" "$yml" || { echo "react: ${yml##*/} does not name $offered" >&2; exit 1; }
}

if [[ "$platform" == macos ]]; then
  base="$react_stem-$react_version-arm64"
  yml="$release/latest-mac.yml"
  need "$release/$base.zip" "$release/$base.dmg" "$yml"
  check_pointer "$yml" "$base.zip"

  # The app in the zip is what electron-updater installs: it must be this
  # channel's, this version, signed and stapled.
  check_dir="$(mktemp -d -t csreact)"
  trap 'rm -rf "$check_dir"' EXIT
  ditto -x -k "$release/$base.zip" "$check_dir"
  app="$(find "$check_dir" -maxdepth 1 -name '*.app' -type d | head -n1)"
  [[ -n "$app" ]] || { echo "react: no .app in $base.zip" >&2; exit 1; }
  payload_id="$(defaults read "$app/Contents/Info" CFBundleIdentifier)"
  payload_version="$(defaults read "$app/Contents/Info" CFBundleShortVersionString)"
  [[ "$payload_id" == "$react_app_id" ]] || { echo "react: bundle id is $payload_id, expected $react_app_id" >&2; exit 1; }
  [[ "$payload_version" == "$react_version" ]] || { echo "react: the zip's app is $payload_version, expected $react_version" >&2; exit 1; }
  codesign --verify --deep --strict "$app"
  xcrun stapler validate "$app"

  react_engine_since_last mac "$yml" "$prefix"
  for f in "$base.zip" "$base.zip.blockmap" "$base.dmg" "$base.dmg.blockmap"; do
    [[ -f "$release/$f" ]] && react_gh_upload "$release/$f"
  done
  react_gh_upload "$yml"
  react_engine_record mac "$yml" "$prefix"
  echo "react: published $react_channel $react_version for macOS"
  echo "  dmg   -> $react_feed_url/$base.dmg"
  echo "  feed  -> $react_feed_url/latest-mac.yml"
  exit 0
fi

appimage="$react_stem-$react_version-x86_64.AppImage"
deb="$react_stem-$react_version-amd64.deb"
yml="$release/latest-linux.yml"
need "$release/$appimage" "$release/$deb" "$yml"
check_pointer "$yml" "$appimage"
[[ "$(dpkg-deb -f "$release/$deb" Package)" == "$react_linux_name" ]] || { echo "react: the .deb is not $react_linux_name" >&2; exit 1; }
# Upstream version only: electron-builder adds the pipeline's number as the
# Debian revision.
deb_version="$(dpkg-deb -f "$release/$deb" Version)"
[[ "${deb_version%-*}" == "${react_version/-/\~}" ]] || { echo "react: the .deb is version $deb_version, not ${react_version/-/\~}" >&2; exit 1; }

# A signed checksum manifest when the SSL.com credentials are here; without them, none (that script
# says why and carries on).
jar=""
if bash "$repo_root/tool/sign_linux_manifest.sh" "$release/$appimage" "$release/$deb" && [[ -f "$release/CommandSlate-linux-sha256sums.jar" ]]; then
  jar="$react_stem-$react_version-linux-sha256sums.jar"
  mv "$release/CommandSlate-linux-sha256sums.jar" "$release/$jar"
fi

react_engine_since_last linux "$yml" "$prefix"
for f in "$appimage" "$appimage.blockmap" "$deb" ${jar:+"$jar"}; do
  [[ -f "$release/$f" ]] && react_gh_upload "$release/$f"
done
react_gh_upload "$yml"
react_engine_record linux "$yml" "$prefix"
echo "react: published $react_channel $react_version for Linux"
echo "  AppImage -> $react_feed_url/$appimage"
echo "  .deb     -> $react_feed_url/$deb"
[[ -n "$jar" ]] && echo "  signed checksums -> $react_feed_url/$jar"
echo "  feed     -> $react_feed_url/latest-linux.yml"
