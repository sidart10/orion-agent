//! Integration test for IMPL-006 / Phase 2 2e `edge_query_impl`
//! (1-hop edge lookup, BOTH directions).
//!
//! Exercises the public helper in `orion_butler_lib::commands::memory`:
//!   - `edge_query_impl(conn, focus)` — returns Vec<MemoryEdgeRow> for edges
//!     where `focus` is EITHER `from_id` (forward) OR `to_id` (reverse), with
//!     `strength > 0.2`, self-loops excluded, sorted DESC, capped at 20 rows.
//!   - Each row carries `neighbor_id` = the entity opposite the focus
//!     (`to_id` for forward rows, `from_id` for reverse rows).
//!
//! This file exists for the same reason as `tests/memory_enrichment.rs`:
//! the library test binary (`cargo test --lib commands::memory`) has
//! pre-existing compile errors in unrelated modules (`src/commands/skill.rs`,
//! `src/commands/vault.rs`, `src/sync/protocol/event_router.rs`). An
//! integration-test binary links only against the production library so
//! it compiles cleanly.
//!
//! Run:  `cargo test --test memory_edge_query`

use orion_butler_lib::commands::memory::{edge_query_impl, edge_upsert_impl};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use rusqlite::Connection;

/// Bring up an in-memory v20 DB (no chunks needed — edges are keyed by
/// free-form string IDs, not FK-backed chunk ids).
fn setup_db() -> Connection {
    register_sqlite_vec();
    let conn = Connection::open_in_memory().expect("open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    // Bootstrap migrations table so ensure_memory_tables can record its version.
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

// ---------------------------------------------------------------------------
// edge_query_impl: 1-hop neighbors, strength > 0.2, DESC, LIMIT 20
// ---------------------------------------------------------------------------

#[test]
fn edge_query_returns_empty_vec_when_no_edges() {
    let conn = setup_db();
    let out = edge_query_impl(&conn, "proj_missing")
        .expect("empty result should be Ok, not Err");
    assert!(out.is_empty(), "no edges should yield an empty Vec");
}

#[test]
fn edge_query_returns_both_directions_incident_to_focus() {
    let conn = setup_db();

    // Forward edge FROM proj_alpha — returned (focus is from_id).
    edge_upsert_impl(&conn, "proj_alpha", "res_one", "related_to", 0.5, "inferred", None)
        .unwrap();
    // Unrelated edge — NOT incident to proj_alpha, must NOT be returned.
    edge_upsert_impl(&conn, "proj_beta", "res_two", "related_to", 0.9, "user", None)
        .unwrap();
    // Reverse edge TO proj_alpha — 2e returns it (focus is to_id). PRE-2e this
    // was excluded; the both-direction UNION ALL now surfaces it.
    edge_upsert_impl(&conn, "res_three", "proj_alpha", "references", 0.8, "user", None)
        .unwrap();

    let out = edge_query_impl(&conn, "proj_alpha").unwrap();
    assert_eq!(
        out.len(),
        2,
        "both the forward (proj_alpha→res_one) and reverse (res_three→proj_alpha) edges are incident to the focus"
    );

    // Sorted strength DESC: reverse (0.8) before forward (0.5).
    assert_eq!(out[0].from_id, "res_three");
    assert_eq!(out[0].to_id, "proj_alpha");
    assert_eq!(out[0].edge_type, "references");
    // neighbor_id of a reverse edge is from_id (the OTHER end relative to focus).
    assert_eq!(out[0].neighbor_id, "res_three");

    assert_eq!(out[1].from_id, "proj_alpha");
    assert_eq!(out[1].to_id, "res_one");
    // neighbor_id of a forward edge is to_id.
    assert_eq!(out[1].neighbor_id, "res_one");

    // The unrelated proj_beta edge never appears.
    assert!(out.iter().all(|e| e.from_id != "proj_beta" && e.to_id != "res_two"));
}

#[test]
fn edge_query_neighbor_id_is_always_the_opposite_end() {
    let conn = setup_db();

    // Pure forward: neighbor_id == to_id.
    edge_upsert_impl(&conn, "focus", "fwd_target", "related_to", 0.6, "user", None).unwrap();
    // Pure reverse: neighbor_id == from_id.
    edge_upsert_impl(&conn, "rev_source", "focus", "depends_on", 0.7, "user", None).unwrap();

    let out = edge_query_impl(&conn, "focus").unwrap();
    assert_eq!(out.len(), 2);

    for e in &out {
        // The focus is on exactly one end; neighbor_id is the other end and is
        // never the focus itself.
        assert_ne!(e.neighbor_id, "focus", "neighbor_id must never be the focus");
        if e.from_id == "focus" {
            assert_eq!(e.neighbor_id, e.to_id, "forward → neighbor is to_id");
        } else {
            assert_eq!(e.from_id, e.neighbor_id, "reverse → neighbor is from_id");
            assert_eq!(e.to_id, "focus");
        }
    }
}

#[test]
fn edge_query_excludes_self_loops() {
    let conn = setup_db();

    // A self-loop (from_id == to_id == focus). Meaningless for neighbor
    // traversal AND would double-count under UNION ALL — the `from_id <> to_id`
    // guard must exclude it entirely.
    edge_upsert_impl(&conn, "focus", "focus", "related_to", 0.9, "user", None).unwrap();
    // A normal forward edge to confirm the guard doesn't over-filter.
    edge_upsert_impl(&conn, "focus", "real_neighbor", "related_to", 0.5, "user", None).unwrap();

    let out = edge_query_impl(&conn, "focus").unwrap();
    assert_eq!(out.len(), 1, "self-loop excluded; only the real edge remains");
    assert_eq!(out[0].to_id, "real_neighbor");
    assert_eq!(out[0].neighbor_id, "real_neighbor");
}

#[test]
fn edge_query_filters_edges_with_strength_at_or_below_threshold() {
    let conn = setup_db();

    // strength 0.2 exactly — FILTERED OUT (strict `>` threshold).
    edge_upsert_impl(&conn, "proj_alpha", "weak_1", "related_to", 0.2, "inferred", None)
        .unwrap();
    // strength 0.1 — FILTERED OUT.
    edge_upsert_impl(&conn, "proj_alpha", "weak_2", "related_to", 0.1, "inferred", None)
        .unwrap();
    // strength 0.21 — KEPT (just above threshold).
    edge_upsert_impl(&conn, "proj_alpha", "kept_1", "related_to", 0.21, "inferred", None)
        .unwrap();
    // strength 0.9 — KEPT.
    edge_upsert_impl(&conn, "proj_alpha", "kept_2", "related_to", 0.9, "user", None)
        .unwrap();

    let out = edge_query_impl(&conn, "proj_alpha").unwrap();
    assert_eq!(
        out.len(),
        2,
        "expected 2 edges above threshold 0.2, got {}",
        out.len()
    );
    let to_ids: Vec<&str> = out.iter().map(|e| e.to_id.as_str()).collect();
    assert!(to_ids.contains(&"kept_1"));
    assert!(to_ids.contains(&"kept_2"));
    assert!(!to_ids.contains(&"weak_1"));
    assert!(!to_ids.contains(&"weak_2"));
}

#[test]
fn edge_query_sorts_by_strength_descending() {
    let conn = setup_db();

    edge_upsert_impl(&conn, "proj_alpha", "low", "related_to", 0.3, "inferred", None).unwrap();
    edge_upsert_impl(&conn, "proj_alpha", "high", "related_to", 0.95, "user", None).unwrap();
    edge_upsert_impl(&conn, "proj_alpha", "mid", "related_to", 0.6, "inferred", None).unwrap();

    let out = edge_query_impl(&conn, "proj_alpha").unwrap();
    assert_eq!(out.len(), 3);
    // Descending by strength: 0.95 > 0.6 > 0.3.
    assert_eq!(out[0].to_id, "high");
    assert_eq!(out[1].to_id, "mid");
    assert_eq!(out[2].to_id, "low");
    // And strength values are themselves monotonically non-increasing.
    assert!(out[0].strength >= out[1].strength);
    assert!(out[1].strength >= out[2].strength);
}

#[test]
fn edge_query_caps_result_count_at_20() {
    let conn = setup_db();

    // Insert 25 edges from the same source, all above threshold.
    // Use a different edge_type or to_id per insert to avoid composite-PK
    // collisions.
    for i in 0..25 {
        let to_id = format!("to_{}", i);
        // Spread strengths across [0.3, 0.7] so all survive the threshold
        // but have distinguishable ordering.
        let strength = 0.3 + (i as f64 * 0.015);
        edge_upsert_impl(&conn, "proj_big", &to_id, "related_to", strength, "inferred", None)
            .unwrap();
    }

    let out = edge_query_impl(&conn, "proj_big").unwrap();
    assert_eq!(out.len(), 20, "LIMIT 20 should cap the result set");

    // Because the query is DESC, we should see the 20 highest strengths,
    // which correspond to the last 20 inserted (i=5..=24).
    // to_24 has the highest strength, to_5 has the lowest in the kept set.
    assert_eq!(out[0].to_id, "to_24");
    assert_eq!(out[19].to_id, "to_5");
}

#[test]
fn edge_query_preserves_conversation_id_attribution() {
    let conn = setup_db();

    edge_upsert_impl(
        &conn,
        "proj_alpha",
        "foo",
        "related_to",
        0.5,
        "user",
        Some("conv_xyz"),
    )
    .unwrap();
    edge_upsert_impl(
        &conn,
        "proj_alpha",
        "bar",
        "related_to",
        0.5,
        "inferred",
        None,
    )
    .unwrap();

    let out = edge_query_impl(&conn, "proj_alpha").unwrap();
    let with_conv = out
        .iter()
        .find(|e| e.to_id == "foo")
        .expect("should find foo edge");
    let without_conv = out
        .iter()
        .find(|e| e.to_id == "bar")
        .expect("should find bar edge");

    assert_eq!(with_conv.conversation_id.as_deref(), Some("conv_xyz"));
    assert!(without_conv.conversation_id.is_none());
}
