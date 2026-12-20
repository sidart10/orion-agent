//! Archive Commands (F-005 — PARA's 4th Cornerstone: Archive)
//!
//! Tauri IPC for archiving / restoring / listing PARA entities and sessions,
//! plus read access to auto-archive rules + stale candidates.
//!
//! Absorbed from WFS-archive-system::IMPL-001, refreshed for migration
//! renumber (0037 → 0051) + the C2 autopilot-pipeline routing.
//!
//! # T1 — two archive code paths
//!   `archive_item` dispatches by category:
//!   * project | area | resource → `handle_fs_archive` — a filesystem move
//!     via `para_move_directory` (validated `fs::rename`). NO new `fs::rename`
//!     calls are introduced here.
//!   * session → `handle_session_archive` — DB-only. Does NOT touch the
//!     filesystem. A single rusqlite transaction sets `is_archived=1` +
//!     `archived_at` on BOTH `session_index` AND `conversations`
//!     (dual-table invariant, see docs/architecture/orion-session-tables.md).
//!
//! # T2 — no SessionType change
//!   Archiving a session does NOT change its `type`. `is_archived` is an
//!   orthogonal flag added by migration 0051; the SessionType enum is
//!   unchanged. Archived sessions keep their original type.
//!
//! # C2 — auto-archive routes through the autopilot pipeline
//!   There is NO `auto_archive_rules` table and NO `stale_candidates` table.
//!   * An auto-archive "rule" is an `autopilots` row with `kind='archive'`.
//!   * A "stale candidate" is an `autopilot_runs` row with `status='proposed'`
//!     and `archive_entity_id` populated.
//!   `save_auto_archive_rule` mirrors the `assert_auto_opt_in` AI-WITH-YOU
//!   gate from autopilots.rs — an archive rule cannot be set to
//!   `acceptance_mode='auto'` without `explicit_user_opt_in=true`.
//!
//! # Cross-volume caveat
//!   `para_move_directory` uses `fs::rename`, which fails across volumes
//!   (EXDEV). The error is surfaced verbatim — the command fails cleanly
//!   rather than corrupting state.

use crate::db::DbState;
use crate::vault::paths::get_orion_home_from_env;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::State;

// =============================================================================
// Types
// =============================================================================

/// One archived item, as surfaced to the Archive hub UI.
///
/// For filesystem entities (project/area/resource) the fields describe an
/// archived directory under `<vault>/Archive/<Category>/`. For sessions the
/// fields are projected from `session_index`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedItem {
    /// Entity id. For fs entities this is the directory basename; for sessions
    /// it is `session_index.id`.
    pub id: String,
    /// 'project' | 'area' | 'resource' | 'session'.
    pub category: String,
    /// Human-readable display name.
    pub name: String,
    /// Absolute filesystem path (fs entities) or NULL (sessions).
    pub path: Option<String>,
    /// ISO 8601 archive timestamp; best-effort for fs entities (dir mtime).
    pub archived_at: Option<String>,
    /// Original session type, kept for display (sessions only; NULL for fs).
    pub session_type: Option<String>,
}

/// One auto-archive rule — an `autopilots` row with `kind='archive'`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoArchiveRule {
    pub id: String,
    pub name: String,
    /// 'project' | 'area' | 'resource' | 'session'.
    pub archive_category: Option<String>,
    /// Idle-days threshold before an entity becomes a stale candidate.
    pub archive_days_idle: Option<i64>,
    /// 'suggest' | 'auto' — DEFAULT 'suggest' (AI-WITH-YOU gate).
    pub acceptance_mode: String,
    /// 'active' | 'paused' | 'archived'.
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

/// One stale candidate — an `autopilot_runs` row with `status='proposed'` and
/// `archive_entity_id` populated. Read-only; never created by these commands.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaleCandidate {
    pub id: String,
    pub autopilot_id: String,
    /// The PARA entity / session proposed for archival.
    pub archive_entity_id: String,
    /// 'project' | 'area' | 'resource' | 'session'.
    pub archive_entity_type: Option<String>,
    /// Human-readable reason the entity is stale.
    pub archive_reason: Option<String>,
    /// Always 'proposed' for a candidate (the AI-WITH-YOU seam).
    pub status: String,
    pub triggered_at: String,
}

/// Request payload for `save_auto_archive_rule`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAutoArchiveRuleRequest {
    /// Present → UPDATE; absent → INSERT a new rule.
    pub id: Option<String>,
    pub name: String,
    /// 'project' | 'area' | 'resource' | 'session'.
    pub archive_category: String,
    pub archive_days_idle: i64,
    /// 'suggest' | 'auto'. Defaults to 'suggest'.
    pub acceptance_mode: Option<String>,
    /// AI-WITH-YOU gate — required to set `acceptance_mode='auto'`.
    #[serde(default)]
    pub explicit_user_opt_in: bool,
    /// Whether the rule is active. `true`/absent → `status='active'`,
    /// `false` → `status='paused'` (the engine skips paused rules).
    #[serde(default)]
    pub enabled: Option<bool>,
}

// =============================================================================
// Constants
// =============================================================================

/// Sentinel agent id seeded by migration 0051. Archive-rule `autopilots` rows
/// point `agent_id` at this row to satisfy the NOT-NULL FK without rebuilding
/// the `autopilots` table. The sentinel agent is never dispatched.
///
/// KEEP IN SYNC with the same constant in two other places:
///   * `src/db/migrations/runner.ts` (`const ARCHIVE_SENTINEL_AGENT_ID`)
///   * `src/db/migrations/0051_archive_columns_up.sql` (the `INSERT OR IGNORE
///     INTO agents` literal)
/// There is no shared constant mechanism across the Rust ⇄ TS boundary — a
/// typo in any one silently breaks the archive-rule FK linkage.
const ARCHIVE_SENTINEL_AGENT_ID: &str = "agent_system_archive";

/// Fixed `task_title_template` for archive-rule rows (the column is NOT NULL;
/// an archive rule has no task title — see migration 0051 header).
///
/// KEEP IN SYNC with the `[archive-rule]` literal in `runner.ts`
/// (`applyMigration0051` header comment) and `0051_archive_columns_up.sql`.
const ARCHIVE_RULE_TITLE_SENTINEL: &str = "[archive-rule]";

// =============================================================================
// Validation helpers
// =============================================================================

/// Map a PARA category to its top-level vault directory name.
/// Uppercase per docs/architecture/vault-directory-conventions.md.
fn category_dir(category: &str) -> Result<&'static str, String> {
    match category {
        "project" => Ok("Projects"),
        "area" => Ok("Areas"),
        "resource" => Ok("Resources"),
        other => Err(format!(
            "category '{}' is not a filesystem entity (expected project|area|resource)",
            other
        )),
    }
}

/// Validate a category string covers all four archive entity types.
fn validate_category(category: &str) -> Result<(), String> {
    match category {
        "project" | "area" | "resource" | "session" => Ok(()),
        other => Err(format!(
            "invalid category '{}' (allowed: project, area, resource, session)",
            other
        )),
    }
}

/// AI-WITH-YOU gate — mirrors `autopilots.rs::assert_auto_opt_in`. Reject
/// `acceptance_mode='auto'` unless the caller has explicitly opted this rule
/// into silent auto-run. Returns Ok(()) when the combination is legal.
fn assert_auto_opt_in(requested: &str, explicit_user_opt_in: bool) -> Result<(), String> {
    if requested == "auto" && !explicit_user_opt_in {
        return Err(
            "Cannot set acceptance_mode='auto' on an auto-archive rule without \
             explicit_user_opt_in=true. This gate enforces ai-with-you-gate.md \
             rule #1 (classify-without-accept): users must consciously opt a \
             specific archive rule into silent auto-archive."
                .to_string(),
        );
    }
    Ok(())
}

