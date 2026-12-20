//! Integration tests for Memory Embedding Pipeline (Epic 6, Phase 1)
//!
//! Standalone test binary pattern (same as Phase 0's memory_schema.rs).
//! Avoids pre-existing compile errors in permission.rs.
//!
//! Run: cargo test --test memory_embeddings

// ── Group 1: Normalize (T7, T8, T9) ──────────────────────────────────
//
// Tests for normalize.rs — pure functions, no dependencies.
// These are the first tests to write and make green.

use orion_butler_lib::memory::normalize::{sanitize_and_normalize, truncate_to_dims};
use orion_butler_lib::memory::embeddings::{EmbeddingError, EmbeddingProvider, EmbeddingService, LocalProvider};
use orion_butler_lib::memory::embeddings_cloud::{CloudProvider, GeminiMultimodalProvider};
use std::sync::{Arc, OnceLock};
use std::sync::atomic::{AtomicUsize, Ordering};

/// Shared LocalProvider instance for tests.
/// fastembed model loading isn't safe for concurrent first-init, so we
/// initialize once and share across T1/T2/T3.
fn shared_local_provider() -> &'static LocalProvider {
    static PROVIDER: OnceLock<LocalProvider> = OnceLock::new();
    PROVIDER.get_or_init(|| {
        LocalProvider::new(None).expect("LocalProvider should initialize")
    })
}

// ── Helpers ──────────────────────────────────────────────────────────

/// Compute L2 norm of a vector.
fn l2_norm(v: &[f32]) -> f32 {
    v.iter().map(|x| x * x).sum::<f32>().sqrt()
}

/// Check if a vector is approximately L2-normalized (norm ~ 1.0).
fn is_normalized(v: &[f32], tolerance: f32) -> bool {
    let norm = l2_norm(v);
    (norm - 1.0).abs() < tolerance
}

// ── T7: sanitize_and_normalize ───────────────────────────────────────

#[test]
fn t7_sanitize_and_normalize_text() {
    // Basic trimming
    assert_eq!(
        sanitize_and_normalize("  hello world  "),
        "hello world"
    );

    // Null byte removal
    assert_eq!(
        sanitize_and_normalize("hello\0world"),
        "helloworld"
    );

    // Multiple whitespace normalization (tabs, newlines, multiple spaces -> single space)
    assert_eq!(
        sanitize_and_normalize("hello   \t\n  world"),
        "hello world"
    );

    // Mixed: null bytes + whitespace + trimming
    assert_eq!(
        sanitize_and_normalize("  \0hello\0   world\0  "),
        "hello world"
    );

    // Empty string
    assert_eq!(sanitize_and_normalize(""), "");

    // Only whitespace
    assert_eq!(sanitize_and_normalize("   \t\n   "), "");

    // Unicode preserved (multilingual model needs this)
    assert_eq!(
        sanitize_and_normalize("  cafe\u{0301} r\u{00e9}sum\u{00e9}  "),
        "caf\u{0065}\u{0301} r\u{00e9}sum\u{00e9}"
    );

    // Realistic markdown content
    assert_eq!(
        sanitize_and_normalize("# Project Overview\n\nOrion Butler is a desktop AI assistant.\n\n"),
        "# Project Overview Orion Butler is a desktop AI assistant."
    );

    eprintln!("[T7] sanitize_and_normalize: all assertions passed");
}

// ── T8: truncate_to_dims ─────────────────────────────────────────────

