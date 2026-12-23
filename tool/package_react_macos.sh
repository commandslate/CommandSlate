#!/usr/bin/env bash
# Build, sign and notarize the React desktop client (client) for
# macOS on its release tag's channel (tool/react_release_common.sh): the stable
# `stable` or the `nightly` preview. cs-engine, kokoro and
# whisper are built and staged into the app, then electron-builder makes the
# arm64 DMG and zip, signed with the runner's Developer ID and notarized with
# the same credentials package_dmg.sh uses.
#
# Usage: tool/package_react_macos.sh
#   (in CI; CI_COMMIT_TAG and CI_PIPELINE_IID name the channel and version)
#
# Leaves client/release/ holding the DMG, the zip, their blockmaps
# and latest-mac.yml. Refuses to finish with anything unsigned or unstapled:
# unlike a local package_dmg.sh run there is no ad-hoc fallback here.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=react_release_common.sh
source "$repo_root/tool/react_release_common.sh"
cd "$repo_root"

react_check_node
react_release_init
nightly_read_signing_secrets
client_dir="$repo_root/client"

identity="${MACOS_CODESIGN_IDENTITY:-}"
[[ -n "$identity" ]] || { echo "react: MACOS_CODESIGN_IDENTITY is not set; a release is never published unsigned" >&2; exit 1; }
# electron-builder wants the certificate's name without its type prefix.
export CSC_NAME="${identity#Developer ID Application: }"
export CSC_IDENTITY_AUTO_DISCOVERY=false
# The notary credentials, in electron-builder's names; the first complete set
# wins, in package_dmg.sh's order.
if [[ -n "${MACOS_NOTARY_KEY:-}" && -n "${MACOS_NOTARY_KEY_ID:-}" && -n "${MACOS_NOTARY_ISSUER:-}" ]]; then
  export APPLE_API_KEY="$MACOS_NOTARY_KEY" APPLE_API_KEY_ID="$MACOS_NOTARY_KEY_ID" APPLE_API_ISSUER="$MACOS_NOTARY_ISSUER"
elif [[ -n "${MACOS_NOTARY_KEYCHAIN_PROFILE:-}" ]]; then
  export APPLE_KEYCHAIN_PROFILE="$MACOS_NOTARY_KEYCHAIN_PROFILE"
elif [[ -n "${MACOS_NOTARY_APPLE_ID:-}" && -n "${MACOS_NOTARY_PASSWORD:-}" && -n "${MACOS_NOTARY_TEAM_ID:-}" ]]; then
  export APPLE_ID="$MACOS_NOTARY_APPLE_ID" APPLE_APP_SPECIFIC_PASSWORD="$MACOS_NOTARY_PASSWORD" APPLE_TEAM_ID="$MACOS_NOTARY_TEAM_ID"
else
  echo "react: no complete notary credentials (see the macos-signing-setup skill); a release is never published un-notarized" >&2
  exit 1
fi

# cs-engine, gated on arch and deps by its own script, where electron-builder's
# extraResources picks it up (Contents/Resources/cs-engine, where main.ts looks first).
rm -rf "$client_dir/resources" "$client_dir/release"
bash "$repo_root/tool/build_engine.sh" "$client_dir/resources/cs-engine"
bash "$repo_root/tool/build_slate.sh" "$client_dir/resources"

# Voice's runtimes, where main/voice/paths.ts looks first in a packaged app:
# Contents/Resources/kokoro/kokoro-synth and Contents/Resources/whisper/.
# The models are not bundled; they download on first use.
bash "$repo_root/tool/build_kokoro_synth.sh" --required
bash "$repo_root/tool/fetch_whisper.sh" --target macos-arm64
bash "$repo_root/tool/build_apple_speech.sh" --required
mkdir -p "$client_dir/resources/kokoro" "$client_dir/resources/whisper" "$client_dir/resources/apple-speech"
cp "$repo_root/assets/kokoro/kokoro-synth" "$client_dir/resources/kokoro/"
cp "$repo_root/assets/whisper/macos-arm64/whisper-cli" "$repo_root/assets/whisper/macos-arm64/whisper-server" "$client_dir/resources/whisper/"
cp "$repo_root/assets/apple-speech/apple-speech" "$client_dir/resources/apple-speech/"

react_build_client
cd "$client_dir"
npx electron-builder --config electron-builder.config.mjs --mac --arm64 --publish never -c.extraMetadata.version="$react_version"

app="$client_dir/release/mac-arm64/$react_product.app"
[[ -d "$app" ]] || { echo "react: electron-builder made no app at $app" >&2; ls -la release >&2; exit 1; }
codesign --verify --deep --strict "$app"
xcrun stapler validate "$app"
spctl --assess --type execute -vv "$app"
engine="$app/Contents/Resources/cs-engine"
[[ -x "$engine" ]] || { echo "react: no cs-engine in the app" >&2; exit 1; }
codesign --verify --strict "$engine"
for sidecar in slate slate-agent kokoro/kokoro-synth whisper/whisper-cli whisper/whisper-server apple-speech/apple-speech; do
  [[ -x "$app/Contents/Resources/$sidecar" ]] || { echo "react: no $sidecar in the app" >&2; exit 1; }
  codesign --verify --strict "$app/Contents/Resources/$sidecar"
done
[[ -f "$app/Contents/Resources/bundled-plugins/issues/plugin.json" ]] || { echo "react: no bundled-plugins/issues/plugin.json in the app" >&2; exit 1; }
dmg="$client_dir/release/$react_stem-$react_version-arm64.dmg"
zip="$client_dir/release/$react_stem-$react_version-arm64.zip"
for f in "$dmg" "$zip" "$client_dir/release/latest-mac.yml"; do
  [[ -f "$f" ]] || { echo "react: missing $f" >&2; ls -la release >&2; exit 1; }
done
# Read off the engine the app ships, signed as it is.
react_stamp_engine_build_id "$engine" "$client_dir/release/latest-mac.yml"
# electron-builder notarizes and staples the app it seals into both, so the
# DMG needs no ticket of its own: Gatekeeper checks the stapled app on first
# open, offline too.

echo "react: packaged $react_channel $react_version for macOS"
ls -la "$client_dir/release"
