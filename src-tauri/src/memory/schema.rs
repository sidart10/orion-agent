//! Memory Schema Module (Epic 6, Phase 0)
//!
//! Creates and manages all memory-related database tables:
//! - memory_chunks: Primary storage for indexed text chunks (+ enrichment columns v19,
//!   + confidence/embedding_source v20)
//! - memory_vec: sqlite-vec virtual table for vector search
//! - memory_fts: FTS5 virtual table for keyword search
//! - memory_embedding_cache: Caches embeddings from providers
//! - memory_files: Tracks indexed files for delta detection
//! - memory_sync_state: Tracks indexing progress
//! - memory_consolidations: Cross-entity synthesized insights (v19)
//! - memory_edges: Typed, weighted edges between entities/chunks (v20)
//! - entity_changes: Append-only changelog of PARA entity mutations (v21)
//! - page_versions: Hash-deduped CLAUDE.md version trail with truncated diffs (v22)
//! - extracted_text_cache: Content-hash-keyed cache of extracted PDF/HTML body text (v23, VAL-006b)
//!
//! Migration version: 23

use rusqlite::Connection;

/// Memory schema migration version
pub const MEMORY_SCHEMA_VERSION: i32 = 23;

/// One-shot marker "version" for the VAL-009 one-time index wipe+rebuild.
///
/// This is NOT a real schema version — it is a sentinel row in `schema_migrations`
/// used purely as an atomically check-and-set gate so the destructive wipe runs
/// AT MOST ONCE per database, surviving relaunches AND vault switches (both call
/// `ensure_memory_tables`). A deliberately-high value keeps it clear of the real
/// schema version sequence (currently 23) and of the legacy `2` row.
pub const ONE_TIME_WIPE_MARKER_VERSION: i32 = 9009;

/// One-shot marker "version" for the Phase-2 `entity_id` backfill
/// (PLAN-restructuring-remediation-2026-06-29). Same atomic check-and-set idiom
/// as [`ONE_TIME_WIPE_MARKER_VERSION`] — a sentinel row in `schema_migrations`
/// so the (non-destructive) backfill runs AT MOST ONCE per database. Bump this
/// value to force a re-run after a manifest change. Kept clear of the real
/// schema-version sequence and of `9009`.
pub const ENTITY_ID_BACKFILL_MARKER_VERSION: i32 = 9010;

/// Expected memory table names (for verification)
pub const MEMORY_TABLES: &[&str] = &[
    "memory_chunks",
    "memory_vec",
    "memory_fts",
    "memory_embedding_cache",
    "memory_files",
    "memory_sync_state",
    "jobs",
    "stage1_outputs",
    "memory_consolidations",
    "memory_edges",
    "entity_changes",
    "page_versions",
    "extracted_text_cache",
];

/// Register the sqlite-vec extension globally.
///
/// Must be called BEFORE any `Connection::open()` calls.
/// Uses `sqlite3_auto_extension` so all future connections get vec0.
pub fn register_sqlite_vec() {
    unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
            sqlite_vec::sqlite3_vec_init as *const (),
        )));
    }
}

