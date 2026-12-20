#[test]
fn reset_persists_and_invalidates_before_restart_ack() {
    let source = include_str!("../src/commands/device.rs");
    let transaction = source
        .find("restart_for_credential_mutation_and_wait(&app, move ||")
        .unwrap();
    let persist = source[transaction..].find("persist_device_id(").unwrap() + transaction;
    let clear = source[transaction..].find("clear_device_id_cache()").unwrap() + transaction;
    let success = source[transaction..].find("Ok(new_device_id)").unwrap() + transaction;
    assert!(transaction < persist && persist < clear && clear < success);
    assert!(source.contains("fs::rename(&temporary, path)"));
    assert!(source.contains("Failed to persist temporary device identity"));
    assert!(source.contains("Failed to atomically publish device identity"));
    assert!(source.contains("an untracked ephemeral identity is never returned"));
}
