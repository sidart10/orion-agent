//! BYOK (Bring Your Own Key) credentials IPC commands.
//!
//! Phase 0 of the BYOK credentials work — the IPC layer that exposes
//! the `credentials::` storage module to the frontend.
//!
//! Six Tauri commands:
//!
//! * `credentials_set` — write a key to the keychain AND flip `credential_source`
//!   to `byok` for that provider (storing a key without flipping the source is
//!   the silent-inconsistency trap).
//! * `credentials_get_provider_status` — the command the UI uses. Returns
//!   `{configured, maskedPreview, credentialSource}` and NEVER the raw key.
//! * `credentials_list_status` — the batch form for the AI Accounts tab.
//! * `credentials_delete` — delete the keychain entry AND reset
//!   `credential_source` back to `orionCredits`.
//! * `credentials_verify` — a real authenticated HTTPS probe against the
//!   provider to confirm a key works.
//! * `credentials_get_audit_log` — read the recent credential-mutation history
//!   for the current user (Settings > AI Accounts > Activity subsection,
//!   VAL-032). Never returns key material.
//!
//! ## Security
//!
//! No command ever returns, logs, or `Debug`-prints raw key material. The
//! `secret` parameter is consumed, never echoed. `get_provider_status` returns
//! only a masked preview produced by `credentials::mask_key`.
//!
//! Two leak vectors are explicitly closed here:
//!
//! * The verify probe NEVER puts the key in a URL — every provider auths via an
//!   HTTP header. A key in the query string leaks through `reqwest::Error`
//!   Display (it appends ` for url (<full-url>)`), and from there into any
//!   returned/logged error string. See [`AuthStyle`].
//! * Every `reqwest::Error` formatted into a returned String calls
//!   `.without_url()` first, so even a future probe-table edit that reintroduced
//!   a URL-borne secret could not leak it through an error path.
//!
//! ## The misconfigured-BYOK error state (VAL-003)
//!
//! When `credentialSource == byok` but `configured == false`, the provider is
//! MISCONFIGURED — the user opted into BYOK but no key is stored. The UI must
//! surface this as an explicit error, NOT silently fall back to Orion Credits.
//! `credentials_get_provider_status` returns exactly the two fields the caller
//! needs to detect this; the detection itself lives on the consumer side.
//!
//! ## Credential changes cross a closed execution-birth barrier
//!
//! Every credential mutation snapshots and writes inside the serialized restart
//! transaction. Environment is immutable after host birth: no running sidecar
//! receives credential material through IPC hot-swap, and command success is
//! withheld until the replacement generation is ready. Failure restores the
//! prior key/source pair before a recovery generation is attempted.
//!
//! ## Credential audit log (VAL-032)
//!
//! Every `set` / `delete` / `verify` records one row in `credential_audit_log`
//! via [`credentials::log_credential_audit`]. The row carries the OUTCOME
//! (success/failure) of the mutation — for `verify`, success means the key
//! validated. Audit-write failures are best-effort: they are logged but never
//! mask the real result the user is waiting on. The read path
//! [`credentials_get_audit_log`] runs a 90-day prune before returning rows.

use crate::commands::auth::restart_for_credential_mutation_with_compensation_and_wait;
use crate::credentials::{self, AuditAction, AuditEntry, CredentialSource, ProviderStatus};
use crate::sidecar::config::{add_session_fallback, remove_session_fallback};
use crate::db::DbState;
use serde::Serialize;
use tauri::State;

#[derive(Clone)]
pub(crate) struct CredentialMutationSnapshot {
    secret: Option<String>,
    source: CredentialSource,
}

fn snapshot_credential_mutation(
    db_conn: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    provider: &str,
) -> Result<CredentialMutationSnapshot, String> {
    let secret = credentials::vault::get_credential(provider).map_err(|error| error.to_string())?;
    let source = {
        let conn = db_conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        credentials::source::get_credential_source(&conn, provider)
            .map_err(|error| error.to_string())?
    };
    Ok(CredentialMutationSnapshot { secret, source })
}

fn restore_credential_mutation(
    db_conn: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    provider: &str,
    snapshot: &CredentialMutationSnapshot,
) -> Result<(), String> {
    let secret_result = match snapshot.secret.as_deref() {
        Some(secret) => credentials::vault::set_credential(provider, secret),
        None => credentials::vault::delete_credential(provider),
    }
    .map_err(|error| error.to_string());
    let source_result = (|| -> Result<(), String> {
        let conn = db_conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        credentials::source::set_credential_source(&conn, provider, snapshot.source)
            .map_err(|error| error.to_string())
    })();
    match (secret_result, source_result) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(secret), Ok(())) => Err(format!("credential secret rollback failed: {secret}")),
        (Ok(()), Err(source)) => Err(format!("credential source rollback failed: {source}")),
        (Err(secret), Err(source)) => Err(format!(
            "credential secret rollback failed: {secret}; credential source rollback failed: {source}"
        )),
    }
}

