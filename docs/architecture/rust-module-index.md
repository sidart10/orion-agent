> Last verified against code: **2026-11-11**.

# Rust module index

This doc indexes the Rust crate under `src-tauri/src/`: every top-level module, every file under `commands/`, and the doc that covers each one in depth. It also describes the small surfaces that no other doc covers: the access-policy persistence modules, the legacy permission stores, the OSV install gate, the PTY, the audit and diagnostic logs, bug reports, Sentry, the kill-switch check, the capability reader, tool-name validation, the derived activity view and the vault pin files. Read it when you need to find where a Rust behaviour lives. For the commands the webview calls, see [tauri-command-surface.md](tauri-command-surface.md). For process hosting, see [rust-sidecar-layer.md](rust-sidecar-layer.md). For boot and shutdown order, see [app-lifecycle.md](app-lifecycle.md).

## Entry point

`src-tauri/src/main.rs` calls `orion_butler_lib::run()`. `run()` in `src-tauri/src/lib.rs` declares the top-level modules, registers the plugins, manages state, runs `setup`, lists every command in `tauri::generate_handler![...]`, and wires `run_shutdown` to `RunEvent::ExitRequested`, `WindowEvent::Destroyed` and `RunEvent::Exit`. The order of those steps is in [app-lifecycle.md](app-lifecycle.md).

Regenerate the module list from code:

```bash
rg -n "^\s*(pub(\(crate\))? )?mod " src-tauri/src/lib.rs src-tauri/src/commands/mod.rs
find src-tauri/src -name "*.rs" | sort
```

## Top-level modules

Declared at the top of `src-tauri/src/lib.rs`. Visibility matters: a module declared `mod` (not `pub mod`) is private to the crate, so the integration tests under `src-tauri/tests/` cannot reach it.

