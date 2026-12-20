//! MCP Server Config & Tool Permission Commands
//!
//! Tauri IPC commands for:
//! - Reading, writing, and ensuring the vault's `.mcp.json` file
//! - Per-tool MCP permissions, stored as global rows in tool_access_rules via access_policy.rs
//!
//! `.mcp.json` follows the standard MCP config format:
//! `{ "mcpServers": { "name": { "command": "...", "args": [...], ... } } }`

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::State;

use crate::commands::auth::restart_for_credential_change;
use crate::db::DbState;
use crate::sidecar::SidecarCommand;
use crate::state::AppState;
use crate::vault::paths::get_orion_home_from_state;
use crate::vault::ActiveVaultState;

// ─── Types ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInfo {
    pub name: String,
    pub server_type: String,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub url: Option<String>,
    pub disabled: bool,
    /// SID-174: per-connector chat exposure. `false` only when the entry
    /// carries `"chatEnabled": false`; absent = enabled (default-on).
    pub chat_enabled: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpConfigWarning {
    pub server: String,
    pub field: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WriteMcpConfigRawResult {
    pub warnings: Vec<McpConfigWarning>,
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/// P3.2 (G19, PLAN-mcp-dual-engine-alignment): MCP server names users may not
/// claim via `add_mcp_server_entry`. A user entry with one of these names
/// would either collide with a built-in server or shadow an auto-trusted name
/// (BAKED_IN_TRUSTED_SERVERS), getting every tool silently auto-approved.
///
/// Aligned with the sidecar list at
/// `src-tauri/sidecar/plugins/constants.mjs` (`RESERVED_MCP_SERVERS`),
/// plus `orion-tools` (an internal server absent from the plugin list). The
/// sidecar read-side mirror lives in `config/mcp-loader.mjs`
/// (`RESERVED_EXTERNAL_SERVER_NAMES`).
const RESERVED_MCP_SERVER_NAMES: &[&str] = &[
    "services",
    "canvas",
    "orion",
    "orion-tools",
    "shadcn",
    "docs",
    "claude-code-docs",
];

const OAUTH_SECRET_REF_PREFIX: &str = "keychain:mcp-oauth-client:";

/// Returns a user-facing error string when `name` is reserved, else None.
/// Surfaced verbatim by both Add-MCP dialogs (Settings `AddMcpServerDialog`
/// and Studio `AddMcpDialog`) via their `setError(err.message)` catch blocks.
pub(crate) fn reserved_mcp_name_error(name: &str) -> Option<String> {
    if RESERVED_MCP_SERVER_NAMES.contains(&name) {
        Some(format!(
            "'{}' is a reserved MCP server name (Orion built-in or auto-trusted). Choose a different name.",
            name
        ))
    } else {
        None
    }
}

fn is_valid_mcp_name(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if name.len() > 64 || !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

fn is_env_ref(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.starts_with("${") && trimmed.ends_with('}') {
        let inner = &trimmed[2..trimmed.len() - 1];
        return is_env_name(inner);
    }
    if let Some(inner) = trimmed.strip_prefix('$') {
        return is_env_name(inner);
    }
    false
}

fn is_bearer_env_ref(value: &str) -> bool {
    value
        .trim()
        .strip_prefix("Bearer ")
        .map(is_env_ref)
        .unwrap_or(false)
}

fn is_allowed_mcp_env_name(name: &str) -> bool {
    name.starts_with("ORION_CONNECTOR_")
        || matches!(
            name,
            "HOME"
                | "USER"
                | "USERNAME"
                | "USERPROFILE"
                | "TMPDIR"
                | "TEMP"
                | "TMP"
                | "PATH"
                | "LANG"
                | "LC_ALL"
                | "TZ"
                | "XDG_CONFIG_HOME"
                | "XDG_DATA_HOME"
                | "XDG_CACHE_HOME"
                | "ORION_VAULT_ROOT"
        )
}

fn extract_env_ref_name(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.starts_with("${") && trimmed.ends_with('}') {
        let inner = &trimmed[2..trimmed.len() - 1];
        if is_env_name(inner) {
            return Some(inner);
        }
    }
    if let Some(inner) = trimmed.strip_prefix('$') {
        if is_env_name(inner) {
            return Some(inner);
        }
    }
    None
}

fn is_env_name(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first == '_' || first.is_ascii_alphabetic()) {
        return false;
    }
    chars.all(|c| c == '_' || c.is_ascii_alphanumeric())
}

fn is_localhost(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

fn connector_slug_from_mcp_name(name: &str) -> Option<String> {
    let mut slug = String::new();
    let mut pending_dash = false;
    for c in name.trim().chars().flat_map(char::to_lowercase) {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if pending_dash && !slug.is_empty() {
                slug.push('-');
            }
            slug.push(c);
            pending_dash = false;
        } else {
            pending_dash = true;
        }
    }
    if slug.is_empty() {
        None
    } else {
        Some(slug)
    }
}

fn mcp_connector_credential_slug(name: &str) -> Option<String> {
    connector_slug_from_mcp_name(name).map(|slug| {
        if slug.starts_with("mcp-") {
            slug
        } else {
            format!("mcp-{slug}")
        }
    })
}

fn mcp_oauth_client_credential_slug(name: &str) -> Option<String> {
    connector_slug_from_mcp_name(name).map(|slug| format!("mcp-oauth-client-{slug}"))
}

fn validate_secret_refs(
    errors: &mut Vec<String>,
    field: &str,
    values: Option<&serde_json::Value>,
    allow_bearer_prefix: bool,
) {
    let Some(value) = values else {
        return;
    };
    let Some(obj) = value.as_object() else {
        errors.push(format!("invalid-{}: '{}' must be an object", field, field));
        return;
    };
    for (key, value) in obj {
        let Some(s) = value.as_str() else {
            errors.push(format!(
                "plaintext-secret: '{}.{}' must reference a keychain-backed env var",
                field, key
            ));
            continue;
        };
        let extracted = extract_env_ref_name(s).or_else(|| {
            if allow_bearer_prefix {
                s.trim().strip_prefix("Bearer ").and_then(extract_env_ref_name)
            } else {
                None
            }
        });
        match extracted {
            None => {
                errors.push(format!(
                    "plaintext-secret: '{}.{}' must be stored through the keychain-backed connector credential flow and referenced by env var",
                    field, key
                ));
            }
            Some(var_name) if !is_allowed_mcp_env_name(var_name) => {
                errors.push(format!(
                    "disallowed-env-ref: '{}.{}' references disallowed host env var '{}' (only ORION_CONNECTOR_* and safe path vars are allowed)",
                    field, key, var_name
                ));
            }
            Some(_) => {}
        }
    }
}

fn validate_oauth_client(errors: &mut Vec<String>, entry: &serde_json::Value) {
    let Some(client) = entry.get("oauthClient") else {
        return;
    };
    let Some(obj) = client.as_object() else {
        errors.push("invalid-oauth-client: oauthClient must be an object".to_string());
        return;
    };

    if obj
        .get("clientId")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().is_empty())
        .unwrap_or(true)
    {
        errors.push("missing-client-id: oauthClient.clientId is required".to_string());
    }

    if let Some(scopes) = obj.get("scopes") {
        let valid = scopes
            .as_array()
            .map(|arr| arr.iter().all(|v| v.as_str().is_some()))
            .unwrap_or(false);
        if !valid {
            errors
                .push("invalid-scopes: oauthClient.scopes must be an array of strings".to_string());
        }
    }

    if let Some(redirect) = obj.get("redirect") {
        if redirect.as_str() != Some("loopback") {
            errors.push("invalid-redirect: oauthClient.redirect must be 'loopback'".to_string());
        }
    }

    let valid_secret_ref = obj
        .get("secretRef")
        .and_then(|v| v.as_str())
        .map(|s| {
            s.strip_prefix(OAUTH_SECRET_REF_PREFIX)
                .map(is_valid_mcp_name)
                .unwrap_or(false)
        })
        .unwrap_or(false);
    if !valid_secret_ref {
        errors.push(
            "invalid-secret-ref: oauthClient.secretRef must be keychain:mcp-oauth-client:<slug>"
                .to_string(),
        );
    }
}

fn validate_mcp_entry(name: &str, entry: &serde_json::Value) -> Result<(), String> {
    let mut errors = Vec::new();
    if !is_valid_mcp_name(name) {
        errors.push(
            "invalid-slug: MCP server name must match ^[a-z0-9][a-z0-9_-]{0,63}$".to_string(),
        );
    }
    if let Some(err) = reserved_mcp_name_error(name) {
        errors.push(format!("reserved-name: {}", err));
    }
    let Some(obj) = entry.as_object() else {
        errors.push("invalid-entry: Server entry must be a JSON object".to_string());
        return Err(errors.join("; "));
    };

    let url_value = obj.get("url").and_then(|v| v.as_str());
    let command_value = obj.get("command").and_then(|v| v.as_str());
    let has_url = url_value.map(|s| !s.trim().is_empty()).unwrap_or(false);
    let has_command = command_value.map(|s| !s.trim().is_empty()).unwrap_or(false);

    if has_url && has_command {
        errors.push(
            "ambiguous-transport: MCP server entry cannot define both url and command".to_string(),
        );
    }
    if !has_url && !has_command {
        errors.push(
            "missing-endpoint-or-command: MCP server entry must define either url or command"
                .to_string(),
        );
    }
    if obj.get("command").is_some() && !has_command {
        errors.push("missing-command: stdio MCP servers require a non-empty command".to_string());
    }

    if let Some(url) = url_value.filter(|s| !s.trim().is_empty()) {
        let explicit_type = obj
            .get("type")
            .or_else(|| obj.get("transport"))
            .and_then(|v| v.as_str());
        if !matches!(explicit_type, Some("http" | "sse")) {
            errors.push(
                "missing-explicit-transport: Remote MCP servers must explicitly set type to 'http' or 'sse'"
                    .to_string(),
            );
        }

        match url::Url::parse(url) {
            Ok(parsed) => {
                let host = parsed.host_str().unwrap_or_default();
                let is_allowed_http = parsed.scheme() == "http" && is_localhost(host);
                if parsed.scheme() != "https" && !is_allowed_http {
                    errors.push(
                        "insecure-url: Remote MCP URLs must use https, except http localhost development endpoints"
                            .to_string(),
                    );
                }
            }
            Err(_) => errors.push("invalid-url: Remote MCP url must be a valid URL".to_string()),
        }
    }

    validate_secret_refs(&mut errors, "headers", obj.get("headers"), true);
    validate_secret_refs(&mut errors, "env", obj.get("env"), false);
    validate_oauth_client(&mut errors, entry);

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

fn validate_mcp_servers_map(servers: &serde_json::Value) -> Result<(), String> {
    let Some(obj) = servers.as_object() else {
        return Err("invalid-mcp-servers: mcpServers must be a JSON object".to_string());
    };
    for (name, entry) in obj {
        validate_mcp_entry(name, entry).map_err(|e| format!("{}: {}", name, e))?;
    }
    Ok(())
}

fn push_mcp_config_warning(
    warnings: &mut Vec<McpConfigWarning>,
    server: &str,
    field: &str,
    code: &str,
    message: &str,
) {
    warnings.push(McpConfigWarning {
        server: server.to_string(),
        field: field.to_string(),
        code: code.to_string(),
        message: message.to_string(),
    });
}

fn collect_secret_ref_warnings(
    warnings: &mut Vec<McpConfigWarning>,
    server: &str,
    field: &str,
    values: Option<&serde_json::Value>,
    allow_bearer_prefix: bool,
) {
    let Some(value) = values else {
        return;
    };
    let Some(obj) = value.as_object() else {
        push_mcp_config_warning(
            warnings,
            server,
            field,
            &format!("invalid-{field}"),
            "Field should be an object.",
        );
        return;
    };
    for (key, value) in obj {
        let field_name = format!("{field}.{key}");
        let safe = value
            .as_str()
            .map(|s| is_env_ref(s) || (allow_bearer_prefix && is_bearer_env_ref(s)))
            .unwrap_or(false);
        if !safe {
            push_mcp_config_warning(
                warnings,
                server,
                &field_name,
                "plaintext-secret",
                "Secret-like values should be stored through the keychain-backed connector credential flow and referenced by env var.",
            );
        }
    }
}

fn collect_mcp_config_warnings(root: &serde_json::Value) -> Vec<McpConfigWarning> {
    let mut warnings = Vec::new();
    let Some(servers) = root.get("mcpServers") else {
        return warnings;
    };
    let Some(map) = servers.as_object() else {
        push_mcp_config_warning(
            &mut warnings,
            "",
            "mcpServers",
            "invalid-mcp-servers",
            "mcpServers should be a JSON object.",
        );
        return warnings;
    };

    for (name, entry) in map {
        if !is_valid_mcp_name(name) {
            push_mcp_config_warning(
                &mut warnings,
                name,
                "name",
                "invalid-slug",
                "MCP server name should match ^[a-z0-9][a-z0-9_-]{0,63}$.",
            );
        }
        let Some(obj) = entry.as_object() else {
            push_mcp_config_warning(
                &mut warnings,
                name,
                "",
                "invalid-entry",
                "Server entry should be a JSON object.",
            );
            continue;
        };
        if obj.get("url").and_then(|v| v.as_str()).is_some()
            && obj
                .get("type")
                .or_else(|| obj.get("transport"))
                .and_then(|v| v.as_str())
                .is_none()
        {
            push_mcp_config_warning(
                &mut warnings,
                name,
                "type",
                "implicit-transport",
                "Remote MCP entries should set type to 'http' or 'sse'.",
            );
        }
        collect_secret_ref_warnings(&mut warnings, name, "headers", obj.get("headers"), true);
        collect_secret_ref_warnings(&mut warnings, name, "env", obj.get("env"), false);
    }

    warnings
}

/// Resolve the path to `.mcp.json` in the vault root.
fn mcp_config_path(vault_state: &ActiveVaultState) -> Result<PathBuf, String> {
    let vault_root = get_orion_home_from_state(vault_state);
    if !vault_root.exists() {
        return Err("Vault root does not exist".to_string());
    }
    Ok(vault_root.join(".mcp.json"))
}

/// Determine the server type from a JSON entry.
fn detect_server_type(entry: &serde_json::Value) -> String {
    if entry.get("command").is_some() {
        return "stdio".to_string();
    }
    if entry.get("url").is_some() {
        if let Some(t) = entry.get("type").and_then(|v| v.as_str()) {
            match t {
                "http" => return "http".to_string(),
                "sse" => return "sse".to_string(),
                _ => {}
            }
        }
        // Decision 10: legacy bare URL entries are unresolved until a probe
        // writes an explicit type. This is display-only; runtime behavior is
        // preserved in the sidecar loader until the probe lane lands.
        return "unprobed".to_string();
    }
    "unknown".to_string()
}

/// Parse a single mcpServers entry into McpServerInfo.
fn parse_server_entry(name: &str, entry: &serde_json::Value) -> McpServerInfo {
    let server_type = detect_server_type(entry);
    McpServerInfo {
        name: name.to_string(),
        server_type,
        command: entry.get("command").and_then(|v| v.as_str()).map(String::from),
        args: entry.get("args").and_then(|v| {
            v.as_array().map(|arr| {
                arr.iter()
                    .filter_map(|item| item.as_str().map(String::from))
                    .collect()
            })
        }),
        url: entry.get("url").and_then(|v| v.as_str()).map(String::from),
        disabled: entry
            .get("disabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        chat_enabled: entry
            .get("chatEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
    }
}

// ─── Commands ───────────────────────────────────────────────────────────────

/// List MCP servers from the vault's `.mcp.json`.
///
/// Reads and parses the config file, returning a `McpServerInfo` for each
/// entry under `mcpServers`. Returns an empty vec if the file does not exist.
#[tauri::command]
pub fn list_mcp_servers(
    vault_state: State<'_, ActiveVaultState>,
) -> Result<Vec<McpServerInfo>, String> {
    let config_path = mcp_config_path(&vault_state)?;

    if !config_path.exists() {
        return Ok(Vec::new());
    }

    let contents = fs::read_to_string(&config_path)
        .map_err(|e| format!("Failed to read .mcp.json: {}", e))?;

    let root: serde_json::Value = serde_json::from_str(&contents)
        .map_err(|e| format!("Failed to parse .mcp.json: {}", e))?;

    let servers = match root.get("mcpServers") {
        Some(obj) if obj.is_object() => obj.as_object().unwrap(),
        _ => return Ok(Vec::new()),
    };

    let result: Vec<McpServerInfo> = servers
        .iter()
        .map(|(name, entry)| parse_server_entry(name, entry))
        .collect();

    Ok(result)
}

/// Save MCP server config to the vault's `.mcp.json`.
///
/// Reads the existing file (if any) to preserve non-mcpServers keys,
/// then overwrites the `mcpServers` key. Writes atomically via temp file + rename.
#[tauri::command]
pub fn save_mcp_config(
    vault_state: State<'_, ActiveVaultState>,
    servers: serde_json::Value,
) -> Result<(), String> {
    validate_mcp_servers_map(&servers)?;

    let config_path = mcp_config_path(&vault_state)?;

    // Read existing content to preserve non-mcpServers keys
    let mut root = if config_path.exists() {
        let contents = fs::read_to_string(&config_path)
            .map_err(|e| format!("Failed to read existing .mcp.json: {}", e))?;
        serde_json::from_str::<serde_json::Value>(&contents).unwrap_or_else(|_| {
            serde_json::json!({})
        })
    } else {
        serde_json::json!({})
    };

    // Merge: overwrite mcpServers, keep everything else
    if let Some(obj) = root.as_object_mut() {
        obj.insert("mcpServers".to_string(), servers);
    } else {
        root = serde_json::json!({ "mcpServers": servers });
    }

    let serialized = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("Failed to serialize .mcp.json: {}", e))?;

    // Atomic write: write to temp file, then rename
    let tmp_path = config_path.with_extension("mcp.json.tmp");
    let mut tmp_file = fs::File::create(&tmp_path)
        .map_err(|e| format!("Failed to create temp file: {}", e))?;
    tmp_file
        .write_all(serialized.as_bytes())
        .map_err(|e| format!("Failed to write temp file: {}", e))?;
    tmp_file
        .sync_all()
        .map_err(|e| format!("Failed to sync temp file: {}", e))?;

    fs::rename(&tmp_path, &config_path)
        .map_err(|e| format!("Failed to rename temp file to .mcp.json: {}", e))?;

    Ok(())
}

/// Ensure `.mcp.json` exists in the vault root.
///
/// Creates `{ "mcpServers": {} }` if the file is missing.
/// Returns the absolute file path as a string.
#[tauri::command]
pub fn ensure_mcp_config(
    vault_state: State<'_, ActiveVaultState>,
) -> Result<String, String> {
    let config_path = mcp_config_path(&vault_state)?;

    if !config_path.exists() {
        let template = serde_json::json!({ "mcpServers": {} });
        let serialized = serde_json::to_string_pretty(&template)
            .map_err(|e| format!("Failed to serialize template: {}", e))?;

        // Ensure parent directory exists
        if let Some(parent) = config_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent directory: {}", e))?;
        }

        fs::write(&config_path, serialized)
            .map_err(|e| format!("Failed to write .mcp.json: {}", e))?;
    }

    config_path
        .to_str()
        .map(String::from)
        .ok_or_else(|| "Path contains invalid UTF-8".to_string())
}

// ─── Raw Config Read/Write (for in-app editor) ─────────────────────────────

/// Read .mcp.json as a raw JSON string for the in-app editor.
/// Returns pretty-printed JSON. Creates the file if it doesn't exist.
#[tauri::command]
pub fn read_mcp_config_raw(
    vault_state: State<'_, ActiveVaultState>,
) -> Result<String, String> {
    let config_path = mcp_config_path(&vault_state)?;

    if !config_path.exists() {
        let template = serde_json::json!({ "mcpServers": {} });
        return serde_json::to_string_pretty(&template)
            .map_err(|e| format!("Failed to serialize template: {}", e));
    }

    let contents = fs::read_to_string(&config_path)
        .map_err(|e| format!("Failed to read .mcp.json: {}", e))?;

    // Re-parse and pretty-print to ensure consistent formatting
    let parsed: serde_json::Value = serde_json::from_str(&contents)
        .map_err(|e| format!("Failed to parse .mcp.json: {}", e))?;
    serde_json::to_string_pretty(&parsed)
        .map_err(|e| format!("Failed to format .mcp.json: {}", e))
}

/// Write raw JSON string to .mcp.json (from the in-app editor).
/// Validates JSON before writing. Writes atomically (temp + rename).
#[tauri::command]
pub fn write_mcp_config_raw(
    vault_state: State<'_, ActiveVaultState>,
    content: String,
) -> Result<WriteMcpConfigRawResult, String> {
    let config_path = mcp_config_path(&vault_state)?;

    // Validate JSON
    let parsed: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| format!("Invalid JSON: {}", e))?;

    // Validate structure: must have mcpServers key
    if parsed.get("mcpServers").is_none() {
        return Err("Missing required \"mcpServers\" key".to_string());
    }

    // Pretty-print for consistent formatting
    let formatted = serde_json::to_string_pretty(&parsed)
        .map_err(|e| format!("Failed to format JSON: {}", e))?;

    // Atomic write
    let tmp_path = config_path.with_file_name(".mcp.json.tmp");
    let mut tmp_file = fs::File::create(&tmp_path)
        .map_err(|e| format!("Failed to create temp file: {}", e))?;
    tmp_file
        .write_all(formatted.as_bytes())
        .map_err(|e| format!("Failed to write temp file: {}", e))?;
    tmp_file
        .sync_all()
        .map_err(|e| format!("Failed to sync temp file: {}", e))?;

    fs::rename(&tmp_path, &config_path)
        .map_err(|e| format!("Failed to rename temp file: {}", e))?;

    Ok(WriteMcpConfigRawResult {
        warnings: collect_mcp_config_warnings(&parsed),
    })
}

// ─── Targeted Mutation Commands (IMPL-3) ──────────────────────────────────

/// Helper: read .mcp.json as a serde_json::Value (or default empty).
fn read_mcp_config(config_path: &PathBuf) -> Result<serde_json::Value, String> {
    if config_path.exists() {
        let contents = fs::read_to_string(config_path)
            .map_err(|e| format!("Failed to read .mcp.json: {}", e))?;
        serde_json::from_str(&contents)
            .map_err(|e| format!("Failed to parse .mcp.json: {}", e))
    } else {
        Ok(serde_json::json!({ "mcpServers": {} }))
    }
}

/// Helper: write a serde_json::Value to .mcp.json atomically (temp + rename).
fn write_mcp_config(config_path: &PathBuf, root: &serde_json::Value) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(root)
        .map_err(|e| format!("Failed to serialize .mcp.json: {}", e))?;

    let tmp_path = config_path.with_extension("mcp.json.tmp");
    let mut tmp_file = fs::File::create(&tmp_path)
        .map_err(|e| format!("Failed to create temp file: {}", e))?;
    tmp_file
        .write_all(serialized.as_bytes())
        .map_err(|e| format!("Failed to write temp file: {}", e))?;
    tmp_file
        .sync_all()
        .map_err(|e| format!("Failed to sync temp file: {}", e))?;

    fs::rename(&tmp_path, config_path)
        .map_err(|e| format!("Failed to rename temp file to .mcp.json: {}", e))?;

    Ok(())
}

