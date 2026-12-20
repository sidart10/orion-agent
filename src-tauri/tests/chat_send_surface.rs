const CHAT_COMMANDS: &str = include_str!("../src/commands/chat.rs");
const DB_MODULE: &str = include_str!("../src/db/mod.rs");
const ACTIVE_DATABASE_PUBLICATION_MODULE: &str =
    include_str!("../src/db/active_database_publication.rs");
const SIDECAR_REGISTRY: &str = include_str!("../src/sidecar/registry/mod.rs");
const SIDECAR_TYPES: &str = include_str!("../src/sidecar/types.rs");
const TAURI_ENTRYPOINT: &str = include_str!("../src/lib.rs");
const FRONTEND_CHAT_COMMANDS: &str = include_str!("../../src/lib/ipc/chat-commands.ts");

#[test]
fn legacy_chat_send_is_not_a_tauri_ingress() {
    assert!(!CHAT_COMMANDS.contains("pub async fn chat_send("));
    assert!(!TAURI_ENTRYPOINT.contains("commands::chat_send,"));
    assert!(!FRONTEND_CHAT_COMMANDS.contains("invoke('chat_send'"));
}

#[test]
fn send_message_owns_the_only_query_lease_ingress() {
    assert!(CHAT_COMMANDS.contains("pub async fn send_message("));
    assert!(CHAT_COMMANDS.contains(".acquire_query_lease(&conversation_id, &request_id)"));
    assert!(CHAT_COMMANDS.contains("if !query_guard.newly_acquired()"));
    assert!(CHAT_COMMANDS.contains("query_guard.release().await"));
    assert!(CHAT_COMMANDS.contains("query_guard.disarm()"));
}

#[test]
fn send_message_binds_policy_authority_after_query_lease_acquisition() {
    let lease = CHAT_COMMANDS
        .find(".acquire_query_lease(&conversation_id, &request_id)")
        .expect("query lease acquisition");
    let authority = CHAT_COMMANDS
        .find("let run_policy_context = load_chat_policy_authority(")
        .expect("run policy authority construction");
    let send = CHAT_COMMANDS
        .find("SidecarCommand::Query {")
        .expect("query command send");

    assert!(
        lease < authority,
        "process generation must be bound after lease acquisition"
    );
    assert!(
        authority < send,
        "authority must be bound before query serialization"
    );
    assert!(CHAT_COMMANDS.contains("query_guard.lease().process_generation,"));
    // #587 Phase C2: the generation covers tool rules AND path grants.
    assert!(CHAT_COMMANDS.contains("compute_rule_generation(&tool_access_rules, &path_grants)"));
}

#[test]
fn profile_bound_query_reserves_then_sends_without_await_under_standard_locks() {
    let spawn = CHAT_COMMANDS
        .find(".get_or_spawn_with_window(&conversation_id, window.clone())")
        .expect("sidecar pre-spawn");
    let lease = CHAT_COMMANDS
        .find(".acquire_query_lease(&conversation_id, &request_id)")
        .expect("query lease acquisition");
    let reserve = CHAT_COMMANDS
        .find(".reserve_query_command(&conversation_id, query_guard.lease())")
        .expect("owned command permit reservation");
    let stable = CHAT_COMMANDS
        .find("db.with_stable_active_connection_then(")
        .expect("stable active connection gate");
    let serialize = CHAT_COMMANDS[stable..]
        .find("serde_json::to_string(&SidecarCommand::Query {")
        .map(|offset| stable + offset)
        .expect("query serialization under profile gate");
    let fulfill = CHAT_COMMANDS[serialize..]
        .find("command_permit.send_if_pending(payload)")
        .map(|offset| serialize + offset)
        .expect("synchronous reserved-permit fulfillment");
    let gate_end = CHAT_COMMANDS[fulfill..]
        .find("let dispatched = match result")
        .map(|offset| fulfill + offset)
        .expect("post-gate error handling");

    assert!(spawn < lease && lease < reserve && reserve < stable);
    assert!(stable < serialize && serialize < fulfill && fulfill < gate_end);
    assert!(
        !CHAT_COMMANDS[stable..gate_end].contains(".await"),
        "profile/connection locks must never span an async wait"
    );
    assert!(SIDECAR_REGISTRY.contains("pub(crate) async fn reserve_query_command"));
    assert!(SIDECAR_REGISTRY.contains(".reserve_owned()"));
    assert!(SIDECAR_REGISTRY.contains("handle.query_dispatch_authority(lease)?"));
}

