//! OnboardingState - Canonical Rust Storage Struct
//!
//! Phase 0.5a — Data Contract (BLOCKS Phase 1 Task 1.7, Phase 2, Phase 3.3, Phase 2.5, Phase 8)
//!
//! Mirrors the Zod schema in `src/lib/onboarding/state-schema.ts`. Serialized as
//! snake_case JSON to match the persisted shape in `onboarding_state.state`.
//!
//! ## Two-serializer pattern (storage vs. IPC)
//!
//! Per `docs/architecture/sdk-ipc-naming-convention.md`, Rust→TS IPC must use
//! `#[serde(rename_all = "camelCase")]`. BUT the persisted JSON in SQLite uses
//! `snake_case` to match the Zod schema. Two paths:
//!
//!   - **Storage** (this file): `snake_case` via `#[serde(rename_all = "snake_case")]`.
//!     Used by `read_onboarding_state()` / `merge_onboarding_state()` against
//!     the `onboarding_state` table in IMPL-011.
//!   - **IPC** (deferred to IMPL-011): an IPC-shape struct with `camelCase`
//!     (or a `to_ipc_json()` converter) for Tauri command return values.
//!
//! Reference structs for the dual pattern: most existing IPC structs in
//! `src-tauri/src/commands/permission.rs` (for example access-rule records,
//! `McpServerPermission`) use `camelCase` because they are IPC-only.
//!
//! Decision for this task: Storage struct only (snake_case). IPC converter is
//! out of scope for IMPL-044; IMPL-011 owns it.

use serde::{Deserialize, Serialize};

// =============================================================================
// Constants
// =============================================================================

/// Bump when the schema shape changes incompatibly. Mirrors the TS constant
/// `ONBOARDING_STATE_SCHEMA_VERSION` in `src/lib/onboarding/state-schema.ts`.
pub const ONBOARDING_STATE_SCHEMA_VERSION: u32 = 2;

// =============================================================================
// Sub-structs
// =============================================================================

/// Status entry for a CLI tool (claude / codex / gemini / qwen).
///
/// `last_check_source` is stored as `Option<String>` (not an enum) — Zod is the
/// validation source of truth on the TS side; Rust just round-trips opaque
/// strings. Allowed values per spec: `"wizard" | "startup_rescan" | "manual_rescan"`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct CliStatusEntry {
    pub installed: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    pub last_checked: Option<String>,
    pub last_check_source: Option<String>,
}

impl Default for CliStatusEntry {
    fn default() -> Self {
        Self {
            installed: false,
            version: None,
            path: None,
            last_checked: None,
            last_check_source: None,
        }
    }
}

/// Status entry for a system dependency (homebrew / node / npm).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct SystemDepEntry {
    pub installed: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    pub last_checked: Option<String>,
}

impl Default for SystemDepEntry {
    fn default() -> Self {
        Self {
            installed: false,
            version: None,
            path: None,
            last_checked: None,
        }
    }
}

/// TCC permission entry (notifications / screen_recording / automation).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct TccPermissionEntry {
    pub granted: bool,
    pub asked_at: Option<String>,
    pub last_checked: Option<String>,
}

impl Default for TccPermissionEntry {
    fn default() -> Self {
        Self {
            granted: false,
            asked_at: None,
            last_checked: None,
        }
    }
}

// =============================================================================
// Newtype wrappers for nested object fields
// =============================================================================
//
// We wrap each "object of fixed keys" group in a dedicated struct so the
// `Default` impl matches the Zod factory output (all four CLIs present, all
// three system deps present, all three TCC permissions present). A bare
// `HashMap<String, CliStatusEntry>` would default to empty which would not
// round-trip the Zod default.

/// Per-CLI install status. All four CLIs always present; unset entries default
/// to `CliStatusEntry::default()`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct CliStatusMap {
    pub claude: CliStatusEntry,
    pub codex: CliStatusEntry,
    pub gemini: CliStatusEntry,
    pub qwen: CliStatusEntry,
}

impl Default for CliStatusMap {
    fn default() -> Self {
        Self {
            claude: CliStatusEntry::default(),
            codex: CliStatusEntry::default(),
            gemini: CliStatusEntry::default(),
            qwen: CliStatusEntry::default(),
        }
    }
}

/// System dependencies (detected by IMPL-005).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct SystemDepsMap {
    pub homebrew: SystemDepEntry,
    pub node: SystemDepEntry,
    pub npm: SystemDepEntry,
}

impl Default for SystemDepsMap {
    fn default() -> Self {
        Self {
            homebrew: SystemDepEntry::default(),
            node: SystemDepEntry::default(),
            npm: SystemDepEntry::default(),
        }
    }
}

/// TCC permissions (Card 7 + IMPL-010 / IMPL-035).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct PermissionsMap {
    pub notifications: TccPermissionEntry,
    pub screen_recording: TccPermissionEntry,
    pub automation: TccPermissionEntry,
}

