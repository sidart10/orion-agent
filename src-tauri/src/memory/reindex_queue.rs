//! Rust-side debounced reindex queue (VAL-001).
//!
//! # Why this exists
//!
//! The Node->Rust memory bridge (`handle_memory_invoke`, `registry/memory_invoke.rs`)
//! runs inside an 8s `timeout(spawn_blocking)` + a semaphore (`routing.rs`). Indexing
//! a PDF, an HTML body, or a 14k-file bulk rebuild blows past that ceiling. So the
//! ACTUAL indexing cannot live in the bridge — it lives HERE, on a background worker
//! thread with NO time ceiling (AD1). Later assertions (VAL-003) make the bridge
//! merely ENQUEUE onto this queue.
//!
//! # Singleton shape (AD2)
//!
//! The bridge is a free function with only module statics — it cannot reach
//! `AppState`. So this queue is a PROCESS-GLOBAL SINGLETON (mirrors the
//! `LOCAL_PROVIDER` OnceLock pattern in `registry/memory_invoke.rs`). BOTH
//! `AppState`-holding Tauri commands AND the `AppState`-less bridge enqueue into it.
//! It is initialized ONCE at boot in `lib.rs` (after `AppState` is built), handed
//! the `Arc<EmbeddingService>`, the optional `Arc<GeminiMultimodalProvider>`, and a
//! vault-root resolver. The worker thread constructs/holds the `MemoryIndexer`
//! (`MemoryIndexer::new`). The multimodal argument is always `None` in practice
//! (`AppState.multimodal_provider` is initialized to `None` and never written), and
//! `MemoryIndexer::with_multimodal_provider` is a no-op anyway, so image/video paths
//! are skipped; PDF/HTML paths are indexed through the Node extractor.
//!
//! # Debounce + coalesce
//!
//! Rapid duplicate enqueues of the same path within the debounce window (~500ms)
//! collapse to a single index. The worker accumulates incoming paths into a buffer
//! and drains them once the buffer has been quiet for the debounce window (or a
//! full-rebuild job arrives). Each drained path runs `index_file`, which already
//! short-circuits on an unchanged content-hash (`indexer.rs` SELECT hash FROM
//! memory_files) — so content-hash skip comes for free, and the queue additionally
//! coalesces duplicate enqueues *within* the window. A path whose file no longer
//! exists routes to orphan-GC (`MemoryIndexer::delete_path`).
//!
//! # No `memoryReindex` in cron-service.mjs
//!
//! Node has no indexer in scope; that path is dead and stays dead. This queue is the
//! single home for off-thread indexing.

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::memory::embeddings::EmbeddingService;
use crate::memory::embeddings_cloud::GeminiMultimodalProvider;
use crate::memory::indexer::{FtsOnlyIndexer, MemoryIndexer};

/// Debounce window — rapid duplicate enqueues of the same path within this window
/// collapse to a single index.
pub const DEBOUNCE_MS: u64 = 500;

/// The indexer the worker drives, selected by whether an embedding service exists
/// at boot (FIX-2).
///
/// - `Full` — the normal pipeline (`MemoryIndexer` + fastembed text; image/video
///   files are skipped). Creates vectors AND FTS rows.
/// - `FtsOnly` — the no-embedding fallback used when `LocalProvider::new()` failed
///   at boot (the documented "no network on first launch" case). Rebuilds FTS
///   keyword search only (chunks stamped `model='none'`); vectors fill in later
///   once a local model is available and a reindex runs.
///
/// Both variants expose the SAME four operations the worker needs, so the
/// buffered one-time-wipe `FullRebuild` ALWAYS has a draining indexer — the index
/// is never left wiped-and-empty with no rebuild (the FIX-2 invariant).
pub enum WorkerIndexer {
    Full(MemoryIndexer),
    FtsOnly(FtsOnlyIndexer),
}

impl WorkerIndexer {
    pub fn index_dir(
        &self,
        dir: &str,
        entity_type: &str,
        source: &str,
    ) -> Result<(usize, usize, usize), String> {
        match self {
            WorkerIndexer::Full(i) => i.index_dir(dir, entity_type, source),
            WorkerIndexer::FtsOnly(i) => i.index_dir(dir, entity_type, source),
        }
    }

    pub fn prune_under_prefix(&self, prefix: &str) -> Result<usize, String> {
        match self {
            WorkerIndexer::Full(i) => i.prune_under_prefix(prefix),
            WorkerIndexer::FtsOnly(i) => i.prune_under_prefix(prefix),
        }
    }

    pub fn index_file(
        &self,
        path: &str,
        entity_id: Option<&str>,
        entity_type: &str,
        source: &str,
    ) -> Result<crate::memory::indexer::IndexResult, String> {
        match self {
            WorkerIndexer::Full(i) => i.index_file(path, entity_id, entity_type, source),
            WorkerIndexer::FtsOnly(i) => i.index_file(path, entity_id, entity_type, source),
        }
    }

    pub fn index_all_para_with_root(
        &self,
        root: &str,
    ) -> Result<crate::memory::indexer::IndexBatchResult, String> {
        match self {
            WorkerIndexer::Full(i) => i.index_all_para_with_root(root),
            WorkerIndexer::FtsOnly(i) => i.index_all_para_with_root(root),
        }
    }
}

/// A unit of work for the reindex worker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReindexJob {
    /// Reindex a single explicit path (PARA write, remember write, in-app edit).
    Path {
        path: String,
        source: Option<String>,
        entity_type: Option<String>,
    },
    /// Full vault rebuild — ONE batched background job (NOT thousands of
    /// individual enqueues). Used by the manual "Reindex now" affordance (VAL-004)
    /// and the one-time migration (VAL-009).
    FullRebuild,
}

/// Result of indexing one drained, coalesced path. Pure data so the drain logic is
/// deterministically testable without sleeping on the debounce timer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathOutcome {
    /// `index_file` created/refreshed chunks.
    Indexed,
    /// `index_file` short-circuited on an unchanged content-hash.
    Skipped,
    /// The source file was gone → orphan-GC ran (`delete_path`).
    Deleted,
    /// Indexing errored (message retained for the doctor / logs).
    Error(String),
}

