//! Integration tests for task_invoke.rs (PARA Tasks CRUD)
//!
//! Run: cargo test --manifest-path src-tauri/Cargo.toml --test task_invoke
//!
//! These tests exercise the five public handlers:
//!   handle_task_create, handle_task_list, handle_task_update,
//!   handle_task_complete, handle_task_delete
//!
//! Environment setup:
//!   - Each test gets a unique temp dir with its own SQLite DB
//!   - ORION_DB_PATH env var is set per-test (serialized via Mutex)
//!   - For create tests, a subdir is created under ~/Orion/Projects/
//!     (required by validate_entity_path) and cleaned up after
//!   - For list/update/complete/delete tests, rows are inserted directly
//!     into the DB to avoid filesystem dependency

use orion_butler_lib::sidecar::registry::task_invoke::{
    handle_task_create, handle_task_complete, handle_task_delete, handle_task_list,
    handle_task_update,
};

use rusqlite::Connection;
use serde_json::json;
use std::env;
use std::fs;
use std::sync::Mutex;
use tempfile::TempDir;

// ---------------------------------------------------------------------------
// Serialization: env vars are process-global, so tests must run one at a time
// ---------------------------------------------------------------------------

static TEST_MUTEX: Mutex<()> = Mutex::new(());

// ---------------------------------------------------------------------------
// SQL for creating the para_tasks table.
//
// Column set must match the production schema (the inlined migration chain in
// src/db/migrations/runner.ts). The authoritative read-side column list is
// TASK_SELECT_COLS in src/sidecar/registry/task_invoke.rs (30 columns). The
// final four — session_id, bound_solution_id, assignee_type, assignee_id —
// are added by later migrations (session_id + bound_solution_id; 0045 for the
// assignee_* pair). The CREATE/INSERT path writes session_id, so omitting it
// makes every create test panic with "no column named session_id" and (via
// the shared TEST_MUTEX) poison the lock for the rest of the suite.
// ---------------------------------------------------------------------------

