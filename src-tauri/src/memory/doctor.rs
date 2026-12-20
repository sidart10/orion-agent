//! Read-only memory-index doctor (VAL-008).
//!
//! Pure inspection of the memory tables that produces a structured
//! [`IndexDoctorReport`]. It reports three classes of index inconsistency:
//!
//! 1. **Orphaned chunks** — `memory_chunks` rows whose backing source file no
//!    longer exists on disk, chunks with no `memory_files` parent, and
//!    `memory_vec` / `memory_fts` rows with no backing `memory_chunks` row.
//! 2. **Stale embeddings** — `memory_files` rows whose stored `hash` no longer
//!    matches the current on-disk content hash (the file changed but was not
//!    reindexed). Only text-bearing files are checked: the stored hash for text
//!    files is `hash_text(read_to_string(path))`, so a re-hash is a faithful
//!    comparison. Binary/media files (whose `memory_files.hash` is derived from
//!    a UTF-8-lossy byte view) are NOT stale-checked here — re-hashing them is
//!    fragile and out of scope.
//! 3. **Double-PDF representations** — a `.pdf` path represented BOTH as the old
//!    cloud-raster/media form (`embedding_source = 'gemini-multimodal'`) AND the
//!    new fastembed-text form (`embedding_source = 'fastembed'`). This is the
//!    VAL-006b migration target: a clean DB has at most one representation per
//!    PDF.
//!
//! **Read-only contract:** every SQL statement in this module is a `SELECT`. No
//! `INSERT`, `UPDATE`, or `DELETE`. No transactions. The only side effect is
//! filesystem `metadata` / `read_to_string` calls to detect missing/changed
//! files — never a write. Safe to run against the production user vault DB.
//!
//! This is the M1 core. VAL-015 (M2) EXTENDS this report with link coverage,
//! unresolved-wikilink counts, and entities-with-no-`index.md`. Do not build
//! those here.
//!
//! The only non-test caller is the Tauri command `memory_index_doctor`
//! (`commands/memory.rs`), which calls [`index_doctor_with_root`] with the
//! active vault root. The one-time wipe in `memory/schema.rs` does not call the
//! doctor; its test `val009_post_wipe_rebuild_is_doctor_clean` asserts a clean
//! report after the wipe. `orion knowledge doctor`
//! (`sidecar/cli/commands/knowledge.mjs`) is a separate JS mirror, not a
//! wrapper over this function.

use crate::memory::embeddings::hash_text;
use crate::memory::indexer::STRUCTURAL_SKIP_DIRS;
use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;

/// How many example rows to surface per finding (keeps the report bounded on a
/// large dirty DB while still giving an operator something actionable).
const SAMPLE_LIMIT: usize = 20;

/// One orphaned-chunk finding.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanChunk {
    pub chunk_id: String,
    /// The chunk's `path` (may be empty / NULL when the orphan is path-less).
    pub path: String,
    /// Why this chunk is considered orphaned.
    pub reason: OrphanReason,
}

/// One orphaned-vector or orphaned-fts finding (no backing `memory_chunks` row).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanIndexEntry {
    /// The chunk id the index entry points at (no matching `memory_chunks.id`).
    pub id: String,
}

/// Classification of why a chunk is orphaned.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OrphanReason {
    /// The chunk's `path` is non-empty but the file no longer exists on disk.
    MissingFile,
    /// The chunk's `path` has no row in `memory_files`.
    NoFileParent,
}

/// One stale-embedding finding: the file changed since it was last indexed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaleEmbedding {
    pub path: String,
    /// Hash currently stored in `memory_files`.
    pub stored_hash: String,
    /// Hash recomputed from the file's current on-disk content.
    pub current_hash: String,
}

/// One double-PDF finding: a `.pdf` path carrying both representation forms.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoublePdf {
    pub path: String,
    /// The distinct `embedding_source` values found for this path (sorted).
    pub embedding_sources: Vec<String>,
}

/// VAL-015 — link-coverage metric over the structural graph (`memory_edges`).
///
/// "Coverage" here = the fraction of PARA entities (rows in `para_projects` +
/// `para_areas` + `para_resources`) that participate in AT LEAST ONE structural
/// edge — i.e. an entity that appears as `from_id` OR `to_id` of any
/// `memory_edges` row EXCEPT an `unresolved_wikilink` placeholder (those point at
/// raw target text, not a real entity, so they do not count as participation).
///
/// A low `coverage_pct` means many PARA entities are graph-isolated (no
/// belongs_to / references / related_to / depends_on / uses / spawned_from edge),
/// which is the actionable signal: those entities are not discoverable via the
/// relationship graph. `belongs_to_edge_count` and `dangling_edge_count` are
/// additional read-only graph-health numbers surfaced alongside the headline.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCoverage {
    /// Total PARA entities (projects + areas + resources).
    pub total_entities: i64,
    /// PARA entities participating in at least one non-placeholder edge.
    pub linked_entities: i64,
    /// `linked_entities / total_entities * 100`, rounded to 1 decimal. `100.0`
    /// when there are zero entities (vacuously fully covered).
    pub coverage_pct: f64,
    /// Count of `belongs_to` structural edges (the PARA containment backbone).
    pub belongs_to_edge_count: i64,
    /// Count of NON-`unresolved_wikilink` edges whose `from_id` OR `to_id` has no
    /// backing PARA entity row (a dangling structural edge — should be 0 after the
    /// VAL-012 prune). Placeholder `unresolved_wikilink` rows are excluded (their
    /// `to_id` is intentionally raw text, never an entity id).
    pub dangling_edge_count: i64,
}

/// VAL-015 — one unresolved-wikilink sample (a `[[link]]` whose target text did
/// not resolve to a known entity, surfaced by VAL-013 as a `memory_edges` row).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnresolvedWikilink {
    /// The entity id the unresolved link originated from (`from_id`).
    pub source: String,
    /// The raw (lowercased/trimmed) target text that did not resolve (`to_id`).
    pub target_text: String,
}