| Module | Visibility | What it owns | Covered in |
| --- | --- | --- | --- |
| `access_policy` (`access_policy.rs`) | private | Persistence of `tool_access_rules`, the rule snapshot generation hash, the rollout flags | [Access-policy persistence](#access-policy-persistence) below |
| `commands` (`commands/`) | `pub` | Every `#[tauri::command]` except one | [tauri-command-surface.md](tauri-command-surface.md); the table below |
| `unrestricted_consent` (`unrestricted_consent.rs`) | `pub` | Unrestricted-mode consent receipts and the access-mode gate | [Unrestricted consent](#unrestricted-consent) below |
| `path_grants` (`path_grants.rs`) | `pub` | Durable operation-bound path grants (`path_access_grants`) | [Path grants](#path-grants) below |
| `credentials` (`credentials/`) | `pub` | BYOK keychain storage (`vault.rs`), credential source routing (`source.rs`), `credential_audit_log` (`audit.rs`) | [credentials-and-auth.md](credentials-and-auth.md) |
| `db` (`db/`) | `pub` | `DbState`, the rusqlite connection, defensive table creation, database identity and publication | [active-database-authority.md](active-database-authority.md), [migrations-log.md](migrations-log.md) |
| `memory` (`memory/`) | `pub` | Embeddings, indexing, the reindex queue, hybrid search, edges, doctor and audit | [rust-memory-search.md](rust-memory-search.md) |
| `onboarding` (`onboarding/`) | `pub` | `OnboardingState`, the storage struct for the setup wizard | [onboarding.md](onboarding.md) |
| `para` (`para/`) | `pub` | `frontmatter.rs`: the block-aware YAML frontmatter splitter for PARA manifests | [PARA frontmatter splitter](#para-frontmatter-splitter) below; [para-runtime.md](para-runtime.md) |
| `path_security` (`path_security.rs`) | private, glob re-exported from `lib.rs` | Path canonicalization and the dangerous-path blocklist used by the legacy folder-permission commands | [Legacy permission stores](#legacy-permission-stores) below |
| `sidecar` (`sidecar/`) | `pub` | Node host processes: registry, routing, host protocol, the legacy manager, cron and bot services, IPC types and events | [rust-sidecar-layer.md](rust-sidecar-layer.md), [host-protocol.md](host-protocol.md) |
| `state` (`state.rs`) | private | `AppState` | [AppState](#appstate) below |
| `sync` (`sync/`) | `pub` | Mobile pairing, crypto, the Socket.IO client, the RawRecord wire format, incoming-message validation | [desktop-mobile-sync.md](desktop-mobile-sync.md) |
| `vault` (`vault/`) | `pub` | Vault and profile paths, the vault registry, flat-to-vault migration, `ActiveVaultState` | [vault-path-model.md](vault-path-model.md), [vault-directory-conventions.md](vault-directory-conventions.md) |

### Submodules of the larger trees

| Tree | Files | Covered in |
| --- | --- | --- |
| `sidecar/` | `mod.rs`, `types.rs` (`SidecarCommand`, `QueryOptions`), `events.rs` (`SidecarEvent`), `config.rs` (dotenv, resource dir, `get_sdk_auth_config`, credential snapshot, `configure_sidecar_env`), `host_process.rs`, `host_protocol.rs`, `manager.rs` (legacy `SidecarManager`), `cron_service.rs`, `bot_service.rs`, `session_tools.rs`, `registry/` (`mod.rs`, `handle.rs`, `lifecycle.rs`, `routing.rs`, `memory_invoke.rs`, `para_invoke.rs`, `task_invoke.rs`) | [rust-sidecar-layer.md](rust-sidecar-layer.md), [host-protocol.md](host-protocol.md), [ipc-event-reference.md](ipc-event-reference.md), [bot-service.md](bot-service.md), [cron-engine-routing.md](cron-engine-routing.md), [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md) |
| `memory/` | `chunker.rs`, `doctor.rs`, `edges_audit.rs`, `embeddings.rs`, `embeddings_cloud.rs`, `hybrid.rs`, `indexer.rs`, `normalize.rs`, `pdf_rasterizer.rs`, `query_composer.rs`, `reindex_queue.rs`, `schema.rs`, `search.rs`, `session_indexer.rs`, `store.rs` | [rust-memory-search.md](rust-memory-search.md) |
| `sync/` | `auth.rs`, `manager.rs`, `crypto/`, `incoming/`, `protocol/`, `socket/` | [desktop-mobile-sync.md](desktop-mobile-sync.md) |
| `credentials/` | `mod.rs`, `vault.rs`, `source.rs`, `audit.rs` | [credentials-and-auth.md](credentials-and-auth.md) |
| `vault/` | `mod.rs`, `paths.rs`, `registry.rs`, `migration.rs` | [vault-path-model.md](vault-path-model.md) |
| `db/` | `mod.rs` (includes the inline `config` module with `DB_FILENAME`), `active_database_publication.rs` (private) | [active-database-authority.md](active-database-authority.md) |

`sidecar/session_tools.rs` holds `handle_session_list`, `handle_session_history` and `handle_session_context`. They are reached only from `handle_memory_invoke` in `sidecar/registry/memory_invoke.rs`, that is from the sidecar's `invokeMemoryRequest` bridge, not from the webview.

## The commands/ tree

One file per IPC surface. [tauri-command-surface.md](tauri-command-surface.md) owns the module map, registration paths, serde rules and wrapper files. This table adds the doc that covers each surface's behaviour. Count commands per file with:

```bash
rg -c '^\s*#\[tauri::command\]' src-tauri/src --sort path
```

| File | What it owns | Covered in |
| --- | --- | --- |
| `activity.rs` | Read-only activity feed derived from `para_task_runs` and `para_task_comments` | [Activity view](#activity-view) below; [task-runs.md](task-runs.md) |
| `agents.rs` | Agent rows and vault-scoped agent CRUD | [agents-as-first-class-entities.md](agents-as-first-class-entities.md) |
| `anthropic_oauth.rs` | Pass-throughs to the sidecar's Anthropic subscription OAuth | [credentials-and-auth.md](credentials-and-auth.md) |
| `archive.rs` | Archive and restore, auto-archive rules | [para-runtime.md](para-runtime.md) |
| `audit.rs` | JSONL tool-call audit logger, runtime diagnostics log, access-policy diagnostics | [Audit and runtime diagnostics](#audit-and-runtime-diagnostics) below |
| `auth.rs` | Firebase auth state held in Rust memory; the restart-transaction lock | [credentials-and-auth.md](credentials-and-auth.md) |
| `autopilots.rs` | Autopilots, triggers and proposals | [task-runs.md](task-runs.md) |
| `billing.rs` | Worker billing and usage calls | [credits-and-tiers.md](credits-and-tiers.md) |
| `bot.rs` | Telegram and Discord bot config and pairing | [bot-service.md](bot-service.md) |
| `canvas.rs` | `read_file_base64`, `save_canvas_export` | [Canvas file commands](#canvas-file-commands) below; [canvas-panel.md](canvas-panel.md) |
| `canvas_bridge.rs` | OrionBridge `tools.invoke` round-trip | [canvas-bridge.md](canvas-bridge.md) |
| `canvas_capture.rs` | Canvas and screen-region screenshots | [canvas-bridge.md](canvas-bridge.md), [temp-file-conventions.md](temp-file-conventions.md) |
| `capability.rs` | Skill and agent markdown preview, `resolve_prompts_dir` | [Capability reader](#capability-reader) below |
| `chat.rs` | `send_message`, `chat_cancel`, `stop_background_task`, `chat_ready`, `chat_rewind`, Langfuse feedback and dataset commands | [rust-sidecar-layer.md](rust-sidecar-layer.md) |
| `cli_tools.rs` | Managed CLI tool catalog and installs | [OSV install gate](#osv-install-gate) below; [outbound-data-flows.md](outbound-data-flows.md) |
| `codex_oauth.rs` | Pass-throughs to the sidecar's Codex sign-in | [credentials-and-auth.md](credentials-and-auth.md) |
| `config.rs` | Kill-switch and forced-update check | [Kill switch and app config](#kill-switch-and-app-config) below |
| `conversation/` | `crud.rs`, `active_requests.rs`, `project_switch.rs`, `types.rs`, `tests.rs` | [orion-session-tables.md](orion-session-tables.md), [conversation-storage.md](conversation-storage.md) |
| `credentials.rs` | BYOK and connector key commands | [credentials-and-auth.md](credentials-and-auth.md) |
| `cron.rs` | Cron job CRUD and run history | [cron-engine-routing.md](cron-engine-routing.md) |
| `db.rs` | Database health, path and directory | [active-database-authority.md](active-database-authority.md) |
| `design_systems.rs` | Design-system picker and pending queue | [design-systems-architecture.md](design-systems-architecture.md) |
| `device.rs` | Device ID read and reset, reveal-in-Finder | [credentials-and-auth.md](credentials-and-auth.md) |
| `events.rs` | `AuditToolPayload`, the record type the audit logger writes; no commands | [Audit and runtime diagnostics](#audit-and-runtime-diagnostics) below |
| `feedback.rs` | Bug report submission | [Bug reports](#bug-reports) below |
| `library.rs` | Library pins in the vault | [Vault pin files](#vault-pin-files) below |
| `mcp.rs` | Vault `.mcp.json` and per-tool MCP permissions | [mcp-config-pipeline.md](mcp-config-pipeline.md) |
| `mcp_oauth.rs` | Pass-throughs to the MCP OAuth singleton | [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md) |
| `memory.rs` | Memory index, search, edges, graph | [rust-memory-search.md](rust-memory-search.md) |
| `mentions.rs` | Mentions inbox | [task-runs.md](task-runs.md) |
| `ollama.rs` | Local Ollama models and system capability detection | No dedicated doc |
| `onboarding.rs` | Setup wizard commands; emits `onboarding:state-changed` | [onboarding.md](onboarding.md) |
| `openrouter_oauth.rs` | OpenRouter PKCE sign-in | [credentials-and-auth.md](credentials-and-auth.md) |
| `osv.rs` | OSV malware pre-flight; no commands | [OSV install gate](#osv-install-gate) below |
| `para.rs` | PARA filesystem commands | [para-runtime.md](para-runtime.md) |
| `permission.rs` | Tool access rules, path grants, consent, preferences, legacy folder and MCP-server trust tables, permission responses | [Access-policy persistence](#access-policy-persistence) and [Legacy permission stores](#legacy-permission-stores) below |
| `plugins.rs` | Plugin install, update, verify, toggle | [plugins-runtime.md](plugins-runtime.md), [plugin-trust-model.md](plugin-trust-model.md) |
| `pty.rs` | Embedded terminal PTY | [PTY](#pty) below |
| `question.rs` | `respond_to_question`: forwards answers to the conversation's sidecar as `SidecarCommand::QuestionResponse` | This row |
| `sentry.rs` | Sentry DSN and telemetry opt-out for the webview | [Sentry](#sentry) below |
| `session.rs` | Session list, load, create, rename, tag | [orion-session-tables.md](orion-session-tables.md), [session-id-management.md](session-id-management.md) |
| `session_lineage.rs` | Fork and merge of Pi sessions | [sessions-runtime.md](sessions-runtime.md) |
| `sidebar_pins.rs` | Sidebar pins in the vault | [Vault pin files](#vault-pin-files) below |
| `skill.rs` | Skill, agent and hook toggles, user skill CRUD | [skill-authoring.md](skill-authoring.md), [hooks.md](hooks.md) |
| `slash_commands.rs` | Slash-command registry in SQLite | [slash-commands.md](slash-commands.md) |
| `subagent_events.rs` | Subagent-event JSONL read and startup cleanup | [app-lifecycle.md](app-lifecycle.md) |
| `sync.rs` | Wrappers over `SyncManager` | [desktop-mobile-sync.md](desktop-mobile-sync.md) |
| `task.rs` | Task CRUD through `sidecar::registry::task_invoke` | [para-runtime.md](para-runtime.md) |
| `task_comments.rs` | Task comments | [task-runs.md](task-runs.md) |
| `task_runs.rs` | Task runs and transcripts | [task-runs.md](task-runs.md) |
| `tool_validation.rs` | Tool-name validation for skills and agent configs; no commands | [Tool-name validation](#tool-name-validation) below |
| `vault.rs` | Active vault resolution, dirs, stats, migration | [vault-path-model.md](vault-path-model.md) |

The one command defined outside `commands/` is `memory_trigger_reindex` in `src-tauri/src/sidecar/cron_service.rs`.

## AppState

`AppState` in `src-tauri/src/state.rs` is managed in `run()` before `setup` and reached by commands as `State<'_, AppState>`.

| Field | Contents |
| --- | --- |
| `sidecar_registry` | `SidecarRegistry::new(calculate_max_sidecars())`, one Node host per conversation |
| `embedding_service` | `OnceLock<Arc<EmbeddingService>>`, set in `setup` only when the app data directory resolves, `DbState::new` succeeds and `LocalProvider::new` succeeds; otherwise memory runs FTS-only |
| `multimodal_provider` | `RwLock<Option<Arc<GeminiMultimodalProvider>>>`, left `None` at startup |
| `sync_manager` | `SyncManager::new(server_url)`, where `server_url` is `ORION_SERVER_URL` or `http://localhost:3005` |
| `http_client` | Shared `reqwest::Client` with a 15-second timeout |
| `pending_permissions` | Renderer request ID to `PendingPermissionRequest` (conversation, owner request, tool key, project path, resource obligations). `respond_to_permission` reads this record, not renderer text, for durable grants |

## Access-policy persistence

`src-tauri/src/access_policy.rs` is the Rust persistence boundary for `tool_access_rules` (migration 0060). The runtime decision flow that consumes these rows is in `docs/architecture/sdk-sandbox-and-permissions.md` and [ADR-009](../adr/ADR-009-orion-owned-permissions-and-sandbox.md).

| Function | What it does |
| --- | --- |
| `rollout_state` | Returns `AccessPolicyRollout { enabled, force_sandboxed, revision }`. `enabled` reads `ORION_ACCESS_POLICY_ENABLED` (default true), `force_sandboxed` reads `ORION_ACCESS_POLICY_FORCE_SANDBOXED` (default false). When the variable is set, `"1"` or `"true"` (any case) enables and any other value disables; the default applies only when it is unset. `revision` comes from `src-tauri/sidecar/config/access-policy-contract.json`, compiled in with `include_str!`. A malformed contract file panics at the `expect` |
| `compute_rule_generation` | `sha256(JSON(rules) + "\n" + JSON(grants))` as lowercase hex. The sidecar recomputes the same bytes; a mismatch changes the policy identity |
| `validate_tool_key` | Accepts only `builtin::<name>` (name starts with a letter) or `mcp__<server>__<tool>`; anything else returns `Malformed canonical tool identity` |
| `list_rules`, `query_rules` | Read rules; `query_rules` caps the filter at 256 characters, accepts decision `""`, `allow` or `block`, and clamps `limit` to 1..=100 |
| `save_block_rule`, `revoke_rule` | Settings-sourced block upsert and delete |
| `set_global_rule` | Upserts a global `allow` or `block` for one tool, or deletes its global row (`None`). The upsert sets the row `active` with source `settings` and clears `request_id`, whatever state the row had |
| `set_bulk_global_mcp_rules` | For one MCP server, updates the decision of the global rows that already exist for its tools, or deletes them (`None`). It creates no row for a tool that has none. Updated rows become `active` with source `settings`, including rows that were `pending` or `disabled` |
| `load_active_rules` | Active rules for the exact project path plus the global rows, project rows first. `send_message` builds its snapshot from it |
| `ensure_not_actively_blocked` | Fails when an active `block` exists for the tool in the project or global scope. `respond_to_permission` calls it, and the staging and activation functions recheck it inside their transaction |
| `stage_pending_allow`, `activate_pending_allow`, `rollback_request_bound_allow` | A prompt-sourced allow is written `pending` (only over no row or a `disabled` row), then activated, or rolled back by its request ID. A pending row is not part of the runtime snapshot |

`set_tool_permission` and `set_bulk_tool_permissions` in `commands/mcp.rs` map `ask` to `None` and call the two global-rule functions. Global rows use the sentinel project path `__global__` (`GLOBAL_PROJECT_PATH`). `send_message` in `commands/chat.rs` calls `gate_access_mode`, `load_active_rules`, `load_active_grants`, `compute_rule_generation` and `rollout_state`, and sends `RULE_SNAPSHOT_REVISION` with the snapshot.

### Path grants

`src-tauri/src/path_grants.rs` owns `path_access_grants` (migration 0065). A grant allows one canonical resource (a file, or a directory with explicit recursion) for one capability (`read`, `write` or `delete`; none implies another) in one scope (`project` or `global`). `ensure_table` creates the same DDL defensively and is called from `ensure_required_tables` in `src-tauri/src/db/mod.rs`, because `send_message` reads grants on every query.

`derive_grant_target` builds the grant from the pending record's `ResourceObligation`; the renderer only picks `file` (the exact path) or `directory` (its parent, recursive). When the resolved path is itself a directory, both choices produce a recursive grant on that directory. Staging follows `access_policy.rs`: `stage_pending_grants`, then `activate_pending_grants`, or `rollback_request_bound_grants`. `query_grants` and `revoke_grant` back the `query_path_grants` and `revoke_path_grant` commands. Grants are part of `compute_rule_generation`, so committing one changes the policy generation.

### Unrestricted consent

`src-tauri/src/unrestricted_consent.rs` owns `unrestricted_consent_receipts` (migration 0064; `ensure_table` is also called from `ensure_required_tables`). A receipt is keyed by consent version, user identity and the profile database's `instance_id` from `orion_database_identity`.

`gate_access_mode(conn, requested, user_identity)` returns a `ConsentGateDecision`:

| Requested | Condition | Effective | Reason |
| --- | --- | --- | --- |
| anything but `unrestricted` | none | as requested | `NotRequested` |
| `unrestricted` | no identity | `sandboxed` | `IdentityUnavailable` |
| `unrestricted` | current receipt exists | `unrestricted` | `Acknowledged` |
| `unrestricted` | no receipt | `sandboxed` | `ConsentPending` |
| `unrestricted` | receipt read fails | `sandboxed` | `StateUnavailable` |

`acknowledge` refuses without an identity or an empty copy digest, and uses `INSERT OR IGNORE`, so a repeat keeps the first timestamp. `UNRESTRICTED_CONSENT_VERSION` must match the constant of the same name in `src/lib/unrestricted-consent.ts`. Bumping it makes every user consent-pending, so they run Sandboxed until they acknowledge again.

## Legacy permission stores

These stores predate the access-profile model. They are still compiled and still registered as commands.

| Store | Created by | Commands that touch it | Read by the runtime access decision |
| --- | --- | --- | --- |
| `tool_permission_memory` | The boot schema in `src/db/migrations/sql.ts`, `applyMigration0002` in `src/db/migrations/runner.ts`, and `ensure_required_tables` in `db/mod.rs` | None. Migration 0060 copied its `permanent` rows into `tool_access_rules` as `builtin::<name>` rules with state `disabled` | No |
| `mcp_tool_permissions` | `ensure_required_tables` in `db/mod.rs` | None. Migration 0060 copied its `allow` and `block` rows into `tool_access_rules`: global rows and project `block` rows as `active`, project `allow` rows as `disabled` | No |
| `folder_permissions` | The boot schema in `src/db/migrations/sql.ts` and `applyMigration0010` in `src/db/migrations/runner.ts` | `check_folder_permission`, `save_folder_permission`, `get_folder_permissions`, `delete_folder_permission`, `is_broad_folder_path` in `commands/permission.rs` | No |
| `mcp_server_permissions` | The boot schema in `src/db/migrations/sql.ts` | `check_mcp_server_trust`, `set_mcp_server_trust`, `get_mcp_server_permissions`, `delete_mcp_server_permission`, `bulk_approve_mcp_servers` in `commands/permission.rs` | No |

The fourth column was checked with:

```bash
rg -l "folder_permissions|mcp_server_permissions|tool_permission_memory|mcp_tool_permissions" src-tauri/src src-tauri/sidecar
```

Besides `db/mod.rs`, `commands/permission.rs` and the command names in `lib.rs`, the hits are test fixtures in `memory/schema.rs` and `memory/store.rs`, and code comments in `sidecar/events.rs`, `sidecar/registry/routing.rs`, `commands/mcp.rs`, `sdk-runner.mjs` and `engine/external-mcp-manager.mjs`. No sidecar code reads any of the four tables.

Callers today: `saveFolderPermission` (`src/lib/ipc/folderPermission.ts`) is called from `src/components/context/ProjectSelector.tsx` and `src/components/chat/ProjectControl.tsx`, which write a session-scoped `allow` for the chosen project directory. `isBroadFolderPath` is called from `src/components/chat/permission/FolderPermissionOption.tsx`. The MCP-server trust wrappers in `src/lib/ipc/permission.ts` have no caller outside that file.

`path_security.rs` serves only these folder commands. `safe_canonicalize` expands `~`, resolves symlinks for existing paths and normalizes `.` and `..` otherwise (a relative result is an error). `validate_folder_path` rejects the blocklisted system paths (`DANGEROUS_PATHS`, per OS) and their subdirectories, and the home directory itself. `is_broad_path` returns true for `/Users`, `/home` (`C:\Users` on Windows) and any path with 3 or fewer components (4 on Windows). `is_path_within_folder` compares components, so `/Users/foobar` is not inside `/Users/foo`.

Before removing any of these, follow the deletion checklist in AGENTS.md: the commands, the `generate_handler!` entries, the TS wrappers, the Drizzle schemas in `src/db/schema/`, and `ensure_required_tables`.

## OSV install gate

`src-tauri/src/commands/osv.rs` defines no commands. `osv_preflight(ecosystem, name, version)` queries OSV for confirmed-malware advisories (ids starting `MAL-`) on the exact package version. The npm install path in `commands/cli_tools.rs` resolves the concrete version first, then calls `osv_preflight("npm", package, Some(&version))` before it runs npm.

| Verdict | Install |
| --- | --- |
| `Clean` | Proceeds |
| `Malware { ids, message }` | Blocked; `osv_preflight` returns `Err(message)` and logs `[osv] BLOCKED` |
| `TransportError` (client build, request, non-2xx, parse) | Proceeds; logs `[osv] WARN transport error ... (fail-open)` |

Non-`MAL-` advisories such as CVEs are ignored. Only the npm path calls `osv_preflight`: the Python-package and GitHub-release paths in `install_tool_inner` skip it and instead check the downloaded file against a pinned SHA-256 (`verify_pinned_sha256`). The request times out after 8 seconds. Env: `OSV_ENDPOINT` overrides the query URL (default `https://api.osv.dev/v1/query`); `ORION_OSV_DISABLED=1` skips the check and logs that it did.

## PTY

`src-tauri/src/commands/pty.rs` runs the embedded terminal through `portable_pty`. `PtyState` (a map of `u32` handle to `PtySession`, plus the next ID) is managed in `run()`.

1. `pty_spawn(shell, args, cwd, cols, rows)` refuses when 10 sessions are open. It inherits the app's environment minus `SENSITIVE_VARS`: `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`, `DEVICE_ID`, `ORION_PROXY_URL`. Any other variable in the app's environment reaches the shell.
2. A reader thread emits `pty:data` (`{ id, data }`) for each read, then `pty:exit` (`{ id, exitCode }`) at EOF or read error, and removes the session. `exitCode` is 0 on success, 1 on failure, -1 when the status is not available.
3. `pty_write`, `pty_resize` and `pty_kill` act on one handle; `pty_kill` on an unknown handle succeeds.
4. `run_shutdown` calls `pty_kill_all` after the cron and bot services and before the sidecars.

`pty_spawn` runs the `shell`, `args` and `cwd` it is given without validation, and no PTY command consults the access policy (`tool_access_rules`, path grants or the access mode). The frontend wrapper is `src/lib/terminal/pty-bridge.ts`. Besides the terminal panel, `executeInline` in `src/lib/terminal/inline-executor.ts` uses it to run `<shell> -c <command>` for code blocks run from chat (`src/components/chat/ExecutableCodeBlock.tsx`). The onboarding wizard's `spawn_install_pty` is a separate command in `commands/onboarding.rs`.

## Audit and runtime diagnostics

`src-tauri/src/commands/audit.rs` holds two process-global loggers, both initialised in `setup` from the app data directory.

| Logger | Location | Writers | Readers |
| --- | --- | --- | --- |
| `AuditLogger` | `{app_data}/audit/YYYY-MM-DD.jsonl`, one `AuditToolPayload` (`commands/events.rs`) per line | `log_tool_call`. Nothing outside the module's tests writes to this log; the module comment says it is built ahead of wiring. Check with `rg -n "log_tool_call" src-tauri/src` | None registered as a command |
| `RuntimeDiagnosticLogger` | `{app_data}/runtime-diagnostics/YYYY-MM-DD.jsonl`, pruned after 14 days | `log_tool_surface_mismatch`, called from `sidecar/registry/routing.rs` and `sidecar/manager.rs` | `get_runtime_diagnostics(limit)`: default 100, capped at 500, newest first; empty when the logger was never initialised |

A runtime diagnostic record carries a timestamp, the request ID (truncated to 128 characters), the code `PI_TOOL_SURFACE_MISMATCH` and a sanitized `ToolSurfaceDiagnostic` (at most 32 tool names). The record type's comment states it excludes tool arguments, credentials, vault paths, prompts and model output.

`get_access_policy_diagnostics(conversation_id)` sends `SidecarCommand::AccessPolicyDiagnostics` to that conversation's host and waits 2 seconds for the reply's `diagnostics` field.

This audit log is unrelated to `credential_audit_log` in `src-tauri/src/credentials/audit.rs`.

## Bug reports

`submit_bug_report(payload)` in `src-tauri/src/commands/feedback.rs` POSTs `{ category, description, metadata }` (metadata fields: `appVersion`, `os`, `platform`, `uid`, `sessionId`, `lastErrors`, all optional) to `{base_url}/feedback` with the device ID as the bearer token and in `X-Orion-Device-ID`, with a 10-second timeout. It takes `base_url` and the device ID from `get_sdk_auth_config()` in `sidecar/config.rs`. In direct-API mode it returns `Bug reporting requires proxy mode`. A non-2xx response returns an error that includes the status and body. The caller is `src/components/modals/BugReportModal.tsx`.

## Sentry

Two paths, with different opt-out inputs:

| Path | Opt-out input | Where |
| --- | --- | --- |
| Native crash reporter (`sentry::init` plus `tauri_plugin_sentry::minidump::init`) | `ORION_TELEMETRY_OPT_OUT` only (`1` or `true`) | `run()` in `src-tauri/src/lib.rs` |
| Webview SDK (`src/lib/sentry.ts`) | `get_telemetry_opt_out`: true when `ORION_TELEMETRY_OPT_OUT` is `1` or `true`, when the DB lock fails, when the `telemetry_opt_out` preference cannot be read (missing row included), or when the preference is `true`; any other stored value means opted in | `src-tauri/src/commands/sentry.rs` |

The DSN comes from the Worker `/config` response (`resolve_sentry_dsn` in `lib.rs` with a 2-second timeout at boot, and again in `check_app_config`), else from `SENTRY_DSN`. `set_sentry_dsn` never overwrites a stored DSN with `None`. `get_sentry_dsn` returns the stored value. The crashpad handler subprocess (started with `--handler`) returns from `run()` right after `minidump::init`.

## Kill switch and app config

`check_app_config` in `src-tauri/src/commands/config.rs` GETs `{base_url}/config` with a 5-second timeout and returns `AppConfigStatus` (`kill_switch`, `min_version`, `current_version`, `update_required`, `configured_providers`, `model_catalog`). It fails open: an auth-config error, direct-API mode, an HTTP client build error, a network error, a non-2xx status or a parse error each return `safe_defaults()`, with the kill switch off and no update required. `update_required` is true when `min_version` is set and `CARGO_PKG_VERSION` is lower; versions are compared as `x.y.z` after dropping any `-` or `+` suffix, and a version that does not parse never forces an update. Callers: `src/hooks/useAppConfigGuard.ts` and `src/hooks/useAvailableModels.ts`.

## Capability reader

`resolve_prompts_dir` in `src-tauri/src/commands/capability.rs` finds the bundled `prompts/` directory in this order: the parent of `CARGO_MANIFEST_DIR` (dev), then the Tauri resource dir, then the current working directory. It errors when none exists. `read_capability_content` and `list_capability_tree` use it. `read_capability_content` rejects a slug that is empty, longer than 128 characters, or contains anything but ASCII letters, digits, `-` and `_`, and rejects any `file_path` containing `..`. It does not reject an absolute `file_path`; joined onto a base directory, an absolute path replaces the base. It reads the vault copy first (`<vault>/agents/<slug>/AGENTS.md` for an agent, `<vault>/.orion/skills/<slug>/SKILL.md` for a skill), then the bundled `prompts/` file, then the user and plugin fallbacks, so a vault override shadows the built-in. Without a `file_path`, the bundled agent file it tries is `prompts/agents/<slug>.md`, while the built-in agents are folders (`prompts/agents/<slug>/AGENTS.md`); reach those with a `file_path` such as `<slug>/AGENTS.md`. `design_systems.rs` and `skill.rs` also call `resolve_prompts_dir`. Bundling of `prompts/` is in [tauri-resource-bundling.md](tauri-resource-bundling.md).

## Tool-name validation

`src-tauri/src/commands/tool_validation.rs` compiles in `src/lib/generated/cross-engine-tools.json` (written by `scripts/generate-tools-catalog.mjs`). A tool name resolves only when it is a key in that manifest's `tools` map. Names are normalized first: a trailing `(...)` argument list is stripped, and tokens such as `skill:...` are skipped. Invalid YAML in the frontmatter or `config.yaml` is itself an error.

- `validate_skill_markdown_tools` checks `allowed-tools` in SKILL.md frontmatter; `skill.rs` calls it on create, update, write and customize. It finds the frontmatter only when the file starts with `---\n` (an optional BOM aside), so a SKILL.md with CRLF line endings or no fence passes unchecked.
- `validate_agent_config_tools` checks `tools` in an agent's `config.yaml`; `agents.rs` calls it on create and update.
- Both return `Err` for a name that does not resolve, and for banned names: `mcp__orion__knowledge_search`, any `mcp__orion__`, `mcp__canvas__` or `mcp__orion-tools__` prefix, `recall` and `remember_memory`. The save fails with that message.
- A name whose entry has `piProxyOnly: true` returns a warning, which `log_tool_validation_warnings` prints to stderr.

Regenerating `cross-engine-tools.json` changes what Rust accepts on the next build.

## Activity view

`list_activity(task_id)` in `src-tauri/src/commands/activity.rs` reads `para_task_runs` and `para_task_comments` with a `UNION ALL` and returns `ActivityItem` values tagged by `kind`: `runStarted`, `runCompleted`, `runSummaryComment`, newest first. It never writes. It returns an empty list when either source table is missing. There is no `activity_log` table (dropped in migration 0046).

## Vault pin files

Both pin stores are YAML files in the active vault, with no database index. Both write a temp file in the same directory and rename it.

| Commands | File | Entry | Validation |
| --- | --- | --- | --- |
| `library_list_pins`, `library_set_pin` (`library.rs`) | `<vault>/.orion/library-pins.yaml` | `{ pinType, path, pinnedAt }`; `path` is vault-relative | `pinType` is `folder`, `contact`, `media` or `artifact`; `path` must not be empty, start with `/` or contain `..` |
| `sidebar_list_pins`, `sidebar_set_pin`, `sidebar_reorder_pins` (`sidebar_pins.rs`) | `<vault>/.orion/sidebar-pins.yaml` | `{ kind, id, pinnedAt }`; `id` is the project or session ID | `kind` is `project` or `session`; `id` must not be empty |

Set calls are idempotent and return the full list. `sidebar_reorder_pins` puts the given IDs first in order and appends the rest. A missing file reads as an empty list; a file that fails to parse returns an error.

## Canvas file commands

`read_file_base64(path)` in `src-tauri/src/commands/canvas.rs` reads the given path and returns a `data:` URL with a MIME type from the extension (`application/octet-stream` when unknown). The command itself applies no root check to `path`. `save_canvas_export` writes into `<vault>/Projects/<project_name>` when a project is given, else `<vault>/Inbox`, creating the directory. It replaces typographic dashes and quotes in `file_name` but does not check `file_name` or `project_name` for path separators or `..`. It takes either a base64 `data_url` or `text_content` and errors when both are missing.

## PARA frontmatter splitter

`src-tauri/src/para/frontmatter.rs` provides `split_frontmatter` and `read_manifest`. `split_frontmatter` separates the leading `---` fence from the markdown body so only the fence is parsed as YAML. `read_manifest` parses the fence of an `index.md`, and parses the whole file as YAML when there is no fence (a legacy `_meta.yaml`). Callers today: `commands/para.rs`, `commands/archive.rs`, `sidecar/registry/task_invoke.rs` and `memory/indexer.rs`. Find them with:

```bash
rg -n "para::frontmatter" src-tauri/src
```

`commands/tool_validation.rs` has its own private `split_frontmatter`, which is not this one.

## Changing the crate safely

- A new top-level module goes in the `mod` list at the top of `src-tauri/src/lib.rs`. Add a row to the table above.
- A new command module follows [tauri-command-surface.md](tauri-command-surface.md). Add a row to the `commands/` table here.
- `path_grants` and `unrestricted_consent` keep their DDL in an `ensure_table` function in their own module, and `ensure_required_tables` (`db/mod.rs`) calls it, because Rust reads those tables on every query, possibly before the TS migration runner has run. The TS migration creates the same table. See [../development/migrations.md](../development/migrations.md). Adding another call in `db/mod.rs` is a change to a pinned file (next item).
- `src-tauri/src/db/mod.rs`, `src-tauri/src/db/active_database_publication.rs`, `src-tauri/src/sidecar/events.rs` and `src-tauri/src/sidecar/types.rs` carry SHA-256 pins in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`, checked by `src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs`. Any byte change, comments included, fails that check. See [active-database-authority.md](active-database-authority.md).

## Key files

| Path | What it owns |
| --- | --- |
| `src-tauri/src/main.rs` | Binary entry; calls `run()` |
| `src-tauri/src/lib.rs` | Module declarations, `run()`, `generate_handler!`, `run_shutdown`, Sentry DSN resolution |
| `src-tauri/src/state.rs` | `AppState`, `PendingPermissionRequest` |
| `src-tauri/src/access_policy.rs` | `tool_access_rules` persistence, rule generation, rollout flags |
| `src-tauri/src/path_grants.rs` | `path_access_grants` |
| `src-tauri/src/unrestricted_consent.rs` | Consent receipts and `gate_access_mode` |
| `src-tauri/src/path_security.rs` | Path canonicalization for the legacy folder commands |
| `src-tauri/src/commands/permission.rs` | Permission, consent, preference and legacy trust commands |
| `src-tauri/src/commands/osv.rs` | OSV malware pre-flight |
| `src-tauri/src/commands/pty.rs` | Embedded terminal |
| `src-tauri/src/commands/audit.rs` | Audit and runtime-diagnostic logs |
| `src-tauri/src/commands/tool_validation.rs` | Tool-name validation |
| `src-tauri/src/para/frontmatter.rs` | PARA frontmatter splitter |

## Related docs

- [tauri-command-surface.md](tauri-command-surface.md): command registration, serde rules, wrappers
- [rust-sidecar-layer.md](rust-sidecar-layer.md): sidecar hosting in Rust
- [app-lifecycle.md](app-lifecycle.md): startup and shutdown order
- [rust-memory-search.md](rust-memory-search.md): the `memory/` tree
- [credentials-and-auth.md](credentials-and-auth.md): `credentials/`, auth and OAuth commands
- [active-database-authority.md](active-database-authority.md): `db/`
- [vault-path-model.md](vault-path-model.md): `vault/`
- [ADR-009](../adr/ADR-009-orion-owned-permissions-and-sandbox.md): the permission model the access-policy modules persist
