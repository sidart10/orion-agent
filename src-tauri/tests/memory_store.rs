//! Integration tests for Memory Store Commands (Epic 6, Phase 4)
//!
//! Standalone test binary pattern (same as Phase 0-3).
//! Run: cargo test --test memory_store

use orion_butler_lib::memory::embeddings::{
    EmbeddingError, EmbeddingProvider, EmbeddingService, hash_text,
};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};

use rusqlite::Connection;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

// -- Helpers (same pattern as memory_indexer.rs) -----------------------------

fn init_sqlite_vec() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        register_sqlite_vec();
    });
}

fn setup_test_db() -> Connection {
    init_sqlite_vec();
    let conn = Connection::open_in_memory().expect("Failed to open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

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

    ensure_memory_tables(&conn).expect("ensure_memory_tables failed");
    conn
}

struct MockProvider {
    call_count: Arc<AtomicUsize>,
}

impl MockProvider {
    fn new(call_count: Arc<AtomicUsize>) -> Self {
        Self { call_count }
    }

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

fn mock_embedding_service(
    conn: Arc<Mutex<Connection>>,
    call_count: Arc<AtomicUsize>,
) -> EmbeddingService {
    let providers: Vec<Box<dyn EmbeddingProvider>> =
        vec![Box::new(MockProvider::new(call_count))];
    EmbeddingService::with_providers(providers, conn)
}

fn count_rows(conn: &Connection, table: &str) -> i64 {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {}", table),
        [],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

// ============================================================================
// T1: memory_store Creates a Learning Chunk in All 3 Tables
// ============================================================================

#[test]
fn t1_memory_store_creates_learning_chunk() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(
        Arc::clone(&conn),
        Arc::clone(&call_count),
    ));

    use orion_butler_lib::memory::store::memory_store_impl;

    let result = memory_store_impl(
        &conn,
        &service,
        "User prefers dark mode and minimal notifications",
        "USER_PREFERENCE",
        Some("ui,notifications"),
        None, // entity_id
        None, // entity_type
    )
    .expect("memory_store should succeed");

    assert!(
        !result.chunk_id.is_empty(),
        "Should return a chunk_id"
    );
    assert!(
        result.chunk_id.starts_with("chk_"),
        "Chunk ID should have chk_ prefix"
    );

    let db = conn.lock().unwrap();

    // Verify memory_chunks
    let (source, memory_type, text, tags): (String, Option<String>, String, Option<String>) = db
        .query_row(
            "SELECT source, memory_type, text, tags FROM memory_chunks WHERE id = ?1",
            [&result.chunk_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .expect("Chunk should exist in memory_chunks");

    assert_eq!(source, "learning", "Source should be 'learning'");
    assert_eq!(memory_type.as_deref(), Some("USER_PREFERENCE"));
    assert!(
        text.contains("dark mode"),
        "Text should contain the stored content"
    );
    assert!(
        tags.as_ref().map_or(false, |t| t.contains("ui")),
        "Tags should be stored"
    );

    // Verify memory_vec has embedding
    let vec_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_vec WHERE id = ?1",
            [&result.chunk_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        vec_count, 1,
        "memory_vec should have embedding for stored learning"
    );

    // Verify memory_fts has text entry
    let fts_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH '\"dark mode\"'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        fts_count > 0,
        "FTS should find 'dark mode' in stored learning"
    );

    // Verify embedding was called
    assert!(
        call_count.load(Ordering::SeqCst) > 0,
        "Embedding should be generated"
    );

    eprintln!(
        "[T1] memory_store: chunk_id={}, source=learning, type=USER_PREFERENCE, embed_calls={}",
        result.chunk_id,
        call_count.load(Ordering::SeqCst)
    );
}

// ============================================================================
// T2: memory_store With Entity Linkage
// ============================================================================

#[test]
fn t2_memory_store_with_entity_linkage() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(
        Arc::clone(&conn),
        Arc::clone(&call_count),
    ));

    use orion_butler_lib::memory::store::memory_store_impl;

    let result = memory_store_impl(
        &conn,
        &service,
        "The Orion Butler project uses Tauri 2.0 with Next.js SSG",
        "PROJECT_INSIGHT",
        Some("tauri,nextjs"),
        Some("proj_orion"),
        Some("project"),
    )
    .expect("memory_store should succeed");

    let db = conn.lock().unwrap();

    let (entity_id, entity_type): (Option<String>, Option<String>) = db
        .query_row(
            "SELECT entity_id, entity_type FROM memory_chunks WHERE id = ?1",
            [&result.chunk_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("Chunk should exist");

    assert_eq!(entity_id.as_deref(), Some("proj_orion"));
    assert_eq!(entity_type.as_deref(), Some("project"));

    // FTS entry should also have entity metadata
    let (fts_entity_id, fts_source): (String, String) = db
        .query_row(
            "SELECT entity_id, source FROM memory_fts WHERE id = ?1",
            [&result.chunk_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("FTS entry should exist");

    assert_eq!(fts_entity_id, "proj_orion");
    assert_eq!(fts_source, "learning");

    eprintln!(
        "[T2] Entity linkage: chunk={}, entity=proj_orion/project",
        result.chunk_id
    );
}

// ============================================================================
// T3: memory_get_by_type Returns Typed Learnings
// ============================================================================

#[test]
fn t3_memory_get_by_type_filters_correctly() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(
        Arc::clone(&conn),
        Arc::clone(&call_count),
    ));

    use orion_butler_lib::memory::store::{memory_get_by_type_impl, memory_store_impl};

    // Store 3 learnings with different types
    memory_store_impl(
        &conn,
        &service,
        "Likes dark mode",
        "USER_PREFERENCE",
        None,
        None,
        None,
    )
    .unwrap();
    memory_store_impl(
        &conn,
        &service,
        "Mom's birthday is March 15",
        "CONTACT_CONTEXT",
        None,
        None,
        None,
    )
    .unwrap();
    memory_store_impl(
        &conn,
        &service,
        "Prefers TypeScript over JavaScript",
        "USER_PREFERENCE",
        None,
        None,
        None,
    )
    .unwrap();

    // Query USER_PREFERENCE only
    let prefs = memory_get_by_type_impl(&conn, "USER_PREFERENCE", Some(10))
        .expect("get_by_type should succeed");

    assert_eq!(
        prefs.len(),
        2,
        "Should return 2 USER_PREFERENCE entries, got {}",
        prefs.len()
    );

    // Most recent first
    assert!(
        prefs[0].text.contains("TypeScript"),
        "First result should be most recent (TypeScript), got: {}",
        &prefs[0].text[..prefs[0].text.len().min(50)]
    );

    // All should have correct type
    for pref in &prefs {
        assert_eq!(pref.memory_type.as_deref(), Some("USER_PREFERENCE"));
        assert_eq!(pref.source, "learning");
    }

    // Query CONTACT_CONTEXT
    let contacts = memory_get_by_type_impl(&conn, "CONTACT_CONTEXT", Some(10)).unwrap();
    assert_eq!(contacts.len(), 1);
    assert!(contacts[0].text.contains("birthday"));

    // Query non-existent type
    let empty = memory_get_by_type_impl(&conn, "FAILED_APPROACH", Some(10)).unwrap();
    assert_eq!(empty.len(), 0, "Non-existent type should return empty");

    eprintln!(
        "[T3] get_by_type: prefs={}, contacts={}, empty={}",
        prefs.len(),
        contacts.len(),
        empty.len()
    );
}

// ============================================================================
// T4: memory_delete Removes From All 3 Tables
// ============================================================================

#[test]
fn t4_memory_delete_removes_from_all_tables() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(
        Arc::clone(&conn),
        Arc::clone(&call_count),
    ));

    use orion_butler_lib::memory::store::{memory_delete_impl, memory_store_impl};

    let result = memory_store_impl(
        &conn,
        &service,
        "Temporary note to be deleted",
        "PROJECT_INSIGHT",
        None,
        None,
        None,
    )
    .unwrap();

    let chunk_id = result.chunk_id.clone();

    // Verify it exists
    {
        let db = conn.lock().unwrap();
        assert_eq!(count_rows(&db, "memory_chunks"), 1);
    }

    // Delete it
    let deleted =
        memory_delete_impl(&conn, &chunk_id).expect("memory_delete should succeed");
    assert!(deleted, "Should return true when chunk existed");

    // Verify gone from all tables
    let db = conn.lock().unwrap();

    let chunk_exists: bool = db
        .query_row(
            "SELECT COUNT(*) > 0 FROM memory_chunks WHERE id = ?1",
            [&chunk_id],
            |row| row.get(0),
        )
        .unwrap_or(false);
    assert!(
        !chunk_exists,
        "Chunk should be deleted from memory_chunks"
    );

    let vec_exists: bool = db
        .query_row(
            "SELECT COUNT(*) > 0 FROM memory_vec WHERE id = ?1",
            [&chunk_id],
            |row| row.get(0),
        )
        .unwrap_or(false);
    assert!(
        !vec_exists,
        "Vector should be deleted from memory_vec"
    );

    // FTS: deleted chunk's text should not be findable
    let fts_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH '\"deleted\"'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        fts_count, 0,
        "FTS should not find deleted content"
    );

    // Delete non-existent ID should return false (not error)
    drop(db);
    let deleted_again = memory_delete_impl(&conn, "chk_nonexistent_0").unwrap();
    assert!(
        !deleted_again,
        "Deleting non-existent chunk should return false"
    );

    eprintln!(
        "[T4] memory_delete: chunk={} removed from all tables",
        chunk_id
    );
}

