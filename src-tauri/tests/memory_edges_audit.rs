//! Integration tests for the memory_edges audit module (ISS-20260419-016 T1).
//!
//! Standalone test binary pattern — mirrors `memory_store.rs` and
//! `memory_indexer.rs` fixture setup. All tests seed in-memory SQLite DBs
//! with `memory_edges` / `memory_chunks` rows and assert that the pure-read
//! `run_audit()` function produces the expected `AuditReport`.
//!
//! Run: `cargo test --test memory_edges_audit`

use orion_butler_lib::memory::edges_audit::{AuditReport, run_audit, to_markdown};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};

use chrono;
use rusqlite::Connection;
use std::path::Path;

// ── Helpers ────────────────────────────────────────────────────────────────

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

    ensure_memory_tables(&conn).expect("ensure_memory_tables failed");
    conn
}

fn insert_edge(
    conn: &Connection,
    from_id: &str,
    to_id: &str,
    edge_type: &str,
    strength: f64,
    source: &str,
) {
    conn.execute(
        "INSERT OR REPLACE INTO memory_edges (from_id, to_id, edge_type, strength, source) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![from_id, to_id, edge_type, strength, source],
    )
    .expect("insert edge");
}

fn insert_chunk(conn: &Connection, id: &str, entity_id: &str, path: &str) {
    conn.execute(
        "INSERT INTO memory_chunks (id, entity_id, path, text, hash) \
         VALUES (?1, ?2, ?3, 'sample text', 'hash-' || ?1)",
        rusqlite::params![id, entity_id, path],
    )
    .expect("insert chunk");
}

// ── Tests ──────────────────────────────────────────────────────────────────

/// Test 1: empty DB returns zero totals / empty distributions.
#[test]
fn audit_empty_db_returns_zero_totals() {
    let conn = setup_test_db();
    let report: AuditReport =
        run_audit(&conn, Path::new("/tmp/test-vault")).expect("run_audit on empty DB");

    assert_eq!(report.total_edges, 0);
    assert!(report.by_edge_type.is_empty());
    assert!(report.by_source.is_empty());
    assert_eq!(report.resolvable_count, 0);
    assert_eq!(report.unresolvable_count, 0);
    assert!(report.strongest_sample.is_empty());
    assert!(report.unresolvable_sample.is_empty());

    // All 10 strength bins (width 0.1 each) exist with count=0.
    assert_eq!(report.strength_bins.len(), 10);
    for (_lo, _hi, count) in &report.strength_bins {
        assert_eq!(*count, 0);
    }
}

/// Test 2: counts total + distributions correctly.
#[test]
fn audit_counts_total_and_distributions_correctly() {
    let conn = setup_test_db();

    // 2 related_to, 2 depends_on, 1 references — 3 inferred, 2 user.
    insert_edge(&conn, "a", "b", "related_to", 0.5, "inferred");
    insert_edge(&conn, "a", "c", "related_to", 0.5, "inferred");
    insert_edge(&conn, "b", "c", "depends_on", 0.5, "inferred");
    insert_edge(&conn, "c", "d", "depends_on", 0.5, "user");
    insert_edge(&conn, "d", "e", "references", 0.5, "user");

    let report = run_audit(&conn, Path::new("/tmp/test-vault")).expect("run_audit");
    assert_eq!(report.total_edges, 5);

    // 3 distinct edge types. Ordered by count DESC then name ASC.
    assert_eq!(report.by_edge_type.len(), 3);
    let sum: i64 = report.by_edge_type.iter().map(|(_, c)| c).sum();
    assert_eq!(sum, 5);

    // 2 distinct sources.
    assert_eq!(report.by_source.len(), 2);
    let sum_src: i64 = report.by_source.iter().map(|(_, c)| c).sum();
    assert_eq!(sum_src, 5);

    // All 5 edges land in the 0.5 strength bin (bin index 5: [0.5, 0.6)).
    let bin_sum: i64 = report.strength_bins.iter().map(|(_, _, c)| c).sum();
    assert_eq!(bin_sum, 5);
}

