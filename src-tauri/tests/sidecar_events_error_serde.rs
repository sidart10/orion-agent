//! Serde round-trip coverage for `SidecarEvent::Error` after ISS-20260424-001
//! Tier 1 added four optional upstream-error fields to the variant.
//!
//! Invariants this file locks down:
//!   1. A Pi-engine error JSON payload (camelCase, all four new fields populated)
//!      deserializes into `SidecarEvent::Error` with every field preserved.
//!   2. A legacy Claude-SDK error JSON payload (only the original four fields)
//!      still deserializes — the four new fields are optional and default to
//!      `None` when absent.
//!   3. Round-trip: serialize → parse → re-serialize equals the original JSON
//!      shape (camelCase keys, `None` fields skipped).

use orion_butler_lib::sidecar::events::SidecarEvent;
use serde_json::json;

#[test]
fn pi_engine_error_deserializes_with_all_new_fields() {
    let payload = json!({
        "type": "error",
        "id": "req_test_001",
        "code": "PROVIDER_ERROR",
        "message": "Provider error (google/gemini-3.1-pro-preview) [PROVIDER_ERROR]: Invalid JSON payload received",
        "recoverable": true,
        "upstreamErrorMessage": "Invalid JSON payload received. Unknown name \"$ref\"",
        "upstreamErrorCode": "PROVIDER_ERROR",
        "provider": "google",
        "model": "gemini-3.1-pro-preview"
    });

    let event: SidecarEvent = serde_json::from_value(payload).expect("parse Pi error event");

    match event {
        SidecarEvent::Error {
            id,
            code,
            message,
            recoverable,
            upstream_error_message,
            upstream_error_code,
            provider,
            model,
            diagnostic,
        } => {
            assert_eq!(id, "req_test_001");
            assert_eq!(code, "PROVIDER_ERROR");
            assert!(message.contains("Invalid JSON payload received"));
            assert!(recoverable);
            assert_eq!(
                upstream_error_message.as_deref(),
                Some("Invalid JSON payload received. Unknown name \"$ref\"")
            );
            assert_eq!(upstream_error_code.as_deref(), Some("PROVIDER_ERROR"));
            assert_eq!(provider.as_deref(), Some("google"));
            assert_eq!(model.as_deref(), Some("gemini-3.1-pro-preview"));
        }
        other => panic!("expected SidecarEvent::Error, got {other:?}"),
    }
}

#[test]
fn claude_sdk_error_deserializes_without_new_fields() {
    // Claude SDK path never populates the upstream* / provider / model fields.
    // The serde `default` attribute on the four optional fields must let the
    // legacy payload parse without error.
    let payload = json!({
        "type": "error",
        "id": "req_test_002",
        "code": "AUTH_ERROR",
        "message": "setting up DEVICE_NOT_LINKED",
        "recoverable": false
    });

    let event: SidecarEvent = serde_json::from_value(payload).expect("parse Claude error event");

    match event {
        SidecarEvent::Error {
            id,
            code,
            message,
            recoverable,
            upstream_error_message,
            upstream_error_code,
            provider,
            model,
            diagnostic,
        } => {
            assert_eq!(id, "req_test_002");
            assert_eq!(code, "AUTH_ERROR");
            assert_eq!(message, "setting up DEVICE_NOT_LINKED");
            assert!(!recoverable);
            assert!(upstream_error_message.is_none());
            assert!(upstream_error_code.is_none());
            assert!(provider.is_none());
            assert!(model.is_none());
        }
        other => panic!("expected SidecarEvent::Error, got {other:?}"),
    }
}

#[test]
fn error_event_round_trip_preserves_camel_case_and_skips_none() {
    // Construct the variant directly, serialize, then parse back.
    // Locks both the camelCase serde renames (`upstreamErrorMessage`, etc.) and
    // the `skip_serializing_if = "Option::is_none"` behavior.
    let original = SidecarEvent::Error {
        id: "req_round_trip".to_string(),
        code: "SAFETY_FILTER".to_string(),
        message: "Provider error (google/gemini-3.1-pro) [SAFETY_FILTER]: blocked".to_string(),
        recoverable: true,
        upstream_error_message: Some("Response blocked by safety filter".to_string()),
        upstream_error_code: Some("SAFETY_FILTER".to_string()),
        provider: Some("google".to_string()),
        model: Some("gemini-3.1-pro".to_string()),
        diagnostic: None,
    };

    // Serialize to JSON
    let serialized = serde_json::to_value(&original).expect("serialize");

    // camelCase contract — keys must be camelCase on the wire
    assert_eq!(serialized["type"], "error");
    assert_eq!(serialized["upstreamErrorMessage"], "Response blocked by safety filter");
    assert_eq!(serialized["upstreamErrorCode"], "SAFETY_FILTER");
    assert_eq!(serialized["provider"], "google");
    assert_eq!(serialized["model"], "gemini-3.1-pro");

    // Snake_case field names must NOT appear in the JSON output
    assert!(serialized.get("upstream_error_message").is_none());
    assert!(serialized.get("upstream_error_code").is_none());

    // Round-trip: parse the serialized form back
    let parsed: SidecarEvent = serde_json::from_value(serialized).expect("reparse");
    match parsed {
        SidecarEvent::Error {
            upstream_error_message,
            upstream_error_code,
            provider,
            model,
            ..
        } => {
            assert_eq!(
                upstream_error_message.as_deref(),
                Some("Response blocked by safety filter")
            );
            assert_eq!(upstream_error_code.as_deref(), Some("SAFETY_FILTER"));
            assert_eq!(provider.as_deref(), Some("google"));
            assert_eq!(model.as_deref(), Some("gemini-3.1-pro"));
        }
        other => panic!("expected SidecarEvent::Error, got {other:?}"),
    }
}

#[test]
fn error_event_with_none_fields_omits_keys_on_wire() {
    // When the four new fields are None (Claude SDK path), skip_serializing_if
    // must drop the keys entirely — the legacy payload shape is preserved.
    let legacy = SidecarEvent::Error {
        id: "req_legacy".to_string(),
        code: "PI_SESSION_ERROR".to_string(),
        message: "transient failure".to_string(),
        recoverable: false,
        upstream_error_message: None,
        upstream_error_code: None,
        diagnostic: None,
        provider: None,
        model: None,
    };

    let serialized = serde_json::to_value(&legacy).expect("serialize legacy");
    let obj = serialized.as_object().expect("object");

    assert!(obj.contains_key("id"));
    assert!(obj.contains_key("code"));
    assert!(obj.contains_key("message"));
    assert!(obj.contains_key("recoverable"));
    // Optional fields absent when None
    assert!(!obj.contains_key("upstreamErrorMessage"));
    assert!(!obj.contains_key("upstreamErrorCode"));
    assert!(!obj.contains_key("provider"));
    assert!(!obj.contains_key("model"));
}
