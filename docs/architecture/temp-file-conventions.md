> Last verified against code: **2026-11-11**.

# Temp File Conventions

Where Orion writes files that are not user content, and who cleans them up. The tiers let an audit tell a real leak from a known exception.

## The 4 Tiers

| Tier | Location | When to use | Cleanup requirement | Example |
|------|----------|-------------|---------------------|---------|
| Tier 1 | `{AppData}/{category}/{id}/` | Persistent per-user or per-device state: sessions, DBs, registries, caches | Explicit lifecycle (e.g. conversation delete) or a GC sweep | `pi-sessions/` (kept until the conversation is deleted, see `conversation-storage.md`), `pi-chain-runs/`, `pi-null-agent/`, `profiles/` |
| Tier 2 | `{AppData}/runtime/{type}-{requestId}.{ext}` | Per-query runtime state such as CLI config and media credentials (mode `0o600` when sensitive) | Per-query unlink, plus a one-hour orphan sweep when `query/handler.mjs` loads | `orion-cli-{id}.json`, `orion-media-creds-{id}.json` (`query/build-query-context.mjs`) |
| Tier 3 | `tmpdir()` with an `orion-` prefix | Ephemeral scratch data: plugin clones, CLI stdin staging | A `finally` block or RAII guard in the scope that created it | `orion-plugin-{ts}/` |
| Tier 4 | `mkdtempSync(join(tmpdir(), 'orion-…'))` in tests | Test fixtures and test-local temp dirs | `afterEach(() => rmSync(dir, { recursive: true, force: true }))` | `orion-test-…` and other `orion-` prefixes |

`{AppData}` is `ORION_APP_DATA_DIR`, which Rust sets to `dirs::data_dir()/com.orionagent.app` when it builds the sidecar environment (`populate_sidecar_env_candidate` in `src-tauri/src/sidecar/config.rs`).

The `query/handler.mjs` module-load sweep also removes `orion-cli-*.json` / `orion-media-creds-*.json` files older than one hour from `tmpdir()`, and `orion-pi-runner-test-*` / `orion-phase3-*` directories older than one day (marked `TODO(temp-file-cleanup)` for removal).

Tier 4 is a target, not the observed state: test temp dirs use many prefixes. To see the spread, run `rg -o "mkdtemp(Sync)?\(join\(tmpdir\(\), ['\"][a-z0-9-]+" tests/ | sed -E "s/.*['\"]//" | sort | uniq -c | sort -rn`. Any new test dir should use an `orion-` prefix and an `afterEach` cleanup.

## Vault caches

Some runtime caches live in the vault under `<vault>/.cache/`, outside the four tiers:

| Path | Writer | Pruning | Fallback when `ORION_VAULT_ROOT` is unset |
|------|--------|---------|------------------------------------------|
| `.cache/para-auto-links/` | `getAutoLinkCacheDir()` in `sidecar/hooks/para-context-hook.mjs` | `pruneAutoLinkCache` keeps the 100 most recent conversation files | `tmpdir()/orion-para-auto-links` (same pruning) |
| `.cache/briefing-dedup/` | `getBriefingCacheDir()` in `sidecar/hooks/session-briefing-hook.mjs` | none | `tmpdir()/orion-briefing-dedup` |
| `.cache/memory-enrichment/` | `sidecar/query/memory-enrichment.mjs` (one `{conversationId}.json` per conversation); read by `sidecar/hooks/context/memory-recall.mjs` | none | resolves under `getOrionHome()`: the vault root in the sidecar (`ORION_VAULT_ROOT`), `~/Orion` when unset. The reader in `memory-recall.mjs` runs inside the `para-context-hook.mjs` child and is called with `input.conversationId`, which the hook payload (`engine/pi-hook-adapter.mjs`) does not carry, so the files are written and never read |

These travel with the vault. The seven-day stale sweep in `hooks/lifecycle-hooks.mjs` (`cleanupStaleCacheFiles`) covers `~/.cache/orion/{continuity,session-activity,memory-enrichment}`, not `<vault>/.cache/`. It runs only from `createSessionEndHook`, and no production module imports `lifecycle-hooks.mjs`, so the sweep does not run today. New runtime caches belong in `{AppData}`, not in the vault.

## Decision Tree

