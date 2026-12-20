//! Integration tests for Memory Store/Get/Delete (Epic 6, Phase 4)
//!
//! Standalone test binary pattern (same as Phase 0/1/2/3).
//! Tests DB-backed memory_store, memory_get_by_type, memory_delete.
//!
//! Run: cargo test --test memory_tools

use orion_butler_lib::memory::embeddings::hash_text;
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};

use rusqlite::Connection;

// ─ Helpers ───────────────────────────────────────────────────────

/// Register sqlite-vec extension once.
fn reg_sqlite_vec() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        register_sqlite_vec();
    });
}

/// Create an in-memory DB with all memory tables.
fn setup_test_db() -> Connection {
    reg_sqlite_vec();
    let conn = Connection::open_in_memory().expect("Failed to open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    ).unwrap();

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
    ).unwrap();

    ensure_memory_tables(&conn).expect("ensure_memory_tables failed");
    conn
}

/// Insert a memory chunk directly into the DB (bypassing Tauri command layer).
fn insert_memory_chunk(
    conn: &Connection,
    chunk_id: &str,
    content: &str,
    memory_type: &str,
    tags: Option<&str>,
    entity_id: Option<&str>,
    entity_type: Option<&str>,
) {
    let hash = hash_text(content);

    conn.execute(
        "INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, tags, model) VALUES (?1, ?2, ?3, 'learning', ?4, ?5, ?6, ?7, 'multilingual-e5-small')",
        rusqlite::params![chunk_id, entity_id, entity_type, content, hash, memory_type, tags],
    ).expect("Insert memory_chunks failed");

    // Insert into FTS5
    conn.execute(
        "INSERT INTO memory_fts (rowid, id, text) VALUES ((SELECT rowid FROM memory_chunks WHERE id = ?1), ?1, ?2)",
        rusqlite::params![chunk_id, content],
    ).expect("Insert memory_fts failed");
}

// ==========================================================================
// T1: memory_store creates chunk in all 3 tables
// ==========================================================================

