#!/usr/bin/env bash
# Provides the whisper.cpp speech-to-text runtime for macOS and Linux by
# BUILDING IT FROM SOURCE, and stages the result into assets/whisper/<target>/
# - the same folder tool/fetch_whisper.ps1 stages the Windows binaries into, so
# the app probes one layout on every platform.
#
#   tool/fetch_whisper.sh                        # host target
#   tool/fetch_whisper.sh --target macos-arm64   # explicit (or linux-x64)
#   tool/fetch_whisper.sh --force                # rebuild even if cached
#
# WHY A BUILD AND NOT A FETCH, DESPITE THE NAME. Every other bundled binary in
# this repo is a pinned release archive verified by SHA-256, and this script is
# named for that family on purpose. But upstream publishes
# prebuilt CLI archives for Windows and Ubuntu ONLY - the sole macOS asset in
# the v1.9.1 release is whisper-v1.9.1-xcframework.zip, which is a LIBRARY for
# linking into a Swift/ObjC target. CommandSlate shells out to `whisper-cli`
# and `whisper-server` as child processes (`client/src/main/voice/whisper.ts`), so an
# xcframework would mean writing and maintaining FFI bindings instead. Building
# the two executables the app already knows how to drive is the smaller change.
#
# THE SUPPLY-CHAIN PIN IS THE COMMIT, NOT AN ARCHIVE HASH. There is no archive
# to hash, so the checkout is pinned to $WHISPER_COMMIT and the resolved HEAD is
# compared against it after fetching; a mismatch fails hard, exactly as a bad
# SHA-256 does in the other fetch scripts. Bumping the version means editing
# $WHISPER_VERSION and $WHISPER_COMMIT together - that edit is the review point.
# (Deliberately not the tag alone: a tag can be moved, a commit id cannot.)
#
# STATIC, AND THAT IS THE WHOLE POINT. BUILD_SHARED_LIBS=OFF plus
# GGML_METAL_EMBED_LIBRARY=ON produce two self-contained executables with no
# libwhisper/libggml dylibs to place beside them and no @rpath to fix up after
# tool/package_dmg.sh copies them into Contents/MacOS. A shared build would
# "work" on the runner and fail on every other Mac, which is the failure this
# script's otool gate below exists to make impossible.
#
# ON LINUX the same static build, CPU only, with two portability switches:
# GGML_NATIVE=OFF so ggml targets a fixed x86-64 baseline (AVX2/FMA/F16C, any
# x86 CPU since 2013) instead of whatever the build machine has, and
# GGML_OPENMP=OFF so nothing links libgomp, which a bare distro or an AppImage
# host need not have. The ldd gate below holds the result to glibc and the
# C++ runtime the app itself already needs. Upstream's Ubuntu archive is not
# used: it links shared libwhisper/libggml and the build machine's CPU flags.
#
# THE MODEL IS NOT BUILT OR FETCHED HERE. ggml-base.en.bin is ~142 MB and is
# downloaded on demand at runtime into the app support directory, the same way
# the Kokoro voice model is - it never enters a DMG.
#
# whisper.cpp is MIT - see THIRD_PARTY_LICENCES.md.
set -euo pipefail

WHISPER_VERSION="v1.9.1"
# https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.1
WHISPER_COMMIT="f049fff95a089aa9969deb009cdd4892b3e74916"
WHISPER_REPO="https://github.com/ggml-org/whisper.cpp.git"

# The executables the app drives. Both, not just the CLI: WhisperService
# prefers `whisper-server` held warm (the model stays loaded between phrases)
# and falls back to `whisper-cli` per call, so shipping only the CLI would
# silently ship the slow path.
STAGED="whisper-cli whisper-server"

# The oldest macOS the binaries must load on: the app's floor
# (MACOSX_DEPLOYMENT_TARGET in macos/Runner.xcodeproj, LSMinimumSystemVersion).
# Without it CMake builds for the macOS the runner happens to run, and the CI
# Mac's 27.2 stamp made dictation dead on every older system (COM-74).
# tool/package_dmg.sh's minimum-macOS check fails the DMG if this drifts above
# the app's floor; keep the two in step.
MIN_MACOS="14.0"

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
asset_root="$repo_root/assets/whisper"
# Under build/ deliberately: GIT_CLEAN_FLAGS keeps build/ out of the pre-job
# `git clean`, so the source tree and the built binaries survive between CI
# runs on this runner and a release that changes nothing here does not pay for
# a rebuild. assets/ IS wiped, which is why the cache is not just the staging
# folder.
cache_root="$repo_root/build/whisper"

