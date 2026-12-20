//! Spec 9 Task 4B.2 production-core tests.

use orion_butler_lib::commands::session_lineage::{
    lineage_input_digest_test_vector, run_session_lineage_core,
    run_supervised_session_lineage_core, LineageControlRequest, LineageCoreRequest, LineageMode,
    LineageSupervisionTimings,
};
use orion_butler_lib::sidecar::SidecarRegistry;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tempfile::TempDir;

type SharedDb = Arc<Mutex<Connection>>;

fn setup_db() -> SharedDb {
    let connection = Connection::open_in_memory().expect("in-memory db");
    connection
        .execute_batch(
            r#"
            PRAGMA foreign_keys = ON;
            CREATE TABLE schema_migrations (
              version INTEGER PRIMARY KEY,
              applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE TABLE conversations (
              id TEXT PRIMARY KEY,
              title TEXT,
              sdk_session_id TEXT,
              runtime_session_id TEXT,
              runtime_kind TEXT NOT NULL DEFAULT 'unknown'
                CHECK (runtime_kind IN ('unknown','legacy','pi')),
              legacy_sdk_session_id TEXT,
              active_request_id TEXT,
              type TEXT NOT NULL,
              project_id TEXT,
              started_at TEXT NOT NULL,
              last_message_at TEXT,
              message_count INTEGER DEFAULT 0,
              context_summary TEXT,
              total_input_tokens INTEGER DEFAULT 0,
              total_output_tokens INTEGER DEFAULT 0,
              total_cost_usd TEXT,
              parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
              is_archived INTEGER NOT NULL DEFAULT 0,
              archived_at TEXT
            );
            CREATE TABLE session_index (
              id TEXT PRIMARY KEY,
              conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
              type TEXT NOT NULL,
              display_name TEXT NOT NULL,
              last_active TEXT NOT NULL,
              is_active INTEGER DEFAULT 1,
              tasks_completed INTEGER DEFAULT 0,
              captures_made INTEGER DEFAULT 0,
              tags TEXT DEFAULT '',
              parent_session_id TEXT REFERENCES session_index(id) ON DELETE SET NULL,
              transaction_id TEXT,
              provider TEXT NOT NULL DEFAULT 'claude_sdk',
              is_archived INTEGER NOT NULL DEFAULT 0,
              archived_at TEXT
            );
            CREATE TABLE messages (
              id TEXT PRIMARY KEY,
              conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
              role TEXT NOT NULL,
              content TEXT NOT NULL,
              created_at TEXT NOT NULL
            );
            CREATE TABLE para_projects (
              id TEXT PRIMARY KEY,
              path TEXT NOT NULL,
              external_path TEXT
            );
            "#,
        )
        .expect("base schema");
    connection
        .execute_batch(include_str!(
            "../../src/db/migrations/0062_session_lineage_operations_up.sql"
        ))
        .expect("0062 schema and guards");
    let trigger_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='session_lineage_operations'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(trigger_count, 4);
    Arc::new(Mutex::new(connection))
}

fn insert_source(
    db: &SharedDb,
    conversation_id: &str,
    session_id: &str,
    runtime_kind: &str,
    runtime_session_id: Option<&str>,
    project_id: Option<&str>,
) {
    let legacy_id = (runtime_kind == "legacy").then_some("legacy-sdk-id");
    let connection = db.lock().unwrap();
    connection
        .execute(
            "INSERT INTO conversations
             (id,sdk_session_id,runtime_session_id,runtime_kind,legacy_sdk_session_id,type,project_id,started_at)
             VALUES (?1,'forensic-sdk',?2,?3,?4,'adhoc',?5,'2026-07-21T00:00:00Z')",
            params![conversation_id, runtime_session_id, runtime_kind, legacy_id, project_id],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO session_index
             (id,conversation_id,type,display_name,last_active,provider)
             VALUES (?1,?2,'adhoc','Source','2026-07-21T00:00:00Z','pi')",
            params![session_id, conversation_id],
        )
        .unwrap();
}

fn insert_message(
    db: &SharedDb,
    conversation_id: &str,
    id: &str,
    role: &str,
    content: &str,
    at: &str,
) {
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO messages (id,conversation_id,role,content,created_at) VALUES (?1,?2,?3,?4,?5)",
            params![id, conversation_id, role, content, at],
        )
        .unwrap();
}

fn request(
    mode: LineageMode,
    sources: &[&str],
    target_session_id: &str,
    target_conversation_id: &str,
) -> LineageCoreRequest {
    LineageCoreRequest {
        mode,
        source_conversation_ids: sources.iter().map(|value| (*value).to_string()).collect(),
        target_session_id: target_session_id.to_string(),
        target_conversation_id: target_conversation_id.to_string(),
        display_name: None,
    }
}

fn success_response(
    control: &LineageControlRequest,
    action: &str,
    runtime_kind: &str,
    runtime_session_id: Option<&str>,
) -> Value {
    json!({
        "type": "sessionLineagePrepared",
        "id": control.control_request_id,
        "success": true,
        "executionOwnerConversationId": control.execution_owner_conversation_id,
        "processGeneration": "7",
        "action": action,
        "runtimeKind": runtime_kind,
        "runtimeSessionId": runtime_session_id,
        "inputDigest": control.expected_input_digest,
    })
}

fn safe_failure(control: &LineageControlRequest) -> Value {
    failure_response(
        control,
        "NO_CONTINUITY_SOURCE",
        "No valid continuity source was available",
    )
}

fn stored_legacy_artifact_path(
    app_data_dir: &Path,
    conversation_id: &str,
    cwd: &Path,
    legacy_sdk_session_id: &str,
) -> PathBuf {
    // Mirrors query/handler.mjs::_findSessionDir: the database stores the SDK
    // session id, while its durable transcript lives below the conversation's
    // isolated config directory and the SDK's encoded cwd directory.
    let encoded_cwd: String = cwd
        .to_string_lossy()
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character
            } else {
                '-'
            }
        })
        .collect();
    app_data_dir
        .join("sdk-sessions")
        .join(conversation_id)
        .join("projects")
        .join(encoded_cwd)
        .join(format!("{legacy_sdk_session_id}.jsonl"))
}

fn failure_response(control: &LineageControlRequest, code: &str, message: &str) -> Value {
    json!({
        "type": "sessionLineagePrepared",
        "id": control.control_request_id,
        "success": false,
        "executionOwnerConversationId": control.execution_owner_conversation_id,
        "processGeneration": "7",
        "code": code,
        "message": message,
    })
}

fn row_count(db: &SharedDb, table: &str, id: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table} WHERE id=?1");
    db.lock()
        .unwrap()
        .query_row(&sql, params![id], |row| row.get(0))
        .unwrap()
}

fn assert_send<T: Send>(value: T) -> T {
    value
}

