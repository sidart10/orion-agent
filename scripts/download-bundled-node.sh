#!/bin/bash
# Downloads the bundled Node.js runtime (node binary + npm) to src-tauri/node/
# for local production-build testing. In CI, this is handled by the release
# workflow (.github/workflows/release.yml) — keep the two in sync.
#
# npm is bundled at node/lib/node_modules/npm so the in-app one-click CLI install
# (install_npm_tool → resolve_npm) can run npm without requiring system Node.js.
# The "node/" resources mapping in tauri.conf.json ships it. tauri.conf.json also
# maps "node/lib/node_modules/npm/" explicitly, so the Rust build fails if npm was
# not downloaded (see docs/architecture/tauri-resource-bundling.md).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_VERSION="$(tr -d '[:space:]' < "$REPO_ROOT/.nvmrc")"
if [[ ! "$NODE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "ERROR: .nvmrc must contain one exact Node version (received: $NODE_VERSION)" >&2
  exit 1
fi
ARCH=$(uname -m | sed 's/arm64/arm64/;s/x86_64/x64/')
OS=$(uname -s | tr '[:upper:]' '[:lower:]')
PLATFORM="${OS}-${ARCH}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
NODE_DIR="${SCRIPT_DIR}/../src-tauri/node"

mkdir -p "$NODE_DIR/bin" "$NODE_DIR/lib/node_modules"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

ARCHIVE_NAME="node-v${NODE_VERSION}-${PLATFORM}.tar.gz"
ARCHIVE_PATH="$TMP/$ARCHIVE_NAME"
SHASUMS_PATH="$TMP/SHASUMS256.txt"

echo "Downloading Node.js v${NODE_VERSION} (+ npm) for ${PLATFORM}..."
curl --proto '=https' --tlsv1.2 --fail --location \
  "https://nodejs.org/dist/v${NODE_VERSION}/${ARCHIVE_NAME}" -o "$ARCHIVE_PATH"
curl --proto '=https' --tlsv1.2 --fail --location \
  "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" -o "$SHASUMS_PATH"

EXPECTED_SHA="$(awk -v archive="$ARCHIVE_NAME" '$2 == archive { print $1 }' "$SHASUMS_PATH")"
if [[ -z "$EXPECTED_SHA" ]]; then
  echo "ERROR: $ARCHIVE_NAME is absent from Node's official SHASUMS256.txt" >&2
  exit 1
fi
if command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA="$(shasum -a 256 "$ARCHIVE_PATH" | awk '{ print $1 }')"
else
  ACTUAL_SHA="$(sha256sum "$ARCHIVE_PATH" | awk '{ print $1 }')"
fi
if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
  echo "ERROR: Node archive SHA-256 mismatch for $ARCHIVE_NAME" >&2
  exit 1
fi
echo "Verified official SHA-256: $ACTUAL_SHA"

tar xzf "$ARCHIVE_PATH" -C "$TMP" --strip-components=1 \
    "node-v${NODE_VERSION}-${PLATFORM}/bin/node" \
    "node-v${NODE_VERSION}-${PLATFORM}/lib/node_modules/npm"

cp "$TMP/bin/node" "$NODE_DIR/bin/node"
rm -rf "$NODE_DIR/lib/node_modules/npm"
cp -R "$TMP/lib/node_modules/npm" "$NODE_DIR/lib/node_modules/npm"

chmod +x "$NODE_DIR/bin/node"
if [[ "$("$NODE_DIR/bin/node" --version)" != "v${NODE_VERSION}" ]]; then
  echo "ERROR: downloaded Node binary version does not match .nvmrc" >&2
  exit 1
fi
echo "Downloaded: $("$NODE_DIR/bin/node" --version) → $NODE_DIR/bin/node"
echo "Bundled npm: $("$NODE_DIR/bin/node" "$NODE_DIR/lib/node_modules/npm/bin/npm-cli.js" --version) → $NODE_DIR/lib/node_modules/npm"
