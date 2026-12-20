> Last verified against code: **2026-11-11**.

# App startup and shutdown sequence

This doc covers the Rust side of the desktop app's lifecycle: what `run()` in `src-tauri/src/lib.rs` does before the window opens, what the `setup` hook builds, what waits for sign-in, and the order in which app exit tears processes down. Read it before you add a managed state, a plugin, a background service or a shutdown step. It does not cover the webview's own boot (providers, routes, the sign-in screen). The per-conversation sidecar hosts are covered in [rust-sidecar-layer.md](rust-sidecar-layer.md). The sign-in transaction is covered in [credentials-and-auth.md](credentials-and-auth.md), and database publication in [active-database-authority.md](active-database-authority.md). The cron and bot hosts are covered in [cron-engine-routing.md](cron-engine-routing.md) and [bot-service.md](bot-service.md).

## Entry point

`src-tauri/src/main.rs` calls `orion_butler_lib::run()` and nothing else. In release builds it also sets `windows_subsystem = "windows"`, so Windows opens no console window. Everything below happens inside `run()` in `src-tauri/src/lib.rs`.

## Phase 1: process preparation (before the Tauri builder)

These steps run in order on the main thread, before any window exists.

1. **PATH repair.** `fix_path_env::fix()` sources the user's shell profile so a Finder- or Dock-launched app sees Homebrew, nvm and similar paths. The result is ignored.
2. **Resource directory.** `tauri::generate_context!()` builds the context that `build()` uses later. `tauri::utils::platform::resource_dir` resolves the package resource directory from it, and `sidecar::config::initialize_resource_dir` stores it in `TAURI_RESOURCE_DIR`. That function refuses a symlinked path or a path that is not a directory (`validate_resource_root_candidate`). On macOS it also refuses a directory whose canonical path differs from the `Contents/Resources` root derived from the executable path (`expected_macos_resource_root`). That comparison is skipped when the executable is a Cargo build output (`executable_is_cargo_output`), so it applies to bundled apps and not to `tauri:dev`. A refusal or resolution error is only logged (`[sidecar] Refusing Tauri resource directory` / `Failed to resolve Tauri resource directory`). In non-test builds `resolve_resources_dir()` then returns `None` for the rest of the process.
3. **`.env`.** `sidecar::config::load_dotenv` tries candidate `.env` paths in order and loads the first one that parses. When the selected runtime root is a packaged resource directory, it refuses a `.env` outside that root. If no file loads, it logs `No .env file found - relying on system environment`.
4. **Crashpad check.** `is_crashpad_handler` is true when an argument equals `--handler`. The Sentry minidump initializer re-executes the binary with that argument, so steps 1 to 5 run in both the main process and the crashpad handler subprocess.
5. **Sentry.** Telemetry is off when `ORION_TELEMETRY_OPT_OUT` is `1` or `true`. Otherwise the DSN comes from the following sources:
   - The crashpad subprocess reads `SENTRY_DSN` from its environment.
   - The main process calls `resolve_sentry_dsn`. It first calls `fetch_sentry_dsn_sync`, a blocking GET to `<proxy base URL>/config` with a 2-second timeout. That fetch runs only when `get_sdk_auth_config` returns the `Proxy` variant, and it authenticates with the device id. If the fetch fails, the main process falls back to the `SENTRY_DSN` env var.

   `sentry::init` runs with whatever was resolved, and a missing or unparsable DSN disables reporting. A resolved DSN is written back to `SENTRY_DSN` for the crashpad child and stored for the webview through `commands::sentry::set_sentry_dsn` (read by the `get_sentry_dsn` command). `tauri_plugin_sentry::minidump::init` then starts native crash capture on every target except iOS.
6. **Crashpad exit.** In the crashpad subprocess, `run()` returns here.
7. **sqlite-vec.** `memory::schema::register_sqlite_vec()` registers the vector extension before any SQLite connection opens. `DbState::new` calls it again.
8. **Root objects.** `SidecarManager::new()` (the legacy single host, wrapped in `Arc<tokio::Mutex>`) and `AppState::new()` are constructed. Neither spawns a process. `AppState::new` does the following:
   - Sizes the `SidecarRegistry` with `calculate_max_sidecars()`. That is total RAM minus 4 GB, divided by 0.2 GB and clamped to 5..=200. RAM below 8 GB counts as 8 GB.
   - Builds a `SyncManager` in the `Disconnected` state against `ORION_SERVER_URL`, default `http://localhost:3005`.
   - Builds a shared `reqwest::Client` with a 15-second timeout. A builder failure panics (`expect("Failed to create HTTP client")`).
   - Leaves `embedding_service` and `multimodal_provider` empty.

