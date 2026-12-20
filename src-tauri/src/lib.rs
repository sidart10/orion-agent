mod access_policy;
pub mod commands;
/// #587 Phase B (D3): authoritative Unrestricted-mode consent receipts.
pub mod unrestricted_consent;
/// #587 Phase C2 (D2): durable, operation-bound path grants.
pub mod path_grants;
pub mod credentials;
pub mod db;
pub mod memory;
pub mod onboarding;
pub mod para;
mod path_security;
pub mod sidecar;
mod state;
pub mod sync;
pub mod vault;

pub use path_security::*;

use db::DbState;
use sidecar::{BotServiceManager, CronServiceManager, SidecarManager};
use state::AppState;
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tokio::sync::Mutex;

// IMPL-002: Idempotency coordinator for shutdown. The `run_shutdown` helper is wired
// into THREE entry points (RunEvent::ExitRequested, WindowEvent::Destroyed,
// RunEvent::Exit) to provide belt-and-braces against:
//   - Cmd+Q on macOS (fires ExitRequested then Destroyed then Exit)
//   - Cmd+W on the last window (fires Destroyed without ExitRequested)
//   - Programmatic AppHandle::exit (fires Exit without window events)
//   - Multi-window Destroyed cascade
// Only the Idle -> Running caller performs cleanup. A concurrent invocation
// short-circuits while Running, and later duplicates replay the completed
// report. The armed attempt guard restores Idle on unwind so a later entrypoint
// can retry instead of permanently suppressing the unfinished teardown.
//
// IMPL-001 (sidecar parent-PID watch) handles the catastrophic-exit cases
// (SIGKILL, panic, dev-mode reload, crash) where this helper never gets to run.
static SHUTDOWN_STATE: OnceLock<StdMutex<ShutdownState>> = OnceLock::new();

#[derive(Clone, Debug, Default)]
struct ShutdownReport {
    failures: Vec<String>,
    duplicate: bool,
}

impl ShutdownReport {
    fn record_failure(&mut self, root: &str, error: impl std::fmt::Display) {
        self.failures.push(format!("{root}: {error}"));
    }

    fn failures(&self) -> &[String] {
        &self.failures
    }

    fn is_clean(&self) -> bool {
        self.failures.is_empty()
    }

    #[cfg(test)]
    fn was_duplicate(&self) -> bool {
        self.duplicate
    }

    fn as_duplicate(&self) -> Self {
        let mut duplicate = self.clone();
        duplicate.duplicate = true;
        duplicate
    }

    fn clean_success_message(&self) -> Option<&'static str> {
        (self.is_clean() && !self.duplicate).then_some("All sidecars cleaned up")
    }

    fn duplicate_while_running() -> Self {
        Self {
            failures: vec!["shutdown cleanup is still in progress".to_string()],
            duplicate: true,
        }
    }
}

#[derive(Clone, Debug, Default)]
enum ShutdownState {
    #[default]
    Idle,
    Running,
    Complete(ShutdownReport),
}

fn shutdown_state_slot() -> &'static StdMutex<ShutdownState> {
    SHUTDOWN_STATE.get_or_init(|| StdMutex::new(ShutdownState::Idle))
}

#[derive(Debug)]
struct ShutdownAttempt {
    armed: bool,
}

impl ShutdownAttempt {
    fn finish(mut self, report: ShutdownReport) -> ShutdownReport {
        *shutdown_state_slot()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
            ShutdownState::Complete(report.clone());
        self.armed = false;
        report
    }
}

impl Drop for ShutdownAttempt {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut state = shutdown_state_slot()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if matches!(*state, ShutdownState::Running) {
            *state = ShutdownState::Idle;
        }
    }
}

fn begin_shutdown_attempt(origin: &str) -> Result<ShutdownAttempt, ShutdownReport> {
    let mut state = shutdown_state_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match &*state {
        ShutdownState::Idle => {
            *state = ShutdownState::Running;
            Ok(ShutdownAttempt { armed: true })
        }
        ShutdownState::Running => {
            eprintln!("[shutdown] Skipping concurrent cleanup (origin={origin})");
            Err(ShutdownReport::duplicate_while_running())
        }
        ShutdownState::Complete(report) => {
            eprintln!("[shutdown] Skipping duplicate cleanup (origin={origin})");
            Err(report.as_duplicate())
        }
    }
}

#[cfg(test)]
fn reset_shutdown_state_for_test() {
    *shutdown_state_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = ShutdownState::Idle;
}

#[cfg(test)]
fn shutdown_is_idle_for_test() -> bool {
    matches!(
        *shutdown_state_slot()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        ShutdownState::Idle
    )
}

