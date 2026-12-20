//! Chat Commands
//!
//! Tauri IPC commands for chat functionality.
//! Story 2.4: Tauri IPC Integration
//!
//! These commands communicate with the Node.js sidecar that hosts the Pi
//! agent runtime. Provider credentials stay on the trusted host side.

use crate::db::DbState;
use crate::sidecar::types::{LegacyHistoryFallback, LegacyHistoryTurn};
use crate::sidecar::{
    QueryOptions, RunPolicyAuthority, SidecarCommand, SidecarManager, ToolAccessRuleSnapshot,
};
use crate::state::AppState;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use tauri::{Emitter, State, Window};
use tokio::sync::Mutex;

fn normalize_access_mode(
    access_mode: Option<String>,
    legacy_permission_mode: Option<&str>,
) -> String {
    match access_mode.as_deref().or(legacy_permission_mode) {
        Some("unrestricted" | "yolo" | "bypassPermissions") => "unrestricted".to_string(),
        _ => "sandboxed".to_string(),
    }
}

fn load_active_tool_access_rules(
    conn: &rusqlite::Connection,
    project_path: Option<&str>,
) -> Result<Vec<ToolAccessRuleSnapshot>, String> {
    crate::access_policy::load_active_rules(conn, project_path)
}

/// Load the next turn's snapshot using the same canonical scope that the
/// authority sends to the sidecar (and permission prompts persist). The caller
/// supplies the workspace already validated for the active profile, including
/// the vault fallback for ad-hoc chats.
fn load_chat_policy_authority(
    conn: &rusqlite::Connection,
    workspace_root: &str,
    access_mode: &str,
    process_generation: u64,
) -> Result<RunPolicyAuthority, String> {
    let tool_access_rules = load_active_tool_access_rules(conn, Some(workspace_root))?;
    let path_grants = crate::path_grants::load_active_grants(conn, Some(workspace_root))?;
    let rule_generation =
        crate::access_policy::compute_rule_generation(&tool_access_rules, &path_grants)?;
    Ok(RunPolicyAuthority {
        schema_version: crate::sidecar::types::RUN_POLICY_SCHEMA_VERSION,
        process_generation,
        access_mode: access_mode.to_string(),
        workspace_root: workspace_root.to_string(),
        containment_root: workspace_root.to_string(),
        project_path: workspace_root.to_string(),
        rule_revision: crate::access_policy::RULE_SNAPSHOT_REVISION,
        rule_generation,
        security_revision: crate::access_policy::rollout_state().revision,
        active_rules: tool_access_rules,
        path_grants,
        user_available: true,
    })
}

// =============================================================================
// Capability Preferences Helper
// =============================================================================

/// Read capability preferences from SQLite for sidecar enforcement.
///
/// Returns a HashMap of preference key -> value. Uses defaults if preferences
/// are not set or DB access fails (graceful degradation).
fn read_capability_preferences(conn: &rusqlite::Connection) -> HashMap<String, String> {
    let mut prefs = HashMap::new();

    let defaults: &[(&str, &str)] = &[
        ("web_search_enabled", "enabled"),
        ("file_edit_mode", "prompt"),
        ("code_execution_mode", "sandboxed"),
        // Telemetry is opt-IN (decision #6, PLAN-settings-v3-completion §5):
        // a missing row forwards as "true" (opted out) so the sidecar Langfuse
        // gate defaults to no tracing; an explicit 'true'/'false' row passes
        // through unchanged, preserving existing users' choices.
        ("telemetry_opt_out", "true"),
    ];

    for (key, default) in defaults {
        let result: Result<String, _> = conn.query_row(
            "SELECT value FROM user_preferences WHERE key = ?",
            rusqlite::params![key],
            |row| row.get(0),
        );
        match result {
            Ok(value) => {
                prefs.insert(key.to_string(), value);
            }
            Err(_) => {
                prefs.insert(key.to_string(), default.to_string());
            }
        }
    }

    prefs
}

const LEGACY_HISTORY_MAX_TURNS: i64 = 20;
const LEGACY_HISTORY_MAX_SCANNED_ROWS: i64 = 256;
const LEGACY_HISTORY_MAX_CONTENT_CODE_POINTS: usize = 1_501;
// Unicode White_Space plus BOM. SQLite TRIM and Rust normalization consume
// this exact shared set before the 1,501-code-point bound is applied.
const LEGACY_HISTORY_BOUNDARY_WHITESPACE: &str =
    "\u{0009}\u{000a}\u{000b}\u{000c}\u{000d}\u{0020}\u{0085}\u{00a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
const LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE: &str =
    "Conversation history is temporarily unavailable";

#[cfg(test)]
std::thread_local! {
    static LEGACY_HISTORY_AFTER_IDENTITY_HOOK: std::cell::RefCell<
        Option<Box<dyn FnMut()>>,
    > = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LegacyHistoryFinalizationFailure {
    Commit,
    Rollback,
}

#[cfg(test)]
std::thread_local! {
    static LEGACY_HISTORY_FINALIZATION_FAILURE: std::cell::Cell<
        Option<LegacyHistoryFinalizationFailure>,
    > = const { std::cell::Cell::new(None) };
    static LEGACY_HISTORY_FINALIZATION_FAILURE_OBSERVED: std::cell::Cell<
        Option<LegacyHistoryFinalizationFailure>,
    > = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
fn set_legacy_history_after_identity_hook(hook: impl FnMut() + 'static) {
    LEGACY_HISTORY_AFTER_IDENTITY_HOOK.with(|configured| {
        *configured.borrow_mut() = Some(Box::new(hook));
    });
}

#[cfg(test)]
fn run_legacy_history_after_identity_hook() {
    let hook = LEGACY_HISTORY_AFTER_IDENTITY_HOOK.with(|configured| configured.borrow_mut().take());
    if let Some(mut hook) = hook {
        hook();
    }
}

#[cfg(test)]
fn set_legacy_history_finalization_failure(failure: LegacyHistoryFinalizationFailure) {
    LEGACY_HISTORY_FINALIZATION_FAILURE.set(Some(failure));
    LEGACY_HISTORY_FINALIZATION_FAILURE_OBSERVED.set(None);
}

#[cfg(test)]
fn take_legacy_history_finalization_failure(failure: LegacyHistoryFinalizationFailure) -> bool {
    LEGACY_HISTORY_FINALIZATION_FAILURE.with(|configured| {
        if configured.get() == Some(failure) {
            configured.set(None);
            true
        } else {
            false
        }
    })
}

#[cfg(test)]
fn record_legacy_history_finalization_failure(failure: LegacyHistoryFinalizationFailure) {
    LEGACY_HISTORY_FINALIZATION_FAILURE_OBSERVED.set(Some(failure));
}

#[cfg(test)]
fn take_observed_legacy_history_finalization_failure() -> Option<LegacyHistoryFinalizationFailure> {
    LEGACY_HISTORY_FINALIZATION_FAILURE_OBSERVED.take()
}

fn finish_legacy_history_transaction<T>(
    transaction: rusqlite::Transaction<'_>,
    result: Result<T, String>,
) -> Result<T, String> {
    match result {
        Ok(value) => {
            #[cfg(test)]
            if take_legacy_history_finalization_failure(LegacyHistoryFinalizationFailure::Commit) {
                transaction
                    .execute_batch("ROLLBACK")
                    .map_err(|_| LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string())?;
            }

            transaction.commit().map_err(|_| {
                #[cfg(test)]
                record_legacy_history_finalization_failure(
                    LegacyHistoryFinalizationFailure::Commit,
                );
                LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string()
            })?;
            Ok(value)
        }
        Err(error) => {
            #[cfg(test)]
            if take_legacy_history_finalization_failure(LegacyHistoryFinalizationFailure::Rollback)
            {
                transaction
                    .execute_batch("ROLLBACK")
                    .map_err(|_| LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string())?;
            }

            transaction.rollback().map_err(|_| {
                #[cfg(test)]
                record_legacy_history_finalization_failure(
                    LegacyHistoryFinalizationFailure::Rollback,
                );
                LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string()
            })?;
            Err(error)
        }
    }
}

fn is_legacy_history_boundary_whitespace(character: char) -> bool {
    LEGACY_HISTORY_BOUNDARY_WHITESPACE.contains(character)
}

fn normalize_legacy_history_content(content: &str) -> Option<String> {
    let trimmed = content.trim_matches(is_legacy_history_boundary_whitespace);
    if trimmed.is_empty() {
        return None;
    }
    Some(
        trimmed
            .chars()
            .take(LEGACY_HISTORY_MAX_CONTENT_CODE_POINTS)
            .collect(),
    )
}

/// Normalize an absolute path lexically without touching the filesystem.
/// The locked connection path and the published active-database path originate from the same
/// vault activation; resolving either through the mutable pathname would
/// recreate the validation/open race this authority envelope removes.
fn normalize_absolute_path_lexically(path: &str) -> Option<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return None;
    }

    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return None;
                }
            }
            Component::Prefix(_) | Component::RootDir | Component::Normal(_) => {
                normalized.push(component.as_os_str());
            }
        }
    }
    Some(normalized)
}

