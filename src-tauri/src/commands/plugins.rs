//! Plugin Management Commands
//!
//! Exposes plugin install/uninstall/update/verify/toggle to the frontend.
//! Routes through sidecar via IPC.

use serde::Deserialize;
use tauri::State;

use crate::sidecar::SidecarCommand;
use crate::state::AppState;

async fn plugin_sidecar_id(app_state: &AppState) -> String {
    app_state.sidecar_registry.get_idle_chat_sidecar_id().await
        .unwrap_or_else(|| "__system__".to_string())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PluginResultResponse {
    #[serde(rename = "type")] #[allow(dead_code)] event_type: String,
    #[allow(dead_code)] id: String,
    #[serde(default)] plugin: Option<serde_json::Value>,
    #[serde(default)] plugins: Option<serde_json::Value>,
    #[serde(default)] sync_error: Option<String>,
    #[serde(default)] #[allow(dead_code)] success: Option<bool>,
    #[serde(default)] integrity: Option<serde_json::Value>,
    #[serde(default)] error: Option<String>,
}

/// A CLI tool a plugin declares as a dependency (P2). Parsed off the plugin entry
/// the sidecar returns. Mirrors `CliDependencySchema` in `plugins/schemas.mjs`.
#[derive(Debug, Deserialize)]
struct CliDependency {
    source: String,
    #[serde(rename = "ref")] dep_ref: String,
    #[allow(dead_code)] #[serde(default, rename = "versionPolicy")] version_policy: Option<String>,
}

/// Install a plugin's declared `cliDependencies` after the plugin itself is
/// registered (P2). P2 installs `source:'catalog'` deps ONLY — those flow through
/// the curated `install_tool` primitive (OSV gate + `--ignore-scripts` + pin),
/// tagged with the owning plugin for reference-counted revocation. `npm`/`github`/
/// `pip` sources are accepted in the manifest but DEFERRED (logged, never silently
/// dropped) until the P4 marketplace vetting/signing model exists.
///
/// A failed CLI-dep install is NON-FATAL — the plugin stays installed and the
/// result is surfaced (AI-WITH-YOU honesty) via the returned array, which the
/// caller attaches to the plugin entry as `cliDependencyResults`.
async fn install_plugin_cli_deps(
    app: &tauri::AppHandle,
    plugin: &serde_json::Value,
) -> serde_json::Value {
    let name = plugin.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let deps: Vec<CliDependency> = plugin
        .get("cliDependencies")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();

    let mut results = Vec::new();
    for dep in deps {
        if dep.source != "catalog" {
            eprintln!(
                "[plugins] cliDependency '{}' (source={}) deferred — P2 installs catalog-source only (P4 vetting required for arbitrary sources)",
                dep.dep_ref, dep.source
            );
            results.push(serde_json::json!({
                "ref": dep.dep_ref,
                "source": dep.source,
                "status": "deferred",
                "reason": "non-catalog source requires P4 marketplace vetting",
            }));
            continue;
        }
        match crate::commands::cli_tools::install_tool_inner(app.clone(), dep.dep_ref.clone(), Some(name)).await {
            Ok(tool) => results.push(serde_json::json!({
                "ref": dep.dep_ref,
                "source": "catalog",
                "status": "installed",
                "version": tool.version,
            })),
            Err(e) => {
                eprintln!("[plugins] cliDependency '{}' install failed (non-fatal): {}", dep.dep_ref, e);
                results.push(serde_json::json!({
                    "ref": dep.dep_ref,
                    "source": "catalog",
                    "status": "failed",
                    "error": e,
                }));
            }
        }
    }
    serde_json::Value::Array(results)
}

/// Attach the CLI-dependency install outcomes to the returned plugin entry so the
/// UI can surface what was installed / failed / deferred.
fn attach_cli_results(mut plugin: serde_json::Value, results: serde_json::Value) -> serde_json::Value {
    if let serde_json::Value::Object(ref mut map) = plugin {
        map.insert("cliDependencyResults".to_string(), results);
    }
    plugin
}

#[tauri::command]
pub async fn plugin_install_local(
    app: tauri::AppHandle, app_state: State<'_, AppState>, source_path: String, scope: Option<String>,
    allow_unverified_source: Option<bool>,
) -> Result<serde_json::Value, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginInstall { id: rid.clone(), source_path, scope, allow_unverified_source };
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(60)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("Plugin install failed: {}", e)); }
            let plugin = r.plugin.ok_or_else(|| "No plugin data returned".to_string())?;
            // P2: install the plugin's declared CLI dependencies (catalog-source only).
            let cli_results = install_plugin_cli_deps(&app, &plugin).await;
            Ok(attach_cli_results(plugin, cli_results))
        }
        Err(e) => Err(format!("Failed to install plugin: {}", e)),
    }
}