/// Toggle an MCP server's disabled state in-place.
///
/// Sets `"disabled": true` on the entry when `disabled` is true,
/// or removes the `"disabled"` key when false (absent = enabled).
/// Preserves ALL other fields (env, headers, cwd, alwaysAllow, etc.).
#[tauri::command]
pub fn toggle_mcp_server(
    vault_state: State<'_, ActiveVaultState>,
    name: String,
    disabled: bool,
) -> Result<(), String> {
    let config_path = mcp_config_path(&vault_state)?;
    let mut root = read_mcp_config(&config_path)?;

    let servers = root
        .get_mut("mcpServers")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| "mcpServers key missing or not an object".to_string())?;

    let entry = servers
        .get_mut(&name)
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| format!("MCP server '{}' not found in config", name))?;

    if disabled {
        entry.insert("disabled".to_string(), serde_json::Value::Bool(true));
    } else {
        entry.remove("disabled");
    }

    write_mcp_config(&config_path, &root)?;

    Ok(())
}

/// SID-174: set a server's per-connector chat exposure in-place.
///
/// Sets `"chatEnabled": false` on the entry when `chat_enabled` is false,
/// or removes the `"chatEnabled"` key when true (absent = enabled — the
/// same default-on convention as `disabled`). Preserves ALL other fields.
/// The sidecar's `filterChatDisabledServers` (lib/mcp-chat-filter.mjs)
/// consumes this field at the assembly choke point for interactive sessions.
#[tauri::command]
pub fn set_mcp_server_chat_enabled(
    vault_state: State<'_, ActiveVaultState>,
    name: String,
    chat_enabled: bool,
) -> Result<(), String> {
    let config_path = mcp_config_path(&vault_state)?;
    let mut root = read_mcp_config(&config_path)?;

    let servers = root
        .get_mut("mcpServers")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| "mcpServers key missing or not an object".to_string())?;

    let entry = servers
        .get_mut(&name)
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| format!("MCP server '{}' not found in config", name))?;

    if chat_enabled {
        entry.remove("chatEnabled");
    } else {
        entry.insert("chatEnabled".to_string(), serde_json::Value::Bool(false));
    }

    write_mcp_config(&config_path, &root)?;

    Ok(())
}

