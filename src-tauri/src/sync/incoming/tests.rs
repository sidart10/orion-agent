use super::*;

// =====================================================================
// Helpers
// =====================================================================

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn handler_with_pending(request_id: &str) -> IncomingHandler {
    let mut h = IncomingHandler::new();
    h.register_pending_request(request_id);
    h
}

fn valid_permission_msg(request_id: &str) -> IncomingMessage {
    IncomingMessage::PermissionResponse {
        request_id: request_id.to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    }
}

fn valid_permission_json(request_id: &str, nonce: &str) -> String {
    format!(
        r#"{{"type":"permission_response","request_id":"{}","allowed":true,"nonce":"{}","timestamp":{},"device_id":"test-device"}}"#,
        request_id, nonce, now_millis()
    )
}

fn assert_is_command(result: &HandleResult) {
    assert!(
        matches!(result, HandleResult::Command(_)),
        "Expected Command, got {:?}",
        result
    );
}

fn assert_is_rejected(result: &HandleResult, expected: &str) {
    match result {
        HandleResult::Rejected(reason) => {
            let display = format!("{}", reason);
            let debug = format!("{:?}", reason);
            assert!(
                display.contains(expected) || debug.contains(expected),
                "Expected rejection containing '{}', got display: '{}', debug: '{}'",
                expected,
                display,
                debug
            );
        }
        other => panic!("Expected Rejected, got {:?}", other),
    }
}

fn assert_is_noop(result: &HandleResult) {
    assert!(
        matches!(result, HandleResult::NoOp),
        "Expected NoOp, got {:?}",
        result
    );
}

// =====================================================================
// Group 1: Construction and Initial State (4 tests)
// =====================================================================

#[test]
fn g1_1_new_handler_has_empty_nonce_cache() {
    let h = IncomingHandler::new();
    assert_eq!(h.nonce_cache_size(), 0);
}

#[test]
fn g1_2_new_handler_has_no_pending_requests() {
    let h = IncomingHandler::new();
    assert_eq!(h.pending_request_count(), 0);
}

#[test]
fn g1_3_new_handler_has_no_last_active() {
    let h = IncomingHandler::new();
    assert!(h.last_active().is_none());
}

#[test]
fn g1_4_new_handler_has_empty_rate_counters() {
    let h = IncomingHandler::new();
    assert!(h.rate_counters.is_empty());
}

// =====================================================================
// Group 2: Message Parsing from Raw JSON (10 tests)
// =====================================================================

#[test]
fn g2_1_parse_user_message() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"user_message","text":"hello"}"#;
    let result = h.handle_raw(json);
    assert_is_rejected(&result, "PolicyAuthorityUnavailable");
}

#[test]
fn g2_2_parse_permission_response() {
    let mut h = handler_with_pending("req-1");
    let json = format!(
        r#"{{"type":"permission_response","request_id":"req-1","allowed":true,"nonce":"abc-unique","timestamp":{},"device_id":"dev-1"}}"#,
        now_millis()
    );
    let result = h.handle_raw(&json);
    match &result {
        HandleResult::Command(SidecarCommand::PermissionResponse {
            request_id,
            allowed,
            ..
        }) => {
            assert_eq!(request_id, "req-1");
            assert!(*allowed);
        }
        other => panic!("Expected Command(PermissionResponse), got {:?}", other),
    }
}

#[test]
fn g2_3_parse_ping() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"ping"}"#;
    let result = h.handle_raw(json);
    assert_is_noop(&result);
    // Ping should update last_active
    assert!(h.last_active().is_some());
}

#[test]
fn g2_4_parse_ping_with_device_id() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"ping","device_id":"dev-1"}"#;
    let result = h.handle_raw(json);
    assert_is_noop(&result);
    assert!(h.last_active().is_some());
}

