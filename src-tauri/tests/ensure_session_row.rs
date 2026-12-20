//! Integration tests for ensure_session_row (ISS-20260424-001 TASK-002)
//!
//! Uses in-memory SQLite to test the underlying atomic dual-table insert logic
//! by mirroring the command body in a thin test harness — same pattern as
//! tests/session_lineage_fork_merge.rs.
//!
//! Run: cargo test --test ensure_session_row

use rusqlite::{params, Connection};

// =============================================================================
// Schema fixture (mirrors migrations 0001 + 0044 relevant columns)
// =============================================================================

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory DB");
    conn.execute_batch(
        r#"
        PRAGMA foreign_keys = ON;

        CREATE TABLE conversations (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL,
            project_id TEXT,
            started_at TEXT NOT NULL,
            message_count INTEGER DEFAULT 0,
            parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL
        );

        CREATE TABLE session_index (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            type TEXT NOT NULL,
            display_name TEXT NOT NULL,
            last_active TEXT NOT NULL,
            is_active INTEGER DEFAULT 1,
            parent_session_id TEXT REFERENCES session_index(id) ON DELETE SET NULL,
            transaction_id TEXT
        );
        "#,
    )
    .expect("schema setup");
    conn
}

// =============================================================================
// Inline ensure_session_row logic (mirrors commands/session.rs)
//
// The Tauri command takes a State wrapper; we extract the core body here so
// we can unit-test the SQL + transaction semantics without a Tauri app.
// Keep this body IN SYNC with commands/session.rs::ensure_session_row.
// =============================================================================

fn do_ensure_session_row(
    conn: &Connection,
    session_id: &str,
    conversation_id: &str,
    session_type: &str,
    display_name: &str,
    project_id: Option<&str>,
    now_str: &str,
) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Transaction start failed: {}", e))?;

    tx.execute(
        r#"
        INSERT INTO conversations (id, type, started_at, message_count, project_id)
        VALUES (?1, ?2, ?3, 0, ?4)
        ON CONFLICT(id) DO NOTHING
        "#,
        params![conversation_id, session_type, now_str, project_id],
    )
    .map_err(|e| format!("Failed to ensure conversation row: {}", e))?;

    tx.execute(
        r#"
        INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
        VALUES (?1, ?2, ?3, ?4, ?5, 1)
        ON CONFLICT(id) DO UPDATE SET
            last_active = excluded.last_active,
            is_active = 1
        "#,
        params![
            session_id,
            conversation_id,
            session_type,
            display_name,
            now_str,
        ],
    )
    .map_err(|e| format!("Failed to ensure session_index row: {}", e))?;

    tx.commit()
        .map_err(|e| format!("Transaction commit failed: {}", e))?;

    Ok(())
}

// =============================================================================
// Helpers
// =============================================================================

fn count_conversations(conn: &Connection, id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM conversations WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .unwrap()
}

fn count_session_index(conn: &Connection, id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM session_index WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .unwrap()
}

// =============================================================================
// Tests
// =============================================================================