fn legacy_history_fallback_from_connection(
    conn: &rusqlite::Connection,
    active_db_path: &str,
    conversation_id: &str,
    session_id: Option<&str>,
    runtime_kind: Option<&str>,
    runtime_session_id: Option<&str>,
    legacy_sdk_session_id: Option<&str>,
) -> Result<Option<LegacyHistoryFallback>, String> {
    let handle_path = conn
        .path()
        .and_then(normalize_absolute_path_lexically)
        .ok_or_else(|| LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string())?;
    let active_path = normalize_absolute_path_lexically(active_db_path)
        .ok_or_else(|| LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string())?;
    if handle_path != active_path {
        return Err(LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string());
    }

    let transaction = conn
        .unchecked_transaction()
        .map_err(|_| LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string())?;

    let result = (|| -> Result<Option<LegacyHistoryFallback>, String> {
        // Membership, identity, and the bounded message tail must come from one
        // SQLite read snapshot. The profile gate fences reconnect; this read
        // transaction pins one WAL snapshot so another SQLite writer cannot
        // splice a newer conversation state between the two SELECTs.
        let (
            sdk_session_id,
            authoritative_runtime_kind,
            persisted_runtime_session_id,
            persisted_legacy_sdk_session_id,
        ): (Option<String>, String, Option<String>, Option<String>) = match transaction.query_row(
            "SELECT sdk_session_id, runtime_kind, runtime_session_id, legacy_sdk_session_id
                 FROM conversations
                 WHERE id = ?1",
            rusqlite::params![conversation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ) {
            Ok(identity) => identity,
            Err(rusqlite::Error::QueryReturnedNoRows)
                if matches!(runtime_kind, None | Some("unknown"))
                    && session_id.is_none()
                    && runtime_session_id.is_none()
                    && legacy_sdk_session_id.is_none() =>
            {
                // Launchpad/new-chat sessions are deliberately ephemeral until
                // their first text delta. With no runtime identity there is no
                // legacy authority to resolve, so preserve the fresh Pi path.
                return Ok(None);
            }
            Err(_) => return Err(LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string()),
        };
        if !matches!(
            authoritative_runtime_kind.as_str(),
            "unknown" | "legacy" | "pi"
        ) {
            return Err(LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string());
        }

        let authoritative_session_id = persisted_runtime_session_id
            .clone()
            .or_else(|| sdk_session_id.clone());
        let runtime_compat_matches = runtime_session_id == persisted_runtime_session_id.as_deref()
            || (persisted_runtime_session_id.is_none()
                && runtime_session_id == sdk_session_id.as_deref());
        let legacy_compat_matches = legacy_sdk_session_id
            == persisted_legacy_sdk_session_id.as_deref()
            || (persisted_legacy_sdk_session_id.is_none()
                && legacy_sdk_session_id == sdk_session_id.as_deref());
        // #609 FM-B: the frontend only learns runtime_kind when a session is
        // OPENED, but the complete-stamper flips the DB row to 'pi' after the
        // first turn — so message 2 of a fresh chat arrives with kind 'unknown'
        // against a DB that already says 'pi'. 'unknown' carries no false
        // assertion (every downstream consumer substitutes the DB identity
        // anyway), so it defers to the authoritative kind; only a DIFFERENT
        // concrete kind still fails closed. Session-id checks stay exact.
        let kind_matches = match runtime_kind.unwrap_or("unknown") {
            "unknown" => true,
            asserted => asserted == authoritative_runtime_kind,
        };
        if !kind_matches
            || session_id != authoritative_session_id.as_deref()
            || !runtime_compat_matches
            || !legacy_compat_matches
        {
            return Err(LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE.to_string());
        }

        #[cfg(test)]
        run_legacy_history_after_identity_hook();

        let turns = (|| -> rusqlite::Result<Option<Vec<LegacyHistoryTurn>>> {
            let mut stmt = transaction.prepare(
                "SELECT role, SUBSTR(TRIM(content, ?2), 1, ?3) AS content
                 FROM messages
                 WHERE conversation_id = ?1
                   AND role IN ('user', 'assistant')
                   AND typeof(content) = 'text'
                   AND content IS NOT NULL
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?4",
            )?;
            let mut rows = stmt.query_map(
                rusqlite::params![
                    conversation_id,
                    LEGACY_HISTORY_BOUNDARY_WHITESPACE,
                    LEGACY_HISTORY_MAX_CONTENT_CODE_POINTS as i64,
                    LEGACY_HISTORY_MAX_SCANNED_ROWS + 1
                ],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )?;
            let mut scanned_rows = 0_i64;
            let mut turns = Vec::with_capacity(LEGACY_HISTORY_MAX_TURNS as usize);
            while let Some(row) = rows.next() {
                if scanned_rows >= LEGACY_HISTORY_MAX_SCANNED_ROWS {
                    return Ok(None);
                }
                scanned_rows += 1;
                let (role, raw_content) = row?;
                let Some(content) = normalize_legacy_history_content(&raw_content) else {
                    continue;
                };
                turns.push(LegacyHistoryTurn { role, content });
                if turns.len() >= LEGACY_HISTORY_MAX_TURNS as usize {
                    break;
                }
            }
            turns.reverse();
            Ok(Some(turns))
        })();

        let (database_status, turns) = match turns {
            Ok(Some(turns)) if !turns.is_empty() => ("available".to_string(), turns),
            Ok(_) => ("unavailable".to_string(), Vec::new()),
            Err(_) => {
                eprintln!("[legacy-history] Authoritative DB fallback query unavailable");
                ("unavailable".to_string(), Vec::new())
            }
        };

        Ok(Some(LegacyHistoryFallback {
            conversation_id: conversation_id.to_string(),
            identity_status: "authoritative".to_string(),
            runtime_kind: authoritative_runtime_kind,
            sdk_session_id,
            session_id: authoritative_session_id,
            runtime_session_id: persisted_runtime_session_id,
            legacy_sdk_session_id: persisted_legacy_sdk_session_id,
            database_path: handle_path.to_string_lossy().into_owned(),
            database_status,
            turns,
        }))
    })();

    finish_legacy_history_transaction(transaction, result)
}

#[derive(Debug)]
struct ActiveProjectAuthorization {
    project_path: Option<String>,
    workspace_root: String,
    invalidated_path: Option<(String, String)>,
}

fn para_is_known_external_path_with_connection(
    conn: &rusqlite::Connection,
    path: &str,
) -> Result<bool, String> {
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM para_projects WHERE external_path = ?1",
            rusqlite::params![path],
            |row| row.get(0),
        )
        .map_err(|_| "Invalid project path".to_string())?;
    Ok(count > 0)
}

