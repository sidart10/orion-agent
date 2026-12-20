//! Bot Service Commands
//!
//! Tauri IPC commands for managing Telegram and Discord bot integrations.
//! Phase 1A: Bot Service Infrastructure

use crate::sidecar::bot_service::BotServiceManager;
use crate::vault::paths::get_orion_home_from_env;
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex;

struct BotTokenStoreSnapshot {
    path: PathBuf,
    contents: Option<Vec<u8>>,
}

fn bot_token_store_path() -> PathBuf {
    get_orion_home_from_env()
        .join(".orion")
        .join("bot-tokens.json")
}

fn snapshot_bot_token_store(path: &Path) -> Result<BotTokenStoreSnapshot, String> {
    let contents = match std::fs::read(path) {
        Ok(contents) => Some(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Failed to snapshot bot config: {error}")),
    };
    Ok(BotTokenStoreSnapshot {
        path: path.to_path_buf(),
        contents,
    })
}

fn atomic_write_bot_token_store(path: &Path, contents: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Bot config path has no parent directory".to_string())?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("Failed to create bot config directory: {error}"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("Failed to create temporary bot config: {error}"))?;
    temporary
        .write_all(contents)
        .map_err(|error| format!("Failed to write temporary bot config: {error}"))?;
    temporary
        .flush()
        .map_err(|error| format!("Failed to flush temporary bot config: {error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("Failed to atomically publish bot config: {error}"))?;
    Ok(())
}

fn write_bot_platform_config(
    snapshot: &BotTokenStoreSnapshot,
    platform: &str,
    token: Option<&str>,
    enabled: bool,
) -> Result<(), String> {
    let mut root = match snapshot.contents.as_deref() {
        None => serde_json::Map::new(),
        Some(contents) => serde_json::from_slice::<serde_json::Value>(contents)
            .map_err(|error| format!("Failed to parse bot config: {error}"))?
            .as_object()
            .cloned()
            .ok_or_else(|| "Failed to parse bot config: root must be an object".to_string())?,
    };

    let replacement = match token {
        Some(token) => serde_json::json!({ "token": token, "enabled": enabled }),
        None => match root.get(platform) {
            Some(existing) => {
                let mut existing = existing.as_object().cloned().ok_or_else(|| {
                    format!("Failed to parse bot config: {platform} must be an object")
                })?;
                existing.insert("enabled".to_string(), serde_json::Value::Bool(enabled));
                serde_json::Value::Object(existing)
            }
            None => return Ok(()),
        },
    };
    root.insert(platform.to_string(), replacement);
    let contents = serde_json::to_vec_pretty(&serde_json::Value::Object(root))
        .map_err(|error| format!("Failed to serialize bot config: {error}"))?;
    atomic_write_bot_token_store(&snapshot.path, &contents)
}

fn restore_bot_token_store(snapshot: BotTokenStoreSnapshot) -> Result<(), String> {
    match snapshot.contents {
        Some(contents) => atomic_write_bot_token_store(&snapshot.path, &contents),
        None => match std::fs::remove_file(&snapshot.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("Failed to remove restored bot config: {error}")),
        },
    }
}

/// Sanitized platform config returned to the frontend.
/// Exposes whether a token is set (boolean) but never the token value itself.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformConfig {
    has_token: bool,
    enabled: bool,
}

/// Response shape for bot_get_config
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BotConfigResponse {
    telegram: PlatformConfig,
    discord: PlatformConfig,
}

/// Get current bot configuration (token presence + enabled state per platform).
/// Reads directly from the token store JSON file on disk.
/// Never returns actual token values — only whether a token is set.
#[tauri::command]
pub async fn bot_get_config() -> Result<BotConfigResponse, String> {
    let vault_root = get_orion_home_from_env();
    let config_path = vault_root.join(".orion").join("bot-tokens.json");

    // If the config file doesn't exist yet, return defaults (no tokens, disabled)
    if !config_path.exists() {
        let response = BotConfigResponse {
            telegram: PlatformConfig {
                has_token: false,
                enabled: false,
            },
            discord: PlatformConfig {
                has_token: false,
                enabled: false,
            },
        };
        return Ok(response);
    }

    // Read and parse the JSON file
    let contents = std::fs::read_to_string(&config_path)
        .map_err(|e| format!("Failed to read bot config: {}", e))?;

    let raw: serde_json::Value = serde_json::from_str(&contents)
        .map_err(|e| format!("Failed to parse bot config: {}", e))?;

    // Extract platform configs — never bind token strings to variables (B2 security)
    let extract_platform = |platform: &str| -> PlatformConfig {
        let section = raw.get(platform);
        PlatformConfig {
            has_token: section
                .and_then(|t| t.get("token"))
                .and_then(|t| t.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false),
            enabled: section
                .and_then(|t| t.get("enabled"))
                .and_then(|e| e.as_bool())
                .unwrap_or(false),
        }
    };

    let response = BotConfigResponse {
        telegram: extract_platform("telegram"),
        discord: extract_platform("discord"),
    };

    Ok(response)
}

/// Get current bot service status
#[tauri::command]
pub async fn bot_get_status(
    bot: tauri::State<'_, Arc<Mutex<BotServiceManager>>>,
) -> Result<serde_json::Value, String> {
    let mgr = bot.lock().await;
    Ok(serde_json::json!({
        "running": mgr.is_running(),
    }))
}

/// Atomically rewrite bot-tokens.json for one platform inside the credential
/// restart transaction, which stops the registry, manager, cron and bot hosts,
/// applies the write, starts fresh hosts (the registry respawns lazily) and
/// restores the prior file if the transition fails before it commits.
#[tauri::command]
pub async fn bot_configure_platform(
    _bot: tauri::State<'_, Arc<Mutex<BotServiceManager>>>,
    app: tauri::AppHandle,
    platform: String,
    token: Option<String>,
    enabled: bool,
) -> Result<(), String> {
    if !matches!(platform.as_str(), "telegram" | "discord") {
        return Err("unsupported bot platform".to_string());
    }
    if token
        .as_ref()
        .is_some_and(|value| value.is_empty() || value.len() > 8192)
    {
        return Err("bot token must contain 1..=8192 bytes".to_string());
    }
    let snapshot = Arc::new(std::sync::Mutex::new(None));
    let mutation_snapshot = snapshot.clone();
    let compensation_snapshot = snapshot;
    crate::commands::auth::restart_for_credential_mutation_with_compensation_and_wait(
        &app,
        move || {
            let path = bot_token_store_path();
            let prior = snapshot_bot_token_store(&path)?;
            let mut snapshot = mutation_snapshot
                .lock()
                .map_err(|_| "Bot config snapshot lock poisoned".to_string())?;
            *snapshot = Some(prior);
            write_bot_platform_config(
                snapshot
                    .as_ref()
                    .expect("bot config snapshot was installed before mutation"),
                &platform,
                token.as_deref(),
                enabled,
            )
        },
        move || {
            let prior = compensation_snapshot
                .lock()
                .map_err(|_| "Bot config snapshot lock poisoned".to_string())?
                .take();
            match prior {
                Some(prior) => restore_bot_token_store(prior),
                None => Ok(()),
            }
        },
    )
    .await?;
    Ok(())
}

/// Confirm a pairing code entered by the user in Settings UI
#[tauri::command]
pub async fn bot_confirm_pairing(
    bot: tauri::State<'_, Arc<Mutex<BotServiceManager>>>,
    platform: String,
    pairing_code: String,
) -> Result<(), String> {
    let mgr = bot.lock().await;
    mgr.send_command(serde_json::json!({
        "type": "confirmPairing",
        "platform": platform,
        "pairingCode": pairing_code,
    }))
    .await
}

/// Revoke a paired user
#[tauri::command]
pub async fn bot_revoke_pairing(
    bot: tauri::State<'_, Arc<Mutex<BotServiceManager>>>,
    platform: String,
    pairing_id: String,
) -> Result<(), String> {
    let mgr = bot.lock().await;
    mgr.send_command(serde_json::json!({
        "type": "revokePairing",
        "platform": platform,
        "pairingId": pairing_id,
    }))
    .await
}

/// Trigger the bot service to emit current pairings via the "orion://bot/update" event.
/// This is a fire-and-trigger — actual pairing data arrives asynchronously via
/// Tauri events, not as the return value of this command. Callers should listen
/// to the "orion://bot/update" event for the response.
#[tauri::command]
pub async fn bot_get_pairings(
    bot: tauri::State<'_, Arc<Mutex<BotServiceManager>>>,
) -> Result<(), String> {
    let mgr = bot.lock().await;
    mgr.send_command(serde_json::json!({
        "type": "getPairings",
    }))
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bot_config_mutation_preserves_other_platform_and_unknown_fields() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("bot-tokens.json");
        let original = br#"{
  "telegram": { "token": "old", "enabled": false, "future": 7 },
  "discord": { "token": "keep", "enabled": true },
  "futureRoot": { "keep": true }
}"#;
        std::fs::write(&path, original).unwrap();
        let snapshot = snapshot_bot_token_store(&path).unwrap();

        write_bot_platform_config(&snapshot, "telegram", None, true).unwrap();

        let value: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(value["telegram"]["token"], "old");
        assert_eq!(value["telegram"]["enabled"], true);
        assert_eq!(value["telegram"]["future"], 7);
        assert_eq!(value["discord"]["token"], "keep");
        assert_eq!(value["futureRoot"]["keep"], true);
    }

    #[test]
    fn corrupt_bot_config_fails_closed_and_exact_snapshot_restores() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("bot-tokens.json");
        let corrupt = b"{ definitely not json";
        std::fs::write(&path, corrupt).unwrap();
        let snapshot = snapshot_bot_token_store(&path).unwrap();
        let error = write_bot_platform_config(&snapshot, "telegram", Some("secret"), true)
            .unwrap_err();
        assert!(error.contains("Failed to parse bot config"));
        assert_eq!(std::fs::read(&path).unwrap(), corrupt);

        std::fs::write(&path, b"replacement").unwrap();
        restore_bot_token_store(snapshot).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), corrupt);
    }

    #[test]
    fn absent_bot_store_is_removed_by_compensation() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("bot-tokens.json");
        let snapshot = snapshot_bot_token_store(&path).unwrap();
        write_bot_platform_config(&snapshot, "discord", Some("secret"), true).unwrap();
        assert!(path.exists());
        restore_bot_token_store(snapshot).unwrap();
        assert!(!path.exists());
    }
}
