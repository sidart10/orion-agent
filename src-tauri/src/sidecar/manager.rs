//! Legacy SidecarManager
//!
//! Single-sidecar process manager (host role `manager`). Started only by
//! `chat_ready` and the credential transition; no chat traffic uses it.
//! New code should use SidecarRegistry.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Emitter, Window};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, Mutex, RwLock};

use super::types::SidecarCommand;
use super::events::SidecarEvent;
use super::config::{
    load_dotenv, get_sdk_auth_config, SdkAuthConfig,
    fetch_proxy_config, configure_sidecar_env,
    resolve_node_binary, resolve_project_root, resolve_sidecar_entry,
    HostLaunchRole,
};
use super::host_process::{
    spawn_supervised, HostProcessControl, HostProcessOwner, HostProcessStatus,
    UnpublishedHostProcess,
};

// Sidecar Manager (Legacy - to be replaced by SidecarRegistry)
// =============================================================================

/// Metadata for tracking request age and window reference
#[derive(Debug, Clone)]
pub struct RequestMeta {
    pub window: Window,
    pub conversation_id: String,
    pub registered_at: std::time::Instant,
    owner: HostProcessOwner,
}

trait GenerationBound {
    fn generation_owner(&self) -> HostProcessOwner;
}

impl GenerationBound for RequestMeta {
    fn generation_owner(&self) -> HostProcessOwner {
        self.owner
    }
}

fn generation_entry<'a, T: GenerationBound>(
    entries: &'a HashMap<String, T>,
    id: &str,
    owner: HostProcessOwner,
) -> Option<&'a T> {
    entries
        .get(id)
        .filter(|entry| entry.generation_owner() == owner)
}

fn remove_generation_entry<T: GenerationBound>(
    entries: &mut HashMap<String, T>,
    id: &str,
    owner: HostProcessOwner,
) -> Option<T> {
    if generation_entry(entries, id, owner).is_some() {
        entries.remove(id)
    } else {
        None
    }
}

fn take_generation_entries<T: GenerationBound>(
    entries: &mut HashMap<String, T>,
    owner: HostProcessOwner,
) -> Vec<(String, T)> {
    let owned_ids = entries
        .iter()
        .filter_map(|(id, entry)| (entry.generation_owner() == owner).then_some(id.clone()))
        .collect::<Vec<_>>();

    owned_ids
        .into_iter()
        .filter_map(|id| entries.remove(&id).map(|entry| (id, entry)))
        .collect()
}

#[derive(Clone)]
pub(crate) struct ManagerCommandChannel {
    owner: HostProcessOwner,
    sender: mpsc::Sender<String>,
}

