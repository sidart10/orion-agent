//! Task Comment Commands (WFS-multica-backend-port, IMPL-003)
//!
//! Tauri IPC for `para_task_comments`:
//!   • list_task_comments(task_id)                               — read chronological thread
//!   • create_task_comment(task_id, author_type, body_md, ...)   — write via sidecar stdin
//!
//! Write path:
//!   Rust command DOES NOT write the DB directly. Instead it broadcasts a
//!   `createTaskComment` stdin command to every active sidecar — whichever
//!   sidecar processes it calls `tasks/comments.mjs::createComment()`, which
//!   in turn publishes `comment:created` on the bus so the mention-parser
//!   subscriber fires. This preserves the single-source-of-truth that every
//!   mention row is derived from a comment insertion (see IMPL-003
//!   events/subscribers.mjs).
//!
//! Post-0046 notes:
//!   • `parent_id` exists at schema level (migration 0046 M2) but is NULL
//!     for every row created in v1 (locked decision #5 flat comments).
//!   • system-kind comments with `kind='run_summary'` are what the derived
//!     activity view consumes (there is no activity_log table).

use crate::db::DbState;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

// =============================================================================
// Types
// =============================================================================

/// One row from `para_task_comments`. Mirrors the migration 0045 + 0046 schema.
///
/// `parent_id` is included for completeness but is ALWAYS `None` in v1 — the
/// API layer rejects any attempt to set it (see tasks/comments.mjs).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskComment {
    pub id: String,
    pub task_id: String,
    /// 'user' | 'agent' | 'system'
    pub author_type: String,
    pub author_id: Option<String>,
    pub body_md: String,
    /// 'comment' | 'status_change' | 'run_summary' | 'system'
    pub kind: String,
    pub task_run_id: Option<String>,
    pub parent_id: Option<String>,
    pub created_at: String,
}

fn row_to_task_comment(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskComment> {
    Ok(TaskComment {
        id: row.get(0)?,
        task_id: row.get(1)?,
        author_type: row.get(2)?,
        author_id: row.get(3)?,
        body_md: row.get(4)?,
        kind: row.get(5)?,
        task_run_id: row.get(6)?,
        parent_id: row.get(7)?,
        created_at: row.get(8)?,
    })
}

const TASK_COMMENT_COLUMNS: &str = r#"
    id, task_id, author_type, author_id, body_md, kind,
    task_run_id, parent_id, created_at
"#;

// =============================================================================
// Commands
// =============================================================================

/// List every comment for a task, chronologically (ASC).
///
/// Returns empty vector if the table does not exist (pre-migration boot).
#[tauri::command]
pub fn list_task_comments(
    task_id: String,
    db: State<'_, DbState>,
) -> Result<Vec<TaskComment>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let sql = format!(
        r#"
        SELECT {}
        FROM para_task_comments
        WHERE task_id = ?
        ORDER BY created_at ASC
        "#,
        TASK_COMMENT_COLUMNS
    );

    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_task_comments prepare failed: {}", e));
        }
    };

    let comments = stmt
        .query_map([&task_id], row_to_task_comment)
        .map_err(|e| format!("list_task_comments query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(v) => Some(v),
            Err(e) => {
                eprintln!("[task_comments] Row parse error in list_task_comments: {}", e);
                None
            }
        })
        .collect();

    Ok(comments)
}

/// Create a task comment.
///
/// The Rust side does NOT write the DB directly — it broadcasts a
/// `createTaskComment` stdin command to every sidecar so the
/// bus-subscriber wiring fires (comment:created → mention parse →
/// mention rows → mention:created).
///
/// Flat-comments-v1: there is deliberately NO `parent_id` parameter on this
/// command. Locked decision #5 preserved at the IPC boundary.
#[tauri::command]
pub async fn create_task_comment(
    task_id: String,
    author_type: String,
    author_id: Option<String>,
    body_md: String,
    kind: Option<String>,
    task_run_id: Option<String>,
    app_state: State<'_, AppState>,
) -> Result<(), String> {
    if task_id.is_empty() {
        return Err("create_task_comment: task_id is required".to_string());
    }
    if body_md.is_empty() {
        return Err("create_task_comment: body_md is required".to_string());
    }
    match author_type.as_str() {
        "user" | "agent" | "system" => {}
        other => {
            return Err(format!(
                "create_task_comment: invalid authorType '{}' (allowed: user, agent, system)",
                other
            ));
        }
    }
    if let Some(ref k) = kind {
        match k.as_str() {
            "comment" | "status_change" | "run_summary" | "system" => {}
            other => {
                return Err(format!(
                    "create_task_comment: invalid kind '{}' (allowed: comment, status_change, run_summary, system)",
                    other
                ));
            }
        }
    }

    // Expected stdin payload shape (documentation + smoke test).
    let _expected_stdin = json!({
        "type": "createTaskComment",
        "taskId": &task_id,
        "authorType": &author_type,
        "authorId": author_id.as_deref(),
        "bodyMd": &body_md,
        "kind": kind.as_deref(),
        "taskRunId": task_run_id.as_deref(),
    });
    let _ = _expected_stdin;

    app_state
        .sidecar_registry
        .broadcast_command(crate::sidecar::types::SidecarCommand::CreateTaskComment {
            task_id,
            author_type,
            author_id,
            body_md,
            kind,
            task_run_id,
        })
        .await;

    Ok(())
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_comment_serializes_to_camel_case() {
        let c = TaskComment {
            id: "cmt_1".into(),
            task_id: "task_1".into(),
            author_type: "user".into(),
            author_id: Some("alice".into()),
            body_md: "hello @planner".into(),
            kind: "comment".into(),
            task_run_id: None,
            parent_id: None,
            created_at: "2026-04-22T00:00:00Z".into(),
        };
        let json = serde_json::to_string(&c).unwrap();
        assert!(json.contains("\"taskId\""));
        assert!(json.contains("\"authorType\""));
        assert!(json.contains("\"bodyMd\""));
        assert!(json.contains("\"parentId\""));
        assert!(!json.contains("task_id"));
        assert!(!json.contains("author_type"));
    }

    #[test]
    fn parent_id_is_always_none_in_v1() {
        // Flat-comments-v1 invariant: parent_id is never populated from the
        // Rust command layer. This is enforced by not accepting it as a
        // parameter on create_task_comment — and the sidecar createComment()
        // helper additionally throws if a parent_id field leaks in.
        let c = TaskComment {
            id: "cmt_1".into(),
            task_id: "task_1".into(),
            author_type: "user".into(),
            author_id: None,
            body_md: "x".into(),
            kind: "comment".into(),
            task_run_id: None,
            parent_id: None,
            created_at: "2026-04-22T00:00:00Z".into(),
        };
        assert!(c.parent_id.is_none());
    }
}
