//! Cron Service Manager
//!
//! Manages the standalone `cron-service.mjs` Node.js process that runs
//! background scheduled jobs. This is a singleton (not per-conversation).
//!
//! The cron service communicates with Rust via stdin/stdout JSON-line protocol:
//! - Rust sends commands: shutdown, sync, runNow
//! - Node emits events: emitted to frontend via "orion://cron/update"
//!
//! Auto-restarts on crash with exponential backoff (1s, 5s, 30s), max 3 retries.

use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use tauri::Emitter;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, Mutex, Notify};

use super::config::{
    configure_sidecar_env, fetch_proxy_config, get_sdk_auth_config, load_dotenv,
    resolve_node_binary, resolve_project_root, resolve_sidecar_file, HostLaunchRole, SdkAuthConfig,
};
use super::host_process::{
    spawn_supervised, HostProcessControl, HostProcessOwner, HostProcessStatus,
    HostProcessTerminalReceipt, UnpublishedHostProcess,
};
use super::host_protocol::{
    await_validated_host_activation, sanitized_host_stderr_metadata, HostActivationRequest,
    HostProtocolError, HostProtocolValidator, HostRuntimeLifetimeError,
    HostRuntimeLifetimeValidator,
};
use serde::{Deserialize, Deserializer};

/// Backoff delays for auto-restart (in seconds)
const RESTART_BACKOFF_SECS: [u64; 3] = [1, 5, 30];

/// Maximum number of restart attempts before giving up
const MAX_RESTARTS: u32 = 3;

struct CronSpawnPlan {
    command: Command,
    process_generation: u64,
    birth: super::config::HostBirthSnapshotV1,
}

#[derive(Clone)]
struct PublishedCronHost {
    control: HostProcessControl,
    stdin_tx: mpsc::Sender<String>,
}

#[derive(Clone)]
struct CronRuntimeLifetime {
    manager: Arc<Mutex<CronServiceManager>>,
    control: HostProcessControl,
    stdin_tx: mpsc::Sender<String>,
}

#[derive(Clone)]
struct CronCleanupAuthority {
    control: HostProcessControl,
    state: Arc<StdMutex<CronCleanupState>>,
    outcome_tx: tokio::sync::watch::Sender<CronCleanupOutcome>,
}

struct CronCleanupState {
    outcome: CronCleanupOutcome,
    next_attempt: u64,
}

#[derive(Clone, Debug)]
enum CronCleanupOutcome {
    Open,
    InFlight {
        attempt: u64,
    },
    Terminal {
        attempt: u64,
        receipt: HostProcessTerminalReceipt,
    },
    Unconfirmed {
        attempt: u64,
        error: String,
    },
}

struct CronCleanupAttempt {
    authority: CronCleanupAuthority,
    attempt: u64,
}

impl CronCleanupAuthority {
    fn new(control: HostProcessControl) -> Self {
        let (outcome_tx, _outcome_rx) = tokio::sync::watch::channel(CronCleanupOutcome::Open);
        Self {
            control,
            state: Arc::new(StdMutex::new(CronCleanupState {
                outcome: CronCleanupOutcome::Open,
                next_attempt: 0,
            })),
            outcome_tx,
        }
    }

    fn matches(&self, control: &HostProcessControl) -> bool {
        CronServiceManager::same_host_process(&self.control, control)
    }

    fn request_cleanup(&self) -> CronCleanupAttempt {
        let mut status_watch = self.control.terminal_watch();
        let status_before_request = status_watch.borrow_and_update().clone();

        let attempt = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match &state.outcome {
                CronCleanupOutcome::InFlight { attempt }
                | CronCleanupOutcome::Terminal { attempt, .. } => {
                    return CronCleanupAttempt {
                        authority: self.clone(),
                        attempt: *attempt,
                    };
                }
                CronCleanupOutcome::Open | CronCleanupOutcome::Unconfirmed { .. } => {}
            }

            if let HostProcessStatus::Terminal(receipt) = status_before_request {
                let attempt = state.next_attempt;
                let outcome = CronCleanupOutcome::Terminal { attempt, receipt };
                state.outcome = outcome.clone();
                self.outcome_tx.send_replace(outcome);
                return CronCleanupAttempt {
                    authority: self.clone(),
                    attempt,
                };
            }

            state.next_attempt = state.next_attempt.saturating_add(1);
            let attempt = state.next_attempt;
            let outcome = CronCleanupOutcome::InFlight { attempt };
            state.outcome = outcome.clone();
            self.outcome_tx.send_replace(outcome);
            attempt
        };

        // The attempt is committed under the synchronous authority lock before
        // the actor request is queued. Concurrent roots therefore join this
        // exact attempt instead of reopening the same unconfirmed status.
        self.control.terminate_now(self.control.owner());
        let authority = self.clone();
        tokio::spawn(async move {
            let owner = authority.control.owner();
            let outcome = loop {
                if status_watch.changed().await.is_err() {
                    let final_status = status_watch.borrow().clone();
                    break CronServiceManager::exact_terminal_outcome(owner, &final_status)
                        .unwrap_or_else(|| {
                            Err(format!(
                                "cron host owner {} status watch closed before cleanup attempt {} completed",
                                owner.get(),
                                attempt
                            ))
                        });
                }
                let status = status_watch.borrow_and_update().clone();
                if let Some(outcome) = CronServiceManager::exact_terminal_outcome(owner, &status) {
                    break outcome;
                }
            };
            authority.finish_attempt(attempt, outcome);
        });

        CronCleanupAttempt {
            authority: self.clone(),
            attempt,
        }
    }

    fn finish_attempt(&self, attempt: u64, result: Result<HostProcessTerminalReceipt, String>) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !matches!(
            state.outcome,
            CronCleanupOutcome::InFlight {
                attempt: current
            } if current == attempt
        ) {
            return;
        }
        let outcome = match result {
            Ok(receipt) => CronCleanupOutcome::Terminal { attempt, receipt },
            Err(error) => CronCleanupOutcome::Unconfirmed { attempt, error },
        };
        state.outcome = outcome.clone();
        self.outcome_tx.send_replace(outcome);
    }
}

impl CronCleanupAttempt {
    fn control(&self) -> &HostProcessControl {
        &self.authority.control
    }

    async fn wait(self) -> Result<HostProcessTerminalReceipt, String> {
        let mut outcomes = self.authority.outcome_tx.subscribe();
        loop {
            match outcomes.borrow().clone() {
                CronCleanupOutcome::Terminal { receipt, .. } => return Ok(receipt),
                CronCleanupOutcome::Unconfirmed { attempt, error } if attempt >= self.attempt => {
                    return Err(error);
                }
                CronCleanupOutcome::Open
                | CronCleanupOutcome::InFlight { .. }
                | CronCleanupOutcome::Unconfirmed { .. } => {}
            }
            if outcomes.changed().await.is_err() {
                return Err(format!(
                    "cron cleanup authority closed before attempt {} completed",
                    self.attempt
                ));
            }
        }
    }
}

struct ManagedUnpublishedCronHost {
    inner: Option<UnpublishedHostProcess>,
    cleanup: CronCleanupAuthority,
}

impl ManagedUnpublishedCronHost {
    fn new(inner: UnpublishedHostProcess, cleanup: CronCleanupAuthority) -> Self {
        Self {
            inner: Some(inner),
            cleanup,
        }
    }

    fn stdio_mut(&mut self) -> &mut super::host_process::HostProcessStdio {
        self.inner
            .as_mut()
            .expect("managed cron lease may be consumed only once")
            .stdio_mut()
    }

    fn publish(mut self) -> super::host_process::HostProcessPublication {
        self.inner
            .take()
            .expect("managed cron lease may be published only once")
            .publish()
    }

    fn request_cleanup(mut self) -> CronCleanupAttempt {
        let attempt = self.cleanup.request_cleanup();
        let inner = self
            .inner
            .take()
            .expect("managed cron lease cleanup may be requested only once");
        let (_stdio, control) = inner.publish().into_parts();
        debug_assert!(self.cleanup.matches(&control));
        attempt
    }
}

impl Drop for ManagedUnpublishedCronHost {
    fn drop(&mut self) {
        let Some(inner) = self.inner.take() else {
            return;
        };
        let _attempt = self.cleanup.request_cleanup();
        let (_stdio, control) = inner.publish().into_parts();
        debug_assert!(self.cleanup.matches(&control));
    }
}

#[must_use = "a prepared cron host must be activated or explicitly aborted"]
pub(crate) struct PreparedCronHost {
    reservation: u64,
    owner: HostProcessOwner,
    unpublished: ManagedUnpublishedCronHost,
    control: HostProcessControl,
    stdin_tx: mpsc::Sender<String>,
    activation_request_tx: tokio::sync::oneshot::Sender<HostActivationRequest>,
    activation_result_rx: tokio::sync::oneshot::Receiver<Result<(), HostProtocolError>>,
    handoff_tx: tokio::sync::oneshot::Sender<()>,
    db_path: String,
}

#[derive(Clone, Copy)]
enum ManagedPublicationFailure {
    Superseded,
    Rejected,
    HandoffFailed,
}

enum RestartEpisodeOutcome {
    Restarted(PublishedCronHost),
    Occupied,
    Exhausted(Option<tauri::WebviewWindow>),
    Shutdown,
}

/// `costUsd` arrives as a number, numeric string, or null depending on the
/// billing route; the typed layer validates the shape without constraining it.
#[derive(Debug)]
struct CronCostUsd;

impl<'de> Deserialize<'de> for CronCostUsd {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        match serde_json::Value::deserialize(deserializer)? {
            serde_json::Value::Null
            | serde_json::Value::Number(_)
            | serde_json::Value::String(_) => Ok(Self),
            _ => Err(serde::de::Error::custom(
                "costUsd must be a number, string, or null",
            )),
        }
    }
}

