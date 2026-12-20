//! Capability Content Reader
//!
//! Tauri IPC command for reading skill/agent markdown content from the
//! app source tree. The frontend cannot access `prompts/` directly via
//! the FS plugin because it lives inside the `.app` bundle (TIGER-8).
//!
//! Phase 5: Capability Preview in Canvas (Command Center V3)
//! Phase 5b: Plugin agent visibility — scan installed plugins for agents

use std::path::PathBuf;
use crate::vault;

/// Resolve the `prompts/` directory from the app source tree.
///
/// Development: Uses `CARGO_MANIFEST_DIR` parent (project root).
/// Production: Tries `resource_dir()` (Contents/Resources/prompts/).
pub(crate) fn resolve_prompts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // 1. Dev mode: CARGO_MANIFEST_DIR parent is the project root
    let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.join("prompts"));
    if let Some(ref dir) = dev_root {
        if dir.exists() {
            return Ok(dir.clone());
        }
    }

    // 2. Production: Tauri resource dir (Contents/Resources/)
    use tauri::Manager;
    if let Ok(resource_dir) = app.path().resource_dir() {
        let prompts = resource_dir.join("prompts");
        if prompts.exists() {
            return Ok(prompts);
        }
    }

    // 3. Fallback: CWD
    if let Ok(cwd) = std::env::current_dir() {
        let prompts = cwd.join("prompts");
        if prompts.exists() {
            return Ok(prompts);
        }
    }

    Err("Cannot resolve prompts directory".to_string())
}

/// Read skill or agent content from the app source tree.
///
/// Default behavior (file_path is None):
/// - Skills: `prompts/skills/{slug}/SKILL.md`
/// - Agents: `prompts/agents/{slug}.md`
///
/// With file_path (for arbitrary files within a skill directory):
/// - Skills: `prompts/skills/{file_path}` (e.g. "docx-tools/scripts/ooxml/pack.py")
/// - Agents: `prompts/agents/{file_path}` (not typically used)
///
/// Returns the raw file content as a string.
#[tauri::command]
pub async fn read_capability_content(
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
    cap_type: String,
    slug: String,
    file_path: Option<String>,
) -> Result<String, String> {
    // Validate slug — only alphanumeric, hyphens, underscores. Prevents path traversal.
    if slug.is_empty() || slug.len() > 128 {
        return Err("Slug must be 1-128 characters".to_string());
    }
    if !slug
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Slug must contain only alphanumeric characters, hyphens, and underscores".to_string());
    }

    let prompts_dir = resolve_prompts_dir(&app)?;

    // Vault-first resolution for agents: a vault agent (`<vault>/agents/<slug>/`)
    // overrides a built-in of the same slug (D4), and vault-only agents (e.g.
    // duplicated copies) live ONLY there. Without this, vault agent files are
    // unreadable — the read falls through to the built-in `prompts/agents/` path
    // and 404s. Mirrors the skill user-dir fallback below.
    if cap_type == "agent" {
        let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
        let vault_path = if let Some(ref rel_path) = file_path {
            if rel_path.contains("..") {
                return Err("Path traversal not allowed".to_string());
            }
            orion_home.join("agents").join(rel_path)
        } else {
            orion_home.join("agents").join(&slug).join("AGENTS.md")
        };
        if vault_path.exists() {
            return std::fs::read_to_string(&vault_path)
                .map_err(|e| format!("Failed to read {}: {}", vault_path.display(), e));
        }
    }

    // Vault-first resolution for skills: a vault skill (`<vault>/.orion/skills/<slug>/`)
    // overrides a built-in of the same slug (edit-in-place), and vault-only skills
    // live ONLY there. Without this the read falls through to the built-in
    // `prompts/skills/` path first and an edit-in-place override is shadowed by
    // the bundled copy. Mirrors the agent block above; the user-dir FALLBACK
    // below remains for plugins (and is reached only when the vault misses).
    if cap_type == "skill" {
        let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
        let vault_path = if let Some(ref rel_path) = file_path {
            if rel_path.contains("..") {
                return Err("Path traversal not allowed".to_string());
            }
            orion_home.join(".orion").join("skills").join(rel_path)
        } else {
            orion_home
                .join(".orion")
                .join("skills")
                .join(&slug)
                .join("SKILL.md")
        };
        if vault_path.exists() {
            return std::fs::read_to_string(&vault_path)
                .map_err(|e| format!("Failed to read {}: {}", vault_path.display(), e));
        }
    }

    let resolved_path = if let Some(ref rel_path) = file_path {
        // Arbitrary file path — validate against path traversal
        if rel_path.contains("..") {
            return Err("Path traversal not allowed".to_string());
        }
        if rel_path.is_empty() || rel_path.len() > 512 {
            return Err("File path must be 1-512 characters".to_string());
        }
        match cap_type.as_str() {
            "skill" => prompts_dir.join("skills").join(rel_path),
            "agent" => prompts_dir.join("agents").join(rel_path),
            _ => return Err(format!("Unknown capability type: {}", cap_type)),
        }
    } else {
        // Default behavior — read SKILL.md or {slug}.md
        match cap_type.as_str() {
            "skill" => prompts_dir.join("skills").join(&slug).join("SKILL.md"),
            "agent" => prompts_dir.join("agents").join(format!("{}.md", slug)),
            _ => return Err(format!("Unknown capability type: {}", cap_type)),
        }
    };

    // Try the prompts-dir path first
    if resolved_path.exists() {
        return std::fs::read_to_string(&resolved_path)
            .map_err(|e| format!("Failed to read {}: {}", resolved_path.display(), e));
    }

    // Fallback for agents: scan plugin directories for the agent file
    if cap_type == "agent" && file_path.is_none() {
        let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
        let agent_file = format!("{}.md", slug);
        if let Some(content) = find_agent_in_plugins(&orion_home, &agent_file) {
            return Ok(content);
        }
    }

    // Fallback for skills: user dir first (highest priority), then plugin dirs
    // Priority matches ensureConfigDir() in sidecar/query/session-config.mjs
    // (reached via ensureRuntimeConfigDir): user > plugin > built-in
    if cap_type == "skill" {
        let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
        let rel = file_path.as_deref();

        // Try user skills first (highest priority)
        if let Some(content) = find_skill_in_user_dir(&orion_home, &slug, rel) {
            return Ok(content);
        }
        // Try plugins second
        if let Some(content) = find_skill_in_plugins(&orion_home, &slug, rel) {
            return Ok(content);
        }
    }

    // Neither prompts-dir nor plugins/user had the file
    std::fs::read_to_string(&resolved_path)
        .map_err(|e| format!("Failed to read {}: {}", resolved_path.display(), e))
}

