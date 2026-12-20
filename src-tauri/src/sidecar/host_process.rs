//! Generation-bound host process supervision contract.
//!
//! Ticket 3B-A2.1b keeps one raw child and its platform process boundary inside
//! a generation-bound actor. Publication transfers only the three stdio pipes
//! and a cloneable control plane; root migration remains a separate gate.
#![allow(dead_code)]

use std::fmt;
use std::num::NonZeroU64;
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Child;
use tokio::process::{ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot, watch};

/// Positive, immutable identity for exactly one host-process generation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) struct HostProcessOwner(NonZeroU64);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct InvalidHostProcessOwner;

impl fmt::Display for InvalidHostProcessOwner {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("host process owner must be positive")
    }
}

impl std::error::Error for InvalidHostProcessOwner {}

impl HostProcessOwner {
    pub(crate) fn new(value: u64) -> Result<Self, InvalidHostProcessOwner> {
        NonZeroU64::new(value)
            .map(Self)
            .ok_or(InvalidHostProcessOwner)
    }

    pub(crate) const fn get(self) -> u64 {
        self.0.get()
    }
}

impl TryFrom<u64> for HostProcessOwner {
    type Error = InvalidHostProcessOwner;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

/// All three pipes extracted before the raw child is adopted by the actor.
#[derive(Debug)]
pub(crate) struct HostProcessStdio {
    stdin: Option<ChildStdin>,
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
}

impl HostProcessStdio {
    pub(crate) fn take_stdin(&mut self) -> Option<ChildStdin> {
        self.stdin.take()
    }

    pub(crate) fn take_stdout(&mut self) -> Option<ChildStdout> {
        self.stdout.take()
    }

    pub(crate) fn take_stderr(&mut self) -> Option<ChildStderr> {
        self.stderr.take()
    }
}

/// Immutable receipt emitted only after the leader is reaped and its complete
/// process boundary has been proven absent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HostProcessTerminalReceipt {
    owner: HostProcessOwner,
    leader_pid: u32,
}

impl HostProcessTerminalReceipt {
    pub(crate) const fn owner(&self) -> HostProcessOwner {
        self.owner
    }

    pub(crate) const fn leader_pid(&self) -> u32 {
        self.leader_pid
    }
}

#[derive(Debug, PartialEq, Eq)]
enum ExactChildReapError {
    OwnerMismatch {
        current: HostProcessOwner,
        expected: HostProcessOwner,
    },
    AlreadyTerminal {
        owner: HostProcessOwner,
    },
    LeaderPidUnavailable,
    UnsafeLeaderPid(u32),
    LeaderPidMismatch {
        actual: u32,
        expected: u32,
    },
    WaitFailed {
        leader_pid: u32,
        reason: String,
    },
    WaitTimedOut {
        leader_pid: u32,
    },
    AlreadyPublished {
        owner: HostProcessOwner,
    },
}

/// Sealed linear proof construction for the exact mutable child wait.
///
/// `Proof` has no clone operation and its fields are private to this module.
/// The only constructor is `wait_actual`, which requires `&mut Child` and
/// returns only after its bounded `Child::wait` succeeds.
mod exact_child_reap {
    use super::*;

    #[derive(Debug)]
    pub(super) struct Proof {
        owner: HostProcessOwner,
        leader_pid: u32,
        exit_status: std::process::ExitStatus,
    }

    impl Proof {
        pub(super) const fn owner(&self) -> HostProcessOwner {
            self.owner
        }

        pub(super) fn into_terminal_receipt(self) -> HostProcessTerminalReceipt {
            let Self {
                owner,
                leader_pid,
                exit_status: _,
            } = self;
            HostProcessTerminalReceipt { owner, leader_pid }
        }
    }

    pub(super) async fn wait_actual(
        child: &mut Child,
        status: &watch::Sender<HostProcessStatus>,
        owner: HostProcessOwner,
        expected_leader_pid: u32,
        timeout: std::time::Duration,
        #[cfg(test)] exact_child_reaps: &std::sync::atomic::AtomicUsize,
    ) -> Result<Proof, ExactChildReapError> {
        validate_reap_status(status, owner)?;
        if expected_leader_pid <= 1 {
            return Err(ExactChildReapError::UnsafeLeaderPid(expected_leader_pid));
        }
        let actual_leader_pid = child
            .id()
            .ok_or(ExactChildReapError::LeaderPidUnavailable)?;
        if actual_leader_pid != expected_leader_pid {
            return Err(ExactChildReapError::LeaderPidMismatch {
                actual: actual_leader_pid,
                expected: expected_leader_pid,
            });
        }

        let exit_status = match tokio::time::timeout(timeout, child.wait()).await {
            Ok(wait_result) => classify_exact_child_wait_result(expected_leader_pid, wait_result)?,
            Err(_) => {
                return Err(ExactChildReapError::WaitTimedOut {
                    leader_pid: expected_leader_pid,
                })
            }
        };
        if child.id().is_some() {
            return Err(ExactChildReapError::WaitFailed {
                leader_pid: expected_leader_pid,
                reason: "Child::wait returned without consuming the exact child identity"
                    .to_string(),
            });
        }
        validate_reap_status(status, owner)?;
        #[cfg(test)]
        exact_child_reaps.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(Proof {
            owner,
            leader_pid: expected_leader_pid,
            exit_status,
        })
    }
}

use exact_child_reap::Proof as ExactChildReapProof;

/// Cleanup failed without proving process-tree absence. This is explicitly a
/// nonterminal state: the actor remains the owner and must stay fenced.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TerminationUnconfirmed {
    owner: HostProcessOwner,
    reason: String,
}

impl TerminationUnconfirmed {
    pub(crate) fn owner(&self) -> HostProcessOwner {
        self.owner
    }

    pub(crate) fn reason(&self) -> &str {
        &self.reason
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum HostProcessStatus {
    Running { owner: HostProcessOwner },
    Terminating { owner: HostProcessOwner },
    TerminationUnconfirmed(TerminationUnconfirmed),
    Terminal(HostProcessTerminalReceipt),
}

impl HostProcessStatus {
    pub(crate) fn is_terminal(&self) -> bool {
        matches!(self, Self::Terminal(_))
    }

    pub(crate) fn owner(&self) -> HostProcessOwner {
        match self {
            Self::Running { owner } | Self::Terminating { owner } => *owner,
            Self::TerminationUnconfirmed(unconfirmed) => unconfirmed.owner,
            Self::Terminal(receipt) => receipt.owner,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum HostProcessTerminationError {
    StaleOwner {
        current: HostProcessOwner,
        requested: HostProcessOwner,
    },
    TerminationUnconfirmed(TerminationUnconfirmed),
    SupervisorUnavailable,
}

impl fmt::Display for HostProcessTerminationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleOwner { current, requested } => write!(
                formatter,
                "stale host process owner {} cannot terminate current owner {}",
                requested.get(),
                current.get()
            ),
            Self::TerminationUnconfirmed(unconfirmed) => write!(
                formatter,
                "host process owner {} termination unconfirmed: {}",
                unconfirmed.owner.get(),
                unconfirmed.reason
            ),
            Self::SupervisorUnavailable => {
                formatter.write_str("host process supervisor actor is unavailable")
            }
        }
    }
}

impl std::error::Error for HostProcessTerminationError {}

enum HostProcessRequest {
    Terminate {
        owner: HostProcessOwner,
        reply: oneshot::Sender<Result<HostProcessTerminalReceipt, HostProcessTerminationError>>,
    },
    #[cfg(test)]
    Fence { reply: oneshot::Sender<()> },
}

/// Cloneable, generation-bound control plane. It never owns the raw child.
#[derive(Clone)]
pub(crate) struct HostProcessControl {
    owner: HostProcessOwner,
    leader_pid: u32,
    requests: mpsc::UnboundedSender<HostProcessRequest>,
    terminal: watch::Receiver<HostProcessStatus>,
}

impl fmt::Debug for HostProcessControl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("HostProcessControl")
            .field("owner", &self.owner)
            .field("leader_pid", &self.leader_pid)
            .finish_non_exhaustive()
    }
}

impl HostProcessControl {
    pub(crate) const fn owner(&self) -> HostProcessOwner {
        self.owner
    }

    pub(crate) const fn leader_pid(&self) -> u32 {
        self.leader_pid
    }

    pub(crate) fn terminal_watch(&self) -> watch::Receiver<HostProcessStatus> {
        self.terminal.clone()
    }

    fn terminal_receipt(&self) -> Option<HostProcessTerminalReceipt> {
        match &*self.terminal.borrow() {
            HostProcessStatus::Terminal(receipt) => Some(receipt.clone()),
            _ => None,
        }
    }

    /// Request exact-owner termination. Duplicate requests are joined by the
    /// future actor and must resolve to one immutable receipt.
    pub(crate) async fn terminate(
        &self,
        requested: HostProcessOwner,
    ) -> Result<HostProcessTerminalReceipt, HostProcessTerminationError> {
        if requested != self.owner {
            return Err(HostProcessTerminationError::StaleOwner {
                current: self.owner,
                requested,
            });
        }
        if let Some(receipt) = self.terminal_receipt() {
            return Ok(receipt);
        }
        let (reply, response) = oneshot::channel();
        if self
            .requests
            .send(HostProcessRequest::Terminate {
                owner: requested,
                reply,
            })
            .is_err()
        {
            return self
                .terminal_receipt()
                .ok_or(HostProcessTerminationError::SupervisorUnavailable);
        }
        match response.await {
            Ok(result) => result,
            Err(_) => self
                .terminal_receipt()
                .ok_or(HostProcessTerminationError::SupervisorUnavailable),
        }
    }

    /// Synchronous request used by armed leases and generation-bound root
    /// coordinators that must enqueue cleanup before releasing authority.
    pub(crate) fn terminate_now(&self, requested: HostProcessOwner) {
        if requested != self.owner {
            return;
        }
        let (reply, _response) = oneshot::channel();
        let _ = self.requests.send(HostProcessRequest::Terminate {
            owner: requested,
            reply,
        });
    }

    /// FIFO actor rendezvous used by tests to prove that a rejected stale
    /// request did not enqueue cleanup work or mutate the current generation.
    #[cfg(test)]
    async fn fence_for_test(&self) -> Result<(), HostProcessTerminationError> {
        let (reply, response) = oneshot::channel();
        self.requests
            .send(HostProcessRequest::Fence { reply })
            .map_err(|_| HostProcessTerminationError::SupervisorUnavailable)?;
        response
            .await
            .map_err(|_| HostProcessTerminationError::SupervisorUnavailable)
    }
}

/// Armed lease for a spawned host that has not been positively published.
/// Cancellation drops this value and synchronously sends exact termination.
pub(crate) struct UnpublishedHostProcess {
    owner: HostProcessOwner,
    stdio: Option<HostProcessStdio>,
    control: HostProcessControl,
    armed: bool,
}

impl fmt::Debug for UnpublishedHostProcess {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("UnpublishedHostProcess")
            .field("owner", &self.owner)
            .field("armed", &self.armed)
            .finish_non_exhaustive()
    }
}

impl UnpublishedHostProcess {
    pub(crate) fn owner(&self) -> HostProcessOwner {
        self.owner
    }

    pub(crate) fn control(&self) -> HostProcessControl {
        self.control.clone()
    }

    pub(crate) fn stdio_mut(&mut self) -> &mut HostProcessStdio {
        self.stdio
            .as_mut()
            .expect("unpublished host stdio may be taken only once")
    }

    #[cfg(test)]
    pub(crate) fn is_armed_for_test(&self) -> bool {
        self.armed
    }

    /// Positive publication disarms RAII termination and transfers only pipes
    /// plus cloneable control. The actor remains the sole raw-child owner.
    pub(crate) fn publish(mut self) -> HostProcessPublication {
        let stdio = self
            .stdio
            .take()
            .expect("unpublished host stdio may be published only once");
        self.armed = false;
        HostProcessPublication {
            stdio,
            control: self.control.clone(),
        }
    }
}

impl Drop for UnpublishedHostProcess {
    fn drop(&mut self) {
        if self.armed {
            self.control.terminate_now(self.owner);
        }
    }
}

#[derive(Debug)]
pub(crate) struct HostProcessPublication {
    stdio: HostProcessStdio,
    control: HostProcessControl,
}

impl HostProcessPublication {
    pub(crate) fn into_parts(self) -> (HostProcessStdio, HostProcessControl) {
        (self.stdio, self.control)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum HostProcessSpawnError {
    SupervisorUnavailable,
    SpawnFailed(String),
    #[cfg(test)]
    FixtureContract(String),
}

impl fmt::Display for HostProcessSpawnError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SupervisorUnavailable => {
                formatter.write_str("host process supervisor actor is unavailable")
            }
            Self::SpawnFailed(reason) => write!(formatter, "host process spawn failed: {reason}"),
            #[cfg(test)]
            Self::FixtureContract(reason) => formatter.write_str(reason),
        }
    }
}

impl std::error::Error for HostProcessSpawnError {}

/// Launch failed after the actor may already own the raw child. Pre-adoption
/// failures carry only the source error; post-adoption failures also carry the
/// armed unpublished lease so the root can install and reconcile the exact
/// generation fence before any retry.
#[derive(Debug)]
pub(crate) struct HostProcessLaunchError {
    source: HostProcessSpawnError,
    adopted: Option<UnpublishedHostProcess>,
}

impl HostProcessLaunchError {
    fn before_adoption(source: HostProcessSpawnError) -> Self {
        Self {
            source,
            adopted: None,
        }
    }

    fn after_adoption(source: HostProcessSpawnError, adopted: UnpublishedHostProcess) -> Self {
        Self {
            source,
            adopted: Some(adopted),
        }
    }

    pub(crate) fn into_parts(self) -> (HostProcessSpawnError, Option<UnpublishedHostProcess>) {
        (self.source, self.adopted)
    }
}

impl From<HostProcessSpawnError> for HostProcessLaunchError {
    fn from(source: HostProcessSpawnError) -> Self {
        Self::before_adoption(source)
    }
}

impl fmt::Display for HostProcessLaunchError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.source.fmt(formatter)
    }
}

impl std::error::Error for HostProcessLaunchError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

/// Spawn and immediately adopt a host process. Every platform operation from
/// spawn through pipe extraction and actor adoption is synchronous, so no
/// cancellation point can strand an unowned raw child.
pub(crate) fn spawn_supervised(
    command: Command,
    owner: HostProcessOwner,
) -> Result<UnpublishedHostProcess, HostProcessLaunchError> {
    #[cfg(test)]
    {
        return spawn_supervised_impl(command, owner, HostProcessTestHooks::default());
    }
    #[cfg(not(test))]
    {
        spawn_supervised_impl(command, owner)
    }
}

struct PlatformSpawn {
    child: Child,
    boundary: HostProcessBoundary,
    #[cfg(windows)]
    primary_thread: OwnedHandle,
}

fn spawn_supervised_impl(
    mut command: Command,
    owner: HostProcessOwner,
    #[cfg(test)] hooks: HostProcessTestHooks,
) -> Result<UnpublishedHostProcess, HostProcessLaunchError> {
    let runtime = tokio::runtime::Handle::try_current()
        .map_err(|_| HostProcessSpawnError::SupervisorUnavailable)?;

    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::PlatformPrepared);

    let PlatformSpawn {
        mut child,
        boundary,
        #[cfg(windows)]
        primary_thread,
    } = spawn_platform_process(
        command,
        #[cfg(test)]
        &hooks,
    )?;

    let leader_pid = child.id().ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed("spawned child has no leader pid".to_string())
    })?;
    if leader_pid <= 1 {
        return Err(
            HostProcessSpawnError::SpawnFailed(format!("unsafe leader pid {leader_pid}")).into(),
        );
    }

    let stdin = child.stdin.take().ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed("spawned child did not expose stdin".to_string())
    })?;
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::StdinExtracted);
    let stdout = child.stdout.take().ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed("spawned child did not expose stdout".to_string())
    })?;
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::StdoutExtracted);
    let stderr = child.stderr.take().ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed("spawned child did not expose stderr".to_string())
    })?;
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::StderrExtracted);

    let (requests, request_receiver) = mpsc::unbounded_channel();
    let (status, terminal) = watch::channel(HostProcessStatus::Running { owner });
    let control = HostProcessControl {
        owner,
        leader_pid,
        requests,
        terminal,
    };

    #[cfg(test)]
    let actor = run_host_process_actor(
        child,
        boundary,
        owner,
        leader_pid,
        request_receiver,
        status,
        hooks.clone(),
    );
    #[cfg(not(test))]
    let actor =
        run_host_process_actor(child, boundary, owner, leader_pid, request_receiver, status);
    runtime.spawn(actor);
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::ActorOwned);

    let unpublished = UnpublishedHostProcess {
        owner,
        stdio: Some(HostProcessStdio {
            stdin: Some(stdin),
            stdout: Some(stdout),
            stderr: Some(stderr),
        }),
        control,
        armed: true,
    };

    #[cfg(windows)]
    {
        #[cfg(test)]
        let resume_result = hooks
            .take_resume_failure()
            .map_or_else(|| resume_windows_primary_thread(&primary_thread), Err);
        #[cfg(not(test))]
        let resume_result = resume_windows_primary_thread(&primary_thread);

        if let Err(error) = resume_result {
            return Err(HostProcessLaunchError::after_adoption(
                HostProcessSpawnError::SpawnFailed(error),
                unpublished,
            ));
        }
        #[cfg(test)]
        hooks.record_phase(HostProcessSpawnPhase::Resumed);
    }

    Ok(unpublished)
}

async fn run_host_process_actor(
    mut child: Child,
    mut boundary: HostProcessBoundary,
    owner: HostProcessOwner,
    leader_pid: u32,
    mut requests: mpsc::UnboundedReceiver<HostProcessRequest>,
    status: watch::Sender<HostProcessStatus>,
    #[cfg(test)] hooks: HostProcessTestHooks,
) {
    type TerminationReply =
        oneshot::Sender<Result<HostProcessTerminalReceipt, HostProcessTerminationError>>;

    let mut exact_child_evidence: Option<ExactChildReapProof> = None;
    let mut requests_open = true;

    loop {
        let mut waiters: Vec<TerminationReply> = Vec::new();
        while waiters.is_empty() && requests_open {
            match requests.recv().await {
                Some(HostProcessRequest::Terminate {
                    owner: requested,
                    reply,
                }) => {
                    #[cfg(test)]
                    hooks.record_terminate_request_received();
                    if requested == owner {
                        waiters.push(reply);
                    } else {
                        let _ = reply.send(Err(HostProcessTerminationError::StaleOwner {
                            current: owner,
                            requested,
                        }));
                    }
                }
                #[cfg(test)]
                Some(HostProcessRequest::Fence { reply }) => {
                    let _ = reply.send(());
                }
                None => requests_open = false,
            }
        }

        status.send_replace(HostProcessStatus::Terminating { owner });
        let cleanup = terminate_host_process_once(
            &mut child,
            &mut boundary,
            &mut exact_child_evidence,
            &status,
            owner,
            leader_pid,
            #[cfg(test)]
            &hooks,
        );
        tokio::pin!(cleanup);

        let result = loop {
            if !requests_open {
                break cleanup.await;
            }
            tokio::select! {
                result = &mut cleanup => break result,
                request = requests.recv() => {
                    match request {
                        Some(HostProcessRequest::Terminate { owner: requested, reply }) => {
                            #[cfg(test)]
                            hooks.record_terminate_request_received();
                            if requested == owner {
                                waiters.push(reply);
                            } else {
                                let _ = reply.send(Err(HostProcessTerminationError::StaleOwner {
                                    current: owner,
                                    requested,
                                }));
                            }
                        }
                        #[cfg(test)]
                        Some(HostProcessRequest::Fence { reply }) => {
                            let _ = reply.send(());
                        }
                        None => requests_open = false,
                    }
                }
            }
        };

        match result {
            Ok(receipt) => {
                for waiter in waiters {
                    let _ = waiter.send(Ok(receipt.clone()));
                }
                return;
            }
            Err(reason) => {
                let unconfirmed = TerminationUnconfirmed { owner, reason };
                status.send_replace(HostProcessStatus::TerminationUnconfirmed(
                    unconfirmed.clone(),
                ));
                for waiter in waiters {
                    let _ = waiter.send(Err(HostProcessTerminationError::TerminationUnconfirmed(
                        unconfirmed.clone(),
                    )));
                }
                if !requests_open {
                    std::future::pending::<()>().await;
                }
            }
        }
    }
}

async fn terminate_host_process_once(
    child: &mut Child,
    boundary: &mut HostProcessBoundary,
    exact_child_evidence: &mut Option<ExactChildReapProof>,
    status: &watch::Sender<HostProcessStatus>,
    owner: HostProcessOwner,
    leader_pid: u32,
    #[cfg(test)] hooks: &HostProcessTestHooks,
) -> Result<HostProcessTerminalReceipt, String> {
    #[cfg(test)]
    {
        hooks.before_cleanup_attempt().await;
        if hooks.fail_cleanup.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("injected cleanup failure".to_string());
        }
    }

    // A Unix numeric PID/PGID becomes reusable after the exact leader is
    // reaped, so that boundary may only be signalled while the Child identity
    // is still live. A retained Windows Job handle is non-reusable and remains
    // valid termination authority across retries.
    let action_error =
        if exact_child_evidence.is_none() || boundary.can_retry_termination_after_exact_reap() {
            #[cfg(test)]
            hooks.record_boundary_termination_request();
            boundary.request_termination().err()
        } else {
            None
        };

    if exact_child_evidence.is_none() {
        #[cfg(test)]
        {
            let proof_result = hooks
                .reap_exact_child_for_actor(
                    child,
                    status,
                    owner,
                    leader_pid,
                    Duration::from_secs(5),
                )
                .await;
            let proof = proof_result.map_err(|error| match action_error.as_deref() {
                Some(action_error) => {
                    format!("{action_error}; exact Child::wait failed: {error:?}")
                }
                None => format!("exact Child::wait failed: {error:?}"),
            })?;
            *exact_child_evidence = Some(proof);
        }
        #[cfg(not(test))]
        {
            let proof_result = exact_child_reap::wait_actual(
                child,
                status,
                owner,
                leader_pid,
                Duration::from_secs(5),
            )
            .await;
            let proof = proof_result.map_err(|error| match action_error.as_deref() {
                Some(action_error) => {
                    format!("{action_error}; exact Child::wait failed: {error:?}")
                }
                None => format!("exact Child::wait failed: {error:?}"),
            })?;
            *exact_child_evidence = Some(proof);
        }
        // The exact wait releases the Unix leader PID and therefore spends
        // numeric PGID signalling authority. Keep the boundary for absence
        // probes, but make later Drop unable to signal a potentially reused
        // group. Windows retains its non-reusable Job authority.
        boundary.retire_termination_authority_after_exact_reap();
    }

    #[cfg(test)]
    if hooks.take_forced_boundary_absence_failure() {
        return Err("injected boundary absence failure after exact reap".to_string());
    }

    if let Err(absence_error) = boundary.confirm_absent().await {
        return Err(match action_error {
            Some(action_error) => {
                format!("{action_error}; boundary absence unconfirmed: {absence_error}")
            }
            None => absence_error,
        });
    }

    let proof = exact_child_evidence
        .take()
        .ok_or_else(|| "exact Child evidence missing before Terminal".to_string())?;
    #[cfg(test)]
    let receipt = hooks
        .publish_terminal_for_actor(status, proof)
        .await
        .map_err(|error| format!("Terminal publication failed: {error:?}"))?;
    #[cfg(not(test))]
    let receipt = publish_terminal(status, proof)
        .map_err(|error| format!("Terminal publication failed: {error:?}"))?;
    boundary.disarm();
    Ok(receipt)
}

