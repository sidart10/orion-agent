/**
 * Autopilot Runner tests (WFS-multica-backend-port, IMPL-004).
 *
 * Covers template rendering, AI-WITH-YOU suggest-default behavior, auto-path
 * behavior with opt-in, concurrency policy (skip / queue / replace),
 * acceptance + dismiss state machines.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  fireAutopilot,
  acceptProposal,
  dismissProposal,
  renderTitle,
  defaultTitleVars,
  __TEST_ONLY__,
} from "../../../../src-tauri/sidecar/autopilot/runner.mjs";

let tempDir: string;
let dbPath: string;
let agentPath: string;
let prevDbPath: string | undefined;

/** Minimum viable schema slice — agents + autopilots + runs + task_runs. */
function setupSchema(db: any): void {
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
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

    CREATE TABLE para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3,
      project_id TEXT,
      notes TEXT,
      tags TEXT,
      source_path TEXT NOT NULL,
      created_by TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE conversations (id TEXT PRIMARY KEY);

    CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
      conversation_id TEXT,
      sdk_session_id TEXT,
      work_dir TEXT,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'dispatched', 'running', 'completed', 'failed', 'cancelled')),
      source TEXT NOT NULL DEFAULT 'manual'
        CHECK (source IN ('manual', 'autopilot', 'mention', 'webhook', 'api')),
      error TEXT,
      result_json TEXT,
      dispatched_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE autopilots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      project_id TEXT,
      task_title_template TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'paused', 'archived')),
      acceptance_mode TEXT NOT NULL DEFAULT 'suggest'
        CHECK (acceptance_mode IN ('suggest', 'auto')),
      concurrency_policy TEXT NOT NULL DEFAULT 'skip'
        CHECK (concurrency_policy IN ('skip', 'queue', 'replace')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE autopilot_triggers (
      id TEXT PRIMARY KEY,
      autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('schedule', 'webhook', 'mention', 'api')),
      enabled INTEGER NOT NULL DEFAULT 1,
      cron_expression TEXT,
      timezone TEXT DEFAULT 'UTC',
      next_run_at TEXT,
      webhook_token TEXT,
      label TEXT,
      last_fired_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE autopilot_runs (
      id TEXT PRIMARY KEY,
      autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
      trigger_id TEXT REFERENCES autopilot_triggers(id) ON DELETE SET NULL,
      source TEXT NOT NULL CHECK (source IN ('schedule', 'manual', 'webhook', 'api', 'mention')),
      status TEXT NOT NULL DEFAULT 'proposed'
        CHECK (status IN ('proposed', 'accepted', 'dismissed', 'auto_enqueued', 'running', 'completed', 'failed', 'skipped')),
      proposed_title TEXT NOT NULL,
      proposed_notes TEXT,
      task_id TEXT REFERENCES para_tasks(id) ON DELETE SET NULL,
      task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
      triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
      decided_at TEXT,
      completed_at TEXT,
      error TEXT
    );
  `);
}

function insertAgent(db: any, id: string, slug: string, sourcePath: string) {
  db.prepare(
    `INSERT INTO agents (id, name, slug, source_path) VALUES (?, ?, ?, ?)`,
  ).run(id, `Agent ${slug}`, slug, sourcePath);
}

function insertAutopilot(
  db: any,
  id: string,
  fields: Partial<{
    name: string;
    agent_id: string;
    task_title_template: string;
    acceptance_mode: "suggest" | "auto";
    concurrency_policy: "skip" | "queue" | "replace";
    status: "active" | "paused" | "archived";
    priority: number;
    project_id: string;
  }> = {},
) {
  const f = {
    name: "Test autopilot",
    agent_id: "agent_test",
    task_title_template: "Test — {{date}}",
    acceptance_mode: "suggest",
    concurrency_policy: "skip",
    status: "active",
    priority: 3,
    project_id: null,
    ...fields,
  };
  db.prepare(
    `INSERT INTO autopilots (
        id, name, agent_id, project_id, task_title_template, priority,
        status, acceptance_mode, concurrency_policy
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    f.name,
    f.agent_id,
    f.project_id,
    f.task_title_template,
    f.priority,
    f.status,
    f.acceptance_mode,
    f.concurrency_policy,
  );
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-autopilot-test-"));
  dbPath = join(tempDir, "test.db");
  agentPath = join(tempDir, "test-agent.md");
  writeFileSync(agentPath, `---\nslug: test\n---\n# Test agent body`, "utf-8");

  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  setupSchema(db);
  insertAgent(db, "agent_test", "test", agentPath);
  db.close();

  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;
});

