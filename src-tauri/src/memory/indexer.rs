//! Memory indexer -- indexes PARA files into semantic search tables.
//!
//! Phase 2 Group 2 of Epic 6.
//!
//! Provides:
//! - `MemoryIndexer` -- indexes files into memory_chunks, memory_vec, memory_fts
//! - Delta detection via content hash comparison in memory_files
//! - Batch PARA directory walking via `index_all_para`
//! - Document extraction (VAL-006b): `detect_doc_kind()` routes PDF and HTML
//!   files to `index_extracted_file`, which extracts body text through the Node
//!   helper (`sidecar/memory/extract.mjs`) and embeds it with local fastembed.
//!   This check runs before media dispatch, so PDFs never reach the media path.
//! - Media files: `detect_media_kind()` classifies image/video files by
//!   extension and hands them to `index_media_file`. No multimodal provider is
//!   ever installed (`GeminiMultimodalProvider` in `embeddings_cloud.rs` is a
//!   typed-unavailable shim and `with_multimodal_provider` is a no-op), so
//!   image/video files are skipped with a warning.
//! - Every INSERT site stamps `memory_chunks.embedding_source`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use rusqlite::Connection;

use crate::memory::chunker::{chunk_markdown, chunk_markdown_headings, ChunkConfig, MemoryChunk};
use crate::memory::embeddings::{hash_text, EmbeddingService};
use crate::memory::embeddings_cloud::GeminiMultimodalProvider;
use crate::memory::normalize::truncate_to_dims;
use crate::vault::paths::get_orion_home_from_env;

/// Embedding-source label for text payloads embedded via local fastembed provider.
pub const EMBEDDING_SOURCE_FASTEMBED: &str = "fastembed";

/// Embedding-source label for media payloads. Retained for compatibility: no media
/// payload is embedded today because the multimodal provider is always `None`.
pub const EMBEDDING_SOURCE_GEMINI_MULTIMODAL: &str = "gemini-multimodal";

/// Target vector width enforced by the `memory_vec` virtual table (`vec0(float[384])`).
/// Multimodal embeddings (Gemini native width) are truncated + L2-renormalized to this size
/// before being persisted so they can coexist with fastembed text vectors in the same column.
pub const MEMORY_VEC_DIMS: usize = 384;

/// Maximum byte slice fed to the multimodal provider for `MediaKind::Video` files.
/// v1 scope (IMPL-003) only embeds the first 1MB inline; full frame-sampling + transcript
/// fusion is deferred to N+1.
pub const VIDEO_INLINE_BYTE_LIMIT: usize = 1_048_576;

/// Number of PDF pages embedded per file in v1 scope (ISS-20260418-003).
///
/// Feature-gated by `pdf_rasterization`: only page 1 is rasterized and routed through
/// the multimodal provider, mirroring the "first-slice only" philosophy of
/// `VIDEO_INLINE_BYTE_LIMIT`. Multi-page embedding (with per-page chunk IDs) is
/// explicit N+1 scope — bump this constant and update the write loop when that lands.
pub const PDF_MAX_PAGES_V1: usize = 1;

/// Structural subdirectories under a PARA category that must NEVER be indexed and
/// whose already-indexed chunks must be purged (premortem T2, Phase 0b).
/// `session-logs` is the retired session-log machinery (Phase 0a): its files were
/// deleted but ~13k orphan chunks/vectors remained. Extend as new structural dirs
/// are retired. Matched by directory NAME in the walk and by path SEGMENT
/// (`/<name>/`) in the GC reconcile.
pub const STRUCTURAL_SKIP_DIRS: &[&str] = &["session-logs"];

/// Coarse classification of a file's media type, derived from the lowercase extension.
///
/// `None` (returned as the `Option<MediaKind>` absence) means "treat as text" — i.e. route
/// through `EmbeddingService` (fastembed) rather than the multimodal provider. PDFs are a
/// first-class variant so the indexer can dispatch the feature-gated rasterizer path
/// (see `MediaKind::Pdf` docs below) or the fallback skip-with-warn without having to
/// stringly sniff MIME types.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    /// Still image — routed to Gemini multimodal as `image/{ext}`.
    Image,
    /// Video — first `VIDEO_INLINE_BYTE_LIMIT` bytes are sent inline as `video/{ext}`.
    Video,
    /// PDF — feature-gated first-page rasterization via `pdf_rasterization`
    /// (lopdf + resvg + usvg + tiny-skia). When the feature is enabled, page 1
    /// is rasterized to PNG and routed through the multimodal provider as
    /// `image/png`. When the feature is disabled (default), PDFs are
    /// skipped-with-warn — the pre-ISS-003 behavior is preserved exactly.
    Pdf,
}

impl MediaKind {
    /// Return the MIME type string used when calling `GeminiMultimodalProvider::embed_multimodal`.
    ///
    /// The `ext_lc` argument must be the already-lowercased file extension (e.g. `"jpg"`, `"mp4"`)
    /// so we can pick the canonical MIME string per-variant. Unknown extensions within a known
    /// kind (e.g. `Image` + `"xyz"`) fall back to a reasonable default for the kind.
    pub fn mime_type(self, ext_lc: &str) -> &'static str {
        match (self, ext_lc) {
            (MediaKind::Image, "png") => "image/png",
            (MediaKind::Image, "jpg" | "jpeg") => "image/jpeg",
            (MediaKind::Image, "gif") => "image/gif",
            (MediaKind::Image, "webp") => "image/webp",
            (MediaKind::Image, "bmp") => "image/bmp",
            (MediaKind::Image, _) => "image/jpeg",
            (MediaKind::Video, "mp4" | "m4v") => "video/mp4",
            (MediaKind::Video, "mov") => "video/quicktime",
            (MediaKind::Video, "webm") => "video/webm",
            (MediaKind::Video, _) => "video/mp4",
            (MediaKind::Pdf, _) => "application/pdf",
        }
    }
}

/// Classify a file path as image, video, PDF, or text (`None`) via its lowercase extension.
///
/// Pure function — no I/O. Intentionally extension-only (cheap + deterministic); MIME sniffing
/// is intentionally deferred (no `infer` crate dependency in v1). Paths without an extension,
/// or with an unrecognized extension, return `None` so the caller routes them through the
/// existing text path.
pub fn detect_media_kind(path: &Path) -> Option<MediaKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" => Some(MediaKind::Image),
        "mp4" | "mov" | "webm" | "m4v" => Some(MediaKind::Video),
        "pdf" => Some(MediaKind::Pdf),
        _ => None,
    }
}

/// Document kinds whose BODY TEXT is extracted by the Node helper
/// (`sidecar/memory/extract.mjs`, VAL-006a) rather than embedded as raw bytes or
/// indexed as raw markup (VAL-006b).
///
/// - `Pdf`  → text via `unpdf` (pure-JS pdf.js). SUPERSEDES the old
///   `index_media_file` cloud Gemini page-1-raster path: PDFs are now embedded as
///   LOCAL fastembed text.
/// - `Html` → markdown via `readdown`. PDFs/HTML never reach the raw text reader
///   (`std::fs::read_to_string` would dump literal markup / fail on binary PDFs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocKind {
    /// PDF — extracted to plain text.
    Pdf,
    /// HTML / HTM / XHTML — converted to markdown.
    Html,
}

/// Classify a path as an EXTRACTABLE document (PDF/HTML) via its lowercase
/// extension, or `None` if it is not extraction-routed (VAL-006b).
///
/// The extension set MUST stay in sync with the helper's `PDF_EXTS` / `HTML_EXTS`
/// (`sidecar/memory/extract.mjs`). Pure function, no I/O, cross-platform
/// (lowercased ext).
pub fn detect_doc_kind(path: &Path) -> Option<DocKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "pdf" => Some(DocKind::Pdf),
        "html" | "htm" | "xhtml" => Some(DocKind::Html),
        _ => None,
    }
}

/// One entry of the Node extraction helper's stdout contract (VAL-006a):
/// `[{ "path": "...", "text": "<string|null>", "error": "<string|null>" }]`.
#[derive(Debug, serde::Deserialize)]
pub struct ExtractEntry {
    pub path: String,
    pub text: Option<String>,
    pub error: Option<String>,
}

/// Resolve the path to the Node extraction helper (`sidecar/memory/extract.mjs`).
///
/// Uses the shared bounded sidecar-file resolver so an installed helper cannot
/// fall back or symlink outside the selected runtime root.
pub fn resolve_extract_helper_path() -> Result<PathBuf, String> {
    let project_root = crate::sidecar::config::resolve_project_root()?;
    crate::sidecar::config::resolve_sidecar_file(
        &project_root,
        Path::new("memory").join("extract.mjs").as_path(),
    )
}

/// Whether the Node extraction toolchain is resolvable in this environment:
/// the bundled/system Node binary AND the `extract.mjs` helper both resolve.
/// Used to GATE the real-spawn integration test (skip gracefully when missing)
/// rather than failing in environments without Node 22 + the sidecar deps.
pub fn node_extractor_available() -> bool {
    crate::sidecar::resolve_node_binary().is_ok() && resolve_extract_helper_path().is_ok()
}

const EXTRACTOR_MAX_PATHS: usize = 64;
const EXTRACTOR_MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const EXTRACTOR_MAX_ARGV_BYTES: usize = 128 * 1024;
const EXTRACTOR_MAX_STDOUT_BYTES: u64 = 16 * 1024 * 1024;
const EXTRACTOR_MAX_STDERR_BYTES: u64 = 256 * 1024;
const EXTRACTOR_MAX_EXTRACTED_BYTES: usize = 16 * 1024 * 1024;
const EXTRACTOR_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const EXTRACTOR_MAX_CONCURRENCY: usize = 2;

static ACTIVE_EXTRACTORS: AtomicUsize = AtomicUsize::new(0);
static EXTRACTOR_BIRTHS: AtomicUsize = AtomicUsize::new(0);
static EXTRACTOR_TREE_TERMINATIONS: AtomicUsize = AtomicUsize::new(0);
static EXTRACTOR_PROCESS_GENERATION: AtomicU64 = AtomicU64::new(1);
static EXTRACTOR_PROCESS_SHUTDOWN: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
type RegisteredExtractorValue = (u64, usize);
#[cfg(not(windows))]
type RegisteredExtractorValue = u64;
static REGISTERED_EXTRACTORS: std::sync::OnceLock<Mutex<HashMap<u32, RegisteredExtractorValue>>> =
    std::sync::OnceLock::new();

fn registered_extractors() -> &'static Mutex<HashMap<u32, RegisteredExtractorValue>> {
    REGISTERED_EXTRACTORS.get_or_init(|| Mutex::new(HashMap::new()))
}

const EXTRACTOR_TERMINAL_ATTEMPT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NodeExtractorDrainReceipt {
    fence_id: u64,
    generation: u64,
    attempt_id: u64,
}

#[cfg(debug_assertions)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeExtractorDrainReceiptForTest(NodeExtractorDrainReceipt);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProcessGlobalRunPhase {
    Admitted,
    Active,
}

#[derive(Debug, Clone, Copy)]
struct ProcessGlobalRunRecord {
    generation: u64,
    phase: ProcessGlobalRunPhase,
}

#[derive(Debug, Clone)]
enum NodeExtractorGateState {
    Open,
    Fenced {
        fence_id: u64,
        generation: u64,
        attempt_id: u64,
        sealed_receipt: Option<NodeExtractorDrainReceipt>,
    },
}

#[derive(Debug)]
struct NodeExtractorLifecycleState {
    generation: u64,
    next_run_id: u64,
    next_fence_id: u64,
    next_attempt_id: u64,
    gate: NodeExtractorGateState,
    runs: HashMap<u64, ProcessGlobalRunRecord>,
    drain_attempts_started: usize,
}

impl Default for NodeExtractorLifecycleState {
    fn default() -> Self {
        Self {
            generation: 1,
            next_run_id: 1,
            next_fence_id: 1,
            next_attempt_id: 1,
            gate: NodeExtractorGateState::Open,
            runs: HashMap::new(),
            drain_attempts_started: 0,
        }
    }
}

struct NodeExtractorLifecycle {
    state: Mutex<NodeExtractorLifecycleState>,
    changed: Condvar,
}

impl Default for NodeExtractorLifecycle {
    fn default() -> Self {
        Self {
            state: Mutex::new(NodeExtractorLifecycleState::default()),
            changed: Condvar::new(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct ProcessGlobalRunLease {
    run_id: u64,
    generation: u64,
}

static NODE_EXTRACTOR_LIFECYCLE: std::sync::OnceLock<NodeExtractorLifecycle> =
    std::sync::OnceLock::new();

fn node_extractor_lifecycle() -> &'static NodeExtractorLifecycle {
    NODE_EXTRACTOR_LIFECYCLE.get_or_init(NodeExtractorLifecycle::default)
}

fn current_node_extractor_generation() -> u64 {
    let lifecycle = node_extractor_lifecycle();
    lifecycle
        .state
        .lock()
        .map(|state| state.generation)
        .unwrap_or_else(|poisoned| poisoned.into_inner().generation)
}

fn admit_process_global_run() -> Result<ProcessGlobalRunLease, String> {
    let lifecycle = node_extractor_lifecycle();
    let mut state = lifecycle
        .state
        .lock()
        .map_err(|_| "extractor process-global lifecycle unavailable".to_string())?;
    if !matches!(state.gate, NodeExtractorGateState::Open) {
        return Err("node extractor process generation unavailable before birth".to_string());
    }
    let lease = ProcessGlobalRunLease {
        run_id: state.next_run_id,
        generation: state.generation,
    };
    let next_run_id = lease
        .run_id
        .checked_add(1)
        .ok_or_else(|| "node extractor run identity exhausted".to_string())?;
    match state.runs.entry(lease.run_id) {
        std::collections::hash_map::Entry::Vacant(entry) => {
            entry.insert(ProcessGlobalRunRecord {
                generation: lease.generation,
                phase: ProcessGlobalRunPhase::Admitted,
            });
        }
        std::collections::hash_map::Entry::Occupied(_) => {
            return Err("node extractor run identity collision".to_string());
        }
    }
    state.next_run_id = next_run_id;
    lifecycle.changed.notify_all();
    Ok(lease)
}

fn confirm_process_global_birth(lease: ProcessGlobalRunLease) -> Result<(), String> {
    let lifecycle = node_extractor_lifecycle();
    let mut state = lifecycle
        .state
        .lock()
        .map_err(|_| "extractor process-global lifecycle unavailable".to_string())?;
    let Some(record) = state.runs.get(&lease.run_id).copied() else {
        return Err("node extractor process admission disappeared before birth".to_string());
    };
    if record.generation != lease.generation {
        state.runs.remove(&lease.run_id);
        lifecycle.changed.notify_all();
        return Err("node extractor process generation unavailable before birth".to_string());
    }
    if !matches!(state.gate, NodeExtractorGateState::Open) || state.generation != lease.generation {
        state.runs.remove(&lease.run_id);
        lifecycle.changed.notify_all();
        return Err("node extractor process generation unavailable before birth".to_string());
    }
    Ok(())
}

fn mark_process_global_birth(lease: ProcessGlobalRunLease) -> Result<(), String> {
    let lifecycle = node_extractor_lifecycle();
    let mut state = lifecycle
        .state
        .lock()
        .map_err(|_| "extractor process-global lifecycle unavailable".to_string())?;
    let record = state
        .runs
        .get_mut(&lease.run_id)
        .ok_or_else(|| "node extractor process admission disappeared after birth".to_string())?;
    if record.generation != lease.generation {
        return Err("node extractor process generation drifted after birth".to_string());
    }
    record.phase = ProcessGlobalRunPhase::Active;
    lifecycle.changed.notify_all();
    Ok(())
}

fn retire_process_global_run(lease: ProcessGlobalRunLease) {
    let lifecycle = node_extractor_lifecycle();
    let mut state = lifecycle
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state
        .runs
        .get(&lease.run_id)
        .is_some_and(|record| record.generation == lease.generation)
    {
        state.runs.remove(&lease.run_id);
        lifecycle.changed.notify_all();
    }
}

pub(crate) async fn fence_advance_and_drain_node_extractors(
) -> Result<NodeExtractorDrainReceipt, String> {
    // The bound starts at API admission, not when Tokio eventually schedules
    // the blocking condvar waiter. Otherwise a saturated blocking pool could
    // leave auth or app shutdown waiting forever before the timeout begins.
    let deadline = std::time::Instant::now()
        .checked_add(EXTRACTOR_TERMINAL_ATTEMPT_TIMEOUT)
        .ok_or_else(|| "node extractor drain deadline overflow".to_string())?;
    let lifecycle = node_extractor_lifecycle();
    let target_fence_id = {
        let mut state = lifecycle
            .state
            .lock()
            .map_err(|_| "extractor process-global lifecycle unavailable".to_string())?;
        if let NodeExtractorGateState::Fenced {
            sealed_receipt: Some(receipt),
            ..
        } = &state.gate
        {
            let receipt_is_current = state.generation == receipt.generation
                && state.runs.is_empty()
                && EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) == receipt.generation
                && EXTRACTOR_PROCESS_SHUTDOWN.load(Ordering::SeqCst);
            return receipt_is_current.then(|| receipt.clone()).ok_or_else(|| {
                "node extractor sealed drain receipt no longer matches lifecycle state".to_string()
            });
        }
        let (fence_id, generation, attempt_id) = match state.gate.clone() {
            NodeExtractorGateState::Open => {
                let fence_id = state.next_fence_id;
                let attempt_id = state.next_attempt_id;
                let next_fence_id = fence_id
                    .checked_add(1)
                    .ok_or_else(|| "node extractor fence identity exhausted".to_string())?;
                let next_attempt_id = attempt_id
                    .checked_add(1)
                    .ok_or_else(|| "node extractor drain attempt identity exhausted".to_string())?;
                let generation = state
                    .generation
                    .checked_add(1)
                    .ok_or_else(|| "node extractor generation exhausted".to_string())?;
                let drain_attempts_started = state
                    .drain_attempts_started
                    .checked_add(1)
                    .ok_or_else(|| "node extractor drain counter exhausted".to_string())?;
                state.next_fence_id = next_fence_id;
                state.next_attempt_id = next_attempt_id;
                state.generation = generation;
                state.drain_attempts_started = drain_attempts_started;
                state.gate = NodeExtractorGateState::Fenced {
                    fence_id,
                    generation,
                    attempt_id,
                    sealed_receipt: None,
                };
                EXTRACTOR_PROCESS_SHUTDOWN.store(true, Ordering::SeqCst);
                EXTRACTOR_PROCESS_GENERATION.store(generation, Ordering::SeqCst);
                (fence_id, generation, attempt_id)
            }
            NodeExtractorGateState::Fenced {
                fence_id,
                generation,
                attempt_id,
                sealed_receipt: None,
            } => (fence_id, generation, attempt_id),
            NodeExtractorGateState::Fenced {
                sealed_receipt: Some(receipt),
                ..
            } => return Ok(receipt),
        };
        let _ = generation;
        let _ = attempt_id;
        lifecycle.changed.notify_all();
        fence_id
    };

    let waiter = tokio::task::spawn_blocking(move || {
        let lifecycle = node_extractor_lifecycle();
        let mut state = lifecycle
            .state
            .lock()
            .map_err(|_| "extractor process-global lifecycle unavailable".to_string())?;
        loop {
            let NodeExtractorGateState::Fenced {
                fence_id,
                generation,
                attempt_id,
                sealed_receipt,
            } = state.gate.clone()
            else {
                return Err(
                    "node extractor process fence reopened before drain completed".to_string(),
                );
            };
            if fence_id != target_fence_id {
                return Err("node extractor process fence drifted during drain".to_string());
            }
            if let Some(receipt) = sealed_receipt {
                let receipt_is_current = state.generation == receipt.generation
                    && state.runs.is_empty()
                    && EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) == receipt.generation
                    && EXTRACTOR_PROCESS_SHUTDOWN.load(Ordering::SeqCst);
                return receipt_is_current.then_some(receipt).ok_or_else(|| {
                    "node extractor sealed drain receipt no longer matches lifecycle state"
                        .to_string()
                });
            }
            let pending = !state.runs.is_empty();
            if !pending {
                if state.generation != generation
                    || EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) != generation
                    || !EXTRACTOR_PROCESS_SHUTDOWN.load(Ordering::SeqCst)
                {
                    return Err(
                        "node extractor lifecycle drifted before drain receipt sealing".to_string(),
                    );
                }
                let receipt = NodeExtractorDrainReceipt {
                    fence_id,
                    generation,
                    attempt_id,
                };
                state.gate = NodeExtractorGateState::Fenced {
                    fence_id,
                    generation,
                    attempt_id,
                    sealed_receipt: Some(receipt.clone()),
                };
                lifecycle.changed.notify_all();
                return Ok(receipt);
            }
            let Some(remaining) = deadline.checked_duration_since(std::time::Instant::now()) else {
                return Err("node extractor drain remained unconfirmed after deadline".to_string());
            };
            let (next_state, timeout) = lifecycle
                .changed
                .wait_timeout(state, remaining)
                .map_err(|_| "extractor process-global lifecycle unavailable".to_string())?;
            state = next_state;
            if timeout.timed_out() {
                return Err("node extractor drain remained unconfirmed after deadline".to_string());
            }
        }
    });

    match tokio::time::timeout_at(tokio::time::Instant::from_std(deadline), waiter).await {
        Ok(joined) => joined.map_err(|_| "join node extractor process drain".to_string())?,
        Err(_) => Err("node extractor drain remained unconfirmed after deadline".to_string()),
    }
}

pub(crate) fn reopen_node_extractors_after<F>(
    receipt: NodeExtractorDrainReceipt,
    precommit: F,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String>,
{
    let lifecycle = node_extractor_lifecycle();
    let mut state = lifecycle
        .state
        .lock()
        .map_err(|_| "extractor process-global lifecycle unavailable".to_string())?;
    match state.gate.clone() {
        NodeExtractorGateState::Fenced {
            generation,
            sealed_receipt: Some(sealed),
            ..
        } if sealed == receipt => {
            if generation != receipt.generation
                || state.generation != receipt.generation
                || EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) != receipt.generation
                || !EXTRACTOR_PROCESS_SHUTDOWN.load(Ordering::SeqCst)
                || !state.runs.is_empty()
            {
                return Err(
                    "node extractor reopen rejected because receipt state drifted".to_string(),
                );
            }
            precommit()?;
            state.gate = NodeExtractorGateState::Open;
            EXTRACTOR_PROCESS_SHUTDOWN.store(false, Ordering::SeqCst);
            lifecycle.changed.notify_all();
            Ok(generation)
        }
        NodeExtractorGateState::Fenced {
            fence_id,
            generation,
            attempt_id,
            ..
        } => Err(format!(
            "node extractor reopen rejected for stale receipt fence={fence_id} generation={generation} attempt={attempt_id}"
        )),
        NodeExtractorGateState::Open => {
            Err("node extractor reopen rejected without a fenced receipt".to_string())
        }
    }
}

fn reopen_node_extractors(receipt: NodeExtractorDrainReceipt) -> Result<u64, String> {
    reopen_node_extractors_after(receipt, || Ok(()))
}

struct ProcessGlobalAdmissionGuard {
    lease: Option<ProcessGlobalRunLease>,
    retain_on_drop: std::cell::Cell<bool>,
}

impl ProcessGlobalAdmissionGuard {
    fn new(lease: Option<ProcessGlobalRunLease>) -> Self {
        Self {
            lease,
            retain_on_drop: std::cell::Cell::new(false),
        }
    }

    fn confirm_birth(&self) -> Result<(), String> {
        if let Some(lease) = self.lease {
            confirm_process_global_birth(lease)?;
        }
        Ok(())
    }

    fn arm_retention(&self) {
        if self.lease.is_some() {
            self.retain_on_drop.set(true);
        }
    }

    fn mark_born(&self) -> Result<(), String> {
        if let Some(lease) = self.lease {
            mark_process_global_birth(lease)?;
        }
        Ok(())
    }

    fn cancel_before_terminal_proof(mut self) {
        if let Some(lease) = self.lease.take() {
            retire_process_global_run(lease);
        }
        self.retain_on_drop.set(false);
    }

    fn retire_after_terminal_proof(mut self) {
        if let Some(lease) = self.lease.take() {
            retire_process_global_run(lease);
        }
        self.retain_on_drop.set(false);
    }
}

impl Drop for ProcessGlobalAdmissionGuard {
    fn drop(&mut self) {
        if self.retain_on_drop.get() {
            return;
        }
        if let Some(lease) = self.lease.take() {
            retire_process_global_run(lease);
        }
    }
}

#[cfg(debug_assertions)]
pub(crate) struct NodeExtractorAdmissionHoldForTest(Option<ProcessGlobalRunLease>);

#[cfg(debug_assertions)]
impl Drop for NodeExtractorAdmissionHoldForTest {
    fn drop(&mut self) {
        if let Some(lease) = self.0.take() {
            retire_process_global_run(lease);
        }
    }
}

#[cfg(debug_assertions)]
pub(crate) fn hold_node_extractor_admission_for_test(
) -> Result<NodeExtractorAdmissionHoldForTest, String> {
    admit_process_global_run().map(|lease| NodeExtractorAdmissionHoldForTest(Some(lease)))
}

#[cfg(debug_assertions)]
pub async fn fence_advance_and_drain_node_extractors_for_test(
) -> Result<NodeExtractorDrainReceiptForTest, String> {
    fence_advance_and_drain_node_extractors()
        .await
        .map(NodeExtractorDrainReceiptForTest)
}

#[cfg(debug_assertions)]
pub fn reopen_node_extractors_for_test(
    receipt: NodeExtractorDrainReceiptForTest,
) -> Result<u64, String> {
    reopen_node_extractors(receipt.0)
}

#[cfg(debug_assertions)]
pub fn reopen_node_extractors_after_for_test<F>(
    receipt: NodeExtractorDrainReceiptForTest,
    precommit: F,
) -> Result<u64, String>
where
    F: FnOnce() -> Result<(), String>,
{
    reopen_node_extractors_after(receipt.0, precommit)
}

#[cfg(debug_assertions)]
pub fn reset_node_extractor_lifecycle_to_quiescent_for_test() {
    assert_eq!(
        ACTIVE_EXTRACTORS.load(Ordering::SeqCst),
        0,
        "cannot reset node extractor lifecycle while cleanup owns concurrency"
    );
    let registry = registered_extractors()
        .lock()
        .expect("cannot reset poisoned extractor child registry");
    assert!(
        registry.is_empty(),
        "cannot reset node extractor lifecycle while children remain registered"
    );
    drop(registry);

    let lifecycle = node_extractor_lifecycle();
    let mut state = lifecycle
        .state
        .lock()
        .expect("cannot reset poisoned node extractor lifecycle");
    assert!(
        state.runs.is_empty(),
        "cannot reset node extractor lifecycle while run leases remain"
    );
    let generation = state
        .generation
        .max(EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst))
        .checked_add(1)
        .expect("node extractor test generation exhausted");
    state.generation = generation;
    state.gate = NodeExtractorGateState::Open;
    EXTRACTOR_PROCESS_GENERATION.store(generation, Ordering::SeqCst);
    EXTRACTOR_PROCESS_SHUTDOWN.store(false, Ordering::SeqCst);
    lifecycle.changed.notify_all();
}

#[cfg(debug_assertions)]
pub fn reset_node_extractor_lifecycle_for_test() {
    reset_node_extractor_lifecycle_to_quiescent_for_test();
}

#[cfg(windows)]
type WinHandle = *mut std::ffi::c_void;

#[cfg(windows)]
#[repr(C)]
struct JobObjectBasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[cfg(windows)]
#[repr(C)]
struct JobObjectIoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[cfg(windows)]
#[repr(C)]
struct JobObjectExtendedLimitInformation {
    basic_limit_information: JobObjectBasicLimitInformation,
    io_info: JobObjectIoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(job_attributes: *const std::ffi::c_void, name: *const u16) -> WinHandle;
    fn SetInformationJobObject(
        job: WinHandle,
        information_class: i32,
        information: *const std::ffi::c_void,
        information_length: u32,
    ) -> i32;
    fn AssignProcessToJobObject(job: WinHandle, process: WinHandle) -> i32;
    fn TerminateJobObject(job: WinHandle, exit_code: u32) -> i32;
    fn WaitForSingleObject(handle: WinHandle, milliseconds: u32) -> u32;
    fn QueryInformationJobObject(
        job: WinHandle,
        information_class: i32,
        information: *mut std::ffi::c_void,
        information_length: u32,
        return_length: *mut u32,
    ) -> i32;
}

#[cfg(windows)]
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtResumeProcess(process: WinHandle) -> i32;
}

#[cfg(windows)]
#[repr(C)]
struct JobObjectBasicAccountingInformation {
    total_user_time: i64,
    total_kernel_time: i64,
    this_period_total_user_time: i64,
    this_period_total_kernel_time: i64,
    total_page_fault_count: u32,
    total_processes: u32,
    active_processes: u32,
    total_terminated_processes: u32,
}

#[cfg(windows)]
struct ExtractorProcessBoundary {
    job: std::os::windows::io::OwnedHandle,
}

#[cfg(windows)]
impl ExtractorProcessBoundary {
    fn new() -> Result<Self, String> {
        use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _};

        const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
        const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