#[test]
fn reconnect_excludes_profile_dispatch_from_publication_through_connection_swap() {
    let reconnect = DB_MODULE
        .find("pub fn reconnect(&self, db_path: &str)")
        .expect("DbState reconnect");
    let body = &DB_MODULE[reconnect..];
    let prepare = body
        .find("prepare_verified_active_connection(db_path)")
        .expect("verified candidate preparation");
    let gate = body
        .find("ACTIVE_DB_DISPATCH_GATE")
        .expect("exclusive dispatch gate");
    let swap = body
        .find("std::mem::replace(&mut *guard, new_conn)")
        .expect("rollback-capable connection install");
    let publish = body
        .find("commit_verified_active_db_publication(&guard, publication, &_dispatch_guard)")
        .expect("fallible verified publication commit");
    let rollback = body
        .find("*guard = old_conn")
        .expect("old connection rollback");
    let repair = body
        .find("schema::ensure_memory_tables(&guard)")
        .expect("memory schema repair");

    assert!(
        prepare < gate && gate < swap && swap < publish && publish < rollback && rollback < repair
    );
    assert!(body[gate..swap].contains(".write()"));
    assert!(body[gate..swap]
        .contains("connection_matches_candidate_authority(&new_conn, &publication)"));
    assert!(body[publish..repair].contains("return Err(error)"));
    let commit = DB_MODULE
        .find("fn commit_verified_active_db_publication(")
        .expect("verified publication commit");
    let commit_body = &DB_MODULE[commit..];
    let reserve = commit_body
        .find("let profile_generation = state.reserve_generation()?;")
        .expect("monotonic generation reservation");
    let verify = commit_body
        .find("if !connection_matches_candidate_authority(conn, &candidate)")
        .expect("candidate verification");
    let reject = commit_body[verify..]
        .find("return Err(invalid_active_db_path(&candidate_path));")
        .map(|offset| verify + offset)
        .expect("candidate rejection");
    let environment = commit_body
        .find("std::env::set_var(\"ORION_DB_PATH\", &candidate_path);")
        .expect("environment compatibility projection");
    let current = commit_body
        .find("state.current = Some(PublishedActiveDatabaseAuthority")
        .expect("authoritative publication assignment");
    let success = commit_body
        .find("Ok(envelope)")
        .expect("successful publication return");
    assert!(reserve < verify);
    assert!(verify < reject && reject < environment && environment < current && current < success);
    assert!(!commit_body[current..success].contains('?'));
    assert!(!commit_body[current..success].contains("return Err"));
    let publication_module_declarations = DB_MODULE
        .lines()
        .filter(|line| {
            line.trim()
                .ends_with("mod active_database_publication;")
        })
        .collect::<Vec<_>>();
    assert_eq!(
        publication_module_declarations,
        vec!["mod active_database_publication;"]
    );
    assert!(ACTIVE_DATABASE_PUBLICATION_MODULE
        .contains("pub(super) static ACTIVE_DATABASE_AUTHORITY:"));
    assert!(ACTIVE_DATABASE_PUBLICATION_MODULE
        .contains("#[cfg(test)]\npub(super) fn snapshot_for_test("));
    assert!(DB_MODULE.contains(
        "#[cfg(test)]\nuse active_database_publication::{snapshot_for_test, ActiveDatabasePublicationState};"
    ));
    let getter = DB_MODULE
        .find("pub fn get_active_db_path() -> Result<String, String> {")
        .expect("active database path getter");
    let getter_end = DB_MODULE[getter..]
        .find("/// Database configuration constants")
        .map(|offset| getter + offset)
        .expect("end of active database path getter");
    let getter_body = &DB_MODULE[getter..getter_end];
    let publication_lock = getter_body
        .find("ACTIVE_DATABASE_AUTHORITY")
        .expect("publication lock");
    let current = getter_body
        .find("guard.current.as_ref()")
        .expect("current publication lookup");
    let published_path = getter_body
        .find("published.envelope.authority.database_path.clone()")
        .expect("published authority path");
    let environment_fallback = getter_body
        .find("std::env::var(\"ORION_DB_PATH\")")
        .expect("legacy environment fallback");
    assert!(
        publication_lock < current
            && current < published_path
            && published_path < environment_fallback
    );

    let stable = DB_MODULE
        .find("pub(crate) fn with_stable_active_connection_then")
        .expect("stable production connection method");
    let reconnect = DB_MODULE[stable..]
        .find("pub fn reconnect(&self, db_path: &str)")
        .map(|offset| stable + offset)
        .expect("reconnect after stable connection method");
    let stable_body = &DB_MODULE[stable..reconnect];
    let shared_gate = stable_body
        .find("ACTIVE_DB_DISPATCH_GATE")
        .expect("shared dispatch gate");
    let connection_lock = stable_body
        .find("let conn = self\n            .conn\n            .lock()")
        .expect("connection lock");
    assert!(shared_gate < connection_lock);
    assert!(stable_body[shared_gate..connection_lock].contains(".read()"));
}

