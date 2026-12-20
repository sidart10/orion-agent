//! Application State Module (TIGER-6)
//!
//! Unified state management for the Tauri application.
//! Contains the SidecarRegistry for multi-sidecar support and
//! optional DbState for database access.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, RwLock};

use crate::memory::embeddings::EmbeddingService;
use crate::memory::embeddings_cloud::GeminiMultimodalProvider;
use crate::sidecar::{SidecarRegistry, calculate_max_sidecars};
use crate::sync::manager::SyncManager;

#[derive(Debug, Clone)]
pub struct PendingPermissionRequest {
    pub conversation_id: String,
    pub owner_request_id: String,
    pub tool_key: String,
    pub project_path: Option<String>,
    /// #587 Phase C (D2): the pending record — not renderer-supplied text —
    /// owns the resource identity and the finite scopes a response may pick.
    /// `None` for non-path prompts. Phase C1 offers `once` only.
    pub resource_obligations: Option<Vec<crate::sidecar::events::ResourceObligation>>,
}

// =============================================================================
// AppState - Unified application state (TIGER-6)
// =============================================================================

/// Unified application state containing all managed resources.
/// Commands access this via `State<'_, AppState>`.
pub struct AppState {
    /// Registry for managing multiple sidecars (one per conversation)
    pub sidecar_registry: SidecarRegistry,
    /// Embedding service for memory infrastructure (Epic 6, Phase 1).
    /// Set once during app setup in `lib.rs` when the local fastembed provider
    /// loads; stays empty (FTS-only mode) when `LocalProvider::new` fails.
    pub embedding_service: OnceLock<Arc<EmbeddingService>>,
    /// Multimodal embedding provider slot for image/video memory indexing.
    ///
    /// Initialized to `None` and never written. Callers read-clone it and pass
    /// any value to `MemoryIndexer::with_multimodal_provider`, which is a
    /// no-op; `GeminiMultimodalProvider` is a typed-unavailable shim
    /// (`memory/embeddings_cloud.rs`). The indexer therefore skips image and
    /// video files with a warning.
    pub multimodal_provider: RwLock<Option<Arc<GeminiMultimodalProvider>>>,
    /// Sync manager for mobile pairing and message forwarding (P2-05).
    /// Uses tokio::sync::Mutex because methods are async.
    pub sync_manager: tokio::sync::Mutex<SyncManager>,
    /// Shared HTTP client for direct REST API calls.
    /// Reused across all Tauri commands to leverage connection pooling.
    pub http_client: reqwest::Client,
    /// Renderer request IDs map to canonical sidecar identity here. Renderer
    /// values are never authoritative for durable grants.
    pub pending_permissions: Mutex<HashMap<String, PendingPermissionRequest>>,
}

impl AppState {
    pub fn clear_pending_permissions_for_owner(&self, owner_request_id: &str) {
        if let Ok(mut pending) = self.pending_permissions.lock() {
            pending.retain(|_, request| request.owner_request_id != owner_request_id);
        }
    }

    /// Create a new AppState with default configuration
    pub fn new() -> Self {
        let server_url = std::env::var("ORION_SERVER_URL")
            .unwrap_or_else(|_| "http://localhost:3005".to_string());
        Self {
            sidecar_registry: SidecarRegistry::new(calculate_max_sidecars()),
            embedding_service: OnceLock::new(),
            multimodal_provider: RwLock::new(None),
            sync_manager: tokio::sync::Mutex::new(SyncManager::new(&server_url)),
            http_client: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .build()
                .expect("Failed to create HTTP client"),
            pending_permissions: Mutex::new(HashMap::new()),
        }
    }

    /// Create AppState with a specific max_sidecars limit
    #[cfg(test)]
    pub fn with_max_sidecars(max_sidecars: usize) -> Self {
        Self {
            sidecar_registry: SidecarRegistry::new(max_sidecars),
            embedding_service: OnceLock::new(),
            multimodal_provider: RwLock::new(None),
            sync_manager: tokio::sync::Mutex::new(SyncManager::new("http://test.invalid:3005")),
            http_client: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .build()
                .expect("Failed to create HTTP client"),
            pending_permissions: Mutex::new(HashMap::new()),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

// =============================================================================
// Tests - TDD for AppState (TIGER-6)
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    // =========================================================================
    // TIGER-6: AppState Migration Tests
    // =========================================================================

    /// T2.16: AppState contains sidecar_registry field
    #[tokio::test]
    async fn t2_16_app_state_contains_sidecar_registry() {
        let state = AppState::new();
        // Verify sidecar_registry exists and is functional
        assert_eq!(state.sidecar_registry.count().await, 0);
    }

    /// T2.18: commands access registry via state.sidecar_registry
    #[tokio::test]
    async fn t2_18_commands_access_registry_via_state() {
        // This test verifies the access pattern works
        let state = AppState::new();

        // Simulate command accessing registry via state
        state.sidecar_registry.get_or_spawn("conv_123").await.unwrap();
        assert_eq!(state.sidecar_registry.count().await, 1);

        // Verify the pattern: state.sidecar_registry.<method>()
        assert!(state.sidecar_registry.get("conv_123").await);
    }
}
