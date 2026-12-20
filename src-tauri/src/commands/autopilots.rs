//! Autopilot Commands (WFS-multica-backend-port, IMPL-004)
//!
//! Tauri IPC for the autopilots / autopilot_triggers / autopilot_runs trio.
//!
//! Layering:
//!   • Most reads + simple writes happen directly against rusqlite.
//!   • Fire / accept / dismiss target the singleton system sidecar so sidecar-side
//!     `autopilot/runner.mjs` handles agent resolution, template rendering,
//!     concurrency policy, and createRun wiring (which publishes bus events
//!     the UI is already subscribed to via `orion://taskRun/created`).
//!
//! AI-WITH-YOU gate (locked decision #4, 2026-04-21):
//!   • `create_autopilot` and `update_autopilot` REJECT `acceptance_mode=
//!     'auto'` unless the caller passes `explicit_user_opt_in: true`.
//!   • Default is ALWAYS 'suggest'. See docs/design/reference/ai-with-you-gate.md
//!     rule #1 (classify-without-accept) and rule #2 (app-initiated-push).

use crate::db::DbState;
use crate::sidecar::SidecarCommand;
use crate::state::AppState;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::State;

const AUTOPILOT_CONTROL_SIDECAR_ID: &str = "__system__";
const AUTOPILOT_READY_TIMEOUT: Duration = Duration::from_secs(30);
const AUTOPILOT_RESPONSE_TIMEOUT: Duration = Duration::from_secs(10);

// =============================================================================
// Types
// =============================================================================

/// One row from `autopilots` (post-migration 0046).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Autopilot {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub agent_id: String,
    pub project_id: Option<String>,
    pub task_title_template: String,
    pub priority: i64,
    /// 'active' | 'paused' | 'archived'
    pub status: String,
    /// 'suggest' | 'auto' — DEFAULT 'suggest' (AI-WITH-YOU gate).
    pub acceptance_mode: String,
    /// 'skip' | 'queue' | 'replace' — default 'skip'.
    pub concurrency_policy: String,
    pub created_at: String,
    pub updated_at: String,
}

/// One row from `autopilot_triggers`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutopilotTrigger {
    pub id: String,
    pub autopilot_id: String,
    /// 'schedule' | 'webhook' | 'mention' | 'api'
    pub kind: String,
    pub enabled: bool,
    pub cron_expression: Option<String>,
    pub timezone: Option<String>,
    pub next_run_at: Option<String>,
    pub webhook_token: Option<String>,
    pub label: Option<String>,
    pub last_fired_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// One row from `autopilot_runs` (proposal + execution record).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutopilotRun {
    pub id: String,
    pub autopilot_id: String,
    pub trigger_id: Option<String>,
    /// 'schedule' | 'manual' | 'webhook' | 'api' | 'mention'
    pub source: String,
    /// 'proposed' | 'accepted' | 'dismissed' | 'auto_enqueued' | 'running' | 'completed' | 'failed' | 'skipped'
    pub status: String,
    pub proposed_title: String,
    pub proposed_notes: Option<String>,
    pub task_id: Option<String>,
    pub task_run_id: Option<String>,
    pub triggered_at: String,
    pub decided_at: Option<String>,
    pub completed_at: Option<String>,
    pub error: Option<String>,
}

// =============================================================================
// Row mappers
// =============================================================================