/// List directory contents of a capability type (skills or agents).
/// Returns a flat list of entries with name and isDirectory.
///
/// Used by the Capabilities Sidebar to enumerate skills/agents
/// without relying on the Tauri FS plugin (which cannot access
/// the `.app` bundle in production).
#[tauri::command]
pub async fn list_capability_tree(
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
    cap_type: String,
    relative_path: Option<String>,
) -> Result<Vec<serde_json::Value>, String> {
    let prompts_dir = resolve_prompts_dir(&app)?;

    // Vault-first listing for a specific agent's folder. Vault agents
    // (`<vault>/agents/<slug>/`) override built-ins and vault-only copies live
    // only there; without this their file tree comes back empty.
    if cap_type == "agent" {
        if let Some(ref rel) = relative_path {
            if rel.contains("..") {
                return Err("Path traversal not allowed".to_string());
            }
            let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
            let vault_dir = orion_home.join("agents").join(rel);
            if vault_dir.exists() && vault_dir.is_dir() {
                // read_skill_dir_entries is a generic dir lister (name +
                // isDirectory, skips hidden/README) — reused here for agents.
                return read_skill_dir_entries(&vault_dir);
            }
        }
    }

    // Vault-first listing for a specific skill's folder/subfolder. A vault skill
    // (`<vault>/.orion/skills/<slug>/`) overrides a built-in of the same slug
    // (edit-in-place); without this its file tree comes back as the built-in's.
    // Mirrors the agent block above. Top-level skill listing (no rel) is merged
    // vault-first further below via enumerate_user_skills.
    if cap_type == "skill" {
        if let Some(ref rel) = relative_path {
            if rel.contains("..") {
                return Err("Path traversal not allowed".to_string());
            }
            let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
            let vault_dir = orion_home.join(".orion").join("skills").join(rel);
            if vault_dir.exists() && vault_dir.is_dir() {
                return read_skill_dir_entries(&vault_dir);
            }
        }
    }

    let base_dir = match cap_type.as_str() {
        "skill" => prompts_dir.join("skills"),
        "agent" => prompts_dir.join("agents"),
        _ => return Err(format!("Unknown capability type: {}", cap_type)),
    };

    let target_dir = if let Some(ref rel) = relative_path {
        if rel.contains("..") {
            return Err("Path traversal not allowed".to_string());
        }
        base_dir.join(rel)
    } else {
        base_dir
    };

    if !target_dir.exists() || !target_dir.is_dir() {
        // If target_dir doesn't exist in prompts/skills/, check user and plugin dirs
        if cap_type == "skill" && relative_path.is_some() {
            let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
            let rel = relative_path.as_ref().unwrap();

            // Try user dir first (highest priority)
            let user_dir = orion_home.join(".orion").join("skills").join(rel);
            if user_dir.exists() && user_dir.is_dir() {
                return read_skill_dir_entries(&user_dir);
            }
            // Try plugin dirs
            if let Some(plugin_dir) = find_skill_dir_in_plugins(&orion_home, rel) {
                return read_skill_dir_entries(&plugin_dir);
            }
        }

        return Ok(vec![]);
    }

    let mut entries = Vec::new();
    let read_dir = std::fs::read_dir(&target_dir)
        .map_err(|e| format!("Failed to read directory: {}", e))?;

    for entry in read_dir {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);

        // Skip hidden files and README
        if name.starts_with('.') || name == "README.md" {
            continue;
        }

        entries.push(serde_json::json!({
            "name": name,
            "isDirectory": is_dir,
        }));
    }

    // For top-level agent listing, also enumerate plugin agents
    if cap_type == "agent" && relative_path.is_none() {
        let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
        let builtin_names: std::collections::HashSet<String> =
            entries.iter().filter_map(|e| e["name"].as_str().map(|s| s.to_string())).collect();
        let plugin_agents = enumerate_plugin_agents(&orion_home, &builtin_names);
        entries.extend(plugin_agents);
    }

    // For top-level skill listing, enumerate plugin and user skills
    // Priority: user > plugin > built-in (matches ensureConfigDir in sidecar/query/session-config.mjs)
    if cap_type == "skill" && relative_path.is_none() {
        let orion_home = vault::paths::get_orion_home_from_state(&vault_state);

        // Plugin skills — override built-in entries with same name
        let plugin_skills = enumerate_plugin_skills(&orion_home);
        for ps in &plugin_skills {
            if let Some(name) = ps["name"].as_str() {
                entries.retain(|e| e["name"].as_str() != Some(name));
            }
        }
        entries.extend(plugin_skills);

        // User skills — highest priority, override both built-in and plugin
        let user_skills = enumerate_user_skills(&orion_home);
        for us in &user_skills {
            if let Some(name) = us["name"].as_str() {
                entries.retain(|e| e["name"].as_str() != Some(name));
            }
        }
        entries.extend(user_skills);
    }

    // Sort: directories first, then alphabetical by name
    entries.sort_by(|a, b| {
        let a_dir = a["isDirectory"].as_bool().unwrap_or(false);
        let b_dir = b["isDirectory"].as_bool().unwrap_or(false);
        match (a_dir, b_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => {
                let a_name = a["name"].as_str().unwrap_or("");
                let b_name = b["name"].as_str().unwrap_or("");
                a_name.cmp(b_name)
            }
        }
    });

    Ok(entries)
}

