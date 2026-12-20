//! Vault Migration
//! Phase 12: Migrate flat ~/Orion/ layout to vault-based ~/Orion/vaults/{uid}/.
//!
//! Handles first-time upgrade from the legacy single-user layout where PARA
//! content lived at ~/Orion/{Projects,Areas,...} to the vault-per-user layout
//! where each user gets ~/Orion/vaults/{uid}/{Projects,Areas,...}.
//!
//! Also migrates:
//! - orion.db from app_data/ to app_data/profiles/{uid}/ (COPY, preserves backup)
//! - sdk-sessions/ from app_data/ to app_data/profiles/{uid}/sdk-sessions/
//! - context/ from app_data/ to app_data/profiles/{uid}/context/

use serde::Serialize;
use std::fs;
use std::path::Path;

/// Result of a vault migration operation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationResult {
    /// Whether any content was actually migrated
    pub migrated: bool,
    /// Number of PARA directories moved
    pub dirs_moved: u32,
    /// Whether the database was copied
    pub db_copied: bool,
    /// Warning messages (non-fatal issues)
    pub warnings: Vec<String>,
}

/// PARA directories that should be migrated from legacy root to vault.
const PARA_DIRS: &[&str] = &[
    "Projects",
    "Areas",
    "Resources",
    "Archive",
    "Inbox",
    ".orion",
    "memories",
    "04-media",
    "skills",
];

/// Check if legacy ~/Orion/ has PARA content that needs migration.
///
/// Returns true if:
/// 1. Legacy ~/Orion/Projects/ exists and has entries
/// 2. The target vault's Projects/ directory is empty (no prior migration)
pub fn check_migration_needed(orion_home: &Path, vault_root: &Path) -> bool {
    let legacy_projects = orion_home.join("Projects");
    let vault_projects = vault_root.join("Projects");

    // Legacy must exist with content
    let has_legacy_content = legacy_projects.exists()
        && fs::read_dir(&legacy_projects)
            .map(|mut entries| entries.any(|e| {
                e.ok()
                    .map(|e| !e.file_name().to_string_lossy().starts_with('.'))
                    .unwrap_or(false)
            }))
            .unwrap_or(false);

    if !has_legacy_content {
        return false;
    }

    // Vault Projects must be empty or not exist (no prior migration)
    let vault_is_empty = !vault_projects.exists()
        || fs::read_dir(&vault_projects)
            .map(|mut entries| !entries.any(|e| {
                e.ok()
                    .map(|e| !e.file_name().to_string_lossy().starts_with('.'))
                    .unwrap_or(false)
            }))
            .unwrap_or(true);

    vault_is_empty
}

