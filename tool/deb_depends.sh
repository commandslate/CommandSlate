#!/usr/bin/env bash
# Print the Depends: field for the .deb, derived from the built binaries.
#
# Usage: tool/deb_depends.sh [bundle_dir]
#   bundle_dir defaults to build/linux/x64/release/bundle
#
# WHY THIS EXISTS. A hand-typed Depends list misses libraries: a bundled
# library that links one nothing names installs cleanly and then dies on
# launch with "error while loading shared libraries". dpkg-shlibdeps reads the
# actual ELF DT_NEEDED entries and asks dpkg which package owns each one, so it
# is right by construction and stays right.
#
# WHERE IT MUST RUN. On the distro the binaries were BUILT on, with that
# distro's -dev/runtime packages installed - it answers with that dpkg's
# package names, and those differ between releases (trixie says
# libgtk-3-0t64 where jammy says libgtk-3-0). build-linux runs it and saves the
# answer as an artifact; package-linux, which runs in a different image,
# consumes that file rather than recomputing. See package_deb.sh.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bundle_dir="${1:-$repo_root/build/linux/x64/release/bundle}"
# Absolute, because the dpkg-shlibdeps call below runs from a scratch
# directory and every path handed to it has to survive that cd.
bundle_dir="$(cd "$bundle_dir" 2>/dev/null && pwd || echo "$bundle_dir")"

if [[ ! -d "$bundle_dir" ]]; then
  echo "Bundle directory not found: $bundle_dir" >&2
  exit 1
fi
if ! command -v dpkg-shlibdeps >/dev/null 2>&1; then
  echo "dpkg-shlibdeps not found (install dpkg-dev)" >&2
  exit 1
fi

# dpkg-shlibdeps insists on being run from a source tree with debian/control
# and writes its answer into debian/substvars. Neither is anything we keep, so
# give it a throwaway one.
work_dir="$(mktemp -d -t deb_depends.XXXXXX)"
trap 'rm -rf "$work_dir"' EXIT
mkdir -p "$work_dir/debian"
cat > "$work_dir/debian/control" <<'CONTROL'
Source: command-slate

Package: command-slate
Architecture: amd64
Depends: ${shlibs:Depends}
Description: dependency probe only
CONTROL

# Every ELF we ship: the app, the sidecars beside it, and the
# plugin/engine .so files under lib/. `rg` is deliberately included too - it is
# a static musl build and contributes nothing, but excluding files by name is
# how a future addition gets silently missed.
mapfile -t elf_files < <(find "$bundle_dir" -type f -perm -u+x -o -type f -name '*.so*' | sort -u)
analysed=()
for f in "${elf_files[@]}"; do
  # Skip anything that is not actually an ELF (shell wrappers, data files that
  # happen to carry the executable bit).
  if head -c4 "$f" | grep -q $'\x7fELF'; then analysed+=("$f"); fi
done
if [[ ${#analysed[@]} -eq 0 ]]; then
  echo "No ELF binaries found under $bundle_dir" >&2
  exit 1
fi

# -l<bundle lib dir>: our own bundled .so files (libapp.so, the plugin
#   libraries) live there and belong to no package; this is how
#   shlibdeps resolves them instead of erroring.
# --ignore-missing-info: and this is why those private libraries, which carry
#   no shlibs metadata, are a warning rather than a hard failure.
# Warnings go to stderr and are left visible on purpose - "useless dependency"
# lines are upstream link-line noise, not something to hide.
(
  cd "$work_dir"
  dpkg-shlibdeps --ignore-missing-info -l"$bundle_dir/lib" -O "${analysed[@]}"
) | sed -E 's/^shlibs:Depends=//'