host_target() {
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) echo macos-arm64 ;;
    Darwin-x86_64) echo macos-x64 ;;
    Linux-x86_64) echo linux-x64 ;;
    *)
      echo "fetch_whisper: unsupported host $(uname -s)/$(uname -m)." >&2
      echo "  Windows uses tool/fetch_whisper.ps1." >&2
      exit 1
      ;;
  esac
}

targets=()
force=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) targets+=("$2"); shift 2 ;;
    --force) force=1; shift ;;
    *) echo "fetch_whisper: unknown argument '$1'" >&2; exit 1 ;;
  esac
done
if [[ ${#targets[@]} -eq 0 ]]; then
  targets=("$(host_target)")
fi

# Homebrew's bin is not always on a non-login shell's PATH (the GitLab shell
# executor is one such shell), so look there before deciding cmake is missing.
case ":$PATH:" in
  *:/opt/homebrew/bin:*) ;;
  *) [[ -d /opt/homebrew/bin ]] && PATH="/opt/homebrew/bin:$PATH" ;;
esac
export PATH

ensure_cmake() {
  if command -v cmake >/dev/null 2>&1; then
    echo "cmake $(cmake --version | head -1 | awk '{print $3}') found"
    return
  fi
  if ! command -v brew >/dev/null 2>&1; then
    echo "fetch_whisper: cmake is required to build whisper.cpp and neither" >&2
    echo "  cmake nor brew is on PATH. Install cmake on this machine" >&2
    echo "  (https://cmake.org/download/) and re-run." >&2
    exit 1
  fi
  # Idempotent self-provisioning, the same shape as build-macos installing
  # rustup for cargokit when cargo is absent: the mac runner is a long-lived
  # Homebrew-managed machine, and a missing build tool must not be a release
  # that ships without dictation.
  echo "cmake not found; installing it with Homebrew..."
  brew install cmake
  command -v cmake >/dev/null 2>&1 || {
    echo "fetch_whisper: brew install cmake did not put cmake on PATH." >&2
    exit 1
  }
}

# Every Mach-O we ship must link ONLY against what macOS itself provides. A
# reference to /opt/homebrew, /usr/local or an @rpath dylib means the binary
# runs here and dies with a dyld error on the user's Mac - the exact failure
# mode a runner-local build invites, and one no arch gate or signature check
# would notice.
assert_system_only_links() {
  local bin="$1" bad
  bad="$(otool -L "$bin" | tail -n +2 | awk '{print $1}' \
    | grep -v -E '^(/usr/lib/|/System/Library/)' || true)"
  if [[ -n "$bad" ]]; then
    echo "fetch_whisper: $bin links against non-system libraries:" >&2
    printf '  %s\n' $bad >&2
    echo "  The build must be static (BUILD_SHARED_LIBS=OFF); a bundled copy" >&2
    echo "  of this binary would fail to launch on any other Mac." >&2
    exit 1
  fi
}

# Every Mach-O we ship must load on the app's floor. Checked here as well as in
# tool/package_dmg.sh so a bad build fails where it was made, not at packaging.
assert_min_macos() {
  local bin="$1" minos
  minos="$(otool -l "$bin" | awk '/cmd LC_BUILD_VERSION/ { f = 1 } f && $1 == "minos" { print $2; exit }')"
  if [[ "$minos" != "$MIN_MACOS" ]]; then
    echo "fetch_whisper: $bin is built for macOS '${minos:-?}', expected $MIN_MACOS." >&2
    echo "  CMAKE_OSX_DEPLOYMENT_TARGET did not take; dictation would not load" >&2
    echo "  on Macs older than that." >&2
    exit 1
  fi
}

# The Linux twin of assert_system_only_links: only glibc, the dynamic loader
# and the GCC C++ runtime, which every distro the app supports ships. A libwhisper/libggml/libgomp entry means a
# shared or OpenMP build slipped through.
assert_linux_system_only_links() {
  local bin="$1" bad
  bad="$(ldd "$bin" | awk '{print $1}' \
    | grep -v -E '^(linux-vdso\.so|/lib64/ld-linux-x86-64\.so|lib(c|m|dl|rt|pthread|stdc\+\+|gcc_s)\.so)' || true)"
  if [[ -n "$bad" ]]; then
    echo "fetch_whisper: $bin links against libraries a user's system may lack:" >&2
    printf '  %s\n' $bad >&2
    echo "  The build must be static (BUILD_SHARED_LIBS=OFF, GGML_OPENMP=OFF)." >&2
    exit 1
  fi
}

# The binaries must load on the oldest supported distro, so no symbol may need
# a glibc newer than Ubuntu 22.04's 2.35 (the floor in the root CLAUDE.md).
# Fatal only in CI, which packages: a dev box on a newer distro builds for its
# own glibc, and that build is fine for running there.
MAX_GLIBC="2.35"
assert_linux_glibc_floor() {
  local bin="$1" newest
  newest="$(objdump -T "$bin" | grep -o 'GLIBC_[0-9.]*' | sed 's/GLIBC_//' \
    | sort -t. -k1,1n -k2,2n | tail -1)"
  if [[ -n "$newest" ]] && [[ "$(printf '%s\n%s\n' "$newest" "$MAX_GLIBC" \
    | sort -t. -k1,1n -k2,2n | tail -1)" != "$MAX_GLIBC" ]]; then
    echo "fetch_whisper: $bin needs glibc $newest, newer than the $MAX_GLIBC floor." >&2
    echo "  Build on Ubuntu 22.04 (as build-linux does) so it loads everywhere." >&2
    [[ -n "${CI:-}" ]] && exit 1
    echo "  (not CI: keeping it, it runs on this machine)" >&2
  fi
}

arch_for() {
  case "$1" in
    macos-arm64) echo arm64 ;;
    macos-x64) echo x86_64 ;;
    linux-x64) echo x86_64 ;;
    *) echo "fetch_whisper: unknown target '$1'" >&2; exit 1 ;;
  esac
}

