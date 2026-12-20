//! Memory Recall Benchmark Harness (IMPL-009)
//!
//! Deterministic recall harness that exercises three retrieval arms on a
//! hand-authored corpus and measures:
//!   - recall@1, recall@3, recall@10
//!   - mean reciprocal rank (MRR)
//!   - P50 and P95 per-query wall-clock latency (median-of-5 per query)
//!
//! Arms:
//!   1. `vector_only`  — `search::vector_search` on raw sqlite-vec distances.
//!   2. `fts_only`     — `search::search_fts_only` (FTS5 / BM25 only).
//!   3. `hybrid`       — `search::hybrid_search` with IMPL-007 confidence
//!                       weighting + IMPL-008 1-hop `include_related` both ON.
//!
//! CI gates (two separate `#[test]` functions):
//!   - `bench_gate_hybrid_beats_vector_only` — asserts
//!     `hybrid.recall@3 >= vector.recall@3 + 0.05`.
//!   - `bench_gate_latency_budget`           — asserts `hybrid.p95 < 200ms`.
//!
//! The bench uses a local `MockProvider` that returns 384-dim, L2-normalized,
//! hash-bag pseudo-vectors (bit-exact deterministic, zero network, no
//! fastembed). Corpus + queries live at
//! `src-tauri/tests/fixtures/recall_benchmark/{corpus,queries}.json`.
//!
//! Run:
//!   cd src-tauri && cargo test --test memory_recall_bench --release -- --nocapture

use orion_butler_lib::memory::embeddings::{
    EmbeddingError, EmbeddingProvider, EmbeddingService, hash_text,
};
use orion_butler_lib::memory::hybrid::{HybridResult, SearchFilters};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use orion_butler_lib::memory::search::{hybrid_search, search_fts_only, vector_search};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

// ══════════════════════════════════════════════════════════════════════
// Fixtures (deserialized from JSON on disk — committed into the repo)
// ══════════════════════════════════════════════════════════════════════

#[derive(Debug, Deserialize, Clone)]
struct CorpusChunk {
    chunk_id: String,
    entity_id: Option<String>,
    entity_type: Option<String>,
    source: String,
    path: Option<String>,
    text: String,
    #[allow(dead_code)]
    importance: Option<f64>,
    confidence: Option<f64>,
    #[serde(default)]
    #[allow(dead_code)]
    memory_type: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
struct BenchQuery {
    #[allow(dead_code)]
    query_id: String,
    text: String,
    gold_chunk_ids: Vec<String>,
    #[allow(dead_code)]
    category: String,
}

// ══════════════════════════════════════════════════════════════════════
// MockProvider — deterministic 384-dim pseudo-vectors (hash-bag)
// ══════════════════════════════════════════════════════════════════════

/// Deterministic 384-dim provider. Same text → same vector. Different text
/// yields different-but-stable vectors. No network, no fastembed, no file IO.
struct MockProvider {
    call_count: Arc<AtomicUsize>,
}

impl MockProvider {
    fn new(call_count: Arc<AtomicUsize>) -> Self {
        Self { call_count }
    }

    /// Hash-bag pseudo-embedding: for each of 384 dims, combine the
    /// sha-256 byte at `i % 32` with the dim index via a sine transform,
    /// then L2-normalize. Purely deterministic — no randomness, no threads.
    /// See IMPL-009 task prompt §"MockProvider strategy".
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

// ══════════════════════════════════════════════════════════════════════
// Setup: in-memory DB + seeded corpus
// ══════════════════════════════════════════════════════════════════════

fn init_sqlite_vec() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        register_sqlite_vec();
    });
}

/// Build an in-memory SQLite with the full v20 memory schema.
fn setup_bench_db() -> Connection {
    init_sqlite_vec();
    let conn = Connection::open_in_memory().expect("open_in_memory");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    // Prereq tables (same shape as setup_test_db in memory_search.rs)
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

    ensure_memory_tables(&conn).expect("ensure_memory_tables");
    conn
}

fn mock_embedding_service(call_count: Arc<AtomicUsize>) -> EmbeddingService {
    // Separate DB for the embedding cache — avoids locking the search DB.
    init_sqlite_vec();
    let cache_conn = Connection::open_in_memory().expect("cache DB");
    cache_conn
        .execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            [],
        )
        .unwrap();
    ensure_memory_tables(&cache_conn).expect("ensure cache tables");
    let cache_db = Arc::new(Mutex::new(cache_conn));
    let providers: Vec<Box<dyn EmbeddingProvider>> =
        vec![Box::new(MockProvider::new(call_count))];
    EmbeddingService::with_providers(providers, cache_db)
}

