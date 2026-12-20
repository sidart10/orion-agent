use base64::Engine as _;
use serde::{Deserialize, Serialize};

use crate::vault;

fn mime_from_ext(path: &str) -> &'static str {
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "tiff" | "tif" => "image/tiff",
        "avif" => "image/avif",
        "heic" | "heif" => "image/heic",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => "application/octet-stream",
    }
}

/// Read a local file and return it as a base64 data URL.
/// Used as fallback when the asset protocol fails to serve files.
#[tauri::command]
pub fn read_file_base64(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path)
        .map_err(|e| format!("Failed to read {}: {}", path, e))?;
    let mime = mime_from_ext(&path);
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", mime, b64))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfExportResult {
    pub output_path: String,
    pub size: u64,
}

/// Save a canvas export file (PNG, Markdown, etc.) to the vault.
/// Accepts either a base64 data URL (for binary files like PNG) or raw text content.
#[tauri::command]
pub async fn save_canvas_export(
    vault_state: tauri::State<'_, vault::ActiveVaultState>,
    file_name: String,
    data_url: Option<String>,
    text_content: Option<String>,
    project_name: Option<String>,
) -> Result<PdfExportResult, String> {
    let orion_home = vault::paths::get_orion_home_from_state(&vault_state);
    let output_dir = match project_name {
        Some(name) => orion_home.join("Projects").join(name),
        None => orion_home.join("Inbox"),
    };

    std::fs::create_dir_all(&output_dir)
        .map_err(|e| format!("Failed to create output dir: {e}"))?;

    // Sanitize filename: replace em-dashes and other problematic unicode with hyphens
    let safe_name = file_name
        .replace('\u{2014}', "-")  // em-dash
        .replace('\u{2013}', "-")  // en-dash
        .replace('\u{2018}', "'")  // left single quote
        .replace('\u{2019}', "'")  // right single quote
        .replace('\u{201C}', "\"") // left double quote
        .replace('\u{201D}', "\""); // right double quote
    let output_path = output_dir.join(&safe_name);

    let size = if let Some(data_url) = data_url {
        // Binary: strip data URL prefix and decode base64
        let base64_data = data_url
            .find(",")
            .map(|i| &data_url[i + 1..])
            .unwrap_or(&data_url);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(base64_data)
            .map_err(|e| format!("Failed to decode base64: {e}"))?;
        let len = bytes.len() as u64;
        std::fs::write(&output_path, &bytes)
            .map_err(|e| format!("Failed to write file: {e}"))?;
        len
    } else if let Some(text) = text_content {
        let len = text.len() as u64;
        std::fs::write(&output_path, text.as_bytes())
            .map_err(|e| format!("Failed to write file: {e}"))?;
        len
    } else {
        return Err("Either dataUrl or textContent must be provided".to_string());
    };

    Ok(PdfExportResult {
        output_path: output_path.to_string_lossy().to_string(),
        size,
    })
}
