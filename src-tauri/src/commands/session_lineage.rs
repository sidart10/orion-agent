//! Durable Pi session lineage commands.
//!
//! A pending immutable request is committed under a short SQLite guard, Pi
//! continuity is prepared after that guard is released, and target rows plus
//! the adopted receipt are committed atomically. Legacy runtime artifacts are
//! forensic inputs only and are never copied, rewritten, or removed here.

use crate::commands::session::CreateSessionResult;
use crate::db::DbState;
use crate::sidecar::events::SidecarEvent;
use crate::sidecar::registry::ControlWaitError;
use crate::sidecar::types::{PiLineageSource, PiLineageTranscriptTurn, SidecarCommand};
use crate::sidecar::SidecarRegistry;
use crate::state::AppState;
use crate::vault::{get_orion_home_from_state, ActiveVaultState};
use futures_util::FutureExt;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineageMode {
    Fork,
    Merge,
}

impl LineageMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Fork => "fork",
            Self::Merge => "merge",
        }
    }
}

#[derive(Debug, Clone)]
pub struct LineageCoreRequest {
    pub mode: LineageMode,
    pub source_conversation_ids: Vec<String>,
    pub target_session_id: String,
    pub target_conversation_id: String,
    pub display_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LineageControlRequest {
    pub control_request_id: String,
    pub execution_owner_conversation_id: String,
    pub target_conversation_id: String,
    pub expected_input_digest: String,
    pub command: SidecarCommand,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineageCommandError {
    pub code: String,
    pub message: String,
    pub mode: LineageMode,
    pub target_session_id: String,
    pub target_conversation_id: String,
    pub retryable: bool,
}

impl LineageCommandError {
    fn new(
        request: &LineageCoreRequest,
        code: impl Into<String>,
        message: impl Into<String>,
        retryable: bool,
    ) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            mode: request.mode,
            target_session_id: request.target_session_id.clone(),
            target_conversation_id: request.target_conversation_id.clone(),
            retryable,
        }
    }
}

const MAX_LINEAGE_SOURCES: usize = 40;
const MAX_LINEAGE_TURNS: usize = 40;
const MAX_TRANSCRIPT_UTF16: usize = 2_000;
const MAX_DURABLE_ID_BYTES: usize = 128;
const TRUNCATION_SUFFIX: &str = "... [truncated]";
const LINEAGE_CALLER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const LINEAGE_TERMINAL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);

#[derive(Debug, Clone, Copy)]
pub struct LineageSupervisionTimings {
    pub caller_timeout: std::time::Duration,
    pub terminal_timeout: std::time::Duration,
}

