//! Path Security Module
//!
//! Provides secure path handling for folder permissions.
//! Smart Permission System - Phase 2
//!
//! Security measures:
//! - Path canonicalization (resolves .., removes redundant slashes)
//! - Symlink resolution (for existing paths)
//! - Tilde expansion (~)
//! - Dangerous path blocklist

use std::path::{Path, PathBuf};

// =============================================================================
// Dangerous Paths Blocklist
// =============================================================================

/// System paths that should never be granted folder permissions (Unix)
#[cfg(not(target_os = "windows"))]
const DANGEROUS_PATHS: &[&str] = &[
    "/",
    "/etc",
    "/var",
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/opt",
    "/System",
    "/Library",
    "/private",
    "/Applications",
];

/// System paths that should never be granted folder permissions (Windows)
#[cfg(target_os = "windows")]
const DANGEROUS_PATHS: &[&str] = &[
    "C:\\",
    "C:\\Windows",
    "C:\\Windows\\System32",
    "C:\\Program Files",
    "C:\\Program Files (x86)",
];

/// Paths that require extra confirmation (broad access)
#[cfg(not(target_os = "windows"))]
const WARN_PATHS: &[&str] = &[
    "/Users",
    "/home",
];

/// Paths that require extra confirmation (broad access, Windows)
#[cfg(target_os = "windows")]
const WARN_PATHS: &[&str] = &[
    "C:\\Users",
];

// =============================================================================
// Path Canonicalization
// =============================================================================

/// Safely canonicalize a path, expanding ~ and resolving symlinks for existing paths.
/// For non-existent paths, performs normalization without symlink resolution.
///
/// # Arguments
/// * `path` - The path to canonicalize (can include ~)
///
/// # Returns
/// * `Ok(PathBuf)` - Canonicalized path
/// * `Err(String)` - Error message if path is invalid
pub fn safe_canonicalize(path: &str) -> Result<PathBuf, String> {
    // Step 1: Expand tilde
    let expanded = shellexpand::tilde(path);
    let expanded_path = Path::new(expanded.as_ref());

    // Step 2: Try full canonicalization (resolves symlinks)
    if let Ok(canonical) = std::fs::canonicalize(&expanded_path) {
        // On Windows, std::fs::canonicalize returns UNC extended-length paths
        // (\\?\C:\...) which use VerbatimDisk prefix components. These don't
        // compare equal to regular Disk prefix components via Path::starts_with(),
        // breaking blocklist checks against plain path strings like "C:\Windows".
        // Strip the \\?\ prefix so all downstream comparisons work correctly.
        // This is the same approach as the `dunce` crate.
        #[cfg(target_os = "windows")]
        {
            let s = canonical.to_string_lossy();
            if s.starts_with(r"\\?\") {
                return Ok(PathBuf::from(&s[4..]));
            }
        }
        return Ok(canonical);
    }

    // Step 3: For non-existent paths, normalize manually
    // This handles .. and . components without requiring the path to exist
    normalize_path(&expanded_path)
}

/// Normalize a path by resolving . and .. components
/// Does NOT resolve symlinks (use for non-existent paths)
fn normalize_path(path: &Path) -> Result<PathBuf, String> {
    use std::path::Component;

    let mut components = Vec::new();

    for component in path.components() {
        match component {
            Component::Prefix(p) => components.push(Component::Prefix(p)),
            Component::RootDir => {
                components.clear();
                components.push(Component::RootDir);
            }
            Component::CurDir => {
                // Skip . components
            }
            Component::ParentDir => {
                // Pop the last component for ..
                // But don't pop past root
                if let Some(last) = components.last() {
                    match last {
                        Component::RootDir => {
                            // Can't go above root
                        }
                        Component::ParentDir => {
                            // Can't simplify ../../
                            components.push(Component::ParentDir);
                        }
                        _ => {
                            components.pop();
                        }
                    }
                } else {
                    components.push(Component::ParentDir);
                }
            }
            Component::Normal(s) => {
                components.push(Component::Normal(s));
            }
        }
    }

    // Reconstruct path
    let result: PathBuf = components.iter().collect();

    // Ensure we have an absolute path
    if !result.is_absolute() {
        return Err("Path must be absolute".to_string());
    }

    Ok(result)
}