// ============================================================================
// T5: memory_store Is Searchable via hybrid_search
// ============================================================================

#[test]
fn t5_memory_store_searchable_via_hybrid_search() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(
        Arc::clone(&conn),
        Arc::clone(&call_count),
    ));

    use orion_butler_lib::memory::hybrid::SearchFilters;
    use orion_butler_lib::memory::search::{hybrid_search, search_fts_only};
    use orion_butler_lib::memory::store::memory_store_impl;

    // Store a distinctive learning
    memory_store_impl(
        &conn,
        &service,
        "The user always uses bun instead of npm for package management",
        "USER_PREFERENCE",
        Some("tools,package-manager"),
        None,
        None,
    )
    .unwrap();

    let db = conn.lock().unwrap();

    // Search via hybrid
    let filters = SearchFilters {
        min_score: 0.0, // Low threshold for test
        max_results: 10,
        ..Default::default()
    };
    let hybrid_results =
        hybrid_search(&db, &service, "bun package manager", filters)
            .expect("hybrid_search should succeed");

    assert!(
        !hybrid_results.is_empty(),
        "Hybrid search should find the stored learning"
    );
    assert!(
        hybrid_results[0].snippet.contains("bun"),
        "Top result should contain 'bun', got: {}",
        &hybrid_results[0].snippet[..hybrid_results[0].snippet.len().min(80)]
    );
    assert_eq!(
        hybrid_results[0].source, "learning",
        "Source should be 'learning'"
    );

    // Search via FTS-only (what the hook will use)
    let fts_filters = SearchFilters {
        min_score: 0.0,
        max_results: 10,
        ..Default::default()
    };
    let fts_results = search_fts_only(&db, "bun package", fts_filters)
        .expect("search_fts_only should succeed");

    assert!(
        !fts_results.is_empty(),
        "FTS-only search should also find the learning"
    );

    eprintln!(
        "[T5] Searchable: hybrid={} results (top score={:.3}), fts={} results",
        hybrid_results.len(),
        hybrid_results[0].score,
        fts_results.len()
    );
}
