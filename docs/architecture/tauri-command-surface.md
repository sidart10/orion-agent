> Last verified against code: **2026-11-11**.

# Tauri command surface

This doc maps the Rust commands the webview calls with `invoke()`: where they are defined, how they are registered, the naming and serde rules, how errors reach TypeScript, and which TypeScript wrapper in `src/lib/ipc/` fronts each command module. Read it before you add, rename or remove a command. Events that Rust pushes to the webview are covered in [ipc-event-reference.md](ipc-event-reference.md); the stdin/stdout protocol between Rust and the Node sidecar is covered in [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md) and [rust-sidecar-layer.md](rust-sidecar-layer.md).

## Entry point: the invoke handler

Every app-defined command the webview can call is listed in one place (plugin commands are separate, see Plugin commands below): the `tauri::generate_handler![...]` macro passed to `.invoke_handler(...)` in `run()` in `src-tauri/src/lib.rs`. A function that carries `#[tauri::command]` but is not named in that list is not reachable from the webview.

The list names each command by path:

| Path form | When it is used | Example |
| --- | --- | --- |
| `commands::<name>` | The module is re-exported with `pub use <module>::*;` in `src-tauri/src/commands/mod.rs` | `commands::send_message` |
| `commands::<module>::<name>` | Required when the module is declared `pub mod` in `commands/mod.rs` but not glob re-exported (`autopilots`, `archive`, `design_systems`, `onboarding`). Also allowed for a re-exported module: `sidebar_pins` is re-exported and still registered by full path | `commands::autopilots::list_autopilots`, `commands::archive::archive_item`, `commands::sidebar_pins::sidebar_list_pins` |
| `sidecar::<module>::<name>` | The one command defined outside `src-tauri/src/commands/` | `sidecar::cron_service::memory_trigger_reindex` |

`src-tauri/src/commands/conversation/` is a directory module: `conversation/mod.rs` re-exports `crud`, `active_requests` and `project_switch`, and `commands/mod.rs` re-exports `conversation::*`.

### Listing and counting commands

The code is the list. These commands regenerate it.

Every registered command, one per line:

```bash
sed -n '/generate_handler!\[/,/^        \])/p' src-tauri/src/lib.rs | rg -o '^\s+(commands|sidecar)::[a-z_0-9:]+'
```

Command definitions per file:

```bash
rg -c '^\s*#\[tauri::command\]' src-tauri/src --sort path
```

Anchor the pattern at line start. A doc comment in `src-tauri/src/commands/task.rs` contains the text `#[tauri::command]`, so an unanchored count is one higher than the number of commands.

On 2026-11-11 the two sets matched exactly (every defined command is registered and every registered name is defined). Re-run both commands after any change.

## Managed state a command can take

Commands receive shared state through `tauri::State<'_, T>` parameters. `run()` in `src-tauri/src/lib.rs` manages these types:

| State type | Where it is managed | Used by |
| --- | --- | --- |
| `Arc<Mutex<SidecarManager>>` | `.manage(sidecar)` before `setup` | `chat_ready` in `commands/chat.rs` |
| `AppState` (`src-tauri/src/state.rs`) | `.manage(app_state)` before `setup` | Commands that reach the per-conversation `SidecarRegistry`, the embedding service, `SyncManager`, the shared HTTP client or pending permission requests, for example `send_message`, `respond_to_question`, `canvas_bridge_tool_call` |
| `vault::ActiveVaultState` | `.manage(...)` before `setup`, starts as `None` | Vault-scoped commands, for example `library_list_pins`, the vault commands |
| `commands::pty::PtyState` | `.manage(...)` before `setup` | `pty_spawn`, `pty_write`, `pty_resize`, `pty_kill`, and `spawn_install_pty`, `cancel_install_pty` in `commands/onboarding.rs` |
| `DbState` | `app.manage(db_state)` inside `setup`, only when `app.path().app_data_dir()` resolves and `DbState::new` succeeds | Most commands that read or write SQLite from Rust |
| `Arc<Mutex<CronServiceManager>>` | `app.manage(cron_manager)` inside `setup`, only when `app.path().app_data_dir()` resolves | Cron commands and `memory_trigger_reindex` |
| `Arc<Mutex<BotServiceManager>>` | `app.manage(bot_manager)` inside `setup`, same condition | Bot commands |

When `DbState::new` fails, `setup` logs `[DB] rusqlite init deferred`, sends a Sentry warning and does not register `DbState`. There is no fallback registration, so every command that takes `State<'_, DbState>` has no database state for that app run.