#[test]
fn t8_truncate_to_dims_1536_to_384() {
    // OpenAI native size
    let original: Vec<f32> = (0..1536).map(|i| (i as f32) * 0.001 + 0.01).collect();

    let truncated = truncate_to_dims(&original, 384);

    assert_eq!(
        truncated.len(),
        384,
        "Truncated vector should be 384-dim, got {}",
        truncated.len()
    );

    assert!(
        is_normalized(&truncated, 0.001),
        "Truncated vector should be L2-normalized, norm = {}",
        l2_norm(&truncated)
    );

    // First 384 elements should be proportional to original first 384
    let original_prefix = &original[..384];
    let prefix_norm = l2_norm(original_prefix);

    for i in 0..384 {
        let expected = original_prefix[i] / prefix_norm;
        assert!(
            (truncated[i] - expected).abs() < 1e-5,
            "Element {} mismatch: expected {}, got {}",
            i, expected, truncated[i]
        );
    }

    eprintln!(
        "[T8] truncate 1536->384: norm={:.6}, first_3={:?}",
        l2_norm(&truncated),
        &truncated[..3]
    );
}

#[test]
fn t8b_truncate_to_dims_512_to_384() {
    // Voyage native size
    let original: Vec<f32> = (0..512).map(|i| ((i as f32) * 0.1).sin()).collect();

    let truncated = truncate_to_dims(&original, 384);

    assert_eq!(truncated.len(), 384);
    assert!(is_normalized(&truncated, 0.001));

    eprintln!("[T8b] truncate 512->384: norm={:.6}", l2_norm(&truncated));
}

#[test]
fn t8c_truncate_to_dims_768_to_384() {
    // Gemini native size
    let original: Vec<f32> = (0..768).map(|i| ((i as f32) * 0.05).cos()).collect();

    let truncated = truncate_to_dims(&original, 384);

    assert_eq!(truncated.len(), 384);
    assert!(is_normalized(&truncated, 0.001));

    eprintln!("[T8c] truncate 768->384: norm={:.6}", l2_norm(&truncated));
}

// ── T9: truncate_to_dims edge cases ──────────────────────────────────

#[test]
fn t9_truncate_noop_for_384_dim() {
    // Already 384 dims — should be a no-op (just L2 normalize)
    let original: Vec<f32> = (0..384).map(|i| (i as f32) * 0.01 + 0.1).collect();
    let original_norm = l2_norm(&original);

    let result = truncate_to_dims(&original, 384);

    assert_eq!(result.len(), 384);
    assert!(is_normalized(&result, 0.001));

    // Values should be original / norm
    for i in 0..384 {
        let expected = original[i] / original_norm;
        assert!(
            (result[i] - expected).abs() < 1e-5,
            "Element {} should be {}, got {}",
            i, expected, result[i]
        );
    }

    eprintln!(
        "[T9] No-op truncation: input_norm={:.4}, output_norm={:.4}",
        original_norm,
        l2_norm(&result)
    );
}

#[test]
fn t9b_truncate_handles_zero_vector() {
    // Edge case: zero vector — should not panic on division by zero
    let zero_vec: Vec<f32> = vec![0.0; 384];

    let result = truncate_to_dims(&zero_vec, 384);

    assert_eq!(result.len(), 384);
    // Zero vector stays zero (can't L2-normalize a zero vector)
    let sum: f32 = result.iter().sum();
    assert!(
        sum.abs() < 1e-10,
        "Zero vector should remain zero after truncation"
    );
}

#[test]
fn t9c_truncate_handles_vector_with_nan() {
    // Edge case: NaN values should be replaced with 0.0 before normalization
    let mut vec_with_nan: Vec<f32> = vec![0.1; 384];
    vec_with_nan[0] = f32::NAN;
    vec_with_nan[100] = f32::INFINITY;
    vec_with_nan[200] = f32::NEG_INFINITY;

    let result = truncate_to_dims(&vec_with_nan, 384);

    assert_eq!(result.len(), 384);

    // No NaN or Inf in output
    for (i, val) in result.iter().enumerate() {
        assert!(
            val.is_finite(),
            "Element {} should be finite, got {}",
            i, val
        );
    }

    eprintln!("[T9c] NaN handling: output_norm={:.4}", l2_norm(&result));
}

// ── Group 2: LocalProvider (T1, T2, T3) ──────────────────────────────
//
// Tests for embeddings.rs — EmbeddingProvider trait + LocalProvider.
// Uses real fastembed (MultilingualE5Small). First run downloads ~23MB model.

