#!/bin/bash
# Copy selective tree-sitter WASM grammars for production bundling.
#
# The tree-sitter-wasms package is ~49 MB (42 grammars).
# We only need 11 for the outline tool (~18 MB).
#
# Run from: src-tauri/sidecar/
# Requires: npm install (tree-sitter-wasms must be installed)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SIDECAR_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WASM_SRC="$SIDECAR_DIR/node_modules/tree-sitter-wasms/out"
WASM_DST="$SIDECAR_DIR/wasm"

if [ ! -d "$WASM_SRC" ]; then
  echo "ERROR: tree-sitter-wasms not installed. Run 'npm install' in $SIDECAR_DIR first."
  exit 1
fi

mkdir -p "$WASM_DST"

GRAMMARS=(
  typescript
  tsx
  javascript
  python
  rust
  go
  java
  c
  cpp
  c_sharp
  ruby
)

copied=0
for lang in "${GRAMMARS[@]}"; do
  src="$WASM_SRC/tree-sitter-${lang}.wasm"
  dst="$WASM_DST/tree-sitter-${lang}.wasm"
  if [ -f "$src" ]; then
    cp "$src" "$dst"
    copied=$((copied + 1))
  else
    echo "WARNING: Missing grammar: $src"
  fi
done

echo "Copied $copied/${#GRAMMARS[@]} WASM grammars to $WASM_DST"
du -sh "$WASM_DST"
