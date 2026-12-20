//! Active Request Management
//!
//! Phase 0: Concurrent session tracking via active_request_id.
//! Used by RequestRegistry to restore state on app startup.

use crate::db::DbState;
use super::types::{ActiveConversation, BatchRequestUpdate};
use tauri::State;

// =============================================================================
// Phase 0: Active Request Management for Concurrent Sessions
// =============================================================================

/// Get all conversations with active request IDs
///
/// Returns only conversations where active_request_id is NOT NULL.
/// Used by RequestRegistry to restore state on app startup.
#[tauri::command]
pub fn get_active_conversations(
    db: State<'_, DbState>,
) -> Result<Vec<ActiveConversation>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT id, active_request_id
             FROM conversations
             WHERE active_request_id IS NOT NULL"
        )
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(ActiveConversation {
                id: row.get(0)?,
                active_request_id: row.get(1)?,
            })
        })
        .map_err(|e| format!("Failed to query active conversations: {}", e))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| format!("Failed to read row: {}", e))?);
    }

    Ok(result)
}

/// Update active request ID for a single conversation
///
/// Pass request_id = None to clear the active request.
#[tauri::command]
pub fn update_active_request(
    db: State<'_, DbState>,
    conversation_id: String,
    request_id: Option<String>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    conn.execute(
        "UPDATE conversations SET active_request_id = ?1 WHERE id = ?2",
        rusqlite::params![request_id, conversation_id],
    )
    .map_err(|e| format!("Failed to update active request: {}", e))?;

    // Note: We don't fail if no rows affected - conversation might not exist yet
    // This is intentional to support registering requests before conversation is created

    Ok(())
}

/// Batch update active requests for multiple conversations
///
/// All updates are performed in a single transaction.
/// If any update fails, the entire batch is rolled back.
#[tauri::command]
pub fn batch_update_active_requests(
    db: State<'_, DbState>,
    updates: Vec<BatchRequestUpdate>,
) -> Result<(), String> {
    // Handle empty batch
    if updates.is_empty() {
        return Ok(());
    }

    let mut conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start transaction: {}", e))?;

    for update in &updates {
        tx.execute(
            "UPDATE conversations SET active_request_id = ?1 WHERE id = ?2",
            rusqlite::params![update.request_id, update.conversation_id],
        )
        .map_err(|e| format!("Failed to update conversation {}: {}", update.conversation_id, e))?;
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit transaction: {}", e))?;

    Ok(())
}

/// Get current schema version (ELEPHANT-B mitigation)
///
/// Returns 0 if no migrations have been applied or if schema_migrations table doesn't exist.
#[tauri::command]
pub fn get_schema_version(
    db: State<'_, DbState>,
) -> Result<i32, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Try to get max version - returns 0 if table doesn't exist or is empty
    let version: i32 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    Ok(version)
}