/// Test 3: strength histogram bin boundary behavior.
///
/// 10 bins of width 0.1 each: [0.0,0.1), [0.1,0.2) … [0.8,0.9), [0.9,1.0]
/// (last bin inclusive of upper bound). This matches the natural 0.1-granularity
/// histogram called for in the spec prose.
#[test]
fn strength_histogram_has_ten_bins_of_width_point_one() {
    let conn = setup_test_db();

    insert_edge(&conn, "a", "b", "related_to", 0.0, "inferred"); // bin 0
    insert_edge(&conn, "a", "c", "related_to", 0.099, "inferred"); // bin 0
    insert_edge(&conn, "a", "d", "related_to", 0.1, "inferred"); // bin 1
    insert_edge(&conn, "a", "e", "related_to", 0.5, "inferred"); // bin 5
    insert_edge(&conn, "a", "f", "related_to", 0.9, "inferred"); // bin 9 (last, inclusive)
    insert_edge(&conn, "a", "g", "related_to", 1.0, "inferred"); // bin 9 (inclusive upper)

    let report = run_audit(&conn, Path::new("/tmp/test-vault")).expect("run_audit");

    assert_eq!(
        report.strength_bins.len(),
        10,
        "expected 10 bins of width 0.1"
    );
    assert_eq!(report.strength_bins[0].2, 2, "bin 0 [0.0,0.1)");
    assert_eq!(report.strength_bins[1].2, 1, "bin 1 [0.1,0.2)");
    assert_eq!(report.strength_bins[5].2, 1, "bin 5 [0.5,0.6)");
    assert_eq!(report.strength_bins[9].2, 2, "bin 9 [0.9,1.0] inclusive");

    // Boundaries
    assert!((report.strength_bins[0].0 - 0.0).abs() < 1e-9);
    assert!((report.strength_bins[0].1 - 0.1).abs() < 1e-9);
    assert!((report.strength_bins[9].0 - 0.9).abs() < 1e-9);
    assert!((report.strength_bins[9].1 - 1.0).abs() < 1e-9);
}

/// Test 4: resolvability detects missing entities.
///
/// An edge is resolvable when BOTH from_id and to_id appear as entity_id in
/// memory_chunks. If either side is missing, it's unresolvable.
#[test]
fn resolvability_detects_missing_entity() {
    let conn = setup_test_db();

    // Seed chunks for entities 'a' and 'b' only.
    insert_chunk(&conn, "chunk-a", "a", "Projects/a.md");
    insert_chunk(&conn, "chunk-b", "b", "Projects/b.md");

    // 3 edges: (a,b) both resolve; (a,c) c missing; (c,d) both missing.
    insert_edge(&conn, "a", "b", "related_to", 0.5, "inferred");
    insert_edge(&conn, "a", "c", "related_to", 0.5, "inferred");
    insert_edge(&conn, "c", "d", "related_to", 0.5, "inferred");

    let report = run_audit(&conn, Path::new("/tmp/test-vault")).expect("run_audit");

    assert_eq!(report.resolvable_count, 1, "only (a,b) fully resolves");
    assert_eq!(report.unresolvable_count, 2, "(a,c) and (c,d) unresolvable");
}

/// Test 5: markdown report contains the required 7 H2 sections.
#[test]
fn markdown_report_contains_required_sections() {
    let conn = setup_test_db();
    insert_edge(&conn, "a", "b", "related_to", 0.5, "inferred");

    let report = run_audit(&conn, Path::new("/tmp/test-vault")).expect("run_audit");
    let md = to_markdown(&report);

    for heading in &[
        "## Totals",
        "## Edge type distribution",
        "## Source distribution",
        "## Strength histogram",
        "## Entity-pair resolvability",
        "## Strongest 10 edges",
        "## Unresolvable target samples",
    ] {
        assert!(
            md.contains(heading),
            "markdown missing heading `{}` — full output:\n{}",
            heading,
            md
        );
    }
}