#[test]
fn t1_local_provider_generates_384_dim_embeddings() {
    let provider = shared_local_provider();

    assert_eq!(provider.id(), "local");
    assert_eq!(provider.model(), "multilingual-e5-small");
    assert_eq!(provider.dims(), 384);

    let embedding = provider
        .embed_query("Orion Butler is a desktop AI assistant")
        .expect("embed_query should succeed");

    assert_eq!(
        embedding.len(),
        384,
        "Embedding should be 384-dimensional, got {}",
        embedding.len()
    );

    // Vector should not be all zeros
    let sum: f32 = embedding.iter().map(|x| x.abs()).sum();
    assert!(
        sum > 0.01,
        "Embedding should contain non-zero values, sum of abs = {}",
        sum
    );

    // Vector should be L2-normalized (fastembed returns normalized vectors)
    assert!(
        is_normalized(&embedding, 0.01),
        "Embedding should be L2-normalized, norm = {}",
        l2_norm(&embedding)
    );

    eprintln!(
        "[T1] LocalProvider embedding: dims={}, norm={:.4}, first_5={:?}",
        embedding.len(),
        l2_norm(&embedding),
        &embedding[..5]
    );
}

#[test]
fn t2_local_provider_model_loads_successfully() {
    let start = std::time::Instant::now();

    let provider = LocalProvider::new(None);

    let elapsed = start.elapsed();
    eprintln!("[T2] LocalProvider init took: {:?}", elapsed);

    assert!(
        provider.is_ok(),
        "LocalProvider::new() should succeed, got: {:?}",
        provider.err()
    );

    let provider = provider.unwrap();
    assert_eq!(provider.id(), "local");
    assert_eq!(provider.model(), "multilingual-e5-small");
    assert_eq!(provider.dims(), 384);
}

#[test]
fn t3_local_provider_batch_embedding() {
    let provider = shared_local_provider();

    let texts = vec![
        "The weather is sunny today",
        "Rust programming language memory safety",
        "Database indexing performance optimization",
    ];

    let embeddings = provider
        .embed_batch(&texts)
        .expect("embed_batch should succeed");

    assert_eq!(
        embeddings.len(),
        3,
        "Batch of 3 texts should return 3 embeddings, got {}",
        embeddings.len()
    );

    for (i, emb) in embeddings.iter().enumerate() {
        assert_eq!(
            emb.len(),
            384,
            "Embedding {} should be 384-dim, got {}",
            i,
            emb.len()
        );

        assert!(
            is_normalized(emb, 0.01),
            "Embedding {} should be L2-normalized, norm = {}",
            i,
            l2_norm(emb)
        );
    }

    // Embeddings for different topics should be different
    // (cosine similarity between unrelated texts should be < 0.9)
    let dot_01: f32 = embeddings[0]
        .iter()
        .zip(embeddings[1].iter())
        .map(|(a, b)| a * b)
        .sum();

    assert!(
        dot_01 < 0.9,
        "Unrelated texts should have cosine similarity < 0.9, got {}",
        dot_01
    );

    eprintln!(
        "[T3] Batch embeddings: count={}, cosine(0,1)={:.4}, cosine(0,2)={:.4}",
        embeddings.len(),
        dot_01,
        embeddings[0]
            .iter()
            .zip(embeddings[2].iter())
            .map(|(a, b)| a * b)
            .sum::<f32>()
    );
}

// ── Group 3: CloudProvider (T4, T5, T6) ──────────────────────────────
//
// Tests for embeddings_cloud.rs — async HTTP embedding providers.
// Uses mockito to mock API responses. Zero real API calls.

