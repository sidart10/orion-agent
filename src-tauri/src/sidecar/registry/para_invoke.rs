//! PARA entity invoke bridge - handles entity DB operations from sidecar.
//!
//! Dispatched from memory_invoke.rs. Each handler receives `args: &serde_json::Value`
//! and returns `Result<serde_json::Value, String>`.
//!
//! Opens fresh DB connection and dispatches. Runs on blocking thread.

use rusqlite::{types::ValueRef, OptionalExtension};
use serde_json::{json, Map, Value};

use crate::vault::paths::get_orion_home_from_env;

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/// Validate that an entity ID has the correct prefix for its type.
///
/// Expected: `proj_*` for projects, `area_*` for areas, `res_*` for resources.
fn validate_entity_id(id: &str, entity_type: &str) -> Result<(), String> {
    let expected_prefix = match entity_type {
        "project" => "proj_",
        "area" => "area_",
        "resource" => "res_",
        _ => {
            return Err(format!(
                "Unknown entity type for ID validation: {}",
                entity_type
            ))
        }
    };
    if id.starts_with(expected_prefix) {
        Ok(())
    } else {
        Err(format!(
            "Invalid entity ID format: '{}'. Expected prefix '{}' for type '{}'",
            id, expected_prefix, entity_type
        ))
    }
}

/// Validate that a date string is in YYYY-MM-DD format and represents a real date.
fn validate_date(date_str: &str) -> Result<(), String> {
    chrono::NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
        .map_err(|_| format!("Invalid date format: '{}'. Expected YYYY-MM-DD", date_str))?;
    Ok(())
}

/// Validate that progress is in the 0-100 range.
fn validate_progress(progress: i64) -> Result<(), String> {
    if (0..=100).contains(&progress) {
        Ok(())
    } else {
        Err(format!("Progress must be 0-100, got {}", progress))
    }
}

/// Validate that a slug does not already exist on the filesystem (vault-aware).
///
/// Checks for an existing directory at `{vault_root}/{DirName}/{slug}`.
fn validate_slug_unique(entity_type: &str, slug: &str) -> Result<(), String> {
    let vault_root = get_orion_home_from_env();
    let dir_name = match entity_type {
        "project" => "Projects",
        "area" => "Areas",
        "resource" => "Resources",
        _ => return Err(format!("Unknown entity type: {}", entity_type)),
    };
    let dir = vault_root.join(dir_name).join(slug);
    if dir.exists() {
        return Err(format!(
            "Entity with slug '{}' already exists in {}",
            slug, dir_name
        ));
    }
    Ok(())
}

/// Extract the slug (last path component) from a full entity path.
///
/// Uses `std::path::Path` for cross-platform compatibility (handles both `/` and `\`).
fn extract_slug_from_path(path: &str) -> Option<&str> {
    std::path::Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
}

/// Derive entity type from an ID prefix.
///
/// `proj_*` -> "project", `area_*` -> "area", `res_*` -> "resource"
fn entity_type_from_id(id: &str) -> Result<&'static str, String> {
    if id.starts_with("proj_") {
        Ok("project")
    } else if id.starts_with("area_") {
        Ok("area")
    } else if id.starts_with("res_") {
        Ok("resource")
    } else {
        Err(format!(
            "Cannot determine entity type from ID '{}'. Expected prefix proj_, area_, or res_",
            id
        ))
    }
}

/// Validate that a link between two entity types is supported.
///
/// Only resource<->project and resource<->area links are supported
/// because those are the only junction tables that exist.
fn validate_link_pair(type_a: &str, type_b: &str) -> Result<&'static str, String> {
    match (type_a, type_b) {
        ("resource", "project") | ("project", "resource") => Ok("resource_project"),
        ("resource", "area") | ("area", "resource") => Ok("resource_area"),
        _ => Err(format!(
            "No junction table exists for linking {} <-> {}. \
             Only resource<->project and resource<->area links are supported.",
            type_a, type_b
        )),
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Open a fresh DB connection using the active DB path.
fn get_db() -> Result<rusqlite::Connection, String> {
    let db_path = crate::db::get_active_db_path()?;
    crate::db::open_with_pragmas(&db_path).map_err(|e| format!("DB open: {}", e))
}

/// Open a separate best-effort connection for changelog writes.
///
/// PARA rows and memory tables currently share the same SQLite file, so we keep
/// the boundary by using a second connection and never spanning the entity
/// update and changelog append in one transaction.
fn get_memory_db() -> Result<rusqlite::Connection, String> {
    let db_path = crate::db::get_active_db_path()?;
    crate::db::open_with_pragmas(&db_path).map_err(|e| format!("Memory DB open: {}", e))
}

// ---------------------------------------------------------------------------
// Live-index hooks (VAL-002)
//
// After a successful PARA DB write, the touched entity's BUNDLE DIRECTORY is
// enqueued onto the VAL-001 reindex queue so semantic recall reflects the new
// state, and `reconcile_para_edges` is fired so the entity's structural
// `belongs_to` edges (project↔area, task↔project) are (re)written — VAL-014
// reads those edges. Both are FAIL-SOFT: an enqueue or reconcile failure must
// never break the PARA write (log + continue). Enqueue happens AFTER the DB
// write (a failed write must not reindex stale state).
// ---------------------------------------------------------------------------

/// Derive the bundle DIRECTORY to enqueue for reindex from a stored entity path.
///
/// Legacy rows may store the `_meta.yaml` file path; OKF/frontmatter rows may
/// store the `index.md` file path; newer rows may already store the directory.
/// The VAL-005 recursive walk reindexes a whole bundle only when handed its
/// directory, so strip either manifest filename and pass other paths through.
/// Cross-platform via `std::path::Path`.
pub fn bundle_dir_for_reindex(path: &str) -> String {
    let p = std::path::Path::new(path);
    let is_manifest_file = p
        .file_name()
        .and_then(|s| s.to_str())
        .map(|name| {
            name.eq_ignore_ascii_case("_meta.yaml") || name.eq_ignore_ascii_case("index.md")
        })
        .unwrap_or(false);
    if is_manifest_file {
        if let Some(parent) = p.parent() {
            return parent.to_string_lossy().to_string();
        }
    }
    path.to_string()
}

/// Enqueue the entity's bundle directory for reindex on the VAL-001 queue.
/// Fail-soft: a `false` return (queue not yet initialized) is logged, never
/// propagated. Source is `"para"`.
pub fn enqueue_entity_reindex(path: &str, entity_type: &str) {
    let dir = bundle_dir_for_reindex(path);
    let ok = crate::memory::reindex_queue::enqueue_path(
        dir.clone(),
        Some("para".to_string()),
        Some(entity_type.to_string()),
    );
    if !ok {
        eprintln!(
            "[para_invoke] reindex enqueue skipped (queue not ready) for {} {}",
            entity_type, dir
        );
    }
}

/// Fire `reconcile_para_edges` on the supplied connection so the touched
/// entity's structural `belongs_to` edges are written. Set-based + idempotent
/// (`ON CONFLICT DO NOTHING`), so running it after every project/task write is
/// cheap and never duplicates. Fail-soft: errors are logged, never propagated.
pub fn reconcile_edges_best_effort(conn: &rusqlite::Connection) {
    if let Err(e) = crate::memory::indexer::reconcile_para_edges(conn) {
        eprintln!(
            "[para_invoke] best-effort edge reconcile failed (non-fatal): {}",
            e
        );
    }
}

const PROJECT_TRACKED_FIELDS: &[&str] = &[
    "name",
    "status",
    "path",
    "description",
    "metadata",
    "kind",
    "priority",
    "deadline",
    "area_id",
    "owner",
    "goal",
    "start_date",
    "estimated_completion",
    "progress",
    "tags",
    "heartbeat_cadence",
];

const AREA_TRACKED_FIELDS: &[&str] = &[
    "name",
    "status",
    "path",
    "description",
    "metadata",
    "review_cadence",
    "heartbeat_cadence",
    "tags",
    "responsibility",
    "goals",
];

const RESOURCE_TRACKED_FIELDS: &[&str] = &[
    "name",
    "status",
    "path",
    "description",
    "metadata",
    "category",
    "tags",
    "type",
    "source_url",
];

const ARCHIVE_TRACKED_FIELDS: &[&str] = &["status", "path"];
const INBOX_TRACKED_FIELDS: &[&str] = &["processed"];

fn tracked_fields_for_entity(entity_type: &str) -> Result<&'static [&'static str], String> {
    match entity_type {
        "project" => Ok(PROJECT_TRACKED_FIELDS),
        "area" => Ok(AREA_TRACKED_FIELDS),
        "resource" => Ok(RESOURCE_TRACKED_FIELDS),
        other => Err(format!("Unsupported tracked entity type: {}", other)),
    }
}

pub(crate) fn change_type_for_field(
    field_name: &str,
    _old: Option<&str>,
    new: Option<&str>,
) -> &'static str {
    if field_name == "status" && new == Some("archived") {
        return "archive";
    }
    if matches!(field_name, "name" | "slug" | "title") {
        return "renamed";
    }
    if field_name == "status" {
        return "status_transition";
    }
    "field_update"
}

pub(crate) fn serialize_change_value(value: &Value) -> Option<String> {
    if value.is_null() {
        return None;
    }
    if let Some(s) = value.as_str() {
        return Some(s.to_string());
    }
    serde_json::to_string(value).ok()
}

fn sqlite_value_to_json(value: ValueRef<'_>) -> rusqlite::Result<Value> {
    Ok(match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(n) => Value::Number(n.into()),
        ValueRef::Real(n) => serde_json::Number::from_f64(n)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).to_string()),
        ValueRef::Blob(_) => {
            return Err(rusqlite::Error::InvalidColumnType(
                0,
                "blob".to_string(),
                rusqlite::types::Type::Blob,
            ))
        }
    })
}

fn fetch_entity_snapshot(
    conn: &rusqlite::Connection,
    table: &str,
    id: &str,
    fields: &[&str],
) -> Result<Option<Map<String, Value>>, String> {
    let sql = format!("SELECT {} FROM {} WHERE id = ?1", fields.join(", "), table);
    conn.query_row(&sql, rusqlite::params![id], |row| {
        let mut snapshot = Map::new();
        for (idx, field) in fields.iter().enumerate() {
            let value = sqlite_value_to_json(row.get_ref(idx)?)?;
            snapshot.insert((*field).to_string(), value);
        }
        Ok(snapshot)
    })
    .optional()
    .map_err(|e| format!("fetch snapshot {}:{}: {}", table, id, e))
}