const CREATE_PARA_TASKS: &str = "
CREATE TABLE IF NOT EXISTS para_tasks (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'todo',
  priority          INTEGER NOT NULL DEFAULT 3,
  due_date          TEXT,
  do_date           TEXT,
  assignee          TEXT,
  blocked_by        TEXT,
  project_id        TEXT,
  area_id           TEXT,
  parent_id         TEXT,
  url               TEXT,
  notes             TEXT,
  tags              TEXT,
  is_archived       INTEGER NOT NULL DEFAULT 0,
  source_path       TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  completed_at      TEXT,
  seq               INTEGER,
  created_by        TEXT,
  completed_by      TEXT,
  estimate_minutes  INTEGER,
  recurrence        TEXT,
  sort_order        INTEGER,
  activity          TEXT,
  session_id        TEXT,
  bound_solution_id TEXT,
  assignee_type     TEXT CHECK (assignee_type IN ('user', 'agent')),
  assignee_id       TEXT
);
CREATE INDEX IF NOT EXISTS idx_para_tasks_status ON para_tasks(status);
CREATE INDEX IF NOT EXISTS idx_para_tasks_project ON para_tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_area ON para_tasks(area_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_due ON para_tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_do ON para_tasks(do_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_parent ON para_tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_source ON para_tasks(source_path);
CREATE INDEX IF NOT EXISTS idx_para_tasks_archived ON para_tasks(is_archived);
";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/// Set up a file-based SQLite DB in a temp dir and point ORION_DB_PATH at it.
/// Returns (TempDir, db_path_string). TempDir is returned so it stays alive
/// (dropping TempDir deletes the directory).
fn setup_db() -> (TempDir, String) {
    let dir = TempDir::new().expect("create temp dir");
    let db_path = dir.path().join("test.db").to_string_lossy().to_string();

    let conn = Connection::open(&db_path).expect("open DB");
    conn.execute_batch(CREATE_PARA_TASKS).expect("create table");
    drop(conn);

    env::set_var("ORION_DB_PATH", &db_path);
    orion_butler_lib::db::set_active_db_path(&db_path);
    (dir, db_path)
}

/// Create a temporary project directory under ~/Orion/Projects/ that passes
/// validate_entity_path(). Returns (path_string, cleanup_guard).
/// The guard deletes the directory on drop.
struct OrionTestDir {
    path: String,
}

impl OrionTestDir {
    fn new(suffix: &str) -> Self {
        let home = dirs::home_dir().expect("home dir");
        let orion_projects = home.join("Orion").join("Projects");
        fs::create_dir_all(&orion_projects).expect("create ~/Orion/Projects/");

        let dir_name = format!("__test_task_invoke_{}", suffix);
        let path = orion_projects.join(&dir_name);
        fs::create_dir_all(&path).expect("create test project dir");

        OrionTestDir {
            path: path.to_string_lossy().to_string(),
        }
    }

    /// Write a _meta.yaml with the given id and name.
    fn write_meta(&self, id: &str, name: &str) {
        let meta_path = std::path::Path::new(&self.path).join("_meta.yaml");
        fs::write(
            meta_path,
            format!("id: {}\nname: {}\n", id, name),
        )
        .expect("write _meta.yaml");
    }
}

impl Drop for OrionTestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

/// Insert a task directly into the DB (bypassing the handler) for tests that
/// need pre-existing rows.
#[allow(clippy::too_many_arguments)]
fn insert_task_directly(
    db_path: &str,
    id: &str,
    title: &str,
    status: &str,
    priority: &str,
    project_id: Option<&str>,
    area_id: Option<&str>,
    due_date: Option<&str>,
    do_date: Option<&str>,
    source_path: &str,
    tags: &str,
    is_archived: bool,
) {
    // Production stores priority as an INTEGER code (migration 0036). Resolve
    // the slug to its code so direct inserts match what the handlers write/read.
    let priority_code: i64 = match priority {
        "urgent" => 1,
        "high" => 2,
        "medium" => 3,
        "low" => 4,
        "lowest" => 5,
        other => other.parse().unwrap_or(3),
    };
    let conn = Connection::open(db_path).expect("open DB");
    conn.execute(
        "INSERT INTO para_tasks \
         (id, title, status, priority, due_date, do_date, assignee, blocked_by, \
          project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, \
          created_at, updated_at) \
         VALUES (?1,?2,?3,?4,?5,?6,NULL,NULL,?7,?8,NULL,NULL,NULL,?9,?10,?11, \
                 datetime('now'),datetime('now'))",
        rusqlite::params![
            id,
            title,
            status,
            priority_code,
            due_date,
            do_date,
            project_id,
            area_id,
            tags,
            is_archived as i32,
            source_path,
        ],
    )
    .expect("direct insert");
}

/// Count rows in para_tasks.
fn count_tasks(db_path: &str) -> i64 {
    let conn = Connection::open(db_path).expect("open DB");
    conn.query_row("SELECT COUNT(*) FROM para_tasks", [], |row| row.get(0))
        .unwrap_or(0)
}

/// Fetch a single task row as JSON by id.
fn fetch_task(db_path: &str, id: &str) -> Option<serde_json::Value> {
    let conn = Connection::open(db_path).expect("open DB");
    let mut stmt = conn
        .prepare(
            "SELECT id, title, status, priority, due_date, do_date, assignee, blocked_by, \
             project_id, area_id, parent_id, url, notes, tags, is_archived, source_path, \
             created_at, updated_at, completed_at FROM para_tasks WHERE id = ?",
        )
        .ok()?;

    stmt.query_row(rusqlite::params![id], |row| {
        Ok(json!({
            "id": row.get::<_, String>(0).unwrap_or_default(),
            "title": row.get::<_, String>(1).unwrap_or_default(),
            "status": row.get::<_, String>(2).unwrap_or_default(),
            "priority": row.get::<_, i64>(3).unwrap_or(3),
            "dueDate": row.get::<_, Option<String>>(4).unwrap_or(None),
            "doDate": row.get::<_, Option<String>>(5).unwrap_or(None),
            "assignee": row.get::<_, Option<String>>(6).unwrap_or(None),
            "blockedBy": row.get::<_, Option<String>>(7).unwrap_or(None),
            "projectId": row.get::<_, Option<String>>(8).unwrap_or(None),
            "areaId": row.get::<_, Option<String>>(9).unwrap_or(None),
            "parentId": row.get::<_, Option<String>>(10).unwrap_or(None),
            "url": row.get::<_, Option<String>>(11).unwrap_or(None),
            "notes": row.get::<_, Option<String>>(12).unwrap_or(None),
            "tags": row.get::<_, Option<String>>(13).unwrap_or(None),
            "isArchived": row.get::<_, i32>(14).unwrap_or(0) != 0,
            "sourcePath": row.get::<_, String>(15).unwrap_or_default(),
            "createdAt": row.get::<_, String>(16).unwrap_or_default(),
            "updatedAt": row.get::<_, String>(17).unwrap_or_default(),
            "completedAt": row.get::<_, Option<String>>(18).unwrap_or(None),
        }))
    })
    .ok()
}

// ═══════════════════════════════════════════════════════════════════════════
// CREATE tests
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_task_create_basic() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();
    let orion_dir = OrionTestDir::new("create_basic");

    let args = json!({
        "title": "Buy groceries",
        "entityPath": &orion_dir.path,
    });

    let result = handle_task_create(&args).expect("create should succeed");

    // Return value checks
    assert_eq!(result["title"], "Buy groceries");
    assert_eq!(result["status"], "todo");
    assert_eq!(result["priority"], 3); // medium = integer code 3 (migration 0036)
    assert!(result["id"].as_str().unwrap().starts_with("task_"));
    assert!(result["createdAt"].as_str().is_some());
    assert!(result["updatedAt"].as_str().is_some());
    assert!(result["completedAt"].is_null());

    // DB row exists
    let task_id = result["id"].as_str().unwrap();
    let row = fetch_task(&db_path, task_id);
    assert!(row.is_some(), "task should exist in DB");
    assert_eq!(row.unwrap()["title"], "Buy groceries");
}

#[test]
fn test_task_create_all_fields() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();
    let orion_dir = OrionTestDir::new("create_all");

    let args = json!({
        "title": "Detailed task",
        "entityPath": &orion_dir.path,
        "status": "doing",
        "priority": "high",
        "dueDate": "2026-03-01",
        "doDate": "2026-02-28",
        "notes": "Some important notes",
        "tags": ["urgent", "work"],
        "url": "https://example.com",
        "assignee": "alice",
        "blockedBy": "task_other123",
        "parentId": "task_parent99",
    });

    let result = handle_task_create(&args).expect("create should succeed");

    assert_eq!(result["title"], "Detailed task");
    assert_eq!(result["status"], "doing");
    assert_eq!(result["priority"], 2); // high = integer code 2 (migration 0036)
    assert_eq!(result["dueDate"], "2026-03-01");
    assert_eq!(result["doDate"], "2026-02-28");
    assert_eq!(result["notes"], "Some important notes");
    assert_eq!(result["url"], "https://example.com");
    assert_eq!(result["assignee"], "alice");
    assert_eq!(result["blockedBy"], "task_other123");
    assert_eq!(result["parentId"], "task_parent99");
    assert_eq!(result["tags"], json!(["urgent", "work"]));

    // DB row has all fields
    let task_id = result["id"].as_str().unwrap();
    let row = fetch_task(&db_path, task_id).expect("row should exist");
    assert_eq!(row["priority"], 2); // high = integer code 2 (migration 0036)
    assert_eq!(row["assignee"], "alice");
}

