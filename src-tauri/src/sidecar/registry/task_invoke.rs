//! Task CRUD invoke bridge - handles task commands from the sidecar
//!
//! Dispatched from memory_invoke.rs. Each handler receives `args: &serde_json::Value`
//! and returns `Result<serde_json::Value, String>`.
//!
//! Tasks are stored in SQLite only (para_tasks table). YAML writes were removed
//! in Phase 3B of the task architecture reform.

use chrono::{Local, Utc};
use rusqlite::OptionalExtension;
use rusqlite::types::Value as SqlValue;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};

use super::para_invoke::write_entity_change_rows;
use crate::vault::paths::get_orion_home_from_env;

/// Resolve a priority value from slug or integer string to i64.
fn resolve_priority(value: &serde_json::Value) -> Option<i64> {
    if let Some(n) = value.as_i64() {
        return Some(n);
    }
    if let Some(s) = value.as_str() {
        match s.to_lowercase().trim() {
            "urgent" => return Some(1),
            "high" => return Some(2),
            "medium" => return Some(3),
            "low" => return Some(4),
            "lowest" => return Some(5),
            _ => return s.parse().ok(),
        }
    }
    None
}

/// Shared column list for para_tasks SELECT queries (28 columns, indices 0-27).
const TASK_SELECT_COLS: &str = "id, title, status, priority, due_date, do_date, assignee, blocked_by, \
     project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, \
     created_at, updated_at, completed_at, seq, created_by, completed_by, estimate_minutes, recurrence, sort_order, activity, session_id, bound_solution_id, \
     assignee_type, assignee_id";

const TASK_CHANGE_FIELDS: &[&str] = &[
    "title",
    "status",
    "priority",
    "dueDate",
    "doDate",
    "assignee",
    "assigneeType",
    "assigneeId",
    "blockedBy",
    "projectId",
    "areaId",
    "parentId",
    "url",
    "notes",
    "tags",
    "isArchived",
    "completedAt",
    "createdBy",
    "completedBy",
    "estimateMinutes",
    "recurrence",
    "sortOrder",
    "sessionId",
    "boundSolutionId",
];

const TASK_STATUS_SQL_CASE: &str = "CASE status \
    WHEN 'registered' THEN 'todo' \
    WHEN 'planned' THEN 'todo' \
    WHEN 'executing' THEN 'in_progress' \
    WHEN 'paused' THEN 'blocked' \
    WHEN 'failed' THEN 'blocked' \
    WHEN 'completed' THEN 'done' \
    ELSE status \
END";

const TASK_OPEN_STATUS_SQL: &str = "CASE status \
    WHEN 'registered' THEN 'todo' \
    WHEN 'planned' THEN 'todo' \
    WHEN 'executing' THEN 'in_progress' \
    WHEN 'paused' THEN 'blocked' \
    WHEN 'failed' THEN 'blocked' \
    WHEN 'completed' THEN 'done' \
    ELSE status \
END IN ('todo','queued','in_progress','blocked')";