/// Execute one persistent credential mutation inside the host restart lock.
///
/// The pre-state is captured inside the serialized closure, before the first
/// write. Any mutation, stop, start, or readiness failure restores that state
/// and rotates hosts again. Compensation failure leaves execution births
/// fenced and returns typed unavailable; it is never converted to success.
pub(crate) async fn execute_credential_mutation_with_compensation<F>(
    app: &tauri::AppHandle,
    db_conn: std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    provider: String,
    mutation: F,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
{
    let snapshot = std::sync::Arc::new(std::sync::Mutex::new(None));
    let mutation_snapshot = snapshot.clone();
    let compensation_snapshot = snapshot.clone();
    let mutation_db_conn = db_conn.clone();
    let compensation_db_conn = db_conn;
    let mutation_provider = provider.clone();
    let compensation_provider = provider;
    restart_for_credential_mutation_with_compensation_and_wait(
        app,
        move || {
            let prior = snapshot_credential_mutation(&mutation_db_conn, &mutation_provider)?;
            *mutation_snapshot
                .lock()
                .map_err(|_| "credential mutation snapshot lock poisoned".to_string())? =
                Some(prior);
            mutation()
        },
        move || {
            let prior = compensation_snapshot
                .lock()
                .map_err(|_| "credential mutation snapshot lock poisoned".to_string())?
                .take();
            match prior.as_ref() {
                Some(prior) => restore_credential_mutation(
                    &compensation_db_conn,
                    &compensation_provider,
                    prior,
                ),
                None => Ok(()),
            }
        },
    )
    .await
}

#[derive(Clone)]
struct ConnectorMutationSnapshot {
    secret: Option<String>,
    configured: bool,
}

fn snapshot_connector_mutation(
    db_conn: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    connector: &str,
) -> Result<ConnectorMutationSnapshot, String> {
    let secret = credentials::vault::get_connector_credential(connector)
        .map_err(|error| error.to_string())?;
    let configured = {
        let conn = db_conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        credentials::source::list_configured_connectors(&conn)
            .map_err(|error| error.to_string())?
            .iter()
            .any(|candidate| candidate == connector)
    };
    Ok(ConnectorMutationSnapshot { secret, configured })
}

fn restore_connector_mutation(
    db_conn: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    connector: &str,
    snapshot: &ConnectorMutationSnapshot,
) -> Result<(), String> {
    let secret_result = match snapshot.secret.as_deref() {
        Some(secret) => credentials::vault::set_connector_credential(connector, secret),
        None => credentials::vault::delete_connector_credential(connector),
    }
    .map_err(|error| error.to_string());
    let marker_result = (|| -> Result<(), String> {
        let conn = db_conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        credentials::source::set_connector_configured(&conn, connector, snapshot.configured)
            .map_err(|error| error.to_string())
    })();
    match (secret_result, marker_result) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(secret), Ok(())) => Err(format!("connector secret rollback failed: {secret}")),
        (Ok(()), Err(marker)) => Err(format!("connector marker rollback failed: {marker}")),
        (Err(secret), Err(marker)) => Err(format!(
            "connector secret rollback failed: {secret}; connector marker rollback failed: {marker}"
        )),
    }
}

async fn execute_connector_mutation_with_compensation<F>(
    app: &tauri::AppHandle,
    db_conn: std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    connector: String,
    mutation: F,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String> + Send + 'static,
{
    let snapshot = std::sync::Arc::new(std::sync::Mutex::new(None));
    let mutation_snapshot = snapshot.clone();
    let compensation_snapshot = snapshot.clone();
    let mutation_db_conn = db_conn.clone();
    let compensation_db_conn = db_conn;
    let mutation_connector = connector.clone();
    let compensation_connector = connector;
    restart_for_credential_mutation_with_compensation_and_wait(
        app,
        move || {
            let prior = snapshot_connector_mutation(&mutation_db_conn, &mutation_connector)?;
            *mutation_snapshot
                .lock()
                .map_err(|_| "connector mutation snapshot lock poisoned".to_string())? =
                Some(prior);
            mutation()
        },
        move || {
            let prior = compensation_snapshot
                .lock()
                .map_err(|_| "connector mutation snapshot lock poisoned".to_string())?
                .take();
            match prior.as_ref() {
                Some(prior) => restore_connector_mutation(
                    &compensation_db_conn,
                    &compensation_connector,
                    prior,
                ),
                None => Ok(()),
            }
        },
    )
    .await
}

// ---------------------------------------------------------------------------
// IPC output structs (all camelCase serde — AGENTS.md hard rule).
// ---------------------------------------------------------------------------

/// Combined status for a single provider, returned by
/// `credentials_get_provider_status` and `credentials_list_status`.
///
/// `credentialSource == byok && configured == false` means the provider is
/// MISCONFIGURED: the user chose BYOK but no key is stored. Consumers MUST
/// surface this as an explicit error state, never a silent fallback to credits.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatusView {
    /// The provider slug (e.g. `"anthropic"`).
    pub provider: String,
    /// Whether a BYOK key is stored in the keychain for the current vault.
    pub configured: bool,
    /// Masked preview (`"…aB3x"`) — `None` when not configured. Never the raw key.
    pub masked_preview: Option<String>,
    /// Whether this provider routes through Orion credits or the user's key.
    pub credential_source: CredentialSource,
}

