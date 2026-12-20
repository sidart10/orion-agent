//! Durable, operation-bound PATH grants (#587 Phase C2, D2).
//!
//! A path grant is NOT a tool rule. It allows exactly one canonical resource
//! (a file, or a directory with explicit recursion) for exactly one operation
//! capability (`read` | `write` | `delete` — none implies another) in one
//! scope (`project` | `global`). It is minted only from a permission prompt
//! whose pending record owns the resource identity: the renderer selects a
//! TARGET (`file` = the exact resolved path, `directory` = its parent) and a
//! scope; it never supplies a path.
//!
//! Grants ride in the per-query authority (`RunPolicyAuthority.path_grants`)
//! and are folded into the rule generation, so a committed grant changes the
//! policy identity and evicts any cached Pi session on the next turn.
//!
//! Staging mirrors `access_policy.rs`: rows are `pending` until the exact
//! prompt invocation is prepared and committed, and a request-bound rollback
//! can never delete a newer row a later edit produced.

use crate::sidecar::events::ResourceObligation;
use crate::sidecar::types::PathGrantSnapshot;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const PATH_GRANT_REVISION: u32 = 1;
pub const GLOBAL_PROJECT_PATH: &str = "__global__";

pub const CAPABILITIES: [&str; 3] = ["read", "write", "delete"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PathGrantRecord {
    pub id: i64,
    pub resource_path: String,
    pub capability: String,
    pub kind: String,
    pub recursive: bool,
    pub scope_kind: String,
    pub project_path: String,
    pub state: String,
    pub request_id: Option<String>,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathGrantPage {
    pub items: Vec<PathGrantRecord>,
    pub total: u32,
    pub limit: u32,
    pub offset: u32,
}

/// One resource the user chose to grant, derived from a pending obligation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrantTarget {
    pub resource_path: String,
    pub capability: String,
    pub kind: String,
    pub recursive: bool,
}

/// Idempotent. Rust creates the table defensively (migration 0065 creates
/// the same DDL) because `send_message` reads grants on every query.
pub fn ensure_table(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS path_access_grants (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            resource_path TEXT NOT NULL CHECK (length(resource_path) > 0),
            capability TEXT NOT NULL CHECK (capability IN ('read', 'write', 'delete')),
            kind TEXT NOT NULL CHECK (kind IN ('file', 'directory')),
            recursive INTEGER NOT NULL DEFAULT 0 CHECK (recursive IN (0, 1)),
            scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'global')),
            project_path TEXT NOT NULL,
            decision TEXT NOT NULL DEFAULT 'allow' CHECK (decision IN ('allow')),
            state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('pending', 'active', 'disabled')),
            revision INTEGER NOT NULL DEFAULT 1,
            request_id TEXT,
            source TEXT NOT NULL DEFAULT 'prompt' CHECK (source IN ('prompt', 'settings')),
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(resource_path, capability, project_path),
            CHECK (
                (scope_kind = 'global' AND project_path = '__global__') OR
                (scope_kind = 'project' AND project_path <> '__global__')
            )
        );
        CREATE INDEX IF NOT EXISTS idx_path_grants_lookup
            ON path_access_grants(project_path, state, capability);
        CREATE INDEX IF NOT EXISTS idx_path_grants_request
            ON path_access_grants(request_id);
        "#,
    )
}

fn validate_capability(capability: &str) -> Result<(), String> {
    if CAPABILITIES.contains(&capability) {
        Ok(())
    } else {
        Err(format!("Unknown path capability: {capability}"))
    }
}

fn validate_kind(kind: &str) -> Result<(), String> {
    match kind {
        "file" | "directory" => Ok(()),
        other => Err(format!("Unknown path grant kind: {other}")),
    }
}

/// Folders a grant may never name as its root: the home directory, its ancestors and
/// any filesystem root. Built-in roots never include the home dir (B9), and a
/// single "Always allow this folder" click must not either.
pub fn is_forbidden_grant_root(directory: &Path) -> bool {
    if directory.parent().is_none() {
        return true;
    }
    match dirs::home_dir() {
        Some(home) => {
            let canonical_home = std::fs::canonicalize(&home).unwrap_or(home);
            canonical_home.starts_with(directory)
        }
        None => false,
    }
}

