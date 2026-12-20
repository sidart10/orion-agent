//! Non-executable, cross-target wiring diagnostic for Ticket 3B-A2.1b.
//!
//! This intentionally does not claim Windows behavior proof. The real proof is
//! the `cfg(windows)` parent + descendant + Job test in `host_process.rs`, run
//! by Windows CI. This local test only keeps the unavailable Windows branch
//! visibly RED until its required primitives and single combined flag set land.

const HOST_PROCESS: &str = include_str!("../src/sidecar/host_process.rs");

#[test]
fn windows_job_wiring_source_diagnostic_is_not_behavior_proof() {
    let combined_flags = "CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW";
    assert_eq!(
        HOST_PROCESS.matches(combined_flags).count(),
        1,
        "Windows spawn must apply all three creation flags in one expression exactly once"
    );
    for required_api in [
        "CreateJobObjectW",
        "AssignProcessToJobObject",
        "TerminateJobObject",
        "ResumeThread",
    ] {
        assert!(
            HOST_PROCESS.contains(required_api),
            "missing Windows Job primitive: {required_api}"
        );
    }
    assert!(
        HOST_PROCESS.contains("OwnedHandle"),
        "the actor must own the same RAII Job handle assigned before adoption"
    );
    assert!(
        !HOST_PROCESS.contains("child.as_raw_handle()"),
        "Tokio Child exposes raw_handle() on Windows, not as_raw_handle()"
    );
    assert!(
        !HOST_PROCESS.contains("CompareObjectHandles"),
        "Windows lifecycle proof must not depend on CompareObjectHandles load-time imports"
    );
    assert!(
        !HOST_PROCESS.contains(r#"kind = "raw-dylib""#),
        "Windows lifecycle proof must not use raw-dylib imports in test-only FFI"
    );
    assert!(
        HOST_PROCESS.contains("if assigned_job != empty.raw_job"),
        "Windows lifecycle proof must reject assigned Job raw-handle drift before child adoption"
    );
    assert!(
        HOST_PROCESS.contains("IsProcessInJob(parent.0, empty.job.0, &mut in_job)"),
        "Windows lifecycle proof must prove parent membership through the pre-verified Job handle"
    );
    assert!(
        HOST_PROCESS.contains("active_job_processes(&empty.job)"),
        "Windows lifecycle proof must audit Job accounting through the pre-verified Job handle"
    );
    assert!(
        HOST_PROCESS.contains("job: empty.job,"),
        "Windows lifecycle proof must carry the pre-verified Job handle into the verified fixture"
    );
    assert!(
        !HOST_PROCESS.contains("taskkill"),
        "Job termination must not shell out to taskkill"
    );
}