#[test]
fn test_task_create_generates_id() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();
    let orion_dir = OrionTestDir::new("create_id");

    let args = json!({
        "title": "ID check",
        "entityPath": &orion_dir.path,
    });

    let result = handle_task_create(&args).expect("create should succeed");
    let id = result["id"].as_str().unwrap();

    // ID format: task_ + 12 alphanumeric chars = 17 total
    assert!(id.starts_with("task_"), "ID should start with task_");
    assert_eq!(id.len(), 17, "ID should be 17 chars (task_ + 12)");

    // The suffix should be alphanumeric
    let suffix = &id[5..];
    assert!(
        suffix.chars().all(|c| c.is_ascii_alphanumeric()),
        "ID suffix should be alphanumeric: {}",
        suffix
    );
}

#[test]
fn test_task_create_infers_project_id() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();
    let orion_dir = OrionTestDir::new("create_proj_id");
    orion_dir.write_meta("proj_test123", "Test Project");

    let args = json!({
        "title": "Project task",
        "entityPath": &orion_dir.path,
    });

    let result = handle_task_create(&args).expect("create should succeed");

    assert_eq!(
        result["projectId"], "proj_test123",
        "Should infer projectId from _meta.yaml"
    );
    // areaId should be null since the ID starts with proj_
    assert!(
        result["areaId"].is_null(),
        "areaId should be null for a project entity"
    );
}

#[test]
fn test_task_create_infers_area_id() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    // Create under ~/Orion/Projects/ (still valid path) but with area_ id
    let orion_dir = OrionTestDir::new("create_area_id");
    orion_dir.write_meta("area_health", "Health & Fitness");

    let args = json!({
        "title": "Area task",
        "entityPath": &orion_dir.path,
    });

    let result = handle_task_create(&args).expect("create should succeed");

    assert!(
        result["projectId"].is_null(),
        "projectId should be null for an area entity"
    );
    assert_eq!(
        result["areaId"], "area_health",
        "Should infer areaId from _meta.yaml"
    );
}

#[test]
fn test_task_create_missing_title() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    let args = json!({
        "entityPath": "/some/path",
    });

    let err = handle_task_create(&args).unwrap_err();
    assert!(err.contains("title required"), "should require title: {}", err);
}

