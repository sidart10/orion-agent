//! Integration tests for delete_empty_session_row
//! (ISS-20260424-001 TASK-002 residual-leak follow-up)
//!
//! Closes the rare window between `ensure_session_row` (success) and
//! `promoteEphemeral` (store update) where a zero-message row could land.
//! The command MUST be idempotent and safety-gated on `message_count == 0`.
//!
//! Run: cargo test --test delete_empty_session_row

use rusqlite::{params, Connection, OptionalExtension};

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
            message_count INTEGER DEFAULT 0
        );

        CREATE TABLE session_index (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            type TEXT NOT NULL,
            display_name TEXT NOT NULL,
            last_active TEXT NOT NULL,
            is_active INTEGER DEFAULT 1
        );
        "#,
    )
    .expect("schema setup");
    conn
}

// =============================================================================
// Inline delete_empty_session_row logic (mirrors commands/session.rs)
//
// Keep IN SYNC with commands/session.rs::delete_empty_session_row.
// =============================================================================

fn do_delete_empty_session_row(
    conn: &Connection,
    session_id: &str,
    conversation_id: &str,
) -> Result<(), String> {
    let count_opt: Option<i64> = conn
        .query_row(
            "SELECT message_count FROM conversations WHERE id = ?1",
            params![conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("Failed to read message_count: {}", e))?;

    match count_opt {
        None => {
            let _ = conn.execute(
                "DELETE FROM session_index WHERE id = ?1 AND conversation_id = ?2",
                params![session_id, conversation_id],
            );
            Ok(())
        }
        Some(n) if n > 0 => Ok(()),
        Some(_) => {
            let tx = conn
                .unchecked_transaction()
                .map_err(|e| format!("Transaction start failed: {}", e))?;

            tx.execute(
                "DELETE FROM session_index WHERE id = ?1 AND conversation_id = ?2",
                params![session_id, conversation_id],
            )
            .map_err(|e| format!("Failed to delete session_index row: {}", e))?;

            tx.execute(
                "DELETE FROM conversations WHERE id = ?1 AND message_count = 0",
                params![conversation_id],
            )
            .map_err(|e| format!("Failed to delete conversations row: {}", e))?;

            tx.commit()
                .map_err(|e| format!("Transaction commit failed: {}", e))?;

            Ok(())
        }
    }
}

// =============================================================================
// Seed helpers
// =============================================================================

fn seed_empty_pair(conn: &Connection, session_id: &str, conversation_id: &str) {
    conn.execute(
        "INSERT INTO conversations (id, type, started_at, message_count, project_id)
         VALUES (?1, 'adhoc', '2026-04-24T00:00:00Z', 0, NULL)",
        params![conversation_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
         VALUES (?1, ?2, 'adhoc', 'test', '2026-04-24T00:00:00Z', 1)",
        params![session_id, conversation_id],
    )
    .unwrap();
}

fn seed_non_empty_pair(conn: &Connection, session_id: &str, conversation_id: &str) {
    conn.execute(
        "INSERT INTO conversations (id, type, started_at, message_count, project_id)
         VALUES (?1, 'adhoc', '2026-04-24T00:00:00Z', 3, NULL)",
        params![conversation_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
         VALUES (?1, ?2, 'adhoc', 'test', '2026-04-24T00:00:00Z', 1)",
        params![session_id, conversation_id],
    )
    .unwrap();
}

fn count_conv(conn: &Connection, id: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM conversations WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )
    .unwrap()
}

fn count_sess(conn: &Connection, id: &str) -> i64 {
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
fn deletes_zero_message_pair_atomically() {
    let conn = setup_db();
    seed_empty_pair(&conn, "s_1", "c_1");
    assert_eq!(count_conv(&conn, "c_1"), 1);
    assert_eq!(count_sess(&conn, "s_1"), 1);

    do_delete_empty_session_row(&conn, "s_1", "c_1").expect("delete ok");

    assert_eq!(count_conv(&conn, "c_1"), 0, "conversations row must be gone");
    assert_eq!(count_sess(&conn, "s_1"), 0, "session_index row must be gone");
}

#[test]
fn refuses_to_delete_non_empty_session() {
    // Safety gate: message_count > 0 means a real turn was saved — never delete.
    let conn = setup_db();
    seed_non_empty_pair(&conn, "s_2", "c_2");

    do_delete_empty_session_row(&conn, "s_2", "c_2").expect("returns ok without deleting");

    assert_eq!(count_conv(&conn, "c_2"), 1, "non-empty conversation must survive");
    assert_eq!(count_sess(&conn, "s_2"), 1, "paired session_index must survive");
}

#[test]
fn idempotent_missing_rows_return_ok() {
    // Calling on a pair that never existed must succeed — the caller is on the
    // error path and must not re-surface a cleanup failure.
    let conn = setup_db();
    do_delete_empty_session_row(&conn, "never-existed", "never-existed-conv")
        .expect("missing row is ok");
}

#[test]
fn idempotent_second_call_is_noop() {
    let conn = setup_db();
    seed_empty_pair(&conn, "s_3", "c_3");

    do_delete_empty_session_row(&conn, "s_3", "c_3").expect("first delete ok");
    do_delete_empty_session_row(&conn, "s_3", "c_3").expect("second call ok");

    assert_eq!(count_conv(&conn, "c_3"), 0);
    assert_eq!(count_sess(&conn, "s_3"), 0);
}

#[test]
fn preserves_sibling_rows() {
    // Targeted cleanup: deleting one empty pair must not affect other sessions.
    let conn = setup_db();
    seed_empty_pair(&conn, "s_target", "c_target");
    seed_non_empty_pair(&conn, "s_other", "c_other");
    seed_empty_pair(&conn, "s_other_empty", "c_other_empty");

    do_delete_empty_session_row(&conn, "s_target", "c_target").expect("target delete ok");

    assert_eq!(count_conv(&conn, "c_target"), 0);
    assert_eq!(count_sess(&conn, "s_target"), 0);
    // Non-empty sibling untouched.
    assert_eq!(count_conv(&conn, "c_other"), 1);
    assert_eq!(count_sess(&conn, "s_other"), 1);
    // Other empty sibling untouched (we only cleaned the target).
    assert_eq!(count_conv(&conn, "c_other_empty"), 1);
    assert_eq!(count_sess(&conn, "s_other_empty"), 1);
}