fn clear_command_channel_for_owner(
    slot: &mut Option<ManagerCommandChannel>,
    owner: HostProcessOwner,
) -> bool {
    if slot.as_ref().is_some_and(|channel| channel.owner == owner) {
        *slot = None;
        true
    } else {
        false
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ManagerStartupPhase {
    AwaitingHello,
    Ready { protocol_version: u32 },
    Published { protocol_version: u32 },
    StdoutClosed,
}

#[derive(Debug)]
struct ManagerStartupGate {
    owner: HostProcessOwner,
    phase: ManagerStartupPhase,
}

impl ManagerStartupGate {
    fn new(owner: HostProcessOwner) -> Self {
        Self {
            owner,
            phase: ManagerStartupPhase::AwaitingHello,
        }
    }

    fn observe_hello(&mut self, owner: HostProcessOwner, protocol_version: u32) {
        if self.owner == owner && matches!(self.phase, ManagerStartupPhase::AwaitingHello) {
            self.phase = ManagerStartupPhase::Ready { protocol_version };
        }
    }

    fn close_stdout(&mut self, owner: HostProcessOwner) {
        if self.owner == owner {
            self.phase = ManagerStartupPhase::StdoutClosed;
        }
    }
}

async fn publish_manager_generation(
    startup_gate: &Arc<Mutex<ManagerStartupGate>>,
    command_tx: &Arc<Mutex<Option<ManagerCommandChannel>>>,
    owner: HostProcessOwner,
    sender: mpsc::Sender<String>,
    unpublished: UnpublishedHostProcess,
) -> Result<HostProcessControl, (String, UnpublishedHostProcess)> {
    // Lock order is startup gate -> command slot everywhere. EOF takes the
    // same pair before revoking authority, so it cannot race publication.
    let mut gate = startup_gate.lock().await;
    if gate.owner != owner {
        return Err((
            format!(
                "manager startup gate belongs to owner {} instead of {}",
                gate.owner.get(),
                owner.get()
            ),
            unpublished,
        ));
    }

    let protocol_version = match gate.phase {
        ManagerStartupPhase::Ready { protocol_version }
            if protocol_version == crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION =>
        {
            protocol_version
        }
        ManagerStartupPhase::Ready { protocol_version } => {
            return Err((
                format!("manager protocol version {protocol_version} is unsupported"),
                unpublished,
            ));
        }
        ManagerStartupPhase::StdoutClosed => {
            return Err((
                "manager stdout closed before generation publication".to_string(),
                unpublished,
            ));
        }
        ManagerStartupPhase::AwaitingHello => {
            return Err((
                "manager protocol Hello was not ready for generation publication".to_string(),
                unpublished,
            ));
        }
        ManagerStartupPhase::Published { .. } => {
            return Err((
                "manager generation was already published".to_string(),
                unpublished,
            ));
        }
    };

    let mut command_slot = command_tx.lock().await;
    if command_slot.is_some() {
        return Err((
            "manager command channel was already occupied during publication".to_string(),
            unpublished,
        ));
    }

    let (_stdio, control) = unpublished.publish().into_parts();
    debug_assert_eq!(control.owner(), owner);
    *command_slot = Some(ManagerCommandChannel { owner, sender });
    gate.phase = ManagerStartupPhase::Published { protocol_version };
    Ok(control)
}

/// Manages the sidecar process lifecycle
pub struct SidecarManager {
    /// Cloneable control for the exact generation owned by the supervisor actor.
    pub(crate) host_process: Option<HostProcessControl>,
    /// Channel to send commands to the writer task
    pub(crate) command_tx: Arc<Mutex<Option<ManagerCommandChannel>>>,
    /// Active request windows for routing events (with metadata for stale detection)
    active_requests: Arc<RwLock<HashMap<String, RequestMeta>>>,
    /// Whether the sidecar is running
    is_running: Arc<Mutex<bool>>,
    /// T3.1: Protocol version reported by sidecar (None until hello received)
    protocol_version: Arc<Mutex<Option<u32>>>,
}

impl SidecarManager {
    /// Create a new sidecar manager
    pub fn new() -> Self {
        SidecarManager {
            host_process: None,
            command_tx: Arc::new(Mutex::new(None)),
            active_requests: Arc::new(RwLock::new(HashMap::new())),
            is_running: Arc::new(Mutex::new(false)),
            protocol_version: Arc::new(Mutex::new(None)),
        }
    }

    /// A launch error can occur after the actor has adopted the raw child
    /// (notably when Windows cannot resume the suspended primary thread). Keep
    /// the exact control installed until cleanup proves Terminal; an
    /// Unconfirmed result must retain the spawn fence for a later retry.
    async fn reconcile_adopted_launch_failure(
        host_process: &mut Option<HostProcessControl>,
        command_tx: &Arc<Mutex<Option<ManagerCommandChannel>>>,
        is_running: &mut bool,
        owner: HostProcessOwner,
        failure: String,
        adopted: UnpublishedHostProcess,
    ) -> Result<(), String> {
        debug_assert_eq!(adopted.owner(), owner);
        let control = adopted.control();
        *host_process = Some(control.clone());
        *command_tx.lock().await = None;
        *is_running = true;

        // The armed lease queues the first exact-owner request; the explicit
        // request joins it and yields the authoritative terminal result.
        drop(adopted);
        match control.terminate(owner).await {
            Ok(receipt) if receipt.owner() == owner => {
                if host_process
                    .as_ref()
                    .is_some_and(|current| current.owner() == owner)
                {
                    *host_process = None;
                }
                *is_running = false;
                Err(failure)
            }
            Ok(receipt) => Err(format!(
                "{failure}; manager cleanup returned owner {} instead of {}",
                receipt.owner().get(),
                owner.get()
            )),
            Err(termination) => Err(format!(
                "{failure}; exact child termination was not confirmed: {termination}"
            )),
        }
    }

    /// Start the sidecar process
    pub async fn start(&mut self) -> Result<(), String> {
        let mut is_running = self.is_running.lock().await;
        if let Some(control) = self.host_process.as_ref().cloned() {
            if control.terminal_watch().borrow().is_terminal() {
                let owner = control.owner();
                clear_command_channel_for_owner(&mut *self.command_tx.lock().await, owner);
                self.host_process = None;
                *is_running = false;
            } else {
                // Running, terminating, and unconfirmed generations all retain
                // the spawn fence. A later start may reconcile only Terminal.
                *is_running = true;
                return Ok(());
            }
        } else if *is_running {
            return Ok(());
        }

        // Load .env file to ensure API keys are available
        load_dotenv();

        // Verify Node.js version (requires 20+)
        let node_bin = Self::verify_node_version().await?;

        // On Windows, verify Git Bash is available for Pi coding tools.
        #[cfg(target_os = "windows")]
        Self::verify_git_bash().await?;

        // Find the sidecar script
        let sidecar_path = Self::find_sidecar_path()?;

        // Get SDK auth configuration (proxy or direct API)
        let auth_config = get_sdk_auth_config()
            .map_err(|e| format!("Failed to configure SDK auth: {}", e))?;

        // Fetch config from proxy if in proxy mode (Langfuse, Exa, Firecrawl, etc.)
        let proxy_config = match &auth_config {
            SdkAuthConfig::Proxy { base_url, device_id } => {
                fetch_proxy_config(base_url, device_id).await
            }
            SdkAuthConfig::DirectApi { .. } => None,
        };

        // Build the command with bundled or system Node.js
        let mut cmd = Command::new(&node_bin);
        cmd.arg(&sidecar_path);

        // Configure authentication environment variables (Epic A1.3).
        // Publication-scoped hint: during the pre-vault-activation window the
        // UID-derived profile DB is not yet the publication, and a mismatched
        // hint fails the launch closed — which failed the whole credential
        // transaction on machines still booted on the legacy root DB.
        let db_path = crate::sidecar::config::launch_db_path_hint();
        let launch_view = configure_sidecar_env(
            &mut cmd,
            HostLaunchRole::Manager,
            &auth_config,
            proxy_config.as_ref(),
            db_path.as_deref(),
        )?;

        let birth = launch_view.birth;
        let process_generation = birth.generation;
        let owner = HostProcessOwner::new(process_generation)
            .map_err(|error| format!("Invalid manager host generation: {error}"))?;

        // Birth and actor adoption are synchronous. Install a cloneable
        // generation fence before the first await; the unpublished lease stays
        // armed until the existing protocol-v2 Hello is accepted.
        let mut unpublished = match spawn_supervised(cmd, owner) {
            Ok(unpublished) => unpublished,
            Err(error) => {
                let (source, adopted) = error.into_parts();
                let failure = format!("Failed to spawn supervised sidecar: {source}");
                if let Some(adopted) = adopted {
                    return Self::reconcile_adopted_launch_failure(
                        &mut self.host_process,
                        &self.command_tx,
                        &mut is_running,
                        owner,
                        failure,
                        adopted,
                    )
                    .await;
                }
                return Err(failure);
            }
        };
        let control = unpublished.control();
        self.host_process = Some(control.clone());
        *self.command_tx.lock().await = None;
        *is_running = true;

        let stdin = unpublished
            .stdio_mut()
            .take_stdin()
            .expect("supervised manager host must expose stdin exactly once");
        let stdout = unpublished
            .stdio_mut()
            .take_stdout()
            .expect("supervised manager host must expose stdout exactly once");
        let stderr = unpublished
            .stdio_mut()
            .take_stderr()
            .expect("supervised manager host must expose stderr exactly once");

        // Create command channel
        let (tx, rx) = mpsc::channel::<String>(100);
        let startup_gate = Arc::new(Mutex::new(ManagerStartupGate::new(owner)));

        // Spawn stdin writer task
        tokio::spawn(Self::stdin_writer(stdin, rx));

        // Spawn stdout reader task
        let active_requests = self.active_requests.clone();
        let protocol_version = Arc::new(Mutex::new(None));
        self.protocol_version = protocol_version.clone();
        let command_tx = self.command_tx.clone();
        tokio::spawn(Self::stdout_reader(
            stdout,
            active_requests,
            protocol_version,
            startup_gate.clone(),
            command_tx,
            control.clone(),
            owner,
            birth,
        ));

        // Spawn stderr reader task (just for logging)
        tokio::spawn(Self::stderr_reader(stderr, process_generation));

        let ready_deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut terminal = control.terminal_watch();
        let startup_failure = loop {
            match startup_gate.lock().await.phase {
                ManagerStartupPhase::Ready { protocol_version }
                    if protocol_version
                        == crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION =>
                {
                    if !matches!(
                        &*terminal.borrow(),
                        HostProcessStatus::Running { owner: running_owner }
                            if *running_owner == owner
                    ) {
                        break Some("manager stopped during protocol readiness".to_string());
                    }
                    break None;
                }
                ManagerStartupPhase::Ready { protocol_version } => {
                    break Some(format!(
                        "manager protocol version {protocol_version} is unsupported"
                    ));
                }
                ManagerStartupPhase::StdoutClosed => {
                    break Some("manager stdout closed during protocol readiness".to_string());
                }
                ManagerStartupPhase::Published { .. } => {
                    break Some(
                        "manager generation published before readiness handoff".to_string(),
                    );
                }
                ManagerStartupPhase::AwaitingHello => {}
            }
            if !matches!(
                &*terminal.borrow(),
                HostProcessStatus::Running { owner: running_owner } if *running_owner == owner
            ) {
                break Some("manager stopped before protocol readiness".to_string());
            }
            if tokio::time::Instant::now() >= ready_deadline {
                break Some("manager readiness timed out after 10 seconds".to_string());
            }

            tokio::select! {
                changed = terminal.changed() => {
                    if changed.is_err() {
                        break Some("manager supervisor closed before protocol readiness".to_string());
                    }
                }
                _ = tokio::time::sleep(std::time::Duration::from_millis(25)) => {}
            }
        };

        let mut unpublished = Some(unpublished);
        let publication = match startup_failure {
            Some(error) => Err(error),
            None => {
                let retained = unpublished
                    .take()
                    .expect("manager generation must remain unpublished until readiness");
                match publish_manager_generation(
                    &startup_gate,
                    &self.command_tx,
                    owner,
                    tx,
                    retained,
                )
                .await
                {
                    Ok(published) => Ok(published),
                    Err((error, retained)) => {
                        unpublished = Some(retained);
                        Err(error)
                    }
                }
            }
        };

        let published_control = match publication {
            Ok(published) => published,
            Err(error) => {
                // Dropping the lease sends the first exact-owner request. The
                // explicit request joins it and returns Terminal or typed
                // Unconfirmed; only Terminal permits clearing the generation.
                drop(
                    unpublished
                        .take()
                        .expect("failed manager publication must retain its armed lease"),
                );
                return match control.terminate(owner).await {
                    Ok(receipt) if receipt.owner() == owner => {
                        clear_command_channel_for_owner(
                            &mut *self.command_tx.lock().await,
                            owner,
                        );
                        self.host_process = None;
                        *is_running = false;
                        Err(error)
                    }
                    Ok(receipt) => Err(format!(
                        "{error}; manager cleanup returned owner {} instead of {}",
                        receipt.owner().get(),
                        owner.get()
                    )),
                    Err(termination) => Err(format!(
                        "{error}; exact child termination was not confirmed: {termination}"
                    )),
                };
            }
        };

        self.host_process = Some(published_control);
        *is_running = true;
        eprintln!("[sidecar] Manager host ready at generation {}", process_generation);

        Ok(())
    }

    /// Stop the sidecar process
    pub async fn stop(&mut self) -> Result<(), String> {
        let mut is_running = self.is_running.lock().await;
        // Fence writes before any cleanup await. Cancellation or Unconfirmed
        // termination must leave the exact generation retained and fenced.
        let Some(control) = self.host_process.as_ref().cloned() else {
            *self.command_tx.lock().await = None;
            *is_running = false;
            return Ok(());
        };
        let owner = control.owner();
        clear_command_channel_for_owner(&mut *self.command_tx.lock().await, owner);

        match control.terminate(owner).await {
            Ok(receipt) if receipt.owner() == owner => {
                if self
                    .host_process
                    .as_ref()
                    .is_some_and(|current| current.owner() == owner)
                {
                    self.host_process = None;
                }
                *is_running = false;
                Ok(())
            }
            Ok(receipt) => {
                *is_running = true;
                Err(format!(
                    "manager cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                ))
            }
            Err(error) => {
                *is_running = true;
                Err(error.to_string())
            }
        }
    }

    /// Send a command to the sidecar
    pub async fn send_command(&self, command: SidecarCommand) -> Result<(), String> {
        let control = self
            .host_process
            .as_ref()
            .ok_or_else(|| "Sidecar not running".to_string())?;
        let owner = control.owner();
        if !matches!(
            &*control.terminal_watch().borrow(),
            HostProcessStatus::Running { owner: running_owner } if *running_owner == owner
        ) {
            return Err("Sidecar not running".to_string());
        }

        let json = serde_json::to_string(&command)
            .map_err(|e| format!("Failed to serialize command: {}", e))?;

        let command_tx = self.command_tx.lock().await;
        let channel = command_tx
            .as_ref()
            .filter(|channel| channel.owner == owner)
            .ok_or_else(|| "Sidecar not running".to_string())?;

        // Keep enqueue and exact-owner validation in one non-awaiting critical
        // section. Awaiting bounded capacity here would prevent EOF/stop from
        // taking this mutex to revoke the generation's write authority.
        channel
            .sender
            .try_send(json)
            .map_err(|e| format!("Failed to send command: {}", e))?;

        Ok(())
    }

    /// Register a window to receive events for a request
    /// Returns error if request_id is already registered (prevents race conditions)
    pub async fn register_request(
        &self,
        request_id: String,
        conversation_id: String,
        window: Window,
    ) -> Result<(), String> {
        let control = self
            .host_process
            .as_ref()
            .ok_or_else(|| "Sidecar not running".to_string())?;
        let owner = control.owner();
        if !matches!(
            &*control.terminal_watch().borrow(),
            HostProcessStatus::Running { owner: running_owner } if *running_owner == owner
        ) {
            return Err("Sidecar not running".to_string());
        }
        let command_tx = self.command_tx.lock().await;
        if !command_tx
            .as_ref()
            .is_some_and(|channel| channel.owner == owner)
        {
            return Err("Sidecar not running".to_string());
        }
        let mut requests = self.active_requests.write().await;

        if requests.contains_key(&request_id) {
            return Err(format!("Request ID {} already registered", request_id));
        }

        requests.insert(
            request_id,
            RequestMeta {
                window,
                conversation_id,
                registered_at: std::time::Instant::now(),
                owner,
            },
        );
        Ok(())
    }

    /// Unregister a request
    pub async fn unregister_request(&self, request_id: &str) {
        let Some(owner) = self.host_process.as_ref().map(HostProcessControl::owner) else {
            return;
        };
        let mut requests = self.active_requests.write().await;
        remove_generation_entry(&mut requests, request_id, owner);
    }

    /// Find the sidecar script path
    pub(crate) fn find_sidecar_path() -> Result<String, String> {
        let project_root = resolve_project_root()?;
        let sidecar_path = resolve_sidecar_entry(&project_root)?;
        eprintln!("[sidecar] Entry script: {}", sidecar_path.display());
        log::debug!(
            "[sidecar] Found inside selected runtime root: {}",
            sidecar_path.display()
        );
        Ok(sidecar_path.to_string_lossy().to_string())
    }

    /// Verify that Node.js is available (bundled or system) and is version 20+.
    /// resolve_node_binary() handles both path resolution and version checking
    /// for bundled candidates and system PATH fallback.
    pub(crate) async fn verify_node_version() -> Result<PathBuf, String> {
        let node = resolve_node_binary()?;
        log::info!("[sidecar] Node.js binary verified: {}", node.display());
        Ok(node)
    }

    /// Verify that Git Bash is available on Windows for Pi coding tools.
    #[cfg(target_os = "windows")]
    pub(crate) async fn verify_git_bash() -> Result<(), String> {
        let output = Command::new("where")
            .env_clear()
            .arg("bash")
            .output()
            .await
            .map_err(|_| {
                "Git Bash not found. Orion's Pi coding tools require Git for Windows.\n\
                 Install from: https://gitforwindows.org/\n\
                 After installation, restart Orion."
                    .to_string()
            })?;

        if !output.status.success() {
            return Err(
                "Git Bash not found. Orion's Pi coding tools require Git for Windows.\n\
                 Install from: https://gitforwindows.org/\n\
                 After installation, restart Orion."
                    .to_string(),
            );
        }

        log::info!("[sidecar] Git Bash verified on Windows");
        Ok(())
    }

    /// Task that writes commands to stdin
    pub(crate) async fn stdin_writer(
        mut stdin: tokio::process::ChildStdin,
        mut rx: mpsc::Receiver<String>,
    ) {
        while let Some(command) = rx.recv().await {
            let line = format!("{}\n", command);
            if let Err(e) = stdin.write_all(line.as_bytes()).await {
                log::warn!("[sidecar] Failed to write to stdin: {}", e);
                break;
            }
            if let Err(e) = stdin.flush().await {
                log::warn!("[sidecar] Failed to flush stdin: {}", e);
                break;
            }
        }
        log::debug!("[sidecar] stdin writer shutting down");
    }

    /// Task that reads events from stdout
    async fn stdout_reader<R>(
        stdout: R,
        active_requests: Arc<RwLock<HashMap<String, RequestMeta>>>,
        protocol_version: Arc<Mutex<Option<u32>>>,
        startup_gate: Arc<Mutex<ManagerStartupGate>>,
        command_tx: Arc<Mutex<Option<ManagerCommandChannel>>>,
        control: HostProcessControl,
        owner: HostProcessOwner,
        birth: super::config::HostBirthSnapshotV1,
    ) where
        R: AsyncRead + Unpin,
    {
        use super::host_protocol::{
            HostProtocolTransition, HostProtocolValidator, HostRuntimeLifetimeValidator,
        };

        let reader = BufReader::new(stdout);
        let mut lines = reader.lines();

        // Protocol 3: the first two lines MUST be the exact birth-attested
        // hello/ready pair for this generation. The startup gate opens only
        // after the full validated handshake, so generation publication can
        // never race ahead of the child's birth publication. Any rejection
        // falls through to the shared EOF cleanup below (gate close + write
        // authority revocation + supervisor cleanup rendezvous).
        let mut validator = HostProtocolValidator::new(&birth);
        let attested = 'handshake: {
            let hello_line = match lines.next_line().await {
                Ok(Some(line)) => line,
                _ => break 'handshake false,
            };
            match validator.accept_json(&hello_line) {
                Ok(HostProtocolTransition::HelloAccepted) => {
                    if let Ok(event) = serde_json::from_str::<SidecarEvent>(&hello_line) {
                        Self::route_event(&active_requests, &protocol_version, owner, event).await;
                    }
                }
                result => {
                    log::warn!(
                        "[sidecar] manager hello attestation rejected ({result:?}) for generation {}",
                        owner.get()
                    );
                    break 'handshake false;
                }
            }
            let ready_line = match lines.next_line().await {
                Ok(Some(line)) => line,
                _ => break 'handshake false,
            };
            match validator.accept_json(&ready_line) {
                Ok(HostProtocolTransition::ReadyAccepted) => true,
                result => {
                    log::warn!(
                        "[sidecar] manager ready attestation rejected ({result:?}) for generation {}",
                        owner.get()
                    );
                    false
                }
            }
        };

        if attested {
            startup_gate
                .lock()
                .await
                .observe_hello(owner, crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION);

            // A2.2 lifecycle policy: the runtime validator is sticky
            // fail-closed — a malformed line, a repeated hello/ready, or an
            // undecodable known event ends this generation's read authority.
            // Breaking to the shared cleanup below revokes its write
            // authority, drains its generation-bound requests, and joins the
            // exact-owner supervisor, which terminates the still-live child.
            let mut runtime_validator = HostRuntimeLifetimeValidator::new();
            while let Ok(Some(line)) = lines.next_line().await {
                log::trace!("[sidecar] RECEIVED LINE: {}", line);

                let event = match runtime_validator.accept_json::<SidecarEvent>(&line) {
                    Ok(event) => event,
                    Err(error) => {
                        log::warn!(
                            "[sidecar] child diagnostic: role=manager generation={} event=runtime_lifetime_violation kind={} bytes={}",
                            owner.get(),
                            error.as_str(),
                            line.len()
                        );
                        break;
                    }
                };

                // Strict typed parsing stays forward-compatible: an unknown
                // future event tag is tolerated (and never routed); only
                // structurally invalid traffic is a violation.
                if matches!(event, SidecarEvent::Unknown) {
                    log::debug!(
                        "[sidecar] child diagnostic: role=manager generation={} event=unknown_event_ignored",
                        owner.get()
                    );
                    continue;
                }

                // Route the event to the appropriate window
                Self::route_event(&active_requests, &protocol_version, owner, event).await;
            }
        }

        // EOF and publication share one owner-bound linearization gate. Keep
        // lock order startup gate -> command slot: EOF either closes before
        // publication, or observes and revokes the already-published channel.
        {
            let mut gate = startup_gate.lock().await;
            gate.close_stdout(owner);
            clear_command_channel_for_owner(&mut *command_tx.lock().await, owner);
        }

        // Synthesize terminal error events only for this reader generation.
        // A delayed stale EOF must never drain replacement requests.
        {
            let mut requests = active_requests.write().await;
            let orphaned = take_generation_entries(&mut requests, owner);
            let orphan_count = orphaned.len();
            if orphan_count > 0 {
                log::warn!(
                    "[sidecar] stdout reader shutting down, draining {} orphaned request(s)",
                    orphan_count
                );
            }
            for (request_id, meta) in orphaned {
                log::warn!(
                    "[sidecar] Emitting synthetic crash error for request {} (conversation: {})",
                    request_id,
                    meta.conversation_id
                );
                let _ = meta.window.emit(
                    "orion://session/error",
                    serde_json::json!({
                        "conversationId": meta.conversation_id,
                        "requestId": request_id,
                        "code": "SIDECAR_CRASHED",
                        "message": "Sidecar process exited unexpectedly",
                        "recoverable": false,
                    }),
                );
            }
        }

        log::debug!("[sidecar] stdout reader shutting down");

        // EOF is not process-tree absence. Join the exact-owner supervisor so
        // the actor reaps the child and verifies its platform boundary.
        match control.terminate(owner).await {
            Ok(receipt) if receipt.owner() == owner => {
                log::debug!(
                    "[sidecar] manager generation {} terminated after stdout EOF",
                    owner.get()
                );
            }
            Ok(receipt) => {
                log::error!(
                    "[sidecar] manager stdout cleanup returned owner {} instead of {}",
                    receipt.owner().get(),
                    owner.get()
                );
            }
            Err(error) => {
                log::error!(
                    "[sidecar] manager generation {} cleanup after stdout EOF was unconfirmed: {}",
                    owner.get(),
                    error
                );
            }
        }
    }

    /// Task that reads stderr (for logging). Emits sanitized metadata only:
    /// manager child stderr crosses the same trust boundary as the other host
    /// roles and can carry secret material.
    async fn stderr_reader<R>(stderr: R, process_generation: u64)
    where
        R: AsyncRead + Unpin,
    {
        let reader = BufReader::new(stderr);
        let mut lines = reader.lines();

        while let Ok(Some(line)) = lines.next_line().await {
            log::debug!(
                "[sidecar-log] {}",
                super::host_protocol::sanitized_host_stderr_metadata(
                    super::config::HostProtocolRole::Manager,
                    process_generation,
                    line.len(),
                )
            );
        }
    }

    /// Route an event to the appropriate window
    /// TIGER-3 FIX: Cleans up request after Complete/Error to prevent memory leak
    async fn route_event(
        active_requests: &Arc<RwLock<HashMap<String, RequestMeta>>>,
        stored_protocol_version: &Arc<Mutex<Option<u32>>>,
        owner: HostProcessOwner,
        event: SidecarEvent,
    ) {
        match &event {
            SidecarEvent::Hello { protocol_version, sdk_version, sidecar_version, .. } => {
                // T3.1: Store protocol version for later diagnostics
                *stored_protocol_version.lock().await = Some(*protocol_version);
                if *protocol_version != crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION {
                    log::warn!(
                        "[sidecar] Protocol version mismatch! Got {}, expected {}. SDK: {}, Sidecar: {}",
                        protocol_version, crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION, sdk_version, sidecar_version
                    );
                } else {
                    log::info!(
                        "[sidecar] Protocol v{} handshake OK (SDK: {}, Sidecar: {})",
                        protocol_version, sdk_version, sidecar_version
                    );
                }
                return;
            }
            SidecarEvent::Pong => {
                // Pong is not request-specific
                return;
            }
            SidecarEvent::FeedbackCreated { ref trace_id, rating, .. } => {
                log::debug!("[sidecar] Feedback created: trace={}, rating={}", trace_id, rating);
                return;
            }
            SidecarEvent::FeedbackError { ref message } => {
                log::warn!("[sidecar] Feedback error: {}", message);
                return;
            }
            _ => {}
        }

        // Get request ID
        let request_id = match &event {
            // Consumed by the reader's unknown-tag arm; never routed.
            SidecarEvent::Unknown => return,
            SidecarEvent::Text { id, .. } => id,
            SidecarEvent::Thinking { id, .. } => id,
            SidecarEvent::ToolStarting { id, .. } => id,
            SidecarEvent::ToolStart { id, .. } => id,
            // IMPL-031: partial canvas tool-input fragment
            SidecarEvent::ToolInputDelta { id, .. } => id,
            SidecarEvent::ToolComplete { id, .. } => id,
            SidecarEvent::ToolProgress { id, .. } => id,
            SidecarEvent::UsageUpdate { id, .. } => id,
            SidecarEvent::ContextTokens { id, .. } => id,
            SidecarEvent::Complete { id, .. } => id,
            SidecarEvent::Error { id, .. } => id,
            // #587 Phase A (B4): permission prompts are registered in
            // AppState.pending_permissions and answered via the registry
            // (`registry/routing.rs` + `commands/permission.rs`) ONLY. No
            // request is ever registered on the legacy manager, so this path
            // could emit a prompt the app can never answer. Retired.
            SidecarEvent::PermissionRequest { .. } => return,
            SidecarEvent::PermissionPrepared { id, .. } => id,
            SidecarEvent::SessionLineagePrepared { id, .. } => id,
            SidecarEvent::PiProjectSwitchArchived { id, .. } => id,
            SidecarEvent::AccessPolicyDiagnostics { id, .. } => id,
            SidecarEvent::HookError { id, .. } => id,
            SidecarEvent::SubagentStart { id, .. } => id,
            SidecarEvent::SubagentComplete { id, .. } => id,
            SidecarEvent::ParaSync { id, .. } => id,
            SidecarEvent::TaskDataChanged { ref id, .. } => id,
            // Epic A5: Slash commands discovered
            SidecarEvent::CommandsDiscovered { id, .. } => id,
            // Phase 4: Plugin skills discovered
            SidecarEvent::PluginSkillsDiscovered { id, .. } => id,
            // Phase 3: Compact boundary event
            SidecarEvent::CompactBoundary { id, .. } => id,
            // Compacting status event
            SidecarEvent::Compacting { ref id, .. } => id,
            // Task 8: File checkpointing events
            SidecarEvent::UserMessageTracked { id, .. } => id,
            SidecarEvent::RewindResult { id, .. } => id,
            // AskUserQuestion: Question request for user input
            SidecarEvent::QuestionRequest { id, .. } => id,
            // SDK 0.2.15: Query cancelled via close()
            SidecarEvent::Cancelled { id, .. } => id,
            // Phase 5: Project auto-select
            SidecarEvent::ProjectContextChange { id, .. } => id,
            // Billing Phase 2: AI-generated session title
            SidecarEvent::TitleGenerated { id, .. } => id,
            // SDK 0.2.45+: Subagent task events
            SidecarEvent::TaskStarted { id, .. } => id,
            SidecarEvent::TaskProgress { id, .. } => id,
            SidecarEvent::TaskNotification { id, .. } => id,
            // SDK 0.2.63: Runtime agent discovery
            SidecarEvent::AgentsDiscovered { id, .. } => id,
            // SDK 0.2.45: Rate limit event
            SidecarEvent::RateLimited { id, .. } => id,
            // Phase 3 (Billing): Balance warning
            SidecarEvent::BalanceWarning { id, .. } => id,
            // CCW (Claude Code Workflows) events — F-003b: renamed to Orion*Update
            SidecarEvent::OrionFlowUpdate { id, .. } => id,
            SidecarEvent::OrionQueueUpdate { id, .. } => id,
            SidecarEvent::OrionLoopUpdate { id, .. } => id,
            // F-003 IMPL-006: legacy `CcwCliOutput` deleted — CLI output
            // arrives as `OrionCliOutput` (handled in the F-003 IR Event
            // Layer block below as a defensive `return`).
            SidecarEvent::DelegationComplete { id, .. } => id,
            // PARA Pipeline events (Plan F)
            SidecarEvent::TaskPipelineUpdate { id, .. } => id,
            SidecarEvent::ParaTaskProgress { id, .. } => id,
            SidecarEvent::QueueUpdate { id, .. } => id,
            // Epic 6: Memory invoke handled by registry, skip in legacy manager
            SidecarEvent::InvokeMemoryRequest { .. } => return,
            // T3.1: Hello handled above, Pong is no-op
            SidecarEvent::Hello { .. } => return,
            // 3B-A1: Ready is only emitted by attested protocol-3 hosts; the
            // legacy manager path never consumes it (validated in host_protocol).
            SidecarEvent::Ready { .. } => return,
            SidecarEvent::FeedbackCreated { .. } => return, // Handled above
            SidecarEvent::FeedbackError { .. } => return, // Handled above
            SidecarEvent::PluginResult { .. } => return, // Handled by registry routing
            SidecarEvent::AutopilotFired { .. }
            | SidecarEvent::AutopilotProposalAccepted { .. }
            | SidecarEvent::AutopilotProposalDismissed { .. } => return,
            SidecarEvent::TaskPromptGenerated { .. } => return, // Handled by registry routing
            SidecarEvent::CanvasBridgeToolResult { .. } => return, // IMPL-019c: handled by registry routing
            SidecarEvent::McpOAuthFlowStarted { .. } => return,
            SidecarEvent::McpOAuthDisconnected { .. } => return,
            SidecarEvent::McpOAuthReset { .. } => return,
            SidecarEvent::McpOAuthSuccess { .. } => return,
            SidecarEvent::McpOAuthError { .. } => return,
            SidecarEvent::McpOAuthLaunchBrowser { .. } => return,
            SidecarEvent::McpOAuthRedirect { .. } => return,
            SidecarEvent::McpOAuthStatusList { .. } => return,
            SidecarEvent::McpOAuthStatus { .. } => return,
            // VAL-003: Codex OAuth events are window-broadcast / browser-opened
            // by registry routing and never reach the legacy manager path.
            SidecarEvent::CodexOAuthLaunchBrowser { .. } => return,
            SidecarEvent::CodexOAuthProgress { .. } => return,
            SidecarEvent::CodexOAuthComplete { .. } => return,
            SidecarEvent::CodexOAuthError { .. } => return,
            SidecarEvent::CodexOAuthDisconnected { .. } => return,
            SidecarEvent::AnthropicOAuthLaunchBrowser { .. } => return,
            SidecarEvent::AnthropicOAuthProgress { .. } => return,
            SidecarEvent::AnthropicOAuthComplete { .. } => return,
            SidecarEvent::AnthropicOAuthError { .. } => return,
            SidecarEvent::AnthropicOAuthDisconnected { .. } => return,
            // P5.2 (G8): handled by registry routing (seed + broadcast / id-routed)
            SidecarEvent::McpToolsDiscovered { .. } => return,
            SidecarEvent::McpServerToolsList { .. } => return,
            SidecarEvent::Pong => return,
            SidecarEvent::Telemetry { .. } => return, // Handled by registry routing
            SidecarEvent::ContextSummaryUpdated { id, .. } => id,
            SidecarEvent::Notification { id, .. } => id,
            // Pi multi-model: emitted by switch_model tool, handled by routing.rs
            SidecarEvent::ModelChange { id, .. } => id,
            // Stage D (PLAN-agent-picker-selection-fix): agent-bind feedback,
            // handled by routing.rs (orion://agent/bind-result)
            SidecarEvent::AgentBindResult { id, .. } => id,
            // IMPL-007: SessionBroadcast handled by registry routing only (broadcast
            // to all windows). Legacy manager has no per-conversation context for it.
            SidecarEvent::SessionBroadcast { .. } => return,
            // IMPL-4: CronRunEvent is only produced by the cron-service sidecar
            // (not the Claude SDK sidecar). It's routed by cron_service.rs's
            // stdout_reader directly to the `orion://cron/update` channel and
            // never reaches the legacy manager's per-conversation path. Bail out
            // defensively in case the enum variant is ever deserialized here.
            SidecarEvent::CronRunEvent { .. } => return,
            // IMPL-002 (WFS-multica-backend-port): Task run events are
            // handled by the new per-conversation routing (registry/routing.rs)
            // which broadcasts across all windows. Legacy manager path
            // should never see them, but cover exhaustively.
            SidecarEvent::TaskRunCreated { .. } => return,
            SidecarEvent::TaskRunStatusChanged { .. } => return,
            SidecarEvent::TaskRunMessageAppended { .. } => return,
            // IMPL-012 (WFS-agent-folder-unification): AgentsReloaded is
            // window-broadcast by registry/routing.rs and never reaches the
            // legacy manager path. Arm exists for exhaustiveness.
            SidecarEvent::AgentsReloaded { .. } => return,
            // arch-001 fix: AgentMigrationComplete is also window-broadcast.
            SidecarEvent::AgentMigrationComplete { .. } => return,
            // VAL-031: ByokCredentialFailure is window-broadcast by
            // registry/routing.rs and never reaches the legacy manager path.
            SidecarEvent::ByokCredentialFailure { .. } => return,
            // F-003 IR Event Layer (IMPL-004): typed CLI output variants.
            // The legacy manager path is being supplanted by registry/
            // routing.rs's `route_event_to_window` per-conversation path,
            // which IMPL-004 wires for these variants. Defensive no-op
            // here for exhaustive matching.
            SidecarEvent::OrionAgentMessage { .. } => return,
            SidecarEvent::OrionThought { .. } => return,
            SidecarEvent::OrionToolCall { .. } => return,
            SidecarEvent::OrionToolResult { .. } => return,
            SidecarEvent::OrionProgress { .. } => return,
            SidecarEvent::OrionMetadata { .. } => return,
            SidecarEvent::OrionStdout { .. } => return,
            SidecarEvent::OrionCliOutput { .. } => return,
        };

        // TIGER-3 FIX: Check if this is a terminal event (requires cleanup after emit)
        let is_terminal = matches!(
            &event,
            SidecarEvent::Complete { .. } | SidecarEvent::Error { .. } | SidecarEvent::Cancelled { .. }
        );
        let request_id_owned = request_id.clone(); // Clone for use after lock drop

        // Emit event while holding read lock
        {
            let requests = active_requests.read().await;
            log::trace!(
                "[sidecar] Looking for request_id: {} in {} active requests",
                request_id,
                requests.len()
            );

            if let Some(meta) = generation_entry(&requests, request_id, owner) {
                log::trace!("[sidecar] Found window for request_id: {}", request_id);
                // Emit the appropriate Tauri event
                let result = match &event {
                    // Consumed by the reader's unknown-tag arm; never emitted.
                    SidecarEvent::Unknown => return,
                    SidecarEvent::Text {
                        id,
                        content,
                        is_partial,
                        parent_tool_use_id,
                    } => meta.window.emit(
                        "orion://message/chunk",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://message/chunk",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://tool/starting",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://tool/start",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                            "toolId": tool_id,
                            "name": name,
                            "input": input,
                            "parentToolUseId": parent_tool_use_id,
                        }),
                    ),
                    // IMPL-031: forward partial canvas tool-input JSON fragments.
                    SidecarEvent::ToolInputDelta {
                        id,
                        tool_id,
                        partial_json,
                        parent_tool_use_id,
                    } => meta.window.emit(
                        "orion://tool/input-delta",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                            "toolId": tool_id,
                            "partialJson": partial_json,
                            "parentToolUseId": parent_tool_use_id,
                        }),
                    ),
                    SidecarEvent::UsageUpdate { id, output_tokens } => meta.window.emit(
                        "orion://usage/update",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                            "outputTokens": output_tokens,
                        }),
                    ),
                    SidecarEvent::ContextTokens { id, input_tokens } => meta.window.emit(
                        "orion://context/tokens",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://tool/complete",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://tool/progress",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://session/complete",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                            // Real engine context window — gauge denominator. SECOND
                            // dual-re-emit site (cargo enforces the destructure above
                            // but NOT this json! key — keep in sync with routing.rs).
                            "contextWindow": context_window,
                            // Spec 7 (B3/M4): REAL Pi runtime session id (dual
                            // re-emit — keep in sync with routing.rs).
                            "runtimeSessionId": runtime_session_id,
                            "runtimeKind": runtime_kind,
                            "legacySdkSessionId": legacy_sdk_session_id,
                        }),
                    ),
                    SidecarEvent::Cancelled { id } => meta.window.emit(
                        "orion://session/cancelled",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                        }),
                    ),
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
                        if code == "PI_TOOL_SURFACE_MISMATCH" {
                            if let Some(ref evidence) = diagnostic {
                                crate::commands::audit::log_tool_surface_mismatch(id, evidence);
                            }
                        }
                        meta.window.emit(
                            "orion://session/error",
                            serde_json::json!({
                                "conversationId": meta.conversation_id,
                                "requestId": id,
                                "code": code,
                                "message": message,
                                "recoverable": recoverable,
                                // ISS-20260424-001 (Tier 1): forward upstream Pi
                                // provider error context. Null on Claude SDK path.
                                "upstreamErrorMessage": upstream_error_message,
                                "upstreamErrorCode": upstream_error_code,
                                "provider": provider,
                                "model": model,
                                "diagnostic": diagnostic,
                            }),
                        )
                    }
                    // Permission requests never reach this arm: the request-id
                    // match above returns early (#587 Phase A, B4). Kept only
                    // for exhaustive matching.
                    SidecarEvent::PermissionRequest { .. } => Ok(()),
                    // Epic A5: Hook error events
                    SidecarEvent::HookError {
                        id,
                        hook_name,
                        error_code,
                        duration_ms,
                        stderr,
                    } => meta.window.emit(
                        "orion://hook/event",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://subagent/start",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://subagent/complete",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                            log::warn!("[PARA] Sidecar error for {}: {}", file_path, err);
                            return;
                        }
                        let payload = serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                            "entityType": entity_type,
                            "filePath": file_path,
                            "fileMtime": file_mtime,
                        });
                        meta.window.emit(
                            "orion://para/sync",
                            payload,
                        )
                    }
                    SidecarEvent::PermissionPrepared { .. } => Ok(()),
                    SidecarEvent::AccessPolicyDiagnostics { .. } => Ok(()),
                    // Phase 3A: Direct task-data-changed notification
                    SidecarEvent::TaskDataChanged { id, action, task_id } => {
                        meta.window.emit(
                            "orion://task/changed",
                            serde_json::json!({
                                "conversationId": meta.conversation_id,
                                "requestId": id,
                                "action": action,
                                "taskId": task_id,
                            }),
                        )
                    }
                    // Epic A5: Slash commands discovered (emit to frontend)
                    SidecarEvent::CommandsDiscovered { id, commands } => {
                        meta.window.emit(
                            "commands-discovered",
                            serde_json::json!({
                                "conversationId": meta.conversation_id,
                                "requestId": id,
                                "commands": commands,
                            }),
                        )
                    }
                    // Phase 4: Plugin skills discovered for autocomplete
                    SidecarEvent::PluginSkillsDiscovered { id, plugin_skills } => {
                        meta.window.emit(
                            "orion://plugin/skills-discovered",
                            serde_json::json!({
                                "conversationId": meta.conversation_id,
                                "requestId": id,
                                "pluginSkills": plugin_skills,
                            }),
                        )
                    }
                    // Phase 3: Compact boundary event (emit to frontend)
                    SidecarEvent::CompactBoundary { id, pre_tokens, trigger } => {
                        meta.window.emit(
                            "compact-boundary",
                            serde_json::json!({
                                "conversationId": meta.conversation_id,
                                "requestId": id,
                                "preTokens": pre_tokens,
                                "trigger": trigger,
                            }),
                        )
                    }
                    // Compacting status event
                    SidecarEvent::Compacting { id } => {
                        meta.window.emit(
                            "compacting",
                            serde_json::json!({
                                "conversationId": meta.conversation_id,
                                "requestId": id,
                            }),
                        )
                    }
                    // Task 8: File checkpointing - user message tracked
                    SidecarEvent::UserMessageTracked {
                        id,
                        user_message_id,
                        timestamp,
                    } => meta.window.emit(
                        "orion://checkpoint/tracked",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    } => meta.window.emit(
                        "orion://checkpoint/rewind-result",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                        conversation_id,
                        questions,
                    } => meta.window.emit(
                        "orion://question/request",
                        serde_json::json!({
                            "requestId": id,
                            "questionRequestId": request_id,
                            "conversationId": conversation_id,
                            "questions": questions,
                        }),
                    ),
                    // Phase 5: Project auto-select
                    SidecarEvent::ProjectContextChange {
                        id,
                        project_path,
                        project_slug,
                        action,
                    } => meta.window.emit(
                        "orion://project/context-change",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                            "projectPath": project_path,
                            "projectSlug": project_slug,
                            "action": action,
                        }),
                    ),
                    // Billing Phase 2: AI-generated session title
                    SidecarEvent::TitleGenerated { id, title } => meta.window.emit(
                        "orion://session/title-generated",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                            "title": title,
                        }),
                    ),
                    // SDK 0.2.45+: Subagent task events
                    SidecarEvent::TaskStarted {
                        id, task_id, tool_use_id, description, task_type,
                    } => meta.window.emit(
                        "orion://task/started",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
                            "requestId": id,
                            "taskId": task_id,
                            "toolUseId": tool_use_id,
                            "description": description,
                            "taskType": task_type,
                        }),
                    ),
                    SidecarEvent::TaskProgress {
                        id, task_id, tool_use_id, description,
                        total_tokens, tool_uses, duration_ms,
                        last_tool_name, summary,
                    } => meta.window.emit(
                        "orion://task/progress",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                        id, task_id, tool_use_id, status, summary,
                        output_file, session_id, total_tokens, tool_uses, duration_ms,
                    } => meta.window.emit(
                        "orion://task/notification",
                        serde_json::json!({
                            "conversationId": meta.conversation_id,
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
                    // SDK 0.2.63: Runtime agent discovery
                    SidecarEvent::AgentsDiscovered { id, agents } => {
                        let payload = serde_json::json!({
                            "requestId": id,
                            "agents": agents,
                        });
                        meta.window.emit("orion://agents/discovered", &payload)
                    }
                    // SDK 0.2.45: Rate limit event
                    SidecarEvent::RateLimited { status, resets_at, rate_limit_type, utilization, .. } => {
                        let payload = serde_json::json!({
                            "requestId": request_id,
                            "status": status,
                            "resetsAt": resets_at,
                            "rateLimitType": rate_limit_type,
                            "utilization": utilization,
                        });
                        meta.window.emit("orion://session/rate-limited", &payload)
                    }
                    // Phase 3 (Billing): Balance warning event
                    SidecarEvent::BalanceWarning { level, message, balance, included, .. } => {
                        meta.window.emit(
                            "orion://billing/balance-warning",
                            serde_json::json!({
                                "requestId": request_id,
                                "level": level,
                                "message": message,
                                "balance": balance,
                                "included": included,
                            }),
                        )
                    }
                    // Epic 6: Memory invoke handled by registry (unreachable here)
                    SidecarEvent::InvokeMemoryRequest { .. } => Ok(()),
                    SidecarEvent::Hello { .. } => Ok(()),
                    // 3B-A1: attested-host handshake; never emitted on the legacy path
                    SidecarEvent::Ready { .. } => Ok(()),
                    SidecarEvent::FeedbackCreated { .. } => Ok(()),
                    SidecarEvent::FeedbackError { .. } => Ok(()),
                    SidecarEvent::PluginResult { .. } => Ok(()), // Handled by registry routing
                    SidecarEvent::AutopilotFired { .. }
                    | SidecarEvent::AutopilotProposalAccepted { .. }
                    | SidecarEvent::AutopilotProposalDismissed { .. } => Ok(()),
                    SidecarEvent::TaskPromptGenerated { .. } => Ok(()), // Handled by registry routing
                    SidecarEvent::CanvasBridgeToolResult { .. } => Ok(()), // IMPL-019c: handled by registry routing
                    SidecarEvent::McpOAuthFlowStarted { .. } => Ok(()),
                    SidecarEvent::McpOAuthDisconnected { .. } => Ok(()),
                    SidecarEvent::McpOAuthReset { .. } => Ok(()),
                    SidecarEvent::McpOAuthSuccess { .. } => Ok(()),
                    SidecarEvent::McpOAuthError { .. } => Ok(()),
                    SidecarEvent::McpOAuthLaunchBrowser { .. } => Ok(()),
                    SidecarEvent::McpOAuthRedirect { .. } => Ok(()),
                    SidecarEvent::McpOAuthStatusList { .. } => Ok(()),
                    SidecarEvent::McpOAuthStatus { .. } => Ok(()),
                    // VAL-003: Codex OAuth — browser-opened / window-broadcast by registry routing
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
                    // P5.2 (G8): handled by registry routing (seed + broadcast / id-routed)
                    SidecarEvent::McpToolsDiscovered { .. } => Ok(()),
                    SidecarEvent::McpServerToolsList { .. } => Ok(()),
                    // CCW events — pass through to routing.rs handler (F-003b: renamed)
                    SidecarEvent::OrionFlowUpdate { .. } => Ok(()),
                    SidecarEvent::OrionQueueUpdate { .. } => Ok(()),
                    SidecarEvent::OrionLoopUpdate { .. } => Ok(()),
                    // F-003 IMPL-006: `CcwCliOutput` deleted; CLI output
                    // arrives as `OrionCliOutput` (handled below).
                    SidecarEvent::DelegationComplete { .. } => Ok(()),
                    // PARA Pipeline events — pass through to routing.rs handler
                    SidecarEvent::TaskPipelineUpdate { .. } => Ok(()),
                    SidecarEvent::ParaTaskProgress { .. } => Ok(()),
                    SidecarEvent::QueueUpdate { .. } => Ok(()),
                    SidecarEvent::Pong => Ok(()),
                    SidecarEvent::Telemetry { .. } => Ok(()),
                    // IMPL-009 (WFS-harness-grade-continuity-2026-05-27): legacy manager
                    // path also forwards the OPTIONAL `continuity` snapshot. Mirrors
                    // registry/routing.rs — the two emit paths must stay in lockstep so
                    // either codepath reaching this variant produces an identical wire
                    // payload to the frontend.
                    SidecarEvent::ContextSummaryUpdated { id, conversation_id, summary, continuity } => {
                        meta.window.emit(
                            "context-summary-updated",
                            serde_json::json!({
                                "conversationId": conversation_id,
                                "requestId": id,
                                "summary": summary,
                                "continuity": continuity,
                            }),
                        )
                    }
                    SidecarEvent::Notification { id, title, message, notification_type } => {
                        meta.window.emit(
                            "orion://notification",
                            serde_json::json!({
                                "requestId": id,
                                "title": title,
                                "message": message,
                                "notificationType": notification_type,
                            }),
                        )
                    }
                    // Pi multi-model: handled by registry/routing.rs — no-op in legacy manager
                    SidecarEvent::ModelChange { .. } => Ok(()),
                    // Stage D: agent-bind feedback handled by registry/routing.rs — no-op here
                    SidecarEvent::AgentBindResult { .. } => Ok(()),
                    // IMPL-007: SessionBroadcast handled by registry/routing.rs — no-op here
                    SidecarEvent::SessionBroadcast { .. } => Ok(()),
                    // IMPL-4: CronRunEvent is cron-service only (different sidecar
                    // process with its own stdout reader). Defensive no-op here.
                    SidecarEvent::CronRunEvent { .. } => Ok(()),
                    // IMPL-002 (WFS-multica-backend-port): see above.
                    SidecarEvent::TaskRunCreated { .. } => Ok(()),
                    SidecarEvent::TaskRunStatusChanged { .. } => Ok(()),
                    SidecarEvent::TaskRunMessageAppended { .. } => Ok(()),
                    // IMPL-012 (WFS-agent-folder-unification): see above.
                    SidecarEvent::AgentsReloaded { .. } => Ok(()),
                    // arch-001 fix: AgentMigrationComplete is also window-broadcast.
                    SidecarEvent::AgentMigrationComplete { .. } => Ok(()),
                    // VAL-031: ByokCredentialFailure is also window-broadcast.
                    SidecarEvent::ByokCredentialFailure { .. } => Ok(()),
                    // F-003 IR Event Layer (IMPL-004): typed CLI output
                    // variants are routed by registry/routing.rs, not the
                    // legacy manager emit path. Defensive Ok(()) here for
                    // exhaustive-match compile.
                    SidecarEvent::OrionAgentMessage { .. } => Ok(()),
                    SidecarEvent::OrionThought { .. } => Ok(()),
                    SidecarEvent::OrionToolCall { .. } => Ok(()),
                    SidecarEvent::OrionToolResult { .. } => Ok(()),
                    SidecarEvent::OrionProgress { .. } => Ok(()),
                    SidecarEvent::OrionMetadata { .. } => Ok(()),
                    SidecarEvent::OrionStdout { .. } => Ok(()),
                    SidecarEvent::OrionCliOutput { .. } => Ok(()),
                    // Internal lineage control response: registry/routing.rs
                    // delivers it to the id-correlated waiter; never windowed.
                    SidecarEvent::SessionLineagePrepared { .. } => Ok(()),
                    // Internal project-switch archive control response: same
                    // id-correlated waiter delivery; never windowed.
                    SidecarEvent::PiProjectSwitchArchived { .. } => Ok(()),
                };

                if let Err(e) = result {
                    log::error!("[sidecar] Failed to emit event: {}", e);
                }
            }
        } // Read lock dropped here

        // TIGER-3 FIX: Clean up request after terminal events to prevent memory leak
        if is_terminal {
            let mut requests = active_requests.write().await;
            if remove_generation_entry(&mut requests, &request_id_owned, owner).is_some() {
                log::debug!(
                    "[sidecar] Cleaned up request {} (terminal event), {} remaining",
                    request_id_owned,
                    requests.len()
                );
            }
        }
    }
}

