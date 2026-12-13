#!/usr/bin/env bash
# ============================================================================
#  sign_linux_manifest.sh
# ----------------------------------------------------------------------------
#  Signs a SHA-256 checksum manifest covering the Linux release artifacts,
#  using an SSL.com eSigner code-signing credential. Without one it skips,
#  and the build carries on unsigned (unless --required).
#
#  WHY A JAR AND NOT THE .deb ITSELF - read before "improving" this. The
#  eSigner credential is an X.509 Authenticode code-signing certificate whose
#  key lives in SSL.com's HSM, driven through CodeSignTool. CodeSignTool signs
#  Authenticode formats plus JAR and .nupkg (see
#  https://www.ssl.com/guide/esigner-supported-file-types/) - it cannot sign a
#  .deb, and nothing in the Debian ecosystem (dpkg, apt, debsigs) verifies
#  anything but OpenPGP anyway. The nearest thing this credential can produce
#  that a stock Linux box can verify is a SIGNED JAR: jarsigner ships with
#  every JDK, validates the signature and its RFC 3161 timestamp, and shows
#  the same publisher identity as the Windows installer's Authenticode
#  signature. So this script signs a JAR containing SHA256SUMS for the given
#  artifacts.
#
#  WHAT THAT GIVES A LINUX USER, precisely:
#    - jarsigner -verify -strict -verbose -certs <jar>   -> the manifest is
#      intact, signed by this project's publisher certificate, timestamped.
#    - unzip -p <jar> SHA256SUMS | sha256sum -c --ignore-missing
#      -> the downloaded .deb matches the signed manifest byte for byte.
#  WHAT IT DOES NOT GIVE: the .deb itself carries no signature dpkg or apt
#  recognises. This is a verifiable chain back to the publisher identity, not
#  a .deb signature - do not describe it as one.
#
#  Usage:
#      tool/sign_linux_manifest.sh [--required] <artifact> [<artifact>...]
#  The manifest jar is written next to the first artifact as
#  CommandSlate-linux-sha256sums.jar.
#
#  CREDENTIALS COME FROM THE ENVIRONMENT ONLY, first name that is set wins:
#      SSL_COM_USERNAME / ES_USERNAME
#      SSL_COM_PASSWORD / ES_PASSWORD
#      SSL_COM_CREDENTIAL_ID / ES_CREDENTIAL_ID / CREDENTIAL_ID
#      SSL_COM_TOTP_SECRET / ES_TOTP_SECRET
#      SSL_COM_ENVIRONMENT_NAME / ES_ENVIRONMENT_NAME   (PROD default)
#      CODESIGNTOOL_PATH   directory holding CodeSignTool.sh (not auto-
#                          downloaded here - provisioning is the caller's
#                          decision; .gitlab-ci.yml pins and fetches it)
#  Nothing is echoed, logged, or written to a file. Values are passed to
#  CodeSignTool one per argv element, which is its only interface.
#
#  DEGRADES, IT DOES NOT DIE: with credentials or tooling missing it names
#  what is missing (names, never values) and exits 0 so a local packaging run
#  still produces an unsigned .deb. Pass --required where an unsigned release
#  path is unacceptable.
# ============================================================================
set -euo pipefail

note() { echo "[sign-linux] $*"; }

required=false
if [[ "${1:-}" == "--required" ]]; then required=true; shift; fi