pub(crate) fn write_entity_change_rows(
    memory_conn: &rusqlite::Connection,
    entity_id: &str,
    entity_type: &str,
    before: &Map<String, Value>,
    after: &Map<String, Value>,
    fields: &[&str],
    source: &str,
) -> Result<usize, String> {
    let mut writes = 0usize;
    for field in fields {
        let old_value = before.get(*field).unwrap_or(&Value::Null);
        let new_value = after.get(*field).unwrap_or(&Value::Null);
        if old_value == new_value {
            continue;
        }

        let old_serialized = serialize_change_value(old_value);
        let new_serialized = serialize_change_value(new_value);
        let change_type =
            change_type_for_field(field, old_serialized.as_deref(), new_serialized.as_deref());

        crate::commands::memory::entity_change_insert_impl(
            memory_conn,
            &uuid::Uuid::new_v4().to_string(),
            entity_id,
            entity_type,
            change_type,
            Some(field),
            old_serialized.as_deref(),
            new_serialized.as_deref(),
            source,
            None,
        )?;
        writes += 1;
    }
    Ok(writes)
}

/// Map entity type string to its SQLite table name.
fn entity_table(entity_type: &str) -> Result<&'static str, String> {
    match entity_type {
        "project" => Ok("para_projects"),
        "area" => Ok("para_areas"),
        "resource" => Ok("para_resources"),
        "inbox" => Err(format!("Invalid entity type: inbox. Use 'list-inbox' to view inbox items.")),
        "archive" => Err(format!("Invalid entity type: archive. Use 'list-entities --type project --status archived' to view archived entities.")),
        _ => Err(format!("Invalid entity type: {}. Expected project, area, or resource.", entity_type)),
    }
}

/// Columns to SELECT per entity type.
fn select_cols_for_type(entity_type: &str) -> &'static str {
    match entity_type {
        "project" => {
            "id, name, status, path, description, metadata, created_at, updated_at, \
             kind, priority, deadline, area_id, owner, goal, start_date, estimated_completion, \
             progress, tags, heartbeat_cadence"
        }
        "area" => {
            "id, name, status, path, description, metadata, created_at, updated_at, \
             review_cadence, heartbeat_cadence, tags, responsibility, goals"
        }
        // resource + fallback
        _ => {
            "id, name, status, path, description, metadata, created_at, updated_at, \
             category, tags, type, source_url"
        }
    }
}

/// Extract metadata field, handling both string and object inputs.
fn extract_metadata(args: &serde_json::Value) -> Option<String> {
    args.get("metadata").map(|v| {
        if v.is_string() {
            v.as_str().unwrap().to_string()
        } else {
            serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string())
        }
    })
}

// ---------------------------------------------------------------------------
// Public handlers
// ---------------------------------------------------------------------------

/// List PARA entities of a given type with optional status filter.
///
/// Required args: `type` (project | area | resource)
/// Optional: `status` (e.g., "active", "archived"), `limit` (default 50, max 200)
pub fn handle_list_entities(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let entity_type = args
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or("type required (project, area, or resource)")?;
    let table = entity_table(entity_type)?;
    let status = args.get("status").and_then(|v| v.as_str());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(50)
        .min(200) as i64;

    let conn = get_db()?;

    let cols = select_cols_for_type(entity_type);
    let mut sql = format!("SELECT {} FROM {} ", cols, table);
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(s) = status {
        sql.push_str("WHERE status = ? ");
        params.push(Box::new(s.to_string()));
    }

    sql.push_str("ORDER BY updated_at DESC LIMIT ?");
    params.push(Box::new(limit));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();

    let mut stmt = conn.prepare(&sql).map_err(|e| format!("prepare: {}", e))?;

    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
            // Base fields (shared across all types)
            let mut entity = json!({
                "id":          row.get::<_, Option<String>>(0)?,
                "name":        row.get::<_, Option<String>>(1)?,
                "status":      row.get::<_, Option<String>>(2)?,
                "path":        row.get::<_, Option<String>>(3)?,
                "description": row.get::<_, Option<String>>(4)?,
                "metadata":    row.get::<_, Option<String>>(5)?,
                "createdAt":   row.get::<_, Option<String>>(6)?,
                "updatedAt":   row.get::<_, Option<String>>(7)?,
            });
            // Type-specific fields
            let obj = entity.as_object_mut().unwrap();
            match entity_type {
                "project" => {
                    obj.insert("kind".into(), json!(row.get::<_, Option<String>>(8)?));
                    obj.insert("priority".into(), json!(row.get::<_, Option<String>>(9)?));
                    obj.insert("deadline".into(), json!(row.get::<_, Option<String>>(10)?));
                    obj.insert("areaId".into(), json!(row.get::<_, Option<String>>(11)?));
                    obj.insert("owner".into(), json!(row.get::<_, Option<String>>(12)?));
                    obj.insert("goal".into(), json!(row.get::<_, Option<String>>(13)?));
                    obj.insert("startDate".into(), json!(row.get::<_, Option<String>>(14)?));
                    obj.insert(
                        "estimatedCompletion".into(),
                        json!(row.get::<_, Option<String>>(15)?),
                    );
                    obj.insert("progress".into(), json!(row.get::<_, Option<i64>>(16)?));
                    obj.insert("tags".into(), json!(row.get::<_, Option<String>>(17)?));
                    obj.insert(
                        "heartbeatCadence".into(),
                        json!(row.get::<_, Option<String>>(18)?),
                    );
                }
                "area" => {
                    obj.insert(
                        "reviewCadence".into(),
                        json!(row.get::<_, Option<String>>(8)?),
                    );
                    obj.insert(
                        "heartbeatCadence".into(),
                        json!(row.get::<_, Option<String>>(9)?),
                    );
                    obj.insert("tags".into(), json!(row.get::<_, Option<String>>(10)?));
                    obj.insert(
                        "responsibility".into(),
                        json!(row.get::<_, Option<String>>(11)?),
                    );
                    obj.insert("goals".into(), json!(row.get::<_, Option<String>>(12)?));
                }
                _ => {
                    obj.insert("category".into(), json!(row.get::<_, Option<String>>(8)?));
                    obj.insert("tags".into(), json!(row.get::<_, Option<String>>(9)?));
                    obj.insert(
                        "resourceType".into(),
                        json!(row.get::<_, Option<String>>(10)?),
                    );
                    obj.insert("sourceUrl".into(), json!(row.get::<_, Option<String>>(11)?));
                }
            }
            Ok(entity)
        })
        .map_err(|e| format!("query: {}", e))?;

    let mut entities = Vec::new();
    for row in rows {
        entities.push(row.map_err(|e| format!("row: {}", e))?);
    }

    Ok(json!({
        "entities": entities,
        "count": entities.len(),
        "type": entity_type,
    }))
}

/// Upsert (INSERT OR REPLACE) a PARA entity with all type-specific columns.
///
/// Required args: `type`, `id`, `name`, `path`
/// Optional shared: `status`, `description`, `metadata`, `createdAt`, `updatedAt`
/// Optional project: `kind`, `priority`, `deadline`, `areaId`, `owner`, `goal`,
///   `startDate`, `estimatedCompletion`, `progress`, `tags`, `heartbeatCadence`
/// Optional area: `reviewCadence`, `heartbeatCadence`, `tags`, `responsibility`, `goals`
/// Optional resource: `category`, `resourceType`, `sourceUrl`, `tags`
pub fn handle_upsert_entity(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let entity_type = args
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or("type required")?;
    let _table = entity_table(entity_type)?; // validates type

    // Required fields
    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("id required")?;
    let name = args
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or("name required")?;
    let path = args
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("path required")?;
    let status = args
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("active");
    let description = args.get("description").and_then(|v| v.as_str());
    let metadata = extract_metadata(args);
    let now = chrono::Utc::now().to_rfc3339();
    let created_at = args
        .get("createdAt")
        .and_then(|v| v.as_str())
        .unwrap_or(&now);
    let updated_at = args
        .get("updatedAt")
        .and_then(|v| v.as_str())
        .unwrap_or(&now);

    // --- Validation ---
    validate_entity_id(id, entity_type)?;

    // Slug uniqueness: only validate on explicit creates (not reconciler upserts)
    let is_create = args
        .get("isCreate")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if is_create {
        if let Some(slug) = extract_slug_from_path(path) {
            validate_slug_unique(entity_type, slug)?;
        }
    }

    // Validate date fields if provided
    if let Some(d) = args.get("deadline").and_then(|v| v.as_str()) {
        validate_date(d)?;
    }
    if let Some(d) = args.get("startDate").and_then(|v| v.as_str()) {
        validate_date(d)?;
    }
    if let Some(d) = args.get("estimatedCompletion").and_then(|v| v.as_str()) {
        validate_date(d)?;
    }

    // Validate progress range for projects
    if let Some(p) = args.get("progress").and_then(|v| v.as_i64()) {
        validate_progress(p)?;
    }

    let conn = get_db()?;

    // WARNING: INSERT OR REPLACE NULLs columns not supplied.
    // Only call from createEntity (which provides all fields for new entities).
    // If this handler is ever called from reconciler or update flows,
    // switch to INSERT ... ON CONFLICT DO UPDATE SET ... to preserve existing values.
    match entity_type {
        "project" => {
            let kind = args.get("kind").and_then(|v| v.as_str());
            let priority = args
                .get("priority")
                .and_then(|v| v.as_str())
                .unwrap_or("medium");
            let deadline = args.get("deadline").and_then(|v| v.as_str());
            let area_id = args.get("areaId").and_then(|v| v.as_str());
            let owner = args.get("owner").and_then(|v| v.as_str());
            let goal = args.get("goal").and_then(|v| v.as_str());
            let start_date = args.get("startDate").and_then(|v| v.as_str());
            let estimated_completion = args.get("estimatedCompletion").and_then(|v| v.as_str());
            let progress = args.get("progress").and_then(|v| v.as_i64());
            let tags = args.get("tags").and_then(|v| v.as_str());
            let heartbeat_cadence = args.get("heartbeatCadence").and_then(|v| v.as_str());

            conn.execute(
                "INSERT OR REPLACE INTO para_projects \
                 (id, name, status, path, description, metadata, created_at, updated_at, \
                  kind, priority, deadline, area_id, owner, goal, start_date, estimated_completion, \
                  progress, tags, heartbeat_cadence) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
                rusqlite::params![
                    id, name, status, path, description, metadata,
                    created_at, updated_at,
                    kind, priority, deadline, area_id, owner, goal,
                    start_date, estimated_completion, progress, tags, heartbeat_cadence,
                ],
            ).map_err(|e| format!("upsert project: {}", e))?;
        }
        "area" => {
            let review_cadence = args.get("reviewCadence").and_then(|v| v.as_str());
            let heartbeat_cadence = args.get("heartbeatCadence").and_then(|v| v.as_str());
            let tags = args.get("tags").and_then(|v| v.as_str());
            let responsibility = args.get("responsibility").and_then(|v| v.as_str());
            let goals = args.get("goals").and_then(|v| v.as_str());

            conn.execute(
                "INSERT OR REPLACE INTO para_areas \
                 (id, name, status, path, description, metadata, created_at, updated_at, \
                  review_cadence, heartbeat_cadence, tags, responsibility, goals) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                rusqlite::params![
                    id,
                    name,
                    status,
                    path,
                    description,
                    metadata,
                    created_at,
                    updated_at,
                    review_cadence,
                    heartbeat_cadence,
                    tags,
                    responsibility,
                    goals,
                ],
            )
            .map_err(|e| format!("upsert area: {}", e))?;
        }
        "resource" => {
            let category = args.get("category").and_then(|v| v.as_str());
            let tags = args.get("tags").and_then(|v| v.as_str());
            let resource_type = args.get("resourceType").and_then(|v| v.as_str());
            let source_url = args.get("sourceUrl").and_then(|v| v.as_str());

            conn.execute(
                "INSERT OR REPLACE INTO para_resources \
                 (id, name, status, path, description, metadata, created_at, updated_at, \
                  category, tags, type, source_url) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                rusqlite::params![
                    id,
                    name,
                    status,
                    path,
                    description,
                    metadata,
                    created_at,
                    updated_at,
                    category,
                    tags,
                    resource_type,
                    source_url,
                ],
            )
            .map_err(|e| format!("upsert resource: {}", e))?;
        }
        _ => {
            return Err(format!("Invalid entity type: {}", entity_type));
        }
    }

    // VAL-002: after the successful DB write, refresh structural edges (project
    // ↔area belongs_to for VAL-014) and enqueue the bundle dir for reindex.
    reconcile_edges_best_effort(&conn);
    enqueue_entity_reindex(path, entity_type);

    Ok(json!({ "ok": true, "id": id }))
}