/// Derive the exact grant target for one pending obligation. The pending
/// record — never renderer text and never the filesystem at click time —
/// owns the resolved path, its observed `kind`, and the targets the runtime
/// OFFERED; the renderer only picks one of those targets.
pub fn derive_grant_target(
    obligation: &ResourceObligation,
    target_kind: &str,
) -> Result<GrantTarget, String> {
    validate_capability(&obligation.capability)?;
    let resolved = Path::new(&obligation.resolved_path);
    if !resolved.is_absolute() {
        return Err("Pending obligation path is not absolute".to_string());
    }
    if !obligation.targets.iter().any(|t| t == target_kind) {
        return Err(match target_kind {
            "file" | "directory" => {
                "The runtime did not offer that grant target for this resource".to_string()
            }
            other => format!("Unknown path grant target: {other}"),
        });
    }
    let is_directory = obligation.kind.as_deref() == Some("directory");
    let target = match (target_kind, is_directory) {
        ("file", false) => GrantTarget {
            resource_path: obligation.resolved_path.clone(),
            capability: obligation.capability.clone(),
            kind: "file".to_string(),
            recursive: false,
        },
        ("directory", true) => GrantTarget {
            resource_path: obligation.resolved_path.clone(),
            capability: obligation.capability.clone(),
            kind: "directory".to_string(),
            recursive: true,
        },
        ("directory", false) => {
            let parent = resolved
                .parent()
                .map(Path::to_path_buf)
                .ok_or_else(|| "Pending obligation path has no parent directory".to_string())?;
            GrantTarget {
                resource_path: parent.to_string_lossy().to_string(),
                capability: obligation.capability.clone(),
                kind: "directory".to_string(),
                recursive: true,
            }
        }
        // A directory is only ever granted as itself.
        ("file", true) => {
            return Err("A folder can only be granted as a folder".to_string());
        }
        (other, _) => return Err(format!("Unknown path grant target: {other}")),
    };
    if target.kind == "directory" && is_forbidden_grant_root(Path::new(&target.resource_path)) {
        return Err("That folder is too broad to grant; allow this file instead".to_string());
    }
    Ok(target)
}

/// What `stage_pending_grants` did for each target, so activation can finish
/// exactly that work and rollback can undo exactly that work.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StagedGrants {
    /// Rows this request inserted or restaged as `pending`.
    pub pending_ids: Vec<i64>,
    /// Already-active rows whose shape the selected target WIDENS
    /// (file → recursive directory); applied at activation, never at staging.
    pub widen: Vec<(i64, String, bool)>,
}

impl StagedGrants {
    pub fn is_empty(&self) -> bool {
        self.pending_ids.is_empty() && self.widen.is_empty()
    }
}

fn widens(existing_kind: &str, existing_recursive: bool, target: &GrantTarget) -> bool {
    let existing_rank = if existing_kind == "directory" && existing_recursive { 2 } else if existing_kind == "directory" { 1 } else { 0 };
    let target_rank = if target.kind == "directory" && target.recursive { 2 } else if target.kind == "directory" { 1 } else { 0 };
    target_rank > existing_rank
}

