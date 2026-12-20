//! Integration test for Memory Schema (Epic 6, Phase 0)
//!
//! This is a standalone test binary that tests sqlite-vec loading
//! and memory table creation without depending on the full crate
//! test compilation (which has pre-existing errors in other modules).
//!
//! Run: cargo test --test memory_schema

use rusqlite::Connection;

const MEMORY_SCHEMA_VERSION: i32 = 17;

const MEMORY_TABLES: &[&str] = &[
    "memory_chunks",
    "memory_vec",
    "memory_fts",
    "memory_embedding_cache",
    "memory_files",
    "memory_sync_state",
];

/// Register sqlite-vec extension globally (same as production code)
fn register_sqlite_vec() {
    unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
            sqlite_vec::sqlite3_vec_init as *const (),
        )));
    }
}

/// Create memory tables (duplicated from schema.rs for test isolation)
fn ensure_memory_tables(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_chunks (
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

        CREATE INDEX IF NOT EXISTS idx_memory_chunks_entity
            ON memory_chunks(entity_id, entity_type);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_source
            ON memory_chunks(source);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_path
            ON memory_chunks(path);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_hash
            ON memory_chunks(hash);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_conversation
            ON memory_chunks(conversation_id);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_type
            ON memory_chunks(memory_type);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_updated
            ON memory_chunks(updated_at);
        "#,
    )?;

    let vec_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = 'memory_vec'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);

    if !vec_exists {
        conn.execute_batch(
            "CREATE VIRTUAL TABLE memory_vec USING vec0(
                id TEXT PRIMARY KEY,
                embedding float[384]
            );",
        )?;
    }

    let fts_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = 'memory_fts'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);

    if !fts_exists {
        conn.execute_batch(
            "CREATE VIRTUAL TABLE memory_fts USING fts5(
                text,
                id UNINDEXED,
                path UNINDEXED,
                source UNINDEXED,
                entity_id UNINDEXED,
                entity_type UNINDEXED,
                memory_type UNINDEXED,
                tokenize = 'porter'
            );",
        )?;
    }

    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_embedding_cache (
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            hash TEXT NOT NULL,
            embedding TEXT NOT NULL,
            dims INTEGER NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (provider, model, hash)
        );

        CREATE INDEX IF NOT EXISTS idx_embedding_cache_updated
            ON memory_embedding_cache(updated_at);
        "#,
    )?;

    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_files (
            path TEXT PRIMARY KEY,
            source TEXT NOT NULL DEFAULT 'para',
            hash TEXT NOT NULL,
            mtime INTEGER NOT NULL,
            size INTEGER NOT NULL,
            chunk_count INTEGER DEFAULT 0,
            last_indexed_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )?;

    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_sync_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )?;

    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, datetime('now'))",
        [MEMORY_SCHEMA_VERSION],
    )?;

    Ok(())
}

/// Setup: create in-memory DB with pre-existing tables + memory tables
fn setup_test_db() -> Connection {
    register_sqlite_vec();

    let conn = Connection::open_in_memory().expect("Failed to open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    // Pre-existing tables
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS tool_permission_memory (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tool_name TEXT NOT NULL,
            input_pattern TEXT,
            decision TEXT NOT NULL,
            scope TEXT NOT NULL,
            session_id TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now')),
            UNIQUE(tool_name, scope, session_id)
        )",
        [],
    )
    .unwrap();

    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version) VALUES (2)",
        [],
    )
    .unwrap();

    conn.execute(
        "INSERT INTO tool_permission_memory (tool_name, decision, scope) VALUES ('test_tool', 'allow', 'permanent')",
        [],
    )
    .unwrap();

    ensure_memory_tables(&conn).expect("ensure_memory_tables failed");
    conn
}

// =============================================================================
// Tests
// =============================================================================

#[test]
fn t1_vec_version_returns_valid_string() {
    let conn = setup_test_db();
    let version: String = conn
        .query_row("SELECT vec_version()", [], |r| r.get(0))
        .expect("vec_version() query failed");

    assert!(!version.is_empty(), "vec_version() returned empty string");
    assert!(
        version.starts_with('v'),
        "vec_version() should start with 'v', got: {}",
        version
    );
    eprintln!("[T1] sqlite-vec version: {}", version);
}

#[test]
fn t2_all_memory_tables_exist() {
    let conn = setup_test_db();

    for table_name in MEMORY_TABLES {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = ?1",
                [table_name],
                |r| r.get(0),
            )
            .unwrap_or(false);

        assert!(exists, "Table '{}' does not exist", table_name);
    }
}

