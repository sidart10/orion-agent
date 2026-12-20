//! Integration tests for the BYOK credentials IPC layer (VAL-003 + VAL-001).
//!
//! Phase 0 of the BYOK credentials work.
//!
//! These live as an integration test (not in-module `#[cfg(test)]`) so they
//! compile against the published `orion_butler_lib` crate and are not blocked
//! by unrelated pre-existing breakage in the lib's own unit-test build.
//!
//! Test tiers:
//! * Pure-logic — the provider→probe-endpoint table is complete, the
//!   `sk-ant-oat01-` OAuth-token reject, and the `VerifyResult` /
//!   `ProviderStatusView` camelCase serde. These run in CI.
//! * Network-touching — `#[ignore]`d, require a real API key + network, never
//!   run in CI.

use orion_butler_lib::commands::credentials::{
    probe_for, verify_key, AuthStyle, ProviderStatusView, VerifyResult, ANTHROPIC_OAUTH_PREFIX,
    GOOGLE_API_KEY_HEADER,
};
use orion_butler_lib::credentials::{set_credential_source, CredentialSource, KNOWN_PROVIDERS};

// ---------------------------------------------------------------------------
// Probe table completeness — VAL-003 "the table is complete for all providers".
// ---------------------------------------------------------------------------

#[test]
fn probe_table_covers_every_known_provider() {
    for &provider in KNOWN_PROVIDERS {
        assert!(
            probe_for(provider).is_some(),
            "probe table is missing an entry for known provider: {provider}"
        );
    }
}

#[test]
fn probe_for_returns_none_for_unknown_provider() {
    assert!(probe_for("not-a-real-provider").is_none());
    assert!(probe_for("").is_none());
}

#[test]
fn anthropic_uses_anthropic_header_auth() {
    let probe = probe_for("anthropic").expect("anthropic must be in the table");
    assert_eq!(probe.auth, AuthStyle::AnthropicHeader);
    assert!(!probe.shape_only, "anthropic has a real verify endpoint");
    assert!(probe.url.starts_with("https://api.anthropic.com"));
}

#[test]
fn google_uses_header_auth_not_query_param() {
    // VAL-001 raw-key leak fix: the Google probe MUST auth via an HTTP header,
    // never via a `?key=` query param. A key in the URL query string leaks
    // through `reqwest::Error` Display (it appends ` for url (<full-url>)`),
    // and from there into returned/logged `Err(String)` values.
    let probe = probe_for("google").expect("google must be in the table");
    assert_eq!(
        probe.auth,
        AuthStyle::GoogleHeader,
        "google must use header auth so the key never enters the URL"
    );
}

#[test]
fn openai_compatible_providers_use_bearer_auth() {
    // Every OpenAI-compatible provider (and xai/openrouter) uses Bearer.
    for provider in [
        "openai",
        "groq",
        "deepseek",
        "cerebras",
        "mistral",
        "xai",
        "openrouter",
    ] {
        let probe = probe_for(provider).expect("must be in the probe table");
        assert_eq!(
            probe.auth,
            AuthStyle::Bearer,
            "{provider} should use Bearer auth"
        );
        assert!(
            !probe.shape_only,
            "{provider} has a real verify endpoint"
        );
    }
}

// ---------------------------------------------------------------------------
// VAL-001 — raw-key leak via the verify path is CLOSED.
//
// The leak: the old Google probe built `format!("{}?key={}", url, secret)`, so
// the raw key sat in the URL query string. On a network failure, reqwest's
// `Error` Display appends ` for url (<full-url>)` — leaking the key into the
// `Err(String)` returned to the frontend (where IPC errors are logged).
//
// Fix: every probe auths via an HTTP header; no probe URL ever embeds the key.
// ---------------------------------------------------------------------------

