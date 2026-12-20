//! Conversation CRUD Commands
//!
//! Tauri IPC commands for conversation persistence.
//! Story 3.7: Auto-Save Message on Receive
//! Story 3.8: Atomic Write Transactions
//!
//! Frontend invocation:
//! ```ignore
//! await invoke('save_conversation_turn', { update: { conversationId, userMessage, assistantMessage } })
//! await invoke('get_or_create_conversation', { sessionType: 'daily' })
//! await invoke('delete_conversation', { conversationId })
//! ```

use crate::db::DbState;
use super::types::ConversationUpdate;
use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

// =============================================================================
// Commands
// =============================================================================

/// Save a conversation turn atomically (Story 3.8)
///
/// Saves both user and assistant messages in a single transaction,
/// updating conversation metadata atomically.
///
/// If ANY operation fails, the entire transaction is rolled back.
#[tauri::command]
pub fn save_conversation_turn(
    db: State<'_, DbState>,
    update: ConversationUpdate,
) -> Result<(), String> {
    // Validate input messages (Issue #5 and #6)
    update.user_message.validate()?;
    update.assistant_message.validate()?;

    // Sanitize error messages - don't leak database internals to frontend
    let mut conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    save_conversation_turn_with_connection(&mut conn, update)
}

pub(super) fn save_conversation_turn_with_connection(
    conn: &mut Connection,
    update: ConversationUpdate,
) -> Result<(), String> {
    // Run all operations in a single transaction
    let tx = conn
        .transaction()
        .map_err(|_| "Failed to start database operation".to_string())?;

    // 1. Ensure conversation exists (or create)
    // Runtime identity is intentionally absent. Only update_runtime_identity
    // may write the 0061 identity columns, and NOTHING updates the legacy
    // sdk_session_id (it is written once at INSERT — see below).
    let conv_exists: bool = tx
        .query_row(
            "SELECT 1 FROM conversations WHERE id = ?",
            [&update.conversation_id],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if !conv_exists {
        tx.execute(
            r#"
            INSERT INTO conversations (id, type, started_at, last_message_at, message_count)
            VALUES (?1, 'adhoc', ?2, ?2, 0)
            "#,
            rusqlite::params![&update.conversation_id, &update.user_message.created_at,],
        )
        .map_err(|_| "Failed to create conversation".to_string())?;
    }

    // 2. Check if user message already exists BEFORE upserting.
    // If it does (from a prior intermediate save), skip message_count increment.
    // Must run before INSERT OR REPLACE — within the same transaction,
    // writes are immediately visible to reads, so checking after insert
    // would always find the row we just wrote.
    let user_msg_exists: bool = tx
        .query_row(
            "SELECT 1 FROM messages WHERE id = ?",
            [&update.user_message.id],
            |_| Ok(true),
        )
        .unwrap_or(false);

    let count_increment = if user_msg_exists { 0 } else { 2 };

    // 3. Insert user message
    // Phase 4: Added activity_stream and token fields for persistence
    // Migration 0014: Added cost_usd, duration_ms, stop_reason
    tx.execute(
        r#"
        INSERT OR REPLACE INTO messages (
            id, conversation_id, role, content, tool_calls, tool_results, created_at,
            activity_stream, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens,
            cost_usd, duration_ms, stop_reason, content_blocks
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
        "#,
        rusqlite::params![
            &update.user_message.id,
            &update.conversation_id,
            &update.user_message.role,
            &update.user_message.content,
            &update.user_message.tool_calls,
            &update.user_message.tool_results,
            &update.user_message.created_at,
            &update.user_message.activity_stream,
            &update.user_message.input_tokens,
            &update.user_message.output_tokens,
            &update.user_message.cache_creation_tokens,
            &update.user_message.cache_read_tokens,
            &update.user_message.cost_usd,
            &update.user_message.duration_ms,
            &update.user_message.stop_reason,
            &update.user_message.content_blocks,
        ],
    )
    .map_err(|e| format!("Failed to save user message: {e}"))?;

    // 3. Insert assistant message
    // Phase 4: Added activity_stream and token fields for persistence
    // Migration 0014: Added cost_usd, duration_ms, stop_reason
    tx.execute(
        r#"
        INSERT OR REPLACE INTO messages (
            id, conversation_id, role, content, tool_calls, tool_results, created_at,
            activity_stream, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens,
            cost_usd, duration_ms, stop_reason, content_blocks
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
        "#,
        rusqlite::params![
            &update.assistant_message.id,
            &update.conversation_id,
            &update.assistant_message.role,
            &update.assistant_message.content,
            &update.assistant_message.tool_calls,
            &update.assistant_message.tool_results,
            &update.assistant_message.created_at,
            &update.assistant_message.activity_stream,
            &update.assistant_message.input_tokens,
            &update.assistant_message.output_tokens,
            &update.assistant_message.cache_creation_tokens,
            &update.assistant_message.cache_read_tokens,
            &update.assistant_message.cost_usd,
            &update.assistant_message.duration_ms,
            &update.assistant_message.stop_reason,
            &update.assistant_message.content_blocks,
        ],
    )
    .map_err(|e| format!("Failed to save assistant message: {e}"))?;

    // 4. Update conversation metadata and token totals. Retained
    // ConversationUpdate.session_id compatibility input is ignored.
    // count_increment was computed in step 2 (before the inserts).
    // Token totals are accumulated from each turn's usage data.
    // total_cost_usd is stored as TEXT for financial precision — accumulate via CAST.
    tx.execute(
        r#"
        UPDATE conversations
        SET last_message_at = ?2,
            message_count = message_count + ?3,
            total_input_tokens = total_input_tokens + COALESCE(?4, 0),
            total_output_tokens = total_output_tokens + COALESCE(?5, 0),
            total_cost_usd = CAST(
                CAST(COALESCE(total_cost_usd, '0') AS REAL) + COALESCE(?6, 0.0)
            AS TEXT)
        WHERE id = ?1
        "#,
        rusqlite::params![
            &update.conversation_id,
            &update.assistant_message.created_at,
            count_increment,
            &update.turn_input_tokens,
            &update.turn_output_tokens,
            &update.turn_cost_usd,
        ],
    )
    .map_err(|_| "Failed to update conversation".to_string())?;

    // Commit transaction - if this fails, all changes are rolled back
    tx.commit()
        .map_err(|_| "Failed to save conversation".to_string())?;

    if count_increment > 0 {
        println!("[conversation] New turn saved to {} (+2 messages)", update.conversation_id);
    } else {
        println!("[conversation] Re-saved turn to {} (count unchanged)", update.conversation_id);
    }

    Ok(())
}

pub(super) fn insert_new_conversation(
    conn: &Connection,
    conversation_id: &str,
    session_type: &str,
    compatibility_session_id: Option<&str>,
    project_id: &str,
    started_at: &str,
) -> Result<(), String> {
    conn.execute(
        r#"
        INSERT INTO conversations (id, sdk_session_id, type, project_id, started_at, message_count)
        VALUES (?1, ?2, ?3, ?4, ?5, 0)
        "#,
        rusqlite::params![
            conversation_id,
            compatibility_session_id,
            session_type,
            project_id,
            started_at,
        ],
    )
    .map_err(|_| "Failed to create conversation".to_string())?;
    Ok(())
}

/// Get or create a conversation based on session type
///
/// Also creates a session_index record so the conversation appears in "Recent".
#[tauri::command]
pub fn get_or_create_conversation(
    db: State<'_, DbState>,
    session_type: String,
    session_id: Option<String>,
    project_id: Option<String>,
) -> Result<String, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Generate IDs based on session type
    let now = chrono::Utc::now();
    let now_str = now.format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // TIGER-7 FIX: Use consistent ID derivation pattern matching session.rs:257
    // Pattern: session_id = "orion-{type}-{identifier}"
    //          conv_id = "conv_{type}-{identifier}" (derived by removing "orion-" prefix)
    // This ensures create_session and get_or_create_conversation produce identical IDs
    let (sess_id, display_name) = match session_type.as_str() {
        "daily" => {
            let date = now.format("%Y-%m-%d").to_string();
            (
                format!("orion-daily-{}", date),
                format!("Daily - {}", now.format("%B %d, %Y")),
            )
        }
        "project" => {
            let proj = project_id.as_deref().unwrap_or("default");
            (
                format!("orion-project-{}", proj),
                format!("Project: {}", project_id.as_deref().unwrap_or("Untitled")),
            )
        }
        "inbox" => {
            let date = now.format("%Y-%m-%d").to_string();
            (
                format!("orion-inbox-{}", date),
                "Inbox Processing".to_string(),
            )
        }
        _ => {
            let uuid = uuid::Uuid::new_v4();
            (
                format!("orion-adhoc-{}", uuid),
                format!("Chat at {}", now.format("%H:%M")),
            )
        }
    };

    // Derive conv_id from sess_id using the same pattern as session.rs:257
    // This ensures both functions produce identical conversation IDs
    let conv_id = format!("conv_{}", sess_id.replace("orion-", ""));

    // Try to get existing conversation
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM conversations WHERE id = ?",
            [&conv_id],
            |row| row.get(0),
        )
        .ok();

    if existing.is_none() {
        // Create conversation record
        insert_new_conversation(
            &conn,
            &conv_id,
            &session_type,
            session_id.as_deref(),
            project_id.as_deref().unwrap_or_default(),
            &now_str,
        )?;

        // Also create session_index record so it appears in "Recent"
        // ON CONFLICT: restore is_active so previously-archived sessions reappear in sidebar
        conn.execute(
            r#"
            INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
            VALUES (?1, ?2, ?3, ?4, ?5, 1)
            ON CONFLICT(id) DO UPDATE SET last_active = excluded.last_active, is_active = 1
            "#,
            rusqlite::params![
                &sess_id,
                &conv_id,
                &session_type,
                &display_name,
                &now_str,
            ],
        )
        .map_err(|_| "Failed to create session index".to_string())?;

        println!("[conversation] Created new conversation: {} with session: {}", conv_id, sess_id);
    } else {
        // Update last_active for existing session
        conn.execute(
            r#"
            UPDATE session_index SET last_active = ?1 WHERE conversation_id = ?2
            "#,
            rusqlite::params![&now_str, &conv_id],
        )
        .ok(); // Ignore if no rows affected (session_index might not exist)

        println!("[conversation] Using existing conversation: {}", conv_id);
    }

    Ok(conv_id)
}

// =============================================================================
// Spec 7 (B3/M4): Pi runtime identity write path (migration 0061)
// =============================================================================
//
// Spec 9 cleanup: the Epic-5/TIGER-1 `update_sdk_session_id` and
// `clear_sdk_session_id` commands were REMOVED here. `sdk_session_id` is now
// WRITE-ONCE legacy identity: `insert_new_conversation` seeds it from
// `compatibility_session_id` at row creation and nothing ever UPDATEs it
// again — no write path remains under the Pi runtime. Fresh runs stamp
// `runtime_session_id` via `update_runtime_identity` below, and the
// mid-conversation project switch goes through the single transactional
// `switch_conversation_project` command (Task 8C), which preserves
// `sdk_session_id` byte-for-byte instead of destroying it.

/// The valid `runtime_kind` classifications (mirrors the 0061 CHECK).
const RUNTIME_KINDS: &[&str] = &["unknown", "legacy", "pi"];

/// Core single-UPDATE write for the runtime identity columns — the
/// "transactional write" of adaptation 6 (one statement, all three fields).
/// Extracted from the command for unit-testability (tests.rs runs it against
/// an in-memory fixture without a Tauri runtime).
///
/// `sdk_session_id` is deliberately NOT touched (downgrade/forensic safety).
pub fn apply_runtime_identity(
    conn: &rusqlite::Connection,
    conversation_id: &str,
    runtime_kind: &str,
    runtime_session_id: Option<&str>,
    legacy_sdk_session_id: Option<&str>,
) -> Result<usize, String> {
    if !RUNTIME_KINDS.contains(&runtime_kind) {
        return Err(format!(
            "Invalid runtime_kind '{}' (expected unknown|legacy|pi)",
            runtime_kind
        ));
    }
    // Spec 7 (F2): 'legacy' is STICKY — the probe/bridge is the single
    // classifier; once a row is 'legacy', a later plain-'pi' complete must
    // never relabel it (its legacy provenance is permanent).
    conn.execute(
        "UPDATE conversations SET runtime_kind = CASE WHEN runtime_kind = 'legacy' THEN 'legacy' ELSE ?1 END, runtime_session_id = ?2, legacy_sdk_session_id = COALESCE(?3, legacy_sdk_session_id) WHERE id = ?4",
        rusqlite::params![
            runtime_kind,
            runtime_session_id,
            legacy_sdk_session_id,
            conversation_id
        ],
    )
    .map_err(|e| format!("Failed to update runtime identity: {}", e))
}

/// The runtime identity actually persisted by `update_runtime_identity` —
/// read back from the row AFTER the write. This can differ from what the
/// caller sent (the sticky-'legacy' CASE in `apply_runtime_identity` never
/// relabels a legacy row), so the frontend must mirror THIS value into the
/// in-memory session, never the event payload it stamped from (#613 review:
/// a memory/DB kind divergence fail-closes the send gate).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedRuntimeIdentity {
    pub runtime_kind: String,
    pub runtime_session_id: Option<String>,
    pub legacy_sdk_session_id: Option<String>,
}