## Phase 2: builder, plugins and managed state

The builder registers these plugins in this order:

| Plugin | Notes |
| --- | --- |
| `tauri_plugin_sentry::init_with_no_injection` | Does not inject the browser SDK. The webview initializes Sentry itself (`src/lib/sentry.ts`). |
| `tauri_plugin_localhost` on port 1420 | The `lib.rs` comment says production builds serve the app from `http://localhost:1420` so Firebase popup sign-in sees an authorized domain. |
| `tauri_plugin_sql` | The webview's database access path |
| `tauri_plugin_fs` | |
| `tauri_plugin_opener` | |
| `tauri_plugin_system_info` | |
| `tauri_plugin_updater` | See [tauri-security-configuration.md](tauri-security-configuration.md) for its config |
| `tauri_plugin_process` | |
| `tauri_plugin_dialog` | |
| `tauri_plugin_os` | |
| `tauri_plugin_agent_control` | Debug builds only (`#[cfg(debug_assertions)]`) |

Managed state registered before `setup`:

| State | Type | Used by |
| --- | --- | --- |
| Legacy host | `Arc<Mutex<SidecarManager>>` | `chat_ready`, the credential transaction, `run_shutdown` |
| App state | `AppState` (`src-tauri/src/state.rs`) | `send_message`, `chat_cancel`, the registry, sync, the HTTP client, pending permission requests, embeddings |
| Active vault | `vault::ActiveVaultState` (starts `None`) | Set by `set_active_vault`, cleared by `clear_active_vault` |
| PTY sessions | `commands::pty::PtyState` | The embedded terminal |

`setup` adds more state (next section). The command list is the `tauri::generate_handler!` block in `run()`; [tauri-command-surface.md](tauri-command-surface.md) gives the command that lists it and describes the full surface.

`.build(context)` ends in `.expect("error while building tauri application")`, so a build failure panics and the app never opens.

## Phase 3: the `setup` hook

`setup` runs once with the `App`. `src-tauri/tauri.conf.json` declares one window (title `Orion`, 1280x800, minimum 1024x600) and sets no `label`. `setup` looks the window up by the label `main`.

1. **Background cleanup (non-blocking).** Two `spawn_blocking` tasks start:
   - `commands::cleanup_stale_subagent_events()` (`src-tauri/src/commands/subagent_events.rs`) deletes subagent-event directories older than the retention window (`RETENTION_DAYS`). It resolves the base directory from `get_orion_home_from_env` and returns `Ok(0)` when that directory does not exist.
   - `commands::cli_tools::write_catalog_snapshot()` writes `tools/catalog-snapshot.json` under `get_app_data()` in `src-tauri/src/commands/cli_tools.rs` (`dirs::data_dir()` joined with `APP_BUNDLE_ID`, falling back to the system temp directory when `dirs::data_dir()` returns `None`). This path is computed separately from Tauri's `app_data_dir()` used below. `APP_BUNDLE_ID` is `com.orionagent.app`, the same value as `identifier` in `src-tauri/tauri.conf.json` so the sidecar can list installed CLI tools in the system prompt. A failure is logged as a warning.