#[tokio::test]
async fn t4_cloud_provider_openai_response_parsing() {
    let mut server = mockito::Server::new_async().await;

    // OpenAI returns native 384 dims when dimensions param is set
    let mock_embedding: Vec<f32> = (0..384).map(|i| (i as f32) * 0.001).collect();
    let response_body = serde_json::json!({
        "object": "list",
        "data": [{
            "object": "embedding",
            "index": 0,
            "embedding": mock_embedding,
        }],
        "model": "text-embedding-3-small",
        "usage": {
            "prompt_tokens": 8,
            "total_tokens": 8
        }
    });

    let mock = server
        .mock("POST", "/v1/embeddings")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(response_body.to_string())
        .create_async()
        .await;

    let provider = CloudProvider::new(
        "openai".to_string(),
        "text-embedding-3-small".to_string(),
        "sk-test-key-fake".to_string(),
        format!("{}/v1", server.url()),
        384,
    );

    assert_eq!(provider.id(), "openai");
    assert_eq!(provider.model(), "text-embedding-3-small");
    assert_eq!(provider.dims(), 384);

    let result = provider.embed_query_async("test text").await;
    mock.assert_async().await;

    let embedding = result.expect("OpenAI embed_query should succeed");

    assert_eq!(
        embedding.len(),
        384,
        "OpenAI embedding should be 384-dim (native MRL), got {}",
        embedding.len()
    );

    assert!(
        is_normalized(&embedding, 0.01),
        "OpenAI embedding should be L2-normalized after processing"
    );

    eprintln!(
        "[T4] OpenAI mock response parsed: dims={}, norm={:.4}",
        embedding.len(),
        l2_norm(&embedding)
    );
}

#[tokio::test]
async fn t5_cloud_provider_voyage_response_parsing() {
    let mut server = mockito::Server::new_async().await;

    // Voyage returns 512 dims (no native dimension reduction)
    let mock_embedding: Vec<f32> = (0..512).map(|i| (i as f32) * 0.001).collect();
    let response_body = serde_json::json!({
        "object": "list",
        "data": [{
            "object": "embedding",
            "embedding": mock_embedding,
        }],
        "model": "voyage-3-lite",
        "usage": {
            "total_tokens": 10
        }
    });

    let mock = server
        .mock("POST", "/v1/embeddings")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(response_body.to_string())
        .create_async()
        .await;

    let provider = CloudProvider::new(
        "voyage".to_string(),
        "voyage-3-lite".to_string(),
        "pa-test-key-fake".to_string(),
        format!("{}/v1", server.url()),
        384, // Target dims — will truncate from 512
    );

    assert_eq!(provider.id(), "voyage");
    assert_eq!(provider.dims(), 384);

    let result = provider.embed_query_async("test text").await;
    mock.assert_async().await;

    let embedding = result.expect("Voyage embed_query should succeed");

    assert_eq!(
        embedding.len(),
        384,
        "Voyage embedding should be truncated to 384 dims, got {}",
        embedding.len()
    );

    assert!(
        is_normalized(&embedding, 0.01),
        "Truncated Voyage embedding should be L2 re-normalized, norm = {}",
        l2_norm(&embedding)
    );

    eprintln!(
        "[T5] Voyage: 512 -> 384 truncated, norm={:.4}",
        l2_norm(&embedding)
    );
}

#[tokio::test]
async fn t6_cloud_provider_gemini_response_parsing() {
    let mut server = mockito::Server::new_async().await;

    // Gemini uses a DIFFERENT response format: { embedding: { values: [...] } }
    let mock_embedding: Vec<f32> = (0..384).map(|i| (i as f32) * 0.002).collect();
    let response_body = serde_json::json!({
        "embedding": {
            "values": mock_embedding,
        }
    });

    let mock = server
        .mock("POST", "/models/gemini-embedding-001:embedContent")
        .match_query(mockito::Matcher::UrlEncoded(
            "key".into(),
            "gemini-test-key-fake".into(),
        ))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(response_body.to_string())
        .create_async()
        .await;

    let provider = CloudProvider::new(
        "gemini".to_string(),
        "gemini-embedding-001".to_string(),
        "gemini-test-key-fake".to_string(),
        server.url(),
        384,
    );

    assert_eq!(provider.id(), "gemini");

    let result = provider.embed_query_async("test text").await;
    mock.assert_async().await;

    let embedding = result.expect("Gemini embed_query should succeed");

    assert_eq!(
        embedding.len(),
        384,
        "Gemini embedding should be 384-dim, got {}",
        embedding.len()
    );

    assert!(
        is_normalized(&embedding, 0.01),
        "Gemini embedding should be L2-normalized"
    );

    eprintln!(
        "[T6] Gemini response parsed: dims={}, norm={:.4}",
        embedding.len(),
        l2_norm(&embedding)
    );
}

