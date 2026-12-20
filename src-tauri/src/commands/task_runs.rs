//! Task Run Commands (WFS-multica-backend-port, IMPL-002)
//!
//! Tauri IPC for:
//!   • list_task_runs(task_id)        — all runs for a task, newest first
//!   • get_active_task_runs(task_id)  — non-terminal runs for a task
//!   • list_task_run_messages(run_id, since_seq?) — persisted transcript
//!   • cancel_task_run(run_id)        — request cancellation via sidecar stdin
//!
//! Schema source of truth: migration 0045 (para_task_runs, task_run_messages).
//!
//! Cancel path:
//!   Rust command → broadcast `{type: 'cancelTaskRun', runId}` to any idle
//!   chat sidecar → sidecar's stdin handler calls tasks/runs.mjs updateStatus.
//!   The sidecar is also responsible for aborting any in-flight SDK query
//!   tied to this run (mirrors the cron engine cancellation contract; see
//!   docs/architecture/cron-engine-routing.md).

use crate::db::DbState;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

// =============================================================================
// Types
// =============================================================================

/// One row from `para_task_runs`. Mirrors the migration 0045 schema.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRun {
    pub id: String,
    pub task_id: String,
    pub agent_id: String,
    pub conversation_id: Option<String>,
    pub sdk_session_id: Option<String>,
    pub work_dir: Option<String>,
    /// 'queued' | 'dispatched' | 'running' | 'completed' | 'failed' | 'cancelled'
    pub status: String,
    /// 'manual' | 'autopilot' | 'mention' | 'webhook' | 'api'
    pub source: String,
    pub error: Option<String>,
    pub result_json: Option<String>,
    pub dispatched_at: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// One row from `task_run_messages`. NOTE: `id` is TEXT (`msg_<ts>_<rand>`)
/// per migration 0045, not INTEGER AUTOINCREMENT. `seq` is the monotonic
/// per-run ordering column the UI uses for pagination.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunMessage {
    pub id: String,
    pub task_run_id: String,
    pub seq: i64,
    #[serde(rename = "type")]
    pub message_type: String,
    pub tool: Option<String>,
    pub input_json: Option<String>,
    pub output_json: Option<String>,
    pub content: Option<String>,
    pub is_error: bool,
    pub created_at: String,
}

fn row_to_task_run(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskRun> {
    Ok(TaskRun {
        id: row.get(0)?,
        task_id: row.get(1)?,
        agent_id: row.get(2)?,
        conversation_id: row.get(3)?,
        sdk_session_id: row.get(4)?,
        work_dir: row.get(5)?,
        status: row.get(6)?,
        source: row.get(7)?,
        error: row.get(8)?,
        result_json: row.get(9)?,
        dispatched_at: row.get(10)?,
        started_at: row.get(11)?,
        completed_at: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn row_to_task_run_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<TaskRunMessage> {
    let is_error: i64 = row.get(8)?;
    Ok(TaskRunMessage {
        id: row.get(0)?,
        task_run_id: row.get(1)?,
        seq: row.get(2)?,
        message_type: row.get(3)?,
        tool: row.get(4)?,
        input_json: row.get(5)?,
        output_json: row.get(6)?,
        content: row.get(7)?,
        is_error: is_error != 0,
        created_at: row.get(9)?,
    })
}

// =============================================================================
// Commands
// =============================================================================

const TASK_RUN_COLUMNS: &str = r#"
    id, task_id, agent_id, conversation_id, sdk_session_id, work_dir,
    status, source, error, result_json,
    dispatched_at, started_at, completed_at, created_at, updated_at
"#;

const TASK_RUN_MESSAGE_COLUMNS: &str = r#"
    id, task_run_id, seq, type, tool, input_json, output_json,
    content, is_error, created_at
"#;

/// List every run for a task, newest first.
///
/// Returns empty vector if the table does not exist (pre-migration boot).
#[tauri::command]
pub fn list_task_runs(task_id: String, db: State<'_, DbState>) -> Result<Vec<TaskRun>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let sql = format!(
        r#"
        SELECT {}
        FROM para_task_runs
        WHERE task_id = ?
        ORDER BY created_at DESC
        "#,
        TASK_RUN_COLUMNS
    );

    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_task_runs prepare failed: {}", e));
        }
    };

    let runs = stmt
        .query_map([&task_id], row_to_task_run)
        .map_err(|e| format!("list_task_runs query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(v) => Some(v),
            Err(e) => {
                eprintln!("[task_runs] Row parse error in list_task_runs: {}", e);
                None
            }
        })
        .collect();

    Ok(runs)
}

/// List only non-terminal runs for a task.
///
/// Non-terminal statuses: queued, dispatched, running.
/// Used by the task-detail view to show live-feed badges.
#[tauri::command]
pub fn get_active_task_runs(
    task_id: String,
    db: State<'_, DbState>,
) -> Result<Vec<TaskRun>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let sql = format!(
        r#"
        SELECT {}
        FROM para_task_runs
        WHERE task_id = ?
          AND status IN ('queued', 'dispatched', 'running')
        ORDER BY created_at DESC
        "#,
        TASK_RUN_COLUMNS
    );

    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("get_active_task_runs prepare failed: {}", e));
        }
    };

    let runs = stmt
        .query_map([&task_id], row_to_task_run)
        .map_err(|e| format!("get_active_task_runs query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(runs)
}

/// Paginate transcript messages for a run. `since_seq` (exclusive) filters
/// out messages already seen by the caller — pass None for the full history.
///
/// The UI uses this for initial hydration on run open; live deltas flow via
/// the `taskRunMessageAppended` event (batched 50ms Rust-side).
#[tauri::command]
pub fn list_task_run_messages(
    run_id: String,
    since_seq: Option<i64>,
    db: State<'_, DbState>,
) -> Result<Vec<TaskRunMessage>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    query_task_run_messages(&conn, &run_id, since_seq)
}

