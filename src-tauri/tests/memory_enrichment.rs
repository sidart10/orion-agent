//! Integration test for enrichment-side Rust handlers (IMPL-004).
//!
//! Exercises the two new public helpers in `orion_butler_lib::commands::memory`:
//!   - `enrich_chunk_impl`   — now accepts `confidence: Option<f64>` and writes
//!                             it to `memory_chunks.confidence`
//!   - `edge_upsert_impl`    — new helper that INSERTs/UPSERTs into the
//!                             v20 `memory_edges` table, keyed by the composite
//!                             PK `(from_id, to_id, edge_type)`
//!
//! This file exists because the library test binary (`cargo test --lib
//! commands::memory`) has pre-existing compile errors in unrelated modules
//! (`src/commands/skill.rs`, `src/commands/vault.rs`,
//! `src/sync/protocol/event_router.rs`). Those errors block `cargo test --lib`
//! entirely. An integration test binary links only against the library's
//! production code, so it compiles cleanly — same pattern as
//! `tests/memory_schema_v20.rs`.
//!
//! Run:  `cargo test --test memory_enrichment`

use orion_butler_lib::commands::memory::{edge_upsert_impl, enrich_chunk_impl};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use rusqlite::Connection;

/// Create an in-memory DB with sqlite-vec and the full v20 memory schema,
/// then seed one chunk row we can target for enrichment.
fn setup_with_chunk(chunk_id: &str) -> Connection {
    register_sqlite_vec();

    let conn = Connection::open_in_memory().expect("open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    // Pre-existing bootstrap table (exists before memory migrations on a real
    // vault DB — without it, ensure_memory_tables' version bookkeeping fails).
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

    ensure_memory_tables(&conn).expect("ensure_memory_tables should succeed");

    // Seed a chunk that enrich_chunk_impl can target. Only the required
    // NOT NULL columns are populated; enrichment fields start as SQL NULL.
    conn.execute(
        "INSERT INTO memory_chunks (id, text, hash, source) \
         VALUES (?1, 'seed content', 'h_seed', 'para')",
        rusqlite::params![chunk_id],
    )
    .unwrap();

    conn
}

// ---------------------------------------------------------------------------
// enrich_chunk_impl: confidence round-trip
// ---------------------------------------------------------------------------

#[test]
fn enrich_chunk_writes_confidence_to_memory_chunks() {
    let conn = setup_with_chunk("chk_conf_ok");

    enrich_chunk_impl(
        &conn,
        "chk_conf_ok",
        Some("A summary"),
        Some(r#"["EntityA","EntityB"]"#),
        Some(r#"["topic-a"]"#),
        Some(0.6),                 // importance
        Some(0.85),                // confidence (IMPL-004)
        Some(r#"["related-x"]"#),  // connections (JSON, stays on chunk)
        Some("gemini-2.5-flash"),
    )
    .expect("enrich_chunk_impl should succeed");

    let (summary, importance, confidence, connections, model): (
        Option<String>,
        Option<f64>,
        Option<f64>,
        Option<String>,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT summary, importance, confidence, connections, enrichment_model \
             FROM memory_chunks WHERE id = 'chk_conf_ok'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap();

    assert_eq!(summary.as_deref(), Some("A summary"));
    assert!((importance.unwrap() - 0.6).abs() < 1e-9);
    assert!(
        (confidence.unwrap() - 0.85).abs() < 1e-9,
        "confidence should round-trip exactly (wrote 0.85, got {:?})",
        confidence
    );
    assert_eq!(connections.as_deref(), Some(r#"["related-x"]"#));
    assert_eq!(model.as_deref(), Some("gemini-2.5-flash"));

    // enriched_at should be set by the UPDATE (datetime('now')).
    let enriched_at: Option<String> = conn
        .query_row(
            "SELECT enriched_at FROM memory_chunks WHERE id = 'chk_conf_ok'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        enriched_at.is_some(),
        "enriched_at should be set after enrich_chunk_impl"
    );
}

#[test]
fn enrich_chunk_accepts_null_confidence() {
    let conn = setup_with_chunk("chk_conf_null");

    enrich_chunk_impl(
        &conn,
        "chk_conf_null",
        Some("Summary"),
        None,
        None,
        Some(0.4),
        None, // confidence absent — stored as SQL NULL
        None,
        Some("gemini-2.5-flash"),
    )
    .expect("enrich_chunk_impl should accept None confidence");

    let confidence: Option<f64> = conn
        .query_row(
            "SELECT confidence FROM memory_chunks WHERE id = 'chk_conf_null'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        confidence.is_none(),
        "NULL confidence should round-trip as None, got {:?}",
        confidence
    );
}

#[test]
fn enrich_chunk_errors_on_missing_chunk() {
    let conn = setup_with_chunk("chk_exists");

    let err = enrich_chunk_impl(
        &conn,
        "chk_does_not_exist",
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .expect_err("should fail when chunk_id is unknown");
    assert!(
        err.contains("not found"),
        "expected 'not found' in error, got: {}",
        err
    );
}

// ---------------------------------------------------------------------------
// edge_upsert_impl: composite PK upsert semantics
// ---------------------------------------------------------------------------

#[test]
fn edge_upsert_inserts_new_row() {
    let conn = setup_with_chunk("chk_edge_seed");

    edge_upsert_impl(
        &conn,
        "proj_alpha",
        "foo",
        "related_to",
        0.5,
        "inferred",
        None,
    )
    .expect("first upsert should succeed");

    let (from_id, to_id, edge_type, strength, source, conv): (
        String,
        String,
        String,
        f64,
        String,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT from_id, to_id, edge_type, strength, source, conversation_id \
             FROM memory_edges WHERE from_id = 'proj_alpha' AND to_id = 'foo'",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .unwrap();

    assert_eq!(from_id, "proj_alpha");
    assert_eq!(to_id, "foo");
    assert_eq!(edge_type, "related_to");
    assert!((strength - 0.5).abs() < 1e-9);
    assert_eq!(source, "inferred");
    assert!(conv.is_none());
}

#[test]
fn edge_upsert_overwrites_strength_and_source_on_conflict() {
    let conn = setup_with_chunk("chk_edge_upsert");

    // First insert — strength 0.5 / source 'inferred'
    edge_upsert_impl(
        &conn,
        "proj_alpha",
        "foo",
        "related_to",
        0.5,
        "inferred",
        None,
    )
    .expect("first upsert should succeed");

    // Capture created_at so we can confirm it is NOT overwritten on conflict.
    let created_at_initial: String = conn
        .query_row(
            "SELECT created_at FROM memory_edges \
             WHERE from_id = 'proj_alpha' AND to_id = 'foo' AND edge_type = 'related_to'",
            [],
            |r| r.get(0),
        )
        .unwrap();

    // Sleep 1.1s so datetime('now') produces a strictly-newer ISO string for
    // updated_at (SQLite resolves to seconds; anything < 1s may tie).
    std::thread::sleep(std::time::Duration::from_millis(1100));

    // Same composite PK — should hit the ON CONFLICT branch and overwrite
    // strength + source + updated_at. created_at AND conversation_id are
    // preserved (conversation_id is the first-seen attribution — we do not
    // reset it on every re-upsert, otherwise the author of the edge would be
    // overwritten by the latest enrichment pass).
    edge_upsert_impl(
        &conn,
        "proj_alpha",
        "foo",
        "related_to",
        0.9,      // new strength
        "user",   // new source
        Some("conv_xyz"),
    )
    .expect("second upsert (conflict) should succeed");

    let (strength, source, created_at_after, updated_at_after): (
        f64,
        String,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT strength, source, created_at, updated_at \
             FROM memory_edges \
             WHERE from_id = 'proj_alpha' AND to_id = 'foo' AND edge_type = 'related_to'",
            [],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                ))
            },
        )
        .unwrap();

    assert!((strength - 0.9).abs() < 1e-9, "strength should update to 0.9");
    assert_eq!(source, "user", "source should update to 'user'");
    assert_eq!(
        created_at_after, created_at_initial,
        "created_at should be preserved across upserts"
    );
    assert!(
        updated_at_after > created_at_initial,
        "updated_at should be strictly greater after second upsert (created {:?} vs updated {:?})",
        created_at_initial,
        updated_at_after
    );

    // Still exactly one row — composite PK prevents duplicates.
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges \
             WHERE from_id = 'proj_alpha' AND to_id = 'foo' AND edge_type = 'related_to'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1, "composite PK must not produce duplicates");
}

#[test]
fn edge_upsert_different_edge_type_is_distinct_row() {
    let conn = setup_with_chunk("chk_edge_multi_type");

    edge_upsert_impl(
        &conn,
        "proj_alpha",
        "foo",
        "related_to",
        0.5,
        "inferred",
        None,
    )
    .unwrap();

    // Same endpoints, different edge_type — should NOT conflict.
    edge_upsert_impl(
        &conn,
        "proj_alpha",
        "foo",
        "references",
        0.8,
        "user",
        None,
    )
    .expect("different edge_type on same endpoints must succeed");

    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges \
             WHERE from_id = 'proj_alpha' AND to_id = 'foo'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        count, 2,
        "different edge_type on same endpoints should produce 2 rows"
    );
}

// ---------------------------------------------------------------------------
// End-to-end: enrich + route N connections through edge_upsert
// ---------------------------------------------------------------------------

#[test]
fn enrich_then_upsert_connections_produces_edge_rows() {
    let conn = setup_with_chunk("chk_e2e");

    // Step 1: enrichment pass persists chunk metadata incl. confidence.
    enrich_chunk_impl(
        &conn,
        "chk_e2e",
        Some("Integration summary"),
        None,
        None,
        Some(0.7),
        Some(0.8),
        Some(r#"["alpha","bravo","charlie"]"#),
        Some("gemini-2.5-flash"),
    )
    .expect("enrichment should succeed");

    // Step 2: route each connection to memory_edges (mirrors what the JS
    // pipeline does via invoke('memory_edge_upsert', ...)). v1 defaults:
    // edge_type='related_to', strength=0.5, source='inferred'.
    for to_id in ["alpha", "bravo", "charlie"] {
        edge_upsert_impl(
            &conn,
            "proj_e2e",
            to_id,
            "related_to",
            0.5,
            "inferred",
            None,
        )
        .expect("edge upsert should succeed");
    }

    // Exactly 3 rows — one per connection — all tagged 'inferred'.
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges \
             WHERE from_id = 'proj_e2e' AND source = 'inferred'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 3, "should produce 3 inferred edges from 3 connections");

    // And the chunk has its confidence recorded.
    let confidence: Option<f64> = conn
        .query_row(
            "SELECT confidence FROM memory_chunks WHERE id = 'chk_e2e'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!((confidence.unwrap() - 0.8).abs() < 1e-9);
}