#[cfg(unix)]
struct HostProcessBoundary {
    pgid: i32,
    armed: bool,
}

#[cfg(unix)]
fn classify_process_group_absence_probe(
    pgid: i32,
    probe: std::io::Result<()>,
) -> Result<bool, String> {
    match probe {
        Ok(()) => Ok(false),
        Err(error) if error.raw_os_error() == Some(libc::ESRCH) => Ok(true),
        Err(error) if error.raw_os_error() == Some(libc::EPERM) => Ok(false),
        Err(error) => Err(format!(
            "process-group absence probe for {pgid} failed: {error}"
        )),
    }
}

#[cfg(unix)]
impl HostProcessBoundary {
    fn can_retry_termination_after_exact_reap(&self) -> bool {
        false
    }

    fn retire_termination_authority_after_exact_reap(&mut self) {
        self.armed = false;
    }

    fn request_termination(&self) -> Result<(), String> {
        if unsafe { libc::kill(-self.pgid, libc::SIGKILL) } == 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            Ok(())
        } else {
            Err(format!("kill(-{}, SIGKILL) failed: {error}", self.pgid))
        }
    }

    async fn confirm_absent(&self) -> Result<(), String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            let probe = if unsafe { libc::kill(-self.pgid, 0) } == 0 {
                Ok(())
            } else {
                Err(std::io::Error::last_os_error())
            };
            if classify_process_group_absence_probe(self.pgid, probe)? {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(format!(
                    "process group {} remained present after termination deadline",
                    self.pgid
                ));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

#[cfg(unix)]
impl Drop for HostProcessBoundary {
    fn drop(&mut self) {
        if self.armed {
            unsafe {
                let _ = libc::kill(-self.pgid, libc::SIGKILL);
            }
        }
    }
}

#[cfg(unix)]
fn spawn_platform_process(
    mut command: Command,
    #[cfg(test)] hooks: &HostProcessTestHooks,
) -> Result<PlatformSpawn, HostProcessSpawnError> {
    use std::os::unix::process::CommandExt;

    command.as_std_mut().process_group(0);
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::BoundaryCreated);

    #[cfg_attr(not(test), allow(unused_mut))]
    let mut child = command
        .spawn()
        .map_err(|error| HostProcessSpawnError::SpawnFailed(error.to_string()))?;
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::SpawnedGrouped);

    let leader_pid = child.id().ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed("spawned Unix child has no leader pid".to_string())
    })?;
    let pgid = i32::try_from(leader_pid).map_err(|_| {
        HostProcessSpawnError::SpawnFailed(format!("Unix leader pid {leader_pid} exceeds pid_t"))
    })?;
    // `process_group(0)` is applied before spawn and is part of the atomic
    // child-creation contract: a successful spawn therefore gives us the
    // dedicated PID-shaped group authority immediately. Arm it before any
    // observational validation can fail, so every post-birth exit owns the
    // whole process tree rather than only the leader Child.
    let boundary = HostProcessBoundary { pgid, armed: true };
    let actual_pgid = unsafe { libc::getpgid(pgid) };
    if actual_pgid == -1 {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "getpgid({pgid}) failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    let runner_pgid = unsafe { libc::getpgrp() };
    if pgid <= 1 || actual_pgid != pgid || actual_pgid == runner_pgid {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "Unix child lacks a dedicated process group: pid={pgid}, pgid={actual_pgid}, runner={runner_pgid}"
        )));
    }
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::BoundaryAssigned);
    #[cfg(test)]
    if let Some(observer) = &hooks.spawned_observer {
        observer(&mut child, actual_pgid)?;
    }

    Ok(PlatformSpawn { child, boundary })
}

#[cfg(windows)]
type WindowsHandle = isize;

#[cfg(windows)]
const NULL_WINDOWS_HANDLE_VALUE: WindowsHandle = 0;
#[cfg(windows)]
const INVALID_WINDOWS_HANDLE_VALUE: WindowsHandle = -1;

#[cfg(windows)]
#[derive(Debug)]
struct OwnedHandle(WindowsHandle);

#[cfg(windows)]
unsafe impl Send for OwnedHandle {}
#[cfg(windows)]
unsafe impl Sync for OwnedHandle {}

#[cfg(windows)]
impl OwnedHandle {
    fn raw(&self) -> WindowsHandle {
        self.0
    }
}

#[cfg(windows)]
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if self.0 != NULL_WINDOWS_HANDLE_VALUE && self.0 != INVALID_WINDOWS_HANDLE_VALUE {
            unsafe {
                let _ = host_close_handle(self.0);
            }
        }
    }
}

#[cfg(any(windows, test))]
#[derive(Default)]
struct WindowsJobZeroConfirmation {
    previous_observation_was_zero: bool,
}

#[cfg(any(windows, test))]
impl WindowsJobZeroConfirmation {
    fn observe(&mut self, active_processes: u32) -> bool {
        if active_processes == 0 {
            let confirmed = self.previous_observation_was_zero;
            self.previous_observation_was_zero = true;
            confirmed
        } else {
            self.previous_observation_was_zero = false;
            false
        }
    }
}

#[cfg(windows)]
struct HostProcessBoundary {
    job: OwnedHandle,
    armed: bool,
}

#[cfg(windows)]
impl HostProcessBoundary {
    fn can_retry_termination_after_exact_reap(&self) -> bool {
        true
    }

    fn retire_termination_authority_after_exact_reap(&mut self) {}

    fn request_termination(&self) -> Result<(), String> {
        if unsafe { host_terminate_job_object(self.job.raw(), 1) } == 0 {
            Err(format!(
                "TerminateJobObject failed: {}",
                std::io::Error::last_os_error()
            ))
        } else {
            Ok(())
        }
    }