fn validate_project_path_for_active_profile(
    conn: &rusqlite::Connection,
    project_path: Option<&str>,
    firebase_uid: Option<&str>,
) -> Result<ActiveProjectAuthorization, String> {
    let orion_base = dirs::home_dir()
        .ok_or_else(|| "Cannot determine home directory".to_string())?
        .join("Orion");
    validate_project_path_for_active_profile_with_base(
        conn,
        project_path,
        firebase_uid,
        &orion_base,
    )
}

fn validate_project_path_for_active_profile_with_base(
    conn: &rusqlite::Connection,
    project_path: Option<&str>,
    firebase_uid: Option<&str>,
    orion_base: &Path,
) -> Result<ActiveProjectAuthorization, String> {
    let vaults_root = orion_base.join("vaults");
    let vault_root = match firebase_uid {
        Some(uid) => {
            let mut components = Path::new(uid).components();
            if !matches!(components.next(), Some(Component::Normal(_)))
                || components.next().is_some()
            {
                return Err("Invalid project path".to_string());
            }
            vaults_root.join(uid)
        }
        None => orion_base.to_path_buf(),
    };

    let vaults_root_present = std::fs::symlink_metadata(&vaults_root).is_ok();
    let canonical_vaults_root = match vaults_root.canonicalize() {
        Ok(path) => Some(path),
        Err(_) if vaults_root_present => return Err("Invalid project path".to_string()),
        Err(_) => None,
    };
    let canonical_vault = firebase_uid.and_then(|uid| {
        let canonical_vaults_root = canonical_vaults_root.as_ref()?;
        let canonical_vault = vault_root.canonicalize().ok()?;
        let relative = canonical_vault.strip_prefix(canonical_vaults_root).ok()?;
        (relative == Path::new(uid)).then_some(canonical_vault)
    });
    let canonical_base = orion_base.canonicalize().ok();

    let canonical_workspace = |candidate: &Path| {
        candidate
            .canonicalize()
            .map_err(|_| "Invalid project path".to_string())?
            .to_str()
            .map(str::to_string)
            .ok_or_else(|| "Invalid project path".to_string())
    };
    let safe_fallback_workspace = || match firebase_uid {
        Some(_) => canonical_vault
            .as_deref()
            .ok_or_else(|| "Invalid project path".to_string())
            .and_then(canonical_workspace),
        None if vaults_root_present => Err("Invalid project path".to_string()),
        None => canonical_workspace(orion_base),
    };

    let Some(path) = project_path else {
        return Ok(ActiveProjectAuthorization {
            project_path: None,
            workspace_root: safe_fallback_workspace()?,
            invalidated_path: None,
        });
    };

    let candidate = Path::new(path);
    if !candidate.is_absolute() {
        return Err("Invalid project path".to_string());
    }
    if !candidate.exists() || !candidate.is_dir() {
        let fallback = safe_fallback_workspace()?;
        return Ok(ActiveProjectAuthorization {
            project_path: Some(fallback.clone()),
            workspace_root: fallback.clone(),
            invalidated_path: Some((path.to_string(), fallback)),
        });
    }

    let canonical = candidate
        .canonicalize()
        .map_err(|_| "Invalid project path".to_string())?;
    let in_active_vault = firebase_uid.is_some()
        && canonical_vault
            .as_ref()
            .is_some_and(|root| canonical.starts_with(root));
    let in_any_profile_vault = canonical_vaults_root
        .as_ref()
        .is_some_and(|root| canonical.starts_with(root));
    let in_base = canonical_base
        .as_ref()
        .is_some_and(|root| canonical.starts_with(root));
    if in_any_profile_vault && !in_active_vault {
        return Err("Invalid project path".to_string());
    }
    let in_legacy_base = in_base && !in_any_profile_vault;
    if !in_active_vault
        && !in_legacy_base
        && !para_is_known_external_path_with_connection(conn, path)?
    {
        return Err("Invalid project path".to_string());
    }
    let canonical = canonical
        .to_str()
        .map(str::to_string)
        .ok_or_else(|| "Invalid project path".to_string())?;
    Ok(ActiveProjectAuthorization {
        project_path: Some(canonical.clone()),
        workspace_root: canonical,
        invalidated_path: None,
    })
}

// =============================================================================
// TIGER-5: send_message - Multi-sidecar routing
// =============================================================================

