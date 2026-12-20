#[test]
fn trusted_builder_clears_and_rebuilds_the_environment() {
    let source = include_str!("../src/sidecar/config.rs");
    assert!(source.contains("pub(crate) struct HostCredentialExecutionViewV1"));
    assert!(source.contains("cmd.env_clear();"));
    assert!(source.contains("cmd.envs(view.fields.iter()"));
    for forbidden in ["DYLD_", "LD_PRELOAD", "NODE_OPTIONS"] {
        assert!(!source.contains(&format!("candidate.env(\"{forbidden}")));
    }
}

#[test]
fn every_host_root_uses_the_role_aware_builder() {
    for (source, role) in [
        (include_str!("../src/sidecar/registry/lifecycle.rs"), "HostLaunchRole::Registry"),
        (include_str!("../src/sidecar/manager.rs"), "HostLaunchRole::Manager"),
        (include_str!("../src/sidecar/cron_service.rs"), "HostLaunchRole::Cron"),
        (include_str!("../src/sidecar/bot_service.rs"), "HostLaunchRole::Bot"),
    ] {
        assert!(source.contains(role));
        assert_eq!(source.matches("configure_sidecar_env(").count(), 1);
        assert!(!source.contains(".env("), "launcher-local env write in {role}");
        assert!(!source.contains(".envs("), "launcher-local envs write in {role}");
    }
}

#[test]
fn registry_launcher_binds_the_exact_conversation_and_preserves_generation() {
    let source = include_str!("../src/sidecar/registry/lifecycle.rs");
    assert!(source.contains("HostLaunchRole::Registry {"));
    assert!(source.contains("conversation_id: conversation_id.to_string()"));
    assert!(source.contains("launch_view.generation"));
}