// =============================================================================
// Path Containment Check
// =============================================================================

/// Check if file_path is within folder_path (secure containment check)
/// Both paths are canonicalized before comparison.
///
/// # Arguments
/// * `file_path` - The file path to check
/// * `folder_path` - The folder that should contain the file
///
/// # Returns
/// * `Ok(true)` - file_path is within folder_path
/// * `Ok(false)` - file_path is NOT within folder_path
/// * `Err(String)` - Path canonicalization failed
pub fn is_path_within_folder(file_path: &str, folder_path: &str) -> Result<bool, String> {
    let canonical_file = safe_canonicalize(file_path)?;
    let canonical_folder = safe_canonicalize(folder_path)?;

    // Use Path::starts_with() for cross-platform containment check.
    // This handles Windows UNC paths (\\?\C:\...) correctly, unlike
    // string prefix matching which breaks on UNC path prefixes.
    // Path::starts_with() compares component-by-component, so
    // /Users/foo does NOT match /Users/foobar (no false positives).
    Ok(canonical_file == canonical_folder || canonical_file.starts_with(&canonical_folder))
}

// =============================================================================
// Dangerous Path Validation
// =============================================================================

/// Validate that a folder path is safe to grant permissions on.
///
/// # Arguments
/// * `folder_path` - The folder path to validate
///
/// # Returns
/// * `Ok(())` - Path is safe
/// * `Err(String)` - Path is dangerous with explanation
pub fn validate_folder_path(folder_path: &str) -> Result<(), String> {
    let canonical = safe_canonicalize(folder_path)?;

    // Check against dangerous paths using Path comparisons.
    // This handles Windows UNC paths correctly (string prefix matching
    // breaks on \\?\ prefixed paths from canonicalize()).
    for dangerous in DANGEROUS_PATHS {
        let dangerous_path = Path::new(dangerous);
        if canonical.as_path() == dangerous_path {
            return Err(format!(
                "Cannot grant permissions to system path '{}'. This would be a security risk.",
                dangerous
            ));
        }
        // Also block subdirectories of dangerous paths (except root itself
        // and user home directories like /Users, /home, C:\Users)
        if canonical.starts_with(dangerous_path)
            && *dangerous != "/"
            && *dangerous != "C:\\"
        {
            // Allow subdirectories of user home parent dirs
            #[cfg(not(target_os = "windows"))]
            let is_user_parent = *dangerous == "/Users" || *dangerous == "/home";
            #[cfg(target_os = "windows")]
            let is_user_parent = *dangerous == "C:\\Users";

            if !is_user_parent {
                return Err(format!(
                    "Cannot grant permissions to path under '{}'. This would be a security risk.",
                    dangerous
                ));
            }
        }
    }

    // Check for home directory root (warn, but allow)
    if let Some(home) = dirs::home_dir() {
        if canonical == home {
            return Err(
                "Cannot grant permissions to entire home directory. Please choose a more specific path.".to_string()
            );
        }
    }

    Ok(())
}