#[test]
fn ensure_session_row_inserts_both_tables_atomically() {
    let conn = setup_db();

    let session_id = "orion-adhoc-test-001";
    let conv_id = "conv_test_001";

    do_ensure_session_row(
        &conn,
        session_id,
        conv_id,
        "adhoc",
        "Test Session",
        None,
        "2026-04-24T10:00:00Z",
    )
    .expect("ensure_session_row should succeed");

    assert_eq!(count_conversations(&conn, conv_id), 1);
    assert_eq!(count_session_index(&conn, session_id), 1);

    // Verify session_index fields
    let (stored_type, stored_name, is_active): (String, String, i64) = conn
        .query_row(
            "SELECT type, display_name, is_active FROM session_index WHERE id = ?1",
            params![session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(stored_type, "adhoc");
    assert_eq!(stored_name, "Test Session");
    assert_eq!(is_active, 1);

    // Verify conversations fields
    let (conv_type, conv_project): (String, Option<String>) = conn
        .query_row(
            "SELECT type, project_id FROM conversations WHERE id = ?1",
            params![conv_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(conv_type, "adhoc");
    assert_eq!(conv_project, None);
}

#[test]
fn ensure_session_row_is_idempotent() {
    // Idempotency requirement: calling twice with the same IDs must be safe.
    // First call inserts. Second call is a no-op for conversations and an
    // UPDATE (last_active + is_active) for session_index. No duplicate rows.
    let conn = setup_db();

    let session_id = "orion-adhoc-test-002";
    let conv_id = "conv_test_002";

    do_ensure_session_row(
        &conn,
        session_id,
        conv_id,
        "adhoc",
        "Test Session",
        None,
        "2026-04-24T10:00:00Z",
    )
    .expect("first call should succeed");

    // Second call — should be a no-op for conversations, UPDATE for session_index
    do_ensure_session_row(
        &conn,
        session_id,
        conv_id,
        "adhoc",
        "Test Session",
        None,
        "2026-04-24T11:00:00Z",
    )
    .expect("second call should succeed (idempotent)");

    // Still exactly one row in each table
    assert_eq!(count_conversations(&conn, conv_id), 1);
    assert_eq!(count_session_index(&conn, session_id), 1);

    // last_active should reflect the second call's timestamp
    let last_active: String = conn
        .query_row(
            "SELECT last_active FROM session_index WHERE id = ?1",
            params![session_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(last_active, "2026-04-24T11:00:00Z");
}

#[test]
fn ensure_session_row_respects_existing_conversation() {
    // When save_conversation_turn has already auto-created the conversations row
    // (with type='adhoc'), ensure_session_row must NOT overwrite it. The
    // ON CONFLICT DO NOTHING clause handles this case — first insert wins.
    let conn = setup_db();

    let session_id = "orion-project-test-003";
    let conv_id = "conv_test_003";

    // Simulate save_conversation_turn's pre-existing row with type='adhoc'
    conn.execute(
        "INSERT INTO conversations (id, type, started_at, message_count) VALUES (?1, 'adhoc', ?2, 2)",
        params![conv_id, "2026-04-24T09:55:00Z"],
    )
    .unwrap();

    // ensure_session_row called with 'project' type — should NOT overwrite
    do_ensure_session_row(
        &conn,
        session_id,
        conv_id,
        "project",
        "My Project Session",
        Some("proj_abc"),
        "2026-04-24T10:00:00Z",
    )
    .expect("ensure_session_row should succeed");

    // conversations.type unchanged (DO NOTHING)
    let conv_type: String = conn
        .query_row(
            "SELECT type FROM conversations WHERE id = ?1",
            params![conv_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(conv_type, "adhoc", "existing conversations row should not be overwritten");

    // session_index row created with the caller's intended type
    let si_type: String = conn
        .query_row(
            "SELECT type FROM session_index WHERE id = ?1",
            params![session_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(si_type, "project", "session_index row should use caller-provided type");
}

#[test]
fn ensure_session_row_persists_project_id() {
    let conn = setup_db();

    let session_id = "orion-project-test-004";
    let conv_id = "conv_test_004";

    do_ensure_session_row(
        &conn,
        session_id,
        conv_id,
        "project",
        "Project Session",
        Some("proj_xyz"),
        "2026-04-24T10:00:00Z",
    )
    .expect("ensure_session_row should succeed");

    let project_id: Option<String> = conn
        .query_row(
            "SELECT project_id FROM conversations WHERE id = ?1",
            params![conv_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(project_id, Some("proj_xyz".to_string()));
}

#[test]
fn ensure_session_row_round_trip_dual_table() {
    // Round-trip test: after a successful ensure_session_row call, a typical
    // sidebar query (JOIN on conversation_id) should return the session row.
    // This locks the dual-table invariant from docs/architecture/orion-session-tables.md.
    let conn = setup_db();

    let session_id = "orion-adhoc-rt";
    let conv_id = "conv_rt";

    do_ensure_session_row(
        &conn,
        session_id,
        conv_id,
        "adhoc",
        "Round Trip",
        None,
        "2026-04-24T10:00:00Z",
    )
    .expect("ensure_session_row should succeed");

    // Mirror the sidebar query from get_recent_sessions
    let (joined_session_id, joined_conv_id, joined_type): (String, String, String) = conn
        .query_row(
            "SELECT si.id, si.conversation_id, si.type \
             FROM session_index si \
             INNER JOIN conversations c ON si.conversation_id = c.id \
             WHERE si.id = ?1 AND si.is_active = 1",
            params![session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("sidebar JOIN query should find the session");

    assert_eq!(joined_session_id, session_id);
    assert_eq!(joined_conv_id, conv_id);
    assert_eq!(joined_type, "adhoc");
}
