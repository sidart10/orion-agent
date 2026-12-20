//! Event routing - stdout/stderr readers and window event emission
//!
//! Contains the stdout reader that parses sidecar events and routes them
//! to the appropriate Tauri window, plus the stderr reader for logging.
//! Only compiled in non-test builds.

use std::collections::HashMap;
use std::sync::Arc;
use tauri::Emitter;
#[cfg(not(test))]
use tauri::Manager;
#[cfg(not(test))]
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::sync::RwLock;

use super::super::events::SidecarEvent;
use super::super::host_process::HostProcessControl;
#[cfg(not(test))]
use super::super::host_protocol::sanitized_host_stderr_metadata;
use super::super::host_protocol::{
    await_validated_host_birth, HostProtocolError, HostProtocolValidator,
};
use super::{FenceSidecarGenerationError, SidecarRegistry};
#[cfg(not(test))]
use super::super::types::SidecarCommand;
use super::handle::SidecarHandle;
#[cfg(not(test))]
use super::memory_invoke;
#[cfg(not(test))]
use std::sync::Mutex as StdMutex;
#[cfg(not(test))]
use tokio::time::{timeout, Duration};

// =============================================================================
// P0-1 (PLAN-mcp-production-grade-connection): window-agnostic AppHandle
// =============================================================================
//
// OAuth/browser events must reach the app shell even when NO sidecar owns a
// Tauri `Window` (the window-less `__system__` OAuth path). `app.opener().open_url()`
// and `app.emit()` only need an `AppHandle`, which is process-global — there is
// no reason to couple them to a sidecar window. This OnceLock is set once at
// setup (see `start_task_run_message_flusher`, called from lib.rs).
#[cfg(not(test))]
static ROUTING_APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// Resolve an `AppHandle` for window-agnostic emits / `shell.open`. Prefers the
/// process-global handle set at setup; falls back to any sidecar window's
/// handle for safety if the global was somehow never set. (P0-1)
#[cfg(not(test))]
async fn resolve_app_handle(
    sidecars: &Arc<RwLock<HashMap<String, SidecarHandle>>>,
) -> Option<tauri::AppHandle> {
    if let Some(app) = ROUTING_APP_HANDLE.get() {
        return Some(app.clone());
    }
    let sidecars_read = sidecars.read().await;
    sidecars_read
        .values()
        .find_map(|h| h.get_window().map(|w| w.app_handle().clone()))
}

/// The removed loose-ready probe can never establish protocol-3 birth.
/// Retained only as a regression assertion for the old signal shape.
#[cfg(test)]
fn is_ready_line(line: &str) -> bool {
    let _ = line;
    false
}

// =============================================================================
// IMPL-002: 50ms batcher for taskRunMessageAppended (plan pre-mortem #5)
// =============================================================================
//
// High-frequency transcript events from dense tool loops are coalesced per
// run_id. Never batched ACROSS run_ids — UI selectors are keyed per run
// and a merged batch would force every panel to re-filter.
//
// Keyed by run_id (NOT conversation_id) because runs broadcast to all
// windows: the task panel can live anywhere.

/// One buffered message payload awaiting the next 50ms flush tick.
#[cfg(not(test))]
#[derive(Debug, Clone, serde::Serialize)]
struct BufferedTaskRunMessage {
    seq: i64,
    #[serde(rename = "type")]
    message_type: String,
    tool: Option<String>,
    #[serde(rename = "inputJson")]
    input_json: Option<String>,
    #[serde(rename = "outputJson")]
    output_json: Option<String>,
    content: Option<String>,
    #[serde(rename = "isError")]
    is_error: Option<bool>,
    #[serde(rename = "createdAt")]
    created_at: Option<String>,
}

/// Per-run pending buffer. Drained by the 50ms flush task into a single
/// `orion://taskRun/messageAppended` emit per run_id.
#[cfg(not(test))]
static TASK_RUN_MESSAGE_BUFFER: std::sync::LazyLock<
    StdMutex<HashMap<String, Vec<BufferedTaskRunMessage>>>,
> = std::sync::LazyLock::new(|| StdMutex::new(HashMap::new()));

/// Flush interval for the per-run batcher.
#[cfg(not(test))]
const TASK_RUN_FLUSH_MS: u64 = 50;

/// Start the 50ms flush task. Called once from `run()` in lib.rs after the
/// Tauri app handle is available. Subsequent calls are no-ops.
#[cfg(not(test))]
pub fn start_task_run_message_flusher(app: tauri::AppHandle) {
    // P0-1: stash the process-global AppHandle for window-agnostic OAuth/browser
    // routing (resolve_app_handle). This is the routing module's setup hook —
    // called once from lib.rs with the app handle — so it doubles as the place
    // to seed ROUTING_APP_HANDLE. Set unconditionally (before the STARTED guard).
    let _ = ROUTING_APP_HANDLE.set(app.clone());

    static STARTED: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }

    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(TASK_RUN_FLUSH_MS));
        // Skip the initial tick fired immediately at start_at.
        interval.tick().await;
        loop {
            interval.tick().await;
            drain_task_run_message_buffer(&app);
        }
    });
}

/// Snapshot + clear the per-run buffer, emit one event per run_id.
#[cfg(not(test))]
fn drain_task_run_message_buffer(app: &tauri::AppHandle) {
    let snapshot: HashMap<String, Vec<BufferedTaskRunMessage>> = {
        let mut guard = match TASK_RUN_MESSAGE_BUFFER.lock() {
            Ok(g) => g,
            Err(poisoned) => {
                eprintln!("[task-run-batcher] Buffer mutex poisoned — resetting");
                poisoned.into_inner()
            }
        };
        if guard.is_empty() {
            return;
        }
        std::mem::take(&mut *guard)
    };

    for (run_id, messages) in snapshot {
        if messages.is_empty() {
            continue;
        }
        let payload = serde_json::json!({
            "runId": run_id,
            "messages": messages,
        });
        if let Err(e) = app.emit("orion://taskRun/messageAppended", &payload) {
            eprintln!("[task-run-batcher] emit failed for run {}: {}", run_id, e);
        }
    }
}

/// Push a taskRunMessageAppended event into the per-run buffer. The 50ms
/// flusher drains it on the next tick.
#[cfg(not(test))]
fn enqueue_task_run_message(
    run_id: String,
    seq: i64,
    message_type: String,
    tool: Option<String>,
    input_json: Option<String>,
    output_json: Option<String>,
    content: Option<String>,
    is_error: Option<bool>,
    created_at: Option<String>,
) {
    let msg = BufferedTaskRunMessage {
        seq,
        message_type,
        tool,
        input_json,
        output_json,
        content,
        is_error,
        created_at,
    };
    let mut guard = match TASK_RUN_MESSAGE_BUFFER.lock() {
        Ok(g) => g,
        Err(poisoned) => {
            eprintln!("[task-run-batcher] Buffer mutex poisoned on push — resetting");
            poisoned.into_inner()
        }
    };
    guard.entry(run_id).or_insert_with(Vec::new).push(msg);
}

/// Semaphore with 1 permit: serializes concurrent ONNX inference calls.
/// Without this, 3 concurrent sessions each running memory_invoke would
/// compete for CPU on the blocking thread pool, causing timeouts.
#[cfg(not(test))]
static MEMORY_SEMAPHORE: std::sync::LazyLock<tokio::sync::Semaphore> =
    std::sync::LazyLock::new(|| tokio::sync::Semaphore::new(1));

/// True only for memory-invoke commands that perform local embedding/ONNX work.
///
/// Most `memory_*` commands are simple SQLite reads/writes. Putting those behind
/// the single ONNX semaphore can make lightweight tools such as `user_profile`
/// wait behind long semantic searches, which then surfaces as JS-side invoke
/// timeouts instead of structured Rust replies.
pub(crate) fn memory_invoke_needs_onnx(command_name: &str) -> bool {
    matches!(
        command_name,
        "memory_search"
            | "memorySearch"
            | "memory_store"
            | "memoryStore"
            | "memory_embed_pending"
            | "memoryEmbedPending"
            | "memory_update_chunk_text"
            | "memoryUpdateChunkText"
    )
}

fn is_verbose() -> bool {
    static VERBOSE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *VERBOSE.get_or_init(|| std::env::var("ORION_SDK_VERBOSE").is_ok())
}

/// Stdout reader for a specific conversation's sidecar.
/// Routes events to the conversation's window via registry lookup.
/// Terminate/reap the exact runtime source generation once its stdout closes.
/// The registry's exact-generation retirement is the sole cleanup authority;
/// direct control fallback is reserved for the case where the registry never
/// claimed this generation, preserving exactly-once cleanup ownership.
async fn fence_or_terminate_runtime_source(
    registry: &SidecarRegistry,
    conversation_id: &str,
    process_generation: u64,
    source_control: &HostProcessControl,
    reason: &str,
) {
    if let Err(cleanup_error) = registry
        .fence_sidecar_generation(conversation_id, process_generation)
        .await
    {
        let source_was_not_claimed =
            matches!(cleanup_error, FenceSidecarGenerationError::NotClaimed(_));
        eprintln!(
            "[sidecar] child diagnostic: role=registry generation={} event={}_cleanup_failed error={}",
            process_generation,
            reason,
            cleanup_error.message()
        );
        // `Attempted` means the registry claimed the exact owner and already
        // exercised its sole cleanup authority. Direct fallback is reserved
        // for `NotClaimed`, preserving exactly-once cleanup ownership.
        if source_was_not_claimed {
            let owner = source_control.owner();
            if let Err(direct_error) = source_control.terminate(owner).await {
                eprintln!(
                    "[sidecar] child diagnostic: role=registry generation={} event={}_direct_cleanup_failed error={}",
                    process_generation, reason, direct_error
                );
            }
        }
    }
}

pub(crate) async fn stdout_reader_for_conversation<R>(
    stdout: R,
    conversation_id: String,
    process_generation: u64,
    registry: SidecarRegistry,
    // Captured at spawn so EOF cleanup can fall back to direct termination
    // even when the registry never claimed this generation.
    source_control: HostProcessControl,
    // RC1 robust fix: this sidecar's OWN stdin sender (clone of the command
    // channel), captured at spawn time. memory-invoke replies are delivered on
    // it directly so they never depend on the handle still being in `sidecars`.
    reply_tx: tokio::sync::mpsc::Sender<String>,
    birth: super::super::config::HostBirthSnapshotV1,
    startup_tx: tokio::sync::oneshot::Sender<Result<(), HostProtocolError>>,
    handoff_rx: tokio::sync::oneshot::Receiver<()>,
) where
    R: AsyncRead + Unpin,
{
    let sidecars = Arc::clone(&registry.sidecars);
    let reader = BufReader::new(stdout);
    let mut lines = reader.lines();
    let mut validator = HostProtocolValidator::new(&birth);
    if !await_validated_host_birth(&mut lines, &mut validator, startup_tx, handoff_rx).await {
        eprintln!(
            "[sidecar] child diagnostic: role=registry generation={} event=startup_rejected",
            process_generation
        );
        return;
    }

    while let Ok(Some(line)) = lines.next_line().await {
        if is_verbose() {
            eprintln!(
                "[sidecar] child diagnostic: role=registry generation={} event=stdout bytes={}",
                process_generation,
                line.len()
            );
        }

        // Parse the event
        let event: SidecarEvent = match serde_json::from_str(&line) {
            Ok(e) => e,
            Err(_) => {
                eprintln!(
                    "[sidecar] child diagnostic: role=registry generation={} event=parse_error bytes={}",
                    process_generation,
                    line.len()
                );
                sentry::capture_message("Sidecar parse error", sentry::Level::Warning);
                continue;
            }
        };

        if matches!(
            event,
            SidecarEvent::Hello { .. } | SidecarEvent::Ready { .. }
        ) {
            eprintln!(
                "[sidecar] child diagnostic: role=registry generation={} event=post_handoff_handshake_dropped",
                process_generation
            );
            continue;
        }

        // Route event to window
        #[cfg(not(test))]
        route_event_to_window(
            &sidecars,
            &conversation_id,
            process_generation,
            &event,
            &reply_tx,
        )
        .await;
        #[cfg(test)]
        let _ = (
            &sidecars,
            &conversation_id,
            process_generation,
            &event,
            &reply_tx,
        );
    }

    // Sidecar process has exited — capture active request and window, determine
    // staleness, mark handle as dead, then emit synthetic error AFTER releasing
    // the write lock. (Same lock-drop-before-emit discipline as route_event_to_window.)
    //
    // Staleness check MUST happen BEFORE mark_process_exited() clears active_request.
    // Three cases:
    //   1. Normal completion: Phase 1 q.close() already cleared active_request → None → stale (suppress)
    //   2. Real crash: active_request = Some(this_request_id) → not stale (emit)
    //   3. Stale retry: a new query set a different active_request → stale (suppress)
    let crash_context =
        mark_process_exited_for_generation(&sidecars, &conversation_id, process_generation).await;
    // Eagerly terminate/reap the exact dead generation instead of leaving a
    // fenced dead handle holding an unreaped child until the next touch.
    fence_or_terminate_runtime_source(
        &registry,
        &conversation_id,
        process_generation,
        &source_control,
        "runtime_eof",
    )
    .await;

    // Synthesize terminal error event for the outstanding request (GAP-1 fix)
    if let Some((Some(request_id), Some(window), is_stale)) = crash_context {
        if is_stale {
            eprintln!(
                "[sidecar] child diagnostic: role=registry generation={} event=stale_crash_suppressed",
                process_generation
            );
        } else {
            eprintln!(
                "[sidecar] child diagnostic: role=registry generation={} event=synthetic_crash",
                process_generation
            );
            let _ = window.emit(
                "orion://session/error",
                serde_json::json!({
                    "conversationId": conversation_id,
                    "requestId": request_id,
                    "code": "SIDECAR_CRASHED",
                    "message": "Sidecar process exited unexpectedly",
                    "recoverable": false,
                }),
            );
        }
    }
}

