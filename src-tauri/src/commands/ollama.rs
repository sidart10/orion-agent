//! Ollama local-model commands + system capability detection.
//!
//! Tauri IPC commands that let the Models settings page:
//!   - Detect whether an Ollama server is running (zero-config auto-detection)
//!   - Enumerate locally-installed Ollama models
//!   - Pull a new model by name (v1: non-streaming, blocking)
//!   - Report hardware capabilities (RAM, CPU, Apple Silicon) to recommend
//!     a maximum parameter size for local model choices
//!
//! All response structs use `#[serde(rename_all = "camelCase")]` for
//! TypeScript interop (see `docs/architecture/sdk-ipc-naming-convention.md`).
//!
//! Endpoint resolution:
//!   - Reads `OLLAMA_BASE_URL` env var
//!   - Falls back to `http://localhost:11434` (the Ollama default)

use serde::{Deserialize, Serialize};
use std::time::Duration;

/// Default Ollama server endpoint.
const DEFAULT_OLLAMA_ENDPOINT: &str = "http://localhost:11434";

/// Resolve the Ollama endpoint from env or fall back to the default.
fn get_endpoint() -> String {
    std::env::var("OLLAMA_BASE_URL").unwrap_or_else(|_| DEFAULT_OLLAMA_ENDPOINT.to_string())
}

// =============================================================================
// check_ollama_status
// =============================================================================

/// Status response: whether the Ollama server is reachable + the endpoint used.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OllamaStatus {
    running: bool,
    endpoint: String,
}

/// Check whether an Ollama server is running at the configured endpoint.
///
/// Performs an HTTP GET against the endpoint root (`/`), which Ollama answers
/// with "Ollama is running". A 2-second connect timeout keeps the UI snappy
/// when no server is present. Any connection error (refused, timeout, DNS)
/// is treated as "not running" — this command never returns an `Err`.
#[tauri::command]
pub async fn check_ollama_status() -> Result<OllamaStatus, String> {
    let endpoint = get_endpoint();

    // Short timeouts: we're only probing for a local server. If it's not up,
    // fail fast so the settings page can show "Not installed" quickly.
    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(2))
        .build()
    {
        Ok(c) => c,
        Err(_) => {
            return Ok(OllamaStatus {
                running: false,
                endpoint,
            });
        }
    };

    let running = match client.get(&endpoint).send().await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    };

    Ok(OllamaStatus { running, endpoint })
}

// =============================================================================
// list_ollama_models
// =============================================================================

/// Ollama-reported metadata for a single installed model.
///
/// Mirrors the object shape returned by `GET /api/tags`. All fields are
/// renamed to camelCase on the TypeScript side.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OllamaModelDetails {
    #[serde(default)]
    format: String,
    #[serde(default)]
    family: String,
    #[serde(default, rename = "parameter_size")]
    parameter_size: String,
    #[serde(default, rename = "quantization_level")]
    quantization_level: String,
}

/// A single installed Ollama model.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OllamaModel {
    name: String,
    #[serde(default)]
    size: u64,
    #[serde(default, rename = "modified_at")]
    modified_at: String,
    #[serde(default)]
    details: OllamaModelDetails,
}

impl Default for OllamaModelDetails {
    fn default() -> Self {
        Self {
            format: String::new(),
            family: String::new(),
            parameter_size: String::new(),
            quantization_level: String::new(),
        }
    }
}

/// Response wrapper for `list_ollama_models`.
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OllamaModelList {
    models: Vec<OllamaModel>,
}

/// List all Ollama models installed locally.
///
/// Calls `GET {endpoint}/api/tags` with a 30s timeout (the response can be
/// large when many models are installed). Returns an empty list (not an
/// error) if the server is unreachable — the UI treats "no models" and
/// "server down" identically from the user's perspective.
#[tauri::command]
pub async fn list_ollama_models() -> Result<OllamaModelList, String> {
    let endpoint = get_endpoint();
    let url = format!("{}/api/tags", endpoint.trim_end_matches('/'));

    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(30))
        .build()
    {
        Ok(c) => c,
        Err(_) => return Ok(OllamaModelList { models: vec![] }),
    };

    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        // Connection refused / timeout / DNS — treat as "no models".
        Err(_) => return Ok(OllamaModelList { models: vec![] }),
    };

    if !resp.status().is_success() {
        // Server is up but returned a non-2xx. Treat as empty rather than error
        // so the settings page stays usable.
        return Ok(OllamaModelList { models: vec![] });
    }

    let list = resp
        .json::<OllamaModelList>()
        .await
        .map_err(|e| format!("Failed to parse Ollama model list: {}", e))?;

    Ok(list)
}