impl ProviderStatusView {
    fn from_parts(provider: &str, status: ProviderStatus, source: CredentialSource) -> Self {
        ProviderStatusView {
            provider: provider.to_string(),
            configured: status.configured,
            masked_preview: status.masked_preview,
            credential_source: source,
        }
    }
}

/// Result of `credentials_verify` — a real authenticated probe outcome.
///
/// `valid == false` means the provider rejected the key (HTTP 401/403) or the
/// key shape was rejected before the call. A network/timeout failure is NOT a
/// `VerifyResult` — it surfaces as `Err(String)` so the UI shows "couldn't
/// verify" rather than "wrong key".
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VerifyResult {
    /// Whether the key was accepted by the provider.
    pub valid: bool,
    /// Human-readable detail (e.g. `"verified"`, `"invalid key (HTTP 401)"`).
    pub detail: String,
}

// ---------------------------------------------------------------------------
// Provider verify-probe table — one generic verifier, not one function per provider.
// ---------------------------------------------------------------------------

/// How a provider's auth header is shaped.
///
/// SECURITY: every variant carries the key in an HTTP **header** — never in the
/// URL. A key in the query string leaks into `reqwest::Error` Display output
/// (which appends ` for url (<full-url>)`), and from there into returned/logged
/// error strings. Headers are not part of error Display, so they are safe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthStyle {
    /// `Authorization: Bearer <key>`.
    Bearer,
    /// `x-api-key: <key>` + `anthropic-version: 2023-06-01` (Anthropic).
    AnthropicHeader,
    /// `x-goog-api-key: <key>` (Google Generative Language API).
    ///
    /// Google's API also accepts `?key=<key>`, but that would put the raw key
    /// in the URL query string — see the security note above. The header form
    /// is equivalent and leak-proof.
    GoogleHeader,
}

/// The HTTP header name Google's Generative Language API uses for key auth.
///
/// Google accepts the API key either as `?key=<key>` (URL query — leaky) or as
/// this header (leak-proof). Orion always uses the header.
pub const GOOGLE_API_KEY_HEADER: &str = "x-goog-api-key";

/// One provider's authenticated probe: the cheapest GET that returns 200 on a
/// valid key and 401/403 on a bad one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProbeEndpoint {
    /// Base URL of the probe. The key is NEVER appended to this URL — every
    /// `AuthStyle` carries the key in a header (see [`AuthStyle`]).
    pub url: &'static str,
    /// Auth header shape.
    pub auth: AuthStyle,
    /// When `true`, there is no verify endpoint — accept the key shape only.
    pub shape_only: bool,
}

/// Resolve a provider slug to its probe endpoint.
///
/// Returns `None` for an unknown provider. This table MUST stay complete for
/// every entry in [`credentials::KNOWN_PROVIDERS`] — every current provider has
/// a real authenticated models-list endpoint that returns 200 on a valid key.
pub fn probe_for(provider: &str) -> Option<ProbeEndpoint> {
    let p = |url, auth, shape_only| {
        Some(ProbeEndpoint {
            url,
            auth,
            shape_only,
        })
    };
    match provider {
        "anthropic" => p(
            "https://api.anthropic.com/v1/models",
            AuthStyle::AnthropicHeader,
            false,
        ),
        "openai" => p(
            "https://api.openai.com/v1/models",
            AuthStyle::Bearer,
            false,
        ),
        "google" => p(
            "https://generativelanguage.googleapis.com/v1beta/models",
            AuthStyle::GoogleHeader,
            false,
        ),
        "xai" => p("https://api.x.ai/v1/models", AuthStyle::Bearer, false),
        "openrouter" => p(
            "https://openrouter.ai/api/v1/key",
            AuthStyle::Bearer,
            false,
        ),
        "mistral" => p("https://api.mistral.ai/v1/models", AuthStyle::Bearer, false),
        "groq" => p(
            "https://api.groq.com/openai/v1/models",
            AuthStyle::Bearer,
            false,
        ),
        "deepseek" => p(
            "https://api.deepseek.com/v1/models",
            AuthStyle::Bearer,
            false,
        ),
        "cerebras" => p(
            "https://api.cerebras.ai/v1/models",
            AuthStyle::Bearer,
            false,
        ),
        _ => None,
    }
}

/// The `sk-ant-oat01-` prefix marks an Anthropic OAuth token — not an API key.
/// OAuth tokens are not supported for BYOK; reject them before any HTTP call.
pub const ANTHROPIC_OAUTH_PREFIX: &str = "sk-ant-oat01-";

// ---------------------------------------------------------------------------
// Audit-log helper (VAL-032).
// ---------------------------------------------------------------------------

/// Best-effort: write one `credential_audit_log` row for a credential mutation.
///
/// Audit logging is a side channel — a failure here must NEVER mask the real
/// outcome the caller is returning to the user. Any error is logged to stderr
/// and swallowed. `firebase_uid` is resolved from the auth Mutex (the same
/// source the keychain account key uses).
fn record_audit(db: &State<'_, DbState>, provider: &str, action: AuditAction, success: bool) {
    let uid = crate::commands::auth::get_firebase_uid();
    let conn = match db.conn.lock() {
        Ok(c) => c,
        Err(_) => {
            eprintln!("[credentials] audit log skipped — DB lock unavailable");
            return;
        }
    };
    if let Err(e) =
        credentials::log_credential_audit(&conn, uid.as_deref(), provider, action, success)
    {
        eprintln!("[credentials] audit log write failed (non-fatal): {}", e);
    }
}

