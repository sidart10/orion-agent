//! Design-system registry IPC.
//!
//! Lists the available design systems (bundled `prompts/design-systems/` +
//! per-vault `<vault>/.orion/design-systems/`) and reads/writes the per-vault
//! default ("house style") at `<vault>/.orion/design-system.json`.
//!
//! The ACTIVE design system is injected into the agent system prompt by the
//! sidecar (`src-tauri/sidecar/design-systems/inject.mjs`); these commands only
//! power the Settings picker. Storage is filesystem (no DB) so the house style
//! travels with vault backup/sync — same convention the sidecar reads.

use crate::vault;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// A few key brand tokens parsed from a design system's `tokens.css` `:root`,
/// so the Settings picker can render a real visual preview (swatches + fonts)
/// of what selecting this brand produces. All optional (legacy prose-only
/// systems may lack a tokens.css).
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemPreview {
    pub bg: Option<String>,
    pub surface: Option<String>,
    pub fg: Option<String>,
    pub muted: Option<String>,
    pub border: Option<String>,
    pub accent: Option<String>,
    pub font_display: Option<String>,
    pub font_body: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemSummary {
    pub slug: String,
    pub name: String,
    pub category: Option<String>,
    /// "bundled" | "user"
    pub source: String,
    /// Brand preview tokens (colors + fonts) parsed from tokens.css.
    pub preview: DesignSystemPreview,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSystemTokens {
    pub slug: String,
    pub name: String,
    pub category: Option<String>,
    /// "bundled" | "user"
    pub source: String,
    /// Brand preview tokens (colors + fonts) parsed from tokens.css.
    pub preview: DesignSystemPreview,
    /// Raw tokens.css so the artifact iframe can render with the active brand.
    pub tokens_css: Option<String>,
}

/// Parse the key brand tokens from `<dir>/tokens.css` `:root`. Tolerant: each
/// declaration is `--name: value;` (trailing `/* comment */` after `;` ignored).
fn parse_tokens_css(dir: &Path) -> DesignSystemPreview {
    let mut p = DesignSystemPreview::default();
    let txt = match std::fs::read_to_string(dir.join("tokens.css")) {
        Ok(t) => t,
        Err(_) => return p,
    };
    for raw in txt.lines() {
        let line = raw.trim();
        if !line.starts_with("--") {
            continue;
        }
        let Some((name, rest)) = line.split_once(':') else {
            continue;
        };
        let value = rest.split(';').next().unwrap_or("").trim().to_string();
        if value.is_empty() {
            continue;
        }
        match name.trim() {
            "--bg" => p.bg = Some(value),
            "--surface" => p.surface = Some(value),
            "--fg" => p.fg = Some(value),
            "--muted" => p.muted = Some(value),
            "--border" => p.border = Some(value),
            "--accent" => p.accent = Some(value),
            "--font-display" => p.font_display = Some(value),
            "--font-body" => p.font_body = Some(value),
            _ => {}
        }
    }
    p
}

fn read_name_category(dir: &Path) -> (Option<String>, Option<String>) {
    if let Ok(txt) = std::fs::read_to_string(dir.join("manifest.json")) {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&txt) {
            return (
                json.get("name").and_then(|v| v.as_str()).map(String::from),
                json.get("category").and_then(|v| v.as_str()).map(String::from),
            );
        }
    }
    (None, None)
}

fn read_design_system_tokens(dir: &Path, slug: &str, source: &str) -> Option<DesignSystemTokens> {
    if !dir.join("DESIGN.md").exists() {
        return None;
    }
    let (name, category) = read_name_category(dir);
    let preview = parse_tokens_css(dir);
    let tokens_css = std::fs::read_to_string(dir.join("tokens.css")).ok();
    Some(DesignSystemTokens {
        name: name.unwrap_or_else(|| slug.to_string()),
        category,
        source: source.to_string(),
        slug: slug.to_string(),
        preview,
        tokens_css,
    })
}

/// Scan one layer; a folder is a design system iff it contains DESIGN.md.
/// Inserts into `out` keyed by slug so a later layer (user) overrides an
/// earlier one (bundled) of the same slug — vault-over-bundle.
fn scan_layer(dir: &Path, source: &str, out: &mut BTreeMap<String, DesignSystemSummary>) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let slug = entry.file_name().to_string_lossy().to_string();
        if slug.starts_with('.') || slug.starts_with('_') {
            continue;
        }
        if !path.join("DESIGN.md").exists() {
            continue;
        }
        let (name, category) = read_name_category(&path);
        let preview = parse_tokens_css(&path);
        out.insert(
            slug.clone(),
            DesignSystemSummary {
                name: name.unwrap_or_else(|| slug.clone()),
                category,
                source: source.to_string(),
                slug,
                preview,
            },
        );
    }
}

fn default_file(vault_state: &tauri::State<'_, vault::ActiveVaultState>) -> PathBuf {
    vault::paths::get_orion_home_from_state(vault_state)
        .join(".orion")
        .join("design-system.json")
}

