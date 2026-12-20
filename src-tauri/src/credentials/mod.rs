//! BYOK (Bring Your Own Key) credentials module.
//!
//! Phase 0 of the BYOK credentials work — the storage foundation.
//!
//! Two distinct concerns, two distinct backends:
//!
//! * **Secret material** (the raw API keys) lives in the OS keychain via the
//!   `keyring` crate. Service is `com.orionagent.app.byok.<provider>` and the
//!   account is the current Firebase UID. Because the account key is the UID,
//!   a vault switch (UID change) makes the previous vault's entries invisible —
//!   there is no cross-vault credential leakage. See `vault.rs`.
//!
//! * **`credential_source`** (whether a provider routes through Orion credits or
//!   the user's own key) is *not* secret. It persists in the `user_preferences`
//!   SQLite table under the key `credential_source.<provider>`. See `source.rs`.
//!
//! This module is pure storage logic — it has NO dependency on Tauri `State`.
//! IPC commands that expose these functions live in a separate worker's scope.
//!
//! Tests live in `tests/credentials.rs` (integration test) so they compile
//! against the published lib crate.

pub mod audit;
pub mod source;
pub mod vault;

pub use audit::{
    log_credential_audit, prune_old_entries, recent_entries, AuditAction, AuditEntry,
};
pub use source::{get_credential_source, set_credential_source, CredentialSource};
pub use vault::{
    delete_credential, delete_credential_with_account, get_credential,
    get_credential_with_account, get_provider_status, get_provider_status_with_account,
    list_status, list_status_with_account, set_credential, set_credential_with_account,
    ProviderStatus,
};

/// Errors produced by the credentials module.
///
/// Deliberately distinct from `sync::crypto::CryptoError` — different concern.
#[derive(Debug, thiserror::Error)]
pub enum CredentialError {
    /// No Firebase UID is available — the user is not signed in, so there is
    /// no account key under which to store or read a credential.
    #[error("not signed in: no Firebase UID available for credential storage")]
    NotSignedIn,

    /// The provider slug is not one of the known supported providers.
    #[error("unknown provider: {0}")]
    UnknownProvider(String),

    /// A connector slug is malformed (must be non-empty lowercase `[a-z0-9-]`,
    /// no leading/trailing hyphen).
    #[error("invalid connector slug: {0}")]
    InvalidConnectorSlug(String),

    /// An OS keychain operation failed.
    #[error("keychain error: {0}")]
    Keychain(String),

    /// A SQLite operation against `user_preferences` failed.
    #[error("database error: {0}")]
    Database(String),
}

/// The set of providers Orion supports for BYOK.
///
/// Ollama is intentionally excluded — it is a local runtime and needs no API key.
pub const KNOWN_PROVIDERS: &[&str] = &[
    "anthropic",
    "openai",
    "google",
    "xai",
    "openrouter",
    "mistral",
    "groq",
    "deepseek",
    "cerebras",
];

/// Validate a provider slug against [`KNOWN_PROVIDERS`].
///
/// Returns the slug unchanged on success, or [`CredentialError::UnknownProvider`].
pub fn validate_provider(provider: &str) -> Result<&str, CredentialError> {
    if KNOWN_PROVIDERS.contains(&provider) {
        Ok(provider)
    } else {
        Err(CredentialError::UnknownProvider(provider.to_string()))
    }
}

// ---------------------------------------------------------------------------
// Connector credential keys (G1 — BYO connector-secret injection).
//
// MCP connectors (OAuth-DCR or BYO-API-key remotes/stdio servers) store their
// user-owned key in the SAME OS keychain namespace as the 9 LLM-provider BYOK
// keys, distinguished by a `connector:` prefix on the credential "kind". A
// connector key for slug `notion` lands at keychain service
// `com.orionagent.app.byok.connector:notion` (see `vault::service_for`) and is
// forwarded to the sidecar as `ORION_CONNECTOR_NOTION` (see
// `sidecar::config::connector_env_var`). No provider slug contains ':', so the
// prefix can never collide with a provider key.
// ---------------------------------------------------------------------------

/// Prefix that marks a credential "kind" as a per-connector key rather than a
/// bare LLM-provider slug.
pub const CONNECTOR_KIND_PREFIX: &str = "connector:";