/// One audit-log row for the Activity subsection (VAL-032).
///
/// camelCase serde. Carries NO key material and NO firebase UID — the read
/// path already scopes rows to the current user.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogEntryView {
    /// ISO-8601 UTC timestamp of the mutation.
    pub timestamp: String,
    /// Provider slug (e.g. `"anthropic"`).
    pub provider: String,
    /// One of `"set"` / `"delete"` / `"verify"`.
    pub action: String,
    /// The OUTCOME — for `verify`, `true` means the key validated.
    pub success: bool,
}

impl From<AuditEntry> for AuditLogEntryView {
    fn from(e: AuditEntry) -> Self {
        AuditLogEntryView {
            timestamp: e.timestamp,
            provider: e.provider,
            action: e.action,
            success: e.success,
        }
    }
}

// ---------------------------------------------------------------------------
// Tauri commands.
// ---------------------------------------------------------------------------

/// Store a raw API key for `provider` in the OS keychain.
///
/// On success ALSO flips `credential_source` to `byok` for that provider —
/// storing a key without flipping the source would leave the system in a
/// silently-inconsistent state (key present, still billing Orion credits).
///
/// ## Partial-failure consistency
///
/// The keychain and DB writes run inside the serialized host restart
/// transaction. The prior key/source pair is restored on any mutation,
/// teardown, startup, or readiness failure.
///
/// ## Cold restart on Anthropic changes (VAL-012)
///
/// Every provider mutation rotates all four trusted host roots. No success
/// audit or command ACK is emitted before the fresh generation is ready.
///
/// ## Audit (VAL-032)
///
/// Records one `set` row in `credential_audit_log` with `success` reflecting
/// whether both writes landed.
///
/// The `secret` parameter is consumed and never logged.
#[tauri::command]
pub async fn credentials_set(
    provider: String,
    secret: String,
    db: State<'_, DbState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    credentials::validate_provider(&provider).map_err(|e| e.to_string())?;
    let mutation_provider = provider.clone();
    let mutation_db_conn = db.conn.clone();
    let result = execute_credential_mutation_with_compensation(
        &app,
        db.conn.clone(),
        provider.clone(),
        move || {
            credentials::vault::set_credential(&mutation_provider, &secret)
                .map_err(|error| error.to_string())?;
            let conn = mutation_db_conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            credentials::source::set_credential_source(
                &conn,
                &mutation_provider,
                CredentialSource::Byok,
            )
            .map_err(|e| e.to_string())
        },
    )
    .await;
    if let Err(error) = result {
        record_audit(&db, &provider, AuditAction::Set, false);
        return Err(error);
    }
    record_audit(&db, &provider, AuditAction::Set, true);
    Ok(())
}

/// Report the combined BYOK status for one provider.
///
/// This is THE command the AI Accounts UI uses. It NEVER returns the raw key —
/// only a masked preview. The returned `credentialSource` + `configured` pair
/// lets the consumer detect the misconfigured-BYOK error state
/// (`credentialSource == byok && configured == false`).
#[tauri::command]
pub fn credentials_get_provider_status(
    provider: String,
    db: State<'_, DbState>,
) -> Result<ProviderStatusView, String> {
    credentials::validate_provider(&provider).map_err(|e| e.to_string())?;

    let status =
        credentials::vault::get_provider_status(&provider).map_err(|e| e.to_string())?;

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    let source = credentials::source::get_credential_source(&conn, &provider)
        .map_err(|e| e.to_string())?;

    Ok(ProviderStatusView::from_parts(&provider, status, source))
}

/// Report the combined BYOK status for every known provider.
///
/// The batch form of [`credentials_get_provider_status`] — used to render the
/// AI Accounts tab in one round-trip. Never returns raw key material.
#[tauri::command]
pub fn credentials_list_status(
    db: State<'_, DbState>,
) -> Result<Vec<ProviderStatusView>, String> {
    let statuses = credentials::vault::list_status().map_err(|e| e.to_string())?;

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut out = Vec::with_capacity(statuses.len());
    for (provider, status) in statuses {
        let source = credentials::source::get_credential_source(&conn, &provider)
            .map_err(|e| e.to_string())?;
        out.push(ProviderStatusView::from_parts(&provider, status, source));
    }
    Ok(out)
}

