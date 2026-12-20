//! Conversation Types and Validation
//!
//! Structs for IPC message serialization, aligned with Drizzle schema
//! in src/db/schema/messages.ts.

use serde::{Deserialize, Serialize};

// =============================================================================
// Types (aligned with Drizzle schema in src/db/schema/messages.ts)
// =============================================================================

/// Message to save - matches Drizzle NewMessage type
/// Phase 4: Added activity_stream and token fields for persistence
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageToSave {
    pub id: String,
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub tool_calls: Option<String>,
    #[serde(default)]
    pub tool_results: Option<String>,
    pub created_at: String,
    /// Activity stream (Phase 4): JSON-serialized ActivityItem[] for timeline persistence
    #[serde(default)]
    pub activity_stream: Option<String>,
    /// Token usage (Phase 4): Granular token counts for analytics
    #[serde(default)]
    pub input_tokens: Option<i64>,
    #[serde(default)]
    pub output_tokens: Option<i64>,
    #[serde(default)]
    pub cache_creation_tokens: Option<i64>,
    #[serde(default)]
    pub cache_read_tokens: Option<i64>,
    /// Completion stats (Migration 0014)
    #[serde(default)]
    pub cost_usd: Option<f64>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub stop_reason: Option<String>,
    /// Content blocks (Migration 0017): JSON-serialized ContentBlockParam[] for multimodal messages
    #[serde(default)]
    pub content_blocks: Option<String>,
}

impl MessageToSave {
    /// Validate message ID format (Issue #5)
    /// Critical fix: Prevent path traversal patterns and enforce structure
    pub(crate) fn validate_id(&self) -> Result<(), String> {
        if self.id.is_empty() {
            return Err("Message ID cannot be empty".to_string());
        }
        if self.id.len() > 128 {
            return Err("Message ID too long (max 128 chars)".to_string());
        }

        let chars: Vec<char> = self.id.chars().collect();

        // Must start with alphanumeric (prevents -foo, _foo patterns)
        if !chars.first().map_or(false, |c| c.is_alphanumeric()) {
            return Err("Message ID must start with alphanumeric character".to_string());
        }

        // Must end with alphanumeric (prevents foo-, foo_ patterns)
        if !chars.last().map_or(false, |c| c.is_alphanumeric()) {
            return Err("Message ID must end with alphanumeric character".to_string());
        }

        // Check each character and prevent consecutive special chars
        let mut prev_special = false;
        for c in &chars {
            let is_special = *c == '-' || *c == '_';

            // No consecutive special characters (prevents --, __, -_, etc)
            if is_special && prev_special {
                return Err("Message ID cannot have consecutive special characters".to_string());
            }

            // Only allow alphanumeric, hyphens, underscores
            if !c.is_alphanumeric() && !is_special {
                return Err("Message ID contains invalid characters".to_string());
            }

            prev_special = is_special;
        }

        Ok(())
    }

    /// Validate timestamp format (Issue #6)
    /// Critical fix: Validate numeric ranges, not just structure
    pub(crate) fn validate_timestamp(&self) -> Result<(), String> {
        let ts = &self.created_at;
        if ts.is_empty() {
            return Err("Timestamp cannot be empty".to_string());
        }

        // Minimum length for ISO 8601: YYYY-MM-DDTHH:MM:SS (19 chars)
        // With timezone: YYYY-MM-DDTHH:MM:SSZ (20 chars) or +HH:MM (25 chars)
        if ts.len() < 19 {
            return Err("Timestamp format invalid (too short)".to_string());
        }

        let bytes = ts.as_bytes();

        // Check structural delimiters
        if bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' || bytes[13] != b':' || bytes[16] != b':' {
            return Err("Timestamp format invalid (expected ISO 8601)".to_string());
        }

        // Parse and validate numeric components
        let year_str = std::str::from_utf8(&bytes[0..4])
            .map_err(|_| "Invalid timestamp: year not valid UTF-8")?;
        let month_str = std::str::from_utf8(&bytes[5..7])
            .map_err(|_| "Invalid timestamp: month not valid UTF-8")?;
        let day_str = std::str::from_utf8(&bytes[8..10])
            .map_err(|_| "Invalid timestamp: day not valid UTF-8")?;
        let hour_str = std::str::from_utf8(&bytes[11..13])
            .map_err(|_| "Invalid timestamp: hour not valid UTF-8")?;
        let min_str = std::str::from_utf8(&bytes[14..16])
            .map_err(|_| "Invalid timestamp: minute not valid UTF-8")?;
        let sec_str = std::str::from_utf8(&bytes[17..19])
            .map_err(|_| "Invalid timestamp: second not valid UTF-8")?;

        // Validate year is numeric (we don't restrict range - future dates are fine)
        year_str.parse::<u32>()
            .map_err(|_| "Invalid timestamp: year must be numeric")?;

        // Validate month (1-12)
        let month: u32 = month_str.parse()
            .map_err(|_| "Invalid timestamp: month must be numeric")?;
        if month < 1 || month > 12 {
            return Err("Invalid timestamp: month must be 1-12".to_string());
        }

        // Validate day (1-31, simplified - doesn't check per-month)
        let day: u32 = day_str.parse()
            .map_err(|_| "Invalid timestamp: day must be numeric")?;
        if day < 1 || day > 31 {
            return Err("Invalid timestamp: day must be 1-31".to_string());
        }

        // Validate hour (0-23)
        let hour: u32 = hour_str.parse()
            .map_err(|_| "Invalid timestamp: hour must be numeric")?;
        if hour > 23 {
            return Err("Invalid timestamp: hour must be 0-23".to_string());
        }

        // Validate minute (0-59)
        let minute: u32 = min_str.parse()
            .map_err(|_| "Invalid timestamp: minute must be numeric")?;
        if minute > 59 {
            return Err("Invalid timestamp: minute must be 0-59".to_string());
        }

        // Validate second (0-59, note: leap seconds 60 are technically valid but rare)
        let second: u32 = sec_str.parse()
            .map_err(|_| "Invalid timestamp: second must be numeric")?;
        if second > 59 {
            return Err("Invalid timestamp: second must be 0-59".to_string());
        }

        Ok(())
    }

    /// Validate all fields
    pub fn validate(&self) -> Result<(), String> {
        self.validate_id()?;
        self.validate_timestamp()?;
        Ok(())
    }
}

/// Conversation update payload
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationUpdate {
    pub conversation_id: String,
    pub user_message: MessageToSave,
    pub assistant_message: MessageToSave,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub turn_cost_usd: Option<f64>,
    #[serde(default)]
    pub turn_input_tokens: Option<i64>,
    #[serde(default)]
    pub turn_output_tokens: Option<i64>,
}

/// Active conversation record for concurrent session tracking
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveConversation {
    pub id: String,
    pub active_request_id: Option<String>,
}

/// Batch update item for active requests
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRequestUpdate {
    pub conversation_id: String,
    pub request_id: Option<String>,
}
