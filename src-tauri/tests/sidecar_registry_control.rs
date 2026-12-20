const REGISTRY: &str = include_str!("../src/sidecar/registry/mod.rs");
const HANDLE: &str = include_str!("../src/sidecar/registry/handle.rs");

#[test]
fn sidecar_registry_query_and_control_identity_are_separate() {
    assert!(REGISTRY.contains("pub struct QueryLeaseGuard"));
    assert!(REGISTRY.contains("pub async fn acquire_query_lease("));
    assert!(REGISTRY.contains("pub async fn release_query_lease("));
    assert!(REGISTRY.contains("pub async fn send_control_and_wait("));
    assert!(HANDLE.contains("pub struct QueryLease"));
    assert!(HANDLE.contains("active_query_lease: Option<QueryLease>"));
    assert!(HANDLE.contains("pending_responses: PendingResponseMap"));
}

#[test]
fn sidecar_registry_control_wait_never_claims_or_releases_a_query() {
    let control_start = REGISTRY
        .find("pub async fn send_control_and_wait(")
        .expect("control wait method");
    let control_end = REGISTRY[control_start..]
        .find("/// Backwards-compatible method name")
        .map(|offset| control_start + offset)
        .expect("control wait method boundary");
    let control_method = &REGISTRY[control_start..control_end];

    assert!(!control_method.contains("set_active_request"));
    assert!(!control_method.contains("acquire_query_lease"));
    assert!(!control_method.contains("release_query_lease"));
    assert!(!control_method.contains("sidecars.read().await"));
    assert!(control_method.contains("handle.control_transport()?"));
}

#[test]
fn sidecar_registry_waiters_are_bounded_and_timeout_is_indeterminate() {
    assert!(HANDLE.contains("const MAX_PENDING_CONTROL_RESPONSES: usize = 256"));
    assert!(HANDLE.contains("CONTROL_WAITERS_FULL"));
    assert!(HANDLE.contains("CONTROL_DUPLICATE_IN_FLIGHT"));
    assert!(HANDLE.contains("CONTROL_ID_REUSE"));
    assert!(HANDLE.contains("CONTROL_INDETERMINATE"));
}