fn fixtures_dir() -> PathBuf {
    // `CARGO_MANIFEST_DIR` is `src-tauri/`. Tests live in `src-tauri/tests/`.
    let mut p = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.push("tests");
    p.push("fixtures");
    p.push("recall_benchmark");
    p
}

fn load_corpus() -> Vec<CorpusChunk> {
    let path = fixtures_dir().join("corpus.json");
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read corpus.json at {}: {}", path.display(), e));
    serde_json::from_str(&raw).expect("parse corpus.json")
}

fn load_queries() -> Vec<BenchQuery> {
    let path = fixtures_dir().join("queries.json");
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read queries.json at {}: {}", path.display(), e));
    serde_json::from_str(&raw).expect("parse queries.json")
}

/// Seed the DB with every corpus chunk across memory_chunks + memory_vec + memory_fts.
/// Mirrors the tri-table write contract used in production indexer.
fn seed_corpus(conn: &Connection, corpus: &[CorpusChunk]) {
    for chunk in corpus {
        let hash = hash_text(&chunk.text);
        let path_val = chunk.path.clone().unwrap_or_default();
        let entity_id_val = chunk.entity_id.clone().unwrap_or_default();
        let entity_type_val = chunk.entity_type.clone().unwrap_or_default();

        // memory_chunks
        conn.execute(
            "INSERT INTO memory_chunks (
                id, entity_id, entity_type, source, path, start_line, end_line,
                text, hash, model, confidence, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, 0, 0, ?6, ?7, 'mock-384', ?8,
                datetime('now'), datetime('now')
             )",
            rusqlite::params![
                chunk.chunk_id,
                entity_id_val,
                entity_type_val,
                chunk.source,
                path_val,
                chunk.text,
                hash,
                chunk.confidence,
            ],
        )
        .expect("insert memory_chunks");

        // memory_vec (deterministic MockProvider vector)
        let vec_bytes: Vec<u8> = MockProvider::deterministic_embedding(&chunk.text)
            .iter()
            .flat_map(|f| f.to_le_bytes())
            .collect();
        conn.execute(
            "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
            rusqlite::params![chunk.chunk_id, vec_bytes],
        )
        .expect("insert memory_vec");

        // memory_fts
        conn.execute(
            "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
            rusqlite::params![
                chunk.text,
                chunk.chunk_id,
                path_val,
                chunk.source,
                entity_id_val,
                entity_type_val
            ],
        )
        .expect("insert memory_fts");
    }
}

// ══════════════════════════════════════════════════════════════════════
// Arms + metrics
// ══════════════════════════════════════════════════════════════════════

/// Recall@k for one query: fraction of gold chunks that appear in the top-k
/// ranked ids. Queries with zero gold are skipped by the caller (defensive).
fn recall_at_k(ranked: &[String], gold: &[String], k: usize) -> f64 {
    if gold.is_empty() {
        return 0.0;
    }
    let top_k: HashSet<&str> = ranked.iter().take(k).map(|s| s.as_str()).collect();
    let gold_set: HashSet<&str> = gold.iter().map(|s| s.as_str()).collect();
    let hit = top_k.intersection(&gold_set).count();
    hit as f64 / gold.len() as f64
}

/// MRR contribution for one query: `1 / first_gold_rank` where rank is
/// 1-indexed. Returns `0.0` if no gold appears in the top-10.
fn reciprocal_rank(ranked: &[String], gold: &[String]) -> f64 {
    let gold_set: HashSet<&str> = gold.iter().map(|s| s.as_str()).collect();
    for (i, id) in ranked.iter().take(10).enumerate() {
        if gold_set.contains(id.as_str()) {
            return 1.0 / (i + 1) as f64;
        }
    }
    0.0
}

/// Percentile (p ∈ [0,1]) over a vector of f64s. Uses the lower-bound
/// linear interpolation — adequate for a benchmark with 30-ish samples.
fn percentile(mut values: Vec<f64>, p: f64) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let rank = p * (values.len() as f64 - 1.0);
    let lo = rank.floor() as usize;
    let hi = rank.ceil() as usize;
    if lo == hi {
        values[lo]
    } else {
        let frac = rank - lo as f64;
        values[lo] * (1.0 - frac) + values[hi] * frac
    }
}

fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut v = values.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = v.len();
    if n % 2 == 0 {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    } else {
        v[n / 2]
    }
}

#[derive(Debug, Serialize, Clone)]
struct ArmMetrics {
    arm: String,
    recall_at_1: f64,
    recall_at_3: f64,
    recall_at_10: f64,
    mrr: f64,
    p50_ms: f64,
    p95_ms: f64,
    total_queries: usize,
}

/// Execute one arm across every query, 5 runs per query to smooth the
/// latency distribution. Top-k ranking is taken from the FIRST run (all
/// arms are deterministic on this corpus — same inputs → same ranking).
fn run_arm<F>(arm_name: &str, queries: &[BenchQuery], mut run_query: F) -> ArmMetrics
where
    F: FnMut(&BenchQuery) -> Vec<String>,
{
    const RUNS_PER_QUERY: usize = 5;
    let mut per_query_latency_ms: Vec<f64> = Vec::with_capacity(queries.len());
    let mut recall_1_sum = 0.0;
    let mut recall_3_sum = 0.0;
    let mut recall_10_sum = 0.0;
    let mut mrr_sum = 0.0;
    let mut scored = 0usize;

    for q in queries {
        // Run `RUNS_PER_QUERY` times, keep the MEDIAN wall-clock latency
        // to smooth over the first-call cache warmup (FTS5/vec0).
        let mut per_run_latency: Vec<f64> = Vec::with_capacity(RUNS_PER_QUERY);
        let mut first_ranked: Vec<String> = Vec::new();
        for run in 0..RUNS_PER_QUERY {
            let t0 = Instant::now();
            let ranked = run_query(q);
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            per_run_latency.push(elapsed_ms);
            if run == 0 {
                first_ranked = ranked;
            }
        }
        per_query_latency_ms.push(median(&per_run_latency));

        // Score using first run — same seeds always produce same ranking.
        if !q.gold_chunk_ids.is_empty() {
            recall_1_sum += recall_at_k(&first_ranked, &q.gold_chunk_ids, 1);
            recall_3_sum += recall_at_k(&first_ranked, &q.gold_chunk_ids, 3);
            recall_10_sum += recall_at_k(&first_ranked, &q.gold_chunk_ids, 10);
            mrr_sum += reciprocal_rank(&first_ranked, &q.gold_chunk_ids);
            scored += 1;
        }
    }

    let n = scored.max(1) as f64;
    let p50_ms = percentile(per_query_latency_ms.clone(), 0.50);
    let p95_ms = percentile(per_query_latency_ms, 0.95);

    ArmMetrics {
        arm: arm_name.to_string(),
        recall_at_1: recall_1_sum / n,
        recall_at_3: recall_3_sum / n,
        recall_at_10: recall_10_sum / n,
        mrr: mrr_sum / n,
        p50_ms,
        p95_ms,
        total_queries: scored,
    }
}

// ══════════════════════════════════════════════════════════════════════
// Per-arm query closures
// ══════════════════════════════════════════════════════════════════════

fn vector_only_ranked(conn: &Connection, q: &BenchQuery) -> Vec<String> {
    let query_vec = MockProvider::deterministic_embedding(&q.text);
    let filters = SearchFilters {
        min_score: 0.0,
        max_results: 20,
        ..SearchFilters::default()
    };
    match vector_search(conn, &query_vec, 20, &filters) {
        Ok(rows) => rows.into_iter().map(|r| r.chunk_id).collect(),
        Err(_) => Vec::new(),
    }
}

fn fts_only_ranked(conn: &Connection, q: &BenchQuery) -> Vec<String> {
    let filters = SearchFilters {
        min_score: 0.0,
        max_results: 20,
        ..SearchFilters::default()
    };
    match search_fts_only(conn, &q.text, filters) {
        Ok(rows) => rows.into_iter().map(|r| r.chunk_id).collect(),
        Err(_) => Vec::new(),
    }
}

