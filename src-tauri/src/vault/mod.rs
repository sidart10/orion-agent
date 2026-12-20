//! Vault system — per-user data isolation
//!
//! Each Firebase UID maps to:
//! - A vault directory (~/Orion/vaults/{uid}/) for PARA content
//! - A profile directory (app_data/profiles/{uid}/) for DB + SDK state
//!
//! Shared device-level resources (fastembed, python, uv-cache) stay at
//! the device level and are NOT duplicated per-user.

pub mod migration;
pub mod paths;
pub mod registry;

pub use paths::{
    get_active_orion_home, get_orion_home_from_env, get_orion_home_from_state,
    resolve_device_paths_with_base, resolve_vault_paths, DevicePaths, VaultPaths,
};
pub use registry::{VaultEntry, VaultRegistry};

use std::sync::Mutex;

/// Tauri managed state: the currently active user's vault paths.
/// Set on sign-in, cleared on sign-out.
pub struct ActiveVaultState(pub Mutex<Option<VaultPaths>>);