/// Enumerate agents from installed plugins.
///
/// Reads `{orion_home}/.orion/plugins/installed_plugins.json`, iterates
/// enabled plugins, and scans each plugin's `agents/` directory for `.md` files.
/// Returns entries with `source: "plugin"` and `pluginName` fields.
/// Deduplicates against `builtin_names` (built-in agents win).
fn enumerate_plugin_agents(
    orion_home: &std::path::Path,
    builtin_names: &std::collections::HashSet<String>,
) -> Vec<serde_json::Value> {
    let mut plugin_agents = Vec::new();

    let registry_path = orion_home
        .join(".orion")
        .join("plugins")
        .join("installed_plugins.json");

    let registry_str = match std::fs::read_to_string(&registry_path) {
        Ok(s) => s,
        Err(_) => return plugin_agents, // No registry file — nothing to add
    };

    let registry: serde_json::Value = match serde_json::from_str(&registry_str) {
        Ok(v) => v,
        Err(_) => return plugin_agents, // Invalid JSON — skip silently
    };

    let plugins = match registry.get("plugins").and_then(|p| p.as_array()) {
        Some(arr) => arr,
        None => return plugin_agents,
    };

    for plugin in plugins {
        // Only process enabled plugins
        let enabled = plugin.get("enabled").and_then(|e| e.as_bool()).unwrap_or(false);
        if !enabled {
            continue;
        }

        let plugin_name = match plugin.get("name").and_then(|n| n.as_str()) {
            Some(n) => n,
            None => continue,
        };

        let install_path = match plugin.get("installPath").and_then(|p| p.as_str()) {
            Some(p) => PathBuf::from(p),
            None => continue,
        };

        let agents_dir = install_path.join("agents");
        if !agents_dir.exists() || !agents_dir.is_dir() {
            continue;
        }

        let read_dir = match std::fs::read_dir(&agents_dir) {
            Ok(rd) => rd,
            Err(_) => continue,
        };

        for entry in read_dir.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();

            // Only .md files, skip hidden
            if !name.ends_with(".md") || name.starts_with('.') {
                continue;
            }

            // Dedup: built-in agents win
            if builtin_names.contains(&name) {
                continue;
            }

            plugin_agents.push(serde_json::json!({
                "name": name,
                "isDirectory": false,
                "source": "plugin",
                "pluginName": plugin_name,
            }));
        }
    }

    plugin_agents
}