/// Migrate flat ~/Orion/ layout to vault structure.
///
/// Moves Projects, Areas, Resources, Archive, Inbox, .orion, memories,
/// 04-media, skills from ~/Orion/ to ~/Orion/vaults/{uid}/.
///
/// Also copies orion.db to profiles/{uid}/orion.db (backup preserved).
/// Moves sdk-sessions/ and context/ to profiles/{uid}/ (same-volume rename).
pub fn migrate_to_vault(
    orion_home: &Path,
    vault_root: &Path,
    profile_root: &Path,
    app_data: &Path,
) -> Result<MigrationResult, String> {
    let mut result = MigrationResult {
        migrated: false,
        dirs_moved: 0,
        db_copied: false,
        warnings: Vec::new(),
    };

    // Ensure vault root exists
    fs::create_dir_all(vault_root)
        .map_err(|e| format!("Failed to create vault root: {}", e))?;

    // Move PARA directories
    for dir_name in PARA_DIRS {
        let src = orion_home.join(dir_name);
        let dst = vault_root.join(dir_name);

        if !src.exists() {
            continue;
        }

        if dst.exists() {
            // Check if destination already has content (don't overwrite)
            let has_content = fs::read_dir(&dst)
                .map(|mut entries| entries.any(|e| {
                    e.ok()
                        .map(|e| !e.file_name().to_string_lossy().starts_with('.'))
                        .unwrap_or(false)
                }))
                .unwrap_or(false);

            if has_content {
                result.warnings.push(format!(
                    "{} already has content in vault, skipping",
                    dir_name
                ));
                continue;
            }

            // Destination exists but is empty — remove it so rename can succeed
            if let Err(e) = fs::remove_dir(&dst) {
                result.warnings.push(format!(
                    "Could not remove empty {}: {}. Skipping.",
                    dir_name, e
                ));
                continue;
            }
        }

        // Try rename first (fast, atomic, same-volume)
        match fs::rename(&src, &dst) {
            Ok(()) => {
                result.dirs_moved += 1;
                eprintln!("[vault-migration] Moved {} -> {}", src.display(), dst.display());
            }
            Err(e) => {
                // Cross-device rename fails — fall back to copy+delete
                result.warnings.push(format!(
                    "Rename failed for {} ({}), attempting copy",
                    dir_name, e
                ));
                match copy_dir_recursive(&src, &dst) {
                    Ok(()) => {
                        // Delete source after successful copy
                        if let Err(del_err) = fs::remove_dir_all(&src) {
                            result.warnings.push(format!(
                                "Copied {} but failed to delete source: {}",
                                dir_name, del_err
                            ));
                        }
                        result.dirs_moved += 1;
                    }
                    Err(copy_err) => {
                        result.warnings.push(format!(
                            "Failed to copy {}: {}",
                            dir_name, copy_err
                        ));
                    }
                }
            }
        }
    }

    // Copy orion.db from app_data/ to profiles/{uid}/orion.db
    //
    // The profile DB may already exist as an empty schema-only file (created
    // by prior setActiveVault + DatabaseProvider runs). In that case, replace
    // it with the legacy DB that has actual user data. We detect this by
    // comparing file sizes: the legacy DB (with data) is much larger than
    // an empty schema-only DB.
    let legacy_db = app_data.join("orion.db");
    let profile_db = profile_root.join("orion.db");
    if legacy_db.exists() {
        let legacy_size = fs::metadata(&legacy_db).map(|m| m.len()).unwrap_or(0);
        let profile_size = fs::metadata(&profile_db).map(|m| m.len()).unwrap_or(0);

        // Copy if profile DB doesn't exist OR is smaller than legacy (schema-only)
        if !profile_db.exists() || (legacy_size > profile_size && legacy_size > 1_000_000) {
            fs::create_dir_all(profile_root)
                .map_err(|e| format!("Failed to create profile dir: {}", e))?;

            // Remove stale WAL/SHM files before overwriting the DB —
            // SQLite would try to replay the old WAL against the new data and corrupt it
            for ext in &["-wal", "-shm"] {
                let wal_path = profile_db.with_extension(
                    format!("db{}", ext)
                );
                if wal_path.exists() {
                    let _ = fs::remove_file(&wal_path);
                }
            }

            match fs::copy(&legacy_db, &profile_db) {
                Ok(bytes) => {
                    result.db_copied = true;
                    eprintln!(
                        "[vault-migration] Copied orion.db ({} bytes) to {}",
                        bytes,
                        profile_db.display()
                    );
                }
                Err(e) => {
                    result.warnings.push(format!("Failed to copy orion.db: {}", e));
                }
            }
            // Keep legacy db as backup — do NOT delete
        } else {
            eprintln!(
                "[vault-migration] Profile DB already has data ({}B >= legacy {}B), skipping copy",
                profile_size, legacy_size
            );
        }
    }

    // Move sdk-sessions/ from app_data to profiles/{uid}/sdk-sessions/
    let sdk_src = app_data.join("sdk-sessions");
    let sdk_dst = profile_root.join("sdk-sessions");
    move_if_exists(&sdk_src, &sdk_dst, "sdk-sessions", &mut result.warnings);

    // Move context/ from app_data to profiles/{uid}/context/
    let ctx_src = app_data.join("context");
    let ctx_dst = profile_root.join("context");
    move_if_exists(&ctx_src, &ctx_dst, "context", &mut result.warnings);

    result.migrated = result.dirs_moved > 0 || result.db_copied;

    eprintln!(
        "[vault-migration] Complete: {} dirs moved, db_copied={}, warnings={}",
        result.dirs_moved,
        result.db_copied,
        result.warnings.len()
    );

    Ok(result)
}

/// Move a directory if the source exists and destination doesn't have content.
fn move_if_exists(src: &Path, dst: &Path, label: &str, warnings: &mut Vec<String>) {
    if !src.exists() {
        return;
    }
    if dst.exists() {
        // Check if destination already has content
        let has_content = fs::read_dir(dst)
            .map(|entries| entries.count() > 0)
            .unwrap_or(false);
        if has_content {
            warnings.push(format!("{} already exists in profile, skipping", label));
            return;
        }
        let _ = fs::remove_dir(dst);
    }
    if let Err(e) = fs::rename(src, dst) {
        warnings.push(format!("Failed to move {}: {}", label, e));
    } else {
        eprintln!("[vault-migration] Moved {} -> {}", src.display(), dst.display());
    }
}

/// Recursively copy a directory tree.
/// Used as fallback when fs::rename fails (cross-device moves).
fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst)
        .map_err(|e| format!("mkdir {}: {}", dst.display(), e))?;

    for entry in fs::read_dir(src)
        .map_err(|e| format!("readdir {}: {}", src.display(), e))?
    {
        let entry = entry.map_err(|e| format!("entry: {}", e))?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());

        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("copy {}: {}", src_path.display(), e))?;
        }
    }

    Ok(())
}
