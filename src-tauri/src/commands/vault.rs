//! Vault IPC Commands
//! Vault System v1: Phase 1
//!
//! Tauri commands for vault path resolution, directory creation,
//! and active vault state management.

use crate::db::DbState;
use crate::vault::paths::{resolve_vault_paths, VaultPaths};
use crate::vault::registry::VaultRegistry;
use crate::vault::ActiveVaultState;
use std::fs;
use tauri::{Manager, State};

/// Resolve vault paths for a Firebase UID without creating directories.
///
/// Returns the computed paths (vault root, profile root, DB path, etc.)
/// for the given UID. Uses vault-registry.json override if one exists.
#[tauri::command]
pub fn resolve_active_vault(uid: String, app: tauri::AppHandle) -> Result<VaultPaths, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot determine home directory".to_string())?;
    let orion_home = home.join("Orion");
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;

    // Check registry for a custom vault path override
    let device_paths = crate::vault::paths::resolve_device_paths_with_base(&orion_home, &app_data);
    let vault_path_override = if device_paths.registry_path.exists() {
        let registry = VaultRegistry::load_or_create(&device_paths.registry_path)?;
        registry
            .get_vault(&uid)
            .map(|entry| std::path::PathBuf::from(&entry.vault_path))
    } else {
        None
    };

    Ok(resolve_vault_paths(
        &uid,
        &orion_home,
        &app_data,
        vault_path_override,
    ))
}

/// Create all vault directories for a UID and register in vault-registry.json.
///
/// Creates:
/// - Vault PARA dirs: Projects/, Areas/, Resources/, Archive/, Inbox/, .orion/
/// - Profile dirs: profile_root/, sdk-sessions/, context/
///
/// Registers the vault in the device registry and updates last_active_at.
#[tauri::command]
pub fn ensure_vault_dirs(uid: String, app: tauri::AppHandle) -> Result<VaultPaths, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot determine home directory".to_string())?;
    let orion_home = home.join("Orion");
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;

    // Load or create registry
    let device_paths = crate::vault::paths::resolve_device_paths_with_base(&orion_home, &app_data);
    fs::create_dir_all(&device_paths.device_dir)
        .map_err(|e| format!("Failed to create device dir: {}", e))?;

    let mut registry = VaultRegistry::load_or_create(&device_paths.registry_path)?;

    // Resolve paths (use existing override if registered)
    let vault_path_override = registry
        .get_vault(&uid)
        .map(|entry| std::path::PathBuf::from(&entry.vault_path));
    let paths = resolve_vault_paths(&uid, &orion_home, &app_data, vault_path_override);

    // Create vault PARA directories
    let para_subdirs = [
        "Projects",
        "Areas",
        "Resources",
        "Archive",
        "Inbox",
        ".orion",
    ];
    for subdir in &para_subdirs {
        let dir = paths.vault_root.join(subdir);
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create vault subdir {}: {}", subdir, e))?;
    }

    // Create .orion subdirectories for agent/skill/plugin discovery
    let orion_subdirs = [
        "agents",
        "skills",
        "plugins",
        "agent-memory",
        "memory",
        "agent-states",
    ];
    for subdir in &orion_subdirs {
        let dir = paths.vault_root.join(".orion").join(subdir);
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create .orion/{}: {}", subdir, e))?;
    }

    // Scaffold .orion/settings.json (empty hooks — ready for user customization)
    let settings_path = paths.vault_root.join(".orion").join("settings.json");
    if !settings_path.exists() {
        fs::write(&settings_path, "{}\n")
            .map_err(|e| format!("Failed to write .orion/settings.json: {}", e))?;
    }

    // Create Resources subdirectories
    let resources_subdirs = ["decisions", "contacts", "media", "notes"];
    for subdir in &resources_subdirs {
        let dir = paths.vault_root.join("Resources").join(subdir);
        fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create Resources/{}: {}", subdir, e))?;
    }

    // Minimal .git marker (see docs/architecture/vault-directory-conventions.md,
    // Skill-discovery boundary). The removed Claude Agent SDK runtime (ADR-008)
    // stopped its skill walk here; Pi's isolation does not depend on it.
    ensure_git_isolation_boundary(&paths.vault_root)?;

    // Scaffold root CLAUDE.md (only if it doesn't exist)
    let root_claude_md = paths.vault_root.join("CLAUDE.md");
    if !root_claude_md.exists() {
        let content = "# My Orion Vault\n\n\
            This file is automatically maintained by Orion. \
            It captures key context about you — preferences, \
            important people, recurring patterns — so Orion can \
            be more helpful over time.\n\n\
            ## Key People\n\n\
            ## Preferences\n\n\
            ## Recurring Patterns\n";
        fs::write(&root_claude_md, content)
            .map_err(|e| format!("Failed to write root CLAUDE.md: {}", e))?;
    }

    // Create profile directories
    fs::create_dir_all(&paths.profile_root)
        .map_err(|e| format!("Failed to create profile root: {}", e))?;
    fs::create_dir_all(&paths.sdk_sessions_dir)
        .map_err(|e| format!("Failed to create SDK sessions dir: {}", e))?;
    fs::create_dir_all(&paths.context_dir)
        .map_err(|e| format!("Failed to create context dir: {}", e))?;

    // Register vault (idempotent — won't overwrite if already exists)
    let vault_path_str = paths.vault_root.to_str().unwrap_or_default().to_string();

    // Get email/display_name from Firebase auth state if available
    let email = crate::commands::auth::get_firebase_email();
    let display_name: Option<String> = None; // Firebase doesn't always provide this

    registry.register_vault(
        &uid,
        &vault_path_str,
        email.as_deref(),
        display_name.as_deref(),
    );
    registry.update_last_active(&uid);
    registry.save(&device_paths.registry_path)?;

    // Scaffold CCW CLI assets into the vault (idempotent, never overwrites user edits)
    ensure_ccw_assets(&paths.vault_root)?;

    eprintln!(
        "[vault] Ensured vault dirs for uid={}... vault={} profile={}",
        &uid[..8.min(uid.len())],
        paths.vault_root.display(),
        paths.profile_root.display()
    );

    Ok(paths)
}

