//! SidecarHandle - Per-conversation sidecar state
//!
//! Each conversation gets its own SidecarHandle for process isolation.

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{Emitter, Window};
use tokio::sync::{mpsc, watch, Mutex};

use super::super::host_process::{HostProcessControl, HostProcessStatus};
use super::super::types::SidecarCommand;
use super::{QueryCancellation, QueryDispatchAuthority, QueryDispatchState};

const MAX_PENDING_CONTROL_RESPONSES: usize = 256;

/// The authoritative owner of one live query for a conversation.
///
/// Control request IDs deliberately do not appear here. They are correlated in
/// `pending_responses` and can never replace or clear this lease.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueryLease {
    pub query_id: String,
    pub lease_id: String,
    pub process_generation: u64,
    pub acquired_at_ms: u128,
}

struct ActiveQueryLease {
    lease: QueryLease,
    dispatch: QueryDispatchAuthority,
}

struct PendingResponse {
    waiter_id: String,
    payload_digest: String,
    sender: tokio::sync::oneshot::Sender<serde_json::Value>,
}

type PendingResponseMap = Arc<Mutex<HashMap<String, PendingResponse>>>;

/// Cloneable control-plane transport. Registry callers snapshot this while
/// holding the registry lock, then release that lock before any async wait.
#[derive(Clone)]
pub(super) struct ControlTransport {
    command_tx: mpsc::Sender<String>,
    pending_responses: PendingResponseMap,
    process_generation: u64,
}

/// Whether a control failure happened before or after the command channel
/// accepted the serialized payload. Only post-dispatch failures require an
/// exact-generation fence before a lineage target can be exposed again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ControlWaitError {
    PreDispatch(String),
    PostDispatch {
        message: String,
        process_generation: u64,
    },
}

#[derive(Debug)]
pub(crate) struct AttestedControlResponse {
    pub(crate) response: serde_json::Value,
    pub(crate) process_generation: u64,
}

impl ControlWaitError {
    pub(crate) fn into_message(self) -> String {
        match self {
            Self::PreDispatch(message) | Self::PostDispatch { message, .. } => message,
        }
    }
}

struct PendingResponseGuard {
    pending_responses: PendingResponseMap,
    control_request_id: String,
    waiter_id: String,
    armed: bool,
}

impl PendingResponseGuard {
    async fn remove(&mut self) {
        if !self.armed {
            return;
        }
        let mut pending = self.pending_responses.lock().await;
        if pending
            .get(&self.control_request_id)
            .is_some_and(|entry| entry.waiter_id == self.waiter_id)
        {
            pending.remove(&self.control_request_id);
        }
        self.armed = false;
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for PendingResponseGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }

        let pending_responses = Arc::clone(&self.pending_responses);
        let control_request_id = self.control_request_id.clone();
        let waiter_id = self.waiter_id.clone();

        if let Ok(mut pending) = pending_responses.try_lock() {
            if pending
                .get(&control_request_id)
                .is_some_and(|entry| entry.waiter_id == waiter_id)
            {
                pending.remove(&control_request_id);
            }
            return;
        }

        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let mut pending = pending_responses.lock().await;
                if pending
                    .get(&control_request_id)
                    .is_some_and(|entry| entry.waiter_id == waiter_id)
                {
                    pending.remove(&control_request_id);
                }
            });
        }
    }
}

