//! Skill Management Commands
//!
//! Tauri IPC commands for skill enable/disable and user skill CRUD.
//! Skills Architecture v2 — Phase 2: Skill Enable/Disable, Phase 3: User Skill CRUD

use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{Emitter, Manager};

use crate::commands::tool_validation::{
    log_tool_validation_warnings, validate_skill_markdown_tools,
};
use crate::vault::ActiveVaultState;

/// Validate skill name -- only lowercase letters, digits, hyphens. 1-64 chars.
/// Prevents path traversal and YAML injection (TIGER-1 mitigation).
fn validate_skill_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 64 {
        return Err("Skill name must be 1-64 characters".into());
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err(
            "Skill name must contain only lowercase letters, digits, and hyphens".into(),
        );
    }
    if name.starts_with('-') || name.ends_with('-') {
        return Err("Skill name cannot start or end with a hyphen".into());
    }
    Ok(())
}

/// Toggle a skill on or off by updating the skill manifest.
///
/// The manifest lives at `app_data_dir()/skill-manifest.json` (writable directory).
/// CRITICAL: Uses `app.path().app_data_dir()`, NOT `resource_dir()` — resource_dir
/// points to Contents/Resources/ which is read-only (code-signed) in production macOS
/// builds (TIGER-E, TIGER-3 mitigation).
///
/// Opt-out model: skills not listed in manifest = enabled.
/// Only disabled skills are stored (enabled: false).
#[tauri::command]
pub async fn toggle_skill(
    app: tauri::AppHandle,
    skill_name: String,
    enabled: bool,
) -> Result<Value, String> {
    validate_skill_name(&skill_name)?;

    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let manifest_path = app_data.join("skill-manifest.json");

    // Read or create manifest
    let mut manifest: Value = if manifest_path.exists() {
        let content = std::fs::read_to_string(&manifest_path)
            .map_err(|e| format!("Failed to read manifest: {}", e))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse manifest: {}", e))?
    } else {
        json!({ "version": 1, "skills": {} })
    };

    // Update skill entry
    let skills = manifest
        .get_mut("skills")
        .and_then(|s| s.as_object_mut())
        .ok_or("Invalid manifest structure")?;

    if enabled {
        // Remove entry = enabled (opt-out model: absence means enabled)
        skills.remove(&skill_name);
    } else {
        skills.insert(skill_name.clone(), json!({ "enabled": false }));
    }

    // Write back
    std::fs::create_dir_all(manifest_path.parent().unwrap())
        .map_err(|e| format!("Failed to create manifest dir: {}", e))?;
    let content = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize manifest: {}", e))?;
    std::fs::write(&manifest_path, content)
        .map_err(|e| format!("Failed to write manifest: {}", e))?;

    Ok(json!({ "success": true, "skill": skill_name, "enabled": enabled }))
}

/// Read the skill manifest to get disabled skills.
/// Returns a list of disabled skill names. Skills not in this list are enabled (opt-out model).
#[tauri::command]
pub async fn get_skill_manifest(app: tauri::AppHandle) -> Result<Value, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let manifest_path = app_data.join("skill-manifest.json");

    if !manifest_path.exists() {
        return Ok(json!({ "disabled": [] }));
    }

    let content = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read manifest: {}", e))?;
    let manifest: Value =
        serde_json::from_str(&content).map_err(|e| format!("Failed to parse manifest: {}", e))?;

    let disabled: Vec<String> = manifest
        .get("skills")
        .and_then(|s| s.as_object())
        .map(|skills| {
            skills
                .iter()
                .filter(|(_, v)| v.get("enabled").and_then(|e| e.as_bool()) == Some(false))
                .map(|(k, _)| k.clone())
                .collect()
        })
        .unwrap_or_default();

    Ok(json!({ "disabled": disabled }))
}

// ── Agent Enable/Disable ───────────────────────────────────────────────────

