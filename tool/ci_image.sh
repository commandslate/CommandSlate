#!/usr/bin/env bash
# The Linux CI image (ci/images/linux.Dockerfile), built on the self-hosted
# runner only when it has not got this version of it yet. Prints
# `image=<tag>` for $GITHUB_OUTPUT; the jobs then run `container: <tag>`,
# which the runner takes from its own images without pulling.
#
#   bash tool/ci_image.sh            (on the runner's host, not in a container)
#
# The tag is a hash of the Dockerfile and the files it copies in, so nothing
# but a change to them builds a new image. The three runners share one Docker,
# so a lock keeps two runs from building the same image at once. Images of
# older versions are removed once a week has passed since they were made.
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
inputs=(ci/images/linux.Dockerfile tool/ci_apt_install.sh tool/fetch_node.sh)
hash="$(cd "$repo_root" && sha256sum "${inputs[@]}" | sha256sum | cut -c1-16)"
repo="commandslate-ci/linux"
tag="$repo:$hash"

# In the runner user's home: container jobs make root's folders under _work.
lock_dir="$HOME/.cache/commandslate-ci"
mkdir -p "$lock_dir"
exec 9>"$lock_dir/image.lock"
flock 9

if docker image inspect "$tag" >/dev/null 2>&1; then
  echo "CI image $tag is here already." >&2
else
  echo "Building CI image $tag." >&2
  ctx="$(mktemp -d)"
  trap 'rm -rf "$ctx"' EXIT
  cp "$repo_root/tool/ci_apt_install.sh" "$repo_root/tool/fetch_node.sh" "$ctx/"
  docker build --platform linux/amd64 -t "$tag" -f "$repo_root/ci/images/linux.Dockerfile" "$ctx" >&2
fi

cutoff="$(date -d '7 days ago' +%s)"
docker image ls "$repo" --format '{{.Tag}} {{.CreatedAt}}' | while read -r t created _; do
  [ "$t" = "$hash" ] && continue
  if [ "$(date -d "$created" +%s)" -lt "$cutoff" ]; then
    docker image rm "$repo:$t" >/dev/null 2>&1 && echo "Removed old CI image $repo:$t." >&2 || true
  fi
done

echo "image=$tag"
