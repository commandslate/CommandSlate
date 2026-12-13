# Nightlies

A nightly is a signed, notarized preview build of the desktop app
(`client`, Electron over cs-engine), published
to its own channel so it can be installed and tried beside the stable app.

| Tag | Builds | Installs as |
| --- | --- | --- |
| `v<X.Y.Z>-nightly[.<n>]` | macOS and Linux | CommandSlate Nightly.app; an AppImage and a .deb |

It is the preview of the `stable` channel (tag `v<X.Y.Z>-stable`), which
`client/README.md` ("Releasing") covers. Both are versioned by
`client/package.json`, published under
`command-slate/desktop/<channel>/`, and run `.github/workflows/release.yml`.

## Cutting one

1. Commit the change to ship on any branch. Nothing is bumped: the tag
   names the version in `client/package.json`, and the pipeline
   checks it.
2. Tag the commit with an annotated tag; its message is the release notes.
   A second nightly of the same version adds a number: `v0.1.10-nightly.2`.
3. Push the tag. It must match `v*` and be pushed by the owner, or the publish
   jobs don't run in the `release` environment and get no R2 variables.

The stable and nightly rules are anchored with `$`, so a nightly tag never
publishes a stable release, and a stable tag never runs a nightly.

## What keeps a nightly apart from the stable app

- **Its own app id and name** (`ai.commandslate.nightly-react`,
  CommandSlate Nightly), so it installs beside CommandSlate.app.
- **Its own data root.** It is built with `CS_RELEASE_CHANNEL=nightly`
  (`client/src/main/release_channel.ts`, the channel table in
  `src/shared/release_channels.ts`), which starts its bundled cs-engine on
  `commandslate-nightly-react` and keeps Electron's own profile inside it
  (`<data root>/electron`).
- **Its own update feed**, `command-slate/desktop/nightly/`.

Global integrations are still shared with the stable app: the Claude Code,
Codex and Grok configs in your home folder, and anything they register there.

## Versions and updates

The app version is `<X.Y.Z>-nightly.<build>` (`<X.Y.Z>~nightly.<build>` in the
.deb), with the workflow run number (`CI_PIPELINE_IID`) as the build, so a later
nightly of the same version is still an update, and every nightly sorts before
the stable `<X.Y.Z>`. electron-updater reads `latest-mac.yml` or
`latest-linux.yml` from the feed baked into the app. On macOS it installs the
zip, which macOS checks against the Developer ID signature; on Linux it
replaces the AppImage, or installs the .deb with a password prompt, after
checking the sha512 the feed lists.

## Bucket layout

```
command-slate/desktop/nightly/CommandSlate-Nightly-<X.Y.Z>-nightly.<build>-arm64.{dmg,zip}[.blockmap]
command-slate/desktop/nightly/latest-mac.yml
command-slate/desktop/nightly/CommandSlate-Nightly-<X.Y.Z>-nightly.<build>-x86_64.AppImage
command-slate/desktop/nightly/CommandSlate-Nightly-<X.Y.Z>-nightly.<build>-amd64.deb
command-slate/desktop/nightly/latest-linux.yml
```

## Signing

It signs with the runner's Developer ID and notarizes with the same
credentials as the stable release, read from `~/Developer/.env.secrets` on
the runner (`tool/package_react_macos.sh`). Nothing unsigned or unstapled is
published. The pipeline needs Node 23.6 or later on the Mac runner's PATH.

## Checks before publishing

- macOS has no verify job: the package job's codesign, stapler and spctl
  checks stand before publish. `tool/smoke_test_react_macos.sh` launches the
  app from the zip on a scratch home, by hand.
- `react-linux-verify` installs the .deb with apt into clean Ubuntu 22.04,
  24.04 and Debian trixie images, runs its sidecars, and launches it and the
  AppImage until their engine serves (`tool/verify_react_linux.sh`).
- The publish script checks the payload's app id, version, feed and
  signature before uploading, and uploads the pointer last.
