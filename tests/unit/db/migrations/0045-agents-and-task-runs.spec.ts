/**
 * Migration 0045: Agents + Task Runs (Multica Backend Port — IMPL-000)
 * WFS-multica-backend-port
 *
 * Tests verify:
 *   - up migration creates 7 new tables with expected columns
 *   - up migration creates the required indexes (PRAGMA index_list)
 *   - RENAME para_tasks.seq → entity_seq preserves per-entity semantics
 *   - New para_tasks columns (seq, assignee_type, assignee_id, identifier, position)
 *     are present with correct shapes
 *   - New session_index columns (provider, para_task_run_id) are present
 *   - feature_agents_v2 seed row exists after up (absent after down)
 *   - Trigger renders `T-{seq}` on insert when seq is allocated
 *   - Down migration cleanly reverts every object (tables, columns, indexes, seeds)
 *   - up → down → up sequence is idempotent (no errors)
 *
 * Uses better-sqlite3 in-memory DB for fast, isolated execution.
 *
 * Test ID Convention: MIG-0045-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "fs";
import { join } from "path";

// =============================================================================
// Helpers
// =============================================================================

type ColumnInfo = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
};

type IndexInfo = {
  name: string;
  unique: number;
  origin: string;
  partial: number;
};

type TableRow = { name: string };

/**
 * Apply the baseline pre-0045 schema. Migration 0045 ALTERs para_tasks and
 * session_index and CREATEs new tables that FK into existing ones, so this
 * must include: conversations, session_index, para_tasks, user_preferences,
 * schema_migrations. (We don't need the full production schema — just the
 * tables 0045 depends on.)
 */
