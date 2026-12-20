//! Authoritative Unrestricted-mode consent receipts (#587 Phase B, D3).
//!
//! Unrestricted = full trust (external connector tools included), so the
//! safety moves to the switch: a versioned, identity-scoped receipt must exist
//! before the runtime accepts a requested `unrestricted` access mode. The
//! receipt is bound to the signed-in identity AND the active profile database
//! (`orion_database_identity.instance_id`, migration 0063), so another account
//! on the same device, or the same account on another profile database,
//! cannot inherit it. The renderer only caches what this module reports.
//!
//! Failure is Sandboxed: any error reading the receipt reduces a requested
//! Unrestricted to Sandboxed rather than failing the query or trusting the
//! request.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

/// Bump when the consent copy changes materially. Every user is then
/// consent-pending and runs Sandboxed until they acknowledge again. Keep in
/// sync with `UNRESTRICTED_CONSENT_VERSION` in `src/lib/unrestricted-consent.ts`.
pub const UNRESTRICTED_CONSENT_VERSION: u32 = 1;

pub const ACCESS_MODE_SANDBOXED: &str = "sandboxed";
pub const ACCESS_MODE_UNRESTRICTED: &str = "unrestricted";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnrestrictedConsentState {
    pub consent_version: u32,
    pub identity_available: bool,
    pub acknowledged: bool,
    pub acknowledged_at: Option<String>,
    pub user_identity: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConsentGateReason {
    /// Sandboxed (or anything but `unrestricted`) was requested; no receipt needed.
    NotRequested,
    /// A current receipt exists for this identity and profile database.
    Acknowledged,
    /// No signed-in identity — a receipt cannot exist. Reduced to Sandboxed.
    IdentityUnavailable,
    /// Identity known, no current receipt. Reduced to Sandboxed.
    ConsentPending,
    /// The receipt could not be read (missing table, corrupt identity…). Reduced to Sandboxed.
    StateUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentGateDecision {
    pub requested: String,
    pub effective: String,
    pub reason: ConsentGateReason,
}

impl ConsentGateDecision {
    pub fn reduced(&self) -> bool {
        self.requested != self.effective
    }
}

/// Idempotent. Called from `DbState::ensure_required_tables` so Rust can read
/// the receipt even before the TS migration runner has run (migration 0064
/// creates the same table for artifact consistency).
pub fn ensure_table(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS unrestricted_consent_receipts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            consent_version INTEGER NOT NULL CHECK (consent_version > 0),
            user_identity TEXT NOT NULL CHECK (length(user_identity) > 0),
            profile_instance_id TEXT NOT NULL CHECK (length(profile_instance_id) = 64),
            copy_digest TEXT NOT NULL CHECK (length(copy_digest) > 0),
            acknowledged_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(consent_version, user_identity, profile_instance_id)
        );
        CREATE INDEX IF NOT EXISTS idx_unrestricted_consent_lookup
            ON unrestricted_consent_receipts(user_identity, profile_instance_id, consent_version);
        "#,
    )
}

fn no_identity_state() -> UnrestrictedConsentState {
    UnrestrictedConsentState {
        consent_version: UNRESTRICTED_CONSENT_VERSION,
        identity_available: false,
        acknowledged: false,
        acknowledged_at: None,
        user_identity: None,
    }
}