Code can also look state up at run time with `try_state::<T>()` on an `AppHandle` instead of taking a `State` parameter. The auth host-restart transition in `commands/auth.rs` (`transition_auth_hosts_under_lock_with_ready_precommit`, reached from `set_firebase_auth` and `clear_firebase_auth`) does this for `AppState`, the `SidecarManager`, the `CronServiceManager` and the `BotServiceManager`, and fails with a `credential restart unavailable: ...` reason before it changes any auth state when one of them is not managed. The caller sees that reason inside a `credential lifecycle unavailable: ...` string. Because the cron and bot managers exist only when `app_data_dir()` resolves, that path fails the same way when it does not.

To see which state types the command modules take, and how often:

```bash
rg -o --no-filename "State<'_,\s*[A-Za-z_:<>]+" src-tauri/src/commands | sort | uniq -c
```

## Naming and serde conventions

| Item | Convention | Where it is set |
| --- | --- | --- |
| Command name | snake_case Rust function name; the webview passes the same string to `invoke` | `#[tauri::command]` on the function. No command in the tree uses attribute arguments such as `rename_all`. |
| Argument keys | The wrapper passes camelCase keys for snake_case Rust parameters | Example: `list_task_comments(task_id, ...)` in `commands/task_comments.rs` is called as `invoke("list_task_comments", { taskId })` in `src/lib/ipc/taskComments.ts` |
| Struct arguments | `#[derive(Deserialize)]` with `#[serde(rename_all = "camelCase")]`; the wrapper nests the object under the parameter name | `cron_add_job(job: AddCronJobInput)` is called as `invoke("cron_add_job", { job })` in `src/lib/ipc/cron.ts`; `switch_conversation_project` and `fork_session` take a single `args` object |
| Return structs | `#[derive(Serialize)]` with `#[serde(rename_all = "camelCase")]` | Every `pub` struct deriving `Serialize` or `Deserialize` under `src-tauri/src/commands/` carries it, except `AuditToolPayload` (`commands/events.rs`, written to the audit log, not returned), `EmbeddingProbeResult` (`commands/memory.rs`, no multi-word fields) and `GithubAsset` (`commands/cli_tools.rs`, parses the GitHub API response) |

The argument structs of `switch_conversation_project` (`SwitchConversationProjectArgs`), `fork_session` (`ForkSessionArgs`) and `merge_sessions` (`MergeSessionsArgs`) also carry `deny_unknown_fields`: an extra key in the `args` object makes the call fail before the command body runs.

A field that a struct serializes in a different case from the TypeScript type is not an error at the boundary. It arrives as `undefined` on the TypeScript side, or fails serde deserialization in Rust for a required field.

## How errors cross the boundary

Almost every command returns `Result<T, E>`. When it returns `Err`, the `invoke()` promise in the webview rejects with the serialized `E`.

| Error type | Commands | What the webview receives |
| --- | --- | --- |
| `String` | All other fallible commands | A string |
| `ProjectSwitchCommandError { code, message, retryable }` (`commands/conversation/project_switch.rs`) | `switch_conversation_project` | A camelCase object. `src/lib/ipc/conversation.ts` turns it into `ProjectSwitchError` or `ProjectSwitchIndeterminateError` |
| `LineageCommandError { code, message, mode, targetSessionId, targetConversationId, retryable }` (`commands/session_lineage.rs`) | `fork_session`, `merge_sessions` | A camelCase object. `src/lib/ipc/session-lineage.ts` accepts it only when its key set and target IDs match the request exactly, and otherwise substitutes `LINEAGE_COMMAND_FAILED`. A code containing `INDETERMINATE` becomes `LineageIndeterminateError` |

The test `raw_tauri_fork_invoke_preserves_exact_success_and_typed_error_schemas` in `commands/session_lineage.rs` builds a mock app with `generate_handler![fork_session]` and asserts both the success body and the exact rejection object.

Three commands cannot fail: `get_sentry_dsn` (returns `Option<String>`), `get_telemetry_opt_out` (returns `bool`), both in `commands/sentry.rs`, and `get_access_policy_rollout` (returns `AccessPolicyRollout`) in `commands/permission.rs`.

String errors carry no structured code; some embed a text prefix, which a caller can only match as a substring. A caller that must branch on the kind of failure needs a typed error like the two above. Many wrappers catch the rejection and rethrow `new Error(...)` with a prefix, for example `listTaskComments` in `src/lib/ipc/taskComments.ts`.