#[tauri::command]
pub async fn plugin_install_github(
    app: tauri::AppHandle, app_state: State<'_, AppState>, repo: String, git_ref: Option<String>, scope: Option<String>,
    allow_unverified_source: Option<bool>,
) -> Result<serde_json::Value, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginInstallGithub { id: rid.clone(), repo, git_ref, scope, allow_unverified_source };
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(120)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("GitHub install failed: {}", e)); }
            let plugin = r.plugin.ok_or_else(|| "No plugin data returned".to_string())?;
            // P2: install the plugin's declared CLI dependencies (catalog-source only).
            let cli_results = install_plugin_cli_deps(&app, &plugin).await;
            Ok(attach_cli_results(plugin, cli_results))
        }
        Err(e) => Err(format!("Failed to install from GitHub: {}", e)),
    }
}

#[tauri::command]
pub async fn plugin_install_marketplace(
    app: tauri::AppHandle, app_state: State<'_, AppState>, marketplace: String, plugin_dir_name: String,
) -> Result<serde_json::Value, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginInstallMarketplace {
        id: rid.clone(), marketplace, plugin_dir_name,
    };
    // Extended timeout: marketplace sync may involve git clone (up to 60s) + install
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(120)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("Marketplace install failed: {}", e)); }
            let plugin = r.plugin.ok_or_else(|| "No plugin data returned".to_string())?;
            // P2: install the plugin's declared CLI dependencies (catalog-source only).
            let cli_results = install_plugin_cli_deps(&app, &plugin).await;
            Ok(attach_cli_results(plugin, cli_results))
        }
        Err(e) => Err(format!("Failed to install from marketplace: {}", e)),
    }
}

#[tauri::command]
pub async fn plugin_list_marketplace(
    app_state: State<'_, AppState>, marketplace: String,
) -> Result<serde_json::Value, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginListMarketplace { id: rid.clone(), marketplace };
    // Extended timeout: a stale/never-synced marketplace may git clone (up to 120s)
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(120)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("Marketplace listing failed: {}", e)); }
            Ok(serde_json::json!({
                "plugins": r.plugins.unwrap_or_else(|| serde_json::json!([])),
                "syncError": r.sync_error,
            }))
        }
        Err(e) => Err(format!("Failed to list marketplace plugins: {}", e)),
    }
}

#[tauri::command]
pub async fn plugin_uninstall(
    app_state: State<'_, AppState>, name: String,
) -> Result<(), String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginUninstall { id: rid.clone(), name: name.clone() };
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(30)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("Plugin uninstall failed: {}", e)); }
            // P2: revoke CLI tools owned solely by this plugin (reference-counted —
            // a tool also installed by the user or another plugin is kept). Ownership
            // lives in the CLI registry, so this is correct regardless of the sidecar
            // delete ordering. Best-effort: never fails the uninstall.
            let removed = crate::commands::cli_tools::revoke_plugin_clis(&name).await;
            if !removed.is_empty() {
                eprintln!("[plugins] uninstall '{}' revoked CLI tools: {:?}", name, removed);
            }
            Ok(())
        }
        Err(e) => Err(format!("Failed to uninstall plugin: {}", e)),
    }
}

#[tauri::command]
pub async fn plugin_update(
    app: tauri::AppHandle, app_state: State<'_, AppState>, name: String, confirm_advance: Option<bool>,
) -> Result<serde_json::Value, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginUpdate { id: rid.clone(), name, confirm_advance };
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(60)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("Plugin update failed: {}", e)); }
            let plugin = r.plugin.ok_or_else(|| "No plugin data returned".to_string())?;
            // P4-b: a github update with a pending (un-confirmed) HEAD advance returns
            // `updateAvailable:true` and installs NOTHING — skip CLI-dep reconciliation
            // in that case (the plugin code did not change).
            let update_available = plugin.get("updateAvailable").and_then(|v| v.as_bool()).unwrap_or(false);
            if update_available {
                return Ok(plugin);
            }
            // P2: reconcile CLI dependencies (additive — install_tool_inner merges
            // ownership idempotently; removed-dep revocation on update is deferred).
            let cli_results = install_plugin_cli_deps(&app, &plugin).await;
            Ok(attach_cli_results(plugin, cli_results))
        }
        Err(e) => Err(format!("Failed to update plugin: {}", e)),
    }
}

#[tauri::command]
pub async fn plugin_verify_integrity(
    app_state: State<'_, AppState>, name: String,
) -> Result<serde_json::Value, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginVerify { id: rid.clone(), name };
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(30)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("Integrity check failed: {}", e)); }
            r.integrity.ok_or_else(|| "No integrity data returned".to_string())
        }
        Err(e) => Err(format!("Failed to verify integrity: {}", e)),
    }
}

#[tauri::command]
pub async fn plugin_toggle(
    app_state: State<'_, AppState>, name: String, enabled: bool,
) -> Result<(), String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = plugin_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::PluginToggle { id: rid.clone(), name, enabled };
    let resp = app_state.sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(15)).await;
    match resp {
        Ok(v) => {
            let r: PluginResultResponse = serde_json::from_value(v).map_err(|e| e.to_string())?;
            if let Some(e) = r.error { return Err(format!("Plugin toggle failed: {}", e)); }
            Ok(())
        }
        Err(e) => Err(format!("Failed to toggle plugin: {}", e)),
    }
}