afterEach(() => {
  if (prevDbPath === undefined) {
    delete process.env.ORION_DB_PATH;
  } else {
    process.env.ORION_DB_PATH = prevDbPath;
  }
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

// ============================================================================
// Template rendering
// ============================================================================

describe("renderTitle", () => {
  it("substitutes {{var}} tokens", () => {
    expect(renderTitle("Hello {{name}}", { name: "World" })).toBe(
      "Hello World",
    );
  });

  it("leaves unknown tokens untouched", () => {
    expect(renderTitle("Hi {{missing}}", {})).toBe("Hi {{missing}}");
  });

  it("tolerates whitespace inside braces", () => {
    expect(renderTitle("x={{ v }}", { v: "1" })).toBe("x=1");
  });

  it("returns empty string for non-string template", () => {
    expect(renderTitle(null, { x: "1" })).toBe("");
  });
});

describe("defaultTitleVars", () => {
  it("includes date and time keys", () => {
    const vars = defaultTitleVars(new Date("2026-04-22T08:15:00Z"));
    expect(vars.date).toBe("2026-04-22");
    expect(vars.time).toBe("08:15");
    expect(vars.datetime).toBe("2026-04-22T08:15:00.000Z");
  });
});

// ============================================================================
// fireAutopilot — AI-WITH-YOU gate (suggest is default path)
// ============================================================================

describe("fireAutopilot suggest path (AI-WITH-YOU default)", () => {
  it("creates a proposed autopilot_run and NO para_task row", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_1");
    db.close();

    const result = fireAutopilot("auto_1");

    expect(result.status).toBe("proposed");
    expect(result.autopilotRunId).toMatch(/^arun_/);
    expect(result.title).toContain("Test — ");

    // Verify DB state.
    const db2 = new DatabaseSync(dbPath);
    const runRow = db2
      .prepare(`SELECT * FROM autopilot_runs WHERE id = ?`)
      .get(result.autopilotRunId);
    expect(runRow.status).toBe("proposed");
    expect(runRow.task_id).toBeNull();
    expect(runRow.task_run_id).toBeNull();

    const taskRows = db2.prepare(`SELECT * FROM para_tasks`).all();
    expect(taskRows).toHaveLength(0); // CRITICAL: no para_tasks row before user accepts.
    db2.close();
  });

  it("substitutes template vars with defaults + project", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_1", {
      task_title_template: "Brief — {{date}} — {{project}}",
      project_id: "proj_alpha",
    });
    db.close();

    const result = fireAutopilot("auto_1");
    expect(result.title).toContain("proj_alpha");
    expect(result.title).toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

// ============================================================================
// fireAutopilot — auto path (explicit opt-in required elsewhere; here we just
// verify the state transitions are correct when acceptance_mode IS 'auto')
// ============================================================================

describe("fireAutopilot auto path", () => {
  it("creates para_tasks + para_task_runs rows atomically", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_2", { acceptance_mode: "auto" });
    db.close();

    const result = fireAutopilot("auto_2");

    expect(result.status).toBe("auto_enqueued");
    expect(result.taskId).toMatch(/^task_/);
    expect(result.taskRunId).toMatch(/^run_/);

    const db2 = new DatabaseSync(dbPath);
    const runRow = db2
      .prepare(`SELECT * FROM autopilot_runs WHERE id = ?`)
      .get(result.autopilotRunId);
    expect(runRow.status).toBe("auto_enqueued");
    expect(runRow.task_id).toBe(result.taskId);
    expect(runRow.task_run_id).toBe(result.taskRunId);

    const taskRow = db2
      .prepare(`SELECT * FROM para_tasks WHERE id = ?`)
      .get(result.taskId);
    expect(taskRow.status).toBe("queued");

    const trRow = db2
      .prepare(`SELECT * FROM para_task_runs WHERE id = ?`)
      .get(result.taskRunId);
    expect(trRow.status).toBe("queued");
    expect(trRow.source).toBe("autopilot");
    db2.close();
  });
});

// ============================================================================
// Concurrency policy
// ============================================================================

describe("concurrency policy", () => {
  it("skip: writes a 'skipped' row when a live run exists", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_3", { concurrency_policy: "skip" });
    db.close();

    const first = fireAutopilot("auto_3");
    expect(first.status).toBe("proposed");

    const second = fireAutopilot("auto_3");
    expect(second.status).toBe("skipped");
    expect(second.skippedReason).toMatch(/concurrency=skip/);
  });

  it("replace: marks existing live runs 'skipped' then inserts a new proposed", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_4", { concurrency_policy: "replace" });
    db.close();

    const first = fireAutopilot("auto_4");
    const second = fireAutopilot("auto_4");

    expect(second.status).toBe("proposed");

    const db2 = new DatabaseSync(dbPath);
    const firstRow = db2
      .prepare(`SELECT status FROM autopilot_runs WHERE id = ?`)
      .get(first.autopilotRunId);
    expect(firstRow.status).toBe("skipped");
    db2.close();
  });

  it("queue: both rows remain 'proposed'", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_5", { concurrency_policy: "queue" });
    db.close();

    const first = fireAutopilot("auto_5");
    const second = fireAutopilot("auto_5");

    expect(first.status).toBe("proposed");
    expect(second.status).toBe("proposed");
  });

  it("paused autopilot: 'skipped' row with autopilot-status reason", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_6", { status: "paused" });
    db.close();

    const result = fireAutopilot("auto_6");
    expect(result.status).toBe("skipped");
    expect(result.skippedReason).toMatch(/paused/);
  });
});