#[cfg(test)]
fn shutdown_is_running_for_test() -> bool {
    matches!(
        *shutdown_state_slot()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()),
        ShutdownState::Running
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Fix PATH for GUI apps on macOS/Linux — sources shell profile to find
    // Homebrew, nvm, etc. that aren't in the minimal Finder/Dock PATH.
    let _ = fix_path_env::fix();

    // Resolve the package resource directory from the SAME generated Tauri
    // context later consumed by `build()`. This preserves Tauri's real
    // macOS/Windows/Linux/AppImage layout semantics for every sidecar host.
    let context = tauri::generate_context!();
    match tauri::utils::platform::resource_dir(
        context.package_info(),
        &tauri::utils::Env::default(),
    ) {
        Ok(path) => {
            if let Err(error) = sidecar::config::initialize_resource_dir(path) {
                eprintln!("[sidecar] Refusing Tauri resource directory: {error}");
            }
        }
        Err(error) => eprintln!("[sidecar] Failed to resolve Tauri resource directory: {error}"),
    }

    // Load .env FIRST — ensures API keys available for all downstream code.
    // load_dotenv() is also called in registry.rs, manager.rs, and cron_service.rs
    // before sidecar spawn, but those only fire when a sidecar is actually spawned.
    // This early call covers code that reads env vars before the first sidecar spawn
    // (e.g., Tauri commands, sync manager), especially in production builds where
    // compile-time CARGO_MANIFEST_DIR won't resolve to a real path.
    sidecar::config::load_dotenv();

    // ── Crashpad subprocess guard ────────────────────────────────────────
    // minidump::init() re-executes the binary. The crashpad handler subprocess
    // gets special arguments. Skip heavy init (HTTP calls, sqlite-vec, etc.)
    // in the subprocess — it only needs the sentry client.
    let is_crashpad_handler = std::env::args().any(|arg| arg == "--handler");
    // ─────────────────────────────────────────────────────────────────────

    // ── Sentry crash reporting ───────────────────────────────────────────
    let telemetry_opted_out =
        std::env::var("ORION_TELEMETRY_OPT_OUT").map_or(false, |v| v == "1" || v == "true");

    let sentry_dsn = if telemetry_opted_out {
        None
    } else if is_crashpad_handler {
        // Crashpad subprocess: inherit DSN from env (set by parent process)
        non_empty_trimmed(std::env::var("SENTRY_DSN").ok())
    } else {
        // Main process: resolve DSN from Worker or .env
        resolve_sentry_dsn()
    };

    let sentry_client = sentry::init(sentry::ClientOptions {
        release: sentry::release_name!(),
        dsn: sentry_dsn
            .as_deref()
            .filter(|s| !s.is_empty())
            .and_then(|s| s.parse().ok()),
        ..Default::default()
    });

    // Store DSN for frontend to read via IPC (also sets env for crashpad)
    if let Some(ref dsn) = sentry_dsn {
        std::env::set_var("SENTRY_DSN", dsn);
    }
    // set_sentry_dsn only writes if Some — safe to call with None (no-op)
    commands::sentry::set_sentry_dsn(sentry_dsn);

    // Initialize native crash reporter (minidump)
    // WARNING: This re-executes the binary — code above runs in BOTH
    // the main process AND the crashpad handler subprocess.
    #[cfg(not(target_os = "ios"))]
    let _sentry_guard = tauri_plugin_sentry::minidump::init(&sentry_client);
    // ─────────────────────────────────────────────────────────────────────

    // ── Skip remaining init in crashpad subprocess ───────────────────────
    if is_crashpad_handler {
        return; // Crashpad handler exits after minidump::init()
    }
    // ─────────────────────────────────────────────────────────────────────

    // Register sqlite-vec extension BEFORE any DB connections open (Epic 6, Phase 0)
    memory::schema::register_sqlite_vec();

    // Create the legacy sidecar manager still used by chat_ready (auth host
    // transitions and run_shutdown also stop it).
    let sidecar = Arc::new(Mutex::new(SidecarManager::new()));

    // Create new AppState with SidecarRegistry (for send_message)
    let app_state = AppState::new();

    let builder = tauri::Builder::default()
        // Sentry plugin: init_with_no_injection() disables auto-injection of
        // @sentry/browser into the webview. We use custom JS init (src/lib/sentry.ts)
        // because we need runtime DSN from IPC + React 19 error boundary integration.
        .plugin(tauri_plugin_sentry::init_with_no_injection(&sentry_client))
        // L1: Serve app from http://localhost:1420 in production builds
        // so Firebase signInWithPopup works (Firebase requires authorized domains)
        .plugin(tauri_plugin_localhost::Builder::new(1420).build())
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_system_info::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init());

    // Dev-only HTTP bridge for AI-agent UI control at localhost:9876.
    // Stripped from release builds via #[cfg(debug_assertions)].
    #[cfg(debug_assertions)]
    let builder = builder.plugin(tauri_plugin_agent_control::init());

    builder
        // Legacy: SidecarManager retained for chat_ready.
        .manage(sidecar)
        // New: AppState with SidecarRegistry for send_message (TIGER-6)
        .manage(app_state)
        // Vault System v1: Active vault state (set on sign-in, cleared on sign-out)
        .manage(vault::ActiveVaultState(std::sync::Mutex::new(None)))
        .manage(commands::pty::PtyState::default())
        .setup(move |app| {
            // IMPL-017: Clean up subagent-event dirs older than 30 days.
            // Fire-and-forget on a blocking thread so app launch is not delayed.
            tauri::async_runtime::spawn_blocking(|| {
                match commands::cleanup_stale_subagent_events() {
                    Ok(n) if n > 0 => eprintln!("[subagent-events] startup cleanup: removed {} stale dir(s)", n),
                    Ok(_) => {}
                    Err(e) => eprintln!("[subagent-events] startup cleanup error: {}", e),
                }
            });

            // CLI tools: write the sidecar-readable catalog snapshot so the
            // system prompt can list installed CLI tools (prompt-source parity
            // — the model is otherwise blind to remindctl/memo/imsg/custom).
            tauri::async_runtime::spawn_blocking(|| {
                commands::cli_tools::write_catalog_snapshot();
            });

            // Initialize audit logger with app data directory
            if let Some(app_data_dir) = app.path().app_data_dir().ok() {
                commands::audit::init_audit_logger(app_data_dir.clone());
                commands::audit::init_runtime_diagnostic_logger(app_data_dir.clone());

                // Initialize rusqlite database for atomic transactions (Story 3.7/3.8)
                // NOTE: Schema is created by TypeScript via tauri-plugin-sql
                // This only opens a connection for transactional writes
                let db_path = app_data_dir.join(db::config::DB_FILENAME);
                match DbState::new(db_path.to_str().unwrap_or("orion.db")) {
                    Ok(db_state) => {
                        // Clone Arc<Mutex<Connection>> BEFORE manage() moves db_state
                        let db_conn_for_embeddings = std::sync::Arc::clone(&db_state.conn);
                        app.manage(db_state);
                        println!("[DB] rusqlite connection initialized for transactions");

                        // Epic 6: Initialize embedding service for memory infrastructure
                        // Use app data dir for model cache to avoid CWD-relative .fastembed_cache/
                        let fastembed_cache = app_data_dir.join("fastembed");
                        match memory::embeddings::LocalProvider::new(Some(fastembed_cache)) {
                            Ok(local) => {
                                let providers: Vec<Box<dyn memory::embeddings::EmbeddingProvider>> =
                                    vec![Box::new(local)];
                                let service = memory::embeddings::EmbeddingService::with_providers(
                                    providers,
                                    db_conn_for_embeddings,
                                );
                                if let Some(state) = app.try_state::<AppState>() {
                                    let _ = state.embedding_service.set(Arc::new(service));
                                    eprintln!("[memory] Embedding service initialized (local provider)");
                                }
                            }
                            Err(e) => {
                                eprintln!("[memory] WARNING: Embedding unavailable — {}", e);
                                eprintln!("[memory] Running in FTS-only mode (keyword search works, semantic search disabled)");
                                eprintln!("[memory] To enable full pipeline: ensure app data dir is writable and has network access on first launch");
                                sentry::capture_message(
                                    &format!("Embedding service unavailable: {}", e),
                                    sentry::Level::Warning,
                                );
                            }
                        }

                        // Remote multimodal providers are intentionally not constructed at
                        // startup. The slot remains empty until an explicit query-time action
                        // supplies an authenticated provider; startup stays credential-free and
                        // remote-call-free while local embeddings and FTS remain available.
                        eprintln!("[memory] Multimodal provider: deferred until explicit query-time use");

                        // VAL-001 + FIX-2: Initialize the process-global reindex
                        // queue. The worker thread owns the indexer + provider
                        // construction and runs OFF this boot/critical thread
                        // (AD1/AD2). Both AppState-holding commands AND the
                        // AppState-less Node->Rust bridge enqueue into it via the
                        // module-level free functions.
                        //
                        // FIX-2 (data-loss blocker): `init` is called in BOTH full
                        // AND FTS-only mode. The one-time index wipe
                        // (`attempt_one_time_wipe`, run during DbState::new) buffers
                        // a FullRebuild — if the queue were left uninitialized in
                        // FTS-only mode, that rebuild would never drain and the
                        // wiped index would stay EMPTY (no auto + no manual recovery,
                        // since the one-shot marker is already set). Passing
                        // `embeddings=None` drives the worker with an FtsOnlyIndexer
                        // so FTS keyword search is rebuilt; vectors fill in later once
                        // a local model is available. The wipe and the
                        // ability-to-rebuild are now inseparable.
                        if let Some(state) = app.try_state::<AppState>() {
                            // None in FTS-only mode (LocalProvider::new failed at boot).
                            let embeddings = state.embedding_service.get().map(Arc::clone);
                            let multimodal = state
                                .multimodal_provider
                                .read()
                                .ok()
                                .and_then(|g| g.as_ref().map(Arc::clone));
                            let fts_only = embeddings.is_none();
                            // Re-resolve the vault root at drain time (not boot)
                            // so a vault switch is honored (background-safe — no
                            // AppState needed in the worker thread).
                            memory::reindex_queue::init(
                                embeddings,
                                multimodal,
                                || {
                                    vault::paths::get_orion_home_from_env()
                                        .to_string_lossy()
                                        .to_string()
                                },
                            );
                            if fts_only {
                                eprintln!("[memory] Reindex queue initialized (FTS-only worker — buffered rebuild will drain)");
                            } else {
                                eprintln!("[memory] Reindex queue initialized (background worker)");
                            }
                        }

                    }
                    Err(e) => {
                        // Log but keep the shell available. DbState owns safe first-run
                        // creation, so a failure leaves DB authority unpublished.
                        eprintln!("[DB] rusqlite init deferred: {}", e);
                        sentry::capture_message(
                            &format!("DB init deferred: {}", e),
                            sentry::Level::Warning,
                        );
                    }
                }

                // Start cron service (background scheduler)
                // Created outside DbState::new() block — cron does not need DB at init time
                let cron_manager = Arc::new(Mutex::new(CronServiceManager::new()));
                {
                    let mut mgr = cron_manager.blocking_lock();
                    if let Some(window) = app.get_webview_window("main") {
                        mgr.set_window(window);
                    }
                    // Epic 6: Give cron service access to app state for memory indexing
                    mgr.set_app_handle(app.handle().clone());
                }
                eprintln!("[cron-service] Manager created — waiting for auth before starting");
                app.manage(cron_manager);

                // Start bot service (Telegram/Discord messaging)
                // Created outside DbState::new() block — bot reads tokens from JSON, not DB
                let bot_manager = Arc::new(Mutex::new(BotServiceManager::new()));
                {
                    let mut mgr = bot_manager.blocking_lock();
                    if let Some(window) = app.get_webview_window("main") {
                        mgr.set_window(window);
                    }
                    mgr.set_app_handle(app.handle().clone());
                }
                eprintln!("[bot-service] Manager created — waiting for auth before starting");
                app.manage(bot_manager);
            }

            // IMPL-002 (WFS-multica-backend-port): start the 50ms flusher that
            // batches taskRunMessageAppended events per run_id. Emits one
            // `orion://taskRun/messageAppended` broadcast per run per tick —
            // mitigates dense-tool-loop event storm (plan pre-mortem #5).
            #[cfg(not(test))]
            {
                sidecar::registry::routing::start_task_run_message_flusher(app.handle().clone());
                eprintln!("[task-run-batcher] 50ms per-run flush task started");
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Legacy chat lifecycle commands retained during registry migration.
            commands::chat_cancel,
            commands::stop_background_task,
            commands::chat_ready,
            // Redacted local support diagnostics for runtime contract failures.
            commands::get_runtime_diagnostics,
            commands::get_access_policy_diagnostics,
            // New multi-sidecar command (TIGER-5)
            commands::send_message,
            // Task 8: File checkpointing rewind command
            commands::chat_rewind,
            // Local telemetry / feedback
            commands::send_feedback,
            // Gap 6: Dataset integration for Langfuse
            commands::add_to_dataset,
            // Database commands
            commands::db_health_check,
            commands::db_get_path,
            commands::db_ensure_dir,
            commands::save_conversation_turn,
            commands::get_or_create_conversation,
            commands::update_runtime_identity,
            commands::update_conversation_title,
            commands::update_conversation_project_id,
            commands::switch_conversation_project,
            commands::get_recent_sessions,
            commands::load_session,
            commands::load_older_messages,
            commands::create_session,
            commands::create_session_programmatically,
            commands::ensure_session_row,
            commands::delete_empty_session_row,
            commands::get_todays_daily_session,
            // IMPL-010: Fork/merge session lineage commands (G6)
            commands::fork_session,
            commands::merge_sessions,
            // IMPL-014: Resume session by R3 transaction_id
            commands::resume_by_transaction_id,
            // Phase 3+4: Project session queries
            commands::get_sessions_by_project,
            commands::get_project_session_counts,
            // PARA commands
            commands::para_move_directory,
            commands::para_create_directory,
            commands::rename_project,
            commands::sync_para_entity,
            commands::para_search,
            commands::para_is_known_external_path,
            commands::list_directory_files,
            commands::read_yaml_file,
            commands::write_yaml_file,
            // Phase 0: Active Request Management
            commands::get_active_conversations,
            commands::update_active_request,
            commands::batch_update_active_requests,
            commands::get_schema_version,
            // Task 0: delete_conversation
            commands::delete_conversation,
            commands::rename_session,
            commands::tag_session,
            commands::update_context_summary,
            // Epic A1.2: Device ID commands
            commands::get_device_id,
            commands::reset_device_id,
            commands::reveal_in_finder,
            // AskUserQuestion
            commands::respond_to_question,
            // Permission Infrastructure
            commands::get_access_policy_rollout,
            // #587 Phase B (D3): Unrestricted-mode consent authority
            commands::get_unrestricted_consent_state,
            commands::acknowledge_unrestricted_consent,
            // #587 Phase C2 (D2): durable path grants (Settings → Access rules)
            commands::query_path_grants,
            commands::revoke_path_grant,
            commands::get_tool_access_rules,
            commands::query_tool_access_rules,
            commands::save_tool_access_block,
            commands::revoke_tool_access_rule,
            commands::respond_to_permission,
            // A4 Phase 4: MCP Server Permissions
            commands::check_mcp_server_trust,
            commands::set_mcp_server_trust,
            commands::get_mcp_server_permissions,
            commands::delete_mcp_server_permission,
            commands::bulk_approve_mcp_servers,
            // User Preferences
            commands::get_preference,
            commands::set_preference,
            commands::get_all_preferences,
            commands::reset_all_preferences,
            // Folder Permissions
            commands::check_folder_permission,
            commands::save_folder_permission,
            commands::get_folder_permissions,
            commands::delete_folder_permission,
            commands::is_broad_folder_path,
            // Epic A5.7: Slash Command Registry
            commands::get_enabled_commands,
            commands::get_all_commands,
            commands::upsert_commands,
            commands::toggle_command,
            commands::update_command,
            commands::delete_command,
            // Cron / Background Scheduler
            commands::cron_list_jobs,
            commands::cron_get_job,
            commands::cron_add_job,
            commands::cron_update_job,
            commands::cron_remove_job,
            commands::cron_list_runs,
            commands::get_cron_run_events,
            commands::cron_run_now,
            commands::cron_cancel_run,
            commands::cron_cleanup_stale_runs,
            // IMPL-017: Subagent-events read + cleanup
            commands::read_subagent_events,
            commands::cleanup_stale_subagent_events,
            // Bot Service (Telegram/Discord messaging)
            commands::bot_get_config,
            commands::bot_get_status,
            commands::bot_configure_platform,
            commands::bot_confirm_pairing,
            commands::bot_revoke_pairing,
            commands::bot_get_pairings,
            // Memory commands (Epic 6, Phase 1-3)
            commands::memory_embedding_probe,
            commands::memory_embed,
            commands::memory_index_file,
            commands::memory_index_all,
            commands::memory_reindex_now,
            commands::memory_index_sessions,
            commands::memory_status,
            commands::memory_search,
            // Memory commands (Epic 6, Phase 4)
            commands::memory_store,
            commands::memory_get_by_type,
            commands::memory_delete,
            // Memory commands (v19: chunk update + enrichment)
            commands::memory_update_chunk_text,
            commands::memory_enrich_chunk,
            // Memory commands (v20/IMPL-004: edge upsert for graph routing)
            commands::memory_edge_upsert,
            // Memory commands (v20/IMPL-006: 1-hop edge query for proactive_context)
            commands::memory_edge_query,
            // Memory commands (ISS-20260419-019: incident-edge count for local-graph node sizing)
            commands::memory_node_degree,
            // Memory commands (ISS-20260419-016: gated pure-read edge audit)
            commands::memory_edges_audit,
            // Memory commands (VAL-008: read-only index doctor — orphans/stale/double-PDF)
            commands::memory_index_doctor,
            // Memory commands (ISS-20260419-020: composed-facet edge query for FilterChipBar)
            commands::memory_edge_query_composed,
            // Memory commands (ISS-20260419-018: bird's-eye global graph snapshot for Explore page)
            commands::memory_graph_snapshot,
            // Memory commands (ISS-20260419-023: edge-strength inputs — cosine + co-occurrence)
            commands::memory_vec_cosine,
            commands::memory_cooccurrence_count,
            // Memory commands (ISS-20260419-021: surrounding hover 2-hop neighborhood + pin)
            commands::memory_surrounding_neighborhood,
            commands::memory_pin_surrounding_prose,
            // Memory commands (v20/IMPL-005: Dream Orient + Prune)
            commands::memory_dream_orient,
            commands::memory_dream_prune,
            // Memory commands (v21/IMPL-W1-D: entity_changes append-only changelog)
            commands::entity_change_insert,
            commands::entity_change_query_by_entity,
            // Memory commands (v22/IMPL-W2-C: CLAUDE.md version trail)
            commands::page_version_insert,
            commands::page_version_latest_hash,
            commands::page_version_query_by_path,
            // Memory indexing trigger (Epic 6, cron service)
            sidecar::cron_service::memory_trigger_reindex,
            // P2-05: Sync commands for mobile pairing
            commands::sync_start_pairing,
            commands::sync_confirm_pairing,
            commands::sync_get_status,
            commands::sync_disconnect,
            commands::sync_get_debug_log,
            // Canvas: file-to-data-URL fallback for image rendering
            commands::read_file_base64,
            // Canvas: save export file (PNG, Markdown, etc.) to vault
            commands::save_canvas_export,
            // Canvas: capture live canvas → tmpdir PNG for the agent perception loop (IMPL-002b)
            commands::canvas_capture_screenshot,
            commands::canvas_capture_screen_region,
            // Canvas bridge: OrionBridge tools.invoke → sidecar bound canUseTool (IMPL-019c)
            commands::canvas_bridge_tool_call,
            // Local profile auth lifecycle
            commands::set_firebase_auth,
            commands::clear_firebase_auth,
            commands::start_oauth_flow,
            commands::disconnect_mcp_oauth,
            commands::list_oauth_status,
            commands::get_oauth_status_for_server,
            // Codex ("Sign in with ChatGPT") OAuth (VAL-003)
            commands::codex_oauth_login,
            commands::codex_oauth_cancel,
            commands::codex_oauth_disconnect,
            commands::codex_oauth_status,
            commands::anthropic_oauth_login,
            commands::anthropic_oauth_cancel,
            commands::anthropic_oauth_disconnect,
            commands::anthropic_oauth_status,
            // Plugin Management (Phase 0)
            commands::plugin_install_local,
            commands::plugin_install_github,
            commands::plugin_install_marketplace,
            commands::plugin_list_marketplace,
            commands::plugin_uninstall,
            commands::plugin_update,
            commands::plugin_verify_integrity,
            commands::plugin_toggle,
            // Skill Management (Phase 2)
            commands::toggle_skill,
            commands::get_skill_manifest,
            // Skill Management (Phase 3 - User Skill CRUD)
            commands::create_user_skill,
            commands::update_user_skill,
            commands::delete_user_skill,
            commands::list_user_skills,
            // Studio Skill workspace (verbatim file write + edit-in-place)
            commands::write_user_skill_file,
            commands::customize_builtin_skill,
            // Connector companion-skill install (MCP connector epic, Increment D)
            commands::install_companion_skill,
            // Agent & Hook Management
            commands::toggle_agent,
            commands::get_agent_manifest,
            commands::toggle_hook,
            commands::get_hook_manifest,
            commands::list_hooks,
            // Vault System v1: Per-user vault isolation
            commands::resolve_active_vault,
            commands::ensure_vault_dirs,
            commands::set_active_vault,
            commands::get_active_vault,
            commands::get_vault_stats,
            commands::clear_active_vault,
            commands::check_vault_migration_needed,
            commands::run_vault_migration,
            // Kill Switch & Config
            commands::check_app_config,
            // Ollama + System Capabilities (local models)
            commands::check_ollama_status,
            commands::list_ollama_models,
            commands::pull_ollama_model,
            commands::get_system_capabilities,
            // Sentry crash reporting
            commands::get_sentry_dsn,
            commands::get_telemetry_opt_out,
            // Task CRUD (direct IPC, no sidecar needed)
            commands::create_task,
            commands::update_task,
            commands::complete_task,
            commands::delete_task,
            commands::generate_task_prompt,
            // Multica backend port (IMPL-002): agents + task_runs + transcript IPC
            commands::list_agents,
            commands::get_agent,
            // Agent folder unification (IMPL-006): vault-scoped CRUD for agents
            commands::create_agent,
            commands::update_agent,
            commands::archive_agent,
            commands::delete_agent,
            commands::list_task_runs,
            commands::get_active_task_runs,
            commands::list_task_run_messages,
            commands::cancel_task_run,
            // Multica backend port (IMPL-003): comments + mentions + derived activity view
            commands::list_task_comments,
            commands::create_task_comment,
            commands::list_activity,
            commands::list_mentions,
            commands::mark_mention_read,
            // Multica backend port (IMPL-004): autopilot CRUD + fire/accept/dismiss
            commands::autopilots::list_autopilots,
            commands::autopilots::get_autopilot,
            commands::autopilots::list_autopilot_triggers,
            commands::autopilots::list_autopilot_proposals,
            commands::autopilots::create_autopilot,
            commands::autopilots::update_autopilot,
            commands::autopilots::pause_autopilot,
            commands::autopilots::archive_autopilot,
            commands::autopilots::fire_autopilot_now,
            commands::autopilots::accept_autopilot_proposal,
            commands::autopilots::dismiss_autopilot_proposal,
            // F-005 PARA 4th Cornerstone — Archive (IMPL-006)
            commands::archive::list_archived_items,
            commands::archive::archive_item,
            commands::archive::restore_from_archive,
            commands::archive::get_stale_candidates,
            commands::archive::get_auto_archive_rules,
            commands::archive::save_auto_archive_rule,
            commands::archive::get_archive_category_counts,
            // Phase 5: Capability content reader (skill/agent markdown preview)
            commands::read_capability_content,
            commands::list_capability_tree,
            // Design-system registry (Open Design adoption) — picker backend
            commands::design_systems::list_design_systems,
            commands::design_systems::get_design_system_tokens,
            commands::design_systems::get_design_system_default,
            commands::design_systems::set_design_system_default,
            commands::design_systems::get_project_design_system,
            commands::design_systems::set_project_design_system,
            commands::design_systems::list_pending_design_systems,
            commands::design_systems::accept_design_system,
            commands::design_systems::reject_design_system,
            // BYOK credentials IPC layer (VAL-003)
            commands::credentials_set,
            commands::credentials_get_provider_status,
            commands::credentials_list_status,
            commands::credentials_delete,
            commands::credentials_verify,
            // Credential audit log read path (VAL-032)
            commands::credentials_get_audit_log,
            // OpenRouter PKCE OAuth sign-in (VAL-023)
            commands::credentials_openrouter_oauth,
            // Session-fallback to Orion Credits on a BYOK failure (VAL-031)
            commands::credentials_session_fallback,
            // MCP connector BYO-key storage (G1 — keychain + ORION_CONNECTOR_<SLUG>)
            commands::connector_credentials_set,
            commands::connector_credentials_delete,
            commands::connector_credentials_get_status,
            commands::connector_credentials_list_status,
            // CLI Tool Management
            commands::get_tool_catalog,
            commands::discover_tools,
            commands::install_tool,
            commands::uninstall_tool,
            commands::check_tool_updates,
            commands::hide_tool,
            commands::unhide_tool,
            commands::get_hidden_tools,
            commands::disable_tool,
            commands::enable_tool,
            commands::get_disabled_tools,
            commands::add_custom_cli_tool,
            commands::remove_custom_cli_tool,
            commands::check_binary_on_path,
            // Library pins (v3 Library — Pinned landing)
            commands::library_list_pins,
            commands::library_set_pin,
            // Sidebar pins (Phase 2 — Pinned group + reorder)
            commands::sidebar_pins::sidebar_list_pins,
            commands::sidebar_pins::sidebar_set_pin,
            commands::sidebar_pins::sidebar_reorder_pins,
            // MCP Server Config (IMPL-4) + Tool Permissions (IMPL-8)
            commands::list_mcp_servers,
            commands::save_mcp_config,
            commands::ensure_mcp_config,
            commands::read_mcp_config_raw,
            commands::write_mcp_config_raw,
            commands::toggle_mcp_server,
            commands::set_mcp_server_chat_enabled,
            commands::add_mcp_server_entry,
            commands::remove_mcp_server,
            commands::get_tool_permissions,
            commands::set_tool_permission,
            commands::set_bulk_tool_permissions,
            commands::list_mcp_server_tools,
            commands::list_mcp_cached_tools,
            // Embedded Terminal PTY
            commands::pty_spawn,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_kill,
            // Onboarding: Phase 1 detection + install + permissions + state CRUD
            // (IMPL-005..IMPL-011 append to this section).
            commands::onboarding::read_onboarding_state,
            commands::onboarding::merge_onboarding_state,
            commands::onboarding::migrate_onboarding_state_if_needed,
            commands::onboarding::detect_system_deps,
            commands::onboarding::detect_cli_tools,
            commands::onboarding::spawn_install_pty,
            commands::onboarding::cancel_install_pty,
            commands::onboarding::install_agent_pack,
            commands::onboarding::install_skill_pack,
        ])
        // TIGER-1: Use build() + run() pattern for shutdown handler
        .build(context)
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // IMPL-002: Belt-and-braces shutdown. The legacy handler only ran on
            // RunEvent::ExitRequested, which is bypassed by Cmd+W on the last
            // window (Destroyed without ExitRequested), some macOS app-quit
            // pathways, and programmatic AppHandle::exit. We now wire THREE
            // entry points into the same idempotent `run_shutdown` helper.
            // IMPL-001's sidecar parent-PID watch is the OS-level safety net
            // for the catastrophic cases (SIGKILL/panic/crash/dev-reload).
            match &event {
                RunEvent::ExitRequested { .. } => {
                    run_shutdown(app_handle, "ExitRequested");
                }
                RunEvent::WindowEvent {
                    label,
                    event: WindowEvent::Destroyed,
                    ..
                } => {
                    // Cmd+Q on macOS triggers Destroyed even when ExitRequested
                    // is intercepted; Cmd+W on the last window also triggers
                    // Destroyed without firing ExitRequested.
                    run_shutdown(app_handle, &format!("WindowDestroyed({})", label));
                }
                RunEvent::Exit => {
                    // Final fallback — fires after the event loop has fully
                    // exited. Catches programmatic AppHandle::exit() paths and
                    // any other route that bypasses both ExitRequested and
                    // Destroyed (e.g. macOS NSApplicationWillTerminate without
                    // explicit window close).
                    run_shutdown(app_handle, "Exit");
                }
                _ => {}
            }
        });
}

