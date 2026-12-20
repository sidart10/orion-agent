//! `credential_audit_log` — an append-only trail of BYOK credential mutations.
//!
//! Phase 3 of the BYOK credentials work, VAL-032.
//!
//! Every credential mutation (key set, key delete, verify-probe) writes one
//! row here. The "Activity" subsection of the Settings > AI Accounts tab reads
//! it back so the user can see what credential changes happened and whether
//! they succeeded.
//!
//! ## What this table is NOT
//!
//! This table NEVER stores key material — only the provider slug, the action,
//! and a boolean outcome. There is nothing secret here. It is also distinct
//! from `commands/audit.rs`, which is a JSONL tool-call logger for a different
//! concern entirely.
//!
//! ## Schema
//!
//! `credential_audit_log(id, timestamp, firebase_uid, provider, action,
//! success)` — see `src/db/migrations/0049_credential_audit_log_up.sql`.
//!
//! ## Table creation
//!
//! [`ensure_table`] is called at the head of every write so the credential
//! IPC commands never fail on a missing table, regardless of whether the
//! TypeScript migration runner has reached migration 0049 yet. This mirrors
//! how `db::DbState::ensure_required_tables` guarantees Rust-dependency tables.
//!
//! ## Retention
//!
//! [`prune_old_entries`] drops rows older than [`RETENTION_DAYS`] (90). It runs
//! opportunistically on the read path — every time the Activity subsection
//! loads — so the prune happens periodically without a dedicated background
//! timer. Prune-on-read is the simplest place that guarantees it runs.

use rusqlite::Connection;
use serde::Serialize;

use super::CredentialError;

/// The kind of credential mutation being recorded.
///
/// The stable string form (`set` / `delete` / `verify`) is what lands in the
/// `action` column and is CHECK-constrained by the migration DDL.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditAction {
    /// A key was written to the keychain (`credentials_set`).
    Set,
    /// A key was removed from the keychain (`credentials_delete`).
    Delete,
    /// A key was probed against the provider (`credentials_verify`).
    Verify,
}

impl AuditAction {
    /// Stable string form persisted in `credential_audit_log.action`.
    pub fn as_str(&self) -> &'static str {
        match self {
            AuditAction::Set => "set",
            AuditAction::Delete => "delete",
            AuditAction::Verify => "verify",
        }
    }
}

/// How many days of audit history are kept. Rows older than this are dropped
/// by [`prune_old_entries`] on the next read.
pub const RETENTION_DAYS: i64 = 90;

/// One row of the audit log, as returned to the frontend Activity subsection.
///
/// camelCase serde — AGENTS.md IPC hard rule. `firebaseUid` is intentionally
/// NOT included: the read path already filters to the current user, so echoing
/// the UID back would be redundant noise.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    /// ISO-8601 UTC timestamp of the mutation.
    pub timestamp: String,
    /// Provider slug (e.g. `"anthropic"`).
    pub provider: String,
    /// One of `"set"` / `"delete"` / `"verify"`.
    pub action: String,
    /// The OUTCOME. For `verify`, `true` means the key validated.
    pub success: bool,
}

/// Create the `credential_audit_log` table + index if they do not exist.
///
/// Idempotent — safe to call on every write. This guarantees the credential
/// IPC commands always have the table to write to even before the TypeScript
/// migration runner reaches migration 0049.
pub fn ensure_table(conn: &Connection) -> Result<(), CredentialError> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS credential_audit_log (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp     TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
            firebase_uid  TEXT,
            provider      TEXT    NOT NULL,
            action        TEXT    NOT NULL CHECK (action IN ('set', 'delete', 'verify')),
            success       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_credential_audit_log_timestamp
            ON credential_audit_log(timestamp);
        "#,
    )
    .map_err(|e| CredentialError::Database(e.to_string()))
}

/// Append one audit row for a credential mutation.
///
/// `firebase_uid` is the vault owner at mutation time — pass `None` when the
/// user is not yet signed in. `success` is the OUTCOME of the action: for a
/// `Verify`, pass whether the key validated.
///
/// Calls [`ensure_table`] first so a fresh install (pre-migration-0049) does
/// not lose the row.
pub fn log_credential_audit(
    conn: &Connection,
    firebase_uid: Option<&str>,
    provider: &str,
    action: AuditAction,
    success: bool,
) -> Result<(), CredentialError> {
    ensure_table(conn)?;

    conn.execute(
        r#"
        INSERT INTO credential_audit_log (timestamp, firebase_uid, provider, action, success)
        VALUES (datetime('now'), ?, ?, ?, ?)
        "#,
        rusqlite::params![
            firebase_uid,
            provider,
            action.as_str(),
            if success { 1_i64 } else { 0_i64 },
        ],
    )
    .map_err(|e| CredentialError::Database(e.to_string()))?;

    Ok(())
}