/// Add a new MCP server entry to .mcp.json in-place.
///
/// The `entry` must be a JSON object with at least `"command"` (stdio)
/// or `"url"` (sse/http). All fields in the entry are preserved as-is,
/// including `env`, `headers`, `cwd`, `alwaysAllow`, etc.
#[tauri::command]
pub fn add_mcp_server_entry(
    vault_state: State<'_, ActiveVaultState>,
    name: String,
    entry: serde_json::Value,
) -> Result<(), String> {
    let name = name.trim().to_string();

    if name.is_empty() {
        return Err("Server name must not be empty".to_string());
    }

    // P3.2 (G19): reject reserved (built-in / auto-trusted) server names — a
    // user entry shadowing one would claim baked-in trust by name collision.
    if let Some(err) = reserved_mcp_name_error(&name) {
        return Err(err);
    }

    validate_mcp_entry(&name, &entry)?;

    let config_path = mcp_config_path(&vault_state)?;
    let mut root = read_mcp_config(&config_path)?;

    // Ensure mcpServers exists
    if root.get("mcpServers").is_none() {
        root.as_object_mut()
            .unwrap()
            .insert("mcpServers".to_string(), serde_json::json!({}));
    }

    let servers = root
        .get_mut("mcpServers")
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| "mcpServers key is not an object".to_string())?;

    servers.insert(name.clone(), entry);

    write_mcp_config(&config_path, &root)?;

    Ok(())
}

