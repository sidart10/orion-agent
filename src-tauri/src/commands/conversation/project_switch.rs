use crate::db::DbState;
use crate::sidecar::registry::SidecarRegistry;
use crate::state::AppState;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::State;

const MAX_DURABLE_ID_BYTES: usize = 128;
const PROJECT_SWITCH_CALLER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const RUNTIME_KINDS: &[&str] = &["unknown", "legacy", "pi"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSwitchCommandError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl ProjectSwitchCommandError {
    fn new(code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retryable,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct ProjectSwitchSupervisionTimings {
    caller_timeout: std::time::Duration,
}

impl Default for ProjectSwitchSupervisionTimings {
    fn default() -> Self {
        Self {
            caller_timeout: PROJECT_SWITCH_CALLER_TIMEOUT,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SwitchConversationProjectArgs {
    pub conversation_id: String,
    pub target_project_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProjectSwitchSnapshot {
    conversation_id: String,
    project_id: Option<String>,
    conversation_type: String,
    session_index_type: String,
    runtime_kind: String,
    runtime_session_id: Option<String>,
    sdk_session_id: Option<String>,
    legacy_sdk_session_id: Option<String>,
}

#[derive(Debug)]
struct ConversationRow {
    project_id: Option<String>,
    conversation_type: String,
    runtime_kind: String,
    runtime_session_id: Option<String>,
    sdk_session_id: Option<String>,
    legacy_sdk_session_id: Option<String>,
}

fn is_safe_id(value: &str) -> bool {
    (1..=MAX_DURABLE_ID_BYTES).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn validate_project_switch_args(
    args: &SwitchConversationProjectArgs,
) -> Result<(), ProjectSwitchCommandError> {
    if !is_safe_id(&args.conversation_id) {
        return Err(ProjectSwitchCommandError::new(
            "INVALID_PROJECT_SWITCH_INPUT",
            "Conversation ID must be a safe durable identifier",
            false,
        ));
    }
    if args
        .target_project_id
        .as_deref()
        .is_some_and(|project_id| !is_safe_id(project_id))
    {
        return Err(ProjectSwitchCommandError::new(
            "INVALID_PROJECT_SWITCH_INPUT",
            "Target project ID must be a safe durable identifier",
            false,
        ));
    }
    Ok(())
}

fn load_project_switch_snapshot_with_connection(
    conn: &rusqlite::Connection,
    conversation_id: &str,
) -> Result<ProjectSwitchSnapshot, ProjectSwitchCommandError> {
    let conversation = conn
        .query_row(
            "SELECT project_id, type, runtime_kind, runtime_session_id, sdk_session_id, legacy_sdk_session_id
             FROM conversations
             WHERE id = ?1",
            params![conversation_id],
            |row| {
                Ok(ConversationRow {
                    project_id: row.get(0)?,
                    conversation_type: row.get(1)?,
                    runtime_kind: row.get(2)?,
                    runtime_session_id: row.get(3)?,
                    sdk_session_id: row.get(4)?,
                    legacy_sdk_session_id: row.get(5)?,
                })
            },
        )
        .optional()
        .map_err(|error| {
            ProjectSwitchCommandError::new(
                "PROJECT_SWITCH_DB_READ_FAILED",
                format!("Failed to load conversation state: {error}"),
                true,
            )
        })?
        .ok_or_else(|| {
            ProjectSwitchCommandError::new(
                "PROJECT_SWITCH_NOT_FOUND",
                format!("Conversation not found: {conversation_id}"),
                false,
            )
        })?;
    if !RUNTIME_KINDS.contains(&conversation.runtime_kind.as_str()) {
        return Err(ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_STATE_CORRUPT",
            format!(
                "Conversation {conversation_id} has invalid runtime kind {}",
                conversation.runtime_kind
            ),
            false,
        ));
    }
    let session_index_type: String = conn
        .query_row(
            "SELECT type FROM session_index WHERE conversation_id = ?1",
            params![conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| {
            ProjectSwitchCommandError::new(
                "PROJECT_SWITCH_DB_READ_FAILED",
                format!("Failed to load session index state: {error}"),
                true,
            )
        })?
        .ok_or_else(|| {
            ProjectSwitchCommandError::new(
                "PROJECT_SWITCH_STATE_CORRUPT",
                format!("Session index row missing for conversation {conversation_id}"),
                false,
            )
        })?;

    Ok(ProjectSwitchSnapshot {
        conversation_id: conversation_id.to_string(),
        project_id: conversation.project_id,
        conversation_type: conversation.conversation_type,
        session_index_type,
        runtime_kind: conversation.runtime_kind,
        runtime_session_id: conversation.runtime_session_id,
        sdk_session_id: conversation.sdk_session_id,
        legacy_sdk_session_id: conversation.legacy_sdk_session_id,
    })
}

fn load_project_switch_snapshot(
    db: &Arc<Mutex<rusqlite::Connection>>,
    conversation_id: &str,
) -> Result<ProjectSwitchSnapshot, ProjectSwitchCommandError> {
    let conn = db.lock().map_err(|_| {
        ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_DB_UNAVAILABLE",
            "Database temporarily unavailable",
            true,
        )
    })?;
    load_project_switch_snapshot_with_connection(&conn, conversation_id)
}

fn map_query_lease_error(error: &str) -> ProjectSwitchCommandError {
    if error.starts_with("QUERY_LEASE_CONFLICT:") {
        return ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_ACTIVE_QUERY",
            "Conversation already has an active query lease",
            true,
        );
    }
    ProjectSwitchCommandError::new("PROJECT_SWITCH_QUERY_UNAVAILABLE", error, true)
}

fn compare_snapshots(
    expected: &ProjectSwitchSnapshot,
    actual: &ProjectSwitchSnapshot,
) -> Result<(), ProjectSwitchCommandError> {
    if expected != actual {
        return Err(ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_CAS_CONFLICT",
            "Conversation state changed before project-switch commit",
            true,
        ));
    }
    Ok(())
}

fn apply_project_switch_cas(
    db: &Arc<Mutex<rusqlite::Connection>>,
    snapshot: &ProjectSwitchSnapshot,
    target_project_id: Option<&str>,
) -> Result<(), ProjectSwitchCommandError> {
    let mut conn = db.lock().map_err(|_| {
        ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_DB_UNAVAILABLE",
            "Database temporarily unavailable",
            true,
        )
    })?;
    let tx = conn.transaction().map_err(|error| {
        ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_DB_TRANSACTION_FAILED",
            format!("Failed to open project-switch transaction: {error}"),
            true,
        )
    })?;
    let current = load_project_switch_snapshot_with_connection(&tx, &snapshot.conversation_id)?;
    // #609 FM-A / #613 review: the same-project no-op verdict is decided HERE,
    // inside the transaction, against the CURRENT row — never from a snapshot
    // read outside it (a pre-lease snapshot check was a TOCTOU: a racing
    // switch could supersede the binding between read and return). Checked
    // before the CAS compare so a concurrent switch that already applied this
    // exact target reports idempotent success instead of a spurious conflict.
    if current.project_id.as_deref() == target_project_id {
        return Ok(());
    }
    compare_snapshots(snapshot, &current)?;

    let conversation_rows = tx
        .execute(
            r#"
            UPDATE conversations
            SET project_id = ?1,
                type = CASE
                    WHEN type = 'adhoc' AND ?1 IS NOT NULL THEN 'project'
                    WHEN type = 'project' AND ?1 IS NULL THEN 'adhoc'
                    ELSE type
                END
            WHERE id = ?2
            "#,
            params![target_project_id, &snapshot.conversation_id],
        )
        .map_err(|error| {
            ProjectSwitchCommandError::new(
                "PROJECT_SWITCH_DB_WRITE_FAILED",
                format!("Failed to update conversations row: {error}"),
                true,
            )
        })?;
    if conversation_rows != 1 {
        return Err(ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_CAS_CONFLICT",
            "Project-switch update did not affect exactly one conversation row",
            true,
        ));
    }

    let session_rows = tx
        .execute(
            r#"
            UPDATE session_index
            SET type = CASE
                    WHEN type = 'adhoc' AND ?1 IS NOT NULL THEN 'project'
                    WHEN type = 'project' AND ?1 IS NULL THEN 'adhoc'
                    ELSE type
                END
            WHERE conversation_id = ?2
            "#,
            params![target_project_id, &snapshot.conversation_id],
        )
        .map_err(|error| {
            ProjectSwitchCommandError::new(
                "PROJECT_SWITCH_DB_WRITE_FAILED",
                format!("Failed to update session_index row: {error}"),
                true,
            )
        })?;
    if session_rows != 1 {
        return Err(ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_CAS_CONFLICT",
            "Project-switch update did not affect exactly one session_index row",
            true,
        ));
    }

    tx.commit().map_err(|error| {
        ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_DB_COMMIT_FAILED",
            format!("Failed to commit project-switch transaction: {error}"),
            true,
        )
    })
}