impl Default for LineageSupervisionTimings {
    fn default() -> Self {
        Self {
            caller_timeout: LINEAGE_CALLER_TIMEOUT,
            // The extra 15 seconds keeps the real pending response routable
            // after the caller receives its typed 30-second indeterminate.
            terminal_timeout: LINEAGE_TERMINAL_TIMEOUT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SourceSnapshot {
    conversation_id: String,
    session_id: String,
    #[serde(rename = "type")]
    session_type: String,
    project_id: Option<String>,
    sdk_session_id: Option<String>,
    runtime_kind: String,
    runtime_session_id: Option<String>,
    legacy_sdk_session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BoundedTranscriptTurn {
    role: String,
    content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestSnapshotDigestInput<'a> {
    operation_id: &'a str,
    mode: LineageMode,
    target_session_id: &'a str,
    target_conversation_id: &'a str,
    canonical_parent_session_id: &'a str,
    canonical_parent_conversation_id: &'a str,
    ordered_source_conversation_ids: &'a [String],
    sources: &'a [SourceSnapshot],
    transcript: &'a [BoundedTranscriptTurn],
    target_cwd: &'a str,
    display_name: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SidecarDigestSource<'a> {
    conversation_id: &'a str,
    runtime_kind: &'a str,
    runtime_session_id: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SidecarDigestTranscript<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SidecarDigestInput<'a> {
    operation_id: &'a str,
    mode: LineageMode,
    sources: Vec<SidecarDigestSource<'a>>,
    target_conversation_id: &'a str,
    target_cwd: &'a str,
    transcript: Vec<SidecarDigestTranscript<'a>>,
    execution_owner_conversation_id: &'a str,
}

#[derive(Debug, Clone)]
struct PreparedSnapshot {
    sources: Vec<SourceSnapshot>,
    transcript: Vec<BoundedTranscriptTurn>,
    target_cwd: String,
    display_name: String,
    request_snapshot_digest: String,
    status: String,
    sidecar_input_digest: Option<String>,
    prepared_action: Option<String>,
    prepared_runtime_kind: Option<String>,
    prepared_runtime_session_id: Option<String>,
}

#[derive(Debug, Clone)]
struct PreparedReceipt {
    input_digest: String,
    action: String,
    runtime_kind: String,
    runtime_session_id: Option<String>,
}

enum DecodedControlOutcome {
    Prepared(PreparedReceipt),
    Failure {
        code: String,
        message: String,
        retryable: bool,
    },
}

struct DecodedControlResponse {
    process_generation: u64,
    outcome: DecodedControlOutcome,
}

#[derive(Debug)]
struct StoredOperation {
    operation_id: String,
    target_session_id: String,
    target_conversation_id: String,
    mode: String,
    canonical_parent_session_id: String,
    canonical_parent_conversation_id: String,
    ordered_source_conversation_ids_json: String,
    ordered_source_conversation_ids_digest: String,
    source_snapshot_json: String,
    bounded_transcript_json: String,
    target_cwd: String,
    display_name: String,
    request_snapshot_digest: String,
    status: String,
    sidecar_input_digest: Option<String>,
    prepared_action: Option<String>,
    prepared_runtime_kind: Option<String>,
    prepared_runtime_session_id: Option<String>,
    adopted_at: Option<String>,
}

fn canonical_json<T: Serialize>(value: &T) -> Result<String, serde_json::Error> {
    serde_json::to_string(value)
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn canonical_digest<T: Serialize>(value: &T) -> Result<String, serde_json::Error> {
    canonical_json(value).map(|json| sha256_hex(json.as_bytes()))
}

fn is_lower_hex_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_safe_id(value: &str) -> bool {
    (1..=MAX_DURABLE_ID_BYTES).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn invalid_input(request: &LineageCoreRequest, message: &'static str) -> LineageCommandError {
    LineageCommandError::new(request, "INVALID_LINEAGE_INPUT", message, false)
}

fn conflict(request: &LineageCoreRequest) -> LineageCommandError {
    LineageCommandError::new(
        request,
        "LINEAGE_CONFLICT",
        "Session lineage target conflicts with existing state",
        false,
    )
}

fn corrupt_journal(request: &LineageCoreRequest) -> LineageCommandError {
    LineageCommandError::new(
        request,
        "LINEAGE_JOURNAL_CORRUPT",
        "Session lineage recovery data is invalid",
        false,
    )
}

fn validate_request_ids(request: &LineageCoreRequest) -> Result<(), LineageCommandError> {
    let source_count = request.source_conversation_ids.len();
    if !is_safe_id(&request.target_session_id)
        || !is_safe_id(&request.target_conversation_id)
        || request.target_session_id == request.target_conversation_id
    {
        return Err(invalid_input(
            request,
            "Safe distinct target IDs are required",
        ));
    }
    let count_valid = match request.mode {
        LineageMode::Fork => source_count == 1,
        LineageMode::Merge => (1..=MAX_LINEAGE_SOURCES).contains(&source_count),
    };
    if !count_valid {
        return Err(invalid_input(request, "Invalid number of lineage sources"));
    }
    let mut distinct = HashSet::with_capacity(source_count);
    if request
        .source_conversation_ids
        .iter()
        .any(|id| !is_safe_id(id) || !distinct.insert(id.as_str()))
    {
        return Err(invalid_input(
            request,
            "Lineage source IDs must be safe and distinct",
        ));
    }
    if request
        .source_conversation_ids
        .iter()
        .any(|id| id == &request.target_conversation_id || id == &request.target_session_id)
    {
        return Err(invalid_input(
            request,
            "Target IDs cannot be lineage sources",
        ));
    }
    if request
        .display_name
        .as_deref()
        .is_some_and(|value| value.trim().is_empty())
    {
        return Err(invalid_input(request, "Display name cannot be empty"));
    }
    Ok(())
}

fn query_operations(
    transaction: &rusqlite::Transaction<'_>,
    request: &LineageCoreRequest,
) -> Result<Vec<StoredOperation>, rusqlite::Error> {
    let mut statement = transaction.prepare(
        "SELECT operation_id,target_session_id,target_conversation_id,mode,
                canonical_parent_session_id,canonical_parent_conversation_id,
                ordered_source_conversation_ids_json,ordered_source_conversation_ids_digest,
                source_snapshot_json,bounded_transcript_json,target_cwd,display_name,
                request_snapshot_digest,status,sidecar_input_digest,prepared_action,
                prepared_runtime_kind,prepared_runtime_session_id,adopted_at
         FROM session_lineage_operations
         WHERE operation_id IN (?1,?2)
            OR target_session_id IN (?1,?2)
            OR target_conversation_id IN (?1,?2)",
    )?;
    let rows = statement.query_map(
        params![request.target_session_id, request.target_conversation_id],
        |row| {
            Ok(StoredOperation {
                operation_id: row.get(0)?,
                target_session_id: row.get(1)?,
                target_conversation_id: row.get(2)?,
                mode: row.get(3)?,
                canonical_parent_session_id: row.get(4)?,
                canonical_parent_conversation_id: row.get(5)?,
                ordered_source_conversation_ids_json: row.get(6)?,
                ordered_source_conversation_ids_digest: row.get(7)?,
                source_snapshot_json: row.get(8)?,
                bounded_transcript_json: row.get(9)?,
                target_cwd: row.get(10)?,
                display_name: row.get(11)?,
                request_snapshot_digest: row.get(12)?,
                status: row.get(13)?,
                sidecar_input_digest: row.get(14)?,
                prepared_action: row.get(15)?,
                prepared_runtime_kind: row.get(16)?,
                prepared_runtime_session_id: row.get(17)?,
                adopted_at: row.get(18)?,
            })
        },
    )?;
    rows.collect()
}

fn target_row_counts(
    transaction: &rusqlite::Transaction<'_>,
    request: &LineageCoreRequest,
) -> Result<(i64, i64), rusqlite::Error> {
    let conversations = transaction.query_row(
        "SELECT COUNT(*) FROM conversations WHERE id IN (?1,?2)",
        params![request.target_session_id, request.target_conversation_id],
        |row| row.get(0),
    )?;
    let sessions = transaction.query_row(
        "SELECT COUNT(*) FROM session_index WHERE id IN (?1,?2)",
        params![request.target_session_id, request.target_conversation_id],
        |row| row.get(0),
    )?;
    Ok((conversations, sessions))
}

fn validate_runtime_identity(source: &SourceSnapshot) -> bool {
    let runtime_id = source
        .runtime_session_id
        .as_deref()
        .filter(|value| !value.trim().is_empty());
    match source.runtime_kind.as_str() {
        "unknown" => runtime_id.is_none(),
        "pi" => runtime_id.is_some(),
        "legacy" => {
            runtime_id.is_some()
                && source
                    .legacy_sdk_session_id
                    .as_deref()
                    .is_some_and(|value| !value.trim().is_empty())
        }
        _ => false,
    }
}

fn load_sources(
    transaction: &rusqlite::Transaction<'_>,
    request: &LineageCoreRequest,
) -> Result<Vec<SourceSnapshot>, LineageCommandError> {
    let mut sources = Vec::with_capacity(request.source_conversation_ids.len());
    for conversation_id in &request.source_conversation_ids {
        let mut statement = transaction
            .prepare(
                "SELECT c.id,si.id,c.type,c.project_id,c.sdk_session_id,c.runtime_kind,
                        c.runtime_session_id,c.legacy_sdk_session_id
                 FROM conversations c
                 JOIN session_index si ON si.conversation_id=c.id
                 WHERE c.id=?1",
            )
            .map_err(|_| corrupt_journal(request))?;
        let rows = statement
            .query_map(params![conversation_id], |row| {
                Ok(SourceSnapshot {
                    conversation_id: row.get(0)?,
                    session_id: row.get(1)?,
                    session_type: row.get(2)?,
                    project_id: row.get(3)?,
                    sdk_session_id: row.get(4)?,
                    runtime_kind: row.get(5)?,
                    runtime_session_id: row.get(6)?,
                    legacy_sdk_session_id: row.get(7)?,
                })
            })
            .map_err(|_| corrupt_journal(request))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| corrupt_journal(request))?;
        if rows.len() != 1 {
            return Err(invalid_input(
                request,
                "Every source must map to exactly one conversation and session",
            ));
        }
        let source = rows.into_iter().next().expect("one source row");
        if !is_safe_id(&source.session_id)
            || source.session_id == request.target_session_id
            || source.session_id == request.target_conversation_id
            || !validate_runtime_identity(&source)
        {
            return Err(invalid_input(request, "Stored source identity is invalid"));
        }
        sources.push(source);
    }
    Ok(sources)
}

#[derive(Debug, Clone)]
struct MessageCandidate {
    source_order: usize,
    message_id: String,
    role: String,
    content: String,
    created_at: String,
}

fn bound_utf16(content: &str) -> String {
    if content.encode_utf16().count() <= MAX_TRANSCRIPT_UTF16 {
        return content.to_string();
    }
    let allowed = MAX_TRANSCRIPT_UTF16 - TRUNCATION_SUFFIX.encode_utf16().count();
    let mut used = 0;
    let mut output = String::new();
    for character in content.chars() {
        let units = character.len_utf16();
        if used + units > allowed {
            break;
        }
        output.push(character);
        used += units;
    }
    output.push_str(TRUNCATION_SUFFIX);
    output
}

fn source_messages(
    transaction: &rusqlite::Transaction<'_>,
    source_order: usize,
    conversation_id: &str,
) -> Result<Vec<MessageCandidate>, rusqlite::Error> {
    let mut statement = transaction.prepare(
        "SELECT id,role,content,created_at FROM messages
         WHERE conversation_id=?1 AND role IN ('user','assistant') AND length(content)>0
         ORDER BY created_at DESC,id DESC LIMIT 40",
    )?;
    let messages = statement
        .query_map(params![conversation_id], |row| {
            Ok(MessageCandidate {
                source_order,
                message_id: row.get(0)?,
                role: row.get(1)?,
                content: row.get(2)?,
                created_at: row.get(3)?,
            })
        })?
        .collect();
    messages
}

fn build_transcript(
    transaction: &rusqlite::Transaction<'_>,
    request: &LineageCoreRequest,
) -> Result<Vec<BoundedTranscriptTurn>, LineageCommandError> {
    let mut per_source = request
        .source_conversation_ids
        .iter()
        .enumerate()
        .map(|(order, id)| {
            source_messages(transaction, order, id).map_err(|_| {
                LineageCommandError::new(
                    request,
                    "LINEAGE_DATABASE_ERROR",
                    "Unable to read lineage history",
                    true,
                )
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let true_merge = request.mode == LineageMode::Merge && per_source.len() > 1;
    let mut selected = if true_merge {
        if per_source.iter().any(Vec::is_empty) {
            return Err(invalid_input(
                request,
                "Every merge source must have visible history",
            ));
        }
        per_source
            .iter()
            .map(|messages| messages[0].clone())
            .collect::<Vec<_>>()
    } else {
        per_source.pop().unwrap_or_default()
    };
    if true_merge {
        let guaranteed = selected
            .iter()
            .map(|message| (message.source_order, message.message_id.clone()))
            .collect::<HashSet<_>>();
        let mut remaining = per_source
            .into_iter()
            .flatten()
            .filter(|message| {
                !guaranteed.contains(&(message.source_order, message.message_id.clone()))
            })
            .collect::<Vec<_>>();
        remaining.sort_by(|left, right| {
            right
                .created_at
                .cmp(&left.created_at)
                .then_with(|| right.source_order.cmp(&left.source_order))
                .then_with(|| right.message_id.cmp(&left.message_id))
        });
        selected.extend(
            remaining
                .into_iter()
                .take(MAX_LINEAGE_TURNS.saturating_sub(selected.len())),
        );
    }
    selected.sort_by(|left, right| {
        left.created_at
            .cmp(&right.created_at)
            .then_with(|| left.source_order.cmp(&right.source_order))
            .then_with(|| left.message_id.cmp(&right.message_id))
    });
    Ok(selected
        .into_iter()
        .map(|message| {
            let content = if true_merge {
                format!(
                    "[source:{:02} conversation:{}]\n{}",
                    message.source_order,
                    request.source_conversation_ids[message.source_order],
                    message.content
                )
            } else {
                message.content
            };
            BoundedTranscriptTurn {
                role: message.role,
                content: bound_utf16(&content),
            }
        })
        .collect())
}

fn canonical_existing_dir(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    std::fs::canonicalize(path)
        .ok()
        .filter(|canonical| canonical.is_dir())
}

fn project_path_candidate(path: &Path, active_vault_root: &Path) -> PathBuf {
    let directory = match path.file_name().and_then(|name| name.to_str()) {
        Some("index.md" | "_meta.yaml") => path.parent().unwrap_or(path),
        _ => path,
    };
    if directory.is_absolute() {
        directory.to_path_buf()
    } else if let Ok(relative) = directory.strip_prefix(Path::new("~/Orion")) {
        active_vault_root.join(relative)
    } else if let Ok(relative) = directory.strip_prefix(Path::new("Orion")) {
        active_vault_root.join(relative)
    } else {
        active_vault_root.join(directory)
    }
}

fn external_path_candidate(path: &str) -> Option<PathBuf> {
    if let Some(relative) = path.strip_prefix("~/") {
        return dirs::home_dir().map(|home| home.join(relative));
    }
    let candidate = PathBuf::from(path);
    candidate.is_absolute().then_some(candidate)
}

fn resolve_target_cwd(
    transaction: &rusqlite::Transaction<'_>,
    source_zero: &SourceSnapshot,
    active_vault_root: &Path,
    request: &LineageCoreRequest,
) -> Result<String, LineageCommandError> {
    let resolved = if let Some(project_id) = source_zero.project_id.as_deref() {
        let project = transaction
            .query_row(
                "SELECT path,external_path FROM para_projects WHERE id=?1",
                params![project_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
            )
            .optional()
            .map_err(|_| corrupt_journal(request))?
            .ok_or_else(|| invalid_input(request, "Source project is not registered"))?;
        project
            .1
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .and_then(external_path_candidate)
            .as_deref()
            .and_then(canonical_existing_dir)
            .or_else(|| {
                canonical_existing_dir(&project_path_candidate(
                    Path::new(&project.0),
                    active_vault_root,
                ))
            })
            .or_else(|| canonical_existing_dir(active_vault_root))
            .ok_or_else(|| invalid_input(request, "Source project path is unavailable"))?
    } else {
        canonical_existing_dir(active_vault_root)
            .ok_or_else(|| invalid_input(request, "Active vault path is unavailable"))?
    };
    resolved
        .to_str()
        .map(str::to_string)
        .ok_or_else(|| invalid_input(request, "Target path is not valid UTF-8"))
}

fn snapshot_digest(
    request: &LineageCoreRequest,
    sources: &[SourceSnapshot],
    transcript: &[BoundedTranscriptTurn],
    target_cwd: &str,
    display_name: &str,
) -> Result<String, LineageCommandError> {
    canonical_digest(&RequestSnapshotDigestInput {
        operation_id: &request.target_session_id,
        mode: request.mode,
        target_session_id: &request.target_session_id,
        target_conversation_id: &request.target_conversation_id,
        canonical_parent_session_id: &sources[0].session_id,
        canonical_parent_conversation_id: &sources[0].conversation_id,
        ordered_source_conversation_ids: &request.source_conversation_ids,
        sources,
        transcript,
        target_cwd,
        display_name,
    })
    .map_err(|_| corrupt_journal(request))
}

fn valid_prepared_pairing(
    action: Option<&str>,
    runtime_kind: Option<&str>,
    runtime_session_id: Option<&str>,
) -> bool {
    let nonempty_runtime_id = runtime_session_id.is_some_and(|value| !value.trim().is_empty());
    matches!(
        (
            action,
            runtime_kind,
            nonempty_runtime_id,
            runtime_session_id
        ),
        (Some("cloned"), Some("pi"), true, Some(_))
            | (Some("seeded"), Some("unknown"), false, None)
            | (Some("existing"), Some("pi"), true, Some(_))
            | (Some("existing"), Some("unknown"), false, None)
    )
}

fn load_stored_snapshot(
    operation: StoredOperation,
    request: &LineageCoreRequest,
) -> Result<PreparedSnapshot, LineageCommandError> {
    if operation.operation_id != request.target_session_id
        || operation.target_session_id != request.target_session_id
        || operation.target_conversation_id != request.target_conversation_id
        || operation.mode != request.mode.as_str()
    {
        return Err(conflict(request));
    }
    if request
        .display_name
        .as_deref()
        .is_some_and(|display| display != operation.display_name)
    {
        return Err(conflict(request));
    }
    let ordered_ids: Vec<String> =
        serde_json::from_str(&operation.ordered_source_conversation_ids_json)
            .map_err(|_| corrupt_journal(request))?;
    let sources: Vec<SourceSnapshot> = serde_json::from_str(&operation.source_snapshot_json)
        .map_err(|_| corrupt_journal(request))?;
    let transcript: Vec<BoundedTranscriptTurn> =
        serde_json::from_str(&operation.bounded_transcript_json)
            .map_err(|_| corrupt_journal(request))?;
    if canonical_json(&ordered_ids).map_err(|_| corrupt_journal(request))?
        != operation.ordered_source_conversation_ids_json
        || canonical_json(&sources).map_err(|_| corrupt_journal(request))?
            != operation.source_snapshot_json
        || canonical_json(&transcript).map_err(|_| corrupt_journal(request))?
            != operation.bounded_transcript_json
        || ordered_ids != request.source_conversation_ids
        || sources.len() != ordered_ids.len()
        || sources.is_empty()
        || sources
            .iter()
            .zip(&ordered_ids)
            .any(|(source, id)| &source.conversation_id != id)
        || sources.iter().any(|source| {
            !is_safe_id(&source.conversation_id)
                || !is_safe_id(&source.session_id)
                || !validate_runtime_identity(source)
        })
        || transcript.len() > MAX_LINEAGE_TURNS
        || transcript.iter().any(|turn| {
            !matches!(turn.role.as_str(), "user" | "assistant")
                || turn.content.encode_utf16().count() > MAX_TRANSCRIPT_UTF16
        })
        || operation.canonical_parent_session_id != sources[0].session_id
        || operation.canonical_parent_conversation_id != sources[0].conversation_id
        || sources.iter().any(|source| {
            source.session_id == request.target_session_id
                || source.session_id == request.target_conversation_id
        })
        || !Path::new(&operation.target_cwd).is_absolute()
        || operation.display_name.trim().is_empty()
    {
        return Err(corrupt_journal(request));
    }
    let ordered_digest = canonical_digest(&ordered_ids).map_err(|_| corrupt_journal(request))?;
    if !is_lower_hex_digest(&operation.ordered_source_conversation_ids_digest)
        || ordered_digest != operation.ordered_source_conversation_ids_digest
    {
        return Err(corrupt_journal(request));
    }
    let expected_snapshot_digest = snapshot_digest(
        request,
        &sources,
        &transcript,
        &operation.target_cwd,
        &operation.display_name,
    )?;
    if !is_lower_hex_digest(&operation.request_snapshot_digest)
        || expected_snapshot_digest != operation.request_snapshot_digest
    {
        return Err(corrupt_journal(request));
    }
    let result_shape_valid = match operation.status.as_str() {
        "pending" => {
            operation.sidecar_input_digest.is_none()
                && operation.prepared_action.is_none()
                && operation.prepared_runtime_kind.is_none()
                && operation.prepared_runtime_session_id.is_none()
                && operation.adopted_at.is_none()
        }
        "adopted" => {
            operation
                .sidecar_input_digest
                .as_deref()
                .is_some_and(is_lower_hex_digest)
                && operation
                    .adopted_at
                    .as_deref()
                    .is_some_and(|value| !value.trim().is_empty())
                && valid_prepared_pairing(
                    operation.prepared_action.as_deref(),
                    operation.prepared_runtime_kind.as_deref(),
                    operation.prepared_runtime_session_id.as_deref(),
                )
        }
        _ => false,
    };
    if !result_shape_valid {
        return Err(corrupt_journal(request));
    }
    Ok(PreparedSnapshot {
        sources,
        transcript,
        target_cwd: operation.target_cwd,
        display_name: operation.display_name,
        request_snapshot_digest: operation.request_snapshot_digest,
        status: operation.status,
        sidecar_input_digest: operation.sidecar_input_digest,
        prepared_action: operation.prepared_action,
        prepared_runtime_kind: operation.prepared_runtime_kind,
        prepared_runtime_session_id: operation.prepared_runtime_session_id,
    })
}

fn prepare_database_phase(
    db: &Arc<Mutex<rusqlite::Connection>>,
    request: &LineageCoreRequest,
    active_vault_root: &Path,
) -> Result<PreparedSnapshot, LineageCommandError> {
    validate_request_ids(request)?;
    let mut connection = db.lock().map_err(|_| {
        LineageCommandError::new(
            request,
            "LINEAGE_DATABASE_ERROR",
            "Session lineage database is unavailable",
            true,
        )
    })?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| {
            LineageCommandError::new(
                request,
                "LINEAGE_DATABASE_ERROR",
                "Session lineage database is unavailable",
                true,
            )
        })?;
    let operations =
        query_operations(&transaction, request).map_err(|_| corrupt_journal(request))?;
    if operations.len() > 1 {
        return Err(conflict(request));
    }
    if let Some(operation) = operations.into_iter().next() {
        let snapshot = load_stored_snapshot(operation, request)?;
        let (conversation_rows, session_rows) =
            target_row_counts(&transaction, request).map_err(|_| corrupt_journal(request))?;
        match snapshot.status.as_str() {
            "pending" if conversation_rows == 0 && session_rows == 0 => {}
            "pending" => return Err(conflict(request)),
            "adopted" => {}
            _ => return Err(corrupt_journal(request)),
        }
        transaction.commit().map_err(|_| {
            LineageCommandError::new(
                request,
                "LINEAGE_DATABASE_ERROR",
                "Session lineage database is unavailable",
                true,
            )
        })?;
        return Ok(snapshot);
    }
    let (conversation_rows, session_rows) =
        target_row_counts(&transaction, request).map_err(|_| corrupt_journal(request))?;
    if conversation_rows != 0 || session_rows != 0 {
        return Err(conflict(request));
    }
    let sources = load_sources(&transaction, request)?;
    let transcript = build_transcript(&transaction, request)?;
    let target_cwd = resolve_target_cwd(&transaction, &sources[0], active_vault_root, request)?;
    let display_name = request
        .display_name
        .clone()
        .unwrap_or_else(|| match request.mode {
            LineageMode::Fork => format!("Fork of {}", sources[0].session_id),
            LineageMode::Merge => format!("Merge of {} sessions", sources.len()),
        });
    let ordered_ids_json =
        canonical_json(&request.source_conversation_ids).map_err(|_| corrupt_journal(request))?;
    let ordered_ids_digest = sha256_hex(ordered_ids_json.as_bytes());
    let sources_json = canonical_json(&sources).map_err(|_| corrupt_journal(request))?;
    let transcript_json = canonical_json(&transcript).map_err(|_| corrupt_journal(request))?;
    let request_snapshot_digest =
        snapshot_digest(request, &sources, &transcript, &target_cwd, &display_name)?;
    transaction
        .execute(
            "INSERT INTO session_lineage_operations (
               operation_id,target_session_id,target_conversation_id,mode,
               canonical_parent_session_id,canonical_parent_conversation_id,
               ordered_source_conversation_ids_json,ordered_source_conversation_ids_digest,
               source_snapshot_json,bounded_transcript_json,target_cwd,display_name,
               request_snapshot_digest,status
             ) VALUES (?1,?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'pending')",
            params![
                request.target_session_id,
                request.target_conversation_id,
                request.mode.as_str(),
                sources[0].session_id,
                sources[0].conversation_id,
                ordered_ids_json,
                ordered_ids_digest,
                sources_json,
                transcript_json,
                target_cwd,
                display_name,
                request_snapshot_digest,
            ],
        )
        .map_err(|_| {
            LineageCommandError::new(
                request,
                "LINEAGE_DATABASE_ERROR",
                "Unable to persist the session lineage journal",
                true,
            )
        })?;
    transaction.commit().map_err(|_| {
        LineageCommandError::new(
            request,
            "LINEAGE_JOURNAL_INDETERMINATE",
            "Session lineage journal outcome is indeterminate",
            true,
        )
    })?;
    Ok(PreparedSnapshot {
        sources,
        transcript,
        target_cwd,
        display_name,
        request_snapshot_digest,
        status: "pending".to_string(),
        sidecar_input_digest: None,
        prepared_action: None,
        prepared_runtime_kind: None,
        prepared_runtime_session_id: None,
    })
}

fn sidecar_input_digest(
    operation_id: &str,
    mode: LineageMode,
    sources: &[SourceSnapshot],
    target_conversation_id: &str,
    target_cwd: &str,
    transcript: &[BoundedTranscriptTurn],
    execution_owner_conversation_id: &str,
) -> Result<String, serde_json::Error> {
    canonical_digest(&SidecarDigestInput {
        operation_id,
        mode,
        sources: sources
            .iter()
            .map(|source| SidecarDigestSource {
                conversation_id: &source.conversation_id,
                runtime_kind: &source.runtime_kind,
                runtime_session_id: source.runtime_session_id.as_deref(),
            })
            .collect(),
        target_conversation_id,
        target_cwd,
        transcript: transcript
            .iter()
            .map(|turn| SidecarDigestTranscript {
                role: &turn.role,
                content: &turn.content,
            })
            .collect(),
        execution_owner_conversation_id,
    })
}

#[doc(hidden)]
pub fn lineage_input_digest_test_vector(
    operation_id: &str,
    mode: LineageMode,
    conversation_id: &str,
    runtime_kind: &str,
    runtime_session_id: Option<&str>,
    target_conversation_id: &str,
    target_cwd: &str,
    role: &str,
    content: &str,
    execution_owner_conversation_id: &str,
) -> String {
    canonical_digest(&SidecarDigestInput {
        operation_id,
        mode,
        sources: vec![SidecarDigestSource {
            conversation_id,
            runtime_kind,
            runtime_session_id,
        }],
        target_conversation_id,
        target_cwd,
        transcript: vec![SidecarDigestTranscript { role, content }],
        execution_owner_conversation_id,
    })
    .expect("ordered lineage digest input serializes")
}

fn build_control_request(
    request: &LineageCoreRequest,
    snapshot: &PreparedSnapshot,
) -> Result<LineageControlRequest, LineageCommandError> {
    let execution_owner_conversation_id = snapshot.sources[0].conversation_id.clone();
    let control_request_id = format!("lineage-control-{}", uuid::Uuid::new_v4());
    let expected_input_digest = sidecar_input_digest(
        &request.target_session_id,
        request.mode,
        &snapshot.sources,
        &request.target_conversation_id,
        &snapshot.target_cwd,
        &snapshot.transcript,
        &execution_owner_conversation_id,
    )
    .map_err(|_| corrupt_journal(request))?;
    let command = SidecarCommand::PrepareSessionLineage {
        id: control_request_id.clone(),
        execution_owner_conversation_id: execution_owner_conversation_id.clone(),
        operation_id: request.target_session_id.clone(),
        mode: request.mode.as_str().to_string(),
        sources: snapshot
            .sources
            .iter()
            .map(|source| PiLineageSource {
                conversation_id: source.conversation_id.clone(),
                runtime_kind: source.runtime_kind.clone(),
                runtime_session_id: source.runtime_session_id.clone(),
            })
            .collect(),
        target_conversation_id: request.target_conversation_id.clone(),
        target_cwd: snapshot.target_cwd.clone(),
        transcript: snapshot
            .transcript
            .iter()
            .map(|turn| PiLineageTranscriptTurn {
                role: turn.role.clone(),
                content: turn.content.clone(),
            })
            .collect(),
    };
    Ok(LineageControlRequest {
        control_request_id,
        execution_owner_conversation_id,
        target_conversation_id: request.target_conversation_id.clone(),
        expected_input_digest,
        command,
    })
}

fn exact_response_keys(value: &serde_json::Value, expected: &[&str]) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    if object.len() != expected.len() {
        return false;
    }
    expected.iter().all(|key| object.contains_key(*key))
}

fn valid_process_generation(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('0')
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value.parse::<u64>().is_ok_and(|generation| generation > 0)
}

fn attested_sidecar_failure_retryability(code: &str) -> Option<bool> {
    match code {
        "LINEAGE_PREPARATION_BUSY" | "LINEAGE_UNAVAILABLE" => Some(true),
        "NO_CONTINUITY_SOURCE"
        | "CORRUPT_LINEAGE_TARGET"
        | "INVALID_LINEAGE_INPUT"
        | "LINEAGE_TARGET_CONFLICT"
        | "LINEAGE_OWNER_MISMATCH"
        | "LINEAGE_PROCESS_GENERATION_MISSING"
        | "LINEAGE_STAGE_UNAVAILABLE"
        | "LINEAGE_CLONE_FAILED"
        | "LINEAGE_PREPARATION_FAILED"
        | "CORRUPT_PI_SOURCE"
        | "PI_RUNTIME_ID_MISMATCH" => Some(false),
        _ => None,
    }
}

fn control_indeterminate(request: &LineageCoreRequest) -> LineageCommandError {
    LineageCommandError::new(
        request,
        "LINEAGE_CONTROL_INDETERMINATE",
        "Pi lineage preparation outcome is indeterminate",
        true,
    )
}

fn supervisor_indeterminate(request: &LineageCoreRequest) -> LineageCommandError {
    LineageCommandError::new(
        request,
        "LINEAGE_SUPERVISOR_INDETERMINATE",
        "Session lineage supervision terminated unexpectedly",
        true,
    )
}

fn target_quarantined(request: &LineageCoreRequest, message: String) -> LineageCommandError {
    LineageCommandError::new(request, "LINEAGE_TARGET_QUARANTINED", message, true)
}

fn decode_control_response(
    control_request: &LineageControlRequest,
    raw: serde_json::Value,
) -> Result<DecodedControlResponse, ()> {
    let success = raw
        .get("success")
        .and_then(serde_json::Value::as_bool)
        .ok_or(())?;
    let expected_keys: &[&str] = if success {
        &[
            "type",
            "id",
            "success",
            "executionOwnerConversationId",
            "processGeneration",
            "action",
            "runtimeKind",
            "runtimeSessionId",
            "inputDigest",
        ]
    } else {
        &[
            "type",
            "id",
            "success",
            "executionOwnerConversationId",
            "processGeneration",
            "code",
            "message",
        ]
    };
    if !exact_response_keys(&raw, expected_keys) {
        return Err(());
    }
    let event: SidecarEvent = serde_json::from_value(raw).map_err(|_| ())?;
    let SidecarEvent::SessionLineagePrepared {
        id,
        success: event_success,
        execution_owner_conversation_id,
        process_generation,
        action,
        runtime_kind,
        runtime_session_id,
        input_digest,
        code,
        message,
    } = event
    else {
        return Err(());
    };
    if id != control_request.control_request_id
        || execution_owner_conversation_id != control_request.execution_owner_conversation_id
        || !valid_process_generation(&process_generation)
        || event_success != success
    {
        return Err(());
    }
    let process_generation = process_generation.parse::<u64>().map_err(|_| ())?;
    if !success {
        let (Some(code), Some(message)) = (code, message) else {
            return Err(());
        };
        let retryable = attested_sidecar_failure_retryability(&code).ok_or(())?;
        if message.trim().is_empty()
            || message.len() > 512
            || message.contains('\n')
            || message.contains('\r')
        {
            return Err(());
        }
        return Ok(DecodedControlResponse {
            process_generation,
            outcome: DecodedControlOutcome::Failure {
                code,
                message,
                retryable,
            },
        });
    }
    let (Some(action), Some(runtime_kind), Some(input_digest)) =
        (action, runtime_kind, input_digest)
    else {
        return Err(());
    };
    if input_digest != control_request.expected_input_digest
        || !is_lower_hex_digest(&input_digest)
        || !valid_prepared_pairing(
            Some(&action),
            Some(&runtime_kind),
            runtime_session_id.as_deref(),
        )
    {
        return Err(());
    }
    Ok(DecodedControlResponse {
        process_generation,
        outcome: DecodedControlOutcome::Prepared(PreparedReceipt {
            input_digest,
            action,
            runtime_kind,
            runtime_session_id,
        }),
    })
}

fn parse_control_response(
    request: &LineageCoreRequest,
    control_request: &LineageControlRequest,
    raw: serde_json::Value,
) -> Result<PreparedReceipt, LineageCommandError> {
    let decoded = decode_control_response(control_request, raw)
        .map_err(|_| control_indeterminate(request))?;
    match decoded.outcome {
        DecodedControlOutcome::Prepared(receipt) => Ok(receipt),
        DecodedControlOutcome::Failure {
            code,
            message,
            retryable,
        } => Err(LineageCommandError::new(request, code, message, retryable)),
    }
}

fn map_control_transport_error(request: &LineageCoreRequest, error: &str) -> LineageCommandError {
    if error.starts_with("LINEAGE_FENCE_UNCONFIRMED:") {
        return target_quarantined(request, error.to_string());
    }
    if error.starts_with("CONTROL_INDETERMINATE:") {
        return control_indeterminate(request);
    }
    if error.starts_with("LINEAGE_TARGET_LIVE:") {
        return LineageCommandError::new(
            request,
            "LINEAGE_TARGET_LIVE",
            "The target conversation already has a live runtime",
            true,
        );
    }
    if error.starts_with("LINEAGE_PREPARATION_BUSY:") {
        return LineageCommandError::new(
            request,
            "LINEAGE_PREPARATION_BUSY",
            "Session lineage target preparation is already in progress",
            true,
        );
    }
    if error.starts_with("LINEAGE_INVALID_TARGET:") {
        return invalid_input(request, "Lineage source and target must be distinct");
    }
    LineageCommandError::new(
        request,
        "CONTROL_UNAVAILABLE",
        "Pi lineage preparation is temporarily unavailable",
        true,
    )
}

fn map_target_reservation_error(request: &LineageCoreRequest, error: &str) -> LineageCommandError {
    if error.starts_with("LINEAGE_TARGET_QUARANTINED:") {
        target_quarantined(request, error.to_string())
    } else {
        map_control_transport_error(request, error)
    }
}

fn receipt_from_snapshot(
    snapshot: &PreparedSnapshot,
    request: &LineageCoreRequest,
) -> Result<PreparedReceipt, LineageCommandError> {
    let receipt = PreparedReceipt {
        input_digest: snapshot
            .sidecar_input_digest
            .clone()
            .ok_or_else(|| corrupt_journal(request))?,
        action: snapshot
            .prepared_action
            .clone()
            .ok_or_else(|| corrupt_journal(request))?,
        runtime_kind: snapshot
            .prepared_runtime_kind
            .clone()
            .ok_or_else(|| corrupt_journal(request))?,
        runtime_session_id: snapshot.prepared_runtime_session_id.clone(),
    };
    if !is_lower_hex_digest(&receipt.input_digest)
        || !valid_prepared_pairing(
            Some(&receipt.action),
            Some(&receipt.runtime_kind),
            receipt.runtime_session_id.as_deref(),
        )
    {
        return Err(corrupt_journal(request));
    }
    let expected_input_digest = sidecar_input_digest(
        &request.target_session_id,
        request.mode,
        &snapshot.sources,
        &request.target_conversation_id,
        &snapshot.target_cwd,
        &snapshot.transcript,
        &snapshot.sources[0].conversation_id,
    )
    .map_err(|_| corrupt_journal(request))?;
    if receipt.input_digest != expected_input_digest {
        return Err(corrupt_journal(request));
    }
    Ok(receipt)
}

fn live_parent_ids(
    transaction: &rusqlite::Transaction<'_>,
    snapshot: &PreparedSnapshot,
) -> Result<(Option<String>, Option<String>), rusqlite::Error> {
    let source = &snapshot.sources[0];
    let conversation_exists: bool = transaction.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1)",
        params![source.conversation_id],
        |row| row.get(0),
    )?;
    let session_exists: bool = transaction.query_row(
        "SELECT EXISTS(
           SELECT 1 FROM session_index
           WHERE id=?1 AND conversation_id=?2
         )",
        params![source.session_id, source.conversation_id],
        |row| row.get(0),
    )?;
    Ok((
        conversation_exists.then(|| source.conversation_id.clone()),
        session_exists.then(|| source.session_id.clone()),
    ))
}

fn validate_adopted_target(
    transaction: &rusqlite::Transaction<'_>,
    request: &LineageCoreRequest,
    snapshot: &PreparedSnapshot,
    receipt: &PreparedReceipt,
) -> Result<(), LineageCommandError> {
    let source = &snapshot.sources[0];
    let conversation_rows = {
        let mut statement = transaction
            .prepare(
                "SELECT type,project_id,parent_conversation_id,runtime_kind,runtime_session_id,
                        sdk_session_id,legacy_sdk_session_id,is_archived
                 FROM conversations WHERE id=?1",
            )
            .map_err(|_| corrupt_journal(request))?;
        let rows = statement
            .query_map(params![request.target_conversation_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            })
            .map_err(|_| corrupt_journal(request))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| corrupt_journal(request))?;
        rows
    };
    let session_rows = {
        let mut statement = transaction
            .prepare(
                "SELECT conversation_id,type,display_name,parent_session_id,provider,transaction_id,
                        is_active,is_archived
                 FROM session_index WHERE id=?1",
            )
            .map_err(|_| corrupt_journal(request))?;
        let rows = statement
            .query_map(params![request.target_session_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            })
            .map_err(|_| corrupt_journal(request))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| corrupt_journal(request))?;
        rows
    };
    if conversation_rows.len() != 1 || session_rows.len() != 1 {
        return Err(corrupt_journal(request));
    }
    let cross_conversation_count: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM conversations WHERE id=?1",
            params![request.target_session_id],
            |row| row.get(0),
        )
        .map_err(|_| corrupt_journal(request))?;
    let cross_session_count: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM session_index WHERE id=?1",
            params![request.target_conversation_id],
            |row| row.get(0),
        )
        .map_err(|_| corrupt_journal(request))?;
    let target_conversation_session_count: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM session_index WHERE conversation_id=?1",
            params![request.target_conversation_id],
            |row| row.get(0),
        )
        .map_err(|_| corrupt_journal(request))?;
    if cross_conversation_count != 0
        || cross_session_count != 0
        || target_conversation_session_count != 1
    {
        return Err(corrupt_journal(request));
    }
    let expected_parents =
        live_parent_ids(transaction, snapshot).map_err(|_| corrupt_journal(request))?;
    let conversation = &conversation_rows[0];
    let session = &session_rows[0];
    if conversation.0 != source.session_type
        || conversation.1 != source.project_id
        || conversation.2 != expected_parents.0
        || conversation.3 != receipt.runtime_kind
        || conversation.4 != receipt.runtime_session_id
        || conversation.5.is_some()
        || conversation.6.is_some()
        || conversation.7 != 0
        || session.0 != request.target_conversation_id
        || session.1 != source.session_type
        || session.2 != snapshot.display_name
        || session.3 != expected_parents.1
        || session.4 != "pi"
        || session.5.is_some()
        || session.6 != 1
        || session.7 != 0
    {
        return Err(corrupt_journal(request));
    }
    Ok(())
}

