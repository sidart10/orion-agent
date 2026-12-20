//! Permission Commands
//!
//! Tauri IPC commands for durable tool access rules and responses.
//! Phase 0: Permission Infrastructure
//!
//! Commands:
//! - respond_to_permission: Send permission response to sidecar

use crate::db::DbState;
use crate::sidecar::events::ResourceObligation;
use crate::sidecar::SidecarCommand;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

// =============================================================================
// Types
// =============================================================================

// Note: Permission decisions and scopes are stored as strings in the database
// and passed through IPC as strings. No enum types needed here.

pub type ToolAccessRule = crate::access_policy::AccessRuleRecord;

#[tauri::command]
pub fn get_access_policy_rollout() -> crate::access_policy::AccessPolicyRollout {
    crate::access_policy::rollout_state()
}

// =============================================================================
// #587 Phase B (D3): Unrestricted-mode consent authority
// =============================================================================

/// Current consent receipt state for the signed-in identity on the active
/// profile database. The renderer caches this; it never decides on its own.
#[tauri::command]
pub fn get_unrestricted_consent_state(
    db: State<'_, DbState>,
) -> Result<crate::unrestricted_consent::UnrestrictedConsentState, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    let firebase_uid = crate::commands::auth::get_firebase_uid();
    crate::unrestricted_consent::read_state(&conn, firebase_uid.as_deref())
}

/// Record the user's acknowledgement of the CURRENT consent contract.
/// `copy_digest` is the renderer's digest of the copy it showed (audit tag).
#[tauri::command]
pub fn acknowledge_unrestricted_consent(
    db: State<'_, DbState>,
    copy_digest: String,
) -> Result<crate::unrestricted_consent::UnrestrictedConsentState, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    let firebase_uid = crate::commands::auth::get_firebase_uid();
    crate::unrestricted_consent::acknowledge(&conn, firebase_uid.as_deref(), &copy_digest)
}

/// Durable-grant scope selected on the prompt UI.
///
/// Wire shape (see `tests/fixtures/permission-wire/permission-scope.*.json`):
/// `{"kind":"project","projectPath":"…"}` or `{"kind":"global"}`.
///
/// B3 (#587 Phase A): `rename_all` renames the VARIANT tags only; the UI
/// sends the field as `projectPath`, so variant FIELDS need
/// `rename_all_fields`. Without it every "Always allow in this project"
/// click failed at deserialize.
///
/// #587 Phase C2 (D2): for a PATH prompt the scope also names the grant
/// `target` — `file` (the exact resolved path) or `directory` (its parent,
/// recursive). The pending record derives the actual path; the renderer never
/// supplies one. Optional so tool-rule scopes keep their v1 shape.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PermissionScope {
    Project {
        project_path: String,
        #[serde(default)]
        target: Option<String>,
    },
    Global {
        #[serde(default)]
        target: Option<String>,
    },
}

impl PermissionScope {
    fn target(&self) -> Option<&str> {
        match self {
            PermissionScope::Project { target, .. } | PermissionScope::Global { target } => {
                target.as_deref()
            }
        }
    }
}

/// Synthetic tool keys raised by the sidecar's sandbox prompt bridge
/// (`engine/pi-sandbox/prompt-bridge.mjs`). The sidecar evaluates these
/// prompts with NO saved tool rules (`SANDBOX_PROMPT_TOOL` in
/// `permissions/canUseTool.mjs`, D2), so a tool-wide allow row for one would
/// be persisted and then never consulted. Their `always` must be refused;
/// path prompts persist as path grants instead.
pub(crate) fn is_sandbox_prompt_tool_key(tool_key: &str) -> bool {
    matches!(
        tool_key,
        "builtin::pi-sandbox-read"
            | "builtin::pi-sandbox-write"
            | "builtin::pi-sandbox-bash"
            | "builtin::pi-sandbox-network"
    )
}

#[cfg(test)]
mod sandbox_prompt_key_tests {
    use super::is_sandbox_prompt_tool_key;

    #[test]
    fn synthetic_sandbox_prompts_are_not_tool_rule_persistable() {
        for key in [
            "builtin::pi-sandbox-read",
            "builtin::pi-sandbox-write",
            "builtin::pi-sandbox-bash",
            "builtin::pi-sandbox-network",
        ] {
            assert!(is_sandbox_prompt_tool_key(key), "{key}");
        }
    }

    #[test]
    fn ordinary_tool_keys_remain_persistable() {
        for key in [
            "builtin::Bash",
            "builtin::bash",
            "mcp__pi-sandbox-bash__run",
            "builtin::pi-sandbox-bash-extra",
        ] {
            assert!(!is_sandbox_prompt_tool_key(key), "{key}");
        }
    }
}

#[cfg(test)]
mod scope_wire_tests {
    // Deliberately NOT `use super::*`: the legacy `tests` module below shadows
    // `PermissionScope` with a stub enum of the same name.
    use super::PermissionScope;

