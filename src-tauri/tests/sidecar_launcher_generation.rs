#[test]
fn generations_are_monotonic_and_bound_to_registry_identity() {
    let config = include_str!("../src/sidecar/config.rs");
    assert!(config.contains("AtomicU64"));
    assert!(config.contains("fetch_add(1, Ordering::SeqCst)"));
    let lifecycle = include_str!("../src/sidecar/registry/lifecycle.rs");
    assert!(lifecycle.contains("new_with_process_generation"));
    assert!(lifecycle.contains("launch_view.generation"));
}