/// Connection-level body of `list_task_run_messages`, split out so the SQL
/// and row mapper can be exercised against an in-memory database in tests.
fn query_task_run_messages(
    conn: &rusqlite::Connection,
    run_id: &str,
    since_seq: Option<i64>,
) -> Result<Vec<TaskRunMessage>, String> {
    let threshold = since_seq.unwrap_or(-1);

    let sql = format!(
        r#"
        SELECT {}
        FROM task_run_messages
        WHERE task_run_id = ?
          AND seq > ?
        ORDER BY seq ASC
        "#,
        TASK_RUN_MESSAGE_COLUMNS
    );

    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_task_run_messages prepare failed: {}", e));
        }
    };

    let messages = stmt
        .query_map(
            rusqlite::params![run_id, threshold],
            row_to_task_run_message,
        )
        .map_err(|e| format!("list_task_run_messages query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(v) => Some(v),
            Err(e) => {
                eprintln!(
                    "[task_runs] Row parse error in list_task_run_messages: {}",
                    e
                );
                None
            }
        })
        .collect();

    Ok(messages)
}

/// Request cancellation of a running task run.
///
/// Broadcasts a stdin command to every active sidecar so whichever one
/// owns this run can handle it (the executor side has not been wired yet
/// — IMPL-004 will pick the right sidecar explicitly). The sidecar's
/// `cancelTaskRun` handler calls `tasks/runs.mjs::updateStatus(runId,
/// 'cancelled')`, which triggers a `taskRunStatusChanged` event, and also
/// fans out to `autopilot/dispatcher.mjs::cancelAutopilotDispatch(runId)` so
/// pre-created autopilot runs abort their in-flight Pi/Claude query as well.
///
/// Returns `Err` only if no sidecars exist at all — otherwise a successful
/// dispatch does not guarantee the run was found (best-effort cancel).
#[tauri::command]
pub async fn cancel_task_run(
    run_id: String,
    app_state: State<'_, AppState>,
) -> Result<(), String> {
    // Broadcast the cancel to every active sidecar. Whichever one owns the
    // run handles it via stdin `cancelTaskRun` → `tasks/runs.mjs
    // updateStatus(runId, 'cancelled')` + `autopilot/dispatcher.mjs
    // cancelAutopilotDispatch(runId)` → bus publish
    // `taskRunStatusChanged` → Rust emits `orion://taskRun/statusChanged`
    // to all windows. Sidecars that don't own the run log "not found"
    // and ignore (best-effort cancel, mirrors cron engine contract).
    app_state
        .sidecar_registry
        .broadcast_command(crate::sidecar::types::SidecarCommand::CancelTaskRun {
            run_id: run_id.clone(),
        })
        .await;

    // Silence the unused-json warning when only `broadcast_command` path is
    // wired; kept as documentation of the intended stdin shape. This is
    // the exact payload the sidecar dispatches on.
    let _expected_stdin = json!({
        "type": "cancelTaskRun",
        "runId": run_id,
    });
    let _ = _expected_stdin;

    Ok(())
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_run_serializes_to_camel_case() {
        let run = TaskRun {
            id: "tr_1".into(),
            task_id: "task_1".into(),
            agent_id: "agent_1".into(),
            conversation_id: None,
            sdk_session_id: None,
            work_dir: None,
            status: "running".into(),
            source: "manual".into(),
            error: None,
            result_json: None,
            dispatched_at: None,
            started_at: Some("2026-04-22T00:00:00Z".into()),
            completed_at: None,
            created_at: "2026-04-22T00:00:00Z".into(),
            updated_at: "2026-04-22T00:00:00Z".into(),
        };
        let json = serde_json::to_string(&run).unwrap();
        assert!(json.contains("\"taskId\""));
        assert!(json.contains("\"agentId\""));
        assert!(json.contains("\"startedAt\""));
        assert!(json.contains("\"sdkSessionId\""));
        assert!(!json.contains("task_id"));
    }

    #[test]
    fn task_run_message_serializes_type_field_correctly() {
        let msg = TaskRunMessage {
            id: "msg_1".into(),
            task_run_id: "tr_1".into(),
            seq: 1,
            message_type: "tool_use".into(),
            tool: Some("Read".into()),
            input_json: Some("{}".into()),
            output_json: None,
            content: None,
            is_error: false,
            created_at: "2026-04-22T00:00:00Z".into(),
        };
        let json = serde_json::to_string(&msg).unwrap();
        // `type` stays as `type` (reserved name collision preserved by serde rename)
        assert!(json.contains("\"type\":\"tool_use\""));
        assert!(json.contains("\"taskRunId\""));
        assert!(json.contains("\"isError\":false"));
    }

    /// Migration 0045 DDL for `task_run_messages` (src/db/migrations/runner.ts,
    /// MIGRATION_0045_CREATE_TASK_RUN_MESSAGES), minus the FK so the test
    /// does not need `para_task_runs`.
    const TASK_RUN_MESSAGES_DDL: &str = r#"
        CREATE TABLE task_run_messages (
            id TEXT PRIMARY KEY,
            task_run_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            type TEXT NOT NULL
                CHECK (type IN ('tool_use', 'tool_result', 'thinking', 'text', 'error')),
            tool TEXT,
            input_json TEXT,
            output_json TEXT,
            content TEXT,
            is_error INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(task_run_id, seq)
        );
    "#;

    fn messages_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(TASK_RUN_MESSAGES_DDL).unwrap();
        // Same shape as the only writer (sidecar tasks/message-log.mjs):
        // is_error as 0/1, created_at left to the column default.
        let insert = "INSERT INTO task_run_messages \
            (id, task_run_id, seq, type, tool, input_json, output_json, content, is_error) \
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
        conn.execute(
            insert,
            rusqlite::params![
                "msg_1",
                "tr_1",
                0,
                "tool_use",
                "Read",
                "{}",
                None::<String>,
                None::<String>,
                0
            ],
        )
        .unwrap();
        conn.execute(
            insert,
            rusqlite::params![
                "msg_2",
                "tr_1",
                1,
                "tool_result",
                "Read",
                None::<String>,
                "\"boom\"",
                None::<String>,
                1
            ],
        )
        .unwrap();
        conn.execute(
            insert,
            rusqlite::params![
                "msg_3",
                "tr_other",
                0,
                "text",
                None::<String>,
                None::<String>,
                None::<String>,
                "hi",
                0
            ],
        )
        .unwrap();
        conn
    }

    #[test]
    fn list_task_run_messages_reads_stored_rows() {
        let conn = messages_db();
        let messages = query_task_run_messages(&conn, "tr_1", None).unwrap();

        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].id, "msg_1");
        assert_eq!(messages[0].message_type, "tool_use");
        assert!(!messages[0].is_error);
        assert_eq!(messages[1].id, "msg_2");
        assert_eq!(messages[1].output_json.as_deref(), Some("\"boom\""));
        assert!(messages[1].is_error);
        // created_at comes from the datetime('now') default: "YYYY-MM-DD HH:MM:SS".
        for m in &messages {
            assert_eq!(m.created_at.len(), 19, "created_at = {:?}", m.created_at);
            assert_eq!(&m.created_at[4..5], "-");
        }
    }

    #[test]
    fn list_task_run_messages_respects_since_seq() {
        let conn = messages_db();
        let messages = query_task_run_messages(&conn, "tr_1", Some(0)).unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].seq, 1);
        assert!(messages[0].is_error);
    }
}
