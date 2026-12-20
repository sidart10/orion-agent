//! OpenRouter PKCE OAuth sign-in (VAL-023).
//!
//! Phase 2 of the BYOK credentials work. The AI Accounts OpenRouter
//! card has two entry modes: "Paste API key" (plain `credentials_set`) and
//! "Sign in via OpenRouter" — this module.
//!
//! ## The flow
//!
//! 1. Generate a PKCE `code_verifier` (43–128 char base64url string) and
//!    `code_challenge = BASE64URL(SHA256(code_verifier))`.
//! 2. Bind a one-shot loopback HTTP listener on `http://127.0.0.1:<free-port>`.
//! 3. Open the user's browser (Tauri shell — never `open`/`xdg-open`) to
//!    `https://openrouter.ai/auth?callback_url=<urlenc loopback>&code_challenge=
//!    <challenge>&code_challenge_method=S256`.
//! 4. OpenRouter redirects the browser to `http://127.0.0.1:<port>/?code=<code>`.
//!    The listener captures `code`, serves a "you can close this tab" page, and
//!    shuts down. A ~5-minute timeout prevents a leaked listener.
//! 5. Exchange: `POST https://openrouter.ai/api/v1/auth/keys` with JSON body
//!    `{ "code", "code_verifier", "code_challenge_method": "S256" }`. The
//!    response is `{ "key": "sk-or-v1-..." }`.
//! 6. Store the key via the SAME path `credentials_set` uses
//!    (`vault::set_credential` + `source::set_credential_source(Byok)`) inside
//!    the serialized host lifecycle; compensate to the prior state on failure.
//!
//! ## Security
//!
//! * The `code_verifier` lives only in this function's stack — never written to
//!   disk, never logged.
//! * The returned `sk-or-v1-…` key, the authorization code, and the verifier
//!   are NEVER logged. Only the bound port and "callback received" are logged.
//! * The browser is launched via `tauri-plugin-opener` per
//!   `docs/architecture/mcp-oauth-singleton-ownership.md` rule 8 — the sidecar
//!   never spawns a browser process.

use crate::commands::credentials::execute_credential_mutation_with_compensation;
use crate::credentials::{self, mask_key, CredentialSource};
use crate::db::DbState;
use base64::Engine;
use rand::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::State;
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// The OpenRouter provider slug — fixed; this command is OpenRouter-only.
const OPENROUTER_PROVIDER: &str = "openrouter";

/// OpenRouter's hosted PKCE authorization page.
const OPENROUTER_AUTH_URL: &str = "https://openrouter.ai/auth";

/// OpenRouter's PKCE code → key exchange endpoint.
const OPENROUTER_KEY_EXCHANGE_URL: &str = "https://openrouter.ai/api/v1/auth/keys";

/// How long to wait for the browser callback before failing closed. A
/// never-completed flow must not leave the loopback listener bound forever.
const CALLBACK_TIMEOUT: Duration = Duration::from_secs(300);

/// Result of [`credentials_openrouter_oauth`] — camelCase serde (IPC hard rule).
///
/// Never carries the raw key — only a masked preview, the same shape the AI
/// Accounts card already renders for a pasted key.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenRouterOAuthResult {
    /// Always `true` on the `Ok` path — a failure is `Err(String)`.
    pub success: bool,
    /// Masked preview (`"…aB3x"`) of the stored key. Never the raw key.
    pub masked_preview: String,
}

// ---------------------------------------------------------------------------
// Pure PKCE logic — unit-tested in tests/openrouter_oauth.rs.
// ---------------------------------------------------------------------------