fn adoption_indeterminate(request: &LineageCoreRequest) -> LineageCommandError {
    LineageCommandError::new(
        request,
        "LINEAGE_ADOPTION_INDETERMINATE",
        "Session lineage adoption outcome is indeterminate",
        true,
    )
}

fn adopt_database_phase(
    db: &Arc<Mutex<rusqlite::Connection>>,
    request: &LineageCoreRequest,
    prepared_snapshot: &PreparedSnapshot,
    prepared_receipt: Option<&PreparedReceipt>,
) -> Result<CreateSessionResult, LineageCommandError> {
    let mut connection = db.lock().map_err(|_| {
        prepared_receipt
            .map(|_| adoption_indeterminate(request))
            .unwrap_or_else(|| corrupt_journal(request))
    })?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| {
            prepared_receipt
                .map(|_| adoption_indeterminate(request))
                .unwrap_or_else(|| corrupt_journal(request))
        })?;
    let operations = query_operations(&transaction, request).map_err(|_| {
        prepared_receipt
            .map(|_| adoption_indeterminate(request))
            .unwrap_or_else(|| corrupt_journal(request))
    })?;
    if operations.len() != 1 {
        return Err(conflict(request));
    }
    let operation = operations
        .into_iter()
        .next()
        .ok_or_else(|| conflict(request))?;
    let current_snapshot = load_stored_snapshot(operation, request)?;
    if current_snapshot.request_snapshot_digest != prepared_snapshot.request_snapshot_digest
        || current_snapshot.sources != prepared_snapshot.sources
        || current_snapshot.transcript != prepared_snapshot.transcript
        || current_snapshot.target_cwd != prepared_snapshot.target_cwd
        || current_snapshot.display_name != prepared_snapshot.display_name
    {
        return Err(corrupt_journal(request));
    }
    if current_snapshot.status == "adopted" {
        let stored_receipt = receipt_from_snapshot(&current_snapshot, request)?;
        validate_adopted_target(&transaction, request, &current_snapshot, &stored_receipt)?;
        transaction.commit().map_err(|_| corrupt_journal(request))?;
        return Ok(CreateSessionResult {
            session_id: request.target_session_id.clone(),
            conversation_id: request.target_conversation_id.clone(),
        });
    }
    let receipt = prepared_receipt.ok_or_else(|| corrupt_journal(request))?;
    let (conversation_rows, session_rows) =
        target_row_counts(&transaction, request).map_err(|_| adoption_indeterminate(request))?;
    if conversation_rows != 0 || session_rows != 0 {
        return Err(conflict(request));
    }
    let (parent_conversation_id, parent_session_id) =
        live_parent_ids(&transaction, &current_snapshot)
            .map_err(|_| adoption_indeterminate(request))?;
    let source = &current_snapshot.sources[0];
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    transaction
        .execute(
            "INSERT INTO conversations (
               id,sdk_session_id,runtime_session_id,runtime_kind,legacy_sdk_session_id,
               type,project_id,started_at,message_count,parent_conversation_id
             ) VALUES (?1,NULL,?2,?3,NULL,?4,?5,?6,0,?7)",
            params![
                request.target_conversation_id,
                receipt.runtime_session_id,
                receipt.runtime_kind,
                source.session_type,
                source.project_id,
                now,
                parent_conversation_id,
            ],
        )
        .map_err(|_| adoption_indeterminate(request))?;
    transaction
        .execute(
            "INSERT INTO session_index (
               id,conversation_id,type,display_name,last_active,is_active,parent_session_id,
               transaction_id,provider
             ) VALUES (?1,?2,?3,?4,?5,1,?6,NULL,'pi')",
            params![
                request.target_session_id,
                request.target_conversation_id,
                source.session_type,
                current_snapshot.display_name,
                now,
                parent_session_id,
            ],
        )
        .map_err(|_| adoption_indeterminate(request))?;
    let updated = transaction
        .execute(
            "UPDATE session_lineage_operations SET
               status='adopted',sidecar_input_digest=?2,prepared_action=?3,
               prepared_runtime_kind=?4,prepared_runtime_session_id=?5,adopted_at=?6
             WHERE operation_id=?1 AND status='pending'",
            params![
                request.target_session_id,
                receipt.input_digest,
                receipt.action,
                receipt.runtime_kind,
                receipt.runtime_session_id,
                now,
            ],
        )
        .map_err(|_| adoption_indeterminate(request))?;
    if updated != 1 {
        return Err(adoption_indeterminate(request));
    }
    transaction
        .commit()
        .map_err(|_| adoption_indeterminate(request))?;
    Ok(CreateSessionResult {
        session_id: request.target_session_id.clone(),
        conversation_id: request.target_conversation_id.clone(),
    })
}

