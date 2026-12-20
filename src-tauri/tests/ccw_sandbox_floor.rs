//! ccw_sandbox_floor — Rust-side regression for F-002 CCW external CLI OS sandbox.
//!
//! Asserts the OS-level invariants that the vitest suite (IMPL-005) cannot
//! easily verify from JS-land:
//!   - macOS hosts have `sandbox-exec` on PATH (ships with the OS, but CI runners
//!     occasionally lack it under restricted PATH).
//!   - Linux hosts running the F-002 suite SHOULD have `bwrap` installed; if not
//!     the sandbox path correctly falls back to canUseTool — emit a warning so
//!     CI logs surface the gap instead of silently degrading.
//!   - Windows hosts skip the sandbox layer entirely (documented invariant).
//!   - `rg` (ripgrep) is required by `@carderne/sandbox-runtime` on every
//!     platform that uses the sandbox path; without it both engines fall back
//!     to the canUseTool prompt path.
//!
//! Run via: `cargo test --test ccw_sandbox_floor`
//!
//! Notes:
//!   - These are pure binary-presence assertions via `which` (or `where` on
//!     Windows). No Tauri / app code is touched.
//!   - The cross-language denyWrite-pattern drift guard is deferred per
//!     PLAN_VERIFICATION L1 — the TypeScript `tests/fixtures/sandbox-paths.spec.ts`
//!     already locks the invariant byte-for-byte; a Rust-side belt-and-suspenders
//!     re-implementation would require a brittle MJS/TS parser for non-trivial
//!     gain. The placeholder test below is `#[ignore]` with the deferral note.

use std::process::Command;

/// Cross-platform `which` shim: uses `which` on Unix, `where` on Windows.
/// Returns true iff the binary is found on PATH.
fn which(binary: &str) -> bool {
    #[cfg(target_family = "unix")]
    let cmd = "which";
    #[cfg(target_family = "windows")]
    let cmd = "where";

    Command::new(cmd)
        .arg(binary)
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

#[test]
#[cfg(target_os = "macos")]
fn macos_sandbox_exec_is_available() {
    assert!(
        which("sandbox-exec"),
        "sandbox-exec MUST be on PATH for F-002 sandbox enforcement on macOS. \
         It ships with macOS at /usr/bin/sandbox-exec — if this fails, the test \
         host has a restricted PATH that excludes /usr/bin."
    );
}

#[test]
#[cfg(target_os = "linux")]
fn linux_bwrap_is_available_or_skip() {
    // bwrap (bubblewrap) is required by @carderne/sandbox-runtime on Linux.
    // If missing, F-002 falls back to the canUseTool prompt path — correct
    // behavior, but CI runners should install bubblewrap for full coverage.
    if !which("bwrap") {
        eprintln!(
            "WARNING: bwrap not installed — F-002 sandbox path will fall back to \
             canUseTool on this Linux host. Install via `apt install bubblewrap` \
             (Debian/Ubuntu) or `dnf install bubblewrap` (Fedora/RHEL) for full \
             sandbox coverage in CI."
        );
    }
    // Intentional: do not fail. Sandbox-unavailable fallback is a documented
    // invariant in IMPL-004 (canUseTool prompt + cron auto-deny).
}

#[test]
#[cfg(target_os = "windows")]
fn windows_skips_sandbox() {
    // Windows has NO OS-level sandbox primitive equivalent to sandbox-exec /
    // bwrap. F-002's contract on Windows: `isSandboxAvailable()` returns false,
    // the executor.mjs sandbox branch is skipped, and the canUseTool prompt
    // path (IMPL-004) takes over (auto-deny if canUseTool === undefined, i.e.
    // cron mode). This test asserts the platform-detection cfg gate reaches
    // here — actual canUseTool behavior is covered by IMPL-005 vitest.
    assert!(
        cfg!(target_os = "windows"),
        "Windows-only cfg gate must be reachable on Windows hosts."
    );
}

#[test]
fn ripgrep_present() {
    // @carderne/sandbox-runtime depends on `rg` being on PATH on every
    // platform where the sandbox path is taken (macOS + Linux). Without it
    // both engines (Claude SDK Bash + Pi tools + IMPL-002 CCW CLI wrap)
    // silently degrade to the canUseTool prompt path. This is functional
    // but defeats the F-002 invariant for CI; assert hard so missing rg
    // is loud, not silent.
    assert!(
        which("rg"),
        "ripgrep (rg) MUST be on PATH for sandbox-runtime to function. \
         Install via `brew install ripgrep` (macOS) or `apt install ripgrep` \
         (Debian/Ubuntu). Without it, F-002 falls back to canUseTool prompts \
         and the sandbox layer is bypassed."
    );
}

#[test]
#[ignore = "Deferred per PLAN_VERIFICATION L1 — TS-side sandbox-paths.spec.ts already \
            locks denyWrite drift byte-for-byte. A Rust-side belt-and-suspenders parser \
            for MJS BUILTIN_DEFAULTS would be brittle for marginal additional safety."]
fn denywrite_pattern_drift_guard() {
    // Intentional no-op placeholder. See doc-string above.
    //
    // Future activation: parse `src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs`
    // BUILTIN_DEFAULTS().filesystem.denyWrite array and `tests/fixtures/sandbox-paths.ts`
    // DENY_WRITE_PATTERNS export; assert byte-for-byte equality. Requires a stable
    // MJS literal parser — defer until the TS-side guard breaks first.
}