fn row_to_autopilot(row: &rusqlite::Row<'_>) -> rusqlite::Result<Autopilot> {
    Ok(Autopilot {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        agent_id: row.get(3)?,
        project_id: row.get(4)?,
        task_title_template: row.get(5)?,
        priority: row.get(6)?,
        status: row.get(7)?,
        acceptance_mode: row.get(8)?,
        concurrency_policy: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn row_to_trigger(row: &rusqlite::Row<'_>) -> rusqlite::Result<AutopilotTrigger> {
    let enabled: i64 = row.get(3)?;
    Ok(AutopilotTrigger {
        id: row.get(0)?,
        autopilot_id: row.get(1)?,
        kind: row.get(2)?,
        enabled: enabled != 0,
        cron_expression: row.get(4)?,
        timezone: row.get(5)?,
        next_run_at: row.get(6)?,
        webhook_token: row.get(7)?,
        label: row.get(8)?,
        last_fired_at: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn row_to_run(row: &rusqlite::Row<'_>) -> rusqlite::Result<AutopilotRun> {
    Ok(AutopilotRun {
        id: row.get(0)?,
        autopilot_id: row.get(1)?,
        trigger_id: row.get(2)?,
        source: row.get(3)?,
        status: row.get(4)?,
        proposed_title: row.get(5)?,
        proposed_notes: row.get(6)?,
        task_id: row.get(7)?,
        task_run_id: row.get(8)?,
        triggered_at: row.get(9)?,
        decided_at: row.get(10)?,
        completed_at: row.get(11)?,
        error: row.get(12)?,
    })
}

const AUTOPILOT_COLUMNS: &str = r#"
    id, name, description, agent_id, project_id, task_title_template,
    priority, status, acceptance_mode, concurrency_policy,
    created_at, updated_at
"#;

const TRIGGER_COLUMNS: &str = r#"
    id, autopilot_id, kind, enabled, cron_expression, timezone,
    next_run_at, webhook_token, label, last_fired_at,
    created_at, updated_at
"#;

const RUN_COLUMNS: &str = r#"
    id, autopilot_id, trigger_id, source, status, proposed_title,
    proposed_notes, task_id, task_run_id, triggered_at, decided_at,
    completed_at, error
"#;

// =============================================================================
// Validation helpers
// =============================================================================

/// AI-WITH-YOU gate: reject `acceptance_mode='auto'` unless the caller has
/// explicitly flipped the per-autopilot Settings opt-in. Returns Ok(()) when
/// the combination is legal.
fn assert_auto_opt_in(
    requested: &str,
    explicit_user_opt_in: bool,
) -> Result<(), String> {
    if requested == "auto" && !explicit_user_opt_in {
        return Err(
            "Cannot set acceptance_mode='auto' without explicit_user_opt_in=true. \
             This gate enforces ai-with-you-gate.md rule #1 (classify-without-accept): \
             users must consciously opt a specific autopilot into silent auto-run."
                .to_string(),
        );
    }
    Ok(())
}

fn validate_acceptance_mode(value: &str) -> Result<(), String> {
    match value {
        "suggest" | "auto" => Ok(()),
        other => Err(format!(
            "invalid acceptance_mode '{}' (allowed: suggest, auto)",
            other
        )),
    }
}

fn validate_concurrency_policy(value: &str) -> Result<(), String> {
    match value {
        "skip" | "queue" | "replace" => Ok(()),
        other => Err(format!(
            "invalid concurrency_policy '{}' (allowed: skip, queue, replace)",
            other
        )),
    }
}

fn validate_status(value: &str) -> Result<(), String> {
    match value {
        "active" | "paused" | "archived" => Ok(()),
        other => Err(format!(
            "invalid status '{}' (allowed: active, paused, archived)",
            other
        )),
    }
}

fn new_autopilot_id() -> String {
    // `auto_<millis>_<rand6>` — same ULID-ish scheme as tasks/runs.rs.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let rand: [u8; 6] = rand::random();
    format!(
        "auto_{}_{}",
        nanos,
        rand.iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>()
    )
}

// =============================================================================
// Request payloads
// =============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAutopilotRequest {
    pub name: String,
    pub description: Option<String>,
    pub agent_id: String,
    pub project_id: Option<String>,
    pub task_title_template: String,
    pub priority: Option<i64>,
    pub acceptance_mode: Option<String>,
    pub concurrency_policy: Option<String>,
    #[serde(default)]
    pub explicit_user_opt_in: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAutopilotRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub agent_id: Option<String>,
    pub project_id: Option<String>,
    pub task_title_template: Option<String>,
    pub priority: Option<i64>,
    pub status: Option<String>,
    pub acceptance_mode: Option<String>,
    pub concurrency_policy: Option<String>,
    #[serde(default)]
    pub explicit_user_opt_in: bool,
}

// =============================================================================
// Read commands
// =============================================================================

/// List autopilots. Pass `project_id=None` to list every non-archived
/// autopilot across all projects.
#[tauri::command]
pub fn list_autopilots(
    project_id: Option<String>,
    include_archived: Option<bool>,
    db: State<'_, DbState>,
) -> Result<Vec<Autopilot>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let include_archived = include_archived.unwrap_or(false);

    let (sql, bind_project_id) = match project_id {
        Some(_) => (
            format!(
                "SELECT {} FROM autopilots WHERE project_id = ?{} ORDER BY created_at DESC",
                AUTOPILOT_COLUMNS,
                if include_archived {
                    ""
                } else {
                    " AND status != 'archived'"
                }
            ),
            true,
        ),
        None => (
            format!(
                "SELECT {} FROM autopilots{} ORDER BY created_at DESC",
                AUTOPILOT_COLUMNS,
                if include_archived {
                    ""
                } else {
                    " WHERE status != 'archived'"
                }
            ),
            false,
        ),
    };

    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_autopilots prepare failed: {}", e));
        }
    };

    let rows_iter = if bind_project_id {
        let pid = project_id.unwrap();
        stmt.query_map([pid], row_to_autopilot)
            .map_err(|e| format!("list_autopilots query failed: {}", e))?
            .filter_map(|r| r.ok())
            .collect()
    } else {
        stmt.query_map([], row_to_autopilot)
            .map_err(|e| format!("list_autopilots query failed: {}", e))?
            .filter_map(|r| r.ok())
            .collect()
    };

    Ok(rows_iter)
}

#[tauri::command]
pub fn get_autopilot(
    id: String,
    db: State<'_, DbState>,
) -> Result<Option<Autopilot>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let sql = format!("SELECT {} FROM autopilots WHERE id = ?", AUTOPILOT_COLUMNS);
    let result: Result<Autopilot, rusqlite::Error> =
        conn.query_row(&sql, [&id], row_to_autopilot);

    match result {
        Ok(row) => Ok(Some(row)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(None);
            }
            Err(format!("get_autopilot failed: {}", e))
        }
    }
}