## Module map

One row per module under `src-tauri/src/commands/` that defines commands, plus the one outside it. "Wrapper" is the file under `src/lib/ipc/` that calls the module's commands. Where no wrapper exists, the column names the file that calls `invoke` directly.

| Module | Owns | Representative commands | Wrapper or direct caller |
| --- | --- | --- | --- |
| `activity.rs` | Derived activity view for a task | `list_activity` | `activity.ts` |
| `agents.rs` | Agent rows and vault-scoped agent CRUD | `list_agents`, `create_agent`, `archive_agent` | `agents.ts` |
| `anthropic_oauth.rs` | Pass-throughs to the sidecar's Anthropic subscription OAuth | `anthropic_oauth_login`, `anthropic_oauth_status` | `anthropic-oauth.ts` |
| `archive.rs` | Archive and restore of PARA entities and sessions, auto-archive rules | `archive_item`, `restore_from_archive`, `get_stale_candidates` | `archive.ts` |
| `audit.rs` | Runtime and access-policy diagnostics; also the audit logger initialised in `setup` | `get_runtime_diagnostics`, `get_access_policy_diagnostics` | `access-policy.ts` |
| `auth.rs` | Firebase auth handed from the webview to Rust | `set_firebase_auth`, `clear_firebase_auth` | `auth.ts`; also `src/hooks/useAuth.ts`, `src/lib/firebase/auth.ts`, `src/stores/authStore.ts` |
| `autopilots.rs` | Autopilots, triggers and proposals | `create_autopilot`, `fire_autopilot_now`, `accept_autopilot_proposal` | `autopilots.ts` |
| `billing.rs` | Calls to Worker billing and usage endpoints | `get_usage_summary`, `create_checkout_session` | `billing.ts` |
| `bot.rs` | Telegram and Discord bot config and pairing | `bot_configure_platform`, `bot_confirm_pairing` | `bot.ts` |
| `canvas.rs` | Canvas file reads and exports | `read_file_base64`, `save_canvas_export` | No wrapper. `src/components/canvas/widgets/OrionImage.tsx`, `src/hooks/useImageMarquee.ts`, `src/lib/canvas/visual-annotation*.ts` |
| `canvas_bridge.rs` | Canvas `tools.invoke` round-trip into the sidecar | `canvas_bridge_tool_call` | `canvas-bridge.ts` |
| `canvas_capture.rs` | Canvas and screen-region screenshots to a temp PNG | `canvas_capture_screenshot`, `canvas_capture_screen_region` | No wrapper. `src/lib/canvas/visual-annotation-capture.ts` |
| `capability.rs` | Skill and agent markdown preview | `read_capability_content`, `list_capability_tree` | `capability.ts` |
| `chat.rs` | Sending a message, cancel, background-task stop, feedback | `send_message`, `chat_cancel`, `chat_ready`, `send_feedback` | `chat-commands.ts`, `feedback.ts` |
| `cli_tools.rs` | Managed CLI tool catalog, install, hide and disable | `get_tool_catalog`, `install_tool`, `add_custom_cli_tool` | `cli-tools.ts` |
| `codex_oauth.rs` | Pass-throughs to the sidecar's Codex sign-in | `codex_oauth_login`, `codex_oauth_status` | `codex-oauth.ts` |
| `config.rs` | Kill-switch and forced-update check | `check_app_config` | No wrapper. `src/hooks/useAppConfigGuard.ts`, `src/hooks/useAvailableModels.ts` |
| `conversation/` | Conversation rows, runtime identity, project switch, active-request tracking | `get_or_create_conversation`, `update_runtime_identity`, `switch_conversation_project`, `batch_update_active_requests` | `conversation.ts`, `request-registry.ts` |
| `credentials.rs` | BYOK provider keys and connector keys, audit log, session fallback | `credentials_set`, `credentials_verify`, `connector_credentials_set` | `credentials.ts` |
| `cron.rs` | Cron job CRUD and run history | `cron_add_job`, `cron_run_now`, `cron_list_runs` | `cron.ts` |
| `db.rs` | Database health, path and directory | `db_health_check`, `db_ensure_dir` | No wrapper. `src/db/client.ts` |
| `design_systems.rs` | Design-system picker, defaults and the pending-review queue | `list_design_systems`, `accept_design_system` | `design-systems.ts` |
| `device.rs` | Device ID and reveal-in-Finder | `get_device_id`, `reveal_in_finder` | `device.ts`, `filesystem.ts`; also `src/components/settings/CapabilitiesSection.tsx` |
| `feedback.rs` | Bug report submission to the Worker | `submit_bug_report` | No wrapper. `src/components/modals/BugReportModal.tsx` |
| `library.rs` | Library pins stored in the vault | `library_list_pins`, `library_set_pin` | `library.ts` |
| `mcp.rs` | MCP server config file and per-tool permissions | `list_mcp_servers`, `write_mcp_config_raw`, `set_tool_permission` | `mcp.ts` |
| `mcp_oauth.rs` | Pass-throughs to the sidecar's MCP OAuth singleton | `start_oauth_flow`, `list_oauth_status` | `mcp.ts` |
| `memory.rs` | Memory index, search, edges, graph, dream, entity changes, page versions | `memory_search`, `memory_store`, `memory_graph_snapshot` | `memory.ts`; also `src/lib/memory/askArchive.ts`, `src/lib/memory/graph.ts` |
| `mentions.rs` | Mentions inbox | `list_mentions`, `mark_mention_read` | `mentions.ts` |
| `ollama.rs` | Local Ollama models and system capability detection | `check_ollama_status`, `pull_ollama_model` | `ollama.ts` |
| `onboarding.rs` | Setup wizard state, dependency detection, install PTY, packs | `read_onboarding_state`, `detect_system_deps`, `spawn_install_pty` | `onboarding.ts`; also `src/lib/onboarding/state-api.ts` |
| `openrouter_oauth.rs` | OpenRouter PKCE sign-in | `credentials_openrouter_oauth` | `credentials.ts` |
| `para.rs` | PARA filesystem operations, search, YAML read and write | `para_create_directory`, `sync_para_entity`, `para_search` | `para.ts`; also `src/hooks/useParaSync.ts` and others |
| `permission.rs` | Tool access rules, path grants, Unrestricted consent, preferences, folder and MCP-server trust tables, permission responses | `respond_to_permission`, `save_tool_access_block`, `acknowledge_unrestricted_consent`, `get_preference` | `permission.ts`, `access-policy.ts`, `unrestricted-consent.ts`, `preferences.ts`, `folderPermission.ts` |
| `plugins.rs` | Plugin install, uninstall, update, verify and toggle | `plugin_install_marketplace`, `plugin_verify_integrity` | `plugins.ts` |
| `pty.rs` | Embedded terminal PTY | `pty_spawn`, `pty_write` | No wrapper. `src/lib/terminal/pty-bridge.ts` |
| `question.rs` | Answers to an agent question | `respond_to_question` | `question.ts` |
| `sentry.rs` | Sentry DSN and telemetry opt-out for the webview | `get_sentry_dsn`, `get_telemetry_opt_out` | No wrapper. `src/lib/sentry.ts` |
| `session.rs` | Session list, load, create, rename, tag, project counts | `load_session`, `create_session`, `get_recent_sessions` | `session.ts`, `conversation.ts`; also several hooks and components |
| `session_lineage.rs` | Fork and merge of Pi sessions | `fork_session`, `merge_sessions` | `session-lineage.ts` |
| `sidebar_pins.rs` | Sidebar pins stored in the vault | `sidebar_list_pins`, `sidebar_reorder_pins` | `sidebarPins.ts` |
| `skill.rs` | Skill, agent and hook toggles and manifests, user skill CRUD, companion skills | `toggle_skill`, `create_user_skill`, `install_companion_skill` | `skills.ts`, `mcp.ts` |
| `slash_commands.rs` | Slash-command registry in SQLite | `get_enabled_commands`, `upsert_commands` | `slash-commands.ts`; also `src/lib/para/register-commands.ts` |
| `subagent_events.rs` | Subagent-event JSONL read and cleanup | `read_subagent_events`, `cleanup_stale_subagent_events` | `subagent-events.ts` |
| `sync.rs` | Mobile pairing and sync status, delegating to `SyncManager` | `sync_start_pairing`, `sync_get_status` | `sync.ts` |
| `task.rs` | Task CRUD through `sidecar::registry::task_invoke` handlers | `create_task`, `complete_task` | `task-commands.ts`; also `src/hooks/useTaskExecution.ts` (`generate_task_prompt`) |
| `task_comments.rs` | Task comments | `list_task_comments`, `create_task_comment` | `taskComments.ts` |
| `task_runs.rs` | Task runs and run transcripts | `list_task_runs`, `cancel_task_run` | `taskRuns.ts` |
| `vault.rs` | Active vault resolution, directories, stats and migration | `set_active_vault`, `run_vault_migration` | `vault.ts`; also `src/components/providers/VaultProvider.tsx`, `src/components/auth/VaultMigrationScreen.tsx` |
| `src-tauri/src/sidecar/cron_service.rs` | On-demand reindex request to the cron host | `memory_trigger_reindex` | No caller under `src/` |