// ============================================================================
// Accept / Dismiss
// ============================================================================

describe("acceptProposal", () => {
  it("promotes a proposed run into accepted with task_id + task_run_id", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_7");
    db.close();

    const fire = fireAutopilot("auto_7");
    const accept = acceptProposal(fire.autopilotRunId!);

    expect(accept.taskId).toMatch(/^task_/);
    expect(accept.taskRunId).toMatch(/^run_/);

    const db2 = new DatabaseSync(dbPath);
    const row = db2
      .prepare(`SELECT * FROM autopilot_runs WHERE id = ?`)
      .get(fire.autopilotRunId);
    expect(row.status).toBe("accepted");
    expect(row.task_id).toBe(accept.taskId);
    expect(row.task_run_id).toBe(accept.taskRunId);
    expect(row.decided_at).not.toBeNull();
    db2.close();
  });

  it("rejects non-proposed runs", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_8");
    db.close();

    const fire = fireAutopilot("auto_8");
    acceptProposal(fire.autopilotRunId!);
    // Second accept should fail because status is now 'accepted'.
    expect(() => acceptProposal(fire.autopilotRunId!)).toThrow(
      /status=accepted/,
    );
  });

  it("throws for missing run", () => {
    expect(() => acceptProposal("arun_nope")).toThrow(/not found/);
  });
});

describe("dismissProposal", () => {
  it("marks proposed run 'dismissed' and writes no task rows", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_9");
    db.close();

    const fire = fireAutopilot("auto_9");
    dismissProposal(fire.autopilotRunId!, { reason: "not today" });

    const db2 = new DatabaseSync(dbPath);
    const row = db2
      .prepare(`SELECT * FROM autopilot_runs WHERE id = ?`)
      .get(fire.autopilotRunId);
    expect(row.status).toBe("dismissed");
    expect(row.error).toBe("not today");

    const tasks = db2.prepare(`SELECT * FROM para_tasks`).all();
    expect(tasks).toHaveLength(0);
    db2.close();
  });

  it("rejects non-proposed runs", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_10");
    db.close();

    const fire = fireAutopilot("auto_10");
    acceptProposal(fire.autopilotRunId!);
    expect(() => dismissProposal(fire.autopilotRunId!)).toThrow(
      /status=accepted/,
    );
  });
});

// ============================================================================
// Helpers
// ============================================================================

describe("__TEST_ONLY__.getLiveRuns", () => {
  it("returns empty when no runs exist", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    insertAutopilot(db, "auto_11");
    try {
      const live = __TEST_ONLY__.getLiveRuns(db, "auto_11");
      expect(live).toEqual([]);
    } finally {
      db.close();
    }
  });
});
