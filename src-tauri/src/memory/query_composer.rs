//! Composable filter primitive for memory edge queries (ISS-20260419-020 T2).
//!
//! Pure read-only function that takes a `MemoryQueryDto` (the Rust mirror of
//! the TS `MemoryQuery` type from `src/lib/memory/MemoryQuery.ts`) and builds
//! a parameterized SQL `WHERE` clause that AND-s together up to 5 facets:
//!
//!   1. PARA category — restricts to rows whose `from_id` chunk has a
//!      matching `entity_type` (singular: project / area / resource / ...).
//!   2. Edge type — `IN (...)` over the canonical 6-value enum.
//!   3. Time window — `updated_at >= datetime('now', '-N days')`.
//!   4. Source — `IN (...)` over the canonical 4-value enum.
//!   5. Min strength — `strength >= ?`.
//!
//! Empty arrays / `'all'` time / `min_strength == 0` mean "any" — the facet
//! is dropped from the WHERE clause entirely. SQL strings are NEVER built from
//! user input — every facet value is whitelisted against the schema enums and
//! every dynamic IN-list uses `params_from_iter` for binding. Result is hard-
//! capped at 100 rows ordered by strength desc, updated_at desc.
//!
//! See:
//! - `src/lib/memory/MemoryQuery.ts` (TS twin)

use rusqlite::{params_from_iter, Connection};
use serde::{Deserialize, Serialize};

/// Canonical edge_type enum values mirrored from `memory_edges` schema
/// (see `src-tauri/src/memory/schema.rs:319`).
const VALID_EDGE_TYPES: &[&str] = &[
    "belongs_to",
    "depends_on",
    "references",
    "related_to",
    "spawned_from",
    "uses",
];

/// Canonical source enum values mirrored from `memory_edges` schema.
const VALID_SOURCES: &[&str] = &["user", "agent", "inferred", "yaml_sync"];

/// Canonical PARA category values (lowercase, plural — matches the
/// directory-name plurals on disk; entity_type is the singular form).
const VALID_PARA: &[&str] = &["projects", "areas", "resources", "archive", "inbox"];

/// Canonical time-window literal values.
const VALID_TIME_WINDOWS: &[&str] = &["7d", "30d", "90d", "all"];

/// Hard upper bound on returned rows — prevents accidentally pulling the
/// whole `memory_edges` table back across the IPC boundary.
const RESULT_LIMIT: u32 = 100;

/// Rust DTO mirroring the TypeScript `MemoryQuery` interface.
///
/// Field semantics (all empty-collection / `'all'` / `0` => "any"):
/// - `para`            — filter `from_id`'s chunk by entity_type (lowercase singular)
/// - `edge_type`       — restrict edge.edge_type to the listed values
/// - `time_window`     — `'7d' | '30d' | '90d' | 'all'`
/// - `source`          — restrict edge.source to the listed values
/// - `min_strength`    — `strength >= min_strength`
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryQueryDto {
    #[serde(default)]
    pub para: Vec<String>,
    #[serde(default)]
    pub edge_type: Vec<String>,
    #[serde(default = "default_time_window")]
    pub time_window: String,
    #[serde(default)]
    pub source: Vec<String>,
    #[serde(default)]
    pub min_strength: f64,
}

fn default_time_window() -> String {
    "all".to_string()
}

/// Composed-edge result row. Joins `memory_edges` with `memory_chunks` on
/// both `from_id` and `to_id` so the UI can show entity-type and path hints
/// without a follow-up round trip.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposedEdgeRow {
    pub from_id: String,
    pub to_id: String,
    pub edge_type: String,
    pub strength: f64,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
    pub from_entity_type: Option<String>,
    pub to_entity_type: Option<String>,
    pub from_path_hint: Option<String>,
    pub to_path_hint: Option<String>,
}

/// Map a PARA category (plural lowercase, as used in the DTO and on disk)
/// to its `entity_type` singular form (as stored on `memory_chunks`).
fn para_to_entity_type(para: &str) -> Option<&'static str> {
    match para {
        "projects" => Some("project"),
        "areas" => Some("area"),
        "resources" => Some("resource"),
        "archive" => Some("archive"),
        "inbox" => Some("inbox"),
        _ => None,
    }
}

/// Validate that every value in `values` is in `whitelist`. Returns `Err`
/// with a descriptive message at the first violation. Used to keep
/// untrusted-but-validated values out of dynamically-built SQL `IN()` lists.
fn assert_whitelist(values: &[String], whitelist: &[&str], facet: &str) -> Result<(), String> {
    for value in values {
        if !whitelist.iter().any(|allowed| *allowed == value.as_str()) {
            return Err(format!(
                "compose_edge_query: invalid {} value '{}'",
                facet, value
            ));
        }
    }
    Ok(())
}

