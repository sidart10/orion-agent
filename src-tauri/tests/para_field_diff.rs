//! Integration coverage for Wave 2 field-diff emission on real mutation paths.

use std::sync::{Mutex, OnceLock};

use orion_butler_lib::commands::memory::{
    entity_change_query_by_entity_impl, EntityChangeRow,
};
use orion_butler_lib::db::{open_with_pragmas, set_active_db_path};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use orion_butler_lib::sidecar::registry::{para_invoke, task_invoke};
use rusqlite::{params, Connection};
use serde_json::json;
use tempfile::TempDir;

fn test_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn setup_db() -> (TempDir, Connection) {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join("orion.db");

    register_sqlite_vec();
    let conn = open_with_pragmas(db_path.to_str().expect("db path")).expect("open db");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();
    ensure_memory_tables(&conn).expect("ensure memory tables");

    conn.execute_batch(
        r#"
        CREATE TABLE para_projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            status TEXT,
            path TEXT NOT NULL,
            description TEXT,
            metadata TEXT,
            created_at TEXT,
            updated_at TEXT,
            kind TEXT,
            priority TEXT,
            deadline TEXT,
            area_id TEXT,
            owner TEXT,
            goal TEXT,
            start_date TEXT,
            estimated_completion TEXT,
            progress INTEGER,
            tags TEXT,
            heartbeat_cadence TEXT
        );

        CREATE TABLE para_inbox_items (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            source TEXT,
            priority_score INTEGER,
            processed INTEGER NOT NULL DEFAULT 0,
            path TEXT NOT NULL,
            metadata TEXT,
            created_at TEXT,
            updated_at TEXT
        );

        CREATE TABLE para_tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            status TEXT NOT NULL,
            priority INTEGER NOT NULL,
            due_date TEXT,
            do_date TEXT,
            assignee TEXT,
            blocked_by TEXT,
            project_id TEXT,
            area_id TEXT,
            parent_id TEXT,
            url TEXT,
            notes TEXT,
            tags TEXT NOT NULL DEFAULT '[]',
            is_archived INTEGER NOT NULL DEFAULT 0,
            source_path TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            completed_at TEXT,
            seq INTEGER,
            created_by TEXT,
            completed_by TEXT,
            estimate_minutes INTEGER,
            recurrence TEXT,
            sort_order INTEGER,
            activity TEXT NOT NULL DEFAULT '[]',
            session_id TEXT,
            bound_solution_id TEXT
        );
        "#,
    )
    .unwrap();

    set_active_db_path(db_path.to_str().expect("db path"));
    (temp_dir, conn)
}

fn seed_project(conn: &Connection) {
    conn.execute(
        "INSERT INTO para_projects (
            id, name, status, path, description, metadata, created_at, updated_at,
            kind, priority, deadline, area_id, owner, goal, start_date,
            estimated_completion, progress, tags, heartbeat_cadence
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, datetime('now'), datetime('now'),
            ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17
        )",
        params![
            "proj_alpha",
            "Alpha",
            "active",
            "/tmp/Projects/alpha",
            "Initial description",
            "{\"theme\":\"blue\"}",
            "initiative",
            "medium",
            "2026-06-01",
            "area_ops",
            "sid",
            "Ship it",
            "2026-05-01",
            "2026-06-15",
            25i64,
            "[\"focus\"]",
            "weekly",
        ],
    )
    .unwrap();
}

fn seed_inbox_item(conn: &Connection) {
    conn.execute(
        "INSERT INTO para_inbox_items (
            id, type, source, priority_score, processed, path, metadata, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'), datetime('now'))",
        params![
            "inbox_1",
            "note",
            "capture",
            7i64,
            0i64,
            "/tmp/Inbox/note.md",
            "{\"source\":\"capture\"}",
        ],
    )
    .unwrap();
}

fn seed_task(conn: &Connection) {
    conn.execute(
        "INSERT INTO para_tasks (
            id, title, status, priority, due_date, do_date, assignee, blocked_by,
            project_id, area_id, parent_id, url, notes, tags, is_archived, source_path,
            created_at, updated_at, completed_at, seq, created_by, completed_by,
            estimate_minutes, recurrence, sort_order, activity, session_id, bound_solution_id
        ) VALUES (
            ?1, ?2, ?3, ?4, NULL, NULL, NULL, NULL,
            ?5, ?6, NULL, NULL, ?7, ?8, 0, ?9,
            datetime('now'), datetime('now'), NULL, 1, ?10, NULL,
            NULL, NULL, NULL, ?11, NULL, NULL
        )",
        params![
            "task_alpha",
            "Draft spec",
            "todo",
            3i64,
            "proj_alpha",
            "area_ops",
            "Initial notes",
            "[]",
            "/tmp/Projects/alpha",
            "user",
            "[{\"at\":\"2026-04-27T00:00:00Z\",\"action\":\"created\",\"by\":\"user\"}]",
        ],
    )
    .unwrap();
}

fn changes_for_entity(conn: &Connection, entity_id: &str) -> Vec<EntityChangeRow> {
    entity_change_query_by_entity_impl(conn, entity_id, None, Some(100)).expect("query changes")
}

