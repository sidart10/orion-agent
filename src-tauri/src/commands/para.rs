/// PARA Filesystem Commands
/// Story 4.17: Archive Completed Items
/// Phase 0.5: Rust Wiring for PARA Sync
///
/// Tauri IPC commands for PARA filesystem operations that cannot be done
/// from the frontend due to security sandbox restrictions.
///
/// # Security
/// All paths are validated to ensure they're within the user's home directory
/// and contain "Orion" to prevent directory traversal attacks.
///
/// # Limitations
/// - `fs::rename` fails across different filesystems/volumes. If source and
///   destination are on different volumes, the operation will fail. Consider
///   using a copy+delete approach if cross-volume moves are needed.

use chrono::{self, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use std::fs;
use std::path::Path;
use tauri::State;
use crate::db::DbState;
use crate::vault::paths::get_orion_home_from_env;

/// Validate that a path is within the Orion directory structure
/// Returns an error if the path appears to be outside expected boundaries
///
/// Issue #5 (P2): Strengthened with canonicalize() to prevent symlink escapes.
/// For new files that don't exist yet, validates the parent directory instead.
fn validate_orion_path(path: &str, label: &str) -> Result<(), String> {
    let path_buf = std::path::Path::new(path);

    // For non-existent files (new writes), validate parent directory instead
    // CRITICAL: canonicalize() fails if path doesn't exist yet
    let validate_target = if path_buf.exists() {
        path_buf.to_path_buf()
    } else {
        path_buf
            .parent()
            .ok_or_else(|| format!("{} path has no parent directory", label))?
            .to_path_buf()
    };

    // Resolve symlinks and normalize the path
    let canonical = validate_target
        .canonicalize()
        .map_err(|e| format!("{} path invalid: {}", label, e))?;

    // Get vault-aware Orion root (~/Orion/vaults/{uid}/ when signed in)
    let vault_root = get_orion_home_from_env();
    // Also allow legacy ~/Orion/ base for backward compatibility
    let orion_base = dirs::home_dir()
        .ok_or_else(|| "Could not determine home directory".to_string())?
        .join("Orion");

    // Verify the canonical path is within vault root OR top-level ~/Orion/
    if !canonical.starts_with(&vault_root) && !canonical.starts_with(&orion_base) {
        return Err(format!(
            "{} path must be within Orion: {}",
            label, path
        ));
    }

    Ok(())
}

/// Move a directory from one location to another
/// Used for archiving projects/areas to YYYY-MM subdirectories
///
/// # Arguments
/// * `from` - Source directory path (must be within Orion directory)
/// * `to` - Destination directory path (must be within Orion directory)
///
/// # Errors
/// - Returns error if source doesn't exist
/// - Returns error if paths are outside Orion directory
/// - Returns error if move fails (including cross-filesystem moves)
#[tauri::command]
pub fn para_move_directory(from: String, to: String) -> Result<(), String> {
    // Validate paths are within expected directory structure
    validate_orion_path(&from, "Source")?;
    validate_orion_path(&to, "Destination")?;

    let from_path = Path::new(&from);
    let to_path = Path::new(&to);

    // Verify source exists
    if !from_path.exists() {
        return Err(format!("Source path does not exist: {}", from));
    }

    // Create parent directories if needed
    if let Some(parent) = to_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directories: {}", e))?;
    }

    // Perform atomic rename/move
    // NOTE: This fails across different filesystems. If cross-volume support
    // is needed, implement copy+delete instead.
    fs::rename(from_path, to_path).map_err(|e| {
        if e.raw_os_error() == Some(18) {
            // EXDEV: Cross-device link
            format!(
                "Cannot move across different volumes. Source and destination must be on the same filesystem: {}",
                e
            )
        } else {
            format!("Failed to move directory: {}", e)
        }
    })
}

/// Create a directory (and all parent directories)
/// Used for creating archive/projects/YYYY-MM/ structure
///
/// # Arguments
/// * `path` - Directory path to create (must be within Orion directory)
///
/// # Errors
/// - Returns error if path is outside Orion directory
/// - Returns error if directory creation fails
#[tauri::command]
pub fn para_create_directory(path: String) -> Result<(), String> {
    // Validate path is within expected directory structure
    validate_orion_path(&path, "Directory")?;

    fs::create_dir_all(&path).map_err(|e| format!("Failed to create directory: {}", e))
}

/// The two manifest filenames a project bundle may carry: the new `index.md`
/// (frontmatter fence + markdown body) and the legacy `_meta.yaml`.
const PROJECT_MANIFEST_NAMES: [&str; 2] = ["index.md", "_meta.yaml"];

/// Pure helper: classify a stored `para_projects.path` into its bundle
/// DIRECTORY plus (when the stored value was a manifest FILE) the manifest
/// filename to operate on.
///
/// `para_projects.path` is converging from the manifest FILE path
/// (legacy: `<dir>/_meta.yaml`) to the bundle DIRECTORY path (`<dir>`). This
/// helper makes consumers DIR-aware while keeping FULL back-compat:
///
/// - stored `<dir>/_meta.yaml`  → `(<dir>, Some("_meta.yaml"))` (legacy file-row)
/// - stored `<dir>/index.md`    → `(<dir>, Some("index.md"))`   (future file-row)
/// - stored `<dir>`             → `(<dir>, None)`                (dir-row — FS resolves the manifest)
///
/// Returns `None` only when the path has no final component (e.g. `/` or empty).
/// Pure (no FS / no DB) so it is unit-testable; the `None` (dir-row) case leaves
/// the actual manifest lookup to the FS-aware caller.
fn classify_stored_project_path(stored: &Path) -> Option<(std::path::PathBuf, Option<String>)> {
    let file_name = stored.file_name().and_then(|s| s.to_str())?;

    if PROJECT_MANIFEST_NAMES.contains(&file_name) {
        // File-path row: the directory is the parent; remember the manifest name.
        let dir = stored.parent()?.to_path_buf();
        Some((dir, Some(file_name.to_string())))
    } else {
        // Already a directory path.
        Some((stored.to_path_buf(), None))
    }
}

