//! Authoritative persistence boundary for access-profile rules.

use crate::sidecar::types::PathGrantSnapshot;
use crate::sidecar::ToolAccessRuleSnapshot;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const GLOBAL_PROJECT_PATH: &str = "__global__";
pub const RULE_SNAPSHOT_REVISION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AccessPolicyContract {
    revision: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessPolicyRollout {
    pub enabled: bool,
    pub force_sandboxed: bool,
    pub revision: u32,
}

fn env_enabled(name: &str, default_value: bool) -> bool {
    match std::env::var(name) {
        Ok(value) => value == "1" || value.eq_ignore_ascii_case("true"),
        Err(_) => default_value,
    }
}

pub fn rollout_state() -> AccessPolicyRollout {
    let contract: AccessPolicyContract = serde_json::from_str(include_str!(
        "../sidecar/config/access-policy-contract.json"
    ))
    .expect("access-policy-contract.json must be valid");
    AccessPolicyRollout {
        enabled: env_enabled("ORION_ACCESS_POLICY_ENABLED", true),
        force_sandboxed: env_enabled("ORION_ACCESS_POLICY_FORCE_SANDBOXED", false),
        revision: contract.revision,
    }
}

/// Returns the deterministic generation for the exact ordered rule snapshot
/// AND path-grant snapshot sent to the sidecar. Ordering is
/// security-significant because project rows precede global rows during
/// resolution. The sidecar recomputes `sha256(JSON(rules) + "\n" +
/// JSON(grants))` byte-for-byte (`run-policy-context.mjs`); a committed path
/// grant therefore changes the generation and the policy identity (#587 C2).
pub fn compute_rule_generation(
    rules: &[ToolAccessRuleSnapshot],
    grants: &[PathGrantSnapshot],
) -> Result<String, String> {
    let mut encoded = serde_json::to_vec(rules)
        .map_err(|error| format!("Could not serialize access-rule snapshot: {error}"))?;
    encoded.push(b'\n');
    encoded.extend(
        serde_json::to_vec(grants)
            .map_err(|error| format!("Could not serialize path-grant snapshot: {error}"))?,
    );
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessRuleRecord {
    pub id: i64,
    pub tool_key: String,
    pub decision: String,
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
pub struct AccessRulePage {
    pub items: Vec<AccessRuleRecord>,
    pub total: u64,
    pub limit: u32,
    pub offset: u32,
}

pub fn validate_tool_key(tool_key: &str) -> Result<(), String> {
    let valid_segment = |segment: &str, extra: &str| {
        !segment.is_empty()
            && segment.chars().enumerate().all(|(index, ch)| {
                ch.is_ascii_alphanumeric()
                    || (index > 0 && (ch == '_' || ch == '.' || ch == '-' || extra.contains(ch)))
            })
    };
    if let Some(name) = tool_key.strip_prefix("builtin::") {
        if valid_segment(name, ":")
            && name
                .chars()
                .next()
                .is_some_and(|ch| ch.is_ascii_alphabetic())
        {
            return Ok(());
        }
    }
    if let Some(rest) = tool_key.strip_prefix("mcp__") {
        if let Some((server, tool)) = rest.split_once("__") {
            if valid_segment(server, "") && valid_segment(tool, ":") {
                return Ok(());
            }
        }
    }
    Err("Malformed canonical tool identity".to_string())
}

pub fn list_rules(conn: &Connection) -> Result<Vec<AccessRuleRecord>, String> {
    let mut stmt = conn.prepare(
        "SELECT id, tool_key, decision, scope_kind, project_path, state, request_id, source, created_at, updated_at \
         FROM tool_access_rules ORDER BY state = 'active' DESC, scope_kind DESC, updated_at DESC",
    ).map_err(|e| format!("Failed to prepare access rule list: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(AccessRuleRecord {
                id: row.get(0)?,
                tool_key: row.get(1)?,
                decision: row.get(2)?,
                scope_kind: row.get(3)?,
                project_path: row.get(4)?,
                state: row.get(5)?,
                request_id: row.get(6)?,
                source: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|e| format!("Failed to list access rules: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to decode access rule: {e}"))
}

pub fn query_rules(
    conn: &Connection,
    filter: Option<&str>,
    decision: Option<&str>,
    limit: u32,
    offset: u32,
) -> Result<AccessRulePage, String> {
    let filter = filter.unwrap_or("").trim();
    let decision = decision.unwrap_or("").trim();
    if filter.chars().count() > 256 {
        return Err("Access-rule filter is too long".to_string());
    }
    if !matches!(decision, "" | "allow" | "block") {
        return Err("Invalid access-rule decision filter".to_string());
    }
    let limit = limit.clamp(1, 100);
    let total = conn.query_row(
        "SELECT COUNT(*) FROM tool_access_rules \
         WHERE (?1 = '' OR instr(lower(tool_key), lower(?1)) > 0 OR instr(lower(project_path), lower(?1)) > 0) \
         AND (?2 = '' OR decision = ?2)",
        params![filter, decision],
        |row| row.get::<_, u64>(0),
    ).map_err(|e| format!("Failed to count access rules: {e}"))?;
    let mut stmt = conn.prepare(
        "SELECT id, tool_key, decision, scope_kind, project_path, state, request_id, source, created_at, updated_at \
         FROM tool_access_rules \
         WHERE (?1 = '' OR instr(lower(tool_key), lower(?1)) > 0 OR instr(lower(project_path), lower(?1)) > 0) \
         AND (?2 = '' OR decision = ?2) \
         ORDER BY state = 'active' DESC, updated_at DESC, id DESC LIMIT ?3 OFFSET ?4",
    ).map_err(|e| format!("Failed to prepare access rule query: {e}"))?;
    let rows = stmt
        .query_map(params![filter, decision, limit, offset], |row| {
            Ok(AccessRuleRecord {
                id: row.get(0)?,
                tool_key: row.get(1)?,
                decision: row.get(2)?,
                scope_kind: row.get(3)?,
                project_path: row.get(4)?,
                state: row.get(5)?,
                request_id: row.get(6)?,
                source: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })
        .map_err(|e| format!("Failed to query access rules: {e}"))?;
    let items = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to decode access rule: {e}"))?;
    Ok(AccessRulePage {
        items,
        total,
        limit,
        offset,
    })
}

pub fn save_block_rule(
    conn: &mut Connection,
    id: Option<i64>,
    tool_key: &str,
    scope_kind: &str,
    project_path: &str,
) -> Result<AccessRuleRecord, String> {
    validate_tool_key(tool_key)?;
    let project_path = canonical_scope_path(scope_kind, project_path)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Could not begin access-rule update: {e}"))?;
    let rule_id = if let Some(id) = id {
        let changed = tx.execute(
            "UPDATE tool_access_rules SET tool_key=?1, decision='block', scope_kind=?2, project_path=?3, \
             state='active', request_id=NULL, source='settings', updated_at=datetime('now') WHERE id=?4",
            params![tool_key, scope_kind, &project_path, id],
        ).map_err(|e| format!("Could not update access block: {e}"))?;
        if changed != 1 {
            return Err("Access rule no longer exists".to_string());
        }
        id
    } else {
        tx.execute(
            "INSERT INTO tool_access_rules (tool_key, decision, scope_kind, project_path, state, request_id, source) \
             VALUES (?1, 'block', ?2, ?3, 'active', NULL, 'settings') \
             ON CONFLICT(tool_key, project_path) DO UPDATE SET decision='block', scope_kind=excluded.scope_kind, \
             state='active', request_id=NULL, source='settings', updated_at=datetime('now')",
            params![tool_key, scope_kind, &project_path],
        ).map_err(|e| format!("Could not save access block: {e}"))?;
        tx.query_row(
            "SELECT id FROM tool_access_rules WHERE tool_key=?1 AND project_path=?2",
            params![tool_key, &project_path],
            |row| row.get(0),
        )
        .map_err(|e| format!("Could not identify saved access block: {e}"))?
    };
    let record = tx.query_row(
        "SELECT id, tool_key, decision, scope_kind, project_path, state, request_id, source, created_at, updated_at \
         FROM tool_access_rules WHERE id=?1",
        [rule_id],
        |row| Ok(AccessRuleRecord {
            id: row.get(0)?, tool_key: row.get(1)?, decision: row.get(2)?,
            scope_kind: row.get(3)?, project_path: row.get(4)?, state: row.get(5)?,
            request_id: row.get(6)?, source: row.get(7)?, created_at: row.get(8)?, updated_at: row.get(9)?,
        }),
    ).map_err(|e| format!("Could not read saved access block: {e}"))?;
    tx.commit()
        .map_err(|e| format!("Could not commit access block: {e}"))?;
    Ok(record)
}

pub fn revoke_rule(conn: &Connection, id: i64) -> Result<bool, String> {
    conn.execute("DELETE FROM tool_access_rules WHERE id = ?1", [id])
        .map(|count| count > 0)
        .map_err(|e| format!("Failed to revoke access rule: {e}"))
}

pub fn set_global_rule(
    conn: &Connection,
    tool_key: &str,
    decision: Option<&str>,
) -> Result<(), String> {
    validate_tool_key(tool_key)?;
    match decision {
        None => conn.execute(
            "DELETE FROM tool_access_rules WHERE tool_key=?1 AND project_path='__global__'",
            [tool_key],
        ).map(|_| ()).map_err(|e| format!("Failed to clear tool permission: {e}")),
        Some(value @ ("allow" | "block")) => conn.execute(
            "INSERT INTO tool_access_rules (tool_key, decision, scope_kind, project_path, state, source) \
             VALUES (?1, ?2, 'global', '__global__', 'active', 'settings') \
             ON CONFLICT(tool_key, project_path) DO UPDATE SET decision=excluded.decision, state='active', \
             request_id=NULL, source='settings', updated_at=datetime('now')",
            params![tool_key, value],
        ).map(|_| ()).map_err(|e| format!("Failed to save tool permission: {e}")),
        Some(_) => Err("Invalid access-rule decision".to_string()),
    }
}

pub fn set_bulk_global_mcp_rules(
    conn: &mut Connection,
    server_name: &str,
    decision: Option<&str>,
) -> Result<usize, String> {
    let prefix = format!("mcp__{}__", server_name);
    validate_tool_key(&format!("{prefix}placeholder"))?;
    if !matches!(decision, None | Some("allow" | "block")) {
        return Err("Invalid access-rule decision".to_string());
    }
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start access-rule update: {e}"))?;
    let count = match decision {
        None => tx.execute(
            "DELETE FROM tool_access_rules WHERE substr(tool_key, 1, length(?1)) = ?1 AND project_path='__global__'",
            [&prefix],
        ),
        Some(value) => tx.execute(
            "UPDATE tool_access_rules SET decision=?1, state='active', request_id=NULL, source='settings', updated_at=datetime('now') \
             WHERE substr(tool_key, 1, length(?2)) = ?2 AND project_path='__global__'",
            params![value, prefix],
        ),
    }.map_err(|e| format!("Failed to bulk update tool permissions: {e}"))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit bulk permission update: {e}"))?;
    Ok(count)
}

pub fn load_active_rules(
    conn: &Connection,
    project_path: Option<&str>,
) -> Result<Vec<ToolAccessRuleSnapshot>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT tool_key, decision, scope_kind, project_path FROM tool_access_rules \
         WHERE state = 'active' AND (project_path = ?1 OR project_path = '__global__') \
         ORDER BY CASE WHEN project_path = ?1 THEN 0 ELSE 1 END, tool_key",
        )
        .map_err(|e| format!("Failed to prepare access rules: {e}"))?;
    let exact = project_path.unwrap_or("__no_project__");
    let rows = stmt
        .query_map([exact], |row| {
            Ok(ToolAccessRuleSnapshot {
                tool_key: row.get(0)?,
                decision: row.get(1)?,
                scope_kind: row.get(2)?,
                project_path: row.get(3)?,
            })
        })
        .map_err(|e| format!("Failed to load access rules: {e}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to decode access rule: {e}"))
}

pub fn ensure_not_actively_blocked(
    conn: &Connection,
    tool_key: &str,
    project_path: &str,
) -> Result<(), String> {
    validate_tool_key(tool_key)?;
    let blocked = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tool_access_rules \
         WHERE tool_key=?1 AND project_path IN (?2, ?3) AND decision='block' AND state='active')",
            params![tool_key, project_path, GLOBAL_PROJECT_PATH],
            |row| row.get::<_, bool>(0),
        )
        .map_err(|e| format!("Could not inspect access-rule conflict: {e}"))?;
    if blocked {
        Err("This tool is currently blocked in the selected scope; remove the block in Access Rules first".to_string())
    } else {
        Ok(())
    }
}

fn canonical_scope_path(scope_kind: &str, project_path: &str) -> Result<String, String> {
    match (scope_kind, project_path) {
        ("global", GLOBAL_PROJECT_PATH) => Ok(GLOBAL_PROJECT_PATH.to_string()),
        ("project", path) if path != GLOBAL_PROJECT_PATH => {
            if !std::path::Path::new(path).is_absolute() {
                return Err("Invalid project scope: path must be absolute".to_string());
            }
            let canonical = std::fs::canonicalize(path)
                .map_err(|_| "Invalid project scope: directory does not exist".to_string())?;
            if !canonical.is_dir() {
                return Err("Invalid project scope: path must be a directory".to_string());
            }
            Ok(canonical.to_string_lossy().into_owned())
        }
        _ => Err("Invalid access-rule scope".to_string()),
    }
}

/// Stage a request-bound allow that is intentionally invisible to runtime snapshots.
pub fn stage_pending_allow(
    conn: &mut Connection,
    tool_key: &str,
    scope_kind: &str,
    project_path: &str,
    request_id: &str,
) -> Result<i64, String> {
    validate_tool_key(tool_key)?;
    if request_id.trim().is_empty() {
        return Err("Permission request identity is required".to_string());
    }
    let project_path = canonical_scope_path(scope_kind, project_path)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Could not begin access-rule staging: {e}"))?;
    ensure_not_actively_blocked(&tx, tool_key, &project_path)?;

    let changed = tx
        .execute(
            "INSERT INTO tool_access_rules \
             (tool_key, decision, scope_kind, project_path, state, request_id, source) \
             VALUES (?1, 'allow', ?2, ?3, 'pending', ?4, 'prompt') \
             ON CONFLICT(tool_key, project_path) DO UPDATE SET \
             decision='allow', scope_kind=excluded.scope_kind, state='pending', \
             request_id=excluded.request_id, source='prompt', updated_at=datetime('now') \
             WHERE tool_access_rules.state='disabled'",
            params![tool_key, scope_kind, &project_path, request_id],
        )
        .map_err(|e| format!("Could not stage access rule: {e}"))?;
    if changed != 1 {
        return Err("An active or pending access rule already exists for this scope".to_string());
    }

    let row_id = tx
        .query_row(
            "SELECT id FROM tool_access_rules \
             WHERE tool_key=?1 AND project_path=?2 AND state='pending' \
             AND request_id=?3 AND decision='allow' AND source='prompt'",
            params![tool_key, &project_path, request_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Could not identify staged access rule: {e}"))?;
    tx.commit()
        .map_err(|e| format!("Could not commit access-rule staging: {e}"))?;
    Ok(row_id)
}

/// Activate only the exact staged attempt, rechecking block precedence in the
/// same transaction immediately before it becomes runtime-readable.
pub fn activate_pending_allow(
    conn: &mut Connection,
    row_id: i64,
    request_id: &str,
) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Could not begin access-rule activation: {e}"))?;
    let (tool_key, project_path): (String, String) = tx
        .query_row(
            "SELECT tool_key, project_path FROM tool_access_rules \
             WHERE id=?1 AND request_id=?2 AND decision='allow' \
             AND state='pending' AND source='prompt'",
            params![row_id, request_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| {
            "The staged access rule no longer matches this permission request".to_string()
        })?;
    ensure_not_actively_blocked(&tx, &tool_key, &project_path)?;
    let changed = tx
        .execute(
            "UPDATE tool_access_rules SET state='active', updated_at=datetime('now') \
             WHERE id=?1 AND request_id=?2 AND decision='allow' \
             AND state='pending' AND source='prompt'",
            params![row_id, request_id],
        )
        .map_err(|e| format!("Could not activate access rule: {e}"))?;
    if changed != 1 {
        return Err("The staged access rule could not be activated".to_string());
    }
    tx.commit()
        .map_err(|e| format!("Could not commit access-rule activation: {e}"))
}

/// Remove only the exact prompt-authored attempt. A concurrent Settings edit
/// clears request_id/source, so this rollback can never delete that newer rule.
pub fn rollback_request_bound_allow(
    conn: &Connection,
    row_id: i64,
    request_id: &str,
) -> Result<bool, String> {
    conn.execute(
        "DELETE FROM tool_access_rules WHERE id=?1 AND request_id=?2 \
         AND decision='allow' AND source='prompt' AND state IN ('pending', 'active')",
        params![row_id, request_id],
    )
    .map(|changed| changed == 1)
    .map_err(|e| format!("Could not roll back access rule: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE tool_access_rules (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              tool_key TEXT NOT NULL,
              decision TEXT NOT NULL,
              scope_kind TEXT NOT NULL,
              project_path TEXT NOT NULL,
              state TEXT NOT NULL,
              request_id TEXT,
              source TEXT NOT NULL DEFAULT 'migrated',
              created_at TEXT NOT NULL DEFAULT (datetime('now')),
              updated_at TEXT NOT NULL DEFAULT (datetime('now')),
              UNIQUE(tool_key, project_path)
            );",
        )
        .unwrap();
        conn
    }

    #[test]
    fn active_block_is_never_overwritten_by_durable_allow() {
        let mut conn = database();
        conn.execute(
            "INSERT INTO tool_access_rules (tool_key,decision,scope_kind,project_path,state) VALUES (?1,'block','global',?2,'active')",
            params!["builtin::Bash", GLOBAL_PROJECT_PATH],
        ).unwrap();
        let error = stage_pending_allow(
            &mut conn,
            "builtin::Bash",
            "global",
            GLOBAL_PROJECT_PATH,
            "request-blocked",
        )
        .unwrap_err();
        assert!(error.contains("currently blocked"));
        let decision: String = conn
            .query_row("SELECT decision FROM tool_access_rules", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(decision, "block");
    }

    #[test]
    fn database_failure_preserves_the_previous_rule() {
        let mut conn = database();
        conn.execute(
            "INSERT INTO tool_access_rules (tool_key,decision,scope_kind,project_path,state) VALUES (?1,'allow','global',?2,'disabled')",
            params!["builtin::Read", GLOBAL_PROJECT_PATH],
        ).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_access_rule_update BEFORE UPDATE ON tool_access_rules BEGIN SELECT RAISE(ABORT, 'fault injection'); END;",
        ).unwrap();
        assert!(stage_pending_allow(
            &mut conn,
            "builtin::Read",
            "global",
            GLOBAL_PROJECT_PATH,
            "request-fault",
        )
        .is_err());
        let state: String = conn
            .query_row("SELECT state FROM tool_access_rules", [], |row| row.get(0))
            .unwrap();
        assert_eq!(state, "disabled");
    }

    #[test]
    fn settings_query_is_filtered_and_bounded() {
        let conn = database();
        for key in ["builtin::Read", "builtin::Write", "builtin::Bash"] {
            conn.execute(
                "INSERT INTO tool_access_rules (tool_key,decision,scope_kind,project_path,state) VALUES (?1,'block','global',?2,'active')",
                params![key, GLOBAL_PROJECT_PATH],
            ).unwrap();
        }
        let page = query_rules(&conn, Some("builtin::"), Some("block"), 2, 0).unwrap();
        assert_eq!(page.total, 3);
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.limit, 2);
        let filtered = query_rules(&conn, Some("Bash"), None, 20, 0).unwrap();
        assert_eq!(filtered.total, 1);
        assert_eq!(filtered.items[0].tool_key, "builtin::Bash");
    }

    #[test]
    fn settings_can_create_and_edit_a_validated_block() {
        let mut conn = database();
        let project = tempfile::tempdir().unwrap();
        let project_path = project.path().canonicalize().unwrap();
        let project_path = project_path.to_str().unwrap();
        let created = save_block_rule(
            &mut conn,
            None,
            "mcp__github__create_issue",
            "global",
            GLOBAL_PROJECT_PATH,
        )
        .unwrap();
        assert_eq!(created.decision, "block");
        let edited = save_block_rule(
            &mut conn,
            Some(created.id),
            "builtin::Bash",
            "project",
            project_path,
        )
        .unwrap();
        assert_eq!(edited.id, created.id);
        assert_eq!(edited.project_path, project_path);
        assert!(save_block_rule(
            &mut conn,
            None,
            "not-canonical",
            "global",
            GLOBAL_PROJECT_PATH,
        )
        .is_err());
    }

    #[test]
    fn settings_project_blocks_are_canonicalized_and_keep_block_precedence() {
        let mut conn = database();
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("project");
        std::fs::create_dir(&project).unwrap();
        std::fs::create_dir(project.join("child")).unwrap();
        let non_canonical = project.join("child").join("..");

        let block = save_block_rule(
            &mut conn,
            None,
            "builtin::Bash",
            "project",
            non_canonical.to_str().unwrap(),
        )
        .unwrap();

        assert_eq!(
            block.project_path,
            project.canonicalize().unwrap().to_string_lossy()
        );
        let error = stage_pending_allow(
            &mut conn,
            "builtin::Bash",
            "project",
            project.to_str().unwrap(),
            "request-blocked",
        )
        .unwrap_err();
        assert!(error.contains("currently blocked"));
        let missing = root.path().join("missing-project");
        let error = save_block_rule(
            &mut conn,
            None,
            "builtin::Read",
            "project",
            missing.to_str().unwrap(),
        )
        .unwrap_err();
        assert!(error.contains("directory does not exist"));
    }

    #[test]
    fn global_block_prevents_staging_a_project_allow() {
        let mut conn = database();
        let project = tempfile::tempdir().unwrap();
        conn.execute(
            "INSERT INTO tool_access_rules (tool_key,decision,scope_kind,project_path,state) VALUES (?1,'block','global',?2,'active')",
            params!["builtin::Bash", GLOBAL_PROJECT_PATH],
        ).unwrap();

        let error = stage_pending_allow(
            &mut conn,
            "builtin::Bash",
            "project",
            project.path().to_str().unwrap(),
            "request-project",
        )
        .unwrap_err();

        assert!(error.contains("currently blocked"));
    }

    #[test]
    fn durable_allow_is_invisible_until_exact_request_activation() {
        let mut conn = database();
        let project = tempfile::tempdir().unwrap();
        let project_path = project.path().canonicalize().unwrap();
        let project_path = project_path.to_str().unwrap();
        let staged = stage_pending_allow(
            &mut conn,
            "mcp__github__create_issue",
            "project",
            project_path,
            "request-1",
        )
        .unwrap();

        assert!(load_active_rules(&conn, Some(project_path))
            .unwrap()
            .is_empty());
        assert!(activate_pending_allow(&mut conn, staged, "wrong-request").is_err());
        assert!(load_active_rules(&conn, Some(project_path))
            .unwrap()
            .is_empty());

        activate_pending_allow(&mut conn, staged, "request-1").unwrap();
        let active = load_active_rules(&conn, Some(project_path)).unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].tool_key, "mcp__github__create_issue");
        assert_eq!(active[0].decision, "allow");
    }

    #[test]
    fn rollback_revokes_only_the_exact_request_bound_grant() {
        let mut conn = database();
        conn.execute(
            "INSERT INTO tool_access_rules (tool_key,decision,scope_kind,project_path,state,request_id,source) VALUES (?1,'allow','global',?2,'active',NULL,'settings')",
            params!["builtin::Read", GLOBAL_PROJECT_PATH],
        ).unwrap();
        let staged = stage_pending_allow(
            &mut conn,
            "builtin::Bash",
            "global",
            GLOBAL_PROJECT_PATH,
            "request-rollback",
        )
        .unwrap();
        activate_pending_allow(&mut conn, staged, "request-rollback").unwrap();

        assert!(!rollback_request_bound_allow(&conn, staged, "wrong-request").unwrap());
        assert!(rollback_request_bound_allow(&conn, staged, "request-rollback").unwrap());

        let raced = stage_pending_allow(
            &mut conn,
            "builtin::Write",
            "global",
            GLOBAL_PROJECT_PATH,
            "request-raced",
        )
        .unwrap();
        activate_pending_allow(&mut conn, raced, "request-raced").unwrap();
        conn.execute(
            "UPDATE tool_access_rules SET decision='block', state='active', request_id=NULL, source='settings' WHERE id=?1",
            [raced],
        )
        .unwrap();
        assert!(!rollback_request_bound_allow(&conn, raced, "request-raced").unwrap());
        let raced_decision: String = conn
            .query_row(
                "SELECT decision FROM tool_access_rules WHERE id=?1",
                [raced],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(raced_decision, "block");

        let remaining = load_active_rules(&conn, None).unwrap();
        assert_eq!(remaining.len(), 2);
        assert!(remaining
            .iter()
            .any(|rule| rule.tool_key == "builtin::Read"));
        assert!(remaining
            .iter()
            .any(|rule| { rule.tool_key == "builtin::Write" && rule.decision == "block" }));
    }

    #[test]
    fn rule_generation_is_deterministic_and_order_sensitive() {
        let first = ToolAccessRuleSnapshot {
            tool_key: "builtin::Read".to_string(),
            decision: "block".to_string(),
            scope_kind: "project".to_string(),
            project_path: "/vault/project".to_string(),
        };
        let second = ToolAccessRuleSnapshot {
            tool_key: "builtin::Bash".to_string(),
            decision: "allow".to_string(),
            scope_kind: "global".to_string(),
            project_path: GLOBAL_PROJECT_PATH.to_string(),
        };

        let ordered = compute_rule_generation(&[first.clone(), second.clone()], &[]).unwrap();
        assert_eq!(
            ordered,
            compute_rule_generation(&[first.clone(), second.clone()], &[]).unwrap()
        );
        assert_ne!(
            ordered,
            compute_rule_generation(&[second.clone(), first.clone()], &[]).unwrap()
        );
        assert_eq!(
            ordered.len(),
            64,
            "SHA-256 must serialize as 64 lowercase hex chars"
        );

        // #587 Phase C2: a path grant changes the generation (cache eviction),
        // and grant order is significant too.
        let grant_a = PathGrantSnapshot {
            resource_path: "/a".to_string(),
            capability: "write".to_string(),
            kind: "file".to_string(),
            recursive: false,
            scope_kind: "global".to_string(),
            project_path: GLOBAL_PROJECT_PATH.to_string(),
        };
        let grant_b = PathGrantSnapshot {
            resource_path: "/b".to_string(),
            ..grant_a.clone()
        };
        let with_grant =
            compute_rule_generation(&[first.clone(), second.clone()], &[grant_a.clone()]).unwrap();
        assert_ne!(ordered, with_grant);
        assert_ne!(
            with_grant,
            compute_rule_generation(&[first.clone(), second.clone()], &[grant_b.clone(), grant_a.clone()])
                .unwrap()
        );
        assert_ne!(
            compute_rule_generation(&[first.clone(), second.clone()], &[grant_a.clone(), grant_b.clone()])
                .unwrap(),
            compute_rule_generation(&[first, second], &[grant_b, grant_a]).unwrap()
        );
    }

    /// #587 Phase C2: the digest is a cross-process contract. The sidecar
    /// (`run-policy-context.mjs`) asserts the SAME fixture, so a serialization
    /// drift on either side fails both suites.
    #[test]
    fn rule_generation_matches_the_shared_wire_fixture() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixture {
            active_rules: Vec<ToolAccessRuleSnapshot>,
            path_grants: Vec<PathGrantSnapshot>,
            rule_generation: String,
        }
        let fixture: Fixture = serde_json::from_str(include_str!(
            "../../tests/fixtures/permission-wire/run-policy-generation.json"
        ))
        .expect("run-policy-generation fixture must deserialize");
        assert_eq!(
            compute_rule_generation(&fixture.active_rules, &fixture.path_grants).unwrap(),
            fixture.rule_generation
        );
    }
}
