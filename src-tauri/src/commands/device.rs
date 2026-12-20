//! Device ID Management Commands
//! Epic A1.2: Device ID Generation & Storage
//!
//! These commands manage a persistent device identifier used for:
//! - Rate limiting on the API proxy
//! - Device-level analytics
//! - Installation identification
//!
//! The device ID is stored in the app data directory as a simple text file.

use std::fs;
use std::io::Write;
use tauri::Manager;
use uuid::Uuid;

/// Filename for the device ID file in the app data directory.
const DEVICE_ID_FILENAME: &str = "device_id.txt";

/// Generate a new UUID v4 device ID.
fn generate_device_id() -> String {
    Uuid::new_v4().to_string()
}

fn atomic_write_device_file(path: &std::path::Path, contents: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Device identity path has no parent directory".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Failed to create device identity directory: {error}"))?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("Failed to create temporary device identity: {error}"))?;
    temporary
        .write_all(contents)
        .map_err(|error| format!("Failed to persist temporary device identity: {error}"))?;
    temporary
        .flush()
        .map_err(|error| format!("Failed to flush temporary device identity: {error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("Failed to atomically publish device identity: {error}"))?;
    Ok(())
}

fn persist_device_id(path: &std::path::Path, device_id: &str) -> Result<(), String> {
    atomic_write_device_file(path, device_id.as_bytes())
}

struct DeviceIdentitySnapshot {
    contents: Option<Vec<u8>>,
}

fn snapshot_device_identity(path: &std::path::Path) -> Result<DeviceIdentitySnapshot, String> {
    let contents = match fs::read(path) {
        Ok(contents) => Some(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Failed to snapshot device identity: {error}")),
    };
    Ok(DeviceIdentitySnapshot { contents })
}

fn restore_device_identity(
    path: &std::path::Path,
    snapshot: DeviceIdentitySnapshot,
) -> Result<(), String> {
    match snapshot.contents {
        Some(contents) => atomic_write_device_file(path, &contents)?,
        None => match fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!(
                    "Failed to remove restored device identity: {error}"
                ))
            }
        },
    }
    crate::sidecar::clear_device_id_cache();
    Ok(())
}

/// Get the path to the device ID file.
fn get_device_id_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {}", e))?;

    // Ensure the directory exists
    if !app_data_dir.exists() {
        fs::create_dir_all(&app_data_dir)
            .map_err(|e| format!("Failed to create app data directory: {}", e))?;
    }

    Ok(app_data_dir.join(DEVICE_ID_FILENAME))
}

/// Get or create a device ID for this installation.
///
/// The device ID is stored in the app data directory.
/// If no ID exists, a new UUID v4 is generated and persisted.
///
/// # Arguments
/// * `app` - Tauri app handle for accessing app data directory
///
/// # Returns
/// * `Ok(String)` - The device ID (existing or newly generated)
/// * `Err(String)` - Error message if something fails
///
/// # Example
/// ```typescript
/// const deviceId = await invoke<string>('get_device_id');
/// console.log(deviceId); // "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"
/// ```
#[tauri::command]
pub async fn get_device_id(app: tauri::AppHandle) -> Result<String, String> {
    // Worker bearer identity is persistent by contract. A path/storage failure
    // is typed unavailable; an untracked ephemeral identity is never returned.
    let device_id_path = get_device_id_path(&app)?;

    // Check if device ID file exists
    if device_id_path.exists() {
        // Try to read existing device ID
        match fs::read_to_string(&device_id_path) {
            Ok(device_id) => {
                let trimmed = device_id.trim().to_string();
                if Uuid::parse_str(&trimmed).is_ok() {
                    return Ok(trimmed);
                }
                // Empty file - fall through to generate new ID
            }
            Err(e) => {
                // Read failed - log and generate new ID
                eprintln!("[device] Failed to read device ID file: {}", e);
            }
        }
    }

    // Generate a new device ID
    let new_device_id = generate_device_id();

    persist_device_id(&device_id_path, &new_device_id)?;

    Ok(new_device_id)
}

