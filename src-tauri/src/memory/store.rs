//! Memory Store Operations (Epic 6, Phase 4)
//!
//! Standalone implementation functions for memory CRUD operations.
//! Called by both Tauri commands (commands/memory.rs) and test binaries.

use crate::memory::embeddings::{EmbeddingService, hash_text};
use rusqlite::Connection;
use serde::Serialize;
use std::sync::{Arc, Mutex};

/// Result of storing a memory chunk.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreResult {
    pub chunk_id: String,
}

/// A stored memory returned by get_by_type.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMemory {
    pub id: String,
    pub text: String,
    pub source: String,
    pub memory_type: Option<String>,
    pub entity_id: Option<String>,
    pub entity_type: Option<String>,
    pub tags: Option<String>,
    pub created_at: String,
}

/// Store a learning into memory_chunks + memory_vec + memory_fts.
///
/// Uses BEGIN IMMEDIATE transaction for atomicity across all 3 tables.
/// The `service` parameter is an `Arc<EmbeddingService>` which has its own
/// internal DB connection for the embedding cache (separate from `conn`).
pub fn memory_store_impl(
    conn: &Arc<Mutex<Connection>>,
    service: &Arc<EmbeddingService>,
    content: &str,
    memory_type: &str,
    tags: Option<&str>,
    entity_id: Option<&str>,
    entity_type: Option<&str>,
) -> Result<StoreResult, String> {
    if content.is_empty() {
        return Err("Cannot store empty memory".to_string());
    }

    let hash = hash_text(content);
    let chunk_id = format!("chk_{}", &hash[..12]);

    let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // Check for duplicate
    let exists: bool = db
        .query_row(
            "SELECT COUNT(*) > 0 FROM memory_chunks WHERE hash = ?1",
            rusqlite::params![hash],
            |row| row.get(0),
        )
        .unwrap_or(false);

    if exists {
        let existing_id: String = db
            .query_row(
                "SELECT id FROM memory_chunks WHERE hash = ?1",
                rusqlite::params![hash],
                |row| row.get(0),
            )
            .map_err(|e| format!("query existing: {}", e))?;
        return Ok(StoreResult {
            chunk_id: existing_id,
        });
    }

    // Transaction for atomicity
    db.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("begin: {}", e))?;

    let result = (|| -> Result<(), String> {
        // 1. memory_chunks
        db.execute(
            "INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, tags, model) VALUES (?1, ?2, ?3, 'learning', ?4, ?5, ?6, ?7, 'multilingual-e5-small')",
            rusqlite::params![chunk_id, entity_id, entity_type, content, hash, memory_type, tags],
        )
        .map_err(|e| format!("insert memory_chunks: {}", e))?;

        // 2. memory_vec (embedding)
        // NOTE: EmbeddingService has its own internal DB for cache, so calling
        // embed_query while holding the main DB lock is safe (no deadlock).
        match service.embed_query(content) {
            Ok(embedding) => {
                let bytes: Vec<u8> = embedding.iter().flat_map(|f| f.to_le_bytes()).collect();
                db.execute(
                    "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                    rusqlite::params![chunk_id, bytes],
                )
                .map_err(|e| format!("insert memory_vec: {}", e))?;
            }
            Err(e) => {
                eprintln!("[memory_store_impl] Embedding failed: {}", e);
            }
        }

        // 3. memory_fts (all 7 columns)
        db.execute(
            "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) VALUES (?1, ?2, NULL, 'learning', ?3, ?4, ?5)",
            rusqlite::params![content, chunk_id, entity_id, entity_type, memory_type],
        )
        .map_err(|e| format!("insert memory_fts: {}", e))?;

        Ok(())
    })();

    match result {
        Ok(()) => {
            db.execute_batch("COMMIT")
                .map_err(|e| format!("commit: {}", e))?;
            Ok(StoreResult { chunk_id })
        }
        Err(e) => {
            let _ = db.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Get memory chunks filtered by type, ordered by created_at desc.
pub fn memory_get_by_type_impl(
    conn: &Arc<Mutex<Connection>>,
    memory_type: &str,
    limit: Option<usize>,
) -> Result<Vec<StoredMemory>, String> {
    let limit = limit.unwrap_or(20);
    let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    let mut stmt = db
        .prepare(
            "SELECT id, text, source, memory_type, tags, entity_id, entity_type, created_at FROM memory_chunks WHERE memory_type = ?1 AND source = 'learning' ORDER BY created_at DESC LIMIT ?2",
        )
        .map_err(|e| format!("prepare: {}", e))?;

    let rows = stmt
        .query_map(rusqlite::params![memory_type, limit as i64], |row| {
            Ok(StoredMemory {
                id: row.get(0)?,
                text: row.get(1)?,
                source: row.get::<_, String>(2).unwrap_or_default(),
                memory_type: row.get(3)?,
                entity_id: row.get(5)?,
                entity_type: row.get(6)?,
                tags: row.get(4)?,
                created_at: row.get::<_, String>(7).unwrap_or_default(),
            })
        })
        .map_err(|e| format!("query: {}", e))?;

    let mut results = Vec::new();
    for row in rows {
        if let Ok(r) = row {
            results.push(r);
        }
    }
    Ok(results)
}

/// Result of embed_pending operation.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedPendingResult {
    pub embedded: usize,
    pub total_pending: usize,
}

/// Backfill embeddings for chunks that have no vector representation.
///
/// Finds memory_chunks rows where embedding_json IS NULL AND no memory_vec row exists,
/// generates embeddings via the EmbeddingService, and inserts into both
/// memory_chunks.embedding_json and memory_vec.
///
/// Returns the number of chunks successfully embedded.
pub fn embed_pending_impl(
    conn: &Arc<Mutex<Connection>>,
    service: &Arc<EmbeddingService>,
    batch_size: usize,
) -> Result<EmbedPendingResult, String> {
    let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    // Find chunks with no vector representation.
    // NOTE: We check memory_vec (not just embedding_json IS NULL) because
    // memory_store_impl leaves embedding_json NULL but DOES insert into memory_vec.
    // Without the NOT EXISTS check, we'd wastefully re-embed all existing entries.
    let mut stmt = db
        .prepare(
            "SELECT id, text FROM memory_chunks \
             WHERE embedding_json IS NULL \
               AND NOT EXISTS (SELECT 1 FROM memory_vec WHERE memory_vec.id = memory_chunks.id) \
             ORDER BY created_at DESC LIMIT ?1",
        )
        .map_err(|e| format!("prepare: {}", e))?;

    let pending: Vec<(String, String)> = stmt
        .query_map(rusqlite::params![batch_size as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("query: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    if pending.is_empty() {
        return Ok(EmbedPendingResult {
            embedded: 0,
            total_pending: 0,
        });
    }

    // True total: how many chunks are waiting (not capped by batch_size)
    let total_pending: usize = db
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks \
             WHERE embedding_json IS NULL \
               AND NOT EXISTS (SELECT 1 FROM memory_vec WHERE memory_vec.id = memory_chunks.id)",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(pending.len() as i64) as usize;

    let mut embedded = 0;

    for (chunk_id, text) in &pending {
        match service.embed_query(text) {
            Ok(embedding) => {
                let embedding_json = serde_json::to_string(&embedding)
                    .map_err(|e| format!("serialize embedding: {}", e))?;
                let bytes: Vec<u8> = embedding.iter().flat_map(|f| f.to_le_bytes()).collect();

                // Savepoint per chunk: if INSERT INTO memory_vec fails after UPDATE,
                // rollback leaves the chunk in its original state for retry next pass.
                let sp_name = format!("sp_{}", chunk_id.replace('-', "_"));
                db.execute_batch(&format!("SAVEPOINT {}", sp_name))
                    .map_err(|e| format!("savepoint: {}", e))?;

                match (|| -> Result<(), String> {
                    // Update memory_chunks with embedding_json + model
                    db.execute(
                        "UPDATE memory_chunks SET embedding_json = ?1, model = 'multilingual-e5-small', updated_at = datetime('now') WHERE id = ?2",
                        rusqlite::params![embedding_json, chunk_id],
                    )
                    .map_err(|e| format!("update embedding_json: {}", e))?;

                    // Insert into memory_vec (upsert: delete first in case of stale row)
                    let _ = db.execute(
                        "DELETE FROM memory_vec WHERE id = ?1",
                        rusqlite::params![chunk_id],
                    );
                    db.execute(
                        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                        rusqlite::params![chunk_id, bytes],
                    )
                    .map_err(|e| format!("insert memory_vec: {}", e))?;

                    Ok(())
                })() {
                    Ok(()) => {
                        db.execute_batch(&format!("RELEASE {}", sp_name))
                            .map_err(|e| format!("release savepoint: {}", e))?;
                        embedded += 1;
                    }
                    Err(e) => {
                        eprintln!("[embed_pending] Write failed for {}: {}", chunk_id, e);
                        let _ = db.execute_batch(&format!("ROLLBACK TO {}", sp_name));
                        let _ = db.execute_batch(&format!("RELEASE {}", sp_name));
                        // Continue with remaining chunks — partial success is fine
                    }
                }
            }
            Err(e) => {
                eprintln!("[embed_pending] Failed to embed {}: {}", chunk_id, e);
                // Continue with remaining chunks — partial success is fine
            }
        }
    }

    Ok(EmbedPendingResult {
        embedded,
        total_pending,
    })
}

/// Delete a memory chunk from all 3 tables.
/// Returns true if it existed and was deleted, false if not found.
pub fn memory_delete_impl(
    conn: &Arc<Mutex<Connection>>,
    chunk_id: &str,
) -> Result<bool, String> {
    let db = conn.lock().map_err(|e| format!("DB lock: {}", e))?;

    let exists: bool = db
        .query_row(
            "SELECT COUNT(*) > 0 FROM memory_chunks WHERE id = ?1",
            rusqlite::params![chunk_id],
            |row| row.get(0),
        )
        .unwrap_or(false);

    if !exists {
        return Ok(false);
    }

    db.execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| format!("begin: {}", e))?;

    let result = (|| -> Result<(), String> {
        db.execute(
            "DELETE FROM memory_fts WHERE id = ?1",
            rusqlite::params![chunk_id],
        )
        .map_err(|e| format!("delete fts: {}", e))?;
        db.execute(
            "DELETE FROM memory_vec WHERE id = ?1",
            rusqlite::params![chunk_id],
        )
        .map_err(|e| format!("delete vec: {}", e))?;
        db.execute(
            "DELETE FROM memory_chunks WHERE id = ?1",
            rusqlite::params![chunk_id],
        )
        .map_err(|e| format!("delete chunks: {}", e))?;
        Ok(())
    })();

    match result {
        Ok(()) => {
            db.execute_batch("COMMIT")
                .map_err(|e| format!("commit: {}", e))?;
            Ok(true)
        }
        Err(e) => {
            let _ = db.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::memory::schema::{register_sqlite_vec, ensure_memory_tables};
    use rusqlite::Connection;
    use std::sync::{Arc, Mutex};

    fn setup_test_db() -> Arc<Mutex<Connection>> {
        register_sqlite_vec();
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();

        // Create pre-existing tables that ensure_memory_tables expects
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
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (2)",
            [],
        )
        .unwrap();

        ensure_memory_tables(&conn).unwrap();
        Arc::new(Mutex::new(conn))
    }

    /// Detection query used by embed_pending_impl (must match exactly).
    const PENDING_QUERY: &str = "SELECT COUNT(*) FROM memory_chunks \
        WHERE embedding_json IS NULL \
        AND NOT EXISTS (SELECT 1 FROM memory_vec WHERE memory_vec.id = memory_chunks.id)";

    #[test]
    fn test_embed_pending_empty_db() {
        let conn = setup_test_db();
        let db = conn.lock().unwrap();
        let count: i64 = db.query_row(PENDING_QUERY, [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn test_pending_chunks_detected_for_cli_entries() {
        let conn = setup_test_db();
        let db = conn.lock().unwrap();

        // Insert a chunk with no embedding (as CLI does: model='none', no memory_vec)
        db.execute(
            "INSERT INTO memory_chunks (id, text, hash, source, memory_type, model, created_at, updated_at) \
             VALUES ('chk_test1', 'test content', 'hash1', 'learning', 'TIP', 'none', datetime('now'), datetime('now'))",
            [],
        )
        .unwrap();

        let count: i64 = db.query_row(PENDING_QUERY, [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_already_embedded_chunks_not_detected() {
        // Pre-mortem Tiger #1: chunks stored via memory_store_impl have
        // embedding_json IS NULL but DO have memory_vec rows.
        // They must NOT be detected as pending.
        let conn = setup_test_db();
        let db = conn.lock().unwrap();

        db.execute(
            "INSERT INTO memory_chunks (id, text, hash, source, memory_type, model, created_at, updated_at) \
             VALUES ('chk_test2', 'already embedded', 'hash2', 'learning', 'TIP', 'multilingual-e5-small', datetime('now'), datetime('now'))",
            [],
        )
        .unwrap();

        // Insert a corresponding memory_vec row (384-dim zero vector as placeholder)
        let zero_bytes: Vec<u8> = vec![0u8; 384 * 4]; // 384 floats * 4 bytes
        db.execute(
            "INSERT INTO memory_vec (id, embedding) VALUES ('chk_test2', ?1)",
            rusqlite::params![zero_bytes],
        )
        .unwrap();

        // Should NOT be detected — it already has a vector representation
        let count: i64 = db.query_row(PENDING_QUERY, [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0);
    }
}