#[test]
fn test_task_create_defaults_to_inbox_on_empty_entity_path() {
    // Behavior change (post-Phase-3B): an omitted/empty entityPath no longer
    // errors — it defaults to the vault Inbox directory and the task is created.
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let result = handle_task_create(&json!({
        "title": "Inbox task",
    }))
    .expect("create should default to Inbox, not error");

    assert_eq!(result["title"], "Inbox task");
    assert!(
        result["sourcePath"]
            .as_str()
            .unwrap_or_default()
            .ends_with("Inbox"),
        "empty entityPath should resolve to the vault Inbox: {:?}",
        result["sourcePath"]
    );

    // Row persisted in the DB
    let task_id = result["id"].as_str().unwrap();
    assert!(
        fetch_task(&db_path, task_id).is_some(),
        "task should exist in DB"
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// LIST tests
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_task_list_no_filters() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    // Insert 3 tasks (none archived)
    insert_task_directly(&db_path, "task_a1", "Alpha", "todo", "high", None, None, None, None, "/src/a", "[]", false);
    insert_task_directly(&db_path, "task_b2", "Beta", "doing", "medium", None, None, None, None, "/src/b", "[]", false);
    insert_task_directly(&db_path, "task_c3", "Gamma", "done", "low", None, None, None, None, "/src/c", "[]", false);

    // Also insert an archived task -- should NOT appear
    insert_task_directly(&db_path, "task_d4", "Delta", "todo", "high", None, None, None, None, "/src/d", "[]", true);

    let result = handle_task_list(&json!({})).expect("list should succeed");
    let tasks = result.as_array().expect("should be array");

    assert_eq!(tasks.len(), 3, "should return 3 non-archived tasks");

    // Verify ordering: high priority first
    assert_eq!(tasks[0]["id"], "task_a1", "high priority first");
}

#[test]
fn test_task_list_by_project() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    insert_task_directly(&db_path, "task_p1", "Proj A task", "todo", "medium", Some("proj_aaa"), None, None, None, "/a", "[]", false);
    insert_task_directly(&db_path, "task_p2", "Proj B task", "todo", "medium", Some("proj_bbb"), None, None, None, "/b", "[]", false);
    insert_task_directly(&db_path, "task_p3", "Proj A task 2", "doing", "high", Some("proj_aaa"), None, None, None, "/a", "[]", false);

    let result = handle_task_list(&json!({ "projectId": "proj_aaa" })).expect("list");
    let tasks = result.as_array().expect("array");

    assert_eq!(tasks.len(), 2, "should return 2 tasks for proj_aaa");
    assert!(
        tasks.iter().all(|t| t["projectId"] == "proj_aaa"),
        "all returned tasks should belong to proj_aaa"
    );
}

#[test]
fn test_task_list_by_status() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    insert_task_directly(&db_path, "task_s1", "Todo 1", "todo", "medium", None, None, None, None, "/s", "[]", false);
    insert_task_directly(&db_path, "task_s2", "Doing 1", "doing", "medium", None, None, None, None, "/s", "[]", false);
    insert_task_directly(&db_path, "task_s3", "Todo 2", "todo", "high", None, None, None, None, "/s", "[]", false);

    let result = handle_task_list(&json!({ "status": "todo" })).expect("list");
    let tasks = result.as_array().expect("array");

    assert_eq!(tasks.len(), 2, "should return 2 todo tasks");
    assert!(
        tasks.iter().all(|t| t["status"] == "todo"),
        "all returned tasks should be todo"
    );
}

#[test]
fn test_task_list_relaxed_status_filter() {
    // Behavior change: list no longer rejects a non-standard status — it warns
    // and filters by it verbatim (custom per-entity statuses are allowed).
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    insert_task_directly(&db_path, "task_cs1", "Custom", "in_review", "medium", None, None, None, None, "/cs", "[]", false);
    insert_task_directly(&db_path, "task_cs2", "Standard", "todo", "medium", None, None, None, None, "/cs", "[]", false);

    let result = handle_task_list(&json!({ "status": "in_review" })).expect("non-standard status must not error");
    let tasks = result.as_array().expect("array");

    assert_eq!(tasks.len(), 1, "should filter by the custom status");
    assert_eq!(tasks[0]["id"], "task_cs1");
}

#[test]
fn test_task_list_rejects_out_of_range_priority() {
    // The slug-validation that the old `priority: "critical"` test exercised is
    // gone (unknown slugs resolve to None and are ignored), but an out-of-range
    // INTEGER priority is still rejected.
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    let err = handle_task_list(&json!({ "priority": 7 })).unwrap_err();
    assert!(
        err.contains("Invalid priority"),
        "out-of-range integer priority should be rejected: {}",
        err
    );
}

#[test]
fn test_task_list_today_only() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let today = "2026-02-22";
    insert_task_directly(&db_path, "task_t1", "Today task", "todo", "medium", None, None, None, Some(today), "/t", "[]", false);
    insert_task_directly(&db_path, "task_t2", "Tomorrow task", "todo", "medium", None, None, None, Some("2026-02-23"), "/t", "[]", false);
    insert_task_directly(&db_path, "task_t3", "Due today", "todo", "medium", None, None, Some(today), None, "/t", "[]", false);

    let result = handle_task_list(&json!({
        "todayOnly": true,
        "todayDate": today,
    }))
    .expect("list");
    let tasks = result.as_array().expect("array");

    assert_eq!(tasks.len(), 2, "should return tasks with do_date or due_date matching today");

    let ids: Vec<&str> = tasks.iter().map(|t| t["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&"task_t1"), "should include do_date=today task");
    assert!(ids.contains(&"task_t3"), "should include due_date=today task");
    assert!(!ids.contains(&"task_t2"), "should exclude tomorrow task");
}

#[test]
fn test_task_list_pagination() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    // Insert 5 tasks with same priority so ordering is by created_at DESC
    for i in 0..5 {
        insert_task_directly(
            &db_path,
            &format!("task_pg{}", i),
            &format!("Task {}", i),
            "todo",
            "medium",
            None, None, None, None,
            "/pg",
            "[]",
            false,
        );
    }

    // Get first page (limit 2)
    let page1 = handle_task_list(&json!({ "limit": 2, "offset": 0 })).expect("page1");
    assert_eq!(page1.as_array().unwrap().len(), 2, "page 1 should have 2 items");

    // Get second page
    let page2 = handle_task_list(&json!({ "limit": 2, "offset": 2 })).expect("page2");
    assert_eq!(page2.as_array().unwrap().len(), 2, "page 2 should have 2 items");

    // Get third page (only 1 left)
    let page3 = handle_task_list(&json!({ "limit": 2, "offset": 4 })).expect("page3");
    assert_eq!(page3.as_array().unwrap().len(), 1, "page 3 should have 1 item");

    // Verify no overlap between pages
    let ids1: Vec<&str> = page1.as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap()).collect();
    let ids2: Vec<&str> = page2.as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap()).collect();
    for id in &ids1 {
        assert!(
            !ids2.contains(id),
            "page1 and page2 should not overlap: {}",
            id
        );
    }
}