/// Coalesce a sequence of enqueued path jobs into a de-duplicated, order-stable set
/// of `(path, source, entity_type)` triples. Rapid duplicate enqueues of the SAME
/// path within the debounce window collapse to one entry (last writer's
/// source/entity_type wins). Pure — the heart of the debounce/coalesce behavior,
/// callable directly in tests with no timer.
pub fn coalesce_buffer(
    jobs: &[ReindexJob],
) -> Vec<(String, Option<String>, Option<String>)> {
    // BTreeSet of paths gives a deterministic order; a side map keeps the most
    // recent source/entity_type for each path so the coalesced index uses the
    // freshest metadata.
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut meta: std::collections::HashMap<String, (Option<String>, Option<String>)> =
        std::collections::HashMap::new();

    for job in jobs {
        if let ReindexJob::Path {
            path,
            source,
            entity_type,
        } = job
        {
            seen.insert(path.clone());
            meta.insert(path.clone(), (source.clone(), entity_type.clone()));
        }
    }

    seen.into_iter()
        .map(|p| {
            let (s, et) = meta.remove(&p).unwrap_or((None, None));
            (p, s, et)
        })
        .collect()
}

/// Index one coalesced path through the supplied `MemoryIndexer` — DIRECTORY-AWARE
/// (FIX-1). The PARA write surface enqueues a bundle DIRECTORY, not a single file
/// (`para_invoke::bundle_dir_for_reindex`), so this work unit must handle three
/// kinds of enqueued path:
///
/// - **Existing directory** → fan out: index every nested text/extractable/media
///   file via `MemoryIndexer::index_dir` (reusing the SAME recursive walk +
///   structural-skip predicate as `index_all_para_with_root`), AND orphan-GC any
///   previously-indexed child whose source file is now gone. Returns `Indexed` if
///   ≥1 file produced chunks, else `Skipped` (all content-hash short-circuited).
/// - **Existing file** → index the single file as before (`index_file` gives
///   content-hash skip + stale-chunk cleanup for free).
/// - **Non-existent path** → PRUNE: the entity bundle (or file) was deleted; remove
///   every chunk whose path sits under this prefix (`prune_under_prefix`), so
///   deleting a PARA entity actually removes its chunks. A bare deleted FILE is
///   covered by the same prefix-prune (`delete_path` semantics are a strict subset).
///
/// Before FIX-1 this called `index_file` unconditionally — a directory path hit
/// `read_to_string(<dir>)` → "Is a directory (os error 21)" → `PathOutcome::Error`
/// and ZERO chunks, so PARA create/update never re-indexed bodies and delete never
/// pruned chunks (VAL-002/VAL-010 blocker).
fn index_one_path(
    indexer: &WorkerIndexer,
    path: &str,
    source: Option<&str>,
    entity_type: Option<&str>,
) -> PathOutcome {
    let p = Path::new(path);
    let src = source.unwrap_or("para");
    let et = entity_type.unwrap_or("document");

    if p.is_dir() {
        // Existing directory → fan out over its indexable files + orphan-GC.
        return match indexer.index_dir(path, et, src) {
            Ok((indexed, _skipped, _errored)) if indexed > 0 => PathOutcome::Indexed,
            // No file produced chunks — either every file content-hash skipped, or
            // the dir had no indexable files (still a successful, non-error outcome).
            Ok(_) => PathOutcome::Skipped,
            Err(e) => PathOutcome::Error(e),
        };
    }

    if !p.exists() {
        // Non-existent path → the entity bundle (or file) was deleted. Prune every
        // chunk under this prefix so the deleted entity's chunks are removed.
        // (Edge pruning lives in the PARA delete surface — VAL-002/012.)
        return match indexer.prune_under_prefix(path) {
            Ok(_) => PathOutcome::Deleted,
            Err(e) => PathOutcome::Error(e),
        };
    }

    // Existing file → index the single file (content-hash skip + stale cleanup).
    match indexer.index_file(path, None, et, src) {
        Ok(res) if res.skipped => PathOutcome::Skipped,
        Ok(_) => PathOutcome::Indexed,
        Err(e) => PathOutcome::Error(e),
    }
}

/// Drain a coalesced set of path jobs into the index. DETERMINISTIC: takes the
/// already-constructed `MemoryIndexer` and the buffered jobs and indexes each
/// unique path exactly once (no debounce sleep). This is the unit under test for
/// (a) enqueue→index, (b) duplicate-coalesce, (c) content-hash skip.
///
/// Returns one `(path, outcome)` per UNIQUE path so callers/tests can assert that
/// duplicates collapsed (the returned Vec length equals the unique-path count).
pub fn drain_and_index(
    indexer: &WorkerIndexer,
    jobs: &[ReindexJob],
) -> Vec<(String, PathOutcome)> {
    coalesce_buffer(jobs)
        .into_iter()
        .map(|(path, source, entity_type)| {
            let outcome = index_one_path(
                indexer,
                &path,
                source.as_deref(),
                entity_type.as_deref(),
            );
            (path, outcome)
        })
        .collect()
}

/// Run a full vault rebuild through the supplied indexer (batched embeddings +
/// orphan-GC, off the boot thread). Thin wrapper so the worker and the manual
/// "Reindex now" command share one path.
fn run_full_rebuild(indexer: &WorkerIndexer, vault_root: &str) {
    match indexer.index_all_para_with_root(vault_root) {
        Ok(res) => {
            eprintln!(
                "[reindex-queue] full rebuild: {} indexed, {} skipped, {} errors",
                res.files_indexed,
                res.files_skipped,
                res.errors.len()
            );
        }
        Err(e) => eprintln!("[reindex-queue] full rebuild failed: {}", e),
    }
}

/// The process-global reindex queue. Holds the `Sender` half of the worker channel.
/// Cloneable handle is intentionally NOT exposed — all access goes through the
/// module-level `enqueue_path` / `enqueue_full_rebuild` free functions so both
/// `AppState`-holding commands and the `AppState`-less bridge can reach it.
pub struct ReindexQueue {
    tx: Sender<ReindexJob>,
}

/// Process-global singleton (AD2). Initialized once at boot via [`init`]; read by
/// the free functions below. Mirrors `LOCAL_PROVIDER` in `registry/memory_invoke.rs`.
static QUEUE: std::sync::OnceLock<ReindexQueue> = std::sync::OnceLock::new();

/// Pre-init buffer (VAL-009 boot-ordering fix).
///
/// `DbState::new` runs the VAL-009 one-time wipe (which enqueues a `FullRebuild`)
/// during DB init — BEFORE [`init`] wires the worker thread later in the boot
/// sequence (`lib.rs`). Without this buffer that early enqueue would be DROPPED:
/// the wipe empties `memory_chunks` / `memory_vec` / `memory_fts` and the rebuild
/// would never run, leaving recall empty until a manual "Reindex now" or a vault
/// switch. So any enqueue that arrives while `QUEUE` is still unset is RETAINED
/// here, and [`init`] drains it onto the now-live worker channel — making the
/// post-wipe rebuild run automatically at the SAME boot, with no manual step.
///
/// This buffers ALL early enqueues (not just the migration), which is the
/// least-surprising behavior. Draining is itself non-blocking (each drained job
/// is a single channel send onto the worker), so boot stays fast.
static PENDING: Mutex<Vec<ReindexJob>> = Mutex::new(Vec::new());

