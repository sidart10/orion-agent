//! Multi-sidecar registry and per-conversation handles
//!
//! SidecarHandle represents a single sidecar process bound to a conversation.
//! SidecarRegistry manages multiple SidecarHandles with LRU eviction.

pub mod handle;
mod lifecycle;
pub(crate) mod memory_invoke;
pub mod para_invoke;
pub(crate) mod routing;
pub mod task_invoke;

// Re-export the canonical INSERT SQL constant for cross-crate access by the
// memory_invoke_sql_parity integration test. The rest of memory_invoke stays
// crate-private.
pub use memory_invoke::MEMORY_STORE_INSERT_SQL;

// Re-export SidecarHandle at registry level for `sidecar::mod.rs` test re-export
// (`pub use registry::SidecarHandle` in cfg(test))
// Since handle is pub mod, registry::handle::SidecarHandle works without this,
// but registry::SidecarHandle requires it.
#[cfg(test)]
pub use handle::SidecarHandle;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
#[cfg(test)]
use tokio::sync::oneshot;
use tokio::sync::{mpsc, watch, Mutex as AsyncMutex, RwLock};

use super::host_process::HostProcessOwner;
use super::types::SidecarCommand;
pub(crate) use handle::{AttestedControlResponse, ControlWaitError};
use handle::{QueryLease, SidecarHandle as Handle};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum QueryDispatchState {
    Pending,
    Dispatched,
    Cancelled,
}

#[derive(Clone, Debug)]
struct QueryDispatchAuthority {
    state: Arc<StdMutex<QueryDispatchState>>,
}

impl QueryDispatchAuthority {
    fn pending() -> Self {
        Self {
            state: Arc::new(StdMutex::new(QueryDispatchState::Pending)),
        }
    }
}

#[derive(Debug)]
enum QueryCancellation {
    PendingSuppressed,
    Dispatched(mpsc::Sender<String>),
}

/// Capacity reserved for one exact query plus its shared pending/dispatched
/// authority. Cancellation and fulfillment take the same synchronous mutex:
/// cancel-first suppresses the payload, send-first commits it before any
/// interrupt can enter the channel.
pub(crate) struct ReservedQueryCommand {
    permit: Option<mpsc::OwnedPermit<String>>,
    dispatch: QueryDispatchAuthority,
}

impl ReservedQueryCommand {
    pub(crate) fn send_if_pending(mut self, payload: String) -> Result<bool, String> {
        let mut state = self
            .dispatch
            .state
            .lock()
            .map_err(|_| "QUERY_UNAVAILABLE: dispatch state poisoned".to_string())?;
        match *state {
            QueryDispatchState::Pending => {
                let permit = self
                    .permit
                    .take()
                    .ok_or_else(|| "QUERY_UNAVAILABLE: reserved permit missing".to_string())?;
                permit.send(payload);
                *state = QueryDispatchState::Dispatched;
                Ok(true)
            }
            QueryDispatchState::Cancelled => {
                self.permit.take();
                Ok(false)
            }
            QueryDispatchState::Dispatched => {
                Err("QUERY_LEASE_STALE: query already dispatched".to_string())
            }
        }
    }
}

const EXACT_GENERATION_FENCE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq, Eq)]
enum SpawnGateOutcome {
    Pending,
    Retry,
    Failed(String),
}

// Multi-Sidecar Architecture (Task 1-2)
// =============================================================================

/// Calculate maximum concurrent sidecars based on available system memory.
/// Each sidecar is a Node.js process (~150-200MB). We reserve 4GB for OS + app.
/// Result is clamped to 5..=200.
pub fn calculate_max_sidecars() -> usize {
    let total_bytes = get_total_memory_bytes();
    let total_gb = total_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    // Reserve 4GB for OS + Tauri app, allocate 200MB per sidecar
    let available_gb = (total_gb - 4.0).max(1.0);
    let max = (available_gb / 0.2) as usize;
    let clamped = max.clamp(5, 200);
    eprintln!(
        "[registry] System RAM: {:.1}GB → max_sidecars: {} (available: {:.1}GB)",
        total_gb, clamped, available_gb
    );
    clamped
}

/// Get total physical memory in bytes (cross-platform via sysinfo crate).
/// Returns actual RAM with a floor of 8GB to prevent miscalculation when
/// sysinfo fails or returns 0.
fn get_total_memory_bytes() -> u64 {
    sysinfo::System::new_with_specifics(
        sysinfo::RefreshKind::new().with_memory(sysinfo::MemoryRefreshKind::new().with_ram()),
    )
    .total_memory()
    .max(8 * 1024 * 1024 * 1024) // Floor: 8GB
}

/// Legacy constant kept for test assertions — production uses calculate_max_sidecars()
#[cfg(test)]
pub const MAX_SIDECARS: usize = 5;

// =============================================================================
// SidecarRegistry - Multi-sidecar management (Task 2)
// =============================================================================

/// Registry for managing multiple sidecars (one per conversation).
/// Implements LRU eviction when at capacity.
#[derive(Clone)]
pub struct SidecarRegistry {
    /// Map of conversation_id -> SidecarHandle
    sidecars: Arc<RwLock<HashMap<String, Handle>>>,
    /// Maximum number of concurrent sidecars
    pub max_sidecars: usize,
    /// One atomic lifecycle gate per conversation. A token-owned spawn gate
    /// prevents duplicate spawns; a lineage reservation excludes a target
    /// runtime until preparation and database adoption finish.
    lifecycle_gates: Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    /// Captured by every spawn owner and incremented by shutdown under the
    /// publication locks. A mismatched owner can never publish.
    lifecycle_epoch: Arc<AtomicU64>,
    /// Registry-owned retirement entries. A terminating entry can outlive its
    /// conversation gate if shutdown or caller cancellation detaches the
    /// original waiter before exact Terminal.
    retirements: Arc<AsyncMutex<HashMap<String, Arc<RetirementEntry>>>>,
    /// OPEN permits births, RESTART_FENCED blocks them while auth replaces
    /// process-scoped credentials, and TERMINAL is the irreversible app-exit
    /// state. Unknown values fail closed.
    lifecycle_state: Arc<AtomicU8>,
    /// Serializes restart drains, permit redemption, and terminal shutdown
    /// across every await in the drain protocol.
    restart_transition: Arc<AsyncMutex<()>>,
    /// Exact lifecycle epoch currently authorized to redeem a restart permit.
    /// Zero means no permit is outstanding.
    restart_permit_epoch: Arc<AtomicU64>,
    /// Process-local identity prevents a permit from being applied to any
    /// registry other than the one that minted it.
    registry_identity: Arc<()>,
}

const REGISTRY_LIFECYCLE_OPEN: u8 = 0;
const REGISTRY_LIFECYCLE_RESTART_FENCED: u8 = 1;
const REGISTRY_LIFECYCLE_TERMINAL: u8 = 2;

#[derive(Clone, Copy)]
enum RegistryDrainMode {
    Restart,
    Terminal,
}

impl RegistryDrainMode {
    fn operation(self) -> &'static str {
        match self {
            Self::Restart => "restart drain",
            Self::Terminal => "shutdown",
        }
    }

    fn spawn_rejection(self) -> &'static str {
        match self {
            Self::Restart => "registry lifecycle fenced during restart drain",
            Self::Terminal => "registry lifecycle closed during shutdown",
        }
    }
}

/// Single-use authority to reopen one exact successfully drained registry
/// generation. Dropping the permit is deliberately fail-closed: the registry
/// remains restart-fenced and a later recovery transaction must drain again.
#[must_use = "dropping a registry restart permit leaves the registry fenced"]
pub(crate) struct RegistryRestartPermit {
    registry: SidecarRegistry,
    registry_identity: Arc<()>,
    lifecycle_epoch: u64,
    armed: bool,
}

impl RegistryRestartPermit {
    pub(crate) async fn reopen(self) -> Result<(), String> {
        self.reopen_after(|| Ok(())).await
    }

    /// Run one short, synchronous readiness precommit and atomically reopen.
    /// The callback executes under registry publication locks; it must not
    /// block, await, or re-enter any registry method.
    pub(crate) async fn reopen_after<F>(mut self, precommit: F) -> Result<(), String>
    where
        F: FnOnce() -> Result<(), String>,
    {
        let registry = self.registry.clone();
        registry
            .redeem_restart_permit(&self.registry_identity, self.lifecycle_epoch, precommit)
            .await?;
        self.armed = false;
        Ok(())
    }
}

impl Drop for RegistryRestartPermit {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.registry.restart_permit_epoch.compare_exchange(
                self.lifecycle_epoch,
                0,
                Ordering::AcqRel,
                Ordering::Acquire,
            );
        }
    }
}

enum LifecycleGate {
    Spawning {
        lifecycle_epoch: u64,
        token: String,
        completed: watch::Sender<SpawnGateOutcome>,
    },
    LineageReserved {
        token: String,
    },
    LineageQuarantined {
        token: String,
        reason: String,
    },
    Terminating {
        token: String,
        entry: Arc<RetirementEntry>,
    },
}

impl LifecycleGate {
    fn token(&self) -> &str {
        match self {
            Self::Spawning { token, .. }
            | Self::LineageReserved { token }
            | Self::LineageQuarantined { token, .. }
            | Self::Terminating { token, .. } => token,
        }
    }
}

enum LineageReservationDropAction {
    Release,
    Quarantine(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum RetirementStatus {
    Pending,
    Terminating { attempt: u64 },
    Unconfirmed { attempt: u64, error: String },
    Terminal { owner: HostProcessOwner },
}

struct RetirementEntry {
    conversation_id: String,
    token: String,
    owner: HostProcessOwner,
    process_generation: u64,
    last_activity: std::time::Instant,
    handle: AsyncMutex<Option<Handle>>,
    status: watch::Sender<RetirementStatus>,
    worker_running: AtomicBool,
    next_attempt: AtomicU64,
}

impl RetirementEntry {
    fn new(
        conversation_id: String,
        token: String,
        owner: HostProcessOwner,
        process_generation: u64,
        last_activity: std::time::Instant,
        handle: Handle,
    ) -> Self {
        Self {
            conversation_id,
            token,
            owner,
            process_generation,
            last_activity,
            handle: AsyncMutex::new(Some(handle)),
            status: watch::channel(RetirementStatus::Pending).0,
            worker_running: AtomicBool::new(false),
            next_attempt: AtomicU64::new(0),
        }
    }

    fn receiver(&self) -> watch::Receiver<RetirementStatus> {
        self.status.subscribe()
    }

    fn snapshot_status(&self) -> RetirementStatus {
        let receiver = self.status.subscribe();
        let snapshot = receiver.borrow().clone();
        snapshot
    }
}

struct RetirementTicket {
    entry: Arc<RetirementEntry>,
    receiver: watch::Receiver<RetirementStatus>,
    attempt: u64,
}

#[derive(Clone, Copy)]
enum RetirementCondition {
    AnyPresent,
    ExactGeneration {
        process_generation: u64,
    },
    ExactIdle {
        process_generation: u64,
        last_activity: std::time::Instant,
    },
}

#[derive(Debug)]
enum BeginRetirementError {
    Absent,
    Retry(String),
    Fatal(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FenceSidecarGenerationError {
    NotClaimed(String),
    Attempted(String),
}

impl FenceSidecarGenerationError {
    pub(crate) fn message(&self) -> &str {
        match self {
            Self::NotClaimed(message) | Self::Attempted(message) => message,
        }
    }
}

impl std::fmt::Display for FenceSidecarGenerationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

struct SpawnGateGuard {
    lifecycle_gates: Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: String,
    token: String,
    completed: watch::Sender<SpawnGateOutcome>,
    lifecycle_epoch: u64,
    armed: bool,
}

impl SpawnGateGuard {
    fn lifecycle_epoch(&self) -> u64 {
        self.lifecycle_epoch
    }

    #[cfg_attr(test, allow(dead_code))]
    async fn release(mut self) {
        if self.armed {
            remove_lifecycle_gate(
                &self.lifecycle_gates,
                &self.conversation_id,
                &self.token,
                self.lifecycle_epoch,
                Some((&self.completed, SpawnGateOutcome::Retry)),
            )
            .await;
            self.armed = false;
        }
    }
}

impl Drop for SpawnGateGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        release_lifecycle_gate_on_drop(
            Arc::clone(&self.lifecycle_gates),
            self.conversation_id.clone(),
            self.token.clone(),
            self.lifecycle_epoch,
            Some((self.completed.clone(), SpawnGateOutcome::Retry)),
        );
    }
}

struct PendingSpawnOwner {
    registry: SidecarRegistry,
    spawn_guard: Option<SpawnGateGuard>,
    pending: Option<lifecycle::PendingSidecar>,
}

impl PendingSpawnOwner {
    fn spawn_epoch(&self) -> u64 {
        self.spawn_guard
            .as_ref()
            .expect("pending spawn guard")
            .lifecycle_epoch()
    }

    fn spawn_token(&self) -> String {
        self.spawn_guard
            .as_ref()
            .expect("pending spawn guard")
            .token
            .clone()
    }

    fn conversation_id(&self) -> String {
        self.spawn_guard
            .as_ref()
            .expect("pending spawn guard")
            .conversation_id
            .clone()
    }

    fn published_owner(&self) -> HostProcessOwner {
        self.pending
            .as_ref()
            .expect("pending spawn state")
            .unpublished_host
            .owner()
    }

    fn pending_mut(&mut self) -> &mut lifecycle::PendingSidecar {
        self.pending
            .as_mut()
            .expect("pending spawn must own unpublished state")
    }

    fn take_parts(&mut self) -> (SpawnGateGuard, lifecycle::PendingSidecar) {
        (
            self.spawn_guard.take().expect("pending spawn guard"),
            self.pending.take().expect("pending spawn state"),
        )
    }

    fn detach_cleanup(self, error: String) -> tokio::sync::oneshot::Receiver<String> {
        let mut owner = self;
        let (spawn_guard, pending) = owner.take_parts();
        owner
            .registry
            .spawn_pending_spawn_cleanup_task(spawn_guard, pending, error)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PendingSpawnPublicationReceipt {
    owner: HostProcessOwner,
    lifecycle_epoch: u64,
    spawn_token: String,
    acknowledged: bool,
}

impl PendingSpawnPublicationReceipt {
    #[cfg(test)]
    fn owner(&self) -> HostProcessOwner {
        self.owner
    }

    #[cfg(test)]
    fn lifecycle_epoch(&self) -> u64 {
        self.lifecycle_epoch
    }

    #[cfg(test)]
    fn spawn_token(&self) -> String {
        self.spawn_token.clone()
    }

    #[cfg(test)]
    fn acknowledged(&self) -> bool {
        self.acknowledged
    }
}

/// Token-owned RAII exclusion for a lineage target conversation.
pub struct LineageTargetReservation {
    lifecycle_gates: Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: String,
    token: String,
    armed: bool,
    drop_action: LineageReservationDropAction,
}

impl std::fmt::Debug for LineageTargetReservation {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("LineageTargetReservation")
            .field("conversation_id", &self.conversation_id)
            .field("armed", &self.armed)
            .finish_non_exhaustive()
    }
}

impl LineageTargetReservation {
    pub async fn release(mut self) {
        if self.armed {
            remove_lineage_gate(&self.lifecycle_gates, &self.conversation_id, &self.token).await;
            self.armed = false;
        }
    }

    /// Preserve the target exclusion when exact source-generation death could
    /// not be proven after dispatch. The quarantine lasts for this app process;
    /// a full process exit also terminates every sidecar.
    pub async fn quarantine(mut self, reason: impl Into<String>) {
        if !self.armed {
            return;
        }
        let reason = reason.into();
        self.drop_action = LineageReservationDropAction::Quarantine(reason.clone());
        let lifecycle_gates = Arc::clone(&self.lifecycle_gates);
        let conversation_id = self.conversation_id.clone();
        let token = self.token.clone();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let task = runtime.spawn(async move {
                quarantine_lineage_gate(&lifecycle_gates, &conversation_id, &token, reason).await;
            });
            let _ = task.await;
        } else {
            quarantine_lineage_gate(
                &self.lifecycle_gates,
                &self.conversation_id,
                &self.token,
                reason,
            )
            .await;
        }
        self.armed = false;
    }
}

impl Drop for LineageTargetReservation {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let lifecycle_gates = Arc::clone(&self.lifecycle_gates);
        let conversation_id = self.conversation_id.clone();
        let token = self.token.clone();
        match &self.drop_action {
            LineageReservationDropAction::Release => {
                if let Ok(mut gates) = lifecycle_gates.try_lock() {
                    if gates
                        .get(&conversation_id)
                        .is_some_and(|gate| gate.token() == token)
                    {
                        gates.remove(&conversation_id);
                    }
                    return;
                }
                if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                    runtime.spawn(async move {
                        remove_lineage_gate(&lifecycle_gates, &conversation_id, &token).await;
                    });
                }
            }
            LineageReservationDropAction::Quarantine(reason) => {
                quarantine_lineage_gate_on_drop(
                    lifecycle_gates,
                    conversation_id,
                    token,
                    reason.clone(),
                );
            }
        }
    }
}

async fn remove_lineage_gate(
    lifecycle_gates: &Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: &str,
    token: &str,
) {
    let mut gates = lifecycle_gates.lock().await;
    if gates
        .get(conversation_id)
        .is_some_and(|gate| gate.token() == token)
    {
        gates.remove(conversation_id);
    }
}

async fn quarantine_lineage_gate(
    lifecycle_gates: &Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: &str,
    token: &str,
    reason: String,
) {
    let mut gates = lifecycle_gates.lock().await;
    if gates
        .get(conversation_id)
        .is_some_and(|gate| gate.token() == token)
    {
        gates.insert(
            conversation_id.to_string(),
            LifecycleGate::LineageQuarantined {
                token: token.to_string(),
                reason,
            },
        );
    }
}

fn quarantine_lineage_gate_on_drop(
    lifecycle_gates: Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: String,
    token: String,
    reason: String,
) {
    if let Ok(mut gates) = lifecycle_gates.try_lock() {
        if gates
            .get(&conversation_id)
            .is_some_and(|gate| gate.token() == token)
        {
            gates.insert(
                conversation_id,
                LifecycleGate::LineageQuarantined { token, reason },
            );
        }
        return;
    }
    if let Ok(runtime) = tokio::runtime::Handle::try_current() {
        runtime.spawn(async move {
            quarantine_lineage_gate(&lifecycle_gates, &conversation_id, &token, reason).await;
        });
    }
}

async fn remove_lifecycle_gate(
    lifecycle_gates: &Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: &str,
    token: &str,
    lifecycle_epoch: u64,
    completion: Option<(&watch::Sender<SpawnGateOutcome>, SpawnGateOutcome)>,
) {
    let mut gates = lifecycle_gates.lock().await;
    if matches_spawn_gate(gates.get(conversation_id), token, lifecycle_epoch) {
        gates.remove(conversation_id);
        if let Some((completed, outcome)) = completion {
            let _ = completed.send(outcome);
        }
    }
}

fn release_lifecycle_gate_on_drop(
    lifecycle_gates: Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: String,
    token: String,
    lifecycle_epoch: u64,
    completion: Option<(watch::Sender<SpawnGateOutcome>, SpawnGateOutcome)>,
) {
    if let Ok(mut gates) = lifecycle_gates.try_lock() {
        if matches_spawn_gate(gates.get(&conversation_id), &token, lifecycle_epoch) {
            gates.remove(&conversation_id);
            if let Some((completed, outcome)) = completion {
                let _ = completed.send(outcome);
            }
        }
        return;
    }
    if let Ok(runtime) = tokio::runtime::Handle::try_current() {
        runtime.spawn(async move {
            remove_lifecycle_gate(
                &lifecycle_gates,
                &conversation_id,
                &token,
                lifecycle_epoch,
                completion
                    .as_ref()
                    .map(|(completed, outcome)| (completed, outcome.clone())),
            )
            .await;
        });
    }
}

fn handle_retirement_owner(handle: &Handle) -> Result<HostProcessOwner, String> {
    let owner = match handle.host_process.as_ref() {
        Some(control) => Ok(control.owner()),
        #[cfg(test)]
        None => HostProcessOwner::new(handle.process_generation()).map_err(|_| {
            format!(
                "retirement owner missing for conversation {} generation {}",
                handle.conversation_id,
                handle.process_generation()
            )
        }),
        #[cfg(not(test))]
        None => Err(format!(
            "retirement owner missing for conversation {} generation {}",
            handle.conversation_id,
            handle.process_generation()
        )),
    }?;

    if owner.get() != handle.process_generation() {
        return Err(format!(
            "retirement owner {} does not match process generation {} for conversation {}",
            owner.get(),
            handle.process_generation(),
            handle.conversation_id
        ));
    }
    Ok(owner)
}

fn is_ingress_fenced_real_handle(handle: &Handle) -> bool {
    handle.host_process.is_some() && handle.command_tx().is_none() && !handle.is_killed()
}

fn is_selectable_live_handle(handle: &Handle) -> bool {
    !handle.is_killed() && !is_ingress_fenced_real_handle(handle)
}

fn condition_matches_handle(
    conversation_id: &str,
    handle: &Handle,
    condition: RetirementCondition,
) -> Result<(), BeginRetirementError> {
    match condition {
        RetirementCondition::AnyPresent => Ok(()),
        RetirementCondition::ExactGeneration { process_generation } => {
            if handle.process_generation() != process_generation {
                Err(BeginRetirementError::Fatal(format!(
                    "captured source generation {process_generation} was replaced by generation {}",
                    handle.process_generation()
                )))
            } else {
                Ok(())
            }
        }
        RetirementCondition::ExactIdle {
            process_generation,
            last_activity,
        } => {
            if conversation_id.starts_with("__") {
                return Err(BeginRetirementError::Retry(format!(
                    "{conversation_id} is a system sidecar and cannot be LRU-evicted"
                )));
            }
            if handle.process_generation() != process_generation {
                return Err(BeginRetirementError::Retry(format!(
                    "{conversation_id} generation {process_generation} was replaced by generation {}",
                    handle.process_generation()
                )));
            }
            if handle.has_active_request() {
                return Err(BeginRetirementError::Retry(format!(
                    "{conversation_id} became active before eviction could fence it"
                )));
            }
            if handle.last_activity != last_activity {
                return Err(BeginRetirementError::Retry(format!(
                    "{conversation_id} changed activity after LRU selection"
                )));
            }
            Ok(())
        }
    }
}