/// Translate a validated time-window literal into the SQLite `datetime`
/// modifier string. `'all'` returns `None` (caller drops the clause).
fn time_window_modifier(window: &str) -> Option<&'static str> {
    match window {
        "7d" => Some("-7 days"),
        "30d" => Some("-30 days"),
        "90d" => Some("-90 days"),
        _ => None,
    }
}

/// Build a SQL placeholder string of the form `?,?,?` for `n` binds.
fn placeholders(n: usize) -> String {
    std::iter::repeat("?").take(n).collect::<Vec<_>>().join(",")
}

/// Compose a parameterized SQL query from a `MemoryQueryDto` and execute it.
///
/// AND-s together every active facet, joins `memory_chunks` twice (once per
/// edge endpoint) to surface `entity_type` + `path` hints, and caps at
/// `RESULT_LIMIT` rows ordered by `(strength DESC, updated_at DESC)`.
///
/// Returns `Err` for any unrecognised enum value (defence-in-depth — the
/// frontend type system already restricts these, but the SQL must never
/// concatenate raw user strings).
pub fn compose_edge_query(
    conn: &Connection,
    dto: &MemoryQueryDto,
) -> Result<Vec<ComposedEdgeRow>, String> {
    // ── Whitelist every dynamic value before assembling SQL ────────────
    if !VALID_TIME_WINDOWS.iter().any(|v| *v == dto.time_window.as_str()) {
        return Err(format!(
            "compose_edge_query: invalid time_window '{}'",
            dto.time_window
        ));
    }
    assert_whitelist(&dto.para, VALID_PARA, "para")?;
    assert_whitelist(&dto.edge_type, VALID_EDGE_TYPES, "edge_type")?;
    assert_whitelist(&dto.source, VALID_SOURCES, "source")?;

    let mut where_clauses: Vec<String> = Vec::new();
    let mut binds: Vec<rusqlite::types::Value> = Vec::new();

    // PARA filter — applies to the FROM-side chunk's entity_type.
    if !dto.para.is_empty() {
        let entity_types: Vec<&'static str> = dto
            .para
            .iter()
            .filter_map(|p| para_to_entity_type(p))
            .collect();
        if !entity_types.is_empty() {
            where_clauses.push(format!(
                "fc.entity_type IN ({})",
                placeholders(entity_types.len())
            ));
            for et in entity_types {
                binds.push(rusqlite::types::Value::Text(et.to_string()));
            }
        }
    }

    // edge_type filter
    if !dto.edge_type.is_empty() {
        where_clauses.push(format!(
            "e.edge_type IN ({})",
            placeholders(dto.edge_type.len())
        ));
        for value in &dto.edge_type {
            binds.push(rusqlite::types::Value::Text(value.clone()));
        }
    }

    // time_window filter
    if let Some(modifier) = time_window_modifier(&dto.time_window) {
        where_clauses.push("e.updated_at >= datetime('now', ?)".to_string());
        binds.push(rusqlite::types::Value::Text(modifier.to_string()));
    }

    // source filter
    if !dto.source.is_empty() {
        where_clauses.push(format!(
            "e.source IN ({})",
            placeholders(dto.source.len())
        ));
        for value in &dto.source {
            binds.push(rusqlite::types::Value::Text(value.clone()));
        }
    }

    // min_strength filter
    if dto.min_strength > 0.0 {
        where_clauses.push("e.strength >= ?".to_string());
        binds.push(rusqlite::types::Value::Real(dto.min_strength));
    }

    let where_sql = if where_clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", where_clauses.join(" AND "))
    };

    let sql = format!(
        "SELECT \
            e.from_id, e.to_id, e.edge_type, e.strength, e.source, \
            e.created_at, e.updated_at, \
            fc.entity_type AS from_entity_type, \
            tc.entity_type AS to_entity_type, \
            fc.path        AS from_path_hint, \
            tc.path        AS to_path_hint \
         FROM memory_edges e \
         LEFT JOIN memory_chunks fc ON fc.id = e.from_id \
         LEFT JOIN memory_chunks tc ON tc.id = e.to_id \
         {where_sql} \
         ORDER BY e.strength DESC, e.updated_at DESC \
         LIMIT {limit}",
        where_sql = where_sql,
        limit = RESULT_LIMIT,
    );

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("compose_edge_query prepare: {}", e))?;

    let rows = stmt
        .query_map(params_from_iter(binds.iter()), |row| {
            Ok(ComposedEdgeRow {
                from_id: row.get(0)?,
                to_id: row.get(1)?,
                edge_type: row.get(2)?,
                strength: row.get(3)?,
                source: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                from_entity_type: row.get(7)?,
                to_entity_type: row.get(8)?,
                from_path_hint: row.get(9)?,
                to_path_hint: row.get(10)?,
            })
        })
        .map_err(|e| format!("compose_edge_query query: {}", e))?;

    let mut out: Vec<ComposedEdgeRow> = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| format!("compose_edge_query row: {}", e))?);
    }
    Ok(out)
}