/// Whether `kind` is a connector credential key (`connector:<slug>`).
pub fn is_connector_kind(kind: &str) -> bool {
    kind.starts_with(CONNECTOR_KIND_PREFIX)
}

/// Validate a connector slug: non-empty, lowercase `[a-z0-9-]`, no leading or
/// trailing hyphen. Mirrors the connector-catalog `slug` shape so the keychain
/// key and the forwarded `ORION_CONNECTOR_<SLUG>` env var are always derivable.
pub fn validate_connector_slug(slug: &str) -> Result<&str, CredentialError> {
    let ok = !slug.is_empty()
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if ok {
        Ok(slug)
    } else {
        Err(CredentialError::InvalidConnectorSlug(slug.to_string()))
    }
}

/// Build the keychain credential "kind" for a connector slug
/// (`connector:<slug>`), validating the slug first.
pub fn connector_credential_key(slug: &str) -> Result<String, CredentialError> {
    validate_connector_slug(slug)?;
    Ok(format!("{CONNECTOR_KIND_PREFIX}{slug}"))
}

/// Validate a credential "kind" that is EITHER a known LLM provider OR a
/// `connector:<slug>` key. The keychain core ([`vault`]) calls this so connector
/// keys share the provider storage path while bare unknown provider slugs are
/// still rejected.
pub fn validate_credential_key(kind: &str) -> Result<&str, CredentialError> {
    if let Some(slug) = kind.strip_prefix(CONNECTOR_KIND_PREFIX) {
        validate_connector_slug(slug)?;
        Ok(kind)
    } else {
        validate_provider(kind)
    }
}

/// Mask a raw API key for display.
///
/// Returns a preview revealing only the last 4 characters, prefixed by an
/// ellipsis — e.g. `"sk-ant-...XYZ"` masks to `"…tXYZ"`. NEVER returns more
/// of the key than the trailing 4 characters.
///
/// Pure function — unit-testable with no keychain access.
///
/// Edge cases:
/// * Empty input → `"…"` (nothing to reveal).
/// * Input of 1–4 chars → only `"…"` plus those chars; a <=4-char "key"
///   carries no real secret so revealing it in full is acceptable.
pub fn mask_key(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    let tail_len = chars.len().min(4);
    let tail: String = chars[chars.len() - tail_len..].iter().collect();
    format!("…{}", tail)
}

#[cfg(test)]
mod connector_kind_tests {
    use super::*;

    #[test]
    fn validate_connector_slug_accepts_catalog_shapes() {
        for slug in ["notion", "microsoft-365", "cdata-connect-ai", "github", "x"] {
            assert!(validate_connector_slug(slug).is_ok(), "{slug} should be valid");
        }
    }

    #[test]
    fn validate_connector_slug_rejects_malformed() {
        for slug in ["", "-notion", "notion-", "Notion", "no tion", "no:tion", "no_tion"] {
            assert!(
                matches!(
                    validate_connector_slug(slug),
                    Err(CredentialError::InvalidConnectorSlug(_))
                ),
                "{slug:?} should be rejected"
            );
        }
    }

    #[test]
    fn connector_credential_key_prefixes_and_validates() {
        assert_eq!(connector_credential_key("notion").unwrap(), "connector:notion");
        assert!(connector_credential_key("Bad Slug").is_err());
    }

    #[test]
    fn is_connector_kind_detects_prefix() {
        assert!(is_connector_kind("connector:notion"));
        assert!(!is_connector_kind("anthropic"));
        assert!(!is_connector_kind("notion"));
    }

    #[test]
    fn validate_credential_key_admits_providers_and_connectors_only() {
        // Known provider — accepted.
        assert!(validate_credential_key("anthropic").is_ok());
        // Connector key with a valid slug — accepted.
        assert!(validate_credential_key("connector:notion").is_ok());
        // Bare unknown provider — still rejected (the admission relaxation does
        // NOT open the provider path).
        assert!(matches!(
            validate_credential_key("totally-unknown"),
            Err(CredentialError::UnknownProvider(_))
        ));
        // Connector prefix with a malformed slug — rejected.
        assert!(matches!(
            validate_credential_key("connector:Bad Slug"),
            Err(CredentialError::InvalidConnectorSlug(_))
        ));
    }
}
