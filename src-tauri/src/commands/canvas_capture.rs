//! Canvas screenshot capture — the Rust half of the agent PERCEPTION loop (IMPL-002b).
//!
//! IMPL-002b (AMENDMENT 2026-05-04 S3): the `mcp__canvas__canvas_screenshot`
//! sidecar tool returns an action descriptor; the frontend interceptor captures
//! the live canvas DOM (via `html-to-image`'s `toPng`, the same primitive the
//! PDF/PNG export path uses) into a base64 PNG data URL, then invokes THIS
//! command. We decode the data URL, write the PNG to the OS temp dir using the
//! `orion-screenshot-{pid}-{ts}.png` Tier-3 convention, and return ONLY the path +
//! dimensions + byte size — never the raw bytes (inlining PNG bytes into the
//! agent's activity stream would blow up token cost).
//!
//! This deliberately REUSES the existing capture path (frontend `toPng` →
//! base64 → Rust `std::env::temp_dir()` write) per the Library-first rule in
//! `AGENTS.md` — it does NOT introduce a new webview-native capture API.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

/// Result of a canvas screenshot capture.
///
/// `path` points at a real PNG in the OS temp dir; the agent can `Read` it to
/// visually verify what it rendered. Dimensions come from the frontend capture
/// (the rendered DOM size). `sizeBytes` is the on-disk byte count of the PNG.
///
/// NOTE: serde `rename_all = "camelCase"` so the TS side receives
/// `{ path, width, height, sizeBytes }` per sdk-ipc-naming-convention.md.
/// There is intentionally NO bytes/base64 field on this struct.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    /// Absolute path to the written PNG in the OS temp dir.
    pub path: String,
    /// Rendered width in pixels (reported by the frontend capture).
    pub width: u32,
    /// Rendered height in pixels (reported by the frontend capture).
    pub height: u32,
    /// On-disk size of the written PNG, in bytes.
    pub size_bytes: u64,
}

/// Decode a frontend-captured base64 PNG data URL and persist it to the OS temp
/// dir, returning `{ path, width, height, sizeBytes }`.
///
/// The frontend captures the canvas DOM with `html-to-image`'s `toPng` (the same
/// primitive used by the Canvas export path) and passes the resulting
/// `data:image/png;base64,...` URL plus the rendered dimensions. We write the PNG
/// to `std::env::temp_dir().join("orion-screenshot-{pid}-{ts}.png")` — the SAME
/// naming convention used by Canvas capture — and report the path so the agent
/// can read it back. The bytes themselves are never
/// returned to the caller.
#[tauri::command]
pub async fn canvas_capture_screenshot(
    image_data_url: String,
    width: u32,
    height: u32,
) -> Result<CaptureResult, String> {
    // 1. Decode the base64 PNG data URL.
    let base64_data = image_data_url
        .strip_prefix("data:image/png;base64,")
        .ok_or("Invalid image data URL format (expected data:image/png;base64,)")?;
    let image_bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data)
        .map_err(|e| format!("Failed to decode base64: {e}"))?;

    if image_bytes.is_empty() {
        return Err("Capture produced an empty PNG (blank canvas?)".to_string());
    }

    // 2. Write the PNG to the OS temp dir using the orion-screenshot-{pid}-{ts}
    //    Tier-3 Canvas capture convention.
    //    std::env::temp_dir() is cross-platform (%TEMP% on Windows) per
    //    cross-platform-development.md — never a hardcoded /tmp.
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp_dir = std::env::temp_dir();
    let temp_png = temp_dir.join(format!("orion-screenshot-{}-{}.png", std::process::id(), ts));

    std::fs::write(&temp_png, &image_bytes)
        .map_err(|e| format!("Failed to write screenshot PNG: {e}"))?;

    // 3. Re-stat the written file so sizeBytes reflects the actual on-disk size.
    let size_bytes = std::fs::metadata(&temp_png)
        .map(|m| m.len())
        .unwrap_or(image_bytes.len() as u64);

    Ok(CaptureResult {
        path: temp_png.to_string_lossy().to_string(),
        width,
        height,
        size_bytes,
    })
}

fn finite_i32(value: f64, name: &str) -> Result<i32, String> {
    if !value.is_finite() {
        return Err(format!("{name} must be finite"));
    }
    let rounded = value.round();
    if rounded < i32::MIN as f64 || rounded > i32::MAX as f64 {
        return Err(format!("{name} is outside the supported capture range"));
    }
    Ok(rounded as i32)
}

fn positive_u32(value: f64, name: &str) -> Result<u32, String> {
    if !value.is_finite() {
        return Err(format!("{name} must be finite"));
    }
    let rounded = value.round();
    if rounded < 1.0 || rounded > u32::MAX as f64 {
        return Err(format!("{name} must be a positive capture size"));
    }
    Ok(rounded as u32)
}

/// Capture a visible screen region to a temp PNG.
///
/// This is intentionally separate from `canvas_capture_screenshot`: HTML preview
/// annotations render inside a sandboxed iframe, and DOM serializers such as
/// `html-to-image` cannot reliably rasterize iframe pixels from the parent DOM.
/// The frontend computes the webview-relative rectangle and uses this command as
/// a higher-fidelity desktop capture path, falling back to DOM serialization when
/// the platform or OS permissions do not allow screen capture.
#[tauri::command]
pub async fn canvas_capture_screen_region(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<CaptureResult, String> {
    let x = finite_i32(x, "x")?;
    let y = finite_i32(y, "y")?;
    let width = positive_u32(width, "width")?;
    let height = positive_u32(height, "height")?;

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (x, y, width, height);
        return Err("Screen region capture is only available on macOS".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let temp_dir = std::env::temp_dir();
        let temp_png = temp_dir.join(format!(
            "orion-screenshot-{}-{}.png",
            std::process::id(),
            ts
        ));
        let region = format!("{x},{y},{width},{height}");
        let output = Command::new("/usr/sbin/screencapture")
            .arg("-x")
            .arg(format!("-R{region}"))
            .arg(&temp_png)
            .output()
            .await
            .map_err(|e| format!("Failed to spawn screencapture: {e}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let _ = std::fs::remove_file(&temp_png);
            return Err(format!("Screen region capture failed: {stderr}"));
        }

        let size_bytes = std::fs::metadata(&temp_png)
            .map(|m| m.len())
            .map_err(|e| format!("Failed to stat screenshot PNG: {e}"))?;
        if size_bytes == 0 {
            let _ = std::fs::remove_file(&temp_png);
            return Err("Screen region capture produced an empty PNG".to_string());
        }

        Ok(CaptureResult {
            path: temp_png.to_string_lossy().to_string(),
            width,
            height,
            size_bytes,
        })
    }
}