/// Create all memory tables idempotently.
///
/// Creates tables, virtual tables, and indexes. Records the current
/// `MEMORY_SCHEMA_VERSION` in schema_migrations. Safe to call multiple
/// times on both fresh and pre-existing databases.
pub fn ensure_memory_tables(conn: &Connection) -> Result<(), rusqlite::Error> {
    // 1. memory_chunks — primary storage for indexed text (+ v19 enrichment columns,
    //    + v20 confidence/embedding_source columns)
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_chunks (
            id TEXT PRIMARY KEY,
            entity_id TEXT,
            entity_type TEXT,
            source TEXT NOT NULL DEFAULT 'memory',
            path TEXT,
            start_line INTEGER NOT NULL DEFAULT 0,
            end_line INTEGER NOT NULL DEFAULT 0,
            text TEXT NOT NULL,
            embedding_json TEXT,
            model TEXT NOT NULL DEFAULT 'multilingual-e5-small',
            hash TEXT NOT NULL,
            memory_type TEXT,
            tags TEXT,
            conversation_id TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            summary TEXT,
            extracted_entities TEXT,
            topics TEXT,
            importance REAL,
            confidence REAL,
            connections TEXT,
            embedding_source TEXT,
            enrichment_model TEXT,
            enriched_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_memory_chunks_entity
            ON memory_chunks(entity_id, entity_type);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_source
            ON memory_chunks(source);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_path
            ON memory_chunks(path);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_hash
            ON memory_chunks(hash);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_conversation
            ON memory_chunks(conversation_id);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_type
            ON memory_chunks(memory_type);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_updated
            ON memory_chunks(updated_at);
        "#,
    )?;

    // v19 + v20 migration: add enrichment and v20 columns to existing databases (idempotent).
    // Must run BEFORE the enrichment-column indexes below — on pre-v19 databases
    // the columns don't exist yet, so CREATE INDEX on them would fail.
    //
    // Note: the array name is kept as `v19_columns` for history — it is the unified
    // additive migration list for all post-initial-schema column additions. v20
    // appends `confidence` (REAL, orthogonal to `importance` — epistemic certainty)
    // and `embedding_source` (TEXT, e.g. 'fastembed' | 'gemini-multimodal').
    {
        let mut stmt = conn.prepare("PRAGMA table_info(memory_chunks)")?;
        let existing_cols: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .filter_map(|r| r.ok())
            .collect();

        let v19_columns = [
            ("summary", "TEXT"),
            ("extracted_entities", "TEXT"),
            ("topics", "TEXT"),
            ("importance", "REAL"),
            ("connections", "TEXT"),
            ("enrichment_model", "TEXT"),
            ("enriched_at", "TEXT"),
            // v20 additions (2026-04-17) — appended to keep existing v19 ordering stable.
            ("confidence", "REAL"),
            ("embedding_source", "TEXT"),
        ];

        for (col_name, col_type) in &v19_columns {
            if !existing_cols.iter().any(|c| c == col_name) {
                conn.execute_batch(&format!(
                    "ALTER TABLE memory_chunks ADD COLUMN {} {};",
                    col_name, col_type
                ))?;
            }
        }
    }

    // Enrichment-column indexes — placed AFTER v19 migration to guarantee
    // the columns exist on both fresh and pre-existing databases.
    conn.execute_batch(
        r#"
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_importance
            ON memory_chunks(importance);
        CREATE INDEX IF NOT EXISTS idx_memory_chunks_enriched
            ON memory_chunks(enriched_at);
        "#,
    )?;

    // 2. memory_vec — sqlite-vec virtual table for vector search
    //    IF NOT EXISTS is not supported for vec0, so check first
    let vec_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = 'memory_vec'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);

    if !vec_exists {
        conn.execute_batch(
            "CREATE VIRTUAL TABLE memory_vec USING vec0(
                id TEXT PRIMARY KEY,
                embedding float[384]
            );",
        )?;
    }

    // 3. memory_fts — FTS5 virtual table for keyword search
    //    IF NOT EXISTS is not supported for fts5 in all versions, check first
    let fts_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = 'memory_fts'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(false);

    if !fts_exists {
        conn.execute_batch(
            "CREATE VIRTUAL TABLE memory_fts USING fts5(
                text,
                id UNINDEXED,
                path UNINDEXED,
                source UNINDEXED,
                entity_id UNINDEXED,
                entity_type UNINDEXED,
                memory_type UNINDEXED,
                tokenize = 'porter'
            );",
        )?;
    }

    // 4. memory_embedding_cache — caches embeddings from providers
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

        CREATE INDEX IF NOT EXISTS idx_embedding_cache_updated
            ON memory_embedding_cache(updated_at);
        "#,
    )?;

    // 5. memory_files — tracks indexed files for delta detection
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_files (
            path TEXT PRIMARY KEY,
            source TEXT NOT NULL DEFAULT 'para',
            hash TEXT NOT NULL,
            mtime INTEGER NOT NULL,
            size INTEGER NOT NULL,
            chunk_count INTEGER DEFAULT 0,
            last_indexed_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )?;

    // 6. memory_sync_state — tracks indexing progress
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_sync_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )?;

    // 7. jobs — lease-based job coordination for extraction/consolidation pipelines
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS jobs (
            kind TEXT NOT NULL,
            job_key TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            worker_id TEXT,
            ownership_token TEXT,
            started_at INTEGER,
            finished_at INTEGER,
            lease_until INTEGER,
            retry_at INTEGER,
            retry_remaining INTEGER NOT NULL DEFAULT 3,
            last_error TEXT,
            input_watermark INTEGER NOT NULL DEFAULT 0,
            last_success_watermark INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (kind, job_key)
        );
        "#,
    )?;

    // 8. stage1_outputs — intermediate extraction results before consolidation
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS stage1_outputs (
            thread_id TEXT PRIMARY KEY,
            raw_memory TEXT NOT NULL,
            rollout_summary TEXT,
            tags TEXT,
            source_updated_at INTEGER NOT NULL,
            generated_at INTEGER NOT NULL DEFAULT (unixepoch())
        );
        "#,
    )?;

    // 9. memory_consolidations — cross-entity synthesized insights (v19)
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_consolidations (
            id TEXT PRIMARY KEY,
            source_chunk_ids TEXT NOT NULL UNIQUE,
            summary TEXT NOT NULL,
            insight TEXT,
            entities TEXT,
            topics TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )?;

    // 10. memory_consolidations_fts — FTS5 index for consolidation search (avoids O(n) LIKE scans)
    let cons_fts_exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='memory_consolidations_fts'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);

    if !cons_fts_exists {
        conn.execute_batch(
            "CREATE VIRTUAL TABLE memory_consolidations_fts USING fts5(
                summary,
                insight,
                id UNINDEXED,
                topics UNINDEXED,
                tokenize = 'porter'
            );",
        )?;
    }

    // 11. memory_edges — typed, weighted edges between entities/chunks (v20)
    //
    // Composite PK `(from_id, to_id, edge_type)` — no synthetic id column; `INSERT OR
    // REPLACE` upsert pattern. Non-bitemporal by design (no valid_from/valid_to). Edge
    // semantics (strength/confidence/decay) are structural here only; IMPL-004 will wire
    // enrichment write-back; future Phase 4 may extend.
    //
    // edge_type values (6): belongs_to, depends_on, references, related_to, spawned_from, uses.
    // source values: user, agent, inferred, yaml_sync.
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS memory_edges (
            from_id TEXT NOT NULL,
            to_id TEXT NOT NULL,
            edge_type TEXT NOT NULL,
            strength REAL NOT NULL DEFAULT 0.5,
            source TEXT NOT NULL DEFAULT 'user',
            conversation_id TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (from_id, to_id, edge_type)
        );

        CREATE INDEX IF NOT EXISTS idx_edge_from ON memory_edges(from_id);
        CREATE INDEX IF NOT EXISTS idx_edge_to ON memory_edges(to_id);
        CREATE INDEX IF NOT EXISTS idx_edge_source ON memory_edges(source);
        "#,
    )?;

    // 12. entity_changes — append-only changelog of PARA entity mutations (v21)
    //
    // One row per field-level mutation. W2-B (field-diff emission in PARA commands) is
    // the primary writer; W3-A (Dream Orient census) is the primary reader.
    //
    // change_type values (6): field_update, content_update, created, deleted, renamed,
    //                         status_transition.
    // source values: system (default, written by cron/PARA commands),
    //                user (explicit), agent (session-scoped).
    // Retention: Dream Prune deletes `source='system' AND detected_at < now-90d AND
    //            change_type != 'status_transition'` (scrubbed in W3-A+).
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS entity_changes (
            id TEXT PRIMARY KEY,
            entity_id TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            field_name TEXT,
            old_value TEXT,
            new_value TEXT,
            change_type TEXT NOT NULL,
            detected_at TEXT NOT NULL DEFAULT (datetime('now')),
            source TEXT NOT NULL DEFAULT 'system',
            conversation_id TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_echanges_entity ON entity_changes(entity_id, entity_type);
        CREATE INDEX IF NOT EXISTS idx_echanges_detected ON entity_changes(detected_at);
        "#,
    )?;

    // 13. page_versions — CLAUDE.md rollback + compiled-truth audit trail (v22)
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS page_versions (
            id TEXT PRIMARY KEY,
            path TEXT NOT NULL,
            hash TEXT NOT NULL,
            detected_at TEXT NOT NULL DEFAULT (datetime('now')),
            diff_snippet TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_page_versions_path
            ON page_versions(path, detected_at DESC);
        "#,
    )?;

    // 14. extracted_text_cache — content-hash-keyed cache of extracted PDF/HTML
    //     body text (v23, VAL-006b).
    //
    //     The Rust indexer routes PDF / HTML files through the Node extraction
    //     helper (`sidecar/memory/extract.mjs`, VAL-006a) as a subprocess. That
    //     spawn is expensive (node cold-start + pdf.js parse), so the extracted
    //     text is cached here keyed by the SHA-256 of the ORIGINAL source bytes.
    //     Before spawning the helper, the indexer looks up this cache; a hit
    //     avoids the subprocess entirely. This makes re-index and the one-time
    //     bulk migration (which re-chunks every file) cheap — extraction happens
    //     at most once per unique file content.
    //
    //     `content_hash` is the same `hash_text(<utf8-lossy bytes>)` value the
    //     indexer stores in `memory_files.hash` for the source file, so the two
    //     gates (source-hash skip + extraction cache) share a key space.
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS extracted_text_cache (
            content_hash TEXT PRIMARY KEY,
            text TEXT NOT NULL,
            extracted_at INTEGER NOT NULL DEFAULT 0
        );
        "#,
    )?;

    // Record migration version
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, datetime('now'))",
        [MEMORY_SCHEMA_VERSION],
    )?;

    // Data migration: PREFERENCE -> USER_PREFERENCE (cron extractor type mismatch fix, 2026-03-16)
    // Idempotent: no-op after first run (zero rows match). idx_memory_chunks_type makes scan O(1).
    conn.execute_batch(
        "UPDATE memory_chunks SET memory_type = 'USER_PREFERENCE' WHERE memory_type = 'PREFERENCE';
         UPDATE memory_fts SET memory_type = 'USER_PREFERENCE' WHERE memory_type = 'PREFERENCE';",
    )?;

    eprintln!(
        "[memory] Memory tables ensured (migration v{})",
        MEMORY_SCHEMA_VERSION
    );

    // VAL-009: one-time destructive wipe + off-boot full rebuild.
    //
    // Runs AT MOST ONCE per database (atomic one-shot marker, idempotent across
    // relaunches and vault switches). The synchronous part here is ONLY the fast
    // wipe+marker transaction (a handful of DELETEs). The heavy 14k-file rebuild
    // does NOT run on this boot/DB-init thread — when the wipe actually fires we
    // enqueue ONE batched FullRebuild job onto the VAL-001 reindex queue, which
    // owns its own background worker thread (`reindex_queue::enqueue_full_rebuild`).
    // Failure is non-fatal: a wipe error is logged and boot continues.
    match attempt_one_time_wipe(conn) {
        Ok(true) => {
            // The wipe committed — schedule the off-thread rebuild. The enqueue
            // is a single non-blocking channel send (returns immediately even if
            // the queue is not yet initialized, in which case the rebuild is
            // driven later by the manual "Reindex now" affordance / next boot).
            let enqueued = crate::memory::reindex_queue::enqueue_full_rebuild();
            eprintln!(
                "[memory] VAL-009 one-time wipe applied; full rebuild enqueued (off-thread): {}",
                enqueued
            );
        }
        Ok(false) => {
            // Already applied on a prior boot — chunks are normally untouched.
            // If a prior boot wiped derived rows but stale `memory_files` delta
            // state made the rebuild skip everything, enqueue a repair rebuild.
            match needs_derived_index_repair(conn) {
                Ok(true) => {
                    let enqueued = crate::memory::reindex_queue::enqueue_full_rebuild();
                    eprintln!(
                        "[memory] Derived index repair needed; full rebuild enqueued (off-thread): {}",
                        enqueued
                    );
                }
                Ok(false) => {}
                Err(e) => {
                    eprintln!(
                        "[memory] Derived index repair check failed (non-fatal): {}",
                        e
                    );
                }
            }
        }
        Err(e) => {
            eprintln!("[memory] VAL-009 one-time wipe failed (non-fatal): {}", e);
        }
    }

    // Phase 2 (PLAN-restructuring-remediation-2026-06-29): one-time entity_id
    // backfill. The forward-only indexer left historical PARA chunks with a blank
    // `entity_id` (so `knowledge_search` + `includeRelated` surfaced no graph
    // neighbors). Stamp them from each bundle manifest WITHOUT a destructive wipe.
    // Atomic one-shot marker (mirrors VAL-009) → runs at most once per DB; bump
    // ENTITY_ID_BACKFILL_MARKER_VERSION to force a re-run. Non-fatal on error.
    {
        let newly_set = conn
            .execute(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, datetime('now'))",
                [ENTITY_ID_BACKFILL_MARKER_VERSION],
            )
            .map(|_| conn.changes() == 1)
            .unwrap_or(false);
        if newly_set {
            match crate::memory::indexer::backfill_entity_ids(conn) {
                Ok(n) => eprintln!("[memory] Phase-2 entity_id backfill stamped {} chunk(s)", n),
                Err(e) => eprintln!(
                    "[memory] Phase-2 entity_id backfill failed (non-fatal): {}",
                    e
                ),
            }
        }
    }

    // Phase 4 (PLAN-restructuring-remediation-2026-06-29): reindex-completeness
    // guard. Logs (and WARNs above a threshold) the blank-`entity_id` ratio among
    // PARA chunks on every boot, so a future regression that re-introduces blank
    // entity_ids (silently degrading knowledge_search+includeRelated) is visible
    // instead of invisible. Cheap two-COUNT diagnostic; fully non-fatal.
    crate::memory::indexer::report_entity_id_completeness(conn);

    Ok(())
}

