//! Activity Commands (WFS-multica-backend-port, IMPL-003)
//!
//! Derived activity view for a task. The `activity_log` table was dropped in
//! migration 0046 (C1) — activity is NOT persisted as a standalone table.
//! Instead it is derived at read-time from two source tables:
//!
//!   1. `para_task_runs`           — status transitions (runStarted, runCompleted)
//!   2. `para_task_comments`       — system-kind entries with kind='run_summary'
//!
//! The UNION ALL below yields one row per observed event, typed via
//! `ActivityItem` (discriminated by `kind`), sorted DESC by timestamp.
//!
//! Invariants:
//!   • NO read from `activity_log` anywhere in this file.
//!   • Pure read-only — this module never writes.
//!   • Empty-vector return when either source table does not exist
//!     (pre-migration boot).

use crate::db::DbState;
use serde::{Deserialize, Serialize};
use tauri::State;

// =============================================================================
// Types
// =============================================================================

/// One activity-timeline item.
///
/// Discriminated union — the `kind` field tags the variant. Fields vary per
/// variant; serde's externally-tagged mode with a rename to `kind` matches
/// the TypeScript discriminated union in src/lib/ipc/activity.ts.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ActivityItem {
    /// A run started (has a non-null started_at).
    #[serde(rename = "runStarted")]
    RunStarted {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        #[serde(rename = "startedAt")]
        started_at: String,
    },
    /// A run reached a terminal state.
    #[serde(rename = "runCompleted")]
    RunCompleted {
        #[serde(rename = "runId")]
        run_id: String,
        /// 'completed' | 'failed' | 'cancelled'
        status: String,
        #[serde(rename = "completedAt")]
        completed_at: String,
    },
    /// A system-authored `kind='run_summary'` comment.
    #[serde(rename = "runSummaryComment")]
    RunSummaryComment {
        #[serde(rename = "commentId")]
        comment_id: String,
        #[serde(rename = "bodyMd")]
        body_md: String,
        #[serde(rename = "createdAt")]
        created_at: String,
        #[serde(rename = "taskRunId", skip_serializing_if = "Option::is_none")]
        task_run_id: Option<String>,
    },
}

// =============================================================================
// Commands
// =============================================================================

/// Return a chronological activity feed for a task, derived at read-time from
/// `para_task_runs` + `para_task_comments` (WHERE kind='run_summary').
///
/// Sorted DESC by timestamp (newest first). Returns `[]` when either source
/// table does not exist (pre-migration boot).
#[tauri::command]
pub fn list_activity(
    task_id: String,
    db: State<'_, DbState>,
) -> Result<Vec<ActivityItem>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Three UNIONed SELECTs against the TWO source tables. The `tag` column
    // is the discriminator that drives the decode branch below.
    //
    // IMPORTANT: activity_log is NOT referenced in this query (0046 C1:
    // table dropped). If anyone adds a SELECT against activity_log the
    // integration test in tests/integration/task-run-completion-atomicity
    // will fail.
    let sql = r#"
        SELECT * FROM (
          SELECT 'runStarted' AS tag,
                 id AS run_id,
                 agent_id,
                 started_at AS ts,
                 NULL AS status,
                 NULL AS body_md,
                 NULL AS comment_id,
                 NULL AS task_run_id
            FROM para_task_runs
           WHERE task_id = ?
             AND started_at IS NOT NULL

          UNION ALL

          SELECT 'runCompleted' AS tag,
                 id AS run_id,
                 NULL AS agent_id,
                 completed_at AS ts,
                 status,
                 NULL AS body_md,
                 NULL AS comment_id,
                 NULL AS task_run_id
            FROM para_task_runs
           WHERE task_id = ?
             AND completed_at IS NOT NULL

          UNION ALL

          SELECT 'runSummaryComment' AS tag,
                 NULL AS run_id,
                 NULL AS agent_id,
                 created_at AS ts,
                 NULL AS status,
                 body_md,
                 id AS comment_id,
                 task_run_id
            FROM para_task_comments
           WHERE task_id = ?
             AND kind = 'run_summary'
        )
        ORDER BY ts DESC
    "#;

    let mut stmt = match conn.prepare(sql) {
        Ok(s) => s,
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_activity prepare failed: {}", e));
        }
    };

    let rows = stmt
        .query_map(
            rusqlite::params![&task_id, &task_id, &task_id],
            |row| {
                let tag: String = row.get(0)?;
                let run_id: Option<String> = row.get(1)?;
                let agent_id: Option<String> = row.get(2)?;
                let ts: Option<String> = row.get(3)?;
                let status: Option<String> = row.get(4)?;
                let body_md: Option<String> = row.get(5)?;
                let comment_id: Option<String> = row.get(6)?;
                let task_run_id: Option<String> = row.get(7)?;

                let item = match tag.as_str() {
                    "runStarted" => ActivityItem::RunStarted {
                        run_id: run_id.unwrap_or_default(),
                        agent_id: agent_id.unwrap_or_default(),
                        started_at: ts.unwrap_or_default(),
                    },
                    "runCompleted" => ActivityItem::RunCompleted {
                        run_id: run_id.unwrap_or_default(),
                        status: status.unwrap_or_default(),
                        completed_at: ts.unwrap_or_default(),
                    },
                    "runSummaryComment" => ActivityItem::RunSummaryComment {
                        comment_id: comment_id.unwrap_or_default(),
                        body_md: body_md.unwrap_or_default(),
                        created_at: ts.unwrap_or_default(),
                        task_run_id,
                    },
                    other => {
                        return Err(rusqlite::Error::FromSqlConversionFailure(
                            0,
                            rusqlite::types::Type::Text,
                            Box::new(std::io::Error::new(
                                std::io::ErrorKind::InvalidData,
                                format!("unknown activity tag {}", other),
                            )),
                        ));
                    }
                };
                Ok(item)
            },
        )
        .map_err(|e| format!("list_activity query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(v) => Some(v),
            Err(e) => {
                eprintln!("[activity] Row parse error in list_activity: {}", e);
                None
            }
        })
        .collect();

    Ok(rows)
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_started_serializes_with_kind_tag() {
        let item = ActivityItem::RunStarted {
            run_id: "run_1".into(),
            agent_id: "agent_1".into(),
            started_at: "2026-04-22T00:00:00Z".into(),
        };
        let json = serde_json::to_string(&item).unwrap();
        assert!(json.contains("\"kind\":\"runStarted\""));
        assert!(json.contains("\"runId\""));
        assert!(json.contains("\"agentId\""));
        assert!(json.contains("\"startedAt\""));
    }

    #[test]
    fn run_completed_serializes_with_kind_tag() {
        let item = ActivityItem::RunCompleted {
            run_id: "run_1".into(),
            status: "completed".into(),
            completed_at: "2026-04-22T00:00:01Z".into(),
        };
        let json = serde_json::to_string(&item).unwrap();
        assert!(json.contains("\"kind\":\"runCompleted\""));
        assert!(json.contains("\"completedAt\""));
    }

    #[test]
    fn run_summary_comment_serializes_with_kind_tag() {
        let item = ActivityItem::RunSummaryComment {
            comment_id: "cmt_1".into(),
            body_md: "Run run_1 completed".into(),
            created_at: "2026-04-22T00:00:02Z".into(),
            task_run_id: Some("run_1".into()),
        };
        let json = serde_json::to_string(&item).unwrap();
        assert!(json.contains("\"kind\":\"runSummaryComment\""));
        assert!(json.contains("\"commentId\""));
        assert!(json.contains("\"bodyMd\""));
    }
}
