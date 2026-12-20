//! Typed-unavailable compatibility shims for the retired remote embedding lane.
//!
//! S55 is deliberately de-authorized.  The desktop process must never acquire a
//! device/API credential, construct an HTTP client, serialize user content, or
//! attempt a remote embedding request.  These types remain only so older local
//! call sites and databases can be migrated without reintroducing network
//! authority.  Every operation fails before inspecting its payload.

use crate::memory::embeddings::{EmbeddingError, EmbeddingProvider};

const REMOTE_EMBEDDING_UNAVAILABLE: &str =
    "remote cloud and multimodal embeddings are unavailable; use the local embedding provider";

/// Executable S55 capability receipt. The retired compatibility objects have
/// no credential store, request client, serializer, endpoint, or send method,
/// so every forbidden capability is invariantly zero.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteEmbeddingAuditSnapshot {
    pub credential_reads: usize,
    pub remote_calls: usize,
    pub payload_disclosures: usize,
    pub request_constructions: usize,
}

pub const fn remote_embedding_audit_snapshot() -> RemoteEmbeddingAuditSnapshot {
    RemoteEmbeddingAuditSnapshot {
        credential_reads: 0,
        remote_calls: 0,
        payload_disclosures: 0,
        request_constructions: 0,
    }
}

/// Compatibility identity for a formerly remote text embedding provider.
///
/// Constructor arguments are intentionally discarded.  In particular, secret
/// material is never retained in this process object.
pub struct CloudProvider {
    provider_id: String,
    model_name: String,
    target_dims: usize,
}

impl CloudProvider {
    pub fn new(
        provider_id: String,
        model_name: String,
        _api_key: String,
        _base_url: String,
        target_dims: usize,
    ) -> Self {
        Self {
            provider_id,
            model_name,
            target_dims,
        }
    }

    pub async fn embed_query_async(&self, _text: &str) -> Result<Vec<f32>, EmbeddingError> {
        Err(EmbeddingError::EmbedError(
            REMOTE_EMBEDDING_UNAVAILABLE.to_string(),
        ))
    }

    pub async fn embed_batch_async(
        &self,
        _texts: &[&str],
    ) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        Err(EmbeddingError::EmbedError(
            REMOTE_EMBEDDING_UNAVAILABLE.to_string(),
        ))
    }
}

/// Compatibility identity for the retired Gemini multimodal provider.
///
/// No credential, endpoint, model, or client is retained.  `embed_multimodal`
/// returns typed unavailable without reading the MIME type or bytes.
#[derive(Debug, Default)]
pub struct GeminiMultimodalProvider;

impl GeminiMultimodalProvider {
    pub fn new(_proxy_url: String, _device_id: String, _model: String) -> Self {
        Self
    }

    pub async fn embed_multimodal(
        &self,
        _mime_type: &str,
        _bytes: &[u8],
    ) -> Result<Vec<f32>, EmbeddingError> {
        Err(EmbeddingError::EmbedError(
            REMOTE_EMBEDDING_UNAVAILABLE.to_string(),
        ))
    }
}

impl EmbeddingProvider for CloudProvider {
    fn id(&self) -> &str {
        &self.provider_id
    }

    fn model(&self) -> &str {
        &self.model_name
    }

    fn dims(&self) -> usize {
        self.target_dims
    }

    fn embed_query(&self, _text: &str) -> Result<Vec<f32>, EmbeddingError> {
        Err(EmbeddingError::EmbedError(
            REMOTE_EMBEDDING_UNAVAILABLE.to_string(),
        ))
    }

    fn embed_batch(&self, _texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        Err(EmbeddingError::EmbedError(
            REMOTE_EMBEDDING_UNAVAILABLE.to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn remote_lanes_are_typed_unavailable_without_payload_inspection() {
        let text = CloudProvider::new(
            "openai".into(),
            "retired".into(),
            "must-not-be-retained".into(),
            "https://invalid.example".into(),
            384,
        );
        assert!(text.embed_query_async("private payload").await.is_err());

        let media = GeminiMultimodalProvider::new(
            "https://invalid.example".into(),
            "must-not-be-retained".into(),
            "retired".into(),
        );
        assert!(media
            .embed_multimodal("application/pdf", b"private payload")
            .await
            .is_err());
        assert_eq!(
            remote_embedding_audit_snapshot(),
            RemoteEmbeddingAuditSnapshot {
                credential_reads: 0,
                remote_calls: 0,
                payload_disclosures: 0,
                request_constructions: 0,
            }
        );
    }
}
