//! Session Commands
//!
//! Tauri IPC commands for session management UI.
//! Story 3.9: Load Conversation on App Launch
//! Story 3.10: Session Selector UI
//! Story 3.15: Session Metadata Display
//!
//! Uses JOIN query to merge data from `session_index` and `conversations` tables.

use crate::db::DbState;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use tauri::State;

// =============================================================================
// Types (aligned with frontend SessionMetadata)
// =============================================================================

/// Session metadata for UI display
/// Combines data from both `session_index` and `conversations` tables
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMetadata {
    pub id: String,
    /// TIGER-3 FIX (Phase 6.5): conversation_id for active request lookup in sidebar
    pub conversation_id: String,
    pub display_name: String,
    /// Auto-generated title from first user message (Session Title Generation feature)
    /// UI priority: title || display_name
    pub title: Option<String>,
    #[serde(rename = "type")]
    pub session_type: String,
    pub last_active: String,
    pub message_count: i32,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    #[serde(default)]
    pub is_corrupted: bool,
    /// E-D: ISO timestamp for duration derivation (from conversations.started_at)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    /// Session tags for filtering (comma-separated key:value pairs)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<String>,
}

/// Result of create_session — returns both IDs so callers
/// don't need to derive conversationId from sessionId via string manipulation.
/// C-3 tech debt fix.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSessionResult {
    pub session_id: String,
    pub conversation_id: String,
}

/// Full session with messages for loading
/// TIGER-4: Added conversation_id for frontend message routing
/// Phase 4: Added token totals for analytics display
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionWithMessages {
    #[serde(flatten)]
    pub metadata: SessionMetadata,
    pub sdk_session_id: Option<String>,
    /// Spec 7 (B3, migration 0061): Pi runtime session identity for the
    /// resume classifier (probe/bridge inputs).
    pub runtime_session_id: Option<String>,
    pub runtime_kind: Option<String>,
    pub legacy_sdk_session_id: Option<String>,
    pub conversation_id: String,
    pub messages: Vec<StoredMessage>,
    /// Whether more messages exist beyond what was loaded (pagination)
    pub has_more_messages: bool,
    /// Phase 4: Conversation-level token totals
    pub total_input_tokens: Option<i64>,
    pub total_output_tokens: Option<i64>,
    pub total_cost_usd: Option<String>,
}

/// Message from database
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: String,
    pub tool_calls: Option<String>,
    pub tool_results: Option<String>,
    /// Activity stream (Phase 4): JSON-serialized ActivityItem[] for timeline persistence
    pub activity_stream: Option<String>,
    /// Token usage (Phase 4): Granular token counts for analytics
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub cache_creation_tokens: Option<i64>,
    pub cache_read_tokens: Option<i64>,
    /// Content blocks (Migration 0017): JSON-serialized ContentBlockParam[] for multimodal messages
    pub content_blocks: Option<String>,
}

// =============================================================================
// Commands
// =============================================================================

