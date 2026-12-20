#!/usr/bin/env bash
set -euo pipefail

VERSION=${1:-}

if [ -z "${VERSION:-}" ]; then
  echo "Usage: $0 <version>"
  echo "Example: $0 0.2.0"
  exit 1
fi

# Validate semver format (basic check)
if ! echo "$VERSION" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.]+)?$'; then
  echo "Error: Version must be semver format (e.g., 0.2.0, 1.0.0-beta.1)"
  exit 1
fi

echo "Bumping version to $VERSION..."

# Portable in-place edit: BSD sed needs `-i ''`, GNU sed rejects it, so write a temp file.
replace_json_version() {
  sed "s/\"version\": \"[^\"]*\"/\"version\": \"$VERSION\"/" "$1" > "$1.tmp" && mv "$1.tmp" "$1"
}

# 1. package.json (root)
replace_json_version package.json

# 2. src-tauri/tauri.conf.json
replace_json_version src-tauri/tauri.conf.json

# 3. src-tauri/Cargo.toml (only the first version = line, in [package])
# macOS sed does not support 0-address ranges, so use awk for first-match replacement
awk -v ver="$VERSION" '/^version = "/ && !done { sub(/^version = ".*"/, "version = \"" ver "\""); done=1 } 1' src-tauri/Cargo.toml > src-tauri/Cargo.toml.tmp && mv src-tauri/Cargo.toml.tmp src-tauri/Cargo.toml

echo "Updated:"
echo "  - package.json"
echo "  - src-tauri/tauri.conf.json"
echo "  - src-tauri/Cargo.toml"
echo ""
echo "Next steps:"
echo "  git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml"
echo "  git commit -m \"release: v$VERSION\""
echo "  git tag v$VERSION"
echo "  git push && git push --tags"