#[test]
fn test_task_list_limit_capped_at_100() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    // Insert 3 tasks
    for i in 0..3 {
        insert_task_directly(
            &db_path,
            &format!("task_cap{}", i),
            &format!("Cap {}", i),
            "todo",
            "medium",
            None, None, None, None,
            "/cap",
            "[]",
            false,
        );
    }

    // Request limit=999, should be capped to 100 internally but still return 3
    let result = handle_task_list(&json!({ "limit": 999 })).expect("list");
    assert_eq!(result.as_array().unwrap().len(), 3);
}

#[test]
fn test_task_list_priority_ordering() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    insert_task_directly(&db_path, "task_lo", "Low", "todo", "low", None, None, None, None, "/o", "[]", false);
    insert_task_directly(&db_path, "task_hi", "High", "todo", "high", None, None, None, None, "/o", "[]", false);
    insert_task_directly(&db_path, "task_md", "Medium", "todo", "medium", None, None, None, None, "/o", "[]", false);

    let result = handle_task_list(&json!({})).expect("list");
    let tasks = result.as_array().unwrap();

    assert_eq!(tasks[0]["priority"], 2, "high priority first"); // 2 < 3 < 4, ORDER BY priority ASC
    assert_eq!(tasks[1]["priority"], 3, "medium priority second");
    assert_eq!(tasks[2]["priority"], 4, "low priority third");
}

// ═══════════════════════════════════════════════════════════════════════════
// UPDATE tests
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_task_update_status() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    // Create a tasks.yaml so update_task_in_yaml doesn't fail
    let source_dir = TempDir::new().expect("tmp");
    let source_path = format!("{}/tasks.yaml", source_dir.path().display());

    // Insert task directly with a writable source_path
    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_upd1', 'Update me', 'todo', 'medium', '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert");
    drop(conn);

    // Write initial tasks.yaml
    fs::write(
        &source_path,
        "version: 1\nupdated_at: '2026-01-01'\ntasks:\n  - id: task_upd1\n    title: Update me\n    status: todo\n    priority: medium\n    created_at: '2026-01-01'\n    updated_at: '2026-01-01'\n",
    ).expect("write yaml");

    let result = handle_task_update(&json!({
        "taskId": "task_upd1",
        "status": "doing",
    }))
    .expect("update should succeed");

    assert_eq!(result["status"], "doing");
    assert_eq!(result["id"], "task_upd1");

    // Verify DB
    let row = fetch_task(&db_path, "task_upd1").expect("row");
    assert_eq!(row["status"], "doing");
}

#[test]
fn test_task_update_multiple_fields() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let source_dir = TempDir::new().expect("tmp");
    let source_path = format!("{}/tasks.yaml", source_dir.path().display());

    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, notes, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_mf1', 'Original', 'todo', 'low', NULL, '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert");
    drop(conn);

    // Write initial tasks.yaml
    fs::write(
        &source_path,
        "version: 1\nupdated_at: '2026-01-01'\ntasks:\n  - id: task_mf1\n    title: Original\n    status: todo\n    priority: low\n    created_at: '2026-01-01'\n    updated_at: '2026-01-01'\n",
    ).expect("write yaml");

    let result = handle_task_update(&json!({
        "taskId": "task_mf1",
        "title": "Renamed",
        "priority": "high",
        "notes": "Added notes",
    }))
    .expect("update");

    assert_eq!(result["title"], "Renamed");
    assert_eq!(result["priority"], 2); // high = integer code 2 (migration 0036)
    assert_eq!(result["notes"], "Added notes");

    let row = fetch_task(&db_path, "task_mf1").expect("row");
    assert_eq!(row["title"], "Renamed");
    assert_eq!(row["priority"], 2);
}