Three modules under `src-tauri/src/commands/` define no commands:

| Module | Role |
| --- | --- |
| `events.rs` | `AuditToolPayload`, the record type `audit.rs` writes |
| `osv.rs` | OSV malware pre-flight. `install_npm_tool` in `cli_tools.rs` calls `osv::osv_preflight` before it runs the npm install |
| `tool_validation.rs` | Tool-name validation against `src/lib/generated/cross-engine-tools.json`, used by `skill.rs` and `agents.rs` |

To find every caller of one command, search for the quoted name. Some callers pass the name through a variable or across a line break (`request-registry.ts` calls through `invokeFunc`; `src/lib/memory/askArchive.ts` puts the name on the line after `invoke(`), so a search for `invoke('<name>'` misses them:

```bash
rg -n "['\"]memory_search['\"]" src
```

### Registered commands with no caller under src/

On 2026-11-11 a search for each quoted name found no caller under `src/` for `chat_rewind`, `get_runtime_diagnostics`, `save_canvas_export`, `db_get_path`, `update_active_request`, `get_schema_version`, `create_session_programmatically`, `para_move_directory`, `para_is_known_external_path`, `memory_trigger_reindex`, and a number of `memory.rs` commands (for example `memory_status` and `memory_dream_prune`). Some of these names are also served to the sidecar through the separate bridge described below. Check a name with the search above before you remove it.