/// Delete the stored key for `provider` from the keychain.
///
/// Idempotent (a missing entry is success). On success ALSO resets
/// `credential_source` back to `orionCredits` — once the key is gone, falling
/// back to Orion credits is the correct and explicit behavior.
///
/// The delete/source-reset runs inside the same serialized transaction as the
/// four-host restart, with pre-state compensation on every failure.
///
/// ## Audit (VAL-032)
///
/// Records one `delete` row in `credential_audit_log`.
#[tauri::command]
pub async fn credentials_delete(
    provider: String,
    db: State<'_, DbState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    credentials::validate_provider(&provider).map_err(|e| e.to_string())?;
    let mutation_provider = provider.clone();
    let mutation_db_conn = db.conn.clone();
    let result = execute_credential_mutation_with_compensation(
        &app,
        db.conn.clone(),
        provider.clone(),
        move || {
            credentials::vault::delete_credential(&mutation_provider)
                .map_err(|error| error.to_string())?;
            let conn = mutation_db_conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            credentials::source::set_credential_source(
                &conn,
                &mutation_provider,
                CredentialSource::OrionCredits,
            )
            .map_err(|error| error.to_string())
        },
    )
    .await;
    if let Err(error) = result {
        record_audit(&db, &provider, AuditAction::Delete, false);
        return Err(error);
    }
    record_audit(&db, &provider, AuditAction::Delete, true);
    Ok(())
}

/// Verify a candidate API key with a real authenticated HTTPS probe.
///
/// Maps:
/// * HTTP 200 → `valid: true`.
/// * HTTP 401/403 → `valid: false, detail: "invalid key (HTTP <code>)"`.
/// * Network / timeout error → `Err(String)` — distinct from an invalid key so
///   the UI can show "couldn't verify" rather than "wrong key".
///
/// For `anthropic`, any secret with the `sk-ant-oat01-` prefix is rejected
/// BEFORE the HTTP call — OAuth tokens are not supported for BYOK.
///
/// ## Audit (VAL-032)
///
/// Records one `verify` row in `credential_audit_log`. `success` is whether
/// the key validated — a `valid: false` verdict OR an `Err` (couldn't reach
/// the provider) both record `success = false`.
///
/// The `secret` parameter is consumed and never logged.
#[tauri::command]
pub async fn credentials_verify(
    provider: String,
    secret: String,
    db: State<'_, DbState>,
) -> Result<VerifyResult, String> {
    credentials::validate_provider(&provider).map_err(|e| e.to_string())?;
    let outcome = verify_key(&provider, &secret).await;
    // Record the OUTCOME: a rejected key (valid:false) and a probe error both
    // count as success:false for the audit trail.
    let success = matches!(&outcome, Ok(r) if r.valid);
    record_audit(&db, &provider, AuditAction::Verify, success);
    outcome
}

/// Core verifier — extracted from the command body so it stays testable.
///
/// One generic implementation driven by [`probe_for`]; no per-provider code
/// duplication.
///
/// SECURITY: the key is only ever placed in an HTTP header (see [`AuthStyle`]),
/// never in the probe URL. Every `reqwest::Error` formatted into a returned
/// `Err(String)` is stripped of its URL via `.without_url()` first — defense in
/// depth so a future probe-table edit cannot reintroduce a URL-borne leak.
pub async fn verify_key(provider: &str, secret: &str) -> Result<VerifyResult, String> {
    // Anthropic OAuth tokens are not API keys — reject before any network call.
    if provider == "anthropic" && secret.starts_with(ANTHROPIC_OAUTH_PREFIX) {
        return Ok(VerifyResult {
            valid: false,
            detail: "OAuth tokens are not supported — paste an API key from \
                     console.anthropic.com"
                .to_string(),
        });
    }

    let probe = probe_for(provider)
        .ok_or_else(|| format!("no verify endpoint configured for provider: {provider}"))?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        // `.without_url()` keeps the error's Display URL-free. A client-build
        // error has no URL today, but stripping unconditionally keeps the
        // "no reqwest::Error reaches a String with its URL intact" invariant
        // a single, greppable rule.
        .map_err(|e| format!("failed to build HTTP client: {}", e.without_url()))?;

    // The key ALWAYS rides in a header — `probe.url` is used verbatim, the key
    // is never concatenated into the URL. See `AuthStyle` for why.
    let request = match probe.auth {
        AuthStyle::Bearer => client
            .get(probe.url)
            .header("Authorization", format!("Bearer {secret}")),
        AuthStyle::AnthropicHeader => client
            .get(probe.url)
            .header("x-api-key", secret)
            .header("anthropic-version", "2023-06-01"),
        AuthStyle::GoogleHeader => client
            .get(probe.url)
            .header(GOOGLE_API_KEY_HEADER, secret),
    };

    let response = request
        .send()
        .await
        // `.without_url()` strips the request URL from the error so its Display
        // can never carry a secret (relevant if a probe URL ever held one).
        .map_err(|e| format!("could not reach {provider}: {}", e.without_url()))?;

    let status = response.status();
    if status.is_success() {
        Ok(VerifyResult {
            valid: true,
            detail: "verified".to_string(),
        })
    } else if status == reqwest::StatusCode::UNAUTHORIZED
        || status == reqwest::StatusCode::FORBIDDEN
    {
        Ok(VerifyResult {
            valid: false,
            detail: format!("invalid key (HTTP {})", status.as_u16()),
        })
    } else {
        // A non-200, non-401/403 response (rate limit, 5xx, etc.) is not a
        // verdict on the key — surface as a "couldn't verify" error.
        Err(format!(
            "could not verify {provider}: provider returned HTTP {}",
            status.as_u16()
        ))
    }
}