/// VAL-015 — one PARA entity bundle dir that lacks an `index.md` manifest.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityMissingIndexMd {
    /// PARA category the bundle lives under (`Projects` / `Areas` / `Resources`).
    pub category: String,
    /// The entity bundle directory name (slug).
    pub entity_dir: String,
    /// Absolute path to the bundle directory.
    pub path: String,
}

/// Structured, read-only health report for the memory index.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexDoctorReport {
    // ----- headline counts -----
    /// Total chunks orphaned (missing file OR no file parent).
    pub orphaned_chunk_count: i64,
    /// `memory_vec` rows pointing at a non-existent chunk id.
    pub orphaned_vec_count: i64,
    /// `memory_fts` rows pointing at a non-existent chunk id.
    pub orphaned_fts_count: i64,
    /// Text-bearing files whose stored hash no longer matches disk.
    pub stale_embedding_count: i64,
    /// `.pdf` paths represented in more than one embedding form.
    pub double_pdf_count: i64,

    // ----- bounded samples -----
    pub orphaned_chunks: Vec<OrphanChunk>,
    pub orphaned_vecs: Vec<OrphanIndexEntry>,
    pub orphaned_fts: Vec<OrphanIndexEntry>,
    pub stale_embeddings: Vec<StaleEmbedding>,
    pub double_pdf: Vec<DoublePdf>,

    // ----- VAL-015 link / wikilink / manifest extension (additive, read-only) -----
    /// Link-coverage metric over the structural `memory_edges` graph.
    pub link_coverage: LinkCoverage,
    /// `SELECT COUNT(*) FROM memory_edges WHERE edge_type='unresolved_wikilink'`
    /// (the VAL-013 surfacing mechanism for dangling `[[links]]`).
    pub unresolved_wikilink_count: i64,
    /// Bounded sample of the unresolved wikilinks (source entity + target text).
    pub unresolved_wikilinks: Vec<UnresolvedWikilink>,
    /// Count of PARA entity bundle dirs missing an `index.md` manifest. `0` when
    /// no vault root was supplied (the fs probe is skipped).
    pub entities_missing_index_md_count: i64,
    /// Bounded sample of PARA entity dirs lacking `index.md`.
    pub entities_missing_index_md: Vec<EntityMissingIndexMd>,

    /// `true` when all five counts (orphaned chunk / vec / fts, stale
    /// embedding, double PDF) are zero. The VAL-009 post-wipe test in
    /// `memory/schema.rs` asserts the orphan and double-PDF counts directly.
    /// The VAL-015 extension metrics (coverage / wikilinks / manifests) are
    /// informational and intentionally DO NOT affect `clean` (VAL-008 contract).
    pub clean: bool,
    pub generated_at: String,
}

/// Run the read-only index doctor against `conn` (no vault root).
///
/// Returns a structured [`IndexDoctorReport`]. Performs ONLY `SELECT`
/// statements + read-only filesystem probes (`metadata` / `read_to_string`).
/// Never writes to the DB or the filesystem.
///
/// The VAL-015 entities-missing-`index.md` probe needs a vault root; when called
/// via this entry point (`None` root) that one field is empty. Use
/// [`index_doctor_with_root`] to populate it. The graph metrics (link coverage,
/// unresolved wikilinks) are pure SQL and always computed.
pub fn index_doctor(conn: &Connection) -> Result<IndexDoctorReport, String> {
    index_doctor_with_root(conn, None)
}

/// Run the read-only index doctor against `conn`, optionally probing `vault_root`
/// for PARA entity bundles missing an `index.md` manifest (VAL-015).
///
/// Read-only contract is unchanged: only `SELECT` statements + read-only
/// filesystem probes (`exists` / `read_to_string` / `read_dir`). Never writes.
pub fn index_doctor_with_root(
    conn: &Connection,
    vault_root: Option<&Path>,
) -> Result<IndexDoctorReport, String> {
    let (orphaned_chunks, orphaned_chunk_count) = find_orphaned_chunks(conn)?;
    let (orphaned_vecs, orphaned_vec_count) = find_orphaned_index_entries(conn, "memory_vec")?;
    let (orphaned_fts, orphaned_fts_count) = find_orphaned_index_entries(conn, "memory_fts")?;
    let (stale_embeddings, stale_embedding_count) = find_stale_embeddings(conn)?;
    let (double_pdf, double_pdf_count) = find_double_pdf(conn)?;

    // VAL-015 extension (read-only, additive — does NOT affect `clean`).
    let link_coverage = compute_link_coverage(conn)?;
    let (unresolved_wikilinks, unresolved_wikilink_count) = find_unresolved_wikilinks(conn)?;
    let (entities_missing_index_md, entities_missing_index_md_count) =
        find_entities_missing_index_md(vault_root)?;

    let clean = orphaned_chunk_count == 0
        && orphaned_vec_count == 0
        && orphaned_fts_count == 0
        && stale_embedding_count == 0
        && double_pdf_count == 0;

    Ok(IndexDoctorReport {
        orphaned_chunk_count,
        orphaned_vec_count,
        orphaned_fts_count,
        stale_embedding_count,
        double_pdf_count,
        orphaned_chunks,
        orphaned_vecs,
        orphaned_fts,
        stale_embeddings,
        double_pdf,
        link_coverage,
        unresolved_wikilink_count,
        unresolved_wikilinks,
        entities_missing_index_md_count,
        entities_missing_index_md,
        clean,
        generated_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S %z").to_string(),
    })
}