`memory_trigger_reindex` sends `{"type": "memoryReindex"}` to the cron host through `send_memory_reindex` in `src-tauri/src/sidecar/cron_service.rs`. The module comment in `src-tauri/src/memory/reindex_queue.rs` states that `cron-service.mjs` has no `memoryReindex` handler, and a search of `src-tauri/sidecar` finds none.

### Files under src/lib/ipc that call no command

These files hold types, listeners or helpers and contain no `invoke` call:

```bash
rg --files-without-match "invoke\(|invoke<" src/lib/ipc --glob "*.ts" --max-depth 1
```

On 2026-11-11 they were `chat-subscription.ts`, `chat-types.ts`, `chat.ts` (barrel), `event-buffer.ts`, `checkpoint.ts`, `catalog-reconciler.ts`, `connection-cache.ts`, `plugin-skills.ts`, `types.ts` and `request-registry.ts`. `request-registry.ts` does call commands, through its `invokeFunc` variable.

### Wrapper calls with no Rust command

These `invoke` calls name a command that no `#[tauri::command]` function defines and `generate_handler!` does not list. None of the exported functions that contain them has a caller under `src/`.

| File | Function | Command name |
| --- | --- | --- |
| `src/lib/ipc/heartbeat.ts` | `heartbeatConfigure`, `heartbeatWake`, `heartbeatGetStatus`, `heartbeatReset` | `heartbeat_configure`, `heartbeat_wake`, `heartbeat_status`, `heartbeat_reset` |
| `src/lib/ipc/permission.ts` | `sendServerTrustResponse` | `send_server_trust_response` |
| `src/lib/ipc/folderPermission.ts` | `sendFolderPermissionResponse` | `send_folder_permission_response` |
| `src/lib/ipc/preferences.ts` | `sendPreferenceResponse` | `send_preference_response` |
| `src/lib/sdk/streaming-session.ts` | `StreamingSession.restoreState` | `get_session_state` |

## The sidecar's `invoke()` is a different path

Node code in the sidecar also calls a function named `invoke` with command names that match Tauri commands, for example `invoke("memory_search", ...)` in `src-tauri/sidecar/memory/tools.mjs`. That call does not go through `generate_handler!`. `src-tauri/sidecar/memory/invoke.mjs` writes an `invokeMemoryRequest` line to stdout, and Rust dispatches it in `handle_memory_invoke` in `src-tauri/src/sidecar/registry/memory_invoke.rs`, which matches both snake_case and camelCase names (for example `"memory_search" | "memorySearch"`) and calls shared `*_impl` functions in `commands/memory.rs` and `src-tauri/src/memory/store.rs`. Renaming a Tauri command therefore does not rename the sidecar bridge name, and the reverse. See [rust-memory-search.md](rust-memory-search.md) and [rust-sidecar-layer.md](rust-sidecar-layer.md).