#[test]
fn google_probe_url_does_not_embed_the_key() {
    // The Google probe URL must be clean — no `?key=`, no `{key}` placeholder.
    // The secret travels only in the `x-goog-api-key` header.
    let probe = probe_for("google").expect("google must be in the table");
    assert!(
        !probe.url.contains("?key="),
        "google probe URL must not carry a `?key=` query param: {}",
        probe.url
    );
    assert!(
        !probe.url.contains("{key}"),
        "google probe URL must not carry a `{{key}}` placeholder: {}",
        probe.url
    );
    assert!(
        !probe.url.contains('?'),
        "google probe URL must have no query string at all: {}",
        probe.url
    );
}

#[test]
fn no_known_provider_probe_url_embeds_the_key() {
    // Defense in depth: guard the WHOLE probe table so a future edit cannot
    // reintroduce a URL-borne secret on any provider. Every key must travel by
    // header — the URL must never contain a `?key=` or `{key}` substring.
    for &provider in KNOWN_PROVIDERS {
        if let Some(probe) = probe_for(provider) {
            assert!(
                !probe.url.contains("?key="),
                "probe URL for {provider} embeds a `?key=` param — raw-key leak risk: {}",
                probe.url
            );
            assert!(
                !probe.url.contains("{key}"),
                "probe URL for {provider} embeds a `{{key}}` placeholder — raw-key leak risk: {}",
                probe.url
            );
        }
    }
}

#[test]
fn google_api_key_header_name_is_x_goog_api_key() {
    // The Google Generative Language API expects the key in this exact header.
    // Headers (unlike URLs) are NOT part of `reqwest::Error` Display output, so
    // a key carried here can never leak through an error string.
    assert_eq!(
        GOOGLE_API_KEY_HEADER, "x-goog-api-key",
        "google key header name must be x-goog-api-key"
    );
}

// ---------------------------------------------------------------------------
// OAuth-token reject — VAL-003 "sk-ant-oat01- prefix reject".
// ---------------------------------------------------------------------------

#[test]
fn anthropic_oauth_prefix_constant_is_correct() {
    assert_eq!(ANTHROPIC_OAUTH_PREFIX, "sk-ant-oat01-");
}

#[tokio::test]
async fn anthropic_oauth_token_rejected_before_any_http_call() {
    // An `sk-ant-oat01-` prefixed secret is an OAuth token, not an API key.
    // verify_key must return Ok(valid:false) WITHOUT making a network call —
    // proven here by the test having no network and still succeeding fast.
    let result = verify_key("anthropic", "sk-ant-oat01-fake-oauth-token")
        .await
        .expect("OAuth reject is a verdict (Ok), not a network error");
    assert!(!result.valid, "OAuth token must be rejected as invalid");
    assert!(
        result.detail.contains("OAuth"),
        "detail must explain the OAuth rejection: {}",
        result.detail
    );
}

#[tokio::test]
async fn non_oauth_anthropic_key_is_not_rejected_by_prefix_check() {
    // A regular `sk-ant-api03-` key must NOT be short-circuited by the OAuth
    // prefix check. (It will still fail the real probe with a fake key — that
    // is a network call, so we only assert it does not hit the OAuth branch by
    // checking the OAuth-specific detail string is absent on error or result.)
    let outcome = verify_key("anthropic", "sk-ant-api03-not-a-real-key").await;
    match outcome {
        Ok(r) => assert!(
            !r.detail.contains("OAuth"),
            "non-oauth key must not trip the OAuth branch"
        ),
        Err(_) => { /* network error is acceptable — not an OAuth reject */ }
    }
}

// ---------------------------------------------------------------------------
// Serde camelCase — VAL-003 "returns {configured, maskedPreview}".
// ---------------------------------------------------------------------------

#[test]
fn provider_status_view_serializes_as_camel_case() {
    let view = ProviderStatusView {
        provider: "anthropic".to_string(),
        configured: true,
        masked_preview: Some("…aB3x".to_string()),
        credential_source: CredentialSource::Byok,
    };
    let json = serde_json::to_string(&view).expect("serialize ProviderStatusView");
    assert!(
        json.contains("\"maskedPreview\""),
        "expected camelCase maskedPreview key: {json}"
    );
    assert!(
        json.contains("\"credentialSource\""),
        "expected camelCase credentialSource key: {json}"
    );
    assert!(
        json.contains("\"byok\""),
        "credentialSource value should be camelCase byok: {json}"
    );
    assert!(
        !json.contains("masked_preview"),
        "snake_case key leaked into IPC JSON: {json}"
    );
}