fn remove_path_if_exists(path: &Path, is_dir: bool) -> Result<(), String> {
    let result = if is_dir {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };

    match result {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{}: {}", path.display(), e)),
    }
}

fn cleanup_mcp_cached_state(vault_root: &Path, name: &str) -> Result<(), String> {
    if !is_valid_mcp_name(name) {
        return Ok(());
    }

    let oauth_dir = vault_root.join(".orion").join("mcp-oauth").join(name);
    let tools_cache = vault_root
        .join(".orion")
        .join("mcp-tools")
        .join(format!("{name}.json"));

    remove_path_if_exists(&oauth_dir, true)?;
    remove_path_if_exists(&tools_cache, false)?;
    Ok(())
}

fn record_mcp_credential_audit(
    db: &State<'_, DbState>,
    provider: &str,
    action: crate::credentials::AuditAction,
    success: bool,
) {
    let uid = crate::commands::auth::get_firebase_uid();
    let conn = match db.conn.lock() {
        Ok(c) => c,
        Err(_) => {
            eprintln!("[mcp] credential audit skipped — DB lock unavailable");
            return;
        }
    };
    if let Err(e) =
        crate::credentials::log_credential_audit(&conn, uid.as_deref(), provider, action, success)
    {
        eprintln!("[mcp] credential audit write failed (non-fatal): {}", e);
    }
}

