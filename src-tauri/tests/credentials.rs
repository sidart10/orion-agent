//! Integration tests for the BYOK credentials module.
//!
//! Phase 0 of the BYOK credentials work.
//!
//! These live as an integration test (not in-module `#[cfg(test)]`) so they
//! compile against the published lib crate and are not blocked by unrelated
//! pre-existing breakage in the lib's own unit-test build.
//!
//! Test tiers:
//! * Pure-logic (`mask_key`, `validate_provider`, `CredentialSource` serde,
//!   `credential_source` against in-memory SQLite) — run in CI, no keychain.
//! * Keychain-touching (set/get/delete round-trip, VAL-002 vault-switch) —
//!   `#[ignore]`d, require macOS Keychain access, run with `--ignored`.

use orion_butler_lib::credentials::{
    delete_credential_with_account, get_credential_source, get_credential_with_account,
    get_provider_status_with_account, list_status_with_account, mask_key, set_credential_source,
    set_credential_with_account, validate_provider, CredentialError, CredentialSource,
    KNOWN_PROVIDERS,
};
use rusqlite::Connection;

// ===========================================================================
// Helpers
// ===========================================================================

/// Unique UID per test run so concurrent runs never collide on a keychain
/// `(service, account)` pair.
fn unique_uid() -> String {
    format!("test-uid-{}", uuid::Uuid::new_v4())
}

/// In-memory DB with the minimal `user_preferences` schema (mirrors migration 0009).
fn test_db() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    conn.execute_batch(
        r#"
        CREATE TABLE user_preferences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          value TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )
    .expect("create user_preferences");
    conn
}

// ===========================================================================
// VAL-001: mask_key — pure logic, runs in CI
// ===========================================================================

#[test]
fn mask_key_reveals_only_last_four() {
    let masked = mask_key("sk-ant-api03-supersecretvalue-aB3x");
    assert_eq!(masked, "…aB3x", "should reveal only the trailing 4 chars");
    assert!(
        !masked.contains("supersecret"),
        "masked preview must not contain the body of the key"
    );
}

#[test]
fn mask_key_empty() {
    assert_eq!(mask_key(""), "…", "empty key masks to a bare ellipsis");
}

#[test]
fn mask_key_short_key_does_not_overflow() {
    assert_eq!(mask_key("abc"), "…abc");
    assert_eq!(mask_key("a"), "…a");
    assert_eq!(mask_key("wxyz"), "…wxyz");
}

#[test]
fn mask_key_never_leaks_majority_of_long_key() {
    let masked = mask_key("0123456789ABCDEF0123456789ABCDEF");
    assert_eq!(masked.chars().count(), 5);
    assert!(masked.ends_with("CDEF"));
}

// ===========================================================================
// VAL-001: validate_provider — pure logic, runs in CI
// ===========================================================================

#[test]
fn validate_provider_accepts_known() {
    for p in KNOWN_PROVIDERS {
        assert!(validate_provider(p).is_ok(), "{} should be valid", p);
    }
}

