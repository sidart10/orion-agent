//! Integration tests for Memory Indexing Pipeline (Epic 6, Phase 2)
//!
//! Standalone test binary pattern (same as Phase 0/Phase 1).
//! Avoids pre-existing compile errors in permission.rs.
//!
//! Run: cargo test --test memory_indexer

use orion_butler_lib::memory::chunker::{chunk_markdown, ChunkConfig, MemoryChunk};
use orion_butler_lib::memory::embeddings::{
    EmbeddingError, EmbeddingProvider, EmbeddingService, hash_text,
};
use orion_butler_lib::memory::embeddings_cloud::GeminiMultimodalProvider;
use orion_butler_lib::memory::indexer::{
    detect_doc_kind, detect_media_kind, DocKind, FtsOnlyIndexer, MediaKind, MemoryIndexer,
};
use orion_butler_lib::memory::session_indexer::{extract_message_text, SessionIndexer};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};

use rusqlite::Connection;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicUsize, Ordering};

// ── Helpers ──────────────────────────────────────────────────────────

/// Register sqlite-vec extension once.
fn init_sqlite_vec() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        register_sqlite_vec();
    });
}

/// Create an in-memory DB with ALL memory tables (Phase 0 schema).
/// Also creates a messages table (matching Drizzle schema) for session indexer tests.
fn setup_test_db() -> Connection {
    init_sqlite_vec();
    let conn = Connection::open_in_memory().expect("Failed to open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    // Pre-requisite: schema_migrations table (required by ensure_memory_tables)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

    // Pre-requisite: tool_permission_memory (required by DbState)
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

    // Create all 6 memory tables
    ensure_memory_tables(&conn).expect("ensure_memory_tables failed");

    // Create messages table (mirrors Drizzle schema for session indexer tests)
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL DEFAULT 'ad-hoc',
            title TEXT,
            project_id TEXT,
            sdk_session_id TEXT,
            message_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            tool_calls TEXT,
            tool_results TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            activity_stream TEXT,
            input_tokens INTEGER,
            output_tokens INTEGER,
            cache_creation_tokens INTEGER,
            cache_read_tokens INTEGER,
            cost_usd REAL,
            duration_ms INTEGER,
            stop_reason TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_messages_conversation
            ON messages(conversation_id);
        CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
            ON messages(conversation_id, created_at);
        "#,
    )
    .unwrap();

    conn
}

/// Mock provider that returns deterministic 384-dim vectors.
/// The vector is seeded from the input text hash, so same text => same vector.
/// Different text => different (but deterministic) vector.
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
    fn id(&self) -> &str { "mock" }
    fn model(&self) -> &str { "mock-384" }
    fn dims(&self) -> usize { 384 }

    fn embed_query(&self, text: &str) -> Result<Vec<f32>, EmbeddingError> {
        self.call_count.fetch_add(1, Ordering::SeqCst);
        Ok(Self::deterministic_embedding(text))
    }

    fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        self.call_count.fetch_add(1, Ordering::SeqCst);
        Ok(texts.iter().map(|t| Self::deterministic_embedding(t)).collect())
    }
}

/// Helper: create an EmbeddingService with MockProvider.
fn mock_embedding_service(
    conn: Arc<Mutex<Connection>>,
    call_count: Arc<AtomicUsize>,
) -> EmbeddingService {
    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![
        Box::new(MockProvider::new(call_count)),
    ];
    EmbeddingService::with_providers(providers, conn)
}

/// Helper: write a temp file and return its path.
fn write_temp_file(dir: &tempfile::TempDir, name: &str, content: &str) -> String {
    let path = dir.path().join(name);
    std::fs::write(&path, content).expect("Failed to write temp file");
    path.to_string_lossy().to_string()
}

