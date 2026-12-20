//! Sync Commands — Tauri IPC wrappers for SyncManager
//!
//! These are thin wrappers that delegate to SyncManager.
//! All business logic lives in `sync/manager.rs`.

use crate::state::AppState;
use crate::sync::manager::{PairingData, PairingStatus, SyncLogEntry};
use tauri::State;

#[tauri::command]
pub async fn sync_start_pairing(
    state: State<'_, AppState>,
) -> Result<PairingData, String> {
    eprintln!("[sync] start_pairing requested");
    let mut mgr = state.sync_manager.lock().await;
    mgr.start_pairing()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sync_confirm_pairing(
    state: State<'_, AppState>,
) -> Result<PairingStatus, String> {
    let mut mgr = state.sync_manager.lock().await;
    mgr.confirm_pairing()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sync_get_status(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let mgr = state.sync_manager.lock().await;
    Ok(mgr.status_json())
}

#[tauri::command]
pub async fn sync_disconnect(
    state: State<'_, AppState>,
) -> Result<(), String> {
    eprintln!("[sync] disconnect requested");
    let mut mgr = state.sync_manager.lock().await;
    mgr.disconnect();
    Ok(())
}

#[tauri::command]
pub async fn sync_get_debug_log(
    state: State<'_, AppState>,
) -> Result<Vec<SyncLogEntry>, String> {
    let mgr = state.sync_manager.lock().await;
    Ok(mgr.debug_log().iter().cloned().collect())
}
