//! Cron Job CRUD Commands
//!
//! Tauri IPC commands for managing cron jobs and their run history.
//! Epic A6: Background Task Scheduling

use crate::db::DbState;
use crate::sidecar::CronServiceManager;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;
use tokio::sync::Mutex;

// =============================================================================
// Types
// =============================================================================

/// Cron job record from database (cron_jobs table)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CronJobRecord {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub schedule_kind: String,
    pub schedule_config: String,
    pub payload: String,
    pub project_id: Option<String>,
    pub area_id: Option<String>,
    pub enabled: bool,
    pub delete_after_run: bool,
    pub next_run_at: Option<String>,
    pub last_run_at: Option<String>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub last_duration_ms: Option<i64>,
    pub consecutive_errors: i64,
    pub running_at_ms: Option<i64>,
    pub permission_mode: String,
    pub approved_tools: String,
    pub max_budget_usd: Option<String>,
    pub max_consecutive_errors: i64,
    pub timeout_seconds: i64,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    // Trigger fields (Automations System)
    pub trigger_slug: Option<String>,
    pub trigger_id: Option<String>,
    pub trigger_config: Option<String>,
    pub trigger_status: Option<String>,
    pub trigger_cooldown_ms: Option<i64>,
    // Hybrid execution fields (Migration 0023)
    pub execution_mode: String,
    pub recipe_slug: Option<String>,
    pub recipe_inputs: String,
    // Service display (Migration 0025)
    pub services: String,
}

/// Cron run record from database (cron_runs table)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CronRunRecord {
    pub id: String,
    pub job_id: String,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub status: String,
    pub error: Option<String>,
    pub duration_ms: Option<i64>,
    pub sdk_session_id: Option<String>,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub cost_usd: Option<String>,
    pub summary: Option<String>,
    /// IMPL-4: Path to per-run JSONL artifact (Pi runs only).
    /// None for Claude-path runs or pre-IMPL-4 rows.
    pub events_jsonl_path: Option<String>,
    pub created_at: String,
}

/// Input for creating a new cron job (user-settable fields only)
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddCronJobInput {
    pub name: String,
    pub description: Option<String>,
    pub schedule_kind: String,
    pub schedule_config: String,
    pub payload: String,
    pub project_id: Option<String>,
    pub area_id: Option<String>,
    pub enabled: Option<bool>,
    pub delete_after_run: Option<bool>,
    pub permission_mode: Option<String>,
    pub approved_tools: Option<String>,
    pub max_budget_usd: Option<String>,
    pub max_consecutive_errors: Option<i64>,
    pub timeout_seconds: Option<i64>,
    // Trigger fields (Automations System)
    pub trigger_slug: Option<String>,
    pub trigger_config: Option<String>,
    pub trigger_cooldown_ms: Option<i64>,
    // Hybrid execution fields (Migration 0023)
    pub execution_mode: Option<String>,
    pub recipe_slug: Option<String>,
    pub recipe_inputs: Option<String>,
    // Service display (Migration 0025)
    pub services: Option<String>,
}

/// Input for updating an existing cron job (all fields optional for patching)
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCronJobInput {
    pub name: Option<String>,
    pub description: Option<String>,
    pub schedule_kind: Option<String>,
    pub schedule_config: Option<String>,
    pub payload: Option<String>,
    pub project_id: Option<String>,
    pub area_id: Option<String>,
    pub enabled: Option<bool>,
    pub delete_after_run: Option<bool>,
    pub next_run_at: Option<String>,
    pub permission_mode: Option<String>,
    pub approved_tools: Option<String>,
    pub max_budget_usd: Option<String>,
    pub max_consecutive_errors: Option<i64>,
    pub timeout_seconds: Option<i64>,
    // Trigger fields (Automations System)
    pub trigger_slug: Option<String>,
    pub trigger_config: Option<String>,
    pub trigger_cooldown_ms: Option<i64>,
    // Hybrid execution fields (Migration 0023)
    pub execution_mode: Option<String>,
    pub recipe_slug: Option<String>,
    pub recipe_inputs: Option<String>,
    // Service display (Migration 0025)
    pub services: Option<String>,
}

/// Filter options for listing cron jobs
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ListCronJobsFilter {
    pub enabled: Option<bool>,
    pub project_id: Option<String>,
    pub area_id: Option<String>,
}

// =============================================================================
// Helper: map a rusqlite Row to CronJobRecord
// =============================================================================

fn row_to_cron_job(row: &rusqlite::Row) -> rusqlite::Result<CronJobRecord> {
    Ok(CronJobRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        schedule_kind: row.get(3)?,
        schedule_config: row.get(4)?,
        payload: row.get(5)?,
        project_id: row.get(6)?,
        area_id: row.get(7)?,
        enabled: row.get(8)?,
        delete_after_run: row.get(9)?,
        next_run_at: row.get(10)?,
        last_run_at: row.get(11)?,
        last_status: row.get(12)?,
        last_error: row.get(13)?,
        last_duration_ms: row.get(14)?,
        consecutive_errors: row.get(15)?,
        running_at_ms: row.get(16)?,
        permission_mode: row.get(17)?,
        approved_tools: row.get(18)?,
        max_budget_usd: row.get(19)?,
        max_consecutive_errors: row.get(20)?,
        timeout_seconds: row.get(21)?,
        created_by: row.get(22)?,
        created_at: row.get(23)?,
        updated_at: row.get(24)?,
        trigger_slug: row.get(25)?,
        trigger_id: row.get(26)?,
        trigger_config: row.get(27)?,
        trigger_status: row.get(28)?,
        trigger_cooldown_ms: row.get(29)?,
        execution_mode: row.get(30)?,
        recipe_slug: row.get(31)?,
        recipe_inputs: row.get(32)?,
        services: row.get(33)?,
    })
}