/// Set the active vault in Tauri managed state.
///
/// This resolves the vault paths and stores them as the "current user"
/// for the lifetime of the app (or until sign-out).
#[tauri::command]
pub fn set_active_vault(
    uid: String,
    app: tauri::AppHandle,
    state: State<'_, ActiveVaultState>,
    db_state: State<'_, DbState>,
) -> Result<VaultPaths, String> {
    let app_handle = app.clone();
    let paths = resolve_active_vault(uid, app)?;

    // Vault System v1: Reconnect Rust DbState to the per-user database.
    // Without this, all Rust commands (get_recent_sessions, load_session, etc.)
    // continue querying the legacy shared orion.db instead of the vault-scoped one.
    if let Some(db_path_str) = paths.db_path.to_str() {
        db_state
            .reconnect(db_path_str)
            .map_err(|e| format!("Failed to reconnect DbState to vault DB: {}", e))?;
        // `DbState::reconnect` publishes the new active-database authority
        // (and the ORION_DB_PATH compatibility env var) before
        // memory schema repair can enqueue a rebuild. Keep pooled connections in
        // sync with that now-active profile DB.
        crate::sidecar::registry::memory_invoke::reset_connections();
    }

    let mut guard = state
        .0
        .lock()
        .map_err(|e| format!("Failed to lock vault state: {}", e))?;
    *guard = Some(paths.clone());

    eprintln!(
        "[vault] Active vault set: vault_root={}, db={}",
        paths.vault_root.display(),
        paths.db_path.display()
    );

    // Background hosts follow the active publication. First sign-in on a
    // machine still booted on the legacy root DB (and account switches) defer
    // cron activation — and launch the bot without a caller DB path — in
    // `set_firebase_auth`, because the profile DB was not yet the publication.
    // The reconnect above just moved it, so (re)start both hosts here when
    // their recorded path differs. Best-effort: vault activation must not
    // fail because a background host didn't start.
    if crate::commands::auth::get_firebase_uid().is_some() {
        if let Some(new_db_path) = paths.db_path.to_str().map(str::to_owned) {
            if let Some(cron) = app_handle.try_state::<std::sync::Arc<
                tokio::sync::Mutex<crate::sidecar::CronServiceManager>,
            >>() {
                let cron = cron.inner().clone();
                let new_db_path = new_db_path.clone();
                tauri::async_runtime::spawn(async move {
                    let (running, current) = {
                        let host = cron.lock().await;
                        (host.is_running(), host.active_db_path().map(str::to_owned))
                    };
                    if running && current.as_deref() == Some(new_db_path.as_str()) {
                        return;
                    }
                    if running {
                        if let Err(error) =
                            crate::sidecar::CronServiceManager::shutdown_managed(cron.clone())
                                .await
                        {
                            eprintln!(
                                "[vault] Cron shutdown before vault re-activation failed: {}",
                                error
                            );
                        }
                    }
                    match crate::sidecar::CronServiceManager::start_with_watchdog(
                        cron,
                        new_db_path,
                    )
                    .await
                    {
                        Ok(()) => eprintln!("[vault] Cron service started on active vault DB"),
                        Err(error) => eprintln!(
                            "[vault] Cron start after vault activation failed (non-fatal): {}",
                            error
                        ),
                    }
                });
            }
            if let Some(bot) = app_handle.try_state::<std::sync::Arc<
                tokio::sync::Mutex<crate::sidecar::BotServiceManager>,
            >>() {
                let bot = bot.inner().clone();
                tauri::async_runtime::spawn(async move {
                    let (running, current) = {
                        let host = bot.lock().await;
                        (host.is_running(), host.active_db_path().map(str::to_owned))
                    };
                    if running && current.as_deref() == Some(new_db_path.as_str()) {
                        return;
                    }
                    if running {
                        if let Err(error) =
                            crate::sidecar::BotServiceManager::shutdown_managed(bot.clone()).await
                        {
                            eprintln!(
                                "[vault] Bot shutdown before vault re-activation failed: {}",
                                error
                            );
                        }
                    }
                    // `start_with_watchdog` re-resolves the DB path internally,
                    // now that the profile DB is the publication.
                    match crate::sidecar::BotServiceManager::start_with_watchdog(bot).await {
                        Ok(()) => eprintln!("[vault] Bot service started on active vault DB"),
                        Err(error) => eprintln!(
                            "[vault] Bot start after vault activation failed (non-fatal): {}",
                            error
                        ),
                    }
                });
            }
        }
    }

    // Phase 4: One-time cleanup of stale data from legacy DB.
    // Uses a sentinel file so this only runs once per device, not every sign-in.
    if let Some(app_data) = app_handle.path().app_data_dir().ok() {
        let sentinel = app_data.join(".legacy_db_cleaned");
        if !sentinel.exists() {
            let legacy_db_path = app_data.join(crate::db::config::DB_FILENAME);
            // Only clean if legacy and vault DB are different files
            if legacy_db_path != paths.db_path {
                if let Ok(legacy_conn) =
                    crate::db::open_with_pragmas(&legacy_db_path.to_string_lossy())
                {
                    // Clear stale para_tasks (15 pre-vault-era tasks)
                    match legacy_conn.execute("DELETE FROM para_tasks", []) {
                        Ok(deleted) if deleted > 0 => {
                            eprintln!(
                                "[vault] Cleared {} stale tasks from legacy DB: {}",
                                deleted,
                                legacy_db_path.display()
                            );
                        }
                        Err(e) => {
                            eprintln!(
                                "[vault] Could not clear legacy para_tasks (non-fatal): {}",
                                e
                            );
                        }
                        _ => {}
                    }
                    // Clear stale sessions table (vestigial from SessionStore, separate from session_index)
                    match legacy_conn.execute("DELETE FROM sessions", []) {
                        Ok(deleted) if deleted > 0 => {
                            eprintln!(
                                "[vault] Cleared {} stale sessions from legacy DB: {}",
                                deleted,
                                legacy_db_path.display()
                            );
                        }
                        _ => {} // Non-fatal: table might not exist
                    }
                    // Write sentinel so cleanup doesn't run again
                    let _ = std::fs::write(&sentinel, "cleaned");
                }
            }
        }
    }

    // Determinism for the sidecar boot agent-reconcile DB target.
    //
    // The long-lived `__system__` control-plane sidecar is prewarmed from
    // `set_firebase_auth` (auth.rs) BEFORE this command runs. Its
    // `ORION_DB_PATH` env is frozen at spawn from `resolve_db_path()`, which —
    // if the prewarm wins the race against this activation — still resolves to
    // the previously verified legacy top-level DB publication. That sidecar's boot
    // `initLoader` reconcile then writes agent rows to the WRONG DB (the
    // top-level one), so freshly-materialized plugin/boot agents are missing
    // from the profile DB the UI reads until the first conversation-level
    // reconcile heals it.
    //
    // Now that the active-database publication and ORION_DB_PATH are live
    // (above), broadcast an
    // authoritative `agents_reload` carrying the resolved profile DB path. Any
    // already-spawned sidecar (including a race-losing `__system__`) adopts the
    // path and re-runs its reconcile against the correct DB — making the boot
    // reconcile target spawn-order-independent and self-healing. A sidecar that
    // spawns AFTER this point already resolves the profile DB, so the broadcast
    // is a harmless idempotent no-op for it (D7 upsert keyed by agent id).
    // See docs/architecture/{vault-directory-conventions,env-var-forwarding}.md
    // (boot-cached path vs live vault; stale state after runtime changes).
    if let Some(db_path_str) = paths.db_path.to_str() {
        let new_db_path = db_path_str.to_string();
        let new_vault_root = paths.vault_root.to_string_lossy().to_string();
        let app_for_reload = app_handle.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(app_state) = app_for_reload.try_state::<crate::state::AppState>() {
                let line = serde_json::json!({
                    "type": "agents_reload",
                    "new_vault_root": new_vault_root,
                    "new_db_path": new_db_path,
                })
                .to_string();
                app_state.sidecar_registry.broadcast_ipc(line).await;
                eprintln!("[vault] Broadcast agents_reload (new_db_path) after vault activation");
            }
        });
    }

    Ok(paths)
}