fn validate_acceptance_mode(value: &str) -> Result<(), String> {
    match value {
        "suggest" | "auto" => Ok(()),
        other => Err(format!(
            "invalid acceptance_mode '{}' (allowed: suggest, auto)",
            other
        )),
    }
}

/// `auto_<millis>_<rand6>` — same ULID-ish scheme as autopilots.rs.
fn new_archive_rule_id() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let rand: [u8; 6] = rand::random();
    format!(
        "auto_{}_{}",
        millis,
        rand.iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>()
    )
}

/// Best-effort ISO 8601 timestamp of a directory's last modification.
fn dir_modified_iso(path: &std::path::Path) -> Option<String> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    let dt: chrono::DateTime<chrono::Utc> = modified.into();
    Some(dt.to_rfc3339())
}

// =============================================================================
// (a) list_archived_items
// =============================================================================

/// List archived items for one category.
///
/// * project | area | resource → scans `<vault>/Archive/<Category>/` for
///   archived directories (recursing one level into `YYYY-MM/` buckets).
/// * session → `SELECT FROM session_index WHERE is_archived = 1`.
///
/// `sort` and `filter` are accepted for API stability; sorting is
/// archived-at DESC and `filter` is a case-insensitive name substring.
#[tauri::command]
pub fn list_archived_items(
    category: String,
    sort: Option<String>,
    filter: Option<String>,
    db: State<'_, DbState>,
) -> Result<Vec<ArchivedItem>, String> {
    validate_category(&category)?;
    let _ = sort; // archived-at DESC is the only ordering in v1.
    let name_filter = filter
        .as_deref()
        .map(|f| f.trim().to_lowercase())
        .filter(|f| !f.is_empty());

    let mut items: Vec<ArchivedItem> = if category == "session" {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;

        let mut stmt = match conn.prepare(
            "SELECT id, display_name, type, archived_at
             FROM session_index
             WHERE is_archived = 1
             ORDER BY archived_at DESC",
        ) {
            Ok(s) => s,
            Err(e) => {
                if e.to_string().contains("no such") {
                    return Ok(Vec::new());
                }
                return Err(format!("list_archived_items prepare failed: {}", e));
            }
        };

        // Collect into an owned Vec inside this scope so the `stmt`/`conn`
        // borrows are released before the `if` block closes.
        let session_items: Vec<ArchivedItem> = stmt
            .query_map([], |row| {
                Ok(ArchivedItem {
                    id: row.get(0)?,
                    category: "session".to_string(),
                    name: row.get(1)?,
                    path: None,
                    archived_at: row.get(3)?,
                    session_type: row.get::<_, Option<String>>(2)?,
                })
            })
            .map_err(|e| format!("list_archived_items query failed: {}", e))?
            .filter_map(|r| r.ok())
            .collect();
        session_items
    } else {
        // Filesystem entity — scan the archive tree tolerant of writer drift
        // (RC3): canonical `Archive/<Category>/<YYYY-MM>/`, lowercase variants,
        // and legacy flat `Archive/<slug>` orphans attributed via archived_from.
        scan_fs_archived(&category)?
    };

    if let Some(ref needle) = name_filter {
        items.retain(|i| i.name.to_lowercase().contains(needle));
    }
    items.sort_by(|a, b| b.archived_at.cmp(&a.archived_at));
    Ok(items)
}

/// True when `name` looks like a `YYYY-MM` archive bucket.
fn is_year_month_bucket(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() == 7
        && bytes[..4].iter().all(|b| b.is_ascii_digit())
        && bytes[4] == b'-'
        && bytes[5..].iter().all(|b| b.is_ascii_digit())
}

/// Build an `ArchivedItem` for an archived filesystem directory.
fn fs_archived_item(category: &str, path: &std::path::Path) -> ArchivedItem {
    let basename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    ArchivedItem {
        id: basename.clone(),
        category: category.to_string(),
        name: basename,
        path: Some(path.to_string_lossy().to_string()),
        archived_at: dir_modified_iso(path),
        session_type: None,
    }
}

/// Scan one archive category root (e.g. `Archive/Projects`) for archived entity
/// dirs — recursing one level into `YYYY-MM/` buckets and tolerating dirs placed
/// directly under the category. A missing root is not an error.
fn scan_category_root(category: &str, root: &std::path::Path, out: &mut Vec<ArchivedItem>) {
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let basename = entry.file_name().to_string_lossy().to_string();
            if is_year_month_bucket(&basename) {
                if let Ok(bucket_entries) = std::fs::read_dir(&path) {
                    for inner in bucket_entries.flatten() {
                        let inner_path = inner.path();
                        if inner_path.is_dir() {
                            out.push(fs_archived_item(category, &inner_path));
                        }
                    }
                }
            } else {
                out.push(fs_archived_item(category, &path));
            }
        }
    }
}

/// Normalize a manifest `archived_from` value to a canonical lowercase-singular
/// PARA category (`project`/`area`/`resource`). Accepts either the directory
/// form (`Projects`) or the type form (`project`). Returns None when absent or
/// unrecognized.
fn normalize_category(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_lowercase();
    if let Some(stripped) = s.strip_suffix('s') {
        s = stripped.to_string();
    }
    match s.as_str() {
        "project" | "area" | "resource" => Some(s),
        _ => None,
    }
}

/// Read `archived_from` from a bundle's manifest (`index.md` first, then legacy
/// `_meta.yaml`), normalized to a canonical category. None when no manifest
/// carries a usable value.
fn read_archived_from(dir: &std::path::Path) -> Option<String> {
    for name in ["index.md", "_meta.yaml"] {
        let p = dir.join(name);
        if p.is_file() {
            if let Ok(text) = std::fs::read_to_string(&p) {
                if let Ok(value) = crate::para::frontmatter::read_manifest(&text) {
                    if let Some(af) = value.get("archived_from").and_then(|v| v.as_str()) {
                        if let Some(cat) = normalize_category(af) {
                            return Some(cat);
                        }
                    }
                }
            }
        }
    }
    None
}

/// Collect every archived filesystem entity for `category`, tolerant of the
/// historical writer divergence (RC3): scans the canonical `Archive/<Category>/`
/// AND a lowercase variant (`Archive/areas`), PLUS legacy flat dirs written
/// directly at `Archive/<slug>` (no category bucket) whose manifest
/// `archived_from` attributes them to this category. Deduplicated by path so an
/// entity surfaced by more than one scan is listed once.
fn scan_fs_archived(category: &str) -> Result<Vec<ArchivedItem>, String> {
    let dir_name = category_dir(category)?;
    let archive_base = get_orion_home_from_env().join("Archive");
    let mut scanned: Vec<ArchivedItem> = Vec::new();

    // 1. Canonical category root + a lowercase-cased variant (convention drift).
    scan_category_root(category, &archive_base.join(dir_name), &mut scanned);
    let lower = dir_name.to_lowercase();
    if lower != dir_name {
        scan_category_root(category, &archive_base.join(&lower), &mut scanned);
    }

    // 2. Legacy flat orphans at Archive/<slug> (no category bucket). Attribute
    //    by manifest archived_from; skip the known category dirs + YYYY-MM buckets.
    let category_dir_names = [
        "Projects",
        "Areas",
        "Resources",
        "projects",
        "areas",
        "resources",
    ];
    if let Ok(entries) = std::fs::read_dir(&archive_base) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let basename = entry.file_name().to_string_lossy().to_string();
            if category_dir_names.contains(&basename.as_str()) || is_year_month_bucket(&basename) {
                continue;
            }
            if read_archived_from(&path).as_deref() == Some(category) {
                scanned.push(fs_archived_item(category, &path));
            }
        }
    }

    // 3. Dedup by path (an entity reachable via two scans is listed once).
    let mut seen = std::collections::HashSet::new();
    scanned.retain(|i| match &i.path {
        Some(p) => seen.insert(p.clone()),
        None => true,
    });
    Ok(scanned)
}

