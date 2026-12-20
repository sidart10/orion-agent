//! Bot Service Manager
//!
//! Manages the standalone `bot-service.mjs` Node.js process that runs
//! Telegram and Discord bot integrations. This is a singleton (not per-conversation).
//!
//! The bot service communicates with Rust via stdin/stdout JSON-line protocol:
//! - Rust sends commands: activate, confirmPairing, revokePairing, getPairings, shutdown
//!   (token changes go through `bot_configure_platform`, which rewrites
//!   bot-tokens.json inside the credential restart transaction and restarts the host)
//! - Node emits events: emitted to frontend via "orion://bot/update"
//!
//! Auto-restarts on crash with exponential backoff (5s, 15s, 30s), max 3 retries.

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
use crate::vault::paths::get_orion_home_from_env;
use serde::{Deserialize, Deserializer};

/// Backoff delays for auto-restart (in seconds)
const RESTART_BACKOFF_SECS: [u64; 3] = [5, 15, 30];

/// Maximum number of restart attempts before giving up
const MAX_RESTARTS: u32 = 3;

/// Runtime-only classification for bot child events. Existing consumers still
/// receive the original JSON, but only a typed compatibility ack can resolve a
/// command waiter and unknown tags are never routed.
#[derive(Debug)]
struct BotNullableUsername;

impl<'de> Deserialize<'de> for BotNullableUsername {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        match serde_json::Value::deserialize(deserializer)? {
            serde_json::Value::Null | serde_json::Value::String(_) => Ok(Self),
            _ => Err(serde::de::Error::custom(
                "bot pairing username must be a string or null",
            )),
        }
    }
}

/// Minimum persisted identity shared by legacy and current bot pairing
/// records. Optional presentation/provenance fields are deliberately not part
/// of the compatibility gate.
#[derive(Debug, Deserialize)]
struct BotPairingRecord {
    #[serde(rename = "id")]
    _id: String,
    #[serde(rename = "platform")]
    _platform: String,
    #[serde(rename = "platformUserId")]
    _platform_user_id: String,
    #[serde(default, rename = "platformUsername")]
    _platform_username: Option<String>,
    #[serde(default, rename = "platformChatId")]
    _platform_chat_id: Option<String>,
    #[serde(default, rename = "confirmedAt")]
    _confirmed_at: Option<serde_json::Number>,
    #[serde(default, rename = "runtimeEpoch")]
    _runtime_epoch: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
enum BotRuntimeEvent {
    #[serde(rename = "botStatus")]
    BotStatus {
        #[serde(rename = "platform")]
        _platform: String,
        #[serde(rename = "status")]
        _status: String,
        #[serde(default, rename = "error")]
        _error: Option<String>,
    },
    #[serde(rename = "pairingRequest")]
    PairingRequest {
        #[serde(rename = "platform")]
        _platform: String,
        #[serde(rename = "code")]
        _code: String,
        #[serde(rename = "platformUserId")]
        _platform_user_id: String,
        #[serde(rename = "chatId")]
        _chat_id: String,
        #[serde(rename = "username")]
        _username: BotNullableUsername,
    },
    #[serde(rename = "messageReceived")]
    MessageReceived {
        #[serde(rename = "platform")]
        _platform: String,
        #[serde(rename = "chatId")]
        _chat_id: String,
        #[serde(rename = "userId")]
        _user_id: String,
    },
    #[serde(rename = "queryComplete")]
    QueryComplete {
        #[serde(rename = "platform")]
        _platform: String,
        #[serde(rename = "chatId")]
        _chat_id: String,
        #[serde(rename = "durationMs")]
        _duration_ms: serde_json::Number,
    },
    #[serde(rename = "pairingConfirmed")]
    PairingConfirmed {
        #[serde(rename = "pairing")]
        _pairing: serde_json::Map<String, serde_json::Value>,
    },
    #[serde(rename = "pairings")]
    Pairings {
        #[serde(rename = "pairings")]
        _pairings: Vec<BotPairingRecord>,
    },
    #[serde(rename = "botServiceStatus")]
    BotServiceStatus {
        #[serde(rename = "running")]
        _running: bool,
        #[serde(default, rename = "platforms")]
        _platforms: Option<serde_json::Map<String, serde_json::Value>>,
        #[serde(default, rename = "queue")]
        _queue: Option<serde_json::Map<String, serde_json::Value>>,
        #[serde(default, rename = "pairings")]
        _pairings: Option<u64>,
    },
    #[serde(rename = "error")]
    Error {
        #[serde(rename = "message")]
        _message: String,
    },
    #[serde(rename = "ack")]
    Ack {
        #[serde(rename = "requestId")]
        request_id: String,
        #[serde(rename = "ok")]
        _ok: bool,
        #[serde(default, rename = "error")]
        _error: Option<String>,
        #[serde(default, rename = "command")]
        _command: Option<String>,
    },
    #[serde(other)]
    Unknown,
}

impl BotRuntimeEvent {
    /// Only a typed compatibility ack may resolve a command waiter; a
    /// requestId riding on any other event type is not correlation authority.
    fn correlation_request_id(&self) -> Option<&str> {
        match self {
            Self::Ack { request_id, .. } => Some(request_id),
            _ => None,
        }
    }
}

struct BotSpawnPlan {
    command: Command,
    process_generation: u64,
    birth: super::config::HostBirthSnapshotV1,
}

#[derive(Clone)]
struct PublishedBotHost {
    control: HostProcessControl,
    stdin_tx: mpsc::Sender<String>,
}

#[derive(Clone)]
struct BotRuntimeLifetime {
    manager: Arc<Mutex<BotServiceManager>>,
    control: HostProcessControl,
    stdin_tx: mpsc::Sender<String>,
}

#[derive(Clone)]
struct BotCleanupAuthority {
    control: HostProcessControl,
    state: Arc<StdMutex<BotCleanupState>>,
    outcome_tx: tokio::sync::watch::Sender<BotCleanupOutcome>,
}

struct BotCleanupState {
    outcome: BotCleanupOutcome,
    next_attempt: u64,
}

#[derive(Clone, Debug)]
enum BotCleanupOutcome {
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

struct BotCleanupAttempt {
    authority: BotCleanupAuthority,
    attempt: u64,
}

impl BotCleanupAuthority {
    fn new(control: HostProcessControl) -> Self {
        let (outcome_tx, _outcome_rx) = tokio::sync::watch::channel(BotCleanupOutcome::Open);
        Self {
            control,
            state: Arc::new(StdMutex::new(BotCleanupState {
                outcome: BotCleanupOutcome::Open,
                next_attempt: 0,
            })),
            outcome_tx,
        }
    }

    fn matches(&self, control: &HostProcessControl) -> bool {
        BotServiceManager::same_host_process(&self.control, control)
    }

    fn request_cleanup(&self) -> BotCleanupAttempt {
        let mut status_watch = self.control.terminal_watch();
        let status_before_request = status_watch.borrow_and_update().clone();

        let attempt = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match &state.outcome {
                BotCleanupOutcome::InFlight { attempt }
                | BotCleanupOutcome::Terminal { attempt, .. } => {
                    return BotCleanupAttempt {
                        authority: self.clone(),
                        attempt: *attempt,
                    };
                }
                BotCleanupOutcome::Open | BotCleanupOutcome::Unconfirmed { .. } => {}
            }

            if let HostProcessStatus::Terminal(receipt) = status_before_request {
                let attempt = state.next_attempt;
                let outcome = BotCleanupOutcome::Terminal { attempt, receipt };
                state.outcome = outcome.clone();
                self.outcome_tx.send_replace(outcome);
                return BotCleanupAttempt {
                    authority: self.clone(),
                    attempt,
                };
            }

            state.next_attempt = state.next_attempt.saturating_add(1);
            let attempt = state.next_attempt;
            let outcome = BotCleanupOutcome::InFlight { attempt };
            state.outcome = outcome.clone();
            self.outcome_tx.send_replace(outcome);
            attempt
        };

        self.control.terminate_now(self.control.owner());
        let authority = self.clone();
        tokio::spawn(async move {
            let owner = authority.control.owner();
            let outcome = loop {
                if status_watch.changed().await.is_err() {
                    let final_status = status_watch.borrow().clone();
                    break BotServiceManager::exact_terminal_outcome(owner, &final_status)
                        .unwrap_or_else(|| {
                            Err(format!(
                                "bot host owner {} status watch closed before cleanup attempt {} completed",
                                owner.get(),
                                attempt
                            ))
                        });
                }
                let status = status_watch.borrow_and_update().clone();
                if let Some(outcome) = BotServiceManager::exact_terminal_outcome(owner, &status) {
                    break outcome;
                }
            };
            authority.finish_attempt(attempt, outcome);
        });

        BotCleanupAttempt {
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
            BotCleanupOutcome::InFlight {
                attempt: current
            } if current == attempt
        ) {
            return;
        }
        let outcome = match result {
            Ok(receipt) => BotCleanupOutcome::Terminal { attempt, receipt },
            Err(error) => BotCleanupOutcome::Unconfirmed { attempt, error },
        };
        state.outcome = outcome.clone();
        self.outcome_tx.send_replace(outcome);
    }
}

impl BotCleanupAttempt {
    fn control(&self) -> &HostProcessControl {
        &self.authority.control
    }

    async fn wait(self) -> Result<HostProcessTerminalReceipt, String> {
        let mut outcomes = self.authority.outcome_tx.subscribe();
        loop {
            match outcomes.borrow().clone() {
                BotCleanupOutcome::Terminal { receipt, .. } => return Ok(receipt),
                BotCleanupOutcome::Unconfirmed { attempt, error } if attempt >= self.attempt => {
                    return Err(error);
                }
                BotCleanupOutcome::Open
                | BotCleanupOutcome::InFlight { .. }
                | BotCleanupOutcome::Unconfirmed { .. } => {}
            }
            if outcomes.changed().await.is_err() {
                return Err(format!(
                    "bot cleanup authority closed before attempt {} completed",
                    self.attempt
                ));
            }
        }
    }
}

struct ManagedUnpublishedBotHost {
    inner: Option<UnpublishedHostProcess>,
    cleanup: BotCleanupAuthority,
}

impl ManagedUnpublishedBotHost {
    fn new(inner: UnpublishedHostProcess, cleanup: BotCleanupAuthority) -> Self {
        Self {
            inner: Some(inner),
            cleanup,
        }
    }

    fn stdio_mut(&mut self) -> &mut super::host_process::HostProcessStdio {
        self.inner
            .as_mut()
            .expect("managed bot lease may be consumed only once")
            .stdio_mut()
    }

    fn publish(mut self) -> super::host_process::HostProcessPublication {
        self.inner
            .take()
            .expect("managed bot lease may be published only once")
            .publish()
    }

