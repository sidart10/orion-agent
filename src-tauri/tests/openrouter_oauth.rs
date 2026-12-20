//! Unit tests for the OpenRouter PKCE OAuth pure logic (VAL-023).
//!
//! Phase 2 of the BYOK credentials work.
//!
//! These live as an integration test (not in-module `#[cfg(test)]`) so they
//! compile against the published `orion_butler_lib` crate and are not blocked
//! by unrelated pre-existing breakage in the lib's own unit-test build — the
//! same arrangement `tests/credentials_ipc.rs` uses.
//!
//! Tested here: the PURE logic only — `code_verifier`/`code_challenge`
//! generation, the S256 challenge against the RFC 7636 known-answer vector,
//! the callback-URL `code` extraction, and the auth-URL construction. The full
//! browser round-trip (listener bind → browser open → callback → exchange) is
//! runtime-only and is exercised by the manual test described in the worker
//! report's `remaining` field.

use orion_butler_lib::commands::openrouter_oauth::{
    build_auth_url, code_challenge_s256, extract_code_from_request_line, generate_code_verifier,
};

// ---------------------------------------------------------------------------
// PKCE code_verifier generation — RFC 7636 §4.1.
// ---------------------------------------------------------------------------

#[test]
fn code_verifier_length_is_in_rfc_7636_range() {
    // RFC 7636 §4.1: the verifier MUST be 43–128 characters. 32 random bytes
    // base64url-no-pad encode to exactly 43 characters.
    let verifier = generate_code_verifier();
    assert!(
        verifier.len() >= 43 && verifier.len() <= 128,
        "code_verifier length {} is outside the RFC 7636 43–128 range",
        verifier.len()
    );
}

#[test]
fn code_verifier_uses_only_unreserved_charset() {
    // RFC 7636 §4.1: the verifier may contain only `[A-Za-z0-9-._~]`. base64url
    // (no padding) produces only `[A-Za-z0-9-_]`, a strict subset.
    let verifier = generate_code_verifier();
    for c in verifier.chars() {
        assert!(
            c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' || c == '~',
            "code_verifier contains a non-unreserved character: {c:?}"
        );
    }
}

#[test]
fn code_verifier_is_random_each_call() {
    // A fixed verifier would defeat PKCE entirely.
    let a = generate_code_verifier();
    let b = generate_code_verifier();
    assert_ne!(a, b, "two generated verifiers must differ");
}

// ---------------------------------------------------------------------------
// S256 code_challenge — verified against the RFC 7636 Appendix B vector.
// ---------------------------------------------------------------------------

#[test]
fn code_challenge_matches_rfc_7636_known_answer_vector() {
    // RFC 7636 Appendix B: BASE64URL(SHA256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
    //                       == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    let challenge = code_challenge_s256(verifier);
    assert_eq!(
        challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        "S256 challenge must match the RFC 7636 Appendix B known-answer vector"
    );
}

#[test]
fn code_challenge_is_base64url_no_padding() {
    // A SHA256 digest is 32 bytes → base64url-no-pad is exactly 43 chars, no `=`.
    let challenge = code_challenge_s256(&generate_code_verifier());
    assert_eq!(challenge.len(), 43, "S256 challenge must be 43 base64url chars");
    assert!(!challenge.contains('='), "S256 challenge must have no `=` padding");
    assert!(!challenge.contains('+') && !challenge.contains('/'),
        "S256 challenge must be base64URL (no `+`/`/`), not standard base64");
}

#[test]
fn code_challenge_is_deterministic() {
    // The same verifier must always derive the same challenge — the server
    // re-derives it at exchange time.
    let verifier = generate_code_verifier();
    assert_eq!(code_challenge_s256(&verifier), code_challenge_s256(&verifier));
}

// ---------------------------------------------------------------------------
// Callback `code` extraction from a raw HTTP request line.
// ---------------------------------------------------------------------------

