//! Codex OAuth Commands (VAL-003)
//!
//! Thin Tauri pass-throughs for the sidecar's Codex ("Sign in with ChatGPT")
//! OAuth flow. Mirrors the MCP-OAuth model (`commands/mcp_oauth.rs`):
//!
//! * `codex_oauth_login` / `codex_oauth_cancel` / `codex_oauth_disconnect`
//!   forward to the sidecar's `engine/codex-oauth.mjs` (which drives
//!   pi-coding-agent's file-backed `AuthStorage.login('openai-codex', ...)`).
//!   These are FIRE-AND-FORGET: the sidecar drives the entire UI through the
//!   `codexOAuth*` events, which `registry/routing.rs` opens (browser) or
//!   broadcasts to all windows as `orion://codexOAuth/*`.
//! * `codex_oauth_status` reads the token file DIRECTLY in Rust to avoid a
//!   sidecar round-trip (the credential lives at
//!   `{vault}/.orion/codex-oauth/auth.json`).
//!
//! NEVER log or return the access/refresh tokens — `codex_oauth_status` returns
//! only `{ connected, expires? }`.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::sidecar::SidecarCommand;
use crate::state::AppState;
use crate::vault::paths::get_orion_home_from_env;

/// JWT auth-namespace claim under which OpenAI tags the ChatGPT entitlement.
/// Mirrors `OPENAI_AUTH_NAMESPACE` in `engine/codex-cli-import.mjs`.
const OPENAI_AUTH_NAMESPACE: &str = "https://api.openai.com/auth";

/// How long to wait for a freshly-spawned `__system__` sidecar to finish booting
/// before forwarding a Codex OAuth command. Mirrors `mcp_oauth::OAUTH_READY_TIMEOUT`.
const CODEX_READY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// The conversation id whose sidecar handles Codex OAuth: an idle chat sidecar
/// if one is alive, else the dedicated window-less `__system__` sidecar.
async fn codex_sidecar_id(app_state: &AppState) -> String {
    app_state
        .sidecar_registry
        .get_idle_chat_sidecar_id()
        .await
        .unwrap_or_else(|| "__system__".to_string())
}

/// Ensure the Codex OAuth sidecar exists and has finished booting, then forward
/// a fire-and-forget command. Mirrors the cold-boot readiness wait in
/// `mcp_oauth::start_oauth_flow` so the command is never lost to a boot race.
async fn forward_fire_and_forget(
    app_state: &AppState,
    cmd: SidecarCommand,
) -> Result<(), String> {
    let cid = codex_sidecar_id(app_state).await;
    app_state
        .sidecar_registry
        .get_or_spawn(&cid)
        .await
        .map_err(|e| format!("Failed to start Codex OAuth service: {}", e))?;
    if !app_state
        .sidecar_registry
        .await_ready(&cid, CODEX_READY_TIMEOUT)
        .await
    {
        return Err(
            "Codex OAuth service did not finish starting in time — please try again.".to_string(),
        );
    }
    app_state
        .sidecar_registry
        .send_command(&cid, cmd)
        .await
        .map_err(|e| format!("Failed to send Codex OAuth command: {}", e))
}

/// On-disk Codex OAuth status. Field names use camelCase per
/// `docs/architecture/sdk-ipc-naming-convention.md`. NEVER carries the token.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexStatus {
    pub connected: bool,
    /// Access-token expiry as an epoch-milliseconds timestamp, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub expires: Option<i64>,
    /// ChatGPT entitlement plan decoded from the access-token JWT
    /// (`chatgpt_plan_type`, lowercased — e.g. `"plus"`, `"prolite"`). This is
    /// the visibility that distinguishes the unthrottled Plus wallet from the
    /// throttled prolite tier. `None` when undecodable or absent.
    #[serde(rename = "planType", skip_serializing_if = "Option::is_none", default)]
    pub plan_type: Option<String>,
    /// Which wallet backs the active token: `"codex-cli"` when the official
    /// Codex CLI credential file exists on disk, else `"in-app"` (Orion's own
    /// login). `None` when not connected.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub source: Option<String>,
}

/// Start the interactive Codex ("Sign in with ChatGPT") OAuth login.
///
/// FIRE-AND-FORGET: the sidecar runs the (up-to-5-min) PKCE flow in the
/// background and drives the UI through `orion://codexOAuth/*` events. The
/// browser is opened by the Rust routing handler on `codexOAuthLaunchBrowser`.
#[tauri::command]
pub async fn codex_oauth_login(app_state: State<'_, AppState>) -> Result<(), String> {
    forward_fire_and_forget(&app_state, SidecarCommand::CodexOauthLogin).await
}