#[tauri::command]
pub fn list_autopilot_triggers(
    autopilot_id: String,
    db: State<'_, DbState>,
) -> Result<Vec<AutopilotTrigger>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let sql = format!(
        "SELECT {} FROM autopilot_triggers WHERE autopilot_id = ? ORDER BY created_at ASC",
        TRIGGER_COLUMNS
    );
    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_autopilot_triggers prepare failed: {}", e));
        }
    };

    let rows = stmt
        .query_map([autopilot_id], row_to_trigger)
        .map_err(|e| format!("list_autopilot_triggers query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(rows)
}

/// List pending proposals across every autopilot. Ordered by triggered_at DESC.
#[tauri::command]
pub fn list_autopilot_proposals(
    db: State<'_, DbState>,
) -> Result<Vec<AutopilotRun>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let sql = format!(
        "SELECT {} FROM autopilot_runs WHERE status = 'proposed' ORDER BY triggered_at DESC",
        RUN_COLUMNS
    );
    let mut stmt = match conn.prepare(&sql) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such table") {
                return Ok(Vec::new());
            }
            return Err(format!("list_autopilot_proposals prepare failed: {}", e));
        }
    };

    let rows = stmt
        .query_map([], row_to_run)
        .map_err(|e| format!("list_autopilot_proposals query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(rows)
}

// =============================================================================
// Write commands
// =============================================================================

#[tauri::command]
pub fn create_autopilot(
    req: CreateAutopilotRequest,
    db: State<'_, DbState>,
) -> Result<Autopilot, String> {
    if req.name.trim().is_empty() {
        return Err("create_autopilot: name is required".to_string());
    }
    if req.agent_id.trim().is_empty() {
        return Err("create_autopilot: agent_id is required".to_string());
    }
    if req.task_title_template.trim().is_empty() {
        return Err("create_autopilot: task_title_template is required".to_string());
    }

    let acceptance_mode = req.acceptance_mode.as_deref().unwrap_or("suggest");
    validate_acceptance_mode(acceptance_mode)?;
    assert_auto_opt_in(acceptance_mode, req.explicit_user_opt_in)?;

    let concurrency_policy = req.concurrency_policy.as_deref().unwrap_or("skip");
    validate_concurrency_policy(concurrency_policy)?;

    let priority = req.priority.unwrap_or(3);
    if !(1..=5).contains(&priority) {
        return Err("create_autopilot: priority must be 1..=5".to_string());
    }

    let id = new_autopilot_id();

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    conn.execute(
        "INSERT INTO autopilots (
            id, name, description, agent_id, project_id, task_title_template,
            priority, status, acceptance_mode, concurrency_policy,
            created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?9,
                   datetime('now'), datetime('now'))",
        params![
            id,
            req.name,
            req.description,
            req.agent_id,
            req.project_id,
            req.task_title_template,
            priority,
            acceptance_mode,
            concurrency_policy,
        ],
    )
    .map_err(|e| format!("create_autopilot insert failed: {}", e))?;

    let sql = format!(
        "SELECT {} FROM autopilots WHERE id = ?",
        AUTOPILOT_COLUMNS
    );
    conn.query_row(&sql, [&id], row_to_autopilot)
        .map_err(|e| format!("create_autopilot readback failed: {}", e))
}

