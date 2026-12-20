//! Memory-edges quality audit (ISS-20260419-016).
//!
//! Pure-read diagnosis of the `memory_edges` table. Produces a deterministic
//! `AuditReport` with total counts, edge-type / source distributions, a
//! strength histogram, entity-pair resolvability stats, and two 10-row
//! samples (strongest edges + unresolvable targets). Renders to markdown
//! via [`to_markdown`].
//!
//! **Read-only contract:** every SQL statement in this module is a `SELECT`.
//! No `INSERT`, `UPDATE`, or `DELETE`. No transactions. Safe to run against
//! the production user vault DB without risk of mutation. This is the
//! prerequisite diagnostic for the memory-graph-viz work.

use rusqlite::Connection;
use serde::Serialize;
use std::path::Path;

/// Number of strength-histogram bins.
const STRENGTH_BIN_COUNT: usize = 10;
/// Width of each strength bin (1.0 / 10).
const STRENGTH_BIN_WIDTH: f64 = 0.1;
/// How many rows to surface in the "strongest" and "unresolvable" samples.
const SAMPLE_LIMIT: usize = 10;

/// A single edge row surfaced in a sample, with optional resolvability info.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeSample {
    pub from_id: String,
    pub to_id: String,
    pub edge_type: String,
    pub strength: f64,
    pub source: String,
    pub from_entity_resolved: bool,
    pub to_entity_resolved: bool,
    pub from_name_hint: Option<String>,
    pub to_name_hint: Option<String>,
}

/// Top-level audit result. All counts are deterministic; all `Vec`s are
/// ordered deterministically so two runs on the same DB produce identical
/// reports (except for `generated_at`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditReport {
    pub total_edges: i64,
    pub by_edge_type: Vec<(String, i64)>,
    pub by_source: Vec<(String, i64)>,
    /// 10 bins: `(lo, hi, count)`. Last bin upper-bound is inclusive.
    pub strength_bins: Vec<(f64, f64, i64)>,
    pub resolvable_count: i64,
    pub unresolvable_count: i64,
    pub strongest_sample: Vec<EdgeSample>,
    pub unresolvable_sample: Vec<EdgeSample>,
    pub generated_at: String,
    pub vault_root: String,
}

/// Run the full audit against `conn` and return a structured report.
///
/// `vault_root` is informational only — it's written into the report header
/// so consumers can see which DB was audited. It is NOT used for any
/// filesystem I/O inside this function.
pub fn run_audit(conn: &Connection, vault_root: &Path) -> Result<AuditReport, String> {
    let total_edges = count_totals(conn)?;
    let by_edge_type = distribution_by_column(conn, "edge_type")?;
    let by_source = distribution_by_column(conn, "source")?;
    let strength_bins = strength_histogram(conn)?;
    let (resolvable_count, unresolvable_count) = resolvability_counts(conn)?;
    let strongest_sample = sample_rows(conn, "strength DESC, from_id ASC, to_id ASC", "", SAMPLE_LIMIT)?;
    let unresolvable_sample = sample_rows(
        conn,
        "strength DESC, from_id ASC, to_id ASC",
        "WHERE (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.from_id) = 0 \
         OR (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.to_id) = 0",
        SAMPLE_LIMIT,
    )?;

    Ok(AuditReport {
        total_edges,
        by_edge_type,
        by_source,
        strength_bins,
        resolvable_count,
        unresolvable_count,
        strongest_sample,
        unresolvable_sample,
        generated_at: chrono::Local::now().format("%Y-%m-%d %H:%M:%S %z").to_string(),
        vault_root: vault_root.display().to_string(),
    })
}

fn count_totals(conn: &Connection) -> Result<i64, String> {
    conn.query_row("SELECT COUNT(*) FROM memory_edges", [], |r| r.get(0))
        .map_err(|e| format!("count_totals: {}", e))
}

/// Group by a single column on `memory_edges`. Deterministic ordering:
/// `COUNT(*) DESC, column ASC`. Column name is restricted to a small
/// allowlist — no SQL injection risk.
fn distribution_by_column(conn: &Connection, column: &str) -> Result<Vec<(String, i64)>, String> {
    // Allowlist guard — this module only groups by the two canonical columns.
    let safe_col = match column {
        "edge_type" => "edge_type",
        "source" => "source",
        other => return Err(format!("distribution_by_column: refusing unknown column `{}`", other)),
    };
    let sql = format!(
        "SELECT {col}, COUNT(*) FROM memory_edges GROUP BY {col} ORDER BY COUNT(*) DESC, {col} ASC",
        col = safe_col,
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("prepare distribution: {}", e))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| format!("query distribution: {}", e))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| format!("row distribution: {}", e))?);
    }
    Ok(out)
}

