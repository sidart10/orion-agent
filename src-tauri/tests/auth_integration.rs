// P2-07.5: HTTP Integration Tests for PairingSession
//
// Uses mockito to mock the Orion Server HTTP endpoints.
// Tests the stateful PairingSession which orchestrates:
//   POST /v1/auth/request (initiate + complete)
//   GET  /v1/auth/request/status (poll)
//   POST /v1/machines (register)

use base64::Engine;
use crypto_box::PublicKey;
use mockito::{Matcher, Server};
use serde_json::json;

use orion_butler_lib::sync::auth::{
    AuthError, PairingCredentials, PairingSession, PairingState, PollStatus,
};
use orion_butler_lib::sync::crypto::nacl_box;

// =========================================================================
// Helpers
// =========================================================================

fn test_keypair(byte: u8) -> (PublicKey, crypto_box::SecretKey) {
    nacl_box::seed_keypair(&[byte; 32])
}

/// Simulate what mobile sends: encrypt [0x00 || contentDataKey] with desktop's pubkey.
fn mock_mobile_v2_response(
    content_data_key: &[u8; 32],
    desktop_pubkey: &PublicKey,
) -> String {
    let mut payload = Vec::with_capacity(33);
    payload.push(0x00);
    payload.extend_from_slice(content_data_key);
    let encrypted = nacl_box::encrypt_box(&payload, desktop_pubkey);
    base64::engine::general_purpose::STANDARD.encode(&encrypted)
}

// =========================================================================
// Group 9: HTTP Initiate Auth
// =========================================================================

#[tokio::test]
async fn g9_1_initiate_sends_correct_post() {
    let mut server = Server::new_async().await;

    let mock = server
        .mock("POST", "/v1/auth/request")
        .match_header("content-type", "application/json")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    let qr_url = session.initiate().await.unwrap();

    assert!(
        qr_url.starts_with("orion://terminal?"),
        "QR URL must start with orion://terminal?, got: {}",
        qr_url
    );
    assert!(matches!(session.state(), PairingState::Requested));
    mock.assert_async().await;
}

#[tokio::test]
async fn g9_2_initiate_server_error_returns_network_error() {
    let mut server = Server::new_async().await;

    let mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(500)
        .with_body("Internal Server Error")
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    let result = session.initiate().await;

    assert!(
        matches!(result, Err(AuthError::NetworkError(_))),
        "Expected NetworkError, got: {:?}",
        result
    );
    // State should remain Idle on failure
    assert!(matches!(session.state(), PairingState::Idle));
    mock.assert_async().await;
}

#[tokio::test]
async fn g9_3_initiate_malformed_response() {
    let mut server = Server::new_async().await;

    let mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"unexpected": true}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    let result = session.initiate().await;

    assert!(
        matches!(result, Err(AuthError::MalformedResponse(_))),
        "Expected MalformedResponse, got: {:?}",
        result
    );
    mock.assert_async().await;
}

#[tokio::test]
async fn g9_4_initiate_timeout() {
    // Use a server URL that will never respond
    // We configure PairingSession with a very short timeout for testing
    let mut session = PairingSession::with_timeout("http://192.0.2.1:1", 1);
    let result = session.initiate().await;

    assert!(
        matches!(result, Err(AuthError::NetworkError(_))),
        "Expected NetworkError from timeout, got: {:?}",
        result
    );
}

// =========================================================================
// Group 10: HTTP Poll
// =========================================================================

#[tokio::test]
async fn g10_1_poll_pending() {
    let mut server = Server::new_async().await;

    // First: initiate to get into Requested state
    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();
    init_mock.assert_async().await;

    // Now poll
    let poll_mock = server
        .mock("GET", Matcher::Regex(r"/v1/auth/request/status\?publicKey=.+".into()))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"status":"pending"}"#)
        .create_async()
        .await;

    let result = session.poll().await.unwrap();
    assert_eq!(result, PollStatus::Pending);
    poll_mock.assert_async().await;
}

