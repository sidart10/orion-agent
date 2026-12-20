//! Tests for CLI Tool Installer — Phase 1 (Rust backend)
//!
//! Tests cover: catalog filtering, asset resolution, version parsing,
//! error summarization, registry load/save, and archive extraction.

use std::io::Write;
use tempfile::TempDir;

// ── Module under test ──
use orion_butler_lib::commands::cli_tools::*;

// ══════════════════════════════════════════════════════════════════
// Catalog Tests
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_catalog_returns_ten_tools() {
    // 5 native utilities + 5 delegation CLIs (added 2026-06-12).
    let catalog = get_tool_catalog_internal();
    assert_eq!(
        catalog.len(),
        10,
        "Catalog should have 5 native + 5 delegation tools"
    );
}

#[test]
fn test_catalog_slugs() {
    let catalog = get_tool_catalog_internal();
    let slugs: Vec<&str> = catalog.iter().map(|t| t.slug.as_str()).collect();
    assert!(slugs.contains(&"remindctl"), "Missing remindctl");
    assert!(slugs.contains(&"memo"), "Missing memo");
    assert!(slugs.contains(&"imsg"), "Missing imsg");
    assert!(slugs.contains(&"peekaboo"), "Missing peekaboo");
    assert!(slugs.contains(&"summarize"), "Missing summarize");
    // Delegation CLIs (External install method — never Orion-installed).
    for slug in ["gemini", "codex", "claude", "qwen", "opencode"] {
        assert!(slugs.contains(&slug), "Missing delegation CLI {slug}");
    }
}

#[test]
fn test_catalog_categories() {
    let catalog = get_tool_catalog_internal();
    let apple_count = catalog
        .iter()
        .filter(|t| matches!(t.category, ToolCategory::Apple))
        .count();
    let web_count = catalog
        .iter()
        .filter(|t| matches!(t.category, ToolCategory::Web))
        .count();
    let utility_count = catalog
        .iter()
        .filter(|t| matches!(t.category, ToolCategory::Utility))
        .count();
    assert_eq!(apple_count, 3, "Should have 3 Apple tools");
    assert_eq!(web_count, 1, "Should have 1 Web tool");
    assert_eq!(utility_count, 1, "Should have 1 Utility tool");
}

#[test]
fn test_catalog_platform_filtering() {
    let catalog = get_tool_catalog_internal();
    let cross_platform: Vec<&str> = catalog
        .iter()
        .filter(|t| matches!(t.platform, ToolPlatform::CrossPlatform))
        .map(|t| t.slug.as_str())
        .collect();
    // summarize + the 5 cross-platform delegation CLIs.
    assert_eq!(
        cross_platform,
        vec!["summarize", "gemini", "codex", "claude", "qwen", "opencode"]
    );

    let macos_only: Vec<&str> = catalog
        .iter()
        .filter(|t| matches!(t.platform, ToolPlatform::MacosOnly))
        .map(|t| t.slug.as_str())
        .collect();
    assert_eq!(macos_only.len(), 4);
}

#[test]
fn test_memo_is_python_package() {
    let catalog = get_tool_catalog_internal();
    let memo = catalog.iter().find(|t| t.slug == "memo").unwrap();
    assert!(
        matches!(memo.install_method, InstallMethod::PythonPackage { .. }),
        "memo should use PythonPackage install method"
    );
}

#[test]
fn test_remindctl_has_permissions() {
    let catalog = get_tool_catalog_internal();
    let tool = catalog.iter().find(|t| t.slug == "remindctl").unwrap();
    assert_eq!(tool.macos_permissions.len(), 1);
    assert!(tool.macos_permissions[0]
        .name
        .contains("Reminders"));
}