// =============================================================================
// IMPL-002: Cooperative shutdown helper (idempotent, multi-entry)
// =============================================================================

/// Run the full sidecar/service cleanup chain in the correct order.
///
/// Idempotent — coordinated by `ShutdownState`. The first caller wins and runs
/// cleanup; concurrent callers short-circuit, completed callers replay the
/// report, and an unwinding winner restores retry authority. This is required
/// because we wire THREE entry points (`ExitRequested`, `WindowEvent::Destroyed`,
/// `RunEvent::Exit`) into this same helper, and on a normal Cmd+Q all three may
/// fire in sequence.
///
/// # Cleanup order (IMPORTANT — read before reordering)
///
/// Order is: `CronService → BotServiceManager → PTY → SidecarManager(legacy) → SidecarRegistry`
///
/// Rationale: spawn-source services (cron, bot) own grandchildren that the
/// SidecarRegistry doesn't track. If we shut the registry down first, the
/// bot's Node child (spawned through `host_process::spawn_supervised` in
/// `bot_service.rs`) and any cron tasks survive. By stopping spawn-sources
/// first, each service has a chance to release its own children. The
/// SidecarRegistry pass terminates only registry-owned hosts; it does not
/// reach manager, cron or bot processes, so each root must confirm its own
/// Terminal.
///
/// The `_origin` parameter is just for logging — tells us which entry point
/// triggered the shutdown.
fn run_shutdown<R: tauri::Runtime>(app_handle: &AppHandle<R>, _origin: &str) -> ShutdownReport {
    let shutdown_attempt = match begin_shutdown_attempt(_origin) {
        Ok(attempt) => attempt,
        Err(duplicate) => return duplicate,
    };
    // App exit and credential/auth transitions share one lifecycle transaction.
    // If auth wins, it finishes its exact stop/mutate/start/reopen sequence
    // before terminal cleanup. If exit wins, registry shutdown becomes terminal
    // before any later auth mutation can begin, so no eager root can resurrect
    // after its app-exit pass already ran.
    let _host_lifecycle =
        tauri::async_runtime::block_on(commands::auth::lock_restart_transaction());
    let mut report = ShutdownReport::default();
    eprintln!(
        "[shutdown] Starting cleanup chain (origin={}); order: cron → bot → pty → sidecar(legacy) → registry",
        _origin
    );

    // Fence local document-extractor births before any service teardown and
    // wait for exact Terminal from the current extractor generation. App
    // shutdown is terminal, so the sealed receipt is never reopened.
    let extractor_result = tauri::async_runtime::block_on(async {
        memory::indexer::fence_advance_and_drain_node_extractors().await
    });
    if let Err(error) = extractor_result {
        eprintln!(
            "[shutdown] NodeExtractor cleanup incomplete before service teardown: {}",
            error
        );
        report.record_failure("NodeExtractor", error);
    }

    // 1. CronService FIRST — stops arming new jobs immediately and releases
    //    any Node children it spawned (cron-service sidecar via
    //    `CronServiceManager::prepare_launch`, which calls configure_sidecar_env).
    if let Some(cron) = app_handle.try_state::<Arc<Mutex<CronServiceManager>>>() {
        let result = tauri::async_runtime::block_on(async {
            match CronServiceManager::shutdown_managed(cron.inner().clone()).await {
                Ok(()) => {
                    eprintln!("[shutdown] CronServiceManager stopped");
                    Ok(())
                }
                Err(error) => Err(error),
            }
        });
        if let Err(error) = result {
            eprintln!(
                "[shutdown] CronServiceManager cleanup incomplete: {}",
                error
            );
            report.record_failure("CronServiceManager", error);
        }
    }

    // 2. BotServiceManager SECOND — releases its own Node child (bot-runner)
    //    spawned through `host_process::spawn_supervised`. The registry pass
    //    below does not reach this process, so the bot must stop its own
    //    children here.
    if let Some(bot) = app_handle.try_state::<Arc<Mutex<BotServiceManager>>>() {
        let result = tauri::async_runtime::block_on(async {
            BotServiceManager::shutdown_managed(bot.inner().clone()).await
        });
        match result {
            Ok(()) => eprintln!("[shutdown] BotServiceManager stopped"),
            Err(error) => {
                eprintln!("[shutdown] BotServiceManager cleanup incomplete: {error}");
                report.record_failure("BotServiceManager", error);
            }
        }
    }

    // 3. PTY sessions — these are Rust-owned PTYs (not sidecars), but they
    //    can host long-running CLI tools that may have spawned grandchildren
    //    of their own. Killing them before the registry pass keeps the order
    //    consistent: all spawn-source owners release their children first.
    if let Some(pty_state) = app_handle.try_state::<commands::pty::PtyState>() {
        commands::pty::pty_kill_all(&pty_state);
        eprintln!("[shutdown] PTY sessions killed");
    }

    // 4. Legacy SidecarManager FOURTH — may be started by chat_ready.
    //    Stop it before the registry pass so its Drop
    //    semantics get a chance to fire on the live process.
    if let Some(sidecar) = app_handle.try_state::<Arc<Mutex<SidecarManager>>>() {
        let result = tauri::async_runtime::block_on(async {
            let mut guard = sidecar.lock().await;
            guard.stop().await
        });
        match result {
            Ok(()) => eprintln!("[shutdown] Legacy SidecarManager stopped"),
            Err(error) => {
                eprintln!(
                    "[shutdown] Legacy SidecarManager cleanup incomplete: {}",
                    error
                );
                report.record_failure("Legacy SidecarManager", error);
            }
        }
    }

    // 5. SidecarRegistry LAST — multi-sidecar registry
    //    (`registry/lifecycle.rs::spawn_sidecar`). Final pass over the
    //    registry's own handles, gates and retirements; it does not reach
    //    manager, cron or bot hosts, so each root above must confirm its own
    //    Terminal.
    if let Some(state) = app_handle.try_state::<AppState>() {
        let result =
            tauri::async_runtime::block_on(async { state.sidecar_registry.shutdown().await });
        match result {
            Ok(()) => eprintln!("[shutdown] SidecarRegistry shutdown complete"),
            Err(errors) => {
                for error in errors {
                    eprintln!("[shutdown] SidecarRegistry cleanup incomplete: {}", error);
                    report.record_failure("SidecarRegistry", error);
                }
            }
        }
    }

    // Publish the completed report before informational logging. If any earlier
    // cleanup path unwinds, ShutdownAttempt::drop restores Idle so another
    // entrypoint can retry; once finish returns, duplicates replay this exact
    // report and never execute cleanup twice.
    let report = shutdown_attempt.finish(report);

    if let Some(message) = report.clean_success_message() {
        eprintln!("[shutdown] {} (origin={})", message, _origin);
    } else {
        eprintln!(
            "[shutdown] Cleanup incomplete (origin={}): {} failure(s)",
            _origin,
            report.failures().len()
        );
    }

    report
}