2. **App data directory gate.** Steps 3 to 5 run only when `app.path().app_data_dir()` succeeds. If it fails, no audit logger, no `DbState` and no cron or bot manager is registered.
3. **Loggers.** `commands::audit::init_audit_logger` and `init_runtime_diagnostic_logger` store process-global loggers rooted in the app data directory. Until they are set, the log calls are no-ops and `get_runtime_diagnostics` returns an empty list.
4. **Rust database connection.** `DbState::new(<app_data_dir>/orion.db)` (`db::config::DB_FILENAME`) opens a verified connection, sets `foreign_keys`, runs `ensure_required_tables` and `memory::schema::ensure_memory_tables`, and publishes the active database. A memory-table failure inside it is logged as non-fatal. This is the root database. The per-user profile database replaces it only when `set_active_vault` calls `DbState::reconnect` after sign-in (see [active-database-authority.md](active-database-authority.md)). On success:
   1. `DbState` is managed.
   2. **Embeddings.** `memory::embeddings::LocalProvider::new(<app_data_dir>/fastembed)` loads fastembed `MultilingualE5Small` synchronously on the setup thread. On success the `EmbeddingService` goes into `AppState.embedding_service`. On failure the app logs three `[memory]` lines, sends a Sentry warning (`Embedding service unavailable`), and runs in FTS-only mode: keyword search works, semantic search does not.
   3. **Multimodal provider.** No multimodal provider is built at startup. `AppState.multimodal_provider` stays `None`.
   4. **Reindex queue.** `memory::reindex_queue::init` starts the `orion-reindex-queue` worker thread in both modes. In FTS-only mode it gets `embeddings = None` and uses an FTS-only indexer, so a full rebuild buffered during `DbState::new` still drains. It resolves the vault root at drain time through `vault::paths::get_orion_home_from_env`, so a later vault switch is honoured. It then replays jobs enqueued before the queue existed.

   On failure (`[DB] rusqlite init deferred`, plus a Sentry warning): `DbState` is not managed and no database is published. The embedding service and reindex queue are not created. Commands that take a `State<'_, DbState>` parameter have no state to receive, `set_active_vault` among them. The window still opens.
5. **Cron and bot managers.** These are created after the database block and do not depend on its outcome. `CronServiceManager::new()` and `BotServiceManager::new()` each get the `main` window (if found) and the app handle, and are managed as `Arc<Mutex<_>>`. Neither starts a process. They log `Manager created — waiting for auth before starting`.
6. **Task-run flusher.** In non-test builds, `sidecar::registry::routing::start_task_run_message_flusher` stores the process-global app handle (`ROUTING_APP_HANDLE`) and starts a 50 ms interval task (`TASK_RUN_FLUSH_MS`). Each tick emits one `orion://taskRun/messageAppended` per run with buffered messages. `ROUTING_APP_HANDLE` is also the handle that window-agnostic routing (`resolve_app_handle`) uses. A later call sets nothing new and starts no second task. This step runs even when step 2 failed.

`setup` always returns `Ok(())`. No step above aborts startup. Failures are logged to stderr and, for the database and embeddings, sent to Sentry.

## What starts later, and who starts it

Construction at boot spawns no Node process. Hosts start on these triggers:

| Process | Started by | Function |
| --- | --- | --- |
| Per-conversation registry host | The first command that needs the conversation's host, for example `send_message` | `SidecarRegistry::get_or_spawn` (see [rust-sidecar-layer.md](rust-sidecar-layer.md)) |
| Legacy manager host | `chat_ready`, and every signed-in credential transaction | `SidecarManager::start` |
| Cron host (`cron/cron-service.mjs`) | The sign-in transaction when the UID's profile DB is already the active publication; otherwise `set_active_vault` | `CronServiceManager::prepare_for_activation` / `activate_prepared`, or `start_with_watchdog` |
| Bot host (`bot/bot-service.mjs`) | Same as cron | `BotServiceManager::prepare_for_activation` / `activate_prepared`, or `start_with_watchdog` |
| Local document extractors | Memory indexing, on demand | `memory::indexer` |

The sign-in transaction (`set_firebase_auth` and the other callers of the shared restart lock) is described step by step in [credentials-and-auth.md](credentials-and-auth.md). It requires the legacy manager, cron manager, bot manager and `AppState` to be managed. If setup step 2 failed, the cron and bot managers are missing. Every credential transaction, sign-in (`set_firebase_auth`) and sign-out (`clear_firebase_auth`) included, then fails with an error that contains `credential restart unavailable: cron host is not registered` (for sign-in and sign-out, wrapped in `credential lifecycle unavailable: ...`) before it emits an event or changes any state (`transition_auth_hosts_under_lock_with_ready_precommit`).

## Shutdown

### Triggers

`run()` ends with `.run(|app_handle, event| ...)`. Three events call the same `run_shutdown(app_handle, origin)`:

| Event | Origin label |
| --- | --- |
| `RunEvent::ExitRequested` | `ExitRequested` |
| `RunEvent::WindowEvent { event: WindowEvent::Destroyed, .. }` | `WindowDestroyed(<label>)` |
| `RunEvent::Exit` | `Exit` |

A single quit can fire more than one of them. The `Destroyed` arm matches every window label, not only `main`. `run_shutdown` is made idempotent by a process-global `ShutdownState` (`Idle` → `Running` → `Complete(report)`):

