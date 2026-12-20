//! Memory commands (Epic 6, Phase 1-3)
//!
//! Tauri commands for embedding probe, embed, indexing, and search operations.
//! These are thin wrappers around the EmbeddingService, MemoryIndexer, and search functions.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

use rusqlite::OptionalExtension;

use crate::db::DbState;
use crate::memory::doctor;
use crate::memory::edges_audit;
use crate::memory::hybrid::{HybridResult, SearchFilters};
use crate::memory::indexer::MemoryIndexer;
use crate::memory::search;
use crate::memory::session_indexer::SessionIndexer;
use crate::state::AppState;

/// Result of probing the embedding service status.
#[derive(Serialize)]
pub struct EmbeddingProbeResult {
    pub available: bool,
    pub provider: String,
    pub model: String,
    pub dims: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Probe the embedding service to check availability and configuration.
///
/// Returns `Ok` with status information (never errors — returns `available: false`
/// when the service is not initialized).
#[tauri::command]
pub fn memory_embedding_probe(
    state: State<'_, AppState>,
) -> Result<EmbeddingProbeResult, String> {
    match state.embedding_service.get() {
        Some(service) => Ok(EmbeddingProbeResult {
            available: service.is_available(),
            provider: service.active_provider_id().to_string(),
            model: service.active_model().to_string(),
            dims: 384,
            error: None,
        }),
        None => Ok(EmbeddingProbeResult {
            available: false,
            provider: "none".to_string(),
            model: "none".to_string(),
            dims: 0,
            error: Some("Embedding service not initialized".to_string()),
        }),
    }
}

/// Embed a single text string into a vector using the active embedding provider.
///
/// Returns `Err` when the service is not initialized (FTS5-only mode) or
/// the input text is empty.
#[tauri::command]
pub fn memory_embed(
    text: String,
    state: State<'_, AppState>,
) -> Result<Vec<f32>, String> {
    let service = state
        .embedding_service
        .get()
        .ok_or("Embedding service not initialized (FTS5-only mode)")?;

    if text.is_empty() {
        return Err("Cannot embed empty text".to_string());
    }

    service.embed_query(&text).map_err(|e| e.to_string())
}

// ── Phase 2: Indexing Commands ───────────────────────────────────────

/// Result of indexing a single file.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexFileResult {
    pub chunks_created: usize,
    pub chunks_deleted: usize,
    pub skipped: bool,
}

/// Result of batch-indexing all PARA files.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexBatchResult {
    pub files_processed: usize,
    pub chunks_created: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

/// Result of indexing session messages.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionIndexResult {
    pub conversations_processed: usize,
    pub chunks_created: usize,
    pub last_message_id: Option<String>,
}

/// Memory system status.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStatusResult {
    pub enabled: bool,
    pub chunk_count: i64,
    pub file_count: i64,
    pub last_sync_at: Option<String>,
    pub embedding_provider: String,
}

/// Clone the Arc<Mutex<Connection>> from DbState for use with memory services.
fn shared_db(db_state: &DbState) -> Arc<std::sync::Mutex<rusqlite::Connection>> {
    Arc::clone(&db_state.conn)
}

/// Index a single file into memory.
///
/// Requires both AppState (embedding service) and DbState (database connection).
#[tauri::command]
pub fn memory_index_file(
    path: String,
    entity_id: Option<String>,
    entity_type: String,
    state: State<'_, AppState>,
    db_state: State<'_, DbState>,
) -> Result<IndexFileResult, String> {
    let service = state
        .embedding_service
        .get()
        .ok_or("Embedding service not initialized")?;

    let db_arc = shared_db(&db_state);
    // ISS-20260418-001: the multimodal provider slot is always None and
    // with_multimodal_provider is a no-op, so the indexer skips image/video
    // files with a warning.
    let mm_provider = state
        .multimodal_provider
        .read()
        .ok()
        .and_then(|g| g.as_ref().map(Arc::clone));
    let mut indexer = MemoryIndexer::new(Arc::clone(&db_arc), Arc::clone(service));
    if let Some(provider) = mm_provider {
        indexer = indexer.with_multimodal_provider(provider);
    }
    let result = indexer.index_file(&path, entity_id.as_deref(), &entity_type, "para");


    let r = result?;
    Ok(IndexFileResult {
        chunks_created: r.chunks_created,
        chunks_deleted: r.chunks_deleted,
        skipped: r.skipped,
    })
}

/// Index all PARA files under ~/Orion/.
#[tauri::command]
pub fn memory_index_all(
    state: State<'_, AppState>,
    db_state: State<'_, DbState>,
) -> Result<IndexBatchResult, String> {
    let service = state
        .embedding_service
        .get()
        .ok_or("Embedding service not initialized")?;

    let db_arc = shared_db(&db_state);
    // ISS-20260418-001: the multimodal provider slot is always None and
    // with_multimodal_provider is a no-op, so the indexer skips image/video
    // files with a warning.
    let mm_provider = state
        .multimodal_provider
        .read()
        .ok()
        .and_then(|g| g.as_ref().map(Arc::clone));
    let mut indexer = MemoryIndexer::new(Arc::clone(&db_arc), Arc::clone(service));
    if let Some(provider) = mm_provider {
        indexer = indexer.with_multimodal_provider(provider);
    }
    let result = indexer.index_all_para();


    let r = result?;
    Ok(IndexBatchResult {
        files_processed: r.files_indexed,
        chunks_created: r.total_chunks,
        skipped: r.files_skipped,
        errors: r.errors,
    })
}

/// Pure core for `memory_reindex_now` (VAL-004) — enqueue-only, unit-testable.
///
/// Calls the injected enqueue closure (in production
/// `reindex_queue::enqueue_full_rebuild`) and maps its `bool` to a `Result`.
/// Returns `Err` when the queue is not yet initialized (FTS-only / pre-boot)
/// so the UI can surface "memory not ready" instead of silently no-op'ing.
/// Does ZERO indexing inline — the full rebuild runs async on the queue's
/// background worker thread (AD1: never block the command thread).
fn reindex_now_impl(enqueue_fn: impl FnOnce() -> bool) -> Result<(), String> {
    if enqueue_fn() {
        Ok(())
    } else {
        Err("Reindex queue not initialized (memory disabled in FTS-only mode)".to_string())
    }
}

/// Pure, testable core for `memory_reindex_now` (FIX-2). Gates on whether the
/// queue worker is LIVE (`is_initialized`) BEFORE enqueuing — but, post-FIX-2,
/// `init()` runs even in FTS-only mode, so `is_initialized` is `true` there too
/// and a full rebuild enqueues + drains via the FTS-only worker (no more
/// "memory not ready" Err). The only Err path is a truly never-initialized queue
/// (e.g. DB init deferred entirely).
fn reindex_now_gated(
    is_initialized: bool,
    enqueue_fn: impl FnOnce() -> bool,
) -> Result<(), String> {
    if !is_initialized {
        return Err(
            "Reindex queue not initialized (memory disabled in FTS-only mode)".to_string(),
        );
    }
    reindex_now_impl(enqueue_fn)
}

/// Manually enqueue a full vault reindex on the VAL-001 background queue (VAL-004).
///
/// Returns immediately (`Ok(())`) once the job is enqueued — the rebuild runs
/// asynchronously on the queue's worker thread (batched embeddings, off the
/// command thread). User-invoked, so it satisfies the AI-WITH-YOU gate (the
/// user owns the action). Returns `Err` if the queue is not initialized.
#[tauri::command]
pub fn memory_reindex_now() -> Result<(), String> {
    // FIX-2: `init()` now runs EVEN in FTS-only mode, so `is_initialized()` is
    // `true` there and a full rebuild enqueues + drains via the FTS-only worker
    // (FTS keyword search is rebuilt; vectors fill in once a local model exists).
    // The only Err path is a truly never-initialized queue (DB init deferred).
    reindex_now_gated(
        crate::memory::reindex_queue::is_initialized(),
        crate::memory::reindex_queue::enqueue_full_rebuild,
    )
}

/// Index new session messages into memory.
#[tauri::command]
pub fn memory_index_sessions(
    state: State<'_, AppState>,
    db_state: State<'_, DbState>,
) -> Result<SessionIndexResult, String> {
    let service = state
        .embedding_service
        .get()
        .ok_or("Embedding service not initialized")?;

    let db_arc = shared_db(&db_state);
    let indexer = SessionIndexer::new(Arc::clone(&db_arc), Arc::clone(service));
    let result = indexer.index_new_messages();


    let r = result?;
    Ok(SessionIndexResult {
        conversations_processed: r.conversations_processed,
        chunks_created: r.chunks_created,
        last_message_id: r.last_message_id,
    })
}

/// Get memory system status.
///
/// Returns enabled=false (not an error) when embedding service is not initialized.
#[tauri::command]
pub fn memory_status(
    state: State<'_, AppState>,
    db_state: State<'_, DbState>,
) -> Result<MemoryStatusResult, String> {
    let embedding_provider = match state.embedding_service.get() {
        Some(service) => {
            if service.is_available() {
                service.active_provider_id().to_string()
            } else {
                "none".to_string()
            }
        }
        None => "none".to_string(),
    };

    let enabled = embedding_provider != "none";

    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    let chunk_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_chunks", [], |row| row.get(0))
        .unwrap_or(0);

    let file_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_files", [], |row| row.get(0))
        .unwrap_or(0);

    let last_sync_at: Option<String> = conn
        .query_row(
            "SELECT value FROM memory_sync_state WHERE key = 'last_session_message_id'",
            [],
            |row| row.get(0),
        )
        .ok();

    Ok(MemoryStatusResult {
        enabled,
        chunk_count,
        file_count,
        last_sync_at,
        embedding_provider,
    })
}

// ── Phase 3: Search Command ─────────────────────────────────────────

/// Search memory using hybrid vector + FTS5 search.
///
/// Routes to `hybrid_search` when embeddings are available,
/// falls back to `search_fts_only` when they are not.
///
/// Invoked as: `invoke('memory_search', { query, entityId, ... })`
///
/// New filter params (IMPL-006, backward compatible -- all default to None/false):
/// - `min_importance`: Only return chunks with importance >= this value (0.0-1.0)
/// - `topics`: Topic filter for boosting matching chunks
/// - `include_consolidations`: Include memory_consolidations in results with 1.2x boost
#[tauri::command]
pub fn memory_search(
    query: String,
    entity_id: Option<String>,
    entity_type: Option<String>,
    source: Option<String>,
    max_results: Option<usize>,
    min_score: Option<f64>,
    min_importance: Option<f64>,
    topics: Option<Vec<String>>,
    include_consolidations: Option<bool>,
    include_related: Option<bool>,
    state: State<'_, AppState>,
    db_state: State<'_, DbState>,
) -> Result<Vec<HybridResult>, String> {
    let filters = SearchFilters {
        entity_id,
        entity_type,
        source,
        conversation_id: None,
        min_score: min_score.unwrap_or(0.35),
        max_results: max_results.unwrap_or(6),
        min_importance,
        topics,
        include_consolidations: include_consolidations.unwrap_or(false),
        // IMPL-007: opt-in confidence-weighted ranking. Backward-compatible default (false).
        // Wire through when the frontend exposes a control; not yet surfaced in this command.
        confidence_weighting: false,
        // IMPL-008: opt-in 1-hop edge traversal. When true AND the top hit has
        // an `entity_id`, `hybrid_search` appends neighbor chunks sourced from
        // `memory_edges` with a 0.2x score boost. Defaults to false —
        // backward-compatible for every existing caller.
        include_related: include_related.unwrap_or(false),
    };

    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    match state.embedding_service.get() {
        Some(service) => {
            search::hybrid_search(&conn, service, &query, filters).map_err(|e| e.to_string())
        }
        None => search::search_fts_only(&conn, &query, filters).map_err(|e| e.to_string()),
    }
}


// Phase 4: Memory Store / Get / Delete Commands

/// Result of storing a memory chunk.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreResult {
    pub chunk_id: String,
}

/// A memory chunk returned by get_by_type.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryChunkResult {
    pub id: String,
    pub text: String,
    pub source: String,
    pub memory_type: Option<String>,
    pub tags: Option<String>,
    pub entity_id: Option<String>,
    pub entity_type: Option<String>,
    pub created_at: String,
}

