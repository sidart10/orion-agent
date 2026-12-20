// P2-05: SyncManager — orchestrates pairing, connection, and message forwarding
//
// Responsibilities:
// - State management (Disconnected → Pairing → Connecting → Connected)
// - Delegates pairing to auth::PairingSession
// - Debug log circular buffer (500 entries) for P2-11 debugging
// - Serialization of status/types for Tauri frontend

use std::collections::VecDeque;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use thiserror::Error;

use super::auth::{PairingCredentials, PairingSession, PollStatus};

// =========================================================================
// Error Type
// =========================================================================

#[derive(Debug, Error)]
pub enum SyncError {
    #[error("Invalid state for this operation: {current}")]
    InvalidState { current: String },

    #[error("Pairing failed: {0}")]
    PairingFailed(String),

    #[error("Connection failed: {0}")]
    ConnectionFailed(String),

    #[error("Not connected")]
    NotConnected,

    #[error("Already in progress: {0}")]
    AlreadyInProgress(String),
}

// =========================================================================
// State + Types
// =========================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SyncState {
    Disconnected,
    Pairing,
    Connecting,
    Connected {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    Failed {
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncLogEntry {
    pub timestamp: DateTime<Utc>,
    pub direction: Direction,
    pub msg_type: String,
    pub uuid: Option<String>,
    pub size_bytes: usize,
    pub result: LogResult,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    In,
    Out,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LogResult {
    Ok,
    Error,
}

/// Data returned from start_pairing for QR display.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingData {
    pub qr_url: String,
}

/// Status returned from confirm_pairing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum PairingStatus {
    Pending,
    Authorized,
    Complete {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    Failed {
        reason: String,
    },
}

// =========================================================================
// SyncManager
// =========================================================================

const MAX_LOG_ENTRIES: usize = 500;

pub struct SyncManager {
    state: SyncState,
    server_url: String,
    debug_log: VecDeque<SyncLogEntry>,
    pairing_session: Option<PairingSession>,
    supports_v2: bool,
    /// Credentials from completed pairing (token + optional contentDataKey).
    /// Stored here so WebSocket connection can be established after pairing.
    credentials: Option<PairingCredentials>,
}

impl SyncManager {
    pub fn new(server_url: &str) -> Self {
        Self {
            state: SyncState::Disconnected,
            server_url: server_url.to_string(),
            debug_log: VecDeque::with_capacity(MAX_LOG_ENTRIES),
            pairing_session: None,
            supports_v2: false,
            credentials: None,
        }
    }

    pub fn state(&self) -> &SyncState {
        &self.state
    }

    pub fn server_url(&self) -> &str {
        &self.server_url
    }

    pub fn debug_log(&self) -> &VecDeque<SyncLogEntry> {
        &self.debug_log
    }

    pub fn log_event(&mut self, entry: SyncLogEntry) {
        eprintln!(
            "[sync] {} {} uuid={} size={}B result={:?}{}",
            match entry.direction {
                Direction::In => "←",
                Direction::Out => "→",
            },
            entry.msg_type,
            entry.uuid.as_deref().unwrap_or("-"),
            entry.size_bytes,
            entry.result,
            entry.detail.as_ref().map(|d| format!(" {}", d)).unwrap_or_default(),
        );
        if self.debug_log.len() >= MAX_LOG_ENTRIES {
            self.debug_log.pop_front();
        }
        self.debug_log.push_back(entry);
    }

    pub fn clear_debug_log(&mut self) {
        self.debug_log.clear();
    }

    /// Get stored credentials from completed pairing.
    pub fn credentials(&self) -> Option<&PairingCredentials> {
        self.credentials.as_ref()
    }

    /// Start pairing: create PairingSession, call initiate, return QR data.
    pub async fn start_pairing(&mut self) -> Result<PairingData, SyncError> {
        match &self.state {
            SyncState::Disconnected | SyncState::Failed { .. } => {}
            SyncState::Pairing => {
                return Err(SyncError::AlreadyInProgress("pairing".to_string()));
            }
            other => {
                return Err(SyncError::InvalidState {
                    current: format!("{:?}", other),
                });
            }
        }

        self.state = SyncState::Pairing;

        let mut session = PairingSession::new(&self.server_url);
        match session.initiate().await {
            Ok(qr_url) => {
                self.log_event(SyncLogEntry {
                    timestamp: Utc::now(),
                    direction: Direction::Out,
                    msg_type: "pairing-start".to_string(),
                    uuid: None,
                    size_bytes: 0,
                    result: LogResult::Ok,
                    detail: None,
                });
                self.pairing_session = Some(session);
                Ok(PairingData { qr_url })
            }
            Err(e) => {
                let reason = e.to_string();
                self.log_event(SyncLogEntry {
                    timestamp: Utc::now(),
                    direction: Direction::Out,
                    msg_type: "pairing-start".to_string(),
                    uuid: None,
                    size_bytes: 0,
                    result: LogResult::Error,
                    detail: Some(reason.clone()),
                });
                self.state = SyncState::Failed { reason: reason.clone() };
                Err(SyncError::PairingFailed(reason))
            }
        }
    }

    /// Confirm pairing: poll server, complete when authorized.
    pub async fn confirm_pairing(&mut self) -> Result<PairingStatus, SyncError> {
        if self.state != SyncState::Pairing {
            return Err(SyncError::InvalidState {
                current: format!("{:?}", self.state),
            });
        }

        if self.pairing_session.is_none() {
            return Err(SyncError::InvalidState {
                current: "Pairing (no session)".to_string(),
            });
        }

        // Log before borrowing session (avoids double mutable borrow)
        self.log_event(SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::Out,
            msg_type: "pairing-poll".to_string(),
            uuid: None,
            size_bytes: 0,
            result: LogResult::Ok,
            detail: None,
        });

        let session = self.pairing_session.as_mut().unwrap();
        let poll_result = session.poll().await;

        match poll_result {
            Ok(PollStatus::Pending) => Ok(PairingStatus::Pending),
            Ok(PollStatus::NotFound) => {
                self.state = SyncState::Failed {
                    reason: "Auth request expired on server".to_string(),
                };
                self.pairing_session = None;
                Ok(PairingStatus::Failed {
                    reason: "Auth request expired on server".to_string(),
                })
            }
            Ok(PollStatus::Authorized { supports_v2 }) => {
                self.supports_v2 = supports_v2;
                let session = self.pairing_session.as_mut().unwrap();
                session.mark_authorized(supports_v2);

                match session.complete().await {
                    Ok(creds) => {
                        eprintln!("[sync] pairing complete, token obtained, v2={}", creds.content_data_key.is_some());
                        self.credentials = Some(creds);
                        self.state = SyncState::Connecting;
                        self.pairing_session = None;
                        // DEFERRED(Sync-Epic): Establish WebSocket connection using obtained credentials
                        Ok(PairingStatus::Complete {
                            session_id: "pending-ws-connect".to_string(),
                        })
                    }
                    Err(e) => {
                        let reason = e.to_string();
                        self.state = SyncState::Failed { reason: reason.clone() };
                        self.pairing_session = None;
                        Ok(PairingStatus::Failed { reason })
                    }
                }
            }
            Err(e) => {
                // Transient error — stay in Pairing state for retry
                eprintln!("[sync] poll error (transient): {}", e);
                Err(SyncError::PairingFailed(e.to_string()))
            }
        }
    }

    /// Disconnect and reset to clean state.
    pub fn disconnect(&mut self) {
        if self.state != SyncState::Disconnected {
            self.log_event(SyncLogEntry {
                timestamp: Utc::now(),
                direction: Direction::Out,
                msg_type: "disconnect".to_string(),
                uuid: None,
                size_bytes: 0,
                result: LogResult::Ok,
                detail: None,
            });
        }
        self.state = SyncState::Disconnected;
        self.pairing_session = None;
        self.credentials = None;
    }

    /// Return status as JSON for the Tauri frontend.
    pub fn status_json(&self) -> serde_json::Value {
        let mut val = serde_json::to_value(&self.state)
            .unwrap_or_else(|_| json!({"state": "disconnected"}));
        if let Some(obj) = val.as_object_mut() {
            obj.insert(
                "debugLogCount".to_string(),
                json!(self.debug_log.len()),
            );
        }
        val
    }

    // Test helpers
    #[doc(hidden)]
    pub fn set_state_for_test(&mut self, state: SyncState) {
        self.state = state;
    }

    #[doc(hidden)]
    pub fn has_pairing_session(&self) -> bool {
        self.pairing_session.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // =====================================================================
    // Helpers
    // =====================================================================

    fn test_manager() -> SyncManager {
        SyncManager::new("http://localhost:3005")
    }

    fn make_log_entry(msg_type: &str, direction: Direction, result: LogResult) -> SyncLogEntry {
        SyncLogEntry {
            timestamp: Utc::now(),
            direction,
            msg_type: msg_type.to_string(),
            uuid: None,
            size_bytes: 0,
            result,
            detail: None,
        }
    }

    fn make_numbered_entry(n: usize) -> SyncLogEntry {
        SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::Out,
            msg_type: format!("msg-{}", n),
            uuid: None,
            size_bytes: n,
            result: LogResult::Ok,
            detail: Some(format!("entry {}", n)),
        }
    }

    // =====================================================================
    // Group 1: Construction and Initial State
    // =====================================================================

    #[test]
    fn g1_1_new_manager_starts_disconnected() {
        let mgr = test_manager();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g1_2_server_url_stored() {
        let mgr = SyncManager::new("http://example.com:3005");
        assert_eq!(mgr.server_url(), "http://example.com:3005");
    }

    #[test]
    fn g1_3_debug_log_starts_empty() {
        let mgr = test_manager();
        assert!(mgr.debug_log().is_empty());
    }

    #[test]
    fn g1_4_status_json_disconnected() {
        let mgr = test_manager();
        let json = mgr.status_json();
        assert_eq!(json["state"], "disconnected");
    }

    #[test]
    fn g1_5_default_log_capacity() {
        let mgr = test_manager();
        assert!(mgr.debug_log().capacity() >= MAX_LOG_ENTRIES);
    }

    // =====================================================================
    // Group 2: SyncState Serialization
    // =====================================================================

    #[test]
    fn g2_1_disconnected_serializes() {
        let json = serde_json::to_value(&SyncState::Disconnected).unwrap();
        assert_eq!(json, json!({"state": "disconnected"}));
    }

    #[test]
    fn g2_2_pairing_serializes() {
        let json = serde_json::to_value(&SyncState::Pairing).unwrap();
        assert_eq!(json, json!({"state": "pairing"}));
    }

    #[test]
    fn g2_3_connecting_serializes() {
        let json = serde_json::to_value(&SyncState::Connecting).unwrap();
        assert_eq!(json, json!({"state": "connecting"}));
    }

    #[test]
    fn g2_4_connected_serializes() {
        let json = serde_json::to_value(&SyncState::Connected {
            session_id: "sess-abc".to_string(),
        })
        .unwrap();
        assert_eq!(json, json!({"state": "connected", "sessionId": "sess-abc"}));
    }

    #[test]
    fn g2_5_failed_serializes() {
        let json = serde_json::to_value(&SyncState::Failed {
            reason: "timeout".to_string(),
        })
        .unwrap();
        assert_eq!(json, json!({"state": "failed", "reason": "timeout"}));
    }

    #[test]
    fn g2_6_round_trip_serde() {
        let states = vec![
            SyncState::Disconnected,
            SyncState::Pairing,
            SyncState::Connecting,
            SyncState::Connected { session_id: "s1".to_string() },
            SyncState::Failed { reason: "err".to_string() },
        ];
        for state in states {
            let json = serde_json::to_string(&state).unwrap();
            let deserialized: SyncState = serde_json::from_str(&json).unwrap();
            assert_eq!(state, deserialized, "round-trip failed for {:?}", state);
        }
    }

    // =====================================================================
    // Group 7: SyncError Type Coverage
    // =====================================================================

    #[test]
    fn g7_1_error_variants_exist() {
        let _e1 = SyncError::InvalidState { current: "pairing".to_string() };
        let _e2 = SyncError::PairingFailed("timeout".to_string());
        let _e3 = SyncError::ConnectionFailed("refused".to_string());
        let _e4 = SyncError::NotConnected;
        let _e5 = SyncError::AlreadyInProgress("pairing".to_string());
    }

    #[test]
    fn g7_2_errors_display_human_readable() {
        let errors: Vec<SyncError> = vec![
            SyncError::InvalidState { current: "pairing".to_string() },
            SyncError::PairingFailed("timeout".to_string()),
            SyncError::ConnectionFailed("refused".to_string()),
            SyncError::NotConnected,
            SyncError::AlreadyInProgress("pairing".to_string()),
        ];
        for err in &errors {
            let msg = format!("{}", err);
            assert!(!msg.is_empty(), "Display for {:?} should not be empty", err);
        }
    }

    #[test]
    fn g7_3_errors_are_debug() {
        let err = SyncError::NotConnected;
        let debug = format!("{:?}", err);
        assert!(!debug.is_empty());
    }

    #[test]
    fn g7_4_error_to_string_for_tauri() {
        let err = SyncError::PairingFailed("network timeout".to_string());
        let msg = err.to_string();
        assert!(msg.contains("network timeout"),
            "Error message should contain the detail: {}", msg);
    }

    // =====================================================================
    // Group 11: PairingData and PairingStatus Types
    // =====================================================================

    #[test]
    fn g11_1_pairing_data_serializes() {
        let data = PairingData { qr_url: "orion://terminal?abc".to_string() };
        let json = serde_json::to_value(&data).unwrap();
        assert_eq!(json, json!({"qrUrl": "orion://terminal?abc"}));
    }

    #[test]
    fn g11_2_pairing_status_pending_serializes() {
        let json = serde_json::to_value(&PairingStatus::Pending).unwrap();
        assert_eq!(json, json!({"status": "pending"}));
    }

    #[test]
    fn g11_3_pairing_status_complete_serializes() {
        let json = serde_json::to_value(&PairingStatus::Complete {
            session_id: "s1".to_string(),
        })
        .unwrap();
        assert_eq!(json, json!({"status": "complete", "sessionId": "s1"}));
    }

    #[test]
    fn g11_4_pairing_status_failed_serializes() {
        let json = serde_json::to_value(&PairingStatus::Failed {
            reason: "expired".to_string(),
        })
        .unwrap();
        assert_eq!(json, json!({"status": "failed", "reason": "expired"}));
    }

    // =====================================================================
    // Group 4: Debug Log — Basic Operations
    // =====================================================================

    #[test]
    fn g4_1_log_event_adds_entry() {
        let mut mgr = test_manager();
        mgr.log_event(make_log_entry("test", Direction::Out, LogResult::Ok));
        assert_eq!(mgr.debug_log().len(), 1);
    }

    #[test]
    fn g4_2_log_preserves_order() {
        let mut mgr = test_manager();
        for i in 0..3 {
            mgr.log_event(make_numbered_entry(i));
        }
        assert_eq!(mgr.debug_log()[0].msg_type, "msg-0");
        assert_eq!(mgr.debug_log()[2].msg_type, "msg-2");
    }

    #[test]
    fn g4_3_log_max_capacity() {
        let mut mgr = test_manager();
        for i in 0..501 {
            mgr.log_event(make_numbered_entry(i));
        }
        assert_eq!(mgr.debug_log().len(), 500);
    }

    #[test]
    fn g4_4_log_evicts_oldest() {
        let mut mgr = test_manager();
        for i in 0..501 {
            mgr.log_event(make_numbered_entry(i));
        }
        // Entry 0 evicted, entry 1 is now first
        assert_eq!(mgr.debug_log()[0].msg_type, "msg-1");
        assert_eq!(mgr.debug_log()[499].msg_type, "msg-500");
    }

    #[test]
    fn g4_5_clear_debug_log() {
        let mut mgr = test_manager();
        for i in 0..10 {
            mgr.log_event(make_numbered_entry(i));
        }
        mgr.clear_debug_log();
        assert!(mgr.debug_log().is_empty());
    }

    #[test]
    fn g4_6_log_after_clear_works() {
        let mut mgr = test_manager();
        mgr.log_event(make_numbered_entry(0));
        mgr.clear_debug_log();
        mgr.log_event(make_numbered_entry(1));
        assert_eq!(mgr.debug_log().len(), 1);
        assert_eq!(mgr.debug_log()[0].msg_type, "msg-1");
    }

    // =====================================================================
    // Group 5: Debug Log — Entry Construction
    // =====================================================================

    #[test]
    fn g5_1_entry_has_timestamp() {
        let before = Utc::now();
        let entry = make_log_entry("test", Direction::Out, LogResult::Ok);
        let after = Utc::now();
        assert!(entry.timestamp >= before && entry.timestamp <= after);
    }

    #[test]
    fn g5_2_outgoing_message_entry() {
        let entry = SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::Out,
            msg_type: "assistant".to_string(),
            uuid: Some("uuid-123".to_string()),
            size_bytes: 1024,
            result: LogResult::Ok,
            detail: None,
        };
        assert_eq!(entry.direction, Direction::Out);
        assert_eq!(entry.msg_type, "assistant");
        assert_eq!(entry.uuid, Some("uuid-123".to_string()));
        assert!(entry.size_bytes > 0);
    }

    #[test]
    fn g5_3_incoming_event_entry() {
        let entry = SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::In,
            msg_type: "update-session".to_string(),
            uuid: None,
            size_bytes: 256,
            result: LogResult::Ok,
            detail: None,
        };
        assert_eq!(entry.direction, Direction::In);
        assert_eq!(entry.msg_type, "update-session");
    }

    #[test]
    fn g5_4_error_entry() {
        let entry = SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::Out,
            msg_type: "assistant".to_string(),
            uuid: None,
            size_bytes: 0,
            result: LogResult::Error,
            detail: Some("connection reset".to_string()),
        };
        assert_eq!(entry.result, LogResult::Error);
        assert_eq!(entry.detail, Some("connection reset".to_string()));
    }

    #[test]
    fn g5_5_entry_serializes_to_json() {
        let entry = SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::In,
            msg_type: "test".to_string(),
            uuid: Some("u1".to_string()),
            size_bytes: 42,
            result: LogResult::Ok,
            detail: Some("details".to_string()),
        };
        let json = serde_json::to_value(&entry).unwrap();
        assert!(json.get("timestamp").is_some());
        assert!(json.get("direction").is_some());
        assert!(json.get("msgType").is_some());
        assert!(json.get("uuid").is_some());
        assert!(json.get("sizeBytes").is_some());
        assert!(json.get("result").is_some());
        assert!(json.get("detail").is_some());
    }

    // =====================================================================
    // Group 6: Debug Log — Serialization for Frontend
    // =====================================================================

    #[test]
    fn g6_1_log_serializes_as_array() {
        let mut mgr = test_manager();
        mgr.log_event(make_log_entry("a", Direction::Out, LogResult::Ok));
        mgr.log_event(make_log_entry("b", Direction::In, LogResult::Error));
        let json = serde_json::to_value(mgr.debug_log()).unwrap();
        assert!(json.is_array());
        assert_eq!(json.as_array().unwrap().len(), 2);
    }

    #[test]
    fn g6_2_log_entry_camel_case() {
        let entry = make_log_entry("test", Direction::Out, LogResult::Ok);
        let json = serde_json::to_value(&entry).unwrap();
        // Must be camelCase, NOT snake_case
        assert!(json.get("msgType").is_some(), "expected camelCase 'msgType', got keys: {:?}",
            json.as_object().unwrap().keys().collect::<Vec<_>>());
        assert!(json.get("sizeBytes").is_some(), "expected camelCase 'sizeBytes'");
        assert!(json.get("msg_type").is_none(), "snake_case 'msg_type' should not exist");
    }

    #[test]
    fn g6_3_direction_enum_lowercase() {
        let json_in = serde_json::to_value(&Direction::In).unwrap();
        let json_out = serde_json::to_value(&Direction::Out).unwrap();
        assert_eq!(json_in, json!("in"));
        assert_eq!(json_out, json!("out"));
    }

    // =====================================================================
    // Group 3: SyncState Transition Validation
    // =====================================================================

    #[test]
    fn g3_1_disconnect_from_pairing() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Pairing);
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g3_2_disconnect_from_connected() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Connected {
            session_id: "s1".to_string(),
        });
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g3_3_disconnect_from_failed() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Failed {
            reason: "error".to_string(),
        });
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g3_4_disconnect_from_disconnected_is_noop() {
        let mut mgr = test_manager();
        mgr.disconnect(); // already disconnected
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g3_5_disconnect_from_connecting() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Connecting);
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    // =====================================================================
    // Group 8: Disconnect Behavior
    // =====================================================================

    #[test]
    fn g8_1_disconnect_resets_to_disconnected() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Pairing);
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g8_2_disconnect_idempotent() {
        let mut mgr = test_manager();
        mgr.disconnect();
        mgr.disconnect();
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g8_3_disconnect_logs_event() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Connected {
            session_id: "s1".to_string(),
        });
        mgr.disconnect();
        let log = mgr.debug_log();
        assert!(!log.is_empty(), "disconnect should log an event");
        let last = log.back().unwrap();
        assert_eq!(last.msg_type, "disconnect");
        assert_eq!(last.direction, Direction::Out);
    }

    #[test]
    fn g8_4_disconnect_from_disconnected_does_not_log() {
        let mut mgr = test_manager();
        mgr.disconnect(); // already disconnected — no-op
        assert!(mgr.debug_log().is_empty(),
            "disconnect from Disconnected should not add a log entry");
    }

    #[test]
    fn g8_5_disconnect_from_failed_resets_cleanly() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Failed {
            reason: "test".to_string(),
        });
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    // =====================================================================
    // Group 12: Status JSON Method
    // =====================================================================

    #[test]
    fn g12_1_status_json_includes_state() {
        let mgr = test_manager();
        let json = mgr.status_json();
        assert!(json.get("state").is_some());
    }

    #[test]
    fn g12_2_status_json_connected_includes_session_id() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Connected {
            session_id: "sess-123".to_string(),
        });
        let json = mgr.status_json();
        assert_eq!(json["sessionId"], "sess-123");
    }

    #[test]
    fn g12_3_status_json_failed_includes_reason() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Failed {
            reason: "timeout".to_string(),
        });
        let json = mgr.status_json();
        assert_eq!(json["reason"], "timeout");
    }

    #[test]
    fn g12_4_status_json_includes_log_count() {
        let mut mgr = test_manager();
        mgr.log_event(make_log_entry("a", Direction::Out, LogResult::Ok));
        mgr.log_event(make_log_entry("b", Direction::In, LogResult::Ok));
        let json = mgr.status_json();
        assert_eq!(json["debugLogCount"], 2);
    }

    // =====================================================================
    // Group 13: Edge Cases and Robustness
    // =====================================================================

    #[test]
    fn g13_1_empty_server_url() {
        let mgr = SyncManager::new("");
        assert_eq!(mgr.server_url(), "");
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }

    #[test]
    fn g13_2_server_url_with_trailing_slash() {
        let mgr = SyncManager::new("http://localhost:3005/");
        assert_eq!(mgr.server_url(), "http://localhost:3005/");
    }

    #[test]
    fn g13_3_log_entry_with_very_long_detail() {
        let mut mgr = test_manager();
        let long_detail = "x".repeat(10_000);
        let entry = SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::Out,
            msg_type: "test".to_string(),
            uuid: None,
            size_bytes: 0,
            result: LogResult::Ok,
            detail: Some(long_detail.clone()),
        };
        mgr.log_event(entry);
        assert_eq!(
            mgr.debug_log()[0].detail.as_ref().unwrap().len(),
            10_000,
            "detail should not be truncated"
        );
    }

    #[test]
    fn g13_4_log_entry_with_unicode() {
        let mut mgr = test_manager();
        let entry = SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::Out,
            msg_type: "消息类型".to_string(),
            uuid: None,
            size_bytes: 0,
            result: LogResult::Ok,
            detail: Some("détails avec émojis 🎉".to_string()),
        };
        mgr.log_event(entry);
        let json = serde_json::to_value(&mgr.debug_log()[0]).unwrap();
        assert_eq!(json["msgType"], "消息类型");
        assert!(json["detail"].as_str().unwrap().contains("🎉"));
    }

    #[test]
    fn g13_5_log_exactly_at_capacity() {
        let mut mgr = test_manager();
        for i in 0..500 {
            mgr.log_event(make_numbered_entry(i));
        }
        assert_eq!(mgr.debug_log().len(), 500, "should hold exactly 500 entries");
        assert_eq!(mgr.debug_log()[0].msg_type, "msg-0", "first entry should still be present");
        assert_eq!(mgr.debug_log()[499].msg_type, "msg-499", "last entry should be present");
    }

    #[test]
    fn g13_6_rapid_state_transitions() {
        let mut mgr = test_manager();
        mgr.set_state_for_test(SyncState::Pairing);
        mgr.disconnect();
        mgr.set_state_for_test(SyncState::Connected { session_id: "s".to_string() });
        mgr.disconnect();
        mgr.set_state_for_test(SyncState::Failed { reason: "x".to_string() });
        mgr.disconnect();
        assert_eq!(*mgr.state(), SyncState::Disconnected);
    }
}
