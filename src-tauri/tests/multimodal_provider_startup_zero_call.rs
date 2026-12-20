const TAURI_ENTRYPOINT: &str = include_str!("../src/lib.rs");
const APP_STATE: &str = include_str!("../src/state.rs");

#[test]
fn startup_does_not_construct_a_remote_multimodal_provider() {
    assert!(!TAURI_ENTRYPOINT.contains("GeminiMultimodalProvider::new"));
    assert!(!TAURI_ENTRYPOINT.contains("std::env::var(\"ORION_PROXY_URL\")"));
    assert!(!TAURI_ENTRYPOINT.contains("*guard = Some(Arc::new(provider))"));
    assert!(TAURI_ENTRYPOINT.contains(
        "Multimodal provider: deferred until explicit query-time use"
    ));
}

#[test]
fn multimodal_provider_slot_starts_empty() {
    assert!(APP_STATE.contains("multimodal_provider: RwLock::new(None)"));
}
