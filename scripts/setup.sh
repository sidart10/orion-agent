#!/usr/bin/env bash
# One-command local setup for Orion Agent (for Productivity)
# Verifies toolchain, installs root + sidecar dependencies, stages Tauri
# bundle resource directories, and optionally configures macOS dev signing.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Orion Agent — Local Setup ==="

# 1. Check Node.js version (requires Node 22+)
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is not installed. Install Node.js 22+ (see .nvmrc) and re-run."
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "ERROR: Node.js 22+ is required (found $(node -v)). Run 'nvm use' if you use nvm."
  exit 1
fi
echo "[ok] Node.js $(node -v)"

# 2. Check Rust / Cargo toolchain
if ! command -v cargo >/dev/null 2>&1; then
  echo "ERROR: Rust / Cargo is not installed. Install via https://rustup.rs and re-run."
  exit 1
fi
echo "[ok] $(cargo --version)"

# 3. Install root + sidecar npm dependencies
echo ""
echo ">>> Installing root dependencies..."
npm ci --legacy-peer-deps

echo ""
echo ">>> Installing Node.js sidecar dependencies..."
npm run install:sidecar:locked

# 4. Stage gitignored Tauri bundle resource directories required by cargo/tauri
echo ""
echo ">>> Staging Tauri bundle resource directories..."
mkdir -p \
  src-tauri/node/lib/node_modules/npm \
  src-tauri/agent-browser \
  src-tauri/sidecar/wasm \
  src-tauri/sidecar/orion-pi-runtime/generated

npm run stage:pi-runtime

# 5. macOS dev signing helper (optional — prevents repeated Keychain prompts)
if [ "$(uname -s)" = "Darwin" ] && [ -x "scripts/setup-dev-signing.sh" ]; then
  echo ""
  echo ">>> Tip (macOS): run 'npm run setup:dev-signing' once to avoid repeated Keychain prompts during dev."
fi

echo ""
echo "=== Setup complete! ==="
echo "Start the desktop app:  npm run tauri:dev"
echo "Build an installer:     npm run tauri:build"
echo "Then open Settings -> AI Accounts to connect Claude/ChatGPT OAuth, BYOK API keys, or Ollama."