/// Read the recent credential-mutation history for the current user (VAL-032).
///
/// Powers the Settings > AI Accounts > Activity subsection. Rows are scoped to
/// the current Firebase UID so one user never sees another's activity. The read
/// also runs a 90-day prune (`prune-on-read`) so stale rows are dropped without
/// a dedicated background timer.
///
/// `limit` caps the returned rows (default 50 when `None`). This table holds NO
/// key material — there is nothing secret to leak.
#[tauri::command]
pub fn credentials_get_audit_log(
    limit: Option<u32>,
    db: State<'_, DbState>,
) -> Result<Vec<AuditLogEntryView>, String> {
    let uid = crate::commands::auth::get_firebase_uid();
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Prune-on-read: drop rows older than the 90-day retention window. A prune
    // failure must not block the read — log and continue.
    match credentials::prune_old_entries(&conn) {
        Ok(n) if n > 0 => {
            eprintln!("[credentials] audit log: pruned {n} row(s) older than 90 days");
        }
        Ok(_) => {}
        Err(e) => eprintln!("[credentials] audit log prune failed (non-fatal): {}", e),
    }

    let rows = credentials::recent_entries(&conn, uid.as_deref(), limit.unwrap_or(50))
        .map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(AuditLogEntryView::from).collect())
}

/// VAL-031: Force `provider` to Orion Credits for the rest of this app session.
///
/// Called when the user clicks "use Orion Credits for now" on the BYOK
/// credential-failure banner. It does NOT delete the stored key or change the
/// DB `credential_source` — it only adds the provider to an in-memory,
/// process-lifetime set ([`add_session_fallback`]). The set clears on app
/// restart, restoring the user's BYOK choice — exactly "for the rest of this
/// session" semantics.
///
/// The credential-snapshot resolution (`resolve_credential_snapshot` in
/// `config.rs`) consults that set: a provider in it resolves as Orion Credits
/// even though its DB row still says `byok`.
///
/// The override crosses the same closed restart barrier as every other
/// credential lifecycle. No raw credential or replacement key is sent to a
/// running process.
///
/// This is a USER-initiated, explicit one-click action — never an automatic
/// fallback. The banner is the user-owned seam (AI-WITH-YOU gate).
#[tauri::command]
pub async fn credentials_session_fallback(
    provider: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    credentials::validate_provider(&provider).map_err(|e| e.to_string())?;
    let newly_added = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mutation_added = newly_added.clone();
    let compensation_added = newly_added.clone();
    let mutation_provider = provider.clone();
    let compensation_provider = provider.clone();
    restart_for_credential_mutation_with_compensation_and_wait(
        &app,
        move || {
            mutation_added.store(
                add_session_fallback(&mutation_provider),
                std::sync::atomic::Ordering::SeqCst,
            );
            Ok(())
        },
        move || {
            if compensation_added.load(std::sync::atomic::Ordering::SeqCst) {
                remove_session_fallback(&compensation_provider);
            }
            Ok(())
        },
    )
    .await?;
    let newly_added = newly_added.load(std::sync::atomic::Ordering::SeqCst);
    eprintln!(
        "[credentials] session-fallback: {provider} forced to Orion Credits for this session{}",
        if newly_added { "" } else { " (already set)" }
    );
    Ok(())
}

// ---------------------------------------------------------------------------
// Connector BYO-key commands (G1 — BYO connector-secret injection)
//
// MCP connectors (OAuth-DCR / BYO-API-key remotes + stdio servers) store a
// user-owned key in the OS keychain under `connector:<slug>` and have it
// forwarded to the sidecar as `ORION_CONNECTOR_<SLUG>` (see
// `sidecar::config::connector_env_var`). The sidecar's `mcp-loader.mjs` expands
// `${ORION_CONNECTOR_<SLUG>}` in the server's headers/env at connect time.
//
// Unlike LLM-provider BYOK there is no credits-vs-byok axis (a connector key
// always bills the user's own connector account) and no `ORION_PI_BYOK`-style
// billing-skip flag (no LLM-token path is metered). Env is frozen at spawn, so
// set/delete COLD-RESTART the sidecars (mirrors Anthropic VAL-012) — MCP
// servers reconnect on the next query. Hot-swap is a documented future
// optimization (G1 sub-Q5).
// ---------------------------------------------------------------------------

/// Status of a single connector's stored key.
///
/// No `credentialSource` field — a connector key has no Orion-credits axis.
/// camelCase serde (AGENTS.md IPC hard rule). Never carries raw key material.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorStatusView {
    /// The connector slug (e.g. `"notion"`).
    pub connector: String,
    /// Whether a key is stored in the keychain for the current vault.
    pub configured: bool,
    /// Masked preview (`"…aB3x"`) — `None` when not configured. Never the raw key.
    pub masked_preview: Option<String>,
}