/// Send a message to a specific conversation's sidecar.
///
/// This is the new API that supports multi-sidecar architecture.
/// Each conversation gets its own sidecar for isolation.
///
/// # Parameters
/// - `conversation_id`: The conversation to send to (required)
/// - `request_id`: Unique request ID for event correlation (required)
/// - `prompt`: The user's message
/// - `session_id`: Optional SDK session ID for resume
/// - Additional options for model, limits, etc.
#[tauri::command]
pub async fn send_message(
    window: Window,
    state: State<'_, AppState>,
    db: State<'_, DbState>,
    conversation_id: String,
    request_id: String,
    prompt: Option<String>,
    content_blocks: Option<Vec<crate::sidecar::types::ContentBlock>>,
    session_id: Option<String>,
    model: Option<String>,
    max_turns: Option<u32>,
    max_budget_usd: Option<f64>,
    permission_mode: Option<String>,
    access_mode: Option<String>,
    timeout_tier: Option<String>,
    max_thinking_tokens: Option<u32>,
    project_path: Option<String>,
    effort: Option<String>,
    session_type: Option<String>,
    // Spec 7 (F2): resume-classifier inputs (inbound camelCase via Tauri).
    runtime_kind: Option<String>,
    runtime_session_id: Option<String>,
    legacy_sdk_session_id: Option<String>,
    active_project_name: Option<String>,
    onboarding_display_name: Option<String>,
    onboarding_completed_steps: Option<String>,
    agent_slug: Option<String>,
) -> Result<String, String> {
    eprintln!(
        "[send_message] conversation_id={}, request_id={}",
        conversation_id, request_id
    );

    // Validate: at least one of prompt or content_blocks must be present
    if prompt.is_none() && content_blocks.is_none() {
        return Err("Either prompt or content_blocks must be provided".to_string());
    }

    // BF-3 + BF-4: Validate content block MIME types and sizes
    if let Some(ref blocks) = content_blocks {
        for block in blocks {
            block
                .validate()
                .map_err(|e| format!("Content block validation failed: {}", e))?;
        }
    }

    // Per-query auth token: always use device UUID (never expires).
    // The Worker resolves device_id → firebase_uid via KV/D1 for subscription lookup.
    // Firebase JWT is only used for sign-in and device linking (useAuth.ts).
    let auth_token = Some(crate::sidecar::get_or_create_device_id());

    let access_mode = normalize_access_mode(access_mode, permission_mode.as_deref());

    // Create the process before acquiring ownership. From acquisition onward,
    // QueryLeaseGuard releases the exact lease on every fallible setup path.
    state
        .sidecar_registry
        .get_or_spawn_with_window(&conversation_id, window.clone())
        .await?;
    let mut query_guard = state
        .sidecar_registry
        .acquire_query_lease(&conversation_id, &request_id)
        .await?;

    // Re-acquiring the same query is idempotent and must not send it twice.
    if !query_guard.newly_acquired() {
        query_guard.disarm();
        return Ok(request_id);
    }

    if let Err(error) = window.emit(
        "orion://message/start",
        serde_json::json!({
            "conversationId": &conversation_id,
            "requestId": &request_id,
            "messageId": format!("msg_{}", uuid::Uuid::new_v4()),
        }),
    ) {
        query_guard.release().await;
        return Err(error.to_string());
    }

    // Reserve channel capacity before entering the synchronous active-profile
    // critical section. No async wait is allowed while the DB dispatch gate or
    // connection mutex is held.
    let command_permit = match state
        .sidecar_registry
        .reserve_query_command(&conversation_id, query_guard.lease())
        .await
    {
        Ok(permit) => permit,
        Err(error) => {
            query_guard.release().await;
            return Err(error);
        }
    };

    // Mint, serialize, and synchronously enqueue under one shared profile gate.
    // Reconnect holds the exclusive side of the same gate from path publication
    // through connection swap, so this command linearizes wholly before or
    // after the profile change.
    let result = db.with_stable_active_connection_then(
        |conn, active_database_publication| {
            // Auth lifecycle changes terminate/restart query hosts. Capture the UID
            // under the same active-profile gate anyway so workspace derivation,
            // external-path authorization, rules, identity, and history all bind to
            // this exact DB snapshot.
            let firebase_uid = crate::commands::auth::get_firebase_uid();
            let project_authorization = validate_project_path_for_active_profile(
                conn,
                project_path.as_deref(),
                firebase_uid.as_deref(),
            )?;
            if let Some((invalid_path, fallback_path)) =
                project_authorization.invalidated_path.as_ref()
            {
                let _ = window.emit(
                    "orion://project/path-invalidated",
                    serde_json::json!({
                        "conversationId": &conversation_id,
                        "requestId": &request_id,
                        "invalidPath": invalid_path,
                        "fallbackPath": fallback_path,
                    }),
                );
            }
            let validated_project_path = project_authorization.project_path;
            let workspace_root = project_authorization.workspace_root;
            let capability_prefs = read_capability_preferences(conn);
            // #587 Phase B (D3): the renderer's requested mode is advisory.
            // Unrestricted is honoured ONLY with a current consent receipt for
            // this identity on this exact profile database; anything else —
            // including a receipt read failure — is Sandboxed. This is the
            // runtime gate; ModeControl is not the only gate.
            let consent_gate = crate::unrestricted_consent::gate_access_mode(
                conn,
                &access_mode,
                firebase_uid.as_deref(),
            );
            if consent_gate.reduced() {
                eprintln!(
                    "[consent] conversation={} request={} requested={} effective={} reason={:?}",
                    conversation_id,
                    request_id,
                    consent_gate.requested,
                    consent_gate.effective,
                    consent_gate.reason
                );
                let _ = window.emit(
                    "orion://access-mode/reduced",
                    serde_json::json!({
                        "conversationId": &conversation_id,
                        "requestId": &request_id,
                        "requested": consent_gate.requested,
                        "effective": consent_gate.effective,
                        "reason": consent_gate.reason,
                    }),
                );
            }
            let access_mode = consent_gate.effective.clone();
            let legacy_history_fallback = legacy_history_fallback_from_connection(
                conn,
                &active_database_publication.authority.database_path,
                &conversation_id,
                session_id.as_deref(),
                runtime_kind.as_deref(),
                runtime_session_id.as_deref(),
                legacy_sdk_session_id.as_deref(),
            )?;
            let legacy_path_matches = legacy_history_fallback
                .as_ref()
                .map(|legacy_fallback| {
                    legacy_fallback.database_path
                        == active_database_publication.authority.database_path
                })
                .unwrap_or(true);
            if !legacy_path_matches {
                return Err("Database temporarily unavailable".to_string());
            }
            let (
                authoritative_session_id,
                authoritative_runtime_kind,
                authoritative_runtime_session_id,
                authoritative_legacy_sdk_session_id,
            ) = match legacy_history_fallback.as_ref() {
                Some(fallback) => (
                    fallback.session_id.clone(),
                    Some(fallback.runtime_kind.clone()),
                    fallback.runtime_session_id.clone(),
                    fallback.legacy_sdk_session_id.clone(),
                ),
                None => (
                    session_id.clone(),
                    runtime_kind.clone(),
                    runtime_session_id.clone(),
                    legacy_sdk_session_id.clone(),
                ),
            };
            let run_policy_context = load_chat_policy_authority(
                conn,
                &workspace_root,
                &access_mode,
                query_guard.lease().process_generation,
            )?;
            let tool_access_rules = run_policy_context.active_rules.clone();
            // TIGER-10 FIX: Include conversation_id so sidecar can route permission events.
            let options = QueryOptions {
                session_id: authoritative_session_id,
                runtime_kind: authoritative_runtime_kind,
                runtime_session_id: authoritative_runtime_session_id,
                legacy_sdk_session_id: authoritative_legacy_sdk_session_id,
                legacy_history_fallback,
                active_database_authority: Some(active_database_publication.authority.clone()),
                model,
                system_prompt: None,
                max_turns,
                max_budget_usd,
                max_thinking_tokens,
                fork_session: None,
                permission_mode: None,
                access_mode: Some(access_mode),
                tool_access_rules,
                run_policy_context: Some(run_policy_context),
                timeout_tier,
                conversation_id: Some(conversation_id.clone()),
                project_path: validated_project_path,
                preferences: Some(capability_prefs),
                auth_token,
                firebase_uid,
                effort,
                session_type,
                active_project_name,
                onboarding_display_name,
                onboarding_completed_steps,
                agent_slug,
            };
            let payload = serde_json::to_string(&SidecarCommand::Query {
                id: request_id.clone(),
                prompt,
                content_blocks,
                options: Some(options),
            })
            .map_err(|error| format!("Failed to serialize command: {}", error))?;
            Ok(payload)
        },
        |payload| command_permit.send_if_pending(payload),
    );

    let dispatched = match result {
        Ok(dispatched) => dispatched,
        Err(error) => {
            eprintln!("[send_message] Failed to send command: {}", error);
            query_guard.release().await;
            return Err(error);
        }
    };
    if !dispatched {
        // Exact cancellation already removed the pending lease. Keep the
        // guard armed through this point so a future implementation cannot
        // accidentally orphan a lease when a reservation is suppressed.
        query_guard.release().await;
        return Ok(request_id);
    }

    // The terminal event or exact cancellation now owns release.
    query_guard.disarm();
    Ok(request_id)
}

/// Cancel an ongoing chat request
#[tauri::command]
pub async fn chat_cancel(state: State<'_, AppState>, request_id: String) -> Result<(), String> {
    state.sidecar_registry.cancel_owned_query(&request_id).await
}

/// Phase 6: Stop a running background SDK sub-agent
/// Routes through SidecarRegistry (not legacy SidecarManager) to reach the
/// correct per-conversation sidecar that owns the task.
#[tauri::command]
pub async fn stop_background_task(
    state: State<'_, AppState>,
    conversation_id: String,
    request_id: String,
    task_id: String,
) -> Result<(), String> {
    state
        .sidecar_registry
        .send_command(
            &conversation_id,
            SidecarCommand::StopTask {
                id: request_id,
                task_id,
            },
        )
        .await
        .map_err(|e| format!("Failed to stop task: {}", e))?;

    Ok(())
}