async fn mark_process_exited_for_generation(
    sidecars: &Arc<RwLock<HashMap<String, SidecarHandle>>>,
    conversation_id: &str,
    process_generation: u64,
) -> Option<(Option<String>, Option<tauri::Window>, bool)> {
    let mut sidecars_write = sidecars.write().await;
    match sidecars_write.get_mut(conversation_id) {
        Some(handle) if handle.process_generation() == process_generation => {
            let active_request_id = handle.get_active_request().map(str::to_string);
            let window = handle.get_window().cloned();
            let is_stale = active_request_id.is_none();
            handle.mark_process_exited();
            eprintln!(
                "[sidecar] child diagnostic: role=registry generation={} event={}",
                process_generation,
                if is_stale {
                    "stdout_closed_stale"
                } else {
                    "stdout_closed_active"
                }
            );
            Some((active_request_id, window, is_stale))
        }
        Some(handle) => {
            eprintln!(
                "[sidecar] child diagnostic: role=registry generation={} event=stdout_closed_replaced current_generation={}",
                process_generation,
                handle.process_generation()
            );
            None
        }
        None => {
            eprintln!(
                "[sidecar] child diagnostic: role=registry generation={} event=stdout_closed_removed",
                process_generation
            );
            None
        }
    }
}

/// B7 (#587 Phase A): the sidecar's `conversationId` on a permission request
/// is advisory. The registry's routed conversation id is authoritative: a
/// null payload adopts it, an equal payload confirms it, and a non-null
/// mismatch is rejected so a prompt can never be answered from another
/// session.
fn resolve_permission_conversation_id(routed: &str, payload: Option<&str>) -> Option<String> {
    match payload.map(str::trim) {
        None | Some("") => Some(routed.to_string()),
        Some(value) if value == routed => Some(value.to_string()),
        Some(_) => None,
    }
}

fn canonical_permission_tool_key<'a>(
    tool_key: &'a Option<String>,
    server_name: &Option<String>,
    tool_name: &str,
) -> Option<&'a str> {
    let key = tool_key.as_deref()?;
    let valid_segment = |value: &str| {
        !value.is_empty()
            && value
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | ':' | '-'))
    };
    if let Some(name) = key.strip_prefix("builtin::") {
        return (server_name.is_none() && tool_name == name && valid_segment(name)).then_some(key);
    }
    let rest = key.strip_prefix("mcp__")?;
    let (server, tool) = rest.split_once("__")?;
    (server_name.as_deref() == Some(server)
        && tool_name == key
        && valid_segment(server)
        && valid_segment(tool))
    .then_some(key)
}

/// Deliver the internal lineage response to the waiter owned by the source
/// conversation's registry handle. This is deliberately separate from window
/// routing so the control response cannot fall through to desktop emission.
async fn route_session_lineage_prepared(
    sidecars: &Arc<RwLock<HashMap<String, SidecarHandle>>>,
    conversation_id: &str,
    reader_process_generation: u64,
    event: &SidecarEvent,
) -> bool {
    let SidecarEvent::SessionLineagePrepared {
        id,
        execution_owner_conversation_id,
        process_generation,
        ..
    } = event
    else {
        return false;
    };
    let sidecars_read = sidecars.read().await;
    let Some(handle) = sidecars_read.get(conversation_id) else {
        return false;
    };
    if handle.conversation_id != conversation_id
        || handle.process_generation() != reader_process_generation
        || execution_owner_conversation_id != conversation_id
        || process_generation != &handle.process_generation().to_string()
    {
        return false;
    }
    let response_json = serde_json::to_value(event)
        .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
    handle.route_response(id, response_json).await
}

async fn route_pi_project_switch_archived(
    sidecars: &Arc<RwLock<HashMap<String, SidecarHandle>>>,
    conversation_id: &str,
    reader_process_generation: u64,
    event: &SidecarEvent,
) -> bool {
    let SidecarEvent::PiProjectSwitchArchived {
        id,
        conversation_id: response_conversation_id,
        execution_owner_conversation_id,
        process_generation,
        ..
    } = event
    else {
        return false;
    };
    let sidecars_read = sidecars.read().await;
    let Some(handle) = sidecars_read.get(conversation_id) else {
        return false;
    };
    if handle.conversation_id != conversation_id
        || handle.process_generation() != reader_process_generation
        || response_conversation_id != conversation_id
        || execution_owner_conversation_id != conversation_id
        || process_generation != &handle.process_generation().to_string()
    {
        return false;
    }
    let response_json = serde_json::to_value(event)
        .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
    handle.route_response(id, response_json).await
}

struct TerminalRouteClaim {
    window: Option<tauri::Window>,
}

/// Atomically claim the exact active query lease and clone its window while
/// holding the registry write lock. The caller must release this helper before
/// emitting; kill/retirement then observe an empty lease and cannot synthesize
/// a second terminal notification.
async fn claim_terminal_route(
    sidecars: &Arc<RwLock<HashMap<String, SidecarHandle>>>,
    conversation_id: &str,
    reader_process_generation: u64,
    request_id: &str,
) -> Option<TerminalRouteClaim> {
    let mut sidecars_write = sidecars.write().await;
    let Some(handle) = sidecars_write
        .get_mut(conversation_id)
        .filter(|handle| handle.process_generation() == reader_process_generation)
    else {
        eprintln!(
            "[sidecar:{}] No exact handle found for terminal request {}",
            conversation_id, request_id
        );
        return None;
    };
    let active_request = handle.get_active_request().map(str::to_owned);
    if !handle.claim_terminal_query_lease(request_id, reader_process_generation) {
        eprintln!(
            "[sidecar:{}] Discarding stale terminal event for request {} (active: {:?})",
            conversation_id, request_id, active_request
        );
        return None;
    }
    Some(TerminalRouteClaim {
        window: handle.get_window().cloned(),
    })
}