/// Toggle an agent on or off. Same opt-out model as skills — uses agent-manifest.json.
#[tauri::command]
pub async fn toggle_agent(
    app: tauri::AppHandle,
    agent_slug: String,
    enabled: bool,
) -> Result<Value, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let manifest_path = app_data.join("agent-manifest.json");

    let mut manifest: Value = if manifest_path.exists() {
        let content = std::fs::read_to_string(&manifest_path)
            .map_err(|e| format!("Failed to read manifest: {}", e))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse manifest: {}", e))?
    } else {
        json!({ "version": 1, "agents": {} })
    };

    let agents = manifest
        .get_mut("agents")
        .and_then(|s| s.as_object_mut())
        .ok_or("Invalid manifest structure")?;

    if enabled {
        agents.remove(&agent_slug);
    } else {
        agents.insert(agent_slug.clone(), json!({ "enabled": false }));
    }

    std::fs::create_dir_all(manifest_path.parent().unwrap())
        .map_err(|e| format!("Failed to create manifest dir: {}", e))?;
    let content = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize manifest: {}", e))?;
    std::fs::write(&manifest_path, content)
        .map_err(|e| format!("Failed to write manifest: {}", e))?;

    Ok(json!({ "success": true, "agent": agent_slug, "enabled": enabled }))
}

/// Read the agent manifest to get disabled agents.
#[tauri::command]
pub async fn get_agent_manifest(app: tauri::AppHandle) -> Result<Value, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let manifest_path = app_data.join("agent-manifest.json");

    if !manifest_path.exists() {
        return Ok(json!({ "disabled": [] }));
    }

    let content = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read manifest: {}", e))?;
    let manifest: Value =
        serde_json::from_str(&content).map_err(|e| format!("Failed to parse manifest: {}", e))?;

    let disabled: Vec<String> = manifest
        .get("agents")
        .and_then(|s| s.as_object())
        .map(|agents| {
            agents
                .iter()
                .filter(|(_, v)| v.get("enabled").and_then(|e| e.as_bool()) == Some(false))
                .map(|(k, _)| k.clone())
                .collect()
        })
        .unwrap_or_default();

    Ok(json!({ "disabled": disabled }))
}

// ── Hook Enable/Disable ────────────────────────────────────────────────────

/// Toggle a hook on or off. Same opt-out model — uses hook-manifest.json.
#[tauri::command]
pub async fn toggle_hook(
    app: tauri::AppHandle,
    hook_id: String,
    enabled: bool,
) -> Result<Value, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let manifest_path = app_data.join("hook-manifest.json");

    let mut manifest: Value = if manifest_path.exists() {
        let content = std::fs::read_to_string(&manifest_path)
            .map_err(|e| format!("Failed to read manifest: {}", e))?;
        serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse manifest: {}", e))?
    } else {
        json!({ "version": 1, "hooks": {} })
    };

    let hooks = manifest
        .get_mut("hooks")
        .and_then(|s| s.as_object_mut())
        .ok_or("Invalid manifest structure")?;

    if enabled {
        hooks.remove(&hook_id);
    } else {
        hooks.insert(hook_id.clone(), json!({ "enabled": false }));
    }

    std::fs::create_dir_all(manifest_path.parent().unwrap())
        .map_err(|e| format!("Failed to create manifest dir: {}", e))?;
    let content = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize manifest: {}", e))?;
    std::fs::write(&manifest_path, content)
        .map_err(|e| format!("Failed to write manifest: {}", e))?;

    Ok(json!({ "success": true, "hook": hook_id, "enabled": enabled }))
}

/// Read the hook manifest to get disabled hooks.
#[tauri::command]
pub async fn get_hook_manifest(app: tauri::AppHandle) -> Result<Value, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    let manifest_path = app_data.join("hook-manifest.json");

    if !manifest_path.exists() {
        return Ok(json!({ "disabled": [] }));
    }

    let content = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read manifest: {}", e))?;
    let manifest: Value =
        serde_json::from_str(&content).map_err(|e| format!("Failed to parse manifest: {}", e))?;

    let disabled: Vec<String> = manifest
        .get("hooks")
        .and_then(|s| s.as_object())
        .map(|hooks| {
            hooks
                .iter()
                .filter(|(_, v)| v.get("enabled").and_then(|e| e.as_bool()) == Some(false))
                .map(|(k, _)| k.clone())
                .collect()
        })
        .unwrap_or_default();

    Ok(json!({ "disabled": disabled }))
}