fn row_to_record(row: &rusqlite::Row<'_>) -> Result<PathGrantRecord, rusqlite::Error> {
    Ok(PathGrantRecord {
        id: row.get(0)?,
        resource_path: row.get(1)?,
        capability: row.get(2)?,
        kind: row.get(3)?,
        recursive: row.get::<_, i64>(4)? == 1,
        scope_kind: row.get(5)?,
        project_path: row.get(6)?,
        state: row.get(7)?,
        request_id: row.get(8)?,
        source: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

const RECORD_COLUMNS: &str = "id, resource_path, capability, kind, recursive, scope_kind, project_path, state, request_id, source, created_at, updated_at";

/// The query-time snapshot: active grants for this project plus global ones,
/// project rows first, then deterministic by path + capability. The order is
/// part of the generation digest.
pub fn load_active_grants(
    conn: &Connection,
    project_path: Option<&str>,
) -> Result<Vec<PathGrantSnapshot>, String> {
    let exact = project_path.unwrap_or("__no_project__");
    let mut statement = conn
        .prepare(
            "SELECT resource_path, capability, kind, recursive, scope_kind, project_path
             FROM path_access_grants
             WHERE state = 'active' AND (project_path = ?1 OR project_path = '__global__')
             ORDER BY CASE WHEN project_path = ?1 THEN 0 ELSE 1 END, resource_path, capability",
        )
        .map_err(|error| format!("Failed to prepare path-grant snapshot: {error}"))?;
    let rows = statement
        .query_map(params![exact], |row| {
            Ok(PathGrantSnapshot {
                resource_path: row.get(0)?,
                capability: row.get(1)?,
                kind: row.get(2)?,
                recursive: row.get::<_, i64>(3)? == 1,
                scope_kind: row.get(4)?,
                project_path: row.get(5)?,
            })
        })
        .map_err(|error| format!("Failed to load path grants: {error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read path grants: {error}"))
}

fn canonical_scope(scope_kind: &str, project_path: &str) -> Result<(String, String), String> {
    match scope_kind {
        "global" => Ok(("global".to_string(), GLOBAL_PROJECT_PATH.to_string())),
        "project" => {
            let path = Path::new(project_path);
            if !path.is_absolute() {
                return Err("Project scope requires an absolute project path".to_string());
            }
            let canonical = std::fs::canonicalize(path)
                .map_err(|error| format!("Project path is not accessible: {error}"))?;
            if !canonical.is_dir() {
                return Err("Project path must be a directory".to_string());
            }
            Ok(("project".to_string(), canonical.to_string_lossy().to_string()))
        }
        other => Err(format!("Unknown grant scope: {other}")),
    }
}

/// Stage one pending grant per target for the exact prompt invocation.
/// Pending rows are invisible to query-time snapshots.
///
/// - an identical ACTIVE grant is idempotent (nothing to do);
/// - an active grant the target WIDENS (file → recursive folder) is recorded
///   for activation — the widening lands only once the exact prompt is
///   prepared, and never through rollback;
/// - a `pending` row owned by ANOTHER in-flight request is refused (the
///   tool-rule contract), never stolen;
/// - a disabled row is revived as pending.
pub fn stage_pending_grants(
    conn: &mut Connection,
    targets: &[GrantTarget],
    scope_kind: &str,
    project_path: &str,
    request_id: &str,
) -> Result<StagedGrants, String> {
    if request_id.trim().is_empty() {
        return Err("Path grants require the originating permission request".to_string());
    }
    if targets.is_empty() {
        return Err("No resource to grant".to_string());
    }
    let (scope_kind, project_path) = canonical_scope(scope_kind, project_path)?;
    let tx = conn
        .transaction()
        .map_err(|error| format!("Failed to start path-grant transaction: {error}"))?;
    let mut staged = StagedGrants { pending_ids: Vec::new(), widen: Vec::new() };
    for target in targets {
        validate_capability(&target.capability)?;
        validate_kind(&target.kind)?;
        if !Path::new(&target.resource_path).is_absolute() {
            return Err("Grant resource path must be absolute".to_string());
        }
        if target.kind == "directory" && is_forbidden_grant_root(Path::new(&target.resource_path)) {
            return Err("That folder is too broad to grant".to_string());
        }
        let existing: Option<(i64, String, String, bool, Option<String>)> = tx
            .query_row(
                "SELECT id, state, kind, recursive, request_id FROM path_access_grants
                 WHERE resource_path = ?1 AND capability = ?2 AND project_path = ?3",
                params![target.resource_path, target.capability, project_path],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get::<_, i64>(3)? == 1,
                        row.get(4)?,
                    ))
                },
            )
            .ok();
        match existing {
            Some((id, state, kind, recursive, _)) if state == "active" => {
                if widens(&kind, recursive, target) {
                    staged.widen.push((id, target.kind.clone(), target.recursive));
                }
            }
            Some((id, state, _, _, owner)) if state == "pending" => {
                if owner.as_deref() != Some(request_id) {
                    return Err(
                        "A grant for this resource is already being saved by another prompt"
                            .to_string(),
                    );
                }
                staged.pending_ids.push(id);
            }
            Some((id, _, _, _, _)) => {
                tx.execute(
                    "UPDATE path_access_grants
                     SET state = 'pending', request_id = ?2, source = 'prompt',
                         kind = ?3, recursive = ?4, updated_at = datetime('now')
                     WHERE id = ?1",
                    params![id, request_id, target.kind, target.recursive as i64],
                )
                .map_err(|error| format!("Failed to restage path grant: {error}"))?;
                staged.pending_ids.push(id);
            }
            None => {
                tx.execute(
                    "INSERT INTO path_access_grants
                        (resource_path, capability, kind, recursive, scope_kind, project_path,
                         decision, state, revision, request_id, source)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'allow', 'pending', ?7, ?8, 'prompt')",
                    params![
                        target.resource_path,
                        target.capability,
                        target.kind,
                        target.recursive as i64,
                        scope_kind,
                        project_path,
                        PATH_GRANT_REVISION,
                        request_id
                    ],
                )
                .map_err(|error| format!("Failed to stage path grant: {error}"))?;
                staged.pending_ids.push(tx.last_insert_rowid());
            }
        }
    }
    tx.commit()
        .map_err(|error| format!("Failed to commit staged path grants: {error}"))?;
    Ok(staged)
}