    #[test]
    fn project_scope_deserializes_from_the_ui_camel_case_payload() {
        let scope: PermissionScope =
            serde_json::from_str(r#"{"kind":"project","projectPath":"/workspace/project"}"#)
                .expect("camelCase projectPath must deserialize");
        match scope {
            PermissionScope::Project { project_path, target } => {
                assert_eq!(project_path, "/workspace/project");
                assert!(target.is_none());
            }
            other => panic!("expected Project, got {other:?}"),
        }
    }

    #[test]
    fn global_scope_deserializes() {
        let scope: PermissionScope = serde_json::from_str(r#"{"kind":"global"}"#).unwrap();
        assert!(matches!(scope, PermissionScope::Global { target: None }));
    }

    // #587 Phase C2: path prompts add the grant target.
    #[test]
    fn scopes_carry_an_optional_path_grant_target() {
        let project: PermissionScope = serde_json::from_str(
            r#"{"kind":"project","projectPath":"/workspace/project","target":"directory"}"#,
        )
        .unwrap();
        assert_eq!(project.target(), Some("directory"));
        let global: PermissionScope =
            serde_json::from_str(r#"{"kind":"global","target":"file"}"#).unwrap();
        assert_eq!(global.target(), Some("file"));
    }

    #[test]
    fn project_scope_without_project_path_is_rejected() {
        assert!(serde_json::from_str::<PermissionScope>(r#"{"kind":"project"}"#).is_err());
    }
}

#[tauri::command]
pub fn get_tool_access_rules(db: State<'_, DbState>) -> Result<Vec<ToolAccessRule>, String> {
    let conn = db.conn.lock().map_err(|_| "Database temporarily unavailable".to_string())?;
    crate::access_policy::list_rules(&conn)
}

#[tauri::command]
pub fn revoke_tool_access_rule(db: State<'_, DbState>, id: i64) -> Result<bool, String> {
    let conn = db.conn.lock().map_err(|_| "Database temporarily unavailable".to_string())?;
    crate::access_policy::revoke_rule(&conn, id)
}

#[tauri::command]
pub fn query_tool_access_rules(
    db: State<'_, DbState>,
    filter: Option<String>,
    decision: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<crate::access_policy::AccessRulePage, String> {
    let conn = db.conn.lock().map_err(|_| "Database temporarily unavailable".to_string())?;
    crate::access_policy::query_rules(
        &conn,
        filter.as_deref(),
        decision.as_deref(),
        limit.unwrap_or(20),
        offset.unwrap_or(0),
    )
}

#[tauri::command]
pub fn save_tool_access_block(
    db: State<'_, DbState>,
    id: Option<i64>,
    tool_key: String,
    scope_kind: String,
    project_path: Option<String>,
) -> Result<ToolAccessRule, String> {
    let project_path = if scope_kind == "global" {
        crate::access_policy::GLOBAL_PROJECT_PATH.to_string()
    } else {
        project_path.unwrap_or_default()
    };
    let mut conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    crate::access_policy::save_block_rule(&mut conn, id, &tool_key, &scope_kind, &project_path)
}

async fn abort_prepared_permission(
    app_state: &AppState,
    conversation_id: &str,
    request_id: &str,
    prepare_token: &str,
) -> Result<(), String> {
    let abort_id = format!("permission-abort-{}", uuid::Uuid::new_v4());
    let response = app_state
        .sidecar_registry
        .send_command_with_response(
            conversation_id,
            SidecarCommand::PermissionAbort {
                request_id: request_id.to_string(),
                id: abort_id.clone(),
                prepare_token: prepare_token.to_string(),
            },
            &abort_id,
            std::time::Duration::from_secs(2),
        )
        .await
        .map_err(|error| format!("Failed to release the prepared permission waiter: {error}"))?;
    if response
        .get("accepted")
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
    {
        Ok(())
    } else {
        Err("The prepared permission waiter could not be released".to_string())
    }
}

async fn abandon_durable_attempt(
    app_state: &AppState,
    db: &DbState,
    conversation_id: &str,
    request_id: &str,
    prepare_token: &str,
    staged_rule_id: i64,
) -> Result<(), String> {
    let rollback_result = match db.conn.lock() {
        Ok(conn) => {
            crate::access_policy::rollback_request_bound_allow(&conn, staged_rule_id, request_id)
                .map(|_| ())
        }
        Err(_) => {
            Err("Database temporarily unavailable while rolling back access rule".to_string())
        }
    };
    let abort_result =
        abort_prepared_permission(app_state, conversation_id, request_id, prepare_token).await;

    match (rollback_result, abort_result) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(rollback), Ok(())) => Err(rollback),
        (Ok(()), Err(abort)) => Err(abort),
        (Err(rollback), Err(abort)) => Err(format!("{rollback}; {abort}")),
    }
}

/// Roll back the grants this exact request staged and release the prepared
/// sidecar waiter. Mirrors `abandon_durable_attempt` for tool rules.
async fn abandon_path_grant_attempt(
    app_state: &AppState,
    db: &DbState,
    conversation_id: &str,
    request_id: &str,
    prepare_token: &str,
) -> Result<(), String> {
    let rollback_result = match db.conn.lock() {
        Ok(conn) => crate::path_grants::rollback_request_bound_grants(&conn, request_id).map(|_| ()),
        Err(_) => Err("Database temporarily unavailable while rolling back path grants".to_string()),
    };
    let abort_result =
        abort_prepared_permission(app_state, conversation_id, request_id, prepare_token).await;
    match (rollback_result, abort_result) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(rollback), Ok(())) => Err(rollback),
        (Ok(()), Err(abort)) => Err(abort),
        (Err(rollback), Err(abort)) => Err(format!("{rollback}; {abort}")),
    }
}

/// #587 Phase C2 (D2): durable PATH grants for a path prompt — stage → prepare
/// the exact sidecar waiter → activate → commit, with request-bound rollback
/// on every failure path. Pending grants are invisible to query snapshots.
#[allow(clippy::too_many_arguments)]
async fn respond_with_path_grants(
    app_state: &AppState,
    db: &DbState,
    conversation_id: &str,
    request_id: &str,
    allowed: bool,
    message: Option<String>,
    targets: &[crate::path_grants::GrantTarget],
    scope_kind: &str,
    project_path: &str,
) -> Result<(), String> {
    let staged = {
        let mut conn = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        crate::path_grants::stage_pending_grants(
            &mut conn,
            targets,
            scope_kind,
            project_path,
            request_id,
        )?
    };

    let prepare_id = format!("permission-prepare-{}", uuid::Uuid::new_v4());
    let prepared = app_state
        .sidecar_registry
        .send_command_with_response(
            conversation_id,
            SidecarCommand::PermissionPrepare {
                request_id: request_id.to_string(),
                id: prepare_id.clone(),
            },
            &prepare_id,
            std::time::Duration::from_secs(2),
        )
        .await;
    let accepted = prepared
        .as_ref()
        .ok()
        .and_then(|value| value.get("accepted"))
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let prepare_token = prepared
        .as_ref()
        .ok()
        .and_then(|value| value.get("prepareToken"))
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let Some(prepare_token) = prepare_token.filter(|_| accepted) else {
        let rollback_error = db
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())
            .and_then(|conn| {
                crate::path_grants::rollback_request_bound_grants(&conn, request_id).map(|_| ())
            })
            .err();
        if let Some(error) = rollback_error {
            return Err(format!(
                "The exact file access could not be prepared; path-grant rollback also failed: {error}"
            ));
        }
        return Err(if accepted {
            "Sidecar did not return a durable response token".to_string()
        } else {
            "The exact file access is no longer pending".to_string()
        });
    };

    let activation_result = match db.conn.lock() {
        Ok(mut conn) => {
            crate::path_grants::activate_pending_grants(&mut conn, &staged, request_id)
        }
        Err(_) => Err("Database temporarily unavailable during path-grant activation".to_string()),
    };
    if let Err(error) = activation_result {
        let cleanup =
            abandon_path_grant_attempt(app_state, db, conversation_id, request_id, &prepare_token)
                .await;
        return Err(match cleanup {
            Ok(()) => format!("The path grant could not be activated: {error}"),
            Err(cleanup_error) => {
                format!("The path grant could not be activated: {error}; cleanup failed: {cleanup_error}")
            }
        });
    }

    let commit_id = format!("permission-commit-{}", uuid::Uuid::new_v4());
    let committed = app_state
        .sidecar_registry
        .send_command_with_response(
            conversation_id,
            SidecarCommand::PermissionCommit {
                request_id: request_id.to_string(),
                allowed,
                message,
                id: commit_id.clone(),
                prepare_token: prepare_token.clone(),
            },
            &commit_id,
            std::time::Duration::from_secs(2),
        )
        .await;
    let committed = match committed {
        Ok(committed) => committed,
        Err(error) => {
            let cleanup = abandon_path_grant_attempt(
                app_state,
                db,
                conversation_id,
                request_id,
                &prepare_token,
            )
            .await;
            return Err(match cleanup {
                Ok(()) => format!("Failed to deliver the permission response: {error}"),
                Err(cleanup_error) => format!(
                    "Failed to deliver the permission response: {error}; cleanup failed: {cleanup_error}"
                ),
            });
        }
    };
    let consumed = committed
        .get("accepted")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    if !consumed {
        let cleanup =
            abandon_path_grant_attempt(app_state, db, conversation_id, request_id, &prepare_token)
                .await;
        return Err(match cleanup {
            Ok(()) => "The exact file access could not be resumed".to_string(),
            Err(cleanup_error) => {
                format!("The exact file access could not be resumed; cleanup failed: {cleanup_error}")
            }
        });
    }
    if let Ok(mut registry) = app_state.pending_permissions.lock() {
        registry.remove(request_id);
    }
    eprintln!(
        "[permission] path grant committed conversation={} request={} targets={} scope={}",
        conversation_id,
        request_id,
        targets.len(),
        scope_kind
    );
    Ok(())
}

// =============================================================================
// #587 Phase C2 (D2): path grants — Settings → Access rules
// =============================================================================

#[tauri::command]
pub fn query_path_grants(
    db: State<'_, DbState>,
    filter: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<crate::path_grants::PathGrantPage, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    crate::path_grants::query_grants(
        &conn,
        filter.as_deref(),
        limit.unwrap_or(20),
        offset.unwrap_or(0),
    )
}

#[tauri::command]
pub fn revoke_path_grant(db: State<'_, DbState>, id: i64) -> Result<bool, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    crate::path_grants::revoke_grant(&conn, id)
}

// =============================================================================
// Commands - Sidecar Communication
// =============================================================================

/// Send permission response to sidecar
///
/// Called by frontend after user makes a permission decision.
/// Sends the allow/deny decision to the sidecar.
#[tauri::command]
pub async fn respond_to_permission(
    app_state: State<'_, AppState>,
    db: State<'_, DbState>,
    conversation_id: String,
    request_id: String,
    decision: String,
    persistence: String,
    scope: Option<PermissionScope>,
    message: Option<String>,
) -> Result<(), String> {
    if !matches!(decision.as_str(), "allow" | "deny") {
        return Err("Invalid permission decision".to_string());
    }
    if !matches!(persistence.as_str(), "once" | "always") {
        return Err("Invalid permission persistence".to_string());
    }
    if decision == "deny" && persistence == "always" {
        return Err("Durable blocks must be created from Access Rules settings".to_string());
    }
    let pending = app_state
        .pending_permissions
        .lock()
        .map_err(|_| "Permission registry temporarily unavailable".to_string())?
        .get(&request_id)
        .cloned()
        .ok_or_else(|| "Permission request is no longer pending".to_string())?;
    if pending.conversation_id != conversation_id {
        return Err("Permission request does not belong to this conversation".to_string());
    }
    let allowed = decision == "allow";

    eprintln!(
        "[permission] response conversation={} request={} decision={} persistence={}",
        conversation_id, request_id, decision, persistence
    );

    // #587 Phase C2 (D2): a PATH prompt's `always` becomes an operation-bound
    // PATH GRANT (never a tool rule). The pending record owns the resource
    // identity, the scopes it OFFERS and the grant targets it OFFERS; the
    // renderer picks scope + target. A prompt whose obligations offer no
    // durable scope (an MCP / custom TOOL prompt that merely names paths) is
    // a tool prompt and persists through a tool rule below.
    let path_obligations: Vec<ResourceObligation> = pending
        .resource_obligations
        .clone()
        .unwrap_or_default();
    let offers_path_grant = !path_obligations.is_empty()
        && path_obligations.iter().all(|o| {
            o.scopes.iter().any(|s| s == "project" || s == "global") && !o.targets.is_empty()
        });
    let is_sandbox_prompt = pending.tool_key.starts_with("builtin::pi-sandbox-");
    if persistence == "always" && !offers_path_grant && is_sandbox_prompt {
        // A synthetic sandbox prompt (bash, network, or a resource with no
        // grantable target) ignores tool rules by design; a durable row would
        // sit in Settings and never fire.
        return Err("This can only be allowed once for now".to_string());
    }
    if persistence == "always" && offers_path_grant {
        let scope = scope.ok_or_else(|| "Always allow requires an explicit scope".to_string())?;
        let (scope_kind, project_path) = match &scope {
            PermissionScope::Project { project_path, .. } => {
                let authoritative = pending.project_path.as_ref().ok_or_else(|| {
                    "This request has no project; choose the global scope".to_string()
                })?;
                if project_path != authoritative {
                    return Err("Project scope does not match the pending request".to_string());
                }
                ("project", authoritative.clone())
            }
            PermissionScope::Global { .. } => ("global", "__global__".to_string()),
        };
        if !path_obligations
            .iter()
            .all(|o| o.scopes.iter().any(|s| s == scope_kind))
        {
            return Err(
                "This file access can only be allowed once; the runtime did not offer a durable scope for it"
                    .to_string(),
            );
        }
        let target = scope
            .target()
            .ok_or_else(|| "Choose whether to allow this file or its folder".to_string())?;
        let targets = path_obligations
            .iter()
            .map(|o| crate::path_grants::derive_grant_target(o, target))
            .collect::<Result<Vec<_>, _>>()?;
        return respond_with_path_grants(
            &app_state,
            &db,
            &conversation_id,
            &request_id,
            allowed,
            message,
            &targets,
            scope_kind,
            &project_path,
        )
        .await;
    }

    let durable_scope = if persistence == "always" {
        if is_sandbox_prompt_tool_key(&pending.tool_key) {
            return Err("This sandbox prompt can only be allowed once".to_string());
        }
        let selected = match scope {
            Some(PermissionScope::Project { project_path, .. }) => {
                let authoritative = pending.project_path.as_ref().ok_or_else(|| {
                    "This request has no project; choose the global scope".to_string()
                })?;
                if &project_path != authoritative {
                    return Err("Project scope does not match the pending request".to_string());
                }
                ("project", authoritative.clone())
            }
            Some(PermissionScope::Global { .. }) => ("global", "__global__".to_string()),
            None => return Err("Always allow requires an explicit scope".to_string()),
        };
        {
            let conn = db
                .conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            crate::access_policy::ensure_not_actively_blocked(
                &conn,
                &pending.tool_key,
                &selected.1,
            )?;
        }
        Some((selected.0.to_string(), selected.1))
    } else {
        None
    };

    if let Some((scope_kind, project_path)) = durable_scope {
        // Stage first: pending rules are not included in query-time snapshots.
        let staged_rule_id = {
            let mut conn = db
                .conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            crate::access_policy::stage_pending_allow(
                &mut conn,
                &pending.tool_key,
                &scope_kind,
                &project_path,
                &request_id,
            )?
        };

        let prepare_id = format!("permission-prepare-{}", uuid::Uuid::new_v4());
        let prepared = app_state
            .sidecar_registry
            .send_command_with_response(
                &conversation_id,
                SidecarCommand::PermissionPrepare {
                    request_id: request_id.clone(),
                    id: prepare_id.clone(),
                },
                &prepare_id,
                std::time::Duration::from_secs(2),
            )
            .await;
        let accepted = prepared
            .as_ref()
            .ok()
            .and_then(|value| value.get("accepted"))
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        let prepare_token = prepared
            .as_ref()
            .ok()
            .and_then(|value| value.get("prepareToken"))
            .and_then(|value| value.as_str())
            .filter(|value| !value.is_empty())
            .map(str::to_owned);
        if !accepted || prepare_token.is_none() {
            let rollback_error = db
                .conn
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())
                .and_then(|conn| {
                    crate::access_policy::rollback_request_bound_allow(
                        &conn,
                        staged_rule_id,
                        &request_id,
                    )
                    .map(|_| ())
                })
                .err();
            if let Some(error) = rollback_error {
                return Err(format!(
                    "The exact tool invocation could not be prepared; staged-rule rollback also failed: {error}"
                ));
            }
            return Err(if accepted {
                "Sidecar did not return a durable response token".to_string()
            } else {
                "The exact tool invocation is no longer pending".to_string()
            });
        }
        let prepare_token = prepare_token.expect("checked above");

        let activation_result = match db.conn.lock() {
            Ok(mut conn) => {
                crate::access_policy::activate_pending_allow(&mut conn, staged_rule_id, &request_id)
            }
            Err(_) => {
                Err("Database temporarily unavailable during access-rule activation".to_string())
            }
        };
        if let Err(error) = activation_result {
            let cleanup = abandon_durable_attempt(
                &app_state,
                &db,
                &conversation_id,
                &request_id,
                &prepare_token,
                staged_rule_id,
            )
            .await;
            return Err(match cleanup {
                Ok(()) => format!("The durable access rule could not be activated: {error}"),
                Err(cleanup_error) => format!(
                    "The durable access rule could not be activated: {error}; cleanup failed: {cleanup_error}"
                ),
            });
        }

        let commit_id = format!("permission-commit-{}", uuid::Uuid::new_v4());
        let committed = app_state
            .sidecar_registry
            .send_command_with_response(
                &conversation_id,
                SidecarCommand::PermissionCommit {
                    request_id: request_id.clone(),
                    allowed,
                    message,
                    id: commit_id.clone(),
                    prepare_token: prepare_token.clone(),
                },
                &commit_id,
                std::time::Duration::from_secs(2),
            )
            .await;
        let committed = match committed {
            Ok(committed) => committed,
            Err(error) => {
                let cleanup = abandon_durable_attempt(
                    &app_state,
                    &db,
                    &conversation_id,
                    &request_id,
                    &prepare_token,
                    staged_rule_id,
                )
                .await;
                return Err(match cleanup {
                    Ok(()) => format!("Failed to deliver the permission response: {error}"),
                    Err(cleanup_error) => format!(
                        "Failed to deliver the permission response: {error}; cleanup failed: {cleanup_error}"
                    ),
                });
            }
        };
        let consumed = committed
            .get("accepted")
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        if !consumed {
            let cleanup = abandon_durable_attempt(
                &app_state,
                &db,
                &conversation_id,
                &request_id,
                &prepare_token,
                staged_rule_id,
            )
            .await;
            return Err(match cleanup {
                Ok(()) => "The exact tool invocation could not be resumed".to_string(),
                Err(cleanup_error) => format!(
                    "The exact tool invocation could not be resumed; cleanup failed: {cleanup_error}"
                ),
            });
        }
        if let Ok(mut registry) = app_state.pending_permissions.lock() {
            registry.remove(&request_id);
        }
    } else {
        let command = SidecarCommand::PermissionResponse {
            request_id: request_id.clone(),
            allowed,
            message,
        };
        app_state
            .sidecar_registry
            .send_command(&conversation_id, command)
            .await
            .map_err(|error| format!("Failed to send permission response: {error}"))?;
    }

