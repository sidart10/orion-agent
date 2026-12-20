//! Agent Commands
//!
//! IMPL-002 (read): `list_agents`, `get_agent` — read-only views over the
//! `agents` DB table (migration 0045). The DB row is a cache of the
//! filesystem truth at `<builtinDir>/<slug>/` or `<vaultDir>/<slug>/`.
//!
//! IMPL-006 (CRUD): `create_agent`, `update_agent`, `archive_agent`,
//! `delete_agent` — vault-scoped writes. Built-in agents under
//! `prompts/agents/` are READ-ONLY; to override a built-in, the user must
//! create a vault entry with the same slug.
//!
//! Folder is truth, DB is derived (D7). Therefore CRUD routes mutations:
//!   • Content fields (name, description, avatar_emoji, provider, model,
//!     tools, fallback_models, color, thinking, output, etc.) → write to
//!     `config.yaml`. The DB picks them up on the next reconcile.
//!   • Runtime-only fields (is_archived, custom_env, custom_args,
//!     mcp_config, max_concurrent_runs) → write directly to the DB row.
//!     The reconcile's `ON CONFLICT(id) DO UPDATE SET` clause leaves these
//!     columns alone, so DB writes survive the next reconcile.
//!   • Bodies (AGENTS.md / SOUL.md / MEMORY.md) → write to disk.
//!
//! Atomic writes use `tempfile::NamedTempFile::new_in(parent_dir)` + `persist()`
//! (rename(2)) so a crash mid-write cannot leave a partial file. After every
//! successful mutation we trigger an `agents_reload` IPC broadcast so the
//! sidecar's in-process loader rebuilds the derived columns and the frontend
//! receives an `agentsReloaded` event.
//!
//! Convention:
//!   • `#[serde(rename_all = "camelCase")]` on every public struct so
//!     TypeScript consumers receive `avatarEmoji`, `sourcePath`, etc.

use crate::db::DbState;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::commands::tool_validation::{
    log_tool_validation_warnings, validate_agent_config_tools,
};

/// Agent row mirroring the `agents` table schema from migration 0045.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub description: String,
    pub avatar_emoji: Option<String>,
    pub source_path: String,
    pub provider: String,
    pub model: Option<String>,
    pub custom_env: Option<String>,
    pub custom_args: Option<String>,
    pub mcp_config: Option<String>,
    pub max_concurrent_runs: i64,
    pub is_archived: bool,
    pub created_at: String,
    pub updated_at: String,
    /// Agent visibility surface (migration 0052). One of `chat` | `subagent` | `both`.
    pub visibility: String,
}

fn row_to_agent(row: &rusqlite::Row<'_>) -> rusqlite::Result<Agent> {
    let is_archived: i64 = row.get(12)?;
    Ok(Agent {
        id: row.get(0)?,
        name: row.get(1)?,
        slug: row.get(2)?,
        description: row.get(3)?,
        avatar_emoji: row.get(4)?,
        source_path: row.get(5)?,
        provider: row.get(6)?,
        model: row.get(7)?,
        custom_env: row.get(8)?,
        custom_args: row.get(9)?,
        mcp_config: row.get(10)?,
        max_concurrent_runs: row.get(11)?,
        is_archived: is_archived != 0,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
        visibility: row.get(15)?,
    })
}

/// Core query for `list_agents`, parameterized over a raw connection so it is
/// unit-testable without a Tauri `State<DbState>` wrapper. The command below is
/// a thin lock-and-delegate shell around this helper.
fn list_agents_query(conn: &rusqlite::Connection) -> Result<Vec<Agent>, String> {
    let mut stmt = match conn.prepare(
        r#"
        SELECT id, name, slug, description, avatar_emoji, source_path,
               provider, model, custom_env, custom_args, mcp_config,
               max_concurrent_runs, is_archived, created_at, updated_at,
               visibility
        FROM agents
        WHERE is_archived = 0
        ORDER BY name ASC
        "#,
    ) {
        Ok(s) => s,
        Err(e) => {
            // Graceful pre-0052 degradation: a DB missing the `visibility`
            // column (migration 0052 not applied / rolled back) raises
            // "no such column: visibility". Treat it like a missing table —
            // return an empty catalog rather than failing the whole UI.
            if e.to_string().contains("no such table")
                || e.to_string().contains("no such column")
            {
                return Ok(Vec::new());
            }
            return Err(format!("list_agents prepare failed: {}", e));
        }
    };

    let agents = stmt
        .query_map([], row_to_agent)
        .map_err(|e| format!("list_agents query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(a) => Some(a),
            Err(e) => {
                eprintln!("[agents] Row parse error in list_agents: {}", e);
                None
            }
        })
        .collect();

    Ok(agents)
}

/// List every non-archived agent, ordered by `name` ASC.
#[tauri::command]
pub fn list_agents(db: State<'_, DbState>) -> Result<Vec<Agent>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    list_agents_query(&conn)
}

/// Fetch a single agent by slug. Returns `None` if no matching row.
#[tauri::command]
pub fn get_agent(slug: String, db: State<'_, DbState>) -> Result<Option<Agent>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let result = conn.query_row(
        r#"
        SELECT id, name, slug, description, avatar_emoji, source_path,
               provider, model, custom_env, custom_args, mcp_config,
               max_concurrent_runs, is_archived, created_at, updated_at,
               visibility
        FROM agents
        WHERE slug = ?
        "#,
        [&slug],
        row_to_agent,
    );

    match result {
        Ok(a) => Ok(Some(a)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => {
            // Graceful pre-0052 degradation: see `list_agents`.
            if e.to_string().contains("no such table")
                || e.to_string().contains("no such column")
            {
                return Ok(None);
            }
            Err(format!("get_agent query failed: {}", e))
        }
    }
}

// ---------------------------------------------------------------------------
// IMPL-006 — CRUD: create / update / archive / delete
// ---------------------------------------------------------------------------

/// Subset of `config.yaml` fields the frontend can write through CRUD.
///
/// Snake_case wire keys are produced because Rust receives JSON via Tauri's
/// IPC layer with our `rename_all = "camelCase"` policy → frontend sends
/// camelCase, serde maps them onto these snake_case Rust fields.
///
/// Every field is `Option<…>`. For `update_agent` `None` means "leave the
/// existing value alone". For `create_agent` `None` means "omit the key
/// from the YAML map".
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentContentPatch {
    pub name: Option<String>,
    pub description: Option<String>,
    pub avatar_emoji: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub tools: Option<Vec<String>>,
    pub color: Option<String>,
    pub thinking: Option<String>,
    pub fallback_models: Option<Vec<String>>,
    pub output: Option<String>,
    pub default_reads: Option<Vec<String>>,
    pub default_progress: Option<bool>,
    pub max_subagent_depth: Option<i64>,
    /// Where the agent surfaces: 'chat' | 'subagent' | 'both'. A config.yaml
    /// key the loader projects onto the DB `visibility` column.
    pub visibility: Option<String>,
}

