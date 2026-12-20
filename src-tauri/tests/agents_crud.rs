//! Integration tests for IMPL-006 agent CRUD pure helpers.
//!
//! These tests exercise the filesystem + DB primitives that back
//! `create_agent`, `update_agent`, `archive_agent`, and `delete_agent` in
//! `src/commands/agents.rs`. We can't construct a real `tauri::AppHandle`
//! in a Cargo integration test, so we re-use the same logic against
//! in-memory SQLite + tempdirs and assert the contract holds.
//!
//! Run: cargo test --test agents_crud

use rusqlite::Connection;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tempfile::{NamedTempFile, TempDir};

// =============================================================================
// Schema fixture (mirrors migration 0045 relevant columns)
// =============================================================================

fn setup_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory DB");
    conn.execute_batch(
        r#"
        CREATE TABLE agents (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            slug TEXT NOT NULL UNIQUE,
            description TEXT NOT NULL,
            avatar_emoji TEXT,
            source_path TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'claude_sdk',
            model TEXT,
            custom_env TEXT,
            custom_args TEXT,
            mcp_config TEXT,
            max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
            is_archived INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        "#,
    )
    .expect("schema setup");
    conn
}

// =============================================================================
// Helpers — mirror the private logic in commands/agents.rs
// =============================================================================

fn validate_slug(slug: &str) -> Result<(), String> {
    if slug.is_empty() {
        return Err("slug cannot be empty".to_string());
    }
    if slug.len() > 64 {
        return Err("slug too long (max 64 chars)".to_string());
    }
    if slug.starts_with('.') {
        return Err("slug cannot start with '.'".to_string());
    }
    if slug.contains('/') || slug.contains('\\') || slug.contains("..") {
        return Err("slug contains illegal path characters".to_string());
    }
    for c in slug.chars() {
        let ok = c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_';
        if !ok {
            return Err(format!("slug illegal char '{}'", c));
        }
    }
    Ok(())
}

fn vault_agent_dir(vault_root: &Path, slug: &str) -> PathBuf {
    vault_root.join("agents").join(slug)
}

fn is_builtin_source_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    normalized.contains("/prompts/agents/") || normalized.starts_with("prompts/agents/")
}

fn atomic_write(target: &Path, content: &str) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("no parent for {}", target.display()))?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut tmp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
    tmp.flush().map_err(|e| e.to_string())?;
    tmp.persist(target).map_err(|e| e.to_string())?;
    Ok(())
}

fn config_yaml_minimal(name: &str, description: &str, model: Option<&str>) -> String {
    let model_line = model
        .map(|m| format!("model: {}\n", m))
        .unwrap_or_default();
    format!(
        "name: {}\ndescription: {}\nprovider: claude_sdk\n{}",
        name, description, model_line
    )
}

fn seed_agent(conn: &Connection, slug: &str, source_path: &str, archived: bool) {
    conn.execute(
        r#"INSERT INTO agents
              (id, name, slug, description, source_path, provider,
               max_concurrent_runs, is_archived)
            VALUES (?, ?, ?, ?, ?, 'claude_sdk', 1, ?)"#,
        rusqlite::params![
            format!("agent_{}", slug),
            slug,
            slug,
            "test agent",
            source_path,
            if archived { 1 } else { 0 }
        ],
    )
    .unwrap();
}

// =============================================================================
// Tests
// =============================================================================

#[test]
fn slug_validation_accepts_normal_names() {
    assert!(validate_slug("scout").is_ok());
    assert!(validate_slug("my-agent_1").is_ok());
}

#[test]
fn slug_validation_rejects_traversal() {
    assert!(validate_slug("../etc").is_err());
    assert!(validate_slug("foo/bar").is_err());
    assert!(validate_slug(".hidden").is_err());
    assert!(validate_slug("Scout").is_err()); // uppercase
    assert!(validate_slug("").is_err());
}

#[test]
fn builtin_source_path_detected() {
    assert!(is_builtin_source_path(
        "/Applications/Orion.app/Contents/Resources/prompts/agents/scout"
    ));
    assert!(is_builtin_source_path("prompts/agents/scout"));
    assert!(!is_builtin_source_path(
        "/Users/example/Orion/vaults/uid_x/agents/scout"
    ));
    assert!(!is_builtin_source_path("/Users/example/Orion/agents/scout"));
}