fn cleanup_mcp_connector_credential(db: &State<'_, DbState>, slug: &str) -> bool {
    if let Err(e) = crate::credentials::validate_connector_slug(slug) {
        eprintln!("[mcp] skip connector cleanup for invalid slug '{slug}': {e}");
        return false;
    }

    let audit_key = format!("connector:{slug}");
    let mut success = true;
    let mut restart_needed = false;

    if let Err(e) = crate::credentials::vault::delete_connector_credential(slug) {
        eprintln!("[mcp] connector key cleanup failed for '{slug}': {e}");
        success = false;
    } else {
        restart_needed = true;
    }

    match db.conn.lock() {
        Ok(conn) => {
            if let Err(e) = crate::credentials::source::set_connector_configured(&conn, slug, false)
            {
                eprintln!("[mcp] connector marker cleanup failed for '{slug}': {e}");
                success = false;
            } else {
                restart_needed = true;
            }
        }
        Err(_) => {
            eprintln!("[mcp] connector marker cleanup failed for '{slug}': DB lock unavailable");
            success = false;
        }
    }

    record_mcp_credential_audit(
        db,
        &audit_key,
        crate::credentials::AuditAction::Delete,
        success,
    );
    restart_needed
}

fn cleanup_mcp_secret_state(db: &State<'_, DbState>, name: &str) -> bool {
    let mut slugs = Vec::new();
    for slug in [
        mcp_connector_credential_slug(name),
        connector_slug_from_mcp_name(name),
        mcp_oauth_client_credential_slug(name),
    ]
    .into_iter()
    .flatten()
    {
        if !slugs.contains(&slug) {
            slugs.push(slug);
        }
    }

    let mut restarted_needed = false;
    for slug in slugs {
        restarted_needed |= cleanup_mcp_connector_credential(db, &slug);
    }
    restarted_needed
}