/// List hooks from the prompts/settings.json file.
/// Parses hook entries and returns structured metadata for the UI.
#[tauri::command]
pub async fn list_hooks(app: tauri::AppHandle) -> Result<Value, String> {
    // Resolve prompts dir (same logic as capability.rs)
    let prompts_dir = {
        let dev_root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(|p| p.join("prompts"));
        match dev_root {
            Some(ref dir) if dir.exists() => dir.clone(),
            _ => {
                // Production: try resource dir
                use tauri::Manager;
                let resource_dir = app.path().resource_dir()
                    .map_err(|e| format!("Failed to get resource dir: {}", e))?;
                let prompts = resource_dir.join("prompts");
                if prompts.exists() { prompts } else { return Ok(json!({ "hooks": [] })); }
            }
        }
    };

    let settings_path = prompts_dir.join("settings.json");
    if !settings_path.exists() {
        return Ok(json!({ "hooks": [] }));
    }

    let content = std::fs::read_to_string(&settings_path)
        .map_err(|e| format!("Failed to read settings.json: {}", e))?;
    let settings: Value = serde_json::from_str(&content)
        .map_err(|e| format!("Failed to parse settings.json: {}", e))?;

    let mut hooks = Vec::new();

    // settings.json hooks structure:
    // { "hooks": { "EventType": [ { "matcher": "...", "hooks": [ { "command": "..." } ] } ] } }
    // We need to iterate two levels deep: event → groups → individual hooks.
    if let Some(hook_events) = settings.get("hooks").and_then(|h| h.as_object()) {
        for (event_type, groups) in hook_events {
            if let Some(group_arr) = groups.as_array() {
                for group in group_arr {
                    let matcher = group
                        .get("matcher")
                        .and_then(|m| m.as_str())
                        .unwrap_or("*");

                    let inner_hooks = group
                        .get("hooks")
                        .and_then(|h| h.as_array());

                    if let Some(inner) = inner_hooks {
                        for hook in inner {
                            let hook_type = if hook.get("command").is_some() {
                                "command"
                            } else if hook.get("prompt").is_some() {
                                "prompt"
                            } else {
                                "unknown"
                            };

                            let name = hook
                                .get("command")
                                .and_then(|c| c.as_str())
                                .map(|cmd| {
                                    cmd.rsplit('/')
                                        .next()
                                        .unwrap_or(cmd)
                                        .trim_end_matches(".mjs")
                                        // Strip leading 'node "$ORION_SIDECAR_DIR/hooks/' prefix
                                        .trim_start_matches("node \"$ORION_SIDECAR_DIR/hooks/")
                                        .to_string()
                                })
                                .or_else(|| {
                                    hook.get("prompt")
                                        .and_then(|p| p.as_str())
                                        .map(|p| p.chars().take(40).collect::<String>())
                                })
                                .unwrap_or_else(|| "unknown".to_string());

                            let id = format!("{}:{}:{}", event_type, matcher, name);

                            hooks.push(json!({
                                "id": id,
                                "name": name,
                                "eventType": event_type,
                                "hookType": hook_type,
                                "matcher": matcher,
                            }));
                        }
                    }
                }
            }
        }
    }

    Ok(json!({ "hooks": hooks }))
}


// ── Phase 3: User Skill CRUD ─────────────────────────────────────────────────

/// Resolve the user skill directory path with validation and path traversal protection.
/// Creates `{vault_root}/.orion/skills/` if it doesn't exist, canonicalizes to prevent
/// traversal, then joins the validated skill name (TIGER-2 mitigation).
///
/// Requires an active vault — returns error if no user is signed in.
/// Path matches ORION_USER_SKILLS_DIR set in config.rs for sidecar consistency.
fn resolve_user_skill_dir(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    validate_skill_name(name)?;
    let skills_root = resolve_vault_skills_root(app)?;
    std::fs::create_dir_all(&skills_root)
        .map_err(|e| format!("Failed to create skills dir: {}", e))?;
    let canonical_root = skills_root
        .canonicalize()
        .map_err(|e| format!("Failed to canonicalize skills root: {}", e))?;
    // Join AFTER canonicalization — name is validated to [a-z0-9-] so no traversal possible
    let skill_dir = canonical_root.join(name);
    Ok(skill_dir)
}