/// Orphaned chunks: a chunk is orphaned when EITHER
///  - its `path` is non-empty but the file is missing on disk (`MissingFile`), OR
///  - its `path` is non-empty and has no row in `memory_files` (`NoFileParent`).
///
/// Path-less chunks (NULL/empty `path`, e.g. raw `memory`-sourced facts that are
/// not file-backed) are intentionally NOT flagged — they have no source file to
/// be orphaned from. The full count is computed across ALL rows; only the first
/// [`SAMPLE_LIMIT`] are materialized into the sample.
fn find_orphaned_chunks(conn: &Connection) -> Result<(Vec<OrphanChunk>, i64), String> {
    // Pull (id, path) for every chunk with a non-empty path. We evaluate the
    // filesystem + file-parent predicate in Rust because it needs disk probes.
    let mut stmt = conn
        .prepare(
            "SELECT id, path FROM memory_chunks \
             WHERE path IS NOT NULL AND path <> '' \
             ORDER BY id ASC",
        )
        .map_err(|e| format!("prepare orphaned_chunks: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("query orphaned_chunks: {}", e))?;

    let mut count: i64 = 0;
    let mut sample: Vec<OrphanChunk> = Vec::new();

    for row in rows {
        let (id, path) = row.map_err(|e| format!("row orphaned_chunks: {}", e))?;

        let file_missing = !Path::new(&path).exists();
        let reason = if file_missing {
            Some(OrphanReason::MissingFile)
        } else if !path_has_file_parent(conn, &path)? {
            Some(OrphanReason::NoFileParent)
        } else {
            None
        };

        if let Some(reason) = reason {
            count += 1;
            if sample.len() < SAMPLE_LIMIT {
                sample.push(OrphanChunk {
                    chunk_id: id,
                    path,
                    reason,
                });
            }
        }
    }

    Ok((sample, count))
}

/// `true` when `path` has at least one row in `memory_files`.
fn path_has_file_parent(conn: &Connection, path: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM memory_files WHERE path = ?1)",
        [path],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n != 0)
    .map_err(|e| format!("path_has_file_parent: {}", e))
}

/// Orphaned index entries: rows in `memory_vec` / `memory_fts` whose `id` has no
/// matching `memory_chunks.id`. `table` is restricted to the two known virtual
/// tables — no SQL-injection surface.
fn find_orphaned_index_entries(
    conn: &Connection,
    table: &str,
) -> Result<(Vec<OrphanIndexEntry>, i64), String> {
    let safe_table = match table {
        "memory_vec" => "memory_vec",
        "memory_fts" => "memory_fts",
        other => {
            return Err(format!(
                "find_orphaned_index_entries: refusing unknown table `{}`",
                other
            ))
        }
    };

    // Count.
    let count_sql = format!(
        "SELECT COUNT(*) FROM {t} t \
         WHERE NOT EXISTS (SELECT 1 FROM memory_chunks c WHERE c.id = t.id)",
        t = safe_table,
    );
    let count: i64 = conn
        .query_row(&count_sql, [], |r| r.get(0))
        .map_err(|e| format!("count orphaned {}: {}", safe_table, e))?;

    // Sample (bounded, deterministic order).
    let sample_sql = format!(
        "SELECT t.id FROM {t} t \
         WHERE NOT EXISTS (SELECT 1 FROM memory_chunks c WHERE c.id = t.id) \
         ORDER BY t.id ASC LIMIT {lim}",
        t = safe_table,
        lim = SAMPLE_LIMIT,
    );
    let mut stmt = conn
        .prepare(&sample_sql)
        .map_err(|e| format!("prepare orphaned {}: {}", safe_table, e))?;
    let rows = stmt
        .query_map([], |row| Ok(OrphanIndexEntry { id: row.get(0)? }))
        .map_err(|e| format!("query orphaned {}: {}", safe_table, e))?;
    let mut sample = Vec::new();
    for row in rows {
        sample.push(row.map_err(|e| format!("row orphaned {}: {}", safe_table, e))?);
    }

    Ok((sample, count))
}

