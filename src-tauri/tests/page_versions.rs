//! Integration test for IMPL-W2-C `page_versions` (v22).
//!
//! Exercises the public helpers in `orion_butler_lib::commands::memory`:
//!   - `page_version_insert_impl(conn, id, path, hash, diff_snippet)`
//!   - `page_version_latest_hash_impl(conn, path)`
//!   - `page_version_query_by_path_impl(conn, path, limit)`
//!
//! Run: `cargo test --test page_versions`

use orion_butler_lib::commands::memory::{
    page_version_insert_impl, page_version_latest_hash_impl, page_version_query_by_path_impl,
};
use orion_butler_lib::memory::schema::{
    ensure_memory_tables, register_sqlite_vec, MEMORY_SCHEMA_VERSION, MEMORY_TABLES,
};
use rusqlite::Connection;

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

#[test]
fn schema_version_is_22() {
    assert_eq!(
        MEMORY_SCHEMA_VERSION, 22,
        "v22 bump required for page_versions migration"
    );
    assert!(
        MEMORY_TABLES.contains(&"page_versions"),
        "MEMORY_TABLES should list page_versions"
    );
}

#[test]
fn schema_migration_is_idempotent() {
    let conn = setup_db();
    ensure_memory_tables(&conn).expect("second call ensure_memory_tables");
    ensure_memory_tables(&conn).expect("third call ensure_memory_tables");

    let table_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='page_versions'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(table_count, 1);

    let index_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_page_versions_path'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(index_count, 1);
}

#[test]
fn test_page_version_insert_succeeds() {
    let conn = setup_db();

    page_version_insert_impl(
        &conn,
        "pv_1",
        "/Projects/alpha/CLAUDE.md",
        "hash_alpha",
        None,
    )
    .expect("insert should succeed");

    let rows = page_version_query_by_path_impl(&conn, "/Projects/alpha/CLAUDE.md", None)
        .expect("query should succeed");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "pv_1");
    assert_eq!(rows[0].hash, "hash_alpha");
    assert_eq!(rows[0].diff_snippet, None);
}

#[test]
fn test_page_version_latest_hash_returns_most_recent() {
    let conn = setup_db();

    conn.execute(
        "INSERT INTO page_versions (id, path, hash, detected_at, diff_snippet)
         VALUES ('pv_old', '/Projects/alpha/CLAUDE.md', 'hash_old', '2026-04-21 10:00:00', NULL)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO page_versions (id, path, hash, detected_at, diff_snippet)
         VALUES ('pv_new', '/Projects/alpha/CLAUDE.md', 'hash_new', '2026-04-21 10:00:01', '+delta')",
        [],
    )
    .unwrap();

    let latest = page_version_latest_hash_impl(&conn, "/Projects/alpha/CLAUDE.md")
        .expect("latest hash query should succeed");
    assert_eq!(latest.as_deref(), Some("hash_new"));
}

#[test]
fn test_page_version_query_by_path_newest_first() {
    let conn = setup_db();

    for (id, ts) in [
        ("pv_old", "2026-04-21 10:00:00"),
        ("pv_mid", "2026-04-21 10:00:01"),
        ("pv_new", "2026-04-21 10:00:02"),
    ] {
        conn.execute(
            "INSERT INTO page_versions (id, path, hash, detected_at, diff_snippet)
             VALUES (?1, '/Projects/alpha/CLAUDE.md', ?2, ?3, NULL)",
            rusqlite::params![id, format!("hash_{}", id), ts],
        )
        .unwrap();
    }

    let rows = page_version_query_by_path_impl(&conn, "/Projects/alpha/CLAUDE.md", None)
        .expect("query should succeed");
    let ids: Vec<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids, vec!["pv_new", "pv_mid", "pv_old"]);
}

#[test]
fn test_page_version_query_limit_caps_results() {
    let conn = setup_db();

    for i in 0..5 {
        conn.execute(
            "INSERT INTO page_versions (id, path, hash, detected_at, diff_snippet)
             VALUES (?1, '/Projects/alpha/CLAUDE.md', ?2, ?3, NULL)",
            rusqlite::params![
                format!("pv_{}", i),
                format!("hash_{}", i),
                format!("2026-04-21 10:00:0{}", i),
            ],
        )
        .unwrap();
    }

    let rows = page_version_query_by_path_impl(&conn, "/Projects/alpha/CLAUDE.md", Some(2))
        .expect("query should succeed");
    assert_eq!(rows.len(), 2);
}

#[test]
fn test_large_diff_snippet_4kb_roundtrip() {
    let conn = setup_db();
    let diff = "x".repeat(4096);

    page_version_insert_impl(
        &conn,
        "pv_4kb",
        "/Projects/alpha/CLAUDE.md",
        "hash_4kb",
        Some(&diff),
    )
    .expect("insert should succeed");

    let rows = page_version_query_by_path_impl(&conn, "/Projects/alpha/CLAUDE.md", None)
        .expect("query should succeed");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].diff_snippet.as_deref(), Some(diff.as_str()));
    assert_eq!(rows[0].diff_snippet.as_ref().unwrap().len(), 4096);
}

#[test]
fn test_null_diff_snippet_roundtrip() {
    let conn = setup_db();

    page_version_insert_impl(
        &conn,
        "pv_null",
        "/Projects/alpha/CLAUDE.md",
        "hash_null",
        None,
    )
    .expect("insert should succeed");

    let rows = page_version_query_by_path_impl(&conn, "/Projects/alpha/CLAUDE.md", None)
        .expect("query should succeed");
    assert_eq!(rows[0].diff_snippet, None);
}

#[test]
fn test_path_filter_isolates_rows_across_files() {
    let conn = setup_db();

    page_version_insert_impl(
        &conn,
        "pv_alpha",
        "/Projects/alpha/CLAUDE.md",
        "hash_alpha",
        None,
    )
    .unwrap();
    page_version_insert_impl(
        &conn,
        "pv_beta",
        "/Projects/beta/CLAUDE.md",
        "hash_beta",
        Some("+beta"),
    )
    .unwrap();

    let alpha_rows = page_version_query_by_path_impl(&conn, "/Projects/alpha/CLAUDE.md", None)
        .expect("alpha query should succeed");
    let beta_rows = page_version_query_by_path_impl(&conn, "/Projects/beta/CLAUDE.md", None)
        .expect("beta query should succeed");

    assert_eq!(alpha_rows.len(), 1);
    assert_eq!(alpha_rows[0].id, "pv_alpha");
    assert_eq!(beta_rows.len(), 1);
    assert_eq!(beta_rows[0].id, "pv_beta");
}
