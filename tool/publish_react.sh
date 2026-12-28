#!/usr/bin/env bash
# Publish one platform of the React desktop client (ci/react.yml) to its
# channel's feed, which electron-updater in the installed app reads:
#
#   <PROJECT_SLUG>/<feedPath>/<stem>-<v>-arm64.{zip,dmg}[.blockmap]
#   <PROJECT_SLUG>/<feedPath>/latest-mac.yml          <- macOS's pointer
#   <PROJECT_SLUG>/<feedPath>/<stem>-<v>-x86_64.AppImage[.blockmap]
#   <PROJECT_SLUG>/<feedPath>/<stem>-<v>-amd64.deb
#   <PROJECT_SLUG>/<feedPath>/latest-linux.yml        <- Linux's pointer
#   <PROJECT_SLUG>/<feedPath>/<stem>-<v>-x64.exe[.blockmap]   (unsigned)
#   <PROJECT_SLUG>/<feedPath>/latest.yml              <- Windows's pointer
#   <PROJECT_SLUG>/<feedPath>/engine-build-id-{mac,linux,windows}.txt
#                       "<version> <engine build id>" of the release the
#                       pointer names, for the next publish's "engine
#                       unchanged since ..." line
#
# Each pointer carries engineBuildId (react_stamp_engine_build_id, at
# packaging), which the installed app compares with its running engine's.
#
# feedPath is `stable` or `nightly`
# (src/shared/release_channels.ts). The files carry their version in the name, so a release never replaces an
# older one's bytes; only the pointer moves, and it is uploaded last.
#
# Usage: tool/publish_react.sh macos|linux|windows
set -euo pipefail

platform="${1:-}"
[[ "$platform" == macos || "$platform" == linux || "$platform" == windows ]] || { echo "usage: tool/publish_react.sh macos|linux|windows" >&2; exit 2; }
repo_root="${CI_PROJECT_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
# shellcheck source=react_release_common.sh
source "$repo_root/tool/react_release_common.sh"

project_slug="${PROJECT_SLUG:-app}"
react_release_init
nightly_check_publish_env
nightly_find_rclone
release="$repo_root/client/release"
prefix="$project_slug/$react_feed_path"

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
    [[ -f "$release/$f" ]] && nightly_upload "$release/$f" "$prefix/$f"
  done
  nightly_upload "$yml" "$prefix/latest-mac.yml"
  react_engine_record mac "$yml" "$prefix"
  echo "react: published $react_channel $react_version for macOS"
  echo "  dmg   -> $UPDATES_BASE_URL/$prefix/$base.dmg"
  echo "  feed  -> $UPDATES_BASE_URL/$prefix/latest-mac.yml"
  exit 0
fi

if [[ "$platform" == windows ]]; then
  # Checked where it was built (package_react_windows.sh); here only that the
  # pointer is this release and names the installer it offers.
  installer="$react_stem-$react_version-x64.exe"
  yml="$release/latest.yml"
  need "$release/$installer" "$yml"
  check_pointer "$yml" "$installer"

  react_engine_since_last windows "$yml" "$prefix"
  for f in "$installer" "$installer.blockmap"; do
    [[ -f "$release/$f" ]] && nightly_upload "$release/$f" "$prefix/$f"
  done
  nightly_upload "$yml" "$prefix/latest.yml"
  react_engine_record windows "$yml" "$prefix"
  echo "react: published $react_channel $react_version for Windows (unsigned)"
  echo "  installer -> $UPDATES_BASE_URL/$prefix/$installer"
  echo "  feed      -> $UPDATES_BASE_URL/$prefix/latest.yml"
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

react_engine_since_last linux "$yml" "$prefix"
for f in "$appimage" "$appimage.blockmap" "$deb"; do
  [[ -f "$release/$f" ]] && nightly_upload "$release/$f" "$prefix/$f"
done
nightly_upload "$yml" "$prefix/latest-linux.yml"
react_engine_record linux "$yml" "$prefix"
echo "react: published $react_channel $react_version for Linux"
echo "  AppImage -> $UPDATES_BASE_URL/$prefix/$appimage"
echo "  .deb     -> $UPDATES_BASE_URL/$prefix/$deb"
echo "  feed     -> $UPDATES_BASE_URL/$prefix/latest-linux.yml"