#[test]
fn test_update_project_description_emits_field_update_row() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_project(&conn);

    para_invoke::handle_update_entity(&json!({
        "type": "project",
        "id": "proj_alpha",
        "changes": { "description": "Updated description" }
    }))
    .expect("update project");

    let changes = changes_for_entity(&conn, "proj_alpha");
    assert_eq!(changes.len(), 1);
    let change = &changes[0];
    assert_eq!(change.entity_type, "project");
    assert_eq!(change.field_name.as_deref(), Some("description"));
    assert_eq!(change.old_value.as_deref(), Some("Initial description"));
    assert_eq!(change.new_value.as_deref(), Some("Updated description"));
    assert_eq!(change.change_type, "field_update");
}

#[test]
fn test_rename_project_emits_renamed_row_not_field_update() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_project(&conn);

    para_invoke::handle_update_entity(&json!({
        "type": "project",
        "id": "proj_alpha",
        "changes": { "name": "Alpha Renamed" }
    }))
    .expect("rename project");

    let changes = changes_for_entity(&conn, "proj_alpha");
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].field_name.as_deref(), Some("name"));
    assert_eq!(changes[0].change_type, "renamed");
}

#[test]
fn test_status_transition_to_archived_emits_archive_not_status_transition() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_project(&conn);

    para_invoke::handle_archive_entity(&json!({
        "type": "project",
        "id": "proj_alpha",
        "newPath": "/tmp/Archive/alpha"
    }))
    .expect("archive project");

    let changes = changes_for_entity(&conn, "proj_alpha");
    assert_eq!(changes.len(), 2);
    let status_change = changes
        .iter()
        .find(|change| change.field_name.as_deref() == Some("status"))
        .expect("status change row");
    assert_eq!(status_change.change_type, "archive");
    assert_eq!(status_change.old_value.as_deref(), Some("active"));
    assert_eq!(status_change.new_value.as_deref(), Some("archived"));
}

#[test]
fn test_status_transition_to_non_archived_emits_status_transition() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_project(&conn);

    para_invoke::handle_update_entity(&json!({
        "type": "project",
        "id": "proj_alpha",
        "changes": { "status": "paused" }
    }))
    .expect("status update");

    let changes = changes_for_entity(&conn, "proj_alpha");
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].field_name.as_deref(), Some("status"));
    assert_eq!(changes[0].change_type, "status_transition");
}

#[test]
fn test_multi_field_update_emits_one_row_per_field() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_project(&conn);

    para_invoke::handle_update_entity(&json!({
        "type": "project",
        "id": "proj_alpha",
        "changes": {
            "name": "Alpha 2",
            "description": "Changed",
            "progress": 40
        }
    }))
    .expect("multi update");

    let mut fields: Vec<(String, String)> = changes_for_entity(&conn, "proj_alpha")
        .into_iter()
        .map(|change| {
            (
                change.field_name.expect("field name"),
                change.change_type,
            )
        })
        .collect();
    fields.sort();
    assert_eq!(
        fields,
        vec![
            ("description".to_string(), "field_update".to_string()),
            ("name".to_string(), "renamed".to_string()),
            ("progress".to_string(), "field_update".to_string()),
        ]
    );
}

#[test]
fn test_no_op_update_emits_zero_rows() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_project(&conn);

    para_invoke::handle_update_entity(&json!({
        "type": "project",
        "id": "proj_alpha",
        "changes": { "description": "Initial description" }
    }))
    .expect("no-op update");

    assert!(changes_for_entity(&conn, "proj_alpha").is_empty());
}

#[test]
fn test_failed_update_emits_zero_rows() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();

    let err = para_invoke::handle_update_entity(&json!({
        "type": "project",
        "id": "proj_missing",
        "changes": { "description": "Updated description" }
    }))
    .expect_err("missing project should fail");

    assert!(err.contains("No project found"));
    assert!(changes_for_entity(&conn, "proj_missing").is_empty());
}

#[test]
fn test_json_value_roundtrip_preserves_structured_data() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_task(&conn);

    task_invoke::handle_task_update(&json!({
        "taskId": "task_alpha",
        "tags": ["alpha", "beta"]
    }))
    .expect("update task tags");

    let changes = changes_for_entity(&conn, "task_alpha");
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].entity_type, "task");
    assert_eq!(changes[0].field_name.as_deref(), Some("tags"));
    assert_eq!(changes[0].old_value.as_deref(), Some("[]"));
    assert_eq!(changes[0].new_value.as_deref(), Some("[\"alpha\",\"beta\"]"));
}

#[test]
fn test_process_inbox_item_emits_processed_field_update() {
    let _guard = test_lock().lock().unwrap();
    let (_dir, conn) = setup_db();
    seed_inbox_item(&conn);

    para_invoke::handle_process_inbox_item(&json!({
        "itemId": "inbox_1"
    }))
    .expect("process inbox item");

    let changes = changes_for_entity(&conn, "inbox_1");
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].entity_type, "inbox");
    assert_eq!(changes[0].field_name.as_deref(), Some("processed"));
    assert_eq!(changes[0].change_type, "field_update");
    assert_eq!(changes[0].old_value.as_deref(), Some("0"));
    assert_eq!(changes[0].new_value.as_deref(), Some("1"));
}