async fn run_project_switch_core(
    registry: SidecarRegistry,
    db: Arc<Mutex<rusqlite::Connection>>,
    args: SwitchConversationProjectArgs,
) -> Result<(), ProjectSwitchCommandError> {
    validate_project_switch_args(&args)?;
    let snapshot = load_project_switch_snapshot(&db, &args.conversation_id)?;
    // #609 (owner decision 2026-08-19): a real project switch keeps the Pi
    // transcript — the `archivePiProjectSwitch` control is no longer dispatched
    // and `runtime_session_id` survives the CAS. The live-session cache
    // self-invalidates on the next turn because the authority fingerprint
    // (projectPath / executionCwd) changes, so the session resumes from its
    // JSONL under the new project context.
    //
    // #613 review: the switch is a pure dual-table SQLite flip, so it needs a
    // query lease only when a LIVE sidecar could interleave a turn with it.
    // No sidecar handle means no live query is possible — proceed lease-free
    // instead of booting a full Node host just to take-and-drop a lease (the
    // old spawn made an idle-conversation switch pay sidecar boot cost and
    // inherit spawn/quarantine failure modes for a local DB write). A sidecar
    // spawned between this check and the CAS is covered by the CAS itself:
    // any concurrent identity/project write surfaces as a retryable conflict.
    //
    // The same-project no-op (#609 FM-A) is decided inside the CAS
    // transaction — see `apply_project_switch_cas` — never from the snapshot
    // read above.
    let query_id = format!("project-switch-query-{}", uuid::Uuid::new_v4());
    let _lease_guard = match registry
        .acquire_query_lease(&args.conversation_id, &query_id)
        .await
    {
        Ok(guard) => Some(guard),
        Err(error) if error.starts_with("No sidecar for conversation") => None,
        Err(error) => return Err(map_query_lease_error(&error)),
    };
    apply_project_switch_cas(&db, &snapshot, args.target_project_id.as_deref())
}