/// List available design systems (bundled + vault, vault-over-bundle).
#[tauri::command]
pub async fn list_design_systems(
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
) -> Result<Vec<DesignSystemSummary>, String> {
    let mut map: BTreeMap<String, DesignSystemSummary> = BTreeMap::new();
    if let Ok(prompts) = crate::commands::capability::resolve_prompts_dir(&app) {
        scan_layer(&prompts.join("design-systems"), "bundled", &mut map);
    }
    let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
    scan_layer(
        &orion_home.join(".orion").join("design-systems"),
        "user",
        &mut map,
    );
    Ok(map.into_values().collect())
}

/// Read one design system's raw tokens.css payload for the artifact renderer.
/// Vault/user systems override bundled systems with the same slug.
#[tauri::command]
pub async fn get_design_system_tokens(
    app: tauri::AppHandle,
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
    slug: String,
) -> Result<Option<DesignSystemTokens>, String> {
    if slug.is_empty()
        || !slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid design-system slug".to_string());
    }

    let mut found: Option<DesignSystemTokens> = None;
    if let Ok(prompts) = crate::commands::capability::resolve_prompts_dir(&app) {
        let bundled_dir = prompts.join("design-systems").join(&slug);
        found = read_design_system_tokens(&bundled_dir, &slug, "bundled");
    }

    let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
    let user_dir = orion_home.join(".orion").join("design-systems").join(&slug);
    if let Some(user_system) = read_design_system_tokens(&user_dir, &slug, "user") {
        found = Some(user_system);
    }

    Ok(found)
}

/// Read the per-vault default design-system slug ("house style"), or None.
#[tauri::command]
pub async fn get_design_system_default(
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
) -> Result<Option<String>, String> {
    match std::fs::read_to_string(default_file(&vault_state)) {
        Ok(txt) => {
            let json: serde_json::Value =
                serde_json::from_str(&txt).map_err(|e| e.to_string())?;
            Ok(json
                .get("default")
                .and_then(|v| v.as_str())
                .map(String::from)
                .filter(|s| !s.is_empty()))
        }
        Err(_) => Ok(None),
    }
}

/// Set (or clear, when `slug` is None/empty) the per-vault default design system.
#[tauri::command]
pub async fn set_design_system_default(
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
    slug: Option<String>,
) -> Result<(), String> {
    let path = default_file(&vault_state);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = match slug {
        Some(s) if !s.is_empty() => {
            if !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                return Err("Invalid design-system slug".to_string());
            }
            serde_json::json!({ "default": s })
        }
        _ => serde_json::json!({}),
    };
    std::fs::write(&path, serde_json::to_string_pretty(&body).unwrap())
        .map_err(|e| e.to_string())
}

/// Per-project design-system override file: `<projectDir>/.orion/design-system.json`
/// (same shape as the vault default). The sidecar reads it with higher precedence
/// than the vault default; absent → the project inherits the house style.
fn project_default_file(project_dir: &str) -> PathBuf {
    PathBuf::from(project_dir)
        .join(".orion")
        .join("design-system.json")
}

/// Read a project's active design-system slug (its override), or None.
#[tauri::command]
pub async fn get_project_design_system(project_dir: String) -> Result<Option<String>, String> {
    match std::fs::read_to_string(project_default_file(&project_dir)) {
        Ok(txt) => {
            let json: serde_json::Value =
                serde_json::from_str(&txt).map_err(|e| e.to_string())?;
            Ok(json
                .get("default")
                .and_then(|v| v.as_str())
                .map(String::from)
                .filter(|s| !s.is_empty()))
        }
        Err(_) => Ok(None),
    }
}

/// Set (or clear, when `slug` is None/empty) a project's design-system override.
/// Clearing makes the project inherit the vault house style.
#[tauri::command]
pub async fn set_project_design_system(
    project_dir: String,
    slug: Option<String>,
) -> Result<(), String> {
    if project_dir.is_empty() {
        return Err("project_dir is required".to_string());
    }
    let path = project_default_file(&project_dir);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = match slug {
        Some(s) if !s.is_empty() => {
            if !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                return Err("Invalid design-system slug".to_string());
            }
            serde_json::json!({ "default": s })
        }
        _ => serde_json::json!({}),
    };
    std::fs::write(&path, serde_json::to_string_pretty(&body).unwrap())
        .map_err(|e| e.to_string())
}

// ── D.4 review-gated authoring seam: pending (staged) candidates ─────────────

/// A staged import awaiting the user's accept/reject (D.4). Mirrors the sidecar
/// `pending.mjs` staged-manifest shape so the Settings "Pending" section can
/// render provenance + the token-contract self-check on the candidate.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingDesignSystem {
    pub slug: String,
    pub name: String,
    pub category: Option<String>,
    /// The `{type, origin}` the brand was imported from (staged provenance).
    pub source: Option<serde_json::Value>,
    /// Token-capture report.
    pub grade: Option<String>,
    pub score: Option<i64>,
    pub core_source_backed: Option<i64>,
    pub core_tokens: Option<i64>,
    /// Token-contract self-check rollup.
    pub self_check_ok: bool,
    pub self_check_error_count: i64,
    pub self_check_warn_count: i64,
    /// Brand preview tokens (swatches + fonts) for the review card.
    pub preview: DesignSystemPreview,
}