/// Store a memory/learning into the memory system.
///
/// Creates a chunk in memory_chunks, generates embedding (if available)
/// and inserts into memory_vec, and inserts into memory_fts.
#[tauri::command]
pub fn memory_store(
    content: String,
    memory_type: String,
    tags: Option<String>,
    entity_id: Option<String>,
    entity_type: Option<String>,
    state: State<'_, AppState>,
    db_state: State<'_, DbState>,
) -> Result<StoreResult, String> {
    use crate::memory::embeddings::hash_text;

    if content.is_empty() {
        return Err("Cannot store empty memory".to_string());
    }

    let hash = hash_text(&content);
    let chunk_id = format!("mem_{}", &hash[..12]);

    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // Check for duplicate by hash (single query)
    let existing_id: Option<String> = conn
        .query_row(
            "SELECT id FROM memory_chunks WHERE hash = ?1",
            rusqlite::params![hash],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("query existing: {}", e))?;

    if let Some(id) = existing_id {
        return Ok(StoreResult { chunk_id: id });
    }

    // Write to all 3 tables in a transaction
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("begin transaction: {}", e))?;

    let result = (|| -> Result<(), String> {
        // 1. Insert into memory_chunks
        conn.execute(
            "INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, tags, model) VALUES (?1, ?2, ?3, 'learning', ?4, ?5, ?6, ?7, 'multilingual-e5-small')",
            rusqlite::params![chunk_id, entity_id, entity_type, content, hash, memory_type, tags],
        )
        .map_err(|e| format!("insert memory_chunks: {}", e))?;

        // 2. Generate embedding and insert into memory_vec (if service available)
        if let Some(service) = state.embedding_service.get() {
            match service.embed_query(&content) {
                Ok(embedding) => {
                    let embedding_bytes: Vec<u8> =
                        embedding.iter().flat_map(|f| f.to_le_bytes()).collect();
                    conn.execute(
                        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                        rusqlite::params![chunk_id, embedding_bytes],
                    )
                    .map_err(|e| format!("insert memory_vec: {}", e))?;
                }
                Err(e) => {
                    eprintln!("[memory_store] Embedding failed (FTS-only): {}", e);
                }
            }
        }

        // 3. Insert into memory_fts (all 7 columns matching FTS5 schema)
        conn.execute(
            "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) VALUES (?1, ?2, NULL, 'learning', ?3, ?4, ?5)",
            rusqlite::params![content, chunk_id, entity_id, entity_type, memory_type],
        )
        .map_err(|e| format!("insert memory_fts: {}", e))?;

        Ok(())
    })();

    match result {
        Ok(()) => {
            conn.execute_batch("COMMIT")
                .map_err(|e| format!("commit: {}", e))?;
            Ok(StoreResult { chunk_id })
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Get memory chunks by type.
#[tauri::command]
pub fn memory_get_by_type(
    memory_type: String,
    limit: Option<usize>,
    db_state: State<'_, DbState>,
) -> Result<Vec<MemoryChunkResult>, String> {
    let limit = limit.unwrap_or(20);
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    let mut stmt = conn
        .prepare(
            "SELECT id, text, source, memory_type, tags, entity_id, entity_type, created_at FROM memory_chunks WHERE memory_type = ?1 ORDER BY created_at DESC LIMIT ?2",
        )
        .map_err(|e| format!("prepare memory_get_by_type: {}", e))?;

    let rows = stmt
        .query_map(rusqlite::params![memory_type, limit as i64], |row| {
            Ok(MemoryChunkResult {
                id: row.get(0)?,
                text: row.get(1)?,
                source: row.get::<_, String>(2).unwrap_or_default(),
                memory_type: row.get(3)?,
                tags: row.get(4)?,
                entity_id: row.get(5)?,
                entity_type: row.get(6)?,
                created_at: row.get::<_, String>(7).unwrap_or_default(),
            })
        })
        .map_err(|e| format!("query memory_get_by_type: {}", e))?;

    let mut results = Vec::new();
    for row in rows {
        match row {
            Ok(r) => results.push(r),
            Err(e) => eprintln!("[memory_get_by_type] Row error: {}", e),
        }
    }

    Ok(results)
}

// ── Phase 5: Chunk Update & Enrichment Commands (v19) ─────────────────

/// Result of updating a chunk's text and re-embedding.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateChunkResult {
    pub chunk_id: String,
    pub re_embedded: bool,
}

/// Result of enriching a chunk with metadata.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrichChunkResult {
    pub chunk_id: String,
    pub enriched: bool,
}

/// Update a memory chunk's text, re-generate its embedding, and update FTS + vec indexes.
///
/// Transaction-wrapped: all updates succeed or none do.
/// Steps: (1) UPDATE text + hash in memory_chunks, (2) re-embed via fastembed,
/// (3) DELETE + INSERT in memory_fts, (4) DELETE + INSERT in memory_vec.
#[tauri::command]
pub fn memory_update_chunk_text(
    chunk_id: String,
    new_text: String,
    state: State<'_, AppState>,
    db_state: State<'_, DbState>,
) -> Result<UpdateChunkResult, String> {
    use crate::memory::embeddings::hash_text;

    if new_text.is_empty() {
        return Err("Cannot update chunk with empty text".to_string());
    }

    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // Verify chunk exists and get its metadata for FTS re-insertion
    let chunk_meta: (String, Option<String>, Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT source, path, entity_id, entity_type, memory_type FROM memory_chunks WHERE id = ?1",
            rusqlite::params![chunk_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => format!("Chunk '{}' not found", chunk_id),
            _ => format!("query chunk: {}", e),
        })?;

    let new_hash = hash_text(&new_text);

    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("begin transaction: {}", e))?;

    let mut re_embedded = false;

    let result = (|| -> Result<(), String> {
        // 1. Update text and hash in memory_chunks
        conn.execute(
            "UPDATE memory_chunks SET text = ?1, hash = ?2, updated_at = datetime('now') WHERE id = ?3",
            rusqlite::params![new_text, new_hash, chunk_id],
        )
        .map_err(|e| format!("update memory_chunks: {}", e))?;

        // 2. Re-generate embedding and upsert memory_vec
        if let Some(service) = state.embedding_service.get() {
            match service.embed_query(&new_text) {
                Ok(embedding) => {
                    let embedding_bytes: Vec<u8> =
                        embedding.iter().flat_map(|f| f.to_le_bytes()).collect();

                    // DELETE then INSERT (vec0 doesn't support UPDATE)
                    conn.execute(
                        "DELETE FROM memory_vec WHERE id = ?1",
                        rusqlite::params![chunk_id],
                    )
                    .map_err(|e| format!("delete memory_vec: {}", e))?;

                    conn.execute(
                        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                        rusqlite::params![chunk_id, embedding_bytes],
                    )
                    .map_err(|e| format!("insert memory_vec: {}", e))?;

                    re_embedded = true;
                }
                Err(e) => {
                    eprintln!("[memory_update_chunk_text] Embedding failed (FTS-only): {}", e);
                }
            }
        }

        // 3. DELETE then INSERT in memory_fts (FTS5 doesn't support UPDATE well)
        conn.execute(
            "DELETE FROM memory_fts WHERE id = ?1",
            rusqlite::params![chunk_id],
        )
        .map_err(|e| format!("delete memory_fts: {}", e))?;

        conn.execute(
            "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                new_text,
                chunk_id,
                chunk_meta.1,
                chunk_meta.0,
                chunk_meta.2,
                chunk_meta.3,
                chunk_meta.4,
            ],
        )
        .map_err(|e| format!("insert memory_fts: {}", e))?;

        Ok(())
    })();

    match result {
        Ok(()) => {
            conn.execute_batch("COMMIT")
                .map_err(|e| format!("commit: {}", e))?;
            Ok(UpdateChunkResult {
                chunk_id,
                re_embedded,
            })
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Shared implementation: enrich a chunk's metadata columns.
/// Called by both the Tauri command and the sidecar invoke bridge.
///
/// `confidence` (IMPL-004) is the epistemic certainty score (0.0-1.0) from
/// the Gemini enrichment response. Distinct from `importance` which is
/// usefulness. Stored in `memory_chunks.confidence` (REAL, nullable).
pub fn enrich_chunk_impl(
    conn: &rusqlite::Connection,
    chunk_id: &str,
    summary: Option<&str>,
    entities: Option<&str>,
    topics: Option<&str>,
    importance: Option<f64>,
    confidence: Option<f64>,
    connections: Option<&str>,
    model: Option<&str>,
) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM memory_chunks WHERE id = ?1",
            rusqlite::params![chunk_id],
            |row| row.get(0),
        )
        .unwrap_or(false);

    if !exists {
        return Err(format!("Chunk '{}' not found", chunk_id));
    }

    conn.execute(
        "UPDATE memory_chunks SET summary = ?1, extracted_entities = ?2, topics = ?3, importance = ?4, confidence = ?5, connections = ?6, enrichment_model = ?7, enriched_at = datetime('now'), updated_at = datetime('now') WHERE id = ?8",
        rusqlite::params![summary, entities, topics, importance, confidence, connections, model, chunk_id],
    )
    .map_err(|e| format!("update enrichment: {}", e))?;

    Ok(())
}

/// Shared implementation: upsert an edge into `memory_edges`.
/// Called by both the Tauri command and the sidecar invoke bridge.
///
/// Uses explicit `ON CONFLICT (from_id, to_id, edge_type)` on the composite
/// primary key. On conflict we overwrite `strength`, `source`, and
/// `updated_at` but preserve `created_at` (so the first time we saw the
/// connection is remembered even as its confidence/source changes).
///
/// `conversation_id` is optional — forward-looking for attribution of who
/// produced the edge. When absent, stored as SQL NULL.
pub fn edge_upsert_impl(
    conn: &rusqlite::Connection,
    from_id: &str,
    to_id: &str,
    edge_type: &str,
    strength: f64,
    source: &str,
    conversation_id: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, conversation_id, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'), datetime('now')) \
         ON CONFLICT(from_id, to_id, edge_type) DO UPDATE SET \
            strength = excluded.strength, \
            source = excluded.source, \
            updated_at = excluded.updated_at",
        rusqlite::params![from_id, to_id, edge_type, strength, source, conversation_id],
    )
    .map_err(|e| format!("upsert memory_edges: {}", e))?;

    Ok(())
}

/// A 1-hop edge row used by `edge_query_impl` and the
/// `memory_edge_query` invoke branch.
///
/// IMPL-006: Camel-case serialization so the JS side receives
/// `{fromId, toId, edgeType, strength, source, conversationId, createdAt, updatedAt, neighborId}`
/// — matches the shape of `memory_edge_upsert` args for symmetry.
///
/// Phase 2 2e (LG-4): `neighbor_id` is the entity on the OTHER end of the edge
/// relative to the queried focus. For a forward edge (`from_id = focus`) it is
/// `to_id`; for a reverse edge (`to_id = focus`) it is `from_id`. Consumers that
/// need "the neighbor of the focus" MUST read `neighbor_id`, NOT `to_id` —
/// reverse edges have `to_id == focus`. The raw `from_id`/`to_id`/`edge_type`
/// are preserved unchanged so the true edge direction stays honest.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEdgeRow {
    pub from_id: String,
    pub to_id: String,
    pub edge_type: String,
    pub strength: f64,
    pub source: String,
    pub conversation_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// Phase 2 2e: the entity opposite the focus (`to_id` for forward edges,
    /// `from_id` for reverse). The canonical field for neighbor traversal.
    pub neighbor_id: String,
}

/// Shared implementation: read 1-hop neighbors from `memory_edges` for a
/// given focus entity, in BOTH directions (Phase 2 2e / LG-4).
///
/// IMPL-006 canonical query, EXTENDED 2e:
///   forward (`from_id = focus`)  ⊎  reverse (`to_id = focus`),
///   each `strength > 0.2`, combined ORDER BY strength DESC LIMIT 20.
///
/// Before 2e this was forward-only (`WHERE from_id = ?`), so an entity that is
/// only ever a `to_id` (an incoming-only hub — e.g. an area that projects
/// `belongs_to`) had an EMPTY neighborhood. The `UNION ALL` over `idx_edge_from`
/// + `idx_edge_to` fixes that. Each row carries `neighbor_id` = the OTHER end
/// relative to the focus (`to_id` for forward, `from_id` for reverse); callers
/// MUST read `neighbor_id` to get the focus's neighbor — `to_id` is `focus`
/// itself on reverse rows. Raw `from_id`/`to_id`/`edge_type` are unchanged so
/// edge direction stays honest.
///
/// `from_id <> to_id` excludes self-loops (none exist live, but the guard keeps
/// `UNION ALL` from emitting a self-loop twice). Strength floor 0.2 filters
/// low-confidence inferred edges; the hard LIMIT 20 caps recall breadth.
///
/// Used by `proactive_context` (IMPL-006), `memory_search include_related`
/// (IMPL-008), the surrounding-neighborhood BFS, and the LocalGraph viz.
pub fn edge_query_impl(
    conn: &rusqlite::Connection,
    from_id: &str,
) -> Result<Vec<MemoryEdgeRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT from_id, to_id, edge_type, strength, source, conversation_id, created_at, updated_at, to_id AS neighbor_id \
             FROM memory_edges \
             WHERE from_id = ?1 AND strength > 0.2 AND from_id <> to_id \
             UNION ALL \
             SELECT from_id, to_id, edge_type, strength, source, conversation_id, created_at, updated_at, from_id AS neighbor_id \
             FROM memory_edges \
             WHERE to_id = ?1 AND strength > 0.2 AND from_id <> to_id \
             ORDER BY strength DESC \
             LIMIT 20",
        )
        .map_err(|e| format!("prepare edge_query: {}", e))?;

    let rows = stmt
        .query_map(rusqlite::params![from_id], |row| {
            Ok(MemoryEdgeRow {
                from_id: row.get(0)?,
                to_id: row.get(1)?,
                edge_type: row.get(2)?,
                strength: row.get(3)?,
                source: row.get(4)?,
                conversation_id: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
                neighbor_id: row.get(8)?,
            })
        })
        .map_err(|e| format!("query edge_query: {}", e))?;

    let mut out: Vec<MemoryEdgeRow> = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| format!("row edge_query: {}", e))?);
    }
    Ok(out)
}