fn normalize_task_status(status: &str) -> Option<String> {
    match status {
        "todo" | "queued" | "in_progress" | "done" | "blocked" => Some(status.to_string()),
        "registered" | "planned" => Some("todo".to_string()),
        "executing" => Some("in_progress".to_string()),
        "paused" | "failed" => Some("blocked".to_string()),
        "completed" => Some("done".to_string()),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Public handlers
// ---------------------------------------------------------------------------

/// Create a new task in the para_tasks DB table.
///
/// Required args: `title`, `entityPath`
/// Optional: `priority`, `status`, `dueDate`, `doDate`, `notes`, `tags`,
///           `parentId`, `url`, `assignee`, `blockedBy`
pub fn handle_task_create(
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let title = args
        .get("title")
        .and_then(|v| v.as_str())
        .ok_or("title required")?
        .to_string();

    let entity_path_raw = args
        .get("entityPath")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    // Default empty entityPath to vault Inbox directory
    let entity_path = if entity_path_raw.is_empty() {
        let vault_root = get_orion_home_from_env();
        let inbox_path = vault_root.join("Inbox");
        let _ = std::fs::create_dir_all(&inbox_path);
        inbox_path.to_string_lossy().to_string()
    } else {
        validate_entity_path(entity_path_raw)?
    };
    // source_path now points to the entity directory (not tasks.yaml).
    // Preserves backward-compatible DB querying and entity inference.
    let source_path = entity_path.clone();

    let status = args
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("todo")
        .to_string();
    let priority = args
        .get("priority")
        .and_then(resolve_priority)
        .unwrap_or(3);
    let due_date = args.get("dueDate").and_then(|v| v.as_str()).map(String::from);
    let do_date = args.get("doDate").and_then(|v| v.as_str()).map(String::from);
    let notes = args.get("notes").and_then(|v| v.as_str()).map(String::from);
    let parent_id = args.get("parentId").and_then(|v| v.as_str()).map(String::from);
    let url = args.get("url").and_then(|v| v.as_str()).map(String::from);
    let assignee = args.get("assignee").and_then(|v| v.as_str()).map(String::from);
    let blocked_by = args.get("blockedBy").and_then(|v| v.as_str()).map(String::from);

    let tags: Vec<String> = args
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    // Enrichment fields
    let created_by = args.get("createdBy").and_then(|v| v.as_str()).unwrap_or("user").to_string();
    let estimate_minutes = args.get("estimateMinutes").and_then(|v| v.as_i64());
    let recurrence = args.get("recurrence").and_then(|v| v.as_str()).map(String::from);
    let sort_order = args.get("sortOrder").and_then(|v| v.as_i64());
    let session_id = args.get("sessionId").and_then(|v| v.as_str()).map(String::from);

    let now = Utc::now().to_rfc3339();
    let task_id = generate_task_id();

    // Infer project/area IDs from the entity's _meta.yaml, with explicit fallback
    let (inferred_project_id, inferred_area_id) = infer_entity_ids(&entity_path);
    // Use inferred IDs if available; otherwise fall back to explicitly-passed values
    let project_id = inferred_project_id.or_else(|| {
        args.get("projectId").and_then(|v| v.as_str()).map(String::from)
    });
    let area_id = inferred_area_id.or_else(|| {
        args.get("areaId").and_then(|v| v.as_str()).map(String::from)
    });

    // --- Write to SQLite (single source of truth) ---
    // seq is computed atomically inside the INSERT (avoids TOCTOU race)
    let tags_json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
    let is_archived = std::path::Path::new(&entity_path)
        .components()
        .any(|c| c.as_os_str() == "Archive");

    let initial_activity = json!([{"at": now, "action": "created", "by": created_by}]);
    let activity_json_str = serde_json::to_string(&initial_activity).unwrap_or_else(|_| "[]".to_string());

    let assigned_seq = insert_task_to_db(
        &task_id, &title, &status, priority, due_date.as_deref(),
        do_date.as_deref(), assignee.as_deref(), blocked_by.as_deref(),
        project_id.as_deref(), area_id.as_deref(), parent_id.as_deref(),
        url.as_deref(), notes.as_deref(), &tags_json, is_archived,
        &source_path, &now, &now,
        None, Some(&created_by), None,
        estimate_minutes, recurrence.as_deref(), sort_order,
        Some(&activity_json_str), session_id.as_deref(),
    ).map_err(|e| {
        format!("SQLite insert failed for task in entity {}: {}", entity_path, e)
    })?;

    // VAL-002: after the successful insert, refresh structural edges (task↔
    // project belongs_to for VAL-014) and enqueue the task's entity dir for
    // reindex. Both fail-soft — never break the create.
    if let Ok(conn) = crate::db::get_active_db_path()
        .and_then(|p| crate::db::open_with_pragmas(&p).map_err(|e| e.to_string()))
    {
        super::para_invoke::reconcile_edges_best_effort(&conn);
    }
    super::para_invoke::enqueue_entity_reindex(&source_path, "task");

    Ok(json!({
        "id": task_id,
        "title": title,
        "status": status,
        "priority": priority,
        "dueDate": due_date,
        "doDate": do_date,
        "assignee": assignee,
        "blockedBy": blocked_by,
        "projectId": project_id,
        "areaId": area_id,
        "parentId": parent_id,
        "url": url,
        "notes": notes,
        "tags": tags,
        "isArchived": is_archived,
        "sourcePath": source_path,
        "createdAt": now,
        "updatedAt": now,
        "completedAt": null,
        "seq": assigned_seq,
        "createdBy": created_by,
        "estimateMinutes": estimate_minutes,
        "recurrence": recurrence,
        "sortOrder": sort_order,
        "activity": initial_activity,
        "sessionId": session_id,
    }))
}

/// List tasks from para_tasks DB table with optional filters.
///
/// Optional args: `projectId`, `areaId`, `status`, `priority`,
///               `limit` (default 30, max 100), `offset` (default 0),
///               `todayOnly` (bool), `todayDate` (YYYY-MM-DD)
pub fn handle_task_list(
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_with_pragmas(&db_path)
        .map_err(|e| format!("DB open: {}", e))?;

    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(30)
        .min(100) as i64;
    let offset = args
        .get("offset")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as i64;
    let project_id = args.get("projectId").and_then(|v| v.as_str());
    let area_id = args.get("areaId").and_then(|v| v.as_str());
    let status = args.get("status").and_then(|v| v.as_str());
    let priority: Option<i64> = args.get("priority").and_then(resolve_priority);
    let assignee = args.get("assignee").and_then(|v| v.as_str());
    let parent_id = args.get("parentId").and_then(|v| v.as_str());
    let today_only = args.get("todayOnly").and_then(|v| v.as_bool()).unwrap_or(false);
    let today_date = args.get("todayDate").and_then(|v| v.as_str());
    let overdue_only = args.get("overdueOnly").and_then(|v| v.as_bool()).unwrap_or(false);
    let include_counts = args.get("includeCounts").and_then(|v| v.as_bool()).unwrap_or(false);
    let local_today = today_date
        .map(|s| s.to_string())
        .unwrap_or_else(|| Local::now().format("%Y-%m-%d").to_string());

    // Validate enum values (status is relaxed — custom statuses allowed per entity)
    if let Some(s) = status {
        if normalize_task_status(s).is_none() {
            eprintln!("[task_invoke] Non-standard status filter: {}", s);
        }
    }
    if let Some(p) = priority {
        if !(1..=5).contains(&p) {
            return Err(format!("Invalid priority: {}", p));
        }
    }

    let mut where_clauses = vec!["is_archived = 0".to_string()];
    let mut params: Vec<SqlValue> = Vec::new();

    if let Some(pid) = project_id {
        // Resolve slug → internal ID if needed (e.g. 'getting-started' → 'proj_getting_started')
        let resolved_pid = if pid.starts_with("proj_") {
            pid.to_string()
        } else {
            // OKF/0054: `para_*.path` is the entity DIRECTORY (legacy rows may still
            // hold a `_meta.yaml` FILE path). Match BOTH so slug resolution survives
            // the index.md migration — mirrors cli/lib/para-db.mjs slug resolution.
            let meta_pattern = format!("%/{}/_meta.yaml", pid);
            let dir_pattern = format!("%/{}", pid);
            conn.query_row(
                "SELECT id FROM para_projects WHERE path LIKE ?1 OR path LIKE ?2 LIMIT 1",
                rusqlite::params![meta_pattern, dir_pattern],
                |row| row.get::<_, String>(0),
            ).unwrap_or_else(|_| pid.to_string())
        };
        where_clauses.push("project_id = ?".to_string());
        params.push(SqlValue::Text(resolved_pid));
    }
    if let Some(aid) = area_id {
        let resolved_aid = if aid.starts_with("area_") {
            aid.to_string()
        } else {
            // OKF/0054: match the entity DIRECTORY path AND the legacy `_meta.yaml`
            // FILE path (see project resolution above).
            let meta_pattern = format!("%/{}/_meta.yaml", aid);
            let dir_pattern = format!("%/{}", aid);
            conn.query_row(
                "SELECT id FROM para_areas WHERE path LIKE ?1 OR path LIKE ?2 LIMIT 1",
                rusqlite::params![meta_pattern, dir_pattern],
                |row| row.get::<_, String>(0),
            ).unwrap_or_else(|_| aid.to_string())
        };
        where_clauses.push("area_id = ?".to_string());
        params.push(SqlValue::Text(resolved_aid));
    }
    if let Some(s) = status {
        if let Some(normalized) = normalize_task_status(s) {
            where_clauses.push(format!("{} = ?", TASK_STATUS_SQL_CASE));
            params.push(SqlValue::Text(normalized));
        } else {
            where_clauses.push("status = ?".to_string());
            params.push(SqlValue::Text(s.to_string()));
        }
    }
    if let Some(p) = priority {
        where_clauses.push("priority = ?".to_string());
        params.push(SqlValue::Integer(p));
    }
    if let Some(a) = assignee {
        where_clauses.push("assignee = ?".to_string());
        params.push(SqlValue::Text(a.to_string()));
    }
    if let Some(pid) = parent_id {
        where_clauses.push("parent_id = ?".to_string());
        params.push(SqlValue::Text(pid.to_string()));
    }
    if today_only {
        if let Some(td) = today_date {
            where_clauses.push(format!("{} AND (do_date = ? OR due_date = ?)", TASK_OPEN_STATUS_SQL));
            params.push(SqlValue::Text(td.to_string()));
            params.push(SqlValue::Text(td.to_string()));
        } else {
            // R9: todayDate MUST come from JS caller (user's local timezone).
            // Do not fall back to SQLite date('now') which uses UTC.
            return Err("todayOnly requires todayDate (YYYY-MM-DD) to be provided".to_string());
        }
    }
    if overdue_only {
        where_clauses.push(format!("{} AND due_date < ?", TASK_OPEN_STATUS_SQL));
        params.push(SqlValue::Text(local_today.clone()));
    }

    let where_sql = format!("WHERE {}", where_clauses.join(" AND "));

    let total_count = if include_counts {
        let count_sql = format!("SELECT COUNT(*) FROM para_tasks {}", where_sql);
        let count_param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p as &dyn rusqlite::types::ToSql).collect();
        conn.query_row(&count_sql, count_param_refs.as_slice(), |row| row.get::<_, i64>(0))
            .map_err(|e| format!("count query: {}", e))?
    } else {
        0
    };

    let mut status_counts = serde_json::Map::new();
    let mut open_count = 0_i64;
    let mut overdue_count = 0_i64;
    if include_counts {
        let status_sql = format!(
            "SELECT {} as normalized_status, COUNT(*) as count FROM para_tasks {} GROUP BY {}",
            TASK_STATUS_SQL_CASE, where_sql, TASK_STATUS_SQL_CASE,
        );
        let status_param_refs: Vec<&dyn rusqlite::types::ToSql> =
            params.iter().map(|p| p as &dyn rusqlite::types::ToSql).collect();
        let mut stmt = conn
            .prepare(&status_sql)
            .map_err(|e| format!("status count prepare: {}", e))?;
        let rows = stmt
            .query_map(status_param_refs.as_slice(), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|e| format!("status count query: {}", e))?;
        for row in rows {
            let (status, count) = row.map_err(|e| format!("status count row: {}", e))?;
            status_counts.insert(status, json!(count));
        }

        let aggregate_sql = format!(
            "SELECT \
                SUM(CASE WHEN {} THEN 1 ELSE 0 END) as open_count, \
                SUM(CASE WHEN {} AND due_date < ? THEN 1 ELSE 0 END) as overdue_count \
             FROM para_tasks {}",
            TASK_OPEN_STATUS_SQL, TASK_OPEN_STATUS_SQL, where_sql,
        );
        let mut aggregate_params = params.clone();
        aggregate_params.push(SqlValue::Text(local_today.clone()));
        let aggregate_param_refs: Vec<&dyn rusqlite::types::ToSql> =
            aggregate_params.iter().map(|p| p as &dyn rusqlite::types::ToSql).collect();
        (open_count, overdue_count) = conn
            .query_row(&aggregate_sql, aggregate_param_refs.as_slice(), |row| {
                Ok((row.get::<_, Option<i64>>(0)?.unwrap_or(0), row.get::<_, Option<i64>>(1)?.unwrap_or(0)))
            })
            .map_err(|e| format!("aggregate count query: {}", e))?;
    }

    // Sortable column selection
    let sort_by = args.get("sortBy").and_then(|v| v.as_str()).unwrap_or("priority");

    let order_clause = match sort_by {
        "sort_order" => " ORDER BY COALESCE(sort_order, 999999), created_at DESC",
        "due_date" => " ORDER BY COALESCE(due_date, '9999-99-99'), created_at DESC",
        "seq" => " ORDER BY COALESCE(seq, 999999) DESC",
        _ => " ORDER BY priority ASC, created_at DESC",
    };
    let mut sql = format!("SELECT {} FROM para_tasks {}", TASK_SELECT_COLS, where_sql);
    sql.push_str(order_clause);
    sql.push_str(" LIMIT ? OFFSET ?");
    params.push(SqlValue::Integer(limit));
    params.push(SqlValue::Integer(offset));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> =
        params.iter().map(|p| p as &dyn rusqlite::types::ToSql).collect();

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("prepare: {}", e))?;

    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
            Ok(row_to_task_json(row))
        })
        .map_err(|e| format!("query: {}", e))?;

    let mut tasks = Vec::new();
    for row in rows {
        match row {
            Ok(task) => tasks.push(task),
            Err(e) => eprintln!("[task_invoke] row error: {}", e),
        }
    }

    if include_counts {
        Ok(json!({
            "tasks": tasks,
            "count": total_count,
            "statusCounts": status_counts,
            "openCount": open_count,
            "overdueCount": overdue_count,
        }))
    } else {
        Ok(json!(tasks))
    }
}