/// Get the currently active vault paths, or null if no user is signed in.
#[tauri::command]
pub fn get_active_vault(state: State<'_, ActiveVaultState>) -> Result<Option<VaultPaths>, String> {
    let guard = state
        .0
        .lock()
        .map_err(|e| format!("Failed to lock vault state: {}", e))?;
    Ok(guard.clone())
}

/// Per-bucket vault composition (Settings → Data page, Phase 2).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultBucketStats {
    pub name: String,
    pub bytes: u64,
    pub files: u64,
}

/// Whole-vault stats — pure FS metadata, no content reads.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStats {
    pub vault_root: String,
    pub total_bytes: u64,
    pub total_files: u64,
    pub buckets: Vec<VaultBucketStats>,
}

/// Recursively sum (bytes, files) under `path`. Symlinks are not followed
/// (symlink_metadata) so a cycle or an escape outside the vault is impossible.
fn dir_stats(path: &std::path::Path) -> (u64, u64) {
    let mut bytes: u64 = 0;
    let mut files: u64 = 0;
    let Ok(entries) = fs::read_dir(path) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let p = entry.path();
        let Ok(meta) = fs::symlink_metadata(&p) else {
            continue;
        };
        if meta.is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let (b, f) = dir_stats(&p);
            bytes += b;
            files += f;
        } else {
            bytes += meta.len();
            files += 1;
        }
    }
    (bytes, files)
}

/// Vault composition for the Settings → Data page: per-bucket sizes for the
/// PARA cornerstones plus `.orion/` (Orion's own working data). Read-only —
/// walks metadata only, never file contents. Returns `None` when signed out.
#[tauri::command]
pub async fn get_vault_stats(
    state: State<'_, ActiveVaultState>,
) -> Result<Option<VaultStats>, String> {
    let vault_root = {
        let guard = state
            .0
            .lock()
            .map_err(|e| format!("Failed to lock vault state: {}", e))?;
        match guard.as_ref() {
            Some(paths) => paths.vault_root.clone(),
            None => return Ok(None),
        }
    };

    // FS walk on a blocking thread — vaults can hold tens of thousands of
    // files and the IPC thread must not stall behind the traversal.
    let stats = tauri::async_runtime::spawn_blocking(move || {
        const BUCKETS: [&str; 6] = [
            "Projects",
            "Areas",
            "Resources",
            "Archive",
            "Inbox",
            ".orion",
        ];
        let mut buckets = Vec::with_capacity(BUCKETS.len());
        let mut total_bytes: u64 = 0;
        let mut total_files: u64 = 0;
        for name in BUCKETS {
            let (bytes, files) = dir_stats(&vault_root.join(name));
            total_bytes += bytes;
            total_files += files;
            buckets.push(VaultBucketStats {
                name: name.to_string(),
                bytes,
                files,
            });
        }
        VaultStats {
            vault_root: vault_root.to_string_lossy().to_string(),
            total_bytes,
            total_files,
            buckets,
        }
    })
    .await
    .map_err(|e| format!("Vault stats task failed: {}", e))?;

    Ok(Some(stats))
}

/// Clear the active vault (on sign-out).
#[tauri::command]
pub fn clear_active_vault(state: State<'_, ActiveVaultState>) -> Result<(), String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|e| format!("Failed to lock vault state: {}", e))?;
    *guard = None;
    eprintln!("[vault] Active vault cleared");
    Ok(())
}

/// Check if legacy ~/Orion/ data needs migration to a vault.
///
/// Returns true if ALL of:
/// 1. ~/Orion/Projects/ has content (legacy data exists)
/// 2. The vault's Projects/ directory is empty (not already migrated)
/// 3. This UID is the OLDEST vault in the registry (original data owner)
///
/// Condition 3 prevents migration triggering for the wrong user when
/// multiple accounts exist. Only the first-ever account that created the
/// legacy data should receive it during migration.
#[tauri::command]
pub fn check_vault_migration_needed(uid: String, _app: tauri::AppHandle) -> Result<bool, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot determine home directory".to_string())?;
    let orion_home = home.join("Orion");
    let app_data = dirs::data_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join("com.orionagent.app");
    let vault_root = orion_home.join("vaults").join(&uid);

    // Check filesystem conditions first (fast)
    let fs_needed = crate::vault::migration::check_migration_needed(&orion_home, &vault_root);
    if !fs_needed {
        eprintln!("[vault] Migration check for uid={}...: not needed (no legacy data or already migrated)", &uid[..8.min(uid.len())]);
        return Ok(false);
    }

    // Only the oldest vault (original account) should trigger migration.
    // This prevents data from being assigned to the wrong user when
    // multiple accounts exist on the device.
    let device_paths = crate::vault::paths::resolve_device_paths_with_base(&orion_home, &app_data);
    if device_paths.registry_path.exists() {
        let registry = VaultRegistry::load_or_create(&device_paths.registry_path)?;
        if registry.vaults.len() > 1 {
            // Find the oldest vault by created_at timestamp
            let oldest_uid = registry
                .vaults
                .iter()
                .min_by_key(|(_, entry)| entry.created_at.clone())
                .map(|(uid, _)| uid.clone());

            if let Some(ref oldest) = oldest_uid {
                if oldest != &uid {
                    eprintln!(
                        "[vault] Migration check for uid={}...: skipped (oldest vault is {}...)",
                        &uid[..8.min(uid.len())],
                        &oldest[..8.min(oldest.len())]
                    );
                    return Ok(false);
                }
            }
        }
    }

    eprintln!(
        "[vault] Migration check for uid={}...: needed=true",
        &uid[..8.min(uid.len())]
    );
    Ok(true)
}

/// Run the vault migration: move PARA content from ~/Orion/ to ~/Orion/vaults/{uid}/.
///
/// Also copies orion.db to profiles/{uid}/ and moves sdk-sessions/ and context/.
/// Called by VaultMigrationScreen after user sees the migration UI.
#[tauri::command]
pub fn run_vault_migration(
    uid: String,
    app: tauri::AppHandle,
) -> Result<crate::vault::migration::MigrationResult, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot determine home directory".to_string())?;
    let orion_home = home.join("Orion");
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;

    let vault_root = orion_home.join("vaults").join(&uid);
    let profile_root = app_data.join("profiles").join(&uid);

    eprintln!(
        "[vault] Running migration for uid={}...: {} -> {}",
        &uid[..8.min(uid.len())],
        orion_home.display(),
        vault_root.display()
    );

    crate::vault::migration::migrate_to_vault(&orion_home, &vault_root, &profile_root, &app_data)
}