/// Stale embeddings: `memory_files` rows whose stored `hash` no longer matches a
/// fresh content hash of the on-disk file. Only files we can faithfully re-hash
/// are checked — i.e. files still present on disk AND readable as UTF-8 text
/// (the same surface `hash_text(read_to_string(path))` covers for text files).
/// A missing file is NOT counted here — that is an orphaned-chunk concern, not a
/// staleness concern. An unreadable/binary file is skipped (re-hashing a media
/// file's lossy-byte hash is fragile and out of scope for VAL-008).
fn find_stale_embeddings(conn: &Connection) -> Result<(Vec<StaleEmbedding>, i64), String> {
    let mut stmt = conn
        .prepare("SELECT path, hash FROM memory_files ORDER BY path ASC")
        .map_err(|e| format!("prepare stale_embeddings: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("query stale_embeddings: {}", e))?;

    let mut count: i64 = 0;
    let mut sample: Vec<StaleEmbedding> = Vec::new();

    for row in rows {
        let (path, stored_hash) = row.map_err(|e| format!("row stale_embeddings: {}", e))?;

        // Missing file → orphan, not stale. Unreadable (binary/IO error) → skip
        // (cannot faithfully re-hash; not in VAL-008 scope).
        let content = match std::fs::read_to_string(&path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let current_hash = hash_text(&content);
        if current_hash != stored_hash {
            count += 1;
            if sample.len() < SAMPLE_LIMIT {
                sample.push(StaleEmbedding {
                    path,
                    stored_hash,
                    current_hash,
                });
            }
        }
    }

    Ok((sample, count))
}

/// Double-PDF representations: a `.pdf` path that has chunks under MORE THAN ONE
/// distinct `embedding_source` (the canonical conflict being the old cloud
/// `gemini-multimodal` raster form coexisting with the new local `fastembed`
/// text form — the VAL-006b migration target).
///
/// Matching is case-insensitive on the `.pdf` extension. NULL `embedding_source`
/// values are normalized to the empty string so a path with one tagged + one
/// untagged representation still surfaces as a conflict.
fn find_double_pdf(conn: &Connection) -> Result<(Vec<DoublePdf>, i64), String> {
    // Count: paths ending in .pdf (case-insensitive) with >1 distinct source.
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM ( \
                SELECT path FROM memory_chunks \
                WHERE path IS NOT NULL AND lower(path) LIKE '%.pdf' \
                GROUP BY path \
                HAVING COUNT(DISTINCT COALESCE(embedding_source, '')) > 1 \
             )",
            [],
            |r| r.get(0),
        )
        .map_err(|e| format!("count double_pdf: {}", e))?;

    // Sample: the conflicting paths (bounded, deterministic).
    let mut stmt = conn
        .prepare(
            "SELECT path FROM memory_chunks \
             WHERE path IS NOT NULL AND lower(path) LIKE '%.pdf' \
             GROUP BY path \
             HAVING COUNT(DISTINCT COALESCE(embedding_source, '')) > 1 \
             ORDER BY path ASC LIMIT ?1",
        )
        .map_err(|e| format!("prepare double_pdf: {}", e))?;
    let paths = stmt
        .query_map([SAMPLE_LIMIT as i64], |row| row.get::<_, String>(0))
        .map_err(|e| format!("query double_pdf: {}", e))?;

    let mut sample: Vec<DoublePdf> = Vec::new();
    for p in paths {
        let path = p.map_err(|e| format!("row double_pdf: {}", e))?;
        // Pull the distinct sources for this path (sorted) for the report.
        let mut src_stmt = conn
            .prepare(
                "SELECT DISTINCT COALESCE(embedding_source, '') FROM memory_chunks \
                 WHERE path = ?1 ORDER BY 1 ASC",
            )
            .map_err(|e| format!("prepare double_pdf sources: {}", e))?;
        let srcs = src_stmt
            .query_map([&path], |row| row.get::<_, String>(0))
            .map_err(|e| format!("query double_pdf sources: {}", e))?;
        let mut embedding_sources = Vec::new();
        for s in srcs {
            embedding_sources.push(s.map_err(|e| format!("row double_pdf sources: {}", e))?);
        }
        sample.push(DoublePdf {
            path,
            embedding_sources,
        });
    }

    Ok((sample, count))
}

/// VAL-015 — compute the link-coverage metric over `memory_edges`.
///
/// Read-only. Counts PARA entities (projects + areas + resources) and how many
/// of them participate in at least one NON-`unresolved_wikilink` edge (as either
/// endpoint). Also surfaces the `belongs_to` edge count and the count of dangling
/// structural edges (an endpoint with no backing entity row, excluding the
/// intentional `unresolved_wikilink` placeholders).
///
/// Defensive: tolerates a minimal DB (no `para_*` / `memory_edges` tables) by
/// treating absent tables as zero rows — never errors on a stub DB.
fn compute_link_coverage(conn: &Connection) -> Result<LinkCoverage, String> {
    // Union of all real entity ids (projects + areas + resources). A missing
    // table yields zero rows rather than an error (minimal/test DB tolerance).
    let total_entities: i64 = conn
        .query_row(
            "SELECT \
               (SELECT COUNT(*) FROM para_projects) \
             + (SELECT COUNT(*) FROM para_areas) \
             + (SELECT COUNT(*) FROM para_resources)",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    // Entities that appear as an endpoint of at least one non-placeholder edge.
    // The entity set is the UNION of the three para_* id columns; an entity is
    // "linked" when its id is the from_id OR to_id of any edge whose edge_type is
    // not the unresolved_wikilink placeholder.
    let linked_entities: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM ( \
                SELECT id FROM para_projects \
                UNION SELECT id FROM para_areas \
                UNION SELECT id FROM para_resources \
             ) e \
             WHERE EXISTS ( \
                SELECT 1 FROM memory_edges m \
                WHERE m.edge_type <> 'unresolved_wikilink' \
                  AND (m.from_id = e.id OR m.to_id = e.id) \
             )",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let belongs_to_edge_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE edge_type = 'belongs_to'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    // Dangling structural edge: a non-placeholder edge with an endpoint that is
    // not a known entity id. Placeholder unresolved_wikilink rows are excluded
    // (their to_id is raw text, not an entity).
    let dangling_edge_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges m \
             WHERE m.edge_type <> 'unresolved_wikilink' \
               AND ( \
                 NOT EXISTS ( \
                   SELECT 1 FROM ( \
                     SELECT id FROM para_projects \
                     UNION SELECT id FROM para_areas \
                     UNION SELECT id FROM para_resources \
                   ) e WHERE e.id = m.from_id \
                 ) \
                 OR NOT EXISTS ( \
                   SELECT 1 FROM ( \
                     SELECT id FROM para_projects \
                     UNION SELECT id FROM para_areas \
                     UNION SELECT id FROM para_resources \
                   ) e WHERE e.id = m.to_id \
                 ) \
               )",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let coverage_pct = if total_entities > 0 {
        ((linked_entities as f64) / (total_entities as f64) * 1000.0).round() / 10.0
    } else {
        // Vacuously fully covered when there are no entities.
        100.0
    };

    Ok(LinkCoverage {
        total_entities,
        linked_entities,
        coverage_pct,
        belongs_to_edge_count,
        dangling_edge_count,
    })
}

/// VAL-015 — count + sample the unresolved-wikilink rows (VAL-013 mechanism).
///
/// `SELECT COUNT(*) FROM memory_edges WHERE edge_type='unresolved_wikilink'` for
/// the count; a bounded `(from_id, to_id)` sample for operator context. Read-only.
/// Tolerates an absent `memory_edges` table (zero rows).
fn find_unresolved_wikilinks(
    conn: &Connection,
) -> Result<(Vec<UnresolvedWikilink>, i64), String> {
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_edges WHERE edge_type = 'unresolved_wikilink'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    if count == 0 {
        return Ok((Vec::new(), 0));
    }

    let mut stmt = conn
        .prepare(
            "SELECT from_id, to_id FROM memory_edges \
             WHERE edge_type = 'unresolved_wikilink' \
             ORDER BY from_id ASC, to_id ASC LIMIT ?1",
        )
        .map_err(|e| format!("prepare unresolved_wikilinks: {}", e))?;
    let rows = stmt
        .query_map([SAMPLE_LIMIT as i64], |row| {
            Ok(UnresolvedWikilink {
                source: row.get::<_, String>(0)?,
                target_text: row.get::<_, String>(1)?,
            })
        })
        .map_err(|e| format!("query unresolved_wikilinks: {}", e))?;
    let mut sample = Vec::new();
    for row in rows {
        sample.push(row.map_err(|e| format!("row unresolved_wikilinks: {}", e))?);
    }

    Ok((sample, count))
}

/// VAL-015 — read-only fs probe for PARA entity bundles missing an `index.md`.
///
/// Walks `vault_root/{Projects,Areas,Resources}/<entity>/` exactly like the
/// indexer (`index_all_para_with_root`): a "PARA entity bundle" is a direct
/// subdirectory of a category dir that is NOT a [`STRUCTURAL_SKIP_DIRS`] entry
/// and is not dot-prefixed. An entity bundle is flagged when it lacks a top-level
/// `index.md` file. The full count is computed across all bundles; only the first
/// [`SAMPLE_LIMIT`] are materialized into the sample.
///
/// When `vault_root` is `None`, the probe is skipped (empty + 0) — the graph
/// metrics still run. Read-only: `read_dir` + `Path::exists` only.
fn find_entities_missing_index_md(
    vault_root: Option<&Path>,
) -> Result<(Vec<EntityMissingIndexMd>, i64), String> {
    let root = match vault_root {
        Some(r) => r,
        None => return Ok((Vec::new(), 0)),
    };

    let mut count: i64 = 0;
    let mut sample: Vec<EntityMissingIndexMd> = Vec::new();

    for category in ["Projects", "Areas", "Resources"] {
        let category_dir = root.join(category);
        if !category_dir.is_dir() {
            continue;
        }
        let entries = match std::fs::read_dir(&category_dir) {
            Ok(e) => e,
            Err(_) => continue, // unreadable category dir → skip, never error
        };
        // Deterministic order: collect dir names, sort, then check.
        let mut bundles: Vec<std::path::PathBuf> = Vec::new();
        for entry in entries.flatten() {
            let entity_dir = entry.path();
            if !entity_dir.is_dir() {
                continue;
            }
            let name = match entity_dir.file_name().and_then(|n| n.to_str()) {
                Some(n) => n.to_string(),
                None => continue,
            };
            // Mirror the indexer walk: skip structural subdirs + dotfiles.
            if STRUCTURAL_SKIP_DIRS.contains(&name.as_str()) || name.starts_with('.') {
                continue;
            }
            bundles.push(entity_dir);
        }
        bundles.sort();

        for entity_dir in bundles {
            let has_index = entity_dir.join("index.md").exists();
            if !has_index {
                count += 1;
                if sample.len() < SAMPLE_LIMIT {
                    let entity_dir_name = entity_dir
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_string();
                    sample.push(EntityMissingIndexMd {
                        category: category.to_string(),
                        entity_dir: entity_dir_name,
                        path: entity_dir.to_string_lossy().to_string(),
                    });
                }
            }
        }
    }

    Ok((sample, count))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::embeddings::hash_text;
    use rusqlite::Connection;

    const MEMORY_VEC_DIMS: usize = 384;

    /// Embedding-source label for the local fastembed text pipeline.
    /// Mirrors `crate::memory::indexer::EMBEDDING_SOURCE_FASTEMBED`.
    const SRC_FASTEMBED: &str = "fastembed";
    /// Embedding-source label for the cloud Gemini multimodal (raster) pipeline.
    /// Mirrors `crate::memory::indexer::EMBEDDING_SOURCE_GEMINI_MULTIMODAL`.
    const SRC_GEMINI_MULTIMODAL: &str = "gemini-multimodal";

    /// In-memory DB with sqlite-vec loaded + all memory tables (mirrors the
    /// indexer harness `setup_indexer_db`).
    fn setup_doctor_db() -> Connection {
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
        conn
    }

    /// Insert a chunk (+ vec + fts) for `path` with the given `embedding_source`.
    /// Does NOT insert a memory_files row (caller decides parent presence).
    fn seed_chunk_src(conn: &Connection, id: &str, path: &str, embedding_source: &str) {
        conn.execute(
            "INSERT INTO memory_chunks (id, source, path, text, hash, embedding_source) \
             VALUES (?1, 'para', ?2, 'body text', ?3, ?4)",
            rusqlite::params![id, path, id, embedding_source],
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

    /// Insert a memory_files parent row for `path` with the given hash.
    fn seed_file(conn: &Connection, path: &str, hash: &str) {
        conn.execute(
            "INSERT OR REPLACE INTO memory_files (path, source, hash, mtime, size, chunk_count) \
             VALUES (?1, 'para', ?2, 0, 0, 1)",
            rusqlite::params![path, hash],
        )
        .expect("insert memory_files");
    }

    /// Snapshot all table row counts so a test can prove the doctor writes nothing.
    fn snapshot_counts(conn: &Connection) -> (i64, i64, i64, i64, i64) {
        let c = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or(-1);
        (
            c("SELECT COUNT(*) FROM memory_chunks"),
            c("SELECT COUNT(*) FROM memory_vec"),
            c("SELECT COUNT(*) FROM memory_fts"),
            c("SELECT COUNT(*) FROM memory_files"),
            c("SELECT COUNT(*) FROM extracted_text_cache"),
        )
    }

    // (a) Orphaned chunk: no file on disk AND no memory_files parent.
    #[test]
    fn val008_orphaned_chunk_detected() {
        let conn = setup_doctor_db();
        // path that does not exist on disk, no memory_files parent.
        seed_chunk_src(
            &conn,
            "orph1",
            "/nonexistent/orion/ghost-file.md",
            SRC_FASTEMBED,
        );

        let report = index_doctor(&conn).expect("doctor runs");
        assert!(
            report.orphaned_chunk_count > 0,
            "expected an orphaned chunk, got {}",
            report.orphaned_chunk_count
        );
        assert!(
            report.orphaned_chunks.iter().any(|o| o.chunk_id == "orph1"),
            "expected orph1 in the orphaned-chunks sample"
        );
        // The vec + fts rows for this chunk DO have a backing chunk → not orphaned.
        assert_eq!(report.orphaned_vec_count, 0);
        assert_eq!(report.orphaned_fts_count, 0);
        assert!(!report.clean);
    }

    // (a') Orphaned vec/fts: index entry with no backing chunk.
    #[test]
    fn val008_orphaned_vec_and_fts_detected() {
        let conn = setup_doctor_db();
        // Insert a vec + fts row pointing at an id that has NO memory_chunks row.
        let embedding: Vec<u8> = (0..MEMORY_VEC_DIMS)
            .flat_map(|_| 0.0f32.to_le_bytes())
            .collect();
        conn.execute(
            "INSERT INTO memory_vec (id, embedding) VALUES ('ghostvec', ?1)",
            rusqlite::params![embedding],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO memory_fts (text, id, path, source, entity_id, entity_type, memory_type) \
             VALUES ('x', 'ghostfts', 'p', 'para', '', 'project', NULL)",
            [],
        )
        .unwrap();

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(report.orphaned_vec_count, 1, "one orphaned vec");
        assert_eq!(report.orphaned_fts_count, 1, "one orphaned fts");
        assert!(report.orphaned_vecs.iter().any(|e| e.id == "ghostvec"));
        assert!(report.orphaned_fts.iter().any(|e| e.id == "ghostfts"));
        assert!(!report.clean);
    }

    // (b) Stale embedding: memory_files hash mismatches on-disk file content.
    #[test]
    fn val008_stale_embedding_detected() {
        let conn = setup_doctor_db();

        // Write a real temp file with current content.
        let tmp = std::env::temp_dir().join(format!(
            "val008-stale-{}-{}.md",
            std::process::id(),
            "a"
        ));
        std::fs::write(&tmp, b"CHANGED CONTENT").unwrap();
        let path = tmp.to_string_lossy().to_string();

        // Seed a memory_files row whose stored hash is for OLD content (mismatch),
        // plus a chunk + parent so it is not flagged as orphaned.
        let stale_hash = hash_text("ORIGINAL CONTENT");
        seed_chunk_src(&conn, "chk_stale", &path, SRC_FASTEMBED);
        seed_file(&conn, &path, &stale_hash);

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(report.stale_embedding_count, 1, "one stale embedding");
        let s = report
            .stale_embeddings
            .iter()
            .find(|s| s.path == path)
            .expect("stale entry present");
        assert_eq!(s.stored_hash, stale_hash);
        assert_eq!(s.current_hash, hash_text("CHANGED CONTENT"));
        assert!(!report.clean);

        let _ = std::fs::remove_file(&tmp);
    }

    // (b') A file whose hash matches on-disk content is NOT stale.
    #[test]
    fn val008_matching_hash_not_stale() {
        let conn = setup_doctor_db();
        let tmp = std::env::temp_dir().join(format!(
            "val008-fresh-{}-{}.md",
            std::process::id(),
            "b"
        ));
        std::fs::write(&tmp, b"FRESH CONTENT").unwrap();
        let path = tmp.to_string_lossy().to_string();

        let fresh_hash = hash_text("FRESH CONTENT");
        seed_chunk_src(&conn, "chk_fresh", &path, SRC_FASTEMBED);
        seed_file(&conn, &path, &fresh_hash);

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(
            report.stale_embedding_count, 0,
            "matching hash must not be stale"
        );

        let _ = std::fs::remove_file(&tmp);
    }

    // (c) Double-PDF: same .pdf path has both a media-raster chunk AND a
    //     fastembed text chunk.
    #[test]
    fn val008_double_pdf_detected() {
        let conn = setup_doctor_db();
        let tmp = std::env::temp_dir().join(format!("val008-double-{}.pdf", std::process::id()));
        std::fs::write(&tmp, b"pdf bytes").unwrap();
        let path = tmp.to_string_lossy().to_string();

        // Old cloud-raster form + new fastembed-text form for the SAME path.
        seed_chunk_src(&conn, "pdf_raster", &path, SRC_GEMINI_MULTIMODAL);
        seed_chunk_src(&conn, "pdf_text", &path, SRC_FASTEMBED);
        seed_file(&conn, &path, &hash_text("pdf bytes"));

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(report.double_pdf_count, 1, "one double-PDF path");
        let d = report
            .double_pdf
            .iter()
            .find(|d| d.path == path)
            .expect("double-pdf entry present");
        assert_eq!(
            d.embedding_sources,
            vec![SRC_FASTEMBED.to_string(), SRC_GEMINI_MULTIMODAL.to_string()],
            "both sources reported, sorted"
        );
        assert!(!report.clean);

        let _ = std::fs::remove_file(&tmp);
    }

    // (c') A PDF with a SINGLE representation is NOT a double-PDF.
    #[test]
    fn val008_single_pdf_representation_not_double() {
        let conn = setup_doctor_db();
        let tmp =
            std::env::temp_dir().join(format!("val008-single-{}.pdf", std::process::id()));
        std::fs::write(&tmp, b"pdf bytes").unwrap();
        let path = tmp.to_string_lossy().to_string();

        // Two chunks but BOTH fastembed (heading-aware chunking of one PDF body).
        seed_chunk_src(&conn, "pdf_c1", &path, SRC_FASTEMBED);
        seed_chunk_src(&conn, "pdf_c2", &path, SRC_FASTEMBED);
        seed_file(&conn, &path, &hash_text("pdf bytes"));

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(
            report.double_pdf_count, 0,
            "single embedding form must not be double-PDF"
        );

        let _ = std::fs::remove_file(&tmp);
    }

    // (d) A clean DB reports all-zero and clean == true.
    #[test]
    fn val008_clean_db_all_zero() {
        let conn = setup_doctor_db();

        // A fully consistent file: real on-disk file, matching hash, chunk + parent.
        let tmp = std::env::temp_dir().join(format!("val008-clean-{}.md", std::process::id()));
        std::fs::write(&tmp, b"clean body").unwrap();
        let path = tmp.to_string_lossy().to_string();
        seed_chunk_src(&conn, "clean1", &path, SRC_FASTEMBED);
        seed_file(&conn, &path, &hash_text("clean body"));

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(report.orphaned_chunk_count, 0);
        assert_eq!(report.orphaned_vec_count, 0);
        assert_eq!(report.orphaned_fts_count, 0);
        assert_eq!(report.stale_embedding_count, 0);
        assert_eq!(report.double_pdf_count, 0);
        assert!(report.clean, "all-zero report must be clean");

        let _ = std::fs::remove_file(&tmp);
    }

    // Read-only contract: running the doctor mutates NOTHING.
    #[test]
    fn val008_doctor_writes_nothing() {
        let conn = setup_doctor_db();

        // Seed a mix: one orphan, one double-pdf, one fresh file.
        seed_chunk_src(&conn, "orphZ", "/nonexistent/ghost.md", SRC_FASTEMBED);

        let tmp = std::env::temp_dir().join(format!("val008-noop-{}.pdf", std::process::id()));
        std::fs::write(&tmp, b"pdf bytes").unwrap();
        let path = tmp.to_string_lossy().to_string();
        seed_chunk_src(&conn, "noop_raster", &path, SRC_GEMINI_MULTIMODAL);
        seed_chunk_src(&conn, "noop_text", &path, SRC_FASTEMBED);
        seed_file(&conn, &path, &hash_text("pdf bytes"));

        let before = snapshot_counts(&conn);
        let _ = index_doctor(&conn).expect("doctor runs");
        let _ = index_doctor(&conn).expect("doctor runs again");
        let after = snapshot_counts(&conn);

        assert_eq!(before, after, "doctor must not change any row counts");

        let _ = std::fs::remove_file(&tmp);
    }

    // ===================================================================
    // VAL-015 — index doctor extension: link coverage, unresolved
    // wikilinks, entities-missing-index.md.
    // ===================================================================

    /// Create the minimal `para_*` entity tables the link-coverage metric reads.
    /// `ensure_memory_tables` does NOT create these (memory tables only), so a
    /// link-coverage test must scaffold them explicitly.
    fn seed_para_tables(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS para_projects (id TEXT PRIMARY KEY); \
             CREATE TABLE IF NOT EXISTS para_areas (id TEXT PRIMARY KEY); \
             CREATE TABLE IF NOT EXISTS para_resources (id TEXT PRIMARY KEY);",
        )
        .expect("create para tables");
    }

    /// Insert a PARA entity id into the given table (`para_projects`, etc.).
    fn seed_entity(conn: &Connection, table: &str, id: &str) {
        conn.execute(
            &format!("INSERT OR IGNORE INTO {} (id) VALUES (?1)", table),
            rusqlite::params![id],
        )
        .expect("insert entity");
    }

    /// Insert a memory_edges row (mirrors the canonical edge shape).
    fn seed_edge(conn: &Connection, from_id: &str, to_id: &str, edge_type: &str, source: &str) {
        conn.execute(
            "INSERT OR REPLACE INTO memory_edges (from_id, to_id, edge_type, strength, source) \
             VALUES (?1, ?2, ?3, 0.5, ?4)",
            rusqlite::params![from_id, to_id, edge_type, source],
        )
        .expect("insert edge");
    }

    /// Make a unique temp vault root with the PARA category dirs scaffolded.
    fn setup_temp_vault(tag: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "val015-vault-{}-{}-{}",
            std::process::id(),
            tag,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        for cat in ["Projects", "Areas", "Resources"] {
            std::fs::create_dir_all(root.join(cat)).expect("mk category dir");
        }
        root
    }

    // (a) Seeded unresolved_wikilink edges → count matches + sampled.
    #[test]
    fn val015_unresolved_wikilink_count_matches() {
        let conn = setup_doctor_db();
        // Three dangling [[links]] surfaced as unresolved_wikilink rows (VAL-013),
        // plus one resolved 'references' edge that must NOT be counted.
        seed_edge(&conn, "project_a", "ghost target one", "unresolved_wikilink", "wikilink");
        seed_edge(&conn, "project_a", "ghost target two", "unresolved_wikilink", "wikilink");
        seed_edge(&conn, "area_b", "another ghost", "unresolved_wikilink", "wikilink");
        seed_edge(&conn, "project_a", "area_b", "references", "wikilink");

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(
            report.unresolved_wikilink_count, 3,
            "exactly the unresolved_wikilink rows are counted"
        );
        assert_eq!(report.unresolved_wikilinks.len(), 3, "all three sampled");
        assert!(
            report
                .unresolved_wikilinks
                .iter()
                .any(|w| w.source == "project_a" && w.target_text == "ghost target one"),
            "sample carries source + raw target text"
        );
    }

    // (b) Seeded entities with/without edges → link coverage metric correct.
    #[test]
    fn val015_link_coverage_metric_correct() {
        let conn = setup_doctor_db();
        seed_para_tables(&conn);

        // 4 entities total: 2 projects, 1 area, 1 resource.
        seed_entity(&conn, "para_projects", "proj_1");
        seed_entity(&conn, "para_projects", "proj_2");
        seed_entity(&conn, "para_areas", "area_1");
        seed_entity(&conn, "para_resources", "res_1");

        // proj_1 belongs_to area_1 (links BOTH). res_1 references proj_2 (links both).
        // → all 4 entities linked EXCEPT none; actually all 4 participate.
        // Make proj_2 the only isolated one: link proj_1<->area_1 and res_1->area_1.
        seed_edge(&conn, "proj_1", "area_1", "belongs_to", "yaml_sync");
        seed_edge(&conn, "res_1", "area_1", "references", "yaml_sync");
        // proj_2 has NO edge → isolated.
        // An unresolved_wikilink from proj_2 must NOT count as participation.
        seed_edge(&conn, "proj_2", "ghost text", "unresolved_wikilink", "wikilink");

        let report = index_doctor(&conn).expect("doctor runs");
        let c = &report.link_coverage;
        assert_eq!(c.total_entities, 4, "4 PARA entities");
        assert_eq!(
            c.linked_entities, 3,
            "proj_1, area_1, res_1 are linked; proj_2 isolated (wikilink placeholder does not count)"
        );
        assert_eq!(c.coverage_pct, 75.0, "3/4 = 75.0%");
        assert_eq!(c.belongs_to_edge_count, 1, "one belongs_to edge");
        assert_eq!(
            c.dangling_edge_count, 0,
            "both structural edges have real endpoints; wikilink placeholder excluded"
        );
    }

    // (b') Dangling structural edge (endpoint with no entity row) is counted.
    #[test]
    fn val015_dangling_structural_edge_counted() {
        let conn = setup_doctor_db();
        seed_para_tables(&conn);
        seed_entity(&conn, "para_projects", "proj_1");
        // Edge to a NON-existent entity id (true-delete left a dangling edge).
        seed_edge(&conn, "proj_1", "deleted_entity", "references", "yaml_sync");

        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(
            report.link_coverage.dangling_edge_count, 1,
            "the references edge points at a missing entity → dangling"
        );
    }

    // (c) An entity dir without index.md appears in entities_missing_index_md.
    #[test]
    fn val015_entity_missing_index_md_detected() {
        let conn = setup_doctor_db();
        let root = setup_temp_vault("missing");

        // Project WITH index.md (not flagged).
        let with_idx = root.join("Projects").join("has-index");
        std::fs::create_dir_all(&with_idx).unwrap();
        std::fs::write(with_idx.join("index.md"), b"# manifest").unwrap();

        // Project WITHOUT index.md (flagged).
        let without_idx = root.join("Areas").join("no-index");
        std::fs::create_dir_all(&without_idx).unwrap();
        std::fs::write(without_idx.join("CLAUDE.md"), b"context").unwrap();

        // A structural-skip dir must NOT be flagged even without index.md.
        let skip = root.join("Resources").join("session-logs");
        std::fs::create_dir_all(&skip).unwrap();

        let report =
            index_doctor_with_root(&conn, Some(root.as_path())).expect("doctor runs");
        assert_eq!(
            report.entities_missing_index_md_count, 1,
            "only the index.md-less bundle is flagged (skip dir excluded)"
        );
        let m = report
            .entities_missing_index_md
            .iter()
            .find(|e| e.entity_dir == "no-index")
            .expect("no-index bundle present");
        assert_eq!(m.category, "Areas");
        assert!(m.path.ends_with("no-index"));

        let _ = std::fs::remove_dir_all(&root);
    }

    // (c') No vault root supplied → entities_missing_index_md is empty (probe skipped).
    #[test]
    fn val015_no_root_skips_index_md_probe() {
        let conn = setup_doctor_db();
        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(report.entities_missing_index_md_count, 0);
        assert!(report.entities_missing_index_md.is_empty());
    }

    // (d) Clean/complete state → zeros + full coverage.
    #[test]
    fn val015_clean_state_full_coverage() {
        let conn = setup_doctor_db();
        seed_para_tables(&conn);
        seed_entity(&conn, "para_projects", "proj_1");
        seed_entity(&conn, "para_areas", "area_1");
        // Every entity linked; no unresolved wikilinks; no dangling edges.
        seed_edge(&conn, "proj_1", "area_1", "belongs_to", "yaml_sync");

        let root = setup_temp_vault("clean");
        // Every PARA bundle has its index.md.
        for (cat, slug) in [("Projects", "proj_1"), ("Areas", "area_1")] {
            let dir = root.join(cat).join(slug);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("index.md"), b"# manifest").unwrap();
        }

        let report =
            index_doctor_with_root(&conn, Some(root.as_path())).expect("doctor runs");
        assert_eq!(report.unresolved_wikilink_count, 0, "no unresolved wikilinks");
        assert!(report.unresolved_wikilinks.is_empty());
        assert_eq!(report.link_coverage.total_entities, 2);
        assert_eq!(report.link_coverage.linked_entities, 2);
        assert_eq!(report.link_coverage.coverage_pct, 100.0, "full coverage");
        assert_eq!(report.link_coverage.dangling_edge_count, 0);
        assert_eq!(report.entities_missing_index_md_count, 0, "all manifests present");

        let _ = std::fs::remove_dir_all(&root);
    }

    // (d') Zero entities → vacuously 100% coverage (no divide-by-zero).
    #[test]
    fn val015_zero_entities_vacuous_full_coverage() {
        let conn = setup_doctor_db();
        seed_para_tables(&conn);
        // No entities at all.
        let report = index_doctor(&conn).expect("doctor runs");
        assert_eq!(report.link_coverage.total_entities, 0);
        assert_eq!(report.link_coverage.linked_entities, 0);
        assert_eq!(
            report.link_coverage.coverage_pct, 100.0,
            "no entities ⇒ vacuously full coverage, never NaN/div-by-zero"
        );
    }

    // (e) The VAL-015 extension still writes NOTHING (read-only contract holds).
    #[test]
    fn val015_doctor_writes_nothing() {
        let conn = setup_doctor_db();
        seed_para_tables(&conn);
        seed_entity(&conn, "para_projects", "proj_1");
        seed_entity(&conn, "para_areas", "area_1");
        seed_edge(&conn, "proj_1", "area_1", "belongs_to", "yaml_sync");
        seed_edge(&conn, "proj_1", "ghost link", "unresolved_wikilink", "wikilink");

        let root = setup_temp_vault("noop");
        let bundle = root.join("Projects").join("no-index-bundle");
        std::fs::create_dir_all(&bundle).unwrap();

        // Snapshot ALL relevant tables (memory + edges + para entities).
        let edge_count = |c: &Connection| {
            c.query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get::<_, i64>(0))
                .unwrap_or(-1)
        };
        let entity_count = |c: &Connection| {
            c.query_row(
                "SELECT (SELECT COUNT(*) FROM para_projects) + (SELECT COUNT(*) FROM para_areas) + (SELECT COUNT(*) FROM para_resources)",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(-1)
        };
        let mem_before = snapshot_counts(&conn);
        let edges_before = edge_count(&conn);
        let entities_before = entity_count(&conn);

        let _ = index_doctor_with_root(&conn, Some(root.as_path())).expect("doctor runs");
        let _ = index_doctor_with_root(&conn, Some(root.as_path())).expect("doctor runs again");

        assert_eq!(mem_before, snapshot_counts(&conn), "memory rows unchanged");
        assert_eq!(edges_before, edge_count(&conn), "edge rows unchanged");
        assert_eq!(entities_before, entity_count(&conn), "entity rows unchanged");

        // Filesystem read-only: the index.md-less bundle must still lack index.md
        // (the probe never created one).
        assert!(
            !bundle.join("index.md").exists(),
            "doctor must not create index.md on the filesystem"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