if [[ $# -lt 1 ]]; then
  echo "usage: tool/sign_linux_manifest.sh [--required] <artifact> [<artifact>...]" >&2
  exit 2
fi

stop_or_skip() {
  if $required; then
    echo "[sign-linux] Linux manifest signing is REQUIRED but could not run: $*" >&2
    exit 1
  fi
  note "SKIPPING - $*"
  note "No signed checksum manifest will be produced for this build."
  exit 0
}

# ---- Credentials (environment only, SSL_COM_* first, trimmed) --------------
first_env() {
  local v
  for name in "$@"; do
    v="${!name:-}"
    # Trim: a value pasted out of the SSL.com portal often carries stray
    # whitespace, which reaches the API as part of the credential.
    v="$(printf '%s' "$v" | tr -d '[:space:]')"
    if [[ -n "$v" ]]; then printf '%s' "$v"; return 0; fi
  done
  return 1
}

es_username="$(first_env SSL_COM_USERNAME ES_USERNAME || true)"
es_password="$(first_env SSL_COM_PASSWORD ES_PASSWORD || true)"
es_credential_id="$(first_env SSL_COM_CREDENTIAL_ID ES_CREDENTIAL_ID CREDENTIAL_ID || true)"
es_totp_secret="$(first_env SSL_COM_TOTP_SECRET ES_TOTP_SECRET || true)"
es_environment="$(first_env SSL_COM_ENVIRONMENT_NAME ES_ENVIRONMENT_NAME || true)"
es_environment="${es_environment:-PROD}"

missing=()
[[ -n "$es_username" ]]      || missing+=(SSL_COM_USERNAME)
[[ -n "$es_password" ]]      || missing+=(SSL_COM_PASSWORD)
[[ -n "$es_credential_id" ]] || missing+=(SSL_COM_CREDENTIAL_ID)
# Without the TOTP secret CodeSignTool prompts for an OTP on stdin, which in
# any automated context is a hang, not a prompt. Mandatory, same as Windows.
[[ -n "$es_totp_secret" ]]   || missing+=('SSL_COM_TOTP_SECRET (without it CodeSignTool prompts for an OTP and a non-interactive build hangs)')
if [[ ${#missing[@]} -gt 0 ]]; then
  stop_or_skip "missing environment variable(s): $(IFS=', '; echo "${missing[*]}")"
fi

if [[ "$es_environment" != "PROD" && "$es_environment" != "TEST" ]]; then
  echo "[sign-linux] SSL_COM_ENVIRONMENT_NAME must be PROD or TEST, got '$es_environment'" >&2
  exit 1
fi
if [[ "$es_environment" == "TEST" ]]; then
  note 'SSL_COM_ENVIRONMENT_NAME=TEST - sandbox signatures are NOT publicly trusted. Never publish one.'
fi

# ---- Tooling ---------------------------------------------------------------
# CodeSignTool is NOT auto-downloaded here: pulling
# a third-party tool into a build silently is a dependency decision, not a
# script's to make. The CI job pins a version + SHA-256 and points
# CODESIGNTOOL_PATH at it; a dev box installs it once the same way.
tool_dir="${CODESIGNTOOL_PATH:-}"
if [[ -z "$tool_dir" || ! -f "$tool_dir/CodeSignTool.sh" ]]; then
  stop_or_skip 'CodeSignTool.sh not found - set CODESIGNTOOL_PATH to the extracted CodeSignTool folder'
fi
for t in java jar jarsigner javap sha256sum; do
  command -v "$t" >/dev/null 2>&1 || stop_or_skip "'$t' not on PATH (a JDK provides java/jar/jarsigner/javap)"
done

# CODESIGNTOOL NEEDS JAVA 11. Not "11 or newer" - 11.
#
# It compiles against two JDK-internal classes, and a modern JDK has neither:
#   sun.security.util.SignatureFileVerifier   - still present, but java.base
#     stopped exporting it to the unnamed module when Java 16 flipped
#     --illegal-access to deny, so the call raises IllegalAccessError.
#   sun.security.tools.jarsigner.TimestampedSigner - REMOVED outright after 11.
#     No flag brings back a class that is not in the image.
#
# Measured, not assumed (containers, CodeSignTool v1.3.2): both resolve on
# JDK 11 with no flags at all; on JDK 17 the first fails and the second is
# absent from `jimage list` and `javap` alike. An --add-exports gets past the
# first and straight into the second.
#
# Probe for the class rather than testing a version number: it is the actual
# requirement, it costs one javap, and it keeps working if a future JDK
# restores the class or a future CodeSignTool stops needing it.
if ! javap sun.security.tools.jarsigner.TimestampedSigner >/dev/null 2>&1; then
  java_spec="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/.*java.specification.version = //p' | head -n1)"
  stop_or_skip "this JDK (Java ${java_spec:-unknown}) has no sun.security.tools.jarsigner.TimestampedSigner, which CodeSignTool loads while hashing the jar - install a Java 11 JDK and put it first on PATH"
fi

# ---- Build the manifest jar ------------------------------------------------
out_dir="$(cd "$(dirname "$1")" && pwd)"
jar_name="CommandSlate-linux-sha256sums.jar"
jar_path="$out_dir/$jar_name"

work_dir="$(mktemp -d -t sign_linux_manifest.XXXXXX)"
trap 'rm -rf "$work_dir"' EXIT
stage="$work_dir/stage"
mkdir -p "$stage"

# SHA256SUMS carries BARE FILENAMES (hash each file from inside its own
# directory) so `sha256sum -c` works from wherever the user downloaded to.
: > "$stage/SHA256SUMS"
for artifact in "$@"; do
  [[ -f "$artifact" ]] || { echo "[sign-linux] artifact not found: $artifact" >&2; exit 1; }
  ( cd "$(dirname "$artifact")" && sha256sum "$(basename "$artifact")" ) >> "$stage/SHA256SUMS"
done
note "Manifest covers:"
sed 's/^/[sign-linux]   /' "$stage/SHA256SUMS"

cat > "$stage/README.txt" <<'EOF'
CommandSlate Linux release - signed checksum manifest
=====================================================

This JAR is code-signed with the same publisher certificate as the
CommandSlate Windows installer. It is NOT a .deb signature: dpkg and apt do
not verify it. What it gives you is a verifiable chain from the publisher
identity to the exact bytes of the Linux artifacts.

To verify a download (any machine with a JDK):

  1. Verify this manifest's signature, signer and timestamp:
       jarsigner -verify -strict -verbose -certs CommandSlate-linux-sha256sums.jar

  2. Check your downloaded file(s) against the signed checksums, from the
     directory you downloaded them to:
       unzip -p CommandSlate-linux-sha256sums.jar SHA256SUMS | sha256sum -c --ignore-missing
EOF

( cd "$stage" && jar cf "$jar_path" README.txt SHA256SUMS )
note "Built $jar_path"

# ---- Sign ------------------------------------------------------------------
# CodeSignTool resolves conf/code_sign_tool.properties relative to its own
# working directory, so run it from its install folder with absolute paths.
# CODE_SIGN_TOOL_PATH (the tool's own spelling) makes the jar resolution
# explicit as well.
#
# Sign into a scratch directory and move the result back over the original:
# CodeSignTool writes the signed file under the same basename, so the move is
# exact and a failed run leaves the unsigned jar untouched rather than
# half-replaced.
signed_dir="$work_dir/signed"
mkdir -p "$signed_dir"

note "Signing $jar_path with SSL.com eSigner ($es_environment)"
(
  cd "$tool_dir"
  # One credential per argv element; nothing interpolated into a string this
  # script echoes. bash CodeSignTool.sh rather than relying on its exec bit,
  # which the zip does not always preserve.
  CODE_SIGN_TOOL_PATH="$tool_dir" bash "$tool_dir/CodeSignTool.sh" sign \
    "-username=$es_username" \
    "-password=$es_password" \
    "-credential_id=$es_credential_id" \
    "-totp_secret=$es_totp_secret" \
    "-input_file_path=$jar_path" \
    "-output_dir_path=$signed_dir"
)

signed_jar="$signed_dir/$jar_name"
if [[ ! -f "$signed_jar" ]]; then
  echo "[sign-linux] CodeSignTool produced no output file for $jar_path (credentials are not printed; check the tool output above)" >&2
  exit 1
fi
mv -f "$signed_jar" "$jar_path"

# ---- Verify what we just produced ------------------------------------------
# A signing step that is not verified is a signing step that can quietly do
# nothing. -strict turns jarsigner's warnings (bad chain, expired cert,
# unsigned entries) into nonzero exits.
verify_out="$(jarsigner -verify -strict -verbose "$jar_path" 2>&1)" || {
  printf '%s\n' "$verify_out" | sed 's/^/[sign-linux]   /' >&2
  echo "[sign-linux] jarsigner verification FAILED for $jar_path" >&2
  exit 1
}
if ! printf '%s' "$verify_out" | grep -q 'jar verified'; then
  printf '%s\n' "$verify_out" | sed 's/^/[sign-linux]   /' >&2
  echo "[sign-linux] jarsigner did not report 'jar verified' for $jar_path" >&2
  exit 1
fi
# eSigner timestamps server-side (RFC 3161). Without one the signature stops
# validating the day the certificate expires, so its absence is fatal on the
# PROD path.
if printf '%s' "$verify_out" | grep -qi 'do not include a timestamp'; then
  if [[ "$es_environment" == "PROD" ]]; then
    echo "[sign-linux] Signature on $jar_path carries NO TIMESTAMP - it would stop validating when the certificate expires" >&2
    exit 1
  fi
  note 'Warning: no timestamp on the signature (sandbox build).'
fi

note "Signed and verified: $jar_path"
