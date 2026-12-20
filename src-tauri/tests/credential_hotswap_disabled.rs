#[test]
fn raw_credential_hotswap_producer_is_absent() {
    for source in [
        include_str!("../src/commands/auth.rs"),
        include_str!("../src/commands/credentials.rs"),
        include_str!("../src/commands/openrouter_oauth.rs"),
    ] {
        assert!(!source.contains("credentialsApply"));
        assert!(!source.contains("credentials_apply"));
        assert!(!source.contains("apply_credential_hotswap"));
    }
}

#[test]
fn generic_mutations_are_inside_the_serialized_restart_transaction() {
    let source = include_str!("../src/commands/credentials.rs");
    let set = source.split_once("pub async fn credentials_set(").unwrap().1
        .split_once("pub fn credentials_get_provider_status(").unwrap().0;
    let set_transaction = set.find("execute_credential_mutation_with_compensation(").unwrap();
    let set_write = set.find("vault::set_credential").unwrap();
    let set_await = set.find(".await;").unwrap();
    let set_success_audit = set.find("AuditAction::Set, true").unwrap();
    assert!(set_transaction < set_write && set_write < set_await && set_await < set_success_audit);

    let delete = source.split_once("pub async fn credentials_delete(").unwrap().1
        .split_once("pub async fn credentials_verify(").unwrap().0;
    let delete_transaction = delete.find("execute_credential_mutation_with_compensation(").unwrap();
    let delete_write = delete.find("vault::delete_credential").unwrap();
    let delete_await = delete.find(".await;").unwrap();
    let delete_success_audit = delete.find("AuditAction::Delete, true").unwrap();
    assert!(delete_transaction < delete_write && delete_write < delete_await && delete_await < delete_success_audit);

    let connector_set = source.split_once("pub async fn connector_credentials_set(").unwrap().1
        .split_once("pub async fn connector_credentials_delete(").unwrap().0;
    let connector_set_transaction = connector_set
        .find("execute_connector_mutation_with_compensation(").unwrap();
    let connector_set_write = connector_set.find("set_connector_credential").unwrap();
    let connector_set_await = connector_set.find(".await;").unwrap();
    let connector_set_success = connector_set.find("AuditAction::Set, true").unwrap();
    assert!(connector_set_transaction < connector_set_write
        && connector_set_write < connector_set_await
        && connector_set_await < connector_set_success);

    let connector_delete = source.split_once("pub async fn connector_credentials_delete(").unwrap().1
        .split_once("pub fn connector_credentials_get_status(").unwrap().0;
    let connector_delete_transaction = connector_delete
        .find("execute_connector_mutation_with_compensation(").unwrap();
    let connector_delete_write = connector_delete.find("delete_connector_credential").unwrap();
    let connector_delete_await = connector_delete.find(".await;").unwrap();
    let connector_delete_success = connector_delete.find("AuditAction::Delete, true").unwrap();
    assert!(connector_delete_transaction < connector_delete_write
        && connector_delete_write < connector_delete_await
        && connector_delete_await < connector_delete_success);

    let session_fallback = source.split_once("pub async fn credentials_session_fallback(").unwrap().1
        .split_once("// ---------------------------------------------------------------------------\n// Connector BYO-key commands")
        .unwrap().0;
    let fallback_transaction = session_fallback
        .find("restart_for_credential_mutation_with_compensation_and_wait(").unwrap();
    let fallback_write = session_fallback.find("add_session_fallback(&provider)").unwrap();
    let fallback_restore = session_fallback.find("remove_session_fallback(&provider)").unwrap();
    let fallback_await = session_fallback.find(".await?;").unwrap();
    assert!(fallback_transaction < fallback_write
        && fallback_write < fallback_restore
        && fallback_restore < fallback_await);
}

#[test]
fn failed_mutation_restores_prestate_before_recovery_generation() {
    let source = include_str!("../src/commands/credentials.rs");
    let transaction = source
        .split_once("pub(crate) async fn execute_credential_mutation_with_compensation")
        .unwrap().1
        .split_once("// ---------------------------------------------------------------------------\n// IPC output structs")
        .unwrap().0;
    let snapshot = transaction.find("snapshot_credential_mutation(db, provider)").unwrap();
    let mutation = transaction[snapshot..].find("mutation()").unwrap() + snapshot;
    let restore = transaction.find("restore_credential_mutation(db, provider, prior)").unwrap();
    assert!(snapshot < mutation && mutation < restore);
    assert!(transaction.contains("restart_for_credential_mutation_with_compensation_and_wait("));

    let restore_source = source
        .split_once("fn restore_credential_mutation(").unwrap().1
        .split_once("/// Execute one persistent credential mutation").unwrap().0;
    assert!(restore_source.contains("Some(secret) => credentials::vault::set_credential"));
    assert!(restore_source.contains("None => credentials::vault::delete_credential"));
    assert!(restore_source.contains("snapshot.source"));

    let auth = include_str!("../src/commands/auth.rs");
    let rollback_api = auth
        .split_once("pub async fn restart_for_credential_mutation_with_compensation_and_wait")
        .unwrap().1
        .split_once("async fn transition_auth_hosts_with_mutation_and_wait")
        .unwrap().0;
    let lock = rollback_api.find("lock_restart_transaction().await").unwrap();
    let first_transition = rollback_api
        .find("transition_auth_hosts_under_lock(app, true, mutation).await")
        .unwrap();
    let compensation = rollback_api.find("compensation()").unwrap();
    let recovery = rollback_api
        .find("transition_auth_hosts_under_lock(app, true, || Ok(())).await")
        .unwrap();
    assert!(lock < first_transition && first_transition < compensation && compensation < recovery);
    assert!(rollback_api.contains("compensation failed and execution remains fenced"));
    assert!(rollback_api.contains("recovery generation failed and execution remains fenced"));
}

#[test]
fn openrouter_withholds_success_until_transaction_readiness() {
    let source = include_str!("../src/commands/openrouter_oauth.rs");
    let flow = source.split_once("// 6. Persist key + source").unwrap().1;
    let transaction = flow.find("execute_credential_mutation_with_compensation(").unwrap();
    let write = flow.find("vault::set_credential").unwrap();
    let awaited = flow.find(".await?;").unwrap();
    let success = flow.find("success: true").unwrap();
    assert!(transaction < write && write < awaited && awaited < success);
    assert!(!flow.contains("restart_for_credential_change_and_wait(&app).await?"));
}