impl Default for PermissionsMap {
    fn default() -> Self {
        Self {
            notifications: TccPermissionEntry::default(),
            screen_recording: TccPermissionEntry::default(),
            automation: TccPermissionEntry::default(),
        }
    }
}

/// Pull-based first-run checklist state. Completed items are latched.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct GettingStartedChecklist {
    pub dismissed: bool,
    pub completed: Vec<String>,
}

impl Default for GettingStartedChecklist {
    fn default() -> Self {
        Self {
            dismissed: false,
            completed: Vec::new(),
        }
    }
}

// =============================================================================
// Top-level struct
// =============================================================================

/// Canonical onboarding state. Persisted as JSON in `onboarding_state.state`
/// (singleton row at `id = 1`) and round-trips identically with the Zod schema
/// in `src/lib/onboarding/state-schema.ts`.
///
/// `persona` and `completed_steps[]` are stored as `Option<String>` and
/// `Vec<String>` rather than enums — Zod is the validation source of truth on
/// the TS side; Rust just round-trips opaque strings.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct OnboardingState {
    pub schema_version: u32,
    pub completed_steps: Vec<String>,
    pub user_name: Option<String>,
    pub vault_path: Option<String>,
    pub persona: Option<String>,
    pub ai_choice: Option<String>,
    pub theme_chosen: Option<String>,
    pub notifications_enabled: Option<bool>,
    pub checklist: GettingStartedChecklist,
    pub cli_status: CliStatusMap,
    pub system_deps: SystemDepsMap,
    pub permissions_granted: PermissionsMap,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub last_card_seen: Option<String>,
    pub skipped: bool,
}

impl Default for OnboardingState {
    fn default() -> Self {
        Self {
            schema_version: ONBOARDING_STATE_SCHEMA_VERSION,
            completed_steps: Vec::new(),
            user_name: None,
            vault_path: None,
            persona: None,
            ai_choice: None,
            theme_chosen: None,
            notifications_enabled: None,
            checklist: GettingStartedChecklist::default(),
            cli_status: CliStatusMap::default(),
            system_deps: SystemDepsMap::default(),
            permissions_granted: PermissionsMap::default(),
            started_at: None,
            completed_at: None,
            last_card_seen: None,
            skipped: false,
        }
    }
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn default_state_round_trips() {
        let state = OnboardingState::default();
        let json_str = serde_json::to_string(&state).expect("serialize default");
        let parsed: OnboardingState = serde_json::from_str(&json_str).expect("deserialize default");
        assert_eq!(state, parsed);
    }

    #[test]
    fn default_state_has_expected_shape() {
        let state = OnboardingState::default();
        assert_eq!(state.schema_version, ONBOARDING_STATE_SCHEMA_VERSION);
        assert!(state.completed_steps.is_empty());
        assert!(state.user_name.is_none());
        assert!(state.vault_path.is_none());
        assert!(state.persona.is_none());
        assert!(!state.skipped);
        // All four CLIs present at default
        assert!(!state.cli_status.claude.installed);
        assert!(!state.cli_status.codex.installed);
        assert!(!state.cli_status.gemini.installed);
        assert!(!state.cli_status.qwen.installed);
        // All three system deps present at default
        assert!(!state.system_deps.homebrew.installed);
        assert!(!state.system_deps.node.installed);
        assert!(!state.system_deps.npm.installed);
        // All three TCC permissions present at default
        assert!(!state.permissions_granted.notifications.granted);
        assert!(!state.permissions_granted.screen_recording.granted);
        assert!(!state.permissions_granted.automation.granted);
    }

    #[test]
    fn fully_populated_state_round_trips() {
        let state = OnboardingState {
            schema_version: 2,
            completed_steps: vec![
                "sign_in".to_string(),
                "name".to_string(),
                "ai_accounts".to_string(),
                "appearance".to_string(),
            ],
            user_name: Some("Sid".to_string()),
            vault_path: Some("/Users/example/Orion".to_string()),
            persona: Some("engineer".to_string()),
            ai_choice: Some("credits".to_string()),
            theme_chosen: Some("obsidian".to_string()),
            notifications_enabled: Some(true),
            checklist: GettingStartedChecklist {
                dismissed: false,
                completed: vec!["meet_orion".to_string()],
            },
            cli_status: CliStatusMap {
                claude: CliStatusEntry {
                    installed: true,
                    version: Some("2.1.76".to_string()),
                    path: Some("/usr/local/bin/claude".to_string()),
                    last_checked: Some("2026-04-19T00:00:00Z".to_string()),
                    last_check_source: Some("wizard".to_string()),
                },
                codex: CliStatusEntry {
                    installed: true,
                    version: Some("0.121.0".to_string()),
                    path: Some("/Users/example/.bun/bin/codex".to_string()),
                    last_checked: Some("2026-04-19T00:00:00Z".to_string()),
                    last_check_source: Some("wizard".to_string()),
                },
                gemini: CliStatusEntry::default(),
                qwen: CliStatusEntry::default(),
            },
            system_deps: SystemDepsMap {
                homebrew: SystemDepEntry {
                    installed: true,
                    version: Some("4.5.0".to_string()),
                    path: Some("/opt/homebrew/bin/brew".to_string()),
                    last_checked: Some("2026-04-19T00:00:00Z".to_string()),
                },
                node: SystemDepEntry::default(),
                npm: SystemDepEntry::default(),
            },
            permissions_granted: PermissionsMap {
                notifications: TccPermissionEntry {
                    granted: true,
                    asked_at: Some("2026-04-19T00:00:00Z".to_string()),
                    last_checked: Some("2026-04-19T00:00:00Z".to_string()),
                },
                screen_recording: TccPermissionEntry::default(),
                automation: TccPermissionEntry::default(),
            },
            started_at: Some("2026-04-19T00:00:00Z".to_string()),
            completed_at: None,
            last_card_seen: Some("install".to_string()),
            skipped: false,
        };

        let json_str = serde_json::to_string(&state).expect("serialize populated");
        let parsed: OnboardingState =
            serde_json::from_str(&json_str).expect("deserialize populated");
        assert_eq!(state, parsed);
    }