#[tauri::command]
pub fn update_autopilot(
    id: String,
    req: UpdateAutopilotRequest,
    db: State<'_, DbState>,
) -> Result<Autopilot, String> {
    // Validate early so partial SQL never runs.
    if let Some(ref am) = req.acceptance_mode {
        validate_acceptance_mode(am)?;
        assert_auto_opt_in(am, req.explicit_user_opt_in)?;
    }
    if let Some(ref cp) = req.concurrency_policy {
        validate_concurrency_policy(cp)?;
    }
    if let Some(ref s) = req.status {
        validate_status(s)?;
    }
    if let Some(p) = req.priority {
        if !(1..=5).contains(&p) {
            return Err("update_autopilot: priority must be 1..=5".to_string());
        }
    }

    let mut updates: Vec<String> = Vec::new();
    let mut vals: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(v) = &req.name {
        updates.push("name = ?".into());
        vals.push(Box::new(v.clone()));
    }
    if let Some(v) = &req.description {
        updates.push("description = ?".into());
        vals.push(Box::new(v.clone()));
    }
    if let Some(v) = &req.agent_id {
        updates.push("agent_id = ?".into());
        vals.push(Box::new(v.clone()));
    }
    if let Some(v) = &req.project_id {
        updates.push("project_id = ?".into());
        vals.push(Box::new(v.clone()));
    }
    if let Some(v) = &req.task_title_template {
        updates.push("task_title_template = ?".into());
        vals.push(Box::new(v.clone()));
    }
    if let Some(v) = req.priority {
        updates.push("priority = ?".into());
        vals.push(Box::new(v));
    }
    if let Some(v) = &req.status {
        updates.push("status = ?".into());
        vals.push(Box::new(v.clone()));
    }
    if let Some(v) = &req.acceptance_mode {
        updates.push("acceptance_mode = ?".into());
        vals.push(Box::new(v.clone()));
    }
    if let Some(v) = &req.concurrency_policy {
        updates.push("concurrency_policy = ?".into());
        vals.push(Box::new(v.clone()));
    }

    if updates.is_empty() {
        return Err("update_autopilot: no fields to update".to_string());
    }

    updates.push("updated_at = datetime('now')".into());

    let sql = format!(
        "UPDATE autopilots SET {} WHERE id = ?",
        updates.join(", ")
    );
    vals.push(Box::new(id.clone()));

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let params_slice: Vec<&dyn rusqlite::ToSql> =
        vals.iter().map(|b| b.as_ref()).collect();

    let changed = conn
        .execute(&sql, params_slice.as_slice())
        .map_err(|e| format!("update_autopilot failed: {}", e))?;

    if changed == 0 {
        return Err(format!("update_autopilot: autopilot {} not found", id));
    }

    let read_sql = format!(
        "SELECT {} FROM autopilots WHERE id = ?",
        AUTOPILOT_COLUMNS
    );
    conn.query_row(&read_sql, [&id], row_to_autopilot)
        .map_err(|e| format!("update_autopilot readback failed: {}", e))
}

/// Convenience: flip an autopilot to 'paused' (keeps triggers intact but
/// prevents cron fires from creating proposals).
#[tauri::command]
pub fn pause_autopilot(
    id: String,
    db: State<'_, DbState>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let changed = conn
        .execute(
            "UPDATE autopilots SET status = 'paused', updated_at = datetime('now') WHERE id = ?",
            [&id],
        )
        .map_err(|e| format!("pause_autopilot failed: {}", e))?;

    if changed == 0 {
        return Err(format!("pause_autopilot: autopilot {} not found", id));
    }
    Ok(())
}

/// Soft-delete an autopilot (status='archived'). Hard-delete is not exposed
/// to avoid orphaning autopilot_runs with active task references.
#[tauri::command]
pub fn archive_autopilot(
    id: String,
    db: State<'_, DbState>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let changed = conn
        .execute(
            "UPDATE autopilots SET status = 'archived', updated_at = datetime('now') WHERE id = ?",
            [&id],
        )
        .map_err(|e| format!("archive_autopilot failed: {}", e))?;

    if changed == 0 {
        return Err(format!("archive_autopilot: autopilot {} not found", id));
    }
    Ok(())
}

// =============================================================================
// Fire / Accept / Dismiss — singleton system-sidecar control plane
// =============================================================================

#[derive(Clone, Copy)]
struct AutopilotControlTimeouts {
    ready: Duration,
    response: Duration,
}

struct AutopilotControlRequest {
    command: SidecarCommand,
    request_id: String,
    expected_ack_type: &'static str,
}

