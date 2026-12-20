//! Onboarding commands — environment-setup wizard backend.
//!
//! Phase 1: Detection + Install + Permissions + State CRUD.
//!
//! This is the first module added to `commands::onboarding`. IMPL-005 owns the
//! one-time plumbing (`pub mod onboarding;` in `commands/mod.rs`, invoke_handler
//! registration). IMPL-006..IMPL-011 append to this file.
//!
//! ## Two-serializer pattern
//!
//! Storage structs (`crate::onboarding::state`) serialize as `snake_case` to
//! match the Zod schema persisted in SQLite. IPC DTOs defined HERE serialize as
//! `camelCase` per `docs/architecture/sdk-ipc-naming-convention.md`. The bridge
//! helper `to_system_deps_partial_json()` converts IPC → snake_case JSON for
//! the merge call (IMPL-011).
//!
//! ## Cross-platform
//!
//! Homebrew detection is `#[cfg(target_os = "macos")]`. Non-macOS builds return
//! `DepStatus { installed: false, ... }` for `homebrew`. Node + npm detection
//! work on all platforms via PATH lookup.
//!
//! References:
//!   - State: src-tauri/src/onboarding/state.rs (SystemDepsMap, SystemDepEntry)

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, Emitter, State};
use tokio::process::Command;

use crate::db::DbState;

// =============================================================================
// IPC DTOs (camelCase)
// =============================================================================
//
// These are the Tauri command return shapes. Rust -> TS IPC uses camelCase
// per `docs/architecture/sdk-ipc-naming-convention.md`.

/// Status of one detected dependency (homebrew / node / npm / CLI tool).
///
/// `installed = true` means the binary exists AND (for version-gated deps like
/// Node) meets the required version. For Node, `installed = false` with a
/// populated `version` signals "installed but outdated" — the UI uses this to
/// show an upgrade hint instead of a fresh-install CTA.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DepStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub path: Option<String>,
}

impl DepStatus {
    pub fn not_installed() -> Self {
        Self {
            installed: false,
            version: None,
            path: None,
        }
    }
}

/// Aggregated system dependency status returned by `detect_system_deps()`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemDepsStatus {
    pub homebrew: DepStatus,
    pub node: DepStatus,
    pub npm: DepStatus,
}

// =============================================================================
// Constants
// =============================================================================

/// Minimum Node major version (Phase 1 Task 1.1 — enforces Node 22+).
const NODE_MIN_MAJOR: u64 = 22;
const ONBOARDING_STATE_EVENT: &str = "onboarding:state-changed";
const ONBOARDING_STATE_SCHEMA_VERSION: i64 = 2;

/// Canonical Homebrew install paths per Homebrew docs.
#[cfg(target_os = "macos")]
const BREW_ARM: &str = "/opt/homebrew/bin/brew";
#[cfg(target_os = "macos")]
const BREW_X86: &str = "/usr/local/bin/brew";

// =============================================================================
// Onboarding state CRUD (v4 wizard)
// =============================================================================

fn default_onboarding_state_json() -> serde_json::Value {
    serde_json::to_value(crate::onboarding::state::OnboardingState::default())
        .unwrap_or_else(|_| serde_json::json!({ "schema_version": ONBOARDING_STATE_SCHEMA_VERSION }))
}

