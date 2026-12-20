#!/usr/bin/env bash
#
# Cargo `runner` wrapper (wired in src-tauri/.cargo/config.toml).
#
# Cargo invokes this with the freshly-built binary as $1 and any program args
# after it. We codesign the binary with the stable "Orion Dev" self-signed
# identity (so the macOS keychain ACL stays valid across `tauri dev` rebuilds),
# then exec it so signals/exit codes pass through to Tauri cleanly.
#
# INERT when the identity is absent (CI, other devs, Linux/Windows): we simply
# exec the binary unsigned. Create the identity once: `npm run setup:dev-signing`.
set -euo pipefail

BIN="$1"; shift || true
DIR="$(cd "$(dirname "$0")" && pwd)"
IDENTITY="Orion Dev"
ENTITLEMENTS="$DIR/Entitlements.plist"

if [[ "$(uname)" == "Darwin" ]] \
  && security find-identity -v -p codesigning 2>/dev/null | grep -q "$IDENTITY"; then
  # --identifier pins the Designated Requirement's identifier to the bundle id so
  # it is byte-identical across rebuilds. No --options runtime in dev (hardened
  # runtime is a release/notarization concern and only restricts the debugger).
  if ! codesign --force \
      --sign "$IDENTITY" \
      --identifier "com.orion.butler" \
      --entitlements "$ENTITLEMENTS" \
      "$BIN" 1>&2; then
    echo "[dev-codesign] WARNING: codesign failed — launching unsigned (keychain may re-prompt)." >&2
  fi
fi

exec "$BIN" "$@"