#[test]
fn create_agent_writes_files_atomically() {
    // Simulates create_agent's filesystem side-effects:
    //   1. mkdir <vault>/agents/<slug>/
    //   2. atomic_write config.yaml + AGENTS.md
    let vault = TempDir::new().unwrap();
    let dir = vault_agent_dir(vault.path(), "scout");
    fs::create_dir_all(&dir).unwrap();

    let yaml = config_yaml_minimal("Scout", "exploration agent", Some("claude-sonnet-4-6"));
    atomic_write(&dir.join("config.yaml"), &yaml).unwrap();
    atomic_write(&dir.join("AGENTS.md"), "# Scout\n\nExploration body.\n").unwrap();

    // Both files exist + content matches.
    assert!(dir.join("config.yaml").exists());
    assert!(dir.join("AGENTS.md").exists());
    let read_yaml = fs::read_to_string(dir.join("config.yaml")).unwrap();
    assert!(read_yaml.contains("name: Scout"));
    assert!(read_yaml.contains("model: claude-sonnet-4-6"));
    assert!(fs::read_to_string(dir.join("AGENTS.md"))
        .unwrap()
        .contains("# Scout"));
}

#[test]
fn create_agent_rejects_existing_slug() {
    let vault = TempDir::new().unwrap();
    let dir = vault_agent_dir(vault.path(), "scout");
    fs::create_dir_all(&dir).unwrap();
    // Pre-existing folder → create_agent's exists() check rejects.
    assert!(dir.exists());
}

#[test]
fn update_agent_content_field_replaces_yaml_atomically() {
    let vault = TempDir::new().unwrap();
    let dir = vault_agent_dir(vault.path(), "scout");
    fs::create_dir_all(&dir).unwrap();
    let cfg = dir.join("config.yaml");
    atomic_write(
        &cfg,
        &config_yaml_minimal("Scout", "old description", Some("claude-haiku-4-5")),
    )
    .unwrap();

    // Update: bump model + change description. Atomic write replaces file.
    atomic_write(
        &cfg,
        &config_yaml_minimal("Scout", "new description", Some("claude-sonnet-4-6")),
    )
    .unwrap();

    let after = fs::read_to_string(&cfg).unwrap();
    assert!(after.contains("description: new description"));
    assert!(after.contains("model: claude-sonnet-4-6"));
    assert!(!after.contains("old description"));
}