- The first caller moves `Idle` to `Running` and does the cleanup.
- A caller that arrives while `Running` returns at once with a duplicate report that says `shutdown cleanup is still in progress`.
- A caller after `Complete` gets a copy of the stored report marked duplicate, and no cleanup runs again.
- If the winning call unwinds (panics) before finishing, the `ShutdownAttempt` guard's `Drop` resets the state to `Idle`, so the next trigger retries the cleanup.

The returned `ShutdownReport` is ignored by the event loop. Results go to stderr only (`[shutdown] ...` lines). The user sees no dialog either way.

### Order

`run_shutdown` runs these steps in order, blocking the calling thread with `tauri::async_runtime::block_on`. Each step that fails records `"<root>: <error>"` in the report, and the next step still runs. Steps 3 to 7 look their state up with `try_state` and are skipped when that state was never managed (for example the cron and bot managers after an `app_data_dir()` failure).

1. **Take the lifecycle lock.** `commands::auth::lock_restart_transaction()` is the same lock every credential and sign-in transaction holds (`run_owned_restart_transaction`). If such a transaction is in flight, shutdown blocks until it finishes. While shutdown holds the lock, no credential transaction runs. After step 7 the registry is terminal, so a later credential transaction fails at `drain_for_restart` (`restart drain refused: registry lifecycle is terminal`) before it starts any host. The cron and bot starts that `set_active_vault` spawns do not take this lock.
2. **Fence local extractors.** `memory::indexer::fence_advance_and_drain_node_extractors()` stops new document-extractor processes and waits for the current generation to end. Its deadline is `EXTRACTOR_TERMINAL_ATTEMPT_TIMEOUT` (3 seconds). On shutdown the fence is never reopened. Failure root: `NodeExtractor`.
3. **Cron.** `CronServiceManager::shutdown_managed` marks the shutdown intentional, aborts the watchdog and stability-reset tasks, sends a graceful shutdown on stdin, and waits for the host to terminate. Failure root: `CronServiceManager`.
4. **Bot.** `BotServiceManager::shutdown_managed`. Failure root: `BotServiceManager`.
5. **PTY.** `commands::pty::pty_kill_all` kills and waits on every embedded-terminal child. It records no failure.
6. **Legacy manager.** `SidecarManager::stop` terminates the manager host, if one is running. Failure root: `Legacy SidecarManager`.
7. **Registry.** `SidecarRegistry::shutdown` moves the registry to its terminal state, which invalidates outstanding restart permits and makes later `get_or_spawn` calls fail, and retires every remaining host. Each failure is recorded under `SidecarRegistry`.
8. **Publish the report.** `ShutdownAttempt::finish` stores `Complete(report)`. The log ends with either `All sidecars cleaned up` or `Cleanup incomplete (origin=...): N failure(s)`.

Why this order: cron, bot and PTY sessions own child processes that the registry does not track. Each gets to stop its own children before the registry's final pass. The registry runs last as a safety net for the hosts it owns. A service whose stop call is moved after the registry, or left out, has its children stopped by no step of `run_shutdown`.

### When the process dies without `run_shutdown`

A crash, panic, `SIGKILL` or dev reload skips all of the above. Two mechanisms limit orphaned Node processes:

- `configure_sidecar_env` (`src-tauri/src/sidecar/config.rs`) sets `ORION_PARENT_PID` on every host it launches. `sdk-runner.mjs` calls `startParentWatch` (`src-tauri/sidecar/lib/parent-watch.mjs`), which polls the parent PID every 5 seconds by default and exits with code 0 once the parent is gone. This covers registry and manager hosts.
- `cron/cron-service.mjs` and `bot/bot-service.mjs` do not start the parent watch. They call `requestShutdown` when their stdin closes (`rl.on("close", ...)`) and when they receive a signal.

## Failure summary

| Step | Failure | What the user sees |
| --- | --- | --- |
| Resource directory | Logged; `resolve_resources_dir()` returns `None` | Nothing at boot. Later lookups of bundled files run without the packaged root. |
| `.env` | Logged | Nothing. Env comes from the system. |
| Sentry DSN | Reporting disabled | Nothing |
| `build(context)` | Panic | App does not open |
| `app_data_dir()` | No loggers, `DbState`, cron or bot manager | App opens. The sign-in and sign-out commands fail with an error that contains `credential restart unavailable: cron host is not registered`. |
| `DbState::new` | Logged plus Sentry warning | App opens. Commands that need `DbState`, including `set_active_vault`, cannot run. |
| `LocalProvider::new` | FTS-only mode, Sentry warning | Keyword search only. Semantic search is disabled. |
| Shutdown step | Recorded in the report | Nothing. The app still exits. |