/// Update fields on an existing task.
///
/// Required: `taskId`
/// Optional: any task field to change
pub fn handle_task_update(
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let task_id = args
        .get("taskId")
        .and_then(|v| v.as_str())
        .ok_or("taskId required")?;

    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_with_pragmas(&db_path)
        .map_err(|e| format!("DB open: {}", e))?;

    // Fetch existing task for change detection and activity building
    let existing = fetch_task_by_id(&conn, task_id)?;

    let now = Utc::now().to_rfc3339();

    // Validate enum fields before writing (relaxed: warn on non-standard, don't reject)
    if let Some(s) = args.get("status").and_then(|v| v.as_str()) {
        let known = ["todo", "queued", "in_progress", "done", "blocked"];
        if !known.contains(&s) {
            eprintln!("[task_invoke] Non-standard status: {}", s);
        }
    }
    if let Some(p) = args.get("priority") {
        let resolved = resolve_priority(p);
        match resolved {
            Some(n) if (1..=5).contains(&n) => {},
            _ => return Err(format!("Invalid priority: '{}'. Must be integer 1-5 or slug (urgent/high/medium/low/lowest).", p)),
        }
    }

    // Build dynamic SET clauses
    let mut set_clauses: Vec<String> = Vec::new();
    let mut update_params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    // Map of camelCase arg key -> snake_case DB column
    let field_map: Vec<(&str, &str)> = vec![
        ("title", "title"),
        ("status", "status"),
        ("priority", "priority"),
        ("dueDate", "due_date"),
        ("doDate", "do_date"),
        ("assignee", "assignee"),
        ("assigneeType", "assignee_type"),
        ("assigneeId", "assignee_id"),
        ("blockedBy", "blocked_by"),
        ("projectId", "project_id"),
        ("areaId", "area_id"),
        ("parentId", "parent_id"),
        ("url", "url"),
        ("notes", "notes"),
        ("estimateMinutes", "estimate_minutes"),
        ("recurrence", "recurrence"),
        ("sortOrder", "sort_order"),
        ("createdBy", "created_by"),
        ("isArchived", "is_archived"),
        ("sessionId", "session_id"),
        ("boundSolutionId", "bound_solution_id"),
        // NOTE: completedBy is NOT here — it's handled explicitly in the
        // done-status block (lines below) to avoid duplicate SET clauses.
    ];

    for (arg_key, db_col) in &field_map {
        if let Some(val) = args.get(*arg_key) {
            set_clauses.push(format!("{} = ?", db_col));
            if val.is_null() {
                update_params.push(Box::new(rusqlite::types::Null));
            } else if *arg_key == "priority" {
                // Priority needs slug→integer resolution
                update_params.push(Box::new(resolve_priority(val).unwrap_or(3)));
            } else if let Some(n) = val.as_i64() {
                update_params.push(Box::new(n));
            } else if let Some(s) = val.as_str() {
                update_params.push(Box::new(s.to_string()));
            } else {
                update_params.push(Box::new(val.to_string()));
            }
        }
    }

    // Handle tags specially (array -> JSON string in DB)
    if let Some(tags_val) = args.get("tags") {
        if let Some(arr) = tags_val.as_array() {
            let tags_json = serde_json::to_string(arr).unwrap_or_else(|_| "[]".to_string());
            set_clauses.push("tags = ?".to_string());
            update_params.push(Box::new(tags_json));
        }
    }

    // If status changes to 'done', set completed_at and completed_by
    if let Some(new_status) = args.get("status").and_then(|v| v.as_str()) {
        if new_status == "done" {
            set_clauses.push("completed_at = ?".to_string());
            update_params.push(Box::new(now.clone()));
            let completed_by = args.get("completedBy").and_then(|v| v.as_str()).unwrap_or("user");
            set_clauses.push("completed_by = ?".to_string());
            update_params.push(Box::new(completed_by.to_string()));
        }
    }

    if set_clauses.is_empty() {
        return Err("No fields to update".to_string());
    }

    // Always update updated_at
    set_clauses.push("updated_at = ?".to_string());
    update_params.push(Box::new(now.clone()));

    // WHERE task_id (must be the LAST param in update_params)
    update_params.push(Box::new(task_id.to_string()));

    // --- Build activity log entry for field changes ---
    let mut changed_fields: Vec<String> = Vec::new();
    for (arg_key, _db_col) in &field_map {
        if let Some(new_val) = args.get(*arg_key) {
            let old_val = existing.get(*arg_key);
            let changed = match old_val {
                None => !new_val.is_null(),
                Some(old) => old != new_val,
            };
            if changed {
                changed_fields.push(arg_key.to_string());
            }
        }
    }
    // Check completedBy separately (not in field_map)
    if args.get("completedBy").is_some() {
        let old_cb = existing.get("completedBy");
        if old_cb != args.get("completedBy") {
            changed_fields.push("completedBy".to_string());
        }
    }

    // --- SQLite update (single source of truth) ---
    // Build activity JSON atomically in the same UPDATE to avoid a separate
    // read-modify-write race on the activity column (review fix: Critical #2).
    if !changed_fields.is_empty() {
        // Activity label stays "completed" (historical verb) even though status value is "done"
        let action = if args.get("status").and_then(|v| v.as_str()) == Some("done") {
            "completed"
        } else {
            "updated"
        };
        let by = args.get("completedBy")
            .or_else(|| args.get("createdBy"))
            .and_then(|v| v.as_str())
            .unwrap_or("user");
        let detail = changed_fields.join(", ");

        // Build activity from the ALREADY-FETCHED existing task (line 303),
        // not from a separate SELECT — eliminates the race window.
        let existing_activity_val = existing.get("activity").cloned().unwrap_or(json!([]));
        let mut activity_arr: Vec<serde_json::Value> = if existing_activity_val.is_string() {
            serde_json::from_str(existing_activity_val.as_str().unwrap_or("[]")).unwrap_or_default()
        } else if existing_activity_val.is_array() {
            serde_json::from_value(existing_activity_val).unwrap_or_default()
        } else {
            Vec::new()
        };
        activity_arr.push(json!({"at": now, "action": action, "by": by, "detail": detail}));
        let activity_json = serde_json::to_string(&activity_arr).unwrap_or_else(|_| "[]".to_string());

        // Insert activity SET clause and param BEFORE task_id (which is last).
        // task_id is the WHERE param and must remain the final positional arg.
        let task_id_param = update_params.pop().expect("task_id should be last param");
        set_clauses.push("activity = ?".to_string());
        update_params.push(Box::new(activity_json));
        update_params.push(task_id_param);
    }

    // Rebuild SQL and param refs with the (possibly extended) set_clauses
    let sql = format!(
        "UPDATE para_tasks SET {} WHERE id = ?",
        set_clauses.join(", ")
    );
    let param_refs: Vec<&dyn rusqlite::types::ToSql> =
        update_params.iter().map(|p| p.as_ref()).collect();

    conn.execute(&sql, param_refs.as_slice())
        .map_err(|e| format!("SQLite update failed: {}", e))?;

    // Fetch updated task for return value
    let updated = fetch_task_by_id(&conn, task_id)?;

    if let (Some(before), Some(after)) = (existing.as_object(), updated.as_object()) {
        match crate::db::open_with_pragmas(&db_path) {
            Ok(memory_conn) => {
                if let Err(err) = write_entity_change_rows(
                    &memory_conn,
                    task_id,
                    "task",
                    before,
                    after,
                    TASK_CHANGE_FIELDS,
                    "system",
                ) {
                    eprintln!(
                        "[task_invoke] best-effort entity_changes write failed for task {}: {}",
                        task_id, err
                    );
                }
            }
            Err(err) => eprintln!(
                "[task_invoke] best-effort entity_changes DB open failed for task {}: {}",
                task_id, err
            ),
        }
    } else {
        eprintln!(
            "[task_invoke] best-effort entity_changes skipped for task {}: non-object snapshot",
            task_id
        );
    }

    // VAL-002: after the successful update, refresh structural edges (task↔
    // project belongs_to may have changed via projectId edit) and enqueue the
    // task's entity dir for reindex. Both fail-soft.
    super::para_invoke::reconcile_edges_best_effort(&conn);
    if let Some(source_path) = updated.get("sourcePath").and_then(|v| v.as_str()) {
        super::para_invoke::enqueue_entity_reindex(source_path, "task");
    }

    Ok(updated)
}

