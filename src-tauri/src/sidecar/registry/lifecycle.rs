//! Sidecar process lifecycle - spawning real Node.js sidecar processes
//!
//! Contains the `spawn_sidecar` function that creates a new sidecar process
//! for a conversation. Only compiled in non-test builds.

#[cfg(not(test))]
#[cfg(not(test))]
#[cfg(not(test))]
use tokio::process::Command;
#[cfg(not(test))]
use tokio::sync::mpsc;

#[cfg(not(test))]
use super::super::config::{
    configure_sidecar_env, fetch_proxy_config, get_sdk_auth_config, load_dotenv,
    resolve_node_binary, HostLaunchRole, SdkAuthConfig,
};
use super::super::host_process::UnpublishedHostProcess;
#[cfg(not(test))]
use super::super::host_process::{spawn_supervised, HostProcessOwner};
#[cfg(not(test))]
use super::super::host_protocol::HostProtocolError;
#[cfg(not(test))]
use super::super::manager::SidecarManager;
use super::handle::SidecarHandle;
use super::SidecarRegistry;
#[cfg(not(test))]
use super::routing;
use tokio::sync::oneshot;

pub(crate) struct PendingSidecar {
    pub(crate) handle: SidecarHandle,
    pub(crate) publication_ack: oneshot::Sender<()>,
    pub(crate) unpublished_host: UnpublishedHostProcess,
    #[cfg(not(test))]
    pub(crate) startup_rx: oneshot::Receiver<Result<(), HostProtocolError>>,
}

#[cfg(test)]
mod host_process_migration_contract {
    use super::*;

    fn assert_armed_until_publication(pending: &PendingSidecar) {
        let _: &UnpublishedHostProcess = &pending.unpublished_host;
        let _: &oneshot::Sender<()> = &pending.publication_ack;
    }

    #[test]
    fn pending_registry_spawn_retains_the_armed_unpublished_lease() {
        let _contract: fn(&PendingSidecar) = assert_armed_until_publication;
    }
}

/// Spawn a real Node.js sidecar process for a conversation.
/// This adapts the logic from SidecarManager::start() for per-conversation sidecars.
#[cfg(not(test))]
pub(crate) async fn spawn_sidecar(
    conversation_id: &str,
    registry: SidecarRegistry,
) -> Result<PendingSidecar, String> {
    eprintln!(
        "[registry] Spawning sidecar for conversation: {}",
        conversation_id
    );

    // Load .env file to ensure API keys are available
    load_dotenv();

    // Verify Node.js version (requires 20+)
    SidecarManager::verify_node_version().await?;

    // Find the sidecar script
    let sidecar_path = SidecarManager::find_sidecar_path()?;

    // Get SDK auth configuration (proxy or direct API)
    let auth_config =
        get_sdk_auth_config().map_err(|e| format!("Failed to configure SDK auth: {}", e))?;

    // Fetch observability config from proxy if in proxy mode
    let langfuse_config = match &auth_config {
        SdkAuthConfig::Proxy {
            base_url,
            device_id,
        } => fetch_proxy_config(base_url, device_id).await,
        SdkAuthConfig::DirectApi { .. } => None,
    };

    // Build the command with bundled or system Node.js
    let node_bin = resolve_node_binary()?;
    let mut cmd = Command::new(&node_bin);
    cmd.arg(&sidecar_path);

    // Configure authentication environment variables (Epic A1.3).
    // Publication-scoped hint — see `launch_db_path_hint`: a UID-derived path
    // that isn't the publication yet would fail this spawn closed.
    let db_path = crate::sidecar::config::launch_db_path_hint();
    let launch_view = configure_sidecar_env(
        &mut cmd,
        HostLaunchRole::Registry {
            conversation_id: conversation_id.to_string(),
        },
        &auth_config,
        langfuse_config.as_ref(),
        db_path.as_deref(),
    )?;

    // Spawn the process
    let process_generation = launch_view.generation;
    let birth = launch_view.birth;
    let owner = HostProcessOwner::new(process_generation)
        .map_err(|error| format!("Invalid registry host generation: {error}"))?;
    let mut unpublished_host = spawn_supervised(cmd, owner)
        .map_err(|error| format!("Failed to spawn supervised sidecar: {error}"))?;
    let control = unpublished_host.control();

    // Take ownership of stdin
    let stdin = unpublished_host
        .stdio_mut()
        .take_stdin()
        .expect("supervised registry host must publish stdin exactly once");

    // Take ownership of stdout
    let stdout = unpublished_host
        .stdio_mut()
        .take_stdout()
        .expect("supervised registry host must publish stdout exactly once");

    // Take ownership of stderr
    let stderr = unpublished_host
        .stdio_mut()
        .take_stderr()
        .expect("supervised registry host must publish stderr exactly once");

    // Create command channel
    let (tx, rx) = mpsc::channel::<String>(100);

    // Spawn stdin writer task
    tokio::spawn(SidecarManager::stdin_writer(stdin, rx));

    // Spawn stdout reader task (per-conversation, with registry access for event routing)
    let conv_id = conversation_id.to_string();
    // RC1 robust fix: hand the reader THIS sidecar's own stdin sender (a clone of
    // the command channel `tx`). The reader uses it to deliver memory-invoke
    // replies on the originating sidecar's channel directly — never via the
    // registry map — so a reply lands even if the handle is LRU-evicted /
    // dead-reclaimed while the process is still alive (the residual drop that
    // the request-time snapshot could not cover, because the handle is not yet
    // inserted into the map at reader-spawn time).
    let (startup_tx, startup_rx) = oneshot::channel::<Result<(), HostProtocolError>>();
    let (publication_ack, publication_handoff) = oneshot::channel();
    tokio::spawn(routing::stdout_reader_for_conversation(
        stdout,
        conv_id.clone(),
        process_generation,
        registry,
        control.clone(),
        tx.clone(),
        birth,
        startup_tx,
        publication_handoff,
    ));

    // Spawn stderr reader task
    tokio::spawn(routing::stderr_reader_for_conversation(
        stderr,
        process_generation,
    ));

    eprintln!(
        "[registry] Sidecar spawned successfully for conversation: {} (generation {})",
        conversation_id, process_generation
    );

    let handle = SidecarHandle::new_with_process_generation(
        conversation_id.to_string(),
        control,
        tx,
        None, // Window is set separately via set_window()
        process_generation,
    );
    Ok(PendingSidecar {
        handle,
        publication_ack,
        unpublished_host,
        startup_rx,
    })
}