fn camel_to_snake_key(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    for ch in key.chars() {
        if ch.is_ascii_uppercase() {
            out.push('_');
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

fn snake_to_camel_key(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    let mut uppercase_next = false;
    for ch in key.chars() {
        if ch == '_' {
            uppercase_next = true;
            continue;
        }
        if uppercase_next {
            out.push(ch.to_ascii_uppercase());
            uppercase_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

fn convert_keys(value: serde_json::Value, f: fn(&str) -> String) -> serde_json::Value {
    match value {
        serde_json::Value::Array(values) => {
            serde_json::Value::Array(values.into_iter().map(|v| convert_keys(v, f)).collect())
        }
        serde_json::Value::Object(map) => {
            let converted = map
                .into_iter()
                .map(|(k, v)| (f(&k), convert_keys(v, f)))
                .collect();
            serde_json::Value::Object(converted)
        }
        other => other,
    }
}

fn camel_to_snake_value(value: serde_json::Value) -> serde_json::Value {
    convert_keys(value, camel_to_snake_key)
}

fn snake_to_camel_value(value: serde_json::Value) -> serde_json::Value {
    convert_keys(value, snake_to_camel_key)
}

fn ensure_onboarding_state_tables(conn: &rusqlite::Connection) -> Result<(), String> {
    conn.execute(
        r#"
        CREATE TABLE IF NOT EXISTS onboarding_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          schema_version INTEGER NOT NULL DEFAULT 2,
          state TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        "#,
        [],
    )
    .map_err(|e| format!("Failed to ensure onboarding_state table: {}", e))?;

    conn.execute(
        "INSERT OR IGNORE INTO onboarding_state (id, schema_version, state) VALUES (1, 2, '{}')",
        [],
    )
    .map_err(|e| format!("Failed to seed onboarding_state row: {}", e))?;

    conn.execute(
        r#"
        CREATE TABLE IF NOT EXISTS user_preferences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          value TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        )
        "#,
        [],
    )
    .map_err(|e| format!("Failed to ensure user_preferences table: {}", e))?;

    Ok(())
}

fn normalize_onboarding_state(mut state: serde_json::Value) -> serde_json::Value {
    let defaults = default_onboarding_state_json();
    let Some(obj) = state.as_object_mut() else {
        return defaults;
    };

    obj.insert(
        "schema_version".to_string(),
        serde_json::Value::Number(ONBOARDING_STATE_SCHEMA_VERSION.into()),
    );

    if let Some(steps) = obj.get_mut("completed_steps").and_then(|v| v.as_array_mut()) {
        const VALID_STEPS: [&str; 7] = [
            "sign_in",
            "name",
            "ai_accounts",
            "connect_verify",
            "appearance",
            "ready",
            "done",
        ];
        steps.retain(|step| {
            step.as_str()
                .map(|s| VALID_STEPS.contains(&s))
                .unwrap_or(false)
        });
    }

    json_patch_merge(defaults, state)
}

fn json_patch_merge(mut base: serde_json::Value, patch: serde_json::Value) -> serde_json::Value {
    match (&mut base, patch) {
        (serde_json::Value::Object(base_obj), serde_json::Value::Object(patch_obj)) => {
            for (key, value) in patch_obj {
                if value.is_null() {
                    base_obj.remove(&key);
                } else {
                    let current = base_obj.remove(&key).unwrap_or(serde_json::Value::Null);
                    base_obj.insert(key, json_patch_merge(current, value));
                }
            }
            base
        }
        (_, replacement) => replacement,
    }
}

fn stored_onboarding_state(conn: &rusqlite::Connection) -> Result<serde_json::Value, String> {
    ensure_onboarding_state_tables(conn)?;
    let raw: Option<String> = conn
        .query_row("SELECT state FROM onboarding_state WHERE id = 1", [], |row| row.get(0))
        .optional()
        .map_err(|e| format!("Failed to read onboarding_state: {}", e))?;

    let parsed = raw
        .as_deref()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    Ok(normalize_onboarding_state(parsed))
}

fn persist_full_onboarding_state(
    conn: &rusqlite::Connection,
    state: &serde_json::Value,
) -> Result<(), String> {
    let state_text = serde_json::to_string(state)
        .map_err(|e| format!("Failed to serialize onboarding_state: {}", e))?;
    conn.execute(
        r#"
        UPDATE onboarding_state
        SET schema_version = ?1, state = ?2, updated_at = datetime('now')
        WHERE id = 1
        "#,
        params![ONBOARDING_STATE_SCHEMA_VERSION, state_text],
    )
    .map_err(|e| format!("Failed to persist onboarding_state: {}", e))?;
    Ok(())
}

fn migrate_onboarding_state_in_conn(conn: &rusqlite::Connection) -> Result<serde_json::Value, String> {
    let state = stored_onboarding_state(conn)?;
    persist_full_onboarding_state(conn, &state)?;
    Ok(state)
}

fn apply_onboarding_state_patch(
    conn: &rusqlite::Connection,
    patch: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let patch_text = serde_json::to_string(patch)
        .map_err(|e| format!("Failed to serialize onboarding_state patch: {}", e))?;

    conn.execute(
        r#"
        UPDATE onboarding_state
        SET
          schema_version = ?2,
          state = json_patch(state, ?1),
          updated_at = datetime('now')
        WHERE id = 1
        "#,
        params![patch_text, ONBOARDING_STATE_SCHEMA_VERSION],
    )
    .map_err(|e| format!("Failed to patch onboarding_state: {}", e))?;

    let state = stored_onboarding_state(conn)?;
    persist_full_onboarding_state(conn, &state)?;
    Ok(state)
}

fn mirror_onboarding_preferences(
    conn: &rusqlite::Connection,
    state: &serde_json::Value,
) -> Result<(), String> {
    let completed = state
        .get("completed_steps")
        .and_then(|v| v.as_array())
        .map(|steps| steps.iter().any(|step| step.as_str() == Some("done")))
        .unwrap_or(false);
    let skipped = state
        .get("skipped")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    for (key, value) in [
        ("onboarding_completed", if completed { "true" } else { "false" }),
        ("onboarding_skipped", if skipped { "true" } else { "false" }),
    ] {
        conn.execute(
            r#"
            INSERT INTO user_preferences (key, value, updated_at)
            VALUES (?1, ?2, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET
              value = excluded.value,
              updated_at = excluded.updated_at
            "#,
            params![key, value],
        )
        .map_err(|e| format!("Failed to mirror onboarding preference {}: {}", key, e))?;
    }

    Ok(())
}

async fn read_onboarding_state_internal(db: &DbState) -> Result<serde_json::Value, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    migrate_onboarding_state_in_conn(&conn)
}

async fn merge_onboarding_state_internal(
    app: &AppHandle,
    db: &DbState,
    partial: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let snake_partial = camel_to_snake_value(partial);
    let state = {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        migrate_onboarding_state_in_conn(&conn)?;
        let state = apply_onboarding_state_patch(&conn, &snake_partial)?;
        mirror_onboarding_preferences(&conn, &state)?;
        state
    };

    let ipc_state = snake_to_camel_value(state.clone());
    let _ = app.emit(ONBOARDING_STATE_EVENT, ipc_state);
    Ok(state)
}

#[tauri::command]
pub async fn read_onboarding_state(db: State<'_, DbState>) -> Result<serde_json::Value, String> {
    let state = read_onboarding_state_internal(&db).await?;
    Ok(snake_to_camel_value(state))
}

#[tauri::command]
pub async fn merge_onboarding_state(
    app: AppHandle,
    db: State<'_, DbState>,
    partial: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let state = merge_onboarding_state_internal(&app, &db, partial).await?;
    Ok(snake_to_camel_value(state))
}

#[tauri::command]
pub async fn migrate_onboarding_state_if_needed(
    db: State<'_, DbState>,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    migrate_onboarding_state_in_conn(&conn)?;
    Ok(())
}

// =============================================================================
// Homebrew detection (macOS-only)
// =============================================================================

/// Detect Homebrew using the IMPL-003 spike algorithm:
///   1. arch-preferred multi-path probe (compile-time `cfg!(target_arch)`)
///   2. login-shell `command -v brew` fallback for custom installs
///
/// Rationale:
///   - `cfg!(target_arch)` is a compile-time constant reflecting Orion's arch,
///     NOT the terminal's — avoids the Rosetta sysctl lie.
///   - Login shell (`/bin/sh -l -c`) sources `.zprofile` where Homebrew appends
///     the shellenv line, so PATH contains `/opt/homebrew/bin` even when Orion
///     launched from Finder (which gives sparse PATH).
#[cfg(target_os = "macos")]
async fn detect_homebrew() -> DepStatus {
    // Step 1: arch-preferred path probe.
    #[cfg(target_arch = "aarch64")]
    let ordered: [&str; 2] = [BREW_ARM, BREW_X86];
    #[cfg(target_arch = "x86_64")]
    let ordered: [&str; 2] = [BREW_X86, BREW_ARM];
    // Fallback for non-ARM / non-x86 macs (hypothetical; cfg guards above cover
    // the real cases). Compile-time constant.
    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    let ordered: [&str; 2] = [BREW_ARM, BREW_X86];

    let mut resolved_path: Option<String> = None;
    for candidate in ordered.iter() {
        if Path::new(candidate).exists() {
            resolved_path = Some(candidate.to_string());
            break;
        }
    }

    // Step 2: PATH fallback via login shell.
    if resolved_path.is_none() {
        if let Ok(output) = Command::new("/bin/sh")
            .args(["-l", "-c", "command -v brew"])
            .output()
            .await
        {
            if output.status.success() {
                let p = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !p.is_empty() && Path::new(&p).exists() {
                    resolved_path = Some(p);
                }
            }
        }
    }

    let Some(path) = resolved_path else {
        return DepStatus::not_installed();
    };

    // Best-effort version probe — if `brew --version` fails, we still report
    // installed = true with the detected path so the UI can surface the path.
    let version = run_version(&path, &["--version"]).await.map(parse_brew_version);

    DepStatus {
        installed: true,
        version: version.flatten(),
        path: Some(path),
    }
}

#[cfg(not(target_os = "macos"))]
async fn detect_homebrew() -> DepStatus {
    // Homebrew is macOS-only; there is no Windows/Linux package-manager probe.
    DepStatus::not_installed()
}

/// Parse `brew --version` output: `Homebrew 4.5.0\nHomebrew/...`.
fn parse_brew_version(raw: String) -> Option<String> {
    raw.lines()
        .next()?
        .strip_prefix("Homebrew ")
        .map(|s| s.trim().to_string())
}

// =============================================================================
// Node detection (>= 22.0.0 gate)
// =============================================================================

/// Detect Node and enforce the Node 22+ requirement.
///
/// Behavior:
///   - Binary missing → `installed: false`, `version: None`, `path: None`.
///   - Binary present but version < 22 → `installed: false` WITH populated
///     `version` + `path` so the UI can show "installed but outdated".
///   - Binary present and version >= 22 → `installed: true`.
///   - Binary present but `--version` output unparseable → `installed: false`
///     with `path` populated; the UI treats this as a broken install.
async fn detect_node() -> DepStatus {
    let Some(path) = which_path("node").await else {
        return DepStatus::not_installed();
    };

    let Some(raw) = run_version(&path, &["--version"]).await else {
        return DepStatus {
            installed: false,
            version: None,
            path: Some(path),
        };
    };

    // `node --version` prints `vX.Y.Z`.
    let trimmed = raw.trim().trim_start_matches('v').to_string();

    let parsed = semver::Version::parse(&trimmed);
    match parsed {
        Ok(v) => DepStatus {
            installed: v.major >= NODE_MIN_MAJOR,
            version: Some(v.to_string()),
            path: Some(path),
        },
        Err(_) => DepStatus {
            installed: false,
            version: None,
            path: Some(path),
        },
    }
}

// =============================================================================
// npm detection
// =============================================================================

async fn detect_npm() -> DepStatus {
    let Some(path) = which_path("npm").await else {
        return DepStatus::not_installed();
    };
    let version = run_version(&path, &["--version"]).await
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    DepStatus {
        installed: true,
        version,
        path: Some(path),
    }
}

// =============================================================================
// Helpers
// =============================================================================

/// Resolve a binary's absolute path via the user's login shell. Uses
/// `/bin/sh -l -c 'command -v <bin>'` on Unix to pick up `.zprofile` / `.bashrc`
/// PATH entries (Orion launched from Finder has sparse PATH). On Windows,
/// falls back to `where.exe`.
///
/// `pub(crate)` so IMPL-006..IMPL-011 can reuse it without duplicating the
/// shell-quoting / cross-platform branching (see IMPL-005 summary).
pub(crate) async fn which_path(bin: &str) -> Option<String> {
    #[cfg(unix)]
    {
        // Safety: `bin` is a static identifier passed by this crate, never user
        // input — no shell-injection risk. Still, we pass it via argv to the
        // shell command string after a single-quote escape as defence-in-depth.
        let safe = bin.replace('\'', "'\\''");
        let cmd = format!("command -v '{}'", safe);
        let output = Command::new("/bin/sh")
            .args(["-l", "-c", cmd.as_str()])
            .output()
            .await
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let p = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if p.is_empty() || !Path::new(&p).exists() {
            None
        } else {
            Some(p)
        }
    }
    #[cfg(windows)]
    {
        let output = Command::new("where.exe").arg(bin).output().await.ok()?;
        if !output.status.success() {
            return None;
        }
        // `where` returns one path per line; take the first.
        let p = String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .map(|s| s.trim().to_string())?;
        if p.is_empty() || !Path::new(&p).exists() {
            None
        } else {
            Some(p)
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = bin;
        None
    }
}

/// Run `<binary> <args...>` and capture stdout. Returns `None` on non-zero exit
/// or IO failure.
///
/// `pub(crate)` so IMPL-006..IMPL-011 can reuse it for CLI version probes.
pub(crate) async fn run_version(binary: &str, args: &[&str]) -> Option<String> {
    let output = Command::new(binary).args(args).output().await.ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).to_string())
}

// =============================================================================
// Auto-persist bridge (IMPL-011 integration)
// =============================================================================

/// Build the snake_case JSON partial for the `system_deps` field in the
/// persisted `OnboardingState`. Each entry carries `last_checked = now`.
///
/// Shape (snake_case to match `crate::onboarding::state::SystemDepsMap`):
/// ```json
/// {
///   "system_deps": {
///     "homebrew": { "installed": bool, "version": str|null, "path": str|null, "last_checked": str },
///     "node":     { ... },
///     "npm":      { ... }
///   }
/// }
/// ```
fn to_system_deps_partial_json(deps: &SystemDepsStatus, now_rfc3339: &str) -> serde_json::Value {
    serde_json::json!({
        "system_deps": {
            "homebrew": dep_entry_json(&deps.homebrew, now_rfc3339),
            "node":     dep_entry_json(&deps.node, now_rfc3339),
            "npm":      dep_entry_json(&deps.npm, now_rfc3339),
        }
    })
}

fn dep_entry_json(d: &DepStatus, last_checked: &str) -> serde_json::Value {
    serde_json::json!({
        "installed": d.installed,
        "version": d.version,
        "path": d.path,
        "last_checked": last_checked,
    })
}

/// Structural equality of two SystemDepsStatus payloads. `last_checked` is NOT
/// part of the DTO (it lives only in the storage struct), so direct `PartialEq`
/// is already last-checked-agnostic. This wrapper exists for future-proofing:
/// if we later fold `last_checked` into the DTO, the comparison logic lives
/// here.
fn deps_equal_ignoring_last_checked(a: &SystemDepsStatus, b: &SystemDepsStatus) -> bool {
    a == b
}

/// Extract the stored SystemDepsStatus from a persisted `OnboardingState` JSON
/// value. Returns `None` if the shape is missing / malformed (caller treats as
/// "no prior state" and always persists).
fn stored_system_deps(state_json: &serde_json::Value) -> Option<SystemDepsStatus> {
    let deps = state_json.get("system_deps")?;
    let read = |key: &str| -> DepStatus {
        let entry = deps.get(key);
        let installed = entry
            .and_then(|e| e.get("installed"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let version = entry
            .and_then(|e| e.get("version"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let path = entry
            .and_then(|e| e.get("path"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        DepStatus { installed, version, path }
    };
    Some(SystemDepsStatus {
        homebrew: read("homebrew"),
        node: read("node"),
        npm: read("npm"),
    })
}

/// Persist hook — calls into IMPL-011's `merge_onboarding_state_internal` when
/// available, otherwise a no-op (graceful degradation per the IMPL-005 risk
/// mitigation). Once IMPL-011 lands, replace the TODO body with:
///
/// ```ignore
/// crate::commands::onboarding::state_api::merge_onboarding_state_internal(
///     app, db, partial,
/// )
/// ```
///
/// The merge helper handles both the SQL write and the
/// `onboarding:state-changed` event emission.
#[allow(unused_variables)]
async fn persist_system_deps(
    app: &AppHandle,
    db: &DbState,
    partial: serde_json::Value,
) -> Result<(), String> {
    merge_onboarding_state_internal(app, db, partial).await?;
    Ok(())
}

/// Read hook — returns the currently persisted `OnboardingState` as JSON.
/// Returns `None` when IMPL-011 has not yet provided the reader; in that case,
/// `detect_system_deps` degrades to always persisting (the stub persist is a
/// no-op so this is safe).
#[allow(unused_variables)]
async fn read_onboarding_state_for_detection(
    db: &DbState,
) -> Option<serde_json::Value> {
    read_onboarding_state_internal(db).await.ok()
}

// =============================================================================
// Public Tauri command
// =============================================================================

/// Detect Homebrew / Node (>= 22) / npm and auto-persist the result.
///
/// Sequence:
///   1. Run all three detectors in parallel via `tokio::join!`.
///   2. Read current persisted state.
///   3. If the detected `SystemDepsStatus` matches the stored one (ignoring
///      `last_checked`), SKIP the persist call so `onboarding:state-changed`
///      does not fire — prevents event storms during repeated rescans.
///   4. Otherwise, merge the new `system_deps` partial into state. The merge
///      helper (IMPL-011) emits `onboarding:state-changed` on successful write.
///
/// Returns the detected `SystemDepsStatus` regardless of persist behavior.
#[tauri::command]
pub async fn detect_system_deps(
    app: AppHandle,
    db: State<'_, DbState>,
) -> Result<SystemDepsStatus, String> {
    let (homebrew, node, npm) =
        tokio::join!(detect_homebrew(), detect_node(), detect_npm());

    let result = SystemDepsStatus { homebrew, node, npm };

    // Skip-write-if-unchanged: compare against stored shape (if IMPL-011 has
    // landed). When the reader returns None (IMPL-011 not yet available), we
    // fall through to persist; the stub persist is a no-op so no event fires.
    if let Some(state_json) = read_onboarding_state_for_detection(&db).await {
        if let Some(stored) = stored_system_deps(&state_json) {
            if deps_equal_ignoring_last_checked(&result, &stored) {
                return Ok(result);
            }
        }
    }

    let now = chrono::Utc::now().to_rfc3339();
    let partial = to_system_deps_partial_json(&result, &now);
    if let Err(e) = persist_system_deps(&app, &db, partial).await {
        // Persist failure should not block the UI — the detected result is
        // still useful. Log + continue.
        log::warn!("[onboarding] detect_system_deps persist failed: {}", e);
    }

    Ok(result)
}

// =============================================================================
// CLI Tool Detection (IMPL-006)
// =============================================================================
//
// Detects the four delegation CLIs (claude / codex / gemini / qwen) via:
//   1. `which <slug>`              — PATH resolution (reuses which_path helper)
//   2. `<slug> --version`          — version probe (reuses run_version helper)
//   3. Identity keyword match      — rejects name-collisions (shell aliases,
//                                    unrelated binaries on PATH)
//
// Auto-persists each CLI's status to OnboardingState.cli_status.{claude,...}
// with `last_checked = now()` and `last_check_source` derived from the
// `DetectionSource` argument (wizard / startup_rescan / manual_rescan).
//
// Install-hint metadata is baked into Rust constants (not stored in state)
// so docs-URL churn doesn't pollute the persisted blob.

/// Detection source — distinguishes which actor triggered the CLI status
/// check. IPC uses camelCase; storage uses snake_case. The Rust→storage
/// mapping happens in `cli_check_source_to_storage`.
///
/// TS values at IPC boundary: `'wizard' | 'startupRescan' | 'manualRescan'`.
/// Storage values (per state-schema.ts CLI_CHECK_SOURCES):
///                       `'wizard' | 'startup_rescan' | 'manual_rescan'`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DetectionSource {
    Wizard,
    StartupRescan,
    ManualRescan,
}

impl Default for DetectionSource {
    fn default() -> Self {
        Self::Wizard
    }
}

/// Map the camelCase IPC variant to the snake_case storage string.
/// Keep in sync with `CLI_CHECK_SOURCES` in `src/lib/onboarding/state-schema.ts`.
fn cli_check_source_to_storage(source: DetectionSource) -> &'static str {
    match source {
        DetectionSource::Wizard => "wizard",
        DetectionSource::StartupRescan => "startup_rescan",
        DetectionSource::ManualRescan => "manual_rescan",
    }
}

/// IPC DTO for one delegation CLI. Fields serialize as camelCase at the TS
/// boundary; `binaryPath` maps to storage `path` in `to_cli_status_partial_json`.
///
/// `install_docs_url` and `install_command_hint` are baked from Rust constants
/// and returned in every response but NEVER persisted (state contract — docs
/// URLs are UI chrome, not state).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DelegationCli {
    pub slug: String,
    pub installed: bool,
    pub version: Option<String>,
    pub binary_path: Option<String>,
    pub install_docs_url: String,
    pub install_command_hint: String,
}

/// Aggregated CLI tool status returned by `detect_cli_tools()`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliToolsStatus {
    pub claude: DelegationCli,
    pub codex: DelegationCli,
    pub gemini: DelegationCli,
    pub qwen: DelegationCli,
}

// -------- Install-hint / docs constants (not persisted) ----------------------

const CLAUDE_DOCS_URL: &str = "https://docs.anthropic.com/claude/docs/claude-code";
const CLAUDE_INSTALL_HINT: &str = "npm install -g @anthropic-ai/claude-code";

const CODEX_DOCS_URL: &str = "https://github.com/openai/codex";
#[cfg(target_os = "macos")]
const CODEX_INSTALL_HINT: &str = "brew install openai/tap/codex";
// Non-macOS: brew hint is macOS-specific per spike + cross-platform rule.
// Windows/Linux fall back to a docs-pointer hint until an install flow is added.
#[cfg(not(target_os = "macos"))]
const CODEX_INSTALL_HINT: &str = "See docs (install via your platform's package manager)";

const GEMINI_DOCS_URL: &str = "https://github.com/google-gemini/generative-ai-cli";
const GEMINI_INSTALL_HINT: &str = "npm install -g @google/generative-ai-cli";

const QWEN_DOCS_URL: &str = "https://github.com/QwenLM/qwen-agent";
// FIXME(IMPL-007): Plan §1.3 also mentions `npm install -g @qwen-code/qwen-cli`
// as an alternative. The spike did not confirm which is canonical. If Phase 5
// install task discovers the npm variant is correct, update this constant.
const QWEN_INSTALL_HINT: &str = "pip install qwen-agent";

// -------- Per-CLI detection helper -------------------------------------------

/// Detect a single CLI by slug. Applies the identity-keyword match to reject
/// shell aliases / unrelated binaries that happen to share the slug.
///
/// Returns `DelegationCli { installed, version, binary_path, ... }` in all
/// cases. The `install_docs_url` / `install_command_hint` fields are always
/// populated (from the caller-supplied const strings) so the UI can show
/// install CTAs without a second round-trip.
///
/// Identity match is case-insensitive. At least one keyword must appear in
/// the `<slug> --version` output for `installed = true`. An empty keyword
/// slice disables the identity check (not used by this module).
async fn detect_one_cli(
    slug: &str,
    identity_keywords: &[&str],
    docs_url: &str,
    install_hint: &str,
) -> DelegationCli {
    let base = |installed: bool, version: Option<String>, binary_path: Option<String>| DelegationCli {
        slug: slug.to_string(),
        installed,
        version,
        binary_path,
        install_docs_url: docs_url.to_string(),
        install_command_hint: install_hint.to_string(),
    };

    // Step 1: which <slug>.
    let Some(path) = which_path(slug).await else {
        return base(false, None, None);
    };

    // Step 2: <slug> --version.
    let Some(raw) = run_version(&path, &["--version"]).await else {
        // Binary exists but --version failed: keep path for UI, mark missing.
        return base(false, None, Some(path));
    };

    // Step 3: identity keyword match (case-insensitive).
    let haystack = raw.to_lowercase();
    let identity_ok = identity_keywords.is_empty()
        || identity_keywords
            .iter()
            .any(|kw| haystack.contains(&kw.to_lowercase()));

    if !identity_ok {
        // Looks like a name-collision (shell alias, unrelated binary). Report
        // the path so the UI can show "detected but not the real CLI" if
        // desired, but flag as not installed.
        return base(false, None, Some(path));
    }

    // Step 4: parse version. Prefer first semver-shaped substring; fall back
    // to the first non-empty trimmed line. Multi-line banners (e.g., claude
    // prints a marketing header) are handled by the regex match.
    let version = parse_cli_version(&raw);

    base(true, version, Some(path))
}

/// Parse a CLI version string from `<slug> --version` output.
/// Looks for the first semver-shaped substring (`\d+\.\d+\.\d+` with optional
/// suffix) to handle multi-line banners. Falls back to the first non-empty
/// trimmed line if no semver is found.
fn parse_cli_version(raw: &str) -> Option<String> {
    // Scan char-by-char for the first `<digit>.<digit>.<digit>` pattern.
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            // Read integer.
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i >= bytes.len() || bytes[i] != b'.' {
                continue;
            }
            let mid1 = i + 1;
            let mut j = mid1;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j == mid1 || j >= bytes.len() || bytes[j] != b'.' {
                i = j;
                continue;
            }
            let mid2 = j + 1;
            let mut k = mid2;
            while k < bytes.len() && bytes[k].is_ascii_digit() {
                k += 1;
            }
            if k == mid2 {
                i = k;
                continue;
            }
            // Extend into an optional pre-release / build suffix
            // (e.g., `0.121.0-beta.1` or `1.2.3+abc`).
            let mut end = k;
            while end < bytes.len() {
                let c = bytes[end];
                if c.is_ascii_alphanumeric() || c == b'.' || c == b'-' || c == b'+' {
                    end += 1;
                } else {
                    break;
                }
            }
            return Some(raw[start..end].to_string());
        }
        i += 1;
    }

    // Fallback: first non-empty trimmed line.
    raw.lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .map(|l| l.to_string())
}

// -------- Auto-persist bridge for CLI status ---------------------------------

/// Build the snake_case JSON partial for the `cli_status` field on
/// `OnboardingState`. Each entry carries `last_checked = now` and
/// `last_check_source = <storage variant>`.
///
/// Storage shape (per `crate::onboarding::state::CliStatusMap`):
/// ```json
/// {
///   "cli_status": {
///     "claude": { "installed": bool, "version": str|null, "path": str|null,
///                 "last_checked": str, "last_check_source": str },
///     "codex":  { ... }, "gemini": { ... }, "qwen": { ... }
///   }
/// }
/// ```
fn to_cli_status_partial_json(
    cli: &CliToolsStatus,
    now_rfc3339: &str,
    last_check_source: &str,
) -> serde_json::Value {
    serde_json::json!({
        "cli_status": {
            "claude": cli_entry_json(&cli.claude, now_rfc3339, last_check_source),
            "codex":  cli_entry_json(&cli.codex,  now_rfc3339, last_check_source),
            "gemini": cli_entry_json(&cli.gemini, now_rfc3339, last_check_source),
            "qwen":   cli_entry_json(&cli.qwen,   now_rfc3339, last_check_source),
        }
    })
}

fn cli_entry_json(
    d: &DelegationCli,
    last_checked: &str,
    last_check_source: &str,
) -> serde_json::Value {
    serde_json::json!({
        "installed": d.installed,
        "version": d.version,
        "path": d.binary_path,
        "last_checked": last_checked,
        "last_check_source": last_check_source,
    })
}

/// Structural equality of two CLI-status payloads ignoring install hint /
/// docs url fields (they are constants, they never change between runs) and
/// ignoring last_checked (storage-only). Because `DelegationCli::PartialEq`
/// already compares every field, and the constants don't change, a direct
/// `==` comparison is last-checked-agnostic — this wrapper exists for
/// symmetry with `deps_equal_ignoring_last_checked` and future-proofing.
fn cli_tools_equal_ignoring_last_checked(a: &CliToolsStatus, b: &CliToolsStatus) -> bool {
    a == b
}

/// Extract the stored CLI status from a persisted `OnboardingState` JSON.
/// Returns `None` if the shape is missing / malformed (caller treats as
/// "no prior state" and always persists).
fn stored_cli_tools(state_json: &serde_json::Value) -> Option<CliToolsStatus> {
    let cli = state_json.get("cli_status")?;
    let read = |slug: &str, docs: &str, hint: &str| -> DelegationCli {
        let entry = cli.get(slug);
        let installed = entry
            .and_then(|e| e.get("installed"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let version = entry
            .and_then(|e| e.get("version"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let binary_path = entry
            .and_then(|e| e.get("path"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        DelegationCli {
            slug: slug.to_string(),
            installed,
            version,
            binary_path,
            install_docs_url: docs.to_string(),
            install_command_hint: hint.to_string(),
        }
    };
    Some(CliToolsStatus {
        claude: read("claude", CLAUDE_DOCS_URL, CLAUDE_INSTALL_HINT),
        codex: read("codex", CODEX_DOCS_URL, CODEX_INSTALL_HINT),
        gemini: read("gemini", GEMINI_DOCS_URL, GEMINI_INSTALL_HINT),
        qwen: read("qwen", QWEN_DOCS_URL, QWEN_INSTALL_HINT),
    })
}

/// Persist hook for CLI status — stub until IMPL-011 lands. Same graceful
/// degradation pattern as `persist_system_deps`.
#[allow(unused_variables)]
async fn persist_cli_tools(
    app: &AppHandle,
    db: &DbState,
    partial: serde_json::Value,
) -> Result<(), String> {
    merge_onboarding_state_internal(app, db, partial).await?;
    Ok(())
}

// -------- Public Tauri command -----------------------------------------------

/// Detect the four delegation CLIs (claude / codex / gemini / qwen) in
/// parallel and auto-persist the result.
///
/// Sequence:
///   1. Run all four detectors in parallel via `tokio::join!`.
///   2. Read current persisted state.
///   3. If the detected `CliToolsStatus` matches the stored one (ignoring
///      `last_checked`), SKIP the persist call — prevents event storms
///      during repeated rescans triggered by the startup rescanner or
///      Settings Re-scan button.
///   4. Otherwise, merge the new `cli_status` partial into state (with
///      `last_check_source` = snake_case mapping of `source`). The merge
///      helper (IMPL-011) emits `onboarding:state-changed` on successful
///      write.
///
/// Returns the detected `CliToolsStatus` regardless of persist behavior.
#[tauri::command]
pub async fn detect_cli_tools(
    app: AppHandle,
    db: State<'_, DbState>,
    source: Option<DetectionSource>,
) -> Result<CliToolsStatus, String> {
    let source = source.unwrap_or_default();

    let (claude, codex, gemini, qwen) = tokio::join!(
        detect_one_cli(
            "claude",
            &["Claude Code", "anthropic"],
            CLAUDE_DOCS_URL,
            CLAUDE_INSTALL_HINT,
        ),
        detect_one_cli(
            "codex",
            &["codex-cli", "OpenAI Codex"],
            CODEX_DOCS_URL,
            CODEX_INSTALL_HINT,
        ),
        detect_one_cli(
            "gemini",
            &["gemini", "Google"],
            GEMINI_DOCS_URL,
            GEMINI_INSTALL_HINT,
        ),
        detect_one_cli(
            "qwen",
            &["qwen"],
            QWEN_DOCS_URL,
            QWEN_INSTALL_HINT,
        ),
    );

    let result = CliToolsStatus { claude, codex, gemini, qwen };

    // Skip-write-if-unchanged (same pattern as detect_system_deps).
    if let Some(state_json) = read_onboarding_state_for_detection(&db).await {
        if let Some(stored) = stored_cli_tools(&state_json) {
            if cli_tools_equal_ignoring_last_checked(&result, &stored) {
                return Ok(result);
            }
        }
    }

    let now = chrono::Utc::now().to_rfc3339();
    let storage_source = cli_check_source_to_storage(source);
    let partial = to_cli_status_partial_json(&result, &now, storage_source);

    if let Err(e) = persist_cli_tools(&app, &db, partial).await {
        log::warn!("[onboarding] detect_cli_tools persist failed: {}", e);
    }

    Ok(result)
}

// =============================================================================
// IMPL-007: PTY-backed Install Orchestration
// =============================================================================
//
// Thin wrapper around the existing `commands::pty` surface (`pty_spawn` /
// `pty_kill`). The frontend `InstallRunner` (Phase 5 IMPL-021) subscribes to
// the existing `pty:data` + `pty:exit` events filtered by the returned id —
// no new event types are introduced.
//
// ## Why we REUSE pty.rs instead of adding a PTY layer
//
// Per the IMPL-004 architecture spike:
// `portable-pty` is already production-proven (terminal panel, cron shells)
// and bundled in every release. Adding `node-pty` in the sidecar would
//   (a) require native builds in CI per-platform,
//   (b) duplicate the spawn-environment handling in `pty.rs` (which does not
//       sanitize the environment: `CommandBuilder::new` seeds the full Rust
//       process env and the `SENSITIVE_VARS` loop removes nothing; see
//       docs/architecture/child-process-environment.md, "PTY terminal"),
//   (c) fork shutdown ownership across Rust and Node.
// This module makes NO changes to `pty.rs`.
//
// ## Why `/bin/bash -lc <cmd>`
//
// Login shell (`-l`) sources `/etc/profile` + `~/.zprofile` where the
// Homebrew installer writes `eval $(brew shellenv)`. Tauri apps launched
// from Finder do NOT inherit a shell-sourced PATH, so `brew` / `brew-linked
// node` / etc. would be unreachable without the login-shell fallback. Same
// rationale as IMPL-003 `detect_homebrew()`'s login-shell probe.
//
// ## Production DMG capability gate
//
// Dev mode works without `shell:allow-execute` in capabilities; the
// packaged DMG silently fails. Per IMPL-001 PTY-sandbox spike §6 and
// Amendment 01, `shell:allow-execute` is present in
// `src-tauri/capabilities/default.json` (line 276) — verified by
// pre_analysis. No capability edits needed for this task; the existing
// unscoped `"shell:allow-execute"` entry already covers `/bin/bash -lc`
// with arbitrary args.

/// Install step — one of the 7 canonical wizard install actions.
///
/// The TS IPC boundary sees lowercase variants (`'homebrew' | 'node' | ...`)
/// via `#[serde(rename_all = "camelCase")]`. Since every variant is a single
/// word, camelCase collapses to lowercase.
///
/// Command strings for each variant are baked into Rust via
/// `install_command_for()` — NEVER build them on the frontend. This
/// prevents shell-injection from a compromised WebView and keeps the
/// canonical install table auditable in one place.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallStep {
    /// Homebrew package manager (macOS). Uses the official installer script.
    Homebrew,
    /// Node.js via Homebrew (`node@22`). Requires Homebrew installed first.
    Node,
    /// npm verify-only — npm ships with Node, so this just runs `npm --version`.
    /// The step exits non-zero if npm is missing (rare — some brew formulas
    /// separate them).
    Npm,
    /// Anthropic Claude Code CLI via npm.
    Claude,
    /// OpenAI Codex CLI via Homebrew tap.
    Codex,
    /// Google Gemini CLI via npm.
    Gemini,
    /// Alibaba Qwen agent via pip. Requires python + pip on PATH (out of
    /// scope for this task; Phase 5 install engine may add a pre-step).
    Qwen,
}

/// Resolve an install step to its canonical bash command string.
///
/// Command strings mirror plan §1.3 exactly. Any change here must be
/// reflected in the snapshot test `install_command_for_matches_plan_table`.
///
/// The returned string is passed as the argument to `/bin/bash -lc <cmd>`,
/// so `cmd` must be valid bash — including any nested quoting (e.g., the
/// Homebrew installer's `$(curl ...)` command substitution).
pub fn install_command_for(step: InstallStep) -> &'static str {
    match step {
        // Official Homebrew installer. Nested `/bin/bash -c ...` under our
        // outer `/bin/bash -lc ...` is intentional — the installer expects
        // to run under a non-login bash.
        InstallStep::Homebrew => {
            "/bin/bash -c \"$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\""
        }
        // node@22 is the minimum version gate per IMPL-005 `NODE_MIN_MAJOR`.
        // `brew link --overwrite` handles the case where a different node
        // version is already linked.
        InstallStep::Node => "brew install node@22 && brew link --overwrite node@22",
        // Verify-only. Exits non-zero if npm is missing. UI shows the
        // install hint in that case.
        InstallStep::Npm => "npm --version",
        InstallStep::Claude => "npm install -g @anthropic-ai/claude-code",
        InstallStep::Codex => "brew install openai/tap/codex",
        InstallStep::Gemini => "npm install -g @google/generative-ai-cli",
        // FIXME mirror `QWEN_INSTALL_HINT` — Plan §1.3 also mentions
        // `npm install -g @qwen-code/qwen-cli` as an alternative. Keep in
        // sync when Phase 5 confirms canonical.
        InstallStep::Qwen => "pip install qwen-agent",
    }
}

/// Resolve the cwd used for install PTYs — user's HOME directory.
///
/// Cross-platform: `dirs::home_dir()` returns `%USERPROFILE%` on Windows
/// and `$HOME` on macOS/Linux. Falls back to `/` if HOME is somehow
/// unresolvable (extremely unlikely on a logged-in desktop) — the PTY
/// spawn will still succeed but may fail the underlying install step.
fn install_pty_cwd() -> String {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| {
            // Windows fallback: `\` is the root on Windows but string "/"
            // is accepted by portable-pty on both platforms.
            #[cfg(target_os = "windows")]
            {
                "C:\\".to_string()
            }
            #[cfg(not(target_os = "windows"))]
            {
                "/".to_string()
            }
        })
}

/// Spawn a PTY that runs the canonical install command for `step`.
///
/// Returns the PTY id emitted by `pty_spawn`. The frontend must subscribe
/// to the existing `pty:data` + `pty:exit` Tauri events and filter by
/// this id — events are broadcast globally across all PTY sessions.
///
/// Delegates to `commands::pty::pty_spawn` with `/bin/bash -lc <cmd>`.
/// The child inherits the Rust process environment (portable-pty
/// `CommandBuilder::new` seeds it); `pty_spawn` removes no variable. See
/// docs/architecture/child-process-environment.md (PTY terminal).
///
/// ## Event stream contract (reuses existing pty events)
///
/// ```text
/// let id = await invoke('spawn_install_pty', { step: 'claude', cols: 80, rows: 24 });
/// listen('pty:data', e => if (e.payload.id === id) appendLog(e.payload.data));
/// listen('pty:exit', e => if (e.payload.id === id) finalize(e.payload.exitCode));
/// ```
///
/// ## Cancellation
///
/// Call `cancel_install_pty(id)` to kill the child. Idempotent — if the
/// process already exited naturally, this is a no-op.
#[tauri::command]
pub fn spawn_install_pty(
    app: AppHandle,
    state: State<'_, crate::commands::pty::PtyState>,
    step: InstallStep,
    cols: u16,
    rows: u16,
) -> Result<u32, String> {
    let cmd = install_command_for(step);
    let cwd = install_pty_cwd();

    // Delegate to the existing pty_spawn — identical lifecycle, events
    // and 10-session concurrency cap.
    crate::commands::pty::pty_spawn(
        app,
        state,
        "/bin/bash".to_string(),
        vec!["-lc".to_string(), cmd.to_string()],
        cwd,
        cols,
        rows,
    )
}

/// Cancel a running install PTY. Idempotent per `pty_kill` semantics —
/// returns `Ok(())` even if the session has already been cleaned up (process
/// exited naturally, session removed by the reader thread, etc.).
///
/// This is a thin delegate to `commands::pty::pty_kill`. It exists as a
/// named wrapper for (a) API discoverability on the install surface and
/// (b) symmetry with `spawn_install_pty` in the TS IPC layer.
#[tauri::command]
pub fn cancel_install_pty(
    state: State<'_, crate::commands::pty::PtyState>,
    pty_id: u32,
) -> Result<(), String> {
    crate::commands::pty::pty_kill(state, pty_id)
}

// =============================================================================
// Pack Install (IMPL-008)
// =============================================================================
//
// `install_agent_pack(target)` + `install_skill_pack(target)` are thin
// Rust wrappers that spawn the Node.js sidecar scripts under
// `src-tauri/sidecar/onboarding/{agent,skill}-pack-installer.mjs`, capture
// stdout as `InstallReport` JSON, and return it to the frontend.
//
// The sidecar does the heavy lifting (glob, recursive copy, mtime-skip
// predicate) because Node has better ergonomics for filesystem walking
// than Rust, and it shares the path-resolution + env-var conventions
// already established by the rest of the sidecar.
//
// mtime-skip (Amendment 01 fix #6): if a destination file is newer than
// Orion's source file, the user edited it — we preserve it and add a
// `SKIPPED:<path>` sentinel to `report.errors` so the UI can surface
// "N files preserved because you edited them".
//
// Namespace isolation: Claude agents/skills land under `~/.claude/{agents,skills}/orion/`
// (not `~/.claude/agents/<file>.md`) so Orion's pack can coexist with
// user-authored agents and be uninstalled cleanly.

/// Delegation CLI target for pack installation.
///
/// - `Claude` → copies pack files into `~/.claude/{agents,skills}/orion/`.
/// - `Codex`  → converts agent `.md` → `.toml` via Task 6.2 (currently
///   stubbed with an `ERROR:` sentinel); skills copy verbatim into
///   `~/.codex/skills/<slug>/`.
/// - `Gemini` / `Qwen` → no-op. These CLIs consume a context file
///   (`GEMINI.md` / `QWEN.md`) generated by `generate_cli_context_file`
///   (IMPL-009), not pack directories.
///
/// IPC serialization is lowercase-camelCase (all variants are single
/// words, so effectively lowercase).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CliTarget {
    Claude,
    Codex,
    Gemini,
    Qwen,
}

impl CliTarget {
    /// Lowercase slug used as the `--target` value to the sidecar script.
    /// Must match the set validated by the Node installer (`VALID_TARGETS`).
    fn slug(self) -> &'static str {
        match self {
            CliTarget::Claude => "claude",
            CliTarget::Codex => "codex",
            CliTarget::Gemini => "gemini",
            CliTarget::Qwen => "qwen",
        }
    }
}

/// Result of an `install_agent_pack` or `install_skill_pack` invocation.
///
/// - `target`      — echoed back for UI correlation (which pack was installed).
/// - `count`       — number of files actually copied this run.
/// - `skipped`     — number of files preserved because the user edited
///                   them (destination mtime > source mtime).
/// - `destination` — human-readable install root (e.g.,
///                   `~/.claude/agents/orion/`). For Gemini/Qwen, a
///                   placeholder string `"(not applicable — uses context file)"`.
/// - `errors`      — mixed list of real errors AND `SKIPPED:<path>`
///                   sentinels. The UI distinguishes them by the
///                   `SKIPPED:` prefix: anything else is a hard failure.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InstallReport {
    pub target: String,
    pub count: u32,
    pub skipped: u32,
    pub destination: String,
    pub errors: Vec<String>,
}

/// Spawn a pack-installer sidecar script and parse its stdout as
/// `InstallReport`. Shared body of `install_agent_pack` + `install_skill_pack`.
///
/// On non-zero exit, the process stderr is returned as an `Err(String)`.
/// Note that a successful run can still include `ERROR:` entries in
/// `report.errors` (e.g., Codex stub) — those are NOT hard failures;
/// they indicate "this target is partially unsupported right now".
async fn spawn_pack_installer(
    script_basename: &str,
    target: CliTarget,
) -> Result<InstallReport, String> {
    let node_bin = crate::sidecar::resolve_node_binary()
        .map_err(|e| format!("Node.js not available: {}", e))?;
    let project_root = crate::sidecar::config::resolve_project_root()?;
    let script_path = crate::sidecar::config::resolve_sidecar_file(
        &project_root,
        Path::new("onboarding").join(script_basename).as_path(),
    )?;

    let output = Command::new(&node_bin)
        .arg(&script_path)
        .arg("--target")
        .arg(target.slug())
        .output()
        .await
        .map_err(|e| format!("Failed to spawn pack installer: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!(
            "Pack installer exited with status {}: {}",
            output.status, stderr
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stdout_trimmed = stdout.trim();
    serde_json::from_str::<InstallReport>(stdout_trimmed).map_err(|e| {
        format!(
            "Failed to parse InstallReport JSON: {} (stdout: {:?})",
            e, stdout_trimmed
        )
    })
}

/// Install Orion's agent pack for the given CLI target.
///
/// Behavior per target:
/// - `claude`: copy `prompts/agents/**/*.md` → `~/.claude/agents/orion/`
///   (mtime-skip preserves user edits).
/// - `codex`: STUB — returns a report with an `ERROR:` sentinel (Task 6.2
///   blocks the MD→TOML converter). UI should surface this as "pending update".
/// - `gemini` / `qwen`: no-op (returns `count=0`); these CLIs use context
///   files (see `generate_cli_context_file`, IMPL-009).
///
/// See `src-tauri/sidecar/onboarding/agent-pack-installer.mjs` for the
/// per-target copy logic.
#[tauri::command]
pub async fn install_agent_pack(target: CliTarget) -> Result<InstallReport, String> {
    spawn_pack_installer("agent-pack-installer.mjs", target).await
}

/// Install Orion's skill pack for the given CLI target.
///
/// Behavior per target:
/// - `claude`: recursively copy each `prompts/skills/<slug>/` →
///   `~/.claude/skills/orion/<slug>/` (mtime-skip per-file).
/// - `codex`: recursively copy each `prompts/skills/<slug>/` →
///   `~/.codex/skills/<slug>/` (Codex skill format IS Claude skill
///   format per IMPL-002 spike — verbatim copy).
/// - `gemini` / `qwen`: no-op.
///
/// See `src-tauri/sidecar/onboarding/skill-pack-installer.mjs`.
#[tauri::command]
pub async fn install_skill_pack(target: CliTarget) -> Result<InstallReport, String> {
    spawn_pack_installer("skill-pack-installer.mjs", target).await
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dep_status_serializes_camel_case() {
        let s = DepStatus {
            installed: true,
            version: Some("22.1.0".to_string()),
            path: Some("/usr/local/bin/node".to_string()),
        };
        let v = serde_json::to_value(&s).unwrap();
        let obj = v.as_object().unwrap();
        assert!(obj.contains_key("installed"));
        assert!(obj.contains_key("version"));
        assert!(obj.contains_key("path"));
        // Sanity: no snake_case leak.
        assert!(!obj.contains_key("is_installed"));
    }

    #[test]
    fn system_deps_status_serializes_camel_case() {
        let s = SystemDepsStatus {
            homebrew: DepStatus::not_installed(),
            node: DepStatus::not_installed(),
            npm: DepStatus::not_installed(),
        };
        let v = serde_json::to_value(&s).unwrap();
        let obj = v.as_object().unwrap();
        assert!(obj.contains_key("homebrew"));
        assert!(obj.contains_key("node"));
        assert!(obj.contains_key("npm"));
    }

    #[test]
    fn dep_status_not_installed_default_shape() {
        let s = DepStatus::not_installed();
        assert!(!s.installed);
        assert!(s.version.is_none());
        assert!(s.path.is_none());
    }

    #[test]
    fn parse_brew_version_extracts_semver() {
        let raw = "Homebrew 4.5.0\nHomebrew/homebrew-core (git revision abc; last commit 2026-04-18)".to_string();
        assert_eq!(parse_brew_version(raw), Some("4.5.0".to_string()));
    }

    #[test]
    fn parse_brew_version_handles_empty() {
        assert_eq!(parse_brew_version(String::new()), None);
        assert_eq!(parse_brew_version("not-homebrew".to_string()), None);
    }

    #[test]
    fn node_version_gate_rejects_18() {
        // Simulates the parsed semver decision without spawning a subprocess.
        let v = semver::Version::parse("18.20.0").unwrap();
        assert!(v.major < NODE_MIN_MAJOR, "Node 18 must fail the gate");
    }

    #[test]
    fn node_version_gate_rejects_20() {
        let v = semver::Version::parse("20.11.1").unwrap();
        assert!(v.major < NODE_MIN_MAJOR, "Node 20 must fail the gate");
    }

    #[test]
    fn node_version_gate_accepts_22() {
        let v = semver::Version::parse("22.1.0").unwrap();
        assert!(v.major >= NODE_MIN_MAJOR, "Node 22 must pass the gate");
    }

    #[test]
    fn node_version_gate_accepts_future_majors() {
        let v = semver::Version::parse("24.0.0").unwrap();
        assert!(v.major >= NODE_MIN_MAJOR, "Node 24+ must pass the gate");
    }

    #[test]
    fn node_version_parse_rejects_garbage() {
        // Nvm aliases, custom builds, corrupted output — all must fail to parse
        // and be reported as `installed: false` by `detect_node()`.
        assert!(semver::Version::parse("alias").is_err());
        assert!(semver::Version::parse("").is_err());
        assert!(semver::Version::parse("v22.1.0").is_err()); // caller must strip 'v'
    }

    #[test]
    fn to_partial_json_has_snake_case_shape() {
        let deps = SystemDepsStatus {
            homebrew: DepStatus {
                installed: true,
                version: Some("4.5.0".to_string()),
                path: Some("/opt/homebrew/bin/brew".to_string()),
            },
            node: DepStatus {
                installed: true,
                version: Some("22.1.0".to_string()),
                path: Some("/usr/local/bin/node".to_string()),
            },
            npm: DepStatus::not_installed(),
        };
        let partial = to_system_deps_partial_json(&deps, "2026-04-19T00:00:00Z");
        let sd = partial.get("system_deps").unwrap().as_object().unwrap();
        assert!(sd.contains_key("homebrew"));
        assert!(sd.contains_key("node"));
        assert!(sd.contains_key("npm"));
        let brew = sd.get("homebrew").unwrap().as_object().unwrap();
        // Storage shape: snake_case field names.
        assert!(brew.contains_key("installed"));
        assert!(brew.contains_key("version"));
        assert!(brew.contains_key("path"));
        assert!(brew.contains_key("last_checked"));
        assert_eq!(brew.get("installed").unwrap().as_bool(), Some(true));
        assert_eq!(
            brew.get("last_checked").unwrap().as_str(),
            Some("2026-04-19T00:00:00Z")
        );
    }

    #[test]
    fn stored_system_deps_roundtrips_default_state() {
        // A fresh OnboardingState default should yield all-not-installed deps.
        let default_state = crate::onboarding::state::OnboardingState::default();
        let v = serde_json::to_value(&default_state).unwrap();
        let parsed = stored_system_deps(&v).expect("default state has system_deps");
        assert!(!parsed.homebrew.installed);
        assert!(!parsed.node.installed);
        assert!(!parsed.npm.installed);
        assert!(parsed.homebrew.version.is_none());
        assert!(parsed.homebrew.path.is_none());
    }

    #[test]
    fn stored_system_deps_returns_none_on_missing_field() {
        let v = serde_json::json!({"other": "thing"});
        assert!(stored_system_deps(&v).is_none());
    }

    #[test]
    fn deps_equal_ignores_identity_is_reflexive() {
        let a = SystemDepsStatus {
            homebrew: DepStatus::not_installed(),
            node: DepStatus::not_installed(),
            npm: DepStatus::not_installed(),
        };
        let b = a.clone();
        assert!(deps_equal_ignoring_last_checked(&a, &b));
    }

    #[test]
    fn deps_equal_detects_installed_flag_change() {
        let a = SystemDepsStatus {
            homebrew: DepStatus::not_installed(),
            node: DepStatus::not_installed(),
            npm: DepStatus::not_installed(),
        };
        let mut b = a.clone();
        b.node.installed = true;
        assert!(!deps_equal_ignoring_last_checked(&a, &b));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn detect_homebrew_live_probe_is_boolean() {
        // Smoke: on macOS the detector must return DepStatus without panicking.
        // We don't assert installed/not-installed because CI may or may not
        // have brew. We only assert shape invariants.
        let s = detect_homebrew().await;
        if s.installed {
            assert!(s.path.is_some(), "installed implies path populated");
        } else {
            // not_installed returns None for path; after fallback, path may
            // still be None. No assertion.
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[tokio::test]
    async fn detect_homebrew_non_macos_returns_not_installed() {
        let s = detect_homebrew().await;
        assert!(!s.installed);
        assert!(s.version.is_none());
        assert!(s.path.is_none());
    }

    // =========================================================================
    // IMPL-006: CLI Tool Detection Tests
    // =========================================================================

    #[test]
    fn detection_source_serializes_camel_case() {
        assert_eq!(
            serde_json::to_value(DetectionSource::Wizard).unwrap(),
            serde_json::json!("wizard")
        );
        assert_eq!(
            serde_json::to_value(DetectionSource::StartupRescan).unwrap(),
            serde_json::json!("startupRescan")
        );
        assert_eq!(
            serde_json::to_value(DetectionSource::ManualRescan).unwrap(),
            serde_json::json!("manualRescan")
        );
    }

    #[test]
    fn cli_check_source_to_storage_maps_snake_case() {
        assert_eq!(cli_check_source_to_storage(DetectionSource::Wizard), "wizard");
        assert_eq!(
            cli_check_source_to_storage(DetectionSource::StartupRescan),
            "startup_rescan"
        );
        assert_eq!(
            cli_check_source_to_storage(DetectionSource::ManualRescan),
            "manual_rescan"
        );
    }

    #[test]
    fn delegation_cli_serializes_camel_case() {
        let c = DelegationCli {
            slug: "claude".to_string(),
            installed: true,
            version: Some("2.1.76".to_string()),
            binary_path: Some("/usr/local/bin/claude".to_string()),
            install_docs_url: CLAUDE_DOCS_URL.to_string(),
            install_command_hint: CLAUDE_INSTALL_HINT.to_string(),
        };
        let v = serde_json::to_value(&c).unwrap();
        let obj = v.as_object().unwrap();
        assert!(obj.contains_key("slug"));
        assert!(obj.contains_key("installed"));
        assert!(obj.contains_key("version"));
        assert!(obj.contains_key("binaryPath"));
        assert!(obj.contains_key("installDocsUrl"));
        assert!(obj.contains_key("installCommandHint"));
        // No snake_case leak.
        assert!(!obj.contains_key("binary_path"));
        assert!(!obj.contains_key("install_docs_url"));
    }

    #[test]
    fn cli_tools_status_has_four_cli_keys() {
        let make = |slug: &str| DelegationCli {
            slug: slug.to_string(),
            installed: false,
            version: None,
            binary_path: None,
            install_docs_url: String::new(),
            install_command_hint: String::new(),
        };
        let s = CliToolsStatus {
            claude: make("claude"),
            codex: make("codex"),
            gemini: make("gemini"),
            qwen: make("qwen"),
        };
        let v = serde_json::to_value(&s).unwrap();
        let obj = v.as_object().unwrap();
        assert!(obj.contains_key("claude"));
        assert!(obj.contains_key("codex"));
        assert!(obj.contains_key("gemini"));
        assert!(obj.contains_key("qwen"));
    }

    #[test]
    fn parse_cli_version_extracts_semver_from_claude_banner() {
        // Claude prints a marketing banner then the version.
        let raw = "Claude Code (Anthropic)\nclaude 2.1.76\nBuilt 2026-04";
        assert_eq!(parse_cli_version(raw), Some("2.1.76".to_string()));
    }

    #[test]
    fn parse_cli_version_extracts_codex_cli() {
        // Codex: `codex-cli 0.121.0` (observed by IMPL-002 spike).
        let raw = "codex-cli 0.121.0";
        assert_eq!(parse_cli_version(raw), Some("0.121.0".to_string()));
    }

    #[test]
    fn parse_cli_version_extracts_prerelease() {
        let raw = "tool 1.2.3-beta.1+abc";
        assert_eq!(parse_cli_version(raw), Some("1.2.3-beta.1+abc".to_string()));
    }

    #[test]
    fn parse_cli_version_fallback_to_first_line() {
        // No semver → first non-empty line.
        let raw = "\n\nsome-tool\nother";
        assert_eq!(parse_cli_version(raw), Some("some-tool".to_string()));
    }

    #[test]
    fn parse_cli_version_handles_empty() {
        assert_eq!(parse_cli_version(""), None);
        assert_eq!(parse_cli_version("   \n  "), None);
    }

    #[test]
    fn parse_cli_version_rejects_partial_semver() {
        // Not a full x.y.z — falls back to first line.
        let raw = "v1.2";
        assert_eq!(parse_cli_version(raw), Some("v1.2".to_string()));
    }

    #[test]
    fn to_cli_status_partial_has_snake_case_shape() {
        let cli = CliToolsStatus {
            claude: DelegationCli {
                slug: "claude".to_string(),
                installed: true,
                version: Some("2.1.76".to_string()),
                binary_path: Some("/usr/local/bin/claude".to_string()),
                install_docs_url: CLAUDE_DOCS_URL.to_string(),
                install_command_hint: CLAUDE_INSTALL_HINT.to_string(),
            },
            codex: DelegationCli {
                slug: "codex".to_string(),
                installed: false,
                version: None,
                binary_path: None,
                install_docs_url: CODEX_DOCS_URL.to_string(),
                install_command_hint: CODEX_INSTALL_HINT.to_string(),
            },
            gemini: DelegationCli {
                slug: "gemini".to_string(),
                installed: false,
                version: None,
                binary_path: None,
                install_docs_url: GEMINI_DOCS_URL.to_string(),
                install_command_hint: GEMINI_INSTALL_HINT.to_string(),
            },
            qwen: DelegationCli {
                slug: "qwen".to_string(),
                installed: false,
                version: None,
                binary_path: None,
                install_docs_url: QWEN_DOCS_URL.to_string(),
                install_command_hint: QWEN_INSTALL_HINT.to_string(),
            },
        };
        let partial = to_cli_status_partial_json(&cli, "2026-04-19T00:00:00Z", "wizard");
        let cs = partial.get("cli_status").unwrap().as_object().unwrap();
        assert!(cs.contains_key("claude"));
        assert!(cs.contains_key("codex"));
        assert!(cs.contains_key("gemini"));
        assert!(cs.contains_key("qwen"));
        let claude = cs.get("claude").unwrap().as_object().unwrap();
        // Storage shape: snake_case + `path` (not `binary_path` or `binaryPath`).
        assert!(claude.contains_key("installed"));
        assert!(claude.contains_key("version"));
        assert!(claude.contains_key("path"));
        assert!(claude.contains_key("last_checked"));
        assert!(claude.contains_key("last_check_source"));
        // Install-hint/docs NOT persisted (they're runtime constants).
        assert!(!claude.contains_key("install_docs_url"));
        assert!(!claude.contains_key("install_command_hint"));
        assert_eq!(claude.get("installed").unwrap().as_bool(), Some(true));
        assert_eq!(
            claude.get("path").unwrap().as_str(),
            Some("/usr/local/bin/claude")
        );
        assert_eq!(
            claude.get("last_checked").unwrap().as_str(),
            Some("2026-04-19T00:00:00Z")
        );
        assert_eq!(
            claude.get("last_check_source").unwrap().as_str(),
            Some("wizard")
        );
    }

    #[test]
    fn to_cli_status_partial_applies_each_source() {
        let cli = CliToolsStatus {
            claude: DelegationCli {
                slug: "claude".to_string(),
                installed: false,
                version: None,
                binary_path: None,
                install_docs_url: String::new(),
                install_command_hint: String::new(),
            },
            codex: DelegationCli {
                slug: "codex".to_string(),
                installed: false,
                version: None,
                binary_path: None,
                install_docs_url: String::new(),
                install_command_hint: String::new(),
            },
            gemini: DelegationCli {
                slug: "gemini".to_string(),
                installed: false,
                version: None,
                binary_path: None,
                install_docs_url: String::new(),
                install_command_hint: String::new(),
            },
            qwen: DelegationCli {
                slug: "qwen".to_string(),
                installed: false,
                version: None,
                binary_path: None,
                install_docs_url: String::new(),
                install_command_hint: String::new(),
            },
        };
        for (source, expected) in [
            (DetectionSource::Wizard, "wizard"),
            (DetectionSource::StartupRescan, "startup_rescan"),
            (DetectionSource::ManualRescan, "manual_rescan"),
        ] {
            let storage = cli_check_source_to_storage(source);
            let partial = to_cli_status_partial_json(&cli, "2026-04-19T00:00:00Z", storage);
            let gemini = partial
                .get("cli_status")
                .and_then(|v| v.get("gemini"))
                .and_then(|v| v.as_object())
                .unwrap();
            assert_eq!(
                gemini.get("last_check_source").unwrap().as_str(),
                Some(expected),
                "source {:?} must map to {}",
                source,
                expected
            );
        }
    }

    #[test]
    fn stored_cli_tools_roundtrips_default_state() {
        let default_state = crate::onboarding::state::OnboardingState::default();
        let v = serde_json::to_value(&default_state).unwrap();
        let parsed = stored_cli_tools(&v).expect("default state has cli_status");
        assert!(!parsed.claude.installed);
        assert!(!parsed.codex.installed);
        assert!(!parsed.gemini.installed);
        assert!(!parsed.qwen.installed);
        // Install hints / docs are populated from constants (not from storage).
        assert_eq!(parsed.claude.install_command_hint, CLAUDE_INSTALL_HINT);
        assert_eq!(parsed.codex.install_docs_url, CODEX_DOCS_URL);
    }

    #[test]
    fn stored_cli_tools_returns_none_on_missing_field() {
        let v = serde_json::json!({"other": "thing"});
        assert!(stored_cli_tools(&v).is_none());
    }

    #[test]
    fn cli_tools_equal_reflexive() {
        let make = |slug: &str| DelegationCli {
            slug: slug.to_string(),
            installed: false,
            version: None,
            binary_path: None,
            install_docs_url: String::new(),
            install_command_hint: String::new(),
        };
        let a = CliToolsStatus {
            claude: make("claude"),
            codex: make("codex"),
            gemini: make("gemini"),
            qwen: make("qwen"),
        };
        let b = a.clone();
        assert!(cli_tools_equal_ignoring_last_checked(&a, &b));
    }

    #[test]
    fn cli_tools_equal_detects_installed_flag_change() {
        let make = |slug: &str| DelegationCli {
            slug: slug.to_string(),
            installed: false,
            version: None,
            binary_path: None,
            install_docs_url: String::new(),
            install_command_hint: String::new(),
        };
        let a = CliToolsStatus {
            claude: make("claude"),
            codex: make("codex"),
            gemini: make("gemini"),
            qwen: make("qwen"),
        };
        let mut b = a.clone();
        b.codex.installed = true;
        assert!(!cli_tools_equal_ignoring_last_checked(&a, &b));
    }

    #[tokio::test]
    async fn detect_one_cli_missing_binary_returns_not_installed() {
        // A slug that can't possibly resolve — tests the early-exit path.
        let c = detect_one_cli(
            "orion_butler_no_such_cli_xyzzy_9f32a",
            &["nope"],
            "https://example.com",
            "noop",
        )
        .await;
        assert!(!c.installed);
        assert!(c.version.is_none());
        assert!(c.binary_path.is_none());
        // Install hint + docs always populated.
        assert_eq!(c.install_docs_url, "https://example.com");
        assert_eq!(c.install_command_hint, "noop");
    }

    #[tokio::test]
    async fn detect_one_cli_identity_mismatch_rejects_collision() {
        // `echo` exists on every Unix system. Its --version output ("echo 8.xx
        // (GNU coreutils)" or similar) does NOT contain "Claude Code" or
        // "anthropic" — the identity check must reject it.
        //
        // This simulates the scenario where a user has a shell alias
        // `claude=echo` or an unrelated binary named `claude` earlier on PATH.
        #[cfg(unix)]
        {
            let c = detect_one_cli(
                "echo",
                &["Claude Code", "anthropic"],
                "https://example.com",
                "noop",
            )
            .await;
            // Binary found but identity rejected → installed = false.
            assert!(
                !c.installed,
                "identity mismatch must reject the binary (echo is not claude)"
            );
            // Path may be populated (we found echo), but version is None.
            assert!(c.version.is_none());
        }
    }

    // =========================================================================
    // IMPL-007: Install PTY tests
    // =========================================================================

    /// Snapshot test: every variant of `InstallStep` must resolve to its
    /// plan §1.3 canonical command string. If this test fails, the plan or
    /// the code drifted — reconcile BEFORE committing.
    #[test]
    fn install_command_for_matches_plan_table() {
        assert_eq!(
            install_command_for(InstallStep::Homebrew),
            "/bin/bash -c \"$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\""
        );
        assert_eq!(
            install_command_for(InstallStep::Node),
            "brew install node@22 && brew link --overwrite node@22"
        );
        assert_eq!(install_command_for(InstallStep::Npm), "npm --version");
        assert_eq!(
            install_command_for(InstallStep::Claude),
            "npm install -g @anthropic-ai/claude-code"
        );
        assert_eq!(
            install_command_for(InstallStep::Codex),
            "brew install openai/tap/codex"
        );
        assert_eq!(
            install_command_for(InstallStep::Gemini),
            "npm install -g @google/generative-ai-cli"
        );
        assert_eq!(
            install_command_for(InstallStep::Qwen),
            "pip install qwen-agent"
        );
    }

    /// InstallStep must serialize to camelCase (collapses to lowercase for
    /// single-word variants) at the IPC boundary.
    #[test]
    fn install_step_serializes_lowercase_camel_case() {
        let cases = [
            (InstallStep::Homebrew, "\"homebrew\""),
            (InstallStep::Node, "\"node\""),
            (InstallStep::Npm, "\"npm\""),
            (InstallStep::Claude, "\"claude\""),
            (InstallStep::Codex, "\"codex\""),
            (InstallStep::Gemini, "\"gemini\""),
            (InstallStep::Qwen, "\"qwen\""),
        ];
        for (variant, expected) in cases {
            let json = serde_json::to_string(&variant).expect("serialize InstallStep");
            assert_eq!(
                json, expected,
                "InstallStep::{:?} must serialize to {}",
                variant, expected
            );
        }
    }

    /// InstallStep must round-trip: TS IPC sends `'homebrew'` (lowercase
    /// string), Rust deserializes to `InstallStep::Homebrew`.
    #[test]
    fn install_step_round_trips_from_lowercase_string() {
        let parsed: InstallStep = serde_json::from_str("\"homebrew\"").unwrap();
        assert_eq!(parsed, InstallStep::Homebrew);
        let parsed: InstallStep = serde_json::from_str("\"qwen\"").unwrap();
        assert_eq!(parsed, InstallStep::Qwen);
    }

    /// Every plan-§1.3 install command must be valid bash syntax (passes
    /// to `/bin/bash -lc <cmd>`). We can't run them here (they would
    /// mutate the environment), but we can verify they contain no obviously
    /// broken tokens: no unbalanced quotes, no empty strings.
    #[test]
    fn install_commands_are_non_empty_and_balanced_quotes() {
        for step in [
            InstallStep::Homebrew,
            InstallStep::Node,
            InstallStep::Npm,
            InstallStep::Claude,
            InstallStep::Codex,
            InstallStep::Gemini,
            InstallStep::Qwen,
        ] {
            let cmd = install_command_for(step);
            assert!(!cmd.is_empty(), "InstallStep::{:?} command is empty", step);
            // Balanced double-quotes (simple count — sufficient for our
            // hand-authored commands where no escapes span quotes).
            let dq_count = cmd.chars().filter(|c| *c == '"').count();
            assert!(
                dq_count % 2 == 0,
                "InstallStep::{:?} has unbalanced double-quotes in: {}",
                step,
                cmd
            );
        }
    }

    /// The install PTY cwd resolver must return a non-empty path on the
    /// host system. We do not assert it equals `$HOME` — on CI / sandboxed
    /// runs, `dirs::home_dir()` may return an unexpected path, but it
    /// MUST be non-empty (the fallback guarantees this).
    #[test]
    fn install_pty_cwd_is_non_empty() {
        let cwd = install_pty_cwd();
        assert!(!cwd.is_empty(), "install_pty_cwd() returned empty string");
    }

    /// The 7 install steps must all be distinct values. Guards against a
    /// copy-paste mistake that aliases two steps to the same variant.
    #[test]
    fn install_step_variants_are_all_distinct() {
        use std::collections::HashSet;
        let all = [
            InstallStep::Homebrew,
            InstallStep::Node,
            InstallStep::Npm,
            InstallStep::Claude,
            InstallStep::Codex,
            InstallStep::Gemini,
            InstallStep::Qwen,
        ];
        let set: HashSet<_> = all.iter().copied().collect();
        assert_eq!(set.len(), 7, "InstallStep variants must all be distinct");
    }

    // =========================================================================
    // IMPL-008 tests — CliTarget + InstallReport IPC contracts
    // =========================================================================

    #[test]
    fn cli_target_serializes_lowercase_camel_case() {
        // All variants are single words so camelCase collapses to lowercase.
        let cases = [
            (CliTarget::Claude, "\"claude\""),
            (CliTarget::Codex, "\"codex\""),
            (CliTarget::Gemini, "\"gemini\""),
            (CliTarget::Qwen, "\"qwen\""),
        ];
        for (target, expected) in cases {
            let json = serde_json::to_string(&target).unwrap();
            assert_eq!(
                json, expected,
                "CliTarget::{:?} should serialize to {}",
                target, expected
            );
        }
    }

    #[test]
    fn cli_target_round_trips_from_lowercase_string() {
        let parsed: CliTarget = serde_json::from_str("\"codex\"").unwrap();
        assert_eq!(parsed, CliTarget::Codex);
    }

    #[test]
    fn cli_target_slug_matches_serialization() {
        // The slug passed to `--target` must match the JSON wire name so
        // the Node installer's VALID_TARGETS check agrees with IPC.
        for target in [
            CliTarget::Claude,
            CliTarget::Codex,
            CliTarget::Gemini,
            CliTarget::Qwen,
        ] {
            let json = serde_json::to_string(&target).unwrap();
            let stripped = json.trim_matches('"');
            assert_eq!(
                stripped,
                target.slug(),
                "slug() must match JSON wire name for {:?}",
                target
            );
        }
    }

    #[test]
    fn install_report_serializes_camel_case() {
        let r = InstallReport {
            target: "claude".to_string(),
            count: 5,
            skipped: 2,
            destination: "/Users/foo/.claude/agents/orion".to_string(),
            errors: vec!["SKIPPED:/Users/foo/.claude/agents/orion/foo.md".to_string()],
        };
        let v = serde_json::to_value(&r).unwrap();
        let obj = v.as_object().unwrap();
        assert!(obj.contains_key("target"));
        assert!(obj.contains_key("count"));
        assert!(obj.contains_key("skipped"));
        assert!(obj.contains_key("destination"));
        assert!(obj.contains_key("errors"));
        // No snake_case leaks.
        assert!(!obj.contains_key("dest_path"));
    }

    #[test]
    fn install_report_round_trips() {
        let r = InstallReport {
            target: "gemini".to_string(),
            count: 0,
            skipped: 0,
            destination: "(not applicable — uses context file)".to_string(),
            errors: vec![],
        };
        let json = serde_json::to_string(&r).unwrap();
        let back: InstallReport = serde_json::from_str(&json).unwrap();
        assert_eq!(back, r);
    }

    #[test]
    fn bounded_sidecar_resolver_finds_onboarding_scripts() {
        let project_root = crate::sidecar::config::resolve_project_root().unwrap();
        for script in ["agent-pack-installer.mjs", "skill-pack-installer.mjs"] {
            let relative = Path::new("onboarding").join(script);
            let resolved = crate::sidecar::config::resolve_sidecar_file(
                &project_root,
                &relative,
            )
            .unwrap();
            assert!(resolved.is_file(), "expected {}", resolved.display());
        }
    }
}