/// Mark a task as done.
///
/// Required: `taskId`
/// Optional: `completedBy` (default: "user")
pub fn handle_task_complete(
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let task_id = args
        .get("taskId")
        .and_then(|v| v.as_str())
        .ok_or("taskId required")?;
    let completed_by = args.get("completedBy").and_then(|v| v.as_str()).unwrap_or("user");

    // Delegate to update with status=done
    let update_args = json!({
        "taskId": task_id,
        "status": "done",
        "completedBy": completed_by,
    });

    handle_task_update(&update_args)
}

/// Delete a task from the para_tasks DB table.
///
/// Required: `taskId`
pub fn handle_task_delete(
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let task_id = args
        .get("taskId")
        .and_then(|v| v.as_str())
        .ok_or("taskId required")?;

    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_with_pragmas(&db_path)
        .map_err(|e| format!("DB open: {}", e))?;

    // Fetch source_path before deleting
    let existing = fetch_task_by_id(&conn, task_id)?;
    let source_path = existing
        .get("sourcePath")
        .and_then(|v| v.as_str())
        .ok_or("existing task has no sourcePath")?
        .to_string();

    // Delete from SQLite (single source of truth)
    conn.execute("DELETE FROM para_tasks WHERE id = ?", rusqlite::params![task_id])
        .map_err(|e| format!("SQLite delete failed: {}", e))?;

    // Phase-2 2f cascade: memory_edges has no FK, so the task's edges would
    // dangle. Prune both directions. Non-fatal — the orphan reconcile sweep
    // (reconcile_orphans) heals any miss on the next reindex.
    if let Err(e) = conn.execute(
        "DELETE FROM memory_edges WHERE from_id = ?1 OR to_id = ?1",
        rusqlite::params![task_id],
    ) {
        eprintln!("[task_delete] edge cascade prune for {} failed (non-fatal): {}", task_id, e);
    }

    // VAL-002: enqueue a reindex of the task's entity dir so its chunks reflect
    // the post-delete reality (the queue's index_file refreshes the bundle, and
    // orphan-GCs via delete_path if the dir is gone). NON-destructive: chunks
    // are file-keyed and shared by sibling tasks, so we never blanket-delete the
    // bundle's chunks for a single task delete. Fail-soft.
    super::para_invoke::enqueue_entity_reindex(&source_path, "task");

    let title = existing
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    Ok(json!({
        "deleted": true,
        "id": task_id,
        "taskId": task_id,
        "title": title,
        "sourcePath": source_path,
    }))
}