/// Update specific fields of a PARA entity by id.
///
/// Required args: `type`, `id`
/// Optional: `changes` object with fields to update (name, status, path, description, metadata)
pub fn handle_update_entity(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let entity_type = args
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or("type required")?;
    let table = entity_table(entity_type)?;

    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("id required")?;

    let changes = args
        .get("changes")
        .and_then(|v| v.as_object())
        .ok_or("changes object required")?;

    if changes.is_empty() {
        return Err("changes object is empty — nothing to update".to_string());
    }

    let tracked_fields = tracked_fields_for_entity(entity_type)?;

    // --- Validation of incoming changes ---
    // Validate date fields if present in changes
    for date_field in &[
        "deadline",
        "startDate",
        "estimatedCompletion",
        "start_date",
        "estimated_completion",
    ] {
        if let Some(val) = changes.get(*date_field) {
            if let Some(d) = val.as_str() {
                validate_date(d)?;
            }
        }
    }
    // Validate progress range if present in changes
    if let Some(val) = changes.get("progress") {
        if let Some(p) = val.as_i64() {
            validate_progress(p)?;
        }
    }

    // Allowlist of columns that can be updated
    let allowed_cols = [
        // Shared
        "name",
        "status",
        "path",
        "description",
        "metadata",
        // Project-specific
        "kind",
        "priority",
        "deadline",
        "area_id",
        "owner",
        "goal",
        "start_date",
        "estimated_completion",
        "progress",
        "tags",
        "heartbeat_cadence",
        // Area-specific
        "review_cadence",
        "responsibility",
        "goals",
        // Resource-specific
        "category",
        "type",
        "source_url",
    ];

    let mut set_clauses = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    for (key, val) in changes {
        // Convert camelCase keys to snake_case for DB columns
        let col = match key.as_str() {
            "areaId" => "area_id",
            "reviewCadence" => "review_cadence",
            "sourceUrl" => "source_url",
            "startDate" => "start_date",
            "estimatedCompletion" => "estimated_completion",
            "heartbeatCadence" => "heartbeat_cadence",
            "resourceType" => "type",
            k => k,
        };

        if !allowed_cols.contains(&col) {
            continue; // Skip unknown columns silently
        }

        // Handle integer columns (progress is INTEGER in DB, 0-100)
        if col == "progress" {
            if let Some(n) = val.as_i64() {
                set_clauses.push(format!("{} = ?", col));
                params.push(Box::new(n));
            } else if !val.is_null() {
                return Err(format!(
                    "'progress' must be an integer (0-100), got: {}",
                    val
                ));
            }
            continue;
        }

        set_clauses.push(format!("{} = ?", col));
        let str_val = if val.is_string() {
            val.as_str().unwrap().to_string()
        } else if val.is_null() {
            // Handle null — set to NULL
            params.push(Box::new(Option::<String>::None));
            // Already pushed, don't push below
            continue;
        } else {
            serde_json::to_string(val).unwrap_or_default()
        };
        params.push(Box::new(str_val));
    }

    if set_clauses.is_empty() {
        return Err("No valid columns found in changes".to_string());
    }

    // Always update updated_at (use chrono for consistent RFC3339 format)
    let now = chrono::Utc::now().to_rfc3339();
    set_clauses.push("updated_at = ?".to_string());
    params.push(Box::new(now));

    // Add the WHERE id = ? param
    params.push(Box::new(id.to_string()));

    let sql = format!(
        "UPDATE {} SET {} WHERE id = ?",
        table,
        set_clauses.join(", ")
    );

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();

    let conn = get_db()?;
    let before = fetch_entity_snapshot(&conn, table, id, tracked_fields)?
        .ok_or_else(|| format!("No {} found with id: {}", entity_type, id))?;
    let rows_changed = conn
        .execute(&sql, param_refs.as_slice())
        .map_err(|e| format!("update {}: {}", table, e))?;

    if rows_changed == 0 {
        return Err(format!("No {} found with id: {}", entity_type, id));
    }

    let after_snapshot = fetch_entity_snapshot(&conn, table, id, tracked_fields)?;
    if let Some(after) = &after_snapshot {
        match get_memory_db() {
            Ok(memory_conn) => {
                if let Err(err) = write_entity_change_rows(
                    &memory_conn,
                    id,
                    entity_type,
                    &before,
                    after,
                    tracked_fields,
                    "system",
                ) {
                    eprintln!(
                        "[para_invoke] best-effort entity_changes write failed for {} {}: {}",
                        entity_type, id, err
                    );
                }
            }
            Err(err) => eprintln!(
                "[para_invoke] best-effort entity_changes DB open failed for {} {}: {}",
                entity_type, id, err
            ),
        }
    }

    // VAL-002: after the successful update, refresh structural edges and enqueue
    // the (possibly changed) bundle dir for reindex. Use the post-update path
    // from the snapshot so a path rename re-indexes the new location.
    reconcile_edges_best_effort(&conn);
    let reindex_path = after_snapshot
        .as_ref()
        .and_then(|m| m.get("path"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if let Some(p) = reindex_path {
        enqueue_entity_reindex(&p, entity_type);
    }

    Ok(json!({ "ok": true, "id": id }))
}

/// Apply the archive DB mutation + best-effort audit + reindex for an entity
/// whose directory is ALREADY at `new_path`.
///
/// Shared by the legacy DB-only `handle_archive_entity` (caller pre-moved the
/// dir and supplies `newPath`) and the single-writer `archive_entity_fs_core`
/// (Rust performs the move, then calls this). `conn` is the active profile DB.
///
/// VAL-002 / AD4: archive is NOT a delete — it keeps the row and may be
/// un-archived, so we DO NOT prune chunks or edges here. The manifest status
/// changed, so we enqueue a reindex of the NEW path; no edge reconcile/prune.
///
/// Open-tasks seam: for projects the row flip and the task
/// re-parent/cascade commit or roll back TOGETHER (one transaction) — a
/// cascade failure must never leave an archived project with live tasks.
/// The audit write runs AFTER commit: `get_memory_db()` opens a SECOND
/// connection to the SAME active DB file, so writing through it while this
/// connection still held the write transaction would SQLITE_BUSY-stall and
/// drop the audit row.
fn apply_archive_db_mutation(
    conn: &rusqlite::Connection,
    entity_type: &str,
    table: &str,
    id: &str,
    new_path: &str,
    open_task_action: Option<&OpenTaskAction>,
) -> Result<(), String> {
    let before = fetch_entity_snapshot(conn, table, id, ARCHIVE_TRACKED_FIELDS)?
        .ok_or_else(|| format!("No {} found with id: {}", entity_type, id))?;

    let now = chrono::Utc::now().to_rfc3339();
    let sql = format!(
        "UPDATE {} SET status = 'archived', path = ?1, updated_at = ?2 WHERE id = ?3",
        table
    );

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("archive: failed to open transaction: {}", e))?;

    let rows_changed = tx
        .execute(&sql, rusqlite::params![new_path, now, id])
        .map_err(|e| format!("archive {}: {}", table, e))?;

    if rows_changed == 0 {
        return Err(format!("No {} found with id: {}", entity_type, id));
    }

    if entity_type == "project" {
        if let Some(OpenTaskAction::Move { target_project_id }) = open_task_action {
            reparent_open_project_tasks(&tx, id, target_project_id, &now)?;
        }
        // Freeze everything still attached (done + legacy rows; with
        // 'archive' this includes the open tasks).
        cascade_archive_project_tasks(&tx, id, &now)?;
    }

    tx.commit()
        .map_err(|e| format!("archive: failed to commit transaction: {}", e))?;

    if let Some(after) = fetch_entity_snapshot(conn, table, id, ARCHIVE_TRACKED_FIELDS)? {
        match get_memory_db() {
            Ok(memory_conn) => {
                if let Err(err) = write_entity_change_rows(
                    &memory_conn,
                    id,
                    entity_type,
                    &before,
                    &after,
                    ARCHIVE_TRACKED_FIELDS,
                    "system",
                ) {
                    eprintln!(
                        "[para_invoke] best-effort entity_changes write failed for archived {} {}: {}",
                        entity_type, id, err
                    );
                }
            }
            Err(err) => eprintln!(
                "[para_invoke] best-effort entity_changes DB open failed for archived {} {}: {}",
                entity_type, id, err
            ),
        }
    }

    enqueue_entity_reindex(new_path, entity_type);
    Ok(())
}

// ---------------------------------------------------------------------------
// Project-task archive cascade (the archive → open-tasks seam)
//
// Archiving a project must decide the fate of its tasks explicitly — before
// this seam existed, `para_tasks` rows kept `is_archived=0` and archived-
// project tasks leaked into every dashboard read. Done tasks cascade silently
// (they are the project's record); OPEN tasks require a decision owned by the
// user (AI-with-you): freeze them with the project (`archive`) or re-parent
// them to a successor project (`move`). No decision → no write happens and the
// caller receives the open-task list to surface.
// ---------------------------------------------------------------------------

/// An open task surfaced by the archive decision gate.
pub struct OpenTask {
    pub id: String,
    pub title: String,
    pub status: String,
}

/// The caller's validated decision for a project's open tasks.
enum OpenTaskAction {
    /// Cascade `is_archived=1` onto the open tasks too.
    Archive,
    /// Re-parent open tasks to a successor project, then archive the rest.
    Move { target_project_id: String },
}

/// Outcome of a project-archive attempt.
pub enum ArchiveFsOutcome {
    Archived { new_path: String },
    /// Open tasks exist and no `openTaskAction` was supplied — NOTHING was
    /// written; the caller must surface the decision to the user.
    NeedsDecision { open_tasks: Vec<OpenTask> },
}

/// Legacy→canonical task-status normalization. MUST mirror
/// `taskStatusSqlCase` in `src/lib/para/task-constants.ts` (which mirrors
/// migrations 0034 + 0057) — drift here re-opens the mis-count bug 0057 fixed.
const TASK_STATUS_NORMALIZED_SQL: &str = "CASE status \
    WHEN 'registered' THEN 'todo' \
    WHEN 'planned' THEN 'todo' \
    WHEN 'executing' THEN 'in_progress' \
    WHEN 'paused' THEN 'blocked' \
    WHEN 'failed' THEN 'blocked' \
    WHEN 'completed' THEN 'done' \
    ELSE status END";

/// WHERE fragment selecting a project's OPEN (unarchived, not-done) tasks.
fn open_task_filter_sql() -> String {
    format!(
        "is_archived = 0 AND {} IN ('todo','queued','in_progress','blocked')",
        TASK_STATUS_NORMALIZED_SQL
    )
}

/// List a project's open tasks (id/title/status), newest first.
pub(crate) fn list_open_tasks_for_project(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> Result<Vec<OpenTask>, String> {
    let sql = format!(
        "SELECT id, title, status FROM para_tasks \
         WHERE project_id = ?1 AND {} ORDER BY updated_at DESC",
        open_task_filter_sql()
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("open-task gate: {}", e))?;
    let rows = stmt
        .query_map(rusqlite::params![project_id], |row| {
            Ok(OpenTask {
                id: row.get(0)?,
                title: row.get(1)?,
                status: row.get(2)?,
            })
        })
        .map_err(|e| format!("open-task gate: {}", e))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("open-task gate: {}", e))
}

/// Freeze every task still attached to the project (`is_archived=1`).
/// Runs AFTER the gate resolved, so with `move` the open tasks have already
/// been re-parented away and only the project's record (done/legacy rows)
/// remains. Returns rows changed.
pub(crate) fn cascade_archive_project_tasks(
    conn: &rusqlite::Connection,
    project_id: &str,
    now: &str,
) -> Result<u64, String> {
    conn.execute(
        "UPDATE para_tasks SET is_archived = 1, updated_at = ?1 \
         WHERE project_id = ?2 AND is_archived = 0",
        rusqlite::params![now, project_id],
    )
    .map(|n| n as u64)
    .map_err(|e| format!("archive cascade para_tasks: {}", e))
}

/// Re-parent a project's OPEN tasks to a successor project. Done tasks stay —
/// they are the archived project's record. Returns rows changed.
pub(crate) fn reparent_open_project_tasks(
    conn: &rusqlite::Connection,
    from_project_id: &str,
    to_project_id: &str,
    now: &str,
) -> Result<u64, String> {
    let sql = format!(
        "UPDATE para_tasks SET project_id = ?1, updated_at = ?2 \
         WHERE project_id = ?3 AND {}",
        open_task_filter_sql()
    );
    conn.execute(
        &sql,
        rusqlite::params![to_project_id, now, from_project_id],
    )
    .map(|n| n as u64)
    .map_err(|e| format!("archive move para_tasks: {}", e))
}

/// Symmetric inverse of the cascade — restoring a project brings its archived
/// tasks back. Precision note: this also resurrects tasks the user archived
/// individually (e.g. "Archive completed") BEFORE the project was archived;
/// `para_tasks` carries no per-row archive provenance, and a restored project
/// with invisible tasks is the worse failure mode. Returns rows changed.
pub(crate) fn unarchive_project_tasks(
    conn: &rusqlite::Connection,
    project_id: &str,
    now: &str,
) -> Result<u64, String> {
    conn.execute(
        "UPDATE para_tasks SET is_archived = 0, updated_at = ?1 \
         WHERE project_id = ?2 AND is_archived = 1",
        rusqlite::params![now, project_id],
    )
    .map(|n| n as u64)
    .map_err(|e| format!("restore para_tasks: {}", e))
}

/// Parse + validate the `openTaskAction` / `moveToProjectId` args.
///
/// `move` requires a target project that exists and is not itself archived —
/// silently re-parenting open work onto a dead project would recreate the very
/// leak this seam closes.
fn parse_open_task_action(
    conn: &rusqlite::Connection,
    action: Option<&str>,
    move_to_project_id: Option<&str>,
) -> Result<Option<OpenTaskAction>, String> {
    match action {
        None => Ok(None),
        Some("archive") => Ok(Some(OpenTaskAction::Archive)),
        Some("move") => {
            let target = move_to_project_id
                .filter(|s| !s.trim().is_empty())
                .ok_or("openTaskAction 'move' requires moveToProjectId")?;
            let status: Option<String> = conn
                .query_row(
                    "SELECT status FROM para_projects WHERE id = ?1",
                    rusqlite::params![target],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("moveToProjectId lookup: {}", e))?;
            match status.as_deref() {
                None => Err(format!(
                    "moveToProjectId '{}' does not match any project",
                    target
                )),
                Some("archived") => Err(format!(
                    "moveToProjectId '{}' is itself archived — open tasks cannot move there",
                    target
                )),
                Some(_) => Ok(Some(OpenTaskAction::Move {
                    target_project_id: target.to_string(),
                })),
            }
        }
        Some(other) => Err(format!(
            "invalid openTaskAction '{}' (allowed: 'archive', 'move')",
            other
        )),
    }
}

/// JSON array shape for open tasks crossing the sidecar bridge (camelCase).
pub(crate) fn open_tasks_json(tasks: &[OpenTask]) -> Value {
    Value::Array(
        tasks
            .iter()
            .map(|t| json!({ "id": t.id, "title": t.title, "status": t.status }))
            .collect(),
    )
}

/// Pure restore UPDATE keyed on the entity's ARCHIVED `path` — flips
/// `status`→'active' and repoints `path`→`new_path`. Returns rows changed
/// (`0` = no matching row). Conn-taking so it is hermetically unit-testable
/// (mirrors `fetch_entity_snapshot`'s testability); the audit/reindex wrapper is
/// `restore_entity_db_mutation`.
fn restore_row_by_path(
    conn: &rusqlite::Connection,
    table: &str,
    source_path: &str,
    new_path: &str,
    now: &str,
) -> Result<u64, String> {
    let sql = format!(
        "UPDATE {} SET status = 'active', path = ?1, updated_at = ?2 WHERE path = ?3",
        table
    );
    conn.execute(&sql, rusqlite::params![new_path, now, source_path])
        .map(|n| n as u64)
        .map_err(|e| format!("restore {}: {}", table, e))
}

/// Restore DB mutation — the symmetric inverse of `apply_archive_db_mutation`.
/// Opens the active profile DB, flips the archived entity row back to `'active'`
/// and repoints its `path` to `new_path`, then best-effort audit + reindex.
///
/// Keyed on `path = source_path` (the entity's ARCHIVED location), NOT `id`,
/// because the Archive hub supplies the directory BASENAME as the restore `id`
/// (see `commands::archive::ArchivedItem.id`) — not the DB primary key. A 0-row
/// match is a TOLERATED no-op (returns `Ok(0)`): legacy flat orphans were never
/// archived in the DB, so their row is already `'active'` at the original path
/// and an FS-only restore is correct — forcing an error would regress
/// legacy-orphan restore (RC3).
///
/// NEVER returns `Err` after the transaction COMMITS (the after-snapshot +
/// audit are fully best-effort), so the caller's move-rollback only fires while
/// the DB is still untouched — the row flip + project-task un-archive share one
/// transaction, and a failure before commit rolls both back. Disk and DB can
/// never diverge into a moved-back dir with an already-flipped row.
///
/// Called by the UI restore (`commands::archive::handle_fs_restore`) AFTER the
/// filesystem move succeeds. Returns rows changed for the caller to log.
pub fn restore_entity_db_mutation(
    category: &str,
    source_path: &str,
    new_path: &str,
) -> Result<u64, String> {
    let table = entity_table(category)?;
    let conn = get_db()?;

    // Resolve the row id by its archived path so we can snapshot for audit.
    let id: Option<String> = conn
        .query_row(
            &format!("SELECT id FROM {} WHERE path = ?1", table),
            rusqlite::params![source_path],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("restore lookup {}: {}", table, e))?;
    let Some(id) = id else {
        eprintln!(
            "[para_invoke] restore: no {} row at archived path '{}' (legacy orphan?); FS-only restore",
            category, source_path
        );
        return Ok(0);
    };

    let before = fetch_entity_snapshot(&conn, table, &id, ARCHIVE_TRACKED_FIELDS)?;
    let now = chrono::Utc::now().to_rfc3339();

    // Row flip + task un-archive commit or roll back TOGETHER (open-tasks
    // seam, symmetric with the archive cascade) — a failure before commit
    // leaves the DB untouched, so the caller's move-rollback contract holds.
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("restore: failed to open transaction: {}", e))?;
    let rows = restore_row_by_path(&tx, table, source_path, new_path, &now)?;
    if rows == 0 {
        return Ok(0);
    }
    if category == "project" {
        unarchive_project_tasks(&tx, &id, &now)?;
    }
    tx.commit()
        .map_err(|e| format!("restore: failed to commit transaction: {}", e))?;

    // Best-effort audit — never propagated (see fn doc: no Err after UPDATE).
    if let Some(before) = before {
        if let Ok(Some(after)) = fetch_entity_snapshot(&conn, table, &id, ARCHIVE_TRACKED_FIELDS) {
            match get_memory_db() {
                Ok(memory_conn) => {
                    if let Err(err) = write_entity_change_rows(
                        &memory_conn,
                        &id,
                        category,
                        &before,
                        &after,
                        ARCHIVE_TRACKED_FIELDS,
                        "system",
                    ) {
                        eprintln!(
                            "[para_invoke] best-effort entity_changes write failed for restored {} {}: {}",
                            category, id, err
                        );
                    }
                }
                Err(err) => eprintln!(
                    "[para_invoke] best-effort entity_changes DB open failed for restored {} {}: {}",
                    category, id, err
                ),
            }
        }
    }

    enqueue_entity_reindex(new_path, category);
    Ok(rows)
}

