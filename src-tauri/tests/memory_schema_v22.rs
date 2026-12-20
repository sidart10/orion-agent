//! Integration test for Memory Schema v22 (IMPL-W2-C) — supersedes `memory_schema_v21.rs`.
//!
//! Verifies — against the real `orion_butler_lib::memory::schema` code — that:
//! - `MEMORY_SCHEMA_VERSION == 22`
//! - `MEMORY_TABLES` includes `page_versions` (12 entries total)
//! - `page_versions` has the 5 columns specified in IMPL-W2-C
//!   (id, path, hash, detected_at, diff_snippet) with `id` as PRIMARY KEY
//! - Required index exists: `idx_page_versions_path`
//! - The v21 guarantees still hold (`entity_changes` + `memory_edges` remain listed)
//! - `ensure_memory_tables()` is idempotent when re-run on a v22 database
//! - A minimal pre-v22 database migrates forward without losing `entity_changes` rows
//!
//! Run: `cargo test --test memory_schema_v22`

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

#[test]
fn v22_schema_version_is_22() {
    // v23 (VAL-006b) added extracted_text_cache and bumped the version. The
    // version is monotonic — this floor assertion guards the v22 page_versions
    // migration is still part of the (now-higher) schema.
    assert!(
        MEMORY_SCHEMA_VERSION >= 23,
        "MEMORY_SCHEMA_VERSION should be >= 23 after v23 (extracted_text_cache), got {}",
        MEMORY_SCHEMA_VERSION
    );
}

#[test]
fn v22_memory_tables_includes_page_versions() {
    // v23 (VAL-006b) appended extracted_text_cache → 13 entries.
    assert_eq!(
        MEMORY_TABLES.len(),
        13,
        "MEMORY_TABLES should have 13 entries after v23 (added extracted_text_cache), got: {:?}",
        MEMORY_TABLES
    );
    assert!(
        MEMORY_TABLES.contains(&"page_versions"),
        "MEMORY_TABLES should include 'page_versions', got: {:?}",
        MEMORY_TABLES
    );
    assert!(
        MEMORY_TABLES.contains(&"entity_changes"),
        "MEMORY_TABLES should still include 'entity_changes' (v21 floor), got: {:?}",
        MEMORY_TABLES
    );
    assert!(
        MEMORY_TABLES.contains(&"memory_edges"),
        "MEMORY_TABLES should still include 'memory_edges' (v20 floor), got: {:?}",
        MEMORY_TABLES
    );
}

#[test]
fn v22_page_versions_table_exists() {
    let conn = setup_test_db();

    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'page_versions'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(exists, "page_versions table should exist after v22 migration");
}

#[test]
fn v22_page_versions_has_expected_columns() {
    let conn = setup_test_db();

    let expected_columns = ["id", "path", "hash", "detected_at", "diff_snippet"];

    let mut stmt = conn
        .prepare("PRAGMA table_info(page_versions)")
        .expect("PRAGMA table_info(page_versions)");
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

    let names: Vec<String> = rows.iter().map(|(name, _, _, _)| name.clone()).collect();
    assert_eq!(
        names.len(),
        expected_columns.len(),
        "page_versions should have {} columns, got {}: {:?}",
        expected_columns.len(),
        names.len(),
        names
    );

    for expected in expected_columns {
        assert!(
            names.iter().any(|name| name == expected),
            "page_versions missing column '{}'. found: {:?}",
            expected,
            names
        );
    }

    for text_col in ["id", "path", "hash", "detected_at", "diff_snippet"] {
        let ty = rows
            .iter()
            .find(|(name, _, _, _)| name == text_col)
            .map(|(_, ty, _, _)| ty.as_str())
            .expect("column missing");
        assert_eq!(ty, "TEXT", "column '{}' should be TEXT, got {}", text_col, ty);
    }

    let id_pk_rank = rows
        .iter()
        .find(|(name, _, _, _)| name == "id")
        .map(|(_, _, _, pk)| *pk)
        .expect("id column missing");
    assert_eq!(id_pk_rank, 1, "id should be the sole PRIMARY KEY");

    for (name, _, _, pk) in &rows {
        if name != "id" {
            assert_eq!(*pk, 0, "column '{}' should have pk=0, got {}", name, pk);
        }
    }

    for not_null_col in ["path", "hash"] {
        let notnull = rows
            .iter()
            .find(|(name, _, _, _)| name == not_null_col)
            .map(|(_, _, nn, _)| *nn)
            .expect("column missing");
        assert_eq!(
            notnull, 1,
            "column '{}' should be NOT NULL, got notnull={}",
            not_null_col, notnull
        );
    }

    let diff_notnull = rows
        .iter()
        .find(|(name, _, _, _)| name == "diff_snippet")
        .map(|(_, _, nn, _)| *nn)
        .expect("diff_snippet column missing");
    assert_eq!(
        diff_notnull, 0,
        "column 'diff_snippet' should be nullable (notnull=0), got {}",
        diff_notnull
    );
}

#[test]
fn v22_page_versions_index_exists() {
    let conn = setup_test_db();

    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = 'idx_page_versions_path'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(
        exists,
        "page_versions index 'idx_page_versions_path' should exist after v22 migration"
    );
}

#[test]
fn v22_ensure_memory_tables_is_idempotent() {
    let conn = setup_test_db();

    ensure_memory_tables(&conn).expect("second call should succeed");
    ensure_memory_tables(&conn).expect("third call should succeed");

    for table_name in ["page_versions", "entity_changes", "memory_edges"] {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table_name],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(exists, "table '{}' should still exist after reruns", table_name);
    }

    let index_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_page_versions_path'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(index_count, 1, "idx_page_versions_path should appear exactly once");

    let recorded: i32 = conn
        .query_row(
            "SELECT version FROM schema_migrations WHERE version = ?1",
            [MEMORY_SCHEMA_VERSION],
            |r| r.get(0),
        )
        .expect("MEMORY_SCHEMA_VERSION should be recorded in schema_migrations");
    assert_eq!(recorded, MEMORY_SCHEMA_VERSION);
}

#[test]
fn v22_pre_v22_database_migrates_forward_cleanly() {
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
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version) VALUES (21)",
        [],
    )
    .unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS entity_changes (
            id TEXT PRIMARY KEY,
            entity_id TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            field_name TEXT,
            old_value TEXT,
            new_value TEXT,
            change_type TEXT NOT NULL,
            detected_at TEXT NOT NULL DEFAULT (datetime('now')),
            source TEXT NOT NULL DEFAULT 'system',
            conversation_id TEXT
        )",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO entity_changes (id, entity_id, entity_type, change_type, source)
         VALUES ('chg_pre', 'proj_pre', 'project', 'created', 'system')",
        [],
    )
    .unwrap();

    ensure_memory_tables(&conn).expect("v22 migration should apply cleanly");

    let page_versions_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'page_versions'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(page_versions_exists, "page_versions should be added by v22 migration");

    let existing_changes: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM entity_changes WHERE id = 'chg_pre'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        existing_changes, 1,
        "pre-existing entity_changes row should survive v22 migration"
    );

    conn.execute(
        "INSERT INTO page_versions (id, path, hash, diff_snippet)
         VALUES ('pv_post', '/Projects/pre/CLAUDE.md', 'hash_post', NULL)",
        [],
    )
    .unwrap();
    let page_version_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM page_versions WHERE id = 'pv_post'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(page_version_count, 1);
}