/// Generate a PKCE `code_verifier`: 32 random bytes base64url-encoded
/// (no padding) → 43 chars, well within the RFC 7636 43–128 range, and every
/// character is in the unreserved `[A-Za-z0-9-._~]` set produced by base64url.
pub fn generate_code_verifier() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// Derive the S256 PKCE `code_challenge` from a `code_verifier`:
/// `BASE64URL(SHA256(ASCII(code_verifier)))`, no padding.
pub fn code_challenge_s256(code_verifier: &str) -> String {
    let digest = Sha256::digest(code_verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

/// Build the OpenRouter authorization URL for a given loopback callback +
/// S256 challenge. The `callback_url` is percent-encoded as a query value.
pub fn build_auth_url(callback_url: &str, code_challenge: &str) -> String {
    format!(
        "{OPENROUTER_AUTH_URL}?callback_url={}&code_challenge={}&code_challenge_method=S256",
        urlencoding::encode(callback_url),
        urlencoding::encode(code_challenge),
    )
}

/// Extract the `code` query parameter from a raw HTTP request line of the form
/// `GET /?code=abc123&... HTTP/1.1`.
///
/// Returns `None` when the line is malformed or carries no `code` param. Any
/// percent-encoding in the value is decoded.
pub fn extract_code_from_request_line(request_line: &str) -> Option<String> {
    // `GET /path?query HTTP/1.1` → middle token is the request target.
    let target = request_line.split_whitespace().nth(1)?;
    let query = target.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some(value) = pair.strip_prefix("code=") {
            // Stop at a possible fragment, then percent-decode.
            let raw = value.split('#').next().unwrap_or(value);
            let decoded = urlencoding::decode(raw).ok()?.into_owned();
            if decoded.is_empty() {
                return None;
            }
            return Some(decoded);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Loopback listener.
// ---------------------------------------------------------------------------

/// The minimal HTML the listener serves back to the browser after capturing the
/// authorization code, so the user sees a clean "done" state.
const CALLBACK_HTML: &str = "<!doctype html><html><head><meta charset=\"utf-8\">\
<title>OpenRouter connected</title></head>\
<body style=\"font-family:system-ui;text-align:center;padding-top:4rem;color:#1A1A1A\">\
<h2>OpenRouter connected</h2>\
<p>You can close this tab and return to Orion.</p></body></html>";

/// Accept exactly one callback on an already-bound listener and return the
/// authorization `code`. Fails closed on the 5-minute timeout so a
/// never-completed flow cannot leak the listener.
///
/// Browsers may fetch `/favicon.ico` and similar before the real callback —
/// non-`code` requests get a `204` and the loop keeps waiting.
async fn accept_one_callback(listener: TcpListener) -> Result<String, String> {
    let accept = async {
        loop {
            let (mut stream, _) = listener
                .accept()
                .await
                .map_err(|e| format!("callback listener accept failed: {e}"))?;

            // Read just enough to see the request line. The browser sends the
            // request line first; 4 KiB is ample for `GET /?code=… HTTP/1.1`.
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).await.unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..n]);
            let request_line = request.lines().next().unwrap_or("");

            match extract_code_from_request_line(request_line) {
                Some(code) => {
                    println!("[openrouter-oauth] callback received");
                    let body = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\
                         Content-Length: {}\r\nConnection: close\r\n\r\n{}",
                        CALLBACK_HTML.len(),
                        CALLBACK_HTML,
                    );
                    let _ = stream.write_all(body.as_bytes()).await;
                    let _ = stream.flush().await;
                    return Ok::<String, String>(code);
                }
                None => {
                    let body = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(body.as_bytes()).await;
                    let _ = stream.flush().await;
                }
            }
        }
    };

    match tokio::time::timeout(CALLBACK_TIMEOUT, accept).await {
        Ok(result) => result,
        Err(_) => Err(
            "timed out waiting for OpenRouter authorization — \
             the sign-in window was not completed"
                .to_string(),
        ),
    }
    // `listener` drops here — the loopback socket is released either way.
}

// ---------------------------------------------------------------------------
// Token exchange.
// ---------------------------------------------------------------------------

/// The exchange-endpoint response. Only `key` is needed; other fields ignored.
#[derive(serde::Deserialize)]
struct KeyExchangeResponse {
    key: String,
}

