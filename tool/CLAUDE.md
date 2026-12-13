# tool

Build, release and code-generation scripts. Run them from the repo root.

## Code generation

- `gen_engine_wire.mjs`: writes `client/src/engine/wire.ts` and
  `rust/engine/src/wire.rs` from `protocol/engine-wire.schema.json`.
  `--check` fails when either is out of date. Never edit the two outputs by
  hand.

## Local builds

- `build_engine.sh`: builds cs-engine and copies it to where the app looks.
  In CI it gives the build its id (`CS_ENGINE_BUILD_ID`) from
  `engine_build_id.sh`: a hash of the git trees in
  `rust/engine/build-id-inputs`, the toolchain and the target, none for a
  dirty tree. A local build has no id.
- `build_kokoro_synth.{sh,ps1}`: builds the read-aloud sidecar into
  `assets/kokoro/`.
- `fetch_whisper.{sh,ps1}`: stages the dictation runtime into
  `assets/whisper/<target>/` (built from source on macOS and Linux).
- `build_apple_speech.sh`: builds dictation's Apple Speech helper
  (`swift/apple-speech`) into `assets/apple-speech/` (macOS only).

## Releases (driven by `ci/react.yml`)

- `react_release_common.sh`: sourced by every release script; reads the tag
  and its channel. `nightly_common.sh` is the nightly half of it.
- `package_react_macos.sh`, `package_react_linux.sh`: build and package one
  platform (signing and notarizing on macOS).
- `smoke_test_react_macos.sh`, `verify_react_linux.sh`: start the packaged
  app and fail if it does not stay up.
- `sign_linux_manifest.sh`, `deb_depends.sh`: the Linux manifest signature
  and the `.deb` Depends field.
- `publish_react.sh`: uploads one platform to its channel's update feed.
  Each `latest-*.yml` carries `engineBuildId` (stamped at packaging), and
  the log says "engine unchanged since vX" or "engine changed" against the
  `engine-build-id-<platform>.txt` the last publish left in the feed.

## CI images

- `build_ci_image.sh`: the prebaked Linux packaging image.
- `ci_apt_install.sh`, `fetch_node.sh`: apt packages and a pinned Node for
  Linux jobs.

## Website changelog

- `release_notes.mjs` with the drafts in `release_notes/`: checks the drafts
  and inserts the missing ones into the website's changelog. The
  `publish-changelog` skill covers the steps.
