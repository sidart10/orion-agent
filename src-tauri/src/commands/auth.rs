//! Firebase Auth Commands
//! Epic L1: Google Authentication (Phase 4)
//!
//! Stores Firebase auth state in Rust memory (not disk — tokens are short-lived).
//! The frontend syncs tokens here via IPC on every onIdTokenChanged event.
//! Billing commands and sidecar config read from these statics.
//!
//! B8: Auth changes trigger cron service restart so it picks up the new
//! FIREBASE_UID for background scheduled jobs.
use std::future::Future;
use std::num::NonZeroU64;
use std::sync::{Arc, Mutex};

use crate::sidecar::BotServiceManager;
use crate::sidecar::CronServiceManager;
use serde::Serialize;
use serde_json::json;
use tauri::{Emitter, Manager};

static FIREBASE_TOKEN: Mutex<Option<String>> = Mutex::new(None);
static FIREBASE_UID: Mutex<Option<String>> = Mutex::new(None);
static FIREBASE_EMAIL: Mutex<Option<String>> = Mutex::new(None);
static RESTART_LOCK: std::sync::OnceLock<Arc<tokio::sync::Mutex<()>>> = std::sync::OnceLock::new();
static COMMITTED_AUTH_INTENT: Mutex<CommittedAuthIntentState> =
    Mutex::new(CommittedAuthIntentState::new());

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CommittedAuthIntentToken {
    epoch: NonZeroU64,
    desired_signed_in: bool,
}

impl CommittedAuthIntentToken {
    fn epoch(self) -> u64 {
        self.epoch.get()
    }
}

#[derive(Debug, Clone, Copy)]
struct CurrentCommittedAuthIntent {
    token: CommittedAuthIntentToken,
    claimed_for_recovery: bool,
}

struct CommittedAuthIntentState {
    last_epoch: u64,
    current: Option<CurrentCommittedAuthIntent>,
}