/// Archive a PARA entity — DB-only. The caller has ALREADY moved the directory
/// and supplies its `newPath`. Kept for back-compat; the single-writer FS path
/// is `handle_archive_entity_fs`.
///
/// Required args: `type`, `id`, `newPath`
/// Optional args (open-tasks seam, projects only): `openTaskAction`
/// ('archive' | 'move'), `moveToProjectId`. Open tasks + no action →
/// `{ok:false, needsDecision:true, openTasks}` and the DB row is NOT flipped —
/// same invariant as the fs arm: no archived project keeps live tasks.
pub fn handle_archive_entity(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let entity_type = args
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or("type required")?;
    let table = entity_table(entity_type)?;

    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("id required")?;

    let new_path = args
        .get("newPath")
        .and_then(|v| v.as_str())
        .ok_or("newPath required")?;

    let conn = get_db()?;

    let action = if entity_type == "project" {
        let action = parse_open_task_action(
            &conn,
            args.get("openTaskAction").and_then(|v| v.as_str()),
            args.get("moveToProjectId").and_then(|v| v.as_str()),
        )?;
        if action.is_none() {
            let open_tasks = list_open_tasks_for_project(&conn, id)?;
            if !open_tasks.is_empty() {
                return Ok(json!({
                    "ok": false,
                    "needsDecision": true,
                    "openTasks": open_tasks_json(&open_tasks),
                }));
            }
        }
        action
    } else {
        None
    };

    apply_archive_db_mutation(&conn, entity_type, table, id, new_path, action.as_ref())?;
    Ok(json!({ "ok": true, "id": id }))
}