impl ControlTransport {
    pub(super) async fn send_control_and_wait_attested(
        &self,
        command: SidecarCommand,
        control_request_id: &str,
        deadline: tokio::time::Instant,
    ) -> Result<AttestedControlResponse, ControlWaitError> {
        if deadline <= tokio::time::Instant::now() {
            return Err(ControlWaitError::PreDispatch(
                "CONTROL_UNAVAILABLE: terminal deadline elapsed before dispatch".to_string(),
            ));
        }
        let payload = serde_json::to_string(&command).map_err(|e| {
            ControlWaitError::PreDispatch(format!("Failed to serialize control command: {}", e))
        })?;
        let payload_digest = format!("{:x}", Sha256::digest(payload.as_bytes()));
        let waiter_id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = tokio::sync::oneshot::channel();

        {
            let mut pending = self.pending_responses.lock().await;
            if let Some(existing) = pending.get(control_request_id) {
                let code = if existing.payload_digest == payload_digest {
                    "CONTROL_DUPLICATE_IN_FLIGHT"
                } else {
                    "CONTROL_ID_REUSE"
                };
                return Err(ControlWaitError::PreDispatch(format!(
                    "{}: {}",
                    code, control_request_id
                )));
            }
            if pending.len() >= MAX_PENDING_CONTROL_RESPONSES {
                return Err(ControlWaitError::PreDispatch(format!(
                    "CONTROL_WAITERS_FULL: maximum {} pending controls",
                    MAX_PENDING_CONTROL_RESPONSES
                )));
            }
            pending.insert(
                control_request_id.to_string(),
                PendingResponse {
                    waiter_id: waiter_id.clone(),
                    payload_digest,
                    sender,
                },
            );
        }

        let mut guard = PendingResponseGuard {
            pending_responses: Arc::clone(&self.pending_responses),
            control_request_id: control_request_id.to_string(),
            waiter_id,
            armed: true,
        };

        let permit = match tokio::time::timeout_at(deadline, self.command_tx.reserve()).await {
            Ok(Ok(permit)) => permit,
            Ok(Err(error)) => {
                guard.remove().await;
                return Err(ControlWaitError::PreDispatch(format!(
                    "CONTROL_UNAVAILABLE: {}",
                    error
                )));
            }
            Err(_) => {
                guard.remove().await;
                return Err(ControlWaitError::PreDispatch(
                    "CONTROL_UNAVAILABLE: terminal deadline elapsed before dispatch".to_string(),
                ));
            }
        };
        permit.send(payload);

        let mut receiver = receiver;
        let terminal_deadline = tokio::time::sleep_until(deadline);
        tokio::pin!(terminal_deadline);
        tokio::select! {
            biased;
            response = &mut receiver => match response {
                Ok(response) => {
                    guard.disarm();
                    Ok(AttestedControlResponse {
                        response,
                        process_generation: self.process_generation,
                    })
                }
                Err(_) => {
                    guard.remove().await;
                    Err(ControlWaitError::PostDispatch {
                        message: "CONTROL_INDETERMINATE: response channel closed after dispatch".to_string(),
                        process_generation: self.process_generation,
                    })
                }
            },
            _ = &mut terminal_deadline => match receiver.try_recv() {
                Ok(response) => {
                    guard.disarm();
                    Ok(AttestedControlResponse {
                        response,
                        process_generation: self.process_generation,
                    })
                }
                Err(tokio::sync::oneshot::error::TryRecvError::Closed) => {
                    guard.remove().await;
                    Err(ControlWaitError::PostDispatch {
                        message: "CONTROL_INDETERMINATE: response channel closed after dispatch".to_string(),
                        process_generation: self.process_generation,
                    })
                }
                Err(tokio::sync::oneshot::error::TryRecvError::Empty) => {
                    guard.remove().await;
                    Err(ControlWaitError::PostDispatch {
                        message: format!(
                            "CONTROL_INDETERMINATE: request {} reached its terminal deadline",
                            control_request_id
                        ),
                        process_generation: self.process_generation,
                    })
                }
            },
        }
    }

    pub(super) async fn send_control_and_wait(
        &self,
        command: SidecarCommand,
        control_request_id: &str,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, String> {
        self.send_control_and_wait_attested(
            command,
            control_request_id,
            tokio::time::Instant::now() + timeout,
        )
        .await
        .map(|attested| attested.response)
        .map_err(ControlWaitError::into_message)
    }
}

/// Represents a single sidecar process bound to a conversation.
/// Each conversation gets its own sidecar for isolation.
pub struct SidecarHandle {
    /// The conversation this sidecar is bound to (used as HashMap key on register)
    #[allow(dead_code)]
    pub conversation_id: String,
    /// Cloneable control plane for the exact supervised host generation.
    pub(crate) host_process: Option<HostProcessControl>,
    /// Channel to send commands to the sidecar
    command_tx: Option<mpsc::Sender<String>>,
    /// Sole live query owner (None if the conversation is query-idle).
    active_query_lease: Option<ActiveQueryLease>,
    /// Child generation. IMPL-019 supplies a fresh value on every restart.
    process_generation: u64,
    /// Window for event emission
    window: Option<Window>,
    /// When this sidecar was spawned (reserved for future observability)
    #[allow(dead_code)]
    pub spawned_at: std::time::Instant,
    /// Last activity timestamp (for LRU eviction)
    pub last_activity: std::time::Instant,
    /// Whether the sidecar is healthy (reserved for future health checks)
    #[allow(dead_code)]
    is_healthy: bool,
    /// Whether the sidecar has been killed
    is_killed: bool,
    /// True only after child exit was observed or no child ever existed.
    /// A failed termination must remain distinguishable for lineage fencing.
    termination_confirmed: bool,
    /// T3.1: Protocol version reported by sidecar (None until hello received)
    pub(crate) protocol_version: Option<u32>,
    /// Epic C1 Phase 2: Pending response channels for request-response commands
    /// Key: request_id, Value: oneshot sender for the response
    pending_responses: PendingResponseMap,
    /// P0-2 readiness latch (PLAN-mcp-production-grade-connection). The sidecar
    /// emits `{"type":"ready"}` once its OAuth singleton + MCP snapshot + agents
    /// reconcile are wired AND its stdin handler is live. Control commands
    /// (OAuth/status) wait on this so they never race the ~8-15s cold boot.
    /// `send_modify` always updates the value (even with no live receivers), so
    /// a subscriber that arrives after the ready line still observes `true`.
    ready_tx: watch::Sender<bool>,
    /// Test-only observer for the Tauri session-error boundary. Production
    /// delivery continues to use `Window::emit`; tests use this sender because
    /// `SidecarHandle` is bound to the production runtime's `Window` type.
    #[cfg(test)]
    pub(super) session_error_tx_for_test: Option<mpsc::UnboundedSender<serde_json::Value>>,
}

impl SidecarHandle {
    /// Create a new SidecarHandle for a conversation
    pub(crate) fn new(
        conversation_id: String,
        host_process: HostProcessControl,
        command_tx: mpsc::Sender<String>,
        window: Option<Window>,
    ) -> Self {
        let process_generation = host_process.owner().get();
        Self::new_with_process_generation(
            conversation_id,
            host_process,
            command_tx,
            window,
            process_generation,
        )
    }