// =============================================================================
// pull_ollama_model
// =============================================================================

/// Request body for `POST /api/pull`.
#[derive(Serialize)]
struct PullRequest<'a> {
    model: &'a str,
    stream: bool,
}

/// Pull an Ollama model by name.
///
/// v1: non-streaming. Blocks until Ollama finishes the pull. This can take
/// several minutes for large models — no client timeout is set. The caller
/// (frontend) is expected to show a spinner. Streaming progress is deferred
/// to v2 (requires Tauri event channels).
#[tauri::command]
pub async fn pull_ollama_model(name: String) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Model name cannot be empty".to_string());
    }

    let endpoint = get_endpoint();
    let url = format!("{}/api/pull", endpoint.trim_end_matches('/'));

    // No overall timeout — model pulls can legitimately take 10+ minutes.
    // Connect timeout stays short so we fail fast if Ollama isn't running.
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let body = PullRequest {
        model: &name,
        stream: false,
    };

    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Failed to contact Ollama: {}", e))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Ollama pull failed with status {}: {}",
            status, body
        ));
    }

    // Drain the response body — with stream:false Ollama still returns a
    // final JSON blob we don't need to inspect on success.
    let _ = resp.text().await;

    Ok(())
}

// =============================================================================
// get_system_capabilities
// =============================================================================

/// Hardware capability snapshot used by the Models page to recommend a
/// maximum parameter size and surface machine-aware copy.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SystemCapabilities {
    total_ram_gb: u64,
    cpu_brand: String,
    is_apple_silicon: bool,
    recommended_max_params: String,
}

/// Map total RAM (GB) to a recommended maximum parameter size.
///
/// Thresholds:
///   ≤ 8GB  → "8B"
///   ≤ 16GB → "14B"
///   ≤ 32GB → "27B"
///   ≤ 64GB → "70B"
///   > 64GB → "70B+"
fn recommend_max_params(ram_gb: u64) -> String {
    let label = if ram_gb <= 8 {
        "8B"
    } else if ram_gb <= 16 {
        "14B"
    } else if ram_gb <= 32 {
        "27B"
    } else if ram_gb <= 64 {
        "70B"
    } else {
        "70B+"
    };
    label.to_string()
}

/// Report the host's hardware capabilities.
///
/// Uses `sysinfo` (already pinned in Cargo.toml) to read total memory and CPU
/// brand. Apple Silicon detection is a compile-time `cfg!` check — AArch64
/// macOS builds are always M-series. Returns a structure the frontend can
/// use to render "This machine can run 14B models comfortably" style copy.
#[tauri::command]
pub async fn get_system_capabilities() -> Result<SystemCapabilities, String> {
    // Pattern mirrors src-tauri/src/sidecar/registry/mod.rs::get_total_memory_bytes.
    let mut system = sysinfo::System::new_with_specifics(
        sysinfo::RefreshKind::new()
            .with_memory(sysinfo::MemoryRefreshKind::new().with_ram())
            .with_cpu(sysinfo::CpuRefreshKind::everything()),
    );
    // Ensure CPU metadata is populated (brand is often empty on first read).
    system.refresh_cpu_all();

    let total_bytes = system.total_memory();
    // Round up so an 8.0GB machine reports as 8, not 7.
    let total_ram_gb = (total_bytes as f64 / (1024.0 * 1024.0 * 1024.0)).round() as u64;

    let cpu_brand = system
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Unknown CPU".to_string());

    let is_apple_silicon = cfg!(target_arch = "aarch64") && cfg!(target_os = "macos");

    let recommended_max_params = recommend_max_params(total_ram_gb);

    Ok(SystemCapabilities {
        total_ram_gb,
        cpu_brand,
        is_apple_silicon,
        recommended_max_params,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recommend_max_params_boundaries() {
        assert_eq!(recommend_max_params(4), "8B");
        assert_eq!(recommend_max_params(8), "8B");
        assert_eq!(recommend_max_params(9), "14B");
        assert_eq!(recommend_max_params(16), "14B");
        assert_eq!(recommend_max_params(17), "27B");
        assert_eq!(recommend_max_params(32), "27B");
        assert_eq!(recommend_max_params(33), "70B");
        assert_eq!(recommend_max_params(64), "70B");
        assert_eq!(recommend_max_params(128), "70B+");
    }
}
