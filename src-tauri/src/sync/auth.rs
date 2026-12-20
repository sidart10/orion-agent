// P2-07.5: Server Auth + Machine Registration
//
// Implements the desktop side of the Orion pairing protocol:
// 1. Generate QR URL for mobile scanning
// 2. POST /v1/auth/request to initiate pairing
// 3. Poll GET /v1/auth/request/status until mobile approves
// 4. Extract token + contentDataKey from authorized response
// 5. Register machine via POST /v1/machines

use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::json;
use thiserror::Error;

use super::crypto::nacl_box;

// =========================================================================
// Error Types
// =========================================================================

#[derive(Debug, Error)]
pub enum AuthError {
    #[error("Network error: {0}")]
    NetworkError(String),

    #[error("Malformed server response: {0}")]
    MalformedResponse(String),

    #[error("Unexpected status: {0}")]
    UnexpectedStatus(String),

    #[error("Auth request not yet authorized")]
    NotYetAuthorized,

    #[error("Server returned empty token")]
    EmptyToken,

    #[error("Invalid version byte: expected 0x00, got 0x{0:02x}")]
    InvalidVersionByte(u8),

    #[error("Invalid content data key length: expected 32, got {0}")]
    InvalidKeyLength(usize),

    #[error("NaCl box decryption failed")]
    DecryptionFailed,

    #[error("Base64 decode error: {0}")]
    Base64DecodeError(String),

    #[error("Invalid state transition: {from} -> {to}")]
    InvalidTransition { from: String, to: String },

    #[error("QR code expired ({elapsed_secs}s elapsed, max {max_secs}s)")]
    QrExpired { elapsed_secs: u64, max_secs: u64 },

    #[error("QR code already used")]
    QrAlreadyUsed,
}

// =========================================================================
// Protocol Types
// =========================================================================

#[derive(Debug, Clone, PartialEq)]
pub enum PollStatus {
    Pending,
    Authorized { supports_v2: bool },
    NotFound,
}

#[derive(Debug, Clone)]
pub struct AuthResult {
    pub token: String,
    pub response: String,
}

#[derive(Debug, Clone)]
pub struct PairingCredentials {
    pub token: String,
    pub content_data_key: Option<[u8; 32]>,
}

// =========================================================================
// Pairing State Machine
// =========================================================================

#[derive(Debug, Clone, PartialEq)]
pub enum PairingState {
    Idle,
    Requested,
    Polling,
    Authorized,
    Complete,
    Failed(String),
}

impl std::fmt::Display for PairingState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PairingState::Idle => write!(f, "Idle"),
            PairingState::Requested => write!(f, "Requested"),
            PairingState::Polling => write!(f, "Polling"),
            PairingState::Authorized => write!(f, "Authorized"),
            PairingState::Complete => write!(f, "Complete"),
            PairingState::Failed(reason) => write!(f, "Failed({})", reason),
        }
    }
}

// =========================================================================
// Pure Functions
// =========================================================================

/// Generate the QR URL for mobile scanning.
///
/// Format: `orion://terminal?<base64url-no-pad(publicKey)>`
/// Mobile's `useConnectTerminal.ts:24` expects this exact scheme.
pub fn qr_url(public_key: &crypto_box::PublicKey) -> String {
    let encoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(public_key.as_bytes());
    format!("orion://terminal?{}", encoded)
}

/// Build the POST body for `POST /v1/auth/request`.
///
/// Returns `{ "publicKey": "<standard-base64>", "supportsV2": true }`.
/// Note: POST uses standard base64, not base64url (unlike the QR URL).
pub fn auth_request_body(public_key: &crypto_box::PublicKey) -> serde_json::Value {
    let encoded = base64::engine::general_purpose::STANDARD
        .encode(public_key.as_bytes());
    json!({
        "publicKey": encoded,
        "supportsV2": true
    })
}

/// Parse the response from `GET /v1/auth/request/status`.
///
/// The GET endpoint returns a field named `status` (NOT `state`).
pub fn parse_poll_response(body: &serde_json::Value) -> Result<PollStatus, AuthError> {
    let status = body.get("status")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AuthError::MalformedResponse(
            "missing or non-string 'status' field".to_string()
        ))?;

    match status {
        "pending" => Ok(PollStatus::Pending),
        "not_found" => Ok(PollStatus::NotFound),
        "authorized" => {
            let supports_v2 = body.get("supportsV2")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            Ok(PollStatus::Authorized { supports_v2 })
        }
        other => Err(AuthError::UnexpectedStatus(other.to_string())),
    }
}

/// Parse the response from the second `POST /v1/auth/request` (after mobile approves).
///
/// The POST endpoint returns a field named `state` (NOT `status`).
pub fn parse_auth_response(body: &serde_json::Value) -> Result<AuthResult, AuthError> {
    let state = body.get("state")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AuthError::MalformedResponse(
            "missing or non-string 'state' field".to_string()
        ))?;

    match state {
        "authorized" => {
            let token = body.get("token")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AuthError::MalformedResponse(
                    "missing 'token' field".to_string()
                ))?;
            if token.is_empty() {
                return Err(AuthError::EmptyToken);
            }
            let response = body.get("response")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AuthError::MalformedResponse(
                    "missing 'response' field".to_string()
                ))?;
            Ok(AuthResult {
                token: token.to_string(),
                response: response.to_string(),
            })
        }
        "requested" => Err(AuthError::NotYetAuthorized),
        other => Err(AuthError::MalformedResponse(
            format!("unexpected state: {}", other)
        )),
    }
}

