#!/usr/bin/env bash
# Shared by the release scripts through react_release_common.sh; sourced,
# not run. Parses the tag and finds rclone. Everything a nightly publishes
# goes under <PROJECT_SLUG>/nightly/<channel>/ in the update bucket, never
# beside the stable feed, so a nightly can never be offered to a stable
# install.

# Sets nightly_version (X.Y.Z), nightly_channel (nightly-<variant>) and
# nightly_build (the pipeline's IID, which rises with every pipeline) from
# CI_COMMIT_TAG, or fails. A tag is v<X.Y.Z>.nightly-<variant>[.<n>];
# the optional .<n> only makes a second tag of one version possible.
nightly_parse_tag() {
  local tag="${CI_COMMIT_TAG:-}"
  if [[ ! "$tag" =~ ^v([0-9]+\.[0-9]+\.[0-9]+)\.(nightly-[a-z0-9-]+[a-z])(\.[0-9]+)?$ ]]; then
    echo "nightly: '$tag' is not a nightly tag (v<X.Y.Z>.nightly-<variant>[.<n>])" >&2
    return 1
  fi
  nightly_version="${BASH_REMATCH[1]}"
  nightly_channel="${BASH_REMATCH[2]}"
  nightly_build="${CI_PIPELINE_IID:-}"
  if [[ ! "$nightly_build" =~ ^[1-9][0-9]*$ ]]; then
    echo "nightly: CI_PIPELINE_IID '$nightly_build' is not a positive number" >&2
    return 1
  fi
  if [[ -n "${1:-}" && "$nightly_channel" != "$1" ]]; then
    echo "nightly: tag is for $nightly_channel, this pipeline publishes $1" >&2
    return 1
  fi
}

# The pubspec version the tag must match, so a nightly is named for the
# stable version it branched from.
nightly_check_pubspec() {
  local pubspec_version
  pubspec_version="$(sed -n -E 's/^version:[[:space:]]*([^+[:space:]]+).*/\1/p' "${CI_PROJECT_DIR:-.}/pubspec.yaml" | head -n1)"
  if [[ "$pubspec_version" != "$nightly_version" ]]; then
    echo "nightly: tag version ($nightly_version) != pubspec version ($pubspec_version)" >&2
    return 1
  fi
}

# Sets rclone_exe: one on PATH, else a pinned download into .tool/.
nightly_find_rclone() {
  rclone_exe="$(command -v rclone || true)"
  if [[ -n "$rclone_exe" ]]; then return 0; fi
  local ver="v1.68.2" tool_dir="${CI_PROJECT_DIR:-.}/.tool" os
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) os="osx-arm64" ;;
    Linux-x86_64) os="linux-amd64" ;;
    *) echo "nightly: no rclone download for $(uname -s)-$(uname -m); put rclone on PATH" >&2; return 1 ;;
  esac
  rclone_exe="$tool_dir/rclone"
  if [[ ! -x "$rclone_exe" ]]; then
    mkdir -p "$tool_dir"
    curl -fsSL "https://downloads.rclone.org/$ver/rclone-$ver-$os.zip" -o "$tool_dir/rclone.zip"
    unzip -o -q "$tool_dir/rclone.zip" -d "$tool_dir"
    local found
    found="$(find "$tool_dir" -type f -name rclone -perm -u+x | head -n1)"
    [[ -n "$found" ]] || { echo "nightly: rclone not found in the downloaded archive" >&2; return 1; }
    cp "$found" "$rclone_exe"
    chmod +x "$rclone_exe"
  fi
}

# Fails unless the publish variables are set.
nightly_check_publish_env() {
  local name val
  for name in R2_BUCKET UPDATES_BASE_URL; do
    eval "val=\${$name:-}"
    [[ -n "$val" ]] || { echo "nightly: CI variable $name is empty/unset" >&2; return 1; }
  done
}

# Uploads one file to <bucket>/<key>.
nightly_upload() {
  "$rclone_exe" copyto "$1" "r2:$R2_BUCKET/$2" --s3-no-check-bucket
}

# Exports the MACOS_* signing and notary settings from the runner's secrets
# file (MACOS_SECRETS_ENV, else ~/Developer/.env.secrets), as package_dmg.sh
# reads them: KEY=VALUE lines parsed, never sourced, and only these keys.
# Anything already exported wins.
nightly_read_signing_secrets() {
  local file="${MACOS_SECRETS_ENV:-$HOME/Developer/.env.secrets}" line key value
  [[ -f "$file" ]] || { echo "nightly: no signing secrets at $file"; return 0; }
  echo "nightly: reading signing credentials from $file"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    line="${line#export }"
    key="${line%%=*}"
    value="${line#*=}"
    [[ "$key" == "$line" ]] && continue
    key="${key%"${key##*[![:space:]]}"}"
    value="${value#"${value%%[![:space:]]*}"}"
    if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then
      value="${value:1:${#value}-2}"
    fi
    case "$key" in
      MACOS_CODESIGN_IDENTITY|MACOS_NOTARY_KEYCHAIN_PROFILE|\
      MACOS_NOTARY_KEY|MACOS_NOTARY_KEY_ID|MACOS_NOTARY_ISSUER|\
      MACOS_NOTARY_APPLE_ID|MACOS_NOTARY_PASSWORD|MACOS_NOTARY_TEAM_ID)
        [[ -n "${!key:-}" ]] || export "$key=$value"
        ;;
    esac
  done < "$file"
}
