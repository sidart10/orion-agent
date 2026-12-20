#[test]
fn auth_commands_await_the_generation_barrier() {
    let source = include_str!("../src/commands/auth.rs");
    let set = source
        .split_once("pub async fn set_firebase_auth(")
        .unwrap()
        .1
        .split_once("pub async fn clear_firebase_auth(")
        .unwrap()
        .0;
    let clear = source
        .split_once("pub async fn clear_firebase_auth(")
        .unwrap()
        .1
        .split_once("pub fn get_firebase_token()")
        .unwrap()
        .0;

    for (command, desired_signed_in) in [(set, "true"), (clear, "false")] {
        let correlation = command
            .find("AuthLifecycleCorrelation::from_binding")
            .unwrap();
        let transaction = command.find("run_owned_restart_transaction").unwrap();
        let transition = command
            .find("transition_auth_hosts_with_compensation_under_lock_and_correlation")
            .unwrap();
        let restore = command.find("restore_auth_state(prior)").unwrap();
        let receipt = command.find("AuthLifecycleReceipt::from_outcome").unwrap();

        assert!(correlation < transaction && transaction < transition);
        assert!(transition < restore && restore < receipt);
        assert!(command.contains(&format!(
            "{desired_signed_in},\n            prior_signed_in,"
        )));
        assert!(command.contains("recovery_correlation"));
        assert!(command.contains("requested_generation"));
    }

    // The shared transition is the execution-birth barrier for both commands:
    // fence the registry and extractor, reach exact-Terminal for eager roots,
    // mutate, prepare/activate replacements, then reopen and acknowledge Ready.
    let barrier = source
        .split_once("async fn transition_auth_hosts_under_lock_with_ready_precommit")
        .unwrap()
        .1
        .split_once("#[cfg(test)]")
        .unwrap()
        .0;
    let registry_fence = barrier.find(".drain_for_restart()").unwrap();
    let extractor_fence = barrier
        .find("fence_advance_and_drain_node_extractors()")
        .unwrap();
    let manager_terminal = barrier.find("host.stop()").unwrap();
    let cron_terminal = barrier
        .find("CronServiceManager::shutdown_managed")
        .unwrap();
    let bot_terminal = barrier.find("BotServiceManager::shutdown_managed").unwrap();
    let mutation = barrier.find("mutation().map_err").unwrap();
    let cron_prepare = barrier
        .find("CronServiceManager::prepare_for_activation")
        .unwrap();
    let bot_prepare = barrier
        .find("BotServiceManager::prepare_for_activation")
        .unwrap();
    let cron_activate = barrier
        .find("CronServiceManager::activate_prepared")
        .unwrap();
    let bot_activate = barrier
        .find("BotServiceManager::activate_prepared")
        .unwrap();
    let registry_reopen = barrier.find(".reopen_after").unwrap();
    let extractor_reopen = barrier.find("reopen_node_extractors_after(").unwrap();
    let ready_event = barrier
        .find("let result = ready_precommit(app, generation);")
        .unwrap();
    let ready = barrier
        .find("Ok(CredentialLifecycleOutcome::ready(generation))")
        .unwrap();

    assert!(registry_fence < extractor_fence);
    assert!(
        extractor_fence < manager_terminal
            && manager_terminal < cron_terminal
            && cron_terminal < bot_terminal
            && bot_terminal < mutation
    );
    assert!(
        mutation < cron_prepare
            && cron_prepare < bot_prepare
            && bot_prepare < cron_activate
            && cron_activate < bot_activate
    );
    assert!(
        bot_activate < registry_reopen
            && registry_reopen < extractor_reopen
            && extractor_reopen < ready_event
            && ready_event < ready
    );
    assert!(!barrier.contains("begin_node_extractor_shutdown()"));
    assert!(!barrier.contains("advance_node_extractor_generation()"));
    assert!(!barrier.contains("enable_node_extractor_generation()"));
}