#[test]
fn test_peekaboo_has_two_permissions() {
    let catalog = get_tool_catalog_internal();
    let tool = catalog.iter().find(|t| t.slug == "peekaboo").unwrap();
    assert_eq!(tool.macos_permissions.len(), 2);
    let names: Vec<&str> = tool
        .macos_permissions
        .iter()
        .map(|p| p.name.as_str())
        .collect();
    assert!(names.contains(&"Screen Recording"));
    assert!(names.contains(&"Accessibility"));
}

// ══════════════════════════════════════════════════════════════════
// Asset Resolution Tests
// ══════════════════════════════════════════════════════════════════

fn make_asset(name: &str, url: &str, size: u64) -> GithubAsset {
    GithubAsset {
        name: name.to_string(),
        browser_download_url: url.to_string(),
        size,
    }
}

#[test]
fn test_pick_release_asset_macos_arm64() {
    let assets = vec![
        make_asset("tool-linux-amd64.tar.gz", "https://example.com/linux", 100),
        make_asset(
            "tool-macos-arm64.tar.gz",
            "https://example.com/macos-arm",
            200,
        ),
        make_asset(
            "tool-macos-x86_64.tar.gz",
            "https://example.com/macos-x86",
            200,
        ),
    ];
    let result = pick_release_asset(&assets, "macos", "aarch64").unwrap();
    assert_eq!(result.name, "tool-macos-arm64.tar.gz");
}

#[test]
fn test_pick_release_asset_macos_universal() {
    let assets = vec![
        make_asset(
            "tool-macos-universal.tar.gz",
            "https://example.com/universal",
            300,
        ),
        make_asset(
            "tool-macos-arm64.tar.gz",
            "https://example.com/arm",
            200,
        ),
    ];
    let result = pick_release_asset(&assets, "macos", "aarch64").unwrap();
    assert_eq!(
        result.name, "tool-macos-universal.tar.gz",
        "Universal should be preferred"
    );
}

#[test]
fn test_pick_release_asset_filters_gui_installers() {
    let assets = vec![
        make_asset("tool.dmg", "https://example.com/dmg", 500),
        make_asset("tool.pkg", "https://example.com/pkg", 400),
        make_asset("tool.msi", "https://example.com/msi", 300),
        make_asset(
            "tool-darwin-arm64.tar.gz",
            "https://example.com/tar",
            100,
        ),
    ];
    let result = pick_release_asset(&assets, "macos", "aarch64").unwrap();
    assert_eq!(result.name, "tool-darwin-arm64.tar.gz");
}

#[test]
fn test_pick_release_asset_darwin_keyword() {
    let assets = vec![
        make_asset(
            "tool-darwin-aarch64.zip",
            "https://example.com/darwin",
            200,
        ),
        make_asset(
            "tool-linux-amd64.tar.gz",
            "https://example.com/linux",
            100,
        ),
    ];
    let result = pick_release_asset(&assets, "macos", "aarch64").unwrap();
    assert_eq!(result.name, "tool-darwin-aarch64.zip");
}

#[test]
fn test_pick_release_asset_windows() {
    let assets = vec![
        make_asset(
            "tool-windows-x64.zip",
            "https://example.com/win",
            200,
        ),
        make_asset(
            "tool-macos-arm64.tar.gz",
            "https://example.com/mac",
            200,
        ),
    ];
    let result = pick_release_asset(&assets, "windows", "x86_64").unwrap();
    assert_eq!(result.name, "tool-windows-x64.zip");
}

#[test]
fn test_pick_release_asset_no_matching_platform() {
    let assets = vec![make_asset(
        "tool-linux-amd64.tar.gz",
        "https://example.com/linux",
        100,
    )];
    let result = pick_release_asset(&assets, "macos", "aarch64");
    assert!(result.is_err(), "Should error when no matching platform");
}

#[test]
fn test_pick_release_asset_exe_filtered() {
    let assets = vec![
        make_asset("tool-setup.exe", "https://example.com/exe", 500),
        make_asset(
            "tool-windows-x64.zip",
            "https://example.com/zip",
            200,
        ),
    ];
    let result = pick_release_asset(&assets, "windows", "x86_64").unwrap();
    assert_eq!(result.name, "tool-windows-x64.zip");
}