async fn adopt_unknown_target(
    db: &SharedDb,
    active_vault: &Path,
    target_session_id: &str,
    target_conversation_id: &str,
    display_name: Option<&str>,
) -> LineageCoreRequest {
    insert_source(db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let mut core_request = request(
        LineageMode::Fork,
        &["conv-source"],
        target_session_id,
        target_conversation_id,
    );
    core_request.display_name = display_name.map(str::to_string);
    run_session_lineage_core(
        Arc::clone(db),
        core_request.clone(),
        active_vault.to_path_buf(),
        |control| async move { Ok(success_response(&control, "seeded", "unknown", None)) },
    )
    .await
    .unwrap();
    core_request
}

#[test]
fn rust_digest_matches_independent_node_json_stringify_vectors() {
    assert_eq!(
        lineage_input_digest_test_vector(
            "orion-vector",
            LineageMode::Fork,
            "conv-source",
            "unknown",
            None,
            "conv_target",
            "/orion/vector",
            "user",
            "hello",
            "conv-source",
        ),
        "06fac06b4701476b85c60b338591f6ce3a311f72d0fb9f1d3e9e9b9b7f1e0fed"
    );
    assert_eq!(
        lineage_input_digest_test_vector(
            "orion-vector",
            LineageMode::Fork,
            "conv-source",
            "unknown",
            None,
            "conv_target",
            "/tmp/用户/😀",
            "user",
            "你好 नमस्ते 😀 e\u{301} é|\"|\\|\n|\u{2028}|\u{2029}",
            "conv-source",
        ),
        "5d9916e19f82bed18c720611f78051f6c6fa3ec72780b7707a535eddafd224ba"
    );
    let utf16_boundary = format!("{}ab", "😀".repeat(999));
    assert_eq!(utf16_boundary.encode_utf16().count(), 2_000);
    assert_eq!(
        lineage_input_digest_test_vector(
            "orion-vector",
            LineageMode::Fork,
            "conv-source",
            "unknown",
            None,
            "conv_target",
            "/tmp/utf16-boundary",
            "user",
            &utf16_boundary,
            "conv-source",
        ),
        "12d7f76dae800e19bbb1b0e1a89f7a64e937774b85cebfa1b4649d0acab0f8fd"
    );
}

#[tokio::test]
async fn definite_sidecar_failure_keeps_pending_and_never_mutates_legacy_artifacts() {
    let db = setup_db();
    insert_source(
        &db,
        "conv-source",
        "orion-source",
        "legacy",
        Some("legacy-runtime-source"),
        None,
    );
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "hello",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let app_data = TempDir::new().unwrap();
    let legacy_sdk_session_id = "legacy-sdk-source";
    let legacy = stored_legacy_artifact_path(
        app_data.path(),
        "conv-source",
        home.path(),
        legacy_sdk_session_id,
    );
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    let legacy_bytes = b"{\"type\":\"user\",\"message\":\"legacy-bytes-must-survive\"}\n";
    std::fs::write(&legacy, legacy_bytes).unwrap();
    db.lock()
        .unwrap()
        .execute(
            "UPDATE conversations
             SET sdk_session_id=?1,legacy_sdk_session_id=?1
             WHERE id='conv-source'",
            params![legacy_sdk_session_id],
        )
        .unwrap();

    let future = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-fork-a",
            "conv_fork-a",
        ),
        home.path().to_path_buf(),
        |control| async move { Ok(safe_failure(&control)) },
    );
    let error = assert_send(future).await.unwrap_err();
    assert_eq!(error.code, "NO_CONTINUITY_SOURCE");
    assert!(!error.retryable);
    assert_eq!(row_count(&db, "conversations", "conv_fork-a"), 0);
    assert_eq!(row_count(&db, "session_index", "orion-fork-a"), 0);
    let status: String = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT status FROM session_lineage_operations WHERE operation_id='orion-fork-a'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "pending");
    let stored_legacy_id: String = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT legacy_sdk_session_id FROM conversations WHERE id='conv-source'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored_legacy_id, legacy_sdk_session_id);
    assert_eq!(
        stored_legacy_artifact_path(
            app_data.path(),
            "conv-source",
            home.path(),
            &stored_legacy_id,
        ),
        legacy
    );
    assert_eq!(std::fs::read(&legacy).unwrap(), legacy_bytes);

    let retry_result = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-fork-a",
            "conv_fork-a",
        ),
        home.path().to_path_buf(),
        |control| async move {
            Ok(success_response(
                &control,
                "cloned",
                "pi",
                Some("pi-fork-from-legacy"),
            ))
        },
    )
    .await
    .unwrap();
    assert_eq!(retry_result.session_id, "orion-fork-a");
    assert_eq!(std::fs::read(&legacy).unwrap(), legacy_bytes);
    let source_identity: (Option<String>, Option<String>, String) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT sdk_session_id,legacy_sdk_session_id,runtime_kind
             FROM conversations WHERE id='conv-source'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        source_identity,
        (
            Some(legacy_sdk_session_id.into()),
            Some(legacy_sdk_session_id.into()),
            "legacy".into(),
        )
    );
    let target_identity: (String, Option<String>, Option<String>, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT runtime_kind,runtime_session_id,sdk_session_id,legacy_sdk_session_id
             FROM conversations WHERE id='conv_fork-a'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        target_identity,
        ("pi".into(), Some("pi-fork-from-legacy".into()), None, None,)
    );
    let foreign_key_violations: i64 = db
        .lock()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(foreign_key_violations, 0);
}

#[tokio::test]
async fn clone_adopts_real_pi_identity_and_control_can_lock_the_database() {
    let db = setup_db();
    insert_source(
        &db,
        "conv-source",
        "orion-source",
        "pi",
        Some("pi-source"),
        None,
    );
    insert_message(
        &db,
        "conv-source",
        "m1",
        "assistant",
        "answer",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let callback_db = Arc::clone(&db);

    let result = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-fork-b",
            "conv_fork-b",
        ),
        home.path().to_path_buf(),
        move |control| async move {
            assert!(
                callback_db.try_lock().is_ok(),
                "DB guard crossed control await"
            );
            Ok(success_response(
                &control,
                "cloned",
                "pi",
                Some("pi-target-real"),
            ))
        },
    )
    .await
    .unwrap();
    assert_eq!(result.session_id, "orion-fork-b");
    assert_eq!(result.conversation_id, "conv_fork-b");
    let row: (String, Option<String>, Option<String>, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT runtime_kind,runtime_session_id,sdk_session_id,legacy_sdk_session_id
             FROM conversations WHERE id='conv_fork-b'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        row,
        ("pi".into(), Some("pi-target-real".into()), None, None)
    );
    let provider: String = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT provider FROM session_index WHERE id='orion-fork-b'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(provider, "pi");
    let source_identity: (String, Option<String>, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT runtime_kind,runtime_session_id,sdk_session_id
             FROM conversations WHERE id='conv-source'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        source_identity,
        (
            "pi".into(),
            Some("pi-source".into()),
            Some("forensic-sdk".into())
        )
    );
}

