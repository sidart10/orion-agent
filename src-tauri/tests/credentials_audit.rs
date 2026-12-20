//! Integration tests for the BYOK credential audit log (VAL-032).
//!
//! Phase 3 of the BYOK credentials work.
//!
//! These live as an integration test (not in-module `#[cfg(test)]`) so they
//! compile against the published `orion_butler_lib` crate and are not blocked
//! by unrelated pre-existing breakage in the lib's own unit-test build.
//!
//! Coverage:
//! * the audit-row INSERT round-trips,
//! * the read path is scoped to the current user (no cross-user leakage),
//! * the 90-day prune drops only rows older than the retention window,
//! * the table-ensure path is idempotent (fresh-install safety).

use orion_butler_lib::credentials::audit::{
    ensure_table, log_credential_audit, prune_old_entries, recent_entries, AuditAction,
    RETENTION_DAYS,
};
use rusqlite::Connection;

/// A fresh in-memory DB with the `credential_audit_log` table created.
fn mem_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    ensure_table(&conn).expect("ensure credential_audit_log table");
    conn
}

// ---------------------------------------------------------------------------
// VAL-032: the audit-row insert lands and round-trips through the read path.
// ---------------------------------------------------------------------------

#[test]
fn audit_row_insert_round_trips() {
    let conn = mem_db();
    log_credential_audit(&conn, Some("uid-a"), "anthropic", AuditAction::Set, true)
        .expect("insert set row");
    log_credential_audit(&conn, Some("uid-a"), "anthropic", AuditAction::Verify, false)
        .expect("insert verify row");

    let rows = recent_entries(&conn, Some("uid-a"), 50).expect("read back");
    assert_eq!(rows.len(), 2, "both audit rows must be returned");

    // Newest first: the verify row (inserted second) leads.
    assert_eq!(rows[0].action, "verify");
    assert!(!rows[0].success, "the verify outcome was a rejection");
    assert_eq!(rows[1].action, "set");
    assert!(rows[1].success);
}

#[test]
fn every_action_variant_serializes_to_its_check_constrained_string() {
    // The migration DDL CHECK-constrains action to ('set','delete','verify').
    // An out-of-range string would fail the INSERT — assert each variant lands.
    let conn = mem_db();
    for (action, provider) in [
        (AuditAction::Set, "openai"),
        (AuditAction::Delete, "google"),
        (AuditAction::Verify, "xai"),
    ] {
        log_credential_audit(&conn, Some("u"), provider, action, true)
            .unwrap_or_else(|e| panic!("insert {} must satisfy the CHECK: {e}", action.as_str()));
    }
    let rows = recent_entries(&conn, Some("u"), 50).expect("read");
    assert_eq!(rows.len(), 3);
}

// ---------------------------------------------------------------------------
// VAL-032: the read path is scoped to the current Firebase UID.
// ---------------------------------------------------------------------------

#[test]
fn read_path_never_returns_another_users_rows() {
    let conn = mem_db();
    log_credential_audit(&conn, Some("alice"), "anthropic", AuditAction::Set, true)
        .expect("alice insert");
    log_credential_audit(&conn, Some("bob"), "openai", AuditAction::Set, true)
        .expect("bob insert");
    log_credential_audit(&conn, Some("bob"), "google", AuditAction::Delete, true)
        .expect("bob insert 2");

    let alice = recent_entries(&conn, Some("alice"), 50).expect("read alice");
    assert_eq!(alice.len(), 1, "alice sees only her own row");
    assert_eq!(alice[0].provider, "anthropic");

    let bob = recent_entries(&conn, Some("bob"), 50).expect("read bob");
    assert_eq!(bob.len(), 2, "bob sees only his two rows");
    assert!(bob.iter().all(|r| r.provider == "openai" || r.provider == "google"));
}

// ---------------------------------------------------------------------------
// VAL-032: the 90-day auto-prune drops only rows older than the window.
// ---------------------------------------------------------------------------

#[test]
fn prune_drops_rows_older_than_ninety_days_only() {
    let conn = mem_db();
    // A fresh row.
    log_credential_audit(&conn, Some("u"), "anthropic", AuditAction::Set, true)
        .expect("fresh insert");
    // A stale row, well outside the retention window.
    conn.execute(
        r#"INSERT INTO credential_audit_log (timestamp, firebase_uid, provider, action, success)
           VALUES (datetime('now', '-120 days'), 'u', 'openai', 'delete', 1)"#,
        [],
    )
    .expect("stale insert");
    // A boundary row just inside the window — must survive.
    conn.execute(
        &format!(
            r#"INSERT INTO credential_audit_log (timestamp, firebase_uid, provider, action, success)
               VALUES (datetime('now', '-{} days'), 'u', 'google', 'verify', 1)"#,
            RETENTION_DAYS - 1
        ),
        [],
    )
    .expect("boundary insert");

    let pruned = prune_old_entries(&conn).expect("prune");
    assert_eq!(pruned, 1, "exactly the 120-day-old row must be pruned");

    let remaining = recent_entries(&conn, Some("u"), 50).expect("read after prune");
    assert_eq!(remaining.len(), 2, "fresh + boundary rows survive");
    assert!(
        remaining.iter().all(|r| r.provider != "openai"),
        "the stale openai row must be gone"
    );
}

#[test]
fn prune_on_an_empty_table_is_a_no_op() {
    let conn = mem_db();
    let pruned = prune_old_entries(&conn).expect("prune empty table");
    assert_eq!(pruned, 0);
}

// ---------------------------------------------------------------------------
// Fresh-install safety: ensure_table is idempotent.
// ---------------------------------------------------------------------------

#[test]
fn ensure_table_is_idempotent_on_a_fresh_db() {
    let conn = Connection::open_in_memory().expect("open db");
    ensure_table(&conn).expect("first ensure");
    ensure_table(&conn).expect("second ensure must not error");
    // And a write succeeds straight after.
    log_credential_audit(&conn, None, "anthropic", AuditAction::Verify, true)
        .expect("write after double-ensure");
}

#[test]
fn log_credential_audit_creates_the_table_when_missing() {
    // log_credential_audit calls ensure_table internally — a bare in-memory DB
    // (no ensure_table call) must still accept the first write.
    let conn = Connection::open_in_memory().expect("open db");
    log_credential_audit(&conn, Some("u"), "anthropic", AuditAction::Set, true)
        .expect("first write must self-create the table");
    let rows = recent_entries(&conn, Some("u"), 10).expect("read");
    assert_eq!(rows.len(), 1);
}
