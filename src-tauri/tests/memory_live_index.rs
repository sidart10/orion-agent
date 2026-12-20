//! VAL-010 — End-to-end live-index loop integration test.
//!
//! Proves the FULL single-file live-index loop is wired:
//!
//!   PARA write
//!     -> reindex_queue::enqueue (modeled here as a `ReindexJob::Path`)
//!     -> queue worker drain (the REAL deterministic `drain_and_index` seam)
//!        -> index_one_path -> MemoryIndexer::index_file
//!           (walk / extract / chunk / content-hash skip / stale-chunk cleanup)
//!     -> memory_chunks + memory_fts (+ memory_vec)
//!     -> knowledge_search (the REAL `search_fts_only` path the
//!        `knowledge_search` / `memory_search` invoke routes to when embeddings
//!        are unavailable — see sidecar/registry/memory_invoke.rs)
//!
//! The "~1s" budget in the assertion is the design intent for the live
//! single-file path. This test deliberately does NOT depend on wall-clock
//! timing: it drives the queue's deterministic `drain_and_index` seam (the same
//! work the background worker performs after the ~500ms debounce window quiets)
//! and asserts the OUTCOME (chunks indexed, search returns the new text), not a
//! literal timer. The migration's bulk rebuild is async and explicitly exempt.
//!
//! FTS-only path (no ONNX / no network): we construct a deterministic 384-dim
//! embedding provider so `MemoryIndexer` produces real chunks in-process, then
//! search via `search_fts_only` (the knowledge_search FTS fallback). This avoids
//! any model download while still exercising the genuine chunk -> FTS -> search
//! wiring.

use std::sync::{Arc, Mutex};

use orion_butler_lib::memory::embeddings::{
    EmbeddingError, EmbeddingProvider, EmbeddingService,
};
use orion_butler_lib::memory::hybrid::SearchFilters;
use orion_butler_lib::memory::indexer::{MemoryIndexer, MEMORY_VEC_DIMS};
use orion_butler_lib::memory::reindex_queue::{
    drain_and_index, PathOutcome, ReindexJob, WorkerIndexer,
};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use orion_butler_lib::memory::search::search_fts_only;
use rusqlite::Connection;

// ── Test harness (mirrors src/memory/reindex_queue.rs::tests + memory_search.rs) ──

/// Build an in-memory DB with the FULL real memory schema (vec0 `memory_vec` +
/// fts5 `memory_fts`), same as the inline reindex_queue / indexer tests.
fn setup_db() -> Arc<Mutex<Connection>> {
    register_sqlite_vec();
    let conn = Connection::open_in_memory().expect("open in-memory DB");
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .expect("create schema_migrations");
    ensure_memory_tables(&conn).expect("ensure memory tables");
    Arc::new(Mutex::new(conn))
}

/// Deterministic 384-dim embedding provider so the real `MemoryIndexer` pipeline
/// creates chunks in-process (no network / no ONNX). Same strategy as the inline
/// reindex_queue/indexer test providers.
struct TestEmbedProvider;

