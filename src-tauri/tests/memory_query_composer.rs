//! Integration tests for the MemoryQuery composer (ISS-20260419-020 T2).
//!
//! Standalone test binary pattern — uses an in-memory SQLite DB seeded with
//! `memory_chunks` and `memory_edges` rows, then exercises
//! `compose_edge_query()` with each facet of the `MemoryQueryDto`.
//!
//! Run: cargo test --test memory_query_composer

use orion_butler_lib::memory::query_composer::{compose_edge_query, MemoryQueryDto};
use orion_butler_lib::memory::schema::{ensure_memory_tables, register_sqlite_vec};
use rusqlite::{params, Connection};

// ── Helpers ──────────────────────────────────────────────────────────

fn init_sqlite_vec_once() {
    use std::sync::Once;
    static INIT: Once = Once::new();
    INIT.call_once(|| register_sqlite_vec());
}

fn setup_db() -> Connection {
    init_sqlite_vec_once();
    let conn = Connection::open_in_memory().expect("open in-memory DB");
    conn.pragma_update(None, "foreign_keys", "ON").unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )",
        [],
    )
    .unwrap();

    conn.execute(
        "CREATE TABLE IF NOT EXISTS tool_permission_memory (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tool_name TEXT NOT NULL,
            input_pattern TEXT,
            decision TEXT NOT NULL,
            scope TEXT NOT NULL,
            session_id TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now')),
            UNIQUE(tool_name, scope, session_id)
        )",
        [],
    )
    .unwrap();

    ensure_memory_tables(&conn).expect("ensure_memory_tables");
    conn
}

fn insert_chunk(conn: &Connection, id: &str, entity_type: &str, path: Option<&str>) {
    conn.execute(
        "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, text, hash) \
         VALUES (?1, ?1, ?2, 'para', ?3, ?1, ?1)",
        params![id, entity_type, path],
    )
    .expect("insert memory_chunks");
}

/// Insert an edge with an explicit updated_at so time-window tests are deterministic.
fn insert_edge(
    conn: &Connection,
    from_id: &str,
    to_id: &str,
    edge_type: &str,
    strength: f64,
    source: &str,
    days_ago: i64,
) {
    conn.execute(
        "INSERT INTO memory_edges \
            (from_id, to_id, edge_type, strength, source, conversation_id, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, NULL, datetime('now', ?6), datetime('now', ?6))",
        params![
            from_id,
            to_id,
            edge_type,
            strength,
            source,
            format!("-{} days", days_ago),
        ],
    )
    .expect("insert memory_edges");
}

fn default_dto() -> MemoryQueryDto {
    MemoryQueryDto {
        para: vec![],
        edge_type: vec![],
        time_window: "all".to_string(),
        source: vec![],
        min_strength: 0.0,
    }
}

// ── Tests ────────────────────────────────────────────────────────────

#[test]
fn compose_query_empty_facets_returns_all_edges() {
    let conn = setup_db();
    for i in 0..10 {
        let id = format!("c{}", i);
        insert_chunk(&conn, &id, "project", Some("Projects/p.md"));
    }
    for i in 0..10 {
        let from_id = format!("c{}", i);
        let to_id = format!("c{}", (i + 1) % 10);
        insert_edge(&conn, &from_id, &to_id, "related_to", 0.6, "user", 1);
    }

    let rows = compose_edge_query(&conn, &default_dto()).expect("compose ok");
    assert_eq!(rows.len(), 10);
}

#[test]
fn compose_query_para_filter_restricts_to_entity_type() {
    let conn = setup_db();
    for i in 0..4 {
        insert_chunk(&conn, &format!("p{}", i), "project", Some("Projects/p.md"));
    }
    for i in 0..4 {
        insert_chunk(&conn, &format!("a{}", i), "area", Some("Areas/a.md"));
    }
    for i in 0..4 {
        insert_edge(&conn, &format!("p{}", i), &format!("a{}", i), "related_to", 0.5, "user", 1);
    }
    for i in 0..4 {
        insert_edge(&conn, &format!("a{}", i), &format!("p{}", i), "related_to", 0.5, "user", 1);
    }

    let mut dto = default_dto();
    dto.para = vec!["projects".to_string()];
    let rows = compose_edge_query(&conn, &dto).expect("compose ok");

    assert_eq!(rows.len(), 4, "only edges from project chunks");
    for row in &rows {
        assert!(row.from_id.starts_with('p'), "from_id should be a project chunk: {}", row.from_id);
    }
}

#[test]
fn compose_query_edge_type_in_list() {
    let conn = setup_db();
    insert_chunk(&conn, "c1", "project", None);
    insert_chunk(&conn, "c2", "project", None);
    insert_chunk(&conn, "c3", "project", None);
    insert_edge(&conn, "c1", "c2", "depends_on", 0.5, "user", 1);
    insert_edge(&conn, "c1", "c3", "uses", 0.5, "user", 1);
    insert_edge(&conn, "c2", "c3", "related_to", 0.5, "user", 1);

    let mut dto = default_dto();
    dto.edge_type = vec!["depends_on".to_string(), "uses".to_string()];
    let rows = compose_edge_query(&conn, &dto).expect("compose ok");

    assert_eq!(rows.len(), 2);
    let kinds: Vec<&str> = rows.iter().map(|r| r.edge_type.as_str()).collect();
    assert!(kinds.contains(&"depends_on"));
    assert!(kinds.contains(&"uses"));
    assert!(!kinds.contains(&"related_to"));
}