/// Ten bins of width 0.1. Last bin includes the upper bound 1.0.
fn strength_histogram(conn: &Connection) -> Result<Vec<(f64, f64, i64)>, String> {
    let mut bins: Vec<(f64, f64, i64)> = (0..STRENGTH_BIN_COUNT)
        .map(|i| {
            let lo = i as f64 * STRENGTH_BIN_WIDTH;
            let hi = lo + STRENGTH_BIN_WIDTH;
            (lo, hi, 0_i64)
        })
        .collect();

    let mut stmt = conn
        .prepare("SELECT strength FROM memory_edges")
        .map_err(|e| format!("prepare histogram: {}", e))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, f64>(0))
        .map_err(|e| format!("query histogram: {}", e))?;

    for row in rows {
        let s = row.map_err(|e| format!("row histogram: {}", e))?;
        // Clamp to [0.0, 1.0] — stray out-of-range values would panic on index.
        let clamped = s.clamp(0.0, 1.0);
        let idx = if clamped >= 1.0 {
            STRENGTH_BIN_COUNT - 1 // last bin is inclusive of 1.0
        } else {
            (clamped / STRENGTH_BIN_WIDTH).floor() as usize
        };
        // Defensive cap (handles any float edge case).
        let idx = idx.min(STRENGTH_BIN_COUNT - 1);
        bins[idx].2 += 1;
    }

    Ok(bins)
}

/// For each edge row, resolvable = both from_id and to_id appear as
/// `entity_id` in `memory_chunks`. Returns `(resolvable, unresolvable)`.
fn resolvability_counts(conn: &Connection) -> Result<(i64, i64), String> {
    let mut stmt = conn
        .prepare(
            "SELECT \
                SUM(CASE WHEN \
                    (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.from_id) > 0 \
                    AND (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.to_id) > 0 \
                    THEN 1 ELSE 0 END) AS resolvable, \
                SUM(CASE WHEN \
                    (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.from_id) = 0 \
                    OR (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.to_id) = 0 \
                    THEN 1 ELSE 0 END) AS unresolvable \
             FROM memory_edges e",
        )
        .map_err(|e| format!("prepare resolvability: {}", e))?;

    let (resolvable, unresolvable) = stmt
        .query_row([], |row| {
            Ok((
                row.get::<_, Option<i64>>(0)?.unwrap_or(0),
                row.get::<_, Option<i64>>(1)?.unwrap_or(0),
            ))
        })
        .map_err(|e| format!("query resolvability: {}", e))?;

    Ok((resolvable, unresolvable))
}

/// Sample up to `limit` rows, ordered by `order_clause`, optionally filtered
/// by `where_clause` (which must begin with `WHERE` or be empty). LEFT JOINs
/// `memory_chunks` twice to resolve name hints for from/to entity IDs.
fn sample_rows(
    conn: &Connection,
    order_clause: &str,
    where_clause: &str,
    limit: usize,
) -> Result<Vec<EdgeSample>, String> {
    let sql = format!(
        "SELECT e.from_id, e.to_id, e.edge_type, e.strength, e.source, \
                (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.from_id) AS from_count, \
                (SELECT COUNT(*) FROM memory_chunks mc WHERE mc.entity_id = e.to_id) AS to_count, \
                (SELECT mc.path FROM memory_chunks mc WHERE mc.entity_id = e.from_id AND mc.path IS NOT NULL \
                    ORDER BY mc.id ASC LIMIT 1) AS from_name, \
                (SELECT mc.path FROM memory_chunks mc WHERE mc.entity_id = e.to_id AND mc.path IS NOT NULL \
                    ORDER BY mc.id ASC LIMIT 1) AS to_name \
         FROM memory_edges e \
         {where_clause} \
         ORDER BY {order_clause} \
         LIMIT {limit}",
        where_clause = where_clause,
        order_clause = order_clause,
        limit = limit,
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("prepare sample: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            let from_count: i64 = row.get(5)?;
            let to_count: i64 = row.get(6)?;
            Ok(EdgeSample {
                from_id: row.get(0)?,
                to_id: row.get(1)?,
                edge_type: row.get(2)?,
                strength: row.get(3)?,
                source: row.get(4)?,
                from_entity_resolved: from_count > 0,
                to_entity_resolved: to_count > 0,
                from_name_hint: row.get(7)?,
                to_name_hint: row.get(8)?,
            })
        })
        .map_err(|e| format!("query sample: {}", e))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| format!("row sample: {}", e))?);
    }
    Ok(out)
}

