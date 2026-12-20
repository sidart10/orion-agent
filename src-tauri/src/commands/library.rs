// Library pins — the pinning feature behind the v3 Library "Pinned" landing
// (DESIGN.md §12). Pins are FILE-TRUTH (D7 pattern): the registry lives
// in the vault at `.orion/library-pins.yaml` so pins travel with vault
// backup/sync; there is NO DB index (the list is small and never joined).
//
// A pin is {type, path, pinnedAt} where `path` is VAULT-RELATIVE and `type`
// is one of: folder (PARA entity dir), contact, media, artifact.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPin {
    /// One of: "folder" | "contact" | "media" | "artifact".
    pub pin_type: String,
    /// Vault-relative path of the pinned item (e.g. "Projects/board-deck-q2").
    pub path: String,
    /// ISO-8601 timestamp of when the pin was added.
    pub pinned_at: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PinsFile {
    #[serde(default)]
    pins: Vec<LibraryPin>,
}

const VALID_PIN_TYPES: [&str; 4] = ["folder", "contact", "media", "artifact"];

fn pins_file_path(vault_root: &PathBuf) -> PathBuf {
    vault_root.join(".orion").join("library-pins.yaml")
}

fn read_pins(vault_root: &PathBuf) -> Result<Vec<LibraryPin>, String> {
    let path = pins_file_path(vault_root);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let src = fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read library pins: {}", e))?;
    let file: PinsFile = serde_yaml::from_str(&src)
        .map_err(|e| format!("Failed to parse library pins: {}", e))?;
    Ok(file.pins)
}

/// Atomic write: tempfile in the same dir + rename (same pattern as agent
/// config.yaml writes).
fn write_pins(vault_root: &PathBuf, pins: &[LibraryPin]) -> Result<(), String> {
    let path = pins_file_path(vault_root);
    let dir = path
        .parent()
        .ok_or_else(|| "Invalid pins path".to_string())?;
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create .orion dir: {}", e))?;

    let file = PinsFile {
        pins: pins.to_vec(),
    };
    let yaml = serde_yaml::to_string(&file)
        .map_err(|e| format!("Failed to serialize library pins: {}", e))?;

    let tmp = dir.join(".library-pins.yaml.tmp");
    fs::write(&tmp, yaml).map_err(|e| format!("Failed to write library pins: {}", e))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit library pins: {}", e))?;
    Ok(())
}

/// List all library pins (empty when no vault or no pins file).
#[tauri::command]
pub fn library_list_pins(
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<Vec<LibraryPin>, String> {
    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    read_pins(&vault_root)
}

/// Pin or unpin one item. Returns the full updated pin list so the frontend
/// can replace its state in one round-trip. Idempotent both directions.
#[tauri::command]
pub fn library_set_pin(
    pin_type: String,
    path: String,
    pinned: bool,
    state: tauri::State<'_, crate::vault::ActiveVaultState>,
) -> Result<Vec<LibraryPin>, String> {
    if !VALID_PIN_TYPES.contains(&pin_type.as_str()) {
        return Err(format!("Invalid pin type: {}", pin_type));
    }
    // Vault-relative only — reject absolute paths and traversal.
    if path.starts_with('/') || path.contains("..") || path.is_empty() {
        return Err("Pin path must be a vault-relative path".to_string());
    }

    let vault_root = crate::vault::paths::get_orion_home_from_state(&state);
    let mut pins = read_pins(&vault_root)?;

    let existing = pins
        .iter()
        .position(|p| p.pin_type == pin_type && p.path == path);

    match (pinned, existing) {
        (true, None) => {
            pins.push(LibraryPin {
                pin_type,
                path,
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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_vault(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "orion-test-library-pins-{}-{}",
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
        let pins = vec![LibraryPin {
            pin_type: "folder".into(),
            path: "Projects/board-deck-q2".into(),
            pinned_at: "2026-06-09T13:30:00Z".into(),
        }];
        write_pins(&vault, &pins).unwrap();
        let back = read_pins(&vault).unwrap();
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].pin_type, "folder");
        assert_eq!(back[0].path, "Projects/board-deck-q2");
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn pins_file_is_under_dot_orion() {
        let vault = PathBuf::from("/v");
        assert_eq!(
            pins_file_path(&vault),
            PathBuf::from("/v/.orion/library-pins.yaml")
        );
    }
}