/// Decrypt the mobile's v2 response to extract the 32-byte contentDataKey.
///
/// The encrypted response is base64-encoded. After decryption, the plaintext
/// must be exactly 33 bytes: `[0x00 version byte] + [32-byte contentDataKey]`.
pub fn extract_content_data_key(
    encrypted_response: &str,
    secret_key: &crypto_box::SecretKey,
) -> Result<[u8; 32], AuthError> {
    let encrypted = base64::engine::general_purpose::STANDARD
        .decode(encrypted_response)
        .map_err(|e| AuthError::Base64DecodeError(e.to_string()))?;

    let decrypted = nacl_box::decrypt_box(&encrypted, secret_key)
        .map_err(|_| AuthError::DecryptionFailed)?;

    if decrypted.is_empty() {
        return Err(AuthError::InvalidKeyLength(0));
    }

    let version = decrypted[0];
    if version != 0x00 {
        return Err(AuthError::InvalidVersionByte(version));
    }

    let key_bytes = &decrypted[1..];
    if key_bytes.len() != 32 {
        return Err(AuthError::InvalidKeyLength(key_bytes.len()));
    }

    let mut cdk = [0u8; 32];
    cdk.copy_from_slice(key_bytes);
    Ok(cdk)
}

/// Build the POST body for `POST /v1/machines`.
///
/// Returns `{ "id": "...", "metadata": "..." }` with optional `"dataEncryptionKey"`.
pub fn machine_registration_body(
    machine_id: &str,
    encrypted_metadata: &str,
    data_encryption_key: Option<&str>,
) -> serde_json::Value {
    let mut body = json!({
        "id": machine_id,
        "metadata": encrypted_metadata,
    });
    if let Some(dek) = data_encryption_key {
        body.as_object_mut().unwrap()
            .insert("dataEncryptionKey".to_string(), json!(dek));
    }
    body
}

// =========================================================================
// Pairing State Machine
// =========================================================================

impl PairingState {
    /// Check whether transitioning from the current state to `next` is valid.
    ///
    /// Valid transitions: Idle → Requested → Polling → Authorized → Complete
    /// Any non-Failed state can transition to Failed. Failed is terminal.
    pub fn can_transition_to(&self, next: &PairingState) -> bool {
        match (self, next) {
            // Happy path: linear progression
            (PairingState::Idle, PairingState::Requested) => true,
            (PairingState::Requested, PairingState::Polling) => true,
            (PairingState::Polling, PairingState::Authorized) => true,
            (PairingState::Authorized, PairingState::Complete) => true,
            // Any non-Failed state can fail
            (PairingState::Failed(_), _) => false,
            (_, PairingState::Failed(_)) => true,
            // Everything else is invalid
            _ => false,
        }
    }
}

// =========================================================================
// PairingSession — stateful HTTP orchestrator
// =========================================================================

/// Maximum time a QR code is valid (5 minutes).
pub const QR_EXPIRY_SECS: u64 = 300;

pub struct PairingSession {
    server_url: String,
    client: reqwest::Client,
    state: PairingState,
    public_key: Option<crypto_box::PublicKey>,
    secret_key: Option<crypto_box::SecretKey>,
    supports_v2: bool,
    token: Option<String>,
    content_data_key: Option<[u8; 32]>,
    /// When the pairing session was created (QR generated).
    created_at: Option<Instant>,
    /// QR expiry duration (defaults to QR_EXPIRY_SECS).
    expiry: Duration,
    /// Whether this QR has been used (single-use enforcement).
    used: bool,
}

impl PairingSession {
    pub fn new(server_url: &str) -> Self {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("failed to build HTTP client");
        Self {
            server_url: server_url.to_string(),
            client,
            state: PairingState::Idle,
            public_key: None,
            secret_key: None,
            supports_v2: false,
            token: None,
            content_data_key: None,
            created_at: None,
            expiry: Duration::from_secs(QR_EXPIRY_SECS),
            used: false,
        }
    }