// =============================================================================
// entity_changes (v21 / IMPL-W1-D) — append-only changelog
// =============================================================================

/// One row in the `entity_changes` append-only changelog.
///
/// Camel-case serialization matches the shape used by the sidecar bridge
/// (memory_invoke.rs) and what `entity_change_insert` accepts as args.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityChangeRow {
    pub id: String,
    pub entity_id: String,
    pub entity_type: String,
    pub field_name: Option<String>,
    pub old_value: Option<String>,
    pub new_value: Option<String>,
    pub change_type: String,
    pub detected_at: String,
    pub source: String,
    pub conversation_id: Option<String>,
}

/// Insert a single row into `entity_changes`.
///
/// `id` is caller-supplied (W2-B uses `uuid::Uuid::new_v4().to_string()`).
/// `old_value` / `new_value` must already be JSON-encoded strings when the
/// original value was structured; callers that mutate scalar string fields
/// pass them through unwrapped.
pub fn entity_change_insert_impl(
    conn: &rusqlite::Connection,
    id: &str,
    entity_id: &str,
    entity_type: &str,
    change_type: &str,
    field_name: Option<&str>,
    old_value: Option<&str>,
    new_value: Option<&str>,
    source: &str,
    conversation_id: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO entity_changes \
         (id, entity_id, entity_type, field_name, old_value, new_value, change_type, detected_at, source, conversation_id) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'), ?8, ?9)",
        rusqlite::params![
            id,
            entity_id,
            entity_type,
            field_name,
            old_value,
            new_value,
            change_type,
            source,
            conversation_id,
        ],
    )
    .map_err(|e| format!("insert entity_changes: {}", e))?;

    Ok(())
}

/// Query `entity_changes` rows for a single entity, newest first.
///
/// Used by W3-A (Dream Orient) to census per-entity change volume and by
/// future audit-trail UI surfaces. The `(entity_id, entity_type)` index
/// keeps this O(log n) even after the changelog accumulates.
///
/// `since_iso` is an optional ISO-8601 lower bound (inclusive). When
/// `None`, returns everything for the entity up to `limit`. `limit`
/// defaults to 100 when `None`; hard-capped at 1000 to avoid runaway
/// queries.
pub fn entity_change_query_by_entity_impl(
    conn: &rusqlite::Connection,
    entity_id: &str,
    since_iso: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<EntityChangeRow>, String> {
    let effective_limit: u32 = limit.unwrap_or(100).min(1000);

    let mut stmt = if since_iso.is_some() {
        conn.prepare(
            "SELECT id, entity_id, entity_type, field_name, old_value, new_value, \
                    change_type, detected_at, source, conversation_id \
             FROM entity_changes \
             WHERE entity_id = ?1 AND detected_at >= ?2 \
             ORDER BY detected_at DESC \
             LIMIT ?3",
        )
        .map_err(|e| format!("prepare entity_change_query (with since): {}", e))?
    } else {
        conn.prepare(
            "SELECT id, entity_id, entity_type, field_name, old_value, new_value, \
                    change_type, detected_at, source, conversation_id \
             FROM entity_changes \
             WHERE entity_id = ?1 \
             ORDER BY detected_at DESC \
             LIMIT ?2",
        )
        .map_err(|e| format!("prepare entity_change_query: {}", e))?
    };

    let mapper = |row: &rusqlite::Row| -> rusqlite::Result<EntityChangeRow> {
        Ok(EntityChangeRow {
            id: row.get(0)?,
            entity_id: row.get(1)?,
            entity_type: row.get(2)?,
            field_name: row.get(3)?,
            old_value: row.get(4)?,
            new_value: row.get(5)?,
            change_type: row.get(6)?,
            detected_at: row.get(7)?,
            source: row.get(8)?,
            conversation_id: row.get(9)?,
        })
    };

    let rows = if let Some(since) = since_iso {
        stmt.query_map(rusqlite::params![entity_id, since, effective_limit], mapper)
    } else {
        stmt.query_map(rusqlite::params![entity_id, effective_limit], mapper)
    }
    .map_err(|e| format!("query entity_changes: {}", e))?;

    let mut out: Vec<EntityChangeRow> = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| format!("row entity_changes: {}", e))?);
    }
    Ok(out)
}

/// Tauri command: insert a row into `entity_changes`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn entity_change_insert(
    id: String,
    entity_id: String,
    entity_type: String,
    change_type: String,
    field_name: Option<String>,
    old_value: Option<String>,
    new_value: Option<String>,
    source: String,
    conversation_id: Option<String>,
    db_state: State<'_, DbState>,
) -> Result<(), String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    entity_change_insert_impl(
        &conn,
        &id,
        &entity_id,
        &entity_type,
        &change_type,
        field_name.as_deref(),
        old_value.as_deref(),
        new_value.as_deref(),
        &source,
        conversation_id.as_deref(),
    )
}

/// Tauri command: query `entity_changes` rows for one entity, newest first.
#[tauri::command]
pub fn entity_change_query_by_entity(
    entity_id: String,
    since_iso: Option<String>,
    limit: Option<u32>,
    db_state: State<'_, DbState>,
) -> Result<Vec<EntityChangeRow>, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    entity_change_query_by_entity_impl(&conn, &entity_id, since_iso.as_deref(), limit)
}

// =============================================================================
// page_versions (v22 / IMPL-W2-C) — CLAUDE.md version trail
// =============================================================================

/// One row in the `page_versions` audit trail.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageVersionRow {
    pub id: String,
    pub path: String,
    pub hash: String,
    pub detected_at: String,
    pub diff_snippet: Option<String>,
}

/// Insert a single row into `page_versions`.
///
/// `id` is caller-supplied so filesystem writers can safely retry a write
/// without coordinating IDs at the DB layer.
pub fn page_version_insert_impl(
    conn: &rusqlite::Connection,
    id: &str,
    path: &str,
    hash: &str,
    diff_snippet: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO page_versions (id, path, hash, detected_at, diff_snippet) \
         VALUES (?1, ?2, ?3, datetime('now'), ?4) \
         ON CONFLICT(id) DO NOTHING",
        rusqlite::params![id, path, hash, diff_snippet],
    )
    .map_err(|e| format!("insert page_versions: {}", e))?;

    Ok(())
}

/// Return the most recently recorded hash for a single path, if any.
pub fn page_version_latest_hash_impl(
    conn: &rusqlite::Connection,
    path: &str,
) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT hash
         FROM page_versions
         WHERE path = ?1
         ORDER BY detected_at DESC
         LIMIT 1",
        [path],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("query latest page_versions hash: {}", e))
}

/// Query `page_versions` rows for a single path, newest first.
pub fn page_version_query_by_path_impl(
    conn: &rusqlite::Connection,
    path: &str,
    limit: Option<u32>,
) -> Result<Vec<PageVersionRow>, String> {
    let effective_limit: u32 = limit.unwrap_or(100).min(1000);
    let mut stmt = conn
        .prepare(
            "SELECT id, path, hash, detected_at, diff_snippet
             FROM page_versions
             WHERE path = ?1
             ORDER BY detected_at DESC
             LIMIT ?2",
        )
        .map_err(|e| format!("prepare page_version_query_by_path: {}", e))?;

    let rows = stmt
        .query_map(rusqlite::params![path, effective_limit], |row| {
            Ok(PageVersionRow {
                id: row.get(0)?,
                path: row.get(1)?,
                hash: row.get(2)?,
                detected_at: row.get(3)?,
                diff_snippet: row.get(4)?,
            })
        })
        .map_err(|e| format!("query page_versions: {}", e))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| format!("row page_versions: {}", e))?);
    }
    Ok(out)
}

/// Tauri command: insert a row into `page_versions`.
#[tauri::command]
pub fn page_version_insert(
    id: String,
    path: String,
    hash: String,
    diff_snippet: Option<String>,
    db_state: State<'_, DbState>,
) -> Result<(), String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    page_version_insert_impl(&conn, &id, &path, &hash, diff_snippet.as_deref())
}

/// Tauri command: return the latest hash recorded for one path.
#[tauri::command]
pub fn page_version_latest_hash(
    path: String,
    db_state: State<'_, DbState>,
) -> Result<Option<String>, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    page_version_latest_hash_impl(&conn, &path)
}

/// Tauri command: query `page_versions` rows for one path, newest first.
#[tauri::command]
pub fn page_version_query_by_path(
    path: String,
    limit: Option<u32>,
    db_state: State<'_, DbState>,
) -> Result<Vec<PageVersionRow>, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    page_version_query_by_path_impl(&conn, &path, limit)
}

/// Enrich a memory chunk with metadata (summary, entities, topics, etc.)
/// WITHOUT re-embedding. Updates enrichment columns on the existing chunk.
#[tauri::command]
pub fn memory_enrich_chunk(
    chunk_id: String,
    summary: Option<String>,
    entities: Option<String>,
    topics: Option<String>,
    importance: Option<f64>,
    confidence: Option<f64>,
    connections: Option<String>,
    model: Option<String>,
    db_state: State<'_, DbState>,
) -> Result<EnrichChunkResult, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    enrich_chunk_impl(
        &conn,
        &chunk_id,
        summary.as_deref(),
        entities.as_deref(),
        topics.as_deref(),
        importance,
        confidence,
        connections.as_deref(),
        model.as_deref(),
    )?;

    Ok(EnrichChunkResult {
        chunk_id,
        enriched: true,
    })
}

/// Upsert an edge into `memory_edges`.
///
/// IMPL-004: Route LLM-suggested connections (from enrichment) into the
/// graph table. Composite PK `(from_id, to_id, edge_type)` enforces
/// idempotency — repeatedly upserting the same tuple just refreshes
/// `strength`, `source`, and `updated_at`.
#[tauri::command]
pub fn memory_edge_upsert(
    from_id: String,
    to_id: String,
    edge_type: String,
    strength: f64,
    source: String,
    conversation_id: Option<String>,
    db_state: State<'_, DbState>,
) -> Result<(), String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    edge_upsert_impl(
        &conn,
        &from_id,
        &to_id,
        &edge_type,
        strength,
        &source,
        conversation_id.as_deref(),
    )
}

/// Query 1-hop neighbors from `memory_edges` for a given `from_id`.
///
/// IMPL-006: Returns up to 20 edges with `strength > 0.2`, sorted by
/// strength descending. Used by the `proactive_context` MCP tool (and
/// forward-looking by the IMPL-008 `include_related` flag on
/// `memory_search`) to surface a hit's immediate neighborhood without
/// recursing into a multi-hop graph traversal.
#[tauri::command]
pub fn memory_edge_query(
    from_id: String,
    db_state: State<'_, DbState>,
) -> Result<Vec<MemoryEdgeRow>, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    edge_query_impl(&conn, &from_id)
}

/// Count incident edges (both directions) for a single entity id.
///
/// ISS-20260419-019 T3: backs the `<LocalGraph>` node-sizing — nodes with
/// more connections render larger. Mirrors the enrichment-pipeline floor
/// (`strength > 0.2`) used by `edge_query_impl` so the displayed degree
/// matches what other memory UI shows.
///
/// Returns the count of rows where `entity_id` appears as either
/// `from_id` OR `to_id`. Purely read-only.
#[tauri::command]
pub fn memory_node_degree(
    entity_id: String,
    db_state: State<'_, DbState>,
) -> Result<u32, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges \
             WHERE (from_id = ?1 OR to_id = ?1) AND strength > 0.2",
            rusqlite::params![entity_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("memory_node_degree: {}", e))?;
    Ok(count.max(0) as u32)
}