#[tokio::test]
async fn seed_adopts_unknown_null_and_adopted_retry_skips_control() {
    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "seed me",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let core_request = request(
        LineageMode::Merge,
        &["conv-source"],
        "orion-merge-a",
        "conv_merge-a",
    );
    run_session_lineage_core(
        Arc::clone(&db),
        core_request.clone(),
        home.path().to_path_buf(),
        |control| async move { Ok(success_response(&control, "seeded", "unknown", None)) },
    )
    .await
    .unwrap();

    let calls = Arc::new(AtomicUsize::new(0));
    let retry_calls = Arc::clone(&calls);
    let result = run_session_lineage_core(
        Arc::clone(&db),
        core_request,
        home.path().to_path_buf(),
        move |_control| async move {
            retry_calls.fetch_add(1, Ordering::SeqCst);
            panic!("adopted retry must not call control")
        },
    )
    .await
    .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert_eq!(result.session_id, "orion-merge-a");
    let identity: (String, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT runtime_kind,runtime_session_id FROM conversations WHERE id='conv_merge-a'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(identity, ("unknown".into(), None));
}

#[tokio::test]
async fn adopted_parent_foreign_keys_null_after_source_deletion_and_retry_stays_idempotent() {
    let db = setup_db();
    let home = TempDir::new().unwrap();
    let core_request = adopt_unknown_target(
        &db,
        home.path(),
        "orion-parent-null",
        "conv_parent-null",
        None,
    )
    .await;
    let before: (Option<String>, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT c.parent_conversation_id,s.parent_session_id
             FROM conversations c JOIN session_index s ON s.conversation_id=c.id
             WHERE c.id='conv_parent-null'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        before,
        (Some("conv-source".into()), Some("orion-source".into()))
    );

    db.lock()
        .unwrap()
        .execute("DELETE FROM conversations WHERE id='conv-source'", [])
        .unwrap();
    let after_delete: (Option<String>, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT c.parent_conversation_id,s.parent_session_id
             FROM conversations c JOIN session_index s ON s.conversation_id=c.id
             WHERE c.id='conv_parent-null'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(after_delete, (None, None));
    let durable_parents: (String, String) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT canonical_parent_conversation_id,canonical_parent_session_id
             FROM session_lineage_operations WHERE operation_id='orion-parent-null'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        durable_parents,
        ("conv-source".into(), "orion-source".into())
    );

    run_session_lineage_core(
        Arc::clone(&db),
        core_request,
        home.path().to_path_buf(),
        |_control| async { panic!("adopted retry dispatched after source deletion") },
    )
    .await
    .unwrap();
    let after_retry: (Option<String>, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT c.parent_conversation_id,s.parent_session_id
             FROM conversations c JOIN session_index s ON s.conversation_id=c.id
             WHERE c.id='conv_parent-null'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(after_retry, (None, None));
}

#[tokio::test]
async fn pending_retry_replays_exact_payload_after_source_mutation_and_deletion() {
    let db = setup_db();
    insert_source(
        &db,
        "conv-source",
        "orion-source",
        "pi",
        Some("pi-source"),
        None,
    );
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "original",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let core_request = request(
        LineageMode::Fork,
        &["conv-source"],
        "orion-fork-replay",
        "conv_fork-replay",
    );
    let captured = Arc::new(Mutex::new(None::<Value>));
    let first_capture = Arc::clone(&captured);
    run_session_lineage_core(
        Arc::clone(&db),
        core_request.clone(),
        home.path().to_path_buf(),
        move |control| async move {
            *first_capture.lock().unwrap() = Some(serde_json::to_value(&control.command).unwrap());
            Ok(safe_failure(&control))
        },
    )
    .await
    .unwrap_err();

    {
        let connection = db.lock().unwrap();
        connection
            .execute("UPDATE messages SET content='drifted'", [])
            .unwrap();
        connection
            .execute("DELETE FROM conversations WHERE id='conv-source'", [])
            .unwrap();
    }
    let retry_capture = Arc::clone(&captured);
    run_session_lineage_core(
        Arc::clone(&db),
        core_request,
        home.path().to_path_buf(),
        move |control| async move {
            let mut retry_command = serde_json::to_value(&control.command).unwrap();
            let mut first_command = retry_capture.lock().unwrap().clone().unwrap();
            assert_ne!(retry_command["id"], first_command["id"]);
            retry_command.as_object_mut().unwrap().remove("id");
            first_command.as_object_mut().unwrap().remove("id");
            assert_eq!(retry_command, first_command);
            Ok(success_response(&control, "existing", "unknown", None))
        },
    )
    .await
    .unwrap();
    let parents: (Option<String>, Option<String>) = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT c.parent_conversation_id,s.parent_session_id FROM conversations c
             JOIN session_index s ON s.conversation_id=c.id WHERE c.id='conv_fork-replay'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(parents, (None, None));
}

#[tokio::test]
async fn rejects_conflicting_target_reuse_partial_targets_and_malformed_journal() {
    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let first = request(
        LineageMode::Fork,
        &["conv-source"],
        "orion-fork-conflict",
        "conv_fork-conflict",
    );
    run_session_lineage_core(
        Arc::clone(&db),
        first,
        home.path().to_path_buf(),
        |control| async move { Ok(safe_failure(&control)) },
    )
    .await
    .unwrap_err();

    let error = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &["conv-source"],
            "orion-fork-conflict",
            "conv_other",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("conflict must fail before control") },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "LINEAGE_CONFLICT");

    db.lock()
        .unwrap()
        .execute_batch(
            "DROP TRIGGER trg_session_lineage_operations_request_immutable;
             UPDATE session_lineage_operations SET request_snapshot_digest=lower(hex(randomblob(32)));
             CREATE TRIGGER trg_session_lineage_operations_request_immutable
             BEFORE UPDATE OF mode,target_session_id,target_conversation_id,canonical_parent_session_id,
               canonical_parent_conversation_id,ordered_source_conversation_ids_json,
               ordered_source_conversation_ids_digest,source_snapshot_json,bounded_transcript_json,
               target_cwd,display_name,request_snapshot_digest,created_at
             ON session_lineage_operations BEGIN SELECT RAISE(ABORT,'immutable'); END;",
        )
        .unwrap();
    let malformed = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-fork-conflict",
            "conv_fork-conflict",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("malformed journal must fail before control") },
    )
    .await
    .unwrap_err();
    assert_eq!(malformed.code, "LINEAGE_JOURNAL_CORRUPT");

    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO conversations (id,type,started_at) VALUES ('conv_partial','adhoc','2026-07-21T00:00:00Z')",
            [],
        )
        .unwrap();
    let partial = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-partial",
            "conv_partial",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("partial target must fail before control") },
    )
    .await
    .unwrap_err();
    assert_eq!(partial.code, "LINEAGE_CONFLICT");
}

