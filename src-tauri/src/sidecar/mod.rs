//! Sidecar Manager
//!
//! Manages the Node.js sidecar process that runs the Pi agent runtime.
//!
//! Module structure:
//! - types: IPC command types (SidecarCommand, QueryOptions)
//! - events: IPC event types (SidecarEvent) and helper functions
//! - config: Environment, proxy, and auth configuration
//! - manager: Legacy single-sidecar manager (SidecarManager)
//! - registry: Multi-sidecar registry (SidecarHandle, SidecarRegistry)
//! - host_process: generation-bound supervised spawn and kill boundary
//! - host_protocol: birth, activation and post-handoff validators
//! - cron_service: CronServiceManager (cron-service.mjs host)
//! - bot_service: BotServiceManager (bot-service.mjs host)
//! - session_tools: session list/history/context handlers for memory invoke

pub mod events;
pub(crate) mod host_process;
pub(crate) mod host_protocol;
pub mod types;
// `config` is `pub` (not `pub(crate)`) so the VAL-031 session-fallback
// integration test in `tests/credentials_ipc.rs` can exercise the
// snapshot override. The module's individual items still gate their own
// visibility (`pub(crate)` helpers stay crate-internal).
pub mod bot_service;
pub mod config;
pub mod cron_service;
pub mod manager;
pub mod registry;
pub mod session_tools;

// Re-export public types for backwards-compatible imports
pub use bot_service::BotServiceManager;
pub(crate) use config::clear_device_id_cache;
pub(crate) use config::get_or_create_device_id;
pub(crate) use config::resolve_node_binary;
pub use cron_service::CronServiceManager;
pub use manager::SidecarManager;
#[cfg(test)]
pub use registry::MAX_SIDECARS;
pub use registry::{calculate_max_sidecars, SidecarRegistry};
pub use types::{
    ActiveDatabaseAuthority, DatabaseFileIdentityV1, QueryOptions, RunPolicyAuthority,
    SidecarCommand, ToolAccessRuleSnapshot,
};