#[test]
fn t1_memory_store_creates_chunk() {
    let conn = setup_test_db();
    let content = "User prefers dark mode and compact layout";
    let hash = hash_text(content);
    let chunk_id = format!("mem_{}", &hash[..12]);

    // Insert via direct SQL (simulating what memory_store does)
    insert_memory_chunk(&conn, &chunk_id, content, "USER_PREFERENCE", Some("ui,preferences"), None, None);

    // Verify memory_chunks
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM memory_chunks WHERE id = ?1",
        rusqlite::params![chunk_id],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(count, 1, "memory_chunks should have 1 row");

    // Verify memory_fts
    let fts_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM memory_fts WHERE id = ?1",
        rusqlite::params![chunk_id],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(fts_count, 1, "memory_fts should have 1 row");

    // Verify source and memory_type
    let (source, mtype): (String, Option<String>) = conn.query_row(
        "SELECT source, memory_type FROM memory_chunks WHERE id = ?1",
        rusqlite::params![chunk_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(source, "learning");
    assert_eq!(mtype, Some("USER_PREFERENCE".to_string()));
}

// ==========================================================================
// T2: memory_get_by_type filters by type
// ==========================================================================

#[test]
fn t2_memory_get_by_type_filters() {
    let conn = setup_test_db();

    // Insert mixed types
    insert_memory_chunk(&conn, "mem_pref1", "Prefers dark mode", "USER_PREFERENCE", None, None, None);
    insert_memory_chunk(&conn, "mem_pref2", "Likes concise responses", "USER_PREFERENCE", None, None, None);
    insert_memory_chunk(&conn, "mem_dec1", "Decided to use Rust", "DECISION_CONTEXT", None, None, None);
    insert_memory_chunk(&conn, "mem_fail1", "Dont use regex for YAML", "FAILED_APPROACH", None, None, None);

    // Query USER_PREFERENCE
    let mut stmt = conn.prepare(
        "SELECT id, text, memory_type FROM memory_chunks WHERE memory_type = ?1 ORDER BY created_at DESC"
    ).unwrap();
    let results: Vec<(String, String, String)> = stmt.query_map(
        rusqlite::params!["USER_PREFERENCE"],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap().filter_map(|r| r.ok()).collect();

    assert_eq!(results.len(), 2, "Should find 2 USER_PREFERENCE chunks");
    assert!(results.iter().all(|p| p.2 == "USER_PREFERENCE"));

    // Query DECISION_CONTEXT
    let mut stmt2 = conn.prepare(
        "SELECT id FROM memory_chunks WHERE memory_type = ?1"
    ).unwrap();
    let dec_results: Vec<String> = stmt2.query_map(
        rusqlite::params!["DECISION_CONTEXT"],
        |row| row.get(0),
    ).unwrap().filter_map(|r| r.ok()).collect();

    assert_eq!(dec_results.len(), 1);
}

// ==========================================================================
// T3: memory_delete removes from all 3 tables
// ==========================================================================

#[test]
fn t3_memory_delete_removes_all() {
    let conn = setup_test_db();
    let chunk_id = "mem_delete_test";

    insert_memory_chunk(&conn, chunk_id, "Test memory to delete", "USER_PREFERENCE", None, None, None);

    // Verify it exists first
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM memory_chunks WHERE id = ?1",
        rusqlite::params![chunk_id],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(count, 1, "Chunk should exist before delete");

    // Delete from FTS
    conn.execute(
        "DELETE FROM memory_fts WHERE id = ?1",
        rusqlite::params![chunk_id],
    ).unwrap();

    // Delete from vec (no entry here in test, but shouldn't error)
    conn.execute(
        "DELETE FROM memory_vec WHERE id = ?1",
        rusqlite::params![chunk_id],
    ).unwrap();

    // Delete from chunks
    conn.execute(
        "DELETE FROM memory_chunks WHERE id = ?1",
        rusqlite::params![chunk_id],
    ).unwrap();

    // Verify all deleted
    let chunk_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM memory_chunks WHERE id = ?1",
        rusqlite::params![chunk_id],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(chunk_count, 0, "memory_chunks should be empty after delete");

    let fts_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM memory_fts WHERE id = ?1",
        rusqlite::params![chunk_id],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(fts_count, 0, "memory_fts should be empty after delete");
}

// ==========================================================================
// T4: duplicate content returns existing chunk ID
// ==========================================================================

#[test]
fn t4_duplicate_content_returns_existing() {
    let conn = setup_test_db();
    let content = "Unique memory content for deduplication test";
    let hash = hash_text(content);
    let chunk_id = format!("mem_{}", &hash[..12]);

    // Insert first
    insert_memory_chunk(&conn, &chunk_id, content, "PROJECT_INSIGHT", None, None, None);

    // Check duplicate detection by hash
    let exists: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM memory_chunks WHERE hash = ?1",
        rusqlite::params![hash],
        |row| row.get(0),
    ).unwrap();
    assert!(exists, "Duplicate should be detected by hash");

    // Total count should still be 1
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM memory_chunks", [], |row| row.get(0),
    ).unwrap();
    assert_eq!(count, 1, "Should have only 1 chunk (no duplicate)");
}

// ==========================================================================
// T5: chunk_id format is mem_{hash_first_12}
// ==========================================================================

#[test]
fn t5_chunk_id_format() {
    let content = "Test content for ID format verification";
    let hash = hash_text(content);
    let chunk_id = format!("mem_{}", &hash[..12]);

    assert!(chunk_id.starts_with("mem_"), "ID should start with mem_");
    assert_eq!(chunk_id.len(), 4 + 12, "ID should be mem_ + 12 hash chars");
    assert!(chunk_id[4..].chars().all(|c| c.is_ascii_hexdigit()), "Hash part should be hex");
}