/// Runtime-only event classification for the cron child. The reader keeps the
/// original JSON for existing window/response payloads, while this typed layer
/// prevents unknown tags from entering correlation or routing.
#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
enum CronRuntimeEvent {
    #[serde(rename = "cronJobStarted")]
    CronJobStarted {
        #[serde(rename = "jobId")]
        _job_id: String,
        #[serde(rename = "jobName")]
        _job_name: String,
        #[serde(rename = "runId")]
        _run_id: String,
    },
    #[serde(rename = "cronJobCompleted")]
    CronJobCompleted {
        #[serde(rename = "jobId")]
        _job_id: String,
        #[serde(rename = "jobName")]
        _job_name: String,
        #[serde(rename = "runId")]
        _run_id: String,
        #[serde(rename = "durationMs")]
        _duration_ms: serde_json::Number,
        #[serde(rename = "summary")]
        _summary: String,
        #[serde(rename = "inputTokens")]
        _input_tokens: u64,
        #[serde(rename = "outputTokens")]
        _output_tokens: u64,
        #[serde(rename = "costUsd")]
        _cost_usd: CronCostUsd,
    },
    #[serde(rename = "cronJobFailed")]
    CronJobFailed {
        #[serde(rename = "jobId")]
        _job_id: String,
        #[serde(rename = "jobName")]
        _job_name: String,
        #[serde(rename = "runId")]
        _run_id: String,
        #[serde(rename = "error")]
        _error: String,
        #[serde(rename = "consecutiveErrors")]
        _consecutive_errors: u64,
    },
    #[serde(rename = "cronJobAutoDisabled")]
    CronJobAutoDisabled {
        #[serde(rename = "jobId")]
        _job_id: String,
        #[serde(rename = "jobName")]
        _job_name: String,
        #[serde(rename = "reason")]
        _reason: String,
    },
    #[serde(rename = "cronServiceReady")]
    CronServiceReady {
        #[serde(rename = "jobCount")]
        _job_count: u64,
    },
    #[serde(rename = "cronRunEvent")]
    CronRunEvent {
        #[serde(rename = "runId")]
        _run_id: String,
        #[serde(rename = "event")]
        _event: serde_json::Value,
    },
    #[serde(rename = "invokeMemoryRequest")]
    InvokeMemoryRequest {
        id: String,
        command: String,
        args: serde_json::Map<String, serde_json::Value>,
    },
    #[serde(rename = "embeddingBackfillNeeded")]
    EmbeddingBackfillNeeded {
        #[serde(rename = "id")]
        _id: String,
        #[serde(rename = "pendingCount")]
        pending_count: u64,
    },
    #[serde(rename = "ack")]
    Ack {
        #[serde(rename = "command")]
        _command: String,
        #[serde(rename = "requestId", default)]
        request_id: Option<String>,
    },
    #[serde(rename = "error")]
    Error {
        #[serde(rename = "message")]
        _message: String,
        #[serde(rename = "requestId", default)]
        request_id: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

impl CronRuntimeEvent {
    /// Only typed request/response receipts may resolve a command waiter; a
    /// requestId riding on any other event type is not correlation authority.
    fn correlation_request_id(&self) -> Option<&str> {
        match self {
            Self::Ack { request_id, .. } | Self::Error { request_id, .. } => request_id.as_deref(),
            _ => None,
        }
    }
}

/// Manages the cron-service.mjs singleton process
pub struct CronServiceManager {
    /// Cloneable control for the exact generation owned by this manager.
    pub(crate) host_process: Option<HostProcessControl>,
    /// Channel sender for writing commands to stdin
    stdin_tx: Option<mpsc::Sender<String>>,
    /// Tauri window reference for emitting events to the frontend
    window: Option<tauri::WebviewWindow>,
    /// Number of restart attempts since last successful 60s uptime
    restart_count: u32,
    /// Stored db_path for restart
    db_path: Option<String>,
    /// Set to true during intentional shutdown to suppress watchdog restart
    intentional_shutdown: bool,
    /// Monotonic authority token invalidating stale in-flight start attempts.
    lifecycle_epoch: u64,
    /// Exact control+sender identity that completed publication handoff.
    runtime_handoff: Option<PublishedCronHost>,
    /// Generation-bound atomic cleanup claim shared with the unpublished lease.
    cleanup_authority: Option<CronCleanupAuthority>,
    /// Notifies the watchdog to wake up immediately on shutdown
    shutdown_notify: Arc<Notify>,
    /// Wakes the singleton watchdog when a new exact host occupies an empty slot.
    host_change_notify: Arc<Notify>,
    /// Handle for the 60s stability reset task (cancelled on new restart)
    stability_reset_handle: Option<tokio::task::JoinHandle<()>>,
    /// At most one watchdog task may supervise this singleton root.
    watchdog_handle: Option<tokio::task::JoinHandle<()>>,
    /// App handle for accessing managed state (Epic 6: memory indexing)
    app_handle: Option<tauri::AppHandle>,
    /// Pending request-response channels keyed by requestId (Automations Phase 1)
    pending_requests:
        Arc<std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>>,
}

impl CronServiceManager {
    /// Create a new CronServiceManager with no active process
    pub fn new() -> Self {
        CronServiceManager {
            host_process: None,
            stdin_tx: None,
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        }
    }

    /// Store the window reference for event emission
    pub fn set_window(&mut self, window: tauri::WebviewWindow) {
        self.window = Some(window);
    }

    /// Store the app handle for accessing managed state (Epic 6: memory indexing)
    pub fn set_app_handle(&mut self, handle: tauri::AppHandle) {
        self.app_handle = Some(handle);
    }

    /// Check if the cron service process is currently running
    pub fn is_running(&self) -> bool {
        match (self.host_process.as_ref(), self.stdin_tx.as_ref()) {
            (Some(control), Some(sender)) if !sender.is_closed() => matches!(
                &*control.terminal_watch().borrow(),
                HostProcessStatus::Running { owner } if *owner == control.owner()
            ),
            _ => false,
        }
    }

    fn same_host_process(left: &HostProcessControl, right: &HostProcessControl) -> bool {
        left.owner() == right.owner()
            && left.leader_pid() == right.leader_pid()
            && left.terminal_watch().same_channel(&right.terminal_watch())
    }

    fn same_published_host(left: &PublishedCronHost, right: &PublishedCronHost) -> bool {
        Self::same_host_process(&left.control, &right.control)
            && left.stdin_tx.same_channel(&right.stdin_tx)
    }

    fn cleanup_authority_for(&mut self, control: &HostProcessControl) -> CronCleanupAuthority {
        if let Some(authority) = self
            .cleanup_authority
            .as_ref()
            .filter(|authority| authority.matches(control))
        {
            return authority.clone();
        }
        let authority = CronCleanupAuthority::new(control.clone());
        self.cleanup_authority = Some(authority.clone());
        authority
    }

    fn clear_terminal_slot(&mut self) {
        let terminal = self
            .host_process
            .as_ref()
            .is_some_and(|control| control.terminal_watch().borrow().is_terminal());
        if terminal {
            self.host_process = None;
            self.stdin_tx = None;
            self.runtime_handoff = None;
            self.cleanup_authority = None;
        }
    }

    fn clear_exact_terminal(&mut self, source: &HostProcessControl) -> bool {
        let exact_terminal = self.host_process.as_ref().is_some_and(|current| {
            Self::same_host_process(current, source)
                && source.terminal_watch().borrow().is_terminal()
        });
        if exact_terminal {
            self.host_process = None;
            self.stdin_tx = None;
            self.runtime_handoff = None;
            self.cleanup_authority = None;
        }
        exact_terminal
    }

    fn advance_lifecycle_epoch(&mut self) -> u64 {
        self.lifecycle_epoch = self.lifecycle_epoch.wrapping_add(1);
        if self.lifecycle_epoch == 0 {
            self.lifecycle_epoch = 1;
        }
        self.lifecycle_epoch
    }

    fn reserve_start(&mut self) -> Option<u64> {
        self.clear_terminal_slot();
        if self.host_process.is_some() {
            return None;
        }
        self.intentional_shutdown = false;
        Some(self.advance_lifecycle_epoch())
    }

    fn start_reservation_is_current(&self, reservation: u64) -> bool {
        self.lifecycle_epoch == reservation && !self.intentional_shutdown
    }

    fn exact_terminal_outcome(
        owner: HostProcessOwner,
        status: &HostProcessStatus,
    ) -> Option<Result<HostProcessTerminalReceipt, String>> {
        if status.owner() != owner {
            return Some(Err(format!(
                "cron cleanup observed owner {} instead of {}",
                status.owner().get(),
                owner.get()
            )));
        }
        match status {
            HostProcessStatus::Terminal(receipt) => Some(Ok(receipt.clone())),
            HostProcessStatus::TerminationUnconfirmed(unconfirmed) => Some(Err(format!(
                "cron host owner {} termination unconfirmed: {}",
                owner.get(),
                unconfirmed.reason()
            ))),
            HostProcessStatus::Running { .. } | HostProcessStatus::Terminating { .. } => None,
        }
    }

    /// Wait for an already-issued exact cleanup request. This observer never
    /// queues another actor request, so an armed lease can request cleanup in
    /// Drop and still obtain terminal confirmation without a duplicate.
    async fn await_exact_terminal(
        control: &HostProcessControl,
    ) -> Result<HostProcessTerminalReceipt, String> {
        let owner = control.owner();
        let mut status_watch = control.terminal_watch();
        loop {
            let status = status_watch.borrow().clone();
            if let Some(outcome) = Self::exact_terminal_outcome(owner, &status) {
                return outcome;
            }
            if status_watch.changed().await.is_err() {
                let final_status = status_watch.borrow().clone();
                if let Some(outcome) = Self::exact_terminal_outcome(owner, &final_status) {
                    return outcome;
                }
                return Err(format!(
                    "cron host owner {} status watch closed before Terminal",
                    owner.get()
                ));
            }
        }
    }

    /// Queue exactly one cleanup request by dropping the armed unpublished
    /// lease, then passively await that request's immutable terminal receipt.
    async fn drop_lease_and_confirm_cleanup(
        manager: Arc<Mutex<Self>>,
        unpublished: ManagedUnpublishedCronHost,
        control: &HostProcessControl,
    ) -> Result<HostProcessTerminalReceipt, String> {
        let cleanup = unpublished.request_cleanup();
        debug_assert!(Self::same_host_process(cleanup.control(), control));
        let receipt = cleanup.wait().await?;
        manager.lock().await.clear_exact_terminal(control);
        Ok(receipt)
    }

    async fn prepare_launch(db_path: &str) -> Result<CronSpawnPlan, String> {
        load_dotenv();
        let cron_path = Self::find_cron_service_path()?;
        let auth_config =
            get_sdk_auth_config().map_err(|e| format!("Failed to configure SDK auth: {e}"))?;
        let proxy_config = match &auth_config {
            SdkAuthConfig::Proxy {
                base_url,
                device_id,
            } => fetch_proxy_config(base_url, device_id).await,
            SdkAuthConfig::DirectApi { .. } => None,
        };

        let node_bin = resolve_node_binary()?;
        let mut command = Command::new(&node_bin);
        command.arg(&cron_path);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let launch_view = configure_sidecar_env(
            &mut command,
            HostLaunchRole::Cron {
                db_path: db_path.to_string(),
                node_binary: node_bin,
                project_dir: resolve_project_root()?,
            },
            &auth_config,
            proxy_config.as_ref(),
            Some(db_path),
        )?;

        Ok(CronSpawnPlan {
            command,
            process_generation: launch_view.generation,
            birth: launch_view.birth,
        })
    }

    /// Find cron-service.mjs strictly inside the selected runtime root.
    fn find_cron_service_path() -> Result<String, String> {
        let project_root = resolve_project_root()?;
        let path = resolve_sidecar_file(
            &project_root,
            std::path::Path::new("cron")
                .join("cron-service.mjs")
                .as_path(),
        )?;
        eprintln!("[cron-service] Entry script: {}", path.display());
        Ok(path.to_string_lossy().to_string())
    }

    /// Start the cron service process
    ///
    /// If already running, returns Ok(()) immediately.
    /// Spawns three async tasks: stdin writer, stdout reader, stderr reader.
    /// Stores `db_path` for potential watchdog restarts.
    #[cfg(test)]
    pub async fn start(&mut self, db_path: String) -> Result<(), String> {
        if let Some(control) = self.host_process.as_ref() {
            if control.terminal_watch().borrow().is_terminal() {
                self.host_process = None;
                self.stdin_tx = None;
            } else {
                eprintln!("[cron-service] Already running, skipping start");
                return Ok(());
            }
        }

        // Store db_path for watchdog restarts
        self.db_path = Some(db_path.clone());
        self.intentional_shutdown = false;

        let prepared = Self::prepare_launch(&db_path).await?;
        let process_generation = prepared.process_generation;
        let birth = prepared.birth;
        let owner = HostProcessOwner::new(process_generation)
            .map_err(|error| format!("Invalid cron host generation: {error}"))?;
        let mut unpublished = spawn_supervised(prepared.command, owner)
            .map_err(|error| format!("Failed to spawn supervised cron service: {error}"))?;
        let control = unpublished.control();
        self.host_process = Some(control.clone());
        self.stdin_tx = None;
        eprintln!(
            "[cron-service] Spawned candidate generation {}",
            process_generation
        );

        let stdin = unpublished
            .stdio_mut()
            .take_stdin()
            .expect("supervised cron host must publish stdin exactly once");
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervised cron host must publish stdout exactly once");
        let stderr = unpublished
            .stdio_mut()
            .take_stderr()
            .expect("supervised cron host must publish stderr exactly once");

        // Create command channel for stdin writes
        let (tx, rx) = mpsc::channel::<String>(100);
        let stdin_tx_clone = tx.clone();

        // Spawn stdin writer task
        tokio::spawn(Self::stdin_writer(stdin, rx));

        // Spawn stdout reader task (emits events to frontend, indexes memory changes, handles invoke)
        let window_clone = self.window.clone();
        let app_handle_clone = self.app_handle.clone();
        let pending_requests_clone = self.pending_requests.clone();
        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (activation_request_tx, activation_request_rx) =
            tokio::sync::oneshot::channel::<HostActivationRequest>();
        let (activation_result_tx, activation_result_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(Self::stdout_reader(
            stdout,
            window_clone,
            app_handle_clone,
            stdin_tx_clone,
            pending_requests_clone,
            birth,
            startup_tx,
            activation_request_rx,
            activation_result_tx,
            handoff_rx,
            None,
        ));

        // Spawn stderr reader task (logging only)
        tokio::spawn(Self::stderr_reader(stderr, process_generation));

        let startup_failure =
            match tokio::time::timeout(std::time::Duration::from_secs(10), startup_rx).await {
                Ok(Ok(Ok(()))) => None,
                Ok(Ok(Err(error))) => {
                    Some(format!("cron host birth attestation failed: {error:?}"))
                }
                Ok(Err(_)) => Some("cron stdout closed before exact Ready".to_string()),
                Err(_) => Some("cron readiness timed out after 10 seconds".to_string()),
            };
        if let Some(error) = startup_failure {
            // Disarm the unpublished lease before requesting termination so
            // this failure path sends exactly one actor request. The control
            // remains installed until exact Terminal is observed.
            let (_stdio, failed_control) = unpublished.publish().into_parts();
            return match failed_control.terminate(owner).await {
                Ok(receipt) if receipt.owner() == owner => {
                    if self
                        .host_process
                        .as_ref()
                        .is_some_and(|current| Self::same_host_process(current, &failed_control))
                    {
                        self.host_process = None;
                    }
                    Err(error)
                }
                Ok(receipt) => Err(format!(
                    "{error}; cron cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                )),
                Err(termination) => Err(format!(
                    "{error}; exact child termination was not confirmed: {termination}"
                )),
            };
        }

        let activation = HostActivationRequest::new(process_generation);
        let activation_command = activation.command_json();
        if activation_request_tx.send(activation).is_err()
            || tx.send(activation_command).await.is_err()
        {
            let (_stdio, failed_control) = unpublished.publish().into_parts();
            return match failed_control.terminate(owner).await {
                Ok(receipt) if receipt.owner() == owner => {
                    Err("cron activation channel closed before acknowledgement".to_string())
                }
                Ok(receipt) => Err(format!(
                    "cron activation channel closed; cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                )),
                Err(termination) => Err(format!(
                    "cron activation channel closed; exact child termination was not confirmed: {termination}"
                )),
            };
        }
        let activation_failure =
            match tokio::time::timeout(std::time::Duration::from_secs(10), activation_result_rx)
                .await
            {
                Ok(Ok(Ok(()))) => None,
                Ok(Ok(Err(error))) => Some(format!("cron host activation failed: {error:?}")),
                Ok(Err(_)) => Some("cron stdout closed before activation ack".to_string()),
                Err(_) => Some("cron activation timed out after 10 seconds".to_string()),
            };
        if let Some(error) = activation_failure {
            let (_stdio, failed_control) = unpublished.publish().into_parts();
            return match failed_control.terminate(owner).await {
                Ok(receipt) if receipt.owner() == owner => Err(error),
                Ok(receipt) => Err(format!(
                    "{error}; cron cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                )),
                Err(termination) => Err(format!(
                    "{error}; exact child termination was not confirmed: {termination}"
                )),
            };
        }

        let (_stdio, published_control) = unpublished.publish().into_parts();
        debug_assert_eq!(published_control.owner(), owner);
        self.db_path = Some(db_path.clone());
        self.intentional_shutdown = false;
        if !self.publish_ready_host(owner, published_control.clone(), tx.clone())? {
            return match published_control.terminate(owner).await {
                Ok(receipt) if receipt.owner() == owner => {
                    Err("cron ready publication was rejected".to_string())
                }
                Ok(receipt) => Err(format!(
                    "cron ready publication was rejected; cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                )),
                Err(termination) => Err(format!(
                    "cron ready publication was rejected; exact child termination was not confirmed: {termination}"
                )),
            };
        }
        if handoff_tx.send(()).is_err() {
            self.stdin_tx = None;
            return match published_control.terminate(owner).await {
                Ok(receipt) if receipt.owner() == owner => {
                    if self
                        .host_process
                        .as_ref()
                        .is_some_and(|current| {
                            Self::same_host_process(current, &published_control)
                        })
                    {
                        self.host_process = None;
                    }
                    Err("cron publication handoff failed".to_string())
                }
                Ok(receipt) => Err(format!(
                    "cron publication handoff failed; cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                )),
                Err(termination) => Err(format!(
                    "cron publication handoff failed; exact child termination was not confirmed: {termination}"
                )),
            };
        }
        eprintln!("[cron-service] Started successfully");

        Ok(())
    }

    /// Prepare one exact generation through strict Ready while its unpublished
    /// lease remains armed. The synchronous spawn occurs while the reserved
    /// slot is locked, so the exact control is installed before the first
    /// post-spawn cancellation point.
    async fn prepare_managed_start(
        manager: Arc<Mutex<Self>>,
        db_path: &str,
    ) -> Result<Option<PreparedCronHost>, String> {
        let reservation = {
            let mut state = manager.lock().await;
            let Some(reservation) = state.reserve_start() else {
                return Ok(None);
            };
            reservation
        };

        let prepared = Self::prepare_launch(db_path).await?;
        let process_generation = prepared.process_generation;
        let birth = prepared.birth;
        let owner = HostProcessOwner::new(process_generation)
            .map_err(|error| format!("Invalid cron host generation: {error}"))?;

        let (mut unpublished, control, window, app_handle, pending_requests) = {
            let mut state = manager.lock().await;
            if !state.start_reservation_is_current(reservation) {
                return Err("cron start was superseded before spawn".to_string());
            }
            if state.host_process.is_some() {
                return Err("cron start reservation lost to an occupied slot".to_string());
            }

            let raw_unpublished = spawn_supervised(prepared.command, owner)
                .map_err(|error| format!("Failed to spawn supervised cron service: {error}"))?;
            let control = raw_unpublished.control();
            let cleanup = CronCleanupAuthority::new(control.clone());
            let unpublished = ManagedUnpublishedCronHost::new(raw_unpublished, cleanup.clone());
            state.host_process = Some(control.clone());
            state.stdin_tx = None;
            state.db_path = Some(db_path.to_string());
            state.runtime_handoff = None;
            state.cleanup_authority = Some(cleanup);
            state.host_change_notify.notify_one();
            (
                unpublished,
                control,
                state.window.clone(),
                state.app_handle.clone(),
                state.pending_requests.clone(),
            )
        };

        let stdin = unpublished
            .stdio_mut()
            .take_stdin()
            .expect("supervised cron host must publish stdin exactly once");
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervised cron host must publish stdout exactly once");
        let stderr = unpublished
            .stdio_mut()
            .take_stderr()
            .expect("supervised cron host must publish stderr exactly once");
        let (stdin_tx, stdin_rx) = mpsc::channel::<String>(100);
        tokio::spawn(Self::stdin_writer(stdin, stdin_rx));

        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (activation_request_tx, activation_request_rx) =
            tokio::sync::oneshot::channel::<HostActivationRequest>();
        let (activation_result_tx, activation_result_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(Self::stdout_reader(
            stdout,
            window,
            app_handle,
            stdin_tx.clone(),
            pending_requests,
            birth,
            startup_tx,
            activation_request_rx,
            activation_result_tx,
            handoff_rx,
            Some(CronRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            }),
        ));
        tokio::spawn(Self::stderr_reader(stderr, process_generation));

        let startup_failure =
            match tokio::time::timeout(std::time::Duration::from_secs(10), startup_rx).await {
                Ok(Ok(Ok(()))) => None,
                Ok(Ok(Err(error))) => {
                    Some(format!("cron host birth attestation failed: {error:?}"))
                }
                Ok(Err(_)) => Some("cron stdout closed before exact Ready".to_string()),
                Err(_) => Some("cron readiness timed out after 10 seconds".to_string()),
            };
        if let Some(error) = startup_failure {
            let owns_cleanup = {
                let state = manager.lock().await;
                state.start_reservation_is_current(reservation)
                    && state
                        .host_process
                        .as_ref()
                        .is_some_and(|current| Self::same_host_process(current, &control))
            };
            if !owns_cleanup {
                // A shutdown advanced the lifecycle epoch and owns the exact
                // control. Disarm this stale lease without issuing a competing
                // request; the shutdown path already queued the cleanup.
                let (_stdio, superseded_control) = unpublished.publish().into_parts();
                debug_assert!(Self::same_host_process(&superseded_control, &control));
                return Err(format!(
                    "{error}; cron start was superseded during readiness"
                ));
            }
            debug_assert_eq!(control.owner(), owner);
            return match Self::drop_lease_and_confirm_cleanup(
                manager.clone(),
                unpublished,
                &control,
            )
            .await
            {
                Ok(_) => Err(error),
                Err(termination) => Err(format!(
                    "{error}; exact child termination was not confirmed: {termination}"
                )),
            };
        }

        Ok(Some(PreparedCronHost {
            reservation,
            owner,
            unpublished,
            control,
            stdin_tx,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
            db_path: db_path.to_string(),
        }))
    }

    pub(crate) async fn prepare_for_activation(
        manager: Arc<Mutex<Self>>,
        db_path: String,
    ) -> Result<PreparedCronHost, String> {
        Self::prepare_managed_start(manager, &db_path)
            .await?
            .ok_or_else(|| "cron activation preparation found an occupied host slot".to_string())
    }

    async fn dispose_prepared_host(
        manager: Arc<Mutex<Self>>,
        reservation: u64,
        unpublished: ManagedUnpublishedCronHost,
        control: &HostProcessControl,
    ) -> Result<HostProcessTerminalReceipt, String> {
        let owns_cleanup = {
            let state = manager.lock().await;
            state.start_reservation_is_current(reservation)
                && state
                    .host_process
                    .as_ref()
                    .is_some_and(|current| Self::same_host_process(current, control))
        };
        if owns_cleanup {
            return Self::drop_lease_and_confirm_cleanup(manager, unpublished, control).await;
        }

        // Lifecycle supersession transfers the single cleanup request to the
        // shutdown owner. Disarm this lease and passively confirm its receipt.
        let (_stdio, superseded_control) = unpublished.publish().into_parts();
        debug_assert!(Self::same_host_process(&superseded_control, control));
        let receipt = Self::await_exact_terminal(control).await?;
        manager.lock().await.clear_exact_terminal(control);
        Ok(receipt)
    }

    async fn dispose_published_host(
        manager: Arc<Mutex<Self>>,
        control: &HostProcessControl,
    ) -> Result<HostProcessTerminalReceipt, String> {
        let cleanup = {
            let mut state = manager.lock().await;
            state.cleanup_authority_for(control).request_cleanup()
        };
        let receipt = cleanup.wait().await?;
        manager.lock().await.clear_exact_terminal(control);
        Ok(receipt)
    }

    pub(crate) async fn abort_prepared(
        manager: Arc<Mutex<Self>>,
        prepared: PreparedCronHost,
    ) -> Result<HostProcessTerminalReceipt, String> {
        let PreparedCronHost {
            reservation,
            unpublished,
            control,
            ..
        } = prepared;
        Self::dispose_prepared_host(manager, reservation, unpublished, &control).await
    }

    /// Activate a strict-Ready generation, then atomically publish and hand it
    /// off. No await occurs inside the publication commit.
    async fn finish_managed_start(
        manager: Arc<Mutex<Self>>,
        prepared: PreparedCronHost,
    ) -> Result<Option<PublishedCronHost>, String> {
        let PreparedCronHost {
            reservation,
            owner,
            unpublished,
            control,
            stdin_tx,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
            db_path,
        } = prepared;

        let still_current = {
            let state = manager.lock().await;
            state.start_reservation_is_current(reservation)
                && state
                    .host_process
                    .as_ref()
                    .is_some_and(|current| Self::same_host_process(current, &control))
        };
        if !still_current {
            return match Self::dispose_prepared_host(
                manager,
                reservation,
                unpublished,
                &control,
            )
            .await
            {
                Ok(_) => Err("cron start was superseded before activation".to_string()),
                Err(cleanup) => Err(format!(
                    "cron start was superseded before activation; exact child termination was not confirmed: {cleanup}"
                )),
            };
        }

        // Register the exact correlation with the sole stdout reader before
        // the command can reach the child. Candidate stdin remains private.
        let activation = HostActivationRequest::new(owner.get());
        let activation_command = activation.command_json();
        let activation_failure = if activation_request_tx.send(activation).is_err() {
            Some("cron activation reader closed before expectation registration".to_string())
        } else if stdin_tx.send(activation_command).await.is_err() {
            Some("cron candidate stdin closed before activation command".to_string())
        } else {
            match tokio::time::timeout(std::time::Duration::from_secs(10), activation_result_rx)
                .await
            {
                Ok(Ok(Ok(()))) => None,
                Ok(Ok(Err(error))) => Some(format!("cron host activation failed: {error:?}")),
                Ok(Err(_)) => Some("cron stdout closed before activation ack".to_string()),
                Err(_) => Some("cron activation timed out after 10 seconds".to_string()),
            }
        };
        if let Some(error) = activation_failure {
            return match Self::dispose_prepared_host(manager, reservation, unpublished, &control)
                .await
            {
                Ok(_) => Err(error),
                Err(cleanup) => Err(format!(
                    "{error}; exact child termination was not confirmed: {cleanup}"
                )),
            };
        }

        let mut unpublished = Some(unpublished);
        let failure = {
            let mut state = manager.lock().await;
            if !state.start_reservation_is_current(reservation)
                || !state
                    .host_process
                    .as_ref()
                    .is_some_and(|current| Self::same_host_process(current, &control))
            {
                ManagedPublicationFailure::Superseded
            } else if !state.publish_ready_host(owner, control.clone(), stdin_tx.clone())? {
                ManagedPublicationFailure::Rejected
            } else {
                let published = PublishedCronHost {
                    control: control.clone(),
                    stdin_tx: stdin_tx.clone(),
                };
                let (_stdio, published_control) = unpublished
                    .take()
                    .expect("activated cron lease must be armed until publication")
                    .publish()
                    .into_parts();
                debug_assert!(Self::same_host_process(&published_control, &control));
                state.runtime_handoff = Some(published.clone());
                state.arm_watchdog_locked(manager.clone(), db_path.clone());
                state.host_change_notify.notify_one();
                if handoff_tx.send(()).is_err() {
                    state.stdin_tx = None;
                    state.runtime_handoff = None;
                    ManagedPublicationFailure::HandoffFailed
                } else {
                    return Ok(Some(published));
                }
            }
        };

        let error = match failure {
            ManagedPublicationFailure::Superseded => {
                "cron start was superseded before publication".to_string()
            }
            ManagedPublicationFailure::Rejected => {
                "cron activated publication was rejected".to_string()
            }
            ManagedPublicationFailure::HandoffFailed => {
                "cron publication handoff failed".to_string()
            }
        };
        let cleanup = if matches!(failure, ManagedPublicationFailure::HandoffFailed) {
            Self::dispose_published_host(manager, &control).await
        } else {
            Self::dispose_prepared_host(
                manager,
                reservation,
                unpublished.expect("rejected cron publication must retain its armed lease"),
                &control,
            )
            .await
        };
        match cleanup {
            Ok(_) => Err(error),
            Err(cleanup) => Err(format!(
                "{error}; exact child termination was not confirmed: {cleanup}"
            )),
        }
    }

    pub(crate) async fn activate_prepared(
        manager: Arc<Mutex<Self>>,
        prepared: PreparedCronHost,
    ) -> Result<(), String> {
        Self::finish_managed_start(manager, prepared).await?;
        Ok(())
    }

    /// Initial managed start activates and publishes before arming supervision.
    async fn start_managed(
        manager: Arc<Mutex<Self>>,
        db_path: String,
    ) -> Result<Option<PublishedCronHost>, String> {
        let Some(ready) = Self::prepare_managed_start(manager.clone(), &db_path).await? else {
            Self::ensure_watchdog(manager, db_path).await;
            return Ok(None);
        };
        Self::finish_managed_start(manager, ready).await
    }

    /// Restart path owned by the already-running watchdog. It must never arm
    /// another watchdog, which keeps both the runtime lifecycle and the future
    /// type graph non-recursive.
    async fn restart_managed_under_watchdog(
        manager: Arc<Mutex<Self>>,
        db_path: String,
    ) -> Result<Option<PublishedCronHost>, String> {
        let Some(ready) = Self::prepare_managed_start(manager.clone(), &db_path).await? else {
            return Ok(None);
        };
        Self::finish_managed_start(manager, ready).await
    }

    /// Start with watchdog monitoring. Call this instead of start() when you have
    /// an Arc<Mutex<Self>> reference (e.g. from lib.rs setup).
    ///
    /// Spawns the cron service and a background watchdog that auto-restarts
    /// on unexpected exit with exponential backoff (1s, 5s, 30s), max 3 retries.
    pub async fn start_with_watchdog(
        manager: Arc<Mutex<Self>>,
        db_path: String,
    ) -> Result<(), String> {
        Self::start_managed(manager, db_path).await?;
        Ok(())
    }

    fn arm_watchdog_locked(&mut self, manager: Arc<Mutex<Self>>, db_path: String) {
        if self.intentional_shutdown
            || self.runtime_handoff.is_none()
            || self
                .watchdog_handle
                .as_ref()
                .is_some_and(|handle| !handle.is_finished())
        {
            return;
        }
        self.watchdog_handle = None;
        let handle = tokio::spawn(async move {
            Self::watchdog_loop(manager, db_path).await;
        });
        self.watchdog_handle = Some(handle);
    }

    async fn ensure_watchdog(manager: Arc<Mutex<Self>>, db_path: String) {
        let mut state = manager.lock().await;
        state.arm_watchdog_locked(manager.clone(), db_path);
    }

    async fn schedule_stability_reset(
        manager: Arc<Mutex<Self>>,
        published: PublishedCronHost,
        restart_count: u32,
    ) {
        let previous = manager.lock().await.stability_reset_handle.take();
        if let Some(handle) = previous {
            handle.abort();
        }

        let manager_for_reset = manager.clone();
        let expected = published.clone();
        let handle = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let mut state = manager_for_reset.lock().await;
            if state.reset_stability_if_exact(&expected, restart_count) {
                state.stability_reset_handle = None;
                eprintln!("[cron-service] Watchdog: stable for 60s, reset restart count");
            }
        });

        let mut state = manager.lock().await;
        let still_exact = state
            .host_process
            .as_ref()
            .is_some_and(|current| Self::same_host_process(current, &published.control))
            && state
                .stdin_tx
                .as_ref()
                .is_some_and(|current| current.same_channel(&published.stdin_tx))
            && state.restart_count == restart_count;
        if still_exact {
            state.stability_reset_handle = Some(handle);
        } else {
            handle.abort();
        }
    }

    fn reset_stability_if_exact(
        &mut self,
        expected: &PublishedCronHost,
        restart_count: u32,
    ) -> bool {
        let exact_control = self
            .host_process
            .as_ref()
            .is_some_and(|current| Self::same_host_process(current, &expected.control));
        let exact_sender = self
            .stdin_tx
            .as_ref()
            .is_some_and(|current| current.same_channel(&expected.stdin_tx));
        let exact_running = matches!(
            &*expected.control.terminal_watch().borrow(),
            HostProcessStatus::Running { owner } if *owner == expected.control.owner()
        );
        if self.restart_count == restart_count && exact_control && exact_sender && exact_running {
            self.restart_count = 0;
            true
        } else {
            false
        }
    }

    /// Watchdog loop: waits for the child process to exit, then restarts if appropriate.
    ///
    /// Uses `shutdown_notify` to wake instantly when shutdown() is called,
    /// avoiding up to 30s delay during backoff sleep.
    async fn watchdog_loop(manager: Arc<Mutex<Self>>, db_path: String) {
        // Clone the notify handle once — it outlives the loop
        let (shutdown_notify, host_change_notify) = {
            let mgr = manager.lock().await;
            (mgr.shutdown_notify.clone(), mgr.host_change_notify.clone())
        };

        loop {
            let Some(current_control) = ({
                let mgr = manager.lock().await;
                mgr.runtime_handoff
                    .as_ref()
                    .map(|published| published.control.clone())
            }) else {
                if manager.lock().await.intentional_shutdown {
                    eprintln!("[cron-service] Watchdog: intentional shutdown, exiting");
                    return;
                }
                eprintln!("[cron-service] Watchdog: waiting for the next host generation");
                tokio::select! {
                    _ = host_change_notify.notified() => continue,
                    _ = shutdown_notify.notified() => {
                        if manager.lock().await.intentional_shutdown {
                            eprintln!("[cron-service] Watchdog: intentional shutdown, exiting");
                            return;
                        }
                    }
                }
                continue;
            };

            let current_owner = current_control.owner();
            let mut status_watch = current_control.terminal_watch();
            let mut status = status_watch.borrow().clone();

            if !matches!(status, HostProcessStatus::Terminal(_)) {
                tokio::select! {
                    changed = status_watch.changed() => {
                        if changed.is_err() {
                            manager.lock().await.fence_closed_watch(&current_control);
                            eprintln!("[cron-service] Watchdog: status watch closed, exiting");
                            return;
                        }
                        status = status_watch.borrow_and_update().clone();
                    }
                    _ = shutdown_notify.notified() => {
                        let mgr = manager.lock().await;
                        if mgr.intentional_shutdown {
                            eprintln!("[cron-service] Watchdog: intentional shutdown, exiting");
                            return;
                        }
                        continue;
                    }
                }
            }

            eprintln!("[cron-service] Watchdog: observed host status {:?}", status);

            let observed_terminal = matches!(&status, HostProcessStatus::Terminal(_));
            let exact_current_terminal = matches!(
                &status,
                HostProcessStatus::Terminal(receipt) if receipt.owner() == current_owner
            );

            let (initial_backoff, window_for_fail) = {
                let mut mgr = manager.lock().await;
                let exact_handoff = mgr.runtime_handoff.as_ref().is_some_and(|published| {
                    Self::same_host_process(&published.control, &current_control)
                });
                if let Err(error) =
                    mgr.observe_watchdog_status(&current_control, status, exact_handoff)
                {
                    eprintln!(
                        "[cron-service] Watchdog: status observation failed: {}",
                        error
                    );
                    return;
                }
                if mgr.intentional_shutdown {
                    eprintln!("[cron-service] Watchdog: intentional shutdown, exiting");
                    return;
                }
                if !exact_current_terminal || !exact_handoff {
                    (None, None)
                } else if let Some(backoff) = Self::restart_backoff(mgr.restart_count) {
                    eprintln!(
                        "[cron-service] Watchdog: restart attempt {}/{} in {}s",
                        mgr.restart_count, MAX_RESTARTS, backoff
                    );
                    (Some(backoff), None)
                } else {
                    eprintln!(
                        "[cron-service] Watchdog: max restarts ({}) exceeded, giving up",
                        MAX_RESTARTS
                    );
                    (None, mgr.window.clone())
                }
            }; // Lock released

            let Some(backoff_secs) = initial_backoff else {
                if !exact_current_terminal {
                    if observed_terminal {
                        eprintln!(
                            "[cron-service] Watchdog: terminal owner mismatch, exiting fenced"
                        );
                        return;
                    }
                    continue;
                }
                // Emit failure event without holding lock
                if let Some(ref win) = window_for_fail {
                    let _ = win.emit(
                        "orion://cron/update",
                        &serde_json::json!({
                            "type": "cronServiceFailed",
                            "reason": format!("Exceeded {} restart attempts", MAX_RESTARTS),
                        }),
                    );
                }
                // An uncommitted candidate or an exhausted generation does
                // not end singleton supervision. Loop into the empty-slot
                // wait so an explicit later start cannot race a finishing
                // watchdog and publish without supervision.
                continue;
            };

            let manager_for_launch = manager.clone();
            let db_path_for_launch = db_path.clone();
            let outcome = Self::run_restart_episode(
                manager.clone(),
                shutdown_notify.clone(),
                backoff_secs,
                move || {
                    let manager = manager_for_launch.clone();
                    let db_path = db_path_for_launch.clone();
                    async move { Self::restart_managed_under_watchdog(manager, db_path).await }
                },
                |seconds| tokio::time::sleep(std::time::Duration::from_secs(seconds)),
            )
            .await;
            match outcome {
                RestartEpisodeOutcome::Restarted(published) => {
                    eprintln!("[cron-service] Watchdog: restarted successfully");
                    let (window, restart_count) = {
                        let state = manager.lock().await;
                        (state.window.clone(), state.restart_count)
                    };
                    if let Some(ref win) = window {
                        let _ = win.emit(
                            "orion://cron/update",
                            &serde_json::json!({
                                "type": "cronServiceRestarted",
                                "restartCount": restart_count,
                            }),
                        );
                    }
                    Self::schedule_stability_reset(manager.clone(), published, restart_count).await;
                }
                RestartEpisodeOutcome::Occupied => {}
                RestartEpisodeOutcome::Exhausted(window_for_fail) => {
                    eprintln!(
                        "[cron-service] Watchdog: max restarts ({}) exceeded, giving up",
                        MAX_RESTARTS
                    );
                    if let Some(ref win) = window_for_fail {
                        let _ = win.emit(
                            "orion://cron/update",
                            &serde_json::json!({
                                "type": "cronServiceFailed",
                                "reason": format!(
                                    "Exceeded {} restart attempts",
                                    MAX_RESTARTS
                                ),
                            }),
                        );
                    }
                }
                RestartEpisodeOutcome::Shutdown => return,
            }
            // Loop back to watch the new child or await an explicit start
            // after the retry budget is exhausted.
        }
    }

    async fn run_restart_episode<Launch, LaunchFuture, Delay, DelayFuture>(
        manager: Arc<Mutex<Self>>,
        shutdown_notify: Arc<Notify>,
        mut backoff_secs: u64,
        mut launch: Launch,
        mut delay: Delay,
    ) -> RestartEpisodeOutcome
    where
        Launch: FnMut() -> LaunchFuture,
        LaunchFuture: std::future::Future<Output = Result<Option<PublishedCronHost>, String>>,
        Delay: FnMut(u64) -> DelayFuture,
        DelayFuture: std::future::Future<Output = ()>,
    {
        // A failed launch consumes the current attempt and immediately
        // advances through the remaining 1/5/30 budget. It must not fall
        // into the empty-host wait while retries remain.
        loop {
            tokio::select! {
                _ = delay(backoff_secs) => {}
                _ = shutdown_notify.notified() => {
                    if manager.lock().await.intentional_shutdown {
                        eprintln!("[cron-service] Watchdog: cancelled during backoff, exiting");
                        return RestartEpisodeOutcome::Shutdown;
                    }
                    continue;
                }
            }

            if manager.lock().await.intentional_shutdown {
                eprintln!("[cron-service] Watchdog: shutdown during backoff, exiting");
                return RestartEpisodeOutcome::Shutdown;
            }

            match launch().await {
                Ok(Some(published)) => return RestartEpisodeOutcome::Restarted(published),
                Ok(None) => {
                    eprintln!("[cron-service] Watchdog: restart slot is still occupied");
                    return RestartEpisodeOutcome::Occupied;
                }
                Err(error) => {
                    eprintln!("[cron-service] Watchdog: restart failed: {}", error);
                    let (next_backoff, window_for_fail, intentional_shutdown) = {
                        let mut state = manager.lock().await;
                        if state.intentional_shutdown {
                            (None, None, true)
                        } else {
                            let next = state.record_restart_launch_failure();
                            let window = next.is_none().then(|| state.window.clone()).flatten();
                            (next, window, false)
                        }
                    };
                    if intentional_shutdown {
                        eprintln!("[cron-service] Watchdog: shutdown during restart, exiting");
                        return RestartEpisodeOutcome::Shutdown;
                    }
                    let Some(next_backoff) = next_backoff else {
                        return RestartEpisodeOutcome::Exhausted(window_for_fail);
                    };
                    backoff_secs = next_backoff;
                    eprintln!(
                        "[cron-service] Watchdog: retry attempt {}/{} in {}s",
                        manager.lock().await.restart_count,
                        MAX_RESTARTS,
                        backoff_secs
                    );
                }
            }
        }
    }

    fn restart_backoff(restart_count: u32) -> Option<u64> {
        if restart_count == 0 || restart_count > MAX_RESTARTS {
            return None;
        }
        RESTART_BACKOFF_SECS
            .get(restart_count.saturating_sub(1) as usize)
            .copied()
    }

    fn record_restart_launch_failure(&mut self) -> Option<u64> {
        self.restart_count = self.restart_count.saturating_add(1);
        Self::restart_backoff(self.restart_count)
    }

    fn publish_ready_host(
        &mut self,
        owner: HostProcessOwner,
        control: HostProcessControl,
        stdin_tx: mpsc::Sender<String>,
    ) -> Result<bool, String> {
        let candidate_status = control.terminal_watch().borrow().clone();
        if !matches!(
            candidate_status,
            HostProcessStatus::Running { owner: status_owner } if status_owner == owner
        ) {
            return Ok(false);
        }

        let current = self.host_process.as_ref().cloned();
        match current {
            None => {
                self.cleanup_authority_for(&control);
                self.host_process = Some(control);
                self.stdin_tx = Some(stdin_tx);
                self.intentional_shutdown = false;
                self.runtime_handoff = None;
                self.host_change_notify.notify_one();
                Ok(true)
            }
            Some(current) if Self::same_host_process(&current, &control) => {
                if matches!(
                    &*current.terminal_watch().borrow(),
                    HostProcessStatus::Running { owner: status_owner } if *status_owner == owner
                ) {
                    self.cleanup_authority_for(&control);
                    self.host_process = Some(control);
                    self.stdin_tx = Some(stdin_tx);
                    self.intentional_shutdown = false;
                    self.runtime_handoff = None;
                    self.host_change_notify.notify_one();
                    Ok(true)
                } else {
                    Ok(false)
                }
            }
            Some(current)
                if matches!(
                    &*current.terminal_watch().borrow(),
                    HostProcessStatus::Terminal(_)
                ) =>
            {
                if self
                    .host_process
                    .as_ref()
                    .is_some_and(|installed| Self::same_host_process(installed, &current))
                {
                    self.cleanup_authority_for(&control);
                    self.host_process = Some(control);
                    self.stdin_tx = Some(stdin_tx);
                    self.intentional_shutdown = false;
                    self.runtime_handoff = None;
                    self.host_change_notify.notify_one();
                    Ok(true)
                } else {
                    Ok(false)
                }
            }
            Some(_) => Ok(false),
        }
    }

    fn observe_watchdog_status(
        &mut self,
        source: &HostProcessControl,
        status: HostProcessStatus,
        count_restart: bool,
    ) -> Result<(), String> {
        let Some(current) = self.host_process.as_ref() else {
            return Ok(());
        };
        if status.owner() != source.owner() || !Self::same_host_process(current, source) {
            return Ok(());
        }

        match status {
            HostProcessStatus::Terminal(_receipt) => {
                if self
                    .host_process
                    .as_ref()
                    .is_some_and(|current| Self::same_host_process(current, source))
                {
                    self.host_process = None;
                }
                self.stdin_tx = None;
                self.runtime_handoff = None;
                self.cleanup_authority = None;
                if count_restart && !self.intentional_shutdown {
                    self.restart_count = self.restart_count.saturating_add(1);
                }
            }
            HostProcessStatus::Running { .. }
            | HostProcessStatus::Terminating { .. }
            | HostProcessStatus::TerminationUnconfirmed(_) => {}
        }

        Ok(())
    }

    fn fence_closed_watch(&mut self, source: &HostProcessControl) -> bool {
        let exact = self
            .host_process
            .as_ref()
            .is_some_and(|current| Self::same_host_process(current, source));
        if !exact {
            return false;
        }
        self.stdin_tx = None;
        self.runtime_handoff = None;
        if let Some(handle) = self.stability_reset_handle.take() {
            handle.abort();
        }
        self.pending_requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
        true
    }

    /// Send a JSON command to the cron service via stdin
    pub async fn send_command(&self, command: serde_json::Value) -> Result<(), String> {
        let tx = self
            .stdin_tx
            .as_ref()
            .ok_or_else(|| "Cron service not running".to_string())?;

        let json = serde_json::to_string(&command)
            .map_err(|e| format!("Failed to serialize command: {}", e))?;

        // Non-awaiting enqueue: callers hold the CronServiceManager mutex, so
        // awaiting bounded capacity here would let one wedged child stdin pin
        // that mutex against supervisor restart and shutdown.
        tx.try_send(json)
            .map_err(|e| format!("Failed to send command to cron service: {}", e))?;

        Ok(())
    }

    /// Send a JSON command to the cron service and wait for a correlated response.
    ///
    /// Injects a `requestId` into the command JSON, sends it via stdin, and waits
    /// for the cron-service to echo that `requestId` back in its stdout response.
    /// The stdout reader intercepts matching responses and routes them here via
    /// a oneshot channel, preventing them from being forwarded to the frontend.
    pub async fn send_command_and_wait(
        &self,
        mut command: serde_json::Value,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, String> {
        let request_id = uuid::Uuid::new_v4().to_string();

        // Inject requestId into the command
        command
            .as_object_mut()
            .ok_or_else(|| "Command must be a JSON object".to_string())?
            .insert(
                "requestId".into(),
                serde_json::Value::String(request_id.clone()),
            );

        // Create oneshot channel for the response
        let (tx, rx) = tokio::sync::oneshot::channel();

        // Register the pending request
        {
            let mut pending = self
                .pending_requests
                .lock()
                .map_err(|_| "Failed to lock pending_requests".to_string())?;
            pending.insert(request_id.clone(), tx);
        }

        // Send the command
        if let Err(e) = self.send_command(command).await {
            // Clean up the pending request on send failure
            let mut pending = self
                .pending_requests
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            pending.remove(&request_id);
            return Err(e);
        }

        // Wait for the response with timeout
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(_)) => {
                // Channel closed (sender dropped) — cron service likely crashed
                Err("Response channel closed unexpectedly".to_string())
            }
            Err(_) => {
                // Timeout — clean up the pending request
                let mut pending = self
                    .pending_requests
                    .lock()
                    .unwrap_or_else(|p| p.into_inner());
                pending.remove(&request_id);
                Err(format!("Request timed out after {}ms", timeout.as_millis()))
            }
        }
    }

    /// Shutdown the cron service process
    pub async fn shutdown(&mut self) -> Result<(), String> {
        let cleanup = self.begin_shutdown();
        let Some(cleanup) = cleanup else {
            eprintln!("[cron-service] Shutdown complete");
            return Ok(());
        };
        let control = cleanup.control().clone();
        let termination = cleanup.wait().await;
        self.finish_shutdown(&control, termination)?;
        eprintln!("[cron-service] Shutdown complete");
        Ok(())
    }

    pub async fn shutdown_managed(manager: Arc<Mutex<Self>>) -> Result<(), String> {
        let cleanup = manager.lock().await.begin_shutdown();
        let Some(cleanup) = cleanup else {
            eprintln!("[cron-service] Shutdown complete");
            return Ok(());
        };
        let control = cleanup.control().clone();
        let termination = cleanup.wait().await;
        let result = manager.lock().await.finish_shutdown(&control, termination);
        if result.is_ok() {
            eprintln!("[cron-service] Shutdown complete");
        }
        result
    }

    fn begin_shutdown(&mut self) -> Option<CronCleanupAttempt> {
        self.intentional_shutdown = true;
        self.advance_lifecycle_epoch();
        self.runtime_handoff = None;
        self.shutdown_notify.notify_waiters();
        self.host_change_notify.notify_waiters();
        if let Some(handle) = self.stability_reset_handle.take() {
            handle.abort();
        }
        if let Some(handle) = self.watchdog_handle.take() {
            handle.abort();
        }
        let graceful_tx = self.stdin_tx.take();
        Self::try_send_graceful_shutdown(graceful_tx);
        self.db_path = None;
        let control = self.host_process.clone()?;
        Some(self.cleanup_authority_for(&control).request_cleanup())
    }

    fn try_send_graceful_shutdown(graceful_tx: Option<mpsc::Sender<String>>) {
        if let Some(tx) = graceful_tx {
            let shutdown_cmd =
                serde_json::to_string(&serde_json::json!({"type": "shutdown"})).unwrap_or_default();
            let _ = tx.try_send(shutdown_cmd);
        }
    }

    fn finish_shutdown(
        &mut self,
        control: &HostProcessControl,
        termination: Result<HostProcessTerminalReceipt, String>,
    ) -> Result<(), String> {
        let owner = control.owner();
        match termination {
            Ok(receipt) if receipt.owner() == owner => {
                if self
                    .host_process
                    .as_ref()
                    .is_some_and(|current| Self::same_host_process(current, &control))
                {
                    self.host_process = None;
                    self.cleanup_authority = None;
                }
                eprintln!("[cron-service] Process terminated");
            }
            Ok(receipt) => {
                return Err(format!(
                    "cron cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                ));
            }
            Err(error) => return Err(error),
        }
        Ok(())
    }

    /// Task that writes commands to the cron service stdin
    async fn stdin_writer(mut stdin: tokio::process::ChildStdin, mut rx: mpsc::Receiver<String>) {
        while let Some(command) = rx.recv().await {
            let line = format!("{}\n", command);
            if let Err(e) = stdin.write_all(line.as_bytes()).await {
                eprintln!("[cron-service] Failed to write to stdin: {}", e);
                break;
            }
            if let Err(e) = stdin.flush().await {
                eprintln!("[cron-service] Failed to flush stdin: {}", e);
                break;
            }
        }
        eprintln!("[cron-service] stdin writer shutting down");
    }

    /// Resolve the DB path cron may launch with right now.
    ///
    /// Cron hosts are refused by `configure_sidecar_env` when their path
    /// differs from the active database publication (Spec 9 Ticket 3B), so
    /// this returns the UID-derived profile DB path ONLY while that path IS
    /// the publication. Until vault activation republishes (first sign-in on
    /// a machine still booted on the legacy root DB, or an account switch),
    /// it returns None and cron activation is deferred to `set_active_vault`,
    /// which (re)starts cron after its reconnect. Returns None when signed
    /// out — cron must never reuse a stale profile DB across sign-out or
    /// account switches.
    /// Does NOT start or stop the service — just resolves the path.
    pub fn resolve_vault_db_path(&mut self) -> Option<String> {
        let Some(uid) = crate::commands::auth::get_firebase_uid() else {
            self.db_path = None;
            return None;
        };
        let app_data = crate::vault::paths::app_data_dir().unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_default()
                .join("com.orionagent.app")
        });
        let derived = crate::sidecar::config::derived_profile_db_path(&app_data, &uid);
        let resolved = crate::sidecar::config::publication_gated_profile_db_path(derived);
        match &resolved {
            Some(_) => {}
            None => eprintln!(
                "[cron-service] Profile DB for uid={}... is not the active publication yet; deferring cron start to vault activation",
                &uid[..8.min(uid.len())]
            ),
        }
        self.db_path = resolved.clone();
        resolved
    }

    /// The DB path this manager last started (or resolved) against.
    pub fn active_db_path(&self) -> Option<&str> {
        self.db_path.as_deref()
    }

    /// Reset the restart count. Called before intentional restarts (auth change)
    /// to distinguish from crash-recovery restarts.
    pub fn reset_restart_count(&mut self) {
        self.restart_count = 0;
    }

    /// Send a memoryReindex command to the cron service
    pub async fn send_memory_reindex(&self) -> Result<(), String> {
        self.send_command(serde_json::json!({"type": "memoryReindex"}))
            .await
    }

    /// A2.2: a post-handoff lifecycle violation ends this generation's read
    /// authority. For the exact current published generation the shared EOF
    /// machinery revokes write authority and terminates it through the
    /// cleanup authority; a stale source keeps main's hands-off contract
    /// (its replacement teardown already owns its cleanup).
    async fn handle_runtime_lifetime_violation(
        lifetime: CronRuntimeLifetime,
        line_len: usize,
        error: HostRuntimeLifetimeError,
    ) {
        eprintln!(
            "[cron-service] child diagnostic: role=cron generation={} event=runtime_lifetime_violation kind={} bytes={}",
            lifetime.control.owner().get(),
            error.as_str(),
            line_len
        );
        Self::handle_runtime_eof(lifetime).await;
    }

    async fn handle_runtime_eof(lifetime: CronRuntimeLifetime) {
        let source = lifetime.control;
        let source_identity = PublishedCronHost {
            control: source.clone(),
            stdin_tx: lifetime.stdin_tx,
        };
        let cleanup = {
            let mut manager = lifetime.manager.lock().await;
            let exact_control = manager
                .host_process
                .as_ref()
                .is_some_and(|current| Self::same_host_process(current, &source));
            let exact_sender = manager
                .stdin_tx
                .as_ref()
                .is_some_and(|current| current.same_channel(&source_identity.stdin_tx));
            let exact_handoff = manager
                .runtime_handoff
                .as_ref()
                .is_some_and(|current| Self::same_published_host(current, &source_identity));
            if !exact_control || !exact_sender || !exact_handoff || manager.intentional_shutdown {
                None
            } else {
                manager.stdin_tx = None;
                // Keep the immutable handoff identity as a restart receipt.
                // The live command channel is fenced immediately, while the
                // watchdog may restart only after this exact control reaches
                // Terminal. Shutdown and closed-watch fencing clear it.
                if let Some(handle) = manager.stability_reset_handle.take() {
                    handle.abort();
                }
                manager
                    .pending_requests
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clear();
                // Claim and enqueue cleanup before releasing the manager
                // mutex. Shutdown, ready-lease Drop, and EOF share this exact
                // generation token, so no caller can sample authority and
                // race a second actor request into the gap.
                Some(manager.cleanup_authority_for(&source).request_cleanup())
            }
        };

        let Some(cleanup) = cleanup else {
            return;
        };

        let owner = source.owner();
        match cleanup.wait().await {
            Ok(receipt) if receipt.owner() == owner => {
                // The watchdog is the sole Terminal observer that may clear
                // the committed handoff and decide to restart. Mutating here
                // can win the lock first and suppress that exact restart.
                eprintln!(
                    "[cron-service] EOF cleanup reached Terminal for owner {}",
                    receipt.owner().get()
                );
            }
            Ok(receipt) => eprintln!(
                "[cron-service] EOF cleanup returned owner {} instead of {}",
                receipt.owner().get(),
                owner.get()
            ),
            Err(error) => eprintln!(
                "[cron-service] EOF cleanup for owner {} was not confirmed: {}",
                owner.get(),
                error
            ),
        }
    }

    /// Task that reads events from the cron service stdout
    /// Each line is parsed as JSON and emitted to the frontend via "orion://cron/update"
    ///
    /// Request-response events (those with a `requestId`) are intercepted and routed
    /// to the corresponding `send_command_and_wait()` caller via a oneshot channel.
    async fn stdout_reader<R>(
        stdout: R,
        window: Option<tauri::WebviewWindow>,
        app_handle: Option<tauri::AppHandle>,
        stdin_tx: mpsc::Sender<String>,
        pending_requests: Arc<
            std::sync::Mutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>,
        >,
        birth: super::config::HostBirthSnapshotV1,
        startup_tx: tokio::sync::oneshot::Sender<Result<(), HostProtocolError>>,
        activation_request_rx: tokio::sync::oneshot::Receiver<HostActivationRequest>,
        activation_result_tx: tokio::sync::oneshot::Sender<Result<(), HostProtocolError>>,
        handoff_rx: tokio::sync::oneshot::Receiver<()>,
        runtime_lifetime: Option<CronRuntimeLifetime>,
    ) where
        R: AsyncRead + Unpin,
    {
        use crate::db::DbState;
        use crate::state::AppState;
        use tauri::Manager;

        let process_generation = birth.generation;
        let reader = BufReader::new(stdout);
        let mut lines = reader.lines();
        let mut validator = HostProtocolValidator::new(&birth);
        if !await_validated_host_activation(
            &mut lines,
            &mut validator,
            startup_tx,
            activation_request_rx,
            activation_result_tx,
            handoff_rx,
        )
        .await
        {
            eprintln!(
                "[cron-service] child diagnostic: role=cron generation={} event=startup_rejected",
                process_generation
            );
            return;
        }

        // A2.2 lifecycle policy: post-handoff traffic must be well-formed
        // typed protocol. The validator is sticky fail-closed; the first
        // violation fences and terminates the exact current generation.
        let mut runtime_lifetime = runtime_lifetime;
        let mut runtime_validator = HostRuntimeLifetimeValidator::new();
        let mut runtime_cleanup_started = false;
        while let Ok(Some(line)) = lines.next_line().await {
            let runtime_event = match runtime_validator.accept_json::<CronRuntimeEvent>(&line) {
                Ok(event) => event,
                Err(error) => {
                    if let Some(lifetime) = runtime_lifetime.take() {
                        runtime_cleanup_started = true;
                        Self::handle_runtime_lifetime_violation(lifetime, line.len(), error).await;
                    } else {
                        eprintln!(
                            "[cron-service] child diagnostic: role=cron generation={} event=runtime_lifetime_violation kind={} bytes={}",
                            process_generation,
                            error.as_str(),
                            line.len()
                        );
                    }
                    break;
                }
            };
            if matches!(runtime_event, CronRuntimeEvent::Unknown) {
                eprintln!(
                    "[cron-service] child diagnostic: role=cron generation={} event=unknown_event_ignored bytes={}",
                    process_generation,
                    line.len()
                );
                continue;
            }
            // The typed validator already parsed this exact JSON line. Parse it
            // a second time only to preserve the unchanged raw payload exposed
            // by existing response and frontend routes.
            let event: serde_json::Value = serde_json::from_str(&line)
                .expect("typed cron runtime validation parsed the same JSON line");
            eprintln!(
                "[cron-service] child diagnostic: role=cron generation={} event=runtime bytes={}",
                process_generation,
                line.len()
            );

            // Intercept request-response events: route to pending oneshot channels
            if let Some(request_id) = runtime_event.correlation_request_id() {
                let maybe_tx = {
                    let mut pending = pending_requests.lock().unwrap_or_else(|p| p.into_inner());
                    pending.remove(request_id)
                };
                if let Some(tx) = maybe_tx {
                    let _ = tx.send(event.clone());
                    continue; // Don't forward request-response events to frontend
                }
                // If no pending request found, fall through to normal routing
            }

            // Route events by their validated type and required fields.
            match runtime_event {
                CronRuntimeEvent::InvokeMemoryRequest { id, command, args } => {
                    // Handle memory invocations from the cron JS sidecar (heartbeat H4)
                    let args = serde_json::Value::Object(args);

                    let stdin_tx = stdin_tx.clone();
                    tokio::spawn(async move {
                        let result = tokio::task::spawn_blocking(move || {
                            crate::sidecar::registry::SidecarRegistry::handle_memory_invoke(
                                &command, &args,
                            )
                        })
                        .await
                        .unwrap_or_else(|e| Err(format!("spawn_blocking: {}", e)));

                        let (result_val, error_val) = match result {
                            Ok(value) => (Some(value), None::<String>),
                            Err(e) => (None, Some(e)),
                        };
                        let response = serde_json::json!({
                            "type": "invokeMemoryResult",
                            "id": id,
                            "result": result_val,
                            "error": error_val,
                        });
                        if let Ok(json) = serde_json::to_string(&response) {
                            if stdin_tx.send(json).await.is_err() {
                                eprintln!("[cron-service] event=invoke_result_send_error");
                            }
                        }
                    });
                    // Do not emit to frontend
                }
                CronRuntimeEvent::EmbeddingBackfillNeeded { pending_count, .. } => {
                    if pending_count > 0 {
                        eprintln!("[cron-service] event=embedding_backfill_requested");

                        if let Some(ref handle) = app_handle {
                            if let (Some(app_state), Some(db_state)) = (
                                handle.try_state::<AppState>(),
                                handle.try_state::<DbState>(),
                            ) {
                                let db_path = db_state
                                    .conn
                                    .lock()
                                    .ok()
                                    .and_then(|g| g.path().map(|p| p.to_string()));

                                if let Some(service) = app_state.embedding_service.get() {
                                    if let Some(db_path) = db_path {
                                        let service = service.clone();
                                        let batch_size = std::cmp::min(pending_count as usize, 50);
                                        tokio::task::spawn_blocking(move || {
                                            match crate::db::open_with_pragmas(&db_path) {
                                                Ok(conn) => {
                                                    let conn = std::sync::Arc::new(
                                                        std::sync::Mutex::new(conn),
                                                    );
                                                    match crate::memory::store::embed_pending_impl(
                                                        &conn, &service, batch_size,
                                                    ) {
                                                        Ok(_result) => {
                                                            eprintln!("[cron-service] event=embedding_backfill_complete");
                                                        }
                                                        Err(_) => {
                                                            eprintln!("[cron-service] event=embedding_backfill_error");
                                                        }
                                                    }
                                                }
                                                Err(_) => {
                                                    eprintln!("[cron-service] event=embedding_database_error");
                                                }
                                            }
                                        });
                                    }
                                }
                            }
                        }
                    }
                    // Do not emit to frontend
                }
                _ => {
                    // Forward all other events to frontend as before
                    if let Some(ref win) = window {
                        if win.emit("orion://cron/update", &event).is_err() {
                            eprintln!("[cron-service] event=runtime_emit_error");
                        }
                    }
                }
            }
        }

        eprintln!("[cron-service] stdout reader shutting down");
        if !runtime_cleanup_started {
            if let Some(lifetime) = runtime_lifetime {
                Self::handle_runtime_eof(lifetime).await;
            }
        }
    }

    /// Task that reads stderr from the cron service (for logging)
    async fn stderr_reader<R>(stderr: R, process_generation: u64)
    where
        R: AsyncRead + Unpin,
    {
        let reader = BufReader::new(stderr);
        let mut lines = reader.lines();

        while let Ok(Some(line)) = lines.next_line().await {
            eprintln!(
                "[cron-service] child diagnostic: {}",
                sanitized_host_stderr_metadata(
                    super::config::HostProtocolRole::Cron,
                    process_generation,
                    line.len(),
                )
            );
        }
    }
}

// =============================================================================
// Tauri Commands
// =============================================================================

/// Trigger an on-demand memory reindex via the cron service.
/// Sends a `memoryReindex` command to the Node.js cron service process,
/// which runs a full PARA + Resources file scan and emits changed files
/// for Rust-side indexing.
#[tauri::command]
pub async fn memory_trigger_reindex(
    cron: tauri::State<'_, Arc<Mutex<CronServiceManager>>>,
) -> Result<(), String> {
    let mgr = cron.lock().await;
    mgr.send_memory_reindex().await
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cron_reader_rejects_loose_ready_then_accepts_exact_birth_at_handoff() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let birth = test_host_birth(HostProtocolRole::Cron, 51);
        let (mut loose_input, loose_output) = tokio::io::duplex(1024);
        loose_input
            .write_all(b"{\"type\":\"cronServiceReady\"}\n")
            .await
            .unwrap();
        drop(loose_input);
        let (stdin_tx, _stdin_rx) = mpsc::channel(1);
        let (loose_startup_tx, loose_startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (_loose_activation_tx, loose_activation_rx) = tokio::sync::oneshot::channel();
        let (loose_activation_result_tx, _loose_activation_result_rx) =
            tokio::sync::oneshot::channel();
        let (loose_handoff_tx, loose_handoff_rx) = tokio::sync::oneshot::channel();
        let loose_reader = tokio::spawn(CronServiceManager::stdout_reader(
            loose_output,
            None,
            None,
            stdin_tx,
            Arc::new(std::sync::Mutex::new(HashMap::new())),
            birth,
            loose_startup_tx,
            loose_activation_rx,
            loose_activation_result_tx,
            loose_handoff_rx,
            None,
        ));
        assert_eq!(
            tokio::time::timeout(std::time::Duration::from_secs(1), loose_startup_rx)
                .await
                .expect("loose cron startup deadlock guard")
                .expect("loose cron startup rendezvous"),
            Err(HostProtocolError::MalformedEvent)
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), loose_reader)
            .await
            .expect("cron rejected reader shutdown deadlock guard")
            .unwrap();
        assert!(loose_handoff_tx.send(()).is_err());

        let birth = test_host_birth(HostProtocolRole::Cron, 52);
        let hello = test_host_hello_json(&birth);
        let ready = test_host_ready_json(&birth);
        let activation =
            crate::sidecar::host_protocol::HostActivationRequest::new(birth.generation);
        let activation_command: serde_json::Value =
            serde_json::from_str(&activation.command_json()).unwrap();
        let activation_ack = serde_json::json!({
            "type": "ack",
            "command": "activate",
            "requestId": activation_command["requestId"],
            "ok": true,
            "processGeneration": birth.generation,
        });
        let (mut exact_input, exact_output) = tokio::io::duplex(4096);
        exact_input
            .write_all(
                format!("{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"cronServiceReady\"}}\n")
                    .as_bytes(),
            )
            .await
            .unwrap();
        drop(exact_input);
        let (stdin_tx, _stdin_rx) = mpsc::channel(1);
        let (exact_startup_tx, exact_startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (exact_activation_tx, exact_activation_rx) = tokio::sync::oneshot::channel();
        let (exact_activation_result_tx, exact_activation_result_rx) =
            tokio::sync::oneshot::channel();
        let (exact_handoff_tx, exact_handoff_rx) = tokio::sync::oneshot::channel();
        let exact_reader = tokio::spawn(CronServiceManager::stdout_reader(
            exact_output,
            None,
            None,
            stdin_tx,
            Arc::new(std::sync::Mutex::new(HashMap::new())),
            birth,
            exact_startup_tx,
            exact_activation_rx,
            exact_activation_result_tx,
            exact_handoff_rx,
            None,
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), exact_startup_rx)
            .await
            .expect("exact cron startup deadlock guard")
            .expect("exact cron startup rendezvous")
            .expect("exact cron birth accepted");
        assert!(!exact_reader.is_finished());

        exact_activation_tx
            .send(activation)
            .expect("register cron activation expectation");
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            exact_activation_result_rx,
        )
        .await
        .expect("exact cron activation deadlock guard")
        .expect("exact cron activation rendezvous")
        .expect("exact cron activation accepted");
        assert!(!exact_reader.is_finished());

        exact_handoff_tx.send(()).expect("cron publication ack");
        tokio::time::timeout(std::time::Duration::from_secs(1), exact_reader)
            .await
            .expect("cron post-handoff reader deadlock guard")
            .unwrap();
    }

    // =========================================================================
    // Construction and Initial State
    // =========================================================================

    #[test]
    fn test_new_creates_with_no_host_process() {
        let manager = CronServiceManager::new();
        assert!(manager.host_process.is_none());
    }

    #[test]
    fn test_new_creates_with_no_stdin_tx() {
        let manager = CronServiceManager::new();
        assert!(manager.stdin_tx.is_none());
    }

    #[test]
    fn test_new_creates_with_no_window() {
        let manager = CronServiceManager::new();
        assert!(manager.window.is_none());
    }

    #[test]
    fn test_new_creates_with_zero_restart_count() {
        let manager = CronServiceManager::new();
        assert_eq!(manager.restart_count, 0);
    }

    #[test]
    fn test_is_running_false_when_no_child() {
        let manager = CronServiceManager::new();
        assert!(!manager.is_running());
    }

    // =========================================================================
    // Constants
    // =========================================================================

    #[test]
    fn test_restart_backoff_has_three_entries() {
        assert_eq!(RESTART_BACKOFF_SECS.len(), 3);
    }

    #[test]
    fn test_restart_backoff_is_1_5_30() {
        assert_eq!(RESTART_BACKOFF_SECS, [1, 5, 30]);
    }

    #[test]
    fn test_max_restarts_is_3() {
        assert_eq!(MAX_RESTARTS, 3);
    }

    #[test]
    fn test_resolve_vault_db_path_clears_cached_path_when_signed_out() {
        crate::commands::auth::set_firebase_uid_for_test(None);

        let mut manager = CronServiceManager::new();
        manager.db_path = Some("/tmp/orion-test/profiles/test-uid/orion.db".to_string());

        assert_eq!(manager.resolve_vault_db_path(), None);
        assert_eq!(manager.db_path, None);
    }

    // =========================================================================
    // send_command (without running process)
    // =========================================================================

    #[tokio::test]
    async fn test_send_command_fails_when_not_running() {
        let manager = CronServiceManager::new();
        let cmd = serde_json::json!({"type": "sync"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not running"));
    }

    // =========================================================================
    // send_command (with mpsc channel, no real process)
    // =========================================================================

    #[tokio::test]
    async fn test_send_command_serializes_json_to_channel() {
        let (tx, mut rx) = mpsc::channel::<String>(10);
        let manager = CronServiceManager {
            host_process: None,
            stdin_tx: Some(tx),
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        let cmd = serde_json::json!({"type": "sync"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_ok());

        // Verify the serialized JSON was sent to the channel
        let received = rx.recv().await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&received).unwrap();
        assert_eq!(parsed["type"], "sync");
    }

    #[tokio::test]
    async fn test_send_command_shutdown_serializes_correctly() {
        let (tx, mut rx) = mpsc::channel::<String>(10);
        let manager = CronServiceManager {
            host_process: None,
            stdin_tx: Some(tx),
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        let cmd = serde_json::json!({"type": "shutdown"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_ok());

        let received = rx.recv().await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&received).unwrap();
        assert_eq!(parsed["type"], "shutdown");
    }

    #[tokio::test]
    async fn test_send_command_run_now_includes_job_id() {
        let (tx, mut rx) = mpsc::channel::<String>(10);
        let manager = CronServiceManager {
            host_process: None,
            stdin_tx: Some(tx),
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        let cmd = serde_json::json!({"type": "runNow", "jobId": "job_123"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_ok());

        let received = rx.recv().await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&received).unwrap();
        assert_eq!(parsed["type"], "runNow");
        assert_eq!(parsed["jobId"], "job_123");
    }

    #[tokio::test]
    async fn test_send_command_fails_when_channel_closed() {
        let (tx, rx) = mpsc::channel::<String>(10);
        let manager = CronServiceManager {
            host_process: None,
            stdin_tx: Some(tx),
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        // Drop receiver to close the channel
        drop(rx);

        let cmd = serde_json::json!({"type": "sync"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Failed to send"));
    }

    // =========================================================================
    // shutdown (without real process)
    // =========================================================================

    #[tokio::test]
    async fn test_shutdown_clears_stdin_tx() {
        let (tx, _rx) = mpsc::channel::<String>(10);
        let mut manager = CronServiceManager {
            host_process: None,
            stdin_tx: Some(tx),
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        manager.shutdown().await.unwrap();
        assert!(manager.stdin_tx.is_none());
    }

    #[tokio::test]
    async fn test_shutdown_clears_host_process() {
        let mut manager = CronServiceManager {
            host_process: None,
            stdin_tx: None,
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        // Shutdown with no host process should not panic
        manager.shutdown().await.unwrap();
        assert!(manager.host_process.is_none());
    }

    #[tokio::test]
    async fn test_shutdown_sends_shutdown_command_before_kill() {
        let (tx, mut rx) = mpsc::channel::<String>(10);
        let mut manager = CronServiceManager {
            host_process: None,
            stdin_tx: Some(tx),
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        manager.shutdown().await.unwrap();

        // The shutdown command should have been sent before dropping the channel
        let received = rx.recv().await;
        assert!(received.is_some());
        let parsed: serde_json::Value = serde_json::from_str(&received.unwrap()).unwrap();
        assert_eq!(parsed["type"], "shutdown");
    }

    #[tokio::test]
    async fn test_is_not_running_after_shutdown() {
        let mut manager = CronServiceManager::new();
        manager.shutdown().await.unwrap();
        assert!(!manager.is_running());
    }

    // =========================================================================
    // find_cron_service_path (structural test)
    // =========================================================================

    #[test]
    fn test_find_cron_service_path_returns_result() {
        // We can't guarantee the path exists in CI, but we can verify
        // it returns a Result (either Ok or Err)
        let result = CronServiceManager::find_cron_service_path();
        // In dev environment it should find the file; in CI it might not
        // Either way it should not panic
        match result {
            Ok(path) => {
                assert!(path.contains("cron-service.mjs"));
            }
            Err(msg) => {
                assert!(msg.contains("not found"));
            }
        }
    }

    // =========================================================================
    // start (idempotency without real Node.js)
    // =========================================================================

    #[tokio::test]
    async fn test_start_returns_ok_when_already_running() {
        let owner = crate::sidecar::host_process::HostProcessOwner::new(8_001).unwrap();
        let (unpublished, mut os_driver) =
            crate::sidecar::host_process::test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();

        let mut manager = CronServiceManager {
            host_process: Some(control),
            stdin_tx: None,
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        // Calling start when already running should return Ok immediately
        let result = manager.start("/tmp/test.db".to_string()).await;
        assert!(result.is_ok());

        let (shutdown, receipt) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(manager.shutdown(), os_driver.answer_terminal())
        })
        .await
        .expect("cron shutdown rendezvous exceeded two seconds");
        shutdown.expect("cron shutdown should terminate test control");
        assert_eq!(receipt.owner(), owner);
    }

    // =========================================================================
    // Multiple send_commands in sequence
    // =========================================================================

    #[tokio::test]
    async fn test_multiple_commands_arrive_in_order() {
        let (tx, mut rx) = mpsc::channel::<String>(10);
        let manager = CronServiceManager {
            host_process: None,
            stdin_tx: Some(tx),
            window: None,
            restart_count: 0,
            db_path: None,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            pending_requests: Arc::new(std::sync::Mutex::new(HashMap::new())),
        };

        manager
            .send_command(serde_json::json!({"type": "sync", "seq": 1}))
            .await
            .unwrap();
        manager
            .send_command(serde_json::json!({"type": "sync", "seq": 2}))
            .await
            .unwrap();
        manager
            .send_command(serde_json::json!({"type": "sync", "seq": 3}))
            .await
            .unwrap();

        let msg1: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
        let msg2: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
        let msg3: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();

        assert_eq!(msg1["seq"], 1);
        assert_eq!(msg2["seq"], 2);
        assert_eq!(msg3["seq"], 3);
    }
}

#[cfg(test)]
mod host_process_migration_contract {
    use super::*;
    use crate::sidecar::host_process::{
        test_support, HostProcessControl, HostProcessOwner, HostProcessStatus,
    };

    fn assert_control_slot(_: &Option<HostProcessControl>) {}

    async fn wait_for_status_change(
        status: &mut tokio::sync::watch::Receiver<HostProcessStatus>,
        label: &str,
    ) {
        tokio::time::timeout(std::time::Duration::from_secs(1), status.changed())
            .await
            .unwrap_or_else(|_| panic!("{label} status change exceeded one second"))
            .unwrap_or_else(|_| panic!("{label} status watch closed unexpectedly"));
    }

    fn assert_current_generation_state(
        manager: &CronServiceManager,
        owner: HostProcessOwner,
        sender: &mpsc::Sender<String>,
        restart_count: u32,
        db_path: Option<&str>,
        intentional_shutdown: bool,
    ) {
        assert_eq!(
            manager.host_process.as_ref().map(HostProcessControl::owner),
            Some(owner)
        );
        assert!(manager
            .stdin_tx
            .as_ref()
            .is_some_and(|current| current.same_channel(sender)));
        assert_eq!(manager.restart_count, restart_count);
        assert_eq!(manager.db_path.as_deref(), db_path);
        assert_eq!(manager.intentional_shutdown, intentional_shutdown);
    }

    #[test]
    fn cron_stores_cloneable_control_instead_of_raw_child() {
        let CronServiceManager {
            host_process,
            stdin_tx,
            window,
            restart_count,
            db_path,
            intentional_shutdown,
            lifecycle_epoch,
            runtime_handoff,
            cleanup_authority,
            shutdown_notify,
            host_change_notify,
            stability_reset_handle,
            watchdog_handle,
            app_handle,
            pending_requests,
        } = CronServiceManager::new();
        assert_control_slot(&host_process);
        drop((
            stdin_tx,
            window,
            restart_count,
            db_path,
            intentional_shutdown,
            lifecycle_epoch,
            runtime_handoff,
            cleanup_authority,
            shutdown_notify,
            host_change_notify,
            stability_reset_handle,
            watchdog_handle,
            app_handle,
            pending_requests,
        ));
    }

    #[test]
    fn shutdown_epoch_invalidates_stale_start_before_new_reservation() {
        let mut manager = CronServiceManager::new();
        let stale = manager
            .reserve_start()
            .expect("empty cron slot must issue a start reservation");
        assert!(manager.start_reservation_is_current(stale));

        let control = manager.begin_shutdown();
        assert!(control.is_none());
        assert!(!manager.start_reservation_is_current(stale));

        let current = manager
            .reserve_start()
            .expect("a later start may reserve the empty post-shutdown slot");
        assert_ne!(current, stale);
        assert!(manager.start_reservation_is_current(current));
        assert!(!manager.start_reservation_is_current(stale));
    }

    #[test]
    fn failed_restart_launches_advance_through_the_remaining_backoff_budget() {
        let mut manager = CronServiceManager::new();
        manager.restart_count = 1;

        assert_eq!(CronServiceManager::restart_backoff(1), Some(1));
        assert_eq!(manager.record_restart_launch_failure(), Some(5));
        assert_eq!(manager.restart_count, 2);
        assert_eq!(manager.record_restart_launch_failure(), Some(30));
        assert_eq!(manager.restart_count, 3);
        assert_eq!(manager.record_restart_launch_failure(), None);
        assert_eq!(manager.restart_count, 4);
        assert_eq!(CronServiceManager::restart_backoff(0), None);
    }

    #[tokio::test]
    async fn restart_episode_attempts_exactly_one_five_thirty_then_exhausts() {
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        manager.lock().await.restart_count = 1;
        let delays = Arc::new(StdMutex::new(Vec::new()));
        let launch_calls = Arc::new(StdMutex::new(0_u32));
        let delays_for_test = delays.clone();
        let launch_calls_for_test = launch_calls.clone();

        let outcome = CronServiceManager::run_restart_episode(
            manager.clone(),
            Arc::new(Notify::new()),
            1,
            move || {
                *launch_calls_for_test
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) += 1;
                std::future::ready(Err::<Option<PublishedCronHost>, String>(
                    "injected restart launch failure".to_string(),
                ))
            },
            move |seconds| {
                delays_for_test
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .push(seconds);
                std::future::ready(())
            },
        )
        .await;

        assert!(matches!(outcome, RestartEpisodeOutcome::Exhausted(None)));
        assert_eq!(
            *launch_calls
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
            3
        );
        assert_eq!(
            *delays
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
            vec![1, 5, 30]
        );
        assert_eq!(manager.lock().await.restart_count, 4);
    }

    #[tokio::test]
    async fn uncommitted_candidate_terminal_does_not_consume_restart_budget() {
        let owner = HostProcessOwner::new(8_102).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let mut manager = CronServiceManager::new();
        manager.host_process = Some(control.clone());
        manager.restart_count = 2;

        let receipt = os_driver.emit_exact_terminal().await;
        manager
            .observe_watchdog_status(&control, HostProcessStatus::Terminal(receipt), false)
            .expect("uncommitted candidate terminal observation failed");

        assert!(manager.host_process.is_none());
        assert_eq!(manager.restart_count, 2);
    }

    #[tokio::test]
    async fn same_owner_different_control_cannot_replace_or_clear_current_cron() {
        let owner = HostProcessOwner::new(8_100).unwrap();
        let (current_lease, mut current_driver) = test_support::controlled(owner).unwrap();
        let (_current_stdio, current_control) = current_lease.publish().into_parts();
        let (candidate_lease, mut candidate_driver) = test_support::controlled(owner).unwrap();
        let candidate_control = candidate_lease.control();
        let (current_sender, _current_commands) = mpsc::channel(1);
        let current_sender_probe = current_sender.clone();
        let (candidate_sender, _candidate_commands) = mpsc::channel(1);
        let mut manager = CronServiceManager::new();
        manager.host_process = Some(current_control.clone());
        manager.stdin_tx = Some(current_sender);

        assert!(!manager
            .publish_ready_host(owner, candidate_control.clone(), candidate_sender)
            .expect("same-owner/different-control publication must return cleanly"));
        assert_current_generation_state(&manager, owner, &current_sender_probe, 0, None, false);

        drop(candidate_lease);
        let candidate_receipt = candidate_driver.answer_terminal().await;
        let candidate_terminal = candidate_control.terminal_watch().borrow().clone();
        assert_eq!(candidate_receipt.owner(), owner);
        manager
            .observe_watchdog_status(&candidate_control, candidate_terminal, false)
            .expect("stale same-owner terminal observation must return cleanly");
        assert_current_generation_state(&manager, owner, &current_sender_probe, 0, None, false);
        current_driver.assert_no_termination_request();

        let (termination, current_receipt) = tokio::join!(
            current_control.terminate(owner),
            current_driver.answer_terminal()
        );
        assert_eq!(
            termination.expect("current cron cleanup must terminate exact control"),
            current_receipt
        );
    }

    #[tokio::test]
    async fn cron_is_running_requires_published_sender_and_exact_running_status() {
        let owner = HostProcessOwner::new(8_099).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let mut manager = CronServiceManager::new();
        manager.host_process = Some(control.clone());

        assert!(!manager.is_running(), "candidate without sender is fenced");
        manager.stdin_tx = Some(sender);
        assert!(manager.is_running(), "published Running host is healthy");

        os_driver.emit_unconfirmed("cron health probe");
        assert!(matches!(
            &*control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(!manager.is_running(), "Unconfirmed is fenced, not healthy");

        let (termination, receipt) =
            tokio::join!(control.terminate(owner), os_driver.answer_terminal());
        assert_eq!(
            termination.expect("health-test cron cleanup must terminate"),
            receipt
        );
    }

    #[tokio::test]
    async fn cancelled_pre_ready_lease_keeps_exact_control_fenced_until_terminal() {
        let owner = HostProcessOwner::new(8_098).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        manager.lock().await.host_process = Some(control.clone());

        let pending_start = tokio::spawn(async move {
            let _armed_lease = lease;
            std::future::pending::<()>().await;
        });
        pending_start.abort();
        assert!(pending_start.await.unwrap_err().is_cancelled());

        let receipt = os_driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        let mut state = manager.lock().await;
        assert!(state
            .host_process
            .as_ref()
            .is_some_and(|current| CronServiceManager::same_host_process(current, &control)));
        state.clear_terminal_slot();
        assert!(state.host_process.is_none());
    }

    #[tokio::test]
    async fn cron_activation_keeps_candidate_private_until_exact_ack_then_arms_watchdog() {
        let owner = HostProcessOwner::new(8_090).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let (sender, mut commands) = mpsc::channel(1);
        let (activation_request_tx, activation_request_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, _handoff_rx) = tokio::sync::oneshot::channel();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        let (reservation, cleanup) = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            let cleanup = CronCleanupAuthority::new(control.clone());
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(cleanup.clone());
            (reservation, cleanup)
        };
        let prepared = PreparedCronHost {
            reservation,
            owner,
            unpublished: ManagedUnpublishedCronHost::new(lease, cleanup),
            control: control.clone(),
            stdin_tx: sender,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
            db_path: "activation-cron.db".to_string(),
        };

        let activation = tokio::spawn(CronServiceManager::activate_prepared(
            manager.clone(),
            prepared,
        ));
        let expectation = activation_request_rx
            .await
            .expect("cron activation expectation");
        let command = commands.recv().await.expect("cron activation command");
        assert_eq!(command, expectation.command_json());
        let command: serde_json::Value = serde_json::from_str(&command).unwrap();
        let object = command.as_object().expect("cron activation object");
        assert_eq!(object.len(), 3);
        assert_eq!(object["type"], "activate");
        assert_eq!(object["processGeneration"], owner.get());
        assert!(uuid::Uuid::parse_str(object["requestId"].as_str().unwrap()).is_ok());
        {
            let state = manager.lock().await;
            assert!(state.stdin_tx.is_none());
            assert!(state.runtime_handoff.is_none());
            assert!(state.watchdog_handle.is_none());
        }
        assert!(!activation.is_finished());

        activation_result_tx
            .send(Ok(()))
            .expect("cron exact activation ack");
        activation
            .await
            .expect("cron activation task")
            .expect("cron activation succeeds");
        {
            let state = manager.lock().await;
            assert!(state.is_running());
            assert!(state.runtime_handoff.is_some());
            assert!(state
                .watchdog_handle
                .as_ref()
                .is_some_and(|handle| !handle.is_finished()));
        }

        let (shutdown, receipt) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal(),
        );
        shutdown.expect("activated cron cleanup");
        assert_eq!(receipt.owner(), owner);
    }

    #[tokio::test]
    async fn cancelled_ready_publication_wait_keeps_cleanup_armed_until_terminal() {
        let owner = HostProcessOwner::new(8_089).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let (sender, _commands) = mpsc::channel(1);
        let (activation_request_tx, _activation_request_rx) = tokio::sync::oneshot::channel();
        let (_activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, _handoff_rx) = tokio::sync::oneshot::channel();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        let reservation = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(CronCleanupAuthority::new(control.clone()));
            reservation
        };
        let cleanup = manager
            .lock()
            .await
            .cleanup_authority
            .as_ref()
            .unwrap()
            .clone();
        let ready = PreparedCronHost {
            reservation,
            owner,
            unpublished: ManagedUnpublishedCronHost::new(lease, cleanup),
            control: control.clone(),
            stdin_tx: sender,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
            db_path: "cancelled-ready-cron.db".to_string(),
        };

        let gate = manager.lock().await;
        let publication = tokio::spawn(CronServiceManager::finish_managed_start(
            manager.clone(),
            ready,
        ));
        tokio::task::yield_now().await;
        publication.abort();
        assert!(matches!(publication.await, Err(error) if error.is_cancelled()));
        drop(gate);

        let receipt = os_driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        let mut state = manager.lock().await;
        assert!(state
            .host_process
            .as_ref()
            .is_some_and(|current| CronServiceManager::same_host_process(current, &control)));
        state.clear_terminal_slot();
        assert!(state.host_process.is_none());
    }

    #[tokio::test]
    async fn abort_prepared_cron_requests_actor_once_and_confirms_terminal() {
        let owner = HostProcessOwner::new(8_088).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        let (reservation, cleanup) = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            let cleanup = CronCleanupAuthority::new(control.clone());
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(cleanup.clone());
            (reservation, cleanup)
        };
        let (stdin_tx, _stdin_rx) = mpsc::channel(1);
        let (activation_request_tx, _activation_request_rx) = tokio::sync::oneshot::channel();
        let (_activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, _handoff_rx) = tokio::sync::oneshot::channel();
        let prepared = PreparedCronHost {
            reservation,
            owner,
            unpublished: ManagedUnpublishedCronHost::new(lease, cleanup),
            control: control.clone(),
            stdin_tx,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
            db_path: "aborted-cron.db".to_string(),
        };

        let (cleanup, receipt) = tokio::join!(
            CronServiceManager::abort_prepared(manager.clone(), prepared),
            os_driver.answer_terminal()
        );
        assert_eq!(cleanup.unwrap(), receipt);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn lease_drop_and_shutdown_race_share_one_cleanup_request() {
        let owner = HostProcessOwner::new(8_103).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let cleanup = CronCleanupAuthority::new(control.clone());
        let unpublished = ManagedUnpublishedCronHost::new(lease, cleanup.clone());
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control);
            state.cleanup_authority = Some(cleanup);
        }

        let (shutdown, (), receipt) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            async move { drop(unpublished) },
            os_driver.answer_terminal(),
        );

        shutdown.expect("shared cleanup authority must reach exact Terminal");
        assert_eq!(receipt.owner(), owner);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn failed_publication_handoff_requests_exact_cleanup_once() {
        let owner = HostProcessOwner::new(8_087).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let (sender, mut commands) = mpsc::channel(1);
        let (activation_request_tx, activation_request_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        drop(handoff_rx);
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        let reservation = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(CronCleanupAuthority::new(control.clone()));
            reservation
        };
        let cleanup = manager
            .lock()
            .await
            .cleanup_authority
            .as_ref()
            .unwrap()
            .clone();

        let (publication, receipt, ()) = tokio::join!(
            CronServiceManager::finish_managed_start(
                manager.clone(),
                PreparedCronHost {
                    reservation,
                    owner,
                    unpublished: ManagedUnpublishedCronHost::new(lease, cleanup),
                    control: control.clone(),
                    stdin_tx: sender,
                    activation_request_tx,
                    activation_result_rx,
                    handoff_tx,
                    db_path: "failed-handoff-cron.db".to_string(),
                },
            ),
            os_driver.answer_terminal(),
            async move {
                let activation = activation_request_rx
                    .await
                    .expect("cron activation expectation");
                let command = commands.recv().await.expect("cron activation command");
                assert_eq!(command, activation.command_json());
                activation_result_tx
                    .send(Ok(()))
                    .expect("cron activation acknowledgement");
            }
        );
        assert!(publication
            .err()
            .expect("failed handoff must reject publication")
            .contains("publication handoff failed"));
        assert_eq!(receipt.owner(), owner);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        let state = manager.lock().await;
        assert!(state.host_process.is_none());
        assert!(state.stdin_tx.is_none());
        assert!(state.runtime_handoff.is_none());
    }

    #[tokio::test]
    async fn superseded_ready_launch_transfers_cleanup_to_shutdown_without_duplicate() {
        let owner = HostProcessOwner::new(8_086).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let (sender, _commands) = mpsc::channel(1);
        let (activation_request_tx, _activation_request_rx) = tokio::sync::oneshot::channel();
        let (_activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, _handoff_rx) = tokio::sync::oneshot::channel();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        let (reservation, shutdown_cleanup, cleanup) = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            let cleanup = CronCleanupAuthority::new(control.clone());
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(cleanup.clone());
            let shutdown_cleanup = state.begin_shutdown();
            (reservation, shutdown_cleanup.unwrap(), cleanup)
        };
        let shutdown_control = shutdown_cleanup.control().clone();

        let (publication, termination, receipt) = tokio::join!(
            CronServiceManager::finish_managed_start(
                manager.clone(),
                PreparedCronHost {
                    reservation,
                    owner,
                    unpublished: ManagedUnpublishedCronHost::new(lease, cleanup),
                    control: control.clone(),
                    stdin_tx: sender,
                    activation_request_tx,
                    activation_result_rx,
                    handoff_tx,
                    db_path: "superseded-cron.db".to_string(),
                },
            ),
            shutdown_cleanup.wait(),
            os_driver.answer_terminal()
        );
        assert!(publication
            .err()
            .expect("shutdown must supersede the stale launch")
            .contains("superseded"));
        assert_eq!(termination.unwrap(), receipt);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        manager.lock().await.clear_exact_terminal(&shutdown_control);
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn exact_runtime_eof_fences_then_terminates_outside_manager_mutex() {
        let owner = HostProcessOwner::new(8_097).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let sender_probe = sender.clone();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: sender,
            });
            let (pending_tx, _pending_rx) = tokio::sync::oneshot::channel();
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("eof-pending".to_string(), pending_tx);
        }

        let manager_probe = manager.clone();
        let ((), ()) = tokio::join!(
            CronServiceManager::handle_runtime_eof(CronRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: sender_probe,
            }),
            os_driver.answer_unconfirmed_after_request("injected EOF cleanup failure", || {
                assert!(
                    manager_probe.try_lock().is_ok(),
                    "EOF termination wait must not hold the manager mutex"
                );
            })
        );

        {
            let state = manager.lock().await;
            assert!(state.stdin_tx.is_none());
            assert!(state.runtime_handoff.as_ref().is_some_and(|published| {
                CronServiceManager::same_host_process(&published.control, &control)
            }));
            assert!(state
                .host_process
                .as_ref()
                .is_some_and(|current| CronServiceManager::same_host_process(current, &control)));
            assert!(state.pending_requests.lock().unwrap().is_empty());
        }

        let (retry, receipt) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal()
        );
        retry.expect("EOF cleanup retry must reach exact Terminal");
        assert_eq!(receipt.owner(), owner);
        assert!(manager.lock().await.host_process.is_none());
        assert_eq!(os_driver.termination_requests_observed(), 2);
    }

    #[tokio::test]
    async fn successful_runtime_eof_leaves_terminal_restart_receipt_for_watchdog() {
        let owner = HostProcessOwner::new(8_085).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let sender_probe = sender.clone();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: sender,
            });
        }

        let ((), receipt) = tokio::join!(
            CronServiceManager::handle_runtime_eof(CronRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: sender_probe,
            }),
            os_driver.answer_terminal()
        );
        assert_eq!(receipt.owner(), owner);
        assert_eq!(os_driver.termination_requests_observed(), 1);

        let terminal = control.terminal_watch().borrow().clone();
        {
            let mut state = manager.lock().await;
            assert!(state.stdin_tx.is_none());
            assert!(state.runtime_handoff.as_ref().is_some_and(|published| {
                CronServiceManager::same_host_process(&published.control, &control)
            }));
            assert!(state.host_process.as_ref().is_some_and(|current| {
                CronServiceManager::same_host_process(current, &control)
            }));
            assert_eq!(state.restart_count, 0);

            state
                .observe_watchdog_status(&control, terminal, true)
                .expect("watchdog must own the exact Terminal transition");
            assert!(state.host_process.is_none());
            assert!(state.runtime_handoff.is_none());
            assert_eq!(state.restart_count, 1);
        }
    }

    #[tokio::test]
    async fn stale_same_owner_runtime_eof_cannot_fence_or_terminate_current() {
        let owner = HostProcessOwner::new(8_096).unwrap();
        let (current_lease, mut current_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, current_control) = current_lease.publish().into_parts();
        let (stale_lease, mut stale_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, stale_control) = stale_lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let sender_probe = sender.clone();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(current_control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: current_control.clone(),
                stdin_tx: sender,
            });
        }

        CronServiceManager::handle_runtime_eof(CronRuntimeLifetime {
            manager: manager.clone(),
            control: stale_control.clone(),
            stdin_tx: sender_probe.clone(),
        })
        .await;
        {
            let state = manager.lock().await;
            assert!(state
                .stdin_tx
                .as_ref()
                .is_some_and(|current| current.same_channel(&sender_probe)));
            assert!(state.host_process.as_ref().is_some_and(|current| {
                CronServiceManager::same_host_process(current, &current_control)
            }));
        }
        stale_driver.assert_no_termination_request();
        current_driver.assert_no_termination_request();

        let (current_result, current_receipt, stale_result, stale_receipt) = tokio::join!(
            current_control.terminate(owner),
            current_driver.answer_terminal(),
            stale_control.terminate(owner),
            stale_driver.answer_terminal(),
        );
        assert_eq!(current_result.unwrap(), current_receipt);
        assert_eq!(stale_result.unwrap(), stale_receipt);
    }

    #[tokio::test]
    async fn stale_same_control_old_sender_eof_cannot_fence_current_handoff() {
        let owner = HostProcessOwner::new(8_091).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (current_sender, _current_commands) = mpsc::channel(1);
        let current_sender_probe = current_sender.clone();
        let (stale_sender, _stale_commands) = mpsc::channel(1);
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(current_sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: current_sender,
            });
        }

        CronServiceManager::handle_runtime_eof(CronRuntimeLifetime {
            manager: manager.clone(),
            control: control.clone(),
            stdin_tx: stale_sender,
        })
        .await;

        {
            let state = manager.lock().await;
            assert!(state
                .stdin_tx
                .as_ref()
                .is_some_and(|current| current.same_channel(&current_sender_probe)));
            assert!(state
                .runtime_handoff
                .as_ref()
                .is_some_and(|current| current.stdin_tx.same_channel(&current_sender_probe)));
        }
        os_driver.assert_no_termination_request();

        let (termination, receipt) =
            tokio::join!(control.terminate(owner), os_driver.answer_terminal());
        assert_eq!(termination.unwrap(), receipt);
    }

    #[tokio::test]
    async fn ensure_watchdog_keeps_one_live_supervisor_per_cron_root() {
        let owner = HostProcessOwner::new(8_090).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: sender,
            });
        }