/// Spec 7 (B3/M4): stamp the Pi runtime identity for a conversation.
///
/// Invoked by the frontend on a Pi `complete` (kind 'pi' + the event's
/// `runtimeSessionId`) and by the resume classifier with probe/bridge
/// results (kind 'pi' or 'legacy'). Claude-engine completes do NOT invoke
/// it — rows stay 'unknown' so the first-resume probe remains the single
/// classifier (adaptation 6). The unconditional 'pi' write takes effect at
/// the Spec 9 flip.
///
/// Returns the identity the row holds AFTER the write so the caller can
/// mirror the persisted truth (not its own input) into in-memory state.
#[tauri::command]
pub fn update_runtime_identity(
    db: State<'_, DbState>,
    conversation_id: String,
    runtime_kind: String,
    runtime_session_id: Option<String>,
    legacy_sdk_session_id: Option<String>,
) -> Result<PersistedRuntimeIdentity, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let rows_affected = apply_runtime_identity(
        &conn,
        &conversation_id,
        &runtime_kind,
        runtime_session_id.as_deref(),
        legacy_sdk_session_id.as_deref(),
    )?;

    if rows_affected == 0 {
        return Err(format!("Conversation not found: {}", conversation_id));
    }

    let persisted = conn
        .query_row(
            "SELECT runtime_kind, runtime_session_id, legacy_sdk_session_id FROM conversations WHERE id = ?1",
            rusqlite::params![&conversation_id],
            |row| {
                Ok(PersistedRuntimeIdentity {
                    runtime_kind: row.get(0)?,
                    runtime_session_id: row.get(1)?,
                    legacy_sdk_session_id: row.get(2)?,
                })
            },
        )
        .map_err(|e| format!("Failed to read back runtime identity: {}", e))?;

    println!(
        "[conversation] Updated runtime identity for {}: kind={} runtime_session_id={:?}",
        conversation_id, persisted.runtime_kind, persisted.runtime_session_id
    );

    Ok(persisted)
}