/// Search plugin directories for an agent file (fallback for read_capability_content).
fn find_agent_in_plugins(orion_home: &std::path::Path, agent_file: &str) -> Option<String> {
    let registry_path = orion_home
        .join(".orion")
        .join("plugins")
        .join("installed_plugins.json");

    let registry_str = std::fs::read_to_string(&registry_path).ok()?;
    let registry: serde_json::Value = serde_json::from_str(&registry_str).ok()?;
    let plugins = registry.get("plugins")?.as_array()?;

    for plugin in plugins {
        let enabled = plugin.get("enabled").and_then(|e| e.as_bool()).unwrap_or(false);
        if !enabled {
            continue;
        }

        let install_path = match plugin.get("installPath").and_then(|p| p.as_str()) {
            Some(p) => p,
            None => continue,
        };
        let agent_path = PathBuf::from(install_path).join("agents").join(agent_file);

        if agent_path.exists() {
            return std::fs::read_to_string(&agent_path).ok();
        }
    }

    None
}

/// Enumerate skills from installed plugins.
///
/// Reads `{orion_home}/.orion/plugins/installed_plugins.json`, iterates
/// enabled plugins, and scans each plugin's `skills/` directory for
/// subdirectories containing `SKILL.md`.
/// Returns entries with `source: "plugin"` and `pluginName` fields.
/// Does NOT dedup — the caller handles override priority (user > plugin > built-in).
fn enumerate_plugin_skills(
    orion_home: &std::path::Path,
) -> Vec<serde_json::Value> {
    let mut plugin_skills = Vec::new();

    let registry_path = orion_home
        .join(".orion")
        .join("plugins")
        .join("installed_plugins.json");

    let registry_str = match std::fs::read_to_string(&registry_path) {
        Ok(s) => s,
        Err(_) => return plugin_skills,
    };

    let registry: serde_json::Value = match serde_json::from_str(&registry_str) {
        Ok(v) => v,
        Err(_) => return plugin_skills,
    };

    let plugins = match registry.get("plugins").and_then(|p| p.as_array()) {
        Some(arr) => arr,
        None => return plugin_skills,
    };

    for plugin in plugins {
        let enabled = plugin.get("enabled").and_then(|e| e.as_bool()).unwrap_or(false);
        if !enabled {
            continue;
        }

        let plugin_name = match plugin.get("name").and_then(|n| n.as_str()) {
            Some(n) => n,
            None => continue,
        };

        let install_path = match plugin.get("installPath").and_then(|p| p.as_str()) {
            Some(p) => PathBuf::from(p),
            None => continue,
        };

        let skills_dir = install_path.join("skills");
        if !skills_dir.exists() || !skills_dir.is_dir() {
            continue;
        }

        let read_dir = match std::fs::read_dir(&skills_dir) {
            Ok(rd) => rd,
            Err(_) => continue,
        };

        for entry in read_dir.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();

            // Only directories, skip hidden
            if name.starts_with('.') {
                continue;
            }

            let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
            if !is_dir {
                continue;
            }

            // Only include directories containing SKILL.md
            let skill_md = entry.path().join("SKILL.md");
            if !skill_md.exists() {
                continue;
            }

            plugin_skills.push(serde_json::json!({
                "name": name,
                "isDirectory": true,
                "source": "plugin",
                "pluginName": plugin_name,
            }));
        }
    }

    plugin_skills
}