/// Add a note to a task's activity log.
///
/// Required: `taskId`, `message`
/// Optional: `by` (default: "user")
pub fn handle_task_add_note(
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let task_id = args.get("taskId").and_then(|v| v.as_str()).ok_or("taskId required")?;
    let message = args.get("message").and_then(|v| v.as_str()).ok_or("message required")?;
    let by = args.get("by").and_then(|v| v.as_str()).unwrap_or("user");

    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_with_pragmas(&db_path)
        .map_err(|e| format!("DB open: {}", e))?;

    let existing = fetch_task_by_id(&conn, task_id)?;
    let source_path = existing.get("sourcePath").and_then(|v| v.as_str())
        .ok_or("existing task has no sourcePath")?.to_string();

    let now = Utc::now().to_rfc3339();

    // Update SQLite activity column
    let existing_activity: Option<String> = conn
        .query_row("SELECT activity FROM para_tasks WHERE id = ?", rusqlite::params![task_id], |row| row.get(0))
        .optional()
        .map_err(|e| format!("SQLite read failed fetching activity log: {}", e))?;
    let mut activity_arr: Vec<serde_json::Value> = existing_activity
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    activity_arr.push(json!({"at": now, "action": "note", "by": by, "detail": message}));
    let activity_json = serde_json::to_string(&activity_arr).unwrap_or_else(|_| "[]".to_string());

    conn.execute(
        "UPDATE para_tasks SET activity = ?, updated_at = ? WHERE id = ?",
        rusqlite::params![activity_json, now, task_id],
    ).map_err(|e| format!("SQLite note update failed: {}. Note not persisted.", e))?;

    let title = existing.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();

    Ok(json!({
        "id": task_id,
        "title": title,
        "message": message,
        "by": by,
        "at": now,
        "sourcePath": source_path,
    }))
}