// =============================================================================
// Session Title Generation Feature
// =============================================================================

/// Update conversation title (for auto-generated titles)
///
/// Called after first assistant response to set a meaningful title
/// extracted from the user's first message.
///
/// ELEPHANT-2 mitigation: Only updates conversations.title, NOT session_index.display_name
/// UI priority is: title || display_name
#[tauri::command]
pub fn update_conversation_title(
    db: State<'_, DbState>,
    conversation_id: String,
    title: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let rows_affected = conn
        .execute(
            "UPDATE conversations SET title = ?1 WHERE id = ?2",
            rusqlite::params![&title, &conversation_id],
        )
        .map_err(|e| format!("Failed to update title: {}", e))?;

    if rows_affected == 0 {
        return Err(format!("Conversation not found: {}", conversation_id));
    }

    println!(
        "[conversation] Updated title for {}: \"{}\"",
        conversation_id, title
    );

    Ok(())
}

// =============================================================================
// Project Context Feature (Right Sidebar)
// =============================================================================

/// Update conversation's project association
///
/// Called when user selects a different project in the right sidebar dropdown.
/// Persists the project selection so it's restored on conversation reload.
///
/// Phase 4: Right Sidebar Project Context TDD
#[tauri::command]
pub fn update_conversation_project_id(
    db: State<'_, DbState>,
    conversation_id: String,
    project_id: Option<String>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Update conversations table (project_id and type)
    let rows_affected = conn
        .execute(
            r#"
            UPDATE conversations
            SET project_id = ?1,
                type = CASE
                    WHEN type = 'adhoc' AND ?1 IS NOT NULL THEN 'project'
                    WHEN type = 'project' AND ?1 IS NULL THEN 'adhoc'
                    ELSE type
                END
            WHERE id = ?2
            "#,
            rusqlite::params![&project_id, &conversation_id],
        )
        .map_err(|e| format!("Failed to update project ID: {}", e))?;

    if rows_affected == 0 {
        return Err(format!("Conversation not found: {}", conversation_id));
    }

    // CRITICAL: Also update session_index.type - this is what get_recent_sessions reads!
    conn.execute(
        r#"
        UPDATE session_index
        SET type = CASE
                WHEN type = 'adhoc' AND ?1 IS NOT NULL THEN 'project'
                WHEN type = 'project' AND ?1 IS NULL THEN 'adhoc'
                ELSE type
            END
        WHERE conversation_id = ?2
        "#,
        rusqlite::params![&project_id, &conversation_id],
    )
    .map_err(|e| format!("Failed to update session_index type: {}", e))?;

    let project_display = project_id
        .as_ref()
        .map(|p| p.as_str())
        .unwrap_or("cleared");

    println!(
        "[conversation] Updated project for {}: {}",
        conversation_id, project_display
    );

    Ok(())
}

