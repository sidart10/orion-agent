// P2-08: IncomingHandler types — constants, enums, Display impls

use std::fmt;

use serde::Deserialize;

use crate::sidecar::types::SidecarCommand;

// =========================================================================
// Constants
// =========================================================================

pub const MAX_NONCE_CACHE: usize = 10_000;
pub const MAX_NONCE_LENGTH: usize = 256;
pub const MAX_JSON_SIZE: usize = 1_048_576; // 1 MB
pub const TIMESTAMP_WINDOW_SECS: u64 = 30;
pub const TIMESTAMP_FUTURE_TOLERANCE_SECS: u64 = 5;
pub const RATE_LIMIT_MAX: u32 = 10;
pub const RATE_LIMIT_WINDOW_SECS: u64 = 60;

// =========================================================================
// Incoming Message Types
// =========================================================================

/// Messages arriving from the mobile app via WebSocket
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum IncomingMessage {
    UserMessage {
        text: String,
        conversation_id: Option<String>,
        #[serde(default)]
        options: Option<IncomingQueryOptions>,
    },
    PermissionResponse {
        request_id: String,
        allowed: bool,
        message: Option<String>,
        nonce: String,
        timestamp: u64,
        device_id: String,
    },
    Ping {
        device_id: Option<String>,
    },
}

/// Optional query options from mobile
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingQueryOptions {
    pub session_id: Option<String>,
    pub model: Option<String>,
}

// =========================================================================
// Handle Result
// =========================================================================

/// Result of processing an incoming message
#[derive(Debug)]
pub enum HandleResult {
    /// Produce a SidecarCommand to forward to the SDK Runner
    Command(SidecarCommand),
    /// No command to forward (e.g., ping, already handled)
    NoOp,
    /// Rejected with reason
    Rejected(RejectReason),
}

// =========================================================================
// Reject Reason
// =========================================================================

#[derive(Debug, Clone, PartialEq)]
pub enum RejectReason {
    NonceReplay { nonce: String },
    TimestampExpired { age_secs: u64, max_secs: u64 },
    TimestampFuture { ahead_secs: u64 },
    UnknownRequestId { request_id: String },
    RateLimited { device_id: String, count: u32, window_secs: u64 },
    InvalidJson { detail: String },
    MissingField { field: String },
    PayloadTooLarge { size_bytes: usize, max_bytes: usize },
    NonceTooLong { length: usize, max_length: usize },
    /// A mobile user message cannot become a Node query until trusted Rust
    /// ingress has attached the exact process and permission authority.
    PolicyAuthorityUnavailable,
}

impl fmt::Display for RejectReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RejectReason::NonceReplay { nonce } => {
                write!(f, "Nonce replay: {}", nonce)
            }
            RejectReason::TimestampExpired { age_secs, max_secs } => {
                write!(f, "Timestamp expired: {}s old (max {}s)", age_secs, max_secs)
            }
            RejectReason::TimestampFuture { ahead_secs } => {
                write!(f, "Timestamp future: {}s ahead", ahead_secs)
            }
            RejectReason::UnknownRequestId { request_id } => {
                write!(f, "Unknown request ID: {}", request_id)
            }
            RejectReason::RateLimited { device_id, count, window_secs } => {
                write!(f, "Rate limited: device {} sent {} in {}s", device_id, count, window_secs)
            }
            RejectReason::InvalidJson { detail } => {
                write!(f, "Invalid JSON: {}", detail)
            }
            RejectReason::MissingField { field } => {
                write!(f, "Missing field: {}", field)
            }
            RejectReason::PayloadTooLarge { size_bytes, max_bytes } => {
                write!(f, "Payload too large: {} bytes (max {})", size_bytes, max_bytes)
            }
            RejectReason::NonceTooLong { length, max_length } => {
                write!(f, "Nonce too long: {} bytes (max {})", length, max_length)
            }
            RejectReason::PolicyAuthorityUnavailable => {
                write!(f, "Policy authority unavailable for mobile query")
            }
        }
    }
}