/// Subset of DB-only columns the frontend can mutate without round-tripping
/// through `config.yaml`. The reconcile leaves these columns alone (see
/// `initLoader.mjs::reconcile`'s ON CONFLICT clause).
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRuntimePatch {
    pub is_archived: Option<bool>,
    pub custom_env: Option<String>,
    pub custom_args: Option<String>,
    pub mcp_config: Option<String>,
    pub max_concurrent_runs: Option<i64>,
}

/// Aggregate update payload — frontend sends one or both halves.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUpdatePatch {
    #[serde(default)]
    pub content: Option<AgentContentPatch>,
    #[serde(default)]
    pub runtime: Option<AgentRuntimePatch>,
    /// Optional new body for AGENTS.md (full replacement).
    #[serde(default)]
    pub agents_md: Option<String>,
    /// Optional new body for SOUL.md (None leaves it; empty string deletes).
    #[serde(default)]
    pub soul_md: Option<String>,
    /// Optional new body for MEMORY.md (None leaves it; empty string deletes).
    #[serde(default)]
    pub memory_md: Option<String>,
    /// Optional VERBATIM replacement of config.yaml (raw editor). Validated to
    /// parse as a YAML mapping before writing. Vault-only. Takes precedence
    /// over `content` when both are set (raw wins).
    #[serde(default)]
    pub config_yaml: Option<String>,
}

/// Payload for `create_agent`.
///
/// `vault_local` MUST be `true` in v1. Built-in agents are scaffolded at
/// build time, not via this IPC — passing `false` returns an error. The
/// flag exists so future versions can add builtin authoring without
/// changing the wire shape.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAgentInput {
    pub slug: String,
    pub name: String,
    pub description: String,
    /// Required body of AGENTS.md.
    pub agents_md: String,
    /// Optional persona (top-level only — D9 drops SOUL for subagents).
    #[serde(default)]
    pub soul_md: Option<String>,
    /// Optional static seed memory (D8 — v1 is static only).
    #[serde(default)]
    pub memory_md: Option<String>,
    /// Optional content overrides (provider, model, tools, …).
    #[serde(default)]
    pub config: Option<AgentContentPatch>,
    /// Optional initial runtime values (custom_env, mcp_config, …).
    #[serde(default)]
    pub runtime: Option<AgentRuntimePatch>,
    /// Must be `true`. Reserved for future builtin authoring.
    pub vault_local: bool,
}

// ---------------------------------------------------------------------------
// Helpers — slug validation, path resolution, atomic writes
// ---------------------------------------------------------------------------

/// Reject anything that is not a folder-safe agent slug.
///
/// Allowed: lowercase letters, digits, `-`, `_`. 1..=64 chars. No path
/// separators, no leading dots. Mirrors `loader.mjs::resolveAgentDir`'s
/// traversal guard.
fn validate_slug(slug: &str) -> Result<(), String> {
    if slug.is_empty() {
        return Err("slug cannot be empty".to_string());
    }
    if slug.len() > 64 {
        return Err("slug too long (max 64 chars)".to_string());
    }
    if slug.starts_with('.') {
        return Err("slug cannot start with '.'".to_string());
    }
    if slug.contains('/') || slug.contains('\\') || slug.contains("..") {
        return Err("slug contains illegal path characters".to_string());
    }
    for c in slug.chars() {
        let ok = c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_';
        if !ok {
            return Err(format!(
                "slug contains illegal character '{}' (allowed: a-z 0-9 - _)",
                c
            ));
        }
    }
    Ok(())
}

/// Build the canonical vault folder path for an agent slug.
fn vault_agent_dir(vault_root: &Path, slug: &str) -> PathBuf {
    vault_root.join("agents").join(slug)
}

/// Returns true when `path` is under one of the bundle's built-in agent
/// directories (currently `prompts/agents/`). Built-in agents are
/// READ-ONLY via this CRUD surface.
fn is_builtin_source_path(path: &str) -> bool {
    // Match either bundled (relative) or absolute installs. The reconcile
    // always stores ABSOLUTE paths (workspace.dir), so substring matching
    // on the well-known bundle segment is safe.
    let normalized = path.replace('\\', "/");
    normalized.contains("/prompts/agents/") || normalized.starts_with("prompts/agents/")
}

/// Atomically replace `target` with `content`. Uses tempfile+persist so a
/// crash mid-write leaves the previous file intact (rename(2) on POSIX,
/// MoveFileEx on Windows).
fn atomic_write(target: &Path, content: &str) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("no parent directory for {}", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("create parent dir {}: {}", parent.display(), e))?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("tempfile in {}: {}", parent.display(), e))?;
    tmp.write_all(content.as_bytes())
        .map_err(|e| format!("write tempfile: {}", e))?;
    tmp.flush().map_err(|e| format!("flush tempfile: {}", e))?;
    tmp.persist(target)
        .map_err(|e| format!("persist {} (atomic rename failed): {}", target.display(), e))?;
    Ok(())
}