/// SQL column list for SELECT queries on cron_jobs
const CRON_JOBS_COLUMNS: &str = r#"
    id, name, description, schedule_kind, schedule_config, payload,
    project_id, area_id, enabled, delete_after_run,
    next_run_at, last_run_at, last_status, last_error, last_duration_ms,
    consecutive_errors, running_at_ms,
    permission_mode, approved_tools, max_budget_usd,
    max_consecutive_errors, timeout_seconds,
    created_by, created_at, updated_at,
    trigger_slug, trigger_id, trigger_config, trigger_status, trigger_cooldown_ms,
    execution_mode, recipe_slug, recipe_inputs, services
"#;

// =============================================================================
// Commands
// =============================================================================

/// List cron jobs with optional filters
#[tauri::command]
pub fn cron_list_jobs(
    db: State<'_, DbState>,
    filter: Option<ListCronJobsFilter>,
) -> Result<Vec<CronJobRecord>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let filter = filter.unwrap_or_default();

    let mut where_clauses: Vec<String> = vec![];
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![];

    if let Some(enabled) = filter.enabled {
        where_clauses.push("enabled = ?".to_string());
        params.push(Box::new(enabled));
    }
    if let Some(ref project_id) = filter.project_id {
        where_clauses.push("project_id = ?".to_string());
        params.push(Box::new(project_id.clone()));
    }
    if let Some(ref area_id) = filter.area_id {
        where_clauses.push("area_id = ?".to_string());
        params.push(Box::new(area_id.clone()));
    }

    let where_sql = if where_clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", where_clauses.join(" AND "))
    };

    let sql = format!(
        "SELECT {} FROM cron_jobs {} ORDER BY next_run_at ASC NULLS LAST",
        CRON_JOBS_COLUMNS, where_sql
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed to prepare cron_list_jobs query: {}", e))?;

    let jobs = stmt
        .query_map(
            rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
            |row| row_to_cron_job(row),
        )
        .map_err(|e| format!("Failed to query cron jobs: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to collect cron jobs: {}", e))?;

    Ok(jobs)
}

/// Get a single cron job by ID
#[tauri::command]
pub fn cron_get_job(
    db: State<'_, DbState>,
    job_id: String,
) -> Result<CronJobRecord, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let sql = format!(
        "SELECT {} FROM cron_jobs WHERE id = ?1",
        CRON_JOBS_COLUMNS
    );

    conn.query_row(&sql, rusqlite::params![job_id], |row| row_to_cron_job(row))
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                format!("Cron job not found: {}", job_id)
            }
            _ => format!("Failed to get cron job: {}", e),
        })
}

/// Add a new cron job
#[tauri::command]
pub async fn cron_add_job(
    db: State<'_, DbState>,
    job: AddCronJobInput,
    cron_manager: State<'_, Arc<Mutex<CronServiceManager>>>,
) -> Result<CronJobRecord, String> {
    let id = format!("cjob_{}", &uuid::Uuid::new_v4().to_string()[..12]);
    let now = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();

    let enabled = job.enabled.unwrap_or(true);
    let delete_after_run = job.delete_after_run.unwrap_or(false);
    let permission_mode = job.permission_mode.unwrap_or_else(|| "restricted".to_string());
    let approved_tools = job.approved_tools.unwrap_or_else(|| "[]".to_string());
    let max_consecutive_errors = job.max_consecutive_errors.unwrap_or(10);
    let timeout_seconds = job.timeout_seconds.unwrap_or(600);
    let trigger_config = job.trigger_config.unwrap_or_else(|| "{}".to_string());
    let trigger_cooldown_ms = job.trigger_cooldown_ms.unwrap_or(60000);

    let result = {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;

        conn.execute(
            r#"
            INSERT INTO cron_jobs (
                id, name, description, schedule_kind, schedule_config, payload,
                project_id, area_id, enabled, delete_after_run,
                permission_mode, approved_tools, max_budget_usd,
                max_consecutive_errors, timeout_seconds,
                consecutive_errors, created_by, created_at, updated_at,
                trigger_slug, trigger_config, trigger_cooldown_ms,
                execution_mode, recipe_slug, recipe_inputs, services
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6,
                ?7, ?8, ?9, ?10,
                ?11, ?12, ?13,
                ?14, ?15,
                0, 'user', ?16, ?16,
                ?17, ?18, ?19,
                ?20, ?21, ?22, ?23
            )
            "#,
            rusqlite::params![
                id,
                job.name,
                job.description,
                job.schedule_kind,
                job.schedule_config,
                job.payload,
                job.project_id,
                job.area_id,
                enabled,
                delete_after_run,
                permission_mode,
                approved_tools,
                job.max_budget_usd,
                max_consecutive_errors,
                timeout_seconds,
                now,
                job.trigger_slug,
                trigger_config,
                trigger_cooldown_ms,
                job.execution_mode.unwrap_or_else(|| "agent".to_string()),
                job.recipe_slug,
                job.recipe_inputs.unwrap_or_else(|| "{}".to_string()),
                job.services.unwrap_or_else(|| "[]".to_string()),
            ],
        )
        .map_err(|e| format!("Failed to insert cron job: {}", e))?;

        // Return the inserted record
        let select_sql = format!(
            "SELECT {} FROM cron_jobs WHERE id = ?1",
            CRON_JOBS_COLUMNS
        );

        conn.query_row(&select_sql, rusqlite::params![id], |row| {
            row_to_cron_job(row)
        })
        .map_err(|e| format!("Failed to read back inserted cron job: {}", e))?
    }; // conn dropped here before async operation

    // Notify cron service to re-arm timer
    let mgr = cron_manager.lock().await;
    mgr.send_command(serde_json::json!({
        "type": "sync",
        "action": "create",
        "jobId": id
    })).await.unwrap_or_else(|e| {
        eprintln!("[cron] sync command failed: {}", e);
    });
    drop(mgr);

    Ok(result)
}