/// Remove an MCP server entry from .mcp.json.
///
/// Silently succeeds if the server does not exist (idempotent).
#[tauri::command]
pub fn remove_mcp_server(
    vault_state: State<'_, ActiveVaultState>,
    db: State<'_, DbState>,
    app: tauri::AppHandle,
    name: String,
) -> Result<(), String> {
    let config_path = mcp_config_path(&vault_state)?;
    let vault_root = get_orion_home_from_state(&vault_state);

    if !config_path.exists() {
        cleanup_mcp_cached_state(&vault_root, &name)?;
        if cleanup_mcp_secret_state(&db, &name) {
            restart_for_credential_change(&app);
        }
        return Ok(());
    }

    let mut root = read_mcp_config(&config_path)?;

    if let Some(servers) = root
        .get_mut("mcpServers")
        .and_then(|v| v.as_object_mut())
    {
        servers.remove(&name);
    }

    write_mcp_config(&config_path, &root)?;
    cleanup_mcp_cached_state(&vault_root, &name)?;
    if cleanup_mcp_secret_state(&db, &name) {
        restart_for_credential_change(&app);
    }

    Ok(())
}


// ─── Tool Permission Types ─────────────────────────────────────────────────

/// Compatibility view over authoritative tool_access_rules.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolPermission {
    pub server_name: String,
    pub tool_name: String,
    pub permission: String,
    pub project_path: String,
}

// ─── Tool Permission Commands ──────────────────────────────────────────────

/// Get all tool permissions for an MCP server.
///
/// Returns permissions for all tools belonging to the given server.
/// If no permissions exist, returns an empty vec.
#[tauri::command]
pub fn get_tool_permissions(
    db: State<'_, DbState>,
    server_name: String,
) -> Result<Vec<ToolPermission>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT ?1, substr(tool_key, length(?2) + 1), decision, project_path
            FROM tool_access_rules
            WHERE tool_key LIKE ?2 || '%' AND project_path = '__global__' AND state = 'active'
            ORDER BY tool_key
            "#,
        )
        .map_err(|e| format!("Query preparation failed: {}", e))?;

    let permissions = stmt
        .query_map(rusqlite::params![&server_name, format!("mcp__{}__", server_name)], |row| {
            Ok(ToolPermission {
                server_name: row.get(0)?,
                tool_name: row.get(1)?,
                permission: row.get(2)?,
                project_path: row.get(3)?,
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(p) => Some(p),
            Err(e) => {
                eprintln!("[mcp] Row parse error in get_tool_permissions: {}", e);
                None
            }
        })
        .collect();

    Ok(permissions)
}

// ─── Cached external-MCP tool snapshots (Studio Tools page, GAP-1) ──────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedMcpToolAnnotations {
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub destructive: bool,
    #[serde(default)]
    pub open_world: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedMcpTool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub annotations: Option<CachedMcpToolAnnotations>,
    #[serde(default)]
    pub input_schema: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedMcpServerTools {
    pub server: String,
    #[serde(default)]
    pub discovered_at: String,
    #[serde(default)]
    pub tools: Vec<CachedMcpTool>,
}

/// Read the rich external-MCP tool snapshots the sidecar persists at
/// `{vault}/.orion/mcp-tools/<server>.json` on every successful connect
/// (`ExternalMcpManager#writeToolsSnapshot`). This is a PURE DISK READ — it
/// never spawns or contacts a sidecar, so the Studio Tools page can render
/// external-server tools instantly without the ~10-15s cold-spawn that commit
/// 981b2a66 eliminated for status reads. Servers not yet discovered simply
/// don't have a snapshot file (the UI falls back to its connection-only body).
#[tauri::command]
pub fn list_mcp_cached_tools(
    vault_state: State<'_, ActiveVaultState>,
) -> Result<Vec<CachedMcpServerTools>, String> {
    let dir = get_orion_home_from_state(&vault_state)
        .join(".orion")
        .join("mcp-tools");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(Vec::new()); // no snapshots yet — not an error
    };

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        // Use the `server` field INSIDE the JSON (not the filename) as the
        // canonical name — the sidecar sanitizes the filename but stores the
        // real server name in the payload.
        match serde_json::from_str::<CachedMcpServerTools>(&raw) {
            Ok(snap) if !snap.server.is_empty() => out.push(snap),
            _ => continue,
        }
    }
    out.sort_by(|a, b| a.server.cmp(&b.server));
    Ok(out)
}

/// Set permission for a single MCP server tool.
///
/// Creates or updates the permission entry using UPSERT.
/// Permission must be 'allow', 'ask', or 'block'.
#[tauri::command]
pub fn set_tool_permission(
    db: State<'_, DbState>,
    server_name: String,
    tool_name: String,
    permission: String,
) -> Result<(), String> {
    // Validate permission value
    if !["allow", "ask", "block"].contains(&permission.as_str()) {
        return Err(format!(
            "Invalid permission: {}. Must be 'allow', 'ask', or 'block'.",
            permission
        ));
    }

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let tool_key = format!("mcp__{}__{}", server_name, tool_name);
    crate::access_policy::set_global_rule(
        &conn,
        &tool_key,
        (permission != "ask").then_some(permission.as_str()),
    )
}