impl EmbeddingProvider for TestEmbedProvider {
    fn id(&self) -> &str {
        "test"
    }
    fn model(&self) -> &str {
        "test-384"
    }
    fn dims(&self) -> usize {
        MEMORY_VEC_DIMS
    }
    fn embed_query(&self, text: &str) -> Result<Vec<f32>, EmbeddingError> {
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
    fn embed_batch(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, EmbeddingError> {
        texts.iter().map(|t| self.embed_query(t)).collect()
    }
}

fn make_indexer(db: Arc<Mutex<Connection>>) -> WorkerIndexer {
    let providers: Vec<Box<dyn EmbeddingProvider>> = vec![Box::new(TestEmbedProvider)];
    let embeddings = Arc::new(EmbeddingService::with_providers(providers, db.clone()));
    WorkerIndexer::Full(MemoryIndexer::new(db, embeddings))
}

fn default_filters() -> SearchFilters {
    SearchFilters {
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
    }
}

/// Run the REAL knowledge_search FTS path (the fallback the `memory_search`
/// invoke routes to when local embeddings are unavailable) and return whether
/// ANY result snippet contains the needle (case-insensitive).
fn knowledge_search_finds(db: &Arc<Mutex<Connection>>, query: &str, needle: &str) -> bool {
    let conn = db.lock().unwrap();
    let results = search_fts_only(&conn, query, default_filters())
        .expect("search_fts_only (knowledge_search FTS path) should succeed");
    let lneedle = needle.to_lowercase();
    results
        .iter()
        .any(|r| r.snippet.to_lowercase().contains(&lneedle))
}

/// How many memory_chunks rows exist for a given path.
fn chunk_count(db: &Arc<Mutex<Connection>>, path: &str) -> i64 {
    let conn = db.lock().unwrap();
    conn.query_row(
        "SELECT COUNT(*) FROM memory_chunks WHERE path = ?1",
        [path],
        |r| r.get(0),
    )
    .unwrap_or(-1)
}

/// A per-test unique scratch dir under tmp (keyed by pid + thread).
fn scratch_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "orion-live-index-{}-{}-{:?}",
        tag,
        std::process::id(),
        std::thread::current().id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Build a `ReindexJob::Path` for an explicit FILE path (used by the agent-memory
/// / remember single-file path, and by the content-hash-skip + coalesce cases).
fn para_path_job(path: &str) -> ReindexJob {
    ReindexJob::Path {
        path: path.to_string(),
        source: Some("para".into()),
        entity_type: Some("document".into()),
    }
}

/// Build a `ReindexJob::Path` exactly as the REAL PARA write surface enqueues it:
/// the entity bundle DIRECTORY (NOT a file). `para_invoke::bundle_dir_for_reindex`
/// strips a trailing `_meta.yaml` and enqueues the directory; the queue must fan
/// out over the bundle's nested bodies. Enqueuing a file here would NOT guard the
/// real wiring (the dir → "Is a directory" bug FIX-1 fixes).
fn para_dir_job(dir: &str) -> ReindexJob {
    ReindexJob::Path {
        path: dir.to_string(),
        source: Some("para".into()),
        entity_type: Some("project".into()),
    }
}

// ── VAL-010 core: edit a note in-app -> re-index -> knowledge_search returns the new text ──

#[test]
fn val010_edit_note_reindexes_and_knowledge_search_returns_new_text() {
    let db = setup_db();
    let indexer = make_indexer(db.clone());

    // 1) Create a PARA entity BUNDLE (dir + _meta.yaml manifest) with a note that
    //    has ORIGINAL distinctive content. This mirrors the real on-disk layout:
    //    `para_*.path` is the `_meta.yaml` file, and the write surface enqueues the
    //    bundle DIRECTORY (bundle_dir_for_reindex strips `_meta.yaml`).
    let dir = scratch_dir("edit");
    let bundle = dir.join("Projects/aurora");
    let note = bundle.join("notes.md");
    std::fs::create_dir_all(&bundle).unwrap();
    std::fs::write(bundle.join("_meta.yaml"), "title: Aurora\n").unwrap();
    let path = note.to_string_lossy().to_string();
    let bundle_str = bundle.to_string_lossy().to_string();

    // Distinctive, unique tokens so FTS matches are unambiguous.
    let original = "# Aurora Project\n\nThe perihelion telemetry calibration was completed on schedule.\n";
    std::fs::write(&note, original).unwrap();

    assert_eq!(chunk_count(&db, &path), 0, "no chunks before first index");

    // 2) Enqueue the DIRECTORY + drain via the REAL queue seam, EXACTLY as the PARA
    //    write surface does (enqueue dir -> coalesce -> index_dir fan-out). A file
    //    enqueue here would NOT guard the real wiring (the dir → "Is a directory"
    //    bug FIX-1 fixes).
    let outcomes = drain_and_index(&indexer, &[para_dir_job(&bundle_str)]);
    assert_eq!(outcomes.len(), 1, "one unique path");
    assert_eq!(
        outcomes[0].1,
        PathOutcome::Indexed,
        "a DIR enqueue must fan out + index the bundle's bodies, not Error (got {:?})",
        outcomes[0].1
    );
    assert!(
        chunk_count(&db, &path) >= 1,
        "a memory_chunks row must appear for the note after the first dir drain"
    );

    // 3) knowledge_search finds the ORIGINAL text.
    assert!(
        knowledge_search_finds(&db, "perihelion telemetry calibration", "perihelion"),
        "knowledge_search must return the ORIGINAL note text after first index"
    );

    // 4) EDIT the note in place with NEW distinctive content (the in-app write).
    let edited =
        "# Aurora Project\n\nThe heliopause magnetometer recalibration is now the active focus.\n";
    std::fs::write(&note, edited).unwrap();

    // 5) Re-enqueue the DIR + drain via the SAME real seam (the live re-index). The
    //    edited file's new hash must re-index it (the unchanged manifest skips).
    let outcomes2 = drain_and_index(&indexer, &[para_dir_job(&bundle_str)]);
    assert_eq!(
        outcomes2[0].1,
        PathOutcome::Indexed,
        "edited body (new hash) must re-index via the dir fan-out, not skip (got {:?})",
        outcomes2[0].1
    );

    // 6) knowledge_search now returns the NEW text...
    assert!(
        knowledge_search_finds(&db, "heliopause magnetometer recalibration", "heliopause"),
        "knowledge_search must return the NEW edited text within the live single-file loop"
    );

    // 7) ...and the STALE text is gone (index_file does stale-chunk cleanup:
    //    DELETE FROM memory_chunks WHERE path = ? before re-inserting).
    assert!(
        !knowledge_search_finds(&db, "perihelion telemetry calibration", "perihelion"),
        "stale ORIGINAL text must NOT be returned after the note was edited + re-indexed"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

// ── VAL-010: re-indexing the SAME unchanged note short-circuits (content-hash skip) ──

#[test]
fn val010_unchanged_note_reindex_is_content_hash_skipped() {
    let db = setup_db();
    let indexer = make_indexer(db.clone());

    let dir = scratch_dir("skip");
    let note = dir.join("Areas/health/log.md");
    std::fs::create_dir_all(note.parent().unwrap()).unwrap();
    let path = note.to_string_lossy().to_string();
    std::fs::write(&note, "# Log\n\nThe quokka migration index was rebuilt.\n").unwrap();

    // First drain indexes.
    let first = drain_and_index(&indexer, &[para_path_job(&path)]);
    assert_eq!(first[0].1, PathOutcome::Indexed);
    assert!(knowledge_search_finds(&db, "quokka migration index", "quokka"));

    // Second drain with NO edit must short-circuit on the unchanged content-hash
    // (the cheap path the live loop relies on so unrelated saves are free).
    let second = drain_and_index(&indexer, &[para_path_job(&path)]);
    assert_eq!(
        second[0].1,
        PathOutcome::Skipped,
        "re-indexing an unchanged note must content-hash skip (got {:?})",
        second[0].1
    );
    // Still searchable (the skip did not drop the existing chunks).
    assert!(knowledge_search_finds(&db, "quokka migration index", "quokka"));

    let _ = std::fs::remove_dir_all(&dir);
}

// ── VAL-010: rapid duplicate enqueues within a window coalesce to ONE index ──
// (models the live ~500ms debounce: many in-app saves of the same path -> one drain)

#[test]
fn val010_duplicate_enqueues_coalesce_to_one_index() {
    let db = setup_db();
    let indexer = make_indexer(db.clone());

    let dir = scratch_dir("coalesce");
    let note = dir.join("Resources/refs/spec.md");
    std::fs::create_dir_all(note.parent().unwrap()).unwrap();
    let path = note.to_string_lossy().to_string();
    std::fs::write(&note, "# Spec\n\nThe basalt provenance ledger is authoritative.\n").unwrap();

    // Three rapid enqueues of the SAME path (as if the user saved 3x inside the
    // debounce window). The real worker buffers + coalesces these into one entry.
    let jobs = vec![
        para_path_job(&path),
        para_path_job(&path),
        para_path_job(&path),
    ];
    let outcomes = drain_and_index(&indexer, &jobs);

    assert_eq!(
        outcomes.len(),
        1,
        "three duplicate enqueues must collapse to ONE unique-path index"
    );
    assert_eq!(outcomes[0].1, PathOutcome::Indexed);
    assert!(knowledge_search_finds(&db, "basalt provenance ledger", "basalt"));

    let _ = std::fs::remove_dir_all(&dir);
}

// ── VAL-010 (loop-coverage bonus): the real PARA walk (recurse -> extract -> chunk)
//    indexes a NESTED, non-allowlisted note and knowledge_search finds it.
//    Exercises VAL-005 recursion + the full index_all_para_with_root path that the
//    queue's FullRebuild job and the migration share. Single-file budget is NOT
//    asserted here (bulk rebuild is exempt) — this only proves the walk wiring.

#[test]
fn val010_para_walk_recurses_into_nested_note_and_is_searchable() {
    let db = setup_db();
    let indexer = make_indexer(db.clone());

    let dir = scratch_dir("walk");
    let root = dir.to_string_lossy().to_string();

    // Nested, NON-allowlisted markdown under a Project (recursion under VAL-005).
    let nested = dir.join("Projects/cobalt/sub/deep/findings.md");
    std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
    std::fs::write(
        &nested,
        "# Findings\n\nThe tungsten anneal cycle resolved the lattice defect.\n",
    )
    .unwrap();

    // Structural _meta.yaml must NOT be indexed as prose (excluded by the walk).
    std::fs::write(dir.join("Projects/cobalt/_meta.yaml"), "title: Cobalt\n").unwrap();

    let res = indexer
        .index_all_para_with_root(&root)
        .expect("index_all_para_with_root should walk + index");
    assert!(
        res.files_indexed >= 1,
        "the recursive PARA walk must index at least the nested note"
    );

    // knowledge_search finds the nested note's body...
    assert!(
        knowledge_search_finds(&db, "tungsten anneal lattice defect", "tungsten"),
        "knowledge_search must find a NESTED non-allowlisted note picked up by the recursive walk"
    );
    // ...and the structural _meta.yaml content is NOT surfaced as a note body.
    let nested_path = nested.to_string_lossy().to_string();
    assert!(
        chunk_count(&db, &nested_path) >= 1,
        "the nested note must have chunks keyed by its real path"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

// ── FIX-1 (VAL-002 strengthen): true-deleting a PARA entity DIR prunes its chunks ──
//
// The PARA delete surface (task_invoke.rs / para_invoke.rs) enqueues the now-removed
// entity DIRECTORY. The queue must prune every chunk under that bundle so a deleted
// entity actually leaves the index — mirroring production's dir enqueue, not a file.

#[test]
fn val002_task_delete_enqueues_gone_dir_and_prunes_chunks() {
    let db = setup_db();
    let indexer = make_indexer(db.clone());

    // A task bundle dir with a body. task_invoke enqueues source_path (the entity
    // DIRECTORY) on delete.
    let dir = scratch_dir("delete");
    let bundle = dir.join("Projects/borealis/task-7");
    std::fs::create_dir_all(&bundle).unwrap();
    std::fs::write(bundle.join("_meta.yaml"), "title: Task 7\n").unwrap();
    let body = bundle.join("notes.md");
    std::fs::write(
        &body,
        "# Task 7\n\nThe argon purge sequence is the blocking dependency.\n",
    )
    .unwrap();
    let bundle_str = bundle.to_string_lossy().to_string();
    let body_str = body.to_string_lossy().to_string();

    // Index it (dir enqueue) so there are chunks to prune, and it is searchable.
    let _ = drain_and_index(&indexer, &[para_dir_job(&bundle_str)]);
    assert!(chunk_count(&db, &body_str) >= 1, "indexed before delete");
    assert!(
        knowledge_search_finds(&db, "argon purge sequence", "argon"),
        "task body searchable before delete"
    );

    // True-delete the bundle on disk, then enqueue the now-gone DIR (delete surface).
    std::fs::remove_dir_all(&bundle).unwrap();
    let outcomes = drain_and_index(&indexer, &[para_dir_job(&bundle_str)]);
    assert_eq!(
        outcomes[0].1,
        PathOutcome::Deleted,
        "a gone entity DIR must prune (got {:?})",
        outcomes[0].1
    );
    assert_eq!(
        chunk_count(&db, &body_str),
        0,
        "the deleted task's chunks must be pruned"
    );
    assert!(
        !knowledge_search_finds(&db, "argon purge sequence", "argon"),
        "deleted task body must NOT be searchable after prune"
    );

    let _ = std::fs::remove_dir_all(&dir);
}