/// Store a BYO key for an MCP connector in the OS keychain.
///
/// Mirrors [`credentials_set`]'s serialized snapshot/mutation/compensation
/// discipline. Records success only after the fresh host generation is ready.
#[tauri::command]
pub async fn connector_credentials_set(
    connector: String,
    secret: String,
    db: State<'_, DbState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    credentials::validate_connector_slug(&connector).map_err(|e| e.to_string())?;
    let audit_key = format!("connector:{connector}");
    let mutation_connector = connector.clone();
    let mutation_db_conn = db.conn.clone();
    let result = execute_connector_mutation_with_compensation(
        &app,
        db.conn.clone(),
        connector.clone(),
        move || {
            credentials::vault::set_connector_credential(&mutation_connector, &secret)
                .map_err(|error| error.to_string())?;
            let conn = mutation_db_conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            credentials::source::set_connector_configured(&conn, &mutation_connector, true)
                .map_err(|error| error.to_string())
        },
    )
    .await;
    if let Err(error) = result {
        record_audit(&db, &audit_key, AuditAction::Set, false);
        return Err(error);
    }
    record_audit(&db, &audit_key, AuditAction::Set, true);
    Ok(())
}

/// Delete a connector's stored key from the keychain.
///
/// Idempotent (a missing entry is success). Removes the configured-marker,
/// records a `delete` audit row under `connector:<slug>`, and cold-restarts the
/// sidecars so the now-removed `ORION_CONNECTOR_<SLUG>` is dropped on respawn.
#[tauri::command]
pub async fn connector_credentials_delete(
    connector: String,
    db: State<'_, DbState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    credentials::validate_connector_slug(&connector).map_err(|e| e.to_string())?;
    let audit_key = format!("connector:{connector}");
    let mutation_connector = connector.clone();
    let mutation_db_conn = db.conn.clone();
    let result = execute_connector_mutation_with_compensation(
        &app,
        db.conn.clone(),
        connector.clone(),
        move || {
            credentials::vault::delete_connector_credential(&mutation_connector)
                .map_err(|error| error.to_string())?;
            let conn = mutation_db_conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            credentials::source::set_connector_configured(&conn, &mutation_connector, false)
                .map_err(|error| error.to_string())
        },
    )
    .await;
    if let Err(error) = result {
        record_audit(&db, &audit_key, AuditAction::Delete, false);
        return Err(error);
    }
    record_audit(&db, &audit_key, AuditAction::Delete, true);
    Ok(())
}

/// Report the stored-key status for a single connector. Never returns the key.
#[tauri::command]
pub fn connector_credentials_get_status(
    connector: String,
) -> Result<ConnectorStatusView, String> {
    credentials::validate_connector_slug(&connector).map_err(|e| e.to_string())?;
    let status =
        credentials::vault::get_connector_status(&connector).map_err(|e| e.to_string())?;
    Ok(ConnectorStatusView {
        connector,
        configured: status.configured,
        masked_preview: status.masked_preview,
    })
}

