//! MCP OAuth Commands
//!
//! Thin Tauri pass-throughs for the sidecar's process-scoped OAuth singleton.
//! See `docs/architecture/mcp-oauth-singleton-ownership.md` for the lifetime model.
//!
//! All four commands round-trip a request id through `send_command_with_response`
//! and decode the matching `mcpOAuth*` response variant. Server-scoped UI events
//! (`mcpOAuthSuccess`, `mcpOAuthError`, `mcpOAuthRedirect`) are handled by the
//! registry routing path and broadcast as Tauri events to all windows; this
//! module only owns request/response correlation.

use serde::{Deserialize, Serialize};
use tauri::State;

/// How long to wait for a freshly-spawned `__system__` sidecar to finish booting
/// (Node + Pi runtime host + OAuth singleton + agents reconcile, ~8–15s)
/// and emit its readiness signal BEFORE sending an OAuth/disconnect command. With
/// the P0-2 readiness handshake this replaces racing the cold boot against the
/// command deadline. A warm sidecar resolves this immediately.
const OAUTH_READY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// Backstop deadline for the OAuth round-trip itself once the sidecar is ready.
/// After P0-2 the boot is no longer inside this budget — this only needs to
/// cover the network DCR round-trip — but it stays generous as a safety net.
const OAUTH_FLOW_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);

use crate::sidecar::SidecarCommand;
use crate::state::AppState;
use crate::vault::paths::get_orion_home_from_state;
use crate::vault::ActiveVaultState;

pub(crate) async fn oauth_sidecar_id(app_state: &AppState) -> String {
    app_state
        .sidecar_registry
        .get_idle_chat_sidecar_id()
        .await
        .unwrap_or_else(|| "__system__".to_string())
}

/// True when SOME live sidecar can answer an OAuth status query without a
/// cold spawn: an idle chat sidecar, or an already-running `__system__` one.
async fn has_status_capable_sidecar(app_state: &AppState) -> bool {
    if app_state
        .sidecar_registry
        .get_idle_chat_sidecar_id()
        .await
        .is_some()
    {
        return true;
    }
    app_state
        .sidecar_registry
        .has_live_sidecar("__system__")
        .await
}

/// Rust port of `lib/mcp-oauth-eligibility.mjs::isOAuthEligible` — ground-truth
/// OAuth detection (strict semantics, explicit `oauth: false` opt-out wins).
/// Keep in sync with the sidecar helper.
fn is_oauth_eligible(def: &serde_json::Value) -> bool {
    if !def.is_object() {
        return false;
    }
    if def.get("oauth").and_then(|v| v.as_bool()) == Some(false) {
        return false;
    }
    if def.get("auth").and_then(|v| v.as_str()) == Some("oauth") {
        return true;
    }
    if def.get("oauth").and_then(|v| v.as_bool()) == Some(true) {
        return true;
    }
    if def
        .get("oauth")
        .and_then(|o| o.get("enabled"))
        .and_then(|v| v.as_bool())
        == Some(true)
    {
        return true;
    }
    false
}

