//! Protocol-3 birth attestation validator.
//!
//! Checkpoint 3B-A1 defines and tests this shared validator before checkpoint
//! 3B-A2 wires the four host readers to it.
#![allow(dead_code)]

use crate::sidecar::config::HostBirthSnapshotV1;
use crate::sidecar::events::{SidecarEvent, SUPPORTED_PROTOCOL_VERSION};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use tokio::io::{AsyncBufRead, Lines};
use tokio::sync::oneshot;

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum StrictHostProtocolEvent {
    #[serde(rename = "hello")]
    Hello {
        #[serde(rename = "protocolVersion")]
        protocol_version: u32,
        #[serde(rename = "processGeneration")]
        process_generation: u64,
        #[serde(rename = "profileGeneration")]
        profile_generation: String,
        #[serde(rename = "hostRole")]
        host_role: String,
        #[serde(rename = "activeDatabasePublicationDigest")]
        active_database_publication_digest: String,
        #[serde(rename = "sdkVersion")]
        sdk_version: String,
        #[serde(rename = "sidecarVersion")]
        sidecar_version: String,
    },
    #[serde(rename = "ready")]
    Ready {
        #[serde(rename = "protocolVersion")]
        protocol_version: u32,
        #[serde(rename = "processGeneration")]
        process_generation: u64,
        #[serde(rename = "profileGeneration")]
        profile_generation: String,
        #[serde(rename = "hostRole")]
        host_role: String,
        #[serde(rename = "activeDatabasePublicationDigest")]
        active_database_publication_digest: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StrictHostActivationAck {
    #[serde(rename = "type")]
    event_type: String,
    command: String,
    #[serde(rename = "requestId")]
    request_id: String,
    ok: bool,
    #[serde(rename = "processGeneration")]
    process_generation: u64,
}

/// A2.2 post-handoff lifecycle policy: classifies traffic on an attested host
/// stdout after the hello/ready handshake handed off. Sticky fail-closed —
/// the first violation ends this generation's read authority and every later
/// line replays the same error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostRuntimeLifetimeError {
    MalformedEvent,
    HelloAfterHandoff,
    ReadyAfterHandoff,
}

impl HostRuntimeLifetimeError {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::MalformedEvent => "malformed_event",
            Self::HelloAfterHandoff => "hello_after_handoff",
            Self::ReadyAfterHandoff => "ready_after_handoff",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HostRuntimeLifetimeState {
    Open,
    Failed(HostRuntimeLifetimeError),
}

pub(crate) struct HostRuntimeLifetimeValidator {
    state: HostRuntimeLifetimeState,
}

impl HostRuntimeLifetimeValidator {
    pub(crate) fn new() -> Self {
        Self {
            state: HostRuntimeLifetimeState::Open,
        }
    }

    pub(crate) fn accept_json<T>(&mut self, json: &str) -> Result<T, HostRuntimeLifetimeError>
    where
        T: DeserializeOwned,
    {
        match self.state {
            HostRuntimeLifetimeState::Open => {}
            HostRuntimeLifetimeState::Failed(error) => return Err(error),
        }

        let value = match serde_json::from_str::<serde_json::Value>(json) {
            Ok(value) => value,
            Err(_) => return self.fail(HostRuntimeLifetimeError::MalformedEvent),
        };

        let event_type = value
            .as_object()
            .and_then(|object| object.get("type"))
            .and_then(|value| value.as_str())
            .ok_or_else(|| self.fail_only(HostRuntimeLifetimeError::MalformedEvent))?;

        match event_type {
            "hello" => return self.fail(HostRuntimeLifetimeError::HelloAfterHandoff),
            "ready" => return self.fail(HostRuntimeLifetimeError::ReadyAfterHandoff),
            _ => {}
        }

        serde_json::from_value(value)
            .map_err(|_| self.fail_only(HostRuntimeLifetimeError::MalformedEvent))
    }

    fn fail<T>(&mut self, error: HostRuntimeLifetimeError) -> Result<T, HostRuntimeLifetimeError> {
        Err(self.fail_only(error))
    }

    fn fail_only(&mut self, error: HostRuntimeLifetimeError) -> HostRuntimeLifetimeError {
        self.state = HostRuntimeLifetimeState::Failed(error);
        error
    }
}

#[derive(Debug)]
pub(crate) struct HostActivationRequest {
    request_id: String,
    process_generation: u64,
}

impl HostActivationRequest {
    pub(crate) fn new(process_generation: u64) -> Self {
        Self {
            request_id: uuid::Uuid::new_v4().to_string(),
            process_generation,
        }
    }

    pub(crate) fn command_json(&self) -> String {
        serde_json::json!({
            "type": "activate",
            "requestId": self.request_id,
            "processGeneration": self.process_generation,
        })
        .to_string()
    }

    fn validate_ack_json(&self, json: &str) -> Result<(), HostProtocolError> {
        let ack = serde_json::from_str::<StrictHostActivationAck>(json)
            .map_err(|_| HostProtocolError::MalformedActivationAck)?;
        if ack.event_type != "ack" {
            return Err(HostProtocolError::ActivationTypeMismatch);
        }
        if ack.command != "activate" {
            return Err(HostProtocolError::ActivationCommandMismatch);
        }
        if uuid::Uuid::parse_str(&ack.request_id).is_err() || ack.request_id != self.request_id {
            return Err(HostProtocolError::ActivationRequestMismatch);
        }
        if ack.process_generation != self.process_generation {
            return Err(HostProtocolError::ProcessGenerationMismatch);
        }
        if !ack.ok {
            return Err(HostProtocolError::ActivationRejected);
        }
        Ok(())
    }

    #[cfg(test)]
    fn for_test(process_generation: u64, request_id: &str) -> Self {
        assert!(uuid::Uuid::parse_str(request_id).is_ok());
        Self {
            request_id: request_id.to_string(),
            process_generation,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostProtocolTransition {
    HelloAccepted,
    ReadyAccepted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostProtocolError {
    MalformedEvent,
    UnexpectedEvent,
    ReadyBeforeHello,
    ProtocolMismatch,
    ProcessGenerationMismatch,
    ProfileGenerationInvalid,
    ProfileGenerationMismatch,
    HostRoleMismatch,
    PublicationDigestInvalid,
    PublicationDigestMismatch,
    DuplicateConflict,
    ValidatorFailed,
    MalformedActivationAck,
    ActivationTypeMismatch,
    ActivationCommandMismatch,
    ActivationRequestMismatch,
    ActivationRejected,
    ActivationAckUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HostProtocolState {
    AwaitingHello,
    AwaitingReady,
    Ready,
    Failed,
}

pub(crate) struct HostProtocolValidator {
    expected_process_generation: u64,
    expected_profile_generation: String,
    expected_host_role: &'static str,
    expected_publication_digest: String,
    state: HostProtocolState,
}

impl HostProtocolValidator {
    pub(crate) fn new(birth: &HostBirthSnapshotV1) -> Self {
        Self {
            expected_process_generation: birth.generation,
            expected_profile_generation: birth.profile_generation().to_string(),
            expected_host_role: birth.role.as_str(),
            expected_publication_digest: birth.active_database_publication_digest.clone(),
            state: HostProtocolState::AwaitingHello,
        }
    }

    pub(crate) fn is_ready(&self) -> bool {
        self.state == HostProtocolState::Ready
    }

    pub(crate) fn accept_json(
        &mut self,
        json: &str,
    ) -> Result<HostProtocolTransition, HostProtocolError> {
        if self.state == HostProtocolState::Failed {
            return Err(HostProtocolError::ValidatorFailed);
        }
        let wire_event = match serde_json::from_str::<StrictHostProtocolEvent>(json) {
            Ok(event) => event,
            Err(_) => {
                self.state = HostProtocolState::Failed;
                return Err(HostProtocolError::MalformedEvent);
            }
        };
        let event = match wire_event {
            StrictHostProtocolEvent::Hello {
                protocol_version,
                process_generation,
                profile_generation,
                host_role,
                active_database_publication_digest,
                sdk_version,
                sidecar_version,
            } => SidecarEvent::Hello {
                protocol_version,
                process_generation,
                profile_generation,
                host_role,
                active_database_publication_digest,
                sdk_version,
                sidecar_version,
            },
            StrictHostProtocolEvent::Ready {
                protocol_version,
                process_generation,
                profile_generation,
                host_role,
                active_database_publication_digest,
            } => SidecarEvent::Ready {
                protocol_version,
                process_generation,
                profile_generation,
                host_role,
                active_database_publication_digest,
            },
        };
        self.accept(&event)
    }

    pub(crate) fn accept(
        &mut self,
        event: &SidecarEvent,
    ) -> Result<HostProtocolTransition, HostProtocolError> {
        if self.state == HostProtocolState::Failed {
            return Err(HostProtocolError::ValidatorFailed);
        }

        let result = match (self.state, event) {
            (
                HostProtocolState::AwaitingHello,
                SidecarEvent::Hello {
                    protocol_version,
                    process_generation,
                    profile_generation,
                    host_role,
                    active_database_publication_digest,
                    ..
                },
            ) => self
                .validate_attestation(
                    *protocol_version,
                    *process_generation,
                    profile_generation,
                    host_role,
                    active_database_publication_digest,
                )
                .map(|_| {
                    self.state = HostProtocolState::AwaitingReady;
                    HostProtocolTransition::HelloAccepted
                }),
            (HostProtocolState::AwaitingHello, SidecarEvent::Ready { .. }) => {
                Err(HostProtocolError::ReadyBeforeHello)
            }
            (
                HostProtocolState::AwaitingReady,
                SidecarEvent::Ready {
                    protocol_version,
                    process_generation,
                    profile_generation,
                    host_role,
                    active_database_publication_digest,
                },
            ) => self
                .validate_attestation(
                    *protocol_version,
                    *process_generation,
                    profile_generation,
                    host_role,
                    active_database_publication_digest,
                )
                .map(|_| {
                    self.state = HostProtocolState::Ready;
                    HostProtocolTransition::ReadyAccepted
                }),
            (HostProtocolState::AwaitingReady, SidecarEvent::Hello { .. })
            | (HostProtocolState::Ready, SidecarEvent::Hello { .. })
            | (HostProtocolState::Ready, SidecarEvent::Ready { .. }) => {
                Err(HostProtocolError::DuplicateConflict)
            }
            (HostProtocolState::AwaitingHello, _)
            | (HostProtocolState::AwaitingReady, _)
            | (HostProtocolState::Ready, _) => Err(HostProtocolError::UnexpectedEvent),
            (HostProtocolState::Failed, _) => unreachable!(),
        };

        if result.is_err() {
            self.state = HostProtocolState::Failed;
        }
        result
    }

    fn validate_attestation(
        &self,
        protocol_version: u32,
        process_generation: u64,
        profile_generation: &str,
        host_role: &str,
        publication_digest: &str,
    ) -> Result<(), HostProtocolError> {
        if protocol_version != SUPPORTED_PROTOCOL_VERSION {
            return Err(HostProtocolError::ProtocolMismatch);
        }
        if process_generation != self.expected_process_generation {
            return Err(HostProtocolError::ProcessGenerationMismatch);
        }
        let parsed_profile_generation = profile_generation
            .parse::<u64>()
            .map_err(|_| HostProtocolError::ProfileGenerationInvalid)?;
        if parsed_profile_generation == 0
            || parsed_profile_generation.to_string() != profile_generation
        {
            return Err(HostProtocolError::ProfileGenerationInvalid);
        }
        if profile_generation != self.expected_profile_generation {
            return Err(HostProtocolError::ProfileGenerationMismatch);
        }
        if host_role != self.expected_host_role {
            return Err(HostProtocolError::HostRoleMismatch);
        }
        if publication_digest.len() != 64
            || !publication_digest
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return Err(HostProtocolError::PublicationDigestInvalid);
        }
        if publication_digest != self.expected_publication_digest {
            return Err(HostProtocolError::PublicationDigestMismatch);
        }
        Ok(())
    }
}

/// Consume only the protocol-3 birth handshake, then stop reading until the
/// caller confirms that ownership/publication has completed.
///
/// This is deliberately a startup-only gate. Once the handoff is acknowledged,
/// the owning reader resumes normal event routing and owns any later lifecycle
/// policy (tracked separately by A2.2).
async fn await_validated_host_ready<R>(
    lines: &mut Lines<R>,
    validator: &mut HostProtocolValidator,
    startup_tx: oneshot::Sender<Result<(), HostProtocolError>>,
) -> bool
where
    R: AsyncBufRead + Unpin,
{
    let mut startup_tx = Some(startup_tx);
    loop {
        let line = match lines.next_line().await {
            Ok(Some(line)) => line,
            Ok(None) | Err(_) => return false,
        };

        match validator.accept_json(&line) {
            Ok(HostProtocolTransition::HelloAccepted) => {}
            Ok(HostProtocolTransition::ReadyAccepted) => {
                let Some(startup_tx) = startup_tx.take() else {
                    return false;
                };
                if startup_tx.send(Ok(())).is_err() {
                    return false;
                }
                return true;
            }
            Err(error) => {
                if let Some(startup_tx) = startup_tx.take() {
                    let _ = startup_tx.send(Err(error));
                }
                return false;
            }
        }
    }
}

pub(crate) async fn await_validated_host_birth<R>(
    lines: &mut Lines<R>,
    validator: &mut HostProtocolValidator,
    startup_tx: oneshot::Sender<Result<(), HostProtocolError>>,
    handoff_rx: oneshot::Receiver<()>,
) -> bool
where
    R: AsyncBufRead + Unpin,
{
    await_validated_host_ready(lines, validator, startup_tx).await && handoff_rx.await.is_ok()
}

/// Consume a strict host birth, report Ready without publishing the process,
/// then consume exactly one correlated activation acknowledgement. Runtime
/// output stays unread until the owner completes publication handoff.
pub(crate) async fn await_validated_host_activation<R>(
    lines: &mut Lines<R>,
    validator: &mut HostProtocolValidator,
    startup_tx: oneshot::Sender<Result<(), HostProtocolError>>,
    activation_request_rx: oneshot::Receiver<HostActivationRequest>,
    activation_result_tx: oneshot::Sender<Result<(), HostProtocolError>>,
    handoff_rx: oneshot::Receiver<()>,
) -> bool
where
    R: AsyncBufRead + Unpin,
{
    if !await_validated_host_ready(lines, validator, startup_tx).await {
        return false;
    }
    let request = match activation_request_rx.await {
        Ok(request) => request,
        Err(_) => return false,
    };
    let result = match lines.next_line().await {
        Ok(Some(line)) => request.validate_ack_json(&line),
        Ok(None) | Err(_) => Err(HostProtocolError::ActivationAckUnavailable),
    };
    let accepted = result.is_ok();
    if activation_result_tx.send(result).is_err() || !accepted {
        return false;
    }
    handoff_rx.await.is_ok()
}

pub(crate) fn sanitized_host_stderr_metadata(
    role: crate::sidecar::config::HostProtocolRole,
    generation: u64,
    byte_len: usize,
) -> String {
    format!(
        "role={} generation={} event=stderr bytes={byte_len}",
        role.as_str(),
        generation
    )
}

#[cfg(test)]
pub(crate) fn test_host_birth(
    role: crate::sidecar::config::HostProtocolRole,
    generation: u64,
) -> HostBirthSnapshotV1 {
    HostBirthSnapshotV1::new(
        crate::db::ProfileDatabasePublicationV1 {
            schema_version: 1,
            profile_generation: "17".to_string(),
            authority: crate::sidecar::types::ActiveDatabaseAuthority {
                schema_version: 1,
                database_path: "/vault/orion.db".to_string(),
                file_identity: crate::sidecar::types::DatabaseFileIdentityV1 {
                    kind: "node-stat-v1".to_string(),
                    dev: "1".to_string(),
                    ino: "2".to_string(),
                },
                database_instance_id: "a".repeat(64),
            },
        },
        role,
        generation,
    )
    .expect("valid test host birth")
}

#[cfg(test)]
pub(crate) fn test_host_hello_json(birth: &HostBirthSnapshotV1) -> String {
    serde_json::json!({
        "type": "hello",
        "protocolVersion": SUPPORTED_PROTOCOL_VERSION,
        "processGeneration": birth.generation,
        "profileGeneration": birth.profile_generation(),
        "hostRole": birth.role.as_str(),
        "activeDatabasePublicationDigest": birth.active_database_publication_digest.as_str(),
        "sdkVersion": "test",
        "sidecarVersion": "test",
    })
    .to_string()
}

#[cfg(test)]
pub(crate) fn test_host_ready_json(birth: &HostBirthSnapshotV1) -> String {
    serde_json::json!({
        "type": "ready",
        "protocolVersion": SUPPORTED_PROTOCOL_VERSION,
        "processGeneration": birth.generation,
        "profileGeneration": birth.profile_generation(),
        "hostRole": birth.role.as_str(),
        "activeDatabasePublicationDigest": birth.active_database_publication_digest.as_str(),
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::ProfileDatabasePublicationV1;
    use crate::sidecar::config::{HostBirthSnapshotV1, HostProtocolRole};
    use crate::sidecar::events::SidecarEvent;
    use crate::sidecar::types::{ActiveDatabaseAuthority, DatabaseFileIdentityV1};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn launch_birth() -> HostBirthSnapshotV1 {
        HostBirthSnapshotV1::new(
            ProfileDatabasePublicationV1 {
                schema_version: 1,
                profile_generation: "17".to_string(),
                authority: ActiveDatabaseAuthority {
                    schema_version: 1,
                    database_path: "/vault/orion.db".to_string(),
                    file_identity: DatabaseFileIdentityV1 {
                        kind: "node-stat-v1".to_string(),
                        dev: "1".to_string(),
                        ino: "2".to_string(),
                    },
                    database_instance_id: "a".repeat(64),
                },
            },
            HostProtocolRole::Registry,
            42,
        )
        .expect("valid launch birth")
    }

    fn hello(birth: &HostBirthSnapshotV1) -> SidecarEvent {
        SidecarEvent::Hello {
            protocol_version: SUPPORTED_PROTOCOL_VERSION,
            process_generation: birth.generation,
            profile_generation: birth.profile_generation().to_string(),
            host_role: birth.role.as_str().to_string(),
            active_database_publication_digest: birth.active_database_publication_digest.clone(),
            sdk_version: "0.2.37".to_string(),
            sidecar_version: "1.0.0".to_string(),
        }
    }

    fn ready(birth: &HostBirthSnapshotV1) -> SidecarEvent {
        SidecarEvent::Ready {
            protocol_version: SUPPORTED_PROTOCOL_VERSION,
            process_generation: birth.generation,
            profile_generation: birth.profile_generation().to_string(),
            host_role: birth.role.as_str().to_string(),
            active_database_publication_digest: birth.active_database_publication_digest.clone(),
        }
    }

    fn hello_with(
        protocol_version: u32,
        process_generation: u64,
        profile_generation: &str,
        host_role: &str,
        digest: &str,
    ) -> SidecarEvent {
        SidecarEvent::Hello {
            protocol_version,
            process_generation,
            profile_generation: profile_generation.to_string(),
            host_role: host_role.to_string(),
            active_database_publication_digest: digest.to_string(),
            sdk_version: "0.2.37".to_string(),
            sidecar_version: "1.0.0".to_string(),
        }
    }

    fn assert_sticky_failure(
        validator: &mut HostProtocolValidator,
        birth: &HostBirthSnapshotV1,
        event: &SidecarEvent,
        expected: HostProtocolError,
    ) {
        assert_eq!(validator.accept(event), Err(expected));
        assert_eq!(
            validator.accept(&hello(birth)),
            Err(HostProtocolError::ValidatorFailed)
        );
        assert!(!validator.is_ready());
    }

    #[test]
    fn accepts_only_matching_hello_then_ready() {
        let birth = launch_birth();
        let mut validator = HostProtocolValidator::new(&birth);

        assert_eq!(
            validator.accept(&hello(&birth)),
            Ok(HostProtocolTransition::HelloAccepted)
        );
        assert_eq!(
            validator.accept(&ready(&birth)),
            Ok(HostProtocolTransition::ReadyAccepted)
        );
        assert!(validator.is_ready());
    }

    #[test]
    fn rejects_mismatched_hello_matrix_and_failure_is_sticky() {
        let birth = launch_birth();
        let digest = birth.active_database_publication_digest.as_str();
        let cases = [
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION + 1, 42, "17", "registry", digest),
                HostProtocolError::ProtocolMismatch,
            ),
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION, 41, "17", "registry", digest),
                HostProtocolError::ProcessGenerationMismatch,
            ),
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION, 42, "0", "registry", digest),
                HostProtocolError::ProfileGenerationInvalid,
            ),
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION, 42, "017", "registry", digest),
                HostProtocolError::ProfileGenerationInvalid,
            ),
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION, 42, "18", "registry", digest),
                HostProtocolError::ProfileGenerationMismatch,
            ),
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION, 42, "17", "manager", digest),
                HostProtocolError::HostRoleMismatch,
            ),
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION, 42, "17", "registry", &"A".repeat(64)),
                HostProtocolError::PublicationDigestInvalid,
            ),
            (
                hello_with(SUPPORTED_PROTOCOL_VERSION, 42, "17", "registry", &"b".repeat(64)),
                HostProtocolError::PublicationDigestMismatch,
            ),
        ];

        for (event, expected) in cases {
            let mut validator = HostProtocolValidator::new(&birth);
            assert_sticky_failure(&mut validator, &birth, &event, expected);
        }
    }

    #[test]
    fn rejects_ready_before_hello_and_duplicate_events_stickily() {
        let birth = launch_birth();

        let mut ready_first = HostProtocolValidator::new(&birth);
        assert_sticky_failure(
            &mut ready_first,
            &birth,
            &ready(&birth),
            HostProtocolError::ReadyBeforeHello,
        );

        let mut duplicate_hello = HostProtocolValidator::new(&birth);
        assert_eq!(
            duplicate_hello.accept(&hello(&birth)),
            Ok(HostProtocolTransition::HelloAccepted)
        );
        assert_eq!(
            duplicate_hello.accept(&hello(&birth)),
            Err(HostProtocolError::DuplicateConflict)
        );
        assert_eq!(
            duplicate_hello.accept(&ready(&birth)),
            Err(HostProtocolError::ValidatorFailed)
        );

        let mut duplicate_ready = HostProtocolValidator::new(&birth);
        assert_eq!(
            duplicate_ready.accept(&hello(&birth)),
            Ok(HostProtocolTransition::HelloAccepted)
        );
        assert_eq!(
            duplicate_ready.accept(&ready(&birth)),
            Ok(HostProtocolTransition::ReadyAccepted)
        );
        assert_eq!(
            duplicate_ready.accept(&ready(&birth)),
            Err(HostProtocolError::DuplicateConflict)
        );
        assert!(!duplicate_ready.is_ready());
    }

    #[test]
    fn rejects_mismatched_ready_after_an_exact_hello() {
        let birth = launch_birth();
        let mut validator = HostProtocolValidator::new(&birth);
        assert_eq!(
            validator.accept(&hello(&birth)),
            Ok(HostProtocolTransition::HelloAccepted)
        );
        let wrong_ready = SidecarEvent::Ready {
            protocol_version: SUPPORTED_PROTOCOL_VERSION,
            process_generation: 99,
            profile_generation: "17".to_string(),
            host_role: "registry".to_string(),
            active_database_publication_digest: birth.active_database_publication_digest.clone(),
        };
        assert_eq!(
            validator.accept(&wrong_ready),
            Err(HostProtocolError::ProcessGenerationMismatch)
        );
        assert_eq!(
            validator.accept(&ready(&birth)),
            Err(HostProtocolError::ValidatorFailed)
        );
    }

    #[test]
    fn rejects_bare_missing_extra_and_mixed_protocol_json() {
        let birth = launch_birth();
        let cases = [
            r#"{"type":"ready"}"#,
            r#"{"type":"hello","protocolVersion":2,"sdkVersion":"0.2.37","sidecarVersion":"1.0.0"}"#,
            r#"{"type":"ready","protocolVersion":3,"processGeneration":42,"profileGeneration":"17","hostRole":"registry"}"#,
            r#"{"type":"ready","protocolVersion":3,"processGeneration":42,"profileGeneration":"17","hostRole":"registry","activeDatabasePublicationDigest":"1b88b704079ea930103cda2c3c49eadb814746e1d9a54fa5361da78bd285e9b1","unexpected":true}"#,
        ];

        for json in cases {
            let mut validator = HostProtocolValidator::new(&birth);
            assert_eq!(
                validator.accept_json(json),
                Err(HostProtocolError::MalformedEvent)
            );
            assert_eq!(
                validator.accept(&hello(&birth)),
                Err(HostProtocolError::ValidatorFailed)
            );
        }
    }

    #[test]
    fn rejects_non_handshake_events_and_stays_failed() {
        let birth = launch_birth();
        let mut validator = HostProtocolValidator::new(&birth);
        assert_sticky_failure(
            &mut validator,
            &birth,
            &SidecarEvent::Pong,
            HostProtocolError::UnexpectedEvent,
        );
    }

    #[test]
    fn stderr_metadata_for_all_host_roles_cannot_include_child_content() {
        let secret = "token=secret publication=/private/vault/orion.db";
        for role in [
            HostProtocolRole::Manager,
            HostProtocolRole::Cron,
            HostProtocolRole::Bot,
            HostProtocolRole::Registry,
        ] {
            let metadata = sanitized_host_stderr_metadata(role, 77, secret.len());
            assert_eq!(
                metadata,
                format!(
                    "role={} generation=77 event=stderr bytes={}",
                    role.as_str(),
                    secret.len()
                )
            );
            assert!(!metadata.contains(secret));
            assert!(!metadata.contains("token="));
            assert!(!metadata.contains("/private/"));
        }
    }

    #[tokio::test]
    async fn validated_reader_requires_exact_activation_before_publication_handoff() {
        let birth = launch_birth();
        let hello_line = serde_json::to_string(&hello(&birth)).unwrap();
        let ready_line = serde_json::to_string(&ready(&birth)).unwrap();
        let activation = HostActivationRequest::for_test(
            birth.generation,
            "8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18",
        );
        let activation_ack = serde_json::json!({
            "type": "ack",
            "command": "activate",
            "requestId": "8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18",
            "ok": true,
            "processGeneration": birth.generation,
        });
        let (mut input, output) = tokio::io::duplex(4096);
        input
            .write_all(
                format!("{hello_line}\n{ready_line}\n{activation_ack}\n{{\"type\":\"pong\"}}\n")
                    .as_bytes(),
            )
            .await
            .unwrap();
        drop(input);

        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (activation_request_tx, activation_request_rx) = tokio::sync::oneshot::channel();
        let (activation_result_tx, activation_result_rx) = tokio::sync::oneshot::channel();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        let (runtime_tx, mut runtime_rx) = tokio::sync::mpsc::channel(1);
        let reader = tokio::spawn(async move {
            let mut lines = BufReader::new(output).lines();
            let mut validator = HostProtocolValidator::new(&birth);
            if await_validated_host_activation(
                &mut lines,
                &mut validator,
                startup_tx,
                activation_request_rx,
                activation_result_tx,
                handoff_rx,
            )
            .await
            {
                runtime_tx
                    .send(lines.next_line().await.unwrap())
                    .await
                    .unwrap();
            }
        });

        tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
            .await
            .expect("startup result deadlock guard")
            .expect("startup result rendezvous")
            .expect("exact hello then ready");
        assert!(matches!(
            runtime_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));

        activation_request_tx
            .send(activation)
            .expect("register activation expectation");
        tokio::time::timeout(std::time::Duration::from_secs(1), activation_result_rx)
            .await
            .expect("activation result deadlock guard")
            .expect("activation result rendezvous")
            .expect("exact activation ack");
        assert!(matches!(
            runtime_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));

        handoff_tx
            .send(())
            .expect("publish handoff acknowledgement");
        assert_eq!(
            tokio::time::timeout(std::time::Duration::from_secs(1), runtime_rx.recv())
                .await
                .expect("post-handoff read deadlock guard")
                .flatten()
                .as_deref(),
            Some(r#"{"type":"pong"}"#)
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), reader)
            .await
            .expect("post-handoff reader shutdown deadlock guard")
            .unwrap();
    }

    #[test]
    fn activation_ack_requires_exact_full_shape_and_positive_correlation() {
        let request = HostActivationRequest::for_test(42, "8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18");
        let cases = [
            (
                r#"{"type":"ack","command":"activate","requestId":"8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18","ok":true}"#,
                HostProtocolError::MalformedActivationAck,
            ),
            (
                r#"{"type":"ack","command":"activate","requestId":"8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18","ok":true,"processGeneration":42,"extra":true}"#,
                HostProtocolError::MalformedActivationAck,
            ),
            (
                r#"{"type":"ready","command":"activate","requestId":"8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18","ok":true,"processGeneration":42}"#,
                HostProtocolError::ActivationTypeMismatch,
            ),
            (
                r#"{"type":"ack","command":"shutdown","requestId":"8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18","ok":true,"processGeneration":42}"#,
                HostProtocolError::ActivationCommandMismatch,
            ),
            (
                r#"{"type":"ack","command":"activate","requestId":"954efbd4-9d86-4758-a42f-202ddb4bedaf","ok":true,"processGeneration":42}"#,
                HostProtocolError::ActivationRequestMismatch,
            ),
            (
                r#"{"type":"ack","command":"activate","requestId":"8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18","ok":true,"processGeneration":43}"#,
                HostProtocolError::ProcessGenerationMismatch,
            ),
            (
                r#"{"type":"ack","command":"activate","requestId":"8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18","ok":false,"processGeneration":42}"#,
                HostProtocolError::ActivationRejected,
            ),
        ];

        for (json, expected) in cases {
            assert_eq!(request.validate_ack_json(json), Err(expected));
        }
        assert_eq!(
            request.validate_ack_json(
                r#"{"type":"ack","command":"activate","requestId":"8dbe24d0-b24e-4b3b-8fa6-a3fce3866e18","ok":true,"processGeneration":42}"#,
            ),
            Ok(())
        );
    }

    #[tokio::test]
    async fn validated_reader_reports_wrong_ready_generation_without_handoff_or_runtime() {
        let birth = launch_birth();
        let hello_line = serde_json::to_string(&hello(&birth)).unwrap();
        let wrong_ready = SidecarEvent::Ready {
            protocol_version: SUPPORTED_PROTOCOL_VERSION,
            process_generation: birth.generation + 1,
            profile_generation: birth.profile_generation().to_string(),
            host_role: birth.role.as_str().to_string(),
            active_database_publication_digest: birth.active_database_publication_digest.clone(),
        };
        let ready_line = serde_json::to_string(&wrong_ready).unwrap();
        let (mut input, output) = tokio::io::duplex(4096);
        input
            .write_all(format!("{hello_line}\n{ready_line}\n{{\"type\":\"pong\"}}\n").as_bytes())
            .await
            .unwrap();
        drop(input);

        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        let (runtime_tx, mut runtime_rx) = tokio::sync::mpsc::channel(1);
        let reader = tokio::spawn(async move {
            let mut lines = BufReader::new(output).lines();
            let mut validator = HostProtocolValidator::new(&birth);
            if await_validated_host_birth(&mut lines, &mut validator, startup_tx, handoff_rx).await
            {
                runtime_tx
                    .send(lines.next_line().await.unwrap())
                    .await
                    .unwrap();
            }
        });

        assert_eq!(
            tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
                .await
                .expect("startup rejection deadlock guard")
                .expect("startup rejection rendezvous"),
            Err(HostProtocolError::ProcessGenerationMismatch)
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), reader)
            .await
            .expect("mismatched reader shutdown deadlock guard")
            .unwrap();
        assert!(handoff_tx.send(()).is_err());
        assert!(matches!(
            runtime_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Disconnected)
        ));
    }

    #[tokio::test]
    async fn validated_reader_eof_after_hello_closes_startup_without_handoff() {
        let birth = launch_birth();
        let hello_line = serde_json::to_string(&hello(&birth)).unwrap();
        let (mut input, output) = tokio::io::duplex(4096);
        input
            .write_all(format!("{hello_line}\n").as_bytes())
            .await
            .unwrap();
        drop(input);

        let (startup_tx, startup_rx) =
            tokio::sync::oneshot::channel::<Result<(), HostProtocolError>>();
        let (handoff_tx, handoff_rx) = tokio::sync::oneshot::channel();
        let reader = tokio::spawn(async move {
            let mut lines = BufReader::new(output).lines();
            let mut validator = HostProtocolValidator::new(&birth);
            assert!(
                !await_validated_host_birth(&mut lines, &mut validator, startup_tx, handoff_rx,)
                    .await
            );
        });

        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(1), startup_rx)
                .await
                .expect("EOF startup deadlock guard")
                .is_err(),
            "EOF before exact Ready must close the startup rendezvous"
        );
        tokio::time::timeout(std::time::Duration::from_secs(1), reader)
            .await
            .expect("EOF reader shutdown deadlock guard")
            .unwrap();
        assert!(handoff_tx.send(()).is_err());
    }

    #[test]
    fn post_handoff_runtime_validator_accepts_expected_types_and_sticks_on_first_violation() {
        #[derive(Debug, serde::Deserialize)]
        #[serde(tag = "type")]
        enum ProbeEvent {
            #[serde(rename = "pong")]
            Pong,
            #[serde(rename = "status")]
            Status { running: bool },
            #[serde(other)]
            Unknown,
        }

        let mut validator = HostRuntimeLifetimeValidator::new();
        assert!(matches!(
            validator.accept_json::<ProbeEvent>(r#"{"type":"pong"}"#),
            Ok(ProbeEvent::Pong)
        ));
        assert!(matches!(
            validator.accept_json::<ProbeEvent>(r#"{"type":"status","running":true}"#),
            Ok(ProbeEvent::Status { running: true })
        ));
        assert!(matches!(
            validator.accept_json::<ProbeEvent>(r#"{"type":"futureEvent","payload":1}"#),
            Ok(ProbeEvent::Unknown)
        ));

        // A malformed known payload is a violation…
        assert!(matches!(
            validator.accept_json::<ProbeEvent>(r#"{"type":"status","running":"yes"}"#),
            Err(HostRuntimeLifetimeError::MalformedEvent)
        ));
        // …and the failure is sticky: well-formed traffic replays the error.
        assert!(matches!(
            validator.accept_json::<ProbeEvent>(r#"{"type":"pong"}"#),
            Err(HostRuntimeLifetimeError::MalformedEvent)
        ));

        let mut hello_validator = HostRuntimeLifetimeValidator::new();
        assert!(matches!(
            hello_validator.accept_json::<ProbeEvent>(r#"{"type":"hello"}"#),
            Err(HostRuntimeLifetimeError::HelloAfterHandoff)
        ));
        assert!(matches!(
            hello_validator.accept_json::<ProbeEvent>(r#"{"type":"pong"}"#),
            Err(HostRuntimeLifetimeError::HelloAfterHandoff)
        ));

        let mut ready_validator = HostRuntimeLifetimeValidator::new();
        assert!(matches!(
            ready_validator.accept_json::<ProbeEvent>(r#"{"type":"ready"}"#),
            Err(HostRuntimeLifetimeError::ReadyAfterHandoff)
        ));

        let mut junk_validator = HostRuntimeLifetimeValidator::new();
        assert!(matches!(
            junk_validator.accept_json::<ProbeEvent>("not json"),
            Err(HostRuntimeLifetimeError::MalformedEvent)
        ));

        let mut untagged_validator = HostRuntimeLifetimeValidator::new();
        assert!(matches!(
            untagged_validator.accept_json::<ProbeEvent>(r#"{"untyped":true}"#),
            Err(HostRuntimeLifetimeError::MalformedEvent)
        ));
    }
}