#[test]
fn t3_memory_chunks_has_correct_columns() {
    let conn = setup_test_db();

    let expected_columns = vec![
        "id", "entity_id", "entity_type", "source", "path", "start_line",
        "end_line", "text", "embedding_json", "model", "hash", "memory_type",
        "tags", "conversation_id", "created_at", "updated_at",
    ];

    let mut stmt = conn.prepare("PRAGMA table_info(memory_chunks)").unwrap();
    let columns: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();

    for expected in &expected_columns {
        assert!(
            columns.contains(&expected.to_string()),
            "memory_chunks missing column '{}'. Found: {:?}",
            expected, columns
        );
    }

    assert_eq!(columns.len(), expected_columns.len(),
        "memory_chunks has {} columns, expected {}. Columns: {:?}",
        columns.len(), expected_columns.len(), columns
    );
}

#[test]
fn t4_memory_vec_insert_and_knn_query() {
    let conn = setup_test_db();

    let dims = 384;
    let mut vec1 = vec![0.0f32; dims];
    vec1[0] = 1.0;
    vec1[1] = 0.5;
    let vec1_bytes: Vec<u8> = vec1.iter().flat_map(|f| f.to_le_bytes()).collect();

    let mut vec2 = vec![0.0f32; dims];
    vec2[0] = 0.9;
    vec2[1] = 0.4;
    let vec2_bytes: Vec<u8> = vec2.iter().flat_map(|f| f.to_le_bytes()).collect();

    conn.execute(
        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
        rusqlite::params!["chunk_aaa", vec1_bytes],
    )
    .expect("Failed to insert vector 1");

    conn.execute(
        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
        rusqlite::params!["chunk_bbb", vec2_bytes],
    )
    .expect("Failed to insert vector 2");

    let query_bytes: Vec<u8> = vec1.iter().flat_map(|f| f.to_le_bytes()).collect();

    let mut stmt = conn
        .prepare(
            "SELECT id, distance FROM memory_vec WHERE embedding MATCH ?1 ORDER BY distance LIMIT 2",
        )
        .unwrap();

    let results: Vec<(String, f64)> = stmt
        .query_map([query_bytes], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
        })
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();

    assert_eq!(results.len(), 2, "Expected 2 KNN results");
    assert_eq!(results[0].0, "chunk_aaa");
    assert!(results[0].1 < 0.01, "Exact match distance should be ~0, got {}", results[0].1);
    assert_eq!(results[1].0, "chunk_bbb");
}

#[test]
fn t4b_wrong_dimension_vector_rejected() {
    let conn = setup_test_db();

    let wrong_vec = vec![0.0f32; 128];
    let wrong_bytes: Vec<u8> = wrong_vec.iter().flat_map(|f| f.to_le_bytes()).collect();

    let result = conn.execute(
        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
        rusqlite::params!["chunk_wrong", wrong_bytes],
    );

    assert!(result.is_err(), "Inserting 128-dim vector into 384-dim table should fail");
}

#[test]
fn t5_memory_fts_insert_and_match() {
    let conn = setup_test_db();

    conn.execute(
        "INSERT INTO memory_fts (id, text, path, source, entity_id, entity_type, memory_type)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![
            "chunk_fts1",
            "The quick brown fox jumps over the lazy dog",
            "areas/health/notes.md",
            "para",
            "area_health",
            "area",
            rusqlite::types::Null,
        ],
    )
    .expect("Failed to insert into memory_fts");

    let result: String = conn
        .query_row(
            "SELECT id FROM memory_fts WHERE memory_fts MATCH '\"quick brown\"'",
            [],
            |row| row.get(0),
        )
        .expect("FTS5 MATCH query failed");

    assert_eq!(result, "chunk_fts1");
}

#[test]
fn t5b_fts_porter_stemmer_works() {
    let conn = setup_test_db();

    conn.execute(
        "INSERT INTO memory_fts (id, text, path, source, entity_id, entity_type, memory_type)
         VALUES ('chunk_stem', 'I was running through the park yesterday', 'test.md', 'para', NULL, 'area', NULL)",
        [],
    )
    .unwrap();

    let result: String = conn
        .query_row(
            "SELECT id FROM memory_fts WHERE memory_fts MATCH 'run'",
            [],
            |row| row.get(0),
        )
        .expect("Porter stemmer should match 'run' to 'running'");

    assert_eq!(result, "chunk_stem");
}

#[test]
fn t6_embedding_cache_composite_pk() {
    let conn = setup_test_db();

    conn.execute(
        "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims)
         VALUES ('local', 'e5-small', 'abc123', '[0.1, 0.2]', 384)",
        [],
    )
    .unwrap();

    let result = conn.execute(
        "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims)
         VALUES ('local', 'e5-small', 'abc123', '[0.3, 0.4]', 384)",
        [],
    );

    assert!(result.is_err(), "Duplicate composite PK should fail");

    conn.execute(
        "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims)
         VALUES ('local', 'e5-small', 'def456', '[0.5, 0.6]', 384)",
        [],
    )
    .expect("Different hash should succeed");
}

