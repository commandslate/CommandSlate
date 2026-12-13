#!/usr/bin/env bash
# Launch the React desktop client from the zip electron-updater would install and
# fail unless it stays up, before anything is published. It runs on a scratch home and a scratch data root, so
# the engine it starts never touches the operator's own, and both are quit
# afterwards. The channel comes from the tag (tool/react_release_common.sh).
#
# Usage: tool/smoke_test_react_macos.sh [seconds]
set -euo pipefail

seconds="${1:-30}"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=react_release_common.sh
source "$repo_root/tool/react_release_common.sh"
react_release_init

zip="$repo_root/client/release/$react_stem-$react_version-arm64.zip"
[[ -f "$zip" ]] || { echo "smoke: no $zip" >&2; exit 1; }

root="$HOME/Library/Caches/CommandSlate-$react_channel-smoke"
# pkill takes a regex, and the app's name has parentheses in it.
exe_pattern="$(printf '%s' "$root/app/$react_product.app/Contents/" | sed 's/[][\\.*^$()+?{}|]/\\&/g')"
stop_all() {
  pkill -f "$exe_pattern" 2>/dev/null || true
  sleep 2
  pkill -9 -f "$exe_pattern" 2>/dev/null || true
  if [[ -f "$root/data/daemon.json" ]]; then
    pid="$(/usr/bin/python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("pid",""))' "$root/data/daemon.json" 2>/dev/null || true)"
    [[ -n "$pid" ]] && kill "$pid" 2>/dev/null || true
  fi
}
stop_all
rm -rf "$root"
mkdir -p "$root/app" "$root/home" "$root/data"
ditto -x -k "$zip" "$root/app"
app="$root/app/$react_product.app"
[[ -d "$app" ]] || { echo "smoke: the zip holds no '$react_product.app'" >&2; exit 1; }
trap stop_all EXIT

# Dictation's runtime must start on this Mac; --help needs no model.
"$app/Contents/Resources/whisper/whisper-cli" --help >/dev/null 2>&1
# The Apple Speech helper must start too; `status` answers JSON on any macOS.
"$app/Contents/Resources/apple-speech/apple-speech" status | grep -q '"available"'

echo "smoke: launching ${app##*/} from $zip"
HOME="$root/home" CFFIXED_USER_HOME="$root/home" COMMANDSLATE_DATA_DIR="$root/data" \
  "$app/Contents/MacOS/$react_product" >"$root/app.log" 2>&1 &
pid=$!
for i in $(seq 1 "$seconds"); do
  sleep 1
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "smoke: FAILED - the app exited ${i}s after launch" >&2
    tail -n 40 "$root/app.log" >&2 || true
    exit 1
  fi
done
# The client starts its bundled engine on the scratch data root; an endpoint
# there means the engine came up and the app can reach it.
if [[ ! -f "$root/data/daemon.endpoint" ]]; then
  echo "smoke: FAILED - the bundled cs-engine never published an endpoint in $root/data" >&2
  tail -n 40 "$root/app.log" >&2 || true
  exit 1
fi
echo "smoke: the app stayed up for ${seconds}s and its engine is serving"