/// Resolve the CCW assets source directory.
///
/// In development, assets are at `src-tauri/sidecar/ccw/assets/` relative to project root.
/// In production, they're in the Tauri resource bundle at `<resources>/sidecar/ccw/assets/`.
fn resolve_ccw_assets_dir_from_root(project_root: &std::path::Path) -> Option<std::path::PathBuf> {
    for assets in [
        project_root.join("sidecar").join("ccw").join("assets"),
        project_root
            .join("src-tauri")
            .join("sidecar")
            .join("ccw")
            .join("assets"),
    ] {
        if assets.is_dir() && crate::sidecar::config::path_resolves_within(project_root, &assets) {
            return Some(assets);
        }
    }
    None
}

fn resolve_ccw_assets_dir() -> Option<std::path::PathBuf> {
    let project_root = crate::sidecar::config::resolve_project_root().ok()?;
    resolve_ccw_assets_dir_from_root(&project_root)
}

/// Recursively copy a directory tree from `src` to `dst`.
///
/// Creates `dst` if it doesn't exist. Copies all files and subdirectories.
/// Used by `ensure_ccw_assets()` to scaffold CLI assets into vaults.
fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    let src_metadata = fs::symlink_metadata(src)
        .map_err(|e| format!("Failed to inspect {}: {}", src.display(), e))?;
    if src_metadata.file_type().is_symlink() {
        return Err(format!(
            "Refusing symlink while copying bundled assets: {}",
            src.display(),
        ));
    }
    if !src_metadata.is_dir() {
        return Err(format!(
            "Bundled asset source is not a directory: {}",
            src.display()
        ));
    }
    fs::create_dir_all(dst)
        .map_err(|e| format!("Failed to create dir {}: {}", dst.display(), e))?;

    for entry in
        fs::read_dir(src).map_err(|e| format!("Failed to read dir {}: {}", src.display(), e))?
    {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let file_type = entry
            .file_type()
            .map_err(|e| format!("Failed to inspect {}: {}", src_path.display(), e))?;

        if file_type.is_symlink() {
            return Err(format!(
                "Refusing symlink while copying bundled assets: {}",
                src_path.display(),
            ));
        }
        if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("Failed to copy {}: {}", src_path.display(), e))?;
        }
    }

    Ok(())
}

fn validate_asset_tree_has_no_symlinks(path: &std::path::Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|e| format!("Failed to inspect bundled asset {}: {}", path.display(), e))?;
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "Refusing symlinked bundled asset: {}",
            path.display()
        ));
    }
    if metadata.is_dir() {
        for entry in fs::read_dir(path)
            .map_err(|e| format!("Failed to read bundled asset dir {}: {}", path.display(), e))?
        {
            let entry = entry.map_err(|e| format!("Failed to read bundled asset entry: {}", e))?;
            validate_asset_tree_has_no_symlinks(&entry.path())?;
        }
    }
    Ok(())
}