#[test]
fn g2_5_unknown_type_rejected() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"unknown_thing","data":123}"#;
    let result = h.handle_raw(json);
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g2_6_empty_string_rejected() {
    let mut h = IncomingHandler::new();
    let result = h.handle_raw("");
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g2_7_malformed_json_rejected() {
    let mut h = IncomingHandler::new();
    let result = h.handle_raw("{not json");
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g2_8_json_array_rejected() {
    let mut h = IncomingHandler::new();
    let result = h.handle_raw("[1,2,3]");
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g2_9_null_json_rejected() {
    let mut h = IncomingHandler::new();
    let result = h.handle_raw("null");
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g2_10_missing_required_field_rejected() {
    let mut h = IncomingHandler::new();
    // Missing allowed, nonce, timestamp, device_id
    let json = r#"{"type":"permission_response","request_id":"req-1"}"#;
    let result = h.handle_raw(json);
    assert_is_rejected(&result, "InvalidJson");
}

// =====================================================================
// Group 3: UserMessage authority boundary (7 tests)
// =====================================================================

#[test]
fn g3_1_user_message_is_rejected_without_trusted_authority() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::UserMessage {
        text: "hello".to_string(),
        conversation_id: None,
        options: None,
    };
    let result = h.handle(msg);
    assert!(matches!(
        result,
        HandleResult::Rejected(RejectReason::PolicyAuthorityUnavailable)
    ));
}

#[test]
fn g3_2_rejection_does_not_create_a_query_command() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::UserMessage {
        text: "test".to_string(),
        conversation_id: None,
        options: None,
    };
    let result = h.handle(msg);
    assert!(!matches!(result, HandleResult::Command(SidecarCommand::Query { .. })));
}

#[test]
fn g3_3_repeated_user_messages_are_all_rejected() {
    let mut h = IncomingHandler::new();
    let msg1 = IncomingMessage::UserMessage {
        text: "first".to_string(),
        conversation_id: None,
        options: None,
    };
    let msg2 = IncomingMessage::UserMessage {
        text: "second".to_string(),
        conversation_id: None,
        options: None,
    };
    let result1 = h.handle(msg1);
    let result2 = h.handle(msg2);
    assert_is_rejected(&result1, "PolicyAuthorityUnavailable");
    assert_is_rejected(&result2, "PolicyAuthorityUnavailable");
}

#[test]
fn g3_4_conversation_id_cannot_bypass_authority() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::UserMessage {
        text: "hello".to_string(),
        conversation_id: Some("conv-1".to_string()),
        options: None,
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "PolicyAuthorityUnavailable");
}

#[test]
fn g3_5_query_options_cannot_bypass_authority() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::UserMessage {
        text: "hello".to_string(),
        conversation_id: None,
        options: Some(IncomingQueryOptions {
            session_id: Some("s1".to_string()),
            model: Some("opus".to_string()),
        }),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "PolicyAuthorityUnavailable");
}

#[test]
fn g3_mobile_query_never_leaves_parser_unbound() {
    let mut h = IncomingHandler::new();
    let result = h.handle(IncomingMessage::UserMessage {
        text: "hello".to_string(),
        conversation_id: Some("conv-mobile".to_string()),
        options: None,
    });
    assert!(matches!(
        result,
        HandleResult::Rejected(RejectReason::PolicyAuthorityUnavailable)
    ));
}

#[test]
fn g3_6_empty_text_is_still_authority_rejected() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::UserMessage {
        text: "".to_string(),
        conversation_id: None,
        options: None,
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "PolicyAuthorityUnavailable");
}

#[test]
fn g3_7_very_long_text_is_still_authority_rejected() {
    let mut h = IncomingHandler::new();
    let long_text = "x".repeat(100_000);
    let msg = IncomingMessage::UserMessage {
        text: long_text.clone(),
        conversation_id: None,
        options: None,
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "PolicyAuthorityUnavailable");
}

// =====================================================================
// Group 4: PermissionResponse Handling -- Happy Path (5 tests)
// =====================================================================

#[test]
fn g4_1_permission_response_produces_command() {
    let mut h = handler_with_pending("req-1");
    let msg = valid_permission_msg("req-1");
    let result = h.handle(msg);
    match &result {
        HandleResult::Command(SidecarCommand::PermissionResponse {
            request_id,
            allowed,
            message,
        }) => {
            assert_eq!(request_id, "req-1");
            assert!(*allowed);
            assert!(message.is_none());
        }
        other => panic!("Expected Command(PermissionResponse), got {:?}", other),
    }
}

#[test]
fn g4_2_permission_response_allowed_false() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: false,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    match &result {
        HandleResult::Command(SidecarCommand::PermissionResponse { allowed, .. }) => {
            assert!(!*allowed);
        }
        other => panic!("Expected Command(PermissionResponse), got {:?}", other),
    }
}

#[test]
fn g4_3_permission_response_with_message() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: Some("approved for session".to_string()),
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    match &result {
        HandleResult::Command(SidecarCommand::PermissionResponse { message, .. }) => {
            assert_eq!(message.as_deref(), Some("approved for session"));
        }
        other => panic!("Expected Command(PermissionResponse), got {:?}", other),
    }
}

#[test]
fn g4_4_permission_response_request_id_preserved() {
    let mut h = handler_with_pending("req-abc-123");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-abc-123".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    match &result {
        HandleResult::Command(SidecarCommand::PermissionResponse { request_id, .. }) => {
            assert_eq!(request_id, "req-abc-123");
        }
        other => panic!("Expected Command(PermissionResponse), got {:?}", other),
    }
}

