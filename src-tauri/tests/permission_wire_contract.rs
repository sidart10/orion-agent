//! Permission wire contract — Rust side (#587 Phase A, user story 35).
//!
//! The fixtures under `tests/fixtures/permission-wire/` (repo root) are
//! asserted from BOTH sides of the Node ⇄ Rust boundary. This binary proves
//! the shapes Rust DESERIALIZES (`SidecarEvent::PermissionRequest`, the
//! durable-grant `PermissionScope`) and SERIALIZES (`SidecarCommand::
//! Permission{Response,Prepare,Abort,Commit}`). The sidecar twin is
//! `tests/unit/sidecar/permissions/permission-wire-contract.spec.ts`.
//!
//! A field added, renamed, or retyped on one side without the other fails
//! one of the two suites — that is the point.

use std::fs;
use std::path::PathBuf;

use orion_butler_lib::commands::permission::PermissionScope;
use orion_butler_lib::sidecar::events::SidecarEvent;
use orion_butler_lib::sidecar::SidecarCommand;

fn fixture(name: &str) -> serde_json::Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tests")
        .join("fixtures")
        .join("permission-wire")
        .join(name);
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("failed to read fixture {}: {e}", path.display()));
    serde_json::from_str(&raw)
        .unwrap_or_else(|e| panic!("fixture {} is not valid JSON: {e}", path.display()))
}

// ─── Node → Rust: permissionRequest event ────────────────────────────────────

#[test]
fn permission_request_fixture_deserializes_with_tool_id_and_access_mode() {
    let value = fixture("permission-request.event.json");
    let event: SidecarEvent = serde_json::from_value(value.clone())
        .expect("correlated permissionRequest fixture must deserialize");

    match &event {
        SidecarEvent::PermissionRequest {
            id,
            request_id,
            tool_id,
            tool_name,
            tool_key,
            server_name,
            project_path,
            access_mode,
            danger_level,
            conversation_id,
            ..
        } => {
            assert_eq!(id, "req-1");
            assert_eq!(request_id, "perm-1");
            assert_eq!(tool_id.as_deref(), Some("toolu_01"));
            assert_eq!(tool_name, "mcp__slack__send_message");
            assert_eq!(tool_key.as_deref(), Some("mcp__slack__send_message"));
            assert_eq!(server_name.as_deref(), Some("slack"));
            assert_eq!(project_path.as_deref(), Some("/workspace/project"));
            assert_eq!(access_mode.as_deref(), Some("sandboxed"));
            assert_eq!(danger_level, "medium");
            assert_eq!(conversation_id.as_deref(), Some("conv-1"));
        }
        other => panic!("expected PermissionRequest, got {other:?}"),
    }

    // Round trip: the Rust shape re-serializes to exactly the fixture, so a
    // silently-dropped or renamed field shows up as a diff, not a pass.
    assert_eq!(serde_json::to_value(&event).unwrap(), value);
}

#[test]
fn permission_request_path_obligation_fixture_carries_resource_obligations() {
    // #587 Phase C (D2): a local-filesystem prompt names every obligation
    // (capability + presented/resolved path) and the scopes the runtime
    // OFFERS — Phase C2 offers `once`, `project` and `global` (D2).
    let value = fixture("permission-request.path-obligation.event.json");
    let event: SidecarEvent = serde_json::from_value(value.clone())
        .expect("path-obligation permissionRequest fixture must deserialize");

    match &event {
        SidecarEvent::PermissionRequest {
            tool_name,
            tool_key,
            resource_obligations,
            ..
        } => {
            assert_eq!(tool_name, "pi-sandbox-write");
            assert_eq!(tool_key.as_deref(), Some("builtin::pi-sandbox-write"));
            let obligations = resource_obligations
                .as_ref()
                .expect("resourceObligations must be present");
            assert_eq!(obligations.len(), 1);
            assert_eq!(obligations[0].capability, "write");
            assert_eq!(obligations[0].presented_path, "/Users/me/Pictures/out.png");
            assert_eq!(obligations[0].resolved_path, "/Users/me/Pictures/out.png");
            assert_eq!(
                obligations[0].scopes,
                vec!["once".to_string(), "project".to_string(), "global".to_string()]
            );
            // C2 review: the runtime names the observed kind and the grant
            // targets it OFFERS; Rust never stats the path at click time.
            assert_eq!(obligations[0].kind.as_deref(), Some("file"));
            assert_eq!(
                obligations[0].targets,
                vec!["file".to_string(), "directory".to_string()]
            );
        }
        other => panic!("expected PermissionRequest, got {other:?}"),
    }

    assert_eq!(serde_json::to_value(&event).unwrap(), value);
}

#[test]
fn non_path_permission_requests_carry_no_resource_obligations() {
    for name in [
        "permission-request.event.json",
        "permission-request.null-conversation.event.json",
    ] {
        let event: SidecarEvent = serde_json::from_value(fixture(name)).unwrap();
        match event {
            SidecarEvent::PermissionRequest {
                resource_obligations,
                ..
            } => assert!(resource_obligations.is_none(), "{name}"),
            other => panic!("expected PermissionRequest, got {other:?}"),
        }
    }
}