/// Scaffold CCW (Claude Code Wrapper) CLI assets into a vault.
///
/// Copies bundled CLI instruction files, agents, skills, and config into the vault
/// so that delegated CLI sessions (Claude CLI, Codex, Gemini CLI, Qwen) discover
/// them via their native config discovery mechanisms.
///
/// Layout:
/// ```text
/// vault_root/
/// ├── .codex/                  ← from assets/codex/ (Codex agents/skills)
/// ├── AGENTS.md                ← from assets/codex/AGENTS.md (Codex root instruction)
/// ├── GEMINI.md                ← from assets/gemini/GEMINI.md (Gemini CLI instruction)
/// ├── QWEN.md                  ← from assets/qwen/QWEN.md (Qwen CLI instruction)
/// ├── .orion/
/// │   ├── specs/               ← from assets/ccw-config/specs/ (migrated out of ccw/)
/// │   └── ccw/
/// │       ├── claude-cli/      ← from assets/claude-cli/ (Claude CLI agents/skills)
/// │       ├── workflows/       ← from assets/ccw-config/workflows/
/// │       └── personal/        ← from assets/ccw-config/personal/
/// ```
///
/// CRITICAL: Claude CLI assets go to `.orion/ccw/claude-cli/`, NEVER to `vault/.claude/`.
/// The vault's `.claude/` must remain untouched — it's the user's own Claude Code config.
///
/// All copies are guarded by `if !target.exists()` — user edits are never overwritten.
pub(crate) fn ensure_ccw_assets(vault_root: &std::path::Path) -> Result<(), String> {
    let assets_dir = match resolve_ccw_assets_dir() {
        Some(dir) => dir,
        None => {
            // Assets not bundled (e.g., early dev before B1 copy). Non-fatal.
            eprintln!("[vault] CCW assets dir not found — skipping scaffolding");
            return Ok(());
        }
    };
    validate_asset_tree_has_no_symlinks(&assets_dir)?;

    // Check version sentinel — force re-copy if version mismatch
    let bundled_version_file = assets_dir.join(".version");
    let vault_version_file = vault_root.join(".orion").join("ccw").join(".version");

    let needs_refresh = if bundled_version_file.exists() {
        let bundled_version = std::fs::read_to_string(&bundled_version_file)
            .unwrap_or_default()
            .trim()
            .to_string();
        let vault_version = std::fs::read_to_string(&vault_version_file)
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        bundled_version != vault_version
    } else {
        false
    };

    if needs_refresh {
        // Delete existing vault CCW asset dirs to force fresh copy
        let ccw_dir = vault_root.join(".orion").join("ccw");
        for subdir in &["claude-cli", "codex", "ccw-config", "gemini", "qwen"] {
            let dir = ccw_dir.join(subdir);
            if dir.exists() {
                let _ = std::fs::remove_dir_all(&dir);
            }
        }
    }

    let mut scaffolded = 0u32;

    // --- Root-level instruction files ---

    // AGENTS.md (Codex root instruction file — CLIs discover this at vault root)
    let agents_md_src = assets_dir.join("codex").join("AGENTS.md");
    let agents_md_dst = vault_root.join("AGENTS.md");
    if agents_md_src.exists() && !agents_md_dst.exists() {
        fs::copy(&agents_md_src, &agents_md_dst)
            .map_err(|e| format!("Failed to copy AGENTS.md: {}", e))?;
        scaffolded += 1;
    }

    // GEMINI.md (Gemini CLI instruction file — discovered at vault root)
    let gemini_md_src = assets_dir.join("gemini").join("GEMINI.md");
    let gemini_md_dst = vault_root.join("GEMINI.md");
    if gemini_md_src.exists() && !gemini_md_dst.exists() {
        fs::copy(&gemini_md_src, &gemini_md_dst)
            .map_err(|e| format!("Failed to copy GEMINI.md: {}", e))?;
        scaffolded += 1;
    }

    // QWEN.md (Qwen CLI instruction file — discovered at vault root)
    let qwen_md_src = assets_dir.join("qwen").join("QWEN.md");
    let qwen_md_dst = vault_root.join("QWEN.md");
    if qwen_md_src.exists() && !qwen_md_dst.exists() {
        fs::copy(&qwen_md_src, &qwen_md_dst)
            .map_err(|e| format!("Failed to copy QWEN.md: {}", e))?;
        scaffolded += 1;
    }

    // --- .codex/ directory (Codex agents, skills, prompts) ---
    let codex_src = assets_dir.join("codex");
    let codex_dst = vault_root.join(".codex");
    if codex_src.exists() && !codex_dst.exists() {
        // Copy the entire codex directory (agents/, skills/, prompts/) but NOT AGENTS.md
        // since that was already copied to vault root above.
        fs::create_dir_all(&codex_dst).map_err(|e| format!("Failed to create .codex/: {}", e))?;
        for entry in
            fs::read_dir(&codex_src).map_err(|e| format!("Failed to read codex assets: {}", e))?
        {
            let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
            let src_path = entry.path();
            let dst_path = codex_dst.join(entry.file_name());

            // Skip AGENTS.md — it goes to vault root, not inside .codex/
            if entry.file_name() == "AGENTS.md" {
                continue;
            }

            if src_path.is_dir() {
                copy_dir_recursive(&src_path, &dst_path)?;
            } else {
                fs::copy(&src_path, &dst_path)
                    .map_err(|e| format!("Failed to copy {}: {}", src_path.display(), e))?;
            }
        }
        scaffolded += 1;
    }

    // --- .orion/ccw/ directory (Claude CLI + CCW config) ---
    // CRITICAL: These go under .orion/ccw/, NOT vault/.claude/.
    // The vault's .claude/ is the user's own Claude Code configuration.
    let ccw_dir = vault_root.join(".orion").join("ccw");
    fs::create_dir_all(&ccw_dir).map_err(|e| format!("Failed to create .orion/ccw/: {}", e))?;

    // Claude CLI assets → .orion/ccw/claude-cli/
    let claude_cli_src = assets_dir.join("claude-cli");
    let claude_cli_dst = ccw_dir.join("claude-cli");
    if claude_cli_src.exists() && !claude_cli_dst.exists() {
        copy_dir_recursive(&claude_cli_src, &claude_cli_dst)?;
        scaffolded += 1;
    }

    // Migration: move specs from legacy .orion/ccw/specs/ to .orion/specs/
    let legacy_specs = ccw_dir.join("specs");
    let new_specs_dir = vault_root.join(".orion").join("specs");
    if legacy_specs.exists() && legacy_specs.is_dir() {
        if !new_specs_dir.exists() {
            // Normal migration: copy then remove
            copy_dir_recursive(&legacy_specs, &new_specs_dir)?;
        }
        // Clean up legacy dir (handles both fresh migration and partial-migration recovery)
        if let Err(e) = std::fs::remove_dir_all(&legacy_specs) {
            eprintln!("[vault] Warning: could not remove legacy specs dir: {}", e);
        }
        // Delete stale spec index — forces rebuild with new paths
        let stale_index = ccw_dir.join(".spec-index").join("specs.index.json");
        if stale_index.exists() {
            let _ = std::fs::remove_file(&stale_index);
        }
        eprintln!("[vault] Migrated specs from .orion/ccw/specs/ to .orion/specs/");
        scaffolded += 1;
    }

    // CCW config: specs/ → .orion/specs/ (first-class Orion concept, not buried in .orion/ccw/)
    let specs_src = assets_dir.join("ccw-config").join("specs");
    if specs_src.exists() && !new_specs_dir.exists() {
        copy_dir_recursive(&specs_src, &new_specs_dir)?;
        scaffolded += 1;
    }

    // CCW config: workflows/ → .orion/ccw/workflows/
    let workflows_src = assets_dir.join("ccw-config").join("workflows");
    let workflows_dst = ccw_dir.join("workflows");
    if workflows_src.exists() && !workflows_dst.exists() {
        copy_dir_recursive(&workflows_src, &workflows_dst)?;
        scaffolded += 1;
    }

    // CCW config: personal/ → .orion/ccw/personal/
    let personal_src = assets_dir.join("ccw-config").join("personal");
    let personal_dst = ccw_dir.join("personal");
    if personal_src.exists() && !personal_dst.exists() {
        copy_dir_recursive(&personal_src, &personal_dst)?;
        scaffolded += 1;
    }

    if scaffolded > 0 {
        eprintln!(
            "[vault] Scaffolded {} CCW asset group(s) into vault: {}",
            scaffolded,
            vault_root.display()
        );
    }

    // Update vault version sentinel after successful copy
    if needs_refresh || !vault_version_file.exists() {
        if let Some(parent) = vault_version_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if bundled_version_file.exists() {
            let version = std::fs::read_to_string(&bundled_version_file).unwrap_or_default();
            let _ = std::fs::write(&vault_version_file, version);
        }
    }

    Ok(())
}

