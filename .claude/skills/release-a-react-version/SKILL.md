---
name: release-a-react-version
description: Cut and publish a stable release of the React desktop client (client) - a v<X.Y.Z>-stable tag that builds CommandSlate for macOS and Linux on its own stable channel. Use when the user wants to release, cut, tag, ship or publish the React app, the React client, the Electron app, the desktop client, a React stable, or a v<X.Y.Z>-stable tag. Not for a nightly (release-a-nightly).
---

# Release a React version

The desktop app (`client`) has two channels, `stable` and
`nightly`. This skill covers **stable**; the nightly
(`vX.Y.Z-nightly[.<n>]`) is `release-a-nightly`.

`client/README.md` ("Releasing") is the full reference. It covers the
channel table, what ships in the app, signing, and the Linux packaging.

| | React stable |
| --- | --- |
| Tag | `v<X.Y.Z>-stable`, annotated, used once (no `.<n>`) |
| Version | `client/package.json` `version` |
| Installs as | CommandSlate, data root `commandslate` (earlier stables' `commandslate-react` is moved in on first start) |
| Platforms | macOS arm64 (signed, notarized), Linux x64 AppImage and .deb |
| Pipeline | `.github/workflows/release.yml` (GitHub Actions) |
| Feed | `https://updates.commandslate.ai/command-slate/desktop/stable/` |

The stable and nightly rules are anchored with `$`, so neither tag runs the
other's channel.

## The version

- `X.Y.Z` must equal `client/package.json`'s `version`:
  `node -p 'require("./client/package.json").version'`.
  `react_release_init` (`tool/react_release_common.sh`) fails the workflow run on
  a mismatch.
- A stable `X.Y.Z` ships once. An installed app on `X.Y.Z` never takes a
  second `X.Y.Z`, so there's no `.2`. Check the tag is free first:
  `git tag -l 'v*-stable'`. If `v<X.Y.Z>-stable` exists, bump.
- Bump with semver: patch for fixes, minor for features. When the version
  hasn't been released yet (no `v<X.Y.Z>-stable` tag, e.g. the first `0.1.0`),
  ship it as it is, with no bump.
- The nightly installs as a separate app (CommandSlate Nightly) on its
  own feed. A stable release never updates a nightly install, and a nightly
  never updates a stable one.

## Steps

1. **Pick the version** if the user didn't say, without asking: the next patch
   over the last `v*-stable` tag, or the current `package.json` version if it
   has never shipped.
2. **Bump, if needed.** In `client`:
   ```
   npm version <X.Y.Z> --no-git-tag-version
   ```
   This updates `package.json` and `package-lock.json` together. Commit just
   those two: `chore(release): desktop X.Y.Z`. Commit on `main` unless the
   user says otherwise. Never let npm create the tag itself.
3. **Check the tree.** `git status` must be clean, because the tag ships the
   commit, not the working tree. Then:
   ```
   cd client && npm ci && npm run check && npm test
   CS_RELEASE_CHANNEL=stable npm run build
   ```
   Everything must be green. A red check is a regression in the build you
   are about to publish, so stop and fix or report it.
   On Linux x64, also build what CI builds, as an honest local check (it needs
   cargo, clang, cmake, dpkg-dev and Node 23.6+):
   ```
   CI_COMMIT_TAG=v<X.Y.Z>-stable CI_PIPELINE_IID=1 bash tool/package_react_linux.sh
   ```
   On this laptop, start the AppImage with `--no-sandbox` and a scratch data
   root. Tell the user what you ran and what you skipped.
4. **Write the notes** to a file in the scratch folder: a few plain,
   operator-facing lines on what changed since the last `v*-stable`
   (`git log --oneline <last-tag>..HEAD -- client rust/engine`),
   not a list of commit subjects. The tag message is the release notes.
5. **Create the tag locally:**
   ```
   git tag -a v<X.Y.Z>-stable -F <notes-file> <commit>
   ```
   Show the user `git show --stat v<X.Y.Z>-stable`.
6. **Push it yourself** once the checks are green; don't hand the push back
   to the user. Include `main` if step 2 made a commit that isn't on the
   remote (fetch first; other sessions push to `main` too):
   ```
   git push origin main v<X.Y.Z>-stable
   ```
   Only the repository owner's tag push starts the release, and the publish
   jobs read the R2 secrets from the `release` environment, which only `v*`
   tags can use.
7. **Watch the `release` workflow** (`gh run watch`, or the Actions tab).
   Each platform runs on its own:
   - macOS: `react-macos-package` (build, sign, notarize, staple), then
     `react-macos-publish`. There is no verify job.
   - Linux: `react-linux-package` (built on jammy, for the glibc floor), then
     `react-linux-verify` (installs into clean Ubuntu 22.04, 24.04 and Debian
     trixie), then `react-linux-publish`.

   The Linux jobs may fail without failing the release. A red verify means
   nothing was published for that platform. Publish checks the payload's id,
   version and signature, uploads the versioned files, and uploads the
   pointer (`latest-mac.yml`, `latest-linux.yml`) last.

## Where it lands

```
https://updates.commandslate.ai/command-slate/desktop/stable/CommandSlate-<X.Y.Z>-arm64.dmg
https://updates.commandslate.ai/command-slate/desktop/stable/CommandSlate-<X.Y.Z>-x86_64.AppImage
https://updates.commandslate.ai/command-slate/desktop/stable/CommandSlate-<X.Y.Z>-amd64.deb
```

The publish log prints the exact URLs. Installed apps update from this feed
(`client/src/main/updates.ts`): at start, when "Install updates when
CommandSlate starts" is on, and otherwise from the arrow in the title bar.

After a release, offer the `publish-changelog` skill if the site should
mention it.

## When it fails

- **`tag version (...) != client/package.json version (...)`**: the
  tag points at a commit without the bump. If the tag isn't pushed yet,
  delete it locally and retag the right commit. If it is pushed, never move
  or delete it: bump to the next patch and tag again.
- **`'...' is not a desktop release tag`**: the tag isn't `v<X.Y.Z>-stable`.
  Check for a stray `.`, a missing `v` or a `.<n>` suffix.
- **R2 variables empty in publish**: the job didn't run in the `release`
  environment. Check the tag matches `v*` and the push came from the owner.
- **`needs Node 23.6 or later`**: the runner's PATH is wrong. That's machine
  setup, so tell the user.
- **Notarization or signing errors**: use the `macos-signing-setup` skill.
