//! Keyring-backed per-provider secret storage.
//!
//! Each provider's raw API key is stored as a separate keychain entry:
//!
//! * **service** = `com.orionagent.app.byok.<provider>`
//! * **account** = the current Firebase UID
//!
//! Because the account is the Firebase UID, a vault switch (UID change)
//! transparently invalidates the previous vault's keys: a `get` issued under
//! UID-B cannot see an entry written under UID-A. This is the VAL-002
//! no-cross-vault-leakage guarantee.
//!
//! ## Testability split
//!
//! Each operation has two layers:
//!
//! * A `*_with_account(provider, account, ...)` core that takes the keychain
//!   account explicitly. These are `pub` so integration tests (a separate
//!   crate) can prove the vault-switch invariant with explicit UID strings
//!   against the real keychain — see `tests/credentials.rs`.
//! * A thin public wrapper (`set_credential`, `get_credential`, …) that
//!   resolves the account from the live Firebase UID and delegates to the core.
//!
//! The future IPC worker calls the wrappers; tests call the `*_with_account`
//! cores.

use keyring::Entry;
use serde::{Deserialize, Serialize};

use super::{connector_credential_key, mask_key, validate_credential_key, CredentialError};

/// Keychain service name for a credential "kind".
///
/// For an LLM provider this is e.g. `com.orionagent.app.byok.anthropic`; for a
/// connector key (`connector:<slug>`) it is `com.orionagent.app.byok.connector:<slug>`.
/// Both share the `byok.` prefix; no provider slug contains ':' so there is no
/// collision (G1).
fn service_for(provider: &str) -> String {
    format!("com.orionagent.app.byok.{}", provider)
}

/// The Firebase UID used as the keychain account, or [`CredentialError::NotSignedIn`].
fn current_account() -> Result<String, CredentialError> {
    crate::commands::auth::get_firebase_uid().ok_or(CredentialError::NotSignedIn)
}

/// Build a keychain [`Entry`] for `(provider, account)`.
fn entry_for(provider: &str, account: &str) -> Result<Entry, CredentialError> {
    Entry::new(&service_for(provider), account)
        .map_err(|e| CredentialError::Keychain(e.to_string()))
}

/// Status of a provider's BYOK credential. Crosses IPC later → camelCase serde.
///
/// `masked_preview` reveals only the trailing 4 chars of the key — never more.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    /// Whether a BYOK key is stored for the queried vault.
    pub configured: bool,
    /// Masked preview (e.g. `"…aB3x"`) — `None` when not configured.
    pub masked_preview: Option<String>,
}

// ---------------------------------------------------------------------------
// Core operations — explicit account (the keychain account = a Firebase UID).
// ---------------------------------------------------------------------------

/// Store a raw API key for `(provider, account)`. Overwrites any existing key.
pub fn set_credential_with_account(
    provider: &str,
    account: &str,
    secret: &str,
) -> Result<(), CredentialError> {
    validate_credential_key(provider)?;
    let entry = entry_for(provider, account)?;
    entry
        .set_password(secret)
        .map_err(|e| CredentialError::Keychain(e.to_string()))
}

/// Retrieve the raw API key for `(provider, account)`.
///
/// Returns `Ok(None)` when no key is stored for this pair — which is exactly
/// what makes a vault switch invalidate the old vault's keys: a different
/// `account` (UID) cannot resolve the previous account's entry.
pub fn get_credential_with_account(
    provider: &str,
    account: &str,
) -> Result<Option<String>, CredentialError> {
    validate_credential_key(provider)?;
    let entry = entry_for(provider, account)?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(CredentialError::Keychain(e.to_string())),
    }
}

/// Delete the stored key for `(provider, account)`. Idempotent.
pub fn delete_credential_with_account(
    provider: &str,
    account: &str,
) -> Result<(), CredentialError> {
    validate_credential_key(provider)?;
    let entry = entry_for(provider, account)?;
    match entry.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()), // Already gone — idempotent.
        Err(e) => Err(CredentialError::Keychain(e.to_string())),
    }
}

/// Report the [`ProviderStatus`] for `(provider, account)`.
///
/// The `masked_preview` is produced by [`mask_key`] — the raw key never leaves
/// this function.
pub fn get_provider_status_with_account(
    provider: &str,
    account: &str,
) -> Result<ProviderStatus, CredentialError> {
    match get_credential_with_account(provider, account)? {
        Some(secret) => Ok(ProviderStatus {
            configured: true,
            masked_preview: Some(mask_key(&secret)),
        }),
        None => Ok(ProviderStatus {
            configured: false,
            masked_preview: None,
        }),
    }
}