        CronServiceManager::ensure_watchdog(manager.clone(), "one-watchdog.db".to_string()).await;
        let first = manager
            .lock()
            .await
            .watchdog_handle
            .as_ref()
            .expect("first ensure must install a watchdog")
            .id();
        CronServiceManager::ensure_watchdog(manager.clone(), "one-watchdog.db".to_string()).await;
        let second = manager
            .lock()
            .await
            .watchdog_handle
            .as_ref()
            .expect("second ensure must retain the live watchdog")
            .id();
        assert_eq!(second, first);

        let (shutdown, receipt) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal()
        );
        shutdown.expect("managed shutdown must terminate the watchdog-owned host");
        assert_eq!(receipt.owner(), owner);
        assert!(manager.lock().await.watchdog_handle.is_none());
    }

    #[tokio::test]
    async fn watchdog_ignores_unpublished_candidate_until_replacement_or_shutdown() {
        let old_owner = HostProcessOwner::new(8_084).unwrap();
        let (old_lease, mut old_driver) = test_support::controlled(old_owner).unwrap();
        let (_stdio, old_control) = old_lease.publish().into_parts();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        manager.lock().await.host_process = Some(old_control.clone());

        let watchdog = tokio::spawn(CronServiceManager::watchdog_loop(
            manager.clone(),
            "replacement-watchdog.db".to_string(),
        ));
        let (termination, receipt) = tokio::join!(
            old_control.terminate(old_owner),
            old_driver.answer_terminal()
        );
        assert_eq!(termination.unwrap(), receipt);
        tokio::task::yield_now().await;
        {
            let state = manager.lock().await;
            assert!(state.host_process.as_ref().is_some_and(|current| {
                CronServiceManager::same_host_process(current, &old_control)
            }));
            assert!(state.runtime_handoff.is_none());
            assert_eq!(state.restart_count, 0);
        }
        assert!(
            !watchdog.is_finished(),
            "singleton watchdog must wait for a later explicit start"
        );

        // The prepared-host cleanup owner, never the watchdog, retires the
        // unpublished terminal control before a replacement can reserve it.
        manager.lock().await.clear_exact_terminal(&old_control);

        let new_owner = HostProcessOwner::new(8_083).unwrap();
        let (new_lease, mut new_driver) = test_support::controlled(new_owner).unwrap();
        let (_stdio, new_control) = new_lease.publish().into_parts();
        let (new_sender, _new_commands) = mpsc::channel(1);
        {
            let mut state = manager.lock().await;
            state.host_process = Some(new_control.clone());
            state.stdin_tx = Some(new_sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: new_control.clone(),
                stdin_tx: new_sender,
            });
            state.host_change_notify.notify_one();
        }
        tokio::task::yield_now().await;
        assert!(
            !watchdog.is_finished(),
            "replacement generation must retain singleton supervision"
        );

        {
            let mut state = manager.lock().await;
            state.intentional_shutdown = true;
            state.shutdown_notify.notify_waiters();
        }
        tokio::time::timeout(std::time::Duration::from_secs(1), watchdog)
            .await
            .expect("intentional shutdown must wake the persistent watchdog")
            .expect("watchdog task must exit cleanly");

        let (termination, receipt) = tokio::join!(
            new_control.terminate(new_owner),
            new_driver.answer_terminal()
        );
        assert_eq!(termination.unwrap(), receipt);
    }

    #[tokio::test]
    async fn exhausted_watchdog_stays_live_for_an_explicit_replacement() {
        let old_owner = HostProcessOwner::new(8_105).unwrap();
        let (old_lease, mut old_driver) = test_support::controlled(old_owner).unwrap();
        let (_stdio, old_control) = old_lease.publish().into_parts();
        let (old_sender, _old_commands) = mpsc::channel(1);
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(old_control.clone());
            state.stdin_tx = Some(old_sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: old_control.clone(),
                stdin_tx: old_sender,
            });
            state.restart_count = MAX_RESTARTS;
        }

        let watchdog = tokio::spawn(CronServiceManager::watchdog_loop(
            manager.clone(),
            "exhausted-watchdog.db".to_string(),
        ));
        let receipt = old_driver.emit_exact_terminal().await;
        assert_eq!(receipt.owner(), old_owner);
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                let state = manager.lock().await;
                if state.host_process.is_none() && state.restart_count == MAX_RESTARTS + 1 {
                    break;
                }
                drop(state);
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("watchdog must exhaust without attempting a fourth restart");
        assert!(
            !watchdog.is_finished(),
            "exhausted singleton watchdog must wait for an explicit replacement"
        );

        let new_owner = HostProcessOwner::new(8_106).unwrap();
        let (new_lease, mut new_driver) = test_support::controlled(new_owner).unwrap();
        let (_stdio, new_control) = new_lease.publish().into_parts();
        let (new_sender, _new_commands) = mpsc::channel(1);
        {
            let mut state = manager.lock().await;
            state.host_process = Some(new_control.clone());
            state.stdin_tx = Some(new_sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: new_control.clone(),
                stdin_tx: new_sender,
            });
            state.host_change_notify.notify_one();
        }
        tokio::task::yield_now().await;
        assert!(
            !watchdog.is_finished(),
            "replacement generation must remain supervised after exhaustion"
        );

        {
            let mut state = manager.lock().await;
            state.intentional_shutdown = true;
            state.shutdown_notify.notify_waiters();
        }
        tokio::time::timeout(std::time::Duration::from_secs(1), watchdog)
            .await
            .expect("intentional shutdown must wake the exhausted watchdog")
            .expect("watchdog task must exit cleanly");

        let (termination, receipt) = tokio::join!(
            new_control.terminate(new_owner),
            new_driver.answer_terminal()
        );
        assert_eq!(termination.unwrap(), receipt);
    }

    #[tokio::test]
    async fn full_graceful_channel_does_not_block_exact_managed_shutdown() {
        let owner = HostProcessOwner::new(8_095).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, mut commands) = mpsc::channel(1);
        sender.try_send("already-full".to_string()).unwrap();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control);
            state.stdin_tx = Some(sender);
        }

        let (shutdown, receipt) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal()
        );
        shutdown.expect("full graceful channel must still terminate exact host");
        assert_eq!(receipt.owner(), owner);
        assert_eq!(commands.try_recv().unwrap(), "already-full");
        assert!(commands.try_recv().is_err());
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn aborted_managed_shutdown_stays_fenced_and_retry_sends_no_second_graceful() {
        let owner = HostProcessOwner::new(8_094).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, mut commands) = mpsc::channel(1);
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: sender,
            });
        }

        let task_slot = Arc::new(std::sync::Mutex::new(None));
        let shutdown_task = tokio::spawn(CronServiceManager::shutdown_managed(manager.clone()));
        *task_slot.lock().unwrap() = Some(shutdown_task);
        let abort_slot = task_slot.clone();
        os_driver
            .answer_unconfirmed_after_request("aborted managed shutdown", move || {
                abort_slot
                    .lock()
                    .unwrap()
                    .as_ref()
                    .expect("shutdown task installed")
                    .abort();
            })
            .await;
        let shutdown_task = task_slot.lock().unwrap().take().unwrap();
        assert!(shutdown_task.await.unwrap_err().is_cancelled());
        {
            let state = manager.lock().await;
            assert!(state.stdin_tx.is_none());
            assert!(state
                .host_process
                .as_ref()
                .is_some_and(|current| CronServiceManager::same_host_process(current, &control)));
        }
        let graceful: serde_json::Value =
            serde_json::from_str(&commands.try_recv().expect("one graceful command")).unwrap();
        assert_eq!(graceful["type"], "shutdown");

        let (retry, receipt) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal()
        );
        retry.expect("aborted managed shutdown retry must terminate exact host");
        assert_eq!(receipt.owner(), owner);
        assert!(commands.try_recv().is_err());
        assert_eq!(os_driver.termination_requests_observed(), 2);
    }

    #[tokio::test]
    async fn concurrent_unconfirmed_retries_join_one_attempt() {
        let owner = HostProcessOwner::new(8_104).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        manager.lock().await.host_process = Some(control);

        let (first, ()) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_unconfirmed("first cleanup attempt failed"),
        );
        assert!(first.unwrap_err().contains("first cleanup attempt failed"));
        assert_eq!(os_driver.termination_requests_observed(), 1);

        let (left, right, receipt) = tokio::join!(
            CronServiceManager::shutdown_managed(manager.clone()),
            CronServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal(),
        );
        left.expect("left retry waiter must join the exact retry attempt");
        right.expect("right retry waiter must join the exact retry attempt");
        assert_eq!(receipt.owner(), owner);
        assert_eq!(os_driver.termination_requests_observed(), 2);
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn stability_reset_requires_exact_control_and_sender_identity() {
        let owner = HostProcessOwner::new(8_093).unwrap();
        let (current_lease, mut current_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, current_control) = current_lease.publish().into_parts();
        let (stale_lease, mut stale_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, stale_control) = stale_lease.publish().into_parts();
        let (current_sender, _current_commands) = mpsc::channel(1);
        let (stale_sender, _stale_commands) = mpsc::channel(1);
        let mut manager = CronServiceManager::new();
        manager.host_process = Some(current_control.clone());
        manager.stdin_tx = Some(current_sender.clone());
        manager.restart_count = 2;

        assert!(!manager.reset_stability_if_exact(
            &PublishedCronHost {
                control: stale_control.clone(),
                stdin_tx: current_sender.clone(),
            },
            2,
        ));
        assert!(!manager.reset_stability_if_exact(
            &PublishedCronHost {
                control: current_control.clone(),
                stdin_tx: stale_sender,
            },
            2,
        ));
        assert_eq!(manager.restart_count, 2);
        assert!(manager.reset_stability_if_exact(
            &PublishedCronHost {
                control: current_control.clone(),
                stdin_tx: current_sender,
            },
            2,
        ));
        assert_eq!(manager.restart_count, 0);

        let (current_result, current_receipt, stale_result, stale_receipt) = tokio::join!(
            current_control.terminate(owner),
            current_driver.answer_terminal(),
            stale_control.terminate(owner),
            stale_driver.answer_terminal(),
        );
        assert_eq!(current_result.unwrap(), current_receipt);
        assert_eq!(stale_result.unwrap(), stale_receipt);
    }

    #[tokio::test]
    async fn closed_watch_preserves_current_fence_and_releases_manager_mutex() {
        let owner = HostProcessOwner::new(8_092).unwrap();
        let (lease, os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: sender,
            });
        }
        drop(os_driver);

        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            CronServiceManager::watchdog_loop(manager.clone(), "closed-watch.db".to_string()),
        )
        .await
        .expect("closed watch must release watchdog promptly");
        let state = manager
            .try_lock()
            .expect("closed watch must not retain manager mutex");
        assert!(state
            .host_process
            .as_ref()
            .is_some_and(|current| CronServiceManager::same_host_process(current, &control)));
        assert!(state.stdin_tx.is_none());
        assert!(state.runtime_handoff.is_none());
    }

    #[tokio::test]
    async fn cron_shutdown_propagates_unconfirmed_and_retains_current_generation_state() {
        let owner = HostProcessOwner::new(8_101).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut status = control.terminal_watch();
        let (sender, mut receiver) = mpsc::channel(1);
        let mut manager = CronServiceManager::new();
        manager.host_process = Some(control.clone());
        manager.stdin_tx = Some(sender);
        manager.restart_count = 2;
        manager.db_path = Some("current-cron.db".to_string());

        let (shutdown, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                manager.shutdown(),
                os_driver.answer_unconfirmed_after_request(
                    "cron injected termination failure",
                    || {
                        let graceful: serde_json::Value = serde_json::from_str(
                            &receiver.try_recv().expect(
                                "cron shutdown must enqueue one graceful command before requesting termination",
                            ),
                        )
                        .expect("cron graceful shutdown command must be JSON");
                        assert_eq!(graceful["type"], "shutdown");
                    },
                )
            )
        })
        .await
        .expect("cron unconfirmed-shutdown rendezvous exceeded two seconds");
        assert!(shutdown
            .unwrap_err()
            .contains("cron injected termination failure"));
        assert_eq!(
            manager.host_process.as_ref().map(HostProcessControl::owner),
            Some(owner)
        );
        assert!(manager.stdin_tx.is_none());
        assert!(manager.intentional_shutdown);
        assert!(manager.db_path.is_none());
        assert_eq!(manager.restart_count, 2);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *status.borrow_and_update(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));

        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.start("replacement-cron.db".to_string()),
        )
        .await
        .expect("cron start birth fence did not return within one second")
        .expect("cron start must be a no-op while exact cleanup is unconfirmed");
        assert_eq!(
            manager.host_process.as_ref().map(HostProcessControl::owner),
            Some(owner)
        );
        assert!(manager.stdin_tx.is_none());
        assert!(manager.intentional_shutdown);
        assert!(manager.db_path.is_none());
        assert_eq!(manager.restart_count, 2);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *status.borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));

        let (retry, receipt) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(manager.shutdown(), os_driver.answer_terminal())
        })
        .await
        .expect("cron terminal retry rendezvous exceeded two seconds");
        retry.expect("cron terminal retry must succeed");
        wait_for_status_change(&mut status, "cron terminal retry").await;
        assert_eq!(receipt.owner(), owner);
        assert!(matches!(
            &*status.borrow(),
            HostProcessStatus::Terminal(terminal) if terminal.owner() == owner
        ));
        assert!(manager.host_process.is_none());
        assert!(manager.stdin_tx.is_none());
        assert!(manager.intentional_shutdown);
        assert!(manager.db_path.is_none());
        assert_eq!(manager.restart_count, 2);
        assert_eq!(os_driver.termination_requests_observed(), 2);
        assert!(
            receiver.try_recv().is_err(),
            "cron shutdown retry must not enqueue a second graceful command after writes are fenced"
        );
    }

    #[tokio::test]
    async fn ready_candidates_cannot_publish_over_current_cron_generation() {
        let current_owner = HostProcessOwner::new(8_111).unwrap();
        let lower_running_owner = HostProcessOwner::new(8_110).unwrap();
        let higher_running_owner = HostProcessOwner::new(8_112).unwrap();
        let lower_unconfirmed_owner = HostProcessOwner::new(8_109).unwrap();
        let higher_unconfirmed_owner = HostProcessOwner::new(8_113).unwrap();

        let (current_lease, mut current_driver) = test_support::controlled(current_owner).unwrap();
        let (_current_stdio, current_control) = current_lease.publish().into_parts();
        let (lower_running_lease, mut lower_running_driver) =
            test_support::controlled(lower_running_owner).unwrap();
        let lower_running_control = lower_running_lease.control();
        let (higher_running_lease, mut higher_running_driver) =
            test_support::controlled(higher_running_owner).unwrap();
        let higher_running_control = higher_running_lease.control();
        let (lower_unconfirmed_lease, mut lower_unconfirmed_driver) =
            test_support::controlled(lower_unconfirmed_owner).unwrap();
        let lower_unconfirmed_control = lower_unconfirmed_lease.control();
        let (higher_unconfirmed_lease, mut higher_unconfirmed_driver) =
            test_support::controlled(higher_unconfirmed_owner).unwrap();
        let higher_unconfirmed_control = higher_unconfirmed_lease.control();

        let (current_sender, _current_commands) = mpsc::channel(1);
        let current_sender_probe = current_sender.clone();
        let (lower_running_sender, _lower_running_commands) = mpsc::channel(1);
        let (higher_running_sender, _higher_running_commands) = mpsc::channel(1);
        let (lower_unconfirmed_sender, _lower_unconfirmed_commands) = mpsc::channel(1);
        let (higher_unconfirmed_sender, _higher_unconfirmed_commands) = mpsc::channel(1);
        let mut manager = CronServiceManager::new();

        assert!(manager
            .publish_ready_host(current_owner, current_control.clone(), current_sender)
            .expect("current cron publication failed"));
        let restart_count = manager.restart_count;

        assert!(!manager
            .publish_ready_host(
                lower_running_owner,
                lower_running_control,
                lower_running_sender,
            )
            .expect("lower/Running cron candidate publication errored"));
        assert!(!manager
            .publish_ready_host(
                higher_running_owner,
                higher_running_control,
                higher_running_sender,
            )
            .expect("higher/Running cron candidate publication errored"));
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            restart_count,
            None,
            false,
        );
        current_driver.assert_no_termination_request();

        current_driver.emit_unconfirmed("current cron publication remains occupied");
        assert!(matches!(
            manager
                .host_process
                .as_ref()
                .expect("current cron control")
                .terminal_watch()
                .borrow()
                .clone(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));

        assert!(!manager
            .publish_ready_host(
                lower_unconfirmed_owner,
                lower_unconfirmed_control,
                lower_unconfirmed_sender,
            )
            .expect("lower/Unconfirmed cron candidate publication errored"));
        assert!(!manager
            .publish_ready_host(
                higher_unconfirmed_owner,
                higher_unconfirmed_control,
                higher_unconfirmed_sender,
            )
            .expect("higher/Unconfirmed cron candidate publication errored"));
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            restart_count,
            None,
            false,
        );
        current_driver.assert_no_termination_request();

        drop((
            lower_running_lease,
            higher_running_lease,
            lower_unconfirmed_lease,
            higher_unconfirmed_lease,
        ));
        let (
            lower_running_receipt,
            higher_running_receipt,
            lower_unconfirmed_receipt,
            higher_unconfirmed_receipt,
        ) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                lower_running_driver.answer_terminal(),
                higher_running_driver.answer_terminal(),
                lower_unconfirmed_driver.answer_terminal(),
                higher_unconfirmed_driver.answer_terminal(),
            )
        })
        .await
        .expect("rejected cron candidate cleanup exceeded two seconds");
        assert_eq!(lower_running_receipt.owner(), lower_running_owner);
        assert_eq!(higher_running_receipt.owner(), higher_running_owner);
        assert_eq!(lower_unconfirmed_receipt.owner(), lower_unconfirmed_owner);
        assert_eq!(higher_unconfirmed_receipt.owner(), higher_unconfirmed_owner);
        current_driver.assert_no_termination_request();
    }

    #[test]
    fn cron_runtime_event_schema_covers_current_wire_contract() {
        let valid = [
            r#"{"type":"cronJobStarted","jobId":"j","jobName":"Job","runId":"r"}"#,
            r#"{"type":"cronJobCompleted","jobId":"j","jobName":"Job","runId":"r","durationMs":1.5,"summary":"done","inputTokens":1,"outputTokens":2,"costUsd":0.01}"#,
            r#"{"type":"cronJobCompleted","jobId":"j","jobName":"Job","runId":"r","durationMs":1,"summary":"done","inputTokens":1,"outputTokens":2,"costUsd":"0.0100"}"#,
            r#"{"type":"cronJobCompleted","jobId":"j","jobName":"Job","runId":"r","durationMs":1,"summary":"done","inputTokens":1,"outputTokens":2,"costUsd":null}"#,
            r#"{"type":"cronJobFailed","jobId":"j","jobName":"Job","runId":"r","error":"boom","consecutiveErrors":2}"#,
            r#"{"type":"cronJobAutoDisabled","jobId":"j","jobName":"Job","reason":"threshold"}"#,
            r#"{"type":"cronServiceReady","jobCount":3}"#,
            r#"{"type":"cronRunEvent","runId":"r","event":{"type":"text"}}"#,
            r#"{"type":"invokeMemoryRequest","id":"i","command":"memory_search","args":{}}"#,
            r#"{"type":"embeddingBackfillNeeded","id":"memory-index","pendingCount":4}"#,
            r#"{"type":"ack","command":"sync"}"#,
            r#"{"type":"ack","command":"sync","requestId":"req"}"#,
            r#"{"type":"error","message":"failed","requestId":"req"}"#,
        ];
        for json in valid {
            assert!(
                serde_json::from_str::<CronRuntimeEvent>(json).is_ok(),
                "valid cron runtime event rejected: {json}"
            );
        }
        assert!(matches!(
            serde_json::from_str::<CronRuntimeEvent>(
                r#"{"type":"futureCronEvent","requestId":"forged"}"#
            ),
            Ok(CronRuntimeEvent::Unknown)
        ));

        let malformed_known = [
            r#"{"type":"cronJobStarted","jobId":"j","jobName":"Job"}"#,
            r#"{"type":"cronJobCompleted","jobId":"j","jobName":"Job","runId":"r","durationMs":1,"summary":"done","inputTokens":1,"outputTokens":2}"#,
            r#"{"type":"cronJobCompleted","jobId":"j","jobName":"Job","runId":"r","durationMs":1,"summary":"done","inputTokens":1,"outputTokens":2,"costUsd":false}"#,
            r#"{"type":"cronJobCompleted","jobId":"j","jobName":"Job","runId":"r","durationMs":1,"summary":"done","inputTokens":1.5,"outputTokens":2,"costUsd":0.01}"#,
            r#"{"type":"cronJobFailed","jobId":"j","jobName":"Job","runId":"r","error":"boom","consecutiveErrors":1.5}"#,
            r#"{"type":"cronServiceReady","jobCount":"three"}"#,
            r#"{"type":"cronServiceReady","jobCount":3.5}"#,
            r#"{"type":"invokeMemoryRequest","id":"i","command":"memory_search","args":[]}"#,
            r#"{"type":"embeddingBackfillNeeded","pendingCount":4}"#,
            r#"{"type":"embeddingBackfillNeeded","id":"memory-index","pendingCount":1.5}"#,
            r#"{"type":"ack","requestId":"req"}"#,
            r#"{"type":"error","requestId":"req"}"#,
        ];
        for json in malformed_known {
            assert!(
                serde_json::from_str::<CronRuntimeEvent>(json).is_err(),
                "malformed known cron event accepted: {json}"
            );
        }
    }

    #[tokio::test]
    async fn cron_reader_drops_unknown_tag_before_correlation_then_routes_typed_ack() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let birth = test_host_birth(HostProtocolRole::Cron, 8_107);
        let hello = test_host_hello_json(&birth);
        let ready = test_host_ready_json(&birth);
        let activation =
            crate::sidecar::host_protocol::HostActivationRequest::new(birth.generation);
        let activation_command: serde_json::Value =
            serde_json::from_str(&activation.command_json()).unwrap();
        let activation_ack = serde_json::json!({
            "type": "ack",
            "command": "activate",
            "requestId": activation_command["requestId"],
            "ok": true,
            "processGeneration": birth.generation,
        });
        let (mut input, output) = tokio::io::duplex(4096);
        input
            .write_all(format!("{hello}\n{ready}\n{activation_ack}\n").as_bytes())
            .await
            .unwrap();

        let (stdin_tx, _stdin_rx) = mpsc::channel(4);
        let pending_requests = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let (pending_tx, mut pending_rx) = tokio::sync::oneshot::channel();
        pending_requests
            .lock()
            .unwrap()
            .insert("cron-known-after-unknown".to_string(), pending_tx);
        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (activation_tx, activation_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        let reader = tokio::spawn(CronServiceManager::stdout_reader(
            output,
            None,
            None,
            stdin_tx,
            pending_requests,
            birth,
            startup_tx,
            activation_rx,
            activation_result_tx,
            handoff_rx,
            None,
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("cron unknown-tag startup deadlock guard")
            .expect("cron unknown-tag startup rendezvous")
            .expect("cron unknown-tag birth accepted");
        activation_tx
            .send(activation)
            .expect("register cron unknown-tag activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("cron unknown-tag activation deadlock guard")
            .expect("cron unknown-tag activation rendezvous")
            .expect("cron unknown-tag activation accepted");
        handoff_tx.send(()).expect("cron unknown-tag handoff ack");

        input
            .write_all(
                b"{\"type\":\"futureCronEvent\",\"requestId\":\"cron-known-after-unknown\",\"payload\":true}\n",
            )
            .await
            .unwrap();
        input.flush().await.unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(50), &mut pending_rx)
                .await
                .is_err(),
            "unknown cron tag must not consume a matching waiter"
        );

        input
            .write_all(
                b"{\"type\":\"ack\",\"command\":\"sync\",\"requestId\":\"cron-known-after-unknown\",\"extra\":{\"preserved\":true}}\n",
            )
            .await
            .unwrap();
        input.flush().await.unwrap();
        let response = tokio::time::timeout(std::time::Duration::from_secs(1), pending_rx)
            .await
            .expect("typed cron ack did not resolve waiter")
            .expect("typed cron ack waiter dropped");
        assert_eq!(response["type"], "ack");
        assert_eq!(response["command"], "sync");
        assert_eq!(response["extra"]["preserved"], true);

        drop(input);
        tokio::time::timeout(std::time::Duration::from_secs(1), reader)
            .await
            .expect("cron unknown-tag reader shutdown deadlock guard")
            .unwrap();
    }

    #[tokio::test]
    async fn cron_reader_malformed_known_event_fences_before_later_buffered_ack() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_process::{test_support, HostProcessStatus};
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let owner = HostProcessOwner::new(8_108).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        let (stdin_tx, _stdin_rx) = mpsc::channel(4);
        let (pending_tx, pending_rx) = tokio::sync::oneshot::channel();
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(stdin_tx.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            });
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("cron-after-malformed".to_string(), pending_tx);
        }

        let birth = test_host_birth(HostProtocolRole::Cron, owner.get());
        let hello = test_host_hello_json(&birth);
        let ready = test_host_ready_json(&birth);
        let activation =
            crate::sidecar::host_protocol::HostActivationRequest::new(birth.generation);
        let activation_command: serde_json::Value =
            serde_json::from_str(&activation.command_json()).unwrap();
        let activation_ack = serde_json::json!({
            "type": "ack",
            "command": "activate",
            "requestId": activation_command["requestId"],
            "ok": true,
            "processGeneration": birth.generation,
        });
        let (mut input, output) = tokio::io::duplex(4096);
        input
            .write_all(
                format!(
                    "{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"cronServiceReady\",\"requestId\":\"cron-after-malformed\"}}\n{{\"type\":\"ack\",\"command\":\"sync\",\"requestId\":\"cron-after-malformed\"}}\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        drop(input);

        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (activation_tx, activation_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        let manager_probe = manager.clone();
        let pending_requests = manager.lock().await.pending_requests.clone();
        let reader = tokio::spawn(CronServiceManager::stdout_reader(
            output,
            None,
            None,
            stdin_tx.clone(),
            pending_requests,
            birth,
            startup_tx,
            activation_rx,
            activation_result_tx,
            handoff_rx,
            Some(CronRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            }),
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("cron malformed startup deadlock guard")
            .expect("cron malformed startup rendezvous")
            .expect("cron malformed birth accepted");
        activation_tx
            .send(activation)
            .expect("register cron malformed activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("cron malformed activation deadlock guard")
            .expect("cron malformed activation rendezvous")
            .expect("cron malformed activation accepted");
        handoff_tx.send(()).expect("cron malformed handoff ack");

        let ((), ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                async {
                    reader.await.unwrap();
                },
                os_driver.answer_unconfirmed_after_request(
                    "cron malformed-known cleanup unconfirmed",
                    || {
                        let state = manager_probe
                            .try_lock()
                            .expect("cron manager mutex must stay available");
                        assert!(
                            state.stdin_tx.is_none(),
                            "cron write authority must be fenced before termination wait"
                        );
                    }
                )
            )
        })
        .await
        .expect("cron malformed cleanup rendezvous exceeded two seconds");

        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), pending_rx)
                .await
                .expect("malformed cron waiter should be drained promptly")
                .is_err(),
            "later buffered cron ack must not route after malformed known event"
        );
    }

    #[tokio::test]
    async fn cron_post_handoff_violation_fences_ingress_and_drops_later_buffered_reply() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_process::{test_support, HostProcessStatus};
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let owner = HostProcessOwner::new(8_104).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let manager = Arc::new(Mutex::new(CronServiceManager::new()));
        let (stdin_tx, _stdin_rx) = mpsc::channel(4);
        let (pending_tx, pending_rx) = tokio::sync::oneshot::channel();
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(stdin_tx.clone());
            state.runtime_handoff = Some(PublishedCronHost {
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            });
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("after-violation".to_string(), pending_tx);
        }

        let birth = test_host_birth(HostProtocolRole::Cron, owner.get());
        let hello = test_host_hello_json(&birth);
        let ready = test_host_ready_json(&birth);
        let activation =
            crate::sidecar::host_protocol::HostActivationRequest::new(birth.generation);
        let activation_command: serde_json::Value =
            serde_json::from_str(&activation.command_json()).unwrap();
        let activation_ack = serde_json::json!({
            "type": "ack",
            "command": "activate",
            "requestId": activation_command["requestId"],
            "ok": true,
            "processGeneration": birth.generation,
        });
        let (mut input, output) = tokio::io::duplex(4096);
        input
            .write_all(
                format!(
                    "{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"hello\"}}\n{{\"type\":\"cronServiceReady\",\"jobCount\":0,\"requestId\":\"after-violation\"}}\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();

        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (activation_tx, activation_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        let manager_probe = manager.clone();
        let pending_requests = manager.lock().await.pending_requests.clone();
        let reader = tokio::spawn(CronServiceManager::stdout_reader(
            output,
            None,
            None,
            stdin_tx.clone(),
            pending_requests,
            birth,
            startup_tx,
            activation_rx,
            activation_result_tx,
            handoff_rx,
            Some(CronRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            }),
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("cron violation startup deadlock guard")
            .expect("cron violation startup rendezvous")
            .expect("cron violation birth accepted");
        activation_tx
            .send(activation)
            .expect("register cron activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("cron violation activation deadlock guard")
            .expect("cron violation activation rendezvous")
            .expect("cron violation activation accepted");
        handoff_tx.send(()).expect("cron violation handoff ack");

        let ((), ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                async {
                    reader.await.unwrap();
                },
                os_driver.answer_unconfirmed_after_request(
                    "cron violation injected cleanup failure",
                    || {
                        let state = manager_probe
                            .try_lock()
                            .expect("cron manager mutex must stay available");
                        assert!(
                            state.stdin_tx.is_none(),
                            "cron write authority must be fenced before cleanup wait"
                        );
                    }
                )
            )
        })
        .await
        .expect("cron violation rendezvous exceeded two seconds");

        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(
            manager
                .lock()
                .await
                .send_command(serde_json::json!({"type":"sync"}))
                .await
                .is_err(),
            "cron write authority must stay fenced after an unconfirmed runtime violation"
        );
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), pending_rx)
                .await
                .expect("pending cron waiter should resolve promptly")
                .is_err(),
            "later buffered cron reply must not be replayed after a violation"
        );
        drop(input);
    }

    #[tokio::test]
    async fn cron_send_command_full_stdin_errors_without_awaiting_capacity() {
        let (stdin_tx, mut stdin_rx) = mpsc::channel::<String>(1);
        stdin_tx.try_send("occupying-line".to_string()).unwrap();

        let mut manager = CronServiceManager::new();
        manager.stdin_tx = Some(stdin_tx);

        let result = tokio::time::timeout(
            std::time::Duration::from_millis(250),
            manager.send_command(serde_json::json!({ "type": "sync" })),
        )
        .await
        .expect("send_command must not await stdin capacity");
        let error = result.expect_err("full stdin channel must fail fast");
        assert!(error.contains("Failed to send command to cron service"));

        assert_eq!(stdin_rx.recv().await.as_deref(), Some("occupying-line"));
        assert!(
            stdin_rx.try_recv().is_err(),
            "failed fast-send must not enqueue the command"
        );
    }

    #[tokio::test]
    async fn cron_watchdog_ignores_stale_statuses_and_mutates_only_after_exact_terminal() {
        let stale_owner = HostProcessOwner::new(8_120).unwrap();
        let current_owner = HostProcessOwner::new(8_121).unwrap();
        let (stale_lease, mut stale_driver) = test_support::controlled(stale_owner).unwrap();
        let (_stale_stdio, stale_control) = stale_lease.publish().into_parts();
        let mut stale_status = stale_control.terminal_watch();
        let (current_lease, mut current_driver) = test_support::controlled(current_owner).unwrap();
        let (_current_stdio, current_control) = current_lease.publish().into_parts();
        let mut current_status = current_control.terminal_watch();
        let (current_sender, _current_commands) = mpsc::channel(1);
        let current_sender_probe = current_sender.clone();
        let mut manager = CronServiceManager::new();
        manager.restart_count = 1;
        manager.db_path = Some("watchdog-cron.db".to_string());
        assert!(manager
            .publish_ready_host(current_owner, current_control.clone(), current_sender)
            .expect("watchdog current publication failed"));

        for (label, source, status) in [
            (
                "stale cron Running",
                &stale_control,
                HostProcessStatus::Running { owner: stale_owner },
            ),
            (
                "stale cron Terminating",
                &stale_control,
                HostProcessStatus::Terminating { owner: stale_owner },
            ),
            (
                "current cron Running",
                &current_control,
                HostProcessStatus::Running {
                    owner: current_owner,
                },
            ),
            (
                "current cron Terminating",
                &current_control,
                HostProcessStatus::Terminating {
                    owner: current_owner,
                },
            ),
        ] {
            manager
                .observe_watchdog_status(source, status, false)
                .unwrap_or_else(|error| panic!("{label} observation failed: {error}"));
            assert_current_generation_state(
                &manager,
                current_owner,
                &current_sender_probe,
                1,
                Some("watchdog-cron.db"),
                false,
            );
            current_driver.assert_no_termination_request();
        }

        stale_driver.emit_unconfirmed("stale cron generation");
        wait_for_status_change(&mut stale_status, "stale cron unconfirmed").await;
        manager
            .observe_watchdog_status(&stale_control, stale_status.borrow().clone(), false)
            .expect("stale cron unconfirmed observation failed");
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            1,
            Some("watchdog-cron.db"),
            false,
        );
        current_driver.assert_no_termination_request();

        let stale_receipt = stale_driver.emit_exact_terminal().await;
        wait_for_status_change(&mut stale_status, "stale cron terminal").await;
        assert_eq!(stale_receipt.owner(), stale_owner);
        manager
            .observe_watchdog_status(&stale_control, stale_status.borrow().clone(), false)
            .expect("stale cron terminal observation failed");
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            1,
            Some("watchdog-cron.db"),
            false,
        );
        current_driver.assert_no_termination_request();

        current_driver.emit_unconfirmed("current cron generation");
        wait_for_status_change(&mut current_status, "current cron unconfirmed").await;
        manager
            .observe_watchdog_status(&current_control, current_status.borrow().clone(), false)
            .expect("current cron unconfirmed observation failed");
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            1,
            Some("watchdog-cron.db"),
            false,
        );
        current_driver.assert_no_termination_request();

        let exact_receipt = current_driver.emit_exact_terminal().await;
        wait_for_status_change(&mut current_status, "current cron terminal").await;
        assert_eq!(exact_receipt.owner(), current_owner);
        let exact_terminal = current_status.borrow().clone();
        manager
            .observe_watchdog_status(&current_control, exact_terminal.clone(), true)
            .expect("current cron terminal observation failed");
        assert!(matches!(
            &exact_terminal,
            HostProcessStatus::Terminal(receipt) if receipt.owner() == current_owner
        ));
        assert!(manager.host_process.is_none());
        assert!(manager.stdin_tx.is_none());
        assert_eq!(manager.restart_count, 2);
        assert_eq!(manager.db_path.as_deref(), Some("watchdog-cron.db"));
        assert!(!manager.intentional_shutdown);
        current_driver.assert_no_termination_request();

        manager
            .observe_watchdog_status(&current_control, exact_terminal, true)
            .expect("duplicate cron terminal observation failed");
        assert!(manager.host_process.is_none());
        assert!(manager.stdin_tx.is_none());
        assert_eq!(manager.restart_count, 2);
        assert_eq!(manager.db_path.as_deref(), Some("watchdog-cron.db"));
        assert!(!manager.intentional_shutdown);
        current_driver.assert_no_termination_request();
    }
}

#[cfg(test)]
impl CronServiceManager {
    pub(crate) fn install_host_process_for_contract(
        &mut self,
        control: super::host_process::HostProcessControl,
        stdin_tx: mpsc::Sender<String>,
    ) {
        self.host_process = Some(control);
        self.stdin_tx = Some(stdin_tx);
    }
}