/// Tokens-on-disk status snapshot computed entirely in Rust.
///
/// Fast-path degradation of the sidecar's `collectOAuthStatuses`
/// (engine/mcp-oauth/status-snapshot.mjs): when NO sidecar is alive, the
/// snapshot's other two sources (in-memory status overlay + pending-flow
/// registry) cannot hold state anyway, so the tokens-on-disk base IS the
/// complete truth. This avoids cold-spawning a full Node sidecar (~10-15s:
/// proxy-config fetch + ESM boot + agents reconcile) just to answer a
/// Studio/Settings status read — the 2026-06-12 "Tools page MCP rows appear
/// ~15s late" bug.
fn tokens_on_disk_statuses(vault_state: &ActiveVaultState) -> Vec<OAuthStatus> {
    let vault_root = get_orion_home_from_state(vault_state);
    let Ok(contents) = std::fs::read_to_string(vault_root.join(".mcp.json")) else {
        return Vec::new();
    };
    let Ok(root) = serde_json::from_str::<serde_json::Value>(&contents) else {
        return Vec::new();
    };
    let Some(servers) = root.get("mcpServers").and_then(|v| v.as_object()) else {
        return Vec::new();
    };

    let mut names: Vec<&String> = servers.keys().collect();
    names.sort();

    let mut out = Vec::new();
    for name in names {
        let def = &servers[name];
        if !is_oauth_eligible(def) {
            continue;
        }

        // P5.3 (G10) mirror: oauth-marked SSE entries are surfaced, not rewritten.
        let is_sse = def.get("transport").and_then(|v| v.as_str()) == Some("sse")
            || def.get("type").and_then(|v| v.as_str()) == Some("sse");
        if is_sse {
            out.push(OAuthStatus {
                server: name.clone(),
                status: "unsupported_transport".to_string(),
                last_error: Some(
                    "OAuth is marked on an SSE entry, but the SSE transport cannot use OAuth. \
                     Switch the server to HTTP (type: \"http\") or remove the auth marker."
                        .to_string(),
                ),
                expires_at: None,
            });
            continue;
        }

        // Tokens-on-disk base — mirrors status-snapshot.mjs source 1.
        let tokens_path = vault_root
            .join(".orion")
            .join("mcp-oauth")
            .join(name)
            .join("tokens.json");
        let mut status = "needs_auth".to_string();
        let mut expires_at: Option<String> = None;
        if let Ok(raw) = std::fs::read_to_string(&tokens_path) {
            if let Ok(tokens) = serde_json::from_str::<serde_json::Value>(&raw) {
                let has_token = ["access_token", "refresh_token"].iter().any(|k| {
                    tokens
                        .get(*k)
                        .and_then(|v| v.as_str())
                        .map(|s| !s.is_empty())
                        .unwrap_or(false)
                });
                if has_token {
                    status = "connected".to_string();
                    let expiry_ms = tokens
                        .get("expires_at")
                        .and_then(|v| v.as_f64())
                        .or_else(|| {
                            let expires_in = tokens.get("expires_in").and_then(|v| v.as_f64())?;
                            let obtained_at = tokens.get("obtained_at").and_then(|v| v.as_f64())?;
                            Some(obtained_at + expires_in * 1000.0)
                        });
                    if let Some(ms) = expiry_ms {
                        expires_at = chrono::DateTime::from_timestamp_millis(ms as i64)
                            .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
                    }
                }
            }
        }

        out.push(OAuthStatus {
            server: name.clone(),
            status,
            last_error: None,
            expires_at,
        });
    }
    out
}

/// Per-server OAuth status snapshot for the Settings UI. Field names use
/// camelCase per `docs/architecture/sdk-ipc-naming-convention.md`; Rust serde
/// rewrites snake_case fields to camelCase on the wire.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthStatus {
    pub server: String,
    /// One of: `connected | needs_auth | authenticating | unreachable | error | unknown`.
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub last_error: Option<String>,
    /// ISO-8601 expiry timestamp when the access token will expire (when known).
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub expires_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum McpOAuthResponse {
    McpOAuthFlowStarted {
        #[allow(dead_code)]
        id: String,
        #[allow(dead_code)]
        server: String,
        #[allow(dead_code)]
        status: String,
    },
    McpOAuthDisconnected {
        #[allow(dead_code)]
        id: String,
        #[allow(dead_code)]
        server: String,
    },
    McpOAuthStatusList {
        #[allow(dead_code)]
        id: String,
        statuses: Vec<OAuthStatus>,
    },
    McpOAuthStatus {
        #[allow(dead_code)]
        id: String,
        status: Option<OAuthStatus>,
    },
    McpOAuthError {
        #[allow(dead_code)]
        id: Option<String>,
        #[allow(dead_code)]
        server: Option<String>,
        code: String,
        message: String,
    },
}

#[tauri::command]
pub async fn start_oauth_flow(
    app_state: State<'_, AppState>,
    server_name: String,
) -> Result<String, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = oauth_sidecar_id(&app_state).await;

    // P0-2: ensure the OAuth sidecar exists and has finished booting (OAuth
    // singleton + stdin handler live) BEFORE sending the command. Spawning a
    // cold `__system__` sidecar returns its handle ~immediately — long before
    // its stdin reader is alive — so without this wait the command was lost to
    // an 8-15s cold-boot race against the deadline. The browser launch no longer
    // needs a sidecar window (P0-1 resolves the AppHandle globally), so a plain
    // spawn + readiness wait replaces the prior attach-window band-aid.
    app_state
        .sidecar_registry
        .get_or_spawn(&cid)
        .await
        .map_err(|e| format!("Failed to start OAuth flow: {}", e))?;
    if !app_state
        .sidecar_registry
        .await_ready(&cid, OAUTH_READY_TIMEOUT)
        .await
    {
        return Err(
            "OAuth service did not finish starting in time — please try again.".to_string(),
        );
    }

    let cmd = SidecarCommand::McpOauthStartFlow {
        id: rid.clone(),
        server_name,
    };
    let response = app_state
        .sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, OAUTH_FLOW_TIMEOUT)
        .await
        .map_err(|e| format!("Failed to start OAuth flow: {}", e))?;

    // Return the flow status verbatim ('started' | 'already_authorized' |
    // 'requires_registered_client') so the UI can react honestly — e.g. a
    // no-OAuth-challenge endpoint (Google's API-gated MCP) reports
    // 'requires_registered_client' instead of a false success.
    match serde_json::from_value::<McpOAuthResponse>(response).map_err(|e| e.to_string())? {
        McpOAuthResponse::McpOAuthFlowStarted { status, .. } => Ok(status),
        McpOAuthResponse::McpOAuthError { code, message, .. } => {
            Err(format!("OAuth start failed [{}]: {}", code, message))
        }
        other => Err(format!("Unexpected OAuth response: {:?}", other)),
    }
}