fn pending_design_systems_dir(
    vault_state: &tauri::State<'_, vault::ActiveVaultState>,
) -> PathBuf {
    vault::paths::get_orion_home_from_state(vault_state)
        .join(".orion")
        .join("design-systems")
        .join(".pending")
}

fn live_design_systems_dir(
    vault_state: &tauri::State<'_, vault::ActiveVaultState>,
) -> PathBuf {
    vault::paths::get_orion_home_from_state(vault_state)
        .join(".orion")
        .join("design-systems")
}

/// A slug is a single path segment: ascii-alnum + `-`/`_` (no `/`, no `..`).
fn valid_design_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// List staged candidates (D.4). Reads `.pending/*/manifest.json` for the
/// provenance + self-check the review UI renders. Empty when none.
#[tauri::command]
pub async fn list_pending_design_systems(
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
) -> Result<Vec<PendingDesignSystem>, String> {
    let dir = pending_design_systems_dir(&vault_state);
    let mut out: Vec<PendingDesignSystem> = Vec::new();
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return Ok(out),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() || !path.join("DESIGN.md").exists() {
            continue;
        }
        let slug = entry.file_name().to_string_lossy().to_string();
        let manifest: serde_json::Value = std::fs::read_to_string(path.join("manifest.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or(serde_json::Value::Null);
        let staged = manifest.get("staged");
        let report = staged.and_then(|s| s.get("report"));
        let self_check = staged.and_then(|s| s.get("selfCheck"));
        out.push(PendingDesignSystem {
            name: manifest
                .get("name")
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or_else(|| slug.clone()),
            category: manifest
                .get("category")
                .and_then(|v| v.as_str())
                .map(String::from),
            source: staged
                .and_then(|s| s.get("source"))
                .cloned()
                .filter(|v| !v.is_null()),
            grade: report
                .and_then(|r| r.get("grade"))
                .and_then(|v| v.as_str())
                .map(String::from),
            score: report.and_then(|r| r.get("score")).and_then(|v| v.as_i64()),
            core_source_backed: report
                .and_then(|r| r.get("coreSourceBacked"))
                .and_then(|v| v.as_i64()),
            core_tokens: report
                .and_then(|r| r.get("coreTokens"))
                .and_then(|v| v.as_i64()),
            self_check_ok: self_check
                .and_then(|s| s.get("ok"))
                .and_then(|v| v.as_bool())
                .unwrap_or(true),
            self_check_error_count: self_check
                .and_then(|s| s.get("errorCount"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0),
            self_check_warn_count: self_check
                .and_then(|s| s.get("warnCount"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0),
            preview: parse_tokens_css(&path),
            slug,
        });
    }
    out.sort_by(|a, b| a.slug.cmp(&b.slug));
    Ok(out)
}

/// Promote a staged candidate to the live design-system layer (D.4 accept).
/// Moves `.pending/<slug>/` → `<slug>/` and flips `importMode` → "imported".
/// Refuses to clobber an existing live system of the same slug unless `force`.
#[tauri::command]
pub async fn accept_design_system(
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
    slug: String,
    force: Option<bool>,
) -> Result<(), String> {
    if !valid_design_slug(&slug) {
        return Err("Invalid design-system slug".to_string());
    }
    let from = pending_design_systems_dir(&vault_state).join(&slug);
    if !from.join("DESIGN.md").exists() {
        return Err(format!("No pending design system \"{slug}\"."));
    }
    let to = live_design_systems_dir(&vault_state).join(&slug);
    if to.exists() {
        if !force.unwrap_or(false) {
            return Err(format!(
                "A design system \"{slug}\" already exists. Accept with force to replace it."
            ));
        }
        std::fs::remove_dir_all(&to).map_err(|e| e.to_string())?;
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&from, &to).map_err(|e| e.to_string())?;

    // The promoted system is a normal imported system now.
    let manifest_path = to.join("manifest.json");
    if let Ok(txt) = std::fs::read_to_string(&manifest_path) {
        if let Ok(mut m) = serde_json::from_str::<serde_json::Value>(&txt) {
            if let Some(obj) = m.as_object_mut() {
                obj.insert("importMode".to_string(), serde_json::json!("imported"));
            }
            let _ = std::fs::write(
                &manifest_path,
                serde_json::to_string_pretty(&m).unwrap_or(txt) + "\n",
            );
        }
    }
    Ok(())
}

/// Discard a staged candidate (D.4 reject). Idempotent.
#[tauri::command]
pub async fn reject_design_system(
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
    slug: String,
) -> Result<(), String> {
    if !valid_design_slug(&slug) {
        return Err("Invalid design-system slug".to_string());
    }
    let dir = pending_design_systems_dir(&vault_state).join(&slug);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}