/// Reset the device ID, generating a new one.
///
/// Use for debugging or if the user wants to "reset" their device identity.
/// This will clear rate limits and usage history on the proxy.
///
/// # Arguments
/// * `app` - Tauri app handle for accessing app data directory
///
/// # Returns
/// * `Ok(String)` - The newly generated device ID
/// * `Err(String)` - Error message if something fails
///
/// # Example
/// ```typescript
/// const newDeviceId = await invoke<string>('reset_device_id');
/// console.log(newDeviceId); // "new-uuid-here..."
/// ```
#[tauri::command]
pub async fn reset_device_id(app: tauri::AppHandle) -> Result<String, String> {
    // Generate a new device ID
    let new_device_id = generate_device_id();

    // Try to get the path
    let device_id_path = get_device_id_path(&app)?;

    let replacement = new_device_id.clone();
    let snapshot = std::sync::Arc::new(std::sync::Mutex::new(None));
    let mutation_snapshot = snapshot.clone();
    let compensation_snapshot = snapshot;
    let mutation_path = device_id_path.clone();
    let compensation_path = device_id_path;
    crate::commands::auth::restart_for_credential_mutation_with_compensation_and_wait(
        &app,
        move || {
            let prior = snapshot_device_identity(&mutation_path)?;
            *mutation_snapshot
                .lock()
                .map_err(|_| "Device identity snapshot lock poisoned".to_string())? = Some(prior);
            persist_device_id(&mutation_path, &replacement)?;
            crate::sidecar::clear_device_id_cache();
            Ok(())
        },
        move || {
            let prior = compensation_snapshot
                .lock()
                .map_err(|_| "Device identity snapshot lock poisoned".to_string())?
                .take();
            match prior {
                Some(prior) => restore_device_identity(&compensation_path, prior),
                None => Ok(()),
            }
        },
    )
    .await?;

    Ok(new_device_id)
}

/// Open a filesystem path in the OS file manager (Finder on macOS).
///
/// The shell plugin's `open()` only supports URLs (http/mailto/tel).
/// This command uses `std::process::Command` to call the native `open` binary.
///
/// # Example
/// ```typescript
/// await invoke('reveal_in_finder', { path: '/Users/example/Orion' });
/// ```
#[tauri::command]
pub async fn reveal_in_finder(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open path in Finder: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg("/select,")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open path in Explorer: {}", e))?;
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open path: {}", e))?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_device_id_is_valid_uuid() {
        let id = generate_device_id();
        // Should be parseable as UUID
        assert!(Uuid::parse_str(&id).is_ok());
    }

    #[test]
    fn test_generate_device_id_is_unique() {
        let id1 = generate_device_id();
        let id2 = generate_device_id();
        assert_ne!(id1, id2);
    }

    #[test]
    fn test_device_id_format() {
        let id = generate_device_id();
        // UUID v4 format: 8-4-4-4-12 characters
        assert_eq!(id.len(), 36);
        assert!(id.chars().filter(|c| *c == '-').count() == 4);
    }

    #[test]
    fn atomic_device_write_replaces_existing_identity() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(DEVICE_ID_FILENAME);
        fs::write(&path, b"old-identity").unwrap();

        atomic_write_device_file(&path, b"new-identity").unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"new-identity");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn device_snapshot_restores_exact_bytes_or_absence() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(DEVICE_ID_FILENAME);
        let exact = b"old-identity\nwith-forensic-bytes";
        fs::write(&path, exact).unwrap();
        let existing = snapshot_device_identity(&path).unwrap();
        atomic_write_device_file(&path, b"replacement").unwrap();
        restore_device_identity(&path, existing).unwrap();
        assert_eq!(fs::read(&path).unwrap(), exact);

        fs::remove_file(&path).unwrap();
        let absent = snapshot_device_identity(&path).unwrap();
        atomic_write_device_file(&path, b"replacement").unwrap();
        restore_device_identity(&path, absent).unwrap();
        assert!(!path.exists());
    }
}