/// Detect the broken post-wipe state where source delta rows survived but the
/// actual searchable derived index is empty.
///
/// This catches existing profiles where `memory_files.chunk_count` still claims
/// files were indexed, while `memory_chunks` / `memory_fts` were wiped. In that
/// state a normal hash-gated rebuild can skip unchanged files unless the indexer
/// also verifies derived rows per path.
pub fn needs_derived_index_repair(conn: &Connection) -> Result<bool, String> {
    let claimed_chunks: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(chunk_count), 0) FROM memory_files",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("sum memory_files.chunk_count: {}", e))?;
    if claimed_chunks <= 0 {
        return Ok(false);
    }

    let chunk_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
        .map_err(|e| format!("count memory_chunks: {}", e))?;
    let fts_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_fts", [], |r| r.get(0))
        .map_err(|e| format!("count memory_fts: {}", e))?;
    Ok(chunk_count == 0 || fts_count == 0)
}

/// VAL-009 — atomically check-and-set the one-shot marker and, ONLY if it was
/// newly set, wipe the derived index tables and prune dangling edges, all inside
/// a SINGLE transaction.
///
/// Returns `Ok(true)` when the wipe actually ran (marker newly inserted on THIS
/// call); `Ok(false)` when the marker was already present (a prior boot / vault
/// switch already wiped) — in which case NOTHING is written and existing chunks
/// are untouched. The destructive work and the marker commit are one atomic unit:
/// a crash before `commit()` rolls back BOTH (no half-state where the marker is
/// set but the index is left empty, nor vice-versa).
///
/// Pure with respect to the reindex queue — it does NOT enqueue the rebuild.
/// The caller (`ensure_memory_tables`) is responsible for firing the off-thread
/// `enqueue_full_rebuild()` when this returns `true`. This keeps the destructive
/// gate fully unit-testable without a live worker thread.
///
/// # What is wiped (DERIVED index only — source files are never touched)
/// - `memory_chunks` (primary chunk storage)
/// - `memory_vec` (sqlite-vec virtual table)
/// - `memory_fts` (FTS5 virtual table)
/// - `extracted_text_cache` (stale PDF/HTML extractions — re-extracted on rebuild
///   under the new VAL-006b local-text representation, eliminating double-PDF rows)
///
/// Dangling `memory_edges` are pruned via [`crate::memory::indexer::reconcile_orphans`].
/// The markdown / PDF / HTML source files (the source of truth) are NOT touched.
pub fn attempt_one_time_wipe(conn: &Connection) -> Result<bool, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("VAL-009 begin txn: {}", e))?;

    // Atomic check-and-set: INSERT OR IGNORE returns 1 change only when the row
    // was newly inserted (marker absent → this is the FIRST run). A second call
    // (marker present) ignores the insert and reports 0 changes → no-op.
    tx.execute(
        "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, datetime('now'))",
        [ONE_TIME_WIPE_MARKER_VERSION],
    )
    .map_err(|e| format!("VAL-009 marker insert: {}", e))?;

    let newly_set = tx.changes() == 1;
    if !newly_set {
        // Marker already present — already wiped on a prior boot/vault-switch.
        // Drop the (empty) transaction without committing; nothing changed.
        return Ok(false);
    }

    // First run on this DB: wipe the derived index tables in the SAME txn as the
    // marker. memory_vec / memory_fts are virtual tables — `DELETE FROM <t>`
    // clears all rows (no WHERE = whole-table clear).
    tx.execute_batch(
        "DELETE FROM memory_vec; \
         DELETE FROM memory_fts; \
         DELETE FROM memory_chunks; \
         DELETE FROM extracted_text_cache;",
    )
    .map_err(|e| format!("VAL-009 wipe derived tables: {}", e))?;

    // Prune dangling memory_edges (endpoints with no backing PARA row). Defensive:
    // tolerates a missing `memory_edges` / `para_*` table (minimal/test DB) by
    // contributing 0 — never fails the whole migration.
    // `Transaction` derefs to `Connection`; pass the deref so the prune runs on
    // the SAME open transaction (its DELETEs are part of the atomic unit).
    crate::memory::indexer::reconcile_orphans(&tx)
        .map_err(|e| format!("VAL-009 dangling-edge prune: {}", e))?;

    tx.commit()
        .map_err(|e| format!("VAL-009 commit wipe+marker: {}", e))?;

    Ok(true)
}