fn condition_matches_retirement_entry(
    entry: &RetirementEntry,
    condition: RetirementCondition,
) -> Result<(), BeginRetirementError> {
    match condition {
        RetirementCondition::AnyPresent => Ok(()),
        RetirementCondition::ExactGeneration { process_generation } => {
            if entry.process_generation != process_generation {
                Err(BeginRetirementError::Fatal(format!(
                    "captured source generation {process_generation} was replaced by generation {}",
                    entry.process_generation
                )))
            } else {
                Ok(())
            }
        }
        RetirementCondition::ExactIdle {
            process_generation,
            last_activity,
        } => {
            if entry.conversation_id.starts_with("__") {
                return Err(BeginRetirementError::Retry(format!(
                    "{} is a system sidecar and cannot be LRU-evicted",
                    entry.conversation_id
                )));
            }
            if entry.process_generation != process_generation {
                return Err(BeginRetirementError::Retry(format!(
                    "{} generation {process_generation} was replaced by generation {}",
                    entry.conversation_id, entry.process_generation
                )));
            }
            if entry.last_activity != last_activity {
                return Err(BeginRetirementError::Retry(format!(
                    "{} changed activity after LRU selection",
                    entry.conversation_id
                )));
            }
            Err(BeginRetirementError::Retry(format!(
                "{} is already retiring and cannot be selected as a fresh LRU victim",
                entry.conversation_id
            )))
        }
    }
}

fn lifecycle_gate_failure(gate: &LifecycleGate, conversation_id: &str) -> BeginRetirementError {
    match gate {
        LifecycleGate::Spawning { .. } => {
            BeginRetirementError::Retry(format!("{conversation_id} is still spawning"))
        }
        LifecycleGate::LineageReserved { .. } => {
            BeginRetirementError::Retry(format!("{conversation_id} is reserved for lineage"))
        }
        LifecycleGate::LineageQuarantined { reason, .. } => {
            BeginRetirementError::Fatal(format!("{conversation_id} remains fenced ({reason})"))
        }
        LifecycleGate::Terminating { .. } => {
            BeginRetirementError::Retry(format!("{conversation_id} is already terminating"))
        }
    }
}

fn matches_spawn_gate(gate: Option<&LifecycleGate>, token: &str, lifecycle_epoch: u64) -> bool {
    matches!(
        gate,
        Some(LifecycleGate::Spawning {
            lifecycle_epoch: gate_epoch,
            token: gate_token,
            ..
        }) if *gate_epoch == lifecycle_epoch && gate_token == token
    )
}

fn install_spawn_gate(
    gates: &mut HashMap<String, LifecycleGate>,
    lifecycle_gates: Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: &str,
    lifecycle_epoch: u64,
) -> SpawnGateGuard {
    let token = uuid::Uuid::new_v4().to_string();
    let (completed, _receiver) = watch::channel(SpawnGateOutcome::Pending);
    gates.insert(
        conversation_id.to_string(),
        LifecycleGate::Spawning {
            lifecycle_epoch,
            token: token.clone(),
            completed: completed.clone(),
        },
    );
    SpawnGateGuard {
        lifecycle_gates,
        conversation_id: conversation_id.to_string(),
        token,
        completed,
        lifecycle_epoch,
        armed: true,
    }
}

async fn quarantine_pending_spawn_gate(
    lifecycle_gates: &Arc<AsyncMutex<HashMap<String, LifecycleGate>>>,
    conversation_id: &str,
    token: &str,
    lifecycle_epoch: u64,
    reason: String,
) {
    let mut gates = lifecycle_gates.lock().await;
    let completed = match gates.get(conversation_id) {
        Some(LifecycleGate::Spawning {
            lifecycle_epoch: gate_epoch,
            token: gate_token,
            completed,
        }) if *gate_epoch == lifecycle_epoch && gate_token == token => Some(completed.clone()),
        _ => None,
    };
    if completed.is_some() {
        gates.insert(
            conversation_id.to_string(),
            LifecycleGate::LineageQuarantined {
                token: token.to_string(),
                reason: reason.clone(),
            },
        );
        if let Some(completed) = completed {
            let _ = completed.send(SpawnGateOutcome::Failed(format!(
                "spawn fenced after cleanup authority failure: {}",
                reason
            )));
        }
    }
}

impl Drop for PendingSpawnOwner {
    fn drop(&mut self) {
        let Some(spawn_guard) = self.spawn_guard.take() else {
            return;
        };
        let Some(pending) = self.pending.take() else {
            return;
        };
        let error = format!(
            "registry spawn for {} cancelled before publication",
            spawn_guard.conversation_id
        );
        let _ = self
            .registry
            .spawn_pending_spawn_cleanup_task(spawn_guard, pending, error);
    }
}

/// RAII owner for a newly acquired query lease.
///
/// Fallible query setup keeps this armed. A successful send disarms it so the
/// lease remains live until a matching terminal event or cancellation.
pub struct QueryLeaseGuard {
    sidecars: Arc<RwLock<HashMap<String, Handle>>>,
    conversation_id: String,
    lease: QueryLease,
    newly_acquired: bool,
    armed: bool,
}

impl QueryLeaseGuard {
    pub fn lease(&self) -> &QueryLease {
        &self.lease
    }

    pub fn newly_acquired(&self) -> bool {
        self.newly_acquired
    }

    pub fn disarm(mut self) -> QueryLease {
        self.armed = false;
        self.lease.clone()
    }

    pub async fn release(&mut self) -> bool {
        if !self.armed {
            return false;
        }
        let released =
            release_matching_query_lease(&self.sidecars, &self.conversation_id, &self.lease).await;
        self.armed = false;
        released
    }
}

impl Drop for QueryLeaseGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }

        let sidecars = Arc::clone(&self.sidecars);
        let conversation_id = self.conversation_id.clone();
        let lease = self.lease.clone();

        if let Ok(mut handles) = sidecars.try_write() {
            if let Some(handle) = handles.get_mut(&conversation_id) {
                handle.release_query_lease(
                    &lease.query_id,
                    &lease.lease_id,
                    lease.process_generation,
                );
            }
            return;
        }

        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                release_matching_query_lease(&sidecars, &conversation_id, &lease).await;
            });
        }
    }
}

async fn release_matching_query_lease(
    sidecars: &Arc<RwLock<HashMap<String, Handle>>>,
    conversation_id: &str,
    lease: &QueryLease,
) -> bool {
    let mut handles = sidecars.write().await;
    handles.get_mut(conversation_id).is_some_and(|handle| {
        handle.release_query_lease(&lease.query_id, &lease.lease_id, lease.process_generation)
    })
}

impl SidecarRegistry {
    /// Create a new registry with the specified max sidecars
    pub fn new(max_sidecars: usize) -> Self {
        Self {
            sidecars: Arc::new(RwLock::new(HashMap::new())),
            max_sidecars,
            lifecycle_gates: Arc::new(AsyncMutex::new(HashMap::new())),
            lifecycle_epoch: Arc::new(AtomicU64::new(1)),
            retirements: Arc::new(AsyncMutex::new(HashMap::new())),
            lifecycle_state: Arc::new(AtomicU8::new(REGISTRY_LIFECYCLE_OPEN)),
            restart_transition: Arc::new(AsyncMutex::new(())),
            restart_permit_epoch: Arc::new(AtomicU64::new(0)),
            registry_identity: Arc::new(()),
        }
    }

    fn lifecycle_is_open(&self) -> bool {
        self.lifecycle_state.load(Ordering::Acquire) == REGISTRY_LIFECYCLE_OPEN
    }

    /// Get the count of active sidecars
    #[cfg(test)]
    pub async fn count(&self) -> usize {
        self.sidecars.read().await.len()
    }

    /// Get a sidecar by conversation_id (without spawning)
    pub async fn get(&self, conversation_id: &str) -> bool {
        self.sidecars.read().await.contains_key(conversation_id)
    }

    /// Check if a sidecar exists for the conversation
    #[allow(dead_code)]
    pub async fn contains(&self, conversation_id: &str) -> bool {
        self.sidecars.read().await.contains_key(conversation_id)
    }

    /// Insert a sidecar into the registry (for testing)
    #[cfg(test)]
    pub async fn insert(&self, handle: Handle) {
        let mut sidecars = self.sidecars.write().await;
        sidecars.insert(handle.conversation_id.clone(), handle);
    }

    #[cfg(test)]
    pub(crate) async fn insert_mock_control_sidecar(
        &self,
        conversation_id: &str,
        process_generation: u64,
    ) -> mpsc::Receiver<String> {
        let (handle, receiver) =
            Handle::new_mock_with_transport(conversation_id, process_generation);
        self.insert(handle).await;
        receiver
    }

    #[cfg(test)]
    pub(crate) async fn route_control_response_for_test(
        &self,
        conversation_id: &str,
        request_id: &str,
        response: serde_json::Value,
    ) -> bool {
        let sidecars = self.sidecars.read().await;
        match sidecars.get(conversation_id) {
            Some(handle) => handle.route_response(request_id, response).await,
            None => false,
        }
    }

    fn capacity_in_use(
        sidecars: &HashMap<String, Handle>,
        gates: &HashMap<String, LifecycleGate>,
    ) -> usize {
        let mut occupied = sidecars
            .keys()
            .map(|conversation_id| conversation_id.as_str())
            .collect::<HashSet<_>>();
        for (conversation_id, gate) in gates {
            if matches!(
                gate,
                LifecycleGate::Spawning { .. }
                    | LifecycleGate::Terminating { .. }
                    | LifecycleGate::LineageQuarantined { .. }
            ) {
                occupied.insert(conversation_id.as_str());
            }
        }
        occupied.len()
    }

    fn begin_retirement_error_for_gate(
        gate: &LifecycleGate,
        conversation_id: &str,
    ) -> BeginRetirementError {
        match gate {
            LifecycleGate::Terminating { .. } => {
                BeginRetirementError::Retry(format!("{conversation_id} is already terminating"))
            }
            _ => lifecycle_gate_failure(gate, conversation_id),
        }
    }

    fn install_retirement_entry_locked(
        &self,
        retirements: &mut HashMap<String, Arc<RetirementEntry>>,
        gates: &mut HashMap<String, LifecycleGate>,
        conversation_id: &str,
        handle: Handle,
    ) -> Result<Arc<RetirementEntry>, BeginRetirementError> {
        let token = uuid::Uuid::new_v4().to_string();
        self.install_retirement_entry_with_token_locked(
            retirements,
            gates,
            conversation_id,
            token,
            handle,
            RetirementStatus::Pending,
        )
    }

    fn install_retirement_entry_with_token_locked(
        &self,
        retirements: &mut HashMap<String, Arc<RetirementEntry>>,
        gates: &mut HashMap<String, LifecycleGate>,
        conversation_id: &str,
        token: String,
        handle: Handle,
        initial_status: RetirementStatus,
    ) -> Result<Arc<RetirementEntry>, BeginRetirementError> {
        let owner = handle_retirement_owner(&handle).map_err(BeginRetirementError::Fatal)?;
        let entry = Arc::new(RetirementEntry::new(
            conversation_id.to_string(),
            token.clone(),
            owner,
            handle.process_generation(),
            handle.last_activity,
            handle,
        ));
        entry.status.send_replace(initial_status);
        retirements.insert(token.clone(), Arc::clone(&entry));
        gates.insert(
            conversation_id.to_string(),
            LifecycleGate::Terminating {
                token,
                entry: Arc::clone(&entry),
            },
        );
        Ok(entry)
    }

    fn install_detached_retirement_entry_with_token_locked(
        &self,
        retirements: &mut HashMap<String, Arc<RetirementEntry>>,
        conversation_id: &str,
        token: String,
        handle: Handle,
        initial_status: RetirementStatus,
    ) -> Result<Arc<RetirementEntry>, BeginRetirementError> {
        let owner = handle_retirement_owner(&handle).map_err(BeginRetirementError::Fatal)?;
        let entry = Arc::new(RetirementEntry::new(
            conversation_id.to_string(),
            token.clone(),
            owner,
            handle.process_generation(),
            handle.last_activity,
            handle,
        ));
        entry.status.send_replace(initial_status);
        retirements.insert(token, Arc::clone(&entry));
        Ok(entry)
    }

    fn preserve_quarantined_handle_locked(
        &self,
        sidecars: &mut HashMap<String, Handle>,
        gates: &mut HashMap<String, LifecycleGate>,
        conversation_id: String,
        handle: Handle,
        reason: String,
    ) {
        sidecars.insert(conversation_id.clone(), handle);
        gates.insert(
            conversation_id,
            LifecycleGate::LineageQuarantined {
                token: uuid::Uuid::new_v4().to_string(),
                reason,
            },
        );
    }

    async fn ensure_retirement_attempt(
        &self,
        entry: Arc<RetirementEntry>,
        retry_unconfirmed: bool,
    ) -> RetirementTicket {
        let mut receiver = entry.receiver();
        loop {
            let current_status = {
                let borrowed = receiver.borrow();
                borrowed.clone()
            };
            match current_status {
                RetirementStatus::Terminal { .. } => {
                    return RetirementTicket {
                        entry,
                        receiver,
                        attempt: 0,
                    };
                }
                RetirementStatus::Terminating { attempt } => {
                    return RetirementTicket {
                        entry,
                        receiver,
                        attempt,
                    };
                }
                RetirementStatus::Pending => {}
                RetirementStatus::Unconfirmed { attempt, .. } if !retry_unconfirmed => {
                    return RetirementTicket {
                        entry,
                        receiver,
                        attempt,
                    };
                }
                RetirementStatus::Unconfirmed { .. } => {}
            }

            if entry
                .worker_running
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_err()
            {
                tokio::task::yield_now().await;
                receiver = entry.receiver();
                continue;
            }

            let attempt = entry.next_attempt.fetch_add(1, Ordering::AcqRel) + 1;
            entry
                .status
                .send_replace(RetirementStatus::Terminating { attempt });
            let worker_entry = Arc::clone(&entry);
            let lifecycle_gates = Arc::clone(&self.lifecycle_gates);
            let retirements = Arc::clone(&self.retirements);
            tokio::spawn(async move {
                let maybe_handle = {
                    let mut slot = worker_entry.handle.lock().await;
                    slot.take()
                };
                let Some(mut handle) = maybe_handle else {
                    worker_entry.worker_running.store(false, Ordering::Release);
                    return;
                };

                match handle.kill_confirmed().await {
                    Ok(()) => {
                        {
                            let mut gates = lifecycle_gates.lock().await;
                            if matches!(
                                gates.get(&worker_entry.conversation_id),
                                Some(LifecycleGate::Terminating { token, entry })
                                    if token == &worker_entry.token && Arc::ptr_eq(entry, &worker_entry)
                            ) {
                                gates.remove(&worker_entry.conversation_id);
                            }
                        }
                        retirements.lock().await.remove(&worker_entry.token);
                        worker_entry
                            .status
                            .send_replace(RetirementStatus::Terminal {
                                owner: worker_entry.owner,
                            });
                    }
                    Err(error) => {
                        let mut slot = worker_entry.handle.lock().await;
                        *slot = Some(handle);
                        drop(slot);
                        worker_entry
                            .status
                            .send_replace(RetirementStatus::Unconfirmed { attempt, error });
                    }
                }

                worker_entry.worker_running.store(false, Ordering::Release);
            });

            return RetirementTicket {
                entry,
                receiver,
                attempt,
            };
        }
    }

    fn launch_retirement_attempt_sync(&self, entry: Arc<RetirementEntry>) -> RetirementTicket {
        let receiver = entry.receiver();
        assert!(
            entry
                .worker_running
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_ok(),
            "fresh shutdown retirement entry must be idle before synchronous launch"
        );

        let attempt = entry.next_attempt.fetch_add(1, Ordering::AcqRel) + 1;
        entry
            .status
            .send_replace(RetirementStatus::Terminating { attempt });
        let worker_entry = Arc::clone(&entry);
        let lifecycle_gates = Arc::clone(&self.lifecycle_gates);
        let retirements = Arc::clone(&self.retirements);
        tokio::spawn(async move {
            let maybe_handle = {
                let mut slot = worker_entry.handle.lock().await;
                slot.take()
            };
            let Some(mut handle) = maybe_handle else {
                worker_entry.worker_running.store(false, Ordering::Release);
                return;
            };

            match handle.kill_confirmed().await {
                Ok(()) => {
                    {
                        let mut gates = lifecycle_gates.lock().await;
                        if matches!(
                            gates.get(&worker_entry.conversation_id),
                            Some(LifecycleGate::Terminating { token, entry })
                                if token == &worker_entry.token && Arc::ptr_eq(entry, &worker_entry)
                        ) {
                            gates.remove(&worker_entry.conversation_id);
                        }
                    }
                    retirements.lock().await.remove(&worker_entry.token);
                    worker_entry
                        .status
                        .send_replace(RetirementStatus::Terminal {
                            owner: worker_entry.owner,
                        });
                }
                Err(error) => {
                    let mut slot = worker_entry.handle.lock().await;
                    *slot = Some(handle);
                    drop(slot);
                    worker_entry
                        .status
                        .send_replace(RetirementStatus::Unconfirmed { attempt, error });
                }
            }

            worker_entry.worker_running.store(false, Ordering::Release);
        });

        RetirementTicket {
            entry,
            receiver,
            attempt,
        }
    }

    async fn begin_retirement(
        &self,
        conversation_id: &str,
        condition: RetirementCondition,
        join_existing: bool,
        retry_unconfirmed: bool,
    ) -> Result<RetirementTicket, BeginRetirementError> {
        let entry = {
            let mut sidecars = self.sidecars.write().await;
            let mut gates = self.lifecycle_gates.lock().await;

            if let Some(gate) = gates.get(conversation_id) {
                match gate {
                    LifecycleGate::Terminating { entry, .. } if join_existing => {
                        condition_matches_retirement_entry(entry, condition)?;
                        Arc::clone(entry)
                    }
                    LifecycleGate::Terminating { .. } => {
                        return Err(Self::begin_retirement_error_for_gate(gate, conversation_id));
                    }
                    _ => return Err(lifecycle_gate_failure(gate, conversation_id)),
                }
            } else {
                if !self.lifecycle_is_open() {
                    return Err(BeginRetirementError::Fatal(
                        "REGISTRY_SHUTTING_DOWN: sidecar lifecycle is closed".to_string(),
                    ));
                }
                let Some(handle_ref) = sidecars.get(conversation_id) else {
                    return Err(BeginRetirementError::Absent);
                };
                handle_retirement_owner(handle_ref).map_err(BeginRetirementError::Fatal)?;
                condition_matches_handle(conversation_id, handle_ref, condition)?;
                let handle = sidecars.remove(conversation_id).ok_or_else(|| {
                    BeginRetirementError::Retry(format!(
                        "{conversation_id} disappeared before retirement could fence it"
                    ))
                })?;
                let mut retirements = self.retirements.lock().await;
                self.install_retirement_entry_locked(
                    &mut retirements,
                    &mut gates,
                    conversation_id,
                    handle,
                )?
            }
        };

        Ok(self
            .ensure_retirement_attempt(entry, retry_unconfirmed)
            .await)
    }

    async fn wait_for_retirement_attempt(
        &self,
        ticket: &mut RetirementTicket,
    ) -> Result<(), String> {
        loop {
            match ticket.receiver.borrow().clone() {
                RetirementStatus::Terminal { owner } if owner == ticket.entry.owner => {
                    return Ok(());
                }
                RetirementStatus::Unconfirmed { attempt, error } if attempt >= ticket.attempt => {
                    return Err(error);
                }
                _ => {}
            }

            if ticket.receiver.changed().await.is_err() {
                return match ticket.receiver.borrow().clone() {
                    RetirementStatus::Terminal { owner } if owner == ticket.entry.owner => Ok(()),
                    RetirementStatus::Unconfirmed { attempt, error }
                        if attempt >= ticket.attempt =>
                    {
                        Err(error)
                    }
                    _ => Err(format!(
                        "retirement watcher closed for {} owner {}",
                        ticket.entry.conversation_id,
                        ticket.entry.owner.get()
                    )),
                };
            }
        }
    }

    async fn wait_for_retirement_attempt_until(
        &self,
        ticket: &mut RetirementTicket,
        deadline: tokio::time::Instant,
        timeout_error: impl Fn() -> String,
    ) -> Result<(), String> {
        loop {
            match ticket.receiver.borrow().clone() {
                RetirementStatus::Terminal { owner } if owner == ticket.entry.owner => {
                    return Ok(());
                }
                RetirementStatus::Unconfirmed { attempt, error } if attempt >= ticket.attempt => {
                    return Err(error);
                }
                _ => {}
            }

            let changed = tokio::time::timeout_at(deadline, ticket.receiver.changed()).await;
            match changed {
                Ok(Ok(())) => continue,
                Ok(Err(_)) => {
                    return match ticket.receiver.borrow().clone() {
                        RetirementStatus::Terminal { owner } if owner == ticket.entry.owner => {
                            Ok(())
                        }
                        RetirementStatus::Unconfirmed { attempt, error }
                            if attempt >= ticket.attempt =>
                        {
                            Err(error)
                        }
                        _ => Err(format!(
                            "retirement watcher closed for {} owner {}",
                            ticket.entry.conversation_id,
                            ticket.entry.owner.get()
                        )),
                    };
                }
                Err(_) => {
                    return match ticket.receiver.borrow().clone() {
                        RetirementStatus::Terminal { owner } if owner == ticket.entry.owner => {
                            Ok(())
                        }
                        _ => Err(timeout_error()),
                    };
                }
            }
        }
    }