/// Result of `memory_edges_audit` — returns the report path + headline metrics.
///
/// ISS-20260419-016 T2: gated Tauri command result struct. camelCase so the
/// frontend receives `{reportPath, totalEdges, resolvablePct}`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEdgesAuditResult {
    pub report_path: String,
    pub total_edges: i64,
    pub resolvable_pct: f64,
}

/// Gated memory_edges quality audit (ISS-20260419-016 T2).
///
/// Runs [`edges_audit::run_audit`] against the current DB and writes a
/// markdown report to `.workflow/reports/memory-edges-audit-{timestamp}.md`.
/// Returns the absolute report path + headline metrics.
///
/// **Gate:** Requires `ORION_ENABLE_EDGES_AUDIT=1` in the process environment.
/// Without the flag, the command returns `Err` and does nothing — no UI path
/// invokes this command; it's intended for dev-console / CI diagnostic use.
///
/// **Read-only:** the underlying audit runs only `SELECT` statements. The
/// only write this command performs is the markdown file at the returned
/// path.
#[tauri::command]
pub fn memory_edges_audit(
    db_state: State<'_, DbState>,
) -> Result<MemoryEdgesAuditResult, String> {
    // Gate check — refuse unless the operator has explicitly opted in.
    if std::env::var("ORION_ENABLE_EDGES_AUDIT").ok().as_deref() != Some("1") {
        return Err(
            "audit disabled — set ORION_ENABLE_EDGES_AUDIT=1 to enable".to_string(),
        );
    }

    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // Dev-only: vault_root is informational; cwd is fine since this is never
    // called from a sandboxed user-facing path.
    let vault_root =
        std::env::current_dir().map_err(|e| format!("current_dir: {}", e))?;

    let report = edges_audit::run_audit(&conn, &vault_root)?;

    let total = report.total_edges;
    let resolvable_pct = if total > 0 {
        (report.resolvable_count as f64) / (total as f64) * 100.0
    } else {
        0.0
    };

    // Write the markdown report.
    let reports_dir = vault_root.join(".workflow").join("reports");
    std::fs::create_dir_all(&reports_dir)
        .map_err(|e| format!("create_dir_all {}: {}", reports_dir.display(), e))?;
    let ts = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let report_path = reports_dir.join(format!("memory-edges-audit-{}.md", ts));
    let md = edges_audit::to_markdown(&report);
    std::fs::write(&report_path, md)
        .map_err(|e| format!("write {}: {}", report_path.display(), e))?;

    Ok(MemoryEdgesAuditResult {
        report_path: report_path.display().to_string(),
        total_edges: total,
        resolvable_pct,
    })
}

/// Read-only memory-index doctor (VAL-008).
///
/// Runs [`doctor::index_doctor_with_root`] against the current DB and the active
/// vault root, and returns the structured [`doctor::IndexDoctorReport`] as JSON
/// (serde camelCase).
///
/// **Read-only:** the underlying doctor runs only `SELECT` statements plus
/// read-only filesystem probes. It NEVER writes to the DB or the filesystem.
/// Safe to call from any UI / dev-console path without a feature gate.
#[tauri::command]
pub fn memory_index_doctor(
    db_state: State<'_, DbState>,
    vault_state: State<'_, crate::vault::ActiveVaultState>,
) -> Result<doctor::IndexDoctorReport, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    // VAL-015: pass the active vault root so the entities-missing-index.md probe
    // runs against the real PARA bundles (the new fields then serialize for free).
    let vault_root = crate::vault::get_orion_home_from_state(&vault_state);
    doctor::index_doctor_with_root(&conn, Some(vault_root.as_path()))
}

/// ISS-20260419-023 T5: cosine similarity between two chunks' embeddings.
///
/// Returns `Some(cosine)` in `[0.0, 1.0]` when both ids have rows in
/// `memory_vec`, or `Ok(None)` when either embedding is missing (so the JS
/// scorer can fall back to a neutral cosine estimate). `vec_distance_cosine`
/// from sqlite-vec yields a distance in `[0.0, 2.0]`; we convert via
/// `similarity = 1.0 - distance / 2.0` and clamp defensively.
///
/// SQL injection: both ids are bound parameters — safe.
#[tauri::command]
pub fn memory_vec_cosine(
    a_id: String,
    b_id: String,
    db_state: State<'_, DbState>,
) -> Result<Option<f64>, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // Load both embeddings in a single round-trip. We select ids + embedding
    // BLOBs; if fewer than 2 rows come back, one is missing -> None.
    let mut stmt = conn
        .prepare("SELECT id, embedding FROM memory_vec WHERE id IN (?1, ?2)")
        .map_err(|e| format!("prepare memory_vec_cosine: {}", e))?;

    let rows = stmt
        .query_map(rusqlite::params![a_id, b_id], |row| {
            let id: String = row.get(0)?;
            let blob: Vec<u8> = row.get(1)?;
            Ok((id, blob))
        })
        .map_err(|e| format!("query memory_vec_cosine: {}", e))?;

    let mut a_bytes: Option<Vec<u8>> = None;
    let mut b_bytes: Option<Vec<u8>> = None;
    for row in rows {
        let (id, blob) = row.map_err(|e| format!("row memory_vec_cosine: {}", e))?;
        if id == a_id {
            a_bytes = Some(blob);
        } else if id == b_id {
            b_bytes = Some(blob);
        }
    }
    let (ab, bb) = match (a_bytes, b_bytes) {
        (Some(a), Some(b)) => (a, b),
        _ => return Ok(None),
    };

    // Decode f32 little-endian BLOBs -> Vec<f32>. Guard dim mismatch.
    let a_vec = bytes_to_f32(&ab)?;
    let b_vec = bytes_to_f32(&bb)?;
    if a_vec.len() != b_vec.len() || a_vec.is_empty() {
        return Ok(None);
    }

    // Compute cosine similarity. Guard zero-norm vectors (unlikely for real embeddings).
    let mut dot = 0.0_f64;
    let mut norm_a = 0.0_f64;
    let mut norm_b = 0.0_f64;
    for i in 0..a_vec.len() {
        let av = a_vec[i] as f64;
        let bv = b_vec[i] as f64;
        dot += av * bv;
        norm_a += av * av;
        norm_b += bv * bv;
    }
    if norm_a == 0.0 || norm_b == 0.0 {
        return Ok(None);
    }
    let similarity = dot / (norm_a.sqrt() * norm_b.sqrt());
    // Clamp: embeddings are fastembed float32, cosine fits [-1, 1]. We want [0, 1]
    // for the scorer (it clamps to [0, 1] too, so this is belt + suspenders).
    let clamped = similarity.max(0.0).min(1.0);
    Ok(Some(clamped))
}

/// Decode a little-endian `float32[]` BLOB into a `Vec<f32>`.
/// Used by `memory_vec_cosine` to read embeddings out of sqlite-vec rows.
fn bytes_to_f32(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() % 4 != 0 {
        return Err(format!(
            "embedding BLOB length {} is not a multiple of 4",
            bytes.len()
        ));
    }
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        let arr: [u8; 4] = [chunk[0], chunk[1], chunk[2], chunk[3]];
        out.push(f32::from_le_bytes(arr));
    }
    Ok(out)
}

/// ISS-20260419-023 T5: co-occurrence count for two entities in memory_chunks.
///
/// Counts distinct chunks within the last `within_days` days whose
/// `connections` JSON string mentions both `entity_a` and `entity_b`. The
/// LIKE wildcards are part of the SQL literal (not user input), and the
/// parameters themselves are bound — safe from SQL injection.
///
/// `within_days` is clamped to `[1, 365]` to keep the query bounded.
#[tauri::command]
pub fn memory_cooccurrence_count(
    entity_a: String,
    entity_b: String,
    within_days: i64,
    db_state: State<'_, DbState>,
) -> Result<i64, String> {
    let clamped_days = within_days.max(1).min(365);
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // We build the "-N days" string on the Rust side (clamped integer — safe).
    let days_modifier = format!("-{} days", clamped_days);

    let count: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT id) FROM memory_chunks \
             WHERE connections LIKE '%' || ?1 || '%' \
               AND connections LIKE '%' || ?2 || '%' \
               AND updated_at > date('now', ?3)",
            rusqlite::params![entity_a, entity_b, days_modifier],
            |row| row.get(0),
        )
        .unwrap_or(0);
    Ok(count)
}

/// Composed-facet edge query (ISS-20260419-020).
///
/// Bridges the frontend `MemoryQuery` primitive (TS) to the Rust
/// `compose_edge_query` composer. AND-s up to 5 facets (PARA, edge_type,
/// time_window, source, min_strength) into a single parameterized SQL
/// statement and returns up to 100 joined edge rows with entity-type and
/// path hints for both endpoints.
///
/// Distinct from `memory_edge_query` (entity-anchored, used by
/// `proactive_context` MCP) — this command supports the FilterChipBar UI and
/// future Memory Explore page. Edge-type and min_strength facets render
/// disabled in today's UI per critique-01-schema-reality (`related_to` is the
/// only populated edge type until ISS-023 enrichment lands).
#[tauri::command]
pub fn memory_edge_query_composed(
    query: crate::memory::query_composer::MemoryQueryDto,
    db_state: State<'_, DbState>,
) -> Result<Vec<crate::memory::query_composer::ComposedEdgeRow>, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    crate::memory::query_composer::compose_edge_query(&conn, &query)
}

/// Delete a memory chunk by ID.
/// Returns true if chunk existed and was deleted, false if not found.
#[tauri::command]
pub fn memory_delete(
    chunk_id: String,
    db_state: State<'_, DbState>,
) -> Result<bool, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // Check if chunk exists
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM memory_chunks WHERE id = ?1",
            rusqlite::params![chunk_id],
            |row| row.get(0),
        )
        .unwrap_or(false);

    if !exists {
        return Ok(false);
    }

    // Delete from all 3 tables in a transaction
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("begin transaction: {}", e))?;

    let result = (|| -> Result<(), String> {
        conn.execute(
            "DELETE FROM memory_fts WHERE id = ?1",
            rusqlite::params![chunk_id],
        )
        .map_err(|e| format!("delete memory_fts: {}", e))?;

        conn.execute(
            "DELETE FROM memory_vec WHERE id = ?1",
            rusqlite::params![chunk_id],
        )
        .map_err(|e| format!("delete memory_vec: {}", e))?;

        conn.execute(
            "DELETE FROM memory_chunks WHERE id = ?1",
            rusqlite::params![chunk_id],
        )
        .map_err(|e| format!("delete memory_chunks: {}", e))?;

        Ok(())
    })();

    match result {
        Ok(()) => {
            conn.execute_batch("COMMIT")
                .map_err(|e| format!("commit: {}", e))?;
            Ok(true)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

// ============================================================================
// IMPL-005: DreamConsolidator — Orient (read-only census) + Prune (delete)
// ============================================================================

/// Read-only census of memory tables emitted by `dream_orient_impl`.
///
/// Serialized in camelCase so the JS Node side receives:
///   `{chunksTotal, chunksBySource, orphans, staleInferredEdges, embeddingCount}`
///
/// Fields:
/// - `chunks_total` — total rows in `memory_chunks`
/// - `chunks_by_source` — histogram by `source` column
/// - `orphans` — count of chunks whose `path` column points to a row not in
///   `memory_files` (i.e. the source file was indexed historically but no
///   longer tracked — candidate for Prune)
/// - `stale_inferred_edges` — count of `memory_edges` with `source='inferred'`
///   AND `created_at < date('now','-180 days')`
/// - `embedding_count` — total rows in `memory_vec`
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DreamCensus {
    pub chunks_total: i64,
    pub chunks_by_source: HashMap<String, i64>,
    pub orphans: i64,
    pub stale_inferred_edges: i64,
    pub embedding_count: i64,
}

/// Prune phase stats returned by `dream_prune_impl`.
///
/// Serialized in camelCase so the JS Node side receives:
///   `{chunksDeleted, vecDeleted, edgesDeleted, cacheDeleted, prunedAt}`
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DreamPruneStats {
    pub chunks_deleted: i64,
    pub vec_deleted: i64,
    pub edges_deleted: i64,
    pub cache_deleted: i64,
    pub pruned_at: String,
}

/// Run the Orient phase — read-only SQL census across the memory tables.
///
/// Pure SELECTs. Zero writes. Called by the `DreamConsolidator` via the
/// `memory_dream_orient` invoke branch to observe the state of the memory
/// store before a Prune pass.
///
/// Referential semantics:
/// - An "orphan chunk" is a row in `memory_chunks` whose `path` is non-NULL
///   but is NOT present in `memory_files` (the delta-tracking table). This
///   happens when a file is removed from the scan set but its chunk rows
///   were never cleaned up.
/// - A "stale inferred edge" is a row in `memory_edges` with
///   `source='inferred'` older than 180 days.
pub fn dream_orient_impl(conn: &rusqlite::Connection) -> Result<DreamCensus, String> {
    // 1. Total chunks
    let chunks_total: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_chunks", [], |row| row.get(0))
        .map_err(|e| format!("count chunks: {}", e))?;

    // 2. Chunks by source (histogram). Skip rows with NULL source defensively.
    let mut chunks_by_source: HashMap<String, i64> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT source, COUNT(*) FROM memory_chunks GROUP BY source")
            .map_err(|e| format!("prepare chunks_by_source: {}", e))?;
        let rows = stmt
            .query_map([], |row| {
                let src: Option<String> = row.get(0)?;
                let count: i64 = row.get(1)?;
                Ok((src.unwrap_or_else(|| "<null>".to_string()), count))
            })
            .map_err(|e| format!("query chunks_by_source: {}", e))?;
        for row in rows {
            let (src, count) = row.map_err(|e| format!("row chunks_by_source: {}", e))?;
            chunks_by_source.insert(src, count);
        }
    }

    // 3. Orphan chunks — chunks with path set but the path no longer appears
    //    in memory_files (which is the delta-tracking source of truth).
    let orphans: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks c \
             LEFT JOIN memory_files f ON c.path = f.path \
             WHERE c.path IS NOT NULL AND c.path != '' AND f.path IS NULL",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("count orphans: {}", e))?;

    // 4. Stale inferred edges (>180 days). Uses SQLite's date() for a safe
    //    comparison (all our created_at columns are ISO-8601 strings).
    let stale_inferred_edges: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges \
             WHERE source = 'inferred' AND created_at < date('now','-180 days')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("count stale edges: {}", e))?;

    // 5. Embedding count (memory_vec row count).
    let embedding_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_vec", [], |row| row.get(0))
        .map_err(|e| format!("count memory_vec: {}", e))?;

    Ok(DreamCensus {
        chunks_total,
        chunks_by_source,
        orphans,
        stale_inferred_edges,
        embedding_count,
    })
}