// ── Group 4: EmbeddingService (T10, T11, T12, T13) + T14 ────────────
//
// Tests for EmbeddingService — fallback chain, DB caching, cache hits.
// Uses MockProvider/CountingMockProvider test doubles.

/// Register sqlite-vec extension globally (same as Phase 0).
fn register_sqlite_vec() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        unsafe {
            rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
                sqlite_vec::sqlite3_vec_init as *const (),
            )));
        }
    });
}

/// Create an in-memory DB with memory_embedding_cache table.
fn setup_test_db() -> rusqlite::Connection {
    register_sqlite_vec();
    let conn = rusqlite::Connection::open_in_memory().expect("Failed to open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_embedding_cache (
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            hash TEXT NOT NULL,
            embedding TEXT NOT NULL,
            dims INTEGER NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (provider, model, hash)
        );
        "#,
    )
    .unwrap();

    conn
}

/// Compute SHA-256 hash of text (matches production hash_text()).
fn hash_text(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Mock provider for testing fallback behavior.
struct MockProvider {
    provider_id: String,
    model_name: String,
    should_fail: bool,
    response: Vec<f32>,
}

impl MockProvider {
    fn new(id: &str, model: &str, should_fail: bool) -> Self {
        let response: Vec<f32> = if should_fail {
            vec![]
        } else {
            let raw: Vec<f32> = (0..384).map(|i| ((i as f32) * 0.1).sin()).collect();
            let norm = raw.iter().map(|x| x * x).sum::<f32>().sqrt();
            raw.iter().map(|x| x / norm).collect()
        };
        Self {
            provider_id: id.to_string(),
            model_name: model.to_string(),
            should_fail,
            response,
        }
    }
}

impl EmbeddingProvider for MockProvider {
    fn id(&self) -> &str { &self.provider_id }
    fn model(&self) -> &str { &self.model_name }
    fn dims(&self) -> usize { 384 }

    fn embed_query(&self, _text: &str) -> Result<Vec<f32>, EmbeddingError> {
        if self.should_fail {
            Err(EmbeddingError::EmbedError(format!("{} deliberately failed", self.provider_id)))
        } else {
            Ok(self.response.clone())
        }
    }

    fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        if self.should_fail {
            Err(EmbeddingError::EmbedError(format!("{} deliberately failed", self.provider_id)))
        } else {
            Ok(texts.iter().map(|_| self.response.clone()).collect())
        }
    }
}

/// Mock provider that tracks how many times it was called.
struct CountingMockProvider {
    call_count: Arc<AtomicUsize>,
    response: Vec<f32>,
}

impl CountingMockProvider {
    fn new(call_count: Arc<AtomicUsize>) -> Self {
        let raw: Vec<f32> = (0..384).map(|i| ((i as f32) * 0.2).cos()).collect();
        let norm = raw.iter().map(|x| x * x).sum::<f32>().sqrt();
        Self {
            call_count,
            response: raw.iter().map(|x| x / norm).collect(),
        }
    }
}

impl EmbeddingProvider for CountingMockProvider {
    fn id(&self) -> &str { "local" }
    fn model(&self) -> &str { "multilingual-e5-small" }
    fn dims(&self) -> usize { 384 }

    fn embed_query(&self, _text: &str) -> Result<Vec<f32>, EmbeddingError> {
        self.call_count.fetch_add(1, Ordering::SeqCst);
        Ok(self.response.clone())
    }

    fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        self.call_count.fetch_add(1, Ordering::SeqCst);
        Ok(texts.iter().map(|_| self.response.clone()).collect())
    }
}