    /// Create a handle bound to an explicit process generation.
    pub(crate) fn new_with_process_generation(
        conversation_id: String,
        host_process: HostProcessControl,
        command_tx: mpsc::Sender<String>,
        window: Option<Window>,
        process_generation: u64,
    ) -> Self {
        let now = std::time::Instant::now();
        assert_eq!(
            host_process.owner().get(),
            process_generation,
            "sidecar handle generation must match host-process owner"
        );
        Self {
            conversation_id,
            host_process: Some(host_process),
            command_tx: Some(command_tx),
            active_query_lease: None,
            process_generation,
            window,
            spawned_at: now,
            last_activity: now,
            is_healthy: true,
            is_killed: false,
            termination_confirmed: false,
            protocol_version: None,
            pending_responses: Arc::new(Mutex::new(HashMap::new())),
            ready_tx: watch::channel(false).0,
            #[cfg(test)]
            session_error_tx_for_test: None,
        }
    }

    /// Create a mock handle for testing (no real process)
    #[cfg(test)]
    pub fn new_mock(conversation_id: String) -> Self {
        let now = std::time::Instant::now();
        Self {
            conversation_id,
            host_process: None,
            command_tx: None,
            active_query_lease: None,
            process_generation: 1,
            window: None,
            spawned_at: now,
            last_activity: now,
            is_healthy: true,
            is_killed: false,
            termination_confirmed: true,
            protocol_version: None,
            pending_responses: Arc::new(Mutex::new(HashMap::new())),
            ready_tx: watch::channel(false).0,
            session_error_tx_for_test: None,
        }
    }

    #[cfg(test)]
    pub(super) fn new_mock_missing_retirement_authority(conversation_id: &str) -> Self {
        let mut handle = Self::new_mock(conversation_id.to_string());
        handle.process_generation = 0;
        handle
    }

    /// Build a process-free handle with a real command transport for routing tests.
    #[cfg(test)]
    pub(super) fn new_mock_with_transport(
        conversation_id: &str,
        process_generation: u64,
    ) -> (Self, mpsc::Receiver<String>) {
        let (command_tx, command_rx) = mpsc::channel(8);
        let mut handle = Self::new_mock(conversation_id.to_string());
        handle.process_generation = process_generation;
        handle.command_tx = Some(command_tx);
        (handle, command_rx)
    }

    /// Create a mock handle with an observable stdin channel.
    #[cfg(test)]
    pub fn new_mock_with_command_tx(
        conversation_id: String,
        command_tx: mpsc::Sender<String>,
    ) -> Self {
        let mut handle = Self::new_mock(conversation_id);
        handle.command_tx = Some(command_tx);
        handle
    }

    /// Mark this sidecar as ready (P0-2). Called by the stdout reader when the
    /// `{"type":"ready"}` line is observed. Idempotent; `send_modify` updates
    /// the latch value even when no receiver is currently subscribed.
    pub fn mark_ready(&self) {
        self.ready_tx.send_modify(|v| *v = true);
    }

    /// Subscribe to the readiness latch (P0-2). The returned receiver yields
    /// `true` immediately if the sidecar already signalled ready.
    pub fn ready_receiver(&self) -> watch::Receiver<bool> {
        self.ready_tx.subscribe()
    }

    /// Check if there's an active request
    pub fn has_active_request(&self) -> bool {
        self.active_query_lease.is_some()
    }

    /// Backwards-compatible test/event adapter. New query producers must use
    /// `acquire_query_lease` and matching release APIs.
    pub fn set_active_request(&mut self, request_id: Option<String>) {
        match request_id {
            Some(query_id) => {
                if let Err(error) = self.acquire_query_lease(&query_id) {
                    eprintln!("[sidecar:{}] {}", self.conversation_id, error);
                }
            }
            None => {
                if let Some(active) = self.active_query_lease.take() {
                    if let Ok(mut state) = active.dispatch.state.lock() {
                        *state = QueryDispatchState::Cancelled;
                    }
                }
            }
        }
    }

    /// Acquire the sole query lease. Re-acquiring the same query is
    /// idempotent; a different live query is a typed conflict.
    pub fn acquire_query_lease(&mut self, query_id: &str) -> Result<(QueryLease, bool), String> {
        if let Some(existing) = &self.active_query_lease {
            if existing.lease.query_id == query_id
                && existing.lease.process_generation == self.process_generation
            {
                return Ok((existing.lease.clone(), false));
            }
            return Err(format!(
                "QUERY_LEASE_CONFLICT: conversation {} already owns query {}",
                self.conversation_id, existing.lease.query_id
            ));
        }

        let acquired_at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let lease = QueryLease {
            query_id: query_id.to_string(),
            lease_id: uuid::Uuid::new_v4().to_string(),
            process_generation: self.process_generation,
            acquired_at_ms,
        };
        self.active_query_lease = Some(ActiveQueryLease {
            lease: lease.clone(),
            dispatch: QueryDispatchAuthority::pending(),
        });
        Ok((lease, true))
    }