#[test]
fn extracts_code_from_plain_request_line() {
    let code = extract_code_from_request_line("GET /?code=abc123 HTTP/1.1");
    assert_eq!(code.as_deref(), Some("abc123"));
}

#[test]
fn extracts_code_when_other_query_params_present() {
    let code =
        extract_code_from_request_line("GET /?state=xyz&code=the-real-code&foo=bar HTTP/1.1");
    assert_eq!(code.as_deref(), Some("the-real-code"));
}

#[test]
fn extracts_and_percent_decodes_code() {
    // OpenRouter codes are URL-safe, but a defensive decode must not corrupt
    // a code that happens to contain a percent-encoded byte.
    let code = extract_code_from_request_line("GET /?code=a%2Bb HTTP/1.1");
    assert_eq!(code.as_deref(), Some("a+b"));
}

#[test]
fn extract_code_returns_none_for_favicon_request() {
    // Browsers fetch /favicon.ico before/after the callback — no `code` param.
    assert_eq!(extract_code_from_request_line("GET /favicon.ico HTTP/1.1"), None);
}

#[test]
fn extract_code_returns_none_for_root_request_without_query() {
    assert_eq!(extract_code_from_request_line("GET / HTTP/1.1"), None);
}

#[test]
fn extract_code_returns_none_for_empty_code_value() {
    assert_eq!(extract_code_from_request_line("GET /?code= HTTP/1.1"), None);
}

#[test]
fn extract_code_returns_none_for_malformed_line() {
    assert_eq!(extract_code_from_request_line(""), None);
    assert_eq!(extract_code_from_request_line("garbage"), None);
}

#[test]
fn extract_code_returns_none_when_other_params_but_no_code() {
    assert_eq!(
        extract_code_from_request_line("GET /?state=xyz&error=denied HTTP/1.1"),
        None
    );
}

// ---------------------------------------------------------------------------
// Auth-URL construction.
// ---------------------------------------------------------------------------

#[test]
fn auth_url_targets_openrouter_auth_endpoint() {
    let url = build_auth_url("http://127.0.0.1:54321", "CHALLENGE");
    assert!(
        url.starts_with("https://openrouter.ai/auth?"),
        "auth URL must point at openrouter.ai/auth, got: {url}"
    );
}

#[test]
fn auth_url_uses_s256_challenge_method() {
    let url = build_auth_url("http://127.0.0.1:54321", "CHALLENGE");
    assert!(
        url.contains("code_challenge_method=S256"),
        "auth URL must declare the S256 challenge method, got: {url}"
    );
}

#[test]
fn auth_url_percent_encodes_the_loopback_callback() {
    // The callback_url is `http://127.0.0.1:PORT` — the `://` and `:` MUST be
    // percent-encoded so OpenRouter parses the query value correctly.
    let url = build_auth_url("http://127.0.0.1:54321", "CHALLENGE");
    assert!(
        url.contains("callback_url=http%3A%2F%2F127.0.0.1%3A54321"),
        "callback_url must be percent-encoded, got: {url}"
    );
}

#[test]
fn auth_url_carries_the_code_challenge() {
    let url = build_auth_url("http://127.0.0.1:54321", "abc-CHALLENGE-xyz");
    assert!(
        url.contains("code_challenge=abc-CHALLENGE-xyz"),
        "auth URL must carry the code_challenge, got: {url}"
    );
}

#[test]
fn auth_url_end_to_end_uses_a_real_generated_challenge() {
    // Integration of the pure pieces: a generated verifier → S256 challenge →
    // a well-formed auth URL with a loopback callback.
    let verifier = generate_code_verifier();
    let challenge = code_challenge_s256(&verifier);
    let url = build_auth_url("http://127.0.0.1:8080", &challenge);
    assert!(url.starts_with("https://openrouter.ai/auth?"));
    assert!(url.contains(&format!("code_challenge={challenge}")));
    assert!(url.contains("code_challenge_method=S256"));
    assert!(url.contains("callback_url=http%3A%2F%2F127.0.0.1%3A8080"));
}