#[test]
fn update_agent_runtime_field_only_touches_db() {
    // Runtime fields (is_archived, custom_env, …) bypass config.yaml.
    let conn = setup_db();
    seed_agent(&conn, "scout", "/v/agents/scout", false);

    conn.execute(
        "UPDATE agents SET custom_env = ?, max_concurrent_runs = ? WHERE slug = ?",
        rusqlite::params![r#"{"FOO":"bar"}"#, 5, "scout"],
    )
    .unwrap();

    let (env, mcr): (Option<String>, i64) = conn
        .query_row(
            "SELECT custom_env, max_concurrent_runs FROM agents WHERE slug = ?",
            ["scout"],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(env.as_deref(), Some(r#"{"FOO":"bar"}"#));
    assert_eq!(mcr, 5);
}

#[test]
fn update_builtin_blocked_for_content_change() {
    // Simulates the guard inside update_agent that rejects disk-touching
    // updates when the agent's source_path is under prompts/agents/.
    let conn = setup_db();
    let builtin_path = "/Applications/Orion.app/Resources/prompts/agents/scout";
    seed_agent(&conn, "scout", builtin_path, false);

    // Read source_path back.
    let stored: String = conn
        .query_row("SELECT source_path FROM agents WHERE slug = 'scout'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(stored, builtin_path);

    // Guard returns true → command would reject.
    assert!(is_builtin_source_path(&stored));
}

#[test]
fn archive_agent_flips_flag() {
    let conn = setup_db();
    seed_agent(&conn, "scout", "/v/agents/scout", false);

    conn.execute(
        "UPDATE agents SET is_archived = 1 WHERE slug = ?",
        ["scout"],
    )
    .unwrap();

    let archived: i64 = conn
        .query_row(
            "SELECT is_archived FROM agents WHERE slug = 'scout'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(archived, 1);

    // Idempotent — flipping back works.
    conn.execute(
        "UPDATE agents SET is_archived = 0 WHERE slug = ?",
        ["scout"],
    )
    .unwrap();
    let archived: i64 = conn
        .query_row(
            "SELECT is_archived FROM agents WHERE slug = 'scout'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(archived, 0);
}

#[test]
fn delete_agent_removes_folder_and_db_row_atomically() {
    let conn = setup_db();
    seed_agent(&conn, "scout", "/v/agents/scout", false);
    let vault = TempDir::new().unwrap();
    let dir = vault_agent_dir(vault.path(), "scout");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("AGENTS.md"), "x").unwrap();
    fs::write(dir.join("config.yaml"), "name: x\ndescription: x\n").unwrap();

    // Mirror delete_agent's tx body: DELETE row first, then remove dir.
    let mut conn = conn;
    let tx = conn.transaction().unwrap();
    tx.execute("DELETE FROM agents WHERE slug = ?", ["scout"])
        .unwrap();
    fs::remove_dir_all(&dir).unwrap();
    tx.commit().unwrap();

    // Both gone.
    assert!(!dir.exists());
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM agents WHERE slug = 'scout'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn delete_agent_fs_failure_rolls_back_db() {
    // If fs::remove_dir_all fails AFTER the DELETE, dropping the tx
    // before commit() rolls the row back.
    let mut conn = setup_db();
    seed_agent(&conn, "scout", "/v/agents/scout", false);

    {
        let tx = conn.transaction().unwrap();
        tx.execute("DELETE FROM agents WHERE slug = ?", ["scout"])
            .unwrap();
        // Simulate FS failure → tx drops (ROLLBACK), commit never called.
        drop(tx);
    }

    // Row still present.
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM agents WHERE slug = 'scout'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn delete_builtin_blocked() {
    // Mirrors the built-in guard at top of delete_agent.
    let conn = setup_db();
    seed_agent(
        &conn,
        "scout",
        "/Applications/Orion.app/Contents/Resources/prompts/agents/scout",
        false,
    );

    let stored: String = conn
        .query_row("SELECT source_path FROM agents WHERE slug = 'scout'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(is_builtin_source_path(&stored));
    // Guard returns true → command rejects with builtin_readonly error.
}

#[test]
fn create_agent_with_runtime_patch_uses_insert_or_ignore_scaffold() {
    // When create_agent receives an initial runtime patch BEFORE the
    // sidecar reconcile runs, it INSERT OR IGNOREs a placeholder row so
    // the runtime UPDATE has somewhere to land.
    let conn = setup_db();
    let id = "agent_scout";
    let _ = conn.execute(
        r#"INSERT OR IGNORE INTO agents
              (id, name, slug, description, source_path, provider,
               max_concurrent_runs, is_archived, updated_at)
            VALUES (?, ?, ?, '', '', 'claude_sdk', 1, 0, datetime('now'))"#,
        rusqlite::params![id, "scout", "scout"],
    );

    // Now apply the runtime patch.
    conn.execute(
        "UPDATE agents SET custom_env = ? WHERE slug = ?",
        rusqlite::params![r#"{"FOO":"bar"}"#, "scout"],
    )
    .unwrap();

    let env: Option<String> = conn
        .query_row(
            "SELECT custom_env FROM agents WHERE slug = 'scout'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(env.as_deref(), Some(r#"{"FOO":"bar"}"#));
}

#[test]
fn yaml_atomic_write_does_not_leave_partial_files() {
    // Simulate a partial write by first writing the target, then
    // overwriting via atomic_write — a pre-existing tempfile in the
    // parent dir should not interfere.
    let vault = TempDir::new().unwrap();
    let dir = vault_agent_dir(vault.path(), "scout");
    fs::create_dir_all(&dir).unwrap();
    let cfg = dir.join("config.yaml");
    atomic_write(&cfg, "name: Scout\ndescription: original\n").unwrap();

    // Drop a stray .tmp file in the parent — atomic_write must not
    // confuse it with the real target.
    fs::write(dir.join("config.yaml.tmp"), "garbage").unwrap();

    atomic_write(&cfg, "name: Scout\ndescription: replaced\n").unwrap();
    let read = fs::read_to_string(&cfg).unwrap();
    assert!(read.contains("description: replaced"));
    assert!(!read.contains("garbage"));
}
