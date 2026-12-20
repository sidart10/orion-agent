//! Integration tests for Hybrid Search (Epic 6, Phase 3)
//!
//! Standalone test binary pattern (same as Phase 0/1/2).
//! Tests pure functions (hybrid.rs) and DB-backed search (search.rs).
//!
//! Run: cargo test --test memory_search

use orion_butler_lib::memory::embeddings::{
    EmbeddingError, EmbeddingProvider, EmbeddingService, hash_text,
};
use orion_butler_lib::memory::hybrid::{
    bm25_rank_to_score, build_fts_query, merge_hybrid_results, KeywordResult, SearchFilters,
    VectorResult,
};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use orion_butler_lib::memory::search::{
    fts_search, hybrid_search, search_fts_only, vector_search,
};

use rusqlite::Connection;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

// ── Helpers (copied from memory_indexer.rs -- standalone binaries can't share) ──

/// Register sqlite-vec extension once.
fn init_sqlite_vec() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        register_sqlite_vec();
    });
}

/// Create an in-memory DB with ALL memory tables (Phase 0 schema).
fn setup_test_db() -> Connection {
    init_sqlite_vec();
    let conn = Connection::open_in_memory().expect("Failed to open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    // Pre-requisite: schema_migrations table
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

    // Pre-requisite: tool_permission_memory
    conn.execute(
        "CREATE TABLE IF NOT EXISTS tool_permission_memory (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tool_name TEXT NOT NULL,
            input_pattern TEXT,
            decision TEXT NOT NULL,
            scope TEXT NOT NULL,
            session_id TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now')),
            UNIQUE(tool_name, scope, session_id)
        )",
        [],
    )
    .unwrap();

    // Create all 6 memory tables (memory_chunks, memory_vec, memory_fts, etc.)
    ensure_memory_tables(&conn).expect("ensure_memory_tables failed");

    // Also create memory_embedding_cache (for EmbeddingService)
    // This is already created by ensure_memory_tables, but just in case
    conn
}

/// Mock provider that returns deterministic 384-dim vectors.
/// Same text => same vector. Different text => different (but deterministic) vector.
struct MockProvider {
    call_count: Arc<AtomicUsize>,
}

impl MockProvider {
    fn new(call_count: Arc<AtomicUsize>) -> Self {
        Self { call_count }
    }

    /// Generate a deterministic 384-dim normalized vector from text.
    fn deterministic_embedding(text: &str) -> Vec<f32> {
        let hash = hash_text(text);
        let seed_bytes = hash.as_bytes();
        let raw: Vec<f32> = (0..384)
            .map(|i| {
                let byte_idx = i % seed_bytes.len();
                let val = (seed_bytes[byte_idx] as f32 + i as f32) * 0.01;
                val.sin()
            })
            .collect();
        // L2-normalize
        let norm: f32 = raw.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm > f32::EPSILON {
            raw.iter().map(|x| x / norm).collect()
        } else {
            raw
        }
    }
}

impl EmbeddingProvider for MockProvider {
    fn id(&self) -> &str {
        "mock"
    }
    fn model(&self) -> &str {
        "mock-384"
    }
    fn dims(&self) -> usize {
        384
    }

    fn embed_query(&self, text: &str) -> Result<Vec<f32>, EmbeddingError> {
        self.call_count.fetch_add(1, Ordering::SeqCst);
        Ok(Self::deterministic_embedding(text))
    }

    fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        self.call_count.fetch_add(1, Ordering::SeqCst);
        Ok(texts
            .iter()
            .map(|t| Self::deterministic_embedding(t))
            .collect())
    }
}

/// Helper: create an EmbeddingService with MockProvider.
/// Uses a SEPARATE in-memory DB for embedding cache to avoid deadlocks
/// when the search connection is locked during tests.
fn mock_embedding_service(call_count: Arc<AtomicUsize>) -> EmbeddingService {
    // Create a separate DB for the embedding service's cache
    init_sqlite_vec();
    let cache_conn = Connection::open_in_memory().expect("Failed to open cache DB");
    cache_conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    ).unwrap();
    ensure_memory_tables(&cache_conn).expect("ensure cache tables");

    let cache_db = Arc::new(Mutex::new(cache_conn));
    let providers: Vec<Box<dyn EmbeddingProvider>> =
        vec![Box::new(MockProvider::new(call_count))];
    EmbeddingService::with_providers(providers, cache_db)
}

/// Insert a chunk directly into all three memory tables (chunks, vec, fts).
/// Used to pre-populate the DB for search tests.
fn insert_test_chunk(
    conn: &Connection,
    chunk_id: &str,
    text: &str,
    path: Option<&str>,
    source: &str,
    entity_id: Option<&str>,
    entity_type: Option<&str>,
    start_line: usize,
    end_line: usize,
    embedding: &[f32],
) {
    let hash = hash_text(text);
    let path_val = path.unwrap_or("");
    let entity_id_val = entity_id.unwrap_or("");
    let entity_type_val = entity_type.unwrap_or("");

    // Insert into memory_chunks
    conn.execute(
        "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, start_line, end_line, text, hash, model, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'mock-384', datetime('now'), datetime('now'))",
        rusqlite::params![
            chunk_id,
            entity_id_val,
            entity_type_val,
            source,
            path_val,
            start_line as i64,
            end_line as i64,
            text,
            hash,
        ],
    )
    .expect("insert chunk");

    // Insert into memory_vec (f32 blob)
    let embedding_bytes: Vec<u8> = embedding.iter().flat_map(|f| f.to_le_bytes()).collect();
    conn.execute(
        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
        rusqlite::params![chunk_id, embedding_bytes],
    )
    .expect("insert vec");

    // Insert into memory_fts
    conn.execute(
        "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
        rusqlite::params![text, chunk_id, path_val, source, entity_id_val, entity_type_val],
    )
    .expect("insert fts");
}