/// Enumerate user-created skills from the vault's .orion/skills/ directory.
///
/// Scans `{orion_home}/.orion/skills/` for directories containing `SKILL.md`.
/// Skips symlinks (security: user-writable directory) and hidden dirs.
/// Does NOT dedup — the caller handles override priority (user > plugin > built-in).
fn enumerate_user_skills(
    orion_home: &std::path::Path,
) -> Vec<serde_json::Value> {
    let mut user_skills = Vec::new();

    let user_skills_dir = orion_home.join(".orion").join("skills");
    if !user_skills_dir.exists() || !user_skills_dir.is_dir() {
        return user_skills;
    }

    let read_dir = match std::fs::read_dir(&user_skills_dir) {
        Ok(rd) => rd,
        Err(_) => return user_skills,
    };

    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden dirs
        if name.starts_with('.') {
            continue;
        }

        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
        if !is_dir {
            continue;
        }

        // Skip symlinks (security: user-writable directory)
        if std::fs::symlink_metadata(entry.path())
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false)
        {
            continue;
        }

        // Only include directories containing SKILL.md
        let skill_md = entry.path().join("SKILL.md");
        if !skill_md.exists() {
            continue;
        }

        user_skills.push(serde_json::json!({
            "name": name,
            "isDirectory": true,
            "source": "user",
        }));
    }

    user_skills
}

/// Search plugin directories for a skill file (fallback for read_capability_content).
fn find_skill_in_plugins(
    orion_home: &std::path::Path,
    skill_slug: &str,
    file_path: Option<&str>,
) -> Option<String> {
    let registry_path = orion_home
        .join(".orion")
        .join("plugins")
        .join("installed_plugins.json");

    let registry_str = std::fs::read_to_string(&registry_path).ok()?;
    let registry: serde_json::Value = serde_json::from_str(&registry_str).ok()?;
    let plugins = registry.get("plugins")?.as_array()?;

    for plugin in plugins {
        let enabled = plugin.get("enabled").and_then(|e| e.as_bool()).unwrap_or(false);
        if !enabled {
            continue;
        }

        let install_path = match plugin.get("installPath").and_then(|p| p.as_str()) {
            Some(p) => p,
            None => continue,
        };

        let skill_path = if let Some(rel) = file_path {
            PathBuf::from(install_path).join("skills").join(rel)
        } else {
            PathBuf::from(install_path)
                .join("skills")
                .join(skill_slug)
                .join("SKILL.md")
        };

        if skill_path.exists() {
            return std::fs::read_to_string(&skill_path).ok();
        }
    }

    None
}

