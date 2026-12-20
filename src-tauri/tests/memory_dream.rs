//! Integration test for IMPL-005 `dream_orient_impl` and `dream_prune_impl`.
//!
//! Exercises the two new public helpers in `orion_butler_lib::commands::memory`:
//!   - `dream_orient_impl(conn)` — read-only census returning DreamCensus
//!     {chunksTotal, chunksBySource, orphans, staleInferredEdges, embeddingCount}
//!   - `dream_prune_impl(conn)` — selective deletes inside a single
//!     BEGIN IMMEDIATE transaction, returning DreamPruneStats
//!     {chunksDeleted, vecDeleted, edgesDeleted, cacheDeleted, prunedAt}
//!
//! This file follows the same pattern as `tests/memory_enrichment.rs` and
//! `tests/memory_edge_query.rs`: the library test binary
//! (`cargo test --lib commands::memory`) has pre-existing compile errors in
//! unrelated modules (`src/commands/skill.rs`, `src/commands/vault.rs`,
//! `src/sync/protocol/event_router.rs`). An integration-test binary links only
//! against the production library so it compiles cleanly.
//!
//! Run:  `cargo test --test memory_dream`

use orion_butler_lib::commands::memory::{
    dream_orient_impl, dream_prune_impl, edge_upsert_impl,
};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use rusqlite::Connection;

/// Bring up an in-memory v20 DB with sqlite-vec + the full memory schema.
fn setup_db() -> Connection {
    register_sqlite_vec();
    let conn = Connection::open_in_memory().expect("open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

    ensure_memory_tables(&conn).expect("ensure_memory_tables should succeed");
    conn
}

/// Insert a chunk with the given source. Returns nothing — caller asserts via
/// orient/prune helpers.
fn insert_chunk(conn: &Connection, id: &str, source: &str, path: Option<&str>) {
    conn.execute(
        "INSERT INTO memory_chunks (id, text, hash, source, path) \
         VALUES (?1, 'x', ?2, ?3, ?4)",
        rusqlite::params![id, format!("h_{}", id), source, path],
    )
    .unwrap();
}

/// Insert a memory_files row (so a chunk with a matching `path` is NOT orphan).
fn insert_file(conn: &Connection, path: &str) {
    conn.execute(
        "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size) \
         VALUES (?1, 'para', 'h', 1000, 100)",
        rusqlite::params![path],
    )
    .unwrap();
}

/// Insert a memory_vec row for the given chunk id (384-dim zero vector blob).
fn insert_vec(conn: &Connection, id: &str) {
    let zero = vec![0u8; 384 * 4];
    conn.execute(
        "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
        rusqlite::params![id, zero],
    )
    .unwrap();
}

/// Insert an embedding cache row with a specific updated_at date.
fn insert_cache(conn: &Connection, hash: &str, days_old: i64) {
    conn.execute(
        "INSERT INTO memory_embedding_cache (provider, model, hash, embedding, dims, updated_at) \
         VALUES ('fastembed', 'e5-small', ?1, '[]', 384, date('now', ?2))",
        rusqlite::params![hash, format!("-{} days", days_old)],
    )
    .unwrap();
}

// ---------------------------------------------------------------------------
// dream_orient_impl
// ---------------------------------------------------------------------------

#[test]
fn orient_counts_are_accurate_on_empty_db() {
    let conn = setup_db();
    let c = dream_orient_impl(&conn).unwrap();
    assert_eq!(c.chunks_total, 0);
    assert_eq!(c.orphans, 0);
    assert_eq!(c.stale_inferred_edges, 0);
    assert_eq!(c.embedding_count, 0);
    assert!(c.chunks_by_source.is_empty());
}

#[test]
fn orient_counts_chunks_by_source() {
    let conn = setup_db();
    insert_chunk(&conn, "c1", "para", None);
    insert_chunk(&conn, "c2", "para", None);
    insert_chunk(&conn, "c3", "session", None);
    insert_chunk(&conn, "c4", "session", None);
    insert_chunk(&conn, "c5", "session", None);

    let c = dream_orient_impl(&conn).unwrap();
    assert_eq!(c.chunks_total, 5);
    assert_eq!(c.chunks_by_source.get("para").copied(), Some(2));
    assert_eq!(c.chunks_by_source.get("session").copied(), Some(3));
}

#[test]
fn orient_counts_orphans_correctly() {
    // Seeded counts for reviewer spot-check:
    //   chunks_total         = 4
    //   chunks_by_source     = {para: 4}
    //   orphans              = 2   (c2, c4 — their paths are NOT in memory_files)
    //   stale_inferred_edges = 0
    //   embedding_count      = 0
    let conn = setup_db();
    insert_chunk(&conn, "c1", "para", Some("/vault/live1.md"));
    insert_chunk(&conn, "c2", "para", Some("/vault/gone1.md"));
    insert_chunk(&conn, "c3", "para", Some("/vault/live2.md"));
    insert_chunk(&conn, "c4", "para", Some("/vault/gone2.md"));
    // Only live files tracked in memory_files
    insert_file(&conn, "/vault/live1.md");
    insert_file(&conn, "/vault/live2.md");

    let c = dream_orient_impl(&conn).unwrap();
    assert_eq!(c.chunks_total, 4);
    assert_eq!(c.orphans, 2, "c2 and c4 should be orphan (path not in memory_files)");
}

#[test]
fn orient_counts_stale_inferred_edges() {
    // Seeded counts for reviewer spot-check:
    //   stale_inferred_edges = 1  (only the 200-days-old inferred one)
    //   Active 'user' edges and recent 'inferred' edges are NOT stale.
    let conn = setup_db();

    // Recent inferred edge — NOT stale (within 180 days)
    edge_upsert_impl(
        &conn,
        "proj_a",
        "res_b",
        "related_to",
        0.5,
        "inferred",
        None,
    )
    .unwrap();
    // User-sourced edge — NOT stale regardless of age (filter is on source='inferred')
    edge_upsert_impl(&conn, "proj_c", "res_d", "related_to", 0.9, "user", None).unwrap();

    // Manually insert a stale inferred edge (200 days old)
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
         VALUES ('proj_old', 'res_old', 'related_to', 0.4, 'inferred', date('now','-200 days'), date('now','-200 days'))",
        [],
    )
    .unwrap();
    // Also a very old user edge (should NOT count as stale)
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
         VALUES ('proj_u', 'res_u', 'related_to', 0.4, 'user', date('now','-400 days'), date('now','-400 days'))",
        [],
    )
    .unwrap();

    let c = dream_orient_impl(&conn).unwrap();
    assert_eq!(
        c.stale_inferred_edges, 1,
        "only the 200-day-old inferred edge should count as stale"
    );
}