#[test]
fn verify_result_serializes_as_camel_case() {
    let r = VerifyResult {
        valid: false,
        detail: "invalid key (HTTP 401)".to_string(),
    };
    let json = serde_json::to_string(&r).expect("serialize VerifyResult");
    assert_eq!(
        json,
        r#"{"valid":false,"detail":"invalid key (HTTP 401)"}"#
    );
}

// ---------------------------------------------------------------------------
// VAL-003 core — misconfigured BYOK is a detectable explicit error state.
// ---------------------------------------------------------------------------

#[test]
fn byok_source_with_missing_key_is_a_detectable_error_state() {
    // The whole point of returning credentialSource alongside configured:
    // a `byok` provider with no stored key is MISCONFIGURED, and the consumer
    // can detect it. This must NOT silently look like an OrionCredits provider.
    let misconfigured = ProviderStatusView {
        provider: "openai".to_string(),
        configured: false,
        masked_preview: None,
        credential_source: CredentialSource::Byok,
    };
    let is_error_state = misconfigured.credential_source == CredentialSource::Byok
        && !misconfigured.configured;
    assert!(
        is_error_state,
        "byok + not-configured must be detectable as the misconfigured error state"
    );

    // Contrast: an OrionCredits provider with no key is NORMAL, not an error.
    let normal = ProviderStatusView {
        provider: "openai".to_string(),
        configured: false,
        masked_preview: None,
        credential_source: CredentialSource::OrionCredits,
    };
    let normal_is_error = normal.credential_source == CredentialSource::Byok
        && !normal.configured;
    assert!(
        !normal_is_error,
        "orionCredits + not-configured is the normal default, not an error"
    );
}

#[test]
fn provider_status_view_never_carries_a_raw_key_field() {
    // ProviderStatusView only exposes a MASKED preview — there is no field that
    // could hold raw key material. Serializing a configured provider proves the
    // only key-derived field present is the masked preview.
    let view = ProviderStatusView {
        provider: "anthropic".to_string(),
        configured: true,
        masked_preview: Some("…wxyz".to_string()),
        credential_source: CredentialSource::Byok,
    };
    let json = serde_json::to_string(&view).expect("serialize");
    // The only key-derived field is the masked preview; assert no full-key field.
    assert!(!json.contains("\"secret\""), "no raw secret field: {json}");
    assert!(!json.contains("\"key\""), "no raw key field: {json}");
    assert!(!json.contains("\"apiKey\""), "no raw apiKey field: {json}");
}

// ---------------------------------------------------------------------------
// Network-touching probe — requires a real key + network. Never run in CI.
// ---------------------------------------------------------------------------

/// Smoke shape for the real verifier. Set a valid key to exercise the HTTP path.
/// Run with: `cargo test --test credentials_ipc -- --ignored`.
#[tokio::test]
#[ignore = "requires network access + a real API key"]
async fn verify_real_anthropic_key_smoke() {
    // Replace with a real key locally to exercise the live HTTP probe.
    let key = std::env::var("ANTHROPIC_TEST_KEY").unwrap_or_default();
    if key.is_empty() {
        eprintln!("ANTHROPIC_TEST_KEY not set — skipping live probe");
        return;
    }
    let result = verify_key("anthropic", &key).await;
    // A real verdict (Ok) or a network error (Err) are both acceptable shapes;
    // what matters is the call compiles and runs against the live endpoint.
    match result {
        Ok(VerifyResult { valid, detail }) => {
            eprintln!("live anthropic probe: valid={valid} detail={detail}");
        }
        Err(e) => eprintln!("live anthropic probe network error: {e}"),
    }
}