/// Serialize `AgentContentPatch` into the YAML map shape expected by
/// `loader.mjs::parseConfigYaml`. Required keys (`name`, `description`)
/// are validated by the caller; this function just emits whatever fields
/// are `Some`.
fn config_yaml_string(name: &str, description: &str, patch: &AgentContentPatch) -> Result<String, String> {
    use serde_yaml::{Mapping, Value};
    let mut map = Mapping::new();
    map.insert(Value::String("name".into()), Value::String(name.into()));
    map.insert(
        Value::String("description".into()),
        Value::String(description.into()),
    );
    if let Some(v) = &patch.avatar_emoji {
        map.insert(Value::String("avatar_emoji".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.provider {
        map.insert(Value::String("provider".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.model {
        map.insert(Value::String("model".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.tools {
        let seq: Vec<Value> = v.iter().map(|s| Value::String(s.clone())).collect();
        map.insert(Value::String("tools".into()), Value::Sequence(seq));
    }
    if let Some(v) = &patch.color {
        map.insert(Value::String("color".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.thinking {
        map.insert(Value::String("thinking".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.fallback_models {
        let seq: Vec<Value> = v.iter().map(|s| Value::String(s.clone())).collect();
        map.insert(Value::String("fallback_models".into()), Value::Sequence(seq));
    }
    if let Some(v) = &patch.output {
        map.insert(Value::String("output".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.default_reads {
        let seq: Vec<Value> = v.iter().map(|s| Value::String(s.clone())).collect();
        map.insert(Value::String("default_reads".into()), Value::Sequence(seq));
    }
    if let Some(v) = patch.default_progress {
        map.insert(Value::String("default_progress".into()), Value::Bool(v));
    }
    if let Some(v) = patch.max_subagent_depth {
        map.insert(
            Value::String("max_subagent_depth".into()),
            Value::Number(v.into()),
        );
    }
    if let Some(v) = &patch.visibility {
        map.insert(Value::String("visibility".into()), Value::String(v.clone()));
    }
    serde_yaml::to_string(&Value::Mapping(map))
        .map_err(|e| format!("serialize config.yaml: {}", e))
}

/// Read+merge an existing config.yaml with a content patch, returning the
/// new YAML string. Required `name` / `description` are sourced from the
/// patch when present, otherwise from the existing file.
fn merge_config_yaml(existing_path: &Path, patch: &AgentContentPatch) -> Result<String, String> {
    let raw = fs::read_to_string(existing_path)
        .map_err(|e| format!("read {}: {}", existing_path.display(), e))?;
    let existing: serde_yaml::Value = serde_yaml::from_str(&raw)
        .map_err(|e| format!("parse {}: {}", existing_path.display(), e))?;
    let map = match existing {
        serde_yaml::Value::Mapping(m) => m,
        _ => return Err(format!("{} is not a YAML mapping", existing_path.display())),
    };

    fn get_str<'a>(m: &'a serde_yaml::Mapping, key: &str) -> Option<&'a str> {
        m.get(serde_yaml::Value::String(key.into())).and_then(|v| v.as_str())
    }

    let mut merged = map.clone();

    // Apply patch.
    use serde_yaml::Value;
    if let Some(v) = &patch.name {
        merged.insert(Value::String("name".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.description {
        merged.insert(Value::String("description".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.avatar_emoji {
        merged.insert(Value::String("avatar_emoji".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.provider {
        merged.insert(Value::String("provider".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.model {
        merged.insert(Value::String("model".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.tools {
        let seq: Vec<Value> = v.iter().map(|s| Value::String(s.clone())).collect();
        merged.insert(Value::String("tools".into()), Value::Sequence(seq));
    }
    if let Some(v) = &patch.color {
        merged.insert(Value::String("color".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.thinking {
        merged.insert(Value::String("thinking".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.fallback_models {
        let seq: Vec<Value> = v.iter().map(|s| Value::String(s.clone())).collect();
        merged.insert(Value::String("fallback_models".into()), Value::Sequence(seq));
    }
    if let Some(v) = &patch.output {
        merged.insert(Value::String("output".into()), Value::String(v.clone()));
    }
    if let Some(v) = &patch.default_reads {
        let seq: Vec<Value> = v.iter().map(|s| Value::String(s.clone())).collect();
        merged.insert(Value::String("default_reads".into()), Value::Sequence(seq));
    }
    if let Some(v) = patch.default_progress {
        merged.insert(Value::String("default_progress".into()), Value::Bool(v));
    }
    if let Some(v) = patch.max_subagent_depth {
        merged.insert(
            Value::String("max_subagent_depth".into()),
            Value::Number(v.into()),
        );
    }
    if let Some(v) = &patch.visibility {
        merged.insert(Value::String("visibility".into()), Value::String(v.clone()));
    }

    // Required-field guard: name + description must remain non-empty after merge.
    let name_ok = get_str(&merged, "name").map(|s| !s.trim().is_empty()).unwrap_or(false);
    let desc_ok = get_str(&merged, "description")
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if !name_ok || !desc_ok {
        return Err("config.yaml requires non-empty name + description".to_string());
    }

    serde_yaml::to_string(&Value::Mapping(merged))
        .map_err(|e| format!("serialize merged config.yaml: {}", e))
}

/// Re-derive the agent's DB row (name/description/model/provider/visibility/
/// avatar_emoji/source_path) from its on-disk config.yaml so the index reflects
/// a create/edit IMMEDIATELY — without waiting on the Node reconcile (which only
/// runs when a live SDK sidecar receives the broadcast). Preserves runtime-only
/// columns (is_archived, custom_env, custom_args, mcp_config, max_concurrent_runs).
/// The reconcile later re-derives the same values (idempotent — no drift).
fn sync_agent_db_row_from_config(
    conn: &rusqlite::Connection,
    slug: &str,
    dir: &Path,
    source_path: &str,
) -> Result<(), String> {
    let raw = std::fs::read_to_string(dir.join("config.yaml"))
        .map_err(|e| format!("read config.yaml: {}", e))?;
    let val: serde_yaml::Value =
        serde_yaml::from_str(&raw).map_err(|e| format!("parse config.yaml: {}", e))?;
    let get = |k: &str| val.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
    let name = get("name").unwrap_or_else(|| slug.to_string());
    let description = get("description").unwrap_or_default();
    let model = get("model"); // Option → NULL when inherited
    let provider = get("provider").unwrap_or_else(|| "claude_sdk".to_string());
    let avatar = get("avatar_emoji");
    let visibility = match get("visibility").as_deref() {
        Some("chat") => "chat",
        Some("subagent") => "subagent",
        _ => "both",
    };
    let id = format!("agent_{}", slug);

    // Ensure the row exists (preserves it + runtime columns if already present).
    conn.execute(
        "INSERT OR IGNORE INTO agents (id, name, slug, source_path, provider, max_concurrent_runs, is_archived) \
         VALUES (?, ?, ?, ?, 'claude_sdk', 1, 0)",
        rusqlite::params![&id, &name, slug, source_path],
    )
    .map_err(|e| format!("ensure agent row: {}", e))?;
    conn.execute(
        "UPDATE agents SET name=?, description=?, model=?, provider=?, avatar_emoji=?, \
         visibility=?, source_path=?, updated_at=datetime('now') WHERE slug=?",
        rusqlite::params![
            &name,
            &description,
            model.as_deref(),
            &provider,
            avatar.as_deref(),
            visibility,
            source_path,
            slug
        ],
    )
    .map_err(|e| format!("sync agent row: {}", e))?;
    Ok(())
}

/// Resolve the bundled built-in agent folder `prompts/agents/<slug>/` if it
/// exists (dev: workspace; prod: resource_dir; fallback: cwd). Mirrors
/// `capability.rs::resolve_prompts_dir`. Used to revert to the built-in when a
/// same-slug vault override is deleted.
fn resolve_builtin_agent_dir(app: &AppHandle, slug: &str) -> Option<PathBuf> {
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.join("prompts").join("agents").join(slug));
    if let Some(d) = dev {
        if d.exists() {
            return Some(d);
        }
    }
    if let Ok(resource_dir) = app.path().resource_dir() {
        let d = resource_dir.join("prompts").join("agents").join(slug);
        if d.exists() {
            return Some(d);
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let d = cwd.join("prompts").join("agents").join(slug);
        if d.exists() {
            return Some(d);
        }
    }
    None
}

/// Broadcast `agents_reload` to the sidecar so it re-runs `initLoader` and
/// emits `agentsReloaded` to the frontend. Best-effort — failure to reach
/// the sidecar (e.g. during tests) does NOT fail the CRUD operation.
///
/// `broadcast_ipc` only reaches SDK sidecars already in the registry. Agent
/// CRUD typically happens from the Studio/Library surfaces with NO active chat,
/// so the registry can be empty (the cron + bot services are separate processes
/// that don't handle `agents_reload`). Without a live SDK sidecar the broadcast
/// would no-op and the new/duplicated vault agent would never index. So we
/// `get_or_spawn` a `__system__` sidecar first: spawning runs its boot reconcile
/// (which already scans the freshly-written vault folder) AND it then receives
/// the broadcast to reconcile again — either way the agent gets indexed and
/// `agentsReloaded` reaches the frontend.
fn trigger_agents_reload(app: &AppHandle, vault_root: &Path) {
    let line = json!({
        "type": "agents_reload",
        "new_vault_root": vault_root.to_string_lossy().to_string(),
    })
    .to_string();
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        // Refresh the frontend IMMEDIATELY by emitting the window event from
        // Rust. The DB row was already written by the CRUD command (create
        // upserts the real row; delete removes it; archive flips is_archived),
        // so `useAgents` refetch sees the correct list right away. This is the
        // reliable path — it does NOT depend on a live SDK sidecar receiving
        // the broadcast below.
        if let Err(e) = app_clone.emit(
            "orion://agents/reloaded",
            json!({ "cause": "crud", "viaRust": true }),
        ) {
            eprintln!("[agents] emit orion://agents/reloaded failed: {}", e);
        }

        if let Some(app_state) = app_clone.try_state::<crate::state::AppState>() {
            // Best-effort: also drive the canonical Node reconcile so the
            // DB-derived index is re-validated and the cron/bot/Pi agent
            // caches are invalidated. Reaches whatever SDK sidecars are live;
            // the immediate emit above already refreshed the UI regardless.
            app_state.sidecar_registry.broadcast_ipc(line).await;
            eprintln!("[agents] Emitted agents/reloaded (UI refresh) + broadcast agents_reload after CRUD mutation");
        } else {
            eprintln!("[agents] AppState unavailable — agents_reload broadcast skipped (UI already refreshed)");
        }
    });
}

// ---------------------------------------------------------------------------
// create_agent
// ---------------------------------------------------------------------------

/// Create a new agent in the user's vault.
///
/// Writes:
///   • `<vault>/agents/<slug>/AGENTS.md`     (input.agents_md)
///   • `<vault>/agents/<slug>/config.yaml`   (built from input.name/description/config)
///   • `<vault>/agents/<slug>/SOUL.md`       (only if input.soul_md is `Some`)
///   • `<vault>/agents/<slug>/MEMORY.md`     (only if input.memory_md is `Some`)
///
/// Returns the freshly-loaded `Agent` row after triggering reconcile.
/// The reconcile is async (broadcast IPC), so callers that need the row
/// immediately should follow up with `get_agent(slug)` after the
/// `agentsReloaded` event arrives.
///
/// Errors:
///   • `vault_local must be true` — reserved for future builtin authoring
///   • `slug already exists` — the agent folder is already on disk
///   • `slug contains illegal character …` — see `validate_slug`
#[tauri::command]
pub fn create_agent(
    input: CreateAgentInput,
    app: AppHandle,
    vault: State<'_, crate::vault::ActiveVaultState>,
    db: State<'_, DbState>,
) -> Result<Option<Agent>, String> {
    if !input.vault_local {
        return Err(
            "vault_local must be true — built-in authoring is not available via this IPC"
                .to_string(),
        );
    }
    validate_slug(&input.slug)?;
    if input.name.trim().is_empty() {
        return Err("name cannot be empty".to_string());
    }
    if input.description.trim().is_empty() {
        return Err("description cannot be empty".to_string());
    }
    if input.agents_md.trim().is_empty() {
        return Err("agents_md cannot be empty".to_string());
    }

    let vault_root = crate::vault::paths::get_orion_home_from_state(&vault);
    let dir = vault_agent_dir(&vault_root, &input.slug);

    if dir.exists() {
        return Err(format!(
            "agent slug '{}' already exists at {}",
            input.slug,
            dir.display()
        ));
    }

    fs::create_dir_all(&dir)
        .map_err(|e| format!("create agent dir {}: {}", dir.display(), e))?;

    // Build config.yaml.
    let config_patch = input.config.unwrap_or_default();
    let yaml = config_yaml_string(input.name.trim(), input.description.trim(), &config_patch)?;
    let warnings =
        validate_agent_config_tools(&yaml, &format!("agent '{}'/config.yaml", input.slug))?;
    log_tool_validation_warnings(&warnings);
    atomic_write(&dir.join("config.yaml"), &yaml)?;

    // AGENTS.md required.
    atomic_write(&dir.join("AGENTS.md"), &input.agents_md)?;

    // Optional bodies — only write if Some(non-empty). Writing an empty
    // string would create a zero-byte file the loader would treat as
    // "no SOUL/MEMORY", which is fine but pointless.
    if let Some(soul) = input.soul_md.as_deref() {
        if !soul.trim().is_empty() {
            atomic_write(&dir.join("SOUL.md"), soul)?;
        }
    }
    if let Some(memory) = input.memory_md.as_deref() {
        if !memory.trim().is_empty() {
            atomic_write(&dir.join("MEMORY.md"), memory)?;
        }
    }

    // Immediate DB sync from the config.yaml we just wrote, so the new agent
    // shows up in `list_agents` right away — WITHOUT waiting on the sidecar
    // reconcile (which only runs when a live SDK sidecar receives the broadcast;
    // on idle Studio there is none). Scoped so the lock releases before the
    // runtime patch below re-locks.
    {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        let source_path = dir.to_string_lossy().to_string();
        if let Err(e) = sync_agent_db_row_from_config(&conn, &input.slug, &dir, &source_path) {
            eprintln!("[agents] immediate create db-sync failed for {}: {}", input.slug, e);
        }
    }

    // Apply runtime patch directly to the DB (the reconcile leaves these
    // columns alone, so we can safely upsert them now). The reconcile may
    // also create the row if it has not already — we use INSERT OR IGNORE
    // to scaffold a minimal row, then UPDATE the runtime fields if any.
    if let Some(rt) = input.runtime.as_ref() {
        apply_runtime_patch_to_db(&db, &input.slug, rt, /*upsert_scaffold=*/ true)?;
    }

    trigger_agents_reload(&app, &vault_root);

    // Best-effort: return whatever row the DB currently has. Callers that
    // need the freshly-reconciled row should listen for the
    // `agentsReloaded` IPC event.
    get_agent(input.slug, db)
}

// ---------------------------------------------------------------------------
// update_agent
// ---------------------------------------------------------------------------

/// Update an existing agent.
///
/// Routes mutations:
///   • `patch.content` → merged into `<dir>/config.yaml` via atomic write.
///     Requires the agent to be vault-local; returns Err for built-ins.
///   • `patch.runtime` → applied directly to the `agents` DB row. Allowed
///     for both built-ins AND vault agents (these columns are runtime-only
///     and the reconcile leaves them alone).
///   • `patch.agents_md` / `patch.soul_md` / `patch.memory_md` → atomic
///     write to disk. Requires vault-local. An empty string deletes the
///     optional file (SOUL/MEMORY only); AGENTS.md cannot be cleared.
///
/// Triggers `agents_reload` after any successful mutation.
#[tauri::command]
pub fn update_agent(
    slug: String,
    patch: AgentUpdatePatch,
    app: AppHandle,
    vault: State<'_, crate::vault::ActiveVaultState>,
    db: State<'_, DbState>,
) -> Result<Option<Agent>, String> {
    validate_slug(&slug)?;

    let vault_root = crate::vault::paths::get_orion_home_from_state(&vault);

    // Look up current source_path so we can decide built-in vs vault.
    let existing = get_agent(slug.clone(), db.clone())?;
    let is_builtin = existing
        .as_ref()
        .map(|a| is_builtin_source_path(&a.source_path))
        .unwrap_or(false);

    let touches_disk = patch.content.is_some()
        || patch.config_yaml.is_some()
        || patch.agents_md.is_some()
        || patch.soul_md.is_some()
        || patch.memory_md.is_some();

    if touches_disk && is_builtin {
        return Err(
            "Cannot modify built-in agent's content. To customize a built-in agent, create a vault entry with the same slug."
                .to_string(),
        );
    }

    let dir = vault_agent_dir(&vault_root, &slug);

    // For disk-touching updates the vault folder MUST exist. We don't
    // auto-scaffold here — frontend should call create_agent first.
    if touches_disk && !dir.exists() {
        return Err(format!(
            "vault agent folder does not exist for slug '{}' (expected {})",
            slug,
            dir.display()
        ));
    }

    // Raw config.yaml replacement (raw editor). Validated to parse as a YAML
    // mapping with non-empty name + description before writing. Takes
    // precedence over `content` (raw wins) and skips the structured merge.
    if let Some(raw) = patch.config_yaml.as_deref() {
        let parsed: serde_yaml::Value = serde_yaml::from_str(raw)
            .map_err(|e| format!("config.yaml is not valid YAML: {}", e))?;
        let map = match parsed {
            serde_yaml::Value::Mapping(m) => m,
            _ => return Err("config.yaml must be a YAML mapping".to_string()),
        };
        let nonempty = |k: &str| {
            map.get(serde_yaml::Value::String(k.into()))
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
        };
        if !nonempty("name") || !nonempty("description") {
            return Err("config.yaml requires non-empty name + description".to_string());
        }
        let warnings =
            validate_agent_config_tools(raw, &format!("agent '{}'/config.yaml", slug))?;
        log_tool_validation_warnings(&warnings);
        atomic_write(&dir.join("config.yaml"), raw)?;
    } else if let Some(content) = patch.content.as_ref() {
        let cfg_path = dir.join("config.yaml");
        let new_yaml = if cfg_path.exists() {
            merge_config_yaml(&cfg_path, content)?
        } else {
            // Scaffolded folder without config.yaml — content patch must
            // supply name + description.
            let name = content
                .name
                .as_deref()
                .ok_or("config.yaml missing — patch.content.name required to seed it")?;
            let desc = content
                .description
                .as_deref()
                .ok_or("config.yaml missing — patch.content.description required to seed it")?;
            config_yaml_string(name, desc, content)?
        };
        let warnings =
            validate_agent_config_tools(&new_yaml, &format!("agent '{}'/config.yaml", slug))?;
        log_tool_validation_warnings(&warnings);
        atomic_write(&cfg_path, &new_yaml)?;
    }

    // If config.yaml changed, re-sync the DB-derived columns immediately so the
    // list + meta reflect the edit (visibility/model/etc.) without waiting on
    // the reconcile. Vault-only (built-in config edits are rejected above).
    if patch.config_yaml.is_some() || patch.content.is_some() {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        let source_path = dir.to_string_lossy().to_string();
        if let Err(e) = sync_agent_db_row_from_config(&conn, &slug, &dir, &source_path) {
            eprintln!("[agents] update db-sync failed for {}: {}", slug, e);
        }
    }

    if let Some(body) = patch.agents_md.as_deref() {
        if body.trim().is_empty() {
            return Err("AGENTS.md cannot be empty".to_string());
        }
        atomic_write(&dir.join("AGENTS.md"), body)?;
    }

    // Empty string → delete the file. None → leave alone.
    if let Some(body) = patch.soul_md.as_deref() {
        let path = dir.join("SOUL.md");
        if body.is_empty() {
            if path.exists() {
                fs::remove_file(&path)
                    .map_err(|e| format!("remove SOUL.md: {}", e))?;
            }
        } else {
            atomic_write(&path, body)?;
        }
    }
    if let Some(body) = patch.memory_md.as_deref() {
        let path = dir.join("MEMORY.md");
        if body.is_empty() {
            if path.exists() {
                fs::remove_file(&path)
                    .map_err(|e| format!("remove MEMORY.md: {}", e))?;
            }
        } else {
            atomic_write(&path, body)?;
        }
    }

    if let Some(rt) = patch.runtime.as_ref() {
        // Runtime patch: only update existing row. Don't scaffold a new
        // row from runtime fields alone — that would create a phantom
        // entry without a folder.
        apply_runtime_patch_to_db(&db, &slug, rt, /*upsert_scaffold=*/ false)?;
    }

    if touches_disk || patch.runtime.is_some() {
        trigger_agents_reload(&app, &vault_root);
    }

    get_agent(slug, db)
}

// ---------------------------------------------------------------------------
// archive_agent
// ---------------------------------------------------------------------------

/// Toggle `is_archived` on an agent. Convenience wrapper around the
/// `update_agent` runtime path. Allowed for both built-ins and vault
/// agents — archive is a runtime flag that hides the agent from pickers
/// without deleting anything.
#[tauri::command]
pub fn archive_agent(
    slug: String,
    archived: bool,
    app: AppHandle,
    vault: State<'_, crate::vault::ActiveVaultState>,
    db: State<'_, DbState>,
) -> Result<Option<Agent>, String> {
    validate_slug(&slug)?;
    let runtime = AgentRuntimePatch {
        is_archived: Some(archived),
        ..Default::default()
    };
    apply_runtime_patch_to_db(&db, &slug, &runtime, /*upsert_scaffold=*/ false)?;
    let vault_root = crate::vault::paths::get_orion_home_from_state(&vault);
    trigger_agents_reload(&app, &vault_root);
    get_agent(slug, db)
}

// ---------------------------------------------------------------------------
// delete_agent
// ---------------------------------------------------------------------------

/// Delete a vault-local agent.
///
/// rusqlite transactions cannot roll back `fs::remove_dir_all`. We therefore:
///   1. Open a single rusqlite transaction.
///   2. DELETE FROM agents WHERE slug = ?  (cheap, reversible by abort).
///   3. Run `fs::remove_dir_all(<vault>/agents/<slug>/)`.
///   4. If FS succeeds → commit. If FS fails → abort the transaction and
///      surface the error so the DB stays consistent with the disk.
///
/// Built-in agents are protected with a clear error.
#[tauri::command]
pub fn delete_agent(
    slug: String,
    app: AppHandle,
    vault: State<'_, crate::vault::ActiveVaultState>,
    db: State<'_, DbState>,
) -> Result<(), String> {
    validate_slug(&slug)?;

    // Built-in guard via existing source_path.
    let existing = get_agent(slug.clone(), db.clone())?;
    if let Some(agent) = existing.as_ref() {
        if is_builtin_source_path(&agent.source_path) {
            return Err(
                "Cannot delete a built-in agent. Built-ins are read-only; create a vault entry of the same slug to customize."
                    .to_string(),
            );
        }
    }

    let vault_root = crate::vault::paths::get_orion_home_from_state(&vault);
    let dir = vault_agent_dir(&vault_root, &slug);

    // DB DELETE first (reversible by ROLLBACK on tx drop).
    {
        let mut conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("begin tx: {}", e))?;
        tx.execute("DELETE FROM agents WHERE slug = ?", [&slug])
            .map_err(|e| format!("DELETE agents: {}", e))?;

        // Filesystem removal — must succeed BEFORE we commit.
        if dir.exists() {
            if let Err(e) = fs::remove_dir_all(&dir) {
                // Drop the tx → ROLLBACK → DB row preserved. Surface error.
                drop(tx);
                return Err(format!(
                    "delete vault folder {} failed (DB rolled back): {}",
                    dir.display(),
                    e
                ));
            }
        }

        tx.commit().map_err(|e| {
            // Edge case: DB commit failed AFTER fs::remove_dir_all. The
            // folder is gone but the row is reverted. Next reconcile will
            // also DELETE the row (orphan cleanup), so this state is
            // self-healing — but we still surface the error.
            format!(
                "commit DELETE failed (folder may already be removed; next reconcile will heal): {}",
                e
            )
        })?;
    }

    // If this was a same-slug override of a BUILT-IN agent, re-derive the
    // built-in's DB row immediately so the agent reverts to the bundled version
    // (rather than vanishing) — without waiting on the reconcile.
    if let Some(builtin_dir) = resolve_builtin_agent_dir(&app, &slug) {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        let sp = builtin_dir.to_string_lossy().to_string();
        if let Err(e) = sync_agent_db_row_from_config(&conn, &slug, &builtin_dir, &sp) {
            eprintln!("[agents] revert-to-builtin db-sync failed for slug {}: {}", slug, e);
        }
    }

    trigger_agents_reload(&app, &vault_root);
    Ok(())
}

// ---------------------------------------------------------------------------
// Internal: apply AgentRuntimePatch to a single DB row.
// ---------------------------------------------------------------------------

fn apply_runtime_patch_to_db(
    db: &State<'_, DbState>,
    slug: &str,
    rt: &AgentRuntimePatch,
    upsert_scaffold: bool,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    if upsert_scaffold {
        // Best-effort: ensure a row exists so the runtime patch has
        // something to UPDATE. The reconcile will replace these placeholder
        // values with the real config.yaml-sourced ones on its next pass.
        // We use INSERT OR IGNORE so we never clobber an existing row.
        let id = format!("agent_{}", slug);
        let _ = conn.execute(
            r#"
            INSERT OR IGNORE INTO agents
              (id, name, slug, description, source_path, provider,
               max_concurrent_runs, is_archived, updated_at)
            VALUES (?, ?, ?, '', '', 'claude_sdk', 1, 0, datetime('now'))
            "#,
            rusqlite::params![&id, slug, slug],
        );
    }

    // Build a dynamic UPDATE — only the fields the caller set.
    let mut sets: Vec<&str> = Vec::new();
    let mut params: Vec<rusqlite::types::Value> = Vec::new();

    if let Some(v) = rt.is_archived {
        sets.push("is_archived = ?");
        params.push(rusqlite::types::Value::Integer(if v { 1 } else { 0 }));
    }
    if let Some(v) = &rt.custom_env {
        sets.push("custom_env = ?");
        params.push(rusqlite::types::Value::Text(v.clone()));
    }
    if let Some(v) = &rt.custom_args {
        sets.push("custom_args = ?");
        params.push(rusqlite::types::Value::Text(v.clone()));
    }
    if let Some(v) = &rt.mcp_config {
        sets.push("mcp_config = ?");
        params.push(rusqlite::types::Value::Text(v.clone()));
    }
    if let Some(v) = rt.max_concurrent_runs {
        sets.push("max_concurrent_runs = ?");
        params.push(rusqlite::types::Value::Integer(v));
    }

    if sets.is_empty() {
        // No-op patch — nothing to do.
        return Ok(());
    }

    sets.push("updated_at = datetime('now')");

    let sql = format!(
        "UPDATE agents SET {} WHERE slug = ?",
        sets.join(", ")
    );
    params.push(rusqlite::types::Value::Text(slug.to_string()));

    conn.execute(&sql, rusqlite::params_from_iter(params.iter()))
        .map_err(|e| format!("UPDATE agents (runtime patch): {}", e))?;

    Ok(())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn agent_serializes_to_camel_case() {
        let agent = Agent {
            id: "agent_1".into(),
            name: "Scout".into(),
            slug: "scout".into(),
            description: "exploration".into(),
            avatar_emoji: Some("\u{1F50E}".into()),
            source_path: "prompts/agents/scout.md".into(),
            provider: "claude_sdk".into(),
            model: None,
            custom_env: None,
            custom_args: None,
            mcp_config: None,
            max_concurrent_runs: 1,
            is_archived: false,
            created_at: "2026-04-22T00:00:00Z".into(),
            updated_at: "2026-04-22T00:00:00Z".into(),
            visibility: "both".into(),
        };
        let json = serde_json::to_string(&agent).unwrap();
        assert!(json.contains("\"avatarEmoji\""));
        assert!(json.contains("\"sourcePath\""));
        assert!(json.contains("\"maxConcurrentRuns\""));
        assert!(json.contains("\"isArchived\""));
        assert!(!json.contains("avatar_emoji"));
    }

    // -------------------- validate_slug --------------------

    #[test]
    fn validate_slug_accepts_lowercase() {
        assert!(validate_slug("scout").is_ok());
        assert!(validate_slug("my-agent").is_ok());
        assert!(validate_slug("agent_2").is_ok());
        assert!(validate_slug("a1").is_ok());
    }

    #[test]
    fn validate_slug_rejects_uppercase() {
        assert!(validate_slug("Scout").is_err());
    }

    #[test]
    fn validate_slug_rejects_path_traversal() {
        assert!(validate_slug("../etc").is_err());
        assert!(validate_slug("foo/bar").is_err());
        assert!(validate_slug("foo\\bar").is_err());
        assert!(validate_slug(".hidden").is_err());
    }

    #[test]
    fn validate_slug_rejects_empty_or_oversize() {
        assert!(validate_slug("").is_err());
        let huge = "a".repeat(65);
        assert!(validate_slug(&huge).is_err());
    }

    // -------------------- is_builtin_source_path --------------------

    #[test]
    fn is_builtin_source_path_detects_bundle() {
        assert!(is_builtin_source_path("/Applications/Orion.app/.../prompts/agents/scout"));
        assert!(is_builtin_source_path(
            "C:\\Users\\sid\\Orion\\prompts\\agents\\scout"
        ));
        assert!(is_builtin_source_path("prompts/agents/scout"));
    }

    #[test]
    fn is_builtin_source_path_rejects_vault() {
        assert!(!is_builtin_source_path(
            "/Users/example/Orion/vaults/uid_xyz/agents/scout"
        ));
        assert!(!is_builtin_source_path("/Users/example/Orion/agents/scout"));
    }

    // -------------------- atomic_write --------------------

    #[test]
    fn atomic_write_creates_file() {
        let dir = TempDir::new().unwrap();
        let target = dir.path().join("nested").join("file.txt");
        atomic_write(&target, "hello").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "hello");
    }

    #[test]
    fn atomic_write_replaces_existing() {
        let dir = TempDir::new().unwrap();
        let target = dir.path().join("file.txt");
        fs::write(&target, "old").unwrap();
        atomic_write(&target, "new").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
    }

    // -------------------- config_yaml_string --------------------

    #[test]
    fn config_yaml_minimal() {
        let patch = AgentContentPatch::default();
        let yaml = config_yaml_string("Scout", "exploration agent", &patch).unwrap();
        assert!(yaml.contains("name: Scout"));
        assert!(yaml.contains("description: exploration agent"));
        // No optional fields means YAML should NOT include them.
        assert!(!yaml.contains("provider"));
        assert!(!yaml.contains("model"));
    }

    #[test]
    fn config_yaml_full() {
        let patch = AgentContentPatch {
            avatar_emoji: Some("\u{1F50E}".into()),
            provider: Some("claude_sdk".into()),
            model: Some("claude-sonnet-4-6".into()),
            tools: Some(vec!["Read".into(), "Grep".into()]),
            color: None,
            thinking: Some("medium".into()),
            fallback_models: Some(vec!["claude-haiku-4-5".into()]),
            output: None,
            default_reads: None,
            default_progress: Some(true),
            max_subagent_depth: Some(3),
            ..Default::default()
        };
        let yaml = config_yaml_string("Scout", "expl", &patch).unwrap();
        assert!(yaml.contains("avatar_emoji:"));
        assert!(yaml.contains("provider: claude_sdk"));
        assert!(yaml.contains("model: claude-sonnet-4-6"));
        assert!(yaml.contains("tools:"));
        assert!(yaml.contains("- Read"));
        assert!(yaml.contains("thinking: medium"));
        assert!(yaml.contains("fallback_models:"));
        assert!(yaml.contains("default_progress: true"));
        assert!(yaml.contains("max_subagent_depth: 3"));
    }

    // -------------------- merge_config_yaml --------------------

    #[test]
    fn merge_config_yaml_preserves_existing_keys() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.yaml");
        fs::write(
            &path,
            "name: Scout\ndescription: original desc\nprovider: claude_sdk\nmodel: claude-haiku-4-5\n",
        )
        .unwrap();
        let patch = AgentContentPatch {
            description: Some("new desc".into()),
            ..Default::default()
        };
        let merged = merge_config_yaml(&path, &patch).unwrap();
        assert!(merged.contains("name: Scout"));
        assert!(merged.contains("description: new desc"));
        assert!(merged.contains("provider: claude_sdk"));
        assert!(merged.contains("model: claude-haiku-4-5"));
    }

    #[test]
    fn merge_config_yaml_overwrites_provided_keys() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.yaml");
        fs::write(&path, "name: Scout\ndescription: d\nmodel: old\n").unwrap();
        let patch = AgentContentPatch {
            model: Some("new-model".into()),
            ..Default::default()
        };
        let merged = merge_config_yaml(&path, &patch).unwrap();
        assert!(merged.contains("model: new-model"));
        assert!(!merged.contains("model: old"));
    }

    #[test]
    fn merge_config_yaml_rejects_clearing_required_field() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.yaml");
        fs::write(&path, "name: Scout\ndescription: d\n").unwrap();
        let patch = AgentContentPatch {
            name: Some("".into()),
            ..Default::default()
        };
        assert!(merge_config_yaml(&path, &patch).is_err());
    }

    // -------------------- DB-level integration tests --------------------
    //
    // These spin up an in-memory SQLite DB with the migration-0045 schema
    // and exercise the runtime-patch helper directly. The full IPC
    // commands need a Tauri AppHandle which we don't construct in unit
    // tests; the IPC plumbing itself is exercised by the JS-side tests.

    fn open_test_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE agents (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                slug TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL,
                avatar_emoji TEXT,
                source_path TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT 'claude_sdk',
                model TEXT,
                custom_env TEXT,
                custom_args TEXT,
                mcp_config TEXT,
                max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
                is_archived INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            "#,
        )
        .unwrap();
        conn
    }

    fn seed_agent(conn: &rusqlite::Connection, slug: &str, source_path: &str, archived: bool) {
        conn.execute(
            r#"
            INSERT INTO agents
              (id, name, slug, description, source_path, provider,
               max_concurrent_runs, is_archived)
            VALUES (?, ?, ?, ?, ?, 'claude_sdk', 1, ?)
            "#,
            rusqlite::params![
                format!("agent_{}", slug),
                slug,
                slug,
                "test agent",
                source_path,
                if archived { 1 } else { 0 }
            ],
        )
        .unwrap();
    }

    /// Simulates apply_runtime_patch_to_db without the Tauri State wrapper.
    fn apply_runtime_direct(
        conn: &rusqlite::Connection,
        slug: &str,
        rt: &AgentRuntimePatch,
    ) -> Result<usize, String> {
        let mut sets: Vec<&str> = Vec::new();
        let mut params: Vec<rusqlite::types::Value> = Vec::new();

        if let Some(v) = rt.is_archived {
            sets.push("is_archived = ?");
            params.push(rusqlite::types::Value::Integer(if v { 1 } else { 0 }));
        }
        if let Some(v) = &rt.custom_env {
            sets.push("custom_env = ?");
            params.push(rusqlite::types::Value::Text(v.clone()));
        }
        if let Some(v) = &rt.custom_args {
            sets.push("custom_args = ?");
            params.push(rusqlite::types::Value::Text(v.clone()));
        }
        if let Some(v) = &rt.mcp_config {
            sets.push("mcp_config = ?");
            params.push(rusqlite::types::Value::Text(v.clone()));
        }
        if let Some(v) = rt.max_concurrent_runs {
            sets.push("max_concurrent_runs = ?");
            params.push(rusqlite::types::Value::Integer(v));
        }
        if sets.is_empty() {
            return Ok(0);
        }
        sets.push("updated_at = datetime('now')");
        let sql = format!("UPDATE agents SET {} WHERE slug = ?", sets.join(", "));
        params.push(rusqlite::types::Value::Text(slug.to_string()));
        conn.execute(&sql, rusqlite::params_from_iter(params.iter()))
            .map_err(|e| e.to_string())
    }

    #[test]
    fn runtime_patch_archives_agent() {
        let conn = open_test_db();
        seed_agent(&conn, "scout", "/Users/example/Orion/vaults/u/agents/scout", false);
        let rt = AgentRuntimePatch {
            is_archived: Some(true),
            ..Default::default()
        };
        let n = apply_runtime_direct(&conn, "scout", &rt).unwrap();
        assert_eq!(n, 1);

        let archived: i64 = conn
            .query_row(
                "SELECT is_archived FROM agents WHERE slug = 'scout'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(archived, 1);
    }

    #[test]
    fn runtime_patch_updates_custom_env() {
        let conn = open_test_db();
        seed_agent(&conn, "scout", "/v/agents/scout", false);
        let rt = AgentRuntimePatch {
            custom_env: Some(r#"{"FOO":"bar"}"#.into()),
            max_concurrent_runs: Some(3),
            ..Default::default()
        };
        apply_runtime_direct(&conn, "scout", &rt).unwrap();

        let (env, mcr): (Option<String>, i64) = conn
            .query_row(
                "SELECT custom_env, max_concurrent_runs FROM agents WHERE slug = 'scout'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(env.as_deref(), Some(r#"{"FOO":"bar"}"#));
        assert_eq!(mcr, 3);
    }

    #[test]
    fn runtime_patch_noop_returns_zero() {
        let conn = open_test_db();
        seed_agent(&conn, "scout", "/v/agents/scout", false);
        let rt = AgentRuntimePatch::default();
        let n = apply_runtime_direct(&conn, "scout", &rt).unwrap();
        assert_eq!(n, 0);
    }

    // -------------------- VAL-002: graceful pre-0052 degradation --------------------

    /// Build an `agents` table WITHOUT the `visibility` column to simulate a DB
    /// that predates migration 0052 (not applied / rolled back / down-migrated).
    fn open_pre_0052_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE agents (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                slug TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL,
                avatar_emoji TEXT,
                source_path TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT 'claude_sdk',
                model TEXT,
                custom_env TEXT,
                custom_args TEXT,
                mcp_config TEXT,
                max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
                is_archived INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            "#,
        )
        .unwrap();
        conn
    }

    /// VAL-002: `list_agents`'s query path SELECTs the `visibility` column. On a
    /// pre-0052 DB this raises "no such column: visibility". The widened catch
    /// clause MUST degrade to an empty catalog (`Ok([])`), never a hard `Err`
    /// that would blank the entire agent picker. This test exercises the real
    /// production helper, not a copy.
    #[test]
    fn list_agents_degrades_gracefully_on_pre_0052_schema() {
        let conn = open_pre_0052_db();
        // Seed a row so the table is non-empty — proves the empty result comes
        // from the missing-column degradation, not from an empty table.
        seed_agent(&conn, "scout", "/v/agents/scout", false);

        let result = list_agents_query(&conn);

        assert!(
            result.is_ok(),
            "pre-0052 schema must degrade gracefully, got Err: {:?}",
            result.err()
        );
        assert!(
            result.unwrap().is_empty(),
            "pre-0052 schema must yield an empty catalog"
        );
    }

    /// Sanity counterpart: the post-0052 schema (with `visibility`) returns the
    /// seeded agent and reads the column value correctly.
    #[test]
    fn list_agents_reads_visibility_on_post_0052_schema() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE agents (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                slug TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL,
                avatar_emoji TEXT,
                source_path TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT 'claude_sdk',
                model TEXT,
                custom_env TEXT,
                custom_args TEXT,
                mcp_config TEXT,
                max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
                is_archived INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                visibility TEXT NOT NULL DEFAULT 'both'
            );
            "#,
        )
        .unwrap();
        seed_agent(&conn, "scout", "/v/agents/scout", false);

        let agents = list_agents_query(&conn).expect("post-0052 query must succeed");
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].slug, "scout");
        assert_eq!(agents[0].visibility, "both");
    }
}
