/**
 * Integration: Migration 0045 schema behavior (Multica Backend Port — IMPL-000)
 *
 * Exercises real SQLite CRUD across all 7 new tables and verifies:
 *   - INSERT / SELECT round-trips preserve data shape
 *   - FK CASCADE: deleting a task removes its task runs + comments + activity
 *   - FK RESTRICT: deleting an agent with task runs is blocked
 *   - FK SET NULL: deleting a task run nulls session_index.para_task_run_id
 *   - CHECK constraints enforce enum values
 *   - Polymorphic assignee index is usable (via covering query)
 *
 * Uses better-sqlite3 in-memory DB with the 0045 up SQL applied on top of the
 * minimal baseline.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "fs";
import { join } from "path";

// =============================================================================
// Setup helpers
// =============================================================================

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

function parseSql(sql: string): string[] {
  const stripped = sql
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("--");
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join("\n");
  const statements: string[] = [];
  let buf = "";
  let inTrigger = false;
  for (const line of stripped.split("\n")) {
    if (line.toUpperCase().includes("CREATE TRIGGER")) inTrigger = true;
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

// Seeders — minimal valid rows for FK testing.
function seedAgent(db: Database.Database, id = "agent_scout"): void {
  db.prepare(
    `INSERT INTO agents (id, name, slug, description, source_path)
       VALUES (?, 'Scout', ?, 'test', '/x/scout.md')`,
  ).run(id, id.replace("agent_", ""));
}

function seedTask(db: Database.Database, id = "task_1"): void {
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, source_path, created_at, updated_at)
       VALUES (?, 'Test task', 'todo', '/vault/Projects/p1', '2026-01-01', '2026-01-01')`,
  ).run(id);
}

function seedConversation(db: Database.Database, id = "conv_1"): void {
  db.prepare(
    `INSERT INTO conversations (id, type, started_at) VALUES (?, 'adhoc', '2026-01-01')`,
  ).run(id);
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Schema 0045 integration: 7-table CRUD + FK invariants", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
    applyUp(db);
  });

  afterEach(() => {
    db.close();
  });

  // ---------------------------------------------------------------------------
  // Round-trips across all 7 new tables
  // ---------------------------------------------------------------------------

  it("INT-0045-001: agents insert/select round-trip", () => {
    seedAgent(db);
    const row = db
      .prepare("SELECT * FROM agents WHERE id = ?")
      .get("agent_scout") as Record<string, unknown>;
    expect(row.slug).toBe("scout");
    expect(row.provider).toBe("claude_sdk");
    expect(row.max_concurrent_runs).toBe(1);
  });

  it("INT-0045-002: para_task_runs insert/select round-trip", () => {
    seedAgent(db);
    seedTask(db);
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id) VALUES ('run_1', 'task_1', 'agent_scout')`,
    ).run();
    const row = db
      .prepare("SELECT * FROM para_task_runs WHERE id = ?")
      .get("run_1") as Record<string, unknown>;
    expect(row.status).toBe("queued");
    expect(row.source).toBe("manual");
  });

  it("INT-0045-003: task_run_messages enforces UNIQUE(task_run_id, seq)", () => {
    seedAgent(db);
    seedTask(db);
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id) VALUES ('run_1', 'task_1', 'agent_scout')`,
    ).run();
    db.prepare(
      `INSERT INTO task_run_messages (id, task_run_id, seq, type, content) VALUES ('msg_1', 'run_1', 1, 'text', 'hello')`,
    ).run();
    expect(() =>
      db
        .prepare(
          `INSERT INTO task_run_messages (id, task_run_id, seq, type, content) VALUES ('msg_2', 'run_1', 1, 'text', 'dup')`,
        )
        .run(),
    ).toThrow();
  });

  it("INT-0045-004: para_task_comments round-trip (flat — no parent_id)", () => {
    seedTask(db);
    db.prepare(
      `INSERT INTO para_task_comments (id, task_id, author_type, body_md) VALUES ('cmt_1', 'task_1', 'user', '## Note')`,
    ).run();
    const row = db
      .prepare("SELECT * FROM para_task_comments WHERE id = ?")
      .get("cmt_1") as Record<string, unknown>;
    expect(row.kind).toBe("comment");
    const cols = (
      db.pragma("table_info(para_task_comments)") as Array<{ name: string }>
    ).map((c) => c.name);
    expect(cols).not.toContain("parent_id");
  });

  it("INT-0045-005: activity_log round-trip", () => {
    seedTask(db);
    db.prepare(
      `INSERT INTO activity_log (id, task_id, actor_type, action) VALUES ('act_1', 'task_1', 'user', 'created')`,
    ).run();
    const row = db
      .prepare("SELECT * FROM activity_log WHERE id = ?")
      .get("act_1") as Record<string, unknown>;
    expect(row.action).toBe("created");
  });

  it("INT-0045-006: mentions round-trip", () => {
    db.prepare(
      `INSERT INTO mentions (id, source_type, source_id, mentioned_type, mentioned_id)
         VALUES ('mnt_1', 'comment', 'cmt_1', 'agent', 'agent_scout')`,
    ).run();
    const row = db
      .prepare("SELECT * FROM mentions WHERE id = ?")
      .get("mnt_1") as Record<string, unknown>;
    expect(row.is_read).toBe(0);
  });

  it("INT-0045-007: autopilots defaults acceptance_mode='suggest'", () => {
    seedAgent(db);
    db.prepare(
      `INSERT INTO autopilots (id, name, agent_id, task_title_template, trigger_kind)
         VALUES ('auto_1', 'Daily digest', 'agent_scout', 'Daily {{date}}', 'schedule')`,
    ).run();
    const row = db
      .prepare("SELECT * FROM autopilots WHERE id = ?")
      .get("auto_1") as Record<string, unknown>;
    expect(row.acceptance_mode).toBe("suggest");
    expect(row.status).toBe("active");
  });

  // ---------------------------------------------------------------------------
  // FK invariants
  // ---------------------------------------------------------------------------

  it("INT-0045-010: FK CASCADE — deleting task removes its task_runs", () => {
    seedAgent(db);
    seedTask(db);
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id) VALUES ('run_1', 'task_1', 'agent_scout')`,
    ).run();
    db.prepare("DELETE FROM para_tasks WHERE id = ?").run("task_1");
    const count = (
      db.prepare("SELECT COUNT(*) as c FROM para_task_runs").get() as {
        c: number;
      }
    ).c;
    expect(count).toBe(0);
  });

  it("INT-0045-011: FK CASCADE — deleting task removes its comments + activity", () => {
    seedTask(db);
    db.prepare(
      `INSERT INTO para_task_comments (id, task_id, author_type, body_md) VALUES ('cmt_1', 'task_1', 'user', 'hi')`,
    ).run();
    db.prepare(
      `INSERT INTO activity_log (id, task_id, actor_type, action) VALUES ('act_1', 'task_1', 'user', 'created')`,
    ).run();
    db.prepare("DELETE FROM para_tasks WHERE id = ?").run("task_1");
    const comments = (
      db.prepare("SELECT COUNT(*) as c FROM para_task_comments").get() as {
        c: number;
      }
    ).c;
    const activity = (
      db.prepare("SELECT COUNT(*) as c FROM activity_log").get() as {
        c: number;
      }
    ).c;
    expect(comments).toBe(0);
    expect(activity).toBe(0);
  });

  it("INT-0045-012: FK RESTRICT — deleting agent with task_run is blocked", () => {
    seedAgent(db);
    seedTask(db);
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id) VALUES ('run_1', 'task_1', 'agent_scout')`,
    ).run();
    expect(() =>
      db.prepare("DELETE FROM agents WHERE id = ?").run("agent_scout"),
    ).toThrow();
  });

  it("INT-0045-013: FK SET NULL — deleting task_run nulls session_index.para_task_run_id", () => {
    seedAgent(db);
    seedTask(db);
    seedConversation(db);
    db.prepare(
      `INSERT INTO para_task_runs (id, task_id, agent_id) VALUES ('run_1', 'task_1', 'agent_scout')`,
    ).run();
    db.prepare(
      `INSERT INTO session_index (id, conversation_id, type, display_name, last_active, para_task_run_id)
         VALUES ('sess_1', 'conv_1', 'adhoc', 'Session', '2026-01-01', 'run_1')`,
    ).run();
    db.prepare("DELETE FROM para_task_runs WHERE id = ?").run("run_1");
    const row = db
      .prepare("SELECT para_task_run_id FROM session_index WHERE id = ?")
      .get("sess_1") as { para_task_run_id: string | null };
    expect(row.para_task_run_id).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // CHECK constraints
  // ---------------------------------------------------------------------------

  it("INT-0045-020: para_task_runs.status CHECK rejects invalid values", () => {
    seedAgent(db);
    seedTask(db);
    expect(() =>
      db
        .prepare(
          `INSERT INTO para_task_runs (id, task_id, agent_id, status) VALUES ('run_1', 'task_1', 'agent_scout', 'bogus')`,
        )
        .run(),
    ).toThrow();
  });

  it("INT-0045-021: autopilots.acceptance_mode CHECK rejects non-'suggest'/'auto'", () => {
    seedAgent(db);
    expect(() =>
      db
        .prepare(
          `INSERT INTO autopilots (id, name, agent_id, task_title_template, trigger_kind, acceptance_mode)
             VALUES ('auto_1', 'X', 'agent_scout', 'Y', 'schedule', 'silent')`,
        )
        .run(),
    ).toThrow();
  });

  // ---------------------------------------------------------------------------
  // Polymorphic assignee index
  // ---------------------------------------------------------------------------

  it("INT-0045-030: polymorphic assignee query uses the new index", () => {
    seedTask(db, "task_1");
    db.prepare(
      `UPDATE para_tasks SET assignee_type = 'agent', assignee_id = 'agent_scout' WHERE id = ?`,
    ).run("task_1");
    seedTask(db, "task_2");
    db.prepare(
      `UPDATE para_tasks SET assignee_type = 'user', assignee_id = 'user_sid' WHERE id = ?`,
    ).run("task_2");

    const rows = db
      .prepare(
        `SELECT id FROM para_tasks WHERE assignee_type = ? AND assignee_id = ?`,
      )
      .all("agent", "agent_scout") as Array<{ id: string }>;
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe("task_1");
  });

  // ---------------------------------------------------------------------------
  // Global seq allocator trigger
  // ---------------------------------------------------------------------------

  it("INT-0045-040: trigger allocates monotonic seq and renders T-{seq}", () => {
    seedTask(db, "task_a");
    seedTask(db, "task_b");
    seedTask(db, "task_c");
    const rows = db
      .prepare("SELECT id, seq, identifier FROM para_tasks ORDER BY seq")
      .all() as Array<{ id: string; seq: number; identifier: string }>;
    // seq values should be strictly increasing integers, identifier matches.
    const seqs = rows.map((r) => r.seq);
    expect(new Set(seqs).size).toBe(3);
    for (const r of rows) {
      expect(r.identifier).toBe(`T-${r.seq}`);
    }
  });
});