/// SINGLE WRITER OF RECORD for the filesystem archive of a PARA entity (RC3,
/// Option B). Computes the canonical nested destination
/// `Archive/<Category>/<YYYY-MM>/<slug>`, overwrite-guards, MOVES the directory
/// (validated within-vault rename via `para_move_directory`), then applies the
/// DB status/path mutation + audit + reindex via `apply_archive_db_mutation`.
///
/// On DB-mutation failure the move is ROLLED BACK so disk and DB never diverge
/// (this closes the agent-JS no-rollback gap). The manifest `status`/
/// `archived_at`/`archived_from` write stays with the caller (the JS writer),
/// performed BEFORE this call so the updated manifest travels with the dir.
///
/// Called by BOTH the UI (`commands::archive::archive_item`) and the sidecar
/// bridge (`handle_archive_entity_fs`).
///
/// Open-tasks seam: for PROJECTS the fate of attached tasks is decided here.
/// `open_task_action` is `'archive'` (freeze open tasks with the project),
/// `'move'` + `move_to_project_id` (re-parent open tasks to a successor), or
/// `None` — in which case, if open tasks exist, NOTHING is written and
/// `ArchiveFsOutcome::NeedsDecision` carries the list back to the caller (the
/// user owns this decision — AI-with-you). Tasks still attached after the
/// decision (done + legacy rows) always cascade `is_archived=1` in the SAME
/// transaction as the project-row flip.
pub fn archive_entity_fs_core(
    category: &str,
    id: &str,
    source_path: &str,
    open_task_action: Option<&str>,
    move_to_project_id: Option<&str>,
) -> Result<ArchiveFsOutcome, String> {
    let table = entity_table(category)?;
    let conn = get_db()?;

    // Decision gate — BEFORE any filesystem or DB write. A task created
    // between this check and the cascade below is swept into the chosen
    // action (or silently frozen when the gate passed empty) — tolerated:
    // the alternative is a cross-write lock over a filesystem move.
    let action = if category == "project" {
        let action = parse_open_task_action(&conn, open_task_action, move_to_project_id)?;
        if action.is_none() {
            let open_tasks = list_open_tasks_for_project(&conn, id)?;
            if !open_tasks.is_empty() {
                return Ok(ArchiveFsOutcome::NeedsDecision { open_tasks });
            }
        }
        action
    } else {
        None
    };

    let (dest, basename) =
        crate::commands::archive::compute_archive_destination(category, source_path)?;

    // Overwrite guard — fail clearly instead of letting `fs::rename` clobber or
    // error opaquely onto an existing archived dir of the same name + month.
    if dest.exists() {
        let ym = dest
            .parent()
            .and_then(|p| p.file_name())
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        return Err(format!(
            "archive: an entity named '{}' is already archived for {}. \
             Aborted to avoid overwriting it.",
            basename, ym
        ));
    }
    let new_path = dest.to_string_lossy().to_string();

    // Move first (creates parents, validates both paths within the vault,
    // surfaces the EXDEV cross-volume error verbatim instead of corrupting).
    crate::commands::para::para_move_directory(source_path.to_string(), new_path.clone())?;

    // Project-row flip + task cascade commit or roll back TOGETHER (the
    // transaction lives inside `apply_archive_db_mutation`) — a cascade
    // failure must not leave an archived project with live tasks (the exact
    // leak this seam closes).
    let db_result =
        apply_archive_db_mutation(&conn, category, table, id, &new_path, action.as_ref());

    if let Err(e) = db_result {
        // Roll the move back so a DB failure never leaves a moved-but-unindexed
        // directory (best-effort; the original error is what we surface).
        let _ =
            crate::commands::para::para_move_directory(new_path.clone(), source_path.to_string());
        return Err(e);
    }
    Ok(ArchiveFsOutcome::Archived { new_path })
}

/// Sidecar bridge arm — FULL filesystem archive (move + DB + reindex + audit +
/// rollback-on-failure) via `archive_entity_fs_core`. The sidecar JS writer
/// (`para/operations.mjs::archiveEntity`) calls this and no longer does its own
/// `renameSync` / destination-computation / DB update.
///
/// Required args: `type`, `id`, `sourcePath`.
/// Optional args (open-tasks seam): `openTaskAction` ('archive' | 'move'),
/// `moveToProjectId`, `precheck` (read-only gate: returns the open-task list
/// WITHOUT writing anything, so the JS writer can gate BEFORE it flips the
/// manifest that must travel with the directory).
pub fn handle_archive_entity_fs(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let entity_type = args
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or("type required")?;
    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("id required")?;

    if args
        .get("precheck")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        let open_tasks = if entity_type == "project" {
            list_open_tasks_for_project(&get_db()?, id)?
        } else {
            Vec::new()
        };
        return Ok(json!({
            "ok": true,
            "precheck": true,
            "openTasks": open_tasks_json(&open_tasks),
        }));
    }

    let source_path = args
        .get("sourcePath")
        .and_then(|v| v.as_str())
        .ok_or("sourcePath required")?;
    let open_task_action = args.get("openTaskAction").and_then(|v| v.as_str());
    let move_to_project_id = args.get("moveToProjectId").and_then(|v| v.as_str());

    match archive_entity_fs_core(
        entity_type,
        id,
        source_path,
        open_task_action,
        move_to_project_id,
    )? {
        ArchiveFsOutcome::Archived { new_path } => {
            Ok(json!({ "ok": true, "id": id, "newPath": new_path }))
        }
        ArchiveFsOutcome::NeedsDecision { open_tasks } => Ok(json!({
            "ok": false,
            "needsDecision": true,
            "openTasks": open_tasks_json(&open_tasks),
        })),
    }
}

/// Upsert a contact record.
///
/// Required args: `id`, `name`, `path`
/// Optional: `type` (person|organization), `email`, `relationship`, `details`/`metadata`
pub fn handle_upsert_contact(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("id required")?;
    let name = args
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or("name required")?;
    let path = args
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("path required")?;

    let contact_type = args
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("person");
    let email = args.get("email").and_then(|v| v.as_str());
    let relationship = args.get("relationship").and_then(|v| v.as_str());

    // Accept either "details" or "metadata" as the JSON payload
    let metadata = args
        .get("details")
        .or_else(|| args.get("metadata"))
        .map(|v| {
            if v.is_string() {
                v.as_str().unwrap().to_string()
            } else {
                serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string())
            }
        });

    let conn = get_db()?;

    // Ensure para_contacts table exists (may not exist on older DBs without migration)
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS para_contacts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'person',
            email TEXT,
            relationship TEXT,
            path TEXT NOT NULL,
            metadata TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now')),
            file_mtime INTEGER,
            synced_at TEXT
        )",
    )
    .map_err(|e| format!("ensure para_contacts table: {}", e))?;

    conn.execute(
        "INSERT OR REPLACE INTO para_contacts (id, name, type, email, relationship, path, metadata, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, \
                 COALESCE((SELECT created_at FROM para_contacts WHERE id = ?1), datetime('now')), \
                 datetime('now'))",
        rusqlite::params![
            id,
            name,
            contact_type,
            email,
            relationship,
            path,
            metadata,
        ],
    )
    .map_err(|e| format!("upsert contact: {}", e))?;

    Ok(json!({ "ok": true, "id": id }))
}

