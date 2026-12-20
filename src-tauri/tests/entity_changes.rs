//! Integration test for IMPL-W1-D `entity_changes` (v21).
//!
//! Exercises the public helpers in `orion_butler_lib::commands::memory`:
//!   - `entity_change_insert_impl(conn, id, entity_id, entity_type, change_type,
//!      field_name, old_value, new_value, source, conversation_id)`
//!   - `entity_change_query_by_entity_impl(conn, entity_id, since_iso, limit)`
//!
//! Matches the integration-test pattern established by `memory_edge_query.rs`:
//! compiles against the production library only, bypassing the pre-existing
//! `--lib` compile errors in unrelated modules.
//!
//! Run:  `cargo test --test entity_changes`

use orion_butler_lib::commands::memory::{
    entity_change_insert_impl, entity_change_query_by_entity_impl,
};
use orion_butler_lib::memory::schema::{
    ensure_memory_tables, register_sqlite_vec, MEMORY_SCHEMA_VERSION, MEMORY_TABLES,
};
use rusqlite::Connection;

/// Bring up an in-memory v21 DB. Mirrors the setup used by the
/// `memory_edge_query` integration test.
fn setup_db() -> Connection {
    register_sqlite_vec();
    let conn = Connection::open_in_memory().expect("open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

    ensure_memory_tables(&conn).expect("ensure_memory_tables should succeed");
    conn
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

#[test]
fn schema_version_is_21() {
    assert_eq!(
        MEMORY_SCHEMA_VERSION, 21,
        "v21 bump required for entity_changes migration"
    );
    assert!(
        MEMORY_TABLES.contains(&"entity_changes"),
        "MEMORY_TABLES should list entity_changes"
    );
}

#[test]
fn schema_migration_is_idempotent() {
    let conn = setup_db();
    // Running a second time must be a no-op.
    ensure_memory_tables(&conn).expect("second call ensure_memory_tables");
    ensure_memory_tables(&conn).expect("third call ensure_memory_tables");

    // Table still exists with no duplicate index errors.
    let table_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='entity_changes'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(table_count, 1);

    // Both indexes exist exactly once.
    let idx_entity: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_echanges_entity'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let idx_detected: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_echanges_detected'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(idx_entity, 1);
    assert_eq!(idx_detected, 1);
}

// ---------------------------------------------------------------------------
// entity_change_query_by_entity_impl
// ---------------------------------------------------------------------------

#[test]
fn query_returns_empty_vec_when_no_rows() {
    let conn = setup_db();
    let out = entity_change_query_by_entity_impl(&conn, "proj_missing", None, None)
        .expect("empty query should be Ok");
    assert!(out.is_empty());
}

#[test]
fn insert_query_roundtrip_preserves_all_fields() {
    let conn = setup_db();

    entity_change_insert_impl(
        &conn,
        "chg_1",
        "proj_alpha",
        "project",
        "field_update",
        Some("description"),
        Some(r#""old text""#),
        Some(r#""new text""#),
        "system",
        Some("conv_42"),
    )
    .expect("insert should succeed");

    let rows = entity_change_query_by_entity_impl(&conn, "proj_alpha", None, None).unwrap();
    assert_eq!(rows.len(), 1);
    let r = &rows[0];
    assert_eq!(r.id, "chg_1");
    assert_eq!(r.entity_id, "proj_alpha");
    assert_eq!(r.entity_type, "project");
    assert_eq!(r.field_name.as_deref(), Some("description"));
    assert_eq!(r.old_value.as_deref(), Some(r#""old text""#));
    assert_eq!(r.new_value.as_deref(), Some(r#""new text""#));
    assert_eq!(r.change_type, "field_update");
    assert_eq!(r.source, "system");
    assert_eq!(r.conversation_id.as_deref(), Some("conv_42"));
    assert!(!r.detected_at.is_empty(), "detected_at should default to now");
}

#[test]
fn query_scopes_to_requested_entity_id() {
    let conn = setup_db();

    entity_change_insert_impl(
        &conn, "chg_a", "proj_alpha", "project", "created",
        None, None, None, "system", None,
    )
    .unwrap();
    entity_change_insert_impl(
        &conn, "chg_b", "proj_beta", "project", "created",
        None, None, None, "system", None,
    )
    .unwrap();

    let alpha = entity_change_query_by_entity_impl(&conn, "proj_alpha", None, None).unwrap();
    assert_eq!(alpha.len(), 1);
    assert_eq!(alpha[0].id, "chg_a");

    let beta = entity_change_query_by_entity_impl(&conn, "proj_beta", None, None).unwrap();
    assert_eq!(beta.len(), 1);
    assert_eq!(beta[0].id, "chg_b");
}

#[test]
fn query_orders_by_detected_at_desc() {
    let conn = setup_db();

    // Insert three rows with explicit detected_at to force deterministic ordering.
    for (i, id) in ["old", "mid", "new"].iter().enumerate() {
        conn.execute(
            "INSERT INTO entity_changes
               (id, entity_id, entity_type, change_type, detected_at, source)
             VALUES (?1, 'proj_x', 'project', 'created', ?2, 'system')",
            rusqlite::params![id, format!("2026-04-{:02} 10:00:00", 10 + i)],
        )
        .unwrap();
    }

    let rows = entity_change_query_by_entity_impl(&conn, "proj_x", None, None).unwrap();
    let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, vec!["new", "mid", "old"]);
}

#[test]
fn query_since_iso_filters_out_older_rows() {
    let conn = setup_db();

    conn.execute(
        "INSERT INTO entity_changes (id, entity_id, entity_type, change_type, detected_at, source)
         VALUES ('before', 'proj_x', 'project', 'created', '2026-04-10 10:00:00', 'system')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO entity_changes (id, entity_id, entity_type, change_type, detected_at, source)
         VALUES ('after',  'proj_x', 'project', 'created', '2026-04-20 10:00:00', 'system')",
        [],
    )
    .unwrap();

    let rows = entity_change_query_by_entity_impl(
        &conn,
        "proj_x",
        Some("2026-04-15 00:00:00"),
        None,
    )
    .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "after");
}

#[test]
fn query_limit_caps_row_count() {
    let conn = setup_db();

    for i in 0..10 {
        entity_change_insert_impl(
            &conn,
            &format!("chg_{}", i),
            "proj_x",
            "project",
            "field_update",
            Some("status"),
            None,
            None,
            "system",
            None,
        )
        .unwrap();
    }

    let capped = entity_change_query_by_entity_impl(&conn, "proj_x", None, Some(3)).unwrap();
    assert_eq!(capped.len(), 3);

    let default_limit = entity_change_query_by_entity_impl(&conn, "proj_x", None, None).unwrap();
    assert_eq!(default_limit.len(), 10, "10 rows fit under the 100 default");
}

#[test]
fn query_limit_is_hard_capped_at_1000() {
    let conn = setup_db();
    // Ask for 9999 — impl should clamp to 1000. We only validate behaviour
    // indirectly (no panic / no rusqlite error for absurd bind value).
    let out =
        entity_change_query_by_entity_impl(&conn, "proj_x", None, Some(9999)).unwrap();
    assert!(out.is_empty(), "no rows inserted — still empty result");
}

#[test]
fn insert_preserves_json_encoded_values_byte_for_byte() {
    let conn = setup_db();

    let old_json = r#"{"status":"active","priority":3}"#;
    let new_json = r#"{"status":"done","priority":3,"completed_at":"2026-04-20T15:00:00Z"}"#;

    entity_change_insert_impl(
        &conn,
        "chg_json",
        "task_42",
        "task",
        "field_update",
        Some("status"),
        Some(old_json),
        Some(new_json),
        "agent",
        Some("conv_99"),
    )
    .unwrap();

    let rows = entity_change_query_by_entity_impl(&conn, "task_42", None, None).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].old_value.as_deref(), Some(old_json));
    assert_eq!(rows[0].new_value.as_deref(), Some(new_json));
    assert_eq!(rows[0].source, "agent");
}

#[test]
fn insert_rejects_duplicate_id() {
    let conn = setup_db();

    entity_change_insert_impl(
        &conn, "chg_dup", "proj_x", "project", "created",
        None, None, None, "system", None,
    )
    .unwrap();

    let err = entity_change_insert_impl(
        &conn, "chg_dup", "proj_x", "project", "created",
        None, None, None, "system", None,
    )
    .expect_err("duplicate PRIMARY KEY must error");
    assert!(
        err.contains("UNIQUE") || err.contains("PRIMARY KEY") || err.contains("constraint"),
        "error should mention uniqueness violation, got: {}",
        err
    );
}