#[tokio::test]
async fn g10_2_poll_authorized() {
    let mut server = Server::new_async().await;

    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();
    init_mock.assert_async().await;

    let poll_mock = server
        .mock("GET", Matcher::Regex(r"/v1/auth/request/status\?publicKey=.+".into()))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"status":"authorized","supportsV2":true}"#)
        .create_async()
        .await;

    let result = session.poll().await.unwrap();
    assert_eq!(result, PollStatus::Authorized { supports_v2: true });
    poll_mock.assert_async().await;
}

#[tokio::test]
async fn g10_3_poll_sends_pubkey_as_query_param() {
    let mut server = Server::new_async().await;

    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();
    init_mock.assert_async().await;

    // The poll URL must contain publicKey= with standard base64 encoding
    let pubkey_b64 = session.public_key_base64().unwrap();
    let expected_path = format!(
        "/v1/auth/request/status?publicKey={}",
        urlencoding::encode(&pubkey_b64)
    );

    let poll_mock = server
        .mock("GET", expected_path.as_str())
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"status":"pending"}"#)
        .create_async()
        .await;

    session.poll().await.unwrap();
    poll_mock.assert_async().await;
}

#[tokio::test]
async fn g10_4_poll_server_error() {
    let mut server = Server::new_async().await;

    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();
    init_mock.assert_async().await;

    let poll_mock = server
        .mock("GET", Matcher::Regex(r"/v1/auth/request/status\?publicKey=.+".into()))
        .with_status(500)
        .with_body("Internal Server Error")
        .create_async()
        .await;

    let result = session.poll().await;
    assert!(
        matches!(result, Err(AuthError::NetworkError(_))),
        "Expected NetworkError, got: {:?}",
        result
    );
    // State should NOT transition to Failed on transient error
    assert!(
        !matches!(session.state(), PairingState::Failed(_)),
        "Transient poll error should not move to Failed state"
    );
    poll_mock.assert_async().await;
}

#[tokio::test]
async fn g10_5_poll_not_found() {
    let mut server = Server::new_async().await;

    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();
    init_mock.assert_async().await;

    let poll_mock = server
        .mock("GET", Matcher::Regex(r"/v1/auth/request/status\?publicKey=.+".into()))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"status":"not_found"}"#)
        .create_async()
        .await;

    let result = session.poll().await.unwrap();
    assert_eq!(result, PollStatus::NotFound);
    poll_mock.assert_async().await;
}

// =========================================================================
// Group 11: HTTP Complete (Token Extraction)
// =========================================================================

#[tokio::test]
async fn g11_1_complete_extracts_token_and_cdk() {
    let mut server = Server::new_async().await;

    // Step 1: Initiate
    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .expect_at_least(1)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();

    // Step 2: Poll → authorized
    let poll_mock = server
        .mock("GET", Matcher::Regex(r"/v1/auth/request/status\?publicKey=.+".into()))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"status":"authorized","supportsV2":true}"#)
        .create_async()
        .await;

    let poll_result = session.poll().await.unwrap();
    assert_eq!(poll_result, PollStatus::Authorized { supports_v2: true });

    // Step 3: Prepare the encrypted v2 response
    let known_cdk: [u8; 32] = [0x42; 32];
    let pubkey = session.public_key().unwrap().clone();
    let encrypted_response = mock_mobile_v2_response(&known_cdk, &pubkey);

    // Remove the initiate mock and replace with the "authorized" response
    init_mock.remove_async().await;
    let complete_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(
            json!({
                "state": "authorized",
                "token": "tok-test-123",
                "response": encrypted_response
            })
            .to_string(),
        )
        .create_async()
        .await;

    // Step 4: Complete
    session.mark_authorized(true);
    let creds = session.complete().await.unwrap();

    assert_eq!(creds.token, "tok-test-123");
    assert_eq!(
        creds.content_data_key.unwrap(),
        known_cdk,
        "extracted CDK must match"
    );
    assert!(matches!(session.state(), PairingState::Complete));
    complete_mock.assert_async().await;
    poll_mock.assert_async().await;
}

#[tokio::test]
async fn g11_2_complete_fails_if_not_authorized() {
    let mut server = Server::new_async().await;

    // Initiate only — don't poll
    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();

    // Try to complete without being in Authorized state
    let result = session.complete().await;
    assert!(
        matches!(result, Err(AuthError::InvalidTransition { .. })),
        "Expected InvalidTransition, got: {:?}",
        result
    );
    init_mock.assert_async().await;
}

