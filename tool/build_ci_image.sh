#!/usr/bin/env bash
# Builds the prebaked image react-linux-package runs in, on the self-hosted
# Linux runner (the runner pulls only missing images, so a local one is used).
#   bash tool/build_ci_image.sh
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
tag="commandslate-ci/react-linux:jammy-1"
docker build --platform linux/amd64 -t "$tag" \
  -f "$repo_root/ci/images/react-linux.Dockerfile" "$repo_root"
echo "Built $tag"