## Changing the lifecycle safely

- **New managed state that commands need.** Register it before `setup` returns. A command that declares `State<'_, T>` for an unregistered `T` cannot run. If the state depends on the app data directory, put it inside the `app_data_dir()` block and decide what its callers do when the directory is unavailable.
- **New background service with child processes.** Follow [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md). Add its stop call to `run_shutdown` after the lifecycle lock and the extractor fence, and before the legacy manager and the registry. If it spawns Node through `configure_sidecar_env`, it receives `ORION_PARENT_PID`, but it still needs its own parent watch or a stdin-close handler to exit when the app dies.
- **Anything that starts a host.** Start it under `lock_restart_transaction` or from code that already runs inside the credential transaction. That lock is what serializes host starts with `run_shutdown`. A start spawned without it (as `set_active_vault` does for cron and bot) is not ordered against the shutdown pass.
- **A second window.** The app creates no window besides the one in `tauri.conf.json`. Destroying any window runs `run_shutdown`, which stops every host and leaves the registry terminal, so a new window that can close while the app keeps running needs the `Destroyed` arm in `run()` narrowed to the `main` label first.
- **Blocking work in `setup`.** `setup` runs before the window can be used. The embedding model load is already synchronous there. Put new slow work on `spawn_blocking` or a spawned task, as the cleanup and catalog snapshot steps do.
- **Boot order dependencies.** `register_sqlite_vec` must run before any connection opens. `reindex_queue::init` must run in both embedding modes, after `DbState::new`, or the buffered rebuild never drains.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/main.rs` | Binary entry, calls `run()` |
| `src-tauri/src/lib.rs` | `run()`, plugin list, managed state, `setup`, `run_shutdown`, `ShutdownState`, Sentry DSN resolution |
| `src-tauri/src/state.rs` | `AppState` and `AppState::new` |
| `src-tauri/src/sidecar/config.rs` | `initialize_resource_dir`, `load_dotenv`, `get_sdk_auth_config`, `configure_sidecar_env` (`ORION_PARENT_PID`) |
| `src-tauri/src/sidecar/registry/mod.rs` | `calculate_max_sidecars`, `SidecarRegistry::new`, `SidecarRegistry::shutdown` |
| `src-tauri/src/sidecar/manager.rs` | Legacy `SidecarManager::new`, `start`, `stop` |
| `src-tauri/src/sidecar/cron_service.rs`, `src-tauri/src/sidecar/bot_service.rs` | Cron and bot managers, `shutdown_managed` |
| `src-tauri/src/sidecar/registry/routing.rs` | `start_task_run_message_flusher` |
| `src-tauri/src/db/mod.rs` | `DbState::new` |
| `src-tauri/src/memory/embeddings.rs`, `src-tauri/src/memory/reindex_queue.rs` | `LocalProvider::new`, `reindex_queue::init` |
| `src-tauri/src/memory/indexer.rs` | `fence_advance_and_drain_node_extractors` |
| `src-tauri/src/commands/auth.rs` | `lock_restart_transaction`, the sign-in transaction |
| `src-tauri/src/commands/vault.rs` | `set_active_vault` (DB reconnect, cron and bot start) |
| `src-tauri/src/commands/pty.rs` | `pty_kill_all` |
| `src-tauri/sidecar/lib/parent-watch.mjs` | `startParentWatch` |
| `src-tauri/tauri.conf.json` | Window definition, dev URL, frontend dist |

## Related docs

- [rust-sidecar-layer.md](rust-sidecar-layer.md): registry and manager hosts, drain and terminal states
- [credentials-and-auth.md](credentials-and-auth.md): the credential and sign-in transaction
- [active-database-authority.md](active-database-authority.md): root and profile database publication
- [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md): adding a background service
- [tauri-security-configuration.md](tauri-security-configuration.md): plugin and window security config
- [tauri-command-surface.md](tauri-command-surface.md): the registered commands
- [rust-memory-search.md](rust-memory-search.md): embeddings, FTS-only mode and the reindex queue
- [frontend-app-shell.md](frontend-app-shell.md): what the webview does once it loads