    async fn confirm_absent(&self) -> Result<(), String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let mut zero_confirmation = WindowsJobZeroConfirmation::default();
        loop {
            let active = query_windows_job_active_processes(self.job.raw())?;
            if zero_confirmation.observe(active) {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                if active == 0 {
                    return Err(
                        "Windows Job reported zero active processes only once before termination deadline"
                            .to_string(),
                    );
                }
                return Err(format!(
                    "Windows Job retained {active} active processes after termination deadline"
                ));
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

#[cfg(windows)]
impl Drop for HostProcessBoundary {
    fn drop(&mut self) {
        if self.armed {
            unsafe {
                let _ = host_terminate_job_object(self.job.raw(), 1);
            }
        }
    }
}

#[cfg(windows)]
#[repr(C)]
#[derive(Default)]
struct HostJobAccounting {
    total_user_time: i64,
    total_kernel_time: i64,
    this_period_total_user_time: i64,
    this_period_total_kernel_time: i64,
    total_page_fault_count: u32,
    total_processes: u32,
    active_processes: u32,
    total_terminated_processes: u32,
}

#[cfg(windows)]
const HOST_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
#[cfg(windows)]
const HOST_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

#[cfg(windows)]
#[repr(C)]
struct HostJobBasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[cfg(windows)]
#[repr(C)]
struct HostJobIoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[cfg(windows)]
#[repr(C)]
struct HostJobExtendedLimitInformation {
    basic_limit_information: HostJobBasicLimitInformation,
    io_info: HostJobIoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

#[cfg(windows)]
#[repr(C)]
struct HostThreadEntry32 {
    size: u32,
    usage_count: u32,
    thread_id: u32,
    owner_process_id: u32,
    base_priority: i32,
    priority_delta: i32,
    flags: u32,
}

#[cfg(windows)]
impl Default for HostThreadEntry32 {
    fn default() -> Self {
        Self {
            size: std::mem::size_of::<Self>() as u32,
            usage_count: 0,
            thread_id: 0,
            owner_process_id: 0,
            base_priority: 0,
            priority_delta: 0,
            flags: 0,
        }
    }
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    #[link_name = "CloseHandle"]
    fn host_close_handle(handle: WindowsHandle) -> i32;
    #[link_name = "CreateJobObjectW"]
    fn host_create_job_object(
        job_attributes: *const std::ffi::c_void,
        name: *const u16,
    ) -> WindowsHandle;
    #[link_name = "SetInformationJobObject"]
    fn host_set_information_job_object(
        job: WindowsHandle,
        information_class: u32,
        information: *const std::ffi::c_void,
        information_length: u32,
    ) -> i32;
    #[link_name = "AssignProcessToJobObject"]
    fn host_assign_process_to_job_object(job: WindowsHandle, process: WindowsHandle) -> i32;
    #[link_name = "TerminateJobObject"]
    fn host_terminate_job_object(job: WindowsHandle, exit_code: u32) -> i32;
    #[link_name = "QueryInformationJobObject"]
    fn host_query_information_job_object(
        job: WindowsHandle,
        information_class: u32,
        information: *mut std::ffi::c_void,
        information_length: u32,
        return_length: *mut u32,
    ) -> i32;
    #[link_name = "CreateToolhelp32Snapshot"]
    fn host_create_toolhelp32_snapshot(flags: u32, process_id: u32) -> WindowsHandle;
    #[link_name = "Thread32First"]
    fn host_thread32_first(snapshot: WindowsHandle, entry: *mut HostThreadEntry32) -> i32;
    #[link_name = "Thread32Next"]
    fn host_thread32_next(snapshot: WindowsHandle, entry: *mut HostThreadEntry32) -> i32;
    #[link_name = "OpenThread"]
    fn host_open_thread(access: u32, inherit: i32, thread_id: u32) -> WindowsHandle;
    #[link_name = "GetProcessIdOfThread"]
    fn host_get_process_id_of_thread(thread: WindowsHandle) -> u32;
    #[link_name = "ResumeThread"]
    fn host_resume_thread(thread: WindowsHandle) -> u32;
}

#[cfg(windows)]
fn create_windows_job() -> Result<OwnedHandle, HostProcessSpawnError> {
    let handle = unsafe { host_create_job_object(std::ptr::null(), std::ptr::null()) };
    if handle == NULL_WINDOWS_HANDLE_VALUE {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "CreateJobObjectW failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    let job = OwnedHandle(handle);
    let mut limits: HostJobExtendedLimitInformation = unsafe { std::mem::zeroed() };
    limits.basic_limit_information.limit_flags = HOST_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        host_set_information_job_object(
            job.raw(),
            HOST_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            std::ptr::from_ref(&limits).cast(),
            std::mem::size_of::<HostJobExtendedLimitInformation>() as u32,
        )
    } == 0
    {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "SetInformationJobObject(KILL_ON_JOB_CLOSE) failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    Ok(job)
}

#[cfg(windows)]
fn query_windows_job_limit_flags(job: WindowsHandle) -> Result<u32, String> {
    let mut limits: HostJobExtendedLimitInformation = unsafe { std::mem::zeroed() };
    if unsafe {
        host_query_information_job_object(
            job,
            HOST_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            (&mut limits as *mut HostJobExtendedLimitInformation).cast(),
            std::mem::size_of::<HostJobExtendedLimitInformation>() as u32,
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(format!(
            "QueryInformationJobObject(ExtendedLimitInformation) failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(limits.basic_limit_information.limit_flags)
}

#[cfg(windows)]
fn query_windows_job_active_processes(job: WindowsHandle) -> Result<u32, String> {
    let mut accounting = HostJobAccounting::default();
    if unsafe {
        host_query_information_job_object(
            job,
            1,
            (&mut accounting as *mut HostJobAccounting).cast(),
            std::mem::size_of::<HostJobAccounting>() as u32,
            std::ptr::null_mut(),
        )
    } == 0
    {
        Err(format!(
            "QueryInformationJobObject failed: {}",
            std::io::Error::last_os_error()
        ))
    } else {
        Ok(accounting.active_processes)
    }
}

#[cfg(windows)]
fn open_suspended_primary_thread(process_id: u32) -> Result<OwnedHandle, HostProcessSpawnError> {
    const TH32CS_SNAPTHREAD: u32 = 0x0000_0004;
    const ERROR_NO_MORE_FILES: i32 = 18;
    const THREAD_SUSPEND_RESUME: u32 = 0x0002;
    const THREAD_QUERY_LIMITED_INFORMATION: u32 = 0x0800;

    let snapshot = unsafe { host_create_toolhelp32_snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot == INVALID_WINDOWS_HANDLE_VALUE {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "CreateToolhelp32Snapshot failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    let snapshot = OwnedHandle(snapshot);
    let mut entry = HostThreadEntry32::default();
    if unsafe { host_thread32_first(snapshot.raw(), &mut entry) } == 0 {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "Thread32First failed: {}",
            std::io::Error::last_os_error()
        )));
    }

    let mut matching_thread = None;
    loop {
        if entry.owner_process_id == process_id {
            if matching_thread.replace(entry.thread_id).is_some() {
                return Err(HostProcessSpawnError::SpawnFailed(format!(
                    "suspended process {process_id} exposed multiple threads before adoption"
                )));
            }
        }
        entry.size = std::mem::size_of::<HostThreadEntry32>() as u32;
        if unsafe { host_thread32_next(snapshot.raw(), &mut entry) } == 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_NO_MORE_FILES) {
                return Err(HostProcessSpawnError::SpawnFailed(format!(
                    "Thread32Next failed: {error}"
                )));
            }
            break;
        }
    }

    let thread_id = matching_thread.ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed(format!(
            "suspended process {process_id} exposed no primary thread"
        ))
    })?;
    let thread = unsafe {
        host_open_thread(
            THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
            0,
            thread_id,
        )
    };
    if thread == NULL_WINDOWS_HANDLE_VALUE {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "OpenThread({thread_id}) failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    let thread = OwnedHandle(thread);
    let observed_process_id = unsafe { host_get_process_id_of_thread(thread.raw()) };
    if observed_process_id == 0 {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "GetProcessIdOfThread({thread_id}) failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    if observed_process_id != process_id {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "primary thread {thread_id} changed owner before adoption: expected process {process_id}, observed {observed_process_id}"
        )));
    }
    Ok(thread)
}

#[cfg(windows)]
fn resume_windows_primary_thread(thread: &OwnedHandle) -> Result<(), String> {
    let previous = unsafe { host_resume_thread(thread.raw()) };
    if previous == u32::MAX {
        return Err(format!(
            "ResumeThread failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    if previous != 1 {
        return Err(format!(
            "ResumeThread rejected unexpected suspension count {previous}"
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn spawn_platform_process(
    mut command: Command,
    #[cfg(test)] hooks: &HostProcessTestHooks,
) -> Result<PlatformSpawn, HostProcessSpawnError> {
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;

    const CREATE_SUSPENDED: u32 = 0x0000_0004;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    command
        .as_std_mut()
        .creation_flags(CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::BoundaryCreated);

    let boundary = HostProcessBoundary {
        job: create_windows_job()?,
        armed: true,
    };
    #[cfg(test)]
    if let Some(observer) = &hooks.empty_job_observer {
        observer(boundary.job.raw())?;
    }

    let mut child = command
        .spawn()
        .map_err(|error| HostProcessSpawnError::SpawnFailed(error.to_string()))?;
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::SpawnedSuspended);
    let leader_pid = child.id().ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed("spawned Windows child has no leader pid".to_string())
    })?;
    if leader_pid <= 1 {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "unsafe Windows leader pid {leader_pid}"
        )));
    }

    let process_handle = child.raw_handle().ok_or_else(|| {
        HostProcessSpawnError::SpawnFailed(
            "spawned Windows child has no process handle".to_string(),
        )
    })? as WindowsHandle;
    if unsafe { host_assign_process_to_job_object(boundary.job.raw(), process_handle) } == 0 {
        return Err(HostProcessSpawnError::SpawnFailed(format!(
            "AssignProcessToJobObject failed: {}",
            std::io::Error::last_os_error()
        )));
    }
    let primary_thread = open_suspended_primary_thread(leader_pid)?;
    #[cfg(test)]
    hooks.record_phase(HostProcessSpawnPhase::BoundaryAssigned);
    #[cfg(test)]
    if let Some(observer) = &hooks.spawned_observer {
        observer(&mut child, boundary.job.raw(), primary_thread.raw())?;
    }

    Ok(PlatformSpawn {
        child,
        boundary,
        primary_thread,
    })
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HostProcessSpawnPhase {
    PlatformPrepared,
    BoundaryCreated,
    #[cfg(unix)]
    SpawnedGrouped,
    #[cfg(windows)]
    SpawnedSuspended,
    BoundaryAssigned,
    StdinExtracted,
    StdoutExtracted,
    StderrExtracted,
    ActorOwned,
    #[cfg(windows)]
    Resumed,
}

#[cfg(test)]
#[derive(Clone)]
struct HostProcessTestHooks {
    phases: std::sync::Arc<std::sync::Mutex<Vec<HostProcessSpawnPhase>>>,
    #[cfg(unix)]
    spawned_observer: Option<
        std::sync::Arc<
            dyn Fn(&mut Child, i32) -> Result<(), HostProcessSpawnError> + Send + Sync + 'static,
        >,
    >,
    #[cfg(windows)]
    empty_job_observer: Option<
        std::sync::Arc<dyn Fn(isize) -> Result<(), HostProcessSpawnError> + Send + Sync + 'static>,
    >,
    #[cfg(windows)]
    spawned_observer: Option<
        std::sync::Arc<
            dyn Fn(&mut Child, isize, isize) -> Result<(), HostProcessSpawnError>
                + Send
                + Sync
                + 'static,
        >,
    >,
    #[cfg(windows)]
    resume_failure: std::sync::Arc<std::sync::Mutex<Option<String>>>,
    fail_cleanup: std::sync::Arc<std::sync::atomic::AtomicBool>,
    terminate_requests_received: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    terminate_requests_received_watch:
        std::sync::Arc<std::sync::Mutex<Option<watch::Sender<usize>>>>,
    termination_attempts: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    termination_attempt_watch: std::sync::Arc<std::sync::Mutex<Option<watch::Sender<usize>>>>,
    boundary_termination_requests: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    forced_boundary_absence_failures: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    exact_child_reaps: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    terminal_publications: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    cleanup_barrier: std::sync::Arc<TestCleanupBarrier>,
    terminal_barrier: std::sync::Arc<TestCleanupBarrier>,
}

#[cfg(test)]
impl Default for HostProcessTestHooks {
    fn default() -> Self {
        Self {
            phases: Default::default(),
            #[cfg(windows)]
            empty_job_observer: None,
            spawned_observer: None,
            #[cfg(windows)]
            resume_failure: Default::default(),
            fail_cleanup: Default::default(),
            terminate_requests_received: Default::default(),
            terminate_requests_received_watch: Default::default(),
            termination_attempts: Default::default(),
            termination_attempt_watch: Default::default(),
            boundary_termination_requests: Default::default(),
            forced_boundary_absence_failures: Default::default(),
            exact_child_reaps: Default::default(),
            terminal_publications: Default::default(),
            cleanup_barrier: Default::default(),
            terminal_barrier: Default::default(),
        }
    }
}

#[cfg(test)]
#[derive(Default)]
struct TestCleanupBarrier {
    enabled: std::sync::atomic::AtomicBool,
    reached: std::sync::Mutex<Option<watch::Sender<bool>>>,
    release: std::sync::Mutex<Option<watch::Sender<bool>>>,
}

#[cfg(test)]
fn test_observer_timeout() -> Duration {
    // Hosted macOS and Windows runners can pause well beyond the production
    // process deadlines. Only test-side observation gets the wider guard.
    if cfg!(windows) || cfg!(target_os = "macos") {
        Duration::from_secs(30)
    } else {
        Duration::from_secs(8)
    }
}

#[cfg(test)]
impl TestCleanupBarrier {
    fn arm(&self) {
        use std::sync::atomic::Ordering;
        self.enabled.store(true, Ordering::SeqCst);
        self.reached
            .lock()
            .expect("cleanup reached watch")
            .get_or_insert_with(|| watch::channel(false).0);
        self.release
            .lock()
            .expect("cleanup release watch")
            .get_or_insert_with(|| watch::channel(false).0);
    }

    async fn wait_until_reached(&self) {
        let mut reached = self
            .reached
            .lock()
            .expect("cleanup reached watch")
            .as_ref()
            .expect("cleanup barrier must be armed")
            .subscribe();
        tokio::time::timeout(test_observer_timeout(), async {
            while !*reached.borrow() {
                reached.changed().await.expect("cleanup actor rendezvous");
            }
        })
        .await
        .expect("cleanup actor rendezvous deadlock guard");
    }

    async fn pause_if_armed(&self) {
        use std::sync::atomic::Ordering;

        if !self.enabled.load(Ordering::SeqCst) {
            return;
        }

        self.reached
            .lock()
            .expect("cleanup reached watch")
            .as_ref()
            .expect("cleanup barrier must be armed")
            .send_replace(true);

        let mut release = self
            .release
            .lock()
            .expect("cleanup release watch")
            .as_ref()
            .expect("cleanup barrier must be armed")
            .subscribe();
        while !*release.borrow() {
            release.changed().await.expect("cleanup barrier release");
        }
    }

    fn release(&self) {
        self.release
            .lock()
            .expect("cleanup release watch")
            .as_ref()
            .expect("cleanup barrier must be armed")
            .send_replace(true);
    }
}

#[cfg(test)]
impl HostProcessTestHooks {
    fn record_phase(&self, phase: HostProcessSpawnPhase) {
        self.phases
            .lock()
            .expect("host process phase log")
            .push(phase);
    }

    fn phases(&self) -> Vec<HostProcessSpawnPhase> {
        self.phases.lock().expect("host process phase log").clone()
    }

    #[cfg(unix)]
    fn with_spawned_observer(
        mut self,
        observer: impl Fn(&mut Child, i32) -> Result<(), HostProcessSpawnError> + Send + Sync + 'static,
    ) -> Self {
        self.spawned_observer = Some(std::sync::Arc::new(observer));
        self
    }

    #[cfg(windows)]
    fn with_resume_failure(self, reason: impl Into<String>) -> Self {
        *self
            .resume_failure
            .lock()
            .expect("injected Windows resume failure") = Some(reason.into());
        self
    }

    #[cfg(windows)]
    fn take_resume_failure(&self) -> Option<String> {
        self.resume_failure
            .lock()
            .expect("injected Windows resume failure")
            .take()
    }

    #[cfg(windows)]
    fn with_empty_job_observer(
        mut self,
        observer: impl Fn(isize) -> Result<(), HostProcessSpawnError> + Send + Sync + 'static,
    ) -> Self {
        self.empty_job_observer = Some(std::sync::Arc::new(observer));
        self
    }

    #[cfg(windows)]
    fn with_spawned_observer(
        mut self,
        observer: impl Fn(&mut Child, isize, isize) -> Result<(), HostProcessSpawnError>
            + Send
            + Sync
            + 'static,
    ) -> Self {
        self.spawned_observer = Some(std::sync::Arc::new(observer));
        self
    }

    fn arm_cleanup_barrier(&self) {
        self.cleanup_barrier.arm();
    }

    async fn wait_cleanup_barrier(&self) {
        self.cleanup_barrier.wait_until_reached().await;
    }

    fn release_cleanup_barrier(&self) {
        self.cleanup_barrier.release();
    }

    fn arm_terminal_barrier(&self) {
        self.terminal_barrier.arm();
    }

    async fn wait_terminal_barrier(&self) {
        self.terminal_barrier.wait_until_reached().await;
    }

    fn release_terminal_barrier(&self) {
        self.terminal_barrier.release();
    }

    fn set_cleanup_failure(&self, fail: bool) {
        use std::sync::atomic::Ordering;
        self.fail_cleanup.store(fail, Ordering::SeqCst);
    }

    fn terminate_requests_received(&self) -> usize {
        use std::sync::atomic::Ordering;
        self.terminate_requests_received.load(Ordering::SeqCst)
    }

    fn terminate_requests_received_watch(&self) -> watch::Receiver<usize> {
        let mut sender = self
            .terminate_requests_received_watch
            .lock()
            .expect("terminate request received watch");
        sender
            .get_or_insert_with(|| watch::channel(self.terminate_requests_received()).0)
            .subscribe()
    }

    fn record_terminate_request_received(&self) -> usize {
        use std::sync::atomic::Ordering;

        let next = self
            .terminate_requests_received
            .fetch_add(1, Ordering::SeqCst)
            + 1;
        if let Some(sender) = self
            .terminate_requests_received_watch
            .lock()
            .expect("terminate request received watch")
            .as_ref()
        {
            sender.send_replace(next);
        }
        next
    }

    async fn wait_for_terminate_requests_received(&self, expected: usize) {
        let mut received = self.terminate_requests_received_watch();
        tokio::time::timeout(std::time::Duration::from_secs(6), async {
            while *received.borrow() < expected {
                received
                    .changed()
                    .await
                    .expect("terminate request received watch must outlive actor cleanup");
            }
        })
        .await
        .expect("terminate request received deadlock guard");
    }

    fn termination_attempts(&self) -> usize {
        use std::sync::atomic::Ordering;
        self.termination_attempts.load(Ordering::SeqCst)
    }

    fn boundary_termination_requests(&self) -> usize {
        use std::sync::atomic::Ordering;
        self.boundary_termination_requests.load(Ordering::SeqCst)
    }

    fn record_boundary_termination_request(&self) {
        use std::sync::atomic::Ordering;
        self.boundary_termination_requests
            .fetch_add(1, Ordering::SeqCst);
    }

    fn force_boundary_absence_failures(&self, count: usize) {
        use std::sync::atomic::Ordering;
        self.forced_boundary_absence_failures
            .store(count, Ordering::SeqCst);
    }

    fn take_forced_boundary_absence_failure(&self) -> bool {
        use std::sync::atomic::Ordering;
        self.forced_boundary_absence_failures
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |remaining| {
                remaining.checked_sub(1)
            })
            .is_ok()
    }

    fn termination_attempt_watch(&self) -> watch::Receiver<usize> {
        let mut sender = self
            .termination_attempt_watch
            .lock()
            .expect("termination attempt watch");
        sender
            .get_or_insert_with(|| watch::channel(self.termination_attempts()).0)
            .subscribe()
    }

    async fn wait_for_termination_attempts(&self, expected: usize) {
        tokio::time::timeout(test_observer_timeout(), async {
            while self.termination_attempts() < expected {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("termination attempt deadlock guard");
    }

    async fn before_cleanup_attempt(&self) {
        use std::sync::atomic::Ordering;

        let next = self.termination_attempts.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(sender) = self
            .termination_attempt_watch
            .lock()
            .expect("termination attempt watch")
            .as_ref()
        {
            sender.send_replace(next);
        }
        self.cleanup_barrier.pause_if_armed().await;
    }

    fn terminal_publications(&self) -> usize {
        use std::sync::atomic::Ordering;
        self.terminal_publications.load(Ordering::SeqCst)
    }

    fn exact_child_reaps(&self) -> usize {
        use std::sync::atomic::Ordering;
        self.exact_child_reaps.load(Ordering::SeqCst)
    }

    async fn reap_exact_child_for_actor(
        &self,
        child: &mut Child,
        status: &watch::Sender<HostProcessStatus>,
        owner: HostProcessOwner,
        expected_leader_pid: u32,
        timeout: std::time::Duration,
    ) -> Result<ExactChildReapProof, ExactChildReapError> {
        exact_child_reap::wait_actual(
            child,
            status,
            owner,
            expected_leader_pid,
            timeout,
            self.exact_child_reaps.as_ref(),
        )
        .await
    }

    /// Sole Terminal publication path for the future real actor under test.
    /// The pure ControlledHostProcess root-test driver publishes directly and
    /// must not increment this hook-backed real-actor observation counter.
    async fn publish_terminal_for_actor(
        &self,
        status: &watch::Sender<HostProcessStatus>,
        proof: ExactChildReapProof,
    ) -> Result<HostProcessTerminalReceipt, ExactChildReapError> {
        use std::sync::atomic::Ordering;

        validate_reap_status(status, proof.owner())?;
        self.terminal_barrier.pause_if_armed().await;
        validate_reap_status(status, proof.owner())?;
        self.terminal_publications
            .compare_exchange(0, 1, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| ExactChildReapError::AlreadyPublished {
                owner: proof.owner(),
            })?;
        publish_terminal(status, proof)
    }
}

fn validate_reap_status(
    status: &watch::Sender<HostProcessStatus>,
    expected_owner: HostProcessOwner,
) -> Result<(), ExactChildReapError> {
    let current = status.borrow().clone();
    if current.owner() != expected_owner {
        return Err(ExactChildReapError::OwnerMismatch {
            current: current.owner(),
            expected: expected_owner,
        });
    }
    if current.is_terminal() {
        return Err(ExactChildReapError::AlreadyTerminal {
            owner: expected_owner,
        });
    }
    Ok(())
}

fn classify_exact_child_wait_result(
    leader_pid: u32,
    wait_result: std::io::Result<std::process::ExitStatus>,
) -> Result<std::process::ExitStatus, ExactChildReapError> {
    wait_result.map_err(|error| ExactChildReapError::WaitFailed {
        leader_pid,
        reason: error.to_string(),
    })
}

fn publish_terminal(
    status: &watch::Sender<HostProcessStatus>,
    proof: ExactChildReapProof,
) -> Result<HostProcessTerminalReceipt, ExactChildReapError> {
    validate_reap_status(status, proof.owner())?;
    let receipt = proof.into_terminal_receipt();
    status.send_replace(HostProcessStatus::Terminal(receipt.clone()));
    Ok(receipt)
}

#[cfg(test)]
fn spawn_supervised_for_test(
    command: Command,
    owner: HostProcessOwner,
    hooks: HostProcessTestHooks,
) -> Result<UnpublishedHostProcess, HostProcessLaunchError> {
    spawn_supervised_impl(command, owner, hooks)
}

/// Shared root-migration driver. It constructs the real control/publication
/// types with a pure in-memory OS-outcome driver, so root tests exercise
/// their shutdown vocabulary without any OS child ownership or mutation.
#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static ROOT_LIFECYCLE_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    static NEXT_FAKE_LEADER_PID: AtomicU32 = AtomicU32::new(0x4000_0000);

    pub(crate) async fn serialize_root_lifecycle() -> tokio::sync::MutexGuard<'static, ()> {
        ROOT_LIFECYCLE_TEST_LOCK.lock().await
    }

    fn fake_leader_pid() -> Result<u32, String> {
        let next = NEXT_FAKE_LEADER_PID.fetch_add(1, Ordering::SeqCst);
        if next == 0 || next < 0x4000_0000 {
            return Err("controlled host exhausted fake leader pid space".to_string());
        }
        Ok(next)
    }

    pub(crate) struct ControlledHostProcess {
        owner: HostProcessOwner,
        leader_pid: u32,
        requests: mpsc::UnboundedReceiver<HostProcessRequest>,
        status: watch::Sender<HostProcessStatus>,
        termination_requests_observed: usize,
    }

    impl ControlledHostProcess {
        pub(crate) fn leader_pid(&self) -> u32 {
            self.leader_pid
        }

        pub(crate) fn status_watch(&self) -> watch::Receiver<HostProcessStatus> {
            self.status.subscribe()
        }

        pub(crate) fn termination_requests_observed(&self) -> usize {
            self.termination_requests_observed
        }

        pub(crate) fn assert_no_termination_request(&mut self) {
            match self.requests.try_recv() {
                Err(mpsc::error::TryRecvError::Empty) => {}
                Err(mpsc::error::TryRecvError::Disconnected) => {
                    panic!("root dropped real HostProcessControl unexpectedly")
                }
                Ok(HostProcessRequest::Terminate { owner, .. }) => {
                    panic!("unexpected termination request for owner {}", owner.get())
                }
                Ok(HostProcessRequest::Fence { reply }) => {
                    let _ = reply.send(());
                    panic!("unexpected actor fence request from a root lifecycle")
                }
            }
        }

        pub(crate) fn emit_unconfirmed(&self, reason: &str) -> TerminationUnconfirmed {
            let unconfirmed = TerminationUnconfirmed {
                owner: self.owner,
                reason: reason.to_string(),
            };
            self.status
                .send_replace(HostProcessStatus::TerminationUnconfirmed(
                    unconfirmed.clone(),
                ));
            unconfirmed
        }

        fn exact_terminal_receipt(&self) -> HostProcessTerminalReceipt {
            HostProcessTerminalReceipt {
                owner: self.owner,
                leader_pid: self.leader_pid,
            }
        }

        pub(crate) async fn emit_exact_terminal(&mut self) -> HostProcessTerminalReceipt {
            let receipt = self.exact_terminal_receipt();
            self.status
                .send_replace(HostProcessStatus::Terminal(receipt.clone()));
            receipt
        }

        async fn next_terminate(
            &mut self,
        ) -> (
            HostProcessOwner,
            oneshot::Sender<Result<HostProcessTerminalReceipt, HostProcessTerminationError>>,
        ) {
            loop {
                match self
                    .requests
                    .recv()
                    .await
                    .expect("root under test must retain real HostProcessControl")
                {
                    HostProcessRequest::Terminate { owner, reply } => {
                        self.termination_requests_observed += 1;
                        if owner == self.owner {
                            self.status
                                .send_replace(HostProcessStatus::Terminating { owner });
                        }
                        return (owner, reply);
                    }
                    HostProcessRequest::Fence { reply } => {
                        let _ = reply.send(());
                    }
                }
            }
        }

        pub(crate) async fn answer_unconfirmed_after_request<F>(
            &mut self,
            reason: &str,
            after_request: F,
        ) where
            F: FnOnce(),
        {
            let (owner, reply) = self.next_terminate().await;
            assert_eq!(owner, self.owner, "root requested stale-owner cleanup");
            after_request();
            let unconfirmed = TerminationUnconfirmed {
                owner,
                reason: reason.to_string(),
            };
            self.status
                .send_replace(HostProcessStatus::TerminationUnconfirmed(
                    unconfirmed.clone(),
                ));
            let _ = reply.send(Err(HostProcessTerminationError::TerminationUnconfirmed(
                unconfirmed,
            )));
        }

        pub(crate) async fn answer_unconfirmed(&mut self, reason: &str) {
            self.answer_unconfirmed_after_request(reason, || {}).await;
        }

        pub(crate) async fn answer_terminal(&mut self) -> HostProcessTerminalReceipt {
            let (owner, reply) = self.next_terminate().await;
            assert_eq!(owner, self.owner, "root requested stale-owner cleanup");
            let receipt = self.exact_terminal_receipt();
            self.status
                .send_replace(HostProcessStatus::Terminal(receipt.clone()));
            let _ = reply.send(Ok(receipt.clone()));
            receipt
        }
    }

    pub(crate) fn controlled(
        owner: HostProcessOwner,
    ) -> Result<(UnpublishedHostProcess, ControlledHostProcess), String> {
        let leader_pid = fake_leader_pid()?;
        let (requests, request_rx) = mpsc::unbounded_channel();
        let initial = HostProcessStatus::Running { owner };
        let (status, terminal) = watch::channel(initial);
        let control = HostProcessControl {
            owner,
            leader_pid,
            requests,
            terminal,
        };
        Ok((
            UnpublishedHostProcess {
                owner,
                stdio: Some(HostProcessStdio {
                    stdin: None,
                    stdout: None,
                    stderr: None,
                }),
                control,
                armed: true,
            },
            ControlledHostProcess {
                owner,
                leader_pid,
                requests: request_rx,
                status,
                termination_requests_observed: 0,
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::collections::HashMap;

    #[cfg(unix)]
    #[test]
    fn process_group_absence_probe_retries_eperm_until_esrch() {
        assert!(
            !classify_process_group_absence_probe(42, Ok(()))
                .expect("a successful zero-signal probe means the group is present")
        );
        assert!(
            !classify_process_group_absence_probe(
                42,
                Err(std::io::Error::from_raw_os_error(libc::EPERM)),
            )
            .expect("EPERM proves the process group is still present"),
            "EPERM must remain nonterminal until a later probe proves ESRCH"
        );
        assert!(
            classify_process_group_absence_probe(
                42,
                Err(std::io::Error::from_raw_os_error(libc::ESRCH)),
            )
            .expect("ESRCH is positive process-group absence evidence")
        );
        let fatal = classify_process_group_absence_probe(
            42,
            Err(std::io::Error::from_raw_os_error(libc::EINVAL)),
        )
        .expect_err("unexpected probe errors must remain fail-closed");
        assert!(fatal.contains("process-group absence probe for 42 failed"));
    }
    use std::collections::VecDeque;
    #[cfg(windows)]
    use std::os::windows::io::AsRawHandle;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[cfg(unix)]
    static UNIX_PROCESS_FIXTURE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[cfg(unix)]
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct VerifiedUnixFixture {
        leader_pid: i32,
        pgid: i32,
        descendant_pid: Option<i32>,
    }

    #[cfg(unix)]
    type SharedVerifiedUnixFixture = Arc<Mutex<Option<VerifiedUnixFixture>>>;

    #[cfg(unix)]
    struct EmergencyProcessGroupGuard {
        verified: SharedVerifiedUnixFixture,
        disarmed: bool,
    }

    #[cfg(unix)]
    trait UnixGroupOps {
        fn runner_pgid(&self) -> Result<i32, String>;
        fn probe_getpgid(&mut self, pid: i32) -> Result<UnixPgidProbe, String>;
        fn signal_group(&mut self, pgid: i32) -> Result<UnixSignalOutcome, String>;
    }

    #[cfg(unix)]
    struct RealUnixGroupOps;

    #[cfg(unix)]
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum UnixPgidProbe {
        Present(i32),
        Absent,
    }

    #[cfg(unix)]
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum UnixSignalOutcome {
        Sent,
        AlreadyAbsent,
    }

    #[cfg(unix)]
    fn classify_unix_group_signal_errno(
        pgid: i32,
        raw_os_error: Option<i32>,
    ) -> Result<UnixSignalOutcome, String> {
        match raw_os_error {
            Some(code) if code == libc::ESRCH => Ok(UnixSignalOutcome::AlreadyAbsent),
            Some(code) => Err(format!(
                "kill(-{pgid}, SIGKILL) failed with errno {code}: {}",
                std::io::Error::from_raw_os_error(code)
            )),
            None => Err(format!(
                "kill(-{pgid}, SIGKILL) failed with unknown OS error"
            )),
        }
    }

    #[cfg(unix)]
    impl UnixGroupOps for RealUnixGroupOps {
        fn runner_pgid(&self) -> Result<i32, String> {
            Ok(unsafe { libc::getpgrp() })
        }

        fn probe_getpgid(&mut self, pid: i32) -> Result<UnixPgidProbe, String> {
            probe_unix_pgid(pid)
        }

        fn signal_group(&mut self, pgid: i32) -> Result<UnixSignalOutcome, String> {
            if unsafe { libc::kill(-pgid, libc::SIGKILL) } != 0 {
                return classify_unix_group_signal_errno(
                    pgid,
                    std::io::Error::last_os_error().raw_os_error(),
                );
            }
            Ok(UnixSignalOutcome::Sent)
        }
    }

    #[cfg(unix)]
    struct ScriptedUnixGroupOps {
        runner_pgid: i32,
        probe_results: HashMap<i32, VecDeque<Result<UnixPgidProbe, String>>>,
        signal_group_result: Result<UnixSignalOutcome, String>,
        signal_calls: Vec<i32>,
    }

    #[cfg(unix)]
    impl ScriptedUnixGroupOps {
        fn new(runner_pgid: i32) -> Self {
            Self {
                runner_pgid,
                probe_results: HashMap::new(),
                signal_group_result: Ok(UnixSignalOutcome::Sent),
                signal_calls: Vec::new(),
            }
        }

        fn with_probe_results(
            mut self,
            pid: i32,
            results: Vec<Result<UnixPgidProbe, String>>,
        ) -> Self {
            self.probe_results.insert(pid, VecDeque::from(results));
            self
        }

        fn with_signal_group_result(mut self, result: Result<UnixSignalOutcome, String>) -> Self {
            self.signal_group_result = result;
            self
        }

        fn signal_calls(&self) -> &[i32] {
            &self.signal_calls
        }
    }

    #[cfg(unix)]
    impl UnixGroupOps for ScriptedUnixGroupOps {
        fn runner_pgid(&self) -> Result<i32, String> {
            Ok(self.runner_pgid)
        }

        fn probe_getpgid(&mut self, pid: i32) -> Result<UnixPgidProbe, String> {
            self.probe_results
                .get_mut(&pid)
                .and_then(VecDeque::pop_front)
                .unwrap_or_else(|| Err(format!("unexpected getpgid({pid})")))
        }

        fn signal_group(&mut self, pgid: i32) -> Result<UnixSignalOutcome, String> {
            self.signal_calls.push(pgid);
            self.signal_group_result.clone()
        }
    }

    #[cfg(unix)]
    impl EmergencyProcessGroupGuard {
        fn unarmed(verified: SharedVerifiedUnixFixture) -> Self {
            Self {
                verified,
                disarmed: false,
            }
        }

        fn record_descendant(&mut self, descendant_pid: i32) -> Result<(), String> {
            if descendant_pid <= 1 {
                return Err(format!(
                    "fixture descendant pid must be positive and nontrivial: {descendant_pid}"
                ));
            }
            let mut verified = self.verified.lock().map_err(|_| {
                "verified Unix fixture lock poisoned before descendant record".to_string()
            })?;
            let identity = verified.as_mut().ok_or_else(|| {
                "verified Unix fixture missing before descendant record".to_string()
            })?;
            let observed_pgid = match probe_unix_pgid(descendant_pid)? {
                UnixPgidProbe::Present(observed_pgid) => observed_pgid,
                UnixPgidProbe::Absent => {
                    return Err(format!(
                        "fixture descendant pid disappeared before record: {descendant_pid}"
                    ))
                }
            };
            if observed_pgid != identity.pgid {
                return Err(format!(
                    "fixture descendant escaped the verified group: pid={descendant_pid}, observed={observed_pgid}, expected={}",
                    identity.pgid
                ));
            }
            identity.descendant_pid = Some(descendant_pid);
            Ok(())
        }

        fn disarm(&mut self) {
            self.disarmed = true;
            *self.verified.lock().expect("verified fixture identity") = None;
        }
    }

    #[cfg(unix)]
    impl Drop for EmergencyProcessGroupGuard {
        fn drop(&mut self) {
            if self.disarmed {
                return;
            }
            let identity = match self.verified.lock() {
                Ok(verified) => *verified,
                Err(_) => {
                    eprintln!(
                        "EmergencyProcessGroupGuard cleanup left Unix fixture unconfirmed: verified fixture identity lock poisoned"
                    );
                    return;
                }
            };
            let Some(identity) = identity else {
                return;
            };
            let mut ops = RealUnixGroupOps;
            if let Err(error) = signal_verified_unix_fixture_group(identity, &mut ops) {
                eprintln!(
                    "EmergencyProcessGroupGuard cleanup left Unix fixture unconfirmed: {}",
                    error
                );
            }
        }
    }

    #[cfg(unix)]
    fn process_exists(pid: i32) -> bool {
        if unsafe { libc::kill(pid, 0) } == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }

    #[cfg(unix)]
    fn process_group_exists(pgid: i32) -> bool {
        if unsafe { libc::kill(-pgid, 0) } == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum ExactChildPollState {
        Running,
        Reaped,
    }

    trait ExactChildCleanupOps {
        fn poll_exact_child(&mut self) -> Result<ExactChildPollState, String>;
        fn request_kill(&mut self) -> Result<(), String>;
        fn expired(&mut self) -> Result<bool, String>;
        fn pause(&mut self) -> Result<(), String>;
    }

    fn exact_child_cleanup_for_untrusted_fixture(
        ops: &mut impl ExactChildCleanupOps,
    ) -> Result<(), String> {
        let mut cleanup_errors = Vec::new();

        match ops.poll_exact_child() {
            Ok(ExactChildPollState::Reaped) => return Ok(()),
            Ok(ExactChildPollState::Running) => {}
            Err(error) => cleanup_errors.push(format!("exact-child try_wait failed: {error}")),
        }

        if let Err(error) = ops.request_kill() {
            cleanup_errors.push(format!("exact-child start_kill failed: {error}"));
        }

        loop {
            match ops.poll_exact_child() {
                Ok(ExactChildPollState::Reaped) => return Ok(()),
                Ok(ExactChildPollState::Running) => {}
                Err(error) => {
                    cleanup_errors.push(format!("exact-child try_wait failed: {error}"));
                    return Err(cleanup_errors.join(" | "));
                }
            }

            match ops.expired() {
                Ok(true) => {
                    cleanup_errors.push(
                        "exact-child cleanup timed out before the fixture was reaped".to_string(),
                    );
                    return Err(cleanup_errors.join(" | "));
                }
                Ok(false) => {}
                Err(error) => {
                    cleanup_errors
                        .push(format!("exact-child cleanup expiry check failed: {error}"));
                    return Err(cleanup_errors.join(" | "));
                }
            }

            if let Err(error) = ops.pause() {
                cleanup_errors.push(format!("exact-child cleanup pause failed: {error}"));
                return Err(cleanup_errors.join(" | "));
            }
        }
    }

    #[cfg(unix)]
    fn unix_exact_child_cleanup_for_untrusted_fixture(child: &mut Child) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut cleanup_errors = Vec::new();
        let mut kill_attempted = false;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return Ok(()),
                Ok(None) => {}
                Err(error) => {
                    cleanup_errors.push(format!("exact-child try_wait failed: {error}"));
                    break;
                }
            }
            if !kill_attempted {
                kill_attempted = true;
                if let Err(error) = child.start_kill() {
                    cleanup_errors.push(format!("exact-child start_kill failed: {error}"));
                }
            }
            if Instant::now() >= deadline {
                cleanup_errors.push(
                    "exact-child cleanup timed out before the fixture was reaped".to_string(),
                );
                break;
            }
            std::thread::yield_now();
        }
        if cleanup_errors.is_empty() {
            Ok(())
        } else {
            Err(cleanup_errors.join(" | "))
        }
    }

    #[cfg(unix)]
    fn safe_getpgid(pid: i32) -> Result<i32, String> {
        let pgid = unsafe { libc::getpgid(pid) };
        if pgid == -1 {
            Err(format!(
                "getpgid({pid}) failed: {}",
                std::io::Error::last_os_error()
            ))
        } else {
            Ok(pgid)
        }
    }

    #[cfg(unix)]
    fn probe_unix_pgid(pid: i32) -> Result<UnixPgidProbe, String> {
        let pgid = unsafe { libc::getpgid(pid) };
        if pgid == -1 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() == Some(libc::ESRCH) {
                Ok(UnixPgidProbe::Absent)
            } else {
                Err(format!("getpgid({pid}) failed: {error}"))
            }
        } else {
            Ok(UnixPgidProbe::Present(pgid))
        }
    }

    #[cfg(unix)]
    fn fixture_contract_after_exact_child_cleanup(
        child: &mut Child,
        proof_failure: impl Into<String>,
    ) -> HostProcessSpawnError {
        fixture_contract_after_exact_child_cleanup_result(
            proof_failure,
            unix_exact_child_cleanup_for_untrusted_fixture(child),
        )
    }

    fn fixture_contract_after_exact_child_cleanup_result(
        proof_failure: impl Into<String>,
        cleanup_result: Result<(), String>,
    ) -> HostProcessSpawnError {
        let proof_failure = proof_failure.into();
        match cleanup_result {
            Ok(()) => HostProcessSpawnError::FixtureContract(proof_failure),
            Err(cleanup_error) => HostProcessSpawnError::FixtureContract(format!(
                "{proof_failure}; exact-child cleanup unconfirmed: {cleanup_error}"
            )),
        }
    }

    fn recover_poisoned_mutex_guard<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        match mutex.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    #[cfg(unix)]
    fn known_fixture_pids(identity: VerifiedUnixFixture) -> Vec<i32> {
        let mut pids = vec![identity.leader_pid];
        if let Some(descendant_pid) = identity.descendant_pid {
            if !pids.contains(&descendant_pid) {
                pids.push(descendant_pid);
            }
        }
        pids.into_iter().filter(|pid| *pid > 1).collect()
    }

    #[cfg(unix)]
    fn find_live_verified_unix_witness(
        identity: VerifiedUnixFixture,
        ops: &mut impl UnixGroupOps,
    ) -> Result<i32, String> {
        let mut witness = None;
        let mut probe_errors = Vec::new();
        for pid in known_fixture_pids(identity) {
            match ops.probe_getpgid(pid) {
                Ok(UnixPgidProbe::Present(pgid)) if pgid == identity.pgid => witness = Some(pid),
                Ok(UnixPgidProbe::Present(_)) | Ok(UnixPgidProbe::Absent) => {}
                Err(error) => probe_errors.push(error),
            }
        }
        if !probe_errors.is_empty() {
            return Err(format!(
                "recorded fixture witness probes failed: {}",
                probe_errors.join(" | ")
            ));
        }
        if let Some(witness) = witness {
            return Ok(witness);
        }
        let base = format!(
            "no live recorded fixture witness still resolves to verified pgid {}",
            identity.pgid
        );
        Err(base)
    }

    #[cfg(unix)]
    fn signal_verified_unix_fixture_group(
        identity: VerifiedUnixFixture,
        ops: &mut impl UnixGroupOps,
    ) -> Result<UnixSignalOutcome, String> {
        if identity.leader_pid <= 1 || identity.pgid <= 1 || identity.pgid != identity.leader_pid {
            return Err(format!(
                "verified fixture group is structurally invalid: leader={}, pgid={}",
                identity.leader_pid, identity.pgid
            ));
        }
        let runner_pgid = ops.runner_pgid()?;
        if identity.pgid == runner_pgid {
            return Err(format!(
                "verified fixture pgid {} collides with runner pgid {}",
                identity.pgid, runner_pgid
            ));
        }
        let witness = find_live_verified_unix_witness(identity, ops)?;
        match ops.probe_getpgid(witness)? {
            UnixPgidProbe::Present(pgid) if pgid == identity.pgid => {}
            UnixPgidProbe::Present(pgid) => {
                return Err(format!(
                    "verified fixture witness changed groups before signal: pid={witness}, expected={}, observed={pgid}",
                    identity.pgid
                ))
            }
            UnixPgidProbe::Absent => {
                return Err(format!(
                    "verified fixture witness disappeared before signal: pid={witness}, expected={}",
                    identity.pgid
                ))
            }
        }
        ops.signal_group(identity.pgid)
    }

    #[cfg(unix)]
    fn interactive_command() -> Command {
        let mut command = Command::new("/bin/sh");
        command
            .env_clear()
            .arg("-c")
            .arg(
                "printf 'leader:%s\\n' \"$$\"; IFS= read -r line; printf 'echo:%s\\n' \"$line\"; IFS= read -r _",
            )
            .arg("orion-host-process-a21b-fixture");
        command
    }

    #[cfg(unix)]
    fn term_resistant_descendant_command() -> Command {
        let mut command = Command::new("/bin/sh");
        command
            .env_clear()
            .arg("-c")
            .arg(
                "printf 'leader:%s\\n' \"$$\"; IFS= read -r command; [ \"$command\" = 'spawn-descendant' ] || exit 64; /bin/sh -c 'trap \"\" TERM; printf \"descendant:%s\\n\" \"$$\"; while :; do /bin/sleep 30; done' & wait",
            )
            .arg("orion-host-process-a21b-fixture");
        command
    }

    #[cfg(unix)]
    fn verified_fixture_hooks(verified: SharedVerifiedUnixFixture) -> HostProcessTestHooks {
        HostProcessTestHooks::default().with_spawned_observer(move |child, assigned_pgid| {
            let Some(raw_pid) = child.id() else {
                return Err(fixture_contract_after_exact_child_cleanup(
                    child,
                    "spawned fixture has no leader pid",
                ));
            };
            let leader_pid = match i32::try_from(raw_pid) {
                Ok(leader_pid) => leader_pid,
                Err(_) => {
                    return Err(fixture_contract_after_exact_child_cleanup(
                        child,
                        "spawned fixture pid does not fit pid_t",
                    ))
                }
            };
            let runner_pgid = unsafe { libc::getpgrp() };
            let actual_pgid = match safe_getpgid(leader_pid) {
                Ok(actual_pgid) => actual_pgid,
                Err(error) => {
                    return Err(fixture_contract_after_exact_child_cleanup(
                        child,
                        format!("fixture could not confirm leader pgid: {error}"),
                    ))
                }
            };
            if leader_pid <= 1
                || assigned_pgid <= 1
                || assigned_pgid == runner_pgid
                || actual_pgid != assigned_pgid
                || assigned_pgid != leader_pid
            {
                return Err(fixture_contract_after_exact_child_cleanup(
                    child,
                    format!(
                    "fixture requires a dedicated leader group: pid={leader_pid}, assigned={assigned_pgid}, actual={actual_pgid}, runner={runner_pgid}"
                    ),
                ));
            }
            let identity = VerifiedUnixFixture {
                leader_pid,
                pgid: actual_pgid,
                descendant_pid: None,
            };
            match verified.lock() {
                Ok(mut verified) => {
                    *verified = Some(identity);
                }
                Err(_) => {
                    return Err(fixture_contract_after_exact_child_cleanup(
                        child,
                        "verified fixture identity could not be published",
                    ))
                }
            }
            Ok(())
        })
    }

    #[cfg(unix)]
    fn verified_identity(verified: &SharedVerifiedUnixFixture) -> VerifiedUnixFixture {
        verified
            .lock()
            .expect("verified fixture identity")
            .expect("spawn observer must arm exact emergency cleanup before returning")
    }

    async fn fixture_line(
        lines: &mut tokio::io::Lines<BufReader<ChildStdout>>,
        label: &str,
    ) -> String {
        // A cold hosted Windows runner may spend tens of seconds starting the
        // nested PowerShell descendant before the fixture emits its first
        // line. Keep the Unix deadlock loop tight while allowing that real
        // process-creation latency without weakening the Windows proof.
        let readiness_timeout = if cfg!(windows) {
            Duration::from_secs(30)
        } else {
            Duration::from_secs(2)
        };
        tokio::time::timeout(readiness_timeout, lines.next_line())
            .await
            .expect("fixture readiness deadlock guard")
            .expect("fixture readiness read")
            .unwrap_or_else(|| panic!("fixture closed before {label}"))
    }

    #[cfg(unix)]
    fn parse_tagged_pid(line: &str, tag: &str) -> i32 {
        line.strip_prefix(tag)
            .unwrap_or_else(|| panic!("missing {tag} fixture tag: {line}"))
            .parse()
            .unwrap_or_else(|_| panic!("invalid {tag} fixture pid: {line}"))
    }

    #[cfg(windows)]
    type TestWindowsHandle = isize;

    #[cfg(windows)]
    const NULL_WINDOWS_HANDLE: TestWindowsHandle = 0;
    #[cfg(windows)]
    const WAIT_OBJECT_0: u32 = 0;
    #[cfg(windows)]
    const WAIT_TIMEOUT: u32 = 258;
    #[cfg(windows)]
    const PROCESS_TERMINATE: u32 = 0x0001;
    #[cfg(windows)]
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    #[cfg(windows)]
    const SYNCHRONIZE: u32 = 0x0010_0000;
    #[cfg(windows)]
    const DUPLICATE_SAME_ACCESS: u32 = 0x0000_0002;

    #[cfg(windows)]
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CloseHandle(handle: TestWindowsHandle) -> i32;
        fn DuplicateHandle(
            source_process: TestWindowsHandle,
            source: TestWindowsHandle,
            target_process: TestWindowsHandle,
            target: *mut TestWindowsHandle,
            desired_access: u32,
            inherit_handle: i32,
            options: u32,
        ) -> i32;
        fn GetCurrentProcess() -> TestWindowsHandle;
        fn GetProcessIdOfThread(thread: TestWindowsHandle) -> u32;
        fn OpenProcess(
            desired_access: u32,
            inherit_handle: i32,
            process_id: u32,
        ) -> TestWindowsHandle;
        fn IsProcessInJob(
            process: TestWindowsHandle,
            job: TestWindowsHandle,
            result: *mut i32,
        ) -> i32;
        fn QueryInformationJobObject(
            job: TestWindowsHandle,
            information_class: u32,
            information: *mut std::ffi::c_void,
            information_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn ResumeThread(thread: TestWindowsHandle) -> u32;
        fn SuspendThread(thread: TestWindowsHandle) -> u32;
        fn TerminateJobObject(job: TestWindowsHandle, exit_code: u32) -> i32;
        fn TerminateProcess(process: TestWindowsHandle, exit_code: u32) -> i32;
        fn WaitForSingleObject(handle: TestWindowsHandle, milliseconds: u32) -> u32;
    }

    #[cfg(windows)]
    #[repr(C)]
    #[derive(Default)]
    struct JobAccounting {
        total_user_time: i64,
        total_kernel_time: i64,
        this_period_total_user_time: i64,
        this_period_total_kernel_time: i64,
        total_page_fault_count: u32,
        total_processes: u32,
        active_processes: u32,
        total_terminated_processes: u32,
    }

    #[cfg(windows)]
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct JobProcessAccounting {
        total_processes: u32,
        active_processes: u32,
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct WindowsPrimaryThreadSuspensionReceipt {
        thread_process_id: u32,
        suspend_previous_count: u32,
        resume_previous_count: u32,
    }

    #[cfg(windows)]
    #[derive(Debug)]
    struct OwnedTestWindowsHandle(TestWindowsHandle);

    #[cfg(windows)]
    unsafe impl Send for OwnedTestWindowsHandle {}
    #[cfg(windows)]
    unsafe impl Sync for OwnedTestWindowsHandle {}

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum TestProcessHandleState {
        Live,
        Absent,
    }

    #[cfg(windows)]
    impl Drop for OwnedTestWindowsHandle {
        fn drop(&mut self) {
            if self.0 != NULL_WINDOWS_HANDLE {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    #[cfg(windows)]
    fn open_test_process(process_id: u32) -> Result<OwnedTestWindowsHandle, HostProcessSpawnError> {
        let handle = unsafe {
            OpenProcess(
                PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE,
                0,
                process_id,
            )
        };
        if handle == NULL_WINDOWS_HANDLE {
            return Err(HostProcessSpawnError::FixtureContract(format!(
                "could not open independently observed process {process_id}: {}",
                std::io::Error::last_os_error()
            )));
        }
        Ok(OwnedTestWindowsHandle(handle))
    }

    #[cfg(windows)]
    fn duplicate_test_handle(
        handle: TestWindowsHandle,
    ) -> Result<OwnedTestWindowsHandle, HostProcessSpawnError> {
        let current = unsafe { GetCurrentProcess() };
        let mut duplicate = NULL_WINDOWS_HANDLE;
        let copied = unsafe {
            DuplicateHandle(
                current,
                handle,
                current,
                &mut duplicate,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            )
        };
        if copied == 0 || duplicate == NULL_WINDOWS_HANDLE {
            return Err(HostProcessSpawnError::FixtureContract(format!(
                "could not duplicate observed handle: {}",
                std::io::Error::last_os_error()
            )));
        }
        Ok(OwnedTestWindowsHandle(duplicate))
    }

    #[cfg(windows)]
    fn process_handle_state(
        handle: &OwnedTestWindowsHandle,
    ) -> Result<TestProcessHandleState, HostProcessSpawnError> {
        match unsafe { WaitForSingleObject(handle.0, 0) } {
            WAIT_TIMEOUT => Ok(TestProcessHandleState::Live),
            WAIT_OBJECT_0 => Ok(TestProcessHandleState::Absent),
            wait_result => Err(HostProcessSpawnError::FixtureContract(format!(
                "process wait state probe failed: result={wait_result}, os_error={}",
                std::io::Error::last_os_error()
            ))),
        }
    }

    #[cfg(windows)]
    fn query_job_process_accounting(
        job: &OwnedTestWindowsHandle,
    ) -> Result<JobProcessAccounting, HostProcessSpawnError> {
        let mut accounting = JobAccounting::default();
        let queried = unsafe {
            QueryInformationJobObject(
                job.0,
                1,
                (&mut accounting as *mut JobAccounting).cast(),
                std::mem::size_of::<JobAccounting>() as u32,
                std::ptr::null_mut(),
            )
        };
        if queried == 0 {
            return Err(HostProcessSpawnError::FixtureContract(format!(
                "Job accounting query failed: {}",
                std::io::Error::last_os_error()
            )));
        }
        Ok(JobProcessAccounting {
            total_processes: accounting.total_processes,
            active_processes: accounting.active_processes,
        })
    }

    #[cfg(windows)]
    fn active_job_processes(job: &OwnedTestWindowsHandle) -> Result<u32, HostProcessSpawnError> {
        Ok(query_job_process_accounting(job)?.active_processes)
    }

    #[cfg(windows)]
    async fn wait_for_windows_observer_convergence_while_terminal_barred(
        terminal: &watch::Receiver<HostProcessStatus>,
        verified: &SharedVerifiedWindowsFixture,
    ) {
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let (parent, descendant, job_active) = {
                let identity = verified.lock().expect("verified Windows fixture");
                let identity = identity.as_ref().expect("verified Windows identity");
                let parent = process_handle_state(&identity.parent)
                    .expect("independent parent-handle state probe");
                let descendant = process_handle_state(
                    identity
                        .descendant
                        .as_ref()
                        .expect("verified Windows descendant handle"),
                )
                .expect("independent descendant-handle state probe");
                let job_active = active_job_processes(&identity.job)
                    .expect("independent Windows Job accounting probe");
                (parent, descendant, job_active)
            };

            assert_eq!(
                job_active, 0,
                "Windows Job active count rebounded after the production two-sample zero proof"
            );
            assert!(
                !terminal.borrow().is_terminal(),
                "Terminal became observable while the test publication barrier was held"
            );
            if parent == TestProcessHandleState::Absent
                && descendant == TestProcessHandleState::Absent
            {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "Windows observer state did not converge within two seconds after the production two-sample Job-zero proof while Terminal was test-withheld: expected parent=Absent, descendant=Absent, job_active=0; last observed parent={parent:?}, descendant={descendant:?}, job_active={job_active}"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    trait WindowsPrimaryThreadSuspensionOps {
        fn thread_process_id(&mut self) -> Result<u32, String>;
        fn suspend_thread(&mut self) -> Result<u32, String>;
        fn resume_thread(&mut self) -> Result<u32, String>;
    }

    fn prove_exact_primary_thread_suspension(
        ops: &mut impl WindowsPrimaryThreadSuspensionOps,
        expected_leader_pid: u32,
    ) -> Result<WindowsPrimaryThreadSuspensionReceipt, String> {
        let observed_thread_process_id = ops
            .thread_process_id()
            .map_err(|error| format!("exact primary-thread owner probe failed: {error}"))?;
        if observed_thread_process_id != expected_leader_pid {
            return Err(format!(
                "exact primary-thread owner mismatch: thread_process_id={observed_thread_process_id}, expected_leader_pid={expected_leader_pid}"
            ));
        }

        let suspend_previous_count = ops
            .suspend_thread()
            .map_err(|error| format!("exact primary-thread suspend failed: {error}"))?;

        let resume_previous_count = match ops.resume_thread() {
            Ok(resume_previous_count) => resume_previous_count,
            Err(error) => {
                return Err(format!(
                    "exact primary-thread suspension proof rejected after suspend_previous_count={suspend_previous_count}: exact primary-thread resume failed: {error}"
                ));
            }
        };

        match (suspend_previous_count, resume_previous_count) {
            (1, 2) => Ok(WindowsPrimaryThreadSuspensionReceipt {
                thread_process_id: observed_thread_process_id,
                suspend_previous_count: 1,
                resume_previous_count: 2,
            }),
            (suspend_previous_count, resume_previous_count) => Err(format!(
                "exact primary-thread suspension proof rejected: suspend_previous_count={suspend_previous_count}, resume_previous_count={resume_previous_count}"
            )),
        }
    }

    trait AssignedWindowsJobCleanupOps {
        fn terminate_job(&mut self) -> Result<(), WindowsEmergencyCleanupError>;
        fn query_job_active_count(&mut self) -> Result<u32, WindowsEmergencyCleanupError>;
        fn expired(&mut self) -> Result<bool, WindowsEmergencyCleanupError>;
        fn pause(&mut self) -> Result<(), WindowsEmergencyCleanupError>;
    }

    fn push_assigned_job_cleanup_state(
        errors: &mut Vec<String>,
        context: impl Into<String>,
        job_active_count: Option<u32>,
    ) {
        let job_label = match job_active_count {
            Some(count) => count.to_string(),
            None => "unknown".to_string(),
        };
        push_unique_error(
            errors,
            format!(
                "{} with remaining state: job_active={job_label}",
                context.into()
            ),
        );
    }

    fn cleanup_assigned_windows_job_boundary_with_ops(
        ops: &mut impl AssignedWindowsJobCleanupOps,
    ) -> Result<(), String> {
        let mut cleanup_errors = Vec::new();
        let mut contract_failure_seen = false;

        if let Err(error) = ops.terminate_job() {
            push_emergency_cleanup_error(
                &mut cleanup_errors,
                &mut contract_failure_seen,
                "assigned Job boundary terminate failed",
                error,
            );
        }

        loop {
            let job_active_count = match ops.query_job_active_count() {
                Ok(count) => Some(count),
                Err(error) => {
                    push_emergency_cleanup_error(
                        &mut cleanup_errors,
                        &mut contract_failure_seen,
                        "assigned Job active-count query failed",
                        error,
                    );
                    push_assigned_job_cleanup_state(
                        &mut cleanup_errors,
                        "assigned Job active-count query failed",
                        None,
                    );
                    return Err(cleanup_errors.join(" | "));
                }
            };

            if job_active_count == Some(0) {
                if contract_failure_seen {
                    push_assigned_job_cleanup_state(
                        &mut cleanup_errors,
                        "assigned Job cleanup retained fatal fixture-contract failure",
                        job_active_count,
                    );
                    return Err(cleanup_errors.join(" | "));
                }
                return Ok(());
            }

            match ops.expired() {
                Ok(true) => {
                    push_assigned_job_cleanup_state(
                        &mut cleanup_errors,
                        "assigned Job cleanup timed out",
                        job_active_count,
                    );
                    return Err(cleanup_errors.join(" | "));
                }
                Ok(false) => {}
                Err(error) => {
                    push_emergency_cleanup_error(
                        &mut cleanup_errors,
                        &mut contract_failure_seen,
                        "assigned Job cleanup expiry check failed",
                        error,
                    );
                    push_assigned_job_cleanup_state(
                        &mut cleanup_errors,
                        "assigned Job cleanup expiry check failed",
                        job_active_count,
                    );
                    return Err(cleanup_errors.join(" | "));
                }
            }

            if let Err(error) = ops.pause() {
                push_emergency_cleanup_error(
                    &mut cleanup_errors,
                    &mut contract_failure_seen,
                    "assigned Job cleanup pause failed",
                    error,
                );
                push_assigned_job_cleanup_state(
                    &mut cleanup_errors,
                    "assigned Job cleanup pause failed",
                    job_active_count,
                );
                return Err(cleanup_errors.join(" | "));
            }
        }
    }

    fn fixture_contract_reason(error: HostProcessSpawnError) -> String {
        match error {
            HostProcessSpawnError::FixtureContract(reason) => reason,
            other => other.to_string(),
        }
    }

    enum WindowsEmergencyCleanupError {
        Transient(String),
        Contract(String),
    }

    impl WindowsEmergencyCleanupError {
        fn transient(message: impl Into<String>) -> Self {
            Self::Transient(message.into())
        }

        fn contract(message: impl Into<String>) -> Self {
            Self::Contract(message.into())
        }

        fn is_contract(&self) -> bool {
            matches!(self, Self::Contract(_))
        }

        fn into_message(self) -> String {
            match self {
                Self::Transient(message) | Self::Contract(message) => message,
            }
        }
    }

    trait WindowsEmergencyCleanupOps {
        fn descendant_present(&self) -> bool;
        fn terminate_job(&mut self) -> Result<(), WindowsEmergencyCleanupError>;
        fn terminate_parent(&mut self) -> Result<(), WindowsEmergencyCleanupError>;
        fn terminate_descendant(&mut self) -> Result<(), WindowsEmergencyCleanupError>;
        fn probe_parent(&mut self) -> Result<TestProcessHandleState, WindowsEmergencyCleanupError>;
        fn probe_descendant(
            &mut self,
        ) -> Result<TestProcessHandleState, WindowsEmergencyCleanupError>;
        fn query_job_active_count(&mut self) -> Result<u32, WindowsEmergencyCleanupError>;
        fn expired(&mut self) -> Result<bool, WindowsEmergencyCleanupError>;
        fn pause(&mut self) -> Result<(), WindowsEmergencyCleanupError>;
    }

    fn push_unique_error(errors: &mut Vec<String>, message: String) {
        if !errors.iter().any(|existing| existing == &message) {
            errors.push(message);
        }
    }

    fn push_emergency_cleanup_error(
        errors: &mut Vec<String>,
        contract_failure_seen: &mut bool,
        prefix: &str,
        error: WindowsEmergencyCleanupError,
    ) {
        if error.is_contract() {
            *contract_failure_seen = true;
        }
        push_unique_error(errors, format!("{prefix}: {}", error.into_message()));
    }

    fn emergency_cleanup_state_snapshot(
        parent_state: Option<TestProcessHandleState>,
        descendant_state: Option<TestProcessHandleState>,
        job_active_count: Option<u32>,
    ) -> String {
        let parent_label = match parent_state {
            Some(TestProcessHandleState::Live) => "live".to_string(),
            Some(TestProcessHandleState::Absent) => "absent".to_string(),
            None => "unknown".to_string(),
        };
        let descendant_label = match descendant_state {
            Some(TestProcessHandleState::Live) => "live".to_string(),
            Some(TestProcessHandleState::Absent) => "absent".to_string(),
            None => "unknown".to_string(),
        };
        let job_label = match job_active_count {
            Some(count) => count.to_string(),
            None => "unknown".to_string(),
        };
        format!("parent={parent_label}, descendant={descendant_label}, job_active={job_label}")
    }

    fn push_emergency_cleanup_state(
        errors: &mut Vec<String>,
        context: impl Into<String>,
        parent_state: Option<TestProcessHandleState>,
        descendant_state: Option<TestProcessHandleState>,
        job_active_count: Option<u32>,
    ) {
        push_unique_error(
            errors,
            format!(
                "{} with remaining state: {}",
                context.into(),
                emergency_cleanup_state_snapshot(parent_state, descendant_state, job_active_count)
            ),
        );
    }

    fn windows_emergency_cleanup(ops: &mut impl WindowsEmergencyCleanupOps) -> Result<(), String> {
        let mut cleanup_errors = Vec::new();
        let mut contract_failure_seen = false;

        if let Err(error) = ops.terminate_job() {
            push_emergency_cleanup_error(
                &mut cleanup_errors,
                &mut contract_failure_seen,
                "emergency TerminateJobObject failed",
                error,
            );
            if let Err(error) = ops.terminate_parent() {
                push_emergency_cleanup_error(
                    &mut cleanup_errors,
                    &mut contract_failure_seen,
                    "emergency TerminateProcess(parent) failed",
                    error,
                );
            }
            if ops.descendant_present() {
                if let Err(error) = ops.terminate_descendant() {
                    push_emergency_cleanup_error(
                        &mut cleanup_errors,
                        &mut contract_failure_seen,
                        "emergency TerminateProcess(descendant) failed",
                        error,
                    );
                }
            }
        }

        loop {
            let parent_state = match ops.probe_parent() {
                Ok(state) => Some(state),
                Err(error) => {
                    push_emergency_cleanup_error(
                        &mut cleanup_errors,
                        &mut contract_failure_seen,
                        "emergency parent-state probe failed",
                        error,
                    );
                    None
                }
            };
            let descendant_state = if ops.descendant_present() {
                match ops.probe_descendant() {
                    Ok(state) => Some(state),
                    Err(error) => {
                        push_emergency_cleanup_error(
                            &mut cleanup_errors,
                            &mut contract_failure_seen,
                            "emergency descendant-state probe failed",
                            error,
                        );
                        None
                    }
                }
            } else {
                Some(TestProcessHandleState::Absent)
            };
            let job_active_count = match ops.query_job_active_count() {
                Ok(count) => Some(count),
                Err(error) => {
                    push_emergency_cleanup_error(
                        &mut cleanup_errors,
                        &mut contract_failure_seen,
                        "emergency Job active-count query failed",
                        error,
                    );
                    None
                }
            };

            if parent_state == Some(TestProcessHandleState::Absent)
                && descendant_state == Some(TestProcessHandleState::Absent)
                && job_active_count == Some(0)
            {
                if contract_failure_seen {
                    push_emergency_cleanup_state(
                        &mut cleanup_errors,
                        "emergency cleanup retained fatal fixture-contract failure",
                        parent_state,
                        descendant_state,
                        job_active_count,
                    );
                    return Err(cleanup_errors.join(" | "));
                }
                return Ok(());
            }

            match ops.expired() {
                Ok(true) => {
                    push_emergency_cleanup_state(
                        &mut cleanup_errors,
                        "emergency cleanup timed out",
                        parent_state,
                        descendant_state,
                        job_active_count,
                    );
                    return Err(cleanup_errors.join(" | "));
                }
                Ok(false) => {}
                Err(error) => {
                    push_emergency_cleanup_error(
                        &mut cleanup_errors,
                        &mut contract_failure_seen,
                        "emergency cleanup expiry check failed",
                        error,
                    );
                    push_emergency_cleanup_state(
                        &mut cleanup_errors,
                        "emergency cleanup expiry check failed",
                        parent_state,
                        descendant_state,
                        job_active_count,
                    );
                    return Err(cleanup_errors.join(" | "));
                }
            }

            if let Err(error) = ops.pause() {
                push_emergency_cleanup_error(
                    &mut cleanup_errors,
                    &mut contract_failure_seen,
                    "emergency cleanup pause failed",
                    error,
                );
                push_emergency_cleanup_state(
                    &mut cleanup_errors,
                    "emergency cleanup pause failed",
                    parent_state,
                    descendant_state,
                    job_active_count,
                );
                return Err(cleanup_errors.join(" | "));
            }
        }
    }

    #[cfg(windows)]
    struct RealWindowsExactChildCleanupOps<'a> {
        child: &'a mut Child,
        deadline: Instant,
    }

    #[cfg(windows)]
    impl ExactChildCleanupOps for RealWindowsExactChildCleanupOps<'_> {
        fn poll_exact_child(&mut self) -> Result<ExactChildPollState, String> {
            match self.child.try_wait() {
                Ok(Some(_)) => Ok(ExactChildPollState::Reaped),
                Ok(None) => Ok(ExactChildPollState::Running),
                Err(error) => Err(error.to_string()),
            }
        }

        fn request_kill(&mut self) -> Result<(), String> {
            self.child.start_kill().map_err(|error| error.to_string())
        }

        fn expired(&mut self) -> Result<bool, String> {
            Ok(Instant::now() >= self.deadline)
        }

        fn pause(&mut self) -> Result<(), String> {
            std::thread::yield_now();
            Ok(())
        }
    }

    #[cfg(windows)]
    fn reject_unverified_windows_child(
        child: &mut Child,
        reason: impl Into<String>,
    ) -> Result<(), HostProcessSpawnError> {
        let mut ops = RealWindowsExactChildCleanupOps {
            child,
            deadline: Instant::now() + Duration::from_secs(2),
        };
        Err(fixture_contract_after_exact_child_cleanup_result(
            reason,
            exact_child_cleanup_for_untrusted_fixture(&mut ops),
        ))
    }

    #[cfg(windows)]
    struct RealAssignedWindowsJobCleanupOps<'a> {
        trusted_job: &'a OwnedTestWindowsHandle,
        deadline: Instant,
    }

    #[cfg(windows)]
    impl AssignedWindowsJobCleanupOps for RealAssignedWindowsJobCleanupOps<'_> {
        fn terminate_job(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            if unsafe { TerminateJobObject(self.trusted_job.0, 1) } == 0 {
                return Err(WindowsEmergencyCleanupError::transient(
                    std::io::Error::last_os_error().to_string(),
                ));
            }
            Ok(())
        }

        fn query_job_active_count(&mut self) -> Result<u32, WindowsEmergencyCleanupError> {
            active_job_processes(self.trusted_job)
                .map_err(fixture_contract_reason)
                .map_err(WindowsEmergencyCleanupError::transient)
        }

        fn expired(&mut self) -> Result<bool, WindowsEmergencyCleanupError> {
            Ok(Instant::now() >= self.deadline)
        }

        fn pause(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            std::thread::yield_now();
            Ok(())
        }
    }

    #[cfg(windows)]
    fn fixture_contract_after_assigned_windows_boundary_cleanup_result(
        proof_failure: impl Into<String>,
        boundary_cleanup_result: Result<(), String>,
        child_cleanup_result: Result<(), String>,
    ) -> HostProcessSpawnError {
        let mut message = proof_failure.into();
        if let Err(boundary_cleanup_error) = boundary_cleanup_result {
            message.push_str("; assigned-job cleanup evidence: ");
            message.push_str(&boundary_cleanup_error);
        }
        if let Err(child_cleanup_error) = child_cleanup_result {
            message.push_str("; exact-child cleanup unconfirmed: ");
            message.push_str(&child_cleanup_error);
        }
        HostProcessSpawnError::FixtureContract(message)
    }

    #[cfg(windows)]
    fn reject_unverified_windows_child_after_assignment(
        child: &mut Child,
        trusted_job: &OwnedTestWindowsHandle,
        reason: impl Into<String>,
    ) -> Result<(), HostProcessSpawnError> {
        let mut boundary_ops = RealAssignedWindowsJobCleanupOps {
            trusted_job,
            deadline: Instant::now() + Duration::from_secs(2),
        };
        let boundary_cleanup_result =
            cleanup_assigned_windows_job_boundary_with_ops(&mut boundary_ops);
        let mut ops = RealWindowsExactChildCleanupOps {
            child,
            deadline: Instant::now() + Duration::from_secs(2),
        };
        Err(
            fixture_contract_after_assigned_windows_boundary_cleanup_result(
                reason,
                boundary_cleanup_result,
                exact_child_cleanup_for_untrusted_fixture(&mut ops),
            ),
        )
    }

    #[cfg(windows)]
    struct RealWindowsPrimaryThreadSuspensionOps<'a> {
        thread: &'a OwnedTestWindowsHandle,
    }

    #[cfg(windows)]
    impl WindowsPrimaryThreadSuspensionOps for RealWindowsPrimaryThreadSuspensionOps<'_> {
        fn thread_process_id(&mut self) -> Result<u32, String> {
            let process_id = unsafe { GetProcessIdOfThread(self.thread.0) };
            if process_id == 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(process_id)
        }

        fn suspend_thread(&mut self) -> Result<u32, String> {
            let suspend_previous_count = unsafe { SuspendThread(self.thread.0) };
            if suspend_previous_count == u32::MAX {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(suspend_previous_count)
        }

        fn resume_thread(&mut self) -> Result<u32, String> {
            let resume_previous_count = unsafe { ResumeThread(self.thread.0) };
            if resume_previous_count == u32::MAX {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(resume_previous_count)
        }
    }

    #[cfg(windows)]
    struct RealWindowsEmergencyCleanupOps<'a> {
        identity: &'a VerifiedWindowsFixture,
        deadline: Instant,
    }

    #[cfg(windows)]
    impl WindowsEmergencyCleanupOps for RealWindowsEmergencyCleanupOps<'_> {
        fn descendant_present(&self) -> bool {
            self.identity.descendant.is_some()
        }

        fn terminate_job(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            if unsafe { TerminateJobObject(self.identity.job.0, 1) } == 0 {
                return Err(WindowsEmergencyCleanupError::transient(
                    std::io::Error::last_os_error().to_string(),
                ));
            }
            Ok(())
        }

        fn terminate_parent(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            if unsafe { TerminateProcess(self.identity.parent.0, 1) } == 0 {
                return Err(WindowsEmergencyCleanupError::transient(
                    std::io::Error::last_os_error().to_string(),
                ));
            }
            Ok(())
        }

        fn terminate_descendant(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            let descendant = self.identity.descendant.as_ref().ok_or_else(|| {
                WindowsEmergencyCleanupError::transient("descendant handle missing")
            })?;
            if unsafe { TerminateProcess(descendant.0, 1) } == 0 {
                return Err(WindowsEmergencyCleanupError::transient(
                    std::io::Error::last_os_error().to_string(),
                ));
            }
            Ok(())
        }

        fn probe_parent(&mut self) -> Result<TestProcessHandleState, WindowsEmergencyCleanupError> {
            process_handle_state(&self.identity.parent)
                .map_err(fixture_contract_reason)
                .map_err(WindowsEmergencyCleanupError::transient)
        }

        fn probe_descendant(
            &mut self,
        ) -> Result<TestProcessHandleState, WindowsEmergencyCleanupError> {
            let descendant = self.identity.descendant.as_ref().ok_or_else(|| {
                WindowsEmergencyCleanupError::transient("descendant handle missing")
            })?;
            process_handle_state(descendant)
                .map_err(fixture_contract_reason)
                .map_err(WindowsEmergencyCleanupError::transient)
        }

        fn query_job_active_count(&mut self) -> Result<u32, WindowsEmergencyCleanupError> {
            active_job_processes(&self.identity.job)
                .map_err(fixture_contract_reason)
                .map_err(WindowsEmergencyCleanupError::transient)
        }

        fn expired(&mut self) -> Result<bool, WindowsEmergencyCleanupError> {
            Ok(Instant::now() >= self.deadline)
        }

        fn pause(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            std::thread::yield_now();
            Ok(())
        }
    }

    #[derive(Default)]
    struct ScriptedExactChildCleanupOps {
        poll_results: VecDeque<Result<ExactChildPollState, String>>,
        kill_results: VecDeque<Result<(), String>>,
        expired_results: VecDeque<Result<bool, String>>,
        pause_results: VecDeque<Result<(), String>>,
        calls: Vec<&'static str>,
    }

    impl ScriptedExactChildCleanupOps {
        fn with_poll_results(
            mut self,
            results: impl IntoIterator<Item = Result<ExactChildPollState, String>>,
        ) -> Self {
            self.poll_results = results.into_iter().collect();
            self
        }

        fn with_kill_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.kill_results = results.into_iter().collect();
            self
        }

        fn with_expired_results(
            mut self,
            results: impl IntoIterator<Item = Result<bool, String>>,
        ) -> Self {
            self.expired_results = results.into_iter().collect();
            self
        }

        fn with_pause_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.pause_results = results.into_iter().collect();
            self
        }

        fn calls(&self) -> &[&'static str] {
            &self.calls
        }
    }

    impl ExactChildCleanupOps for ScriptedExactChildCleanupOps {
        fn poll_exact_child(&mut self) -> Result<ExactChildPollState, String> {
            self.calls.push("poll");
            self.poll_results
                .pop_front()
                .unwrap_or_else(|| Err("script exhausted for poll_exact_child".to_string()))
        }

        fn request_kill(&mut self) -> Result<(), String> {
            self.calls.push("kill");
            self.kill_results
                .pop_front()
                .unwrap_or_else(|| Err("script exhausted for request_kill".to_string()))
        }

        fn expired(&mut self) -> Result<bool, String> {
            self.calls.push("expired");
            self.expired_results
                .pop_front()
                .unwrap_or_else(|| Err("script exhausted for expired".to_string()))
        }

        fn pause(&mut self) -> Result<(), String> {
            self.calls.push("pause");
            self.pause_results
                .pop_front()
                .unwrap_or_else(|| Err("script exhausted for pause".to_string()))
        }
    }

    #[derive(Default)]
    struct ScriptedWindowsPrimaryThreadSuspensionOps {
        thread_process_id_results: VecDeque<Result<u32, String>>,
        suspend_results: VecDeque<Result<u32, String>>,
        resume_results: VecDeque<Result<u32, String>>,
        calls: Vec<&'static str>,
    }

    impl ScriptedWindowsPrimaryThreadSuspensionOps {
        fn with_thread_process_id_results(
            mut self,
            results: impl IntoIterator<Item = Result<u32, String>>,
        ) -> Self {
            self.thread_process_id_results = results.into_iter().collect();
            self
        }

        fn with_suspend_results(
            mut self,
            results: impl IntoIterator<Item = Result<u32, String>>,
        ) -> Self {
            self.suspend_results = results.into_iter().collect();
            self
        }

        fn with_resume_results(
            mut self,
            results: impl IntoIterator<Item = Result<u32, String>>,
        ) -> Self {
            self.resume_results = results.into_iter().collect();
            self
        }

        fn calls(&self) -> &[&'static str] {
            &self.calls
        }
    }

    impl WindowsPrimaryThreadSuspensionOps for ScriptedWindowsPrimaryThreadSuspensionOps {
        fn thread_process_id(&mut self) -> Result<u32, String> {
            self.calls.push("thread_process_id");
            self.thread_process_id_results
                .pop_front()
                .unwrap_or_else(|| Err("script exhausted for thread_process_id".to_string()))
        }

        fn suspend_thread(&mut self) -> Result<u32, String> {
            self.calls.push("suspend_thread");
            self.suspend_results
                .pop_front()
                .unwrap_or_else(|| Err("script exhausted for suspend_thread".to_string()))
        }

        fn resume_thread(&mut self) -> Result<u32, String> {
            self.calls.push("resume_thread");
            self.resume_results
                .pop_front()
                .unwrap_or_else(|| Err("script exhausted for resume_thread".to_string()))
        }
    }

    #[derive(Default)]
    struct ScriptedAssignedWindowsJobCleanupOps {
        terminate_job_results: VecDeque<Result<(), String>>,
        job_count_results: VecDeque<Result<u32, String>>,
        expired_results: VecDeque<Result<bool, String>>,
        pause_results: VecDeque<Result<(), String>>,
        calls: Vec<&'static str>,
    }

    impl ScriptedAssignedWindowsJobCleanupOps {
        fn with_terminate_job_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.terminate_job_results = results.into_iter().collect();
            self
        }

        fn with_job_count_results(
            mut self,
            results: impl IntoIterator<Item = Result<u32, String>>,
        ) -> Self {
            self.job_count_results = results.into_iter().collect();
            self
        }

        fn with_expired_results(
            mut self,
            results: impl IntoIterator<Item = Result<bool, String>>,
        ) -> Self {
            self.expired_results = results.into_iter().collect();
            self
        }

        fn with_pause_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.pause_results = results.into_iter().collect();
            self
        }

        fn calls(&self) -> &[&'static str] {
            &self.calls
        }
    }

