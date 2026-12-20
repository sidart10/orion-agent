//! Subagent Events Commands — IMPL-017
//!
//! Provides two Tauri commands for the subagent-events JSONL store written by
//! IMPL-015/IMPL-016:
//!
//! * `read_subagent_events` — parses {vault}/.orion/subagent-events/{id}/events.jsonl
//!   and returns the events as a JSON array. Returns an empty array (not an error) when
//!   the file does not exist yet.
//!
//! * `cleanup_stale_subagent_events` — walks {vault}/.orion/subagent-events/ and deletes
//!   any per-conversation directory whose mtime is older than RETENTION_DAYS. Returns
//!   the count of directories removed.
//!
//! # Vault root resolution
//!
//! `read_subagent_events` receives `vault_state` (interactive path, vault is known).
//! `cleanup_stale_subagent_events` uses `get_orion_home_from_env` (may run before state
//! is populated during startup; gracefully returns Ok(0) if no vault is active yet).

use crate::vault::paths::{get_orion_home_from_env, get_orion_home_from_state};
use crate::vault::ActiveVaultState;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri::State;

/// Retention window for subagent-event directories (mtime-based).
const RETENTION_DAYS: u64 = 30;

// =============================================================================
// Internal helpers
// =============================================================================

fn subagent_events_base(vault_root: PathBuf) -> PathBuf {
    vault_root.join(".orion").join("subagent-events")
}

fn events_file_path(base: PathBuf, conversation_id: &str) -> PathBuf {
    base.join(conversation_id).join("events.jsonl")
}

// =============================================================================
// Commands
// =============================================================================

/// Read the raw JSONL event log for a conversation's subagent tree.
///
/// Returns an empty array when no file exists (the conversation has no
/// recorded subagent events yet). Malformed JSONL lines are silently skipped.
///
/// # Arguments
/// - `conversation_id` – root conversation ID used as the directory name
/// - `vault_state`     – Tauri-managed active vault (resolved at sign-in)
#[tauri::command]
pub fn read_subagent_events(
    conversation_id: String,
    vault_state: State<'_, ActiveVaultState>,
) -> Result<Vec<Value>, String> {
    let vault_root = get_orion_home_from_state(&vault_state);
    let file = events_file_path(subagent_events_base(vault_root), &conversation_id);

    if !file.exists() {
        return Ok(vec![]);
    }

    let content = fs::read_to_string(&file)
        .map_err(|e| format!("read_subagent_events: cannot read {}: {}", file.display(), e))?;

    let events: Vec<Value> = content
        .lines()
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect();

    Ok(events)
}

/// Delete subagent-event directories older than RETENTION_DAYS.
///
/// Uses directory mtime rather than a DB join — simpler, avoids a DB dependency
/// during startup, and is consistent with the cron-run-events cleanup precedent.
/// Returns the count of directories removed. Returns Ok(0) if no vault is
/// active yet (safe to call at startup before sign-in).
#[tauri::command]
pub fn cleanup_stale_subagent_events() -> Result<u32, String> {
    let vault_root = get_orion_home_from_env();
    // If the resolved path is just ~/Orion (no uid yet), the base dir most
    // likely doesn't exist and the loop below becomes a no-op.
    let base = subagent_events_base(vault_root);

    if !base.exists() {
        return Ok(0);
    }

    let retention_secs = RETENTION_DAYS * 24 * 60 * 60;
    let now = std::time::SystemTime::now();
    let mut deleted: u32 = 0;

    let entries = fs::read_dir(&base)
        .map_err(|e| format!("cleanup_stale_subagent_events: read_dir {}: {}", base.display(), e))?;

    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }

        let metadata = match fs::metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };

        let modified = match metadata.modified() {
            Ok(t) => t,
            Err(_) => continue,
        };

        let age_secs = now
            .duration_since(modified)
            .unwrap_or_default()
            .as_secs();

        if age_secs > retention_secs {
            if fs::remove_dir_all(&path).is_ok() {
                deleted += 1;
                eprintln!(
                    "[subagent-events] cleaned up stale dir: {}",
                    path.display()
                );
            }
        }
    }

    Ok(deleted)
}