for target in "${targets[@]}"; do
  arch="$(arch_for "$target")"
  host_arch="$(uname -m)"
  # No cross-compiling. CMAKE_OSX_ARCHITECTURES would produce an x86_64 build
  # from this host, but it could not be run - and an unrun binary is exactly
  # what the verification below exists to refuse. build-macos is arm64-only
  # anyway (see the ARM64 ONLY note in tool/package_dmg.sh).
  case "$target" in
    macos-*) target_os=Darwin ;;
    linux-*) target_os=Linux ;;
  esac
  if [[ "$arch" != "$host_arch" || "$target_os" != "$(uname -s)" ]]; then
    echo "fetch_whisper: cannot build $target on a $(uname -s)/$host_arch host (no cross-build)." >&2
    exit 1
  fi

  dest="$asset_root/$target"
  # The floor is in the cache key, so a binary built for another floor (every
  # cache from before COM-74 has none) is never reused: changing MIN_MACOS
  # rebuilds on the next run, on the runner too.
  if [[ "$target_os" == Darwin ]]; then
    cache="$cache_root/$WHISPER_VERSION-$target-macos$MIN_MACOS"
  else
    cache="$cache_root/$WHISPER_VERSION-$target-portable"
  fi

  if [[ $force -eq 0 && -x "$cache/whisper-cli" && -x "$cache/whisper-server" ]]; then
    echo "whisper $WHISPER_VERSION already built for $target - reusing $cache"
  else
    ensure_cmake
    src="$cache_root/src"
    if [[ -d "$src/.git" ]]; then
      git -C "$src" fetch --depth 1 origin "$WHISPER_COMMIT" 2>/dev/null \
        || git -C "$src" fetch origin
    else
      rm -rf "$src"
      mkdir -p "$(dirname "$src")"
      git clone --no-checkout --filter=blob:none "$WHISPER_REPO" "$src"
      git -C "$src" fetch --depth 1 origin "$WHISPER_COMMIT"
    fi
    git -C "$src" -c advice.detachedHead=false checkout --force "$WHISPER_COMMIT"
    resolved="$(git -C "$src" rev-parse HEAD)"
    if [[ "$resolved" != "$WHISPER_COMMIT" ]]; then
      echo "fetch_whisper: checkout is at $resolved, expected $WHISPER_COMMIT." >&2
      echo "  Refusing to build an unpinned source tree." >&2
      exit 1
    fi
    echo "whisper.cpp $WHISPER_VERSION pinned at $resolved"

    bdir="$src/build-$target"
    rm -rf "$bdir"
    # CMAKE_POLICY_VERSION_MINIMUM: whisper.cpp v1.9.1 still declares an old
    # cmake_minimum_required, which CMake 4.x refuses outright. Harmless on
    # CMake 3.x, which ignores an already-satisfied floor.
    # MACOSX_DEPLOYMENT_TARGET too, for anything the build compiles outside
    # CMake's own flags (ggml's embedded Metal library is assembled by a
    # custom command).
    common_flags=(
      -DCMAKE_BUILD_TYPE=Release
      -DCMAKE_POLICY_VERSION_MINIMUM=3.5
      -DBUILD_SHARED_LIBS=OFF
      -DWHISPER_BUILD_TESTS=OFF
      -DWHISPER_BUILD_EXAMPLES=ON
      -DWHISPER_BUILD_SERVER=ON
    )
    if [[ "$target_os" == Darwin ]]; then
      MACOSX_DEPLOYMENT_TARGET="$MIN_MACOS" cmake -S "$src" -B "$bdir" \
        "${common_flags[@]}" \
        -DCMAKE_OSX_DEPLOYMENT_TARGET="$MIN_MACOS" \
        -DCMAKE_OSX_ARCHITECTURES="$arch" \
        -DGGML_METAL=ON \
        -DGGML_METAL_EMBED_LIBRARY=ON \
        -DGGML_ACCELERATE=ON
    else
      # -s strips the symbols, which are most of an unstripped static build.
      cmake -S "$src" -B "$bdir" \
        "${common_flags[@]}" \
        -DGGML_NATIVE=OFF \
        -DGGML_OPENMP=OFF \
        -DCMAKE_EXE_LINKER_FLAGS=-s
    fi
    MACOSX_DEPLOYMENT_TARGET="$MIN_MACOS" cmake --build "$bdir" --config Release --parallel \
      --target whisper-cli whisper-server

    mkdir -p "$cache"
    for name in $STAGED; do
      built="$(find "$bdir" -type f -name "$name" -perm -u+x | head -1)"
      if [[ -z "$built" ]]; then
        echo "fetch_whisper: the build produced no $name - upstream's target" >&2
        echo "  layout changed, so the build flags above need revisiting." >&2
        exit 1
      fi
      cp "$built" "$cache/$name"
      chmod +x "$cache/$name"
    done
  fi

  # Verify what we are about to stage, cached or freshly built. Cheap, and the
  # cache is the one input nobody re-reviews.
  for name in $STAGED; do
    if [[ "$target_os" == Darwin ]]; then
      got="$(lipo -archs "$cache/$name")"
      if [[ "$got" != "$arch" ]]; then
        echo "fetch_whisper: $name is '$got', expected exactly '$arch'." >&2
        exit 1
      fi
      assert_system_only_links "$cache/$name"
      assert_min_macos "$cache/$name"
    else
      assert_linux_system_only_links "$cache/$name"
      assert_linux_glibc_floor "$cache/$name"
    fi
  done
  # Functional gate: a binary that cannot even print its usage is not a
  # runtime, and finding that out in the DMG is finding out too late.
  "$cache/whisper-cli" --help >/dev/null 2>&1 || {
    echo "fetch_whisper: whisper-cli --help failed - the build is not runnable." >&2
    exit 1
  }

  mkdir -p "$dest"
  for name in $STAGED; do
    cp "$cache/$name" "$dest/$name"
    chmod +x "$dest/$name"
  done
  bytes="$(cat "$dest"/* | wc -c)"
  echo "staged whisper-cli + whisper-server ($((bytes / 1024 / 1024)) MB) into assets/whisper/$target"
done
