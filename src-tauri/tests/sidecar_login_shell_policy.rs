#[test]
fn discovery_commands_are_zero_grant() {
    let config = include_str!("../src/sidecar/config.rs");
    assert!(config.contains("fn zero_grant_discovery_command"));
    assert!(config.contains("command.env_clear();"));
    let manager = include_str!("../src/sidecar/manager.rs");
    assert!(manager.contains("Command::new(\"where\")"));
    assert!(manager.contains(".env_clear()"));
}