#[tokio::test]
async fn g11_3_complete_fails_on_decrypt_error() {
    let mut server = Server::new_async().await;

    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .expect_at_least(1)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();

    let poll_mock = server
        .mock("GET", Matcher::Regex(r"/v1/auth/request/status\?publicKey=.+".into()))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"status":"authorized","supportsV2":true}"#)
        .create_async()
        .await;

    session.poll().await.unwrap();

    // Return garbled response (not a valid NaCl box)
    init_mock.remove_async().await;
    let complete_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(
            json!({
                "state": "authorized",
                "token": "tok-test",
                "response": base64::engine::general_purpose::STANDARD.encode(b"garbled-not-nacl-box")
            })
            .to_string(),
        )
        .create_async()
        .await;

    session.mark_authorized(true);
    let result = session.complete().await;
    assert!(
        matches!(result, Err(AuthError::DecryptionFailed)),
        "Expected DecryptionFailed, got: {:?}",
        result
    );
    assert!(
        matches!(session.state(), PairingState::Failed(_)),
        "State should be Failed after decrypt error"
    );
    complete_mock.assert_async().await;
    poll_mock.assert_async().await;
}

#[tokio::test]
async fn g11_4_complete_v1_fallback_no_cdk() {
    let mut server = Server::new_async().await;

    let init_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"state":"requested"}"#)
        .expect_at_least(1)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.initiate().await.unwrap();

    // Poll returns authorized but supportsV2: false
    let poll_mock = server
        .mock("GET", Matcher::Regex(r"/v1/auth/request/status\?publicKey=.+".into()))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"status":"authorized","supportsV2":false}"#)
        .create_async()
        .await;

    session.poll().await.unwrap();

    // Complete: return a response but v1 (no CDK decryption needed)
    init_mock.remove_async().await;
    let complete_mock = server
        .mock("POST", "/v1/auth/request")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(
            json!({
                "state": "authorized",
                "token": "tok-v1",
                "response": "some-v1-response-string"
            })
            .to_string(),
        )
        .create_async()
        .await;

    session.mark_authorized(false);
    let creds = session.complete().await.unwrap();

    assert_eq!(creds.token, "tok-v1");
    assert!(
        creds.content_data_key.is_none(),
        "v1 fallback should have no CDK"
    );
    assert!(matches!(session.state(), PairingState::Complete));
    complete_mock.assert_async().await;
    poll_mock.assert_async().await;
}

// =========================================================================
// Group 12: HTTP Machine Registration
// =========================================================================

#[tokio::test]
async fn g12_1_register_machine_success() {
    let mut server = Server::new_async().await;

    let mock = server
        .mock("POST", "/v1/machines")
        .match_header("content-type", "application/json")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"id":"machine-1"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    // Set up a completed session with token
    session.set_credentials_for_test("tok-abc", None);

    let result = session
        .register_machine("machine-1", "encrypted-meta", None)
        .await;
    assert!(result.is_ok(), "register_machine should succeed, got: {:?}", result);
    mock.assert_async().await;
}

#[tokio::test]
async fn g12_2_register_machine_includes_auth_header() {
    let mut server = Server::new_async().await;

    let mock = server
        .mock("POST", "/v1/machines")
        .match_header("authorization", "Bearer tok-test-auth")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"id":"m1"}"#)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.set_credentials_for_test("tok-test-auth", None);

    session
        .register_machine("m1", "meta", None)
        .await
        .unwrap();
    mock.assert_async().await;
}

#[tokio::test]
async fn g12_3_register_machine_idempotent() {
    let mut server = Server::new_async().await;

    let mock = server
        .mock("POST", "/v1/machines")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"id":"m1"}"#)
        .expect(2)
        .create_async()
        .await;

    let mut session = PairingSession::new(&server.url());
    session.set_credentials_for_test("tok-abc", None);

    // Call twice — should succeed both times (idempotent)
    session
        .register_machine("m1", "meta", None)
        .await
        .unwrap();
    session
        .register_machine("m1", "meta", None)
        .await
        .unwrap();
    mock.assert_async().await;
}