/// Activate the rows this exact request staged and apply the widenings it
/// recorded. Rows another edit already activated are left alone.
pub fn activate_pending_grants(
    conn: &mut Connection,
    staged: &StagedGrants,
    request_id: &str,
) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|error| format!("Failed to start path-grant activation: {error}"))?;
    for id in &staged.pending_ids {
        let state: String = tx
            .query_row(
                "SELECT state FROM path_access_grants WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .map_err(|_| "The staged path grant no longer exists".to_string())?;
        if state == "active" {
            continue;
        }
        let changed = tx
            .execute(
                "UPDATE path_access_grants
                 SET state = 'active', updated_at = datetime('now')
                 WHERE id = ?1 AND request_id = ?2 AND state = 'pending' AND source = 'prompt'",
                params![id, request_id],
            )
            .map_err(|error| format!("Failed to activate path grant: {error}"))?;
        if changed != 1 {
            return Err("The staged path grant no longer matches this permission request".to_string());
        }
    }
    for (id, kind, recursive) in &staged.widen {
        let changed = tx
            .execute(
                "UPDATE path_access_grants
                 SET kind = ?2, recursive = ?3, updated_at = datetime('now')
                 WHERE id = ?1 AND state = 'active'",
                params![id, kind, *recursive as i64],
            )
            .map_err(|error| format!("Failed to widen path grant: {error}"))?;
        if changed != 1 {
            return Err("The grant to widen is no longer active".to_string());
        }
    }
    tx.commit()
        .map_err(|error| format!("Failed to commit path-grant activation: {error}"))
}

/// Remove the rows this exact request staged or activated. A concurrent
/// Settings edit clears `request_id`/`source`, so this can never delete a
/// newer grant.
pub fn rollback_request_bound_grants(conn: &Connection, request_id: &str) -> Result<usize, String> {
    conn.execute(
        "DELETE FROM path_access_grants
         WHERE request_id = ?1 AND source = 'prompt' AND state IN ('pending', 'active')",
        params![request_id],
    )
    .map_err(|error| format!("Failed to roll back path grants: {error}"))
}

pub fn revoke_grant(conn: &Connection, id: i64) -> Result<bool, String> {
    conn.execute("DELETE FROM path_access_grants WHERE id = ?1", params![id])
        .map(|changed| changed > 0)
        .map_err(|error| format!("Failed to revoke path grant: {error}"))
}