/// Helper: count rows in a table.
fn count_rows(conn: &Connection, table: &str) -> i64 {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {}", table),
        [],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

/// Helper: count `memory_chunks` rows for a specific path.
fn chunks_for_path(conn: &Connection, path: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM memory_chunks WHERE path = ?1",
        [path],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

/// Helper: count `memory_files` rows for a specific path.
fn files_for_path(conn: &Connection, path: &str) -> i64 {
    conn.query_row(
        "SELECT COUNT(*) FROM memory_files WHERE path = ?1",
        [path],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

// ══════════════════════════════════════════════════════════════════════
// Group 1: Chunker (T1-T5) — Pure functions, no DB or embedding deps
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t1_chunk_markdown_basic_single_chunk() {
    let content = "# My Project\n\nThis is a short description.\n\nIt fits in one chunk easily.";

    let config = ChunkConfig::default(); // max_tokens: 512, overlap_tokens: 50
    let chunks = chunk_markdown(content, &config);

    assert_eq!(
        chunks.len(),
        1,
        "Short content should produce exactly 1 chunk, got {}",
        chunks.len()
    );

    let chunk = &chunks[0];

    // Verify line tracking
    assert_eq!(chunk.start_line, 1, "First chunk should start at line 1");
    assert!(
        chunk.end_line >= 5,
        "Chunk should cover all lines, got end_line={}",
        chunk.end_line
    );

    // Verify text contains all content
    assert!(
        chunk.text.contains("My Project"),
        "Chunk text should contain heading"
    );
    assert!(
        chunk.text.contains("short description"),
        "Chunk text should contain body"
    );
    assert!(
        chunk.text.contains("one chunk easily"),
        "Chunk text should contain last paragraph"
    );

    // Verify hash is non-empty SHA-256
    assert_eq!(
        chunk.hash.len(),
        64,
        "Hash should be 64-char hex SHA-256, got {} chars",
        chunk.hash.len()
    );

    // Verify hash matches content hash
    let expected_hash = hash_text(&chunk.text);
    assert_eq!(
        chunk.hash, expected_hash,
        "Chunk hash should match SHA-256 of chunk text"
    );

    eprintln!(
        "[T1] Single chunk: lines={}-{}, text_len={}, hash={}...",
        chunk.start_line,
        chunk.end_line,
        chunk.text.len(),
        &chunk.hash[..12]
    );
}

#[test]
fn t2_chunk_markdown_splits_long_content() {
    // Generate content that is ~3000 chars (~750 tokens at 4 chars/token)
    // With max_tokens=512 (2048 chars), this should produce 2 chunks
    let mut lines = Vec::new();
    lines.push("# Long Document".to_string());
    lines.push(String::new());
    for i in 0..60 {
        lines.push(format!(
            "This is paragraph {} with enough words to take up a reasonable amount of space in the document.",
            i
        ));
    }
    let content = lines.join("\n");

    assert!(
        content.len() > 2048,
        "Test content should exceed max_tokens*4 chars, got {} chars",
        content.len()
    );

    let config = ChunkConfig {
        max_tokens: 512,
        overlap_tokens: 50,
    };
    let chunks = chunk_markdown(&content, &config);

    assert!(
        chunks.len() >= 2,
        "Long content ({} chars) should produce >= 2 chunks, got {}",
        content.len(),
        chunks.len()
    );

    // Each chunk should be under max_tokens * 4 chars
    let max_chars = config.max_tokens * 4;
    for (i, chunk) in chunks.iter().enumerate() {
        assert!(
            chunk.text.len() <= max_chars + 200, // Allow some slack for line boundaries
            "Chunk {} text length {} exceeds max_chars {} (with 200 char slack)",
            i,
            chunk.text.len(),
            max_chars
        );

        // Each chunk should have a valid hash
        assert_eq!(
            chunk.hash.len(),
            64,
            "Chunk {} hash should be 64-char hex",
            i
        );
    }

    // Line ranges should be contiguous (with overlap)
    for i in 1..chunks.len() {
        assert!(
            chunks[i].start_line <= chunks[i - 1].end_line + 1,
            "Chunk {} start_line ({}) should be near chunk {} end_line ({})",
            i,
            chunks[i].start_line,
            i - 1,
            chunks[i - 1].end_line
        );
    }

    // Last chunk should cover the end of the document
    let total_lines = content.lines().count();
    assert_eq!(
        chunks.last().unwrap().end_line,
        total_lines,
        "Last chunk end_line should match total line count"
    );

    eprintln!(
        "[T2] Split into {} chunks from {} chars ({} lines). Sizes: {:?}",
        chunks.len(),
        content.len(),
        total_lines,
        chunks.iter().map(|c| c.text.len()).collect::<Vec<_>>()
    );
}

#[test]
fn t3_chunk_markdown_overlap_carry() {
    // Generate content long enough for 3+ chunks
    let mut lines = Vec::new();
    lines.push("# Overlap Test Document".to_string());
    for i in 0..100 {
        lines.push(format!(
            "Line {} contains unique identifier MARKER_{} for verification purposes.",
            i, i
        ));
    }
    let content = lines.join("\n");

    let config = ChunkConfig {
        max_tokens: 256,      // Smaller chunks to get more splits
        overlap_tokens: 50,   // 50 tokens = ~200 chars of overlap
    };
    let chunks = chunk_markdown(&content, &config);

    assert!(
        chunks.len() >= 3,
        "Should produce >= 3 chunks for overlap testing, got {}",
        chunks.len()
    );

    // For each consecutive pair, verify overlap
    for i in 1..chunks.len() {
        let prev_chunk = &chunks[i - 1];
        let curr_chunk = &chunks[i];

        // The start of chunk[i] should overlap with the end of chunk[i-1]
        // Specifically: chunk[i].start_line should be BEFORE chunk[i-1].end_line
        assert!(
            curr_chunk.start_line < prev_chunk.end_line,
            "Chunk {} start_line ({}) should overlap with chunk {} end_line ({})",
            i,
            curr_chunk.start_line,
            i - 1,
            prev_chunk.end_line
        );

        // Extract the last ~200 chars of prev chunk
        let prev_tail: String = prev_chunk.text.chars().rev().take(200).collect::<String>()
            .chars().rev().collect();

        // Extract the first ~200 chars of curr chunk
        let curr_head: String = curr_chunk.text.chars().take(200).collect();

        // There should be some shared content between tail and head
        // (We check for at least one shared MARKER_XX)
        let prev_markers: Vec<&str> = prev_chunk.text
            .split_whitespace()
            .filter(|w| w.starts_with("MARKER_"))
            .collect();
        let curr_markers: Vec<&str> = curr_chunk.text
            .split_whitespace()
            .filter(|w| w.starts_with("MARKER_"))
            .collect();

        let shared: Vec<&&str> = prev_markers.iter()
            .filter(|m| curr_markers.contains(m))
            .collect();

        assert!(
            !shared.is_empty(),
            "Chunks {} and {} should share overlap markers. Prev last markers: {:?}, Curr first markers: {:?}",
            i - 1,
            i,
            prev_markers.last(),
            curr_markers.first()
        );

        eprintln!(
            "[T3] Overlap {}->{}: shared {} markers, prev_lines={}-{}, curr_lines={}-{}",
            i - 1,
            i,
            shared.len(),
            prev_chunk.start_line,
            prev_chunk.end_line,
            curr_chunk.start_line,
            curr_chunk.end_line
        );
    }
}

#[test]
fn t4_chunk_markdown_edge_cases() {
    let config = ChunkConfig::default();

    // Edge case 1: Empty content
    let chunks = chunk_markdown("", &config);
    assert!(
        chunks.is_empty(),
        "Empty content should produce 0 chunks, got {}",
        chunks.len()
    );

    // Edge case 2: Whitespace only
    let chunks = chunk_markdown("   \n\n  \t  \n", &config);
    assert!(
        chunks.is_empty(),
        "Whitespace-only content should produce 0 chunks, got {}",
        chunks.len()
    );

    // Edge case 3: Single line
    let chunks = chunk_markdown("Just one line.", &config);
    assert_eq!(
        chunks.len(),
        1,
        "Single line should produce 1 chunk, got {}",
        chunks.len()
    );
    assert_eq!(chunks[0].start_line, 1);
    assert_eq!(chunks[0].end_line, 1);

    // Edge case 4: Single very long line (exceeds max_tokens)
    let huge_line = "word ".repeat(1000); // ~5000 chars, ~1250 tokens
    let chunks = chunk_markdown(&huge_line, &config);
    assert!(
        !chunks.is_empty(),
        "Huge single line should still produce at least 1 chunk"
    );
    // Even though it's one line, it should be split if it exceeds max_tokens
    // (the chunker should handle intra-line splitting gracefully)
    for chunk in &chunks {
        assert!(
            !chunk.text.is_empty(),
            "No chunk should have empty text"
        );
        assert!(
            !chunk.hash.is_empty(),
            "No chunk should have empty hash"
        );
    }

    // Edge case 5: Content with only headings (no body)
    let chunks = chunk_markdown("# Heading 1\n## Heading 2\n### Heading 3", &config);
    assert_eq!(
        chunks.len(),
        1,
        "Headings-only content should produce 1 chunk, got {}",
        chunks.len()
    );

    eprintln!(
        "[T4] Edge cases: empty=0, whitespace=0, single=1, huge={}, headings=1",
        chunk_markdown(&"word ".repeat(1000), &config).len()
    );
}

#[test]
fn t5_chunk_markdown_unique_hashes() {
    let mut lines = Vec::new();
    for i in 0..80 {
        lines.push(format!("Paragraph {} has distinct content for hash uniqueness testing.", i));
    }
    let content = lines.join("\n\n");

    let config = ChunkConfig {
        max_tokens: 256,
        overlap_tokens: 30,
    };
    let chunks = chunk_markdown(&content, &config);

    assert!(
        chunks.len() >= 3,
        "Need 3+ chunks for uniqueness test, got {}",
        chunks.len()
    );

    // All hashes should be unique
    let hashes: Vec<&str> = chunks.iter().map(|c| c.hash.as_str()).collect();
    let unique_hashes: std::collections::HashSet<&str> = hashes.iter().copied().collect();
    assert_eq!(
        hashes.len(),
        unique_hashes.len(),
        "All chunk hashes should be unique. {} chunks but {} unique hashes",
        hashes.len(),
        unique_hashes.len()
    );

    // Verify hash format (64-char hex lowercase)
    for (i, chunk) in chunks.iter().enumerate() {
        assert_eq!(chunk.hash.len(), 64, "Chunk {} hash should be 64 chars", i);
        assert!(
            chunk.hash.chars().all(|c| c.is_ascii_hexdigit() && !c.is_uppercase()),
            "Chunk {} hash should be lowercase hex, got: {}",
            i,
            &chunk.hash[..12]
        );
    }

    // Determinism: same content produces same hash
    let chunks2 = chunk_markdown(&content, &config);
    for (i, (c1, c2)) in chunks.iter().zip(chunks2.iter()).enumerate() {
        assert_eq!(
            c1.hash, c2.hash,
            "Chunk {} hash should be deterministic across calls",
            i
        );
    }

    eprintln!(
        "[T5] {} chunks with {} unique hashes. Sample: {}...",
        chunks.len(),
        unique_hashes.len(),
        &chunks[0].hash[..12]
    );
}

// ══════════════════════════════════════════════════════════════════════
// Group 2: MemoryIndexer (T6-T12) — File indexing with delta detection
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t6_index_file_creates_chunks_in_memory_chunks() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(&dir, "test_area.md", "# Health\n\nDaily exercise routine.\n\nTrack calories and sleep.");

    let result = indexer
        .index_file(&file_path, Some("area_health"), "area", "para")
        .expect("index_file should succeed");

    assert!(
        result.chunks_created > 0,
        "Should create at least 1 chunk, got {}",
        result.chunks_created
    );

    // Verify chunks in DB
    let db = conn.lock().unwrap();
    let chunk_count = count_rows(&db, "memory_chunks");
    assert_eq!(
        chunk_count, result.chunks_created as i64,
        "DB chunk count should match result"
    );

    // Verify metadata on first chunk
    let (entity_id, entity_type, source, path, text, hash): (
        Option<String>, Option<String>, String, Option<String>, String, String,
    ) = db
        .query_row(
            "SELECT entity_id, entity_type, source, path, text, hash FROM memory_chunks LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .expect("Should find a chunk in DB");

    assert_eq!(entity_id.as_deref(), Some("area_health"));
    assert_eq!(entity_type.as_deref(), Some("area"));
    assert_eq!(source, "para");
    assert_eq!(path.as_deref(), Some(file_path.as_str()));
    assert!(!text.is_empty(), "Chunk text should not be empty");
    assert_eq!(hash.len(), 64, "Hash should be 64-char SHA-256");

    eprintln!(
        "[T6] index_file: {} chunks created, entity=area_health, path={}",
        result.chunks_created,
        file_path
    );
}

#[test]
fn t7_index_file_creates_vectors_in_memory_vec() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(&dir, "notes.md", "Rust programming is fun.\n\nMemory safety without garbage collection.");

    indexer
        .index_file(&file_path, Some("area_learning"), "area", "para")
        .expect("index_file should succeed");

    // Verify vectors in memory_vec
    let db = conn.lock().unwrap();

    // Get the chunk ID that was inserted
    let chunk_id: String = db
        .query_row(
            "SELECT id FROM memory_chunks WHERE path = ?1 LIMIT 1",
            [&file_path],
            |row| row.get(0),
        )
        .expect("Should find chunk by path");

    // Verify vector exists in memory_vec with matching ID
    let vec_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_vec WHERE id = ?1",
            [&chunk_id],
            |row| row.get(0),
        )
        .unwrap();

    assert_eq!(
        vec_count, 1,
        "memory_vec should have 1 row for chunk {}, got {}",
        chunk_id, vec_count
    );

    // KNN query should return this chunk
    // Create a query vector from the same text (MockProvider is deterministic)
    let query_text = "Rust programming is fun. Memory safety without garbage collection.";
    let query_embedding = MockProvider::deterministic_embedding(query_text);
    let query_bytes: Vec<u8> = query_embedding.iter().flat_map(|f| f.to_le_bytes()).collect();

    let nearest_id: String = db
        .query_row(
            "SELECT id FROM memory_vec WHERE embedding MATCH ?1 ORDER BY distance LIMIT 1",
            [query_bytes],
            |row| row.get(0),
        )
        .expect("KNN query should return a result");

    assert_eq!(
        nearest_id, chunk_id,
        "KNN query should return the indexed chunk"
    );

    // Verify embedding was called
    assert!(
        call_count.load(Ordering::SeqCst) > 0,
        "MockProvider should have been called at least once"
    );

    eprintln!(
        "[T7] Vector stored: chunk_id={}, knn_match=true, embed_calls={}",
        chunk_id,
        call_count.load(Ordering::SeqCst)
    );
}

#[test]
fn t8_index_file_creates_entries_in_memory_fts() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(
        &dir,
        "project_meta.md",
        "# Orion Butler\n\nDesktop AI assistant built with Tauri and React.\n\nUses SQLite for storage.",
    );

    indexer
        .index_file(&file_path, Some("proj_orion"), "project", "para")
        .expect("index_file should succeed");

    let db = conn.lock().unwrap();

    // FTS5 MATCH query should find the content
    let fts_id: String = db
        .query_row(
            "SELECT id FROM memory_fts WHERE memory_fts MATCH '\"desktop AI assistant\"'",
            [],
            |row| row.get(0),
        )
        .expect("FTS5 MATCH should find 'desktop AI assistant'");

    assert!(
        !fts_id.is_empty(),
        "FTS5 should return a chunk ID"
    );

    // Porter stemmer: "using" should match "Uses" in the content
    // (both stem to "use" under Porter)
    let stem_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'using'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    assert!(
        stem_count > 0,
        "Porter stemmer should match 'using' to 'Uses' in content"
    );

    // FTS metadata should include entity info
    let (fts_entity_id, fts_entity_type, fts_source): (String, String, String) = db
        .query_row(
            "SELECT entity_id, entity_type, source FROM memory_fts WHERE id = ?1",
            [&fts_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .expect("FTS entry should have metadata");

    assert_eq!(fts_entity_id, "proj_orion");
    assert_eq!(fts_entity_type, "project");
    assert_eq!(fts_source, "para");

    eprintln!(
        "[T8] FTS indexed: id={}, entity=proj_orion, stemmer_works=true",
        fts_id
    );
}

#[test]
fn t9_index_file_updates_memory_files() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let dir = tempfile::tempdir().unwrap();
    let content = "# Finances\n\nBudget tracking and investment notes.";
    let file_path = write_temp_file(&dir, "finances.md", content);

    let result = indexer
        .index_file(&file_path, Some("area_finances"), "area", "para")
        .expect("index_file should succeed");

    let db = conn.lock().unwrap();

    // Verify memory_files entry
    let (path, source, hash, mtime, size, chunk_count): (String, String, String, i64, i64, i64) = db
        .query_row(
            "SELECT path, source, hash, mtime, size, chunk_count FROM memory_files WHERE path = ?1",
            [&file_path],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        )
        .expect("memory_files should have entry for indexed file");

    assert_eq!(path, file_path);
    assert_eq!(source, "para");
    assert_eq!(hash.len(), 64, "Content hash should be SHA-256");
    assert!(mtime > 0, "mtime should be positive, got {}", mtime);
    assert_eq!(size, content.len() as i64, "size should match content length");
    assert_eq!(
        chunk_count, result.chunks_created as i64,
        "chunk_count should match result.chunks_created"
    );

    // Hash should match SHA-256 of file content
    let expected_hash = hash_text(content);
    assert_eq!(hash, expected_hash, "Stored hash should match content hash");

    eprintln!(
        "[T9] memory_files: path={}, hash={}..., mtime={}, size={}, chunks={}",
        path,
        &hash[..12],
        mtime,
        size,
        chunk_count
    );
}

#[test]
fn t10_index_file_skips_unchanged_files() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(&dir, "stable.md", "This content will not change.");

    // First index: should create chunks
    let result1 = indexer
        .index_file(&file_path, Some("area_stable"), "area", "para")
        .expect("First index should succeed");

    assert!(
        result1.chunks_created > 0,
        "First index should create chunks"
    );
    assert!(!result1.skipped, "First index should not be skipped");

    let calls_after_first = call_count.load(Ordering::SeqCst);
    assert!(calls_after_first > 0, "Embedding provider should be called on first index");

    // Second index: same file, same content -> should skip
    let result2 = indexer
        .index_file(&file_path, Some("area_stable"), "area", "para")
        .expect("Second index should succeed");

    assert!(result2.skipped, "Second index should be skipped (unchanged hash)");
    assert_eq!(
        result2.chunks_created, 0,
        "No new chunks should be created on skip"
    );

    let calls_after_second = call_count.load(Ordering::SeqCst);
    assert_eq!(
        calls_after_second, calls_after_first,
        "Embedding provider should NOT be called on second index (skipped). Before={}, After={}",
        calls_after_first, calls_after_second
    );

    // DB should still have the original chunks
    let db = conn.lock().unwrap();
    let chunk_count = count_rows(&db, "memory_chunks");
    assert_eq!(
        chunk_count, result1.chunks_created as i64,
        "Chunk count should remain unchanged after skip"
    );

    eprintln!(
        "[T10] Delta skip: first_chunks={}, second_skipped=true, embed_calls={}",
        result1.chunks_created,
        calls_after_second
    );
}

#[test]
fn t11_index_file_deletes_stale_chunks_on_change() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(&dir, "evolving.md", "Original content about cats.");

    // First index
    let result1 = indexer
        .index_file(&file_path, Some("area_pets"), "area", "para")
        .expect("First index should succeed");

    let db = conn.lock().unwrap();

    // Capture original chunk IDs
    let original_ids: Vec<String> = {
        let mut stmt = db
            .prepare("SELECT id FROM memory_chunks WHERE path = ?1")
            .unwrap();
        stmt.query_map([&file_path], |row| row.get::<_, String>(0))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect()
    };
    assert!(!original_ids.is_empty());

    // Verify FTS has entries for "cats"
    let cats_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'cats'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(cats_count > 0, "FTS should find 'cats' after first index");

    drop(db);

    // Modify the file content
    std::fs::write(dir.path().join("evolving.md"), "Updated content about dogs and parks.")
        .expect("Failed to update file");

    // Re-index
    let result2 = indexer
        .index_file(&file_path, Some("area_pets"), "area", "para")
        .expect("Re-index should succeed");

    assert!(!result2.skipped, "Changed file should not be skipped");
    assert!(result2.chunks_created > 0, "Should create new chunks");

    let db = conn.lock().unwrap();

    // Old chunks should be gone
    for old_id in &original_ids {
        let exists: bool = db
            .query_row(
                "SELECT COUNT(*) > 0 FROM memory_chunks WHERE id = ?1",
                [old_id],
                |row| row.get(0),
            )
            .unwrap_or(false);
        assert!(
            !exists,
            "Old chunk {} should be deleted after content change",
            old_id
        );

        // Old vector should be gone
        let vec_exists: bool = db
            .query_row(
                "SELECT COUNT(*) > 0 FROM memory_vec WHERE id = ?1",
                [old_id],
                |row| row.get(0),
            )
            .unwrap_or(false);
        assert!(
            !vec_exists,
            "Old vector {} should be deleted from memory_vec",
            old_id
        );
    }

    // FTS should no longer find "cats" but should find "dogs"
    let cats_after: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'cats'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        cats_after, 0,
        "FTS should NOT find 'cats' after content changed to dogs"
    );

    let dogs_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'dogs'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(dogs_count > 0, "FTS should find 'dogs' after re-index");

    // memory_files should reflect new hash
    let new_hash: String = db
        .query_row(
            "SELECT hash FROM memory_files WHERE path = ?1",
            [&file_path],
            |row| row.get(0),
        )
        .unwrap();
    let expected_hash = hash_text("Updated content about dogs and parks.");
    assert_eq!(new_hash, expected_hash, "memory_files hash should be updated");

    eprintln!(
        "[T11] Stale cleanup: old_ids={}, new_chunks={}, cats_fts=0, dogs_fts={}",
        original_ids.len(),
        result2.chunks_created,
        dogs_count
    );
}

