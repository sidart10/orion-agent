//! Integration test for Memory Schema v20 (IMPL-001).
//!
//! Verifies — against the real `orion_butler_lib::memory::schema` code — that:
//! - `MEMORY_SCHEMA_VERSION == 20`
//! - `MEMORY_TABLES` includes `memory_edges` (10 entries)
//! - `memory_chunks` has `confidence REAL` and `embedding_source TEXT` columns
//! - `memory_edges` table exists with composite PK `(from_id, to_id, edge_type)`
//!   and three indexes (`idx_edge_from`, `idx_edge_to`, `idx_edge_source`)
//! - Composite PK enforces uniqueness on the three key columns
//! - Non-PK columns have `pk == 0`
//! - `ensure_memory_tables()` is idempotent (safe to call 3+ times on the same
//!   connection — no double-ADD COLUMN or duplicate-index errors)
//!
//! This file exists because the library test binary (`cargo test --lib`) has
//! pre-existing compilation errors in unrelated modules (src/commands/skill.rs,
//! src/sync/protocol/event_router.rs). Those tests block `cargo test --lib
//! memory::schema`. An integration test binary links only against the
//! library's production code, so it compiles cleanly and runs.
//!
//! Run:  `cargo test --test memory_schema_v20`

use orion_butler_lib::memory::schema::{
    ensure_memory_tables, register_sqlite_vec, MEMORY_SCHEMA_VERSION, MEMORY_TABLES,
};
use rusqlite::Connection;