#[test]
fn g4_5_permission_response_consumes_nonce() {
    let mut h = handler_with_pending("req-1");
    let nonce = uuid::Uuid::new_v4().to_string();
    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: nonce.clone(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result1 = h.handle(msg1);
    assert_is_command(&result1);

    // Same nonce again should be rejected
    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: nonce.clone(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_rejected(&result2, "NonceReplay");
}

// =====================================================================
// Group 5: Ping Handling (4 tests)
// =====================================================================

#[test]
fn g5_1_ping_returns_noop() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::Ping { device_id: None };
    let result = h.handle(msg);
    assert_is_noop(&result);
}

#[test]
fn g5_2_ping_updates_last_active() {
    let mut h = IncomingHandler::new();
    assert!(h.last_active().is_none());
    let msg = IncomingMessage::Ping { device_id: None };
    let _result = h.handle(msg);
    let active = h.last_active();
    assert!(active.is_some(), "last_active should be Some after ping");
    // Should be very recent (within 1 second)
    assert!(active.unwrap().elapsed().as_secs() < 1);
}

#[test]
fn g5_3_multiple_pings_update_timestamp() {
    let mut h = IncomingHandler::new();
    let msg1 = IncomingMessage::Ping { device_id: None };
    let _r1 = h.handle(msg1);
    let t1 = h.last_active().unwrap();

    // Small delay to ensure different timestamps
    std::thread::sleep(std::time::Duration::from_millis(10));

    let msg2 = IncomingMessage::Ping { device_id: None };
    let _r2 = h.handle(msg2);
    let t2 = h.last_active().unwrap();

    assert!(t2 > t1, "Second ping should have a later timestamp");
}

#[test]
fn g5_4_ping_with_device_id_updates_last_active() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::Ping {
        device_id: Some("dev-1".to_string()),
    };
    let result = h.handle(msg);
    assert_is_noop(&result);
    assert!(h.last_active().is_some());
}

// =====================================================================
// Group 6: Nonce Validation (8 tests)
// =====================================================================

#[test]
fn g6_1_first_nonce_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-1".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g6_2_same_nonce_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-1".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result1 = h.handle(msg1);
    assert_is_command(&result1);

    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-1".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_rejected(&result2, "NonceReplay");
}

#[test]
fn g6_3_different_nonces_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-1".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result1 = h.handle(msg1);
    assert_is_command(&result1);

    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-2".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_command(&result2);
}

#[test]
fn g6_4_cache_bounded_at_10000() {
    let mut h = handler_with_pending("req-1");
    // Insert 10,000 unique nonces (rotate device_id to avoid rate limit)
    for i in 0..MAX_NONCE_CACHE {
        let msg = IncomingMessage::PermissionResponse {
            request_id: "req-1".to_string(),
            allowed: true,
            message: None,
            nonce: format!("nonce-{}", i),
            timestamp: now_millis(),
            device_id: format!("dev-{}", i / RATE_LIMIT_MAX as usize),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
    assert_eq!(h.nonce_cache_size(), MAX_NONCE_CACHE);

    // Insert 10,001st -- should evict the oldest (nonce-0)
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-10000".to_string(),
        timestamp: now_millis(),
        device_id: "dev-evict".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);

    // nonce-0 was evicted, so re-using it should succeed
    let msg_reuse = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-0".to_string(),
        timestamp: now_millis(),
        device_id: "dev-reuse".to_string(),
    };
    let result_reuse = h.handle(msg_reuse);
    assert_is_command(&result_reuse);
}

#[test]
fn g6_5_eviction_order_is_fifo() {
    let mut h = handler_with_pending("req-1");
    // Insert nonces 0 through 10,000 (10,001 total, rotate device_id)
    for i in 0..=MAX_NONCE_CACHE {
        let msg = IncomingMessage::PermissionResponse {
            request_id: "req-1".to_string(),
            allowed: true,
            message: None,
            nonce: format!("nonce-{}", i),
            timestamp: now_millis(),
            device_id: format!("dev-{}", i / RATE_LIMIT_MAX as usize),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }

    // nonce-0 was evicted (FIFO) -- re-use succeeds
    let msg0 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-0".to_string(),
        timestamp: now_millis(),
        device_id: "dev-reuse-0".to_string(),
    };
    let r0 = h.handle(msg0);
    assert_is_command(&r0);

    // nonce-1 was also evicted -- re-use succeeds
    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-1".to_string(),
        timestamp: now_millis(),
        device_id: "dev-reuse-1".to_string(),
    };
    let r1 = h.handle(msg1);
    assert_is_command(&r1);

    // nonce-10000 was NOT evicted -- re-use should fail with NonceReplay
    let msg_last = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-10000".to_string(),
        timestamp: now_millis(),
        device_id: "dev-reuse-2".to_string(),
    };
    let r_last = h.handle(msg_last);
    assert_is_rejected(&r_last, "NonceReplay");
}

#[test]
fn g6_6_empty_nonce_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "MissingField");
}

#[test]
fn g6_7_nonce_is_case_sensitive() {
    let mut h = handler_with_pending("req-1");
    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "Nonce-ABC".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result1 = h.handle(msg1);
    assert_is_command(&result1);

    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-abc".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_command(&result2);
}

#[test]
fn g6_8_nonce_with_special_chars() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce/with+special=chars&".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

// =====================================================================
// Group 7: Timestamp Validation (7 tests)
// =====================================================================

#[test]
fn g7_1_current_timestamp_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g7_2_timestamp_29s_ago_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis() - 29_000,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g7_3_timestamp_30s_ago_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis() - 30_000,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g7_4_timestamp_31s_ago_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis() - 31_000,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "TimestampExpired");
}

#[test]
fn g7_5_timestamp_5min_ago_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis() - 300_000,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "TimestampExpired");
}