#[test]
fn t12_index_all_para_walks_directories() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    // Create a temp PARA directory structure
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();

    // PARA categories are UPPERCASE (vault convention; case-sensitive paths).
    // `_meta.yaml` is the structural manifest and is NOT indexed as prose
    // (VAL-1G) — the body-index walk picks up text bodies via `is_text_bearing`
    // (VAL-005), so we seed real body files. A nested non-allowlisted `.md`
    // (paper.md) exercises the recursive walk.

    // Projects: CLAUDE.md (allowlisted body) + nested non-allowlisted paper.md.
    std::fs::create_dir_all(root.join("Projects/orion-butler/refs")).unwrap();
    std::fs::write(
        root.join("Projects/orion-butler/_meta.yaml"),
        "id: proj_orion\ntitle: Orion Butler\nstatus: active",
    )
    .unwrap();
    std::fs::write(
        root.join("Projects/orion-butler/CLAUDE.md"),
        "# Orion Butler\nDesktop AI assistant project.",
    )
    .unwrap();
    std::fs::write(
        root.join("Projects/orion-butler/refs/paper.md"),
        "# Nested Paper\nA nested non-allowlisted body that must be indexed.",
    )
    .unwrap();

    // Areas: notes.md body.
    std::fs::create_dir_all(root.join("Areas/health")).unwrap();
    std::fs::write(
        root.join("Areas/health/_meta.yaml"),
        "id: area_health\ntitle: Health & Fitness",
    )
    .unwrap();
    std::fs::write(
        root.join("Areas/health/notes.md"),
        "# Health Notes\nExercise 3x per week.",
    )
    .unwrap();

    // Resources: only a _meta.yaml (no prose body) → contributes 0 indexed files.
    std::fs::create_dir_all(root.join("Resources/rust-patterns")).unwrap();
    std::fs::write(
        root.join("Resources/rust-patterns/_meta.yaml"),
        "id: res_rust\ntitle: Rust Patterns",
    )
    .unwrap();

    // Run full PARA index with custom root
    let result = indexer
        .index_all_para_with_root(root.to_str().unwrap())
        .expect("index_all_para should succeed");

    // Indexed bodies: CLAUDE.md + nested paper.md + notes.md = 3 (VAL-005).
    // `_meta.yaml` is excluded (VAL-1G).
    assert_eq!(
        result.files_indexed, 3,
        "Should index 3 body files (CLAUDE.md + nested paper.md + notes.md; _meta.yaml excluded), got {}",
        result.files_indexed
    );
    assert!(
        result.total_chunks > 0,
        "Should create chunks, got {}",
        result.total_chunks
    );
    assert_eq!(
        result.files_skipped, 0,
        "First index should skip nothing"
    );

    // Verify all files tracked in memory_files
    let db = conn.lock().unwrap();
    let file_count = count_rows(&db, "memory_files");
    assert_eq!(
        file_count, result.files_indexed as i64,
        "memory_files should track all indexed files"
    );

    // Verify chunks exist for different entity types
    let project_chunks: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE entity_type = 'project'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(project_chunks > 0, "Should have project chunks");

    let area_chunks: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE entity_type = 'area'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(area_chunks > 0, "Should have area chunks");

    eprintln!(
        "[T12] index_all_para: files={}, chunks={}, skipped={}, project_chunks={}, area_chunks={}",
        result.files_indexed,
        result.total_chunks,
        result.files_skipped,
        project_chunks,
        area_chunks
    );
}