/// Update an existing cron job (partial patch)
#[tauri::command]
pub async fn cron_update_job(
    db: State<'_, DbState>,
    job_id: String,
    patch: UpdateCronJobInput,
    cron_manager: State<'_, Arc<Mutex<CronServiceManager>>>,
) -> Result<CronJobRecord, String> {
    let result = {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;

        let mut updates = vec!["updated_at = ?".to_string()];
        let now = chrono::Utc::now()
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string();
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(now)];

        if let Some(ref name) = patch.name {
            updates.push("name = ?".to_string());
            params.push(Box::new(name.clone()));
        }
        if let Some(ref description) = patch.description {
            updates.push("description = ?".to_string());
            params.push(Box::new(description.clone()));
        }
        if let Some(ref schedule_kind) = patch.schedule_kind {
            updates.push("schedule_kind = ?".to_string());
            params.push(Box::new(schedule_kind.clone()));
        }
        if let Some(ref schedule_config) = patch.schedule_config {
            updates.push("schedule_config = ?".to_string());
            params.push(Box::new(schedule_config.clone()));
        }
        if let Some(ref payload) = patch.payload {
            updates.push("payload = ?".to_string());
            params.push(Box::new(payload.clone()));
        }
        if let Some(ref project_id) = patch.project_id {
            updates.push("project_id = ?".to_string());
            params.push(Box::new(project_id.clone()));
        }
        if let Some(ref area_id) = patch.area_id {
            updates.push("area_id = ?".to_string());
            params.push(Box::new(area_id.clone()));
        }
        if let Some(enabled) = patch.enabled {
            updates.push("enabled = ?".to_string());
            params.push(Box::new(enabled));
        }
        if let Some(delete_after_run) = patch.delete_after_run {
            updates.push("delete_after_run = ?".to_string());
            params.push(Box::new(delete_after_run));
        }
        if let Some(ref next_run_at) = patch.next_run_at {
            updates.push("next_run_at = ?".to_string());
            params.push(Box::new(next_run_at.clone()));
        } else if patch.schedule_kind.is_some() || patch.schedule_config.is_some() {
            // Schedule changed without an explicit next_run_at: NULL it so the
            // sidecar sync handler recomputes from the new schedule. Otherwise
            // the OLD fire time stays armed until it next fires (schedule math
            // lives in the sidecar, not here).
            updates.push("next_run_at = NULL".to_string());
        }
        if let Some(ref permission_mode) = patch.permission_mode {
            updates.push("permission_mode = ?".to_string());
            params.push(Box::new(permission_mode.clone()));
        }
        if let Some(ref approved_tools) = patch.approved_tools {
            updates.push("approved_tools = ?".to_string());
            params.push(Box::new(approved_tools.clone()));
        }
        if let Some(ref max_budget_usd) = patch.max_budget_usd {
            updates.push("max_budget_usd = ?".to_string());
            params.push(Box::new(max_budget_usd.clone()));
        }
        if let Some(max_consecutive_errors) = patch.max_consecutive_errors {
            updates.push("max_consecutive_errors = ?".to_string());
            params.push(Box::new(max_consecutive_errors));
        }
        if let Some(timeout_seconds) = patch.timeout_seconds {
            updates.push("timeout_seconds = ?".to_string());
            params.push(Box::new(timeout_seconds));
        }
        if let Some(ref trigger_slug) = patch.trigger_slug {
            updates.push("trigger_slug = ?".to_string());
            params.push(Box::new(trigger_slug.clone()));
        }
        if let Some(ref trigger_config) = patch.trigger_config {
            updates.push("trigger_config = ?".to_string());
            params.push(Box::new(trigger_config.clone()));
        }
        if let Some(trigger_cooldown_ms) = patch.trigger_cooldown_ms {
            updates.push("trigger_cooldown_ms = ?".to_string());
            params.push(Box::new(trigger_cooldown_ms));
        }
        if let Some(ref execution_mode) = patch.execution_mode {
            updates.push("execution_mode = ?".to_string());
            params.push(Box::new(execution_mode.clone()));
        }
        if let Some(ref recipe_slug) = patch.recipe_slug {
            updates.push("recipe_slug = ?".to_string());
            params.push(Box::new(recipe_slug.clone()));
        }
        if let Some(ref recipe_inputs) = patch.recipe_inputs {
            updates.push("recipe_inputs = ?".to_string());
            params.push(Box::new(recipe_inputs.clone()));
        }
        if let Some(ref services) = patch.services {
            updates.push("services = ?".to_string());
            params.push(Box::new(services.clone()));
        }

        // Add job_id as last param for WHERE clause
        params.push(Box::new(job_id.clone()));

        let sql = format!(
            "UPDATE cron_jobs SET {} WHERE id = ?",
            updates.join(", ")
        );

        let affected = conn
            .execute(
                &sql,
                rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
            )
            .map_err(|e| format!("Failed to update cron job: {}", e))?;

        if affected == 0 {
            return Err(format!("Cron job not found: {}", job_id));
        }

        // Return the updated record
        let select_sql = format!(
            "SELECT {} FROM cron_jobs WHERE id = ?1",
            CRON_JOBS_COLUMNS
        );

        conn.query_row(&select_sql, rusqlite::params![job_id], |row| {
            row_to_cron_job(row)
        })
        .map_err(|e| format!("Failed to read back updated cron job: {}", e))?
    }; // conn dropped here before async operation

    // Notify cron service to re-arm timer
    let mgr = cron_manager.lock().await;
    mgr.send_command(serde_json::json!({
        "type": "sync",
        "action": "update",
        "jobId": job_id
    })).await.unwrap_or_else(|e| {
        eprintln!("[cron] sync command failed: {}", e);
    });
    drop(mgr);

    Ok(result)
}