/// Get recent sessions for sidebar display (Story 3.10)
///
/// Joins session_index and conversations tables to get messageCount.
/// Returns sessions ordered by last_active DESC.
#[tauri::command]
pub fn get_recent_sessions(
    db: State<'_, DbState>,
    limit: i32,
) -> Result<Vec<SessionMetadata>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT
                si.id,
                si.conversation_id,
                si.display_name,
                c.title,
                si.type,
                si.last_active,
                COALESCE(c.message_count, 0) as message_count,
                c.project_id,
                COALESCE(si.tags, '') as tags
            FROM session_index si
            INNER JOIN conversations c ON c.id = si.conversation_id
            WHERE si.is_active = 1 AND si.is_archived = 0
            ORDER BY si.last_active DESC
            LIMIT ?
            "#,
        )
        .map_err(|e| format!("Query preparation failed: {}", e))?;

    let sessions = stmt
        .query_map([limit], |row| {
            let tags_str: String = row.get::<_, String>(8).unwrap_or_default();
            Ok(SessionMetadata {
                id: row.get(0)?,
                conversation_id: row.get(1)?,  // TIGER-3 FIX: Include for running indicator
                display_name: row.get(2)?,
                title: row.get(3)?,  // Session Title Generation feature
                session_type: row.get(4)?,
                last_active: row.get(5)?,
                message_count: row.get(6)?,
                project_id: row.get(7)?,
                project_name: None, // DEFERRED(Epic-A3): Join with projects table when project queries are implemented
                is_corrupted: false,
                started_at: None,
                tags: if tags_str.is_empty() { None } else { Some(tags_str) },
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(session) => Some(session),
            Err(e) => {
                eprintln!("[session] Row parse error in get_recent_sessions: {}", e);
                None
            }
        })
        .collect();

    Ok(sessions)
}

/// Load a session with all its messages (Story 3.9)
///
/// Returns session metadata plus all messages for display.
#[tauri::command]
pub fn load_session(
    db: State<'_, DbState>,
    session_id: String,
) -> Result<SessionWithMessages, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Get session metadata with message count, conversation_id, and token totals in single query
    // Phase 4: Added token totals for analytics display
    let (
        meta,
        sdk_session_id,
        runtime_session_id,
        runtime_kind,
        legacy_sdk_session_id,
        conversation_id,
        total_input_tokens,
        total_output_tokens,
        total_cost_usd,
    ): (
        SessionMetadata,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        Option<i64>,
        Option<i64>,
        Option<String>,
    ) = conn
        .query_row(
            r#"
            SELECT
                si.id,
                si.conversation_id,
                si.display_name,
                c.title,
                si.type,
                si.last_active,
                COALESCE(c.message_count, 0) as message_count,
                c.project_id,
                c.sdk_session_id,
                c.total_input_tokens,
                c.total_output_tokens,
                c.total_cost_usd,
                COALESCE(si.tags, '') as tags,
                c.runtime_session_id,
                c.runtime_kind,
                c.legacy_sdk_session_id
            FROM session_index si
            INNER JOIN conversations c ON c.id = si.conversation_id
            WHERE si.id = ?
            "#,
            [&session_id],
            |row| {
                let conv_id: String = row.get(1)?;
                let tags_str: String = row.get::<_, String>(12).unwrap_or_default();
                Ok((
                    SessionMetadata {
                        id: row.get(0)?,
                        conversation_id: conv_id.clone(),  // TIGER-3 FIX: Include in metadata
                        display_name: row.get(2)?,
                        title: row.get(3)?,  // Session Title Generation feature
                        session_type: row.get(4)?,
                        last_active: row.get(5)?,
                        message_count: row.get(6)?,
                        project_id: row.get(7)?,
                        project_name: None,
                        is_corrupted: false,
                        started_at: None,
                        tags: if tags_str.is_empty() { None } else { Some(tags_str) },
                    },
                    row.get::<_, Option<String>>(8)?,  // sdk_session_id
                    row.get::<_, Option<String>>(13)?, // runtime_session_id (0061)
                    row.get::<_, Option<String>>(14)?, // runtime_kind (0061)
                    row.get::<_, Option<String>>(15)?, // legacy_sdk_session_id (0061)
                    conv_id,                            // conversation_id for messages query
                    row.get::<_, Option<i64>>(9)?,     // total_input_tokens
                    row.get::<_, Option<i64>>(10)?,    // total_output_tokens
                    row.get::<_, Option<String>>(11)?, // total_cost_usd
                ))
            },
        )
        .map_err(|_| format!("Session not found: {}", session_id))?;

    // Get most recent 50 messages (newest first), then reverse for chronological display.
    // Prevents O(all messages) transfer across the Tauri bridge on startup.
    let mut msg_stmt = conn
        .prepare(
            r#"
            SELECT * FROM (
                SELECT
                    id, role, content, created_at, tool_calls, tool_results,
                    activity_stream, input_tokens, output_tokens,
                    cache_creation_tokens, cache_read_tokens, content_blocks
                FROM messages
                WHERE conversation_id = ?
                ORDER BY created_at DESC
                LIMIT 50
            ) ORDER BY created_at ASC
            "#,
        )
        .map_err(|e| format!("Message query failed: {}", e))?;

    let messages: Vec<StoredMessage> = msg_stmt
        .query_map([&conversation_id], |row| {
            Ok(StoredMessage {
                id: row.get(0)?,
                role: row.get(1)?,
                content: row.get(2)?,
                created_at: row.get(3)?,
                tool_calls: row.get(4)?,
                tool_results: row.get(5)?,
                // Phase 4: Activity stream and token fields
                activity_stream: row.get(6)?,
                input_tokens: row.get(7)?,
                output_tokens: row.get(8)?,
                cache_creation_tokens: row.get(9)?,
                cache_read_tokens: row.get(10)?,
                // Migration 0017: Content blocks for multimodal messages
                content_blocks: row.get(11)?,
            })
        })
        .map_err(|e| format!("Message fetch failed: {}", e))?
        .filter_map(|r| match r {
            Ok(msg) => Some(msg),
            Err(e) => {
                eprintln!("[session] Row parse error in load_session messages: {}", e);
                None
            }
        })
        .collect();

    // TIGER-4: Include conversation_id for frontend message routing
    // Phase 4: Include token totals for analytics display
    let has_more = messages.len() >= 50;
    Ok(SessionWithMessages {
        metadata: meta,
        sdk_session_id,
        runtime_session_id,
        runtime_kind,
        legacy_sdk_session_id,
        conversation_id,
        messages,
        has_more_messages: has_more,
        total_input_tokens,
        total_output_tokens,
        total_cost_usd,
    })
}