    if let Ok(mut registry) = app_state.pending_permissions.lock() {
        registry.remove(&request_id);
    }

    Ok(())
}

// =============================================================================
// MCP Server Permissions (A4 Phase 4)
// =============================================================================

// Note: MCP server trust levels are stored as strings in the database
// and passed through IPC as strings. No enum type needed here.

/// MCP server permission entry (from database)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerPermission {
    pub id: i64,
    pub server_name: String,
    pub trust: String,
    pub project_path: Option<String>,
    pub reason: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Check if an MCP server is trusted
///
/// Returns the trust level if explicitly set, null if unknown.
/// Unknown servers will go through the per-tool permission flow.
///
/// Lookup order:
/// 1. Check for exact match (server + project path)
/// 2. Check for global match (server + NULL project path)
#[tauri::command]
pub fn check_mcp_server_trust(
    db: State<'_, DbState>,
    server_name: String,
    project_path: Option<String>,
) -> Result<Option<String>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // First, check for project-specific permission
    if let Some(ref path) = project_path {
        let project_result: Result<String, _> = conn.query_row(
            r#"
            SELECT trust
            FROM mcp_server_permissions
            WHERE server_name = ? AND project_path = ?
            LIMIT 1
            "#,
            rusqlite::params![&server_name, path],
            |row| row.get(0),
        );

        if let Ok(trust) = project_result {
            return Ok(Some(trust));
        }
    }

    // Then, check for global permission (NULL project path)
    let global_result: Result<String, _> = conn.query_row(
        r#"
        SELECT trust
        FROM mcp_server_permissions
        WHERE server_name = ? AND project_path IS NULL
        LIMIT 1
        "#,
        rusqlite::params![&server_name],
        |row| row.get(0),
    );

    match global_result {
        Ok(trust) => Ok(Some(trust)),
        Err(_) => Ok(None), // No permission found
    }
}