    pub fn with_timeout(server_url: &str, timeout_secs: u64) -> Self {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(timeout_secs))
            .build()
            .expect("failed to build HTTP client");
        Self {
            server_url: server_url.to_string(),
            client,
            state: PairingState::Idle,
            public_key: None,
            secret_key: None,
            supports_v2: false,
            token: None,
            content_data_key: None,
            created_at: None,
            expiry: Duration::from_secs(QR_EXPIRY_SECS),
            used: false,
        }
    }

    pub fn state(&self) -> &PairingState {
        &self.state
    }

    /// Whether this session's QR has expired.
    pub fn is_expired(&self) -> bool {
        self.created_at
            .map(|t| t.elapsed() > self.expiry)
            .unwrap_or(false)
    }

    /// Whether this session's QR has been used.
    pub fn is_used(&self) -> bool {
        self.used
    }

    /// Validate that the QR is still usable (not expired, not used).
    fn validate_qr(&self) -> Result<(), AuthError> {
        if self.used {
            return Err(AuthError::QrAlreadyUsed);
        }
        if let Some(created) = self.created_at {
            let elapsed = created.elapsed();
            if elapsed > self.expiry {
                return Err(AuthError::QrExpired {
                    elapsed_secs: elapsed.as_secs(),
                    max_secs: self.expiry.as_secs(),
                });
            }
        }
        Ok(())
    }

    pub fn public_key(&self) -> Result<&crypto_box::PublicKey, AuthError> {
        self.public_key.as_ref().ok_or_else(|| AuthError::InvalidTransition {
            from: self.state.to_string(),
            to: "public_key requires initiate() first".to_string(),
        })
    }

    /// Return the public key as standard base64 (for query parameters).
    pub fn public_key_base64(&self) -> Result<String, AuthError> {
        Ok(base64::engine::general_purpose::STANDARD
            .encode(self.public_key()?.as_bytes()))
    }

    /// Initiate pairing: generate keypair, POST /v1/auth/request, return QR URL.
    pub async fn initiate(&mut self) -> Result<String, AuthError> {
        // Generate keypair
        use crypto_box::aead::OsRng;
        let secret_key = crypto_box::SecretKey::generate(&mut OsRng);
        let public_key = secret_key.public_key();

        let body = auth_request_body(&public_key);

        let response = self
            .client
            .post(format!("{}/v1/auth/request", self.server_url))
            .json(&body)
            .send()
            .await
            .map_err(|e| AuthError::NetworkError(e.to_string()))?;

        if !response.status().is_success() {
            return Err(AuthError::NetworkError(format!(
                "HTTP {}",
                response.status()
            )));
        }

        let resp_body: serde_json::Value = response
            .json()
            .await
            .map_err(|e| AuthError::MalformedResponse(e.to_string()))?;

        // Verify server acknowledged the request
        let state_val = resp_body
            .get("state")
            .and_then(|v| v.as_str())
            .ok_or_else(|| {
                AuthError::MalformedResponse("missing 'state' field in response".to_string())
            })?;

        if state_val != "requested" && state_val != "authorized" {
            return Err(AuthError::MalformedResponse(format!(
                "unexpected state: {}",
                state_val
            )));
        }

        let url = qr_url(&public_key);
        self.public_key = Some(public_key);
        self.secret_key = Some(secret_key);
        self.state = PairingState::Requested;
        self.created_at = Some(Instant::now());
        self.used = false;
        Ok(url)
    }

    /// Poll for mobile approval: GET /v1/auth/request/status?publicKey=<base64>.
    ///
    /// Returns `QrExpired` if the QR code has exceeded its TTL,
    /// or `QrAlreadyUsed` if the QR was already consumed.
    pub async fn poll(&mut self) -> Result<PollStatus, AuthError> {
        self.validate_qr()?;

        if self.state == PairingState::Requested {
            self.state = PairingState::Polling;
        }

        let pk_b64 = self.public_key_base64()?;

        let response = self
            .client
            .get(format!(
                "{}/v1/auth/request/status?publicKey={}",
                self.server_url,
                urlencoding::encode(&pk_b64)
            ))
            .send()
            .await
            .map_err(|e| AuthError::NetworkError(e.to_string()))?;

        if !response.status().is_success() {
            return Err(AuthError::NetworkError(format!(
                "HTTP {}",
                response.status()
            )));
        }

        let resp_body: serde_json::Value = response
            .json()
            .await
            .map_err(|e| AuthError::MalformedResponse(e.to_string()))?;

        parse_poll_response(&resp_body)
    }

    /// Mark the session as authorized (called after poll returns Authorized).
    /// Also marks the QR as used (single-use enforcement).
    pub fn mark_authorized(&mut self, supports_v2: bool) {
        self.supports_v2 = supports_v2;
        self.state = PairingState::Authorized;
        self.used = true;
    }

    /// Complete pairing: re-POST /v1/auth/request to get token + encrypted response.
    pub async fn complete(&mut self) -> Result<PairingCredentials, AuthError> {
        if self.state != PairingState::Authorized {
            return Err(AuthError::InvalidTransition {
                from: self.state.to_string(),
                to: "Complete".to_string(),
            });
        }

        let public_key = self.public_key()?;
        let body = auth_request_body(public_key);

        let response = self
            .client
            .post(format!("{}/v1/auth/request", self.server_url))
            .json(&body)
            .send()
            .await
            .map_err(|e| {
                self.state = PairingState::Failed(e.to_string());
                AuthError::NetworkError(e.to_string())
            })?;

        if !response.status().is_success() {
            let msg = format!("HTTP {}", response.status());
            self.state = PairingState::Failed(msg.clone());
            return Err(AuthError::NetworkError(msg));
        }

        let resp_body: serde_json::Value = response
            .json()
            .await
            .map_err(|e| {
                self.state = PairingState::Failed(e.to_string());
                AuthError::MalformedResponse(e.to_string())
            })?;

        let auth_result = parse_auth_response(&resp_body).map_err(|e| {
            self.state = PairingState::Failed(format!("{}", e));
            e
        })?;

        self.token = Some(auth_result.token.clone());

        let cdk = if self.supports_v2 {
            let secret_key = self.secret_key.as_ref().ok_or_else(|| AuthError::InvalidTransition {
                from: self.state.to_string(),
                to: "complete requires initiate() first (no secret key)".to_string(),
            })?;
            match extract_content_data_key(&auth_result.response, secret_key) {
                Ok(key) => {
                    self.content_data_key = Some(key);
                    Some(key)
                }
                Err(e) => {
                    self.state = PairingState::Failed(format!("{}", e));
                    return Err(e);
                }
            }
        } else {
            None
        };

        self.state = PairingState::Complete;
        Ok(PairingCredentials {
            token: auth_result.token,
            content_data_key: cdk,
        })
    }

    /// Register a machine with the server: POST /v1/machines.
    pub async fn register_machine(
        &self,
        machine_id: &str,
        encrypted_metadata: &str,
        data_encryption_key: Option<&str>,
    ) -> Result<(), AuthError> {
        let token = self
            .token
            .as_ref()
            .ok_or_else(|| AuthError::NetworkError("no token available".to_string()))?;

        let body = machine_registration_body(machine_id, encrypted_metadata, data_encryption_key);

        let response = self
            .client
            .post(format!("{}/v1/machines", self.server_url))
            .header("authorization", format!("Bearer {}", token))
            .json(&body)
            .send()
            .await
            .map_err(|e| AuthError::NetworkError(e.to_string()))?;

        if !response.status().is_success() {
            return Err(AuthError::NetworkError(format!(
                "HTTP {}",
                response.status()
            )));
        }

        Ok(())
    }

    /// Test helper: set credentials directly without going through the full flow.
    #[doc(hidden)]
    pub fn set_credentials_for_test(&mut self, token: &str, cdk: Option<[u8; 32]>) {
        self.token = Some(token.to_string());
        self.content_data_key = cdk;
        self.state = PairingState::Complete;
    }

    /// Test helper: override created_at for expiry testing.
    #[cfg(test)]
    pub fn set_created_at_for_test(&mut self, instant: Instant) {
        self.created_at = Some(instant);
    }

    /// Test helper: override the expiry duration.
    #[cfg(test)]
    pub fn set_expiry_for_test(&mut self, duration: Duration) {
        self.expiry = duration;
    }

    /// Test helper: set the used flag.
    #[cfg(test)]
    pub fn set_used_for_test(&mut self, used: bool) {
        self.used = used;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // =====================================================================
    // Helper: create a keypair from a deterministic seed
    // =====================================================================
    fn test_keypair(byte: u8) -> (crypto_box::PublicKey, crypto_box::SecretKey) {
        nacl_box::seed_keypair(&[byte; 32])
    }

    // =====================================================================
    // Group 7: Pairing State Machine Transitions
    // =====================================================================

    #[test]
    fn g7_1_initial_state_is_idle() {
        let state = PairingState::Idle;
        assert!(state.can_transition_to(&PairingState::Requested));
    }

    #[test]
    fn g7_2_valid_transitions() {
        // Idle -> Requested -> Polling -> Authorized -> Complete
        assert!(PairingState::Idle.can_transition_to(&PairingState::Requested));
        assert!(PairingState::Requested.can_transition_to(&PairingState::Polling));
        assert!(PairingState::Polling.can_transition_to(&PairingState::Authorized));
        assert!(PairingState::Authorized.can_transition_to(&PairingState::Complete));
    }

    #[test]
    fn g7_3_invalid_transition_idle_to_polling() {
        assert!(!PairingState::Idle.can_transition_to(&PairingState::Polling));
    }

    #[test]
    fn g7_4_invalid_transition_polling_to_complete() {
        assert!(!PairingState::Polling.can_transition_to(&PairingState::Complete));
    }

    #[test]
    fn g7_5_any_state_can_transition_to_failed() {
        let reason = "test error".to_string();
        assert!(PairingState::Idle.can_transition_to(&PairingState::Failed(reason.clone())));
        assert!(PairingState::Requested.can_transition_to(&PairingState::Failed(reason.clone())));
        assert!(PairingState::Polling.can_transition_to(&PairingState::Failed(reason.clone())));
        assert!(PairingState::Authorized.can_transition_to(&PairingState::Failed(reason.clone())));
        assert!(PairingState::Complete.can_transition_to(&PairingState::Failed(reason.clone())));
    }

    #[test]
    fn g7_6_failed_is_terminal() {
        let failed = PairingState::Failed("done".to_string());
        assert!(!failed.can_transition_to(&PairingState::Idle));
        assert!(!failed.can_transition_to(&PairingState::Requested));
        assert!(!failed.can_transition_to(&PairingState::Polling));
        assert!(!failed.can_transition_to(&PairingState::Authorized));
        assert!(!failed.can_transition_to(&PairingState::Complete));
        // Failed -> Failed is also not valid (terminal means terminal)
        assert!(!failed.can_transition_to(&PairingState::Failed("other".to_string())));
    }

    // =====================================================================
    // Group 1: QR URL Generation
    // =====================================================================

    #[test]
    fn g1_1_qr_url_has_correct_scheme() {
        let (pub_key, _) = test_keypair(0xAA);
        let url = qr_url(&pub_key);
        assert!(url.starts_with("orion://terminal?"),
            "QR URL must start with orion://terminal?, got: {}", url);
    }

    #[test]
    fn g1_2_qr_url_pubkey_is_base64url() {
        let (pub_key, _) = test_keypair(0xBB);
        let url = qr_url(&pub_key);
        let encoded = &url["orion://terminal?".len()..];
        // base64url: no +, no /, no = padding
        assert!(!encoded.contains('+'), "base64url must not contain '+': {}", encoded);
        assert!(!encoded.contains('/'), "base64url must not contain '/': {}", encoded);
        assert!(!encoded.contains('='), "base64url must not contain '=': {}", encoded);
        // Must be non-empty
        assert!(!encoded.is_empty(), "encoded pubkey must not be empty");
    }

    #[test]
    fn g1_3_qr_url_roundtrip_pubkey() {
        let (pub_key, _) = test_keypair(0xCC);
        let url = qr_url(&pub_key);
        let encoded = &url["orion://terminal?".len()..];
        let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(encoded)
            .expect("should be valid base64url");
        assert_eq!(decoded.len(), 32, "pubkey should be 32 bytes");
        assert_eq!(decoded.as_slice(), pub_key.as_bytes(),
            "decoded pubkey must match original");
    }

    #[test]
    fn g1_4_qr_url_deterministic() {
        let (pub_key, _) = test_keypair(0xDD);
        let url1 = qr_url(&pub_key);
        let url2 = qr_url(&pub_key);
        assert_eq!(url1, url2, "same pubkey must produce same URL");
    }

    #[test]
    fn g1_5_qr_url_different_keys_different_urls() {
        let (pk1, _) = test_keypair(0x01);
        let (pk2, _) = test_keypair(0x02);
        assert_ne!(qr_url(&pk1), qr_url(&pk2));
    }

    // =====================================================================
    // Group 2: Auth Request Body Construction
    // =====================================================================

    #[test]
    fn g2_1_body_has_public_key_as_base64() {
        let (pub_key, _) = test_keypair(0xAA);
        let body = auth_request_body(&pub_key);
        let pk_str = body["publicKey"].as_str().expect("publicKey must be a string");
        // Standard base64 (not base64url)
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(pk_str)
            .expect("publicKey must be valid standard base64");
        assert_eq!(decoded.len(), 32);
    }

    #[test]
    fn g2_2_body_has_supports_v2_true() {
        let (pub_key, _) = test_keypair(0xAA);
        let body = auth_request_body(&pub_key);
        assert_eq!(body["supportsV2"], json!(true));
    }

    #[test]
    fn g2_3_body_has_exactly_two_fields() {
        let (pub_key, _) = test_keypair(0xAA);
        let body = auth_request_body(&pub_key);
        let obj = body.as_object().expect("body must be an object");
        assert_eq!(obj.len(), 2, "body should have exactly 2 fields, got: {:?}", obj.keys().collect::<Vec<_>>());
    }

    #[test]
    fn g2_4_body_pubkey_matches_input() {
        let (pub_key, _) = test_keypair(0xBB);
        let body = auth_request_body(&pub_key);
        let pk_str = body["publicKey"].as_str().unwrap();
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(pk_str).unwrap();
        assert_eq!(decoded.as_slice(), pub_key.as_bytes());
    }

    // =====================================================================
    // Group 3: Poll Response Parsing (GET /v1/auth/request/status)
    // =====================================================================

    #[test]
    fn g3_1_parse_pending_status() {
        let body = json!({ "status": "pending" });
        let result = parse_poll_response(&body).unwrap();
        assert_eq!(result, PollStatus::Pending);
    }

    #[test]
    fn g3_2_parse_authorized_status() {
        let body = json!({ "status": "authorized", "supportsV2": true });
        let result = parse_poll_response(&body).unwrap();
        assert_eq!(result, PollStatus::Authorized { supports_v2: true });
    }

    #[test]
    fn g3_3_parse_authorized_v1_fallback() {
        let body = json!({ "status": "authorized", "supportsV2": false });
        let result = parse_poll_response(&body).unwrap();
        assert_eq!(result, PollStatus::Authorized { supports_v2: false });
    }

    #[test]
    fn g3_4_parse_not_found_status() {
        let body = json!({ "status": "not_found" });
        let result = parse_poll_response(&body).unwrap();
        assert_eq!(result, PollStatus::NotFound);
    }

    #[test]
    fn g3_5_parse_unknown_status_returns_error() {
        let body = json!({ "status": "expired" });
        let result = parse_poll_response(&body);
        assert!(matches!(result, Err(AuthError::UnexpectedStatus(_))));
    }

    #[test]
    fn g3_6_parse_missing_status_field_returns_error() {
        // This has "state" not "status" — wrong field name for GET endpoint
        let body = json!({ "state": "pending" });
        let result = parse_poll_response(&body);
        assert!(matches!(result, Err(AuthError::MalformedResponse(_))),
            "Using 'state' instead of 'status' should be MalformedResponse");
    }

    #[test]
    fn g3_7_parse_empty_object_returns_error() {
        let body = json!({});
        let result = parse_poll_response(&body);
        assert!(matches!(result, Err(AuthError::MalformedResponse(_))));
    }

    // =====================================================================
    // Group 4: Auth Response Parsing (POST /v1/auth/request — second call)
    // =====================================================================

    #[test]
    fn g4_1_parse_authorized_response() {
        let body = json!({
            "state": "authorized",
            "token": "tok-abc123",
            "response": "b64encrypteddata"
        });
        let result = parse_auth_response(&body).unwrap();
        assert_eq!(result.token, "tok-abc123");
        assert_eq!(result.response, "b64encrypteddata");
    }

    #[test]
    fn g4_2_parse_requested_state() {
        let body = json!({ "state": "requested" });
        let result = parse_auth_response(&body);
        assert!(matches!(result, Err(AuthError::NotYetAuthorized)));
    }

    #[test]
    fn g4_3_parse_missing_token_returns_error() {
        let body = json!({ "state": "authorized", "response": "data" });
        let result = parse_auth_response(&body);
        assert!(matches!(result, Err(AuthError::MalformedResponse(_))));
    }

    #[test]
    fn g4_4_parse_missing_response_returns_error() {
        let body = json!({ "state": "authorized", "token": "tok" });
        let result = parse_auth_response(&body);
        assert!(matches!(result, Err(AuthError::MalformedResponse(_))));
    }

    #[test]
    fn g4_5_parse_wrong_field_name_returns_error() {
        // This has "status" not "state" — wrong field name for POST endpoint
        let body = json!({
            "status": "authorized",
            "token": "tok",
            "response": "data"
        });
        let result = parse_auth_response(&body);
        assert!(matches!(result, Err(AuthError::MalformedResponse(_)) | Err(AuthError::NotYetAuthorized)),
            "Using 'status' instead of 'state' should fail");
    }

    #[test]
    fn g4_6_parse_empty_token_returns_error() {
        let body = json!({
            "state": "authorized",
            "token": "",
            "response": "data"
        });
        let result = parse_auth_response(&body);
        assert!(matches!(result, Err(AuthError::EmptyToken)));
    }

    // =====================================================================
    // Group 5: v2 Response Decryption
    // =====================================================================

    /// Simulate what mobile's authApprove.ts does: encrypt [0x00 || contentDataKey]
    /// with the desktop's public key using NaCl Box.
    fn mock_mobile_v2_response(
        content_data_key: &[u8; 32],
        desktop_pubkey: &crypto_box::PublicKey,
    ) -> String {
        let mut payload = Vec::with_capacity(33);
        payload.push(0x00); // version byte
        payload.extend_from_slice(content_data_key);
        let encrypted = nacl_box::encrypt_box(&payload, desktop_pubkey);
        base64::engine::general_purpose::STANDARD.encode(&encrypted)
    }

    #[test]
    fn g5_1_decrypt_valid_v2_response() {
        let (pub_key, sec_key) = test_keypair(0xAA);
        let cdk: [u8; 32] = [0x42; 32];
        let encrypted = mock_mobile_v2_response(&cdk, &pub_key);
        let result = extract_content_data_key(&encrypted, &sec_key).unwrap();
        assert_eq!(result, cdk);
    }

    #[test]
    fn g5_2_version_byte_must_be_zero() {
        let (pub_key, sec_key) = test_keypair(0xBB);
        // Build a v2 response with version byte 0x01 (invalid)
        let mut payload = Vec::with_capacity(33);
        payload.push(0x01); // WRONG version byte
        payload.extend_from_slice(&[0x42; 32]);
        let encrypted = nacl_box::encrypt_box(&payload, &pub_key);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&encrypted);
        let result = extract_content_data_key(&encoded, &sec_key);
        assert!(matches!(result, Err(AuthError::InvalidVersionByte(0x01))),
            "Expected InvalidVersionByte(0x01), got: {:?}", result);
    }

    #[test]
    fn g5_3_payload_must_be_33_bytes() {
        let (pub_key, sec_key) = test_keypair(0xCC);
        // Only 17 bytes: version + 16 bytes (too short)
        let mut payload = vec![0x00];
        payload.extend_from_slice(&[0x42; 16]);
        let encrypted = nacl_box::encrypt_box(&payload, &pub_key);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&encrypted);
        let result = extract_content_data_key(&encoded, &sec_key);
        assert!(matches!(result, Err(AuthError::InvalidKeyLength(_))));
    }

    #[test]
    fn g5_4_payload_too_long_returns_error() {
        let (pub_key, sec_key) = test_keypair(0xDD);
        // 65 bytes: version + 64 bytes (too long)
        let mut payload = vec![0x00];
        payload.extend_from_slice(&[0x42; 64]);
        let encrypted = nacl_box::encrypt_box(&payload, &pub_key);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&encrypted);
        let result = extract_content_data_key(&encoded, &sec_key);
        assert!(matches!(result, Err(AuthError::InvalidKeyLength(_))));
    }

    #[test]
    fn g5_5_invalid_base64_returns_error() {
        let (_, sec_key) = test_keypair(0xEE);
        let result = extract_content_data_key("not-valid-base64!!!", &sec_key);
        assert!(matches!(result, Err(AuthError::Base64DecodeError(_))));
    }

    #[test]
    fn g5_6_wrong_secret_key_returns_error() {
        let (pub_key_a, _) = test_keypair(0xAA);
        let (_, sec_key_b) = test_keypair(0xBB);
        let cdk: [u8; 32] = [0x42; 32];
        let encrypted = mock_mobile_v2_response(&cdk, &pub_key_a);
        // Try to decrypt with wrong key
        let result = extract_content_data_key(&encrypted, &sec_key_b);
        assert!(matches!(result, Err(AuthError::DecryptionFailed)));
    }

    #[test]
    fn g5_7_empty_response_returns_error() {
        let (_, sec_key) = test_keypair(0xCC);
        let result = extract_content_data_key("", &sec_key);
        assert!(matches!(result, Err(AuthError::Base64DecodeError(_)) | Err(AuthError::DecryptionFailed)));
    }

    #[test]
    fn g5_8_roundtrip_matches_known_key() {
        let (pub_key, sec_key) = test_keypair(0xFF);
        // A specific known key
        let cdk: [u8; 32] = [
            0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
            0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF,
            0xFF, 0xEE, 0xDD, 0xCC, 0xBB, 0xAA, 0x99, 0x88,
            0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, 0x00,
        ];
        let encrypted = mock_mobile_v2_response(&cdk, &pub_key);
        let result = extract_content_data_key(&encrypted, &sec_key).unwrap();
        assert_eq!(result, cdk, "extracted CDK must match original byte-for-byte");
    }

    // =====================================================================
    // Group 6: Machine Registration Body
    // =====================================================================

    #[test]
    fn g6_1_body_has_required_fields() {
        let body = machine_registration_body("machine-1", "encrypted-meta", None);
        assert_eq!(body["id"], json!("machine-1"));
        assert_eq!(body["metadata"], json!("encrypted-meta"));
    }

    #[test]
    fn g6_2_body_with_data_encryption_key() {
        let body = machine_registration_body("m1", "meta", Some("base64key"));
        assert_eq!(body["dataEncryptionKey"], json!("base64key"));
    }

    #[test]
    fn g6_3_body_without_data_encryption_key() {
        let body = machine_registration_body("m1", "meta", None);
        assert!(body.get("dataEncryptionKey").is_none(),
            "body should not contain dataEncryptionKey when None");
    }

    #[test]
    fn g6_4_metadata_is_opaque_string() {
        let weird_meta = "Zm9vYmFy+/=weird!";
        let body = machine_registration_body("m1", weird_meta, None);
        assert_eq!(body["metadata"].as_str().unwrap(), weird_meta,
            "metadata must be passed through as-is");
    }

    // =====================================================================
    // Group 8: AuthError Type Coverage
    // =====================================================================

    #[test]
    fn g8_1_error_variants_exist() {
        // Verify every variant can be constructed
        let _e1 = AuthError::NetworkError("timeout".to_string());
        let _e2 = AuthError::MalformedResponse("missing field".to_string());
        let _e3 = AuthError::UnexpectedStatus("expired".to_string());
        let _e4 = AuthError::NotYetAuthorized;
        let _e5 = AuthError::EmptyToken;
        let _e6 = AuthError::InvalidVersionByte(0x01);
        let _e7 = AuthError::InvalidKeyLength(16);
        let _e8 = AuthError::DecryptionFailed;
        let _e9 = AuthError::Base64DecodeError("bad input".to_string());
        let _e10 = AuthError::InvalidTransition {
            from: "Idle".to_string(),
            to: "Polling".to_string(),
        };
    }

    #[test]
    fn g8_2_errors_display_human_readable() {
        let errors: Vec<AuthError> = vec![
            AuthError::NetworkError("timeout".to_string()),
            AuthError::MalformedResponse("missing field".to_string()),
            AuthError::UnexpectedStatus("expired".to_string()),
            AuthError::NotYetAuthorized,
            AuthError::EmptyToken,
            AuthError::InvalidVersionByte(0x01),
            AuthError::InvalidKeyLength(16),
            AuthError::DecryptionFailed,
            AuthError::Base64DecodeError("bad input".to_string()),
            AuthError::InvalidTransition {
                from: "Idle".to_string(),
                to: "Polling".to_string(),
            },
        ];
        for err in &errors {
            let msg = format!("{}", err);
            assert!(!msg.is_empty(), "Display for {:?} should not be empty", err);
        }
        // Spot-check specific messages
        assert!(format!("{}", AuthError::InvalidVersionByte(0x01)).contains("0x01"));
        assert!(format!("{}", AuthError::InvalidKeyLength(16)).contains("16"));
        assert!(format!("{}", AuthError::InvalidTransition {
            from: "Idle".to_string(),
            to: "Polling".to_string(),
        }).contains("Idle"));
    }

    #[test]
    fn g8_3_errors_are_debug() {
        let err = AuthError::DecryptionFailed;
        let debug = format!("{:?}", err);
        assert!(!debug.is_empty());
    }

    // =====================================================================
    // Group 9: QR Expiry (P2-10)
    // =====================================================================

    #[test]
    fn g9_1_new_session_is_not_expired() {
        let session = PairingSession::new("http://localhost:3005");
        assert!(!session.is_expired());
    }

    #[test]
    fn g9_2_new_session_is_not_used() {
        let session = PairingSession::new("http://localhost:3005");
        assert!(!session.is_used());
    }

    #[test]
    fn g9_3_session_with_recent_created_at_not_expired() {
        let mut session = PairingSession::new("http://localhost:3005");
        session.set_created_at_for_test(Instant::now());
        assert!(!session.is_expired());
    }

    #[test]
    fn g9_4_session_with_old_created_at_is_expired() {
        let mut session = PairingSession::new("http://localhost:3005");
        // Set created_at to 6 minutes ago (> 5 min expiry)
        session.set_created_at_for_test(Instant::now() - Duration::from_secs(360));
        assert!(session.is_expired());
    }

    #[test]
    fn g9_5_session_at_boundary_not_expired() {
        let mut session = PairingSession::new("http://localhost:3005");
        // Set created_at to just under 5 minutes ago
        session.set_created_at_for_test(Instant::now() - Duration::from_secs(299));
        assert!(!session.is_expired());
    }

    #[test]
    fn g9_6_custom_expiry_duration() {
        let mut session = PairingSession::new("http://localhost:3005");
        session.set_expiry_for_test(Duration::from_secs(10));
        session.set_created_at_for_test(Instant::now() - Duration::from_secs(11));
        assert!(session.is_expired());
    }

    #[test]
    fn g9_7_validate_qr_returns_ok_when_fresh() {
        let mut session = PairingSession::new("http://localhost:3005");
        session.set_created_at_for_test(Instant::now());
        assert!(session.validate_qr().is_ok());
    }

    #[test]
    fn g9_8_validate_qr_returns_expired_when_old() {
        let mut session = PairingSession::new("http://localhost:3005");
        session.set_created_at_for_test(Instant::now() - Duration::from_secs(400));
        match session.validate_qr() {
            Err(AuthError::QrExpired { max_secs, .. }) => {
                assert_eq!(max_secs, QR_EXPIRY_SECS);
            }
            other => panic!("Expected QrExpired, got: {:?}", other),
        }
    }

    #[test]
    fn g9_9_validate_qr_returns_already_used() {
        let mut session = PairingSession::new("http://localhost:3005");
        session.set_created_at_for_test(Instant::now());
        session.set_used_for_test(true);
        match session.validate_qr() {
            Err(AuthError::QrAlreadyUsed) => {}
            other => panic!("Expected QrAlreadyUsed, got: {:?}", other),
        }
    }

    #[test]
    fn g9_10_used_checked_before_expired() {
        // If both used AND expired, used should be reported first
        let mut session = PairingSession::new("http://localhost:3005");
        session.set_created_at_for_test(Instant::now() - Duration::from_secs(400));
        session.set_used_for_test(true);
        match session.validate_qr() {
            Err(AuthError::QrAlreadyUsed) => {} // used checked first
            other => panic!("Expected QrAlreadyUsed (checked first), got: {:?}", other),
        }
    }

    #[test]
    fn g9_11_mark_authorized_sets_used() {
        let mut session = PairingSession::new("http://localhost:3005");
        assert!(!session.is_used());
        session.mark_authorized(true);
        assert!(session.is_used());
    }

    #[test]
    fn g9_12_qr_expiry_error_display() {
        let err = AuthError::QrExpired {
            elapsed_secs: 350,
            max_secs: 300,
        };
        let msg = format!("{}", err);
        assert!(msg.contains("350"), "should contain elapsed time");
        assert!(msg.contains("300"), "should contain max time");
    }

    #[test]
    fn g9_13_qr_already_used_error_display() {
        let err = AuthError::QrAlreadyUsed;
        let msg = format!("{}", err);
        assert!(msg.contains("already used"), "should mention 'already used': {}", msg);
    }

    #[test]
    fn g9_14_no_created_at_means_not_expired() {
        // Before initiate() is called, created_at is None
        let session = PairingSession::new("http://localhost:3005");
        assert!(session.validate_qr().is_ok());
    }

    #[test]
    fn g9_15_qr_expiry_constant_is_300_secs() {
        assert_eq!(QR_EXPIRY_SECS, 300, "QR should expire after 5 minutes");
    }
}