```text
Is it user-owned content?            -> vault
App runtime state that may outlive a single function call? -> {AppData}
Truly ephemeral scratch data?        -> tmpdir() + orion-* prefix + guaranteed cleanup
Test fixture?                        -> mkdtempSync(...) + rm in afterEach
```

## Known `tmpdir()` users

Production sidecar code (`rg -n "tmpdir\(\)" src-tauri/sidecar -g "*.mjs" -g "!node_modules" -g "!**/*.spec.*"`):

- `src-tauri/sidecar/plugins/plugin-registry.mjs` — `orion-plugin-{ts}/` clone, removed in a `finally` block.
- `src-tauri/sidecar/ccw/tools/doc-utils.mjs` (`createPromptFile`) — `{prefix}-{ts}-{rand}.txt` CLI stdin staging. The names start with `docs-prompt` (the default) or `ddd-docs-prompt`, not an `orion-` prefix. The callers unlink the file on success and on error (`ccw/tools/generate-module-docs.mjs`, `generate-ddd-docs.mjs`).
- `src-tauri/sidecar/plugins/post-install.mjs` — sets `env.TMPDIR` for child processes; writes nothing itself.
- `src-tauri/sidecar/engine/pi-session-utils.mjs` (`getNullAgentDir`) — `orion-pi-null` only when `ORION_APP_DATA_DIR` is unset at module load; logs a warning.
- `src-tauri/sidecar/engine/orion-runtime-package.mjs` (`resolveHermeticAgentDir`) — the same `orion-pi-null` fallback, without a warning.
- `src-tauri/sidecar/hooks/para-context-hook.mjs`, `hooks/session-briefing-hook.mjs` — the vault-cache fallbacks above.
- `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs`, `src-tauri/sidecar/scripts/pi-installed-live-smoke.mjs` — `mkdtemp` work dirs for release and smoke checks.

Rust: `src-tauri/src/commands/cli_tools.rs` uses `tempfile::tempdir()` (removed on drop).

## Third-Party and Cross-Boundary Exceptions

- Canvas screenshots: `canvas_capture_screenshot` and the macOS-only `canvas_capture_screen_region` (`src-tauri/src/commands/canvas_capture.rs`) write `orion-screenshot-{pid}-{ts}.png` to `std::env::temp_dir()` and return the path. The frontend (`src/lib/canvas/visual-annotation-capture.ts`) invokes both commands and reads the file. `canvas_capture_screen_region` removes the file only when capture fails; neither command nor the caller deletes it after a successful read, so these files stay until the OS clears its temp directory.
- `pi-bash-{hex}.log` files are written into `tmpdir()` by `@earendil-works/pi-coding-agent` (`dist/core/bash-executor.js`). The path is internal to the SDK, so no `orion-` prefix is possible.

## Missing `ORION_APP_DATA_DIR`

Rust sets `ORION_APP_DATA_DIR` in the sidecar environment, so code that needs `{AppData}` should fail loudly when it is missing rather than fall back to `tmpdir()` or the home directory. A fallback turns a deterministic setup failure into a hard-to-trace leak.

Sites that throw: `query/build-query-context.mjs` (it falls back to `UV_CACHE_DIR/..` before throwing), `engine/pi-session-manager.mjs`, `engine/pi-chain-executor.mjs`, `sessions/pi-lineage-bridge.mjs`, `engine/pi-project-switch-state.mjs`, `query/conversation-context.mjs`.

Sites that still fall back: `engine/pi-session-utils.mjs` and `engine/orion-runtime-package.mjs` (to `tmpdir()`), and in Rust `src-tauri/src/sidecar/config.rs` (`populate_sidecar_env_candidate`), `commands/cli_tools.rs` (`get_app_data`) and `commands/vault.rs` (`check_vault_migration_needed`), which use `std::env::temp_dir()` when `dirs::data_dir()` returns nothing.

## Related docs

- [conversation-storage.md](conversation-storage.md) — the `pi-sessions/` lifecycle
- [vault-directory-conventions.md](vault-directory-conventions.md) — what belongs in the vault instead
- [vault-path-model.md](vault-path-model.md) — how `{AppData}`, profile and vault paths are resolved
- [child-process-environment.md](child-process-environment.md) — `ORION_APP_DATA_DIR` and the rest of the sidecar env
- [canvas-bridge.md](canvas-bridge.md) — the screenshot capture that writes to the OS temp directory