// =============================================================================
// Tests — TDD RED phase (Epic 6, Phase 0)
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    /// Helper: Create an in-memory DB with sqlite-vec loaded and pre-existing tables.
    /// Mirrors production DbState::new() setup.
    fn setup_test_db() -> Connection {
        // Register sqlite-vec extension globally (must happen before open)
        register_sqlite_vec();

        let conn = Connection::open_in_memory().expect("Failed to open in-memory DB");

        // Set pragmas matching production
        conn.pragma_update(None, "journal_mode", "WAL").ok(); // WAL may not work for :memory:
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();

        // Create pre-existing tables (simulating what DbState::new() already does)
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

        // Record migration version 2 (pre-existing)
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (2)",
            [],
        )
        .unwrap();

        // Insert a test row into tool_permission_memory (for T11 regression test)
        conn.execute(
            "INSERT INTO tool_permission_memory (tool_name, decision, scope) VALUES ('test_tool', 'allow', 'permanent')",
            [],
        )
        .unwrap();

        // Now create memory tables
        ensure_memory_tables(&conn).expect("ensure_memory_tables failed");

        conn
    }

    // =========================================================================
    // T1: sqlite-vec extension loads successfully
    // =========================================================================
    #[test]
    fn t1_vec_version_returns_valid_string() {
        let conn = setup_test_db();
        let version: String = conn
            .query_row("SELECT vec_version()", [], |r| r.get(0))
            .expect("vec_version() query failed");

        assert!(!version.is_empty(), "vec_version() returned empty string");
        assert!(
            version.starts_with('v'),
            "vec_version() should start with 'v', got: {}",
            version
        );
    }

    // =========================================================================
    // T2: All 6 tables/virtual tables exist
    // =========================================================================
    #[test]
    fn t2_all_memory_tables_exist() {
        let conn = setup_test_db();

        for table_name in MEMORY_TABLES {
            let exists: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM sqlite_master WHERE name = ?1",
                    [table_name],
                    |r| r.get(0),
                )
                .unwrap_or(false);

            assert!(
                exists,
                "Table '{}' does not exist in sqlite_master",
                table_name
            );
        }
    }

    // =========================================================================
    // T3: memory_chunks has all 25 columns (16 original + 7 enrichment v19 + 2 v20)
    // =========================================================================
    #[test]
    fn t3_memory_chunks_has_correct_columns() {
        let conn = setup_test_db();

        let expected_columns = vec![
            "id",
            "entity_id",
            "entity_type",
            "source",
            "path",
            "start_line",
            "end_line",
            "text",
            "embedding_json",
            "model",
            "hash",
            "memory_type",
            "tags",
            "conversation_id",
            "created_at",
            "updated_at",
            // v19 enrichment columns
            "summary",
            "extracted_entities",
            "topics",
            "importance",
            // v20 addition — epistemic certainty, appended after importance
            "confidence",
            "connections",
            // v20 addition — embedding provenance ('fastembed' | 'gemini-multimodal')
            "embedding_source",
            "enrichment_model",
            "enriched_at",
        ];

        let mut stmt = conn
            .prepare("PRAGMA table_info(memory_chunks)")
            .expect("PRAGMA table_info failed");

        let columns: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("query_map failed")
            .filter_map(|r| r.ok())
            .collect();

        for expected in &expected_columns {
            assert!(
                columns.contains(&expected.to_string()),
                "memory_chunks missing column '{}'. Found: {:?}",
                expected,
                columns
            );
        }

        assert_eq!(
            columns.len(),
            expected_columns.len(),
            "memory_chunks has {} columns, expected {}. Columns: {:?}",
            columns.len(),
            expected_columns.len(),
            columns
        );
    }

    // =========================================================================
    // T4: memory_vec accepts float[384] vector insertion + KNN query
    // =========================================================================
    #[test]
    fn t4_memory_vec_insert_and_knn_query() {
        let conn = setup_test_db();

        // Create a 384-dim vector as raw bytes (f32 little-endian)
        let dims = 384;
        let mut vec1 = vec![0.0f32; dims];
        vec1[0] = 1.0;
        vec1[1] = 0.5;
        let vec1_bytes: Vec<u8> = vec1.iter().flat_map(|f| f.to_le_bytes()).collect();

        let mut vec2 = vec![0.0f32; dims];
        vec2[0] = 0.9;
        vec2[1] = 0.4;
        let vec2_bytes: Vec<u8> = vec2.iter().flat_map(|f| f.to_le_bytes()).collect();

        // Insert vectors
        conn.execute(
            "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
            rusqlite::params!["chunk_aaa", vec1_bytes],
        )
        .expect("Failed to insert vector 1");

        conn.execute(
            "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
            rusqlite::params!["chunk_bbb", vec2_bytes],
        )
        .expect("Failed to insert vector 2");

        // KNN query: find nearest to vec1
        let query_bytes: Vec<u8> = vec1.iter().flat_map(|f| f.to_le_bytes()).collect();

        let mut stmt = conn
            .prepare(
                "SELECT id, distance
                 FROM memory_vec
                 WHERE embedding MATCH ?1
                 ORDER BY distance
                 LIMIT 2",
            )
            .expect("Failed to prepare KNN query");

        let results: Vec<(String, f64)> = stmt
            .query_map([query_bytes], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
            })
            .expect("KNN query failed")
            .filter_map(|r| r.ok())
            .collect();

        assert_eq!(results.len(), 2, "Expected 2 KNN results");
        // First result should be vec1 (distance 0.0 — exact match)
        assert_eq!(results[0].0, "chunk_aaa");
        assert!(
            results[0].1 < 0.01,
            "Exact match distance should be ~0, got {}",
            results[0].1
        );
        // Second result should be vec2 (close but not exact)
        assert_eq!(results[1].0, "chunk_bbb");
    }

    // =========================================================================
    // T4b: Wrong dimension vector is rejected
    // =========================================================================
    #[test]
    fn t4b_wrong_dimension_vector_rejected() {
        let conn = setup_test_db();

        // Create a 128-dim vector (wrong size — table expects 384)
        let wrong_vec = vec![0.0f32; 128];
        let wrong_bytes: Vec<u8> = wrong_vec.iter().flat_map(|f| f.to_le_bytes()).collect();

        let result = conn.execute(
            "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
            rusqlite::params!["chunk_wrong", wrong_bytes],
        );

        assert!(
            result.is_err(),
            "Inserting a 128-dim vector into a 384-dim table should fail"
        );
    }

    // =========================================================================
    // T5: memory_fts accepts text and MATCH query works
    // =========================================================================
    #[test]
    fn t5_memory_fts_insert_and_match() {
        let conn = setup_test_db();

        conn.execute(
            "INSERT INTO memory_fts (id, text, path, source, entity_id, entity_type, memory_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "chunk_fts1",
                "The quick brown fox jumps over the lazy dog",
                "areas/health/notes.md",
                "para",
                "area_health",
                "area",
                rusqlite::types::Null,
            ],
        )
        .expect("Failed to insert into memory_fts");

        // FTS5 MATCH query
        let result: String = conn
            .query_row(
                "SELECT id FROM memory_fts WHERE memory_fts MATCH '\"quick brown\"'",
                [],
                |row| row.get(0),
            )
            .expect("FTS5 MATCH query failed");

        assert_eq!(result, "chunk_fts1");
    }

    // =========================================================================
    // T5b: Porter stemmer matches "run" to "running"
    // =========================================================================
    #[test]
    fn t5b_fts_porter_stemmer_works() {
        let conn = setup_test_db();

        conn.execute(
            "INSERT INTO memory_fts (id, text, path, source, entity_id, entity_type, memory_type)
             VALUES ('chunk_stem', 'I was running through the park yesterday', 'test.md', 'para', NULL, 'area', NULL)",
            [],
        )
        .expect("Failed to insert for stemmer test");

        // "run" should match "running" via Porter stemmer
        let result: String = conn
            .query_row(
                "SELECT id FROM memory_fts WHERE memory_fts MATCH 'run'",
                [],
                |row| row.get(0),
            )
            .expect("Porter stemmer MATCH failed — 'run' should match 'running'");

        assert_eq!(result, "chunk_stem");
    }

    // =========================================================================
    // T6: memory_embedding_cache composite PK enforced
    // =========================================================================
    #[test]
    fn t6_embedding_cache_composite_pk() {
        let conn = setup_test_db();

        // Insert a cache entry
        conn.execute(
            "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims)
             VALUES ('local', 'e5-small', 'abc123', '[0.1, 0.2]', 384)",
            [],
        )
        .expect("Failed to insert cache entry");

        // Same PK should conflict
        let result = conn.execute(
            "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims)
             VALUES ('local', 'e5-small', 'abc123', '[0.3, 0.4]', 384)",
            [],
        );

        assert!(
            result.is_err(),
            "Duplicate composite PK (provider, model, hash) should fail"
        );

        // Different hash should succeed
        conn.execute(
            "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims)
             VALUES ('local', 'e5-small', 'def456', '[0.5, 0.6]', 384)",
            [],
        )
        .expect("Different hash should succeed");
    }

    // =========================================================================
    // T7: memory_files has correct columns + PK on path
    // =========================================================================
    #[test]
    fn t7_memory_files_columns_and_pk() {
        let conn = setup_test_db();

        let expected_columns = vec![
            "path",
            "source",
            "hash",
            "mtime",
            "size",
            "chunk_count",
            "last_indexed_at",
        ];

        let mut stmt = conn.prepare("PRAGMA table_info(memory_files)").unwrap();

        let columns: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();

        for expected in &expected_columns {
            assert!(
                columns.contains(&expected.to_string()),
                "memory_files missing column '{}'",
                expected
            );
        }

        // PK constraint: duplicate path should fail
        conn.execute(
            "INSERT INTO memory_files (path, source, hash, mtime, size) VALUES ('test.md', 'para', 'hash1', 1000, 500)",
            [],
        )
        .unwrap();

        let result = conn.execute(
            "INSERT INTO memory_files (path, source, hash, mtime, size) VALUES ('test.md', 'para', 'hash2', 2000, 600)",
            [],
        );

        assert!(
            result.is_err(),
            "Duplicate path PK in memory_files should fail"
        );
    }

    // =========================================================================
    // T8: memory_sync_state key-value upsert
    // =========================================================================
    #[test]
    fn t8_memory_sync_state_upsert() {
        let conn = setup_test_db();

        // Insert
        conn.execute(
            "INSERT OR REPLACE INTO memory_sync_state (key, value) VALUES ('last_para_sync', '2026-02-11T00:00:00Z')",
            [],
        )
        .unwrap();

        let val: String = conn
            .query_row(
                "SELECT value FROM memory_sync_state WHERE key = 'last_para_sync'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(val, "2026-02-11T00:00:00Z");

        // Upsert (replace)
        conn.execute(
            "INSERT OR REPLACE INTO memory_sync_state (key, value) VALUES ('last_para_sync', '2026-02-11T12:00:00Z')",
            [],
        )
        .unwrap();

        let val2: String = conn
            .query_row(
                "SELECT value FROM memory_sync_state WHERE key = 'last_para_sync'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(val2, "2026-02-11T12:00:00Z");

        // Only one row should exist
        let count: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM memory_sync_state WHERE key = 'last_para_sync'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    // =========================================================================
    // T9: Current migration version (MEMORY_SCHEMA_VERSION) recorded in
    //     schema_migrations with a non-empty applied_at timestamp.
    // =========================================================================
    #[test]
    fn t9_migration_version_recorded() {
        let conn = setup_test_db();

        let version: i32 = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = ?1",
                [MEMORY_SCHEMA_VERSION],
                |row| row.get(0),
            )
            .expect("current MEMORY_SCHEMA_VERSION not found in schema_migrations");

        assert_eq!(version, MEMORY_SCHEMA_VERSION);

        // Verify applied_at is set
        let applied_at: String = conn
            .query_row(
                "SELECT applied_at FROM schema_migrations WHERE version = ?1",
                [MEMORY_SCHEMA_VERSION],
                |row| row.get(0),
            )
            .expect("applied_at not set for current MEMORY_SCHEMA_VERSION");

        assert!(!applied_at.is_empty(), "applied_at should not be empty");
    }

    // =========================================================================
    // T10: Idempotency — calling ensure_memory_tables twice doesn't error
    // =========================================================================
    #[test]
    fn t10_idempotent_double_call() {
        let conn = setup_test_db(); // First call happens in setup

        // Second call should not error
        ensure_memory_tables(&conn).expect("Second call to ensure_memory_tables should succeed");

        // Tables should still exist and be functional
        let count: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name LIKE 'memory_%'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert!(count >= 6, "Expected ≥6 memory tables, got {}", count);
    }

    // =========================================================================
    // T11: Pre-existing tables unaffected
    // =========================================================================
    #[test]
    fn t11_existing_tables_unaffected() {
        let conn = setup_test_db();

        // Verify pre-existing migration version 2 still present
        let v2: i32 = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = 2",
                [],
                |row| row.get(0),
            )
            .expect("Migration version 2 should still exist");
        assert_eq!(v2, 2);

        // Verify pre-existing tool_permission_memory row still present
        let tool: String = conn
            .query_row(
                "SELECT tool_name FROM tool_permission_memory WHERE tool_name = 'test_tool'",
                [],
                |row| row.get(0),
            )
            .expect("Pre-existing tool_permission_memory row should still exist");
        assert_eq!(tool, "test_tool");
    }

    // =========================================================================
    // T14: All memory_chunks indexes exist
    // =========================================================================
    #[test]
    fn t14_memory_chunks_indexes_exist() {
        let conn = setup_test_db();

        let expected_indexes = vec![
            "idx_memory_chunks_entity",
            "idx_memory_chunks_source",
            "idx_memory_chunks_path",
            "idx_memory_chunks_hash",
            "idx_memory_chunks_conversation",
            "idx_memory_chunks_type",
            "idx_memory_chunks_updated",
            // v19 indexes
            "idx_memory_chunks_importance",
            "idx_memory_chunks_enriched",
        ];

        for idx_name in &expected_indexes {
            let exists: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = ?1",
                    [idx_name],
                    |r| r.get(0),
                )
                .unwrap_or(false);

            assert!(exists, "Index '{}' does not exist", idx_name);
        }
    }

    // =========================================================================
    // T15: Embedding cache index exists
    // =========================================================================
    #[test]
    fn t15_embedding_cache_index_exists() {
        let conn = setup_test_db();

        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = 'idx_embedding_cache_updated'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);

        assert!(exists, "Index 'idx_embedding_cache_updated' does not exist");
    }

    // =========================================================================
    // T16: Jobs table exists with correct schema
    // =========================================================================
    #[test]
    fn t16_jobs_table_exists() {
        let conn = setup_test_db();
        ensure_memory_tables(&conn).unwrap();

        // Verify table exists
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'jobs'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(exists, "jobs table should exist");

        // Verify we can insert and query
        conn.execute(
            "INSERT INTO jobs (kind, job_key, status) VALUES ('extraction', 'conversations', 'pending')",
            [],
        )
        .unwrap();

        let status: String = conn
            .query_row(
                "SELECT status FROM jobs WHERE kind = 'extraction' AND job_key = 'conversations'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(status, "pending");
    }

    // =========================================================================
    // T17: Stage1 outputs table exists with correct schema
    // =========================================================================
    #[test]
    fn t17_stage1_outputs_table_exists() {
        let conn = setup_test_db();
        ensure_memory_tables(&conn).unwrap();

        // Verify table exists
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'stage1_outputs'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(exists, "stage1_outputs table should exist");

        // Verify we can insert
        conn.execute(
            "INSERT INTO stage1_outputs (thread_id, raw_memory, source_updated_at) VALUES ('conv_123', 'test memory', 1711234567)",
            [],
        )
        .unwrap();

        let raw: String = conn
            .query_row(
                "SELECT raw_memory FROM stage1_outputs WHERE thread_id = 'conv_123'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(raw, "test memory");
    }

    // =========================================================================
    // T18: v19 enrichment columns exist and accept NULL
    // =========================================================================
    #[test]
    fn t18_v19_enrichment_columns_exist() {
        let conn = setup_test_db();

        // Insert a chunk with only the original columns (enrichment columns default to NULL)
        conn.execute(
            "INSERT INTO memory_chunks (id, text, hash, source) VALUES ('chunk_t18', 'test text', 'hash_t18', 'para')",
            [],
        )
        .unwrap();

        // All 7 enrichment columns should be NULL
        let row = conn
            .query_row(
                "SELECT summary, extracted_entities, topics, importance, connections, enrichment_model, enriched_at FROM memory_chunks WHERE id = 'chunk_t18'",
                [],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<f64>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, Option<String>>(6)?,
                    ))
                },
            )
            .unwrap();

        assert!(row.0.is_none(), "summary should be NULL");
        assert!(row.1.is_none(), "extracted_entities should be NULL");
        assert!(row.2.is_none(), "topics should be NULL");
        assert!(row.3.is_none(), "importance should be NULL");
        assert!(row.4.is_none(), "connections should be NULL");
        assert!(row.5.is_none(), "enrichment_model should be NULL");
        assert!(row.6.is_none(), "enriched_at should be NULL");

        // Now update with enrichment data
        conn.execute(
            "UPDATE memory_chunks SET summary = 'A test chunk', extracted_entities = '[\"entity1\"]', topics = '[\"topic1\"]', importance = 0.85, connections = '[\"chunk_other\"]', enrichment_model = 'gemini-flash', enriched_at = datetime('now') WHERE id = 'chunk_t18'",
            [],
        )
        .unwrap();

        let importance: f64 = conn
            .query_row(
                "SELECT importance FROM memory_chunks WHERE id = 'chunk_t18'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            (importance - 0.85).abs() < 0.001,
            "importance should be 0.85"
        );
    }

    // =========================================================================
    // T19: memory_consolidations CRUD
    // =========================================================================
    #[test]
    fn t19_consolidations_crud() {
        let conn = setup_test_db();

        // Verify table exists
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'memory_consolidations'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(exists, "memory_consolidations table should exist");

        // Insert
        conn.execute(
            "INSERT INTO memory_consolidations (id, source_chunk_ids, summary, insight, entities, topics) VALUES ('cons_1', '[\"chunk_a\",\"chunk_b\"]', 'Combined insight about auth patterns', 'Auth tokens should be rotated daily', '[\"auth\",\"tokens\"]', '[\"security\",\"auth\"]')",
            [],
        )
        .unwrap();

        // Read back
        let summary: String = conn
            .query_row(
                "SELECT summary FROM memory_consolidations WHERE id = 'cons_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(summary, "Combined insight about auth patterns");

        // Verify created_at is auto-set
        let created: String = conn
            .query_row(
                "SELECT created_at FROM memory_consolidations WHERE id = 'cons_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!created.is_empty(), "created_at should be auto-set");

        // PK constraint
        let result = conn.execute(
            "INSERT INTO memory_consolidations (id, source_chunk_ids, summary) VALUES ('cons_1', '[]', 'dupe')",
            [],
        );
        assert!(result.is_err(), "Duplicate PK should fail");
    }

    // =========================================================================
    // T20: Backward compatibility — ALTER TABLE migration for existing DBs
    // =========================================================================
    #[test]
    fn t20_backward_compat_alter_table_migration() {
        // Simulate a v18 database (no enrichment columns) and verify migration
        register_sqlite_vec();
        let conn = Connection::open_in_memory().expect("open failed");
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();

        // Create schema_migrations (required by ensure_memory_tables)
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
            [],
        )
        .unwrap();

        // Create a v18 memory_chunks (no enrichment columns)
        conn.execute_batch(
            r#"
            CREATE TABLE memory_chunks (
                id TEXT PRIMARY KEY,
                entity_id TEXT,
                entity_type TEXT,
                source TEXT NOT NULL DEFAULT 'memory',
                path TEXT,
                start_line INTEGER NOT NULL DEFAULT 0,
                end_line INTEGER NOT NULL DEFAULT 0,
                text TEXT NOT NULL,
                embedding_json TEXT,
                model TEXT NOT NULL DEFAULT 'multilingual-e5-small',
                hash TEXT NOT NULL,
                memory_type TEXT,
                tags TEXT,
                conversation_id TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            "#,
        )
        .unwrap();

        // Pre-set the VAL-009 one-shot wipe marker so the (separate) column
        // migration this test exercises is NOT preceded by the one-time index
        // wipe. This mirrors the steady state of any DB that has already run the
        // one-time wipe once: a later `ensure_memory_tables` (relaunch / column
        // add) must preserve existing chunks. The wipe itself is covered by the
        // dedicated `val009_*` tests below.
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version) VALUES (?1)",
            [ONE_TIME_WIPE_MARKER_VERSION],
        )
        .unwrap();

        // Insert a row before migration
        conn.execute(
            "INSERT INTO memory_chunks (id, text, hash, source) VALUES ('old_chunk', 'old data', 'hash_old', 'para')",
            [],
        )
        .unwrap();

        // Run ensure_memory_tables — should add missing columns via ALTER TABLE
        ensure_memory_tables(&conn).expect("ensure_memory_tables should handle v18->v19 migration");

        // Verify old data preserved with NULL enrichment columns
        let summary: Option<String> = conn
            .query_row(
                "SELECT summary FROM memory_chunks WHERE id = 'old_chunk'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            summary.is_none(),
            "Old chunk should have NULL summary after migration"
        );

        // Verify new columns are writable
        conn.execute(
            "UPDATE memory_chunks SET importance = 0.5, enrichment_model = 'test' WHERE id = 'old_chunk'",
            [],
        )
        .unwrap();

        let importance: f64 = conn
            .query_row(
                "SELECT importance FROM memory_chunks WHERE id = 'old_chunk'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!((importance - 0.5).abs() < 0.001);

        // Verify all 25 columns exist (16 original + 7 v19 enrichment + 2 v20 additions)
        let mut stmt = conn.prepare("PRAGMA table_info(memory_chunks)").unwrap();
        let columns: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert_eq!(
            columns.len(),
            25,
            "Should have 25 columns after migration, got: {:?}",
            columns
        );
    }

    // =========================================================================
    // T21 (v20): `confidence` REAL column exists on memory_chunks
    // =========================================================================
    #[test]
    fn t21_v20_confidence_column_exists() {
        let conn = setup_test_db();

        let mut stmt = conn
            .prepare("PRAGMA table_info(memory_chunks)")
            .expect("PRAGMA table_info failed");

        // PRAGMA table_info columns: cid, name, type, notnull, dflt_value, pk
        let rows: Vec<(String, String)> = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(1)?, row.get::<_, String>(2)?))
            })
            .expect("query_map failed")
            .filter_map(|r| r.ok())
            .collect();

        let confidence_col = rows
            .iter()
            .find(|(name, _)| name == "confidence")
            .expect("memory_chunks is missing the v20 `confidence` column");

        // SQLite type affinity: column declared as REAL must report "REAL"
        // (type affinity is case-insensitive but sqlite preserves declared case).
        assert_eq!(
            confidence_col.1.to_uppercase(),
            "REAL",
            "`confidence` column has unexpected declared type: {:?}",
            confidence_col.1
        );

        // Writable and nullable (epistemic score 0.0–1.0; NULL for un-enriched rows).
        conn.execute(
            "INSERT INTO memory_chunks (id, text, hash, source, confidence) VALUES ('chunk_t21', 'test', 'hash_t21', 'para', 0.85)",
            [],
        )
        .expect("should insert row with confidence=0.85");

        let stored: Option<f64> = conn
            .query_row(
                "SELECT confidence FROM memory_chunks WHERE id = 'chunk_t21'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(stored.is_some(), "inserted confidence should not be NULL");
        assert!((stored.unwrap() - 0.85).abs() < 1e-6);
    }

    // =========================================================================
    // T22 (v20): `embedding_source` TEXT column exists on memory_chunks
    // =========================================================================
    #[test]
    fn t22_v20_embedding_source_column_exists() {
        let conn = setup_test_db();

        let mut stmt = conn
            .prepare("PRAGMA table_info(memory_chunks)")
            .expect("PRAGMA table_info failed");

        let rows: Vec<(String, String)> = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(1)?, row.get::<_, String>(2)?))
            })
            .expect("query_map failed")
            .filter_map(|r| r.ok())
            .collect();

        let es_col = rows
            .iter()
            .find(|(name, _)| name == "embedding_source")
            .expect("memory_chunks is missing the v20 `embedding_source` column");

        assert_eq!(
            es_col.1.to_uppercase(),
            "TEXT",
            "`embedding_source` column has unexpected declared type: {:?}",
            es_col.1
        );

        // Writable with representative provenance labels.
        for (id, label) in [
            ("chunk_t22_text", "fastembed"),
            ("chunk_t22_media", "gemini-multimodal"),
        ] {
            conn.execute(
                "INSERT INTO memory_chunks (id, text, hash, source, embedding_source) VALUES (?1, 'test', ?1, 'para', ?2)",
                rusqlite::params![id, label],
            )
            .expect("should insert row with embedding_source label");

            let stored: Option<String> = conn
                .query_row(
                    "SELECT embedding_source FROM memory_chunks WHERE id = ?1",
                    [id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(stored.as_deref(), Some(label));
        }
    }

    // =========================================================================
    // T23 (v20): memory_edges table structure — 7 columns, composite PK,
    //            3 indexes. Composite PK enforces uniqueness of
    //            (from_id, to_id, edge_type).
    // =========================================================================
    #[test]
    fn t23_v20_memory_edges_table_exists_with_correct_columns() {
        let conn = setup_test_db();

        // Table exists.
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'memory_edges'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(
            exists,
            "memory_edges table should exist after v20 migration"
        );

        // Column shape: (from_id, to_id, edge_type, strength, source, conversation_id,
        // created_at, updated_at) — 8 columns total.
        let expected_edge_columns = vec![
            "from_id",
            "to_id",
            "edge_type",
            "strength",
            "source",
            "conversation_id",
            "created_at",
            "updated_at",
        ];
        let mut stmt = conn
            .prepare("PRAGMA table_info(memory_edges)")
            .expect("PRAGMA table_info(memory_edges) failed");
        let rows: Vec<(String, i32)> = stmt
            .query_map([], |row| {
                // (name, pk) — pk field is the composite-key index (1-based)
                Ok((row.get::<_, String>(1)?, row.get::<_, i32>(5)?))
            })
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();

        let column_names: Vec<String> = rows.iter().map(|(n, _)| n.clone()).collect();
        for expected in &expected_edge_columns {
            assert!(
                column_names.contains(&expected.to_string()),
                "memory_edges missing column '{}'. Found: {:?}",
                expected,
                column_names
            );
        }
        assert_eq!(
            column_names.len(),
            expected_edge_columns.len(),
            "memory_edges should have {} columns, found {}: {:?}",
            expected_edge_columns.len(),
            column_names.len(),
            column_names
        );

        // Composite PK: `from_id`, `to_id`, `edge_type` must have pk > 0.
        // The pk value is the column's 1-based position in the PRIMARY KEY clause.
        for pk_col in ["from_id", "to_id", "edge_type"] {
            let pk_rank = rows
                .iter()
                .find(|(n, _)| n == pk_col)
                .map(|(_, pk)| *pk)
                .expect("pk column missing");
            assert!(
                pk_rank > 0,
                "{} should be part of the composite PK (pk > 0), got pk={}",
                pk_col,
                pk_rank
            );
        }

        // Non-PK columns should have pk == 0.
        for non_pk_col in [
            "strength",
            "source",
            "conversation_id",
            "created_at",
            "updated_at",
        ] {
            let pk_rank = rows
                .iter()
                .find(|(n, _)| n == non_pk_col)
                .map(|(_, pk)| *pk)
                .expect("column missing");
            assert_eq!(
                pk_rank, 0,
                "{} should NOT be part of the PK (pk == 0), got pk={}",
                non_pk_col, pk_rank
            );
        }

        // Indexes: idx_edge_from, idx_edge_to, idx_edge_source all exist.
        for idx_name in ["idx_edge_from", "idx_edge_to", "idx_edge_source"] {
            let idx_exists: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'index' AND name = ?1",
                    [idx_name],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            assert!(
                idx_exists,
                "expected memory_edges index '{}' missing",
                idx_name
            );
        }

        // Composite PK uniqueness: same (from_id, to_id, edge_type) tuple should conflict.
        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
             VALUES ('proj_a', 'res_b', 'uses', 0.7, 'user')",
            [],
        )
        .expect("initial edge insert should succeed");

        let dup_result = conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
             VALUES ('proj_a', 'res_b', 'uses', 0.4, 'agent')",
            [],
        );
        assert!(
            dup_result.is_err(),
            "composite PK (from_id, to_id, edge_type) should reject duplicate tuple"
        );

        // Distinct edge_type on the same endpoints should succeed.
        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
             VALUES ('proj_a', 'res_b', 'references', 0.5, 'inferred')",
            [],
        )
        .expect("different edge_type on same endpoints should succeed");
    }

    // =========================================================================
    // T24 (v20): ensure_memory_tables() is idempotent across v20 additions.
    // Calling it twice on a fresh in-memory DB should not error — protecting
    // against double-ADD COLUMN or duplicate index creation.
    // =========================================================================
    #[test]
    fn t24_v20_ensure_memory_tables_idempotent() {
        let conn = setup_test_db(); // First ensure_memory_tables call in setup.

        // Second call — exercises v19/v20 ALTER TABLE loop on already-populated schema.
        ensure_memory_tables(&conn).expect("second ensure_memory_tables call should succeed");

        // Third call for belt-and-braces.
        ensure_memory_tables(&conn).expect("third ensure_memory_tables call should succeed");

        // Column count did not drift.
        let mut stmt = conn.prepare("PRAGMA table_info(memory_chunks)").unwrap();
        let columns: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert_eq!(
            columns.len(),
            25,
            "idempotent runs should not duplicate or lose columns, got: {:?}",
            columns
        );

        // memory_edges still exists after multiple runs.
        let edges_exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = 'memory_edges'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        assert!(
            edges_exists,
            "memory_edges should still exist after repeated ensure_memory_tables calls"
        );
    }

    // =========================================================================
    // VAL-009: one-time index wipe + off-boot rebuild migration.
    //
    // The gate is the atomic check-and-set of the ONE_TIME_WIPE_MARKER_VERSION
    // (9009) row in schema_migrations. NOTE: `setup_test_db()` calls
    // `ensure_memory_tables`, which now runs `attempt_one_time_wipe` ONCE during
    // setup (on an empty DB → harmless wipe that sets the marker). So before
    // exercising the wipe in a test we RESET the gate by deleting the 9009 row,
    // simulating a fresh, never-migrated database.
    // =========================================================================

    use crate::memory::indexer::{MemoryIndexer, MEMORY_VEC_DIMS};
    use std::sync::{Arc, Mutex};

    /// Delete the one-shot marker so `attempt_one_time_wipe` will fire again,
    /// simulating a never-migrated DB (setup already set it on an empty table).
    fn reset_wipe_marker(conn: &Connection) {
        conn.execute(
            "DELETE FROM schema_migrations WHERE version = ?1",
            [ONE_TIME_WIPE_MARKER_VERSION],
        )
        .expect("reset wipe marker");
    }

    fn marker_present(conn: &Connection) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM schema_migrations WHERE version = ?1",
            [ONE_TIME_WIPE_MARKER_VERSION],
            |r| r.get::<_, i64>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false)
    }

    fn chunk_total(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
            .unwrap_or(-1)
    }

    fn vec_total(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM memory_vec", [], |r| r.get(0))
            .unwrap_or(-1)
    }

    fn fts_total(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM memory_fts", [], |r| r.get(0))
            .unwrap_or(-1)
    }

    fn edge_total(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get(0))
            .unwrap_or(-1)
    }

    fn memory_files_chunk_sum(conn: &Connection) -> i64 {
        conn.query_row(
            "SELECT COALESCE(SUM(chunk_count), 0) FROM memory_files",
            [],
            |r| r.get(0),
        )
        .unwrap_or(-1)
    }

    /// Seed one chunk + its vec + fts rows for `id`/`path`.
    fn seed_chunk(conn: &Connection, id: &str, path: &str) {
        conn.execute(
            "INSERT INTO memory_chunks (id, source, path, text, hash) \
             VALUES (?1, 'para', ?2, 'body text', ?1)",
            rusqlite::params![id, path],
        )
        .expect("insert chunk");
        let embedding: Vec<u8> = (0..MEMORY_VEC_DIMS)
            .flat_map(|_| 0.0f32.to_le_bytes())
            .collect();
        conn.execute(
            "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
            rusqlite::params![id, embedding],
        )
        .expect("insert vec");
        conn.execute(
            "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) \
             VALUES ('body text', ?1, ?2, 'para', '', 'project', NULL)",
            rusqlite::params![id, path],
        )
        .expect("insert fts");
    }

    /// Create minimal (empty) `para_*` tables so `reconcile_orphans` actually
    /// runs its prune (without them every endpoint hits `no such table` → 0).
    fn create_empty_para_tables(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS para_projects (id TEXT PRIMARY KEY); \
             CREATE TABLE IF NOT EXISTS para_areas (id TEXT PRIMARY KEY); \
             CREATE TABLE IF NOT EXISTS para_resources (id TEXT PRIMARY KEY); \
             CREATE TABLE IF NOT EXISTS para_tasks (id TEXT PRIMARY KEY, project_id TEXT);",
        )
        .expect("create empty para tables");
    }

    fn seed_edge(conn: &Connection, from_id: &str, to_id: &str) {
        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
             VALUES (?1, ?2, 'belongs_to', 1.0, 'para')",
            rusqlite::params![from_id, to_id],
        )
        .expect("insert edge");
    }

    /// 384-dim deterministic embedding provider (no ONNX) for the synchronous
    /// in-test rebuild in Test B. Mirrors `reindex_queue::tests::TestEmbedProvider`.
    struct TestEmbedProvider;
    impl crate::memory::embeddings::EmbeddingProvider for TestEmbedProvider {
        fn id(&self) -> &str {
            "test"
        }
        fn model(&self) -> &str {
            "test-384"
        }
        fn dims(&self) -> usize {
            MEMORY_VEC_DIMS
        }
        fn embed_query(
            &self,
            text: &str,
        ) -> Result<Vec<f32>, crate::memory::embeddings::EmbeddingError> {
            let bytes = text.as_bytes();
            let dims = MEMORY_VEC_DIMS;
            let raw: Vec<f32> = (0..dims)
                .map(|i| {
                    let b = if bytes.is_empty() {
                        0u8
                    } else {
                        bytes[i % bytes.len()]
                    } as f32;
                    ((b + i as f32) * 0.01).sin()
                })
                .collect();
            let norm: f32 = raw.iter().map(|x| x * x).sum::<f32>().sqrt();
            Ok(if norm > f32::EPSILON {
                raw.iter().map(|x| x / norm).collect()
            } else {
                raw
            })
        }
        fn embed_batch(
            &self,
            texts: &[&str],
        ) -> Result<Vec<Vec<f32>>, crate::memory::embeddings::EmbeddingError> {
            texts.iter().map(|t| self.embed_query(t)).collect()
        }
    }

    fn write_vault_file(root: &std::path::Path, rel: &str, body: &str) {
        let full = root.join(rel);
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).expect("mkdir vault subdir");
        }
        std::fs::write(&full, body).expect("write vault file");
    }

    // ── Test A: idempotent — second call is a no-op (chunks untouched) ─────────
    #[test]
    fn val009_wipe_is_idempotent_second_call_is_noop() {
        let conn = setup_test_db();
        reset_wipe_marker(&conn); // simulate never-migrated DB

        // Seed some pre-existing (old-representation) index rows.
        seed_chunk(&conn, "c1", "/vault/Projects/p/index.md");
        seed_chunk(&conn, "c2", "/vault/Resources/r/doc.pdf");
        assert_eq!(chunk_total(&conn), 2, "seeded 2 chunks");
        assert_eq!(vec_total(&conn), 2, "seeded 2 vecs");
        assert_eq!(fts_total(&conn), 2, "seeded 2 fts rows");
        assert!(!marker_present(&conn), "marker not set before first wipe");

        // FIRST call — the wipe fires.
        let first = attempt_one_time_wipe(&conn).expect("first wipe ok");
        assert!(
            first,
            "first call should report the wipe ran (marker newly set)"
        );
        assert!(marker_present(&conn), "marker set after first wipe");
        assert_eq!(chunk_total(&conn), 0, "chunks wiped on first call");
        assert_eq!(vec_total(&conn), 0, "vecs wiped on first call");
        assert_eq!(fts_total(&conn), 0, "fts wiped on first call");

        // Re-seed (as if a rebuild populated the index) so we can prove the
        // SECOND call does not re-wipe.
        seed_chunk(&conn, "c3", "/vault/Projects/p/index.md");
        seed_chunk(&conn, "c4", "/vault/Areas/a/notes.md");
        assert_eq!(chunk_total(&conn), 2, "re-seeded 2 chunks");

        // SECOND call — pure no-op (marker already present).
        let second = attempt_one_time_wipe(&conn).expect("second wipe ok");
        assert!(!second, "second call must report NO wipe (idempotent)");
        assert_eq!(
            chunk_total(&conn),
            2,
            "second call must leave chunks UNTOUCHED (no re-wipe)"
        );
        assert_eq!(vec_total(&conn), 2, "second call leaves vecs untouched");
        assert_eq!(fts_total(&conn), 2, "second call leaves fts untouched");
    }

    #[test]
    fn val009_detects_existing_db_with_empty_derived_index_and_stale_file_state() {
        let conn = setup_test_db();
        assert!(
            marker_present(&conn),
            "setup applies the one-time marker, matching an already-migrated profile"
        );

        conn.execute(
            "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count) \
             VALUES ('/vault/Projects/rebuild/index.md', 'para', 'hash1', 0, 100, 3)",
            [],
        )
        .expect("seed stale memory_files row");
        assert_eq!(chunk_total(&conn), 0, "precondition: no chunks");
        assert_eq!(fts_total(&conn), 0, "precondition: no fts");
        assert_eq!(
            memory_files_chunk_sum(&conn),
            3,
            "precondition: delta table still claims chunks exist"
        );

        assert!(
            needs_derived_index_repair(&conn).expect("repair check"),
            "empty derived tables plus populated memory_files.chunk_count must request repair"
        );
    }

    #[test]
    fn val009_no_repair_when_no_files_or_when_chunks_exist() {
        let conn = setup_test_db();
        assert!(
            !needs_derived_index_repair(&conn).expect("empty db repair check"),
            "empty profile without indexed files should not request repair"
        );

        conn.execute(
            "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count) \
             VALUES ('/vault/Projects/rebuild/index.md', 'para', 'hash1', 0, 100, 1)",
            [],
        )
        .expect("seed memory_files row");
        seed_chunk(&conn, "chk_live", "/vault/Projects/rebuild/index.md");
        assert!(
            !needs_derived_index_repair(&conn).expect("healthy repair check"),
            "profiles with derived chunks present should not request empty-index repair"
        );
    }

    // ── Test B: doctor-clean acceptance — wipe, synchronous rebuild, 0 orphans
    //    + 0 double-PDF ─────────────────────────────────────────────────────────
    #[test]
    fn val009_post_wipe_rebuild_is_doctor_clean() {
        let conn = setup_test_db();
        reset_wipe_marker(&conn);

        // Seed STALE pre-migration rows pointing at files that won't exist on
        // disk (the kind of double-PDF / orphan junk the migration removes).
        seed_chunk(&conn, "old1", "/gone/Resources/r/old.pdf");
        seed_chunk(&conn, "old2", "/gone/Projects/p/index.md");

        // Run the wipe (the destructive half of the migration).
        let wiped = attempt_one_time_wipe(&conn).expect("wipe ok");
        assert!(wiped, "wipe ran");
        assert_eq!(chunk_total(&conn), 0, "all stale chunks gone after wipe");

        // Build a small real vault on disk and run the rebuild SYNCHRONOUSLY
        // in-test (call index_all_para_with_root directly — do NOT wait on the
        // async queue, which has no live worker in unit tests).
        let vault = std::env::temp_dir().join(format!(
            "val009-vault-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&vault);
        write_vault_file(
            &vault,
            "Projects/launch/index.md",
            "# Launch Project\n\nShip the new homepage by Friday.\n",
        );
        write_vault_file(
            &vault,
            "Areas/health/notes.md",
            "# Health\n\nDaily walk and water intake tracking.\n",
        );
        write_vault_file(
            &vault,
            "Resources/recipes/index.md",
            "# Recipes\n\nPasta, salad, and a quick stir fry.\n",
        );

        let db = Arc::new(Mutex::new(conn));
        let providers: Vec<Box<dyn crate::memory::embeddings::EmbeddingProvider>> =
            vec![Box::new(TestEmbedProvider)];
        let embeddings = Arc::new(crate::memory::embeddings::EmbeddingService::with_providers(
            providers,
            db.clone(),
        ));
        let indexer = MemoryIndexer::new(db.clone(), embeddings);

        let batch = indexer
            .index_all_para_with_root(vault.to_str().unwrap())
            .expect("synchronous rebuild ok");
        assert!(
            batch.files_indexed >= 3,
            "rebuild indexed the seeded vault files (got {})",
            batch.files_indexed
        );

        // Acceptance: index doctor reports 0 orphans + no double-PDF.
        let guard = db.lock().unwrap();
        assert!(
            chunk_total(&guard) > 0,
            "rebuild produced chunks for the live vault"
        );
        let report = crate::memory::doctor::index_doctor(&guard).expect("doctor ok");
        assert_eq!(
            report.orphaned_chunk_count, 0,
            "0 orphaned chunks after wipe+rebuild, got {:?}",
            report.orphaned_chunks
        );
        assert_eq!(report.orphaned_vec_count, 0, "0 orphaned vec rows");
        assert_eq!(report.orphaned_fts_count, 0, "0 orphaned fts rows");
        assert_eq!(
            report.double_pdf_count, 0,
            "0 double-PDF representations after the migration, got {:?}",
            report.double_pdf
        );
        drop(guard);

        let _ = std::fs::remove_dir_all(&vault);
    }

    // ── Test C: atomicity — wipe + marker commit are ONE unit; a failure before
    //    commit leaves BOTH unset (no half-state) ─────────────────────────────
    #[test]
    fn val009_marker_and_wipe_are_atomic_no_half_state() {
        let conn = setup_test_db();
        reset_wipe_marker(&conn);
        create_empty_para_tables(&conn); // so the dangling-edge prune actually runs
        seed_chunk(&conn, "c1", "/vault/Projects/p/index.md");
        seed_edge(&conn, "task_dangling", "proj_gone");
        assert_eq!(chunk_total(&conn), 1, "seeded 1 chunk");
        assert_eq!(edge_total(&conn), 1, "seeded 1 dangling edge");
        assert!(!marker_present(&conn), "marker absent pre-run");

        // Simulate the migration's transaction body, then ROLL BACK before commit
        // (mirrors a crash mid-migration). This proves the marker insert and the
        // wipe live in the SAME txn: rolling back reverts BOTH.
        {
            let tx = conn.unchecked_transaction().expect("begin txn");
            tx.execute(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, datetime('now'))",
                [ONE_TIME_WIPE_MARKER_VERSION],
            )
            .expect("marker insert in txn");
            assert_eq!(tx.changes(), 1, "marker newly inserted inside txn");
            tx.execute_batch(
                "DELETE FROM memory_vec; DELETE FROM memory_fts; \
                 DELETE FROM memory_chunks; DELETE FROM extracted_text_cache;",
            )
            .expect("wipe inside txn");
            crate::memory::indexer::reconcile_orphans(&tx).expect("edge prune inside txn");
            // Drop WITHOUT commit → rollback.
            drop(tx);
        }

        // Post-rollback: NEITHER the marker NOR the wipe persisted.
        assert!(
            !marker_present(&conn),
            "rollback must leave the marker UNSET (no half-state)"
        );
        assert_eq!(
            chunk_total(&conn),
            1,
            "rollback must leave the chunk intact (wipe reverted with the marker)"
        );
        assert_eq!(
            edge_total(&conn),
            1,
            "rollback must leave the dangling edge intact (prune reverted)"
        );

        // And the real function, run after the simulated crash, still fires once
        // (the gate was never permanently set) and is atomic on commit.
        let wiped = attempt_one_time_wipe(&conn).expect("real wipe ok");
        assert!(wiped, "real wipe runs since the prior attempt rolled back");
        assert!(marker_present(&conn), "marker set after the committed wipe");
        assert_eq!(chunk_total(&conn), 0, "chunk wiped by the committed run");
        assert_eq!(
            edge_total(&conn),
            0,
            "dangling edge pruned by the committed run"
        );
    }
}