impl Default for SidecarManager {
    fn default() -> Self {
        Self::new()
    }
}

// =============================================================================
// Stale Request Cleanup
// =============================================================================

/// Default timeout for stale requests (10 minutes)
pub const STALE_REQUEST_TIMEOUT_SECS: u64 = 600;

/// Cleanup interval (5 minutes)
pub const CLEANUP_INTERVAL_SECS: u64 = 300;

impl SidecarManager {
    /// Start a background task that periodically cleans up stale requests
    /// Stale requests are those older than STALE_REQUEST_TIMEOUT_SECS (10 minutes)
    ///
    /// NOTE: Uses tauri::async_runtime::spawn instead of tokio::spawn because
    /// this is called from .setup() which runs before the Tokio runtime is available.
    pub fn start_cleanup_task(&self) -> tauri::async_runtime::JoinHandle<()> {
        let active_requests = self.active_requests.clone();
        tauri::async_runtime::spawn(async move {
            Self::cleanup_loop(active_requests).await;
        })
    }

    /// The cleanup loop - runs every CLEANUP_INTERVAL_SECS
    async fn cleanup_loop(active_requests: Arc<RwLock<HashMap<String, RequestMeta>>>) {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(CLEANUP_INTERVAL_SECS)).await;
            Self::cleanup_stale_requests(&active_requests, STALE_REQUEST_TIMEOUT_SECS).await;
        }
    }

    /// Clean up requests older than the timeout threshold
    /// Returns the number of stale requests cleaned up
    /// This is public for testing purposes
    pub async fn cleanup_stale_requests(
        active_requests: &Arc<RwLock<HashMap<String, RequestMeta>>>,
        timeout_secs: u64,
    ) -> usize {
        let now = std::time::Instant::now();
        let timeout_duration = std::time::Duration::from_secs(timeout_secs);

        let mut requests = active_requests.write().await;
        let initial_count = requests.len();

        // Collect stale request IDs
        let stale_ids: Vec<String> = requests
            .iter()
            .filter(|(_, meta)| now.duration_since(meta.registered_at) > timeout_duration)
            .map(|(id, _)| id.clone())
            .collect();

        // Remove stale requests and log each one
        for id in &stale_ids {
            if let Some(meta) = requests.remove(id) {
                let age_secs = now.duration_since(meta.registered_at).as_secs();
                log::info!(
                    "[sidecar] Cleaned up stale request {} (age: {}s, threshold: {}s)",
                    id, age_secs, timeout_secs
                );
            }
        }

        let cleaned_count = stale_ids.len();
        if cleaned_count > 0 {
            log::info!(
                "[sidecar] Stale request cleanup complete: {} cleaned, {} remaining (was {})",
                cleaned_count,
                requests.len(),
                initial_count
            );
        }

        cleaned_count
    }

    /// Get the count of active requests (for monitoring/testing)
    #[cfg(test)]
    pub async fn active_request_count(&self) -> usize {
        self.active_requests.read().await.len()
    }

    /// Install a pre-built host process + command channel for lifecycle
    /// contract tests (auth.rs / lib.rs), bypassing the supervised startup
    /// gate. The channel is owner-bound like the production path so the
    /// generation fence still applies to writes.
    #[cfg(test)]
    pub(crate) async fn install_host_process_for_contract(
        &mut self,
        control: super::host_process::HostProcessControl,
        command_tx: mpsc::Sender<String>,
    ) {
        let owner = control.owner();
        self.host_process = Some(control);
        *self.command_tx.lock().await = Some(ManagerCommandChannel {
            owner,
            sender: command_tx,
        });
        *self.is_running.lock().await = true;
    }
}