/// Phase 0b — index orphan-GC (premortem T2): the GC must delete chunks whose
/// source file is GONE, must PURGE structural-skip (`session-logs`) chunks even
/// when the file exists, must reconcile `memory_vec` with `memory_chunks`, and —
/// the core T2 safety guarantee — must NEVER delete a live file's chunks.
#[test]
fn t12b_gc_orphan_reconcile_existence_based() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));
    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();

    // LIVE project file — must SURVIVE every reindex (the T2 safety guarantee).
    std::fs::create_dir_all(root.join("Projects/live-proj")).unwrap();
    let live_path = root.join("Projects/live-proj/CLAUDE.md");
    std::fs::write(&live_path, "# Live\nkeep me indexed across reindexes.").unwrap();

    // DOOMED project file — will be removed on disk → its chunks must be GC'd.
    std::fs::create_dir_all(root.join("Projects/doomed-proj")).unwrap();
    let doomed_path = root.join("Projects/doomed-proj/CLAUDE.md");
    std::fs::write(&doomed_path, "# Doomed\norphaned once the file is removed.").unwrap();

    indexer
        .index_all_para_with_root(root.to_str().unwrap())
        .expect("first index");

    let live_str = live_path.to_string_lossy().to_string();
    let doomed_str = doomed_path.to_string_lossy().to_string();

    // Seed a STRUCTURAL-skip orphan whose file EXISTS: index a session-logs file
    // directly via index_file (bypasses the walk's structural skip), simulating a
    // pre-skip session-log chunk. The GC must purge it regardless of existence.
    std::fs::create_dir_all(root.join("Resources/session-logs")).unwrap();
    let sess_path = root.join("Resources/session-logs/2026-06-01.md");
    std::fs::write(&sess_path, "# Session 2026-06-01\nretired session-log content.").unwrap();
    let sess_str = sess_path.to_string_lossy().to_string();
    indexer
        .index_file(&sess_str, Some("res_sesslog"), "resource", "para")
        .expect("seed session-log chunk");

    // Pre-GC sanity: all three are indexed; vec reconciles with chunks.
    {
        let db = conn.lock().unwrap();
        assert!(chunks_for_path(&db, &live_str) > 0, "live file should be indexed");
        assert!(chunks_for_path(&db, &doomed_str) > 0, "doomed file should be indexed");
        assert!(chunks_for_path(&db, &sess_str) > 0, "session-log seed should be indexed");
        assert_eq!(
            count_rows(&db, "memory_vec"),
            count_rows(&db, "memory_chunks"),
            "vec should reconcile with chunks before GC"
        );
    }

    // Remove ONLY the doomed file. The live file stays on disk.
    std::fs::remove_file(&doomed_path).unwrap();

    // Reindex → existence-based reconcile + structural purge fire.
    indexer
        .index_all_para_with_root(root.to_str().unwrap())
        .expect("reindex with GC");

    let db = conn.lock().unwrap();

    // 1. Missing-file chunks fully removed.
    assert_eq!(
        chunks_for_path(&db, &doomed_str), 0,
        "T2: chunks for a deleted file must be GC'd"
    );
    // 2. LIVE file untouched — the core T2 guarantee (no seen-set mass-delete).
    assert!(
        chunks_for_path(&db, &live_str) > 0,
        "T2: a live file's chunks must NEVER be deleted by the GC"
    );
    // 3. Structural-skip purge removed the session-log chunk despite its file existing.
    assert_eq!(
        chunks_for_path(&db, &sess_str), 0,
        "structural-skip: session-log chunks must be purged regardless of file existence"
    );
    // 4. No orphan vectors — memory_vec reconciles with memory_chunks.
    assert_eq!(
        count_rows(&db, "memory_vec"),
        count_rows(&db, "memory_chunks"),
        "memory_vec must reconcile with memory_chunks after GC (no orphan vec0 rows)"
    );
    // 5. memory_files rows: purged paths gone, live one retained.
    assert_eq!(files_for_path(&db, &doomed_str), 0, "doomed memory_files row removed");
    assert_eq!(files_for_path(&db, &sess_str), 0, "session-log memory_files row removed");
    assert_eq!(files_for_path(&db, &live_str), 1, "live memory_files row retained");

    eprintln!(
        "[T12b] GC reconcile OK: doomed purged, live retained, session-log purged, vec==chunks"
    );
}

// ══════════════════════════════════════════════════════════════════════
// Group 3: SessionIndexer (T13-T16) — Session transcript extraction
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t13_extract_message_text_strips_tool_results() {
    // User message: should be prefixed with [User]
    let user_text = extract_message_text("user", "How do I set up the database?");
    assert_eq!(user_text, "[User] How do I set up the database?");

    // Assistant message: should be prefixed with [Assistant]
    let assistant_text = extract_message_text(
        "assistant",
        "You can set up the database by running migrations. Let me check the schema.",
    );
    assert!(assistant_text.starts_with("[Assistant]"));
    assert!(assistant_text.contains("running migrations"));

    // Message with tool call markers (common in Claude responses)
    // These should be stripped as they're not natural language
    let with_tool = extract_message_text(
        "assistant",
        "Let me read the file.\n\n```tool_call\n{\"name\": \"Read\", \"input\": {\"path\": \"schema.ts\"}}\n```\n\nThe schema looks correct.",
    );
    assert!(
        !with_tool.contains("tool_call"),
        "Tool call blocks should be stripped"
    );
    assert!(
        with_tool.contains("read the file"),
        "Natural language before tool should be kept"
    );
    assert!(
        with_tool.contains("schema looks correct"),
        "Natural language after tool should be kept"
    );

    // Message with code blocks (should keep code blocks -- they're user content)
    let with_code = extract_message_text(
        "user",
        "Here's my code:\n\n```rust\nfn main() {}\n```\n\nDoes this look right?",
    );
    assert!(
        with_code.contains("fn main()"),
        "Regular code blocks should be preserved"
    );

    // Empty content
    let empty = extract_message_text("user", "");
    assert_eq!(empty, "", "Empty content should return empty string");

    // Whitespace-only content
    let whitespace = extract_message_text("user", "   \n\n   ");
    assert_eq!(whitespace, "", "Whitespace-only should return empty string");

    eprintln!("[T13] extract_message_text: user={}, assistant={}, tool_stripped={}, code_kept={}",
        user_text.len(), assistant_text.len(), with_tool.len(), with_code.len());
}

#[test]
fn t14_index_new_messages_from_messages_table() {
    let conn = setup_test_db();

    // Insert test conversation + messages
    {
        let db = &conn;
        db.execute(
            "INSERT INTO conversations (id, type, title) VALUES ('conv_test1', 'ad-hoc', 'Test Chat')",
            [],
        )
        .unwrap();

        db.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('msg_001', 'conv_test1', 'user', 'How do I configure Tauri permissions?', '2026-02-11T10:00:00Z')",
            [],
        )
        .unwrap();

        db.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('msg_002', 'conv_test1', 'assistant', 'You need to edit capabilities/default.json. Add the permission under the permissions array. Make sure to use the correct plugin namespace.', '2026-02-11T10:00:05Z')",
            [],
        )
        .unwrap();

        db.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('msg_003', 'conv_test1', 'user', 'What about file system access?', '2026-02-11T10:00:10Z')",
            [],
        )
        .unwrap();
    }

    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = SessionIndexer::new(Arc::clone(&conn), service);

    let result = indexer
        .index_new_messages()
        .expect("index_new_messages should succeed");

    assert!(
        result.chunks_created > 0,
        "Should create chunks from messages, got {}",
        result.chunks_created
    );

    let db = conn.lock().unwrap();

    // Verify chunks have source='session'
    let session_chunks: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE source = 'session'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        session_chunks > 0,
        "Should have session-sourced chunks, got {}",
        session_chunks
    );

    // Verify conversation_id is set
    let conv_chunks: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE conversation_id = 'conv_test1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        conv_chunks > 0,
        "Chunks should have conversation_id set, got {}",
        conv_chunks
    );

    // Verify chunk text contains the message content
    let chunk_text: String = db
        .query_row(
            "SELECT text FROM memory_chunks WHERE source = 'session' AND conversation_id = 'conv_test1' LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        chunk_text.contains("Tauri permissions") || chunk_text.contains("capabilities"),
        "Chunk text should contain message content, got: {}...",
        &chunk_text[..chunk_text.len().min(100)]
    );

    eprintln!(
        "[T14] Session index: {} chunks from 3 messages, conv_id=conv_test1",
        result.chunks_created
    );
}

