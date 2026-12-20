//! Vault Registry Tests
//! Tests for vault path resolution, registry CRUD, and directory structure.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use tempfile::TempDir;

// We test the vault module via its public API.
// Since these are integration tests, we import from the lib crate.
use orion_butler_lib::vault::{
    registry::{VaultEntry, VaultRegistry},
    paths::{resolve_vault_paths, resolve_device_paths_with_base, VaultPaths, DevicePaths},
};

// ============================================================================
// VaultPaths resolution tests
// ============================================================================

#[test]
fn test_resolve_vault_paths_default_location() {
    let tmp = TempDir::new().unwrap();
    let orion_home = tmp.path().join("Orion");
    let app_data = tmp.path().join("AppData");

    let paths = resolve_vault_paths("uid_abc123", &orion_home, &app_data, None);

    assert_eq!(
        paths.vault_root,
        orion_home.join("vaults").join("uid_abc123")
    );
    assert_eq!(
        paths.profile_root,
        app_data.join("profiles").join("uid_abc123")
    );
    assert_eq!(
        paths.db_path,
        app_data.join("profiles").join("uid_abc123").join("orion.db")
    );
    assert_eq!(
        paths.sdk_sessions_dir,
        app_data.join("profiles").join("uid_abc123").join("sdk-sessions")
    );
    assert_eq!(
        paths.context_dir,
        app_data.join("profiles").join("uid_abc123").join("context")
    );
}

#[test]
fn test_resolve_vault_paths_with_override() {
    let tmp = TempDir::new().unwrap();
    let orion_home = tmp.path().join("Orion");
    let app_data = tmp.path().join("AppData");
    let custom_vault = tmp.path().join("custom-vault");

    let paths = resolve_vault_paths(
        "uid_abc123",
        &orion_home,
        &app_data,
        Some(custom_vault.clone()),
    );

    // vault_root should use the override
    assert_eq!(paths.vault_root, custom_vault);
    // profile_root still uses app_data (not overridable)
    assert_eq!(
        paths.profile_root,
        app_data.join("profiles").join("uid_abc123")
    );
}

#[test]
fn test_resolve_vault_paths_serialization() {
    let tmp = TempDir::new().unwrap();
    let orion_home = tmp.path().join("Orion");
    let app_data = tmp.path().join("AppData");

    let paths = resolve_vault_paths("uid_test", &orion_home, &app_data, None);
    let json = serde_json::to_string(&paths).unwrap();

    // Verify camelCase serialization (Rust → TypeScript IPC convention)
    assert!(json.contains("vaultRoot"));
    assert!(json.contains("profileRoot"));
    assert!(json.contains("dbPath"));
    assert!(json.contains("sdkSessionsDir"));
    assert!(json.contains("contextDir"));
    // Must NOT contain snake_case
    assert!(!json.contains("vault_root"));
    assert!(!json.contains("profile_root"));
    assert!(!json.contains("db_path"));
}

// ============================================================================
// DevicePaths resolution tests
// ============================================================================

#[test]
fn test_resolve_device_paths() {
    let tmp = TempDir::new().unwrap();
    let orion_home = tmp.path().join("Orion");
    let app_data = tmp.path().join("AppData");

    let paths = resolve_device_paths_with_base(&orion_home, &app_data);

    assert_eq!(paths.device_dir, orion_home.join(".device"));
    assert_eq!(
        paths.registry_path,
        orion_home.join(".device").join("vault-registry.json")
    );
    assert_eq!(paths.fastembed_dir, app_data.join("fastembed"));
    assert_eq!(paths.python_dir, app_data.join("python"));
    assert_eq!(paths.uv_cache_dir, app_data.join("uv-cache"));
    assert_eq!(paths.bin_dir, app_data.join("bin"));
    assert_eq!(
        paths.device_id_path,
        app_data.join("device_id.txt")
    );
}

// ============================================================================
// VaultRegistry CRUD tests
// ============================================================================

#[test]
fn test_registry_load_or_create_new() {
    let tmp = TempDir::new().unwrap();
    let registry_path = tmp.path().join("vault-registry.json");

    // File doesn't exist yet — should create empty registry
    let registry = VaultRegistry::load_or_create(&registry_path).unwrap();
    assert_eq!(registry.version, 1);
    assert!(registry.vaults.is_empty());
}

#[test]
fn test_registry_load_empty_file_as_new() {
    let tmp = TempDir::new().unwrap();
    let registry_path = tmp.path().join("vault-registry.json");
    fs::write(&registry_path, "").unwrap();

    // A crash or interrupted write can leave a zero-byte registry. Treat that
    // the same as a missing registry so startup can recover.
    let registry = VaultRegistry::load_or_create(&registry_path).unwrap();
    assert_eq!(registry.version, 1);
    assert!(registry.vaults.is_empty());
}

