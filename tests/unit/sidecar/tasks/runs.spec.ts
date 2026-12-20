/**
 * Task Runs state-machine tests.
 *
 * IMPL-001, plan §5 Phase 1.
 *
 * Strategy: spin up an in-memory SQLite DB with just the slice of schema we
 * need (agents + para_tasks + para_task_runs). Matches migration 0045 CHECK
 * constraints exactly.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  createRun,
  updateStatus,
  setSessionId,
  completeRun,
  getRun,
  listRuns,
  assertValidTransition,
  _internals,
} from "../../../../src-tauri/sidecar/tasks/runs.mjs";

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
      title TEXT,
      status TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT
    );
    CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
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
    INSERT INTO agents (id, name, slug, source_path) VALUES ('agent_test', 'Test Agent', 'test', '/tmp/test.md');
    INSERT INTO para_tasks (id, title) VALUES ('task_abc', 'Test task');
  `);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-runs-test-"));
  dbPath = join(tempDir, "test.db");
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  setupSchema(db);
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

describe("tasks/runs — createRun", () => {
  it("inserts a row in queued status with the expected shape", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    expect(id).toMatch(/^run_/);
    const row = getRun(id);
    expect(row).toBeTruthy();
    expect(row.status).toBe("queued");
    expect(row.source).toBe("manual");
    expect(row.taskId).toBe("task_abc");
    expect(row.agentId).toBe("agent_test");
  });

  it("rejects missing taskId / agentId", () => {
    expect(() =>
      createRun({ taskId: "", agentId: "agent_test" } as any),
    ).toThrow(/taskId/);
    expect(() => createRun({ taskId: "task_abc", agentId: "" } as any)).toThrow(
      /agentId/,
    );
  });

  it("rejects unknown source", () => {
    expect(() =>
      createRun({
        taskId: "task_abc",
        agentId: "agent_test",
        source: "bogus" as any,
      }),
    ).toThrow(/source/);
  });
});

describe("tasks/runs — state machine", () => {
  it("accepts queued → dispatched → running → completed", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    updateStatus(id, "dispatched");
    expect(getRun(id).status).toBe("dispatched");
    updateStatus(id, "running");
    expect(getRun(id).status).toBe("running");
    completeRun(id, { status: "completed" });
    expect(getRun(id).status).toBe("completed");
    expect(getRun(id).completedAt).toBeTruthy();
  });

  it("accepts queued → cancelled directly", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    completeRun(id, { status: "cancelled" });
    expect(getRun(id).status).toBe("cancelled");
  });

  it("accepts running → failed with error text", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    updateStatus(id, "running");
    completeRun(id, { status: "failed", error: "auth refused" });
    const row = getRun(id);
    expect(row.status).toBe("failed");
    expect(row.error).toBe("auth refused");
  });

  it("rejects running → queued (regression direction)", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    updateStatus(id, "running");
    expect(() => updateStatus(id, "queued")).toThrow(
      /invalid status transition/,
    );
  });

  it("rejects terminal → anything (no resurrection)", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    completeRun(id, { status: "completed" });
    expect(() => updateStatus(id, "running")).toThrow(
      /invalid status transition/,
    );
    // Second completeRun is also rejected because completed is terminal.
    expect(() => completeRun(id, { status: "failed" })).toThrow(
      /invalid status transition/,
    );
  });

  it("assertValidTransition exposes the canonical rules", () => {
    expect(() => assertValidTransition("queued", "running")).not.toThrow();
    expect(() => assertValidTransition("running", "completed")).not.toThrow();
    expect(() => assertValidTransition("completed", "queued")).toThrow(
      /invalid status transition/,
    );
    expect(() => assertValidTransition("nope" as any, "queued")).toThrow(
      /unknown current/,
    );
  });
});

describe("tasks/runs — setSessionId + listRuns + finalOutput", () => {
  it("setSessionId persists the SDK session id", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    setSessionId(id, "sdk_sess_42");
    expect(getRun(id).sdkSessionId).toBe("sdk_sess_42");
  });

  it("completeRun with finalOutput serialises to result_json", () => {
    const id = createRun({ taskId: "task_abc", agentId: "agent_test" });
    completeRun(id, { status: "completed", finalOutput: { cost: 1.23 } });
    expect(getRun(id).resultJson).toBe('{"cost":1.23}');
  });

  it("listRuns filters by status and caps with limit", () => {
    const a = createRun({ taskId: "task_abc", agentId: "agent_test" });
    const b = createRun({ taskId: "task_abc", agentId: "agent_test" });
    updateStatus(a, "running");
    completeRun(b, { status: "completed" });

    const running = listRuns({ status: "running" }) as Array<{ id: string }>;
    expect(running.map((r) => r.id)).toEqual([a]);

    const limited = listRuns({ taskId: "task_abc", limit: 1 }) as Array<{
      id: string;
    }>;
    expect(limited.length).toBe(1);
  });
});

describe("tasks/runs — exports", () => {
  it("exposes the transition table for inspection/testing", () => {
    expect(_internals.ALLOWED_TRANSITIONS.queued).toContain("running");
    expect(_internals.TERMINAL_STATES.has("completed")).toBe(true);
    expect(_internals.ALL_STATES.has("queued")).toBe(true);
  });
});
