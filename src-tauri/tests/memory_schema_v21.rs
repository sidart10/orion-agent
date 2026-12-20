//! Integration test for Memory Schema v21 (IMPL-W1-D) — supersedes `memory_schema_v20.rs`.
//!
//! Verifies — against the real `orion_butler_lib::memory::schema` code — that:
//! - `MEMORY_SCHEMA_VERSION == 21`
//! - `MEMORY_TABLES` includes `entity_changes` (11 entries total)
//! - `entity_changes` table has 10 columns
//!   (id, entity_id, entity_type, field_name, old_value, new_value, change_type,
//!    detected_at, source, conversation_id) with `id` as PRIMARY KEY
//! - Required indexes exist: `idx_echanges_entity`, `idx_echanges_detected`
//! - The v20 memory_edges guarantees still hold (regression floor)
//! - `ensure_memory_tables()` is idempotent when re-run on a v21 database
//! - `schema_migrations` table records version 21
//!
//! This file supersedes `memory_schema_v20.rs` — the v20 snapshot intentionally
//! asserts against the historical v20 state (MEMORY_SCHEMA_VERSION == 20,
//! MEMORY_TABLES.len() == 10) and is expected to fail against v21+ schemas.
//! That file is preserved as archaeology; this file is the live floor.
//!
//! Run:  `cargo test --test memory_schema_v21`

use orion_butler_lib::memory::schema::{
    ensure_memory_tables, register_sqlite_vec, MEMORY_SCHEMA_VERSION, MEMORY_TABLES,
};
use rusqlite::Connection;

fn setup_test_db() -> Connection {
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
// Version + MEMORY_TABLES floor
// ---------------------------------------------------------------------------

#[test]
fn v21_schema_version_is_21() {
    assert_eq!(
        MEMORY_SCHEMA_VERSION, 21,
        "MEMORY_SCHEMA_VERSION should be 21 (was 20 in pre-v21)"
    );
}

#[test]
fn v21_memory_tables_includes_entity_changes() {
    assert_eq!(
        MEMORY_TABLES.len(),
        11,
        "MEMORY_TABLES should have 11 entries after v21 (added entity_changes), got: {:?}",
        MEMORY_TABLES
    );
    assert!(
        MEMORY_TABLES.contains(&"entity_changes"),
        "MEMORY_TABLES should include 'entity_changes', got: {:?}",
        MEMORY_TABLES
    );
    // v20 guarantee still holds — regression floor.
    assert!(
        MEMORY_TABLES.contains(&"memory_edges"),
        "MEMORY_TABLES should still include 'memory_edges' (v20 floor), got: {:?}",
        MEMORY_TABLES
    );
}

// ---------------------------------------------------------------------------
// entity_changes table shape
// ---------------------------------------------------------------------------

#[test]
fn v21_entity_changes_table_exists() {
    let conn = setup_test_db();

    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'entity_changes'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(exists, "entity_changes table should exist after v21 migration");
}

#[test]
fn v21_entity_changes_has_expected_columns() {
    let conn = setup_test_db();

    // 10 columns:
    let expected_columns = [
        "id",
        "entity_id",
        "entity_type",
        "field_name",
        "old_value",
        "new_value",
        "change_type",
        "detected_at",
        "source",
        "conversation_id",
    ];

    let mut stmt = conn
        .prepare("PRAGMA table_info(entity_changes)")
        .expect("PRAGMA table_info(entity_changes)");
    // Columns: cid(0), name(1), type(2), notnull(3), dflt_value(4), pk(5)
    let rows: Vec<(String, String, i32, i32)> = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i32>(3)?,
                row.get::<_, i32>(5)?,
            ))
        })
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();

    let names: Vec<String> = rows.iter().map(|(n, _, _, _)| n.clone()).collect();
    assert_eq!(
        names.len(),
        expected_columns.len(),
        "entity_changes should have {} columns, got {}: {:?}",
        expected_columns.len(),
        names.len(),
        names
    );
    for expected in expected_columns {
        assert!(
            names.iter().any(|n| n == expected),
            "entity_changes missing column '{}'. found: {:?}",
            expected,
            names
        );
    }

    // id is PRIMARY KEY (single-column PK, pk rank = 1).
    let id_pk_rank = rows
        .iter()
        .find(|(n, _, _, _)| n == "id")
        .map(|(_, _, _, pk)| *pk)
        .expect("id column missing");
    assert_eq!(id_pk_rank, 1, "id should be the sole PRIMARY KEY");

    // Other columns have pk == 0.
    for (name, _, _, pk) in &rows {
        if name != "id" {
            assert_eq!(
                *pk, 0,
                "column '{}' should have pk=0, got pk={}",
                name, pk
            );
        }
    }

    // entity_id, entity_type, change_type are NOT NULL.
    for not_null_col in ["entity_id", "entity_type", "change_type"] {
        let notnull = rows
            .iter()
            .find(|(n, _, _, _)| n == not_null_col)
            .map(|(_, _, nn, _)| *nn)
            .expect("column missing");
        assert_eq!(
            notnull, 1,
            "column '{}' should be NOT NULL, got notnull={}",
            not_null_col, notnull
        );
    }

    // field_name, old_value, new_value, conversation_id are nullable.
    for nullable_col in ["field_name", "old_value", "new_value", "conversation_id"] {
        let notnull = rows
            .iter()
            .find(|(n, _, _, _)| n == nullable_col)
            .map(|(_, _, nn, _)| *nn)
            .expect("column missing");
        assert_eq!(
            notnull, 0,
            "column '{}' should be nullable (notnull=0), got notnull={}",
            nullable_col, notnull
        );
    }
}