#[test]
fn test_task_update_sets_completed_at_on_done() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let source_dir = TempDir::new().expect("tmp");
    let source_path = format!("{}/tasks.yaml", source_dir.path().display());

    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_done1', 'Finish me', 'doing', 'medium', '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert");
    drop(conn);

    fs::write(
        &source_path,
        "version: 1\nupdated_at: '2026-01-01'\ntasks:\n  - id: task_done1\n    title: Finish me\n    status: doing\n    priority: medium\n    created_at: '2026-01-01'\n    updated_at: '2026-01-01'\n",
    ).expect("write yaml");

    let result = handle_task_update(&json!({
        "taskId": "task_done1",
        "status": "done",
    }))
    .expect("update");

    assert_eq!(result["status"], "done");
    assert!(
        result["completedAt"].as_str().is_some(),
        "completedAt should be set when status=done"
    );

    let row = fetch_task(&db_path, "task_done1").expect("row");
    assert!(row["completedAt"].as_str().is_some());
}

#[test]
fn test_task_update_not_found() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    let err = handle_task_update(&json!({
        "taskId": "task_nonexistent",
        "title": "ghost",
    }))
    .unwrap_err();

    assert!(
        err.contains("not found") || err.contains("Task not found"),
        "should return not found error: {}",
        err
    );
}

#[test]
fn test_task_update_no_fields() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let source_dir = TempDir::new().expect("tmp");
    let source_path = format!("{}/tasks.yaml", source_dir.path().display());

    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_nf1', 'No fields', 'todo', 'medium', '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert");
    drop(conn);

    let err = handle_task_update(&json!({
        "taskId": "task_nf1",
    }))
    .unwrap_err();

    assert!(
        err.contains("No fields to update"),
        "should reject empty update: {}",
        err
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// COMPLETE tests
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_task_complete_basic() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let source_dir = TempDir::new().expect("tmp");
    let source_path = format!("{}/tasks.yaml", source_dir.path().display());

    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_cmp1', 'Complete me', 'doing', 'medium', '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert");
    drop(conn);

    fs::write(
        &source_path,
        "version: 1\nupdated_at: '2026-01-01'\ntasks:\n  - id: task_cmp1\n    title: Complete me\n    status: doing\n    priority: medium\n    created_at: '2026-01-01'\n    updated_at: '2026-01-01'\n",
    ).expect("write yaml");

    let result = handle_task_complete(&json!({
        "taskId": "task_cmp1",
    }))
    .expect("complete should succeed");

    assert_eq!(result["status"], "done");
    assert!(
        result["completedAt"].as_str().is_some(),
        "completedAt should be set"
    );

    // Verify DB
    let row = fetch_task(&db_path, "task_cmp1").expect("row");
    assert_eq!(row["status"], "done");
    assert!(row["completedAt"].as_str().is_some());
}

#[test]
fn test_task_complete_already_done() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let source_dir = TempDir::new().expect("tmp");
    let source_path = format!("{}/tasks.yaml", source_dir.path().display());

    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, tags, is_archived, source_path, created_at, updated_at, completed_at) \
         VALUES ('task_ad1', 'Already done', 'done', 'medium', '[]', 0, ?1, datetime('now'), datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert");
    drop(conn);

    fs::write(
        &source_path,
        "version: 1\nupdated_at: '2026-01-01'\ntasks:\n  - id: task_ad1\n    title: Already done\n    status: done\n    priority: medium\n    created_at: '2026-01-01'\n    updated_at: '2026-01-01'\n    completed_at: '2026-01-01'\n",
    ).expect("write yaml");

    // Should be idempotent -- completing an already-done task should not error
    let result = handle_task_complete(&json!({
        "taskId": "task_ad1",
    }))
    .expect("completing already-done task should not error");

    assert_eq!(result["status"], "done");
}

#[test]
fn test_task_complete_missing_task_id() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    let err = handle_task_complete(&json!({})).unwrap_err();
    assert!(
        err.contains("taskId required"),
        "should require taskId: {}",
        err
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// DELETE tests
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_task_delete_basic() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    let source_dir = TempDir::new().expect("tmp");
    let source_path = format!("{}/tasks.yaml", source_dir.path().display());

    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_del1', 'Delete me', 'todo', 'medium', '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert");
    drop(conn);

    fs::write(
        &source_path,
        "version: 1\nupdated_at: '2026-01-01'\ntasks:\n  - id: task_del1\n    title: Delete me\n    status: todo\n    priority: medium\n    created_at: '2026-01-01'\n    updated_at: '2026-01-01'\n",
    ).expect("write yaml");

    let result = handle_task_delete(&json!({
        "taskId": "task_del1",
    }))
    .expect("delete should succeed");

    assert_eq!(result["deleted"], true);
    assert_eq!(result["taskId"], "task_del1");

    // Verify DB row is gone
    assert_eq!(count_tasks(&db_path), 0, "task should be deleted from DB");
}

#[test]
fn test_task_delete_not_found() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    let err = handle_task_delete(&json!({
        "taskId": "task_ghost999",
    }))
    .unwrap_err();

    assert!(
        err.contains("not found") || err.contains("Task not found"),
        "should return not found error: {}",
        err
    );
}

