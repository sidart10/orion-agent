//! Embedding provider trait, local embedding implementation, and embedding service.
//!
//! Phase 1 of Epic 6 Memory Infrastructure.
//!
//! Provides:
//! - `EmbeddingProvider` trait — common interface for all embedding sources
//! - `LocalProvider` — fastembed-rs with Multilingual-E5-Small (384-dim)
//! - `EmbeddingService` — manages provider fallback chain + DB cache

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::memory::normalize::sanitize_and_normalize;

/// Common interface for embedding providers (local or cloud).
pub trait EmbeddingProvider: Send + Sync {
    /// Unique identifier for this provider (e.g., "local", "openai").
    fn id(&self) -> &str;

    /// Model name (e.g., "multilingual-e5-small", "text-embedding-3-small").
    fn model(&self) -> &str;

    /// Output embedding dimensions.
    fn dims(&self) -> usize;

    /// Embed a single query text into a vector.
    fn embed_query(&self, text: &str) -> Result<Vec<f32>, EmbeddingError>;

    /// Embed multiple texts in a batch.
    fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError>;
}

/// Errors from embedding operations.
#[derive(Debug)]
pub enum EmbeddingError {
    /// Model failed to initialize (e.g., ONNX runtime issue, download failure).
    InitError(String),
    /// Embedding generation failed.
    EmbedError(String),
}

impl std::fmt::Display for EmbeddingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EmbeddingError::InitError(msg) => write!(f, "Embedding init error: {}", msg),
            EmbeddingError::EmbedError(msg) => write!(f, "Embedding error: {}", msg),
        }
    }
}

impl std::error::Error for EmbeddingError {}

/// Local embedding provider using fastembed-rs (Multilingual-E5-Small, 384-dim).
///
/// Model is downloaded on first use (~23MB) and cached at `~/.cache/fastembed/`
/// (or a custom cache directory).
///
/// Uses interior mutability (`Mutex`) because fastembed's `embed()` requires
/// `&mut self`, but our `EmbeddingProvider` trait uses `&self` for thread safety.
pub struct LocalProvider {
    model: Mutex<fastembed::TextEmbedding>,
}

impl LocalProvider {
    /// Create a new LocalProvider.
    ///
    /// `cache_dir` — optional custom cache directory for the ONNX model.
    /// If `None`, uses fastembed's default (`~/.cache/fastembed/`).
    pub fn new(cache_dir: Option<PathBuf>) -> Result<Self, EmbeddingError> {
        let mut options = fastembed::InitOptions::new(fastembed::EmbeddingModel::MultilingualE5Small);
        if let Some(dir) = cache_dir {
            options = options.with_cache_dir(dir);
        }

        let model = fastembed::TextEmbedding::try_new(options)
            .map_err(|e| EmbeddingError::InitError(format!("fastembed init failed: {}", e)))?;

        Ok(Self {
            model: Mutex::new(model),
        })
    }
}

impl EmbeddingProvider for LocalProvider {
    fn id(&self) -> &str {
        "local"
    }

    fn model(&self) -> &str {
        "multilingual-e5-small"
    }

    fn dims(&self) -> usize {
        384
    }

    fn embed_query(&self, text: &str) -> Result<Vec<f32>, EmbeddingError> {
        let mut model = self.model.lock()
            .map_err(|e| EmbeddingError::EmbedError(format!("lock poisoned: {}", e)))?;

        let results = model
            .embed(vec![text.to_string()], None)
            .map_err(|e| EmbeddingError::EmbedError(format!("embed failed: {}", e)))?;

        results
            .into_iter()
            .next()
            .ok_or_else(|| EmbeddingError::EmbedError("No embedding returned".to_string()))
    }

    fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        let mut model = self.model.lock()
            .map_err(|e| EmbeddingError::EmbedError(format!("lock poisoned: {}", e)))?;

        let owned: Vec<String> = texts.iter().map(|t| t.to_string()).collect();
        model
            .embed(owned, None)
            .map_err(|e| EmbeddingError::EmbedError(format!("batch embed failed: {}", e)))
    }
}

// ── EmbeddingService ─────────────────────────────────────────────────