// =============================================================================
// (b) archive_item
// =============================================================================

/// An open task blocking a project archive, surfaced for the decision dialog.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveOpenTask {
    pub id: String,
    pub title: String,
    pub status: String,
}

/// Outcome of `archive_item` (open-tasks seam).
///
/// `status == "archived"` — done. `status == "needsDecision"` — the project
/// has open tasks and no `open_task_action` was supplied; NOTHING was written.
/// The frontend renders the decision dialog from `open_tasks` and re-calls
/// with the user's choice (AI-with-you: the user owns this decision).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveItemOutcome {
    pub status: String,
    pub open_tasks: Vec<ArchiveOpenTask>,
}

impl ArchiveItemOutcome {
    fn archived() -> Self {
        Self {
            status: "archived".to_string(),
            open_tasks: Vec::new(),
        }
    }
}

/// Archive a PARA entity or session.
///
/// * project | area | resource → `handle_fs_archive` — moves the entity
///   directory into `<vault>/Archive/<Category>/<YYYY-MM>/` via the existing
///   `para_move_directory` command. `source_path` (the entity's current
///   absolute directory) is required for fs entities.
/// * session → `handle_session_archive` — DB-only dual-table transaction.
///   `source_path` is ignored for sessions.
///
/// Open-tasks seam (projects only): `open_task_action` is `'archive'` (freeze
/// open tasks with the project) or `'move'` + `move_to_project_id` (re-parent
/// open tasks to a successor project). Omitted while open tasks exist →
/// `needsDecision` outcome, no writes.
#[tauri::command]
pub fn archive_item(
    id: String,
    category: String,
    source_path: Option<String>,
    open_task_action: Option<String>,
    move_to_project_id: Option<String>,
    db: State<'_, DbState>,
) -> Result<ArchiveItemOutcome, String> {
    validate_category(&category)?;
    if id.trim().is_empty() {
        return Err("archive_item: id is required".to_string());
    }

    if category == "session" {
        handle_session_archive(&id, &db)?;
        Ok(ArchiveItemOutcome::archived())
    } else {
        let src = source_path.ok_or_else(|| {
            "archive_item: source_path is required for project/area/resource entities".to_string()
        })?;
        handle_fs_archive(
            &category,
            &id,
            &src,
            open_task_action.as_deref(),
            move_to_project_id.as_deref(),
        )
    }
}

/// Canonical archive destination for a PARA filesystem entity — the SINGLE
/// SOURCE OF TRUTH shared by the UI archive (`handle_fs_archive`) and the
/// sidecar bridge (`para_invoke::archive_entity_fs_core`):
/// `<vault>/Archive/<Category>/<YYYY-MM>/<basename>`. Returns `(dest, basename)`.
///
/// Resolves the vault root via `get_orion_home_from_env()`; the env-free core is
/// `archive_dest_under` (unit-testable).
pub(crate) fn compute_archive_destination(
    category: &str,
    source_path: &str,
) -> Result<(PathBuf, String), String> {
    archive_dest_under(&get_orion_home_from_env(), category, source_path)
}

/// Pure destination computation under an explicit vault root (no env / no I/O),
/// so the canonical nested-path shape is deterministically unit-testable.
fn archive_dest_under(
    vault_root: &std::path::Path,
    category: &str,
    source_path: &str,
) -> Result<(PathBuf, String), String> {
    let dir_name = category_dir(category)?;
    let basename = std::path::Path::new(source_path)
        .file_name()
        .ok_or_else(|| {
            format!(
                "archive_item: source_path '{}' has no basename",
                source_path
            )
        })?
        .to_string_lossy()
        .to_string();
    let year_month = chrono::Utc::now().format("%Y-%m").to_string();
    let dest = vault_root
        .join("Archive")
        .join(dir_name)
        .join(&year_month)
        .join(&basename);
    Ok((dest, basename))
}

/// Filesystem archive — delegates to the SINGLE WRITER OF RECORD
/// (`para_invoke::archive_entity_fs_core`): canonical nested dest, overwrite
/// guard, validated move, DB `status`/`path` update, task cascade (open-tasks
/// seam), reindex enqueue, audit row, and rollback-on-DB-failure. The UI and
/// the sidecar agent path now share one implementation (RC3 single-writer; the
/// old move-only UI path that never flipped DB `status` is replaced).
fn handle_fs_archive(
    category: &str,
    id: &str,
    source_path: &str,
    open_task_action: Option<&str>,
    move_to_project_id: Option<&str>,
) -> Result<ArchiveItemOutcome, String> {
    use crate::sidecar::registry::para_invoke::{archive_entity_fs_core, ArchiveFsOutcome};
    match archive_entity_fs_core(
        category,
        id,
        source_path,
        open_task_action,
        move_to_project_id,
    )? {
        ArchiveFsOutcome::Archived { .. } => Ok(ArchiveItemOutcome::archived()),
        ArchiveFsOutcome::NeedsDecision { open_tasks } => Ok(ArchiveItemOutcome {
            status: "needsDecision".to_string(),
            open_tasks: open_tasks
                .into_iter()
                .map(|t| ArchiveOpenTask {
                    id: t.id,
                    title: t.title,
                    status: t.status,
                })
                .collect(),
        }),
    }
}

/// Session archive — DB-only. Sets `is_archived=1` + `archived_at` on BOTH
/// `session_index` AND `conversations` inside a single transaction.
///
/// `id` is the `session_index.id`. The matching conversation is resolved via
/// `session_index.conversation_id`. The dual-table write is atomic — a partial
/// write would make the session vanish from the sidebar on restart.
fn handle_session_archive(session_id: &str, db: &State<'_, DbState>) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    archive_session_in_conn(&conn, session_id)
}

/// Inner dual-table session-archive transaction — operates on a bare
/// `Connection` so it is unit-testable without a Tauri `State` wrapper
/// (the `State` is hard to fake in tests; see archive.rs tests + agents.rs).
///
/// Sets `is_archived=1` + `archived_at` on BOTH `session_index` AND
/// `conversations` in ONE `unchecked_transaction` — a failure on either UPDATE
/// drops the tx (RAII rollback), so there is no partial-write window. An
/// unknown `session_id` fails BEFORE any UPDATE, leaving both tables untouched.
fn archive_session_in_conn(conn: &rusqlite::Connection, session_id: &str) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("archive_item: failed to open transaction: {}", e))?;

    // Resolve the conversation id; fail clearly if the session is unknown.
    let conversation_id: String = tx
        .query_row(
            "SELECT conversation_id FROM session_index WHERE id = ?1",
            params![session_id],
            |row| row.get(0),
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                format!("archive_item: session '{}' not found", session_id)
            }
            other => format!("archive_item: session lookup failed: {}", other),
        })?;

    tx.execute(
        "UPDATE session_index SET is_archived = 1, archived_at = ?1 WHERE id = ?2",
        params![now, session_id],
    )
    .map_err(|e| format!("archive_item: session_index update failed: {}", e))?;

    tx.execute(
        "UPDATE conversations SET is_archived = 1, archived_at = ?1 WHERE id = ?2",
        params![now, conversation_id],
    )
    .map_err(|e| format!("archive_item: conversations update failed: {}", e))?;

    tx.commit()
        .map_err(|e| format!("archive_item: failed to commit transaction: {}", e))?;
    Ok(())
}

// =============================================================================
// (c) restore_from_archive
// =============================================================================