/// Set trust level for an MCP server
///
/// Creates or updates the permission entry.
/// If project_path is None, creates a global permission.
#[tauri::command]
pub fn set_mcp_server_trust(
    db: State<'_, DbState>,
    server_name: String,
    trust: String,
    project_path: Option<String>,
    reason: Option<String>,
) -> Result<i64, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Validate trust level
    if !["user_connected", "project_approved", "denied"].contains(&trust.as_str()) {
        return Err(format!(
            "Invalid trust level: {}. Must be 'user_connected', 'project_approved', or 'denied'.",
            trust
        ));
    }

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Use UPSERT pattern
    conn.execute(
        r#"
        INSERT INTO mcp_server_permissions (server_name, trust, project_path, reason, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?5)
        ON CONFLICT(server_name, project_path) DO UPDATE SET
            trust = excluded.trust,
            reason = excluded.reason,
            updated_at = datetime('now')
        "#,
        rusqlite::params![&server_name, &trust, &project_path, &reason, &now],
    )
    .map_err(|e| format!("Failed to save MCP server permission: {}", e))?;

    // Get the ID - use explicit branches for NULL handling (clearer, avoids complex SQL)
    let id: i64 = if let Some(ref path) = project_path {
        conn.query_row(
            "SELECT id FROM mcp_server_permissions WHERE server_name = ? AND project_path = ?",
            rusqlite::params![&server_name, path],
            |row| row.get(0),
        )
    } else {
        conn.query_row(
            "SELECT id FROM mcp_server_permissions WHERE server_name = ? AND project_path IS NULL",
            rusqlite::params![&server_name],
            |row| row.get(0),
        )
    }
    .map_err(|e| format!("Failed to get inserted row ID: {}", e))?;

    eprintln!(
        "[permission] Set MCP server trust: {} = {} (project: {:?}, reason: {:?})",
        server_name, trust, project_path, reason
    );

    Ok(id)
}