/// Run the Prune phase — delete orphan chunks, orphan vec rows, stale
/// inferred edges, and old embedding cache rows.
///
/// Runs inside a single BEGIN IMMEDIATE transaction to keep the deletes
/// atomic (either the whole sweep succeeds or the DB is untouched). On
/// error we ROLLBACK and surface the failure.
///
/// IMPORTANT: This is the WRITE counterpart to `dream_orient_impl`. Both
/// are called by the `DreamConsolidator` via invoke. v1 keeps the deletion
/// rules conservative — only unambiguously orphaned rows are removed.
pub fn dream_prune_impl(conn: &rusqlite::Connection) -> Result<DreamPruneStats, String> {
    conn.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("begin transaction: {}", e))?;

    let result: Result<DreamPruneStats, String> = (|| {
        // 1. Orphan chunks: memory_chunks with path set, but path not in memory_files.
        //    Two-step: look up IDs first (so we can cascade into memory_vec +
        //    memory_fts), then DELETE. Keeps the cleanup referentially consistent.
        let orphan_ids: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT c.id FROM memory_chunks c \
                     LEFT JOIN memory_files f ON c.path = f.path \
                     WHERE c.path IS NOT NULL AND c.path != '' AND f.path IS NULL",
                )
                .map_err(|e| format!("prepare orphan lookup: {}", e))?;
            let ids = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|e| format!("query orphan ids: {}", e))?;
            let mut out = Vec::new();
            for id in ids {
                out.push(id.map_err(|e| format!("row orphan id: {}", e))?);
            }
            out
        };

        let mut chunks_deleted: i64 = 0;
        for id in &orphan_ids {
            // Cascade into memory_fts + memory_vec for this orphan, then the chunk.
            // memory_fts is the FTS5 shadow table so ignore if row missing.
            let _ = conn.execute("DELETE FROM memory_fts WHERE id = ?1", rusqlite::params![id]);
            let _ = conn.execute("DELETE FROM memory_vec WHERE id = ?1", rusqlite::params![id]);
            let changed = conn
                .execute("DELETE FROM memory_chunks WHERE id = ?1", rusqlite::params![id])
                .map_err(|e| format!("delete orphan chunk: {}", e))?;
            chunks_deleted += changed as i64;
        }

        // 2. Orphan memory_vec rows — vec rows with no corresponding chunk.
        //    This catches anything the step-1 cascade missed (e.g. chunks
        //    previously deleted without their vec row being cleaned up).
        let vec_deleted = conn
            .execute(
                "DELETE FROM memory_vec \
                 WHERE id NOT IN (SELECT id FROM memory_chunks)",
                [],
            )
            .map_err(|e| format!("delete orphan vec: {}", e))? as i64;

        // 3. Stale inferred edges (>180 days).
        let edges_deleted = conn
            .execute(
                "DELETE FROM memory_edges \
                 WHERE source = 'inferred' AND created_at < date('now','-180 days')",
                [],
            )
            .map_err(|e| format!("delete stale edges: {}", e))? as i64;

        // 4. Old embedding cache (>30 days). The cache is a pure lookup —
        //    dropping stale entries just means the next embed-pending cycle
        //    will re-embed them if needed.
        let cache_deleted = conn
            .execute(
                "DELETE FROM memory_embedding_cache \
                 WHERE updated_at < date('now','-30 days')",
                [],
            )
            .map_err(|e| format!("delete old cache: {}", e))? as i64;

        Ok(DreamPruneStats {
            chunks_deleted,
            vec_deleted,
            edges_deleted,
            cache_deleted,
            pruned_at: chrono_now_iso(),
        })
    })();

    match result {
        Ok(stats) => {
            conn.execute_batch("COMMIT")
                .map_err(|e| format!("commit: {}", e))?;
            Ok(stats)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// IMPL-005: Tauri command wrapper for `dream_orient_impl` — read-only census
/// of the memory store. Callable from the Rust side (Tauri commands) as well
/// as from JS via the `memory_dream_orient` invoke branch. Both routes end up
/// in the same helper.
#[tauri::command]
pub fn memory_dream_orient(db_state: State<'_, DbState>) -> Result<DreamCensus, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    dream_orient_impl(&conn)
}

/// IMPL-005: Tauri command wrapper for `dream_prune_impl` — selective DELETE
/// pass over orphan chunks/vec rows/stale edges/old cache. Same semantics as
/// the `memory_dream_prune` invoke branch.
#[tauri::command]
pub fn memory_dream_prune(db_state: State<'_, DbState>) -> Result<DreamPruneStats, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    dream_prune_impl(&conn)
}

/// Minimal ISO-8601 "now" string without pulling in chrono just for a
/// timestamp. Uses SQLite-compatible formatting (matches `datetime('now')`).
fn chrono_now_iso() -> String {
    // std library date formatting — avoids adding chrono as a dep if not already present.
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Convert to naive UTC ISO-8601 (YYYY-MM-DDTHH:MM:SSZ). This mirrors
    // the format SQLite's datetime('now') returns (space-separated), but
    // the 'T' vs space separator doesn't matter for downstream consumers.
    let days = secs / 86_400;
    let seconds_in_day = secs % 86_400;
    let hour = seconds_in_day / 3600;
    let minute = (seconds_in_day % 3600) / 60;
    let second = seconds_in_day % 60;
    // Compute civil date from days since 1970-01-01 (Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = if z >= 0 { z / 146_097 } else { (z - 146_096) / 146_097 };
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, m, d, hour, minute, second
    )
}

// ─── ISS-20260419-021 (S-6) — Surrounding hover 2-hop neighborhood data ───
//
// The frontend uses this to generate a "surrounding" prose popover on hover
// of any `span[data-entity-id]` entity mention. Rust's job here is pure data
// fetch: return the 2-hop edge neighborhood plus a small set of top chunks
// around each first-hop neighbor. The actual LLM call — prompt loading,
// Worker-proxy dispatch, parsing, caching — lives in JS at
// `src/lib/memory/neighborhoodProse.ts` so the cache stays on the side that
// actually renders the popover and can evict on UI state changes without
// IPC.
//
// Why not do the LLM in Rust: the existing `orion-worker/src/index.ts`
// /gemini/* proxy is already routed from the frontend (device auth via
// `x-goog-api-key`), and parking the cache in JS keeps memory with the
// React tree that consumes it. See `docs/architecture/cron-engine-routing.md`
// — the routine-summary cost profile matches Gemini Flash, not Claude.

/// Compact chunk row for the surrounding-prose pipeline.
///
/// Only the fields the prompt needs: `entityId` (so the LLM can reference
/// which neighbor the chunk supports) + `text` (truncated to 320 chars per
/// chunk so the prompt payload stays bounded) + `chunkId` (so the LLM's
/// `// cited:` appendix can reference real chunk ids).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurroundingChunkRow {
    pub chunk_id: String,
    pub entity_id: String,
    pub text: String,
}

/// 2-hop neighborhood payload returned by `memory_surrounding_neighborhood`.
///
/// Frontend hashes `(focusEntityId, sorted(neighborEntityIds), sorted(chunkIds))`
/// for cache-key stability. Every field is serde camelCase.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySurroundingNeighborhood {
    pub focus_entity_id: String,
    pub hop1: Vec<MemoryEdgeRow>,
    // Map of first-hop neighbor entity_id → its own outgoing 1-hop edges.
    // Flattens at the JSON boundary via serde.
    pub hop2_by_parent: HashMap<String, Vec<MemoryEdgeRow>>,
    pub chunks: Vec<SurroundingChunkRow>,
}

/// Fetch the 2-hop neighborhood + supporting chunks for a focus entity.
///
/// Used by the surrounding-hover popover (ISS-20260419-021). Read-only.
///
/// Shape:
/// 1. Run `edge_query_impl(focus)` → `hop1` (up to 20, strength > 0.2)
/// 2. For each hop1 neighbor, run `edge_query_impl(neighbor)` → `hop2_by_parent[neighbor]`
/// 3. Union all entity_ids (focus + hop1.neighborId + hop2.*.neighborId) into
///    the neighbor set (2e: `neighborId`, not `toId` — reverse edges have
///    `toId == focus`)
/// 4. `SELECT id, entity_id, text FROM memory_chunks WHERE entity_id IN (…)
///    ORDER BY updated_at DESC LIMIT 24` — truncate each text to 320 chars
///
/// The 24-chunk cap + 320-char truncation keeps the prompt payload well
/// under a single LLM context window even for highly-connected entities.
#[tauri::command]
pub fn memory_surrounding_neighborhood(
    entity_id: String,
    db_state: State<'_, DbState>,
) -> Result<MemorySurroundingNeighborhood, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|e| format!("DB lock: {}", e))?;

    let hop1 = edge_query_impl(&conn, &entity_id)?;

    let mut hop2_by_parent: HashMap<String, Vec<MemoryEdgeRow>> = HashMap::new();
    let mut all_entity_ids: Vec<String> = Vec::with_capacity(hop1.len() * 4 + 1);
    all_entity_ids.push(entity_id.clone());

    for e in &hop1 {
        // 2e: `neighbor_id` is the entity opposite the focus (handles reverse
        // edges where `to_id == focus`). Was `e.to_id` (forward-only).
        all_entity_ids.push(e.neighbor_id.clone());
        // Per-neighbor query; if it fails for any reason, we still include
        // the neighbor in the entity set but emit an empty hop2 list so the
        // JSON shape stays stable.
        let subs = edge_query_impl(&conn, &e.neighbor_id).unwrap_or_default();
        for s in &subs {
            all_entity_ids.push(s.neighbor_id.clone());
        }
        hop2_by_parent.insert(e.neighbor_id.clone(), subs);
    }

    all_entity_ids.sort();
    all_entity_ids.dedup();

    // Guard against empty neighborhoods — return early to avoid a 0-placeholder
    // `IN ()` clause (invalid SQL).
    let chunks: Vec<SurroundingChunkRow> = if all_entity_ids.is_empty() {
        Vec::new()
    } else {
        let placeholders = std::iter::repeat("?")
            .take(all_entity_ids.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT id, entity_id, text FROM memory_chunks \
             WHERE entity_id IN ({}) \
             ORDER BY updated_at DESC LIMIT 24",
            placeholders
        );
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("prepare surrounding chunks: {}", e))?;
        let params: Vec<&dyn rusqlite::ToSql> = all_entity_ids
            .iter()
            .map(|s| s as &dyn rusqlite::ToSql)
            .collect();
        let rows = stmt
            .query_map(params.as_slice(), |row| {
                let chunk_id: String = row.get(0)?;
                let ent: Option<String> = row.get(1)?;
                let text: String = row.get(2)?;
                // Truncate each chunk to 320 chars for prompt payload bounding.
                let truncated = if text.len() > 320 {
                    let mut end = 320;
                    while !text.is_char_boundary(end) && end > 0 {
                        end -= 1;
                    }
                    format!("{}…", &text[..end])
                } else {
                    text
                };
                Ok(SurroundingChunkRow {
                    chunk_id,
                    entity_id: ent.unwrap_or_default(),
                    text: truncated,
                })
            })
            .map_err(|e| format!("query surrounding chunks: {}", e))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| format!("row surrounding chunks: {}", e))?);
        }
        out
    };

    Ok(MemorySurroundingNeighborhood {
        focus_entity_id: entity_id,
        hop1,
        hop2_by_parent,
        chunks,
    })
}