#[test]
fn g7_6_future_timestamp_within_5s_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis() + 5_000,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g7_7_future_timestamp_beyond_5s_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis() + 10_000,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "TimestampFuture");
}

// =====================================================================
// Group 8: Pending Request Validation (6 tests)
// =====================================================================

#[test]
fn g8_1_registered_request_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg = valid_permission_msg("req-1");
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g8_2_unregistered_request_rejected() {
    let mut h = IncomingHandler::new();
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "UnknownRequestId");
}

#[test]
fn g8_3_register_and_unregister() {
    let mut h = IncomingHandler::new();
    h.register_pending_request("req-1");
    h.unregister_pending_request("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "UnknownRequestId");
}

#[test]
fn g8_4_multiple_pending_requests() {
    let mut h = IncomingHandler::new();
    h.register_pending_request("req-1");
    h.register_pending_request("req-2");
    h.register_pending_request("req-3");

    let msg = valid_permission_msg("req-2");
    let result = h.handle(msg);
    assert_is_command(&result);
    // Handling does NOT auto-unregister
    assert_eq!(h.pending_request_count(), 3);
}

#[test]
fn g8_5_request_id_case_sensitive() {
    let mut h = IncomingHandler::new();
    h.register_pending_request("Req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(), // lowercase
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "UnknownRequestId");
}

#[test]
fn g8_6_duplicate_register_is_idempotent() {
    let mut h = IncomingHandler::new();
    h.register_pending_request("req-1");
    h.register_pending_request("req-1");
    assert_eq!(h.pending_request_count(), 1);
    let msg = valid_permission_msg("req-1");
    let result = h.handle(msg);
    assert_is_command(&result);
}

// =====================================================================
// Group 9: Rate Limiting (8 tests)
// =====================================================================

#[test]
fn g9_1_first_request_accepted() {
    let mut h = handler_with_pending("req-1");
    let msg = valid_permission_msg("req-1");
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g9_2_ten_requests_accepted() {
    let mut h = IncomingHandler::new();
    for i in 0..10 {
        let req_id = format!("req-{}", i);
        h.register_pending_request(&req_id);
    }
    for i in 0..10 {
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("nonce-{}", i),
            timestamp: now_millis(),
            device_id: "dev-1".to_string(),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
}

#[test]
fn g9_3_eleventh_request_rejected() {
    let mut h = IncomingHandler::new();
    for i in 0..11 {
        let req_id = format!("req-{}", i);
        h.register_pending_request(&req_id);
    }
    // Send 10 -- all accepted
    for i in 0..10 {
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("nonce-{}", i),
            timestamp: now_millis(),
            device_id: "dev-1".to_string(),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
    // 11th should be rate limited
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-10".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-10".to_string(),
        timestamp: now_millis(),
        device_id: "dev-1".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "RateLimited");
}

#[test]
fn g9_4_different_devices_independent() {
    let mut h = IncomingHandler::new();
    for i in 0..20 {
        let req_id = format!("req-{}", i);
        h.register_pending_request(&req_id);
    }
    // 10 from dev-1
    for i in 0..10 {
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("d1-nonce-{}", i),
            timestamp: now_millis(),
            device_id: "dev-1".to_string(),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
    // 10 from dev-2
    for i in 10..20 {
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("d2-nonce-{}", i),
            timestamp: now_millis(),
            device_id: "dev-2".to_string(),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
}

#[test]
fn g9_5_window_resets_after_60s() {
    let mut h = IncomingHandler::new();
    for i in 0..11 {
        h.register_pending_request(&format!("req-{}", i));
    }
    // Send 10 within the window
    for i in 0..10 {
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("nonce-{}", i),
            timestamp: now_millis(),
            device_id: "dev-1".to_string(),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }

    // Move the window start back 61 seconds to simulate time passing
    let old_start = std::time::Instant::now() - std::time::Duration::from_secs(61);
    h.set_rate_window_start_for_test("dev-1", old_start);

    // 11th should now succeed (window reset)
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-10".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-10".to_string(),
        timestamp: now_millis(),
        device_id: "dev-1".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g9_6_window_reset_resets_counter() {
    let mut h = IncomingHandler::new();
    for i in 0..20 {
        h.register_pending_request(&format!("req-{}", i));
    }
    // Send 10 within the window
    for i in 0..10 {
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("nonce-{}", i),
            timestamp: now_millis(),
            device_id: "dev-1".to_string(),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }

    // Move the window start back 61 seconds
    let old_start = std::time::Instant::now() - std::time::Duration::from_secs(61);
    h.set_rate_window_start_for_test("dev-1", old_start);

    // Should be able to send 10 more (counter reset)
    for i in 10..20 {
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("nonce-{}", i),
            timestamp: now_millis(),
            device_id: "dev-1".to_string(),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
}

#[test]
fn g9_7_rate_limit_applies_only_to_permission_response() {
    let mut h = IncomingHandler::new();
    // User messages are not rate limited, but they still fail closed because
    // this parser has no trusted Rust authority to attach to a query.
    for i in 0..20 {
        let msg = IncomingMessage::UserMessage {
            text: format!("message {}", i),
            conversation_id: None,
            options: None,
        };
        let result = h.handle(msg);
        assert_is_rejected(&result, "PolicyAuthorityUnavailable");
    }
}

#[test]
fn g9_8_empty_device_id_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "MissingField");
}

// =====================================================================
// Group 10: Combined Validation Order (6 tests)
// =====================================================================

#[test]
fn g10_1_all_checks_pass() {
    let mut h = handler_with_pending("req-1");
    let msg = valid_permission_msg("req-1");
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g10_2_replayed_nonce_rejected_after_all_stateless_checks() {
    let mut h = handler_with_pending("req-1");
    let nonce = "replay-nonce".to_string();

    // First message consumes the nonce (all checks pass first)
    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: nonce.clone(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let _ = h.handle(msg1);

    // Second message: replayed nonce + valid everything else -> NonceReplay
    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: nonce.clone(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg2);
    assert_is_rejected(&result, "NonceReplay");
}

#[test]
fn g10_3_timestamp_fails_without_consuming_nonce() {
    let mut h = handler_with_pending("req-1");
    let nonce = uuid::Uuid::new_v4().to_string();

    // Valid nonce + expired timestamp -> rejected on timestamp
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: nonce.clone(),
        timestamp: now_millis() - 60_000, // 60s ago -- expired
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "TimestampExpired");

    // The nonce was NOT consumed (timestamp check is before nonce check now).
    // Using the same nonce with a valid timestamp should succeed.
    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: nonce.clone(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_command(&result2);
}

#[test]
fn g10_4_request_fails_before_rate_check() {
    let mut h = IncomingHandler::new();
    // Do NOT register any pending request
    let msg = IncomingMessage::PermissionResponse {
        request_id: "unknown-req".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "UnknownRequestId");

    // Rate counter should NOT have been incremented
    assert!(
        !h.rate_counters.contains_key("test-device")
            || h.rate_counters.get("test-device").unwrap().0 == 0,
        "Rate counter should not be incremented on request_id validation failure"
    );
}

#[test]
fn g10_5_rate_limit_is_last_check() {
    let mut h = IncomingHandler::new();
    h.register_pending_request("req-over-limit");
    // Exhaust the rate limit for "test-device"
    for i in 0..RATE_LIMIT_MAX {
        h.register_pending_request(&format!("req-fill-{}", i));
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-fill-{}", i),
            allowed: true,
            message: None,
            nonce: format!("fill-nonce-{}", i),
            timestamp: now_millis(),
            device_id: "test-device".to_string(),
        };
        let _ = h.handle(msg);
    }
    // Now over the rate limit
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-over-limit".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "RateLimited");
}

#[test]
fn g10_6_failed_validation_does_not_consume_rate_slot_or_nonce() {
    let mut h = handler_with_pending("req-1");
    let nonce = uuid::Uuid::new_v4().to_string();

    // Send a message with expired timestamp -- should be rejected
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: nonce.clone(),
        timestamp: now_millis() - 60_000, // expired
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "TimestampExpired");

    // Rate counter should NOT have been incremented
    let counter = h
        .rate_counters
        .get("test-device")
        .map(|r| r.0)
        .unwrap_or(0);
    assert_eq!(
        counter, 0,
        "Rate counter should not be incremented on timestamp validation failure"
    );

    // Nonce should NOT have been consumed (timestamp failed before nonce check)
    assert_eq!(h.nonce_cache_size(), 0,
        "Nonce should not be consumed when timestamp validation fails");
}

// =====================================================================
// Group 11: Debug Logging (7 tests)
// =====================================================================

#[test]
fn g11_1_user_message_logs_entry() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"user_message","text":"hi"}"#;
    let _ = h.handle_raw(json);
    let logs = h.drain_log_entries();
    assert_eq!(logs.len(), 1, "Should have exactly one log entry");
    assert_eq!(logs[0].direction, Direction::In);
    assert_eq!(logs[0].msg_type, "user_message");
    assert_eq!(logs[0].result, LogResult::Error);
    assert!(logs[0]
        .detail
        .as_deref()
        .is_some_and(|detail| detail.contains("Policy authority unavailable")));
}

#[test]
fn g11_2_permission_response_logs_entry() {
    let mut h = handler_with_pending("req-1");
    let json = valid_permission_json("req-1", "unique-nonce-for-log");
    let _ = h.handle_raw(&json);
    let logs = h.drain_log_entries();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].direction, Direction::In);
    assert_eq!(logs[0].msg_type, "permission_response");
    assert_eq!(logs[0].result, LogResult::Ok);
    let detail = logs[0].detail.as_deref().unwrap_or("");
    assert!(
        detail.contains("req-1") && detail.contains("allowed"),
        "Detail should mention request_id and allowed status, got: {}",
        detail
    );
}

#[test]
fn g11_3_ping_logs_entry() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"ping"}"#;
    let _ = h.handle_raw(json);
    let logs = h.drain_log_entries();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].direction, Direction::In);
    assert_eq!(logs[0].msg_type, "ping");
    assert_eq!(logs[0].result, LogResult::Ok);
}