pub async fn run_session_lineage_core<F, Fut>(
    db: Arc<Mutex<rusqlite::Connection>>,
    request: LineageCoreRequest,
    active_vault_root: PathBuf,
    control: F,
) -> Result<CreateSessionResult, LineageCommandError>
where
    F: FnOnce(LineageControlRequest) -> Fut + Send,
    Fut: Future<Output = Result<serde_json::Value, String>> + Send,
{
    let phase_db = Arc::clone(&db);
    let phase_request = request.clone();
    let snapshot = tokio::task::spawn_blocking(move || {
        prepare_database_phase(&phase_db, &phase_request, &active_vault_root)
    })
    .await
    .map_err(|_| {
        LineageCommandError::new(
            &request,
            "LINEAGE_DATABASE_ERROR",
            "Session lineage database is unavailable",
            true,
        )
    })??;
    if snapshot.status == "adopted" {
        let adopt_db = Arc::clone(&db);
        let adopt_request = request.clone();
        return tokio::task::spawn_blocking(move || {
            adopt_database_phase(&adopt_db, &adopt_request, &snapshot, None)
        })
        .await
        .map_err(|_| corrupt_journal(&request))?;
    }
    let control_request = build_control_request(&request, &snapshot)?;
    let raw = control(control_request.clone())
        .await
        .map_err(|error| map_control_transport_error(&request, &error))?;
    let receipt = parse_control_response(&request, &control_request, raw)?;
    let adopt_db = Arc::clone(&db);
    let adopt_request = request.clone();
    tokio::task::spawn_blocking(move || {
        adopt_database_phase(&adopt_db, &adopt_request, &snapshot, Some(&receipt))
    })
    .await
    .map_err(|_| adoption_indeterminate(&request))?
}