#[test]
fn orient_counts_embeddings() {
    let conn = setup_db();
    insert_chunk(&conn, "c1", "para", None);
    insert_chunk(&conn, "c2", "para", None);
    insert_vec(&conn, "c1");
    insert_vec(&conn, "c2");

    let c = dream_orient_impl(&conn).unwrap();
    assert_eq!(c.embedding_count, 2);
}

#[test]
fn orient_is_read_only_does_not_mutate() {
    // Sanity: running orient does not change row counts.
    let conn = setup_db();
    insert_chunk(&conn, "c1", "para", Some("/x.md"));
    insert_file(&conn, "/x.md");
    insert_vec(&conn, "c1");

    let before: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
        .unwrap();
    let _ = dream_orient_impl(&conn).unwrap();
    let after: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
        .unwrap();
    assert_eq!(before, after, "orient must not mutate memory_chunks");
}

// ---------------------------------------------------------------------------
// dream_prune_impl
// ---------------------------------------------------------------------------

#[test]
fn prune_is_noop_on_empty_db() {
    let conn = setup_db();
    let s = dream_prune_impl(&conn).unwrap();
    assert_eq!(s.chunks_deleted, 0);
    assert_eq!(s.vec_deleted, 0);
    assert_eq!(s.edges_deleted, 0);
    assert_eq!(s.cache_deleted, 0);
    assert!(!s.pruned_at.is_empty());
}

