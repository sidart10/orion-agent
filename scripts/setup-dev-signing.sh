#!/usr/bin/env bash
#
# setup-dev-signing.sh — one-time creation of a STABLE self-signed code-signing
# identity ("Orion Dev") so `tauri dev` builds can be codesigned with a constant
# Designated Requirement. This keeps the macOS Keychain ACL (used by the BYOK
# `keyring` store) valid across rebuilds, so the login-password prompt stops
# recurring and "Always Allow" sticks. See src-tauri/.cargo/config.toml.
#
# Run once:  npm run setup:dev-signing
#
# Idempotent: exits early if the identity already exists. macOS only.
set -euo pipefail

IDENTITY="Orion Dev"
LOGIN_KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "setup-dev-signing: macOS only — nothing to do on $(uname)."
  exit 0
fi

if security find-identity -v -p codesigning 2>/dev/null | grep -q "$IDENTITY"; then
  echo "✓ Code-signing identity '$IDENTITY' already exists. Nothing to do."
  echo "  ('tauri dev' rebuilds will be signed automatically via the cargo runner.)"
  exit 0
fi

echo "Creating a self-signed code-signing identity '$IDENTITY'…"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/orion-dev.cnf" <<'EOF'
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = Orion Dev
[v3]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF

openssl req -x509 -newkey rsa:4096 -nodes \
  -keyout "$TMP/orion-dev.key" \
  -out    "$TMP/orion-dev.crt" \
  -days 3650 -config "$TMP/orion-dev.cnf" -extensions v3

openssl pkcs12 -export \
  -inkey "$TMP/orion-dev.key" -in "$TMP/orion-dev.crt" \
  -name "$IDENTITY" -out "$TMP/orion-dev.p12" -passout pass:orion

# Import into the login keychain; pre-authorize codesign to use the key.
security import "$TMP/orion-dev.p12" \
  -k "$LOGIN_KEYCHAIN" -P orion -T /usr/bin/codesign

echo ""
echo "→ Trusting the certificate for code signing (requires your admin password)…"
sudo security add-trusted-cert -d -r trustRoot \
  -p codeSign -k /Library/Keychains/System.keychain "$TMP/orion-dev.crt"

echo ""
echo "→ Authorizing codesign to use the key without a prompt."
echo "  Enter your macOS LOGIN (keychain) password when asked:"
read -r -s -p "  login keychain password: " KCPW
echo ""
security set-key-partition-list -S apple-tool:,apple:,codesign: \
  -s -k "$KCPW" "$LOGIN_KEYCHAIN" >/dev/null

echo ""
if security find-identity -v -p codesigning | grep -q "$IDENTITY"; then
  echo "✓ Done. '$IDENTITY' is ready."
  echo "  Restart 'npm run tauri:dev'. On the FIRST keychain prompt after this,"
  echo "  click \"Always Allow\" — it will now persist across rebuilds."
else
  echo "✗ Something went wrong — '$IDENTITY' is not listed. Check the output above."
  exit 1
fi