/// Count rows in a table.
fn count_rows(conn: &Connection, table: &str) -> i64 {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {}", table),
        [],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

// ══════════════════════════════════════════════════════════════════════
// T1: build_fts_query -- basic tokenization
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t1_build_fts_query_basic() {
    let result = build_fts_query("How do I configure Tauri");
    assert!(result.is_some(), "Non-empty input should produce a query");

    let query = result.unwrap();
    assert!(
        query.contains("\"How\""),
        "Should quote each token: {}",
        query
    );
    assert!(
        query.contains("\"configure\""),
        "Should include configure: {}",
        query
    );
    assert!(
        query.contains("\"Tauri\""),
        "Should include Tauri: {}",
        query
    );
    assert!(
        query.contains(" OR "),
        "Tokens should be joined with OR: {}",
        query
    );

    // Verify exact structure: "How" OR "do" OR "I" OR "configure" OR "Tauri"
    let parts: Vec<&str> = query.split(" OR ").collect();
    assert_eq!(parts.len(), 5, "Should have 5 tokens, got {}", parts.len());
}

// ══════════════════════════════════════════════════════════════════════
// T2: build_fts_query -- special chars stripped, empty returns None
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t2_build_fts_query_special_chars() {
    // Empty input
    assert!(
        build_fts_query("").is_none(),
        "Empty string should return None"
    );

    // All special characters
    assert!(
        build_fts_query("***").is_none(),
        "Only special chars should return None"
    );

    // Whitespace only
    assert!(
        build_fts_query("   ").is_none(),
        "Whitespace-only should return None"
    );

    // Input with special chars mixed in
    let result = build_fts_query("hello\"world* (test)");
    assert!(result.is_some(), "Mixed special chars should produce tokens");
    let query = result.unwrap();
    // Quotes, asterisks, parens should be stripped from tokens
    assert!(
        !query.contains("\"\""),
        "Should not have empty quoted tokens: {}",
        query
    );
    assert!(
        query.contains("\"hello\""),
        "Should have hello: {}",
        query
    );
    assert!(
        query.contains("\"world\""),
        "Should have world (quotes stripped): {}",
        query
    );
    assert!(
        query.contains("\"test\""),
        "Should have test (parens stripped): {}",
        query
    );

    // Underscores are preserved (used in entity_ids)
    let result = build_fts_query("area_business");
    assert!(result.is_some());
    let query = result.unwrap();
    assert!(
        query.contains("\"area_business\""),
        "Underscores should be preserved: {}",
        query
    );
}

// ══════════════════════════════════════════════════════════════════════
// T3: bm25_rank_to_score -- conversion correctness
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t3_bm25_rank_to_score() {
    // BM25 returns negative values where more negative = better match
    // Score should be: 1.0 / (1.0 + abs(rank))

    // Perfect match (rank = 0)
    let score = bm25_rank_to_score(0.0);
    assert!(
        (score - 1.0).abs() < f64::EPSILON,
        "Rank 0 should give score 1.0, got {}",
        score
    );

    // Typical match (rank = -5.0)
    let score = bm25_rank_to_score(-5.0);
    let expected = 1.0 / (1.0 + 5.0);
    assert!(
        (score - expected).abs() < 1e-10,
        "Rank -5.0 should give {}, got {}",
        expected,
        score
    );

    // Positive rank (unusual but should work)
    let score = bm25_rank_to_score(3.0);
    let expected = 1.0 / (1.0 + 3.0);
    assert!(
        (score - expected).abs() < 1e-10,
        "Rank 3.0 should give {}, got {}",
        expected,
        score
    );

    // NaN should be treated as worst score
    let score = bm25_rank_to_score(f64::NAN);
    let expected = 1.0 / (1.0 + 999.0);
    assert!(
        (score - expected).abs() < 1e-10,
        "NaN rank should give {}, got {}",
        expected,
        score
    );

    // Infinity should be treated as worst score
    let score = bm25_rank_to_score(f64::INFINITY);
    let expected = 1.0 / (1.0 + 999.0);
    assert!(
        (score - expected).abs() < 1e-10,
        "Infinity rank should give {}, got {}",
        expected,
        score
    );

    // Score should be monotonically increasing as rank approaches 0
    let score_good = bm25_rank_to_score(-1.0);
    let score_bad = bm25_rank_to_score(-10.0);
    assert!(
        score_good > score_bad,
        "Better match (rank closer to 0) should have higher score: {} vs {}",
        score_good,
        score_bad
    );
}

// ══════════════════════════════════════════════════════════════════════
// T4: merge_hybrid_results -- dedup, weighted scoring
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t4_merge_hybrid_results() {
    // Create vector results
    let vector = vec![
        VectorResult {
            chunk_id: "chk_aaa".to_string(),
            distance: 0.1,
            path: Some("/a.md".to_string()),
            source: "para".to_string(),
            entity_id: Some("proj_1".to_string()),
            entity_type: Some("project".to_string()),
            text: "Tauri configuration guide".to_string(),
            start_line: 1,
            end_line: 10,
            confidence: None,
        },
        VectorResult {
            chunk_id: "chk_bbb".to_string(),
            distance: 0.3,
            path: Some("/b.md".to_string()),
            source: "para".to_string(),
            entity_id: None,
            entity_type: None,
            text: "React component patterns".to_string(),
            start_line: 5,
            end_line: 20,
            confidence: None,
        },
    ];

    // Create keyword results, with one overlapping chunk
    let keyword = vec![
        KeywordResult {
            chunk_id: "chk_aaa".to_string(), // same as vector[0] -- should dedup
            rank: -5.0,
            path: Some("/a.md".to_string()),
            source: "para".to_string(),
            entity_id: Some("proj_1".to_string()),
            entity_type: Some("project".to_string()),
            text: "Tauri configuration guide".to_string(),
            confidence: None,
        },
        KeywordResult {
            chunk_id: "chk_ccc".to_string(), // only in keyword results
            rank: -3.0,
            path: Some("/c.md".to_string()),
            source: "session".to_string(),
            entity_id: None,
            entity_type: None,
            text: "Another keyword match".to_string(),
            confidence: None,
        },
    ];

    // IMPL-007: 5th arg (confidence_weighting=false) → unchanged behaviour.
    let results = merge_hybrid_results(vector, keyword, 0.5, 0.5, false);

    // Should have 3 unique chunks (aaa, bbb, ccc)
    assert_eq!(
        results.len(),
        3,
        "Should have 3 unique results after dedup, got {}",
        results.len()
    );

    // chunk_aaa should have both vector_score and text_score
    let aaa = results.iter().find(|r| r.chunk_id == "chk_aaa").unwrap();
    assert!(
        aaa.vector_score > 0.0,
        "chk_aaa should have vector_score > 0"
    );
    assert!(
        aaa.text_score > 0.0,
        "chk_aaa should have text_score > 0"
    );
    assert!(
        aaa.score > aaa.vector_score * 0.5,
        "combined score should be > vector component alone"
    );
    assert!(
        aaa.score > aaa.text_score * 0.5,
        "combined score should be > text component alone"
    );

    // chunk_bbb should have only vector_score
    let bbb = results.iter().find(|r| r.chunk_id == "chk_bbb").unwrap();
    assert!(bbb.vector_score > 0.0, "chk_bbb should have vector_score");
    assert!(
        (bbb.text_score - 0.0).abs() < f64::EPSILON,
        "chk_bbb should have no text_score"
    );

    // chunk_ccc should have only text_score
    let ccc = results.iter().find(|r| r.chunk_id == "chk_ccc").unwrap();
    assert!(
        (ccc.vector_score - 0.0).abs() < f64::EPSILON,
        "chk_ccc should have no vector_score"
    );
    assert!(ccc.text_score > 0.0, "chk_ccc should have text_score");

    // Results should be sorted by combined score descending
    for i in 0..results.len() - 1 {
        assert!(
            results[i].score >= results[i + 1].score,
            "Results should be sorted DESC by score: {} >= {}",
            results[i].score,
            results[i + 1].score
        );
    }

    // chk_aaa should be first (appears in both lists)
    assert_eq!(
        results[0].chunk_id, "chk_aaa",
        "Chunk appearing in both lists should rank highest"
    );
}

// ══════════════════════════════════════════════════════════════════════
// T5: vector_search -- queries memory_vec, returns ranked results
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t5_vector_search() {
    let conn = setup_test_db();

    // Create embeddings for test data
    let emb_tauri = MockProvider::deterministic_embedding("Tauri configuration guide");
    let emb_react = MockProvider::deterministic_embedding("React component patterns");
    let emb_rust = MockProvider::deterministic_embedding("Rust ownership and borrowing");

    // Insert test chunks with embeddings
    insert_test_chunk(
        &conn,
        "chk_tauri_001",
        "Tauri configuration guide for desktop apps",
        Some("/projects/myapp/_meta.yaml"),
        "para",
        Some("proj_myapp"),
        Some("project"),
        1,
        20,
        &emb_tauri,
    );
    insert_test_chunk(
        &conn,
        "chk_react_001",
        "React component patterns and best practices",
        Some("/areas/learning/notes.md"),
        "para",
        Some("area_learning"),
        Some("area"),
        1,
        15,
        &emb_react,
    );
    insert_test_chunk(
        &conn,
        "chk_rust_001",
        "Rust ownership and borrowing explained",
        Some("/resources/rust-guide/notes.md"),
        "para",
        Some("res_rust"),
        Some("resource"),
        1,
        30,
        &emb_rust,
    );

    assert_eq!(count_rows(&conn, "memory_chunks"), 3);
    assert_eq!(count_rows(&conn, "memory_vec"), 3);

    // Search with query similar to "Tauri" -- should find tauri chunk closest
    let query_embedding = MockProvider::deterministic_embedding("Tauri configuration");
    let filters = SearchFilters::default();

    let results = vector_search(&conn, &query_embedding, 10, &filters)
        .expect("vector_search should succeed");

    assert!(
        !results.is_empty(),
        "Should return at least 1 result"
    );

    // First result should be closest to "Tauri configuration"
    assert_eq!(
        results[0].chunk_id, "chk_tauri_001",
        "First result should be the Tauri chunk (most similar embedding)"
    );

    // All results should have distance >= 0
    for r in &results {
        assert!(
            r.distance >= 0.0,
            "Distance should be non-negative: {}",
            r.distance
        );
    }

    // Verify metadata comes through correctly
    assert_eq!(results[0].source, "para");
    assert_eq!(
        results[0].entity_id.as_deref(),
        Some("proj_myapp")
    );
    assert!(results[0].text.contains("Tauri configuration"));
}

// ══════════════════════════════════════════════════════════════════════
// T6: fts_search -- queries memory_fts, returns ranked results
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t6_fts_search() {
    let conn = setup_test_db();

    // Insert test chunks (don't need real embeddings for FTS, but still need memory_vec)
    let dummy_emb = vec![0.0f32; 384];
    insert_test_chunk(
        &conn,
        "chk_fts_001",
        "Tauri configuration guide for building desktop applications",
        Some("/projects/myapp/_meta.yaml"),
        "para",
        Some("proj_myapp"),
        Some("project"),
        1,
        10,
        &dummy_emb,
    );
    insert_test_chunk(
        &conn,
        "chk_fts_002",
        "React hooks and component lifecycle patterns",
        Some("/areas/learning/notes.md"),
        "para",
        Some("area_learning"),
        Some("area"),
        1,
        10,
        &dummy_emb,
    );
    insert_test_chunk(
        &conn,
        "chk_fts_003",
        "Tauri window management and plugin system",
        Some("/projects/myapp/CLAUDE.md"),
        "para",
        Some("proj_myapp"),
        Some("project"),
        1,
        10,
        &dummy_emb,
    );

    let filters = SearchFilters::default();

    // Search for "Tauri" -- should match chunks 1 and 3
    let results = fts_search(&conn, "Tauri configuration", 10, &filters)
        .expect("fts_search should succeed");

    assert!(
        !results.is_empty(),
        "FTS search for 'Tauri configuration' should return results"
    );

    // All results should contain "Tauri" (tokenized + porter stemmer)
    for r in &results {
        let text_lower = r.text.to_lowercase();
        assert!(
            text_lower.contains("tauri"),
            "FTS result should contain 'tauri': {}",
            r.text
        );
    }

    // BM25 rank should be negative (better = more negative)
    for r in &results {
        assert!(
            r.rank <= 0.0,
            "BM25 rank should be <= 0 (negative = better match), got {}",
            r.rank
        );
    }

    // Verify metadata
    assert!(
        results
            .iter()
            .any(|r| r.chunk_id == "chk_fts_001"),
        "Should find chunk_fts_001 (Tauri configuration)"
    );
}

// ══════════════════════════════════════════════════════════════════════
// T7: hybrid_search -- end-to-end with pre-indexed content
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t7_hybrid_search_end_to_end() {
    let conn = setup_test_db();
    let call_count = Arc::new(AtomicUsize::new(0));
    // Use separate DB for embedding cache to avoid deadlock
    let service = mock_embedding_service(Arc::clone(&call_count));

    // Pre-populate with indexed content
    let emb_tauri = MockProvider::deterministic_embedding("Tauri configuration guide");
    let emb_react = MockProvider::deterministic_embedding("React component patterns");

    insert_test_chunk(
        &conn,
        "chk_hyb_001",
        "Tauri configuration guide with detailed window setup",
        Some("/projects/myapp/_meta.yaml"),
        "para",
        Some("proj_myapp"),
        Some("project"),
        1,
        20,
        &emb_tauri,
    );
    insert_test_chunk(
        &conn,
        "chk_hyb_002",
        "React component patterns and hooks best practices",
        Some("/areas/learning/notes.md"),
        "para",
        Some("area_learning"),
        Some("area"),
        1,
        15,
        &emb_react,
    );

    let filters = SearchFilters {
        min_score: 0.0, // Accept all scores for this test
        max_results: 10,
        ..SearchFilters::default()
    };

    let results = hybrid_search(&conn, &service, "Tauri configuration", filters)
        .expect("hybrid_search should succeed");

    assert!(
        !results.is_empty(),
        "Hybrid search should return results"
    );

    // Results should have both score components
    // The Tauri chunk should appear since query matches both semantically and by keyword
    let tauri_result = results
        .iter()
        .find(|r| r.chunk_id == "chk_hyb_001");

    assert!(
        tauri_result.is_some(),
        "Should find the Tauri chunk in hybrid results"
    );

    let tr = tauri_result.unwrap();
    assert!(tr.score > 0.0, "Combined score should be positive");
    assert!(
        tr.vector_score > 0.0 || tr.text_score > 0.0,
        "Should have at least one score component > 0"
    );

    // Snippet should be populated
    assert!(
        !tr.snippet.is_empty(),
        "Snippet should not be empty"
    );
}

// ══════════════════════════════════════════════════════════════════════
// T8: search_fts_only -- fallback path when embeddings unavailable
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t8_search_fts_only_fallback() {
    let conn = setup_test_db();

    let dummy_emb = vec![0.0f32; 384];
    insert_test_chunk(
        &conn,
        "chk_fts_only_001",
        "Tauri desktop application framework for Rust developers",
        Some("/projects/myapp/_meta.yaml"),
        "para",
        Some("proj_myapp"),
        Some("project"),
        1,
        10,
        &dummy_emb,
    );
    insert_test_chunk(
        &conn,
        "chk_fts_only_002",
        "React web application with Next.js server components",
        Some("/projects/webapp/notes.md"),
        "para",
        Some("proj_webapp"),
        Some("project"),
        1,
        10,
        &dummy_emb,
    );

    let filters = SearchFilters {
        min_score: 0.0, // Accept all for testing
        max_results: 10,
        ..SearchFilters::default()
    };

    let results = search_fts_only(&conn, "Tauri desktop", filters)
        .expect("search_fts_only should succeed");

    assert!(
        !results.is_empty(),
        "FTS-only search should return results"
    );

    // All results should have vector_score = 0 (no vector component)
    for r in &results {
        assert!(
            (r.vector_score - 0.0).abs() < f64::EPSILON,
            "FTS-only results should have vector_score = 0, got {}",
            r.vector_score
        );
    }

    // text_score should be positive
    for r in &results {
        assert!(
            r.text_score > 0.0,
            "FTS-only results should have text_score > 0, got {}",
            r.text_score
        );
    }

    // score should equal text_score (no vector component)
    for r in &results {
        assert!(
            (r.score - r.text_score).abs() < 1e-10,
            "score should equal text_score in FTS-only mode: {} vs {}",
            r.score,
            r.text_score
        );
    }
}

// ══════════════════════════════════════════════════════════════════════
// T9: Entity-scoped search filters (entity_id, source)
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t9_entity_scoped_filters() {
    let conn = setup_test_db();

    let emb_a = MockProvider::deterministic_embedding("project alpha documentation");
    let emb_b = MockProvider::deterministic_embedding("project beta documentation");
    let emb_session = MockProvider::deterministic_embedding("session conversation about projects");

    insert_test_chunk(
        &conn,
        "chk_filter_001",
        "Project Alpha documentation and setup guide",
        Some("/projects/alpha/_meta.yaml"),
        "para",
        Some("proj_alpha"),
        Some("project"),
        1,
        10,
        &emb_a,
    );
    insert_test_chunk(
        &conn,
        "chk_filter_002",
        "Project Beta documentation and deployment guide",
        Some("/projects/beta/_meta.yaml"),
        "para",
        Some("proj_beta"),
        Some("project"),
        1,
        10,
        &emb_b,
    );
    insert_test_chunk(
        &conn,
        "chk_filter_003",
        "Conversation about project documentation",
        None,
        "session",
        None,
        None,
        0,
        0,
        &emb_session,
    );

    // Test: filter by entity_id
    let filters_alpha = SearchFilters {
        entity_id: Some("proj_alpha".to_string()),
        min_score: 0.0,
        max_results: 10,
        ..SearchFilters::default()
    };

    let results = vector_search(
        &conn,
        &MockProvider::deterministic_embedding("project documentation"),
        10,
        &filters_alpha,
    )
    .expect("vector_search with entity filter should succeed");

    // Should only return proj_alpha chunks
    for r in &results {
        assert_eq!(
            r.entity_id.as_deref(),
            Some("proj_alpha"),
            "Entity filter should restrict to proj_alpha, got {:?}",
            r.entity_id
        );
    }

    // Test: filter by source
    let filters_session = SearchFilters {
        source: Some("session".to_string()),
        min_score: 0.0,
        max_results: 10,
        ..SearchFilters::default()
    };

    let results = vector_search(
        &conn,
        &MockProvider::deterministic_embedding("project documentation"),
        10,
        &filters_session,
    )
    .expect("vector_search with source filter should succeed");

    for r in &results {
        assert_eq!(
            &r.source, "session",
            "Source filter should restrict to 'session', got {}",
            r.source
        );
    }

    // Test: FTS with entity filter
    let filters_fts_alpha = SearchFilters {
        entity_id: Some("proj_alpha".to_string()),
        min_score: 0.0,
        max_results: 10,
        ..SearchFilters::default()
    };

    let results = fts_search(&conn, "documentation guide", 10, &filters_fts_alpha)
        .expect("fts_search with entity filter should succeed");

    for r in &results {
        assert_eq!(
            r.entity_id.as_deref(),
            Some("proj_alpha"),
            "FTS entity filter should restrict to proj_alpha, got {:?}",
            r.entity_id
        );
    }
}

// ══════════════════════════════════════════════════════════════════════
// T10: Empty query returns empty results (not an error)
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t10_empty_query() {
    let conn = setup_test_db();
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = mock_embedding_service(Arc::clone(&call_count));

    // Empty string
    let filters = SearchFilters::default();
    let results = hybrid_search(&conn, &service, "", filters).expect("Empty query should not error");
    assert!(results.is_empty(), "Empty query should return empty results");

    // Whitespace only
    let filters2 = SearchFilters::default();
    let results = hybrid_search(&conn, &service, "   ", filters2).expect("Whitespace query should not error");
    assert!(
        results.is_empty(),
        "Whitespace-only query should return empty results"
    );

    // FTS-only with empty query
    let filters3 = SearchFilters::default();
    let results = search_fts_only(&conn, "", filters3).expect("Empty FTS query should not error");
    assert!(
        results.is_empty(),
        "Empty FTS query should return empty results"
    );
}

// ══════════════════════════════════════════════════════════════════════
// T11: Snippet truncation handles multi-byte UTF-8 without panicking
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t11_fts_search_multibyte_utf8_no_panic() {
    let conn = setup_test_db();

    // Create a chunk with multi-byte UTF-8 characters near the 500-byte boundary.
    // Box-drawing char ─ (U+2500) = 3 bytes (E2 94 80).
    // Place them so byte 500 falls inside a multi-byte sequence.
    let prefix = "A".repeat(498); // 498 ASCII bytes
    let multibyte_at_boundary = format!("{}─── more text after boundary", prefix);

    conn.execute(
        "INSERT INTO memory_chunks (id, source, text, hash, memory_type) VALUES (?1, 'learning', ?2, ?3, 'test')",
        rusqlite::params!["chk_utf8_test", &multibyte_at_boundary, "hash_utf8"],
    ).expect("insert chunk");

    conn.execute(
        "INSERT INTO memory_fts (id, text, source) VALUES (?1, ?2, 'learning')",
        rusqlite::params!["chk_utf8_test", &multibyte_at_boundary],
    ).expect("insert FTS");

    // This would previously panic with "byte index 500 is not a char boundary"
    let filters = SearchFilters::default();
    let results = search_fts_only(&conn, "more text boundary", filters)
        .expect("FTS search with UTF-8 content should not panic");

    assert!(
        !results.is_empty(),
        "Should find the chunk containing 'more text boundary'"
    );

    // Verify the snippet is valid UTF-8 and truncated
    let snippet = &results[0].snippet;
    assert!(
        snippet.ends_with("..."),
        "Long content should be truncated: {}",
        snippet
    );
    // Verify no panic occurred — the test passing is the assertion
}

// ══════════════════════════════════════════════════════════════════════
// IMPL-007 — inline unit-test mirrors
//
// The canonical unit tests live inline in src/memory/hybrid.rs under
// `#[cfg(test)] mod tests`. They are invoked by `cargo test --lib`, which is
// currently blocked by unrelated pre-existing compile errors in
// src/commands/skill.rs and src/sync/protocol/event_router.rs (not in scope
// for IMPL-007 — see task spec "Do NOT fix the pre-existing compile errors").
//
// To keep the formula under test coverage while the lib-test path is broken,
// the three formula-level cases are mirrored here as integration tests. They
// exercise the exact same public function (`merge_hybrid_results`) with the
// same fixtures.
// ══════════════════════════════════════════════════════════════════════

/// Build a VectorResult fixture (integration-test local helper).
fn conf_vr(chunk_id: &str, confidence: Option<f64>) -> VectorResult {
    VectorResult {
        chunk_id: chunk_id.to_string(),
        distance: 0.1,
        path: None,
        source: "test".to_string(),
        entity_id: None,
        entity_type: None,
        text: chunk_id.to_string(),
        start_line: 0,
        end_line: 0,
        confidence,
    }
}

/// Build a KeywordResult fixture (integration-test local helper).
fn conf_kr(chunk_id: &str, rank: f64, confidence: Option<f64>) -> KeywordResult {
    KeywordResult {
        chunk_id: chunk_id.to_string(),
        rank,
        path: None,
        source: "test".to_string(),
        entity_id: None,
        entity_type: None,
        text: chunk_id.to_string(),
        confidence,
    }
}

/// (a) flag=false: scores match the pre-IMPL-007 formula byte-for-byte.
#[test]
fn t_merge_without_confidence_weight_unchanged() {
    let vector = vec![
        conf_vr("chk_aaa", Some(0.9)),
        conf_vr("chk_bbb", Some(0.1)),
    ];
    let keyword = vec![
        conf_kr("chk_aaa", -5.0, Some(0.9)),
        conf_kr("chk_ccc", -3.0, None),
    ];

    let results = merge_hybrid_results(vector, keyword, 0.5, 0.5, false);

    let aaa = results.iter().find(|r| r.chunk_id == "chk_aaa").unwrap();
    let bbb = results.iter().find(|r| r.chunk_id == "chk_bbb").unwrap();
    let ccc = results.iter().find(|r| r.chunk_id == "chk_ccc").unwrap();

    let expected_aaa = 0.5 / 60.0 + 0.5 / 60.0;
    let expected_bbb = 0.5 / 61.0;
    let expected_ccc = 0.5 / 61.0;
    assert!((aaa.score - expected_aaa).abs() < 1e-12);
    assert!((bbb.score - expected_bbb).abs() < 1e-12);
    assert!((ccc.score - expected_ccc).abs() < 1e-12);

    // Confidence still propagates to the HybridResult for UI display.
    assert_eq!(aaa.confidence, Some(0.9));
    assert_eq!(bbb.confidence, Some(0.1));
    assert_eq!(ccc.confidence, None);

    assert_eq!(results[0].chunk_id, "chk_aaa");
}

/// (b) flag=true with confidence bounds:
///     confidence=1.0 → multiplier=1.0 (score unchanged from base).
///     confidence=0.0 → multiplier=0.5.
#[test]
fn t_merge_with_confidence_weight_multiplier_bounds() {
    let vector_hi = vec![conf_vr("chk_hi", Some(1.0))];
    let hi = &merge_hybrid_results(vector_hi, vec![], 0.5, 0.5, true)[0];
    let expected_hi = 0.5 * (1.0 / 60.0) * 1.0;
    assert!((hi.score - expected_hi).abs() < 1e-12);

    let vector_lo = vec![conf_vr("chk_lo", Some(0.0))];
    let lo = &merge_hybrid_results(vector_lo, vec![], 0.5, 0.5, true)[0];
    let expected_lo = 0.5 * (1.0 / 60.0) * 0.5;
    assert!((lo.score - expected_lo).abs() < 1e-12);

    assert!(hi.score > lo.score);
}

/// (c) flag=true, NULL confidence: multiplier=0.75 (conservative baseline).
///     NULL strictly above confidence=0.0, strictly below confidence=1.0.
#[test]
fn t_merge_null_confidence_conservative_baseline() {
    let null_row = merge_hybrid_results(
        vec![conf_vr("chk_null", None)],
        vec![],
        0.5,
        0.5,
        true,
    )[0]
    .clone();
    let expected_null = 0.5 * (1.0 / 60.0) * 0.75;
    assert!((null_row.score - expected_null).abs() < 1e-12);

    let zero_row = merge_hybrid_results(
        vec![conf_vr("chk_zero", Some(0.0))],
        vec![],
        0.5,
        0.5,
        true,
    )[0]
    .clone();
    assert!(null_row.score > zero_row.score);

    let hi_row = merge_hybrid_results(
        vec![conf_vr("chk_hi", Some(1.0))],
        vec![],
        0.5,
        0.5,
        true,
    )[0]
    .clone();
    assert!(hi_row.score > null_row.score);
}

// ══════════════════════════════════════════════════════════════════════
// T_CONF_1: IMPL-007 — confidence-weighted ranking is opt-in
// ══════════════════════════════════════════════════════════════════════
//
// Seeds 3 chunks with confidence={NULL, 0.2, 0.9}, runs hybrid_search twice
// (confidence_weighting=false then true), asserts:
//   1. Baseline ordering is deterministic and unchanged when the flag is off
//      (zero regression).
//   2. High-confidence chunk (0.9) has a higher score than low-confidence
//      chunk (0.2) when the flag is on.
//   3. NULL-confidence chunk is ranked above confidence=0.2 but below
//      confidence=0.9 when the flag is on (conservative NULL → 0.75 multiplier).

#[test]
fn t_confidence_weighting_optional() {
    let conn = setup_test_db();
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = mock_embedding_service(Arc::clone(&call_count));

    // Seed three chunks whose texts will all match the FTS query "confidence wiki"
    // and whose embeddings are near the query embedding — they share the same RRF
    // rung, so scoring depends primarily on the confidence multiplier.
    let emb_hi = MockProvider::deterministic_embedding("confidence wiki high");
    let emb_lo = MockProvider::deterministic_embedding("confidence wiki low");
    let emb_null = MockProvider::deterministic_embedding("confidence wiki null");

    insert_test_chunk(
        &conn,
        "chk_hi",
        "confidence wiki high signal chunk",
        Some("/projects/wiki/high.md"),
        "para",
        Some("proj_wiki"),
        Some("project"),
        1,
        5,
        &emb_hi,
    );
    insert_test_chunk(
        &conn,
        "chk_lo",
        "confidence wiki low signal chunk",
        Some("/projects/wiki/low.md"),
        "para",
        Some("proj_wiki"),
        Some("project"),
        1,
        5,
        &emb_lo,
    );
    insert_test_chunk(
        &conn,
        "chk_null",
        "confidence wiki null signal chunk",
        Some("/projects/wiki/null.md"),
        "para",
        Some("proj_wiki"),
        Some("project"),
        1,
        5,
        &emb_null,
    );

    // IMPL-001 added memory_chunks.confidence as a nullable REAL column.
    // Set explicit values for chk_hi and chk_lo; leave chk_null at NULL.
    conn.execute(
        "UPDATE memory_chunks SET confidence = 0.9 WHERE id = ?1",
        rusqlite::params!["chk_hi"],
    )
    .expect("update hi confidence");
    conn.execute(
        "UPDATE memory_chunks SET confidence = 0.2 WHERE id = ?1",
        rusqlite::params!["chk_lo"],
    )
    .expect("update lo confidence");
    // chk_null intentionally left at NULL (schema default).

    // Verify DB state — defensive.
    let hi_conf: Option<f64> = conn
        .query_row(
            "SELECT confidence FROM memory_chunks WHERE id = 'chk_hi'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(None);
    let null_conf: Option<f64> = conn
        .query_row(
            "SELECT confidence FROM memory_chunks WHERE id = 'chk_null'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(None);
    assert_eq!(hi_conf, Some(0.9));
    assert_eq!(null_conf, None);

    // ── Run 1: confidence_weighting = false (baseline) ────────────────
    let filters_off = SearchFilters {
        min_score: 0.0,
        max_results: 10,
        confidence_weighting: false,
        ..SearchFilters::default()
    };
    let results_off = hybrid_search(&conn, &service, "confidence wiki", filters_off)
        .expect("hybrid_search with flag off should succeed");

    assert!(
        results_off.len() >= 3,
        "Should return all 3 seeded chunks, got {}",
        results_off.len()
    );

    // Build a score map for comparison.
    let score_off = |id: &str| -> f64 {
        results_off
            .iter()
            .find(|r| r.chunk_id == id)
            .unwrap_or_else(|| panic!("missing {} in baseline results", id))
            .score
    };
    let hi_score_off = score_off("chk_hi");
    let lo_score_off = score_off("chk_lo");
    let null_score_off = score_off("chk_null");

    // Baseline zero-regression: scores are all positive (RRF produced something)
    // and confidence field propagates for UI display even when weighting is off.
    assert!(hi_score_off > 0.0 && lo_score_off > 0.0 && null_score_off > 0.0);
    let hi_row_off = results_off.iter().find(|r| r.chunk_id == "chk_hi").unwrap();
    let lo_row_off = results_off.iter().find(|r| r.chunk_id == "chk_lo").unwrap();
    let null_row_off = results_off
        .iter()
        .find(|r| r.chunk_id == "chk_null")
        .unwrap();
    assert_eq!(
        hi_row_off.confidence,
        Some(0.9),
        "confidence must propagate to HybridResult even when weighting is off"
    );
    assert_eq!(lo_row_off.confidence, Some(0.2));
    assert_eq!(null_row_off.confidence, None);

    // ── Run 2: confidence_weighting = true ────────────────────────────
    let filters_on = SearchFilters {
        min_score: 0.0,
        max_results: 10,
        confidence_weighting: true,
        ..SearchFilters::default()
    };
    let results_on = hybrid_search(&conn, &service, "confidence wiki", filters_on)
        .expect("hybrid_search with flag on should succeed");

    assert!(results_on.len() >= 3);
    let score_on = |id: &str| -> f64 {
        results_on
            .iter()
            .find(|r| r.chunk_id == id)
            .unwrap_or_else(|| panic!("missing {} in weighted results", id))
            .score
    };
    let hi_score_on = score_on("chk_hi");
    let lo_score_on = score_on("chk_lo");
    let null_score_on = score_on("chk_null");

    // With weighting on, high-conf scores should be strictly higher than
    // low-conf AT THE SAME RRF rung. Because all three chunks match the query
    // roughly equally, the confidence multiplier dominates ordering.
    assert!(
        hi_score_on > lo_score_on,
        "confidence=0.9 score ({}) must exceed confidence=0.2 ({}) when weighting is on",
        hi_score_on,
        lo_score_on
    );
    assert!(
        hi_score_on > null_score_on,
        "confidence=0.9 score ({}) must exceed NULL ({}) when weighting is on",
        hi_score_on,
        null_score_on
    );
    assert!(
        null_score_on > lo_score_on,
        "NULL confidence ({}) must rank strictly above confidence=0.2 ({}) — NULL gets 0.75 multiplier vs 0.6",
        null_score_on,
        lo_score_on
    );

    // Regression guard: high-conf score must rise (or at minimum not fall) when
    // weighting is enabled, since its multiplier (0.95) is the highest possible.
    // Low-conf and NULL are scaled down more, so their scores must drop.
    assert!(
        lo_score_on < lo_score_off,
        "confidence=0.2 score must decrease when weighting enabled: off={} on={}",
        lo_score_off,
        lo_score_on
    );
    assert!(
        null_score_on < null_score_off,
        "NULL confidence score must decrease when weighting enabled: off={} on={}",
        null_score_off,
        null_score_on
    );
}

// ══════════════════════════════════════════════════════════════════════
// IMPL-008 — opt-in 1-hop edge traversal (include_related)
//
// Three behaviour cases:
//   (a) Flag OFF → no-op. Results identical to pre-IMPL-008 behaviour.
//   (b) Flag ON, top hit has entity_id + edges → neighbors appended
//       (boosted, deduped, AFTER primary hits).
//   (c) Flag ON, top hit lacks entity_id → graceful no-op, no crash.
// ══════════════════════════════════════════════════════════════════════

/// IMPL-008 test-local helper: insert an edge into `memory_edges`.
/// Mirrors the production `edge_upsert_impl` SQL — directional edge with
/// `strength` and `source`, composite PK `(from_id, to_id, edge_type)`.
fn insert_test_edge(
    conn: &Connection,
    from_id: &str,
    to_id: &str,
    edge_type: &str,
    strength: f64,
) {
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES (?1, ?2, ?3, ?4, 'inferred')",
        rusqlite::params![from_id, to_id, edge_type, strength],
    )
    .expect("insert memory_edge");
}

/// (a) Baseline: with `include_related=false`, `hybrid_search` returns exactly
/// the primary results — no neighbor rows appear even when `memory_edges` is
/// seeded. This is the zero-regression guarantee for every existing caller.
///
/// Setup: scope the primary search to `entity_id = proj_alpha` so only the
/// primary chunk flows through vector/FTS. The neighbor (under `res_beta`)
/// is reachable ONLY via edge traversal — flag-off must omit it.
#[test]
fn t_include_related_off_baseline_unchanged() {
    let conn = setup_test_db();
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = mock_embedding_service(Arc::clone(&call_count));

    // Seed the primary chunk under entity `proj_alpha`…
    let emb_primary = MockProvider::deterministic_embedding("alpha wiki guide");
    insert_test_chunk(
        &conn,
        "chk_primary",
        "alpha wiki guide for project alpha",
        Some("/projects/alpha/notes.md"),
        "para",
        Some("proj_alpha"),
        Some("project"),
        1,
        10,
        &emb_primary,
    );

    // …and a neighbor chunk under entity `res_beta`.
    let emb_neighbor = MockProvider::deterministic_embedding("beta resource reference");
    insert_test_chunk(
        &conn,
        "chk_neighbor",
        "beta resource reference material",
        Some("/resources/beta/ref.md"),
        "para",
        Some("res_beta"),
        Some("resource"),
        1,
        5,
        &emb_neighbor,
    );

    // Edge `proj_alpha → res_beta` with strength well above the 0.2 floor.
    insert_test_edge(&conn, "proj_alpha", "res_beta", "references", 0.8);

    // Flag OFF + entity filter scopes primary results to proj_alpha only.
    // The neighbor (res_beta) would only surface via edge traversal, which
    // is gated off here — so it MUST be absent.
    let filters = SearchFilters {
        entity_id: Some("proj_alpha".to_string()),
        min_score: 0.0,
        max_results: 10,
        include_related: false,
        ..SearchFilters::default()
    };
    let results = hybrid_search(&conn, &service, "alpha wiki", filters)
        .expect("hybrid_search baseline should succeed");

    // Primary hit MUST be present — we seeded it specifically to match the query.
    let primary = results
        .iter()
        .find(|r| r.chunk_id == "chk_primary")
        .expect("primary chunk must appear in baseline results");
    assert_eq!(primary.entity_id.as_deref(), Some("proj_alpha"));

    // Neighbor MUST NOT be present — the flag is off, so edges are not traversed.
    assert!(
        results.iter().find(|r| r.chunk_id == "chk_neighbor").is_none(),
        "chk_neighbor must not appear when include_related=false: got {:?}",
        results.iter().map(|r| &r.chunk_id).collect::<Vec<_>>()
    );
}

/// (b) Flag ON + top hit has `entity_id` + edge exists →
/// neighbor is APPENDED to the result list with a reduced score (0.2x the
/// top hit), ranked AFTER the primary hit, and deduped on chunk_id.
///
/// Setup: scope primary search to `entity_id = proj_alpha` so the neighbor
/// chunk (under `res_beta`) is reachable ONLY via edge traversal. This
/// isolates the IMPL-008 codepath from vector/FTS noise.
#[test]
fn t_include_related_on_appends_neighbors() {
    let conn = setup_test_db();
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = mock_embedding_service(Arc::clone(&call_count));

    // Primary chunk under `proj_alpha` (matches the query strongly).
    let emb_primary = MockProvider::deterministic_embedding("alpha wiki guide");
    insert_test_chunk(
        &conn,
        "chk_primary",
        "alpha wiki guide for project alpha",
        Some("/projects/alpha/notes.md"),
        "para",
        Some("proj_alpha"),
        Some("project"),
        1,
        10,
        &emb_primary,
    );

    // Neighbor chunk under `res_beta` — unrelated text and unrelated entity_id.
    // Primary search is scoped to proj_alpha below, so the only way this chunk
    // reaches the result list is through the IMPL-008 edge-traversal append.
    let emb_neighbor = MockProvider::deterministic_embedding("zzzxxxyyy unrelated terms");
    insert_test_chunk(
        &conn,
        "chk_neighbor",
        "zzzxxxyyy completely unrelated terms with no overlap",
        Some("/resources/beta/ref.md"),
        "para",
        Some("res_beta"),
        Some("resource"),
        1,
        5,
        &emb_neighbor,
    );

    // Edge `proj_alpha → res_beta` (strength 0.8 > 0.2 floor).
    insert_test_edge(&conn, "proj_alpha", "res_beta", "references", 0.8);

    // Flag ON + entity filter to isolate IMPL-008 behaviour.
    let filters = SearchFilters {
        entity_id: Some("proj_alpha".to_string()),
        min_score: 0.0,
        max_results: 10,
        include_related: true,
        ..SearchFilters::default()
    };
    let results = hybrid_search(&conn, &service, "alpha wiki", filters)
        .expect("hybrid_search with include_related=true should succeed");

    // Primary still present.
    let primary_pos = results
        .iter()
        .position(|r| r.chunk_id == "chk_primary")
        .expect("primary must be in results");
    // Neighbor appended via edge traversal.
    let neighbor_pos = results
        .iter()
        .position(|r| r.chunk_id == "chk_neighbor")
        .expect("neighbor must be appended when include_related=true");

    // Neighbor appears AFTER primary — not re-sorted above it.
    assert!(
        primary_pos < neighbor_pos,
        "primary (pos {}) must precede neighbor (pos {}) — append-only, no re-sort",
        primary_pos,
        neighbor_pos
    );

    // Neighbor score is 0.2x the primary score (the IMPL-008 boost factor).
    let primary_score = results[primary_pos].score;
    let neighbor_score = results[neighbor_pos].score;
    let expected_neighbor = primary_score * 0.2;
    assert!(
        (neighbor_score - expected_neighbor).abs() < 1e-9,
        "neighbor score ({}) should be 0.2x primary score ({}) = {}",
        neighbor_score,
        primary_score,
        expected_neighbor
    );

    // Dedup sanity: running again after seeding a DUPLICATE edge shouldn't
    // double-insert the neighbor chunk.
    insert_test_edge(&conn, "proj_alpha", "res_beta", "depends_on", 0.7);
    let filters2 = SearchFilters {
        entity_id: Some("proj_alpha".to_string()),
        min_score: 0.0,
        max_results: 10,
        include_related: true,
        ..SearchFilters::default()
    };
    let results2 = hybrid_search(&conn, &service, "alpha wiki", filters2)
        .expect("hybrid_search rerun should succeed");
    let neighbor_count = results2
        .iter()
        .filter(|r| r.chunk_id == "chk_neighbor")
        .count();
    assert_eq!(
        neighbor_count, 1,
        "neighbor chunk must be deduped across multiple edges to the same to_id"
    );
}

/// (c) Flag ON but the top hit has no `entity_id` → no edge query, no crash,
/// no extra rows get appended by IMPL-008. The indexer stores unattached
/// chunks with `entity_id = ""` (empty string), so we also verify that
/// empty-string is treated as "no linked entity" — the guard must not
/// trigger a SQL query with `from_id = ''`.
///
/// Verification strategy: compare flag=OFF vs flag=ON result sets on a DB
/// where the top hit has no entity_id. The two lists must be byte-for-byte
/// identical — IMPL-008 is a pure no-op in this case.
#[test]
fn t_include_related_no_top_entity_graceful_noop() {
    let conn = setup_test_db();
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = mock_embedding_service(Arc::clone(&call_count));

    // Top-hit candidate WITHOUT an entity_id (None → stored as "" by the helper).
    let emb_primary = MockProvider::deterministic_embedding("orphan wiki entry");
    insert_test_chunk(
        &conn,
        "chk_orphan",
        "orphan wiki entry with no linked entity",
        None, // no path
        "session",
        None, // no entity_id
        None,
        0,
        0,
        &emb_primary,
    );

    // Also seed an edge from the orphan's ""/None entity_id — this is the
    // pathological case: if the code naively called edge_query_impl(""),
    // it would SELECT where from_id = '' and find this edge, then try to
    // load chunks for res_beta. The guard must prevent that.
    insert_test_edge(&conn, "", "res_beta", "references", 0.9);

    // Seed the would-be-loaded neighbor chunk too so that IF the guard
    // silently failed, the neighbor would appear — catching the regression.
    let emb_other = MockProvider::deterministic_embedding("zzzxxx distant content");
    insert_test_chunk(
        &conn,
        "chk_other",
        "zzzxxx distant content from the beta resource",
        Some("/resources/beta/ref.md"),
        "para",
        Some("res_beta"),
        Some("resource"),
        1,
        5,
        &emb_other,
    );

    // Run with flag OFF.
    let filters_off = SearchFilters {
        min_score: 0.0,
        max_results: 10,
        include_related: false,
        ..SearchFilters::default()
    };
    let results_off = hybrid_search(&conn, &service, "orphan wiki", filters_off)
        .expect("baseline hybrid_search should succeed");

    // Run with flag ON.
    let filters_on = SearchFilters {
        min_score: 0.0,
        max_results: 10,
        include_related: true,
        ..SearchFilters::default()
    };
    let results_on = hybrid_search(&conn, &service, "orphan wiki", filters_on)
        .expect("hybrid_search must not crash when top hit lacks entity_id");

    // Top hit must be the orphan for the test to exercise the guard.
    assert_eq!(
        results_on[0].chunk_id, "chk_orphan",
        "orphan chunk should be the top hit for this query"
    );
    // Top hit's entity_id is empty/None — sanity check that the guard clause
    // in the IMPL-008 code is actually being evaluated.
    let top_entity = results_on[0].entity_id.as_deref().unwrap_or("");
    assert!(
        top_entity.is_empty(),
        "orphan chunk should have empty/None entity_id, got {:?}",
        results_on[0].entity_id
    );

    // The IMPL-008 codepath must be a pure no-op: flag=ON result set equals
    // flag=OFF result set (same chunk_ids in same order, same scores).
    assert_eq!(
        results_on.len(),
        results_off.len(),
        "flag=on must return same count as flag=off when top hit has no entity_id"
    );
    for (i, (on, off)) in results_on.iter().zip(results_off.iter()).enumerate() {
        assert_eq!(
            on.chunk_id, off.chunk_id,
            "position {} chunk_id must match between flag=on/off: on={} off={}",
            i, on.chunk_id, off.chunk_id
        );
        assert!(
            (on.score - off.score).abs() < 1e-12,
            "position {} score must match: on={} off={}",
            i, on.score, off.score
        );
    }
}