impl CommittedAuthIntentState {
    const fn new() -> Self {
        Self {
            last_epoch: 0,
            current: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AuthForwardRecoveryExecution {
    Executed,
    Superseded,
}

pub(crate) async fn lock_restart_transaction() -> tokio::sync::OwnedMutexGuard<()> {
    Arc::clone(RESTART_LOCK.get_or_init(|| Arc::new(tokio::sync::Mutex::new(()))))
        .lock_owned()
        .await
}

/// Run one lifecycle transaction in a task that owns the serialization guard.
///
/// Acquiring the guard happens before the task is spawned, with no suspension
/// point between acquisition and spawn. Cancelling the requesting IPC future
/// can therefore do one of two safe things only: cancel before the transaction
/// owns the guard, or detach from a transaction that continues to completion.
/// App shutdown takes the same guard and consequently joins any transaction
/// already in flight before it begins terminal cleanup.
async fn run_owned_restart_transaction<F, Fut, T>(operation: F) -> Result<T, String>
where
    F: FnOnce() -> Fut + Send + 'static,
    Fut: Future<Output = Result<T, String>> + Send + 'static,
    T: Send + 'static,
{
    let transaction = lock_restart_transaction().await;
    let task = tauri::async_runtime::spawn(async move {
        let _transaction = transaction;
        operation().await
    });
    task.await
        .map_err(|error| format!("credential lifecycle coordinator failed: {error}"))?
}

/// Publish a new authoritative auth intent at the logical-commit boundary.
///
/// PRECONDITION: the caller owns [`RESTART_LOCK`]. Keeping every access behind
/// that same lifecycle lock makes publication and recovery claims atomic with
/// respect to credential mutation, compensation, and app shutdown. Overflow
/// leaves the prior token untouched so recovery fails closed instead of
/// wrapping to an older identity.
fn publish_committed_auth_intent_under_lock(
    desired_signed_in: bool,
) -> Result<CommittedAuthIntentToken, String> {
    let mut state = COMMITTED_AUTH_INTENT
        .lock()
        .map_err(|_| "committed auth intent lock poisoned".to_string())?;
    let epoch = state
        .last_epoch
        .checked_add(1)
        .and_then(NonZeroU64::new)
        .ok_or_else(|| "committed auth intent epoch exhausted".to_string())?;
    let token = CommittedAuthIntentToken {
        epoch,
        desired_signed_in,
    };
    state.last_epoch = epoch.get();
    state.current = Some(CurrentCommittedAuthIntent {
        token,
        claimed_for_recovery: false,
    });
    Ok(token)
}

/// Atomically validate and claim one exact committed intent for recovery.
///
/// PRECONDITION: the caller owns [`RESTART_LOCK`]. A newer epoch, a different
/// desired auth state, or a duplicate claimant is silently superseded before
/// any host operation or event can occur.
fn claim_committed_auth_intent_for_recovery_under_lock(
    token: CommittedAuthIntentToken,
    desired_signed_in: bool,
) -> Result<bool, String> {
    let mut state = COMMITTED_AUTH_INTENT
        .lock()
        .map_err(|_| "committed auth intent lock poisoned".to_string())?;
    let Some(current) = state.current.as_mut() else {
        return Ok(false);
    };
    if current.token != token
        || current.token.desired_signed_in != desired_signed_in
        || current.claimed_for_recovery
    {
        return Ok(false);
    }
    current.claimed_for_recovery = true;
    Ok(true)
}

async fn run_owned_auth_forward_recovery<F, Fut>(
    token: CommittedAuthIntentToken,
    desired_signed_in: bool,
    operation: F,
) -> Result<AuthForwardRecoveryExecution, String>
where
    F: FnOnce() -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let transaction = lock_restart_transaction().await;
    let task = tauri::async_runtime::spawn(async move {
        let _transaction = transaction;
        if !claim_committed_auth_intent_for_recovery_under_lock(token, desired_signed_in)? {
            return Ok(AuthForwardRecoveryExecution::Superseded);
        }
        operation().await;
        Ok(AuthForwardRecoveryExecution::Executed)
    });
    task.await
        .map_err(|error| format!("credential lifecycle coordinator failed: {error}"))?
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum AuthLifecycleFailedPhase {
    CronActivation,
    BotActivation,
    RegistryReopen,
    ReadyEvent,
    ForwardRecovery,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum AuthLifecycleRecoveryState {
    Scheduled,
    Exhausted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AuthLifecycleCorrelation {
    attempt_id: String,
    requested_generation: String,
}

impl AuthLifecycleCorrelation {
    fn from_binding(attempt_id: &str, requested_generation: &str) -> Option<Self> {
        (!attempt_id.is_empty()).then(|| Self {
            attempt_id: attempt_id.to_string(),
            requested_generation: requested_generation.to_string(),
        })
    }
}

fn auth_forward_recovery_success_payload(
    generation: u64,
    recovered_committed_generation: u64,
    correlation: Option<&AuthLifecycleCorrelation>,
) -> serde_json::Value {
    match correlation {
        Some(correlation) => json!({
            "attemptId": correlation.attempt_id,
            "requestedGeneration": correlation.requested_generation,
            "generation": generation,
            "recoveredCommittedGeneration": recovered_committed_generation,
        }),
        None => json!({
            "generation": generation,
            "recoveredCommittedGeneration": recovered_committed_generation,
        }),
    }
}

fn auth_forward_recovery_required_payload(
    committed_generation: u64,
    degradation: &AuthLifecycleDegradation,
    correlation: Option<&AuthLifecycleCorrelation>,
) -> serde_json::Value {
    match correlation {
        Some(correlation) => json!({
            "attemptId": correlation.attempt_id,
            "requestedGeneration": correlation.requested_generation,
            "committedGeneration": committed_generation,
            "degradation": degradation,
        }),
        None => json!({
            "committedGeneration": committed_generation,
            "degradation": degradation,
        }),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthLifecycleDegradation {
    failed_phase: AuthLifecycleFailedPhase,
    code: String,
    recovery_state: AuthLifecycleRecoveryState,
    retryable: bool,
    message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum CredentialLifecycleOutcome {
    Ready {
        generation: u64,
    },
    CommittedDegraded {
        generation: u64,
        degradation: AuthLifecycleDegradation,
    },
}

impl CredentialLifecycleOutcome {
    fn ready(generation: u64) -> Self {
        Self::Ready { generation }
    }

    fn generation(&self) -> u64 {
        match self {
            Self::Ready { generation } | Self::CommittedDegraded { generation, .. } => *generation,
        }
    }

    fn into_ready_generation(self) -> Result<u64, String> {
        match self {
            Self::Ready { generation } => Ok(generation),
            Self::CommittedDegraded {
                generation,
                degradation,
            } => Err(format!(
                "credential change committed as generation {generation}, but hosts are not ready ({}; recovery {:?}): {}",
                degradation.code, degradation.recovery_state, degradation.message
            )),
        }
    }
}

#[derive(Debug)]
struct CommittedLifecycleFailure {
    generation: u64,
    committed_intent: CommittedAuthIntentToken,
    failed_phase: AuthLifecycleFailedPhase,
    code: &'static str,
    message: String,
}

#[derive(Debug)]
enum TransitionAttemptFailure {
    Precommit(String),
    Committed(CommittedLifecycleFailure),
}

impl TransitionAttemptFailure {
    fn precommit(error: impl Into<String>) -> Self {
        Self::Precommit(error.into())
    }
}

fn committed_degradation(
    failure: CommittedLifecycleFailure,
    recovery_state: AuthLifecycleRecoveryState,
) -> CredentialLifecycleOutcome {
    CredentialLifecycleOutcome::CommittedDegraded {
        generation: failure.generation,
        degradation: AuthLifecycleDegradation {
            failed_phase: failure.failed_phase,
            code: failure.code.to_string(),
            recovery_state,
            retryable: recovery_state == AuthLifecycleRecoveryState::Scheduled,
            message: failure.message,
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AuthLifecycleReceipt {
    Ready {
        attempt_id: String,
        requested_generation: String,
        ready_generation: u64,
    },
    CommittedDegraded {
        attempt_id: String,
        requested_generation: String,
        committed_generation: u64,
        ready_generation: Option<u64>,
        degradation: AuthLifecycleDegradation,
    },
}

impl AuthLifecycleReceipt {
    fn from_outcome(
        attempt_id: String,
        requested_generation: String,
        outcome: CredentialLifecycleOutcome,
    ) -> Self {
        match outcome {
            CredentialLifecycleOutcome::Ready { generation } => Self::Ready {
                attempt_id,
                requested_generation,
                ready_generation: generation,
            },
            CredentialLifecycleOutcome::CommittedDegraded {
                generation,
                degradation,
            } => Self::CommittedDegraded {
                attempt_id,
                requested_generation,
                committed_generation: generation,
                ready_generation: None,
                degradation,
            },
        }
    }
}

struct AuthStateSnapshot {
    token: Option<String>,
    uid: Option<String>,
    email: Option<String>,
}

fn snapshot_auth_state() -> Result<AuthStateSnapshot, String> {
    Ok(AuthStateSnapshot {
        token: FIREBASE_TOKEN.lock().map_err(|e| e.to_string())?.clone(),
        uid: FIREBASE_UID.lock().map_err(|e| e.to_string())?.clone(),
        email: FIREBASE_EMAIL.lock().map_err(|e| e.to_string())?.clone(),
    })
}

fn restore_auth_state(snapshot: AuthStateSnapshot) -> Result<(), String> {
    *FIREBASE_TOKEN.lock().map_err(|e| e.to_string())? = snapshot.token;
    *FIREBASE_UID.lock().map_err(|e| e.to_string())? = snapshot.uid;
    *FIREBASE_EMAIL.lock().map_err(|e| e.to_string())? = snapshot.email;
    Ok(())
}

fn validate_auth_lifecycle_binding(
    attempt_id: Option<String>,
    generation: Option<String>,
) -> Result<(String, String), String> {
    match (attempt_id, generation) {
        (None, None) => Ok((String::new(), String::new())),
        (Some(attempt_id), Some(generation)) => {
            uuid::Uuid::parse_str(&attempt_id)
                .map_err(|_| "auth lifecycle attemptId must be a UUID".to_string())?;
            let parsed = generation.parse::<u64>().map_err(|_| {
                "auth lifecycle generation must be canonical positive decimal".to_string()
            })?;
            if parsed == 0 || parsed.to_string() != generation {
                return Err(
                    "auth lifecycle generation must be canonical positive decimal".to_string(),
                );
            }
            Ok((attempt_id, generation))
        }
        _ => Err("auth lifecycle attemptId and generation must be supplied together".to_string()),
    }
}

/// Tauri event emitted when a credential change triggers a cold restart of the
/// three long-lived sidecar processes. The UX shows a "restarting…" indicator
/// between this event and [`CREDENTIALS_SIDECAR_RESTARTED_EVENT`].
pub const CREDENTIALS_SIDECAR_RESTARTING_EVENT: &str = "orion://credentials/sidecar-restarting";

/// Tauri event emitted once the cron + bot services have finished restarting
/// after a credential change. The main sidecar respawns lazily on the next
/// query, so this signals the background processes are back, not every sidecar.
pub const CREDENTIALS_SIDECAR_RESTARTED_EVENT: &str = "orion://credentials/sidecar-restarted";

/// Tauri event emitted when the one bounded forward-recovery attempt cannot
/// reopen the credential lifecycle. Credentials remain committed, every
/// replacement host is stopped, and the registry stays fail-closed until an
/// explicit later lifecycle transaction succeeds.
pub const CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT: &str =
    "orion://credentials/sidecar-recovery-required";

/// Whether a credential change for `provider` requires a full cold restart of
/// the sidecar processes.
///
/// The `orion-anthropic` Pi transport (`classifyOrionAnthropicTransport` in
/// `src-tauri/sidecar/engine/pi-model-registry.mjs`) reads `ANTHROPIC_API_KEY` /
/// `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` from the process env staged at
/// sidecar **spawn** — env is frozen at spawn and
/// the Rust parent cannot mutate a child's env. So an Anthropic credential
/// change can only take effect by restarting every process so each re-runs
/// `configure_sidecar_env()`.
///
/// Pi providers also receive credentials only at host birth, so every known
/// credential-backed provider crosses the same restart barrier.
pub fn should_cold_restart(provider: &str) -> bool {
    provider == "anthropic" || crate::sidecar::config::pi_provider_env_var(provider).is_some()
}

/// Cold-restart all four trusted host roots after a credential mutation.
///
/// * Main sidecar — `SidecarRegistry::shutdown()` drains every per-conversation
///   sidecar; the next query lazily respawns via `get_or_spawn → spawn_sidecar`,
///   which re-runs `configure_sidecar_env()` and so picks up the new credential
///   routing (VAL-010/011 made `configure_sidecar_env()` resolve the snapshot).
/// * Manager, cron, and bot — shut down and await their explicit readiness
///   handshakes before this barrier can acknowledge success.
///
/// Unlike sign-out, a credential change is always restart-and-come-back: none
/// of the three is gated on a `signed_in` flag.
///
/// Emits [`CREDENTIALS_SIDECAR_RESTARTING_EVENT`] at the start so the UX can
/// show a "restarting…" indicator, and [`CREDENTIALS_SIDECAR_RESTARTED_EVENT`]
/// once the background services are back.
pub fn restart_for_credential_change(app: &tauri::AppHandle) {
    let app_for_done = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = restart_for_credential_change_and_wait(&app_for_done).await {
            eprintln!("[credentials] generation restart failed: {error}");
        }
    });
}

/// Closed execution-birth barrier for every credential lifecycle.
///
/// Success is returned only after the old registry/manager/cron/bot hosts have
/// terminated, their caches are invalidated, and every eager replacement host
/// reports ready. The registry remains lazy by design and is guaranteed empty;
/// its next lease creates a strictly newer host generation.
pub async fn restart_for_credential_change_and_wait(app: &tauri::AppHandle) -> Result<u64, String> {
    transition_auth_hosts_and_wait(app, true).await
}

async fn transition_auth_hosts_and_wait(
    app: &tauri::AppHandle,
    signed_in: bool,
) -> Result<u64, String> {
    transition_auth_hosts_with_mutation_and_wait(app, signed_in, || Ok(())).await
}

pub async fn restart_for_credential_mutation_and_wait<F>(
    app: &tauri::AppHandle,
    mutation: F,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
{
    transition_auth_hosts_with_mutation_and_wait(app, true, mutation).await
}

/// Run mutation, compensation, and recovery under one host lifecycle lock.
/// No auth/device/bot/provider transition can observe or acknowledge the
/// transient mutated generation between a failed readiness check and rollback.
pub async fn restart_for_credential_mutation_with_compensation_and_wait<F, R>(
    app: &tauri::AppHandle,
    mutation: F,
    compensation: R,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
    R: FnOnce() -> Result<(), String> + Send + 'static,
{
    restart_for_credential_mutation_with_compensation_and_finalize(
        app,
        mutation,
        compensation,
        |_| {},
    )
    .await
}

pub(crate) async fn restart_for_credential_mutation_with_compensation_and_finalize<F, R, C>(
    app: &tauri::AppHandle,
    mutation: F,
    compensation: R,
    finalize: C,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
    R: FnOnce() -> Result<(), String> + Send + 'static,
    C: FnOnce(&Result<u64, String>) + Send + 'static,
{
    let app = app.clone();
    run_owned_restart_transaction(move || async move {
        let outcome = transition_auth_hosts_with_compensation_under_lock(
            &app,
            true,
            true,
            mutation,
            compensation,
        )
        .await;
        // Legacy credential/device/bot callers have only Result<u64, String>.
        // They must never flatten a committed-but-degraded receipt into a
        // ready ACK or a successful audit row. The mutation remains committed
        // and forward recovery remains scheduled; the caller receives exact
        // not-ready truth and must not assume the generation is usable yet.
        let result = outcome.and_then(CredentialLifecycleOutcome::into_ready_generation);
        finalize(&result);
        result
    })
    .await
}

async fn transition_auth_hosts_with_compensation_under_lock<F, R, T>(
    app: &tauri::AppHandle<T>,
    desired_signed_in: bool,
    recovery_signed_in: bool,
    mutation: F,
    compensation: R,
) -> Result<CredentialLifecycleOutcome, String>
where
    F: FnOnce() -> Result<(), String> + Send,
    R: FnOnce() -> Result<(), String> + Send,
    T: tauri::Runtime,
{
    transition_auth_hosts_with_compensation_under_lock_and_correlation(
        app,
        desired_signed_in,
        recovery_signed_in,
        mutation,
        compensation,
        None,
    )
    .await
}

async fn transition_auth_hosts_with_compensation_under_lock_and_correlation<F, R, T>(
    app: &tauri::AppHandle<T>,
    desired_signed_in: bool,
    recovery_signed_in: bool,
    mutation: F,
    compensation: R,
    correlation: Option<AuthLifecycleCorrelation>,
) -> Result<CredentialLifecycleOutcome, String>
where
    F: FnOnce() -> Result<(), String> + Send,
    R: FnOnce() -> Result<(), String> + Send,
    T: tauri::Runtime,
{
    transition_auth_hosts_with_compensation_under_lock_and_ready(
        app,
        desired_signed_in,
        recovery_signed_in,
        mutation,
        compensation,
        correlation,
        |app, generation| {
            app.emit(
                CREDENTIALS_SIDECAR_RESTARTED_EVENT,
                json!({ "generation": generation }),
            )
            .map_err(|error| format!("emit credential restart ready: {error}"))
        },
    )
    .await
}

async fn transition_auth_hosts_with_compensation_under_lock_and_ready<F, R, T, P>(
    app: &tauri::AppHandle<T>,
    desired_signed_in: bool,
    recovery_signed_in: bool,
    mutation: F,
    compensation: R,
    recovery_correlation: Option<AuthLifecycleCorrelation>,
    primary_ready_precommit: P,
) -> Result<CredentialLifecycleOutcome, String>
where
    F: FnOnce() -> Result<(), String> + Send,
    R: FnOnce() -> Result<(), String> + Send,
    T: tauri::Runtime,
    P: FnOnce(&tauri::AppHandle<T>, u64) -> Result<(), String>,
{
    let failure = match transition_auth_hosts_under_lock_with_ready_precommit(
        app,
        desired_signed_in,
        mutation,
        primary_ready_precommit,
    )
    .await
    {
        Ok(outcome) => return Ok(outcome),
        Err(failure) => failure,
    };

    // Once the physical mutation and both strict-Ready preparations have
    // crossed the logical commit boundary, restoring prior credentials would
    // resurrect an authority generation that the frontend has already been
    // told was committed. Keep the registry fenced, schedule exactly one
    // serialized forward-recovery attempt, and return an exact degraded
    // receipt instead of entering the compensation path.
    let failure = match failure {
        TransitionAttemptFailure::Committed(failure) => {
            let committed_intent = failure.committed_intent;
            schedule_auth_forward_recovery(
                app.clone(),
                desired_signed_in,
                failure.generation,
                committed_intent,
                recovery_correlation,
            );
            return Ok(committed_degradation(
                failure,
                AuthLifecycleRecoveryState::Scheduled,
            ));
        }
        TransitionAttemptFailure::Precommit(failure) => failure,
    };

    // Compensation is itself the mutation phase of a second fenced
    // transition. This guarantees every partially started replacement root is
    // exact-Terminal before persistent routing is restored; old and new cost
    // paths are never live across the rollback boundary.
    let compensation_started = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let compensation_succeeded = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let compensation_error = Arc::new(Mutex::new(None::<String>));
    let started_in_recovery = Arc::clone(&compensation_started);
    let succeeded_in_recovery = Arc::clone(&compensation_succeeded);
    let error_in_recovery = Arc::clone(&compensation_error);
    let recovery = transition_auth_hosts_under_lock(app, recovery_signed_in, move || {
        started_in_recovery.store(true, std::sync::atomic::Ordering::SeqCst);
        match compensation() {
            Ok(()) => {
                succeeded_in_recovery.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            }
            Err(error) => {
                *error_in_recovery
                    .lock()
                    .map_err(|_| "credential compensation status lock poisoned".to_string())? =
                    Some(error.clone());
                Err(format!("credential compensation failed: {error}"))
            }
        }
    })
    .await;

    match recovery {
        Ok(_) => Err(format!(
            "credential lifecycle unavailable: {failure}; prior credential state restored"
        )),
        Err(recovery)
            if !compensation_started.load(std::sync::atomic::Ordering::SeqCst) =>
        {
            Err(format!(
                "credential lifecycle unavailable: {failure}; recovery failed before compensation, so the current credential state was retained: {recovery}"
            ))
        }
        Err(recovery)
            if !compensation_succeeded.load(std::sync::atomic::Ordering::SeqCst) =>
        {
            let compensation = compensation_error
                .lock()
                .map_err(|_| "credential compensation status lock poisoned".to_string())?
                .clone()
                .unwrap_or_else(|| "unknown compensation failure".to_string());
            Err(format!(
                "credential lifecycle unavailable: {failure}; compensation failed after replacement teardown: {compensation}; recovery remains unavailable: {recovery}"
            ))
        }
        Err(recovery) => Err(format!(
            "credential lifecycle unavailable: {failure}; prior credential state restored but recovery generation failed: {recovery}"
        )),
    }
}

async fn transition_auth_hosts_with_mutation_and_wait<F>(
    app: &tauri::AppHandle,
    signed_in: bool,
    mutation: F,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
{
    let app = app.clone();
    run_owned_restart_transaction(move || async move {
        transition_auth_hosts_under_lock(&app, signed_in, mutation).await
    })
    .await
}

async fn transition_auth_hosts_under_lock<F, R>(
    app: &tauri::AppHandle<R>,
    signed_in: bool,
    mutation: F,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String> + Send,
    R: tauri::Runtime,
{
    match transition_auth_hosts_under_lock_with_ready_precommit(
        app,
        signed_in,
        mutation,
        |app, generation| {
            app.emit(
                CREDENTIALS_SIDECAR_RESTARTED_EVENT,
                json!({ "generation": generation }),
            )
            .map_err(|error| format!("emit credential restart ready: {error}"))
        },
    )
    .await
    {
        Ok(outcome) => Ok(outcome.generation()),
        Err(TransitionAttemptFailure::Precommit(error)) => Err(error),
        Err(TransitionAttemptFailure::Committed(failure)) => {
            let generation = failure.generation;
            let committed_intent = failure.committed_intent;
            let error = format!(
                "credential lifecycle generation {generation} committed but is degraded during {:?}: {}",
                failure.failed_phase, failure.message
            );
            schedule_auth_forward_recovery(
                app.clone(),
                signed_in,
                generation,
                committed_intent,
                None,
            );
            Err(error)
        }
    }
}

fn schedule_auth_forward_recovery<R>(
    app: tauri::AppHandle<R>,
    signed_in: bool,
    committed_generation: u64,
    committed_intent: CommittedAuthIntentToken,
    correlation: Option<AuthLifecycleCorrelation>,
) where
    R: tauri::Runtime,
{
    tauri::async_runtime::spawn(async move {
        let app_for_transaction = app.clone();
        let app_for_failure = app.clone();
        let success_correlation = correlation.clone();
        let failure_correlation = correlation.clone();
        let execution = run_owned_auth_forward_recovery(
            committed_intent,
            signed_in,
            move || async move {
                let recovery = transition_auth_hosts_under_lock_with_ready_precommit(
                    &app_for_transaction,
                    signed_in,
                    || Ok(()),
                    move |app, generation| {
                        app.emit(
                            CREDENTIALS_SIDECAR_RESTARTED_EVENT,
                            auth_forward_recovery_success_payload(
                                generation,
                                committed_generation,
                                success_correlation.as_ref(),
                            ),
                        )
                        .map_err(|error| {
                            format!("emit credential forward-recovery ready: {error}")
                        })
                    },
                )
                .await
                .map(|outcome| outcome.generation())
                .map_err(|failure| match failure {
                    TransitionAttemptFailure::Precommit(error) => error,
                    TransitionAttemptFailure::Committed(failure) => format!(
                        "generation {} failed during {:?}: {}",
                        failure.generation, failure.failed_phase, failure.message
                    ),
                });

                match recovery {
                    Ok(generation) => eprintln!(
                        "[auth] credential lifecycle generation {committed_generation} recovered as ready generation {generation}"
                    ),
                    Err(error) => {
                        let degradation = AuthLifecycleDegradation {
                            failed_phase: AuthLifecycleFailedPhase::ForwardRecovery,
                            code: "AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED".to_string(),
                            recovery_state: AuthLifecycleRecoveryState::Exhausted,
                            retryable: false,
                            message: format!(
                                "Credential change was committed, but automatic host recovery did not complete: {error}"
                            ),
                        };
                        if let Err(emit_error) = app_for_failure.emit(
                            CREDENTIALS_SIDECAR_RECOVERY_REQUIRED_EVENT,
                            auth_forward_recovery_required_payload(
                                committed_generation,
                                &degradation,
                                failure_correlation.as_ref(),
                            ),
                        ) {
                            eprintln!(
                                "[auth] failed to emit credential recovery-required event: {emit_error}"
                            );
                        }
                    }
                }
            },
        )
        .await;

        match execution {
            Ok(AuthForwardRecoveryExecution::Executed)
            | Ok(AuthForwardRecoveryExecution::Superseded) => {}
            Err(error) => {
                eprintln!("[auth] credential forward-recovery coordinator failed: {error}")
            }
        }
    });
}

async fn cleanup_replacement_hosts(
    manager: Arc<tokio::sync::Mutex<crate::sidecar::SidecarManager>>,
    cron: Arc<tokio::sync::Mutex<CronServiceManager>>,
    bot: Arc<tokio::sync::Mutex<BotServiceManager>>,
) -> Vec<String> {
    let mut failures = Vec::new();
    if let Err(error) = manager.lock().await.stop().await {
        failures.push(format!("manager cleanup failed: {error}"));
    }
    if let Err(error) = CronServiceManager::shutdown_managed(cron).await {
        failures.push(format!("cron cleanup failed: {error}"));
    }
    if let Err(error) = BotServiceManager::shutdown_managed(bot).await {
        failures.push(format!("bot cleanup failed: {error}"));
    }
    failures
}

async fn precommit_failure_after_replacement_start(
    error: String,
    manager: Arc<tokio::sync::Mutex<crate::sidecar::SidecarManager>>,
    cron: Arc<tokio::sync::Mutex<CronServiceManager>>,
    bot: Arc<tokio::sync::Mutex<BotServiceManager>>,
) -> TransitionAttemptFailure {
    let cleanup_failures = cleanup_replacement_hosts(manager, cron, bot).await;
    if cleanup_failures.is_empty() {
        TransitionAttemptFailure::Precommit(error)
    } else {
        TransitionAttemptFailure::Precommit(format!(
            "{error}; replacement cleanup was not fully confirmed: {}",
            cleanup_failures.join("; ")
        ))
    }
}

fn committed_failure_with_cleanup(
    generation: u64,
    committed_intent: CommittedAuthIntentToken,
    failed_phase: AuthLifecycleFailedPhase,
    code: &'static str,
    error: String,
    cleanup_failures: Vec<String>,
) -> TransitionAttemptFailure {
    let message = if cleanup_failures.is_empty() {
        error
    } else {
        format!(
            "{error}; replacement cleanup was not fully confirmed: {}",
            cleanup_failures.join("; ")
        )
    };
    TransitionAttemptFailure::Committed(CommittedLifecycleFailure {
        generation,
        committed_intent,
        failed_phase,
        code,
        message,
    })
}

async fn transition_auth_hosts_under_lock_with_ready_precommit<F, R, P>(
    app: &tauri::AppHandle<R>,
    signed_in: bool,
    mutation: F,
    ready_precommit: P,
) -> Result<CredentialLifecycleOutcome, TransitionAttemptFailure>
where
    F: FnOnce() -> Result<(), String> + Send,
    R: tauri::Runtime,
    P: FnOnce(&tauri::AppHandle<R>, u64) -> Result<(), String>,
{
    // Resolve every required root before emitting, fencing, or mutating. A
    // partially configured app must fail without changing lifecycle state.
    let app_state = app
        .try_state::<crate::state::AppState>()
        .ok_or_else(|| "credential restart unavailable: AppState is not registered".to_string())
        .map_err(TransitionAttemptFailure::precommit)?;
    let manager = app
        .try_state::<Arc<tokio::sync::Mutex<crate::sidecar::SidecarManager>>>()
        .ok_or_else(|| "credential restart unavailable: manager host is not registered".to_string())
        .map_err(TransitionAttemptFailure::precommit)?;
    let cron = app
        .try_state::<Arc<tokio::sync::Mutex<CronServiceManager>>>()
        .ok_or_else(|| "credential restart unavailable: cron host is not registered".to_string())
        .map_err(TransitionAttemptFailure::precommit)?;
    let bot = app
        .try_state::<Arc<tokio::sync::Mutex<BotServiceManager>>>()
        .ok_or_else(|| "credential restart unavailable: bot host is not registered".to_string())
        .map_err(TransitionAttemptFailure::precommit)?;

    let generation = crate::sidecar::config::next_host_generation()
        .map_err(TransitionAttemptFailure::precommit)?;
    app.emit(
        CREDENTIALS_SIDECAR_RESTARTING_EVENT,
        json!({ "generation": generation }),
    )
    .map_err(|error| format!("emit credential restart begin: {error}"))
    .map_err(TransitionAttemptFailure::precommit)?;

    // The registry fence is the first execution boundary. It is acquired
    // before credential mutation, so no query can be born against a transient
    // auth/cost configuration. A dropped permit remains fail-closed and is
    // recoverable only through a fresh serialized drain.
    let registry_restart = app_state
        .sidecar_registry
        .drain_for_restart()
        .await
        .map_err(|errors| {
            format!(
                "credential restart unavailable: registry drain failed: {}",
                errors.join("; ")
            )
        })
        .map_err(TransitionAttemptFailure::precommit)?;

    // Fence local extractor births before any credential/identity mutation and
    // wait for exact Terminal from the prior extractor generation. Every
    // failure path below deliberately leaves the sealed receipt fenced.
    let extractor_restart = crate::memory::indexer::fence_advance_and_drain_node_extractors()
        .await
        .map_err(|error| {
            TransitionAttemptFailure::precommit(format!(
                "credential restart unavailable: local extractor drain failed: {error}"
            ))
        })?;

    // Stop every eager root while the old credentials are still authoritative.
    // Only after exact Terminal from all four roots may the mutation become
    // visible, eliminating mixed-generation provider and billing calls.
    {
        let mut host = manager.lock().await;
        host.stop()
            .await
            .map_err(|error| {
                format!("credential restart unavailable: manager shutdown failed: {error}")
            })
            .map_err(TransitionAttemptFailure::precommit)?;
    }

    CronServiceManager::shutdown_managed(cron.inner().clone())
        .await
        .map_err(|error| format!("credential restart unavailable: cron shutdown failed: {error}"))
        .map_err(TransitionAttemptFailure::precommit)?;

    BotServiceManager::shutdown_managed(bot.inner().clone())
        .await
        .map_err(|error| format!("credential restart unavailable: bot shutdown failed: {error}"))
        .map_err(TransitionAttemptFailure::precommit)?;

    mutation().map_err(TransitionAttemptFailure::precommit)?;

    if signed_in {
        let manager_start = {
            let mut host = manager.lock().await;
            host.start().await
        };
        if let Err(error) = manager_start {
            return Err(precommit_failure_after_replacement_start(
                error,
                manager.inner().clone(),
                cron.inner().clone(),
                bot.inner().clone(),
            )
            .await);
        }
    }

    let cron_path = {
        let mut host = cron.lock().await;
        host.reset_restart_count();
        if signed_in {
            // None ⇒ the profile DB is not the active publication yet (first
            // sign-in while still booted on the legacy root DB, or an account
            // switch mid-flight). Background-host activation is deferred to
            // `set_active_vault`, which (re)starts cron and bot after it
            // republishes. Failing the transaction here would deadlock sign-in
            // against the vault migration UI, which only renders after auth.
            host.resolve_vault_db_path()
        } else {
            None
        }
    };
    // Signed in with a publication that IS this uid's profile DB — the only
    // state in which in-transaction background-host activation may run (and
    // then must produce running hosts). Otherwise `set_active_vault` owns the
    // bring-up after it moves the publication.
    let vault_activated_for_uid = cron_path.is_some();

    let mut prepared_cron = if let Some(cron_path) = cron_path {
        match CronServiceManager::prepare_for_activation(cron.inner().clone(), cron_path).await {
            Ok(prepared) => Some(prepared),
            Err(error) => {
                return Err(precommit_failure_after_replacement_start(
                    error,
                    manager.inner().clone(),
                    cron.inner().clone(),
                    bot.inner().clone(),
                )
                .await);
            }
        }
    } else {
        None
    };
    bot.lock().await.reset_restart_count();
    // Bot activation is deferred alongside cron until vault activation has
    // made this uid's profile DB the publication (see `vault_activated_for_uid`).
    let mut prepared_bot = if signed_in && vault_activated_for_uid {
        match BotServiceManager::prepare_for_activation(bot.inner().clone()).await {
            Ok(prepared) => Some(prepared),
            Err(error) => {
                let mut message = error;
                if let Some(prepared) = prepared_cron.take() {
                    if let Err(cleanup) =
                        CronServiceManager::abort_prepared(cron.inner().clone(), prepared).await
                    {
                        message = format!(
                            "{message}; prepared cron cleanup was not confirmed: {cleanup}"
                        );
                    }
                }
                return Err(precommit_failure_after_replacement_start(
                    message,
                    manager.inner().clone(),
                    cron.inner().clone(),
                    bot.inner().clone(),
                )
                .await);
            }
        }
    } else {
        None
    };

    // LOGICAL COMMIT: publishing this exact desired auth intent makes the
    // credential mutation authoritative. For a signed-in generation, both
    // eager stateful hosts are strict-Ready but still inert and unpublished.
    // For sign-out, all old roots are exact-Terminal and no replacement is
    // permitted. Nothing below a successful publication may compensate.
    let committed_intent = match publish_committed_auth_intent_under_lock(signed_in) {
        Ok(committed_intent) => committed_intent,
        Err(error) => {
            let mut message = format!("credential logical commit unavailable: {error}");
            if let Some(prepared) = prepared_bot.take() {
                if let Err(cleanup) =
                    BotServiceManager::abort_prepared(bot.inner().clone(), prepared).await
                {
                    message =
                        format!("{message}; prepared bot cleanup was not confirmed: {cleanup}");
                }
            }
            if let Some(prepared) = prepared_cron.take() {
                if let Err(cleanup) =
                    CronServiceManager::abort_prepared(cron.inner().clone(), prepared).await
                {
                    message =
                        format!("{message}; prepared cron cleanup was not confirmed: {cleanup}");
                }
            }
            return Err(precommit_failure_after_replacement_start(
                message,
                manager.inner().clone(),
                cron.inner().clone(),
                bot.inner().clone(),
            )
            .await);
        }
    };
    if let Some(prepared) = prepared_cron.take() {
        if let Err(error) =
            CronServiceManager::activate_prepared(cron.inner().clone(), prepared).await
        {
            if let Some(prepared) = prepared_bot.take() {
                let _ = BotServiceManager::abort_prepared(bot.inner().clone(), prepared).await;
            }
            let cleanup = cleanup_replacement_hosts(
                manager.inner().clone(),
                cron.inner().clone(),
                bot.inner().clone(),
            )
            .await;
            return Err(committed_failure_with_cleanup(
                generation,
                committed_intent,
                AuthLifecycleFailedPhase::CronActivation,
                "AUTH_LIFECYCLE_CRON_ACTIVATION_FAILED",
                error,
                cleanup,
            ));
        }
    }
    if signed_in && vault_activated_for_uid && !cron.lock().await.is_running() {
        if let Some(prepared) = prepared_bot.take() {
            let _ = BotServiceManager::abort_prepared(bot.inner().clone(), prepared).await;
        }
        let cleanup = cleanup_replacement_hosts(
            manager.inner().clone(),
            cron.inner().clone(),
            bot.inner().clone(),
        )
        .await;
        return Err(committed_failure_with_cleanup(
            generation,
            committed_intent,
            AuthLifecycleFailedPhase::CronActivation,
            "AUTH_LIFECYCLE_CRON_ACTIVATION_FAILED",
            "cron activation returned without a published running host".to_string(),
            cleanup,
        ));
    }

    if let Some(prepared) = prepared_bot.take() {
        if let Err(error) =
            BotServiceManager::activate_prepared(bot.inner().clone(), prepared).await
        {
            let cleanup = cleanup_replacement_hosts(
                manager.inner().clone(),
                cron.inner().clone(),
                bot.inner().clone(),
            )
            .await;
            return Err(committed_failure_with_cleanup(
                generation,
                committed_intent,
                AuthLifecycleFailedPhase::BotActivation,
                "AUTH_LIFECYCLE_BOT_ACTIVATION_FAILED",
                error,
                cleanup,
            ));
        }
    }
    if signed_in && vault_activated_for_uid && !bot.lock().await.is_running() {
        let cleanup = cleanup_replacement_hosts(
            manager.inner().clone(),
            cron.inner().clone(),
            bot.inner().clone(),
        )
        .await;
        return Err(committed_failure_with_cleanup(
            generation,
            committed_intent,
            AuthLifecycleFailedPhase::BotActivation,
            "AUTH_LIFECYCLE_BOT_ACTIVATION_FAILED",
            "bot activation returned without a published running host".to_string(),
            cleanup,
        ));
    }

    let mut ready_event_failed = false;
    let mut extractor_reopen_failed = false;
    let reopen = registry_restart
        .reopen_after(|| {
            let reopen =
                crate::memory::indexer::reopen_node_extractors_after(extractor_restart, || {
                    let result = ready_precommit(app, generation);
                    ready_event_failed = result.is_err();
                    result
                });
            extractor_reopen_failed = reopen.is_err() && !ready_event_failed;
            reopen.map(|_| ())
        })
        .await;
    if let Err(error) = reopen {
        let (failed_phase, code) = if ready_event_failed {
            (
                AuthLifecycleFailedPhase::ReadyEvent,
                "AUTH_LIFECYCLE_READY_EVENT_FAILED",
            )
        } else if extractor_reopen_failed {
            (
                AuthLifecycleFailedPhase::RegistryReopen,
                "AUTH_LIFECYCLE_EXTRACTOR_REOPEN_FAILED",
            )
        } else {
            (
                AuthLifecycleFailedPhase::RegistryReopen,
                "AUTH_LIFECYCLE_REGISTRY_REOPEN_FAILED",
            )
        };
        let cleanup = cleanup_replacement_hosts(
            manager.inner().clone(),
            cron.inner().clone(),
            bot.inner().clone(),
        )
        .await;
        return Err(committed_failure_with_cleanup(
            generation,
            committed_intent,
            failed_phase,
            code,
            error,
            cleanup,
        ));
    }
    Ok(CredentialLifecycleOutcome::ready(generation))
}

#[cfg(test)]
mod restart_transaction_tests {
    use super::{
        auth_forward_recovery_required_payload, auth_forward_recovery_success_payload,
        lock_restart_transaction, publish_committed_auth_intent_under_lock,
        run_owned_auth_forward_recovery, run_owned_restart_transaction,
        AuthForwardRecoveryExecution, AuthLifecycleCorrelation, AuthLifecycleDegradation,
        AuthLifecycleFailedPhase, AuthLifecycleReceipt, AuthLifecycleRecoveryState,
        CredentialLifecycleOutcome,
    };
    use crate::sidecar::host_process::test_support;
    use serde_json::json;
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    };

    /// Narrow guard for tests that publish/claim `COMMITTED_AUTH_INTENT`
    /// tokens directly.
    ///
    /// Every test below that touches the process-global `RESTART_LOCK` or
    /// committed-intent state must ALSO hold
    /// `test_support::serialize_root_lifecycle()` — the cross-module guard
    /// each `host_process_migration_contract` and shutdown-contract test
    /// holds for its full duration. Without it, a committing host-contract
    /// test publishes a newer intent between a publish and its recovery
    /// claim here (both recoveries then classify Superseded), and this
    /// module's 1-second timing budgets starve behind a host test legally
    /// holding the restart lock for multiple seconds (the extractor-drain
    /// contract holds it for ~5s by design). Both were observed as
    /// parallel-run flakes.
    static INTENT_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[test]
    fn auth_lifecycle_receipts_serialize_as_the_exact_closed_frontend_union() {
        let ready = AuthLifecycleReceipt::from_outcome(
            "attempt-ready".to_string(),
            "7".to_string(),
            CredentialLifecycleOutcome::ready(41),
        );
        assert_eq!(
            serde_json::to_value(ready).unwrap(),
            json!({
                "attemptId": "attempt-ready",
                "requestedGeneration": "7",
                "readyGeneration": 41,
                "status": "ready",
            })
        );

        let degraded = AuthLifecycleReceipt::from_outcome(
            "attempt-degraded".to_string(),
            "8".to_string(),
            CredentialLifecycleOutcome::CommittedDegraded {
                generation: 42,
                degradation: AuthLifecycleDegradation {
                    failed_phase: AuthLifecycleFailedPhase::BotActivation,
                    code: "BOT_ACTIVATION_FAILED".to_string(),
                    recovery_state: AuthLifecycleRecoveryState::Scheduled,
                    retryable: true,
                    message: "Bot activation failed; forward recovery scheduled".to_string(),
                },
            },
        );
        assert_eq!(
            serde_json::to_value(degraded).unwrap(),
            json!({
                "attemptId": "attempt-degraded",
                "requestedGeneration": "8",
                "committedGeneration": 42,
                "readyGeneration": null,
                "status": "committedDegraded",
                "degradation": {
                    "failedPhase": "botActivation",
                    "code": "BOT_ACTIVATION_FAILED",
                    "recoveryState": "scheduled",
                    "retryable": true,
                    "message": "Bot activation failed; forward recovery scheduled",
                },
            })
        );
    }

    #[test]
    fn structured_forward_recovery_success_serializes_the_exact_auth_binding() {
        let payload = auth_forward_recovery_success_payload(
            43,
            42,
            Some(&AuthLifecycleCorrelation {
                attempt_id: "20000000-0000-4000-8000-000000000002".to_string(),
                requested_generation: "1700000000001".to_string(),
            }),
        );

        assert_eq!(
            payload,
            json!({
                "attemptId": "20000000-0000-4000-8000-000000000002",
                "requestedGeneration": "1700000000001",
                "generation": 43,
                "recoveredCommittedGeneration": 42,
            })
        );
    }

    #[test]
    fn structured_forward_recovery_exhaustion_serializes_the_exact_auth_binding() {
        let degradation = AuthLifecycleDegradation {
            failed_phase: AuthLifecycleFailedPhase::ForwardRecovery,
            code: "AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED".to_string(),
            recovery_state: AuthLifecycleRecoveryState::Exhausted,
            retryable: false,
            message: "Automatic recovery is exhausted".to_string(),
        };
        let payload = auth_forward_recovery_required_payload(
            42,
            &degradation,
            Some(&AuthLifecycleCorrelation {
                attempt_id: "20000000-0000-4000-8000-000000000002".to_string(),
                requested_generation: "1700000000001".to_string(),
            }),
        );

        assert_eq!(
            payload,
            json!({
                "attemptId": "20000000-0000-4000-8000-000000000002",
                "requestedGeneration": "1700000000001",
                "committedGeneration": 42,
                "degradation": {
                    "failedPhase": "forwardRecovery",
                    "code": "AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED",
                    "recoveryState": "exhausted",
                    "retryable": false,
                    "message": "Automatic recovery is exhausted",
                },
            })
        );
    }

    #[test]
    fn legacy_forward_recovery_payloads_omit_auth_binding_fields() {
        let degradation = AuthLifecycleDegradation {
            failed_phase: AuthLifecycleFailedPhase::ForwardRecovery,
            code: "AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED".to_string(),
            recovery_state: AuthLifecycleRecoveryState::Exhausted,
            retryable: false,
            message: "Automatic recovery is exhausted".to_string(),
        };

        assert_eq!(
            auth_forward_recovery_success_payload(43, 42, None),
            json!({
                "generation": 43,
                "recoveredCommittedGeneration": 42,
            })
        );
        assert_eq!(
            auth_forward_recovery_required_payload(42, &degradation, None),
            json!({
                "committedGeneration": 42,
                "degradation": {
                    "failedPhase": "forwardRecovery",
                    "code": "AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED",
                    "recoveryState": "exhausted",
                    "retryable": false,
                    "message": "Automatic recovery is exhausted",
                },
            })
        );
    }

    #[test]
    fn legacy_lifecycle_callers_never_flatten_committed_degraded_into_ready() {
        assert_eq!(
            CredentialLifecycleOutcome::ready(91).into_ready_generation(),
            Ok(91)
        );

        let error = CredentialLifecycleOutcome::CommittedDegraded {
            generation: 92,
            degradation: AuthLifecycleDegradation {
                failed_phase: AuthLifecycleFailedPhase::RegistryReopen,
                code: "AUTH_LIFECYCLE_REGISTRY_REOPEN_FAILED".to_string(),
                recovery_state: AuthLifecycleRecoveryState::Scheduled,
                retryable: true,
                message: "registry remains fenced".to_string(),
            },
        }
        .into_ready_generation()
        .expect_err("committed degraded is not a ready legacy generation");

        assert!(error.contains("committed as generation 92"));
        assert!(error.contains("hosts are not ready"));
        assert!(error.contains("AUTH_LIFECYCLE_REGISTRY_REOPEN_FAILED"));
        assert!(error.contains("registry remains fenced"));
    }

    #[tokio::test]
    async fn stale_forward_recovery_cannot_act_after_newer_committed_intent() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _intent_test = INTENT_TEST_LOCK.lock().await;
        let transaction = lock_restart_transaction().await;
        let intent_a = publish_committed_auth_intent_under_lock(true)
            .expect("intent A must publish at logical commit");
        let intent_b = publish_committed_auth_intent_under_lock(false)
            .expect("intent B must publish at its later logical commit");
        assert!(intent_b.epoch() > intent_a.epoch());
        drop(transaction);

        let root_operations = Arc::new(AtomicUsize::new(0));
        let root_terminations = Arc::new(AtomicUsize::new(0));
        let emitted_events = Arc::new(AtomicUsize::new(0));
        let root_operations_in_recovery = Arc::clone(&root_operations);
        let root_terminations_in_recovery = Arc::clone(&root_terminations);
        let emitted_events_in_recovery = Arc::clone(&emitted_events);

        let result = run_owned_auth_forward_recovery(intent_a, true, move || async move {
            root_operations_in_recovery.fetch_add(1, Ordering::SeqCst);
            root_terminations_in_recovery.fetch_add(1, Ordering::SeqCst);
            emitted_events_in_recovery.fetch_add(1, Ordering::SeqCst);
        })
        .await
        .expect("stale recovery classification must not fail");

        assert_eq!(result, AuthForwardRecoveryExecution::Superseded);
        assert_eq!(root_operations.load(Ordering::SeqCst), 0);
        assert_eq!(root_terminations.load(Ordering::SeqCst), 0);
        assert_eq!(emitted_events.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn current_forward_recovery_claims_token_and_executes_exactly_once() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _intent_test = INTENT_TEST_LOCK.lock().await;
        let transaction = lock_restart_transaction().await;
        let intent_a = publish_committed_auth_intent_under_lock(true)
            .expect("intent A must publish at logical commit");
        drop(transaction);

        let root_operations = Arc::new(AtomicUsize::new(0));
        let first_root_operations = Arc::clone(&root_operations);
        let second_root_operations = Arc::clone(&root_operations);
        let first = run_owned_auth_forward_recovery(intent_a, true, move || async move {
            first_root_operations.fetch_add(1, Ordering::SeqCst);
        });
        let second = run_owned_auth_forward_recovery(intent_a, true, move || async move {
            second_root_operations.fetch_add(1, Ordering::SeqCst);
        });
        let (first, second) = tokio::join!(first, second);
        let outcomes = [
            first.expect("first recovery executor must classify"),
            second.expect("second recovery executor must classify"),
        ];

        assert_eq!(
            outcomes
                .iter()
                .filter(|outcome| **outcome == AuthForwardRecoveryExecution::Executed)
                .count(),
            1
        );
        assert_eq!(
            outcomes
                .iter()
                .filter(|outcome| **outcome == AuthForwardRecoveryExecution::Superseded)
                .count(),
            1
        );
        assert_eq!(root_operations.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn compensation_window_rejects_every_concurrent_lifecycle_root() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let first_transaction = lock_restart_transaction().await;
        let second_acquired = Arc::new(AtomicBool::new(false));
        let second_acquired_in_task = second_acquired.clone();
        let second_started = Arc::new(tokio::sync::Notify::new());
        let second_started_in_task = second_started.clone();
        let waiter = tokio::spawn(async move {
            second_started_in_task.notify_one();
            let _second_transaction = lock_restart_transaction().await;
            second_acquired_in_task.store(true, Ordering::SeqCst);
        });

        second_started.notified().await;
        tokio::task::yield_now().await;
        assert!(
            !second_acquired.load(Ordering::SeqCst),
            "auth/device/bot/provider lifecycle roots must wait through compensation"
        );
        drop(first_transaction);
        waiter.await.unwrap();
        assert!(second_acquired.load(Ordering::SeqCst));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn caller_cancellation_detaches_but_does_not_cancel_owned_transaction() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let completed = Arc::new(AtomicBool::new(false));
        let entered_in_transaction = entered.clone();
        let release_in_transaction = release.clone();
        let completed_in_transaction = completed.clone();

        let requester = tokio::spawn(run_owned_restart_transaction(move || async move {
            entered_in_transaction.notify_one();
            release_in_transaction.notified().await;
            completed_in_transaction.store(true, Ordering::SeqCst);
            Ok::<_, String>(())
        }));

        tokio::time::timeout(std::time::Duration::from_secs(1), entered.notified())
            .await
            .expect("owned transaction never started");
        requester.abort();
        assert!(requester.await.unwrap_err().is_cancelled());

        release.notify_one();
        let next_transaction = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            lock_restart_transaction(),
        )
        .await
        .expect("detached transaction did not finish and release the lifecycle lock");
        assert!(completed.load(Ordering::SeqCst));
        drop(next_transaction);
    }
}

/// Re-run the in-process agents loader after an auth/vault identity change.
/// Mirrors `trigger_mcp_oauth_reset_for_auth`: a soft IPC broadcast (no
/// sidecar restart) that prompts the sidecar to reconcile the `agents` DB
/// table against the new vault's `<vault>/agents/` folder. Idempotent
/// (initLoader upserts each row by id per locked decision D7), so concurrent
/// triggers are safe.
fn trigger_agents_reload_for_auth(app: &tauri::AppHandle, signed_in: bool) {
    let new_vault_root = if signed_in {
        app.try_state::<crate::vault::ActiveVaultState>()
            .and_then(|state| {
                state.0.lock().ok().and_then(|guard| {
                    guard
                        .as_ref()
                        .map(|paths| paths.vault_root.to_string_lossy().to_string())
                })
            })
    } else {
        None
    };

    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(app_state) = app_clone.try_state::<crate::state::AppState>() {
            let line = json!({
                "type": "agents_reload",
                "new_vault_root": new_vault_root,
            })
            .to_string();
            app_state.sidecar_registry.broadcast_ipc(line).await;
            eprintln!("[auth] Broadcast agents_reload after auth change");
        }
    });
}

/// Reset the sidecar MCP OAuth singleton after an auth/vault identity change.
/// This is lighter than a full sidecar restart and specifically clears any
/// provider/token-store state still rooted at the previous vault.
fn trigger_mcp_oauth_reset_for_auth(app: &tauri::AppHandle, signed_in: bool) {
    let new_vault_root = if signed_in {
        app.try_state::<crate::vault::ActiveVaultState>()
            .and_then(|state| {
                state.0.lock().ok().and_then(|guard| {
                    guard
                        .as_ref()
                        .map(|paths| paths.vault_root.to_string_lossy().to_string())
                })
            })
    } else {
        None
    };

    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(app_state) = app_clone.try_state::<crate::state::AppState>() {
            let line = json!({
                "type": "mcp_oauth_reset",
                "new_vault_root": new_vault_root,
            })
            .to_string();
            app_state.sidecar_registry.broadcast_ipc(line).await;
            eprintln!("[auth] Broadcast mcp_oauth_reset after auth change");
        }
    });
}

/// Prewarm the long-lived `__system__` control-plane sidecar after sign-in
/// (P1-1, PLAN-mcp-production-grade-connection). OAuth/status/enumeration
/// commands route through `__system__`; without a prewarm, the FIRST connector
/// "Sign in" from Studio pays the full ~8-15s cold Node + SDK boot. Spawning it
/// here — AFTER `set_firebase_auth` has set FIREBASE_UID — means it boots with
/// the new vault's `ORION_VAULT_ROOT`, so its OAuth singleton is correctly
/// rooted from birth (no `mcp_oauth_reset` needed; dodges the unrooted-singleton
/// hazard of a boot-time prewarm). Best-effort: a failed prewarm just falls back
/// to the on-demand spawn + readiness wait (P0-2). Fires on fresh sign-in AND on
/// app launch with persisted auth (both hit the `uid_changed` branch), but NOT
/// on plain token refresh.
fn trigger_oauth_sidecar_prewarm_for_auth(app: &tauri::AppHandle) {
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(app_state) = app_clone.try_state::<crate::state::AppState>() {
            match app_state.sidecar_registry.get_or_spawn("__system__").await {
                Ok(()) => {
                    let ready = app_state
                        .sidecar_registry
                        .await_ready("__system__", std::time::Duration::from_secs(30))
                        .await;
                    eprintln!(
                        "[auth] Prewarmed __system__ control-plane sidecar (ready={})",
                        ready
                    );
                }
                Err(e) => {
                    eprintln!(
                        "[auth] __system__ prewarm failed (non-fatal, will spawn on demand): {}",
                        e
                    );
                }
            }
        }
    });
}

/// Store Firebase auth credentials in memory.
/// Called by frontend on every auth state change and token refresh.
///
/// B8: Also restarts the cron service so background jobs use the new entity ID.
#[tauri::command]
pub async fn set_firebase_auth(
    token: String,
    uid: String,
    email: Option<String>,
    attempt_id: Option<String>,
    generation: Option<String>,
    app: tauri::AppHandle,
) -> Result<AuthLifecycleReceipt, String> {
    let (attempt_id, requested_generation) =
        validate_auth_lifecycle_binding(attempt_id, generation)?;
    let recovery_correlation =
        AuthLifecycleCorrelation::from_binding(&attempt_id, &requested_generation);
    let app_for_transaction = app.clone();
    let outcome = run_owned_restart_transaction(move || async move {
        let prior = snapshot_auth_state()?;
        let prior_signed_in = prior.uid.is_some();
        let uid_changed = prior.uid.as_deref() != Some(&uid);
        let mutation_uid = uid.clone();
        let mutation_email = email.clone();
        let outcome = transition_auth_hosts_with_compensation_under_lock_and_correlation(
            &app_for_transaction,
            true,
            prior_signed_in,
            move || {
                *FIREBASE_TOKEN.lock().map_err(|e| e.to_string())? = Some(token);
                *FIREBASE_UID.lock().map_err(|e| e.to_string())? = Some(mutation_uid.clone());
                *FIREBASE_EMAIL.lock().map_err(|e| e.to_string())? = mutation_email.clone();
                eprintln!(
                    "[auth] Firebase auth set: uid={}... email={}",
                    &mutation_uid[..8.min(mutation_uid.len())],
                    mutation_email.as_deref().unwrap_or("(none)")
                );
                Ok(())
            },
            move || restore_auth_state(prior),
            recovery_correlation,
        )
        .await?;

        if uid_changed && matches!(&outcome, CredentialLifecycleOutcome::Ready { .. }) {
            eprintln!("[auth] UID changed — host generation is ready for new entity");
            trigger_mcp_oauth_reset_for_auth(&app_for_transaction, true);
            trigger_agents_reload_for_auth(&app_for_transaction, true);
            // P1-1: warm the OAuth control-plane sidecar so the first connector
            // sign-in is instant (must run AFTER the auth state above is set so the
            // sidecar boots with the correct vault root).
            trigger_oauth_sidecar_prewarm_for_auth(&app_for_transaction);
        }
        Ok(outcome)
    })
    .await?;

    Ok(AuthLifecycleReceipt::from_outcome(
        attempt_id,
        requested_generation,
        outcome,
    ))
}

/// Clear Firebase auth credentials from memory.
/// Called on sign-out.
///
/// B8: Also restarts the cron service so background jobs stop using the old entity ID.
/// Vault: Kills all active sidecars so they restart with fresh env (no stale FIREBASE_UID).
#[tauri::command]
pub async fn clear_firebase_auth(
    attempt_id: Option<String>,
    generation: Option<String>,
    app: tauri::AppHandle,
) -> Result<AuthLifecycleReceipt, String> {
    let (attempt_id, requested_generation) =
        validate_auth_lifecycle_binding(attempt_id, generation)?;
    let recovery_correlation =
        AuthLifecycleCorrelation::from_binding(&attempt_id, &requested_generation);
    let app_for_transaction = app.clone();
    let outcome = run_owned_restart_transaction(move || async move {
        let prior = snapshot_auth_state()?;
        let prior_signed_in = prior.uid.is_some();
        let outcome = transition_auth_hosts_with_compensation_under_lock_and_correlation(
            &app_for_transaction,
            false,
            prior_signed_in,
            || {
                *FIREBASE_TOKEN.lock().map_err(|e| e.to_string())? = None;
                *FIREBASE_UID.lock().map_err(|e| e.to_string())? = None;
                *FIREBASE_EMAIL.lock().map_err(|e| e.to_string())? = None;
                eprintln!("[auth] Firebase auth cleared");
                Ok(())
            },
            move || restore_auth_state(prior),
            recovery_correlation,
        )
        .await?;
        if matches!(&outcome, CredentialLifecycleOutcome::Ready { .. }) {
            // Defensive double-tap: clear process-scoped MCP OAuth state before
            // the owned lifecycle transaction releases app-shutdown serialization.
            trigger_mcp_oauth_reset_for_auth(&app_for_transaction, false);
            // WFS-agent-folder-unification IMPL-005: drop vault-only agent rows.
            // Sidecar will re-run initLoader with no vault, leaving only built-in agents.
            trigger_agents_reload_for_auth(&app_for_transaction, false);
        }
        Ok(outcome)
    })
    .await?;

    Ok(AuthLifecycleReceipt::from_outcome(
        attempt_id,
        requested_generation,
        outcome,
    ))
}

/// Get the current Firebase ID token (for Worker requests).
pub fn get_firebase_token() -> Option<String> {
    FIREBASE_TOKEN.lock().ok()?.clone()
}

/// Get the current Firebase UID.
pub fn get_firebase_uid() -> Option<String> {
    FIREBASE_UID.lock().ok()?.clone()
}

/// Get the current Firebase email.
pub fn get_firebase_email() -> Option<String> {
    FIREBASE_EMAIL.lock().ok()?.clone()
}

/// Set Firebase UID directly (test only). Bypasses cron restart logic.
#[cfg(test)]
pub fn set_firebase_uid_for_test(uid: Option<String>) {
    *FIREBASE_UID.lock().unwrap() = uid;
}

#[cfg(test)]
mod tests {
    use super::should_cold_restart;

    /// A cold restart (3-process restart) is required for an Anthropic
    /// credential change. The SDK freezes ANTHROPIC_* env at spawn.
    #[test]
    fn should_cold_restart_is_true_for_anthropic() {
        assert!(should_cold_restart("anthropic"));
    }

    /// All-cold-restart contract (Spec 0, PR #486 — the VAL-013 hot-swap path
    /// was deleted): Pi providers receive credentials only at host birth, so
    /// every credential-backed provider crosses the same restart barrier.
    #[test]
    fn should_cold_restart_is_true_for_pi_providers() {
        for provider in [
            "openai",
            "google",
            "xai",
            "openrouter",
            "mistral",
            "groq",
            "deepseek",
            "cerebras",
        ] {
            assert!(
                should_cold_restart(provider),
                "{provider} MUST cold-restart — credentials are frozen at host birth (all-cold-restart contract)"
            );
        }
    }

    /// An unknown/empty slug must not trigger a cold restart either.
    #[test]
    fn should_cold_restart_is_false_for_unknown_provider() {
        assert!(!should_cold_restart(""));
        assert!(!should_cold_restart("not-a-real-provider"));
    }
}

#[cfg(test)]
mod host_process_migration_contract {
    use super::*;
    use crate::sidecar::host_process::{test_support, HostProcessOwner};
    use crate::sidecar::{BotServiceManager, CronServiceManager, SidecarManager};
    use crate::state::AppState;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};

    #[derive(Clone, Copy)]
    enum FailingRoot {
        Registry,
        Manager,
        Cron,
        Bot,
    }

    struct AuthHostHarness {
        app: tauri::App<MockRuntime>,
        registry_driver: test_support::ControlledHostProcess,
        manager_driver: test_support::ControlledHostProcess,
        cron_driver: test_support::ControlledHostProcess,
        bot_driver: test_support::ControlledHostProcess,
    }

    struct NodeExtractorFenceReset;

    impl NodeExtractorFenceReset {
        fn install() -> Self {
            crate::memory::indexer::reset_node_extractor_lifecycle_to_quiescent_for_test();
            Self
        }
    }

    impl Drop for NodeExtractorFenceReset {
        fn drop(&mut self) {
            crate::memory::indexer::reset_node_extractor_lifecycle_to_quiescent_for_test();
        }
    }

    async fn controlled_parts(
        owner: HostProcessOwner,
    ) -> (
        crate::sidecar::host_process::HostProcessControl,
        test_support::ControlledHostProcess,
    ) {
        let (unpublished, driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        (control, driver)
    }

    async fn auth_host_harness() -> AuthHostHarness {
        let (registry_control, registry_driver) =
            controlled_parts(HostProcessOwner::new(8_501).unwrap()).await;
        let (manager_control, manager_driver) =
            controlled_parts(HostProcessOwner::new(8_502).unwrap()).await;
        let (cron_control, cron_driver) =
            controlled_parts(HostProcessOwner::new(8_503).unwrap()).await;
        let (bot_control, bot_driver) =
            controlled_parts(HostProcessOwner::new(8_504).unwrap()).await;

        let app_state = AppState::with_max_sidecars(2);
        app_state
            .sidecar_registry
            .insert_host_process_for_contract("auth-registry", 1, registry_control)
            .await;
        let manager = Arc::new(tokio::sync::Mutex::new(SidecarManager::new()));
        let (manager_tx, _manager_rx) = tokio::sync::mpsc::channel(1);
        manager
            .lock()
            .await
            .install_host_process_for_contract(manager_control, manager_tx)
            .await;
        let cron = Arc::new(tokio::sync::Mutex::new(CronServiceManager::new()));
        let (cron_tx, _cron_rx) = tokio::sync::mpsc::channel(1);
        cron.lock()
            .await
            .install_host_process_for_contract(cron_control, cron_tx);
        let bot = Arc::new(tokio::sync::Mutex::new(BotServiceManager::new()));
        let (bot_tx, _bot_rx) = tokio::sync::mpsc::channel(1);
        bot.lock()
            .await
            .install_host_process_for_contract(bot_control, bot_tx);

        let app = mock_builder()
            .manage(app_state)
            .manage(manager)
            .manage(cron)
            .manage(bot)
            .build(mock_context(noop_assets()))
            .unwrap();
        AuthHostHarness {
            app,
            registry_driver,
            manager_driver,
            cron_driver,
            bot_driver,
        }
    }

    async fn assert_failure_propagates(failing: FailingRoot, expected: &str) {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();
        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);
        let transition = transition_auth_hosts_under_lock(&app_handle, false, move || {
            mutation_ran_in_transition.store(true, Ordering::SeqCst);
            Ok(())
        });
        let drive = async {
            match failing {
                FailingRoot::Registry => {
                    harness.registry_driver.answer_unconfirmed(expected).await;
                    harness.manager_driver.assert_no_termination_request();
                    harness.cron_driver.assert_no_termination_request();
                    harness.bot_driver.assert_no_termination_request();
                }
                FailingRoot::Manager => {
                    harness.registry_driver.answer_terminal().await;
                    harness.manager_driver.answer_unconfirmed(expected).await;
                    harness.cron_driver.assert_no_termination_request();
                    harness.bot_driver.assert_no_termination_request();
                }
                FailingRoot::Cron => {
                    harness.registry_driver.answer_terminal().await;
                    harness.manager_driver.answer_terminal().await;
                    harness.cron_driver.answer_unconfirmed(expected).await;
                    harness.bot_driver.assert_no_termination_request();
                }
                FailingRoot::Bot => {
                    harness.registry_driver.answer_terminal().await;
                    harness.manager_driver.answer_terminal().await;
                    harness.cron_driver.answer_terminal().await;
                    harness.bot_driver.answer_unconfirmed(expected).await;
                }
            }
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("auth root failure propagation timed out");
        assert!(result.unwrap_err().contains(expected));
        assert!(
            !mutation_ran.load(Ordering::SeqCst),
            "credential mutation must wait for exact Terminal from every old root"
        );

        let app_state = harness.app.state::<AppState>();
        assert!(app_state
            .sidecar_registry
            .get_or_spawn("auth-birth-after-failure")
            .await
            .is_err());

        let counts = [
            harness.registry_driver.termination_requests_observed(),
            harness.manager_driver.termination_requests_observed(),
            harness.cron_driver.termination_requests_observed(),
            harness.bot_driver.termination_requests_observed(),
        ];
        let failing_index = match failing {
            FailingRoot::Registry => 0,
            FailingRoot::Manager => 1,
            FailingRoot::Cron => 2,
            FailingRoot::Bot => 3,
        };
        assert!(counts[..=failing_index].iter().all(|count| *count == 1));
        assert!(counts[failing_index + 1..].iter().all(|count| *count == 0));
    }

    #[tokio::test]
    async fn every_root_termination_failure_propagates_and_stops_later_auth_births() {
        assert_failure_propagates(FailingRoot::Registry, "auth registry failure").await;
        assert_failure_propagates(FailingRoot::Manager, "auth manager failure").await;
        assert_failure_propagates(FailingRoot::Cron, "auth cron failure").await;
        assert_failure_propagates(FailingRoot::Bot, "auth bot failure").await;
    }

    #[tokio::test]
    async fn extractor_drain_timeout_blocks_mutation_and_all_later_root_transitions() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let extractor_admission = crate::memory::indexer::hold_node_extractor_admission_for_test()
            .expect("hold one process-global extractor admission");
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();
        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);

        let started = std::time::Instant::now();
        let transition = transition_auth_hosts_under_lock(&app_handle, false, move || {
            mutation_ran_in_transition.store(true, Ordering::SeqCst);
            Ok(())
        });
        let drive = async {
            harness.registry_driver.answer_terminal().await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(6), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("extractor drain failure exceeded its bounded auth transition");
        let error = result.unwrap_err();
        assert!(error.contains("local extractor drain failed"));
        assert!(error.contains("drain remained unconfirmed after deadline"));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        assert!(!mutation_ran.load(Ordering::SeqCst));
        assert_eq!(harness.registry_driver.termination_requests_observed(), 1);
        harness.manager_driver.assert_no_termination_request();
        harness.cron_driver.assert_no_termination_request();
        harness.bot_driver.assert_no_termination_request();

        let snapshot = crate::memory::indexer::extractor_lifecycle_snapshot();
        assert!(snapshot.fenced);
        assert_eq!(snapshot.admitted, 1);
        assert!(harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .get_or_spawn("auth-birth-after-extractor-timeout")
            .await
            .is_err());
        drop(extractor_admission);
    }

    #[tokio::test]
    async fn successful_signed_out_transition_mutates_only_after_all_roots_stop_and_reopens() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();
        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);

        let transition = transition_auth_hosts_under_lock(&app_handle, false, move || {
            mutation_ran_in_transition.store(true, Ordering::SeqCst);
            Ok(())
        });
        let drive = async {
            harness.registry_driver.answer_terminal().await;
            harness.manager_driver.answer_terminal().await;
            harness.cron_driver.answer_terminal().await;
            harness.bot_driver.answer_terminal().await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("successful signed-out transition timed out");
        result.unwrap();
        assert!(mutation_ran.load(Ordering::SeqCst));
        assert_eq!(harness.registry_driver.termination_requests_observed(), 1);
        assert_eq!(harness.manager_driver.termination_requests_observed(), 1);
        assert_eq!(harness.cron_driver.termination_requests_observed(), 1);
        assert_eq!(harness.bot_driver.termination_requests_observed(), 1);

        harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .get_or_spawn("auth-birth-after-success")
            .await
            .expect("successful auth transition must redeem the registry permit");
    }

    #[tokio::test]
    async fn precommit_replacement_failure_exact_cleans_every_partial_eager_root() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let mut harness = auth_host_harness().await;
        let manager = harness
            .app
            .state::<Arc<tokio::sync::Mutex<SidecarManager>>>()
            .inner()
            .clone();
        let cron = harness
            .app
            .state::<Arc<tokio::sync::Mutex<CronServiceManager>>>()
            .inner()
            .clone();
        let bot = harness
            .app
            .state::<Arc<tokio::sync::Mutex<BotServiceManager>>>()
            .inner()
            .clone();

        let cleanup = precommit_failure_after_replacement_start(
            "bot preparation failed".to_string(),
            manager,
            cron,
            bot,
        );
        let drive = async {
            harness.manager_driver.answer_terminal().await;
            harness.cron_driver.answer_terminal().await;
            harness.bot_driver.answer_terminal().await;
        };
        let (failure, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(cleanup, drive)
        })
        .await
        .expect("precommit replacement cleanup timed out");

        match failure {
            TransitionAttemptFailure::Precommit(error) => {
                assert!(error.contains("bot preparation failed"));
            }
            TransitionAttemptFailure::Committed(_) => {
                panic!("replacement preparation failure must remain precommit")
            }
        }
        harness.registry_driver.assert_no_termination_request();
        assert_eq!(harness.manager_driver.termination_requests_observed(), 1);
        assert_eq!(harness.cron_driver.termination_requests_observed(), 1);
        assert_eq!(harness.bot_driver.termination_requests_observed(), 1);
    }

    #[tokio::test]
    async fn postcommit_ready_failure_never_compensates_and_recovers_forward_once() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();
        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);
        let compensation_ran = Arc::new(AtomicBool::new(false));
        let compensation_ran_in_transition = Arc::clone(&compensation_ran);

        let transition = transition_auth_hosts_with_compensation_under_lock_and_ready(
            &app_handle,
            false,
            false,
            move || {
                mutation_ran_in_transition.store(true, Ordering::SeqCst);
                Ok(())
            },
            move || {
                compensation_ran_in_transition.store(true, Ordering::SeqCst);
                Ok(())
            },
            None,
            |_app, _generation| Err("ready publication failed".to_string()),
        );
        let drive = async {
            harness.registry_driver.answer_terminal().await;
            harness.manager_driver.answer_terminal().await;
            harness.cron_driver.answer_terminal().await;
            harness.bot_driver.answer_terminal().await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("postcommit ready failure transition timed out");

        let outcome = result.expect("a committed failure must return a degraded receipt");
        match outcome {
            CredentialLifecycleOutcome::CommittedDegraded {
                generation,
                degradation,
            } => {
                assert!(generation > 0);
                assert_eq!(
                    degradation.failed_phase,
                    AuthLifecycleFailedPhase::ReadyEvent
                );
                assert_eq!(degradation.code, "AUTH_LIFECYCLE_READY_EVENT_FAILED");
                assert_eq!(
                    degradation.recovery_state,
                    AuthLifecycleRecoveryState::Scheduled
                );
                assert!(degradation.retryable);
                assert!(degradation.message.contains("ready publication failed"));
            }
            CredentialLifecycleOutcome::Ready { .. } => {
                panic!("failed ready publication cannot produce a ready receipt")
            }
        }
        assert!(mutation_ran.load(Ordering::SeqCst));
        assert!(
            !compensation_ran.load(Ordering::SeqCst),
            "a committed credential generation must never restore prior credentials"
        );
        assert!(harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .get_or_spawn("birth-before-forward-recovery")
            .await
            .is_err());

        // The detached recovery was scheduled while this exact lifecycle lock
        // remained held, so it could not race the receipt. Releasing the lock
        // permits its single mutation-free recovery transaction to reopen.
        drop(restart_transaction);
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if harness
                    .app
                    .state::<AppState>()
                    .sidecar_registry
                    .get_or_spawn("birth-after-forward-recovery")
                    .await
                    .is_ok()
                {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the bounded forward recovery did not reopen the registry");
    }

    #[tokio::test]
    async fn auth_registry_drain_aggregates_all_failures_before_touching_later_roots() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let (second_control, mut second_driver) =
            controlled_parts(HostProcessOwner::new(8_505).unwrap()).await;
        harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .insert_host_process_for_contract("auth-registry-second", 1, second_control)
            .await;

        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);
        let app_handle = harness.app.handle().clone();
        let transition = transition_auth_hosts_under_lock(&app_handle, false, move || {
            mutation_ran_in_transition.store(true, Ordering::SeqCst);
            Ok(())
        });
        let drive = async {
            tokio::join!(
                harness
                    .registry_driver
                    .answer_unconfirmed("registry aggregate a"),
                second_driver.answer_unconfirmed("registry aggregate b")
            );
            harness.manager_driver.assert_no_termination_request();
            harness.cron_driver.assert_no_termination_request();
            harness.bot_driver.assert_no_termination_request();
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("registry aggregate auth transition timed out");
        let error = result.unwrap_err();
        assert!(error.contains("registry aggregate a"));
        assert!(error.contains("registry aggregate b"));
        assert!(!mutation_ran.load(Ordering::SeqCst));
        assert_eq!(harness.registry_driver.termination_requests_observed(), 1);
        assert_eq!(second_driver.termination_requests_observed(), 1);
    }

    #[tokio::test]
    async fn registry_failure_is_retried_during_compensation_recovery_and_primary_is_preserved() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();
        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);
        let compensation_ran = Arc::new(AtomicBool::new(false));
        let compensation_ran_in_transition = Arc::clone(&compensation_ran);

        let transition = transition_auth_hosts_with_compensation_under_lock(
            &app_handle,
            false,
            false,
            move || {
                mutation_ran_in_transition.store(true, Ordering::SeqCst);
                Ok(())
            },
            move || {
                compensation_ran_in_transition.store(true, Ordering::SeqCst);
                Ok(())
            },
        );
        let drive = async {
            harness
                .registry_driver
                .answer_unconfirmed("primary registry failure")
                .await;
            harness.registry_driver.answer_terminal().await;
            harness.manager_driver.answer_terminal().await;
            harness.cron_driver.answer_terminal().await;
            harness.bot_driver.answer_terminal().await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("registry compensation recovery timed out");
        let error = result.unwrap_err();
        assert!(error.contains("primary registry failure"));
        assert!(error.contains("prior credential state restored"));
        assert!(!mutation_ran.load(Ordering::SeqCst));
        assert!(compensation_ran.load(Ordering::SeqCst));
        assert_eq!(harness.registry_driver.termination_requests_observed(), 2);
        harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .get_or_spawn("birth-after-compensation-recovery")
            .await
            .expect("successful recovery must reopen the registry");
    }

    #[tokio::test]
    async fn mutation_failure_compensates_recovers_and_preserves_primary_error() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();
        let compensation_ran = Arc::new(AtomicBool::new(false));
        let compensation_ran_in_transition = Arc::clone(&compensation_ran);

        let transition = transition_auth_hosts_with_compensation_under_lock(
            &app_handle,
            false,
            false,
            || Err("primary mutation failure".to_string()),
            move || {
                compensation_ran_in_transition.store(true, Ordering::SeqCst);
                Ok(())
            },
        );
        let drive = async {
            harness.registry_driver.answer_terminal().await;
            harness.manager_driver.answer_terminal().await;
            harness.cron_driver.answer_terminal().await;
            harness.bot_driver.answer_terminal().await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("mutation compensation recovery timed out");
        let error = result.unwrap_err();
        assert!(error.contains("primary mutation failure"));
        assert!(error.contains("prior credential state restored"));
        assert!(compensation_ran.load(Ordering::SeqCst));
        harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .get_or_spawn("birth-after-mutation-recovery")
            .await
            .expect("successful mutation recovery must reopen the registry");
    }

    #[tokio::test]
    async fn compensation_failure_preserves_primary_and_leaves_registry_fenced() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();

        let transition = transition_auth_hosts_with_compensation_under_lock(
            &app_handle,
            false,
            false,
            || Ok(()),
            || Err("compensation write failed".to_string()),
        );
        let drive = async {
            harness
                .registry_driver
                .answer_unconfirmed("primary before compensation")
                .await;
            harness.registry_driver.answer_terminal().await;
            harness.manager_driver.answer_terminal().await;
            harness.cron_driver.answer_terminal().await;
            harness.bot_driver.answer_terminal().await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("compensation failure transition timed out");
        let error = result.unwrap_err();
        assert!(error.contains("primary before compensation"));
        assert!(error.contains("compensation write failed"));
        assert!(harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .get_or_spawn("birth-after-compensation-failure")
            .await
            .is_err());
    }

    #[tokio::test]
    async fn recovery_failure_preserves_both_errors_and_leaves_registry_fenced() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let app_handle = harness.app.handle().clone();

        let transition = transition_auth_hosts_with_compensation_under_lock(
            &app_handle,
            false,
            false,
            || Ok(()),
            || Ok(()),
        );
        let drive = async {
            harness
                .registry_driver
                .answer_unconfirmed("primary recovery test failure")
                .await;
            harness
                .registry_driver
                .answer_unconfirmed("secondary recovery failure")
                .await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(1), async {
            tokio::join!(transition, drive)
        })
        .await
        .expect("recovery failure transition timed out");
        let error = result.unwrap_err();
        assert!(error.contains("primary recovery test failure"));
        assert!(error.contains("secondary recovery failure"));
        assert_eq!(harness.registry_driver.termination_requests_observed(), 2);
        assert!(harness
            .app
            .state::<AppState>()
            .sidecar_registry
            .get_or_spawn("birth-after-recovery-failure")
            .await
            .is_err());
    }