/// Settings → Access rules: bounded, filtered page of grants.
pub fn query_grants(
    conn: &Connection,
    filter: Option<&str>,
    limit: u32,
    offset: u32,
) -> Result<PathGrantPage, String> {
    let filter = filter.unwrap_or("").trim();
    if filter.chars().count() > 256 {
        return Err("Filter is too long".to_string());
    }
    let limit = limit.clamp(1, 100);
    let like = format!("%{filter}%");
    let total: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM path_access_grants WHERE resource_path LIKE ?1",
            params![like],
            |row| row.get::<_, i64>(0),
        )
        .map(|count| count as u32)
        .map_err(|error| format!("Failed to count path grants: {error}"))?;
    let mut statement = conn
        .prepare(&format!(
            "SELECT {RECORD_COLUMNS} FROM path_access_grants
             WHERE resource_path LIKE ?1
             ORDER BY state = 'active' DESC, updated_at DESC, id DESC
             LIMIT ?2 OFFSET ?3"
        ))
        .map_err(|error| format!("Failed to prepare path-grant query: {error}"))?;
    let items = statement
        .query_map(params![like, limit, offset], row_to_record)
        .map_err(|error| format!("Failed to query path grants: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read path grants: {error}"))?;
    Ok(PathGrantPage { items, total, limit, offset })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_table(&conn).unwrap();
        conn
    }

    fn obligation(path: &str, capability: &str) -> ResourceObligation {
        ResourceObligation {
            capability: capability.to_string(),
            presented_path: path.to_string(),
            resolved_path: path.to_string(),
            kind: Some("file".into()),
            scopes: vec!["once".into(), "project".into(), "global".into()],
            targets: vec!["file".into(), "directory".into()],
        }
    }

    fn directory_obligation(path: &str, capability: &str) -> ResourceObligation {
        ResourceObligation {
            kind: Some("directory".into()),
            targets: vec!["directory".into()],
            ..obligation(path, capability)
        }
    }

    fn scratch_dir() -> tempfile::TempDir {
        tempfile::tempdir().unwrap()
    }

    #[test]
    fn ensure_table_is_idempotent() {
        let conn = database();
        ensure_table(&conn).unwrap();
    }

    #[test]
    fn file_target_is_the_exact_path_and_directory_target_is_its_parent() {
        let dir = scratch_dir();
        let file = dir.path().join("note.md");
        let o = obligation(file.to_str().unwrap(), "write");

        let f = derive_grant_target(&o, "file").unwrap();
        assert_eq!(f.resource_path, file.to_string_lossy());
        assert_eq!(f.kind, "file");
        assert!(!f.recursive);
        assert_eq!(f.capability, "write");

        let d = derive_grant_target(&o, "directory").unwrap();
        assert_eq!(d.resource_path, dir.path().to_string_lossy());
        assert_eq!(d.kind, "directory");
        assert!(d.recursive);

        assert!(derive_grant_target(&o, "everything").is_err());
        assert!(derive_grant_target(&obligation("relative/x", "write"), "file").is_err());
        assert!(derive_grant_target(&obligation("/x", "execute"), "file").is_err());
    }

    #[test]
    fn a_directory_obligation_is_only_ever_granted_as_itself() {
        // The pending record's observed kind decides — never a click-time stat,
        // so a symlink planted while the prompt was open cannot widen the grant.
        let o = directory_obligation("/Users/me/Projects/foo", "read");
        let t = derive_grant_target(&o, "directory").unwrap();
        assert_eq!(t.resource_path, "/Users/me/Projects/foo");
        assert_eq!(t.kind, "directory");
        assert!(t.recursive);
        // `file` was not offered for a folder.
        assert!(derive_grant_target(&o, "file").is_err());
    }

    #[test]
    fn only_offered_targets_are_honoured() {
        let mut o = obligation("/Users/me/Pictures/out.png", "write");
        o.targets = vec!["file".into()];
        assert!(derive_grant_target(&o, "file").is_ok());
        assert!(derive_grant_target(&o, "directory").is_err());
        o.targets.clear();
        assert!(derive_grant_target(&o, "file").is_err());
    }

    #[test]
    fn the_home_directory_and_filesystem_roots_are_never_granted() {
        let home = dirs::home_dir().unwrap();
        let home = std::fs::canonicalize(&home).unwrap_or(home);
        let file = home.join("todo.md");
        let o = obligation(file.to_str().unwrap(), "write");
        // The sidecar would not offer `directory` here; even if a forged
        // response asks for it, Rust refuses.
        assert!(derive_grant_target(&o, "directory").is_err());
        assert!(derive_grant_target(&o, "file").is_ok());
        assert!(is_forbidden_grant_root(Path::new("/")));
        assert!(is_forbidden_grant_root(&home));
        for ancestor in home.ancestors().skip(1) {
            assert!(is_forbidden_grant_root(ancestor));
            let o = obligation(ancestor.join("file.txt").to_str().unwrap(), "write");
            assert!(derive_grant_target(&o, "directory").is_err());
        }
        assert!(!is_forbidden_grant_root(Path::new(&format!("{}-other", home.display()))));
        assert!(!is_forbidden_grant_root(&home.join("Pictures")));

        let mut conn = database();
        let forged = GrantTarget {
            resource_path: home.to_string_lossy().to_string(),
            capability: "write".into(),
            kind: "directory".into(),
            recursive: true,
        };
        assert!(stage_pending_grants(&mut conn, &[forged], "global", "__global__", "r").is_err());
    }

    #[test]
    fn a_pending_row_owned_by_another_request_is_refused_not_stolen() {
        let mut conn = database();
        let t = GrantTarget { resource_path: "/x/a".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        let a = stage_pending_grants(&mut conn, &[t.clone()], "global", "__global__", "req-a").unwrap();
        // B arrives while A is between stage and activate.
        assert!(stage_pending_grants(&mut conn, &[t.clone()], "global", "__global__", "req-b").is_err());
        // A's own re-stage (retry) is fine and its activation still succeeds.
        let again = stage_pending_grants(&mut conn, &[t], "global", "__global__", "req-a").unwrap();
        assert_eq!(again.pending_ids, a.pending_ids);
        activate_pending_grants(&mut conn, &a, "req-a").unwrap();
        assert_eq!(load_active_grants(&conn, None).unwrap().len(), 1);
    }

    #[test]
    fn a_wider_target_over_an_active_file_grant_widens_it_at_activation() {
        let mut conn = database();
        let file = GrantTarget { resource_path: "/x/out".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        let s1 = stage_pending_grants(&mut conn, &[file], "global", "__global__", "r1").unwrap();
        activate_pending_grants(&mut conn, &s1, "r1").unwrap();

        let folder = GrantTarget { resource_path: "/x/out".into(), capability: "write".into(), kind: "directory".into(), recursive: true };
        let s2 = stage_pending_grants(&mut conn, &[folder], "global", "__global__", "r2").unwrap();
        assert!(s2.pending_ids.is_empty());
        assert_eq!(s2.widen.len(), 1);
        // Not widened until the exact prompt is prepared + activated.
        let before = load_active_grants(&conn, None).unwrap();
        assert_eq!(before[0].kind, "file");
        activate_pending_grants(&mut conn, &s2, "r2").unwrap();
        let after = load_active_grants(&conn, None).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].kind, "directory");
        assert!(after[0].recursive);
        // A rollback of r2 never touches the (pre-existing, r1-owned) row.
        assert_eq!(rollback_request_bound_grants(&conn, "r2").unwrap(), 0);
        assert_eq!(load_active_grants(&conn, None).unwrap().len(), 1);
        // Narrowing is a no-op.
        let narrow = GrantTarget { resource_path: "/x/out".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        let s3 = stage_pending_grants(&mut conn, &[narrow], "global", "__global__", "r3").unwrap();
        assert!(s3.is_empty());
    }

    #[test]
    fn staged_grants_are_invisible_until_activated_for_the_exact_request() {
        let dir = scratch_dir();
        // Grants are keyed by the CANONICAL project path (macOS tempdirs are symlinked).
        let project = std::fs::canonicalize(dir.path()).unwrap().to_string_lossy().to_string();
        let mut conn = database();
        let target = GrantTarget {
            resource_path: "/Users/me/Pictures/out.png".into(),
            capability: "write".into(),
            kind: "file".into(),
            recursive: false,
        };
        let ids = stage_pending_grants(&mut conn, &[target], "project", &project, "req-1").unwrap();
        assert_eq!(ids.pending_ids.len(), 1);
        assert!(load_active_grants(&conn, Some(&project)).unwrap().is_empty());

        assert!(activate_pending_grants(&mut conn, &ids, "other-request").is_err());
        assert!(load_active_grants(&conn, Some(&project)).unwrap().is_empty());

        activate_pending_grants(&mut conn, &ids, "req-1").unwrap();
        let active = load_active_grants(&conn, Some(&project)).unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].resource_path, "/Users/me/Pictures/out.png");
        assert_eq!(active[0].capability, "write");
        assert_eq!(active[0].scope_kind, "project");
        assert_eq!(active[0].project_path, std::fs::canonicalize(dir.path()).unwrap().to_string_lossy());
    }

    #[test]
    fn capabilities_never_imply_one_another() {
        let mut conn = database();
        let write = GrantTarget { resource_path: "/x/a".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        let ids = stage_pending_grants(&mut conn, &[write], "global", "__global__", "req-1").unwrap();
        activate_pending_grants(&mut conn, &ids, "req-1").unwrap();
        let active = load_active_grants(&conn, None).unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].capability, "write");
        // A read grant for the same path is a distinct row.
        let read = GrantTarget { resource_path: "/x/a".into(), capability: "read".into(), kind: "file".into(), recursive: false };
        let ids2 = stage_pending_grants(&mut conn, &[read], "global", "__global__", "req-2").unwrap();
        activate_pending_grants(&mut conn, &ids2, "req-2").unwrap();
        assert_eq!(load_active_grants(&conn, None).unwrap().len(), 2);
    }

    #[test]
    fn rollback_removes_only_the_exact_requests_rows() {
        let mut conn = database();
        let a = GrantTarget { resource_path: "/x/a".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        let b = GrantTarget { resource_path: "/x/b".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        let ids_a = stage_pending_grants(&mut conn, &[a], "global", "__global__", "req-a").unwrap();
        activate_pending_grants(&mut conn, &ids_a, "req-a").unwrap();
        stage_pending_grants(&mut conn, &[b], "global", "__global__", "req-b").unwrap();

        assert_eq!(rollback_request_bound_grants(&conn, "req-b").unwrap(), 1);
        assert_eq!(load_active_grants(&conn, None).unwrap().len(), 1);
        assert_eq!(rollback_request_bound_grants(&conn, "req-b").unwrap(), 0);
    }

    #[test]
    fn re_granting_an_active_grant_is_idempotent() {
        let mut conn = database();
        let t = GrantTarget { resource_path: "/x/a".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        let ids = stage_pending_grants(&mut conn, &[t.clone()], "global", "__global__", "req-1").unwrap();
        activate_pending_grants(&mut conn, &ids, "req-1").unwrap();
        let ids2 = stage_pending_grants(&mut conn, &[t], "global", "__global__", "req-2").unwrap();
        // Nothing to stage, nothing to widen — and activation is a no-op.
        assert!(ids2.is_empty());
        activate_pending_grants(&mut conn, &ids2, "req-2").unwrap();
        assert_eq!(load_active_grants(&conn, None).unwrap().len(), 1);
    }

    #[test]
    fn snapshot_orders_project_rows_before_global_and_is_deterministic() {
        let dir = scratch_dir();
        let project = std::fs::canonicalize(dir.path()).unwrap().to_string_lossy().to_string();
        let mut conn = database();
        let g = GrantTarget { resource_path: "/g/z".into(), capability: "read".into(), kind: "file".into(), recursive: false };
        let p = GrantTarget { resource_path: "/p/a".into(), capability: "read".into(), kind: "file".into(), recursive: false };
        let ids = stage_pending_grants(&mut conn, &[g], "global", "__global__", "r1").unwrap();
        activate_pending_grants(&mut conn, &ids, "r1").unwrap();
        let ids = stage_pending_grants(&mut conn, &[p], "project", &project, "r2").unwrap();
        activate_pending_grants(&mut conn, &ids, "r2").unwrap();
        let snapshot = load_active_grants(&conn, Some(&project)).unwrap();
        assert_eq!(snapshot.iter().map(|g| g.resource_path.as_str()).collect::<Vec<_>>(), vec!["/p/a", "/g/z"]);
        // Another project sees only the global grant.
        let other = load_active_grants(&conn, Some("/elsewhere")).unwrap();
        assert_eq!(other.len(), 1);
        assert_eq!(other[0].scope_kind, "global");
    }

    #[test]
    fn settings_query_is_filtered_bounded_and_revocable() {
        let mut conn = database();
        for name in ["/x/a", "/x/b", "/y/c"] {
            let t = GrantTarget { resource_path: name.into(), capability: "read".into(), kind: "file".into(), recursive: false };
            let ids = stage_pending_grants(&mut conn, &[t], "global", "__global__", name).unwrap();
            activate_pending_grants(&mut conn, &ids, name).unwrap();
        }
        let page = query_grants(&conn, Some("/x/"), 1, 0).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.limit, 1);
        assert!(query_grants(&conn, Some(&"x".repeat(300)), 10, 0).is_err());
        assert!(revoke_grant(&conn, page.items[0].id).unwrap());
        assert!(!revoke_grant(&conn, page.items[0].id).unwrap());
        assert_eq!(load_active_grants(&conn, None).unwrap().len(), 2);
    }

    #[test]
    fn scope_and_capability_are_validated() {
        let mut conn = database();
        let t = GrantTarget { resource_path: "/x/a".into(), capability: "write".into(), kind: "file".into(), recursive: false };
        assert!(stage_pending_grants(&mut conn, &[t.clone()], "project", "relative", "r").is_err());
        assert!(stage_pending_grants(&mut conn, &[t.clone()], "team", "__global__", "r").is_err());
        assert!(stage_pending_grants(&mut conn, &[t.clone()], "global", "__global__", " ").is_err());
        assert!(stage_pending_grants(&mut conn, &[], "global", "__global__", "r").is_err());
        let bad = GrantTarget { capability: "execute".into(), ..t };
        assert!(stage_pending_grants(&mut conn, &[bad], "global", "__global__", "r").is_err());
    }
}