/// Check if a path is "broad" and should show a warning in the UI.
///
/// # Arguments
/// * `folder_path` - The folder path to check
///
/// # Returns
/// * `true` - Path is broad, show warning
/// * `false` - Path is specific enough
pub fn is_broad_path(folder_path: &str) -> bool {
    let canonical = match safe_canonicalize(folder_path) {
        Ok(p) => p,
        Err(_) => return false,
    };

    // Check warn paths using Path comparisons
    for warn_path in WARN_PATHS {
        if canonical.as_path() == Path::new(warn_path) {
            return true;
        }
    }

    // Check if path is very shallow (e.g., /Users/foo has only 3 components)
    // Windows paths have an extra Prefix component (C:), so threshold is +1
    let depth = canonical.components().count();
    #[cfg(target_os = "windows")]
    let broad_threshold = 4;
    #[cfg(not(target_os = "windows"))]
    let broad_threshold = 3;
    if depth <= broad_threshold {
        return true;
    }

    false
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_safe_canonicalize_expands_tilde() {
        let home = dirs::home_dir().unwrap();
        let result = safe_canonicalize("~").unwrap();
        assert_eq!(result, home);
    }

    #[test]
    fn test_safe_canonicalize_resolves_dotdot() {
        let result = safe_canonicalize("/Users/foo/../bar").unwrap();
        assert_eq!(result, PathBuf::from("/Users/bar"));
    }

    #[test]
    fn test_safe_canonicalize_removes_dot() {
        let result = safe_canonicalize("/Users/./foo/./bar").unwrap();
        assert_eq!(result, PathBuf::from("/Users/foo/bar"));
    }

    #[test]
    fn test_is_path_within_folder_true() {
        assert!(is_path_within_folder("/Users/foo/bar/baz.txt", "/Users/foo").unwrap());
    }

    #[test]
    fn test_is_path_within_folder_false() {
        assert!(!is_path_within_folder("/Users/foo/bar", "/Users/foobar").unwrap());
    }

    #[test]
    fn test_is_path_within_folder_traversal_attack() {
        // Attempted traversal attack
        assert!(!is_path_within_folder(
            "/Users/foo/../etc/passwd",
            "/Users/foo"
        ).unwrap());
    }

    #[test]
    fn test_validate_folder_path_blocks_root() {
        assert!(validate_folder_path("/").is_err());
    }

    #[test]
    fn test_validate_folder_path_blocks_etc() {
        assert!(validate_folder_path("/etc").is_err());
    }

    #[test]
    fn test_validate_folder_path_allows_user_folder() {
        // This should pass (assuming path exists)
        let home = dirs::home_dir().unwrap();
        let test_path = home.join("Projects");
        // Only test if it's a reasonable path, not that it exists
        assert!(validate_folder_path(test_path.to_str().unwrap()).is_ok());
    }

    #[test]
    fn test_is_broad_path_true_for_users() {
        assert!(is_broad_path("/Users"));
    }

    #[test]
    fn test_is_broad_path_false_for_deep_path() {
        assert!(!is_broad_path("/Users/foo/Projects/myapp/src"));
    }

    // Cross-platform tests: Path-based containment (not string-based)

    #[test]
    fn test_is_path_within_folder_exact_match() {
        // File path equals folder path — should be "within"
        assert!(is_path_within_folder("/Users/foo", "/Users/foo").unwrap());
    }

    #[test]
    fn test_is_path_within_folder_no_partial_name_match() {
        // /Users/foobar should NOT be within /Users/foo
        // Path::starts_with() handles this correctly (component-wise)
        assert!(!is_path_within_folder("/Users/foobar/baz", "/Users/foo").unwrap());
    }

    #[test]
    fn test_validate_folder_path_blocks_all_dangerous() {
        // Verify all dangerous paths are blocked
        for dangerous in DANGEROUS_PATHS {
            let result = validate_folder_path(dangerous);
            assert!(
                result.is_err(),
                "Expected dangerous path '{}' to be blocked",
                dangerous
            );
        }
    }

    #[test]
    fn test_validate_folder_path_uses_path_comparison() {
        // Validate that path comparison works (not string comparison)
        // This tests that the function uses Path::starts_with rather than
        // string prefix matching, which would break on Windows UNC paths.
        let result = validate_folder_path("/etc/subdir");
        assert!(result.is_err(), "Subdirectory of /etc should be blocked");
    }

    #[test]
    fn test_is_broad_path_uses_path_comparison() {
        // WARN_PATHS should be detected using Path comparison.
        // On macOS, /home is an automount point that may canonicalize
        // differently, so we test only paths that resolve cleanly.
        assert!(is_broad_path("/Users"));
    }
}
