#[test]
fn bot_mutation_waits_for_restart_before_success() {
    let source = include_str!("../src/commands/bot.rs");
    let configure = source.find("\"type\": \"configure\"").unwrap();
    let acknowledged = source.find("send_command_and_wait").unwrap();
    let restart = source.find("restart_for_credential_change_and_wait(&app).await?").unwrap();
    let success = source[restart..].find("Ok(())").unwrap() + restart;
    assert!(acknowledged < configure && configure < restart && restart < success);
    assert!(source.contains("telegram\" | \"discord"));

    let manager = include_str!("../src/sidecar/bot_service.rs");
    assert!(manager.contains("response.get(\"ok\").and_then(|value| value.as_bool()) == Some(true)"));
    assert!(manager.contains("bot mutation acknowledgement unavailable after 10 seconds"));
    assert!(manager.contains("requestId"));
}
