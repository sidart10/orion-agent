//! App configuration commands
//!
//! Frontend-initiated config checks (kill switch, forced update).
//! Runs independently from sidecar boot -- must block before any UI interaction.

use crate::sidecar::config::{get_sdk_auth_config, SdkAuthConfig};
use crate::sidecar::types::{AppConfigStatus, ProxyConfigResponse};

/// Safe defaults — used when any part of the config fetch chain fails.
/// Fail-open: never block the app due to infrastructure issues.
fn safe_defaults() -> AppConfigStatus {
    AppConfigStatus {
        kill_switch: false,
        min_version: None,
        current_version: env!("CARGO_PKG_VERSION").to_string(),
        update_required: false,
        configured_providers: Vec::new(),
        model_catalog: None,
    }
}

/// Check app config from proxy -- kill switch, forced update, etc.
/// Called at app launch, before any sidecar interaction.
/// Fails open: network/parse errors return safe defaults (no block).
#[tauri::command]
pub async fn check_app_config() -> Result<AppConfigStatus, String> {
    let auth = match get_sdk_auth_config() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("[config] Auth config error (failing open): {}", e);
            return Ok(safe_defaults());
        }
    };

    let (base_url, device_id) = match &auth {
        SdkAuthConfig::Proxy { base_url, device_id } => (base_url.clone(), device_id.clone()),
        SdkAuthConfig::DirectApi { .. } => {
            // Direct API mode -- no proxy to check, return safe defaults
            return Ok(safe_defaults());
        }
    };

    let config_url = format!("{}/config", base_url.trim_end_matches('/'));

    // Single-use client — this command is called once at app launch.
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[config] HTTP client error (failing open): {}", e);
            return Ok(safe_defaults());
        }
    };

    let response = match client
        .get(&config_url)
        .header("Authorization", format!("Bearer {}", device_id))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[config] Config fetch failed (failing open): {}", e);
            return Ok(safe_defaults());
        }
    };

    if !response.status().is_success() {
        eprintln!("[config] Proxy returned {}, failing open", response.status());
        return Ok(safe_defaults());
    }

    let proxy_config: ProxyConfigResponse = match response.json().await {
        Ok(cfg) => cfg,
        Err(e) => {
            eprintln!("[config] Config parse failed (failing open): {}", e);
            return Ok(safe_defaults());
        }
    };

    // Store Sentry DSN for frontend to read via IPC
    super::sentry::set_sentry_dsn(proxy_config.sentry_dsn.clone());

    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let kill_switch = proxy_config.kill_switch.unwrap_or(false);
    let min_version = proxy_config.min_version.clone();

    // Semver comparison: if min_version is set and current < min, update required
    let update_required = if let Some(ref min_ver) = min_version {
        version_less_than(&current_version, min_ver)
    } else {
        false
    };

    // Extract which Pi AI providers have API keys configured (IMPL-005)
    let configured_providers = extract_configured_providers(&proxy_config);

    Ok(AppConfigStatus {
        kill_switch,
        min_version,
        current_version,
        update_required,
        configured_providers,
        model_catalog: proxy_config.model_catalog.clone(),
    })
}

/// Extract provider names that have API keys configured from the proxy config.
/// Returns a Vec of provider name strings (e.g. ["google", "openai", "groq"]).
/// Only includes providers with non-empty key values.
fn extract_configured_providers(config: &ProxyConfigResponse) -> Vec<String> {
    let mut providers = Vec::new();
    if let Some(ref keys) = config.pi_provider_keys {
        if keys.openai.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("openai".to_string()); }
        if keys.groq.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("groq".to_string()); }
        if keys.xai.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("xai".to_string()); }
        if keys.openrouter.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("openrouter".to_string()); }
        if keys.mistral.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("mistral".to_string()); }
        if keys.cerebras.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("cerebras".to_string()); }
        if keys.deepseek.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("deepseek".to_string()); }
        if keys.minimax.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("minimax".to_string()); }
        if keys.gemini.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("google".to_string()); }
        if keys.zai.as_ref().is_some_and(|k| !k.is_empty()) { providers.push("zai".to_string()); }
    }
    // Claude (Anthropic) is always configured — it uses the proxy auth, not a Pi provider key
    providers.push("claude".to_string());
    providers
}