/// Add a typed activity entry to a task's activity log.
/// Supports agent workflow entry types: context, solution, queued,
/// execution_started, progress, review, failed, paused.
///
/// Required: `taskId`, `action`
/// Optional: `by` (default: "orion"), `detail` (JSON object or string)
pub fn handle_task_add_activity(
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let task_id = args.get("taskId").and_then(|v| v.as_str()).ok_or("taskId required")?;
    let action = args.get("action").and_then(|v| v.as_str()).ok_or("action required")?;
    let by = args.get("by").and_then(|v| v.as_str()).unwrap_or("orion");

    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_with_pragmas(&db_path)
        .map_err(|e| format!("DB open: {}", e))?;

    let existing = fetch_task_by_id(&conn, task_id)?;
    let source_path = existing.get("sourcePath").and_then(|v| v.as_str())
        .ok_or("existing task has no sourcePath")?.to_string();

    let now = Utc::now().to_rfc3339();

    // Build the activity entry
    let mut entry = json!({"at": now, "action": action, "by": by});
    if let Some(detail) = args.get("detail") {
        if !detail.is_null() {
            entry["detail"] = detail.clone();
        }
    }

    // Extract activity from the already-fetched task (avoids a second DB read and
    // the TOCTOU race that comes with two separate non-transactional queries).
    let mut activity_arr: Vec<serde_json::Value> = existing
        .get("activity")
        .and_then(|v| {
            // activity may be a JSON array (parsed by row_to_task_json) or a string (raw column)
            if v.is_array() { Some(v.as_array().unwrap().clone()) }
            else if let Some(s) = v.as_str() { serde_json::from_str(s).ok() }
            else { None }
        })
        .unwrap_or_default();
    activity_arr.push(entry);
    let activity_json = serde_json::to_string(&activity_arr).unwrap_or_else(|_| "[]".to_string());

    conn.execute(
        "UPDATE para_tasks SET activity = ?, updated_at = ? WHERE id = ?",
        rusqlite::params![activity_json, now, task_id],
    ).map_err(|e| format!("SQLite activity update failed: {}. Entry not persisted.", e))?;

    let title = existing.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();

    Ok(json!({
        "id": task_id,
        "title": title,
        "action": action,
        "by": by,
        "at": now,
        "sourcePath": source_path,
    }))
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/// Fetch a single task from para_tasks by ID. Returns camelCase JSON.
fn fetch_task_by_id(
    conn: &rusqlite::Connection,
    task_id: &str,
) -> Result<serde_json::Value, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {} FROM para_tasks WHERE id = ?",
            TASK_SELECT_COLS,
        ))
        .map_err(|e| format!("prepare: {}", e))?;

    stmt.query_row(rusqlite::params![task_id], |row| Ok(row_to_task_json(row)))
        .map_err(|e| format!("Task not found ({}): {}", task_id, e))
}

/// Convert a rusqlite row into camelCase JSON for JS consumption.
fn row_to_task_json(row: &rusqlite::Row) -> serde_json::Value {
    let id: String = row.get(0).unwrap_or_default();
    let title: String = row.get(1).unwrap_or_default();
    let raw_status: String = row.get(2).unwrap_or_default();
    let status = normalize_task_status(&raw_status).unwrap_or(raw_status);
    let priority: i64 = row.get(3).unwrap_or(3);
    let due_date: Option<String> = row.get(4).unwrap_or(None);
    let do_date: Option<String> = row.get(5).unwrap_or(None);
    let assignee: Option<String> = row.get(6).unwrap_or(None);
    let blocked_by: Option<String> = row.get(7).unwrap_or(None);
    let project_id: Option<String> = row.get(8).unwrap_or(None);
    let area_id: Option<String> = row.get(9).unwrap_or(None);
    let parent_id: Option<String> = row.get(10).unwrap_or(None);
    let url: Option<String> = row.get(11).unwrap_or(None);
    let notes: Option<String> = row.get(12).unwrap_or(None);
    let tags_json: Option<String> = row.get(13).unwrap_or(None);
    let is_archived: bool = row.get::<_, i32>(14).unwrap_or(0) != 0;
    let source_path: String = row.get(15).unwrap_or_default();
    let created_at: String = row.get(16).unwrap_or_default();
    let updated_at: String = row.get(17).unwrap_or_default();
    let completed_at: Option<String> = row.get(18).unwrap_or(None);

    // New enrichment columns (indices 19-25)
    let seq: Option<i64> = row.get(19).unwrap_or(None);
    let created_by: Option<String> = row.get(20).unwrap_or(None);
    let completed_by: Option<String> = row.get(21).unwrap_or(None);
    let estimate_minutes: Option<i64> = row.get(22).unwrap_or(None);
    let recurrence: Option<String> = row.get(23).unwrap_or(None);
    let sort_order: Option<i64> = row.get(24).unwrap_or(None);
    let activity_json_str: Option<String> = row.get(25).unwrap_or(None);
    let session_id: Option<String> = row.get(26).unwrap_or(None);
    let bound_solution_id: Option<String> = row.get(27).unwrap_or(None);

    // Polymorphic assignee (indices 28-29) — added with the agent-assignment surface.
    let assignee_type: Option<String> = row.get(28).unwrap_or(None);
    let assignee_id: Option<String> = row.get(29).unwrap_or(None);

    // Parse tags JSON string back to array
    let tags: serde_json::Value = tags_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or(json!([]));

    // Parse activity JSON string back to array
    let activity: serde_json::Value = activity_json_str
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or(json!([]));

    json!({
        "id": id,
        "title": title,
        "status": status,
        "priority": priority,
        "dueDate": due_date,
        "doDate": do_date,
        "assignee": assignee,
        "blockedBy": blocked_by,
        "projectId": project_id,
        "areaId": area_id,
        "parentId": parent_id,
        "url": url,
        "notes": notes,
        "tags": tags,
        "isArchived": is_archived,
        "sourcePath": source_path,
        "createdAt": created_at,
        "updatedAt": updated_at,
        "completedAt": completed_at,
        "seq": seq,
        "createdBy": created_by,
        "completedBy": completed_by,
        "estimateMinutes": estimate_minutes,
        "recurrence": recurrence,
        "sortOrder": sort_order,
        "activity": activity,
        "sessionId": session_id,
        "boundSolutionId": bound_solution_id,
        "assigneeType": assignee_type,
        "assigneeId": assignee_id,
    })
}