/// Resolve the skills root directory ({vault_root}/.orion/skills/).
/// Uses ActiveVaultState (populated from vault registry at sign-in) to respect
/// custom vault paths. Returns error if no vault is active.
fn resolve_vault_skills_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let state = app.state::<ActiveVaultState>();
    let active = state.0.lock().unwrap();
    match &*active {
        Some(paths) => {
            let new_path = paths.vault_root.join(".orion").join("skills");
            // One-time migration: move skills from old {vault}/skills/ to {vault}/.orion/skills/
            let legacy_path = paths.vault_root.join("skills");
            if legacy_path.exists() && !new_path.exists() {
                if let Err(e) = std::fs::rename(&legacy_path, &new_path) {
                    eprintln!("[skill] Failed to migrate legacy skills dir: {}", e);
                    // Non-fatal — continue with new path
                }
            }
            Ok(new_path)
        }
        None => Err("No active vault — sign in to create or manage skills".to_string()),
    }
}

/// Escape a string for YAML frontmatter: replace newlines, escape quotes.
fn yaml_escape(s: &str) -> String {
    let cleaned = s.replace('\n', " ").replace('\r', "");
    format!("\"{}\"", cleaned.replace('"', "\\\""))
}

/// Create a new user skill at `{vault}/.orion/skills/{skill_name}/SKILL.md`.
#[tauri::command]
pub async fn create_user_skill(
    app: tauri::AppHandle,
    skill_name: String,
    description: String,
    body: Option<String>,
) -> Result<Value, String> {
    let skill_dir = resolve_user_skill_dir(&app, &skill_name)?;
    if skill_dir.exists() {
        return Err(format!("Skill '{}' already exists", skill_name));
    }
    std::fs::create_dir_all(&skill_dir)
        .map_err(|e| format!("Failed to create skill dir: {}", e))?;

    let skill_md = format!(
        "---\ndescription: {}\nversion: \"1.0.0\"\n---\n\n{}",
        yaml_escape(&description),
        body.unwrap_or_default()
    );
    let warnings = validate_skill_markdown_tools(&skill_md, &format!("skill '{}'", skill_name))?;
    log_tool_validation_warnings(&warnings);
    std::fs::write(skill_dir.join("SKILL.md"), skill_md)
        .map_err(|e| format!("Failed to write SKILL.md: {}", e))?;

    // Emit skill-changed event for frontend autocomplete refresh
    app.emit("skill-changed", json!({ "action": "created", "skill": skill_name }))
        .map_err(|e| format!("Failed to emit event: {}", e))?;

    Ok(json!({ "success": true, "skill": skill_name }))
}

/// Update an existing user skill's description and/or body.
#[tauri::command]
pub async fn update_user_skill(
    app: tauri::AppHandle,
    skill_name: String,
    description: Option<String>,
    body: Option<String>,
) -> Result<Value, String> {
    let skill_dir = resolve_user_skill_dir(&app, &skill_name)?;
    if !skill_dir.exists() {
        return Err(format!("Skill '{}' does not exist", skill_name));
    }

    let skill_md_path = skill_dir.join("SKILL.md");
    let existing = std::fs::read_to_string(&skill_md_path)
        .map_err(|e| format!("Failed to read SKILL.md: {}", e))?;

    // Parse existing frontmatter and body
    let parts: Vec<&str> = existing.splitn(3, "---").collect();
    let (existing_frontmatter, existing_body) = if parts.len() >= 3 {
        (parts[1].trim(), parts[2].trim())
    } else {
        ("", existing.as_str())
    };

    let new_desc = if let Some(desc) = &description {
        yaml_escape(desc)
    } else {
        // Extract existing description
        existing_frontmatter
            .lines()
            .find(|l| l.starts_with("description:"))
            .map(|l| l.trim_start_matches("description:").trim().to_string())
            .unwrap_or_else(|| "\"\"".to_string())
    };

    let new_body = body.as_deref().unwrap_or(existing_body);

    // Preserve version from existing frontmatter
    let version = existing_frontmatter
        .lines()
        .find(|l| l.starts_with("version:"))
        .map(|l| l.trim().to_string())
        .unwrap_or_else(|| "version: \"1.0.0\"".to_string());

    let skill_md = format!(
        "---\ndescription: {}\n{}\n---\n\n{}",
        new_desc, version, new_body
    );
    let warnings = validate_skill_markdown_tools(&skill_md, &format!("skill '{}'", skill_name))?;
    log_tool_validation_warnings(&warnings);
    std::fs::write(&skill_md_path, skill_md)
        .map_err(|e| format!("Failed to write SKILL.md: {}", e))?;

    app.emit("skill-changed", json!({ "action": "updated", "skill": skill_name }))
        .map_err(|e| format!("Failed to emit event: {}", e))?;

    Ok(json!({ "success": true, "skill": skill_name }))
}