#[test]
fn t15_index_new_messages_tracks_progress() {
    let conn = setup_test_db();

    // Insert initial messages
    {
        let db = &conn;
        db.execute(
            "INSERT INTO conversations (id, type, title) VALUES ('conv_prog', 'ad-hoc', 'Progress Test')",
            [],
        )
        .unwrap();

        for i in 1..=3 {
            db.execute(
                "INSERT INTO messages (id, conversation_id, role, content, created_at)
                 VALUES (?1, 'conv_prog', 'user', ?2, ?3)",
                rusqlite::params![
                    format!("msg_p{:03}", i),
                    format!("Message number {}", i),
                    format!("2026-02-11T10:00:{:02}Z", i * 5),
                ],
            )
            .unwrap();
        }
    }

    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = SessionIndexer::new(Arc::clone(&conn), service);

    // First index: should process all 3 messages
    let result1 = indexer.index_new_messages().expect("First index should succeed");
    assert!(result1.chunks_created > 0);

    // Verify sync state was recorded
    {
        let db = conn.lock().unwrap();
        let sync_val: String = db
            .query_row(
                "SELECT value FROM memory_sync_state WHERE key = 'last_session_message_id'",
                [],
                |row| row.get(0),
            )
            .expect("sync state should exist after first index");

        assert!(
            !sync_val.is_empty(),
            "last_session_message_id should be set"
        );
        assert!(
            sync_val.contains("msg_p003"),
            "Sync state should point to last processed message, got: {}",
            sync_val
        );
    }

    let calls_after_first = call_count.load(Ordering::SeqCst);

    // Add more messages
    {
        let db = conn.lock().unwrap();
        for i in 4..=5 {
            db.execute(
                "INSERT INTO messages (id, conversation_id, role, content, created_at)
                 VALUES (?1, 'conv_prog', 'user', ?2, ?3)",
                rusqlite::params![
                    format!("msg_p{:03}", i),
                    format!("New message number {}", i),
                    format!("2026-02-11T10:00:{:02}Z", i * 5),
                ],
            )
            .unwrap();
        }
    }

    // Second index: should only process messages 4 and 5
    let result2 = indexer.index_new_messages().expect("Second index should succeed");
    assert!(
        result2.chunks_created > 0,
        "Should create chunks for new messages"
    );

    // Verify sync state was updated
    {
        let db = conn.lock().unwrap();
        let sync_val: String = db
            .query_row(
                "SELECT value FROM memory_sync_state WHERE key = 'last_session_message_id'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert!(
            sync_val.contains("msg_p005"),
            "Sync state should be updated to msg_p005, got: {}",
            sync_val
        );
    }

    eprintln!(
        "[T15] Progress tracking: first={} chunks, second={} chunks, embed_calls={}/{}",
        result1.chunks_created,
        result2.chunks_created,
        calls_after_first,
        call_count.load(Ordering::SeqCst)
    );
}

#[test]
fn t16_index_new_messages_groups_by_conversation() {
    let conn = setup_test_db();

    // Create two conversations with interleaved messages
    {
        let db = &conn;
        db.execute_batch(
            "INSERT INTO conversations (id, type, title) VALUES ('conv_alpha', 'ad-hoc', 'Alpha Chat');
             INSERT INTO conversations (id, type, title) VALUES ('conv_beta', 'project', 'Beta Chat');",
        )
        .unwrap();

        // Interleaved messages from both conversations
        let messages = vec![
            ("msg_a1", "conv_alpha", "user", "Alpha question one", "2026-02-11T10:00:01Z"),
            ("msg_b1", "conv_beta", "user", "Beta question one", "2026-02-11T10:00:02Z"),
            ("msg_a2", "conv_alpha", "assistant", "Alpha answer one", "2026-02-11T10:00:03Z"),
            ("msg_b2", "conv_beta", "assistant", "Beta answer one with more detail", "2026-02-11T10:00:04Z"),
            ("msg_a3", "conv_alpha", "user", "Alpha follow-up", "2026-02-11T10:00:05Z"),
        ];

        for (id, conv, role, content, ts) in messages {
            db.execute(
                "INSERT INTO messages (id, conversation_id, role, content, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![id, conv, role, content, ts],
            )
            .unwrap();
        }
    }

    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));

    let indexer = SessionIndexer::new(Arc::clone(&conn), service);

    let result = indexer.index_new_messages().expect("index should succeed");
    assert!(result.chunks_created > 0);

    let db = conn.lock().unwrap();

    // Verify chunks exist for both conversations
    let alpha_chunks: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE conversation_id = 'conv_alpha'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    let beta_chunks: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE conversation_id = 'conv_beta'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    assert!(
        alpha_chunks > 0,
        "Should have chunks for conv_alpha, got {}",
        alpha_chunks
    );
    assert!(
        beta_chunks > 0,
        "Should have chunks for conv_beta, got {}",
        beta_chunks
    );

    // Verify chunks are separate (alpha chunks don't contain beta content)
    let alpha_text: String = db
        .query_row(
            "SELECT text FROM memory_chunks WHERE conversation_id = 'conv_alpha' LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();

    assert!(
        alpha_text.contains("Alpha"),
        "Alpha chunk should contain alpha content"
    );
    assert!(
        !alpha_text.contains("Beta question"),
        "Alpha chunk should NOT contain beta content"
    );

    eprintln!(
        "[T16] Grouped: alpha_chunks={}, beta_chunks={}, total={}",
        alpha_chunks,
        beta_chunks,
        result.chunks_created
    );
}

// ══════════════════════════════════════════════════════════════════════
// Group 4: FtsOnlyIndexer (T17-T22) — FTS-only fallback for when
// embeddings are unavailable (fastembed missing)
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t17_fts_only_indexer_creates_chunks_with_model_none() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));

    let indexer = FtsOnlyIndexer::new(Arc::clone(&conn));

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(
        &dir,
        "fts_test.md",
        "# FTS Only Test\n\nThis file is indexed without embeddings.\n\nKeyword search should find this.",
    );

    let result = indexer
        .index_file(&file_path, Some("area_test"), "area", "para")
        .expect("FTS-only index_file should succeed");

    assert!(
        result.chunks_created > 0,
        "Should create at least 1 chunk, got {}",
        result.chunks_created
    );
    assert!(!result.skipped, "First index should not be skipped");

    // Verify chunks in DB have model = 'none'
    let db = conn.lock().unwrap();
    let chunk_count = count_rows(&db, "memory_chunks");
    assert_eq!(
        chunk_count, result.chunks_created as i64,
        "DB chunk count should match result"
    );

    let (model, entity_id, entity_type, source): (String, String, String, String) = db
        .query_row(
            "SELECT model, entity_id, entity_type, source FROM memory_chunks LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .expect("Should find a chunk in DB");

    assert_eq!(model, "none", "FTS-only chunks should have model = 'none'");
    assert_eq!(entity_id, "area_test");
    assert_eq!(entity_type, "area");
    assert_eq!(source, "para");

    eprintln!(
        "[T17] FTS-only indexer: {} chunks created, model='none'",
        result.chunks_created
    );
}

#[test]
fn t18_fts_only_indexer_creates_fts_entries() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));

    let indexer = FtsOnlyIndexer::new(Arc::clone(&conn));

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(
        &dir,
        "fts_search.md",
        "# Tauri Desktop Application\n\nBuilt with Rust and React for modern desktop experiences.",
    );

    indexer
        .index_file(&file_path, Some("proj_tauri"), "project", "para")
        .expect("index_file should succeed");

    let db = conn.lock().unwrap();

    // FTS5 MATCH query should find the content
    let fts_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH '\"desktop application\"'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        fts_count > 0,
        "FTS5 should find 'desktop application' in FTS-only indexed content"
    );

    // Verify FTS metadata
    let (fts_entity_id, fts_source): (String, String) = db
        .query_row(
            "SELECT entity_id, source FROM memory_fts LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("FTS entry should exist");

    assert_eq!(fts_entity_id, "proj_tauri");
    assert_eq!(fts_source, "para");

    eprintln!("[T18] FTS entries created and searchable via MATCH");
}

#[test]
fn t19_fts_only_indexer_skips_memory_vec() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));

    let indexer = FtsOnlyIndexer::new(Arc::clone(&conn));

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(
        &dir,
        "no_vec.md",
        "# No Vectors Here\n\nThis content should not have any memory_vec rows.",
    );

    indexer
        .index_file(&file_path, Some("area_novec"), "area", "para")
        .expect("index_file should succeed");

    let db = conn.lock().unwrap();

    // memory_chunks should have rows
    let chunk_count = count_rows(&db, "memory_chunks");
    assert!(chunk_count > 0, "Should have chunks");

    // memory_vec should have ZERO rows (FTS-only skips vectors)
    let vec_count = count_rows(&db, "memory_vec");
    assert_eq!(
        vec_count, 0,
        "FTS-only indexer should NOT insert into memory_vec, got {} rows",
        vec_count
    );

    eprintln!("[T19] memory_vec has 0 rows after FTS-only indexing (correct)");
}

#[test]
fn t20_fts_only_indexer_delta_detection() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));

    let indexer = FtsOnlyIndexer::new(Arc::clone(&conn));

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(&dir, "delta.md", "Stable content for delta check.");

    // First index
    let result1 = indexer
        .index_file(&file_path, Some("area_delta"), "area", "para")
        .expect("First index should succeed");
    assert!(!result1.skipped, "First index should not be skipped");
    assert!(result1.chunks_created > 0);

    // Second index of same file (unchanged)
    let result2 = indexer
        .index_file(&file_path, Some("area_delta"), "area", "para")
        .expect("Second index should succeed");
    assert!(result2.skipped, "Second index should be skipped (unchanged hash)");
    assert_eq!(result2.chunks_created, 0, "No new chunks on skip");

    eprintln!(
        "[T20] Delta detection: first={} chunks, second skipped=true",
        result1.chunks_created
    );
}