/// Delete audit rows older than [`RETENTION_DAYS`].
///
/// Runs opportunistically on the read path. Returns the number of rows pruned.
/// Calls [`ensure_table`] first so a fresh install (pre-migration-0049, before
/// any credential write has created the table) prunes a no-op zero rather than
/// failing with "no such table".
pub fn prune_old_entries(conn: &Connection) -> Result<usize, CredentialError> {
    ensure_table(conn)?;
    let cutoff = format!("-{} days", RETENTION_DAYS);
    let pruned = conn
        .execute(
            "DELETE FROM credential_audit_log WHERE timestamp < datetime('now', ?)",
            rusqlite::params![cutoff],
        )
        .map_err(|e| CredentialError::Database(e.to_string()))?;
    Ok(pruned)
}

/// Read the most-recent audit rows for one user, newest first.
///
/// SCOPING: rows are filtered to `firebase_uid` so one user never sees another
/// user's credential activity. A `None` UID matches only rows that were also
/// written with a NULL UID (mutations made before sign-in completed).
///
/// `limit` caps the returned rows. This NEVER returns key material — the table
/// has none.
pub fn recent_entries(
    conn: &Connection,
    firebase_uid: Option<&str>,
    limit: u32,
) -> Result<Vec<AuditEntry>, CredentialError> {
    ensure_table(conn)?;

    // NULL = NULL is false in SQL, so a `None` UID needs an `IS NULL` clause;
    // a `Some` UID needs an equality clause. Two prepared statements keep each
    // path simple and parameter-bound.
    let mut entries = Vec::new();

    let mut push_row = |row: &rusqlite::Row| -> rusqlite::Result<()> {
        entries.push(AuditEntry {
            timestamp: row.get(0)?,
            provider: row.get(1)?,
            action: row.get(2)?,
            success: row.get::<_, i64>(3)? != 0,
        });
        Ok(())
    };

    match firebase_uid {
        Some(uid) => {
            let mut stmt = conn
                .prepare(
                    r#"
                    SELECT timestamp, provider, action, success
                    FROM credential_audit_log
                    WHERE firebase_uid = ?
                    ORDER BY timestamp DESC, id DESC
                    LIMIT ?
                    "#,
                )
                .map_err(|e| CredentialError::Database(e.to_string()))?;
            let mut rows = stmt
                .query(rusqlite::params![uid, limit])
                .map_err(|e| CredentialError::Database(e.to_string()))?;
            while let Some(row) = rows
                .next()
                .map_err(|e| CredentialError::Database(e.to_string()))?
            {
                push_row(row).map_err(|e| CredentialError::Database(e.to_string()))?;
            }
        }
        None => {
            let mut stmt = conn
                .prepare(
                    r#"
                    SELECT timestamp, provider, action, success
                    FROM credential_audit_log
                    WHERE firebase_uid IS NULL
                    ORDER BY timestamp DESC, id DESC
                    LIMIT ?
                    "#,
                )
                .map_err(|e| CredentialError::Database(e.to_string()))?;
            let mut rows = stmt
                .query(rusqlite::params![limit])
                .map_err(|e| CredentialError::Database(e.to_string()))?;
            while let Some(row) = rows
                .next()
                .map_err(|e| CredentialError::Database(e.to_string()))?
            {
                push_row(row).map_err(|e| CredentialError::Database(e.to_string()))?;
            }
        }
    }

    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        ensure_table(&conn).expect("ensure table");
        conn
    }

    #[test]
    fn audit_action_str_forms_match_check_constraint() {
        assert_eq!(AuditAction::Set.as_str(), "set");
        assert_eq!(AuditAction::Delete.as_str(), "delete");
        assert_eq!(AuditAction::Verify.as_str(), "verify");
    }

    #[test]
    fn ensure_table_is_idempotent() {
        let conn = mem_db();
        // Second call must not error.
        ensure_table(&conn).expect("ensure twice");
    }

    #[test]
    fn log_then_read_round_trips() {
        let conn = mem_db();
        log_credential_audit(&conn, Some("uid-1"), "anthropic", AuditAction::Set, true)
            .expect("insert");
        let rows = recent_entries(&conn, Some("uid-1"), 50).expect("read");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].provider, "anthropic");
        assert_eq!(rows[0].action, "set");
        assert!(rows[0].success);
    }

    #[test]
    fn read_is_scoped_to_the_user() {
        let conn = mem_db();
        log_credential_audit(&conn, Some("uid-1"), "openai", AuditAction::Set, true)
            .expect("insert uid-1");
        log_credential_audit(&conn, Some("uid-2"), "google", AuditAction::Set, true)
            .expect("insert uid-2");

        let user1 = recent_entries(&conn, Some("uid-1"), 50).expect("read uid-1");
        assert_eq!(user1.len(), 1, "uid-1 must see only its own row");
        assert_eq!(user1[0].provider, "openai");

        let user2 = recent_entries(&conn, Some("uid-2"), 50).expect("read uid-2");
        assert_eq!(user2.len(), 1, "uid-2 must see only its own row");
        assert_eq!(user2[0].provider, "google");
    }

    #[test]
    fn null_uid_rows_are_isolated_from_signed_in_users() {
        let conn = mem_db();
        log_credential_audit(&conn, None, "xai", AuditAction::Verify, false)
            .expect("insert null-uid");
        log_credential_audit(&conn, Some("uid-1"), "xai", AuditAction::Verify, true)
            .expect("insert uid-1");

        let anon = recent_entries(&conn, None, 50).expect("read null uid");
        assert_eq!(anon.len(), 1);
        assert!(!anon[0].success);

        let signed_in = recent_entries(&conn, Some("uid-1"), 50).expect("read uid-1");
        assert_eq!(signed_in.len(), 1);
        assert!(signed_in[0].success);
    }

    #[test]
    fn read_respects_limit_and_is_newest_first() {
        let conn = mem_db();
        // Three rows; timestamps tie (same datetime('now')), so id DESC breaks
        // the tie — the last-inserted row is first.
        for provider in ["anthropic", "openai", "google"] {
            log_credential_audit(&conn, Some("u"), provider, AuditAction::Set, true)
                .expect("insert");
        }
        let limited = recent_entries(&conn, Some("u"), 2).expect("read limited");
        assert_eq!(limited.len(), 2, "limit must cap the result");
        assert_eq!(
            limited[0].provider, "google",
            "newest (highest id) row must be first"
        );
    }

    #[test]
    fn prune_drops_only_rows_older_than_retention() {
        let conn = mem_db();
        // A fresh row (now) and a stale row (200 days ago).
        log_credential_audit(&conn, Some("u"), "anthropic", AuditAction::Set, true)
            .expect("fresh insert");
        conn.execute(
            r#"INSERT INTO credential_audit_log (timestamp, firebase_uid, provider, action, success)
               VALUES (datetime('now', '-200 days'), 'u', 'openai', 'delete', 1)"#,
            [],
        )
        .expect("stale insert");

        let pruned = prune_old_entries(&conn).expect("prune");
        assert_eq!(pruned, 1, "exactly the 200-day-old row must be pruned");

        let remaining = recent_entries(&conn, Some("u"), 50).expect("read after prune");
        assert_eq!(remaining.len(), 1);
        assert_eq!(
            remaining[0].provider, "anthropic",
            "the fresh row must survive the prune"
        );
    }

    #[test]
    fn prune_keeps_a_row_just_inside_the_window() {
        let conn = mem_db();
        // 89 days old — inside the 90-day window, must survive.
        conn.execute(
            r#"INSERT INTO credential_audit_log (timestamp, firebase_uid, provider, action, success)
               VALUES (datetime('now', '-89 days'), 'u', 'google', 'verify', 1)"#,
            [],
        )
        .expect("insert 89-day row");
        let pruned = prune_old_entries(&conn).expect("prune");
        assert_eq!(pruned, 0, "a 89-day-old row is inside the 90-day window");
    }

    #[test]
    fn audit_entry_serializes_camel_case_without_uid() {
        let entry = AuditEntry {
            timestamp: "2026-05-19T00:00:00Z".to_string(),
            provider: "anthropic".to_string(),
            action: "set".to_string(),
            success: true,
        };
        let json = serde_json::to_string(&entry).expect("serialize");
        assert!(json.contains("\"timestamp\""));
        assert!(json.contains("\"provider\""));
        assert!(json.contains("\"action\""));
        assert!(json.contains("\"success\""));
        assert!(
            !json.contains("firebaseUid") && !json.contains("firebase_uid"),
            "the UID must not be echoed back to the frontend: {json}"
        );
    }
}