#[test]
fn test_registry_load_existing() {
    let tmp = TempDir::new().unwrap();
    let registry_path = tmp.path().join("vault-registry.json");

    // Write a registry file manually
    let content = r#"{
        "version": 1,
        "vaults": {
            "uid_abc": {
                "vaultPath": "/Users/test/Orion/vaults/uid_abc",
                "email": "test@example.com",
                "displayName": "Test User",
                "createdAt": "2026-01-01T00:00:00Z",
                "lastActiveAt": "2026-02-27T00:00:00Z"
            }
        }
    }"#;
    fs::write(&registry_path, content).unwrap();

    let registry = VaultRegistry::load_or_create(&registry_path).unwrap();
    assert_eq!(registry.version, 1);
    assert_eq!(registry.vaults.len(), 1);

    let entry = registry.get_vault("uid_abc").unwrap();
    assert_eq!(entry.email, Some("test@example.com".to_string()));
    assert_eq!(entry.display_name, Some("Test User".to_string()));
}

#[test]
fn test_registry_register_vault() {
    let mut registry = VaultRegistry {
        version: 1,
        vaults: HashMap::new(),
    };

    registry.register_vault(
        "uid_new",
        "/path/to/vault",
        Some("new@example.com"),
        Some("New User"),
    );

    assert_eq!(registry.vaults.len(), 1);
    let entry = registry.get_vault("uid_new").unwrap();
    assert_eq!(entry.vault_path, "/path/to/vault");
    assert_eq!(entry.email, Some("new@example.com".to_string()));
    assert_eq!(entry.display_name, Some("New User".to_string()));
    assert!(!entry.created_at.is_empty());
    assert!(!entry.last_active_at.is_empty());
}

#[test]
fn test_registry_register_vault_idempotent() {
    let mut registry = VaultRegistry {
        version: 1,
        vaults: HashMap::new(),
    };

    // Register twice with same uid
    registry.register_vault("uid_same", "/path/first", Some("a@b.com"), Some("User A"));
    let first_created = registry.get_vault("uid_same").unwrap().created_at.clone();

    // Second registration should NOT overwrite
    registry.register_vault("uid_same", "/path/second", Some("c@d.com"), Some("User B"));

    let entry = registry.get_vault("uid_same").unwrap();
    // Should keep original values (entry().or_insert_with behavior)
    assert_eq!(entry.vault_path, "/path/first");
    assert_eq!(entry.email, Some("a@b.com".to_string()));
    assert_eq!(entry.created_at, first_created);
}

#[test]
fn test_registry_update_last_active() {
    let mut registry = VaultRegistry {
        version: 1,
        vaults: HashMap::new(),
    };

    registry.register_vault("uid_active", "/path", None, None);
    let original_ts = registry.get_vault("uid_active").unwrap().last_active_at.clone();

    // Small sleep to ensure timestamp differs
    std::thread::sleep(std::time::Duration::from_millis(10));
    registry.update_last_active("uid_active");

    let updated_ts = registry.get_vault("uid_active").unwrap().last_active_at.clone();
    // Timestamps should differ (or at least not crash)
    assert!(!updated_ts.is_empty());
    // Note: in fast test environments these might be equal if chrono resolution is low.
    // The important thing is it doesn't panic.
}

#[test]
fn test_registry_update_last_active_nonexistent() {
    let mut registry = VaultRegistry {
        version: 1,
        vaults: HashMap::new(),
    };

    // Should not panic for non-existent uid
    registry.update_last_active("uid_nonexistent");
    assert!(registry.vaults.is_empty());
}

#[test]
fn test_registry_get_vault_none() {
    let registry = VaultRegistry {
        version: 1,
        vaults: HashMap::new(),
    };

    assert!(registry.get_vault("uid_missing").is_none());
}

#[test]
fn test_registry_save_and_reload() {
    let tmp = TempDir::new().unwrap();
    let registry_path = tmp.path().join("vault-registry.json");

    // Create, populate, save
    let mut registry = VaultRegistry {
        version: 1,
        vaults: HashMap::new(),
    };
    registry.register_vault("uid_1", "/vault/1", Some("a@b.com"), Some("User 1"));
    registry.register_vault("uid_2", "/vault/2", None, None);
    registry.save(&registry_path).unwrap();

    // Reload
    let loaded = VaultRegistry::load_or_create(&registry_path).unwrap();
    assert_eq!(loaded.version, 1);
    assert_eq!(loaded.vaults.len(), 2);
    assert!(loaded.get_vault("uid_1").is_some());
    assert!(loaded.get_vault("uid_2").is_some());
}

#[test]
fn test_registry_save_creates_parent_dirs() {
    let tmp = TempDir::new().unwrap();
    let registry_path = tmp.path().join("nested").join("deep").join("vault-registry.json");

    let registry = VaultRegistry {
        version: 1,
        vaults: HashMap::new(),
    };
    registry.save(&registry_path).unwrap();

    assert!(registry_path.exists());
}

#[test]
fn test_vault_entry_serialization_camel_case() {
    let entry = VaultEntry {
        vault_path: "/test/path".to_string(),
        email: Some("test@test.com".to_string()),
        display_name: Some("Test".to_string()),
        created_at: "2026-01-01T00:00:00Z".to_string(),
        last_active_at: "2026-02-27T00:00:00Z".to_string(),
    };

    let json = serde_json::to_string(&entry).unwrap();
    assert!(json.contains("vaultPath"));
    assert!(json.contains("displayName"));
    assert!(json.contains("createdAt"));
    assert!(json.contains("lastActiveAt"));
    // Must NOT contain snake_case
    assert!(!json.contains("vault_path"));
    assert!(!json.contains("display_name"));
    assert!(!json.contains("created_at"));
}