/// Pure helper for `sync_para_entity`: collapse a manifest FILE path to its
/// bundle DIRECTORY so the returned `path` matches the canonical post-0054 row.
///
/// `sync_para_entity` used to return the manifest FILE path verbatim
/// (`<dir>/_meta.yaml` or `<dir>/index.md`), but the frontend `useParaSync`
/// upsert keys `ON CONFLICT(path)` against the bundle DIR row — so the FILE path
/// never collided and a DUPLICATE row was inserted on every boot scan (VAL-B1a).
///
/// - `…/<slug>/_meta.yaml` → `…/<slug>` (strip the manifest basename)
/// - `…/<slug>/index.md`   → `…/<slug>` (strip the manifest basename)
/// - any OTHER path (e.g. a contact/inbox file `…/contacts/jane-doe.yaml`,
///   which IS the file itself, not a project manifest) → UNCHANGED
///
/// Handles BOTH POSIX `/` and Windows `\` separators regardless of host OS, and
/// reuses `PROJECT_MANIFEST_NAMES` for the basename check. Pure (no FS / no DB)
/// so it is unit-testable.
fn bundle_dir_for_sync(stored: &str) -> String {
    // Split off the final path component on either separator.
    if let Some(sep_idx) = stored.rfind(['/', '\\']) {
        let basename = &stored[sep_idx + 1..];
        if PROJECT_MANIFEST_NAMES.contains(&basename) {
            // Strip the manifest basename (and its trailing separator) → parent DIR.
            return stored[..sep_idx].to_string();
        }
    }
    // Not a manifest file (or no separator) — pass through unchanged.
    stored.to_string()
}

/// FS-aware resolver: given a stored `para_projects.path` (dir-row OR legacy
/// file-row), return the project DIRECTORY plus the manifest filename to operate
/// on. File-rows carry the manifest name explicitly; dir-rows resolve it from
/// the FS, preferring the new `index.md` over the legacy `_meta.yaml`.
///
/// Errors carry NO absolute path (sec-002, CWE-209) — they are surfaced to the
/// frontend. Full paths are logged locally by the caller.
fn resolve_project_folder_and_manifest(
    stored: &Path,
) -> Result<(std::path::PathBuf, String), String> {
    let (folder, manifest_name_hint) = classify_stored_project_path(stored)
        .ok_or_else(|| "Project metadata path is invalid".to_string())?;

    let manifest_file_name = match manifest_name_hint {
        Some(name) => name,
        None => PROJECT_MANIFEST_NAMES
            .iter()
            .find(|name| folder.join(name).exists())
            .map(|name| name.to_string())
            .ok_or_else(|| "Project metadata file not found".to_string())?,
    };

    Ok((folder, manifest_file_name))
}

/// Pure helper: rewrite a project manifest's `name` + `slug` + `updated_at`
/// while PRESERVING the markdown body byte-for-byte on `index.md`.
///
/// Routes through the block-aware splitter:
/// - **`index.md`** (leading `---` fence + markdown body): only the FENCE is
///   parsed + mutated, then re-wrapped as `---\n{fence}---\n{body}` with the
///   ORIGINAL body re-attached untouched. The markdown body is never parsed and
///   never clobbered.
/// - **legacy `_meta.yaml`** (no fence): whole-file parse + rewrite, exactly as
///   the pre-migration behavior.
///
/// Extracted as a pure (no DB / no FS) function so the split/recombine logic is
/// unit-testable.
fn rewrite_project_manifest(
    meta_src: &str,
    new_name: &str,
    new_slug: &str,
    now: &str,
) -> Result<String, String> {
    let split = crate::para::frontmatter::split_frontmatter(meta_src);
    let (yaml_src, manifest_body): (String, Option<String>) = match split.frontmatter {
        Some(fence) => (fence, Some(split.body)),
        None => (meta_src.to_string(), None),
    };

    let mut meta_value: serde_yaml::Value = serde_yaml::from_str(&yaml_src)
        .map_err(|e| format!("Project _meta.yaml parse error: {}", e))?;

    if let serde_yaml::Value::Mapping(ref mut map) = meta_value {
        map.insert(
            serde_yaml::Value::String("name".to_string()),
            serde_yaml::Value::String(new_name.to_string()),
        );
        map.insert(
            serde_yaml::Value::String("slug".to_string()),
            serde_yaml::Value::String(new_slug.to_string()),
        );
        map.insert(
            serde_yaml::Value::String("updated_at".to_string()),
            serde_yaml::Value::String(now.to_string()),
        );
    }

    let yaml = serde_yaml::to_string(&meta_value)
        .map_err(|e| format!("Project metadata serialization error: {}", e))?;

    Ok(match manifest_body {
        // `index.md` shape: re-wrap the mutated fence and re-attach the ORIGINAL
        // markdown body untouched. `to_string` ends with `\n`, so this yields a
        // valid `---\n<keys>\n---\n<body>` document.
        Some(body) => format!("---\n{}---\n{}", yaml, body),
        // legacy `_meta.yaml` shape: whole-file rewrite, as before.
        None => yaml,
    })
}

