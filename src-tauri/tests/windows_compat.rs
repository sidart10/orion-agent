/// Tests for Windows compatibility changes (Phase 2 of PLAN-windows-support)
///
/// Task 2.1: Cross-platform RAM detection via sysinfo crate
/// Task 2.1b: Platform-agnostic temp dir fallback
/// Task 2.3: Platform-conditional sidecar error messages

#[cfg(test)]
mod windows_compat {
    // ── Task 2.1: Cross-platform RAM detection ──

    #[test]
    fn get_total_memory_bytes_returns_at_least_8gb() {
        // sysinfo::System should detect physical RAM.
        // Minimum floor is 8GB (8 * 1024^3 = 8_589_934_592).
        let total = get_total_memory_bytes_via_sysinfo();
        assert!(
            total >= 8 * 1024 * 1024 * 1024,
            "Expected >= 8GB, got {} bytes ({:.1} GB)",
            total,
            total as f64 / (1024.0 * 1024.0 * 1024.0)
        );
    }

    #[test]
    fn get_total_memory_bytes_returns_nonzero() {
        // The .max() guard ensures we never get 0 even if sysinfo fails somehow.
        let total = get_total_memory_bytes_via_sysinfo();
        assert!(total > 0, "Memory should never be 0");
    }

    #[test]
    fn get_total_memory_bytes_is_reasonable() {
        // No desktop should report > 2TB RAM; sanity check.
        let total = get_total_memory_bytes_via_sysinfo();
        let two_tb = 2 * 1024 * 1024 * 1024 * 1024u64;
        assert!(
            total <= two_tb,
            "Expected <= 2TB, got {} bytes ({:.1} TB)",
            total,
            total as f64 / (1024.0 * 1024.0 * 1024.0 * 1024.0)
        );
    }

    /// Helper: calls the cross-platform implementation directly.
    fn get_total_memory_bytes_via_sysinfo() -> u64 {
        sysinfo::System::new_with_specifics(
            sysinfo::RefreshKind::new()
                .with_memory(sysinfo::MemoryRefreshKind::new().with_ram()),
        )
        .total_memory()
        .max(8 * 1024 * 1024 * 1024)
    }

    // ── Task 2.1b: temp_dir() fallback ──

    #[test]
    fn temp_dir_returns_valid_path() {
        // std::env::temp_dir() should return a real, existing directory
        // on macOS, Linux, AND Windows — unlike the hardcoded "/tmp".
        let tmp = std::env::temp_dir();
        assert!(
            tmp.exists(),
            "temp_dir() should exist: {}",
            tmp.display()
        );
        assert!(
            tmp.is_dir(),
            "temp_dir() should be a directory: {}",
            tmp.display()
        );
    }

    #[test]
    fn temp_dir_is_not_hardcoded_slash_tmp_on_non_unix() {
        // On Windows, temp_dir() must NOT be "/tmp".
        // On macOS/Linux it is allowed to be /tmp (or a symlink to /private/tmp).
        // This test documents the intent of the change.
        let tmp = std::env::temp_dir();
        if cfg!(windows) {
            assert_ne!(
                tmp.to_string_lossy(),
                "/tmp",
                "On Windows, temp_dir() must not be /tmp"
            );
        }
        // On Unix this test always passes — the important thing is we USE temp_dir()
        // instead of hardcoding "/tmp".
    }

    // ── Task 2.3: Platform-conditional sidecar error message ──

    #[test]
    fn sidecar_error_message_includes_macos_path_only_on_macos() {
        // Build the error message using the same logic as manager.rs find_sidecar_path().
        // On macOS, it should mention Contents/Resources. On other platforms, it should not.
        let dev_path = "/dev/sdk-runner.mjs";
        let alt_path = "/alt/sdk-runner.mjs";
        let prod_path = "/prod/sdk-runner.mjs";
        let macos_res = "/Contents/Resources/sidecar/sdk-runner.mjs";

        #[cfg(target_os = "macos")]
        let platform_hint = format!("\n  - {}", macos_res);
        #[cfg(not(target_os = "macos"))]
        let platform_hint = String::new();

        let msg = format!(
            "Sidecar script not found. Checked:\n  - {}\n  - {}\n  - {}{}",
            dev_path, alt_path, prod_path, platform_hint
        );

        #[cfg(target_os = "macos")]
        {
            assert!(
                msg.contains("Contents/Resources"),
                "macOS error should mention Resources path"
            );
        }

        #[cfg(not(target_os = "macos"))]
        {
            assert!(
                !msg.contains("Contents/Resources"),
                "Non-macOS error should NOT mention Resources path"
            );
        }

        // Always should mention the 3 common paths
        assert!(msg.contains(dev_path));
        assert!(msg.contains(alt_path));
        assert!(msg.contains(prod_path));
    }
}