    impl AssignedWindowsJobCleanupOps for ScriptedAssignedWindowsJobCleanupOps {
        fn terminate_job(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            self.calls.push("terminate_job");
            match self.terminate_job_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for terminate_job",
                )),
            }
        }

        fn query_job_active_count(&mut self) -> Result<u32, WindowsEmergencyCleanupError> {
            self.calls.push("query_job_active_count");
            match self.job_count_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for query_job_active_count",
                )),
            }
        }

        fn expired(&mut self) -> Result<bool, WindowsEmergencyCleanupError> {
            self.calls.push("expired");
            match self.expired_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for expired",
                )),
            }
        }

        fn pause(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            self.calls.push("pause");
            match self.pause_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for pause",
                )),
            }
        }
    }

    #[derive(Default)]
    struct ScriptedWindowsEmergencyCleanupOps {
        descendant_present: bool,
        terminate_job_results: VecDeque<Result<(), String>>,
        terminate_parent_results: VecDeque<Result<(), String>>,
        terminate_descendant_results: VecDeque<Result<(), String>>,
        parent_probe_results: VecDeque<Result<TestProcessHandleState, String>>,
        descendant_probe_results: VecDeque<Result<TestProcessHandleState, String>>,
        job_count_results: VecDeque<Result<u32, String>>,
        expired_results: VecDeque<Result<bool, String>>,
        pause_results: VecDeque<Result<(), String>>,
        calls: Vec<&'static str>,
    }

    impl ScriptedWindowsEmergencyCleanupOps {
        fn with_descendant_present(mut self, descendant_present: bool) -> Self {
            self.descendant_present = descendant_present;
            self
        }

        fn with_terminate_job_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.terminate_job_results = results.into_iter().collect();
            self
        }

        fn with_terminate_parent_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.terminate_parent_results = results.into_iter().collect();
            self
        }

        fn with_terminate_descendant_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.terminate_descendant_results = results.into_iter().collect();
            self
        }

        fn with_parent_probe_results(
            mut self,
            results: impl IntoIterator<Item = Result<TestProcessHandleState, String>>,
        ) -> Self {
            self.parent_probe_results = results.into_iter().collect();
            self
        }

        fn with_descendant_probe_results(
            mut self,
            results: impl IntoIterator<Item = Result<TestProcessHandleState, String>>,
        ) -> Self {
            self.descendant_probe_results = results.into_iter().collect();
            self
        }

        fn with_job_count_results(
            mut self,
            results: impl IntoIterator<Item = Result<u32, String>>,
        ) -> Self {
            self.job_count_results = results.into_iter().collect();
            self
        }

        fn with_expired_results(
            mut self,
            results: impl IntoIterator<Item = Result<bool, String>>,
        ) -> Self {
            self.expired_results = results.into_iter().collect();
            self
        }

        fn with_pause_results(
            mut self,
            results: impl IntoIterator<Item = Result<(), String>>,
        ) -> Self {
            self.pause_results = results.into_iter().collect();
            self
        }

        fn calls(&self) -> &[&'static str] {
            &self.calls
        }
    }

    impl WindowsEmergencyCleanupOps for ScriptedWindowsEmergencyCleanupOps {
        fn descendant_present(&self) -> bool {
            self.descendant_present
        }

        fn terminate_job(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            self.calls.push("terminate_job");
            match self.terminate_job_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for terminate_job",
                )),
            }
        }

        fn terminate_parent(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            self.calls.push("terminate_parent");
            match self.terminate_parent_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for terminate_parent",
                )),
            }
        }

        fn terminate_descendant(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            self.calls.push("terminate_descendant");
            match self.terminate_descendant_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for terminate_descendant",
                )),
            }
        }

        fn probe_parent(&mut self) -> Result<TestProcessHandleState, WindowsEmergencyCleanupError> {
            self.calls.push("probe_parent");
            match self.parent_probe_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for probe_parent",
                )),
            }
        }

        fn probe_descendant(
            &mut self,
        ) -> Result<TestProcessHandleState, WindowsEmergencyCleanupError> {
            self.calls.push("probe_descendant");
            match self.descendant_probe_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for probe_descendant",
                )),
            }
        }

        fn query_job_active_count(&mut self) -> Result<u32, WindowsEmergencyCleanupError> {
            self.calls.push("query_job_active_count");
            match self.job_count_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for query_job_active_count",
                )),
            }
        }

        fn expired(&mut self) -> Result<bool, WindowsEmergencyCleanupError> {
            self.calls.push("expired");
            match self.expired_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for expired",
                )),
            }
        }

        fn pause(&mut self) -> Result<(), WindowsEmergencyCleanupError> {
            self.calls.push("pause");
            match self.pause_results.pop_front() {
                Some(result) => result.map_err(WindowsEmergencyCleanupError::transient),
                None => Err(WindowsEmergencyCleanupError::contract(
                    "script exhausted for pause",
                )),
            }
        }
    }

    #[cfg(windows)]
    struct VerifiedWindowsFixture {
        leader_pid: u32,
        parent: OwnedTestWindowsHandle,
        descendant: Option<OwnedTestWindowsHandle>,
        job: OwnedTestWindowsHandle,
        primary_thread_suspension_receipt: WindowsPrimaryThreadSuspensionReceipt,
    }

    #[cfg(windows)]
    struct ObservedEmptyWindowsJob {
        raw_job: TestWindowsHandle,
        job: OwnedTestWindowsHandle,
    }

    #[cfg(windows)]
    type SharedVerifiedWindowsFixture = Arc<Mutex<Option<VerifiedWindowsFixture>>>;

    #[cfg(windows)]
    struct EmergencyWindowsJobGuard {
        verified: SharedVerifiedWindowsFixture,
        disarmed: bool,
    }

    #[cfg(windows)]
    impl EmergencyWindowsJobGuard {
        fn armed(verified: SharedVerifiedWindowsFixture) -> Self {
            Self {
                verified,
                disarmed: false,
            }
        }

        fn disarm(&mut self) {
            let mut verified = recover_poisoned_mutex_guard(&self.verified);
            *verified = None;
            self.disarmed = true;
        }
    }

    #[cfg(windows)]
    impl Drop for EmergencyWindowsJobGuard {
        fn drop(&mut self) {
            if self.disarmed {
                return;
            }
            let mut verified = recover_poisoned_mutex_guard(&self.verified);
            let Some(identity) = verified.as_mut() else {
                return;
            };
            let mut ops = RealWindowsEmergencyCleanupOps {
                identity,
                deadline: Instant::now() + Duration::from_secs(2),
            };
            if let Err(error) = windows_emergency_cleanup(&mut ops) {
                let mut stderr = std::io::stderr().lock();
                let _ = std::io::Write::write_all(
                    &mut stderr,
                    b"EmergencyWindowsJobGuard cleanup left Windows fixture unconfirmed: ",
                );
                let _ = std::io::Write::write_all(&mut stderr, error.as_bytes());
                let _ = std::io::Write::write_all(&mut stderr, b"\n");
            }
        }
    }

    #[cfg(windows)]
    fn windows_tree_command() -> Command {
        let mut command = Command::new("powershell.exe");
        command.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$child = Start-Process powershell.exe -ArgumentList '-NoProfile','-NonInteractive','-Command','while ($true) { Start-Sleep -Seconds 30 }' -PassThru -NoNewWindow; Write-Output \"leader:$PID\"; Write-Output \"descendant:$($child.Id)\"; $line = [Console]::In.ReadLine(); Write-Output \"echo:$line\"; Wait-Process -Id $child.Id",
        ]);
        command
    }

    #[cfg(windows)]
    fn parse_windows_pid(line: &str, tag: &str) -> u32 {
        line.strip_prefix(tag)
            .unwrap_or_else(|| panic!("missing {tag} fixture tag: {line}"))
            .parse()
            .unwrap_or_else(|_| panic!("invalid {tag} fixture pid: {line}"))
    }

    #[cfg(unix)]
    fn short_lived_exact_reap_command() -> Command {
        let mut command = Command::new("/bin/sh");
        command
            .env_clear()
            .arg("-c")
            .arg("exit 7")
            .arg("orion-exact-child-reap-short")
            .kill_on_drop(true);
        command
    }

    #[cfg(windows)]
    fn short_lived_exact_reap_command() -> Command {
        let mut command = Command::new("cmd.exe");
        command
            .args(["/D", "/S", "/C", "exit /b 7"])
            .kill_on_drop(true);
        command
    }

    #[cfg(unix)]
    fn long_lived_exact_reap_command() -> Command {
        let mut command = Command::new("/bin/sleep");
        command.env_clear().arg("30").kill_on_drop(true);
        command
    }

    #[cfg(windows)]
    fn long_lived_exact_reap_command() -> Command {
        let mut command = Command::new("powershell.exe");
        command
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 30",
            ])
            .kill_on_drop(true);
        command
    }

    async fn cleanup_exact_reap_test_child(child: &mut Child) {
        if child.id().is_none() {
            return;
        }
        if let Err(kill_error) = child.start_kill() {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => panic!("exact-reap fixture kill failed while child remained live: {kill_error}"),
                Err(wait_error) => panic!(
                    "exact-reap fixture kill failed: {kill_error}; exact wait probe failed: {wait_error}"
                ),
            }
        }
        tokio::time::timeout(Duration::from_secs(2), child.wait())
            .await
            .expect("exact-reap fixture cleanup exceeded its two-second deadline")
            .expect("exact-reap fixture wait failed after start_kill");
        assert!(
            child.id().is_none(),
            "exact-reap fixture cleanup must consume the exact Child PID"
        );
    }

    async fn wait_for_terminal(
        terminal: &mut watch::Receiver<HostProcessStatus>,
    ) -> HostProcessTerminalReceipt {
        tokio::time::timeout(test_observer_timeout(), async {
            loop {
                if let HostProcessStatus::Terminal(receipt) = terminal.borrow().clone() {
                    return receipt;
                }
                terminal
                    .changed()
                    .await
                    .expect("terminal watch must outlive actor cleanup");
            }
        })
        .await
        .expect("terminal receipt deadlock guard")
    }

    async fn wait_for_termination_unconfirmed(
        terminal: &mut watch::Receiver<HostProcessStatus>,
    ) -> TerminationUnconfirmed {
        loop {
            if let HostProcessStatus::TerminationUnconfirmed(unconfirmed) = terminal.borrow().clone()
            {
                return unconfirmed;
            }
            terminal
                .changed()
                .await
                .expect("terminal watch must outlive unconfirmed cleanup");
        }
    }

    #[cfg(unix)]
    async fn assert_terminal_publication_waits_for_unix_tree_absence(
        hooks: &HostProcessTestHooks,
        terminal: &watch::Receiver<HostProcessStatus>,
        identity: VerifiedUnixFixture,
        descendant_pid: Option<i32>,
    ) {
        hooks.wait_terminal_barrier().await;
        assert!(
            !terminal.borrow().is_terminal(),
            "Terminal became observable before the actor's pre-publication boundary"
        );
        assert_eq!(
            hooks.exact_child_reaps(),
            1,
            "pre-publication boundary requires one successful wait of the exact leader"
        );
        assert!(
            !process_exists(identity.leader_pid),
            "pre-publication barrier was reached while the exact leader was live"
        );
        assert!(
            !process_group_exists(identity.pgid),
            "pre-publication barrier was reached while the exact group existed"
        );
        if let Some(descendant_pid) = descendant_pid {
            assert!(
                !process_exists(descendant_pid),
                "pre-publication barrier was reached while the exact descendant was live"
            );
        }
        hooks.release_terminal_barrier();
    }

    #[cfg(unix)]
    fn assert_first_terminal_is_exact_and_absent(
        hooks: &HostProcessTestHooks,
        receipt: &HostProcessTerminalReceipt,
        owner: HostProcessOwner,
        identity: VerifiedUnixFixture,
        descendant_pid: Option<i32>,
    ) {
        assert_eq!(
            hooks.terminal_publications(),
            1,
            "first Terminal receipt must be the only published Terminal observation"
        );
        assert_eq!(
            hooks.exact_child_reaps(),
            1,
            "first Terminal receipt requires exactly one successful exact-child reap"
        );
        assert_eq!(receipt.owner(), owner);
        assert_eq!(receipt.leader_pid(), identity.leader_pid as u32);
        assert!(
            !process_exists(identity.leader_pid),
            "first Terminal was visible while the independently recorded leader was live"
        );
        assert!(
            !process_group_exists(identity.pgid),
            "first Terminal was visible while the independently recorded process group existed"
        );
        if let Some(descendant_pid) = descendant_pid {
            assert!(
                !process_exists(descendant_pid),
                "first Terminal was visible while the fixture descendant was live"
            );
        }
    }

    #[test]
    fn owner_rejects_zero_and_preserves_positive_identity() {
        assert_eq!(HostProcessOwner::new(0), Err(InvalidHostProcessOwner));
        let owner = HostProcessOwner::new(41).expect("positive owner");
        let copied = owner;
        assert_eq!(owner.get(), 41);
        assert_eq!(copied, owner);
    }

    #[test]
    fn termination_unconfirmed_is_typed_and_nonterminal() {
        let owner = HostProcessOwner::new(42).unwrap();
        let state = HostProcessStatus::TerminationUnconfirmed(TerminationUnconfirmed {
            owner,
            reason: "injected boundary failure".to_string(),
        });
        assert!(!state.is_terminal());
        assert_eq!(state.owner(), owner);
    }

    #[test]
    fn controlled_assigns_independent_fake_leader_ids_for_large_owners() {
        let max_owner = HostProcessOwner::new(u64::MAX).unwrap();
        let other_owner = HostProcessOwner::new(44).unwrap();
        let (max_unpublished, max_driver) = test_support::controlled(max_owner).unwrap();
        let (other_unpublished, other_driver) = test_support::controlled(other_owner).unwrap();

        assert_eq!(max_unpublished.owner(), max_owner);
        assert_eq!(max_unpublished.control().owner(), max_owner);
        assert_eq!(other_unpublished.owner(), other_owner);
        assert_eq!(other_unpublished.control().owner(), other_owner);

        let max_pid = max_driver.leader_pid();
        let other_pid = other_driver.leader_pid();
        assert_ne!(u64::from(max_pid), max_owner.get());
        assert_ne!(u64::from(other_pid), other_owner.get());
        assert_ne!(max_pid, other_pid);
        assert_eq!(max_unpublished.control().leader_pid(), max_pid);
        assert_eq!(other_unpublished.control().leader_pid(), other_pid);
    }

    #[cfg(unix)]
    #[test]
    fn unix_cleanup_rejects_runner_group_without_signaling() {
        let identity = VerifiedUnixFixture {
            leader_pid: 41,
            pgid: 41,
            descendant_pid: Some(42),
        };
        let mut ops = ScriptedUnixGroupOps::new(41);
        let error = signal_verified_unix_fixture_group(identity, &mut ops).unwrap_err();
        assert!(error.contains("collides with runner"));
        assert!(ops.signal_calls().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn unix_cleanup_surfaces_non_esrch_probe_error_without_signaling() {
        let identity = VerifiedUnixFixture {
            leader_pid: 51,
            pgid: 51,
            descendant_pid: Some(52),
        };
        let mut ops = ScriptedUnixGroupOps::new(9)
            .with_probe_results(51, vec![Err("permission denied".to_string())])
            .with_probe_results(52, vec![Ok(UnixPgidProbe::Present(77))]);
        let error = signal_verified_unix_fixture_group(identity, &mut ops).unwrap_err();
        assert!(error.contains("recorded fixture witness probes failed: permission denied"));
        assert!(ops.signal_calls().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn unix_cleanup_prefers_leader_probe_error_over_later_valid_descendant() {
        let identity = VerifiedUnixFixture {
            leader_pid: 53,
            pgid: 53,
            descendant_pid: Some(54),
        };
        let mut ops = ScriptedUnixGroupOps::new(9)
            .with_probe_results(53, vec![Err("operation not permitted".to_string())])
            .with_probe_results(
                54,
                vec![
                    Ok(UnixPgidProbe::Present(53)),
                    Ok(UnixPgidProbe::Present(53)),
                ],
            );
        let error = signal_verified_unix_fixture_group(identity, &mut ops).unwrap_err();
        assert!(error.contains("recorded fixture witness probes failed: operation not permitted"));
        assert!(ops.signal_calls().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn unix_cleanup_leader_absent_but_recorded_descendant_live_authorizes_one_signal() {
        let identity = VerifiedUnixFixture {
            leader_pid: 61,
            pgid: 61,
            descendant_pid: Some(62),
        };
        let mut ops = ScriptedUnixGroupOps::new(9)
            .with_probe_results(61, vec![Ok(UnixPgidProbe::Absent)])
            .with_probe_results(
                62,
                vec![
                    Ok(UnixPgidProbe::Present(61)),
                    Ok(UnixPgidProbe::Present(61)),
                ],
            );
        let result = signal_verified_unix_fixture_group(identity, &mut ops);
        assert_eq!(result, Ok(UnixSignalOutcome::Sent));
        assert_eq!(ops.signal_calls(), &[61]);
    }

    #[cfg(unix)]
    #[test]
    fn unix_cleanup_rechecks_witness_membership_before_signaling() {
        let identity = VerifiedUnixFixture {
            leader_pid: 61,
            pgid: 61,
            descendant_pid: None,
        };
        let mut ops = ScriptedUnixGroupOps::new(9).with_probe_results(
            61,
            vec![
                Ok(UnixPgidProbe::Present(61)),
                Ok(UnixPgidProbe::Present(99)),
            ],
        );
        let error = signal_verified_unix_fixture_group(identity, &mut ops).unwrap_err();
        assert!(error.contains("changed groups before signal"));
        assert!(ops.signal_calls().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn unix_cleanup_signal_esrch_is_treated_as_already_absent() {
        let result = classify_unix_group_signal_errno(71, Some(libc::ESRCH));
        assert_eq!(result, Ok(UnixSignalOutcome::AlreadyAbsent));
    }

    #[test]
    fn exact_child_cleanup_returns_immediately_when_already_reaped() {
        let mut ops = ScriptedExactChildCleanupOps::default()
            .with_poll_results([Ok(ExactChildPollState::Reaped)]);

        let result = exact_child_cleanup_for_untrusted_fixture(&mut ops);

        assert_eq!(result, Ok(()));
        assert_eq!(ops.calls(), &["poll"]);
    }

    #[test]
    fn exact_child_cleanup_confirms_reaping_even_after_kill_error() {
        let mut ops = ScriptedExactChildCleanupOps::default()
            .with_poll_results([
                Ok(ExactChildPollState::Running),
                Ok(ExactChildPollState::Reaped),
            ])
            .with_kill_results([Err("kill denied".to_string())]);

        let result = exact_child_cleanup_for_untrusted_fixture(&mut ops);

        assert_eq!(result, Ok(()));
        assert_eq!(ops.calls(), &["poll", "kill", "poll"]);
    }

    #[test]
    fn exact_child_cleanup_surfaces_kill_and_wait_errors_together() {
        let mut ops = ScriptedExactChildCleanupOps::default()
            .with_poll_results([
                Ok(ExactChildPollState::Running),
                Err("wait failed".to_string()),
            ])
            .with_kill_results([Err("kill denied".to_string())]);

        let error = exact_child_cleanup_for_untrusted_fixture(&mut ops).unwrap_err();

        assert!(error.contains("exact-child start_kill failed: kill denied"));
        assert!(error.contains("exact-child try_wait failed: wait failed"));
        assert_eq!(ops.calls(), &["poll", "kill", "poll"]);
    }

    #[test]
    fn exact_child_cleanup_preserves_initial_probe_error_before_later_failure() {
        let mut ops = ScriptedExactChildCleanupOps::default()
            .with_poll_results([
                Err("initial probe failed".to_string()),
                Err("wait failed".to_string()),
            ])
            .with_kill_results([Err("kill denied".to_string())]);

        let error = exact_child_cleanup_for_untrusted_fixture(&mut ops).unwrap_err();

        assert!(error.contains("exact-child try_wait failed: initial probe failed"));
        assert!(error.contains("exact-child start_kill failed: kill denied"));
        assert!(error.contains("exact-child try_wait failed: wait failed"));
        assert_eq!(ops.calls(), &["poll", "kill", "poll"]);
    }

    #[test]
    fn exact_child_cleanup_surfaces_kill_error_and_timeout() {
        let mut ops = ScriptedExactChildCleanupOps::default()
            .with_poll_results([
                Ok(ExactChildPollState::Running),
                Ok(ExactChildPollState::Running),
                Ok(ExactChildPollState::Running),
            ])
            .with_kill_results([Err("kill denied".to_string())])
            .with_expired_results([Ok(false), Ok(true)])
            .with_pause_results([Ok(())]);

        let error = exact_child_cleanup_for_untrusted_fixture(&mut ops).unwrap_err();

        assert!(error.contains("exact-child start_kill failed: kill denied"));
        assert!(error.contains("exact-child cleanup timed out before the fixture was reaped"));
        assert_eq!(
            ops.calls(),
            &["poll", "kill", "poll", "expired", "pause", "poll", "expired"]
        );
    }

    #[test]
    fn exact_child_cleanup_script_exhaustion_errors_instead_of_succeeding() {
        let mut ops = ScriptedExactChildCleanupOps::default()
            .with_poll_results([
                Ok(ExactChildPollState::Running),
                Ok(ExactChildPollState::Running),
            ])
            .with_kill_results([Ok(())])
            .with_expired_results([Ok(false)]);

        let error = exact_child_cleanup_for_untrusted_fixture(&mut ops).unwrap_err();

        assert!(error.contains("exact-child cleanup pause failed: script exhausted for pause"));
        assert_eq!(ops.calls(), &["poll", "kill", "poll", "expired", "pause"]);
    }

    #[test]
    fn fixture_contract_cleanup_result_keeps_only_original_proof_on_confirmed_cleanup() {
        let error = fixture_contract_after_exact_child_cleanup_result("proof failed", Ok(()));

        assert_eq!(
            error,
            HostProcessSpawnError::FixtureContract("proof failed".to_string())
        );
    }

    #[test]
    fn fixture_contract_cleanup_result_appends_unconfirmed_cleanup_details() {
        let error = fixture_contract_after_exact_child_cleanup_result(
            "proof failed",
            Err("cleanup timed out".to_string()),
        );

        let HostProcessSpawnError::FixtureContract(message) = error else {
            panic!("expected fixture contract error");
        };
        assert!(message.contains("proof failed"));
        assert!(message.contains("exact-child cleanup unconfirmed"));
        assert!(message.contains("cleanup timed out"));
    }

    #[test]
    fn exact_primary_thread_suspension_proof_accepts_balanced_one_to_two_counts() {
        let mut ops = ScriptedWindowsPrimaryThreadSuspensionOps::default()
            .with_thread_process_id_results([Ok(41)])
            .with_suspend_results([Ok(1)])
            .with_resume_results([Ok(2)]);

        let receipt = prove_exact_primary_thread_suspension(&mut ops, 41).unwrap();

        assert_eq!(
            receipt,
            WindowsPrimaryThreadSuspensionReceipt {
                thread_process_id: 41,
                suspend_previous_count: 1,
                resume_previous_count: 2,
            }
        );
        assert_eq!(
            ops.calls(),
            &["thread_process_id", "suspend_thread", "resume_thread"]
        );
    }

    #[test]
    fn exact_primary_thread_suspension_proof_reports_owner_probe_error_without_suspend_or_resume() {
        let mut ops = ScriptedWindowsPrimaryThreadSuspensionOps::default()
            .with_thread_process_id_results([Err("owner probe failed".to_string())]);

        let error = prove_exact_primary_thread_suspension(&mut ops, 41).unwrap_err();

        assert!(error.contains("exact primary-thread owner probe failed: owner probe failed"));
        assert_eq!(ops.calls(), &["thread_process_id"]);
    }

    #[test]
    fn exact_primary_thread_suspension_proof_reports_owner_pid_mismatch_without_suspend_or_resume()
    {
        let mut ops = ScriptedWindowsPrimaryThreadSuspensionOps::default()
            .with_thread_process_id_results([Ok(99)]);

        let error = prove_exact_primary_thread_suspension(&mut ops, 41).unwrap_err();

        assert!(error.contains("thread_process_id=99"));
        assert!(error.contains("expected_leader_pid=41"));
        assert_eq!(ops.calls(), &["thread_process_id"]);
    }

    #[test]
    fn exact_primary_thread_suspension_proof_rejects_wrong_prior_count_but_still_balances() {
        let mut ops = ScriptedWindowsPrimaryThreadSuspensionOps::default()
            .with_thread_process_id_results([Ok(41)])
            .with_suspend_results([Ok(0)])
            .with_resume_results([Ok(1)]);

        let error = prove_exact_primary_thread_suspension(&mut ops, 41).unwrap_err();

        assert!(error.contains("suspend_previous_count=0"));
        assert!(error.contains("resume_previous_count=1"));
        assert_eq!(
            ops.calls(),
            &["thread_process_id", "suspend_thread", "resume_thread"]
        );
    }

    #[test]
    fn exact_primary_thread_suspension_proof_reports_resume_failure_after_successful_suspend() {
        let mut ops = ScriptedWindowsPrimaryThreadSuspensionOps::default()
            .with_thread_process_id_results([Ok(41)])
            .with_suspend_results([Ok(1)])
            .with_resume_results([Err("resume denied".to_string())]);

        let error = prove_exact_primary_thread_suspension(&mut ops, 41).unwrap_err();

        assert!(error.contains("suspend_previous_count=1"));
        assert!(error.contains("exact primary-thread resume failed: resume denied"));
        assert_eq!(
            ops.calls(),
            &["thread_process_id", "suspend_thread", "resume_thread"]
        );
    }

    #[test]
    fn exact_primary_thread_suspension_proof_does_not_resume_after_suspend_failure() {
        let mut ops = ScriptedWindowsPrimaryThreadSuspensionOps::default()
            .with_thread_process_id_results([Ok(41)])
            .with_suspend_results([Err("suspend denied".to_string())]);

        let error = prove_exact_primary_thread_suspension(&mut ops, 41).unwrap_err();

        assert!(error.contains("exact primary-thread suspend failed: suspend denied"));
        assert_eq!(ops.calls(), &["thread_process_id", "suspend_thread"]);
    }

    #[test]
    fn exact_primary_thread_suspension_proof_script_exhaustion_cannot_pass() {
        let mut ops = ScriptedWindowsPrimaryThreadSuspensionOps::default()
            .with_thread_process_id_results([Ok(41)])
            .with_suspend_results([Ok(1)]);

        let error = prove_exact_primary_thread_suspension(&mut ops, 41).unwrap_err();

        assert!(error.contains("script exhausted for resume_thread"));
        assert_eq!(
            ops.calls(),
            &["thread_process_id", "suspend_thread", "resume_thread"]
        );
    }

    #[test]
    fn windows_job_zero_requires_two_consecutive_observations() {
        let mut confirmation = WindowsJobZeroConfirmation::default();

        assert!(!confirmation.observe(0));
        assert!(confirmation.observe(0));
    }

    #[test]
    fn windows_job_zero_confirmation_resets_after_a_live_sample() {
        let mut confirmation = WindowsJobZeroConfirmation::default();

        assert!(!confirmation.observe(0));
        assert!(!confirmation.observe(1));
        assert!(!confirmation.observe(0));
        assert!(confirmation.observe(0));
    }

    #[test]
    fn assigned_windows_job_cleanup_confirms_async_zero_after_pause() {
        let mut ops = ScriptedAssignedWindowsJobCleanupOps::default()
            .with_terminate_job_results([Ok(())])
            .with_job_count_results([Ok(2), Ok(0)])
            .with_expired_results([Ok(false)])
            .with_pause_results([Ok(())]);

        let result = cleanup_assigned_windows_job_boundary_with_ops(&mut ops);

        assert_eq!(result, Ok(()));
        assert_eq!(
            ops.calls(),
            &[
                "terminate_job",
                "query_job_active_count",
                "expired",
                "pause",
                "query_job_active_count"
            ]
        );
    }

    #[test]
    fn assigned_windows_job_cleanup_times_out_with_latest_active_count() {
        let mut ops = ScriptedAssignedWindowsJobCleanupOps::default()
            .with_terminate_job_results([Ok(())])
            .with_job_count_results([Ok(2), Ok(1)])
            .with_expired_results([Ok(false), Ok(true)])
            .with_pause_results([Ok(())]);

        let error = cleanup_assigned_windows_job_boundary_with_ops(&mut ops).unwrap_err();

        assert!(error.contains("assigned Job cleanup timed out"));
        assert!(error.contains("job_active=1"));
    }

    #[test]
    fn assigned_windows_job_cleanup_forgives_action_error_after_exact_zero() {
        let mut ops = ScriptedAssignedWindowsJobCleanupOps::default()
            .with_terminate_job_results([Err("terminate denied".to_string())])
            .with_job_count_results([Ok(0)]);

        let result = cleanup_assigned_windows_job_boundary_with_ops(&mut ops);

        assert_eq!(result, Ok(()));
        assert_eq!(ops.calls(), &["terminate_job", "query_job_active_count"]);
    }

    #[test]
    fn assigned_windows_job_cleanup_reports_query_error_with_unknown_state() {
        let mut ops = ScriptedAssignedWindowsJobCleanupOps::default()
            .with_terminate_job_results([Err("terminate denied".to_string())])
            .with_job_count_results([Err("query failed".to_string())]);

        let error = cleanup_assigned_windows_job_boundary_with_ops(&mut ops).unwrap_err();

        assert!(error.contains("assigned Job boundary terminate failed: terminate denied"));
        assert!(error.contains("assigned Job active-count query failed: query failed"));
        assert!(error.contains("job_active=unknown"));
    }

    #[test]
    fn assigned_windows_job_cleanup_reports_expiry_error_with_latest_active_count() {
        let mut ops = ScriptedAssignedWindowsJobCleanupOps::default()
            .with_terminate_job_results([Ok(())])
            .with_job_count_results([Ok(2)])
            .with_expired_results([Err("timer broke".to_string())]);

        let error = cleanup_assigned_windows_job_boundary_with_ops(&mut ops).unwrap_err();

        assert!(error.contains("assigned Job cleanup expiry check failed: timer broke"));
        assert!(error.contains("job_active=2"));
    }

    #[test]
    fn assigned_windows_job_cleanup_reports_pause_error_with_latest_active_count() {
        let mut ops = ScriptedAssignedWindowsJobCleanupOps::default()
            .with_terminate_job_results([Ok(())])
            .with_job_count_results([Ok(2)])
            .with_expired_results([Ok(false)]);

        let error = cleanup_assigned_windows_job_boundary_with_ops(&mut ops).unwrap_err();

        assert!(error.contains("assigned Job cleanup pause failed: script exhausted for pause"));
        assert!(error.contains("job_active=2"));
    }

    #[test]
    fn assigned_windows_job_cleanup_script_exhaustion_cannot_false_green() {
        let mut ops =
            ScriptedAssignedWindowsJobCleanupOps::default().with_job_count_results([Ok(0)]);

        let error = cleanup_assigned_windows_job_boundary_with_ops(&mut ops).unwrap_err();

        assert!(error.contains(
            "assigned Job boundary terminate failed: script exhausted for terminate_job"
        ));
        assert!(error.contains("assigned Job cleanup retained fatal fixture-contract failure"));
        assert!(error.contains("job_active=0"));
    }

    #[test]
    fn windows_emergency_cleanup_job_failure_uses_parent_and_descendant_fallback_then_confirms() {
        let mut ops = ScriptedWindowsEmergencyCleanupOps::default()
            .with_descendant_present(true)
            .with_terminate_job_results([Err("job terminate failed".to_string())])
            .with_terminate_parent_results([Ok(())])
            .with_terminate_descendant_results([Ok(())])
            .with_parent_probe_results([Ok(TestProcessHandleState::Absent)])
            .with_descendant_probe_results([Ok(TestProcessHandleState::Absent)])
            .with_job_count_results([Ok(0)]);

        let result = windows_emergency_cleanup(&mut ops);

        assert_eq!(result, Ok(()));
        assert_eq!(
            ops.calls(),
            &[
                "terminate_job",
                "terminate_parent",
                "terminate_descendant",
                "probe_parent",
                "probe_descendant",
                "query_job_active_count",
            ]
        );
    }

    #[test]
    fn windows_emergency_cleanup_times_out_with_remaining_live_state() {
        let mut ops = ScriptedWindowsEmergencyCleanupOps::default()
            .with_descendant_present(true)
            .with_terminate_job_results([Ok(())])
            .with_parent_probe_results([
                Ok(TestProcessHandleState::Live),
                Ok(TestProcessHandleState::Live),
            ])
            .with_descendant_probe_results([
                Ok(TestProcessHandleState::Live),
                Ok(TestProcessHandleState::Live),
            ])
            .with_job_count_results([Ok(2), Ok(1)])
            .with_expired_results([Ok(false), Ok(true)])
            .with_pause_results([Ok(())]);

        let error = windows_emergency_cleanup(&mut ops).unwrap_err();

        assert!(error.contains("emergency cleanup timed out with remaining state"));
        assert!(error.contains("parent=live"));
        assert!(error.contains("descendant=live"));
        assert!(error.contains("job_active=1"));
    }

    #[test]
    fn windows_emergency_cleanup_retains_probe_and_job_query_failures() {
        let mut ops = ScriptedWindowsEmergencyCleanupOps::default()
            .with_descendant_present(true)
            .with_terminate_job_results([Ok(())])
            .with_parent_probe_results([Err("parent probe failed".to_string())])
            .with_descendant_probe_results([Err("descendant probe failed".to_string())])
            .with_job_count_results([Err("job query failed".to_string())])
            .with_expired_results([Ok(true)]);

        let error = windows_emergency_cleanup(&mut ops).unwrap_err();

        assert!(error.contains("emergency parent-state probe failed: parent probe failed"));
        assert!(error.contains("emergency descendant-state probe failed: descendant probe failed"));
        assert!(error.contains("emergency Job active-count query failed: job query failed"));
        assert!(error.contains("emergency cleanup timed out with remaining state"));
    }

    #[test]
    fn windows_emergency_cleanup_script_exhaustion_errors_instead_of_succeeding() {
        let mut ops = ScriptedWindowsEmergencyCleanupOps::default()
            .with_descendant_present(false)
            .with_terminate_job_results([Ok(())])
            .with_parent_probe_results([Ok(TestProcessHandleState::Live)])
            .with_job_count_results([Ok(1)])
            .with_expired_results([Ok(false)]);

        let error = windows_emergency_cleanup(&mut ops).unwrap_err();

        assert!(error.contains("emergency cleanup pause failed: script exhausted for pause"));
        assert!(error.contains("parent=live"));
        assert!(error.contains("descendant=absent"));
        assert!(error.contains("job_active=1"));
    }

    #[test]
    fn windows_emergency_cleanup_expiry_failure_appends_latest_state_snapshot() {
        let mut ops = ScriptedWindowsEmergencyCleanupOps::default()
            .with_descendant_present(false)
            .with_terminate_job_results([Ok(())])
            .with_parent_probe_results([Ok(TestProcessHandleState::Live)])
            .with_job_count_results([Ok(1)])
            .with_expired_results([Err("timer broke".to_string())]);

        let error = windows_emergency_cleanup(&mut ops).unwrap_err();

        assert!(error.contains("emergency cleanup expiry check failed: timer broke"));
        assert!(error.contains("parent=live"));
        assert!(error.contains("descendant=absent"));
        assert!(error.contains("job_active=1"));
    }

    #[test]
    fn windows_emergency_cleanup_contract_exhaustion_stays_fatal_after_exact_absence() {
        let mut ops = ScriptedWindowsEmergencyCleanupOps::default()
            .with_descendant_present(false)
            .with_parent_probe_results([Ok(TestProcessHandleState::Absent)])
            .with_job_count_results([Ok(0)]);

        let error = windows_emergency_cleanup(&mut ops).unwrap_err();

        assert!(error
            .contains("emergency TerminateJobObject failed: script exhausted for terminate_job"));
        assert!(error.contains("emergency cleanup retained fatal fixture-contract failure"));
        assert!(error.contains("parent=absent"));
        assert!(error.contains("descendant=absent"));
        assert!(error.contains("job_active=0"));
    }

    #[test]
    fn recover_poisoned_mutex_guard_restores_access_after_poison() {
        let shared = Arc::new(Mutex::new(vec![1]));
        let poison_target = Arc::clone(&shared);
        let _ = std::thread::spawn(move || {
            let _guard = poison_target.lock().unwrap();
            panic!("poison test mutex");
        })
        .join();

        {
            let mut recovered = recover_poisoned_mutex_guard(&shared);
            recovered.push(2);
        }

        let recovered = recover_poisoned_mutex_guard(&shared);
        assert_eq!(&*recovered, &[1, 2]);
    }

    #[tokio::test]
    async fn controlled_publication_exposes_empty_stdio_and_joins_one_terminal_receipt() {
        let owner = HostProcessOwner::new(43).unwrap();
        let (mut unpublished, mut driver) = test_support::controlled(owner).unwrap();
        let expected_leader_pid = driver.leader_pid();

        assert_eq!(unpublished.owner(), owner);
        assert_eq!(unpublished.control().owner(), owner);
        assert_eq!(unpublished.control().leader_pid(), expected_leader_pid);
        assert!(unpublished.stdio_mut().take_stdin().is_none());
        assert!(unpublished.stdio_mut().take_stdout().is_none());
        assert!(unpublished.stdio_mut().take_stderr().is_none());

        let (mut stdio, control) = unpublished.publish().into_parts();
        assert!(stdio.take_stdin().is_none());
        assert!(stdio.take_stdout().is_none());
        assert!(stdio.take_stderr().is_none());
        assert_eq!(control.owner(), owner);
        assert_eq!(control.leader_pid(), expected_leader_pid);

        let mut terminal = control.terminal_watch();
        let terminating = tokio::spawn({
            let control = control.clone();
            async move { control.terminate(owner).await }
        });
        let driver_receipt = driver.answer_terminal().await;
        let control_receipt = terminating.await.unwrap().unwrap();
        let watched_receipt = wait_for_terminal(&mut terminal).await;

        assert_eq!(control_receipt, driver_receipt);
        assert_eq!(watched_receipt, driver_receipt);
        assert_eq!(driver.termination_requests_observed(), 1);
    }

    #[tokio::test]
    async fn terminal_publication_helper_waits_for_release_and_publishes_once() {
        let owner = HostProcessOwner::new(45).unwrap();
        let hooks = HostProcessTestHooks::default();
        let mut child = short_lived_exact_reap_command().spawn().unwrap();
        let leader_pid = child.id().expect("short-lived exact child PID");
        let (status, mut terminal) = watch::channel(HostProcessStatus::Running { owner });
        assert_eq!(hooks.exact_child_reaps(), 0);
        assert_eq!(hooks.terminal_publications(), 0);
        assert!(!terminal.borrow().is_terminal());
        let proof = hooks
            .reap_exact_child_for_actor(
                &mut child,
                &status,
                owner,
                leader_pid,
                Duration::from_secs(2),
            )
            .await
            .unwrap();
        assert!(
            child.id().is_none(),
            "successful wait must consume Child PID"
        );
        assert_eq!(hooks.exact_child_reaps(), 1);
        let expected_receipt = HostProcessTerminalReceipt { owner, leader_pid };
        hooks.arm_terminal_barrier();

        let publish_hooks = hooks.clone();
        let publish_status = status.clone();
        let publishing = tokio::spawn(async move {
            publish_hooks
                .publish_terminal_for_actor(&publish_status, proof)
                .await
        });

        hooks.wait_terminal_barrier().await;
        assert_eq!(*terminal.borrow(), HostProcessStatus::Running { owner });
        assert_eq!(hooks.exact_child_reaps(), 1);
        assert_eq!(hooks.terminal_publications(), 0);
        hooks.release_terminal_barrier();

        let published_receipt = publishing.await.unwrap().unwrap();
        let watched_receipt = wait_for_terminal(&mut terminal).await;
        assert_eq!(published_receipt, expected_receipt);
        assert_eq!(watched_receipt, expected_receipt);
        assert_eq!(hooks.exact_child_reaps(), 1);
        assert_eq!(hooks.terminal_publications(), 1);
    }

    #[tokio::test]
    async fn exact_child_reap_rejects_owner_mismatch_before_wait_or_publication() {
        let expected_owner = HostProcessOwner::new(46).unwrap();
        let current_owner = HostProcessOwner::new(47).unwrap();
        let hooks = HostProcessTestHooks::default();
        let mut child = short_lived_exact_reap_command().spawn().unwrap();
        let leader_pid = child.id().expect("short-lived exact child PID");
        let (status, terminal) = watch::channel(HostProcessStatus::Running {
            owner: current_owner,
        });

        let error = hooks
            .reap_exact_child_for_actor(
                &mut child,
                &status,
                expected_owner,
                leader_pid,
                Duration::from_secs(2),
            )
            .await
            .unwrap_err();

        assert_eq!(
            error,
            ExactChildReapError::OwnerMismatch {
                current: current_owner,
                expected: expected_owner,
            }
        );
        assert_eq!(hooks.exact_child_reaps(), 0);
        assert_eq!(hooks.terminal_publications(), 0);
        assert_eq!(
            *terminal.borrow(),
            HostProcessStatus::Running {
                owner: current_owner
            }
        );
        cleanup_exact_reap_test_child(&mut child).await;
    }

    #[tokio::test]
    async fn exact_child_reap_rejects_pid_mismatch_before_wait_or_publication() {
        let owner = HostProcessOwner::new(48).unwrap();
        let hooks = HostProcessTestHooks::default();
        let mut child = short_lived_exact_reap_command().spawn().unwrap();
        let actual_pid = child.id().expect("short-lived exact child PID");
        let expected_pid = if actual_pid == u32::MAX {
            actual_pid - 1
        } else {
            actual_pid + 1
        };
        let (status, terminal) = watch::channel(HostProcessStatus::Running { owner });

        let error = hooks
            .reap_exact_child_for_actor(
                &mut child,
                &status,
                owner,
                expected_pid,
                Duration::from_secs(2),
            )
            .await
            .unwrap_err();

        assert_eq!(
            error,
            ExactChildReapError::LeaderPidMismatch {
                actual: actual_pid,
                expected: expected_pid,
            }
        );
        assert_eq!(hooks.exact_child_reaps(), 0);
        assert_eq!(hooks.terminal_publications(), 0);
        assert_eq!(*terminal.borrow(), HostProcessStatus::Running { owner });
        cleanup_exact_reap_test_child(&mut child).await;
    }

    #[tokio::test]
    async fn exact_child_reap_timeout_is_nonterminal_and_retains_no_false_evidence() {
        let owner = HostProcessOwner::new(49).unwrap();
        let hooks = HostProcessTestHooks::default();
        let mut child = long_lived_exact_reap_command().spawn().unwrap();
        let leader_pid = child.id().expect("long-lived exact child PID");
        let (status, terminal) = watch::channel(HostProcessStatus::Running { owner });

        let error = hooks
            .reap_exact_child_for_actor(
                &mut child,
                &status,
                owner,
                leader_pid,
                Duration::from_millis(1),
            )
            .await
            .unwrap_err();

        assert_eq!(error, ExactChildReapError::WaitTimedOut { leader_pid });
        assert_eq!(hooks.exact_child_reaps(), 0);
        assert_eq!(hooks.terminal_publications(), 0);
        assert_eq!(*terminal.borrow(), HostProcessStatus::Running { owner });
        cleanup_exact_reap_test_child(&mut child).await;
    }

    #[test]
    fn exact_child_wait_error_is_typed_without_terminal_or_reap_evidence() {
        let owner = HostProcessOwner::new(50).unwrap();
        let leader_pid = 0x4000_1234;
        let hooks = HostProcessTestHooks::default();
        let (_status, terminal) = watch::channel(HostProcessStatus::Running { owner });

        let error = classify_exact_child_wait_result(
            leader_pid,
            Err(std::io::Error::other("scripted exact wait failure")),
        )
        .unwrap_err();

        assert_eq!(
            error,
            ExactChildReapError::WaitFailed {
                leader_pid,
                reason: "scripted exact wait failure".to_string(),
            }
        );
        assert_eq!(hooks.exact_child_reaps(), 0);
        assert_eq!(hooks.terminal_publications(), 0);
        assert_eq!(*terminal.borrow(), HostProcessStatus::Running { owner });
    }

    #[tokio::test]
    async fn terminal_publication_rechecks_owner_after_exact_child_reap() {
        let owner = HostProcessOwner::new(51).unwrap();
        let replacement = HostProcessOwner::new(52).unwrap();
        let hooks = HostProcessTestHooks::default();
        let mut child = short_lived_exact_reap_command().spawn().unwrap();
        let leader_pid = child.id().expect("short-lived exact child PID");
        let (status, terminal) = watch::channel(HostProcessStatus::Running { owner });
        let proof = hooks
            .reap_exact_child_for_actor(
                &mut child,
                &status,
                owner,
                leader_pid,
                Duration::from_secs(2),
            )
            .await
            .unwrap();
        status.send_replace(HostProcessStatus::Running { owner: replacement });

        let error = hooks
            .publish_terminal_for_actor(&status, proof)
            .await
            .unwrap_err();

        assert_eq!(
            error,
            ExactChildReapError::OwnerMismatch {
                current: replacement,
                expected: owner,
            }
        );
        assert_eq!(hooks.exact_child_reaps(), 1);
        assert_eq!(hooks.terminal_publications(), 0);
        assert_eq!(
            *terminal.borrow(),
            HostProcessStatus::Running { owner: replacement }
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn spawn_extracts_every_pipe_before_actor_adoption_without_an_await_gap() {
        let _serial = UNIX_PROCESS_FIXTURE_LOCK.lock().await;
        let _: fn(
            Command,
            HostProcessOwner,
        ) -> Result<UnpublishedHostProcess, HostProcessLaunchError> = spawn_supervised;
        let owner = HostProcessOwner::new(101).unwrap();
        let verified = SharedVerifiedUnixFixture::default();
        let mut emergency = EmergencyProcessGroupGuard::unarmed(verified.clone());
        let hooks = verified_fixture_hooks(verified.clone());
        hooks.arm_cleanup_barrier();
        hooks.arm_terminal_barrier();
        let mut unpublished =
            spawn_supervised_for_test(interactive_command(), owner, hooks.clone())
                .expect("A2.1b supervisor actor is intentionally missing");
        let identity = verified_identity(&verified);
        assert_eq!(unpublished.owner(), owner);
        assert_eq!(unpublished.control().owner(), owner);
        assert_eq!(
            unpublished.control().leader_pid(),
            identity.leader_pid as u32
        );

        assert_eq!(
            hooks.phases(),
            vec![
                HostProcessSpawnPhase::PlatformPrepared,
                HostProcessSpawnPhase::BoundaryCreated,
                HostProcessSpawnPhase::SpawnedGrouped,
                HostProcessSpawnPhase::BoundaryAssigned,
                HostProcessSpawnPhase::StdinExtracted,
                HostProcessSpawnPhase::StdoutExtracted,
                HostProcessSpawnPhase::StderrExtracted,
                HostProcessSpawnPhase::ActorOwned,
            ],
            "the observed raw-child handoff must be exact and gap-free"
        );

        let mut stdin = unpublished
            .stdio_mut()
            .take_stdin()
            .expect("spawned host must publish a real stdin pipe");
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("spawned host must publish a real stdout pipe");
        let stderr = unpublished
            .stdio_mut()
            .take_stderr()
            .expect("spawned host must publish a real stderr pipe");
        let mut lines = BufReader::new(stdout).lines();
        let fixture_leader = parse_tagged_pid(&fixture_line(&mut lines, "leader").await, "leader:");
        assert_eq!(fixture_leader, identity.leader_pid);
        stdin.write_all(b"pipe-round-trip\n").await.unwrap();
        stdin.flush().await.unwrap();
        assert_eq!(
            fixture_line(&mut lines, "echo").await,
            "echo:pipe-round-trip"
        );
        // Keep stdin open so the shell remains blocked in its second built-in
        // read. This fixture intentionally has no descendant; descendant-tree
        // cleanup is covered independently by term_resistant_descendant_command.
        drop((lines, stderr));

        let (_stdio, control) = unpublished.publish().into_parts();
        let mut terminal = control.terminal_watch();
        let terminating = tokio::spawn(async move { control.terminate(owner).await });
        hooks.wait_cleanup_barrier().await;
        assert!(!terminal.borrow().is_terminal());
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));
        hooks.release_cleanup_barrier();
        assert_terminal_publication_waits_for_unix_tree_absence(&hooks, &terminal, identity, None)
            .await;
        let receipt = terminating.await.unwrap().unwrap();
        let watched_receipt = wait_for_terminal(&mut terminal).await;
        assert_eq!(watched_receipt, receipt);
        assert_first_terminal_is_exact_and_absent(&hooks, &receipt, owner, identity, None);
        emergency.disarm();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelled_readiness_drops_lease_and_withholds_terminal_until_tree_absence() {
        let _serial = UNIX_PROCESS_FIXTURE_LOCK.lock().await;
        let owner = HostProcessOwner::new(102).unwrap();
        let verified = SharedVerifiedUnixFixture::default();
        let mut emergency = EmergencyProcessGroupGuard::unarmed(verified.clone());
        let hooks = verified_fixture_hooks(verified.clone());
        hooks.arm_cleanup_barrier();
        hooks.arm_terminal_barrier();
        let mut unpublished =
            spawn_supervised_for_test(term_resistant_descendant_command(), owner, hooks.clone())
                .expect("A2.1b supervisor actor is intentionally missing");
        let identity = verified_identity(&verified);
        let control = unpublished.control();
        assert_eq!(control.owner(), owner);
        assert_eq!(control.leader_pid(), identity.leader_pid as u32);
        let mut terminal = control.terminal_watch();
        let mut stdin = unpublished
            .stdio_mut()
            .take_stdin()
            .expect("verified leader must retain the descendant-start gate pipe");
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervisor extracts stdout before adoption");
        let mut lines = BufReader::new(stdout).lines();
        let fixture_leader = parse_tagged_pid(&fixture_line(&mut lines, "leader").await, "leader:");
        assert_eq!(fixture_leader, identity.leader_pid);
        assert!(process_group_exists(identity.pgid));
        stdin.write_all(b"spawn-descendant\n").await.unwrap();
        stdin.flush().await.unwrap();
        let descendant_pid =
            parse_tagged_pid(&fixture_line(&mut lines, "descendant").await, "descendant:");
        emergency
            .record_descendant(descendant_pid)
            .expect("fixture descendant must stay in the verified process group");
        drop(stdin);

        let (lease_armed, lease_observed) = oneshot::channel();
        let readiness = tokio::spawn(async move {
            let _ = lease_armed.send(());
            std::future::pending::<()>().await;
            drop(unpublished);
        });
        lease_observed
            .await
            .expect("unpublished lease task started");
        readiness.abort();
        let _ = readiness.await;

        hooks.wait_for_termination_attempts(1).await;
        assert_eq!(
            hooks.terminate_requests_received(),
            1,
            "cancelling readiness must drop the armed lease and enqueue exact-owner cleanup"
        );
        assert_eq!(
            hooks.termination_attempts(),
            1,
            "cancelling readiness must begin exactly one cleanup attempt"
        );
        assert_eq!(terminal.borrow().owner(), owner);
        assert!(!terminal.borrow().is_terminal());
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));
        assert!(process_exists(descendant_pid));
        hooks.release_cleanup_barrier();
        let cleanup_confirmed = tokio::select! {
            _ = hooks.wait_terminal_barrier() => Ok(()),
            unconfirmed = wait_for_termination_unconfirmed(&mut terminal) => Err(unconfirmed),
        };
        match cleanup_confirmed {
            Ok(()) => {
                assert_terminal_publication_waits_for_unix_tree_absence(
                    &hooks,
                    &terminal,
                    identity,
                    Some(descendant_pid),
                )
                .await;
                let receipt = wait_for_terminal(&mut terminal).await;
                assert_first_terminal_is_exact_and_absent(
                    &hooks,
                    &receipt,
                    owner,
                    identity,
                    Some(descendant_pid),
                );
                emergency.disarm();
            }
            Err(unconfirmed) => {
                assert_eq!(unconfirmed.owner(), owner);
                assert_eq!(
                    unconfirmed.reason(),
                    format!(
                        "process group {} remained present after termination deadline",
                        identity.pgid
                    )
                );
                assert_eq!(hooks.exact_child_reaps(), 1);
                assert_eq!(hooks.boundary_termination_requests(), 1);
                assert_eq!(hooks.terminal_publications(), 0);
                assert!(!terminal.borrow().is_terminal());
                assert!(!process_exists(identity.leader_pid));
                assert!(!process_exists(descendant_pid));
                // A lingering numeric PGID is no longer safe signalling
                // authority after both recorded fixture identities are gone.
                emergency.disarm();
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_one_terminate_waiter_does_not_cancel_actor_cleanup() {
        let _serial = UNIX_PROCESS_FIXTURE_LOCK.lock().await;
        let owner = HostProcessOwner::new(103).unwrap();
        let verified = SharedVerifiedUnixFixture::default();
        let mut emergency = EmergencyProcessGroupGuard::unarmed(verified.clone());
        let hooks = verified_fixture_hooks(verified.clone());
        hooks.arm_cleanup_barrier();
        hooks.arm_terminal_barrier();
        let mut unpublished =
            spawn_supervised_for_test(interactive_command(), owner, hooks.clone())
                .expect("A2.1b supervisor actor is intentionally missing");
        let identity = verified_identity(&verified);
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervisor extracts stdout before adoption");
        let mut lines = BufReader::new(stdout).lines();
        assert_eq!(
            parse_tagged_pid(&fixture_line(&mut lines, "leader").await, "leader:"),
            identity.leader_pid
        );
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut terminal = control.terminal_watch();
        let waiter_control = control.clone();
        let waiter = tokio::spawn(async move { waiter_control.terminate(owner).await });
        hooks.wait_cleanup_barrier().await;
        assert_eq!(hooks.termination_attempts(), 1);
        assert_eq!(terminal.borrow().owner(), owner);
        assert!(!terminal.borrow().is_terminal());
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));
        waiter.abort();
        let _ = waiter.await;

        hooks.release_cleanup_barrier();
        assert_terminal_publication_waits_for_unix_tree_absence(&hooks, &terminal, identity, None)
            .await;
        let receipt = wait_for_terminal(&mut terminal).await;
        assert_first_terminal_is_exact_and_absent(&hooks, &receipt, owner, identity, None);
        emergency.disarm();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn duplicate_terminate_requests_join_one_cleanup_and_one_receipt() {
        let _serial = UNIX_PROCESS_FIXTURE_LOCK.lock().await;
        let owner = HostProcessOwner::new(104).unwrap();
        let verified = SharedVerifiedUnixFixture::default();
        let mut emergency = EmergencyProcessGroupGuard::unarmed(verified.clone());
        let hooks = verified_fixture_hooks(verified.clone());
        hooks.arm_cleanup_barrier();
        hooks.arm_terminal_barrier();
        let mut unpublished =
            spawn_supervised_for_test(interactive_command(), owner, hooks.clone())
                .expect("A2.1b supervisor actor is intentionally missing");
        let identity = verified_identity(&verified);
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervisor extracts stdout before adoption");
        let mut lines = BufReader::new(stdout).lines();
        assert_eq!(
            parse_tagged_pid(&fixture_line(&mut lines, "leader").await, "leader:"),
            identity.leader_pid
        );
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut terminal = control.terminal_watch();
        let _armed_request_receipts = hooks.terminate_requests_received_watch();
        let first = control.clone();
        let second = control.clone();
        let first_waiter = tokio::spawn(async move { first.terminate(owner).await });
        let second_waiter = tokio::spawn(async move { second.terminate(owner).await });
        hooks.wait_for_terminate_requests_received(2).await;
        assert_eq!(hooks.terminate_requests_received(), 2);
        hooks.wait_cleanup_barrier().await;
        assert_eq!(hooks.termination_attempts(), 1);
        assert!(!terminal.borrow().is_terminal());
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));
        hooks.release_cleanup_barrier();
        assert_terminal_publication_waits_for_unix_tree_absence(&hooks, &terminal, identity, None)
            .await;
        let (first, second) = tokio::join!(first_waiter, second_waiter);
        let first = first.unwrap();
        let second = second.unwrap();
        let first = first.unwrap();
        let second = second.unwrap();
        assert_eq!(first, second);
        let watched_receipt = wait_for_terminal(&mut terminal).await;
        assert_eq!(watched_receipt, first);
        assert_eq!(first.owner(), owner);
        assert_eq!(first.leader_pid(), identity.leader_pid as u32);
        assert_eq!(hooks.termination_attempts(), 1);
        assert_first_terminal_is_exact_and_absent(&hooks, &first, owner, identity, None);
        assert_eq!(
            control.terminate(owner).await.unwrap(),
            first,
            "a request after actor exit must read the immutable Terminal receipt"
        );
        assert_eq!(
            hooks.termination_attempts(),
            1,
            "a post-Terminal request must not create a second cleanup attempt"
        );
        emergency.disarm();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stale_owner_is_ignored_without_mutating_the_current_process() {
        let _serial = UNIX_PROCESS_FIXTURE_LOCK.lock().await;
        let stale = HostProcessOwner::new(105).unwrap();
        let current = HostProcessOwner::new(106).unwrap();
        let verified = SharedVerifiedUnixFixture::default();
        let mut emergency = EmergencyProcessGroupGuard::unarmed(verified.clone());
        let hooks = verified_fixture_hooks(verified.clone());
        hooks.arm_cleanup_barrier();
        hooks.arm_terminal_barrier();
        let mut unpublished =
            spawn_supervised_for_test(interactive_command(), current, hooks.clone())
                .expect("A2.1b supervisor actor is intentionally missing");
        let identity = verified_identity(&verified);
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervisor extracts stdout before adoption");
        let mut lines = BufReader::new(stdout).lines();
        assert_eq!(
            parse_tagged_pid(&fixture_line(&mut lines, "leader").await, "leader:"),
            identity.leader_pid
        );
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut status = control.terminal_watch();
        assert_eq!(hooks.termination_attempts(), 0);
        assert_eq!(hooks.terminate_requests_received(), 0);
        assert_eq!(
            *status.borrow(),
            HostProcessStatus::Running { owner: current }
        );
        assert_eq!(
            control.terminate(stale).await,
            Err(HostProcessTerminationError::StaleOwner {
                current,
                requested: stale,
            })
        );
        control.fence_for_test().await.unwrap();
        assert_eq!(hooks.termination_attempts(), 0);
        assert_eq!(hooks.terminate_requests_received(), 0);
        assert_eq!(
            *status.borrow(),
            HostProcessStatus::Running { owner: current }
        );
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));

        let _armed_request_receipts = hooks.terminate_requests_received_watch();
        let current_control = control.clone();
        let terminating = tokio::spawn(async move { current_control.terminate(current).await });
        hooks.wait_for_terminate_requests_received(1).await;
        assert_eq!(hooks.terminate_requests_received(), 1);
        hooks.wait_cleanup_barrier().await;
        assert_eq!(hooks.termination_attempts(), 1);
        assert_eq!(
            *status.borrow(),
            HostProcessStatus::Terminating { owner: current }
        );
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));
        hooks.release_cleanup_barrier();
        assert_terminal_publication_waits_for_unix_tree_absence(&hooks, &status, identity, None)
            .await;
        let receipt = terminating.await.unwrap().unwrap();
        let watched_receipt = wait_for_terminal(&mut status).await;
        assert_eq!(watched_receipt, receipt);
        assert_first_terminal_is_exact_and_absent(&hooks, &receipt, current, identity, None);
        emergency.disarm();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cleanup_failure_is_unconfirmed_and_retains_actor_until_retry() {
        let _serial = UNIX_PROCESS_FIXTURE_LOCK.lock().await;
        let owner = HostProcessOwner::new(107).unwrap();
        let verified = SharedVerifiedUnixFixture::default();
        let mut emergency = EmergencyProcessGroupGuard::unarmed(verified.clone());
        let hooks = verified_fixture_hooks(verified.clone());
        hooks.set_cleanup_failure(true);
        hooks.arm_terminal_barrier();
        let mut unpublished =
            spawn_supervised_for_test(interactive_command(), owner, hooks.clone())
                .expect("A2.1b supervisor actor is intentionally missing");
        let identity = verified_identity(&verified);
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervisor extracts stdout before adoption");
        let mut lines = BufReader::new(stdout).lines();
        assert_eq!(
            parse_tagged_pid(&fixture_line(&mut lines, "leader").await, "leader:"),
            identity.leader_pid
        );
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut terminal = control.terminal_watch();

        let error = control.terminate(owner).await.unwrap_err();
        let HostProcessTerminationError::TerminationUnconfirmed(unconfirmed) = error else {
            panic!("cleanup failure must be typed TerminationUnconfirmed: {error:?}");
        };
        assert_eq!(unconfirmed.owner(), owner);
        assert_eq!(unconfirmed.reason(), "injected cleanup failure");
        assert_eq!(
            *terminal.borrow(),
            HostProcessStatus::TerminationUnconfirmed(unconfirmed.clone())
        );
        assert_eq!(hooks.termination_attempts(), 1);
        assert_eq!(hooks.terminal_publications(), 0);
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));

        hooks.set_cleanup_failure(false);
        hooks.arm_cleanup_barrier();
        let retry_control = control.clone();
        let retry = tokio::spawn(async move { retry_control.terminate(owner).await });
        hooks.wait_cleanup_barrier().await;
        assert_eq!(hooks.termination_attempts(), 2);
        assert_eq!(
            *terminal.borrow(),
            HostProcessStatus::Terminating { owner }
        );
        assert!(process_exists(identity.leader_pid));
        assert!(process_group_exists(identity.pgid));
        hooks.release_cleanup_barrier();
        assert_terminal_publication_waits_for_unix_tree_absence(&hooks, &terminal, identity, None)
            .await;
        let receipt = retry.await.unwrap().unwrap();
        let watched_receipt = wait_for_terminal(&mut terminal).await;
        assert_eq!(watched_receipt, receipt);
        assert_first_terminal_is_exact_and_absent(&hooks, &receipt, owner, identity, None);
        emergency.disarm();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn retry_after_exact_reap_never_resignals_the_reusable_unix_group_id() {
        let _serial = UNIX_PROCESS_FIXTURE_LOCK.lock().await;
        let owner = HostProcessOwner::new(109).unwrap();
        let verified = SharedVerifiedUnixFixture::default();
        let mut emergency = EmergencyProcessGroupGuard::unarmed(verified.clone());
        let hooks = verified_fixture_hooks(verified.clone());
        hooks.force_boundary_absence_failures(1);
        let mut unpublished =
            spawn_supervised_for_test(interactive_command(), owner, hooks.clone())
                .expect("supervised Unix fixture spawn");
        let identity = verified_identity(&verified);
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervisor extracts stdout before adoption");
        let mut lines = BufReader::new(stdout).lines();
        assert_eq!(
            parse_tagged_pid(&fixture_line(&mut lines, "leader").await, "leader:"),
            identity.leader_pid
        );
        let (_stdio, control) = unpublished.publish().into_parts();

        let first = control.terminate(owner).await.unwrap_err();
        let HostProcessTerminationError::TerminationUnconfirmed(unconfirmed) = first else {
            panic!("post-reap absence failure must remain nonterminal: {first:?}");
        };
        assert_eq!(
            unconfirmed.reason(),
            "injected boundary absence failure after exact reap"
        );
        assert_eq!(hooks.exact_child_reaps(), 1);
        assert_eq!(hooks.boundary_termination_requests(), 1);
        assert!(!process_exists(identity.leader_pid));
        assert!(!process_group_exists(identity.pgid));

        let receipt = control.terminate(owner).await.unwrap();
        assert_eq!(receipt.owner(), owner);
        assert_eq!(receipt.leader_pid(), identity.leader_pid as u32);
        assert_eq!(hooks.termination_attempts(), 2);
        assert_eq!(hooks.exact_child_reaps(), 1);
        assert_eq!(
            hooks.boundary_termination_requests(),
            1,
            "a retained exact-reap proof forbids signaling a reusable numeric PGID"
        );
        assert_eq!(hooks.terminal_publications(), 1);
        emergency.disarm();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_resume_failure_returns_armed_adopted_fence_until_exact_job_terminal() {
        let owner = HostProcessOwner::new(108).unwrap();
        let hooks = HostProcessTestHooks::default()
            .with_resume_failure("injected ResumeThread failure after actor adoption");

        let failure = spawn_supervised_for_test(windows_tree_command(), owner, hooks.clone())
            .expect_err("injected Windows resume failure must reject publication");
        let (source, adopted) = failure.into_parts();
        assert!(source
            .to_string()
            .contains("injected ResumeThread failure after actor adoption"));
        let adopted = adopted.expect("post-adoption failure must carry the armed lease");
        assert!(adopted.is_armed_for_test());
        assert_eq!(adopted.owner(), owner);
        let control = adopted.control();
        assert_eq!(control.owner(), owner);
        assert_eq!(
            hooks.phases(),
            vec![
                HostProcessSpawnPhase::PlatformPrepared,
                HostProcessSpawnPhase::BoundaryCreated,
                HostProcessSpawnPhase::SpawnedSuspended,
                HostProcessSpawnPhase::BoundaryAssigned,
                HostProcessSpawnPhase::StdinExtracted,
                HostProcessSpawnPhase::StdoutExtracted,
                HostProcessSpawnPhase::StderrExtracted,
                HostProcessSpawnPhase::ActorOwned,
            ],
            "failed resume must return after adoption without publishing Resumed"
        );

        drop(adopted);
        let receipt = tokio::time::timeout(Duration::from_secs(8), control.terminate(owner))
            .await
            .expect("Windows resume-failure cleanup exceeded eight seconds")
            .expect("Windows resume-failure cleanup must prove exact Job absence");
        assert_eq!(receipt.owner(), owner);
        assert!(control.terminal_watch().borrow().is_terminal());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_job_contains_parent_and_descendant_and_is_empty_before_first_terminal() {
        let owner = HostProcessOwner::new(109).unwrap();
        let empty_job = Arc::new(Mutex::new(None::<ObservedEmptyWindowsJob>));
        let verified = SharedVerifiedWindowsFixture::default();
        let mut emergency = EmergencyWindowsJobGuard::armed(verified.clone());
        let empty_job_observer = empty_job.clone();
        let observer_identity = verified.clone();
        let assigned_empty_job = empty_job.clone();
        let hooks = HostProcessTestHooks::default()
            .with_empty_job_observer(move |created_job| {
                if created_job == NULL_WINDOWS_HANDLE {
                    return Err(HostProcessSpawnError::FixtureContract(
                        "created Windows Job handle was null".to_string(),
                    ));
                }
                let limit_flags = query_windows_job_limit_flags(created_job)
                    .map_err(HostProcessSpawnError::FixtureContract)?;
                if limit_flags & HOST_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE == 0 {
                    return Err(HostProcessSpawnError::FixtureContract(format!(
                        "new Windows Job was not armed kill-on-close: flags=0x{limit_flags:08x}"
                    )));
                }
                let job = duplicate_test_handle(created_job)?;
                let accounting = query_job_process_accounting(&job)?;
                if accounting.total_processes != 0 || accounting.active_processes != 0 {
                    return Err(HostProcessSpawnError::FixtureContract(format!(
                        "new Windows Job was not virgin before assignment: total={}, active={}",
                        accounting.total_processes, accounting.active_processes
                    )));
                }
                *empty_job_observer.lock().expect("empty Windows Job witness") =
                    Some(ObservedEmptyWindowsJob {
                        raw_job: created_job,
                        job,
                    });
                Ok(())
            })
            .with_spawned_observer(move |child, assigned_job, primary_thread| {
                let empty = assigned_empty_job
                    .lock()
                    .expect("empty Windows Job witness")
                    .take()
                    .ok_or_else(|| {
                        HostProcessSpawnError::FixtureContract(
                            "Job emptiness was not proven before suspended spawn".to_string(),
                        )
                    });
                let empty = match empty {
                    Ok(empty) => empty,
                    Err(error) => {
                        return reject_unverified_windows_child(child, error.to_string())
                    }
                };
                if assigned_job == NULL_WINDOWS_HANDLE {
                    return reject_unverified_windows_child_after_assignment(
                        child,
                        &empty.job,
                        "spawned Windows fixture had null assigned Job",
                    );
                }
                if assigned_job != empty.raw_job {
                    return reject_unverified_windows_child_after_assignment(
                        child,
                        &empty.job,
                        format!(
                            "assigned Windows Job handle changed before child adoption proof: expected {}, observed {}",
                            empty.raw_job, assigned_job
                        ),
                    );
                }
                let Some(leader_pid) = child.id() else {
                    return reject_unverified_windows_child_after_assignment(
                        child,
                        &empty.job,
                        format!(
                            "spawned Windows fixture has no leader pid; assigned_job={assigned_job}"
                        ),
                    );
                };
                if leader_pid <= 1 {
                    return reject_unverified_windows_child_after_assignment(
                        child,
                        &empty.job,
                        format!(
                            "unsafe Windows fixture leader pid: {leader_pid}; assigned_job={assigned_job}"
                        ),
                    );
                }
                let Some(parent_handle) = child.raw_handle() else {
                    return reject_unverified_windows_child_after_assignment(
                        child,
                        &empty.job,
                        format!(
                            "spawned Windows fixture has no process handle; assigned_job={assigned_job}"
                        ),
                    );
                };
                let parent = match duplicate_test_handle(parent_handle as TestWindowsHandle) {
                    Ok(parent) => parent,
                    Err(error) => {
                        return reject_unverified_windows_child_after_assignment(
                            child,
                            &empty.job,
                            error.to_string(),
                        )
                    }
                };
                let mut in_job = 0;
                if unsafe { IsProcessInJob(parent.0, empty.job.0, &mut in_job) } == 0 || in_job == 0
                {
                    return reject_unverified_windows_child_after_assignment(
                        child,
                        &empty.job,
                        "spawned parent was not assigned to the observed Job",
                    );
                }
                let duplicated_primary_thread = match duplicate_test_handle(primary_thread) {
                    Ok(primary_thread) => primary_thread,
                    Err(error) => {
                        return reject_unverified_windows_child_after_assignment(
                            child,
                            &empty.job,
                            error.to_string(),
                        )
                    }
                };
                let mut suspension_ops = RealWindowsPrimaryThreadSuspensionOps {
                    thread: &duplicated_primary_thread,
                };
                let primary_thread_suspension_receipt =
                    match prove_exact_primary_thread_suspension(&mut suspension_ops, leader_pid) {
                        Ok(receipt) => receipt,
                        Err(error) => {
                            return reject_unverified_windows_child_after_assignment(
                                child,
                                &empty.job,
                                error,
                            )
                        }
                    };
                let active = match active_job_processes(&empty.job) {
                    Ok(active) => active,
                    Err(error) => {
                        return reject_unverified_windows_child_after_assignment(
                            child,
                            &empty.job,
                            error.to_string(),
                        )
                    }
                };
                if active != 1 {
                    return reject_unverified_windows_child_after_assignment(
                        child,
                        &empty.job,
                        format!(
                            "assigned suspended parent was not the Job's sole process: {active} active"
                        ),
                    );
                }
                *observer_identity
                    .lock()
                    .expect("verified Windows fixture") = Some(VerifiedWindowsFixture {
                    leader_pid,
                    parent,
                    descendant: None,
                    job: empty.job,
                    primary_thread_suspension_receipt,
                });
                Ok(())
            });
        hooks.arm_cleanup_barrier();
        hooks.arm_terminal_barrier();
        let mut unpublished =
            spawn_supervised_for_test(windows_tree_command(), owner, hooks.clone())
                .expect("A2.1b Windows supervisor actor is intentionally missing");
        {
            let identity = verified.lock().expect("verified Windows fixture");
            let identity = identity
                .as_ref()
                .expect("spawn observer must arm Windows emergency cleanup");
            assert_eq!(unpublished.control().owner(), owner);
            assert_eq!(unpublished.control().leader_pid(), identity.leader_pid);
            assert_eq!(
                identity.primary_thread_suspension_receipt,
                WindowsPrimaryThreadSuspensionReceipt {
                    thread_process_id: identity.leader_pid,
                    suspend_previous_count: 1,
                    resume_previous_count: 2,
                }
            );
        }
        assert_eq!(
            hooks.phases(),
            vec![
                HostProcessSpawnPhase::PlatformPrepared,
                HostProcessSpawnPhase::BoundaryCreated,
                HostProcessSpawnPhase::SpawnedSuspended,
                HostProcessSpawnPhase::BoundaryAssigned,
                HostProcessSpawnPhase::StdinExtracted,
                HostProcessSpawnPhase::StdoutExtracted,
                HostProcessSpawnPhase::StderrExtracted,
                HostProcessSpawnPhase::ActorOwned,
                HostProcessSpawnPhase::Resumed,
            ]
        );

        let mut stdin = unpublished
            .stdio_mut()
            .take_stdin()
            .expect("Windows host must publish a real stdin pipe");
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("Windows host must publish a real stdout pipe");
        let stderr = unpublished
            .stdio_mut()
            .take_stderr()
            .expect("Windows host must publish a real stderr pipe");
        let mut lines = BufReader::new(stdout).lines();
        let emitted_leader =
            parse_windows_pid(&fixture_line(&mut lines, "leader").await, "leader:");
        let descendant_pid =
            parse_windows_pid(&fixture_line(&mut lines, "descendant").await, "descendant:");
        {
            let mut identity = verified.lock().expect("verified Windows fixture");
            let identity = identity
                .as_mut()
                .expect("spawn observer must arm Windows emergency cleanup");
            assert_eq!(emitted_leader, identity.leader_pid);
            let descendant = open_test_process(descendant_pid).unwrap();
            let mut in_job = 0;
            assert_ne!(
                unsafe { IsProcessInJob(descendant.0, identity.job.0, &mut in_job) },
                0
            );
            assert_ne!(in_job, 0, "fixture descendant escaped the assigned Job");
            identity.descendant = Some(descendant);
        }
        stdin.write_all(b"windows-pipe-round-trip\n").await.unwrap();
        stdin.flush().await.unwrap();
        assert_eq!(
            fixture_line(&mut lines, "echo").await,
            "echo:windows-pipe-round-trip"
        );
        drop((stdin, lines, stderr));

        let (_stdio, control) = unpublished.publish().into_parts();
        let mut terminal = control.terminal_watch();
        let _armed_request_receipts = hooks.terminate_requests_received_watch();
        let terminating = tokio::spawn(async move { control.terminate(owner).await });
        hooks.wait_for_terminate_requests_received(1).await;
        assert_eq!(hooks.terminate_requests_received(), 1);
        hooks.wait_cleanup_barrier().await;
        assert_eq!(hooks.termination_attempts(), 1);
        assert!(!terminal.borrow().is_terminal());
        {
            let identity = verified.lock().expect("verified Windows fixture");
            let identity = identity.as_ref().unwrap();
            assert_eq!(
                process_handle_state(&identity.parent).unwrap(),
                TestProcessHandleState::Live
            );
            assert_eq!(
                process_handle_state(identity.descendant.as_ref().unwrap()).unwrap(),
                TestProcessHandleState::Live
            );
            assert!(
                active_job_processes(&identity.job).unwrap() >= 2,
                "assigned Job must still contain at least the verified parent and descendant before cleanup release"
            );
        }
        hooks.release_cleanup_barrier();
        hooks.wait_terminal_barrier().await;
        assert!(!terminal.borrow().is_terminal());
        assert_eq!(
            hooks.exact_child_reaps(),
            1,
            "Windows pre-publication boundary requires one exact Child::wait"
        );
        // The retained Job is production's non-reusable dynamic-tree boundary;
        // its absence proof is the exact leader reap plus two zero accounting
        // samples. Independently opened fixture handles are diagnostic witnesses
        // that can signal shortly afterward, so prove bounded convergence while
        // the test hook still withholds Terminal without calling it production
        // publication evidence.
        wait_for_windows_observer_convergence_while_terminal_barred(&terminal, &verified).await;
        {
            let identity = verified.lock().expect("verified Windows fixture");
            let identity = identity.as_ref().unwrap();
            assert_eq!(
                process_handle_state(&identity.parent).unwrap(),
                TestProcessHandleState::Absent
            );
            assert_eq!(
                process_handle_state(identity.descendant.as_ref().unwrap()).unwrap(),
                TestProcessHandleState::Absent
            );
            assert_eq!(active_job_processes(&identity.job).unwrap(), 0);
        }
        hooks.release_terminal_barrier();
        let receipt = terminating.await.unwrap().unwrap();
        let first_terminal = wait_for_terminal(&mut terminal).await;
        assert_eq!(first_terminal, receipt);
        assert_eq!(hooks.exact_child_reaps(), 1);
        assert_eq!(hooks.terminal_publications(), 1);
        assert_eq!(receipt.owner(), owner);
        assert_eq!(receipt.leader_pid(), emitted_leader);
        {
            let identity = verified.lock().expect("verified Windows fixture");
            let identity = identity.as_ref().unwrap();
            assert_eq!(
                process_handle_state(&identity.parent).unwrap(),
                TestProcessHandleState::Absent
            );
            assert_eq!(
                process_handle_state(identity.descendant.as_ref().unwrap()).unwrap(),
                TestProcessHandleState::Absent
            );
            assert_eq!(active_job_processes(&identity.job).unwrap(), 0);
        }
        emergency.disarm();
    }
}
