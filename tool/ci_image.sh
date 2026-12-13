#!/usr/bin/env bash
# The Linux CI image (ci/images/linux.Dockerfile), built on the self-hosted
# runner only when it has not got this version of it yet. Prints
# `image=<tag>` for $GITHUB_OUTPUT; the jobs then run `container: <tag>`.
#
# The runner always pulls a job's image, even one Docker already has, so the
# image lives in a registry on this machine only (127.0.0.1:5000, the
# `commandslate-ci-registry` container, started here when it isn't running).
# A pull from it of an image Docker has is a manifest check, a second.
#
#   bash tool/ci_image.sh            (on the runner's host, not in a container)
#
# The tag is a hash of the Dockerfile and the files it copies in, so nothing
# but a change to them builds a new image. The three runners share one Docker,
# so a lock keeps two runs from building the same image at once. Docker's copies of
# older versions go a week after they were made (the registry keeps its own:
# they share most layers, and versions change rarely).
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
inputs=(ci/images/linux.Dockerfile tool/ci_apt_install.sh tool/fetch_node.sh)
hash="$(cd "$repo_root" && sha256sum "${inputs[@]}" | sha256sum | cut -c1-16)"
registry="localhost:5000"
repo="$registry/commandslate-ci/linux"
tag="$repo:$hash"

# In the runner user's home: container jobs make root's folders under _work.
lock_dir="$HOME/.cache/commandslate-ci"
mkdir -p "$lock_dir"
exec 9>"$lock_dir/image.lock"
flock 9

# The registry: kept across reboots by Docker, its images in a named volume.
if [ "$(docker inspect -f '{{.State.Running}}' commandslate-ci-registry 2>/dev/null)" != true ]; then
  docker rm -f commandslate-ci-registry >/dev/null 2>&1 || true
  docker run -d --name commandslate-ci-registry --restart=always \
    -p 127.0.0.1:5000:5000 -v commandslate-ci-registry:/var/lib/registry \
    registry:2 >/dev/null
  for _ in $(seq 30); do curl -fsS "http://127.0.0.1:5000/v2/" >/dev/null 2>&1 && break; sleep 1; done
  echo "Started the CI registry at $registry." >&2
fi

in_registry() {
  curl -fsS -o /dev/null \
    -H "Accept: application/vnd.docker.distribution.manifest.v2+json" \
    -H "Accept: application/vnd.oci.image.manifest.v1+json" \
    -H "Accept: application/vnd.oci.image.index.v1+json" \
    "http://127.0.0.1:5000/v2/commandslate-ci/linux/manifests/$hash"
}

if in_registry; then
  echo "CI image $tag is here already." >&2
else
  if ! docker image inspect "$tag" >/dev/null 2>&1; then
    echo "Building CI image $tag." >&2
    ctx="$(mktemp -d)"
    trap 'rm -rf "$ctx"' EXIT
    cp "$repo_root/tool/ci_apt_install.sh" "$repo_root/tool/fetch_node.sh" "$ctx/"
    docker build --platform linux/amd64 -t "$tag" -f "$repo_root/ci/images/linux.Dockerfile" "$ctx" >&2
  fi
  docker push -q "$tag" >&2
fi

cutoff="$(date -d '7 days ago' +%s)"
docker image ls "$repo" --format '{{.Tag}} {{.CreatedAt}}' | while read -r t created _; do
  [ "$t" = "$hash" ] && continue
  if [ "$(date -d "$created" +%s)" -lt "$cutoff" ]; then
    docker image rm "$repo:$t" >/dev/null 2>&1 && echo "Removed old CI image $repo:$t." >&2 || true
  fi
done

echo "image=$tag"