/// Rename a PARA project.
///
/// A project's identity is the random `id` (`proj_…`), NOT its name or path —
/// so renaming keeps the `id` stable and sessions, which link to a project via
/// `conversations.project_id` (never name/path), keep resolving with ZERO
/// session-row updates required.
///
/// The stored `para_projects.path` is converging to the bundle DIRECTORY
/// (legacy rows hold the `_meta.yaml` / `index.md` FILE path). This command is
/// DIR-aware with FULL back-compat: `classify_stored_project_path` resolves
/// either shape to the project folder, the manifest filename is resolved inside
/// it (file-rows carry it; dir-rows prefer `index.md` then `_meta.yaml`), and
/// the DB row is re-persisted with the DIR path (the convergence target).
///
/// This command performs three coupled mutations:
/// 1. Renames the on-disk project folder `Projects/<oldSlug>/` →
///    `Projects/<newSlug>/` (only when the slug actually changes), reusing the
///    validated, vault-bounded `para_move_directory` move.
/// 2. Rewrites the manifest (`name` + `slug` + `updated_at`), preserving the
///    `index.md` markdown body byte-for-byte (whole-file for legacy `_meta.yaml`).
/// 3. Updates the `para_projects` DB row (`name` + `path` = bundle DIR +
///    `updated_at`).
///
/// Atomicity (filesystem-coupling pattern): the DB UPDATE runs inside an
/// `unchecked_transaction`; the folder move + manifest write happen BEFORE
/// `commit()`. Any failure returns `Err` → the tx drops (RAII rollback) and the
/// folder move is reverted best-effort, so there is no partial-rename window.
///
/// `new_slug` is the caller-computed `slugify(new_name)` (the SAME helper used
/// at create time) — kept in ONE place (the frontend) so folder naming cannot
/// drift between create and rename. It is validated here to be a single, clean
/// path segment as defense against traversal.
#[tauri::command]
pub fn rename_project(
    db: State<'_, DbState>,
    project_id: String,
    new_name: String,
    new_slug: String,
) -> Result<(), String> {
    let new_name = new_name.trim().to_string();
    if new_name.is_empty() {
        return Err("Project name cannot be empty".to_string());
    }
    // Cap display-name length: an unbounded name is persisted to the DB +
    // `_meta.yaml` and rendered as a single-line row label across the sidebar,
    // so a multi-MB string is a local DoS / UI-hang vector (sec-001, CWE-400).
    // The slug is implicitly bounded by slugify; the display name was not.
    if new_name.chars().count() > 255 {
        return Err("Project name too long (max 255 characters)".to_string());
    }
    if new_slug.is_empty()
        || new_slug == "."
        || new_slug.contains('/')
        || new_slug.contains('\\')
        || new_slug.contains("..")
    {
        return Err(format!("Invalid project slug: '{}'", new_slug));
    }

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // 1. Resolve the project's current stored `path` from the DB. This is the
    //    bundle DIRECTORY for fresh rows and the manifest FILE (`_meta.yaml` /
    //    `index.md`) for legacy rows — `classify_stored_project_path` resolves
    //    both shapes to the project folder (back-compat).
    let stored_path: String = conn
        .query_row(
            "SELECT path FROM para_projects WHERE id = ?1",
            rusqlite::params![&project_id],
            |row| row.get(0),
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                format!("Project not found: {}", project_id)
            }
            other => format!("Failed to look up project: {}", other),
        })?;

    // sec-002 (CWE-209): keep absolute paths / the vault `{uid}` segment OUT of
    // the Result<_, String> messages that surface to the frontend (and possibly
    // telemetry). Log the full path locally; return a path-free message.
    let (old_folder, manifest_file_name) =
        resolve_project_folder_and_manifest(Path::new(&stored_path)).map_err(|e| {
            eprintln!("[para] rename_project: cannot resolve project folder for {stored_path}: {e}");
            e
        })?;
    let old_manifest_path = old_folder.join(&manifest_file_name);

    let projects_dir = old_folder
        .parent()
        .ok_or_else(|| {
            eprintln!(
                "[para] rename_project: project folder has no parent: {}",
                old_folder.display()
            );
            "Project folder path is invalid".to_string()
        })?
        .to_path_buf();

    let new_folder = projects_dir.join(&new_slug);
    let folder_changed = new_folder != old_folder;

    let manifest_to_update = if folder_changed {
        new_folder.join(&manifest_file_name)
    } else {
        old_manifest_path.clone()
    };
    // Persist the bundle DIRECTORY as the DB `path` (the convergence target),
    // NOT the manifest file — same value `getProjectDir()` resolves to.
    let final_dir = if folder_changed {
        new_folder.clone()
    } else {
        old_folder.clone()
    };
    let final_dir_path = final_dir.to_string_lossy().to_string();

    // 1.5. Refuse to clobber a different project's folder (mirrors the
    //      para_projects.path UNIQUE index; caught here for a clearer message).
    if folder_changed && new_folder.exists() {
        return Err(format!(
            "A project folder named '{}' already exists. Rename aborted.",
            new_slug
        ));
    }

    let now = Utc::now().to_rfc3339();

    // 2. Read + parse the existing manifest up front so a missing/corrupt file
    //    fails BEFORE any mutation. The full rewritten contents are computed
    //    here (pure); the only side effect remaining for step 5 is the write.
    let meta_src = fs::read_to_string(&old_manifest_path).map_err(|e| {
        // io::Error Display includes the absolute path — log it, don't return it.
        eprintln!("[para] rename_project: failed to read manifest: {e}");
        "Failed to read project metadata".to_string()
    })?;
    let new_meta_contents = rewrite_project_manifest(&meta_src, &new_name, &new_slug, &now)?;

    // 3. Update the DB row inside a transaction so it rolls back if the
    //    filesystem operations below fail.
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to open transaction: {}", e))?;

    let rows = tx
        .execute(
            "UPDATE para_projects SET name = ?1, path = ?2, updated_at = ?3 WHERE id = ?4",
            rusqlite::params![&new_name, &final_dir_path, &now, &project_id],
        )
        .map_err(|e| format!("Failed to update project row: {}", e))?;
    if rows == 0 {
        return Err(format!("Project not found: {}", project_id));
    }

    // 4. Move the project folder (only when the slug changed) BEFORE commit.
    if folder_changed {
        // Reuse the validated, atomic, vault-bounded move.
        para_move_directory(
            old_folder.to_string_lossy().to_string(),
            new_folder.to_string_lossy().to_string(),
        )?; // Err → tx drops (DB rollback), folder untouched.
    }

    // 5. Rewrite the manifest (name + slug + updated_at) at its (possibly new)
    //    location. The contents were computed in step 2 (fence-preserving for
    //    `index.md`, whole-file for legacy `_meta.yaml`). On failure, revert
    //    the folder move best-effort then bail.
    let write_result = fs::write(&manifest_to_update, &new_meta_contents).map_err(|e| {
        // io::Error Display includes the absolute path (sec-002) — log it.
        eprintln!("[para] rename_project: failed to write manifest: {e}");
        "Failed to write project metadata".to_string()
    });
    if let Err(e) = write_result {
        if folder_changed {
            let _ = fs::rename(&new_folder, &old_folder); // best-effort revert
        }
        return Err(e); // tx drops → DB rollback
    }

    // 6. Commit the DB update last.
    if let Err(e) = tx.commit() {
        if folder_changed {
            let _ = fs::rename(&new_folder, &old_folder); // best-effort revert
        }
        return Err(format!("Failed to commit project rename: {}", e));
    }

    println!(
        "[para] Renamed project {} -> \"{}\" (slug: {})",
        project_id, new_name, new_slug
    );
    Ok(())
}