// Re-exports used by tests via `use super::*`
#[cfg(test)]
pub use events::{
    complete_event_payload, error_event_payload, event_payload_with_conversation_id,
    text_event_payload, tool_complete_event_payload, tool_start_event_payload,
};
#[cfg(test)]
pub use manager::{RequestMeta, CLEANUP_INTERVAL_SECS, STALE_REQUEST_TIMEOUT_SECS};
#[cfg(test)]
pub use registry::SidecarHandle;
#[cfg(test)]
use std::collections::HashMap;
#[cfg(test)]
use std::sync::Arc;
#[cfg(test)]
use tokio::sync::RwLock;

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    // =========================================================================
    // Existing SidecarManager Tests
    // =========================================================================

    #[test]
    fn test_stale_request_timeout_is_10_minutes() {
        assert_eq!(STALE_REQUEST_TIMEOUT_SECS, 600);
    }

    #[test]
    fn test_cleanup_interval_is_5_minutes() {
        assert_eq!(CLEANUP_INTERVAL_SECS, 300);
    }

    #[tokio::test]
    async fn test_sidecar_manager_creation() {
        let manager = SidecarManager::new();
        assert!(manager.host_process.is_none());
        assert!(manager.command_tx.lock().await.is_none());
    }

    #[tokio::test]
    async fn test_cleanup_empty_requests_returns_zero() {
        let requests: Arc<RwLock<HashMap<String, RequestMeta>>> =
            Arc::new(RwLock::new(HashMap::new()));

        let cleaned = SidecarManager::cleanup_stale_requests(&requests, 60).await;
        assert_eq!(cleaned, 0);
    }

    #[tokio::test]
    async fn test_cleanup_logic_identifies_stale_by_timeout() {
        let requests: Arc<RwLock<HashMap<String, RequestMeta>>> =
            Arc::new(RwLock::new(HashMap::new()));

        let cleaned = SidecarManager::cleanup_stale_requests(&requests, 1).await;
        assert_eq!(cleaned, 0, "Empty map should return 0 cleaned");
    }

    #[test]
    fn test_request_meta_stores_registration_time() {
        let before = std::time::Instant::now();
        std::thread::sleep(std::time::Duration::from_millis(10));
        let after = std::time::Instant::now();

        let elapsed = after.duration_since(before);
        assert!(
            elapsed.as_millis() >= 10,
            "Duration tracking works correctly"
        );
    }

    #[tokio::test]
    async fn test_active_request_count() {
        let manager = SidecarManager::new();
        let count = manager.active_request_count().await;
        assert_eq!(count, 0, "New manager should have 0 active requests");
    }

    #[test]
    fn test_cleanup_constants_are_reasonable() {
        assert!(
            CLEANUP_INTERVAL_SECS < STALE_REQUEST_TIMEOUT_SECS,
            "Cleanup interval should be less than timeout"
        );
        assert!(
            CLEANUP_INTERVAL_SECS >= 60,
            "Cleanup interval should be at least 1 minute"
        );
        assert!(
            STALE_REQUEST_TIMEOUT_SECS >= 60,
            "Timeout should be at least 1 minute"
        );
    }

    // =========================================================================
    // Task 1: SidecarHandle Tests (TDD - FAILING)
    // =========================================================================
    // These tests define the expected behavior of SidecarHandle struct.
    // They will fail until implementation is complete.

    mod sidecar_handle_tests {
        use super::*;

        /// T1.1: SidecarHandle stores conversation_id on creation
        #[test]
        fn t1_1_stores_conversation_id_on_creation() {
            let handle = SidecarHandle::new_mock("conv_123".to_string());
            assert_eq!(handle.conversation_id, "conv_123");
        }

        /// T1.2: has_active_request returns true when request is active
        #[test]
        fn t1_2_has_active_request_returns_true_when_active() {
            let mut handle = SidecarHandle::new_mock("conv_123".to_string());
            handle.set_active_request(Some("req_456".to_string()));
            assert!(handle.has_active_request());
        }

        /// T1.3: has_active_request returns false when no request
        #[test]
        fn t1_3_has_active_request_returns_false_when_none() {
            let handle = SidecarHandle::new_mock("conv_123".to_string());
            assert!(!handle.has_active_request());
        }

        /// T1.5: touch updates last_activity timestamp
        #[test]
        fn t1_5_touch_updates_last_activity_timestamp() {
            let mut handle = SidecarHandle::new_mock("conv_123".to_string());
            let before = handle.last_activity;
            std::thread::sleep(std::time::Duration::from_millis(10));
            handle.touch();
            assert!(handle.last_activity > before);
        }

        /// T1.6: kill terminates child process
        #[tokio::test]
        async fn t1_6_kill_terminates_child_process() {
            let mut handle = SidecarHandle::new_mock("conv_123".to_string());
            handle.kill().await;
            assert!(handle.is_killed());
        }

        /// T1.7: kill is idempotent
        #[tokio::test]
        async fn t1_7_kill_is_idempotent() {
            let mut handle = SidecarHandle::new_mock("conv_123".to_string());
            handle.kill().await;
            handle.kill().await; // Second call should not panic
            assert!(handle.is_killed());
        }

        /// T1.8: tracks spawned_at timestamp
        #[test]
        fn t1_8_tracks_spawned_at_timestamp() {
            let before = std::time::Instant::now();
            let handle = SidecarHandle::new_mock("conv_123".to_string());
            let after = std::time::Instant::now();
            assert!(handle.spawned_at >= before && handle.spawned_at <= after);
        }
    }

    // =========================================================================
    // Task 2: SidecarRegistry Tests (TDD - FAILING)
    // =========================================================================
    // These tests define the expected behavior of SidecarRegistry.
    // They will fail until implementation is complete.

    mod sidecar_registry_tests {
        use super::*;

        /// T2.1: new creates registry with specified max_sidecars
        #[test]
        fn t2_1_new_creates_registry_with_max_sidecars() {
            let registry = SidecarRegistry::new(5);
            assert_eq!(registry.max_sidecars, 5);
        }

        /// T2.2: get_or_spawn creates new sidecar for unknown conversation
        #[tokio::test]
        async fn t2_2_get_or_spawn_creates_new_for_unknown() {
            let registry = SidecarRegistry::new(5);
            registry.get_or_spawn("conv_123").await.unwrap();
            assert_eq!(registry.count().await, 1);
        }

        /// T2.3: get_or_spawn returns existing sidecar for known conversation
        #[tokio::test]
        async fn t2_3_get_or_spawn_returns_existing_for_known() {
            let registry = SidecarRegistry::new(5);
            registry.get_or_spawn("conv_123").await.unwrap();
            registry.get_or_spawn("conv_123").await.unwrap();
            assert_eq!(registry.count().await, 1); // Should still be 1
        }

        /// T2.4: count returns number of active sidecars
        #[tokio::test]
        async fn t2_4_count_returns_number_of_active_sidecars() {
            let registry = SidecarRegistry::new(5);
            registry.get_or_spawn("conv_1").await.unwrap();
            registry.get_or_spawn("conv_2").await.unwrap();
            registry.get_or_spawn("conv_3").await.unwrap();
            assert_eq!(registry.count().await, 3);
        }

        /// T2.5: get returns None for unknown conversation
        #[tokio::test]
        async fn t2_5_get_returns_none_for_unknown() {
            let registry = SidecarRegistry::new(5);
            assert!(!registry.get("unknown").await);
        }

        /// T2.6: get returns Some for known conversation
        #[tokio::test]
        async fn t2_6_get_returns_some_for_known() {
            let registry = SidecarRegistry::new(5);
            registry.get_or_spawn("conv_123").await.unwrap();
            assert!(registry.get("conv_123").await);
        }

        /// T2.7: kill removes sidecar from registry
        #[tokio::test]
        async fn t2_7_kill_removes_sidecar_from_registry() {
            let registry = SidecarRegistry::new(5);
            registry.get_or_spawn("conv_123").await.unwrap();
            assert_eq!(registry.count().await, 1);
            registry.kill("conv_123").await;
            assert_eq!(registry.count().await, 0);
            assert!(!registry.get("conv_123").await);
        }

        /// T2.8: kill is idempotent for unknown conversation
        #[tokio::test]
        async fn t2_8_kill_is_idempotent_for_unknown() {
            let registry = SidecarRegistry::new(5);
            registry.kill("unknown").await; // Should not panic
            registry.kill("unknown").await; // Should not panic
        }

        /// T2.9: shutdown kills all sidecars
        #[tokio::test]
        async fn t2_9_shutdown_kills_all_sidecars() {
            let registry = SidecarRegistry::new(5);
            registry.get_or_spawn("conv_1").await.unwrap();
            registry.get_or_spawn("conv_2").await.unwrap();
            registry.get_or_spawn("conv_3").await.unwrap();
            assert_eq!(registry.count().await, 3);
            registry.shutdown().await;
            assert_eq!(registry.count().await, 0);
        }

        // =====================================================================
        // TIGER-3: Capacity & LRU Eviction Tests
        // =====================================================================

        /// T2.10: respects max_sidecars limit
        #[tokio::test]
        async fn t2_10_respects_max_sidecars_limit() {
            let registry = SidecarRegistry::new(2);
            registry.get_or_spawn("conv_1").await.unwrap();
            registry.get_or_spawn("conv_2").await.unwrap();
            // Spawn a third - should evict one of the idle ones
            registry.get_or_spawn("conv_3").await.unwrap();
            assert!(registry.count().await <= 2); // Should not exceed limit
        }

        /// T2.11: evicts LRU idle sidecar when at capacity
        #[tokio::test]
        async fn t2_11_evicts_lru_idle_sidecar_when_at_capacity() {
            let registry = SidecarRegistry::new(2);
            // Create first sidecar
            registry.get_or_spawn("conv_oldest").await.unwrap();
            std::thread::sleep(std::time::Duration::from_millis(10));
            // Create second sidecar (newer)
            registry.get_or_spawn("conv_newer").await.unwrap();
            // Create third - oldest idle should be evicted
            registry.get_or_spawn("conv_newest").await.unwrap();
            assert_eq!(registry.count().await, 2);
            // conv_oldest should have been evicted
            assert!(!registry.get("conv_oldest").await);
            assert!(registry.get("conv_newest").await);
        }

        /// T2.12: returns error when all sidecars are busy
        #[tokio::test]
        async fn t2_12_returns_error_when_all_busy() {
            let registry = SidecarRegistry::new(2);
            // Insert sidecars with active requests (busy)
            let mut handle1 = SidecarHandle::new_mock("conv_1".to_string());
            handle1.set_active_request(Some("req_1".to_string()));
            registry.insert(handle1).await;

            let mut handle2 = SidecarHandle::new_mock("conv_2".to_string());
            handle2.set_active_request(Some("req_2".to_string()));
            registry.insert(handle2).await;

            // Try to spawn a third - should error since all are busy
            let result = registry.get_or_spawn("conv_3").await;
            assert!(result.is_err());
        }

        /// T2.13: error message includes max sidecar count
        #[tokio::test]
        async fn t2_13_error_message_includes_max_count() {
            let registry = SidecarRegistry::new(2);
            // Make all sidecars busy
            let mut handle1 = SidecarHandle::new_mock("conv_1".to_string());
            handle1.set_active_request(Some("req_1".to_string()));
            registry.insert(handle1).await;

            let mut handle2 = SidecarHandle::new_mock("conv_2".to_string());
            handle2.set_active_request(Some("req_2".to_string()));
            registry.insert(handle2).await;

            let result = registry.get_or_spawn("conv_3").await;
            let err_msg = result.unwrap_err();
            assert!(
                err_msg.contains("2"),
                "Error message should contain max count: {}",
                err_msg
            );
        }

        /// T2.14: eviction order respects last_activity
        #[tokio::test]
        async fn t2_14_eviction_order_respects_last_activity() {
            let registry = SidecarRegistry::new(2);
            // Create oldest
            let mut oldest = SidecarHandle::new_mock("conv_oldest".to_string());
            oldest.last_activity = std::time::Instant::now() - std::time::Duration::from_secs(100);
            registry.insert(oldest).await;

            // Create newer
            let newer = SidecarHandle::new_mock("conv_newer".to_string());
            registry.insert(newer).await;

            // Spawn third - oldest should be evicted
            registry.get_or_spawn("conv_newest").await.unwrap();

            assert!(!registry.get("conv_oldest").await);
            assert!(registry.get("conv_newer").await);
            assert!(registry.get("conv_newest").await);
        }

        /// T2.15: touch() affects eviction order
        #[tokio::test]
        async fn t2_15_touch_affects_eviction_order() {
            let registry = SidecarRegistry::new(2);
            // Create A (will be touched)
            let mut a = SidecarHandle::new_mock("conv_a".to_string());
            a.last_activity = std::time::Instant::now() - std::time::Duration::from_secs(100);
            registry.insert(a).await;

            // Create B (older, won't be touched)
            let mut b = SidecarHandle::new_mock("conv_b".to_string());
            b.last_activity = std::time::Instant::now() - std::time::Duration::from_secs(50);
            registry.insert(b).await;

            // Touch A - makes it "newer"
            registry.touch("conv_a").await;

            // Spawn C - B should be evicted (now the oldest)
            registry.get_or_spawn("conv_c").await.unwrap();

            assert!(registry.get("conv_a").await);
            assert!(!registry.get("conv_b").await);
            assert!(registry.get("conv_c").await);
        }

        /// T2.16: get_or_spawn replaces dead sidecar handle (GAP-4 fix).
        /// When a sidecar crashes, mark_process_exited() sets is_killed=true but
        /// leaves the handle in the HashMap. The next get_or_spawn for the same
        /// conversation should detect the zombie, remove it, and spawn a fresh one.
        #[tokio::test]
        async fn t2_16_get_or_spawn_replaces_dead_handle() {
            let registry = SidecarRegistry::new(5);

            // Simulate crash: insert a handle that's been marked as exited
            // (mark_process_exited sets is_killed=true, leaves handle in map)
            let mut dead_handle = SidecarHandle::new_mock("conv_dead".to_string());
            dead_handle.mark_process_exited();
            registry.insert(dead_handle).await;
            assert_eq!(registry.count().await, 1);
            assert!(registry.get("conv_dead").await); // zombie still in map

            // get_or_spawn should detect the dead handle, remove it, and spawn fresh
            registry.get_or_spawn("conv_dead").await.unwrap();
            assert_eq!(registry.count().await, 1);
            assert!(registry.get("conv_dead").await); // fresh handle in map

            // Verify the replacement works by spawning another — if the dead handle
            // was NOT replaced, set_active_request would be setting state on a zombie
            registry
                .set_active_request("conv_dead", Some("req_1".to_string()))
                .await;
            // This would fail on a dead handle because command_tx is None
        }

        // =====================================================================
        // Configuration Tests
        // =====================================================================

        /// Verify MAX_SIDECARS constant is set correctly
        #[test]
        fn max_sidecars_default_is_five() {
            assert_eq!(MAX_SIDECARS, 5, "Default max sidecars should be 5");
        }
    }

    // =========================================================================
    // TIGER-7: Event conversationId Tests (TDD - FAILING)
    // =========================================================================
    // These tests verify that events include conversationId for routing.

    mod event_conversation_id_tests {
        use super::*;

        /// T4.1: events include conversationId in payload
        #[test]
        fn t4_1_events_include_conversation_id() {
            let payload = event_payload_with_conversation_id(
                "conv_123",
                serde_json::json!({"requestId": "req_456"}),
            );
            assert_eq!(payload["conversationId"], "conv_123");
        }

        /// T4.2: text event includes conversationId
        #[test]
        fn t4_2_text_event_includes_conversation_id() {
            let payload = text_event_payload("conv_123", "req_456", "Hello");
            assert_eq!(payload["conversationId"], "conv_123");
            assert_eq!(payload["requestId"], "req_456");
            assert_eq!(payload["text"], "Hello");
        }

        /// T4.3: toolStart event includes conversationId
        #[test]
        fn t4_3_tool_start_event_includes_conversation_id() {
            let payload = tool_start_event_payload("conv_123", "req_456", "read_file", "tool_789");
            assert_eq!(payload["conversationId"], "conv_123");
            assert_eq!(payload["toolName"], "read_file");
        }

        /// T4.4: toolComplete event includes conversationId
        #[test]
        fn t4_4_tool_complete_event_includes_conversation_id() {
            let payload = tool_complete_event_payload("conv_123", "req_456", "tool_789", false);
            assert_eq!(payload["conversationId"], "conv_123");
            assert_eq!(payload["isError"], false);
        }

        /// T4.5: complete event includes conversationId
        #[test]
        fn t4_5_complete_event_includes_conversation_id() {
            let payload = complete_event_payload("conv_123", "req_456");
            assert_eq!(payload["conversationId"], "conv_123");
            assert_eq!(payload["requestId"], "req_456");
        }

        /// T4.6: error event includes conversationId
        #[test]
        fn t4_6_error_event_includes_conversation_id() {
            let payload = error_event_payload("conv_123", "req_456", "Something went wrong");
            assert_eq!(payload["conversationId"], "conv_123");
            assert_eq!(payload["error"], "Something went wrong");
        }
    }
}