/// Load older messages for pagination (before a given timestamp).
/// Returns messages in chronological order (oldest first within the page).
#[tauri::command]
pub fn load_older_messages(
    db: State<'_, DbState>,
    conversation_id: String,
    before_date: String,
    limit: i32,
) -> Result<Vec<StoredMessage>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT * FROM (
                SELECT
                    id, role, content, created_at, tool_calls, tool_results,
                    activity_stream, input_tokens, output_tokens,
                    cache_creation_tokens, cache_read_tokens, content_blocks
                FROM messages
                WHERE conversation_id = ? AND created_at < ?
                ORDER BY created_at DESC
                LIMIT ?
            ) ORDER BY created_at ASC
            "#,
        )
        .map_err(|e| format!("Query failed: {}", e))?;

    let messages: Vec<StoredMessage> = stmt
        .query_map(rusqlite::params![&conversation_id, &before_date, limit], |row| {
            Ok(StoredMessage {
                id: row.get(0)?,
                role: row.get(1)?,
                content: row.get(2)?,
                created_at: row.get(3)?,
                tool_calls: row.get(4)?,
                tool_results: row.get(5)?,
                activity_stream: row.get(6)?,
                input_tokens: row.get(7)?,
                output_tokens: row.get(8)?,
                cache_creation_tokens: row.get(9)?,
                cache_read_tokens: row.get(10)?,
                content_blocks: row.get(11)?,
            })
        })
        .map_err(|e| format!("Message fetch failed: {}", e))?
        .filter_map(|r| match r {
            Ok(msg) => Some(msg),
            Err(e) => {
                eprintln!("[session] Row parse error in load_older_messages: {}", e);
                None
            }
        })
        .collect();

    Ok(messages)
}

/// Create a new session (Story 3.10 - New Session button)
///
/// Creates both a session_index record and a linked conversation.
#[tauri::command]
pub fn create_session(
    db: State<'_, DbState>,
    session_type: String,
    project_id: Option<String>,
) -> Result<CreateSessionResult, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let now = chrono::Utc::now();
    let now_str = now.format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Generate session ID based on type
    let session_id = match session_type.as_str() {
        "daily" => format!("orion-daily-{}", now.format("%Y-%m-%d")),
        "project" => format!(
            "orion-project-{}",
            project_id.as_deref().unwrap_or("default")
        ),
        "inbox" => format!("orion-inbox-{}", now.format("%Y-%m-%d")),
        _ => format!("orion-adhoc-{}", uuid::Uuid::new_v4()),
    };

    // Generate display name
    let display_name = match session_type.as_str() {
        "daily" => format!("Daily - {}", now.format("%B %d, %Y")),
        "project" => format!("Project: {}", project_id.as_deref().unwrap_or("Untitled")),
        "inbox" => "Inbox Processing".to_string(),
        _ => format!("Session at {}", now.format("%H:%M")),
    };

    // Generate conversation ID
    let conv_id = format!("conv_{}", session_id.replace("orion-", ""));

    // Use transaction for atomicity
    let tx = conn.unchecked_transaction()
        .map_err(|e| format!("Transaction start failed: {}", e))?;

    // Insert conversation first (parent)
    tx.execute(
        r#"
        INSERT INTO conversations (id, type, started_at, message_count, project_id)
        VALUES (?1, ?2, ?3, 0, ?4)
        ON CONFLICT(id) DO NOTHING
        "#,
        rusqlite::params![&conv_id, &session_type, &now_str, &project_id],
    )
    .map_err(|e| format!("Failed to create conversation: {}", e))?;

    // Insert session_index (child with FK to conversations)
    // ON CONFLICT: restore is_active so previously-archived project sessions reappear in sidebar
    tx.execute(
        r#"
        INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
        VALUES (?1, ?2, ?3, ?4, ?5, 1)
        ON CONFLICT(id) DO UPDATE SET last_active = excluded.last_active, is_active = 1
        "#,
        rusqlite::params![
            &session_id,
            &conv_id,
            &session_type,
            &display_name,
            &now_str,
        ],
    )
    .map_err(|e| format!("Failed to create session index: {}", e))?;

    tx.commit()
        .map_err(|e| format!("Transaction commit failed: {}", e))?;

    println!(
        "[session] Created session {} with conversation {}",
        session_id, conv_id
    );

    Ok(CreateSessionResult {
        session_id,
        conversation_id: conv_id,
    })
}