/// Link two PARA entities via a junction table.
///
/// Required args: `fromId`, `toId`
/// Optional: `relationship` (defaults to "related")
///
/// Only resource<->project and resource<->area links are supported.
/// Returns the link details including the resolved link type.
pub fn handle_link_entities(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let from_id = args
        .get("fromId")
        .and_then(|v| v.as_str())
        .ok_or("fromId required")?;
    let to_id = args
        .get("toId")
        .and_then(|v| v.as_str())
        .ok_or("toId required")?;
    let relationship = args
        .get("relationship")
        .and_then(|v| v.as_str())
        .unwrap_or("related");

    // Determine entity types from ID prefixes
    let from_type = entity_type_from_id(from_id)?;
    let to_type = entity_type_from_id(to_id)?;

    // Validate that this link combination is supported
    let link_type = validate_link_pair(from_type, to_type)?;

    let conn = get_db()?;

    // Validate both entities exist in their respective tables
    let from_table = entity_table(from_type)?;
    let to_table = entity_table(to_type)?;

    let from_exists: bool = conn
        .query_row(
            &format!("SELECT COUNT(*) > 0 FROM {} WHERE id = ?1", from_table),
            rusqlite::params![from_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("check fromId exists: {}", e))?;

    if !from_exists {
        return Err(format!(
            "Entity not found: {} (type: {})",
            from_id, from_type
        ));
    }

    let to_exists: bool = conn
        .query_row(
            &format!("SELECT COUNT(*) > 0 FROM {} WHERE id = ?1", to_table),
            rusqlite::params![to_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("check toId exists: {}", e))?;

    if !to_exists {
        return Err(format!("Entity not found: {} (type: {})", to_id, to_type));
    }

    // Ensure junction tables exist with the UNION column set and heal any
    // pre-existing divergent table by ADD COLUMN (non-destructive).
    ensure_junction_schema(&conn)?;

    // Normalize: always put resource_id first regardless of arg order
    match link_type {
        "resource_project" => {
            let (resource_id, project_id) = if from_type == "resource" {
                (from_id, to_id)
            } else {
                (to_id, from_id)
            };
            conn.execute(
                "INSERT OR REPLACE INTO para_resource_projects \
                 (resource_id, project_id, relationship, created_at) \
                 VALUES (?1, ?2, ?3, \
                         COALESCE((SELECT created_at FROM para_resource_projects \
                                   WHERE resource_id = ?1 AND project_id = ?2), \
                                  datetime('now')))",
                rusqlite::params![resource_id, project_id, relationship],
            )
            .map_err(|e| format!("insert resource_project link: {}", e))?;

            // 2g (LG-7): also mirror the junction into the unified edge store.
            // Structural convention (matches reconcile_para_edges): resource->project = 'uses',
            // strength 0.5, source 'user' (an explicit agent-invoked link is user-facing/unlinkable).
            // resource is always from_id, project is to_id. Non-fatal — junction write is primary.
            if let Err(e) = crate::commands::memory::edge_upsert_impl(
                &conn,
                resource_id,
                project_id,
                "uses",
                0.5,
                "user",
                None,
            ) {
                eprintln!(
                    "[para_invoke] link_entities edge mirror (uses) failed (non-fatal): {}",
                    e
                );
            }
        }
        "resource_area" => {
            let (resource_id, area_id) = if from_type == "resource" {
                (from_id, to_id)
            } else {
                (to_id, from_id)
            };
            conn.execute(
                "INSERT OR REPLACE INTO para_resource_areas \
                 (resource_id, area_id, relationship, created_at) \
                 VALUES (?1, ?2, ?3, \
                         COALESCE((SELECT created_at FROM para_resource_areas \
                                   WHERE resource_id = ?1 AND area_id = ?2), \
                                  datetime('now')))",
                rusqlite::params![resource_id, area_id, relationship],
            )
            .map_err(|e| format!("insert resource_area link: {}", e))?;

            // 2g (LG-7): mirror the junction into the unified edge store.
            // Structural convention (matches reconcile_para_edges): resource->area = 'references',
            // strength 0.5, source 'user'. resource is always from_id, area is to_id.
            // Non-fatal — junction write is primary.
            if let Err(e) = crate::commands::memory::edge_upsert_impl(
                &conn,
                resource_id,
                area_id,
                "references",
                0.5,
                "user",
                None,
            ) {
                eprintln!(
                    "[para_invoke] link_entities edge mirror (references) failed (non-fatal): {}",
                    e
                );
            }
        }
        _ => unreachable!("validate_link_pair only returns resource_project or resource_area"),
    }

    Ok(json!({
        "fromId": from_id,
        "toId": to_id,
        "relationship": relationship,
        "linkType": link_type,
    }))
}

/// Ensure the resource<->project / resource<->area junction tables exist with
/// the UNION column set (`source` + `last_synced_at` from migration 0013 AND the
/// `relationship` column the CLI link feature stores) and heal any pre-existing
/// divergent table by adding the missing columns. Phase-2 2a — reconciles the
/// three historical creation paths so neither the frontend (`source`) nor the
/// CLI (`relationship`) hits a "no such column" error on a shared orion.db.
///
/// NON-DESTRUCTIVE: never drops/recreates. Scope is COLUMN parity only — the
/// defensive CREATE intentionally omits the FK (a healed pre-existing table
/// can't gain one via ALTER anyway, and on a real DB migration 0013 already
/// created the FK-bearing table first, making this CREATE a no-op). FK/cascade
/// parity is Phase-2 2f.
fn ensure_junction_schema(conn: &rusqlite::Connection) -> Result<(), String> {
    // 1. Tables (fresh tables born with the full union column set).
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS para_resource_projects (
            resource_id TEXT NOT NULL,
            project_id TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'yaml',
            last_synced_at TEXT,
            relationship TEXT DEFAULT 'related',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (resource_id, project_id)
        );
        CREATE TABLE IF NOT EXISTS para_resource_areas (
            resource_id TEXT NOT NULL,
            area_id TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'yaml',
            last_synced_at TEXT,
            relationship TEXT DEFAULT 'related',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (resource_id, area_id)
        );",
    )
    .map_err(|e| format!("ensure junction tables: {}", e))?;

    // 2. Columns — heal a pre-existing divergent table BEFORE the source index
    //    is created (a `{relationship}` table has no `source` column yet).
    ensure_junction_columns(conn, "para_resource_projects")?;
    ensure_junction_columns(conn, "para_resource_areas")?;

    // 3. Indexes (now `source` is guaranteed present on both tables).
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_res_proj_resource ON para_resource_projects(resource_id);
        CREATE INDEX IF NOT EXISTS idx_res_proj_project ON para_resource_projects(project_id);
        CREATE INDEX IF NOT EXISTS idx_res_proj_source ON para_resource_projects(source);
        CREATE INDEX IF NOT EXISTS idx_res_area_resource ON para_resource_areas(resource_id);
        CREATE INDEX IF NOT EXISTS idx_res_area_area ON para_resource_areas(area_id);
        CREATE INDEX IF NOT EXISTS idx_res_area_source ON para_resource_areas(source);",
    )
    .map_err(|e| format!("ensure junction indexes: {}", e))?;
    Ok(())
}

/// Add any of {source, last_synced_at, relationship} missing from an existing
/// junction table. Each ALTER is guarded — a concurrent ALTER from another
/// process (the JS CLI / frontend share this DB) may add the column first.
fn ensure_junction_columns(conn: &rusqlite::Connection, table: &str) -> Result<(), String> {
    let mut existing: std::collections::HashSet<String> = std::collections::HashSet::new();
    {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({})", table))
            .map_err(|e| format!("pragma {}: {}", table, e))?;
        let names = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| format!("pragma rows {}: {}", table, e))?;
        for name in names.flatten() {
            existing.insert(name);
        }
    }

    for (col, ddl) in [
        ("source", "ADD COLUMN source TEXT NOT NULL DEFAULT 'yaml'"),
        ("last_synced_at", "ADD COLUMN last_synced_at TEXT"),
        (
            "relationship",
            "ADD COLUMN relationship TEXT DEFAULT 'related'",
        ),
    ] {
        if existing.contains(col) {
            continue;
        }
        // Guarded: ignore "duplicate column" from a concurrent ALTER.
        let _ = conn.execute(&format!("ALTER TABLE {} {}", table, ddl), []);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Inbox handlers
// ---------------------------------------------------------------------------

/// Insert an inbox item into para_inbox_items.
///
/// Required args: `id`, `itemType` (task/note/idea/reference/capture), `path`
/// Optional: `source`, `priorityScore`, `metadata`
pub fn handle_add_inbox_item(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("id required")?;
    let item_type = args
        .get("itemType")
        .and_then(|v| v.as_str())
        .ok_or("itemType required")?;
    let path = args
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("path required")?;
    let source = args.get("source").and_then(|v| v.as_str());
    let priority_score = args.get("priorityScore").and_then(|v| v.as_i64());
    let metadata = extract_metadata(args);
    let now = chrono::Utc::now().to_rfc3339();

    let conn = get_db()?;

    conn.execute(
        "INSERT OR REPLACE INTO para_inbox_items \
         (id, type, source, priority_score, processed, path, metadata, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, \
                 COALESCE((SELECT created_at FROM para_inbox_items WHERE id = ?1), ?7), \
                 ?7)",
        rusqlite::params![id, item_type, source, priority_score, path, metadata, now],
    )
    .map_err(|e| format!("insert inbox item: {}", e))?;

    Ok(json!({ "ok": true, "id": id }))
}

/// List inbox items with optional filters.
///
/// Optional args: `processed` (bool), `itemType` (filter), `limit` (default 20, max 100)
pub fn handle_list_inbox(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let processed = args.get("processed").and_then(|v| v.as_bool());
    let item_type = args.get("itemType").and_then(|v| v.as_str());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .min(100) as i64;

    let conn = get_db()?;

    let mut sql = String::from(
        "SELECT id, type, source, priority_score, processed, path, metadata, created_at, updated_at \
         FROM para_inbox_items "
    );
    let mut conditions: Vec<String> = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(p) = processed {
        conditions.push("processed = ?".to_string());
        params.push(Box::new(if p { 1i64 } else { 0i64 }));
    }
    if let Some(t) = item_type {
        conditions.push("type = ?".to_string());
        params.push(Box::new(t.to_string()));
    }

    if !conditions.is_empty() {
        sql.push_str("WHERE ");
        sql.push_str(&conditions.join(" AND "));
        sql.push(' ');
    }

    sql.push_str("ORDER BY created_at DESC LIMIT ?");
    params.push(Box::new(limit));

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("prepare: {}", e))?;

    let rows = stmt
        .query_map(param_refs.as_slice(), |row| {
            Ok(json!({
                "id":            row.get::<_, Option<String>>(0)?,
                "type":          row.get::<_, Option<String>>(1)?,
                "source":        row.get::<_, Option<String>>(2)?,
                "priorityScore": row.get::<_, Option<i64>>(3)?,
                "processed":     row.get::<_, Option<i64>>(4)? == Some(1),
                "path":          row.get::<_, Option<String>>(5)?,
                "metadata":      row.get::<_, Option<String>>(6)?,
                "createdAt":     row.get::<_, Option<String>>(7)?,
                "updatedAt":     row.get::<_, Option<String>>(8)?,
            }))
        })
        .map_err(|e| format!("query: {}", e))?;

    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(|e| format!("row: {}", e))?);
    }

    Ok(json!({
        "items": items,
        "count": items.len(),
    }))
}