#[test]
fn compose_query_time_window_30d() {
    let conn = setup_db();
    insert_chunk(&conn, "c1", "project", None);
    insert_chunk(&conn, "c2", "project", None);
    insert_chunk(&conn, "c3", "project", None);
    insert_edge(&conn, "c1", "c2", "related_to", 0.5, "user", 5);
    insert_edge(&conn, "c1", "c3", "related_to", 0.5, "user", 35);
    insert_edge(&conn, "c2", "c3", "related_to", 0.5, "user", 60);

    let mut dto = default_dto();
    dto.time_window = "30d".to_string();
    let rows = compose_edge_query(&conn, &dto).expect("compose ok");

    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].from_id, "c1");
    assert_eq!(rows[0].to_id, "c2");
}

#[test]
fn compose_query_source_in_list() {
    let conn = setup_db();
    insert_chunk(&conn, "c1", "project", None);
    insert_chunk(&conn, "c2", "project", None);
    insert_chunk(&conn, "c3", "project", None);
    insert_edge(&conn, "c1", "c2", "related_to", 0.5, "inferred", 1);
    insert_edge(&conn, "c1", "c3", "related_to", 0.5, "user", 1);
    insert_edge(&conn, "c2", "c3", "related_to", 0.5, "agent", 1);

    let mut dto = default_dto();
    dto.source = vec!["inferred".to_string()];
    let rows = compose_edge_query(&conn, &dto).expect("compose ok");

    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].source, "inferred");
}

#[test]
fn compose_query_min_strength_filter() {
    let conn = setup_db();
    insert_chunk(&conn, "c1", "project", None);
    insert_chunk(&conn, "c2", "project", None);
    insert_chunk(&conn, "c3", "project", None);
    insert_chunk(&conn, "c4", "project", None);
    insert_edge(&conn, "c1", "c2", "related_to", 0.3, "user", 1);
    insert_edge(&conn, "c1", "c3", "related_to", 0.5, "user", 1);
    insert_edge(&conn, "c1", "c4", "related_to", 0.7, "user", 1);

    let mut dto = default_dto();
    dto.min_strength = 0.5;
    let rows = compose_edge_query(&conn, &dto).expect("compose ok");

    assert_eq!(rows.len(), 2);
    for row in &rows {
        assert!(row.strength >= 0.5);
    }
}

#[test]
fn compose_query_ands_all_facets() {
    let conn = setup_db();
    // 3 project chunks + 3 area chunks
    for i in 0..3 {
        insert_chunk(&conn, &format!("p{}", i), "project", None);
        insert_chunk(&conn, &format!("a{}", i), "area", None);
    }
    // Matching edge: project, depends_on, inferred, recent, strong
    insert_edge(&conn, "p0", "p1", "depends_on", 0.7, "inferred", 5);
    // Wrong para (area)
    insert_edge(&conn, "a0", "a1", "depends_on", 0.7, "inferred", 5);
    // Wrong edge type
    insert_edge(&conn, "p0", "p2", "related_to", 0.7, "inferred", 5);
    // Wrong source
    insert_edge(&conn, "p1", "p2", "depends_on", 0.7, "user", 5);
    // Too old
    insert_edge(&conn, "p2", "p0", "depends_on", 0.7, "inferred", 50);

    let dto = MemoryQueryDto {
        para: vec!["projects".to_string()],
        edge_type: vec!["depends_on".to_string()],
        time_window: "30d".to_string(),
        source: vec!["inferred".to_string()],
        min_strength: 0.5,
    };
    let rows = compose_edge_query(&conn, &dto).expect("compose ok");

    assert_eq!(rows.len(), 1, "only the fully-matching edge survives");
    assert_eq!(rows[0].from_id, "p0");
    assert_eq!(rows[0].to_id, "p1");
}

#[test]
fn compose_query_rejects_invalid_time_window() {
    let conn = setup_db();
    let mut dto = default_dto();
    dto.time_window = "DROP TABLE memory_edges".to_string();
    let result = compose_edge_query(&conn, &dto);
    assert!(result.is_err(), "invalid time_window must be rejected");
}

#[test]
fn compose_query_rejects_unknown_edge_type() {
    let conn = setup_db();
    let mut dto = default_dto();
    dto.edge_type = vec!["contradicts".to_string()];
    let result = compose_edge_query(&conn, &dto);
    assert!(result.is_err(), "unknown edge_type must be rejected");
}

#[test]
fn compose_query_returns_at_most_100_rows() {
    let conn = setup_db();
    for i in 0..201 {
        insert_chunk(&conn, &format!("c{}", i), "project", None);
    }
    for i in 0..200 {
        insert_edge(
            &conn,
            &format!("c{}", i),
            &format!("c{}", i + 1),
            "related_to",
            0.5,
            "user",
            1,
        );
    }

    let rows = compose_edge_query(&conn, &default_dto()).expect("compose ok");
    assert_eq!(rows.len(), 100, "hard LIMIT 100 enforced");
}