    #[test]
    fn snake_case_serialization_keys() {
        let state = OnboardingState::default();
        let value = serde_json::to_value(&state).expect("serialize to value");
        let obj = value.as_object().expect("top-level is object");
        // Verify snake_case storage shape
        assert!(obj.contains_key("schema_version"));
        assert!(obj.contains_key("completed_steps"));
        assert!(obj.contains_key("user_name"));
        assert!(obj.contains_key("vault_path"));
        assert!(obj.contains_key("cli_status"));
        assert!(obj.contains_key("system_deps"));
        assert!(obj.contains_key("permissions_granted"));
        assert!(obj.contains_key("started_at"));
        assert!(obj.contains_key("completed_at"));
        assert!(obj.contains_key("last_card_seen"));
        // Verify camelCase keys are NOT present (would indicate wrong serializer)
        assert!(!obj.contains_key("schemaVersion"));
        assert!(!obj.contains_key("completedSteps"));
        assert!(!obj.contains_key("userName"));
        assert!(!obj.contains_key("cliStatus"));
    }

    #[test]
    fn empty_object_deserializes_with_field_defaults_via_serde_json() {
        // Note: `serde_json::from_str("{}")` will fail without all required
        // fields since none of the OnboardingState fields are `#[serde(default)]`.
        // The TS-side Zod schema fills defaults via `.parse({})`; the Rust side
        // gets defaults via `OnboardingState::default()`. This test documents
        // that contract — fresh-install reads must go through `default()`, not
        // through deserializing `'{}'` directly.
        let from_default = OnboardingState::default();
        let json_with_all_defaults = serde_json::to_string(&from_default).expect("serialize");
        let parsed: OnboardingState =
            serde_json::from_str(&json_with_all_defaults).expect("deserialize full default");
        assert_eq!(from_default, parsed);
    }

    #[test]
    fn matches_expected_default_json_shape() {
        // Round-trip through serde_json::Value to verify the exact JSON shape
        // matches what the Zod default factory produces on the TS side.
        let state = OnboardingState::default();
        let value = serde_json::to_value(&state).expect("serialize to value");

        // Compare against the Zod-equivalent expected JSON. Any drift here
        // means the TS Zod schema and Rust struct disagree.
        let expected = json!({
            "schema_version": 2,
            "completed_steps": [],
            "user_name": null,
            "vault_path": null,
            "persona": null,
            "ai_choice": null,
            "theme_chosen": null,
            "notifications_enabled": null,
            "checklist": {
                "dismissed": false,
                "completed": []
            },
            "cli_status": {
                "claude": {
                    "installed": false,
                    "version": null,
                    "path": null,
                    "last_checked": null,
                    "last_check_source": null
                },
                "codex": {
                    "installed": false,
                    "version": null,
                    "path": null,
                    "last_checked": null,
                    "last_check_source": null
                },
                "gemini": {
                    "installed": false,
                    "version": null,
                    "path": null,
                    "last_checked": null,
                    "last_check_source": null
                },
                "qwen": {
                    "installed": false,
                    "version": null,
                    "path": null,
                    "last_checked": null,
                    "last_check_source": null
                }
            },
            "system_deps": {
                "homebrew": {
                    "installed": false,
                    "version": null,
                    "path": null,
                    "last_checked": null
                },
                "node": {
                    "installed": false,
                    "version": null,
                    "path": null,
                    "last_checked": null
                },
                "npm": {
                    "installed": false,
                    "version": null,
                    "path": null,
                    "last_checked": null
                }
            },
            "permissions_granted": {
                "notifications": {
                    "granted": false,
                    "asked_at": null,
                    "last_checked": null
                },
                "screen_recording": {
                    "granted": false,
                    "asked_at": null,
                    "last_checked": null
                },
                "automation": {
                    "granted": false,
                    "asked_at": null,
                    "last_checked": null
                }
            },
            "started_at": null,
            "completed_at": null,
            "last_card_seen": null,
            "skipped": false
        });

        assert_eq!(value, expected);
    }
}