/// Report the stored-key status for every configured connector (one round-trip
/// for the Studio "Set key" surface). Never returns raw key material.
#[tauri::command]
pub fn connector_credentials_list_status(
    db: State<'_, DbState>,
) -> Result<Vec<ConnectorStatusView>, String> {
    let slugs = {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        credentials::source::list_configured_connectors(&conn).map_err(|e| e.to_string())?
    };

    let mut out = Vec::with_capacity(slugs.len());
    for slug in slugs {
        let status =
            credentials::vault::get_connector_status(&slug).map_err(|e| e.to_string())?;
        out.push(ConnectorStatusView {
            connector: slug,
            configured: status.configured,
            masked_preview: status.masked_preview,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::KNOWN_PROVIDERS;

    #[test]
    fn probe_table_covers_every_known_provider() {
        for &provider in KNOWN_PROVIDERS {
            assert!(
                probe_for(provider).is_some(),
                "probe table missing entry for known provider: {provider}"
            );
        }
    }

    #[test]
    fn probe_for_rejects_unknown_provider() {
        assert!(probe_for("not-a-real-provider").is_none());
    }

    #[test]
    fn anthropic_uses_anthropic_header_style() {
        let probe = probe_for("anthropic").expect("anthropic must be in the table");
        assert_eq!(probe.auth, AuthStyle::AnthropicHeader);
        assert!(!probe.shape_only);
    }

    #[test]
    fn google_uses_google_header_style() {
        // VAL-001 security invariant: the Google probe must auth via a header,
        // never via a `?key=` URL query param (which leaks through error Display).
        let probe = probe_for("google").expect("google must be in the table");
        assert_eq!(probe.auth, AuthStyle::GoogleHeader);
    }

    #[test]
    fn google_probe_url_carries_no_key_placeholder() {
        // VAL-001: the probe URL must be clean — no `?key=`, no `{key}`-style
        // placeholder. The secret travels by the `x-goog-api-key` header only.
        let probe = probe_for("google").expect("google must be in the table");
        assert!(
            !probe.url.contains("key"),
            "google probe URL must not mention a key — it travels by header: {}",
            probe.url
        );
        assert!(
            !probe.url.contains('?'),
            "google probe URL must have no query string: {}",
            probe.url
        );
    }

    #[test]
    fn google_api_key_header_name_is_x_goog_api_key() {
        // VAL-001: the Google key rides in this exact header.
        assert_eq!(GOOGLE_API_KEY_HEADER, "x-goog-api-key");
    }

    #[test]
    fn no_probe_url_contains_a_key_query_param() {
        // VAL-001 defense in depth: no provider's probe URL may carry the key
        // in the URL. Every key travels by header — guard the whole table so a
        // future edit can't reintroduce a URL-borne secret.
        for &provider in KNOWN_PROVIDERS {
            if let Some(probe) = probe_for(provider) {
                assert!(
                    !probe.url.contains("?key=") && !probe.url.contains("{key}"),
                    "probe URL for {provider} must not embed the key: {}",
                    probe.url
                );
            }
        }
    }

    #[test]
    fn openai_compatible_providers_use_bearer() {
        for provider in ["openai", "groq", "deepseek", "cerebras", "mistral", "xai", "openrouter"] {
            let probe = probe_for(provider).expect("must be in table");
            assert_eq!(
                probe.auth,
                AuthStyle::Bearer,
                "{provider} should use Bearer auth"
            );
        }
    }

    #[tokio::test]
    async fn anthropic_oauth_token_rejected_before_http_call() {
        // sk-ant-oat01- prefixed secrets are OAuth tokens, not API keys.
        // This must return Ok(valid:false) WITHOUT making a network call.
        let result = verify_key("anthropic", "sk-ant-oat01-fake-token-value")
            .await
            .expect("OAuth reject is a verdict, not an error");
        assert!(!result.valid, "OAuth token must be rejected as invalid");
        assert!(
            result.detail.contains("OAuth"),
            "detail must explain the OAuth rejection: {}",
            result.detail
        );
    }

    #[test]
    fn provider_status_view_serde_is_camel_case() {
        let view = ProviderStatusView {
            provider: "anthropic".to_string(),
            configured: false,
            masked_preview: None,
            credential_source: CredentialSource::Byok,
        };
        let json = serde_json::to_string(&view).expect("serialize");
        assert!(json.contains("\"maskedPreview\""), "expected camelCase maskedPreview: {json}");
        assert!(json.contains("\"credentialSource\""), "expected camelCase credentialSource: {json}");
        assert!(!json.contains("masked_preview"), "snake_case leaked: {json}");
    }

    #[test]
    fn verify_result_serde_is_camel_case() {
        let r = VerifyResult {
            valid: true,
            detail: "verified".to_string(),
        };
        let json = serde_json::to_string(&r).expect("serialize");
        assert_eq!(json, r#"{"valid":true,"detail":"verified"}"#);
    }

    /// Misconfigured-BYOK detection (VAL-003): byok + not configured = error state.
    #[test]
    fn byok_with_missing_key_is_a_detectable_error_state() {
        let view = ProviderStatusView {
            provider: "openai".to_string(),
            configured: false,
            masked_preview: None,
            credential_source: CredentialSource::Byok,
        };
        let misconfigured =
            view.credential_source == CredentialSource::Byok && !view.configured;
        assert!(
            misconfigured,
            "byok source with no stored key must be detectable as misconfigured"
        );
    }

    /// All-cold-restart contract (Spec 0, PR #486): `credentials_set` /
    /// `credentials_delete` cold-restart the sidecars for EVERY known
    /// provider — the VAL-013 hot-swap path was deleted; Pi providers get
    /// credentials only at host birth. The command bodies gate the restart
    /// on `should_cold_restart` — assert that predicate's contract here so a
    /// regression in the gate is caught even without a Tauri runtime.
    #[test]
    fn cold_restart_gate_fires_for_all_known_providers() {
        use crate::commands::auth::should_cold_restart;
        for provider in KNOWN_PROVIDERS {
            assert!(
                should_cold_restart(provider),
                "credentials_set/delete for {provider} MUST cold-restart (all-cold-restart contract)"
            );
        }
    }

    /// VAL-032: the IPC-facing `AuditLogEntryView` serializes camelCase and
    /// carries no key material / no firebase UID.
    #[test]
    fn audit_log_entry_view_serde_is_camel_case_no_secrets() {
        let view = AuditLogEntryView {
            timestamp: "2026-05-19T12:00:00Z".to_string(),
            provider: "anthropic".to_string(),
            action: "verify".to_string(),
            success: false,
        };
        let json = serde_json::to_string(&view).expect("serialize");
        assert!(json.contains("\"timestamp\""));
        assert!(json.contains("\"provider\""));
        assert!(json.contains("\"action\""));
        assert!(json.contains("\"success\""));
        assert!(
            !json.contains("firebase") && !json.contains("uid"),
            "no UID may be echoed in the audit view: {json}"
        );
    }

    /// VAL-032: the `From<AuditEntry>` conversion is a faithful field copy.
    #[test]
    fn audit_log_entry_view_from_audit_entry_preserves_fields() {
        let entry = AuditEntry {
            timestamp: "2026-05-19T00:00:00Z".to_string(),
            provider: "google".to_string(),
            action: "set".to_string(),
            success: true,
        };
        let view: AuditLogEntryView = entry.into();
        assert_eq!(view.timestamp, "2026-05-19T00:00:00Z");
        assert_eq!(view.provider, "google");
        assert_eq!(view.action, "set");
        assert!(view.success);
    }
}