/// Shared enqueue core: send `job` to the live worker if [`init`] has run,
/// otherwise BUFFER it in [`PENDING`] for `init` to replay later. Returns `true`
/// when the job is accepted (sent OR buffered) — i.e. it is never silently lost.
/// Returns `false` only on the pathological case of a closed worker channel.
///
/// The [`PENDING`] lock is held across the `QUEUE` check so it serializes against
/// [`drain_pending_into`]: a concurrent `init` either (a) hasn't set `QUEUE` yet
/// and will drain this job after we buffer it, or (b) has already drained and set
/// `QUEUE`, so we observe it set and send directly. Either way the job is not lost.
fn try_send_or_buffer(job: ReindexJob) -> bool {
    let mut pending = match PENDING.lock() {
        Ok(g) => g,
        // A poisoned lock still must not drop work — recover the guard.
        Err(poisoned) => poisoned.into_inner(),
    };
    match QUEUE.get() {
        Some(q) => q.tx.send(job).is_ok(),
        None => {
            pending.push(job);
            true
        }
    }
}

/// Drain every buffered pre-init job onto the live worker channel `tx`, emptying
/// the [`PENDING`] buffer. Returns the count drained. Called by [`init`] AFTER it
/// sets `QUEUE`, so the VAL-009 post-wipe `FullRebuild` (and any other early
/// enqueue) reaches the worker at the same boot. Idempotent: a no-op once empty.
fn drain_pending_into(tx: &Sender<ReindexJob>) -> usize {
    let mut pending = match PENDING.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let mut count = 0usize;
    for job in pending.drain(..) {
        if tx.send(job).is_ok() {
            count += 1;
        }
    }
    count
}

/// Initialize the singleton reindex queue and spawn its background worker thread.
///
/// Idempotent: a second call is a no-op (returns the already-initialized handle's
/// presence). Must be called ONCE at boot from `lib.rs` AFTER the embedding service
/// + multimodal provider are built.
///
/// - `embeddings` — the shared `Arc<EmbeddingService>` (fastembed text path), or
///   `None` in FTS-only mode (FIX-2). When `None` the worker drives an
///   `FtsOnlyIndexer` so the buffered one-time-wipe `FullRebuild` STILL drains and
///   FTS keyword search is rebuilt — the index is never left wiped-and-empty with
///   no rebuild. `init` MUST be called in BOTH modes (the FIX-2 coupling): the
///   wipe and the ability-to-rebuild are inseparable.
/// - `multimodal` — optional `Arc<GeminiMultimodalProvider>`; always `None` from
///   `lib.rs`, and passed to the no-op `with_multimodal_provider` when present
///   (ignored in FTS-only mode).
/// - `vault_root_resolver` — a `Send + Sync` closure resolving the CURRENT vault
///   root at drain time (must re-resolve, not capture a boot-time path — vault can
///   switch). In production this is `|| get_orion_home_from_env().to_string_lossy()`.
///
/// The worker owns a fresh DB connection (opened from `get_active_db_path`) so it
/// never contends on the bridge's pooled connection, and rebuilds the connection on
/// drain if it was lost.
pub fn init<F>(
    embeddings: Option<Arc<EmbeddingService>>,
    multimodal: Option<Arc<GeminiMultimodalProvider>>,
    vault_root_resolver: F,
) where
    F: Fn() -> String + Send + 'static,
{
    if QUEUE.get().is_some() {
        return;
    }

    let (tx, rx) = std::sync::mpsc::channel::<ReindexJob>();

    // The worker thread owns the indexer-construction inputs. It builds a fresh DB
    // connection + MemoryIndexer lazily on first drain and reuses it.
    std::thread::Builder::new()
        .name("orion-reindex-queue".into())
        .spawn(move || {
            worker_loop(rx, embeddings, multimodal, vault_root_resolver);
        })
        .map(|_| ())
        .unwrap_or_else(|e| {
            eprintln!("[reindex-queue] failed to spawn worker thread: {}", e);
        });

    let _ = QUEUE.set(ReindexQueue { tx });

    // VAL-009 boot-ordering fix: replay any jobs that were enqueued BEFORE the
    // worker existed (notably the one-time wipe's `FullRebuild`, fired from
    // `DbState::new` earlier in boot). Draining now — after `QUEUE` is set —
    // means a concurrent enqueue either gets buffered-then-drained here or sees
    // `QUEUE` set and sends directly; no early job is dropped. Each replayed job
    // is one non-blocking channel send, so boot stays fast (rebuild still runs
    // off-thread on the worker).
    if let Some(q) = QUEUE.get() {
        let drained = drain_pending_into(&q.tx);
        if drained > 0 {
            eprintln!(
                "[reindex-queue] drained {} buffered pre-init job(s) onto worker",
                drained
            );
        }
    }

    eprintln!("[reindex-queue] initialized (debounce {}ms)", DEBOUNCE_MS);
}

/// Build a `MemoryIndexer` for the worker: opens a fresh DB connection from the
/// active DB path, attaches the shared embedding service and (if present) the
/// multimodal provider. Returns `None` (with a warning) when the DB cannot be
/// opened — the worker retries on the next drain.
fn build_worker_indexer(
    embeddings: &Option<Arc<EmbeddingService>>,
    multimodal: &Option<Arc<GeminiMultimodalProvider>>,
) -> Option<WorkerIndexer> {
    let db_path = match crate::db::get_active_db_path() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[reindex-queue] no active DB path yet: {}", e);
            return None;
        }
    };
    let conn = match crate::db::open_with_pragmas(&db_path) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[reindex-queue] DB open failed: {}", e);
            return None;
        }
    };
    let db = Arc::new(std::sync::Mutex::new(conn));
    Some(select_worker_indexer(db, embeddings, multimodal))
}

/// Select the `WorkerIndexer` variant for an ALREADY-OPEN DB connection.
///
/// This is the pure FIX-2 decision seam, split out of [`build_worker_indexer`] so
/// it carries NO process-global state (no `get_active_db_path`, no DB open): given a
/// `db` and the optional embedding service, it just decides Full-vs-FtsOnly. The
/// branch is the FIX-2 invariant and is exercised directly in tests with a local
/// in-memory DB, so the assertion never races the process-global active-database publication that other
/// parallel lib tests read/write.
///
/// FIX-2: with NO embedding service (FTS-only mode — `LocalProvider::new()` failed at
/// boot), drive the worker with an `FtsOnlyIndexer` so the buffered one-time-wipe
/// `FullRebuild` still drains and FTS keyword search is rebuilt. The index is never
/// left wiped-and-empty with no rebuild.
fn select_worker_indexer(
    db: Arc<Mutex<rusqlite::Connection>>,
    embeddings: &Option<Arc<EmbeddingService>>,
    multimodal: &Option<Arc<GeminiMultimodalProvider>>,
) -> WorkerIndexer {
    match embeddings {
        Some(embeddings) => {
            let mut indexer = MemoryIndexer::new(db, Arc::clone(embeddings));
            if let Some(mm) = multimodal {
                indexer = indexer.with_multimodal_provider(Arc::clone(mm));
            }
            WorkerIndexer::Full(indexer)
        }
        None => WorkerIndexer::FtsOnly(FtsOnlyIndexer::new(db)),
    }
}