/// Idempotent atomic dual-table insert for sessions with caller-provided IDs.
///
/// Used by the launchpad ephemeral-session promotion path (ISS-20260424-001 TASK-002).
/// The frontend synthesizes UUIDs up-front so the StreamingSession actor can use
/// them before any DB write happens. On the first successful delta, this command
/// is called to persist both tables atomically. On launchpad error with zero
/// messages, this command is never called — so no ghost rows land.
///
/// Semantics:
///   conversations:  INSERT ... ON CONFLICT (id) DO NOTHING
///                   (save_conversation_turn may have already auto-inserted a row
///                   with type='adhoc'; we don't overwrite it, since by then
///                   the session is already linked via session_index.)
///   session_index:  INSERT ... ON CONFLICT (id) DO UPDATE SET
///                     is_active = 1, last_active = excluded.last_active
///
/// Idempotency: calling this twice with the same IDs is safe — first call inserts,
/// second call is a no-op for conversations and an UPDATE for session_index.
///
/// Refs: docs/architecture/orion-session-tables.md (dual-table invariant).
#[tauri::command]
pub fn ensure_session_row(
    db: State<'_, DbState>,
    session_id: String,
    conversation_id: String,
    session_type: String,
    display_name: String,
    project_id: Option<String>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let now = chrono::Utc::now();
    let now_str = now.format("%Y-%m-%dT%H:%M:%SZ").to_string();

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Transaction start failed: {}", e))?;

    // Insert conversation first (parent). DO NOTHING on conflict — save_conversation_turn
    // may have auto-created the row on first save; we must not overwrite its values.
    tx.execute(
        r#"
        INSERT INTO conversations (id, type, started_at, message_count, project_id)
        VALUES (?1, ?2, ?3, 0, ?4)
        ON CONFLICT(id) DO NOTHING
        "#,
        rusqlite::params![&conversation_id, &session_type, &now_str, &project_id],
    )
    .map_err(|e| format!("Failed to ensure conversation row: {}", e))?;

    // Insert session_index (child with FK to conversations).
    // ON CONFLICT: restore is_active + bump last_active so a repeat call behaves as an upsert.
    tx.execute(
        r#"
        INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
        VALUES (?1, ?2, ?3, ?4, ?5, 1)
        ON CONFLICT(id) DO UPDATE SET
            last_active = excluded.last_active,
            is_active = 1
        "#,
        rusqlite::params![
            &session_id,
            &conversation_id,
            &session_type,
            &display_name,
            &now_str,
        ],
    )
    .map_err(|e| format!("Failed to ensure session_index row: {}", e))?;

    tx.commit()
        .map_err(|e| format!("Transaction commit failed: {}", e))?;

    println!(
        "[session] ensure_session_row: {} / {} (type={})",
        session_id, conversation_id, session_type
    );

    Ok(())
}