#[cfg(test)]
mod manager_generation_fence_tests {
    use super::*;
    use crate::sidecar::host_process::test_support;

    #[derive(Debug, PartialEq, Eq)]
    struct TestRequest {
        owner: HostProcessOwner,
        label: &'static str,
    }

    impl GenerationBound for TestRequest {
        fn generation_owner(&self) -> HostProcessOwner {
            self.owner
        }
    }

    #[test]
    fn stale_reader_cannot_route_remove_or_drain_replacement_requests() {
        let stale_owner = HostProcessOwner::new(70_001).unwrap();
        let replacement_owner = HostProcessOwner::new(70_002).unwrap();
        let mut requests = HashMap::from([
            (
                "stale".to_string(),
                TestRequest {
                    owner: stale_owner,
                    label: "stale",
                },
            ),
            (
                "replacement".to_string(),
                TestRequest {
                    owner: replacement_owner,
                    label: "replacement",
                },
            ),
        ]);

        assert!(generation_entry(&requests, "replacement", stale_owner).is_none());
        assert!(remove_generation_entry(&mut requests, "replacement", stale_owner).is_none());

        let drained = take_generation_entries(&mut requests, stale_owner);
        assert_eq!(drained.len(), 1);
        assert_eq!(drained[0].0, "stale");
        assert_eq!(drained[0].1.label, "stale");
        assert_eq!(requests.len(), 1);
        assert_eq!(
            generation_entry(&requests, "replacement", replacement_owner)
                .map(|request| request.label),
            Some("replacement")
        );
    }