/// Infer project_id and area_id from a PARA entity directory path by reading its
/// manifest (`index.md` preferred, legacy `_meta.yaml` fallback).
///
/// Returns (Option<project_id>, Option<area_id>).
fn infer_entity_ids(entity_path: &str) -> (Option<String>, Option<String>) {
    // OKF: prefer the new `index.md` manifest; fall back to legacy `_meta.yaml`.
    // (`read_manifest` below is both-format: a fenced index.md parses the FENCE
    // only, a legacy _meta.yaml parses whole-file.)
    let dir = Path::new(entity_path);
    let index_path = dir.join("index.md");
    let manifest_path = if index_path.exists() {
        index_path
    } else {
        let meta_path = dir.join("_meta.yaml");
        if !meta_path.exists() {
            return (None, None);
        }
        meta_path
    };

    let content = match fs::read_to_string(&manifest_path) {
        Ok(c) => c,
        Err(_) => return (None, None),
    };

    // Route through the block-aware both-format reader: a legacy `_meta.yaml`
    // (no fence) parses whole-file; a new `index.md` (`---` fence + body)
    // parses the FENCE ONLY, so a body line like `id: proj_x` can never be
    // mis-read as the entity id.
    let mut project_id: Option<String> = None;
    let mut area_id: Option<String> = None;

    if let Ok(value) = crate::para::frontmatter::read_manifest(&content) {
        if let Some(id) = value.get("id").and_then(|v| v.as_str()) {
            let id = id.trim();
            if id.starts_with("proj_") {
                project_id = Some(id.to_string());
            } else if id.starts_with("area_") {
                area_id = Some(id.to_string());
            }
        }
    }

    (project_id, area_id)
}

/// Generate a task ID: `task_` + 12 random alphanumeric chars.
fn generate_task_id() -> String {
    use rand::Rng;
    const CHARSET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut rng = rand::thread_rng();
    let suffix: String = (0..12)
        .map(|_| {
            let idx = rng.gen_range(0..CHARSET.len());
            CHARSET[idx] as char
        })
        .collect();
    format!("task_{}", suffix)
}

/// Validate that an entity path is within ~/Orion/ and expand tilde.
///
/// Returns the expanded, validated path.
fn validate_entity_path(path: &str) -> Result<String, String> {
    let expanded = expand_tilde(path);

    // Vault-aware root (~/Orion/vaults/{uid}/ when signed in)
    let vault_root = get_orion_home_from_env();
    // Legacy base for backward compatibility
    let orion_base = dirs::home_dir()
        .ok_or_else(|| "Could not determine home directory".to_string())?
        .join("Orion");

    let expanded_path = Path::new(&expanded);

    // For non-existent paths, validate parent directory
    let validate_target = if expanded_path.exists() {
        expanded_path.to_path_buf()
    } else {
        expanded_path
            .parent()
            .ok_or_else(|| "Entity path has no parent directory".to_string())?
            .to_path_buf()
    };

    // If the parent doesn't exist either (brand new entity), check the raw path starts with Orion root
    if validate_target.exists() {
        let canonical = validate_target
            .canonicalize()
            .map_err(|e| format!("Entity path invalid: {}", e))?;
        if !canonical.starts_with(&vault_root) && !canonical.starts_with(&orion_base) {
            return Err(format!(
                "Entity path must be within Orion: {}",
                expanded
            ));
        }
    } else {
        // Fallback: string-based check for deeply nested new paths
        let vault_str = vault_root.to_string_lossy();
        let orion_str = orion_base.to_string_lossy();
        if !expanded.starts_with(vault_str.as_ref()) && !expanded.starts_with(orion_str.as_ref()) {
            return Err(format!(
                "Entity path must be within Orion: {}",
                expanded
            ));
        }
    }

    Ok(expanded)
}

/// Expand `~` prefix to home directory.
fn expand_tilde(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return PathBuf::from(home).join(rest).to_string_lossy().to_string();
        }
    } else if path == "~" {
        if let Some(home) = dirs::home_dir() {
            return home.to_string_lossy().to_string();
        }
    }
    path.to_string()
}