#[tokio::test]
async fn rejects_unsafe_ids_invalid_cardinality_target_sources_and_duplicate_mappings() {
    let home = TempDir::new().unwrap();
    let invalid_requests = vec![
        request(LineageMode::Fork, &[], "orion-fork-zero", "conv_fork-zero"),
        request(
            LineageMode::Fork,
            &["conv-a", "conv-b"],
            "orion-fork-two",
            "conv_fork-two",
        ),
        request(
            LineageMode::Merge,
            &[],
            "orion-merge-zero",
            "conv_merge-zero",
        ),
        request(
            LineageMode::Merge,
            &(0..41)
                .map(|index| format!("conv-{index}"))
                .collect::<Vec<_>>()
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            "orion-merge-41",
            "conv_merge-41",
        ),
        request(
            LineageMode::Fork,
            &["conv/source"],
            "orion-unsafe-source",
            "conv_unsafe-source",
        ),
        request(
            LineageMode::Fork,
            &["conv..source"],
            "orion-dot-source",
            "conv_dot-source",
        ),
        request(
            LineageMode::Fork,
            &["conv-target-source"],
            "orion-target-source",
            "conv-target-source",
        ),
        request(
            LineageMode::Fork,
            &["orion-target-session-source"],
            "orion-target-session-source",
            "conv_target-session-source",
        ),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion/unsafe",
            "conv_unsafe-target",
        ),
    ];
    for (index, core_request) in invalid_requests.into_iter().enumerate() {
        let error = run_session_lineage_core(
            setup_db(),
            core_request,
            home.path().to_path_buf(),
            |_control| async { panic!("invalid case {index} dispatched control") },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "INVALID_LINEAGE_INPUT", "case {index}");
    }

    let db = setup_db();
    let forty_sources = (0..40)
        .map(|index| format!("conv-cardinality-{index:02}"))
        .collect::<Vec<_>>();
    for (index, conversation_id) in forty_sources.iter().enumerate() {
        insert_source(
            &db,
            conversation_id,
            &format!("orion-cardinality-{index:02}"),
            "unknown",
            None,
            None,
        );
        insert_message(
            &db,
            conversation_id,
            &format!("m-cardinality-{index:02}"),
            "user",
            &format!("message-{index:02}"),
            "2026-07-21T00:00:01Z",
        );
    }
    let forty_refs = forty_sources.iter().map(String::as_str).collect::<Vec<_>>();
    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &forty_refs,
            "orion-merge-40",
            "conv_merge-40",
        ),
        home.path().to_path_buf(),
        |control| async move {
            let command = serde_json::to_value(&control.command).unwrap();
            assert_eq!(command["sources"].as_array().unwrap().len(), 40);
            assert_eq!(command["transcript"].as_array().unwrap().len(), 40);
            Ok(success_response(&control, "seeded", "unknown", None))
        },
    )
    .await
    .unwrap();

    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO session_index
             (id,conversation_id,type,display_name,last_active,provider)
             VALUES ('orion-source-duplicate','conv-source','adhoc','Duplicate',
                     '2026-07-21T00:00:00Z','pi')",
            [],
        )
        .unwrap();
    let error = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-duplicate-map",
            "conv_duplicate-map",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("duplicate source mapping dispatched control") },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "INVALID_LINEAGE_INPUT");

    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO conversations (id,type,started_at)
             VALUES ('orion-cross-target','adhoc','2026-07-21T00:00:00Z')",
            [],
        )
        .unwrap();
    let error = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-cross-target",
            "conv_cross-target",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("cross-occupied target dispatched control") },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "LINEAGE_CONFLICT");
}

#[tokio::test]
async fn durable_id_grammar_rejects_control_unicode_and_overlong_before_journal() {
    let home = TempDir::new().unwrap();
    let invalid_targets = [
        "orion-bad\0target".to_string(),
        "orion-bad target".to_string(),
        "orion:bad-target".to_string(),
        "orion-café-target".to_string(),
        "x".repeat(129),
    ];
    for (index, invalid_target) in invalid_targets.into_iter().enumerate() {
        let db = setup_db();
        insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
        insert_message(
            &db,
            "conv-source",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let error = run_session_lineage_core(
            Arc::clone(&db),
            request(
                LineageMode::Fork,
                &["conv-source"],
                &invalid_target,
                &format!("conv-valid-{index}"),
            ),
            home.path().to_path_buf(),
            move |_control| async move { panic!("invalid target case {index} dispatched") },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "INVALID_LINEAGE_INPUT", "case {index}");
        let journal_rows: i64 = db
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM session_lineage_operations",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(journal_rows, 0, "case {index}");
    }

    let db = setup_db();
    insert_source(&db, "conv-café", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-café",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let error = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-café"],
            "orion-valid-target",
            "conv_valid-target",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("invalid source dispatched") },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "INVALID_LINEAGE_INPUT");
    let journal_rows: i64 = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM session_lineage_operations
             WHERE operation_id='orion-valid-target'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(journal_rows, 0);

    let serialized = serde_json::to_value(&error).unwrap();
    assert_eq!(
        serialized,
        json!({
            "code": "INVALID_LINEAGE_INPUT",
            "message": "Lineage source IDs must be safe and distinct",
            "mode": "fork",
            "targetSessionId": "orion-valid-target",
            "targetConversationId": "conv_valid-target",
            "retryable": false,
        })
    );
}

#[tokio::test]
async fn durable_id_grammar_accepts_the_128_byte_ascii_boundary() {
    let db = setup_db();
    let home = TempDir::new().unwrap();
    let source_conversation = format!("c{}", "a".repeat(127));
    let source_session = format!("s{}", "b".repeat(127));
    let target_session = format!("t{}", "c".repeat(127));
    let target_conversation = format!("u{}", "d".repeat(127));
    insert_source(
        &db,
        &source_conversation,
        &source_session,
        "unknown",
        None,
        None,
    );
    insert_message(
        &db,
        &source_conversation,
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let error = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &[&source_conversation],
            &target_session,
            &target_conversation,
        ),
        home.path().to_path_buf(),
        |control| async move { Ok(safe_failure(&control)) },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "NO_CONTINUITY_SOURCE");
    let journal_rows: i64 = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM session_lineage_operations WHERE operation_id=?1",
            params![target_session],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(journal_rows, 1);
}

#[tokio::test]
async fn pending_retry_reuses_omitted_display_name_and_rejects_explicit_mismatch() {
    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let mut initial = request(
        LineageMode::Fork,
        &["conv-source"],
        "orion-display",
        "conv_display",
    );
    initial.display_name = Some("Original display".into());
    run_session_lineage_core(
        Arc::clone(&db),
        initial,
        home.path().to_path_buf(),
        |control| async move { Ok(safe_failure(&control)) },
    )
    .await
    .unwrap_err();
    let journal_display: String = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT display_name FROM session_lineage_operations
             WHERE operation_id='orion-display'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(journal_display, "Original display");

    let mut mismatch = request(
        LineageMode::Fork,
        &["conv-source"],
        "orion-display",
        "conv_display",
    );
    mismatch.display_name = Some("Different display".into());
    let error = run_session_lineage_core(
        Arc::clone(&db),
        mismatch,
        home.path().to_path_buf(),
        |_control| async { panic!("display mismatch dispatched control") },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "LINEAGE_CONFLICT");

    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-display",
            "conv_display",
        ),
        home.path().to_path_buf(),
        |control| async move { Ok(success_response(&control, "seeded", "unknown", None)) },
    )
    .await
    .unwrap();
    let adopted_display: String = db
        .lock()
        .unwrap()
        .query_row(
            "SELECT display_name FROM session_index WHERE id='orion-display'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(adopted_display, "Original display");
}