#[test]
fn test_task_delete_missing_task_id() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    let err = handle_task_delete(&json!({})).unwrap_err();
    assert!(
        err.contains("taskId required"),
        "should require taskId: {}",
        err
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// HELPER tests
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_validate_entity_path_rejects_outside_orion() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();

    // Try to create a task with a path outside ~/Orion/
    let args = json!({
        "title": "Evil task",
        "entityPath": "/tmp/evil-path",
    });

    let err = handle_task_create(&args).unwrap_err();
    assert!(
        err.contains("Entity path must be within Orion"),
        "should reject paths outside ~/Orion/: {}",
        err
    );
}

#[test]
fn test_validate_entity_path_expands_tilde() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, _db_path) = setup_db();
    let orion_dir = OrionTestDir::new("tilde_expand");
    orion_dir.write_meta("proj_tilde", "Tilde Project");

    // Use tilde-prefixed path
    let home = dirs::home_dir().expect("home");
    let dir_name = std::path::Path::new(&orion_dir.path)
        .strip_prefix(&home)
        .expect("should be under home");
    let tilde_path = format!("~/{}", dir_name.display());

    let args = json!({
        "title": "Tilde task",
        "entityPath": &tilde_path,
    });

    let result = handle_task_create(&args).expect("create should succeed with tilde path");
    assert_eq!(result["title"], "Tilde task");
    assert_eq!(result["projectId"], "proj_tilde");

    // The sourcePath in the result should be expanded (no tilde)
    let source_path = result["sourcePath"].as_str().unwrap();
    assert!(
        !source_path.starts_with('~'),
        "sourcePath should be expanded: {}",
        source_path
    );
}

#[test]
fn test_tags_stored_as_json_in_db() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();
    let orion_dir = OrionTestDir::new("tags_json");

    handle_task_create(&json!({
        "title": "Tagged task",
        "entityPath": &orion_dir.path,
        "tags": ["alpha", "beta", "gamma"],
    }))
    .expect("create");

    // Read the raw tags column from DB
    let conn = Connection::open(&db_path).expect("open");
    let raw_tags: String = conn
        .query_row(
            "SELECT tags FROM para_tasks WHERE title = 'Tagged task'",
            [],
            |row| row.get(0),
        )
        .expect("query");

    // Should be valid JSON array
    let parsed: serde_json::Value =
        serde_json::from_str(&raw_tags).expect("tags should be valid JSON");
    assert!(parsed.is_array(), "tags should be a JSON array");
    let arr = parsed.as_array().unwrap();
    assert_eq!(arr.len(), 3);
    assert_eq!(arr[0], "alpha");
    assert_eq!(arr[1], "beta");
    assert_eq!(arr[2], "gamma");
}

#[test]
fn test_list_returns_tags_as_array() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    insert_task_directly(
        &db_path,
        "task_tg1",
        "Tags list",
        "todo",
        "medium",
        None,
        None,
        None,
        None,
        "/tg",
        r#"["x","y"]"#,
        false,
    );

    let result = handle_task_list(&json!({})).expect("list");
    let tasks = result.as_array().unwrap();

    assert_eq!(tasks.len(), 1);
    let tags = &tasks[0]["tags"];
    assert!(tags.is_array(), "tags in list response should be array");
    let arr = tags.as_array().unwrap();
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0], "x");
    assert_eq!(arr[1], "y");
}

#[test]
fn test_is_archived_from_archive_path() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();

    // Create a directory under ~/Orion/ that contains "Archive" in its path
    let home = dirs::home_dir().expect("home");
    let archive_dir = home
        .join("Orion")
        .join("Archive")
        .join("__test_task_invoke_archived");
    fs::create_dir_all(&archive_dir).expect("create archive dir");

    let args = json!({
        "title": "Archived task",
        "entityPath": archive_dir.to_string_lossy(),
    });

    let result = handle_task_create(&args);

    // Clean up before asserting (in case of failure)
    let _ = fs::remove_dir_all(&archive_dir);

    let result = result.expect("create should succeed");
    assert_eq!(
        result["isArchived"], true,
        "Task in Archive path should be marked archived"
    );

    // Also check DB
    let task_id = result["id"].as_str().unwrap();
    let row = fetch_task(&db_path, task_id).expect("row");
    assert_eq!(row["isArchived"], true);
}

// ═══════════════════════════════════════════════════════════════════════════
// VAL-002 — live-index hooks: prune edges on delete, reconcile belongs_to on
// create/update. (Enqueue itself is fail-soft and exercised via the pure
// `bundle_dir_for_reindex` unit test in para_invoke.rs::tests — the queue is
// uninitialized in tests, so enqueue returns false without panicking; here we
// assert the DB-visible side-effects: edge prune + reconcile.)
// ═══════════════════════════════════════════════════════════════════════════