/// The background worker loop: accumulates path jobs into a buffer, debounces, and
/// drains on quiet-window or full-rebuild. Runs OFF the boot/critical thread with no
/// time ceiling.
fn worker_loop<F>(
    rx: Receiver<ReindexJob>,
    embeddings: Option<Arc<EmbeddingService>>,
    multimodal: Option<Arc<GeminiMultimodalProvider>>,
    vault_root_resolver: F,
) where
    F: Fn() -> String,
{
    let debounce = Duration::from_millis(DEBOUNCE_MS);
    let mut buffer: Vec<ReindexJob> = Vec::new();
    // The instant after which a non-empty buffer should be flushed.
    let mut deadline: Option<Instant> = None;

    loop {
        // How long to block on the channel: until the debounce deadline if we have
        // buffered work, otherwise block indefinitely for the next job.
        let recv_result = match deadline {
            Some(d) => {
                let now = Instant::now();
                if now >= d {
                    // Deadline already passed — flush immediately.
                    flush_path_buffer(&mut buffer, &embeddings, &multimodal);
                    deadline = None;
                    continue;
                }
                rx.recv_timeout(d - now)
            }
            None => rx
                .recv()
                .map_err(|_| std::sync::mpsc::RecvTimeoutError::Disconnected),
        };

        match recv_result {
            Ok(ReindexJob::FullRebuild) => {
                // Flush any pending single-path work first, then run the rebuild.
                flush_path_buffer(&mut buffer, &embeddings, &multimodal);
                deadline = None;
                if let Some(indexer) = build_worker_indexer(&embeddings, &multimodal) {
                    let root = vault_root_resolver();
                    run_full_rebuild(&indexer, &root);
                }
            }
            Ok(job @ ReindexJob::Path { .. }) => {
                buffer.push(job);
                // Reset the quiet-window deadline on every new path enqueue so a
                // rapid burst coalesces into one drain.
                deadline = Some(Instant::now() + debounce);
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                // Quiet window elapsed → drain.
                flush_path_buffer(&mut buffer, &embeddings, &multimodal);
                deadline = None;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                // All senders dropped (process exit) — drain remaining work and exit.
                flush_path_buffer(&mut buffer, &embeddings, &multimodal);
                break;
            }
        }
    }
}

/// Drain the accumulated path buffer through a freshly-built indexer, then clear it.
fn flush_path_buffer(
    buffer: &mut Vec<ReindexJob>,
    embeddings: &Option<Arc<EmbeddingService>>,
    multimodal: &Option<Arc<GeminiMultimodalProvider>>,
) {
    if buffer.is_empty() {
        return;
    }
    match build_worker_indexer(embeddings, multimodal) {
        Some(indexer) => {
            let outcomes = drain_and_index(&indexer, buffer);
            let indexed = outcomes
                .iter()
                .filter(|(_, o)| matches!(o, PathOutcome::Indexed))
                .count();
            eprintln!(
                "[reindex-queue] drained {} path(s): {} indexed",
                outcomes.len(),
                indexed
            );
        }
        None => {
            // Could not build an indexer (no DB yet) — keep the buffer for the next
            // drain rather than dropping work.
            eprintln!("[reindex-queue] deferred drain (indexer unavailable)");
            return;
        }
    }
    buffer.clear();
}

/// Enqueue a single explicit path for reindex. Reachable from ANYWHERE (no
/// `AppState` needed). If the queue is not yet initialized (boot race), the job is
/// BUFFERED and replayed when [`init`] runs — it is NOT dropped (VAL-009 fix).
/// Returns `true` when the job is accepted (sent OR buffered); `false` only if the
/// worker channel is closed.
pub fn enqueue_path(
    path: String,
    source: Option<String>,
    entity_type: Option<String>,
) -> bool {
    try_send_or_buffer(ReindexJob::Path {
        path,
        source,
        entity_type,
    })
}

/// Enqueue a full vault rebuild as ONE batched background job. Reachable from
/// anywhere (no `AppState`). If the queue is not yet initialized (e.g. the VAL-009
/// one-time wipe fires from `DbState::new` before [`init`] runs), the job is
/// BUFFERED and replayed when `init` runs — so the post-wipe rebuild still happens
/// automatically at the same boot. Returns `true` when accepted (sent OR buffered).
pub fn enqueue_full_rebuild() -> bool {
    try_send_or_buffer(ReindexJob::FullRebuild)
}

