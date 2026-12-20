/**
 * Integration: full autopilot lifecycle (WFS-multica-backend-port, IMPL-004).
 *
 * Covers:
 *   1. fire → proposal row appears with no para_tasks side-effect
 *   2. accept → para_tasks + para_task_runs rows written, autopilot_run
 *      transitions to 'accepted' with task_id + task_run_id populated
 *   3. dismiss → autopilot_run transitions to 'dismissed' with no task rows
 *   4. executor dispatch hook routes `payload.type='autopilot'` → fireAutopilot
 *   5. seed script creates the Daily morning brief autopilot + trigger
 *      idempotently when an agent exists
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
} from "../../src-tauri/sidecar/autopilot/runner.mjs";
import { executeIsolated } from "../../src-tauri/sidecar/cron/executor.mjs";
import { seedDefaultAutopilots } from "../../scripts/seed-default-autopilots.mjs";

let tempDir: string;
let dbPath: string;
let prevDbPath: string | undefined;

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

    CREATE TABLE cron_jobs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      schedule_kind TEXT NOT NULL,
      schedule_config TEXT NOT NULL,
      payload TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_paused INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function seedAgent(db: any, slug: string, path: string) {
  db.prepare(
    `INSERT INTO agents (id, name, slug, source_path) VALUES (?, ?, ?, ?)`,
  ).run(`agent_${slug}`, `Agent ${slug}`, slug, path);
}

function seedAutopilot(
  db: any,
  id: string,
  fields: Record<string, unknown> = {},
) {
  const f = {
    agent_id: "agent_planner",
    name: "Test Autopilot",
    task_title_template: "Test — {{date}}",
    priority: 3,
    status: "active",
    acceptance_mode: "suggest",
    concurrency_policy: "skip",
    ...fields,
  };
  db.prepare(
    `INSERT INTO autopilots (
        id, name, agent_id, task_title_template, priority, status,
        acceptance_mode, concurrency_policy
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    f.name,
    f.agent_id,
    f.task_title_template,
    f.priority,
    f.status,
    f.acceptance_mode,
    f.concurrency_policy,
  );
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-autopilot-int-"));
  dbPath = join(tempDir, "test.db");
  const agentPath = join(tempDir, "planner.md");
  writeFileSync(agentPath, `---\nslug: planner\n---\n# Planner agent`, "utf-8");

  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  setupSchema(db);
  seedAgent(db, "planner", agentPath);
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
// Lifecycle — fire → accept
// ============================================================================

describe("autopilot lifecycle: fire → accept", () => {
  it("fires proposal then accept produces task + task_run", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    seedAutopilot(db, "auto_lifecycle_1");
    db.close();

    // Step 1: fire → proposed
    const fire = fireAutopilot("auto_lifecycle_1");
    expect(fire.status).toBe("proposed");

    // Assert: no para_tasks rows yet — AI-WITH-YOU gate holds.
    const dbAfterFire = new DatabaseSync(dbPath);
    expect(
      dbAfterFire.prepare(`SELECT COUNT(*) AS n FROM para_tasks`).get().n,
    ).toBe(0);
    expect(
      dbAfterFire.prepare(`SELECT COUNT(*) AS n FROM para_task_runs`).get().n,
    ).toBe(0);
    dbAfterFire.close();

    // Step 2: accept → para_tasks + para_task_runs
    const accept = acceptProposal(fire.autopilotRunId!);
    expect(accept.taskId).toBeTruthy();
    expect(accept.taskRunId).toBeTruthy();

    const dbAfterAccept = new DatabaseSync(dbPath);
    const task = dbAfterAccept
      .prepare(`SELECT * FROM para_tasks WHERE id = ?`)
      .get(accept.taskId);
    expect(task.status).toBe("queued");
    expect(task.title).toContain("Test — ");

    const taskRun = dbAfterAccept
      .prepare(`SELECT * FROM para_task_runs WHERE id = ?`)
      .get(accept.taskRunId);
    expect(taskRun.status).toBe("queued");
    expect(taskRun.source).toBe("autopilot");
    expect(taskRun.agent_id).toBe("agent_planner");

    const runRow = dbAfterAccept
      .prepare(`SELECT * FROM autopilot_runs WHERE id = ?`)
      .get(fire.autopilotRunId);
    expect(runRow.status).toBe("accepted");
    expect(runRow.decided_at).not.toBeNull();
    dbAfterAccept.close();
  });
});

// ============================================================================
// Lifecycle — fire → dismiss
// ============================================================================

describe("autopilot lifecycle: fire → dismiss", () => {
  it("dismissing a proposal leaves no para_tasks side-effects", () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    seedAutopilot(db, "auto_lifecycle_dismiss");
    db.close();

    const fire = fireAutopilot("auto_lifecycle_dismiss");
    dismissProposal(fire.autopilotRunId!, { reason: "not relevant today" });

    const db2 = new DatabaseSync(dbPath);
    const runRow = db2
      .prepare(`SELECT * FROM autopilot_runs WHERE id = ?`)
      .get(fire.autopilotRunId);
    expect(runRow.status).toBe("dismissed");
    expect(runRow.error).toBe("not relevant today");

    expect(db2.prepare(`SELECT COUNT(*) AS n FROM para_tasks`).get().n).toBe(0);
    expect(
      db2.prepare(`SELECT COUNT(*) AS n FROM para_task_runs`).get().n,
    ).toBe(0);
    db2.close();
  });
});

// ============================================================================
// Cron executor dispatch hook
// ============================================================================

describe("cron/executor.mjs autopilot dispatch", () => {
  it("routes payload.type='autopilot' to runner.fireAutopilot", async () => {
    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    seedAutopilot(db, "auto_dispatch_1");
    db.close();

    // Synthesize a cron job row shape matching cron_jobs.
    const job = {
      id: "cron_autopilot_test",
      payload: JSON.stringify({
        type: "autopilot",
        autopilotId: "auto_dispatch_1",
        triggerId: null,
      }),
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await executeIsolated(job as any, {} as any);

    // executeAutopilotIsolated returns a synthetic ExecutionResult.
    expect(result.costUsd).toBe(0);
    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
    expect(result.sessionId).toBeNull();

    const payload = JSON.parse(result.result!);
    expect(payload.kind).toBe("autopilot");
    expect(payload.status).toBe("proposed");
    expect(payload.autopilotRunId).toMatch(/^arun_/);

    // And the DB has the proposed row.
    const db2 = new DatabaseSync(dbPath);
    const row = db2
      .prepare(`SELECT * FROM autopilot_runs WHERE id = ?`)
      .get(payload.autopilotRunId);
    expect(row.source).toBe("schedule");
    expect(row.autopilot_id).toBe("auto_dispatch_1");
    db2.close();
  });
});

// ============================================================================
// Seed script
// ============================================================================

describe("seedDefaultAutopilots", () => {
  it("creates Daily morning brief + schedule trigger when an agent exists", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const report = seedDefaultAutopilots() as any;
    expect(report.ran).toBe(true);
    expect(report.results).toHaveLength(1);
    expect(report.results[0].seeded).toBe(true);

    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    const autopilot = db
      .prepare(`SELECT * FROM autopilots WHERE id = ?`)
      .get("auto_seed_daily_morning_brief");
    expect(autopilot).toBeDefined();
    expect(autopilot.acceptance_mode).toBe("suggest"); // AI-WITH-YOU gate
    expect(autopilot.agent_id).toBe("agent_planner");

    const trigger = db
      .prepare(`SELECT * FROM autopilot_triggers WHERE id = ?`)
      .get("atrig_seed_daily_morning_brief");
    expect(trigger).toBeDefined();
    expect(trigger.kind).toBe("schedule");
    expect(trigger.cron_expression).toBe("0 8 * * 1-5");
    db.close();
  });

  it("is idempotent — repeated calls do not duplicate", () => {
    seedDefaultAutopilots();
    seedDefaultAutopilots();

    const { DatabaseSync } = require_("node:sqlite");
    const db = new DatabaseSync(dbPath);
    const count = db
      .prepare(
        `SELECT COUNT(*) AS n FROM autopilots WHERE id LIKE 'auto_seed_%'`,
      )
      .get().n;
    expect(count).toBe(1);

    const triggerCount = db
      .prepare(
        `SELECT COUNT(*) AS n FROM autopilot_triggers WHERE id LIKE 'atrig_seed_%'`,
      )
      .get().n;
    expect(triggerCount).toBe(1);
    db.close();
  });

  it("returns no_db_path when ORION_DB_PATH is unset", () => {
    const prev = process.env.ORION_DB_PATH;
    delete process.env.ORION_DB_PATH;
    try {
      const report = seedDefaultAutopilots();
      expect(report.ran).toBe(false);
      expect((report as any).reason).toBe("no_db_path");
    } finally {
      process.env.ORION_DB_PATH = prev;
    }
  });
});