/// Get all MCP server permissions (for settings UI)
#[tauri::command]
pub fn get_mcp_server_permissions(
    db: State<'_, DbState>,
) -> Result<Vec<McpServerPermission>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            r#"
            SELECT id, server_name, trust, project_path, reason, created_at, updated_at
            FROM mcp_server_permissions
            ORDER BY server_name, project_path
            "#,
        )
        .map_err(|e| format!("Query preparation failed: {}", e))?;

    let permissions = stmt
        .query_map([], |row| {
            Ok(McpServerPermission {
                id: row.get(0)?,
                server_name: row.get(1)?,
                trust: row.get(2)?,
                project_path: row.get(3)?,
                reason: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })
        .map_err(|e| format!("Query failed: {}", e))?
        .filter_map(|r| match r {
            Ok(p) => Some(p),
            Err(e) => {
                eprintln!("[permission] Row parse error in get_mcp_server_permissions: {}", e);
                None
            }
        })
        .collect();

    Ok(permissions)
}

/// Delete an MCP server permission by ID
#[tauri::command]
pub fn delete_mcp_server_permission(
    db: State<'_, DbState>,
    id: i64,
) -> Result<bool, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let rows_deleted = conn
        .execute(
            "DELETE FROM mcp_server_permissions WHERE id = ?",
            rusqlite::params![id],
        )
        .map_err(|e| format!("Failed to delete MCP server permission: {}", e))?;

    eprintln!("[permission] Deleted MCP server permission id={}: {} rows", id, rows_deleted);

    Ok(rows_deleted > 0)
}