#[test]
fn test_pick_release_asset_osx_keyword() {
    let assets = vec![
        make_asset(
            "tool-osx-universal.tar.gz",
            "https://example.com/osx",
            200,
        ),
    ];
    let result = pick_release_asset(&assets, "macos", "aarch64").unwrap();
    assert_eq!(result.name, "tool-osx-universal.tar.gz");
}

// ── Wheel asset resolution ──

#[test]
fn test_pick_wheel_asset_finds_whl() {
    let assets = vec![
        make_asset(
            "memo-1.0.0.tar.gz",
            "https://example.com/tar",
            100,
        ),
        make_asset(
            "memo-1.0.0-py3-none-any.whl",
            "https://example.com/whl",
            50,
        ),
    ];
    let result = pick_wheel_asset(&assets).unwrap();
    assert!(result.name.ends_with(".whl"));
}

#[test]
fn test_pick_wheel_asset_no_whl() {
    let assets = vec![make_asset(
        "memo-1.0.0.tar.gz",
        "https://example.com/tar",
        100,
    )];
    let result = pick_wheel_asset(&assets);
    assert!(result.is_err(), "Should error when no .whl found");
}

// ══════════════════════════════════════════════════════════════════
// Version Parsing Tests
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_parse_version_simple() {
    let v = parse_version_output("tool 1.2.3\nmore text");
    assert_eq!(v, Some("1.2.3".to_string()));
}

#[test]
fn test_parse_version_with_prefix() {
    let v = parse_version_output("v2.0.1-beta");
    assert_eq!(v, Some("2.0.1-beta".to_string()));
}

#[test]
fn test_parse_version_no_match() {
    let v = parse_version_output("no version here");
    assert_eq!(v, None);
}

#[test]
fn test_parse_version_multiline() {
    let v = parse_version_output("remindctl version 0.5.0\nCopyright 2024");
    assert_eq!(v, Some("0.5.0".to_string()));
}

#[test]
fn test_parse_version_prerelease() {
    let v = parse_version_output("summarize 1.0.0-rc.1");
    assert_eq!(v, Some("1.0.0-rc.1".to_string()));
}

// ══════════════════════════════════════════════════════════════════
// Error Summarization Tests
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_summarize_install_error_finds_error_line() {
    let stderr = "Downloading...\nExtracting...\nerror: permission denied for /usr/bin\nDone.";
    let summary = summarize_install_error(stderr);
    assert!(summary.contains("permission denied"));
}

#[test]
fn test_summarize_install_error_finds_failed_line() {
    let stderr = "Step 1 OK\nFailed to fetch release\nStep 3";
    let summary = summarize_install_error(stderr);
    assert!(summary.contains("Failed to fetch"));
}

#[test]
fn test_summarize_install_error_truncates() {
    let long_error = format!("error: {}", "x".repeat(300));
    let summary = summarize_install_error(&long_error);
    assert!(
        summary.len() <= 200,
        "Summary should be truncated to 200 chars, got {}",
        summary.len()
    );
}

#[test]
fn test_summarize_install_error_fallback() {
    let stderr = "some output\nwith no errors\nmentioned";
    let summary = summarize_install_error(stderr);
    // Should return last line or trimmed version
    assert!(!summary.is_empty());
}

// ══════════════════════════════════════════════════════════════════
// Registry Load/Save Tests
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_load_registry_empty_dir() {
    let tmp = TempDir::new().unwrap();
    let registry = load_registry(tmp.path());
    assert!(registry.tools.is_empty());
    assert!(registry.last_update_check.is_none());
}