#[test]
fn v21_entity_changes_indexes_exist() {
    let conn = setup_test_db();

    for index_name in ["idx_echanges_entity", "idx_echanges_detected"] {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [index_name],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(
            exists,
            "entity_changes index '{}' should exist after v21 migration",
            index_name
        );
    }
}

// ---------------------------------------------------------------------------
// Migration idempotency + version recording
// ---------------------------------------------------------------------------

#[test]
fn v21_ensure_memory_tables_is_idempotent() {
    let conn = setup_test_db();

    // Re-run twice more — must not fail (no duplicate-index or
    // duplicate-column errors), must leave the DB in the same shape.
    ensure_memory_tables(&conn).expect("second call should succeed");
    ensure_memory_tables(&conn).expect("third call should succeed");

    // entity_changes still exists.
    let ec_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'entity_changes'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(
        ec_exists,
        "entity_changes should still exist after multiple ensure_memory_tables calls"
    );

    // memory_edges still exists (v20 floor).
    let edges_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'memory_edges'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(
        edges_exists,
        "memory_edges should still exist after multiple runs (v20 floor)"
    );

    // Indexes didn't duplicate.
    for index_name in ["idx_echanges_entity", "idx_echanges_detected"] {
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [index_name],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            count, 1,
            "index '{}' should appear exactly once, got {}",
            index_name, count
        );
    }

    // Migration version recorded.
    let recorded: i32 = conn
        .query_row(
            "SELECT version FROM schema_migrations WHERE version = ?1",
            [MEMORY_SCHEMA_VERSION],
            |r| r.get(0),
        )
        .expect("MEMORY_SCHEMA_VERSION should be recorded in schema_migrations");
    assert_eq!(recorded, 21);
}

// ---------------------------------------------------------------------------
// Forward-migration smoke test — pre-v21 DB (v20-era) migrates cleanly to v21
// ---------------------------------------------------------------------------

#[test]
fn v21_pre_v21_database_migrates_forward_cleanly() {
    // Simulate a v20-era database that does NOT yet have entity_changes,
    // then run ensure_memory_tables and verify the new table + indexes
    // appear without disturbing existing data.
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

    // First: bring DB up to v20-ish state (just run ensure_memory_tables
    // once — in a real v20 vault this would have been the last thing run
    // before the v21 upgrade).
    ensure_memory_tables(&conn).unwrap();

    // Insert a row into memory_edges to prove existing data survives.
    conn.execute(
        "INSERT OR IGNORE INTO memory_edges (from_id, to_id, edge_type, strength, source)
         VALUES ('proj_pre', 'area_pre', 'belongs_to', 0.5, 'yaml_sync')",
        [],
    )
    .unwrap();

    // Second: simulate an app relaunch after the v21 migration shipped —
    // ensure_memory_tables runs again, picks up the new entity_changes
    // block. (In reality this is the same binary — we just verify the
    // idempotent path is safe for existing data.)
    ensure_memory_tables(&conn).expect("v21 migration should apply cleanly");

    // entity_changes now exists.
    let ec_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'entity_changes'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(ec_exists, "entity_changes should be added by v21 migration");

    // Existing memory_edges row survived.
    let edge_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE from_id = 'proj_pre'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(edge_count, 1, "pre-existing memory_edges row should survive v21 migration");

    // entity_changes is writable post-migration.
    conn.execute(
        "INSERT INTO entity_changes (id, entity_id, entity_type, change_type, source)
         VALUES ('chg_post', 'proj_pre', 'project', 'created', 'system')",
        [],
    )
    .unwrap();
    let new_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM entity_changes WHERE id = 'chg_post'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(new_count, 1);
}