    /// Release only the exact current lease. Stale terminal/cancel paths are
    /// harmless and cannot clear a replacement query.
    pub fn release_query_lease(
        &mut self,
        query_id: &str,
        lease_id: &str,
        process_generation: u64,
    ) -> bool {
        let matches = self.active_query_lease.as_ref().is_some_and(|active| {
            active.lease.query_id == query_id
                && active.lease.lease_id == lease_id
                && active.lease.process_generation == process_generation
        });
        if matches {
            if let Some(active) = self.active_query_lease.take() {
                if let Ok(mut state) = active.dispatch.state.lock() {
                    *state = QueryDispatchState::Cancelled;
                }
            }
        }
        matches
    }

    /// Claim the exact active query lease as the authority for one real
    /// terminal notification. Kill/retirement use the same lease slot for
    /// their synthetic terminal, so taking it here makes the two paths
    /// mutually exclusive without holding a registry lock across emission.
    pub(super) fn claim_terminal_query_lease(
        &mut self,
        request_id: &str,
        process_generation: u64,
    ) -> bool {
        let matches = self.active_query_lease.as_ref().is_some_and(|active| {
            self.process_generation == process_generation
                && active.lease.query_id == request_id
                && active.lease.process_generation == process_generation
        });
        if matches {
            if let Some(active) = self.active_query_lease.take() {
                if let Ok(mut state) = active.dispatch.state.lock() {
                    *state = QueryDispatchState::Cancelled;
                }
            }
        }
        matches
    }

    pub fn query_lease(&self) -> Option<&QueryLease> {
        self.active_query_lease.as_ref().map(|active| &active.lease)
    }

    pub(super) fn query_dispatch_authority(
        &self,
        lease: &QueryLease,
    ) -> Result<QueryDispatchAuthority, String> {
        let active = self
            .active_query_lease
            .as_ref()
            .filter(|active| &active.lease == lease)
            .ok_or_else(|| format!("QUERY_LEASE_STALE: {}", lease.query_id))?;
        Ok(active.dispatch.clone())
    }

    /// Attempt to synchronously suppress an exact pending query before it ever
    /// becomes visible on the sidecar command channel.
    pub(super) fn try_suppress_pending_query(
        &mut self,
        query_id: &str,
        lease_id: &str,
        process_generation: u64,
    ) -> Result<bool, String> {
        let dispatch = self
            .active_query_lease
            .as_ref()
            .filter(|active| {
                active.lease.query_id == query_id
                    && active.lease.lease_id == lease_id
                    && active.lease.process_generation == process_generation
            })
            .map(|active| active.dispatch.clone())
            .ok_or_else(|| format!("QUERY_LEASE_STALE: {}", query_id))?;
        let mut state = dispatch
            .state
            .lock()
            .map_err(|_| "QUERY_UNAVAILABLE: dispatch state poisoned".to_string())?;
        match *state {
            QueryDispatchState::Pending => {
                *state = QueryDispatchState::Cancelled;
                self.active_query_lease.take();
                Ok(true)
            }
            QueryDispatchState::Dispatched => Ok(false),
            QueryDispatchState::Cancelled => Err(format!("QUERY_LEASE_STALE: {}", query_id)),
        }
    }

    /// Atomically classify an exact cancellation against reserved fulfillment.
    /// Pending cancellation removes the lease without producing an interrupt;
    /// dispatched cancellation returns the channel only after Query is visible
    /// and retains the live lease until the matching terminal/process-exit
    /// path clears it.
    pub(super) fn cancel_query(
        &mut self,
        query_id: &str,
        lease_id: &str,
        process_generation: u64,
    ) -> Result<QueryCancellation, String> {
        if self.try_suppress_pending_query(query_id, lease_id, process_generation)? {
            return Ok(QueryCancellation::PendingSuppressed);
        }

        let dispatch = self
            .active_query_lease
            .as_ref()
            .filter(|active| {
                active.lease.query_id == query_id
                    && active.lease.lease_id == lease_id
                    && active.lease.process_generation == process_generation
            })
            .map(|active| active.dispatch.clone())
            .ok_or_else(|| format!("QUERY_LEASE_STALE: {}", query_id))?;
        let mut state = dispatch
            .state
            .lock()
            .map_err(|_| "QUERY_UNAVAILABLE: dispatch state poisoned".to_string())?;
        let cancellation = match *state {
            QueryDispatchState::Dispatched => {
                QueryCancellation::Dispatched(self.command_tx.clone().ok_or_else(|| {
                    "QUERY_UNAVAILABLE: sidecar command channel closed".to_string()
                })?)
            }
            QueryDispatchState::Pending => return Err(format!("QUERY_LEASE_STALE: {}", query_id)),
            QueryDispatchState::Cancelled => {
                return Err(format!("QUERY_LEASE_STALE: {}", query_id))
            }
        };
        *state = QueryDispatchState::Cancelled;
        Ok(cancellation)
    }

