// Sidebar pins — the pinning feature behind sidebar Phase 2 (Pinned group +
// drag reorder). Mirrors the Library pin system 1:1 (see library.rs), but is
// keyed by a STABLE ID (project / session id) rather than a vault-relative
// path, so a renamed/moved entity keeps its pin.
//
// Pins are FILE-TRUTH (D7 pattern): the registry lives in the vault at
// `.orion/sidebar-pins.yaml` so pins travel with vault backup/sync; there is
// NO DB index (the list is small and never joined).
//
// A pin is {kind, id, pinnedAt} where `kind` is one of: project, session.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarPin {
    /// One of: "project" | "session".
    pub kind: String,
    /// Stable id of the pinned entity (project id or session id).
    pub id: String,
    /// ISO-8601 timestamp of when the pin was added.
    pub pinned_at: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PinsFile {
    #[serde(default)]
    pins: Vec<SidebarPin>,
}

const VALID_PIN_KINDS: [&str; 2] = ["project", "session"];

fn pins_file_path(vault_root: &PathBuf) -> PathBuf {
    vault_root.join(".orion").join("sidebar-pins.yaml")
}

fn read_pins(vault_root: &PathBuf) -> Result<Vec<SidebarPin>, String> {
    let path = pins_file_path(vault_root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let src = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read sidebar pins: {}", e))?;
    let file: PinsFile = serde_yaml::from_str(&src)
        .map_err(|e| format!("Failed to parse sidebar pins: {}", e))?;
    Ok(file.pins)
}

/// Atomic write: tempfile in the same dir + rename (same pattern as agent
/// config.yaml writes and library-pins.yaml).
fn write_pins(vault_root: &PathBuf, pins: &[SidebarPin]) -> Result<(), String> {
    let path = pins_file_path(vault_root);
    let dir = path
        .parent()
        .ok_or_else(|| "Invalid pins path".to_string())?;
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create .orion dir: {}", e))?;

    let file = PinsFile {
        pins: pins.to_vec(),
    };
    let yaml = serde_yaml::to_string(&file)
        .map_err(|e| format!("Failed to serialize sidebar pins: {}", e))?;

    let tmp = dir.join(".sidebar-pins.yaml.tmp");
    fs::write(&tmp, yaml).map_err(|e| format!("Failed to write sidebar pins: {}", e))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit sidebar pins: {}", e))?;
    Ok(())
}

/// List all sidebar pins (empty when no vault or no pins file).
#[tauri::command]
pub fn sidebar_list_pins(
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<Vec<SidebarPin>, String> {
    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    read_pins(&vault_root)
}

/// Pin or unpin one item. Returns the full updated pin list so the frontend
/// can replace its state in one round-trip. Idempotent both directions.
#[tauri::command]
pub fn sidebar_set_pin(
    kind: String,
    id: String,
    pinned: bool,
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<Vec<SidebarPin>, String> {
    if !VALID_PIN_KINDS.contains(&kind.as_str()) {
        return Err(format!("Invalid pin kind: {}", kind));
    }
    if id.is_empty() {
        return Err("Pin id must not be empty".to_string());
    }

    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    let mut pins = read_pins(&vault_root)?;

    let existing = pins.iter().position(|p| p.kind == kind && p.id == id);

    match (pinned, existing) {
        (true, None) => {
            pins.push(SidebarPin {
                kind,
                id,
                pinned_at: chrono::Utc::now().to_rfc3339(),
            });
        }
        (false, Some(idx)) => {
            pins.remove(idx);
        }
        _ => return Ok(pins), // already in the requested state
    }

    write_pins(&vault_root, &pins)?;
    Ok(pins)
}

/// Reorder the pin list to match `ordered_ids`. Entries whose id appears in
/// `ordered_ids` are emitted first in that order; any remaining existing
/// entries (ids not present in `ordered_ids`) are appended in their current
/// order so nothing is dropped. Returns the full updated list.
#[tauri::command]
pub fn sidebar_reorder_pins(
    ordered_ids: Vec<String>,
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<Vec<SidebarPin>, String> {
    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    let existing = read_pins(&vault_root)?;

    let mut reordered: Vec<SidebarPin> = Vec::with_capacity(existing.len());

    // First: existing entries whose id appears in ordered_ids, in that order.
    for id in &ordered_ids {
        if let Some(pin) = existing.iter().find(|p| &p.id == id) {
            // Guard against duplicate ids in the input dropping entries.
            if !reordered.iter().any(|p| &p.id == id) {
                reordered.push(pin.clone());
            }
        }
    }

    // Then: any remaining existing entries not named in ordered_ids, in their
    // current order (never drop unknown entries).
    for pin in &existing {
        if !reordered.iter().any(|p| p.id == pin.id) {
            reordered.push(pin.clone());
        }
    }

    write_pins(&vault_root, &reordered)?;
    Ok(reordered)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "orion-test-sidebar-pins-{}-{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn read_missing_file_is_empty() {
        let vault = temp_vault("read-missing");
        assert!(read_pins(&vault).unwrap().is_empty());
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn write_then_read_roundtrip() {
        let vault = temp_vault("roundtrip");
        let pins = vec![SidebarPin {
            kind: "project".into(),
            id: "proj-123".into(),
            pinned_at: "2026-06-20T13:30:00Z".into(),
        }];
        write_pins(&vault, &pins).unwrap();
        let back = read_pins(&vault).unwrap();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].kind, "project");
        assert_eq!(back[0].id, "proj-123");
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn pins_file_is_under_dot_orion() {
        let vault = PathBuf::from("/v");
        assert_eq!(
            pins_file_path(&vault),
            PathBuf::from("/v/.orion/sidebar-pins.yaml")
        );
    }

    #[test]
    fn reorder_preserves_unknown_entries() {
        let vault = temp_vault("reorder");
        let pins = vec![
            SidebarPin { kind: "project".into(), id: "a".into(), pinned_at: "t1".into() },
            SidebarPin { kind: "session".into(), id: "b".into(), pinned_at: "t2".into() },
            SidebarPin { kind: "project".into(), id: "c".into(), pinned_at: "t3".into() },
        ];
        write_pins(&vault, &pins).unwrap();

        // Only mention b and a; c is unknown to the order and must survive.
        let out = sidebar_reorder_pins_inner(&vault, vec!["b".into(), "a".into()]).unwrap();
        let ids: Vec<&str> = out.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["b", "a", "c"]);
        let _ = fs::remove_dir_all(&vault);
    }

    // Test-only helper exercising the reorder logic without a Tauri State.
    fn sidebar_reorder_pins_inner(
        vault_root: &PathBuf,
        ordered_ids: Vec<String>,
    ) -> Result<Vec<SidebarPin>, String> {
        let existing = read_pins(vault_root)?;
        let mut reordered: Vec<SidebarPin> = Vec::with_capacity(existing.len());
        for id in &ordered_ids {
            if let Some(pin) = existing.iter().find(|p| &p.id == id) {
                if !reordered.iter().any(|p| &p.id == id) {
                    reordered.push(pin.clone());
                }
            }
        }
        for pin in &existing {
            if !reordered.iter().any(|p| p.id == pin.id) {
                reordered.push(pin.clone());
            }
        }
        write_pins(vault_root, &reordered)?;
        Ok(reordered)
    }
}