/// Restore an archived entity or session.
///
/// * project | area | resource → reverses the filesystem move AND flips the DB
///   row back to `status='active'` (repointing `path`), the inverse of the
///   Step-2 archive. `source_path` (the entity's current location inside
///   `Archive/`) is required.
///   `destination` is resolved server-side:
///   * `'original'`, or absent/null → restore to `<vault>/<Category>/<basename>`
///     (the entity's home PARA category, reconstructed from `category` + the
///     archived directory basename).
///   * `'inbox'` → restore to `<vault>/Inbox`.
///   * any absolute path → used verbatim (the "move into a project" case).
/// * session → clears `is_archived` + `archived_at` on BOTH `session_index`
///   AND `conversations` in one transaction. `source_path`/`destination` are
///   ignored for sessions.
///
/// `preserve_links` / `reactivate_agents` are accepted for API stability with
/// the Archive restore dialog; they are no-ops at the backend layer (the
/// frontend owns link/agent re-wiring).
#[tauri::command]
pub fn restore_from_archive(
    id: String,
    category: String,
    source_path: Option<String>,
    destination: Option<String>,
    preserve_links: Option<bool>,
    reactivate_agents: Option<bool>,
    db: State<'_, DbState>,
) -> Result<(), String> {
    validate_category(&category)?;
    if id.trim().is_empty() {
        return Err("restore_from_archive: id is required".to_string());
    }
    let _ = (preserve_links, reactivate_agents); // frontend-owned (see doc).

    if category == "session" {
        handle_session_restore(&id, &db)
    } else {
        let src = source_path.ok_or_else(|| {
            "restore_from_archive: source_path is required for project/area/resource entities"
                .to_string()
        })?;
        handle_fs_restore(&category, &src, destination.as_deref())
    }
}

/// Resolve a restore `destination` to an absolute target directory.
///
/// Sentinels are resolved server-side so the frontend never has to compute a
/// vault-internal path:
/// * `None` / `Some("original")` → `<vault>/<Category>/<basename>` (the
///   entity's home PARA category, from `category` + the source basename).
/// * `Some("inbox")` → `<vault>/Inbox/<basename>`.
/// * `Some(abs_path)` → `abs_path` verbatim (move-into-a-project case). If
///   `abs_path` is an existing directory the entity keeps its basename inside
///   it; otherwise the path is used as-is.
fn resolve_restore_destination(
    category: &str,
    source: &std::path::Path,
    destination: Option<&str>,
) -> Result<PathBuf, String> {
    let basename = source.file_name().ok_or_else(|| {
        format!(
            "restore_from_archive: source_path '{}' has no basename",
            source.display()
        )
    })?;

    let sentinel = destination.map(|d| d.trim()).filter(|d| !d.is_empty());
    match sentinel {
        // Default + explicit 'original' → entity's home PARA category.
        None | Some("original") => {
            let dir_name = category_dir(category)?;
            Ok(get_orion_home_from_env().join(dir_name).join(basename))
        }
        // 'inbox' → the vault Inbox.
        Some("inbox") => Ok(get_orion_home_from_env().join("Inbox").join(basename)),
        // An absolute path → used verbatim (move into a project / custom dir).
        Some(path) => {
            let dest_input = PathBuf::from(path);
            if !dest_input.is_absolute() {
                return Err(format!(
                    "restore_from_archive: destination '{}' must be 'original', \
                     'inbox', or an absolute path",
                    path
                ));
            }
            // If the path is an existing directory, restore INTO it.
            if dest_input.is_dir() {
                Ok(dest_input.join(basename))
            } else {
                Ok(dest_input)
            }
        }
    }
}

/// Filesystem restore — moves the entity directory out of `Archive/` back to
/// the resolved destination, THEN flips the DB row back to `'active'` and
/// repoints its `path` (the symmetric inverse of the Step-2 single-writer
/// archive — RC3). Without the DB flip a restored entity stays `status='archived'`
/// and remains hidden from the sidebar, mirroring the original archive bug.
///
/// The DB mutation (`para_invoke::restore_entity_db_mutation`) is keyed on the
/// archived `path`, not `id` (the Archive hub passes the dir basename as `id`),
/// and treats a 0-row match as success (legacy flat orphans were never archived
/// in the DB). On a genuine DB failure the move is ROLLED BACK so disk and DB
/// never diverge. Destination resolution stays in `resolve_restore_destination`
/// (sentinel-aware) — it is path-shape-agnostic, so nested AND flat-orphan
/// sources both restore correctly.
fn handle_fs_restore(
    category: &str,
    source_path: &str,
    destination: Option<&str>,
) -> Result<(), String> {
    let _ = category_dir(category)?; // reject 'session' early (defensive).
    let source = PathBuf::from(source_path);
    let final_dest = resolve_restore_destination(category, &source, destination)?;

    // Overwrite guard (BE-M1) — a clear error beats an opaque move failure
    // (or, onto an empty dir, a silent replace).
    if final_dest.exists() {
        return Err(format!(
            "restore_from_archive: an entity already exists at '{}'. Restore \
             aborted to avoid overwriting it.",
            final_dest.display()
        ));
    }

    let final_dest_str = final_dest.to_string_lossy().to_string();

    // Move the directory out of Archive/ back to its destination.
    super::para::para_move_directory(source_path.to_string(), final_dest_str.clone())?;

    // Flip the DB row back to 'active' + repoint its path. Roll the move back on
    // a genuine DB failure so disk and DB never diverge (0 rows changed = a
    // legacy orphan never archived in the DB, which is fine).
    if let Err(e) = crate::sidecar::registry::para_invoke::restore_entity_db_mutation(
        category,
        source_path,
        &final_dest_str,
    ) {
        let _ = super::para::para_move_directory(final_dest_str, source_path.to_string());
        return Err(e);
    }
    Ok(())
}

/// Session restore — clears `is_archived` + `archived_at` on BOTH tables.
fn handle_session_restore(session_id: &str, db: &State<'_, DbState>) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    restore_session_in_conn(&conn, session_id)
}

/// Inner dual-table session-restore transaction — operates on a bare
/// `Connection` so it is unit-testable without a Tauri `State` wrapper.
///
/// Clears `is_archived` + `archived_at` on BOTH `session_index` AND
/// `conversations` in ONE transaction. An unknown `session_id` fails before
/// any UPDATE.
fn restore_session_in_conn(conn: &rusqlite::Connection, session_id: &str) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("restore_from_archive: failed to open transaction: {}", e))?;

    let conversation_id: String = tx
        .query_row(
            "SELECT conversation_id FROM session_index WHERE id = ?1",
            params![session_id],
            |row| row.get(0),
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                format!("restore_from_archive: session '{}' not found", session_id)
            }
            other => format!("restore_from_archive: session lookup failed: {}", other),
        })?;

    tx.execute(
        "UPDATE session_index SET is_archived = 0, archived_at = NULL WHERE id = ?1",
        params![session_id],
    )
    .map_err(|e| format!("restore_from_archive: session_index update failed: {}", e))?;

    tx.execute(
        "UPDATE conversations SET is_archived = 0, archived_at = NULL WHERE id = ?1",
        params![conversation_id],
    )
    .map_err(|e| format!("restore_from_archive: conversations update failed: {}", e))?;

    tx.commit()
        .map_err(|e| format!("restore_from_archive: failed to commit transaction: {}", e))?;
    Ok(())
}

// =============================================================================
// (d) get_stale_candidates — READ-ONLY
// =============================================================================

