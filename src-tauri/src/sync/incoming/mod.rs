// P2-08: IncomingHandler -- processes mobile messages into SidecarCommands
//
// Receives JSON messages from mobile app via WebSocket, validates security
// constraints (nonce replay, timestamps, rate limits, pending request matching),
// and converts them into SidecarCommand values for the SDK Runner's stdin IPC.
//
// Validation order for PermissionResponse:
//   1. Parse JSON  2. Empty checks  3. Nonce length  4. Timestamp
//   5. Pending request  6. Rate limit  7. Nonce replay (stateful, last)

pub mod types;
mod validation;
#[cfg(test)]
mod tests;

pub use types::{IncomingMessage, IncomingQueryOptions, HandleResult, RejectReason};
use types::*;

use std::collections::{HashMap, HashSet, VecDeque};
use std::time::Instant;

use chrono::Utc;

use crate::sidecar::types::SidecarCommand;
use super::manager::{Direction, LogResult, SyncLogEntry};

// =========================================================================
// IncomingHandler
// =========================================================================

pub struct IncomingHandler {
    pub(crate) nonce_cache: HashSet<String>,
    pub(crate) nonce_order: VecDeque<String>,
    pub(crate) pending_requests: HashSet<String>,
    pub(crate) rate_counters: HashMap<String, (u32, Instant)>,
    last_active: Option<Instant>,
    log_buffer: VecDeque<SyncLogEntry>,
}

impl IncomingHandler {
    pub fn new() -> Self {
        Self {
            nonce_cache: HashSet::new(),
            nonce_order: VecDeque::new(),
            pending_requests: HashSet::new(),
            rate_counters: HashMap::new(),
            last_active: None,
            log_buffer: VecDeque::new(),
        }
    }

    /// Process a raw JSON string from the WebSocket
    pub fn handle_raw(&mut self, json: &str) -> HandleResult {
        let size_bytes = json.len();

        if size_bytes > MAX_JSON_SIZE {
            let result = HandleResult::Rejected(RejectReason::PayloadTooLarge {
                size_bytes,
                max_bytes: MAX_JSON_SIZE,
            });
            self.log_message("oversized", size_bytes, &result);
            return result;
        }

        match serde_json::from_str::<IncomingMessage>(json) {
            Ok(msg) => {
                let msg_type = Self::msg_type_str(&msg);
                let result = self.handle(msg);
                self.log_message(msg_type, size_bytes, &result);
                result
            }
            Err(e) => {
                let result = HandleResult::Rejected(RejectReason::InvalidJson {
                    detail: e.to_string(),
                });
                self.log_message("unknown", size_bytes, &result);
                result
            }
        }
    }

    /// Process a parsed IncomingMessage
    pub fn handle(&mut self, msg: IncomingMessage) -> HandleResult {
        match msg {
            IncomingMessage::UserMessage { text, conversation_id, options } => {
                self.handle_user_message(text, conversation_id, options)
            }
            IncomingMessage::PermissionResponse {
                request_id, allowed, message, nonce, timestamp, device_id,
            } => {
                self.handle_permission_response(
                    request_id, allowed, message, nonce, timestamp, device_id,
                )
            }
            IncomingMessage::Ping { .. } => {
                self.last_active = Some(Instant::now());
                HandleResult::NoOp
            }
        }
    }

    // =====================================================================
    // Message handlers
    // =====================================================================

    fn handle_user_message(
        &self,
        _text: String,
        _conversation_id: Option<String>,
        _options: Option<IncomingQueryOptions>,
    ) -> HandleResult {
        // IncomingHandler has no registry lease, process generation, canonical
        // workspace, or rule snapshot. Returning a SidecarCommand::Query here
        // would create an accepted unbound path to Node. Fail closed until a
        // trusted Rust ingress exists that can bind the exact authority.
        HandleResult::Rejected(RejectReason::PolicyAuthorityUnavailable)
    }