/// Create a minimal .git directory at the given path as a skill-discovery
/// boundary marker.
///
/// The boundary was added for the Claude Agent SDK runtime (removed, ADR-008), whose
/// `SJA()` function walked UP from `cwd` looking for `.claude/skills/` at each
/// parent directory and stopped at `.git` boundaries. Without it, Orion vaults
/// (under `~/Orion/vaults/{uid}/`) had no boundary, so the walk reached `~/` and
/// loaded the user's personal `~/.claude/skills/` and `~/.claude/settings.json`
/// hooks into Orion's runtime. Its role under Pi:
/// `docs/architecture/vault-directory-conventions.md` (Skill-discovery boundary).
///
/// Creates a minimal valid git repo structure (HEAD, config, refs, objects)
/// so that git tooling treats it as a valid repo. Also creates a `.gitignore`
/// with `*` to keep `git status` clean if a user runs git commands in the vault.
///
/// Idempotent: skips creation if `.git/` already exists.
pub(crate) fn ensure_git_isolation_boundary(vault_root: &std::path::Path) -> Result<(), String> {
    let git_dir = vault_root.join(".git");
    if git_dir.exists() {
        return Ok(());
    }

    fs::create_dir_all(&git_dir)
        .map_err(|e| format!("Failed to create .git isolation dir: {}", e))?;

    // HEAD file (required for valid git repo)
    let head_path = git_dir.join("HEAD");
    if !head_path.exists() {
        fs::write(&head_path, "ref: refs/heads/main\n")
            .map_err(|e| format!("Failed to write .git/HEAD: {}", e))?;
    }

    // Minimal config file — makes .git/ indistinguishable from a real `git init`
    let config_path = git_dir.join("config");
    if !config_path.exists() {
        fs::write(
            &config_path,
            "[core]\n\trepositoryformatversion = 0\n\tbare = false\n",
        )
        .map_err(|e| format!("Failed to write .git/config: {}", e))?;
    }

    // refs and objects directory structure (git expects these)
    for subdir in &["refs/heads", "refs/tags", "objects/info", "objects/pack"] {
        fs::create_dir_all(git_dir.join(subdir))
            .map_err(|e| format!("Failed to create .git/{}: {}", subdir, e))?;
    }

    // .gitignore at vault root (sibling to .git/, not inside it)
    let gitignore_path = vault_root.join(".gitignore");
    if !gitignore_path.exists() {
        fs::write(
            &gitignore_path,
            "# Orion vault isolation boundary - prevents SDK skill leakage\n*\n",
        )
        .map_err(|e| format!("Failed to write .gitignore: {}", e))?;
    }

    eprintln!(
        "[vault] Created .git isolation boundary at {}",
        git_dir.display()
    );

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_ensure_git_isolation_boundary_creates_structure() {
        let tmp = TempDir::new().unwrap();
        let vault_root = tmp.path();

        ensure_git_isolation_boundary(vault_root).unwrap();

        // Verify .git directory structure
        assert!(vault_root.join(".git").is_dir());
        assert!(vault_root.join(".git/HEAD").is_file());
        assert!(vault_root.join(".git/config").is_file());
        assert!(vault_root.join(".git/refs/heads").is_dir());
        assert!(vault_root.join(".git/refs/tags").is_dir());
        assert!(vault_root.join(".git/objects/info").is_dir());
        assert!(vault_root.join(".git/objects/pack").is_dir());

        // Verify HEAD content
        let head = fs::read_to_string(vault_root.join(".git/HEAD")).unwrap();
        assert_eq!(head, "ref: refs/heads/main\n");

        // Verify config content
        let config = fs::read_to_string(vault_root.join(".git/config")).unwrap();
        assert!(config.contains("repositoryformatversion = 0"));
        assert!(config.contains("bare = false"));

        // Verify .gitignore
        assert!(vault_root.join(".gitignore").is_file());
        let gitignore = fs::read_to_string(vault_root.join(".gitignore")).unwrap();
        assert!(gitignore.contains("*"));
    }

    #[test]
    fn test_ensure_git_isolation_boundary_preserves_existing_git() {
        let tmp = TempDir::new().unwrap();
        let vault_root = tmp.path();

        // Pre-create a .git with custom content
        let git_dir = vault_root.join(".git");
        fs::create_dir_all(&git_dir).unwrap();
        fs::write(git_dir.join("HEAD"), "ref: refs/heads/custom\n").unwrap();

        ensure_git_isolation_boundary(vault_root).unwrap();

        // Custom content should be preserved (function returns early)
        let head = fs::read_to_string(git_dir.join("HEAD")).unwrap();
        assert_eq!(head, "ref: refs/heads/custom\n");
    }

    #[test]
    fn test_ensure_git_isolation_boundary_preserves_existing_gitignore() {
        let tmp = TempDir::new().unwrap();
        let vault_root = tmp.path();

        // Pre-create a custom .gitignore
        fs::write(vault_root.join(".gitignore"), "custom-ignore\n").unwrap();

        ensure_git_isolation_boundary(vault_root).unwrap();

        // Custom .gitignore should be preserved
        let gitignore = fs::read_to_string(vault_root.join(".gitignore")).unwrap();
        assert_eq!(gitignore, "custom-ignore\n");
    }

    #[test]
    fn test_ensure_git_isolation_boundary_idempotent() {
        let tmp = TempDir::new().unwrap();
        let vault_root = tmp.path();

        // Call twice — second call should not error
        ensure_git_isolation_boundary(vault_root).unwrap();
        ensure_git_isolation_boundary(vault_root).unwrap();

        // Structure should still be intact
        assert!(vault_root.join(".git/HEAD").is_file());
        assert!(vault_root.join(".git/config").is_file());
        assert!(vault_root.join(".gitignore").is_file());
    }

    // --- CCW asset scaffolding tests ---

    #[test]
    fn ccw_assets_resolution_stays_inside_the_selected_runtime_root() {
        let tmp = TempDir::new().unwrap();
        let selected_root = tmp
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let bundled_assets = selected_root.join("sidecar").join("ccw").join("assets");
        fs::create_dir_all(&bundled_assets).unwrap();

        assert_eq!(
            resolve_ccw_assets_dir_from_root(&selected_root),
            Some(bundled_assets),
        );
    }

    #[cfg(unix)]
    #[test]
    fn ccw_assets_resolution_rejects_a_symlink_outside_the_runtime_root() {
        use std::os::unix::fs::symlink;

        let tmp = TempDir::new().unwrap();
        let selected_root = tmp
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let bundled_parent = selected_root.join("sidecar").join("ccw");
        let source_assets = tmp.path().join("source-checkout").join("assets");
        fs::create_dir_all(&bundled_parent).unwrap();
        fs::create_dir_all(&source_assets).unwrap();
        symlink(&source_assets, bundled_parent.join("assets")).unwrap();

        assert_eq!(resolve_ccw_assets_dir_from_root(&selected_root), None);
    }

    /// Create a mock assets directory that mirrors the structure of
    /// `sidecar/ccw/assets/` for testing.
    fn create_mock_assets(tmp: &std::path::Path) -> std::path::PathBuf {
        let assets = tmp.join("assets");

        // codex/ — AGENTS.md + agents/ + skills/
        let codex = assets.join("codex");
        fs::create_dir_all(codex.join("agents")).unwrap();
        fs::create_dir_all(codex.join("skills")).unwrap();
        fs::write(codex.join("AGENTS.md"), "# Codex Agents\n").unwrap();
        fs::write(codex.join("agents").join("planner.md"), "# Planner\n").unwrap();
        fs::write(codex.join("skills").join("review.md"), "# Review\n").unwrap();

        // gemini/
        let gemini = assets.join("gemini");
        fs::create_dir_all(&gemini).unwrap();
        fs::write(gemini.join("GEMINI.md"), "# Gemini Instructions\n").unwrap();

        // qwen/
        let qwen = assets.join("qwen");
        fs::create_dir_all(&qwen).unwrap();
        fs::write(qwen.join("QWEN.md"), "# Qwen Instructions\n").unwrap();

        // claude-cli/ — CLAUDE.md + agents/ + skills/ + commands/
        let claude_cli = assets.join("claude-cli");
        fs::create_dir_all(claude_cli.join("agents")).unwrap();
        fs::create_dir_all(claude_cli.join("skills")).unwrap();
        fs::create_dir_all(claude_cli.join("commands")).unwrap();
        fs::write(claude_cli.join("CLAUDE.md"), "# Claude CLI\n").unwrap();
        fs::write(
            claude_cli.join("agents").join("executor.md"),
            "# Executor\n",
        )
        .unwrap();

        // ccw-config/ — specs/, workflows/, personal/
        let ccw_config = assets.join("ccw-config");
        fs::create_dir_all(ccw_config.join("specs")).unwrap();
        fs::create_dir_all(ccw_config.join("workflows")).unwrap();
        fs::create_dir_all(ccw_config.join("personal")).unwrap();
        fs::write(
            ccw_config.join("specs").join("default.yaml"),
            "spec: default\n",
        )
        .unwrap();
        fs::write(
            ccw_config.join("workflows").join("build.yaml"),
            "workflow: build\n",
        )
        .unwrap();
        fs::write(
            ccw_config.join("personal").join("prefs.yaml"),
            "pref: default\n",
        )
        .unwrap();

        assets
    }

    /// Helper that calls ensure_ccw_assets with a controlled assets_dir
    /// by temporarily setting CARGO_MANIFEST_DIR context. Since we can't
    /// override env!() at runtime, we test the internal logic directly.
    fn scaffold_ccw_from(
        assets_dir: &std::path::Path,
        vault_root: &std::path::Path,
    ) -> Result<(), String> {
        // We can't easily override resolve_ccw_assets_dir() (it uses env!()),
        // so test copy_dir_recursive and the scaffolding logic directly.
        let ccw_dir = vault_root.join(".orion").join("ccw");
        fs::create_dir_all(&ccw_dir).map_err(|e| e.to_string())?;

        // Root-level files
        let agents_src = assets_dir.join("codex").join("AGENTS.md");
        let agents_dst = vault_root.join("AGENTS.md");
        if agents_src.exists() && !agents_dst.exists() {
            fs::copy(&agents_src, &agents_dst).map_err(|e| e.to_string())?;
        }

        let gemini_src = assets_dir.join("gemini").join("GEMINI.md");
        let gemini_dst = vault_root.join("GEMINI.md");
        if gemini_src.exists() && !gemini_dst.exists() {
            fs::copy(&gemini_src, &gemini_dst).map_err(|e| e.to_string())?;
        }

        let qwen_src = assets_dir.join("qwen").join("QWEN.md");
        let qwen_dst = vault_root.join("QWEN.md");
        if qwen_src.exists() && !qwen_dst.exists() {
            fs::copy(&qwen_src, &qwen_dst).map_err(|e| e.to_string())?;
        }

        // .codex/
        let codex_src = assets_dir.join("codex");
        let codex_dst = vault_root.join(".codex");
        if codex_src.exists() && !codex_dst.exists() {
            fs::create_dir_all(&codex_dst).map_err(|e| e.to_string())?;
            for entry in fs::read_dir(&codex_src).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                if entry.file_name() == "AGENTS.md" {
                    continue;
                }
                let src_path = entry.path();
                let dst_path = codex_dst.join(entry.file_name());
                if src_path.is_dir() {
                    copy_dir_recursive(&src_path, &dst_path)?;
                } else {
                    fs::copy(&src_path, &dst_path).map_err(|e| e.to_string())?;
                }
            }
        }

        // .orion/ccw/claude-cli/
        let claude_cli_src = assets_dir.join("claude-cli");
        let claude_cli_dst = ccw_dir.join("claude-cli");
        if claude_cli_src.exists() && !claude_cli_dst.exists() {
            copy_dir_recursive(&claude_cli_src, &claude_cli_dst)?;
        }

        // .orion/specs/ (first-class Orion concept — mirrors ensure_ccw_assets production path)
        let specs_src = assets_dir.join("ccw-config").join("specs");
        let specs_dst = vault_root.join(".orion").join("specs");
        let _ = fs::create_dir_all(&specs_dst);
        if specs_src.exists() && !specs_dst.join("default.yaml").exists() {
            copy_dir_recursive(&specs_src, &specs_dst)?;
        }

        // .orion/ccw/workflows/
        let workflows_src = assets_dir.join("ccw-config").join("workflows");
        let workflows_dst = ccw_dir.join("workflows");
        if workflows_src.exists() && !workflows_dst.exists() {
            copy_dir_recursive(&workflows_src, &workflows_dst)?;
        }

        // .orion/ccw/personal/
        let personal_src = assets_dir.join("ccw-config").join("personal");
        let personal_dst = ccw_dir.join("personal");
        if personal_src.exists() && !personal_dst.exists() {
            copy_dir_recursive(&personal_src, &personal_dst)?;
        }

        Ok(())
    }

    #[test]
    fn test_ccw_scaffolding_creates_all_assets() {
        let tmp = TempDir::new().unwrap();
        let assets_dir = create_mock_assets(tmp.path());

        let vault = TempDir::new().unwrap();
        let vault_root = vault.path();
        fs::create_dir_all(vault_root.join(".orion")).unwrap();

        scaffold_ccw_from(&assets_dir, vault_root).unwrap();

        // Root-level instruction files
        assert!(vault_root.join("AGENTS.md").is_file());
        assert!(vault_root.join("GEMINI.md").is_file());
        assert!(vault_root.join("QWEN.md").is_file());

        // Verify content
        let agents = fs::read_to_string(vault_root.join("AGENTS.md")).unwrap();
        assert_eq!(agents, "# Codex Agents\n");
        let gemini = fs::read_to_string(vault_root.join("GEMINI.md")).unwrap();
        assert_eq!(gemini, "# Gemini Instructions\n");

        // .codex/ directory (should NOT contain AGENTS.md)
        assert!(vault_root.join(".codex").is_dir());
        assert!(vault_root
            .join(".codex")
            .join("agents")
            .join("planner.md")
            .is_file());
        assert!(vault_root
            .join(".codex")
            .join("skills")
            .join("review.md")
            .is_file());
        assert!(
            !vault_root.join(".codex").join("AGENTS.md").exists(),
            "AGENTS.md should be at vault root, not inside .codex/"
        );

        // .orion/ccw/claude-cli/ (NOT vault/.claude/)
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("claude-cli")
            .is_dir());
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("claude-cli")
            .join("CLAUDE.md")
            .is_file());
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("claude-cli")
            .join("agents")
            .join("executor.md")
            .is_file());

        // .orion/ config dirs — specs migrated out of .orion/ccw/ to .orion/specs/
        assert!(vault_root
            .join(".orion")
            .join("specs")
            .join("default.yaml")
            .is_file());
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("workflows")
            .join("build.yaml")
            .is_file());
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("personal")
            .join("prefs.yaml")
            .is_file());

        // CRITICAL: vault/.claude/ must NOT exist
        assert!(
            !vault_root.join(".claude").exists(),
            "vault/.claude/ must never be created — Claude CLI assets go to .orion/ccw/claude-cli/"
        );
    }

    #[test]
    fn test_ccw_scaffolding_never_overwrites_user_edits() {
        let tmp = TempDir::new().unwrap();
        let assets_dir = create_mock_assets(tmp.path());

        let vault = TempDir::new().unwrap();
        let vault_root = vault.path();
        fs::create_dir_all(vault_root.join(".orion")).unwrap();

        // Pre-create files with user-customized content
        fs::write(vault_root.join("AGENTS.md"), "# My Custom Agents\n").unwrap();
        fs::write(vault_root.join("GEMINI.md"), "# My Gemini Config\n").unwrap();
        fs::write(vault_root.join("QWEN.md"), "# My Qwen Config\n").unwrap();

        // Pre-create .codex/ with user content
        fs::create_dir_all(vault_root.join(".codex")).unwrap();
        fs::write(vault_root.join(".codex").join("custom.md"), "user content").unwrap();

        // Pre-create .orion/ccw/claude-cli/ with user content
        let ccw_dir = vault_root.join(".orion").join("ccw");
        fs::create_dir_all(ccw_dir.join("claude-cli")).unwrap();
        fs::write(
            ccw_dir.join("claude-cli").join("CLAUDE.md"),
            "# User's Claude\n",
        )
        .unwrap();

        // Pre-create specs/ with user content
        fs::create_dir_all(ccw_dir.join("specs")).unwrap();
        fs::write(
            ccw_dir.join("specs").join("custom-spec.yaml"),
            "custom: true\n",
        )
        .unwrap();

        scaffold_ccw_from(&assets_dir, vault_root).unwrap();

        // Root files should keep user content
        assert_eq!(
            fs::read_to_string(vault_root.join("AGENTS.md")).unwrap(),
            "# My Custom Agents\n"
        );
        assert_eq!(
            fs::read_to_string(vault_root.join("GEMINI.md")).unwrap(),
            "# My Gemini Config\n"
        );
        assert_eq!(
            fs::read_to_string(vault_root.join("QWEN.md")).unwrap(),
            "# My Qwen Config\n"
        );

        // .codex/ should keep user content (directory existed, so nothing copied)
        assert_eq!(
            fs::read_to_string(vault_root.join(".codex").join("custom.md")).unwrap(),
            "user content"
        );
        // planner.md should NOT have been copied (directory already existed)
        assert!(!vault_root
            .join(".codex")
            .join("agents")
            .join("planner.md")
            .exists());

        // claude-cli/ should keep user content (directory existed)
        assert_eq!(
            fs::read_to_string(ccw_dir.join("claude-cli").join("CLAUDE.md")).unwrap(),
            "# User's Claude\n"
        );

        // specs/ should keep user content
        assert_eq!(
            fs::read_to_string(ccw_dir.join("specs").join("custom-spec.yaml")).unwrap(),
            "custom: true\n"
        );
    }

    #[test]
    fn test_ccw_scaffolding_idempotent() {
        let tmp = TempDir::new().unwrap();
        let assets_dir = create_mock_assets(tmp.path());

        let vault = TempDir::new().unwrap();
        let vault_root = vault.path();
        fs::create_dir_all(vault_root.join(".orion")).unwrap();

        // Run twice — second call should be a no-op (everything already exists)
        scaffold_ccw_from(&assets_dir, vault_root).unwrap();
        scaffold_ccw_from(&assets_dir, vault_root).unwrap();

        // All assets should still be present and correct
        assert!(vault_root.join("AGENTS.md").is_file());
        assert!(vault_root.join("GEMINI.md").is_file());
        assert!(vault_root.join("QWEN.md").is_file());
        assert!(vault_root
            .join(".codex")
            .join("agents")
            .join("planner.md")
            .is_file());
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("claude-cli")
            .join("CLAUDE.md")
            .is_file());
    }

    #[test]
    fn test_copy_dir_recursive_creates_nested_structure() {
        let tmp = TempDir::new().unwrap();

        // Create source with nested dirs
        let src = tmp.path().join("src");
        fs::create_dir_all(src.join("a").join("b")).unwrap();
        fs::write(src.join("top.txt"), "top").unwrap();
        fs::write(src.join("a").join("mid.txt"), "mid").unwrap();
        fs::write(src.join("a").join("b").join("deep.txt"), "deep").unwrap();

        let dst = tmp.path().join("dst");
        copy_dir_recursive(&src, &dst).unwrap();

        assert_eq!(fs::read_to_string(dst.join("top.txt")).unwrap(), "top");
        assert_eq!(
            fs::read_to_string(dst.join("a").join("mid.txt")).unwrap(),
            "mid"
        );
        assert_eq!(
            fs::read_to_string(dst.join("a").join("b").join("deep.txt")).unwrap(),
            "deep"
        );
    }

    #[cfg(unix)]
    #[test]
    fn test_copy_dir_recursive_rejects_nested_symlinks() {
        use std::os::unix::fs::symlink;

        let tmp = TempDir::new().unwrap();
        let src = tmp.path().join("src");
        let outside = tmp.path().join("source-checkout.txt");
        fs::create_dir_all(src.join("nested")).unwrap();
        fs::write(&outside, "source bytes").unwrap();
        symlink(&outside, src.join("nested").join("escaped.txt")).unwrap();

        let error = copy_dir_recursive(&src, &tmp.path().join("dst")).unwrap_err();
        assert!(error.contains("Refusing symlink"));
    }

    #[cfg(unix)]
    #[test]
    fn test_asset_tree_validation_rejects_a_symlinked_root() {
        use std::os::unix::fs::symlink;

        let tmp = TempDir::new().unwrap();
        let real_assets = tmp.path().join("source-checkout-assets");
        let linked_assets = tmp.path().join("assets");
        fs::create_dir_all(&real_assets).unwrap();
        symlink(&real_assets, &linked_assets).unwrap();

        assert!(validate_asset_tree_has_no_symlinks(&linked_assets).is_err());
        assert!(copy_dir_recursive(&linked_assets, &tmp.path().join("dst")).is_err());
    }

    #[test]
    fn test_ensure_ccw_assets_with_real_assets_dir() {
        // Integration test: use the actual bundled assets from the repo.
        // This test only runs if the assets directory exists (i.e., in dev).
        let dev_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let assets_dir = dev_root.join("sidecar").join("ccw").join("assets");
        if !assets_dir.exists() {
            eprintln!("Skipping test_ensure_ccw_assets_with_real_assets_dir: assets dir not found");
            return;
        }

        let vault = TempDir::new().unwrap();
        let vault_root = vault.path();
        fs::create_dir_all(vault_root.join(".orion")).unwrap();

        scaffold_ccw_from(&assets_dir, vault_root).unwrap();

        // Verify key files from actual assets
        assert!(vault_root.join("AGENTS.md").is_file());
        assert!(vault_root.join("GEMINI.md").is_file());
        assert!(vault_root.join("QWEN.md").is_file());
        assert!(vault_root.join(".codex").is_dir());
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("claude-cli")
            .is_dir());
        assert!(vault_root
            .join(".orion")
            .join("ccw")
            .join("claude-cli")
            .join("CLAUDE.md")
            .is_file());

        // CRITICAL: no vault/.claude/ created
        assert!(!vault_root.join(".claude").exists());
    }
}