// =============================================================================
// Task 0: delete_conversation Command
// =============================================================================

/// Remove the on-disk artifacts a conversation leaves behind (#613 review):
/// the Pi JSONL transcript dir, the persisted cross-engine context file, and
/// the structured continuity records. Mirrors the surface the sidecar's
/// `cleanup_conversation` helper covers — but nothing in Rust or the frontend
/// sends that stdin command (and `delete_conversation` kills the sidecar first), so
/// this Rust implementation is the LIVE deletion path. Without it, deleting
/// a conversation erased the UI while the full plaintext transcript stayed
/// on disk forever (the retired 7-day sweep was the accidental reaper).
///
/// Best-effort by design: the DB rows are already gone when this runs; a
/// failed file removal is logged, never surfaced as a delete failure.
fn cleanup_conversation_files(conversation_id: &str) {
    let Some(app_data) = crate::vault::paths::app_data_dir() else {
        eprintln!("[conversation] File cleanup skipped: app data dir unresolvable");
        return;
    };
    // Honors the same ORION_CONTINUITY_ROOT override the sidecar resolver
    // uses; defaults to {appData}/continuity.
    let continuity_root = std::env::var("ORION_CONTINUITY_ROOT")
        .ok()
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| app_data.join("continuity"));
    cleanup_conversation_files_at(&app_data, &continuity_root, conversation_id);
}