/// Exchange the authorization `code` + PKCE `code_verifier` for an
/// `sk-or-v1-…` key. The key and code are never logged.
async fn exchange_code_for_key(code: &str, code_verifier: &str) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("failed to build HTTP client: {}", e.without_url()))?;

    let response = client
        .post(OPENROUTER_KEY_EXCHANGE_URL)
        .json(&serde_json::json!({
            "code": code,
            "code_verifier": code_verifier,
            "code_challenge_method": "S256",
        }))
        .send()
        .await
        .map_err(|e| format!("could not reach OpenRouter: {}", e.without_url()))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "OpenRouter rejected the authorization (HTTP {})",
            status.as_u16()
        ));
    }

    let parsed: KeyExchangeResponse = response
        .json()
        .await
        .map_err(|e| format!("could not parse the OpenRouter response: {}", e.without_url()))?;

    if parsed.key.trim().is_empty() {
        return Err("OpenRouter returned an empty key".to_string());
    }
    Ok(parsed.key)
}

// ---------------------------------------------------------------------------
// Tauri command.
// ---------------------------------------------------------------------------

/// Run the OpenRouter PKCE OAuth flow start-to-finish and store the resulting
/// key as a standard BYOK credential for the `openrouter` provider (VAL-023).
///
/// The UI calls this single command and awaits: it generates PKCE state, binds
/// a loopback listener, opens the browser via Tauri shell, waits for the
/// callback (5-min timeout), exchanges the code, stores the key the SAME way
/// `credentials_set` does, fires the Pi hot-swap, and returns a masked preview.
///
/// The `code_verifier` lives only on this stack — never disk, never log. The
/// returned key is never logged.
#[tauri::command]
pub async fn credentials_openrouter_oauth(
    db: State<'_, DbState>,
    app: tauri::AppHandle,
) -> Result<OpenRouterOAuthResult, String> {
    // 1. PKCE state.
    let code_verifier = generate_code_verifier();
    let code_challenge = code_challenge_s256(&code_verifier);

    // 2. Bind the one-shot loopback listener BEFORE opening the browser — the
    //    OS-chosen port must be known so it can ride in the auth callback_url.
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("could not start the local callback listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("could not read the callback listener address: {e}"))?
        .port();
    let loopback_url = format!("http://127.0.0.1:{port}");
    println!("[openrouter-oauth] callback listener bound on port {port}");

    // 3. Open the browser (Tauri opener — never spawn `open`/`xdg-open`).
    let auth_url = build_auth_url(&loopback_url, &code_challenge);
    app.opener()
        .open_url(&auth_url, None::<&str>)
        .map_err(|e| format!("could not open the browser for OpenRouter sign-in: {e}"))?;

    // 4. Accept exactly one callback (5-min timeout — fail closed).
    let code = accept_one_callback(listener).await?;

    // 5. Exchange the code for the sk-or-v1-… key.
    let key = exchange_code_for_key(&code, &code_verifier).await?;

    // 6. Persist key + source inside the serialized host lifecycle. The helper
    // snapshots and restores any prior OpenRouter state if mutation or fresh
    // generation readiness fails.
    let mutation_db_conn = db.conn.clone();
    let mutation_key = key.clone();
    execute_credential_mutation_with_compensation(
        &app,
        db.conn.clone(),
        OPENROUTER_PROVIDER.to_string(),
        move || {
            credentials::vault::set_credential(OPENROUTER_PROVIDER, &mutation_key)
                .map_err(|error| error.to_string())?;
            let conn = mutation_db_conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            credentials::source::set_credential_source(
                &conn,
                OPENROUTER_PROVIDER,
                CredentialSource::Byok,
            )
            .map_err(|error| error.to_string())
        },
    )
    .await?;

    let masked = mask_key(&key);
    Ok(OpenRouterOAuthResult {
        success: true,
        masked_preview: masked,
    })
}