fn hybrid_full_ranked(
    conn: &Connection,
    embeddings: &EmbeddingService,
    q: &BenchQuery,
) -> Vec<String> {
    // Hybrid arm exercises every IMPL-007 / IMPL-008 knob.
    let filters = SearchFilters {
        min_score: 0.0,
        max_results: 20,
        confidence_weighting: true,
        include_related: true,
        ..SearchFilters::default()
    };
    match hybrid_search(conn, embeddings, &q.text, filters) {
        Ok(rows) => rows
            .into_iter()
            .map(|r: HybridResult| r.chunk_id)
            .collect(),
        Err(_) => Vec::new(),
    }
}

// ══════════════════════════════════════════════════════════════════════
// Report writing
// ══════════════════════════════════════════════════════════════════════

#[derive(Debug, Serialize)]
struct GateResult {
    name: String,
    passed: bool,
    details: serde_json::Value,
}

#[derive(Debug, Serialize)]
struct BenchReport {
    timestamp: String,
    corpus_size: usize,
    query_count: usize,
    arms: Vec<ArmMetrics>,
    gates: Vec<GateResult>,
}

fn write_report(report: &BenchReport) -> Option<PathBuf> {
    // `target/bench-reports/` lives under the workspace root (= parent of
    // `CARGO_MANIFEST_DIR` is usually the project root; but `cargo test`
    // sets CARGO_TARGET_DIR/target to `src-tauri/target`). We honour
    // `CARGO_TARGET_DIR` if present, else default to `<manifest>/target`.
    let target_dir = match std::env::var("CARGO_TARGET_DIR") {
        Ok(s) if !s.is_empty() => PathBuf::from(s),
        _ => {
            let mut p = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
            p.push("target");
            p
        }
    };
    let mut report_dir = target_dir;
    report_dir.push("bench-reports");
    if let Err(e) = fs::create_dir_all(&report_dir) {
        eprintln!(
            "[bench] WARN: could not create {} ({}); skipping report write",
            report_dir.display(),
            e
        );
        return None;
    }

    // Filename-safe timestamp — filesystem-friendly (no colons).
    let ts = chrono::Utc::now().format("%Y-%m-%dT%H-%M-%SZ").to_string();
    let fname = format!("memory_recall_{}.json", ts);
    let path = report_dir.join(fname);

    let json = match serde_json::to_string_pretty(report) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[bench] WARN: could not serialize report: {}", e);
            return None;
        }
    };
    match fs::write(&path, json) {
        Ok(_) => Some(path),
        Err(e) => {
            eprintln!(
                "[bench] WARN: could not write report at {}: {}",
                path.display(),
                e
            );
            None
        }
    }
}

fn print_stdout_table(report: &BenchReport) {
    eprintln!();
    eprintln!(
        "─────────────────────────────────────────────────────────────────────────"
    );
    eprintln!(
        "Memory Recall Benchmark — corpus={} queries={} timestamp={}",
        report.corpus_size, report.query_count, report.timestamp
    );
    eprintln!(
        "─────────────────────────────────────────────────────────────────────────"
    );
    eprintln!(
        "{:<14}|{:>9}|{:>9}|{:>10}|{:>7}|{:>8}|{:>8}",
        "Arm", "recall@1", "recall@3", "recall@10", "MRR", "P50ms", "P95ms"
    );
    eprintln!(
        "─────────────────────────────────────────────────────────────────────────"
    );
    for arm in &report.arms {
        eprintln!(
            "{:<14}|{:>9.3}|{:>9.3}|{:>10.3}|{:>7.3}|{:>8.1}|{:>8.1}",
            arm.arm,
            arm.recall_at_1,
            arm.recall_at_3,
            arm.recall_at_10,
            arm.mrr,
            arm.p50_ms,
            arm.p95_ms
        );
    }
    eprintln!(
        "─────────────────────────────────────────────────────────────────────────"
    );
    for g in &report.gates {
        eprintln!(
            "gate[{}]: {} — {}",
            g.name,
            if g.passed { "PASS" } else { "FAIL" },
            g.details
        );
    }
    eprintln!(
        "─────────────────────────────────────────────────────────────────────────"
    );
    eprintln!();
}

// ══════════════════════════════════════════════════════════════════════
// Shared runner (single-entry so gate tests don't each re-seed the DB
// three times, and so the JSON report reflects the same numbers the
// gates are checking).
// ══════════════════════════════════════════════════════════════════════

struct BenchRun {
    vector_only: ArmMetrics,
    fts_only: ArmMetrics,
    hybrid: ArmMetrics,
    corpus_size: usize,
    query_count: usize,
}