#[test]
fn chat_cancel_resolves_the_registry_owned_query() {
    assert!(CHAT_COMMANDS.contains("state: State<'_, AppState>"));
    assert!(CHAT_COMMANDS.contains("state.sidecar_registry.cancel_owned_query(&request_id).await"));
}

#[test]
fn legacy_history_bounds_after_shared_unicode_trim() {
    assert!(CHAT_COMMANDS.contains("LEGACY_HISTORY_BOUNDARY_WHITESPACE"));
    assert!(CHAT_COMMANDS.contains("SUBSTR(TRIM(content, ?2), 1, ?3) AS content"));
    assert!(CHAT_COMMANDS.contains("LEGACY_HISTORY_MAX_CONTENT_CODE_POINTS as i64"));
}

#[test]
fn legacy_history_attests_canonical_conversation_identity_before_messages() {
    let identity = CHAT_COMMANDS
        .find("SELECT sdk_session_id, runtime_kind, runtime_session_id, legacy_sdk_session_id")
        .expect("canonical conversation membership query");
    let membership_filter = CHAT_COMMANDS[identity..]
        .find("WHERE id = ?1")
        .map(|offset| identity + offset)
        .expect("canonical conversation membership filter");
    let messages = CHAT_COMMANDS
        .find("FROM messages")
        .expect("bounded message history query");
    assert!(identity < membership_filter && membership_filter < messages);
    assert!(CHAT_COMMANDS.contains("identity_status: \"authoritative\".to_string()"));
    assert!(CHAT_COMMANDS.contains("runtime_kind: authoritative_runtime_kind"));
}

#[test]
fn cancellation_and_reserved_send_share_atomic_dispatch_state() {
    assert!(SIDECAR_REGISTRY.contains("ReservedQueryCommand"));
    assert!(SIDECAR_REGISTRY.contains("QueryDispatchState::Pending"));
    assert!(SIDECAR_REGISTRY.contains("QueryDispatchState::Dispatched"));
    assert!(SIDECAR_REGISTRY.contains("QueryDispatchState::Cancelled"));
    assert!(CHAT_COMMANDS.contains("command_permit.send_if_pending(payload)"));
    assert!(!CHAT_COMMANDS.contains("command_permit.send(payload)"));
}