#[tokio::test]
async fn adopted_retry_rejects_missing_cross_duplicate_or_mutated_target_state_before_control() {
    let home = TempDir::new().unwrap();
    let mutations = [
        "DELETE FROM session_index WHERE id='orion-adopted'",
        "UPDATE session_index SET provider='claude_sdk' WHERE id='orion-adopted'",
        "UPDATE conversations SET runtime_kind='pi',runtime_session_id='unexpected' WHERE id='conv_adopted'",
        "UPDATE conversations SET parent_conversation_id=NULL WHERE id='conv_adopted'",
        "INSERT INTO conversations (id,type,started_at) VALUES ('orion-adopted','adhoc','2026-07-21T00:00:00Z')",
        "INSERT INTO session_index
         (id,conversation_id,type,display_name,last_active,provider)
         VALUES ('conv_adopted','conv-source','adhoc','Cross','2026-07-21T00:00:00Z','pi')",
        "INSERT INTO session_index
         (id,conversation_id,type,display_name,last_active,provider)
         VALUES ('orion-adopted-extra','conv_adopted','adhoc','Extra','2026-07-21T00:00:00Z','pi')",
    ];
    for (index, mutation) in mutations.into_iter().enumerate() {
        let db = setup_db();
        let core_request = adopt_unknown_target(
            &db,
            home.path(),
            "orion-adopted",
            "conv_adopted",
            Some("Adopted"),
        )
        .await;
        db.lock().unwrap().execute_batch(mutation).unwrap();
        let error = run_session_lineage_core(
            Arc::clone(&db),
            core_request,
            home.path().to_path_buf(),
            move |_control| async move { panic!("corruption case {index} dispatched control") },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "LINEAGE_JOURNAL_CORRUPT", "case {index}");
        assert!(!error.retryable);
    }
}

#[tokio::test]
async fn adopted_retry_recomputes_and_rejects_valid_shape_sidecar_digest_corruption() {
    let db = setup_db();
    let home = TempDir::new().unwrap();
    let core_request = adopt_unknown_target(
        &db,
        home.path(),
        "orion-digest-corrupt",
        "conv_digest-corrupt",
        None,
    )
    .await;
    db.lock()
        .unwrap()
        .execute_batch(
            "DROP TRIGGER trg_session_lineage_operations_adoption_immutable;
             UPDATE session_lineage_operations
             SET sidecar_input_digest='0000000000000000000000000000000000000000000000000000000000000000'
             WHERE operation_id='orion-digest-corrupt';",
        )
        .unwrap();
    let error = run_session_lineage_core(
        Arc::clone(&db),
        core_request,
        home.path().to_path_buf(),
        |_control| async { panic!("corrupt adopted digest dispatched control") },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "LINEAGE_JOURNAL_CORRUPT");
}