/// Set permission for ALL tools belonging to an MCP server.
///
/// Updates all existing tool permission entries for the given server
/// to the specified permission level. Uses a transaction for atomicity.
#[tauri::command]
pub fn set_bulk_tool_permissions(
    db: State<'_, DbState>,
    server_name: String,
    permission: String,
) -> Result<usize, String> {
    // Validate permission value
    if !["allow", "ask", "block"].contains(&permission.as_str()) {
        return Err(format!(
            "Invalid permission: {}. Must be 'allow', 'ask', or 'block'.",
            permission
        ));
    }

    let mut conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    crate::access_policy::set_bulk_global_mcp_rules(
        &mut conn,
        &server_name,
        (permission != "ask").then_some(permission.as_str()),
    )
}

/// Sidecar response shapes for `list_mcp_server_tools`. Mirrors the
/// `McpOAuthResponse` decode pattern in `mcp_oauth.rs` — the sidecar replies
/// with either the id-keyed tools list or an `mcpOAuthError` carrying
/// `code: "list_tools_failed"`.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum McpToolsResponse {
    McpServerToolsList {
        #[allow(dead_code)]
        id: String,
        #[allow(dead_code)]
        server: String,
        tools: Vec<String>,
    },
    McpOAuthError {
        #[allow(dead_code)]
        id: Option<String>,
        #[allow(dead_code)]
        server: Option<String>,
        code: String,
        message: String,
    },
}

