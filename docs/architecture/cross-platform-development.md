> Last verified against code: **2026-11-11**.

# Cross-Platform Development (macOS + Windows)

Orion ships for macOS (Apple silicon) and Windows (x86_64): the release matrix in `.github/workflows/release.yml` builds `aarch64-apple-darwin` on `macos-14` and `x86_64-pc-windows-msvc` on `windows-latest`. Most CI jobs in `.github/workflows/test.yml` run on `ubuntu-latest`, where paths are case-sensitive, and two platform jobs (`pi-project-switch-platform`, `host-process-platform`) add a `windows-latest` leg. Code must behave the same on all three.

## Mandatory Patterns

### JavaScript/Node.js

| Instead of | Use | Why |
|-----------|-----|-----|
| `filePath.split('/').pop()` | `path.basename(filePath)` | `\` is the separator on Windows |
| `filePath.split('/')[0]` | `normalizePath(filePath).split('/')[0]` | Normalize first (`src-tauri/sidecar/lib/paths.mjs`) |
| `process.env.HOME` | `os.homedir()` | `HOME` is usually unset on Windows |
| `pathParts.join(':')` | `pathParts.join(path.delimiter)` | `;` is the PATH separator on Windows |
| `'/tmp'` | `os.tmpdir()` | `/tmp` does not exist on Windows |
| `` `${home}/Orion/` `` | `getOrionHome()` from `lib/paths.mjs`, or `path.join(...)` | String concatenation creates mixed separators and skips the active vault |
| `.startsWith(base)` on raw paths | Normalize both sides (`normalizePath`, or `path.resolve` plus `path.sep`) | Separators and trailing slashes differ |

`isWithinOrion(path)` in `lib/paths.mjs` normalizes separators, but it returns true for anything under `~/Orion/`, including other users' vaults and `~/Orion/.device/`. Use it only as a coarse "is this an Orion path" check, never as a vault or permission boundary. Access decisions go through the permissions layer (`permissions/decide-tool-access.mjs`).

### Rust

| Instead of | Use | Why |
|-----------|-----|-----|
| `format!("{}/{}", dir, file)` | `PathBuf::from(dir).join(file)` | Uses the correct separator |
| `home.join("Library").join("Application Support")` | `dirs::data_dir()` | Returns `%APPDATA%` on Windows |
| `Command::new("open")` | A `#[cfg(target_os)]` branch per platform | `open` is macOS, `explorer` is Windows, `xdg-open` is Linux |
| `PathBuf::from("/tmp")` | `std::env::temp_dir()` | Returns `%TEMP%` on Windows |
| String prefix checks on paths | `Path::starts_with` on canonicalized paths | Compares components, not characters |

### Platform-Specific Code

```rust
// Rust: always use #[cfg] guards
#[cfg(target_os = "macos")]
{ /* macOS-specific */ }

#[cfg(target_os = "windows")]
{ /* Windows-specific */ }

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
{ /* everything else */ }
```

```javascript
// JavaScript: platform check
const isWindows = process.platform === 'win32';
```

## Enforcement

There is no tree-wide lint for these patterns. Two static-analysis specs pin them for a named list of files:

- `tests/unit/sidecar/windows-path-separators.spec.ts` (basename and slug extraction, temp directory use)
- `tests/unit/sidecar/windows-path-migration.spec.ts` (no hardcoded `~/Orion` concatenation, `getOrionHome()` usage, the `lib/paths.mjs` helpers)

When you fix or add a path-sensitive module, add it to one of these specs. To find remaining slash-splitting in sidecar code, run `rg -n "split\(['\"]/['\"]\)" src-tauri/sidecar -g "*.mjs" -g "!node_modules" -g "!**/*.spec.*"`. Not every hit is a bug: splitting a string that was already normalized, or a POSIX-only path, is fine.

## Reference Implementations

- **Rust `#[cfg]` guards:** `src-tauri/src/sidecar/manager.rs` (the Windows-only `verify_git_bash()`), `src-tauri/src/commands/device.rs` (`reveal_in_finder`: `open` / `explorer` / `xdg-open`)
- **Rust `dirs::data_dir()`:** `app_data_dir()` in `src-tauri/src/vault/paths.rs` (`<data_dir>/com.orionagent.app`)
- **Rust path containment:** `path_resolves_within` in `src-tauri/src/sidecar/config.rs` (canonicalize both, then `Path::starts_with`)
- **Rust temp files:** `src-tauri/src/commands/canvas_capture.rs` (`std::env::temp_dir()`)
- **JS platform check:** `src-tauri/sidecar/lib/process-utils.mjs` (`isWindows`; SIGINT instead of SIGTERM on Windows)
- **JS path normalization:** `src-tauri/sidecar/lib/paths.mjs` (`normalizePath`, `getOrionHome`)

## Related docs

- [vault-path-model.md](vault-path-model.md): the vault, profile and app-data paths these helpers resolve
- [tauri-security-configuration.md](tauri-security-configuration.md): scope globs, which match dot-names on Windows but not on macOS or Linux
- [tauri-resource-bundling.md](tauri-resource-bundling.md): per-platform Node and npm layout in the bundle
- [ci-pipeline.md](../development/ci-pipeline.md): which jobs run on `windows-latest`
- [temp-file-conventions.md](temp-file-conventions.md): where temp files go
