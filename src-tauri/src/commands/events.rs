//! Audit Event Types
//!
//! Audit payload types used by the audit logger.
//! Stream event routing is handled by the sidecar module (sidecar/events.rs).

use chrono::Utc;
use serde::{Deserialize, Serialize};

// =============================================================================
// Audit Payload (NFR-4.6)
// =============================================================================

/// Audit tool call payload
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AuditToolPayload {
    pub request_id: String,
    pub session_id: String,
    pub tool_name: String,
    pub tool_id: String,
    pub input_sanitized: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_sanitized: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    pub timestamp: String,
    pub status: String, // "started" | "completed" | "failed"
}

impl AuditToolPayload {
    pub fn started(
        request_id: &str,
        session_id: &str,
        tool_name: &str,
        tool_id: &str,
        input: serde_json::Value,
    ) -> Self {
        Self {
            request_id: request_id.to_string(),
            session_id: session_id.to_string(),
            tool_name: tool_name.to_string(),
            tool_id: tool_id.to_string(),
            input_sanitized: sanitize_sensitive_data(&input),
            output_sanitized: None,
            duration_ms: None,
            timestamp: Utc::now().to_rfc3339(),
            status: "started".to_string(),
        }
    }

    pub fn completed(
        request_id: &str,
        session_id: &str,
        tool_name: &str,
        tool_id: &str,
        output: serde_json::Value,
        duration_ms: u64,
    ) -> Self {
        Self {
            request_id: request_id.to_string(),
            session_id: session_id.to_string(),
            tool_name: tool_name.to_string(),
            tool_id: tool_id.to_string(),
            input_sanitized: serde_json::Value::Null,
            output_sanitized: Some(sanitize_sensitive_data(&output)),
            duration_ms: Some(duration_ms),
            timestamp: Utc::now().to_rfc3339(),
            status: "completed".to_string(),
        }
    }
}

// =============================================================================
// Data Sanitization (NFR-4.7)
// =============================================================================

/// Sanitize sensitive data from tool inputs/outputs
/// Removes common sensitive field names
fn sanitize_sensitive_data(data: &serde_json::Value) -> serde_json::Value {
    match data {
        serde_json::Value::Object(map) => {
            let mut sanitized = serde_json::Map::new();
            for (key, value) in map {
                let key_lower = key.to_lowercase();
                if SENSITIVE_FIELDS.iter().any(|s| key_lower.contains(s)) {
                    sanitized.insert(key.clone(), serde_json::Value::String("[REDACTED]".to_string()));
                } else {
                    sanitized.insert(key.clone(), sanitize_sensitive_data(value));
                }
            }
            serde_json::Value::Object(sanitized)
        }
        serde_json::Value::Array(arr) => {
            serde_json::Value::Array(arr.iter().map(sanitize_sensitive_data).collect())
        }
        other => other.clone(),
    }
}

/// List of sensitive field name patterns to redact
const SENSITIVE_FIELDS: &[&str] = &[
    "password",
    "secret",
    "token",
    "api_key",
    "apikey",
    "auth",
    "credential",
    "private",
    "key",
];