// =============================================================================
// Phase 0.5: PARA Sync Command
// =============================================================================

// =============================================================================
// PARA Search Command (Gap #3)
// =============================================================================

/// Result from a PARA FTS5 search query
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParaSearchResult {
    pub entity_type: String,
    pub entity_id: String,
    pub name: String,
    pub snippet: String,
    pub rank: f64,
}

/// Search PARA entities using FTS5 full-text search
///
/// Queries the para_fts5 virtual table and returns matching entities
/// with highlighted snippets.
///
/// # Arguments
/// * `query` - FTS5 query string (supports AND, OR, NOT, phrases, prefix*)
/// * `entity_types` - Optional filter for specific entity types
/// * `max_results` - Maximum results to return (default: 50)
///
/// # Returns
/// * `Vec<ParaSearchResult>` with matching entities sorted by rank
///
/// # Errors
/// - Returns error if database query fails
/// - Returns error if FTS5 syntax is invalid
#[tauri::command]
pub fn para_search(
    query: String,
    entity_types: Option<Vec<String>>,
    max_results: Option<i64>,
) -> Result<Vec<ParaSearchResult>, String> {
    // Get active database path (vault-aware)
    let db_path = crate::db::get_active_db_path()?;

    // Open read-only connection with busy_timeout
    let conn = crate::db::open_readonly_with_pragmas(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    let limit = max_results.unwrap_or(50);

    // Build query - filter by entity types if provided
    let (sql, params): (String, Vec<Box<dyn rusqlite::ToSql>>) = if let Some(ref types) = entity_types {
        if types.is_empty() {
            // No filter, search all
            (
                r#"
                SELECT entity_type, entity_id, name,
                       snippet(para_fts5, 3, '<mark>', '</mark>', '...', 64) as snippet,
                       rank
                FROM para_fts5
                WHERE para_fts5 MATCH ?1
                ORDER BY rank
                LIMIT ?2
                "#.to_string(),
                vec![Box::new(query.clone()), Box::new(limit)],
            )
        } else {
            // Filter by entity types
            let placeholders: Vec<String> = types.iter().enumerate().map(|(i, _)| format!("?{}", i + 3)).collect();
            let sql = format!(
                r#"
                SELECT entity_type, entity_id, name,
                       snippet(para_fts5, 3, '<mark>', '</mark>', '...', 64) as snippet,
                       rank
                FROM para_fts5
                WHERE para_fts5 MATCH ?1
                  AND entity_type IN ({})
                ORDER BY rank
                LIMIT ?2
                "#,
                placeholders.join(", ")
            );
            let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(query.clone()), Box::new(limit)];
            for t in types {
                params.push(Box::new(t.clone()));
            }
            (sql, params)
        }
    } else {
        // No filter, search all
        (
            r#"
            SELECT entity_type, entity_id, name,
                   snippet(para_fts5, 3, '<mark>', '</mark>', '...', 64) as snippet,
                   rank
            FROM para_fts5
            WHERE para_fts5 MATCH ?1
            ORDER BY rank
            LIMIT ?2
            "#.to_string(),
            vec![Box::new(query.clone()), Box::new(limit)],
        )
    };

    // Execute query
    let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)
        .map_err(|e| format!("Query preparation failed: {}", e))?;

    let results = stmt
        .query_map(params_refs.as_slice(), |row| {
            Ok(ParaSearchResult {
                entity_type: row.get(0)?,
                entity_id: row.get(1)?,
                name: row.get(2)?,
                snippet: row.get(3)?,
                rank: row.get(4)?,
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Result collection failed: {}", e))?;

    #[cfg(debug_assertions)]
    eprintln!(
        "[PARA] Search '{}' returned {} results",
        query,
        results.len()
    );

    Ok(results)
}

// =============================================================================
// External Path Lookup
// =============================================================================

/// Check if a given path is registered as an external_path in para_projects.
/// Used by chat.rs to allow SDK queries against external project directories.
#[tauri::command]
pub fn para_is_known_external_path(path: String) -> Result<bool, String> {
    let db_path = crate::db::get_active_db_path()?;
    let conn = crate::db::open_readonly_with_pragmas(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM para_projects WHERE external_path = ?1",
        rusqlite::params![path],
        |row| row.get(0),
    ).map_err(|e| format!("Query failed: {}", e))?;
    Ok(count > 0)
}

// =============================================================================
// PARA Sync Command
// =============================================================================

/// Convert serde_yaml::Value to serde_json::Value safely.
/// YAML-specific types (dates, tagged) are converted to strings rather than
/// silently dropped. This ensures ALL extra YAML fields survive the
/// YAML→Rust→JSON→Frontend pipeline.
fn yaml_to_json(val: &serde_yaml::Value) -> JsonValue {
    match val {
        serde_yaml::Value::Null => JsonValue::Null,
        serde_yaml::Value::Bool(b) => JsonValue::Bool(*b),
        serde_yaml::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                JsonValue::Number(i.into())
            } else if let Some(f) = n.as_f64() {
                serde_json::Number::from_f64(f)
                    .map(JsonValue::Number)
                    .unwrap_or_else(|| JsonValue::String(f.to_string()))
            } else {
                JsonValue::String(n.to_string())
            }
        }
        serde_yaml::Value::String(s) => JsonValue::String(s.clone()),
        serde_yaml::Value::Sequence(seq) => {
            JsonValue::Array(seq.iter().map(yaml_to_json).collect())
        }
        serde_yaml::Value::Mapping(map) => {
            let obj: serde_json::Map<String, JsonValue> = map
                .iter()
                .filter_map(|(k, v)| {
                    let key = match k {
                        serde_yaml::Value::String(s) => s.clone(),
                        serde_yaml::Value::Bool(b) => b.to_string(),
                        serde_yaml::Value::Number(n) => n.to_string(),
                        other => format!("{:?}", other),
                    };
                    Some((key, yaml_to_json(v)))
                })
                .collect();
            JsonValue::Object(obj)
        }
        // Tagged values (e.g., YAML dates parsed as tagged types) — unwrap inner value
        serde_yaml::Value::Tagged(tagged) => yaml_to_json(&tagged.value),
    }
}

/// Result of a PARA sync operation with parsed data
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParaSyncResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Parsed entity data for frontend to persist
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entity: Option<ParaSyncEntity>,
}

