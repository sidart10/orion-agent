//! Vault path resolution
//!
//! Two kinds of paths:
//! - VaultPaths: per-user (vault root for PARA, profile root for DB/SDK)
//! - DevicePaths: shared device-level (fastembed, python, uv-cache, registry)

use crate::db::config::DB_FILENAME;
use serde::Serialize;
use std::path::{Path, PathBuf};

/// Per-user vault paths. Resolved from a Firebase UID.
///
/// Serialized to camelCase for Tauri IPC → TypeScript consumption.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultPaths {
    /// PARA content root: ~/Orion/vaults/{uid}/
    pub vault_root: PathBuf,
    /// Profile data root: app_data/profiles/{uid}/
    pub profile_root: PathBuf,
    /// SQLite database: profile_root/orion.db
    pub db_path: PathBuf,
    /// SDK session persistence: profile_root/sdk-sessions/
    pub sdk_sessions_dir: PathBuf,
    /// Context files: profile_root/context/
    pub context_dir: PathBuf,
}

/// Shared device-level paths (not per-user).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePaths {
    /// Device metadata: ~/Orion/.device/
    pub device_dir: PathBuf,
    /// Vault registry JSON: ~/Orion/.device/vault-registry.json
    pub registry_path: PathBuf,
    /// fastembed model cache (shared, ~465MB)
    pub fastembed_dir: PathBuf,
    /// Python installations (shared)
    pub python_dir: PathBuf,
    /// uv package cache (shared)
    pub uv_cache_dir: PathBuf,
    /// Binary tools (shared)
    pub bin_dir: PathBuf,
    /// Device ID file
    pub device_id_path: PathBuf,
}

/// Resolve all vault paths for a given Firebase UID.
///
/// # Arguments
/// - `uid`: Firebase UID (used as directory name)
/// - `orion_home`: Base Orion directory (typically ~/Orion/)
/// - `app_data`: Application Support directory (com.orionagent.app)
/// - `vault_path_override`: Optional custom vault root (from registry entry)
pub fn resolve_vault_paths(
    uid: &str,
    orion_home: &Path,
    app_data: &Path,
    vault_path_override: Option<PathBuf>,
) -> VaultPaths {
    let vault_root = vault_path_override
        .unwrap_or_else(|| orion_home.join("vaults").join(uid));

    let profile_root = app_data.join("profiles").join(uid);
    let db_path = profile_root.join(DB_FILENAME);
    let sdk_sessions_dir = profile_root.join("sdk-sessions");
    let context_dir = profile_root.join("context");

    VaultPaths {
        vault_root,
        profile_root,
        db_path,
        sdk_sessions_dir,
        context_dir,
    }
}

/// Resolve shared device-level paths.
///
/// These paths are NOT per-user — they are shared across all vaults on
/// a single device installation.
///
/// # Arguments
/// - `orion_home`: Base Orion directory (typically ~/Orion/)
/// - `app_data`: Application Support directory (com.orionagent.app)
pub fn resolve_device_paths_with_base(orion_home: &Path, app_data: &Path) -> DevicePaths {
    let device_dir = orion_home.join(".device");
    let registry_path = device_dir.join("vault-registry.json");

    DevicePaths {
        device_dir,
        registry_path,
        fastembed_dir: app_data.join("fastembed"),
        python_dir: app_data.join("python"),
        uv_cache_dir: app_data.join("uv-cache"),
        bin_dir: app_data.join("bin"),
        device_id_path: app_data.join("device_id.txt"),
    }
}

/// Cross-platform application data directory for Orion Agent.
///
/// - macOS: ~/Library/Application Support/com.orionagent.app/
/// - Windows: C:\Users\{user}\AppData\Roaming\com.orionagent.app\
/// - Linux: ~/.local/share/com.orionagent.app/
pub fn app_data_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join("com.orionagent.app"))
}

/// Resolve device paths using default system directories.
///
/// Uses `dirs::home_dir()` and `app_data_dir()` for cross-platform paths.
pub fn resolve_device_paths() -> Option<DevicePaths> {
    let home = dirs::home_dir()?;
    let orion_home = home.join("Orion");
    let app_data = app_data_dir()?;
    Some(resolve_device_paths_with_base(&orion_home, &app_data))
}

/// Get the active Orion home directory for a given user.
///
/// If `uid` is provided, returns the vault root for that user.
/// If `uid` is None, returns the legacy `~/Orion/` path (backwards compatibility).
pub fn get_active_orion_home(uid: Option<&str>) -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    let orion_home = home.join("Orion");
    match uid {
        Some(uid) => Some(orion_home.join("vaults").join(uid)),
        None => Some(orion_home),
    }
}