    /// Update last_activity timestamp (for LRU tracking)
    pub fn touch(&mut self) {
        self.last_activity = std::time::Instant::now();
    }

    /// Expose the command sender for broadcast (clone-friendly)
    pub fn command_tx(&self) -> Option<&mpsc::Sender<String>> {
        self.command_tx.as_ref()
    }

    pub(super) fn control_transport(&self) -> Result<ControlTransport, String> {
        Ok(ControlTransport {
            command_tx: self
                .command_tx
                .clone()
                .ok_or_else(|| "CONTROL_UNAVAILABLE: sidecar command channel closed".to_string())?,
            pending_responses: Arc::clone(&self.pending_responses),
            process_generation: self.process_generation,
        })
    }

    pub(super) fn process_generation(&self) -> u64 {
        self.process_generation
    }

    /// Send a pre-serialized JSON line to this sidecar.
    pub async fn send_json_line(&self, line: &str) -> Result<(), String> {
        let tx = self
            .command_tx
            .as_ref()
            .ok_or_else(|| "Sidecar not running (no command channel)".to_string())?;

        tx.send(line.to_string())
            .await
            .map_err(|e| format!("Failed to send command: {}", e))?;

        Ok(())
    }

    /// Send a command to this sidecar
    pub async fn send_command(&self, command: SidecarCommand) -> Result<(), String> {
        let json = serde_json::to_string(&command)
            .map_err(|e| format!("Failed to serialize command: {}", e))?;
        self.send_json_line(&json).await
    }