    #[test]
    fn stale_reader_cannot_clear_replacement_command_channel() {
        let stale_owner = HostProcessOwner::new(71_001).unwrap();
        let replacement_owner = HostProcessOwner::new(71_002).unwrap();
        let (sender, _receiver) = mpsc::channel::<String>(1);
        let mut slot = Some(ManagerCommandChannel {
            owner: replacement_owner,
            sender,
        });

        assert!(!clear_command_channel_for_owner(&mut slot, stale_owner));
        assert_eq!(
            slot.as_ref().map(|channel| channel.owner),
            Some(replacement_owner)
        );
        assert!(clear_command_channel_for_owner(&mut slot, replacement_owner));
        assert!(slot.is_none());
    }

    #[tokio::test]
    async fn current_stdout_eof_closes_command_channel_before_cleanup_rendezvous() {
        let owner = HostProcessOwner::new(72_001).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let active_requests = Arc::new(RwLock::new(HashMap::new()));
        let protocol_version = Arc::new(Mutex::new(None));
        let (sender, _receiver) = mpsc::channel::<String>(1);
        let command_tx = Arc::new(Mutex::new(Some(ManagerCommandChannel {
            owner,
            sender,
        })));
        let startup_gate = Arc::new(Mutex::new(ManagerStartupGate {
            owner,
            phase: ManagerStartupPhase::Published {
                protocol_version: crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION,
            },
        }));
        let command_tx_at_cleanup = command_tx.clone();
        let (stdout, writer) = tokio::io::duplex(64);
        drop(writer);

        let reader = tokio::spawn(SidecarManager::stdout_reader(
            stdout,
            active_requests,
            protocol_version,
            startup_gate,
            command_tx.clone(),
            control,
            owner,
            crate::sidecar::host_protocol::test_host_birth(
                crate::sidecar::config::HostProtocolRole::Manager,
                72_001,
            ),
        ));
        os_driver
            .answer_unconfirmed_after_request("injected EOF cleanup failure", move || {
                assert!(
                    command_tx_at_cleanup
                        .try_lock()
                        .expect("EOF command fence must not remain locked")
                        .is_none(),
                    "stdout EOF must close write authority before requesting cleanup"
                );
            })
            .await;
        reader.await.unwrap();
        assert!(command_tx.lock().await.is_none());
    }