        let raw_job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw_job.is_null() {
            return Err(format!(
                "create extractor Job Object: {}",
                std::io::Error::last_os_error()
            ));
        }
        let job = unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(raw_job) };
        let mut limits: JobObjectExtendedLimitInformation = unsafe { std::mem::zeroed() };
        limits.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let configured = unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                std::ptr::from_ref(&limits).cast(),
                std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
            )
        };
        if configured == 0 {
            return Err(format!(
                "configure extractor Job Object kill-on-close: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(Self { job })
    }

    fn raw_job(&self) -> WinHandle {
        use std::os::windows::io::AsRawHandle as _;
        self.job.as_raw_handle()
    }

    fn assign(&self, child: &std::process::Child) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle as _;
        let assigned = unsafe { AssignProcessToJobObject(self.raw_job(), child.as_raw_handle()) };
        if assigned == 0 {
            return Err(format!(
                "assign suspended extractor to Job Object: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    fn resume(&self, child: &std::process::Child) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle as _;
        let status = unsafe { NtResumeProcess(child.as_raw_handle()) };
        if status < 0 {
            return Err(format!(
                "resume Job Object-bound extractor: NTSTATUS 0x{:08x}",
                status as u32
            ));
        }
        Ok(())
    }

    fn terminate(&self) {
        unsafe {
            let _ = TerminateJobObject(self.raw_job(), 1);
        }
    }

    fn observe_child_exit_nonreaping(&self, child: &std::process::Child) -> Result<bool, String> {
        use std::os::windows::io::AsRawHandle as _;

        const WAIT_OBJECT_0: u32 = 0;
        const WAIT_TIMEOUT: u32 = 258;
        const WAIT_FAILED: u32 = 0xffff_ffff;

        match unsafe { WaitForSingleObject(child.as_raw_handle(), 0) } {
            WAIT_OBJECT_0 => Ok(true),
            WAIT_TIMEOUT => Ok(false),
            WAIT_FAILED => Err(format!(
                "observe extractor exit without reaping: {}",
                std::io::Error::last_os_error()
            )),
            other => Err(format!(
                "observe extractor exit without reaping returned unexpected wait code {other}"
            )),
        }
    }

    fn request_group_termination(&self) -> Result<(), String> {
        let terminated = unsafe { TerminateJobObject(self.raw_job(), 1) };
        if terminated == 0 {
            return Err(format!(
                "terminate extractor Job Object: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    fn wait_for_boundary_absence(&self, deadline: std::time::Instant) -> Result<(), String> {
        const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION: i32 = 1;
        let mut info: JobObjectBasicAccountingInformation = unsafe { std::mem::zeroed() };
        let mut return_length = 0u32;
        loop {
            let queried = unsafe {
                QueryInformationJobObject(
                    self.raw_job(),
                    JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
                    std::ptr::from_mut(&mut info).cast(),
                    std::mem::size_of::<JobObjectBasicAccountingInformation>() as u32,
                    std::ptr::from_mut(&mut return_length),
                )
            };
            if queried == 0 {
                return Err(format!(
                    "query extractor Job Object active-process count: {}",
                    std::io::Error::last_os_error()
                ));
            }
            if info.active_processes == 0 {
                return Ok(());
            }
            if std::time::Instant::now() >= deadline {
                return Err(
                    "extractor Job Object remained non-empty past cleanup deadline".to_string(),
                );
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    fn disarm_signal_authority(&self) {}
}

#[cfg(unix)]
struct ExtractorProcessBoundary {
    process_id: std::cell::Cell<Option<u32>>,
    process_group: std::cell::Cell<Option<i32>>,
    signal_authority_reserved: std::cell::Cell<bool>,
}

#[cfg(unix)]
impl ExtractorProcessBoundary {
    fn new() -> Result<Self, String> {
        Ok(Self {
            process_id: std::cell::Cell::new(None),
            process_group: std::cell::Cell::new(None),
            signal_authority_reserved: std::cell::Cell::new(false),
        })
    }

    fn assign(&self, child: &std::process::Child) -> Result<(), String> {
        let process_group = i32::try_from(child.id())
            .map_err(|_| "extractor PID exceeds Unix process-group range".to_string())?;
        self.process_id.set(Some(child.id()));
        self.process_group.set(Some(process_group));
        self.signal_authority_reserved.set(true);
        Ok(())
    }

    fn resume(&self, _child: &std::process::Child) -> Result<(), String> {
        Ok(())
    }

    fn terminate(&self) {
        unsafe extern "C" {
            fn kill(pid: i32, signal: i32) -> i32;
        }
        const SIGKILL: i32 = 9;
        if self.signal_authority_reserved.get() {
            if let Some(process_group) = self.process_group.take() {
                unsafe {
                    let _ = kill(-process_group, SIGKILL);
                }
            }
            self.signal_authority_reserved.set(false);
        }
    }

    fn observe_child_exit_nonreaping(&self, child: &std::process::Child) -> Result<bool, String> {
        let pid = child.id();
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let waited = unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
                std::ptr::from_mut(&mut info),
                libc::WEXITED | libc::WNOWAIT | libc::WNOHANG,
            )
        };
        if waited != 0 {
            return Err(format!(
                "observe extractor exit without reaping: {}",
                std::io::Error::last_os_error()
            ));
        }
        // libc exposes `si_pid` as a field on macOS but as an unsafe accessor on Linux, where it
        // lives inside a union. A zeroed `info` with no exited child reads 0 on both.
        #[cfg(target_os = "linux")]
        let exited_pid = unsafe { info.si_pid() };
        #[cfg(not(target_os = "linux"))]
        let exited_pid = info.si_pid;
        Ok(exited_pid != 0)
    }

    fn request_group_termination(&self) -> Result<(), String> {
        let pid = self.process_id.get().ok_or_else(|| {
            "extractor process identity unavailable for group termination".to_string()
        })?;
        let process_group = self.process_group.get().ok_or_else(|| {
            "extractor process group unavailable for group termination".to_string()
        })?;
        if process_group <= 1 || process_group != pid as i32 {
            return Err(format!(
                "extractor process group identity invalid for termination pid={pid} pgid={process_group}"
            ));
        }
        let live_group = unsafe { libc::getpgid(pid as i32) };
        if live_group != -1 && live_group != process_group {
            return Err(format!(
                "extractor process group identity drifted before termination pid={pid} pgid={process_group} live_pgid={live_group}"
            ));
        }
        let current_group = unsafe { libc::getpgrp() };
        if current_group == process_group {
            return Err(format!(
                "extractor process group {process_group} unexpectedly matched current process group"
            ));
        }
        if unsafe { libc::kill(-process_group, libc::SIGKILL) } == 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            return Ok(());
        }
        Err(format!(
            "terminate extractor process group {process_group}: {error}"
        ))
    }

    fn disarm_signal_authority(&self) {
        self.signal_authority_reserved.set(false);
    }

    fn wait_for_boundary_absence(&self, deadline: std::time::Instant) -> Result<(), String> {
        let process_group = self
            .process_group
            .get()
            .ok_or_else(|| "extractor process group unavailable for absence proof".to_string())?;
        loop {
            if unsafe { libc::kill(-process_group, 0) } == 0 {
                if std::time::Instant::now() >= deadline {
                    return Err(format!(
                        "extractor process group {process_group} remained present past cleanup deadline"
                    ));
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            }
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() == Some(libc::ESRCH) {
                return Ok(());
            }
            return Err(format!(
                "probe extractor process group {process_group} absence: {error}"
            ));
        }
    }
}

#[cfg(unix)]
impl Drop for ExtractorProcessBoundary {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(not(any(unix, windows)))]
struct ExtractorProcessBoundary;

#[cfg(not(any(unix, windows)))]
impl ExtractorProcessBoundary {
    fn new() -> Result<Self, String> {
        Err("exact node extractor cleanup is unsupported on this platform".to_string())
    }

    fn assign(&self, _child: &std::process::Child) -> Result<(), String> {
        Ok(())
    }

    fn resume(&self, _child: &std::process::Child) -> Result<(), String> {
        Ok(())
    }

    fn terminate(&self) {}

    fn observe_child_exit_nonreaping(&self, _child: &std::process::Child) -> Result<bool, String> {
        Ok(false)
    }

    fn request_group_termination(&self) -> Result<(), String> {
        Ok(())
    }

    fn disarm_signal_authority(&self) {}

    fn wait_for_boundary_absence(&self, _deadline: std::time::Instant) -> Result<(), String> {
        Ok(())
    }
}

/// Cancellation, shutdown, and generation fence for one managed extractor.
#[derive(Clone)]
pub struct ExtractorRunControl {
    cancelled: Arc<AtomicBool>,
    shutdown: Arc<AtomicBool>,
    current_generation: Arc<AtomicU64>,
    expected_generation: u64,
    registered: Arc<AtomicBool>,
    registered_pid: Arc<AtomicU32>,
    prebirth_deadline: Option<std::time::Instant>,
    mandatory_floor_blocked: bool,
    process_global: bool,
    #[cfg(debug_assertions)]
    prebirth_admission_pause: Arc<AtomicBool>,
    #[cfg(debug_assertions)]
    exact_waits: Arc<AtomicUsize>,
    #[cfg(debug_assertions)]
    post_wait_reader_delay_millis: Arc<AtomicU64>,
    #[cfg(debug_assertions)]
    cleanup_confirmation_timeout_millis: Arc<AtomicU64>,
}

impl ExtractorRunControl {
    pub fn new(generation: u64) -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
            shutdown: Arc::new(AtomicBool::new(false)),
            current_generation: Arc::new(AtomicU64::new(generation)),
            expected_generation: generation,
            registered: Arc::new(AtomicBool::new(false)),
            registered_pid: Arc::new(AtomicU32::new(0)),
            prebirth_deadline: None,
            mandatory_floor_blocked: false,
            process_global: false,
            #[cfg(debug_assertions)]
            prebirth_admission_pause: Arc::new(AtomicBool::new(false)),
            #[cfg(debug_assertions)]
            exact_waits: Arc::new(AtomicUsize::new(0)),
            #[cfg(debug_assertions)]
            post_wait_reader_delay_millis: Arc::new(AtomicU64::new(0)),
            #[cfg(debug_assertions)]
            cleanup_confirmation_timeout_millis: Arc::new(AtomicU64::new(
                EXTRACTOR_TERMINAL_ATTEMPT_TIMEOUT
                    .as_millis()
                    .min(u128::from(u64::MAX)) as u64,
            )),
        }
    }

    fn from_process_global() -> Self {
        let generation = current_node_extractor_generation();
        let mut control = Self::new(generation);
        control.process_global = true;
        control
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
    }

    pub fn lose_generation(&self) {
        self.current_generation.fetch_add(1, Ordering::SeqCst);
    }

    pub fn was_registered(&self) -> bool {
        self.registered.load(Ordering::SeqCst)
    }

    pub fn registered_pid(&self) -> Option<u32> {
        match self.registered_pid.load(Ordering::SeqCst) {
            0 => None,
            pid => Some(pid),
        }
    }

    #[cfg(debug_assertions)]
    pub fn with_prebirth_timeout(mut self) -> Self {
        self.prebirth_deadline = Some(std::time::Instant::now());
        self
    }

    #[cfg(debug_assertions)]
    pub fn with_mandatory_floor_block(mut self) -> Self {
        self.mandatory_floor_blocked = true;
        self
    }

    #[cfg(debug_assertions)]
    pub fn with_process_global(mut self) -> Self {
        self.process_global = true;
        self
    }

    #[cfg(debug_assertions)]
    pub fn with_prebirth_admission_pause(self) -> Self {
        self.prebirth_admission_pause.store(true, Ordering::SeqCst);
        self
    }

    #[cfg(debug_assertions)]
    pub fn release_prebirth_admission_pause(&self) {
        self.prebirth_admission_pause.store(false, Ordering::SeqCst);
    }

    #[cfg(debug_assertions)]
    pub fn exact_wait_count(&self) -> usize {
        self.exact_waits.load(Ordering::SeqCst)
    }

    #[cfg(debug_assertions)]
    fn note_exact_wait(&self) {
        self.exact_waits.fetch_add(1, Ordering::SeqCst);
    }

    #[cfg(debug_assertions)]
    pub fn with_post_wait_reader_delay(self, delay: std::time::Duration) -> Self {
        self.post_wait_reader_delay_millis.store(
            delay.as_millis().min(u128::from(u64::MAX)) as u64,
            Ordering::SeqCst,
        );
        self
    }

    #[cfg(debug_assertions)]
    pub fn with_cleanup_confirmation_timeout(self, timeout: std::time::Duration) -> Self {
        self.cleanup_confirmation_timeout_millis.store(
            timeout.as_millis().min(u128::from(u64::MAX)) as u64,
            Ordering::SeqCst,
        );
        self
    }

    #[cfg(debug_assertions)]
    fn sleep_post_wait_reader_delay(&self) {
        let delay = self.post_wait_reader_delay_millis.load(Ordering::SeqCst);
        if delay > 0 {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
    }

    #[cfg(debug_assertions)]
    fn cleanup_confirmation_timeout(&self) -> std::time::Duration {
        std::time::Duration::from_millis(
            self.cleanup_confirmation_timeout_millis
                .load(Ordering::SeqCst),
        )
    }

    #[cfg(not(debug_assertions))]
    fn cleanup_confirmation_timeout(&self) -> std::time::Duration {
        EXTRACTOR_TERMINAL_ATTEMPT_TIMEOUT
    }
}

/// Fence future default extractor births and terminate current-generation work.
pub fn begin_node_extractor_shutdown() {
    EXTRACTOR_PROCESS_SHUTDOWN.store(true, Ordering::SeqCst);
    terminate_registered_extractor_groups();
}

/// Publish a fresh extractor generation and terminate children from the old one.
pub fn advance_node_extractor_generation() -> u64 {
    let lifecycle = node_extractor_lifecycle();
    let generation = match lifecycle.state.lock() {
        Ok(mut state)
            if matches!(state.gate, NodeExtractorGateState::Open)
                && EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) == state.generation =>
        {
            match state.generation.checked_add(1) {
                Some(generation) => {
                    state.generation = generation;
                    EXTRACTOR_PROCESS_GENERATION.store(generation, Ordering::SeqCst);
                    lifecycle.changed.notify_all();
                    generation
                }
                None => {
                    EXTRACTOR_PROCESS_SHUTDOWN.store(true, Ordering::SeqCst);
                    state.generation
                }
            }
        }
        Ok(state) => {
            EXTRACTOR_PROCESS_SHUTDOWN.store(true, Ordering::SeqCst);
            state.generation
        }
        Err(_) => {
            EXTRACTOR_PROCESS_SHUTDOWN.store(true, Ordering::SeqCst);
            EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst)
        }
    };
    terminate_registered_extractor_groups();
    generation
}

/// Open births after the caller has installed the fresh generation.
pub fn enable_node_extractor_generation() {
    let lifecycle = node_extractor_lifecycle();
    match lifecycle.state.lock() {
        Ok(state)
            if matches!(state.gate, NodeExtractorGateState::Open)
                && EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) == state.generation =>
        {
            EXTRACTOR_PROCESS_SHUTDOWN.store(false, Ordering::SeqCst);
            lifecycle.changed.notify_all();
        }
        Ok(_) | Err(_) => {
            EXTRACTOR_PROCESS_SHUTDOWN.store(true, Ordering::SeqCst);
        }
    }
}

#[cfg(unix)]
fn terminate_registered_extractor_groups() {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    const SIGKILL: i32 = 9;
    if let Ok(rows) = registered_extractors().lock() {
        for pid in rows.keys() {
            unsafe {
                let _ = kill(-(*pid as i32), SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
fn terminate_registered_extractor_groups() {
    if let Ok(rows) = registered_extractors().lock() {
        for (_, job_handle) in rows.values() {
            unsafe {
                let _ = TerminateJobObject(*job_handle as WinHandle, 1);
            }
        }
    }
}

#[cfg(not(any(unix, windows)))]
fn terminate_registered_extractor_groups() {}

#[derive(Clone)]
struct ExtractorLimits {
    max_paths: usize,
    max_file_bytes: u64,
    max_argv_bytes: usize,
    max_stdout_bytes: u64,
    max_stderr_bytes: u64,
    max_extracted_bytes: usize,
    timeout: std::time::Duration,
    max_concurrency: usize,
}

impl Default for ExtractorLimits {
    fn default() -> Self {
        Self {
            max_paths: EXTRACTOR_MAX_PATHS,
            max_file_bytes: EXTRACTOR_MAX_FILE_BYTES,
            max_argv_bytes: EXTRACTOR_MAX_ARGV_BYTES,
            max_stdout_bytes: EXTRACTOR_MAX_STDOUT_BYTES,
            max_stderr_bytes: EXTRACTOR_MAX_STDERR_BYTES,
            max_extracted_bytes: EXTRACTOR_MAX_EXTRACTED_BYTES,
            timeout: EXTRACTOR_TIMEOUT,
            max_concurrency: EXTRACTOR_MAX_CONCURRENCY,
        }
    }
}

struct ExtractorLaunchConfig {
    vault_root: PathBuf,
    node_binary: PathBuf,
    expected_node_binary: PathBuf,
    helper: PathBuf,
    expected_helper: PathBuf,
    limits: ExtractorLimits,
}

struct ExtractorRegistration {
    pid: u32,
    control: ExtractorRunControl,
}

impl ExtractorRegistration {
    fn new(
        pid: u32,
        control: &ExtractorRunControl,
        _process_boundary: &ExtractorProcessBoundary,
    ) -> Result<Self, String> {
        use std::collections::hash_map::Entry;

        let mut registry = registered_extractors()
            .lock()
            .map_err(|_| "extractor child registry unavailable".to_string())?;
        #[cfg(windows)]
        let registry_value = (
            control.expected_generation,
            _process_boundary.raw_job() as usize,
        );
        #[cfg(not(windows))]
        let registry_value = control.expected_generation;
        match registry.entry(pid) {
            Entry::Vacant(entry) => {
                entry.insert(registry_value);
            }
            Entry::Occupied(_) => {
                return Err("extractor child PID was already registered".to_string());
            }
        }
        control.registered_pid.store(pid, Ordering::SeqCst);
        control.registered.store(true, Ordering::SeqCst);
        Ok(Self {
            pid,
            control: control.clone(),
        })
    }
}

impl Drop for ExtractorRegistration {
    fn drop(&mut self) {
        if let Ok(mut registry) = registered_extractors().lock() {
            registry.remove(&self.pid);
        }
        self.control.registered_pid.store(0, Ordering::SeqCst);
    }
}

struct ConcurrencyGuard;

impl Drop for ConcurrencyGuard {
    fn drop(&mut self) {
        ACTIVE_EXTRACTORS.fetch_sub(1, Ordering::SeqCst);
    }
}

fn extractor_prebirth_check(control: &ExtractorRunControl) -> Result<(), String> {
    if control.mandatory_floor_blocked {
        return Err("node extractor blocked by mandatory floor".to_string());
    }
    if control.cancelled.load(Ordering::SeqCst) {
        return Err("node extractor cancelled before birth".to_string());
    }
    if control.shutdown.load(Ordering::SeqCst) {
        return Err("node extractor unavailable during parent shutdown".to_string());
    }
    if control.current_generation.load(Ordering::SeqCst) != control.expected_generation {
        return Err("node extractor generation lost before birth".to_string());
    }
    if control.process_global
        && (EXTRACTOR_PROCESS_SHUTDOWN.load(Ordering::SeqCst)
            || EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) != control.expected_generation)
    {
        return Err("node extractor process generation unavailable before birth".to_string());
    }
    if control
        .prebirth_deadline
        .is_some_and(|deadline| std::time::Instant::now() >= deadline)
    {
        return Err("node extractor timed out before birth".to_string());
    }
    Ok(())
}

fn production_extractor_config() -> Result<ExtractorLaunchConfig, String> {
    let vault_root = get_orion_home_from_env();
    let node_binary = PathBuf::from(crate::sidecar::resolve_node_binary()?);
    let helper = resolve_extract_helper_path()?;
    Ok(ExtractorLaunchConfig {
        vault_root,
        expected_node_binary: node_binary.clone(),
        node_binary,
        expected_helper: helper.clone(),
        helper,
        limits: ExtractorLimits::default(),
    })
}

#[cfg(debug_assertions)]
#[derive(Clone)]
pub struct ExtractorTestConfig {
    pub vault_root: PathBuf,
    pub node_binary: PathBuf,
    pub expected_node_binary: PathBuf,
    pub helper: PathBuf,
    pub expected_helper: PathBuf,
    pub max_file_bytes: u64,
    pub max_argv_bytes: usize,
    pub max_stdout_bytes: u64,
    pub max_stderr_bytes: u64,
    pub max_extracted_bytes: usize,
    pub timeout: std::time::Duration,
    pub max_concurrency: usize,
}

#[cfg(debug_assertions)]
impl ExtractorTestConfig {
    pub fn new(vault_root: PathBuf, helper: PathBuf) -> Result<Self, String> {
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        let node_binary = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("node")
            .join("bin")
            .join(node_name)
            .canonicalize()
            .map_err(|error| {
                format!("canonical bundled Node unavailable for extractor evidence: {error}")
            })?;
        Ok(Self {
            vault_root,
            expected_node_binary: node_binary.clone(),
            node_binary,
            expected_helper: helper.clone(),
            helper,
            max_file_bytes: 1024 * 1024,
            max_argv_bytes: 16 * 1024,
            max_stdout_bytes: 64 * 1024,
            max_stderr_bytes: 64 * 1024,
            max_extracted_bytes: 32 * 1024,
            timeout: std::time::Duration::from_secs(2),
            max_concurrency: EXTRACTOR_MAX_CONCURRENCY,
        })
    }

    fn into_launch_config(self) -> ExtractorLaunchConfig {
        ExtractorLaunchConfig {
            vault_root: self.vault_root,
            node_binary: self.node_binary,
            expected_node_binary: self.expected_node_binary,
            helper: self.helper,
            expected_helper: self.expected_helper,
            limits: ExtractorLimits {
                max_paths: EXTRACTOR_MAX_PATHS,
                max_file_bytes: self.max_file_bytes,
                max_argv_bytes: self.max_argv_bytes,
                max_stdout_bytes: self.max_stdout_bytes,
                max_stderr_bytes: self.max_stderr_bytes,
                max_extracted_bytes: self.max_extracted_bytes,
                timeout: self.timeout,
                max_concurrency: self.max_concurrency,
            },
        }
    }
}

#[cfg(debug_assertions)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExtractorLifecycleSnapshot {
    pub active: usize,
    pub registered: usize,
    pub admitted: usize,
    pub births: usize,
    pub process_tree_terminations: usize,
    pub generation: u64,
    pub fenced: bool,
    pub drain_attempts_started: usize,
}

#[cfg(debug_assertions)]
pub fn extractor_lifecycle_snapshot() -> ExtractorLifecycleSnapshot {
    let lifecycle = node_extractor_lifecycle();
    let state = lifecycle
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ExtractorLifecycleSnapshot {
        active: ACTIVE_EXTRACTORS.load(Ordering::SeqCst),
        registered: registered_extractors()
            .lock()
            .map(|rows| rows.len())
            .unwrap_or(usize::MAX),
        admitted: state
            .runs
            .values()
            .filter(|record| record.phase == ProcessGlobalRunPhase::Admitted)
            .count(),
        births: EXTRACTOR_BIRTHS.load(Ordering::SeqCst),
        process_tree_terminations: EXTRACTOR_TREE_TERMINATIONS.load(Ordering::SeqCst),
        generation: state.generation,
        fenced: !matches!(state.gate, NodeExtractorGateState::Open),
        drain_attempts_started: state.drain_attempts_started,
    }
}

enum ExtractorTerminalTrigger {
    NaturalExit,
    Forced(String),
}

struct ExtractorTerminalCompletion {
    status: Result<std::process::ExitStatus, String>,
    stdout: Result<Vec<u8>, String>,
    stderr: Result<Vec<u8>, String>,
    terminal_reason: Option<String>,
}

fn hold_unconfirmed_forever() -> ! {
    loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
    }
}

struct ManagedExtractorTerminalizer {
    child: std::process::Child,
    process_boundary: ExtractorProcessBoundary,
    registration: Option<ExtractorRegistration>,
    process_global_guard: ProcessGlobalAdmissionGuard,
    concurrency_guard: Option<ConcurrencyGuard>,
    stdout_reader: Option<std::thread::JoinHandle<std::io::Result<Vec<u8>>>>,
    stderr_reader: Option<std::thread::JoinHandle<std::io::Result<Vec<u8>>>>,
    control: ExtractorRunControl,
    trigger: ExtractorTerminalTrigger,
}

impl ManagedExtractorTerminalizer {
    fn request_terminal_cleanup(&mut self) {
        let _ = self.process_boundary.request_group_termination();
        if matches!(self.trigger, ExtractorTerminalTrigger::Forced(_)) {
            let _ = self.child.kill();
        }
    }

    fn send_when_confirmed(
        mut self,
        sender: std::sync::mpsc::SyncSender<ExtractorTerminalCompletion>,
    ) {
        self.request_terminal_cleanup();
        drop(self.registration.take());

        #[cfg(debug_assertions)]
        self.control.note_exact_wait();
        let status = match self.child.wait() {
            Ok(status) => status,
            Err(_) => hold_unconfirmed_forever(),
        };
        self.process_boundary.disarm_signal_authority();
        loop {
            let boundary_deadline = std::time::Instant::now() + EXTRACTOR_TERMINAL_ATTEMPT_TIMEOUT;
            if self
                .process_boundary
                .wait_for_boundary_absence(boundary_deadline)
                .is_err()
            {
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            }
            #[cfg(debug_assertions)]
            self.control.sleep_post_wait_reader_delay();
            let reader_deadline = std::time::Instant::now() + EXTRACTOR_TERMINAL_ATTEMPT_TIMEOUT;
            while (self
                .stdout_reader
                .as_ref()
                .is_some_and(|reader| !reader.is_finished())
                || self
                    .stderr_reader
                    .as_ref()
                    .is_some_and(|reader| !reader.is_finished()))
                && std::time::Instant::now() < reader_deadline
            {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            if self
                .stdout_reader
                .as_ref()
                .is_some_and(|reader| !reader.is_finished())
                || self
                    .stderr_reader
                    .as_ref()
                    .is_some_and(|reader| !reader.is_finished())
            {
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            }
            break;
        }
        let stdout = match self.stdout_reader.take() {
            Some(reader) => match reader.join() {
                Ok(Ok(bytes)) => Ok(bytes),
                _ => hold_unconfirmed_forever(),
            },
            None => Ok(Vec::new()),
        };
        let stderr = match self.stderr_reader.take() {
            Some(reader) => match reader.join() {
                Ok(Ok(bytes)) => Ok(bytes),
                _ => hold_unconfirmed_forever(),
            },
            None => Ok(Vec::new()),
        };
        EXTRACTOR_TREE_TERMINATIONS.fetch_add(1, Ordering::SeqCst);
        let terminal_reason = match &self.trigger {
            ExtractorTerminalTrigger::NaturalExit => None,
            ExtractorTerminalTrigger::Forced(reason) => Some(reason.clone()),
        };
        self.process_global_guard.retire_after_terminal_proof();
        drop(self.concurrency_guard.take());
        let _ = sender.send(ExtractorTerminalCompletion {
            status: Ok(status),
            stdout,
            stderr,
            terminal_reason,
        });
    }

    fn complete_with_bounded_wait(
        self,
        timeout: std::time::Duration,
    ) -> Result<ExtractorTerminalCompletion, String> {
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            self.send_when_confirmed(sender);
        });
        receiver
            .recv_timeout(timeout)
            .map_err(|_| "node extractor cleanup remained unconfirmed after deadline".to_string())
    }
}

fn complete_spawned_extractor_cleanup(
    child: std::process::Child,
    process_boundary: ExtractorProcessBoundary,
    registration: Option<ExtractorRegistration>,
    process_global_guard: ProcessGlobalAdmissionGuard,
    concurrency_guard: Option<ConcurrencyGuard>,
    stdout_reader: Option<std::thread::JoinHandle<std::io::Result<Vec<u8>>>>,
    stderr_reader: Option<std::thread::JoinHandle<std::io::Result<Vec<u8>>>>,
    control: &ExtractorRunControl,
    reason: String,
) -> Result<ExtractorTerminalCompletion, String> {
    ManagedExtractorTerminalizer {
        child,
        process_boundary,
        registration,
        process_global_guard,
        concurrency_guard,
        stdout_reader,
        stderr_reader,
        control: control.clone(),
        trigger: ExtractorTerminalTrigger::Forced(reason),
    }
    .complete_with_bounded_wait(control.cleanup_confirmation_timeout())
}

/// Spawn the bundled Node + extraction helper as a SUBPROCESS over `paths`,
/// returning the parsed stdout-contract entries (VAL-006a/AD5).
///
/// Batched: passes every path in one argv invocation to amortize node cold-start
/// over the bulk migration. Captures stdout, parses the JSON array. Per-file
/// failures are carried in each entry's `error` field (exit code stays 0) — the
/// caller decides skip-vs-use. A non-zero exit (usage/IO catastrophe) or a JSON
/// parse failure returns `Err`, which the caller treats as fail-soft.
///
/// Environment-dependent (needs the bundled Node + sidecar `node_modules`); the
/// pure cache/routing logic is tested separately without a live spawn.
pub fn spawn_node_extractor(paths: &[&str]) -> Result<Vec<ExtractEntry>, String> {
    let control = ExtractorRunControl::from_process_global();
    spawn_node_extractor_with_control(paths, &control)
}

pub fn spawn_node_extractor_with_control(
    paths: &[&str],
    control: &ExtractorRunControl,
) -> Result<Vec<ExtractEntry>, String> {
    let config = production_extractor_config()?;
    spawn_node_extractor_managed(paths, control, config)
}

#[cfg(debug_assertions)]
pub fn spawn_node_extractor_for_test(
    paths: &[&str],
    control: &ExtractorRunControl,
    config: ExtractorTestConfig,
) -> Result<Vec<ExtractEntry>, String> {
    spawn_node_extractor_managed(paths, control, config.into_launch_config())
}

#[cfg(debug_assertions)]
pub fn spawn_node_extractor_process_global_for_test(
    paths: &[&str],
    config: ExtractorTestConfig,
) -> Result<Vec<ExtractEntry>, String> {
    let control = ExtractorRunControl::from_process_global();
    spawn_node_extractor_managed(paths, &control, config.into_launch_config())
}

#[cfg(debug_assertions)]
pub fn spawn_node_extractor_process_global_with_control_for_test(
    paths: &[&str],
    control: &ExtractorRunControl,
    config: ExtractorTestConfig,
) -> Result<Vec<ExtractEntry>, String> {
    spawn_node_extractor_managed(paths, control, config.into_launch_config())
}

fn spawn_node_extractor_managed(
    paths: &[&str],
    control: &ExtractorRunControl,
    config: ExtractorLaunchConfig,
) -> Result<Vec<ExtractEntry>, String> {
    if paths.is_empty() {
        return Err("node extractor requires at least one input".to_string());
    }
    extractor_prebirth_check(control)?;
    let limits = config.limits.clone();

    if paths.len() > limits.max_paths {
        return Err(format!(
            "node extractor path count exceeds {}",
            limits.max_paths
        ));
    }
    let prior = ACTIVE_EXTRACTORS.fetch_add(1, Ordering::SeqCst);
    if prior >= limits.max_concurrency {
        ACTIVE_EXTRACTORS.fetch_sub(1, Ordering::SeqCst);
        return Err("node extractor concurrency limit reached".to_string());
    }
    let concurrency_guard = ConcurrencyGuard;

    let vault_root = config
        .vault_root
        .canonicalize()
        .map_err(|e| format!("canonicalize active vault root: {e}"))?;
    let mut canonical_paths = Vec::with_capacity(paths.len());
    let mut argv_bytes = 0usize;
    for path in paths {
        argv_bytes = argv_bytes
            .checked_add(path.as_bytes().len())
            .ok_or_else(|| "node extractor argv length overflow".to_string())?;
        if argv_bytes > limits.max_argv_bytes {
            return Err(format!(
                "node extractor argv exceeds {} bytes",
                limits.max_argv_bytes
            ));
        }
        let input = Path::new(path);
        let symlink_meta = std::fs::symlink_metadata(input)
            .map_err(|e| format!("inspect extractor input {path}: {e}"))?;
        if symlink_meta.file_type().is_symlink() || !symlink_meta.is_file() {
            return Err(format!(
                "extractor input is not a regular non-symlink file: {path}"
            ));
        }
        if symlink_meta.len() > limits.max_file_bytes {
            return Err(format!(
                "extractor input exceeds {} bytes: {path}",
                limits.max_file_bytes
            ));
        }
        let canonical = input
            .canonicalize()
            .map_err(|e| format!("canonicalize extractor input {path}: {e}"))?;
        if !canonical.starts_with(&vault_root) {
            return Err(format!("extractor input escapes active vault: {path}"));
        }
        canonical_paths.push(canonical);
    }

    let node_bin = config
        .node_binary
        .canonicalize()
        .map_err(|e| format!("canonicalize Node binary: {e}"))?;
    let expected_node_bin = config
        .expected_node_binary
        .canonicalize()
        .map_err(|e| format!("canonicalize expected Node binary: {e}"))?;
    if node_bin != expected_node_bin {
        return Err("substituted Node binary rejected before birth".to_string());
    }
    let helper = config
        .helper
        .canonicalize()
        .map_err(|e| format!("canonicalize extraction helper: {e}"))?;
    let expected_helper = config
        .expected_helper
        .canonicalize()
        .map_err(|e| format!("canonicalize expected extraction helper: {e}"))?;
    if helper != expected_helper {
        return Err("substituted extraction helper rejected before birth".to_string());
    }
    for (label, path) in [("Node binary", &node_bin), ("extraction helper", &helper)] {
        let metadata = std::fs::symlink_metadata(path)
            .map_err(|e| format!("inspect canonical {label}: {e}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(format!("canonical {label} is not a regular file"));
        }
    }

    let process_global_admission = if control.process_global {
        Some(admit_process_global_run()?)
    } else {
        None
    };
    let process_global_guard = ProcessGlobalAdmissionGuard::new(process_global_admission);

    #[cfg(debug_assertions)]
    while control.process_global && control.prebirth_admission_pause.load(Ordering::SeqCst) {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    process_global_guard.confirm_birth()?;

    let mut command = std::process::Command::new(&node_bin);
    command
        .arg(&helper)
        .args(&canonical_paths)
        .env_clear()
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_SUSPENDED: u32 = 0x0000_0004;
        command.creation_flags(CREATE_SUSPENDED);
    }
    let process_boundary = ExtractorProcessBoundary::new()?;
    extractor_prebirth_check(control)?;
    process_global_guard.arm_retention();
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            process_global_guard.cancel_before_terminal_proof();
            return Err(format!("spawn managed node extractor: {error}"));
        }
    };
    EXTRACTOR_BIRTHS.fetch_add(1, Ordering::SeqCst);
    if let Err(error) = process_boundary.assign(&child) {
        let completion = complete_spawned_extractor_cleanup(
            child,
            process_boundary,
            None,
            process_global_guard,
            Some(concurrency_guard),
            None,
            None,
            control,
            error.clone(),
        )?;
        return Err(completion.terminal_reason.unwrap_or(error));
    }
    if let Err(error) = process_global_guard.mark_born() {
        let completion = complete_spawned_extractor_cleanup(
            child,
            process_boundary,
            None,
            process_global_guard,
            Some(concurrency_guard),
            None,
            None,
            control,
            error.clone(),
        )?;
        return Err(completion.terminal_reason.unwrap_or(error));
    }
    let registration = match ExtractorRegistration::new(child.id(), control, &process_boundary) {
        Ok(registration) => registration,
        Err(error) => {
            let completion = complete_spawned_extractor_cleanup(
                child,
                process_boundary,
                None,
                process_global_guard,
                Some(concurrency_guard),
                None,
                None,
                control,
                error.clone(),
            )?;
            return Err(completion.terminal_reason.unwrap_or(error));
        }
    };
    if let Err(error) = extractor_prebirth_check(control) {
        let completion = complete_spawned_extractor_cleanup(
            child,
            process_boundary,
            Some(registration),
            process_global_guard,
            Some(concurrency_guard),
            None,
            None,
            control,
            error.clone(),
        )?;
        return Err(completion.terminal_reason.unwrap_or(error));
    }
    if let Err(error) = process_boundary.resume(&child) {
        let completion = complete_spawned_extractor_cleanup(
            child,
            process_boundary,
            Some(registration),
            process_global_guard,
            Some(concurrency_guard),
            None,
            None,
            control,
            error.clone(),
        )?;
        return Err(completion.terminal_reason.unwrap_or(error));
    }

    let max_stdout_bytes = limits.max_stdout_bytes;
    let max_stderr_bytes = limits.max_stderr_bytes;
    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            let reason = "extractor stdout unavailable".to_string();
            let completion = complete_spawned_extractor_cleanup(
                child,
                process_boundary,
                Some(registration),
                process_global_guard,
                Some(concurrency_guard),
                None,
                None,
                control,
                reason.clone(),
            )?;
            return Err(completion.terminal_reason.unwrap_or(reason));
        }
    };
    let stderr = match child.stderr.take() {
        Some(stderr) => stderr,
        None => {
            let reason = "extractor stderr unavailable".to_string();
            let completion = complete_spawned_extractor_cleanup(
                child,
                process_boundary,
                Some(registration),
                process_global_guard,
                Some(concurrency_guard),
                Some(std::thread::spawn(move || {
                    use std::io::Read as _;
                    let mut bytes = Vec::new();
                    stdout
                        .take(max_stdout_bytes + 1)
                        .read_to_end(&mut bytes)
                        .map(|_| bytes)
                })),
                None,
                control,
                reason.clone(),
            )?;
            return Err(completion.terminal_reason.unwrap_or(reason));
        }
    };
    let stdout_reader = std::thread::spawn(move || {
        use std::io::Read as _;
        let mut bytes = Vec::new();
        stdout
            .take(max_stdout_bytes + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let stderr_reader = std::thread::spawn(move || {
        use std::io::Read as _;
        let mut bytes = Vec::new();
        stderr
            .take(max_stderr_bytes + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });

    let deadline = std::time::Instant::now() + limits.timeout;
    let terminal_trigger = loop {
        let terminal_reason = if control.cancelled.load(Ordering::SeqCst) {
            Some(ExtractorTerminalTrigger::Forced(
                "node extractor cancelled after birth".to_string(),
            ))
        } else if control.shutdown.load(Ordering::SeqCst) {
            Some(ExtractorTerminalTrigger::Forced(
                "node extractor terminated for parent shutdown".to_string(),
            ))
        } else if control.current_generation.load(Ordering::SeqCst) != control.expected_generation {
            Some(ExtractorTerminalTrigger::Forced(
                "node extractor terminated after generation loss".to_string(),
            ))
        } else if control.process_global && EXTRACTOR_PROCESS_SHUTDOWN.load(Ordering::SeqCst) {
            Some(ExtractorTerminalTrigger::Forced(
                "node extractor terminated for process shutdown".to_string(),
            ))
        } else if control.process_global
            && EXTRACTOR_PROCESS_GENERATION.load(Ordering::SeqCst) != control.expected_generation
        {
            Some(ExtractorTerminalTrigger::Forced(
                "node extractor terminated after process generation loss".to_string(),
            ))
        } else if std::time::Instant::now() >= deadline {
            Some(ExtractorTerminalTrigger::Forced(
                "node extractor timed out".to_string(),
            ))
        } else {
            None
        };
        if let Some(reason) = terminal_reason {
            break reason;
        }
        match process_boundary.observe_child_exit_nonreaping(&child) {
            Ok(true) => break ExtractorTerminalTrigger::NaturalExit,
            Ok(false) => {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(error) => break ExtractorTerminalTrigger::Forced(error),
        }
    };
    let completion = ManagedExtractorTerminalizer {
        child,
        process_boundary,
        registration: Some(registration),
        process_global_guard,
        concurrency_guard: Some(concurrency_guard),
        stdout_reader: Some(stdout_reader),
        stderr_reader: Some(stderr_reader),
        control: control.clone(),
        trigger: terminal_trigger,
    }
    .complete_with_bounded_wait(control.cleanup_confirmation_timeout())?;
    let stdout = completion.stdout?;
    let stderr = completion.stderr?;
    let status = completion.status?;
    if let Some(reason) = completion.terminal_reason {
        return Err(reason);
    }
    if stdout.len() as u64 > limits.max_stdout_bytes {
        return Err("node extractor stdout exceeded its bounded pipe contract".to_string());
    }
    if stderr.len() as u64 > limits.max_stderr_bytes {
        return Err("node extractor output exceeded its bounded pipe contract".to_string());
    }

    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr);
        return Err(format!("node extractor exited with {}: {}", status, stderr));
    }

    let stdout = std::str::from_utf8(&stdout)
        .map_err(|_| "extractor stdout was not UTF-8 JSON".to_string())?;
    let entries = serde_json::from_str::<Vec<ExtractEntry>>(stdout.trim())
        .map_err(|e| format!("parse extractor stdout: {e}"))?;
    if entries.iter().any(|entry| {
        entry
            .text
            .as_ref()
            .is_some_and(|text| text.len() > limits.max_extracted_bytes)
    }) {
        return Err("node extractor extracted output exceeded its bound".to_string());
    }
    Ok(entries)
}

/// The single FILE-SELECTION predicate for the body-index + wikilink-reconcile
/// walks (VAL-005). Returns `true` for prose / text bodies that should be read,
/// chunked, and indexed (or scanned for `[[wikilinks]]`).
///
/// Replaces the old 3-file literal allowlist (`["index.md","CLAUDE.md",
/// "notes.md"]`) so a non-allowlisted body anywhere in a nested bundle subtree
/// (e.g. `Resources/Foo/sub/paper.md`) is now picked up. The extension match is
/// case-insensitive (cross-platform).
///
/// EXCLUSIONS (both preserve established invariants — see the call sites):
/// - **Media and documents** (image / video / pdf / html): `is_text_bearing`
///   returns `false` so the body walk does not double-handle them as text.
///   `index_file` dispatches them by extension (PDF/HTML to
///   `index_extracted_file`, image/video to `index_media_file`).
/// - **`_meta.yaml`** (VAL-1G): the structural PARA manifest has a dedicated
///   parse path (`extract_entity_id_from_dir`). Indexing it would re-introduce
///   the "YAML manifest keys indexed as prose" bug, so it is excluded BY NAME
///   even though `.yaml` is otherwise a text-bearing extension.
pub fn is_text_bearing(path: &Path) -> bool {
    // VAL-1G: never treat the structural manifest as a prose body.
    let file_name = path.file_name().and_then(|n| n.to_str());
    if file_name
        .map(|n| n.eq_ignore_ascii_case("_meta.yaml"))
        .unwrap_or(false)
    {
        return false;
    }
    // Vault Index Maintenance log.md files are deterministic chronology, not
    // semantic project context. Keep managed index.md body indexing, but skip
    // log.md by default until an explicit log-search policy is approved.
    if file_name
        .map(|n| n.eq_ignore_ascii_case("log.md"))
        .unwrap_or(false)
    {
        return false;
    }
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => matches!(
            ext.to_ascii_lowercase().as_str(),
            "md" | "markdown" | "txt" | "text" | "json" | "yaml" | "yml"
        ),
        None => false,
    }
}

/// Recursively collect every indexable FILE under `entity_dir` (VAL-005).
///
/// Walks nested subfolders, skipping any directory whose name is in
/// [`STRUCTURAL_SKIP_DIRS`] (e.g. `session-logs`) and any hidden/dotfile entry
/// (`.git`, `.orion`, dot-prefixed files). Returns every file that is either
/// [`is_text_bearing`] (prose/text) OR [`detect_media_kind`]-classified media,
/// so the caller can hand each to `index_file` (which routes text vs media by
/// extension). Cross-platform — pure `Path`/`PathBuf`, lowercased extensions, no
/// string-split path logic.
fn collect_indexable_files(entity_dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    collect_indexable_files_into(entity_dir, &mut out);
    out
}

fn collect_indexable_files_into(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return, // unreadable dir → skip (non-fatal)
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(n) => n,
            None => continue,
        };
        // Skip hidden / dotfiles + dotdirs (.git, .orion, ...) — never intended.
        if name.starts_with('.') {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if file_type.is_dir() {
            // Skip structural subdirs (session-logs, ...) so the walk never
            // descends into daily-log / binary noise (VAL-005 req #4).
            if STRUCTURAL_SKIP_DIRS.contains(&name) {
                continue;
            }
            collect_indexable_files_into(&path, out);
        } else if file_type.is_file() {
            // Index text bodies, extractable docs (PDF/HTML — VAL-006b), AND
            // media (image/video). `index_file` routes each by extension.
            if is_text_bearing(&path)
                || detect_doc_kind(&path).is_some()
                || detect_media_kind(&path).is_some()
            {
                out.push(path);
            }
        }
    }
}

/// True when the derived searchable rows for `path` still exist.
///
/// `memory_files` is only delta metadata. A matching source hash is not enough
/// to skip indexing after a derived-table wipe; the path must also have real
/// chunks and FTS rows that retrieval can use. Full vector indexing also
/// requires vector rows so an FTS-only fallback can be upgraded later.
fn has_derived_index_rows(
    conn: &Connection,
    path: &str,
    require_vec: bool,
) -> Result<bool, String> {
    let chunk_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE path = ?1",
            [path],
            |row| row.get(0),
        )
        .map_err(|e| format!("count memory_chunks for {}: {}", path, e))?;
    if chunk_count <= 0 {
        return Ok(false);
    }

    let fts_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_fts WHERE path = ?1",
            [path],
            |row| row.get(0),
        )
        .map_err(|e| format!("count memory_fts for {}: {}", path, e))?;
    if fts_count <= 0 {
        return Ok(false);
    }

    if !require_vec {
        return Ok(true);
    }

    let vec_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_vec WHERE id IN \
             (SELECT id FROM memory_chunks WHERE path = ?1)",
            [path],
            |row| row.get(0),
        )
        .map_err(|e| format!("count memory_vec for {}: {}", path, e))?;

    Ok(vec_count >= chunk_count)
}