#[tokio::test]
async fn malformed_or_mismatched_sidecar_responses_are_indeterminate() {
    let home = TempDir::new().unwrap();
    for (index, mutate) in [
        "id",
        "owner",
        "generation-zero",
        "generation-text",
        "generation-leading-zero",
        "generation-numeric",
        "digest",
        "pairing",
        "extra",
    ]
    .iter()
    .enumerate()
    {
        let db = setup_db();
        insert_source(
            &db,
            "conv-source",
            "orion-source",
            "pi",
            Some("pi-source"),
            None,
        );
        insert_message(
            &db,
            "conv-source",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let error = run_session_lineage_core(
            Arc::clone(&db),
            request(
                LineageMode::Fork,
                &["conv-source"],
                &format!("orion-bad-{index}"),
                &format!("conv_bad-{index}"),
            ),
            home.path().to_path_buf(),
            move |control| async move {
                let mut response = success_response(&control, "cloned", "pi", Some("pi-target"));
                match *mutate {
                    "id" => response["id"] = json!("wrong"),
                    "owner" => response["executionOwnerConversationId"] = json!("wrong"),
                    "generation-zero" => response["processGeneration"] = json!("0"),
                    "generation-text" => response["processGeneration"] = json!("abc"),
                    "generation-leading-zero" => response["processGeneration"] = json!("01"),
                    "generation-numeric" => response["processGeneration"] = json!(7),
                    "digest" => response["inputDigest"] = json!("A".repeat(64)),
                    "pairing" => response["runtimeSessionId"] = Value::Null,
                    "extra" => response["unexpected"] = json!(true),
                    _ => unreachable!(),
                }
                Ok(response)
            },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "LINEAGE_CONTROL_INDETERMINATE", "case {mutate}");
        assert!(error.retryable);
    }
}

#[tokio::test]
async fn attested_sidecar_and_transport_failures_have_truthful_retryability() {
    let home = TempDir::new().unwrap();
    let typed_cases = [
        ("LINEAGE_PREPARATION_BUSY", true),
        ("LINEAGE_UNAVAILABLE", true),
        ("NO_CONTINUITY_SOURCE", false),
        ("CORRUPT_LINEAGE_TARGET", false),
        ("INVALID_LINEAGE_INPUT", false),
        ("LINEAGE_TARGET_CONFLICT", false),
        ("LINEAGE_OWNER_MISMATCH", false),
        ("LINEAGE_PROCESS_GENERATION_MISSING", false),
        ("LINEAGE_STAGE_UNAVAILABLE", false),
        ("LINEAGE_CLONE_FAILED", false),
        ("LINEAGE_PREPARATION_FAILED", false),
    ];
    for (index, (code, retryable)) in typed_cases.into_iter().enumerate() {
        let db = setup_db();
        insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
        insert_message(
            &db,
            "conv-source",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let error =
            run_session_lineage_core(
                Arc::clone(&db),
                request(
                    LineageMode::Fork,
                    &["conv-source"],
                    &format!("orion-retry-{index}"),
                    &format!("conv_retry-{index}"),
                ),
                home.path().to_path_buf(),
                move |control| async move {
                    Ok(failure_response(&control, code, "Attested safe failure"))
                },
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, code, "case {code}");
        assert_eq!(error.retryable, retryable, "case {code}");
    }

    for (index, (transport_error, expected_code, retryable)) in [
        (
            "LINEAGE_TARGET_LIVE: target runtime exists",
            "LINEAGE_TARGET_LIVE",
            true,
        ),
        (
            "CONTROL_UNAVAILABLE: source runtime unavailable",
            "CONTROL_UNAVAILABLE",
            true,
        ),
        (
            "CONTROL_INDETERMINATE: response channel closed",
            "LINEAGE_CONTROL_INDETERMINATE",
            true,
        ),
        (
            "LINEAGE_INVALID_TARGET: source equals target",
            "INVALID_LINEAGE_INPUT",
            false,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let db = setup_db();
        insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
        insert_message(
            &db,
            "conv-source",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let error = run_session_lineage_core(
            Arc::clone(&db),
            request(
                LineageMode::Fork,
                &["conv-source"],
                &format!("orion-transport-{index}"),
                &format!("conv_transport-{index}"),
            ),
            home.path().to_path_buf(),
            move |_control| async move { Err(transport_error.to_string()) },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, expected_code, "case {transport_error}");
        assert_eq!(error.retryable, retryable, "case {transport_error}");
    }
}

#[tokio::test]
async fn pi_source_integrity_failures_cross_node_rust_boundary_as_exact_terminal_errors() {
    let home = TempDir::new().unwrap();
    for (index, (code, message)) in [
        ("CORRUPT_PI_SOURCE", "Pi lineage source is corrupt"),
        (
            "PI_RUNTIME_ID_MISMATCH",
            "Pi runtime identity does not match the lineage source",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let db = setup_db();
        insert_source(
            &db,
            "conv-source",
            "orion-source",
            "pi",
            Some("pi-source"),
            None,
        );
        insert_message(
            &db,
            "conv-source",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let error = run_session_lineage_core(
            Arc::clone(&db),
            request(
                LineageMode::Fork,
                &["conv-source"],
                &format!("orion-source-integrity-{index}"),
                &format!("conv_source-integrity-{index}"),
            ),
            home.path().to_path_buf(),
            move |control| async move { Ok(failure_response(&control, code, message)) },
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, code);
        assert_eq!(error.message, message);
        assert!(!error.retryable);
    }
}

#[tokio::test]
async fn db_failure_after_prepare_can_retry_with_existing_sidecar_receipt() {
    let db = setup_db();
    insert_source(
        &db,
        "conv-source",
        "orion-source",
        "pi",
        Some("pi-source"),
        None,
    );
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let core_request = request(
        LineageMode::Fork,
        &["conv-source"],
        "orion-fork-db",
        "conv_fork-db",
    );
    let trigger_db = Arc::clone(&db);
    let error = run_session_lineage_core(
        Arc::clone(&db),
        core_request.clone(),
        home.path().to_path_buf(),
        move |control| async move {
            trigger_db
                .lock()
                .unwrap()
                .execute_batch(
                    "CREATE TRIGGER fail_lineage_adoption BEFORE INSERT ON conversations
                 WHEN NEW.id='conv_fork-db' BEGIN SELECT RAISE(ABORT,'native secret'); END;",
                )
                .unwrap();
            Ok(success_response(&control, "cloned", "pi", Some("pi-db")))
        },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "LINEAGE_ADOPTION_INDETERMINATE");
    assert!(!error.message.contains("native secret"));
    db.lock()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_lineage_adoption;")
        .unwrap();

    run_session_lineage_core(
        Arc::clone(&db),
        core_request,
        home.path().to_path_buf(),
        |control| async move { Ok(success_response(&control, "existing", "pi", Some("pi-db"))) },
    )
    .await
    .unwrap();
    assert_eq!(row_count(&db, "conversations", "conv_fork-db"), 1);
}

#[tokio::test]
async fn validates_all_sources_builds_fair_deterministic_bounded_transcript_and_cwd() {
    let db = setup_db();
    let home = TempDir::new().unwrap();
    let para = home.path().join("para");
    let external = home.path().join("external");
    std::fs::create_dir_all(&para).unwrap();
    std::fs::create_dir_all(&external).unwrap();
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO para_projects (id,path,external_path) VALUES ('project-a',?1,?2)",
            params![
                para.join("_meta.yaml").to_string_lossy(),
                external.to_string_lossy()
            ],
        )
        .unwrap();
    insert_source(&db, "conv-a", "orion-a", "unknown", None, Some("project-a"));
    insert_source(&db, "conv-b", "orion-b", "legacy", Some("pi-b"), None);
    let long = format!("{}tail", "😀".repeat(1_100));
    insert_message(
        &db,
        "conv-a",
        "a-old",
        "user",
        "a-old",
        "2026-07-21T00:00:01Z",
    );
    insert_message(
        &db,
        "conv-a",
        "a-new",
        "assistant",
        &long,
        "2026-07-21T00:00:03Z",
    );
    insert_message(
        &db,
        "conv-b",
        "b-new",
        "user",
        "b-new",
        "2026-07-21T00:00:02Z",
    );
    insert_message(
        &db,
        "conv-b",
        "b-hidden",
        "tool",
        "hidden",
        "2026-07-21T00:00:04Z",
    );
    let seen = Arc::new(Mutex::new(None::<Value>));
    let callback_seen = Arc::clone(&seen);
    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &["conv-a", "conv-b"],
            "orion-merge-fair",
            "conv_merge-fair",
        ),
        home.path().to_path_buf(),
        move |control| async move {
            let command = serde_json::to_value(&control.command).unwrap();
            *callback_seen.lock().unwrap() = Some(command);
            Ok(success_response(&control, "seeded", "unknown", None))
        },
    )
    .await
    .unwrap();
    let command = seen.lock().unwrap().clone().unwrap();
    assert_eq!(
        command["targetCwd"],
        json!(std::fs::canonicalize(&external).unwrap())
    );
    let transcript = command["transcript"].as_array().unwrap();
    assert_eq!(transcript.len(), 3);
    assert!(transcript.iter().any(|turn| turn["content"]
        .as_str()
        .unwrap()
        .contains("conversation:conv-a")));
    assert!(transcript.iter().any(|turn| turn["content"]
        .as_str()
        .unwrap()
        .contains("conversation:conv-b")));
    assert!(transcript
        .iter()
        .all(|turn| turn["content"].as_str().unwrap().encode_utf16().count() <= 2_000));
    assert!(transcript.iter().any(|turn| turn["content"]
        .as_str()
        .unwrap()
        .ends_with("... [truncated]")));

    let duplicate = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &["conv-a", "conv-a"],
            "orion-dupe",
            "conv_dupe",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("invalid sources must fail before control") },
    )
    .await
    .unwrap_err();
    assert_eq!(duplicate.code, "INVALID_LINEAGE_INPUT");

    insert_source(&db, "conv-empty", "orion-empty", "unknown", None, None);
    let empty = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &["conv-a", "conv-empty"],
            "orion-empty-target",
            "conv_empty-target",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("empty merge source must fail before control") },
    )
    .await
    .unwrap_err();
    assert_eq!(empty.code, "INVALID_LINEAGE_INPUT");
}