    /// Atomically excludes a target conversation from spawning or becoming
    /// live while a lineage operation prepares and adopts it.
    pub async fn reserve_lineage_target(
        &self,
        conversation_id: &str,
    ) -> Result<LineageTargetReservation, String> {
        // Lock order is always sidecars -> lifecycle_gates. Neither guard is
        // retained across an await outside this short acquisition section.
        if !self.lifecycle_is_open() {
            return Err("REGISTRY_SHUTTING_DOWN: sidecar lifecycle is closed".to_string());
        }
        let sidecars = self.sidecars.read().await;
        let mut gates = self.lifecycle_gates.lock().await;
        if !self.lifecycle_is_open() {
            return Err("REGISTRY_SHUTTING_DOWN: sidecar lifecycle is closed".to_string());
        }
        if sidecars
            .get(conversation_id)
            .is_some_and(|handle| !handle.is_killed())
        {
            return Err("LINEAGE_TARGET_LIVE: target runtime already exists".to_string());
        }
        if let Some(gate) = gates.get(conversation_id) {
            return Err(match gate {
                LifecycleGate::Spawning { .. } => {
                    "LINEAGE_PREPARATION_BUSY: target runtime is spawning".to_string()
                }
                LifecycleGate::Terminating { entry, .. } => match entry.snapshot_status() {
                    RetirementStatus::Unconfirmed { error, .. } => {
                        format!("LINEAGE_TARGET_QUARANTINED: target remains fenced ({error})")
                    }
                    _ => "LINEAGE_PREPARATION_BUSY: target runtime is terminating".to_string(),
                },
                LifecycleGate::LineageReserved { .. } => {
                    "LINEAGE_PREPARATION_BUSY: target is already reserved".to_string()
                }
                LifecycleGate::LineageQuarantined { reason, .. } => format!(
                    "LINEAGE_TARGET_QUARANTINED: target remains fenced ({})",
                    reason
                ),
            });
        }
        let token = uuid::Uuid::new_v4().to_string();
        gates.insert(
            conversation_id.to_string(),
            LifecycleGate::LineageReserved {
                token: token.clone(),
            },
        );
        Ok(LineageTargetReservation {
            lifecycle_gates: Arc::clone(&self.lifecycle_gates),
            conversation_id: conversation_id.to_string(),
            token,
            armed: true,
            drop_action: LineageReservationDropAction::Release,
        })
    }

    #[cfg(test)]
    async fn install_spawn_gate_for_test(&self, conversation_id: &str) -> SpawnGateGuard {
        let _sidecars = self.sidecars.write().await;
        let mut gates = self.lifecycle_gates.lock().await;
        let lifecycle_epoch = self.lifecycle_epoch.load(Ordering::Acquire);
        install_spawn_gate(
            &mut gates,
            Arc::clone(&self.lifecycle_gates),
            conversation_id,
            lifecycle_epoch,
        )
    }

    fn bind_pending_spawn(
        &self,
        spawn_guard: SpawnGateGuard,
        pending: lifecycle::PendingSidecar,
    ) -> PendingSpawnOwner {
        PendingSpawnOwner {
            registry: self.clone(),
            spawn_guard: Some(spawn_guard),
            pending: Some(pending),
        }
    }