/// Search user skills directory for a skill file (fallback for read_capability_content).
/// Validates the path doesn't contain symlinks (security for user-writable directory).
fn find_skill_in_user_dir(
    orion_home: &std::path::Path,
    skill_slug: &str,
    file_path: Option<&str>,
) -> Option<String> {
    let skill_path = if let Some(rel) = file_path {
        orion_home.join(".orion").join("skills").join(rel)
    } else {
        orion_home
            .join(".orion")
            .join("skills")
            .join(skill_slug)
            .join("SKILL.md")
    };

    // Validate no symlinks in the path (security: user-writable directory)
    // Check the skill directory itself
    let skill_dir = orion_home.join(".orion").join("skills").join(skill_slug);
    if std::fs::symlink_metadata(&skill_dir)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        return None;
    }

    if skill_path.exists() {
        return std::fs::read_to_string(&skill_path).ok();
    }

    None
}

/// Read directory entries in the standard format (name, isDirectory), skipping hidden files.
/// Used for skill subdirectory expansion in user/plugin dirs.
fn read_skill_dir_entries(dir: &std::path::Path) -> Result<Vec<serde_json::Value>, String> {
    let mut entries = Vec::new();
    let read_dir = std::fs::read_dir(dir)
        .map_err(|e| format!("Failed to read directory: {}", e))?;

    for entry in read_dir {
        let entry = entry.map_err(|e| format!("Failed to read entry: {}", e))?;
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);

        if name.starts_with('.') || name == "README.md" {
            continue;
        }

        entries.push(serde_json::json!({
            "name": name,
            "isDirectory": is_dir,
        }));
    }

    // Sort: directories first, then alphabetical
    entries.sort_by(|a, b| {
        let a_dir = a["isDirectory"].as_bool().unwrap_or(false);
        let b_dir = b["isDirectory"].as_bool().unwrap_or(false);
        match (a_dir, b_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => {
                let a_name = a["name"].as_str().unwrap_or("");
                let b_name = b["name"].as_str().unwrap_or("");
                a_name.cmp(b_name)
            }
        }
    });

    Ok(entries)
}