/// Decision returned by [`reconcile_decision`] for a single indexed path.
///
/// Deliberately a two-state enum (no third "error" arm) so the GC caller has
/// exactly one branch that triggers a delete — making the footgun structurally
/// impossible to hit by accident.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReconcileDecision {
    /// The source file is positively absent — its index rows are safe to purge.
    Delete,
    /// The source file still exists (or its state is ambiguous, e.g. a
    /// permission/IO error from the probe) — KEEP its index rows.
    Skip,
}

/// Pure deletion-decision for the existence-based GC reconcile (VAL-0B / premortem T2).
///
/// Input is the result of probing a single path with
/// [`std::fs::symlink_metadata`]. The ONLY signals that yield
/// [`ReconcileDecision::Delete`] are:
/// 1. `Err(NotFound)` — the path is definitively gone, OR
/// 2. `Ok(meta)` where `!meta.is_file()` — the path resolved UNAMBIGUOUSLY but
///    is no longer a regular file (e.g. it became a directory), so its
///    file-keyed index rows are stale.
///
/// EVERY OTHER outcome is [`ReconcileDecision::Skip`]:
/// - `Ok(meta)` where `meta.is_file()` → the live file is still indexed (KEEP).
/// - `Err(_)` for any non-`NotFound` reason (permission denied, transient IO,
///   interrupted) → ambiguous, so we NEVER delete-on-error.
///
/// This decision is derived SOLELY from a per-path filesystem probe. It is NEVER
/// derived from a "seen during the forward walk" set — that would purge every
/// live-but-intentionally-unindexed file (structural dirs, allowlisted files,
/// anything below the walk's depth). Keeping this a pure function lets the
/// guarantee be unit-tested exhaustively.
pub fn reconcile_decision(probe: &std::io::Result<std::fs::Metadata>) -> ReconcileDecision {
    match probe {
        // Resolved unambiguously, but no longer a regular file → stale.
        Ok(meta) if !meta.is_file() => ReconcileDecision::Delete,
        // Resolved as a live regular file → keep.
        Ok(_) => ReconcileDecision::Skip,
        // Definitively gone → safe to drop.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => ReconcileDecision::Delete,
        // Any other error (permission/IO/transient) → ambiguous, never delete-on-error.
        Err(_) => ReconcileDecision::Skip,
    }
}

/// Result of indexing a single file.
pub struct IndexResult {
    /// Number of chunks created.
    pub chunks_created: usize,
    /// Number of chunks deleted (stale cleanup).
    pub chunks_deleted: usize,
    /// Whether the file was skipped (unchanged content).
    pub skipped: bool,
}

/// Result of batch-indexing all PARA files.
pub struct IndexBatchResult {
    /// Number of files successfully indexed.
    pub files_indexed: usize,
    /// Number of files skipped (unchanged).
    pub files_skipped: usize,
    /// Total chunks created across all files.
    pub total_chunks: usize,
    /// Errors encountered (file path + message).
    pub errors: Vec<String>,
}

/// Indexes PARA files into the memory tables.
///
/// Uses content hashing for delta detection: files whose SHA-256 hash
/// matches the stored hash in `memory_files` are skipped.
///
/// ### Routing
///
/// Text files go through `EmbeddingService` (fastembed). PDF and HTML files go
/// through `index_extracted_file` (Node extractor, then fastembed). Image and
/// video files reach `index_media_file`, which skips them with a warning:
/// `multimodal_provider` is always `None` because [`MemoryIndexer::new`] sets it
/// to `None` and [`MemoryIndexer::with_multimodal_provider`] is a no-op
/// (`GeminiMultimodalProvider` is a typed-unavailable shim).
pub struct MemoryIndexer {
    db: Arc<Mutex<Connection>>,
    embeddings: Arc<EmbeddingService>,
    multimodal_provider: Option<Arc<GeminiMultimodalProvider>>,
}

impl MemoryIndexer {
    /// Create a new MemoryIndexer without a multimodal provider.
    ///
    /// The indexer skips image / video files with a warning. PDFs are indexed
    /// through `index_extracted_file` (see the struct-level docs).
    pub fn new(db: Arc<Mutex<Connection>>, embeddings: Arc<EmbeddingService>) -> Self {
        Self {
            db,
            embeddings,
            multimodal_provider: None,
        }
    }

    /// No-op builder kept for source compatibility: it returns `self` unchanged
    /// and never installs the provider, so `multimodal_provider` stays `None`.
    pub fn with_multimodal_provider(self, _provider: Arc<GeminiMultimodalProvider>) -> Self {
        // S55 is explicitly de-authorized. Preserve the source-compatible
        // builder seam for older callers, but never install a remote provider.
        self
    }

    /// Index a single file into `memory_chunks`, `memory_vec`, and `memory_fts`.
    ///
    /// Dispatch order:
    /// - `detect_doc_kind(path)` is `Some(Pdf | Html)` → `index_extracted_file`
    ///    (Node extractor, then fastembed), `embedding_source='fastembed'`.
    /// - otherwise `detect_media_kind(path)`:
    ///   - `None` → text path via [`EmbeddingService`] (fastembed), `embedding_source='fastembed'`.
    ///   - `Some(Image | Video)` → `index_media_file`, which skips the file with a
    ///     warning because no multimodal provider is ever installed.
    ///
    /// All INSERT sites stamp `memory_chunks.embedding_source`.
    pub fn index_file(
        &self,
        path: &str,
        entity_id: Option<&str>,
        entity_type: &str,
        source: &str,
    ) -> Result<IndexResult, String> {
        let path_ref = Path::new(path);
        // VAL-006b: PDF / HTML are EXTRACTED to text first (via the Node helper,
        // cached by content-hash) and then fed through the LOCAL fastembed text
        // pipeline — they NEVER take the cloud-raster media path. This branch is
        // checked BEFORE `detect_media_kind` so `.pdf` no longer reaches
        // `index_media_file`.
        if let Some(doc_kind) = detect_doc_kind(path_ref) {
            return self.index_extracted_file(path, entity_id, entity_type, doc_kind, source);
        }
        match detect_media_kind(path_ref) {
            None => self.index_text_file(path, entity_id, entity_type, source),
            Some(kind) => self.index_media_file(path, entity_id, entity_type, kind, source),
        }
    }

    /// Text indexing path — reads file as UTF-8, chunks, fastembeds each chunk.
    ///
    /// Writes `memory_chunks.embedding_source = 'fastembed'` on every row.
    /// `source` labels the chunk's origin (`"para"` for PARA files, `"memory"` /
    /// `"agent-memory"` for accumulated memory — Phase 3/3e).
    fn index_text_file(
        &self,
        path: &str,
        entity_id: Option<&str>,
        entity_type: &str,
        source: &str,
    ) -> Result<IndexResult, String> {
        // 1. Read file content
        let content = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed to read file {}: {}", path, e))?;

        // 2. Compute content hash
        let content_hash = hash_text(&content);

        // 3. Check delta: does memory_files have this path with same hash?
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let existing_hash: Option<String> = conn
                .query_row(
                    "SELECT hash FROM memory_files WHERE path = ?1",
                    [path],
                    |row| row.get(0),
                )
                .ok();

            if existing_hash.as_deref() == Some(&content_hash)
                && has_derived_index_rows(&conn, path, true)?
            {
                return Ok(IndexResult {
                    chunks_created: 0,
                    chunks_deleted: 0,
                    skipped: true,
                });
            }
        }

        // 4. Chunk the content (VAL-007). Manifests (index.md / CLAUDE.md /
        //    notes.md) are chunked WHOLE-FILE (index.md additionally strips its
        //    `---` frontmatter fence so YAML keys are never indexed as prose —
        //    VAL-1G). Long resource bodies are chunked HEADING-AWARE so search
        //    hits land on the right section. Output shape unchanged.
        let config = ChunkConfig::default();
        let chunks = chunk_for_indexing(path, &content, &config);

        if chunks.is_empty() {
            // File has no indexable content (empty/whitespace)
            return Ok(IndexResult {
                chunks_created: 0,
                chunks_deleted: 0,
                skipped: false,
            });
        }

        // 5. Delete old chunks for this path (stale cleanup)
        let chunks_deleted;
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

            // Get old chunk IDs before deleting
            let old_ids: Vec<String> = {
                let mut stmt = conn
                    .prepare("SELECT id FROM memory_chunks WHERE path = ?1")
                    .map_err(|e| format!("prepare: {}", e))?;
                let rows = stmt
                    .query_map([path], |row| row.get::<_, String>(0))
                    .map_err(|e| format!("query: {}", e))?;
                let collected: Vec<_> = rows.filter_map(|r| r.ok()).collect();
                collected
            };

            chunks_deleted = old_ids.len();

            // Delete from memory_vec and memory_fts for each old chunk
            for old_id in &old_ids {
                conn.execute("DELETE FROM memory_vec WHERE id = ?1", [old_id])
                    .map_err(|e| format!("delete vec: {}", e))?;
            }

            // Delete from FTS -- match on path since FTS content is what we indexed
            conn.execute("DELETE FROM memory_fts WHERE path = ?1", [path])
                .map_err(|e| format!("delete fts: {}", e))?;

