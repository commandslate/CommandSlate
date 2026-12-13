---
name: release-a-nightly
description: Cut and publish a nightly - a signed preview build of the desktop app (client) on its own channel beside the stable app. Use when the user wants to release, cut, tag or ship a nightly or a nightly build ("release a nightly", "cut a nightly"), or a v<X.Y.Z>-nightly tag. A separate stream from release-a-react-version, which is for stable releases only.
---

# Release a nightly

Nightly is its own release stream beside the stable channel
(`release-a-react-version`):

- **No version bump, no `chore(release)` commit.** The tag ships whatever
  `client/package.json` already says.
- **Any branch.** Tag the commit to ship where it is; it need not be on
  `main`.
- **Its own tag and feed.** A nightly tag runs `.github/workflows/release.yml` for the nightly
  channel and publishes to `command-slate/desktop/nightly/`; the stable feed
  is never written.

`reference.md` beside this file is the full reference: what keeps a nightly apart from
the stable app, the bucket layout, signing.

## The tag

```
v<X.Y.Z>-nightly[.<n>]
```

- `X.Y.Z` must equal `client/package.json`'s `version`
  (`node -p 'require("./client/package.json").version'`), which
  `react_release_init` checks.
- A tag name is used once. For another nightly of the same version add the
  next number: `v0.1.10-nightly`, then `.2`, `.3`. List what exists first:
  `git tag -l 'v<X.Y.Z>-nightly*'`.
- **Annotated** (`git tag -a`). Its message is the release notes: a few plain
  operator-facing lines on what this nightly is for and what to try, not
  commit subjects.
- The build number is the workflow run number (mapped to `CI_PIPELINE_IID`), not part of the
  tag: the app version is `X.Y.Z-nightly.<build>`, so a later nightly is an
  update to an earlier one.

## Steps

1. **Pick the commit.** `git status` must show the change to ship committed:
   the tag ships the commit, never the working tree.
2. **Check the tree:** in `client`,
   `npm ci`, `npm run check`, `npm test`, `CS_RELEASE_CHANNEL=nightly npm run
   build`. On Linux, `CI_COMMIT_TAG=v<X.Y.Z>-nightly CI_PIPELINE_IID=1 bash
   tool/package_react_linux.sh` builds the AppImage and .deb as CI does (it
   needs cargo, clang, cmake, dpkg-dev and Node 23.6+);
   `client/README.md` has the rest.
3. **Write the notes** to a file in the scratch folder.
4. **Create the tag locally:**
   ```
   git tag -a v<X.Y.Z>-nightly[.<n>] -F <notes-file> <commit>
   ```
   Show `git show --stat <tag>` to the user.
5. **Push it yourself** once the checks are green; don't hand the push back
   to the user:
   ```
   git push origin v<X.Y.Z>-nightly[.<n>]
   ```
   Push the tag only; if the tag's commit is not on the remote yet, pushing
   the tag carries it.
6. **Watch the workflow run** (`gh run watch`, `.github/workflows/release.yml`), each platform on its own:
   `react-macos-package` → `-verify` → `-publish`, and
   `react-linux-package` → `-verify` (three clean images) → `-publish`.

   A red verify means nothing was published for that platform. Publish checks
   the payload's app id or package name, version and signature before it
   uploads anything, and uploads the pointer (`latest-mac.yml` or
   `latest-linux.yml`) last.

## Where it lands

```
https://updates.commandslate.ai/command-slate/desktop/nightly/CommandSlate-Nightly-<X.Y.Z>-nightly.<build>-arm64.dmg
https://updates.commandslate.ai/command-slate/desktop/nightly/CommandSlate-Nightly-<X.Y.Z>-nightly.<build>-x86_64.AppImage
https://updates.commandslate.ai/command-slate/desktop/nightly/CommandSlate-Nightly-<X.Y.Z>-nightly.<build>-amd64.deb
```

The publish job's log prints the exact URLs. Installed nightlies pick up the
next one through their own updater.

## When it fails

- **`tag version (...) != client/package.json version (...)`**:
  retag with the version at that commit (next `.<n>`; never move or delete a
  pushed tag).
- **R2 variables empty in publish**: the job didn't run in the `release` environment (the tag must match `v*`, pushed by the owner).
  `v*` tags are; check the tag matches that pattern.
- **`needs Node 23.6 or later`**: the runner's PATH; tell the user, it is
  machine setup.
- **Notarization or signing errors**: the `macos-signing-setup` skill.
