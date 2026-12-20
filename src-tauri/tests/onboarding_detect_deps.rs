//! Integration tests for `commands::onboarding::detect_system_deps`.
//!
//! Runs as a separate test crate so it compiles independently of
//! pre-existing unit-test failures in `commands::skill` and
//! `sync::protocol::event_router`. Tests the IPC DTOs and the
//! helpers that are pure/deterministic.
//!
//! The live detectors (`detect_homebrew`, `detect_node`, `detect_npm`) are
//! exercised inline in `src/commands/onboarding.rs#[cfg(test)] mod tests`
//! with OS-conditional smoke tests.

use orion_butler_lib::commands::onboarding::{
    install_command_for, CliToolsStatus, DelegationCli, DepStatus, DetectionSource, InstallStep,
    SystemDepsStatus,
};

#[test]
fn dep_status_round_trips_camel_case_json() {
    let s = DepStatus {
        installed: true,
        version: Some("22.1.0".to_string()),
        path: Some("/usr/local/bin/node".to_string()),
    };
    let json = serde_json::to_string(&s).expect("serialize DepStatus");
    assert!(json.contains("\"installed\":true"));
    assert!(json.contains("\"version\":\"22.1.0\""));
    assert!(json.contains("\"path\":\"/usr/local/bin/node\""));
    // camelCase requirement — no snake_case aliases from IPC struct.
    let parsed: DepStatus = serde_json::from_str(&json).expect("deserialize DepStatus");
    assert_eq!(parsed, s);
}

#[test]
fn system_deps_status_round_trips_camel_case_json() {
    let s = SystemDepsStatus {
        homebrew: DepStatus {
            installed: true,
            version: Some("4.5.0".to_string()),
            path: Some("/opt/homebrew/bin/brew".to_string()),
        },
        node: DepStatus {
            installed: false,
            version: Some("18.20.0".to_string()),
            path: Some("/usr/local/bin/node".to_string()),
        },
        npm: DepStatus {
            installed: false,
            version: None,
            path: None,
        },
    };
    let value = serde_json::to_value(&s).expect("serialize SystemDepsStatus");
    let obj = value.as_object().expect("top-level object");
    assert!(obj.contains_key("homebrew"));
    assert!(obj.contains_key("node"));
    assert!(obj.contains_key("npm"));

    // Node 18 reported as NOT installed but with version populated — the UI
    // contract for "installed-but-outdated" per Phase 1 Task 1.1 spec.
    let node = obj.get("node").unwrap().as_object().unwrap();
    assert_eq!(node.get("installed").unwrap().as_bool(), Some(false));
    assert_eq!(node.get("version").unwrap().as_str(), Some("18.20.0"));
    assert_eq!(
        node.get("path").unwrap().as_str(),
        Some("/usr/local/bin/node")
    );

    let parsed: SystemDepsStatus = serde_json::from_value(value).expect("deserialize");
    assert_eq!(parsed, s);
}

#[test]
fn dep_status_not_installed_constructor_produces_empty_shape() {
    let s = DepStatus::not_installed();
    assert!(!s.installed);
    assert!(s.version.is_none());
    assert!(s.path.is_none());
}

// =============================================================================
// IMPL-006: CLI Tool Detection Integration Tests
// =============================================================================

#[test]
fn detection_source_round_trips_camel_case() {
    // TS IPC boundary: 'wizard' | 'startupRescan' | 'manualRescan'.
    assert_eq!(
        serde_json::to_value(DetectionSource::Wizard).unwrap(),
        serde_json::json!("wizard"),
    );
    assert_eq!(
        serde_json::to_value(DetectionSource::StartupRescan).unwrap(),
        serde_json::json!("startupRescan"),
    );
    assert_eq!(
        serde_json::to_value(DetectionSource::ManualRescan).unwrap(),
        serde_json::json!("manualRescan"),
    );

    // Deserialize the string back to the enum.
    let parsed: DetectionSource = serde_json::from_str("\"startupRescan\"").unwrap();
    assert_eq!(parsed, DetectionSource::StartupRescan);
}

#[test]
fn delegation_cli_round_trips_camel_case_json() {
    let c = DelegationCli {
        slug: "codex".to_string(),
        installed: true,
        version: Some("0.121.0".to_string()),
        binary_path: Some("/Users/example/.bun/bin/codex".to_string()),
        install_docs_url: "https://github.com/openai/codex".to_string(),
        install_command_hint: "brew install openai/tap/codex".to_string(),
    };
    let json = serde_json::to_string(&c).expect("serialize DelegationCli");
    assert!(json.contains("\"slug\":\"codex\""));
    assert!(json.contains("\"binaryPath\":"));
    assert!(json.contains("\"installDocsUrl\":"));
    assert!(json.contains("\"installCommandHint\":"));
    // camelCase only — no snake_case leak.
    assert!(!json.contains("binary_path"));
    assert!(!json.contains("install_docs_url"));
    assert!(!json.contains("install_command_hint"));

    let parsed: DelegationCli = serde_json::from_str(&json).expect("deserialize");
    assert_eq!(parsed, c);
}

#[test]
fn cli_tools_status_round_trips_four_cli_keys() {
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
    let value = serde_json::to_value(&s).expect("serialize CliToolsStatus");
    let obj = value.as_object().expect("top-level object");
    assert!(obj.contains_key("claude"));
    assert!(obj.contains_key("codex"));
    assert!(obj.contains_key("gemini"));
    assert!(obj.contains_key("qwen"));

    let parsed: CliToolsStatus = serde_json::from_value(value).expect("deserialize");
    assert_eq!(parsed, s);
}

// =============================================================================
// IMPL-007: Install PTY integration tests
// =============================================================================

#[test]
fn install_step_serializes_camel_case_lowercase() {
    // The TS IPC wire format must be a plain lowercase string per step.
    let cases: &[(InstallStep, &str)] = &[
        (InstallStep::Homebrew, "\"homebrew\""),
        (InstallStep::Node, "\"node\""),
        (InstallStep::Npm, "\"npm\""),
        (InstallStep::Claude, "\"claude\""),
        (InstallStep::Codex, "\"codex\""),
        (InstallStep::Gemini, "\"gemini\""),
        (InstallStep::Qwen, "\"qwen\""),
    ];
    for (variant, expected) in cases {
        let json = serde_json::to_string(variant).expect("serialize InstallStep");
        assert_eq!(&json, expected);
        let parsed: InstallStep = serde_json::from_str(expected).expect("deserialize InstallStep");
        assert_eq!(parsed, *variant);
    }
}

#[test]
fn install_command_for_homebrew_uses_official_installer() {
    // Guards the plan §1.3 contract from drift. The outer `/bin/bash -lc` of
    // the spawn wrapper runs this string as its command.
    let cmd = install_command_for(InstallStep::Homebrew);
    assert!(cmd.contains("curl -fsSL"));
    assert!(cmd.contains("raw.githubusercontent.com/Homebrew/install/HEAD/install.sh"));
    assert!(cmd.starts_with("/bin/bash -c"));
}

#[test]
fn install_command_for_node_uses_brew_with_link_overwrite() {
    let cmd = install_command_for(InstallStep::Node);
    assert_eq!(cmd, "brew install node@22 && brew link --overwrite node@22");
}

#[test]
fn install_command_for_npm_is_verify_only() {
    // npm ships with node — the install step just verifies presence.
    assert_eq!(install_command_for(InstallStep::Npm), "npm --version");
}

#[test]
fn install_command_for_cli_tools_match_plan_table() {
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