#[tauri::command]
pub async fn disconnect_mcp_oauth(
    app_state: State<'_, AppState>,
    server_name: String,
    revoke: Option<bool>,
) -> Result<(), String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = oauth_sidecar_id(&app_state).await;
    // P0-2: same cold-boot readiness wait as start_oauth_flow — a disconnect
    // routed to a freshly-spawned `__system__` sidecar must not race its boot.
    app_state
        .sidecar_registry
        .get_or_spawn(&cid)
        .await
        .map_err(|e| format!("Failed to disconnect OAuth: {}", e))?;
    if !app_state
        .sidecar_registry
        .await_ready(&cid, OAUTH_READY_TIMEOUT)
        .await
    {
        return Err("OAuth service did not finish starting in time — please try again.".to_string());
    }
    let cmd = SidecarCommand::McpOauthDisconnect {
        id: rid.clone(),
        server_name,
        // D7 RFC 7009: default to `true` so disconnects revoke remotely AND
        // clear locally unless the caller explicitly opts out.
        revoke: Some(revoke.unwrap_or(true)),
    };
    let response = app_state
        .sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, OAUTH_FLOW_TIMEOUT)
        .await
        .map_err(|e| format!("Failed to disconnect OAuth: {}", e))?;

    match serde_json::from_value::<McpOAuthResponse>(response).map_err(|e| e.to_string())? {
        McpOAuthResponse::McpOAuthDisconnected { .. } => Ok(()),
        McpOAuthResponse::McpOAuthError { code, message, .. } => {
            Err(format!("OAuth disconnect failed [{}]: {}", code, message))
        }
        other => Err(format!("Unexpected OAuth response: {:?}", other)),
    }
}

#[tauri::command]
pub async fn list_oauth_status(
    app_state: State<'_, AppState>,
    vault_state: State<'_, ActiveVaultState>,
) -> Result<Vec<OAuthStatus>, String> {
    // Fast path: no live sidecar → answer from tokens-on-disk in Rust instead
    // of cold-spawning a Node sidecar (~10-15s) for a status read. The
    // sidecar-only snapshot sources (overlay, pending flows) hold no state
    // when no sidecar is alive, so this degradation is semantically exact.
    if !has_status_capable_sidecar(&app_state).await {
        return Ok(tokens_on_disk_statuses(&vault_state));
    }

    let rid = uuid::Uuid::new_v4().to_string();
    let cid = oauth_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::McpOauthListStatus { id: rid.clone() };
    let response = app_state
        .sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(10))
        .await
        .map_err(|e| format!("Failed to list OAuth status: {}", e))?;

    match serde_json::from_value::<McpOAuthResponse>(response).map_err(|e| e.to_string())? {
        McpOAuthResponse::McpOAuthStatusList { statuses, .. } => Ok(statuses),
        McpOAuthResponse::McpOAuthError { code, message, .. } => {
            Err(format!("OAuth list_status failed [{}]: {}", code, message))
        }
        other => Err(format!("Unexpected OAuth response: {:?}", other)),
    }
}

#[tauri::command]
pub async fn get_oauth_status_for_server(
    app_state: State<'_, AppState>,
    vault_state: State<'_, ActiveVaultState>,
    server_name: String,
) -> Result<Option<OAuthStatus>, String> {
    // Same no-live-sidecar fast path as `list_oauth_status` (see above).
    if !has_status_capable_sidecar(&app_state).await {
        return Ok(tokens_on_disk_statuses(&vault_state)
            .into_iter()
            .find(|s| s.server == server_name));
    }

    let rid = uuid::Uuid::new_v4().to_string();
    let cid = oauth_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::McpOauthGetStatus {
        id: rid.clone(),
        server_name,
    };
    let response = app_state
        .sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(10))
        .await
        .map_err(|e| format!("Failed to get OAuth status: {}", e))?;

    match serde_json::from_value::<McpOAuthResponse>(response).map_err(|e| e.to_string())? {
        McpOAuthResponse::McpOAuthStatus { status, .. } => Ok(status),
        McpOAuthResponse::McpOAuthError { code, message, .. } => {
            Err(format!("OAuth get_status failed [{}]: {}", code, message))
        }
        other => Err(format!("Unexpected OAuth response: {:?}", other)),
    }
}