/// Remove a cron job (CASCADE deletes associated runs)
#[tauri::command]
pub async fn cron_remove_job(
    db: State<'_, DbState>,
    job_id: String,
    cron_manager: State<'_, Arc<Mutex<CronServiceManager>>>,
) -> Result<(), String> {
    {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;

        // Manually delete runs first since SQLite FK CASCADE requires PRAGMA foreign_keys = ON
        conn.execute(
            "DELETE FROM cron_runs WHERE job_id = ?1",
            rusqlite::params![job_id],
        )
        .map_err(|e| format!("Failed to delete cron runs for job: {}", e))?;

        let affected = conn
            .execute(
                "DELETE FROM cron_jobs WHERE id = ?1",
                rusqlite::params![job_id],
            )
            .map_err(|e| format!("Failed to delete cron job: {}", e))?;

        if affected == 0 {
            return Err(format!("Cron job not found: {}", job_id));
        }
    } // conn dropped here before async operation

    // Notify cron service to re-arm timer
    let mgr = cron_manager.lock().await;
    mgr.send_command(serde_json::json!({
        "type": "sync",
        "action": "delete",
        "jobId": job_id
    })).await.unwrap_or_else(|e| {
        eprintln!("[cron] sync command failed: {}", e);
    });
    drop(mgr);

    Ok(())
}

/// List run history for a cron job
#[tauri::command]
pub fn cron_list_runs(
    db: State<'_, DbState>,
    job_id: String,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<CronRunRecord>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let limit = limit.unwrap_or(50);
    let offset = offset.unwrap_or(0);

    let mut stmt = conn
        .prepare(
            r#"
            SELECT id, job_id, started_at, completed_at, status, error,
                   duration_ms, sdk_session_id, input_tokens, output_tokens,
                   cost_usd, summary, events_jsonl_path, created_at
            FROM cron_runs
            WHERE job_id = ?1
            ORDER BY started_at DESC
            LIMIT ?2 OFFSET ?3
            "#,
        )
        .map_err(|e| format!("Failed to prepare cron_list_runs query: {}", e))?;

    let runs = stmt
        .query_map(rusqlite::params![job_id, limit, offset], |row| {
            Ok(CronRunRecord {
                id: row.get(0)?,
                job_id: row.get(1)?,
                started_at: row.get(2)?,
                completed_at: row.get(3)?,
                status: row.get(4)?,
                error: row.get(5)?,
                duration_ms: row.get(6)?,
                sdk_session_id: row.get(7)?,
                input_tokens: row.get(8)?,
                output_tokens: row.get(9)?,
                cost_usd: row.get(10)?,
                summary: row.get(11)?,
                events_jsonl_path: row.get(12)?,
                created_at: row.get(13)?,
            })
        })
        .map_err(|e| format!("Failed to query cron runs: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to collect cron runs: {}", e))?;

    Ok(runs)
}