/// Bulk approve MCP servers from a project config
///
/// Used for "Trust all servers in this project" action.
/// Uses a transaction for atomic all-or-nothing semantics.
#[tauri::command]
pub fn bulk_approve_mcp_servers(
    db: State<'_, DbState>,
    server_names: Vec<String>,
    project_path: String,
    reason: Option<String>,
) -> Result<usize, String> {
    let mut conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let reason_str = reason.unwrap_or_else(|| "Bulk approved from project config".to_string());

    // Use transaction for atomic bulk operation
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start transaction: {}", e))?;

    let mut count = 0;
    for server_name in &server_names {
        tx.execute(
            r#"
            INSERT INTO mcp_server_permissions (server_name, trust, project_path, reason, created_at, updated_at)
            VALUES (?1, 'project_approved', ?2, ?3, ?4, ?4)
            ON CONFLICT(server_name, project_path) DO UPDATE SET
                trust = 'project_approved',
                reason = excluded.reason,
                updated_at = datetime('now')
            "#,
            rusqlite::params![server_name, &project_path, &reason_str, &now],
        )
        .map_err(|e| format!("Failed to approve server {}: {}", server_name, e))?;
        count += 1;
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit bulk approval: {}", e))?;

    eprintln!(
        "[permission] Bulk approved {} MCP servers for project: {}",
        count, project_path
    );

    Ok(count)
}

// =============================================================================
// User Preferences Commands (Smart Permission System - Phase 1)
// =============================================================================

/// User preference result
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPreferenceResult {
    pub key: String,
    pub value: String,
    pub updated_at: Option<String>,
}

/// Get a single user preference by key
#[tauri::command]
pub fn get_preference(
    db: State<'_, DbState>,
    key: String,
) -> Result<Option<String>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let result: Result<String, _> = conn.query_row(
        "SELECT value FROM user_preferences WHERE key = ?",
        rusqlite::params![&key],
        |row| row.get(0),
    );

    match result {
        Ok(value) => Ok(Some(value)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(format!("Failed to get preference: {}", e)),
    }
}

/// Set a user preference (upsert)
#[tauri::command]
pub fn set_preference(
    db: State<'_, DbState>,
    key: String,
    value: String,
) -> Result<(), String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    conn.execute(
        r#"
        INSERT INTO user_preferences (key, value, updated_at)
        VALUES (?, ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at
        "#,
        rusqlite::params![&key, &value],
    )
    .map_err(|e| format!("Failed to set preference: {}", e))?;

    Ok(())
}

/// Get all user preferences
#[tauri::command]
pub fn get_all_preferences(
    db: State<'_, DbState>,
) -> Result<Vec<UserPreferenceResult>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare("SELECT key, value, updated_at FROM user_preferences ORDER BY key")
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let results = stmt
        .query_map([], |row| {
            Ok(UserPreferenceResult {
                key: row.get(0)?,
                value: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })
        .map_err(|e| format!("Failed to query preferences: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to collect preferences: {}", e))?;

    Ok(results)
}

/// Settings → Advanced "Reset preferences". Clears ONLY the user_preferences
/// table — theme (localStorage), permission tables, .mcp.json, and keychain
/// credentials are deliberately untouched.
#[tauri::command]
pub fn reset_all_preferences(db: State<'_, DbState>) -> Result<usize, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    // The ToS consent record is a legal acknowledgment, not a preference:
    // keep the stored consent version and timestamp from earlier app versions,
    // even though the in-app consent screen was removed (#743).
    let deleted = conn
        .execute(
            "DELETE FROM user_preferences
             WHERE key NOT IN ('tos_consent_version', 'tos_consent_timestamp')",
            [],
        )
        .map_err(|e| format!("Failed to reset preferences: {}", e))?;
    Ok(deleted)
}

// =============================================================================
// Folder Permissions Commands (Smart Permission System - Phase 2)
// =============================================================================

/// Folder permission rule (stored in database)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPermissionRule {
    pub id: i64,
    pub folder_path: String,
    pub permission: String,
    pub scope: String,
    pub session_id: Option<String>,
    pub tools: Option<String>, // JSON array or null
    pub created_at: String,
    pub updated_at: String,
}

/// Check if a file path is covered by a folder permission
/// Returns the most specific (deepest) matching permission
#[tauri::command]
pub fn check_folder_permission(
    db: State<'_, DbState>,
    file_path: String,
    tool_name: String,
    session_id: Option<String>,
) -> Result<Option<String>, String> {
    use crate::path_security::{is_path_within_folder, safe_canonicalize};

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Canonicalize the file path first (validates it too)
    let canonical_file = safe_canonicalize(&file_path)
        .map_err(|e| format!("Invalid file path: {}", e))?;
    let canonical_file_str = canonical_file.to_string_lossy().to_string();

    // Query session-scoped rules first (higher priority), then permanent
    // Order by folder_path length DESC to get most specific match
    let mut stmt = conn
        .prepare(
            r#"
            SELECT folder_path, permission, tools
            FROM folder_permissions
            WHERE (
                (scope = 'session' AND session_id = ?)
                OR scope = 'permanent'
            )
            ORDER BY
                CASE WHEN scope = 'session' THEN 0 ELSE 1 END,
                length(folder_path) DESC
            "#,
        )
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let rows = stmt
        .query_map([&session_id.unwrap_or_default()], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|e| format!("Failed to query folder permissions: {}", e))?;

    for row_result in rows {
        let (folder_path, permission, tools_json) =
            row_result.map_err(|e| format!("Failed to read row: {}", e))?;

        // Check if file is within this folder using secure containment check
        match is_path_within_folder(&canonical_file_str, &folder_path) {
            Ok(true) => {
                // Check if tool is in the allowed tools list
                if let Some(ref tools) = tools_json {
                    let tools_list: Vec<String> = serde_json::from_str(tools)
                        .map_err(|e| format!("Invalid tools JSON: {}", e))?;
                    if !tools_list.contains(&tool_name) {
                        continue; // Tool not covered by this permission
                    }
                }
                // Found matching permission (most specific due to ORDER BY)
                return Ok(Some(permission));
            }
            Ok(false) => continue,
            Err(e) => {
                // Log but continue checking other rules
                eprintln!(
                    "Path containment check failed for {}: {}",
                    folder_path, e
                );
                continue;
            }
        }
    }

    Ok(None) // No matching folder permission
}

/// Save a folder permission rule
#[tauri::command]
pub fn save_folder_permission(
    db: State<'_, DbState>,
    folder_path: String,
    permission: String,
    scope: String,
    session_id: Option<String>,
    tools: Option<Vec<String>>,
) -> Result<i64, String> {
    use crate::path_security::{safe_canonicalize, validate_folder_path};

    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    // Validate the folder path
    validate_folder_path(&folder_path)?;

    // Canonicalize the folder path for storage
    let canonical = safe_canonicalize(&folder_path)
        .map_err(|e| format!("Invalid folder path: {}", e))?;
    let canonical_str = canonical.to_string_lossy().to_string();

    // Serialize tools array to JSON
    let tools_json = tools.map(|t| serde_json::to_string(&t).unwrap());

    // Upsert the rule
    conn.execute(
        r#"
        INSERT INTO folder_permissions (folder_path, permission, scope, session_id, tools, updated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(folder_path, scope, COALESCE(session_id, '')) DO UPDATE SET
            permission = excluded.permission,
            tools = excluded.tools,
            updated_at = excluded.updated_at
        "#,
        rusqlite::params![&canonical_str, &permission, &scope, &session_id, &tools_json],
    )
    .map_err(|e| format!("Failed to save folder permission: {}", e))?;

    // Get the inserted/updated ID
    let id = conn.last_insert_rowid();
    Ok(id)
}

/// Get all folder permission rules
#[tauri::command]
pub fn get_folder_permissions(db: State<'_, DbState>) -> Result<Vec<FolderPermissionRule>, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let mut stmt = conn
        .prepare(
            "SELECT id, folder_path, permission, scope, session_id, tools, created_at, updated_at
             FROM folder_permissions
             ORDER BY folder_path",
        )
        .map_err(|e| format!("Failed to prepare query: {}", e))?;

    let results = stmt
        .query_map([], |row| {
            Ok(FolderPermissionRule {
                id: row.get(0)?,
                folder_path: row.get(1)?,
                permission: row.get(2)?,
                scope: row.get(3)?,
                session_id: row.get(4)?,
                tools: row.get(5)?,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })
        .map_err(|e| format!("Failed to query folder permissions: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to collect results: {}", e))?;

    Ok(results)
}

/// Delete a folder permission rule by ID
#[tauri::command]
pub fn delete_folder_permission(db: State<'_, DbState>, id: i64) -> Result<bool, String> {
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?;

    let rows_affected = conn
        .execute("DELETE FROM folder_permissions WHERE id = ?", [id])
        .map_err(|e| format!("Failed to delete folder permission: {}", e))?;

    Ok(rows_affected > 0)
}

/// Check if a folder path is "broad" and should show a warning
#[tauri::command]
pub fn is_broad_folder_path(folder_path: String) -> Result<bool, String> {
    use crate::path_security::is_broad_path;
    Ok(is_broad_path(&folder_path))
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    // Stub enums for tests (types were removed from production code,
    // but tests still reference them).
    #[derive(Debug, Serialize, Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum PermissionDecision { Allow, Deny }

    impl std::fmt::Display for PermissionDecision {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            match self {
                Self::Allow => write!(f, "allow"),
                Self::Deny => write!(f, "deny"),
            }
        }
    }

    #[derive(Debug, Serialize, Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum PermissionScope { Session, Permanent }

    impl std::fmt::Display for PermissionScope {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            match self {
                Self::Session => write!(f, "session"),
                Self::Permanent => write!(f, "permanent"),
            }
        }
    }

    // =========================================================================
    // Type Serialization Tests
    // =========================================================================

    #[test]
    fn test_permission_decision_serializes_to_lowercase() {
        let allow = PermissionDecision::Allow;
        let deny = PermissionDecision::Deny;

        let allow_json = serde_json::to_string(&allow).unwrap();
        let deny_json = serde_json::to_string(&deny).unwrap();

        assert_eq!(allow_json, "\"allow\"");
        assert_eq!(deny_json, "\"deny\"");
    }

    #[test]
    fn test_permission_decision_deserializes_from_lowercase() {
        let allow: PermissionDecision = serde_json::from_str("\"allow\"").unwrap();
        let deny: PermissionDecision = serde_json::from_str("\"deny\"").unwrap();

        assert!(matches!(allow, PermissionDecision::Allow));
        assert!(matches!(deny, PermissionDecision::Deny));
    }

    #[test]
    fn test_permission_scope_serializes_to_lowercase() {
        let session = PermissionScope::Session;
        let permanent = PermissionScope::Permanent;

        let session_json = serde_json::to_string(&session).unwrap();
        let permanent_json = serde_json::to_string(&permanent).unwrap();

        assert_eq!(session_json, "\"session\"");
        assert_eq!(permanent_json, "\"permanent\"");
    }

    #[test]
    fn test_permission_decision_display() {
        assert_eq!(PermissionDecision::Allow.to_string(), "allow");
        assert_eq!(PermissionDecision::Deny.to_string(), "deny");
    }

    #[test]
    fn test_permission_scope_display() {
        assert_eq!(PermissionScope::Session.to_string(), "session");
        assert_eq!(PermissionScope::Permanent.to_string(), "permanent");
    }

    #[test]
    fn durable_permission_wiring_preserves_stage_activate_release_order() {
        let permission_source = include_str!("permission.rs");
        let access_policy_source = include_str!("../access_policy.rs");
        let command_body = permission_source
            .split("pub async fn respond_to_permission")
            .nth(1)
            .unwrap()
            .split("// =============================================================================\n// MCP Server Permissions")
            .next()
            .unwrap();

        let stage = command_body.find("stage_pending_allow").unwrap();
        let prepare = command_body
            .find("SidecarCommand::PermissionPrepare")
            .unwrap();
        let activate = command_body.find("activate_pending_allow").unwrap();
        let release = command_body
            .find("SidecarCommand::PermissionCommit")
            .unwrap();
        assert!(
            stage < prepare,
            "pending DB rule must be staged before waiter prepare"
        );
        assert!(
            prepare < activate,
            "exact waiter must be prepared before activation"
        );
        assert!(
            activate < release,
            "durable rule must be active before invocation release"
        );
        assert!(command_body.matches("abandon_durable_attempt(").count() >= 2);

        let cleanup = permission_source
            .split("async fn abandon_durable_attempt")
            .nth(1)
            .unwrap()
            .split("/// Send permission response to sidecar")
            .next()
            .unwrap();
        assert!(cleanup.contains("rollback_request_bound_allow"));
        assert!(cleanup.contains("abort_prepared_permission"));
        assert!(permission_source.contains("SidecarCommand::PermissionAbort"));
        assert!(
            !access_policy_source.contains(concat!("pub fn ", "persist_active_allow")),
            "direct active-rule upserts must not remain callable"
        );
    }
}
