#!/usr/bin/env bash
# Shared by the macOS release script through react_release_common.sh; sourced,
# not run.

# Exports the MACOS_* signing and notary settings from the runner's secrets
# file (MACOS_SECRETS_ENV, else ~/Developer/.env.secrets), as package_dmg.sh
# reads them: KEY=VALUE lines parsed, never sourced, and only these keys.
# Anything already exported wins.
nightly_read_signing_secrets() {
  local file="${MACOS_SECRETS_ENV:-$HOME/Developer/.env.secrets}" line key value
  [[ -f "$file" ]] || { echo "nightly: no signing secrets at $file"; return 0; }
  echo "nightly: reading signing credentials from $file"
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    line="${line#export }"
    key="${line%%=*}"
    value="${line#*=}"
    [[ "$key" == "$line" ]] && continue
    key="${key%"${key##*[![:space:]]}"}"
    value="${value#"${value%%[![:space:]]*}"}"
    if [[ "$value" == \"*\" || "$value" == \'*\' ]]; then
      value="${value:1:${#value}-2}"
    fi
    case "$key" in
      MACOS_CODESIGN_IDENTITY|MACOS_NOTARY_KEYCHAIN_PROFILE|\
      MACOS_NOTARY_KEY|MACOS_NOTARY_KEY_ID|MACOS_NOTARY_ISSUER|\
      MACOS_NOTARY_APPLE_ID|MACOS_NOTARY_PASSWORD|MACOS_NOTARY_TEAM_ID)
        [[ -n "${!key:-}" ]] || export "$key=$value"
        ;;
    esac
  done < "$file"
}