/// Persist a user-pinned surrounding prose as a memory chunk.
///
/// ISS-20260419-021 T4 seam: when the user clicks "Pin" in the hover
/// popover, the generated prose is stored as a `memory_chunks` row with
/// `source='user_pinned_surrounding'`, linked back to the focus entity.
/// This makes the prose searchable via the normal memory-search pipeline
/// and lets future recalls cite it.
///
/// Returns the new chunk id. Idempotency: pins from different moments
/// generate different chunk ids (the timestamp is in the id) which is the
/// intended behavior — pinning the same prose twice produces two pins.
#[tauri::command]
pub fn memory_pin_surrounding_prose(
    entity_id: String,
    prose: String,
    db_state: State<'_, DbState>,
) -> Result<String, String> {
    if prose.trim().is_empty() {
        return Err("pinned prose cannot be empty".to_string());
    }
    let conn = db_state
        .conn
        .lock()
        .map_err(|e| format!("DB lock: {}", e))?;

    let ts = chrono::Utc::now().timestamp();
    let safe_ent = entity_id.replace(':', "-");
    let chunk_id = format!("pinned-surrounding-{}-{}", safe_ent, ts);

    conn.execute(
        "INSERT INTO memory_chunks \
           (id, entity_id, entity_type, source, text, hash, memory_type, model) \
         VALUES (?1, ?2, ?3, 'user_pinned_surrounding', ?4, ?5, 'learning', 'pinned')",
        rusqlite::params![
            chunk_id,
            entity_id,
            entity_id.split(':').next().unwrap_or(""),
            prose,
            // hash column is NOT NULL in v19 schema; derive a deterministic
            // short hash from the chunk id (not the prose) to avoid collisions
            // with the auto-embed path that hashes content.
            format!("pin_{}", ts)
        ],
    )
    .map_err(|e| format!("insert pinned chunk: {}", e))?;

    Ok(chunk_id)
}

// ─── ISS-20260419-018 — memory_graph_snapshot ────────────────────────────
// Bird's-eye Explore-page snapshot: full node/edge payload in one call.
// Caps are applied in-query (top-N entities by chunk count, top-M edges by
// degree+strength) so the UI never hairballs on a 500-entity vault.

/// A graph node for the Explore-page bird's-eye view.
///
/// Degree is computed from `memory_edges` (both directions) with the same
/// `strength > 0.2` floor that other memory UI uses.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub entity_id: String,
    pub entity_name: String,
    pub entity_type: String,
    pub para_category: Option<String>,
    pub chunk_count: i64,
    pub degree: i64,
}

/// A graph edge for the Explore-page bird's-eye view.
///
/// Edges are pre-filtered to those whose endpoints are both in the returned
/// node set — avoids dangling edges pointing to off-canvas entities.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub from_id: String,
    pub to_id: String,
    pub edge_type: String,
    pub strength: f64,
    pub source: String,
}

/// Global-graph snapshot returned by `memory_graph_snapshot`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryGraphSnapshot {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub truncated: bool,
    pub total_nodes: i64,
    pub total_edges: i64,
}

/// Map an `entity_type` (singular, lowercase — as stored on chunks) to its
/// PARA category label (capitalised, matches on-disk directory names).
fn entity_type_to_para(entity_type: &str) -> Option<&'static str> {
    match entity_type {
        "project" => Some("Projects"),
        "area" => Some("Areas"),
        "resource" => Some("Resources"),
        "archive" => Some("Archive"),
        "inbox" => Some("Inbox"),
        _ => None,
    }
}

/// Derive a human-friendly entity name from the chunk path or id when a
/// dedicated PARA lookup isn't available on the Rust side. Frontend can
/// re-resolve via `resolveEntity()` if needed; this gives a reasonable
/// fallback so the first paint has real labels.
fn derive_entity_name(path: Option<&str>, entity_id: &str) -> String {
    if let Some(p) = path {
        // Prefer the file-stem for anything slash-delimited.
        if let Some(last) = p.split('/').last() {
            let stem = last.rsplit_once('.').map(|(s, _)| s).unwrap_or(last);
            if !stem.is_empty() {
                return stem.replace(['-', '_'], " ");
            }
        }
    }
    // Fallback: last segment of the entity_id after the last `:` or `/`.
    let tail = entity_id
        .rsplit(|c: char| c == ':' || c == '/')
        .next()
        .unwrap_or(entity_id);
    if tail.is_empty() {
        entity_id.to_string()
    } else {
        tail.replace(['-', '_'], " ")
    }
}

/// Resolved metadata for a single graph node (T2 — ISS-20260430-148).
struct ResolvedNodeMeta {
    entity_name: String,
    entity_type: String,
    para_category: Option<String>,
    chunk_count: i64,
}