/// Report `(provider, status)` for every known provider under `account`.
pub fn list_status_with_account(
    account: &str,
) -> Result<Vec<(String, ProviderStatus)>, CredentialError> {
    let mut out = Vec::with_capacity(super::KNOWN_PROVIDERS.len());
    for &provider in super::KNOWN_PROVIDERS {
        let status = get_provider_status_with_account(provider, account)?;
        out.push((provider.to_string(), status));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Public wrappers — resolve the account from the live Firebase UID.
// These are what the IPC worker calls.
// ---------------------------------------------------------------------------

/// Store a raw API key for `provider` under the current Firebase UID.
///
/// Overwrites any existing key for the same `(provider, uid)`.
/// Errors with [`CredentialError::NotSignedIn`] when no UID is available and
/// [`CredentialError::UnknownProvider`] for an unrecognized provider slug.
pub fn set_credential(provider: &str, secret: &str) -> Result<(), CredentialError> {
    let account = current_account()?;
    set_credential_with_account(provider, &account, secret)
}

/// Retrieve the raw API key for `provider` under the current Firebase UID.
///
/// Returns `Ok(None)` when no key is stored for this `(provider, uid)`.
///
/// INTERNAL BACKEND USE ONLY — never surface the result to the UI; use
/// [`get_provider_status`] for any user-facing display.
pub fn get_credential(provider: &str) -> Result<Option<String>, CredentialError> {
    let account = current_account()?;
    get_credential_with_account(provider, &account)
}

/// Delete the stored key for `provider` under the current Firebase UID.
///
/// Idempotent — a missing entry is treated as success.
pub fn delete_credential(provider: &str) -> Result<(), CredentialError> {
    let account = current_account()?;
    delete_credential_with_account(provider, &account)
}

/// Report the [`ProviderStatus`] for `provider` under the current Firebase UID.
///
/// The returned `masked_preview` reveals only the trailing 4 characters.
pub fn get_provider_status(provider: &str) -> Result<ProviderStatus, CredentialError> {
    let account = current_account()?;
    get_provider_status_with_account(provider, &account)
}

/// Report [`ProviderStatus`] for every known provider under the current UID.
///
/// Errors with [`CredentialError::NotSignedIn`] if no UID is available.
pub fn list_status() -> Result<Vec<(String, ProviderStatus)>, CredentialError> {
    let account = current_account()?;
    list_status_with_account(&account)
}

// ---------------------------------------------------------------------------
// Connector wrappers — per-connector BYO keys (OAuth-DCR / API-key MCP servers).
//
// These resolve the `connector:<slug>` credential kind, then reuse the same
// `*_with_account` keychain cores as the LLM-provider wrappers. The secret lands
// at keychain service `com.orionagent.app.byok.connector:<slug>`, account = UID.
// Mirrors the provider wrappers (G1).
// ---------------------------------------------------------------------------

/// Store a connector's BYO key for `slug` under the current Firebase UID.
///
/// Overwrites any existing key. Errors with [`CredentialError::NotSignedIn`]
/// when no UID is available and [`CredentialError::InvalidConnectorSlug`] for a
/// malformed slug.
pub fn set_connector_credential(slug: &str, secret: &str) -> Result<(), CredentialError> {
    let key = connector_credential_key(slug)?;
    let account = current_account()?;
    set_credential_with_account(&key, &account, secret)
}

/// Retrieve a connector's BYO key for `slug` under the current Firebase UID.
///
/// Returns `Ok(None)` when no key is stored. INTERNAL BACKEND USE ONLY — never
/// surface the result to the UI; use [`get_connector_status`] for display.
pub fn get_connector_credential(slug: &str) -> Result<Option<String>, CredentialError> {
    let key = connector_credential_key(slug)?;
    let account = current_account()?;
    get_credential_with_account(&key, &account)
}

/// Delete a connector's stored key for `slug` under the current Firebase UID.
///
/// Idempotent — a missing entry is treated as success.
pub fn delete_connector_credential(slug: &str) -> Result<(), CredentialError> {
    let key = connector_credential_key(slug)?;
    let account = current_account()?;
    delete_credential_with_account(&key, &account)
}

/// Report the [`ProviderStatus`] (configured + masked preview) for a connector.
///
/// The returned `masked_preview` reveals only the trailing 4 characters.
pub fn get_connector_status(slug: &str) -> Result<ProviderStatus, CredentialError> {
    let key = connector_credential_key(slug)?;
    let account = current_account()?;
    get_provider_status_with_account(&key, &account)
}