/// Insert a new task into the para_tasks SQLite table.
///
/// When `seq` is `None`, seq is computed atomically via a subquery
/// (`COALESCE(MAX(seq), 0) + 1` for the same source_path prefix).
/// This avoids TOCTOU races from separate SELECT + INSERT connections.
#[allow(clippy::too_many_arguments)]
fn insert_task_to_db(
    id: &str,
    title: &str,
    status: &str,
    priority: i64,
    due_date: Option<&str>,
    do_date: Option<&str>,
    assignee: Option<&str>,
    blocked_by: Option<&str>,
    project_id: Option<&str>,
    area_id: Option<&str>,
    parent_id: Option<&str>,
    url: Option<&str>,
    notes: Option<&str>,
    tags_json: &str,
    is_archived: bool,
    source_path: &str,
    created_at: &str,
    updated_at: &str,
    seq: Option<u64>,
    created_by: Option<&str>,
    completed_by: Option<&str>,
    estimate_minutes: Option<i64>,
    recurrence: Option<&str>,
    sort_order: Option<i64>,
    activity_json: Option<&str>,
    session_id: Option<&str>,
) -> Result<u64, String> {
    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_with_pragmas(&db_path)
        .map_err(|e| format!("DB open: {}", e))?;

    if let Some(explicit_seq) = seq {
        // Explicit seq provided — use it directly
        conn.execute(
            "INSERT INTO para_tasks \
             (id, title, status, priority, due_date, do_date, assignee, blocked_by, \
              project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, \
              created_at, updated_at, seq, created_by, completed_by, estimate_minutes, recurrence, sort_order, activity, session_id) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, \
                     ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)",
            rusqlite::params![
                id, title, status, priority, due_date, do_date, assignee, blocked_by,
                project_id, area_id, parent_id, url, notes, tags_json,
                is_archived as i32, source_path, created_at, updated_at,
                explicit_seq as i64, created_by, completed_by, estimate_minutes, recurrence, sort_order, activity_json, session_id,
            ],
        )
        .map_err(|e| format!("insert: {}", e))?;
        Ok(explicit_seq)
    } else {
        // Compute seq atomically via subquery — avoids TOCTOU race.
        // LIKE pattern for seq computation — matches all tasks under this entity directory.
        let seq_pattern = format!("{}%", source_path);
        conn.execute(
            "INSERT INTO para_tasks \
             (id, title, status, priority, due_date, do_date, assignee, blocked_by, \
              project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, \
              created_at, updated_at, seq, created_by, completed_by, estimate_minutes, recurrence, sort_order, activity, session_id) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, \
                     COALESCE((SELECT MAX(seq) FROM para_tasks WHERE source_path LIKE ?19), 0) + 1, \
                     ?20, ?21, ?22, ?23, ?24, ?25, ?26)",
            rusqlite::params![
                id, title, status, priority, due_date, do_date, assignee, blocked_by,
                project_id, area_id, parent_id, url, notes, tags_json,
                is_archived as i32, source_path, created_at, updated_at,
                seq_pattern, created_by, completed_by, estimate_minutes, recurrence, sort_order, activity_json, session_id,
            ],
        )
        .map_err(|e| format!("insert: {}", e))?;

        // Query back the atomically computed seq for the response
        let computed_seq: i64 = conn
            .query_row(
                "SELECT seq FROM para_tasks WHERE id = ?1",
                rusqlite::params![id],
                |row| row.get(0),
            )
            .map_err(|e| format!("seq query: {}", e))?;
        Ok(computed_seq as u64)
    }
}

#[cfg(test)]
mod tests {
    use super::infer_entity_ids;
    use std::fs;

    /// Helper: write a manifest into a fresh temp dir and run `infer_entity_ids`
    /// against that dir.
    fn infer_from_manifest(filename: &str, contents: &str) -> (Option<String>, Option<String>) {
        let dir = std::env::temp_dir().join(format!(
            "orion-task-invoke-test-{}-{}",
            std::process::id(),
            // monotonic-ish suffix so parallel tests don't collide
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        fs::write(dir.join(filename), contents).expect("write manifest");
        let result = infer_entity_ids(&dir.to_string_lossy());
        let _ = fs::remove_dir_all(&dir);
        result
    }

    /// (c) BOTH-FORMAT: a fenceless legacy `_meta.yaml` parses identically.
    #[test]
    fn infer_entity_ids_legacy_meta_yaml_project() {
        let (proj, area) = infer_from_manifest("_meta.yaml", "id: proj_legacy\nname: Legacy");
        assert_eq!(proj, Some("proj_legacy".to_string()));
        assert_eq!(area, None);
    }

    /// Legacy `_meta.yaml` with a quoted area id (quotes stripped by YAML).
    #[test]
    fn infer_entity_ids_legacy_meta_yaml_area_quoted() {
        let (proj, area) = infer_from_manifest("_meta.yaml", "id: \"area_health\"\nname: Health");
        assert_eq!(proj, None);
        assert_eq!(area, Some("area_health".to_string()));
    }

    /// (b) A full `index.md` reads the id from the FRONTMATTER FENCE.
    #[test]
    fn infer_entity_ids_index_md_reads_fence() {
        let md = "---\nid: proj_real\nname: Real\n---\n# Heading\n\nBody.\n";
        let (proj, area) = infer_from_manifest("_meta.yaml", md);
        assert_eq!(proj, Some("proj_real".to_string()));
        assert_eq!(area, None);
    }

    /// (a) CORRUPTION GUARD — a body line `id: proj_WRONG` must never be
    /// returned; the fence id wins.
    #[test]
    fn infer_entity_ids_body_id_never_returned() {
        let md = "---\nid: proj_correct\nname: Demo\n---\n# Notes\n\n    id: proj_WRONG\n\nmore.\n";
        let (proj, area) = infer_from_manifest("_meta.yaml", md);
        assert_eq!(proj, Some("proj_correct".to_string()));
        assert_eq!(area, None);
    }

    /// Missing manifest dir → (None, None).
    #[test]
    fn infer_entity_ids_missing_manifest() {
        let dir = std::env::temp_dir().join(format!(
            "orion-task-invoke-test-missing-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let (proj, area) = infer_entity_ids(&dir.to_string_lossy());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(proj, None);
        assert_eq!(area, None);
    }
}