#[test]
fn t7_memory_files_columns_and_pk() {
    let conn = setup_test_db();

    let expected_columns = vec![
        "path", "source", "hash", "mtime", "size", "chunk_count", "last_indexed_at",
    ];

    let mut stmt = conn.prepare("PRAGMA table_info(memory_files)").unwrap();
    let columns: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .filter_map(|r| r.ok())
        .collect();

    for expected in &expected_columns {
        assert!(columns.contains(&expected.to_string()), "memory_files missing '{}'", expected);
    }

    conn.execute(
        "INSERT INTO memory_files (path, source, hash, mtime, size) VALUES ('test.md', 'para', 'hash1', 1000, 500)",
        [],
    )
    .unwrap();

    let result = conn.execute(
        "INSERT INTO memory_files (path, source, hash, mtime, size) VALUES ('test.md', 'para', 'hash2', 2000, 600)",
        [],
    );

    assert!(result.is_err(), "Duplicate path PK should fail");
}

#[test]
fn t8_memory_sync_state_upsert() {
    let conn = setup_test_db();

    conn.execute(
        "INSERT OR REPLACE INTO memory_sync_state (key, value) VALUES ('last_para_sync', '2026-02-11T00:00:00Z')",
        [],
    )
    .unwrap();

    let val: String = conn
        .query_row("SELECT value FROM memory_sync_state WHERE key = 'last_para_sync'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(val, "2026-02-11T00:00:00Z");

    conn.execute(
        "INSERT OR REPLACE INTO memory_sync_state (key, value) VALUES ('last_para_sync', '2026-02-11T12:00:00Z')",
        [],
    )
    .unwrap();

    let val2: String = conn
        .query_row("SELECT value FROM memory_sync_state WHERE key = 'last_para_sync'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(val2, "2026-02-11T12:00:00Z");

    let count: i32 = conn
        .query_row("SELECT COUNT(*) FROM memory_sync_state WHERE key = 'last_para_sync'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn t9_migration_version_17_recorded() {
    let conn = setup_test_db();

    let version: i32 = conn
        .query_row(
            "SELECT version FROM schema_migrations WHERE version = ?1",
            [MEMORY_SCHEMA_VERSION],
            |row| row.get(0),
        )
        .expect("Migration version 17 not found");

    assert_eq!(version, 17);

    let applied_at: String = conn
        .query_row("SELECT applied_at FROM schema_migrations WHERE version = 17", [], |row| row.get(0))
        .expect("applied_at not set");

    assert!(!applied_at.is_empty());
}

#[test]
fn t10_idempotent_double_call() {
    let conn = setup_test_db(); // First call
    ensure_memory_tables(&conn).expect("Second call should succeed"); // Second call

    let count: i32 = conn
        .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name LIKE 'memory_%'", [], |row| row.get(0))
        .unwrap();

    assert!(count >= 6, "Expected ≥6 memory tables, got {}", count);
}

#[test]
fn t11_existing_tables_unaffected() {
    let conn = setup_test_db();

    let v2: i32 = conn
        .query_row("SELECT version FROM schema_migrations WHERE version = 2", [], |row| row.get(0))
        .expect("Migration v2 should still exist");
    assert_eq!(v2, 2);

    let tool: String = conn
        .query_row(
            "SELECT tool_name FROM tool_permission_memory WHERE tool_name = 'test_tool'",
            [],
            |row| row.get(0),
        )
        .expect("Pre-existing row should survive");
    assert_eq!(tool, "test_tool");
}

#[test]
fn t14_memory_chunks_indexes_exist() {
    let conn = setup_test_db();

    let expected_indexes = vec![
        "idx_memory_chunks_entity",
        "idx_memory_chunks_source",
        "idx_memory_chunks_path",
        "idx_memory_chunks_hash",
        "idx_memory_chunks_conversation",
        "idx_memory_chunks_type",
        "idx_memory_chunks_updated",
    ];

    for idx_name in &expected_indexes {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [idx_name],
                |r| r.get(0),
            )
            .unwrap_or(false);

        assert!(exists, "Index '{}' missing", idx_name);
    }
}

#[test]
fn t15_embedding_cache_index_exists() {
    let conn = setup_test_db();

    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = 'idx_embedding_cache_updated'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);

    assert!(exists, "idx_embedding_cache_updated missing");
}