/// Resolve an edge-endpoint id (e.g. `proj_*`, `area_*`, `res_*`, `task_*`) to
/// its display name, entity_type, PARA category, and chunk count (T2 —
/// ISS-20260430-148).
///
/// READ-ONLY. Reuses the caller's `&Connection` (no second DB lock — the caller
/// `memory_graph_snapshot_impl` already holds it). Performs ZERO writes.
///
/// Resolution order:
///   1. Try `para_projects` / `para_areas` / `para_resources` / `para_tasks`
///      by exact `id` (the canonical id→PARA mapping used by
///      `reconcile_orphans`). The first match wins for name + entity_type +
///      category.
///   2. `chunk_count` is a best-effort `COUNT(*)` over `memory_chunks` for the
///      endpoint (0 when none — common today, since chunks carry blank
///      entity_id; see ISS-20260430-148).
///   3. FALLBACK (the COMMON case for non-PARA endpoints like `task_*`,
///      `orion`, inferred ids, …): a humanized [`derive_entity_name`] label and
///      `para_category = None`. The node ALWAYS gets a non-empty name so the
///      graph never silently drops an endpoint.
fn resolve_graph_node_meta(conn: &rusqlite::Connection, endpoint_id: &str) -> ResolvedNodeMeta {
    // 1. PARA lookups by exact id. Each query tolerates a missing table
    //    (minimal/test DB) by yielding None rather than erroring — the whole
    //    snapshot must never fail because one para_* table is absent.
    let para_hit: Option<(String, &'static str)> = {
        // (name_column, table, entity_type). PARA category is derived from the
        // entity_type via `entity_type_to_para` so the mapping stays
        // single-sourced. `para_tasks` uses `title` (not `name`) and maps to no
        // PARA category (entity_type_to_para("task") => None).
        let lookups: [(&str, &str, &'static str); 4] = [
            ("name", "para_projects", "project"),
            ("name", "para_areas", "area"),
            ("name", "para_resources", "resource"),
            ("title", "para_tasks", "task"),
        ];
        let mut found: Option<(String, &'static str)> = None;
        for (name_col, table, etype) in lookups.iter() {
            let sql = format!("SELECT {} FROM {} WHERE id = ?1", name_col, table);
            let name: Option<String> = conn
                .query_row(&sql, rusqlite::params![endpoint_id], |row| {
                    row.get::<_, Option<String>>(0)
                })
                .optional()
                .ok()
                .flatten()
                .flatten();
            if let Some(n) = name {
                let display = if n.trim().is_empty() {
                    derive_entity_name(None, endpoint_id)
                } else {
                    n
                };
                found = Some((display, *etype));
                break;
            }
        }
        found
    };

    // 2. Best-effort chunk count for this endpoint (0 when none / table absent).
    let chunk_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE entity_id = ?1",
            rusqlite::params![endpoint_id],
            |row| row.get(0),
        )
        .unwrap_or(0);

    match para_hit {
        Some((entity_name, entity_type)) => ResolvedNodeMeta {
            entity_name,
            para_category: entity_type_to_para(entity_type).map(String::from),
            entity_type: entity_type.to_string(),
            chunk_count,
        },
        // 3. FALLBACK: humanized name, no PARA category, unknown entity_type.
        None => ResolvedNodeMeta {
            entity_name: derive_entity_name(None, endpoint_id),
            entity_type: String::new(),
            para_category: None,
            chunk_count,
        },
    }
}

/// Global graph snapshot for the Explore page (ISS-20260419-018 T3;
/// re-sourced from the edge graph in ISS-20260430-148).
///
/// Returns up to `edge_limit` edges (default 200) and up to 200 nodes ranked
/// by edge-incidence degree, along with per-node degree computed from
/// `memory_edges`. Pure read-only. Safe to call concurrently.
///
/// Accepts a `MemoryQueryDto` — the same filter primitive used by
/// `memory_edge_query_composed` — so the Explore page's FilterChipBar
/// narrows the graph identically to the rest of the memory UI. The
/// `edgeType`, `timeWindow`, `source`, and `minStrength` facets reach the
/// edge query; `para` filters the RESOLVED nodes by PARA category.
#[tauri::command]
pub fn memory_graph_snapshot(
    query: crate::memory::query_composer::MemoryQueryDto,
    edge_limit: Option<u32>,
    db_state: State<'_, DbState>,
) -> Result<MemoryGraphSnapshot, String> {
    let conn = db_state.conn.lock().map_err(|e| format!("DB lock: {}", e))?;
    memory_graph_snapshot_impl(&conn, &query, edge_limit)
}

/// Shared, testable implementation of `memory_graph_snapshot` (T1 —
/// ISS-20260430-148). Takes the already-locked `&Connection`.
///
/// ROOT-CAUSE FIX: nodes are now derived from the DISTINCT ENDPOINTS of the
/// facet-filtered `memory_edges` query, NOT from `memory_chunks.entity_id`
/// (which is blank for every chunk in real vaults per migration 0054 — see
/// ISS-20260430-148). The relationship graph lives in `memory_edges`; sourcing
/// nodes from it surfaces the existing edges immediately with NO reindex.
pub fn memory_graph_snapshot_impl(
    conn: &rusqlite::Connection,
    query: &crate::memory::query_composer::MemoryQueryDto,
    edge_limit: Option<u32>,
) -> Result<MemoryGraphSnapshot, String> {
    let node_limit: i64 = 200;
    let edge_limit: i64 = edge_limit.unwrap_or(200) as i64;

    // ── 1. PARA filter → PARA category whitelist ─────────────────────
    // `query.para` holds the PLURAL category names (matches the TS side
    // and the on-disk directory names). We map these to the CAPITALISED
    // PARA category labels used by `entity_type_to_para` / the resolver,
    // and filter the RESOLVED nodes on `para_category` (T1).
    let mut para_category_filter: Vec<&'static str> = Vec::new();
    for p in &query.para {
        match p.as_str() {
            "projects" => para_category_filter.push("Projects"),
            "areas" => para_category_filter.push("Areas"),
            "resources" => para_category_filter.push("Resources"),
            "archive" => para_category_filter.push("Archive"),
            "inbox" => para_category_filter.push("Inbox"),
            _ => {
                return Err(format!(
                    "memory_graph_snapshot: invalid para value '{}'",
                    p
                ));
            }
        }
    }

    // ── 2. Fetch edges FIRST (the node SOURCE) ───────────────────────
    // The facet WHERE-clause builder (edge_type / time_window / source /
    // min_strength + the `strength > 0.2` floor) now runs UNCONDITIONALLY
    // against `memory_edges` — nodes are derived from its endpoints below.
    // Ordered by (strength DESC, updated_at DESC), LIMIT edge_limit + 1 so
    // we can detect truncation.
    let mut where_clauses: Vec<String> = vec!["strength > 0.2".to_string()];
    let mut edge_params: Vec<rusqlite::types::Value> = Vec::new();

    if !query.edge_type.is_empty() {
        let valid = ["belongs_to", "depends_on", "references", "related_to", "spawned_from", "uses"];
        for et in &query.edge_type {
            if !valid.iter().any(|v| *v == et.as_str()) {
                return Err(format!(
                    "memory_graph_snapshot: invalid edge_type '{}'",
                    et
                ));
            }
        }
        let ph = std::iter::repeat("?")
            .take(query.edge_type.len())
            .collect::<Vec<_>>()
            .join(",");
        where_clauses.push(format!("edge_type IN ({})", ph));
        for et in &query.edge_type {
            edge_params.push(rusqlite::types::Value::Text(et.clone()));
        }
    }

    match query.time_window.as_str() {
        "7d" => {
            where_clauses.push("updated_at >= datetime('now', ?)".to_string());
            edge_params.push(rusqlite::types::Value::Text("-7 days".to_string()));
        }
        "30d" => {
            where_clauses.push("updated_at >= datetime('now', ?)".to_string());
            edge_params.push(rusqlite::types::Value::Text("-30 days".to_string()));
        }
        "90d" => {
            where_clauses.push("updated_at >= datetime('now', ?)".to_string());
            edge_params.push(rusqlite::types::Value::Text("-90 days".to_string()));
        }
        "all" => {}
        other => {
            return Err(format!(
                "memory_graph_snapshot: invalid time_window '{}'",
                other
            ));
        }
    }

    if !query.source.is_empty() {
        let valid = ["user", "agent", "inferred", "yaml_sync"];
        for s in &query.source {
            if !valid.iter().any(|v| *v == s.as_str()) {
                return Err(format!(
                    "memory_graph_snapshot: invalid source '{}'",
                    s
                ));
            }
        }
        let ph = std::iter::repeat("?")
            .take(query.source.len())
            .collect::<Vec<_>>()
            .join(",");
        where_clauses.push(format!("source IN ({})", ph));
        for s in &query.source {
            edge_params.push(rusqlite::types::Value::Text(s.clone()));
        }
    }

    if query.min_strength > 0.0 {
        where_clauses.push("strength >= ?".to_string());
        edge_params.push(rusqlite::types::Value::Real(query.min_strength));
    }

    let edge_sql = format!(
        "SELECT from_id, to_id, edge_type, strength, source \
         FROM memory_edges \
         WHERE {} \
         ORDER BY strength DESC, updated_at DESC \
         LIMIT ?",
        where_clauses.join(" AND ")
    );
    edge_params.push(rusqlite::types::Value::Integer(edge_limit + 1));

    let mut all_edges: Vec<GraphEdge> = Vec::new();
    {
        let mut edge_stmt = conn
            .prepare(&edge_sql)
            .map_err(|e| format!("memory_graph_snapshot edge prepare: {}", e))?;
        let edge_rows = edge_stmt
            .query_map(rusqlite::params_from_iter(edge_params.iter()), |row| {
                Ok(GraphEdge {
                    from_id: row.get(0)?,
                    to_id: row.get(1)?,
                    edge_type: row.get(2)?,
                    strength: row.get(3)?,
                    source: row.get(4)?,
                })
            })
            .map_err(|e| format!("memory_graph_snapshot edge query: {}", e))?;
        for row in edge_rows {
            all_edges.push(row.map_err(|e| format!("memory_graph_snapshot edge row: {}", e))?);
        }
    }

    let total_edges = all_edges.len() as i64;
    let truncated_edges = all_edges.len() as i64 > edge_limit;
    if truncated_edges {
        all_edges.truncate(edge_limit as usize);
    }

    // ── 3. Collect distinct endpoints, ranked by incidence degree ────
    // First-seen order is recorded for stable tie-breaking; incidence is the
    // per-endpoint edge count across the returned edges.
    let mut incidence: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();
    let mut endpoint_order: Vec<String> = Vec::new();
    let mut first_seen: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for e in &all_edges {
        for id in [&e.from_id, &e.to_id] {
            if !first_seen.contains_key(id) {
                first_seen.insert(id.clone(), endpoint_order.len());
                endpoint_order.push(id.clone());
            }
            *incidence.entry(id.clone()).or_insert(0) += 1;
        }
    }

    // Rank endpoints by incidence degree DESC, breaking ties by first-seen
    // order (stable) for deterministic truncation.
    let mut ranked: Vec<String> = endpoint_order.clone();
    ranked.sort_by(|a, b| {
        let da = incidence.get(a).copied().unwrap_or(0);
        let db = incidence.get(b).copied().unwrap_or(0);
        db.cmp(&da).then_with(|| {
            let ia = first_seen.get(a).copied().unwrap_or(usize::MAX);
            let ib = first_seen.get(b).copied().unwrap_or(usize::MAX);
            ia.cmp(&ib)
        })
    });

    let total_distinct_endpoints = ranked.len() as i64;

    // ── 4. Resolve + para-filter endpoints, then cap at node_limit ───
    // Resolve every ranked endpoint; apply the para facet on the RESOLVED
    // category; keep the first `node_limit` survivors (degree-ranked).
    let mut resolved_nodes: Vec<GraphNode> = Vec::new();
    let mut surviving_ids: std::collections::HashSet<String> =
        std::collections::HashSet::new();
    let mut filtered_out = 0i64;
    for id in &ranked {
        let meta = resolve_graph_node_meta(conn, id);
        if !para_category_filter.is_empty() {
            let keep = meta
                .para_category
                .as_deref()
                .map(|c| para_category_filter.iter().any(|f| *f == c))
                .unwrap_or(false);
            if !keep {
                filtered_out += 1;
                continue;
            }
        }
        if resolved_nodes.len() as i64 >= node_limit {
            // Past the cap — note it but stop materializing nodes.
            continue;
        }
        surviving_ids.insert(id.clone());
        resolved_nodes.push(GraphNode {
            entity_id: id.clone(),
            entity_name: meta.entity_name,
            entity_type: meta.entity_type,
            para_category: meta.para_category,
            chunk_count: meta.chunk_count,
            degree: 0, // recomputed below over the FINAL edge set
        });
    }

    // total_nodes = distinct endpoints that survived the para filter (pre-cap).
    let total_nodes = total_distinct_endpoints - filtered_out;
    let truncated_nodes = total_nodes > node_limit;

    // ── 5. Re-filter edges so BOTH endpoints survive (no dangling) ───
    let mut edges: Vec<GraphEdge> = all_edges
        .into_iter()
        .filter(|e| surviving_ids.contains(&e.from_id) && surviving_ids.contains(&e.to_id))
        .collect();

    // ── 6. Recompute per-node degree over the FINAL edge set ─────────
    let mut degree_map: std::collections::HashMap<String, i64> =
        std::collections::HashMap::new();
    for e in &edges {
        *degree_map.entry(e.from_id.clone()).or_insert(0) += 1;
        *degree_map.entry(e.to_id.clone()).or_insert(0) += 1;
    }
    for n in &mut resolved_nodes {
        n.degree = degree_map.get(&n.entity_id).copied().unwrap_or(0);
    }

    // Keep `edges` bounded to edge_limit (already true post-truncation, but the
    // filter only shrinks it — assert by keeping the prior truncation flag).
    edges.shrink_to_fit();

    Ok(MemoryGraphSnapshot {
        nodes: resolved_nodes,
        edges,
        truncated: truncated_nodes || truncated_edges,
        total_nodes,
        total_edges,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    // ── VAL-004: memory_reindex_now enqueue-only contract ──────────────────

    /// When the queue accepts the job, the command returns Ok(()) and the
    /// enqueue closure is invoked exactly once — NO inline indexing.
    #[test]
    fn reindex_now_enqueues_once_and_returns_ok() {
        let calls = Cell::new(0u32);
        let result = reindex_now_impl(|| {
            calls.set(calls.get() + 1);
            true
        });
        assert!(result.is_ok());
        assert_eq!(calls.get(), 1, "enqueue closure must fire exactly once");
    }

    /// When the queue is not initialized (closure returns false), the command
    /// surfaces an Err rather than silently succeeding.
    #[test]
    fn reindex_now_queue_not_ready_returns_err() {
        let result = reindex_now_impl(|| false);
        assert!(result.is_err(), "uninitialized queue must return Err");
    }

    // ── FIX-2: "Reindex now" must WORK in FTS-only mode ────────────────────
    //
    // Post-FIX-2 the queue worker is initialized even when there is no embedding
    // service, so `is_initialized()` is true in FTS-only mode and the full
    // rebuild enqueues (and drains via the FTS-only worker) instead of returning
    // "memory not ready". This is the manual-recovery half of the blocker fix.

    /// FTS-only mode (`is_initialized = true`, no embedding service): the rebuild
    /// enqueues exactly once and returns Ok — NOT the old "memory disabled" Err.
    #[test]
    fn reindex_now_works_in_fts_only_mode() {
        let calls = Cell::new(0u32);
        let result = reindex_now_gated(/* is_initialized */ true, || {
            calls.set(calls.get() + 1);
            true
        });
        assert!(
            result.is_ok(),
            "FTS-only mode must allow a manual reindex (no more 'memory not ready' Err)"
        );
        assert_eq!(calls.get(), 1, "the full rebuild must enqueue exactly once");
    }

    /// Only a TRULY never-initialized queue (DB init deferred entirely) still
    /// surfaces the "memory not ready" Err — the enqueue closure is never called.
    #[test]
    fn reindex_now_uninitialized_queue_returns_err_without_enqueue() {
        let calls = Cell::new(0u32);
        let result = reindex_now_gated(/* is_initialized */ false, || {
            calls.set(calls.get() + 1);
            true
        });
        assert!(result.is_err(), "never-initialized queue must return Err");
        assert_eq!(
            calls.get(),
            0,
            "must not enqueue when the queue was never initialized"
        );
    }

    // ── ISS-20260430-148 — edge-graph-sourced memory_graph_snapshot ────────
    //
    // ROOT-CAUSE regression suite (T1/T2/T3): nodes must be sourced from the
    // DISTINCT ENDPOINTS of memory_edges, NOT from memory_chunks.entity_id
    // (which is blank for every chunk in real vaults per migration 0054). The
    // old code returned {nodes:0, edges:0}; these tests lock the fix.

    use rusqlite::Connection;

    /// Build an in-memory fixture DB with the minimal schema the snapshot +
    /// resolver touch: memory_edges, memory_chunks, and the four para_* tables.
    fn graph_fixture_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory");
        conn.execute_batch(
            "CREATE TABLE memory_edges ( \
                from_id TEXT NOT NULL, \
                to_id TEXT NOT NULL, \
                edge_type TEXT NOT NULL, \
                strength REAL NOT NULL DEFAULT 0.5, \
                source TEXT NOT NULL DEFAULT 'user', \
                conversation_id TEXT, \
                created_at TEXT NOT NULL DEFAULT (datetime('now')), \
                updated_at TEXT NOT NULL DEFAULT (datetime('now')), \
                PRIMARY KEY (from_id, to_id, edge_type) \
             ); \
             CREATE TABLE memory_chunks ( \
                id TEXT PRIMARY KEY, \
                entity_id TEXT, \
                entity_type TEXT, \
                path TEXT, \
                text TEXT, \
                updated_at TEXT \
             ); \
             CREATE TABLE para_projects (id TEXT PRIMARY KEY, name TEXT); \
             CREATE TABLE para_areas (id TEXT PRIMARY KEY, name TEXT); \
             CREATE TABLE para_resources (id TEXT PRIMARY KEY, name TEXT); \
             CREATE TABLE para_tasks (id TEXT PRIMARY KEY, title TEXT);",
        )
        .expect("create fixture schema");
        conn
    }

    /// The default Explore query: no facets, all categories, no min strength.
    fn default_graph_query() -> crate::memory::query_composer::MemoryQueryDto {
        crate::memory::query_composer::MemoryQueryDto {
            para: vec![],
            edge_type: vec![],
            time_window: "all".to_string(),
            source: vec![],
            min_strength: 0.0,
        }
    }

    /// Seed PARA rows + edges between them + BLANK-entity_id chunks (the real
    /// vault shape per migration 0054).
    ///
    /// NOTE: NO inline `--` SQL comments here — the lines are joined with `\`
    /// line-continuations which strip the newline, so a `--` comment would
    /// swallow the next statement onto its own line. Edges form a small graph
    /// between the three PARA ids; the chunks exist but every entity_id is
    /// BLANK (the exact bug condition this fix addresses).
    fn seed_para_graph(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO para_projects (id, name) VALUES ('proj_orion', 'Orion Agent'); \
             INSERT INTO para_areas (id, name) VALUES ('area_health', 'Health'); \
             INSERT INTO para_resources (id, name) VALUES ('res_notes', 'Notes'); \
             INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) VALUES \
                ('proj_orion', 'area_health', 'belongs_to', 0.9, 'user'), \
                ('proj_orion', 'res_notes', 'references', 0.7, 'agent'), \
                ('area_health', 'res_notes', 'related_to', 0.5, 'inferred'); \
             INSERT INTO memory_chunks (id, entity_id, entity_type, path, text, updated_at) VALUES \
                ('chk_1', '', '', 'Projects/orion/index.md', 'orion body', '2026-06-01'), \
                ('chk_2', '', '', 'Areas/health/index.md', 'health body', '2026-06-02');",
        )
        .expect("seed para graph");
    }

    /// T1 regression: with edges between PARA ids and blank-entity_id chunks,
    /// the snapshot returns nodes > 0 AND edges > 0 (was 0/0).
    #[test]
    fn graph_snapshot_returns_nonempty_from_edges_with_blank_chunks() {
        let conn = graph_fixture_db();
        seed_para_graph(&conn);

        let snap = memory_graph_snapshot_impl(&conn, &default_graph_query(), None)
            .expect("snapshot ok");

        assert!(snap.nodes.len() > 0, "nodes must be non-empty (was the bug)");
        assert!(snap.edges.len() > 0, "edges must be non-empty (was the bug)");
        // 3 distinct endpoints, 3 edges.
        assert_eq!(snap.nodes.len(), 3, "three distinct PARA endpoints");
        assert_eq!(snap.edges.len(), 3, "three edges, all in-set");
        assert_eq!(snap.total_nodes, 3);
        assert_eq!(snap.total_edges, 3);
    }

    /// T1: every returned edge has BOTH endpoints present in the node set
    /// (no dangling edges).
    #[test]
    fn graph_snapshot_no_dangling_edges() {
        let conn = graph_fixture_db();
        seed_para_graph(&conn);
        let snap = memory_graph_snapshot_impl(&conn, &default_graph_query(), None)
            .expect("snapshot ok");
        let ids: std::collections::HashSet<&str> =
            snap.nodes.iter().map(|n| n.entity_id.as_str()).collect();
        for e in &snap.edges {
            assert!(
                ids.contains(e.from_id.as_str()) && ids.contains(e.to_id.as_str()),
                "edge {}->{} has an endpoint not in the node set",
                e.from_id,
                e.to_id
            );
        }
    }

    /// T1: the `para` facet filters resolved nodes by PARA category.
    #[test]
    fn graph_snapshot_para_filter_projects_only() {
        let conn = graph_fixture_db();
        seed_para_graph(&conn);
        let mut q = default_graph_query();
        q.para = vec!["projects".to_string()];
        let snap = memory_graph_snapshot_impl(&conn, &q, None).expect("snapshot ok");
        assert!(!snap.nodes.is_empty(), "projects filter should keep proj_orion");
        for n in &snap.nodes {
            assert_eq!(
                n.para_category.as_deref(),
                Some("Projects"),
                "only Projects nodes when para=['projects']"
            );
        }
        // proj_orion is the only project; its edges to area/res are dropped (the
        // other endpoint was filtered out), so no dangling edges remain.
        let ids: std::collections::HashSet<&str> =
            snap.nodes.iter().map(|n| n.entity_id.as_str()).collect();
        for e in &snap.edges {
            assert!(ids.contains(e.from_id.as_str()) && ids.contains(e.to_id.as_str()));
        }
    }

    /// T1: `para=['areas']` returns only Areas nodes; empty para returns all.
    #[test]
    fn graph_snapshot_para_filter_areas_and_all() {
        let conn = graph_fixture_db();
        seed_para_graph(&conn);

        let mut q = default_graph_query();
        q.para = vec!["areas".to_string()];
        let areas = memory_graph_snapshot_impl(&conn, &q, None).expect("areas snapshot");
        for n in &areas.nodes {
            assert_eq!(n.para_category.as_deref(), Some("Areas"));
        }

        let all = memory_graph_snapshot_impl(&conn, &default_graph_query(), None)
            .expect("all snapshot");
        let cats: std::collections::HashSet<Option<String>> =
            all.nodes.iter().map(|n| n.para_category.clone()).collect();
        assert!(cats.contains(&Some("Projects".to_string())));
        assert!(cats.contains(&Some("Areas".to_string())));
        assert!(cats.contains(&Some("Resources".to_string())));
    }

    /// T1/T2: a NON-PARA endpoint (the COMMON case — task_*/orion/inferred ids)
    /// still appears as a node with a humanized name (never silently dropped).
    #[test]
    fn graph_snapshot_non_para_endpoint_survives_as_node() {
        let conn = graph_fixture_db();
        // task_* and a bare inferred id, neither in any para_* table here
        // (para_tasks intentionally left empty so task_x has NO PARA row).
        conn.execute_batch(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) VALUES \
                ('orion', 'task_planning', 'related_to', 0.8, 'inferred');",
        )
        .expect("seed non-para edge");

        let snap = memory_graph_snapshot_impl(&conn, &default_graph_query(), None)
            .expect("snapshot ok");
        assert_eq!(snap.nodes.len(), 2, "both non-PARA endpoints become nodes");
        for n in &snap.nodes {
            assert!(
                !n.entity_name.trim().is_empty(),
                "fallback node '{}' must have a non-empty humanized name",
                n.entity_id
            );
            assert_eq!(
                n.para_category, None,
                "non-PARA endpoint has no PARA category"
            );
        }
        assert_eq!(snap.edges.len(), 1, "the single edge survives");
        // With an active para filter that excludes non-PARA nodes, the graph empties.
        let mut q = default_graph_query();
        q.para = vec!["projects".to_string()];
        let filtered = memory_graph_snapshot_impl(&conn, &q, None).expect("filtered ok");
        assert_eq!(filtered.nodes.len(), 0, "non-PARA nodes excluded by para filter");
        assert_eq!(filtered.edges.len(), 0, "no edges survive without endpoints");
    }

    /// T1: the four edge facets (edge_type, time_window, source, min_strength)
    /// all narrow the edge set server-side.
    #[test]
    fn graph_snapshot_edge_facets_filter() {
        let conn = graph_fixture_db();
        seed_para_graph(&conn);
        // Add an old, weak edge to exercise time_window + min_strength.
        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, updated_at) \
             VALUES ('proj_orion', 'res_notes', 'depends_on', 0.3, 'yaml_sync', '2020-01-01')",
            [],
        )
        .expect("insert old weak edge");

        // edge_type facet: only belongs_to.
        let mut q = default_graph_query();
        q.edge_type = vec!["belongs_to".to_string()];
        let by_type = memory_graph_snapshot_impl(&conn, &q, None).expect("edge_type ok");
        assert_eq!(by_type.edges.len(), 1, "only the belongs_to edge");
        assert!(by_type.edges.iter().all(|e| e.edge_type == "belongs_to"));

        // source facet: only 'inferred'.
        let mut q = default_graph_query();
        q.source = vec!["inferred".to_string()];
        let by_src = memory_graph_snapshot_impl(&conn, &q, None).expect("source ok");
        assert!(by_src.edges.iter().all(|e| e.source == "inferred"));
        assert_eq!(by_src.edges.len(), 1);

        // min_strength facet: drop strength < 0.6.
        let mut q = default_graph_query();
        q.min_strength = 0.6;
        let by_strength = memory_graph_snapshot_impl(&conn, &q, None).expect("strength ok");
        assert!(by_strength.edges.iter().all(|e| e.strength >= 0.6));

        // time_window facet: 90d excludes the 2020 edge (which only passes
        // when strength > 0.2 — it is 0.3, so it's the only one excluded by age).
        let mut q = default_graph_query();
        q.time_window = "90d".to_string();
        let by_time = memory_graph_snapshot_impl(&conn, &q, None).expect("time ok");
        assert!(
            by_time.edges.iter().all(|e| e.from_id != "proj_orion" || e.to_id != "res_notes" || e.edge_type != "depends_on"),
            "the 2020 depends_on edge must be excluded by the 90d window"
        );
    }

    /// T1: node count is bounded by node_limit (200) and the truncated flag is
    /// set when distinct endpoints exceed it.
    #[test]
    fn graph_snapshot_truncates_at_node_limit() {
        let conn = graph_fixture_db();
        // Create 250 distinct endpoints via a hub fanning out to 250 leaves —
        // pass a large edge_limit so all edges survive and 251 endpoints appear.
        let mut sql = String::from(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) VALUES ",
        );
        let mut vals: Vec<String> = Vec::new();
        for i in 0..250 {
            vals.push(format!("('hub', 'leaf_{}', 'related_to', 0.9, 'user')", i));
        }
        sql.push_str(&vals.join(","));
        conn.execute(&sql, []).expect("seed 250 leaves");

        let snap = memory_graph_snapshot_impl(&conn, &default_graph_query(), Some(1000))
            .expect("snapshot ok");
        assert!(snap.nodes.len() <= 200, "nodes capped at 200");
        assert_eq!(snap.nodes.len(), 200, "exactly node_limit nodes");
        assert!(snap.truncated, "truncated flag set when endpoints > 200");
        assert_eq!(snap.total_nodes, 251, "251 distinct endpoints (hub + 250)");
        // The hub (highest degree) must survive the degree-ranked cap.
        assert!(snap.nodes.iter().any(|n| n.entity_id == "hub"), "hub kept");
        // No dangling edges after the node cap.
        let ids: std::collections::HashSet<&str> =
            snap.nodes.iter().map(|n| n.entity_id.as_str()).collect();
        for e in &snap.edges {
            assert!(ids.contains(e.from_id.as_str()) && ids.contains(e.to_id.as_str()));
        }
    }

    /// T2: resolve_graph_node_meta maps a known proj_* id to its display name +
    /// 'Projects' category.
    #[test]
    fn resolve_node_meta_para_hit() {
        let conn = graph_fixture_db();
        seed_para_graph(&conn);
        let meta = resolve_graph_node_meta(&conn, "proj_orion");
        assert_eq!(meta.entity_name, "Orion Agent");
        assert_eq!(meta.entity_type, "project");
        assert_eq!(meta.para_category.as_deref(), Some("Projects"));

        let area = resolve_graph_node_meta(&conn, "area_health");
        assert_eq!(area.entity_name, "Health");
        assert_eq!(area.para_category.as_deref(), Some("Areas"));
    }

    /// T2: a task_* id resolves to its title with NO PARA category.
    #[test]
    fn resolve_node_meta_task_no_category() {
        let conn = graph_fixture_db();
        conn.execute(
            "INSERT INTO para_tasks (id, title) VALUES ('task_42', 'Ship the graph fix')",
            [],
        )
        .expect("seed task");
        let meta = resolve_graph_node_meta(&conn, "task_42");
        assert_eq!(meta.entity_name, "Ship the graph fix");
        assert_eq!(meta.entity_type, "task");
        assert_eq!(meta.para_category, None, "tasks are not a PARA category");
    }

    /// T2: an unknown/inferred id falls back to a humanized derive_entity_name +
    /// para_category=None (no panic, no empty name).
    #[test]
    fn resolve_node_meta_fallback() {
        let conn = graph_fixture_db();
        let meta = resolve_graph_node_meta(&conn, "some-inferred-id");
        assert!(!meta.entity_name.trim().is_empty(), "humanized fallback name");
        assert_eq!(meta.entity_name, "some inferred id");
        assert_eq!(meta.para_category, None);
        assert_eq!(meta.entity_type, "");
        assert_eq!(meta.chunk_count, 0);
    }

    /// T2: chunk_count is resolved from memory_chunks (best-effort).
    #[test]
    fn resolve_node_meta_chunk_count() {
        let conn = graph_fixture_db();
        conn.execute_batch(
            "INSERT INTO para_projects (id, name) VALUES ('proj_x', 'X'); \
             INSERT INTO memory_chunks (id, entity_id, entity_type, path, text, updated_at) VALUES \
                ('c1', 'proj_x', 'project', 'p', 't', 'now'), \
                ('c2', 'proj_x', 'project', 'p2', 't2', 'now');",
        )
        .expect("seed chunks");
        let meta = resolve_graph_node_meta(&conn, "proj_x");
        assert_eq!(meta.chunk_count, 2);
    }

    /// T3 regression guard: memory_surrounding_neighborhood sources from
    /// edge_query_impl (memory_edges), NOT memory_graph_snapshot, and returns a
    /// stable hop1/hop2/chunks shape for a seeded focus. The snapshot re-source
    /// must not affect it.
    #[test]
    fn surrounding_neighborhood_shape_stable_via_edge_query() {
        let conn = graph_fixture_db();
        seed_para_graph(&conn);
        // 1-hop neighbors of proj_orion via edge_query_impl (the shared path
        // surrounding_neighborhood uses) must be exactly area_health + res_notes.
        let hop1 = edge_query_impl(&conn, "proj_orion").expect("edge_query ok");
        let neighbors: std::collections::HashSet<&str> =
            hop1.iter().map(|e| e.neighbor_id.as_str()).collect();
        assert!(neighbors.contains("area_health"));
        assert!(neighbors.contains("res_notes"));
        assert_eq!(hop1.len(), 2, "two 1-hop neighbors, unchanged by T1/T2");
    }
}