fn run_full_benchmark() -> BenchRun {
    let conn = setup_bench_db();
    let call_count = Arc::new(AtomicUsize::new(0));
    let service = mock_embedding_service(Arc::clone(&call_count));

    let corpus = load_corpus();
    let queries = load_queries();
    assert!(
        corpus.len() >= 50 && corpus.len() <= 100,
        "corpus.json should hold 50-100 chunks — got {}",
        corpus.len()
    );
    assert!(
        queries.len() >= 30,
        "queries.json should hold at least 30 queries — got {}",
        queries.len()
    );

    seed_corpus(&conn, &corpus);

    // Arm 1: vector-only
    let vector_only = run_arm("vector_only", &queries, |q| vector_only_ranked(&conn, q));

    // Arm 2: FTS-only
    let fts_only = run_arm("fts_only", &queries, |q| fts_only_ranked(&conn, q));

    // Arm 3: hybrid (confidence_weighting + include_related ON)
    let hybrid = run_arm("hybrid", &queries, |q| {
        hybrid_full_ranked(&conn, &service, q)
    });

    BenchRun {
        vector_only,
        fts_only,
        hybrid,
        corpus_size: corpus.len(),
        query_count: queries.len(),
    }
}

// ══════════════════════════════════════════════════════════════════════
// Tests
// ══════════════════════════════════════════════════════════════════════

/// Top-level "produce a report" test — emits JSON + stdout table.
/// This test has NO assertions beyond sanity checks on metric presence;
/// the hard gates live in dedicated tests below.
#[test]
fn bench_produces_report() {
    let run = run_full_benchmark();

    // Build gate results (replicated from the dedicated tests for the
    // report only — the real gating happens in the other two tests).
    let margin = run.hybrid.recall_at_3 - run.vector_only.recall_at_3;
    let gate_hybrid_vs_vector = GateResult {
        name: "hybrid_beats_vector_only".to_string(),
        passed: margin >= 0.05,
        details: serde_json::json!({
            "hybrid_recall_at_3": run.hybrid.recall_at_3,
            "vector_recall_at_3": run.vector_only.recall_at_3,
            "margin": margin,
            "required_margin": 0.05,
        }),
    };
    let gate_latency = GateResult {
        name: "latency_budget".to_string(),
        passed: run.hybrid.p95_ms < 200.0,
        details: serde_json::json!({
            "hybrid_p95_ms": run.hybrid.p95_ms,
            "budget_ms": 200.0,
        }),
    };

    let report = BenchReport {
        timestamp: chrono::Utc::now().to_rfc3339(),
        corpus_size: run.corpus_size,
        query_count: run.query_count,
        arms: vec![
            run.vector_only.clone(),
            run.fts_only.clone(),
            run.hybrid.clone(),
        ],
        gates: vec![gate_hybrid_vs_vector, gate_latency],
    };

    let path = write_report(&report);
    if let Some(p) = &path {
        eprintln!("[bench] wrote JSON report: {}", p.display());
    }
    print_stdout_table(&report);

    // Sanity checks (these are true of any well-formed run — not the gates).
    assert!(report.arms.len() == 3, "expected 3 arms in report");
    assert!(
        report.arms.iter().all(|a| a.total_queries > 0),
        "every arm should score at least one query"
    );
}

/// CI gate #1: hybrid beats vector-only on recall@3 by at least 0.05.
#[test]
fn bench_gate_hybrid_beats_vector_only() {
    let run = run_full_benchmark();
    let margin = run.hybrid.recall_at_3 - run.vector_only.recall_at_3;
    assert!(
        margin >= 0.05,
        "hybrid must beat vector_only on recall@3 by >= 0.05. \
         hybrid.recall@3 = {:.4}, vector.recall@3 = {:.4}, margin = {:.4} (required 0.05)",
        run.hybrid.recall_at_3,
        run.vector_only.recall_at_3,
        margin
    );
}

/// CI gate #2: hybrid P95 latency stays below 200 ms on this corpus.
#[test]
fn bench_gate_latency_budget() {
    let run = run_full_benchmark();
    assert!(
        run.hybrid.p95_ms < 200.0,
        "hybrid P95 latency must stay under 200ms. Actual: {:.2} ms",
        run.hybrid.p95_ms
    );
}