async fn run_supervised_project_switch(
    registry: SidecarRegistry,
    db: Arc<Mutex<rusqlite::Connection>>,
    args: SwitchConversationProjectArgs,
    timings: ProjectSwitchSupervisionTimings,
) -> Result<(), ProjectSwitchCommandError> {
    let caller_deadline = tokio::time::Instant::now() + timings.caller_timeout;
    let (result_sender, result_receiver) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let result = run_project_switch_core(registry, db, args).await;
        let _ = result_sender.send(result);
    });

    match tokio::time::timeout_at(caller_deadline, result_receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_SUPERVISOR_INDETERMINATE",
            "Project-switch supervisor terminated unexpectedly",
            true,
        )),
        Err(_) => Err(ProjectSwitchCommandError::new(
            "PROJECT_SWITCH_CONTROL_INDETERMINATE",
            "Project-switch outcome is indeterminate",
            true,
        )),
    }
}

#[tauri::command]
pub async fn switch_conversation_project(
    db: State<'_, DbState>,
    app: State<'_, AppState>,
    args: SwitchConversationProjectArgs,
) -> Result<(), ProjectSwitchCommandError> {
    run_supervised_project_switch(
        app.sidecar_registry.clone(),
        Arc::clone(&db.conn),
        args,
        ProjectSwitchSupervisionTimings::default(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_project_switch_db() -> Arc<Mutex<rusqlite::Connection>> {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE conversations (
                id TEXT PRIMARY KEY,
                project_id TEXT,
                type TEXT NOT NULL,
                runtime_kind TEXT NOT NULL,
                runtime_session_id TEXT,
                sdk_session_id TEXT,
                legacy_sdk_session_id TEXT
            );
            CREATE TABLE session_index (
                conversation_id TEXT PRIMARY KEY,
                type TEXT NOT NULL
            );
            "#,
        )
        .unwrap();
        Arc::new(Mutex::new(conn))
    }

    fn insert_fixture_row(
        db: &Arc<Mutex<rusqlite::Connection>>,
        conversation_id: &str,
        runtime_kind: &str,
        runtime_session_id: Option<&str>,
        sdk_session_id: Option<&str>,
        legacy_sdk_session_id: Option<&str>,
        project_id: Option<&str>,
        conversation_type: &str,
        session_index_type: &str,
    ) {
        let conn = db.lock().unwrap();
        conn.execute(
            "INSERT INTO conversations (id, project_id, type, runtime_kind, runtime_session_id, sdk_session_id, legacy_sdk_session_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                conversation_id,
                project_id,
                conversation_type,
                runtime_kind,
                runtime_session_id,
                sdk_session_id,
                legacy_sdk_session_id
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session_index (conversation_id, type) VALUES (?1, ?2)",
            params![conversation_id, session_index_type],
        )
        .unwrap();
    }

    fn read_switch_row(
        db: &Arc<Mutex<rusqlite::Connection>>,
        conversation_id: &str,
    ) -> (
        Option<String>,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
    ) {
        let conn = db.lock().unwrap();
        conn.query_row(
            "SELECT c.project_id, c.type, c.runtime_kind, c.runtime_session_id, c.sdk_session_id,
                    c.legacy_sdk_session_id, si.type
             FROM conversations c
             JOIN session_index si ON si.conversation_id = c.id
             WHERE c.id = ?1",
            params![conversation_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .unwrap()
    }

    #[test]
    fn cas_preserves_runtime_identity_matrix_and_promotes_project_type() {
        let db = setup_project_switch_db();
        for runtime_kind in ["pi", "legacy", "unknown"] {
            let conversation_id = format!("conv_{runtime_kind}");
            insert_fixture_row(
                &db,
                &conversation_id,
                runtime_kind,
                Some("pi-runtime"),
                Some("sdk-compat"),
                Some("sdk-legacy"),
                None,
                "adhoc",
                "adhoc",
            );
            let snapshot = load_project_switch_snapshot(&db, &conversation_id).unwrap();
            apply_project_switch_cas(&db, &snapshot, Some("proj_target")).unwrap();
            let row = read_switch_row(&db, &conversation_id);
            assert_eq!(row.0.as_deref(), Some("proj_target"));
            assert_eq!(row.1, "project");
            assert_eq!(row.2, runtime_kind);
            // #609: the Pi transcript survives a real switch, so the runtime
            // identity is preserved (the old path nulled it).
            assert_eq!(row.3.as_deref(), Some("pi-runtime"));
            assert_eq!(row.4.as_deref(), Some("sdk-compat"));
            assert_eq!(row.5.as_deref(), Some("sdk-legacy"));
            assert_eq!(row.6, "project");
        }
    }

    #[test]
    fn cas_reverts_project_type_on_clear_without_touching_daily_sessions() {
        let db = setup_project_switch_db();
        insert_fixture_row(
            &db,
            "conv_project",
            "pi",
            Some("pi-runtime"),
            Some("sdk-compat"),
            Some("sdk-legacy"),
            Some("proj_old"),
            "project",
            "project",
        );
        let snapshot = load_project_switch_snapshot(&db, "conv_project").unwrap();
        apply_project_switch_cas(&db, &snapshot, None).unwrap();
        let row = read_switch_row(&db, "conv_project");
        assert_eq!(row.0, None);
        assert_eq!(row.1, "adhoc");
        assert_eq!(row.6, "adhoc");

        insert_fixture_row(
            &db,
            "conv_daily",
            "unknown",
            Some("pi-runtime"),
            None,
            None,
            Some("proj_old"),
            "daily",
            "daily",
        );
        let snapshot = load_project_switch_snapshot(&db, "conv_daily").unwrap();
        apply_project_switch_cas(&db, &snapshot, None).unwrap();
        let row = read_switch_row(&db, "conv_daily");
        assert_eq!(row.0, None);
        assert_eq!(row.1, "daily");
        assert_eq!(row.6, "daily");
    }

    #[test]
    fn cas_conflict_rolls_back_without_partial_dual_table_writes() {
        let db = setup_project_switch_db();
        insert_fixture_row(
            &db,
            "conv_conflict",
            "legacy",
            Some("pi-runtime"),
            Some("sdk-compat"),
            Some("sdk-legacy"),
            Some("proj_old"),
            "project",
            "project",
        );
        let snapshot = load_project_switch_snapshot(&db, "conv_conflict").unwrap();
        {
            let conn = db.lock().unwrap();
            conn.execute(
                "UPDATE conversations SET runtime_session_id = 'other-runtime' WHERE id = 'conv_conflict'",
                [],
            )
            .unwrap();
        }
        let error = apply_project_switch_cas(&db, &snapshot, Some("proj_new")).unwrap_err();
        assert_eq!(error.code, "PROJECT_SWITCH_CAS_CONFLICT");
        let row = read_switch_row(&db, "conv_conflict");
        assert_eq!(row.0.as_deref(), Some("proj_old"));
        assert_eq!(row.1, "project");
        assert_eq!(row.2, "legacy");
        assert_eq!(row.3.as_deref(), Some("other-runtime"));
        assert_eq!(row.4.as_deref(), Some("sdk-compat"));
        assert_eq!(row.5.as_deref(), Some("sdk-legacy"));
        assert_eq!(row.6, "project");
    }

    #[tokio::test]
    async fn same_project_switch_is_a_total_noop() {
        // #609 FM-A regression: manifest edits inside a project chat used to
        // re-dispatch a "switch" to the SAME project, which archived the live
        // Pi transcript and nulled runtime_session_id after almost every turn.
        let db = setup_project_switch_db();
        insert_fixture_row(
            &db,
            "conv_same",
            "pi",
            Some("pi-runtime"),
            Some("sdk-compat"),
            None,
            Some("proj_current"),
            "project",
            "project",
        );
        // No mock sidecar is inserted: with no handle the lease is skipped
        // (lease-if-live) and the no-op verdict is reached INSIDE the CAS
        // transaction — success here proves neither a spawn nor a lease is
        // required for the no-op.
        let registry = SidecarRegistry::new(4);
        run_supervised_project_switch(
            registry,
            Arc::clone(&db),
            SwitchConversationProjectArgs {
                conversation_id: "conv_same".to_string(),
                target_project_id: Some("proj_current".to_string()),
            },
            ProjectSwitchSupervisionTimings::default(),
        )
        .await
        .expect("same-project switch must no-op");

        let row = read_switch_row(&db, "conv_same");
        assert_eq!(row.0.as_deref(), Some("proj_current"));
        assert_eq!(row.1, "project");
        assert_eq!(row.3.as_deref(), Some("pi-runtime"));
        assert_eq!(row.6, "project");
    }

    #[tokio::test]
    async fn real_switch_succeeds_without_live_sidecar() {
        // #613 review: a project switch is a pure dual-table SQLite flip; a
        // cold/idle conversation (no sidecar handle) must not require a spawn
        // — the old get_or_spawn booted a full Node host just to hold a lease
        // and made the switch inherit spawn/quarantine failure modes.
        let db = setup_project_switch_db();
        insert_fixture_row(
            &db,
            "conv_cold",
            "pi",
            Some("pi-runtime"),
            Some("sdk-compat"),
            None,
            Some("proj_old"),
            "project",
            "project",
        );
        let registry = SidecarRegistry::new(4);
        run_supervised_project_switch(
            registry,
            Arc::clone(&db),
            SwitchConversationProjectArgs {
                conversation_id: "conv_cold".to_string(),
                target_project_id: Some("proj_new".to_string()),
            },
            ProjectSwitchSupervisionTimings::default(),
        )
        .await
        .expect("cold-conversation switch must succeed without a sidecar");

        let row = read_switch_row(&db, "conv_cold");
        assert_eq!(row.0.as_deref(), Some("proj_new"));
        assert_eq!(row.1, "project");
        // Transcript identity survives the real switch (#609 owner decision).
        assert_eq!(row.3.as_deref(), Some("pi-runtime"));
        assert_eq!(row.6, "project");
    }

    #[test]
    fn same_project_verdict_is_decided_in_transaction_not_from_stale_snapshot() {
        // #613 review (TOCTOU): the no-op verdict must come from the CURRENT
        // row inside the CAS transaction. A concurrent switch that already
        // moved the conversation to the requested target between snapshot and
        // commit reports idempotent success — never a spurious CAS conflict,
        // and never a write.
        let db = setup_project_switch_db();
        insert_fixture_row(
            &db,
            "conv_race",
            "pi",
            Some("pi-runtime"),
            Some("sdk-compat"),
            None,
            Some("proj_a"),
            "project",
            "project",
        );
        let snapshot = load_project_switch_snapshot(&db, "conv_race").unwrap();
        // Concurrent actor commits the SAME target this caller wants.
        {
            let conn = db.lock().unwrap();
            conn.execute(
                "UPDATE conversations SET project_id = 'proj_b' WHERE id = 'conv_race'",
                [],
            )
            .unwrap();
        }
        apply_project_switch_cas(&db, &snapshot, Some("proj_b"))
            .expect("already-at-target must be an idempotent no-op");
        let row = read_switch_row(&db, "conv_race");
        assert_eq!(row.0.as_deref(), Some("proj_b"));
        // And a DIFFERENT target after the concurrent move still CAS-conflicts.
        let error = apply_project_switch_cas(&db, &snapshot, Some("proj_c")).unwrap_err();
        assert_eq!(error.code, "PROJECT_SWITCH_CAS_CONFLICT");
    }

    #[tokio::test]
    async fn active_query_conflict_leaves_database_unchanged() {
        let db = setup_project_switch_db();
        insert_fixture_row(
            &db,
            "conv_busy",
            "pi",
            Some("pi-runtime"),
            Some("sdk-compat"),
            None,
            Some("proj_old"),
            "project",
            "project",
        );
        let registry = SidecarRegistry::new(4);
        let _receiver = registry.insert_mock_control_sidecar("conv_busy", 17).await;
        let _guard = registry
            .acquire_query_lease("conv_busy", "live-query")
            .await
            .unwrap();

        let error = run_supervised_project_switch(
            registry,
            Arc::clone(&db),
            SwitchConversationProjectArgs {
                conversation_id: "conv_busy".to_string(),
                target_project_id: Some("proj_new".to_string()),
            },
            ProjectSwitchSupervisionTimings::default(),
        )
        .await
        .unwrap_err();

        assert_eq!(error.code, "PROJECT_SWITCH_ACTIVE_QUERY");
        let row = read_switch_row(&db, "conv_busy");
        assert_eq!(row.0.as_deref(), Some("proj_old"));
        assert_eq!(row.3.as_deref(), Some("pi-runtime"));
        assert_eq!(row.6, "project");
    }
}