    #[tokio::test]
    async fn post_handoff_violation_fences_manager_ingress_before_exact_cleanup_wait() {
        let owner = HostProcessOwner::new(72_011).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let active_requests = Arc::new(RwLock::new(HashMap::new()));
        let protocol_version = Arc::new(Mutex::new(None));
        let (sender, _receiver) = mpsc::channel::<String>(1);
        let command_tx = Arc::new(Mutex::new(Some(ManagerCommandChannel {
            owner,
            sender,
        })));
        let startup_gate = Arc::new(Mutex::new(ManagerStartupGate::new(owner)));
        let command_tx_at_cleanup = command_tx.clone();
        let (stdout, mut writer) = tokio::io::duplex(1024);

        let birth = crate::sidecar::host_protocol::test_host_birth(
            crate::sidecar::config::HostProtocolRole::Manager,
            72_011,
        );
        let hello = crate::sidecar::host_protocol::test_host_hello_json(&birth);
        let ready = crate::sidecar::host_protocol::test_host_ready_json(&birth);
        let reader = tokio::spawn(SidecarManager::stdout_reader(
            stdout,
            active_requests,
            protocol_version,
            startup_gate,
            command_tx.clone(),
            control.clone(),
            owner,
            birth,
        ));
        // Attested handshake, then a post-handoff hello: a lifecycle violation
        // that must end the generation even though the pipe stays open.
        writer
            .write_all(format!("{hello}\n{ready}\n{{\"type\":\"hello\"}}\n").as_bytes())
            .await
            .unwrap();
        writer.flush().await.unwrap();

        os_driver
            .answer_unconfirmed_after_request("injected violation cleanup failure", move || {
                assert!(
                    command_tx_at_cleanup
                        .try_lock()
                        .expect("violation command fence must not remain locked")
                        .is_none(),
                    "a runtime violation must close write authority before requesting cleanup"
                );
            })
            .await;
        reader.await.unwrap();
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(command_tx.lock().await.is_none());
        assert!(matches!(
            &*control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        drop(writer);
    }

    #[tokio::test]
    async fn manager_reader_accepts_unknown_future_event_before_later_handshake_violation() {
        let owner = HostProcessOwner::new(72_012).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let active_requests = Arc::new(RwLock::new(HashMap::new()));
        let protocol_version = Arc::new(Mutex::new(None));
        let (sender, _receiver) = mpsc::channel::<String>(1);
        let command_tx = Arc::new(Mutex::new(Some(ManagerCommandChannel {
            owner,
            sender,
        })));
        let startup_gate = Arc::new(Mutex::new(ManagerStartupGate::new(owner)));
        let (stdout, mut writer) = tokio::io::duplex(1024);

        let birth = crate::sidecar::host_protocol::test_host_birth(
            crate::sidecar::config::HostProtocolRole::Manager,
            72_012,
        );
        let hello = crate::sidecar::host_protocol::test_host_hello_json(&birth);
        let ready = crate::sidecar::host_protocol::test_host_ready_json(&birth);
        let reader = tokio::spawn(SidecarManager::stdout_reader(
            stdout,
            active_requests,
            protocol_version,
            startup_gate,
            command_tx.clone(),
            control.clone(),
            owner,
            birth,
        ));
        // An unknown future tag and a known no-op event are tolerated; the
        // later repeated ready is the violation that fences the generation.
        writer
            .write_all(
                format!(
                    "{hello}\n{ready}\n{{\"type\":\"futureManagerEvent\",\"payload\":true}}\n{{\"type\":\"pong\"}}\n{{\"type\":\"ready\"}}\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        writer.flush().await.unwrap();

        os_driver
            .answer_unconfirmed("injected violation cleanup failure")
            .await;
        reader.await.unwrap();
        assert_eq!(
            os_driver.termination_requests_observed(),
            1,
            "only the handshake violation may terminate; tolerated events must not"
        );
        assert!(command_tx.lock().await.is_none());
        drop(writer);
    }

    #[tokio::test]
    async fn hello_then_eof_before_publication_cannot_resurrect_write_authority() {
        let owner = HostProcessOwner::new(72_002).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let control = unpublished.control();
        let active_requests = Arc::new(RwLock::new(HashMap::new()));
        let protocol_version = Arc::new(Mutex::new(None));
        let command_tx = Arc::new(Mutex::new(None));
        let startup_gate = Arc::new(Mutex::new(ManagerStartupGate::new(owner)));
        let (sender, _receiver) = mpsc::channel::<String>(1);
        let (stdout, mut writer) = tokio::io::duplex(256);

        let birth = crate::sidecar::host_protocol::test_host_birth(
            crate::sidecar::config::HostProtocolRole::Manager,
            72_002,
        );
        let hello_line = format!(
            "{}\n",
            crate::sidecar::host_protocol::test_host_hello_json(&birth)
        );
        let reader = tokio::spawn(SidecarManager::stdout_reader(
            stdout,
            active_requests,
            protocol_version.clone(),
            startup_gate.clone(),
            command_tx.clone(),
            control,
            owner,
            birth,
        ));
        writer.write_all(hello_line.as_bytes()).await.unwrap();
        writer.shutdown().await.unwrap();
        drop(writer);

        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            loop {
                if matches!(
                    startup_gate.lock().await.phase,
                    ManagerStartupPhase::StdoutClosed
                ) {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("stdout EOF must close the generation startup gate");
        assert_eq!(
            *protocol_version.lock().await,
            Some(crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION)
        );

        let (error, unpublished) = publish_manager_generation(
            &startup_gate,
            &command_tx,
            owner,
            sender,
            unpublished,
        )
        .await
        .expect_err("stdout EOF must reject late manager publication");
        assert!(error.contains("stdout closed"));
        assert!(command_tx.lock().await.is_none());

        let status = unpublished.control().terminal_watch();
        os_driver
            .answer_unconfirmed("injected EOF cleanup failure")
            .await;
        reader.await.unwrap();
        assert!(matches!(
            &*status.borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(command_tx.lock().await.is_none());
        drop(unpublished);
    }

    #[tokio::test]
    async fn supported_hello_publishes_once_through_generation_gate() {
        let owner = HostProcessOwner::new(72_003).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let startup_gate = Arc::new(Mutex::new(ManagerStartupGate::new(owner)));
        startup_gate.lock().await.observe_hello(
            owner,
            crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION,
        );
        let command_tx = Arc::new(Mutex::new(None));
        let (sender, _receiver) = mpsc::channel::<String>(1);

        let control = publish_manager_generation(
            &startup_gate,
            &command_tx,
            owner,
            sender,
            unpublished,
        )
        .await
        .expect("supported Hello with open stdout must publish exactly once");
        assert_eq!(control.owner(), owner);
        assert_eq!(
            startup_gate.lock().await.phase,
            ManagerStartupPhase::Published {
                protocol_version: crate::sidecar::events::SUPPORTED_PROTOCOL_VERSION,
            }
        );
        assert_eq!(
            command_tx
                .lock()
                .await
                .as_ref()
                .map(|channel| channel.owner),
            Some(owner)
        );

        let terminating = tokio::spawn(async move { control.terminate(owner).await });
        let receipt = os_driver.answer_terminal().await;
        assert_eq!(terminating.await.unwrap().unwrap(), receipt);
    }

    #[tokio::test]
    async fn saturated_manager_generation_fence_rejects_without_blocking_cleanup() {
        let owner = HostProcessOwner::new(73_001).unwrap();
        let (unpublished, _os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut manager = SidecarManager::new();
        manager.host_process = Some(control);

        let (sender, mut receiver) = mpsc::channel::<String>(1);
        sender.try_send("occupied".to_string()).unwrap();
        *manager.command_tx.lock().await = Some(ManagerCommandChannel {
            owner,
            sender,
        });

        let error = tokio::time::timeout(
            std::time::Duration::from_millis(100),
            manager.send_command(SidecarCommand::Ping),
        )
        .await
        .expect("a saturated manager channel must not block the lifecycle fence")
        .expect_err("a saturated manager channel must reject the command");
        assert!(error.contains("Failed to send command"));

        assert!(clear_command_channel_for_owner(
            &mut *manager.command_tx.lock().await,
            owner,
        ));
        assert_eq!(receiver.recv().await.as_deref(), Some("occupied"));
        assert!(receiver.try_recv().is_err());
    }
}

#[cfg(test)]
mod lineage_containment_tests {
    use super::*;

    #[tokio::test]
    async fn session_lineage_prepared_is_no_window_and_state_neutral() {
        let active_requests = Arc::new(RwLock::new(HashMap::new()));
        let protocol_version = Arc::new(Mutex::new(Some(9)));
        let event = SidecarEvent::SessionLineagePrepared {
            id: "control-1".to_string(),
            success: true,
            execution_owner_conversation_id: "source-conversation".to_string(),
            process_generation: "17".to_string(),
            action: Some("seeded".to_string()),
            runtime_kind: Some("unknown".to_string()),
            runtime_session_id: None,
            input_digest: Some("digest".to_string()),
            code: None,
            message: None,
        };
        let owner = HostProcessOwner::new(17).unwrap();

        SidecarManager::route_event(&active_requests, &protocol_version, owner, event).await;

        assert!(active_requests.read().await.is_empty());
        assert_eq!(*protocol_version.lock().await, Some(9));
    }
}

#[cfg(test)]
mod host_process_migration_contract {
    use super::*;
    use crate::sidecar::host_process::{
        test_support, HostProcessControl, HostProcessOwner, HostProcessStatus,
    };

    fn assert_control_slot(_: &Option<HostProcessControl>) {}

    #[test]
    fn manager_stores_cloneable_control_instead_of_raw_child() {
        let SidecarManager {
            host_process,
            command_tx,
            active_requests,
            is_running,
            protocol_version,
        } = SidecarManager::new();
        assert_control_slot(&host_process);
        drop((command_tx, active_requests, is_running, protocol_version));
    }

    #[tokio::test]
    async fn post_adoption_launch_failure_retains_exact_spawn_fence_until_terminal() {
        let owner = HostProcessOwner::new(8_000).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let mut manager = SidecarManager::new();
        let running_state = manager.is_running.clone();
        let mut is_running = running_state.lock().await;

        let (failure, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                SidecarManager::reconcile_adopted_launch_failure(
                    &mut manager.host_process,
                    &manager.command_tx,
                    &mut is_running,
                    owner,
                    "injected post-adoption resume failure".to_string(),
                    unpublished,
                ),
                async {
                    // The armed lease and explicit join are distinct FIFO
                    // requests; the real actor coalesces them into one cleanup.
                    os_driver
                        .answer_unconfirmed("injected launch cleanup failure")
                        .await;
                    os_driver
                        .answer_unconfirmed("injected launch cleanup failure")
                        .await;
                }
            )
        })
        .await
        .expect("post-adoption failure rendezvous exceeded two seconds");
        assert!(failure
            .unwrap_err()
            .contains("injected post-adoption resume failure"));
        assert_eq!(
            manager.host_process.as_ref().map(HostProcessControl::owner),
            Some(owner)
        );
        assert!(*is_running);
        assert!(manager.command_tx.lock().await.is_none());
        drop(is_running);

        tokio::time::timeout(std::time::Duration::from_secs(1), manager.start())
            .await
            .expect("manager generation fence did not return promptly")
            .expect("replacement start must remain fenced after unconfirmed launch cleanup");
        assert_eq!(
            manager.host_process.as_ref().map(HostProcessControl::owner),
            Some(owner)
        );

        let (retry, receipt) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(manager.stop(), os_driver.answer_terminal())
        })
        .await
        .expect("post-adoption terminal retry exceeded two seconds");
        retry.unwrap();
        assert_eq!(receipt.owner(), owner);
        assert!(manager.host_process.is_none());
    }

    #[tokio::test]
    async fn unconfirmed_stop_retains_exact_control_and_running_fence_until_retry() {
        let owner = HostProcessOwner::new(8_001).unwrap();
        let (unpublished, mut os_driver) = test_support::controlled(owner).unwrap();
        let (_stdio, control) = unpublished.publish().into_parts();
        let mut manager = SidecarManager::new();
        manager.host_process = Some(control.clone());
        let (sentinel_tx, _sentinel_rx) = mpsc::channel::<String>(1);
        *manager.command_tx.lock().await = Some(ManagerCommandChannel {
            owner,
            sender: sentinel_tx,
        });
        *manager.is_running.lock().await = true;

        let (stop, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(
                manager.stop(),
                os_driver.answer_unconfirmed("manager injected termination failure")
            )
        })
        .await
        .expect("manager unconfirmed-stop rendezvous exceeded two seconds");
        assert!(stop.unwrap_err().contains("manager injected termination failure"));
        assert_eq!(
            manager.host_process.as_ref().map(HostProcessControl::owner),
            Some(owner)
        );
        assert!(*manager.is_running.lock().await);
        assert!(matches!(
            *control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));
        assert!(
            manager.command_tx.lock().await.is_none(),
            "stop must fence further writes even while exact cleanup is unconfirmed"
        );
        assert_eq!(os_driver.termination_requests_observed(), 1);

        tokio::time::timeout(std::time::Duration::from_secs(1), manager.start())
            .await
            .expect("manager start generation fence did not return promptly")
            .expect("manager start must be a no-op while cleanup remains unconfirmed");
        assert_eq!(
            manager.host_process.as_ref().map(HostProcessControl::owner),
            Some(owner)
        );
        assert!(*manager.is_running.lock().await);
        assert!(manager.command_tx.lock().await.is_none());
        assert_eq!(os_driver.termination_requests_observed(), 1);
        assert!(matches!(
            *control.terminal_watch().borrow(),
            HostProcessStatus::TerminationUnconfirmed(_)
        ));

        let (retry, receipt) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(manager.stop(), os_driver.answer_terminal())
        })
        .await
        .expect("manager terminal retry rendezvous exceeded two seconds");
        retry.unwrap();
        assert_eq!(receipt.owner(), owner);
        assert!(manager.host_process.is_none());
        assert!(!*manager.is_running.lock().await);
        assert!(manager.command_tx.lock().await.is_none());
        assert_eq!(os_driver.termination_requests_observed(), 2);
    }
}