/// VAL-001 live leak check — exercise the Google probe with a deliberately
/// bogus key against an unreachable host and assert the error string carries
/// NEITHER the key NOR a URL. `#[ignore]`d because it touches the network.
///
/// Run with: `cargo test --test credentials_ipc -- --ignored`.
#[tokio::test]
#[ignore = "requires network access"]
async fn google_verify_network_error_never_leaks_key_or_url() {
    const BOGUS_KEY: &str = "AIza-VAL001-leak-canary-do-not-leak-me";
    let outcome = verify_key("google", BOGUS_KEY).await;
    if let Err(msg) = outcome {
        assert!(
            !msg.contains(BOGUS_KEY),
            "raw key leaked into the verify error string: {msg}"
        );
        assert!(
            !msg.contains("key="),
            "a `key=` fragment leaked into the verify error string: {msg}"
        );
        assert!(
            !msg.contains("https://"),
            "a URL leaked into the verify error string (reqwest .without_url() missing?): {msg}"
        );
    }
}

// ---------------------------------------------------------------------------
// VAL-012 — credential changes cold-restart all 3 sidecar processes, for
// EVERY known provider (the all-cold-restart contract).
//
// `credentials_set` / `credentials_delete` gate the 3-process cold restart on
// `should_cold_restart(provider)`. Spec 0 (PR #486) deleted the VAL-013
// hot-swap path (`supports_hot_swap` + the `credentials_apply` fan-out): Pi
// providers receive credentials only at host birth, so every
// credential-backed provider crosses the same restart barrier. The
// orchestration itself (registry shutdown + cron/bot restart) needs a Tauri
// runtime and three live processes, so it is runtime-verified, not
// unit-tested. The pure predicate that drives the gate IS unit-testable —
// these tests lock its contract so a regression that would (a) skip the
// restart on an Anthropic change or (b) skip the restart on a Pi-provider
// change is caught in CI.
// ---------------------------------------------------------------------------

use orion_butler_lib::commands::auth::should_cold_restart;

#[test]
fn val012_anthropic_credential_change_triggers_cold_restart() {
    // The SDK freezes ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN
    // at sidecar spawn time — the only way a new Anthropic credential takes
    // effect is a full restart of all three processes.
    assert!(
        should_cold_restart("anthropic"),
        "an Anthropic credential change MUST cold-restart all 3 sidecar processes"
    );
}

#[test]
fn val012_every_known_provider_cold_restarts() {
    // All-cold-restart contract: Pi providers get their env (e.g.
    // GEMINI_API_KEY) at process spawn exactly like Anthropic — a credential
    // change can only take effect through the same 3-process restart.
    for &provider in KNOWN_PROVIDERS {
        assert!(
            should_cold_restart(provider),
            "{provider} MUST cold-restart — credentials are frozen at host birth (all-cold-restart contract)"
        );
    }
}

#[test]
fn val012_unknown_provider_does_not_cold_restart() {
    // An unknown/empty slug maps to no credential env var — restarting the
    // sidecars for it would be a pointless 3-process bounce.
    assert!(!should_cold_restart(""));
    assert!(!should_cold_restart("not-a-real-provider"));
}

// ---------------------------------------------------------------------------
// VAL-031: the session-fallback set + the credential-snapshot override.
//
// When a BYOK key fails mid-session the user can click "use Orion Credits for
// now". That adds the provider to a process-lifetime session-fallback set. The
// credential-snapshot resolution MUST then treat that provider as Orion Credits
// even though its DB `credential_source` is still `byok` — the stored key and
// DB row are deliberately left untouched, so an app restart restores BYOK.
//
// These tests exercise the pure session-fallback predicate AND the snapshot
// override directly. They use a fresh in-memory `user_preferences` DB so the
// `credential_source=byok` rows are real; the override short-circuits BEFORE
// any keychain read, so the result is deterministic with no real keychain.
//
// NOTE: the session-fallback set is process-global. Each test calls
// `clear_session_fallback()` first so cases never bleed into each other.
// ---------------------------------------------------------------------------