/// Route a sidecar event to the appropriate window.
/// Looks up the window from the registry and emits the event with conversationId.
#[cfg(not(test))]
pub(crate) async fn route_event_to_window(
    sidecars: &Arc<RwLock<HashMap<String, SidecarHandle>>>,
    conversation_id: &str,
    reader_process_generation: u64,
    event: &SidecarEvent,
    // RC1 robust fix: the originating sidecar's own stdin sender (threaded from
    // the reader, captured at spawn time). Used to deliver InvokeMemoryResult on
    // the source channel directly — independent of the registry map.
    source_reply_tx: &tokio::sync::mpsc::Sender<String>,
) {
    // Do not require the reader's handle to be present globally here. The
    // reader starts before registry publication, and InvokeMemoryRequest owns a
    // captured reply channel specifically so it remains routable before
    // publication or after eviction. Every handle-mutating/response-routing
    // branch below performs its own exact-generation check instead.
    // Early-exit match: events handled internally, NOT forwarded to the frontend window.
    //   - Hello: protocol handshake (T3.1)
    //   - PluginResult: routed to waiting send_command_with_response callers
    //   - InvokeMemoryRequest: handled via memory_invoke bridge (Epic 6)
    //   - Feedback events: log and discard
    match event {
        SidecarEvent::Hello {
            protocol_version,
            sdk_version,
            sidecar_version,
            ..
        } => {
            // T3.1: Store protocol version in handle for later diagnostics
            {
                let mut sidecars_write = sidecars.write().await;
                if let Some(handle) = sidecars_write
                    .get_mut(conversation_id)
                    .filter(|handle| handle.process_generation() == reader_process_generation)
                {
                    handle.protocol_version = Some(*protocol_version);
                }
            }
            if *protocol_version != crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION {
                eprintln!(
                    "[sidecar:{}] WARNING: Protocol version mismatch! Got {}, expected {}",
                    conversation_id,
                    protocol_version,
                    crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION
                );
            } else {
                eprintln!(
                    "[sidecar:{}] Protocol v{} handshake OK (SDK: {}, Sidecar: {})",
                    conversation_id, protocol_version, sdk_version, sidecar_version
                );
            }
            return; // Don't emit to window
        }
        // Phase 4: Task prompt generation results — route to waiting caller
        SidecarEvent::TaskPromptGenerated { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] TaskPromptGenerated {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to window
        }
        // Plugin management results — route to waiting send_command_with_response callers
        SidecarEvent::PluginResult { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] Plugin response {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to window
        }
        // Autopilot control acknowledgments are internal request/response
        // receipts. Route them to the exact waiting Tauri command.
        SidecarEvent::AutopilotFired { id, .. }
        | SidecarEvent::AutopilotProposalAccepted { id, .. }
        | SidecarEvent::AutopilotProposalDismissed { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] Autopilot response {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to a frontend window
        }
        SidecarEvent::PermissionPrepared { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let _ = handle.route_response(id, response_json).await;
            }
            return;
        }
        SidecarEvent::SessionLineagePrepared { .. } => {
            let _ = route_session_lineage_prepared(
                sidecars,
                conversation_id,
                reader_process_generation,
                event,
            )
            .await;
            return;
        }
        SidecarEvent::PiProjectSwitchArchived { .. } => {
            let _ = route_pi_project_switch_archived(
                sidecars,
                conversation_id,
                reader_process_generation,
                event,
            )
            .await;
            return;
        }
        SidecarEvent::AccessPolicyDiagnostics { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let _ = handle.route_response(id, response_json).await;
            }
            return;
        }
        // IMPL-019c: OrionBridge tools.invoke result — route to the waiting
        // canvas_bridge_tool_call command via send_command_with_response.
        SidecarEvent::CanvasBridgeToolResult { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] Canvas bridge tool result {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to window
        }
        SidecarEvent::McpOAuthFlowStarted { id, .. }
        | SidecarEvent::McpOAuthDisconnected { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] MCP OAuth response {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to window
        }
        SidecarEvent::McpOAuthError { id: Some(id), .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] MCP OAuth error {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to window
        }
        // IMPL-006: Status query responses are id-keyed (not server-scoped) and
        // are routed back to the awaiting send_command_with_response future via
        // the per-handle response router.
        SidecarEvent::McpOAuthStatusList { id, .. } | SidecarEvent::McpOAuthStatus { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] MCP OAuth status response {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to window
        }
        // P5.2 (G8): id-keyed response to `list_mcp_server_tools` — routed
        // back to the awaiting send_command_with_response future. Same shape
        // as the McpOAuthStatusList arm above.
        SidecarEvent::McpServerToolsList { id, .. } => {
            let sidecars_read = sidecars.read().await;
            if let Some(handle) = sidecars_read
                .get(conversation_id)
                .filter(|handle| handle.process_generation() == reader_process_generation)
            {
                let response_json = serde_json::to_value(event)
                    .unwrap_or_else(|_| serde_json::json!({"error": "Failed to serialize event"}));
                let routed = handle.route_response(id, response_json).await;
                if !routed {
                    eprintln!(
                        "[sidecar:{}] MCP server tools response {} had no waiting receiver",
                        conversation_id, id
                    );
                }
            }
            return; // Don't emit to window
        }
        // McpToolsDiscovered: broadcast the discovered server and tools as
        // orion://mcpToolsDiscovered (through the AppHandle of any
        // window-bearing handle) so an open ToolPermissions panel refreshes.
        // No rows are written; per-tool rules live in tool_access_rules.
        SidecarEvent::McpToolsDiscovered { server, tools } => {
            let window_opt = {
                let sidecars_read = sidecars.read().await;
                sidecars_read.values().find_map(|h| h.get_window().cloned())
            };
            if let Some(window) = window_opt {
                let app = window.app_handle();
                let payload = serde_json::json!({
                    "server": server,
                    "tools": tools,
                });
                if let Err(e) = app.emit("orion://mcpToolsDiscovered", &payload) {
                    eprintln!(
                        "[sidecar:{}] mcpToolsDiscovered emit failed: {}",
                        conversation_id, e
                    );
                }
            }
            return;
        }
        // IMPL-006 P0-13: Server-scoped OAuth events broadcast to ALL windows
        // so Settings UI in any window can receive them. Per
        // sdk-ipc-naming-convention.md, the Tauri event name is camelCase
        // matching the SidecarEvent variant tag (mcpOAuthSuccess /
        // mcpOAuthError / mcpOAuthRedirect).
        //
        // McpOAuthError WITHOUT an id is treated as a server-scoped UI event
        // (the id-keyed branch above handles request/response correlation).
        SidecarEvent::McpOAuthSuccess { server } => {
            // P0-1: resolve the AppHandle globally (not via a sidecar window) so
            // OAuth UI events reach Settings/Studio even with no window-bearing
            // sidecar (the `__system__` OAuth path).
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "server": server });
                if let Err(e) = app.emit("orion://mcpOAuth/success", &payload) {
                    eprintln!(
                        "[sidecar:{}] mcpOAuthSuccess emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] mcpOAuthSuccess: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::McpOAuthError {
            id: None,
            server,
            code,
            message,
        } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({
                    "server": server,
                    "code": code,
                    "message": message,
                });
                if let Err(e) = app.emit("orion://mcpOAuth/error", &payload) {
                    eprintln!(
                        "[sidecar:{}] mcpOAuthError emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] mcpOAuthError: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::McpOAuthLaunchBrowser { server, auth_url } => {
            // P0-1: browser launch needs only an AppHandle, NOT a sidecar window.
            // Previously this searched sidecars for a window and silently no-op'd
            // when none had one (the window-less `__system__` OAuth path), so the
            // redirect was emitted but the browser never opened — connectors were
            // left with a code-verifier and no token. Resolve the AppHandle
            // globally and open unconditionally.
            let Some(app) = resolve_app_handle(&sidecars).await else {
                eprintln!(
                    "[sidecar:{}] mcpOAuthLaunchBrowser: no AppHandle available for {} — cannot open browser",
                    conversation_id, server
                );
                return;
            };
            // IPC payload to all windows is {server} only. Browser launch happens
            // in this Rust handler via opener.open_url(); auth_url (with state +
            // code_challenge) is NEVER broadcast.
            if let Err(e) = app.opener().open_url(auth_url, None::<&str>) {
                eprintln!(
                    "[sidecar:{}] mcpOAuthLaunchBrowser opener.open_url failed for {}: {}",
                    conversation_id, server, e
                );
                let err_payload = serde_json::json!({
                    "server": &server,
                    "code": "browser_launch_failed",
                    "message": e.to_string(),
                });
                if let Err(emit_err) = app.emit("orion://mcpOAuth/error", &err_payload) {
                    eprintln!(
                        "[sidecar:{}] mcpOAuthError emit (after opener.open_url failure) failed: {}",
                        conversation_id, emit_err
                    );
                }
                return;
            }
            let payload = serde_json::json!({ "server": &server });
            if let Err(e) = app.emit("orion://mcpOAuth/redirect", &payload) {
                eprintln!(
                    "[sidecar:{}] mcpOAuthRedirect emit failed: {}",
                    conversation_id, e
                );
            }
            return;
        }
        SidecarEvent::McpOAuthRedirect { server } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "server": &server });
                if let Err(e) = app.emit("orion://mcpOAuth/redirect", &payload) {
                    eprintln!(
                        "[sidecar:{}] mcpOAuthRedirect emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] mcpOAuthRedirect: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        // VAL-003: Codex ("Sign in with ChatGPT") OAuth browser launch. Mirrors
        // the McpOAuthLaunchBrowser arm above: browser launch needs only an
        // AppHandle (NOT a sidecar window — the `__system__` Codex login path is
        // window-less). The auth URL carries `state` + `code_challenge` so it is
        // opened HERE in Rust and never forwarded to the frontend.
        SidecarEvent::CodexOAuthLaunchBrowser { url } => {
            let Some(app) = resolve_app_handle(&sidecars).await else {
                eprintln!(
                    "[sidecar:{}] codexOAuthLaunchBrowser: no AppHandle available — cannot open browser",
                    conversation_id
                );
                return;
            };
            if let Err(e) = app.opener().open_url(url, None::<&str>) {
                eprintln!(
                    "[sidecar:{}] codexOAuthLaunchBrowser opener.open_url failed: {}",
                    conversation_id, e
                );
                let err_payload = serde_json::json!({
                    "message": e.to_string(),
                });
                if let Err(emit_err) = app.emit("orion://codexOAuth/error", &err_payload) {
                    eprintln!(
                        "[sidecar:{}] codexOAuthError emit (after opener.open_url failure) failed: {}",
                        conversation_id, emit_err
                    );
                }
            }
            return;
        }
        SidecarEvent::CodexOAuthProgress { message } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "message": &message });
                if let Err(e) = app.emit("orion://codexOAuth/progress", &payload) {
                    eprintln!(
                        "[sidecar:{}] codexOAuthProgress emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] codexOAuthProgress: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::CodexOAuthComplete { success } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "success": success });
                if let Err(e) = app.emit("orion://codexOAuth/complete", &payload) {
                    eprintln!(
                        "[sidecar:{}] codexOAuthComplete emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] codexOAuthComplete: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::CodexOAuthError { message, id } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "message": &message, "id": id });
                if let Err(e) = app.emit("orion://codexOAuth/error", &payload) {
                    eprintln!(
                        "[sidecar:{}] codexOAuthError emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] codexOAuthError: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::CodexOAuthDisconnected { id, removed } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "id": id, "removed": removed });
                if let Err(e) = app.emit("orion://codexOAuth/disconnected", &payload) {
                    eprintln!(
                        "[sidecar:{}] codexOAuthDisconnected emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] codexOAuthDisconnected: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::AnthropicOAuthLaunchBrowser { url } => {
            let Some(app) = resolve_app_handle(&sidecars).await else {
                eprintln!(
                    "[sidecar:{}] anthropicOAuthLaunchBrowser: no AppHandle available — cannot open browser",
                    conversation_id
                );
                return;
            };
            if let Err(e) = app.opener().open_url(url, None::<&str>) {
                eprintln!(
                    "[sidecar:{}] anthropicOAuthLaunchBrowser opener.open_url failed: {}",
                    conversation_id, e
                );
                let err_payload = serde_json::json!({
                    "message": e.to_string(),
                });
                if let Err(emit_err) = app.emit("orion://anthropicOAuth/error", &err_payload) {
                    eprintln!(
                        "[sidecar:{}] anthropicOAuthError emit (after opener.open_url failure) failed: {}",
                        conversation_id, emit_err
                    );
                }
            }
            return;
        }
        SidecarEvent::AnthropicOAuthProgress { message } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "message": &message });
                if let Err(e) = app.emit("orion://anthropicOAuth/progress", &payload) {
                    eprintln!(
                        "[sidecar:{}] anthropicOAuthProgress emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] anthropicOAuthProgress: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::AnthropicOAuthComplete { success } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "success": success });
                if let Err(e) = app.emit("orion://anthropicOAuth/complete", &payload) {
                    eprintln!(
                        "[sidecar:{}] anthropicOAuthComplete emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] anthropicOAuthComplete: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::AnthropicOAuthError { message, id } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "message": &message, "id": id });
                if let Err(e) = app.emit("orion://anthropicOAuth/error", &payload) {
                    eprintln!(
                        "[sidecar:{}] anthropicOAuthError emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] anthropicOAuthError: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        SidecarEvent::AnthropicOAuthDisconnected { id, removed } => {
            if let Some(app) = resolve_app_handle(&sidecars).await {
                let payload = serde_json::json!({ "id": id, "removed": removed });
                if let Err(e) = app.emit("orion://anthropicOAuth/disconnected", &payload) {
                    eprintln!(
                        "[sidecar:{}] anthropicOAuthDisconnected emit failed: {}",
                        conversation_id, e
                    );
                }
            } else {
                eprintln!(
                    "[sidecar:{}] anthropicOAuthDisconnected: no AppHandle available",
                    conversation_id
                );
            }
            return;
        }
        // WFS-agent-folder-unification IMPL-012: Broadcast `agentsReloaded` to
        // ALL windows so the frontend `useAgents` hook (src/hooks/useAgents.ts)
        // can refetch on every boot/auth-change/CRUD reconcile. Window-emit
        // pattern mirrors `mcpOAuthSuccess` — no conversation scope, no id-keyed
        // response routing. The frontend listens on `orion://agents/reloaded`.
        SidecarEvent::AgentsReloaded {
            cause,
            scanned,
            inserted,
            replaced,
            deleted,
            total,
            errors,
            error,
        } => {
            let window_opt = {
                let sidecars_read = sidecars.read().await;
                sidecars_read.values().find_map(|h| h.get_window().cloned())
            };
            if let Some(window) = window_opt {
                let app = window.app_handle();
                let payload = serde_json::json!({
                    "cause": cause,
                    "scanned": scanned,
                    "inserted": inserted,
                    "replaced": replaced,
                    "deleted": deleted,
                    "total": total,
                    "errors": errors,
                    "error": error,
                });
                if let Err(e) = app.emit("orion://agents/reloaded", &payload) {
                    eprintln!(
                        "[sidecar:{}] agentsReloaded emit failed: {}",
                        conversation_id, e
                    );
                }
            }
            return;
        }
        // VAL-031 (PLAN-byok-credentials): Broadcast `byokCredentialFailure` to
        // ALL windows so the frontend ByokFailureBanner can offer the one-click
        // Orion-Credits fallback. Window-emit pattern mirrors `agentsReloaded` —
        // no conversation scope, no id-keyed response routing. The frontend
        // listens on `orion://credentials/byok-failure`.
        SidecarEvent::ByokCredentialFailure { provider, reason } => {
            let window_opt = {
                let sidecars_read = sidecars.read().await;
                sidecars_read.values().find_map(|h| h.get_window().cloned())
            };
            if let Some(window) = window_opt {
                let app = window.app_handle();
                let payload = serde_json::json!({
                    "provider": provider,
                    "reason": reason,
                });
                if let Err(e) = app.emit("orion://credentials/byok-failure", &payload) {
                    eprintln!(
                        "[sidecar:{}] byokCredentialFailure emit failed: {}",
                        conversation_id, e
                    );
                }
            }
            return;
        }
        // WFS-agent-folder-unification follow-up (merge-gate fix arch-001): Broadcast
        // `agentMigrationComplete` to ALL windows so the frontend can surface migration
        // outcome (success / dry-run / error) as a toast. Same window-emit pattern as
        // agentsReloaded — emitted on `orion://agents/migrated`. Listening surface is
        // intentionally optional: events are dropped silently if no window is open
        // (e.g. cron-mode boot). Fires only when migration produced work or errored
        // (sdk-runner.mjs gates emission on `migrated > 0 || reason === "error"`).
        SidecarEvent::AgentMigrationComplete {
            cause,
            migrated,
            skipped,
            reason,
            backup_dir,
            archive_dir,
            error,
        } => {
            let window_opt = {
                let sidecars_read = sidecars.read().await;
                sidecars_read.values().find_map(|h| h.get_window().cloned())
            };
            if let Some(window) = window_opt {
                let app = window.app_handle();
                let payload = serde_json::json!({
                    "cause": cause,
                    "migrated": migrated,
                    "skipped": skipped,
                    "reason": reason,
                    "backupDir": backup_dir,
                    "archiveDir": archive_dir,
                    "error": error,
                });
                if let Err(e) = app.emit("orion://agents/migrated", &payload) {
                    eprintln!(
                        "[sidecar:{}] agentMigrationComplete emit failed: {}",
                        conversation_id, e
                    );
                }
            }
            return;
        }
        // Epic 6: Memory invoke bridge -- handle directly, don't forward to frontend
        SidecarEvent::InvokeMemoryRequest { id, command, args } => {
            let conv_id = conversation_id.to_string();
            let invoke_id = id.clone();
            let invoke_id_for_err = id.clone(); // Clone for dropped-reply log (invoke_id is moved into the response command)
            let command_name = command.clone();
            let command_name_for_err = command.clone(); // Clone for timeout error message (command_name is moved into spawn_blocking)
            let args = args.clone();

            // RC1 robust fix (PLAN-restructuring-remediation-2026-06-29): reply on
            // the ORIGINATING sidecar's own stdin sender, threaded from the stdout
            // reader (captured at spawn time in lifecycle.rs). This is the channel
            // of the very sidecar whose stdout produced THIS request, so it is
            // alive for as long as that sidecar is emitting — fully independent of
            // the registry map. The earlier request-time snapshot
            // (`sidecars.get(&conv_id)`) closed the "evicted AFTER snapshot"
            // window but still dropped the reply when the handle was already
            // absent at request time (LRU-evicted while the process lived on, or
            // not yet inserted) — the residual RC1 drop that resurfaced as the
            // JS-side 15s `para_list_entities` timeout. Using the source channel
            // removes the map dependency entirely.
            let reply_tx = source_reply_tx.clone();

            tokio::task::spawn(async move {
                // 8s timeout — well below the JS-side 15s timeout (~7s of
                // margin) so Rust returns a structured error. The deadline
                // covers semaphore wait + blocking work; otherwise an ONNX
                // command queued behind another embedding call could still
                // outlive the JS bridge and surface as "reply likely dropped".
                let result = timeout(Duration::from_secs(8), async move {
                    // Phase 1B: serialize only actual local embedding/ONNX
                    // work. PARA/task/SQL-only memory commands bypass this.
                    let needs_onnx = memory_invoke_needs_onnx(&command_name);
                    let _permit = if needs_onnx {
                        Some(
                            MEMORY_SEMAPHORE
                                .acquire()
                                .await
                                .map_err(|_| "Memory semaphore closed".to_string())?,
                        )
                    } else {
                        None
                    };

                    tokio::task::spawn_blocking(move || {
                        memory_invoke::handle_memory_invoke(&command_name, &args)
                    })
                    .await
                    .map_err(|e| format!("spawn_blocking panicked: {}", e))?
                })
                .await;

                // Send result back to sidecar via stdin
                let (result_val, error_val) = match result {
                    Ok(Ok(value)) => (Some(value), None),
                    Ok(Err(e)) => (None, Some(e)),
                    Err(_) => (
                        None,
                        Some(format!(
                            "Memory invoke timed out after 8s (command: {})",
                            command_name_for_err
                        )),
                    ),
                };

                let response_cmd = SidecarCommand::InvokeMemoryResult {
                    id: invoke_id,
                    result: result_val,
                    error: error_val,
                };

                // Deliver on the channel snapshotted at request time. Serialize
                // to a raw JSON line and send directly (mirrors
                // Registry::broadcast_command) rather than re-looking-up the
                // handle by conv_id, which could already be evicted.
                match serde_json::to_string(&response_cmd) {
                    Ok(json) => {
                        if let Err(e) = reply_tx.send(json).await {
                            eprintln!(
                                "[memory-invoke] Failed to send result on reply channel (closed) for conv_id={} (id={}, command={}): {}",
                                conv_id, invoke_id_for_err, command_name_for_err, e
                            );
                        }
                    }
                    Err(e) => {
                        eprintln!(
                            "[memory-invoke] Failed to serialize InvokeMemoryResult for conv_id={} (id={}, command={}): {}",
                            conv_id, invoke_id_for_err, command_name_for_err, e
                        );
                    }
                }
            });
            return;
        }
        SidecarEvent::FeedbackCreated {
            trace_id, rating, ..
        } => {
            eprintln!(
                "[sidecar:{}] Feedback created: trace={}, rating={}",
                conversation_id, trace_id, rating
            );
            return;
        }
        SidecarEvent::FeedbackError { message } => {
            eprintln!("[sidecar:{}] Feedback error: {}", conversation_id, message);
            return;
        }
        SidecarEvent::Telemetry { ref payload } => {
            eprintln!("[sidecar:{}] Telemetry: {}", conversation_id, payload);
            return; // Fire-and-forget — don't forward to frontend
        }
        // IMPL-007: Active-session registry state transition broadcast.
        // Fans out to ALL active windows on `orion://sessions/broadcast`,
        // independent of conversation_id. Used by Command Center's live
        // session rail (cross-conversation visibility).
        SidecarEvent::SessionBroadcast {
            session_id,
            conversation_id: ev_conv_id,
            state,
            current_tool,
            at,
        } => {
            // Resolve an AppHandle from any one of the registered sidecars'
            // windows. AppHandle::emit() targets ALL listeners across ALL
            // windows — Tauri 2.x semantics; see
            // tauri::Emitter::emit() docstring (registry/routing.rs):
            //   "emits the synchronized event to all webviews".
            //
            // We borrow a window from any handle that has one set; if no
            // sidecar currently has a window registered (cold-start race
            // before any frontend has connected), the broadcast is a no-op.
            // Tauri's emit is fire-and-forget — events are NOT queued for
            // future listeners (verified in tauri-2.10.3/src/manager/mod.rs:
            // emit() iterates webviews_lock().values() at call time only).
            let window_opt = {
                let sidecars_read = sidecars.read().await;
                sidecars_read.values().find_map(|h| h.get_window().cloned())
            };
            match window_opt {
                Some(window) => {
                    let app = window.app_handle();
                    let payload = serde_json::json!({
                        "sessionId": session_id,
                        "conversationId": ev_conv_id,
                        "state": state,
                        "currentTool": current_tool,
                        "at": at,
                    });
                    if let Err(e) = app.emit("orion://sessions/broadcast", &payload) {
                        eprintln!(
                            "[sidecar:{}] sessionBroadcast emit failed: {}",
                            conversation_id, e
                        );
                    } else if is_verbose() {
                        eprintln!(
                            "[sidecar:{}] sessionBroadcast → all-windows: session={} state={}",
                            conversation_id, session_id, state
                        );
                    }
                }
                None => {
                    if is_verbose() {
                        eprintln!(
                            "[sidecar:{}] sessionBroadcast dropped — no windows registered (session={}, state={})",
                            conversation_id, session_id, state
                        );
                    }
                }
            }
            return; // Don't fall through to per-conversation routing.
        }
        // IMPL-002 (WFS-multica-backend-port): Task run events are scoped to
        // a task (and surface in any window with a task panel), NOT to a
        // single conversation. Broadcast to all windows via AppHandle.
        //
        // TaskRunCreated + TaskRunStatusChanged: LOW-frequency — emit
        // immediately without batching.
        //
        // TaskRunMessageAppended: HIGH-frequency — enqueue into the per-run
        // buffer; the 50ms flush task drains it. Never merges across
        // run_ids (keyed per run so UI selectors stay per-run).
        SidecarEvent::TaskRunCreated {
            run_id,
            task_id,
            agent_id,
            created_at,
            source,
        } => {
            if let Some(app) = resolve_app_handle(sidecars).await {
                let payload = serde_json::json!({
                    "runId": run_id,
                    "taskId": task_id,
                    "agentId": agent_id,
                    "createdAt": created_at,
                    "source": source,
                });
                if let Err(e) = app.emit("orion://taskRun/created", &payload) {
                    eprintln!(
                        "[sidecar:{}] taskRunCreated emit failed: {}",
                        conversation_id, e
                    );
                }
            } else if is_verbose() {
                eprintln!(
                    "[sidecar:{}] taskRunCreated dropped — app handle unavailable (run={})",
                    conversation_id, run_id
                );
            }
            return;
        }
        SidecarEvent::TaskRunStatusChanged {
            run_id,
            status,
            previous_status,
        } => {
            if let Some(app) = resolve_app_handle(sidecars).await {
                let payload = serde_json::json!({
                    "runId": run_id,
                    "status": status,
                    "previousStatus": previous_status,
                });
                if let Err(e) = app.emit("orion://taskRun/statusChanged", &payload) {
                    eprintln!(
                        "[sidecar:{}] taskRunStatusChanged emit failed: {}",
                        conversation_id, e
                    );
                }
            }
            return;
        }
        SidecarEvent::TaskRunMessageAppended {
            run_id,
            seq,
            message_type,
            tool,
            input_json,
            output_json,
            content,
            is_error,
            created_at,
        } => {
            enqueue_task_run_message(
                run_id.clone(),
                *seq,
                message_type.clone(),
                tool.clone(),
                input_json.clone(),
                output_json.clone(),
                content.clone(),
                *is_error,
                created_at.clone(),
            );
            return;
        }
        _ => {} // Continue with normal routing for other events
    }

    // Get request ID and check if terminal event
    let (request_id, is_terminal) = match event {
        // The registry reader has no unknown-tag arm; Unknown is dropped here
        // without a log.
        SidecarEvent::Unknown => return,
        SidecarEvent::Text { id, .. } => (id.as_str(), false),
        SidecarEvent::Thinking { id, .. } => (id.as_str(), false),
        SidecarEvent::ToolStarting { id, .. } => (id.as_str(), false),
        SidecarEvent::ToolStart { id, .. } => (id.as_str(), false),
        // IMPL-031: partial canvas tool-input fragment — non-terminal
        SidecarEvent::ToolInputDelta { id, .. } => (id.as_str(), false),
        SidecarEvent::ToolComplete { id, .. } => (id.as_str(), false),
        SidecarEvent::ToolProgress { ref id, .. } => (id.as_str(), false),
        SidecarEvent::UsageUpdate { id, .. } => (id.as_str(), false),
        SidecarEvent::ContextTokens { id, .. } => (id.as_str(), false),
        SidecarEvent::Complete { id, .. } => (id.as_str(), true),
        SidecarEvent::Error { id, .. } => (id.as_str(), true),
        SidecarEvent::PermissionRequest { id, .. } => (id.as_str(), false),
        SidecarEvent::PermissionPrepared { id, .. } => (id.as_str(), false),
        SidecarEvent::SessionLineagePrepared { .. } => return,
        SidecarEvent::PiProjectSwitchArchived { .. } => return,
        SidecarEvent::AccessPolicyDiagnostics { id, .. } => (id.as_str(), false),
        SidecarEvent::HookError { id, .. } => (id.as_str(), false),
        SidecarEvent::SubagentStart { id, .. } => (id.as_str(), false),
        SidecarEvent::SubagentComplete { id, .. } => (id.as_str(), false),
        SidecarEvent::ParaSync { id, .. } => (id.as_str(), false),
        SidecarEvent::TaskDataChanged { ref id, .. } => (id.as_str(), false),
        SidecarEvent::CommandsDiscovered { id, .. } => (id.as_str(), false),
        SidecarEvent::PluginSkillsDiscovered { id, .. } => (id.as_str(), false),
        // Phase 3: Compact boundary event
        SidecarEvent::CompactBoundary { id, .. } => (id.as_str(), false),
        // Compacting status event
        SidecarEvent::Compacting { ref id, .. } => (id.as_str(), false),
        // Task 8: File checkpointing events
        SidecarEvent::UserMessageTracked { id, .. } => (id.as_str(), false),
        SidecarEvent::RewindResult { id, .. } => (id.as_str(), false),
        // AskUserQuestion events
        SidecarEvent::QuestionRequest { id, .. } => (id.as_str(), false),
        // SDK 0.2.15: Cancelled is terminal (query force-terminated)
        SidecarEvent::Cancelled { id, .. } => (id.as_str(), true),
        SidecarEvent::ProjectContextChange { ref id, .. } => (id.as_str(), false),
        SidecarEvent::TitleGenerated { ref id, .. } => (id.as_str(), false),
        SidecarEvent::TaskStarted { ref id, .. } => (id.as_str(), false),
        SidecarEvent::TaskProgress { ref id, .. } => (id.as_str(), false),
        SidecarEvent::TaskNotification { ref id, .. } => (id.as_str(), false),
        SidecarEvent::AgentsDiscovered { ref id, .. } => (id.as_str(), false),
        // IMPL-012: AgentsReloaded is window-broadcast, not conversation-scoped.
        // Handled in the early-exit match above; this arm keeps exhaustiveness.
        SidecarEvent::AgentsReloaded { .. } => return,
        // arch-001 fix: AgentMigrationComplete is also window-broadcast.
        SidecarEvent::AgentMigrationComplete { .. } => return,
        // VAL-031: ByokCredentialFailure is window-broadcast (handled in the
        // early-exit match above); this arm keeps exhaustiveness.
        SidecarEvent::ByokCredentialFailure { .. } => return,
        SidecarEvent::RateLimited { ref id, .. } => (id.as_str(), false),
        // Phase 3 (Billing): Balance warning — non-terminal
        SidecarEvent::BalanceWarning { ref id, .. } => (id.as_str(), false),
        // CCW (Claude Code Workflows) events — progress updates, not terminal (F-003b: renamed)
        SidecarEvent::OrionFlowUpdate { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionQueueUpdate { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionLoopUpdate { ref id, .. } => (id.as_str(), false),
        // F-003 IMPL-006: legacy `CcwCliOutput` deleted; CLI output
        // arrives as `OrionCliOutput` (arm below in the F-003 IR Event
        // Layer block).
        SidecarEvent::DelegationComplete { ref id, .. } => (id.as_str(), false),
        // PARA pipeline events (Plan F) — progress updates, not terminal
        SidecarEvent::TaskPipelineUpdate { ref id, .. } => (id.as_str(), false),
        SidecarEvent::ParaTaskProgress { ref id, .. } => (id.as_str(), false),
        SidecarEvent::QueueUpdate { ref id, .. } => (id.as_str(), false),
        SidecarEvent::InvokeMemoryRequest { .. } => return, // Handled above
        SidecarEvent::Hello { .. } => return,               // Handled above
        SidecarEvent::Ready { .. } => return,
        SidecarEvent::FeedbackCreated { .. } => return, // Handled above
        SidecarEvent::FeedbackError { .. } => return,   // Handled above
        SidecarEvent::PluginResult { .. } => return,    // Handled above
        SidecarEvent::AutopilotFired { .. }
        | SidecarEvent::AutopilotProposalAccepted { .. }
        | SidecarEvent::AutopilotProposalDismissed { .. } => return, // Handled above
        SidecarEvent::TaskPromptGenerated { .. } => return, // Handled above
        SidecarEvent::CanvasBridgeToolResult { .. } => return, // IMPL-019c: handled above (route_response)
        SidecarEvent::McpOAuthFlowStarted { .. } => return,    // Handled above
        SidecarEvent::McpOAuthDisconnected { .. } => return,   // Handled above
        SidecarEvent::McpOAuthReset { .. } => return,
        SidecarEvent::McpOAuthSuccess { .. } => return, // Broadcast above
        SidecarEvent::McpOAuthError { .. } => return,   // Routed/broadcast above
        SidecarEvent::McpOAuthLaunchBrowser { .. } => return, // Broadcast above
        SidecarEvent::McpOAuthRedirect { .. } => return, // Broadcast above
        SidecarEvent::McpOAuthStatusList { .. } => return, // Routed above
        SidecarEvent::McpOAuthStatus { .. } => return,  // Routed above
        // VAL-003: Codex OAuth events — opened/broadcast in the early match above.
        SidecarEvent::CodexOAuthLaunchBrowser { .. } => return, // Browser opened above
        SidecarEvent::CodexOAuthProgress { .. } => return,      // Broadcast above
        SidecarEvent::CodexOAuthComplete { .. } => return,      // Broadcast above
        SidecarEvent::CodexOAuthError { .. } => return,         // Broadcast above
        SidecarEvent::CodexOAuthDisconnected { .. } => return,  // Broadcast above
        SidecarEvent::AnthropicOAuthLaunchBrowser { .. } => return, // Browser opened above
        SidecarEvent::AnthropicOAuthProgress { .. } => return,  // Broadcast above
        SidecarEvent::AnthropicOAuthComplete { .. } => return,  // Broadcast above
        SidecarEvent::AnthropicOAuthError { .. } => return,     // Broadcast above
        SidecarEvent::AnthropicOAuthDisconnected { .. } => return, // Broadcast above
        SidecarEvent::McpToolsDiscovered { .. } => return,      // P5.2: broadcast above
        SidecarEvent::McpServerToolsList { .. } => return,      // P5.2: routed above
        SidecarEvent::Pong => return,                           // Pong doesn't need routing
        SidecarEvent::Telemetry { .. } => return,               // Handled above
        SidecarEvent::ContextSummaryUpdated { ref id, .. } => (id.as_str(), false),
        SidecarEvent::Notification { ref id, .. } => (id.as_str(), false),
        SidecarEvent::ModelChange { ref id, .. } => (id.as_str(), false),
        SidecarEvent::AgentBindResult { ref id, .. } => (id.as_str(), false),
        // IMPL-007: SessionBroadcast is handled in the early-exit match
        // above (broadcast to all windows, not per-conversation). This arm
        // is unreachable but the match must be exhaustive.
        SidecarEvent::SessionBroadcast { .. } => return,
        // IMPL-4: CronRunEvent is produced only by the cron-service sidecar,
        // which has its own stdout reader in cron_service.rs. This variant
        // is unreachable from the chat sidecar's routing path; the
        // arm exists to keep the match exhaustive.
        SidecarEvent::CronRunEvent { .. } => return,
        // IMPL-002: Task run events handled in the early-exit match above.
        // Unreachable here — match must be exhaustive.
        SidecarEvent::TaskRunCreated { .. } => return,
        SidecarEvent::TaskRunStatusChanged { .. } => return,
        SidecarEvent::TaskRunMessageAppended { .. } => return,
        // F-003 IR Event Layer (IMPL-004) — typed CLI output variants.
        // Non-terminal progress updates routed to per-conversation window.
        SidecarEvent::OrionAgentMessage { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionThought { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionToolCall { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionToolResult { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionProgress { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionMetadata { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionStdout { ref id, .. } => (id.as_str(), false),
        SidecarEvent::OrionCliOutput { ref id, .. } => (id.as_str(), false),
    };

    // Terminal events must atomically claim the active query lease: the claim
    // makes the reader's real terminal and kill/retirement's synthetic
    // SIDECAR_KILLED mutually exclusive, so exactly one reaches the frontend.
    let window = if is_terminal {
        let Some(claim) = claim_terminal_route(
            sidecars,
            conversation_id,
            reader_process_generation,
            request_id,
        )
        .await
        else {
            return;
        };
        claim.window
    } else {
        // Nonterminal events retain the existing read-only lookup path.
        let sidecars_read = sidecars.read().await;
        let window = match sidecars_read
            .get(conversation_id)
            .filter(|handle| handle.process_generation() == reader_process_generation)
        {
            Some(handle) => handle.get_window().cloned(),
            None => {
                eprintln!(
                    "[sidecar:{}] No handle found for conversation",
                    conversation_id
                );
                return;
            }
        };
        drop(sidecars_read); // Release read lock before emitting
        window
    };

    let window = match window {
        Some(w) => w,
        None => {
            eprintln!(
                "[sidecar:{}] No window set for conversation",
                conversation_id
            );
            return;
        }
    };

    // Emit event with conversationId
    let result = match event {
        // Unreachable: the request-id match above returns on Unknown. The arm
        // keeps this match exhaustive.
        SidecarEvent::Unknown => return,
        SidecarEvent::Text {
            id,
            content,
            is_partial,
            parent_tool_use_id,
        } => window.emit(
            "orion://message/chunk",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "type": "text",
                "content": content,
                "isPartial": is_partial,
                "parentToolUseId": parent_tool_use_id,
            }),
        ),
        SidecarEvent::Thinking {
            id,
            content,
            is_partial,
            parent_tool_use_id,
        } => window.emit(
            "orion://message/chunk",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "type": "thinking",
                "content": content,
                "isPartial": is_partial,
                "parentToolUseId": parent_tool_use_id,
            }),
        ),
        SidecarEvent::ToolStarting {
            id,
            tool_id,
            name,
            parent_tool_use_id,
        } => window.emit(
            "orion://tool/starting",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "toolId": tool_id,
                "name": name,
                "parentToolUseId": parent_tool_use_id,
            }),
        ),
        SidecarEvent::ToolStart {
            id,
            tool_id,
            name,
            input,
            parent_tool_use_id,
        } => window.emit(
            "orion://tool/start",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "toolId": tool_id,
                "name": name,
                "input": input,
                "parentToolUseId": parent_tool_use_id,
            }),
        ),
        // IMPL-031: forward partial canvas tool-input JSON fragments to the
        // active window so the HTML preview can stream as Claude generates.
        SidecarEvent::ToolInputDelta {
            id,
            tool_id,
            partial_json,
            parent_tool_use_id,
        } => window.emit(
            "orion://tool/input-delta",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "toolId": tool_id,
                "partialJson": partial_json,
                "parentToolUseId": parent_tool_use_id,
            }),
        ),
        SidecarEvent::UsageUpdate { id, output_tokens } => window.emit(
            "orion://usage/update",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "outputTokens": output_tokens,
            }),
        ),
        SidecarEvent::ContextTokens { id, input_tokens } => window.emit(
            "orion://context/tokens",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "inputTokens": input_tokens,
            }),
        ),
        SidecarEvent::ToolComplete {
            id,
            tool_id,
            result,
            is_error,
            parent_tool_use_id,
        } => window.emit(
            "orion://tool/complete",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "toolId": tool_id,
                "result": result,
                "isError": is_error,
                "parentToolUseId": parent_tool_use_id,
            }),
        ),
        SidecarEvent::ToolProgress {
            id,
            tool_id,
            tool_name,
            elapsed_seconds,
            parent_tool_use_id,
        } => window.emit(
            "orion://tool/progress",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "toolId": tool_id,
                "toolName": tool_name,
                "elapsedSeconds": elapsed_seconds,
                "parentToolUseId": parent_tool_use_id,
            }),
        ),
        SidecarEvent::Complete {
            id,
            session_id,
            cost_usd,
            token_count,
            duration_ms,
            trace_id,
            input_tokens,
            output_tokens,
            cache_creation_tokens,
            cache_read_tokens,
            stop_reason,
            model,
            system_prompt_tokens_estimate,
            context_window,
            runtime_session_id,
            runtime_kind,
            legacy_sdk_session_id,
        } => {
            window
                .state::<crate::state::AppState>()
                .clear_pending_permissions_for_owner(id);
            window.emit(
                "orion://session/complete",
                serde_json::json!({
                    "conversationId": conversation_id,
                    "requestId": id,
                    "sessionId": session_id,
                    "costUsd": cost_usd,
                    "tokenCount": token_count,
                    "durationMs": duration_ms,
                    "traceId": trace_id,
                    // Granular token usage for persistence (Phase 3.5)
                    "inputTokens": input_tokens,
                    "outputTokens": output_tokens,
                    "cacheCreationTokens": cache_creation_tokens,
                    "cacheReadTokens": cache_read_tokens,
                    // SDK 0.2.31: Why Claude stopped
                    "stopReason": stop_reason,
                    // Context tooltip: model and system prompt estimate
                    "model": model,
                    "systemPromptTokensEstimate": system_prompt_tokens_estimate,
                    // Real engine context window — gauge denominator. This
                    // json! key is NOT cargo-enforced: a misspelled key is lost
                    // silently. (manager.rs has a matching arm, but its emits
                    // never fire because nothing calls register_request.)
                    "contextWindow": context_window,
                    // Spec 7 (B3/M4): REAL Pi runtime session id.
                    "runtimeSessionId": runtime_session_id,
                    "runtimeKind": runtime_kind,
                    "legacySdkSessionId": legacy_sdk_session_id,
                }),
            )
        }
        SidecarEvent::Cancelled { id } => {
            window
                .state::<crate::state::AppState>()
                .clear_pending_permissions_for_owner(id);
            window.emit(
                "orion://session/cancelled",
                serde_json::json!({
                    "conversationId": conversation_id,
                    "requestId": id,
                }),
            )
        }
        SidecarEvent::Error {
            id,
            code,
            message,
            recoverable,
            upstream_error_message,
            upstream_error_code,
            provider,
            model,
            diagnostic,
        } => {
            window
                .state::<crate::state::AppState>()
                .clear_pending_permissions_for_owner(id);
            if code == "PI_TOOL_SURFACE_MISMATCH" {
                if let Some(ref evidence) = diagnostic {
                    crate::commands::audit::log_tool_surface_mismatch(id, evidence);
                }
            }
            window.emit(
                "orion://session/error",
                serde_json::json!({
                    "conversationId": conversation_id,
                    "requestId": id,
                    "code": code,
                    "message": message,
                    "recoverable": recoverable,
                    // ISS-20260424-001 (Tier 1): forward upstream Pi provider
                    // error context so the frontend banner can prefer the real
                    // string over the generic `message`. Null on Claude path.
                    "upstreamErrorMessage": upstream_error_message,
                    "upstreamErrorCode": upstream_error_code,
                    "provider": provider,
                    "model": model,
                    "diagnostic": diagnostic,
                }),
            )
        }
        // Permission request event (with conversationId)
        SidecarEvent::PermissionRequest {
            id,
            request_id,
            tool_id,
            tool_name,
            tool_key,
            server_name,
            project_path,
            access_mode,
            input,
            danger_level,
            danger_patterns,
            conversation_id: payload_conversation_id,
            resource_obligations,
        } => {
            let Some(canonical_tool_key) =
                canonical_permission_tool_key(tool_key, server_name, tool_name).map(str::to_owned)
            else {
                eprintln!(
                    "[sidecar:{}] Rejecting permission request with missing or malformed canonical tool identity",
                    conversation_id
                );
                return;
            };
            if !matches!(access_mode.as_deref(), Some("sandboxed" | "unrestricted")) {
                eprintln!(
                    "[sidecar:{}] Rejecting permission request with missing or invalid access profile",
                    conversation_id
                );
                return;
            }
            // B7 (#587): the routed conversation id is authoritative; the
            // payload may be null (adopt) or equal (confirm), never different.
            let Some(conv_id) = resolve_permission_conversation_id(
                conversation_id,
                payload_conversation_id.as_deref(),
            ) else {
                eprintln!(
                    "[sidecar:{}] Rejecting permission request {} whose conversationId {:?} does not match the routed conversation",
                    conversation_id, request_id, payload_conversation_id
                );
                return;
            };
            let app_state = window.state::<crate::state::AppState>();
            if let Ok(mut pending) = app_state.pending_permissions.lock() {
                pending.insert(
                    request_id.clone(),
                    crate::state::PendingPermissionRequest {
                        conversation_id: conv_id.clone(),
                        owner_request_id: id.clone(),
                        tool_key: canonical_tool_key.clone(),
                        project_path: project_path.clone(),
                        // #587 Phase C (D2): the pending record owns the
                        // resource identity + offered scopes, not the renderer.
                        resource_obligations: resource_obligations.clone(),
                    },
                );
            }
            // NOTE: this is the ONLY re-emit site for permission requests.
            // The legacy `manager.rs` arm was retired in #587 Phase A (no
            // request is ever registered on the legacy manager, so it could
            // neither register nor answer a prompt).
            window.emit(
                "orion://permission/request",
                serde_json::json!({
                    "conversationId": conv_id,
                    "requestId": id,
                    "permissionRequestId": request_id,
                    // B5 (#587): additive tool-card correlation.
                    "toolId": tool_id,
                    "toolName": tool_name,
                    "toolKey": canonical_tool_key,
                    "serverName": server_name,
                    "projectPath": project_path,
                    "accessMode": access_mode,
                    "input": input,
                    "dangerLevel": danger_level,
                    "dangerPatterns": danger_patterns,
                    // #587 Phase C (D2): additive path obligations + offered scopes.
                    "resourceObligations": resource_obligations,
                }),
            )
        }
        // Routed to send_command_with_response in the early internal match.
        SidecarEvent::PermissionPrepared { .. } => Ok(()),
        SidecarEvent::SessionLineagePrepared { .. } => Ok(()),
        SidecarEvent::PiProjectSwitchArchived { .. } => Ok(()),
        SidecarEvent::AccessPolicyDiagnostics { .. } => Ok(()),
        // Epic A5: Hook error events
        SidecarEvent::HookError {
            id,
            hook_name,
            error_code,
            duration_ms,
            stderr,
        } => window.emit(
            "orion://hook/event",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "hookName": hook_name,
                "success": error_code.map_or(true, |c| c == 0),
                "errorCode": error_code,
                "durationMs": duration_ms,
                "stderr": stderr,
            }),
        ),
        // Epic A5.7-A5.11: Subagent events
        SidecarEvent::SubagentStart {
            id,
            tool_id,
            agent_type,
            description,
            is_background,
        } => window.emit(
            "orion://subagent/start",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "toolId": tool_id,
                "agentType": agent_type,
                "description": description,
                "isBackground": is_background,
            }),
        ),
        SidecarEvent::SubagentComplete {
            id,
            tool_id,
            agent_id,
            session_id,
            result,
            is_error,
            duration_ms,
            cancelled,
        } => window.emit(
            "orion://subagent/complete",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "toolId": tool_id,
                "agentId": agent_id,
                "sessionId": session_id,
                "result": result,
                "isError": is_error,
                "durationMs": duration_ms,
                "cancelled": cancelled,
            }),
        ),
        // SDK 0.2.45: Subagent task registered
        SidecarEvent::TaskStarted {
            id,
            task_id,
            tool_use_id,
            description,
            task_type,
        } => window.emit(
            "orion://task/started",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "taskId": task_id,
                "toolUseId": tool_use_id,
                "description": description,
                "taskType": task_type,
            }),
        ),
        // SDK 0.2.51: Real-time background agent progress
        SidecarEvent::TaskProgress {
            id,
            task_id,
            tool_use_id,
            description,
            total_tokens,
            tool_uses,
            duration_ms,
            last_tool_name,
            summary,
        } => window.emit(
            "orion://task/progress",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "taskId": task_id,
                "toolUseId": tool_use_id,
                "description": description,
                "totalTokens": total_tokens,
                "toolUses": tool_uses,
                "durationMs": duration_ms,
                "lastToolName": last_tool_name,
                "summary": summary,
            }),
        ),
        // SDK 0.2.76: Background task completed/failed/stopped
        SidecarEvent::TaskNotification {
            id,
            task_id,
            tool_use_id,
            status,
            summary,
            output_file,
            session_id,
            total_tokens,
            tool_uses,
            duration_ms,
        } => window.emit(
            "orion://task/notification",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "taskId": task_id,
                "toolUseId": tool_use_id,
                "status": status,
                "summary": summary,
                "outputFile": output_file,
                "sessionId": session_id,
                "totalTokens": total_tokens,
                "toolUses": tool_uses,
                "durationMs": duration_ms,
            }),
        ),
        // Epic B1: PARA filesystem sync events
        SidecarEvent::ParaSync {
            id,
            entity_type,
            file_path,
            file_mtime,
            error,
            ..
        } => {
            // If sidecar reported an error, log and skip sync
            if let Some(err) = error {
                eprintln!("[PARA] Sidecar error for {}: {}", file_path, err);
                return;
            }
            let payload = serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "entityType": entity_type,
                "filePath": file_path,
                "fileMtime": file_mtime,
            });
            window.emit("orion://para/sync", payload)
        }
        // Phase 3A: Direct task-data-changed notification (replaces YAML paraSync for tasks)
        SidecarEvent::TaskDataChanged {
            id,
            action,
            task_id,
        } => window.emit(
            "orion://task/changed",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "action": action,
                "taskId": task_id,
            }),
        ),
        // Epic A5: Slash commands discovered event
        SidecarEvent::CommandsDiscovered { id, commands } => window.emit(
            "commands-discovered",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "commands": commands,
            }),
        ),
        // Phase 4: Plugin skills discovered for autocomplete
        SidecarEvent::PluginSkillsDiscovered { id, plugin_skills } => window.emit(
            "orion://plugin/skills-discovered",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "pluginSkills": plugin_skills,
            }),
        ),
        // Phase 3: Compact boundary event
        SidecarEvent::CompactBoundary {
            id,
            pre_tokens,
            trigger,
        } => window.emit(
            "compact-boundary",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "preTokens": pre_tokens,
                "trigger": trigger,
            }),
        ),
        // Compacting status event
        SidecarEvent::Compacting { id } => window.emit(
            "compacting",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
            }),
        ),
        // Task 8: File checkpointing - user message tracked
        SidecarEvent::UserMessageTracked {
            id,
            user_message_id,
            timestamp,
        } => window.emit(
            "orion://checkpoint/tracked",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "userMessageId": user_message_id,
                "timestamp": timestamp,
            }),
        ),
        // Task 8: File checkpointing - rewind result
        SidecarEvent::RewindResult {
            id,
            can_rewind,
            error,
            files_changed,
            insertions,
            deletions,
            dry_run,
        } => window.emit(
            "orion://checkpoint/rewind-result",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "canRewind": can_rewind,
                "error": error,
                "filesChanged": files_changed,
                "insertions": insertions,
                "deletions": deletions,
                "dryRun": dry_run,
            }),
        ),
        // AskUserQuestion: Question request for user input
        SidecarEvent::QuestionRequest {
            id,
            request_id,
            conversation_id: _conv_id,
            questions,
        } => window.emit(
            "orion://question/request",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "questionRequestId": request_id,
                "questions": questions,
            }),
        ),
        // Phase 5: Project auto-select
        SidecarEvent::ProjectContextChange {
            id,
            project_path,
            project_slug,
            action,
        } => window.emit(
            "orion://project/context-change",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "projectPath": project_path,
                "projectSlug": project_slug,
                "action": action,
            }),
        ),
        // Billing Phase 2: AI-generated session title
        SidecarEvent::TitleGenerated { id, title } => window.emit(
            "orion://session/title-generated",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "title": title,
            }),
        ),
        // SDK 0.2.63: Runtime agent discovery
        SidecarEvent::AgentsDiscovered { id, agents } => {
            let payload = serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "agents": agents,
            });
            window.emit("orion://agents/discovered", &payload)
        }
        // IMPL-012: AgentsReloaded handled by early broadcast above
        // (window-scoped, no conversationId). Arm exists for exhaustiveness.
        SidecarEvent::AgentsReloaded { .. } => Ok(()),
        // arch-001 fix: AgentMigrationComplete handled by early broadcast above.
        SidecarEvent::AgentMigrationComplete { .. } => Ok(()),
        // VAL-031: ByokCredentialFailure handled by early broadcast above
        // (window-scoped, no conversationId). Arm exists for exhaustiveness.
        SidecarEvent::ByokCredentialFailure { .. } => Ok(()),
        // SDK 0.2.45: Rate limit event
        SidecarEvent::RateLimited {
            id: _,
            status,
            resets_at,
            rate_limit_type,
            utilization,
        } => {
            let payload = serde_json::json!({
                "conversationId": conversation_id,
                "requestId": request_id,
                "status": status,
                "resetsAt": resets_at,
                "rateLimitType": rate_limit_type,
                "utilization": utilization,
            });
            window.emit("orion://session/rate-limited", &payload)
        }
        // Phase 3 (Billing): Balance warning event
        SidecarEvent::BalanceWarning {
            id,
            level,
            message,
            balance,
            included,
        } => window.emit(
            "orion://billing/balance-warning",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "level": level,
                "message": message,
                "balance": balance,
                "included": included,
            }),
        ),
        // ── CCW (Claude Code Workflows) events ─────────────────────────
        // F-003b: variants renamed to Orion*Update; Tauri channels stay
        // `orion://ccw/{flow,queue,loop}-update` per clarification #4 (only
        // the JSON wire tag changes via serde rename+alias — frontend
        // listeners need no channel migration).
        SidecarEvent::OrionFlowUpdate { id, payload } => {
            let mut obj = payload.as_object().cloned().unwrap_or_default();
            obj.insert(
                "conversationId".to_string(),
                serde_json::json!(conversation_id),
            );
            obj.insert("requestId".to_string(), serde_json::json!(id));
            window.emit("orion://ccw/flow-update", serde_json::Value::Object(obj))
        }
        SidecarEvent::OrionQueueUpdate { id, payload } => {
            let mut obj = payload.as_object().cloned().unwrap_or_default();
            obj.insert(
                "conversationId".to_string(),
                serde_json::json!(conversation_id),
            );
            obj.insert("requestId".to_string(), serde_json::json!(id));
            window.emit("orion://ccw/queue-update", serde_json::Value::Object(obj))
        }
        SidecarEvent::OrionLoopUpdate { id, payload } => {
            let mut obj = payload.as_object().cloned().unwrap_or_default();
            obj.insert(
                "conversationId".to_string(),
                serde_json::json!(conversation_id),
            );
            obj.insert("requestId".to_string(), serde_json::json!(id));
            window.emit("orion://ccw/loop-update", serde_json::Value::Object(obj))
        }
        // F-003 IMPL-006: legacy `CcwCliOutput` deleted; CLI output
        // arrives as `OrionCliOutput` (emit arm in the F-003 IR Event
        // Layer block below, channel `orion://cli/output`). The legacy
        // `orion://ccw/cli-output` channel is retired — frontend listeners
        // migrated in IMPL-008; the legacy-tag serde alias was removed
        // 2026-06-11 (F-003 R3 cleanup).
        // Phase 4: Background delegation completion
        SidecarEvent::DelegationComplete { id, payload } => {
            let mut obj = payload.as_object().cloned().unwrap_or_default();
            obj.insert(
                "conversationId".to_string(),
                serde_json::json!(conversation_id),
            );
            obj.insert("requestId".to_string(), serde_json::json!(id));
            window.emit(
                "orion://delegation/complete",
                serde_json::Value::Object(obj),
            )
        }
        // PARA Pipeline events (Plan F) — emit to frontend
        SidecarEvent::TaskPipelineUpdate { id, payload } => {
            let mut obj = payload.as_object().cloned().unwrap_or_default();
            obj.insert(
                "conversationId".to_string(),
                serde_json::json!(conversation_id),
            );
            obj.insert("requestId".to_string(), serde_json::json!(id));
            window.emit(
                "orion://task/pipeline-update",
                serde_json::Value::Object(obj),
            )
        }
        SidecarEvent::ParaTaskProgress { id, payload } => {
            let mut obj = payload.as_object().cloned().unwrap_or_default();
            obj.insert(
                "conversationId".to_string(),
                serde_json::json!(conversation_id),
            );
            obj.insert("requestId".to_string(), serde_json::json!(id));
            window.emit("orion://task/para-progress", serde_json::Value::Object(obj))
        }
        SidecarEvent::QueueUpdate { id, payload } => {
            let mut obj = payload.as_object().cloned().unwrap_or_default();
            obj.insert(
                "conversationId".to_string(),
                serde_json::json!(conversation_id),
            );
            obj.insert("requestId".to_string(), serde_json::json!(id));
            window.emit("orion://queue/update", serde_json::Value::Object(obj))
        }
        // Epic 6: Memory invoke handled above (unreachable here)
        SidecarEvent::InvokeMemoryRequest { .. } => Ok(()),
        SidecarEvent::Hello { .. } => Ok(()),
        SidecarEvent::Ready { .. } => Ok(()),
        SidecarEvent::FeedbackCreated { .. } => Ok(()), // Handled in early match
        SidecarEvent::FeedbackError { .. } => Ok(()),   // Handled in early match
        SidecarEvent::PluginResult { .. } => Ok(()),    // Handled by route_response in early match
        SidecarEvent::AutopilotFired { .. }
        | SidecarEvent::AutopilotProposalAccepted { .. }
        | SidecarEvent::AutopilotProposalDismissed { .. } => Ok(()), // Handled above
        SidecarEvent::TaskPromptGenerated { .. } => Ok(()), // Handled by route_response in early match
        SidecarEvent::CanvasBridgeToolResult { .. } => Ok(()), // IMPL-019c: handled by route_response in early match
        SidecarEvent::McpOAuthFlowStarted { .. } => Ok(()),
        SidecarEvent::McpOAuthDisconnected { .. } => Ok(()),
        SidecarEvent::McpOAuthReset { .. } => Ok(()),
        SidecarEvent::McpOAuthSuccess { .. } => Ok(()),
        SidecarEvent::McpOAuthError { .. } => Ok(()),
        SidecarEvent::McpOAuthLaunchBrowser { .. } => Ok(()),
        SidecarEvent::McpOAuthRedirect { .. } => Ok(()),
        SidecarEvent::McpOAuthStatusList { .. } => Ok(()),
        SidecarEvent::McpOAuthStatus { .. } => Ok(()),
        // VAL-003: Codex OAuth events — opened/broadcast in the early match.
        SidecarEvent::CodexOAuthLaunchBrowser { .. } => Ok(()),
        SidecarEvent::CodexOAuthProgress { .. } => Ok(()),
        SidecarEvent::CodexOAuthComplete { .. } => Ok(()),
        SidecarEvent::CodexOAuthError { .. } => Ok(()),
        SidecarEvent::CodexOAuthDisconnected { .. } => Ok(()),
        SidecarEvent::AnthropicOAuthLaunchBrowser { .. } => Ok(()),
        SidecarEvent::AnthropicOAuthProgress { .. } => Ok(()),
        SidecarEvent::AnthropicOAuthComplete { .. } => Ok(()),
        SidecarEvent::AnthropicOAuthError { .. } => Ok(()),
        SidecarEvent::AnthropicOAuthDisconnected { .. } => Ok(()),
        // P5.2 (G8): seeded + broadcast / id-routed in the early match
        SidecarEvent::McpToolsDiscovered { .. } => Ok(()),
        SidecarEvent::McpServerToolsList { .. } => Ok(()),
        SidecarEvent::Pong => Ok(()),
        SidecarEvent::Telemetry { .. } => Ok(()), // Handled in early match
        // IMPL-009 (WFS-harness-grade-continuity-2026-05-27): forward the OPTIONAL
        // structured `continuity` snapshot alongside the existing `summary` string.
        // `serde_json::Value::Null` is the encoding for absent snapshots — old
        // frontend handlers destructure `{conversationId, summary}` and ignore
        // unknown keys (null is therefore byte-equivalent to "field omitted"
        // from a consumer's perspective). The TS payload type marks `continuity`
        // as `?`-optional so listener tolerance is enforced at compile time.
        SidecarEvent::ContextSummaryUpdated {
            id,
            conversation_id,
            summary,
            continuity,
        } => window.emit(
            "context-summary-updated",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "summary": summary,
                "continuity": continuity,
            }),
        ),
        SidecarEvent::Notification {
            id,
            title,
            message,
            notification_type,
        } => {
            // ISS-20260419-011: include conversationId so the frontend can filter
            // notifications by active session and avoid multi-window cross-contamination.
            window.emit(
                "orion://notification",
                serde_json::json!({
                    "conversationId": conversation_id,
                    "requestId": id,
                    "title": title,
                    "message": message,
                    "notificationType": notification_type,
                }),
            )
        }
        SidecarEvent::ModelChange {
            id,
            provider,
            model_id,
            model_name,
            previous_provider,
            previous_model_id,
            source,
        } => window.emit(
            "orion://model/change",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "provider": provider,
                "modelId": model_id,
                "modelName": model_name,
                "previousProvider": previous_provider,
                "previousModelId": previous_model_id,
                "source": source,
            }),
        ),
        SidecarEvent::AgentBindResult {
            id,
            agent_slug,
            resolved,
            source_layer,
            reason,
        } => window.emit(
            "orion://agent/bind-result",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "agentSlug": agent_slug,
                "resolved": resolved,
                "sourceLayer": source_layer,
                "reason": reason,
            }),
        ),
        // IMPL-007: SessionBroadcast handled in the early-exit match above.
        // Unreachable here — match must be exhaustive.
        SidecarEvent::SessionBroadcast { .. } => Ok(()),
        // IMPL-4: CronRunEvent is cron-service only. Never reaches the chat
        // sidecar's routing. Defensive no-op to keep the match exhaustive.
        SidecarEvent::CronRunEvent { .. } => Ok(()),
        // IMPL-002: Task run events handled in the early-exit match above.
        // Unreachable here — match must be exhaustive.
        SidecarEvent::TaskRunCreated { .. } => Ok(()),
        SidecarEvent::TaskRunStatusChanged { .. } => Ok(()),
        SidecarEvent::TaskRunMessageAppended { .. } => Ok(()),
        // ── F-003 IR Event Layer (IMPL-004) ─────────────────────────────
        // Typed CLI output variants from the IMPL-003 normalizer. Each
        // emits on a dedicated `orion://cli/*` channel so the frontend
        // (IMPL-008) can route per-kind without parsing the payload.
        // Routing pattern mirrors the existing CCW per-conversation
        // broadcast: inject `conversationId` + `requestId`, then emit.
        SidecarEvent::OrionAgentMessage {
            id,
            tool,
            content,
            meta,
            timestamp,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/agent-message",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "content": content,
                "meta": meta,
                "timestamp": timestamp,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
        SidecarEvent::OrionThought {
            id,
            tool,
            content,
            meta,
            timestamp,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/thought",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "content": content,
                "meta": meta,
                "timestamp": timestamp,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
        SidecarEvent::OrionToolCall {
            id,
            tool,
            content,
            meta,
            timestamp,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/tool-call",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "content": content,
                "meta": meta,
                "timestamp": timestamp,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
        SidecarEvent::OrionToolResult {
            id,
            tool,
            content,
            meta,
            timestamp,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/tool-result",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "content": content,
                "meta": meta,
                "timestamp": timestamp,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
        SidecarEvent::OrionProgress {
            id,
            tool,
            content,
            meta,
            timestamp,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/progress",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "content": content,
                "meta": meta,
                "timestamp": timestamp,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
        SidecarEvent::OrionMetadata {
            id,
            tool,
            content,
            meta,
            timestamp,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/metadata",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "content": content,
                "meta": meta,
                "timestamp": timestamp,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
        SidecarEvent::OrionStdout {
            id,
            tool,
            content,
            meta,
            timestamp,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/stdout",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "content": content,
                "meta": meta,
                "timestamp": timestamp,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
        SidecarEvent::OrionCliOutput {
            id,
            tool,
            unit,
            source,
            transaction_id,
            subagent_session_id,
        } => window.emit(
            "orion://cli/output",
            serde_json::json!({
                "conversationId": conversation_id,
                "requestId": id,
                "tool": tool,
                "unit": unit,
                "source": source,
                "transactionId": transaction_id,
                "subagentSessionId": subagent_session_id,
            }),
        ),
    };

    if let Err(e) = result {
        eprintln!("[sidecar:{}] Failed to emit event: {}", conversation_id, e);
    }

    // Terminal lease accounting already happened inside `claim_terminal_route`
    // before emission — a post-emit clear would reopen the window in which
    // kill/retirement can synthesize a duplicate terminal.
}

/// Stderr reader for a specific conversation's sidecar (for logging)
#[cfg(not(test))]
pub(crate) async fn stderr_reader_for_conversation(
    stderr: impl AsyncRead + Unpin,
    process_generation: u64,
) {
    let reader = BufReader::new(stderr);
    let mut lines = reader.lines();

    while let Ok(Some(line)) = lines.next_line().await {
        eprintln!(
            "[sidecar] child diagnostic: {}",
            sanitized_host_stderr_metadata(
                super::super::config::HostProtocolRole::Registry,
                process_generation,
                line.len(),
            )
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sidecar::config::HostProtocolRole;
    use crate::sidecar::events::SidecarEvent;
    use crate::sidecar::host_protocol::{
        test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
    };
    use crate::sidecar::host_process::{test_support, HostProcessOwner};
    use crate::sidecar::types::{PiLineageSource, PiLineageTranscriptTurn, SidecarCommand};
    use tokio::io::AsyncWriteExt;

    #[test]
    fn registry_bare_ready_line_is_not_birth_attestation() {
        assert!(!is_ready_line(r#"{"type":"ready"}"#));
    }

    #[tokio::test]
    async fn real_terminal_claim_wins_before_retirement_without_synthetic_duplicate() {
        let conversation_id = "terminal-claim-first".to_string();
        let owner = HostProcessOwner::new(8_491).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let (command_tx, _command_rx) = tokio::sync::mpsc::channel::<String>(4);
        let mut handle = SidecarHandle::new_with_process_generation(
            conversation_id.clone(),
            control,
            command_tx,
            None,
            owner.get(),
        );
        handle.acquire_query_lease("terminal-query").unwrap();
        let (session_error_tx, mut session_error_rx) = tokio::sync::mpsc::unbounded_channel();
        handle.session_error_tx_for_test = Some(session_error_tx);
        let sidecars = Arc::new(RwLock::new(HashMap::from([(
            conversation_id.clone(),
            handle,
        )])));

        let claim =
            claim_terminal_route(&sidecars, &conversation_id, owner.get(), "terminal-query").await;
        assert!(claim.is_some(), "matching real terminal must own the lease");
        assert!(
            claim.unwrap().window.is_none(),
            "window-less tests still exercise the production claim path"
        );
        assert!(
            claim_terminal_route(&sidecars, &conversation_id, owner.get(), "terminal-query")
                .await
                .is_none(),
            "duplicate real terminal must not reclaim the lease"
        );

        let mut retired = sidecars
            .write()
            .await
            .remove(&conversation_id)
            .expect("retirement removes claimed handle");
        let (killed, receipt) = tokio::join!(retired.kill_confirmed(), os_driver.answer_terminal());
        killed.expect("retirement confirms claimed handle termination");
        assert_eq!(receipt.owner(), owner);
        assert!(
            session_error_rx.try_recv().is_err(),
            "retirement must not synthesize after real terminal owns the lease"
        );
    }

    #[tokio::test]
    async fn retirement_remove_wins_before_real_terminal_and_notifies_once_across_retry() {
        let conversation_id = "terminal-retirement-first".to_string();
        let owner = HostProcessOwner::new(8_492).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let (command_tx, _command_rx) = tokio::sync::mpsc::channel::<String>(4);
        let mut handle = SidecarHandle::new_with_process_generation(
            conversation_id.clone(),
            control,
            command_tx,
            None,
            owner.get(),
        );
        handle.acquire_query_lease("terminal-query").unwrap();
        let (session_error_tx, mut session_error_rx) = tokio::sync::mpsc::unbounded_channel();
        handle.session_error_tx_for_test = Some(session_error_tx);
        let sidecars = Arc::new(RwLock::new(HashMap::from([(
            conversation_id.clone(),
            handle,
        )])));

        let mut retired = sidecars
            .write()
            .await
            .remove(&conversation_id)
            .expect("retirement removes active handle first");
        assert!(
            claim_terminal_route(&sidecars, &conversation_id, owner.get(), "terminal-query")
                .await
                .is_none(),
            "real terminal must not claim after retirement removes the handle"
        );

        let (first, ()) = tokio::join!(
            retired.kill_confirmed(),
            os_driver.answer_unconfirmed("retirement-first cleanup unconfirmed")
        );
        assert!(first.unwrap_err().contains("cleanup unconfirmed"));
        session_error_rx
            .try_recv()
            .expect("retirement owns exactly one synthetic terminal");
        assert!(session_error_rx.try_recv().is_err());
        assert!(retired.query_lease().is_none());

        let (retry, receipt) = tokio::join!(retired.kill_confirmed(), os_driver.answer_terminal());
        retry.expect("retirement retry confirms exact process");
        assert_eq!(receipt.owner(), owner);
        assert!(
            session_error_rx.try_recv().is_err(),
            "unconfirmed cleanup retry must not synthesize again"
        );
    }

    #[tokio::test]
    async fn stale_request_and_wrong_generation_cannot_claim_replacement_terminal_lease() {
        let conversation_id = "terminal-replacement".to_string();
        let generation = 8_493;
        let (mut replacement, _commands) =
            SidecarHandle::new_mock_with_transport(&conversation_id, generation);
        replacement
            .acquire_query_lease("replacement-query")
            .unwrap();
        let sidecars = Arc::new(RwLock::new(HashMap::from([(
            conversation_id.clone(),
            replacement,
        )])));

        assert!(
            claim_terminal_route(&sidecars, &conversation_id, generation, "stale-query")
                .await
                .is_none(),
            "stale request must not take the replacement lease"
        );
        assert!(
            claim_terminal_route(
                &sidecars,
                &conversation_id,
                generation - 1,
                "replacement-query",
            )
            .await
            .is_none(),
            "wrong process generation must not take the replacement lease"
        );
        assert_eq!(
            sidecars
                .read()
                .await
                .get(&conversation_id)
                .and_then(SidecarHandle::get_active_request),
            Some("replacement-query")
        );
        assert!(
            claim_terminal_route(&sidecars, &conversation_id, generation, "replacement-query")
                .await
                .is_some(),
            "exact replacement terminal must still be claimable"
        );
    }

    #[tokio::test]
    async fn registry_reader_rejects_loose_ready_then_accepts_exact_birth_at_handoff() {
        let conversation_id = "registry-birth".to_string();
        let birth = test_host_birth(HostProtocolRole::Registry, 71);
        let generation = birth.generation;
        let registry = SidecarRegistry::new(2);
        let sidecars = Arc::clone(&registry.sidecars);
        let loose_owner = HostProcessOwner::new(generation).unwrap();
        let (loose_unpublished, _loose_driver) = test_support::controlled(loose_owner).unwrap();
        let (_loose_stdio, loose_control) = loose_unpublished.publish().into_parts();
        let (reply_tx, _reply_rx) = tokio::sync::mpsc::channel(1);
        let (mut loose_input, loose_output) = tokio::io::duplex(1024);
        loose_input
            .write_all(b"{\"type\":\"ready\"}\n")
            .await
            .unwrap();
        drop(loose_input);
        let (loose_startup_tx, loose_startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (loose_handoff_tx, loose_handoff_rx) = tokio::sync::oneshot::channel();
        let loose_reader: tokio::task::JoinHandle<()> =
            tokio::spawn(stdout_reader_for_conversation(
                loose_output,
                conversation_id.clone(),
                generation,
                registry.clone(),
                loose_control,
                reply_tx,
                birth,
                loose_startup_tx,
                loose_handoff_rx,
            ));
        assert_eq!(
            tokio::time::timeout(std::time::Duration::from_secs(1), loose_startup_rx)
                .await
                .expect("loose registry startup deadlock guard")
                .expect("loose registry startup rendezvous"),
            Err(HostProtocolError::MalformedEvent)
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), loose_reader)
            .await
            .expect("registry rejected reader shutdown deadlock guard")
            .unwrap();
        assert!(loose_handoff_tx.send(()).is_err());
        assert!(sidecars.read().await.is_empty());

        let birth = test_host_birth(HostProtocolRole::Registry, 72);
        let generation = birth.generation;
        let exact_owner = HostProcessOwner::new(generation).unwrap();
        let (exact_unpublished, _exact_driver) = test_support::controlled(exact_owner).unwrap();
        let (_exact_stdio, exact_control) = exact_unpublished.publish().into_parts();
        let hello = test_host_hello_json(&birth);
        let ready = test_host_ready_json(&birth);
        let (mut exact_input, exact_output) = tokio::io::duplex(4096);
        exact_input
            .write_all(format!("{hello}\n{ready}\n{{\"type\":\"pong\"}}\n").as_bytes())
            .await
            .unwrap();
        drop(exact_input);
        let (reply_tx, _reply_rx) = tokio::sync::mpsc::channel(1);
        let (exact_startup_tx, exact_startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (exact_handoff_tx, exact_handoff_rx) = tokio::sync::oneshot::channel();
        let exact_reader: tokio::task::JoinHandle<()> =
            tokio::spawn(stdout_reader_for_conversation(
                exact_output,
                conversation_id.clone(),
                generation,
                registry.clone(),
                exact_control,
                reply_tx,
                birth,
                exact_startup_tx,
                exact_handoff_rx,
            ));

        tokio::time::timeout(std::time::Duration::from_secs(1), exact_startup_rx)
            .await
            .expect("exact registry startup deadlock guard")
            .expect("exact registry startup rendezvous")
            .expect("exact registry birth accepted");
        assert!(sidecars.read().await.is_empty());
        assert!(!exact_reader.is_finished());

        let (handle, _commands) =
            SidecarHandle::new_mock_with_transport(&conversation_id, generation);
        handle.mark_ready();
        assert!(*handle.ready_receiver().borrow());
        sidecars
            .write()
            .await
            .insert(conversation_id.clone(), handle);
        exact_handoff_tx.send(()).expect("registry publication ack");
        tokio::time::timeout(std::time::Duration::from_secs(1), exact_reader)
            .await
            .expect("registry post-handoff reader deadlock guard")
            .unwrap();
    }

    #[tokio::test]
    async fn stale_stdout_generation_cannot_mark_replacement_exited() {
        let (replacement, mut commands) =
            SidecarHandle::new_mock_with_transport("source-conversation", 22);
        let sidecars = Arc::new(RwLock::new(HashMap::from([(
            "source-conversation".to_string(),
            replacement,
        )])));

        let crash_context =
            mark_process_exited_for_generation(&sidecars, "source-conversation", 21).await;
        assert!(crash_context.is_none());
        let transport = sidecars
            .read()
            .await
            .get("source-conversation")
            .unwrap()
            .control_transport()
            .unwrap();
        let waiter = tokio::spawn(async move {
            transport
                .send_control_and_wait(
                    SidecarCommand::Ping,
                    "replacement-ping",
                    std::time::Duration::from_secs(1),
                )
                .await
        });
        commands
            .recv()
            .await
            .expect("replacement sender stays live");
        assert!(
            sidecars
                .read()
                .await
                .get("source-conversation")
                .unwrap()
                .route_response("replacement-ping", serde_json::json!({"ok": true}))
                .await
        );
        assert_eq!(
            waiter.await.unwrap().unwrap(),
            serde_json::json!({"ok": true})
        );
    }

    #[tokio::test]
    async fn stale_stdout_generation_cannot_route_replacement_lineage_response() {
        let (replacement, mut commands) =
            SidecarHandle::new_mock_with_transport("source-conversation", 22);
        let transport = replacement.control_transport().unwrap();
        let sidecars = Arc::new(RwLock::new(HashMap::from([(
            "source-conversation".to_string(),
            replacement,
        )])));
        let waiter = tokio::spawn(async move {
            transport
                .send_control_and_wait(
                    lineage_command(),
                    "control-1",
                    std::time::Duration::from_millis(25),
                )
                .await
        });
        commands.recv().await.expect("replacement control command");

        assert!(
            !route_session_lineage_prepared(
                &sidecars,
                "source-conversation",
                21,
                &lineage_response("source-conversation", "22"),
            )
            .await,
            "a stale stdout reader must not route a response into the replacement generation"
        );
        assert!(waiter
            .await
            .unwrap()
            .unwrap_err()
            .contains("CONTROL_INDETERMINATE"));
    }

    fn lineage_command() -> SidecarCommand {
        SidecarCommand::PrepareSessionLineage {
            id: "control-1".to_string(),
            execution_owner_conversation_id: "source-conversation".to_string(),
            operation_id: "fork-op".to_string(),
            mode: "fork".to_string(),
            sources: vec![PiLineageSource {
                conversation_id: "source-conversation".to_string(),
                runtime_kind: "pi".to_string(),
                runtime_session_id: Some("pi-source".to_string()),
            }],
            target_conversation_id: "target-conversation".to_string(),
            target_cwd: "/target/cwd".to_string(),
            transcript: vec![PiLineageTranscriptTurn {
                role: "user".to_string(),
                content: "hello".to_string(),
            }],
        }
    }

    fn lineage_response(owner: &str, generation: &str) -> SidecarEvent {
        SidecarEvent::SessionLineagePrepared {
            id: "control-1".to_string(),
            success: true,
            execution_owner_conversation_id: owner.to_string(),
            process_generation: generation.to_string(),
            action: Some("seeded".to_string()),
            runtime_kind: Some("unknown".to_string()),
            runtime_session_id: None,
            input_digest: Some("digest".to_string()),
            code: None,
            message: None,
        }
    }

    async fn mismatched_lineage_attestation_is_not_routed(event: SidecarEvent) {
        let (source, mut source_rx) =
            SidecarHandle::new_mock_with_transport("source-conversation", 17);
        let transport = source.control_transport().unwrap();
        let sidecars = Arc::new(RwLock::new(HashMap::from([(
            "source-conversation".to_string(),
            source,
        )])));
        let waiter = tokio::spawn(async move {
            transport
                .send_control_and_wait(
                    lineage_command(),
                    "control-1",
                    std::time::Duration::from_millis(25),
                )
                .await
        });
        source_rx.recv().await.expect("source control command");

        assert!(
            !route_session_lineage_prepared(&sidecars, "source-conversation", 17, &event).await,
            "untrusted owner/generation must not resolve the source waiter"
        );
        assert!(waiter
            .await
            .unwrap()
            .unwrap_err()
            .contains("CONTROL_INDETERMINATE"));
    }

    /// B7 (#587 Phase A): routed conversation id is authoritative.
    #[test]
    fn permission_conversation_id_normalizes_against_the_routed_conversation() {
        // Null payload adopts the routed id (conversation-less sidecar query).
        assert_eq!(
            resolve_permission_conversation_id("conv-routed", None),
            Some("conv-routed".to_string())
        );
        // Empty string is treated as absent.
        assert_eq!(
            resolve_permission_conversation_id("conv-routed", Some("")),
            Some("conv-routed".to_string())
        );
        // Equal payload confirms.
        assert_eq!(
            resolve_permission_conversation_id("conv-routed", Some("conv-routed")),
            Some("conv-routed".to_string())
        );
        // A different, non-null payload is rejected — never cross sessions.
        assert_eq!(
            resolve_permission_conversation_id("conv-routed", Some("conv-other")),
            None
        );
    }

    #[test]
    fn permission_identity_requires_supplied_canonical_key() {
        assert_eq!(
            canonical_permission_tool_key(
                &Some("mcp__slack__send_message".to_string()),
                &Some("slack".to_string()),
                "mcp__slack__send_message",
            ),
            Some("mcp__slack__send_message"),
        );
        assert!(canonical_permission_tool_key(
            &None,
            &Some("slack".to_string()),
            "mcp__slack__send_message",
        )
        .is_none());
        assert!(canonical_permission_tool_key(
            &Some("builtin::mcp__slack__send_message".to_string()),
            &Some("slack".to_string()),
            "mcp__slack__send_message",
        )
        .is_none());
        assert!(canonical_permission_tool_key(
            &Some("mcp__slack__send_message".to_string()),
            &Some("github".to_string()),
            "mcp__slack__send_message",
        )
        .is_none());
        assert!(canonical_permission_tool_key(
            &Some("mcp__slack__send_message".to_string()),
            &Some("slack".to_string()),
            "mcp__github__create_issue",
        )
        .is_none());
    }

    /// RC1 regression (PLAN-restructuring-remediation-2026-06-29): a memory-invoke
    /// reply must still be delivered before handle publication and after handle
    /// eviction. The stdout reader owns the originating stdin `Sender` directly;
    /// neither state may introduce a registry-presence gate.
    #[tokio::test]
    async fn captured_reply_sender_delivers_before_publish_and_after_eviction() {
        use std::collections::HashMap;
        use std::sync::Arc;
        use tokio::sync::{mpsc, RwLock};

        let (tx, mut rx) = mpsc::channel::<String>(8);
        let map: Arc<RwLock<HashMap<String, mpsc::Sender<String>>>> =
            Arc::new(RwLock::new(HashMap::new()));

        let prepublication_reply_tx = tx.clone();
        assert!(map.read().await.get("conv-1").is_none());
        prepublication_reply_tx
            .send("{\"result\":\"before-publish\"}".to_string())
            .await
            .expect("captured sender delivers before registry publication");
        assert_eq!(
            rx.recv().await.expect("prepublication reply"),
            "{\"result\":\"before-publish\"}"
        );

        map.write().await.insert("conv-1".to_string(), tx);

        // Snapshot the reply channel up front (mirrors the lifecycle reader).
        let reply_tx = map.read().await.get("conv-1").cloned();

        // Handle evicted mid-invoke (LRU eviction / dead-reclaim / kill).
        map.write().await.remove("conv-1");
        assert!(
            map.read().await.get("conv-1").is_none(),
            "precondition: handle must be evicted before reply is sent"
        );

        // OLD behaviour would re-look-up by conv_id here, miss, and drop the reply.
        // NEW behaviour sends on the snapshotted clone → still delivered.
        let sender = reply_tx.expect("reply channel snapshotted before eviction");
        sender
            .send("{\"result\":\"ok\"}".to_string())
            .await
            .expect("cloned sender still delivers after handle eviction");

        let got = rx.recv().await.expect("receiver still observes the reply");
        assert_eq!(got, "{\"result\":\"ok\"}");
    }

    // NOTE: `route_event_to_window` is `#[cfg(not(test))]` (it emits to Tauri
    // windows), so the map-independent reply delivery added by the RC1 robust fix
    // cannot be exercised via that fn in a unit test. The cloned-sender delivery
    // contract it relies on is covered by
    // `captured_reply_sender_delivers_before_publish_and_after_eviction` above; end-to-end
    // delivery is verified live (in-app PARA queries under connector load).

    #[test]
    fn memory_invoke_semaphore_only_wraps_embedding_commands() {
        assert!(memory_invoke_needs_onnx("memory_search"));
        assert!(memory_invoke_needs_onnx("memorySearch"));
        assert!(memory_invoke_needs_onnx("memory_store"));
        assert!(memory_invoke_needs_onnx("memoryStore"));
        assert!(memory_invoke_needs_onnx("memory_embed_pending"));
        assert!(memory_invoke_needs_onnx("memoryEmbedPending"));
        assert!(memory_invoke_needs_onnx("memory_update_chunk_text"));
        assert!(memory_invoke_needs_onnx("memoryUpdateChunkText"));
        assert!(
            !memory_invoke_needs_onnx("memory_get_by_type"),
            "user_profile preference reads are SQL-only and must not wait behind ONNX"
        );
        assert!(!memory_invoke_needs_onnx("memoryGetByType"));
        assert!(!memory_invoke_needs_onnx("memory_search_consolidations"));
        assert!(!memory_invoke_needs_onnx("memorySearchConsolidations"));
        assert!(!memory_invoke_needs_onnx("memory_edge_query"));
        assert!(!memory_invoke_needs_onnx("memoryEdgeQuery"));
        assert!(!memory_invoke_needs_onnx("para_list_entities"));
        assert!(!memory_invoke_needs_onnx("task_list"));
        assert!(!memory_invoke_needs_onnx("index_path"));
    }

    #[tokio::test]
    async fn session_lineage_prepared_routes_only_to_the_source_owner_waiter() {
        let (source, mut source_rx) =
            SidecarHandle::new_mock_with_transport("source-conversation", 17);
        let source_transport = source.control_transport().unwrap();
        let (other, mut other_rx) =
            SidecarHandle::new_mock_with_transport("other-conversation", 31);
        let sidecars = Arc::new(RwLock::new(HashMap::from([
            ("source-conversation".to_string(), source),
            ("other-conversation".to_string(), other),
        ])));
        let waiter = tokio::spawn(async move {
            source_transport
                .send_control_and_wait(
                    lineage_command(),
                    "control-1",
                    std::time::Duration::from_secs(1),
                )
                .await
        });

        let command: serde_json::Value =
            serde_json::from_str(&source_rx.recv().await.expect("source control command")).unwrap();
        assert_eq!(command["type"], "prepareSessionLineage");
        assert_eq!(
            command["executionOwnerConversationId"],
            "source-conversation"
        );
        assert!(matches!(
            other_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));

        assert!(
            route_session_lineage_prepared(
                &sidecars,
                "source-conversation",
                17,
                &lineage_response("source-conversation", "17"),
            )
            .await
        );
        let response = waiter.await.unwrap().unwrap();
        assert_eq!(
            response["executionOwnerConversationId"],
            "source-conversation"
        );
        assert_eq!(response["processGeneration"], "17");
        assert!(matches!(
            other_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));
    }

    #[tokio::test]
    async fn session_lineage_prepared_rejects_a_mismatched_execution_owner() {
        mismatched_lineage_attestation_is_not_routed(lineage_response("other-conversation", "17"))
            .await;
    }

    #[tokio::test]
    async fn session_lineage_prepared_rejects_a_mismatched_process_generation() {
        mismatched_lineage_attestation_is_not_routed(lineage_response("source-conversation", "18"))
            .await;
    }
}