/// Parsed PARA entity data returned to frontend
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParaSyncEntity {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Original file path
    pub path: String,
    /// File modification time (for conflict detection)
    /// Maps to DB column: file_mtime
    pub file_mtime: i64,
    /// When this sync was processed
    /// Maps to DB column: synced_at
    pub synced_at: i64,
    /// YAML `id` field if present (e.g., "area_business", "proj_vcp2026abc").
    /// Frontend uses this instead of generating a random nanoid.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// ALL remaining YAML fields as JSON string.
    /// Contains: priority, deadline, area_id, tags, slug, stakeholders,
    /// review_cadence, etc. — everything not already in the named fields above.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra: Option<String>,
}

/// Parsed PARA entity from YAML file
/// Flexible structure that accepts common YAML fields
#[derive(Debug, Deserialize)]
struct ParaYamlEntity {
    name: String,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    description: Option<String>,
    // Allow extra fields without failing deserialization
    #[serde(flatten)]
    _extra: std::collections::HashMap<String, serde_yaml::Value>,
}

/// Sync a PARA entity from YAML file to SQLite database
///
/// This command reads a YAML file, parses it, and returns the parsed data
/// for the frontend to persist via tauri-plugin-sql. The actual database
/// upsert is handled by TypeScript to maintain schema consistency with Drizzle.
///
/// # Arguments
/// * `entity_type` - Type of PARA entity: project, area, resource, inbox, archive
/// * `file_path` - Absolute path to the YAML file
/// * `file_mtime` - File modification timestamp in milliseconds
///
/// # Returns
/// * `ParaSyncResult` with ok=true and parsed entity on success
/// * `ParaSyncResult` with ok=false and error message on failure
///
/// # Errors
/// Error messages are prefixed for easy categorization:
/// - `FILE_NOT_FOUND:` - File does not exist
/// - `FILE_READ_ERROR:` - Could not read file
/// - `YAML_PARSE_ERROR:` - Invalid YAML format
#[tauri::command]
pub async fn sync_para_entity(
    entity_type: String,
    file_path: String,
) -> Result<ParaSyncResult, String> {
    // 1. Validate path is within Orion directory
    validate_orion_path(&file_path, "File")?;

    // 2. Get file metadata for mtime (using std::fs, no Tauri permissions needed)
    let file_mtime = match fs::metadata(&file_path) {
        Ok(meta) => {
            meta.modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or_else(|| Utc::now().timestamp_millis())
        }
        Err(_) => Utc::now().timestamp_millis(),
    };

    // 3. Read file contents
    let content = match fs::read_to_string(&file_path) {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(format!("FILE_NOT_FOUND: {}", file_path));
        }
        Err(e) => {
            return Err(format!("FILE_READ_ERROR: {}", e));
        }
    };

    // 4. Parse YAML — route through the block-aware both-format reader so an
    //    `index.md` (`---` fence + markdown body) parses the FENCE ONLY (the
    //    body never reaches the YAML parser, so it can no longer HARD-FAIL with
    //    YAML_PARSE_ERROR on the markdown), while a legacy `_meta.yaml`
    //    (no fence) still parses whole-file identically.
    let manifest = match crate::para::frontmatter::read_manifest(&content) {
        Ok(v) => v,
        Err(e) => {
            return Err(format!("YAML_PARSE_ERROR: {}", e));
        }
    };
    let parsed: ParaYamlEntity = match serde_yaml::from_value(manifest) {
        Ok(p) => p,
        Err(e) => {
            return Err(format!("YAML_PARSE_ERROR: {}", e));
        }
    };

    // 5. Get current timestamp for synced_at
    let synced_at = Utc::now().timestamp_millis();

    // 6. Extract YAML `id` from _extra HashMap
    let id = parsed
        ._extra
        .get("id")
        .and_then(|v| match v {
            serde_yaml::Value::String(s) => Some(s.clone()),
            other => {
                // Non-string id (e.g., number) — convert to string
                let json = yaml_to_json(other);
                json.as_str().map(|s| s.to_string())
            }
        });

    // 7. Serialize remaining _extra fields as JSON (excluding core fields + id)
    let mut remaining = parsed._extra;
    remaining.remove("id");
    remaining.remove("name");
    remaining.remove("status");
    remaining.remove("description");

    let extra = if remaining.is_empty() {
        None
    } else {
        let json_map: serde_json::Map<String, JsonValue> = remaining
            .iter()
            .map(|(k, v)| (k.clone(), yaml_to_json(v)))
            .collect();
        Some(
            serde_json::to_string(&JsonValue::Object(json_map)).unwrap_or_else(|e| {
                eprintln!(
                    "[PARA] Warning: extra field JSON serialization failed: {}",
                    e
                );
                "{}".to_string()
            }),
        )
    };

    // 8. Resolve the canonical row path: the bundle DIRECTORY, never the
    //    manifest FILE. The frontend `useParaSync` upsert keys on
    //    `ON CONFLICT(path)`, and the canonical post-0054 row is the bundle DIR.
    //    Returning the raw `<dir>/_meta.yaml` (or `<dir>/index.md`) FILE path
    //    never collides with that DIR-keyed row, so a DUPLICATE row was inserted
    //    on every boot scan (VAL-B1a). See `bundle_dir_for_sync` — it strips a
    //    `_meta.yaml` / `index.md` basename to its parent DIR (POSIX + Windows)
    //    and is a NO-OP for any other filename, so a contact/inbox file path
    //    (the file itself, not a manifest) passes through unchanged.
    let bundle_path = bundle_dir_for_sync(&file_path);

    // 9. Build result entity
    let entity = ParaSyncEntity {
        name: parsed.name.clone(),
        status: parsed.status,
        description: parsed.description,
        path: bundle_path,
        file_mtime,
        synced_at,
        id,
        extra,
    };

    #[cfg(debug_assertions)]
    eprintln!(
        "[PARA] Parsed {} '{}' from {} (mtime: {}, synced_at: {})",
        entity_type, parsed.name, file_path, file_mtime, synced_at
    );

    Ok(ParaSyncResult {
        ok: true,
        error: None,
        entity: Some(entity),
    })
}