#[test]
fn prune_deletes_only_orphan_chunks() {
    // Seeded counts for reviewer spot-check:
    //   Before: chunks_total=3 (c_live, c_orphan1, c_orphan2)
    //   After:  chunks_total=1 (only c_live)
    //           chunks_deleted=2
    let conn = setup_db();
    insert_chunk(&conn, "c_live", "para", Some("/vault/live.md"));
    insert_chunk(&conn, "c_orphan1", "para", Some("/vault/gone1.md"));
    insert_chunk(&conn, "c_orphan2", "para", Some("/vault/gone2.md"));
    insert_file(&conn, "/vault/live.md");

    let s = dream_prune_impl(&conn).unwrap();
    assert_eq!(s.chunks_deleted, 2);

    // c_live survives; c_orphan1/c_orphan2 are gone.
    let live_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE id = 'c_live'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(live_count, 1);
    let gone_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE id IN ('c_orphan1','c_orphan2')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(gone_count, 0);
}

#[test]
fn prune_preserves_chunks_without_path() {
    // A chunk with no `path` (e.g. session-origin) is NOT an orphan — it's
    // just unbound to the file tracker. Keep it.
    let conn = setup_db();
    insert_chunk(&conn, "c_session", "session", None);
    insert_chunk(&conn, "c_orphan", "para", Some("/vault/gone.md"));
    // No file for gone.md, so c_orphan is orphan.

    let s = dream_prune_impl(&conn).unwrap();
    assert_eq!(s.chunks_deleted, 1, "only the orphan chunk should be removed");

    // c_session (no path) survives.
    let session_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE id = 'c_session'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(session_count, 1);
}

#[test]
fn prune_deletes_orphan_vec_rows() {
    // Seeded counts for reviewer spot-check:
    //   Before: chunks=(c1, c2) + vec=(c1, c2, c_ghost)
    //   After:  vec_deleted >= 1 (c_ghost), chunks and vec for c1/c2 survive
    let conn = setup_db();
    insert_chunk(&conn, "c1", "para", None);
    insert_chunk(&conn, "c2", "para", None);
    insert_vec(&conn, "c1");
    insert_vec(&conn, "c2");
    // c_ghost has a vec row but no chunk row — orphan
    insert_vec(&conn, "c_ghost");

    let s = dream_prune_impl(&conn).unwrap();
    assert!(s.vec_deleted >= 1, "at least the c_ghost vec row should be gone");
    let ghost_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_vec WHERE id = 'c_ghost'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ghost_count, 0, "c_ghost should be deleted");
    // c1 + c2 vec rows still present
    let live_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_vec WHERE id IN ('c1','c2')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(live_count, 2);
}

#[test]
fn prune_deletes_only_stale_inferred_edges() {
    // Seeded counts for reviewer spot-check:
    //   Before: 4 edges (1 recent-inferred, 1 stale-inferred, 1 stale-user, 1 recent-user)
    //   After:  edges_deleted=1 (only the stale-inferred one)
    let conn = setup_db();

    // Recent inferred edge — KEEP
    edge_upsert_impl(&conn, "a", "b", "related_to", 0.5, "inferred", None).unwrap();
    // Recent user edge — KEEP
    edge_upsert_impl(&conn, "c", "d", "related_to", 0.9, "user", None).unwrap();
    // Stale inferred — DELETE
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
         VALUES ('e', 'f', 'related_to', 0.3, 'inferred', date('now','-200 days'), date('now','-200 days'))",
        [],
    )
    .unwrap();
    // Stale user — KEEP (filter is source='inferred' only)
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
         VALUES ('g', 'h', 'related_to', 0.4, 'user', date('now','-200 days'), date('now','-200 days'))",
        [],
    )
    .unwrap();

    let s = dream_prune_impl(&conn).unwrap();
    assert_eq!(
        s.edges_deleted, 1,
        "only the stale inferred edge should be deleted"
    );
    // Verify: stale user edge survives
    let user_kept: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE from_id = 'g'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(user_kept, 1, "stale user edge must be preserved");
    // Verify: stale inferred edge is gone
    let inferred_gone: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE from_id = 'e'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(inferred_gone, 0, "stale inferred edge should be deleted");
}