    fn spawn_pending_spawn_cleanup_task(
        &self,
        mut spawn_guard: SpawnGateGuard,
        pending: lifecycle::PendingSidecar,
        error: String,
    ) -> tokio::sync::oneshot::Receiver<String> {
        let (result_tx, result_rx) = tokio::sync::oneshot::channel();
        spawn_guard.armed = false;

        let registry = self.clone();
        let lifecycle_gates = Arc::clone(&spawn_guard.lifecycle_gates);
        let conversation_id = spawn_guard.conversation_id.clone();
        let token = spawn_guard.token.clone();
        let lifecycle_epoch = spawn_guard.lifecycle_epoch();
        let completion = spawn_guard.completed.clone();

        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let final_error = registry
                    .run_pending_spawn_cleanup(spawn_guard, pending, error)
                    .await;
                let _ = result_tx.send(final_error);
            });
        } else if let Ok(mut gates) = lifecycle_gates.try_lock() {
            let runtime_error =
                "registry spawn cleanup runtime unavailable before exact cleanup task launch"
                    .to_string();
            if matches_spawn_gate(gates.get(&conversation_id), &token, lifecycle_epoch) {
                gates.insert(
                    conversation_id.clone(),
                    LifecycleGate::LineageQuarantined {
                        token,
                        reason: runtime_error.clone(),
                    },
                );
                let _ = completion.send(SpawnGateOutcome::Failed(format!(
                    "spawn fenced after cleanup authority failure: {}",
                    runtime_error
                )));
            }
            let _ = result_tx.send(format!(
                "{error}; exact child termination was not confirmed: {runtime_error}"
            ));
        } else {
            let _ = result_tx.send(format!(
                "{error}; exact child termination was not confirmed: registry spawn cleanup runtime unavailable before gate quarantine"
            ));
        }

        result_rx
    }

    async fn run_pending_spawn_cleanup(
        &self,
        spawn_guard: SpawnGateGuard,
        pending: lifecycle::PendingSidecar,
        error: String,
    ) -> String {
        let conversation_id = spawn_guard.conversation_id.clone();
        let token = spawn_guard.token.clone();
        let lifecycle_epoch = spawn_guard.lifecycle_epoch();
        let completion = spawn_guard.completed.clone();
        let lifecycle::PendingSidecar {
            handle: exact_handle,
            publication_ack,
            unpublished_host,
            #[cfg(not(test))]
                startup_rx: _startup_rx,
        } = pending;
        drop(publication_ack);
        let _discard_publication = unpublished_host.publish();

        match handle_retirement_owner(&exact_handle) {
            Ok(_) => {
                let retained_entry = {
                    let mut gates = self.lifecycle_gates.lock().await;
                    let mut retirements = self.retirements.lock().await;
                    if matches_spawn_gate(gates.get(&conversation_id), &token, lifecycle_epoch) {
                        Some(
                            self.install_retirement_entry_with_token_locked(
                                &mut retirements,
                                &mut gates,
                                &conversation_id,
                                token.clone(),
                                exact_handle,
                                RetirementStatus::Unconfirmed {
                                    attempt: 0,
                                    error: error.clone(),
                                },
                            )
                            .expect("validated pending cleanup handle must promote to retirement"),
                        )
                    } else {
                        Some(
                            self.install_detached_retirement_entry_with_token_locked(
                                &mut retirements,
                                &conversation_id,
                                token.clone(),
                                exact_handle,
                                RetirementStatus::Unconfirmed {
                                    attempt: 0,
                                    error: error.clone(),
                                },
                            )
                            .expect("validated pending cleanup handle must remain retryable"),
                        )
                    }
                };

                if let Some(entry) = retained_entry {
                    let mut ticket = self.launch_retirement_attempt_sync(Arc::clone(&entry));
                    let final_error = match self.wait_for_retirement_attempt(&mut ticket).await {
                        Ok(()) => error,
                        Err(cleanup_error) => format!(
                            "{error}; exact child termination was not confirmed: {cleanup_error}"
                        ),
                    };
                    let _ = completion.send(SpawnGateOutcome::Failed(final_error.clone()));
                    return final_error;
                }
            }
            Err(cleanup_error) => {
                let mut sidecars = self.sidecars.write().await;
                let mut gates = self.lifecycle_gates.lock().await;
                if matches_spawn_gate(gates.get(&conversation_id), &token, lifecycle_epoch) {
                    self.preserve_quarantined_handle_locked(
                        &mut sidecars,
                        &mut gates,
                        conversation_id.clone(),
                        exact_handle,
                        cleanup_error.clone(),
                    );
                    let _ = completion.send(SpawnGateOutcome::Failed(format!(
                        "spawn fenced after cleanup authority failure: {}",
                        cleanup_error
                    )));
                }
                return format!(
                    "{error}; exact child termination was not confirmed: {cleanup_error}"
                );
            }
        }
        let runtime_error =
            "registry spawn cleanup could not retain exact termination authority".to_string();
        quarantine_pending_spawn_gate(
            &spawn_guard.lifecycle_gates,
            &conversation_id,
            &token,
            lifecycle_epoch,
            runtime_error.clone(),
        )
        .await;
        let final_error =
            format!("{error}; exact child termination was not confirmed: {runtime_error}");
        let _ = completion.send(SpawnGateOutcome::Failed(final_error.clone()));
        final_error
    }

    #[cfg(test)]
    async fn publish_spawned_handle(
        &self,
        spawn_guard: &SpawnGateGuard,
        spawn_epoch: u64,
        handle: Handle,
        publication_ack: oneshot::Sender<()>,
    ) -> Result<(), (String, Handle)> {
        let mut handle = Some(handle);
        let mut publication_ack = Some(publication_ack);
        let rejection = {
            let mut sidecars = self.sidecars.write().await;
            let gates = self.lifecycle_gates.lock().await;
            let current_epoch = self.lifecycle_epoch.load(Ordering::Acquire);
            let rejection_reason = if current_epoch != spawn_epoch {
                Some(format!(
                    "registry lifecycle epoch changed during spawn ({spawn_epoch} -> {current_epoch})"
                ))
            } else if !self.lifecycle_is_open() {
                Some("registry lifecycle closed during spawn".to_string())
            } else if !matches_spawn_gate(
                gates.get(&spawn_guard.conversation_id),
                &spawn_guard.token,
                spawn_epoch,
            ) {
                Some("registry spawn ownership changed before publication".to_string())
            } else if handle
                .as_ref()
                .is_some_and(|candidate| candidate.conversation_id != spawn_guard.conversation_id)
            {
                Some("registry spawn conversation changed before publication".to_string())
            } else if handle
                .as_ref()
                .is_some_and(|candidate| !*candidate.ready_receiver().borrow())
            {
                Some("registry refused to publish a sidecar before exact Ready".to_string())
            } else if sidecars.contains_key(&spawn_guard.conversation_id) {
                Some("registry sidecar appeared before spawn publication".to_string())
            } else {
                None
            };

            if let Some(reason) = rejection_reason {
                publication_ack.take();
                Some((reason, handle.take().expect("unpublished spawn handle")))
            } else {
                sidecars.insert(
                    spawn_guard.conversation_id.clone(),
                    handle.take().expect("ready spawn handle"),
                );
                if publication_ack
                    .take()
                    .expect("publication acknowledgement")
                    .send(())
                    .is_err()
                {
                    let handle = sidecars
                        .remove(&spawn_guard.conversation_id)
                        .expect("just-published spawn handle");
                    Some((
                        "registry publication acknowledgement closed".to_string(),
                        handle,
                    ))
                } else {
                    None
                }
            }
        };

        let Some((mut error, mut rejected_handle)) = rejection else {
            return Ok(());
        };
        if let Err(termination) = rejected_handle.kill_confirmed().await {
            error.push_str(&format!(
                "; exact child termination was not confirmed: {termination}"
            ));
        }
        Err((error, rejected_handle))
    }

    async fn await_pending_spawn_ready(
        &self,
        pending: &mut lifecycle::PendingSidecar,
    ) -> Result<(), String> {
        #[cfg(not(test))]
        {
            let startup_failure = match tokio::time::timeout(
                std::time::Duration::from_secs(10),
                &mut pending.startup_rx,
            )
            .await
            {
                Ok(Ok(Ok(()))) => None,
                Ok(Ok(Err(error))) => {
                    Some(format!("registry host birth attestation failed: {error:?}"))
                }
                Ok(Err(_)) => Some("registry stdout closed before exact Ready".to_string()),
                Err(_) => Some("registry readiness timed out after 10 seconds".to_string()),
            };
            if let Some(error) = startup_failure {
                return Err(error);
            }
            pending.handle.mark_ready();
        }
        if !*pending.handle.ready_receiver().borrow() {
            return Err("registry refused to publish a sidecar before exact Ready".to_string());
        }
        Ok(())
    }

    async fn publish_pending_spawn(
        &self,
        mut pending_owner: PendingSpawnOwner,
    ) -> Result<PendingSpawnPublicationReceipt, String> {
        if let Err(error) = self
            .await_pending_spawn_ready(pending_owner.pending_mut())
            .await
        {
            let cleanup = pending_owner.detach_cleanup(error);
            return Err(cleanup
                .await
                .expect("detached pending spawn cleanup must report a final outcome"));
        }

        let spawn_epoch = pending_owner.spawn_epoch();
        let spawn_token = pending_owner.spawn_token();
        let conversation_id = pending_owner.conversation_id();
        let published_owner = pending_owner.published_owner();

        let mut detached_cleanup = None;
        let rejection_reason = {
            let mut sidecars = self.sidecars.write().await;
            let mut gates = self.lifecycle_gates.lock().await;
            let current_epoch = self.lifecycle_epoch.load(Ordering::Acquire);
            let pending = pending_owner.pending_mut();
            let rejection_reason = if current_epoch != spawn_epoch {
                Some(format!(
                    "registry lifecycle epoch changed during spawn ({spawn_epoch} -> {current_epoch})"
                ))
            } else if !self.lifecycle_is_open() {
                Some("registry lifecycle closed during spawn".to_string())
            } else if !matches_spawn_gate(gates.get(&conversation_id), &spawn_token, spawn_epoch) {
                Some("registry spawn ownership changed before publication".to_string())
            } else if pending.handle.conversation_id != conversation_id {
                Some("registry spawn conversation changed before publication".to_string())
            } else if sidecars.contains_key(&conversation_id) {
                Some("registry sidecar appeared before spawn publication".to_string())
            } else {
                None
            };

            if rejection_reason.is_none() {
                let (mut spawn_guard, pending) = pending_owner.take_parts();
                sidecars.insert(conversation_id.clone(), pending.handle);
                if pending.publication_ack.send(()).is_err() {
                    let rejected_handle = sidecars
                        .remove(&conversation_id)
                        .expect("just-published spawn handle");
                    let (discard_ack, _discard_rx) = tokio::sync::oneshot::channel();
                    detached_cleanup = Some(self.spawn_pending_spawn_cleanup_task(
                        spawn_guard,
                        lifecycle::PendingSidecar {
                            handle: rejected_handle,
                            publication_ack: discard_ack,
                            unpublished_host: pending.unpublished_host,
                            #[cfg(not(test))]
                            startup_rx: pending.startup_rx,
                        },
                        "registry publication acknowledgement closed".to_string(),
                    ));
                    Some("registry publication acknowledgement closed".to_string())
                } else {
                    let _publication = pending.unpublished_host.publish();
                    gates.remove(&conversation_id);
                    spawn_guard.armed = false;
                    None
                }
            } else {
                rejection_reason
            }
        };

        if let Some(error) = rejection_reason {
            let cleanup = detached_cleanup.unwrap_or_else(|| pending_owner.detach_cleanup(error));
            return Err(cleanup
                .await
                .expect("detached pending spawn cleanup must report a final outcome"));
        }

        if let Some(spawn_guard) = pending_owner.spawn_guard.as_mut() {
            spawn_guard.armed = false;
        }
        Ok(PendingSpawnPublicationReceipt {
            owner: published_owner,
            lifecycle_epoch: spawn_epoch,
            spawn_token,
            acknowledged: true,
        })
    }

    /// Get or spawn a sidecar for a conversation.
    /// Returns Ok(()) if successful, Err if at capacity with all busy sidecars.
    ///
    /// Uses a spawning sentinel to prevent TOCTOU races: if another caller is
    /// already spawning a sidecar for the same conversation_id, we wait for that
    /// spawn to complete instead of spawning a duplicate.
    ///
    /// In test builds, creates a mock handle.
    /// In non-test builds, spawns a real Node.js sidecar process.
    pub async fn get_or_spawn(&self, conversation_id: &str) -> Result<(), String> {
        loop {
            // The shared lock order is sidecars -> lifecycle_gates. The two
            // guards make the live/spawning/reserved decision atomic.
            let mut sidecars = self.sidecars.write().await;
            #[allow(unused_mut)]
            let mut gates = self.lifecycle_gates.lock().await;
            if !self.lifecycle_is_open() {
                return Err("REGISTRY_SHUTTING_DOWN: sidecar lifecycle is closed".to_string());
            }
            if let Some(gate) = gates.get(conversation_id) {
                match gate {
                    LifecycleGate::LineageReserved { .. } => {
                        return Err(
                            "LINEAGE_PREPARATION_BUSY: target is reserved for lineage".to_string()
                        );
                    }
                    LifecycleGate::LineageQuarantined { reason, .. } => {
                        return Err(format!(
                            "LINEAGE_TARGET_QUARANTINED: target remains fenced ({})",
                            reason
                        ));
                    }
                    LifecycleGate::Terminating { entry, .. } => {
                        return Err(match entry.snapshot_status() {
                            RetirementStatus::Unconfirmed { error, .. } => format!(
                                "SIDECAR_TERMINATING: exact termination remains unconfirmed ({error})"
                            ),
                            _ => {
                                "SIDECAR_TERMINATING: conversation is fenced during exact termination"
                                    .to_string()
                            }
                        });
                    }
                    LifecycleGate::Spawning { completed, .. } => {
                        let mut completion = completed.subscribe();
                        drop(gates);
                        drop(sidecars);
                        if matches!(&*completion.borrow(), SpawnGateOutcome::Pending) {
                            let _ = completion.changed().await;
                        }
                        let outcome = completion.borrow().clone();
                        match outcome {
                            SpawnGateOutcome::Pending | SpawnGateOutcome::Retry => continue,
                            SpawnGateOutcome::Failed(error) => return Err(error),
                        }
                    }
                }
            }

            if let Some(handle) = sidecars.get(conversation_id) {
                if handle.is_killed() {
                    eprintln!(
                        "[registry] Removing dead sidecar for {} (auto-reclaim on re-use)",
                        conversation_id
                    );
                    sidecars.remove(conversation_id);
                } else if is_ingress_fenced_real_handle(handle) {
                    let expected_generation = handle.process_generation();
                    drop(gates);
                    drop(sidecars);

                    let mut retirement = match self
                        .begin_retirement(
                            conversation_id,
                            RetirementCondition::ExactGeneration {
                                process_generation: expected_generation,
                            },
                            false,
                            false,
                        )
                        .await
                    {
                        Ok(ticket) => ticket,
                        Err(BeginRetirementError::Retry(_)) => continue,
                        Err(BeginRetirementError::Absent) => continue,
                        Err(BeginRetirementError::Fatal(error)) => {
                            return Err(format!(
                                "failed to fence EOF-poisoned sidecar {}: {}",
                                conversation_id, error
                            ));
                        }
                    };
                    if let Err(error) = self.wait_for_retirement_attempt(&mut retirement).await {
                        return Err(format!(
                            "failed to confirm EOF-poisoned sidecar termination for {}: {}",
                            conversation_id, error
                        ));
                    }
                    continue;
                } else {
                    if let Some(handle) = sidecars.get_mut(conversation_id) {
                        handle.touch();
                    }
                    return Ok(());
                }
            }

            let capacity_in_use = Self::capacity_in_use(&sidecars, &gates);
            if capacity_in_use >= self.max_sidecars {
                let dead_ids: Vec<String> = sidecars
                    .iter()
                    .filter(|(_, handle)| handle.is_killed())
                    .map(|(id, _)| id.clone())
                    .collect();
                for id in &dead_ids {
                    eprintln!("[registry] Removing dead sidecar for {}", id);
                    sidecars.remove(id);
                }
                if Self::capacity_in_use(&sidecars, &gates) >= self.max_sidecars {
                    let lru_idle = sidecars
                        .iter()
                        .filter(|(id, handle)| {
                            !handle.has_active_request() && !id.starts_with("__")
                        })
                        .min_by_key(|(_, handle)| handle.last_activity)
                        .map(|(id, _)| id.clone());
                    let Some(id_to_evict) = lru_idle else {
                        return Err(format!(
                            "Maximum concurrent sessions reached ({}). Please wait for an existing session to complete or close one.",
                            self.max_sidecars
                        ));
                    };
                    let expected_generation = sidecars
                        .get(&id_to_evict)
                        .map(|handle| handle.process_generation())
                        .expect("LRU candidate must remain registered while locked");
                    let expected_last_activity = sidecars
                        .get(&id_to_evict)
                        .map(|handle| handle.last_activity)
                        .expect("LRU candidate must remain registered while locked");
                    drop(gates);
                    drop(sidecars);

                    let mut retirement = match self
                        .begin_retirement(
                            &id_to_evict,
                            RetirementCondition::ExactIdle {
                                process_generation: expected_generation,
                                last_activity: expected_last_activity,
                            },
                            false,
                            false,
                        )
                        .await
                    {
                        Ok(ticket) => ticket,
                        Err(BeginRetirementError::Retry(_)) => continue,
                        Err(BeginRetirementError::Absent) => continue,
                        Err(BeginRetirementError::Fatal(error)) => {
                            return Err(format!(
                                "failed to evict idle sidecar {}: {}",
                                id_to_evict, error
                            ));
                        }
                    };
                    eprintln!("[registry] Evicting idle sidecar for {}", id_to_evict);
                    if let Err(error) = self.wait_for_retirement_attempt(&mut retirement).await {
                        return Err(format!(
                            "failed to evict idle sidecar {}: {}",
                            id_to_evict, error
                        ));
                    }
                    continue;
                }
            }

            #[cfg(test)]
            {
                let handle = Handle::new_mock(conversation_id.to_string());
                sidecars.insert(conversation_id.to_string(), handle);
                return Ok(());
            }

            #[cfg(not(test))]
            {
                let lifecycle_epoch = self.lifecycle_epoch.load(Ordering::Acquire);
                let spawn_guard = install_spawn_gate(
                    &mut gates,
                    Arc::clone(&self.lifecycle_gates),
                    conversation_id,
                    lifecycle_epoch,
                );
                drop(gates);
                drop(sidecars);

                let spawn_result = lifecycle::spawn_sidecar(conversation_id, self.clone()).await;
                match spawn_result {
                    Ok(pending) => {
                        let pending_owner = self.bind_pending_spawn(spawn_guard, pending);
                        return self.publish_pending_spawn(pending_owner).await.map(|_| ());
                    }
                    Err(error) => {
                        spawn_guard.release().await;
                        return Err(error);
                    }
                }
            }
        }
    }

    /// Get or spawn a sidecar with a window for event emission.
    /// This is the preferred method when you have a window context.
    pub async fn get_or_spawn_with_window(
        &self,
        conversation_id: &str,
        window: tauri::Window,
    ) -> Result<(), String> {
        // First, get or spawn the sidecar
        self.get_or_spawn(conversation_id).await?;

        // Then set the window
        let mut sidecars = self.sidecars.write().await;
        if let Some(handle) = sidecars.get_mut(conversation_id) {
            handle.set_window(window);
        }

        Ok(())
    }

    /// Send a command to a conversation's sidecar.
    /// Returns error if no sidecar exists for the conversation.
    pub async fn send_command(
        &self,
        conversation_id: &str,
        command: SidecarCommand,
    ) -> Result<(), String> {
        let sender = {
            let sidecars = self.sidecars.read().await;
            sidecars
                .get(conversation_id)
                .and_then(|handle| handle.command_tx().cloned())
                .ok_or_else(|| format!("No live sidecar for conversation: {}", conversation_id))?
        };
        let payload = serde_json::to_string(&command)
            .map_err(|error| format!("Failed to serialize command: {}", error))?;
        sender
            .send(payload)
            .await
            .map_err(|error| format!("Failed to send command: {}", error))
    }

    /// Reserve capacity on the exact leased sidecar before entering any
    /// synchronous profile/DB critical section. Fulfilling the returned permit
    /// is non-async and preserves FIFO ordering with later commands on the same
    /// per-sidecar channel.
    pub(crate) async fn reserve_query_command(
        &self,
        conversation_id: &str,
        lease: &QueryLease,
    ) -> Result<ReservedQueryCommand, String> {
        let (sender, dispatch) = {
            let sidecars = self.sidecars.read().await;
            let handle = sidecars
                .get(conversation_id)
                .ok_or_else(|| format!("QUERY_UNAVAILABLE: {}", conversation_id))?;
            let dispatch = handle.query_dispatch_authority(lease)?;
            let sender = handle
                .command_tx()
                .cloned()
                .ok_or_else(|| "QUERY_UNAVAILABLE: sidecar command channel closed".to_string())?;
            (sender, dispatch)
        };
        let permit = sender
            .reserve_owned()
            .await
            .map_err(|error| format!("QUERY_UNAVAILABLE: {}", error))?;
        Ok(ReservedQueryCommand {
            permit: Some(permit),
            dispatch,
        })
    }

    /// Acquire the sole query owner for a conversation.
    pub async fn acquire_query_lease(
        &self,
        conversation_id: &str,
        query_id: &str,
    ) -> Result<QueryLeaseGuard, String> {
        let (lease, newly_acquired) = {
            let mut sidecars = self.sidecars.write().await;
            let handle = sidecars
                .get_mut(conversation_id)
                .ok_or_else(|| format!("No sidecar for conversation: {}", conversation_id))?;
            handle.touch();
            handle.acquire_query_lease(query_id)?
        };

        Ok(QueryLeaseGuard {
            sidecars: Arc::clone(&self.sidecars),
            conversation_id: conversation_id.to_string(),
            lease,
            newly_acquired,
            armed: newly_acquired,
        })
    }

    /// Release only an exact query lease.
    pub async fn release_query_lease(
        &self,
        conversation_id: &str,
        query_id: &str,
        lease_id: &str,
        process_generation: u64,
    ) -> bool {
        let mut sidecars = self.sidecars.write().await;
        sidecars.get_mut(conversation_id).is_some_and(|handle| {
            handle.release_query_lease(query_id, lease_id, process_generation)
        })
    }

    /// Resolve a query ID to its exact current lease and cancel through the
    /// conversation-owned handle.
    pub async fn cancel_owned_query(&self, query_id: &str) -> Result<(), String> {
        let matches: Vec<(String, QueryLease)> = {
            let sidecars = self.sidecars.read().await;
            sidecars
                .iter()
                .filter_map(|(conversation_id, handle)| {
                    handle
                        .query_lease()
                        .filter(|lease| lease.query_id == query_id)
                        .map(|lease| (conversation_id.clone(), lease.clone()))
                })
                .collect()
        };

        match matches.as_slice() {
            [] => Err(format!("QUERY_LEASE_STALE: {}", query_id)),
            [(conversation_id, lease)] => {
                self.cancel_query(
                    conversation_id,
                    &lease.query_id,
                    &lease.lease_id,
                    lease.process_generation,
                )
                .await
            }
            _ => Err(format!("QUERY_ID_AMBIGUOUS: {}", query_id)),
        }
    }

    /// Cancel one exact lease without holding the registry lock across the send.
    pub async fn cancel_query(
        &self,
        conversation_id: &str,
        query_id: &str,
        lease_id: &str,
        process_generation: u64,
    ) -> Result<(), String> {
        loop {
            let sender = {
                let mut sidecars = self.sidecars.write().await;
                let handle = sidecars
                    .get_mut(conversation_id)
                    .ok_or_else(|| format!("QUERY_UNAVAILABLE: {}", conversation_id))?;
                if handle.try_suppress_pending_query(query_id, lease_id, process_generation)? {
                    return Ok(());
                }
                handle.command_tx().cloned().ok_or_else(|| {
                    "QUERY_UNAVAILABLE: sidecar command channel closed".to_string()
                })?
            };
            let permit = sender
                .reserve_owned()
                .await
                .map_err(|error| format!("QUERY_UNAVAILABLE: {}", error))?;
            let payload = serde_json::to_string(&SidecarCommand::Interrupt {
                id: query_id.to_string(),
            })
            .map_err(|error| format!("Failed to serialize interrupt: {}", error))?;

            let cancellation = {
                let mut sidecars = self.sidecars.write().await;
                let handle = sidecars
                    .get_mut(conversation_id)
                    .ok_or_else(|| format!("QUERY_UNAVAILABLE: {}", conversation_id))?;
                handle.cancel_query(query_id, lease_id, process_generation)
            }?;

            match cancellation {
                QueryCancellation::PendingSuppressed => return Ok(()),
                QueryCancellation::Dispatched(sender_after_commit) => {
                    drop(sender_after_commit);
                    permit.send(payload);
                    return Ok(());
                }
            }
        }
    }

    /// Kill a sidecar by conversation_id (idempotent)
    pub async fn kill(&self, conversation_id: &str) {
        let mut retirement = match self
            .begin_retirement(conversation_id, RetirementCondition::AnyPresent, true, true)
            .await
        {
            Ok(ticket) => ticket,
            Err(BeginRetirementError::Absent) => return,
            Err(BeginRetirementError::Retry(error)) | Err(BeginRetirementError::Fatal(error)) => {
                eprintln!(
                    "[registry] kill could not begin retirement for {}: {}",
                    conversation_id, error
                );
                return;
            }
        };
        if let Err(error) = self.wait_for_retirement_attempt(&mut retirement).await {
            eprintln!(
                "[registry] kill could not confirm sidecar termination for {}: {}",
                conversation_id, error
            );
        }
    }

    /// Fence only the source process generation that accepted a control
    /// command. The exact handle is removed under the registry lock, then the
    /// lock is dropped before process termination. A newer replacement is never
    /// touched. Absence or replacement is not accepted as proof that the
    /// captured process died: without an exact handle to terminate, the caller
    /// must quarantine its target fail closed.
    pub(crate) async fn fence_sidecar_generation(
        &self,
        conversation_id: &str,
        expected_generation: u64,
    ) -> Result<(), FenceSidecarGenerationError> {
        let mut retirement = match self
            .begin_retirement(
                conversation_id,
                RetirementCondition::ExactGeneration {
                    process_generation: expected_generation,
                },
                true,
                true,
            )
            .await
        {
            Ok(ticket) => ticket,
            Err(BeginRetirementError::Absent) => {
                return Err(FenceSidecarGenerationError::NotClaimed(format!(
                    "captured source generation {expected_generation} is no longer registered"
                )))
            }
            Err(BeginRetirementError::Retry(error)) | Err(BeginRetirementError::Fatal(error)) => {
                return Err(FenceSidecarGenerationError::NotClaimed(error));
            }
        };
        self.wait_for_retirement_attempt_until(
            &mut retirement,
            tokio::time::Instant::now() + EXACT_GENERATION_FENCE_TIMEOUT,
            || "exact-generation termination confirmation timed out".to_string(),
        )
        .await
        .map_err(FenceSidecarGenerationError::Attempted)
    }

    /// Drain every registered owner while the caller holds
    /// `restart_transition`. The lifecycle transition and the snapshot of all
    /// live/spawning/retiring owners happen under the canonical
    /// sidecars -> gates -> retirements lock order.
    async fn drain_lifecycle_under_transition(
        &self,
        mode: RegistryDrainMode,
    ) -> (u64, Vec<String>) {
        let operation = mode.operation();
        let (
            lifecycle_epoch,
            fresh_retirements,
            existing_retirements,
            mut spawn_owners,
            mut failures,
            mut reported_conversations,
        ) = {
            let mut sidecars = self.sidecars.write().await;
            let mut gates = self.lifecycle_gates.lock().await;
            let mut retirements = self.retirements.lock().await;

            let lifecycle_epoch = match mode {
                RegistryDrainMode::Restart => {
                    let state = self.lifecycle_state.load(Ordering::Acquire);
                    if state != REGISTRY_LIFECYCLE_OPEN
                        && state != REGISTRY_LIFECYCLE_RESTART_FENCED
                    {
                        let reason = if state == REGISTRY_LIFECYCLE_TERMINAL {
                            "registry lifecycle is terminal".to_string()
                        } else {
                            format!("registry lifecycle state {state} is invalid and fail-closed")
                        };
                        return (
                            self.lifecycle_epoch.load(Ordering::Acquire),
                            vec![format!("restart drain refused: {reason}")],
                        );
                    }

                    if state == REGISTRY_LIFECYCLE_OPEN {
                        // A reservation is owned by an in-flight database
                        // lineage transaction and an entryless quarantine can
                        // intentionally survive for the app lifetime. Neither
                        // is drainable here. Reject an initial transition before
                        // OPEN becomes globally fenced. Recovery drains already
                        // start fenced and must retain that state.
                        let blockers = gates
                            .iter()
                            .filter_map(|(conversation_id, gate)| match gate {
                                LifecycleGate::LineageReserved { .. } => Some(format!(
                                    "restart drain blocked by lineage reservation for {conversation_id}"
                                )),
                                LifecycleGate::LineageQuarantined { reason, .. } => Some(format!(
                                    "restart drain blocked by lineage quarantine for {conversation_id}: {reason}"
                                )),
                                LifecycleGate::Spawning { .. }
                                | LifecycleGate::Terminating { .. } => None,
                            })
                            .collect::<Vec<_>>();
                        if !blockers.is_empty() {
                            return (self.lifecycle_epoch.load(Ordering::Acquire), blockers);
                        }

                        self.lifecycle_state
                            .store(REGISTRY_LIFECYCLE_RESTART_FENCED, Ordering::Release);
                        self.lifecycle_epoch.fetch_add(1, Ordering::AcqRel) + 1
                    } else {
                        self.lifecycle_epoch.load(Ordering::Acquire)
                    }
                }
                RegistryDrainMode::Terminal => {
                    self.lifecycle_state
                        .store(REGISTRY_LIFECYCLE_TERMINAL, Ordering::Release);
                    self.restart_permit_epoch.store(0, Ordering::Release);
                    self.lifecycle_epoch.fetch_add(1, Ordering::AcqRel) + 1
                }
            };

            let live_handles = sidecars.drain().collect::<Vec<_>>();
            let mut seen_retirement_tokens = HashSet::new();
            let mut existing_retirements = Vec::new();
            for gate in gates.values() {
                if let LifecycleGate::Terminating { entry, .. } = gate {
                    if seen_retirement_tokens.insert(entry.token.clone()) {
                        existing_retirements.push(Arc::clone(entry));
                    }
                }
            }
            for (token, entry) in retirements.iter() {
                if seen_retirement_tokens.insert(token.clone()) {
                    existing_retirements.push(Arc::clone(entry));
                }
            }

            let mut failures = Vec::new();
            let mut reported_conversations = HashSet::new();
            for (conversation_id, gate) in gates.iter() {
                if let LifecycleGate::LineageQuarantined { reason, .. } = gate {
                    reported_conversations.insert(conversation_id.clone());
                    failures.push(format!(
                        "{operation} retained quarantined fence for {conversation_id}: {reason}"
                    ));
                }
            }

            let mut fresh_entries = Vec::new();
            let pure_spawn_watchers = gates
                .iter()
                .filter_map(|(conversation_id, gate)| match gate {
                    LifecycleGate::Spawning { completed, .. }
                        if !live_handles
                            .iter()
                            .any(|(live_conversation, _)| live_conversation == conversation_id) =>
                    {
                        Some(completed.subscribe())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>();

            for (conversation_id, handle) in live_handles {
                if let Some(LifecycleGate::Spawning { completed, .. }) = gates.get(&conversation_id)
                {
                    let _ = completed
                        .send(SpawnGateOutcome::Failed(mode.spawn_rejection().to_string()));
                }
                if let Err(message) = handle_retirement_owner(&handle) {
                    self.preserve_quarantined_handle_locked(
                        &mut sidecars,
                        &mut gates,
                        conversation_id.clone(),
                        handle,
                        message.clone(),
                    );
                    reported_conversations.insert(conversation_id);
                    failures.push(message);
                    continue;
                }
                let entry = match self.install_retirement_entry_locked(
                    &mut retirements,
                    &mut gates,
                    &conversation_id,
                    handle,
                ) {
                    Ok(entry) => entry,
                    Err(error) => {
                        let message = match error {
                            BeginRetirementError::Absent => {
                                format!("{operation} retirement for {conversation_id} disappeared")
                            }
                            BeginRetirementError::Retry(message)
                            | BeginRetirementError::Fatal(message) => message,
                        };
                        reported_conversations.insert(conversation_id);
                        failures.push(message);
                        continue;
                    }
                };
                fresh_entries.push(entry);
            }

            gates.retain(|_, gate| {
                matches!(
                    gate,
                    LifecycleGate::Spawning { .. }
                        | LifecycleGate::Terminating { .. }
                        | LifecycleGate::LineageQuarantined { .. }
                        | LifecycleGate::LineageReserved { .. }
                )
            });
            (
                lifecycle_epoch,
                fresh_entries,
                existing_retirements,
                pure_spawn_watchers,
                failures,
                reported_conversations,
            )
        };

        let mut tickets = Vec::new();
        for entry in fresh_retirements {
            tickets.push(self.launch_retirement_attempt_sync(entry));
        }
        for entry in existing_retirements {
            tickets.push(self.ensure_retirement_attempt(entry, true).await);
        }

        for completion in &mut spawn_owners {
            if matches!(&*completion.borrow(), SpawnGateOutcome::Pending) {
                let _ = completion.changed().await;
            }
        }

        for mut ticket in tickets {
            if let Err(error) = self.wait_for_retirement_attempt(&mut ticket).await {
                reported_conversations.insert(ticket.entry.conversation_id.clone());
                failures.push(format!(
                    "{operation} could not confirm termination for {} owner {} generation {}: {}",
                    ticket.entry.conversation_id,
                    ticket.entry.owner.get(),
                    ticket.entry.process_generation,
                    error
                ));
            }
        }

        // A restart permit is minted only from an observably empty registry.
        // Track already-reported conversations so an Unconfirmed retirement is
        // not double-counted merely because its exact gate remains installed.
        {
            let sidecars = self.sidecars.read().await;
            let gates = self.lifecycle_gates.lock().await;
            let retirements = self.retirements.lock().await;

            for conversation_id in sidecars.keys() {
                if reported_conversations.insert(conversation_id.clone()) {
                    failures.push(format!(
                        "{operation} retained live sidecar for {conversation_id}"
                    ));
                }
            }
            for (conversation_id, gate) in gates.iter() {
                if !reported_conversations.insert(conversation_id.clone()) {
                    continue;
                }
                let state = match gate {
                    LifecycleGate::Spawning { .. } => "spawning",
                    LifecycleGate::LineageReserved { .. } => "lineage reservation",
                    LifecycleGate::LineageQuarantined { .. } => "lineage quarantine",
                    LifecycleGate::Terminating { .. } => "retirement",
                };
                failures.push(format!(
                    "{operation} retained {state} fence for {conversation_id}"
                ));
            }
            for entry in retirements.values() {
                if reported_conversations.insert(entry.conversation_id.clone()) {
                    failures.push(format!(
                        "{operation} retained retirement authority for {} owner {} generation {}",
                        entry.conversation_id,
                        entry.owner.get(),
                        entry.process_generation
                    ));
                }
            }
        }

        (lifecycle_epoch, failures)
    }

    /// Fence births, drain every exact registry owner, and mint a single-use
    /// permit for this exact empty lifecycle epoch. A non-drainable preflight
    /// blocker is rejected while still OPEN; once fencing begins, any error or
    /// cancellation leaves the registry restart-fenced for a recovery drain.
    pub(crate) async fn drain_for_restart(&self) -> Result<RegistryRestartPermit, Vec<String>> {
        let _transition = self.restart_transition.lock().await;
        match self.lifecycle_state.load(Ordering::Acquire) {
            REGISTRY_LIFECYCLE_OPEN | REGISTRY_LIFECYCLE_RESTART_FENCED => {}
            REGISTRY_LIFECYCLE_TERMINAL => {
                return Err(vec![
                    "restart drain refused: registry lifecycle is terminal".to_string(),
                ])
            }
            state => {
                return Err(vec![format!(
                    "restart drain refused: registry lifecycle state {state} is invalid and fail-closed"
                )])
            }
        }
        let outstanding_epoch = self.restart_permit_epoch.load(Ordering::Acquire);
        if outstanding_epoch != 0 {
            return Err(vec![format!(
                "restart drain refused: lifecycle epoch {outstanding_epoch} already has an outstanding permit"
            )]);
        }

        let (lifecycle_epoch, failures) = self
            .drain_lifecycle_under_transition(RegistryDrainMode::Restart)
            .await;
        if !failures.is_empty() {
            return Err(failures);
        }
        if self
            .restart_permit_epoch
            .compare_exchange(0, lifecycle_epoch, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err(vec![format!(
                "restart drain could not reserve lifecycle epoch {lifecycle_epoch}"
            )]);
        }

        Ok(RegistryRestartPermit {
            registry: self.clone(),
            registry_identity: Arc::clone(&self.registry_identity),
            lifecycle_epoch,
            armed: true,
        })
    }

    async fn redeem_restart_permit<F>(
        &self,
        registry_identity: &Arc<()>,
        lifecycle_epoch: u64,
        precommit: F,
    ) -> Result<(), String>
    where
        F: FnOnce() -> Result<(), String>,
    {
        let _transition = self.restart_transition.lock().await;
        let sidecars = self.sidecars.read().await;
        let gates = self.lifecycle_gates.lock().await;
        let retirements = self.retirements.lock().await;

        if !Arc::ptr_eq(registry_identity, &self.registry_identity) {
            return Err("registry restart permit belongs to a different registry".to_string());
        }
        if self.lifecycle_state.load(Ordering::Acquire) != REGISTRY_LIFECYCLE_RESTART_FENCED {
            return Err("registry restart permit cannot reopen a non-fenced lifecycle".to_string());
        }
        if self.lifecycle_epoch.load(Ordering::Acquire) != lifecycle_epoch {
            return Err(format!(
                "registry restart permit epoch {lifecycle_epoch} is stale"
            ));
        }
        if self.restart_permit_epoch.load(Ordering::Acquire) != lifecycle_epoch {
            return Err(format!(
                "registry restart permit epoch {lifecycle_epoch} is no longer authorized"
            ));
        }
        if !sidecars.is_empty() || !gates.is_empty() || !retirements.is_empty() {
            return Err(format!(
                "registry restart permit epoch {lifecycle_epoch} cannot reopen with residual lifecycle state"
            ));
        }

        // The callback is synchronous and runs while every registry
        // publication lock is held. A failed readiness notification therefore
        // leaves the registry fenced; a successful one is immediately followed
        // by the infallible OPEN commit before any birth can acquire the locks.
        precommit()?;

        // All legitimate lifecycle transitions are serialized by
        // restart_transition, and every birth path rechecks lifecycle_state
        // under the publication locks held above.
        self.restart_permit_epoch.store(0, Ordering::Release);
        self.lifecycle_state
            .store(REGISTRY_LIFECYCLE_OPEN, Ordering::Release);
        Ok(())
    }

    /// Terminally close the registry and attempt every remaining exact owner.
    /// Unlike a restart drain, no permit can reopen this lifecycle.
    pub async fn shutdown(&self) -> Result<(), Vec<String>> {
        let _transition = self.restart_transition.lock().await;
        let (_, failures) = self
            .drain_lifecycle_under_transition(RegistryDrainMode::Terminal)
            .await;
        if failures.is_empty() {
            Ok(())
        } else {
            Err(failures)
        }
    }

    /// Broadcast a command to ALL active sidecars (best-effort, fire-and-forget).
    /// Used for cache invalidation signals that should reach every running sidecar.
    pub async fn broadcast_command(&self, command: SidecarCommand) {
        let json = match serde_json::to_string(&command) {
            Ok(j) => j,
            Err(e) => {
                eprintln!("[registry] broadcast serialize error: {}", e);
                return;
            }
        };
        // Snapshot senders under read lock, then release before async sends
        let targets: Vec<(String, mpsc::Sender<String>)> = {
            let sidecars = self.sidecars.read().await;
            sidecars
                .iter()
                .filter_map(|(cid, handle)| handle.command_tx().map(|tx| (cid.clone(), tx.clone())))
                .collect()
        };
        for (cid, tx) in targets {
            if let Err(e) = tx.send(json.clone()).await {
                eprintln!("[registry] broadcast to {}: {}", cid, e);
            }
        }
    }

    /// Broadcast a pre-serialized IPC line to all live sidecars.
    /// Best-effort: one dead sidecar does not fail the overall broadcast.
    pub async fn broadcast_ipc(&self, line: String) {
        let targets: Vec<(String, mpsc::Sender<String>)> = {
            let sidecars = self.sidecars.read().await;
            sidecars
                .iter()
                .filter_map(|(cid, handle)| handle.command_tx().map(|tx| (cid.clone(), tx.clone())))
                .collect()
        };
        for (cid, tx) in targets {
            if let Err(e) = tx.send(line.clone()).await {
                eprintln!("[registry] broadcast ipc to {}: {}", cid, e);
            }
        }
    }

    /// Send a command to a sidecar and wait for response.
    ///
    /// Used for request-response style commands routed through a sidecar process.
    /// If no sidecar exists for the conversation, spawns one first.
    ///
    /// # Arguments
    /// * `conversation_id` - The conversation to route through (use "__system__" for system commands)
    /// * `command` - The command to send
    /// * `request_id` - The request ID to correlate with the response
    /// * `timeout` - Maximum time to wait for response
    ///
    /// # Returns
    /// * `Ok(serde_json::Value)` - The response payload
    /// * `Err(String)` - Error if timeout, spawn failed, or send failed
    pub async fn send_control_and_wait(
        &self,
        conversation_id: &str,
        command: SidecarCommand,
        control_request_id: &str,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, String> {
        self.get_or_spawn(conversation_id).await?;

        let transport = {
            let mut sidecars = self.sidecars.write().await;
            let handle = sidecars
                .get_mut(conversation_id)
                .ok_or_else(|| format!("No sidecar for conversation: {}", conversation_id))?;
            handle.touch();
            handle.control_transport()?
        };
        transport
            .send_control_and_wait(command, control_request_id, timeout)
            .await
    }

    /// Phase-attested control transport for supervised lineage. Once the
    /// command channel accepts the payload, every failure carries the exact
    /// source process generation that must be fenced before target release.
    pub(crate) async fn send_control_and_wait_attested(
        &self,
        conversation_id: &str,
        command: SidecarCommand,
        control_request_id: &str,
        deadline: tokio::time::Instant,
    ) -> Result<AttestedControlResponse, ControlWaitError> {
        tokio::time::timeout_at(deadline, self.get_or_spawn(conversation_id))
            .await
            .map_err(|_| {
                ControlWaitError::PreDispatch(
                    "CONTROL_UNAVAILABLE: terminal deadline elapsed before source spawn"
                        .to_string(),
                )
            })?
            .map_err(ControlWaitError::PreDispatch)?;
        let transport = {
            let mut sidecars = self.sidecars.write().await;
            let handle = sidecars.get_mut(conversation_id).ok_or_else(|| {
                ControlWaitError::PreDispatch(format!(
                    "CONTROL_UNAVAILABLE: no sidecar for conversation {}",
                    conversation_id
                ))
            })?;
            handle.touch();
            handle
                .control_transport()
                .map_err(ControlWaitError::PreDispatch)?
        };
        transport
            .send_control_and_wait_attested(command, control_request_id, deadline)
            .await
    }

    /// Backwards-compatible method name for existing control callers.
    pub async fn send_command_with_response(
        &self,
        conversation_id: &str,
        command: SidecarCommand,
        request_id: &str,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, String> {
        self.send_control_and_wait(conversation_id, command, request_id, timeout)
            .await
    }

    /// Get any available sidecar ID, preferring idle chat sidecars.
    /// Excludes system sidecars (prefixed with __) from preference,
    /// but falls back to them if no chat sidecars exist.
    /// Filters out killed/zombie sidecars (GAP-4 safety).
    ///
    /// **WARNING**: Falls back to busy sidecars when no idle ones exist.
    /// For short commands, use `get_idle_chat_sidecar_id()` instead --
    /// routing through a busy sidecar queues behind the active SDK query
    /// and causes 15s timeouts.
    ///
    /// Returns None if no sidecars are running at all.
    pub async fn get_any_sidecar_id(&self) -> Option<String> {
        let sidecars = self.sidecars.read().await;

        // Prefer idle chat sidecars (non-system, non-busy, alive)
        let idle_chat = sidecars
            .iter()
            .filter(|(id, h)| {
                !id.starts_with("__") && is_selectable_live_handle(h) && !h.has_active_request()
            })
            .max_by_key(|(_, h)| h.last_activity)
            .map(|(id, _)| id.clone());

        if let Some(id) = idle_chat {
            return Some(id);
        }

        // Fall back to any non-system, alive sidecar (even if busy)
        let any_chat = sidecars
            .iter()
            .filter(|(id, h)| !id.starts_with("__") && is_selectable_live_handle(h))
            .map(|(id, _)| id.clone())
            .next();

        if let Some(id) = any_chat {
            return Some(id);
        }

        // Fall back to any alive sidecar at all (including system sidecars)
        sidecars
            .iter()
            .filter(|(_, h)| is_selectable_live_handle(h))
            .map(|(id, _)| id.clone())
            .next()
    }

    /// Get an idle chat sidecar ID. Returns None if no idle chat sidecars exist.
    /// Unlike `get_any_sidecar_id()`, this NEVER falls back to busy sidecars.
    /// Use this for short commands (para-sync, plugins) that must complete
    /// within a timeout and cannot afford to queue behind streaming queries.
    pub async fn get_idle_chat_sidecar_id(&self) -> Option<String> {
        let sidecars = self.sidecars.read().await;

        sidecars
            .iter()
            .filter(|(id, h)| {
                !id.starts_with("__") && is_selectable_live_handle(h) && !h.has_active_request()
            })
            .max_by_key(|(_, h)| h.last_activity)
            .map(|(id, _)| id.clone())
    }

    /// Wait for a sidecar to emit its readiness signal (P0-2,
    /// PLAN-mcp-production-grade-connection). Returns `true` once the sidecar
    /// has signalled ready (resolves immediately if it already has), `false` on
    /// timeout or if no sidecar exists for `conversation_id`.
    ///
    /// The registry read lock is acquired only to clone a watch receiver and is
    /// released BEFORE the await, so this never blocks other registry callers
    /// during the (potentially multi-second cold-boot) wait.
    pub async fn await_ready(&self, conversation_id: &str, timeout: std::time::Duration) -> bool {
        let mut rx = {
            let sidecars = self.sidecars.read().await;
            match sidecars.get(conversation_id) {
                Some(handle) if is_selectable_live_handle(handle) => handle.ready_receiver(),
                None => return false,
                Some(_) => return false,
            }
        };
        // `wait_for` yields a `Ref` borrowing `rx`; collapse it to an owned bool
        // immediately so the borrow never escapes the expression.
        tokio::time::timeout(timeout, rx.wait_for(|&ready| ready))
            .await
            .map(|res| res.is_ok())
            .unwrap_or(false)
    }

    /// Check if a sidecar exists and is alive (not killed).
    /// Does NOT spawn — purely a read check.
    pub async fn has_live_sidecar(&self, conversation_id: &str) -> bool {
        let sidecars = self.sidecars.read().await;
        sidecars
            .get(conversation_id)
            .map(is_selectable_live_handle)
            .unwrap_or(false)
    }

    /// Touch a sidecar to update its last_activity
    #[cfg(test)]
    pub async fn touch(&self, conversation_id: &str) {
        let mut sidecars = self.sidecars.write().await;
        if let Some(handle) = sidecars.get_mut(conversation_id) {
            handle.touch();
        }
    }

    /// Set active request for a sidecar (test helper)
    #[cfg(test)]
    pub async fn set_active_request(&self, conversation_id: &str, request_id: Option<String>) {
        let mut sidecars = self.sidecars.write().await;
        if let Some(handle) = sidecars.get_mut(conversation_id) {
            handle.set_active_request(request_id);
        }
    }

    #[cfg(test)]
    pub async fn query_lease_snapshot(&self, conversation_id: &str) -> Option<QueryLease> {
        self.sidecars
            .read()
            .await
            .get(conversation_id)
            .and_then(|handle| handle.query_lease().cloned())
    }

    /// Delegating method for handle_memory_invoke (preserves SidecarRegistry::handle_memory_invoke call site)
    #[cfg(not(test))]
    pub(crate) fn handle_memory_invoke(
        command: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        memory_invoke::handle_memory_invoke(command, args)
    }

    /// Delegating method for handle_memory_invoke (test stub)
    #[cfg(test)]
    pub(crate) fn handle_memory_invoke(
        command: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        memory_invoke::handle_memory_invoke(command, args)
    }
}

#[cfg(test)]
mod query_lease_tests {
    use super::*;
    use crate::sidecar::host_process::{test_support, HostProcessOwner};
    use std::future::{poll_fn, Future};
    use std::pin::Pin;
    use std::task::Poll;

    async fn poll_once<F: Future>(mut future: Pin<&mut F>) -> Poll<F::Output> {
        poll_fn(|context| Poll::Ready(future.as_mut().poll(context))).await
    }

    async fn insert_host_process_sidecar(
        registry: &SidecarRegistry,
        conversation: &str,
        _process_generation: u64,
        control: crate::sidecar::host_process::HostProcessControl,
    ) {
        let (mut handle, _commands) =
            Handle::new_mock_with_transport(conversation, control.owner().get());
        handle.host_process = Some(control);
        handle.mark_ready();
        registry.insert(handle).await;
    }

    fn pending_sidecar(
        conversation: &str,
        owner: HostProcessOwner,
    ) -> (
        lifecycle::PendingSidecar,
        test_support::ControlledHostProcess,
        oneshot::Receiver<()>,
    ) {
        let (unpublished_host, driver) = test_support::controlled(owner).unwrap();
        assert!(unpublished_host.is_armed_for_test());
        let control = unpublished_host.control();
        let (mut handle, _commands) = Handle::new_mock_with_transport(conversation, owner.get());
        handle.host_process = Some(control);
        handle.mark_ready();
        let (publication_ack, publication_observer) = oneshot::channel();
        (
            lifecycle::PendingSidecar {
                handle,
                publication_ack,
                unpublished_host,
            },
            driver,
            publication_observer,
        )
    }

    #[tokio::test]
    async fn reserved_query_permit_preserves_fifo_before_later_profile_commands() {
        let registry = SidecarRegistry::new(2);
        let mut receiver = registry
            .insert_mock_control_sidecar("conversation-a", 7)
            .await;
        let guard = registry
            .acquire_query_lease("conversation-a", "query-a")
            .await
            .unwrap();
        let permit = registry
            .reserve_query_command("conversation-a", guard.lease())
            .await
            .unwrap();

        assert!(permit
            .send_if_pending("query-before-reconnect".to_string())
            .unwrap());
        registry
            .broadcast_ipc("agents-reload-after-reconnect".to_string())
            .await;

        assert_eq!(
            receiver.recv().await.as_deref(),
            Some("query-before-reconnect")
        );
        assert_eq!(
            receiver.recv().await.as_deref(),
            Some("agents-reload-after-reconnect")
        );
        guard.disarm();
    }

    #[tokio::test]
    async fn reserved_then_cancelled_query_suppresses_query_and_interrupt() {
        let registry = SidecarRegistry::new(2);
        let mut receiver = registry
            .insert_mock_control_sidecar("conversation-cancel-pending", 11)
            .await;
        let guard = registry
            .acquire_query_lease("conversation-cancel-pending", "query-pending")
            .await
            .unwrap();
        let reserved = registry
            .reserve_query_command("conversation-cancel-pending", guard.lease())
            .await
            .unwrap();

        registry.cancel_owned_query("query-pending").await.unwrap();
        assert!(!reserved.send_if_pending("QUERY".to_string()).unwrap());
        assert!(matches!(
            receiver.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));
        assert!(registry
            .query_lease_snapshot("conversation-cancel-pending")
            .await
            .is_none());
    }

    #[tokio::test]
    async fn sent_then_cancelled_query_precedes_exact_interrupt() {
        let registry = SidecarRegistry::new(2);
        let mut receiver = registry
            .insert_mock_control_sidecar("conversation-cancel-sent", 12)
            .await;
        let guard = registry
            .acquire_query_lease("conversation-cancel-sent", "query-sent")
            .await
            .unwrap();
        let reserved = registry
            .reserve_query_command("conversation-cancel-sent", guard.lease())
            .await
            .unwrap();

        assert!(reserved.send_if_pending("QUERY".to_string()).unwrap());
        registry.cancel_owned_query("query-sent").await.unwrap();

        assert_eq!(receiver.recv().await.as_deref(), Some("QUERY"));
        let interrupt = receiver.recv().await.expect("exact interrupt");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&interrupt).unwrap(),
            serde_json::json!({"type": "interrupt", "id": "query-sent"})
        );
        assert_eq!(
            registry
                .query_lease_snapshot("conversation-cancel-sent")
                .await
                .unwrap(),
            *guard.lease()
        );
        let conflict = match registry
            .acquire_query_lease("conversation-cancel-sent", "query-replacement")
            .await
        {
            Ok(_) => panic!("replacement query must stay blocked until terminal"),
            Err(error) => error,
        };
        assert!(conflict.contains("QUERY_LEASE_CONFLICT"));
        registry
            .set_active_request("conversation-cancel-sent", None)
            .await;
        assert!(registry
            .query_lease_snapshot("conversation-cancel-sent")
            .await
            .is_none());
        let replacement = registry
            .acquire_query_lease("conversation-cancel-sent", "query-replacement")
            .await
            .unwrap();
        replacement.disarm();
    }

    #[tokio::test]
    async fn cancel_while_reserve_waits_on_full_channel_suppresses_old_aba_reservation() {
        let registry = SidecarRegistry::new(2);
        let mut receiver = registry
            .insert_mock_control_sidecar("conversation-cancel-blocked", 13)
            .await;
        let sender = {
            let sidecars = registry.sidecars.read().await;
            sidecars["conversation-cancel-blocked"]
                .command_tx()
                .cloned()
                .unwrap()
        };
        for index in 0..8 {
            sender.try_send(format!("filler-{index}")).unwrap();
        }
        let old_guard = registry
            .acquire_query_lease("conversation-cancel-blocked", "query-old")
            .await
            .unwrap();
        let old_lease = old_guard.lease().clone();
        let reserve_registry = registry.clone();
        let waiting_reservation = tokio::spawn(async move {
            reserve_registry
                .reserve_query_command("conversation-cancel-blocked", &old_lease)
                .await
        });
        tokio::task::yield_now().await;

        registry.cancel_owned_query("query-old").await.unwrap();
        assert_eq!(receiver.recv().await.as_deref(), Some("filler-0"));
        let old_reserved =
            tokio::time::timeout(std::time::Duration::from_secs(1), waiting_reservation)
                .await
                .expect("reservation unblocked")
                .unwrap()
                .unwrap();
        let new_guard = registry
            .acquire_query_lease("conversation-cancel-blocked", "query-new")
            .await
            .unwrap();

        assert!(!old_reserved
            .send_if_pending("QUERY-OLD".to_string())
            .unwrap());
        while receiver.try_recv().is_ok() {}
        let new_reserved = registry
            .reserve_query_command("conversation-cancel-blocked", new_guard.lease())
            .await
            .unwrap();
        assert!(new_reserved
            .send_if_pending("QUERY-NEW".to_string())
            .unwrap());
        assert_eq!(receiver.recv().await.as_deref(), Some("QUERY-NEW"));
        assert!(matches!(
            receiver.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));
        old_guard.disarm();
        new_guard.disarm();
    }

    #[tokio::test]
    async fn aborted_cancel_while_interrupt_reserve_waits_leaves_query_retry_cancellable() {
        let registry = SidecarRegistry::new(2);
        let mut receiver = registry
            .insert_mock_control_sidecar("conversation-cancel-retry", 14)
            .await;
        let sender = {
            let sidecars = registry.sidecars.read().await;
            sidecars["conversation-cancel-retry"]
                .command_tx()
                .cloned()
                .unwrap()
        };
        let guard = registry
            .acquire_query_lease("conversation-cancel-retry", "query-retry")
            .await
            .unwrap();
        let reserved = registry
            .reserve_query_command("conversation-cancel-retry", guard.lease())
            .await
            .unwrap();
        assert!(reserved.send_if_pending("QUERY".to_string()).unwrap());
        assert_eq!(receiver.recv().await.as_deref(), Some("QUERY"));

        for index in 0..8 {
            sender.try_send(format!("filler-{index}")).unwrap();
        }

        let cancel_registry = registry.clone();
        let lease = guard.lease().clone();
        let cancel = tokio::spawn(async move {
            cancel_registry
                .cancel_query(
                    "conversation-cancel-retry",
                    &lease.query_id,
                    &lease.lease_id,
                    lease.process_generation,
                )
                .await
        });
        tokio::task::yield_now().await;
        cancel.abort();
        let cancel_error = cancel.await.unwrap_err();
        assert!(cancel_error.is_cancelled());
        assert_eq!(
            registry
                .query_lease_snapshot("conversation-cancel-retry")
                .await
                .unwrap(),
            *guard.lease()
        );
        let first_after_abort = receiver
            .recv()
            .await
            .expect("filler backlog remains after abort");
        assert_ne!(
            serde_json::from_str::<serde_json::Value>(&first_after_abort).ok(),
            Some(serde_json::json!({"type": "interrupt", "id": "query-retry"})),
            "aborted cancellation must not send an interrupt"
        );

        registry.cancel_owned_query("query-retry").await.unwrap();
        let mut interrupts = 0;
        while let Ok(message) = receiver.try_recv() {
            if serde_json::from_str::<serde_json::Value>(&message).ok()
                == Some(serde_json::json!({"type": "interrupt", "id": "query-retry"}))
            {
                interrupts += 1;
            }
        }
        if interrupts == 0 {
            let interrupt = receiver.recv().await.expect("exact interrupt after retry");
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&interrupt).unwrap(),
                serde_json::json!({"type": "interrupt", "id": "query-retry"})
            );
            interrupts = 1;
        }
        assert_eq!(
            interrupts, 1,
            "retry cancellation must emit exactly one interrupt"
        );
        assert!(matches!(
            receiver.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));
        guard.disarm();
    }

    #[tokio::test]
    async fn stale_terminating_token_does_not_remove_newer_gate() {
        let registry = SidecarRegistry::new(2);
        let owner = HostProcessOwner::new(8_462).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-stale", 1, control).await;

        let mut retirement = registry
            .begin_retirement(
                "conversation-stale",
                RetirementCondition::AnyPresent,
                true,
                true,
            )
            .await
            .unwrap();
        let current_entry = Arc::clone(&retirement.entry);

        {
            let mut gates = registry.lifecycle_gates.lock().await;
            let mut retirements = registry.retirements.lock().await;
            let replacement_handle = Handle::new_mock("conversation-stale".to_string());
            let replacement = registry
                .install_retirement_entry_locked(
                    &mut retirements,
                    &mut gates,
                    "conversation-stale",
                    replacement_handle,
                )
                .unwrap();
            assert!(!Arc::ptr_eq(&replacement, &current_entry));
        }

        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        registry
            .wait_for_retirement_attempt(&mut retirement)
            .await
            .unwrap();
        assert!(matches!(
            registry
                .lifecycle_gates
                .lock()
                .await
                .get("conversation-stale"),
            Some(LifecycleGate::Terminating { entry, .. }) if !Arc::ptr_eq(entry, &current_entry)
        ));
    }

    #[tokio::test]
    async fn cancelled_pending_spawn_stays_fenced_through_unconfirmed_until_exact_terminal() {
        let registry = SidecarRegistry::new(2);
        let conversation = "cancelled-pending";
        let spawn_guard = registry.install_spawn_gate_for_test(conversation).await;
        let exact_epoch = spawn_guard.lifecycle_epoch();
        let exact_token = spawn_guard.token.clone();
        let owner = HostProcessOwner::new(8_450).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        let pending_owner = registry.bind_pending_spawn(spawn_guard, pending);
        let waiter_registry = registry.clone();
        let waiter = tokio::spawn(async move { waiter_registry.get_or_spawn(conversation).await });

        drop(pending_owner);
        driver
            .answer_unconfirmed("cancelled pending cleanup unconfirmed")
            .await;
        assert!(publication_observer.await.is_err());
        let waiter_error = tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .expect("cancelled pending waiter should be released with a failed completion")
            .unwrap()
            .unwrap_err();
        assert!(waiter_error.contains("cancelled before publication"));
        assert_eq!(
            registry.lifecycle_epoch.load(Ordering::Acquire),
            exact_epoch
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if matches!(
                    registry
                        .lifecycle_gates
                        .lock()
                        .await
                        .get(conversation),
                    Some(LifecycleGate::Terminating { token, entry })
                        if token == &exact_token
                            && matches!(
                                entry.snapshot_status(),
                                RetirementStatus::Unconfirmed { ref error, .. }
                                    if error.contains("cancelled pending cleanup unconfirmed")
                            )
                ) {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("cancelled pending cleanup should retain a retryable unconfirmed retirement");
        assert!(!registry.get(conversation).await);
        assert_eq!(driver.termination_requests_observed(), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        assert_eq!(driver.termination_requests_observed(), 1);

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });
        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        shutdown
            .await
            .expect("cancelled pending shutdown retry task should not panic")
            .expect("cancelled pending shutdown should clear the retained unconfirmed retirement");
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
        assert_eq!(driver.termination_requests_observed(), 2);
    }

    #[tokio::test]
    async fn cancelled_publication_after_ready_lock_wait_keeps_spawn_gate_until_terminal() {
        let registry = SidecarRegistry::new(2);
        let conversation = "cancelled-ready-lock-wait";
        let spawn_guard = registry.install_spawn_gate_for_test(conversation).await;
        let exact_token = spawn_guard.token.clone();
        let owner = HostProcessOwner::new(8_465).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        let pending_owner = registry.bind_pending_spawn(spawn_guard, pending);

        let sidecars_lock = registry.sidecars.write().await;
        let publish_registry = registry.clone();
        let mut publish = Box::pin(tokio::spawn(async move {
            publish_registry.publish_pending_spawn(pending_owner).await
        }));
        assert!(matches!(poll_once(publish.as_mut()).await, Poll::Pending));
        publish.abort();
        let publish_error = publish.await.unwrap_err();
        assert!(publish_error.is_cancelled());
        drop(sidecars_lock);

        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            driver.answer_unconfirmed("cancelled ready publication cleanup unconfirmed"),
        )
        .await
        .expect("cancellation after Ready must detach exact cleanup");
        assert!(publication_observer.await.is_err());
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if matches!(
                    registry
                        .lifecycle_gates
                        .lock()
                        .await
                        .get(conversation),
                    Some(LifecycleGate::Terminating { token, entry })
                        if token == &exact_token
                            && matches!(
                                entry.snapshot_status(),
                                RetirementStatus::Unconfirmed { ref error, .. }
                                    if error.contains("cancelled ready publication cleanup unconfirmed")
                            )
                )
                {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("cancelled Ready publication cleanup should retain a retryable unconfirmed retirement");
        assert!(!registry.get(conversation).await);
        assert_eq!(driver.termination_requests_observed(), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        assert_eq!(driver.termination_requests_observed(), 1);

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });
        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        shutdown
            .await
            .expect("cancelled Ready shutdown retry task should not panic")
            .expect("cancelled Ready shutdown should clear the retained unconfirmed retirement");
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
        assert_eq!(driver.termination_requests_observed(), 2);
    }

    #[tokio::test]
    async fn publication_ack_failure_rolls_back_and_confirms_cleanup_before_gate_release() {
        let registry = SidecarRegistry::new(2);
        let conversation = "publication-ack-failure";
        let spawn_guard = registry.install_spawn_gate_for_test(conversation).await;
        let owner = HostProcessOwner::new(8_452).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        drop(publication_observer);
        let pending_owner = registry.bind_pending_spawn(spawn_guard, pending);

        let (publication, receipt) = tokio::join!(
            registry.publish_pending_spawn(pending_owner),
            driver.answer_terminal()
        );
        assert!(publication
            .unwrap_err()
            .contains("publication acknowledgement"));
        assert_eq!(receipt.owner(), owner);
        assert!(!registry.get(conversation).await);
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
    }

    #[tokio::test]
    async fn cancelled_rejected_publication_cleanup_keeps_spawn_gate_until_terminal() {
        let registry = SidecarRegistry::new(2);
        let conversation = "cancelled-rejected-publication";
        let spawn_guard = registry.install_spawn_gate_for_test(conversation).await;
        let exact_token = spawn_guard.token.clone();
        let owner = HostProcessOwner::new(8_466).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        drop(publication_observer);
        let pending_owner = registry.bind_pending_spawn(spawn_guard, pending);

        let publish_registry = registry.clone();
        let mut publish = Box::pin(tokio::spawn(async move {
            publish_registry.publish_pending_spawn(pending_owner).await
        }));
        assert!(matches!(poll_once(publish.as_mut()).await, Poll::Pending));
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            driver.answer_unconfirmed("cancelled rejected publication cleanup unconfirmed"),
        )
        .await
        .expect("rejected publication cleanup should reach first unconfirmed");
        publish.abort();
        let publish_error = publish.await.unwrap_err();
        assert!(publish_error.is_cancelled());
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if matches!(
                    registry
                        .lifecycle_gates
                        .lock()
                        .await
                        .get(conversation),
                    Some(LifecycleGate::Terminating { token, entry })
                        if token == &exact_token
                            && matches!(
                                entry.snapshot_status(),
                                RetirementStatus::Unconfirmed { ref error, .. }
                                    if error.contains("cancelled rejected publication cleanup unconfirmed")
                            )
                )
                {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("cancelled rejected publication cleanup should retain a retryable unconfirmed retirement");
        assert!(!registry.get(conversation).await);
        assert_eq!(driver.termination_requests_observed(), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        assert_eq!(driver.termination_requests_observed(), 1);

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });
        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        shutdown
            .await
            .expect("cancelled rejected shutdown retry task should not panic")
            .expect("cancelled rejected shutdown should clear the retained unconfirmed retirement");
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
        assert_eq!(driver.termination_requests_observed(), 2);
    }

    #[tokio::test]
    async fn successful_publication_acknowledges_before_receipt_and_disarms_lease() {
        let registry = SidecarRegistry::new(2);
        let conversation = "publication-success";
        let spawn_guard = registry.install_spawn_gate_for_test(conversation).await;
        let exact_epoch = spawn_guard.lifecycle_epoch();
        let exact_token = spawn_guard.token.clone();
        let owner = HostProcessOwner::new(8_453).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        let pending_owner = registry.bind_pending_spawn(spawn_guard, pending);

        let (receipt, acknowledgement) = tokio::join!(
            registry.publish_pending_spawn(pending_owner),
            publication_observer
        );
        acknowledgement.expect("reader accepted positive publication handoff");
        let receipt = receipt.unwrap();
        assert_eq!(receipt.owner(), owner);
        assert_eq!(receipt.lifecycle_epoch(), exact_epoch);
        assert_eq!(receipt.spawn_token(), exact_token);
        assert!(receipt.acknowledged());
        assert!(registry.get(conversation).await);
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
        driver.assert_no_termination_request();
    }

    #[tokio::test]
    async fn sidecar_registry_guard_releases_early_failure_exactly_once() {
        let registry = SidecarRegistry::new(2);
        registry.get_or_spawn("conversation-a").await.unwrap();
        let mut guard = registry
            .acquire_query_lease("conversation-a", "query-a")
            .await
            .unwrap();
        let lease = guard.lease().clone();
        assert!(guard.newly_acquired());
        assert!(guard.release().await);
        assert!(!guard.release().await);
        assert!(registry
            .query_lease_snapshot("conversation-a")
            .await
            .is_none());
        assert!(
            !registry
                .release_query_lease(
                    "conversation-a",
                    &lease.query_id,
                    &lease.lease_id,
                    lease.process_generation,
                )
                .await
        );
    }

    #[tokio::test]
    async fn sidecar_registry_idempotent_guard_cannot_release_original_owner() {
        let registry = SidecarRegistry::new(2);
        registry.get_or_spawn("conversation-a").await.unwrap();
        let original = registry
            .acquire_query_lease("conversation-a", "query-a")
            .await
            .unwrap();
        let duplicate = registry
            .acquire_query_lease("conversation-a", "query-a")
            .await
            .unwrap();
        assert!(!duplicate.newly_acquired());
        drop(duplicate);
        assert_eq!(
            registry
                .query_lease_snapshot("conversation-a")
                .await
                .unwrap(),
            *original.lease()
        );
        original.disarm();
    }

    #[tokio::test]
    async fn sidecar_registry_live_query_is_not_lru_idle() {
        let registry = SidecarRegistry::new(1);
        registry.get_or_spawn("conversation-a").await.unwrap();
        let guard = registry
            .acquire_query_lease("conversation-a", "query-a")
            .await
            .unwrap();
        let error = registry.get_or_spawn("conversation-b").await.unwrap_err();
        assert!(error.contains("Maximum concurrent sessions"));
        guard.disarm();
    }

    #[tokio::test]
    async fn sidecar_registry_pending_cancel_needs_no_transport_and_releases_exact_lease() {
        let registry = SidecarRegistry::new(1);
        registry.get_or_spawn("conversation-a").await.unwrap();
        let guard = registry
            .acquire_query_lease("conversation-a", "query-a")
            .await
            .unwrap();
        let lease = guard.disarm();

        registry.cancel_owned_query("query-a").await.unwrap();
        assert!(registry
            .query_lease_snapshot("conversation-a")
            .await
            .is_none());
        assert!(registry
            .cancel_owned_query("query-a")
            .await
            .unwrap_err()
            .contains("QUERY_LEASE_STALE"));
        assert!(
            !registry
                .release_query_lease(
                    "conversation-a",
                    &lease.query_id,
                    &lease.lease_id,
                    lease.process_generation,
                )
                .await
        );
    }

    #[tokio::test]
    async fn sidecar_registry_lineage_reservation_blocks_spawn_until_explicit_release() {
        let registry = SidecarRegistry::new(2);
        let reservation = registry
            .reserve_lineage_target("conversation-target")
            .await
            .unwrap();

        let error = registry
            .get_or_spawn("conversation-target")
            .await
            .unwrap_err();
        assert!(error.starts_with("LINEAGE_PREPARATION_BUSY:"));
        assert_eq!(registry.count().await, 0);

        reservation.release().await;
        registry.get_or_spawn("conversation-target").await.unwrap();
        assert!(registry.get("conversation-target").await);
    }

    #[tokio::test]
    async fn sidecar_registry_lineage_reservation_drop_is_raii_safe() {
        let registry = SidecarRegistry::new(2);
        {
            let _reservation = registry
                .reserve_lineage_target("conversation-target")
                .await
                .unwrap();
            assert!(registry
                .get_or_spawn("conversation-target")
                .await
                .unwrap_err()
                .starts_with("LINEAGE_PREPARATION_BUSY:"));
        }

        tokio::task::yield_now().await;
        registry.get_or_spawn("conversation-target").await.unwrap();
    }

    #[tokio::test]
    async fn cancelled_lineage_quarantine_never_releases_the_exact_reservation() {
        let registry = SidecarRegistry::new(2);
        let conversation = "conversation-quarantine-cancelled";
        let reservation = registry.reserve_lineage_target(conversation).await.unwrap();
        let exact_token = reservation.token.clone();

        let gates = registry.lifecycle_gates.lock().await;
        let mut quarantine = Box::pin(reservation.quarantine("lineage quarantine cancellation"));
        assert!(matches!(
            poll_once(quarantine.as_mut()).await,
            Poll::Pending
        ));
        assert!(matches!(
            gates.get(conversation),
            Some(LifecycleGate::LineageReserved { token }) if token == &exact_token
        ));

        drop(quarantine);
        assert!(matches!(
            gates.get(conversation),
            Some(LifecycleGate::LineageReserved { token }) if token == &exact_token
        ));
        drop(gates);

        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if matches!(
                    registry.lifecycle_gates.lock().await.get(conversation),
                    Some(LifecycleGate::LineageQuarantined { token, reason })
                        if token == &exact_token
                            && reason.contains("lineage quarantine cancellation")
                ) || matches!(
                    registry.lifecycle_gates.lock().await.get(conversation),
                    Some(LifecycleGate::LineageReserved { token }) if token == &exact_token
                ) {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("cancelled quarantine should fail closed instead of releasing the reservation");
    }

    #[tokio::test]
    async fn stale_cancelled_lineage_quarantine_cannot_clobber_a_newer_exact_token() {
        let registry = SidecarRegistry::new(2);
        let conversation = "conversation-quarantine-aba";
        let stale = registry.reserve_lineage_target(conversation).await.unwrap();
        let stale_token = stale.token.clone();

        let mut gates = registry.lifecycle_gates.lock().await;
        let mut quarantine = Box::pin(tokio::spawn(async move {
            stale.quarantine("stale quarantine").await;
        }));
        assert!(matches!(
            poll_once(quarantine.as_mut()).await,
            Poll::Pending
        ));
        quarantine.abort();
        let quarantine_error = quarantine.await.unwrap_err();
        assert!(quarantine_error.is_cancelled());

        let current_token = uuid::Uuid::new_v4().to_string();
        gates.insert(
            conversation.to_string(),
            LifecycleGate::LineageReserved {
                token: current_token.clone(),
            },
        );
        drop(gates);
        tokio::task::yield_now().await;

        assert!(matches!(
            registry.lifecycle_gates.lock().await.get(conversation),
            Some(LifecycleGate::LineageReserved { token }) if token == &current_token
        ));
        assert_ne!(stale_token, current_token);
        remove_lineage_gate(&registry.lifecycle_gates, conversation, &current_token).await;
    }

    #[tokio::test]
    async fn sidecar_registry_reservation_rejects_live_and_spawning_targets() {
        let live_registry = SidecarRegistry::new(2);
        live_registry
            .get_or_spawn("conversation-live")
            .await
            .unwrap();
        let live_error = live_registry
            .reserve_lineage_target("conversation-live")
            .await
            .unwrap_err();
        assert!(live_error.starts_with("LINEAGE_TARGET_LIVE:"));

        let spawning_registry = SidecarRegistry::new(2);
        let _spawn_guard = spawning_registry
            .install_spawn_gate_for_test("conversation-spawning")
            .await;
        let spawning_error = spawning_registry
            .reserve_lineage_target("conversation-spawning")
            .await
            .unwrap_err();
        assert!(spawning_error.starts_with("LINEAGE_PREPARATION_BUSY:"));
    }

    #[tokio::test]
    async fn sidecar_registry_spawn_gate_completion_wakes_waiter_without_lost_signal() {
        let registry = SidecarRegistry::new(2);
        let spawn_guard = registry
            .install_spawn_gate_for_test("conversation-spawning")
            .await;
        let waiter = registry.get_or_spawn("conversation-spawning");
        tokio::pin!(waiter);
        tokio::select! {
            result = &mut waiter => panic!("waiter escaped active spawn gate: {result:?}"),
            _ = tokio::time::sleep(std::time::Duration::from_millis(1)) => {}
        }

        spawn_guard.release().await;
        waiter.await.unwrap();
        assert!(registry.get("conversation-spawning").await);
    }

    #[tokio::test]
    async fn shutdown_waits_for_inflight_spawn_and_prevents_post_shutdown_insertion() {
        let registry = SidecarRegistry::new(2);
        let spawn_guard = registry
            .install_spawn_gate_for_test("conversation-shutdown-race")
            .await;
        let spawn_epoch = spawn_guard.lifecycle_epoch();

        let mut waiter = Box::pin(registry.get_or_spawn("conversation-shutdown-race"));
        assert!(matches!(poll_once(waiter.as_mut()).await, Poll::Pending));
        assert_eq!(
            spawn_guard.completed.receiver_count(),
            1,
            "the blocked get_or_spawn waiter must be subscribed to the live gate"
        );

        let mut shutdown = Box::pin(registry.shutdown());
        assert!(
            matches!(poll_once(shutdown.as_mut()).await, Poll::Pending),
            "shutdown returned while a positively observed spawn gate was still in flight"
        );
        assert_eq!(
            spawn_guard.completed.receiver_count(),
            2,
            "shutdown must positively subscribe to the same live owner gate"
        );
        tokio::task::yield_now().await;
        assert!(
            matches!(poll_once(shutdown.as_mut()).await, Poll::Pending),
            "shutdown must stay pending while the owner has not completed"
        );

        let (owner_handle, _owner_commands) =
            Handle::new_mock_with_transport("conversation-shutdown-race", 91);
        owner_handle.mark_ready();
        let (publication_ack_tx, publication_ack_rx) = tokio::sync::oneshot::channel::<()>();
        let publication: Result<(), (String, Handle)> = registry
            .publish_spawned_handle(&spawn_guard, spawn_epoch, owner_handle, publication_ack_tx)
            .await;
        let rejected_handle = match publication {
            Ok(()) => panic!("owner resurrected a ready handle after shutdown began"),
            Err((error, handle)) => {
                assert!(error.contains("lifecycle epoch changed"));
                handle
            }
        };
        assert!(
            publication_ack_rx.await.is_err(),
            "rejected publication must close the reader handoff"
        );
        assert!(rejected_handle.is_killed());
        assert!(rejected_handle.termination_confirmed_for_test());
        assert!(
            matches!(poll_once(shutdown.as_mut()).await, Poll::Pending),
            "shutdown must not finish until the rejected owner releases its gate"
        );

        spawn_guard.release().await;
        tokio::time::timeout(std::time::Duration::from_secs(1), shutdown)
            .await
            .expect("shutdown completion deadlock guard")
            .expect("shutdown should succeed once the last live spawn gate releases");
        let spawn_result = tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .expect("spawn waiter completion deadlock guard");

        assert!(spawn_result.is_err());
        assert_eq!(registry.count().await, 0);
    }

    #[tokio::test]
    async fn restart_drain_waits_for_inflight_spawn_and_rejects_old_epoch_publication() {
        let registry = SidecarRegistry::new(2);
        let spawn_guard = registry
            .install_spawn_gate_for_test("conversation-restart-race")
            .await;
        let spawn_epoch = spawn_guard.lifecycle_epoch();

        let mut waiter = Box::pin(registry.get_or_spawn("conversation-restart-race"));
        assert!(matches!(poll_once(waiter.as_mut()).await, Poll::Pending));
        let mut drain = Box::pin(registry.drain_for_restart());
        assert!(matches!(poll_once(drain.as_mut()).await, Poll::Pending));

        let (owner_handle, _owner_commands) =
            Handle::new_mock_with_transport("conversation-restart-race", 92);
        owner_handle.mark_ready();
        let (publication_ack_tx, publication_ack_rx) = tokio::sync::oneshot::channel::<()>();
        let publication: Result<(), (String, Handle)> = registry
            .publish_spawned_handle(&spawn_guard, spawn_epoch, owner_handle, publication_ack_tx)
            .await;
        let rejected_handle = match publication {
            Ok(()) => panic!("old-epoch owner published while restart-fenced"),
            Err((error, handle)) => {
                assert!(error.contains("lifecycle epoch changed"));
                handle
            }
        };
        assert!(publication_ack_rx.await.is_err());
        assert!(rejected_handle.is_killed());
        assert!(rejected_handle.termination_confirmed_for_test());

        spawn_guard.release().await;
        let permit = tokio::time::timeout(std::time::Duration::from_secs(1), drain)
            .await
            .expect("restart drain completion deadlock guard")
            .expect("released old-epoch spawn must allow permit minting");
        let spawn_result = tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .expect("spawn waiter completion deadlock guard");
        assert!(spawn_result.is_err());
        assert!(registry
            .get_or_spawn("birth-before-race-reopen")
            .await
            .is_err());

        permit.reopen().await.unwrap();
        registry
            .get_or_spawn("birth-after-race-reopen")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn reserve_lineage_target_rejects_a_closed_registry() {
        let registry = SidecarRegistry::new(2);
        let _ = registry.shutdown().await;

        let error = registry
            .reserve_lineage_target("conversation-after-close")
            .await
            .expect_err("closed registry must reject lineage reservation");
        assert!(error.starts_with("REGISTRY_SHUTTING_DOWN:"));
    }

    #[tokio::test]
    async fn reserve_lineage_target_rechecks_closed_state_under_publication_locks() {
        let registry = SidecarRegistry::new(2);
        let gates = registry.lifecycle_gates.lock().await;
        let reserve_registry = registry.clone();
        let reservation = tokio::spawn(async move {
            reserve_registry
                .reserve_lineage_target("conversation-race")
                .await
        });
        tokio::task::yield_now().await;
        registry
            .lifecycle_state
            .store(REGISTRY_LIFECYCLE_TERMINAL, Ordering::Release);
        drop(gates);

        let error = reservation.await.unwrap().unwrap_err();
        assert!(error.contains("REGISTRY_SHUTTING_DOWN"));
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-race")
            .is_none());
    }

    #[tokio::test]
    async fn sidecar_registry_cancelled_spawn_gate_drop_cleans_up_and_notifies() {
        let registry = SidecarRegistry::new(2);
        let spawn_guard = registry
            .install_spawn_gate_for_test("conversation-cancelled")
            .await;
        drop(spawn_guard);
        tokio::task::yield_now().await;

        registry
            .get_or_spawn("conversation-cancelled")
            .await
            .unwrap();
        assert!(registry.get("conversation-cancelled").await);
    }

    #[tokio::test]
    async fn stale_spawn_guard_cannot_remove_a_newer_gate_for_the_same_target() {
        let registry = SidecarRegistry::new(2);
        let stale = registry
            .install_spawn_gate_for_test("conversation-token")
            .await;
        let current = registry
            .install_spawn_gate_for_test("conversation-token")
            .await;
        drop(stale);
        assert!(registry
            .reserve_lineage_target("conversation-token")
            .await
            .unwrap_err()
            .starts_with("LINEAGE_PREPARATION_BUSY:"));

        current.release().await;
        let reservation = registry
            .reserve_lineage_target("conversation-token")
            .await
            .unwrap();
        reservation.release().await;
    }

    #[tokio::test]
    async fn exact_generation_fence_never_terminates_a_newer_replacement() {
        let registry = SidecarRegistry::new(2);
        let mut replacement_commands = registry
            .insert_mock_control_sidecar("conversation-source", 22)
            .await;

        let error = registry
            .fence_sidecar_generation("conversation-source", 21)
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            FenceSidecarGenerationError::NotClaimed(message)
                if message.contains("generation 21 was replaced by generation 22")
        ));
        assert!(registry.get("conversation-source").await);

        let control_registry = registry.clone();
        let waiter = tokio::spawn(async move {
            control_registry
                .send_control_and_wait(
                    "conversation-source",
                    SidecarCommand::Ping,
                    "replacement-still-live",
                    std::time::Duration::from_secs(1),
                )
                .await
        });
        replacement_commands
            .recv()
            .await
            .expect("newer replacement remains routable");
        assert!(
            registry
                .route_control_response_for_test(
                    "conversation-source",
                    "replacement-still-live",
                    serde_json::json!({"ok": true}),
                )
                .await
        );
        assert_eq!(
            waiter.await.unwrap().unwrap(),
            serde_json::json!({"ok": true})
        );
    }

    #[tokio::test]
    async fn exact_idle_retirement_retries_busy_candidate_without_removing_it() {
        let registry = SidecarRegistry::new(2);
        registry
            .insert_mock_control_sidecar("conversation-busy", 31)
            .await;
        let guard = registry
            .acquire_query_lease("conversation-busy", "query-busy")
            .await
            .unwrap();
        let last_activity = {
            let sidecars = registry.sidecars.read().await;
            sidecars["conversation-busy"].last_activity
        };

        let error = match registry
            .begin_retirement(
                "conversation-busy",
                RetirementCondition::ExactIdle {
                    process_generation: 31,
                    last_activity,
                },
                false,
                false,
            )
            .await
        {
            Ok(_) => panic!("busy LRU candidate should not begin retirement"),
            Err(error) => error,
        };
        assert!(matches!(error, BeginRetirementError::Retry(_)));
        assert!(registry.get("conversation-busy").await);
        guard.disarm();
    }

    #[tokio::test]
    async fn exact_idle_retirement_retries_if_last_activity_changed_after_selection() {
        let registry = SidecarRegistry::new(2);
        registry
            .insert_mock_control_sidecar("conversation-stale-lru", 32)
            .await;
        let captured_last_activity = {
            let sidecars = registry.sidecars.read().await;
            sidecars["conversation-stale-lru"].last_activity
        };
        registry.touch("conversation-stale-lru").await;

        let error = match registry
            .begin_retirement(
                "conversation-stale-lru",
                RetirementCondition::ExactIdle {
                    process_generation: 32,
                    last_activity: captured_last_activity,
                },
                false,
                false,
            )
            .await
        {
            Ok(_) => panic!("stale LRU snapshot should not begin retirement"),
            Err(error) => error,
        };
        assert!(matches!(error, BeginRetirementError::Retry(_)));
        assert!(registry.get("conversation-stale-lru").await);
    }

    #[tokio::test]
    async fn capacity_union_counts_spawning_gate_before_new_spawn() {
        let registry = SidecarRegistry::new(2);
        registry
            .insert(Handle::new_mock("conversation-live".to_string()))
            .await;
        let live_guard = registry
            .acquire_query_lease("conversation-live", "query-live")
            .await
            .unwrap();
        let spawn_guard = registry
            .install_spawn_gate_for_test("conversation-spawning")
            .await;

        let error = registry
            .get_or_spawn("conversation-third")
            .await
            .unwrap_err();
        assert!(error.contains("Maximum concurrent sessions"));

        spawn_guard.release().await;
        live_guard.disarm();
    }

    #[tokio::test]
    async fn capacity_union_counts_terminating_gate_before_new_spawn() {
        let registry = SidecarRegistry::new(2);
        registry
            .insert(Handle::new_mock("conversation-live".to_string()))
            .await;
        let live_guard = registry
            .acquire_query_lease("conversation-live", "query-live")
            .await
            .unwrap();

        let owner = HostProcessOwner::new(8_470).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-terminating", 41, control).await;
        let mut retirement = registry
            .begin_retirement(
                "conversation-terminating",
                RetirementCondition::AnyPresent,
                false,
                false,
            )
            .await
            .unwrap();

        let error = registry
            .get_or_spawn("conversation-third")
            .await
            .unwrap_err();
        assert!(error.contains("Maximum concurrent sessions"));

        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        registry
            .wait_for_retirement_attempt(&mut retirement)
            .await
            .unwrap();
        live_guard.disarm();
    }

    #[tokio::test]
    async fn capacity_union_counts_quarantined_gate_before_new_spawn() {
        let registry = SidecarRegistry::new(2);
        registry
            .insert(Handle::new_mock("conversation-live".to_string()))
            .await;
        let live_guard = registry
            .acquire_query_lease("conversation-live", "query-live")
            .await
            .unwrap();
        registry.lifecycle_gates.lock().await.insert(
            "conversation-quarantined".to_string(),
            LifecycleGate::LineageQuarantined {
                token: uuid::Uuid::new_v4().to_string(),
                reason: "quarantined target remains fenced".to_string(),
            },
        );

        let error = registry
            .get_or_spawn("conversation-third")
            .await
            .unwrap_err();
        assert!(error.contains("Maximum concurrent sessions"));

        live_guard.disarm();
    }

    #[tokio::test]
    async fn retirement_caller_cancellation_keeps_gate_until_retry_reaches_terminal() {
        let registry = SidecarRegistry::new(2);
        let owner = HostProcessOwner::new(8_471).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-detached", 1, control).await;

        let mut caller_ticket = registry
            .begin_retirement(
                "conversation-detached",
                RetirementCondition::AnyPresent,
                false,
                false,
            )
            .await
            .unwrap();
        let initial_attempt = caller_ticket.attempt;
        let retained_entry = Arc::clone(&caller_ticket.entry);
        let waiter_registry = registry.clone();
        let waiter = tokio::spawn(async move {
            waiter_registry
                .wait_for_retirement_attempt(&mut caller_ticket)
                .await
        });

        tokio::task::yield_now().await;
        waiter.abort();
        let waiter_error = waiter.await.unwrap_err();
        assert!(waiter_error.is_cancelled());

        driver
            .answer_unconfirmed("detached caller unconfirmed")
            .await;
        let gate_entry = {
            let gates = registry.lifecycle_gates.lock().await;
            match gates.get("conversation-detached") {
                Some(LifecycleGate::Terminating { entry, .. }) => Arc::clone(entry),
                _ => panic!("expected terminating gate for conversation-detached"),
            }
        };
        assert!(Arc::ptr_eq(&gate_entry, &retained_entry));
        let mut status_rx = retained_entry.receiver();
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            status_rx.wait_for(|status| match status {
                RetirementStatus::Unconfirmed { attempt, error } => {
                    *attempt == initial_attempt && error.contains("detached caller unconfirmed")
                }
                _ => false,
            }),
        )
        .await
        .expect("detached retirement should reach unconfirmed")
        .expect("detached retirement watcher should stay open");

        let mut retry = registry
            .begin_retirement(
                "conversation-detached",
                RetirementCondition::AnyPresent,
                true,
                true,
            )
            .await
            .unwrap();
        assert!(Arc::ptr_eq(&retry.entry, &retained_entry));
        assert_eq!(retry.attempt, initial_attempt + 1);

        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        registry
            .wait_for_retirement_attempt(&mut retry)
            .await
            .unwrap();
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-detached")
            .is_none());
    }

    #[tokio::test]
    async fn eof_fenced_real_handle_is_retired_before_reuse() {
        let registry = SidecarRegistry::new(1);
        let owner = HostProcessOwner::new(8_472).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-eof", 1, control).await;

        {
            let mut sidecars = registry.sidecars.write().await;
            let handle = sidecars
                .get_mut("conversation-eof")
                .expect("real handle must be present before EOF");
            handle.mark_process_exited();
        }

        let mut waiter = Box::pin(registry.get_or_spawn("conversation-eof"));
        assert!(
            matches!(poll_once(waiter.as_mut()).await, Poll::Pending),
            "get_or_spawn must fence EOF-poisoned real handles instead of reusing them"
        );
        assert!(!registry.has_live_sidecar("conversation-eof").await);
        assert!(
            !registry
                .await_ready("conversation-eof", std::time::Duration::from_millis(1))
                .await
        );
        assert!(matches!(
            registry
                .lifecycle_gates
                .lock()
                .await
                .get("conversation-eof"),
            Some(LifecycleGate::Terminating { .. })
        ));

        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        waiter.await.unwrap();
        assert!(registry.get("conversation-eof").await);
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-eof")
            .is_none());
    }

    #[tokio::test]
    async fn shutdown_launches_valid_fresh_retirements_even_with_a_missing_authority_handle() {
        let registry = SidecarRegistry::new(5);

        let owner_before = HostProcessOwner::new(8_480).unwrap();
        let (unpublished_before, mut driver_before) =
            test_support::controlled(owner_before).unwrap();
        let (_stdio_before, control_before) = unpublished_before.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-before", 8_480, control_before).await;

        let invalid_handle =
            Handle::new_mock_missing_retirement_authority("conversation-missing-authority");
        registry.insert(invalid_handle).await;

        let owner_after = HostProcessOwner::new(8_481).unwrap();
        let (unpublished_after, mut driver_after) = test_support::controlled(owner_after).unwrap();
        let (_stdio_after, control_after) = unpublished_after.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-after", 8_481, control_after).await;

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });
        let (shutdown, answers) = tokio::join!(
            shutdown,
            tokio::time::timeout(std::time::Duration::from_secs(1), async {
                tokio::join!(
                    driver_before.answer_unconfirmed("before shutdown unconfirmed"),
                    driver_after.answer_unconfirmed("after shutdown unconfirmed")
                );
            })
        );
        answers.expect("shutdown should launch both valid fresh retirement requests");
        shutdown.as_ref().expect("shutdown task should not panic");
        let errors = shutdown
            .unwrap()
            .expect_err("missing-authority shutdown should report the preserved fence");
        assert!(errors
            .iter()
            .any(|error| error.contains("before shutdown unconfirmed")));
        assert!(errors
            .iter()
            .any(|error| error.contains("after shutdown unconfirmed")));
        assert!(errors
            .iter()
            .any(|error| error.contains("retirement owner missing")));
        assert!(registry
            .sidecars
            .read()
            .await
            .contains_key("conversation-missing-authority"));
        assert!(matches!(
            registry
                .lifecycle_gates
                .lock()
                .await
                .get("conversation-missing-authority"),
            Some(LifecycleGate::LineageQuarantined { reason, .. })
                if reason.contains("retirement owner missing")
        ));
    }

    #[tokio::test]
    async fn shutdown_reports_and_retains_entryless_quarantine() {
        let registry = SidecarRegistry::new(2);
        let conversation = "conversation-entryless-quarantine";
        let token = uuid::Uuid::new_v4().to_string();
        registry.lifecycle_gates.lock().await.insert(
            conversation.to_string(),
            LifecycleGate::LineageQuarantined {
                token: token.clone(),
                reason: "entryless quarantine must remain fenced".to_string(),
            },
        );

        let errors = registry
            .shutdown()
            .await
            .expect_err("entryless quarantine should be reported during shutdown");
        assert!(errors
            .iter()
            .any(|error| error.contains("entryless quarantine must remain fenced")));
        assert!(matches!(
            registry.lifecycle_gates.lock().await.get(conversation),
            Some(LifecycleGate::LineageQuarantined {
                token: gate_token,
                reason
            }) if gate_token == &token
                && reason.contains("entryless quarantine must remain fenced")
        ));
    }

    #[tokio::test]
    async fn publication_ack_failure_returns_prompt_unconfirmed_without_auto_retry_and_shutdown_retries_once(
    ) {
        let registry = SidecarRegistry::new(2);
        let conversation = "publication-ack-unconfirmed";
        let spawn_guard = registry.install_spawn_gate_for_test(conversation).await;
        let owner = HostProcessOwner::new(8_482).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        drop(publication_observer);
        let pending_owner = registry.bind_pending_spawn(spawn_guard, pending);
        let waiter_registry = registry.clone();
        let waiter = tokio::spawn(async move { waiter_registry.get_or_spawn(conversation).await });

        let publish_registry = registry.clone();
        let mut publication = Box::pin(tokio::spawn(async move {
            publish_registry.publish_pending_spawn(pending_owner).await
        }));
        assert!(matches!(
            poll_once(publication.as_mut()).await,
            Poll::Pending
        ));
        driver
            .answer_unconfirmed("publication acknowledgement cleanup unconfirmed")
            .await;
        let publication_error =
            tokio::time::timeout(std::time::Duration::from_secs(1), publication)
                .await
                .expect("publication acknowledgement cleanup should return promptly")
                .unwrap()
                .unwrap_err();
        assert!(publication_error.contains("publication acknowledgement"));
        assert!(publication_error.contains("cleanup unconfirmed"));
        let waiter_error = tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .expect("spawn waiter should be released with a failed completion")
            .unwrap()
            .unwrap_err();
        assert!(waiter_error.contains("publication acknowledgement"));
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if matches!(
                    registry
                        .lifecycle_gates
                        .lock()
                        .await
                        .get(conversation),
                    Some(LifecycleGate::Terminating { entry, .. })
                        if matches!(
                            entry.snapshot_status(),
                            RetirementStatus::Unconfirmed { ref error, .. }
                                if error.contains("cleanup unconfirmed")
                        )
                ) {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("ack-failure cleanup should leave a retryable unconfirmed retirement");
        assert!(!registry.get(conversation).await);
        assert_eq!(driver.termination_requests_observed(), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        assert_eq!(driver.termination_requests_observed(), 1);

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });
        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        shutdown
            .await
            .expect("shutdown retry task should not panic")
            .expect("shutdown should clear the retained unconfirmed retirement");
        assert_eq!(driver.termination_requests_observed(), 2);
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
    }

    #[tokio::test]
    async fn stale_spawn_token_returns_prompt_unconfirmed_without_retry_and_shutdown_retries_detached_entry(
    ) {
        let registry = SidecarRegistry::new(2);
        let conversation = "stale-token-publication";
        let stale_guard = registry.install_spawn_gate_for_test(conversation).await;
        let stale_token = stale_guard.token.clone();
        let stale_epoch = stale_guard.lifecycle_epoch();
        let owner = HostProcessOwner::new(8_451).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        let stale_pending = registry.bind_pending_spawn(stale_guard, pending);
        let current_guard = registry.install_spawn_gate_for_test(conversation).await;
        let current_token = current_guard.token.clone();

        let publish_registry = registry.clone();
        let mut publication = Box::pin(tokio::spawn(async move {
            publish_registry.publish_pending_spawn(stale_pending).await
        }));
        assert!(matches!(
            poll_once(publication.as_mut()).await,
            Poll::Pending
        ));
        driver
            .answer_unconfirmed("stale token cleanup unconfirmed")
            .await;
        let error = tokio::time::timeout(std::time::Duration::from_secs(1), publication)
            .await
            .expect("stale-token cleanup should return promptly")
            .unwrap()
            .unwrap_err();
        assert!(error.contains("spawn ownership changed"));
        assert!(error.contains("cleanup unconfirmed"));
        assert!(publication_observer.await.is_err());
        assert_eq!(current_guard.lifecycle_epoch(), stale_epoch);
        assert!(matches!(
            registry.lifecycle_gates.lock().await.get(conversation),
            Some(LifecycleGate::Spawning { token, .. }) if token == &current_token
        ));
        let detached_entry = {
            let retirements = registry.retirements.lock().await;
            Arc::clone(
                retirements
                    .get(&stale_token)
                    .expect("stale token cleanup should retain a detached retirement entry"),
            )
        };
        assert!(matches!(
            detached_entry.snapshot_status(),
            RetirementStatus::Unconfirmed { ref error, .. }
                if error.contains("stale token cleanup unconfirmed")
        ));
        assert_eq!(driver.termination_requests_observed(), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        assert_eq!(driver.termination_requests_observed(), 1);
        current_guard.release().await;

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });
        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        shutdown
            .await
            .expect("shutdown retry task should not panic")
            .expect("shutdown should clear the detached stale-token retirement");
        assert_eq!(driver.termination_requests_observed(), 2);
        assert!(registry
            .retirements
            .lock()
            .await
            .get(&stale_token)
            .is_none());
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
    }

    #[tokio::test]
    async fn production_retirement_owner_matches_process_generation_for_host_process_handles() {
        let owner = HostProcessOwner::new(8_483).unwrap();
        let (unpublished, _driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let (mut handle, _commands) =
            Handle::new_mock_with_transport("conversation-owner-proof", 8_483);
        handle.host_process = Some(control);
        handle.mark_ready();

        let exact_owner = handle_retirement_owner(&handle).unwrap();
        assert_eq!(exact_owner, owner);
        assert_eq!(exact_owner.get(), handle.process_generation());
    }
}