            // Delete from memory_chunks
            conn.execute("DELETE FROM memory_chunks WHERE path = ?1", [path])
                .map_err(|e| format!("delete chunks: {}", e))?;
        }

        // 6. For each chunk: embed + insert into all 3 tables
        let mut chunks_created = 0;
        let entity_id_val = entity_id.unwrap_or("");

        for chunk in &chunks {
            // Generate chunk ID: chk_{sha256(path:content_hash)_first12}
            // Include path so identical text in different files gets unique IDs
            let chunk_id = format!(
                "chk_{}",
                &hash_text(&format!("{}:{}", path, chunk.hash))[..12]
            );

            // Generate embedding via fastembed
            let embedding = self
                .embeddings
                .embed_query(&chunk.text)
                .map_err(|e| format!("embed: {}", e))?;

            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

            // Insert into memory_chunks — IMPL-003: stamp embedding_source='fastembed'
            conn.execute(
                "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, start_line, end_line, text, hash, model, embedding_source, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'multilingual-e5-small', ?10, datetime('now'), datetime('now'))",
                rusqlite::params![
                    chunk_id,
                    entity_id_val,
                    entity_type,
                    source,
                    path,
                    chunk.start_line as i64,
                    chunk.end_line as i64,
                    chunk.text,
                    chunk.hash,
                    EMBEDDING_SOURCE_FASTEMBED,
                ],
            )
            .map_err(|e| format!("insert chunk: {}", e))?;

            // Insert into memory_vec (f32 blob)
            let embedding_bytes: Vec<u8> = embedding.iter().flat_map(|f| f.to_le_bytes()).collect();
            conn.execute(
                "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                rusqlite::params![chunk_id, embedding_bytes],
            )
            .map_err(|e| format!("insert vec: {}", e))?;

            // Insert into memory_fts
            conn.execute(
                "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    chunk.text,
                    chunk_id,
                    path,
                    source,
                    entity_id_val,
                    entity_type,
                    rusqlite::types::Null,
                ],
            )
            .map_err(|e| format!("insert fts: {}", e))?;

            chunks_created += 1;
        }

        // 7. Upsert memory_files tracking
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

            // Get file metadata
            let metadata =
                std::fs::metadata(path).map_err(|e| format!("metadata {}: {}", path, e))?;
            let file_size = metadata.len() as i64;
            let mtime_ms = metadata
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);

            conn.execute(
                "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count, last_indexed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
                rusqlite::params![path, source, content_hash, mtime_ms, file_size, chunks_created as i64],
            )
            .map_err(|e| format!("upsert memory_files: {}", e))?;
        }

        Ok(IndexResult {
            chunks_created,
            chunks_deleted,
            skipped: false,
        })
    }

    /// Get the extracted body text for a PDF/HTML `path`, content-hash-cached
    /// (VAL-006b). TESTABLE SEAM: the actual extraction is injected as a closure
    /// so the cache hit/miss path is exercised without a live node spawn.
    ///
    /// 1. Look up `extracted_text_cache` by `content_hash` (the source-bytes
    ///    hash). On HIT, return the cached text WITHOUT calling `extractor`.
    /// 2. On MISS, call `extractor()` to produce the text, store it in the cache
    ///    keyed by `content_hash`, and return it.
    ///
    /// `extractor` returns `Ok(Some(text))` on success, `Ok(None)` for a
    /// per-file extraction failure (fail-soft — nothing cached, nothing indexed),
    /// or `Err` for an infrastructural failure (node unavailable, etc. — caller
    /// fails soft). A successful empty-string extraction IS cached (so a
    /// genuinely text-less PDF doesn't re-spawn the helper every reindex).
    fn get_extracted_text<F>(
        &self,
        content_hash: &str,
        extractor: F,
    ) -> Result<Option<String>, String>
    where
        F: FnOnce() -> Result<Option<String>, String>,
    {
        // 1. Cache lookup.
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let cached: Option<String> = conn
                .query_row(
                    "SELECT text FROM extracted_text_cache WHERE content_hash = ?1",
                    [content_hash],
                    |row| row.get(0),
                )
                .ok();
            if let Some(text) = cached {
                return Ok(Some(text));
            }
        }

        // 2. Miss → extract.
        let extracted = extractor()?;
        let text = match extracted {
            Some(t) => t,
            None => return Ok(None), // fail-soft: do not cache, do not index.
        };

        // 3. Store in cache.
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            conn.execute(
                "INSERT OR REPLACE INTO extracted_text_cache (content_hash, text, extracted_at)
                 VALUES (?1, ?2, ?3)",
                rusqlite::params![content_hash, text, now_ms],
            )
            .map_err(|e| format!("insert extracted_text_cache: {}", e))?;
        }

        Ok(Some(text))
    }

    /// Index a PDF/HTML document by EXTRACTING its body text via the Node helper
    /// (VAL-006b/AD5), then feeding that text through the LOCAL fastembed text
    /// pipeline (chunk → embed → memory_chunks/vec/fts).
    ///
    /// This SUPERSEDES `index_media_file`'s handling of PDFs (the cloud Gemini
    /// page-1-raster path): a PDF dropped in a Resource folder now has its body
    /// text searchable via `knowledge_search`, embedded as fastembed text. HTML
    /// is CONVERTED to markdown first (via `readdown`), not indexed as raw markup.
    ///
    /// Flow:
    /// 1. Read the ORIGINAL file bytes; hash them (`hash_text` over a UTF-8-lossy
    ///    view — same surface as `index_media_file`, so `memory_files.hash` is
    ///    stable). SOURCE-HASH GATE: if `memory_files.hash` already matches, skip
    ///    entirely — NO node spawn, NO reindex.
    /// 2. `get_extracted_text` (cache by content-hash; spawn the helper only on a
    ///    cache miss).
    /// 3. Chunk the extracted text via `chunk_for_indexing` (heading-aware — these
    ///    are bodies, never manifests) and embed each chunk via fastembed,
    ///    stamping `embedding_source = 'fastembed'`.
    ///
    /// FAIL-SOFT: a per-file extraction failure (text==None) or an
    /// infrastructural extractor error logs + skips THIS file (no crash, no
    /// half-written row) — mirroring `index_media_file`'s skip-with-warn ethos.
    fn index_extracted_file(
        &self,
        path: &str,
        entity_id: Option<&str>,
        entity_type: &str,
        doc_kind: DocKind,
        source: &str,
    ) -> Result<IndexResult, String> {
        // 1. Read ORIGINAL bytes + hash (UTF-8-lossy view — binary-safe; PDFs are
        //    binary). Same hashing surface as index_media_file so memory_files.hash
        //    stays consistent across the dispatch change.
        let bytes =
            std::fs::read(path).map_err(|e| format!("Failed to read document {}: {}", path, e))?;
        let content_hash = hash_text(&String::from_utf8_lossy(&bytes));

        // 1a. SOURCE-HASH GATE (before any spawn): unchanged file → skip.
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let existing_hash: Option<String> = conn
                .query_row(
                    "SELECT hash FROM memory_files WHERE path = ?1",
                    [path],
                    |row| row.get(0),
                )
                .ok();
            if existing_hash.as_deref() == Some(&content_hash)
                && has_derived_index_rows(&conn, path, true)?
            {
                return Ok(IndexResult {
                    chunks_created: 0,
                    chunks_deleted: 0,
                    skipped: true,
                });
            }
        }

        // 2. Extract (cache-gated; spawns the node helper only on a miss).
        let path_owned = path.to_string();
        let extracted = self.get_extracted_text(&content_hash, move || {
            let entries = spawn_node_extractor(&[path_owned.as_str()])?;
            let entry = entries
                .into_iter()
                .next()
                .ok_or_else(|| "node extractor returned no entries".to_string())?;
            if let Some(err) = entry.error {
                eprintln!(
                    "[indexer] extraction failed for {}: {} — skipping",
                    path_owned, err
                );
                return Ok(None); // fail-soft for this file.
            }
            Ok(entry.text)
        });

        let text = match extracted {
            Ok(Some(t)) => t,
            Ok(None) => {
                // Per-file extraction failure — skip-with-warn (already logged).
                return Ok(IndexResult {
                    chunks_created: 0,
                    chunks_deleted: 0,
                    skipped: true,
                });
            }
            Err(e) => {
                // Infrastructural failure (node unavailable, helper missing, bad
                // stdout). Fail-soft: log + skip this file, never crash the indexer.
                eprintln!(
                    "[indexer] document extraction unavailable for {} ({:?}): {} — skipping",
                    path, doc_kind, e
                );
                return Ok(IndexResult {
                    chunks_created: 0,
                    chunks_deleted: 0,
                    skipped: true,
                });
            }
        };

        // 3. Chunk the extracted body (heading-aware — never a manifest). The
        //    chunker keys off the SOURCE path; a `.pdf`/`.html` path is not a
        //    manifest, so chunk_for_indexing routes to chunk_markdown_headings.
        let config = ChunkConfig::default();
        let chunks = chunk_for_indexing(path, &text, &config);

        if chunks.is_empty() {
            // Extracted text was empty/whitespace — still upsert memory_files so
            // the source-hash gate skips next time (no re-spawn for a text-less doc).
            self.upsert_memory_files_row(path, source, &content_hash, 0)?;
            return Ok(IndexResult {
                chunks_created: 0,
                chunks_deleted: 0,
                skipped: false,
            });
        }

        // 4. Stale cleanup for this path (identical pattern to the text path).
        let chunks_deleted;
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let old_ids: Vec<String> = {
                let mut stmt = conn
                    .prepare("SELECT id FROM memory_chunks WHERE path = ?1")
                    .map_err(|e| format!("prepare: {}", e))?;
                let rows = stmt
                    .query_map([path], |row| row.get::<_, String>(0))
                    .map_err(|e| format!("query: {}", e))?;
                rows.filter_map(|r| r.ok()).collect()
            };
            chunks_deleted = old_ids.len();
            for old_id in &old_ids {
                conn.execute("DELETE FROM memory_vec WHERE id = ?1", [old_id])
                    .map_err(|e| format!("delete vec: {}", e))?;
            }
            conn.execute("DELETE FROM memory_fts WHERE path = ?1", [path])
                .map_err(|e| format!("delete fts: {}", e))?;
            conn.execute("DELETE FROM memory_chunks WHERE path = ?1", [path])
                .map_err(|e| format!("delete chunks: {}", e))?;
        }

        // 5. Embed each chunk via LOCAL fastembed + insert into all 3 tables.
        //    embedding_source = 'fastembed' (NOT 'gemini-multimodal') — this is the
        //    central VAL-006b behavior change for PDFs.
        let mut chunks_created = 0;
        let entity_id_val = entity_id.unwrap_or("");
        for chunk in &chunks {
            let chunk_id = format!(
                "chk_{}",
                &hash_text(&format!("{}:{}", path, chunk.hash))[..12]
            );

            let embedding = self
                .embeddings
                .embed_query(&chunk.text)
                .map_err(|e| format!("embed: {}", e))?;

            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

            conn.execute(
                "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, start_line, end_line, text, hash, model, embedding_source, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'multilingual-e5-small', ?10, datetime('now'), datetime('now'))",
                rusqlite::params![
                    chunk_id,
                    entity_id_val,
                    entity_type,
                    source,
                    path,
                    chunk.start_line as i64,
                    chunk.end_line as i64,
                    chunk.text,
                    chunk.hash,
                    EMBEDDING_SOURCE_FASTEMBED,
                ],
            )
            .map_err(|e| format!("insert chunk: {}", e))?;

            let embedding_bytes: Vec<u8> = embedding.iter().flat_map(|f| f.to_le_bytes()).collect();
            conn.execute(
                "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                rusqlite::params![chunk_id, embedding_bytes],
            )
            .map_err(|e| format!("insert vec: {}", e))?;

            conn.execute(
                "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    chunk.text,
                    chunk_id,
                    path,
                    source,
                    entity_id_val,
                    entity_type,
                    rusqlite::types::Null,
                ],
            )
            .map_err(|e| format!("insert fts: {}", e))?;

            chunks_created += 1;
        }

        // 6. Upsert memory_files tracking (source-hash gate key for next time).
        self.upsert_memory_files_row(path, source, &content_hash, chunks_created)?;

        Ok(IndexResult {
            chunks_created,
            chunks_deleted,
            skipped: false,
        })
    }

    /// Upsert the `memory_files` delta-tracking row for `path` (shared by the
    /// extraction path's two write exits — empty-text and chunked).
    fn upsert_memory_files_row(
        &self,
        path: &str,
        source: &str,
        content_hash: &str,
        chunks_created: usize,
    ) -> Result<(), String> {
        let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
        let metadata = std::fs::metadata(path).map_err(|e| format!("metadata {}: {}", path, e))?;
        let file_size = metadata.len() as i64;
        let mtime_ms = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        conn.execute(
            "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count, last_indexed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
            rusqlite::params![path, source, content_hash, mtime_ms, file_size, chunks_created as i64],
        )
        .map_err(|e| format!("upsert memory_files: {}", e))?;
        Ok(())
    }

    /// Media indexing path for image/video bytes. `multimodal_provider` is always
    /// `None` (see the struct-level docs), so every call takes the skip-with-warn
    /// branch below; the provider-embed and PDF branches are unreachable today
    /// (PDFs are routed to `index_extracted_file` before this method).
    ///
    /// * `kind` must be `Image`, `Video`, or `Pdf` (caller has already classified via
    ///   `detect_media_kind`).
    /// * PDFs: feature-gated first-page rasterization (ISS-20260418-003). With
    ///   `pdf_rasterization` enabled, page 1 is rendered to PNG via
    ///   `crate::memory::pdf_rasterizer::rasterize_first_page` and then fed through
    ///   the multimodal embedder as `image/png`. With the feature disabled, the
    ///   method returns `Ok(IndexResult { skipped: true, .. })` immediately —
    ///   preserving the pre-ISS-003 behavior exactly. A rasterize error at runtime
    ///   also degrades gracefully to skip-with-warn (no panic, no half-written row).
    /// * If `multimodal_provider` is `None`, the file is skipped with a warning log
    ///   rather than panicking.
    /// * Videos are truncated to `VIDEO_INLINE_BYTE_LIMIT` bytes (first 1MB only).
    /// * Delta detection reuses the SHA-256 `hash_text` helper against the **original**
    ///   file bytes (captured before any PDF rasterization or video truncation) so
    ///   `memory_files.hash` stays stable across feature-flag toggles.
    /// * Writes a single `memory_chunks` row per media file (chunk.text = filename,
    ///   chunk.hash = sha256 of bytes), plus `memory_vec` (embedding truncated to
    ///   `MEMORY_VEC_DIMS` to fit the vec0 column width) and `memory_fts` (filename
    ///   indexed as text for keyword discovery of e.g. "retro.jpg").
    fn index_media_file(
        &self,
        path: &str,
        entity_id: Option<&str>,
        entity_type: &str,
        kind: MediaKind,
        source: &str,
    ) -> Result<IndexResult, String> {
        // PDF policy (ISS-20260418-003): feature-gated first-page rasterization.
        //   Feature OFF → skip-with-warn (zero-regression, preserves pre-ISS-003 behavior).
        //   Feature ON  → fall through to the media pipeline; rasterization happens
        //                 alongside the byte read below (see the `let mut bytes = ...`
        //                 block further down).
        #[cfg(not(feature = "pdf_rasterization"))]
        if kind == MediaKind::Pdf {
            eprintln!(
                "[indexer] PDF rasterization not available, skipping {} (v1 scope — see PLAN)",
                path
            );
            return Ok(IndexResult {
                chunks_created: 0,
                chunks_deleted: 0,
                skipped: true,
            });
        }

        // Graceful degradation: without a configured multimodal provider we cannot embed
        // image/video bytes. Log and skip rather than panic.
        let provider = match self.multimodal_provider.as_ref() {
            Some(p) => Arc::clone(p),
            None => {
                eprintln!(
                    "[indexer] no multimodal provider configured, skipping media file {}",
                    path
                );
                return Ok(IndexResult {
                    chunks_created: 0,
                    chunks_deleted: 0,
                    skipped: true,
                });
            }
        };

        // 1. Read raw bytes (cannot use `read_to_string` for binary formats).
        let mut bytes = std::fs::read(path)
            .map_err(|e| format!("Failed to read media file {}: {}", path, e))?;

        // 1a. Hash the ORIGINAL file bytes for delta detection. Stored under
        //     `memory_files.hash` so that re-indexing triggers on file-level changes,
        //     NOT rasterized-PNG changes. Captured here — before any PDF rasterization
        //     or video truncation — so feature toggles / rasterizer version bumps don't
        //     trigger spurious re-indexes of byte-identical PDFs.
        let original_bytes_hash_input: String = String::from_utf8_lossy(&bytes).into_owned();

        // 2. Video v1 scope: truncate to first 1MB before calling Gemini.
        if kind == MediaKind::Video && bytes.len() > VIDEO_INLINE_BYTE_LIMIT {
            let original_len = bytes.len();
            bytes.truncate(VIDEO_INLINE_BYTE_LIMIT);
            eprintln!(
                "[indexer] video {} truncated from {} bytes to {} bytes (v1 inline limit = {})",
                path,
                original_len,
                bytes.len(),
                VIDEO_INLINE_BYTE_LIMIT
            );
        }

        // 2a. PDF v1 scope (feature-gated): rasterize page 1 to PNG and swap the byte
        //     stream. After this point the rest of the pipeline treats the payload as
        //     a PNG image — mime type below is overridden to `image/png`, chunk text /
        //     memory_files.hash remain tied to the original PDF bytes.
        #[cfg(feature = "pdf_rasterization")]
        let rasterized_pdf = kind == MediaKind::Pdf;
        #[cfg(not(feature = "pdf_rasterization"))]
        let rasterized_pdf = false;
        #[cfg(feature = "pdf_rasterization")]
        if kind == MediaKind::Pdf {
            match crate::memory::pdf_rasterizer::rasterize_first_page(&bytes) {
                Ok(png_bytes) => {
                    eprintln!(
                        "[indexer] Rasterizing PDF page 1 of {} (v1 first-page-only, {} → {} bytes PNG)",
                        path,
                        bytes.len(),
                        png_bytes.len()
                    );
                    bytes = png_bytes;
                }
                Err(e) => {
                    eprintln!(
                        "[indexer] PDF rasterize failed for {}: {} — skipping",
                        path, e
                    );
                    return Ok(IndexResult {
                        chunks_created: 0,
                        chunks_deleted: 0,
                        skipped: true,
                    });
                }
            }
        }

        // 3. Hash for delta detection. `hash_text` on a UTF-8-lossy view is sufficient for
        //    change detection (bytes → lossy str → sha256); collisions in practice require
        //    byte-identical media. We intentionally reuse the same hashing surface as text
        //    so `memory_files.hash` semantics don't fork.
        //
        //    For PDFs, we hash the ORIGINAL PDF bytes (captured above before rasterization)
        //    rather than the PNG — this keeps `memory_files.hash` stable across feature-flag
        //    toggles and rasterizer version bumps, so only real file content changes trigger
        //    re-indexing.
        let content_hash = hash_text(&original_bytes_hash_input);

        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let existing_hash: Option<String> = conn
                .query_row(
                    "SELECT hash FROM memory_files WHERE path = ?1",
                    [path],
                    |row| row.get(0),
                )
                .ok();
            if existing_hash.as_deref() == Some(&content_hash)
                && has_derived_index_rows(&conn, path, true)?
            {
                return Ok(IndexResult {
                    chunks_created: 0,
                    chunks_deleted: 0,
                    skipped: true,
                });
            }
        }

        // 4. Stale cleanup — identical pattern to the text path.
        let chunks_deleted;
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let old_ids: Vec<String> = {
                let mut stmt = conn
                    .prepare("SELECT id FROM memory_chunks WHERE path = ?1")
                    .map_err(|e| format!("prepare: {}", e))?;
                let rows = stmt
                    .query_map([path], |row| row.get::<_, String>(0))
                    .map_err(|e| format!("query: {}", e))?;
                rows.filter_map(|r| r.ok()).collect()
            };
            chunks_deleted = old_ids.len();
            for old_id in &old_ids {
                conn.execute("DELETE FROM memory_vec WHERE id = ?1", [old_id])
                    .map_err(|e| format!("delete vec: {}", e))?;
            }
            conn.execute("DELETE FROM memory_fts WHERE path = ?1", [path])
                .map_err(|e| format!("delete fts: {}", e))?;
            conn.execute("DELETE FROM memory_chunks WHERE path = ?1", [path])
                .map_err(|e| format!("delete chunks: {}", e))?;
        }

        // 5. Embed via Gemini. Bridge async → sync for the synchronous `index_file` contract.
        //
        // Both callers exist: production indexing runs on a blocking worker thread inside
        // Tauri's multi-thread runtime, and integration tests run inside `#[tokio::test]`.
        // `Handle::current().block_on(...)` panics in the latter with "Cannot start a runtime
        // from within a runtime", so we detect the ambient runtime and use the appropriate
        // escape hatch: `block_in_place` (multi-thread) or a fresh mini-runtime (other cases).
        let ext_lc = Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        // Rasterized PDFs are sent to the multimodal provider as `image/png` (the
        // bytes were swapped above); all other media kinds use their natural MIME.
        let mime_type = if rasterized_pdf {
            "image/png"
        } else {
            kind.mime_type(&ext_lc)
        };

        let native_embedding = match tokio::runtime::Handle::try_current() {
            Ok(handle) => {
                // Inside a running Tokio runtime — `block_in_place` drops this worker out of
                // the scheduler so we can call `block_on` on the same runtime without the
                // "runtime inside runtime" panic. Requires multi-thread flavor; current-thread
                // runtimes fall back to `spawn_blocking + futures::executor::block_on` via the
                // Err branch below (reached by panics from block_in_place on single-thread rt).
                tokio::task::block_in_place(|| {
                    handle.block_on(provider.embed_multimodal(mime_type, &bytes))
                })
            }
            Err(_) => {
                // No ambient runtime — spin up a minimal current-thread runtime just for this
                // call. Used by fully-synchronous callers (e.g. bench binaries).
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|e| format!("build runtime: {}", e))?;
                rt.block_on(provider.embed_multimodal(mime_type, &bytes))
            }
        }
        .map_err(|e| format!("embed multimodal: {}", e))?;

        // `memory_vec` is `vec0(float[384])` — truncate + L2-renormalize Gemini's native
        // width (e.g. 768 or 3072) to fit. sqlite-vec's vec0 enforces a fixed column width,
        // so the schema-level claim that "sqlite-vec handles variable widths per row" holds
        // only for regular BLOB columns, not for vec0 virtual tables. We still discriminate
        // provider origin via `embedding_source = 'gemini-multimodal'`.
        let stored_embedding = truncate_to_dims(&native_embedding, MEMORY_VEC_DIMS);

        // 6. Insert single row per media file.
        let chunk_id = format!(
            "chk_{}",
            &hash_text(&format!("{}:{}", path, content_hash))[..12]
        );
        let entity_id_val = entity_id.unwrap_or("");
        // FTS text: use the filename (basename) so keyword search can find e.g.
        // "retrospective.png" by name even though the bytes aren't searchable prose.
        let fts_text = Path::new(path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(path)
            .to_string();

        let chunks_created = {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

            conn.execute(
                "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, start_line, end_line, text, hash, model, embedding_source, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, 0, ?6, ?7, ?8, ?9, datetime('now'), datetime('now'))",
                rusqlite::params![
                    chunk_id,
                    entity_id_val,
                    entity_type,
                    source,
                    path,
                    fts_text,
                    content_hash,
                    "gemini-embedding-001",
                    EMBEDDING_SOURCE_GEMINI_MULTIMODAL,
                ],
            )
            .map_err(|e| format!("insert chunk: {}", e))?;

            let embedding_bytes: Vec<u8> = stored_embedding
                .iter()
                .flat_map(|f| f.to_le_bytes())
                .collect();
            conn.execute(
                "INSERT INTO memory_vec (id, embedding) VALUES (?1, ?2)",
                rusqlite::params![chunk_id, embedding_bytes],
            )
            .map_err(|e| format!("insert vec: {}", e))?;

            conn.execute(
                "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    fts_text,
                    chunk_id,
                    path,
                    source,
                    entity_id_val,
                    entity_type,
                    rusqlite::types::Null,
                ],
            )
            .map_err(|e| format!("insert fts: {}", e))?;

            1usize
        };

        // 7. Upsert memory_files tracking.
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let metadata =
                std::fs::metadata(path).map_err(|e| format!("metadata {}: {}", path, e))?;
            let file_size = metadata.len() as i64;
            let mtime_ms = metadata
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            conn.execute(
                "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count, last_indexed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
                rusqlite::params![path, source, content_hash, mtime_ms, file_size, chunks_created as i64],
            )
            .map_err(|e| format!("upsert memory_files: {}", e))?;
        }

        Ok(IndexResult {
            chunks_created,
            chunks_deleted,
            skipped: false,
        })
    }

    /// Index all PARA files under the active Orion vault root.
    ///
    /// Delegates to `index_all_para_with_root` using the vault-aware PARA root.
    pub fn index_all_para(&self) -> Result<IndexBatchResult, String> {
        let root = get_orion_home_from_env();
        self.index_all_para_with_root(root.to_str().unwrap_or("~/Orion"))
    }

    /// Index all PARA files under a custom root (for testing).
    ///
    /// Walks projects/, areas/, resources/ and indexes index.md, CLAUDE.md, notes.md
    pub fn index_all_para_with_root(&self, root: &str) -> Result<IndexBatchResult, String> {
        let root_path = std::path::Path::new(root);
        let mut result = IndexBatchResult {
            files_indexed: 0,
            files_skipped: 0,
            total_chunks: 0,
            errors: Vec::new(),
        };

        let categories = ["Projects", "Areas", "Resources"];

        for category in &categories {
            let category_dir = root_path.join(category);
            if !category_dir.is_dir() {
                continue;
            }

            // Derive entity_type from category directory name (lowercase singular)
            let entity_type = match *category {
                "Projects" => "project",
                "Areas" => "area",
                "Resources" => "resource",
                _ => "unknown",
            };

            // Walk each entity subdirectory
            let entries = std::fs::read_dir(&category_dir)
                .map_err(|e| format!("read_dir {}: {}", category_dir.display(), e))?;

            for entry in entries {
                let entry = match entry {
                    Ok(e) => e,
                    Err(e) => {
                        result.errors.push(format!("readdir entry: {}", e));
                        continue;
                    }
                };

                let entity_dir = entry.path();
                if !entity_dir.is_dir() {
                    continue;
                }

                // Skip structural subdirs (e.g. session-logs) — never index them
                // (premortem T2 / Phase 0b). Belt-and-braces for Phase 8c, when the
                // 3-file allowlist is dropped and the walk recurses.
                if let Some(name) = entity_dir.file_name().and_then(|n| n.to_str()) {
                    if STRUCTURAL_SKIP_DIRS.contains(&name) {
                        continue;
                    }
                }

                // Try to extract entity_id from _meta.yaml
                let entity_id = self.extract_entity_id_from_meta(&entity_dir);

                // VAL-005: recurse the whole bundle subtree and index EVERY
                // text-bearing / media file (not just the old 3-file allowlist).
                // `collect_indexable_files` skips structural dirs (session-logs)
                // + dotfiles; `index_file` routes text vs media by extension.
                for file_path in collect_indexable_files(&entity_dir) {
                    let path_str = file_path.to_string_lossy().to_string();
                    match self.index_file(&path_str, entity_id.as_deref(), entity_type, "para") {
                        Ok(index_result) => {
                            if index_result.skipped {
                                result.files_skipped += 1;
                            } else {
                                result.files_indexed += 1;
                                result.total_chunks += index_result.chunks_created;
                            }
                        }
                        Err(e) => {
                            result.errors.push(format!("{}: {}", path_str, e));
                        }
                    }
                }
            }
        }

        // Phase 3/3e: index accumulated agent + shared memory into memory_chunks
        // so `knowledge_search` can find it. Runs AFTER the PARA walk but BEFORE
        // the GC below, so freshly-indexed memory files are never seen as orphans
        // (they're under `root`, so the existence-based GC reconciles them correctly).
        self.index_memory_dirs(root_path, &mut result);

        // Garbage collection (premortem T2, Phase 0b). Two SAFE, explicit passes —
        // neither uses a "seen this pass" set (which would purge every live-but-
        // intentionally-unindexed file, since the walk has a 3-file allowlist and
        // descends only one level).
        //
        // Pass 1: existence-based reconcile of paths under the current vault root —
        // drop chunks whose source file is definitively gone, plus any under a
        // structural-skip dir.
        if let Err(e) = self.gc_orphaned_chunks(root) {
            result.errors.push(format!("gc reconcile: {}", e));
        }

        // Pass 2: legacy pre-vault cleanup. When vault mode is active, chunks indexed
        // under the legacy flat ~/Orion/ (but NOT under the current vault root) are
        // stale wholesale. Full vec0+fts+chunks+files delete (the old GC was
        // memory_chunks-only — it left orphan vectors/FTS/file rows).
        let legacy_root = dirs::home_dir()
            .map(|h| h.join("Orion").to_string_lossy().to_string())
            .unwrap_or_default();
        if !legacy_root.is_empty() && root != legacy_root.as_str() {
            if let Ok(conn) = self.db.lock() {
                let legacy_paths: Vec<String> = match conn.prepare(
                    "SELECT DISTINCT path FROM memory_chunks WHERE path LIKE ?1 AND path NOT LIKE ?2",
                ) {
                    Ok(mut stmt) => stmt
                        .query_map(
                            rusqlite::params![
                                format!("{}%", legacy_root),
                                format!("{}%", root),
                            ],
                            |row| row.get::<_, String>(0),
                        )
                        .map(|rows| rows.filter_map(|r| r.ok()).collect())
                        .unwrap_or_default(),
                    Err(_) => Vec::new(),
                };
                let mut deleted = 0usize;
                for p in &legacy_paths {
                    deleted += Self::delete_all_for_path(&conn, p).unwrap_or(0);
                }
                if deleted > 0 {
                    eprintln!(
                        "[indexer] Cleaned up {} orphaned chunks from pre-vault paths",
                        deleted
                    );
                }
            }
        }

        // Pass 3: FK → memory_edges reconcile (Phase-2 task 2b). Insert-if-missing
        // for every FK-valid PARA relationship; never clobbers existing edges.
        // Non-fatal — mirrors the GC reconcile error handling above.
        match self.db.lock() {
            Ok(conn) => {
                if let Err(e) = reconcile_para_edges(&conn) {
                    result.errors.push(format!("edge reconcile: {}", e));
                }
                // Pass 4: [[wikilink]] → references reconcile (Phase-2 task 2c).
                // Additive-only; never clobbers/deletes existing edges. Non-fatal.
                if let Err(e) = reconcile_wikilink_edges(&conn, root) {
                    result.errors.push(format!("wikilink reconcile: {}", e));
                }
                // Pass 5: orphan cascade prune (Phase-2 task 2f). Deletes edges to
                // gone PARA entities + unparents dangling tasks; spares archived
                // (they keep their rows). Non-fatal.
                if let Err(e) = reconcile_orphans(&conn) {
                    result.errors.push(format!("orphan reconcile: {}", e));
                }
            }
            Err(e) => result.errors.push(format!("edge reconcile DB lock: {}", e)),
        }

        Ok(result)
    }

    /// Phase 3/3e — index accumulated memory under `<root>/.orion/` into the
    /// semantic-search tables so `knowledge_search` can surface it.
    ///
    /// Four sources, all `.md`-only (reuses `index_file`'s delta-skip + chunk +
    /// embed pipeline for free):
    /// - `<root>/.orion/agent-memory/<slug>/MEMORY.md` → `source='agent-memory'`,
    ///   `entity_id=slug` (so a future per-agent filter can scope it).
    /// - `<root>/.orion/memory/*.md` (top-level, non-recursive) → `source='memory'`,
    ///   no entity_id.
    /// - `<root>/.orion/journal/*.md` (top-level, non-recursive) → `source='journal'`,
    ///   no entity_id.
    /// - `<root>/.orion/reflections/*.md` (top-level, non-recursive) → `source='reflection'`,
    ///   no entity_id.
    /// - `<root>/.orion/patterns/*.md` (top-level, non-recursive) → `source='pattern'`,
    ///   no entity_id.
    ///
    /// Non-fatal: absent dirs are skipped silently; a per-file error is pushed to
    /// `result.errors` and the walk continues (mirrors the PARA walk above).
    fn index_memory_dirs(&self, root: &Path, result: &mut IndexBatchResult) {
        let orion_dir = root.join(".orion");

        // 1. Per-agent bundles: .orion/agent-memory/<slug>/MEMORY.md
        let agent_memory_dir = orion_dir.join("agent-memory");
        if let Ok(entries) = std::fs::read_dir(&agent_memory_dir) {
            for entry in entries {
                let slug_dir = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result
                            .errors
                            .push(format!("agent-memory readdir entry: {}", e));
                        continue;
                    }
                };
                if !slug_dir.is_dir() {
                    continue;
                }
                let slug = slug_dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| s.to_string());
                let memory_file = slug_dir.join("MEMORY.md");
                if !memory_file.is_file() {
                    continue;
                }
                let path_str = memory_file.to_string_lossy().to_string();
                match self.index_file(&path_str, slug.as_deref(), "agent-memory", "agent-memory") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 2. Shared SDK auto-memory: .orion/memory/*.md (top-level only).
        let shared_memory_dir = orion_dir.join("memory");
        if let Ok(entries) = std::fs::read_dir(&shared_memory_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result.errors.push(format!("memory readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "memory", "memory") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 3. Episodic journal: .orion/journal/*.md (top-level only).
        // Source='journal' so knowledge_search can filter/label dated decisions.
        // entity_id is None; the date lives in the filename and entry metadata.
        let journal_dir = orion_dir.join("journal");
        if let Ok(entries) = std::fs::read_dir(&journal_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result.errors.push(format!("journal readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "journal", "journal") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 4. Dream-cycle reflection candidates: .orion/reflections/*.md
        // (top-level only). Source='reflection' and entity_id is None; candidate
        // status/provenance lives in frontmatter and review surfaces must not
        // treat these as accepted truth.
        let reflections_dir = orion_dir.join("reflections");
        if let Ok(entries) = std::fs::read_dir(&reflections_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result
                            .errors
                            .push(format!("reflections readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "reflection", "reflection") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 5. Dream-cycle pattern candidates: .orion/patterns/*.md
        // (top-level only). Source='pattern'; candidate status/provenance lives
        // in frontmatter and the memory_consolidations row is the read-side
        // summary mirror.
        let patterns_dir = orion_dir.join("patterns");
        if let Ok(entries) = std::fs::read_dir(&patterns_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result.errors.push(format!("patterns readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "pattern", "pattern") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }
    }

    /// Orphan-GC reuse (VAL-001): purge every memory artifact for a single path.
    ///
    /// Thin public wrapper over [`MemoryIndexer::delete_all_for_path`] so the
    /// reindex queue can prune a path whose source file was deleted (the queue
    /// runs off the boot/critical thread and only holds a `MemoryIndexer`, not the
    /// private GC helper). Locks the indexer's DB internally. Returns chunks
    /// removed.
    pub fn delete_path(&self, path: &str) -> Result<usize, String> {
        let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
        Self::delete_all_for_path(&conn, path)
    }

    /// Index every text-bearing / extractable / media FILE nested under an entity
    /// bundle DIRECTORY (FIX-1).
    ///
    /// # Why this exists
    ///
    /// Every PARA create/update enqueues the entity's bundle DIRECTORY onto the
    /// reindex queue (`para_invoke::bundle_dir_for_reindex`), NOT a single file.
    /// Feeding a directory to [`index_file`] makes `index_text_file` call
    /// `read_to_string(<dir>)` → `Err("Is a directory (os error 21)")` → zero
    /// chunks. This method is the directory fan-out the queue calls instead: it
    /// reuses [`collect_indexable_files`] (the SAME recursive walk + structural-skip
    /// + dotfile predicate used by `index_all_para_with_root`), indexes each file
    /// via [`index_file`] (content-hash skip per file comes for free), then runs an
    /// orphan-GC pass over the dir's previously-indexed children: any
    /// `memory_chunks` path under this directory whose source file no longer exists
    /// on disk is pruned (so removing one note inside a bundle removes its chunks).
    ///
    /// Returns `(files_indexed, files_skipped, files_errored)`. `files_indexed`
    /// counts files that created/refreshed chunks; `files_skipped` counts
    /// content-hash short-circuits.
    pub fn index_dir(
        &self,
        dir: &str,
        entity_type: &str,
        source: &str,
    ) -> Result<(usize, usize, usize), String> {
        let dir_path = Path::new(dir);
        let entity_id = self.extract_entity_id_from_meta(dir_path);

        let mut indexed = 0usize;
        let mut skipped = 0usize;
        let mut errored = 0usize;

        for file_path in collect_indexable_files(dir_path) {
            let path_str = file_path.to_string_lossy().to_string();
            match self.index_file(&path_str, entity_id.as_deref(), entity_type, source) {
                Ok(res) if res.skipped => skipped += 1,
                Ok(_) => indexed += 1,
                Err(e) => {
                    errored += 1;
                    eprintln!("[indexer] index_dir {}: {}", path_str, e);
                }
            }
        }

        // Orphan-GC over this directory's previously-indexed children: a note that
        // was deleted from the bundle (but the bundle still exists) leaves stale
        // chunks the forward walk never re-touches. Existence-based, routed through
        // the same pure `reconcile_decision` used by `gc_orphaned_chunks` — never a
        // "seen this pass" set, so live-but-skipped files are NEVER purged.
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            if let Err(e) = gc_orphaned_chunks_under_conn(&conn, dir) {
                eprintln!("[indexer] index_dir GC {}: {}", dir, e);
            }
        }

        Ok((indexed, skipped, errored))
    }

    /// Prune every memory artifact whose `memory_chunks.path` sits under the gone
    /// directory `prefix` (FIX-1 delete semantics).
    ///
    /// Used when the reindex queue is handed a DIRECTORY path that no longer exists
    /// on disk — i.e. a PARA entity bundle was true-deleted. The bundle dir is gone,
    /// so the per-path existence probe in `gc_orphaned_chunks` would work, but the
    /// queue only has the dir path. This does a prefix select (`path LIKE '<dir>%'`)
    /// and a vec0-aware [`delete_all_for_path`] per matched path. Returns the number
    /// of chunks removed.
    ///
    /// The prefix is normalized to end in the platform path separator before the
    /// `LIKE` so `/Orion/Projects/launch` does NOT also match a sibling
    /// `/Orion/Projects/launch-notes` (FIX-1 sharp-edge).
    pub fn prune_under_prefix(&self, prefix: &str) -> Result<usize, String> {
        let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
        prune_under_prefix_conn(&conn, prefix)
    }

    /// Full vec0-aware delete of every memory artifact for a single path.
    /// Method wrapper retained for existing call sites; delegates to the shared
    /// free function so `FtsOnlyIndexer` (FIX-2) reuses the SAME delete.
    fn delete_all_for_path(conn: &Connection, path: &str) -> Result<usize, String> {
        delete_all_for_path(conn, path)
    }

    /// Reconcile the index against the filesystem for every chunk under `root`:
    /// drop those whose source file is definitively gone, plus any sitting under a
    /// structural-skip dir (`STRUCTURAL_SKIP_DIRS`).
    ///
    /// SAFETY (premortem T2): the existence decision is delegated to the pure
    /// [`reconcile_decision`] helper, fed a per-path `symlink_metadata(path)`
    /// probe. A delete fires ONLY when the file is positively absent
    /// (`ErrorKind::NotFound`) or resolved UNAMBIGUOUSLY to a non-file. A path
    /// that resolves to a live regular file, OR errors for any other reason
    /// (permission, transient IO), is KEPT — we never delete-on-error, and we
    /// never derive "missing" from the forward walk's seen-set. A flaky
    /// filesystem or a partial walk therefore cannot nuke a live file's index.
    fn gc_orphaned_chunks(&self, root: &str) -> Result<usize, String> {
        let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

        let paths: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT DISTINCT path FROM memory_chunks WHERE path LIKE ?1")
                .map_err(|e| format!("gc paths prepare: {}", e))?;
            let like = format!("{}%", root);
            let rows = stmt
                .query_map([&like], |row| row.get::<_, String>(0))
                .map_err(|e| format!("gc paths query: {}", e))?;
            rows.filter_map(|r| r.ok()).collect()
        };

        let mut total_deleted = 0usize;
        for path in &paths {
            let is_structural = STRUCTURAL_SKIP_DIRS.iter().any(|seg| {
                path.contains(&format!("/{}/", seg)) || path.contains(&format!("\\{}\\", seg))
            });

            if is_structural {
                // Explicit purge — structural dirs must never stay indexed,
                // regardless of whether the file still exists.
                total_deleted += Self::delete_all_for_path(&conn, path)?;
                continue;
            }

            // Existence-based decision routed through the pure, exhaustively-tested
            // `reconcile_decision` helper (premortem T2). The probe is a per-path
            // `symlink_metadata` — NEVER a "seen during the forward walk" set. Delete
            // ONLY when the file is positively absent (NotFound) or resolved
            // unambiguously to a non-file; skip-on-error for everything else.
            let probe = std::fs::symlink_metadata(path);
            if reconcile_decision(&probe) == ReconcileDecision::Delete {
                total_deleted += Self::delete_all_for_path(&conn, path)?;
            }
        }

        if total_deleted > 0 {
            eprintln!(
                "[indexer] GC reconcile: removed {} orphaned chunks (missing-file + structural-skip) under {}",
                total_deleted, root
            );
        }
        Ok(total_deleted)
    }

    /// Try to extract entity_id from _meta.yaml in the given directory.
    fn extract_entity_id_from_meta(&self, entity_dir: &std::path::Path) -> Option<String> {
        extract_entity_id_from_dir(entity_dir)
    }
}

// ── Shared conn-based GC/prune helpers (FIX-2) ────────────────────────
//
// Free functions so BOTH `MemoryIndexer` (full pipeline) and `FtsOnlyIndexer`
// (the FIX-2 no-embedding worker) reuse the SAME vec0-aware delete + prune logic
// without duplicating it. `memory_vec` is a `vec0` virtual table compiled into
// this binary — it can ONLY be deleted from in-process Rust, which is why the GC
// lives here and not in SQL/Node.

/// Full vec0-aware delete of every memory artifact for a single path:
/// `memory_vec` (by chunk id), `memory_fts` (by path), `memory_chunks` (by path),
/// and `memory_files` (by path). Returns chunks removed.
pub(crate) fn delete_all_for_path(conn: &Connection, path: &str) -> Result<usize, String> {
    let old_ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM memory_chunks WHERE path = ?1")
            .map_err(|e| format!("gc select ids: {}", e))?;
        let rows = stmt
            .query_map([path], |row| row.get::<_, String>(0))
            .map_err(|e| format!("gc query ids: {}", e))?;
        rows.filter_map(|r| r.ok()).collect()
    };
    for id in &old_ids {
        conn.execute("DELETE FROM memory_vec WHERE id = ?1", [id])
            .map_err(|e| format!("gc delete vec: {}", e))?;
    }
    conn.execute("DELETE FROM memory_fts WHERE path = ?1", [path])
        .map_err(|e| format!("gc delete fts: {}", e))?;
    conn.execute("DELETE FROM memory_chunks WHERE path = ?1", [path])
        .map_err(|e| format!("gc delete chunks: {}", e))?;
    conn.execute("DELETE FROM memory_files WHERE path = ?1", [path])
        .map_err(|e| format!("gc delete files: {}", e))?;
    Ok(old_ids.len())
}

/// Prune every memory artifact whose `memory_chunks.path` sits under the gone
/// directory `prefix` (FIX-1 delete semantics). The prefix is normalized to end
/// in the platform path separator before the `LIKE` so `/Orion/Projects/launch`
/// does NOT also match a sibling `/Orion/Projects/launch-notes`.
pub(crate) fn prune_under_prefix_conn(conn: &Connection, prefix: &str) -> Result<usize, String> {
    let trimmed = prefix.trim_end_matches(['/', '\\']);
    let sep = if trimmed.contains('\\') && !trimmed.contains('/') {
        '\\'
    } else {
        '/'
    };
    let descendant_like = format!("{}{}%", trimmed, sep);

    let paths: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT path FROM memory_chunks \
                 WHERE path = ?1 OR path LIKE ?2",
            )
            .map_err(|e| format!("prune prefix prepare: {}", e))?;
        let rows = stmt
            .query_map(rusqlite::params![trimmed, descendant_like], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|e| format!("prune prefix query: {}", e))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let mut total = 0usize;
    for p in &paths {
        total += delete_all_for_path(conn, p)?;
    }
    if total > 0 {
        eprintln!(
            "[indexer] prune_under_prefix: removed {} orphaned chunks under gone dir {}",
            total, trimmed
        );
    }
    Ok(total)
}

/// Reconcile chunks under a SINGLE directory prefix against the filesystem
/// (FIX-1) — drops chunks whose source file is gone or whose path sits under a
/// structural-skip dir. Routes every delete through the pure [`reconcile_decision`]
/// helper so a flaky FS never nukes a live file.
pub(crate) fn gc_orphaned_chunks_under_conn(conn: &Connection, dir: &str) -> Result<usize, String> {
    let like = format!("{}%", dir);
    let paths: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT DISTINCT path FROM memory_chunks WHERE path LIKE ?1")
            .map_err(|e| format!("gc-under prepare: {}", e))?;
        let rows = stmt
            .query_map([&like], |row| row.get::<_, String>(0))
            .map_err(|e| format!("gc-under query: {}", e))?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let mut total = 0usize;
    for path in &paths {
        let is_structural = STRUCTURAL_SKIP_DIRS.iter().any(|seg| {
            path.contains(&format!("/{}/", seg)) || path.contains(&format!("\\{}\\", seg))
        });
        if is_structural {
            total += delete_all_for_path(conn, path)?;
            continue;
        }
        let probe = std::fs::symlink_metadata(path);
        if reconcile_decision(&probe) == ReconcileDecision::Delete {
            total += delete_all_for_path(conn, path)?;
        }
    }
    Ok(total)
}

// ── FK → memory_edges reconcile (Phase-2 task 2b) ─────────────────────

/// Per-source insert counts produced by [`reconcile_para_edges`].
///
/// Each field is the number of NEW edges inserted for that FK relationship on
/// this run; `total_inserted` is their sum. A fully-converged DB yields all
/// zeros (the reconcile is idempotent).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct EdgeReconcileReport {
    /// `para_projects.area_id` → `(project, area, belongs_to)`.
    pub project_area: usize,
    /// `para_tasks.project_id` → `(task, project, belongs_to)`.
    pub task_project: usize,
    /// `para_resource_projects` → `(resource, project, uses)`.
    pub resource_project: usize,
    /// `para_resource_areas` → `(resource, area, references)`.
    pub resource_area: usize,
    /// Sum of all per-source inserts.
    pub total_inserted: usize,
}

/// Durable, idempotent FK → `memory_edges` reconcile.
///
/// Ensures every FK-VALID PARA relationship has its corresponding
/// `memory_edges` row, WITHOUT clobbering any existing edge. Safe to run on
/// every reindex — once converged it inserts nothing.
///
/// The four sources + their established conventions (matched from live data):
///
/// | Source | from_id | to_id | edge_type | strength | source |
/// |---|---|---|---|---|---|
/// | `para_projects.area_id` | project | area | `belongs_to` | 0.5 | `yaml_sync` |
/// | `para_tasks.project_id` | task | project | `belongs_to` | 0.5 | `yaml_sync` |
/// | `para_resource_projects` | resource | project | `uses` | 0.5 | `yaml_sync` |
/// | `para_resource_areas` | resource | area | `references` | 0.5 | `yaml_sync` |
///
/// SEMANTICS:
/// 1. **FK-validate (skip dangling):** an edge is inserted ONLY when BOTH
///    endpoints resolve to a live row — enforced via `EXISTS(...)` guards in
///    each `SELECT`. A task pointing at a deleted project is skipped, never
///    inserted.
/// 2. **Insert-if-missing, never clobber:** `ON CONFLICT(from_id, to_id,
///    edge_type) DO NOTHING` — existing agent/inferred/user edges keep their
///    `source`/`strength` (provenance preserved). This is deliberately NOT the
///    `DO UPDATE` upsert used elsewhere.
/// 3. **Idempotent + self-healing:** re-running inserts nothing once converged.
/// 4. **Defensive:** a missing source/target table (e.g. a minimal test DB)
///    makes that one source contribute 0 inserts — it never fails the whole
///    reconcile (mirrors the non-fatal GC reconcile).
pub fn reconcile_para_edges(conn: &Connection) -> Result<EdgeReconcileReport, String> {
    let mut report = EdgeReconcileReport::default();

    // Each tuple: (sql, human label for the missing-table skip log).
    //
    // Every statement is a single set-based `INSERT ... SELECT ... WHERE
    // <fk-valid> ON CONFLICT DO NOTHING`. The `WHERE` clause filters out NULL /
    // empty FK columns AND requires the target endpoint to EXIST. strength is
    // hard-coded 0.5, source 'yaml_sync', and created_at/updated_at = now.

    // 1. para_projects.area_id → (project, area, belongs_to)
    let project_area_sql = "\
        INSERT INTO memory_edges \
            (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
        SELECT p.id, p.area_id, 'belongs_to', 0.5, 'yaml_sync', \
               datetime('now'), datetime('now') \
        FROM para_projects p \
        WHERE p.area_id IS NOT NULL AND p.area_id <> '' \
          AND EXISTS (SELECT 1 FROM para_areas a WHERE a.id = p.area_id) \
        ON CONFLICT(from_id, to_id, edge_type) DO NOTHING";
    report.project_area = run_reconcile_insert(conn, project_area_sql, "para_projects/para_areas")?;

    // 2. para_tasks.project_id → (task, project, belongs_to)
    let task_project_sql = "\
        INSERT INTO memory_edges \
            (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
        SELECT t.id, t.project_id, 'belongs_to', 0.5, 'yaml_sync', \
               datetime('now'), datetime('now') \
        FROM para_tasks t \
        WHERE t.project_id IS NOT NULL AND t.project_id <> '' \
          AND EXISTS (SELECT 1 FROM para_projects p WHERE p.id = t.project_id) \
        ON CONFLICT(from_id, to_id, edge_type) DO NOTHING";
    report.task_project = run_reconcile_insert(conn, task_project_sql, "para_tasks/para_projects")?;

    // 3. para_resource_projects (resource_id, project_id) → (resource, project, uses)
    let resource_project_sql = "\
        INSERT INTO memory_edges \
            (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
        SELECT rp.resource_id, rp.project_id, 'uses', 0.5, 'yaml_sync', \
               datetime('now'), datetime('now') \
        FROM para_resource_projects rp \
        WHERE rp.resource_id IS NOT NULL AND rp.resource_id <> '' \
          AND rp.project_id IS NOT NULL AND rp.project_id <> '' \
          AND EXISTS (SELECT 1 FROM para_resources r WHERE r.id = rp.resource_id) \
          AND EXISTS (SELECT 1 FROM para_projects p WHERE p.id = rp.project_id) \
        ON CONFLICT(from_id, to_id, edge_type) DO NOTHING";
    report.resource_project =
        run_reconcile_insert(conn, resource_project_sql, "para_resource_projects")?;

    // 4. para_resource_areas (resource_id, area_id) → (resource, area, references)
    let resource_area_sql = "\
        INSERT INTO memory_edges \
            (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
        SELECT ra.resource_id, ra.area_id, 'references', 0.5, 'yaml_sync', \
               datetime('now'), datetime('now') \
        FROM para_resource_areas ra \
        WHERE ra.resource_id IS NOT NULL AND ra.resource_id <> '' \
          AND ra.area_id IS NOT NULL AND ra.area_id <> '' \
          AND EXISTS (SELECT 1 FROM para_resources r WHERE r.id = ra.resource_id) \
          AND EXISTS (SELECT 1 FROM para_areas a WHERE a.id = ra.area_id) \
        ON CONFLICT(from_id, to_id, edge_type) DO NOTHING";
    report.resource_area = run_reconcile_insert(conn, resource_area_sql, "para_resource_areas")?;

    report.total_inserted =
        report.project_area + report.task_project + report.resource_project + report.resource_area;

    if report.total_inserted > 0 {
        eprintln!(
            "[indexer] FK→edge reconcile: inserted {} edges (project_area={}, task_project={}, resource_project={}, resource_area={})",
            report.total_inserted,
            report.project_area,
            report.task_project,
            report.resource_project,
            report.resource_area
        );
    }

    Ok(report)
}

/// Run one reconcile INSERT statement, returning the number of rows actually
/// inserted (`conn.changes()`).
///
/// Defensive: a `no such table` error (a source/target table absent in a
/// minimal DB) is treated as 0 inserted and swallowed, mirroring the non-fatal
/// GC reconcile. Any OTHER error propagates so genuine schema/SQL bugs surface.
fn run_reconcile_insert(conn: &Connection, sql: &str, label: &str) -> Result<usize, String> {
    match conn.execute(sql, []) {
        Ok(_) => Ok(conn.changes() as usize),
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("no such table") {
                // Minimal/partial DB — skip this source, contribute 0.
                Ok(0)
            } else {
                Err(format!("edge reconcile ({}): {}", label, msg))
            }
        }
    }
}

// ── [[wikilink]] → memory_edges reconcile (Phase-2 task 2c) ───────────

/// Counts produced by [`reconcile_wikilink_edges`] on a single run.
///
/// `links_found` counts EVERY `[[...]]` occurrence across the scanned files
/// (including duplicates and unresolvable targets); `links_resolved` counts
/// those whose target mapped to a known entity; `edges_inserted` counts NEW
/// `references` edges actually written (`conn.changes()`, after ON CONFLICT
/// dedup + self-link skip). A converged DB yields `edges_inserted == 0`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct WikilinkReconcileReport {
    /// Entity directories whose own id resolved (and were therefore scanned).
    pub scanned_entities: usize,
    /// Total `[[...]]` occurrences seen (pre-resolution, pre-dedup).
    pub links_found: usize,
    /// Occurrences whose target resolved to a known entity id.
    pub links_resolved: usize,
    /// Occurrences whose target did NOT resolve to a known entity (VAL-013).
    /// These are SURFACED as `unresolved_wikilink` records, never dropped.
    pub links_unresolved: usize,
    /// NEW `references` edges inserted this run (post ON CONFLICT + self-skip).
    pub edges_inserted: usize,
}

/// Extract every `[[target]]` / `[[target|display]]` target from `content`.
///
/// Returns the raw (untrimmed, original-case) target slice for each occurrence,
/// in document order, including duplicates. For a piped form `[[target|display]]`
/// only the segment BEFORE the first `|` is taken. Unterminated `[[` (no closing
/// `]]`) is ignored. Normalization (trim + lowercase) is the caller's job so the
/// raw count of occurrences stays faithful for `links_found`.
fn extract_wikilink_targets(content: &str) -> Vec<String> {
    let mut targets = Vec::new();
    let bytes = content.as_bytes();
    let mut i = 0usize;
    while i + 1 < bytes.len() {
        if bytes[i] == b'[' && bytes[i + 1] == b'[' {
            // Found an opener; scan for the matching `]]`.
            if let Some(rel_close) = content[i + 2..].find("]]") {
                let inner = &content[i + 2..i + 2 + rel_close];
                // `[[target|display]]` → keep only `target`.
                let target = match inner.find('|') {
                    Some(pipe) => &inner[..pipe],
                    None => inner,
                };
                targets.push(target.to_string());
                // Advance past the closing `]]`.
                i = i + 2 + rel_close + 2;
                continue;
            } else {
                // No closing `]]` anywhere after — stop scanning.
                break;
            }
        }
        i += 1;
    }
    targets
}

/// Per-source `[[wikilink]]` reconcile + unresolved-link surfacing (VAL-013).
///
/// Walks `root/{Projects,Areas,Resources}/<entity>/` and, for every text-bearing
/// body (`is_text_bearing`, recursing nested folders — VAL-005), parses `[[...]]`
/// wikilinks and makes that source entity's wikilink edges in `memory_edges`
/// EXACTLY match the links currently present in its bodies:
/// - a resolved target → a `(source, target, 'references')` edge;
/// - an UNRESOLVED target → a `(source, raw_target_text, 'unresolved_wikilink')`
///   record that is SURFACED (queryable / countable by the index doctor, VAL-015)
///   instead of being silently dropped.
///
/// RESOLUTION MAP: built from `para_projects` / `para_areas` / `para_resources`.
/// For each row, TWO keys map to its id — the lowercased+trimmed `name`, and the
/// lowercased+trimmed SLUG (last path segment of `path`, i.e. the bundle dir
/// basename). First write wins on key collision (deterministic; slug/name
/// ambiguity is rare). A missing table is skipped (defensive — minimal test DB).
///
/// SEMANTICS:
/// 1. **Per-source reconcile (stale removal — VAL-013):** for each scanned
///    source entity, the source's EXISTING wikilink edges (`edge_type IN
///    ('references','unresolved_wikilink')` AND `source='wikilink'` AND
///    `from_id = source_id`) are DELETED, then the CURRENT link set is
///    re-inserted. Editing a doc to remove a `[[link]]` therefore removes its
///    edge (or its unresolved record) on the next reindex. The delete is SCOPED
///    to wikilink-type, `source='wikilink'`-marked edges FROM that source only —
///    it NEVER touches `belongs_to` (or any other) structural edges, NOR the
///    junction/FK-derived `references` edges (`reconcile_para_edges` writes those
///    with `source='yaml_sync'`; the frontend with `source='yaml'`/`'user'`). The
///    dedicated `source='wikilink'` marker is the real cross-writer boundary —
///    do NOT "fix" this prune to `source='yaml_sync'` or it will clobber the
///    structural junction edges the frontend relations reads depend on.
/// 2. **Resolve → references; unresolved → surfaced:** an unresolved target
///    (`[[some-file]]`, `[[A Title]]` with no matching entity) is recorded as an
///    `unresolved_wikilink` (with the raw lowercased+trimmed target text as
///    `to_id`) so broken links are visible, not invisible.
/// 3. **Skip self-links:** `[[self]]` (target id == source entity id) is counted
///    as resolved but inserts no edge (no `from == to` rows).
/// 4. **Non-fatal:** a read/parse failure on one file or entity is skipped, never
///    aborting the whole pass.
pub fn reconcile_wikilink_edges(
    conn: &Connection,
    root: &str,
) -> Result<WikilinkReconcileReport, String> {
    use std::collections::HashMap;

    let mut report = WikilinkReconcileReport::default();

    // 1. Build the resolution map (name + slug → entity id) from the para_* tables.
    let mut resolve: HashMap<String, String> = HashMap::new();
    for table in ["para_projects", "para_areas", "para_resources"] {
        let sql = format!("SELECT id, name, path FROM {}", table);
        let mut stmt = match conn.prepare(&sql) {
            Ok(s) => s,
            Err(e) => {
                // Missing table (minimal/partial DB) → skip this source defensively.
                if e.to_string().contains("no such table") {
                    continue;
                }
                return Err(format!("wikilink reconcile prepare ({}): {}", table, e));
            }
        };
        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let name: Option<String> = row.get(1).ok();
                let path: Option<String> = row.get(2).ok();
                Ok((id, name, path))
            })
            .map_err(|e| format!("wikilink reconcile query ({}): {}", table, e))?;

        for r in rows {
            let (id, name, path) = match r {
                Ok(v) => v,
                Err(_) => continue, // skip a single malformed row, non-fatal
            };
            // Key 1: lowercased+trimmed name.
            if let Some(n) = name {
                let key = n.trim().to_lowercase();
                if !key.is_empty() {
                    resolve.entry(key).or_insert_with(|| id.clone());
                }
            }
            // Key 2: lowercased+trimmed slug (basename of the bundle path).
            if let Some(p) = path {
                if let Some(slug) = std::path::Path::new(p.trim())
                    .file_name()
                    .and_then(|s| s.to_str())
                {
                    let key = slug.trim().to_lowercase();
                    if !key.is_empty() {
                        resolve.entry(key).or_insert_with(|| id.clone());
                    }
                }
            }
        }
    }

    // Resolved `[[link]]` → `references` edge. Reused across every resolved,
    // non-self link. source='wikilink' is a DEDICATED provenance marker so the
    // per-source prune below can scope itself PRECISELY to wikilink-derived
    // edges — junction-derived resource→area `references` edges (written by
    // `reconcile_para_edges` with source='yaml_sync' and by the frontend with
    // source='yaml'/'user') share edge_type='references' and MUST NOT be pruned.
    let insert_ref_sql = "INSERT INTO memory_edges \
            (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
        VALUES (?1, ?2, 'references', 0.5, 'wikilink', datetime('now'), datetime('now')) \
        ON CONFLICT(from_id, to_id, edge_type) DO NOTHING";

    // Unresolved `[[link]]` → SURFACED `unresolved_wikilink` record (VAL-013).
    // `to_id` holds the raw (lowercased+trimmed) target text — there is no
    // backing entity. strength 0.0 marks it as unsatisfiable. Countable by the
    // index doctor (VAL-015) via `edge_type = 'unresolved_wikilink'`.
    let insert_unresolved_sql = "INSERT INTO memory_edges \
            (from_id, to_id, edge_type, strength, source, created_at, updated_at) \
        VALUES (?1, ?2, 'unresolved_wikilink', 0.0, 'wikilink', datetime('now'), datetime('now')) \
        ON CONFLICT(from_id, to_id, edge_type) DO NOTHING";

    // Per-source stale-edge prune (VAL-013): delete THIS source's existing
    // wikilink edges before re-inserting the current set. SCOPED to
    // source='wikilink' + from_id = source — NEVER touches belongs_to (or any
    // other structural edge), and never touches junction/FE-authored
    // `references` edges (which carry a different source). edge_type guard is
    // belt-and-braces; the source marker is the real boundary.
    let prune_source_sql = "DELETE FROM memory_edges \
        WHERE from_id = ?1 \
          AND source = 'wikilink' \
          AND edge_type IN ('references', 'unresolved_wikilink')";

    // 2. Walk root/{Projects,Areas,Resources}/<entity_dir>/.
    let root_path = std::path::Path::new(root);
    let categories = ["Projects", "Areas", "Resources"];

    for category in &categories {
        let category_dir = root_path.join(category);
        if !category_dir.is_dir() {
            continue;
        }
        let entries = match std::fs::read_dir(&category_dir) {
            Ok(e) => e,
            Err(_) => continue, // non-fatal: skip an unreadable category
        };

        for entry in entries {
            let entity_dir = match entry {
                Ok(e) => e.path(),
                Err(_) => continue,
            };
            if !entity_dir.is_dir() {
                continue;
            }
            // Skip structural subdirs (e.g. session-logs).
            if let Some(name) = entity_dir.file_name().and_then(|n| n.to_str()) {
                if STRUCTURAL_SKIP_DIRS.contains(&name) {
                    continue;
                }
            }

            // Resolve THIS entity's own id from its dir basename (slug). This is
            // a free function — it cannot call the indexer's
            // `extract_entity_id_from_meta` — so we look the dir's slug up in the
            // resolution map. No resolve → can't attribute its links → skip.
            let self_slug = match entity_dir.file_name().and_then(|n| n.to_str()) {
                Some(n) => n.trim().to_lowercase(),
                None => continue,
            };
            let source_id = match resolve.get(&self_slug) {
                Some(id) => id.clone(),
                None => continue,
            };
            report.scanned_entities += 1;

            // 3. Parse wikilinks across ALL of this entity's text bodies FIRST,
            // accumulating the CURRENT link set, then reconcile in one shot.
            // VAL-005: the SAME shared file-set predicate (`is_text_bearing`) +
            // recursion as the body-index walks — so [[links]] inside nested
            // resource bodies are caught — but the ACTION here stays
            // edge-reconcile (NO embedding). `collect_indexable_files` also
            // returns media; restrict to text.
            //
            // `resolved_targets` = the distinct resolved, non-self target ids;
            // `unresolved_targets` = the distinct unresolved raw target keys.
            // Sets so two forms of the same link collapse to one edge.
            let mut resolved_targets: std::collections::HashSet<String> =
                std::collections::HashSet::new();
            let mut unresolved_targets: std::collections::HashSet<String> =
                std::collections::HashSet::new();

            for file_path in collect_indexable_files(&entity_dir) {
                if !is_text_bearing(&file_path) {
                    continue;
                }
                let content = match std::fs::read(&file_path) {
                    Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
                    Err(_) => continue, // non-fatal: skip an unreadable file
                };

                for raw_target in extract_wikilink_targets(&content) {
                    report.links_found += 1;
                    let key = raw_target.trim().to_lowercase();
                    if key.is_empty() {
                        continue;
                    }
                    match resolve.get(&key) {
                        Some(target_id) => {
                            report.links_resolved += 1;
                            // Skip self-links (no from == to edges).
                            if *target_id != source_id {
                                resolved_targets.insert(target_id.clone());
                            }
                        }
                        None => {
                            // VAL-013: SURFACE the unresolved link (raw key text)
                            // instead of dropping it — keyed countable record.
                            report.links_unresolved += 1;
                            unresolved_targets.insert(key);
                        }
                    }
                }
            }

            // 4. Per-source reconcile (VAL-013): prune THIS source's existing
            // wikilink edges (scoped — never belongs_to), then insert the
            // CURRENT set so a removed [[link]] (resolved or dangling) is gone.
            match conn.execute(prune_source_sql, rusqlite::params![source_id]) {
                Ok(_) => {}
                Err(e) => {
                    if e.to_string().contains("no such table") {
                        return Ok(report);
                    }
                    return Err(format!("wikilink reconcile prune: {}", e));
                }
            }

            for target_id in &resolved_targets {
                match conn.execute(insert_ref_sql, rusqlite::params![source_id, target_id]) {
                    Ok(_) => report.edges_inserted += conn.changes() as usize,
                    Err(e) => {
                        if e.to_string().contains("no such table") {
                            return Ok(report);
                        }
                        return Err(format!("wikilink reconcile insert: {}", e));
                    }
                }
            }
            for target_text in &unresolved_targets {
                match conn.execute(
                    insert_unresolved_sql,
                    rusqlite::params![source_id, target_text],
                ) {
                    Ok(_) => {}
                    Err(e) => {
                        if e.to_string().contains("no such table") {
                            return Ok(report);
                        }
                        return Err(format!("wikilink reconcile unresolved insert: {}", e));
                    }
                }
            }
        }
    }

    if report.edges_inserted > 0 || report.links_unresolved > 0 {
        eprintln!(
            "[indexer] wikilink→edge reconcile: scanned {} entities, found {} links ({} resolved, {} unresolved), inserted {} references edges",
            report.scanned_entities,
            report.links_found,
            report.links_resolved,
            report.links_unresolved,
            report.edges_inserted
        );
    }

    Ok(report)
}

// ── Orphan cascade prune (Phase-2 task 2f / LG-5) ────────────────────

/// Counts produced by [`reconcile_orphans`] on a single run.
///
/// `edges_pruned` = `memory_edges` rows deleted because an endpoint was a
/// prefixed PARA id (`proj_`/`area_`/`res_`/`task_`) with no backing row.
/// `tasks_unparented` = `para_tasks` rows whose dangling `project_id` was set
/// to NULL. A converged DB yields both = 0.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct OrphanReconcileReport {
    pub edges_pruned: usize,
    pub tasks_unparented: usize,
}

/// Durable, idempotent cascade prune for deleted PARA entities.
///
/// `memory_edges` has NO foreign key, so deleting an entity (e.g. a task via
/// `handle_task_delete`) leaves its edges dangling — no DB cascade fires. This
/// reconcile heals that on every reindex, and is the safety net behind the
/// per-delete-site prune (`handle_task_delete` / `deleteTask`).
///
/// TWO halves:
/// 1. **Orphan-edge prune.** Delete any `memory_edges` row where an endpoint is
///    a PREFIXED PARA id (`proj_`/`area_`/`res_`/`task_`, matched with **GLOB**
///    so the `_` is LITERAL) that resolves to NO row in any `para_*` table.
/// 2. **Orphan-task unparent.** `NULL` any `para_tasks.project_id` that points
///    at a non-existent project (the 2b FK-validate skips these; this clears the
///    dangle so they surface as unparented rather than silently broken).
///
/// SEMANTICS:
/// - **archive ≠ delete:** archived entities KEEP their `para_*` rows, so
///   `NOT IN (para ids)` is false for them — their edges are SPARED. Only
///   genuinely-gone entities are pruned.
/// - **GLOB, never LIKE:** `from_id LIKE 'res_%'` would match
///   `resource_session_logs` (`_` = wildcard) and nuke the session-logs hub's
///   edges. `from_id GLOB 'res_*'` treats `_` literally and does not.
/// - **Prefix-gated:** slug-form (`content-marketing`) and other non-prefixed
///   endpoints are a different namespace and are never touched.
/// - **Provenance-agnostic:** a dead endpoint makes the edge useless regardless
///   of `source`; there are no user/agent orphans live, but any would be pruned
///   (the entity is gone — this is delete-the-truly-dead, not the 2b
///   insert-non-clobber).
/// - **Defensive:** a missing table (minimal/test DB) → that half contributes 0,
///   swallowed, never fails the whole reconcile (mirrors `run_reconcile_insert`).
pub fn reconcile_orphans(conn: &Connection) -> Result<OrphanReconcileReport, String> {
    let mut report = OrphanReconcileReport::default();

    // 1. Orphan-edge prune — GLOB prefix gate + NOT IN (union of all para ids).
    let prune_edges_sql = "\
        WITH para_ids AS ( \
            SELECT id FROM para_projects UNION SELECT id FROM para_areas \
            UNION SELECT id FROM para_resources UNION SELECT id FROM para_tasks \
        ) \
        DELETE FROM memory_edges \
        WHERE ( (from_id GLOB 'proj_*' OR from_id GLOB 'area_*' OR from_id GLOB 'res_*' OR from_id GLOB 'task_*') \
                AND from_id NOT IN (SELECT id FROM para_ids) ) \
           OR ( (to_id   GLOB 'proj_*' OR to_id   GLOB 'area_*' OR to_id   GLOB 'res_*' OR to_id   GLOB 'task_*') \
                AND to_id   NOT IN (SELECT id FROM para_ids) )";
    report.edges_pruned = run_orphan_stmt(conn, prune_edges_sql, "orphan-edge prune")?;

    // 2. Orphan-task unparent — NULL dangling project_id (exact EXISTS, no GLOB).
    let unparent_sql = "\
        UPDATE para_tasks SET project_id = NULL \
        WHERE project_id IS NOT NULL AND project_id <> '' \
          AND NOT EXISTS (SELECT 1 FROM para_projects p WHERE p.id = para_tasks.project_id)";
    report.tasks_unparented = run_orphan_stmt(conn, unparent_sql, "orphan-task unparent")?;

    if report.edges_pruned > 0 || report.tasks_unparented > 0 {
        eprintln!(
            "[indexer] orphan cascade reconcile: pruned {} dangling edges, unparented {} orphan tasks",
            report.edges_pruned, report.tasks_unparented
        );
    }

    Ok(report)
}

/// Run one orphan reconcile DELETE/UPDATE, returning rows affected
/// (`conn.changes()`). `no such table` (minimal DB) → 0, swallowed; any other
/// error propagates so genuine SQL/schema bugs surface.
fn run_orphan_stmt(conn: &Connection, sql: &str, label: &str) -> Result<usize, String> {
    match conn.execute(sql, []) {
        Ok(_) => Ok(conn.changes() as usize),
        Err(e) => {
            let msg = e.to_string();
            if msg.contains("no such table") {
                Ok(0)
            } else {
                Err(format!("orphan reconcile ({}): {}", label, msg))
            }
        }
    }
}

// ── FTS-Only Indexer ─────────────────────────────────────────────────

/// FTS-only indexer -- indexes files into memory_chunks and memory_fts
/// WITHOUT generating embeddings. Used when fastembed is unavailable.
///
/// Same delta detection (SHA-256 hash), same chunking (chunk_markdown),
/// same cleanup logic. Only difference: skips memory_vec inserts and
/// sets model = 'none' on chunks.
pub struct FtsOnlyIndexer {
    db: Arc<Mutex<Connection>>,
}

impl FtsOnlyIndexer {
    pub fn new(db: Arc<Mutex<Connection>>) -> Self {
        Self { db }
    }

    /// Index a single file into memory_chunks and memory_fts (no vectors).
    ///
    /// `source` labels the chunk's origin (`"para"` for PARA files, `"memory"` /
    /// `"agent-memory"` for accumulated memory — Phase 3/3e).
    pub fn index_file(
        &self,
        path: &str,
        entity_id: Option<&str>,
        entity_type: &str,
        source: &str,
    ) -> Result<IndexResult, String> {
        let content = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed to read file {}: {}", path, e))?;

        let content_hash = hash_text(&content);

        // Delta check
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let existing_hash: Option<String> = conn
                .query_row(
                    "SELECT hash FROM memory_files WHERE path = ?1",
                    [path],
                    |row| row.get(0),
                )
                .ok();

            if existing_hash.as_deref() == Some(&content_hash)
                && has_derived_index_rows(&conn, path, false)?
            {
                return Ok(IndexResult {
                    chunks_created: 0,
                    chunks_deleted: 0,
                    skipped: true,
                });
            }
        }

        // Chunk (VAL-007): manifests (index.md / CLAUDE.md / notes.md) whole-file
        // (index.md strips its `---` frontmatter fence — VAL-1G); long resource
        // bodies heading-aware. Output shape unchanged.
        let config = ChunkConfig::default();
        let chunks = chunk_for_indexing(path, &content, &config);

        if chunks.is_empty() {
            return Ok(IndexResult {
                chunks_created: 0,
                chunks_deleted: 0,
                skipped: false,
            });
        }

        // Delete old chunks
        let chunks_deleted;
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

            let old_ids: Vec<String> = {
                let mut stmt = conn
                    .prepare("SELECT id FROM memory_chunks WHERE path = ?1")
                    .map_err(|e| format!("prepare: {}", e))?;
                let rows = stmt
                    .query_map([path], |row| row.get::<_, String>(0))
                    .map_err(|e| format!("query: {}", e))?;
                rows.filter_map(|r| r.ok()).collect()
            };

            chunks_deleted = old_ids.len();

            // Clean up memory_vec rows (may not exist if previously FTS-only)
            for old_id in &old_ids {
                let _ = conn.execute("DELETE FROM memory_vec WHERE id = ?1", [old_id]);
            }

            conn.execute("DELETE FROM memory_fts WHERE path = ?1", [path])
                .map_err(|e| format!("delete fts: {}", e))?;

            conn.execute("DELETE FROM memory_chunks WHERE path = ?1", [path])
                .map_err(|e| format!("delete chunks: {}", e))?;
        }

        // Insert chunks (NO embedding, NO memory_vec)
        let mut chunks_created = 0;
        let entity_id_val = entity_id.unwrap_or("");

        for chunk in &chunks {
            let chunk_id = format!(
                "chk_{}",
                &hash_text(&format!("{}:{}", path, chunk.hash))[..12]
            );

            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;

            conn.execute(
                "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, start_line, end_line, text, hash, model, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'none', datetime('now'), datetime('now'))",
                rusqlite::params![
                    chunk_id,
                    entity_id_val,
                    entity_type,
                    source,
                    path,
                    chunk.start_line as i64,
                    chunk.end_line as i64,
                    chunk.text,
                    chunk.hash,
                ],
            )
            .map_err(|e| format!("insert chunk: {}", e))?;

            conn.execute(
                "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    chunk.text,
                    chunk_id,
                    path,
                    source,
                    entity_id_val,
                    entity_type,
                    rusqlite::types::Null,
                ],
            )
            .map_err(|e| format!("insert fts: {}", e))?;

            chunks_created += 1;
        }

        // Upsert memory_files
        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            let metadata =
                std::fs::metadata(path).map_err(|e| format!("metadata {}: {}", path, e))?;
            let file_size = metadata.len() as i64;
            let mtime_ms = metadata
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);

            conn.execute(
                "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count, last_indexed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
                rusqlite::params![path, source, content_hash, mtime_ms, file_size, chunks_created as i64],
            )
            .map_err(|e| format!("upsert memory_files: {}", e))?;
        }

        Ok(IndexResult {
            chunks_created,
            chunks_deleted,
            skipped: false,
        })
    }

    /// Index all PARA files under the active Orion vault root.
    pub fn index_all_para(&self) -> Result<IndexBatchResult, String> {
        let root = get_orion_home_from_env();
        self.index_all_para_with_root(root.to_str().unwrap_or("~/Orion"))
    }

    /// Index all PARA files under a custom root.
    pub fn index_all_para_with_root(&self, root: &str) -> Result<IndexBatchResult, String> {
        let root_path = std::path::Path::new(root);
        let mut result = IndexBatchResult {
            files_indexed: 0,
            files_skipped: 0,
            total_chunks: 0,
            errors: Vec::new(),
        };

        let categories = ["Projects", "Areas", "Resources"];

        for category in &categories {
            let category_dir = root_path.join(category);
            if !category_dir.is_dir() {
                continue;
            }

            let entity_type = match *category {
                "Projects" => "project",
                "Areas" => "area",
                "Resources" => "resource",
                _ => "unknown",
            };

            let entries = std::fs::read_dir(&category_dir)
                .map_err(|e| format!("read_dir {}: {}", category_dir.display(), e))?;

            for entry in entries {
                let entry = match entry {
                    Ok(e) => e,
                    Err(e) => {
                        result.errors.push(format!("readdir entry: {}", e));
                        continue;
                    }
                };

                let entity_dir = entry.path();
                if !entity_dir.is_dir() {
                    continue;
                }

                // Skip structural subdirs (e.g. session-logs) — never index them
                // (VAL-005 req #4, parity with MemoryIndexer).
                if let Some(name) = entity_dir.file_name().and_then(|n| n.to_str()) {
                    if STRUCTURAL_SKIP_DIRS.contains(&name) {
                        continue;
                    }
                }

                let entity_id = extract_entity_id_from_dir(&entity_dir);

                // VAL-005: recurse the whole bundle subtree (was 3-file allowlist).
                for file_path in collect_indexable_files(&entity_dir) {
                    let path_str = file_path.to_string_lossy().to_string();
                    match self.index_file(&path_str, entity_id.as_deref(), entity_type, "para") {
                        Ok(index_result) => {
                            if index_result.skipped {
                                result.files_skipped += 1;
                            } else {
                                result.files_indexed += 1;
                                result.total_chunks += index_result.chunks_created;
                            }
                        }
                        Err(e) => {
                            result.errors.push(format!("{}: {}", path_str, e));
                        }
                    }
                }
            }
        }

        // Phase 3/3e: index accumulated agent + shared memory (FTS-only) so
        // `knowledge_search` can find it. Runs AFTER the PARA walk, before the
        // edge reconciles below (this indexer has no GC pass).
        self.index_memory_dirs(root_path, &mut result);

        // FK → memory_edges reconcile (Phase-2 task 2b). Insert-if-missing for
        // every FK-valid PARA relationship; never clobbers existing edges.
        // Non-fatal — mirrors the GC reconcile error handling.
        match self.db.lock() {
            Ok(conn) => {
                if let Err(e) = reconcile_para_edges(&conn) {
                    result.errors.push(format!("edge reconcile: {}", e));
                }
                // [[wikilink]] → references reconcile (Phase-2 task 2c).
                // Additive-only; never clobbers/deletes existing edges. Non-fatal.
                if let Err(e) = reconcile_wikilink_edges(&conn, root) {
                    result.errors.push(format!("wikilink reconcile: {}", e));
                }
                // Orphan cascade prune (Phase-2 task 2f). Deletes edges to gone
                // PARA entities + unparents dangling tasks; spares archived.
                // Non-fatal.
                if let Err(e) = reconcile_orphans(&conn) {
                    result.errors.push(format!("orphan reconcile: {}", e));
                }
            }
            Err(e) => result.errors.push(format!("edge reconcile DB lock: {}", e)),
        }

        Ok(result)
    }

    /// Phase 3/3e — FTS-only variant of memory-dir indexing. Walks the same
    /// sources as `MemoryIndexer::index_memory_dirs` (`.orion/agent-memory/<slug>/MEMORY.md`
    /// → `source='agent-memory'`, entity_id=slug; `.orion/memory/*.md` → `source='memory'`;
    /// `.orion/journal/*.md` → `source='journal'`; `.orion/reflections/*.md` →
    /// `source='reflection'`; `.orion/patterns/*.md` → `source='pattern'`) but
    /// routes through this indexer's vector-less `index_file`. Non-fatal: absent
    /// dirs skip silently, per-file errors push to `result.errors` and continue.
    fn index_memory_dirs(&self, root: &Path, result: &mut IndexBatchResult) {
        let orion_dir = root.join(".orion");

        // 1. Per-agent bundles: .orion/agent-memory/<slug>/MEMORY.md
        let agent_memory_dir = orion_dir.join("agent-memory");
        if let Ok(entries) = std::fs::read_dir(&agent_memory_dir) {
            for entry in entries {
                let slug_dir = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result
                            .errors
                            .push(format!("agent-memory readdir entry: {}", e));
                        continue;
                    }
                };
                if !slug_dir.is_dir() {
                    continue;
                }
                let slug = slug_dir
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| s.to_string());
                let memory_file = slug_dir.join("MEMORY.md");
                if !memory_file.is_file() {
                    continue;
                }
                let path_str = memory_file.to_string_lossy().to_string();
                match self.index_file(&path_str, slug.as_deref(), "agent-memory", "agent-memory") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 2. Shared SDK auto-memory: .orion/memory/*.md (top-level only).
        let shared_memory_dir = orion_dir.join("memory");
        if let Ok(entries) = std::fs::read_dir(&shared_memory_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result.errors.push(format!("memory readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "memory", "memory") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 3. Episodic journal: .orion/journal/*.md (top-level only).
        // Must match MemoryIndexer::index_memory_dirs so offline/FTS-only
        // rebuilds see the same compounding corpus.
        let journal_dir = orion_dir.join("journal");
        if let Ok(entries) = std::fs::read_dir(&journal_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result.errors.push(format!("journal readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "journal", "journal") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 4. Dream-cycle reflection candidates: .orion/reflections/*.md
        // (top-level only). Must match MemoryIndexer::index_memory_dirs so
        // offline/FTS-only rebuilds see staged reflection candidates too.
        let reflections_dir = orion_dir.join("reflections");
        if let Ok(entries) = std::fs::read_dir(&reflections_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result
                            .errors
                            .push(format!("reflections readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "reflection", "reflection") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }

        // 5. Dream-cycle pattern candidates: .orion/patterns/*.md
        // (top-level only). Must match MemoryIndexer::index_memory_dirs.
        let patterns_dir = orion_dir.join("patterns");
        if let Ok(entries) = std::fs::read_dir(&patterns_dir) {
            for entry in entries {
                let file_path = match entry {
                    Ok(e) => e.path(),
                    Err(e) => {
                        result.errors.push(format!("patterns readdir entry: {}", e));
                        continue;
                    }
                };
                if !file_path.is_file() {
                    continue;
                }
                let is_md = file_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false);
                if !is_md {
                    continue;
                }
                let path_str = file_path.to_string_lossy().to_string();
                match self.index_file(&path_str, None, "pattern", "pattern") {
                    Ok(r) => {
                        if r.skipped {
                            result.files_skipped += 1;
                        } else {
                            result.files_indexed += 1;
                            result.total_chunks += r.chunks_created;
                        }
                    }
                    Err(e) => result.errors.push(format!("{}: {}", path_str, e)),
                }
            }
        }
    }

    /// FTS-only directory fan-out (FIX-2 parity with [`MemoryIndexer::index_dir`]).
    ///
    /// The reindex queue enqueues a bundle DIRECTORY, not a single file. When the
    /// worker runs in FTS-only mode (no embedding service at boot — the "no
    /// network on first launch" case) this fans out over every nested indexable
    /// file via this indexer's vector-less `index_file`, then orphan-GC's any
    /// previously-indexed child whose source file is now gone. Reuses the SAME
    /// recursive walk + structural-skip + GC predicate as the full path.
    ///
    /// Returns `(files_indexed, files_skipped, files_errored)`.
    pub fn index_dir(
        &self,
        dir: &str,
        entity_type: &str,
        source: &str,
    ) -> Result<(usize, usize, usize), String> {
        let dir_path = Path::new(dir);
        let entity_id = extract_entity_id_from_dir(dir_path);

        let mut indexed = 0usize;
        let mut skipped = 0usize;
        let mut errored = 0usize;

        for file_path in collect_indexable_files(dir_path) {
            let path_str = file_path.to_string_lossy().to_string();
            match self.index_file(&path_str, entity_id.as_deref(), entity_type, source) {
                Ok(res) if res.skipped => skipped += 1,
                Ok(_) => indexed += 1,
                Err(e) => {
                    errored += 1;
                    eprintln!("[fts-indexer] index_dir {}: {}", path_str, e);
                }
            }
        }

        {
            let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
            if let Err(e) = gc_orphaned_chunks_under_conn(&conn, dir) {
                eprintln!("[fts-indexer] index_dir GC {}: {}", dir, e);
            }
        }

        Ok((indexed, skipped, errored))
    }

    /// FTS-only prefix prune (FIX-2 parity with [`MemoryIndexer::prune_under_prefix`]).
    /// Routes through the SAME shared, separator-anchored, vec0-aware prune.
    pub fn prune_under_prefix(&self, prefix: &str) -> Result<usize, String> {
        let conn = self.db.lock().map_err(|e| format!("DB lock: {}", e))?;
        prune_under_prefix_conn(&conn, prefix)
    }
}

/// Extract entity_id from a PARA entity directory's manifest (shared by both
/// indexers).
///
/// Supports BOTH manifest layouts (T4 — ISS-20260430-148):
///   1. The migration-0054 bundle manifest `<dir>/index.md` (`--- yaml ---`
///      fence + markdown body), and
///   2. The legacy `<dir>/_meta.yaml` (fenceless whole-file YAML).
///
/// Both are fed to the format-agnostic [`extract_entity_id`] (which routes
/// through the block-aware `read_manifest`, parsing the fence-only for index.md
/// and whole-file for _meta.yaml). `index.md` is tried FIRST because it is the
/// current PARA layout; `_meta.yaml` is the legacy fallback. Returns `None` when
/// neither manifest exists or carries a usable `id`.
///
/// Note: this is a FORWARD fix — existing `memory_chunks.entity_id` rows stay
/// blank until a reindex (an approval-gated follow-up). The Explore-page
/// edge-graph node source (memory.rs `memory_graph_snapshot_impl`) does NOT
/// depend on this and is unaffected.
fn extract_entity_id_from_dir(entity_dir: &std::path::Path) -> Option<String> {
    // 1. Bundle manifest (migration-0054 layout): <dir>/index.md.
    let index_path = entity_dir.join("index.md");
    if index_path.is_file() {
        if let Ok(content) = std::fs::read_to_string(&index_path) {
            if let Some(id) = extract_entity_id(&content) {
                return Some(id);
            }
        }
    }

    // 2. Legacy manifest: <dir>/_meta.yaml.
    let meta_path = entity_dir.join("_meta.yaml");
    if meta_path.is_file() {
        if let Ok(content) = std::fs::read_to_string(&meta_path) {
            if let Some(id) = extract_entity_id(&content) {
                return Some(id);
            }
        }
    }

    None
}

/// Extract the manifest's `id` field, supporting BOTH manifest formats.
///
/// Routes through the block-aware [`crate::para::frontmatter::read_manifest`]:
/// a legacy `_meta.yaml` (no fence) parses whole-file, a new `index.md`
/// (`---` fence + markdown body) parses the FENCE ONLY — so a body line like
/// `id: not-the-id` can never be mis-read as the entity id. Returns `None` on
/// parse error or a missing/empty/non-string `id` (preserving the prior
/// None-on-missing behavior of the line-scan it replaces).
fn extract_entity_id(meta_yaml: &str) -> Option<String> {
    let value = crate::para::frontmatter::read_manifest(meta_yaml).ok()?;
    let id = value.get("id").and_then(|v| v.as_str())?.trim();
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}

/// Resolve the PARA bundle directory and entity_type for a chunk's source path.
///
/// A PARA entity lives at `<vault>/<Category>/<slug>/` (Projects/Areas/Resources).
/// Given any file path beneath such a bundle (the `index.md` manifest itself or
/// a nested body file), return that `<...>/<Category>/<slug>` directory plus the
/// lowercase-singular entity_type. Returns `None` when the path is not under a
/// PARA category or has no slug segment after the category (e.g. a top-level
/// `Resources/session-logs/...` structural file).
fn resolve_bundle_dir(file_path: &str) -> Option<(PathBuf, &'static str)> {
    let comps: Vec<std::path::Component> = Path::new(file_path).components().collect();
    for (i, comp) in comps.iter().enumerate() {
        if let std::path::Component::Normal(seg) = comp {
            let entity_type = match seg.to_str()? {
                "Projects" => "project",
                "Areas" => "area",
                "Resources" => "resource",
                _ => continue,
            };
            // The slug is the component immediately after the category dir.
            if matches!(comps.get(i + 1), Some(std::path::Component::Normal(_))) {
                let dir: PathBuf = comps[..=i + 1].iter().collect();
                return Some((dir, entity_type));
            }
            return None;
        }
    }
    None
}

/// Phase 2 (PLAN-restructuring-remediation-2026-06-29) — one-time `entity_id`
/// backfill.
///
/// The indexer's `index.md`-first entity-id resolution
/// ([`extract_entity_id_from_dir`]) is forward-only: `memory_chunks` written
/// before that fix kept a blank `entity_id`, so `knowledge_search` +
/// `includeRelated` could not key neighbor lookups on `hits[0].entityId`. This
/// stamps `entity_id` (and a missing `entity_type`) on every blank PARA chunk by
/// re-reading its bundle manifest — WITHOUT a destructive index wipe.
///
/// Idempotent and non-destructive: only rows with a blank `entity_id` are
/// touched (the `WHERE` guards re-running), and a chunk whose bundle has no
/// resolvable manifest `id` (or whose source file is gone) is left blank. Each
/// bundle manifest is read at most once via the dir cache. Returns the number of
/// chunks stamped.
pub fn backfill_entity_ids(conn: &Connection) -> Result<usize, String> {
    // Collect the blank-entity_id PARA chunks up front so the connection is free
    // for the UPDATE transaction below (no borrow overlap with the prepared stmt).
    let pending: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, path FROM memory_chunks \
                 WHERE source = 'para' \
                   AND (entity_id IS NULL OR entity_id = '') \
                   AND path IS NOT NULL AND path != ''",
            )
            .map_err(|e| format!("backfill prepare: {}", e))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| format!("backfill query: {}", e))?;
        rows.filter_map(Result::ok).collect()
    };
    if pending.is_empty() {
        return Ok(0);
    }

    // Cache bundle-dir → (resolved id, entity_type) so each manifest is read once.
    let mut dir_cache: std::collections::HashMap<PathBuf, (Option<String>, &'static str)> =
        std::collections::HashMap::new();

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("backfill begin txn: {}", e))?;
    let mut updated = 0usize;
    for (chunk_id, path) in pending {
        let Some((bundle_dir, entity_type)) = resolve_bundle_dir(&path) else {
            continue;
        };
        let entry = dir_cache
            .entry(bundle_dir.clone())
            .or_insert_with(|| (extract_entity_id_from_dir(&bundle_dir), entity_type));
        if let Some(entity_id) = entry.0.clone() {
            updated += tx
                .execute(
                    "UPDATE memory_chunks \
                     SET entity_id = ?1, \
                         entity_type = COALESCE(NULLIF(entity_type, ''), ?2), \
                         updated_at = datetime('now') \
                     WHERE id = ?3 AND (entity_id IS NULL OR entity_id = '')",
                    rusqlite::params![entity_id, entry.1, chunk_id],
                )
                .map_err(|e| format!("backfill update {}: {}", chunk_id, e))?;
        }
    }
    tx.commit().map_err(|e| format!("backfill commit: {}", e))?;
    Ok(updated)
}

/// Phase 4 (PLAN-restructuring-remediation-2026-06-29) — reindex-completeness
/// diagnostic. Returns `(blank, total)` for `source='para'` chunks: how many
/// carry a blank `entity_id` out of all PARA chunks. Cheap (two COUNTs); safe to
/// call on every boot.
pub fn entity_id_completeness(conn: &Connection) -> Result<(i64, i64), String> {
    let total: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks WHERE source = 'para'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("completeness total: {}", e))?;
    let blank: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_chunks \
             WHERE source = 'para' AND (entity_id IS NULL OR entity_id = '')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("completeness blank: {}", e))?;
    Ok((blank, total))
}

/// Warn threshold for the blank-`entity_id` ratio among PARA chunks. A stable
/// ~25% blank tail is EXPECTED post-backfill (structural
/// `Resources/session-logs|contacts|media` + manifest-less bundles with no
/// `id`), so the threshold sits well above that floor — it only fires when a new
/// producer regresses to writing blank entity_ids, or the backfill never ran.
pub const ENTITY_ID_BLANK_WARN_RATIO: f64 = 0.40;

/// Pure ratio gate (testable without a DB): is `blank / total` strictly above
/// `threshold`? A 0-total vault is healthy (nothing to stamp).
pub fn entity_id_blank_ratio_exceeds(blank: i64, total: i64, threshold: f64) -> bool {
    total > 0 && (blank as f64 / total as f64) > threshold
}

/// Boot-path diagnostic: log the PARA `entity_id` completeness and WARN when the
/// blank ratio exceeds [`ENTITY_ID_BLANK_WARN_RATIO`] (a regression signal — the
/// graph silently loses `knowledge_search`+`includeRelated` neighbors). Fully
/// non-fatal: any error is swallowed with a log so it can never break boot.
pub fn report_entity_id_completeness(conn: &Connection) {
    match entity_id_completeness(conn) {
        Ok((blank, total)) => {
            if entity_id_blank_ratio_exceeds(blank, total, ENTITY_ID_BLANK_WARN_RATIO) {
                let pct = (blank as f64 / total as f64) * 100.0;
                eprintln!(
                    "[memory] WARN reindex-completeness: {}/{} PARA chunks ({:.0}%) have a blank \
                     entity_id (> {:.0}% threshold) — knowledge_search+includeRelated will surface \
                     few graph neighbors; a producer may be writing blank entity_ids or the \
                     Phase-2 backfill did not run.",
                    blank,
                    total,
                    pct,
                    ENTITY_ID_BLANK_WARN_RATIO * 100.0
                );
            }
        }
        Err(e) => eprintln!(
            "[memory] reindex-completeness check failed (non-fatal): {}",
            e
        ),
    }
}

/// The three PARA MANIFEST filenames — short, structured files that describe an
/// entity (or carry behavioral context). These are indexed WHOLE-FILE (one
/// chunk, modulo the size fallback) and are NEVER heading-split (VAL-007),
/// because they are not long prose bodies and a heading split would scatter a
/// tiny manifest across meaningless fragments.
///
/// Decision rule for manifest-vs-body is purely by filename (case-insensitive,
/// cross-platform): a file IS a manifest iff its name matches one of these.
/// Every OTHER text-bearing file (papers, articles, nested notes, ...) is a
/// long resource BODY and is chunked heading-aware.
const MANIFEST_FILENAMES: [&str; 3] = ["index.md", "claude.md", "notes.md"];

/// Is `path` one of the 3 PARA manifest files (index.md / CLAUDE.md / notes.md)?
///
/// Case-insensitive filename match — this is the single, explicit
/// manifest-vs-body discriminator used by [`chunk_for_indexing`] (VAL-007).
fn is_manifest_file(path: &str) -> bool {
    Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase())
        .map(|n| MANIFEST_FILENAMES.contains(&n.as_str()))
        .unwrap_or(false)
}

/// Derive the text that should be CHUNKED+INDEXED for a given file.
///
/// For an `index.md` PARA manifest (the `--- yaml --- <markdown body>` shape),
/// the leading `---` frontmatter fence is split off via the block-aware
/// [`crate::para::frontmatter::split_frontmatter`] and ONLY the markdown body is
/// returned — so YAML manifest keys like `id:`/`type:` are never indexed as
/// prose (VAL-1G). When `index.md` has no frontmatter fence, `split_frontmatter`
/// returns the whole file as the body, so the file is indexed verbatim.
///
/// For every OTHER indexable file (CLAUDE.md, notes.md, long resource bodies,
/// ...) the content is returned UNCHANGED — no frontmatter split — exactly as it
/// was indexed before.
fn chunk_content_for_path(path: &str, content: &str) -> String {
    let is_index_md = Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case("index.md"))
        .unwrap_or(false);

    if is_index_md {
        crate::para::frontmatter::split_frontmatter(content).body
    } else {
        content.to_string()
    }
}

/// Chunk a file for indexing, deciding manifest-vs-body strategy (VAL-007).
///
/// - **Manifests** (`index.md` / `CLAUDE.md` / `notes.md`, see
///   [`is_manifest_file`]) are chunked WHOLE-FILE via [`chunk_markdown`] — the
///   established behavior. `index.md` additionally has its frontmatter fence
///   stripped first (via [`chunk_content_for_path`], preserving VAL-1G). A short
///   manifest is therefore one chunk; the size-based fallback still applies for
///   the rare large manifest.
/// - **Long resource bodies** (every OTHER text-bearing file: papers, articles,
///   nested `.md` notes, ...) are chunked HEADING-AWARE via
///   [`chunk_markdown_headings`], so a search hit lands on the right section with
///   its heading attached. Sections larger than the size budget sub-split via
///   the same size-based fallback inside `chunk_markdown_headings`.
///
/// `.txt` and other non-markdown bodies degrade gracefully: with no headings,
/// `chunk_markdown_headings` treats the file as a single section and falls back
/// to the size-based chunker — i.e. identical to the old behavior for those.
///
/// The output shape (`Vec<MemoryChunk>`) is unchanged from what the call sites
/// previously got from `chunk_markdown`, so embedding / storage is compatible.
fn chunk_for_indexing(path: &str, content: &str, config: &ChunkConfig) -> Vec<MemoryChunk> {
    if is_manifest_file(path) {
        // Manifest: whole-file (frontmatter-stripped for index.md), as before.
        let chunk_input = chunk_content_for_path(path, content);
        chunk_markdown(&chunk_input, config)
    } else {
        // Long resource body: heading-aware.
        chunk_markdown_headings(content, config)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_entity_id_basic() {
        let yaml = "id: proj_orion\ntitle: Orion Agent";
        assert_eq!(extract_entity_id(yaml), Some("proj_orion".to_string()));
    }

    #[test]
    fn extract_entity_id_missing() {
        let yaml = "title: Something\nstatus: active";
        assert_eq!(extract_entity_id(yaml), None);
    }

    #[test]
    fn extract_entity_id_with_spaces() {
        let yaml = "id:   area_health  \ntitle: Health";
        assert_eq!(extract_entity_id(yaml), Some("area_health".to_string()));
    }

    // ── VAL-1B: both-format manifest reader routing ─────────────────────

    /// (c) BOTH-FORMAT: a fenceless legacy `_meta.yaml` still parses
    /// identically to the old line-scan.
    #[test]
    fn extract_entity_id_legacy_meta_yaml() {
        let yaml = "id: proj_legacy\nname: Legacy Project\nstatus: active";
        assert_eq!(extract_entity_id(yaml), Some("proj_legacy".to_string()));
    }

    /// (b) A full `index.md` parses the id from the FRONTMATTER FENCE.
    #[test]
    fn extract_entity_id_index_md_reads_fence() {
        let index_md =
            "---\nid: proj_real\nname: Real Project\n---\n# Heading\n\nBody paragraph.\n";
        assert_eq!(extract_entity_id(index_md), Some("proj_real".to_string()));
    }

    /// (a) CORRUPTION GUARD — a body line `id: NOT-this` must NEVER be
    /// returned. The fence id wins; the body is never scanned.
    #[test]
    fn extract_entity_id_body_id_never_returned() {
        let index_md = "---\nid: proj_correct\nname: Demo\n---\n# Notes\n\nExample frontmatter to avoid:\n\n    id: proj_WRONG\n\nMore body text.\n";
        assert_eq!(
            extract_entity_id(index_md),
            Some("proj_correct".to_string()),
            "body `id:` must never leak"
        );
    }

    /// A fenced manifest with NO `id` in the frontmatter returns None even
    /// when the body contains an `id:` line.
    #[test]
    fn extract_entity_id_index_md_no_fence_id_with_body_id() {
        let index_md = "---\nname: NoId Project\n---\n# Body\n\nid: proj_BODY\n";
        assert_eq!(extract_entity_id(index_md), None);
    }

    // ── ISS-20260430-148 T4: extract_entity_id_from_dir reads BOTH manifests ──

    /// A bundle dir with `index.md` (migration-0054 layout, NO _meta.yaml)
    /// resolves its entity_id from the index.md frontmatter fence.
    #[test]
    fn extract_entity_id_from_dir_reads_index_md() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(
            dir.path().join("index.md"),
            "---\nid: proj_bundle\nname: Bundle Project\n---\n# Body\n\nProse here.\n",
        )
        .expect("write index.md");
        assert_eq!(
            extract_entity_id_from_dir(dir.path()),
            Some("proj_bundle".to_string()),
            "index.md manifest id must resolve"
        );
    }

    /// A legacy dir with only `_meta.yaml` (no index.md) still resolves its
    /// entity_id (back-compat preserved).
    #[test]
    fn extract_entity_id_from_dir_reads_legacy_meta_yaml() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(
            dir.path().join("_meta.yaml"),
            "id: area_legacy\nname: Legacy Area\nstatus: active\n",
        )
        .expect("write _meta.yaml");
        assert_eq!(
            extract_entity_id_from_dir(dir.path()),
            Some("area_legacy".to_string()),
            "legacy _meta.yaml id must still resolve"
        );
    }

    /// index.md takes precedence over _meta.yaml when both exist.
    #[test]
    fn extract_entity_id_from_dir_index_md_wins_over_meta() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(
            dir.path().join("index.md"),
            "---\nid: res_new\n---\nBody.\n",
        )
        .expect("write index.md");
        std::fs::write(dir.path().join("_meta.yaml"), "id: res_old\n").expect("write _meta.yaml");
        assert_eq!(
            extract_entity_id_from_dir(dir.path()),
            Some("res_new".to_string()),
            "index.md must win over legacy _meta.yaml"
        );
    }

    /// A dir with neither manifest (or an id-less one) returns None.
    #[test]
    fn extract_entity_id_from_dir_none_when_no_manifest() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert_eq!(extract_entity_id_from_dir(dir.path()), None);
    }

    /// `resolve_bundle_dir` maps a file path under a PARA category to its
    /// `<Category>/<slug>` bundle dir + entity_type, and returns None off-PARA.
    #[test]
    fn resolve_bundle_dir_maps_para_paths() {
        let (dir, ty) = resolve_bundle_dir("/v/Projects/demo/notes/x.md").expect("under Projects");
        assert_eq!(dir, std::path::PathBuf::from("/v/Projects/demo"));
        assert_eq!(ty, "project");
        assert_eq!(
            resolve_bundle_dir("/v/Areas/health/index.md").map(|(_, t)| t),
            Some("area")
        );
        // Category with no slug segment after it → None.
        assert!(resolve_bundle_dir("/v/Resources").is_none());
        // Not under any PARA category → None.
        assert!(resolve_bundle_dir("/tmp/notes.md").is_none());
    }

    /// Phase-2 backfill stamps `entity_id`/`entity_type` on a blank PARA chunk
    /// from its bundle manifest, leaves non-PARA chunks untouched, and is
    /// idempotent on a second run.
    #[test]
    fn backfill_entity_ids_stamps_blank_para_chunks() {
        crate::memory::schema::register_sqlite_vec();
        let conn = Connection::open_in_memory().expect("open in-memory DB");
        // ensure_memory_tables records its version into schema_migrations but does
        // NOT create that table — the production DbState owns it. Mirror that here.
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            [],
        )
        .expect("create schema_migrations");
        crate::memory::schema::ensure_memory_tables(&conn).expect("ensure memory tables");

        // A real bundle on disk: <root>/Projects/demo/index.md carrying an id.
        let root = tempfile::tempdir().expect("tempdir");
        let bundle = root.path().join("Projects").join("demo");
        std::fs::create_dir_all(&bundle).expect("mkdir bundle");
        std::fs::write(bundle.join("index.md"), "---\nid: proj_demo\n---\nBody.\n")
            .expect("write index.md");
        let chunk_path = bundle.join("index.md").to_string_lossy().to_string();

        // (a) blank-entity_id PARA chunk under the bundle → should be stamped.
        conn.execute(
            "INSERT INTO memory_chunks (id, source, path, text, hash) \
             VALUES ('c_para', 'para', ?1, 'body', 'h1')",
            rusqlite::params![chunk_path],
        )
        .expect("insert para chunk");
        // (b) a non-PARA chunk → must stay blank (source filter).
        conn.execute(
            "INSERT INTO memory_chunks (id, source, path, text, hash) \
             VALUES ('c_other', 'session', '/tmp/notes.md', 'note', 'h2')",
            [],
        )
        .expect("insert non-para chunk");

        let stamped = backfill_entity_ids(&conn).expect("backfill");
        assert_eq!(stamped, 1, "exactly the one blank PARA chunk is stamped");

        let para: (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT entity_id, entity_type FROM memory_chunks WHERE id='c_para'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("read c_para");
        assert_eq!(para.0.as_deref(), Some("proj_demo"));
        assert_eq!(para.1.as_deref(), Some("project"));

        let other: Option<String> = conn
            .query_row(
                "SELECT entity_id FROM memory_chunks WHERE id='c_other'",
                [],
                |r| r.get(0),
            )
            .expect("read c_other");
        assert!(
            other.as_deref().unwrap_or("").is_empty(),
            "non-PARA chunk must stay blank"
        );

        // Idempotent: no blank PARA chunks remain → second run stamps nothing.
        assert_eq!(backfill_entity_ids(&conn).expect("re-run"), 0);
    }

    // ── Phase 4: reindex-completeness guard ───────────────────────────────

    #[test]
    fn entity_id_blank_ratio_exceeds_gates() {
        // Strictly-above semantics; 0-total is healthy.
        assert!(entity_id_blank_ratio_exceeds(5, 10, 0.40)); // 50% > 40%
        assert!(!entity_id_blank_ratio_exceeds(4, 10, 0.40)); // 40% not > 40%
        assert!(!entity_id_blank_ratio_exceeds(0, 0, 0.40)); // empty vault = healthy
        assert!(!entity_id_blank_ratio_exceeds(0, 100, 0.40)); // fully stamped
    }

    #[test]
    fn entity_id_completeness_counts_blank_and_total() {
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

        // 2 blank PARA + 1 stamped PARA + 1 non-PARA (must be ignored).
        for (id, src, eid) in [
            ("p1", "para", ""),
            ("p2", "para", ""),
            ("p3", "para", "proj_x"),
            ("s1", "session", ""),
        ] {
            conn.execute(
                "INSERT INTO memory_chunks (id, source, entity_id, path, text, hash) \
                 VALUES (?1, ?2, ?3, '/x', 't', ?1)",
                rusqlite::params![id, src, eid],
            )
            .expect("insert chunk");
        }

        let (blank, total) = entity_id_completeness(&conn).expect("completeness");
        assert_eq!(total, 3, "only the 3 PARA chunks count");
        assert_eq!(blank, 2, "2 of the PARA chunks are blank");
        assert!(entity_id_blank_ratio_exceeds(blank, total, 0.40)); // 66% > 40%
    }

    // ── VAL-1G: index.md BODY-only chunking + indexable-set swap ──────────

    /// (a) An `index.md` is chunked from its BODY only: a frontmatter
    /// `id: secret-id` key must NOT appear in any indexed chunk text, while a
    /// body sentence DOES. Exercises the SAME `chunk_markdown` production uses.
    #[test]
    fn index_md_chunks_body_only_frontmatter_not_indexed() {
        let index_md = "---\nid: secret-id\ntype: project\nname: Demo Project\n---\n# Orion Agent\n\nThis is the body sentence that must be indexed.\n";

        // Derive the chunk input exactly as the indexer does, then chunk it.
        let chunk_input = chunk_content_for_path("/vault/Projects/demo/index.md", index_md);
        let config = ChunkConfig::default();
        let chunks = chunk_markdown(&chunk_input, &config);

        let all_chunk_text: String = chunks
            .iter()
            .map(|c| c.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");

        assert!(
            all_chunk_text.contains("This is the body sentence that must be indexed."),
            "body prose must be indexed; got: {all_chunk_text:?}"
        );
        assert!(
            !all_chunk_text.contains("secret-id"),
            "frontmatter `id: secret-id` must NOT appear in indexed chunk text; got: {all_chunk_text:?}"
        );
        assert!(
            !all_chunk_text.contains("type: project"),
            "frontmatter keys must NOT appear in indexed chunk text; got: {all_chunk_text:?}"
        );
    }

    /// (b) The PARA-walk FILE-SELECTION rule (`is_text_bearing`, VAL-005)
    /// accepts the legacy allowlist files (index.md / CLAUDE.md / notes.md) and
    /// still REJECTS `_meta.yaml` (VAL-1G — structural manifest, dedicated parse
    /// path). A regression that re-includes `_meta.yaml` (or drops `.md`) fails
    /// here.
    #[test]
    fn indexable_set_is_index_md_not_meta_yaml() {
        use std::path::Path;
        // Legacy allowlist files still selected by the predicate.
        assert!(
            is_text_bearing(Path::new("/v/Projects/demo/index.md")),
            "index.md must be indexable"
        );
        assert!(
            is_text_bearing(Path::new("/v/Projects/demo/CLAUDE.md")),
            "CLAUDE.md must be indexable"
        );
        assert!(
            is_text_bearing(Path::new("/v/Projects/demo/notes.md")),
            "notes.md must be indexable"
        );
        // VAL-1G: _meta.yaml must NOT be indexable as prose.
        assert!(
            !is_text_bearing(Path::new("/v/Projects/demo/_meta.yaml")),
            "_meta.yaml must NOT be indexable (VAL-1G)"
        );
        assert!(
            !is_text_bearing(Path::new("/v/Projects/demo/log.md")),
            "log.md must be skipped by default for Vault Index Maintenance policy"
        );
    }

    /// `chunk_content_for_path` leaves NON-index.md files unchanged (no
    /// frontmatter split for CLAUDE.md / notes.md) — verbatim, as before.
    #[test]
    fn non_index_md_files_chunk_verbatim() {
        let claude_md = "---\nfoo: bar\n---\n# CLAUDE\n\nbody line\n";
        // CLAUDE.md has no frontmatter contract — index the WHOLE file unchanged.
        assert_eq!(
            chunk_content_for_path("/vault/Projects/demo/CLAUDE.md", claude_md),
            claude_md,
            "CLAUDE.md must be indexed verbatim — no frontmatter split"
        );

        let notes_md = "# Notes\n\nplain note body\n";
        assert_eq!(
            chunk_content_for_path("/vault/Projects/demo/notes.md", notes_md),
            notes_md,
            "notes.md must be indexed verbatim"
        );
    }

    /// An `index.md` with NO frontmatter fence is indexed verbatim (the
    /// split_frontmatter `body` is the whole file when there is no fence).
    #[test]
    fn index_md_without_fence_chunks_whole_file() {
        let index_md = "# Just a heading\n\nNo frontmatter here.\n";
        assert_eq!(
            chunk_content_for_path("/vault/Projects/demo/index.md", index_md),
            index_md,
            "fenceless index.md must index verbatim"
        );
    }

    // ── VAL-007: heading-aware bodies vs whole-file manifests ─────────────

    /// `is_manifest_file` recognises exactly the 3 manifest names
    /// (case-insensitive) and nothing else.
    #[test]
    fn is_manifest_file_matches_only_the_three() {
        assert!(is_manifest_file("/v/Projects/demo/index.md"));
        assert!(is_manifest_file("/v/Projects/demo/CLAUDE.md"));
        assert!(is_manifest_file("/v/Projects/demo/Notes.md")); // case-insensitive
        assert!(!is_manifest_file("/v/Resources/papers/transformers.md"));
        assert!(!is_manifest_file("/v/Resources/papers/readme.md"));
        assert!(!is_manifest_file("/v/Areas/health/journal.txt"));
    }

    /// (b) A manifest (`index.md`) remains WHOLE-FILE: a multi-heading manifest
    /// is NOT heading-split — it produces a single chunk via `chunk_for_indexing`
    /// (frontmatter stripped, body kept whole). This is the VAL-007 guard for
    /// "index.md manifests remain whole-file".
    #[test]
    fn manifest_index_md_stays_whole_file_not_heading_split() {
        // A manifest WITH multiple headings — if heading-split were applied it
        // would yield >1 chunk. Whole-file must yield exactly one.
        let index_md = "---\nid: proj_x\ntype: project\n---\n# Overview\n\nLine one.\n\n## Status\n\nLine two.\n\n## Next\n\nLine three.\n";
        let config = ChunkConfig::default();
        let chunks = chunk_for_indexing("/vault/Projects/demo/index.md", index_md, &config);

        assert_eq!(
            chunks.len(),
            1,
            "index.md manifest must be a single whole-file chunk, got {} chunk(s): {:?}",
            chunks.len(),
            chunks.iter().map(|c| &c.text).collect::<Vec<_>>()
        );
        let text = &chunks[0].text;
        // All headings present in the ONE chunk (whole-file).
        assert!(text.contains("# Overview"));
        assert!(text.contains("## Status"));
        assert!(text.contains("## Next"));
        // Frontmatter still stripped (VAL-1G preserved through the manifest path).
        assert!(
            !text.contains("id: proj_x"),
            "frontmatter must not be indexed"
        );
        assert!(
            !text.contains("type: project"),
            "frontmatter must not be indexed"
        );
    }

    /// CLAUDE.md and notes.md manifests also stay whole-file (no heading split),
    /// even with multiple headings.
    #[test]
    fn manifest_claude_and_notes_stay_whole_file() {
        let config = ChunkConfig::default();

        let claude_md =
            "# Project Context\n\nDo X.\n\n## Conventions\n\nUse Y.\n\n## Gotchas\n\nAvoid Z.\n";
        let claude_chunks =
            chunk_for_indexing("/vault/Projects/demo/CLAUDE.md", claude_md, &config);
        assert_eq!(claude_chunks.len(), 1, "CLAUDE.md must stay whole-file");
        assert!(claude_chunks[0].text.contains("## Conventions"));

        let notes_md = "# Notes\n\nAlpha.\n\n## More\n\nBeta.\n";
        let notes_chunks = chunk_for_indexing("/vault/Projects/demo/notes.md", notes_md, &config);
        assert_eq!(notes_chunks.len(), 1, "notes.md must stay whole-file");
    }

    /// (a) A long resource BODY (NOT a manifest) is chunked HEADING-AWARE: a
    /// multi-heading document produces one chunk per heading section, with the
    /// heading text present in its own chunk.
    #[test]
    fn long_resource_body_is_heading_split() {
        let body = "\
# Abstract

We study heading-aware chunking.

## Background

Prior work used fixed-size windows.

## Method

We split at heading boundaries.

## Conclusion

Heading-aware chunking improves recall.";
        let config = ChunkConfig::default();
        let chunks = chunk_for_indexing("/vault/Resources/papers/chunking.md", body, &config);

        assert_eq!(
            chunks.len(),
            4,
            "a 4-heading resource body must heading-split into 4 chunks, got {}",
            chunks.len()
        );
        assert!(chunks[0].text.contains("# Abstract"));
        assert!(chunks[1].text.contains("## Background"));
        assert!(chunks[2].text.contains("## Method"));
        assert!(chunks[3].text.contains("## Conclusion"));
        // Cross-section bleed guard.
        assert!(!chunks[0]
            .text
            .contains("Prior work used fixed-size windows."));
    }

    /// A `.txt` body (no markdown headings) degrades to size-based chunking — a
    /// short one yields a single chunk, identical to the old behavior.
    #[test]
    fn txt_body_without_headings_is_single_chunk_when_small() {
        let txt = "Just a plain text note with no headings whatsoever.";
        let config = ChunkConfig::default();
        let chunks = chunk_for_indexing("/vault/Areas/health/journal.txt", txt, &config);
        assert_eq!(chunks.len(), 1, ".txt body without headings = one chunk");
        assert!(chunks[0].text.contains("plain text note"));
    }

    // ── VAL-0B: existence-based orphan-GC reconcile ──────────────────────

    use std::sync::{Arc, Mutex};

    /// Build an in-memory DB with the FULL real memory schema (incl. the `vec0`
    /// `memory_vec` virtual table + the `fts5` `memory_fts` table). Because the
    /// test binary links `sqlite-vec`, this exercises the SAME tables production
    /// deletes from — no mock.
    fn setup_indexer_db() -> Arc<Mutex<Connection>> {
        crate::memory::schema::register_sqlite_vec();
        let conn = Connection::open_in_memory().expect("open in-memory DB");
        // ensure_memory_tables records its version into schema_migrations but does
        // NOT create that table — the production DbState owns it. Mirror that here.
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

    /// Insert one chunk + its vec0 row + fts row + memory_files row for `path`.
    fn seed_chunk(conn: &Connection, id: &str, path: &str) {
        conn.execute(
            "INSERT INTO memory_chunks (id, source, path, text, hash) \
             VALUES (?1, 'para', ?2, 'body text', ?3)",
            rusqlite::params![id, path, id],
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

        conn.execute(
            "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count) \
             VALUES (?1, 'para', ?2, 0, 0, 1)",
            rusqlite::params![path, id],
        )
        .expect("insert memory_files");
    }

    fn count(conn: &Connection, sql: &str, path: &str) -> i64 {
        conn.query_row(sql, [path], |r| r.get(0)).unwrap_or(-1)
    }

    fn rows_for_path(conn: &Connection, path: &str) -> (i64, i64, i64, i64) {
        // memory_vec is keyed by chunk id, so join through memory_chunks-known ids.
        let chunks = count(
            conn,
            "SELECT COUNT(*) FROM memory_chunks WHERE path = ?1",
            path,
        );
        let fts = count(
            conn,
            "SELECT COUNT(*) FROM memory_fts WHERE path = ?1",
            path,
        );
        let files = count(
            conn,
            "SELECT COUNT(*) FROM memory_files WHERE path = ?1",
            path,
        );
        let vecs = conn
            .query_row(
                "SELECT COUNT(*) FROM memory_vec WHERE id IN \
                 (SELECT id FROM memory_chunks WHERE path = ?1)",
                [path],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        (chunks, fts, files, vecs)
    }

    // ---- Pure-helper exhaustive tests (footgun guard) ----

    #[test]
    fn val0b_decision_present_file_skips() {
        // (a) file present (regular file) → Skip
        let tmp = std::env::temp_dir().join(format!("val0b-present-{}.md", std::process::id()));
        std::fs::write(&tmp, b"hi").unwrap();
        let probe = std::fs::symlink_metadata(&tmp);
        assert_eq!(reconcile_decision(&probe), ReconcileDecision::Skip);
        let _ = std::fs::remove_file(&tmp);
    }

    #[test]
    fn val0b_decision_absent_file_deletes() {
        // (b) file absent (unambiguous NotFound) → Delete
        let missing = std::env::temp_dir().join(format!(
            "val0b-absent-{}-does-not-exist.md",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&missing); // ensure gone
        let probe = std::fs::symlink_metadata(&missing);
        assert!(probe.is_err(), "precondition: path must not exist");
        assert_eq!(reconcile_decision(&probe), ReconcileDecision::Delete);
    }

    #[test]
    fn val0b_decision_became_directory_deletes() {
        // resolved UNAMBIGUOUSLY but no longer a regular file → Delete
        let dir = std::env::temp_dir().join(format!("val0b-dir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let probe = std::fs::symlink_metadata(&dir);
        assert!(probe.as_ref().map(|m| m.is_dir()).unwrap_or(false));
        assert_eq!(reconcile_decision(&probe), ReconcileDecision::Delete);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn val0b_decision_skip_on_error() {
        // (c) symlink_metadata Err that is NOT NotFound → Skip (never delete-on-error).
        let probe: std::io::Result<std::fs::Metadata> =
            Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
        assert_eq!(reconcile_decision(&probe), ReconcileDecision::Skip);

        // Also explicitly: an Interrupted/IO error must Skip.
        let probe2: std::io::Result<std::fs::Metadata> =
            Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
        assert_eq!(reconcile_decision(&probe2), ReconcileDecision::Skip);
    }

    /// Footgun proof: there is no API by which "not seen during a walk" maps to a
    /// delete. The decision function ONLY accepts a per-path filesystem probe.
    /// A path that is absent-from-any-set but present-on-disk must Skip.
    #[test]
    fn val0b_no_seen_set_path_to_delete() {
        let tmp =
            std::env::temp_dir().join(format!("val0b-liveunindexed-{}.md", std::process::id()));
        std::fs::write(&tmp, b"intentionally unindexed live file").unwrap();
        // Even though this path would never appear in a forward-walk seen-set,
        // the existence probe keeps it.
        let probe = std::fs::symlink_metadata(&tmp);
        assert_eq!(reconcile_decision(&probe), ReconcileDecision::Skip);
        let _ = std::fs::remove_file(&tmp);
    }

    // ---- SQL delete-path integration tests (real vec0 + fts + chunks + files) ----

    #[test]
    fn val0b_delete_all_for_path_purges_all_four_tables() {
        let db = setup_indexer_db();
        let conn = db.lock().unwrap();
        let path = "/tmp/val0b/x.md";
        seed_chunk(&conn, "chk_a", path);

        let before = rows_for_path(&conn, path);
        assert_eq!(before, (1, 1, 1, 1), "seed should populate all 4 tables");

        let removed = MemoryIndexer::delete_all_for_path(&conn, path).unwrap();
        assert_eq!(removed, 1);

        let after = rows_for_path(&conn, path);
        assert_eq!(
            after,
            (0, 0, 0, 0),
            "delete_all_for_path must purge chunks, fts, files, AND vec0 vectors"
        );
    }

    #[test]
    fn stale_memory_files_hash_does_not_skip_when_derived_rows_are_missing_full_indexer() {
        let db = setup_indexer_db();
        let root =
            std::env::temp_dir().join(format!("stale-memory-files-full-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let proj = root.join("Projects").join("rebuild");
        std::fs::create_dir_all(&proj).unwrap();
        let file = proj.join("index.md");
        let content =
            "# Rebuild\n\nThis body must be re-indexed even when memory_files is stale.\n";
        std::fs::write(&file, content).unwrap();
        let path = file.to_string_lossy().to_string();

        {
            let conn = db.lock().unwrap();
            conn.execute(
                "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count) \
                 VALUES (?1, 'para', ?2, 0, ?3, 1)",
                rusqlite::params![path, hash_text(content), content.len() as i64],
            )
            .expect("seed stale memory_files row");
            assert_eq!(
                rows_for_path(&conn, &path),
                (0, 0, 1, 0),
                "precondition: delta row exists but derived rows are missing"
            );
        }

        let indexer = indexer_with_embeddings(db.clone());
        let result = indexer
            .index_file(&path, Some("proj_rebuild"), "project", "para")
            .expect("index file");
        assert!(
            !result.skipped,
            "missing derived rows must force reindex, not hash-skip"
        );

        let conn = db.lock().unwrap();
        let (chunks, fts, files, vecs) = rows_for_path(&conn, &path);
        assert!(chunks >= 1, "chunks must be recreated");
        assert!(fts >= 1, "fts rows must be recreated");
        assert_eq!(files, 1, "memory_files row remains/upserts");
        assert!(vecs >= 1, "vector rows must be recreated");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn matching_hash_reindexes_when_vector_rows_are_missing_full_indexer() {
        let db = setup_indexer_db();
        let root = std::env::temp_dir().join(format!("missing-vector-full-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let proj = root.join("Projects").join("upgrade");
        std::fs::create_dir_all(&proj).unwrap();
        let file = proj.join("index.md");
        let content = "# Upgrade\n\nThis body starts as FTS-only and later gains vectors.\n";
        std::fs::write(&file, content).unwrap();
        let path = file.to_string_lossy().to_string();

        {
            let conn = db.lock().unwrap();
            conn.execute(
                "INSERT INTO memory_chunks (id, source, path, text, hash) \
                 VALUES ('chk_missing_vec', 'para', ?1, ?2, 'chunk-hash')",
                rusqlite::params![path, content],
            )
            .expect("seed chunk without vec");
            conn.execute(
                "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) \
                 VALUES (?1, 'chk_missing_vec', ?2, 'para', '', 'project', NULL)",
                rusqlite::params![content, path],
            )
            .expect("seed fts");
            conn.execute(
                "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count) \
                 VALUES (?1, 'para', ?2, 0, ?3, 1)",
                rusqlite::params![path, hash_text(content), content.len() as i64],
            )
            .expect("seed memory_files row");
            assert_eq!(
                rows_for_path(&conn, &path),
                (1, 1, 1, 0),
                "precondition: chunks/FTS exist but vector row is missing"
            );
        }

        let indexer = indexer_with_embeddings(db.clone());
        let result = indexer
            .index_file(&path, Some("proj_upgrade"), "project", "para")
            .expect("index file");
        assert!(
            !result.skipped,
            "full indexer must upgrade FTS-only rows instead of hash-skipping"
        );

        let conn = db.lock().unwrap();
        let (chunks, fts, files, vecs) = rows_for_path(&conn, &path);
        assert!(chunks >= 1, "chunks remain indexed");
        assert!(fts >= 1, "fts remains indexed");
        assert_eq!(files, 1, "memory_files row remains/upserts");
        assert!(vecs >= 1, "vector rows must be created by the full indexer");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_memory_files_hash_does_not_skip_when_derived_rows_are_missing_fts_only() {
        let db = setup_indexer_db();
        let root =
            std::env::temp_dir().join(format!("stale-memory-files-fts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let res = root.join("Resources").join("rebuild");
        std::fs::create_dir_all(&res).unwrap();
        let file = res.join("notes.md");
        let content = "# FTS Rebuild\n\nThis body must be re-indexed in FTS-only mode.\n";
        std::fs::write(&file, content).unwrap();
        let path = file.to_string_lossy().to_string();

        {
            let conn = db.lock().unwrap();
            conn.execute(
                "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count) \
                 VALUES (?1, 'para', ?2, 0, ?3, 1)",
                rusqlite::params![path, hash_text(content), content.len() as i64],
            )
            .expect("seed stale memory_files row");
            assert_eq!(
                rows_for_path(&conn, &path),
                (0, 0, 1, 0),
                "precondition: delta row exists but derived rows are missing"
            );
        }

        let indexer = FtsOnlyIndexer::new(db.clone());
        let result = indexer
            .index_file(&path, Some("res_rebuild"), "resource", "para")
            .expect("fts index file");
        assert!(
            !result.skipped,
            "missing derived rows must force FTS reindex, not hash-skip"
        );

        let conn = db.lock().unwrap();
        let (chunks, fts, files, vecs) = rows_for_path(&conn, &path);
        assert!(chunks >= 1, "chunks must be recreated");
        assert!(fts >= 1, "fts rows must be recreated");
        assert_eq!(files, 1, "memory_files row remains/upserts");
        assert_eq!(vecs, 0, "FTS-only still must not write vectors");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn val0b_reconcile_deletes_missing_keeps_live() {
        // Create a real vault root with one live, indexed file.
        let root = std::env::temp_dir().join(format!("val0b-vault-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let proj = root.join("Projects").join("orion");
        std::fs::create_dir_all(&proj).unwrap();
        let live = proj.join("CLAUDE.md");
        std::fs::write(&live, b"live content").unwrap();
        let live_path = live.to_string_lossy().to_string();

        // A path that USED to be indexed but whose file is now gone.
        let gone_path = proj.join("notes.md").to_string_lossy().to_string();

        let db = setup_indexer_db();
        {
            let conn = db.lock().unwrap();
            seed_chunk(&conn, "chk_live", &live_path);
            seed_chunk(&conn, "chk_gone", &gone_path);
        }

        let embeddings = Arc::new(crate::memory::embeddings::EmbeddingService::with_providers(
            vec![],
            db.clone(),
        ));
        let indexer = MemoryIndexer::new(db.clone(), embeddings);

        let deleted = indexer
            .gc_orphaned_chunks(root.to_str().unwrap())
            .expect("gc reconcile");
        assert_eq!(
            deleted, 1,
            "exactly the missing-file chunk should be purged"
        );

        let conn = db.lock().unwrap();
        assert_eq!(
            rows_for_path(&conn, &live_path),
            (1, 1, 1, 1),
            "LIVE file's index rows must be preserved"
        );
        assert_eq!(
            rows_for_path(&conn, &gone_path),
            (0, 0, 0, 0),
            "MISSING file's rows must be fully purged (vec0+fts+chunks+files)"
        );

        drop(conn);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn val0b_reconcile_purges_structural_session_logs_even_if_present() {
        // A session-logs file that STILL EXISTS on disk must be purged because
        // session-logs is a structural-skip dir (it must never stay indexed).
        let root = std::env::temp_dir().join(format!("val0b-struct-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let logs = root.join("Resources").join("session-logs");
        std::fs::create_dir_all(&logs).unwrap();
        let log_file = logs.join("2026-06-16.md");
        std::fs::write(&log_file, b"a session log").unwrap();
        let log_path = log_file.to_string_lossy().to_string();

        // A normal live file that must be KEPT.
        let keep_dir = root.join("Resources").join("notes");
        std::fs::create_dir_all(&keep_dir).unwrap();
        let keep_file = keep_dir.join("note.md");
        std::fs::write(&keep_file, b"keep me").unwrap();
        let keep_path = keep_file.to_string_lossy().to_string();

        let db = setup_indexer_db();
        {
            let conn = db.lock().unwrap();
            seed_chunk(&conn, "chk_log", &log_path);
            seed_chunk(&conn, "chk_keep", &keep_path);
        }

        let embeddings = Arc::new(crate::memory::embeddings::EmbeddingService::with_providers(
            vec![],
            db.clone(),
        ));
        let indexer = MemoryIndexer::new(db.clone(), embeddings);
        let deleted = indexer
            .gc_orphaned_chunks(root.to_str().unwrap())
            .expect("gc reconcile");
        assert_eq!(
            deleted, 1,
            "only the structural session-logs chunk should be purged"
        );

        let conn = db.lock().unwrap();
        assert_eq!(
            rows_for_path(&conn, &log_path),
            (0, 0, 0, 0),
            "session-logs file (even though present) must be purged"
        );
        assert_eq!(
            rows_for_path(&conn, &keep_path),
            (1, 1, 1, 1),
            "non-structural live file must be kept"
        );

        drop(conn);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn val0b_session_logs_in_structural_skip_list() {
        // The skip-list change: session-logs must be in STRUCTURAL_SKIP_DIRS so the
        // forward walk never re-indexes it.
        assert!(
            STRUCTURAL_SKIP_DIRS.contains(&"session-logs"),
            "session-logs must be in STRUCTURAL_SKIP_DIRS"
        );
    }

    // ── Phase 3/3e: index accumulated memory → memory_chunks ─────────────

    /// Deterministic 384-dim embedding provider so the full `MemoryIndexer`
    /// pipeline actually creates chunks in-process (no network / no fastembed
    /// model download). Same hash-bag strategy as the integration-test
    /// `MockProvider`.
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
            let seed = hash_text(text);
            let bytes = seed.as_bytes();
            let raw: Vec<f32> = (0..MEMORY_VEC_DIMS)
                .map(|i| {
                    let b = bytes[i % bytes.len()] as f32;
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

    /// Build a MemoryIndexer whose embedding service has a real (deterministic)
    /// provider so `index_all_para_with_root` writes chunks end-to-end.
    fn indexer_with_embeddings(db: Arc<Mutex<Connection>>) -> MemoryIndexer {
        let providers: Vec<Box<dyn crate::memory::embeddings::EmbeddingProvider>> =
            vec![Box::new(TestEmbedProvider)];
        let embeddings = Arc::new(crate::memory::embeddings::EmbeddingService::with_providers(
            providers,
            db.clone(),
        ));
        MemoryIndexer::new(db, embeddings)
    }

    fn source_for_path(conn: &Connection, path: &str) -> Option<String> {
        conn.query_row(
            "SELECT source FROM memory_chunks WHERE path = ?1 LIMIT 1",
            [path],
            |r| r.get(0),
        )
        .ok()
    }

    /// T-A (GC-keep/drop): a `.orion/agent-memory/<slug>/MEMORY.md` is indexed
    /// with source='agent-memory' and SURVIVES the GC that runs inside
    /// `index_all_para_with_root`; once the file is deleted, the next run GCs it.
    #[test]
    fn phase3e_agent_memory_indexed_and_gc_keep_drop() {
        let root = std::env::temp_dir().join(format!("p3e-agentmem-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let slug_dir = root.join(".orion").join("agent-memory").join("librarian");
        std::fs::create_dir_all(&slug_dir).unwrap();
        let mem_file = slug_dir.join("MEMORY.md");
        std::fs::write(
            &mem_file,
            b"# Librarian memory\n\nUser prefers concise summaries.\n",
        )
        .unwrap();
        let mem_path = mem_file.to_string_lossy().to_string();

        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());

        // First run: index + GC. The agent-memory chunk must exist + survive GC.
        let res = indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("index_all_para_with_root");
        assert!(
            res.errors.is_empty(),
            "no per-file errors expected, got: {:?}",
            res.errors
        );
        {
            let conn = db.lock().unwrap();
            let (chunks, fts, files, vecs) = rows_for_path(&conn, &mem_path);
            assert!(chunks >= 1, "agent-memory chunk must exist after index+GC");
            assert!(fts >= 1 && files == 1 && vecs >= 1, "all tables populated");
            assert_eq!(
                source_for_path(&conn, &mem_path).as_deref(),
                Some("agent-memory"),
                "agent-memory chunk must carry source='agent-memory'"
            );
            // entity_id should be the slug.
            let entity_id: String = conn
                .query_row(
                    "SELECT entity_id FROM memory_chunks WHERE path = ?1 LIMIT 1",
                    [&mem_path],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(entity_id, "librarian", "entity_id must be the agent slug");
        }

        // Delete the file, re-run: the GC must purge the now-orphaned chunk.
        std::fs::remove_file(&mem_file).unwrap();
        indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("re-index after delete");
        {
            let conn = db.lock().unwrap();
            assert_eq!(
                rows_for_path(&conn, &mem_path),
                (0, 0, 0, 0),
                "deleted agent-memory file's chunks must be GC'd"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    /// Shared `.orion/memory/*.md` is indexed with source='memory'.
    #[test]
    fn phase3e_shared_memory_indexed_with_source_memory() {
        let root = std::env::temp_dir().join(format!("p3e-sharedmem-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let mem_dir = root.join(".orion").join("memory");
        std::fs::create_dir_all(&mem_dir).unwrap();
        let note = mem_dir.join("finance-brief.md");
        std::fs::write(&note, b"# Finance brief\n\nQ2 revenue is up 12%.\n").unwrap();
        let note_path = note.to_string_lossy().to_string();
        // A non-md sibling that must be IGNORED.
        std::fs::write(mem_dir.join("ignore.json"), b"{}").unwrap();

        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());
        let res = indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("index_all_para_with_root");
        assert!(res.errors.is_empty(), "no errors, got: {:?}", res.errors);

        let conn = db.lock().unwrap();
        let (chunks, ..) = rows_for_path(&conn, &note_path);
        assert!(chunks >= 1, "shared memory note must be indexed");
        assert_eq!(
            source_for_path(&conn, &note_path).as_deref(),
            Some("memory"),
            "shared memory chunk must carry source='memory'"
        );
    }

    /// Episodic journal files are indexed with source='journal' and GC'd when deleted.
    #[test]
    fn phase_journal_indexed_and_gc_keep_drop() {
        let root = std::env::temp_dir().join(format!("p6-journal-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let journal_dir = root.join(".orion").join("journal");
        std::fs::create_dir_all(&journal_dir).unwrap();
        let journal_file = journal_dir.join("2026-06-22.md");
        std::fs::write(
            &journal_file,
            b"# Journal - 2026-06-22\n\n- [kind: episode] Chose the dream-cycle scaffold.\n",
        )
        .unwrap();
        let journal_path = journal_file.to_string_lossy().to_string();
        std::fs::write(journal_dir.join("ignore.txt"), b"nope").unwrap();

        let reflections_dir = root.join(".orion").join("reflections");
        std::fs::create_dir_all(&reflections_dir).unwrap();
        let reflection_file = reflections_dir.join("2026-06-22-abcd1234.md");
        std::fs::write(
            &reflection_file,
            b"---\nkind: reflection\nstatus: candidate\nsource: dream-cycle\n---\n\n# Reflection\n\n> Chose the dream-cycle scaffold.\n",
        )
        .unwrap();
        let reflection_path = reflection_file.to_string_lossy().to_string();
        std::fs::write(reflections_dir.join("ignore.txt"), b"nope").unwrap();

        let patterns_dir = root.join(".orion").join("patterns");
        std::fs::create_dir_all(&patterns_dir).unwrap();
        let pattern_file = patterns_dir.join("recurring-reviewable-candidates-abcd1234.md");
        std::fs::write(
            &pattern_file,
            b"---\nkind: pattern\nstatus: candidate\nsource: dream-cycle\n---\n\n# Pattern\n\nRecurring reviewable candidates.\n",
        )
        .unwrap();
        let pattern_path = pattern_file.to_string_lossy().to_string();
        std::fs::write(patterns_dir.join("ignore.txt"), b"nope").unwrap();

        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());
        let res = indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("index_all_para_with_root");
        assert!(res.errors.is_empty(), "no errors, got: {:?}", res.errors);

        {
            let conn = db.lock().unwrap();
            let (chunks, fts, files, vecs) = rows_for_path(&conn, &journal_path);
            assert!(chunks >= 1, "journal chunk must exist");
            assert!(fts >= 1 && files == 1 && vecs >= 1, "all tables populated");
            assert_eq!(
                source_for_path(&conn, &journal_path).as_deref(),
                Some("journal"),
                "journal chunk must carry source='journal'"
            );
            let entity_id: String = conn
                .query_row(
                    "SELECT entity_id FROM memory_chunks WHERE path = ?1 LIMIT 1",
                    [&journal_path],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(entity_id, "", "journal entity_id is empty");

            let (reflection_chunks, reflection_fts, reflection_files, reflection_vecs) =
                rows_for_path(&conn, &reflection_path);
            assert!(reflection_chunks >= 1, "reflection chunk must exist");
            assert!(
                reflection_fts >= 1 && reflection_files == 1 && reflection_vecs >= 1,
                "reflection tables populated"
            );
            assert_eq!(
                source_for_path(&conn, &reflection_path).as_deref(),
                Some("reflection"),
                "reflection chunk must carry source='reflection'"
            );
            let reflection_entity_id: String = conn
                .query_row(
                    "SELECT entity_id FROM memory_chunks WHERE path = ?1 LIMIT 1",
                    [&reflection_path],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(reflection_entity_id, "", "reflection entity_id is empty");

            let (pattern_chunks, pattern_fts, pattern_files, pattern_vecs) =
                rows_for_path(&conn, &pattern_path);
            assert!(pattern_chunks >= 1, "pattern chunk must exist");
            assert!(
                pattern_fts >= 1 && pattern_files == 1 && pattern_vecs >= 1,
                "pattern tables populated"
            );
            assert_eq!(
                source_for_path(&conn, &pattern_path).as_deref(),
                Some("pattern"),
                "pattern chunk must carry source='pattern'"
            );
            let pattern_entity_id: String = conn
                .query_row(
                    "SELECT entity_id FROM memory_chunks WHERE path = ?1 LIMIT 1",
                    [&pattern_path],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(pattern_entity_id, "", "pattern entity_id is empty");
        }

        std::fs::remove_file(&journal_file).unwrap();
        std::fs::remove_file(&reflection_file).unwrap();
        std::fs::remove_file(&pattern_file).unwrap();
        indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("re-index after delete");
        {
            let conn = db.lock().unwrap();
            assert_eq!(
                rows_for_path(&conn, &journal_path),
                (0, 0, 0, 0),
                "deleted journal file's chunks must be GC'd"
            );
            assert_eq!(
                rows_for_path(&conn, &reflection_path),
                (0, 0, 0, 0),
                "deleted reflection file's chunks must be GC'd"
            );
            assert_eq!(
                rows_for_path(&conn, &pattern_path),
                (0, 0, 0, 0),
                "deleted pattern file's chunks must be GC'd"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    /// REGRESSION: PARA files still index with source='para' (zero behavior change).
    #[test]
    fn phase3e_para_files_still_source_para() {
        let root = std::env::temp_dir().join(format!("p3e-para-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let proj = root.join("Projects").join("orion");
        std::fs::create_dir_all(&proj).unwrap();
        let claude = proj.join("CLAUDE.md");
        std::fs::write(&claude, b"# Orion\n\nProject behavioral context.\n").unwrap();
        let claude_path = claude.to_string_lossy().to_string();

        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());
        let res = indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("index_all_para_with_root");
        assert!(res.errors.is_empty(), "no errors, got: {:?}", res.errors);

        let conn = db.lock().unwrap();
        let (chunks, ..) = rows_for_path(&conn, &claude_path);
        assert!(chunks >= 1, "PARA file must be indexed");
        assert_eq!(
            source_for_path(&conn, &claude_path).as_deref(),
            Some("para"),
            "PARA chunk must still carry source='para'"
        );
    }

    /// FtsOnlyIndexer parity: memory dirs are indexed with the right sources.
    #[test]
    fn phase3e_fts_only_indexer_indexes_memory_dirs() {
        let root = std::env::temp_dir().join(format!("p3e-fts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let slug_dir = root.join(".orion").join("agent-memory").join("scribe");
        std::fs::create_dir_all(&slug_dir).unwrap();
        let agent_mem = slug_dir.join("MEMORY.md");
        std::fs::write(&agent_mem, b"# Scribe\n\nDraft style: terse.\n").unwrap();
        let agent_path = agent_mem.to_string_lossy().to_string();

        let shared_dir = root.join(".orion").join("memory");
        std::fs::create_dir_all(&shared_dir).unwrap();
        let shared = shared_dir.join("note.md");
        std::fs::write(&shared, b"# Note\n\nRemember the launch date.\n").unwrap();
        let shared_path = shared.to_string_lossy().to_string();

        let journal_dir = root.join(".orion").join("journal");
        std::fs::create_dir_all(&journal_dir).unwrap();
        let journal = journal_dir.join("2026-06-22.md");
        std::fs::write(
            &journal,
            b"# Journal - 2026-06-22\n\n- Decided to ship Friday.\n",
        )
        .unwrap();
        let journal_path = journal.to_string_lossy().to_string();

        let reflection_dir = root.join(".orion").join("reflections");
        std::fs::create_dir_all(&reflection_dir).unwrap();
        let reflection = reflection_dir.join("2026-06-22-abcdef1234.md");
        std::fs::write(
            &reflection,
            b"---\nkind: reflection\nstatus: candidate\nsource: dream-cycle\n---\n\n# Reflection\n\n> Decided to ship Friday.\n",
        )
        .unwrap();
        let reflection_path = reflection.to_string_lossy().to_string();

        let pattern_dir = root.join(".orion").join("patterns");
        std::fs::create_dir_all(&pattern_dir).unwrap();
        let pattern = pattern_dir.join("ship-friday-pattern-abcdef1234.md");
        std::fs::write(
            &pattern,
            b"---\nkind: pattern\nstatus: candidate\nsource: dream-cycle\n---\n\n# Pattern\n\nShipping Friday recurs.\n",
        )
        .unwrap();
        let pattern_path = pattern.to_string_lossy().to_string();

        let db = setup_indexer_db();
        let indexer = FtsOnlyIndexer::new(db.clone());
        let res = indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("fts index_all_para_with_root");
        assert!(res.errors.is_empty(), "no errors, got: {:?}", res.errors);

        let conn = db.lock().unwrap();
        assert_eq!(
            source_for_path(&conn, &agent_path).as_deref(),
            Some("agent-memory"),
            "FtsOnly: agent-memory chunk source"
        );
        assert_eq!(
            source_for_path(&conn, &shared_path).as_deref(),
            Some("memory"),
            "FtsOnly: shared memory chunk source"
        );
        assert_eq!(
            source_for_path(&conn, &journal_path).as_deref(),
            Some("journal"),
            "FtsOnly: journal chunk source"
        );
        assert_eq!(
            source_for_path(&conn, &reflection_path).as_deref(),
            Some("reflection"),
            "FtsOnly: reflection chunk source"
        );
        assert_eq!(
            source_for_path(&conn, &pattern_path).as_deref(),
            Some("pattern"),
            "FtsOnly: pattern chunk source"
        );
    }

    // ── Phase-2 task 2b: FK → memory_edges reconcile ─────────────────────

    /// Build a minimal in-memory DB carrying only the columns the reconcile
    /// reads/writes — exercises FK-validation (skip dangling), non-clobber, and
    /// idempotency without the full memory schema.
    fn setup_edges_reconcile_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory DB");
        conn.execute_batch(
            "CREATE TABLE memory_edges (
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
            CREATE TABLE para_areas (id TEXT PRIMARY KEY);
            CREATE TABLE para_projects (id TEXT PRIMARY KEY, area_id TEXT);
            CREATE TABLE para_tasks (id TEXT PRIMARY KEY, project_id TEXT);
            CREATE TABLE para_resources (id TEXT PRIMARY KEY);
            CREATE TABLE para_resource_projects (resource_id TEXT, project_id TEXT);
            CREATE TABLE para_resource_areas (resource_id TEXT, area_id TEXT);",
        )
        .expect("create minimal reconcile schema");
        conn
    }

    fn edge_exists(conn: &Connection, from_id: &str, to_id: &str, edge_type: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE from_id = ?1 AND to_id = ?2 AND edge_type = ?3",
            rusqlite::params![from_id, to_id, edge_type],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
            > 0
    }

    fn edge_source(
        conn: &Connection,
        from_id: &str,
        to_id: &str,
        edge_type: &str,
    ) -> Option<String> {
        conn.query_row(
            "SELECT source FROM memory_edges WHERE from_id = ?1 AND to_id = ?2 AND edge_type = ?3",
            rusqlite::params![from_id, to_id, edge_type],
            |r| r.get::<_, String>(0),
        )
        .ok()
    }

    #[test]
    fn reconcile_para_edges_fk_validate_nonclobber_idempotent() {
        let conn = setup_edges_reconcile_db();

        // Seed: an area; a valid project + a DANGLING project; a valid task + a
        // DANGLING task; a pre-existing edge proving NON-clobber.
        conn.execute("INSERT INTO para_areas (id) VALUES ('area_x')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO para_projects (id, area_id) VALUES ('proj_a', 'area_x'), ('proj_b', 'area_missing')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO para_tasks (id, project_id) VALUES ('task_1', 'proj_a'), ('task_2', 'proj_missing')",
            [],
        )
        .unwrap();
        // Pre-existing edge with source='agent' — must survive untouched.
        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
             VALUES ('proj_a', 'area_x', 'belongs_to', 0.9, 'agent')",
            [],
        )
        .unwrap();

        let report = reconcile_para_edges(&conn).expect("reconcile ok");

        // DANGLING project_area edge (proj_b → area_missing) must NOT be inserted.
        assert!(
            !edge_exists(&conn, "proj_b", "area_missing", "belongs_to"),
            "dangling project→area edge must be skipped"
        );
        // DANGLING task_project edge (task_2 → proj_missing) must NOT be inserted.
        assert!(
            !edge_exists(&conn, "task_2", "proj_missing", "belongs_to"),
            "dangling task→project edge must be skipped"
        );
        // VALID task_1 → proj_a belongs_to IS inserted.
        assert!(
            edge_exists(&conn, "task_1", "proj_a", "belongs_to"),
            "valid task→project edge must be inserted"
        );
        assert_eq!(
            edge_source(&conn, "task_1", "proj_a", "belongs_to").as_deref(),
            Some("yaml_sync"),
            "newly-inserted edge carries source='yaml_sync'"
        );

        // NON-clobber: the pre-existing (proj_a, area_x, belongs_to) edge keeps
        // source='agent' — ON CONFLICT DO NOTHING preserved it.
        assert_eq!(
            edge_source(&conn, "proj_a", "area_x", "belongs_to").as_deref(),
            Some("agent"),
            "pre-existing edge must NOT be overwritten to yaml_sync"
        );

        // Per-source counts: project_area = 0 (proj_a's edge pre-exists →
        // conflict; proj_b dangling → skipped), task_project = 1 (task_1 only).
        assert_eq!(report.project_area, 0, "no NEW project→area edges");
        assert_eq!(
            report.task_project, 1,
            "exactly one task→project edge inserted"
        );
        assert_eq!(report.resource_project, 0);
        assert_eq!(report.resource_area, 0);
        assert_eq!(
            report.total_inserted, 1,
            "exactly one edge inserted overall"
        );

        // IDEMPOTENT: a second call inserts nothing new.
        let report2 = reconcile_para_edges(&conn).expect("reconcile ok (2nd)");
        assert_eq!(
            report2.total_inserted, 0,
            "second run inserts nothing (idempotent)"
        );
        // And the agent edge is STILL agent after the 2nd run.
        assert_eq!(
            edge_source(&conn, "proj_a", "area_x", "belongs_to").as_deref(),
            Some("agent"),
            "pre-existing edge still untouched after idempotent re-run"
        );
    }

    // ── Phase-2 task 2f: orphan cascade prune ─────────────────────────────

    #[test]
    fn reconcile_orphans_prunes_prefixed_orphans_spares_rest_and_unparents_tasks() {
        let conn = setup_edges_reconcile_db();

        // Live entities (rows present → SPARED; archived entities behave the same
        // way since archiving keeps the row).
        conn.execute("INSERT INTO para_areas (id) VALUES ('area_live')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO para_projects (id, area_id) VALUES ('proj_live', 'area_live')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO para_tasks (id, project_id) VALUES \
                ('task_live', 'proj_live'), ('task_orphan', 'proj_gone')",
            [],
        )
        .unwrap();

        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) VALUES \
                ('task_live', 'proj_live', 'belongs_to', 0.5, 'yaml_sync'), \
                ('proj_gone', 'area_live', 'belongs_to', 0.5, 'yaml_sync'), \
                ('task_live', 'task_zzz',  'related_to', 0.5, 'inferred'), \
                ('resource_session_logs', 'proj_live', 'related_to', 0.5, 'inferred'), \
                ('content-marketing', 'area_live', 'related_to', 0.5, 'inferred')",
            [],
        )
        .unwrap();

        let report = reconcile_orphans(&conn).expect("orphan reconcile ok");

        // PRUNED: from_id is a prefixed orphan (proj_gone has no row).
        assert!(!edge_exists(&conn, "proj_gone", "area_live", "belongs_to"));
        // PRUNED: to_id is a prefixed orphan (task_zzz has no row).
        assert!(!edge_exists(&conn, "task_live", "task_zzz", "related_to"));
        // SPARED: both endpoints live.
        assert!(edge_exists(&conn, "task_live", "proj_live", "belongs_to"));
        // SPARED (THE LANDMINE): `resource_session_logs` does NOT match GLOB
        // 'res_*' (the `_` is literal) — its 94-edge-hub analogue survives.
        assert!(edge_exists(
            &conn,
            "resource_session_logs",
            "proj_live",
            "related_to"
        ));
        // SPARED: slug-form endpoint is a different namespace, never gated.
        assert!(edge_exists(
            &conn,
            "content-marketing",
            "area_live",
            "related_to"
        ));
        assert_eq!(
            report.edges_pruned, 2,
            "exactly the two prefixed-orphan edges"
        );

        // UNPARENTED: task_orphan's dangling project_id (proj_gone) → NULL.
        let orphan_proj: Option<String> = conn
            .query_row(
                "SELECT project_id FROM para_tasks WHERE id = 'task_orphan'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(orphan_proj, None, "orphan task project_id NULLed");
        // task_live keeps its valid project_id.
        let live_proj: Option<String> = conn
            .query_row(
                "SELECT project_id FROM para_tasks WHERE id = 'task_live'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            live_proj.as_deref(),
            Some("proj_live"),
            "valid task unchanged"
        );
        assert_eq!(report.tasks_unparented, 1, "exactly one task unparented");

        // IDEMPOTENT: converged DB prunes / unparents nothing on a second run.
        let report2 = reconcile_orphans(&conn).expect("orphan reconcile (2nd) ok");
        assert_eq!(report2.edges_pruned, 0);
        assert_eq!(report2.tasks_unparented, 0);
    }

    // ── Phase-2 task 2c: [[wikilink]] → references reconcile ──────────────

    /// Minimal in-memory DB carrying just the columns
    /// [`reconcile_wikilink_edges`] reads/writes: `memory_edges` + a
    /// `para_projects(id, name, path)` table for the resolution map.
    fn setup_wikilink_reconcile_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory DB");
        conn.execute_batch(
            "CREATE TABLE memory_edges (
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
            CREATE TABLE para_projects (id TEXT PRIMARY KEY, name TEXT, path TEXT);",
        )
        .expect("create minimal wikilink reconcile schema");
        conn
    }

    #[test]
    fn reconcile_wikilink_edges_resolves_dedups_and_skips_self() {
        let conn = setup_wikilink_reconcile_db();

        // Temp vault root with a single source entity (Alpha) that links to Beta.
        let root = std::env::temp_dir().join(format!("wikilink-2c-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let alpha_dir = root.join("Projects").join("alpha-project");
        std::fs::create_dir_all(&alpha_dir).unwrap();

        // Seed two projects. Path column = the bundle dir basename is the slug.
        conn.execute(
            "INSERT INTO para_projects (id, name, path) VALUES \
                ('proj_a', 'Alpha Project', ?1), \
                ('proj_b', 'Beta Project', ?2)",
            rusqlite::params![
                alpha_dir.to_string_lossy().to_string(),
                root.join("Projects")
                    .join("beta-project")
                    .to_string_lossy()
                    .to_string()
            ],
        )
        .unwrap();

        // index.md body: two B-forms (slug + name) dedup to one edge; the
        // nonexistent target resolves to nothing; the self-link is skipped.
        std::fs::write(
            alpha_dir.join("index.md"),
            b"See [[beta-project]] and [[Beta Project]] and [[nonexistent-thing]] and [[alpha-project]].",
        )
        .unwrap();

        let report =
            reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("wikilink reconcile ok");

        // Exactly ONE edge: (proj_a → proj_b, references).
        assert!(
            edge_exists(&conn, "proj_a", "proj_b", "references"),
            "Alpha→Beta references edge must be inserted"
        );
        assert_eq!(
            edge_source(&conn, "proj_a", "proj_b", "references").as_deref(),
            Some("wikilink"),
            "wikilink edge carries the dedicated source='wikilink' provenance marker (VAL-013)"
        );
        // No self-edge.
        assert!(
            !edge_exists(&conn, "proj_a", "proj_a", "references"),
            "self-link must NOT create an edge"
        );
        // VAL-013: the nonexistent target is now SURFACED as an unresolved record
        // rather than dropped. memory_edges == 1 references + 1 unresolved.
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            total, 2,
            "one references edge (B-forms deduped) + one surfaced unresolved_wikilink"
        );
        let refs: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM memory_edges WHERE edge_type = 'references'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(refs, 1, "exactly one references edge (two B-forms deduped)");
        assert!(
            unresolved_exists(&conn, "proj_a", "nonexistent-thing"),
            "the dangling [[nonexistent-thing]] is surfaced (VAL-013), not dropped"
        );

        // Report shape on the first run.
        assert_eq!(report.scanned_entities, 1, "one source entity scanned");
        assert_eq!(report.links_found, 4, "four [[...]] occurrences seen");
        assert_eq!(
            report.links_resolved, 3,
            "beta-project + Beta Project + alpha-project resolve (nonexistent does not)"
        );
        assert_eq!(
            report.links_unresolved, 1,
            "nonexistent-thing is the one unresolved link"
        );
        assert_eq!(
            report.edges_inserted, 1,
            "exactly one NEW references edge inserted on first run"
        );

        // IDEMPOTENT END-STATE: VAL-013 made this a per-source reconcile
        // (prune-then-reinsert), so the second run re-creates the edge — but the
        // DB END-STATE is unchanged: still exactly 1 references edge + 1
        // unresolved record (no duplication, no drift).
        let _report2 = reconcile_wikilink_edges(&conn, root.to_str().unwrap())
            .expect("wikilink reconcile (2nd) ok");
        let total_after: i64 = conn
            .query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            total_after, 2,
            "second run leaves the same end-state (1 references + 1 unresolved)"
        );
        assert!(
            edge_exists(&conn, "proj_a", "proj_b", "references"),
            "the references edge persists across reconciles"
        );
        assert!(
            unresolved_exists(&conn, "proj_a", "nonexistent-thing"),
            "the unresolved record persists across reconciles"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    // ── VAL-013: per-source reconcile (stale removal) + surface unresolved ─

    /// Count `memory_edges` rows of a given `edge_type` (any endpoint).
    fn edge_type_count(conn: &Connection, edge_type: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE edge_type = ?1",
            rusqlite::params![edge_type],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
    }

    /// Does an `unresolved_wikilink` record exist for (source → raw target text)?
    fn unresolved_exists(conn: &Connection, from_id: &str, target_text: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM memory_edges \
                WHERE from_id = ?1 AND to_id = ?2 AND edge_type = 'unresolved_wikilink'",
            rusqlite::params![from_id, target_text],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
            > 0
    }

    /// VAL-013 (1/4): a RESOLVABLE `[[link]]` produces a `references` edge.
    #[test]
    fn val013_resolvable_wikilink_creates_references_edge() {
        let conn = setup_wikilink_reconcile_db();
        let root = std::env::temp_dir().join(format!("val013-resolve-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let alpha_dir = root.join("Projects").join("alpha-project");
        std::fs::create_dir_all(&alpha_dir).unwrap();

        conn.execute(
            "INSERT INTO para_projects (id, name, path) VALUES \
                ('proj_a', 'Alpha Project', ?1), \
                ('proj_b', 'Beta Project', ?2)",
            rusqlite::params![
                alpha_dir.to_string_lossy().to_string(),
                root.join("Projects")
                    .join("beta-project")
                    .to_string_lossy()
                    .to_string()
            ],
        )
        .unwrap();
        std::fs::write(alpha_dir.join("index.md"), b"See [[beta-project]].").unwrap();

        let report = reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("reconcile ok");

        assert!(
            edge_exists(&conn, "proj_a", "proj_b", "references"),
            "resolvable [[link]] must create a references edge"
        );
        assert_eq!(report.links_resolved, 1, "one resolved link");
        assert_eq!(report.edges_inserted, 1, "one references edge inserted");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// VAL-013 (2/4): a DANGLING `[[link]]` is SURFACED (countable) not dropped.
    #[test]
    fn val013_dangling_wikilink_is_surfaced_not_dropped() {
        let conn = setup_wikilink_reconcile_db();
        let root = std::env::temp_dir().join(format!("val013-dangle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let alpha_dir = root.join("Projects").join("alpha-project");
        std::fs::create_dir_all(&alpha_dir).unwrap();

        conn.execute(
            "INSERT INTO para_projects (id, name, path) VALUES ('proj_a', 'Alpha Project', ?1)",
            rusqlite::params![alpha_dir.to_string_lossy().to_string()],
        )
        .unwrap();
        // `[[ghost-doc]]` has no matching entity → dangling.
        std::fs::write(
            alpha_dir.join("index.md"),
            b"See [[ghost-doc]] for details.",
        )
        .unwrap();

        let report = reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("reconcile ok");

        // It is NOT dropped: a countable unresolved record exists.
        assert!(
            unresolved_exists(&conn, "proj_a", "ghost-doc"),
            "dangling [[ghost-doc]] must be surfaced as an unresolved record (not dropped)"
        );
        assert_eq!(
            edge_type_count(&conn, "unresolved_wikilink"),
            1,
            "exactly one unresolved_wikilink record is queryable/countable for the doctor (VAL-015)"
        );
        // It did NOT masquerade as a resolved references edge.
        assert_eq!(
            edge_type_count(&conn, "references"),
            0,
            "an unresolved link must NOT create a references edge"
        );
        assert_eq!(
            report.links_unresolved, 1,
            "report counts one unresolved link"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// VAL-013 (3/4): reindex with the `[[link]]` REMOVED removes the stale
    /// references edge; structural `belongs_to` edges are untouched.
    #[test]
    fn val013_stale_wikilink_edge_removed_belongs_to_untouched() {
        let conn = setup_wikilink_reconcile_db();
        let root = std::env::temp_dir().join(format!("val013-stale-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let alpha_dir = root.join("Projects").join("alpha-project");
        std::fs::create_dir_all(&alpha_dir).unwrap();

        conn.execute(
            "INSERT INTO para_projects (id, name, path) VALUES \
                ('proj_a', 'Alpha Project', ?1), \
                ('proj_b', 'Beta Project', ?2)",
            rusqlite::params![
                alpha_dir.to_string_lossy().to_string(),
                root.join("Projects")
                    .join("beta-project")
                    .to_string_lossy()
                    .to_string()
            ],
        )
        .unwrap();

        // A structural belongs_to edge from the SAME source — must SURVIVE the
        // per-source wikilink reconcile (it is NOT a wikilink edge).
        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
                VALUES ('proj_a', 'area_x', 'belongs_to', 0.9, 'yaml_sync')",
            [],
        )
        .unwrap();
        // A junction/FK-derived references edge from the SAME source — shares
        // edge_type='references' but carries source='yaml_sync', NOT 'wikilink'.
        // The per-source wikilink prune is scoped to source='wikilink', so this
        // MUST survive (no cross-writer clobber).
        conn.execute(
            "INSERT INTO memory_edges (from_id, to_id, edge_type, strength, source) \
                VALUES ('proj_a', 'area_x', 'references', 0.5, 'yaml_sync')",
            [],
        )
        .unwrap();

        // First pass: doc links to Beta → references edge written.
        std::fs::write(alpha_dir.join("index.md"), b"See [[beta-project]].").unwrap();
        reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("reconcile 1 ok");
        assert!(
            edge_exists(&conn, "proj_a", "proj_b", "references"),
            "first pass writes the references edge"
        );

        // Second pass: link REMOVED from the doc → stale references edge gone.
        std::fs::write(alpha_dir.join("index.md"), b"No links here anymore.").unwrap();
        reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("reconcile 2 ok");

        assert!(
            !edge_exists(&conn, "proj_a", "proj_b", "references"),
            "removing the [[link]] must remove its stale references edge on reindex"
        );
        // The structural belongs_to edge is NEVER touched by the wikilink reconcile.
        assert!(
            edge_exists(&conn, "proj_a", "area_x", "belongs_to"),
            "belongs_to structural edge must survive the wikilink reconcile (scoped delete)"
        );
        // The junction-derived references edge (source='yaml_sync') ALSO survives:
        // the prune is scoped to source='wikilink', so cross-writer references
        // edges are never clobbered.
        assert!(
            edge_exists(&conn, "proj_a", "area_x", "references"),
            "junction/FK references edge (non-wikilink source) must survive the wikilink reconcile"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    /// VAL-013 (4/4): removing a DANGLING link also clears its unresolved record.
    #[test]
    fn val013_removing_dangling_link_clears_unresolved_record() {
        let conn = setup_wikilink_reconcile_db();
        let root = std::env::temp_dir().join(format!("val013-clear-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let alpha_dir = root.join("Projects").join("alpha-project");
        std::fs::create_dir_all(&alpha_dir).unwrap();

        conn.execute(
            "INSERT INTO para_projects (id, name, path) VALUES ('proj_a', 'Alpha Project', ?1)",
            rusqlite::params![alpha_dir.to_string_lossy().to_string()],
        )
        .unwrap();

        // First pass: dangling link → unresolved record surfaced.
        std::fs::write(alpha_dir.join("index.md"), b"See [[ghost-doc]].").unwrap();
        reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("reconcile 1 ok");
        assert_eq!(
            edge_type_count(&conn, "unresolved_wikilink"),
            1,
            "first pass surfaces the unresolved record"
        );

        // Second pass: link removed → unresolved record cleared.
        std::fs::write(alpha_dir.join("index.md"), b"Clean now.").unwrap();
        reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("reconcile 2 ok");
        assert_eq!(
            edge_type_count(&conn, "unresolved_wikilink"),
            0,
            "removing the dangling link must clear its unresolved record (per-source reconcile)"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    // ── VAL-005: recursive body-index walk + shared is_text_bearing ───────

    /// The shared `is_text_bearing` predicate is true for prose/text bodies
    /// (case-insensitive extension) and false for media + the structural
    /// `_meta.yaml` manifest (VAL-1G — it has a dedicated parse path and must
    /// never be indexed as prose).
    #[test]
    fn val005_is_text_bearing_predicate() {
        use std::path::Path;
        // text bodies (any nesting / casing)
        for p in [
            "/v/Resources/foo/sub/paper.md",
            "/v/Resources/foo/NOTES.MD",
            "/v/Projects/x/readme.txt",
            "/v/Areas/y/data.json",
            "/v/Resources/z/config.yaml",
            "/v/Resources/z/config.yml",
        ] {
            assert!(is_text_bearing(Path::new(p)), "{p} must be text-bearing");
        }
        // NOT text-bearing: media + structural metadata + extensionless
        for p in [
            "/v/Resources/foo/diagram.png",
            "/v/Resources/foo/clip.mp4",
            "/v/Resources/foo/report.pdf",
            "/v/Projects/x/_meta.yaml", // VAL-1G — structural, dedicated parse path
            "/v/Projects/x/Makefile",
        ] {
            assert!(
                !is_text_bearing(Path::new(p)),
                "{p} must NOT be text-bearing"
            );
        }
    }

    /// A non-allowlisted, NESTED `.md` (Resources/Foo/sub/paper.md) is indexed
    /// by the `MemoryIndexer` body-index walk (recursion + is_text_bearing),
    /// while a nested `session-logs/` file is still skipped (structural).
    #[test]
    fn val005_memory_indexer_indexes_nested_non_allowlisted_md() {
        let root = std::env::temp_dir().join(format!("val005-mi-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        // Nested, non-allowlisted body file (NOT one of index/CLAUDE/notes).
        let nested = root.join("Resources").join("Foo").join("sub");
        std::fs::create_dir_all(&nested).unwrap();
        let paper = nested.join("paper.md");
        std::fs::write(
            &paper,
            b"# Research Paper\n\nThe nested body sentence must be indexed.\n",
        )
        .unwrap();
        let paper_path = paper.to_string_lossy().to_string();

        // Nested structural session-logs file — must NOT be indexed.
        let logs = root.join("Resources").join("Foo").join("session-logs");
        std::fs::create_dir_all(&logs).unwrap();
        let log = logs.join("2026-06-18.md");
        std::fs::write(&log, b"# daily log\n\nnoise that must be skipped\n").unwrap();
        let log_path = log.to_string_lossy().to_string();

        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());
        let res = indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("index_all_para_with_root");
        assert!(
            res.errors.is_empty(),
            "no per-file errors, got: {:?}",
            res.errors
        );

        let conn = db.lock().unwrap();
        let (chunks, fts, files, vecs) = rows_for_path(&conn, &paper_path);
        assert!(
            chunks >= 1,
            "nested non-allowlisted .md must be indexed (MemoryIndexer)"
        );
        assert!(
            fts >= 1 && files == 1 && vecs >= 1,
            "all tables populated for nested .md"
        );
        let (lc, _, lf, _) = rows_for_path(&conn, &log_path);
        assert_eq!(
            (lc, lf),
            (0, 0),
            "nested session-logs file must NOT be indexed (structural skip retained)"
        );
    }

    /// Same nested-md assertion via the `FtsOnlyIndexer` body-index walk.
    #[test]
    fn val005_fts_only_indexer_indexes_nested_non_allowlisted_md() {
        let root = std::env::temp_dir().join(format!("val005-fts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);

        let nested = root.join("Resources").join("Bar").join("deep").join("er");
        std::fs::create_dir_all(&nested).unwrap();
        let paper = nested.join("notes-2.md");
        std::fs::write(
            &paper,
            b"# Deep Notes\n\nDeeply nested body to be FTS-indexed.\n",
        )
        .unwrap();
        let paper_path = paper.to_string_lossy().to_string();

        // Nested structural session-logs file — must NOT be indexed.
        let logs = root.join("Resources").join("Bar").join("session-logs");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(logs.join("log.md"), b"noise").unwrap();
        let log_path = logs.join("log.md").to_string_lossy().to_string();

        let db = setup_indexer_db();
        let indexer = FtsOnlyIndexer::new(db.clone());
        let res = indexer
            .index_all_para_with_root(root.to_str().unwrap())
            .expect("fts index_all_para_with_root");
        assert!(
            res.errors.is_empty(),
            "no per-file errors, got: {:?}",
            res.errors
        );

        let conn = db.lock().unwrap();
        let chunks = count(
            &conn,
            "SELECT COUNT(*) FROM memory_chunks WHERE path = ?1",
            &paper_path,
        );
        let fts = count(
            &conn,
            "SELECT COUNT(*) FROM memory_fts WHERE path = ?1",
            &paper_path,
        );
        assert!(
            chunks >= 1,
            "nested non-allowlisted .md must be indexed (FtsOnlyIndexer)"
        );
        assert!(fts >= 1, "FTS row must exist for nested .md");
        // FTS-only mode never writes memory_vec.
        let vecs: i64 = conn
            .query_row("SELECT COUNT(*) FROM memory_vec", [], |r| r.get(0))
            .unwrap();
        assert_eq!(vecs, 0, "FTS-only must not write memory_vec");
        let lc = count(
            &conn,
            "SELECT COUNT(*) FROM memory_chunks WHERE path = ?1",
            &log_path,
        );
        assert_eq!(
            lc, 0,
            "nested session-logs file must NOT be FTS-indexed (structural skip retained)"
        );
    }

    /// The wikilink-reconcile walk uses the SAME is_text_bearing FILE-SET
    /// predicate and recurses, so a `[[link]]` inside a NESTED non-allowlisted
    /// `.md` is now resolved into a `references` edge — but the action stays
    /// edge-reconcile (no chunks/embeddings produced by this walk).
    #[test]
    fn val005_wikilink_reconcile_recurses_nested_md() {
        let conn = setup_wikilink_reconcile_db();

        let root = std::env::temp_dir().join(format!("val005-wl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let alpha_dir = root.join("Projects").join("alpha-project");
        // The [[link]] lives in a NESTED, non-allowlisted file.
        let nested = alpha_dir.join("sub");
        std::fs::create_dir_all(&nested).unwrap();

        conn.execute(
            "INSERT INTO para_projects (id, name, path) VALUES \
                ('proj_a', 'Alpha Project', ?1), \
                ('proj_b', 'Beta Project', ?2)",
            rusqlite::params![
                alpha_dir.to_string_lossy().to_string(),
                root.join("Projects")
                    .join("beta-project")
                    .to_string_lossy()
                    .to_string()
            ],
        )
        .unwrap();

        // Nested, non-allowlisted body file with a wikilink.
        std::fs::write(
            nested.join("paper.md"),
            b"deep ref to [[beta-project]] here.",
        )
        .unwrap();

        let report =
            reconcile_wikilink_edges(&conn, root.to_str().unwrap()).expect("wikilink reconcile ok");

        assert!(
            edge_exists(&conn, "proj_a", "proj_b", "references"),
            "wikilink in a NESTED non-allowlisted .md must resolve to an edge"
        );
        assert_eq!(
            report.edges_inserted, 1,
            "exactly one references edge inserted from nested link"
        );
        // Action unchanged: the wikilink walk writes edges only, never chunks.
        let chunks: i64 = conn
            .query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get(0))
            .unwrap();
        assert_eq!(chunks, 1, "exactly one memory_edges row");

        let _ = std::fs::remove_dir_all(&root);
    }

    // ── VAL-006b: PDF/HTML extraction routing + content-hash cache ───────────

    /// (routing) `detect_doc_kind` classifies PDF/HTML for the extraction path
    /// and returns None for everything else (text/media). This is the dispatch
    /// decision `index_file` keys off BEFORE the media split.
    #[test]
    fn val006b_detect_doc_kind_routing() {
        use std::path::Path;
        assert_eq!(detect_doc_kind(Path::new("a.pdf")), Some(DocKind::Pdf));
        assert_eq!(detect_doc_kind(Path::new("a.PDF")), Some(DocKind::Pdf)); // case-insensitive
        assert_eq!(detect_doc_kind(Path::new("page.html")), Some(DocKind::Html));
        assert_eq!(detect_doc_kind(Path::new("page.htm")), Some(DocKind::Html));
        assert_eq!(
            detect_doc_kind(Path::new("page.xhtml")),
            Some(DocKind::Html)
        );
        // Non-extractable kinds route elsewhere:
        assert_eq!(detect_doc_kind(Path::new("note.md")), None); // → text path
        assert_eq!(detect_doc_kind(Path::new("photo.png")), None); // → media path
        assert_eq!(detect_doc_kind(Path::new("clip.mp4")), None); // → media path
        assert_eq!(detect_doc_kind(Path::new("noext")), None);
        // And PDF must NO LONGER be eligible for the text path's reader:
        // detect_media_kind still says Pdf, but index_file checks detect_doc_kind FIRST.
        assert_eq!(detect_media_kind(Path::new("a.pdf")), Some(MediaKind::Pdf));
    }

    /// (cache) `get_extracted_text` calls the extractor EXACTLY ONCE for a given
    /// content-hash: the first call (miss) runs it + caches; the second call
    /// (hit) returns the cached text WITHOUT running it. This is the seam that
    /// keeps re-index / the bulk migration from re-spawning node.
    #[test]
    fn val006b_get_extracted_text_cache_hit_skips_extractor() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());
        let calls = AtomicUsize::new(0);
        let hash = "deadbeefcafe";

        // First call → MISS → extractor runs once, text cached.
        let r1 = indexer
            .get_extracted_text(hash, || {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(Some("extracted body one".to_string()))
            })
            .expect("first get_extracted_text");
        assert_eq!(r1.as_deref(), Some("extracted body one"));
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "extractor runs on cache MISS"
        );

        // Second call (same hash) → HIT → extractor must NOT run.
        let r2 = indexer
            .get_extracted_text(hash, || {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(Some("DIFFERENT — should never be returned".to_string()))
            })
            .expect("second get_extracted_text");
        assert_eq!(
            r2.as_deref(),
            Some("extracted body one"),
            "cache HIT returns the originally-cached text"
        );
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "extractor NOT re-run on cache HIT (no re-spawn)"
        );

        // The cache row exists for this hash.
        let cached: i64 = db
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM extracted_text_cache WHERE content_hash = ?1",
                [hash],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cached, 1, "exactly one cache row for the hash");
    }

    /// (fail-soft) A per-file extraction failure (`Ok(None)`) does NOT cache and
    /// returns None — the caller then skips-with-warn.
    #[test]
    fn val006b_get_extracted_text_failure_not_cached() {
        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());
        let hash = "f00dfeed1234";

        let r = indexer
            .get_extracted_text(hash, || Ok(None))
            .expect("get_extracted_text fail-soft");
        assert_eq!(r, None, "extraction failure yields None");

        let cached: i64 = db
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM extracted_text_cache WHERE content_hash = ?1",
                [hash],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cached, 0, "a failed extraction must NOT be cached");
    }

    /// (supersedes cloud-raster) A `.pdf` routes through `index_extracted_file`
    /// (NOT `index_media_file`): with the cache pre-seeded (so no live node
    /// spawn is needed) and NO multimodal provider configured, the PDF's body
    /// text is chunked + embedded as LOCAL fastembed text and becomes
    /// FTS-searchable. The old media path would have skipped-with-warn here
    /// (no provider) and stamped 'gemini-multimodal' — proving the supersession.
    #[test]
    fn val006b_pdf_routes_to_fastembed_not_cloud_raster() {
        let db = setup_indexer_db();
        // NO .with_multimodal_provider — if the PDF took the media path it would
        // skip-with-warn (provider==None). It must take the extraction path.
        let indexer = indexer_with_embeddings(db.clone());

        let dir = std::env::temp_dir().join(format!("val006b-pdf-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let pdf_path = dir.join("whitepaper.pdf");
        // Arbitrary bytes (not a real PDF — we pre-seed the cache so the helper
        // is never spawned; only the bytes' hash + on-disk existence matter).
        let pdf_bytes = b"%PDF-1.7 fake bytes ZEBRA-MARKER-ANCHORITE";
        std::fs::write(&pdf_path, pdf_bytes).unwrap();
        let pdf_str = pdf_path.to_string_lossy().to_string();

        // Pre-seed the extracted-text cache keyed by the SAME content-hash the
        // indexer computes (hash over UTF-8-lossy bytes).
        let content_hash = hash_text(&String::from_utf8_lossy(pdf_bytes));
        let body = "# Quantum Roadmap\n\nThe ZEBRA quantum substrate enables coherent recall.\n";
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO extracted_text_cache (content_hash, text, extracted_at) VALUES (?1, ?2, 0)",
                rusqlite::params![content_hash, body],
            )
            .unwrap();

        // Index the PDF via the public dispatch.
        let res = indexer
            .index_file(&pdf_str, Some("res_quantum"), "resource", "para")
            .expect("index_file pdf");
        assert!(!res.skipped, "pdf must be indexed (not skipped)");
        assert!(res.chunks_created >= 1, "pdf body text produces >=1 chunk");

        let conn = db.lock().unwrap();

        // Embedding source is fastembed (local text), NOT gemini-multimodal.
        let src: String = conn
            .query_row(
                "SELECT embedding_source FROM memory_chunks WHERE path = ?1 LIMIT 1",
                [&pdf_str],
                |r| r.get(0),
            )
            .expect("chunk row exists");
        assert_eq!(
            src, EMBEDDING_SOURCE_FASTEMBED,
            "PDF body must be embedded via LOCAL fastembed, not the cloud-raster path"
        );

        // BODY TEXT (not the filename) is what got indexed — FTS finds a word
        // from the extracted body, not just the file name.
        let body_hits: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM memory_fts WHERE memory_fts MATCH 'quantum'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            body_hits >= 1,
            "extracted PDF BODY TEXT must be searchable via FTS (got {body_hits})"
        );

        // And the chunk text contains the body, never the raw PDF bytes.
        let chunk_text: String = conn
            .query_row(
                "SELECT text FROM memory_chunks WHERE path = ?1 LIMIT 1",
                [&pdf_str],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            chunk_text.contains("quantum") || chunk_text.contains("Quantum"),
            "chunk text is the extracted body"
        );
        assert!(
            !chunk_text.contains("%PDF-1.7"),
            "raw PDF markup must NOT be indexed"
        );

        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// (source-hash gate) Indexing the SAME unchanged PDF twice skips the second
    /// time WITHOUT touching the extractor cache (source-hash short-circuit
    /// before any extraction). Uses a real on-disk file + pre-seeded cache.
    #[test]
    fn val006b_pdf_unchanged_skips_on_second_index() {
        let db = setup_indexer_db();
        let indexer = indexer_with_embeddings(db.clone());

        let dir = std::env::temp_dir().join(format!("val006b-skip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let pdf_path = dir.join("doc.pdf");
        let pdf_bytes = b"%PDF stable bytes UNCHANGED-MARKER";
        std::fs::write(&pdf_path, pdf_bytes).unwrap();
        let pdf_str = pdf_path.to_string_lossy().to_string();

        let content_hash = hash_text(&String::from_utf8_lossy(pdf_bytes));
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO extracted_text_cache (content_hash, text, extracted_at) VALUES (?1, ?2, 0)",
                rusqlite::params![content_hash, "# Doc\n\nstable body content here."],
            )
            .unwrap();

        let r1 = indexer
            .index_file(&pdf_str, None, "resource", "para")
            .expect("first index");
        assert!(
            !r1.skipped && r1.chunks_created >= 1,
            "first index creates chunks"
        );

        let r2 = indexer
            .index_file(&pdf_str, None, "resource", "para")
            .expect("second index");
        assert!(
            r2.skipped,
            "unchanged PDF must be SKIPPED on second index (source-hash gate)"
        );
        assert_eq!(r2.chunks_created, 0, "no chunks re-created when skipped");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