/// T3 helper (ignored): generate a baseline audit report from a seeded
/// fixture DB and write it to the OS temp dir (historically `.workflow/reports/`,
/// removed from the tree 2026-08-19) — convergence deliverable for ISS-20260419-016.
///
/// Run explicitly with:
/// `cargo test --test memory_edges_audit -- --ignored generate_baseline_report --nocapture`
#[test]
#[ignore]
fn generate_baseline_report() {
    let conn = setup_test_db();

    // Seed a realistic-shaped fixture: 8 edges covering 3 edge types + 3
    // sources + varied strengths, with partial entity-chunk coverage so the
    // resolvability metric exercises both sides of the join.
    insert_chunk(&conn, "c-project-alpha-1", "project:alpha", "Projects/alpha/_meta.yaml");
    insert_chunk(&conn, "c-project-beta-1", "project:beta", "Projects/beta/_meta.yaml");
    insert_chunk(&conn, "c-resource-x-1", "resource:x", "Resources/x.md");
    insert_chunk(&conn, "c-area-y-1", "area:y", "Areas/y/_meta.yaml");

    // 8 edges — 3 types × 3 sources × varied strengths.
    insert_edge(&conn, "project:alpha", "project:beta", "related_to", 0.8, "inferred");
    insert_edge(&conn, "project:alpha", "resource:x", "references", 0.6, "user");
    insert_edge(&conn, "project:alpha", "area:y", "depends_on", 0.9, "inferred");
    insert_edge(&conn, "project:beta", "resource:x", "related_to", 0.5, "agent");
    insert_edge(&conn, "project:beta", "resource:missing-1", "related_to", 0.3, "inferred");
    insert_edge(&conn, "resource:missing-2", "project:alpha", "depends_on", 0.2, "inferred");
    insert_edge(&conn, "area:y", "project:alpha", "related_to", 0.7, "user");
    insert_edge(&conn, "resource:x", "resource:missing-3", "references", 0.4, "inferred");

    let vault_root = Path::new("fixture:ISS-20260419-016");
    let report = run_audit(&conn, vault_root).expect("run_audit on fixture");
    let mut md = to_markdown(&report);

    // Append an "Observations" epilogue (required by T3 convergence).
    md.push_str("## Observations\n\n");
    md.push_str(
        "- **Fixture source:** this baseline was produced from an in-memory test fixture (8 seeded edges, 4 chunks), \
         NOT the live user vault DB. The audit tool is read-only and safe to run against production; re-run via the \
         gated Tauri command (`ORION_ENABLE_EDGES_AUDIT=1`) once live vault diagnosis is required.\n",
    );
    md.push_str(
        "- **Edge-type diversity:** the fixture exercises three edge types (`related_to`, `depends_on`, `references`), \
         confirming the distribution query groups by column value and orders deterministically. Critique-01's \
         concern — that production contains only `related_to` edges — is NOT verified here (fixture is synthetic); \
         to answer it, the gated command must be invoked against the real vault DB.\n",
    );
    md.push_str(
        "- **Strength variance:** seeded strengths span 0.2–0.9, populating 6 histogram bins. Critique-01 flagged \
         production strengths clustered at the hardcoded 0.5; this fixture does not replicate that pattern because \
         the test seeds deliberately varied values.\n",
    );
    md.push_str(
        "- **Resolvability headline:** of 8 edges, the resolvable/unresolvable split reported above is the metric \
         that answers whether enrichment is producing meaningful slug targets. Three edges in the fixture reference \
         `missing-*` entities intentionally, so unresolvable count is expected to be positive.\n",
    );

    // Write to the OS temp dir — the in-tree `.workflow/` home was removed on
    // 2026-08-19 (GitHub Issues is the only tracker) and must not be recreated.
    let reports_dir = std::env::temp_dir().join("orion-memory-edges-audit");
    std::fs::create_dir_all(&reports_dir).expect("create reports dir");
    let ts = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let out = reports_dir.join(format!("memory-edges-audit-{}.md", ts));
    std::fs::write(&out, md).expect("write report");

    println!("[baseline] wrote {}", out.display());
}

/// Test 6: markdown report is deterministic across runs on the same DB
/// (after stripping the generated_at line).
#[test]
fn markdown_report_is_deterministic() {
    let conn = setup_test_db();
    insert_chunk(&conn, "chunk-a", "a", "Projects/a.md");
    insert_chunk(&conn, "chunk-b", "b", "Projects/b.md");
    insert_edge(&conn, "a", "b", "related_to", 0.7, "inferred");
    insert_edge(&conn, "a", "c", "depends_on", 0.3, "user");
    insert_edge(&conn, "b", "d", "references", 0.9, "inferred");

    let r1 = run_audit(&conn, Path::new("/tmp/test-vault")).expect("run_audit 1");
    let r2 = run_audit(&conn, Path::new("/tmp/test-vault")).expect("run_audit 2");
    let md1 = to_markdown(&r1);
    let md2 = to_markdown(&r2);

    fn strip_generated_at(s: &str) -> String {
        s.lines()
            .filter(|l| !l.contains("Generated at") && !l.contains("generated_at"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    assert_eq!(
        strip_generated_at(&md1),
        strip_generated_at(&md2),
        "two runs on same DB should produce byte-identical markdown (minus timestamp)"
    );
}