/// P5.2 (G8) task 2 — on-demand tool enumeration for the ToolPermissions UI
/// ("Load tools"). The sidecar connects via a short-lived ExternalMcpManager
/// (reusing the process-scoped OAuth singleton; transport-only teardown per
/// Hard Rule 1) and returns tool names.
///
/// The returned names are ALSO seeded here (same INSERT OR IGNORE as the
/// `mcpToolsDiscovered` routing arm — idempotent) so the frontend's refetch
/// immediately after this command cannot race the event-driven seeding path.
#[tauri::command]
pub async fn list_mcp_server_tools(
    app_state: State<'_, AppState>,
    server_name: String,
) -> Result<Vec<String>, String> {
    let rid = uuid::Uuid::new_v4().to_string();
    let cid = super::mcp_oauth::oauth_sidecar_id(&app_state).await;
    let cmd = SidecarCommand::ListMcpServerTools {
        id: rid.clone(),
        server_name: server_name.clone(),
    };
    // 30s: covers the manager's connect deadline (8s default) plus discovery
    // on a slow remote server. An OAuth-pending server fails fast inside the
    // sidecar (the non-blocking flow short-circuits the connect).
    let response = app_state
        .sidecar_registry
        .send_command_with_response(&cid, cmd, &rid, std::time::Duration::from_secs(30))
        .await
        .map_err(|e| format!("Failed to list MCP server tools: {}", e))?;

    match serde_json::from_value::<McpToolsResponse>(response).map_err(|e| e.to_string())? {
        McpToolsResponse::McpServerToolsList { tools, .. } => {
            Ok(tools)
        }
        McpToolsResponse::McpOAuthError { code, message, .. } => {
            Err(format!("Load tools failed [{}]: {}", code, message))
        }
    }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    /// P3.2 (G19): every reserved name is rejected — the exact set
    /// `add_mcp_server_entry` guards (sidecar mirror: plugins/constants.mjs
    /// RESERVED_MCP_SERVERS + 'orion-tools').
    #[test]
    fn reserved_mcp_name_error_rejects_all_reserved_names() {
        for name in [
            "docs",
            "shadcn",
            "claude-code-docs",
            "orion",
            "canvas",
            "orion-tools",
            "services",
        ] {
            assert!(
                reserved_mcp_name_error(name).is_some(),
                "expected '{}' to be rejected as reserved",
                name
            );
        }
    }

    #[test]
    fn reserved_mcp_name_error_message_is_clear_and_names_the_server() {
        let err = reserved_mcp_name_error("docs").expect("'docs' must be reserved");
        assert!(err.contains("'docs'"), "error must name the server: {}", err);
        assert!(
            err.to_lowercase().contains("reserved"),
            "error must say the name is reserved: {}",
            err
        );
        assert!(
            err.to_lowercase().contains("different name"),
            "error must tell the user what to do: {}",
            err
        );
    }

    #[test]
    fn reserved_mcp_name_error_allows_normal_names() {
        for name in ["notion", "my-docs", "docs2", "Docs-Server", "slack"] {
            assert!(
                reserved_mcp_name_error(name).is_none(),
                "expected '{}' to be allowed",
                name
            );
        }
    }

    #[test]
    fn detect_server_type_returns_unprobed_for_legacy_bare_url() {
        let entry = serde_json::json!({ "url": "https://mcp.example.com" });
        assert_eq!(detect_server_type(&entry), "unprobed");
    }

    #[test]
    fn validate_mcp_entry_accepts_safe_remote_and_stdio_shapes() {
        let remote = serde_json::json!({
            "type": "http",
            "url": "https://mcp.example.com",
            "headers": {
                "Authorization": "Bearer $ORION_CONNECTOR_MCP_EXAMPLE"
            }
        });
        validate_mcp_entry("example-http", &remote).expect("safe http server");

        let stdio = serde_json::json!({
            "command": "npx",
            "args": ["-y", "@modelcontextprotocol/server-filesystem"],
            "env": {
                "EXAMPLE_TOKEN": "$ORION_CONNECTOR_MCP_EXAMPLE"
            }
        });
        validate_mcp_entry("example_stdio", &stdio).expect("safe stdio server");
    }

    #[test]
    fn validate_mcp_entry_rejects_invalid_slug_implicit_transport_and_insecure_url() {
        let err = validate_mcp_entry(
            "Bad Name",
            &serde_json::json!({ "url": "http://mcp.example.com" }),
        )
        .expect_err("invalid slug + implicit transport + insecure URL");

        assert!(err.contains("invalid-slug"), "{}", err);
        assert!(err.contains("missing-explicit-transport"), "{}", err);
        assert!(err.contains("insecure-url"), "{}", err);
    }

    #[test]
    fn validate_mcp_entry_rejects_plaintext_secrets_but_allows_bearer_env_refs() {
        let safe = serde_json::json!({
            "type": "http",
            "url": "https://mcp.example.com",
            "headers": { "Authorization": "Bearer ${ORION_CONNECTOR_MCP_EXAMPLE}" }
        });
        validate_mcp_entry("safe-headers", &safe).expect("Bearer env ref is safe");

        let err = validate_mcp_entry(
            "unsafe-headers",
            &serde_json::json!({
                "type": "http",
                "url": "https://mcp.example.com",
                "headers": { "Authorization": "Bearer sk-live-secret" }
            }),
        )
        .expect_err("plaintext bearer token must be rejected");
        assert!(err.contains("plaintext-secret"), "{}", err);
    }

    #[test]
    fn validate_mcp_entry_shape_checks_registered_oauth_client() {
        let valid = serde_json::json!({
            "type": "http",
            "url": "https://gmail.example.com/mcp",
            "oauthClient": {
                "clientId": "client-id.apps.googleusercontent.com",
                "secretRef": "keychain:mcp-oauth-client:gmail",
                "scopes": ["https://www.googleapis.com/auth/gmail.readonly"],
                "redirect": "loopback"
            }
        });
        validate_mcp_entry("gmail", &valid).expect("registered OAuth client shape");

        let err = validate_mcp_entry(
            "gmail-oauth",
            &serde_json::json!({
                "type": "http",
                "url": "https://gmail.example.com/mcp",
                "oauthClient": {
                    "clientId": "",
                    "secretRef": "plain-secret",
                    "scopes": "gmail.readonly",
                    "redirect": "web"
                }
            }),
        )
        .expect_err("invalid registered OAuth shape");
        assert!(err.contains("missing-client-id"), "{}", err);
        assert!(err.contains("invalid-secret-ref"), "{}", err);
        assert!(err.contains("invalid-scopes"), "{}", err);
        assert!(err.contains("invalid-redirect"), "{}", err);
    }

    #[test]
    fn validate_mcp_servers_map_rejects_non_object_bulk_payload() {
        let err = validate_mcp_servers_map(&serde_json::json!([]))
            .expect_err("bulk mcpServers must be an object");
        assert!(err.contains("invalid-mcp-servers"), "{}", err);
    }

    #[test]
    fn mcp_config_read_modify_write_preserves_unknown_fields() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(".mcp.json");
        fs::write(
            &path,
            serde_json::to_string_pretty(&serde_json::json!({
                "mcpServers": {
                    "existing": {
                        "command": "node",
                        "args": ["server.mjs"]
                    }
                },
                "unknownTopLevel": {
                    "keep": true
                }
            }))
            .expect("serialize fixture"),
        )
        .expect("write fixture");

        let mut root = read_mcp_config(&path).expect("read fixture");
        root["mcpServers"]["existing"]["disabled"] = serde_json::Value::Bool(true);
        write_mcp_config(&path, &root).expect("write updated fixture");

        let updated = read_mcp_config(&path).expect("read updated fixture");
        assert_eq!(updated["unknownTopLevel"]["keep"], true);
        assert_eq!(updated["mcpServers"]["existing"]["command"], "node");
        assert_eq!(updated["mcpServers"]["existing"]["disabled"], true);
    }

    #[test]
    fn mcp_secret_cleanup_slugs_match_frontend_namespace() {
        assert_eq!(
            mcp_connector_credential_slug("Exa AI").as_deref(),
            Some("mcp-exa-ai")
        );
        assert_eq!(
            mcp_connector_credential_slug("mcp-linear").as_deref(),
            Some("mcp-linear")
        );
        assert_eq!(
            mcp_oauth_client_credential_slug("Exa AI").as_deref(),
            Some("mcp-oauth-client-exa-ai")
        );
        assert_eq!(
            connector_slug_from_mcp_name("Exa AI").as_deref(),
            Some("exa-ai")
        );
        assert_eq!(mcp_connector_credential_slug("!!!"), None);
    }

    #[test]
    fn cleanup_mcp_cached_state_removes_oauth_dir_and_tools_snapshot() {
        let dir = tempfile::tempdir().expect("tempdir");
        let vault = dir.path();
        let oauth_dir = vault.join(".orion").join("mcp-oauth").join("linear");
        let tools_dir = vault.join(".orion").join("mcp-tools");
        fs::create_dir_all(&oauth_dir).expect("oauth dir");
        fs::create_dir_all(&tools_dir).expect("tools dir");
        fs::write(oauth_dir.join("tokens.json"), "{}").expect("token file");
        fs::write(tools_dir.join("linear.json"), "{}").expect("tools cache");

        cleanup_mcp_cached_state(vault, "linear").expect("cleanup");

        assert!(!oauth_dir.exists(), "OAuth token dir should be removed");
        assert!(
            !tools_dir.join("linear.json").exists(),
            "tools cache should be removed"
        );
    }

    #[test]
    fn collect_mcp_config_warnings_flags_legacy_raw_config_without_blocking() {
        let warnings = collect_mcp_config_warnings(&serde_json::json!({
            "mcpServers": {
                "legacy": {
                    "url": "https://mcp.example.com",
                    "headers": {
                        "Authorization": "Bearer sk-live-secret"
                    },
                    "env": {
                        "API_KEY": "plain-secret"
                    }
                },
                "safe": {
                    "type": "http",
                    "url": "https://safe.example.com/mcp",
                    "headers": {
                        "Authorization": "Bearer ${ORION_CONNECTOR_MCP_SAFE}"
                    }
                }
            }
        }));

        let codes: Vec<_> = warnings.iter().map(|w| w.code.as_str()).collect();
        assert!(codes.contains(&"implicit-transport"), "{warnings:?}");
        assert_eq!(
            codes
                .iter()
                .filter(|code| **code == "plaintext-secret")
                .count(),
            2,
            "{warnings:?}"
        );
        assert!(
            warnings.iter().all(|w| w.server != "safe"),
            "safe env references should not warn: {warnings:?}"
        );
    }

}