#[tokio::test]
async fn true_merge_tie_breaking_is_deterministic_bounded_and_represents_each_source() {
    let db = setup_db();
    let home = TempDir::new().unwrap();
    insert_source(&db, "conv-a", "orion-a", "unknown", None, None);
    insert_source(&db, "conv-b", "orion-b", "unknown", None, None);
    for index in 0..25 {
        insert_message(
            &db,
            "conv-a",
            &format!("a{index:02}"),
            "user",
            &format!("a{index:02}"),
            "2026-07-21T00:00:01Z",
        );
        insert_message(
            &db,
            "conv-b",
            &format!("b{index:02}"),
            "assistant",
            &format!("b{index:02}"),
            "2026-07-21T00:00:01Z",
        );
    }
    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &["conv-a", "conv-b"],
            "orion-merge-ties",
            "conv_merge-ties",
        ),
        home.path().to_path_buf(),
        |control| async move {
            let command = serde_json::to_value(&control.command).unwrap();
            let transcript = command["transcript"].as_array().unwrap();
            assert_eq!(transcript.len(), 40);
            let contents = transcript
                .iter()
                .map(|turn| turn["content"].as_str().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(contents.first().unwrap().lines().last(), Some("a10"));
            assert_eq!(contents[14].lines().last(), Some("a24"));
            assert_eq!(contents[15].lines().last(), Some("b00"));
            assert_eq!(contents.last().unwrap().lines().last(), Some("b24"));
            assert!(contents[..15]
                .iter()
                .all(|content| content.starts_with("[source:00 conversation:conv-a]")));
            assert!(contents[15..]
                .iter()
                .all(|content| content.starts_with("[source:01 conversation:conv-b]")));
            Ok(success_response(&control, "seeded", "unknown", None))
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn invalid_external_project_path_falls_back_to_meta_or_index_parent_directory() {
    let home = TempDir::new().unwrap();
    for (index, file_name) in ["_meta.yaml", "index.md"].into_iter().enumerate() {
        let db = setup_db();
        let para = home.path().join(format!("para-{index}"));
        std::fs::create_dir_all(&para).unwrap();
        let unavailable_external = home.path().join(format!("missing-{index}"));
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO para_projects (id,path,external_path) VALUES ('project-a',?1,?2)",
                params![
                    para.join(file_name).to_string_lossy(),
                    unavailable_external.to_string_lossy()
                ],
            )
            .unwrap();
        insert_source(
            &db,
            "conv-source",
            "orion-source",
            "unknown",
            None,
            Some("project-a"),
        );
        insert_message(
            &db,
            "conv-source",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let expected = std::fs::canonicalize(&para).unwrap();
        run_session_lineage_core(
            Arc::clone(&db),
            request(
                LineageMode::Fork,
                &["conv-source"],
                &format!("orion-para-{index}"),
                &format!("conv_para-{index}"),
            ),
            home.path().to_path_buf(),
            move |control| async move {
                let command = serde_json::to_value(&control.command).unwrap();
                assert_eq!(Path::new(command["targetCwd"].as_str().unwrap()), expected);
                Ok(success_response(&control, "seeded", "unknown", None))
            },
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn legacy_relative_para_path_resolves_under_active_vault_not_process_cwd() {
    let db = setup_db();
    let home = TempDir::new().unwrap();
    let active_vault = home.path().join("vault");
    let project_dir = active_vault.join("Projects/demo");
    std::fs::create_dir_all(&project_dir).unwrap();
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO para_projects (id,path,external_path)
             VALUES ('project-relative','Projects/demo','missing-external')",
            [],
        )
        .unwrap();
    insert_source(
        &db,
        "conv-relative",
        "orion-relative",
        "unknown",
        None,
        Some("project-relative"),
    );
    insert_message(
        &db,
        "conv-relative",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let expected = std::fs::canonicalize(&project_dir).unwrap();
    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-relative"],
            "orion-relative-target",
            "conv_relative-target",
        ),
        active_vault,
        move |control| async move {
            let command = serde_json::to_value(&control.command).unwrap();
            let actual = Path::new(command["targetCwd"].as_str().unwrap());
            assert_eq!(actual, expected);
            assert_ne!(actual, std::env::current_dir().unwrap());
            Ok(success_response(&control, "seeded", "unknown", None))
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn historical_orion_project_prefixes_and_manifests_anchor_to_active_vault() {
    let active_vault = TempDir::new().unwrap();
    let unique = format!("lineage-historical-{}", uuid::Uuid::new_v4());
    let expected_project = active_vault.path().join("Projects").join(&unique);
    std::fs::create_dir_all(&expected_project).unwrap();

    // A real directory at the process-relative interpretation is bait: no DB
    // project path may resolve from process cwd.
    let process_bait = std::env::current_dir()
        .unwrap()
        .join("Orion")
        .join("Projects")
        .join(&unique);
    std::fs::create_dir_all(&process_bait).unwrap();
    struct RemoveBait(PathBuf);
    impl Drop for RemoveBait {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _remove_bait = RemoveBait(process_bait.clone());

    for (index, stored_path) in [
        format!("Orion/Projects/{unique}"),
        format!("Orion/Projects/{unique}/_meta.yaml"),
        format!("~/Orion/Projects/{unique}"),
        format!("~/Orion/Projects/{unique}/index.md"),
    ]
    .into_iter()
    .enumerate()
    {
        let db = setup_db();
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO para_projects (id,path,external_path)
                 VALUES ('project-historical',?1,NULL)",
                params![stored_path],
            )
            .unwrap();
        insert_source(
            &db,
            "conv-historical",
            "orion-historical",
            "unknown",
            None,
            Some("project-historical"),
        );
        insert_message(
            &db,
            "conv-historical",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let expected = std::fs::canonicalize(&expected_project).unwrap();
        let bait = std::fs::canonicalize(&process_bait).unwrap();
        run_session_lineage_core(
            Arc::clone(&db),
            request(
                LineageMode::Fork,
                &["conv-historical"],
                &format!("orion-historical-target-{index}"),
                &format!("conv_historical-target-{index}"),
            ),
            active_vault.path().to_path_buf(),
            move |control| async move {
                let command = serde_json::to_value(&control.command).unwrap();
                let actual = Path::new(command["targetCwd"].as_str().unwrap());
                assert_eq!(actual, expected);
                assert_ne!(actual, bait);
                Ok(success_response(&control, "seeded", "unknown", None))
            },
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn linked_project_with_unusable_paths_falls_back_to_canonical_active_vault() {
    let db = setup_db();
    let active_vault = TempDir::new().unwrap();
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO para_projects (id,path,external_path)
             VALUES ('project-fallback','missing-para','relative-external')",
            [],
        )
        .unwrap();
    insert_source(
        &db,
        "conv-fallback",
        "orion-fallback",
        "unknown",
        None,
        Some("project-fallback"),
    );
    insert_message(
        &db,
        "conv-fallback",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let expected = std::fs::canonicalize(active_vault.path()).unwrap();
    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-fallback"],
            "orion-fallback-target",
            "conv_fallback-target",
        ),
        active_vault.path().to_path_buf(),
        move |control| async move {
            let command = serde_json::to_value(&control.command).unwrap();
            assert_eq!(Path::new(command["targetCwd"].as_str().unwrap()), expected);
            Ok(success_response(&control, "seeded", "unknown", None))
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn leading_tilde_external_path_expands_from_os_home_only() {
    let db = setup_db();
    let home_root = dirs::home_dir().expect("OS home directory");
    let external = tempfile::Builder::new()
        .prefix("orion-lineage-tilde-")
        .tempdir_in(&home_root)
        .unwrap();
    let external_name = external.path().file_name().unwrap().to_string_lossy();
    let stored_external = format!("~/{external_name}");
    let active_vault = TempDir::new().unwrap();
    db.lock()
        .unwrap()
        .execute(
            "INSERT INTO para_projects (id,path,external_path)
             VALUES ('project-tilde','missing-para',?1)",
            params![stored_external],
        )
        .unwrap();
    insert_source(
        &db,
        "conv-tilde",
        "orion-tilde",
        "unknown",
        None,
        Some("project-tilde"),
    );
    insert_message(
        &db,
        "conv-tilde",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let expected = std::fs::canonicalize(external.path()).unwrap();
    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-tilde"],
            "orion-tilde-target",
            "conv_tilde-target",
        ),
        active_vault.path().to_path_buf(),
        move |control| async move {
            let command = serde_json::to_value(&control.command).unwrap();
            assert_eq!(Path::new(command["targetCwd"].as_str().unwrap()), expected);
            Ok(success_response(&control, "seeded", "unknown", None))
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn non_leading_home_tilde_forms_are_not_expanded_or_process_relative() {
    let active_vault = TempDir::new().unwrap();
    for (index, external_path) in ["~some-user/project", "nested/~/project"]
        .into_iter()
        .enumerate()
    {
        let db = setup_db();
        let relative_para = format!("Projects/tilde-{index}");
        let para = active_vault.path().join(&relative_para);
        std::fs::create_dir_all(&para).unwrap();
        db.lock()
            .unwrap()
            .execute(
                "INSERT INTO para_projects (id,path,external_path)
                 VALUES ('project-tilde-invalid',?1,?2)",
                params![relative_para, external_path],
            )
            .unwrap();
        insert_source(
            &db,
            "conv-tilde-invalid",
            "orion-tilde-invalid",
            "unknown",
            None,
            Some("project-tilde-invalid"),
        );
        insert_message(
            &db,
            "conv-tilde-invalid",
            "m1",
            "user",
            "content",
            "2026-07-21T00:00:01Z",
        );
        let expected = std::fs::canonicalize(&para).unwrap();
        run_session_lineage_core(
            Arc::clone(&db),
            request(
                LineageMode::Fork,
                &["conv-tilde-invalid"],
                &format!("orion-tilde-invalid-{index}"),
                &format!("conv_tilde-invalid-{index}"),
            ),
            active_vault.path().to_path_buf(),
            move |control| async move {
                let command = serde_json::to_value(&control.command).unwrap();
                assert_eq!(Path::new(command["targetCwd"].as_str().unwrap()), expected);
                Ok(success_response(&control, "seeded", "unknown", None))
            },
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn active_vault_fallback_is_injected_and_never_uses_process_cwd() {
    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let active_vault = TempDir::new().unwrap();
    let expected = std::fs::canonicalize(active_vault.path()).unwrap();
    run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-vault",
            "conv_vault",
        ),
        active_vault.path().to_path_buf(),
        move |control| async move {
            let command = serde_json::to_value(&control.command).unwrap();
            assert_eq!(Path::new(command["targetCwd"].as_str().unwrap()), expected);
            assert_ne!(
                Path::new(command["targetCwd"].as_str().unwrap()),
                std::env::current_dir().unwrap()
            );
            Ok(success_response(&control, "seeded", "unknown", None))
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn production_registry_adapter_holds_target_reservation_through_adoption_and_releases() {
    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let registry = SidecarRegistry::new(2);
    let registry_during_control = registry.clone();
    run_supervised_session_lineage_core(
        registry.clone(),
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-reserved-adapter",
            "conv_reserved-adapter",
        ),
        home.path().to_path_buf(),
        LineageSupervisionTimings::default(),
        move |control, _terminal_timeout| {
            let registry = registry_during_control.clone();
            async move {
                let error = registry
                    .reserve_lineage_target("conv_reserved-adapter")
                    .await
                    .unwrap_err();
                assert!(error.starts_with("LINEAGE_PREPARATION_BUSY:"));
                Ok(success_response(&control, "seeded", "unknown", None))
            }
        },
    )
    .await
    .unwrap();
    assert_eq!(row_count(&db, "conversations", "conv_reserved-adapter"), 1);
    let released = registry
        .reserve_lineage_target("conv_reserved-adapter")
        .await
        .unwrap();
    released.release().await;
}

#[tokio::test]
async fn production_registry_adapter_rejects_source_equal_target_before_reservation() {
    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let registry = SidecarRegistry::new(2);
    let error = run_supervised_session_lineage_core(
        registry.clone(),
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-invalid-reservation",
            "conv-source",
        ),
        home.path().to_path_buf(),
        LineageSupervisionTimings::default(),
        |_control, _terminal_timeout| async { panic!("source-equal-target dispatched") },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "INVALID_LINEAGE_INPUT");
    let reservation = registry
        .reserve_lineage_target("conv-source")
        .await
        .unwrap();
    reservation.release().await;
}

#[tokio::test]
async fn concurrent_identical_calls_converge_and_different_reuse_conflicts() {
    let db = setup_db();
    insert_source(
        &db,
        "conv-source",
        "orion-source",
        "pi",
        Some("pi-source"),
        None,
    );
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let exact = request(
        LineageMode::Fork,
        &["conv-source"],
        "orion-concurrent",
        "conv_concurrent",
    );
    let first = run_session_lineage_core(
        Arc::clone(&db),
        exact.clone(),
        home.path().to_path_buf(),
        |control| async move {
            Ok(success_response(
                &control,
                "cloned",
                "pi",
                Some("pi-concurrent"),
            ))
        },
    );
    let second = run_session_lineage_core(
        Arc::clone(&db),
        exact,
        home.path().to_path_buf(),
        |control| async move {
            Ok(success_response(
                &control,
                "existing",
                "pi",
                Some("pi-concurrent"),
            ))
        },
    );
    let (left, right) = tokio::join!(first, second);
    assert!(left.is_ok(), "{left:?}");
    assert!(right.is_ok(), "{right:?}");
    assert_eq!(row_count(&db, "conversations", "conv_concurrent"), 1);
    assert_eq!(row_count(&db, "session_index", "orion-concurrent"), 1);

    let differing = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &["conv-source"],
            "orion-concurrent",
            "conv_other",
        ),
        home.path().to_path_buf(),
        |_control| async { panic!("conflicting reuse must not dispatch") },
    )
    .await
    .unwrap_err();
    assert_eq!(differing.code, "LINEAGE_CONFLICT");
}

#[tokio::test]
async fn concurrent_different_requests_for_one_target_dispatch_once_and_conflict() {
    let db = setup_db();
    insert_source(&db, "conv-source", "orion-source", "unknown", None, None);
    insert_message(
        &db,
        "conv-source",
        "m1",
        "user",
        "content",
        "2026-07-21T00:00:01Z",
    );
    let home = TempDir::new().unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let first_calls = Arc::clone(&calls);
    let second_calls = Arc::clone(&calls);
    let first = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Fork,
            &["conv-source"],
            "orion-racing-target",
            "conv_racing-one",
        ),
        home.path().to_path_buf(),
        move |control| async move {
            first_calls.fetch_add(1, Ordering::SeqCst);
            Ok(safe_failure(&control))
        },
    );
    let second = run_session_lineage_core(
        Arc::clone(&db),
        request(
            LineageMode::Merge,
            &["conv-source"],
            "orion-racing-target",
            "conv_racing-two",
        ),
        home.path().to_path_buf(),
        move |control| async move {
            second_calls.fetch_add(1, Ordering::SeqCst);
            Ok(safe_failure(&control))
        },
    );
    let (left, right) = tokio::join!(first, second);
    let mut codes = vec![left.unwrap_err().code, right.unwrap_err().code];
    codes.sort();
    assert_eq!(
        codes,
        vec![
            "LINEAGE_CONFLICT".to_string(),
            "NO_CONTINUITY_SOURCE".to_string()
        ]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}