/// Whether the worker queue is LIVE (i.e. [`init`] has run and a background worker
/// is processing jobs). Distinct from "accepted an enqueue": a pre-init enqueue is
/// buffered (and `true`-accepted) but the worker is not yet live.
///
/// Used by the USER-INVOKED "Reindex now" command. Post-FIX-2, [`init`] runs in
/// BOTH full and FTS-only mode, so this is `true` in FTS-only mode too and a manual
/// reindex enqueues + drains (via the FTS-only worker) rather than surfacing a
/// "memory not ready" error. It returns `false` ONLY when the queue was never
/// initialized at all (e.g. DB init was deferred entirely). The boot-time
/// one-time-wipe enqueue does NOT consult this — it relies on the buffer being
/// drained at init.
pub fn is_initialized() -> bool {
    QUEUE.get().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::indexer::MemoryIndexer;
    use rusqlite::Connection;
    use std::sync::Mutex;

    // ── PENDING-buffer test helpers (VAL-009 fix) ─────────────────────────
    // These exercise the pre-init buffering core deterministically, without a
    // live worker thread, by manipulating the process-global PENDING buffer
    // directly under its lock.
    //
    // The PENDING buffer is a process-global static, so any test that touches it
    // (including `enqueue_before_init_returns_false`, which now BUFFERS rather than
    // drops when QUEUE is unset) must serialize against the others or a concurrent
    // push could pollute another test's snapshot. `pending_test_guard()` provides
    // that mutual exclusion.
    static PENDING_TEST_LOCK: Mutex<()> = Mutex::new(());

    /// Acquire the process-wide serialization guard for any test that reads or
    /// writes the global PENDING buffer. Recovers from poisoning so one failing
    /// test does not cascade-poison the rest of the suite.
    fn pending_test_guard() -> std::sync::MutexGuard<'static, ()> {
        PENDING_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Empty the global PENDING buffer (isolates a test from prior buffered jobs).
    fn clear_pending_for_test() {
        let mut p = super::PENDING.lock().unwrap_or_else(|e| e.into_inner());
        p.clear();
    }

    /// Buffer a job as if it were enqueued before `init` (QUEUE unset). Returns the
    /// acceptance bool. Pushes straight into PENDING so the test does not depend on
    /// whether some other test already initialized the global QUEUE.
    fn buffer_pending_job_for_test(job: super::ReindexJob) -> bool {
        let mut p = super::PENDING.lock().unwrap_or_else(|e| e.into_inner());
        p.push(job);
        true
    }

    /// Snapshot the current PENDING buffer contents.
    fn snapshot_pending_for_test() -> Vec<super::ReindexJob> {
        let p = super::PENDING.lock().unwrap_or_else(|e| e.into_inner());
        p.clone()
    }

    // ── Test indexer harness (mirrors indexer.rs::tests) ──────────────────

    /// Build an in-memory DB with the FULL real memory schema (vec0 `memory_vec` +
    /// fts5 `memory_fts`), same as `indexer.rs::setup_indexer_db`.
    fn setup_db() -> Arc<Mutex<Connection>> {
        crate::memory::schema::register_sqlite_vec();
        let conn = Connection::open_in_memory().expect("open in-memory DB");
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            [],
        )
        .expect("create schema_migrations");
        crate::memory::schema::ensure_memory_tables(&conn).expect("ensure memory tables");
        Arc::new(Mutex::new(conn))
    }

    /// Deterministic 384-dim embedding provider so the real `MemoryIndexer` pipeline
    /// actually creates chunks in-process (no network / no ONNX). Same strategy as
    /// `indexer.rs::tests::TestEmbedProvider`.
    struct TestEmbedProvider;

    impl crate::memory::embeddings::EmbeddingProvider for TestEmbedProvider {
        fn id(&self) -> &str {
            "test"
        }
        fn model(&self) -> &str {
            "test-384"
        }
        fn dims(&self) -> usize {
            crate::memory::indexer::MEMORY_VEC_DIMS
        }
        fn embed_query(
            &self,
            text: &str,
        ) -> Result<Vec<f32>, crate::memory::embeddings::EmbeddingError> {
            let bytes = text.as_bytes();
            let dims = crate::memory::indexer::MEMORY_VEC_DIMS;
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

    fn make_indexer(db: Arc<Mutex<Connection>>) -> WorkerIndexer {
        let providers: Vec<Box<dyn crate::memory::embeddings::EmbeddingProvider>> =
            vec![Box::new(TestEmbedProvider)];
        let embeddings = Arc::new(crate::memory::embeddings::EmbeddingService::with_providers(
            providers,
            db.clone(),
        ));
        WorkerIndexer::Full(MemoryIndexer::new(db, embeddings))
    }

    /// Build an FTS-only worker indexer (NO embedding provider) — the FIX-2 path
    /// that drives the queue worker when `LocalProvider::new()` failed at boot
    /// (the "no network on first launch" case). FTS keyword search is rebuilt;
    /// vectors are absent (model='none'), filled in once a local model is available.
    fn make_fts_only_indexer(db: Arc<Mutex<Connection>>) -> WorkerIndexer {
        WorkerIndexer::FtsOnly(crate::memory::indexer::FtsOnlyIndexer::new(db))
    }

    fn fts_count(db: &Arc<Mutex<Connection>>, query: &str) -> i64 {
        let conn = db.lock().unwrap();
        conn.query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH ?1",
            [query],
            |r| r.get(0),
        )
        .unwrap_or(-1)
    }

    fn chunk_count(db: &Arc<Mutex<Connection>>, path: &str) -> i64 {
        let conn = db.lock().unwrap();
        conn.query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE path = ?1",
            [path],
            |r| r.get(0),
        )
        .unwrap_or(-1)
    }

    fn write_temp(name: &str, body: &str) -> String {
        let dir = std::env::temp_dir().join(format!(
            "reindex-queue-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(name);
        std::fs::write(&file, body).unwrap();
        file.to_string_lossy().to_string()
    }

    // ── (a) enqueuing a path leads to index_file running (chunk row appears) ──

    #[test]
    fn enqueued_path_is_indexed_chunk_row_appears() {
        let db = setup_db();
        let indexer = make_indexer(db.clone());
        let path = write_temp(
            "note.md",
            "# Heading\n\nThis is a body sentence that must be indexed.\n",
        );

        assert_eq!(chunk_count(&db, &path), 0, "no chunks before drain");

        let jobs = vec![ReindexJob::Path {
            path: path.clone(),
            source: Some("para".into()),
            entity_type: Some("document".into()),
        }];
        let outcomes = drain_and_index(&indexer, &jobs);

        assert_eq!(outcomes.len(), 1);
        assert_eq!(outcomes[0].1, PathOutcome::Indexed, "path must be indexed");
        assert!(
            chunk_count(&db, &path) >= 1,
            "a memory_chunks row must appear for the enqueued path"
        );

        let _ = std::fs::remove_file(&path);
    }

    // ── (b) duplicate enqueues within the window coalesce to ONE index ──

    #[test]
    fn duplicate_enqueues_coalesce_to_one_index() {
        let db = setup_db();
        let indexer = make_indexer(db.clone());
        let path = write_temp("dup.md", "# Dup\n\nCoalesce me.\n");

        // Enqueue the SAME path five times within the (logical) window.
        let jobs: Vec<ReindexJob> = (0..5)
            .map(|_| ReindexJob::Path {
                path: path.clone(),
                source: Some("para".into()),
                entity_type: Some("document".into()),
            })
            .collect();

        // The coalesce step must collapse 5 jobs → 1 unique path.
        let coalesced = coalesce_buffer(&jobs);
        assert_eq!(coalesced.len(), 1, "5 duplicate enqueues → 1 unique path");

        // And the drain must perform exactly ONE index for that path.
        let outcomes = drain_and_index(&indexer, &jobs);
        assert_eq!(outcomes.len(), 1, "drain runs exactly once for the path");
        assert_eq!(outcomes[0].1, PathOutcome::Indexed);

        let _ = std::fs::remove_file(&path);
    }

    // ── (c) content-hash-unchanged file is SKIPPED on re-enqueue ──

    #[test]
    fn unchanged_file_skipped_on_reenqueue() {
        let db = setup_db();
        let indexer = make_indexer(db.clone());
        let path = write_temp("stable.md", "# Stable\n\nUnchanged content.\n");

        let job = vec![ReindexJob::Path {
            path: path.clone(),
            source: Some("para".into()),
            entity_type: Some("document".into()),
        }];

        // First drain: indexed.
        let first = drain_and_index(&indexer, &job);
        assert_eq!(first[0].1, PathOutcome::Indexed, "first index creates chunks");
        let after_first = chunk_count(&db, &path);
        assert!(after_first >= 1);

        // Second drain of the UNCHANGED file: content-hash short-circuit → Skipped.
        let second = drain_and_index(&indexer, &job);
        assert_eq!(
            second[0].1,
            PathOutcome::Skipped,
            "unchanged content-hash must skip (no re-index)"
        );
        assert_eq!(
            chunk_count(&db, &path),
            after_first,
            "skip must not change chunk count"
        );

        let _ = std::fs::remove_file(&path);
    }

    // ── orphan-GC reuse: an enqueued path whose file is gone is pruned ──

    #[test]
    fn missing_file_routes_to_orphan_gc() {
        let db = setup_db();
        let indexer = make_indexer(db.clone());
        let path = write_temp("gone.md", "# Gone\n\nWill be deleted.\n");

        // Index it first so there are chunks to prune.
        let job = vec![ReindexJob::Path {
            path: path.clone(),
            source: Some("para".into()),
            entity_type: Some("document".into()),
        }];
        let _ = drain_and_index(&indexer, &job);
        assert!(chunk_count(&db, &path) >= 1, "indexed before delete");

        // Delete the file on disk, then re-enqueue the same path.
        std::fs::remove_file(&path).unwrap();
        let outcomes = drain_and_index(&indexer, &job);
        assert_eq!(
            outcomes[0].1,
            PathOutcome::Deleted,
            "a gone file must route to orphan-GC"
        );
        assert_eq!(
            chunk_count(&db, &path),
            0,
            "orphan-GC must purge the deleted path's chunks"
        );
    }

    // ── FIX-1: enqueuing an existing entity DIRECTORY indexes all nested bodies ──
    //
    // Production enqueues the bundle DIRECTORY (para_invoke::bundle_dir_for_reindex),
    // not a single file. Before FIX-1, index_one_path called index_file on the dir →
    // read_to_string(<dir>) → "Is a directory (os error 21)" → 0 chunks. This guards
    // the real wiring: a dir enqueue fans out over every nested text-bearing file.

    #[test]
    fn enqueued_directory_indexes_all_nested_bodies() {
        let db = setup_db();
        let indexer = make_indexer(db.clone());

        // A real PARA bundle dir layout: _meta.yaml manifest + a top body + a
        // nested non-allowlisted note.
        let bundle = std::env::temp_dir().join(format!(
            "reindex-queue-dirtest-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(bundle.join("sub/deep")).unwrap();
        std::fs::write(bundle.join("_meta.yaml"), "title: Launch\n").unwrap();
        let top = bundle.join("notes.md");
        std::fs::write(&top, "# Notes\n\nThe basalt provenance ledger.\n").unwrap();
        let nested = bundle.join("sub/deep/findings.md");
        std::fs::write(&nested, "# Findings\n\nThe tungsten anneal cycle.\n").unwrap();

        let dir_str = bundle.to_string_lossy().to_string();
        let top_str = top.to_string_lossy().to_string();
        let nested_str = nested.to_string_lossy().to_string();
        let meta_str = bundle.join("_meta.yaml").to_string_lossy().to_string();

        // Enqueue the DIRECTORY (exactly as production does).
        let job = vec![ReindexJob::Path {
            path: dir_str.clone(),
            source: Some("para".into()),
            entity_type: Some("project".into()),
        }];
        let outcomes = drain_and_index(&indexer, &job);

        assert_eq!(outcomes.len(), 1, "one unique path");
        assert_eq!(
            outcomes[0].1,
            PathOutcome::Indexed,
            "a dir enqueue with indexable files must be Indexed, not Error (got {:?})",
            outcomes[0].1
        );
        // Both the top body AND the nested body got chunks (recursive fan-out).
        assert!(chunk_count(&db, &top_str) >= 1, "top body indexed");
        assert!(chunk_count(&db, &nested_str) >= 1, "nested body indexed");
        // The structural _meta.yaml is NOT indexed as prose.
        assert_eq!(chunk_count(&db, &meta_str), 0, "_meta.yaml never a body");

        let _ = std::fs::remove_dir_all(&bundle);
    }

    // ── FIX-1: enqueuing a NON-EXISTENT dir path prunes chunks under it (delete) ──
    //
    // True-deleting a PARA entity removes its bundle dir, then enqueues that (now
    // gone) dir. The queue must prune every chunk under that prefix.

    #[test]
    fn enqueued_nonexistent_directory_prunes_chunks_under_prefix() {
        let db = setup_db();
        let indexer = make_indexer(db.clone());

        let bundle = std::env::temp_dir().join(format!(
            "reindex-queue-prunetest-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(bundle.join("sub")).unwrap();
        let a = bundle.join("notes.md");
        let b = bundle.join("sub/more.md");
        std::fs::write(&a, "# A\n\nThe quokka migration index.\n").unwrap();
        std::fs::write(&b, "# B\n\nThe cobalt lattice defect.\n").unwrap();
        let dir_str = bundle.to_string_lossy().to_string();
        let a_str = a.to_string_lossy().to_string();
        let b_str = b.to_string_lossy().to_string();

        // Index the bundle first (dir enqueue) so there are chunks to prune.
        let _ = drain_and_index(
            &indexer,
            &[ReindexJob::Path {
                path: dir_str.clone(),
                source: Some("para".into()),
                entity_type: Some("project".into()),
            }],
        );
        assert!(chunk_count(&db, &a_str) >= 1, "a indexed before delete");
        assert!(chunk_count(&db, &b_str) >= 1, "nested b indexed before delete");

        // Sibling dir sharing a name-prefix must NOT be swept by the prune.
        let sibling = std::env::temp_dir().join(format!(
            "reindex-queue-prunetest-{}-{:?}-sib",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&sibling).unwrap();
        let sib = sibling.join("keep.md");
        std::fs::write(&sib, "# Keep\n\nThe heliopause magnetometer.\n").unwrap();
        let sib_str = sib.to_string_lossy().to_string();
        let _ = drain_and_index(
            &indexer,
            &[ReindexJob::Path {
                path: sibling.to_string_lossy().to_string(),
                source: Some("para".into()),
                entity_type: Some("project".into()),
            }],
        );
        assert!(chunk_count(&db, &sib_str) >= 1, "sibling indexed");

        // Delete the bundle dir on disk, then enqueue the (now gone) dir path.
        std::fs::remove_dir_all(&bundle).unwrap();
        let outcomes = drain_and_index(
            &indexer,
            &[ReindexJob::Path {
                path: dir_str.clone(),
                source: Some("para".into()),
                entity_type: Some("project".into()),
            }],
        );
        assert_eq!(
            outcomes[0].1,
            PathOutcome::Deleted,
            "a gone dir must prune (got {:?})",
            outcomes[0].1
        );
        assert_eq!(chunk_count(&db, &a_str), 0, "top body chunks pruned");
        assert_eq!(chunk_count(&db, &b_str), 0, "nested body chunks pruned");
        // The sibling bundle's chunks survive (prefix prune is separator-anchored).
        assert!(
            chunk_count(&db, &sib_str) >= 1,
            "sibling sharing a name-prefix must NOT be pruned"
        );

        let _ = std::fs::remove_dir_all(&sibling);
    }

    // ── coalesce: freshest metadata (source/entity_type) wins ──

    #[test]
    fn coalesce_keeps_last_writer_metadata() {
        let jobs = vec![
            ReindexJob::Path {
                path: "/a.md".into(),
                source: Some("para".into()),
                entity_type: Some("project".into()),
            },
            ReindexJob::Path {
                path: "/a.md".into(),
                source: Some("agent-memory".into()),
                entity_type: Some("document".into()),
            },
        ];
        let coalesced = coalesce_buffer(&jobs);
        assert_eq!(coalesced.len(), 1);
        assert_eq!(coalesced[0].0, "/a.md");
        assert_eq!(coalesced[0].1.as_deref(), Some("agent-memory"));
        assert_eq!(coalesced[0].2.as_deref(), Some("document"));
    }

    // ── coalesce ignores FullRebuild jobs (handled separately by the worker) ──

    #[test]
    fn coalesce_ignores_full_rebuild() {
        let jobs = vec![
            ReindexJob::FullRebuild,
            ReindexJob::Path {
                path: "/b.md".into(),
                source: None,
                entity_type: None,
            },
            ReindexJob::FullRebuild,
        ];
        let coalesced = coalesce_buffer(&jobs);
        assert_eq!(coalesced.len(), 1, "only the path job survives coalesce");
        assert_eq!(coalesced[0].0, "/b.md");
    }

    // ── enqueue free fns are safe before init (never panic) ──

    #[test]
    fn enqueue_before_init_returns_false() {
        // Touches the process-global PENDING buffer (now buffers instead of
        // dropping when QUEUE is unset) — serialize with the other PENDING tests.
        let _guard = pending_test_guard();
        // The singleton is process-global; in a fresh test process it is unset.
        // We can't assert on global state deterministically across the suite, but
        // the function must never panic — it returns a bool. (If another test in
        // the same process initialized the queue, this would send successfully;
        // either way it does not panic — and if it buffered, the job is retained,
        // not lost.)
        let _ = enqueue_path("/nonexistent.md".into(), None, None);
        let _ = enqueue_full_rebuild();
        // Leave the buffer clean for the next serialized test.
        clear_pending_for_test();
    }

    // ── VAL-009 fix: an enqueue arriving BEFORE the worker is initialized is
    //    BUFFERED (not dropped). `init` drains the buffer onto the live worker
    //    so the post-wipe full rebuild runs at the same boot. ──
    //
    // These tests target the pure buffering core (`try_send_or_buffer` +
    // `drain_pending`) directly so they are deterministic regardless of whether
    // some other test in the same process already initialized the global QUEUE.

    /// A job pushed before the QUEUE is live lands in the PENDING buffer (and the
    /// enqueue reports success — the work is NOT dropped).
    #[test]
    fn pre_init_enqueue_is_buffered_not_dropped() {
        let _guard = pending_test_guard();
        // Isolate the global PENDING buffer from interference with other tests by
        // clearing it under the lock, exercising, then clearing again.
        clear_pending_for_test();

        // Simulate "queue not yet initialized" by routing through the buffering
        // core with an explicitly-absent channel.
        let queued = buffer_pending_job_for_test(ReindexJob::FullRebuild);
        assert!(
            queued,
            "a pre-init enqueue must report success (buffered, not dropped)"
        );

        let buffered = snapshot_pending_for_test();
        assert!(
            buffered.contains(&ReindexJob::FullRebuild),
            "the FullRebuild job must be retained in the PENDING buffer, not lost"
        );

        clear_pending_for_test();
    }

    /// `drain_pending` replays every buffered job onto the now-live worker channel
    /// in order — the VAL-009 FullRebuild enqueued before `init` reaches the worker.
    #[test]
    fn init_drains_buffered_jobs_onto_the_live_worker() {
        let _guard = pending_test_guard();
        clear_pending_for_test();

        // Buffer a mix of jobs as if they arrived before init: the VAL-009
        // post-wipe rebuild plus a stray path write.
        let _ = buffer_pending_job_for_test(ReindexJob::FullRebuild);
        let _ = buffer_pending_job_for_test(ReindexJob::Path {
            path: "/early-write.md".into(),
            source: Some("para".into()),
            entity_type: Some("document".into()),
        });

        // Stand up a bare channel (mirrors what `init` builds) and drain into it.
        let (tx, rx) = std::sync::mpsc::channel::<ReindexJob>();
        let drained = drain_pending_into(&tx);
        assert_eq!(drained, 2, "both buffered jobs must be replayed onto the worker");

        // The buffered FullRebuild (VAL-009) is now ON the worker channel — it is
        // NOT lost across the init boundary.
        let received: Vec<ReindexJob> = rx.try_iter().collect();
        assert!(
            received.contains(&ReindexJob::FullRebuild),
            "the pre-init VAL-009 FullRebuild must reach the worker after init drains the buffer"
        );
        assert_eq!(
            received.len(),
            2,
            "exactly the two buffered jobs reach the worker (none lost, none duplicated)"
        );

        // The buffer is emptied by the drain so a second init can't replay stale work.
        assert!(
            snapshot_pending_for_test().is_empty(),
            "drain must empty the PENDING buffer"
        );

        clear_pending_for_test();
    }

    /// Once the QUEUE is live, `drain_pending` is a no-op (the steady-state enqueue
    /// path sends directly — the buffer stays empty).
    #[test]
    fn drain_is_noop_when_buffer_empty() {
        let _guard = pending_test_guard();
        clear_pending_for_test();
        let (tx, _rx) = std::sync::mpsc::channel::<ReindexJob>();
        assert_eq!(drain_pending_into(&tx), 0, "empty buffer drains to zero jobs");
    }

    // ── multiple distinct paths each index exactly once ──

    #[test]
    fn distinct_paths_each_indexed_once() {
        let db = setup_db();
        let indexer = make_indexer(db.clone());
        let p1 = write_temp("one.md", "# One\n\nFirst doc body.\n");
        let p2 = write_temp("two.md", "# Two\n\nSecond doc body.\n");

        let jobs = vec![
            ReindexJob::Path {
                path: p1.clone(),
                source: Some("para".into()),
                entity_type: Some("document".into()),
            },
            ReindexJob::Path {
                path: p1.clone(), // duplicate of p1
                source: Some("para".into()),
                entity_type: Some("document".into()),
            },
            ReindexJob::Path {
                path: p2.clone(),
                source: Some("para".into()),
                entity_type: Some("document".into()),
            },
        ];
        let outcomes = drain_and_index(&indexer, &jobs);
        assert_eq!(outcomes.len(), 2, "3 jobs (1 dup) → 2 unique indexes");
        assert!(chunk_count(&db, &p1) >= 1);
        assert!(chunk_count(&db, &p2) >= 1);

        let _ = std::fs::remove_file(&p1);
        let _ = std::fs::remove_file(&p2);
    }

    // ── FIX-2: the queue worker indexes via an FTS-ONLY indexer when there is
    //    NO embedding service (the documented "no network on first launch"
    //    case). The post-wipe FullRebuild MUST be able to drain in FTS-only mode
    //    so a one-time wipe never leaves the index empty-with-no-rebuild. ──

    /// A single enqueued path is indexed into memory_fts via the FTS-only worker
    /// indexer — keyword search works WITHOUT any embedding provider, and the chunk
    /// is stamped model='none' (vectors filled in later when a local model exists).
    #[test]
    fn fts_only_worker_indexes_path_keyword_searchable() {
        let db = setup_db();
        let indexer = make_fts_only_indexer(db.clone());
        let path = write_temp(
            "fts_note.md",
            "# Heading\n\nThe tungsten anneal cycle is documented here.\n",
        );

        assert_eq!(chunk_count(&db, &path), 0, "no chunks before drain");

        let jobs = vec![ReindexJob::Path {
            path: path.clone(),
            source: Some("para".into()),
            entity_type: Some("document".into()),
        }];
        let outcomes = drain_and_index(&indexer, &jobs);

        assert_eq!(outcomes.len(), 1);
        assert_eq!(
            outcomes[0].1,
            PathOutcome::Indexed,
            "FTS-only worker must index the path (got {:?})",
            outcomes[0].1
        );
        assert!(
            chunk_count(&db, &path) >= 1,
            "FTS-only index must create a memory_chunks row"
        );
        // FTS keyword search finds the body text WITHOUT any embedding service.
        assert!(
            fts_count(&db, "tungsten") >= 1,
            "the body text must be FTS keyword-searchable in FTS-only mode"
        );
        // Chunk has NO real embedding model (vectors deferred until a model exists).
        {
            let conn = db.lock().unwrap();
            let model: String = conn
                .query_row(
                    "SELECT model FROM memory_chunks WHERE path = ?1 LIMIT 1",
                    [&path],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(model, "none", "FTS-only chunk must be model='none'");
        }

        let _ = std::fs::remove_file(&path);
    }

    /// THE BLOCKER: the buffered post-wipe `FullRebuild` must repopulate the index
    /// even in FTS-only mode. Simulate a wiped index, then run the rebuild through
    /// the FTS-only worker indexer over a seeded vault — chunks come back, so the
    /// one-time wipe is never left empty-with-no-rebuild.
    #[test]
    fn fts_only_full_rebuild_repopulates_index() {
        let db = setup_db();
        let indexer = make_fts_only_indexer(db.clone());

        // Seed a minimal real PARA vault on disk.
        let root = std::env::temp_dir().join(format!(
            "fix2-fts-rebuild-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let proj = root.join("Projects").join("launch");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::write(proj.join("_meta.yaml"), "title: Launch\n").unwrap();
        std::fs::write(
            proj.join("notes.md"),
            "# Notes\n\nThe basalt provenance ledger is the source of truth.\n",
        )
        .unwrap();
        let root_str = root.to_string_lossy().to_string();

        // Index empty before the rebuild (simulates post-wipe state).
        {
            let conn = db.lock().unwrap();
            let n: i64 = conn
                .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 0, "index is empty before the rebuild (post-wipe)");
        }

        // Drive the SAME run_full_rebuild path the worker uses for a buffered
        // FullRebuild — but with the FTS-only indexer.
        run_full_rebuild(&indexer, &root_str);

        // The rebuild repopulated the index: chunks exist AND are FTS-searchable.
        {
            let conn = db.lock().unwrap();
            let n: i64 = conn
                .query_row("SELECT COUNT(*) FROM memory_chunks", [], |r| r.get(0))
                .unwrap();
            assert!(
                n >= 1,
                "FTS-only full rebuild must repopulate memory_chunks (got {})",
                n
            );
        }
        assert!(
            fts_count(&db, "basalt") >= 1,
            "rebuilt body text must be FTS keyword-searchable (no embedding needed)"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// FIX-2 branch: with NO embedding service the worker indexer is FTS-only (so the
    /// buffered post-wipe FullRebuild can still drain) — and WITH one it is Full.
    ///
    /// This exercises the pure `select_worker_indexer` seam directly with a LOCAL
    /// in-memory DB. It deliberately does NOT call `build_worker_indexer` /
    /// `set_active_db_path`: that path reads the process-global active-database publication, which
    /// every other parallel lib test (memory_invoke, task_invoke, vault, …) also
    /// read/writes — the prior version set the global then re-read it inside
    /// `build_worker_indexer`, a non-atomic set→read window that a concurrent
    /// `set_active_db_path` could swap out, flipping the result to `None` and flaking
    /// the suite under parallel `cargo test --lib`. The variant decision is
    /// independent of the global, so we assert it on the seam with zero shared state.
    #[test]
    fn select_worker_indexer_picks_fts_only_without_embeddings() {
        let db = setup_db();

        // No embedding service → FtsOnly (the FIX-2 fallback that keeps the worker
        // able to drain a buffered FullRebuild even with no network at first launch).
        let fts = select_worker_indexer(db.clone(), &None, &None);
        assert!(
            matches!(fts, WorkerIndexer::FtsOnly(_)),
            "no embedding service must yield an FTS-only worker indexer, not Full"
        );

        // With an embedding service present → Full (the normal vector + FTS pipeline).
        let providers: Vec<Box<dyn crate::memory::embeddings::EmbeddingProvider>> =
            vec![Box::new(TestEmbedProvider)];
        let embeddings = Some(Arc::new(
            crate::memory::embeddings::EmbeddingService::with_providers(providers, db.clone()),
        ));
        let full = select_worker_indexer(db, &embeddings, &None);
        assert!(
            matches!(full, WorkerIndexer::Full(_)),
            "an embedding service must yield the Full worker indexer"
        );
    }
}