#[test]
fn t10_embedding_service_fallback_chain() {
    let conn = setup_test_db();
    let conn = Arc::new(std::sync::Mutex::new(conn));

    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![
        Box::new(MockProvider::new("local", "multilingual-e5-small", true)),    // FAILS
        Box::new(MockProvider::new("openai", "text-embedding-3-small", false)), // SUCCEEDS
        Box::new(MockProvider::new("voyage", "voyage-3-lite", false)),          // Not reached
    ];

    let service = EmbeddingService::with_providers(providers, conn);

    let result = service.embed_query("test fallback text");

    assert!(
        result.is_ok(),
        "Service should succeed via fallback, got: {:?}",
        result.err()
    );

    let embedding = result.unwrap();
    assert_eq!(embedding.len(), 384);

    assert_eq!(
        service.active_provider_id(),
        "openai",
        "Active provider should be 'openai' after local failed"
    );

    eprintln!(
        "[T10] Fallback: local(fail) -> openai(success), active={}",
        service.active_provider_id()
    );
}

#[test]
fn t11_embedding_service_caches_in_db() {
    let conn = setup_test_db();
    let conn = Arc::new(std::sync::Mutex::new(conn));

    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![
        Box::new(MockProvider::new("local", "multilingual-e5-small", false)),
    ];

    let service = EmbeddingService::with_providers(providers, Arc::clone(&conn));

    let text = "cache this embedding please";
    let text_hash = hash_text(text);

    let embedding = service.embed_query(text).expect("embed_query should succeed");

    // Verify cache entry exists in DB
    let db = conn.lock().unwrap();

    let (cached_provider, cached_model, cached_dims): (String, String, i32) = db
        .query_row(
            "SELECT provider, model, dims FROM memory_embedding_cache WHERE hash = ?1",
            [&text_hash],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("Cache entry should exist after embed_query");

    assert_eq!(cached_provider, "local");
    assert_eq!(cached_model, "multilingual-e5-small");
    assert_eq!(cached_dims, 384);

    // Verify cached embedding is valid JSON array
    let cached_embedding_json: String = db
        .query_row(
            "SELECT embedding FROM memory_embedding_cache WHERE hash = ?1",
            [&text_hash],
            |row| row.get(0),
        )
        .unwrap();

    let cached_vec: Vec<f32> =
        serde_json::from_str(&cached_embedding_json).expect("Cached embedding should be valid JSON");

    assert_eq!(cached_vec.len(), 384);

    for (i, (orig, cached)) in embedding.iter().zip(cached_vec.iter()).enumerate() {
        assert!(
            (orig - cached).abs() < 1e-6,
            "Cached element {} mismatch: original={}, cached={}",
            i, orig, cached
        );
    }

    eprintln!(
        "[T11] Cache stored: provider={}, model={}, hash={}..., dims={}",
        cached_provider, cached_model, &text_hash[..12], cached_dims
    );
}

#[test]
fn t12_embedding_service_cache_hit_skips_provider() {
    let conn = setup_test_db();

    let text = "this text is already cached";
    let text_hash = hash_text(text);

    // Pre-populate cache with a known embedding
    let cached_embedding: Vec<f32> = vec![0.042; 384];
    let cached_json = serde_json::to_string(&cached_embedding).unwrap();

    conn.execute(
        "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims)
         VALUES ('local', 'multilingual-e5-small', ?1, ?2, 384)",
        rusqlite::params![text_hash, cached_json],
    )
    .expect("Pre-populating cache should succeed");

    let conn = Arc::new(std::sync::Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));

    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![
        Box::new(CountingMockProvider::new(Arc::clone(&call_count))),
    ];

    let service = EmbeddingService::with_providers(providers, Arc::clone(&conn));

    let result = service.embed_query(text).expect("Should succeed from cache");

    assert_eq!(
        call_count.load(Ordering::SeqCst),
        0,
        "Provider should not be called when cache hit occurs"
    );

    assert_eq!(result.len(), 384);
    assert!(
        (result[0] - 0.042).abs() < 1e-6,
        "Cached embedding should be returned exactly, got {}",
        result[0]
    );

    eprintln!(
        "[T12] Cache hit: provider_calls={}, returned cached value",
        call_count.load(Ordering::SeqCst)
    );
}

