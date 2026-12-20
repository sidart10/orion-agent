//! `credential_source` — whether a provider routes through Orion's pooled
//! credits or the user's own (BYOK) API key.
//!
//! This is NOT secret material, so it lives in the `user_preferences` SQLite
//! table — NOT the keychain. The keychain holds only the raw key bytes.
//!
//! Storage key shape: `credential_source.<provider>` with value `"orion_credits"`
//! or `"byok"`. An unset key means the default, [`CredentialSource::OrionCredits`].
//!
//! Tests for this module live in `tests/credentials.rs` (integration test) so
//! they compile against the published lib crate.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::{validate_connector_slug, validate_provider, CredentialError};

/// Where a provider's requests get billed / authenticated.
///
/// Crosses IPC later, so derives serde with camelCase rename.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CredentialSource {
    /// Route through Orion's pooled credits via the Worker proxy (the default).
    OrionCredits,
    /// Use the user's own API key stored in the keychain.
    Byok,
}

impl Default for CredentialSource {
    fn default() -> Self {
        CredentialSource::OrionCredits
    }
}

impl CredentialSource {
    /// Stable string form persisted in `user_preferences.value`.
    fn as_str(&self) -> &'static str {
        match self {
            CredentialSource::OrionCredits => "orion_credits",
            CredentialSource::Byok => "byok",
        }
    }

    /// Parse the persisted string form. Unknown values fall back to the default
    /// rather than erroring — a corrupt pref should never wedge the user.
    fn from_str(s: &str) -> CredentialSource {
        match s {
            "byok" => CredentialSource::Byok,
            _ => CredentialSource::OrionCredits,
        }
    }
}

/// `user_preferences` key for a provider's credential source.
fn pref_key(provider: &str) -> String {
    format!("credential_source.{}", provider)
}

