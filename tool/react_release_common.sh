#!/usr/bin/env bash
# Shared by the React desktop client's release scripts (ci/react.yml):
# tool/package_react_{macos,linux}.sh, tool/smoke_test_react_macos.sh,
# tool/verify_react_linux.sh and tool/publish_react.sh. Sourced, not run.
#
# Two channels, named in client/src/shared/release_channels.ts:
#
#   tag                       channel   app version
#   v<X.Y.Z>-stable           stable    X.Y.Z
#   v<X.Y.Z>-nightly[.<n>]    nightly   X.Y.Z-nightly.<pipeline IID>
#
# X.Y.Z is the desktop client's own version, client/package.json's. A
# stable release is its version: there is no .<n>, since an app already on
# X.Y.Z would never take a second X.Y.Z. Bump package.json instead.

# shellcheck source=nightly_common.sh
source "$(dirname "${BASH_SOURCE[0]}")/nightly_common.sh"

# Sets react_channel and react_version from CI_COMMIT_TAG, then the channel's
# names from release_channels.ts: react_product, react_stem, react_linux_name,
# react_app_id, react_feed_url and react_rolling_tag. Fails on any other tag, or on a tag whose
# version is not client/package.json's.
react_release_init() {
  local tag="${CI_COMMIT_TAG:-}" base
  if [[ "$tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+)-stable$ ]]; then
    react_channel="stable"
    base="${BASH_REMATCH[1]}"
    react_version="$base"
  elif [[ "$tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+)-nightly(\.[0-9]+)?$ ]]; then
    react_channel="nightly"
    base="${BASH_REMATCH[1]}"
    local build="${CI_PIPELINE_IID:-}"
    if [[ ! "$build" =~ ^[1-9][0-9]*$ ]]; then
      echo "release: CI_PIPELINE_IID '$build' is not a positive number" >&2
      return 1
    fi
    # electron-updater orders by semver, so a nightly rides as a prerelease:
    # 0.1.0-nightly.42 sorts after 0.1.0-nightly.41 and before 0.1.0, the
    # stable release it leads to.
    react_version="$base-nightly.$build"
  else
    echo "release: '$tag' is not a desktop release tag (v<X.Y.Z>-stable or v<X.Y.Z>-nightly[.<n>])" >&2
    return 1
  fi
  local repo_root names client_version
  repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  client_version="$(node -p 'require(process.argv[1]).version' "$repo_root/client/package.json")"
  if [[ "$client_version" != "$base" ]]; then
    echo "release: tag version ($base) != client/package.json version ($client_version)" >&2
    return 1
  fi
  # Node strips the types of a .ts it imports (23.6 and later, the client's
  # engines floor), so the table is read where it is written.
  names="$(cd "$repo_root/client" && CHANNEL="$react_channel" node --input-type=module -e '
    const { RELEASE_CHANNELS } = await import("./src/shared/release_channels.ts");
    const c = RELEASE_CHANNELS[process.env.CHANNEL];
    if (!c) process.exit(1);
    console.log([c.productName, c.artifactStem, c.linuxName, c.appId, c.feedUrl, c.rollingTag ?? ""].join("\t"));
  ')" || { echo "react: no channel '$react_channel' in release_channels.ts" >&2; return 1; }
  IFS=$'\t' read -r react_product react_stem react_linux_name react_app_id react_feed_url react_rolling_tag <<<"$names"
  export CS_RELEASE_CHANNEL="$react_channel"
  echo "react: $react_channel $react_version ($react_product)"
}

# Writes the packaged engine's build id (its own `--build-id`, which
# tool/build_engine.sh gave it) into the update feed's pointer as
# engineBuildId, where the installed app reads it before downloading. A
# build with none (a dirty tree) writes nothing: the app then says nothing
# about the engine and upgrades it as always.
#
#   react_stamp_engine_build_id <packaged cs-engine> <latest-*.yml>
react_stamp_engine_build_id() {
  local engine="$1" yml="$2" id
  id="$("$engine" --build-id)"
  if [[ -z "$id" ]]; then
    echo "react: the packaged engine has no build id; ${yml##*/} carries none"
    return 0
  fi
  [[ "$id" =~ ^[0-9a-f]+$ ]] || { echo "react: '$id' is not an engine build id" >&2; return 1; }
  grep -q '^engineBuildId:' "$yml" && { echo "react: ${yml##*/} already has an engineBuildId" >&2; return 1; }
  [[ -z "$(tail -c1 "$yml")" ]] || echo >>"$yml"
  echo "engineBuildId: $id" >>"$yml"
  echo "react: engine build id $id -> ${yml##*/}"
}

# Says whether the engine changed since the release the channel's feed
# points at now, from the engine-build-id-<platform>.txt the last publish
# left beside the pointer ("<version> <id>"), and leaves this release's in
# its place once the pointer is up. Only the log reads it: the app compares
# the running engine's id with the feed's, which is right for someone who
# skipped releases too.
#
#   react_engine_since_last <platform> <latest-*.yml> <feed prefix>   (before the pointer)
#   react_engine_record <platform> <latest-*.yml> <feed prefix>       (after it)
react_engine_since_last() {
  local platform="$1" yml="$2" prefix="$3" id previous prev_version prev_id
  id="$(sed -n 's/^engineBuildId: //p' "$yml")"
  previous="$(curl -fsSL --retry 2 "$react_feed_url/engine-build-id-$platform.txt" 2>/dev/null || true)"
  read -r prev_version prev_id <<<"$previous" || true
  if [[ -z "$prev_version" ]]; then
    echo "react: engine changed (no earlier release's engine build id on this feed)"
  elif [[ -z "$id" ]]; then
    echo "react: engine changed since $prev_version (this release's engine has no build id)"
  elif [[ -z "${prev_id:-}" ]]; then
    echo "react: engine changed since $prev_version ($prev_version's engine had no build id)"
  elif [[ "$id" == "$prev_id" ]]; then
    echo "react: engine unchanged since $prev_version (build $id): installs from $prev_version relabel the running engine"
  else
    echo "react: engine changed since $prev_version (build $prev_id -> $id)"
  fi
}
react_engine_record() {
  local platform="$1" yml="$2" id dir
  id="$(sed -n 's/^engineBuildId: //p' "$yml")"
  dir="$(mktemp -d)"
  echo "$react_version $id" >"$dir/engine-build-id-$platform.txt"
  react_gh_upload "$dir/engine-build-id-$platform.txt"
  rm -rf "$dir"
}

# Uploads files to this release's GitHub release, making the release first:
# the channel's rolling one (`nightly`), else the tag's own. A file already
# there is replaced. The mac and linux publishes race to make it, so a failed
# create is fine once the release exists. Needs gh, GH_TOKEN and
# GITHUB_REPOSITORY.
#
#   react_gh_upload <file>...
react_gh_upload() {
  local tag="${react_rolling_tag:-$CI_COMMIT_TAG}" repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}" args=()
  if ! gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
    if [[ "$react_channel" == nightly ]]; then
      args=(--prerelease --title "CommandSlate Nightly" --notes "The latest nightly build. Each publish replaces this release's feed files." --target "${GITHUB_SHA:-main}")
    else
      args=(--title "CommandSlate $react_version" --generate-notes --verify-tag)
    fi
    gh release create "$tag" --repo "$repo" "${args[@]}" >/dev/null 2>&1 \
      || gh release view "$tag" --repo "$repo" >/dev/null || { echo "react: could not create release $tag" >&2; return 1; }
  fi
  gh release upload "$tag" --repo "$repo" --clobber "$@"
}

# Fails unless node on PATH is 23.6 or later (client's engines field).
react_check_node() {
  if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>23||(a===23&&b>=6)?0:1)' 2>/dev/null; then
    echo "react: needs Node 23.6 or later on PATH (found: $(node --version 2>/dev/null || echo none))" >&2
    return 1
  fi
}

# Installs the client and type-checks, then bundles for
# the channel. The kokoro sidecar is staged by the caller from its release
# build; the bundle's own dev-release pass would only compile it again.
react_build_client() {
  local repo_root
  repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  (
    cd "$repo_root/client"
    npm ci --no-audit --no-fund
    npm run check
    COMMANDSLATE_SKIP_KOKORO_BUILD=1 npm run build
  )
}