#[test]
fn g11_4_rejected_message_logs_error() {
    let mut h = handler_with_pending("req-1");
    // First call: consume nonce "abc"
    let json1 = valid_permission_json("req-1", "abc");
    let _ = h.handle_raw(&json1);
    let _ = h.drain_log_entries(); // clear

    // Second call: replay nonce "abc"
    let json2 = valid_permission_json("req-1", "abc");
    let _ = h.handle_raw(&json2);
    let logs = h.drain_log_entries();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].direction, Direction::In);
    assert_eq!(logs[0].msg_type, "permission_response");
    assert_eq!(logs[0].result, LogResult::Error);
    let detail = logs[0].detail.as_deref().unwrap_or("");
    assert!(
        detail.contains("nonce") || detail.contains("replay"),
        "Detail should mention nonce replay, got: {}",
        detail
    );
}

#[test]
fn g11_5_log_includes_size_bytes() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"user_message","text":"hello world"}"#;
    let _ = h.handle_raw(json);
    let logs = h.drain_log_entries();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].size_bytes, json.len());
}

#[test]
fn g11_6_log_timestamp_is_recent() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"ping"}"#;
    let before = chrono::Utc::now();
    let _ = h.handle_raw(json);
    let after = chrono::Utc::now();
    let logs = h.drain_log_entries();
    assert_eq!(logs.len(), 1);
    assert!(logs[0].timestamp >= before);
    assert!(logs[0].timestamp <= after);
}