// =============================================================================
// Sentry DSN resolution (sync, main process only)
// =============================================================================

/// Trim and filter empty strings from optional values (env vars, API responses).
fn non_empty_trimmed(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// Resolve Sentry DSN: try Worker /config (sync, 2s timeout), fall back to .env.
/// Only called in main process (crashpad guard above).
fn resolve_sentry_dsn() -> Option<String> {
    // 1. Try proxy config (requires network — may fail on first launch)
    if let Some(dsn) = fetch_sentry_dsn_sync() {
        return Some(dsn);
    }

    // 2. Fall back to .env (local dev, or production with SENTRY_DSN baked in)
    non_empty_trimmed(std::env::var("SENTRY_DSN").ok())
}

/// Sync HTTP fetch of SENTRY_DSN from Worker /config endpoint.
/// Short timeout (2s) to avoid blocking app launch.
fn fetch_sentry_dsn_sync() -> Option<String> {
    let auth = sidecar::config::get_sdk_auth_config().ok()?;
    let (base_url, device_id) = match &auth {
        sidecar::config::SdkAuthConfig::Proxy {
            base_url,
            device_id,
        } => (base_url.clone(), device_id.clone()),
        _ => return None,
    };

    let config_url = format!("{}/config", base_url.trim_end_matches('/'));

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .ok()?;

    let response = client
        .get(&config_url)
        .header("Authorization", format!("Bearer {}", device_id))
        .send()
        .ok()?;

    if !response.status().is_success() {
        return None;
    }

    #[derive(serde::Deserialize)]
    struct ConfigResponse {
        sentry_dsn: Option<String>,
    }

    let config: ConfigResponse = response.json().ok()?;
    non_empty_trimmed(config.sentry_dsn)
}

#[cfg(test)]
mod host_process_shutdown_contract {
    use super::*;
    use crate::sidecar::host_process::{test_support, HostProcessOwner};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tauri::test::{mock_builder, mock_context, noop_assets};

    struct ShutdownStateReset;

    impl Drop for ShutdownStateReset {
        fn drop(&mut self) {
            reset_shutdown_state_for_test();
            memory::indexer::reset_node_extractor_lifecycle_to_quiescent_for_test();
        }
    }

    #[tokio::test]
    async fn shutdown_unwind_restores_idle_and_next_entrypoint_retries() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        reset_shutdown_state_for_test();
        let _shutdown_state_reset = ShutdownStateReset;

        let unwind = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _attempt = begin_shutdown_attempt("panic-contract")
                .expect("first shutdown entrypoint must own cleanup");
            panic!("injected shutdown unwind");
        }));
        assert!(unwind.is_err());
        assert!(shutdown_is_idle_for_test());

        let attempt = begin_shutdown_attempt("retry-contract")
            .expect("next entrypoint must regain cleanup authority");
        let mut expected = ShutdownReport::default();
        expected.record_failure("RetryRoot", "retained retry failure");
        let completed = attempt.finish(expected.clone());
        assert_eq!(completed.failures(), expected.failures());

        let duplicate = begin_shutdown_attempt("completed-duplicate")
            .expect_err("completed shutdown must not execute cleanup twice");
        assert!(duplicate.was_duplicate());
        assert_eq!(duplicate.failures(), expected.failures());
    }

    #[tokio::test]
    async fn concurrent_duplicate_while_running_is_transient() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        reset_shutdown_state_for_test();
        let _shutdown_state_reset = ShutdownStateReset;
        let cleanup_runs = Arc::new(AtomicUsize::new(0));
        let winner_runs = Arc::clone(&cleanup_runs);
        let (claimed_tx, claimed_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();

        let winner = std::thread::spawn(move || {
            let attempt =
                begin_shutdown_attempt("concurrent-winner").expect("winner must own cleanup");
            winner_runs.fetch_add(1, Ordering::SeqCst);
            claimed_tx.send(()).expect("publish running claim");
            release_rx.recv().expect("release winning cleanup");
            let mut report = ShutdownReport::default();
            report.record_failure("WinnerRoot", "winner retained failure");
            attempt.finish(report)
        });
        claimed_rx.recv().expect("winner reached Running state");

        let transient = begin_shutdown_attempt("concurrent-loser")
            .expect_err("concurrent duplicate must not run cleanup");
        assert!(transient.was_duplicate());
        assert!(transient
            .failures()
            .iter()
            .any(|failure| failure.contains("still in progress")));
        assert_eq!(cleanup_runs.load(Ordering::SeqCst), 1);

        release_tx.send(()).expect("release winner");
        let completed = winner.join().expect("winner join");
        let duplicate = begin_shutdown_attempt("post-complete-duplicate")
            .expect_err("completed shutdown must remain idempotent");
        assert!(duplicate.was_duplicate());
        assert_eq!(duplicate.failures(), completed.failures());
        assert_eq!(cleanup_runs.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn app_exit_attempts_all_roots_retains_all_errors_and_cannot_claim_clean_success() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        reset_shutdown_state_for_test();
        memory::indexer::reset_node_extractor_lifecycle_to_quiescent_for_test();
        let _shutdown_state_reset = ShutdownStateReset;
        let extractor_admission = memory::indexer::hold_node_extractor_admission_for_test()
            .expect("hold one process-global extractor admission");

        let (registry_lease, mut registry_driver) =
            test_support::controlled(HostProcessOwner::new(8_601).unwrap()).unwrap();
        let (_registry_stdio, registry_control) = registry_lease.publish().into_parts();
        let (manager_lease, mut manager_driver) =
            test_support::controlled(HostProcessOwner::new(8_602).unwrap()).unwrap();
        let (_manager_stdio, manager_control) = manager_lease.publish().into_parts();
        let (cron_lease, mut cron_driver) =
            test_support::controlled(HostProcessOwner::new(8_603).unwrap()).unwrap();
        let (_cron_stdio, cron_control) = cron_lease.publish().into_parts();
        let (bot_lease, mut bot_driver) =
            test_support::controlled(HostProcessOwner::new(8_604).unwrap()).unwrap();
        let (_bot_stdio, bot_control) = bot_lease.publish().into_parts();

        let app_state = AppState::with_max_sidecars(2);
        app_state
            .sidecar_registry
            .insert_host_process_for_contract("exit-registry", 1, registry_control)
            .await;
        let manager = Arc::new(Mutex::new(SidecarManager::new()));
        let (manager_tx, _manager_rx) = tokio::sync::mpsc::channel(1);
        manager
            .lock()
            .await
            .install_host_process_for_contract(manager_control, manager_tx)
            .await;
        let cron = Arc::new(Mutex::new(CronServiceManager::new()));
        let (cron_tx, _cron_rx) = tokio::sync::mpsc::channel(1);
        cron.lock()
            .await
            .install_host_process_for_contract(cron_control, cron_tx);
        let bot = Arc::new(Mutex::new(BotServiceManager::new()));
        let (bot_tx, _bot_rx) = tokio::sync::mpsc::channel(1);
        bot.lock()
            .await
            .install_host_process_for_contract(bot_control, bot_tx);

        let app = mock_builder()
            .manage(app_state)
            .manage(manager)
            .manage(cron)
            .manage(bot)
            .manage(commands::pty::PtyState::default())
            .build(mock_context(noop_assets()))
            .unwrap();
        let app_handle = app.handle().clone();
        let duplicate_handle = app.handle().clone();
        let host_lifecycle = commands::auth::lock_restart_transaction().await;
        let shutdown_started = std::time::Instant::now();
        let shutdown = tokio::task::spawn_blocking(move || run_shutdown(&app_handle, "contract"));
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            while !shutdown_is_running_for_test() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("shutdown did not reach the shared lifecycle lock");
        cron_driver.assert_no_termination_request();
        bot_driver.assert_no_termination_request();
        manager_driver.assert_no_termination_request();
        registry_driver.assert_no_termination_request();
        drop(host_lifecycle);
        let drive = async {
            tokio::join!(
                cron_driver.answer_unconfirmed("exit cron failure"),
                bot_driver.answer_unconfirmed("exit bot failure"),
                manager_driver.answer_unconfirmed("exit manager failure"),
                registry_driver.answer_unconfirmed("exit registry failure"),
            );
        };
        let (report, ()) = tokio::join!(shutdown, drive);
        let report = report.unwrap();

        assert_eq!(cron_driver.termination_requests_observed(), 1);
        assert_eq!(bot_driver.termination_requests_observed(), 1);
        assert_eq!(manager_driver.termination_requests_observed(), 1);
        assert_eq!(registry_driver.termination_requests_observed(), 1);
        assert!(shutdown_started.elapsed() < std::time::Duration::from_secs(5));
        assert_eq!(report.failures().len(), 5);
        assert!(report
            .failures()
            .iter()
            .any(|failure| failure.contains("NodeExtractor")
                && failure.contains("drain remained unconfirmed after deadline")));
        assert!(report
            .failures()
            .iter()
            .any(|failure| failure.contains("exit cron failure")));
        assert!(report
            .failures()
            .iter()
            .any(|failure| failure.contains("exit manager failure")));
        assert!(report
            .failures()
            .iter()
            .any(|failure| failure.contains("exit bot failure")));
        assert!(report
            .failures()
            .iter()
            .any(|failure| failure.contains("exit registry failure")));
        assert!(!report.is_clean());
        assert!(report.clean_success_message().is_none());
        let extractor_snapshot = memory::indexer::extractor_lifecycle_snapshot();
        assert!(extractor_snapshot.fenced);
        assert_eq!(extractor_snapshot.admitted, 1);

        let duplicate = tokio::task::spawn_blocking(move || {
            run_shutdown(&duplicate_handle, "contract-duplicate")
        })
        .await
        .unwrap();
        assert!(duplicate.was_duplicate());
        assert!(!duplicate.is_clean());
        assert_eq!(duplicate.failures(), report.failures());
        assert!(duplicate.clean_success_message().is_none());
        assert_eq!(cron_driver.termination_requests_observed(), 1);
        assert_eq!(bot_driver.termination_requests_observed(), 1);
        assert_eq!(manager_driver.termination_requests_observed(), 1);
        assert_eq!(registry_driver.termination_requests_observed(), 1);
        drop(extractor_admission);
    }
}