/// Delete a user skill directory and all its contents.
#[tauri::command]
pub async fn delete_user_skill(
    app: tauri::AppHandle,
    skill_name: String,
) -> Result<Value, String> {
    let skill_dir = resolve_user_skill_dir(&app, &skill_name)?;
    if !skill_dir.exists() {
        return Err(format!("Skill '{}' does not exist", skill_name));
    }
    std::fs::remove_dir_all(&skill_dir)
        .map_err(|e| format!("Failed to delete skill: {}", e))?;

    app.emit("skill-changed", json!({ "action": "deleted", "skill": skill_name }))
        .map_err(|e| format!("Failed to emit event: {}", e))?;

    Ok(json!({ "success": true, "skill": skill_name }))
}

/// List all user skills from `{vault_root}/.orion/skills/`.
/// Returns skills that have a valid SKILL.md file, skipping symlinks.
/// Returns empty list if no vault is active (read-only, no error).
#[tauri::command]
pub async fn list_user_skills(app: tauri::AppHandle) -> Result<Value, String> {
    let skills_root = match resolve_vault_skills_root(&app) {
        Ok(root) => root,
        Err(e) => {
            eprintln!("[skill] list_user_skills: returning empty ({})", e);
            return Ok(json!({ "skills": [] }));
        }
    };
    if !skills_root.exists() {
        return Ok(json!({ "skills": [] }));
    }

    let mut skills = Vec::new();
    for entry in std::fs::read_dir(&skills_root)
        .map_err(|e| format!("Failed to read skills dir: {}", e))?
    {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let path = entry.path();
        if path.is_dir() && !path.is_symlink() {
            let skill_md = path.join("SKILL.md");
            if skill_md.exists() {
                let name = path
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .to_string();
                let content = std::fs::read_to_string(&skill_md).unwrap_or_default();
                // Extract description from frontmatter
                let desc = content
                    .splitn(3, "---")
                    .nth(1)
                    .and_then(|fm| fm.lines().find(|l| l.starts_with("description:")))
                    .map(|l| {
                        l.trim_start_matches("description:")
                            .trim()
                            .trim_matches('"')
                            .to_string()
                    })
                    .unwrap_or_default();
                skills.push(json!({ "name": name, "description": desc }));
            }
        }
    }

    Ok(json!({ "skills": skills }))
}

/// Write a single file VERBATIM inside a user skill's directory.
///
/// `rel_path` is relative to the skill folder (e.g. "SKILL.md" or
/// "scripts/run.py"). Unlike `update_user_skill` (which reconstructs SKILL.md
/// and is lossy on unknown frontmatter), this preserves byte-for-byte content —
/// it is the parity-equivalent of the agent `configYaml` verbatim write. The
/// Studio Skill workspace uses it for both the raw SKILL.md editor and editing
/// nested files. Vault-only; built-ins must be customized into the vault first.
#[tauri::command]
pub async fn write_user_skill_file(
    app: tauri::AppHandle,
    skill_name: String,
    rel_path: String,
    content: String,
) -> Result<Value, String> {
    let skill_dir = resolve_user_skill_dir(&app, &skill_name)?;
    if !skill_dir.exists() {
        return Err(format!(
            "Skill '{}' does not exist in your vault — customize it first",
            skill_name
        ));
    }

    // Path-traversal guard: rel_path must stay inside the skill folder.
    if rel_path.is_empty() || rel_path.len() > 512 {
        return Err("File path must be 1-512 characters".to_string());
    }
    if rel_path.contains("..") {
        return Err("Path traversal not allowed".to_string());
    }
    let candidate = PathBuf::from(&rel_path);
    if candidate.is_absolute() {
        return Err("File path must be relative".to_string());
    }

    let target = skill_dir.join(&candidate);
    if candidate == PathBuf::from("SKILL.md") {
        let warnings =
            validate_skill_markdown_tools(&content, &format!("skill '{}'/SKILL.md", skill_name))?;
        log_tool_validation_warnings(&warnings);
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create dir: {}", e))?;
    }
    std::fs::write(&target, content)
        .map_err(|e| format!("Failed to write {}: {}", rel_path, e))?;

    app.emit(
        "skill-changed",
        json!({ "action": "updated", "skill": skill_name }),
    )
    .map_err(|e| format!("Failed to emit event: {}", e))?;

    Ok(json!({ "success": true, "skill": skill_name, "file": rel_path }))
}