#[test]
fn t21_fts_only_indexer_stale_cleanup_on_change() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));

    let indexer = FtsOnlyIndexer::new(Arc::clone(&conn));

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(&dir, "changing.md", "Original content about elephants.");

    // First index
    indexer
        .index_file(&file_path, Some("area_zoo"), "area", "para")
        .expect("First index should succeed");

    // Verify FTS finds "elephants"
    {
        let db = conn.lock().unwrap();
        let elephants: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'elephants'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(elephants > 0, "FTS should find 'elephants' after first index");
    }

    // Update file content
    std::fs::write(dir.path().join("changing.md"), "Updated content about giraffes and zebras.")
        .expect("Failed to update file");

    // Re-index
    let result2 = indexer
        .index_file(&file_path, Some("area_zoo"), "area", "para")
        .expect("Re-index should succeed");
    assert!(!result2.skipped);

    // Verify old FTS content is gone, new content is present
    let db = conn.lock().unwrap();
    let elephants_after: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'elephants'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(elephants_after, 0, "FTS should NOT find 'elephants' after change");

    let giraffes: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'giraffes'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(giraffes > 0, "FTS should find 'giraffes' after re-index");

    // memory_vec should still have 0 rows
    let vec_count = count_rows(&db, "memory_vec");
    assert_eq!(vec_count, 0, "memory_vec should remain empty");

    eprintln!("[T21] Stale cleanup: elephants removed, giraffes added");
}

#[test]
fn t22_fts_only_search_finds_indexed_content() {
    use orion_butler_lib::memory::hybrid::SearchFilters;
    use orion_butler_lib::memory::search::search_fts_only;

    let conn = setup_test_db();
    let conn_arc = Arc::new(Mutex::new(conn));

    let indexer = FtsOnlyIndexer::new(Arc::clone(&conn_arc));

    let dir = tempfile::tempdir().unwrap();
    let file_path = write_temp_file(
        &dir,
        "searchable.md",
        "# Quantum Computing Notes\n\nQuantum entanglement enables teleportation of quantum states.\n\nQubits can be in superposition unlike classical bits.",
    );

    indexer
        .index_file(&file_path, Some("res_quantum"), "resource", "para")
        .expect("index_file should succeed");

    // Now use search_fts_only to find the content
    let db = conn_arc.lock().unwrap();
    let filters = SearchFilters {
        entity_id: None,
        entity_type: None,
        source: None,
        conversation_id: None,
        min_score: 0.0,
        max_results: 10,
        min_importance: None,
        topics: None,
        include_consolidations: false,
        confidence_weighting: false,
        include_related: false,
    };

    let results = search_fts_only(&db, "quantum entanglement", filters)
        .expect("search_fts_only should succeed");

    assert!(
        !results.is_empty(),
        "search_fts_only should find FTS-only indexed content"
    );

    // Verify the result contains the quantum content
    let first = &results[0];
    assert!(
        first.snippet.contains("quantum") || first.snippet.contains("Quantum"),
        "Result snippet should contain 'quantum', got: {}...",
        &first.snippet[..first.snippet.len().min(100)]
    );
    assert_eq!(first.entity_id, Some("res_quantum".to_string()));

    eprintln!(
        "[T22] search_fts_only on FTS-only data: {} results, top score={:.4}",
        results.len(),
        results[0].score
    );
}

#[test]
fn t23_fts_only_indexer_index_all_para() {
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));

    let indexer = FtsOnlyIndexer::new(Arc::clone(&conn));

    // Create a temp PARA directory structure
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();

    // PARA categories are UPPERCASE (vault convention). `_meta.yaml` is the
    // structural manifest, NOT indexed as prose (VAL-1G); body files are picked
    // up by the recursive `is_text_bearing` walk (VAL-005).

    // Projects: CLAUDE.md body + nested non-allowlisted notes-2.md.
    std::fs::create_dir_all(root.join("Projects/my-project/sub")).unwrap();
    std::fs::write(
        root.join("Projects/my-project/_meta.yaml"),
        "id: proj_mine\ntitle: My Project\nstatus: active",
    )
    .unwrap();
    std::fs::write(
        root.join("Projects/my-project/CLAUDE.md"),
        "# My Project\nA test project for FTS-only indexing.",
    )
    .unwrap();
    std::fs::write(
        root.join("Projects/my-project/sub/notes-2.md"),
        "# Nested\nA nested body that must be FTS-indexed (VAL-005).",
    )
    .unwrap();

    // Areas: notes.md body.
    std::fs::create_dir_all(root.join("Areas/fitness")).unwrap();
    std::fs::write(
        root.join("Areas/fitness/_meta.yaml"),
        "id: area_fitness\ntitle: Fitness",
    )
    .unwrap();
    std::fs::write(
        root.join("Areas/fitness/notes.md"),
        "# Fitness Notes\nRun 5k three times a week.",
    )
    .unwrap();

    // Run full PARA index with custom root
    let result = indexer
        .index_all_para_with_root(root.to_str().unwrap())
        .expect("index_all_para should succeed");

    // Indexed bodies: CLAUDE.md + nested notes-2.md + notes.md = 3 (VAL-005);
    // `_meta.yaml` excluded (VAL-1G).
    assert_eq!(
        result.files_indexed, 3,
        "Should index 3 body files (CLAUDE.md + nested notes-2.md + notes.md; _meta.yaml excluded), got {}",
        result.files_indexed
    );
    assert!(result.total_chunks > 0, "Should create chunks");

    // Verify no memory_vec rows
    let db = conn.lock().unwrap();
    let vec_count = count_rows(&db, "memory_vec");
    assert_eq!(vec_count, 0, "FTS-only index_all_para should not create memory_vec rows");

    // Verify chunks have model = 'none'
    let none_model_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE model = 'none'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let total_chunks = count_rows(&db, "memory_chunks");
    assert_eq!(
        none_model_count, total_chunks,
        "ALL chunks should have model='none' in FTS-only mode"
    );

    eprintln!(
        "[T23] FTS-only index_all_para: files={}, chunks={}, all model='none'",
        result.files_indexed, result.total_chunks
    );
}

// ══════════════════════════════════════════════════════════════════════
// Group 5: IMPL-003 Multimodal routing (T24-T25)
// Covers:
//   - Pure `detect_media_kind` helper over known + unknown extensions.
//   - `embedding_source` write-through on both the text (`fastembed`) path
//     and the media (`gemini-multimodal`) path, with a mockito-backed Gemini
//     proxy so we never hit the real network.
//   - Graceful skip-with-warn when no multimodal provider is configured.
// ══════════════════════════════════════════════════════════════════════

#[test]
fn t24_detect_media_kind_variants() {
    use std::path::Path;

    // Image extensions — case-insensitive, every lowercase spelling lands Image.
    for ext in ["png", "jpg", "jpeg", "gif", "webp", "bmp"] {
        let p = format!("/tmp/foo.{}", ext);
        assert_eq!(
            detect_media_kind(Path::new(&p)),
            Some(MediaKind::Image),
            "expected Image for .{}",
            ext
        );
    }

    // Uppercase extensions normalise to lowercase.
    assert_eq!(
        detect_media_kind(Path::new("/tmp/foo.PNG")),
        Some(MediaKind::Image)
    );
    assert_eq!(
        detect_media_kind(Path::new("/tmp/foo.JPEG")),
        Some(MediaKind::Image)
    );

    // Video extensions.
    for ext in ["mp4", "mov", "webm", "m4v"] {
        let p = format!("/tmp/bar.{}", ext);
        assert_eq!(
            detect_media_kind(Path::new(&p)),
            Some(MediaKind::Video),
            "expected Video for .{}",
            ext
        );
    }

    // PDF.
    assert_eq!(
        detect_media_kind(Path::new("/tmp/report.pdf")),
        Some(MediaKind::Pdf)
    );
    assert_eq!(
        detect_media_kind(Path::new("/tmp/report.PDF")),
        Some(MediaKind::Pdf)
    );

    // Text / unknown → None (route to fastembed path).
    for ext in ["md", "txt", "rs", "yaml", "json", "html"] {
        let p = format!("/tmp/foo.{}", ext);
        assert_eq!(
            detect_media_kind(Path::new(&p)),
            None,
            "expected None for .{}",
            ext
        );
    }

    // No extension → None.
    assert_eq!(detect_media_kind(Path::new("/tmp/README")), None);

    // Directory-like path → None.
    assert_eq!(detect_media_kind(Path::new("/tmp/some_dir/")), None);

    // MIME-type spot-checks — ensures the mime_type() helper picks canonical strings.
    assert_eq!(MediaKind::Image.mime_type("png"), "image/png");
    assert_eq!(MediaKind::Image.mime_type("jpg"), "image/jpeg");
    assert_eq!(MediaKind::Image.mime_type("jpeg"), "image/jpeg");
    assert_eq!(MediaKind::Image.mime_type("gif"), "image/gif");
    assert_eq!(MediaKind::Image.mime_type("webp"), "image/webp");
    assert_eq!(MediaKind::Video.mime_type("mp4"), "video/mp4");
    assert_eq!(MediaKind::Video.mime_type("m4v"), "video/mp4");
    assert_eq!(MediaKind::Video.mime_type("mov"), "video/quicktime");
    assert_eq!(MediaKind::Video.mime_type("webm"), "video/webm");
    assert_eq!(MediaKind::Pdf.mime_type("pdf"), "application/pdf");

    eprintln!("[T24] detect_media_kind covers {} extension mappings + unknowns", 16);
}