#[test]
fn project_identity_workspace_and_external_authorization_share_the_active_profile_gate() {
    let stable = CHAT_COMMANDS
        .find("db.with_stable_active_connection_then(")
        .expect("stable active-profile snapshot");
    let project = CHAT_COMMANDS[stable..]
        .find("validate_project_path_for_active_profile(")
        .map(|offset| stable + offset)
        .expect("project validation against active profile");
    let uid = CHAT_COMMANDS[stable..]
        .find("crate::commands::auth::get_firebase_uid()")
        .map(|offset| stable + offset)
        .expect("profile identity captured under gate");
    let identity = CHAT_COMMANDS[stable..]
        .find("legacy_history_fallback_from_connection(")
        .map(|offset| stable + offset)
        .expect("legacy authority mint under gate");
    let send = CHAT_COMMANDS[stable..]
        .find("serde_json::to_string(&SidecarCommand::Query {")
        .map(|offset| stable + offset)
        .expect("query serialization under gate");

    assert!(stable < project && stable < uid);
    assert!(project < identity && uid < identity && identity < send);
    assert!(CHAT_COMMANDS.contains("para_is_known_external_path_with_connection(conn"));
    assert!(
        !CHAT_COMMANDS.contains("crate::commands::para::para_is_known_external_path(path.clone())")
    );
}

#[test]
fn boot_database_authority_is_not_published_before_verified_construction() {
    let db_path = TAURI_ENTRYPOINT
        .find("let db_path = app_data_dir.join(db::config::DB_FILENAME);")
        .expect("boot database path derivation");
    let construction = TAURI_ENTRYPOINT[db_path..]
        .find("DbState::new(db_path.to_str().unwrap_or(\"orion.db\"))")
        .map(|offset| db_path + offset)
        .expect("verified DbState construction");

    assert!(
        !TAURI_ENTRYPOINT[db_path..construction].contains("ORION_DB_PATH"),
        "only successful DbState construction may publish database authority"
    );
}

#[test]
fn every_interactive_query_carries_generic_database_authority() {
    assert!(SIDECAR_TYPES.contains("pub struct ActiveDatabaseAuthority"));
    assert!(SIDECAR_TYPES.contains("pub struct DatabaseFileIdentityV1"));
    assert!(
        SIDECAR_TYPES.contains("pub active_database_authority: Option<ActiveDatabaseAuthority>")
    );
    assert!(CHAT_COMMANDS.contains(
        "active_database_authority: Some(active_database_publication.authority.clone())"
    ));
    assert!(CHAT_COMMANDS.contains("active_database_publication.authority.database_path"));
}

#[test]
fn query_payload_is_final_verified_before_synchronous_enqueue() {
    assert!(DB_MODULE.contains("pub(crate) fn with_stable_active_connection_then"));
    let stable = CHAT_COMMANDS
        .find("db.with_stable_active_connection_then(")
        .expect("prepare/final-verify/commit database gate");
    let serialize = CHAT_COMMANDS[stable..]
        .find("serde_json::to_string(&SidecarCommand::Query {")
        .map(|offset| stable + offset)
        .expect("payload prepared under stable authority");
    let commit = CHAT_COMMANDS[serialize..]
        .find("|payload| command_permit.send_if_pending(payload)")
        .map(|offset| serialize + offset)
        .expect("synchronous enqueue commit closure");
    assert!(stable < serialize && serialize < commit);

    let db_method = DB_MODULE
        .find("pub(crate) fn with_stable_active_connection_then")
        .expect("stable prepare/commit API");
    let db_body = &DB_MODULE[db_method..];
    let prepared = db_body
        .find("let prepared = prepare(")
        .expect("prepare phase");
    let final_verify = db_body[prepared..]
        .find("connection_matches_published_authority")
        .map(|offset| prepared + offset)
        .expect("final authority verification");
    let commit_call = db_body[final_verify..]
        .find("commit(prepared)")
        .map(|offset| final_verify + offset)
        .expect("commit phase");
    assert!(prepared < final_verify && final_verify < commit_call);
}