    fn handle_permission_response(
        &mut self,
        request_id: String,
        allowed: bool,
        message: Option<String>,
        nonce: String,
        timestamp: u64,
        device_id: String,
    ) -> HandleResult {
        // Validation order: stateless checks first, then stateful nonce consumption last.
        // This prevents cache-exhaustion DoS attacks where an attacker sends messages
        // with valid nonces but invalid timestamps to flush the nonce cache.

        // 1. Empty field checks (fast, no state change)
        if nonce.is_empty() {
            return HandleResult::Rejected(RejectReason::MissingField {
                field: "nonce".to_string(),
            });
        }
        if device_id.is_empty() {
            return HandleResult::Rejected(RejectReason::MissingField {
                field: "device_id".to_string(),
            });
        }

        // 2. Nonce length check (prevents memory abuse from huge nonces)
        if nonce.len() > MAX_NONCE_LENGTH {
            return HandleResult::Rejected(RejectReason::NonceTooLong {
                length: nonce.len(),
                max_length: MAX_NONCE_LENGTH,
            });
        }

        // 3. Timestamp check (stateless read)
        if let Err(reason) = self.validate_timestamp(timestamp) {
            return HandleResult::Rejected(reason);
        }

        // 4. Pending request check (stateless read)
        if let Err(reason) = self.validate_request_id(&request_id) {
            return HandleResult::Rejected(reason);
        }

        // 5. Rate limit check (stateless read)
        if let Err(reason) = self.check_rate_limit(&device_id) {
            return HandleResult::Rejected(reason);
        }

        // 6. Nonce replay check -- LAST because it mutates state (consumes the nonce)
        if let Err(reason) = self.validate_nonce(&nonce) {
            return HandleResult::Rejected(reason);
        }

        // All checks passed -- increment rate counter
        self.increment_rate_counter(&device_id);

        HandleResult::Command(SidecarCommand::PermissionResponse {
            request_id,
            allowed,
            message,
        })
    }

    // =====================================================================
    // Logging
    // =====================================================================

    fn msg_type_str(msg: &IncomingMessage) -> &'static str {
        match msg {
            IncomingMessage::UserMessage { .. } => "user_message",
            IncomingMessage::PermissionResponse { .. } => "permission_response",
            IncomingMessage::Ping { .. } => "ping",
        }
    }

    fn log_message(&mut self, msg_type: &str, size_bytes: usize, result: &HandleResult) {
        let (log_result, detail) = match result {
            HandleResult::Command(SidecarCommand::PermissionResponse { request_id, allowed, .. }) => {
                (LogResult::Ok, Some(format!("{} {}", request_id, if *allowed { "allowed" } else { "denied" })))
            }
            HandleResult::Command(_) => (LogResult::Ok, None),
            HandleResult::NoOp => (LogResult::Ok, None),
            HandleResult::Rejected(reason) => (LogResult::Error, Some(format!("{}", reason))),
        };

        self.log_buffer.push_back(SyncLogEntry {
            timestamp: Utc::now(),
            direction: Direction::In,
            msg_type: msg_type.to_string(),
            uuid: None,
            size_bytes,
            result: log_result,
            detail,
        });
    }

    // =====================================================================
    // Public accessors
    // =====================================================================

    /// Register a pending request_id (called when SidecarEvent::PermissionRequest arrives)
    pub fn register_pending_request(&mut self, request_id: &str) {
        self.pending_requests.insert(request_id.to_string());
    }

    /// Remove a pending request_id (after it's been handled)
    pub fn unregister_pending_request(&mut self, request_id: &str) {
        self.pending_requests.remove(request_id);
    }

    /// Get last active timestamp (updated on ping)
    pub fn last_active(&self) -> Option<Instant> {
        self.last_active
    }

    /// Get count of pending requests
    pub fn pending_request_count(&self) -> usize {
        self.pending_requests.len()
    }

    /// Drain accumulated log entries (call after handle())
    pub fn drain_log_entries(&mut self) -> Vec<SyncLogEntry> {
        self.log_buffer.drain(..).collect()
    }

    // =====================================================================
    // Test-only accessors
    // =====================================================================

    #[cfg(test)]
    pub fn nonce_cache_size(&self) -> usize {
        self.nonce_cache.len()
    }

    #[cfg(test)]
    pub fn set_rate_window_start_for_test(&mut self, device_id: &str, start: Instant) {
        self.rate_counters.insert(
            device_id.to_string(),
            (
                self.rate_counters
                    .get(device_id)
                    .map(|r| r.0)
                    .unwrap_or(0),
                start,
            ),
        );
    }
}
