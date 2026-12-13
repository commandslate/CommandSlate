#!/usr/bin/env bash
# Installs apt packages in a Linux CI job, riding out a mirror mid-sync.
#
#   bash tool/ci_apt_install.sh <package>...
#
# A mirror that is syncing serves an index whose files have the wrong size
# ("File has unexpected size ... Mirror sync in progress?"), and a minute later
# it is fine. Retrying here, three times, replaces retrying the whole job on
# any script failure, which also re-ran every real failure: three times per
# job, nine for the verify matrix, all queued on one runner.
set -euo pipefail

# security.ubuntu.com is the mirror that most often serves a half-synced
# index; archive.ubuntu.com carries the same -security pocket.
for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do
  if [ -f "$f" ]; then sed -i 's|http://security.ubuntu.com|http://archive.ubuntu.com|g' "$f"; fi
done

export DEBIAN_FRONTEND=noninteractive

# Already there (a prebaked CI image, ci/images/react-linux.Dockerfile): skip
# the index refresh and install, which are most of this step's time.
installed="$(dpkg-query -W -f='${db:Status-Abbrev}\n' "$@" 2>/dev/null | grep -c '^ii' || true)"
if [ "$installed" -eq "$#" ]; then
  echo "apt: all $# packages already installed."
  exit 0
fi

attempt=1
while true; do
  if apt-get update -qq -o Acquire::Retries=3 &&
    apt-get install -y -qq -o Acquire::Retries=3 "$@"; then
    exit 0
  fi
  if [ "$attempt" -ge 3 ]; then
    echo "apt failed $attempt times; giving up." >&2
    exit 1
  fi
  echo "apt failed (attempt $attempt); retrying in 30s..." >&2
  attempt=$((attempt + 1))
  sleep 30
done