#[test]
fn t13_all_providers_fail_returns_error() {
    let conn = setup_test_db();
    let conn = Arc::new(std::sync::Mutex::new(conn));

    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![
        Box::new(MockProvider::new("local", "multilingual-e5-small", true)),
        Box::new(MockProvider::new("openai", "text-embedding-3-small", true)),
        Box::new(MockProvider::new("voyage", "voyage-3-lite", true)),
        Box::new(MockProvider::new("gemini", "gemini-embedding-001", true)),
    ];

    let service = EmbeddingService::with_providers(providers, conn);

    let result = service.embed_query("nothing will work");

    assert!(
        result.is_err(),
        "Should return error when all providers fail"
    );

    let err = result.unwrap_err();
    let err_msg = format!("{}", err);
    assert!(
        err_msg.to_lowercase().contains("all") || err_msg.contains("no provider"),
        "Error message should indicate all providers failed, got: {}",
        err_msg
    );

    assert!(
        !service.is_available(),
        "Service should report unavailable when all providers fail"
    );

    eprintln!("[T13] All providers failed: error={}", err_msg);
}

// ── T14: OnceLock lazy init ──────────────────────────────────────────

#[test]
fn t14_oncelock_embedding_service_lazy_init() {
    let embedding_service: OnceLock<Arc<String>> = OnceLock::new();

    // Before init: get() returns None
    assert!(embedding_service.get().is_none());

    // First set: should succeed
    let service = Arc::new("EmbeddingService-v1".to_string());
    let set_result = embedding_service.set(Arc::clone(&service));
    assert!(set_result.is_ok());

    // After init: get() returns Some
    let retrieved = embedding_service.get();
    assert!(retrieved.is_some());
    assert_eq!(**retrieved.unwrap(), "EmbeddingService-v1");

    // Second set: should fail (already initialized)
    let service2 = Arc::new("EmbeddingService-v2".to_string());
    let set_result2 = embedding_service.set(service2);
    assert!(set_result2.is_err());

    // Value should still be v1
    assert_eq!(**embedding_service.get().unwrap(), "EmbeddingService-v1");

    eprintln!("[T14] OnceLock: init once, second set rejected, value stable");
}

// ── Group 5: GeminiMultimodalProvider (IMPL-002) ─────────────────────
//
// Tests for the multimodal Gemini embedder that routes through the Orion
// Cloudflare Worker proxy. All tests use mockito::Server — zero real network.
//
// The provider POSTs to {proxy_url}/gemini/v1beta/models/{model}:embedContent
// with a base64-encoded inline_data payload and parses embedding.values from
// the response. Device identity is sent via the `x-goog-api-key` header.

/// Minimal-but-valid 1x1 PNG byte sequence (just the signature + IHDR chunk
/// start). We do not decode it — it only needs to exercise the base64 path.
const TINY_PNG_BYTES: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG signature
    0x00, 0x00, 0x00, 0x0D, // IHDR length
    0x49, 0x48, 0x44, 0x52, // IHDR chunk type
];

