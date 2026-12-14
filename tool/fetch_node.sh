#!/usr/bin/env bash
# Puts a pinned Node on PATH for the React client's Linux CI jobs, whose images
# have none (client needs 23.6 or later). Sourced, so the PATH sticks:
#
#   source tool/fetch_node.sh
#
# Kept in .tool/node under the project (the Linux runner keeps .tool/ between
# jobs), and checked against the pinned hash from nodejs.org's SHASUMS256.txt.
# Bumping the version means editing both lines together.
node_ver="v24.22.3"
node_sha256="4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb"

node_dir="${CI_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}/.tool/node-$node_ver"
# The CI image (ci/images/linux.Dockerfile) has this Node on PATH already.
if [[ "$(node --version 2>/dev/null)" == "$node_ver" ]]; then
  node_dir="$(cd "$(dirname "$(command -v node)")/.." && pwd)"
elif [[ ! -x "$node_dir/bin/node" ]]; then
  rm -rf "$node_dir" && mkdir -p "$node_dir"
  curl -fsSL -o "$node_dir.tar.xz" "https://nodejs.org/dist/$node_ver/node-$node_ver-linux-x64.tar.xz"
  echo "$node_sha256  $node_dir.tar.xz" | sha256sum -c --quiet -
  tar -xJf "$node_dir.tar.xz" -C "$node_dir" --strip-components=1
  rm -f "$node_dir.tar.xz"
fi
export PATH="$node_dir/bin:$PATH"
node --version
