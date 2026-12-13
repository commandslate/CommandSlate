---
name: macos-signing-setup
description: Set up (or move to a new Mac) the macOS code signing and notarization that the release pipeline uses. Use when the user wants to set up signing or notarization, install a Developer ID certificate, configure the macOS runner, or when a macOS build comes out unsigned, un-notarized, or refused by Gatekeeper.
---

# macOS signing and notarization

A macOS release goes through two trust steps, each with its own secret:

| Step | What it proves | Secret | Where it lives |
| --- | --- | --- | --- |
| **Code signing** | The app comes from TECHAVATE GROUP LIMITED (team `Y2MMWK75RW`) | Developer ID Application certificate + private key | The runner Mac's keychain |
| **Notarization** | Apple scanned it; Gatekeeper opens it without warning | App Store Connect API key (`.p8`) | A file on the runner, named in `~/Developer/.env.secrets` |

Both run in `tool/package_react_macos.sh` (the `react-macos-*` jobs in
`.github/workflows/release.yml`). It reads the secrets file (`nightly_read_signing_secrets` in
`tool/nightly_common.sh`), hands the identity and notary credentials to
electron-builder, which signs with the hardened runtime
(`client/build/entitlements.mac.plist`) and notarizes the app, then signs,
notarizes and staples the DMG itself. It refuses to finish with anything
unsigned or unstapled. electron-updater verifies an update by its Developer
ID signature, so there is no separate update key.

## Rails

- **Never print, log, commit or paste a secret.** No `cat` of the secrets
  file or the `.p8`, and no secret as a command argument (`ps` shows
  arguments). Hand secrets over by file path or on stdin, and check them by
  their effect (`security find-identity`, a test signature), never by echoing
  them.
- Keychain, CI variable and runner changes alter machine and account state.
  Say what you are about to change and get the operator's go-ahead.
- The operator does every step that needs an Apple or GitHub login, or the
  keychain password. You prepare the commands, run the checks and read the
  results.

## What to ask the operator for

Get these before starting. The Apple certificate alone is not enough.

1. **The Developer ID Application identity as a `.p12`**: the certificate
   *with its private key*, plus the `.p12` password. Only needed if the Mac
   doing the build is not the one that created the certificate. A `.cer` on its
   own is useless, because the private key never leaves the Mac that made the
   request. It must be **Developer ID Application**, not "Apple Development",
   "Mac App Distribution" or "Developer ID Installer" (that one signs `.pkg`,
   and we ship a DMG).
2. **An App Store Connect API key for notarization**: the `.p8` file, its
   **Key ID** (10 characters, also in the filename) and the **Issuer ID** (a
   UUID). Created under App Store Connect → Users and Access → Integrations →
   App Store Connect API, with the Developer role or higher. Apple lets you
   download the `.p8` **once**, so ask where it is kept. (Fallbacks the script
   also accepts: a `notarytool` keychain profile, or Apple ID + app-specific
   password + team ID. Prefer the API key: it needs no unlocked login keychain
   and no 2FA.)
3. **The macOS runner's details**: which Mac, and **which user account
   the GitHub Actions runner service runs as** (`actions.runner.*` in `launchctl list`). That decides whose `$HOME`, whose keychain and
   which secrets file the job sees.
4. **The login (or build) keychain password** on the runner, typed by them,
   and how it gets unlocked for unattended builds.
5. **GitHub access**, and confirmation that the repo's `release` environment
   is limited to `v*` tags.

## Setup

### 1. Signing identity (on the runner, as the runner's user)

If the identity is not already there, the operator imports the `.p12`:

```sh
security import /path/to/DeveloperID.p12 -k ~/Library/Keychains/login.keychain-db \
  -T /usr/bin/codesign -T /usr/bin/security
# Lets codesign use the key without a GUI prompt (operator enters the keychain password):
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k <password> \
  ~/Library/Keychains/login.keychain-db
```

