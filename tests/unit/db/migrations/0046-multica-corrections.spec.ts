/**
 * Migration 0046: Multica Backend Port — Round 1 Multi-CLI Corrections
 * WFS-multica-backend-port
 *
 * Tests verify the 5 corrections (C1/C2/C3/M1/M2) land cleanly on top of 0045:
 *   C1: activity_log table dropped  (index idx_activity_task dropped)
 *   C2: autopilots split into autopilots + autopilot_triggers + autopilot_runs
 *       - Old columns (trigger_kind, cron_expression, webhook_token, last_fired_at)
 *         dropped from autopilots
 *       - concurrency_policy column added to autopilots
 *       - Existing rows' trigger data migrated into autopilot_triggers
 *   C3: para_tasks.position TEXT dropped (reuse sortOrder INTEGER)
 *   M1: session_index.para_task_run_id dropped  (bind via conversation_id only)
 *   M2: para_task_comments.parent_id TEXT added (schema-ready; flat in UI v1)
 *
 * Down migration fully reverses all 5 corrections.
 * Up → down → up sequence is idempotent.
 *
 * Uses better-sqlite3 in-memory DB with the 0045 schema applied as prerequisite.
 *
 * Test ID Convention: MIG-0046-{SEQ}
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
 * Apply the baseline pre-0045 schema — same helper as 0045 tests.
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

function applySqlFile(db: Database.Database, relPath: string): void {
  const sql = readFileSync(join(process.cwd(), relPath), "utf-8");
  for (const stmt of parseSql(sql)) {
    db.exec(stmt);
  }
}

function apply0045Up(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0045_agents_and_task_runs_up.sql");
}

function apply0046Up(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0046_multica_corrections_up.sql");
}

function apply0046Down(db: Database.Database): void {
  applySqlFile(db, "src/db/migrations/0046_multica_corrections_down.sql");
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

describe("Migration 0046: Multica Backend Port — Round 1 Corrections", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
    apply0045Up(db);
  });

  // ---------------------------------------------------------------------------
  // Pre-state assertions (0045 applied, 0046 not yet applied)
  // ---------------------------------------------------------------------------

  describe("Before 0046: 0045 state invariants", () => {
    it("MIG-0046-001: activity_log table exists before 0046", () => {
      expect(getTableNames(db)).toContain("activity_log");
    });

    it("MIG-0046-002: para_tasks.position exists before 0046", () => {
      expect(getColumns(db, "para_tasks")).toContain("position");
    });

    it("MIG-0046-003: session_index.para_task_run_id exists before 0046", () => {
      expect(getColumns(db, "session_index")).toContain("para_task_run_id");
    });

    it("MIG-0046-004: autopilots has trigger_kind + cron_expression + webhook_token + last_fired_at before 0046", () => {
      const cols = getColumns(db, "autopilots");
      expect(cols).toContain("trigger_kind");
      expect(cols).toContain("cron_expression");
      expect(cols).toContain("webhook_token");
      expect(cols).toContain("last_fired_at");
    });

    it("MIG-0046-005: autopilot_triggers + autopilot_runs do NOT exist before 0046", () => {
      const tables = getTableNames(db);
      expect(tables).not.toContain("autopilot_triggers");
      expect(tables).not.toContain("autopilot_runs");
    });

    it("MIG-0046-006: para_task_comments.parent_id does NOT exist before 0046", () => {
      expect(getColumns(db, "para_task_comments")).not.toContain("parent_id");
    });
  });

  // ---------------------------------------------------------------------------
  // C1: DROP activity_log
  // ---------------------------------------------------------------------------

  describe("C1: activity_log dropped", () => {
    it("MIG-0046-010: up drops activity_log table", () => {
      apply0046Up(db);
      expect(getTableNames(db)).not.toContain("activity_log");
    });

    it("MIG-0046-011: down restores activity_log table", () => {
      apply0046Up(db);
      apply0046Down(db);
      expect(getTableNames(db)).toContain("activity_log");
    });

    it("MIG-0046-012: down restores idx_activity_task index", () => {
      apply0046Up(db);
      apply0046Down(db);
      expect(getIndexNames(db, "activity_log")).toContain("idx_activity_task");
    });
  });

  // ---------------------------------------------------------------------------
  // C2: Autopilots split
  // ---------------------------------------------------------------------------

  describe("C2: autopilots split into 3 tables", () => {
    it("MIG-0046-020: up creates autopilot_triggers table", () => {
      apply0046Up(db);
      expect(getTableNames(db)).toContain("autopilot_triggers");
    });

    it("MIG-0046-021: up creates autopilot_runs table", () => {
      apply0046Up(db);
      expect(getTableNames(db)).toContain("autopilot_runs");
    });

    it("MIG-0046-022: up drops trigger_kind / cron_expression / webhook_token / last_fired_at from autopilots", () => {
      apply0046Up(db);
      const cols = getColumns(db, "autopilots");
      expect(cols).not.toContain("trigger_kind");
      expect(cols).not.toContain("cron_expression");
      expect(cols).not.toContain("webhook_token");
      expect(cols).not.toContain("last_fired_at");
    });

    it("MIG-0046-023: up adds concurrency_policy to autopilots with default 'skip'", () => {
      apply0046Up(db);
      const cols = getColumns(db, "autopilots");
      expect(cols).toContain("concurrency_policy");
      const info = db.pragma("table_info(autopilots)") as ColumnInfo[];
      const concurrencyCol = info.find((c) => c.name === "concurrency_policy");
      expect(concurrencyCol).toBeDefined();
      // SQLite stores default as a string literal — strip quotes for comparison.
      expect(concurrencyCol?.dflt_value?.replace(/'/g, "")).toBe("skip");
      expect(concurrencyCol?.notnull).toBe(1);
    });

    it("MIG-0046-024: up migrates existing autopilot trigger data into autopilot_triggers", () => {
      // Seed 0045-era autopilot rows BEFORE 0046
      db.exec(`
        INSERT INTO agents (id, slug, name, source_path)
        VALUES ('agent_1', 'test-agent', 'Test Agent', '/tmp/agent.md');
        INSERT INTO autopilots (id, name, agent_id, task_title_template, trigger_kind, cron_expression, acceptance_mode)
        VALUES ('auto_1', 'Test', 'agent_1', 'Run {now}', 'schedule', '0 9 * * MON', 'suggest');
      `);

      apply0046Up(db);

      const triggers = db
        .prepare("SELECT * FROM autopilot_triggers WHERE autopilot_id = ?")
        .all("auto_1") as Array<{
        id: string;
        autopilot_id: string;
        kind: string;
        cron_expression: string | null;
        enabled: number;
      }>;
      expect(triggers.length).toBe(1);
      expect(triggers[0].id).toBe("atrig_auto_1");
      expect(triggers[0].kind).toBe("schedule");
      expect(triggers[0].cron_expression).toBe("0 9 * * MON");
      expect(triggers[0].enabled).toBe(1);
    });

    it("MIG-0046-025: up creates expected indexes on autopilot_triggers and autopilot_runs", () => {
      apply0046Up(db);
      expect(getIndexNames(db, "autopilot_triggers")).toContain(
        "idx_autopilot_triggers_autopilot",
      );
      expect(getIndexNames(db, "autopilot_triggers")).toContain(
        "idx_autopilot_triggers_next_run",
      );
      const runIdx = getIndexNames(db, "autopilot_runs");
      expect(runIdx).toContain("idx_autopilot_runs_autopilot");
      expect(runIdx).toContain("idx_autopilot_runs_status");
      expect(runIdx).toContain("idx_autopilot_runs_task");
    });

    it("MIG-0046-026: autopilot_runs.status defaults to 'proposed' (AI-WITH-YOU seam)", () => {
      apply0046Up(db);
      // Seed minimal autopilot + agent
      db.exec(`
        INSERT INTO agents (id, slug, name, source_path)
        VALUES ('agent_2', 'ap-agent', 'Autopilot Agent', '/tmp/a.md');
        INSERT INTO autopilots (id, name, agent_id, task_title_template)
        VALUES ('auto_2', 'AP Two', 'agent_2', 'Title');
        INSERT INTO autopilot_runs (id, autopilot_id, source, proposed_title)
        VALUES ('arun_1', 'auto_2', 'manual', 'Proposal');
      `);
      const row = db
        .prepare("SELECT status FROM autopilot_runs WHERE id = ?")
        .get("arun_1") as { status: string };
      expect(row.status).toBe("proposed");
    });

    it("MIG-0046-027: down restores trigger_kind / cron_expression / webhook_token / last_fired_at on autopilots", () => {
      apply0046Up(db);
      apply0046Down(db);
      const cols = getColumns(db, "autopilots");
      expect(cols).toContain("trigger_kind");
      expect(cols).toContain("cron_expression");
      expect(cols).toContain("webhook_token");
      expect(cols).toContain("last_fired_at");
      expect(cols).not.toContain("concurrency_policy");
    });

    it("MIG-0046-028: down drops autopilot_triggers and autopilot_runs tables", () => {
      apply0046Up(db);
      apply0046Down(db);
      const tables = getTableNames(db);
      expect(tables).not.toContain("autopilot_triggers");
      expect(tables).not.toContain("autopilot_runs");
    });
  });

  // ---------------------------------------------------------------------------
  // C3: DROP para_tasks.position
  // ---------------------------------------------------------------------------

  describe("C3: para_tasks.position dropped", () => {
    it("MIG-0046-030: up drops para_tasks.position column", () => {
      apply0046Up(db);
      expect(getColumns(db, "para_tasks")).not.toContain("position");
    });

    it("MIG-0046-031: sort_order still present after dropping position (sortOrder is canonical)", () => {
      apply0046Up(db);
      expect(getColumns(db, "para_tasks")).toContain("sort_order");
    });

    it("MIG-0046-032: down restores para_tasks.position column", () => {
      apply0046Up(db);
      apply0046Down(db);
      expect(getColumns(db, "para_tasks")).toContain("position");
    });
  });

  // ---------------------------------------------------------------------------
  // M1: DROP session_index.para_task_run_id
  // ---------------------------------------------------------------------------

  describe("M1: session_index.para_task_run_id dropped", () => {
    it("MIG-0046-040: up drops session_index.para_task_run_id column", () => {
      apply0046Up(db);
      expect(getColumns(db, "session_index")).not.toContain("para_task_run_id");
    });

    it("MIG-0046-041: up drops idx_session_task_run index", () => {
      apply0046Up(db);
      expect(getIndexNames(db, "session_index")).not.toContain(
        "idx_session_task_run",
      );
    });

    it("MIG-0046-042: down restores para_task_run_id column + idx_session_task_run index", () => {
      apply0046Up(db);
      apply0046Down(db);
      expect(getColumns(db, "session_index")).toContain("para_task_run_id");
      expect(getIndexNames(db, "session_index")).toContain(
        "idx_session_task_run",
      );
    });
  });

  // ---------------------------------------------------------------------------
  // M2: ADD para_task_comments.parent_id
  // ---------------------------------------------------------------------------

  describe("M2: para_task_comments.parent_id added", () => {
    it("MIG-0046-050: up adds para_task_comments.parent_id column", () => {
      apply0046Up(db);
      expect(getColumns(db, "para_task_comments")).toContain("parent_id");
    });

    it("MIG-0046-051: up creates idx_task_comments_parent index", () => {
      apply0046Up(db);
      expect(getIndexNames(db, "para_task_comments")).toContain(
        "idx_task_comments_parent",
      );
    });

    it("MIG-0046-052: parent_id self-FK with CASCADE — deleting parent deletes replies", () => {
      apply0046Up(db);
      // Seed task + two comments: one parent + one reply
      db.exec(`
        INSERT INTO para_tasks (id, title, status, source_path, created_at, updated_at)
        VALUES ('task_1', 'Task', 'todo', '/tmp/x', '2026-04-22', '2026-04-22');
        INSERT INTO para_task_comments (id, task_id, author_type, body_md)
        VALUES ('cmt_parent', 'task_1', 'user', 'parent comment');
        INSERT INTO para_task_comments (id, task_id, author_type, body_md, parent_id)
        VALUES ('cmt_reply', 'task_1', 'user', 'reply', 'cmt_parent');
      `);
      // Delete the parent — CASCADE must remove the reply
      db.prepare("DELETE FROM para_task_comments WHERE id = ?").run(
        "cmt_parent",
      );
      const remaining = db
        .prepare("SELECT COUNT(*) as c FROM para_task_comments")
        .get() as { c: number };
      expect(remaining.c).toBe(0);
    });

    it("MIG-0046-053: down drops parent_id column + index", () => {
      apply0046Up(db);
      apply0046Down(db);
      expect(getColumns(db, "para_task_comments")).not.toContain("parent_id");
      expect(getIndexNames(db, "para_task_comments")).not.toContain(
        "idx_task_comments_parent",
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Version stamp + idempotency
  // ---------------------------------------------------------------------------

  describe("Version stamp + idempotency", () => {
    it("MIG-0046-060: up stamps schema_migrations with version 46", () => {
      apply0046Up(db);
      const row = db
        .prepare("SELECT version FROM schema_migrations WHERE version = 46")
        .get() as { version: number } | undefined;
      expect(row?.version).toBe(46);
    });

    it("MIG-0046-061: down removes the version-46 stamp", () => {
      apply0046Up(db);
      apply0046Down(db);
      const row = db
        .prepare("SELECT version FROM schema_migrations WHERE version = 46")
        .get() as { version: number } | undefined;
      expect(row).toBeUndefined();
    });

    it("MIG-0046-062: up → down → up is idempotent (final state matches first up)", () => {
      apply0046Up(db);
      apply0046Down(db);
      apply0046Up(db);

      // Final state matches first up:
      const tables = getTableNames(db);
      expect(tables).not.toContain("activity_log");
      expect(tables).toContain("autopilot_triggers");
      expect(tables).toContain("autopilot_runs");

      const taskCols = getColumns(db, "para_tasks");
      expect(taskCols).not.toContain("position");

      const sessionCols = getColumns(db, "session_index");
      expect(sessionCols).not.toContain("para_task_run_id");

      const commentCols = getColumns(db, "para_task_comments");
      expect(commentCols).toContain("parent_id");

      const autopilotCols = getColumns(db, "autopilots");
      expect(autopilotCols).not.toContain("trigger_kind");
      expect(autopilotCols).toContain("concurrency_policy");
    });
  });
});