/// Path-parameterized core of `cleanup_conversation_files` (unit-testable).
pub(crate) fn cleanup_conversation_files_at(
    app_data: &std::path::Path,
    continuity_root: &std::path::Path,
    conversation_id: &str,
) {
    // Defense in depth: conversation ids are generated internally, but these
    // paths are built by joining the id — refuse anything path-like.
    if conversation_id.is_empty()
        || !conversation_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        eprintln!(
            "[conversation] Skipping file cleanup for unsafe conversation id: {:?}",
            conversation_id
        );
        return;
    }

    let remove_dir = |path: std::path::PathBuf| {
        if path.is_dir() {
            if let Err(e) = std::fs::remove_dir_all(&path) {
                eprintln!(
                    "[conversation] Failed to remove {} (non-fatal): {}",
                    path.display(),
                    e
                );
            }
        }
    };
    let remove_file = |path: std::path::PathBuf| {
        if path.is_file() {
            if let Err(e) = std::fs::remove_file(&path) {
                eprintln!(
                    "[conversation] Failed to remove {} (non-fatal): {}",
                    path.display(),
                    e
                );
            }
        }
    };

    // 1. The model's memory: pi-sessions/{conv}/ (JSONL transcripts).
    remove_dir(app_data.join("pi-sessions").join(conversation_id));

    // 2. The persisted cross-engine context: context/{conv}.json
    //    (query/conversation-context.mjs disk cache).
    remove_file(
        app_data
            .join("context")
            .join(format!("{conversation_id}.json")),
    );

    // 3. Structured continuity records (continuity/store.mjs layout:
    //    conversations/{conv}.json, subagents/{conv}/, tmp/{conv}.*.json and
    //    tmp/sub-{conv}-*.json).
    remove_file(
        continuity_root
            .join("conversations")
            .join(format!("{conversation_id}.json")),
    );
    remove_dir(continuity_root.join("subagents").join(conversation_id));
    let tmp_dir = continuity_root.join("tmp");
    if let Ok(entries) = std::fs::read_dir(&tmp_dir) {
        let direct_prefix = format!("{conversation_id}.");
        let subagent_prefix = format!("sub-{conversation_id}-");
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.starts_with(&direct_prefix) || name.starts_with(&subagent_prefix) {
                if let Err(e) = std::fs::remove_file(entry.path()) {
                    eprintln!(
                        "[conversation] Failed to remove {} (non-fatal): {}",
                        entry.path().display(),
                        e
                    );
                }
            }
        }
    }

    println!(
        "[conversation] Removed on-disk artifacts for deleted conversation: {}",
        conversation_id
    );
}