    /// Send a command and wait for a response with timeout.
    ///
    /// Used for request-response style commands routed through the sidecar.
    ///
    /// # Arguments
    /// * `command` - The command to send
    /// * `request_id` - The request ID to correlate with the response
    /// * `timeout` - Maximum time to wait for response
    ///
    /// # Returns
    /// * `Ok(serde_json::Value)` - The response payload
    /// * `Err(String)` - Error if timeout, channel closed, or send failed
    pub async fn send_command_with_response(
        &self,
        command: SidecarCommand,
        request_id: &str,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, String> {
        self.control_transport()?
            .send_control_and_wait(command, request_id, timeout)
            .await
    }

    /// Route a response event to the pending response channel.
    ///
    /// Called by the stdout reader when a response event is received.
    /// Returns true if the event was routed to a pending response, false otherwise.
    pub async fn route_response(&self, request_id: &str, response: serde_json::Value) -> bool {
        let mut pending = self.pending_responses.lock().await;
        if let Some(entry) = pending.remove(request_id) {
            // Send response (ignore error if receiver was dropped)
            entry.sender.send(response).is_ok()
        } else {
            false
        }
    }

    /// Set the window for event emission
    pub fn set_window(&mut self, window: Window) {
        self.window = Some(window);
    }

    /// Get the window reference
    pub fn get_window(&self) -> Option<&Window> {
        self.window.as_ref()
    }

    /// Kill the sidecar process (idempotent).
    /// If there's an active request, emits a synthetic SIDECAR_KILLED error event
    /// so the frontend doesn't hang (GAP-2 fix).
    pub async fn kill(&mut self) {
        if let Err(error) = self.kill_confirmed().await {
            eprintln!("[sidecar:{}] kill failed: {}", self.conversation_id, error);
        }
    }

    /// Kill this exact handle and report whether process death was confirmed.
    /// Cleanup still runs on termination failure so pending callers unblock,
    /// but lineage must quarantine its target when this returns `Err`.
    pub(crate) async fn kill_confirmed(&mut self) -> Result<(), String> {
        if self.is_killed && self.termination_confirmed {
            return Ok(());
        }
        if self.is_killed && self.host_process.is_none() && !self.termination_confirmed {
            return Err("sidecar termination was not confirmed".to_string());
        }

        // Capture active request + window BEFORE clearing state.
        // .take() ensures at-most-once: if stdout_reader races with kill(),
        // only the first caller gets the request_id.
        let active_request = self.active_query_lease.take().map(|active| {
            if let Ok(mut state) = active.dispatch.state.lock() {
                *state = QueryDispatchState::Cancelled;
            }
            active.lease.query_id
        });
        let window = self.window.clone();

        // Fence new ingress before awaiting any exact-owner termination.
        self.command_tx = None;

        // BUG-1 FIX: Drain pending responses so callers get immediate RecvError
        // instead of waiting for the full timeout duration.
        {
            let mut pending = self.pending_responses.lock().await;
            let count = pending.len();
            pending.clear(); // Dropping Senders signals RecvError on all Receivers
            if count > 0 {
                eprintln!(
                    "[sidecar:{}] kill() drained {} pending response(s)",
                    self.conversation_id, count
                );
            }
        }

        // Notify the active query after its command/response paths are fenced,
        // but before waiting for process termination. A failed or mismatched
        // termination must not leave the UI waiting forever. The lease take
        // above makes this at-most-once across a later cleanup retry.
        if let Some(request_id) = active_request.as_deref() {
            self.emit_synthetic_terminal_notification(request_id, window.as_ref());
        }

        let Some(control) = self.host_process.as_ref().cloned() else {
            self.is_killed = true;
            self.termination_confirmed = true;
            return Ok(());
        };
        let owner = control.owner();
        let termination_result = match control.terminate(owner).await {
            Ok(receipt) if receipt.owner() == owner => {
                if self
                    .host_process
                    .as_ref()
                    .is_some_and(|current| current.owner() == owner)
                {
                    self.host_process = None;
                }
                self.is_killed = true;
                self.termination_confirmed = true;
                Ok(())
            }
            Ok(receipt) => {
                self.is_killed = false;
                self.termination_confirmed = false;
                Err(format!(
                    "sidecar cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                ))
            }
            Err(error) => {
                self.is_killed = false;
                self.termination_confirmed = false;
                Err(error.to_string())
            }
        };

        termination_result
    }

    /// Emit the one synthetic SIDECAR_KILLED notification for a query whose
    /// lease was taken by this kill (GAP-2 fix). Shared by both kill paths so
    /// the window emission and the test seam cannot drift apart.
    fn emit_synthetic_terminal_notification(&self, request_id: &str, window: Option<&Window>) {
        eprintln!(
            "[sidecar:{}] kill() emitting synthetic error for active request {}",
            self.conversation_id, request_id
        );
        let payload = serde_json::json!({
            "conversationId": self.conversation_id,
            "requestId": request_id,
            "code": "SIDECAR_KILLED",
            "message": "Sidecar was terminated",
            "recoverable": false,
        });
        if let Some(window) = window {
            let _ = window.emit("orion://session/error", payload.clone());
        }
        #[cfg(test)]
        if let Some(sender) = &self.session_error_tx_for_test {
            let _ = sender.send(payload);
        }
    }

    /// Check if the sidecar has been killed or its process has exited
    pub fn is_killed(&self) -> bool {
        self.is_killed
    }

    #[cfg(test)]
    pub(super) fn termination_confirmed_for_test(&self) -> bool {
        self.termination_confirmed
    }

    /// Get the currently active request ID (if any).
    /// Used by stdout_reader to emit synthetic error events on crash.
    pub fn get_active_request(&self) -> Option<&str> {
        self.active_query_lease
            .as_ref()
            .map(|active| active.lease.query_id.as_str())
    }

    /// Mark that the sidecar stdout stream has closed. A real child may still
    /// have live descendants, so stream EOF alone is never termination proof.
    /// Clears active request, drains pending responses, and marks as killed.
    ///
    /// NOTE: This method stays synchronous to avoid deadlock with sidecars write lock.
    /// Uses try_lock() on pending_responses -- if contended (rare), the responses
    /// will be drained by the timeout in send_command_with_response instead.
    pub fn mark_process_exited(&mut self) {
        if let Some(active) = self.active_query_lease.take() {
            if let Ok(mut state) = active.dispatch.state.lock() {
                *state = QueryDispatchState::Cancelled;
            }
        }
        self.command_tx = None;

        let terminal_receipt = self.host_process.as_ref().and_then(|control| {
            let terminal = control.terminal_watch();
            let status = terminal.borrow().clone();
            match status {
                HostProcessStatus::Terminal(receipt) if receipt.owner() == control.owner() => {
                    Some(receipt)
                }
                _ => None,
            }
        });
        if terminal_receipt.is_some() {
            self.host_process = None;
            self.is_killed = true;
            self.termination_confirmed = true;
        } else if self.host_process.is_none() && self.termination_confirmed {
            self.is_killed = true;
        } else {
            self.is_killed = false;
            self.termination_confirmed = false;
        }

        // BUG-1 FIX: Drain pending responses (best-effort via try_lock).
        // If the lock is contended, callers fall back to their existing timeout.
        if let Ok(mut pending) = self.pending_responses.try_lock() {
            let count = pending.len();
            pending.clear(); // Dropping Senders signals RecvError on all Receivers
            if count > 0 {
                eprintln!(
                    "[sidecar:{}] mark_process_exited() drained {} pending response(s)",
                    self.conversation_id, count
                );
            }
        }
    }
}

#[cfg(test)]
mod query_identity_tests {
    use super::*;
    use crate::sidecar::host_process::{test_support, HostProcessOwner};

    fn mock_handle_with_transport() -> (SidecarHandle, mpsc::Receiver<String>) {
        let (command_tx, command_rx) = mpsc::channel(8);
        let mut handle = SidecarHandle::new_mock("conversation-a".to_string());
        handle.command_tx = Some(command_tx);
        (handle, command_rx)
    }

    #[test]
    fn sidecar_registry_query_lease_is_idempotent_and_conflict_safe() {
        let mut handle = SidecarHandle::new_mock("conversation-a".to_string());
        let (lease, acquired) = handle.acquire_query_lease("query-a").unwrap();
        assert!(acquired);

        let (same, acquired_again) = handle.acquire_query_lease("query-a").unwrap();
        assert!(!acquired_again);
        assert_eq!(same, lease);
        assert!(handle
            .acquire_query_lease("query-b")
            .unwrap_err()
            .contains("QUERY_LEASE_CONFLICT"));

        assert!(!handle.release_query_lease("query-a", "wrong", lease.process_generation));
        assert_eq!(handle.get_active_request(), Some("query-a"));
        assert!(handle.release_query_lease(
            &lease.query_id,
            &lease.lease_id,
            lease.process_generation
        ));
        assert!(!handle.release_query_lease(
            &lease.query_id,
            &lease.lease_id,
            lease.process_generation
        ));
        assert!(!handle.has_active_request());
    }

    #[test]
    fn exact_terminal_claim_releases_once_and_cancels_dispatch_authority() {
        let mut handle = SidecarHandle::new_mock("terminal-claim".to_string());
        let (lease, _) = handle.acquire_query_lease("query-a").unwrap();
        let dispatch = handle.query_dispatch_authority(&lease).unwrap();
        *dispatch.state.lock().unwrap() = QueryDispatchState::Dispatched;

        assert!(!handle.claim_terminal_query_lease("stale-query", lease.process_generation));
        assert!(!handle.claim_terminal_query_lease("query-a", lease.process_generation + 1));
        assert_eq!(handle.query_lease(), Some(&lease));
        assert_eq!(
            *dispatch.state.lock().unwrap(),
            QueryDispatchState::Dispatched
        );

        assert!(handle.claim_terminal_query_lease("query-a", lease.process_generation));
        assert!(handle.query_lease().is_none());
        assert_eq!(
            *dispatch.state.lock().unwrap(),
            QueryDispatchState::Cancelled
        );
        assert!(!handle.claim_terminal_query_lease("query-a", lease.process_generation));
    }

    #[test]
    fn pending_query_suppression_cancels_exact_lease_without_dispatch() {
        let (mut handle, _commands) = mock_handle_with_transport();
        let (lease, _) = handle.acquire_query_lease("query-a").unwrap();

        assert!(handle
            .try_suppress_pending_query(&lease.query_id, &lease.lease_id, lease.process_generation,)
            .unwrap());
        assert!(handle.query_lease().is_none());
        assert!(handle
            .cancel_query(&lease.query_id, &lease.lease_id, lease.process_generation)
            .unwrap_err()
            .contains("QUERY_LEASE_STALE"));
    }

    #[test]
    fn pending_query_suppression_leaves_dispatched_query_live_for_exact_interrupt() {
        let (mut handle, _commands) = mock_handle_with_transport();
        let (lease, _) = handle.acquire_query_lease("query-a").unwrap();
        let dispatch = handle.query_dispatch_authority(&lease).unwrap();
        *dispatch.state.lock().unwrap() = QueryDispatchState::Dispatched;

        assert!(!handle
            .try_suppress_pending_query(&lease.query_id, &lease.lease_id, lease.process_generation,)
            .unwrap());
        assert_eq!(handle.query_lease(), Some(&lease));
        match handle
            .cancel_query(&lease.query_id, &lease.lease_id, lease.process_generation)
            .unwrap()
        {
            QueryCancellation::Dispatched(_) => {}
            QueryCancellation::PendingSuppressed => {
                panic!("dispatched query must remain live for interrupt commit")
            }
        }
        assert_eq!(
            *dispatch.state.lock().unwrap(),
            QueryDispatchState::Cancelled
        );
    }

    #[tokio::test]
    async fn sidecar_registry_control_response_never_mutates_query_lease() {
        let (mut handle, mut command_rx) = mock_handle_with_transport();
        let (lease, _) = handle.acquire_query_lease("query-a").unwrap();
        let handle = Arc::new(handle);
        let waiter = {
            let handle = Arc::clone(&handle);
            tokio::spawn(async move {
                handle
                    .send_command_with_response(
                        SidecarCommand::Ping,
                        "control-a",
                        std::time::Duration::from_secs(1),
                    )
                    .await
            })
        };

        command_rx.recv().await.expect("control command sent");
        assert_eq!(handle.get_active_request(), Some("query-a"));
        assert!(
            handle
                .route_response("control-a", serde_json::json!({"ok": true}))
                .await
        );
        assert_eq!(
            waiter.await.unwrap().unwrap(),
            serde_json::json!({"ok": true})
        );
        assert_eq!(handle.query_lease(), Some(&lease));
        assert!(
            !handle
                .route_response("control-a", serde_json::json!({"duplicate": true}))
                .await
        );
    }

    #[tokio::test]
    async fn sidecar_registry_control_timeout_is_indeterminate_and_late_response_is_ignored() {
        let (mut handle, mut command_rx) = mock_handle_with_transport();
        let (lease, _) = handle.acquire_query_lease("query-a").unwrap();
        let handle = Arc::new(handle);
        let waiter = {
            let handle = Arc::clone(&handle);
            tokio::spawn(async move {
                handle
                    .send_command_with_response(
                        SidecarCommand::Ping,
                        "control-timeout",
                        std::time::Duration::from_millis(10),
                    )
                    .await
            })
        };

        command_rx.recv().await.expect("control command sent");
        let error = waiter.await.unwrap().unwrap_err();
        assert!(error.contains("CONTROL_INDETERMINATE"));
        assert_eq!(handle.query_lease(), Some(&lease));
        assert!(
            !handle
                .route_response("control-timeout", serde_json::json!({"late": true}))
                .await
        );
    }

    #[tokio::test]
    async fn sidecar_registry_response_channel_closure_after_send_is_indeterminate() {
        let (mut handle, mut command_rx) = mock_handle_with_transport();
        let transport = handle.control_transport().unwrap();
        let waiter = tokio::spawn(async move {
            transport
                .send_control_and_wait(
                    SidecarCommand::Ping,
                    "control-closed",
                    std::time::Duration::from_secs(1),
                )
                .await
        });

        command_rx.recv().await.expect("control command sent");
        handle.mark_process_exited();
        let error = waiter.await.unwrap().unwrap_err();
        assert!(error.starts_with("CONTROL_INDETERMINATE:"));
    }

    #[tokio::test]
    async fn sidecar_registry_pre_send_channel_failure_remains_unavailable() {
        let (handle, command_rx) = mock_handle_with_transport();
        drop(command_rx);
        let error = handle
            .send_command_with_response(
                SidecarCommand::Ping,
                "control-unsent",
                std::time::Duration::from_secs(1),
            )
            .await
            .unwrap_err();
        assert!(error.starts_with("CONTROL_UNAVAILABLE:"));
    }

    #[tokio::test]
    async fn sidecar_registry_kill_failure_still_emits_active_request_terminal_error() {
        let owner = HostProcessOwner::new(8_701).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let (command_tx, _command_rx) = mpsc::channel(1);
        let mut handle = SidecarHandle::new_with_process_generation(
            "conversation-a".to_string(),
            control,
            command_tx,
            None,
            owner.get(),
        );
        handle.acquire_query_lease("query-a").unwrap();
        let (session_error_tx, mut session_error_rx) = mpsc::unbounded_channel();
        handle.session_error_tx_for_test = Some(session_error_tx);

        let (termination, ()) = tokio::join!(
            handle.kill_confirmed(),
            driver.answer_unconfirmed("forced termination failure"),
        );

        assert!(termination
            .unwrap_err()
            .contains("forced termination failure"));
        assert_eq!(
            session_error_rx
                .try_recv()
                .expect("active request must receive one terminal session error"),
            serde_json::json!({
                "conversationId": "conversation-a",
                "requestId": "query-a",
                "code": "SIDECAR_KILLED",
                "message": "Sidecar was terminated",
                "recoverable": false,
            })
        );
        assert!(session_error_rx.try_recv().is_err());
        assert_eq!(driver.termination_requests_observed(), 1);
        assert!(handle.get_active_request().is_none());
        assert!(!handle.termination_confirmed_for_test());
        assert!(handle.host_process.is_some());
    }

    #[tokio::test]
    async fn unconfirmed_kill_notifies_active_query_once_before_terminal_retry() {
        let owner = HostProcessOwner::new(8_302).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let (command_tx, _command_rx) = mpsc::channel(1);
        let mut handle = SidecarHandle::new_with_process_generation(
            "unconfirmed-active".to_string(),
            control,
            command_tx,
            None,
            owner.get(),
        );
        handle.acquire_query_lease("active-query").unwrap();
        let (session_error_tx, mut session_error_rx) = mpsc::unbounded_channel();
        handle.session_error_tx_for_test = Some(session_error_tx);

        let (first, ()) = tokio::join!(
            handle.kill_confirmed(),
            driver.answer_unconfirmed("registry active query cleanup unconfirmed")
        );
        assert!(first.unwrap_err().contains("cleanup unconfirmed"));
        session_error_rx
            .try_recv()
            .expect("active query must be notified before the termination retry");
        assert!(session_error_rx.try_recv().is_err());
        assert!(!handle.termination_confirmed_for_test());
        assert!(handle.host_process.is_some());

        let (retry, receipt) = tokio::join!(handle.kill_confirmed(), driver.answer_terminal());
        retry.unwrap();
        assert_eq!(receipt.owner(), owner);
        assert!(
            session_error_rx.try_recv().is_err(),
            "terminal retry must not synthesize a second notification"
        );
    }

    #[tokio::test]
    async fn sidecar_registry_rejects_same_control_id_with_another_payload() {
        let (handle, mut command_rx) = mock_handle_with_transport();
        let handle = Arc::new(handle);
        let first = {
            let handle = Arc::clone(&handle);
            tokio::spawn(async move {
                handle
                    .send_command_with_response(
                        SidecarCommand::Ping,
                        "control-reused",
                        std::time::Duration::from_secs(1),
                    )
                    .await
            })
        };
        command_rx.recv().await.expect("first control command sent");

        let error = handle
            .send_command_with_response(
                SidecarCommand::Interrupt {
                    id: "other".to_string(),
                },
                "control-reused",
                std::time::Duration::from_secs(1),
            )
            .await
            .unwrap_err();
        assert!(error.contains("CONTROL_ID_REUSE"));

        assert!(
            handle
                .route_response("control-reused", serde_json::json!({"ok": true}))
                .await
        );
        first.await.unwrap().unwrap();
    }
}