#[derive(Deserialize)]
struct AutopilotAcknowledgment {
    #[serde(rename = "type")]
    kind: String,
    id: String,
    success: bool,
    #[serde(default)]
    error: Option<String>,
}

fn build_fire_autopilot_request(
    autopilot_id: String,
) -> Result<AutopilotControlRequest, String> {
    if autopilot_id.is_empty() {
        return Err("fire_autopilot_now: autopilot_id is required".to_string());
    }
    let request_id = uuid::Uuid::new_v4().to_string();
    Ok(AutopilotControlRequest {
        command: SidecarCommand::FireAutopilot {
            id: request_id.clone(),
            autopilot_id,
            source: "manual".into(),
        },
        request_id,
        expected_ack_type: "autopilotFired",
    })
}

fn build_accept_autopilot_request(
    autopilot_run_id: String,
) -> Result<AutopilotControlRequest, String> {
    if autopilot_run_id.is_empty() {
        return Err("accept_autopilot_proposal: autopilot_run_id is required".to_string());
    }
    let request_id = uuid::Uuid::new_v4().to_string();
    Ok(AutopilotControlRequest {
        command: SidecarCommand::AcceptAutopilotProposal {
            id: request_id.clone(),
            autopilot_run_id,
        },
        request_id,
        expected_ack_type: "autopilotProposalAccepted",
    })
}

fn build_dismiss_autopilot_request(
    autopilot_run_id: String,
    reason: Option<String>,
) -> Result<AutopilotControlRequest, String> {
    if autopilot_run_id.is_empty() {
        return Err("dismiss_autopilot_proposal: autopilot_run_id is required".to_string());
    }
    let request_id = uuid::Uuid::new_v4().to_string();
    Ok(AutopilotControlRequest {
        command: SidecarCommand::DismissAutopilotProposal {
            id: request_id.clone(),
            autopilot_run_id,
            reason,
        },
        request_id,
        expected_ack_type: "autopilotProposalDismissed",
    })
}

fn map_autopilot_transport_error(error: String) -> String {
    if error.starts_with("CONTROL_INDETERMINATE:")
        || error == "CONTROL_UNAVAILABLE: response channel closed"
    {
        return format!(
            "Autopilot command outcome is unknown: {}. Refresh the run list before retrying.",
            error
        );
    }
    format!("Failed to send autopilot command: {}", error)
}

async fn forward_autopilot_request_with_timeouts(
    app_state: &AppState,
    request: AutopilotControlRequest,
    timeouts: AutopilotControlTimeouts,
) -> Result<(), String> {
    app_state
        .sidecar_registry
        .get_or_spawn(AUTOPILOT_CONTROL_SIDECAR_ID)
        .await
        .map_err(|error| format!("Failed to start autopilot service: {}", error))?;

    if !app_state
        .sidecar_registry
        .await_ready(AUTOPILOT_CONTROL_SIDECAR_ID, timeouts.ready)
        .await
    {
        return Err(
            "Autopilot service did not finish starting in time — please try again.".to_string(),
        );
    }

    let response = app_state
        .sidecar_registry
        .send_command_with_response(
            AUTOPILOT_CONTROL_SIDECAR_ID,
            request.command,
            &request.request_id,
            timeouts.response,
        )
        .await
        .map_err(map_autopilot_transport_error)?;

    let acknowledgment: AutopilotAcknowledgment = serde_json::from_value(response)
        .map_err(|error| format!("Malformed autopilot acknowledgment: {}", error))?;
    if acknowledgment.id != request.request_id {
        return Err("Malformed autopilot acknowledgment: request id mismatch".to_string());
    }
    if acknowledgment.kind != request.expected_ack_type {
        return Err(format!(
            "Received unexpected acknowledgment '{}' for autopilot command (expected '{}')",
            acknowledgment.kind, request.expected_ack_type
        ));
    }
    if !acknowledgment.success {
        return Err(format!(
            "Autopilot command failed: {}",
            acknowledgment
                .error
                .unwrap_or_else(|| "sidecar rejected the operation".to_string())
        ));
    }

    Ok(())
}

async fn forward_autopilot_request(
    app_state: &AppState,
    request: AutopilotControlRequest,
) -> Result<(), String> {
    forward_autopilot_request_with_timeouts(
        app_state,
        request,
        AutopilotControlTimeouts {
            ready: AUTOPILOT_READY_TIMEOUT,
            response: AUTOPILOT_RESPONSE_TIMEOUT,
        },
    )
    .await
}