/// Recursively copy a directory tree (files + subdirs), skipping symlinks.
fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("Failed to create dir: {}", e))?;
    for entry in std::fs::read_dir(src).map_err(|e| format!("Failed to read dir: {}", e))? {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let from = entry.path();
        if from.is_symlink() {
            continue;
        }
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            std::fs::copy(&from, &to)
                .map_err(|e| format!("Failed to copy {}: {}", from.display(), e))?;
        }
    }
    Ok(())
}

/// Customize a built-in skill IN PLACE: faithfully copy the bundled skill folder
/// (`prompts/skills/<slug>/` — SKILL.md + scripts/ + references/ + any binary
/// assets) into `<vault>/.orion/skills/<slug>/` so the same-slug vault entry
/// overrides the built-in (vault-first resolution in capability.rs) and becomes
/// editable. Idempotent: if the vault override already exists, returns ok.
/// Deleting the vault copy (`delete_user_skill`) reverts to the built-in.
#[tauri::command]
pub async fn customize_builtin_skill(
    app: tauri::AppHandle,
    skill_name: String,
) -> Result<Value, String> {
    validate_skill_name(&skill_name)?;
    let vault_dir = resolve_user_skill_dir(&app, &skill_name)?;
    if vault_dir.exists() {
        // Already overridden in the vault → it's editable; nothing to do.
        return Ok(json!({ "success": true, "skill": skill_name, "alreadyEditable": true }));
    }

    let builtin_dir = crate::commands::capability::resolve_prompts_dir(&app)?
        .join("skills")
        .join(&skill_name);
    if !builtin_dir.exists() || !builtin_dir.is_dir() {
        return Err(format!("Built-in skill '{}' not found", skill_name));
    }
    let builtin_skill_md = std::fs::read_to_string(builtin_dir.join("SKILL.md"))
        .map_err(|e| format!("Failed to read built-in SKILL.md: {}", e))?;
    let warnings = validate_skill_markdown_tools(
        &builtin_skill_md,
        &format!("built-in skill '{}'", skill_name),
    )?;
    log_tool_validation_warnings(&warnings);

    copy_dir_recursive(&builtin_dir, &vault_dir)?;

    app.emit(
        "skill-changed",
        json!({ "action": "created", "skill": skill_name }),
    )
    .map_err(|e| format!("Failed to emit event: {}", e))?;

    Ok(json!({ "success": true, "skill": skill_name }))
}