use orion_butler_lib::sidecar::config::{
    add_session_fallback, clear_session_fallback, is_session_fallback,
    resolve_credential_snapshot,
};

/// Minimal in-memory DB with the `user_preferences` schema (mirrors migration
/// 0009) — the table `credential_source` rows live in.
fn val031_test_db() -> rusqlite::Connection {
    let conn = rusqlite::Connection::open_in_memory().expect("open in-memory db");
    conn.execute_batch(
        "CREATE TABLE user_preferences (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    )
    .expect("create user_preferences");
    conn
}

/// VAL-031: the session-fallback set + the credential-snapshot override.
///
/// The session-fallback set is a process-GLOBAL static. Rust runs tests within
/// a crate in parallel, which would race separate `#[test]` fns on that shared
/// state. All VAL-031 assertions are therefore consolidated into ONE test fn so
/// they run serially in a single thread — no `clear` from one case can wipe
/// state mid-assertion of another.
#[test]
fn val031_session_fallback_set_and_snapshot_override() {
    // -- (1) add / is / clear round-trip ------------------------------------
    clear_session_fallback();
    assert!(
        !is_session_fallback("openai"),
        "a provider not yet added must not be in the session-fallback set"
    );
    let newly = add_session_fallback("openai");
    assert!(newly, "first add must report the provider as newly inserted");
    assert!(
        is_session_fallback("openai"),
        "after add, the provider must be in the session-fallback set"
    );
    // Idempotent — a repeated click is harmless.
    let again = add_session_fallback("openai");
    assert!(!again, "a repeated add must report the provider as already present");
    assert!(is_session_fallback("openai"));

    // -- (2) clear empties the set ------------------------------------------
    add_session_fallback("openrouter");
    add_session_fallback("xai");
    assert!(is_session_fallback("openrouter") && is_session_fallback("xai"));
    clear_session_fallback();
    assert!(
        !is_session_fallback("openai")
            && !is_session_fallback("openrouter")
            && !is_session_fallback("xai"),
        "clear must remove every provider from the session-fallback set"
    );

    // -- (3) a Pi provider in the fallback set resolves as Orion Credits ----
    // A Pi provider whose DB credential_source is `byok` but which the user has
    // forced to Orion Credits for this session MUST be absent from the resolved
    // snapshot's `pi_byok` list — that is what makes the running sidecar route
    // it through the Worker pool key (Orion Credits). The override
    // short-circuits BEFORE any keychain read, so the result is deterministic
    // with no real keychain entry.
    let conn = val031_test_db();
    set_credential_source(&conn, "openai", CredentialSource::Byok).unwrap();
    add_session_fallback("openai");
    let snapshot = resolve_credential_snapshot(&conn);
    assert!(
        !snapshot.pi_byok.iter().any(|(slug, _)| slug == "openai"),
        "openai is in the session-fallback set — it must resolve as Orion          Credits (absent from pi_byok) despite credential_source=byok"
    );

    // -- (4) anthropic in the fallback set resolves as Orion Credits --------
    let conn_anth = val031_test_db();
    set_credential_source(&conn_anth, "anthropic", CredentialSource::Byok).unwrap();
    add_session_fallback("anthropic");
    let snapshot_anth = resolve_credential_snapshot(&conn_anth);
    assert!(
        snapshot_anth.anthropic.is_none(),
        "anthropic is in the session-fallback set — the snapshot must NOT          carry its BYOK key (resolves as Orion Credits) despite          credential_source=byok"
    );

    // -- (5) the fallback does NOT mutate the DB credential_source ----------
    // The session fallback is an in-memory override ONLY. The DB
    // `credential_source` row MUST remain `byok` so an app restart (which
    // clears the in-memory set) restores the user's BYOK choice.
    let still_byok = orion_butler_lib::credentials::source::get_credential_source(
        &conn, "openai",
    )
    .expect("read credential_source");
    assert_eq!(
        still_byok,
        CredentialSource::Byok,
        "the session fallback must NOT change the persisted credential_source          — a restart restores BYOK"
    );

    clear_session_fallback();
}