function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      started_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_index (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      display_name TEXT NOT NULL,
      last_active TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      tasks_completed INTEGER DEFAULT 0,
      captures_made INTEGER DEFAULT 0,
      tags TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3,
      due_date TEXT,
      do_date TEXT,
      assignee TEXT,
      blocked_by TEXT,
      project_id TEXT,
      area_id TEXT,
      parent_id TEXT,
      url TEXT,
      notes TEXT,
      tags TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      source_path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      seq INTEGER,
      created_by TEXT,
      completed_by TEXT,
      estimate_minutes INTEGER,
      recurrence TEXT,
      sort_order INTEGER,
      activity TEXT,
      session_id TEXT,
      bound_solution_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_para_tasks_seq ON para_tasks(source_path, seq);

    CREATE TABLE IF NOT EXISTS user_preferences (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

/** Strip SQL line comments then split into executable statements. */
function parseSql(sql: string): string[] {
  const stripped = sql
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("--");
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join("\n");
  // Triggers contain embedded semicolons — keep them whole.
  const statements: string[] = [];
  let buf = "";
  let inTrigger = false;
  for (const line of stripped.split("\n")) {
    const upper = line.toUpperCase();
    if (upper.includes("CREATE TRIGGER")) inTrigger = true;
    buf += line + "\n";
    if (inTrigger) {
      if (/^\s*END\s*;/i.test(line)) {
        inTrigger = false;
        statements.push(buf.trim());
        buf = "";
      }
      continue;
    }
    if (line.includes(";")) {
      statements.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim().length > 0) statements.push(buf.trim());
  return statements
    .map((s) => s.replace(/;\s*$/, "").trim())
    .filter((s) => s.length > 0);
}

function applyUp(db: Database.Database): void {
  const sql = readFileSync(
    join(process.cwd(), "src/db/migrations/0045_agents_and_task_runs_up.sql"),
    "utf-8",
  );
  for (const stmt of parseSql(sql)) {
    db.exec(stmt);
  }
}

function applyDown(db: Database.Database): void {
  const sql = readFileSync(
    join(process.cwd(), "src/db/migrations/0045_agents_and_task_runs_down.sql"),
    "utf-8",
  );
  for (const stmt of parseSql(sql)) {
    db.exec(stmt);
  }
}

function getColumns(db: Database.Database, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as ColumnInfo[]).map((r) => r.name);
}

function getIndexNames(db: Database.Database, table: string): string[] {
  return (db.pragma(`index_list(${table})`) as IndexInfo[]).map((r) => r.name);
}

function getTableNames(db: Database.Database): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
      )
      .all() as TableRow[]
  ).map((r) => r.name);
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0045: Agents + Task Runs (Multica Backend Port)", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-001–007: up migration creates 7 new tables
  // ---------------------------------------------------------------------------

  const EXPECTED_TABLES = [
    "agents",
    "para_task_runs",
    "task_run_messages",
    "para_task_comments",
    "activity_log",
    "mentions",
    "autopilots",
  ];

  for (const [idx, tbl] of EXPECTED_TABLES.entries()) {
    it(`MIG-0045-${String(idx + 1).padStart(3, "0")}: up creates table '${tbl}'`, () => {
      applyUp(db);
      expect(getTableNames(db)).toContain(tbl);
    });
  }

  // ---------------------------------------------------------------------------
  // MIG-0045-008: para_tasks.seq renamed to entity_seq
  // ---------------------------------------------------------------------------

  it("MIG-0045-008: up renames para_tasks.seq → entity_seq", () => {
    applyUp(db);
    const cols = getColumns(db, "para_tasks");
    expect(cols).toContain("entity_seq");
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-009–013: new para_tasks columns present
  // ---------------------------------------------------------------------------

  const NEW_TASK_COLUMNS = [
    "seq",
    "assignee_type",
    "assignee_id",
    "identifier",
    "position",
  ];

  for (const [idx, col] of NEW_TASK_COLUMNS.entries()) {
    it(`MIG-0045-${String(9 + idx).padStart(3, "0")}: up adds para_tasks.${col}`, () => {
      applyUp(db);
      expect(getColumns(db, "para_tasks")).toContain(col);
    });
  }

  // ---------------------------------------------------------------------------
  // MIG-0045-014: session_index.provider added
  // MIG-0045-015: session_index.para_task_run_id added
  // ---------------------------------------------------------------------------

  it("MIG-0045-014: up adds session_index.provider", () => {
    applyUp(db);
    expect(getColumns(db, "session_index")).toContain("provider");
  });

  it("MIG-0045-015: up adds session_index.para_task_run_id", () => {
    applyUp(db);
    expect(getColumns(db, "session_index")).toContain("para_task_run_id");
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-016: indexes on para_tasks
  // MIG-0045-017: indexes on session_index
  // MIG-0045-018: idx_activity_task on activity_log
  // MIG-0045-019: idx_mentions_recipient on mentions
  // ---------------------------------------------------------------------------

  it("MIG-0045-016: up creates idx_tasks_assignee_polymorphic + idx_tasks_identifier", () => {
    applyUp(db);
    const indexes = getIndexNames(db, "para_tasks");
    expect(indexes).toContain("idx_tasks_assignee_polymorphic");
    expect(indexes).toContain("idx_tasks_identifier");
    expect(indexes).toContain("idx_para_tasks_entity_seq");
  });

  it("MIG-0045-017: up creates idx_session_provider + idx_session_task_run", () => {
    applyUp(db);
    const indexes = getIndexNames(db, "session_index");
    expect(indexes).toContain("idx_session_provider");
    expect(indexes).toContain("idx_session_task_run");
  });

  it("MIG-0045-018: up creates idx_activity_task on activity_log", () => {
    applyUp(db);
    expect(getIndexNames(db, "activity_log")).toContain("idx_activity_task");
  });

  it("MIG-0045-019: up creates idx_mentions_recipient on mentions", () => {
    applyUp(db);
    expect(getIndexNames(db, "mentions")).toContain("idx_mentions_recipient");
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-020: feature_agents_v2 seed present after up
  // MIG-0045-021: feature_agents_v2 seed absent after down
  // ---------------------------------------------------------------------------

  it("MIG-0045-020: up seeds feature_agents_v2=false in user_preferences", () => {
    applyUp(db);
    const row = db
      .prepare(
        "SELECT value FROM user_preferences WHERE key = 'feature_agents_v2'",
      )
      .get() as { value: string } | undefined;
    expect(row).toBeDefined();
    expect(row?.value).toBe("false");
  });

  it("MIG-0045-021: down removes feature_agents_v2 from user_preferences", () => {
    applyUp(db);
    applyDown(db);
    const row = db
      .prepare(
        "SELECT value FROM user_preferences WHERE key = 'feature_agents_v2'",
      )
      .get();
    expect(row).toBeUndefined();
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-022: allocate trigger renders identifier = T-{seq} on insert
  // ---------------------------------------------------------------------------

  it("MIG-0045-022: para_tasks_allocate_seq trigger renders identifier T-{seq}", () => {
    applyUp(db);
    db.exec(`
      INSERT INTO para_tasks (id, title, status, source_path, created_at, updated_at)
      VALUES ('task_001', 'First task', 'todo', '/vault/Projects/p1', '2026-01-01', '2026-01-01');
    `);
    const row = db
      .prepare("SELECT seq, identifier FROM para_tasks WHERE id = ?")
      .get("task_001") as { seq: number; identifier: string };
    expect(row.seq).toBeGreaterThanOrEqual(1);
    expect(row.identifier).toBe(`T-${row.seq}`);
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-023: schema_migrations has version 45 after up
  // ---------------------------------------------------------------------------

  it("MIG-0045-023: up stamps schema_migrations with version=45", () => {
    applyUp(db);
    const row = db
      .prepare("SELECT version FROM schema_migrations WHERE version = 45")
      .get() as { version: number } | undefined;
    expect(row?.version).toBe(45);
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-024–030: down migration drops the 7 new tables
  // ---------------------------------------------------------------------------

  for (const [idx, tbl] of EXPECTED_TABLES.entries()) {
    it(`MIG-0045-${String(24 + idx).padStart(3, "0")}: down drops table '${tbl}'`, () => {
      applyUp(db);
      applyDown(db);
      expect(getTableNames(db)).not.toContain(tbl);
    });
  }

  // ---------------------------------------------------------------------------
  // MIG-0045-031: down restores para_tasks.seq (from entity_seq)
  // ---------------------------------------------------------------------------

  it("MIG-0045-031: down restores para_tasks.seq column name", () => {
    applyUp(db);
    applyDown(db);
    const cols = getColumns(db, "para_tasks");
    expect(cols).toContain("seq");
    expect(cols).not.toContain("entity_seq");
    for (const col of NEW_TASK_COLUMNS.filter((c) => c !== "seq")) {
      expect(cols).not.toContain(col);
    }
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-032: up → down → up is idempotent (no errors)
  // ---------------------------------------------------------------------------

  it("MIG-0045-032: up → down → up sequence applies cleanly", () => {
    applyUp(db);
    applyDown(db);
    expect(() => applyUp(db)).not.toThrow();
    expect(getTableNames(db)).toContain("agents");
    expect(getColumns(db, "para_tasks")).toContain("entity_seq");
  });

  // ---------------------------------------------------------------------------
  // MIG-0045-033: session_index.provider defaults to 'claude_sdk' for new rows
  // ---------------------------------------------------------------------------

  it("MIG-0045-033: session_index.provider defaults to 'claude_sdk'", () => {
    applyUp(db);
    db.exec(`
      INSERT INTO conversations (id, type, started_at) VALUES ('c1', 'adhoc', '2026-01-01');
    `);
    db.exec(`
      INSERT INTO session_index (id, conversation_id, type, display_name, last_active)
      VALUES ('s1', 'c1', 'adhoc', 'Session 1', '2026-01-01');
    `);
    const row = db
      .prepare("SELECT provider FROM session_index WHERE id = ?")
      .get("s1") as { provider: string };
    expect(row.provider).toBe("claude_sdk");
  });
});