#[test]
fn permission_request_fixture_with_null_conversation_and_tool_id_deserializes() {
    // B7: the sidecar emits `conversationId: null` for conversation-less
    // queries. A non-optional String silently dropped the whole event.
    let value = fixture("permission-request.null-conversation.event.json");
    let event: SidecarEvent = serde_json::from_value(value.clone())
        .expect("null conversationId / toolId must NOT drop the event");

    match &event {
        SidecarEvent::PermissionRequest {
            tool_id,
            tool_key,
            server_name,
            project_path,
            access_mode,
            conversation_id,
            ..
        } => {
            assert!(tool_id.is_none());
            assert_eq!(tool_key.as_deref(), Some("builtin::Bash"));
            assert!(server_name.is_none());
            assert!(project_path.is_none());
            assert_eq!(access_mode.as_deref(), Some("unrestricted"));
            assert!(conversation_id.is_none());
        }
        other => panic!("expected PermissionRequest, got {other:?}"),
    }

    assert_eq!(serde_json::to_value(&event).unwrap(), value);
}

#[test]
fn permission_request_without_the_additive_fields_still_deserializes() {
    // Protocol compatibility window: `toolId` and `accessMode` are additive.
    // A pre-Phase-A sidecar that omits them must still route (the routing
    // layer then rejects a missing access profile — that is its job, not
    // serde's).
    let mut value = fixture("permission-request.event.json");
    let object = value.as_object_mut().unwrap();
    object.remove("toolId");
    object.remove("accessMode");
    object.remove("conversationId");
    object.remove("resourceObligations");

    let event: SidecarEvent =
        serde_json::from_value(value).expect("additive fields must default when absent");
    match event {
        SidecarEvent::PermissionRequest {
            tool_id,
            access_mode,
            conversation_id,
            ..
        } => {
            assert!(tool_id.is_none());
            assert!(access_mode.is_none());
            assert!(conversation_id.is_none());
        }
        other => panic!("expected PermissionRequest, got {other:?}"),
    }
}

// ─── Rust → Node: permission commands ────────────────────────────────────────

#[test]
fn permission_response_commands_serialize_to_the_allowed_boolean_contract() {
    let allow = SidecarCommand::PermissionResponse {
        request_id: "perm-1".to_string(),
        allowed: true,
        message: None,
    };
    assert_eq!(
        serde_json::to_value(&allow).unwrap(),
        fixture("permission-response.allow.command.json")
    );

    let deny = SidecarCommand::PermissionResponse {
        request_id: "perm-1".to_string(),
        allowed: false,
        message: Some("User denied".to_string()),
    };
    assert_eq!(
        serde_json::to_value(&deny).unwrap(),
        fixture("permission-response.deny.command.json")
    );
}

#[test]
fn permission_prepare_abort_commit_commands_serialize_to_fixtures() {
    let prepare = SidecarCommand::PermissionPrepare {
        request_id: "perm-1".to_string(),
        id: "permission-prepare-1".to_string(),
    };
    assert_eq!(
        serde_json::to_value(&prepare).unwrap(),
        fixture("permission-prepare.command.json")
    );

    let abort = SidecarCommand::PermissionAbort {
        request_id: "perm-1".to_string(),
        id: "permission-abort-1".to_string(),
        prepare_token: "tok-1".to_string(),
    };
    assert_eq!(
        serde_json::to_value(&abort).unwrap(),
        fixture("permission-abort.command.json")
    );

    let commit = SidecarCommand::PermissionCommit {
        request_id: "perm-1".to_string(),
        allowed: true,
        message: None,
        id: "permission-commit-1".to_string(),
        prepare_token: "tok-1".to_string(),
    };
    assert_eq!(
        serde_json::to_value(&commit).unwrap(),
        fixture("permission-commit.command.json")
    );
}

#[test]
fn no_command_fixture_carries_the_never_produced_decision_field() {
    for name in [
        "permission-response.allow.command.json",
        "permission-response.deny.command.json",
        "permission-prepare.command.json",
        "permission-abort.command.json",
        "permission-commit.command.json",
    ] {
        let value = fixture(name);
        assert!(
            value.get("decision").is_none(),
            "{name} must not carry `decision` — the contract is the `allowed` boolean"
        );
    }
}

// ─── UI → Rust: durable-grant scope ──────────────────────────────────────────

#[test]
fn project_scope_fixture_deserializes_with_camel_case_project_path() {
    // B3: `rename_all` on the enum renames VARIANTS only; the UI sends
    // `projectPath`, so the variant FIELDS need `rename_all_fields`.
    let scope: PermissionScope = serde_json::from_value(fixture("permission-scope.project.json"))
        .expect("`Always allow in this project` payload must deserialize");
    match scope {
        PermissionScope::Project { project_path, target } => {
            assert_eq!(project_path, "/workspace/project");
            assert!(target.is_none());
        }
        other => panic!("expected Project scope, got {other:?}"),
    }
}

#[test]
fn global_scope_fixture_deserializes() {
    let scope: PermissionScope = serde_json::from_value(fixture("permission-scope.global.json"))
        .expect("`Always allow everywhere` payload must deserialize");
    assert!(matches!(scope, PermissionScope::Global { target: None }));
}

#[test]
fn path_grant_scope_fixture_carries_the_target() {
    // #587 Phase C2 (D2): a path prompt's durable scope names the grant target
    // (file | directory); the pending record derives the actual path.
    let scope: PermissionScope =
        serde_json::from_value(fixture("permission-scope.project-folder.json"))
            .expect("`Always allow this folder in this project` payload must deserialize");
    match scope {
        PermissionScope::Project { project_path, target } => {
            assert_eq!(project_path, "/workspace/project");
            assert_eq!(target.as_deref(), Some("directory"));
        }
        other => panic!("expected Project scope, got {other:?}"),
    }
}