#[test]
fn validate_provider_rejects_unknown() {
    assert!(matches!(
        validate_provider("ollama").unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
    assert!(matches!(
        validate_provider("not-a-provider").unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
}

#[test]
fn known_providers_is_the_nine_in_scope() {
    assert_eq!(KNOWN_PROVIDERS.len(), 9);
    assert!(KNOWN_PROVIDERS.contains(&"anthropic"));
    assert!(KNOWN_PROVIDERS.contains(&"cerebras"));
    assert!(
        !KNOWN_PROVIDERS.contains(&"ollama"),
        "ollama is local — no API key, excluded"
    );
    // together / fireworks / cohere / perplexity were dropped — they have no Pi
    // runtime path, so a stored key would be inert.
    for dropped in ["together", "fireworks", "cohere", "perplexity"] {
        assert!(
            !KNOWN_PROVIDERS.contains(&dropped),
            "{dropped} was dropped — no Pi runtime path",
        );
    }
}

// ===========================================================================
// VAL-001: CredentialSource serde round-trip — pure logic, runs in CI
// ===========================================================================

#[test]
fn credential_source_serde_is_camel_case() {
    assert_eq!(
        serde_json::to_string(&CredentialSource::OrionCredits).unwrap(),
        "\"orionCredits\""
    );
    assert_eq!(
        serde_json::to_string(&CredentialSource::Byok).unwrap(),
        "\"byok\""
    );

    let parsed: CredentialSource = serde_json::from_str("\"orionCredits\"").unwrap();
    assert_eq!(parsed, CredentialSource::OrionCredits);
    let parsed: CredentialSource = serde_json::from_str("\"byok\"").unwrap();
    assert_eq!(parsed, CredentialSource::Byok);
}

#[test]
fn credential_source_default_is_orion_credits() {
    assert_eq!(CredentialSource::default(), CredentialSource::OrionCredits);
}

// ===========================================================================
// VAL-001: credential_source persistence in user_preferences — runs in CI
// ===========================================================================

#[test]
fn source_unset_defaults_to_orion_credits() {
    let conn = test_db();
    assert_eq!(
        get_credential_source(&conn, "anthropic").unwrap(),
        CredentialSource::OrionCredits,
        "an unset provider must default to OrionCredits"
    );
}

#[test]
fn source_set_then_get_round_trip() {
    let conn = test_db();
    set_credential_source(&conn, "openai", CredentialSource::Byok).unwrap();
    assert_eq!(
        get_credential_source(&conn, "openai").unwrap(),
        CredentialSource::Byok
    );
    // Upsert back to the default.
    set_credential_source(&conn, "openai", CredentialSource::OrionCredits).unwrap();
    assert_eq!(
        get_credential_source(&conn, "openai").unwrap(),
        CredentialSource::OrionCredits
    );
}

#[test]
fn source_is_per_provider() {
    let conn = test_db();
    set_credential_source(&conn, "google", CredentialSource::Byok).unwrap();
    assert_eq!(
        get_credential_source(&conn, "xai").unwrap(),
        CredentialSource::OrionCredits,
        "a different provider stays at the default"
    );
    assert_eq!(
        get_credential_source(&conn, "google").unwrap(),
        CredentialSource::Byok
    );
}

#[test]
fn source_rejects_unknown_provider() {
    let conn = test_db();
    assert!(matches!(
        get_credential_source(&conn, "ollama").unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
    assert!(matches!(
        set_credential_source(&conn, "ollama", CredentialSource::Byok).unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
}

// ===========================================================================
// VAL-001: keychain set/get/delete round-trip — requires macOS Keychain
// ===========================================================================

#[test]
#[ignore] // Requires macOS Keychain access
fn keychain_set_get_delete_round_trip() {
    let uid = unique_uid();
    let provider = "anthropic";
    let secret = "sk-ant-api03-roundtrip-secret-aB3x";

    set_credential_with_account(provider, &uid, secret).expect("set should succeed");
    let got = get_credential_with_account(provider, &uid).expect("get should succeed");
    assert_eq!(got.as_deref(), Some(secret), "get returns the stored key");

    delete_credential_with_account(provider, &uid).expect("delete should succeed");
    let after =
        get_credential_with_account(provider, &uid).expect("get after delete should not error");
    assert_eq!(after, None, "get after delete returns None");
}

#[test]
#[ignore] // Requires macOS Keychain access
fn keychain_delete_is_idempotent() {
    let uid = unique_uid();
    delete_credential_with_account("openai", &uid).expect("delete of missing entry is Ok");
    delete_credential_with_account("openai", &uid).expect("second delete is still Ok");
}

#[test]
#[ignore] // Requires macOS Keychain access
fn keychain_provider_status_masks_the_key() {
    let uid = unique_uid();
    let provider = "google";
    let secret = "AIzaSy-supersecret-google-key-WXYZ";

    let before = get_provider_status_with_account(provider, &uid).expect("status before set");
    assert!(!before.configured);
    assert_eq!(before.masked_preview, None);

    set_credential_with_account(provider, &uid, secret).expect("set should succeed");

    let after = get_provider_status_with_account(provider, &uid).expect("status after set");
    assert!(after.configured, "should report configured after set");
    let preview = after.masked_preview.expect("masked preview present");
    assert_eq!(preview, "…WXYZ", "preview reveals only last 4 chars");
    assert!(
        !preview.contains("supersecret"),
        "masked preview must NOT contain the body of the key"
    );

    delete_credential_with_account(provider, &uid).expect("cleanup delete");
}

#[test]
#[ignore] // Requires macOS Keychain access
fn keychain_list_status_covers_all_providers() {
    let uid = unique_uid();
    let statuses = list_status_with_account(&uid).expect("list_status should succeed");
    assert_eq!(statuses.len(), KNOWN_PROVIDERS.len());
    for (provider, status) in &statuses {
        assert!(
            !status.configured,
            "{} should be unconfigured for a fresh uid",
            provider
        );
    }
}

// ===========================================================================
// VAL-002: a vault switch (Firebase UID change) invalidates old keyring
// entries — no cross-vault credential leakage. Requires macOS Keychain.
// ===========================================================================

#[test]
#[ignore] // Requires macOS Keychain access
fn keychain_vault_switch_invalidates_old_credentials() {
    let uid_a = unique_uid();
    let uid_b = unique_uid();
    let provider = "openrouter";
    let secret = "sk-or-vault-a-secret-aA11";

    // --- Vault A stores a credential. ---
    set_credential_with_account(provider, &uid_a, secret).expect("set under uid-A should succeed");
    assert_eq!(
        get_credential_with_account(provider, &uid_a).expect("get under uid-A"),
        Some(secret.to_string()),
        "uid-A can read its own credential"
    );

    // --- Vault switch: uid-B must NOT see uid-A's credential. ---
    let leaked =
        get_credential_with_account(provider, &uid_b).expect("get under uid-B should not error");
    assert_eq!(
        leaked, None,
        "VAL-002: uid-B must not see uid-A's credential (no cross-vault leak)"
    );

    let status_b = get_provider_status_with_account(provider, &uid_b).expect("status under uid-B");
    assert!(
        !status_b.configured,
        "VAL-002: status under uid-B must report not-configured"
    );
    assert_eq!(status_b.masked_preview, None);

    // --- Restoring uid-A makes the credential visible again, proving the
    //     entry was never deleted — only made inaccessible by the
    //     account-key mismatch. ---
    let restored =
        get_credential_with_account(provider, &uid_a).expect("get under restored uid-A");
    assert_eq!(
        restored,
        Some(secret.to_string()),
        "VAL-002: restoring uid-A makes its credential visible again"
    );

    // Cleanup: uid-A's entry. uid-B never had one.
    delete_credential_with_account(provider, &uid_a).expect("cleanup delete under uid-A");
}

// ===========================================================================
// VAL-001: unknown provider rejected before any keychain touch — runs in CI
// (no #[ignore]: validate_provider rejects before the keychain is reached).
// ===========================================================================

#[test]
fn keychain_ops_reject_unknown_provider() {
    let uid = unique_uid();
    assert!(matches!(
        set_credential_with_account("ollama", &uid, "x").unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
    assert!(matches!(
        get_credential_with_account("bogus", &uid).unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
    assert!(matches!(
        delete_credential_with_account("nope", &uid).unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
    assert!(matches!(
        get_provider_status_with_account("nada", &uid).unwrap_err(),
        CredentialError::UnknownProvider(_)
    ));
}
