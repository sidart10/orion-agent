//! Anthropic OAuth Commands
//!
//! Thin Tauri pass-throughs for the sidecar's Anthropic ("Claude Pro/Max")
//! OAuth flow. The sidecar drives pi-coding-agent's file-backed
//! `AuthStorage.login('anthropic', ...)` and emits `anthropicOAuth*` lifecycle
//! events. `anthropic_oauth_status` reads the shared Pi OAuth auth file
//! directly and never returns token material.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::sidecar::SidecarCommand;
use crate::state::AppState;
use crate::vault::paths::get_orion_home_from_env;

/// Mirrors `codex_oauth::CODEX_READY_TIMEOUT`; OAuth commands can be sent to a
/// freshly spawned `__system__` sidecar and must not race its boot.
const ANTHROPIC_READY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

async fn anthropic_sidecar_id(app_state: &AppState) -> String {
    app_state
        .sidecar_registry
        .get_idle_chat_sidecar_id()
        .await
        .unwrap_or_else(|| "__system__".to_string())
}

async fn forward_fire_and_forget(app_state: &AppState, cmd: SidecarCommand) -> Result<(), String> {
    let cid = anthropic_sidecar_id(app_state).await;
    app_state
        .sidecar_registry
        .get_or_spawn(&cid)
        .await
        .map_err(|e| format!("Failed to start Anthropic OAuth service: {}", e))?;
    if !app_state
        .sidecar_registry
        .await_ready(&cid, ANTHROPIC_READY_TIMEOUT)
        .await
    {
        return Err(
            "Anthropic OAuth service did not finish starting in time - please try again."
                .to_string(),
        );
    }
    app_state
        .sidecar_registry
        .send_command(&cid, cmd)
        .await
        .map_err(|e| format!("Failed to send Anthropic OAuth command: {}", e))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnthropicStatus {
    pub connected: bool,
    /// Access-token expiry as an epoch-milliseconds timestamp, when known.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub expires: Option<i64>,
}

#[tauri::command]
pub async fn anthropic_oauth_login(app_state: State<'_, AppState>) -> Result<(), String> {
    forward_fire_and_forget(&app_state, SidecarCommand::AnthropicOauthLogin).await
}

#[tauri::command]
pub async fn anthropic_oauth_cancel(app_state: State<'_, AppState>) -> Result<(), String> {
    forward_fire_and_forget(&app_state, SidecarCommand::AnthropicOauthCancel).await
}

#[tauri::command]
pub async fn anthropic_oauth_disconnect(app_state: State<'_, AppState>) -> Result<(), String> {
    let id = uuid::Uuid::new_v4().to_string();
    forward_fire_and_forget(
        &app_state,
        SidecarCommand::AnthropicOauthDisconnect { id: Some(id) },
    )
    .await
}

#[tauri::command]
pub async fn anthropic_oauth_status() -> Result<AnthropicStatus, String> {
    let disconnected = || AnthropicStatus {
        connected: false,
        expires: None,
    };

    // Historical path name: this is now the shared Pi OAuth auth file, not only
    // Codex. Keep in sync with `engine/pi-model-registry.mjs::getPiOAuthAuthPath`.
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

    let cred = root.get("anthropic");
    let is_oauth = cred.and_then(|c| c.get("type")).and_then(|v| v.as_str()) == Some("oauth");
    if !is_oauth {
        return Ok(disconnected());
    }

    let expires = cred.and_then(|c| c.get("expires")).and_then(|v| v.as_i64());

    Ok(AnthropicStatus {
        connected: true,
        expires,
    })
}