    fn request_cleanup(mut self) -> BotCleanupAttempt {
        let attempt = self.cleanup.request_cleanup();
        let inner = self
            .inner
            .take()
            .expect("managed bot lease cleanup may be requested only once");
        let (_stdio, control) = inner.publish().into_parts();
        debug_assert!(self.cleanup.matches(&control));
        attempt
    }
}

impl Drop for ManagedUnpublishedBotHost {
    fn drop(&mut self) {
        let Some(inner) = self.inner.take() else {
            return;
        };
        let _attempt = self.cleanup.request_cleanup();
        let (_stdio, control) = inner.publish().into_parts();
        debug_assert!(self.cleanup.matches(&control));
    }
}

#[must_use = "a prepared bot host must be activated or explicitly aborted"]
pub(crate) struct PreparedBotHost {
    reservation: u64,
    owner: HostProcessOwner,
    unpublished: ManagedUnpublishedBotHost,
    control: HostProcessControl,
    stdin_tx: mpsc::Sender<String>,
    activation_request_tx: tokio::sync::oneshot::Sender<HostActivationRequest>,
    activation_result_rx: tokio::sync::oneshot::Receiver<Result<(), HostProtocolError>>,
    handoff_tx: tokio::sync::oneshot::Sender<()>,
}

#[derive(Clone, Copy)]
enum ManagedPublicationFailure {
    Superseded,
    Rejected,
    HandoffFailed,
}

enum RestartEpisodeOutcome {
    Restarted(PublishedBotHost),
    Occupied,
    Exhausted(Option<tauri::WebviewWindow>),
    Shutdown,
}

/// Manages the bot-service.mjs singleton process
pub struct BotServiceManager {
    /// Cloneable control for the exact generation owned by this manager.
    pub(crate) host_process: Option<HostProcessControl>,
    /// Channel sender for writing commands to stdin
    stdin_tx: Option<mpsc::Sender<String>>,
    /// Tauri window reference for emitting events to the frontend
    window: Option<tauri::WebviewWindow>,
    /// Number of restart attempts since last successful 60s uptime
    restart_count: u32,
    /// Set to true during intentional shutdown to suppress watchdog restart
    intentional_shutdown: bool,
    /// Monotonic authority token invalidating stale in-flight start attempts.
    lifecycle_epoch: u64,
    /// Exact control+sender identity that completed publication handoff.
    runtime_handoff: Option<PublishedBotHost>,
    /// Generation-bound atomic cleanup claim shared with the unpublished lease.
    cleanup_authority: Option<BotCleanupAuthority>,
    /// Notifies the watchdog to wake up immediately on shutdown
    shutdown_notify: Arc<Notify>,
    /// Wakes the singleton watchdog when a new exact host occupies an empty slot.
    host_change_notify: Arc<Notify>,
    /// Handle for the 60s stability reset task (cancelled on new restart)
    stability_reset_handle: Option<tokio::task::JoinHandle<()>>,
    /// At most one watchdog task may supervise this singleton root.
    watchdog_handle: Option<tokio::task::JoinHandle<()>>,
    /// App handle for accessing managed state
    app_handle: Option<tauri::AppHandle>,
    /// Last-resolved vault DB path. Cleared when signed out so long-lived
    /// services cannot reuse another account's profile DB.
    db_path: Option<String>,
    pending_requests:
        Arc<StdMutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>>,
}

impl BotServiceManager {
    /// Create a new BotServiceManager with no active process
    pub fn new() -> Self {
        BotServiceManager {
            host_process: None,
            stdin_tx: None,
            window: None,
            restart_count: 0,
            intentional_shutdown: false,
            lifecycle_epoch: 0,
            runtime_handoff: None,
            cleanup_authority: None,
            shutdown_notify: Arc::new(Notify::new()),
            host_change_notify: Arc::new(Notify::new()),
            stability_reset_handle: None,
            watchdog_handle: None,
            app_handle: None,
            db_path: None,
            pending_requests: Arc::new(StdMutex::new(HashMap::new())),
        }
    }

    /// Resolve the vault DB path from the current Firebase UID.
    ///
    /// VALIDATE fix M1 (VAL-012): the bot service must hand a real `db_path`
    /// to `configure_sidecar_env` so the BYOK credential snapshot (resolved
    /// FROM `db_path` since VAL-011) reaches the bot process at spawn. Without
    /// it the snapshot is empty — a user's Anthropic BYOK key never reaches
    /// their Telegram/Discord bot and the bot keeps billing Orion Credits.
    ///
    /// Resolves the DB path the bot may launch with right now, via the
    /// publication-scoped `launch_db_path_hint` — `configure_sidecar_env`
    /// refuses any path that isn't the active publication (Spec 9 Ticket 3B).
    /// Steady state that is this uid's profile DB; pre-vault-activation it is
    /// the legacy root DB (where the VAL-012 BYOK snapshot's creds still
    /// live); in the account-switch window where the publication is another
    /// profile it is `None`. `set_active_vault` restarts the bot once the new
    /// profile DB is the publication. Returns `None` when signed out; bot/cron
    /// services must not reuse stale profile DBs across sign-out or account
    /// switches.
    /// Does NOT start or stop the service — just resolves the path.
    pub fn resolve_vault_db_path(&mut self) -> Option<String> {
        let Some(uid) = crate::commands::auth::get_firebase_uid() else {
            self.db_path = None;
            return None;
        };
        // Publication-scoped: this uid's profile DB in steady state, the
        // legacy root DB pre-vault-activation (keeps the VAL-012 BYOK snapshot
        // real — pre-migration the user's BYOK creds live there), and None in
        // the account-switch window where the publication is another profile.
        let resolved = crate::sidecar::config::launch_db_path_hint();
        if resolved.is_none() {
            eprintln!(
                "[bot-service] No launchable publication for uid={}...; launching without a caller DB path",
                &uid[..8.min(uid.len())]
            );
        }
        self.db_path = resolved.clone();
        resolved
    }

    /// The DB path this manager last resolved for a launch.
    pub fn active_db_path(&self) -> Option<&str> {
        self.db_path.as_deref()
    }

    /// Store the window reference for event emission
    pub fn set_window(&mut self, window: tauri::WebviewWindow) {
        self.window = Some(window);
    }

    /// Store the app handle for accessing managed state
    pub fn set_app_handle(&mut self, handle: tauri::AppHandle) {
        self.app_handle = Some(handle);
    }

    /// Check if the bot service process is currently running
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

    fn same_published_host(left: &PublishedBotHost, right: &PublishedBotHost) -> bool {
        Self::same_host_process(&left.control, &right.control)
            && left.stdin_tx.same_channel(&right.stdin_tx)
    }

