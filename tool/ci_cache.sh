#!/usr/bin/env bash
# Points a Linux CI job's Rust build at this runner's own build folder, kept
# between runs, so cargo rebuilds only what changed instead of everything.
#
#   bash tool/ci_cache.sh            (a step in a container job, after checkout)
#
# The caches live in CI_CACHE on the runner's host (/opt/actions-runner/_work/
# _ci-cache, inside the folder every container job mounts):
#   cargo/                 the registry and git sources (CARGO_HOME), shared;
#                          cargo locks it while it writes
#   npm/ electron/ playwright/
#                          downloads, shared
#   <runner>/engine-target the engine's target/, one per runner, so two jobs at
#                          once never wait on each other's build lock
# The checkout's rust/engine/target becomes a link to the runner's folder (the
# app looks for the engine there); actions/checkout's clean removes the link,
# never what it points to. A target/ past TARGET_LIMIT_GB is emptied first, so
# the disk doesn't fill with old builds.
#
# Pull requests run here too, so release builds (release.yml) don't use any of
# this: they build from scratch.
set -euo pipefail
: "${CI_CACHE:?set CI_CACHE (the workflow sets it)}"
: "${RUNNER_NAME:?not in a GitHub Actions job}"
limit_gb="${TARGET_LIMIT_GB:-25}"
repo_root="$(cd "$(dirname "$0")/.." && pwd)"

target="$CI_CACHE/$RUNNER_NAME/engine-target"
mkdir -p "$target" "$CI_CACHE/cargo" "$CI_CACHE/npm" "$CI_CACHE/electron" "$CI_CACHE/playwright"

size_gb="$(du -s --block-size=1G "$target" | cut -f1)"
if [ "$size_gb" -gt "$limit_gb" ]; then
  echo "$target is ${size_gb} GB (limit $limit_gb); starting it again." >&2
  find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
fi

link="$repo_root/rust/engine/target"
if [ -e "$link" ] && [ ! -L "$link" ]; then rm -rf "$link"; fi
ln -sfn "$target" "$link"
echo "rust/engine/target -> $target (${size_gb} GB)"