#[tokio::test]
async fn t_gemini_multimodal_success() {
    let mut server = mockito::Server::new_async().await;

    // Gemini multimodal model emits a native-width embedding (e.g. 768).
    // The provider returns it raw — sqlite-vec tolerates variable widths per
    // row alongside embedding_source='gemini-multimodal' (set by indexer).
    let mock_embedding: Vec<f32> = (0..768).map(|i| ((i as f32) * 0.003).sin()).collect();
    let response_body = serde_json::json!({
        "embedding": { "values": mock_embedding }
    });

    let mock = server
        .mock(
            "POST",
            "/gemini/v1beta/models/gemini-embedding-001:embedContent",
        )
        .match_header("x-goog-api-key", "device-uuid-test-fake")
        .match_header("content-type", "application/json")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(response_body.to_string())
        .create_async()
        .await;

    let provider = GeminiMultimodalProvider::new(
        server.url(),
        "device-uuid-test-fake".to_string(),
        "gemini-embedding-001".to_string(),
    );

    let result = provider
        .embed_multimodal("image/png", TINY_PNG_BYTES)
        .await;

    mock.assert_async().await;

    let embedding = result.expect("multimodal embed should succeed");

    assert_eq!(
        embedding.len(),
        768,
        "multimodal embedding should be returned at native width, got {}",
        embedding.len()
    );

    // A deterministic spot-check: element 0 is sin(0) = 0.0.
    assert!(
        embedding[0].abs() < 1e-6,
        "first element should be ~0, got {}",
        embedding[0]
    );

    // And element 100 should match the mock generator.
    let expected_100 = ((100_f32) * 0.003).sin();
    assert!(
        (embedding[100] - expected_100).abs() < 1e-5,
        "element 100 should be {}, got {}",
        expected_100,
        embedding[100]
    );

    eprintln!(
        "[t_gemini_multimodal_success] dims={}, first_3={:?}",
        embedding.len(),
        &embedding[..3]
    );
}

#[tokio::test]
async fn t_gemini_multimodal_http_error() {
    let mut server = mockito::Server::new_async().await;

    let mock = server
        .mock(
            "POST",
            "/gemini/v1beta/models/gemini-embedding-001:embedContent",
        )
        .with_status(500)
        .with_header("content-type", "application/json")
        .with_body(r#"{"error":{"code":500,"message":"internal upstream error"}}"#)
        .create_async()
        .await;

    let provider = GeminiMultimodalProvider::new(
        server.url(),
        "device-uuid-test-fake".to_string(),
        "gemini-embedding-001".to_string(),
    );

    let result = provider
        .embed_multimodal("image/png", TINY_PNG_BYTES)
        .await;

    mock.assert_async().await;

    let err = result.expect_err("HTTP 500 should bubble up as EmbeddingError");
    match err {
        EmbeddingError::EmbedError(msg) => {
            assert!(
                msg.contains("500"),
                "error message should mention HTTP status, got: {}",
                msg
            );
            assert!(
                msg.to_lowercase().contains("gemini-multimodal"),
                "error message should identify the provider, got: {}",
                msg
            );
            eprintln!("[t_gemini_multimodal_http_error] err={}", msg);
        }
        other => panic!("expected EmbedError variant, got {:?}", other),
    }
}

#[tokio::test]
async fn t_gemini_multimodal_connection_error() {
    // Use a reserved port that is guaranteed not to be bound, so the TCP
    // connection is refused before any HTTP response can be produced.
    // The provider must surface this as an EmbeddingError (not panic).
    // (Dropping a `mockito::Server` does NOT close its listener synchronously —
    // the runtime keeps the socket alive and replies 501, which is an HTTP
    // response, not a transport error.)
    let url = "http://127.0.0.1:1".to_string();

    let provider = GeminiMultimodalProvider::new(
        url,
        "device-uuid-test-fake".to_string(),
        "gemini-embedding-001".to_string(),
    );

    let result = provider
        .embed_multimodal("image/png", TINY_PNG_BYTES)
        .await;

    let err = result.expect_err("unreachable host should yield EmbeddingError");
    match err {
        EmbeddingError::EmbedError(msg) => {
            assert!(
                msg.to_lowercase().contains("gemini-multimodal"),
                "error message should identify the provider, got: {}",
                msg
            );
            assert!(
                msg.to_lowercase().contains("http error"),
                "error message should flag the transport layer, got: {}",
                msg
            );
            eprintln!("[t_gemini_multimodal_connection_error] err={}", msg);
        }
        other => panic!("expected EmbedError variant, got {:?}", other),
    }
}