/// Read a provider's [`CredentialSource`] from `user_preferences`.
///
/// An unset key (no row) resolves to [`CredentialSource::OrionCredits`].
///
/// Takes a borrowed [`Connection`] so the future IPC worker can pass
/// `db.conn.lock()` without this module depending on Tauri `State`.
pub fn get_credential_source(
    conn: &Connection,
    provider: &str,
) -> Result<CredentialSource, CredentialError> {
    validate_provider(provider)?;
    let key = pref_key(provider);

    let result: Result<String, rusqlite::Error> = conn.query_row(
        "SELECT value FROM user_preferences WHERE key = ?",
        rusqlite::params![&key],
        |row| row.get(0),
    );

    match result {
        Ok(value) => Ok(CredentialSource::from_str(&value)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(CredentialSource::default()),
        Err(e) => Err(CredentialError::Database(e.to_string())),
    }
}

/// Upsert a provider's [`CredentialSource`] into `user_preferences`.
pub fn set_credential_source(
    conn: &Connection,
    provider: &str,
    source: CredentialSource,
) -> Result<(), CredentialError> {
    validate_provider(provider)?;
    let key = pref_key(provider);

    conn.execute(
        r#"
        INSERT INTO user_preferences (key, value, updated_at)
        VALUES (?, ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at
        "#,
        rusqlite::params![&key, source.as_str()],
    )
    .map_err(|e| CredentialError::Database(e.to_string()))?;

    Ok(())
}

// ---------------------------------------------------------------------------
// Connector configured-markers (G1).
//
// A connector key is always "the user's own key" — there is no Orion-credits
// alternative, so connectors do NOT use the credits-vs-byok axis. Instead a
// single non-secret marker row records that a key EXISTS for the connector.
// That row doubles as the enumeration source for
// `sidecar::config::resolve_credential_snapshot` (which keychain entries to
// forward) and preserves the VAL-003 misconfigured-detection symmetry. The
// secret itself lives only in the keychain (`vault.rs`).
// ---------------------------------------------------------------------------

/// `user_preferences` key marking a connector slug as having a stored key.
fn connector_pref_key(slug: &str) -> String {
    format!("credential_source.connector:{}", slug)
}

/// Mark (or unmark) a connector as having a stored key.
///
/// When `configured`, upserts the marker (value fixed to `byok`); when not,
/// deletes the marker row. Validates the slug first.
pub fn set_connector_configured(
    conn: &Connection,
    slug: &str,
    configured: bool,
) -> Result<(), CredentialError> {
    validate_connector_slug(slug)?;
    let key = connector_pref_key(slug);

    if configured {
        conn.execute(
            r#"
            INSERT INTO user_preferences (key, value, updated_at)
            VALUES (?, 'byok', datetime('now'))
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            "#,
            rusqlite::params![&key],
        )
        .map_err(|e| CredentialError::Database(e.to_string()))?;
    } else {
        conn.execute(
            "DELETE FROM user_preferences WHERE key = ?",
            rusqlite::params![&key],
        )
        .map_err(|e| CredentialError::Database(e.to_string()))?;
    }

    Ok(())
}

/// List the slugs of every connector that currently has a stored key.
///
/// This is the enumeration source for the credential snapshot — connectors are
/// not keychain-enumerable, so the marker rows tell `resolve_credential_snapshot`
/// which `connector:<slug>` keychain entries to read and forward.
///
/// The `LIKE` uses an explicit `ESCAPE` so the literal `_` in
/// `credential_source` is not treated as a single-char wildcard.
pub fn list_configured_connectors(conn: &Connection) -> Result<Vec<String>, CredentialError> {
    const PREFIX: &str = "credential_source.connector:";
    let mut stmt = conn
        .prepare(r#"SELECT key FROM user_preferences WHERE key LIKE 'credential\_source.connector:%' ESCAPE '\'"#)
        .map_err(|e| CredentialError::Database(e.to_string()))?;

    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| CredentialError::Database(e.to_string()))?;

    let mut slugs = Vec::new();
    for row in rows {
        let key = row.map_err(|e| CredentialError::Database(e.to_string()))?;
        if let Some(slug) = key.strip_prefix(PREFIX) {
            if !slug.is_empty() {
                slugs.push(slug.to_string());
            }
        }
    }
    Ok(slugs)
}

#[cfg(test)]
mod connector_marker_tests {
    use super::*;

    fn mem_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.execute_batch(
            "CREATE TABLE user_preferences (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT
            );",
        )
        .expect("create user_preferences");
        conn
    }

    #[test]
    fn set_then_list_round_trips() {
        let conn = mem_db();
        set_connector_configured(&conn, "notion", true).unwrap();
        set_connector_configured(&conn, "microsoft-365", true).unwrap();

        let mut slugs = list_configured_connectors(&conn).unwrap();
        slugs.sort();
        assert_eq!(slugs, vec!["microsoft-365".to_string(), "notion".to_string()]);
    }

    #[test]
    fn unconfigure_deletes_the_marker() {
        let conn = mem_db();
        set_connector_configured(&conn, "notion", true).unwrap();
        set_connector_configured(&conn, "notion", false).unwrap();
        assert!(list_configured_connectors(&conn).unwrap().is_empty());
    }

    #[test]
    fn list_ignores_provider_credential_source_rows() {
        let conn = mem_db();
        // A normal provider credential_source row must NOT be picked up — the
        // LIKE+ESCAPE pattern must not treat the `_` in `credential_source` as a
        // wildcard, and must not match the provider segment.
        set_credential_source(&conn, "anthropic", CredentialSource::Byok).unwrap();
        set_connector_configured(&conn, "linear", true).unwrap();

        let slugs = list_configured_connectors(&conn).unwrap();
        assert_eq!(slugs, vec!["linear".to_string()]);
    }

    #[test]
    fn set_rejects_malformed_slug() {
        let conn = mem_db();
        assert!(set_connector_configured(&conn, "Bad Slug", true).is_err());
    }
}