/// Get the Orion home directory from Tauri managed state.
///
/// Reads from `ActiveVaultState` (set at sign-in). Falls back to `~/Orion/`
/// when no vault is active (legacy mode).
///
/// This is the preferred method for Tauri commands that have access to
/// `AppHandle` or `State<ActiveVaultState>` — it avoids re-computation
/// and respects vault path overrides from the registry.
pub fn get_orion_home_from_state(state: &super::ActiveVaultState) -> PathBuf {
    let active = state.0.lock().unwrap();
    match &*active {
        Some(paths) => paths.vault_root.clone(),
        None => dirs::home_dir().unwrap_or_default().join("Orion"),
    }
}

/// Get the Orion home directory for background tasks that may not have Tauri state.
///
/// Resolution order:
/// 1. In-process Mutex (set by `set_firebase_auth` at login) — for Rust-side callers
/// 2. `FIREBASE_UID` env var (forwarded by config.rs) — for child processes
/// 3. Fallback to `~/Orion/` (legacy unsigned mode)
pub fn get_orion_home_from_env() -> PathBuf {
    let uid = crate::commands::auth::get_firebase_uid()
        .or_else(|| std::env::var("FIREBASE_UID").ok());
    get_active_orion_home(uid.as_deref())
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join("Orion"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Serializes the tests that mutate the process-wide `FIREBASE_UID`
    /// environment variable. `get_orion_home_from_env()` reads that variable,
    /// and the test harness runs tests in parallel threads, so without this
    /// lock the `with_env`/`without_env` pair race each other's set/remove
    /// and flake. Mirrors the poison-tolerant `TEST_MUTEX` pattern in
    /// `db::active_db_dispatch_tests`.
    static FIREBASE_UID_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn get_active_orion_home_without_uid_returns_legacy() {
        let result = get_active_orion_home(None);
        assert!(result.is_some());
        let path = result.unwrap();
        assert!(path.ends_with("Orion"), "Expected path ending with Orion, got {:?}", path);
        // Should NOT contain "vaults"
        assert!(!path.to_string_lossy().contains("vaults"));
    }

    #[test]
    fn get_active_orion_home_with_uid_returns_vault() {
        let result = get_active_orion_home(Some("test_uid_123"));
        assert!(result.is_some());
        let path = result.unwrap();
        assert!(
            path.to_string_lossy().contains("vaults/test_uid_123"),
            "Expected vault path, got {:?}",
            path
        );
    }

    #[test]
    fn get_orion_home_from_env_without_env_returns_legacy() {
        let _env_guard = FIREBASE_UID_ENV_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Temporarily remove FIREBASE_UID if set
        let original = std::env::var("FIREBASE_UID").ok();
        std::env::remove_var("FIREBASE_UID");

        let path = get_orion_home_from_env();
        assert!(path.ends_with("Orion"), "Expected legacy path, got {:?}", path);
        assert!(!path.to_string_lossy().contains("vaults"));

        // Restore
        if let Some(val) = original {
            std::env::set_var("FIREBASE_UID", val);
        }
    }

    #[test]
    fn get_orion_home_from_env_with_env_returns_vault() {
        let _env_guard = FIREBASE_UID_ENV_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let original = std::env::var("FIREBASE_UID").ok();
        std::env::set_var("FIREBASE_UID", "env_test_uid");

        let path = get_orion_home_from_env();
        assert!(
            path.to_string_lossy().contains("vaults/env_test_uid"),
            "Expected vault path, got {:?}",
            path
        );

        // Restore
        if let Some(val) = original {
            std::env::set_var("FIREBASE_UID", val);
        } else {
            std::env::remove_var("FIREBASE_UID");
        }
    }

    #[test]
    fn resolve_vault_paths_creates_correct_structure() {
        let home = PathBuf::from("/tmp/test_home");
        let app_data = PathBuf::from("/tmp/test_app_data");
        let paths = resolve_vault_paths("uid123", &home, &app_data, None);

        assert_eq!(paths.vault_root, home.join("vaults").join("uid123"));
        assert_eq!(paths.profile_root, app_data.join("profiles").join("uid123"));
        assert!(paths.db_path.to_string_lossy().contains("profiles/uid123"));
        assert_eq!(paths.sdk_sessions_dir, app_data.join("profiles").join("uid123").join("sdk-sessions"));
    }

    #[test]
    fn resolve_vault_paths_with_override() {
        let home = PathBuf::from("/tmp/test_home");
        let app_data = PathBuf::from("/tmp/test_app_data");
        let custom = PathBuf::from("/custom/vault/location");
        let paths = resolve_vault_paths("uid123", &home, &app_data, Some(custom.clone()));

        assert_eq!(paths.vault_root, custom);
    }
}