/// IMPL-4: Load the persisted event timeline for a single cron run.
///
/// Reads the per-run JSONL artifact pointed to by `cron_runs.events_jsonl_path`
/// (written by the Pi branch of cron/executor.mjs via createCronEmit) and
/// returns the events as an array of JSON values. CronRunHistory calls this
/// for completed runs to replay the timeline — live runs subscribe to
/// `cronRunEvent` IPC instead.
///
/// Returns an empty array when:
///   - The run has no events_jsonl_path (Claude-path run or pre-IMPL-4 row)
///   - The file has been pruned (older than 30 days) or is missing
///
/// Returns an error only when the run_id doesn't exist in cron_runs.
#[tauri::command]
pub fn get_cron_run_events(
    db: State<'_, DbState>,
    run_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Resolve events_jsonl_path for the run. Returning None for missing-run
    // vs. path-is-NULL lets the caller distinguish "unknown run" (error) from
    // "no events" (empty timeline is fine).
    let row: Option<Option<String>> = conn
        .query_row(
            "SELECT events_jsonl_path FROM cron_runs WHERE id = ?1",
            rusqlite::params![run_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(format!("Failed to query cron_runs: {}", other)),
        })?;

    let events_path = match row {
        None => return Err(format!("Cron run {} not found", run_id)),
        Some(None) => return Ok(Vec::new()), // No events captured for this run
        Some(Some(path)) => path,
    };

    // Release DB lock before disk I/O — the JSONL could be large (long runs
    // with many tool calls) and we don't want to hold the conn across a slow
    // read.
    drop(conn);

    let contents = match std::fs::read_to_string(&events_path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // File was pruned or sidecar never flushed it — return empty so
            // the UI shows "no events recorded" instead of an error.
            return Ok(Vec::new());
        }
        Err(e) => {
            return Err(format!(
                "Failed to read cron-run-events file {}: {}",
                events_path, e
            ))
        }
    };

    // JSONL = one event per line. Skip blank lines and lines that fail to
    // parse (we'd rather show 99 good events than fail the whole replay).
    let mut events = Vec::new();
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<serde_json::Value>(trimmed) {
            Ok(v) => events.push(v),
            Err(_) => continue,
        }
    }

    Ok(events)
}

// =============================================================================
// Run Now
// =============================================================================

/// Trigger immediate execution of a cron job via the cron service process
#[tauri::command]
pub async fn cron_run_now(
    job_id: String,
    cron_manager: State<'_, Arc<Mutex<CronServiceManager>>>,
) -> Result<(), String> {
    let command = serde_json::json!({
        "type": "runNow",
        "jobId": job_id
    });

    let mgr = cron_manager.lock().await;
    mgr.send_command(command).await
}

/// Cancel a running cron job by sending cancelJob to the cron service process
#[tauri::command]
pub async fn cron_cancel_run(
    job_id: String,
    cron_manager: State<'_, Arc<Mutex<CronServiceManager>>>,
) -> Result<(), String> {
    let command = serde_json::json!({
        "type": "cancelJob",
        "jobId": job_id
    });

    let mgr = cron_manager.lock().await;
    mgr.send_command(command).await
}

// =============================================================================
// Stale Run Cleanup
// =============================================================================