/// Create an in-memory DB with sqlite-vec + pre-existing tables, then run
/// `ensure_memory_tables()` — mirrors production `DbState::new()` bootstrap.
fn setup_test_db() -> Connection {
    register_sqlite_vec();

    let conn = Connection::open_in_memory().expect("open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    // Pre-existing bootstrap table (exists before memory migrations on a real vault DB).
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
fn v20_schema_version_is_20() {
    assert_eq!(
        MEMORY_SCHEMA_VERSION, 20,
        "MEMORY_SCHEMA_VERSION should be 20 (was 19 in pre-v20)"
    );
}

#[test]
fn v20_memory_tables_includes_memory_edges() {
    assert_eq!(
        MEMORY_TABLES.len(),
        10,
        "MEMORY_TABLES should have 10 entries after v20 (added memory_edges), got: {:?}",
        MEMORY_TABLES
    );
    assert!(
        MEMORY_TABLES.contains(&"memory_edges"),
        "MEMORY_TABLES should include 'memory_edges', got: {:?}",
        MEMORY_TABLES
    );
}

#[test]
fn v20_memory_chunks_has_confidence_and_embedding_source() {
    let conn = setup_test_db();

    let mut stmt = conn
        .prepare("PRAGMA table_info(memory_chunks)")
        .expect("PRAGMA table_info(memory_chunks)");

    // Columns: cid(0), name(1), type(2), notnull(3), dflt_value(4), pk(5)
    let cols: Vec<(String, String)> = stmt
        .query_map([], |row| Ok((row.get::<_, String>(1)?, row.get::<_, String>(2)?)))
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();

    let names: Vec<String> = cols.iter().map(|(n, _)| n.clone()).collect();
    assert_eq!(
        names.len(),
        25,
        "memory_chunks should have 25 columns after v20 (16 base + 7 v19 + 2 v20), got {:?}",
        names
    );

    // confidence: REAL
    let confidence = cols
        .iter()
        .find(|(n, _)| n == "confidence")
        .expect("memory_chunks missing 'confidence' column");
    assert_eq!(
        confidence.1.to_uppercase(),
        "REAL",
        "confidence column should be REAL, got {:?}",
        confidence.1
    );

    // embedding_source: TEXT
    let embedding_source = cols
        .iter()
        .find(|(n, _)| n == "embedding_source")
        .expect("memory_chunks missing 'embedding_source' column");
    assert_eq!(
        embedding_source.1.to_uppercase(),
        "TEXT",
        "embedding_source column should be TEXT, got {:?}",
        embedding_source.1
    );

    // Confidence is writable (0.85 round-trips).
    conn.execute(
        "INSERT INTO memory_chunks (id, text, hash, source, confidence) \
         VALUES ('c_v20a', 'test', 'h1', 'para', 0.85)",
        [],
    )
    .unwrap();

    let got: Option<f64> = conn
        .query_row(
            "SELECT confidence FROM memory_chunks WHERE id = 'c_v20a'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!((got.unwrap() - 0.85).abs() < 1e-9);

    // embedding_source is writable ('fastembed' and 'gemini-multimodal' both valid).
    for (id, label) in [
        ("c_v20b", "fastembed"),
        ("c_v20c", "gemini-multimodal"),
    ] {
        conn.execute(
            "INSERT INTO memory_chunks (id, text, hash, source, embedding_source) \
             VALUES (?1, 'test', ?1, 'para', ?2)",
            rusqlite::params![id, label],
        )
        .unwrap();

        let stored: Option<String> = conn
            .query_row(
                "SELECT embedding_source FROM memory_chunks WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stored.as_deref(), Some(label));
    }
}

#[test]
fn v20_memory_edges_table_shape() {
    let conn = setup_test_db();

    // Table exists.
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'memory_edges'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(exists, "memory_edges table should exist after v20 migration");

    // 8 columns: (from_id, to_id, edge_type, strength, source, conversation_id,
    // created_at, updated_at). PK is composite on first three.
    let expected_columns = [
        "from_id",
        "to_id",
        "edge_type",
        "strength",
        "source",
        "conversation_id",
        "created_at",
        "updated_at",
    ];

    let mut stmt = conn
        .prepare("PRAGMA table_info(memory_edges)")
        .expect("PRAGMA table_info(memory_edges)");
    let rows: Vec<(String, i32)> = stmt
        .query_map([], |row| Ok((row.get::<_, String>(1)?, row.get::<_, i32>(5)?)))
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();

    let names: Vec<String> = rows.iter().map(|(n, _)| n.clone()).collect();
    assert_eq!(
        names.len(),
        expected_columns.len(),
        "memory_edges should have {} columns, got {}: {:?}",
        expected_columns.len(),
        names.len(),
        names
    );
    for expected in expected_columns {
        assert!(
            names.iter().any(|n| n == expected),
            "memory_edges missing column '{}'. found: {:?}",
            expected,
            names
        );
    }

    // Composite PK: from_id, to_id, edge_type all have pk > 0.
    for pk_col in ["from_id", "to_id", "edge_type"] {
        let pk_rank = rows
            .iter()
            .find(|(n, _)| n == pk_col)
            .map(|(_, pk)| *pk)
            .expect("pk column missing");
        assert!(
            pk_rank > 0,
            "{} should be part of composite PK (pk > 0), got pk={}",
            pk_col,
            pk_rank
        );
    }

    // Non-PK columns have pk == 0.
    for non_pk in ["strength", "source", "conversation_id", "created_at", "updated_at"] {
        let pk_rank = rows
            .iter()
            .find(|(n, _)| n == non_pk)
            .map(|(_, pk)| *pk)
            .expect("non-pk column missing");
        assert_eq!(
            pk_rank, 0,
            "{} should NOT be part of PK (pk == 0), got pk={}",
            non_pk, pk_rank
        );
    }

    // Composite PK uniqueness: same tuple rejected; different edge_type accepted.
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES ('proj_a', 'res_b', 'uses', 0.7, 'user')",
        [],
    )
    .unwrap();

    let dup = conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES ('proj_a', 'res_b', 'uses', 0.4, 'agent')",
        [],
    );
    assert!(
        dup.is_err(),
        "composite PK (from_id, to_id, edge_type) should reject duplicate"
    );

    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES ('proj_a', 'res_b', 'references', 0.5, 'inferred')",
        [],
    )
    .expect("different edge_type on same endpoints should succeed");
}

#[test]
fn v20_memory_edges_indexes_exist() {
    let conn = setup_test_db();

    for idx_name in ["idx_edge_from", "idx_edge_to", "idx_edge_source"] {
        let idx_exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [idx_name],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(idx_exists, "expected memory_edges index '{}' to exist", idx_name);
    }
}

#[test]
fn v20_ensure_memory_tables_is_idempotent() {
    let conn = setup_test_db(); // First call inside setup_test_db.

    // Second call — re-runs ALTER TABLE loop on already-populated schema.
    ensure_memory_tables(&conn).expect("second call should succeed");

    // Third call for good measure.
    ensure_memory_tables(&conn).expect("third call should succeed");

    // Column count did not drift.
    let mut stmt = conn.prepare("PRAGMA table_info(memory_chunks)").unwrap();
    let names: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert_eq!(
        names.len(),
        25,
        "idempotent runs should not duplicate or drop columns, got: {:?}",
        names
    );

    // memory_edges still exists.
    let edges_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'memory_edges'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(edges_exists, "memory_edges should still exist after multiple runs");

    // Migration version recorded.
    let recorded: i32 = conn
        .query_row(
            "SELECT version FROM schema_migrations WHERE version = ?1",
            [MEMORY_SCHEMA_VERSION],
            |r| r.get(0),
        )
        .expect("MEMORY_SCHEMA_VERSION should be recorded in schema_migrations");
    assert_eq!(recorded, 20);
}

#[test]
fn v20_pre_v19_database_migrates_forward_cleanly() {
    // Simulate a pre-v19 database (no enrichment/v20 columns) and verify
    // the ensure_memory_tables ALTER TABLE loop adds all 9 columns.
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

    // Create a v18-shaped memory_chunks (16 original columns, no enrichment).
    conn.execute_batch(
        r#"
        CREATE TABLE memory_chunks (
            id TEXT PRIMARY KEY,
            entity_id TEXT,
            entity_type TEXT,
            source TEXT NOT NULL DEFAULT 'memory',
            path TEXT,
            start_line INTEGER NOT NULL DEFAULT 0,
            end_line INTEGER NOT NULL DEFAULT 0,
            text TEXT NOT NULL,
            embedding_json TEXT,
            model TEXT NOT NULL DEFAULT 'multilingual-e5-small',
            hash TEXT NOT NULL,
            memory_type TEXT,
            tags TEXT,
            conversation_id TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )
    .unwrap();

    // Seed a pre-migration row.
    conn.execute(
        "INSERT INTO memory_chunks (id, text, hash, source) \
         VALUES ('legacy_chunk', 'legacy data', 'h_legacy', 'para')",
        [],
    )
    .unwrap();

    // Run forward migration: should add 7 v19 + 2 v20 columns idempotently.
    ensure_memory_tables(&conn).expect("pre-v19 -> v20 forward migration should succeed");

    // All 25 columns present.
    let mut stmt = conn.prepare("PRAGMA table_info(memory_chunks)").unwrap();
    let names: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();
    assert_eq!(names.len(), 25, "post-migration should have 25 columns, got {:?}", names);
    assert!(names.contains(&"confidence".to_string()));
    assert!(names.contains(&"embedding_source".to_string()));

    // Legacy row survived with NULL on the new columns.
    let (conf, esrc): (Option<f64>, Option<String>) = conn
        .query_row(
            "SELECT confidence, embedding_source FROM memory_chunks WHERE id = 'legacy_chunk'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(conf.is_none(), "legacy row confidence should be NULL");
    assert!(esrc.is_none(), "legacy row embedding_source should be NULL");

    // memory_edges table exists.
    let edges_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'memory_edges'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);
    assert!(edges_exists, "memory_edges should be created on forward migration");
}