#[test]
fn prune_deletes_old_embedding_cache() {
    let conn = setup_db();
    insert_cache(&conn, "hash_recent", 5); // 5 days old — KEEP
    insert_cache(&conn, "hash_old1", 60); // 60 days — DELETE
    insert_cache(&conn, "hash_old2", 45); // 45 days — DELETE
    insert_cache(&conn, "hash_boundary", 31); // 31 days — DELETE (>30)

    let s = dream_prune_impl(&conn).unwrap();
    assert_eq!(s.cache_deleted, 3, "3 entries older than 30 days should be gone");

    let recent_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_embedding_cache WHERE hash = 'hash_recent'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(recent_count, 1, "recent cache entry must be preserved");
}

#[test]
fn prune_is_conservative_does_not_delete_live_rows() {
    // End-to-end: seed a fully healthy DB (no orphans/stale), run prune,
    // verify nothing was deleted.
    let conn = setup_db();
    insert_chunk(&conn, "c1", "para", Some("/live.md"));
    insert_file(&conn, "/live.md");
    insert_vec(&conn, "c1");
    edge_upsert_impl(&conn, "a", "b", "related_to", 0.5, "user", None).unwrap();
    insert_cache(&conn, "hash_fresh", 1);

    let before_chunks: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
        .unwrap();
    let before_vec: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_vec", [], |r| r.get(0))
        .unwrap();
    let before_edges: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get(0))
        .unwrap();
    let before_cache: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_embedding_cache", [], |r| {
            r.get(0)
        })
        .unwrap();

    let s = dream_prune_impl(&conn).unwrap();
    assert_eq!(s.chunks_deleted, 0);
    assert_eq!(s.vec_deleted, 0);
    assert_eq!(s.edges_deleted, 0);
    assert_eq!(s.cache_deleted, 0);

    let after_chunks: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
        .unwrap();
    let after_vec: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_vec", [], |r| r.get(0))
        .unwrap();
    let after_edges: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get(0))
        .unwrap();
    let after_cache: i64 = conn
        .query_row("SELECT COUNT(*) FROM memory_embedding_cache", [], |r| {
            r.get(0)
        })
        .unwrap();

    assert_eq!(before_chunks, after_chunks);
    assert_eq!(before_vec, after_vec);
    assert_eq!(before_edges, after_edges);
    assert_eq!(before_cache, after_cache);
}

// ---------------------------------------------------------------------------
// End-to-end: orient then prune, verify orient observes prune's effects
// ---------------------------------------------------------------------------

#[test]
fn orient_after_prune_reflects_deleted_rows() {
    // Seeded counts for reviewer spot-check:
    //   Before prune: chunks=3, orphans=2, stale_inferred_edges=1
    //   After prune:  chunks=1, orphans=0, stale_inferred_edges=0
    let conn = setup_db();
    insert_chunk(&conn, "c_live", "para", Some("/live.md"));
    insert_chunk(&conn, "c_orphan1", "para", Some("/gone1.md"));
    insert_chunk(&conn, "c_orphan2", "para", Some("/gone2.md"));
    insert_file(&conn, "/live.md");

    // Stale inferred edge
    conn.execute(
        "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
         VALUES ('x', 'y', 'related_to', 0.3, 'inferred', date('now','-200 days'), date('now','-200 days'))",
        [],
    )
    .unwrap();

    let before = dream_orient_impl(&conn).unwrap();
    assert_eq!(before.chunks_total, 3);
    assert_eq!(before.orphans, 2);
    assert_eq!(before.stale_inferred_edges, 1);

    let pruned = dream_prune_impl(&conn).unwrap();
    assert_eq!(pruned.chunks_deleted, 2);
    assert_eq!(pruned.edges_deleted, 1);

    let after = dream_orient_impl(&conn).unwrap();
    assert_eq!(after.chunks_total, 1);
    assert_eq!(after.orphans, 0);
    assert_eq!(after.stale_inferred_edges, 0);
}