#[test]
fn test_save_and_load_registry() {
    let tmp = TempDir::new().unwrap();
    let tools_dir = tmp.path().join("tools");
    std::fs::create_dir_all(&tools_dir).unwrap();

    let mut registry = ToolRegistry {
        tools: vec![InstalledTool {
            slug: "remindctl".to_string(),
            version: "1.0.0".to_string(),
            installed_at: "2026-03-21T00:00:00Z".to_string(),
            binary_path: "/usr/local/bin/remindctl".to_string(),
            source: InstalledSource::Managed,
            sha256: Some("abc123".to_string()),
            installed_by: Vec::new(),
            user_installed: false,
        }],
        last_update_check: Some("2026-03-21".to_string()),
        hidden_tools: vec![],
        disabled_tools: vec![],
    };

    save_registry(tmp.path(), &registry).unwrap();
    let loaded = load_registry(tmp.path());
    assert_eq!(loaded.tools.len(), 1);
    assert_eq!(loaded.tools[0].slug, "remindctl");
    assert_eq!(loaded.tools[0].version, "1.0.0");
    assert_eq!(loaded.last_update_check, Some("2026-03-21".to_string()));
}

#[test]
fn test_load_registry_corrupt_json() {
    let tmp = TempDir::new().unwrap();
    let tools_dir = tmp.path().join("tools");
    std::fs::create_dir_all(&tools_dir).unwrap();
    let reg_path = tools_dir.join("registry.json");
    std::fs::write(&reg_path, "not valid json{{{").unwrap();

    let registry = load_registry(tmp.path());
    // Should return empty rather than error
    assert!(registry.tools.is_empty());
}