/// Check if the sidecar is ready
#[tauri::command]
pub async fn chat_ready(sidecar: State<'_, Arc<Mutex<SidecarManager>>>) -> Result<bool, String> {
    let mut sidecar_guard = sidecar.lock().await;

    // Try to start sidecar if not running
    match sidecar_guard.start().await {
        Ok(()) => {
            // Send a ping to verify it's responding
            match sidecar_guard.send_command(SidecarCommand::Ping).await {
                Ok(()) => Ok(true),
                Err(_) => Ok(false),
            }
        }
        Err(_) => Ok(false),
    }
}

// =============================================================================
// Task 8: File Checkpointing - Rewind Command
// =============================================================================

/// Rewind files to a previous state (Task 8: File Checkpointing)
///
/// This command uses the SDK's file checkpointing feature to restore
/// files to the state they were in at a previous user message.
///
/// # Parameters
/// - `conversation_id`: The conversation with the sidecar to use
/// - `request_id`: Current request ID for event correlation
/// - `user_message_id`: UUID of the user message to rewind to
/// - `dry_run`: If true, preview changes without applying them
///
/// # Events Emitted
/// - `orion://rewind/result`: Contains rewind results (files changed, can rewind, etc.)
#[tauri::command]
pub async fn chat_rewind(
    state: State<'_, AppState>,
    conversation_id: String,
    request_id: String,
    user_message_id: String,
    dry_run: Option<bool>,
) -> Result<(), String> {
    eprintln!(
        "[chat_rewind] conversation_id={}, user_message_id={}, dry_run={:?}",
        conversation_id, user_message_id, dry_run
    );

    // Check if sidecar exists for this conversation
    if !state.sidecar_registry.get(&conversation_id).await {
        return Err(format!(
            "No active sidecar for conversation {}. The session may have ended.",
            conversation_id
        ));
    }

    // Send rewind command to the conversation's sidecar
    state
        .sidecar_registry
        .send_command(
            &conversation_id,
            SidecarCommand::Rewind {
                id: request_id,
                user_message_id,
                dry_run: dry_run.unwrap_or(false),
            },
        )
        .await?;

    Ok(())
}

// =============================================================================
// Gap 2: User Feedback for Langfuse
// =============================================================================

/// Send user feedback (thumbs up/down) to Langfuse.
///
/// # Parameters
/// - `conversation_id`: The conversation to route the feedback through
/// - `trace_id`: Langfuse trace ID to attach the score to
/// - `rating`: Rating value 0.0-1.0 (0 = bad, 1 = good)
/// - `comment`: Optional user comment
#[tauri::command]
pub async fn send_feedback(
    state: State<'_, AppState>,
    conversation_id: String,
    trace_id: String,
    rating: f64,
    comment: Option<String>,
) -> Result<(), String> {
    eprintln!(
        "[send_feedback] conversation_id={}, trace_id={}, rating={}",
        conversation_id, trace_id, rating
    );

    // Validate rating range
    if !(0.0..=1.0).contains(&rating) {
        return Err("Rating must be between 0.0 and 1.0".to_string());
    }

    // Feedback is best-effort — if sidecar is gone (app restart, LRU eviction),
    // degrade gracefully instead of erroring to the user
    if !state.sidecar_registry.get(&conversation_id).await {
        eprintln!(
            "[send_feedback] No sidecar for conversation {}, skipping (session may have ended)",
            conversation_id
        );
        return Ok(());
    }

    // Send feedback command to the conversation's sidecar
    state
        .sidecar_registry
        .send_command(
            &conversation_id,
            SidecarCommand::Feedback {
                trace_id,
                rating,
                comment,
                conversation_id: Some(conversation_id.clone()),
            },
        )
        .await?;

    Ok(())
}

// =============================================================================
// Gap 6: Dataset Integration for Langfuse
// =============================================================================

/// Add an item to a Langfuse dataset for training/evaluation.
///
/// # Parameters
/// - `conversation_id`: The conversation to route through
/// - `dataset_name`: Name of the dataset to add to
/// - `input`: The input data
/// - `expected_output`: Optional expected output
/// - `metadata`: Optional additional metadata
/// - `trace_id`: Optional trace to link the item to
#[tauri::command]
pub async fn add_to_dataset(
    state: State<'_, AppState>,
    conversation_id: String,
    dataset_name: String,
    input: serde_json::Value,
    expected_output: Option<serde_json::Value>,
    metadata: Option<serde_json::Value>,
    trace_id: Option<String>,
) -> Result<(), String> {
    eprintln!(
        "[add_to_dataset] conversation_id={}, dataset_name={}",
        conversation_id, dataset_name
    );

    // Send add_to_dataset command to the conversation's sidecar
    state
        .sidecar_registry
        .send_command(
            &conversation_id,
            SidecarCommand::AddToDataset {
                dataset_name,
                input,
                expected_output,
                metadata,
                trace_id,
            },
        )
        .await?;

    Ok(())
}

#[cfg(test)]
mod legacy_history_fallback_tests {
    use super::*;
    use rusqlite::Connection;
    use tempfile::TempDir;

    #[test]
    fn chat_policy_reloads_prompt_grants_and_rules_in_the_authority_scope() {
        let temp = TempDir::new().unwrap();
        let base = temp.path().join("Orion");
        let vault = base.join("vaults/uid-a");
        let project = vault.join("Projects/example");
        std::fs::create_dir_all(&project).unwrap();
        let stale = base.join("missing-project");
        for requested in [None, project.to_str(), stale.to_str()] {
            let mut conn = Connection::open_in_memory().unwrap();
            conn.execute_batch("CREATE TABLE para_projects (external_path TEXT)").unwrap();
            // Use the shipped rule-table DDL, before its legacy data migration.
            let migration = include_str!("../../../src/db/migrations/0060_access_profiles_and_permission_grants_up.sql");
            conn.execute_batch(migration.split("INSERT OR IGNORE").next().unwrap()).unwrap();
            crate::path_grants::ensure_table(&conn).unwrap();
            let authorization = validate_project_path_for_active_profile_with_base(
                &conn, requested, Some("uid-a"), &base,
            ).unwrap();
            let first = load_chat_policy_authority(
                &conn, &authorization.workspace_root, "sandboxed", 1,
            ).unwrap();
            assert!(first.path_grants.is_empty());
            assert!(first.active_rules.is_empty());
            // This is the project scope carried by the pending permission.
            let pending_project_path = first.project_path.clone();
            let target = crate::path_grants::GrantTarget {
                resource_path: temp.path().join("outside.txt").to_string_lossy().into_owned(),
                capability: "write".into(), kind: "file".into(), recursive: false,
            };
            let grants = crate::path_grants::stage_pending_grants(
                &mut conn, &[target], "project", &pending_project_path, "grant-request",
            ).unwrap();
            let rule = crate::access_policy::stage_pending_allow(
                &mut conn, "mcp__test__write", "project", &pending_project_path, "rule-request",
            ).unwrap();
            let pending = load_chat_policy_authority(
                &conn, &authorization.workspace_root, "sandboxed", 1,
            ).unwrap();
            assert_eq!(pending.rule_generation, first.rule_generation);
            assert!(pending.path_grants.is_empty());
            assert!(pending.active_rules.is_empty());
            crate::path_grants::activate_pending_grants(&mut conn, &grants, "grant-request").unwrap();
            crate::access_policy::activate_pending_allow(&mut conn, rule, "rule-request").unwrap();
            let next_authorization = validate_project_path_for_active_profile_with_base(
                &conn, requested, Some("uid-a"), &base,
            ).unwrap();
            let next = load_chat_policy_authority(
                &conn, &next_authorization.workspace_root, "sandboxed", 2,
            ).unwrap();
            assert_eq!(next.project_path, pending_project_path);
            assert_eq!(next.project_path, next.workspace_root);
            assert_eq!(next.path_grants.len(), 1);
            assert_eq!(next.active_rules.len(), 1);
            assert_eq!(next.path_grants[0].project_path, next.project_path);
            assert_eq!(next.active_rules[0].project_path, next.project_path);
            assert_ne!(next.rule_generation, first.rule_generation);
            let other = temp.path().canonicalize().unwrap().to_string_lossy().into_owned();
            let unrelated = load_chat_policy_authority(&conn, &other, "sandboxed", 2).unwrap();
            assert!(unrelated.path_grants.is_empty());
            assert!(unrelated.active_rules.is_empty());
        }
    }

