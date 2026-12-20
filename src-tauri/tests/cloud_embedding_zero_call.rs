use orion_butler_lib::memory::embeddings::EmbeddingProvider;
use orion_butler_lib::memory::embeddings_cloud::{
    remote_embedding_audit_snapshot, CloudProvider, GeminiMultimodalProvider,
};

#[tokio::test]
async fn retired_cloud_providers_return_typed_unavailable_with_zero_capabilities() {
    let text = CloudProvider::new(
        "sentinel-provider".to_string(),
        "sentinel-model".to_string(),
        "credential-must-not-be-retained".to_string(),
        "https://endpoint-must-not-be-retained.invalid".to_string(),
        384,
    );
    let media = GeminiMultimodalProvider::new(
        "https://proxy-must-not-be-retained.invalid".to_string(),
        "device-must-not-be-retained".to_string(),
        "model-must-not-be-retained".to_string(),
    );

    let query_error = text.embed_query("private query payload").unwrap_err().to_string();
    let batch_error = text
        .embed_batch(&["private batch payload"])
        .unwrap_err()
        .to_string();
    let media_error = media
        .embed_multimodal("application/pdf", b"private media payload")
        .await
        .unwrap_err()
        .to_string();

    for error in [query_error, batch_error, media_error] {
        assert!(error.contains("unavailable"));
        assert!(!error.contains("private"));
        assert!(!error.contains("credential"));
        assert!(!error.contains("device"));
    }
    let audit = remote_embedding_audit_snapshot();
    assert_eq!(audit.credential_reads, 0);
    assert_eq!(audit.request_constructions, 0);
    assert_eq!(audit.remote_calls, 0);
    assert_eq!(audit.payload_disclosures, 0);
}

#[test]
fn all_seven_s55_seams_are_hard_fenced() {
    let provider = include_str!("../src/memory/embeddings_cloud.rs");
    for forbidden in ["reqwest", "/embeddings", "embedContent", "x-goog-api-key", ".send()"] {
        assert!(!provider.contains(forbidden), "forbidden cloud capability retained: {forbidden}");
    }

    let startup = include_str!("../src/lib.rs");
    assert!(!startup.contains("GeminiMultimodalProvider::new"));
    assert!(!startup.contains("get_or_create_device_id"));

    let state = include_str!("../src/state.rs");
    assert!(state.contains("multimodal_provider: RwLock::new(None)"));
    assert!(!state.contains("multimodal_provider: RwLock::new(Some"));

    let indexer = include_str!("../src/memory/indexer.rs");
    let builder_start = indexer.find("pub fn with_multimodal_provider").unwrap();
    let builder_end = indexer[builder_start..].find("/// Index a single file").unwrap();
    let builder = &indexer[builder_start..builder_start + builder_end];
    assert!(builder.contains("_provider"));
    assert!(!builder.contains("Some("));
    assert!(!builder.contains("self.multimodal_provider ="));

    let commands = include_str!("../src/commands/memory.rs");
    let reindex = include_str!("../src/memory/reindex_queue.rs");
    assert!(commands.contains("with_multimodal_provider(provider)"));
    assert!(reindex.contains("with_multimodal_provider(Arc::clone(mm))"));
    assert!(indexer.contains("multimodal_provider: None"));
}
