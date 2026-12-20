# ADR-006: Tauri 2.0 over Electron

## Status

Accepted

## Date

2026-02-14

## Context

Orion Butler needs a desktop application shell to host the Next.js frontend, manage the Node.js sidecar process, access the local filesystem (PARA at `~/Orion/`), and interact with system-level resources (keyring, SQLite, system info). The two dominant frameworks for web-to-desktop are Electron and Tauri.

## Decision

Use **Tauri 2.0** (v2.9.5) with a Rust backend. The application uses Tauri's capability-based security model (`src-tauri/capabilities/default.json`) to scope filesystem access exclusively to `$HOME/Orion/` and `$HOME/Orion/.orion/`, with explicit allowlists for read, write, create, remove, rename, exists, readdir, mkdir, stat, and watch operations.

Tauri plugins in use:
- `tauri-plugin-sql` (v2) -- SQLite access from frontend
- `tauri-plugin-fs` (v2) -- Filesystem operations with path allowlists
- `tauri-plugin-shell` (v2) -- URL opening restricted to https, http, mailto, and file protocols
- `tauri-plugin-system-info` (v2.0.5) -- RAM/CPU detection for dynamic session limits
- `keyring` (v3.6) -- macOS native keychain for secrets storage

## Consequences

### Positive
- Capability-based security: filesystem access scoped to `$HOME/Orion/` by default, not full disk
- Rust backend enables direct SQLite access, embedding computation (`fastembed` crate), and crypto operations without Node.js
- Smaller binary size than Electron (no bundled Chromium -- uses system webview)
- Lower baseline memory usage (system webview vs bundled Chromium)

### Negative
- WebView rendering inconsistencies across OS versions (unlike Electron's bundled Chromium)
- Smaller ecosystem of plugins compared to Electron
- Rust learning curve for contributors primarily experienced in JavaScript

### Neutral
- Tauri 2.0 includes mobile support (unused for now)
- Shell open restricted to HTTPS/HTTP/mailto/file protocols via capability config

## Alternatives Considered

### Electron
Bundles Chromium (~120MB+), higher baseline memory (~150-300MB), no capability-based security model (full Node.js access by default). Larger binary and resource footprint is undesirable for an always-running desktop assistant.

### Neutralinojs
Lightweight but lacks a Rust backend, plugin ecosystem, and mature IPC for complex operations like sidecar management and SQLite with vector extensions.

## References

- `src-tauri/Cargo.toml` -- Tauri 2.9.5 and plugin dependencies
- `src-tauri/capabilities/default.json` -- Security capability definitions with path allowlists
- `src-tauri/src/commands/` -- Rust command implementations
- `src-tauri/src/sidecar/` -- Sidecar process management in Rust

## Post-decision corrections (verified 2026-11-11)

- "Tauri 2.0 (v2.9.5)" (Decision, References): `src-tauri/Cargo.toml` pins the `tauri` crate to `version = "~2.10"` (`src-tauri/Cargo.lock` records the resolved version) and `package.json` pins `@tauri-apps/api` to a matching 2.10.x; CI checks the pairing with `scripts/check-tauri-pairing.mjs`. The current capability, scope and plugin settings are described in [tauri-security-configuration.md](../architecture/tauri-security-configuration.md).
- "`tauri-plugin-shell` ... URL opening restricted to https, http, mailto, and file" (Decision, Neutral): the shell plugin is not a dependency. `tauri-plugin-opener` replaced it. In `src-tauri/capabilities/default.json`, `opener:allow-open-url` allows `https://**`, `http://**` and `mailto:*` (no `file`), and `opener:allow-open-path` allows `$HOME/**`.
- "Scope filesystem access exclusively to `$HOME/Orion/` and `$HOME/Orion/.orion/`" (Decision, Positive): the `fs:*` permissions in `src-tauri/capabilities/default.json` also list explicit dot-directory paths under `$HOME/Orion/vaults/**`, `$HOME/Library/Application Support/com.orion.butler` (read, exists, read-dir, stat), and `$TEMP/**`, `/tmp/**`, `/private/tmp/**` (read, write, create, exists, read-dir, stat).
- "`keyring` -- macOS native keychain" (Decision): `keyring` is built with both `apple-native` and `windows-native` features (`src-tauri/Cargo.toml`).
- Plugin list (Decision): `src-tauri/src/lib.rs` also registers `tauri-plugin-sentry`, `tauri-plugin-localhost`, `tauri-plugin-updater`, `tauri-plugin-process`, `tauri-plugin-dialog` and `tauri-plugin-os`, plus `tauri-plugin-agent-control` in debug builds only. The authoritative list is the `.plugin(` calls in `src-tauri/src/lib.rs`.
- "PARA at `~/Orion/`" (Context): user data lives in per-user vaults under `~/Orion/vaults/{firebase_uid}/` (`docs/architecture/vault-directory-conventions.md`).