/// Create the auxiliary memory + PARA tables the VAL-002 hooks read/write
/// (memory_edges for prune/reconcile, para_projects/para_areas for the
/// belongs_to reconcile sources). setup_db() only creates para_tasks.
fn create_edge_and_para_tables(db_path: &str) {
    let conn = Connection::open(db_path).expect("open DB");
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS memory_edges (
            from_id TEXT NOT NULL,
            to_id TEXT NOT NULL,
            edge_type TEXT NOT NULL,
            strength REAL NOT NULL DEFAULT 0.5,
            source TEXT NOT NULL DEFAULT 'user',
            conversation_id TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (from_id, to_id, edge_type)
        );
        CREATE TABLE IF NOT EXISTS para_projects (
            id TEXT PRIMARY KEY,
            name TEXT,
            status TEXT,
            path TEXT,
            area_id TEXT,
            created_at TEXT,
            updated_at TEXT
        );
        CREATE TABLE IF NOT EXISTS para_areas (
            id TEXT PRIMARY KEY,
            name TEXT,
            status TEXT,
            path TEXT,
            created_at TEXT,
            updated_at TEXT
        );
        ",
    )
    .expect("create edge/para tables");
}

fn count_edges_referencing(db_path: &str, id: &str) -> i64 {
    let conn = Connection::open(db_path).expect("open DB");
    conn.query_row(
        "SELECT COUNT(*) FROM memory_edges WHERE from_id = ?1 OR to_id = ?1",
        rusqlite::params![id],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

#[test]
fn test_task_delete_prunes_edges_and_chunks() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();
    create_edge_and_para_tables(&db_path);

    let source_dir = TempDir::new().expect("tmp");
    let source_path = source_dir.path().display().to_string();

    // Seed the task + edges referencing it in BOTH directions.
    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_edge1', 'Linked', 'todo', 3, '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![&source_path],
    ).expect("insert task");
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES ('task_edge1', 'proj_x', 'belongs_to', 0.5, 'yaml_sync')",
        [],
    ).expect("insert edge from");
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES ('other_x', 'task_edge1', 'references', 0.5, 'user')",
        [],
    ).expect("insert edge to");
    // An unrelated edge that MUST survive.
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES ('proj_y', 'area_z', 'belongs_to', 0.5, 'yaml_sync')",
        [],
    ).expect("insert unrelated edge");
    drop(conn);

    assert_eq!(count_edges_referencing(&db_path, "task_edge1"), 2, "two edges pre-delete");

    let result = handle_task_delete(&json!({ "taskId": "task_edge1" }))
        .expect("delete should succeed");
    assert_eq!(result["deleted"], true);

    assert_eq!(count_tasks(&db_path), 0, "task row gone");
    assert_eq!(
        count_edges_referencing(&db_path, "task_edge1"),
        0,
        "delete must prune ALL edges referencing the task (both directions)"
    );
    // Unrelated edge untouched.
    let conn = Connection::open(&db_path).expect("open");
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_edges", [], |row| row.get(0))
        .unwrap_or(-1);
    assert_eq!(total, 1, "unrelated edge survives the prune");
}

#[test]
fn test_task_update_reconciles_belongs_to_edge() {
    let _lock = TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
    let (_tmp, db_path) = setup_db();
    create_edge_and_para_tables(&db_path);

    // Seed a real project + task with a project_id pointing at it. The
    // belongs_to edge does NOT exist yet — the update hook's
    // reconcile_para_edges must write it (VAL-014 reads it).
    let conn = Connection::open(&db_path).expect("open");
    conn.execute(
        "INSERT INTO para_projects (id, name, status, path, created_at, updated_at) \
         VALUES ('proj_recon', 'Recon', 'active', '/o/Projects/recon/_meta.yaml', datetime('now'), datetime('now'))",
        [],
    ).expect("insert project");
    let src = TempDir::new().expect("tmp");
    conn.execute(
        "INSERT INTO para_tasks (id, title, status, priority, project_id, tags, is_archived, source_path, created_at, updated_at) \
         VALUES ('task_recon', 'Recon task', 'todo', 3, 'proj_recon', '[]', 0, ?1, datetime('now'), datetime('now'))",
        rusqlite::params![src.path().display().to_string()],
    ).expect("insert task");
    drop(conn);

    // Edge absent before the write.
    let before: i64 = {
        let conn = Connection::open(&db_path).expect("open");
        conn.query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE from_id='task_recon' AND to_id='proj_recon' AND edge_type='belongs_to'",
            [], |row| row.get(0),
        ).unwrap_or(-1)
    };
    assert_eq!(before, 0, "belongs_to edge absent pre-update");

    handle_task_update(&json!({ "taskId": "task_recon", "status": "in_progress" }))
        .expect("update should succeed");

    let after: i64 = {
        let conn = Connection::open(&db_path).expect("open");
        conn.query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE from_id='task_recon' AND to_id='proj_recon' AND edge_type='belongs_to'",
            [], |row| row.get(0),
        ).unwrap_or(-1)
    };
    assert_eq!(after, 1, "reconcile_para_edges must write the task↔project belongs_to edge on update (VAL-014)");
}