    fn cleanup_authority_for(&mut self, control: &HostProcessControl) -> BotCleanupAuthority {
        if let Some(authority) = self
            .cleanup_authority
            .as_ref()
            .filter(|authority| authority.matches(control))
        {
            return authority.clone();
        }
        let authority = BotCleanupAuthority::new(control.clone());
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
                "bot cleanup observed owner {} instead of {}",
                status.owner().get(),
                owner.get()
            )));
        }
        match status {
            HostProcessStatus::Terminal(receipt) => Some(Ok(receipt.clone())),
            HostProcessStatus::TerminationUnconfirmed(unconfirmed) => Some(Err(format!(
                "bot host owner {} termination unconfirmed: {}",
                owner.get(),
                unconfirmed.reason()
            ))),
            HostProcessStatus::Running { .. } | HostProcessStatus::Terminating { .. } => None,
        }
    }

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
                    "bot host owner {} status watch closed before Terminal",
                    owner.get()
                ));
            }
        }
    }

    async fn drop_lease_and_confirm_cleanup(
        manager: Arc<Mutex<Self>>,
        unpublished: ManagedUnpublishedBotHost,
        control: &HostProcessControl,
    ) -> Result<HostProcessTerminalReceipt, String> {
        let cleanup = unpublished.request_cleanup();
        debug_assert!(Self::same_host_process(cleanup.control(), control));
        let receipt = cleanup.wait().await?;
        manager.lock().await.clear_exact_terminal(control);
        Ok(receipt)
    }

    /// Find bot-service.mjs strictly inside the selected runtime root.
    fn find_bot_service_path() -> Result<String, String> {
        let project_root = resolve_project_root()?;
        let path = resolve_sidecar_file(
            &project_root,
            std::path::Path::new("bot")
                .join("bot-service.mjs")
                .as_path(),
        )?;
        eprintln!("[bot-service] Entry script: {}", path.display());
        Ok(path.to_string_lossy().to_string())
    }

    async fn prepare_launch(db_path: Option<String>) -> Result<BotSpawnPlan, String> {
        load_dotenv();
        let bot_path = Self::find_bot_service_path()?;
        let auth_config = get_sdk_auth_config()
            .map_err(|error| format!("Failed to configure SDK auth: {error}"))?;
        let proxy_config = match &auth_config {
            SdkAuthConfig::Proxy {
                base_url,
                device_id,
            } => fetch_proxy_config(base_url, device_id).await,
            SdkAuthConfig::DirectApi { .. } => None,
        };

        let node_bin = resolve_node_binary()?;
        let mut command = Command::new(&node_bin);
        command.arg(&bot_path);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let launch_view = configure_sidecar_env(
            &mut command,
            HostLaunchRole::Bot {
                project_dir: resolve_project_root()?,
                vault_root: get_orion_home_from_env(),
            },
            &auth_config,
            proxy_config.as_ref(),
            db_path.as_deref(),
        )?;

        Ok(BotSpawnPlan {
            command,
            process_generation: launch_view.generation,
            birth: launch_view.birth,
        })
    }

    /// The production entry point requires an Arc so readiness cancellation,
    /// EOF, shutdown, and the singleton watchdog share one lifecycle state.
    #[cfg(test)]
    pub async fn start(&mut self) -> Result<(), String> {
        self.clear_terminal_slot();
        if self.host_process.is_some() {
            eprintln!("[bot-service] Already occupied, skipping direct test start");
            return Ok(());
        }
        Err("direct bot start is test-only; use start_with_watchdog".to_string())
    }

    async fn prepare_managed_start(
        manager: Arc<Mutex<Self>>,
    ) -> Result<Option<PreparedBotHost>, String> {
        let (reservation, db_path) = {
            let mut state = manager.lock().await;
            let Some(reservation) = state.reserve_start() else {
                return Ok(None);
            };
            let db_path = state.resolve_vault_db_path();
            (reservation, db_path)
        };

        let prepared = Self::prepare_launch(db_path).await?;
        let process_generation = prepared.process_generation;
        let birth = prepared.birth;
        let owner = HostProcessOwner::new(process_generation)
            .map_err(|error| format!("Invalid bot host generation: {error}"))?;

        let (mut unpublished, control, window, pending_requests) = {
            let mut state = manager.lock().await;
            if !state.start_reservation_is_current(reservation) {
                return Err("bot start was superseded before spawn".to_string());
            }
            if state.host_process.is_some() {
                return Err("bot start reservation lost to an occupied slot".to_string());
            }

            let raw_unpublished = spawn_supervised(prepared.command, owner)
                .map_err(|error| format!("Failed to spawn supervised bot service: {error}"))?;
            let control = raw_unpublished.control();
            let cleanup = BotCleanupAuthority::new(control.clone());
            let unpublished = ManagedUnpublishedBotHost::new(raw_unpublished, cleanup.clone());
            state.host_process = Some(control.clone());
            state.stdin_tx = None;
            state.runtime_handoff = None;
            state.cleanup_authority = Some(cleanup);
            state.host_change_notify.notify_one();
            (
                unpublished,
                control,
                state.window.clone(),
                state.pending_requests.clone(),
            )
        };

        let stdin = unpublished
            .stdio_mut()
            .take_stdin()
            .expect("supervised bot host must publish stdin exactly once");
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervised bot host must publish stdout exactly once");
        let stderr = unpublished
            .stdio_mut()
            .take_stderr()
            .expect("supervised bot host must publish stderr exactly once");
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
            pending_requests,
            birth,
            startup_tx,
            activation_request_rx,
            activation_result_tx,
            handoff_rx,
            Some(BotRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            }),
        ));
        tokio::spawn(Self::stderr_reader(stderr, process_generation));

        let startup_failure =
            match tokio::time::timeout(std::time::Duration::from_secs(10), startup_rx).await {
                Ok(Ok(Ok(()))) => None,
                Ok(Ok(Err(error))) => Some(format!("bot host birth attestation failed: {error:?}")),
                Ok(Err(_)) => Some("bot stdout closed before exact Ready".to_string()),
                Err(_) => Some("bot readiness timed out after 10 seconds".to_string()),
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
                let (_stdio, superseded_control) = unpublished.publish().into_parts();
                debug_assert!(Self::same_host_process(&superseded_control, &control));
                return Err(format!(
                    "{error}; bot start was superseded during readiness"
                ));
            }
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

        Ok(Some(PreparedBotHost {
            reservation,
            owner,
            unpublished,
            control,
            stdin_tx,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
        }))
    }

    pub(crate) async fn prepare_for_activation(
        manager: Arc<Mutex<Self>>,
    ) -> Result<PreparedBotHost, String> {
        Self::prepare_managed_start(manager)
            .await?
            .ok_or_else(|| "bot activation preparation found an occupied host slot".to_string())
    }

    async fn dispose_prepared_host(
        manager: Arc<Mutex<Self>>,
        reservation: u64,
        unpublished: ManagedUnpublishedBotHost,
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
        prepared: PreparedBotHost,
    ) -> Result<HostProcessTerminalReceipt, String> {
        let PreparedBotHost {
            reservation,
            unpublished,
            control,
            ..
        } = prepared;
        Self::dispose_prepared_host(manager, reservation, unpublished, &control).await
    }

    async fn finish_managed_start(
        manager: Arc<Mutex<Self>>,
        prepared: PreparedBotHost,
    ) -> Result<Option<PublishedBotHost>, String> {
        let PreparedBotHost {
            reservation,
            owner,
            unpublished,
            control,
            stdin_tx,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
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
                Ok(_) => Err("bot start was superseded before activation".to_string()),
                Err(cleanup) => Err(format!(
                    "bot start was superseded before activation; exact child termination was not confirmed: {cleanup}"
                )),
            };
        }

        let activation = HostActivationRequest::new(owner.get());
        let activation_command = activation.command_json();
        let activation_failure = if activation_request_tx.send(activation).is_err() {
            Some("bot activation reader closed before expectation registration".to_string())
        } else if stdin_tx.send(activation_command).await.is_err() {
            Some("bot candidate stdin closed before activation command".to_string())
        } else {
            match tokio::time::timeout(std::time::Duration::from_secs(10), activation_result_rx)
                .await
            {
                Ok(Ok(Ok(()))) => None,
                Ok(Ok(Err(error))) => Some(format!("bot host activation failed: {error:?}")),
                Ok(Err(_)) => Some("bot stdout closed before activation ack".to_string()),
                Err(_) => Some("bot activation timed out after 10 seconds".to_string()),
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
            } else if !state.publish_ready_host_now(owner, control.clone(), stdin_tx.clone())? {
                ManagedPublicationFailure::Rejected
            } else {
                let published = PublishedBotHost {
                    control: control.clone(),
                    stdin_tx: stdin_tx.clone(),
                };
                let (_stdio, published_control) = unpublished
                    .take()
                    .expect("activated bot lease must be armed until publication")
                    .publish()
                    .into_parts();
                debug_assert!(Self::same_host_process(&published_control, &control));
                state.runtime_handoff = Some(published.clone());
                state.arm_watchdog_locked(manager.clone());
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
                "bot start was superseded before publication".to_string()
            }
            ManagedPublicationFailure::Rejected => {
                "bot activated publication was rejected".to_string()
            }
            ManagedPublicationFailure::HandoffFailed => {
                "bot publication handoff failed".to_string()
            }
        };
        let cleanup = if matches!(failure, ManagedPublicationFailure::HandoffFailed) {
            Self::dispose_published_host(manager, &control).await
        } else {
            Self::dispose_prepared_host(
                manager,
                reservation,
                unpublished.expect("rejected bot publication must retain its armed lease"),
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
        prepared: PreparedBotHost,
    ) -> Result<(), String> {
        Self::finish_managed_start(manager, prepared).await?;
        Ok(())
    }

    async fn start_managed(manager: Arc<Mutex<Self>>) -> Result<Option<PublishedBotHost>, String> {
        let Some(ready) = Self::prepare_managed_start(manager.clone()).await? else {
            Self::ensure_watchdog(manager).await;
            return Ok(None);
        };
        Self::finish_managed_start(manager, ready).await
    }

    async fn restart_managed_under_watchdog(
        manager: Arc<Mutex<Self>>,
    ) -> Result<Option<PublishedBotHost>, String> {
        let Some(ready) = Self::prepare_managed_start(manager.clone()).await? else {
            return Ok(None);
        };
        Self::finish_managed_start(manager, ready).await
    }

    pub async fn start_with_watchdog(manager: Arc<Mutex<Self>>) -> Result<(), String> {
        Self::start_managed(manager).await?;
        Ok(())
    }

    fn arm_watchdog_locked(&mut self, manager: Arc<Mutex<Self>>) {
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
            Self::watchdog_loop(manager).await;
        });
        self.watchdog_handle = Some(handle);
    }

    async fn ensure_watchdog(manager: Arc<Mutex<Self>>) {
        let mut state = manager.lock().await;
        state.arm_watchdog_locked(manager.clone());
    }

    async fn schedule_stability_reset(
        manager: Arc<Mutex<Self>>,
        published: PublishedBotHost,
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
                eprintln!("[bot-service] Watchdog: stable for 60s, reset restart count");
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
        expected: &PublishedBotHost,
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

    async fn watchdog_loop(manager: Arc<Mutex<Self>>) {
        let (shutdown_notify, host_change_notify) = {
            let state = manager.lock().await;
            (
                state.shutdown_notify.clone(),
                state.host_change_notify.clone(),
            )
        };

        loop {
            let Some(current_control) = ({
                manager
                    .lock()
                    .await
                    .runtime_handoff
                    .as_ref()
                    .map(|published| published.control.clone())
            }) else {
                if manager.lock().await.intentional_shutdown {
                    eprintln!("[bot-service] Watchdog: intentional shutdown, exiting");
                    return;
                }
                eprintln!("[bot-service] Watchdog: waiting for the next host generation");
                tokio::select! {
                    _ = host_change_notify.notified() => continue,
                    _ = shutdown_notify.notified() => {
                        if manager.lock().await.intentional_shutdown {
                            eprintln!("[bot-service] Watchdog: intentional shutdown, exiting");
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
                            eprintln!("[bot-service] Watchdog: status watch closed, exiting");
                            return;
                        }
                        status = status_watch.borrow_and_update().clone();
                    }
                    _ = shutdown_notify.notified() => {
                        if manager.lock().await.intentional_shutdown {
                            eprintln!("[bot-service] Watchdog: intentional shutdown, exiting");
                            return;
                        }
                        continue;
                    }
                }
            }

            let observed_terminal = matches!(&status, HostProcessStatus::Terminal(_));
            let exact_current_terminal = matches!(
                &status,
                HostProcessStatus::Terminal(receipt) if receipt.owner() == current_owner
            );
            let (initial_backoff, window_for_fail) = {
                let mut state = manager.lock().await;
                let exact_handoff = state.runtime_handoff.as_ref().is_some_and(|published| {
                    Self::same_host_process(&published.control, &current_control)
                });
                if let Err(error) =
                    state.observe_watchdog_status_from(&current_control, status, exact_handoff)
                {
                    eprintln!("[bot-service] Watchdog: status observation failed: {error}");
                    return;
                }
                if state.intentional_shutdown {
                    return;
                }
                if !exact_current_terminal || !exact_handoff {
                    (None, None)
                } else if let Some(backoff) = Self::restart_backoff(state.restart_count) {
                    eprintln!(
                        "[bot-service] Watchdog: restart attempt {}/{} in {}s",
                        state.restart_count, MAX_RESTARTS, backoff
                    );
                    (Some(backoff), None)
                } else {
                    (None, state.window.clone())
                }
            };

            let Some(backoff_secs) = initial_backoff else {
                if !exact_current_terminal {
                    if observed_terminal {
                        eprintln!(
                            "[bot-service] Watchdog: terminal owner mismatch, exiting fenced"
                        );
                        return;
                    }
                    continue;
                }
                if let Some(ref window) = window_for_fail {
                    let _ = window.emit(
                        "orion://bot/update",
                        &serde_json::json!({
                            "type": "botServiceFailed",
                            "reason": format!("Exceeded {} restart attempts", MAX_RESTARTS),
                        }),
                    );
                }
                continue;
            };

            let manager_for_launch = manager.clone();
            let outcome = Self::run_restart_episode(
                manager.clone(),
                shutdown_notify.clone(),
                backoff_secs,
                move || {
                    let manager = manager_for_launch.clone();
                    async move { Self::restart_managed_under_watchdog(manager).await }
                },
                |seconds| tokio::time::sleep(std::time::Duration::from_secs(seconds)),
            )
            .await;
            match outcome {
                RestartEpisodeOutcome::Restarted(published) => {
                    let (window, restart_count) = {
                        let state = manager.lock().await;
                        (state.window.clone(), state.restart_count)
                    };
                    if let Some(ref window) = window {
                        let _ = window.emit(
                            "orion://bot/update",
                            &serde_json::json!({
                                "type": "botServiceRestarted",
                                "restartCount": restart_count,
                            }),
                        );
                    }
                    Self::schedule_stability_reset(manager.clone(), published, restart_count).await;
                }
                RestartEpisodeOutcome::Occupied => {}
                RestartEpisodeOutcome::Exhausted(window) => {
                    if let Some(ref window) = window {
                        let _ = window.emit(
                            "orion://bot/update",
                            &serde_json::json!({
                                "type": "botServiceFailed",
                                "reason": format!("Exceeded {} restart attempts", MAX_RESTARTS),
                            }),
                        );
                    }
                }
                RestartEpisodeOutcome::Shutdown => return,
            }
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
        LaunchFuture: std::future::Future<Output = Result<Option<PublishedBotHost>, String>>,
        Delay: FnMut(u64) -> DelayFuture,
        DelayFuture: std::future::Future<Output = ()>,
    {
        loop {
            tokio::select! {
                _ = delay(backoff_secs) => {}
                _ = shutdown_notify.notified() => {
                    if manager.lock().await.intentional_shutdown {
                        return RestartEpisodeOutcome::Shutdown;
                    }
                    continue;
                }
            }
            if manager.lock().await.intentional_shutdown {
                return RestartEpisodeOutcome::Shutdown;
            }

            match launch().await {
                Ok(Some(published)) => return RestartEpisodeOutcome::Restarted(published),
                Ok(None) => return RestartEpisodeOutcome::Occupied,
                Err(error) => {
                    eprintln!("[bot-service] Watchdog: restart failed: {error}");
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
                        return RestartEpisodeOutcome::Shutdown;
                    }
                    let Some(next_backoff) = next_backoff else {
                        return RestartEpisodeOutcome::Exhausted(window_for_fail);
                    };
                    backoff_secs = next_backoff;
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

    fn publish_ready_host_now(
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

    fn observe_watchdog_status_from(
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
        if matches!(status, HostProcessStatus::Terminal(_)) {
            self.host_process = None;
            self.stdin_tx = None;
            self.runtime_handoff = None;
            self.cleanup_authority = None;
            if count_restart && !self.intentional_shutdown {
                self.restart_count = self.restart_count.saturating_add(1);
            }
        }
        Ok(())
    }

    #[cfg(test)]
    async fn publish_ready_host(
        &mut self,
        owner: HostProcessOwner,
        control: HostProcessControl,
        stdin_tx: mpsc::Sender<String>,
    ) -> Result<bool, String> {
        self.publish_ready_host_now(owner, control, stdin_tx)
    }

    #[cfg(test)]
    async fn observe_watchdog_status(&mut self, status: HostProcessStatus) -> Result<(), String> {
        let Some(source) = self.host_process.clone() else {
            return Ok(());
        };
        if source.owner() != status.owner() {
            return Ok(());
        }
        self.observe_watchdog_status_from(&source, status, true)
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

    /// Send a JSON command to the bot service via stdin
    pub async fn send_command(&self, command: serde_json::Value) -> Result<(), String> {
        let tx = self
            .stdin_tx
            .as_ref()
            .ok_or_else(|| "Bot service not running".to_string())?;

        let json = serde_json::to_string(&command)
            .map_err(|e| format!("Failed to serialize command: {}", e))?;

        // Non-awaiting enqueue: callers hold the BotServiceManager mutex, so
        // awaiting bounded capacity here would let one wedged child stdin pin
        // that mutex against supervisor restart and shutdown.
        tx.try_send(json)
            .map_err(|e| format!("Failed to send command to bot service: {}", e))?;

        Ok(())
    }

    /// Send a mutation and require an exact Node persistence acknowledgement.
    /// Older peers that only accept pipe writes time out with typed unavailable;
    /// a successful channel send is never treated as mutation success.
    pub async fn send_command_and_wait(
        &self,
        mut command: serde_json::Value,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, String> {
        static NEXT_REQUEST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let request_id = format!(
            "bot-rust-{}",
            NEXT_REQUEST.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        );
        command
            .as_object_mut()
            .ok_or_else(|| "bot command must be an object".to_string())?
            .insert(
                "requestId".to_string(),
                serde_json::Value::String(request_id.clone()),
            );
        let (sender, receiver) = tokio::sync::oneshot::channel();
        self.pending_requests
            .lock()
            .map_err(|_| "bot acknowledgement registry poisoned".to_string())?
            .insert(request_id.clone(), sender);
        if let Err(error) = self.send_command(command).await {
            self.pending_requests
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .remove(&request_id);
            return Err(error);
        }
        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(response))
                if response.get("ok").and_then(|value| value.as_bool()) == Some(true) =>
            {
                Ok(response)
            }
            Ok(Ok(response)) => Err(response
                .get("error")
                .and_then(|value| value.as_str())
                .unwrap_or("bot mutation acknowledgement rejected")
                .to_string()),
            Ok(Err(_)) => Err("bot mutation acknowledgement channel closed".to_string()),
            Err(_) => {
                self.pending_requests
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(&request_id);
                Err("bot mutation acknowledgement unavailable after 10 seconds".to_string())
            }
        }
    }

    /// Shutdown the bot service process
    pub async fn shutdown(&mut self) -> Result<(), String> {
        let cleanup = self.begin_shutdown();
        let Some(cleanup) = cleanup else {
            eprintln!("[bot-service] Shutdown complete");
            return Ok(());
        };
        let control = cleanup.control().clone();
        let termination = cleanup.wait().await;
        self.finish_shutdown(&control, termination)?;
        eprintln!("[bot-service] Shutdown complete");
        Ok(())
    }

    pub async fn shutdown_managed(manager: Arc<Mutex<Self>>) -> Result<(), String> {
        let cleanup = manager.lock().await.begin_shutdown();
        let Some(cleanup) = cleanup else {
            eprintln!("[bot-service] Shutdown complete");
            return Ok(());
        };
        let control = cleanup.control().clone();
        let termination = cleanup.wait().await;
        let result = manager.lock().await.finish_shutdown(&control, termination);
        if result.is_ok() {
            eprintln!("[bot-service] Shutdown complete");
        }
        result
    }

    fn begin_shutdown(&mut self) -> Option<BotCleanupAttempt> {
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
        self.pending_requests
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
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
                    .is_some_and(|current| Self::same_host_process(current, control))
                {
                    self.host_process = None;
                    self.cleanup_authority = None;
                }
                eprintln!("[bot-service] Process terminated");
            }
            Ok(receipt) => {
                return Err(format!(
                    "bot cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                ));
            }
            Err(error) => return Err(error),
        }
        Ok(())
    }

    /// Task that writes commands to the bot service stdin
    async fn stdin_writer(mut stdin: tokio::process::ChildStdin, mut rx: mpsc::Receiver<String>) {
        while let Some(command) = rx.recv().await {
            let line = format!("{}\n", command);
            if let Err(e) = stdin.write_all(line.as_bytes()).await {
                eprintln!("[bot-service] Failed to write to stdin: {}", e);
                break;
            }
            if let Err(e) = stdin.flush().await {
                eprintln!("[bot-service] Failed to flush stdin: {}", e);
                break;
            }
        }
        eprintln!("[bot-service] stdin writer shutting down");
    }

    /// Reset the restart count. Called before intentional restarts (auth change)
    /// to distinguish from crash-recovery restarts.
    pub fn reset_restart_count(&mut self) {
        self.restart_count = 0;
    }

    /// A2.2: a post-handoff lifecycle violation ends this generation's read
    /// authority. For the exact current published generation the shared EOF
    /// machinery revokes write authority and terminates it through the
    /// cleanup authority; a stale source keeps main's hands-off contract
    /// (its replacement teardown already owns its cleanup).
    async fn handle_runtime_lifetime_violation(
        lifetime: BotRuntimeLifetime,
        line_len: usize,
        error: HostRuntimeLifetimeError,
    ) {
        eprintln!(
            "[bot-service] child diagnostic: role=bot generation={} event=runtime_lifetime_violation kind={} bytes={}",
            lifetime.control.owner().get(),
            error.as_str(),
            line_len
        );
        Self::handle_runtime_eof(lifetime).await;
    }

    async fn handle_runtime_eof(lifetime: BotRuntimeLifetime) {
        let source = lifetime.control;
        let source_identity = PublishedBotHost {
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
                if let Some(handle) = manager.stability_reset_handle.take() {
                    handle.abort();
                }
                manager
                    .pending_requests
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clear();
                Some(manager.cleanup_authority_for(&source).request_cleanup())
            }
        };

        let Some(cleanup) = cleanup else {
            return;
        };
        let owner = source.owner();
        match cleanup.wait().await {
            Ok(receipt) if receipt.owner() == owner => eprintln!(
                "[bot-service] EOF cleanup reached Terminal for owner {}",
                receipt.owner().get()
            ),
            Ok(receipt) => eprintln!(
                "[bot-service] EOF cleanup returned owner {} instead of {}",
                receipt.owner().get(),
                owner.get()
            ),
            Err(error) => eprintln!(
                "[bot-service] EOF cleanup for owner {} was not confirmed: {}",
                owner.get(),
                error
            ),
        }
    }

    /// Task that reads events from the bot service stdout.
    /// Each line is parsed as JSON and emitted to the frontend via "orion://bot/update".
    /// Unlike the cron service, no special event routing is needed — all events
    /// are forwarded directly to the frontend.
    async fn stdout_reader<R>(
        stdout: R,
        window: Option<tauri::WebviewWindow>,
        pending_requests: Arc<
            StdMutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>,
        >,
        birth: super::config::HostBirthSnapshotV1,
        startup_tx: tokio::sync::oneshot::Sender<Result<(), HostProtocolError>>,
        activation_request_rx: tokio::sync::oneshot::Receiver<HostActivationRequest>,
        activation_result_tx: tokio::sync::oneshot::Sender<Result<(), HostProtocolError>>,
        handoff_rx: tokio::sync::oneshot::Receiver<()>,
        runtime_lifetime: Option<BotRuntimeLifetime>,
    ) where
        R: AsyncRead + Unpin,
    {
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
                "[bot-service] child diagnostic: role=bot generation={} event=startup_rejected",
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
            let runtime_event = match runtime_validator.accept_json::<BotRuntimeEvent>(&line) {
                Ok(event) => event,
                Err(error) => {
                    if let Some(lifetime) = runtime_lifetime.take() {
                        runtime_cleanup_started = true;
                        Self::handle_runtime_lifetime_violation(lifetime, line.len(), error).await;
                    } else {
                        eprintln!(
                            "[bot-service] child diagnostic: role=bot generation={} event=runtime_lifetime_violation kind={} bytes={}",
                            process_generation,
                            error.as_str(),
                            line.len()
                        );
                    }
                    break;
                }
            };
            if matches!(runtime_event, BotRuntimeEvent::Unknown) {
                eprintln!(
                    "[bot-service] child diagnostic: role=bot generation={} event=unknown_event_ignored bytes={}",
                    process_generation,
                    line.len()
                );
                continue;
            }
            // The typed validator already parsed this exact JSON line. Parse it
            // a second time only to preserve the unchanged raw payload exposed
            // by existing response and frontend routes.
            let event: serde_json::Value = serde_json::from_str(&line)
                .expect("typed bot runtime validation parsed the same JSON line");
            eprintln!(
                "[bot-service] child diagnostic: role=bot generation={} event=runtime bytes={}",
                process_generation,
                line.len()
            );

            if let Some(request_id) = runtime_event.correlation_request_id() {
                if let Some(sender) = pending_requests
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .remove(request_id)
                {
                    let _ = sender.send(event.clone());
                    continue;
                }
            }

            // Forward all events to frontend
            if let Some(ref win) = window {
                if win.emit("orion://bot/update", &event).is_err() {
                    eprintln!("[bot-service] event=runtime_emit_error");
                }
            } else {
                eprintln!("[bot-service] event=runtime_window_unavailable");
            }
        }

        eprintln!("[bot-service] stdout reader shutting down");
        if !runtime_cleanup_started {
            if let Some(lifetime) = runtime_lifetime {
                Self::handle_runtime_eof(lifetime).await;
            }
        }
    }

    /// Task that reads stderr from the bot service (for logging)
    async fn stderr_reader<R>(stderr: R, process_generation: u64)
    where
        R: AsyncRead + Unpin,
    {
        let reader = BufReader::new(stderr);
        let mut lines = reader.lines();

        while let Ok(Some(line)) = lines.next_line().await {
            eprintln!(
                "[bot-service] child diagnostic: {}",
                sanitized_host_stderr_metadata(
                    super::config::HostProtocolRole::Bot,
                    process_generation,
                    line.len(),
                )
            );
        }
    }
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn bot_reader_rejects_loose_ready_then_accepts_exact_birth_at_handoff() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let birth = test_host_birth(HostProtocolRole::Bot, 61);
        let (mut loose_input, loose_output) = tokio::io::duplex(1024);
        loose_input
            .write_all(b"{\"type\":\"botServiceStatus\",\"running\":true}\n")
            .await
            .unwrap();
        drop(loose_input);
        let (loose_startup_tx, loose_startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (_loose_activation_tx, loose_activation_rx) = tokio::sync::oneshot::channel();
        let (loose_activation_result_tx, _loose_activation_result_rx) =
            tokio::sync::oneshot::channel();
        let (loose_handoff_tx, loose_handoff_rx) = tokio::sync::oneshot::channel();
        let loose_reader = tokio::spawn(BotServiceManager::stdout_reader(
            loose_output,
            None,
            Arc::new(StdMutex::new(HashMap::new())),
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
                .expect("loose bot startup deadlock guard")
                .expect("loose bot startup rendezvous"),
            Err(HostProtocolError::MalformedEvent)
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), loose_reader)
            .await
            .expect("bot rejected reader shutdown deadlock guard")
            .unwrap();
        assert!(loose_handoff_tx.send(()).is_err());

        let birth = test_host_birth(HostProtocolRole::Bot, 62);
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
                format!(
                    "{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"botServiceStatus\",\"running\":true}}\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        drop(exact_input);
        let (exact_startup_tx, exact_startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (exact_activation_tx, exact_activation_rx) = tokio::sync::oneshot::channel();
        let (exact_activation_result_tx, exact_activation_result_rx) =
            tokio::sync::oneshot::channel();
        let (exact_handoff_tx, exact_handoff_rx) = tokio::sync::oneshot::channel();
        let exact_reader = tokio::spawn(BotServiceManager::stdout_reader(
            exact_output,
            None,
            Arc::new(StdMutex::new(HashMap::new())),
            birth,
            exact_startup_tx,
            exact_activation_rx,
            exact_activation_result_tx,
            exact_handoff_rx,
            None,
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), exact_startup_rx)
            .await
            .expect("exact bot startup deadlock guard")
            .expect("exact bot startup rendezvous")
            .expect("exact bot birth accepted");
        assert!(!exact_reader.is_finished());

        exact_activation_tx
            .send(activation)
            .expect("register bot activation expectation");
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            exact_activation_result_rx,
        )
        .await
        .expect("exact bot activation deadlock guard")
        .expect("exact bot activation rendezvous")
        .expect("exact bot activation accepted");
        assert!(!exact_reader.is_finished());

        exact_handoff_tx.send(()).expect("bot publication ack");
        tokio::time::timeout(std::time::Duration::from_secs(1), exact_reader)
            .await
            .expect("bot post-handoff reader deadlock guard")
            .unwrap();
    }

    // =========================================================================
    // Construction and Initial State
    // =========================================================================

    #[test]
    fn test_new_creates_with_no_host_process() {
        let manager = BotServiceManager::new();
        assert!(manager.host_process.is_none());
    }

    #[test]
    fn test_new_creates_with_no_stdin_tx() {
        let manager = BotServiceManager::new();
        assert!(manager.stdin_tx.is_none());
    }

    #[test]
    fn test_new_creates_with_no_window() {
        let manager = BotServiceManager::new();
        assert!(manager.window.is_none());
    }

    #[test]
    fn test_new_creates_with_zero_restart_count() {
        let manager = BotServiceManager::new();
        assert_eq!(manager.restart_count, 0);
    }

    #[test]
    fn test_new_creates_with_no_db_path() {
        // VALIDATE fix M1 (VAL-012): a fresh manager has no cached vault DB
        // path until resolve_vault_db_path() runs at first start().
        let manager = BotServiceManager::new();
        assert!(manager.db_path.is_none());
    }

    #[test]
    fn test_is_running_false_when_no_host_process() {
        let manager = BotServiceManager::new();
        assert!(!manager.is_running());
    }

    // =========================================================================
    // resolve_vault_db_path (VALIDATE fix M1 — VAL-012)
    // =========================================================================

    #[test]
    fn test_resolve_vault_db_path_none_when_signed_out_and_uncached() {
        // No Firebase UID set and no previously-cached path => None.
        // A signed-out bot legitimately has no vault to read credentials from.
        // (auth::get_firebase_uid() returns None when no auth has been set in
        // this test process — the Mutex starts empty.)
        let mut manager = BotServiceManager::new();
        // Pure path-resolution unit: when signed out with no cache, returns None.
        assert_eq!(manager.resolve_vault_db_path(), None);
    }

    #[test]
    fn test_resolve_vault_db_path_clears_cached_path_when_signed_out() {
        // When signed out (no UID), stale profile DB paths must not be reused.
        // This keeps background services from crossing account boundaries.
        let mut manager = BotServiceManager::new();
        let cached = "/tmp/orion-test/profiles/test-uid/orion.db".to_string();
        manager.db_path = Some(cached);
        assert_eq!(manager.resolve_vault_db_path(), None);
        assert_eq!(manager.db_path, None);
    }

    // =========================================================================
    // Constants
    // =========================================================================

    #[test]
    fn test_restart_backoff_has_three_entries() {
        assert_eq!(RESTART_BACKOFF_SECS.len(), 3);
    }

    #[test]
    fn test_restart_backoff_is_5_15_30() {
        assert_eq!(RESTART_BACKOFF_SECS, [5, 15, 30]);
    }

    #[test]
    fn test_max_restarts_is_3() {
        assert_eq!(MAX_RESTARTS, 3);
    }

    // =========================================================================
    // send_command (without running process)
    // =========================================================================

    #[tokio::test]
    async fn test_send_command_fails_when_not_running() {
        let manager = BotServiceManager::new();
        let cmd = serde_json::json!({"type": "status"});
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
        let mut manager = BotServiceManager::new();
        manager.stdin_tx = Some(tx);

        let cmd = serde_json::json!({"type": "status"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_ok());

        // Verify the serialized JSON was sent to the channel
        let received = rx.recv().await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&received).unwrap();
        assert_eq!(parsed["type"], "status");
    }

    #[tokio::test]
    async fn test_send_command_shutdown_serializes_correctly() {
        let (tx, mut rx) = mpsc::channel::<String>(10);
        let mut manager = BotServiceManager::new();
        manager.stdin_tx = Some(tx);

        let cmd = serde_json::json!({"type": "shutdown"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_ok());

        let received = rx.recv().await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&received).unwrap();
        assert_eq!(parsed["type"], "shutdown");
    }

    #[tokio::test]
    async fn test_send_command_configure_includes_platform() {
        let (tx, mut rx) = mpsc::channel::<String>(10);
        let mut manager = BotServiceManager::new();
        manager.stdin_tx = Some(tx);

        let cmd = serde_json::json!({"type": "configure", "platform": "telegram"});
        let result = manager.send_command(cmd).await;
        assert!(result.is_ok());

        let received = rx.recv().await.unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&received).unwrap();
        assert_eq!(parsed["type"], "configure");
        assert_eq!(parsed["platform"], "telegram");
    }

    #[tokio::test]
    async fn test_send_command_fails_when_channel_closed() {
        let (tx, rx) = mpsc::channel::<String>(10);
        let mut manager = BotServiceManager::new();
        manager.stdin_tx = Some(tx);

        // Drop receiver to close the channel
        drop(rx);

        let cmd = serde_json::json!({"type": "status"});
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
        let mut manager = BotServiceManager::new();
        manager.stdin_tx = Some(tx);

        manager.shutdown().await.unwrap();
        assert!(manager.stdin_tx.is_none());
    }

    #[tokio::test]
    async fn test_shutdown_keeps_empty_control_slot() {
        let mut manager = BotServiceManager::new();

        manager.shutdown().await.unwrap();
        assert!(manager.host_process.is_none());
    }

    #[tokio::test]
    async fn test_shutdown_sets_intentional_flag() {
        let mut manager = BotServiceManager::new();
        assert!(!manager.intentional_shutdown);
        manager.shutdown().await.unwrap();
        assert!(manager.intentional_shutdown);
    }

    // =========================================================================
    // reset_restart_count
    // =========================================================================

    #[test]
    fn test_reset_restart_count() {
        let mut manager = BotServiceManager::new();
        manager.restart_count = 3;
        manager.reset_restart_count();
        assert_eq!(manager.restart_count, 0);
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
        manager: &BotServiceManager,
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
    fn bot_stores_cloneable_control_instead_of_raw_child() {
        let BotServiceManager {
            host_process,
            stdin_tx,
            window,
            restart_count,
            intentional_shutdown,
            lifecycle_epoch,
            runtime_handoff,
            cleanup_authority,
            shutdown_notify,
            host_change_notify,
            stability_reset_handle,
            watchdog_handle,
            app_handle,
            db_path,
            pending_requests,
        } = BotServiceManager::new();
        assert_control_slot(&host_process);
        drop((
            stdin_tx,
            window,
            restart_count,
            intentional_shutdown,
            lifecycle_epoch,
            runtime_handoff,
            cleanup_authority,
            shutdown_notify,
            host_change_notify,
            stability_reset_handle,
            watchdog_handle,
            app_handle,
            db_path,
            pending_requests,
        ));
    }

    #[tokio::test]
    async fn bot_shutdown_propagates_unconfirmed_and_retains_current_generation_state() {
        let owner = HostProcessOwner::new(8_201).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut status = control.terminal_watch();
        let (sender, mut receiver) = mpsc::channel(1);
        let mut manager = BotServiceManager::new();
        manager.host_process = Some(control.clone());
        manager.stdin_tx = Some(sender);
        manager.restart_count = 2;
        manager.db_path = Some("current-bot.db".to_string());

        let (shutdown, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                manager.shutdown(),
                os_driver.answer_unconfirmed_after_request(
                    "bot injected termination failure",
                    || {
                        let graceful: serde_json::Value = serde_json::from_str(
                            &receiver.try_recv().expect(
                                "bot shutdown must enqueue one graceful command before requesting termination",
                            ),
                        )
                        .expect("bot graceful shutdown command must be JSON");
                        assert_eq!(graceful["type"], "shutdown");
                    },
                )
            )
        })
        .await
        .expect("bot unconfirmed-shutdown rendezvous exceeded two seconds");
        assert!(shutdown
            .unwrap_err()
            .contains("bot injected termination failure"));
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

        tokio::time::timeout(std::time::Duration::from_secs(1), manager.start())
            .await
            .expect("bot start birth fence did not return within one second")
            .expect("bot start must be a no-op while exact cleanup is unconfirmed");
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
        .expect("bot terminal retry rendezvous exceeded two seconds");
        retry.expect("bot terminal retry must succeed");
        wait_for_status_change(&mut status, "bot terminal retry").await;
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
            "bot shutdown retry must not enqueue a second graceful command after writes are fenced"
        );
    }

    #[tokio::test]
    async fn ready_candidates_cannot_publish_over_current_bot_generation() {
        let current_owner = HostProcessOwner::new(8_211).unwrap();
        let lower_running_owner = HostProcessOwner::new(8_210).unwrap();
        let higher_running_owner = HostProcessOwner::new(8_212).unwrap();
        let lower_unconfirmed_owner = HostProcessOwner::new(8_209).unwrap();
        let higher_unconfirmed_owner = HostProcessOwner::new(8_213).unwrap();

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
        let mut manager = BotServiceManager::new();

        assert!(tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.publish_ready_host(current_owner, current_control.clone(), current_sender),
        )
        .await
        .expect("current bot publication exceeded one second")
        .expect("current bot publication failed"));
        let restart_count = manager.restart_count;

        assert!(!tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.publish_ready_host(
                lower_running_owner,
                lower_running_control,
                lower_running_sender,
            ),
        )
        .await
        .expect("lower/Running bot candidate publication exceeded one second")
        .expect("lower/Running bot candidate publication errored"));
        assert!(!tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.publish_ready_host(
                higher_running_owner,
                higher_running_control,
                higher_running_sender,
            ),
        )
        .await
        .expect("higher/Running bot candidate publication exceeded one second")
        .expect("higher/Running bot candidate publication errored"));
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            restart_count,
            None,
            false,
        );
        current_driver.assert_no_termination_request();

        current_driver.emit_unconfirmed("current bot publication remains occupied");
        assert!(matches!(
            manager
                .host_process
                .as_ref()
                .expect("current bot control")
                .terminal_watch()
                .borrow()
                .clone(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));

        assert!(!tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.publish_ready_host(
                lower_unconfirmed_owner,
                lower_unconfirmed_control,
                lower_unconfirmed_sender,
            ),
        )
        .await
        .expect("lower/Unconfirmed bot candidate publication exceeded one second")
        .expect("lower/Unconfirmed bot candidate publication errored"));
        assert!(!tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.publish_ready_host(
                higher_unconfirmed_owner,
                higher_unconfirmed_control,
                higher_unconfirmed_sender,
            ),
        )
        .await
        .expect("higher/Unconfirmed bot candidate publication exceeded one second")
        .expect("higher/Unconfirmed bot candidate publication errored"));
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
        .expect("rejected bot candidate cleanup exceeded two seconds");
        assert_eq!(lower_running_receipt.owner(), lower_running_owner);
        assert_eq!(higher_running_receipt.owner(), higher_running_owner);
        assert_eq!(lower_unconfirmed_receipt.owner(), lower_unconfirmed_owner);
        assert_eq!(higher_unconfirmed_receipt.owner(), higher_unconfirmed_owner);
        current_driver.assert_no_termination_request();
    }

    #[tokio::test]
    async fn bot_watchdog_ignores_stale_statuses_and_mutates_only_after_exact_terminal() {
        let stale_owner = HostProcessOwner::new(8_220).unwrap();
        let current_owner = HostProcessOwner::new(8_221).unwrap();
        let (stale_lease, mut stale_driver) = test_support::controlled(stale_owner).unwrap();
        let (_stale_stdio, stale_control) = stale_lease.publish().into_parts();
        let mut stale_status = stale_control.terminal_watch();
        let (current_lease, mut current_driver) = test_support::controlled(current_owner).unwrap();
        let (_current_stdio, current_control) = current_lease.publish().into_parts();
        let mut current_status = current_control.terminal_watch();
        let (current_sender, _current_commands) = mpsc::channel(1);
        let current_sender_probe = current_sender.clone();
        let mut manager = BotServiceManager::new();
        manager.restart_count = 1;
        manager.db_path = Some("watchdog-bot.db".to_string());
        assert!(tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.publish_ready_host(current_owner, current_control.clone(), current_sender),
        )
        .await
        .expect("watchdog current publication exceeded one second")
        .expect("watchdog current publication failed"));

        for (label, status) in [
            (
                "stale bot Running",
                HostProcessStatus::Running { owner: stale_owner },
            ),
            (
                "stale bot Terminating",
                HostProcessStatus::Terminating { owner: stale_owner },
            ),
            (
                "current bot Running",
                HostProcessStatus::Running {
                    owner: current_owner,
                },
            ),
            (
                "current bot Terminating",
                HostProcessStatus::Terminating {
                    owner: current_owner,
                },
            ),
        ] {
            tokio::time::timeout(
                std::time::Duration::from_secs(1),
                manager.observe_watchdog_status(status),
            )
            .await
            .unwrap_or_else(|_| panic!("{label} observation exceeded one second"))
            .unwrap_or_else(|error| panic!("{label} observation failed: {error}"));
            assert_current_generation_state(
                &manager,
                current_owner,
                &current_sender_probe,
                1,
                Some("watchdog-bot.db"),
                false,
            );
            current_driver.assert_no_termination_request();
        }

        stale_driver.emit_unconfirmed("stale bot generation");
        wait_for_status_change(&mut stale_status, "stale bot unconfirmed").await;
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.observe_watchdog_status(stale_status.borrow().clone()),
        )
        .await
        .expect("stale bot unconfirmed observation exceeded one second")
        .expect("stale bot unconfirmed observation failed");
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            1,
            Some("watchdog-bot.db"),
            false,
        );
        current_driver.assert_no_termination_request();

        let stale_receipt = stale_driver.emit_exact_terminal().await;
        wait_for_status_change(&mut stale_status, "stale bot terminal").await;
        assert_eq!(stale_receipt.owner(), stale_owner);
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.observe_watchdog_status(stale_status.borrow().clone()),
        )
        .await
        .expect("stale bot terminal observation exceeded one second")
        .expect("stale bot terminal observation failed");
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            1,
            Some("watchdog-bot.db"),
            false,
        );
        current_driver.assert_no_termination_request();

        current_driver.emit_unconfirmed("current bot generation");
        wait_for_status_change(&mut current_status, "current bot unconfirmed").await;
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.observe_watchdog_status(current_status.borrow().clone()),
        )
        .await
        .expect("current bot unconfirmed observation exceeded one second")
        .expect("current bot unconfirmed observation failed");
        assert_current_generation_state(
            &manager,
            current_owner,
            &current_sender_probe,
            1,
            Some("watchdog-bot.db"),
            false,
        );
        current_driver.assert_no_termination_request();

        let exact_receipt = current_driver.emit_exact_terminal().await;
        wait_for_status_change(&mut current_status, "current bot terminal").await;
        assert_eq!(exact_receipt.owner(), current_owner);
        let exact_terminal = current_status.borrow().clone();
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.observe_watchdog_status(exact_terminal.clone()),
        )
        .await
        .expect("current bot terminal observation exceeded one second")
        .expect("current bot terminal observation failed");
        assert!(matches!(
            &exact_terminal,
            HostProcessStatus::Terminal(receipt) if receipt.owner() == current_owner
        ));
        assert!(manager.host_process.is_none());
        assert!(manager.stdin_tx.is_none());
        assert_eq!(manager.restart_count, 2);
        assert_eq!(manager.db_path.as_deref(), Some("watchdog-bot.db"));
        assert!(!manager.intentional_shutdown);
        current_driver.assert_no_termination_request();

        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            manager.observe_watchdog_status(exact_terminal),
        )
        .await
        .expect("duplicate bot terminal observation exceeded one second")
        .expect("duplicate bot terminal observation failed");
        assert!(manager.host_process.is_none());
        assert!(manager.stdin_tx.is_none());
        assert_eq!(manager.restart_count, 2);
        assert_eq!(manager.db_path.as_deref(), Some("watchdog-bot.db"));
        assert!(!manager.intentional_shutdown);
        current_driver.assert_no_termination_request();
    }

    #[tokio::test]
    async fn restart_episode_attempts_exactly_five_fifteen_thirty_then_exhausts() {
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        manager.lock().await.restart_count = 1;
        let delays = Arc::new(StdMutex::new(Vec::new()));
        let launch_calls = Arc::new(StdMutex::new(0_u32));
        let delays_for_test = delays.clone();
        let launch_calls_for_test = launch_calls.clone();

        let outcome = BotServiceManager::run_restart_episode(
            manager.clone(),
            Arc::new(Notify::new()),
            5,
            move || {
                *launch_calls_for_test
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) += 1;
                std::future::ready(Err::<Option<PublishedBotHost>, String>(
                    "injected bot restart launch failure".to_string(),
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
            vec![5, 15, 30]
        );
        assert_eq!(manager.lock().await.restart_count, 4);
    }

    #[tokio::test]
    async fn bot_activation_keeps_candidate_private_until_exact_ack_then_arms_watchdog() {
        let owner = HostProcessOwner::new(8_229).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let (sender, mut commands) = mpsc::channel(1);
        let (activation_request_tx, activation_request_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, _handoff_rx) = tokio::sync::oneshot::channel();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        let (reservation, cleanup) = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            let cleanup = BotCleanupAuthority::new(control.clone());
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(cleanup.clone());
            (reservation, cleanup)
        };
        let prepared = PreparedBotHost {
            reservation,
            owner,
            unpublished: ManagedUnpublishedBotHost::new(lease, cleanup),
            control: control.clone(),
            stdin_tx: sender,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
        };

        let activation = tokio::spawn(BotServiceManager::activate_prepared(
            manager.clone(),
            prepared,
        ));
        let expectation = activation_request_rx
            .await
            .expect("bot activation expectation");
        let command = commands.recv().await.expect("bot activation command");
        assert_eq!(command, expectation.command_json());
        let command: serde_json::Value = serde_json::from_str(&command).unwrap();
        let object = command.as_object().expect("bot activation object");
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
            .expect("bot exact activation ack");
        activation
            .await
            .expect("bot activation task")
            .expect("bot activation succeeds");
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
            BotServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal(),
        );
        shutdown.expect("activated bot cleanup");
        assert_eq!(receipt.owner(), owner);
    }

    #[tokio::test]
    async fn cancelled_ready_publication_keeps_cleanup_armed_until_terminal() {
        let owner = HostProcessOwner::new(8_230).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let (sender, _commands) = mpsc::channel(1);
        let (activation_request_tx, _activation_request_rx) = tokio::sync::oneshot::channel();
        let (_activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, _handoff_rx) = tokio::sync::oneshot::channel();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        let reservation = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            let cleanup = BotCleanupAuthority::new(control.clone());
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(cleanup);
            reservation
        };
        let cleanup = manager
            .lock()
            .await
            .cleanup_authority
            .as_ref()
            .unwrap()
            .clone();
        let ready = PreparedBotHost {
            reservation,
            owner,
            unpublished: ManagedUnpublishedBotHost::new(lease, cleanup),
            control: control.clone(),
            stdin_tx: sender,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
        };

        let gate = manager.lock().await;
        let publication = tokio::spawn(BotServiceManager::finish_managed_start(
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
            .is_some_and(|current| BotServiceManager::same_host_process(current, &control)));
        state.clear_terminal_slot();
        assert!(state.host_process.is_none());
    }

    #[tokio::test]
    async fn abort_prepared_bot_requests_actor_once_and_confirms_terminal() {
        let owner = HostProcessOwner::new(8_232).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        let (reservation, cleanup) = {
            let mut state = manager.lock().await;
            let reservation = state.reserve_start().unwrap();
            let cleanup = BotCleanupAuthority::new(control.clone());
            state.host_process = Some(control.clone());
            state.cleanup_authority = Some(cleanup.clone());
            (reservation, cleanup)
        };
        let (stdin_tx, _stdin_rx) = mpsc::channel(1);
        let (activation_request_tx, _activation_request_rx) = tokio::sync::oneshot::channel();
        let (_activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, _handoff_rx) = tokio::sync::oneshot::channel();
        let prepared = PreparedBotHost {
            reservation,
            owner,
            unpublished: ManagedUnpublishedBotHost::new(lease, cleanup),
            control: control.clone(),
            stdin_tx,
            activation_request_tx,
            activation_result_rx,
            handoff_tx,
        };

        let (cleanup, receipt) = tokio::join!(
            BotServiceManager::abort_prepared(manager.clone(), prepared),
            os_driver.answer_terminal(),
        );
        assert_eq!(cleanup.unwrap(), receipt);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn lease_drop_and_shutdown_race_share_one_cleanup_request() {
        let owner = HostProcessOwner::new(8_231).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = lease.control();
        let cleanup = BotCleanupAuthority::new(control.clone());
        let unpublished = ManagedUnpublishedBotHost::new(lease, cleanup.clone());
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control);
            state.cleanup_authority = Some(cleanup);
        }

        let (shutdown, (), receipt) = tokio::join!(
            BotServiceManager::shutdown_managed(manager.clone()),
            async move { drop(unpublished) },
            os_driver.answer_terminal(),
        );

        shutdown.expect("shared bot cleanup authority must reach exact Terminal");
        assert_eq!(receipt.owner(), owner);
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn exact_runtime_eof_fences_then_retries_unconfirmed_cleanup() {
        let owner = HostProcessOwner::new(8_232).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let sender_probe = sender.clone();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: control.clone(),
                stdin_tx: sender,
            });
            let (pending_tx, _pending_rx) = tokio::sync::oneshot::channel();
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("bot-eof-pending".to_string(), pending_tx);
        }

        let manager_probe = manager.clone();
        let ((), ()) = tokio::join!(
            BotServiceManager::handle_runtime_eof(BotRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: sender_probe,
            }),
            os_driver.answer_unconfirmed_after_request("injected bot EOF cleanup failure", || {
                assert!(
                    manager_probe.try_lock().is_ok(),
                    "bot EOF termination wait must not hold the manager mutex"
                );
            })
        );

        {
            let state = manager.lock().await;
            assert!(state.stdin_tx.is_none());
            assert!(state.runtime_handoff.as_ref().is_some_and(|published| {
                BotServiceManager::same_host_process(&published.control, &control)
            }));
            assert!(state
                .host_process
                .as_ref()
                .is_some_and(|current| BotServiceManager::same_host_process(current, &control)));
            assert!(state.pending_requests.lock().unwrap().is_empty());
        }

        let (retry, receipt) = tokio::join!(
            BotServiceManager::shutdown_managed(manager.clone()),
            os_driver.answer_terminal()
        );
        retry.expect("bot EOF cleanup retry must reach exact Terminal");
        assert_eq!(receipt.owner(), owner);
        assert_eq!(os_driver.termination_requests_observed(), 2);
        assert!(manager.lock().await.host_process.is_none());
    }

    #[tokio::test]
    async fn stale_same_owner_runtime_eof_cannot_fence_current_handoff() {
        let owner = HostProcessOwner::new(8_233).unwrap();
        let (current_lease, mut current_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, current_control) = current_lease.publish().into_parts();
        let (stale_lease, mut stale_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, stale_control) = stale_lease.publish().into_parts();
        let (sender, _commands) = mpsc::channel(1);
        let sender_probe = sender.clone();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(current_control.clone());
            state.stdin_tx = Some(sender.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: current_control.clone(),
                stdin_tx: sender,
            });
        }

        BotServiceManager::handle_runtime_eof(BotRuntimeLifetime {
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
                BotServiceManager::same_host_process(current, &current_control)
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

    #[test]
    fn bot_runtime_event_schema_covers_current_wire_contract() {
        let valid = [
            (
                "bot status",
                r#"{"type":"botStatus","platform":"discord","status":"connected"}"#,
            ),
            (
                "bot status with error",
                r#"{"type":"botStatus","platform":"telegram","status":"error","error":"offline"}"#,
            ),
            (
                "pairing request with null username",
                r#"{"type":"pairingRequest","platform":"telegram","code":"123456","platformUserId":"user-1","chatId":"chat-1","username":null}"#,
            ),
            (
                "pairing request with username",
                r#"{"type":"pairingRequest","platform":"discord","code":"654321","platformUserId":"user-2","chatId":"chat-2","username":"sid"}"#,
            ),
            (
                "message received",
                r#"{"type":"messageReceived","platform":"discord","chatId":"chat-3","userId":"user-3"}"#,
            ),
            (
                "query complete",
                r#"{"type":"queryComplete","platform":"discord","chatId":"chat-4","durationMs":12.5}"#,
            ),
            (
                "pairing confirmed",
                r#"{"type":"pairingConfirmed","pairing":{"platform":"telegram"}}"#,
            ),
            ("pairings", r#"{"type":"pairings","pairings":[]}"#),
            (
                "legacy pairings",
                r#"{"type":"pairings","pairings":[{"id":"legacy-1","platform":"telegram","platformUserId":"user-1"}]}"#,
            ),
            (
                "current pairings",
                r#"{"type":"pairings","pairings":[{"id":"current-1","platform":"discord","platformUserId":"user-2","platformUsername":null,"platformChatId":"chat-2","confirmedAt":1720000000000,"runtimeEpoch":"pi"}]}"#,
            ),
            (
                "current pairings with username",
                r#"{"type":"pairings","pairings":[{"id":"current-2","platform":"telegram","platformUserId":"user-3","platformUsername":"sid","platformChatId":"chat-3","confirmedAt":1720000000001,"runtimeEpoch":"pi"}]}"#,
            ),
            (
                "bot service status minimal",
                r#"{"type":"botServiceStatus","running":true}"#,
            ),
            (
                "bot service status extras",
                r#"{"type":"botServiceStatus","running":false,"platforms":{},"queue":{},"pairings":2}"#,
            ),
            ("async error", r#"{"type":"error","message":"offline"}"#),
            (
                "compatibility ack",
                r#"{"type":"ack","requestId":"request-1","ok":false,"error":"offline","command":"getPairings","extra":true}"#,
            ),
        ];
        for (label, payload) in valid {
            assert!(
                serde_json::from_str::<BotRuntimeEvent>(payload).is_ok(),
                "valid {label} event must parse: {payload}"
            );
        }
        assert!(matches!(
            serde_json::from_str::<BotRuntimeEvent>(
                r#"{"type":"futureBotEvent","requestId":"forged"}"#
            )
            .unwrap(),
            BotRuntimeEvent::Unknown
        ));

        let malformed = [
            r#"{"type":"botStatus","platform":"discord"}"#,
            r#"{"type":"pairingRequest","platform":"telegram","code":"1","platformUserId":"u","chatId":"c","username":7}"#,
            r#"{"type":"messageReceived","platform":"discord","chatId":"c"}"#,
            r#"{"type":"queryComplete","platform":"discord","chatId":"c","durationMs":"fast"}"#,
            r#"{"type":"pairingConfirmed"}"#,
            r#"{"type":"pairings","pairings":[{"platform":"telegram","platformUserId":"u"}]}"#,
            r#"{"type":"pairings","pairings":[{"id":"x","platform":"telegram","platformUserId":"u","platformUsername":5}]}"#,
            r#"{"type":"botServiceStatus"}"#,
            r#"{"type":"error"}"#,
            r#"{"type":"ack","ok":true}"#,
        ];
        for json in malformed {
            assert!(
                serde_json::from_str::<BotRuntimeEvent>(json).is_err(),
                "malformed known bot event accepted: {json}"
            );
        }
    }

    #[tokio::test]
    async fn bot_reader_drops_unknown_tag_before_correlation_then_routes_typed_ack() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let birth = test_host_birth(HostProtocolRole::Bot, 8_207);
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

        let pending_requests = Arc::new(StdMutex::new(HashMap::new()));
        let (pending_tx, mut pending_rx) = tokio::sync::oneshot::channel();
        pending_requests
            .lock()
            .unwrap()
            .insert("bot-known-after-unknown".to_string(), pending_tx);
        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (activation_tx, activation_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        let reader = tokio::spawn(BotServiceManager::stdout_reader(
            output,
            None,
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
            .expect("bot unknown-tag startup deadlock guard")
            .expect("bot unknown-tag startup rendezvous")
            .expect("bot unknown-tag birth accepted");
        activation_tx
            .send(activation)
            .expect("register bot unknown-tag activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("bot unknown-tag activation deadlock guard")
            .expect("bot unknown-tag activation rendezvous")
            .expect("bot unknown-tag activation accepted");
        handoff_tx.send(()).expect("bot unknown-tag handoff ack");

        input
            .write_all(
                b"{\"type\":\"futureBotEvent\",\"requestId\":\"bot-known-after-unknown\",\"payload\":true}\n",
            )
            .await
            .unwrap();
        input.flush().await.unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(50), &mut pending_rx)
                .await
                .is_err(),
            "unknown bot tag must not consume a matching waiter"
        );

        input
            .write_all(
                b"{\"type\":\"ack\",\"requestId\":\"bot-known-after-unknown\",\"ok\":true,\"extra\":{\"preserved\":true}}\n",
            )
            .await
            .unwrap();
        input.flush().await.unwrap();
        let response = tokio::time::timeout(std::time::Duration::from_secs(1), pending_rx)
            .await
            .expect("typed bot ack did not resolve waiter")
            .expect("typed bot ack waiter dropped");
        assert_eq!(response["type"], "ack");
        assert_eq!(response["ok"], true);
        assert_eq!(response["extra"]["preserved"], true);

        drop(input);
        tokio::time::timeout(std::time::Duration::from_secs(1), reader)
            .await
            .expect("bot unknown-tag reader shutdown deadlock guard")
            .unwrap();
    }

    #[tokio::test]
    async fn bot_reader_malformed_known_event_fences_before_later_buffered_ack() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_process::{test_support, HostProcessStatus};
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let owner = HostProcessOwner::new(8_208).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        let (stdin_tx, _stdin_rx) = mpsc::channel(4);
        let (pending_tx, pending_rx) = tokio::sync::oneshot::channel();
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(stdin_tx.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            });
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("bot-after-malformed".to_string(), pending_tx);
        }

        let birth = test_host_birth(HostProtocolRole::Bot, owner.get());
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
                    "{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"botStatus\",\"platform\":\"telegram\"}}\n{{\"type\":\"ack\",\"requestId\":\"bot-after-malformed\",\"ok\":true}}\n"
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
        let reader = tokio::spawn(BotServiceManager::stdout_reader(
            output,
            None,
            pending_requests,
            birth,
            startup_tx,
            activation_rx,
            activation_result_tx,
            handoff_rx,
            Some(BotRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            }),
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("bot malformed startup deadlock guard")
            .expect("bot malformed startup rendezvous")
            .expect("bot malformed birth accepted");
        activation_tx
            .send(activation)
            .expect("register bot malformed activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("bot malformed activation deadlock guard")
            .expect("bot malformed activation rendezvous")
            .expect("bot malformed activation accepted");
        handoff_tx.send(()).expect("bot malformed handoff ack");

        let ((), ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                async {
                    reader.await.unwrap();
                },
                os_driver.answer_unconfirmed_after_request(
                    "bot malformed-known cleanup unconfirmed",
                    || {
                        let state = manager_probe
                            .try_lock()
                            .expect("bot manager mutex must stay available");
                        assert!(
                            state.stdin_tx.is_none(),
                            "bot write authority must be fenced before termination wait"
                        );
                    }
                )
            )
        })
        .await
        .expect("bot malformed cleanup rendezvous exceeded two seconds");

        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), pending_rx)
                .await
                .expect("malformed bot waiter should be drained promptly")
                .is_err(),
            "later buffered bot ack must not route after malformed known event"
        );
    }

    #[tokio::test]
    async fn bot_reader_malformed_nested_pairing_fences_before_later_buffered_ack() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_process::{test_support, HostProcessStatus};
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let owner = HostProcessOwner::new(8_209).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        let (stdin_tx, _stdin_rx) = mpsc::channel(4);
        let (pending_tx, pending_rx) = tokio::sync::oneshot::channel();
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(stdin_tx.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            });
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("bot-after-nested".to_string(), pending_tx);
        }

        let birth = test_host_birth(HostProtocolRole::Bot, owner.get());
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
                    "{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"pairings\",\"pairings\":[{{\"id\":\"x\",\"platform\":\"telegram\",\"platformUserId\":\"u\",\"platformUsername\":5}}]}}\n{{\"type\":\"ack\",\"requestId\":\"bot-after-nested\",\"ok\":true}}\n"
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
        let reader = tokio::spawn(BotServiceManager::stdout_reader(
            output,
            None,
            pending_requests,
            birth,
            startup_tx,
            activation_rx,
            activation_result_tx,
            handoff_rx,
            Some(BotRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            }),
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("bot nested startup deadlock guard")
            .expect("bot nested startup rendezvous")
            .expect("bot nested birth accepted");
        activation_tx
            .send(activation)
            .expect("register bot nested activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("bot nested activation deadlock guard")
            .expect("bot nested activation rendezvous")
            .expect("bot nested activation accepted");
        handoff_tx.send(()).expect("bot nested handoff ack");

        let ((), ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                async {
                    reader.await.unwrap();
                },
                os_driver.answer_unconfirmed_after_request(
                    "bot malformed-nested cleanup unconfirmed",
                    || {
                        let state = manager_probe
                            .try_lock()
                            .expect("bot manager mutex must stay available");
                        assert!(
                            state.stdin_tx.is_none(),
                            "bot write authority must be fenced before termination wait"
                        );
                    }
                )
            )
        })
        .await
        .expect("bot nested cleanup rendezvous exceeded two seconds");

        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), pending_rx)
                .await
                .expect("nested-malformed bot waiter should be drained promptly")
                .is_err(),
            "later buffered bot ack must not route after malformed nested pairing"
        );
    }

    #[tokio::test]
    async fn bot_post_handoff_violation_fences_ingress_and_drops_later_buffered_reply() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_process::{test_support, HostProcessStatus};
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };

        let owner = HostProcessOwner::new(8_204).unwrap();
        let (lease, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = lease.publish().into_parts();
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        let (stdin_tx, _stdin_rx) = mpsc::channel(4);
        let (pending_tx, pending_rx) = tokio::sync::oneshot::channel();
        {
            let mut state = manager.lock().await;
            state.host_process = Some(control.clone());
            state.stdin_tx = Some(stdin_tx.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            });
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("bot-after-violation".to_string(), pending_tx);
        }

        let birth = test_host_birth(HostProtocolRole::Bot, owner.get());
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
                    "{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"ready\"}}\n{{\"type\":\"ack\",\"requestId\":\"bot-after-violation\",\"ok\":true}}\n"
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
        let reader = tokio::spawn(BotServiceManager::stdout_reader(
            output,
            None,
            pending_requests,
            birth,
            startup_tx,
            activation_rx,
            activation_result_tx,
            handoff_rx,
            Some(BotRuntimeLifetime {
                manager: manager.clone(),
                control: control.clone(),
                stdin_tx: stdin_tx.clone(),
            }),
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("bot violation startup deadlock guard")
            .expect("bot violation startup rendezvous")
            .expect("bot violation birth accepted");
        activation_tx
            .send(activation)
            .expect("register bot activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("bot violation activation deadlock guard")
            .expect("bot violation activation rendezvous")
            .expect("bot violation activation accepted");
        handoff_tx.send(()).expect("bot violation handoff ack");

        let ((), ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                async {
                    reader.await.unwrap();
                },
                os_driver.answer_unconfirmed_after_request(
                    "bot violation injected cleanup failure",
                    || {
                        let state = manager_probe
                            .try_lock()
                            .expect("bot manager mutex must stay available");
                        assert!(
                            state.stdin_tx.is_none(),
                            "bot write authority must be fenced before cleanup wait"
                        );
                    }
                )
            )
        })
        .await
        .expect("bot violation rendezvous exceeded two seconds");

        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(
            manager
                .lock()
                .await
                .send_command(serde_json::json!({"type":"getPairings"}))
                .await
                .is_err(),
            "bot write authority must stay fenced after an unconfirmed runtime violation"
        );
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), pending_rx)
                .await
                .expect("pending bot waiter should resolve promptly")
                .is_err(),
            "later buffered bot reply must not be replayed after a violation"
        );
        drop(input);
    }

    #[tokio::test]
    async fn stale_bot_violation_leaves_current_replacement_and_old_source_untouched() {
        use crate::sidecar::config::HostProtocolRole;
        use crate::sidecar::host_protocol::{
            test_host_birth, test_host_hello_json, test_host_ready_json, HostProtocolError,
        };
        use crate::sidecar::host_process::test_support;

        let current_owner = HostProcessOwner::new(8_237).unwrap();
        let stale_owner = HostProcessOwner::new(8_238).unwrap();
        let (current_lease, mut current_driver) = test_support::controlled(current_owner).unwrap();
        let (_current_stdio, current_control) = current_lease.publish().into_parts();
        let (stale_lease, mut stale_driver) = test_support::controlled(stale_owner).unwrap();
        let (_stale_stdio, stale_control) = stale_lease.publish().into_parts();

        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        let (current_tx, _current_rx) = mpsc::channel(4);
        let (stale_tx, _stale_rx) = mpsc::channel(4);
        let (pending_tx, mut pending_rx) = tokio::sync::oneshot::channel();
        {
            let mut state = manager.lock().await;
            state.host_process = Some(current_control.clone());
            state.stdin_tx = Some(current_tx.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: current_control.clone(),
                stdin_tx: current_tx.clone(),
            });
            state
                .pending_requests
                .lock()
                .unwrap()
                .insert("current-pending".to_string(), pending_tx);
        }

        let birth = test_host_birth(HostProtocolRole::Bot, stale_owner.get());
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
                    "{hello}\n{ready}\n{activation_ack}\n{{\"type\":\"hello\"}}\n{{\"type\":\"ack\",\"requestId\":\"current-pending\",\"ok\":true}}\n"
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
        let reader = tokio::spawn(BotServiceManager::stdout_reader(
            output,
            None,
            Arc::new(StdMutex::new(HashMap::new())),
            birth,
            startup_tx,
            activation_rx,
            activation_result_tx,
            handoff_rx,
            Some(BotRuntimeLifetime {
                manager: manager.clone(),
                control: stale_control.clone(),
                stdin_tx: stale_tx.clone(),
            }),
        ));

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("stale bot startup deadlock guard")
            .expect("stale bot startup rendezvous")
            .expect("stale bot birth accepted");
        activation_tx
            .send(activation)
            .expect("register stale bot activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("stale bot activation deadlock guard")
            .expect("stale bot activation rendezvous")
            .expect("stale bot activation accepted");
        handoff_tx.send(()).expect("stale bot handoff ack");

        // The stale reader's violation must resolve hands-off: no cleanup
        // claim, no termination of either source (the replacement teardown
        // owns the old child's cleanup on this architecture).
        tokio::time::timeout(std::time::Duration::from_secs(2), reader)
            .await
            .expect("stale bot violation reader must exit without any cleanup rendezvous")
            .unwrap();

        stale_driver.assert_no_termination_request();
        current_driver.assert_no_termination_request();
        let state = manager.lock().await;
        assert!(
            state
                .stdin_tx
                .as_ref()
                .is_some_and(|sender| sender.same_channel(&current_tx)),
            "replacement write authority must survive a stale violation"
        );
        assert!(
            matches!(
                pending_rx.try_recv(),
                Err(tokio::sync::oneshot::error::TryRecvError::Empty)
            ),
            "replacement waiter must not be drained or resolved by a stale reader"
        );
        drop(input);
    }

    #[tokio::test]
    async fn bot_send_command_full_stdin_errors_without_awaiting_capacity() {
        let (stdin_tx, mut stdin_rx) = mpsc::channel::<String>(1);
        stdin_tx.try_send("occupying-line".to_string()).unwrap();

        let mut manager = BotServiceManager::new();
        manager.stdin_tx = Some(stdin_tx);

        let result = tokio::time::timeout(
            std::time::Duration::from_millis(250),
            manager.send_command(serde_json::json!({ "type": "getPairings" })),
        )
        .await
        .expect("send_command must not await stdin capacity");
        let error = result.expect_err("full stdin channel must fail fast");
        assert!(error.contains("Failed to send command to bot service"));

        assert_eq!(stdin_rx.recv().await.as_deref(), Some("occupying-line"));
        assert!(
            stdin_rx.try_recv().is_err(),
            "failed fast-send must not enqueue the command"
        );
    }

    #[tokio::test]
    async fn exhausted_watchdog_stays_live_for_explicit_replacement() {
        let old_owner = HostProcessOwner::new(8_234).unwrap();
        let (old_lease, mut old_driver) = test_support::controlled(old_owner).unwrap();
        let (_stdio, old_control) = old_lease.publish().into_parts();
        let (old_sender, _old_commands) = mpsc::channel(1);
        let manager = Arc::new(Mutex::new(BotServiceManager::new()));
        {
            let mut state = manager.lock().await;
            state.host_process = Some(old_control.clone());
            state.stdin_tx = Some(old_sender.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: old_control.clone(),
                stdin_tx: old_sender,
            });
            state.restart_count = MAX_RESTARTS;
        }

        let watchdog = tokio::spawn(BotServiceManager::watchdog_loop(manager.clone()));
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
        .expect("bot watchdog must exhaust without a fourth restart");
        assert!(!watchdog.is_finished());

        let new_owner = HostProcessOwner::new(8_235).unwrap();
        let (new_lease, mut new_driver) = test_support::controlled(new_owner).unwrap();
        let (_stdio, new_control) = new_lease.publish().into_parts();
        let (new_sender, _new_commands) = mpsc::channel(1);
        {
            let mut state = manager.lock().await;
            state.host_process = Some(new_control.clone());
            state.stdin_tx = Some(new_sender.clone());
            state.runtime_handoff = Some(PublishedBotHost {
                control: new_control.clone(),
                stdin_tx: new_sender,
            });
            state.host_change_notify.notify_one();
        }
        tokio::task::yield_now().await;
        assert!(!watchdog.is_finished());

        {
            let mut state = manager.lock().await;
            state.intentional_shutdown = true;
            state.shutdown_notify.notify_waiters();
        }
        tokio::time::timeout(std::time::Duration::from_secs(1), watchdog)
            .await
            .expect("intentional shutdown must wake exhausted bot watchdog")
            .expect("bot watchdog task must exit cleanly");

        let (termination, receipt) = tokio::join!(
            new_control.terminate(new_owner),
            new_driver.answer_terminal()
        );
        assert_eq!(termination.unwrap(), receipt);
    }
}

#[cfg(test)]
impl BotServiceManager {
    pub(crate) fn install_host_process_for_contract(
        &mut self,
        control: super::host_process::HostProcessControl,
        stdin_tx: mpsc::Sender<String>,
    ) {
        self.host_process = Some(control);
        self.stdin_tx = Some(stdin_tx);
    }
}