/// Cancel an in-flight Codex OAuth login. Fire-and-forget.
#[tauri::command]
pub async fn codex_oauth_cancel(app_state: State<'_, AppState>) -> Result<(), String> {
    forward_fire_and_forget(&app_state, SidecarCommand::CodexOauthCancel).await
}

/// Disconnect Codex. The sidecar deletes the token file AND resets its cached
/// Pi model registry, then emits `codexOAuthDisconnected { id, removed }` (or
/// `codexOAuthError`), which `registry/routing.rs` broadcasts to all windows.
/// Fire-and-forget — the UI reacts to the broadcast event.
#[tauri::command]
pub async fn codex_oauth_disconnect(app_state: State<'_, AppState>) -> Result<(), String> {
    let id = uuid::Uuid::new_v4().to_string();
    forward_fire_and_forget(&app_state, SidecarCommand::CodexOauthDisconnect { id: Some(id) }).await
}

/// Decode the lowercased `chatgpt_plan_type` entitlement claim from an access
/// token JWT. A JWT is `header.payload.signature`; the payload is a base64url
/// (unpadded) JSON object. The entitlement lives at
/// `payload["https://api.openai.com/auth"].chatgpt_plan_type` (e.g. `"plus"`,
/// `"prolite"`). Fail-safe to `None` on any error — never panics, never leaks
/// the token. Mirrors `decodeJwtClaims` in `engine/codex-cli-import.mjs`.
fn decode_plan_type(jwt: &str) -> Option<String> {
    let payload_segment = jwt.split('.').nth(1)?;
    // JWT base64url is unpadded; URL_SAFE_NO_PAD handles the canonical form.
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_segment)
        .ok()?;
    let claims: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let plan = claims
        .get(OPENAI_AUTH_NAMESPACE)
        .and_then(|ns| ns.get("chatgpt_plan_type"))
        .and_then(|v| v.as_str())?;
    Some(plan.to_lowercase())
}

/// True when the official Codex CLI credential file exists on disk. The CLI
/// stores auth at `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`). When
/// present, the active token came from the user's `codex login` (the full-Plus
/// path) rather than Orion's in-app sign-in.
fn codex_cli_auth_present() -> bool {
    let home = match std::env::var("CODEX_HOME") {
        Ok(v) if !v.trim().is_empty() => std::path::PathBuf::from(v.trim()),
        _ => match dirs::home_dir() {
            Some(h) => h.join(".codex"),
            None => return false,
        },
    };
    home.join("auth.json").exists()
}

/// Read the Codex OAuth status directly from the on-disk credential — avoids a
/// sidecar round-trip. The credential lives at
/// `{vault}/.orion/codex-oauth/auth.json` as
/// `{ "openai-codex": { "type": "oauth", "access", "refresh", "expires" } }`.
/// Returns `{ connected, expires?, planType?, source? }` — never the token.
///
/// `planType` is decoded from the stored access-token JWT entitlement claim and
/// `source` reports whether the active wallet is the official Codex CLI login
/// or Orion's in-app login — the visibility that distinguishes the unthrottled
/// Plus wallet from the throttled prolite tier.
#[tauri::command]
pub async fn codex_oauth_status() -> Result<CodexStatus, String> {
    let disconnected = || CodexStatus {
        connected: false,
        expires: None,
        plan_type: None,
        source: None,
    };

    let auth_path = get_orion_home_from_env()
        .join(".orion")
        .join("codex-oauth")
        .join("auth.json");

    let Ok(raw) = std::fs::read_to_string(&auth_path) else {
        return Ok(disconnected());
    };
    let Ok(root) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Ok(disconnected());
    };

    let cred = root.get("openai-codex");
    let is_oauth = cred
        .and_then(|c| c.get("type"))
        .and_then(|v| v.as_str())
        == Some("oauth");
    if !is_oauth {
        return Ok(disconnected());
    }

    let expires = cred
        .and_then(|c| c.get("expires"))
        .and_then(|v| v.as_i64());

    // Decode the entitlement plan from the access token JWT — fail-safe to None.
    // The token is only passed to the pure local decoder; never logged/returned.
    let plan_type = cred
        .and_then(|c| c.get("access"))
        .and_then(|v| v.as_str())
        .and_then(decode_plan_type);

    // Source: the official Codex CLI file shadows the in-app login when present.
    let source = Some(if codex_cli_auth_present() {
        "codex-cli".to_string()
    } else {
        "in-app".to_string()
    });

    Ok(CodexStatus {
        connected: true,
        expires,
        plan_type,
        source,
    })
}