/// Clean up stale runs (running > 15 minutes with no completion).
/// Returns the number of runs marked as error.
#[tauri::command]
pub fn cron_cleanup_stale_runs(
    db: State<'_, DbState>,
) -> Result<u64, String> {
    let conn = db.conn.lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let threshold = (chrono::Utc::now() - chrono::Duration::minutes(15))
        .format("%Y-%m-%dT%H:%M:%SZ").to_string();

    let affected = conn.execute(
        "UPDATE cron_runs SET status = 'error', error = 'Stale: cleaned up manually', completed_at = ?1 WHERE status = 'running' AND started_at < ?2",
        rusqlite::params![now, threshold],
    ).map_err(|e| format!("Failed to cleanup stale runs: {}", e))?;

    Ok(affected as u64)
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    // -------------------------------------------------------------------------
    // Serde serialization tests (camelCase IPC compliance)
    // -------------------------------------------------------------------------

    #[test]
    fn test_cron_job_record_serializes_to_camel_case() {
        let record = CronJobRecord {
            id: "cjob_abc123".to_string(),
            name: "Daily backup".to_string(),
            description: Some("Back up user data".to_string()),
            schedule_kind: "cron".to_string(),
            schedule_config: r#"{"cron":"0 2 * * *"}"#.to_string(),
            payload: r#"{"task":"backup"}"#.to_string(),
            project_id: Some("proj_123".to_string()),
            area_id: None,
            enabled: true,
            delete_after_run: false,
            next_run_at: Some("2026-02-11T02:00:00Z".to_string()),
            last_run_at: Some("2026-02-10T02:00:00Z".to_string()),
            last_status: Some("ok".to_string()),
            last_error: None,
            last_duration_ms: Some(1500),
            consecutive_errors: 0,
            running_at_ms: None,
            permission_mode: "restricted".to_string(),
            approved_tools: "[]".to_string(),
            max_budget_usd: None,
            max_consecutive_errors: 10,
            timeout_seconds: 600,
            created_by: "user".to_string(),
            created_at: "2026-02-10T00:00:00Z".to_string(),
            updated_at: "2026-02-10T00:00:00Z".to_string(),
            trigger_slug: None,
            trigger_id: None,
            trigger_config: Some("{}".to_string()),
            trigger_status: None,
            trigger_cooldown_ms: Some(60000),
            execution_mode: "sdk".to_string(),
            recipe_slug: None,
            recipe_inputs: "{}".to_string(),
            services: "[]".to_string(),
        };

        let json = serde_json::to_string(&record).unwrap();

        // Multi-word fields must be camelCase for IPC
        assert!(json.contains("\"scheduleKind\""), "expected camelCase scheduleKind");
        assert!(json.contains("\"scheduleConfig\""), "expected camelCase scheduleConfig");
        assert!(json.contains("\"projectId\""), "expected camelCase projectId");
        assert!(json.contains("\"areaId\""), "expected camelCase areaId");
        assert!(json.contains("\"deleteAfterRun\""), "expected camelCase deleteAfterRun");
        assert!(json.contains("\"nextRunAt\""), "expected camelCase nextRunAt");
        assert!(json.contains("\"lastRunAt\""), "expected camelCase lastRunAt");
        assert!(json.contains("\"lastStatus\""), "expected camelCase lastStatus");
        assert!(json.contains("\"lastDurationMs\""), "expected camelCase lastDurationMs");
        assert!(json.contains("\"consecutiveErrors\""), "expected camelCase consecutiveErrors");
        assert!(json.contains("\"runningAtMs\""), "expected camelCase runningAtMs");
        assert!(json.contains("\"permissionMode\""), "expected camelCase permissionMode");
        assert!(json.contains("\"approvedTools\""), "expected camelCase approvedTools");
        assert!(json.contains("\"maxBudgetUsd\""), "expected camelCase maxBudgetUsd");
        assert!(json.contains("\"maxConsecutiveErrors\""), "expected camelCase maxConsecutiveErrors");
        assert!(json.contains("\"timeoutSeconds\""), "expected camelCase timeoutSeconds");
        assert!(json.contains("\"createdBy\""), "expected camelCase createdBy");
        assert!(json.contains("\"createdAt\""), "expected camelCase createdAt");
        assert!(json.contains("\"updatedAt\""), "expected camelCase updatedAt");
    }

    #[test]
    fn test_cron_job_record_serializes_option_none_as_null() {
        let record = CronJobRecord {
            id: "cjob_abc123".to_string(),
            name: "Test".to_string(),
            description: None,
            schedule_kind: "at".to_string(),
            schedule_config: "{}".to_string(),
            payload: "{}".to_string(),
            project_id: None,
            area_id: None,
            enabled: true,
            delete_after_run: false,
            next_run_at: None,
            last_run_at: None,
            last_status: None,
            last_error: None,
            last_duration_ms: None,
            consecutive_errors: 0,
            running_at_ms: None,
            permission_mode: "restricted".to_string(),
            approved_tools: "[]".to_string(),
            max_budget_usd: None,
            max_consecutive_errors: 10,
            timeout_seconds: 600,
            created_by: "user".to_string(),
            created_at: "2026-02-10T00:00:00Z".to_string(),
            updated_at: "2026-02-10T00:00:00Z".to_string(),
            trigger_slug: None,
            trigger_id: None,
            trigger_config: None,
            trigger_status: None,
            trigger_cooldown_ms: None,
            execution_mode: "sdk".to_string(),
            recipe_slug: None,
            recipe_inputs: "{}".to_string(),
            services: "[]".to_string(),
        };

        let json = serde_json::to_string(&record).unwrap();

        assert!(json.contains("\"description\":null"), "None should serialize as null");
        assert!(json.contains("\"projectId\":null"), "None should serialize as null");
        assert!(json.contains("\"lastError\":null"), "None should serialize as null");
        assert!(json.contains("\"triggerSlug\":null"), "None should serialize as null");
        assert!(json.contains("\"triggerId\":null"), "None should serialize as null");
    }

    #[test]
    fn test_cron_run_record_serializes_to_camel_case() {
        let record = CronRunRecord {
            id: "crun_abc123".to_string(),
            job_id: "cjob_abc123".to_string(),
            started_at: "2026-02-10T02:00:00Z".to_string(),
            completed_at: Some("2026-02-10T02:00:02Z".to_string()),
            status: "ok".to_string(),
            error: None,
            duration_ms: Some(2000),
            sdk_session_id: Some("sess_abc".to_string()),
            input_tokens: Some(1000),
            output_tokens: Some(500),
            cost_usd: Some("0.012".to_string()),
            summary: Some("Backup completed".to_string()),
            events_jsonl_path: Some("/tmp/cron-run-events/abc.jsonl".to_string()),
            created_at: "2026-02-10T02:00:00Z".to_string(),
        };

        let json = serde_json::to_string(&record).unwrap();

        assert!(json.contains("\"jobId\""), "expected camelCase jobId");
        assert!(json.contains("\"startedAt\""), "expected camelCase startedAt");
        assert!(json.contains("\"completedAt\""), "expected camelCase completedAt");
        assert!(json.contains("\"durationMs\""), "expected camelCase durationMs");
        assert!(json.contains("\"sdkSessionId\""), "expected camelCase sdkSessionId");
        assert!(json.contains("\"inputTokens\""), "expected camelCase inputTokens");
        assert!(json.contains("\"outputTokens\""), "expected camelCase outputTokens");
        assert!(json.contains("\"costUsd\""), "expected camelCase costUsd");
        assert!(json.contains("\"eventsJsonlPath\""), "expected camelCase eventsJsonlPath");
        assert!(json.contains("\"createdAt\""), "expected camelCase createdAt");
    }

    #[test]
    fn test_add_cron_job_input_deserializes_from_camel_case() {
        let json = r#"{
            "name": "Daily backup",
            "scheduleKind": "cron",
            "scheduleConfig": "{\"cron\":\"0 2 * * *\"}",
            "payload": "{\"task\":\"backup\"}",
            "projectId": "proj_123",
            "enabled": false,
            "deleteAfterRun": true,
            "permissionMode": "preapproved",
            "approvedTools": "[\"Read\",\"Write\"]",
            "maxBudgetUsd": "1.50",
            "maxConsecutiveErrors": 5,
            "timeoutSeconds": 120
        }"#;

        let input: AddCronJobInput = serde_json::from_str(json).unwrap();

        assert_eq!(input.name, "Daily backup");
        assert_eq!(input.schedule_kind, "cron");
        assert_eq!(input.project_id, Some("proj_123".to_string()));
        assert_eq!(input.enabled, Some(false));
        assert_eq!(input.delete_after_run, Some(true));
        assert_eq!(input.permission_mode, Some("preapproved".to_string()));
        assert_eq!(input.max_consecutive_errors, Some(5));
        assert_eq!(input.timeout_seconds, Some(120));
    }

    #[test]
    fn test_add_cron_job_input_minimal_fields() {
        let json = r#"{
            "name": "Quick task",
            "scheduleKind": "at",
            "scheduleConfig": "{\"at\":\"2026-02-11T10:00:00Z\"}",
            "payload": "{}"
        }"#;

        let input: AddCronJobInput = serde_json::from_str(json).unwrap();

        assert_eq!(input.name, "Quick task");
        assert_eq!(input.schedule_kind, "at");
        assert!(input.description.is_none());
        assert!(input.project_id.is_none());
        assert!(input.area_id.is_none());
        assert!(input.enabled.is_none());
        assert!(input.delete_after_run.is_none());
        assert!(input.permission_mode.is_none());
        assert!(input.approved_tools.is_none());
        assert!(input.max_budget_usd.is_none());
        assert!(input.max_consecutive_errors.is_none());
        assert!(input.timeout_seconds.is_none());
    }

    #[test]
    fn test_update_cron_job_input_partial_patch() {
        let json = r#"{"name": "New name", "enabled": false}"#;

        let input: UpdateCronJobInput = serde_json::from_str(json).unwrap();

        assert_eq!(input.name, Some("New name".to_string()));
        assert_eq!(input.enabled, Some(false));
        // All other fields should be None
        assert!(input.description.is_none());
        assert!(input.schedule_kind.is_none());
        assert!(input.schedule_config.is_none());
        assert!(input.payload.is_none());
        assert!(input.project_id.is_none());
        assert!(input.area_id.is_none());
        assert!(input.delete_after_run.is_none());
        assert!(input.next_run_at.is_none());
        assert!(input.permission_mode.is_none());
        assert!(input.approved_tools.is_none());
        assert!(input.max_budget_usd.is_none());
        assert!(input.max_consecutive_errors.is_none());
        assert!(input.timeout_seconds.is_none());
    }

    #[test]
    fn test_update_cron_job_input_empty_patch() {
        let json = r#"{}"#;

        let input: UpdateCronJobInput = serde_json::from_str(json).unwrap();

        assert!(input.name.is_none());
        assert!(input.enabled.is_none());
    }

    #[test]
    fn test_list_cron_jobs_filter_deserializes() {
        let json = r#"{"enabled": true, "projectId": "proj_abc"}"#;

        let filter: ListCronJobsFilter = serde_json::from_str(json).unwrap();

        assert_eq!(filter.enabled, Some(true));
        assert_eq!(filter.project_id, Some("proj_abc".to_string()));
        assert!(filter.area_id.is_none());
    }

    #[test]
    fn test_list_cron_jobs_filter_empty() {
        let json = r#"{}"#;

        let filter: ListCronJobsFilter = serde_json::from_str(json).unwrap();

        assert!(filter.enabled.is_none());
        assert!(filter.project_id.is_none());
        assert!(filter.area_id.is_none());
    }

    #[test]
    fn test_list_cron_jobs_filter_default() {
        let filter = ListCronJobsFilter::default();

        assert!(filter.enabled.is_none());
        assert!(filter.project_id.is_none());
        assert!(filter.area_id.is_none());
    }

    // -------------------------------------------------------------------------
    // Roundtrip tests (serialize -> deserialize)
    // -------------------------------------------------------------------------

    #[test]
    fn test_cron_job_record_roundtrip() {
        let record = CronJobRecord {
            id: "cjob_test12345".to_string(),
            name: "Test Job".to_string(),
            description: Some("A test job".to_string()),
            schedule_kind: "every".to_string(),
            schedule_config: r#"{"interval":"1h"}"#.to_string(),
            payload: r#"{"action":"test"}"#.to_string(),
            project_id: None,
            area_id: Some("area_health".to_string()),
            enabled: true,
            delete_after_run: false,
            next_run_at: Some("2026-02-11T00:00:00Z".to_string()),
            last_run_at: None,
            last_status: None,
            last_error: None,
            last_duration_ms: None,
            consecutive_errors: 0,
            running_at_ms: None,
            permission_mode: "restricted".to_string(),
            approved_tools: "[]".to_string(),
            max_budget_usd: Some("5.00".to_string()),
            max_consecutive_errors: 10,
            timeout_seconds: 600,
            created_by: "user".to_string(),
            created_at: "2026-02-10T00:00:00Z".to_string(),
            updated_at: "2026-02-10T00:00:00Z".to_string(),
            trigger_slug: Some("GMAIL_NEW_EMAIL".to_string()),
            trigger_id: Some("trig_abc123".to_string()),
            trigger_config: Some(r#"{"label":"inbox"}"#.to_string()),
            trigger_status: Some("active".to_string()),
            trigger_cooldown_ms: Some(30000),
            execution_mode: "recipe".to_string(),
            recipe_slug: Some("daily-summary".to_string()),
            recipe_inputs: r#"{"key":"value"}"#.to_string(),
            services: r#"["gmail","calendar"]"#.to_string(),
        };

        let json = serde_json::to_string(&record).unwrap();
        let deserialized: CronJobRecord = serde_json::from_str(&json).unwrap();

        assert_eq!(deserialized.id, record.id);
        assert_eq!(deserialized.name, record.name);
        assert_eq!(deserialized.schedule_kind, record.schedule_kind);
        assert_eq!(deserialized.enabled, record.enabled);
        assert_eq!(deserialized.area_id, record.area_id);
        assert_eq!(deserialized.max_budget_usd, record.max_budget_usd);
        assert_eq!(deserialized.trigger_slug, record.trigger_slug);
        assert_eq!(deserialized.trigger_id, record.trigger_id);
        assert_eq!(deserialized.trigger_config, record.trigger_config);
        assert_eq!(deserialized.trigger_status, record.trigger_status);
        assert_eq!(deserialized.trigger_cooldown_ms, record.trigger_cooldown_ms);
    }

    #[test]
    fn test_cron_run_record_roundtrip() {
        let record = CronRunRecord {
            id: "crun_test12345".to_string(),
            job_id: "cjob_abc123".to_string(),
            started_at: "2026-02-10T02:00:00Z".to_string(),
            completed_at: None,
            status: "running".to_string(),
            error: None,
            duration_ms: None,
            sdk_session_id: None,
            input_tokens: None,
            output_tokens: None,
            cost_usd: None,
            summary: None,
            events_jsonl_path: None,
            created_at: "2026-02-10T02:00:00Z".to_string(),
        };

        let json = serde_json::to_string(&record).unwrap();
        let deserialized: CronRunRecord = serde_json::from_str(&json).unwrap();

        assert_eq!(deserialized.id, record.id);
        assert_eq!(deserialized.job_id, record.job_id);
        assert_eq!(deserialized.status, record.status);
        assert!(deserialized.completed_at.is_none());
        assert!(deserialized.events_jsonl_path.is_none());
    }

    // -------------------------------------------------------------------------
    // Sync command JSON format tests
    // -------------------------------------------------------------------------

    #[test]
    fn test_sync_command_create_json_format() {
        let job_id = "cjob_abc123def4";
        let cmd = serde_json::json!({
            "type": "sync",
            "action": "create",
            "jobId": job_id
        });

        assert_eq!(cmd["type"], "sync");
        assert_eq!(cmd["action"], "create");
        assert_eq!(cmd["jobId"], "cjob_abc123def4");
    }

    #[test]
    fn test_sync_command_update_json_format() {
        let job_id = "cjob_xyz789abcd".to_string();
        let cmd = serde_json::json!({
            "type": "sync",
            "action": "update",
            "jobId": job_id
        });

        assert_eq!(cmd["type"], "sync");
        assert_eq!(cmd["action"], "update");
        assert_eq!(cmd["jobId"], "cjob_xyz789abcd");
    }

    #[test]
    fn test_sync_command_delete_json_format() {
        let job_id = "cjob_del456efgh".to_string();
        let cmd = serde_json::json!({
            "type": "sync",
            "action": "delete",
            "jobId": job_id
        });

        assert_eq!(cmd["type"], "sync");
        assert_eq!(cmd["action"], "delete");
        assert_eq!(cmd["jobId"], "cjob_del456efgh");
    }

    #[test]
    fn test_sync_command_matches_run_now_structure() {
        // Verify sync commands use the same JSON structure pattern as runNow
        let run_now_cmd = serde_json::json!({
            "type": "runNow",
            "jobId": "cjob_test"
        });

        let sync_cmd = serde_json::json!({
            "type": "sync",
            "action": "create",
            "jobId": "cjob_test"
        });

        // Both use "type" and "jobId" keys
        assert!(run_now_cmd.get("type").is_some());
        assert!(run_now_cmd.get("jobId").is_some());
        assert!(sync_cmd.get("type").is_some());
        assert!(sync_cmd.get("jobId").is_some());
        // Sync adds "action" field
        assert!(sync_cmd.get("action").is_some());
        assert!(run_now_cmd.get("action").is_none());
    }
}