/// Install a vendored companion skill into the active vault on connector Add
/// (MCP connector epic, Increment D). Spawns the sidecar installer
/// (`plugins/companion-skill-installer.mjs`), which fetches the pinned Shopify
/// AI-Toolkit skill, strips telemetry, and writes it to
/// `{vault}/.orion/skills/<slug>/`.
///
/// This Rust command is a thin spawner: it validates the slug shape, resolves
/// the authoritative vault skills dir (same path every other skill command uses),
/// resolves Node + the installer entry, and forwards `--slug`/`--dest`. The
/// installer itself owns the VENDORED_SKILLS allowlist and re-gates the write
/// (defense in depth — a non-vendored slug is rejected there, not here).
/// Idempotent: the installer skips when the skill already exists.
#[tauri::command]
pub async fn install_companion_skill(
    app: tauri::AppHandle,
    slug: String,
) -> Result<Value, String> {
    // {vault}/.orion/skills/<slug> — validates slug + resolves the canonical root
    // (errors loudly if no active vault). Same resolver as create/write/customize.
    let dest = resolve_user_skill_dir(&app, &slug)?;

    let node = crate::sidecar::config::resolve_node_binary()
        .map_err(|e| format!("Node.js not available: {}", e))?;

    let project_root = crate::sidecar::config::resolve_project_root()?;
    let installer = crate::sidecar::config::resolve_sidecar_file(
        &project_root,
        std::path::Path::new("plugins")
            .join("companion-skill-installer.mjs")
            .as_path(),
    )?;

    // ~1.4 MB fetch (storefront schema assets) over GitHub — bound it generously.
    let run = tokio::process::Command::new(&node)
        .arg(&installer)
        .arg("--slug")
        .arg(&slug)
        .arg("--dest")
        .arg(&dest)
        .output();
    let output = tokio::time::timeout(std::time::Duration::from_secs(120), run)
        .await
        .map_err(|_| "Companion-skill install timed out".to_string())?
        .map_err(|e| format!("Failed to run companion-skill installer: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Companion-skill install failed: {}",
            stderr.trim()
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let result: Value = serde_json::from_str(stdout.trim()).map_err(|e| {
        format!(
            "Companion-skill installer returned invalid JSON: {} (output: {})",
            e,
            stdout.trim()
        )
    })?;

    // Surface to Studio so the skill list refreshes (mirrors create/update/delete).
    app.emit("skill-changed", json!({ "action": "installed", "skill": slug }))
        .map_err(|e| format!("Failed to emit event: {}", e))?;

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_skill_name_valid() {
        assert!(validate_skill_name("capture").is_ok());
        assert!(validate_skill_name("deep-research").is_ok());
        assert!(validate_skill_name("a").is_ok());
        assert!(validate_skill_name("skill-123").is_ok());
        assert!(validate_skill_name("a1b2c3").is_ok());
    }

    #[test]
    fn test_validate_skill_name_empty() {
        assert!(validate_skill_name("").is_err());
    }

    #[test]
    fn test_validate_skill_name_too_long() {
        let long = "a".repeat(65);
        assert!(validate_skill_name(&long).is_err());
    }

    #[test]
    fn test_validate_skill_name_max_length() {
        let max = "a".repeat(64);
        assert!(validate_skill_name(&max).is_ok());
    }

    #[test]
    fn test_validate_skill_name_uppercase_rejected() {
        assert!(validate_skill_name("Capture").is_err());
        assert!(validate_skill_name("UPPER").is_err());
    }

    #[test]
    fn test_validate_skill_name_special_chars_rejected() {
        assert!(validate_skill_name("skill_name").is_err()); // underscore
        assert!(validate_skill_name("skill.name").is_err()); // dot
        assert!(validate_skill_name("skill/name").is_err()); // slash
        assert!(validate_skill_name("../etc").is_err()); // path traversal
        assert!(validate_skill_name("skill name").is_err()); // space
    }

    #[test]
    fn test_validate_skill_name_hyphen_edges() {
        assert!(validate_skill_name("-start").is_err());
        assert!(validate_skill_name("end-").is_err());
        assert!(validate_skill_name("-both-").is_err());
        assert!(validate_skill_name("mid-dle").is_ok());
    }

    // ── Phase 3: resolve_user_skill_dir name-validation tests ────────────────
    //
    // `resolve_user_skill_dir` now requires an `AppHandle` (Tauri managed
    // state), so it cannot be unit tested directly without a full Tauri test
    // harness. Its name-validation gate is the pure `validate_skill_name`
    // helper, which it calls first — so these tests exercise that helper
    // directly to keep the path-traversal / invalid-name guarantees covered.

    #[test]
    fn test_resolve_user_skill_dir_rejects_path_traversal() {
        // `resolve_user_skill_dir` calls `validate_skill_name` first; dots are
        // rejected there, so a traversal name can never reach the join.
        assert!(validate_skill_name("../etc").is_err());
    }

    #[test]
    fn test_resolve_user_skill_dir_rejects_invalid_name() {
        assert!(validate_skill_name("").is_err());
        assert!(validate_skill_name("UPPERCASE").is_err());
        assert!(validate_skill_name("has spaces").is_err());
        assert!(validate_skill_name("has_underscore").is_err());
    }

    // Note: the vault-required behavior of resolve_user_skill_dir /
    // resolve_vault_skills_root is tested via integration tests. The name
    // validation above remains a deterministic unit test.

    // ── Phase 3: yaml_escape tests ───────────────────────────────────────────

    #[test]
    fn test_yaml_escape_simple() {
        assert_eq!(yaml_escape("hello world"), "\"hello world\"");
    }

    #[test]
    fn test_yaml_escape_quotes() {
        assert_eq!(yaml_escape("say \"hello\""), "\"say \\\"hello\\\"\"");
    }

    #[test]
    fn test_yaml_escape_newlines() {
        assert_eq!(yaml_escape("line1\nline2\r\nline3"), "\"line1 line2 line3\"");
    }

    #[test]
    fn test_yaml_escape_empty() {
        assert_eq!(yaml_escape(""), "\"\"");
    }
}