## Plugin commands

`tauri-plugin-sql`, `tauri-plugin-fs`, `tauri-plugin-dialog` and the other plugins registered with `.plugin(...)` in `run()` expose their own commands, which are not in `generate_handler!`. Debug builds also register `tauri_plugin_agent_control` behind `#[cfg(debug_assertions)]`; release builds do not. Their permissions are the plugin identifiers in `src-tauri/capabilities/default.json`; see [tauri-security-configuration.md](tauri-security-configuration.md). `src-tauri/build.rs` calls `tauri_build::build()` with no app command manifest, and the repo has no `src-tauri/permissions/` folder, so `default.json` names no app command identifiers. The webview's direct SQLite access through `tauri-plugin-sql` is covered in [frontend-database-layer.md](frontend-database-layer.md).

## Adding a command

1. Write the function in `src-tauri/src/commands/<module>.rs` with `#[tauri::command]`, `pub fn` or `pub async fn`, and a `Result<T, String>` return. Use a serializable error struct with `#[serde(rename_all = "camelCase")]` only when the caller must branch on a code, as `ProjectSwitchCommandError` does.
2. For a new module, declare it `pub mod <module>;` in `src-tauri/src/commands/mod.rs`. Either add `pub use <module>::*;` and register as `commands::<name>`, or skip the re-export and register as `commands::<module>::<name>`. A module declared with plain `mod` (as `chat`, `session` and `device` are) is reachable only through its re-export.
3. Add the path to `generate_handler![...]` in `run()` in `src-tauri/src/lib.rs`.
4. Give argument and return structs `#[serde(rename_all = "camelCase")]`. Take state only as `State<'_, T>` for a type from the managed-state table above.
5. Add the wrapper to `src/lib/ipc/<module>.ts` with `import { invoke } from '@tauri-apps/api/core'`, passing camelCase argument keys.
6. Re-run the two listing commands above and confirm the defined set still equals the registered set.

## Removing or renaming a command

1. Search the quoted name in `src/`, `tests/` and `src-tauri/` (`rg -n "['\"]<name>['\"]" src tests src-tauri`). The sidecar bridge in `memory_invoke.rs` may use the same string for a separate path.
2. Remove the entry from `generate_handler!`, then the function. The build fails if the list names a function that no longer exists.
3. Remove or update the wrapper and every caller. A stale `invoke('<name>')` compiles and only fails when it runs.

## Key files

| Path | What it owns |
| --- | --- |
| `src-tauri/src/lib.rs` | `run()`: managed state, `setup`, the `generate_handler!` list |
| `src-tauri/src/commands/mod.rs` | Module declarations and the `pub use` re-exports that decide the registration path |
| `src-tauri/src/commands/` | Command definitions, one module per surface |
| `src-tauri/src/commands/conversation/mod.rs` | Re-exports of the conversation submodules |
| `src-tauri/src/sidecar/cron_service.rs` | `memory_trigger_reindex`, the one command outside `commands/` |
| `src-tauri/src/state.rs` | `AppState` |
| `src-tauri/src/commands/conversation/project_switch.rs` | `ProjectSwitchCommandError` |
| `src-tauri/src/commands/session_lineage.rs` | `LineageCommandError` and the raw-IPC error schema test |
| `src-tauri/src/sidecar/registry/memory_invoke.rs` | `handle_memory_invoke`, the sidecar-side command dispatcher |
| `src/lib/ipc/` | TypeScript wrappers |
| `src-tauri/capabilities/default.json` | Plugin permissions for the `main` window |

## Related docs

- [ipc-event-reference.md](ipc-event-reference.md): events Rust emits to the webview
- [rust-sidecar-layer.md](rust-sidecar-layer.md): the Rust side of sidecar hosting
- [rust-module-index.md](rust-module-index.md): every Rust module and the doc for each command file
- [app-lifecycle.md](app-lifecycle.md): startup order, including when state is managed
- [tauri-security-configuration.md](tauri-security-configuration.md): capabilities and plugin permissions
- [rust-memory-search.md](rust-memory-search.md): the memory commands and the sidecar memory bridge
- [frontend-database-layer.md](frontend-database-layer.md): the TypeScript-side SQLite path through `tauri-plugin-sql`
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): the permission flow behind `permission.rs`