/// Manages the embedding provider fallback chain and DB cache.
///
/// Tries providers in order until one succeeds. Caches results in
/// `memory_embedding_cache` (keyed by provider + model + text hash).
pub struct EmbeddingService {
    providers: Vec<Box<dyn EmbeddingProvider>>,
    db: Arc<Mutex<rusqlite::Connection>>,
    /// Index of the last provider that succeeded (for `active_provider_id`).
    active_index: AtomicUsize,
    /// Whether any provider has ever succeeded.
    available: std::sync::atomic::AtomicBool,
}

impl EmbeddingService {
    /// Create an EmbeddingService with the given providers and DB connection.
    /// Providers are tried in order (index 0 first).
    pub fn with_providers(
        providers: Vec<Box<dyn EmbeddingProvider>>,
        db: Arc<Mutex<rusqlite::Connection>>,
    ) -> Self {
        Self {
            providers,
            db,
            active_index: AtomicUsize::new(0),
            available: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// Embed a single query. Checks cache first, then tries providers.
    pub fn embed_query(&self, text: &str) -> Result<Vec<f32>, EmbeddingError> {
        let sanitized = sanitize_and_normalize(text);
        let text_hash = hash_text(&sanitized);

        // 1. Check cache
        if let Some(cached) = self.cache_get(&text_hash)? {
            return Ok(cached);
        }

        // 2. Try each provider in order
        let mut last_error = String::new();
        for (i, provider) in self.providers.iter().enumerate() {
            match provider.embed_query(&sanitized) {
                Ok(embedding) => {
                    self.active_index.store(i, Ordering::SeqCst);
                    self.available.store(true, Ordering::SeqCst);

                    // Cache the result
                    let _ = self.cache_put(
                        provider.id(),
                        provider.model(),
                        &text_hash,
                        &embedding,
                        provider.dims(),
                    );

                    return Ok(embedding);
                }
                Err(e) => {
                    last_error = format!("{}", e);
                    continue;
                }
            }
        }

        // All providers failed
        self.available.store(false, Ordering::SeqCst);
        Err(EmbeddingError::EmbedError(format!(
            "All {} providers failed. Last error: {}",
            self.providers.len(),
            last_error
        )))
    }

    /// Return the ID of the currently active (last successful) provider.
    pub fn active_provider_id(&self) -> &str {
        let idx = self.active_index.load(Ordering::SeqCst);
        self.providers
            .get(idx)
            .map(|p| p.id())
            .unwrap_or("none")
    }

    /// Return the model name of the active provider.
    pub fn active_model(&self) -> &str {
        let idx = self.active_index.load(Ordering::SeqCst);
        self.providers
            .get(idx)
            .map(|p| p.model())
            .unwrap_or("none")
    }

    /// Whether any provider has successfully generated an embedding.
    pub fn is_available(&self) -> bool {
        self.available.load(Ordering::SeqCst)
    }

    /// Look up a cached embedding by text hash.
    fn cache_get(&self, text_hash: &str) -> Result<Option<Vec<f32>>, EmbeddingError> {
        let db = self.db.lock()
            .map_err(|e| EmbeddingError::EmbedError(format!("DB lock poisoned: {}", e)))?;

        let result: Result<String, _> = db.query_row(
            "SELECT embedding FROM memory_embedding_cache WHERE hash = ?1 LIMIT 1",
            [text_hash],
            |row| row.get(0),
        );

        match result {
            Ok(json) => {
                let vec: Vec<f32> = serde_json::from_str(&json)
                    .map_err(|e| EmbeddingError::EmbedError(format!("cache JSON parse: {}", e)))?;
                Ok(Some(vec))
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(EmbeddingError::EmbedError(format!("cache query: {}", e))),
        }
    }

    /// Store an embedding in the cache.
    fn cache_put(
        &self,
        provider: &str,
        model: &str,
        text_hash: &str,
        embedding: &[f32],
        dims: usize,
    ) -> Result<(), EmbeddingError> {
        let json = serde_json::to_string(embedding)
            .map_err(|e| EmbeddingError::EmbedError(format!("cache JSON serialize: {}", e)))?;

        let db = self.db.lock()
            .map_err(|e| EmbeddingError::EmbedError(format!("DB lock poisoned: {}", e)))?;

        db.execute(
            "INSERT OR REPLACE INTO memory_embedding_cache (provider, model, hash, embedding, dims)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![provider, model, text_hash, json, dims as i32],
        )
        .map_err(|e| EmbeddingError::EmbedError(format!("cache insert: {}", e)))?;

        Ok(())
    }
}

/// Compute SHA-256 hash of text for cache keys.
pub fn hash_text(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}