#[test]
fn g11_7_drain_clears_entries() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"ping"}"#;
    let _ = h.handle_raw(json);
    let logs1 = h.drain_log_entries();
    assert_eq!(logs1.len(), 1);
    let logs2 = h.drain_log_entries();
    assert!(logs2.is_empty(), "Second drain should return empty vec");
}

// =====================================================================
// Group 12: Error Cases and Malformed Input (8 tests)
// =====================================================================

#[test]
fn g12_1_json_with_extra_fields_reaches_authority_gate() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"user_message","text":"hi","extra_field":42}"#;
    let result = h.handle_raw(json);
    assert_is_rejected(&result, "PolicyAuthorityUnavailable");
}

#[test]
fn g12_2_user_message_missing_text_rejected() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"user_message"}"#;
    let result = h.handle_raw(json);
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g12_3_permission_response_missing_nonce_rejected() {
    let mut h = IncomingHandler::new();
    let json = format!(
        r#"{{"type":"permission_response","request_id":"r1","allowed":true,"timestamp":{},"device_id":"d1"}}"#,
        now_millis()
    );
    let result = h.handle_raw(&json);
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g12_4_permission_response_missing_timestamp_rejected() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"permission_response","request_id":"r1","allowed":true,"nonce":"n1","device_id":"d1"}"#;
    let result = h.handle_raw(json);
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g12_5_permission_response_missing_device_id_rejected() {
    let mut h = IncomingHandler::new();
    let json = format!(
        r#"{{"type":"permission_response","request_id":"r1","allowed":true,"nonce":"n1","timestamp":{}}}"#,
        now_millis()
    );
    let result = h.handle_raw(&json);
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g12_6_wrong_type_for_allowed_field() {
    let mut h = IncomingHandler::new();
    let json = format!(
        r#"{{"type":"permission_response","request_id":"r1","allowed":"yes","nonce":"n1","timestamp":{},"device_id":"d1"}}"#,
        now_millis()
    );
    let result = h.handle_raw(&json);
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g12_7_timestamp_as_string_rejected() {
    let mut h = IncomingHandler::new();
    let json = r#"{"type":"permission_response","request_id":"r1","allowed":true,"nonce":"n1","timestamp":"1707800000000","device_id":"d1"}"#;
    let result = h.handle_raw(json);
    assert_is_rejected(&result, "InvalidJson");
}

#[test]
fn g12_8_unicode_text_preserved() {
    let json = r#"{"type":"user_message","text":"😀🎉❤️ café"}"#;
    let parsed: IncomingMessage = serde_json::from_str(json).expect("valid user message");
    match parsed {
        IncomingMessage::UserMessage { text, .. } => {
            assert_eq!(text, "\u{1F600}\u{1F389}\u{2764}\u{FE0F} caf\u{00E9}");
        }
        other => panic!("Expected UserMessage, got {:?}", other),
    }
}

// =====================================================================
// Group 13: Edge Cases and Boundary Conditions (8 tests)
// =====================================================================

#[test]
fn g13_1_zero_timestamp_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: 0,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "TimestampExpired");
}

#[test]
fn g13_2_max_u64_timestamp_rejected() {
    let mut h = handler_with_pending("req-1");
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: u64::MAX,
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "TimestampFuture");
}