/// Render an `AuditReport` as a stable, tabular markdown document with
/// exactly the 7 H2 sections required by the spec.
pub fn to_markdown(report: &AuditReport) -> String {
    let mut md = String::new();
    md.push_str("# memory_edges Audit Report\n\n");
    md.push_str(&format!("- Generated at: {}\n", report.generated_at));
    md.push_str(&format!("- Vault root: `{}`\n\n", report.vault_root));

    md.push_str("## Totals\n\n");
    md.push_str("| Metric | Value |\n");
    md.push_str("|---|---|\n");
    md.push_str(&format!("| total_edges | {} |\n\n", report.total_edges));

    md.push_str("## Edge type distribution\n\n");
    md.push_str("| edge_type | count |\n");
    md.push_str("|---|---|\n");
    if report.by_edge_type.is_empty() {
        md.push_str("| _(none)_ | 0 |\n");
    } else {
        for (t, c) in &report.by_edge_type {
            md.push_str(&format!("| {} | {} |\n", escape_pipe(t), c));
        }
    }
    md.push('\n');

    md.push_str("## Source distribution\n\n");
    md.push_str("| source | count |\n");
    md.push_str("|---|---|\n");
    if report.by_source.is_empty() {
        md.push_str("| _(none)_ | 0 |\n");
    } else {
        for (s, c) in &report.by_source {
            md.push_str(&format!("| {} | {} |\n", escape_pipe(s), c));
        }
    }
    md.push('\n');

    md.push_str("## Strength histogram\n\n");
    md.push_str("| bin | range | count |\n");
    md.push_str("|---|---|---|\n");
    for (i, (lo, hi, c)) in report.strength_bins.iter().enumerate() {
        let range = if i + 1 == report.strength_bins.len() {
            format!("[{:.1}, {:.1}]", lo, hi)
        } else {
            format!("[{:.1}, {:.1})", lo, hi)
        };
        md.push_str(&format!("| {} | {} | {} |\n", i, range, c));
    }
    md.push('\n');

    md.push_str("## Entity-pair resolvability\n\n");
    md.push_str("| status | count |\n");
    md.push_str("|---|---|\n");
    md.push_str(&format!("| resolvable | {} |\n", report.resolvable_count));
    md.push_str(&format!("| unresolvable | {} |\n", report.unresolvable_count));
    md.push('\n');

    md.push_str("## Strongest 10 edges\n\n");
    md.push_str("| from_id | to_id | edge_type | strength | source | from_resolved | to_resolved | from_hint | to_hint |\n");
    md.push_str("|---|---|---|---|---|---|---|---|---|\n");
    if report.strongest_sample.is_empty() {
        md.push_str("| _(none)_ |  |  |  |  |  |  |  |  |\n");
    } else {
        for e in &report.strongest_sample {
            md.push_str(&format_sample_row(e));
        }
    }
    md.push('\n');

    md.push_str("## Unresolvable target samples\n\n");
    md.push_str("| from_id | to_id | edge_type | strength | source | from_resolved | to_resolved | from_hint | to_hint |\n");
    md.push_str("|---|---|---|---|---|---|---|---|---|\n");
    if report.unresolvable_sample.is_empty() {
        md.push_str("| _(none)_ |  |  |  |  |  |  |  |  |\n");
    } else {
        for e in &report.unresolvable_sample {
            md.push_str(&format_sample_row(e));
        }
    }
    md.push('\n');

    md
}

fn format_sample_row(e: &EdgeSample) -> String {
    format!(
        "| {} | {} | {} | {:.3} | {} | {} | {} | {} | {} |\n",
        escape_pipe(&e.from_id),
        escape_pipe(&e.to_id),
        escape_pipe(&e.edge_type),
        e.strength,
        escape_pipe(&e.source),
        e.from_entity_resolved,
        e.to_entity_resolved,
        escape_pipe(e.from_name_hint.as_deref().unwrap_or("")),
        escape_pipe(e.to_name_hint.as_deref().unwrap_or("")),
    )
}

fn escape_pipe(s: &str) -> String {
    s.replace('|', "\\|")
}