/// Best-effort idempotent cleanup of a zero-message session pair.
///
/// ISS-20260424-001 TASK-002 follow-up. Closes the residual leak between
/// `ensure_session_row` (success) and `promoteEphemeral` (unlikely but possible
/// store-update failure). If that window ever leaves a row with
/// `message_count == 0`, `onError` on the frontend calls this to cleanly
/// remove it so the sidebar invariant (no zero-message sessions) holds even
/// under the rarest failure mode.
///
/// Safety: **refuses to delete if `message_count > 0`** so a real session
/// (even with a single saved turn) is never removed by a racing cleanup call.
/// Returns Ok(()) in all non-error cases — missing rows, non-empty rows, and
/// successful deletes are all treated as success (idempotent).
///
/// Semantics:
///   - Look up conversations.message_count by `conversation_id`.
///   - If row missing, return Ok (nothing to clean).
///   - If `message_count > 0`, return Ok without deleting (safety gate).
///   - Otherwise DELETE FROM session_index WHERE id = ? AND
///     DELETE FROM conversations WHERE id = ? inside one transaction.
///
/// Refs: `docs/architecture/orion-session-tables.md` (dual-table invariant).
#[tauri::command]
pub fn delete_empty_session_row(
    db: State<'_, DbState>,
    session_id: String,
    conversation_id: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Read message_count first. If the conversation row is missing OR has
    // any messages, we must not delete.
    let count_opt: Option<i64> = conn
        .query_row(
            "SELECT message_count FROM conversations WHERE id = ?1",
            rusqlite::params![&conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("Failed to read message_count: {}", e))?;

    match count_opt {
        None => {
            // No conversation row — nothing to clean. Session_index should
            // also be absent (FK); best-effort delete just in case of drift.
            let _ = conn.execute(
                "DELETE FROM session_index WHERE id = ?1 AND conversation_id = ?2",
                rusqlite::params![&session_id, &conversation_id],
            );
            Ok(())
        }
        Some(n) if n > 0 => {
            // Safety gate — never delete a session that actually holds turns.
            println!(
                "[session] delete_empty_session_row: refusing to delete {} (message_count={})",
                conversation_id, n
            );
            Ok(())
        }
        Some(_) => {
            let tx = conn
                .unchecked_transaction()
                .map_err(|e| format!("Transaction start failed: {}", e))?;

            tx.execute(
                "DELETE FROM session_index WHERE id = ?1 AND conversation_id = ?2",
                rusqlite::params![&session_id, &conversation_id],
            )
            .map_err(|e| format!("Failed to delete session_index row: {}", e))?;

            tx.execute(
                "DELETE FROM conversations WHERE id = ?1 AND message_count = 0",
                rusqlite::params![&conversation_id],
            )
            .map_err(|e| format!("Failed to delete conversations row: {}", e))?;

            tx.commit()
                .map_err(|e| format!("Transaction commit failed: {}", e))?;

            println!(
                "[session] delete_empty_session_row: cleaned {} / {}",
                session_id, conversation_id
            );
            Ok(())
        }
    }
}

/// Create a session programmatically (IMPL-008 — Command Center session tools).
///
/// Mirrors `create_session` but accepts an explicit `agent_id`, `prompt`, and
/// `created_by` provenance flag. Intended for the (forthcoming, IMPL-009)
/// `spawn_session` MCP tool so Orion (the top-level chat) can spawn child
/// sessions on the user's behalf.
///
/// # Provenance
///
/// `created_by` is a free-form string but in v1 MUST equal `"orion"`. Any other
/// value is logged loudly as a defense-in-depth signal — the tool-gating in
/// `handler.mjs` already restricts the spawn_session tool to the top-level
/// Orion session, but this assert-and-log catches accidental misuse from new
/// internal call sites.
///
/// # Atomicity
///
/// Inserts into `conversations` THEN `session_index` inside a transaction —
/// matches the `create_session` pattern exactly so the DB invariant
/// (`session_index.conversation_id` must FK-resolve) holds.
///
/// # Returns
///
/// `{sessionId, conversationId}` — same shape as `create_session` so callers
/// (and the eventual MCP tool wrapper) don't need to derive one from the
/// other via string manipulation.
///
/// # Note on `prompt`
///
/// The `prompt` parameter is accepted here for API parity with the eventual
/// `spawn_session` tool surface — it is NOT inserted into the DB by this
/// command. The caller (IMPL-009 spawn_session tool) is responsible for
/// dispatching the prompt to the new session via the streaming pipeline
/// after the session row is created.
#[tauri::command]
pub fn create_session_programmatically(
    db: State<'_, DbState>,
    agent_id: String,
    prompt: String,
    project_id: Option<String>,
    display_name: Option<String>,
    created_by: String,
) -> Result<CreateSessionResult, String> {
    // Defense-in-depth: provenance check.
    // v1 contract: only "orion" (the top-level assistant) may programmatically
    // create sessions. Anything else gets logged loudly so accidental misuse
    // from a new internal call site shows up in the sidecar log immediately.
    if created_by != "orion" {
        eprintln!(
            "[session][SECURITY] create_session_programmatically called with created_by={:?} (expected \"orion\"); agent_id={:?}",
            created_by, agent_id
        );
    }

    // Mirror the `prompt` arrival at this layer — it isn't persisted here, but
    // logging the length helps diagnose downstream dispatch issues if the
    // caller forgets to forward it to the streaming pipeline.
    println!(
        "[session] create_session_programmatically: agent={} created_by={} prompt_len={} project_id={:?}",
        agent_id, created_by, prompt.len(), project_id
    );

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let now = chrono::Utc::now();
    let now_str = now.format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Generate session ID. Programmatically-created sessions use the
    // `orion-spawn-` prefix so they're trivially distinguishable from
    // `orion-adhoc-`, `orion-daily-`, etc. in `session_index`.
    let session_id = format!("orion-spawn-{}", uuid::Uuid::new_v4());

    // Generate display name: caller-provided wins; otherwise derive a
    // sensible default that mentions the agent.
    let resolved_display_name = display_name.unwrap_or_else(|| {
        format!("{} • {}", agent_id, now.format("%H:%M"))
    });

    // Generate conversation ID. Same shape as `create_session` (strip the
    // `orion-` prefix to keep IDs short).
    let conv_id = format!("conv_{}", session_id.replace("orion-", ""));

    // Session type for both tables. `agent` differentiates spawned sessions
    // from `chat` (top-level), `project`, `daily`, etc.
    let session_type = "agent".to_string();

    // Use transaction for atomicity (matches create_session)
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Transaction start failed: {}", e))?;

    // Insert conversation first (parent)
    tx.execute(
        r#"
        INSERT INTO conversations (id, type, started_at, message_count, project_id)
        VALUES (?1, ?2, ?3, 0, ?4)
        ON CONFLICT(id) DO NOTHING
        "#,
        rusqlite::params![&conv_id, &session_type, &now_str, &project_id],
    )
    .map_err(|e| format!("Failed to create conversation: {}", e))?;

    // Insert session_index (child with FK to conversations)
    tx.execute(
        r#"
        INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
        VALUES (?1, ?2, ?3, ?4, ?5, 1)
        ON CONFLICT(id) DO UPDATE SET last_active = excluded.last_active, is_active = 1
        "#,
        rusqlite::params![
            &session_id,
            &conv_id,
            &session_type,
            &resolved_display_name,
            &now_str,
        ],
    )
    .map_err(|e| format!("Failed to create session index: {}", e))?;

    tx.commit()
        .map_err(|e| format!("Transaction commit failed: {}", e))?;

    println!(
        "[session] Programmatically created session {} (agent={}, by={}) with conversation {}",
        session_id, agent_id, created_by, conv_id
    );

    Ok(CreateSessionResult {
        session_id,
        conversation_id: conv_id,
    })
}

// =============================================================================
// Daily Session Auto-Resume (Epic 5, TIGER-4)
// =============================================================================

/// Get today's daily session if it exists
///
/// Returns the session ID for today's daily, or None if not found.
/// Used for auto-resume on app launch.
#[tauri::command]
pub fn get_todays_daily_session(
    db: State<'_, DbState>,
) -> Result<Option<String>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let daily_id = format!("orion-daily-{}", today);

    let result: Option<String> = conn
        .query_row(
            "SELECT id FROM session_index WHERE id = ? AND is_active = 1",
            [&daily_id],
            |row| row.get(0),
        )
        .ok();

    if result.is_some() {
        println!("[session] Found today's daily session: {}", daily_id);
    }

    Ok(result)
}