/// List stale archive candidates. READ-ONLY — never archives anything.
///
/// C2: a candidate is an `autopilot_runs` row with `status='proposed'` and
/// `archive_entity_id` populated. There is no `stale_candidates` table.
/// The nightly stale-detection cron (IMPL-015) writes these proposed rows;
/// this command only reads them for the Archive hub's candidate review seam.
#[tauri::command]
pub fn get_stale_candidates(db: State<'_, DbState>) -> Result<Vec<StaleCandidate>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = match conn.prepare(
        "SELECT id, autopilot_id, archive_entity_id, archive_entity_type,
                archive_reason, status, triggered_at
         FROM autopilot_runs
         WHERE status = 'proposed' AND archive_entity_id IS NOT NULL
         ORDER BY triggered_at DESC",
    ) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such") {
                return Ok(Vec::new());
            }
            return Err(format!("get_stale_candidates prepare failed: {}", e));
        }
    };

    let rows = stmt
        .query_map([], |row| {
            Ok(StaleCandidate {
                id: row.get(0)?,
                autopilot_id: row.get(1)?,
                archive_entity_id: row.get(2)?,
                archive_entity_type: row.get::<_, Option<String>>(3)?,
                archive_reason: row.get::<_, Option<String>>(4)?,
                status: row.get(5)?,
                triggered_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("get_stale_candidates query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(rows)
}

// =============================================================================
// (e) get_auto_archive_rules
// =============================================================================

/// List auto-archive rules.
///
/// C2: an auto-archive rule is an `autopilots` row with `kind='archive'`.
/// Archived (soft-deleted, `status='archived'`) rules are excluded.
#[tauri::command]
pub fn get_auto_archive_rules(db: State<'_, DbState>) -> Result<Vec<AutoArchiveRule>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = match conn.prepare(
        "SELECT id, name, archive_category, archive_days_idle,
                acceptance_mode, status, created_at, updated_at
         FROM autopilots
         WHERE kind = 'archive' AND status != 'archived'
         ORDER BY created_at DESC",
    ) {
        Ok(s) => s,
        Err(e) => {
            if e.to_string().contains("no such") {
                return Ok(Vec::new());
            }
            return Err(format!("get_auto_archive_rules prepare failed: {}", e));
        }
    };

    let rows = stmt
        .query_map([], |row| {
            Ok(AutoArchiveRule {
                id: row.get(0)?,
                name: row.get(1)?,
                archive_category: row.get::<_, Option<String>>(2)?,
                archive_days_idle: row.get::<_, Option<i64>>(3)?,
                acceptance_mode: row.get(4)?,
                status: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })
        .map_err(|e| format!("get_auto_archive_rules query failed: {}", e))?
        .filter_map(|r| r.ok())
        .collect();

    Ok(rows)
}

// =============================================================================
// (f) save_auto_archive_rule
// =============================================================================

/// Create or update an auto-archive rule.
///
/// C2: writes an `autopilots` row with `kind='archive'`. The NOT-NULL
/// `agent_id` / `task_title_template` columns are satisfied with the sentinel
/// agent (`agent_system_archive`, seeded by migration 0051) and the sentinel
/// title `[archive-rule]` — no `autopilots` table rebuild was needed.
///
/// AI-WITH-YOU gate: `acceptance_mode='auto'` is rejected unless
/// `explicit_user_opt_in=true` (mirrors `autopilots.rs::assert_auto_opt_in`).
#[tauri::command]
pub fn save_auto_archive_rule(
    rule: SaveAutoArchiveRuleRequest,
    db: State<'_, DbState>,
) -> Result<AutoArchiveRule, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    save_auto_archive_rule_in_conn(&conn, &rule)
}

/// Inner create/update for an auto-archive rule — operates on a bare
/// `Connection` so it is unit-testable without a Tauri `State` wrapper.
///
/// Runs the SAME validation as the command (name, category, days_idle,
/// acceptance_mode) AND the AI-WITH-YOU `assert_auto_opt_in` gate at this
/// (command-equivalent) layer — `acceptance_mode='auto'` is rejected unless
/// `explicit_user_opt_in=true`.
fn save_auto_archive_rule_in_conn(
    conn: &rusqlite::Connection,
    rule: &SaveAutoArchiveRuleRequest,
) -> Result<AutoArchiveRule, String> {
    if rule.name.trim().is_empty() {
        return Err("save_auto_archive_rule: name is required".to_string());
    }
    // archive_category must be one of the four entity types.
    validate_category(&rule.archive_category)?;
    if rule.archive_days_idle < 1 {
        return Err("save_auto_archive_rule: archive_days_idle must be >= 1".to_string());
    }

    let acceptance_mode = rule.acceptance_mode.as_deref().unwrap_or("suggest");
    validate_acceptance_mode(acceptance_mode)?;
    // AI-WITH-YOU gate — same discipline as autopilot creation.
    assert_auto_opt_in(acceptance_mode, rule.explicit_user_opt_in)?;

    // enabled=false persists as status='paused'; true/absent as 'active'.
    // This is the ONLY write path that can pause an archive rule — the enable
    // toggle in Settings round-trips through here.
    let status = if rule.enabled.unwrap_or(true) {
        "active"
    } else {
        "paused"
    };

    let id = match &rule.id {
        Some(existing) if !existing.trim().is_empty() => {
            // UPDATE — only the archive-rule fields (never agent_id/template).
            let changed = conn
                .execute(
                    "UPDATE autopilots
                     SET name = ?1, archive_category = ?2, archive_days_idle = ?3,
                         acceptance_mode = ?4, status = ?5, updated_at = datetime('now')
                     WHERE id = ?6 AND kind = 'archive'",
                    params![
                        rule.name,
                        rule.archive_category,
                        rule.archive_days_idle,
                        acceptance_mode,
                        status,
                        existing,
                    ],
                )
                .map_err(|e| format!("save_auto_archive_rule update failed: {}", e))?;
            if changed == 0 {
                return Err(format!(
                    "save_auto_archive_rule: archive rule '{}' not found",
                    existing
                ));
            }
            existing.clone()
        }
        _ => {
            // INSERT — kind='archive', sentinel agent + sentinel title.
            let new_id = new_archive_rule_id();
            conn.execute(
                "INSERT INTO autopilots (
                    id, name, description, agent_id, project_id, task_title_template,
                    priority, status, acceptance_mode, concurrency_policy,
                    kind, archive_category, archive_days_idle,
                    created_at, updated_at
                 ) VALUES (?1, ?2, NULL, ?3, NULL, ?4,
                           3, ?5, ?6, 'skip',
                           'archive', ?7, ?8,
                           datetime('now'), datetime('now'))",
                params![
                    new_id,
                    rule.name,
                    ARCHIVE_SENTINEL_AGENT_ID,
                    ARCHIVE_RULE_TITLE_SENTINEL,
                    status,
                    acceptance_mode,
                    rule.archive_category,
                    rule.archive_days_idle,
                ],
            )
            .map_err(|e| format!("save_auto_archive_rule insert failed: {}", e))?;
            new_id
        }
    };

    conn.query_row(
        "SELECT id, name, archive_category, archive_days_idle,
                acceptance_mode, status, created_at, updated_at
         FROM autopilots WHERE id = ?1",
        params![id],
        |row| {
            Ok(AutoArchiveRule {
                id: row.get(0)?,
                name: row.get(1)?,
                archive_category: row.get::<_, Option<String>>(2)?,
                archive_days_idle: row.get::<_, Option<i64>>(3)?,
                acceptance_mode: row.get(4)?,
                status: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        },
    )
    .map_err(|e| format!("save_auto_archive_rule readback failed: {}", e))
}

// =============================================================================
// (g) get_archive_category_counts — READ-ONLY
// =============================================================================

/// Per-category archived-item counts, for the Archive hub's category nav.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCategoryCounts {
    /// Archived project directories under `Archive/Projects/`.
    pub project: i64,
    /// Archived area directories under `Archive/Areas/`.
    pub area: i64,
    /// Archived resource directories under `Archive/Resources/`.
    pub resource: i64,
    /// Archived sessions (`session_index.is_archived = 1`).
    pub session: i64,
}

/// Count the archived entity directories under `<vault>/Archive/<dir_name>/`.
///
/// Mirrors `list_archived_items`'s scan: archived entities live one level deep
/// inside `YYYY-MM/` buckets, but a directory placed directly under the
/// category is also counted. A missing archive root counts as 0.
fn count_archived_fs_entities(dir_name: &str) -> i64 {
    let archive_root: PathBuf = get_orion_home_from_env().join("Archive").join(dir_name);

    let mut count: i64 = 0;
    if let Ok(entries) = std::fs::read_dir(&archive_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let basename = entry.file_name().to_string_lossy().to_string();
            if is_year_month_bucket(&basename) {
                if let Ok(bucket_entries) = std::fs::read_dir(&path) {
                    for inner in bucket_entries.flatten() {
                        if inner.path().is_dir() {
                            count += 1;
                        }
                    }
                }
            } else {
                // Tolerate archived dirs placed directly under the category.
                count += 1;
            }
        }
    }
    count
}

/// Return the count of archived items per category, for the Archive hub UI.
///
/// READ-ONLY. project/area/resource counts are filesystem scans of
/// `Archive/<Category>/`; the session count is `SELECT COUNT(*) FROM
/// session_index WHERE is_archived = 1`. A missing `is_archived` column (DB
/// not yet migrated) yields a session count of 0 rather than an error.
#[tauri::command]
pub fn get_archive_category_counts(
    db: State<'_, DbState>,
) -> Result<ArchiveCategoryCounts, String> {
    let project = count_archived_fs_entities("Projects");
    let area = count_archived_fs_entities("Areas");
    let resource = count_archived_fs_entities("Resources");

    let session: i64 = {
        let conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        match conn.query_row(
            "SELECT COUNT(*) FROM session_index WHERE is_archived = 1",
            [],
            |row| row.get(0),
        ) {
            Ok(n) => n,
            Err(e) => {
                // Pre-migration DB (no is_archived column) → 0, not an error.
                if e.to_string().contains("no such") {
                    0
                } else {
                    return Err(format!(
                        "get_archive_category_counts session count failed: {}",
                        e
                    ));
                }
            }
        }
    };

    Ok(ArchiveCategoryCounts {
        project,
        area,
        resource,
        session,
    })
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn category_dir_maps_fs_entities() {
        assert_eq!(category_dir("project").unwrap(), "Projects");
        assert_eq!(category_dir("area").unwrap(), "Areas");
        assert_eq!(category_dir("resource").unwrap(), "Resources");
    }

    #[test]
    fn category_dir_rejects_session() {
        assert!(category_dir("session").is_err());
    }

    #[test]
    fn validate_category_accepts_all_four() {
        for c in ["project", "area", "resource", "session"] {
            assert!(validate_category(c).is_ok(), "{} should be valid", c);
        }
        assert!(validate_category("inbox").is_err());
    }

    #[test]
    fn gate_rejects_auto_without_opt_in() {
        let err = assert_auto_opt_in("auto", false).unwrap_err();
        assert!(err.contains("explicit_user_opt_in"));
    }

    // ---- Phase 3 Step 1: reader broaden (RC3 writer-divergence tolerance) ----

    /// `scan_category_root` surfaces BOTH dirs nested under a `YYYY-MM/` bucket
    /// (the canonical layout) AND dirs placed directly under the category root
    /// (the flat-under-category drift). A non-dir entry is ignored.
    #[test]
    fn scan_category_root_surfaces_bucketed_and_flat() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root.join("2026-06").join("proj-bucketed")).unwrap();
        std::fs::create_dir_all(root.join("proj-flat")).unwrap();
        std::fs::write(root.join("stray.txt"), b"not a dir entity").unwrap();

        let mut out = Vec::new();
        scan_category_root("project", root, &mut out);

        let mut names: Vec<&str> = out.iter().map(|i| i.name.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, vec!["proj-bucketed", "proj-flat"]);
        assert!(out.iter().all(|i| i.category == "project"));
    }

    /// `normalize_category` accepts the directory form (`Projects`), the type
    /// form (`project`), and lowercase drift (`areas`) — all collapse to the
    /// canonical lowercase singular. Unknown / empty values yield None.
    #[test]
    fn normalize_category_handles_dir_and_type_forms() {
        assert_eq!(normalize_category("Projects").as_deref(), Some("project"));
        assert_eq!(normalize_category("areas").as_deref(), Some("area"));
        assert_eq!(normalize_category("Resource").as_deref(), Some("resource"));
        assert_eq!(normalize_category(" project ").as_deref(), Some("project"));
        assert_eq!(normalize_category("Inbox"), None);
        assert_eq!(normalize_category(""), None);
    }

    /// `read_archived_from` extracts + normalizes `archived_from` from an
    /// `index.md` frontmatter fence AND a legacy `_meta.yaml`; a manifest-less
    /// dir (the un-attributable orphan) returns None.
    #[test]
    fn read_archived_from_extracts_normalized_category() {
        // index.md frontmatter fence, dir form.
        let a = tempfile::tempdir().unwrap();
        std::fs::write(
            a.path().join("index.md"),
            "---\narchived_from: Areas\n---\n# body\n",
        )
        .unwrap();
        assert_eq!(read_archived_from(a.path()).as_deref(), Some("area"));

        // legacy _meta.yaml, type form.
        let b = tempfile::tempdir().unwrap();
        std::fs::write(b.path().join("_meta.yaml"), "archived_from: resource\n").unwrap();
        assert_eq!(read_archived_from(b.path()).as_deref(), Some("resource"));

        // no manifest => un-attributable.
        let c = tempfile::tempdir().unwrap();
        assert_eq!(read_archived_from(c.path()), None);
    }

    // ---- Phase 3 Step 2: single-writer canonical destination ----

    /// `archive_dest_under` builds the canonical NESTED path
    /// `<vault>/Archive/<Category>/<YYYY-MM>/<slug>` — the contract that kills
    /// the flat-`Archive/<slug>` orphan divergence. Asserted env-free.
    #[test]
    fn archive_dest_under_builds_canonical_nested_path() {
        let root = std::path::Path::new("/vault");
        let (dest, base) = archive_dest_under(root, "project", "/vault/Projects/my-proj").unwrap();
        assert_eq!(base, "my-proj");
        let s = dest.to_string_lossy().replace('\\', "/");
        assert!(s.starts_with("/vault/Archive/Projects/"), "got {}", s);
        assert!(s.ends_with("/my-proj"), "got {}", s);
        // A YYYY-MM bucket sits between the category and the slug (nested, not flat).
        let mid = &s["/vault/Archive/Projects/".len()..s.len() - "/my-proj".len()];
        assert!(
            mid.len() == 7 && mid.as_bytes()[4] == b'-',
            "expected a YYYY-MM bucket segment, got '{}'",
            mid
        );
        assert_eq!(
            archive_dest_under(root, "area", "/v/Areas/a").unwrap().0,
            dest_with("/vault", "Areas", &mid_now(), "a"),
            "area maps to Areas/"
        );
    }

    /// Helper: build an expected dest for the assertion above.
    fn dest_with(root: &str, cat: &str, ym: &str, slug: &str) -> std::path::PathBuf {
        std::path::Path::new(root)
            .join("Archive")
            .join(cat)
            .join(ym)
            .join(slug)
    }
    fn mid_now() -> String {
        chrono::Utc::now().format("%Y-%m").to_string()
    }

    /// `archive_dest_under` rejects a non-filesystem category (session) and a
    /// basename-less source.
    #[test]
    fn archive_dest_under_rejects_bad_inputs() {
        assert!(archive_dest_under(std::path::Path::new("/v"), "session", "/v/x").is_err());
        assert!(archive_dest_under(std::path::Path::new("/v"), "project", "/").is_err());
    }

    #[test]
    fn gate_allows_auto_with_opt_in() {
        assert!(assert_auto_opt_in("auto", true).is_ok());
    }

    #[test]
    fn gate_allows_suggest_regardless_of_opt_in() {
        assert!(assert_auto_opt_in("suggest", false).is_ok());
        assert!(assert_auto_opt_in("suggest", true).is_ok());
    }

    #[test]
    fn validate_acceptance_mode_rejects_unknown() {
        assert!(validate_acceptance_mode("silent").is_err());
        assert!(validate_acceptance_mode("suggest").is_ok());
        assert!(validate_acceptance_mode("auto").is_ok());
    }

    #[test]
    fn year_month_bucket_detection() {
        assert!(is_year_month_bucket("2026-05"));
        assert!(is_year_month_bucket("1999-12"));
        assert!(!is_year_month_bucket("2026-5"));
        assert!(!is_year_month_bucket("2026-05-21"));
        assert!(!is_year_month_bucket("my-project"));
        assert!(!is_year_month_bucket(""));
    }

    #[test]
    fn archived_item_serializes_to_camel_case() {
        let item = ArchivedItem {
            id: "proj_1".into(),
            category: "project".into(),
            name: "Old Project".into(),
            path: Some("/Users/x/Orion/Archive/Projects/2026-05/proj_1".into()),
            archived_at: Some("2026-05-21T00:00:00Z".into()),
            session_type: None,
        };
        let json = serde_json::to_string(&item).unwrap();
        assert!(json.contains("\"archivedAt\""));
        assert!(json.contains("\"sessionType\""));
        assert!(!json.contains("archived_at"));
    }

    #[test]
    fn stale_candidate_serializes_to_camel_case() {
        let c = StaleCandidate {
            id: "arun_1".into(),
            autopilot_id: "auto_1".into(),
            archive_entity_id: "proj_9".into(),
            archive_entity_type: Some("project".into()),
            archive_reason: Some("no activity for 90 days".into()),
            status: "proposed".into(),
            triggered_at: "2026-05-21T03:00:00Z".into(),
        };
        let json = serde_json::to_string(&c).unwrap();
        assert!(json.contains("\"autopilotId\""));
        assert!(json.contains("\"archiveEntityId\""));
        assert!(json.contains("\"archiveEntityType\""));
        assert!(!json.contains("archive_entity_id"));
    }

    #[test]
    fn new_archive_rule_id_has_auto_prefix() {
        let id = new_archive_rule_id();
        assert!(id.starts_with("auto_"));
        assert!(id.len() > 10);
    }

    // =========================================================================
    // BE-M2 — DB-level tests for the SQL-touching archive commands.
    //
    // These spin up an in-memory SQLite DB with the migration-0051 schema slice
    // and exercise the `*_in_conn` helpers directly. The full IPC commands take
    // a Tauri `State<DbState>` which is impractical to fake in unit tests, so —
    // mirroring `agents.rs` / `cron_telemetry.rs` — the helpers are factored to
    // accept a bare `Connection` and the command wrappers are thin.
    // =========================================================================

    use rusqlite::Connection;

    /// Minimum schema slice for the session-archive dual-table transaction +
    /// the autopilot-pipeline archive rule (migration 0051).
    fn open_archive_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE conversations (
                id TEXT PRIMARY KEY,
                project_id TEXT,
                type TEXT,
                is_archived INTEGER NOT NULL DEFAULT 0,
                archived_at TEXT
            );

            CREATE TABLE session_index (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                type TEXT,
                display_name TEXT,
                is_active INTEGER NOT NULL DEFAULT 1,
                is_archived INTEGER NOT NULL DEFAULT 0,
                archived_at TEXT
            );

            CREATE TABLE agents (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                slug TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL DEFAULT '',
                source_path TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT 'claude_sdk'
            );

            CREATE TABLE autopilots (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT,
                agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
                project_id TEXT,
                task_title_template TEXT NOT NULL,
                priority INTEGER NOT NULL DEFAULT 3,
                status TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'paused', 'archived')),
                acceptance_mode TEXT NOT NULL DEFAULT 'suggest'
                  CHECK (acceptance_mode IN ('suggest', 'auto')),
                concurrency_policy TEXT NOT NULL DEFAULT 'skip',
                kind TEXT NOT NULL DEFAULT 'task',
                archive_category TEXT,
                archive_days_idle INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            -- Sentinel agent — mirrors migration 0051's INSERT OR IGNORE.
            INSERT INTO agents (id, name, slug, source_path)
            VALUES ('agent_system_archive', 'Archive (system)', 'system-archive',
                    '<system>/archive');
            "#,
        )
        .unwrap();
        conn
    }

    /// Seed one session: a `conversations` row + its `session_index` row.
    fn seed_session(conn: &Connection, session_id: &str, conversation_id: &str) {
        conn.execute(
            "INSERT INTO conversations (id, type, is_archived) VALUES (?1, 'adhoc', 0)",
            params![conversation_id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session_index (id, conversation_id, type, display_name, is_archived)
             VALUES (?1, ?2, 'adhoc', 'Test Session', 0)",
            params![session_id, conversation_id],
        )
        .unwrap();
    }

    /// (session_index.is_archived, conversations.is_archived) for a session.
    fn read_archive_flags(
        conn: &Connection,
        session_id: &str,
        conversation_id: &str,
    ) -> (i64, i64) {
        let si: i64 = conn
            .query_row(
                "SELECT is_archived FROM session_index WHERE id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .unwrap();
        let cv: i64 = conn
            .query_row(
                "SELECT is_archived FROM conversations WHERE id = ?1",
                params![conversation_id],
                |r| r.get(0),
            )
            .unwrap();
        (si, cv)
    }

    #[test]
    fn handle_session_archive_sets_is_archived_on_both_tables() {
        let conn = open_archive_test_db();
        seed_session(&conn, "sess_1", "conv_1");

        archive_session_in_conn(&conn, "sess_1").unwrap();

        let (si, cv) = read_archive_flags(&conn, "sess_1", "conv_1");
        assert_eq!(si, 1, "session_index.is_archived must be 1");
        assert_eq!(cv, 1, "conversations.is_archived must be 1");

        // archived_at is set on BOTH tables (dual-table invariant).
        let si_at: Option<String> = conn
            .query_row(
                "SELECT archived_at FROM session_index WHERE id = 'sess_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let cv_at: Option<String> = conn
            .query_row(
                "SELECT archived_at FROM conversations WHERE id = 'conv_1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(si_at.is_some(), "session_index.archived_at must be set");
        assert!(cv_at.is_some(), "conversations.archived_at must be set");
    }

    #[test]
    fn handle_session_archive_unknown_id_fails_with_no_partial_write() {
        let conn = open_archive_test_db();
        // A real session that must remain untouched by the failed call.
        seed_session(&conn, "sess_real", "conv_real");

        let err = archive_session_in_conn(&conn, "sess_missing").unwrap_err();
        assert!(
            err.contains("not found"),
            "unknown session should fail clearly, got: {}",
            err
        );

        // No partial write — the unrelated real session is still active.
        let (si, cv) = read_archive_flags(&conn, "sess_real", "conv_real");
        assert_eq!(si, 0, "untouched session_index must stay is_archived=0");
        assert_eq!(cv, 0, "untouched conversations must stay is_archived=0");
    }

    #[test]
    fn handle_session_restore_clears_both_tables() {
        let conn = open_archive_test_db();
        seed_session(&conn, "sess_2", "conv_2");

        // Archive then restore — restore must clear BOTH tables.
        archive_session_in_conn(&conn, "sess_2").unwrap();
        assert_eq!(read_archive_flags(&conn, "sess_2", "conv_2"), (1, 1));

        restore_session_in_conn(&conn, "sess_2").unwrap();
        assert_eq!(
            read_archive_flags(&conn, "sess_2", "conv_2"),
            (0, 0),
            "restore must clear is_archived on BOTH tables"
        );

        // archived_at is cleared to NULL on both tables.
        let si_at: Option<String> = conn
            .query_row(
                "SELECT archived_at FROM session_index WHERE id = 'sess_2'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let cv_at: Option<String> = conn
            .query_row(
                "SELECT archived_at FROM conversations WHERE id = 'conv_2'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(si_at.is_none(), "session_index.archived_at must be NULL");
        assert!(cv_at.is_none(), "conversations.archived_at must be NULL");
    }

    #[test]
    fn handle_session_restore_unknown_id_fails_cleanly() {
        let conn = open_archive_test_db();
        let err = restore_session_in_conn(&conn, "nope").unwrap_err();
        assert!(err.contains("not found"), "got: {}", err);
    }

    #[test]
    fn save_auto_archive_rule_rejects_auto_without_opt_in_at_command_layer() {
        let conn = open_archive_test_db();
        let req = SaveAutoArchiveRuleRequest {
            id: None,
            name: "Auto-archive stale projects".into(),
            archive_category: "project".into(),
            archive_days_idle: 90,
            acceptance_mode: Some("auto".into()),
            explicit_user_opt_in: false, // <-- the gate must reject this
            enabled: None,
        };

        let err = save_auto_archive_rule_in_conn(&conn, &req).unwrap_err();
        assert!(
            err.contains("explicit_user_opt_in"),
            "the AI-WITH-YOU gate must reject auto-without-opt-in at the \
             command layer, got: {}",
            err
        );

        // The rejected rule was NOT inserted.
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM autopilots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "rejected rule must not be persisted");
    }

    #[test]
    fn save_auto_archive_rule_inserts_a_kind_archive_row() {
        let conn = open_archive_test_db();
        let req = SaveAutoArchiveRuleRequest {
            id: None,
            name: "Archive stale resources".into(),
            archive_category: "resource".into(),
            archive_days_idle: 120,
            acceptance_mode: Some("suggest".into()),
            explicit_user_opt_in: false,
            enabled: None,
        };

        let saved = save_auto_archive_rule_in_conn(&conn, &req).unwrap();
        assert_eq!(saved.acceptance_mode, "suggest");
        assert_eq!(saved.archive_category.as_deref(), Some("resource"));
        assert_eq!(saved.archive_days_idle, Some(120));
        assert!(saved.id.starts_with("auto_"));

        // The row is a kind='archive' autopilots row pointing at the sentinel.
        let (kind, agent_id, template): (String, String, String) = conn
            .query_row(
                "SELECT kind, agent_id, task_title_template FROM autopilots WHERE id = ?1",
                params![saved.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(kind, "archive");
        assert_eq!(agent_id, ARCHIVE_SENTINEL_AGENT_ID);
        assert_eq!(template, ARCHIVE_RULE_TITLE_SENTINEL);
    }

    #[test]
    fn save_auto_archive_rule_updates_an_existing_rule() {
        let conn = open_archive_test_db();
        // INSERT.
        let created = save_auto_archive_rule_in_conn(
            &conn,
            &SaveAutoArchiveRuleRequest {
                id: None,
                name: "Original".into(),
                archive_category: "project".into(),
                archive_days_idle: 30,
                acceptance_mode: Some("suggest".into()),
                explicit_user_opt_in: false,
                enabled: None,
            },
        )
        .unwrap();

        // UPDATE the same id.
        let updated = save_auto_archive_rule_in_conn(
            &conn,
            &SaveAutoArchiveRuleRequest {
                id: Some(created.id.clone()),
                name: "Renamed".into(),
                archive_category: "area".into(),
                archive_days_idle: 60,
                acceptance_mode: Some("suggest".into()),
                explicit_user_opt_in: false,
                enabled: None,
            },
        )
        .unwrap();

        assert_eq!(updated.id, created.id, "UPDATE keeps the same id");
        assert_eq!(updated.name, "Renamed");
        assert_eq!(updated.archive_category.as_deref(), Some("area"));
        assert_eq!(updated.archive_days_idle, Some(60));

        // Still exactly one row — an UPDATE, not a second INSERT.
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM autopilots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn save_auto_archive_rule_allows_auto_with_explicit_opt_in() {
        let conn = open_archive_test_db();
        let saved = save_auto_archive_rule_in_conn(
            &conn,
            &SaveAutoArchiveRuleRequest {
                id: None,
                name: "Opted-in auto rule".into(),
                archive_category: "project".into(),
                archive_days_idle: 90,
                acceptance_mode: Some("auto".into()),
                explicit_user_opt_in: true, // conscious opt-in
                enabled: None,
            },
        )
        .unwrap();
        assert_eq!(saved.acceptance_mode, "auto");
    }

    #[test]
    fn save_auto_archive_rule_enabled_flag_maps_to_status() {
        let conn = open_archive_test_db();
        // enabled=false on INSERT → status='paused'.
        let created = save_auto_archive_rule_in_conn(
            &conn,
            &SaveAutoArchiveRuleRequest {
                id: None,
                name: "Paused from birth".into(),
                archive_category: "resource".into(),
                archive_days_idle: 30,
                acceptance_mode: Some("suggest".into()),
                explicit_user_opt_in: false,
                enabled: Some(false),
            },
        )
        .unwrap();
        assert_eq!(created.status, "paused");

        // enabled=true on UPDATE → status='active' again.
        let reenabled = save_auto_archive_rule_in_conn(
            &conn,
            &SaveAutoArchiveRuleRequest {
                id: Some(created.id.clone()),
                name: "Paused from birth".into(),
                archive_category: "resource".into(),
                archive_days_idle: 30,
                acceptance_mode: Some("suggest".into()),
                explicit_user_opt_in: false,
                enabled: Some(true),
            },
        )
        .unwrap();
        assert_eq!(reenabled.status, "active");

        // enabled absent (None) → defaults to active (back-compat).
        let defaulted = save_auto_archive_rule_in_conn(
            &conn,
            &SaveAutoArchiveRuleRequest {
                id: Some(created.id),
                name: "Paused from birth".into(),
                archive_category: "resource".into(),
                archive_days_idle: 30,
                acceptance_mode: Some("suggest".into()),
                explicit_user_opt_in: false,
                enabled: None,
            },
        )
        .unwrap();
        assert_eq!(defaulted.status, "active");
    }

    #[test]
    fn resolve_restore_destination_handles_sentinels() {
        // 'original' / None → <vault>/<Category>/<basename>.
        let src = PathBuf::from("/v/Archive/Projects/2026-05/my-project");
        let original = resolve_restore_destination("project", &src, Some("original")).unwrap();
        assert!(
            original.ends_with("Projects/my-project"),
            "original → home category, got {:?}",
            original
        );
        let defaulted = resolve_restore_destination("project", &src, None).unwrap();
        assert_eq!(defaulted, original, "absent destination == 'original'");

        // 'inbox' → <vault>/Inbox/<basename>.
        let inbox = resolve_restore_destination("area", &src, Some("inbox")).unwrap();
        assert!(
            inbox.ends_with("Inbox/my-project"),
            "inbox sentinel, got {:?}",
            inbox
        );

        // An absolute path → used verbatim.
        let abs = resolve_restore_destination(
            "resource",
            &src,
            Some("/v/Projects/some-project/notes-folder"),
        )
        .unwrap();
        assert_eq!(
            abs,
            PathBuf::from("/v/Projects/some-project/notes-folder"),
            "non-existent absolute path used verbatim"
        );

        // A relative non-sentinel path is rejected.
        assert!(
            resolve_restore_destination("project", &src, Some("relative/path")).is_err(),
            "a relative non-sentinel destination must be rejected"
        );
    }
}