/// Minimal 1x1 PNG byte sequence for the media-indexer test — enough to exercise the
/// read-bytes + base64 path without needing a real image decoder.
const T25_PNG_BYTES: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG signature
    0x00, 0x00, 0x00, 0x0D, // IHDR length
    0x49, 0x48, 0x44, 0x52, // IHDR chunk type
];

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn t25_indexer_writes_embedding_source_label() {
    use std::path::Path;

    // ─── Arm A: Text path writes embedding_source='fastembed' ──────────────
    let text_conn = setup_test_db();
    let text_conn = Arc::new(Mutex::new(text_conn));
    let text_call_count = Arc::new(AtomicUsize::new(0));
    let text_service = Arc::new(mock_embedding_service(
        Arc::clone(&text_conn),
        Arc::clone(&text_call_count),
    ));

    let text_indexer = MemoryIndexer::new(Arc::clone(&text_conn), text_service);

    let text_dir = tempfile::tempdir().unwrap();
    let text_path = write_temp_file(
        &text_dir,
        "notes.md",
        "# IMPL-003\n\nText files go through fastembed, with embedding_source='fastembed'.",
    );

    let text_result = text_indexer
        .index_file(&text_path, Some("area_memory"), "area", "para")
        .expect("text index should succeed");
    assert!(text_result.chunks_created > 0, "text path should create chunks");

    {
        let db = text_conn.lock().unwrap();
        let src: String = db
            .query_row(
                "SELECT embedding_source FROM memory_chunks WHERE path = ?1 LIMIT 1",
                [&text_path],
                |row| row.get(0),
            )
            .expect("text chunk should be present");
        assert_eq!(
            src, "fastembed",
            "text chunk must be tagged embedding_source='fastembed', got {:?}",
            src
        );
    }

    // ─── Arm B: Media without provider → skip-with-warn (no row written) ──
    let noprov_conn = setup_test_db();
    let noprov_conn = Arc::new(Mutex::new(noprov_conn));
    let noprov_call_count = Arc::new(AtomicUsize::new(0));
    let noprov_service = Arc::new(mock_embedding_service(
        Arc::clone(&noprov_conn),
        Arc::clone(&noprov_call_count),
    ));
    let noprov_indexer = MemoryIndexer::new(Arc::clone(&noprov_conn), noprov_service);

    let noprov_dir = tempfile::tempdir().unwrap();
    let noprov_path = noprov_dir.path().join("tiny.png");
    std::fs::write(&noprov_path, T25_PNG_BYTES).unwrap();

    let noprov_result = noprov_indexer
        .index_file(
            noprov_path.to_str().unwrap(),
            Some("res_media"),
            "resource",
            "para",
        )
        .expect("media without provider must return Ok (graceful skip)");
    assert!(
        noprov_result.skipped,
        "media without provider should skip, got {:?}",
        noprov_result.chunks_created
    );
    assert_eq!(
        noprov_result.chunks_created, 0,
        "no chunks should be created when provider missing"
    );

    {
        let db = noprov_conn.lock().unwrap();
        let chunks = count_rows(&db, "memory_chunks");
        assert_eq!(
            chunks, 0,
            "no memory_chunks rows should be inserted for skipped media"
        );
    }

    // ─── Arm C: Media WITH provider → embedding_source='gemini-multimodal' ─
    let mut server = mockito::Server::new_async().await;
    // Gemini multimodal returns native-width (e.g. 768). Indexer truncates/renormalises
    // into 384 dims for memory_vec fit; the embedding_source label is the discriminator.
    let native_embedding: Vec<f32> = (0..768).map(|i| ((i as f32) * 0.003).sin()).collect();
    let response_body = serde_json::json!({ "embedding": { "values": native_embedding } });

    let mock = server
        .mock(
            "POST",
            "/gemini/v1beta/models/gemini-embedding-001:embedContent",
        )
        .match_header("x-goog-api-key", "device-uuid-test-fake")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(response_body.to_string())
        .create_async()
        .await;

    let provider = Arc::new(GeminiMultimodalProvider::new(
        server.url(),
        "device-uuid-test-fake".to_string(),
        "gemini-embedding-001".to_string(),
    ));

    let mm_conn = setup_test_db();
    let mm_conn = Arc::new(Mutex::new(mm_conn));
    let mm_call_count = Arc::new(AtomicUsize::new(0));
    let mm_service = Arc::new(mock_embedding_service(
        Arc::clone(&mm_conn),
        Arc::clone(&mm_call_count),
    ));

    let mm_indexer = MemoryIndexer::new(Arc::clone(&mm_conn), mm_service)
        .with_multimodal_provider(provider);

    let mm_dir = tempfile::tempdir().unwrap();
    let mm_path = mm_dir.path().join("retro.png");
    std::fs::write(&mm_path, T25_PNG_BYTES).unwrap();

    let mm_result = mm_indexer
        .index_file(mm_path.to_str().unwrap(), Some("res_images"), "resource", "para")
        .expect("media index with provider should succeed");

    mock.assert_async().await;

    assert!(!mm_result.skipped, "media with provider should not be skipped");
    assert_eq!(
        mm_result.chunks_created, 1,
        "media file should produce exactly one chunk row"
    );

    {
        let db = mm_conn.lock().unwrap();
        let (src, model, path, text): (String, String, String, String) = db
            .query_row(
                "SELECT embedding_source, model, path, text FROM memory_chunks LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("multimodal row should exist");

        assert_eq!(
            src, "gemini-multimodal",
            "media chunk must be tagged embedding_source='gemini-multimodal', got {:?}",
            src
        );
        assert_eq!(model, "gemini-embedding-001");
        assert_eq!(path, mm_path.to_str().unwrap());
        assert_eq!(
            text, "retro.png",
            "media chunk text should be the filename (keyword-searchable)"
        );

        // Confirm a vec row was persisted at the truncated width.
        let vec_count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM memory_vec WHERE id IN (SELECT id FROM memory_chunks WHERE path = ?1)",
                [mm_path.to_str().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(vec_count, 1, "memory_vec should carry the truncated multimodal vector");
    }

    // Sanity check: the text arm did NOT leak a multimodal row, and the media arm did NOT
    // touch fastembed.
    let text_fastembed_calls = text_call_count.load(Ordering::SeqCst);
    let mm_fastembed_calls = mm_call_count.load(Ordering::SeqCst);
    assert!(
        text_fastembed_calls > 0,
        "text path must invoke fastembed ({} calls)",
        text_fastembed_calls
    );
    assert_eq!(
        mm_fastembed_calls, 0,
        "media path must NOT invoke fastembed (got {} calls)",
        mm_fastembed_calls
    );

    // Additional check: `detect_media_kind` of our media path is Image.
    assert_eq!(
        detect_media_kind(Path::new(mm_path.to_str().unwrap())),
        Some(MediaKind::Image)
    );

    eprintln!(
        "[T25] text embedding_source='fastembed' ({} fastembed calls), media \
         embedding_source='gemini-multimodal' via mocked proxy, no-provider skipped gracefully",
        text_fastembed_calls
    );
}

// ══════════════════════════════════════════════════════════════════════
// Group 6: ISS-20260418-001 End-to-end wiring (T26)
// Covers:
//   - Provider + indexer wired together via the .with_multimodal_provider
//     builder — the same surface used at the 3 production call sites
//     (commands/memory.rs memory_index_file/memory_index_all and
//      sidecar/cron_service.rs memoryChangesDetected).
//   - Three-table write consistency: memory_chunks (source label), memory_vec
//     (truncated 384-dim vector), memory_files (sha256 of raw bytes).
//   - Exactly one proxy POST issued per media file.
// ══════════════════════════════════════════════════════════════════════

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn t26_provider_indexer_wiring_end_to_end() {
    use orion_butler_lib::memory::indexer::MEMORY_VEC_DIMS;

    // Stand up a mockito proxy that returns a canned 768-float embedding.
    let mut server = mockito::Server::new_async().await;
    let native_embedding: Vec<f32> = (0..768).map(|i| ((i as f32) * 0.005).cos()).collect();
    let response_body = serde_json::json!({ "embedding": { "values": native_embedding } });

    let mock = server
        .mock(
            "POST",
            "/gemini/v1beta/models/gemini-embedding-001:embedContent",
        )
        .match_header("x-goog-api-key", "device-uuid-wiring-test")
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(response_body.to_string())
        .expect(1)
        .create_async()
        .await;

    // Build a real GeminiMultimodalProvider pointed at the mock proxy.
    let provider = Arc::new(GeminiMultimodalProvider::new(
        server.url(),
        "device-uuid-wiring-test".to_string(),
        "gemini-embedding-001".to_string(),
    ));

    // Set up DB + real EmbeddingService with a mock backing provider (the text
    // arm will never be exercised in this test, but the MemoryIndexer requires
    // an EmbeddingService to construct).
    let conn = setup_test_db();
    let conn = Arc::new(Mutex::new(conn));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(
        Arc::clone(&conn),
        Arc::clone(&call_count),
    ));

    // Construct the indexer using the same builder chain the 3 call sites use.
    let indexer = MemoryIndexer::new(Arc::clone(&conn), Arc::clone(&service))
        .with_multimodal_provider(Arc::clone(&provider));

    // Write a 1x1 PNG to a temp dir and index it.
    let dir = tempfile::tempdir().unwrap();
    let png_path = dir.path().join("wiring-test.png");
    std::fs::write(&png_path, T25_PNG_BYTES).unwrap();
    let png_path_str = png_path.to_str().unwrap();

    let result = indexer
        .index_file(png_path_str, None, "resource", "para")
        .expect("end-to-end wired media index should succeed");

    // Verify the mock was called exactly once (the .expect(1) above already enforces
    // the call count; mock.assert_async() verifies the expectation was met).
    mock.assert_async().await;

    // ── Assertion (a): memory_chunks row written with embedding_source='gemini-multimodal'.
    assert!(!result.skipped, "media file should not be skipped when provider wired");
    assert_eq!(result.chunks_created, 1, "exactly one chunk should be created");

    {
        let db = conn.lock().unwrap();
        let (src, path): (String, String) = db
            .query_row(
                "SELECT embedding_source, path FROM memory_chunks WHERE path = ?1 LIMIT 1",
                [png_path_str],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("memory_chunks row should exist for wired media");
        assert_eq!(
            src, "gemini-multimodal",
            "wired media chunk must be tagged gemini-multimodal"
        );
        assert_eq!(path, png_path_str);

        // ── Assertion (b): memory_vec row at the canonical MEMORY_VEC_DIMS width.
        // (sqlite-vec enforces the column width; a vec row existing at all means the
        // truncate+renormalize from 768 → MEMORY_VEC_DIMS succeeded.)
        let vec_count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM memory_vec WHERE id IN (SELECT id FROM memory_chunks WHERE path = ?1)",
                [png_path_str],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(vec_count, 1, "memory_vec should carry exactly one row at {} dims", MEMORY_VEC_DIMS);

        // ── Assertion (c): memory_files.hash matches the content hash of the raw bytes.
        // The indexer uses `hash_text(&String::from_utf8_lossy(&bytes))` for media delta
        // detection — mirror that here to assert the row was written with the correct hash.
        let expected_hash = hash_text(&String::from_utf8_lossy(T25_PNG_BYTES));
        let stored_hash: String = db
            .query_row(
                "SELECT hash FROM memory_files WHERE path = ?1",
                [png_path_str],
                |row| row.get(0),
            )
            .expect("memory_files row should exist for wired media");
        assert_eq!(
            stored_hash, expected_hash,
            "memory_files.hash must match sha256(raw bytes) for delta detection"
        );
    }

    // ── Assertion (d): fastembed was NOT touched on the media path.
    let fastembed_calls = call_count.load(Ordering::SeqCst);
    assert_eq!(
        fastembed_calls, 0,
        "wired media path must NOT invoke fastembed (got {} calls)",
        fastembed_calls
    );

    eprintln!(
        "[T26] ISS-20260418-001 wiring verified: provider → indexer → 3-table writes, \
         mockito received exactly 1 POST, fastembed untouched"
    );
}

// ============================================================================
// VAL-006b — PDF/HTML extraction routing (real node spawn, gated)
// ============================================================================

/// Resolve the test fixture path for `name` under `src-tauri/tests/fixtures/`.
/// The `cargo test` working dir for this binary is the crate root (`src-tauri`).
fn fixture_path(name: &str) -> std::path::PathBuf {
    std::path::PathBuf::from("tests").join("fixtures").join(name)
}

/// True iff the bundled/system node + the extraction helper are both resolvable
/// from this test environment. When false, the real-spawn integration test
/// SKIPS gracefully rather than failing (env-dependent: needs Node 22 + the
/// sidecar node_modules with unpdf/readdown installed).
fn extraction_env_available() -> bool {
    // helper path resolution depends on cwd == crate root; node binary depends
    // on bundled/system node being present. `node_extractor_available()` checks
    // both via the crate's own resolvers.
    orion_butler_lib::memory::indexer::node_extractor_available()
}

/// (routing) `index_file` dispatch keys off `detect_doc_kind` for PDF/HTML.
#[test]
fn val006b_doc_kind_dispatch_routing() {
    use std::path::Path;
    assert_eq!(detect_doc_kind(Path::new("paper.pdf")), Some(DocKind::Pdf));
    assert_eq!(detect_doc_kind(Path::new("page.html")), Some(DocKind::Html));
    assert_eq!(detect_doc_kind(Path::new("note.md")), None);
    // PDF is still a media kind, but the extraction branch runs FIRST in index_file.
    assert_eq!(detect_media_kind(Path::new("paper.pdf")), Some(MediaKind::Pdf));
}

/// (REAL spawn) A PDF + an HTML file dropped in a "Resource folder" have their
/// BODY TEXT extracted via the live node helper and become searchable via FTS,
/// embedded as LOCAL fastembed text. Gated: skips if node/helper unavailable.
#[test]
fn val006b_real_extraction_pdf_html_searchable() {
    if !extraction_env_available() {
        eprintln!(
            "[VAL-006b] SKIP real-extraction test: node binary or extract.mjs helper \
             not resolvable in this environment"
        );
        return;
    }

    let pdf = fixture_path("tiny_1page.pdf");
    let html = fixture_path("val006b_sample.html");
    assert!(pdf.exists(), "fixture PDF missing: {}", pdf.display());
    assert!(html.exists(), "fixture HTML missing: {}", html.display());

    let conn = Arc::new(Mutex::new(setup_test_db()));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));
    // NO multimodal provider — if the PDF took the cloud-raster media path it
    // would skip-with-warn (provider==None). It must take the extraction path.
    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    let pdf_str = pdf.to_string_lossy().to_string();
    let html_str = html.to_string_lossy().to_string();

    // Index the PDF (real node spawn → unpdf text → fastembed).
    let r_pdf = indexer
        .index_file(&pdf_str, Some("res_pdf"), "resource", "para")
        .expect("index PDF");
    assert!(!r_pdf.skipped, "PDF must be indexed via extraction (not skipped)");
    assert!(r_pdf.chunks_created >= 1, "PDF body produces >=1 chunk");

    // Index the HTML (real node spawn → readdown markdown → fastembed).
    let r_html = indexer
        .index_file(&html_str, Some("res_html"), "resource", "para")
        .expect("index HTML");
    assert!(!r_html.skipped, "HTML must be indexed via extraction");
    assert!(r_html.chunks_created >= 1, "HTML body produces >=1 chunk");

    {
        let c = conn.lock().unwrap();

        // PDF body ("Hello Orion PDF ...") embedded via LOCAL fastembed.
        let pdf_src: String = c
            .query_row(
                "SELECT embedding_source FROM memory_chunks WHERE path = ?1 LIMIT 1",
                [&pdf_str],
                |r| r.get(0),
            )
            .expect("PDF chunk row");
        assert_eq!(
            pdf_src, "fastembed",
            "PDF body must embed via LOCAL fastembed (NOT gemini-multimodal cloud-raster)"
        );

        // Extracted PDF BODY TEXT is searchable (the fixture text says "Orion").
        let pdf_hits: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'orion'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(pdf_hits >= 1, "extracted PDF body must be FTS-searchable");

        // HTML was CONVERTED to markdown, not indexed as raw markup: the body
        // word "hexapod" is searchable, and no raw "<html>" / "<li>" tags leaked.
        let html_hits: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'hexapod'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(html_hits >= 1, "converted HTML body must be FTS-searchable");

        let html_chunk: String = c
            .query_row(
                "SELECT text FROM memory_chunks WHERE path = ?1 LIMIT 1",
                [&html_str],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            !html_chunk.contains("<html") && !html_chunk.contains("<li>"),
            "HTML must be converted to markdown, not indexed as raw markup (got: {html_chunk})"
        );

        // The extraction cache was populated for BOTH docs.
        let cache_rows: i64 = c
            .query_row("SELECT COUNT(*) FROM extracted_text_cache", [], |r| r.get(0))
            .unwrap();
        assert!(cache_rows >= 2, "extraction cache populated for PDF + HTML (got {cache_rows})");
    }

    eprintln!(
        "[VAL-006b] REAL extraction verified: PDF+HTML → node helper → fastembed text → FTS searchable"
    );
}