/// Manually fire an autopilot ("Run now"). Sends one command to the singleton
/// system sidecar, which calls
/// `autopilot/runner.mjs::fireAutopilot` with source='manual'. The sidecar
/// acknowledges after its synchronous DB work commits. Any agent dispatch then
/// runs asynchronously and streams progress through task-run events.
#[tauri::command]
pub async fn fire_autopilot_now(
    autopilot_id: String,
    app_state: State<'_, AppState>,
) -> Result<(), String> {
    let request = build_fire_autopilot_request(autopilot_id)?;
    forward_autopilot_request(&app_state, request).await
}

/// Accept a 'proposed' autopilot_runs row. Sends one command to the singleton
/// system sidecar so
/// `autopilot/runner.mjs::acceptProposal` wires up para_tasks + para_task_runs
/// atomically, then schedules the real query dispatch asynchronously after the
/// transaction commits. Bus events still publish immediately for UI feedback.
#[tauri::command]
pub async fn accept_autopilot_proposal(
    autopilot_run_id: String,
    app_state: State<'_, AppState>,
) -> Result<(), String> {
    let request = build_accept_autopilot_request(autopilot_run_id)?;
    forward_autopilot_request(&app_state, request).await
}

/// Dismiss a 'proposed' autopilot_runs row through the singleton system sidecar.
#[tauri::command]
pub async fn dismiss_autopilot_proposal(
    autopilot_run_id: String,
    reason: Option<String>,
    app_state: State<'_, AppState>,
) -> Result<(), String> {
    let request = build_dismiss_autopilot_request(autopilot_run_id, reason)?;
    forward_autopilot_request(&app_state, request).await
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sidecar::SidecarHandle;
    use tokio::sync::mpsc;
    use tokio::time::Duration;

    const TEST_TIMEOUTS: AutopilotControlTimeouts = AutopilotControlTimeouts {
        ready: Duration::from_millis(25),
        response: Duration::from_millis(25),
    };

    async fn insert_ready_sidecar(
        state: &AppState,
        conversation_id: &str,
    ) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel(8);
        let handle =
            SidecarHandle::new_mock_with_command_tx(conversation_id.to_string(), tx);
        handle.mark_ready();
        state.sidecar_registry.insert(handle).await;
        rx
    }

    async fn execute_and_ack(
        state: &AppState,
        system_rx: &mut mpsc::Receiver<String>,
        request: AutopilotControlRequest,
        mut response: serde_json::Value,
    ) -> (Result<(), String>, serde_json::Value) {
        let send = forward_autopilot_request_with_timeouts(state, request, TEST_TIMEOUTS);
        let acknowledge = async {
            let payload: serde_json::Value = serde_json::from_str(
                &system_rx
                    .recv()
                    .await
                    .expect("system sidecar should receive the autopilot command"),
            )
            .unwrap();
            let request_id = payload["id"]
                .as_str()
                .expect("autopilot command should carry a request id")
                .to_string();
            response
                .as_object_mut()
                .expect("test response should be an object")
                .insert("id".into(), request_id.clone().into());
            assert!(
                state
                    .sidecar_registry
                    .route_control_response_for_test(
                        AUTOPILOT_CONTROL_SIDECAR_ID,
                        &request_id,
                        response,
                    )
                    .await
            );
            payload
        };

        tokio::join!(send, acknowledge)
    }

    #[tokio::test]
    async fn autopilot_request_builders_target_only_system_and_preserve_wire_schema() {
        let state = AppState::with_max_sidecars(5);
        let mut system_rx = insert_ready_sidecar(&state, "__system__").await;
        let mut chat_a_rx = insert_ready_sidecar(&state, "conversation-a").await;
        let mut chat_b_rx = insert_ready_sidecar(&state, "conversation-b").await;

        let (result, fire) = execute_and_ack(
            &state,
            &mut system_rx,
            build_fire_autopilot_request("auto_1".into()).unwrap(),
            serde_json::json!({
                "type": "autopilotFired",
                "success": true,
            }),
        )
        .await;
        result.unwrap();
        assert_eq!(fire["type"], "fireAutopilot");
        assert!(uuid::Uuid::parse_str(fire["id"].as_str().unwrap()).is_ok());
        assert_eq!(fire["autopilotId"], "auto_1");
        assert_eq!(fire["source"], "manual");

        let (result, accept) = execute_and_ack(
            &state,
            &mut system_rx,
            build_accept_autopilot_request("arun_1".into()).unwrap(),
            serde_json::json!({
                "type": "autopilotProposalAccepted",
                "success": true,
            }),
        )
        .await;
        result.unwrap();
        assert_eq!(accept["type"], "acceptAutopilotProposal");
        assert!(uuid::Uuid::parse_str(accept["id"].as_str().unwrap()).is_ok());
        assert_eq!(accept["autopilotRunId"], "arun_1");

        let (result, dismiss) = execute_and_ack(
            &state,
            &mut system_rx,
            build_dismiss_autopilot_request("arun_2".into(), Some("not now".into())).unwrap(),
            serde_json::json!({
                "type": "autopilotProposalDismissed",
                "success": true,
            }),
        )
        .await;
        result.unwrap();
        assert_eq!(dismiss["type"], "dismissAutopilotProposal");
        assert!(uuid::Uuid::parse_str(dismiss["id"].as_str().unwrap()).is_ok());
        assert_eq!(dismiss["autopilotRunId"], "arun_2");
        assert_eq!(dismiss["reason"], "not now");

        let (result, dismiss_without_reason) = execute_and_ack(
            &state,
            &mut system_rx,
            build_dismiss_autopilot_request("arun_3".into(), None).unwrap(),
            serde_json::json!({
                "type": "autopilotProposalDismissed",
                "success": true,
            }),
        )
        .await;
        result.unwrap();
        assert_eq!(dismiss_without_reason["autopilotRunId"], "arun_3");
        assert!(dismiss_without_reason.get("reason").is_none());

        assert!(matches!(
            system_rx.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        assert!(matches!(
            chat_a_rx.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
        assert!(matches!(
            chat_b_rx.try_recv(),
            Err(mpsc::error::TryRecvError::Empty)
        ));
    }

    #[tokio::test]
    async fn autopilot_command_reports_system_readiness_timeout() {
        let state = AppState::with_max_sidecars(1);
        let (tx, _rx) = mpsc::channel(1);
        let handle = SidecarHandle::new_mock_with_command_tx("__system__".into(), tx);
        state.sidecar_registry.insert(handle).await;

        let error = forward_autopilot_request_with_timeouts(
            &state,
            build_fire_autopilot_request("auto_1".into()).unwrap(),
            AutopilotControlTimeouts {
                ready: Duration::from_millis(1),
                response: Duration::from_millis(25),
            },
        )
        .await
        .unwrap_err();

        assert!(error.contains("did not finish starting in time"));
    }

    #[tokio::test]
    async fn autopilot_command_propagates_closed_system_channel() {
        let state = AppState::with_max_sidecars(1);
        let (tx, rx) = mpsc::channel(1);
        drop(rx);
        let handle = SidecarHandle::new_mock_with_command_tx("__system__".into(), tx);
        handle.mark_ready();
        state.sidecar_registry.insert(handle).await;

        let error = forward_autopilot_request_with_timeouts(
            &state,
            build_accept_autopilot_request("arun_1".into()).unwrap(),
            TEST_TIMEOUTS,
        )
        .await
        .unwrap_err();

        assert!(error.contains("Failed to send autopilot command"));
        assert!(error.contains("CONTROL_UNAVAILABLE"));
    }

    #[tokio::test]
    async fn autopilot_command_propagates_system_spawn_failure() {
        let state = AppState::with_max_sidecars(1);
        state
            .sidecar_registry
            .get_or_spawn("conversation-a")
            .await
            .unwrap();
        state
            .sidecar_registry
            .set_active_request("conversation-a", Some("query-a".into()))
            .await;

        let error = forward_autopilot_request_with_timeouts(
            &state,
            build_fire_autopilot_request("auto_1".into()).unwrap(),
            TEST_TIMEOUTS,
        )
        .await
        .unwrap_err();

        assert!(error.contains("Failed to start autopilot service"));
        assert!(error.contains("Maximum concurrent sessions"));
    }

    #[tokio::test]
    async fn autopilot_command_reports_indeterminate_response_timeout_without_retrying() {
        let state = AppState::with_max_sidecars(1);
        let _system_rx = insert_ready_sidecar(&state, "__system__").await;

        let error = forward_autopilot_request_with_timeouts(
            &state,
            build_fire_autopilot_request("auto_1".into()).unwrap(),
            AutopilotControlTimeouts {
                ready: Duration::from_millis(25),
                response: Duration::from_millis(1),
            },
        )
        .await
        .unwrap_err();

        assert!(error.contains("outcome is unknown"));
        assert!(error.contains("CONTROL_INDETERMINATE"));
    }

    #[tokio::test]
    async fn autopilot_command_propagates_negative_acknowledgment() {
        let state = AppState::with_max_sidecars(1);
        let mut system_rx = insert_ready_sidecar(&state, "__system__").await;
        let (result, _) = execute_and_ack(
            &state,
            &mut system_rx,
            build_accept_autopilot_request("arun_missing".into()).unwrap(),
            serde_json::json!({
                "type": "autopilotProposalAccepted",
                "success": false,
                "error": "proposal not found",
            }),
        )
        .await;

        let error = result.unwrap_err();
        assert!(error.contains("Autopilot command failed"));
        assert!(error.contains("proposal not found"));
    }

    #[tokio::test]
    async fn autopilot_command_rejects_wrong_or_malformed_acknowledgment() {
        let state = AppState::with_max_sidecars(1);
        let mut system_rx = insert_ready_sidecar(&state, "__system__").await;

        let (wrong_kind, _) = execute_and_ack(
            &state,
            &mut system_rx,
            build_fire_autopilot_request("auto_1".into()).unwrap(),
            serde_json::json!({
                "type": "autopilotProposalAccepted",
                "success": true,
            }),
        )
        .await;
        assert!(wrong_kind.unwrap_err().contains("unexpected acknowledgment"));

        let (malformed, _) = execute_and_ack(
            &state,
            &mut system_rx,
            build_fire_autopilot_request("auto_2".into()).unwrap(),
            serde_json::json!({
                "type": "autopilotFired",
            }),
        )
        .await;
        assert!(malformed.unwrap_err().contains("Malformed autopilot acknowledgment"));
    }

    #[test]
    fn autopilot_request_builders_reject_empty_ids() {
        assert!(build_fire_autopilot_request(String::new()).is_err());
        assert!(build_accept_autopilot_request(String::new()).is_err());
        assert!(build_dismiss_autopilot_request(String::new(), None).is_err());
    }

    #[test]
    fn gate_rejects_auto_without_opt_in() {
        let err = assert_auto_opt_in("auto", false).unwrap_err();
        assert!(err.contains("explicit_user_opt_in"));
    }

    #[test]
    fn gate_allows_auto_with_opt_in() {
        assert!(assert_auto_opt_in("auto", true).is_ok());
    }

    #[test]
    fn gate_allows_suggest_regardless_of_opt_in() {
        assert!(assert_auto_opt_in("suggest", false).is_ok());
        assert!(assert_auto_opt_in("suggest", true).is_ok());
    }

    #[test]
    fn validate_acceptance_mode_rejects_unknown() {
        assert!(validate_acceptance_mode("silent").is_err());
    }

    #[test]
    fn validate_concurrency_policy_accepts_all_three() {
        assert!(validate_concurrency_policy("skip").is_ok());
        assert!(validate_concurrency_policy("queue").is_ok());
        assert!(validate_concurrency_policy("replace").is_ok());
        assert!(validate_concurrency_policy("cancel").is_err());
    }

    #[test]
    fn autopilot_serializes_to_camel_case() {
        let ap = Autopilot {
            id: "auto_1".into(),
            name: "Daily Brief".into(),
            description: None,
            agent_id: "agent_planner".into(),
            project_id: None,
            task_title_template: "Morning brief for {{date}}".into(),
            priority: 3,
            status: "active".into(),
            acceptance_mode: "suggest".into(),
            concurrency_policy: "skip".into(),
            created_at: "2026-04-22T00:00:00Z".into(),
            updated_at: "2026-04-22T00:00:00Z".into(),
        };
        let json = serde_json::to_string(&ap).unwrap();
        assert!(json.contains("\"agentId\""));
        assert!(json.contains("\"taskTitleTemplate\""));
        assert!(json.contains("\"acceptanceMode\""));
        assert!(json.contains("\"concurrencyPolicy\""));
        assert!(!json.contains("agent_id"));
    }

    #[test]
    fn autopilot_run_serializes_to_camel_case() {
        let run = AutopilotRun {
            id: "arun_1".into(),
            autopilot_id: "auto_1".into(),
            trigger_id: Some("atrig_1".into()),
            source: "schedule".into(),
            status: "proposed".into(),
            proposed_title: "Test".into(),
            proposed_notes: None,
            task_id: None,
            task_run_id: None,
            triggered_at: "2026-04-22T00:00:00Z".into(),
            decided_at: None,
            completed_at: None,
            error: None,
        };
        let json = serde_json::to_string(&run).unwrap();
        assert!(json.contains("\"autopilotId\""));
        assert!(json.contains("\"triggerId\""));
        assert!(json.contains("\"proposedTitle\""));
        assert!(json.contains("\"taskRunId\""));
    }
}