/// Production lifetime boundary for lineage. The caller owns only a result
/// receiver; a bounded supervisor task owns the reservation and all work that
/// may outlive a Tauri invoke future, including the non-abortable DB phase.
pub async fn run_supervised_session_lineage_core<F, Fut>(
    registry: SidecarRegistry,
    db: Arc<Mutex<rusqlite::Connection>>,
    request: LineageCoreRequest,
    active_vault_root: PathBuf,
    timings: LineageSupervisionTimings,
    control: F,
) -> Result<CreateSessionResult, LineageCommandError>
where
    F: FnOnce(LineageControlRequest, tokio::time::Instant) -> Fut + Send + 'static,
    Fut: Future<Output = Result<serde_json::Value, String>> + Send + 'static,
{
    let operation_started_at = tokio::time::Instant::now();
    validate_request_ids(&request)?;
    if timings.terminal_timeout <= timings.caller_timeout {
        return Err(supervisor_indeterminate(&request));
    }
    let caller_deadline = operation_started_at + timings.caller_timeout;
    let terminal_deadline = operation_started_at + timings.terminal_timeout;
    let reservation = registry
        .reserve_lineage_target(&request.target_conversation_id)
        .await
        .map_err(|error| map_target_reservation_error(&request, &error))?;
    let caller_request = request.clone();
    let worker_request = request.clone();
    let (result_sender, result_receiver) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let operation = AssertUnwindSafe(run_session_lineage_core(
            db,
            request,
            active_vault_root,
            move |control_request| control(control_request, terminal_deadline),
        ))
        .catch_unwind()
        .await;

        match operation {
            Ok(result) => {
                if result
                    .as_ref()
                    .is_err_and(|error| error.code == "LINEAGE_TARGET_QUARANTINED")
                {
                    let reason = result
                        .as_ref()
                        .err()
                        .map(|error| error.message.clone())
                        .unwrap_or_else(|| "lineage target fence was not confirmed".to_string());
                    reservation.quarantine(reason).await;
                } else {
                    reservation.release().await;
                }
                let _ = result_sender.send(result);
            }
            Err(_) => {
                reservation
                    .quarantine("lineage supervisor panicked after reservation transfer")
                    .await;
                let _ = result_sender.send(Err(supervisor_indeterminate(&worker_request)));
            }
        }
    });

    match tokio::time::timeout_at(caller_deadline, result_receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(supervisor_indeterminate(&caller_request)),
        Err(_) => Err(control_indeterminate(&caller_request)),
    }
}