#[cfg(test)]
mod host_process_migration_contract {
    use super::*;
    use crate::sidecar::host_process::{test_support, HostProcessOwner};
    use std::future::{poll_fn, Future};
    use std::pin::Pin;
    use std::task::Poll;

    async fn poll_once<F: Future>(mut future: Pin<&mut F>) -> Poll<F::Output> {
        poll_fn(|context| Poll::Ready(future.as_mut().poll(context))).await
    }

    fn pending_sidecar(
        conversation: &str,
        owner: HostProcessOwner,
    ) -> (
        lifecycle::PendingSidecar,
        test_support::ControlledHostProcess,
        oneshot::Receiver<()>,
    ) {
        let (unpublished_host, driver) = test_support::controlled(owner).unwrap();
        assert!(unpublished_host.is_armed_for_test());
        let control = unpublished_host.control();
        let (mut handle, _commands) = Handle::new_mock_with_transport(conversation, owner.get());
        handle.host_process = Some(control);
        handle.mark_ready();
        let (publication_ack, publication_observer) = oneshot::channel();
        (
            lifecycle::PendingSidecar {
                handle,
                publication_ack,
                unpublished_host,
            },
            driver,
            publication_observer,
        )
    }

    async fn insert_host_process_sidecar(
        registry: &SidecarRegistry,
        conversation: &str,
        _process_generation: u64,
        control: crate::sidecar::host_process::HostProcessControl,
    ) {
        registry
            .insert_host_process_for_contract(conversation, control.owner().get(), control)
            .await;
    }