#[test]
fn g13_3_nonce_cache_at_exact_capacity() {
    let mut h = handler_with_pending("req-1");
    // Insert exactly 10,000 unique nonces (rotate device_id to avoid rate limit)
    for i in 0..MAX_NONCE_CACHE {
        let msg = IncomingMessage::PermissionResponse {
            request_id: "req-1".to_string(),
            allowed: true,
            message: None,
            nonce: format!("cap-nonce-{}", i),
            timestamp: now_millis(),
            device_id: format!("dev-cap-{}", i / RATE_LIMIT_MAX as usize),
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
    assert_eq!(h.nonce_cache_size(), MAX_NONCE_CACHE);

    // Re-sending any of them should fail
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "cap-nonce-5000".to_string(),
        timestamp: now_millis(),
        device_id: "dev-cap-replay".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "NonceReplay");

    // The 10,001st triggers eviction of the oldest
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "cap-nonce-new".to_string(),
        timestamp: now_millis(),
        device_id: "dev-cap-evict".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g13_4_very_long_nonce_rejected() {
    let mut h = handler_with_pending("req-1");
    let long_nonce = "x".repeat(10_000);
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: long_nonce,
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_rejected(&result, "NonceTooLong");
}

#[test]
fn g13_4b_nonce_at_max_length_accepted() {
    let mut h = handler_with_pending("req-1");
    let max_nonce = "x".repeat(MAX_NONCE_LENGTH);
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: max_nonce.clone(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);

    // Verify it's tracked (replay should fail)
    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: max_nonce,
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_rejected(&result2, "NonceReplay");
}

#[test]
fn g13_5_very_long_request_id() {
    let long_id = "r".repeat(1_000);
    let mut h = handler_with_pending(&long_id);
    let msg = IncomingMessage::PermissionResponse {
        request_id: long_id.clone(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);
}

#[test]
fn g13_6_concurrent_access_pattern() {
    let mut h = IncomingHandler::new();
    // Register 100 pending requests
    for i in 0..100 {
        h.register_pending_request(&format!("req-{}", i));
    }
    // Handle 100 permission_responses (one per request_id)
    // Use 10 different devices to avoid rate limiting (10 per device)
    for i in 0..100 {
        let device_id = format!("dev-{}", i / 10);
        let msg = IncomingMessage::PermissionResponse {
            request_id: format!("req-{}", i),
            allowed: true,
            message: None,
            nonce: format!("conc-nonce-{}", i),
            timestamp: now_millis(),
            device_id,
        };
        let result = h.handle(msg);
        assert_is_command(&result);
    }
}

#[test]
fn g13_7_handle_after_drain_log() {
    let mut h = IncomingHandler::new();
    let json1 = r#"{"type":"ping"}"#;
    let _ = h.handle_raw(json1);
    let logs1 = h.drain_log_entries();
    assert_eq!(logs1.len(), 1);

    let json2 = r#"{"type":"user_message","text":"hello"}"#;
    let _ = h.handle_raw(json2);
    let logs2 = h.drain_log_entries();
    assert_eq!(logs2.len(), 1);
    assert_eq!(logs2[0].msg_type, "user_message");
}

#[test]
fn g13_8_interleaved_message_types() {
    let mut h = IncomingHandler::new();
    h.register_pending_request("req-1");

    // user_message
    let msg1 = IncomingMessage::UserMessage {
        text: "hello".to_string(),
        conversation_id: None,
        options: None,
    };
    let r1 = h.handle(msg1);
    assert_is_rejected(&r1, "PolicyAuthorityUnavailable");

    // ping
    let msg2 = IncomingMessage::Ping { device_id: None };
    let r2 = h.handle(msg2);
    assert_is_noop(&r2);

    // permission_response
    let msg3 = valid_permission_msg("req-1");
    let r3 = h.handle(msg3);
    assert_is_command(&r3);

    // another user_message
    let msg4 = IncomingMessage::UserMessage {
        text: "world".to_string(),
        conversation_id: None,
        options: None,
    };
    let r4 = h.handle(msg4);
    assert_is_rejected(&r4, "PolicyAuthorityUnavailable");

    // another ping
    let msg5 = IncomingMessage::Ping { device_id: None };
    let r5 = h.handle(msg5);
    assert_is_noop(&r5);
}

// =====================================================================
// Group 13b: Payload Size Limits (2 tests)
// =====================================================================

#[test]
fn g13b_1_oversized_json_rejected() {
    let mut h = IncomingHandler::new();
    let huge = "x".repeat(MAX_JSON_SIZE + 1);
    let json = format!(r#"{{"type":"user_message","text":"{}"}}"#, huge);
    let result = h.handle_raw(&json);
    assert_is_rejected(&result, "PayloadTooLarge");
}

#[test]
fn g13b_2_json_at_max_size_reaches_authority_gate() {
    let mut h = IncomingHandler::new();
    // Build a JSON just under the limit
    let prefix = r#"{"type":"user_message","text":""#;
    let suffix = r#""}"#;
    let text_len = MAX_JSON_SIZE - prefix.len() - suffix.len();
    let text = "a".repeat(text_len);
    let json = format!("{}{}{}", prefix, text, suffix);
    assert_eq!(json.len(), MAX_JSON_SIZE);
    let result = h.handle_raw(&json);
    assert_is_rejected(&result, "PolicyAuthorityUnavailable");
}

// =====================================================================
// Group 14: RejectReason Display and Serialization (5 tests)
// =====================================================================

#[test]
fn g14_1_nonce_replay_display() {
    let reason = RejectReason::NonceReplay {
        nonce: "abc".to_string(),
    };
    let display = format!("{}", reason);
    assert!(
        display.contains("abc"),
        "Display should contain the nonce, got: {}",
        display
    );
    assert!(
        display.to_lowercase().contains("nonce")
            || display.to_lowercase().contains("replay"),
        "Display should mention nonce/replay, got: {}",
        display
    );
}

#[test]
fn g14_2_timestamp_expired_display() {
    let reason = RejectReason::TimestampExpired {
        age_secs: 45,
        max_secs: 30,
    };
    let display = format!("{}", reason);
    assert!(
        display.contains("45") && display.contains("30"),
        "Display should contain age and max, got: {}",
        display
    );
}

#[test]
fn g14_3_unknown_request_display() {
    let reason = RejectReason::UnknownRequestId {
        request_id: "req-x".to_string(),
    };
    let display = format!("{}", reason);
    assert!(
        display.contains("req-x"),
        "Display should contain request_id, got: {}",
        display
    );
}

#[test]
fn g14_4_rate_limited_display() {
    let reason = RejectReason::RateLimited {
        device_id: "d1".to_string(),
        count: 11,
        window_secs: 60,
    };
    let display = format!("{}", reason);
    assert!(
        display.contains("11") && display.contains("60"),
        "Display should contain count and window, got: {}",
        display
    );
}

#[test]
fn g14_5_reject_reason_is_debug() {
    let reasons = vec![
        RejectReason::NonceReplay {
            nonce: "n".to_string(),
        },
        RejectReason::TimestampExpired {
            age_secs: 1,
            max_secs: 2,
        },
        RejectReason::TimestampFuture { ahead_secs: 3 },
        RejectReason::PolicyAuthorityUnavailable,
        RejectReason::UnknownRequestId {
            request_id: "r".to_string(),
        },
        RejectReason::RateLimited {
            device_id: "d".to_string(),
            count: 1,
            window_secs: 2,
        },
        RejectReason::InvalidJson {
            detail: "bad".to_string(),
        },
        RejectReason::MissingField {
            field: "f".to_string(),
        },
        RejectReason::PayloadTooLarge {
            size_bytes: 2_000_000,
            max_bytes: 1_048_576,
        },
        RejectReason::NonceTooLong {
            length: 500,
            max_length: 256,
        },
    ];
    for reason in &reasons {
        let debug = format!("{:?}", reason);
        assert!(!debug.is_empty(), "Debug should produce output");
    }
}

// =====================================================================
// Group 15: Pending Request Lifecycle (5 tests)
// =====================================================================

#[test]
fn g15_1_register_then_handle_then_unregister() {
    let mut h = IncomingHandler::new();
    h.register_pending_request("req-1");
    assert_eq!(h.pending_request_count(), 1);

    let msg = valid_permission_msg("req-1");
    let result = h.handle(msg);
    assert_is_command(&result);

    h.unregister_pending_request("req-1");
    assert_eq!(h.pending_request_count(), 0);
}

#[test]
fn g15_2_handle_before_register() {
    let mut h = IncomingHandler::new();
    // Handle before registering -- should be rejected
    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-a".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result1 = h.handle(msg1);
    assert_is_rejected(&result1, "UnknownRequestId");

    // Now register and handle with a NEW nonce
    h.register_pending_request("req-1");
    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-b".to_string(), // different nonce
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_command(&result2);
}

#[test]
fn g15_3_double_response_different_nonces() {
    let mut h = handler_with_pending("req-1");

    let msg1 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: true,
        message: None,
        nonce: "nonce-A".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result1 = h.handle(msg1);
    assert_is_command(&result1);

    // Second response with different nonce -- also succeeds (request_id still registered)
    let msg2 = IncomingMessage::PermissionResponse {
        request_id: "req-1".to_string(),
        allowed: false,
        message: None,
        nonce: "nonce-B".to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result2 = h.handle(msg2);
    assert_is_command(&result2);
}

#[test]
fn g15_4_unregister_nonexistent_is_noop() {
    let mut h = IncomingHandler::new();
    // Should not panic
    h.unregister_pending_request("nonexistent");
    assert_eq!(h.pending_request_count(), 0);
}

#[test]
fn g15_5_many_pending_requests() {
    let mut h = IncomingHandler::new();
    for i in 0..1_000 {
        h.register_pending_request(&format!("req-{}", i));
    }
    assert_eq!(h.pending_request_count(), 1_000);

    // Handle for request #500
    let msg = IncomingMessage::PermissionResponse {
        request_id: "req-500".to_string(),
        allowed: true,
        message: None,
        nonce: uuid::Uuid::new_v4().to_string(),
        timestamp: now_millis(),
        device_id: "test-device".to_string(),
    };
    let result = h.handle(msg);
    assert_is_command(&result);

    // Unregister #500
    h.unregister_pending_request("req-500");
    assert_eq!(h.pending_request_count(), 999);
}