// =============================================================================
// Project Session Queries (Phases 3+4)
// =============================================================================

/// Phase 3: Get sessions filtered by project ID
///
/// Returns sessions for a specific project, ordered by last_active DESC.
/// Used for project-specific session lists in the sidebar.
#[tauri::command]
pub fn get_sessions_by_project(
    db: State<'_, DbState>,
    project_id: String,
    limit: i32,
    offset: Option<i32>,
) -> Result<Vec<SessionMetadata>, String> {
    let effective_offset = offset.unwrap_or(0);
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT
                si.id,
                si.conversation_id,
                si.display_name,
                c.title,
                si.type,
                si.last_active,
                COALESCE(c.message_count, 0) as message_count,
                c.project_id,
                c.started_at,
                COALESCE(si.tags, '') as tags
            FROM session_index si
            INNER JOIN conversations c ON c.id = si.conversation_id
            WHERE c.project_id = ? AND si.is_active = 1 AND si.is_archived = 0
            ORDER BY si.last_active DESC
            LIMIT ?
            OFFSET ?
            "#,
        )
        .map_err(|e| format!("Query preparation failed: {}", e))?;

    let sessions = stmt
        .query_map(
            [&project_id as &dyn rusqlite::ToSql, &limit as &dyn rusqlite::ToSql, &effective_offset as &dyn rusqlite::ToSql],
            |row| {
            let tags_str: String = row.get::<_, String>(9).unwrap_or_default();
            Ok(SessionMetadata {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                display_name: row.get(2)?,
                title: row.get(3)?,
                session_type: row.get(4)?,
                last_active: row.get(5)?,
                message_count: row.get(6)?,
                project_id: row.get(7)?,
                project_name: None,
                is_corrupted: false,
                started_at: row.get(8)?,
                tags: if tags_str.is_empty() { None } else { Some(tags_str) },
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(session) => Some(session),
            Err(e) => {
                eprintln!("[session] Row parse error in get_sessions_by_project: {}", e);
                None
            }
        })
        .collect();

    Ok(sessions)
}

/// Phase 4: Session counts grouped by project
///
/// Response type for get_project_session_counts
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSessionCount {
    pub project_id: String,
    pub session_count: i32,
}

/// Phase 4: Get session counts per project
///
/// Returns counts for sidebar project list display.
/// Only includes projects that have active sessions.
#[tauri::command]
pub fn get_project_session_counts(
    db: State<'_, DbState>,
) -> Result<Vec<ProjectSessionCount>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT c.project_id, COUNT(*) as session_count
            FROM conversations c
            INNER JOIN session_index si ON si.conversation_id = c.id
            WHERE c.project_id IS NOT NULL
              AND c.project_id != ''
              AND si.is_active = 1
              AND si.is_archived = 0
            GROUP BY c.project_id
            ORDER BY session_count DESC
            "#,
        )
        .map_err(|e| format!("Query preparation failed: {}", e))?;

    let counts = stmt
        .query_map([], |row| {
            Ok(ProjectSessionCount {
                project_id: row.get(0)?,
                session_count: row.get(1)?,
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(count) => Some(count),
            Err(e) => {
                eprintln!("[session] Row parse error in get_project_session_counts: {}", e);
                None
            }
        })
        .collect();

    Ok(counts)
}

/// Rename a session -- updates BOTH tables (dual-table rule)
///
/// Updates session_index.display_name AND conversations.title
/// so the rename persists across restarts.
#[tauri::command]
pub fn rename_session(
    db: State<'_, DbState>,
    conversation_id: String,
    new_title: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Update conversations.title
    conn.execute(
        "UPDATE conversations SET title = ?1 WHERE id = ?2",
        rusqlite::params![&new_title, &conversation_id],
    )
    .map_err(|e| format!("Failed to update conversation title: {}", e))?;

    // Update session_index.display_name (dual-table rule)
    conn.execute(
        "UPDATE session_index SET display_name = ?1 WHERE conversation_id = ?2",
        rusqlite::params![&new_title, &conversation_id],
    )
    .map_err(|e| format!("Failed to update session display name: {}", e))?;

    println!(
        "[session] Renamed session {}: \"{}\"",
        conversation_id, new_title
    );
    Ok(())
}

/// Tag a session with metadata labels
///
/// Tags are stored as comma-separated key:value pairs (e.g., "project:orion,type:daily").
/// Replaces existing tags entirely.
#[tauri::command]
pub fn tag_session(
    db: State<'_, DbState>,
    conversation_id: String,
    tags: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let rows = conn
        .execute(
            "UPDATE session_index SET tags = ?1 WHERE conversation_id = ?2",
            rusqlite::params![&tags, &conversation_id],
        )
        .map_err(|e| format!("Failed to tag session: {}", e))?;

    if rows == 0 {
        return Err(format!("Session not found: {}", conversation_id));
    }

    println!("[session] Tagged session {}: \"{}\"", conversation_id, tags);
    Ok(())
}

/// Update the context summary for a session (used by PostCompact hook)
///
/// Stores the compactor's own summary for future session restoration.
#[tauri::command]
pub fn update_context_summary(
    db: State<'_, DbState>,
    conversation_id: String,
    summary: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let rows = conn
        .execute(
            "UPDATE conversations SET context_summary = ?1 WHERE id = ?2",
            rusqlite::params![&summary, &conversation_id],
        )
        .map_err(|e| format!("Failed to update context summary: {}", e))?;

    if rows == 0 {
        return Err(format!("Conversation not found: {}", conversation_id));
    }

    println!("[session] Updated context summary for {}", conversation_id);
    Ok(())
}

/// Resume a session by its R3 transaction_id (IMPL-014)
///
/// Looks up `session_index.transaction_id` (indexed; fast lookup).
/// Returns `Ok(None)` if no session has that txnId — never errors on miss.
///
/// The frontend `resumeByTransactionId()` (IMPL-013) calls this command and
/// expects a nullable `ConversationSummary`-shaped payload in camelCase.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub conversation_id: String,
    pub session_id: String,
    #[serde(rename = "type")]
    pub session_type: String,
    pub display_name: String,
    pub last_active: String,
    pub transaction_id: Option<String>,
    pub parent_session_id: Option<String>,
}

