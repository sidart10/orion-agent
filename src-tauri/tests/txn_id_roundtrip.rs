//! Integration tests for resume_by_transaction_id (IMPL-014)
//!
//! Uses in-memory SQLite (no Tauri State wrapper) to test the underlying SQL
//! logic directly — mirrors the command body without the Tauri runtime.
//!
//! Run: cargo test --test txn_id_roundtrip

use rusqlite::{params, Connection};

// =============================================================================
// Schema fixture (mirrors session_lineage_fork_merge.rs setup_db)
// =============================================================================

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory DB");
    conn.execute_batch(
        r#"
        PRAGMA foreign_keys = ON;

        CREATE TABLE conversations (
            id TEXT PRIMARY KEY,
            title TEXT,
            sdk_session_id TEXT,
            active_request_id TEXT,
            type TEXT NOT NULL,
            project_id TEXT,
            started_at TEXT NOT NULL,
            last_message_at TEXT,
            message_count INTEGER DEFAULT 0,
            context_summary TEXT,
            total_input_tokens INTEGER DEFAULT 0,
            total_output_tokens INTEGER DEFAULT 0,
            total_cost_usd TEXT,
            parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL
        );

        CREATE TABLE session_index (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            type TEXT NOT NULL,
            display_name TEXT NOT NULL,
            last_active TEXT NOT NULL,
            is_active INTEGER DEFAULT 1,
            tasks_completed INTEGER DEFAULT 0,
            captures_made INTEGER DEFAULT 0,
            tags TEXT DEFAULT '',
            parent_session_id TEXT REFERENCES session_index(id) ON DELETE SET NULL,
            transaction_id TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_session_index_txn ON session_index(transaction_id);
        "#,
    )
    .expect("schema setup");
    conn
}

// =============================================================================
// Inline query logic (mirrors resume_by_transaction_id command body)
// =============================================================================

#[derive(Debug, PartialEq)]
struct ConversationSummary {
    conversation_id: String,
    session_id: String,
    session_type: String,
    display_name: String,
    last_active: String,
    transaction_id: Option<String>,
    parent_session_id: Option<String>,
}

fn resume_by_transaction_id(
    conn: &Connection,
    txn_id: &str,
) -> Result<Option<ConversationSummary>, String> {
    let result = conn.query_row(
        r#"
        SELECT si.conversation_id, si.id AS session_id, si.type, si.display_name,
               si.last_active, si.transaction_id, si.parent_session_id
        FROM session_index si
        WHERE si.transaction_id = ?1
        LIMIT 1
        "#,
        params![txn_id],
        |row| {
            Ok(ConversationSummary {
                conversation_id: row.get(0)?,
                session_id: row.get(1)?,
                session_type: row.get(2)?,
                display_name: row.get(3)?,
                last_active: row.get(4)?,
                transaction_id: row.get(5)?,
                parent_session_id: row.get(6)?,
            })
        },
    );

    match result {
        Ok(conv) => Ok(Some(conv)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(format!("Query failed: {}", e)),
    }
}

// =============================================================================
// Seed helpers
// =============================================================================

fn insert_session(
    conn: &Connection,
    conv_id: &str,
    session_id: &str,
    txn_id: Option<&str>,
    parent_session_id: Option<&str>,
) {
    let now = "2026-04-21T10:00:00Z";
    conn.execute(
        "INSERT INTO conversations (id, type, started_at) VALUES (?1, 'adhoc', ?2)",
        params![conv_id, now],
    )
    .unwrap();

    conn.execute(
        "INSERT INTO session_index \
         (id, conversation_id, type, display_name, last_active, is_active, transaction_id, parent_session_id) \
         VALUES (?1, ?2, 'adhoc', 'Test Session', ?3, 1, ?4, ?5)",
        params![session_id, conv_id, now, txn_id, parent_session_id],
    )
    .unwrap();
}

// =============================================================================
// Tests
// =============================================================================

#[test]
fn resume_by_txn_id_returns_conversation() {
    let conn = setup_db();
    let txn_id = "txn-abc123xyz45";

    insert_session(&conn, "conv-001", "session-001", Some(txn_id), None);

    let result = resume_by_transaction_id(&conn, txn_id)
        .expect("should not error");

    let summary = result.expect("should return Some for known txnId");
    assert_eq!(summary.conversation_id, "conv-001");
    assert_eq!(summary.session_id, "session-001");
    assert_eq!(summary.transaction_id.as_deref(), Some(txn_id));
    assert_eq!(summary.parent_session_id, None);
}

#[test]
fn resume_by_txn_id_unknown_returns_none() {
    let conn = setup_db();

    // Insert a row with a different txnId so the table is non-empty
    insert_session(&conn, "conv-002", "session-002", Some("txn-other"), None);

    let result = resume_by_transaction_id(&conn, "txn-never-inserted")
        .expect("should return Ok(None), not Err, on a miss");

    assert!(result.is_none(), "unknown txnId must yield None, not Some");
}

#[test]
fn resume_by_txn_id_multiple_rows_same_txn() {
    // Two rows share the same txnId (data integrity violation, but LIMIT 1 must handle it safely)
    let conn = setup_db();
    let shared_txn = "txn-shared";

    // Disable FK enforcement for this edge-case test so both rows can coexist
    conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();

    insert_session(&conn, "conv-A", "session-A", Some(shared_txn), None);
    insert_session(&conn, "conv-B", "session-B", Some(shared_txn), None);

    let result = resume_by_transaction_id(&conn, shared_txn)
        .expect("should not error even with duplicate txnIds");

    // Must return exactly one row (LIMIT 1 safety)
    assert!(result.is_some(), "should return one row even when txnId is duplicated");
}

#[test]
fn resume_by_txn_id_parent_session_id_included() {
    let conn = setup_db();

    // Insert parent first
    insert_session(&conn, "conv-parent", "session-parent", Some("txn-parent"), None);

    // Insert fork with parent_session_id and its own txnId
    let fork_txn = "txn-fork-xyz99";
    insert_session(&conn, "conv-fork", "session-fork", Some(fork_txn), Some("session-parent"));

    let result = resume_by_transaction_id(&conn, fork_txn)
        .expect("should not error");

    let summary = result.expect("should return the fork session");
    assert_eq!(summary.conversation_id, "conv-fork");
    assert_eq!(summary.session_id, "session-fork");
    assert_eq!(
        summary.parent_session_id.as_deref(),
        Some("session-parent"),
        "parent_session_id must be included in the result"
    );
}