/// Simple semver comparison: returns true if a < b
/// Handles x.y.z format, stripping pre-release suffixes (e.g. "0.3.0-alpha.1" → "0.3.0").
/// Fails open for unparseable versions: returns false (don't force update if we can't compare).
fn version_less_than(a: &str, b: &str) -> bool {
    let parse = |v: &str| -> Option<(u32, u32, u32)> {
        // Strip pre-release/build metadata suffixes
        let v = v.split(['-', '+']).next().unwrap_or(v);
        let parts: Vec<&str> = v.split('.').collect();
        if parts.len() != 3 {
            return None;
        }
        Some((
            parts[0].parse().ok()?,
            parts[1].parse().ok()?,
            parts[2].parse().ok()?,
        ))
    };

    match (parse(a), parse(b)) {
        (Some(a), Some(b)) => a < b,
        _ => {
            // Can't parse — fail open, don't force an update we can't verify
            eprintln!("[config] Non-standard version comparison: {} vs {}", a, b);
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_less_than_basic() {
        assert!(version_less_than("1.0.0", "2.0.0"));
        assert!(version_less_than("1.0.0", "1.1.0"));
        assert!(version_less_than("1.0.0", "1.0.1"));
    }

    #[test]
    fn version_not_less_than_equal() {
        assert!(!version_less_than("1.0.0", "1.0.0"));
    }

    #[test]
    fn version_not_less_than_greater() {
        assert!(!version_less_than("2.0.0", "1.0.0"));
        assert!(!version_less_than("1.1.0", "1.0.0"));
        assert!(!version_less_than("1.0.1", "1.0.0"));
    }

    #[test]
    fn version_less_than_minor_major_boundary() {
        assert!(version_less_than("0.9.99", "1.0.0"));
        assert!(version_less_than("1.99.99", "2.0.0"));
    }

    #[test]
    fn version_less_than_realistic() {
        // Realistic Orion versions
        assert!(version_less_than("0.2.42", "0.3.0"));
        assert!(version_less_than("0.2.42", "0.2.43"));
        assert!(!version_less_than("0.2.42", "0.2.42"));
        assert!(!version_less_than("0.2.42", "0.2.41"));
    }

    #[test]
    fn version_less_than_non_standard_fails_open() {
        // Non-standard versions fail open (return false — don't force update)
        assert!(!version_less_than("1.0", "2.0"));
        assert!(!version_less_than("abc", "def"));
        assert!(!version_less_than("1", "2"));
    }

    #[test]
    fn version_less_than_strips_prerelease() {
        // Pre-release suffixes should be stripped before comparison
        assert!(version_less_than("0.2.0-alpha.1", "0.3.0"));
        assert!(version_less_than("0.2.0+build.42", "0.3.0"));
        assert!(!version_less_than("0.3.0-beta", "0.3.0-alpha"));
        // Both parse to 0.3.0 → equal, not less than
        assert!(!version_less_than("0.3.0-alpha", "0.3.0-beta"));
    }

    #[test]
    fn version_less_than_double_digit_components() {
        // Ensures numeric comparison, not lexicographic (where "9" > "10")
        assert!(version_less_than("0.9.0", "0.10.0"));
        assert!(version_less_than("1.9.9", "1.10.0"));
        assert!(version_less_than("0.0.9", "0.0.10"));
    }

    #[test]
    fn app_config_status_serializes_camel_case() {
        let status = AppConfigStatus {
            kill_switch: true,
            min_version: Some("1.0.0".to_string()),
            current_version: "0.9.0".to_string(),
            update_required: true,
            configured_providers: vec!["openai".to_string(), "google".to_string()],
            model_catalog: None,
        };
        let json = serde_json::to_string(&status).unwrap();
        assert!(json.contains("\"killSwitch\":true"));
        assert!(json.contains("\"minVersion\":\"1.0.0\""));
        assert!(json.contains("\"currentVersion\":\"0.9.0\""));
        assert!(json.contains("\"updateRequired\":true"));
        assert!(json.contains("\"configuredProviders\":[\"openai\",\"google\"]"));
    }

    #[test]
    fn app_config_status_serializes_null_min_version() {
        let status = AppConfigStatus {
            kill_switch: false,
            min_version: None,
            current_version: "1.0.0".to_string(),
            update_required: false,
            configured_providers: vec![],
            model_catalog: None,
        };
        let json = serde_json::to_string(&status).unwrap();
        assert!(json.contains("\"minVersion\":null"));
        assert!(json.contains("\"killSwitch\":false"));
        assert!(json.contains("\"updateRequired\":false"));
        assert!(json.contains("\"configuredProviders\":[]"));
    }

    #[test]
    fn proxy_config_response_deserializes_new_fields() {
        let json = r#"{
            "langfuse": null,
            "kill_switch": true,
            "min_version": "1.0.0"
        }"#;
        let config: ProxyConfigResponse = serde_json::from_str(json).unwrap();
        assert_eq!(config.kill_switch, Some(true));
        assert_eq!(config.min_version, Some("1.0.0".to_string()));
    }

    #[test]
    fn proxy_config_response_deserializes_without_new_fields() {
        // Backward compatibility: proxy may not include new fields yet
        let json = r#"{"langfuse": null}"#;
        let config: ProxyConfigResponse = serde_json::from_str(json).unwrap();
        assert_eq!(config.kill_switch, None);
        assert_eq!(config.min_version, None);
    }
}