// =============================================================================
// Arg types
// =============================================================================

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ForkSessionArgs {
    pub parent_conversation_id: String,
    pub target_session_id: String,
    pub target_conversation_id: String,
    pub display_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MergeSessionsArgs {
    pub source_conversation_ids: Vec<String>,
    pub target_session_id: String,
    pub target_conversation_id: String,
    pub display_name: Option<String>,
}

async fn dispatch_lineage_control(
    registry: &SidecarRegistry,
    control: LineageControlRequest,
    terminal_deadline: tokio::time::Instant,
) -> Result<serde_json::Value, String> {
    if control.execution_owner_conversation_id == control.target_conversation_id {
        return Err("LINEAGE_INVALID_TARGET: source equals target".to_string());
    }
    let execution_owner = control.execution_owner_conversation_id.clone();
    match registry
        .send_control_and_wait_attested(
            &control.execution_owner_conversation_id,
            control.command.clone(),
            &control.control_request_id,
            terminal_deadline,
        )
        .await
    {
        Ok(attested) => {
            let response_is_attested = decode_control_response(&control, attested.response.clone())
                .is_ok_and(|decoded| decoded.process_generation == attested.process_generation);
            if response_is_attested {
                Ok(attested.response)
            } else {
                let message =
                    "CONTROL_INDETERMINATE: delivered lineage response failed attestation"
                        .to_string();
                match registry
                    .fence_sidecar_generation(&execution_owner, attested.process_generation)
                    .await
                {
                    Ok(_) => Err(message),
                    Err(fence_error) => Err(format!(
                        "LINEAGE_FENCE_UNCONFIRMED: {}; source={} generation={}: {}",
                        message, execution_owner, attested.process_generation, fence_error
                    )),
                }
            }
        }
        Err(ControlWaitError::PreDispatch(message)) => Err(message),
        Err(ControlWaitError::PostDispatch {
            message,
            process_generation,
        }) => match registry
            .fence_sidecar_generation(&execution_owner, process_generation)
            .await
        {
            Ok(_) => Err(message),
            Err(fence_error) => Err(format!(
                "LINEAGE_FENCE_UNCONFIRMED: {}; source={} generation={}: {}",
                message, execution_owner, process_generation, fence_error
            )),
        },
    }
}

#[tauri::command]
pub async fn fork_session(
    db: State<'_, DbState>,
    app: State<'_, AppState>,
    active_vault: State<'_, ActiveVaultState>,
    args: ForkSessionArgs,
) -> Result<CreateSessionResult, LineageCommandError> {
    let active_vault_root = get_orion_home_from_state(active_vault.inner());
    let request = LineageCoreRequest {
        mode: LineageMode::Fork,
        source_conversation_ids: vec![args.parent_conversation_id],
        target_session_id: args.target_session_id,
        target_conversation_id: args.target_conversation_id,
        display_name: args.display_name,
    };
    let registry = app.sidecar_registry.clone();
    let control_registry = registry.clone();
    run_supervised_session_lineage_core(
        registry,
        Arc::clone(&db.conn),
        request,
        active_vault_root,
        LineageSupervisionTimings::default(),
        move |control, terminal_timeout| {
            let registry = control_registry.clone();
            async move { dispatch_lineage_control(&registry, control, terminal_timeout).await }
        },
    )
    .await
}

#[tauri::command]
pub async fn merge_sessions(
    db: State<'_, DbState>,
    app: State<'_, AppState>,
    active_vault: State<'_, ActiveVaultState>,
    args: MergeSessionsArgs,
) -> Result<CreateSessionResult, LineageCommandError> {
    let active_vault_root = get_orion_home_from_state(active_vault.inner());
    let request = LineageCoreRequest {
        mode: LineageMode::Merge,
        source_conversation_ids: args.source_conversation_ids,
        target_session_id: args.target_session_id,
        target_conversation_id: args.target_conversation_id,
        display_name: args.display_name,
    };
    let registry = app.sidecar_registry.clone();
    let control_registry = registry.clone();
    run_supervised_session_lineage_core(
        registry,
        Arc::clone(&db.conn),
        request,
        active_vault_root,
        LineageSupervisionTimings::default(),
        move |control, terminal_timeout| {
            let registry = control_registry.clone();
            async move { dispatch_lineage_control(&registry, control, terminal_timeout).await }
        },
    )
    .await
}

#[cfg(test)]
mod tauri_ipc_tests {
    use super::*;
    use crate::vault::{resolve_vault_paths, VaultPaths};
    use serde_json::json;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
    use tauri::webview::InvokeRequest;
    use tempfile::TempDir;

    fn setup_lineage_db() -> Arc<Mutex<rusqlite::Connection>> {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                r#"
                PRAGMA foreign_keys = ON;
                CREATE TABLE schema_migrations (
                  version INTEGER PRIMARY KEY,
                  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
                );
                CREATE TABLE conversations (
                  id TEXT PRIMARY KEY,
                  title TEXT,
                  sdk_session_id TEXT,
                  runtime_session_id TEXT,
                  runtime_kind TEXT NOT NULL DEFAULT 'unknown',
                  legacy_sdk_session_id TEXT,
                  active_request_id TEXT,
                  type TEXT NOT NULL,
                  project_id TEXT,
                  started_at TEXT NOT NULL,
                  last_message_at TEXT,
                  message_count INTEGER DEFAULT 0,
                  context_summary TEXT,
                  total_input_tokens INTEGER DEFAULT 0,
                  total_output_tokens INTEGER DEFAULT 0,
                  total_cost_usd TEXT,
                  parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
                  is_archived INTEGER NOT NULL DEFAULT 0,
                  archived_at TEXT
                );
                CREATE TABLE session_index (
                  id TEXT PRIMARY KEY,
                  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                  type TEXT NOT NULL,
                  display_name TEXT NOT NULL,
                  last_active TEXT NOT NULL,
                  is_active INTEGER DEFAULT 1,
                  tasks_completed INTEGER DEFAULT 0,
                  captures_made INTEGER DEFAULT 0,
                  tags TEXT DEFAULT '',
                  parent_session_id TEXT REFERENCES session_index(id) ON DELETE SET NULL,
                  transaction_id TEXT,
                  provider TEXT NOT NULL DEFAULT 'claude_sdk',
                  is_archived INTEGER NOT NULL DEFAULT 0,
                  archived_at TEXT
                );
                CREATE TABLE messages (
                  id TEXT PRIMARY KEY,
                  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                  role TEXT NOT NULL,
                  content TEXT NOT NULL,
                  created_at TEXT NOT NULL
                );
                CREATE TABLE para_projects (
                  id TEXT PRIMARY KEY,
                  path TEXT NOT NULL,
                  external_path TEXT
                );
                "#,
            )
            .unwrap();
        connection
            .execute_batch(include_str!(
                "../../../src/db/migrations/0062_session_lineage_operations_up.sql"
            ))
            .unwrap();
        connection
            .execute(
                "INSERT INTO conversations
                 (id,runtime_kind,type,started_at)
                 VALUES ('conv-source','unknown','adhoc','2026-07-21T00:00:00Z')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO session_index
                 (id,conversation_id,type,display_name,last_active,provider)
                 VALUES ('orion-source','conv-source','adhoc','Source','2026-07-21T00:00:00Z','pi')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO messages (id,conversation_id,role,content,created_at)
                 VALUES ('m1','conv-source','user','hello','2026-07-21T00:00:01Z')",
                [],
            )
            .unwrap();
        Arc::new(Mutex::new(connection))
    }

    fn invoke_request(command: &str, body: serde_json::Value) -> InvokeRequest {
        InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "http://tauri.localhost".parse().unwrap(),
            body: InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        }
    }

    #[derive(Debug)]
    struct DispatchedControlMeta {
        request_id: String,
        execution_owner: String,
        expected_digest: String,
    }

    fn start_supervised_fork(
        registry: SidecarRegistry,
        database: Arc<Mutex<rusqlite::Connection>>,
        vault_root: PathBuf,
        suffix: &str,
        timings: LineageSupervisionTimings,
    ) -> (
        tokio::task::JoinHandle<Result<CreateSessionResult, LineageCommandError>>,
        tokio::sync::oneshot::Receiver<DispatchedControlMeta>,
        tokio::sync::oneshot::Receiver<()>,
    ) {
        let target_session_id = format!("orion-supervised-{suffix}");
        let target_conversation_id = format!("conv_supervised-{suffix}");
        let control_registry = registry.clone();
        let (meta_sender, meta_receiver) = tokio::sync::oneshot::channel();
        let (control_done_sender, control_done_receiver) = tokio::sync::oneshot::channel();
        let caller = tokio::spawn(async move {
            run_supervised_session_lineage_core(
                registry,
                database,
                LineageCoreRequest {
                    mode: LineageMode::Fork,
                    source_conversation_ids: vec!["conv-source".into()],
                    target_session_id,
                    target_conversation_id,
                    display_name: None,
                },
                vault_root,
                timings,
                move |control, terminal_timeout| {
                    let registry = control_registry.clone();
                    async move {
                        let _ = meta_sender.send(DispatchedControlMeta {
                            request_id: control.control_request_id.clone(),
                            execution_owner: control.execution_owner_conversation_id.clone(),
                            expected_digest: control.expected_input_digest.clone(),
                        });
                        let result =
                            dispatch_lineage_control(&registry, control, terminal_timeout).await;
                        let _ = control_done_sender.send(());
                        result
                    }
                },
            )
            .await
        });
        (caller, meta_receiver, control_done_receiver)
    }

    async fn receive_actual_control_dispatch(
        command_receiver: &mut tokio::sync::mpsc::Receiver<String>,
        meta_receiver: tokio::sync::oneshot::Receiver<DispatchedControlMeta>,
    ) -> DispatchedControlMeta {
        let meta = meta_receiver.await.unwrap();
        let payload: serde_json::Value = serde_json::from_str(
            &command_receiver
                .recv()
                .await
                .expect("real control payload was dispatched"),
        )
        .unwrap();
        assert_eq!(payload["type"], "prepareSessionLineage");
        assert_eq!(payload["id"], meta.request_id);
        assert_eq!(
            payload["executionOwnerConversationId"],
            meta.execution_owner
        );
        meta
    }

    fn successful_control_response(
        meta: &DispatchedControlMeta,
        process_generation: u64,
    ) -> serde_json::Value {
        json!({
            "type": "sessionLineagePrepared",
            "id": meta.request_id,
            "success": true,
            "executionOwnerConversationId": meta.execution_owner,
            "processGeneration": process_generation.to_string(),
            "action": "seeded",
            "runtimeKind": "unknown",
            "runtimeSessionId": null,
            "inputDigest": meta.expected_digest,
        })
    }

    async fn await_target_reservable(
        registry: &SidecarRegistry,
        target_conversation_id: &str,
    ) -> crate::sidecar::registry::LineageTargetReservation {
        for _ in 0..10_000 {
            if let Ok(reservation) = registry
                .reserve_lineage_target(target_conversation_id)
                .await
            {
                return reservation;
            }
            tokio::task::yield_now().await;
        }
        panic!("target reservation did not reach a terminal state");
    }

    async fn await_adopted_target_reservable(
        registry: &SidecarRegistry,
        database: &Arc<Mutex<rusqlite::Connection>>,
        target_conversation_id: &str,
    ) -> crate::sidecar::registry::LineageTargetReservation {
        for _ in 0..10_000 {
            let adopted: bool = database
                .lock()
                .unwrap()
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?1)",
                    params![target_conversation_id],
                    |row| row.get(0),
                )
                .unwrap();
            if adopted {
                if let Ok(reservation) = registry
                    .reserve_lineage_target(target_conversation_id)
                    .await
                {
                    return reservation;
                }
            }
            tokio::task::yield_now().await;
        }
        panic!("adopted target never became reservable");
    }

    async fn await_target_quarantined(
        registry: &SidecarRegistry,
        target_conversation_id: &str,
    ) -> String {
        for _ in 0..10_000 {
            match registry
                .reserve_lineage_target(target_conversation_id)
                .await
            {
                Err(error) if error.starts_with("LINEAGE_TARGET_QUARANTINED:") => {
                    return error;
                }
                Err(error) if error.starts_with("LINEAGE_PREPARATION_BUSY:") => {
                    tokio::task::yield_now().await;
                }
                Err(error) => panic!("unexpected target gate state: {error}"),
                Ok(reservation) => {
                    reservation.release().await;
                    panic!("target reservation was released instead of quarantined");
                }
            }
        }
        panic!("target never reached quarantine");
    }

    #[tokio::test]
    async fn caller_abort_after_real_dispatch_keeps_reservation_until_response_and_adoption() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut command_receiver = registry.insert_mock_control_sidecar("conv-source", 7).await;
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            Arc::clone(&database),
            vault.path().to_path_buf(),
            "caller-abort",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(30),
                terminal_timeout: std::time::Duration::from_secs(45),
            },
        );
        let meta = receive_actual_control_dispatch(&mut command_receiver, meta_receiver).await;
        caller.abort();
        assert!(caller.await.unwrap_err().is_cancelled());
        assert!(registry
            .reserve_lineage_target("conv_supervised-caller-abort")
            .await
            .unwrap_err()
            .starts_with("LINEAGE_PREPARATION_BUSY:"));

        assert!(
            registry
                .route_control_response_for_test(
                    "conv-source",
                    &meta.request_id,
                    successful_control_response(&meta, 7),
                )
                .await
        );
        control_done.await.unwrap();
        let released =
            await_adopted_target_reservable(&registry, &database, "conv_supervised-caller-abort")
                .await;
        released.release().await;
    }

    #[tokio::test]
    async fn caller_abort_while_blocking_adoption_is_barrier_held_cannot_release_early() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut command_receiver = registry.insert_mock_control_sidecar("conv-source", 9).await;
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            Arc::clone(&database),
            vault.path().to_path_buf(),
            "db-barrier",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(30),
                terminal_timeout: std::time::Duration::from_secs(45),
            },
        );
        let meta = receive_actual_control_dispatch(&mut command_receiver, meta_receiver).await;

        let barrier_db = Arc::clone(&database);
        let (locked_sender, locked_receiver) = std::sync::mpsc::sync_channel(1);
        let (release_sender, release_receiver) = std::sync::mpsc::sync_channel(1);
        let blocker = std::thread::spawn(move || {
            let guard = barrier_db.lock().unwrap();
            locked_sender.send(()).unwrap();
            release_receiver.recv().unwrap();
            drop(guard);
        });
        locked_receiver.recv().unwrap();
        assert!(
            registry
                .route_control_response_for_test(
                    "conv-source",
                    &meta.request_id,
                    successful_control_response(&meta, 9),
                )
                .await
        );
        control_done.await.unwrap();
        tokio::task::yield_now().await;
        caller.abort();
        assert!(caller.await.unwrap_err().is_cancelled());
        assert!(registry
            .reserve_lineage_target("conv_supervised-db-barrier")
            .await
            .unwrap_err()
            .starts_with("LINEAGE_PREPARATION_BUSY:"));

        release_sender.send(()).unwrap();
        tokio::task::spawn_blocking(move || blocker.join().unwrap())
            .await
            .unwrap();
        let released =
            await_adopted_target_reservable(&registry, &database, "conv_supervised-db-barrier")
                .await;
        released.release().await;
    }

    #[tokio::test(start_paused = true)]
    async fn caller_timeout_keeps_late_response_routable_until_adoption() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut command_receiver = registry
            .insert_mock_control_sidecar("conv-source", 11)
            .await;
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            Arc::clone(&database),
            vault.path().to_path_buf(),
            "late-response",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(10),
                terminal_timeout: std::time::Duration::from_secs(20),
            },
        );
        let meta = receive_actual_control_dispatch(&mut command_receiver, meta_receiver).await;
        tokio::time::advance(std::time::Duration::from_secs(10)).await;
        let timeout_error = caller.await.unwrap().unwrap_err();
        assert_eq!(timeout_error.code, "LINEAGE_CONTROL_INDETERMINATE");
        assert!(timeout_error.retryable);
        assert!(registry
            .reserve_lineage_target("conv_supervised-late-response")
            .await
            .unwrap_err()
            .starts_with("LINEAGE_PREPARATION_BUSY:"));

        assert!(
            registry
                .route_control_response_for_test(
                    "conv-source",
                    &meta.request_id,
                    successful_control_response(&meta, 11),
                )
                .await
        );
        control_done.await.unwrap();
        let released =
            await_adopted_target_reservable(&registry, &database, "conv_supervised-late-response")
                .await;
        released.release().await;
    }

    #[tokio::test(start_paused = true)]
    async fn terminal_deadline_is_absolute_from_supervision_start() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut command_receiver = registry
            .insert_mock_control_sidecar("conv-source", 12)
            .await;

        let barrier_db = Arc::clone(&database);
        let (locked_sender, locked_receiver) = std::sync::mpsc::sync_channel(1);
        let (release_sender, release_receiver) = std::sync::mpsc::sync_channel(1);
        let blocker = std::thread::spawn(move || {
            let guard = barrier_db.lock().unwrap();
            locked_sender.send(()).unwrap();
            release_receiver.recv().unwrap();
            drop(guard);
        });
        locked_receiver.recv().unwrap();

        let (caller, meta_receiver, mut control_done) = start_supervised_fork(
            registry.clone(),
            database,
            vault.path().to_path_buf(),
            "absolute-deadline",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(10),
                terminal_timeout: std::time::Duration::from_secs(20),
            },
        );
        tokio::task::yield_now().await;
        tokio::time::advance(std::time::Duration::from_secs(10)).await;
        assert_eq!(
            caller.await.unwrap().unwrap_err().code,
            "LINEAGE_CONTROL_INDETERMINATE"
        );

        release_sender.send(()).unwrap();
        tokio::task::spawn_blocking(move || blocker.join().unwrap())
            .await
            .unwrap();
        let _meta = receive_actual_control_dispatch(&mut command_receiver, meta_receiver).await;
        tokio::time::advance(std::time::Duration::from_secs(10)).await;
        for _ in 0..10_000 {
            if control_done.try_recv().is_ok() {
                assert!(!registry.get("conv-source").await);
                let released =
                    await_target_reservable(&registry, "conv_supervised-absolute-deadline").await;
                released.release().await;
                return;
            }
            tokio::task::yield_now().await;
        }
        panic!("terminal deadline restarted after delayed database preparation");
    }

    #[tokio::test(start_paused = true)]
    async fn hard_terminal_deadline_fences_exact_source_generation_before_release() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut command_receiver = registry
            .insert_mock_control_sidecar("conv-source", 13)
            .await;
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            Arc::clone(&database),
            vault.path().to_path_buf(),
            "hard-deadline",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(10),
                terminal_timeout: std::time::Duration::from_secs(20),
            },
        );
        let meta = receive_actual_control_dispatch(&mut command_receiver, meta_receiver).await;
        tokio::time::advance(std::time::Duration::from_secs(10)).await;
        assert_eq!(
            caller.await.unwrap().unwrap_err().code,
            "LINEAGE_CONTROL_INDETERMINATE"
        );
        assert!(registry
            .reserve_lineage_target("conv_supervised-hard-deadline")
            .await
            .unwrap_err()
            .starts_with("LINEAGE_PREPARATION_BUSY:"));

        tokio::time::advance(std::time::Duration::from_secs(10)).await;
        control_done.await.unwrap();
        let released = await_target_reservable(&registry, "conv_supervised-hard-deadline").await;
        assert!(!registry.get("conv-source").await);
        assert!(
            !registry
                .route_control_response_for_test(
                    "conv-source",
                    &meta.request_id,
                    successful_control_response(&meta, 13),
                )
                .await
        );
        let adopted: bool = database
            .lock()
            .unwrap()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM conversations WHERE id='conv_supervised-hard-deadline')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!adopted);
        released.release().await;
    }

    #[tokio::test(start_paused = true)]
    async fn hard_deadline_quarantines_target_without_touching_newer_source_generation() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut original_commands = registry
            .insert_mock_control_sidecar("conv-source", 17)
            .await;
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            Arc::clone(&database),
            vault.path().to_path_buf(),
            "replacement-generation",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(10),
                terminal_timeout: std::time::Duration::from_secs(20),
            },
        );
        let meta = receive_actual_control_dispatch(&mut original_commands, meta_receiver).await;
        let mut replacement_commands = registry
            .insert_mock_control_sidecar("conv-source", 18)
            .await;

        tokio::time::advance(std::time::Duration::from_secs(10)).await;
        assert_eq!(
            caller.await.unwrap().unwrap_err().code,
            "LINEAGE_CONTROL_INDETERMINATE"
        );
        tokio::time::advance(std::time::Duration::from_secs(10)).await;
        control_done.await.unwrap();
        let quarantine =
            await_target_quarantined(&registry, "conv_supervised-replacement-generation").await;
        assert!(quarantine.contains("generation 17 was replaced by generation 18"));
        assert!(registry.get("conv-source").await);
        assert!(
            !registry
                .route_control_response_for_test(
                    "conv-source",
                    &meta.request_id,
                    successful_control_response(&meta, 17),
                )
                .await
        );

        let replacement_registry = registry.clone();
        let replacement_waiter = tokio::spawn(async move {
            replacement_registry
                .send_control_and_wait(
                    "conv-source",
                    SidecarCommand::Ping,
                    "replacement-control",
                    std::time::Duration::from_secs(1),
                )
                .await
        });
        replacement_commands
            .recv()
            .await
            .expect("newer source generation remains routable");
        assert!(
            registry
                .route_control_response_for_test(
                    "conv-source",
                    "replacement-control",
                    json!({"ok": true}),
                )
                .await
        );
        assert_eq!(
            replacement_waiter.await.unwrap().unwrap(),
            json!({"ok": true})
        );
        assert!(registry
            .get_or_spawn("conv_supervised-replacement-generation")
            .await
            .unwrap_err()
            .starts_with("LINEAGE_TARGET_QUARANTINED:"));
    }

    #[tokio::test]
    async fn panic_after_real_response_quarantines_target_and_preserves_source() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut command_receiver = registry
            .insert_mock_control_sidecar("conv-source", 19)
            .await;
        let control_registry = registry.clone();
        let worker_registry = registry.clone();
        let worker_database = Arc::clone(&database);
        let (meta_sender, meta_receiver) = tokio::sync::oneshot::channel();
        let (response_sender, response_receiver) = tokio::sync::oneshot::channel();
        let caller = tokio::spawn(async move {
            run_supervised_session_lineage_core(
                worker_registry,
                worker_database,
                LineageCoreRequest {
                    mode: LineageMode::Fork,
                    source_conversation_ids: vec!["conv-source".into()],
                    target_session_id: "orion-supervised-post-send-panic".into(),
                    target_conversation_id: "conv_supervised-post-send-panic".into(),
                    display_name: None,
                },
                vault.path().to_path_buf(),
                LineageSupervisionTimings {
                    caller_timeout: std::time::Duration::from_secs(30),
                    terminal_timeout: std::time::Duration::from_secs(45),
                },
                move |control, terminal_timeout| {
                    let registry = control_registry.clone();
                    async move {
                        let _ = meta_sender.send(DispatchedControlMeta {
                            request_id: control.control_request_id.clone(),
                            execution_owner: control.execution_owner_conversation_id.clone(),
                            expected_digest: control.expected_input_digest.clone(),
                        });
                        let _response =
                            dispatch_lineage_control(&registry, control, terminal_timeout).await?;
                        let _ = response_sender.send(());
                        panic!("injected panic after attested response");
                    }
                },
            )
            .await
        });
        let meta = receive_actual_control_dispatch(&mut command_receiver, meta_receiver).await;
        assert!(
            registry
                .route_control_response_for_test(
                    "conv-source",
                    &meta.request_id,
                    successful_control_response(&meta, 19),
                )
                .await
        );
        response_receiver.await.unwrap();
        let error = caller.await.unwrap().unwrap_err();
        assert_eq!(error.code, "LINEAGE_SUPERVISOR_INDETERMINATE");
        assert!(error.retryable);
        let quarantine =
            await_target_quarantined(&registry, "conv_supervised-post-send-panic").await;
        assert!(quarantine.contains("supervisor panicked after reservation transfer"));
        assert!(registry.get("conv-source").await);
        let adopted: bool = database
            .lock()
            .unwrap()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM conversations WHERE id='conv_supervised-post-send-panic')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!adopted);
    }

    #[tokio::test]
    async fn malformed_delivered_response_fences_source_before_target_release() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let mut command_receiver = registry
            .insert_mock_control_sidecar("conv-source", 23)
            .await;
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            database,
            vault.path().to_path_buf(),
            "malformed-response",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(30),
                terminal_timeout: std::time::Duration::from_secs(45),
            },
        );
        let meta = receive_actual_control_dispatch(&mut command_receiver, meta_receiver).await;
        let mut malformed = successful_control_response(&meta, 23);
        malformed["inputDigest"] = json!("0".repeat(64));
        assert!(
            registry
                .route_control_response_for_test("conv-source", &meta.request_id, malformed)
                .await
        );
        control_done.await.unwrap();
        let error = caller.await.unwrap().unwrap_err();
        assert_eq!(error.code, "LINEAGE_CONTROL_INDETERMINATE");
        assert!(!registry.get("conv-source").await);
        let released =
            await_target_reservable(&registry, "conv_supervised-malformed-response").await;
        released.release().await;
    }

    #[tokio::test]
    async fn quarantined_source_pre_dispatch_does_not_quarantine_new_target() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        registry
            .reserve_lineage_target("conv-source")
            .await
            .unwrap()
            .quarantine("pre-existing source quarantine")
            .await;
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            database,
            vault.path().to_path_buf(),
            "source-quarantine",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(30),
                terminal_timeout: std::time::Duration::from_secs(45),
            },
        );
        let _ = meta_receiver.await.unwrap();
        control_done.await.unwrap();
        let error = caller.await.unwrap().unwrap_err();
        assert_eq!(error.code, "CONTROL_UNAVAILABLE");
        let released =
            await_target_reservable(&registry, "conv_supervised-source-quarantine").await;
        released.release().await;
        assert!(registry
            .reserve_lineage_target("conv-source")
            .await
            .unwrap_err()
            .starts_with("LINEAGE_TARGET_QUARANTINED:"));
    }

    #[tokio::test]
    async fn pre_send_channel_failure_releases_target_without_generation_fence() {
        let database = setup_lineage_db();
        let vault = TempDir::new().unwrap();
        let registry = SidecarRegistry::new(4);
        let command_receiver = registry
            .insert_mock_control_sidecar("conv-source", 15)
            .await;
        drop(command_receiver);
        let (caller, meta_receiver, control_done) = start_supervised_fork(
            registry.clone(),
            database,
            vault.path().to_path_buf(),
            "pre-send",
            LineageSupervisionTimings {
                caller_timeout: std::time::Duration::from_secs(30),
                terminal_timeout: std::time::Duration::from_secs(45),
            },
        );
        let _ = meta_receiver.await.unwrap();
        control_done.await.unwrap();
        let error = caller.await.unwrap().unwrap_err();
        assert_eq!(error.code, "CONTROL_UNAVAILABLE");
        assert!(registry.get("conv-source").await);
        let released = await_target_reservable(&registry, "conv_supervised-pre-send").await;
        released.release().await;
    }

    #[test]
    fn raw_tauri_fork_invoke_preserves_exact_success_and_typed_error_schemas() {
        let database = setup_lineage_db();
        let root = TempDir::new().unwrap();
        let vault_root = root.path().join("vault");
        std::fs::create_dir_all(&vault_root).unwrap();
        let vault_paths: VaultPaths = resolve_vault_paths(
            "ipc-test",
            root.path(),
            root.path(),
            Some(vault_root.clone()),
        );
        let runtime = tokio::runtime::Runtime::new().unwrap();
        runtime
            .block_on(run_session_lineage_core(
                Arc::clone(&database),
                LineageCoreRequest {
                    mode: LineageMode::Fork,
                    source_conversation_ids: vec!["conv-source".into()],
                    target_session_id: "orion-ipc-target".into(),
                    target_conversation_id: "conv_ipc-target".into(),
                    display_name: None,
                },
                vault_root,
                |control| async move {
                    Ok(json!({
                        "type": "sessionLineagePrepared",
                        "id": control.control_request_id,
                        "success": true,
                        "executionOwnerConversationId": control.execution_owner_conversation_id,
                        "processGeneration": "1",
                        "action": "seeded",
                        "runtimeKind": "unknown",
                        "runtimeSessionId": null,
                        "inputDigest": control.expected_input_digest,
                    }))
                },
            ))
            .unwrap();

        let app = mock_builder()
            .manage(DbState {
                conn: Arc::clone(&database),
            })
            .manage(AppState::with_max_sidecars(2))
            .manage(ActiveVaultState(Mutex::new(Some(vault_paths))))
            .invoke_handler(tauri::generate_handler![fork_session])
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();

        let success = get_ipc_response(
            &webview,
            invoke_request(
                "fork_session",
                json!({
                    "args": {
                        "parentConversationId": "conv-source",
                        "targetSessionId": "orion-ipc-target",
                        "targetConversationId": "conv_ipc-target",
                        "displayName": null,
                    }
                }),
            ),
        )
        .unwrap()
        .deserialize::<serde_json::Value>()
        .unwrap();
        assert_eq!(
            success,
            json!({
                "sessionId": "orion-ipc-target",
                "conversationId": "conv_ipc-target",
            })
        );

        let error = get_ipc_response(
            &webview,
            invoke_request(
                "fork_session",
                json!({
                    "args": {
                        "parentConversationId": "conv-source",
                        "targetSessionId": "bad/id",
                        "targetConversationId": "conv_ipc-invalid",
                        "displayName": null,
                    }
                }),
            ),
        )
        .unwrap_err();
        assert_eq!(
            error,
            json!({
                "code": "INVALID_LINEAGE_INPUT",
                "message": "Safe distinct target IDs are required",
                "mode": "fork",
                "targetSessionId": "bad/id",
                "targetConversationId": "conv_ipc-invalid",
                "retryable": false,
            })
        );
    }
}
