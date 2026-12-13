#!/usr/bin/env bash
# Prints cs-engine's build id: a hash of what it is built from, so two builds
# from the same inputs get the same id and any change to one gets another.
#
#   bash tool/engine_build_id.sh [target-triple]
#
# The inputs are the git trees of the paths in rust/engine/build-id-inputs
# (the engine and git-probe sources and Cargo.lock, prompts/, protocol/, the
# plugin docs it embeds, and the scripts that build it), `rustc --version`
# and the target (the host's when none is given). Hashing the inputs, not the
# binary: signing and timestamps make every build's bytes differ.
#
# Prints nothing, and says why on stderr, when there is no git checkout or
# any input has uncommitted or untracked changes: a dirty build has no id, so
# the app never takes it for a released one. tool/build_engine.sh asks this
# only in CI, so a local build has none either.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

inputs=()
while IFS= read -r line; do
  line="${line%%#*}"
  line="${line//[[:space:]]/}"
  [[ -n "$line" ]] && inputs+=("$line")
done <rust/engine/build-id-inputs
(( ${#inputs[@]} > 0 )) || { echo "engine_build_id: rust/engine/build-id-inputs lists nothing" >&2; exit 1; }

if ! git rev-parse --verify -q HEAD >/dev/null 2>&1; then
  echo "engine_build_id: not a git checkout - no build id" >&2
  exit 0
fi
dirty="$(git status --porcelain --untracked-files=all -- "${inputs[@]}")"
if [[ -n "$dirty" ]]; then
  echo "engine_build_id: the engine's inputs have uncommitted changes - no build id:" >&2
  sed 's/^/  /' <<<"$dirty" >&2
  exit 0
fi

rustc_version="$(cd rust/engine && rustc --version)"
target="${1:-$(cd rust/engine && rustc -vV | sed -n 's/^host: //p')}"
[[ -n "$target" ]] || { echo "engine_build_id: no target triple" >&2; exit 1; }

if command -v sha256sum >/dev/null 2>&1; then
  hash=(sha256sum)
else
  hash=(shasum -a 256)
fi
manifest="cs-engine build id v1"
for path in "${inputs[@]}"; do
  tree="$(git rev-parse --verify -q "HEAD:$path")" || { echo "engine_build_id: $path is not in HEAD" >&2; exit 1; }
  manifest+=$'\n'"$path $tree"
done
manifest+=$'\n'"$rustc_version"$'\n'"$target"
printf '%s\n' "$manifest" | "${hash[@]}" | cut -c1-32