#[tauri::command]
pub fn resume_by_transaction_id(
    db: State<'_, DbState>,
    txn_id: String,
) -> Result<Option<ConversationSummary>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "DB unavailable".to_string())?;

    let result = conn.query_row(
        r#"
        SELECT si.conversation_id, si.id AS session_id, si.type, si.display_name,
               si.last_active, si.transaction_id, si.parent_session_id
        FROM session_index si
        WHERE si.transaction_id = ?1
        LIMIT 1
        "#,
        rusqlite::params![&txn_id],
        |row| {
            Ok(ConversationSummary {
                conversation_id: row.get(0)?,
                session_id: row.get(1)?,
                session_type: row.get(2)?,
                display_name: row.get(3)?,
                last_active: row.get(4)?,
                transaction_id: row.get(5)?,
                parent_session_id: row.get(6)?,
            })
        },
    );

    match result {
        Ok(conv) => Ok(Some(conv)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(format!("Query failed: {}", e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // =============================================================================
    // Type Serialization Tests (3.15-UNIT-001 through 003)
    // =============================================================================

    #[test]
    fn test_session_metadata_serializes_to_camel_case() {
        // 3.15-UNIT-001: SessionMetadata must serialize with camelCase
        let meta = SessionMetadata {
            id: "sess_123".to_string(),
            conversation_id: "conv_sess_123".to_string(),  // TIGER-3 FIX
            display_name: "Daily - January 27, 2026".to_string(),
            title: None,  // Session Title Generation feature
            session_type: "daily".to_string(),
            last_active: "2026-01-27T10:00:00Z".to_string(),
            message_count: 5,
            project_id: None,
            project_name: None,
            is_corrupted: false,
            started_at: None,
            tags: None,
        };

        let json = serde_json::to_string(&meta).unwrap();

        // Must use camelCase
        assert!(json.contains("displayName"), "expected displayName in JSON");
        assert!(json.contains("messageCount"), "expected messageCount in JSON");
        assert!(json.contains("lastActive"), "expected lastActive in JSON");
        assert!(json.contains("isCorrupted"), "expected isCorrupted in JSON");
        assert!(json.contains("conversationId"), "expected conversationId in JSON");  // TIGER-3

        // Type must be renamed from session_type
        assert!(json.contains("\"type\":\"daily\""), "expected type field");
        assert!(!json.contains("sessionType"), "should not contain sessionType");
    }

    #[test]
    fn test_session_metadata_deserializes_from_camel_case() {
        // 3.15-UNIT-002: SessionMetadata must deserialize from camelCase
        let json = r#"{
            "id": "sess_456",
            "conversationId": "conv_sess_456",
            "displayName": "Project: Website",
            "type": "project",
            "lastActive": "2026-01-27T15:00:00Z",
            "messageCount": 12,
            "projectId": "proj_123",
            "projectName": "Website Redesign",
            "isCorrupted": false
        }"#;

        let meta: SessionMetadata = serde_json::from_str(json).unwrap();

        assert_eq!(meta.id, "sess_456");
        assert_eq!(meta.conversation_id, "conv_sess_456");  // TIGER-3
        assert_eq!(meta.display_name, "Project: Website");
        assert_eq!(meta.session_type, "project");
        assert_eq!(meta.message_count, 12);
        assert_eq!(meta.project_id, Some("proj_123".to_string()));
        assert_eq!(meta.project_name, Some("Website Redesign".to_string()));
    }

    #[test]
    fn test_session_with_messages_flattens_metadata() {
        // 3.15-UNIT-003: SessionWithMessages must flatten metadata fields
        let session = SessionWithMessages {
            metadata: SessionMetadata {
                id: "sess_789".to_string(),
                conversation_id: "conv_sess_789".to_string(),  // TIGER-3 FIX
                display_name: "Test Session".to_string(),
                title: None,  // Session Title Generation feature
                session_type: "adhoc".to_string(),
                last_active: "2026-01-27T10:00:00Z".to_string(),
                message_count: 3,
                project_id: None,
                project_name: None,
                is_corrupted: false,
                started_at: None,
                tags: None,
            },
            sdk_session_id: Some("sdk_abc".to_string()),
            runtime_session_id: None,
            runtime_kind: Some("unknown".to_string()),
            legacy_sdk_session_id: None,
            conversation_id: "conv_sess_789".to_string(),
            messages: vec![],
            has_more_messages: false,
            total_input_tokens: None,
            total_output_tokens: None,
            total_cost_usd: None,
        };

        let json = serde_json::to_string(&session).unwrap();

        // Metadata fields should be flattened to top level
        assert!(json.contains("\"id\":\"sess_789\""), "id should be at top level");
        assert!(json.contains("\"displayName\":\"Test Session\""), "displayName should be flattened");
        assert!(json.contains("\"sdkSessionId\":\"sdk_abc\""), "sdkSessionId should be present");
    }

    #[test]
    fn test_stored_message_serializes_correctly() {
        // 3.9-UNIT-001: StoredMessage serialization
        let msg = StoredMessage {
            id: "msg_001".to_string(),
            role: "assistant".to_string(),
            content: "Hello, world!".to_string(),
            created_at: "2026-01-27T10:00:00Z".to_string(),
            tool_calls: Some(r#"[{"name": "read_file"}]"#.to_string()),
            tool_results: None,
            activity_stream: None,
            input_tokens: None,
            output_tokens: None,
            cache_creation_tokens: None,
            cache_read_tokens: None,
            content_blocks: None,
        };

        let json = serde_json::to_string(&msg).unwrap();

        assert!(json.contains("\"createdAt\""), "expected camelCase createdAt");
        assert!(json.contains("\"toolCalls\""), "expected camelCase toolCalls");
        assert!(json.contains("\"toolResults\":null"), "toolResults should serialize as null");
    }

    // =============================================================================
    // Command Behavior Tests (will need DbState mock or integration test)
    // =============================================================================

    // Note: Command tests that require database access are integration tests.
    // The get_recent_sessions, load_session, and create_session commands
    // should be tested via integration tests with a real SQLite database.
    //
    // For TDD, we verify the type contracts above, then implement the
    // commands to satisfy integration tests.
}