    async fn terminating_entry(
        registry: &SidecarRegistry,
        conversation: &str,
    ) -> Arc<RetirementEntry> {
        let gates = registry.lifecycle_gates.lock().await;
        match gates.get(conversation) {
            Some(LifecycleGate::Terminating { entry, .. }) => Arc::clone(entry),
            _ => panic!("expected terminating gate for {conversation}"),
        }
    }

    #[tokio::test]
    async fn restart_drain_attempts_every_owner_and_returns_every_unique_failure_without_reopening()
    {
        let registry = SidecarRegistry::new(4);
        let mut drivers = Vec::new();
        for (index, conversation) in ["restart-a", "restart-b"].into_iter().enumerate() {
            let owner = HostProcessOwner::new(8_520 + index as u64).unwrap();
            let (unpublished, driver) = test_support::controlled(owner).unwrap();
            let (_stdio, control) = unpublished.publish().into_parts();
            insert_host_process_sidecar(&registry, conversation, owner.get(), control).await;
            drivers.push(driver);
        }

        let answer_failures = async move {
            let (first, second) = drivers.split_at_mut(1);
            tokio::join!(
                first[0].answer_unconfirmed("restart failure a"),
                second[0].answer_unconfirmed("restart failure b")
            );
            assert_eq!(first[0].termination_requests_observed(), 1);
            assert_eq!(second[0].termination_requests_observed(), 1);
        };
        let (drain, ()) = tokio::join!(registry.drain_for_restart(), answer_failures);
        let errors = drain
            .err()
            .expect("unconfirmed owners must block the restart permit");
        assert_eq!(
            errors.len(),
            2,
            "residual fences must not double-count owners"
        );
        assert!(errors
            .iter()
            .any(|error| error.contains("restart failure a")));
        assert!(errors
            .iter()
            .any(|error| error.contains("restart failure b")));
        assert!(registry.get_or_spawn("restart-birth").await.is_err());
        assert!(registry
            .reserve_lineage_target("restart-lineage")
            .await
            .is_err());
    }

