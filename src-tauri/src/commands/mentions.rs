//! Mention Commands (WFS-multica-backend-port, IMPL-003)
//!
//! Tauri IPC for the `mentions` inbox table:
//!   • list_mentions(recipient_type, recipient_id)  — unread first
//!   • mark_mention_read(id)                         — set is_read=1
//!
//! Naming note:
//!   The DB columns are `mentioned_type` / `mentioned_id` (mirroring the
//!   source table in Multica). At the Rust/TS layer we expose the more
//!   natural `recipient_type` / `recipient_id` — the mapping is 1:1 and
//!   happens in this file's SQL only.

use crate::db::DbState;
use serde::{Deserialize, Serialize};
use tauri::State;

// =============================================================================
// Types
// =============================================================================

/// One row from `mentions`. Mirrors the migration 0045 schema.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mention {
    pub id: String,
    /// 'comment' | 'task' | 'run_summary'
    pub source_type: String,
    pub source_id: String,
    /// 'user' | 'agent'
    pub recipient_type: String,
    pub recipient_id: String,
    pub is_read: bool,
    pub created_at: String,
}

fn row_to_mention(row: &rusqlite::Row<'_>) -> rusqlite::Result<Mention> {
    let is_read: i64 = row.get(5)?;
    Ok(Mention {
        id: row.get(0)?,
        source_type: row.get(1)?,
        source_id: row.get(2)?,
        recipient_type: row.get(3)?,
        recipient_id: row.get(4)?,
        is_read: is_read != 0,
        created_at: row.get(6)?,
    })
}

// =============================================================================
// Commands
// =============================================================================

/// List mentions addressed to a recipient. Unread first (is_read ASC),
/// then newest first (created_at DESC).
#[tauri::command]
pub fn list_mentions(
    recipient_type: String,
    recipient_id: String,
    db: State<'_, DbState>,
) -> Result<Vec<Mention>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // NOTE: DB columns are `mentioned_*` but the IPC API exposes `recipient_*`.
    let sql = r#"
        SELECT id, source_type, source_id,
               mentioned_type AS recipient_type,
               mentioned_id   AS recipient_id,
               is_read, created_at
          FROM mentions
         WHERE mentioned_type = ?
           AND mentioned_id   = ?
         ORDER BY is_read ASC, created_at DESC
    "#;

    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_mentions prepare failed: {}", e));
        }
    };

    let mentions = stmt
        .query_map(
            rusqlite::params![&recipient_type, &recipient_id],
            row_to_mention,
        )
        .map_err(|e| format!("list_mentions query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(v) => Some(v),
            Err(e) => {
                eprintln!("[mentions] Row parse error in list_mentions: {}", e);
                None
            }
        })
        .collect();

    Ok(mentions)
}

/// Mark a mention as read (is_read = 1).
///
/// Idempotent — marking an already-read mention is a no-op.
#[tauri::command]
pub fn mark_mention_read(id: String, db: State<'_, DbState>) -> Result<(), String> {
    if id.is_empty() {
        return Err("mark_mention_read: id is required".to_string());
    }

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    match conn.execute("UPDATE mentions SET is_read = 1 WHERE id = ?", [&id]) {
        Ok(_) => Ok(()),
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("no such table") {
                return Ok(());
            }
            Err(format!("mark_mention_read failed: {}", e))
        }
    }
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mention_serializes_to_camel_case() {
        let m = Mention {
            id: "mnt_1".into(),
            source_type: "comment".into(),
            source_id: "cmt_1".into(),
            recipient_type: "agent".into(),
            recipient_id: "agent_planner".into(),
            is_read: false,
            created_at: "2026-04-22T00:00:00Z".into(),
        };
        let json = serde_json::to_string(&m).unwrap();
        assert!(json.contains("\"sourceType\""));
        assert!(json.contains("\"sourceId\""));
        assert!(json.contains("\"recipientType\""));
        assert!(json.contains("\"recipientId\""));
        assert!(json.contains("\"isRead\":false"));
        assert!(json.contains("\"createdAt\""));
    }
}