/// Delete a conversation and all its messages.
///
/// This command is idempotent - it returns success even if the
/// conversation doesn't exist. Messages are deleted first to
/// respect the foreign key constraint.
///
/// TIGER-6 FIX: Also kills the conversation's sidecar if running.
#[tauri::command]
pub async fn delete_conversation(
    db: State<'_, DbState>,
    app_state: State<'_, crate::state::AppState>,
    conversation_id: String,
) -> Result<(), String> {
    // Step 1: Kill sidecar if running (TIGER-6 fix)
    // This is idempotent - does nothing if no sidecar exists
    app_state.sidecar_registry.kill(&conversation_id).await;
    println!(
        "[conversation] Killed sidecar for conversation (if any): {}",
        conversation_id
    );

    // Step 2: Delete from database
    let mut conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Use a transaction to ensure atomicity (auto-rollback on drop)
    let tx = conn
        .transaction()
        .map_err(|_| "Failed to start database operation".to_string())?;

    // Delete messages first (FK constraint)
    tx.execute(
        "DELETE FROM messages WHERE conversation_id = ?1",
        rusqlite::params![&conversation_id],
    )
    .map_err(|e| format!("Failed to delete messages: {}", e))?;

    // Delete conversation
    tx.execute(
        "DELETE FROM conversations WHERE id = ?1",
        rusqlite::params![&conversation_id],
    )
    .map_err(|e| format!("Failed to delete conversation: {}", e))?;

    // BUGFIX: Also delete from session_index (was missing -- left orphan rows)
    tx.execute(
        "DELETE FROM session_index WHERE conversation_id = ?1",
        rusqlite::params![&conversation_id],
    )
    .map_err(|e| format!("Failed to delete session index: {}", e))?;

    // Commit transaction - if this fails, all changes are rolled back
    tx.commit()
        .map_err(|_| "Failed to delete conversation".to_string())?;

    println!("[conversation] Deleted conversation: {}", conversation_id);

    // Step 3 (#613 review): remove the on-disk artifacts — the JSONL
    // transcript is the model's memory and MUST NOT survive a user-initiated
    // delete (privacy). Runs after the DB commit so a file-removal failure
    // can only orphan files, never leave a UI row pointing at a deleted
    // transcript. The sidecar was killed in Step 1, so nothing is writing.
    drop(conn);
    cleanup_conversation_files(&conversation_id);

    Ok(())
}