    #[tokio::test]
    async fn successful_restart_drain_mints_one_permit_and_births_resume_only_after_redeem() {
        let registry = SidecarRegistry::new(4);
        let owner = HostProcessOwner::new(8_522).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        insert_host_process_sidecar(&registry, "restart-success", owner.get(), control).await;

        let (permit, receipt) =
            tokio::join!(registry.drain_for_restart(), driver.answer_terminal());
        assert_eq!(receipt.owner(), owner);
        assert_eq!(driver.termination_requests_observed(), 1);
        let permit = permit.expect("exact Terminal should mint a restart permit");

        assert!(registry.get_or_spawn("birth-before-reopen").await.is_err());
        assert!(registry
            .reserve_lineage_target("lineage-before-reopen")
            .await
            .is_err());
        let outstanding = registry
            .drain_for_restart()
            .await
            .err()
            .expect("only one permit may exist for a lifecycle epoch");
        assert!(outstanding
            .iter()
            .any(|error| error.contains("outstanding permit")));

        permit.reopen().await.unwrap();
        registry.get_or_spawn("birth-after-reopen").await.unwrap();
        let reservation = registry
            .reserve_lineage_target("lineage-after-reopen")
            .await
            .unwrap();
        reservation.release().await;
    }

    #[tokio::test]
    async fn dropped_restart_permit_stays_fenced_and_recovery_drain_can_reopen() {
        let registry = SidecarRegistry::new(2);
        let permit = registry.drain_for_restart().await.unwrap();
        drop(permit);

        assert!(registry.get_or_spawn("birth-after-drop").await.is_err());
        let recovery = registry
            .drain_for_restart()
            .await
            .expect("a dropped permit must allow a fresh recovery drain");
        recovery.reopen().await.unwrap();
        registry.get_or_spawn("birth-after-recovery").await.unwrap();
    }