Check it:

```sh
security find-identity -v -p codesigning
# expect: "Developer ID Application: TECHAVATE GROUP LIMITED (Y2MMWK75RW)"
```

The Apple intermediate (Developer ID G2 CA) must be trusted too. If
`find-identity` lists the identity as invalid, install it from
https://www.apple.com/certificateauthority/.

### 2. Notarization key and the secrets file

Put the `.p8` somewhere outside every repo, readable only by the runner's user
(for example `~/Developer/keys/AuthKey_<KEYID>.p8`, mode 600). Then the
operator writes `~/Developer/.env.secrets` (mode 600). The script *parses* this
file rather than sourcing it, and honours only `MACOS_*` keys:

```sh
MACOS_CODESIGN_IDENTITY="Developer ID Application: TECHAVATE GROUP LIMITED (Y2MMWK75RW)"
MACOS_NOTARY_KEY=/Users/<runner-user>/Developer/keys/AuthKey_<KEYID>.p8
MACOS_NOTARY_KEY_ID=<KEYID>
MACOS_NOTARY_ISSUER=<issuer-uuid>
```

If the runner service runs as a different account, either put the file in *that*
account's home, or set `MACOS_SECRETS_ENV` to an absolute path in the runner's
environment.

Check the key works without submitting anything:

```sh
xcrun notarytool history --key "$MACOS_NOTARY_KEY" --key-id "$MACOS_NOTARY_KEY_ID" \
  --issuer "$MACOS_NOTARY_ISSUER"
```

Run that from a shell that has loaded the values, not by pasting them in. A
listing (even an empty one) means the key is good. A 401 means a wrong Key ID,
Issuer or key file.

### 3. The runner can sign unattended

`codesign` fails with "User interaction is not allowed" when the keychain is
locked. Before trusting CI, check from a non-interactive shell as the runner's
user (for example over SSH):

```sh
security show-keychain-info ~/Library/Keychains/login.keychain-db   # must not say locked
echo test > /tmp/cs-sign-test && codesign --force --sign "Developer ID Application: TECHAVATE GROUP LIMITED (Y2MMWK75RW)" \
  --options runtime --timestamp /tmp/cs-sign-test && codesign -dv /tmp/cs-sign-test; rm -f /tmp/cs-sign-test
```

`--timestamp` also proves the runner can reach Apple's timestamp server.

## Verify a real build

Run the packager by hand on the runner:

```sh
CI_COMMIT_TAG=v0.1.0-nightly CI_PIPELINE_IID=1 bash tool/package_react_macos.sh
```

The log names the secrets file it read. The script itself verifies the app
(`codesign --verify --deep --strict`, `stapler validate`, `spctl --assess`),
each bundled binary (`cs-engine`, `kokoro-synth`, `whisper-cli`,
`whisper-server`) and the stapled DMG. Then run `tool/smoke_test_react_macos.sh`
to open the packaged app on a scratch home; CI no longer does.

## When something is wrong

| Symptom | Likely cause |
| --- | --- |
| "MACOS_CODESIGN_IDENTITY is not set" in CI | Secrets file not found: wrong `$HOME`/runner account, or `MACOS_SECRETS_ENV` unset |
| "no complete notary credentials" | The secrets file lacks a full set of `MACOS_NOTARY_*` keys |
| "User interaction is not allowed" | Keychain locked, or no `set-key-partition-list` for codesign |
| Notarization "Invalid" | `xcrun notarytool log <id>` with the same credentials; usually an unsigned nested binary, missing hardened runtime or timestamp |
| A bundled binary exits 137 | The hardened runtime killed it; check `client/build/entitlements.mac.plist` |
| Job killed around 60 min | Notarization queue; the workflow's `timeout-minutes` caps the job |
| Environment secrets empty in the job | The job didn't run in the `release` environment (tag not `v*`, or not pushed by the owner) |