    #[tokio::test]
    async fn terminal_registry_rejects_later_auth_before_mutation_or_other_root_teardown() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let registry = harness.app.state::<AppState>().sidecar_registry.clone();
        let (shutdown, _) = tokio::join!(
            registry.shutdown(),
            harness.registry_driver.answer_terminal()
        );
        shutdown.unwrap();

        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);
        let result = transition_auth_hosts_under_lock(harness.app.handle(), false, move || {
            mutation_ran_in_transition.store(true, Ordering::SeqCst);
            Ok(())
        })
        .await;
        assert!(result.unwrap_err().contains("terminal"));
        assert!(!mutation_ran.load(Ordering::SeqCst));
        harness.manager_driver.assert_no_termination_request();
        harness.cron_driver.assert_no_termination_request();
        harness.bot_driver.assert_no_termination_request();
    }

    #[tokio::test]
    async fn cancellation_after_registry_fence_runs_no_mutation_and_allows_recovery_drain() {
        let _root_lifecycle = test_support::serialize_root_lifecycle().await;
        let _restart_transaction = lock_restart_transaction().await;
        let _extractor_fence_reset = NodeExtractorFenceReset::install();
        let mut harness = auth_host_harness().await;
        let registry = harness.app.state::<AppState>().sidecar_registry.clone();
        let app_handle = harness.app.handle().clone();
        let mutation_ran = Arc::new(AtomicBool::new(false));
        let mutation_ran_in_transition = Arc::clone(&mutation_ran);
        let mut transition = Box::pin(transition_auth_hosts_under_lock(
            &app_handle,
            false,
            move || {
                mutation_ran_in_transition.store(true, Ordering::SeqCst);
                Ok(())
            },
        ));
        let mut registry_terminal = Box::pin(harness.registry_driver.answer_terminal());
        tokio::select! {
            result = &mut transition => panic!("auth transition escaped before manager Terminal: {result:?}"),
            _ = &mut registry_terminal => {}
        }
        drop(registry_terminal);
        drop(transition);

        assert!(!mutation_ran.load(Ordering::SeqCst));
        assert!(registry
            .get_or_spawn("birth-after-cancelled-auth")
            .await
            .is_err());
        let recovery = registry.drain_for_restart().await.unwrap();
        recovery.reopen().await.unwrap();
        registry
            .get_or_spawn("birth-after-cancelled-auth-recovery")
            .await
            .unwrap();
    }
}