/// (cache → no re-spawn) After a first index populates the extraction cache, a
/// re-index that bypasses the source-hash gate (memory_files row deleted) still
/// produces chunks WITHOUT adding a second cache row — the cached text is
/// reused. Gated on node availability. Proxy for "helper spawned at most once".
#[test]
fn val006b_real_extraction_cache_reused_on_reindex() {
    if !extraction_env_available() {
        eprintln!("[VAL-006b] SKIP cache-reuse test: extraction env unavailable");
        return;
    }

    let pdf = fixture_path("tiny_1page.pdf");
    assert!(pdf.exists());
    let pdf_str = pdf.to_string_lossy().to_string();

    let conn = Arc::new(Mutex::new(setup_test_db()));
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = Arc::new(mock_embedding_service(Arc::clone(&conn), Arc::clone(&call_count)));
    let indexer = MemoryIndexer::new(Arc::clone(&conn), service);

    // First index → spawns helper → caches text.
    let r1 = indexer.index_file(&pdf_str, None, "resource", "para").expect("first index");
    assert!(!r1.skipped && r1.chunks_created >= 1);
    let cache_after_1: i64 = conn
        .lock()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM extracted_text_cache", [], |r| r.get(0))
        .unwrap();
    assert_eq!(cache_after_1, 1, "exactly one cache row after first extraction");

    // Force re-entry into the extraction path by removing the source-hash gate row.
    conn.lock()
        .unwrap()
        .execute("DELETE FROM memory_files WHERE path = ?1", [&pdf_str])
        .unwrap();

    // Second index → source-hash gate misses → get_extracted_text CACHE HIT
    // (no second helper spawn) → still produces chunks.
    let r2 = indexer.index_file(&pdf_str, None, "resource", "para").expect("second index");
    assert!(!r2.skipped && r2.chunks_created >= 1, "re-index still indexes from cache");

    let cache_after_2: i64 = conn
        .lock()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM extracted_text_cache", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        cache_after_2, 1,
        "no new cache row on re-index — cached text reused (helper not re-spawned)"
    );
}