fn normalized_identity(user_identity: Option<&str>) -> Option<String> {
    user_identity
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// Read the current receipt state for `user_identity` on this profile database.
pub fn read_state(
    conn: &Connection,
    user_identity: Option<&str>,
) -> Result<UnrestrictedConsentState, String> {
    let Some(identity) = normalized_identity(user_identity) else {
        return Ok(no_identity_state());
    };
    let profile_instance_id = crate::db::read_database_instance_id(conn)
        .map_err(|error| format!("Profile database identity unavailable: {error}"))?;
    let acknowledged_at: Option<String> = conn
        .query_row(
            "SELECT acknowledged_at FROM unrestricted_consent_receipts
             WHERE consent_version = ?1 AND user_identity = ?2 AND profile_instance_id = ?3",
            params![UNRESTRICTED_CONSENT_VERSION, identity, profile_instance_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to read consent receipt: {error}"))?;
    Ok(UnrestrictedConsentState {
        consent_version: UNRESTRICTED_CONSENT_VERSION,
        identity_available: true,
        acknowledged: acknowledged_at.is_some(),
        acknowledged_at,
        user_identity: Some(identity),
    })
}

/// Record the acknowledgement for the CURRENT contract version. Idempotent:
/// re-acknowledging keeps the original timestamp.
pub fn acknowledge(
    conn: &Connection,
    user_identity: Option<&str>,
    copy_digest: &str,
) -> Result<UnrestrictedConsentState, String> {
    let Some(identity) = normalized_identity(user_identity) else {
        return Err("Sign in before enabling Unrestricted access".to_string());
    };
    let copy_digest = copy_digest.trim();
    if copy_digest.is_empty() {
        return Err("Consent copy digest is required".to_string());
    }
    let profile_instance_id = crate::db::read_database_instance_id(conn)
        .map_err(|error| format!("Profile database identity unavailable: {error}"))?;
    conn.execute(
        "INSERT OR IGNORE INTO unrestricted_consent_receipts
            (consent_version, user_identity, profile_instance_id, copy_digest)
         VALUES (?1, ?2, ?3, ?4)",
        params![
            UNRESTRICTED_CONSENT_VERSION,
            identity,
            profile_instance_id,
            copy_digest
        ],
    )
    .map_err(|error| format!("Failed to record consent receipt: {error}"))?;
    read_state(conn, Some(&identity))
}

/// The runtime gate: a requested `unrestricted` mode is honoured ONLY with a
/// current receipt for this identity on this profile database. Everything
/// else — including any read failure — resolves to Sandboxed.
pub fn gate_access_mode(
    conn: &Connection,
    requested: &str,
    user_identity: Option<&str>,
) -> ConsentGateDecision {
    if requested != ACCESS_MODE_UNRESTRICTED {
        return ConsentGateDecision {
            requested: requested.to_string(),
            effective: requested.to_string(),
            reason: ConsentGateReason::NotRequested,
        };
    }
    let (effective, reason) = match read_state(conn, user_identity) {
        Ok(state) if !state.identity_available => {
            (ACCESS_MODE_SANDBOXED, ConsentGateReason::IdentityUnavailable)
        }
        Ok(state) if state.acknowledged => {
            (ACCESS_MODE_UNRESTRICTED, ConsentGateReason::Acknowledged)
        }
        Ok(_) => (ACCESS_MODE_SANDBOXED, ConsentGateReason::ConsentPending),
        Err(error) => {
            eprintln!("[consent] receipt unavailable, reducing to sandboxed: {error}");
            (ACCESS_MODE_SANDBOXED, ConsentGateReason::StateUnavailable)
        }
    };
    ConsentGateDecision {
        requested: requested.to_string(),
        effective: effective.to_string(),
        reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const INSTANCE_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    /// In-memory profile database with the 0063 identity singleton.
    fn database(instance_id: &str) -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE orion_database_identity (
               singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
               instance_id TEXT NOT NULL UNIQUE
             ) WITHOUT ROWID;",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orion_database_identity (singleton, instance_id) VALUES (1, ?1)",
            params![instance_id],
        )
        .unwrap();
        ensure_table(&conn).unwrap();
        conn
    }

    #[test]
    fn ensure_table_is_idempotent() {
        let conn = database(INSTANCE_A);
        ensure_table(&conn).unwrap();
        ensure_table(&conn).unwrap();
    }

    #[test]
    fn no_identity_means_no_receipt_and_no_way_to_record_one() {
        let conn = database(INSTANCE_A);
        let state = read_state(&conn, None).unwrap();
        assert!(!state.identity_available);
        assert!(!state.acknowledged);
        assert!(read_state(&conn, Some("  ")).unwrap().identity_available == false);
        assert!(acknowledge(&conn, None, "fnv1a32-deadbeef").is_err());
        assert!(acknowledge(&conn, Some(""), "fnv1a32-deadbeef").is_err());
    }

    #[test]
    fn acknowledge_records_a_receipt_bound_to_identity_and_profile() {
        let conn = database(INSTANCE_A);
        assert!(!read_state(&conn, Some("uid-1")).unwrap().acknowledged);

        let state = acknowledge(&conn, Some("uid-1"), "fnv1a32-deadbeef").unwrap();
        assert!(state.identity_available);
        assert!(state.acknowledged);
        assert_eq!(state.consent_version, UNRESTRICTED_CONSENT_VERSION);
        assert_eq!(state.user_identity.as_deref(), Some("uid-1"));
        assert!(state.acknowledged_at.is_some());

        // Another identity on the same profile database does not inherit it.
        assert!(!read_state(&conn, Some("uid-2")).unwrap().acknowledged);
    }

    #[test]
    fn acknowledge_is_idempotent_and_keeps_the_original_timestamp() {
        let conn = database(INSTANCE_A);
        let first = acknowledge(&conn, Some("uid-1"), "fnv1a32-deadbeef").unwrap();
        let second = acknowledge(&conn, Some("uid-1"), "fnv1a32-other").unwrap();
        assert_eq!(first.acknowledged_at, second.acknowledged_at);
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM unrestricted_consent_receipts", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 1);
    }

    #[test]
    fn acknowledge_requires_a_copy_digest() {
        let conn = database(INSTANCE_A);
        assert!(acknowledge(&conn, Some("uid-1"), "   ").is_err());
    }

    #[test]
    fn a_receipt_for_a_different_contract_version_does_not_count() {
        // Only a receipt for the CURRENT version acknowledges. A row for any
        // other version (here: the next one, so it satisfies the CHECK) is
        // stale/foreign and the user stays consent-pending.
        let conn = database(INSTANCE_A);
        conn.execute(
            "INSERT INTO unrestricted_consent_receipts
                (consent_version, user_identity, profile_instance_id, copy_digest)
             VALUES (?1, 'uid-1', ?2, 'other-version')",
            params![UNRESTRICTED_CONSENT_VERSION + 1, INSTANCE_A],
        )
        .unwrap();
        assert!(!read_state(&conn, Some("uid-1")).unwrap().acknowledged);
    }

    #[test]
    fn gate_leaves_sandboxed_requests_alone() {
        let conn = database(INSTANCE_A);
        let decision = gate_access_mode(&conn, ACCESS_MODE_SANDBOXED, Some("uid-1"));
        assert_eq!(decision.effective, ACCESS_MODE_SANDBOXED);
        assert_eq!(decision.reason, ConsentGateReason::NotRequested);
        assert!(!decision.reduced());
    }

    #[test]
    fn gate_reduces_unrestricted_without_identity_or_receipt() {
        let conn = database(INSTANCE_A);
        let no_identity = gate_access_mode(&conn, ACCESS_MODE_UNRESTRICTED, None);
        assert_eq!(no_identity.effective, ACCESS_MODE_SANDBOXED);
        assert_eq!(no_identity.reason, ConsentGateReason::IdentityUnavailable);
        assert!(no_identity.reduced());

        let pending = gate_access_mode(&conn, ACCESS_MODE_UNRESTRICTED, Some("uid-1"));
        assert_eq!(pending.effective, ACCESS_MODE_SANDBOXED);
        assert_eq!(pending.reason, ConsentGateReason::ConsentPending);
    }

    #[test]
    fn gate_honours_unrestricted_only_with_a_current_receipt() {
        let conn = database(INSTANCE_A);
        acknowledge(&conn, Some("uid-1"), "fnv1a32-deadbeef").unwrap();
        let decision = gate_access_mode(&conn, ACCESS_MODE_UNRESTRICTED, Some("uid-1"));
        assert_eq!(decision.effective, ACCESS_MODE_UNRESTRICTED);
        assert_eq!(decision.reason, ConsentGateReason::Acknowledged);
        assert!(!decision.reduced());
    }

    #[test]
    fn gate_fails_closed_when_the_receipt_cannot_be_read() {
        // No identity singleton and no receipt table at all.
        let conn = Connection::open_in_memory().unwrap();
        let decision = gate_access_mode(&conn, ACCESS_MODE_UNRESTRICTED, Some("uid-1"));
        assert_eq!(decision.effective, ACCESS_MODE_SANDBOXED);
        assert_eq!(decision.reason, ConsentGateReason::StateUnavailable);
    }

    #[test]
    fn a_receipt_does_not_transfer_to_another_profile_database() {
        let a = database(INSTANCE_A);
        acknowledge(&a, Some("uid-1"), "fnv1a32-deadbeef").unwrap();
        let b = database("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
        assert!(!read_state(&b, Some("uid-1")).unwrap().acknowledged);
    }
}