/// Mark an inbox item as processed.
/// Returns the item's path so the caller can move the file without re-querying.
///
/// Required args: `itemId`
/// Optional: `targetEntitySlug` (if filed into a project/area/resource)
pub fn handle_process_inbox_item(args: &serde_json::Value) -> Result<serde_json::Value, String> {
    let item_id = args
        .get("itemId")
        .and_then(|v| v.as_str())
        .ok_or("itemId required")?;
    let target_slug = args.get("targetEntitySlug").and_then(|v| v.as_str());

    let conn = get_db()?;
    let before = fetch_entity_snapshot(&conn, "para_inbox_items", item_id, INBOX_TRACKED_FIELDS)?
        .ok_or_else(|| format!("No inbox item found with id: {}", item_id))?;

    // Fetch the item's path BEFORE marking processed (single round-trip)
    let item_path: Option<String> = conn
        .query_row(
            "SELECT path FROM para_inbox_items WHERE id = ?1",
            rusqlite::params![item_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("query inbox item: {}", e))?
        .flatten();

    let rows_changed = conn
        .execute(
            "UPDATE para_inbox_items SET processed = 1, updated_at = datetime('now') WHERE id = ?1",
            rusqlite::params![item_id],
        )
        .map_err(|e| format!("process inbox item: {}", e))?;

    if rows_changed == 0 {
        return Err(format!("No inbox item found with id: {}", item_id));
    }

    if let Some(after) =
        fetch_entity_snapshot(&conn, "para_inbox_items", item_id, INBOX_TRACKED_FIELDS)?
    {
        match get_memory_db() {
            Ok(memory_conn) => {
                if let Err(err) = write_entity_change_rows(
                    &memory_conn,
                    item_id,
                    "inbox",
                    &before,
                    &after,
                    INBOX_TRACKED_FIELDS,
                    "system",
                ) {
                    eprintln!(
                        "[para_invoke] best-effort entity_changes write failed for inbox {}: {}",
                        item_id, err
                    );
                }
            }
            Err(err) => eprintln!(
                "[para_invoke] best-effort entity_changes DB open failed for inbox {}: {}",
                item_id, err
            ),
        }
    }

    let mut result = json!({ "ok": true, "id": item_id });
    if let Some(ref p) = item_path {
        result
            .as_object_mut()
            .unwrap()
            .insert("path".into(), json!(p));
    }
    if let Some(slug) = target_slug {
        result
            .as_object_mut()
            .unwrap()
            .insert("filedTo".into(), json!(slug));
    }

    Ok(result)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    // ── open-tasks archive seam (project archive → task cascade) ────────

    /// Minimal para_projects + para_tasks fixture for the task-cascade helpers.
    fn task_seam_conn() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE para_projects (id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active');
             CREATE TABLE para_tasks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                project_id TEXT,
                is_archived INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
             );",
        )
        .unwrap();
        conn
    }

    fn insert_task(
        conn: &rusqlite::Connection,
        id: &str,
        status: &str,
        project_id: &str,
        is_archived: i64,
    ) {
        conn.execute(
            "INSERT INTO para_tasks (id, title, status, project_id, is_archived, updated_at)
             VALUES (?1, ?1, ?2, ?3, ?4, 't0')",
            rusqlite::params![id, status, project_id, is_archived],
        )
        .unwrap();
    }

    fn task_state(conn: &rusqlite::Connection, id: &str) -> (String, i64) {
        conn.query_row(
            "SELECT project_id, is_archived FROM para_tasks WHERE id = ?1",
            rusqlite::params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    }

    #[test]
    fn open_task_gate_lists_open_and_maps_legacy_statuses() {
        let conn = task_seam_conn();
        insert_task(&conn, "t_todo", "todo", "proj_a", 0);
        insert_task(&conn, "t_exec", "executing", "proj_a", 0); // legacy → in_progress
        insert_task(&conn, "t_done", "done", "proj_a", 0);
        insert_task(&conn, "t_completed", "completed", "proj_a", 0); // legacy → done
        insert_task(&conn, "t_archived", "todo", "proj_a", 1); // already archived
        insert_task(&conn, "t_other", "todo", "proj_b", 0); // other project

        let open = list_open_tasks_for_project(&conn, "proj_a").unwrap();
        let mut ids: Vec<&str> = open.iter().map(|t| t.id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, vec!["t_exec", "t_todo"]);
    }

    #[test]
    fn cascade_archives_every_attached_task() {
        let conn = task_seam_conn();
        insert_task(&conn, "t_open", "in_progress", "proj_a", 0);
        insert_task(&conn, "t_done", "done", "proj_a", 0);
        insert_task(&conn, "t_other", "todo", "proj_b", 0);

        let changed = cascade_archive_project_tasks(&conn, "proj_a", "t1").unwrap();
        assert_eq!(changed, 2);
        assert_eq!(task_state(&conn, "t_open").1, 1);
        assert_eq!(task_state(&conn, "t_done").1, 1);
        // Another project's tasks are untouched.
        assert_eq!(task_state(&conn, "t_other").1, 0);
    }

    #[test]
    fn reparent_moves_only_open_tasks() {
        let conn = task_seam_conn();
        insert_task(&conn, "t_open", "todo", "proj_a", 0);
        insert_task(&conn, "t_blocked", "paused", "proj_a", 0); // legacy → blocked (open)
        insert_task(&conn, "t_done", "done", "proj_a", 0);

        let moved = reparent_open_project_tasks(&conn, "proj_a", "proj_b", "t1").unwrap();
        assert_eq!(moved, 2);
        assert_eq!(task_state(&conn, "t_open").0, "proj_b");
        assert_eq!(task_state(&conn, "t_blocked").0, "proj_b");
        // Done tasks stay — they are the archived project's record.
        assert_eq!(task_state(&conn, "t_done").0, "proj_a");
    }

    #[test]
    fn move_then_cascade_leaves_no_live_tasks_behind() {
        // The 'move' action sequence used by the archive writers: re-parent open
        // tasks to the successor, then cascade what remains.
        let conn = task_seam_conn();
        insert_task(&conn, "t_open", "todo", "proj_a", 0);
        insert_task(&conn, "t_done", "done", "proj_a", 0);

        reparent_open_project_tasks(&conn, "proj_a", "proj_b", "t1").unwrap();
        cascade_archive_project_tasks(&conn, "proj_a", "t1").unwrap();

        // Open work continues live under the successor…
        assert_eq!(task_state(&conn, "t_open"), ("proj_b".to_string(), 0));
        // …and the archived project keeps no live tasks.
        let live: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM para_tasks WHERE project_id = 'proj_a' AND is_archived = 0",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(live, 0);
    }

    #[test]
    fn unarchive_restores_project_tasks() {
        let conn = task_seam_conn();
        insert_task(&conn, "t_frozen", "todo", "proj_a", 1);
        insert_task(&conn, "t_done", "done", "proj_a", 1);
        insert_task(&conn, "t_other", "todo", "proj_b", 1);

        let restored = unarchive_project_tasks(&conn, "proj_a", "t2").unwrap();
        assert_eq!(restored, 2);
        assert_eq!(task_state(&conn, "t_frozen").1, 0);
        assert_eq!(task_state(&conn, "t_done").1, 0);
        assert_eq!(task_state(&conn, "t_other").1, 1);
    }

    #[test]
    fn parse_action_none_and_archive() {
        let conn = task_seam_conn();
        assert!(matches!(
            parse_open_task_action(&conn, None, None).unwrap(),
            None
        ));
        assert!(matches!(
            parse_open_task_action(&conn, Some("archive"), None).unwrap(),
            Some(OpenTaskAction::Archive)
        ));
    }

    #[test]
    fn parse_action_move_requires_valid_live_target() {
        let conn = task_seam_conn();
        conn.execute_batch(
            "INSERT INTO para_projects (id, status) VALUES ('proj_live', 'active');
             INSERT INTO para_projects (id, status) VALUES ('proj_dead', 'archived');",
        )
        .unwrap();

        // No target at all.
        assert!(parse_open_task_action(&conn, Some("move"), None).is_err());
        // Unknown target.
        assert!(parse_open_task_action(&conn, Some("move"), Some("proj_missing")).is_err());
        // Archived target — would recreate the leak this seam closes.
        assert!(parse_open_task_action(&conn, Some("move"), Some("proj_dead")).is_err());
        // Live target is accepted.
        assert!(matches!(
            parse_open_task_action(&conn, Some("move"), Some("proj_live")).unwrap(),
            Some(OpenTaskAction::Move { target_project_id }) if target_project_id == "proj_live"
        ));
        // Unknown verb.
        assert!(parse_open_task_action(&conn, Some("delete"), None).is_err());
    }

    // ── restore_row_by_path (RC3 Step 3 — symmetric restore) ────────────

    #[test]
    fn restore_row_by_path_flips_status_and_repoints_path() {
        // A cleanly-archived row (status='archived', path=archived dir) restores
        // to status='active' at the new path — the inverse of the Step-2 archive.
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE para_projects (id TEXT PRIMARY KEY, name TEXT, status TEXT, path TEXT, updated_at TEXT);
             INSERT INTO para_projects (id, name, status, path, updated_at)
             VALUES ('proj_1', 'Demo', 'archived', '/v/Archive/Projects/2026-06/demo', 't0');",
        )
        .unwrap();

        let rows = restore_row_by_path(
            &conn,
            "para_projects",
            "/v/Archive/Projects/2026-06/demo",
            "/v/Projects/demo",
            "t1",
        )
        .unwrap();
        assert_eq!(rows, 1);

        let (status, path, updated): (String, String, String) = conn
            .query_row(
                "SELECT status, path, updated_at FROM para_projects WHERE id = 'proj_1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(status, "active");
        assert_eq!(path, "/v/Projects/demo");
        assert_eq!(updated, "t1");
    }

    #[test]
    fn restore_row_by_path_tolerates_missing_row() {
        // Legacy flat orphan: no DB row keyed at the archived path → 0 rows
        // changed, no error (the FS-only restore is correct for it).
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE para_areas (id TEXT PRIMARY KEY, name TEXT, status TEXT, path TEXT, updated_at TEXT);",
        )
        .unwrap();

        let rows = restore_row_by_path(
            &conn,
            "para_areas",
            "/v/Archive/some-orphan",
            "/v/Areas/some-orphan",
            "t1",
        )
        .unwrap();
        assert_eq!(rows, 0);
    }

    // ── bundle_dir_for_reindex (VAL-002) ────────────────────────────────

    #[test]
    fn bundle_dir_strips_meta_yaml_suffix() {
        // LEGACY para_*.path may store the _meta.yaml FILE (current rows store the
        // bundle DIR since mig 0054); reindex must target the dir either way.
        assert_eq!(
            bundle_dir_for_reindex("/home/u/Orion/Projects/launch/_meta.yaml"),
            "/home/u/Orion/Projects/launch"
        );
    }

    #[test]
    fn bundle_dir_strips_index_md_suffix() {
        // New OKF manifests store the bundle metadata in index.md; reindex must
        // target the bundle dir so nested resource/project body files are reached.
        assert_eq!(
            bundle_dir_for_reindex("/home/u/Orion/Projects/launch/index.md"),
            "/home/u/Orion/Projects/launch"
        );
    }

    #[test]
    fn bundle_dir_passthrough_when_not_meta() {
        // A task's entity dir (no _meta.yaml suffix) passes through unchanged.
        assert_eq!(
            bundle_dir_for_reindex("/home/u/Orion/Projects/launch"),
            "/home/u/Orion/Projects/launch"
        );
        // A non-_meta file also passes through (not a bundle root).
        assert_eq!(
            bundle_dir_for_reindex("/home/u/Orion/Resources/x/notes.md"),
            "/home/u/Orion/Resources/x/notes.md"
        );
    }

    // ── validate_entity_id ──────────────────────────────────────────────

    #[test]
    fn valid_project_id() {
        assert!(validate_entity_id("proj_abc123", "project").is_ok());
    }

    #[test]
    fn valid_area_id() {
        assert!(validate_entity_id("area_health", "area").is_ok());
    }

    #[test]
    fn valid_resource_id() {
        assert!(validate_entity_id("res_notes", "resource").is_ok());
    }

    #[test]
    fn invalid_project_id_wrong_prefix() {
        let result = validate_entity_id("area_xyz", "project");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Expected prefix 'proj_'"));
    }

    #[test]
    fn invalid_area_id_wrong_prefix() {
        let result = validate_entity_id("proj_xyz", "area");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Expected prefix 'area_'"));
    }

    #[test]
    fn invalid_resource_id_wrong_prefix() {
        let result = validate_entity_id("proj_xyz", "resource");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Expected prefix 'res_'"));
    }

    #[test]
    fn invalid_id_no_prefix() {
        let result = validate_entity_id("random_id", "project");
        assert!(result.is_err());
    }

    #[test]
    fn invalid_entity_type_for_id() {
        let result = validate_entity_id("proj_abc", "unknown");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Unknown entity type"));
    }

    // ── validate_date ───────────────────────────────────────────────────

    #[test]
    fn valid_date() {
        assert!(validate_date("2026-03-12").is_ok());
    }

    #[test]
    fn valid_date_leap_year() {
        assert!(validate_date("2024-02-29").is_ok());
    }

    #[test]
    fn invalid_date_wrong_format() {
        let result = validate_date("03/12/2026");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Expected YYYY-MM-DD"));
    }

    #[test]
    fn invalid_date_not_a_date() {
        let result = validate_date("2026-13-45");
        assert!(result.is_err());
    }

    #[test]
    fn invalid_date_non_leap_year() {
        let result = validate_date("2025-02-29");
        assert!(result.is_err());
    }

    #[test]
    fn invalid_date_empty() {
        let result = validate_date("");
        assert!(result.is_err());
    }

    #[test]
    fn invalid_date_text() {
        let result = validate_date("tomorrow");
        assert!(result.is_err());
    }

    // ── validate_progress ───────────────────────────────────────────────

    #[test]
    fn valid_progress_zero() {
        assert!(validate_progress(0).is_ok());
    }

    #[test]
    fn valid_progress_hundred() {
        assert!(validate_progress(100).is_ok());
    }

    #[test]
    fn valid_progress_mid() {
        assert!(validate_progress(50).is_ok());
    }

    #[test]
    fn invalid_progress_negative() {
        let result = validate_progress(-1);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Progress must be 0-100"));
    }

    #[test]
    fn invalid_progress_over_hundred() {
        let result = validate_progress(101);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Progress must be 0-100"));
    }

    #[test]
    fn invalid_progress_large() {
        let result = validate_progress(999);
        assert!(result.is_err());
    }

    // ── extract_slug_from_path ──────────────────────────────────────────

    #[test]
    fn slug_from_normal_path() {
        assert_eq!(
            extract_slug_from_path("/home/user/Orion/vaults/uid/Projects/my-project"),
            Some("my-project")
        );
    }

    #[test]
    fn slug_from_trailing_slash() {
        // Trailing slash should still extract the slug
        assert_eq!(
            extract_slug_from_path("/home/user/Orion/Projects/my-project/"),
            Some("my-project")
        );
    }

    #[test]
    fn slug_from_root() {
        assert_eq!(extract_slug_from_path("/"), None);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn slug_from_windows_path() {
        // On Windows, std::path::Path correctly handles backslash separators
        assert_eq!(
            extract_slug_from_path(r"C:\Users\user\Orion\Projects\my-project"),
            Some("my-project")
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn slug_from_windows_trailing_backslash() {
        assert_eq!(
            extract_slug_from_path(r"C:\Users\user\Orion\Projects\my-project\"),
            Some("my-project")
        );
    }

    #[test]
    fn slug_from_mixed_separators() {
        // Forward slashes work on all platforms
        assert_eq!(
            extract_slug_from_path("C:/Users/user/Orion/Projects/my-project"),
            Some("my-project")
        );
    }

    // ── validate_slug_unique (filesystem-dependent) ─────────────────────

    #[test]
    fn slug_unique_nonexistent_dir() {
        // A random slug that definitely doesn't exist
        let result = validate_slug_unique("project", "nonexistent-slug-test-98765");
        assert!(result.is_ok());
    }

    #[test]
    fn slug_unique_invalid_type() {
        let result = validate_slug_unique("bogus", "some-slug");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Unknown entity type"));
    }

    // ── entity_table ────────────────────────────────────────────────────

    #[test]
    fn entity_table_project() {
        assert_eq!(entity_table("project").unwrap(), "para_projects");
    }

    #[test]
    fn entity_table_area() {
        assert_eq!(entity_table("area").unwrap(), "para_areas");
    }

    #[test]
    fn entity_table_resource() {
        assert_eq!(entity_table("resource").unwrap(), "para_resources");
    }

    #[test]
    fn entity_table_invalid() {
        assert!(entity_table("bogus").is_err());
    }

    // ── entity_type_from_id ─────────────────────────────────────────────

    #[test]
    fn type_from_project_id() {
        assert_eq!(entity_type_from_id("proj_abc123").unwrap(), "project");
    }

    #[test]
    fn type_from_area_id() {
        assert_eq!(entity_type_from_id("area_health").unwrap(), "area");
    }

    #[test]
    fn type_from_resource_id() {
        assert_eq!(entity_type_from_id("res_notes").unwrap(), "resource");
    }

    #[test]
    fn type_from_unknown_prefix() {
        let result = entity_type_from_id("xyz_123");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Cannot determine entity type"));
    }

    #[test]
    fn type_from_empty_id() {
        assert!(entity_type_from_id("").is_err());
    }

    // ── validate_link_types ─────────────────────────────────────────────

    #[test]
    fn link_resource_to_project_allowed() {
        // resource -> project should be valid
        assert!(validate_link_pair("resource", "project").is_ok());
    }

    #[test]
    fn link_project_to_resource_allowed() {
        // project -> resource should also be valid (order doesn't matter)
        assert!(validate_link_pair("project", "resource").is_ok());
    }

    #[test]
    fn link_resource_to_area_allowed() {
        assert!(validate_link_pair("resource", "area").is_ok());
    }

    #[test]
    fn link_area_to_resource_allowed() {
        assert!(validate_link_pair("area", "resource").is_ok());
    }

    #[test]
    fn link_project_to_project_rejected() {
        let result = validate_link_pair("project", "project");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("No junction table"));
    }

    #[test]
    fn link_area_to_area_rejected() {
        let result = validate_link_pair("area", "area");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("No junction table"));
    }

    #[test]
    fn link_project_to_area_rejected() {
        let result = validate_link_pair("project", "area");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("No junction table"));
    }

    #[test]
    fn link_area_to_project_rejected() {
        let result = validate_link_pair("area", "project");
        assert!(result.is_err());
    }

    // ── handle_link_entities (missing args) ─────────────────────────────

    #[test]
    fn link_entities_missing_from_id() {
        let args = json!({ "toId": "proj_abc" });
        let result = handle_link_entities(&args);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("fromId required"));
    }

    #[test]
    fn link_entities_missing_to_id() {
        let args = json!({ "fromId": "res_abc" });
        let result = handle_link_entities(&args);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("toId required"));
    }

    #[test]
    fn link_entities_unknown_from_prefix() {
        let args = json!({ "fromId": "xyz_1", "toId": "proj_abc" });
        let result = handle_link_entities(&args);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Cannot determine entity type"));
    }

    #[test]
    fn link_entities_unsupported_pair() {
        let args = json!({ "fromId": "proj_abc", "toId": "area_xyz" });
        let result = handle_link_entities(&args);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("No junction table"));
    }

    // ── 2g (LG-7) structural-edge dual-write contract ───────────────────
    // handle_link_entities itself needs a fully-populated vault DB (entity
    // existence checks + junction tables) to run, which the unit-test harness
    // doesn't provide. Instead we lock the structural-edge contract the
    // dual-write depends on: a resource->project link mirrors as a
    // ('uses', 0.5, 'user') edge in memory_edges with the resource as from_id.
    #[test]
    fn link_dual_write_mirrors_resource_project_as_uses_edge() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE memory_edges (
                from_id TEXT NOT NULL,
                to_id TEXT NOT NULL,
                edge_type TEXT NOT NULL,
                strength REAL NOT NULL,
                source TEXT NOT NULL,
                conversation_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (from_id, to_id, edge_type)
            );",
        )
        .unwrap();

        // Mirror what handle_link_entities now does for a resource<->project link.
        crate::commands::memory::edge_upsert_impl(
            &conn,
            "res_notes",
            "proj_launch",
            "uses",
            0.5,
            "user",
            None,
        )
        .unwrap();

        let (edge_type, strength, source): (String, f64, String) = conn
            .query_row(
                "SELECT edge_type, strength, source FROM memory_edges \
                 WHERE from_id = 'res_notes' AND to_id = 'proj_launch'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();

        assert_eq!(edge_type, "uses");
        assert_eq!(strength, 0.5);
        assert_eq!(source, "user");
    }

    #[test]
    fn change_type_for_field_prefers_archive_before_status_transition() {
        assert_eq!(
            change_type_for_field("status", Some("active"), Some("archived")),
            "archive"
        );
    }

    #[test]
    fn change_type_for_field_uses_status_transition_for_non_archive_status() {
        assert_eq!(
            change_type_for_field("status", Some("active"), Some("paused")),
            "status_transition"
        );
    }

    #[test]
    fn change_type_for_field_marks_name_like_fields_as_renamed() {
        assert_eq!(
            change_type_for_field("name", Some("old"), Some("new")),
            "renamed"
        );
        assert_eq!(
            change_type_for_field("title", Some("old"), Some("new")),
            "renamed"
        );
    }

    #[test]
    fn serialize_change_value_keeps_strings_raw_and_structured_values_json_encoded() {
        assert_eq!(
            serialize_change_value(&Value::String("hello".to_string())).as_deref(),
            Some("hello")
        );
        assert_eq!(
            serialize_change_value(&json!(["a", "b"])).as_deref(),
            Some("[\"a\",\"b\"]")
        );
        assert_eq!(serialize_change_value(&Value::Null), None);
    }
}
