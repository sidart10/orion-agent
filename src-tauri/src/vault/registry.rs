//! Vault Registry — persistent mapping of Firebase UIDs to vault locations.
//!
//! Stored as JSON at ~/Orion/.device/vault-registry.json.
//! Each entry tracks the vault path, user metadata, and activity timestamps.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

/// The vault registry: maps Firebase UIDs to vault entries.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRegistry {
    /// Schema version (currently 1)
    pub version: u32,
    /// Map of Firebase UID → vault entry
    pub vaults: HashMap<String, VaultEntry>,
}

/// A single vault entry in the registry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    /// Filesystem path to the vault root directory
    pub vault_path: String,
    /// User's email (from Firebase)
    pub email: Option<String>,
    /// User's display name (from Firebase)
    pub display_name: Option<String>,
    /// ISO 8601 timestamp when this vault was first created
    pub created_at: String,
    /// ISO 8601 timestamp of last sign-in or activity
    pub last_active_at: String,
}

impl VaultRegistry {
    /// Load an existing registry from disk, or create a new empty one.
    ///
    /// If the file doesn't exist, returns a fresh registry with version=1.
    /// If the file exists but is malformed, returns an error.
    pub fn load_or_create(registry_path: &Path) -> Result<Self, String> {
        if registry_path.exists() {
            let content = fs::read_to_string(registry_path)
                .map_err(|e| format!("Failed to read vault registry: {}", e))?;
            if content.trim().is_empty() {
                return Ok(VaultRegistry {
                    version: 1,
                    vaults: HashMap::new(),
                });
            }
            let registry: VaultRegistry = serde_json::from_str(&content)
                .map_err(|e| format!("Failed to parse vault registry: {}", e))?;
            Ok(registry)
        } else {
            Ok(VaultRegistry {
                version: 1,
                vaults: HashMap::new(),
            })
        }
    }

    /// Save the registry to disk as pretty-printed JSON.
    ///
    /// Creates parent directories if they don't exist.
    pub fn save(&self, registry_path: &Path) -> Result<(), String> {
        // Ensure parent directory exists
        if let Some(parent) = registry_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create registry directory: {}", e))?;
        }

        let content = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Failed to serialize vault registry: {}", e))?;
        fs::write(registry_path, content)
            .map_err(|e| format!("Failed to write vault registry: {}", e))?;
        Ok(())
    }

    /// Get a vault entry by Firebase UID.
    pub fn get_vault(&self, uid: &str) -> Option<&VaultEntry> {
        self.vaults.get(uid)
    }

    /// Register a new vault. If the UID already exists, does NOT overwrite.
    ///
    /// Uses `entry().or_insert_with()` for idempotent registration — calling
    /// this multiple times for the same UID is safe and returns the existing entry.
    pub fn register_vault(
        &mut self,
        uid: &str,
        vault_path: &str,
        email: Option<&str>,
        display_name: Option<&str>,
    ) {
        let now = chrono::Utc::now().to_rfc3339();
        self.vaults
            .entry(uid.to_string())
            .or_insert_with(|| VaultEntry {
                vault_path: vault_path.to_string(),
                email: email.map(|s| s.to_string()),
                display_name: display_name.map(|s| s.to_string()),
                created_at: now.clone(),
                last_active_at: now,
            });
    }

    /// Update the last_active_at timestamp for a vault.
    ///
    /// No-op if the UID doesn't exist in the registry.
    pub fn update_last_active(&mut self, uid: &str) {
        if let Some(entry) = self.vaults.get_mut(uid) {
            entry.last_active_at = chrono::Utc::now().to_rfc3339();
        }
    }
}