// =============================================================================
// File Listing & YAML Read/Write Commands
// =============================================================================

/// Validate that `path` is within the vault root (or legacy ~/Orion/ base).
/// Handles non-existent paths by validating the parent directory instead.
fn validate_vault_path(path: &str, vault_root: &std::path::Path) -> Result<(), String> {
    let path_buf = std::path::Path::new(path);
    let validate_target = if path_buf.exists() {
        path_buf.to_path_buf()
    } else {
        path_buf
            .parent()
            .ok_or_else(|| "Path has no parent directory".to_string())?
            .to_path_buf()
    };

    let canonical = validate_target
        .canonicalize()
        .map_err(|e| format!("Path invalid: {}", e))?;

    let orion_base = dirs::home_dir()
        .ok_or_else(|| "Could not determine home directory".to_string())?
        .join("Orion");

    if !canonical.starts_with(vault_root) && !canonical.starts_with(&orion_base) {
        return Err(format!("Path must be within Orion: {}", path));
    }
    Ok(())
}

/// A file entry returned by list_directory_files
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: u64,
    pub extension: String,
    pub is_directory: bool,
}

/// List files in a directory within the vault
///
/// Reads directory contents, skips dotfiles, and returns sorted entries.
///
/// # Arguments
/// * `path` - Absolute path to directory (must be within vault root)
/// * `state` - Vault state for path validation
///
/// # Returns
/// * `Vec<FileEntry>` sorted by name
#[tauri::command]
pub fn list_directory_files(
    path: String,
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<Vec<FileEntry>, String> {
    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    validate_vault_path(&path, &vault_root)?;

    let dir = fs::read_dir(&path)
        .map_err(|e| format!("Failed to read directory: {}", e))?;

    let mut entries: Vec<FileEntry> = Vec::new();

    for entry in dir {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let file_name = entry.file_name().to_string_lossy().to_string();

        // Skip dotfiles
        if file_name.starts_with('.') {
            continue;
        }

        let metadata = entry
            .metadata()
            .map_err(|e| format!("Failed to read metadata: {}", e))?;

        let modified = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let extension = entry
            .path()
            .extension()
            .map(|e| e.to_string_lossy().to_string())
            .unwrap_or_default();

        entries.push(FileEntry {
            name: file_name,
            path: entry.path().to_string_lossy().to_string(),
            size: metadata.len(),
            modified,
            extension,
            is_directory: metadata.is_dir(),
        });
    }

    // Sort by name
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    Ok(entries)
}

/// Read a YAML file and return its contents as JSON
///
/// # Arguments
/// * `path` - Absolute path to YAML file (must be within vault root)
/// * `state` - Vault state for path validation
///
/// # Returns
/// * `serde_json::Value` - YAML content parsed to JSON
#[tauri::command]
pub fn read_yaml_file(
    path: String,
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<JsonValue, String> {
    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    let path_buf = std::path::Path::new(&path);

    // Validate extension
    let ext = path_buf
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if ext != "yaml" && ext != "yml" {
        return Err("File must have .yaml or .yml extension".to_string());
    }

    validate_vault_path(&path, &vault_root)?;

    // Read file
    let content = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read file: {}", e))?;

    // Parse either legacy whole-file YAML or a frontmatter+markdown-body contact
    // card. The body is exposed as `__body` so existing field readers keep
    // working while ContactDetailPage can render the dossier markdown.
    let split = crate::para::frontmatter::split_frontmatter(&content);
    let (yaml_src, body) = match split.frontmatter {
        Some(fm) => (fm, Some(split.body)),
        None => (content, None),
    };
    let yaml_val: serde_yaml::Value = serde_yaml::from_str(&yaml_src)
        .map_err(|e| format!("YAML parse error: {}", e))?;

    let mut json = yaml_to_json(&yaml_val);
    if let (Some(body), JsonValue::Object(ref mut map)) = (body, &mut json) {
        map.insert("__body".to_string(), JsonValue::String(body));
    }

    Ok(json)
}

/// Write JSON content to a YAML file
///
/// # Arguments
/// * `path` - Absolute path to YAML file (must be within vault root)
/// * `content` - JSON value to serialize as YAML
/// * `state` - Vault state for path validation
#[tauri::command]
pub fn write_yaml_file(
    path: String,
    mut content: JsonValue,
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<(), String> {
    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    let path_buf = std::path::Path::new(&path);

    // Validate extension
    let ext = path_buf
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if ext != "yaml" && ext != "yml" {
        return Err("File must have .yaml or .yml extension".to_string());
    }

    validate_vault_path(&path, &vault_root)?;

    // Preserve a frontmatter+markdown body round-trip when read_yaml_file
    // supplied `__body` to the UI. Plain YAML callers are unchanged.
    let body = if let JsonValue::Object(ref mut map) = content {
        map.remove("__body").and_then(|value| match value {
            JsonValue::String(text) => Some(text),
            _ => None,
        })
    } else {
        None
    };

    // Serialize JSON to YAML
    let yaml_string = serde_yaml::to_string(&content)
        .map_err(|e| format!("YAML serialization error: {}", e))?;
    let file_content = if let Some(body) = body {
        let yaml_body = yaml_string.strip_prefix("---\n").unwrap_or(&yaml_string);
        format!("---\n{}---\n\n{}", yaml_body, body)
    } else {
        yaml_string
    };

    // Write file
    fs::write(&path, file_content)
        .map_err(|e| format!("Failed to write file: {}", e))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        bundle_dir_for_sync, classify_stored_project_path, resolve_project_folder_and_manifest,
        rewrite_project_manifest, ParaYamlEntity,
    };
    use std::fs;
    use std::path::{Path, PathBuf};

    // ── VAL-1B: rename_project split/recombine (body byte-exact) ─────────

    /// (d) `index.md`: rename preserves the markdown body BYTE-FOR-BYTE, while
    /// mutating only the fence (`name` + `slug` + `updated_at`).
    #[test]
    fn rewrite_index_md_preserves_body_byte_for_byte() {
        let body = "# Orion Project\n\nA paragraph.\n\n```yaml\nid: proj_DECOY\nname: decoy\n```\n\n- bullet 1\n- bullet 2\n";
        let src = format!(
            "---\nid: proj_real\nname: Old Name\nslug: old-slug\nstatus: active\n---\n{}",
            body
        );

        let out = rewrite_project_manifest(&src, "New Name", "new-slug", "2026-06-17T00:00:00Z")
            .expect("rewrite should succeed");

        // The markdown body (everything after the closing fence) is unchanged.
        let split = crate::para::frontmatter::split_frontmatter(&out);
        assert_eq!(
            split.body, body,
            "markdown body must be preserved byte-for-byte"
        );

        // The fence carries the new values and the stable id + status.
        let fence: serde_yaml::Value =
            crate::para::frontmatter::read_manifest(&out).expect("re-parse");
        assert_eq!(fence.get("name").and_then(|v| v.as_str()), Some("New Name"));
        assert_eq!(fence.get("slug").and_then(|v| v.as_str()), Some("new-slug"));
        assert_eq!(
            fence.get("updated_at").and_then(|v| v.as_str()),
            Some("2026-06-17T00:00:00Z")
        );
        assert_eq!(
            fence.get("id").and_then(|v| v.as_str()),
            Some("proj_real"),
            "id stays stable across rename"
        );
        assert_eq!(
            fence.get("status").and_then(|v| v.as_str()),
            Some("active"),
            "unrelated fence fields are preserved"
        );

        // The decoy `id` inside the body code-fence never leaked into parsing.
        assert_ne!(fence.get("id").and_then(|v| v.as_str()), Some("proj_DECOY"));
    }

    /// (c) BOTH-FORMAT: a legacy fenceless `_meta.yaml` still whole-file
    /// rewrites (no fence wrapper added, no body).
    #[test]
    fn rewrite_legacy_meta_yaml_whole_file() {
        let src = "id: proj_legacy\nname: Old\nslug: old\nstatus: active\n";
        let out = rewrite_project_manifest(src, "Renamed", "renamed", "2026-06-17T00:00:00Z")
            .expect("rewrite should succeed");

        // No `---` fence wrapper was introduced for the legacy shape.
        assert!(
            !out.starts_with("---\n"),
            "legacy manifest must not gain a frontmatter fence: {out:?}"
        );

        let val: serde_yaml::Value =
            crate::para::frontmatter::read_manifest(&out).expect("re-parse");
        assert_eq!(val.get("name").and_then(|v| v.as_str()), Some("Renamed"));
        assert_eq!(val.get("slug").and_then(|v| v.as_str()), Some("renamed"));
        assert_eq!(val.get("id").and_then(|v| v.as_str()), Some("proj_legacy"));
    }

    /// Corrupt fence → parse error surfaces BEFORE any write.
    #[test]
    fn rewrite_corrupt_fence_errors() {
        let src = "---\n: : not valid yaml : :\n---\nbody\n";
        let result = rewrite_project_manifest(src, "X", "x", "2026-06-17T00:00:00Z");
        assert!(result.is_err(), "corrupt fence must fail");
    }

    // ── VAL-1B: sync_para_entity parse step (read_manifest → from_value) ──

    /// Mirror of the `sync_para_entity` parse step (step 4): both-format read
    /// then deserialize into `ParaYamlEntity`. Verifies index.md no longer
    /// HARD-FAILs on the markdown body.
    fn parse_for_sync(content: &str) -> Result<ParaYamlEntity, String> {
        let manifest = crate::para::frontmatter::read_manifest(content)
            .map_err(|e| format!("YAML_PARSE_ERROR: {}", e))?;
        serde_yaml::from_value(manifest).map_err(|e| format!("YAML_PARSE_ERROR: {}", e))
    }

    /// (c) Legacy `_meta.yaml` parses identically.
    #[test]
    fn sync_parse_legacy_meta_yaml() {
        let parsed =
            parse_for_sync("id: proj_x\nname: My Project\nstatus: active\ndescription: hi\n")
                .expect("legacy parse");
        assert_eq!(parsed.name, "My Project");
        assert_eq!(parsed.status.as_deref(), Some("active"));
        assert_eq!(parsed.description.as_deref(), Some("hi"));
        assert_eq!(
            parsed._extra.get("id").and_then(|v| v.as_str()),
            Some("proj_x")
        );
    }

    /// (b) A full `index.md` parses the fence (no YAML_PARSE_ERROR on the body).
    #[test]
    fn sync_parse_index_md_reads_fence_not_body() {
        let md = "---\nid: proj_real\nname: Real Project\nstatus: active\n---\n# Heading\n\nBody with a tricky line:\n\n    name: BODY-DECOY\n";
        let parsed = parse_for_sync(md).expect("index.md must parse from the fence");
        assert_eq!(parsed.name, "Real Project");
        assert_eq!(
            parsed._extra.get("id").and_then(|v| v.as_str()),
            Some("proj_real")
        );
        // (a) CORRUPTION GUARD — the body decoy never overrode the fence name.
        assert_ne!(parsed.name, "BODY-DECOY");
    }

    // ── VAL-1A: para_projects.path = bundle DIR (with back-compat) ───────

    /// A stored DIR path classifies as `(dir, None)` — already a directory.
    #[test]
    fn classify_dir_path_is_directory() {
        let stored = Path::new("/vault/Projects/my-slug");
        let (dir, manifest) = classify_stored_project_path(stored).expect("classify");
        assert_eq!(dir, PathBuf::from("/vault/Projects/my-slug"));
        assert_eq!(manifest, None, "a dir path carries no manifest filename");
    }

    /// A stored legacy `_meta.yaml` FILE path classifies as `(dir, Some)`.
    #[test]
    fn classify_legacy_meta_yaml_file_path() {
        let stored = Path::new("/vault/Projects/my-slug/_meta.yaml");
        let (dir, manifest) = classify_stored_project_path(stored).expect("classify");
        assert_eq!(dir, PathBuf::from("/vault/Projects/my-slug"));
        assert_eq!(manifest.as_deref(), Some("_meta.yaml"));
    }

    /// A stored `index.md` FILE path classifies as `(dir, Some)`.
    #[test]
    fn classify_index_md_file_path() {
        let stored = Path::new("/vault/Projects/my-slug/index.md");
        let (dir, manifest) = classify_stored_project_path(stored).expect("classify");
        assert_eq!(dir, PathBuf::from("/vault/Projects/my-slug"));
        assert_eq!(manifest.as_deref(), Some("index.md"));
    }

    /// classify is idempotent on the DIRECTORY: re-classifying the resolved
    /// folder yields the same folder (mirrors getProjectDir idempotence).
    #[test]
    fn classify_is_idempotent_on_directory() {
        let file_row = Path::new("/vault/Projects/p/_meta.yaml");
        let (dir1, _) = classify_stored_project_path(file_row).expect("classify file");
        let (dir2, manifest2) = classify_stored_project_path(&dir1).expect("classify dir");
        assert_eq!(dir1, dir2);
        assert_eq!(manifest2, None);
    }

    /// FS resolver: a DIR-row prefers `index.md` when both manifests exist.
    #[test]
    fn resolve_dir_row_prefers_index_md() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let proj = tmp.path().join("Projects").join("my-slug");
        fs::create_dir_all(&proj).expect("mkdir");
        fs::write(proj.join("index.md"), "---\nname: X\n---\nbody\n").expect("index");
        fs::write(proj.join("_meta.yaml"), "name: X\n").expect("meta");

        let (folder, manifest) =
            resolve_project_folder_and_manifest(&proj).expect("resolve dir-row");
        assert_eq!(folder, proj);
        assert_eq!(manifest, "index.md", "index.md preferred over _meta.yaml");
    }

    /// FS resolver: a DIR-row falls back to legacy `_meta.yaml`.
    #[test]
    fn resolve_dir_row_falls_back_to_meta_yaml() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let proj = tmp.path().join("Projects").join("legacy-slug");
        fs::create_dir_all(&proj).expect("mkdir");
        fs::write(proj.join("_meta.yaml"), "name: X\n").expect("meta");

        let (folder, manifest) =
            resolve_project_folder_and_manifest(&proj).expect("resolve dir-row");
        assert_eq!(folder, proj);
        assert_eq!(manifest, "_meta.yaml");
    }

    /// FS resolver: a legacy FILE-row resolves to the same folder + manifest,
    /// WITHOUT touching the FS for the manifest name (the hint is authoritative).
    #[test]
    fn resolve_legacy_file_row_back_compat() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let proj = tmp.path().join("Projects").join("legacy-slug");
        fs::create_dir_all(&proj).expect("mkdir");
        fs::write(proj.join("_meta.yaml"), "name: X\n").expect("meta");

        let file_row = proj.join("_meta.yaml");
        let (folder, manifest) =
            resolve_project_folder_and_manifest(&file_row).expect("resolve file-row");
        assert_eq!(folder, proj, "file-row resolves to its parent dir");
        assert_eq!(manifest, "_meta.yaml");

        // The dir-row form of the SAME project resolves identically.
        let (dir_folder, dir_manifest) =
            resolve_project_folder_and_manifest(&proj).expect("resolve dir-row");
        assert_eq!(dir_folder, folder);
        assert_eq!(dir_manifest, manifest);
    }

    /// FS resolver: a DIR-row with no manifest on disk errors (path-free message).
    #[test]
    fn resolve_dir_row_missing_manifest_errors() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let proj = tmp.path().join("Projects").join("empty-slug");
        fs::create_dir_all(&proj).expect("mkdir");

        let err = resolve_project_folder_and_manifest(&proj).expect_err("must error");
        assert_eq!(err, "Project metadata file not found");
        // sec-002: the message carries no absolute path.
        assert!(!err.contains(tmp.path().to_string_lossy().as_ref()));
    }

    // ── VAL-B1a: sync_para_entity returns the bundle DIR, not the manifest file ──

    /// A `_meta.yaml` manifest path collapses to its bundle DIRECTORY; an
    /// `index.md` manifest path does too; a non-manifest file (e.g. a contact
    /// card, which IS the file itself) passes through UNCHANGED.
    #[test]
    fn bundle_dir_for_sync_collapses_manifest_files_only() {
        // (a) legacy `_meta.yaml` manifest → bundle DIR
        assert_eq!(
            bundle_dir_for_sync("/vault/Projects/anime-content-creation/_meta.yaml"),
            "/vault/Projects/anime-content-creation"
        );

        // (b) new `index.md` manifest → bundle DIR
        assert_eq!(
            bundle_dir_for_sync("/vault/Projects/foo/index.md"),
            "/vault/Projects/foo"
        );

        // (c) non-manifest file (contact card) → UNCHANGED
        assert_eq!(
            bundle_dir_for_sync("/vault/Resources/contacts/jane-doe.yaml"),
            "/vault/Resources/contacts/jane-doe.yaml"
        );

        // Windows separators are handled too.
        assert_eq!(
            bundle_dir_for_sync(r"C:\vault\Projects\foo\index.md"),
            r"C:\vault\Projects\foo"
        );
    }
}