/// Find a skill subdirectory across plugin install paths.
/// Used for subdirectory expansion when the dir doesn't exist in prompts/skills/.
fn find_skill_dir_in_plugins(orion_home: &std::path::Path, rel_path: &str) -> Option<PathBuf> {
    let registry_path = orion_home
        .join(".orion")
        .join("plugins")
        .join("installed_plugins.json");

    let registry_str = std::fs::read_to_string(&registry_path).ok()?;
    let registry: serde_json::Value = serde_json::from_str(&registry_str).ok()?;
    let plugins = registry.get("plugins")?.as_array()?;

    for plugin in plugins {
        let enabled = plugin.get("enabled").and_then(|e| e.as_bool()).unwrap_or(false);
        if !enabled {
            continue;
        }

        let install_path = match plugin.get("installPath").and_then(|p| p.as_str()) {
            Some(p) => p,
            None => continue,
        };

        let dir = PathBuf::from(install_path).join("skills").join(rel_path);
        if dir.exists() && dir.is_dir() {
            return Some(dir);
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::path::Path;

    // ─── helpers ───────────────────────────────────────────────────────

    /// Create a unique temp dir under std::env::temp_dir() with a UUID-like suffix.
    fn make_temp_dir(label: &str) -> PathBuf {
        let unique = format!(
            "orion_cap_test_{}_{:x}",
            label,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let dir = std::env::temp_dir().join(unique);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_installed_plugins(orion_home: &Path, content: &str) {
        let dir = orion_home.join(".orion").join("plugins");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("installed_plugins.json"), content).unwrap();
    }

    fn create_plugin_skill(install_path: &Path, skill_name: &str) {
        let skill_dir = install_path.join("skills").join(skill_name);
        fs::create_dir_all(&skill_dir).unwrap();
        fs::write(skill_dir.join("SKILL.md"), "# Test Skill").unwrap();
    }

    fn create_user_skill(orion_home: &Path, skill_name: &str) {
        let skill_dir = orion_home.join(".orion").join("skills").join(skill_name);
        fs::create_dir_all(&skill_dir).unwrap();
        fs::write(skill_dir.join("SKILL.md"), "# User Skill").unwrap();
    }

    // ─── enumerate_plugin_skills ───────────────────────────────────────

    #[test]
    fn plugin_skills_happy_path() {
        let orion_home = make_temp_dir("ps_happy");
        let plugin_install = orion_home.join("ext").join("my-plugin");
        create_plugin_skill(&plugin_install, "my-skill");

        let registry = json!({
            "plugins": [{
                "name": "my-plugin",
                "enabled": true,
                "installPath": plugin_install.to_str().unwrap()
            }]
        });
        write_installed_plugins(&orion_home, &registry.to_string());

        let results = enumerate_plugin_skills(&orion_home);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["name"], "my-skill");
        assert_eq!(results[0]["isDirectory"], true);
        assert_eq!(results[0]["source"], "plugin");
        assert_eq!(results[0]["pluginName"], "my-plugin");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn plugin_skills_disabled_plugin_skipped() {
        let orion_home = make_temp_dir("ps_disabled");
        let plugin_install = orion_home.join("ext").join("disabled-plugin");
        create_plugin_skill(&plugin_install, "some-skill");

        let registry = json!({
            "plugins": [{
                "name": "disabled-plugin",
                "enabled": false,
                "installPath": plugin_install.to_str().unwrap()
            }]
        });
        write_installed_plugins(&orion_home, &registry.to_string());

        let results = enumerate_plugin_skills(&orion_home);
        assert!(results.is_empty(), "disabled plugin skills should not be returned");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn plugin_skills_missing_registry_file() {
        let orion_home = make_temp_dir("ps_no_reg");
        // Do NOT create installed_plugins.json

        let results = enumerate_plugin_skills(&orion_home);
        assert!(results.is_empty(), "missing registry should return empty vec");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn plugin_skills_malformed_json() {
        let orion_home = make_temp_dir("ps_bad_json");
        write_installed_plugins(&orion_home, "{ this is not valid json !!!");

        let results = enumerate_plugin_skills(&orion_home);
        assert!(results.is_empty(), "malformed JSON should return empty vec");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn plugin_skills_missing_install_path() {
        let orion_home = make_temp_dir("ps_no_path");

        // Plugin entry has name and enabled but NO installPath field
        let registry = json!({
            "plugins": [{
                "name": "broken-plugin",
                "enabled": true
            }]
        });
        write_installed_plugins(&orion_home, &registry.to_string());

        let results = enumerate_plugin_skills(&orion_home);
        assert!(results.is_empty(), "plugin without installPath should be skipped");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn plugin_skills_no_skill_md() {
        let orion_home = make_temp_dir("ps_no_md");
        let plugin_install = orion_home.join("ext").join("bare-plugin");
        // Create a skill directory but WITHOUT SKILL.md
        let skill_dir = plugin_install.join("skills").join("bare-skill");
        fs::create_dir_all(&skill_dir).unwrap();
        fs::write(skill_dir.join("README.md"), "not a skill").unwrap();

        let registry = json!({
            "plugins": [{
                "name": "bare-plugin",
                "enabled": true,
                "installPath": plugin_install.to_str().unwrap()
            }]
        });
        write_installed_plugins(&orion_home, &registry.to_string());

        let results = enumerate_plugin_skills(&orion_home);
        assert!(results.is_empty(), "directory without SKILL.md should not be returned");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn plugin_skills_hidden_directory_skipped() {
        let orion_home = make_temp_dir("ps_hidden");
        let plugin_install = orion_home.join("ext").join("hid-plugin");
        // Create a hidden skill directory WITH SKILL.md — should still be skipped
        create_plugin_skill(&plugin_install, ".hidden-skill");

        let registry = json!({
            "plugins": [{
                "name": "hid-plugin",
                "enabled": true,
                "installPath": plugin_install.to_str().unwrap()
            }]
        });
        write_installed_plugins(&orion_home, &registry.to_string());

        let results = enumerate_plugin_skills(&orion_home);
        assert!(results.is_empty(), "hidden directories should be skipped");

        let _ = fs::remove_dir_all(&orion_home);
    }

    // ─── enumerate_user_skills ─────────────────────────────────────────

    #[test]
    fn user_skills_happy_path() {
        let orion_home = make_temp_dir("us_happy");
        create_user_skill(&orion_home, "my-user-skill");

        let results = enumerate_user_skills(&orion_home);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["name"], "my-user-skill");
        assert_eq!(results[0]["isDirectory"], true);
        assert_eq!(results[0]["source"], "user");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn user_skills_missing_skills_dir() {
        let orion_home = make_temp_dir("us_no_dir");
        // Do NOT create .orion/skills/

        let results = enumerate_user_skills(&orion_home);
        assert!(results.is_empty(), "missing .orion/skills/ should return empty vec");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[cfg(unix)]
    #[test]
    fn user_skills_symlink_skipped() {
        let orion_home = make_temp_dir("us_symlink");
        // Create a real skill directory to point to
        let real_dir = orion_home.join("real-skill");
        fs::create_dir_all(&real_dir).unwrap();
        fs::write(real_dir.join("SKILL.md"), "# Real Skill").unwrap();

        // Create the symlink in .orion/skills/
        let user_skills_dir = orion_home.join(".orion").join("skills");
        fs::create_dir_all(&user_skills_dir).unwrap();
        std::os::unix::fs::symlink(&real_dir, user_skills_dir.join("linked-skill")).unwrap();

        let results = enumerate_user_skills(&orion_home);
        assert!(results.is_empty(), "symlinked directories should be skipped");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn user_skills_hidden_directory_skipped() {
        let orion_home = make_temp_dir("us_hidden");
        create_user_skill(&orion_home, ".hidden");

        let results = enumerate_user_skills(&orion_home);
        assert!(results.is_empty(), "hidden directories should be skipped");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn user_skills_no_skill_md() {
        let orion_home = make_temp_dir("us_no_md");
        let skill_dir = orion_home.join(".orion").join("skills").join("bare-skill");
        fs::create_dir_all(&skill_dir).unwrap();
        fs::write(skill_dir.join("notes.txt"), "just notes").unwrap();

        let results = enumerate_user_skills(&orion_home);
        assert!(results.is_empty(), "directory without SKILL.md should not be returned");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn user_skills_multiple_skills() {
        let orion_home = make_temp_dir("us_multi");
        create_user_skill(&orion_home, "alpha-skill");
        create_user_skill(&orion_home, "beta-skill");

        let results = enumerate_user_skills(&orion_home);
        assert_eq!(results.len(), 2, "both valid skill dirs should be returned");

        let names: Vec<&str> = results
            .iter()
            .map(|v| v["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"alpha-skill"));
        assert!(names.contains(&"beta-skill"));

        // Both should have source: "user"
        for entry in &results {
            assert_eq!(entry["source"], "user");
            assert_eq!(entry["isDirectory"], true);
        }

        let _ = fs::remove_dir_all(&orion_home);
    }

    // ─── enumerate functions do NOT dedup (caller dedup test) ──────────

    #[test]
    fn plugin_enumerate_does_not_filter_common_names() {
        // Verify that enumerate_plugin_skills returns a skill named "commit"
        // (a name that also exists in built-in skills). No filtering at this level.
        let orion_home = make_temp_dir("ps_no_dedup");
        let plugin_install = orion_home.join("ext").join("override-plugin");
        create_plugin_skill(&plugin_install, "commit");

        let registry = json!({
            "plugins": [{
                "name": "override-plugin",
                "enabled": true,
                "installPath": plugin_install.to_str().unwrap()
            }]
        });
        write_installed_plugins(&orion_home, &registry.to_string());

        let results = enumerate_plugin_skills(&orion_home);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["name"], "commit");
        assert_eq!(results[0]["source"], "plugin");

        let _ = fs::remove_dir_all(&orion_home);
    }

    #[test]
    fn user_enumerate_does_not_filter_common_names() {
        // Verify that enumerate_user_skills returns a skill named "commit"
        // (a name that also exists in built-in skills). No filtering at this level.
        let orion_home = make_temp_dir("us_no_dedup");
        create_user_skill(&orion_home, "commit");

        let results = enumerate_user_skills(&orion_home);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["name"], "commit");
        assert_eq!(results[0]["source"], "user");

        let _ = fs::remove_dir_all(&orion_home);
    }
}