// ══════════════════════════════════════════════════════════════════
// Archive Extraction Tests
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_extract_tar_gz() {
    let tmp = TempDir::new().unwrap();
    let archive_path = tmp.path().join("test.tar.gz");
    let dest_dir = tmp.path().join("out");
    std::fs::create_dir_all(&dest_dir).unwrap();

    // Create a valid tar.gz with a file named "mytool"
    {
        let file = std::fs::File::create(&archive_path).unwrap();
        let enc = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut tar_builder = tar::Builder::new(enc);

        let content = b"#!/bin/sh\necho hello";
        let mut header = tar::Header::new_gnu();
        header.set_path("mytool").unwrap();
        header.set_size(content.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        tar_builder.append(&header, &content[..]).unwrap();
        tar_builder.finish().unwrap();
    }

    let result = extract_binary(&archive_path, "mytool", &dest_dir);
    assert!(result.is_ok(), "Extract should succeed: {:?}", result);
    let binary_path = result.unwrap();
    assert!(binary_path.exists(), "Binary should exist at extracted path");
}

#[test]
fn test_extract_tar_gz_nested() {
    let tmp = TempDir::new().unwrap();
    let archive_path = tmp.path().join("test.tar.gz");
    let dest_dir = tmp.path().join("out");
    std::fs::create_dir_all(&dest_dir).unwrap();

    // Create tar.gz with binary inside a subdirectory
    {
        let file = std::fs::File::create(&archive_path).unwrap();
        let enc = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut tar_builder = tar::Builder::new(enc);

        let content = b"#!/bin/sh\necho nested";
        let mut header = tar::Header::new_gnu();
        header.set_path("release-v1/bin/mytool").unwrap();
        header.set_size(content.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        tar_builder.append(&header, &content[..]).unwrap();
        tar_builder.finish().unwrap();
    }

    let result = extract_binary(&archive_path, "mytool", &dest_dir);
    assert!(result.is_ok(), "Extract nested should succeed: {:?}", result);
}

#[test]
fn test_extract_zip() {
    let tmp = TempDir::new().unwrap();
    let archive_path = tmp.path().join("test.zip");
    let dest_dir = tmp.path().join("out");
    std::fs::create_dir_all(&dest_dir).unwrap();

    // Create a valid zip with a binary
    {
        let file = std::fs::File::create(&archive_path).unwrap();
        let mut zip_writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        zip_writer.start_file("mytool", options).unwrap();
        zip_writer.write_all(b"#!/bin/sh\necho hello").unwrap();
        zip_writer.finish().unwrap();
    }

    let result = extract_binary(&archive_path, "mytool", &dest_dir);
    assert!(result.is_ok(), "Zip extract should succeed: {:?}", result);
    let binary_path = result.unwrap();
    assert!(binary_path.exists());
}

#[test]
fn test_extract_zip_nested() {
    let tmp = TempDir::new().unwrap();
    let archive_path = tmp.path().join("test.zip");
    let dest_dir = tmp.path().join("out");
    std::fs::create_dir_all(&dest_dir).unwrap();

    {
        let file = std::fs::File::create(&archive_path).unwrap();
        let mut zip_writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        zip_writer.start_file("release/bin/mytool", options).unwrap();
        zip_writer.write_all(b"#!/bin/sh\necho nested").unwrap();
        zip_writer.finish().unwrap();
    }

    let result = extract_binary(&archive_path, "mytool", &dest_dir);
    assert!(result.is_ok(), "Nested zip extract should succeed: {:?}", result);
}

#[test]
fn test_extract_binary_not_found_in_archive() {
    let tmp = TempDir::new().unwrap();
    let archive_path = tmp.path().join("test.tar.gz");
    let dest_dir = tmp.path().join("out");
    std::fs::create_dir_all(&dest_dir).unwrap();

    // Create tar.gz with a different file name
    {
        let file = std::fs::File::create(&archive_path).unwrap();
        let enc = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut tar_builder = tar::Builder::new(enc);

        let content = b"data";
        let mut header = tar::Header::new_gnu();
        header.set_path("othertool").unwrap();
        header.set_size(content.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        tar_builder.append(&header, &content[..]).unwrap();
        tar_builder.finish().unwrap();
    }

    let result = extract_binary(&archive_path, "mytool", &dest_dir);
    assert!(
        result.is_err(),
        "Should error when binary not found in archive"
    );
}

// ══════════════════════════════════════════════════════════════════
// Serde Serialization Tests
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_tool_definition_serializes_camel_case() {
    let catalog = get_tool_catalog_internal();
    let tool = &catalog[0];
    let json = serde_json::to_value(tool).unwrap();
    // Should use camelCase keys
    assert!(json.get("binaryName").is_some(), "Should have binaryName");
    assert!(
        json.get("displayName").is_some(),
        "Should have displayName"
    );
    assert!(
        json.get("githubRepo").is_some(),
        "Should have githubRepo"
    );
    assert!(
        json.get("installMethod").is_some(),
        "Should have installMethod"
    );
    assert!(
        json.get("versionFlag").is_some(),
        "Should have versionFlag"
    );
    assert!(
        json.get("iconifyIcon").is_some(),
        "Should have iconifyIcon"
    );
    assert!(
        json.get("fallbackIcon").is_some(),
        "Should have fallbackIcon"
    );
    assert!(
        json.get("identityKeyword").is_some(),
        "Should have identityKeyword"
    );
    assert!(
        json.get("macosPermissions").is_some(),
        "Should have macosPermissions"
    );
}

#[test]
fn test_install_progress_serializes_camel_case() {
    let progress = ToolInstallProgress {
        slug: "test".to_string(),
        stage: "downloading".to_string(),
        percent: 50,
        message: "Downloading...".to_string(),
    };
    let json = serde_json::to_value(&progress).unwrap();
    assert!(json.get("slug").is_some());
    assert!(json.get("stage").is_some());
    assert!(json.get("percent").is_some());
    assert!(json.get("message").is_some());
}

#[test]
fn test_discovered_tool_serializes_camel_case() {
    let tool = DiscoveredTool {
        slug: "remindctl".to_string(),
        installed: true,
        version: Some("1.0.0".to_string()),
        source: Some(InstalledSource::Managed),
        binary_path: Some("/usr/bin/remindctl".to_string()),
        latest_version: None,
        update_available: false,
    };
    let json = serde_json::to_value(&tool).unwrap();
    assert!(json.get("binaryPath").is_some(), "Should have binaryPath");
    assert!(
        json.get("latestVersion").is_some(),
        "Should have latestVersion"
    );
    assert!(
        json.get("updateAvailable").is_some(),
        "Should have updateAvailable"
    );
}

#[test]
fn test_category_enum_serializes_lowercase() {
    let json = serde_json::to_value(ToolCategory::Apple).unwrap();
    // Should be "apple" (camelCase rename_all)
    assert!(json.is_string());
}

#[test]
fn test_installed_source_serializes() {
    let managed = serde_json::to_value(InstalledSource::Managed).unwrap();
    let system = serde_json::to_value(InstalledSource::SystemPath).unwrap();
    assert!(managed.is_string());
    assert!(system.is_string());
    assert_ne!(managed, system);
}

// ══════════════════════════════════════════════════════════════════
// Security: URL Validation Tests (Fix 0.7)
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_validate_download_url_github_release() {
    assert!(validate_download_url(
        "https://github.com/user/repo/releases/download/v1.0/tool.tar.gz"
    )
    .is_ok());
}

#[test]
fn test_validate_download_url_github_objects() {
    assert!(validate_download_url(
        "https://objects.githubusercontent.com/github-production-release-asset-2e65be/abc123"
    )
    .is_ok());
}

#[test]
fn test_validate_download_url_github_releases_cdn() {
    assert!(validate_download_url(
        "https://github-releases.githubusercontent.com/123/456/abc.tar.gz"
    )
    .is_ok());
}

#[test]
fn test_validate_download_url_rejects_http() {
    let result = validate_download_url(
        "http://github.com/user/repo/releases/download/v1.0/tool.tar.gz",
    );
    assert!(result.is_err());
    assert!(result.unwrap_err().contains("HTTPS"));
}

#[test]
fn test_validate_download_url_rejects_unknown_host() {
    let result = validate_download_url("https://evil.example.com/malware.tar.gz");
    assert!(result.is_err());
    assert!(result.unwrap_err().contains("not in allowlist"));
}

#[test]
fn test_validate_download_url_rejects_subdomain_spoof() {
    // "github.com.evil.com" should NOT be allowed
    let result = validate_download_url("https://github.com.evil.com/malware.tar.gz");
    assert!(result.is_err());
}

#[test]
fn test_validate_download_url_rejects_invalid_url() {
    let result = validate_download_url("not-a-url");
    assert!(result.is_err());
    assert!(result.unwrap_err().contains("Invalid download URL"));
}

#[test]
fn test_validate_download_url_rejects_ftp() {
    let result = validate_download_url("ftp://github.com/file.tar.gz");
    assert!(result.is_err());
}

#[test]
fn test_validate_download_url_rejects_data_uri() {
    let result = validate_download_url("data:text/plain;base64,SGVsbG8=");
    assert!(result.is_err());
}

// ══════════════════════════════════════════════════════════════════
// Security: Path Containment Tests (Fix 0.3)
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_uninstall_path_containment_blocks_outside_tools_dir() {
    // Simulate what the uninstall function does:
    // Create a tools_dir and a binary path OUTSIDE it, then verify starts_with fails
    let tmp = TempDir::new().unwrap();
    let tools_dir = tmp.path().join("tools");
    let outside_dir = tmp.path().join("outside");
    std::fs::create_dir_all(&tools_dir).unwrap();
    std::fs::create_dir_all(&outside_dir).unwrap();

    let evil_path = outside_dir.join("important_file");
    std::fs::write(&evil_path, "do not delete").unwrap();

    let canonical_tools = tools_dir.canonicalize().unwrap();
    let canonical_binary = evil_path.canonicalize().unwrap();

    assert!(
        !canonical_binary.starts_with(&canonical_tools),
        "Path outside tools_dir must NOT pass containment check"
    );
}

#[test]
fn test_uninstall_path_containment_allows_inside_tools_dir() {
    let tmp = TempDir::new().unwrap();
    let tools_dir = tmp.path().join("tools");
    std::fs::create_dir_all(&tools_dir).unwrap();

    let binary_path = tools_dir.join("my-tool");
    std::fs::write(&binary_path, "binary").unwrap();

    let canonical_tools = tools_dir.canonicalize().unwrap();
    let canonical_binary = binary_path.canonicalize().unwrap();

    assert!(
        canonical_binary.starts_with(&canonical_tools),
        "Path inside tools_dir must pass containment check"
    );
}

#[test]
fn test_uninstall_path_containment_blocks_symlink_escape() {
    let tmp = TempDir::new().unwrap();
    let tools_dir = tmp.path().join("tools");
    let outside_dir = tmp.path().join("outside");
    std::fs::create_dir_all(&tools_dir).unwrap();
    std::fs::create_dir_all(&outside_dir).unwrap();

    let secret = outside_dir.join("secret_file");
    std::fs::write(&secret, "sensitive").unwrap();

    // Create a symlink inside tools_dir pointing outside
    let symlink_path = tools_dir.join("sneaky-link");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&secret, &symlink_path).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&secret, &symlink_path).unwrap();

    // canonicalize resolves the symlink, so it should point OUTSIDE tools_dir
    let canonical_tools = tools_dir.canonicalize().unwrap();
    let canonical_binary = symlink_path.canonicalize().unwrap();

    assert!(
        !canonical_binary.starts_with(&canonical_tools),
        "Symlink escaping tools_dir must NOT pass containment check"
    );
}

// ══════════════════════════════════════════════════════════════════
// Security: SHA-256 in InstalledTool (Fix 0.8)
// ══════════════════════════════════════════════════════════════════

#[test]
fn test_installed_tool_sha256_field_serializes() {
    let tool = InstalledTool {
        slug: "test-tool".to_string(),
        version: "1.0.0".to_string(),
        installed_at: "2026-03-21T00:00:00Z".to_string(),
        binary_path: "/usr/local/bin/test-tool".to_string(),
        source: InstalledSource::Managed,
        sha256: Some("abc123def456".to_string()),
        installed_by: Vec::new(),
        user_installed: false,
    };
    let json = serde_json::to_value(&tool).unwrap();
    assert_eq!(
        json.get("sha256").and_then(|v| v.as_str()),
        Some("abc123def456"),
        "sha256 field should serialize"
    );
}

#[test]
fn test_installed_tool_sha256_none_serializes() {
    let tool = InstalledTool {
        slug: "test-tool".to_string(),
        version: "1.0.0".to_string(),
        installed_at: "2026-03-21T00:00:00Z".to_string(),
        binary_path: "/usr/local/bin/test-tool".to_string(),
        source: InstalledSource::Managed,
        sha256: None,
        installed_by: Vec::new(),
        user_installed: false,
    };
    let json = serde_json::to_value(&tool).unwrap();
    assert!(
        json.get("sha256").unwrap().is_null(),
        "sha256 None should serialize as null"
    );
}

#[test]
fn test_installed_tool_sha256_deserializes_from_old_registry() {
    // Old registries without sha256 field should deserialize with None
    let json_str = r#"{
        "slug": "test-tool",
        "version": "1.0.0",
        "installedAt": "2026-01-01T00:00:00Z",
        "binaryPath": "/bin/test",
        "source": "managed"
    }"#;
    let tool: InstalledTool = serde_json::from_str(json_str).unwrap();
    assert!(
        tool.sha256.is_none(),
        "Missing sha256 should deserialize as None"
    );
}