    #[tokio::test]
    async fn terminal_shutdown_invalidates_outstanding_restart_permit() {
        let registry = SidecarRegistry::new(2);
        let permit = registry.drain_for_restart().await.unwrap();

        registry.shutdown().await.unwrap();
        let error = permit
            .reopen()
            .await
            .expect_err("terminal shutdown must permanently invalidate restart permits");
        assert!(error.contains("non-fenced lifecycle"));
        assert!(registry.get_or_spawn("birth-after-terminal").await.is_err());
        assert!(registry.drain_for_restart().await.is_err());
    }

    #[tokio::test]
    async fn restart_drain_refuses_residual_lineage_reservation_and_can_retry() {
        let registry = SidecarRegistry::new(2);
        let reservation = registry
            .reserve_lineage_target("reserved-during-restart")
            .await
            .unwrap();

        let errors = registry
            .drain_for_restart()
            .await
            .err()
            .expect("a live lineage reservation must block permit minting");
        assert!(errors
            .iter()
            .any(|error| error.contains("reserved-during-restart")
                && error.contains("lineage reservation")));
        registry
            .get_or_spawn("unrelated-birth-after-preflight")
            .await
            .expect("a preflight blocker must leave unrelated births OPEN");
        registry
            .sidecars
            .write()
            .await
            .remove("unrelated-birth-after-preflight");
        reservation.release().await;

        let permit = registry.drain_for_restart().await.unwrap();
        permit.reopen().await.unwrap();
        registry
            .get_or_spawn("birth-after-reservation")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn restart_permit_rechecks_empty_state_at_redemption() {
        let registry = SidecarRegistry::new(2);
        let permit = registry.drain_for_restart().await.unwrap();
        registry.lifecycle_gates.lock().await.insert(
            "late-reservation".to_string(),
            LifecycleGate::LineageReserved {
                token: uuid::Uuid::new_v4().to_string(),
            },
        );

        let error = permit
            .reopen()
            .await
            .expect_err("late residual state must invalidate permit redemption");
        assert!(error.contains("residual lifecycle state"));
        assert!(registry
            .get_or_spawn("birth-after-late-state")
            .await
            .is_err());

        registry
            .lifecycle_gates
            .lock()
            .await
            .remove("late-reservation");
        let recovery = registry.drain_for_restart().await.unwrap();
        recovery.reopen().await.unwrap();
    }

    #[tokio::test]
    async fn restart_preflight_quarantine_leaves_unrelated_births_open() {
        let registry = SidecarRegistry::new(2);
        registry.lifecycle_gates.lock().await.insert(
            "preflight-quarantine".to_string(),
            LifecycleGate::LineageQuarantined {
                token: uuid::Uuid::new_v4().to_string(),
                reason: "manual repair required".to_string(),
            },
        );

        let errors = registry
            .drain_for_restart()
            .await
            .err()
            .expect("entryless quarantine must block initial restart drain");
        assert!(errors
            .iter()
            .any(|error| error.contains("preflight-quarantine")
                && error.contains("manual repair required")));
        registry
            .get_or_spawn("unrelated-birth-after-quarantine")
            .await
            .expect("preflight quarantine must not globally fence the registry");
    }

    #[tokio::test]
    async fn failed_reopen_precommit_stays_fenced_and_recovery_can_reopen() {
        let registry = SidecarRegistry::new(2);
        let permit = registry.drain_for_restart().await.unwrap();
        let error = permit
            .reopen_after(|| Err("ready event failed".to_string()))
            .await
            .expect_err("a failed precommit must not reopen births");
        assert_eq!(error, "ready event failed");
        assert!(registry
            .get_or_spawn("birth-after-precommit-failure")
            .await
            .is_err());

        let recovery = registry.drain_for_restart().await.unwrap();
        recovery.reopen().await.unwrap();
        registry
            .get_or_spawn("birth-after-precommit-recovery")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn unknown_lifecycle_state_is_fail_closed_and_cannot_mint_a_permit() {
        let registry = SidecarRegistry::new(2);
        registry.lifecycle_state.store(99, Ordering::Release);

        let errors = registry
            .drain_for_restart()
            .await
            .err()
            .expect("unknown lifecycle state must reject restart drain");
        assert!(errors.iter().any(|error| error.contains("invalid")));
        assert!(registry
            .get_or_spawn("birth-in-unknown-state")
            .await
            .is_err());
    }

    #[tokio::test]
    async fn registry_shutdown_attempts_every_owner_and_returns_every_failure() {
        let registry = SidecarRegistry::new(4);
        let mut drivers = Vec::new();
        for (index, conversation) in ["shutdown-a", "shutdown-b"].into_iter().enumerate() {
            let owner = HostProcessOwner::new(8_400 + index as u64).unwrap();
            let (unpublished, driver) = test_support::controlled(owner).unwrap();
            let (_stdio, control) = unpublished.publish().into_parts();
            let (mut handle, _commands) =
                Handle::new_mock_with_transport(conversation, owner.get());
            handle.host_process = Some(control);
            registry
                .sidecars
                .write()
                .await
                .insert(conversation.to_string(), handle);
            drivers.push(driver);
        }

        let answer_failures = async move {
            let (first, second) = drivers.split_at_mut(1);
            tokio::join!(
                first[0].answer_unconfirmed("registry failure a"),
                second[0].answer_unconfirmed("registry failure b")
            );
        };
        let (shutdown, ()) = tokio::join!(registry.shutdown(), answer_failures);
        let errors: Vec<String> = shutdown.unwrap_err();
        assert_eq!(errors.len(), 2);
        assert!(errors
            .iter()
            .any(|error| error.contains("registry failure a")));
        assert!(errors
            .iter()
            .any(|error| error.contains("registry failure b")));
    }

    #[tokio::test]
    async fn shutdown_launches_valid_fresh_retirements_even_with_a_missing_authority_handle() {
        let registry = SidecarRegistry::new(5);

        let owner_before = HostProcessOwner::new(8_480).unwrap();
        let (unpublished_before, mut driver_before) =
            test_support::controlled(owner_before).unwrap();
        let (_stdio_before, control_before) = unpublished_before.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-before", 8_480, control_before).await;

        let invalid_handle =
            Handle::new_mock_missing_retirement_authority("conversation-missing-authority");
        registry.insert(invalid_handle).await;

        let owner_after = HostProcessOwner::new(8_481).unwrap();
        let (unpublished_after, mut driver_after) = test_support::controlled(owner_after).unwrap();
        let (_stdio_after, control_after) = unpublished_after.publish().into_parts();
        insert_host_process_sidecar(&registry, "conversation-after", 8_481, control_after).await;

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });

        let (shutdown, before_receipt, after_receipt) = tokio::join!(
            shutdown,
            driver_before.answer_terminal(),
            driver_after.answer_terminal()
        );
        assert_eq!(before_receipt.owner(), owner_before);
        assert_eq!(after_receipt.owner(), owner_after);
        let errors = shutdown
            .unwrap()
            .expect_err("missing-authority shutdown should report the preserved fence");
        assert!(errors
            .iter()
            .any(|error| error.contains("retirement owner missing")));
        assert!(registry
            .sidecars
            .read()
            .await
            .contains_key("conversation-missing-authority"));
        assert!(matches!(
            registry
                .lifecycle_gates
                .lock()
                .await
                .get("conversation-missing-authority"),
            Some(LifecycleGate::LineageQuarantined { reason, .. })
                if reason.contains("retirement owner missing")
        ));
    }

    #[tokio::test]
    async fn shutdown_reports_and_retains_entryless_quarantine() {
        let registry = SidecarRegistry::new(2);
        let conversation = "conversation-entryless-quarantine";
        let token = uuid::Uuid::new_v4().to_string();
        registry.lifecycle_gates.lock().await.insert(
            conversation.to_string(),
            LifecycleGate::LineageQuarantined {
                token: token.clone(),
                reason: "entryless quarantine must remain fenced".to_string(),
            },
        );

        let errors = registry
            .shutdown()
            .await
            .expect_err("entryless quarantine should be reported during shutdown");
        assert!(errors
            .iter()
            .any(|error| error.contains("entryless quarantine must remain fenced")));
        assert!(matches!(
            registry.lifecycle_gates.lock().await.get(conversation),
            Some(LifecycleGate::LineageQuarantined {
                token: gate_token,
                reason
            }) if gate_token == &token
                && reason.contains("entryless quarantine must remain fenced")
        ));
    }

    #[tokio::test]
    async fn unconfirmed_retirement_retries_and_clears_after_terminal() {
        let registry = SidecarRegistry::new(2);
        let owner = HostProcessOwner::new(8_460).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        registry
            .insert_host_process_for_contract("conversation-retry", 1, control)
            .await;

        let mut first = registry
            .begin_retirement(
                "conversation-retry",
                RetirementCondition::AnyPresent,
                true,
                true,
            )
            .await
            .unwrap();
        driver.answer_unconfirmed("first retirement failure").await;
        let error = registry
            .wait_for_retirement_attempt(&mut first)
            .await
            .unwrap_err();
        assert!(error.contains("first retirement failure"));

        let entry = terminating_entry(&registry, "conversation-retry").await;
        assert!(matches!(
            entry.snapshot_status(),
            RetirementStatus::Unconfirmed { .. }
        ));

        let mut retry = registry
            .begin_retirement(
                "conversation-retry",
                RetirementCondition::AnyPresent,
                true,
                true,
            )
            .await
            .unwrap();
        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        registry
            .wait_for_retirement_attempt(&mut retry)
            .await
            .unwrap();
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-retry")
            .is_none());
    }

    #[tokio::test]
    async fn retirement_timeout_keeps_gate_until_later_terminal() {
        let registry = SidecarRegistry::new(2);
        let owner = HostProcessOwner::new(8_461).unwrap();
        let (unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        registry
            .insert_host_process_for_contract("conversation-timeout", owner.get(), control)
            .await;

        let mut retirement = registry
            .begin_retirement(
                "conversation-timeout",
                RetirementCondition::ExactGeneration {
                    process_generation: owner.get(),
                },
                true,
                true,
            )
            .await
            .unwrap();

        let error = registry
            .wait_for_retirement_attempt_until(
                &mut retirement,
                tokio::time::Instant::now() + std::time::Duration::from_millis(10),
                || "retirement timed out".to_string(),
            )
            .await
            .unwrap_err();
        assert_eq!(error, "retirement timed out");
        assert!(matches!(
            registry
                .lifecycle_gates
                .lock()
                .await
                .get("conversation-timeout"),
            Some(LifecycleGate::Terminating { .. })
        ));

        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        registry
            .wait_for_retirement_attempt(&mut retirement)
            .await
            .unwrap();
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-timeout")
            .is_none());
    }

    #[tokio::test]
    async fn shutdown_retries_already_retiring_and_live_owners() {
        let registry = SidecarRegistry::new(3);

        let owner_retiring = HostProcessOwner::new(8_463).unwrap();
        let (unpublished_retiring, mut driver_retiring) =
            test_support::controlled(owner_retiring).unwrap();
        let (_stdio_retiring, control_retiring) = unpublished_retiring.publish().into_parts();
        registry
            .insert_host_process_for_contract("conversation-retiring", 1, control_retiring)
            .await;
        let mut first = registry
            .begin_retirement(
                "conversation-retiring",
                RetirementCondition::AnyPresent,
                true,
                true,
            )
            .await
            .unwrap();
        driver_retiring
            .answer_unconfirmed("retiring first failure")
            .await;
        assert!(registry
            .wait_for_retirement_attempt(&mut first)
            .await
            .unwrap_err()
            .contains("retiring first failure"));

        let owner_live = HostProcessOwner::new(8_464).unwrap();
        let (unpublished_live, mut driver_live) = test_support::controlled(owner_live).unwrap();
        let (_stdio_live, control_live) = unpublished_live.publish().into_parts();
        registry
            .insert_host_process_for_contract("conversation-live", 1, control_live)
            .await;

        let answers = async {
            tokio::join!(
                driver_retiring.answer_unconfirmed("retiring shutdown failure"),
                driver_live.answer_unconfirmed("live shutdown failure")
            );
        };
        let (shutdown, ()) = tokio::join!(registry.shutdown(), answers);
        let errors = shutdown.unwrap_err();
        assert_eq!(errors.len(), 2);
        assert!(errors
            .iter()
            .any(|error| error.contains("retiring shutdown failure")));
        assert!(errors
            .iter()
            .any(|error| error.contains("live shutdown failure")));
        assert!(matches!(
            registry
                .lifecycle_gates
                .lock()
                .await
                .get("conversation-retiring"),
            Some(LifecycleGate::Terminating { .. })
        ));
        assert!(matches!(
            registry
                .lifecycle_gates
                .lock()
                .await
                .get("conversation-live"),
            Some(LifecycleGate::Terminating { .. })
        ));
    }

    #[tokio::test]
    async fn cancelled_shutdown_keeps_fresh_retirements_and_later_shutdown_retries_them() {
        let registry = SidecarRegistry::new(4);

        let owner_existing = HostProcessOwner::new(8_467).unwrap();
        let (unpublished_existing, mut driver_existing) =
            test_support::controlled(owner_existing).unwrap();
        let (_stdio_existing, control_existing) = unpublished_existing.publish().into_parts();
        registry
            .insert_host_process_for_contract("conversation-existing", 1, control_existing)
            .await;
        let mut first = registry
            .begin_retirement(
                "conversation-existing",
                RetirementCondition::AnyPresent,
                true,
                true,
            )
            .await
            .unwrap();
        driver_existing
            .answer_unconfirmed("existing first failure")
            .await;
        assert!(registry
            .wait_for_retirement_attempt(&mut first)
            .await
            .unwrap_err()
            .contains("existing first failure"));

        let owner_fresh_a = HostProcessOwner::new(8_468).unwrap();
        let (unpublished_fresh_a, mut driver_fresh_a) =
            test_support::controlled(owner_fresh_a).unwrap();
        let (_stdio_fresh_a, control_fresh_a) = unpublished_fresh_a.publish().into_parts();
        registry
            .insert_host_process_for_contract("conversation-fresh-a", 1, control_fresh_a)
            .await;

        let owner_fresh_b = HostProcessOwner::new(8_469).unwrap();
        let (unpublished_fresh_b, mut driver_fresh_b) =
            test_support::controlled(owner_fresh_b).unwrap();
        let (_stdio_fresh_b, control_fresh_b) = unpublished_fresh_b.publish().into_parts();
        registry
            .insert_host_process_for_contract("conversation-fresh-b", 1, control_fresh_b)
            .await;

        let shutdown_registry = registry.clone();
        let mut shutdown = Box::pin(tokio::spawn(
            async move { shutdown_registry.shutdown().await },
        ));
        assert!(matches!(poll_once(shutdown.as_mut()).await, Poll::Pending));
        let mut fresh_answers = Box::pin(async {
            tokio::join!(
                driver_fresh_a.answer_unconfirmed("fresh a first shutdown failure"),
                driver_fresh_b.answer_unconfirmed("fresh b first shutdown failure")
            );
        });
        tokio::select! {
            result = &mut shutdown => panic!("shutdown completed before existing retirement answered: {result:?}"),
            () = &mut fresh_answers => {}
        }
        drop(fresh_answers);
        shutdown.abort();
        let shutdown_error = shutdown.await.unwrap_err();
        assert!(shutdown_error.is_cancelled());

        for conversation in [
            "conversation-existing",
            "conversation-fresh-a",
            "conversation-fresh-b",
        ] {
            assert!(matches!(
                registry.lifecycle_gates.lock().await.get(conversation),
                Some(LifecycleGate::Terminating { .. })
            ));
        }

        let answers = async {
            tokio::join!(
                driver_existing.answer_terminal(),
                driver_fresh_a.answer_terminal(),
                driver_fresh_b.answer_terminal()
            )
        };
        let (shutdown_retry, (_existing_receipt, fresh_a_receipt, fresh_b_receipt)) =
            tokio::join!(registry.shutdown(), answers);
        shutdown_retry.unwrap();
        assert_eq!(fresh_a_receipt.owner(), owner_fresh_a);
        assert_eq!(fresh_b_receipt.owner(), owner_fresh_b);
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-existing")
            .is_none());
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-fresh-a")
            .is_none());
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get("conversation-fresh-b")
            .is_none());
    }

    #[tokio::test]
    async fn cancelled_restart_drain_stays_fenced_and_recovery_retries_exact_retirements() {
        let registry = SidecarRegistry::new(3);

        let owner_existing = HostProcessOwner::new(8_523).unwrap();
        let (unpublished_existing, mut driver_existing) =
            test_support::controlled(owner_existing).unwrap();
        let (_stdio_existing, control_existing) = unpublished_existing.publish().into_parts();
        insert_host_process_sidecar(
            &registry,
            "restart-cancel-existing",
            owner_existing.get(),
            control_existing,
        )
        .await;
        let mut first = registry
            .begin_retirement(
                "restart-cancel-existing",
                RetirementCondition::AnyPresent,
                true,
                true,
            )
            .await
            .unwrap();
        driver_existing
            .answer_unconfirmed("existing failure before cancelled restart")
            .await;
        registry
            .wait_for_retirement_attempt(&mut first)
            .await
            .unwrap_err();

        let owner_fresh = HostProcessOwner::new(8_524).unwrap();
        let (unpublished_fresh, mut driver_fresh) = test_support::controlled(owner_fresh).unwrap();
        let (_stdio_fresh, control_fresh) = unpublished_fresh.publish().into_parts();
        insert_host_process_sidecar(
            &registry,
            "restart-cancel-fresh",
            owner_fresh.get(),
            control_fresh,
        )
        .await;

        let drain_registry = registry.clone();
        let mut drain = Box::pin(tokio::spawn(async move {
            drain_registry.drain_for_restart().await
        }));
        assert!(matches!(poll_once(drain.as_mut()).await, Poll::Pending));
        let mut fresh_answer =
            Box::pin(driver_fresh.answer_unconfirmed("fresh failure before cancelled restart"));
        tokio::select! {
            _ = &mut drain => panic!("restart drain completed before existing retirement answered"),
            () = &mut fresh_answer => {}
        }
        drop(fresh_answer);
        drain.abort();
        match drain.await {
            Err(error) => assert!(error.is_cancelled()),
            Ok(_) => panic!("cancelled restart drain unexpectedly completed"),
        }
        assert!(registry
            .get_or_spawn("birth-after-cancelled-restart")
            .await
            .is_err());

        let answers = async {
            tokio::join!(
                driver_existing.answer_terminal(),
                driver_fresh.answer_terminal()
            )
        };
        let (recovery, (existing_receipt, fresh_receipt)) =
            tokio::join!(registry.drain_for_restart(), answers);
        assert_eq!(existing_receipt.owner(), owner_existing);
        assert_eq!(fresh_receipt.owner(), owner_fresh);
        let permit = recovery.expect("recovery drain should clear exact retirements");
        permit.reopen().await.unwrap();
        registry
            .get_or_spawn("birth-after-cancelled-restart-recovery")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn publication_ack_failure_returns_prompt_unconfirmed_without_auto_retry_and_shutdown_retries_once(
    ) {
        let registry = SidecarRegistry::new(2);
        let conversation = "publication-ack-unconfirmed";
        let spawn_guard = registry.install_spawn_gate_for_test(conversation).await;
        let owner = HostProcessOwner::new(8_482).unwrap();
        let (pending, mut driver, publication_observer) = pending_sidecar(conversation, owner);
        drop(publication_observer);
        let pending_owner = registry.bind_pending_spawn(spawn_guard, pending);

        let publish_registry = registry.clone();
        let mut publication = Box::pin(tokio::spawn(async move {
            publish_registry.publish_pending_spawn(pending_owner).await
        }));
        assert!(matches!(
            poll_once(publication.as_mut()).await,
            Poll::Pending
        ));
        driver
            .answer_unconfirmed("publication acknowledgement cleanup unconfirmed")
            .await;
        let publication_error =
            tokio::time::timeout(std::time::Duration::from_secs(1), publication)
                .await
                .expect("publication acknowledgement cleanup should return promptly")
                .unwrap()
                .unwrap_err();
        assert!(publication_error.contains("publication acknowledgement"));
        assert!(publication_error.contains("cleanup unconfirmed"));
        assert_eq!(driver.termination_requests_observed(), 1);
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        assert_eq!(driver.termination_requests_observed(), 1);

        let shutdown_registry = registry.clone();
        let shutdown = tokio::spawn(async move { shutdown_registry.shutdown().await });
        let receipt = driver.answer_terminal().await;
        assert_eq!(receipt.owner(), owner);
        shutdown
            .await
            .expect("shutdown retry task should not panic")
            .expect("shutdown should clear the retained unconfirmed retirement");
        assert_eq!(driver.termination_requests_observed(), 2);
        assert!(registry
            .lifecycle_gates
            .lock()
            .await
            .get(conversation)
            .is_none());
    }

    #[tokio::test]
    async fn production_retirement_owner_matches_process_generation_for_host_process_handles() {
        let owner = HostProcessOwner::new(8_483).unwrap();
        let (unpublished, _driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let (mut handle, _commands) =
            Handle::new_mock_with_transport("conversation-owner-proof", 8_483);
        handle.host_process = Some(control);
        handle.mark_ready();

        let exact_owner = handle_retirement_owner(&handle).unwrap();
        assert_eq!(exact_owner, owner);
        assert_eq!(exact_owner.get(), handle.process_generation());
    }
}

#[cfg(test)]
impl SidecarRegistry {
    pub(crate) async fn insert_host_process_for_contract(
        &self,
        conversation: &str,
        _process_generation: u64,
        control: crate::sidecar::host_process::HostProcessControl,
    ) {
        let (mut handle, _commands) =
            Handle::new_mock_with_transport(conversation, control.owner().get());
        handle.host_process = Some(control);
        handle.mark_ready();
        self.sidecars
            .write()
            .await
            .insert(conversation.to_string(), handle);
    }
}