    fn file_backed_connection() -> (TempDir, Connection, String) {
        let temp_dir = TempDir::new().expect("legacy-history tempdir");
        let database_path = temp_dir.path().join("orion.db");
        let conn = crate::db::open_with_pragmas(database_path.to_string_lossy().as_ref())
            .expect("open test database");
        let active_path = conn
            .path()
            .expect("file-backed connection path")
            .to_string();
        (temp_dir, conn, active_path)
    }

    fn create_legacy_history_tables(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE conversations (
                id TEXT PRIMARY KEY,
                sdk_session_id TEXT,
                runtime_kind TEXT NOT NULL,
                runtime_session_id TEXT,
                legacy_sdk_session_id TEXT
            );
            CREATE TABLE messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT,
                created_at TEXT NOT NULL
            )",
        )
        .expect("create messages table");
    }

    fn insert_conversation(
        conn: &Connection,
        conversation_id: &str,
        sdk_session_id: Option<&str>,
        runtime_kind: &str,
        runtime_session_id: Option<&str>,
        legacy_sdk_session_id: Option<&str>,
    ) {
        conn.execute(
            "INSERT INTO conversations
                (id, sdk_session_id, runtime_kind, runtime_session_id, legacy_sdk_session_id)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                conversation_id,
                sdk_session_id,
                runtime_kind,
                runtime_session_id,
                legacy_sdk_session_id
            ],
        )
        .expect("insert conversation");
    }

    #[test]
    fn rejects_sibling_profile_vaults_before_granting_workspace_authority() {
        let temp_dir = TempDir::new().expect("profile-path tempdir");
        let orion_base = temp_dir.path().join("Orion");
        let active_project = orion_base.join("vaults/uid-a/Projects/active");
        let sibling_project = orion_base.join("vaults/uid-b/Projects/sibling");
        let legacy_project = orion_base.join("Projects/legacy");
        let external_project = temp_dir.path().join("external-project");
        for path in [
            &active_project,
            &sibling_project,
            &legacy_project,
            &external_project,
        ] {
            std::fs::create_dir_all(path).expect("create project path");
        }

        let conn = Connection::open_in_memory().expect("open authorization db");
        conn.execute_batch("CREATE TABLE para_projects (external_path TEXT)")
            .expect("create external project index");
        conn.execute(
            "INSERT INTO para_projects (external_path) VALUES (?1)",
            rusqlite::params![external_project.to_string_lossy().as_ref()],
        )
        .expect("register external project");

        let active_vault = active_project
            .ancestors()
            .find(|path| path.ends_with("vaults/uid-a"))
            .expect("active vault root")
            .canonicalize()
            .expect("canonical active vault");
        let default_authorization = validate_project_path_for_active_profile_with_base(
            &conn,
            None,
            Some("uid-a"),
            &orion_base,
        )
        .expect("active profile default workspace");
        assert_eq!(default_authorization.project_path, None);
        assert_eq!(
            default_authorization.workspace_root,
            active_vault.to_string_lossy()
        );

        let stale_project = orion_base.join("missing-project");
        let stale_authorization = validate_project_path_for_active_profile_with_base(
            &conn,
            stale_project.to_str(),
            Some("uid-a"),
            &orion_base,
        )
        .expect("stale active project falls back to exact active vault");
        assert_eq!(
            stale_authorization.workspace_root,
            active_vault.to_string_lossy()
        );
        assert_eq!(
            stale_authorization.invalidated_path,
            Some((
                stale_project.to_string_lossy().into_owned(),
                active_vault.to_string_lossy().into_owned(),
            ))
        );

        for allowed in [&active_project, &legacy_project, &external_project] {
            let authorization = validate_project_path_for_active_profile_with_base(
                &conn,
                allowed.to_str(),
                Some("uid-a"),
                &orion_base,
            )
            .expect("authorized active-profile path");
            assert_eq!(
                authorization.workspace_root,
                allowed
                    .canonicalize()
                    .expect("canonical allowed path")
                    .to_string_lossy()
            );
        }

        let sibling_error = validate_project_path_for_active_profile_with_base(
            &conn,
            sibling_project.to_str(),
            Some("uid-a"),
            &orion_base,
        )
        .expect_err("sibling vault must never become workspace authority");
        assert_eq!(sibling_error, "Invalid project path");

        let signed_out_error = validate_project_path_for_active_profile_with_base(
            &conn,
            sibling_project.to_str(),
            None,
            &orion_base,
        )
        .expect_err("legacy mode must not absorb profiled vaults");
        assert_eq!(signed_out_error, "Invalid project path");

        #[cfg(unix)]
        {
            let alias = active_project.parent().unwrap().join("sibling-alias");
            std::os::unix::fs::symlink(&sibling_project, &alias)
                .expect("create sibling-vault symlink");
            let alias_error = validate_project_path_for_active_profile_with_base(
                &conn,
                alias.to_str(),
                Some("uid-a"),
                &orion_base,
            )
            .expect_err("canonicalized sibling-vault alias must be rejected");
            assert_eq!(alias_error, "Invalid project path");
        }
    }

    #[test]
    fn fallback_workspace_never_encloses_profile_vaults() {
        let temp_dir = TempDir::new().expect("fallback-path tempdir");
        let orion_base = temp_dir.path().join("Orion");
        let sibling_project = orion_base.join("vaults/uid-b/Projects/sibling");
        std::fs::create_dir_all(&sibling_project).expect("create sibling profile vault");

        let conn = Connection::open_in_memory().expect("open authorization db");
        conn.execute_batch("CREATE TABLE para_projects (external_path TEXT)")
            .expect("create external project index");
        let stale_project = orion_base.join("missing-project");

        for project_path in [None, stale_project.to_str()] {
            let signed_in_error = validate_project_path_for_active_profile_with_base(
                &conn,
                project_path,
                Some("uid-a"),
                &orion_base,
            )
            .expect_err("missing active vault must fail closed");
            assert_eq!(signed_in_error, "Invalid project path");

            let signed_out_error = validate_project_path_for_active_profile_with_base(
                &conn,
                project_path,
                None,
                &orion_base,
            )
            .expect_err("legacy fallback must not contain profiled vaults");
            assert_eq!(signed_out_error, "Invalid project path");
        }

        for malformed_uid in ["", ".", "..", "../uid-b", "uid-b/Projects"] {
            let uid_error = validate_project_path_for_active_profile_with_base(
                &conn,
                None,
                Some(malformed_uid),
                &orion_base,
            )
            .expect_err("profile UID must be one normal path component");
            assert_eq!(uid_error, "Invalid project path");
        }

        #[cfg(unix)]
        {
            let active_vault_alias = orion_base.join("vaults/uid-a");
            std::os::unix::fs::symlink(
                sibling_project
                    .ancestors()
                    .find(|path| path.ends_with("vaults/uid-b"))
                    .expect("sibling vault root"),
                &active_vault_alias,
            )
            .expect("alias active UID to sibling vault");
            let aliased_project = active_vault_alias.join("Projects/sibling");
            for project_path in [None, aliased_project.to_str()] {
                let alias_error = validate_project_path_for_active_profile_with_base(
                    &conn,
                    project_path,
                    Some("uid-a"),
                    &orion_base,
                )
                .expect_err("active UID alias must not adopt sibling authority");
                assert_eq!(alias_error, "Invalid project path");
            }
        }

        let legacy_base = temp_dir.path().join("LegacyOrion");
        std::fs::create_dir_all(&legacy_base).expect("create profile-free legacy root");
        let legacy_default =
            validate_project_path_for_active_profile_with_base(&conn, None, None, &legacy_base)
                .expect("profile-free legacy root remains a valid fallback");
        assert_eq!(
            legacy_default.workspace_root,
            legacy_base
                .canonicalize()
                .expect("canonical legacy root")
                .to_string_lossy()
        );
    }

    #[test]
    fn missing_conversation_is_fresh_only_without_runtime_identity() {
        let (_temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);

        let fresh: Option<LegacyHistoryFallback> = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-ephemeral-first-turn",
            None,
            Some("unknown"),
            None,
            None,
        )
        .expect("a first-turn ephemeral chat has no persisted authority yet");
        assert!(fresh.is_none());
        assert!(conn.is_autocommit());

        for (session_id, runtime_kind, runtime_session_id, legacy_sdk_session_id) in [
            (Some("sdk-wire"), Some("unknown"), None, None),
            (None, Some("legacy"), None, None),
            (None, Some("pi"), Some("pi-runtime"), None),
            (None, Some("unknown"), None, Some("sdk-explicit")),
        ] {
            let error = legacy_history_fallback_from_connection(
                &conn,
                &database_path,
                "conv-missing-with-runtime-identity",
                session_id,
                runtime_kind,
                runtime_session_id,
                legacy_sdk_session_id,
            )
            .expect_err("missing persisted runtime identity must fail closed");
            assert_eq!(error, LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE);
            assert!(conn.is_autocommit());
        }
    }

    #[test]
    fn frontend_unknown_kind_defers_to_the_authoritative_kind() {
        // #609 FM-B regression: after turn 1 the complete-stamper flips the DB
        // row to 'pi', but the frontend only re-learns runtime_kind at session
        // OPEN — so message 2 arrives as 'unknown' with otherwise-fresh ids.
        // 'unknown' must defer to the DB; a different concrete kind still fails.
        let (_temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(&conn, "conv-msg2", None, "pi", Some("pi-fresh"), None);
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-msg2', 'conv-msg2', 'user', 'turn one', '2026-08-19T12:00:00Z')",
            [],
        )
        .expect("insert first turn");

        let fallback = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-msg2",
            Some("pi-fresh"),
            Some("unknown"),
            Some("pi-fresh"),
            None,
        )
        .expect("unknown kind with fresh ids must pass the gate")
        .expect("persisted conversation mints a fallback");
        assert_eq!(fallback.runtime_kind, "pi");
        assert_eq!(fallback.runtime_session_id.as_deref(), Some("pi-fresh"));

        let error = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-msg2",
            Some("pi-fresh"),
            Some("legacy"),
            Some("pi-fresh"),
            None,
        )
        .expect_err("a different concrete kind still fails closed");
        assert_eq!(error, LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE);
    }

    #[test]
    fn finalization_failures_fail_closed_and_leave_the_connection_reusable() {
        let (_temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(&conn, "conv-finalize", None, "unknown", None, None);
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-finalize', 'conv-finalize', 'assistant', 'durable history',
                     '2026-08-01T12:05:00Z')",
            [],
        )
        .expect("insert finalization history");

        set_legacy_history_finalization_failure(LegacyHistoryFinalizationFailure::Commit);
        let commit_error = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-finalize",
            None,
            None,
            None,
            None,
        )
        .expect_err("injected commit failure must not return fallback authority");
        assert_eq!(commit_error, LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE);
        assert_eq!(
            take_observed_legacy_history_finalization_failure(),
            Some(LegacyHistoryFinalizationFailure::Commit)
        );
        assert!(conn.is_autocommit());

        set_legacy_history_finalization_failure(LegacyHistoryFinalizationFailure::Rollback);
        let rollback_error = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-finalize",
            None,
            Some("legacy"),
            None,
            None,
        )
        .expect_err("injected rollback failure must fail closed");
        assert_eq!(rollback_error, LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE);
        assert_eq!(
            take_observed_legacy_history_finalization_failure(),
            Some(LegacyHistoryFinalizationFailure::Rollback)
        );
        assert!(conn.is_autocommit());

        let recovered = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-finalize",
            None,
            None,
            None,
            None,
        )
        .expect("connection remains reusable after failed finalization")
        .expect("persisted conversation mints a fallback");
        assert_eq!(recovered.turns[0].content, "durable history");
    }

    #[test]
    fn mints_identity_bound_ordered_and_bounded_history_from_the_open_handle() {
        let (_temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(
            &conn,
            "conv-authority",
            Some("sdk-authority"),
            "legacy",
            Some("pi-authority"),
            Some("sdk-authority"),
        );
        for index in 0..22 {
            let role = if index % 2 == 0 { "user" } else { "assistant" };
            let content = if index == 21 {
                "😀".repeat(2_000)
            } else {
                format!("turn-{index:02}")
            };
            conn.execute(
                "INSERT INTO messages (id, conversation_id, role, content, created_at)
                 VALUES (?1, 'conv-authority', ?2, ?3, ?4)",
                rusqlite::params![
                    format!("message-{index:02}"),
                    role,
                    content,
                    format!("2026-07-31T12:00:{index:02}Z"),
                ],
            )
            .expect("insert history turn");
        }
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-system', 'conv-authority', 'system', 'not history',
                     '2026-07-31T12:01:00Z')",
            [],
        )
        .expect("insert excluded system turn");
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-blank', 'conv-authority', 'user', '   ',
                     '2026-07-31T12:01:01Z')",
            [],
        )
        .expect("insert excluded blank turn");
        for (id, content, created_at) in [
            ("message-tabs", "\t\n\r", "2026-07-31T12:01:02Z"),
            ("message-nbsp", "\u{00a0}", "2026-07-31T12:01:03Z"),
            ("message-bom", "\u{feff}", "2026-07-31T12:01:04Z"),
        ] {
            conn.execute(
                "INSERT INTO messages (id, conversation_id, role, content, created_at)
                 VALUES (?1, 'conv-authority', 'assistant', ?2, ?3)",
                rusqlite::params![id, content, created_at],
            )
            .expect("insert excluded Unicode whitespace turn");
        }

        let fallback = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-authority",
            Some("pi-authority"),
            Some("legacy"),
            Some("pi-authority"),
            Some("sdk-authority"),
        )
        .expect("mint fallback")
        .expect("persisted conversation mints a fallback");

        assert_eq!(fallback.conversation_id, "conv-authority");
        assert_eq!(fallback.runtime_kind, "legacy");
        assert_eq!(fallback.session_id.as_deref(), Some("pi-authority"));
        assert_eq!(fallback.runtime_session_id.as_deref(), Some("pi-authority"));
        assert_eq!(
            fallback.legacy_sdk_session_id.as_deref(),
            Some("sdk-authority")
        );
        assert_eq!(fallback.database_path, database_path);
        assert_eq!(fallback.database_status, "available");
        assert_eq!(fallback.turns.len(), 20);
        assert_eq!(fallback.turns.first().unwrap().content, "turn-02");
        assert_eq!(fallback.turns.first().unwrap().role, "user");
        assert_eq!(fallback.turns.last().unwrap().role, "assistant");
        assert_eq!(
            fallback.turns.last().unwrap().content.chars().count(),
            1_501
        );
        assert_eq!(
            fallback
                .turns
                .last()
                .unwrap()
                .content
                .encode_utf16()
                .count(),
            3_002
        );
    }

    #[test]
    fn rejects_a_reconnect_window_before_reading_conversation_history() {
        let (temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(&conn, "conv-reconnect", None, "unknown", None, None);
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-secret', 'conv-reconnect', 'user', 'must not escape',
                     '2026-07-31T12:00:00Z')",
            [],
        )
        .expect("insert guarded turn");
        let other_database_path = temp_dir.path().join("next-profile.db");

        let error = legacy_history_fallback_from_connection(
            &conn,
            other_database_path.to_string_lossy().as_ref(),
            "conv-reconnect",
            None,
            None,
            None,
            None,
        )
        .expect_err("mismatched active path must fail closed");

        assert_ne!(database_path, other_database_path.to_string_lossy());
        assert_eq!(error, LEGACY_HISTORY_TEMPORARILY_UNAVAILABLE);
        assert!(!error.contains("must not escape"));
    }

    #[test]
    fn reports_unavailable_with_zero_turns_for_empty_or_unreadable_history() {
        let (_temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(&conn, "conv-empty", None, "unknown", None, None);
        insert_conversation(&conn, "conv-unreadable", None, "unknown", None, None);

        let empty_fallback = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-empty",
            None,
            None,
            None,
            None,
        )
        .expect("empty history becomes an unavailable authority envelope")
        .expect("persisted conversation mints a fallback");
        assert_eq!(empty_fallback.database_status, "unavailable");
        assert!(empty_fallback.turns.is_empty());

        conn.execute_batch("DROP TABLE messages")
            .expect("drop messages table");
        let unreadable_fallback = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-unreadable",
            None,
            None,
            None,
            None,
        )
        .expect("query errors become an unavailable authority envelope")
        .expect("persisted conversation mints a fallback");

        assert_eq!(unreadable_fallback.database_status, "unavailable");
        assert!(unreadable_fallback.turns.is_empty());
        assert_eq!(unreadable_fallback.conversation_id, "conv-unreadable");
        assert_eq!(unreadable_fallback.database_path, database_path);
    }

    #[test]
    fn fails_closed_when_blank_rows_exhaust_the_explicit_scan_cap() {
        let (_temp_dir, mut conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(&conn, "conv-scan-cap", None, "unknown", None, None);
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-older-valid', 'conv-scan-cap', 'user', 'older valid turn',
                     'a-oldest')",
            [],
        )
        .expect("insert older valid turn");
        let transaction = conn.transaction().expect("begin blank-row transaction");
        for index in 0..=LEGACY_HISTORY_MAX_SCANNED_ROWS {
            transaction
                .execute(
                    "INSERT INTO messages (id, conversation_id, role, content, created_at)
                     VALUES (?1, 'conv-scan-cap', 'assistant', ?2, ?3)",
                    rusqlite::params![
                        format!("message-blank-{index:03}"),
                        if index % 2 == 0 { "\t" } else { "\u{feff}" },
                        format!("z-newer-{index:03}"),
                    ],
                )
                .expect("insert capped blank turn");
        }
        transaction.commit().expect("commit blank-row transaction");

        let fallback = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-scan-cap",
            None,
            None,
            None,
            None,
        )
        .expect("scan-cap exhaustion becomes unavailable")
        .expect("persisted conversation mints a fallback");

        assert_eq!(fallback.database_status, "unavailable");
        assert!(fallback.turns.is_empty());
    }

    #[test]
    fn trims_shared_unicode_whitespace_before_applying_the_1501_codepoint_cap() {
        let (_temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(&conn, "conv-trim-cap", None, "unknown", None, None);
        let payload = format!("{}kept payload", " \u{feff}\u{00a0}".repeat(1_501));
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-trim-cap', 'conv-trim-cap', 'assistant', ?1,
                     '2026-08-01T12:02:00Z')",
            rusqlite::params![payload],
        )
        .expect("insert whitespace-prefixed turn");

        let fallback = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-trim-cap",
            None,
            None,
            None,
            None,
        )
        .expect("trim-before-cap fallback")
        .expect("persisted conversation mints a fallback");

        assert_eq!(fallback.database_status, "available");
        assert_eq!(fallback.turns.len(), 1);
        assert_eq!(fallback.turns[0].content, "kept payload");
    }

    #[test]
    fn keeps_identity_and_message_tail_on_one_sqlite_snapshot() {
        let (_temp_dir, conn, database_path) = file_backed_connection();
        create_legacy_history_tables(&conn);
        insert_conversation(
            &conn,
            "conv-snapshot",
            Some("sdk-snapshot"),
            "legacy",
            Some("pi-snapshot"),
            Some("sdk-snapshot"),
        );
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('message-before', 'conv-snapshot', 'assistant', 'before snapshot',
                     '2026-08-01T12:03:00Z')",
            [],
        )
        .expect("insert snapshot baseline");

        let writer = crate::db::open_with_pragmas(&database_path).expect("open writer");
        set_legacy_history_after_identity_hook(move || {
            writer
                .execute(
                    "UPDATE conversations
                     SET sdk_session_id = 'sdk-replaced',
                         runtime_kind = 'pi',
                         runtime_session_id = 'pi-replaced',
                         legacy_sdk_session_id = NULL
                     WHERE id = 'conv-snapshot'",
                    [],
                )
                .expect("replace conversation identity");
            writer
                .execute(
                    "DELETE FROM messages WHERE conversation_id = 'conv-snapshot'",
                    [],
                )
                .expect("delete snapshot baseline");
            writer
                .execute(
                    "INSERT INTO messages (id, conversation_id, role, content, created_at)
                     VALUES ('message-after', 'conv-snapshot', 'assistant', 'after snapshot',
                             '2026-08-01T12:04:00Z')",
                    [],
                )
                .expect("insert snapshot replacement");
        });

        let fallback = legacy_history_fallback_from_connection(
            &conn,
            &database_path,
            "conv-snapshot",
            Some("pi-snapshot"),
            Some("legacy"),
            Some("pi-snapshot"),
            Some("sdk-snapshot"),
        )
        .expect("transactional snapshot fallback")
        .expect("persisted conversation mints a fallback");

        assert_eq!(fallback.runtime_kind, "legacy");
        assert_eq!(fallback.session_id.as_deref(), Some("pi-snapshot"));
        assert_eq!(fallback.runtime_session_id.as_deref(), Some("pi-snapshot"));
        assert_eq!(
            fallback.legacy_sdk_session_id.as_deref(),
            Some("sdk-snapshot")
        );
        assert_eq!(fallback.database_status, "available");
        assert_eq!(fallback.turns.len(), 1);
        assert_eq!(fallback.turns[0].content, "before snapshot");
    }
}
