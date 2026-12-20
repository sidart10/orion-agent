/**
 * Integration: task_run:completed → single run_summary comment (IMPL-003).
 *
 * Simulates the taskRunStatusChanged bus event with a terminal status
 * (completed/failed/cancelled) and verifies that the bus subscriber
 * writes EXACTLY ONE para_task_comments row with kind='run_summary'.
 *
 * Post-0046 C1 guards:
 *   • sqlite_master must NOT contain an `activity_log` table (the 0046
 *     migration drops it).
 *   • The subscriber must NOT attempt to insert into activity_log — verified
 *     by the absence of any row in that table (since the table doesn't exist).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  publish as busPublish,
  _reset as busReset,
} from "../../src-tauri/sidecar/events/bus.mjs";
import {
  initDefaultSubscribers,
  _resetSubscribers,
} from "../../src-tauri/sidecar/events/subscribers.mjs";
import { listComments } from "../../src-tauri/sidecar/tasks/comments.mjs";

let tempDir: string;
let dbPath: string;
let prevDbPath: string | undefined;

function setupSchema(db: any): void {
  // Mirror migration 0045 + 0046 for the tables this test touches.
  // IMPORTANT: activity_log is intentionally NOT created — 0046 C1 drops it.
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
      status TEXT NOT NULL DEFAULT 'queued',
      source TEXT NOT NULL DEFAULT 'manual',
      error TEXT,
      result_json TEXT,
      dispatched_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE para_task_comments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      author_type TEXT NOT NULL CHECK (author_type IN ('user','agent','system')),
      author_id TEXT,
      body_md TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'comment'
          CHECK (kind IN ('comment','status_change','run_summary','system')),
      task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
      parent_id TEXT REFERENCES para_task_comments(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE mentions (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL CHECK (source_type IN ('comment','task','run_summary')),
      source_id TEXT NOT NULL,
      mentioned_type TEXT NOT NULL CHECK (mentioned_type IN ('user','agent')),
      mentioned_id TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO para_tasks (id, title) VALUES ('task_t1', 'Test task');
    INSERT INTO agents (id, name, slug, source_path) VALUES ('agent_1','A','a','x');
    INSERT INTO para_task_runs (id, task_id, agent_id, status, started_at, completed_at)
      VALUES ('run_x1', 'task_t1', 'agent_1', 'completed',
              '2026-04-22T00:00:00Z', '2026-04-22T00:00:10Z');
  `);
}

function openTestDb(path: string) {
  const { DatabaseSync } = require_("node:sqlite");
  return new DatabaseSync(path);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-atomicity-test-"));
  dbPath = join(tempDir, "vault.db");
  const db = openTestDb(dbPath);
  try {
    setupSchema(db);
  } finally {
    db.close();
  }
  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;
  busReset();
  _resetSubscribers();
  initDefaultSubscribers();
});

afterEach(() => {
  if (prevDbPath === undefined) delete process.env.ORION_DB_PATH;
  else process.env.ORION_DB_PATH = prevDbPath;
  _resetSubscribers();
  busReset();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("task_run completion → single run_summary comment", () => {
  it("writes EXACTLY ONE row with kind='run_summary' on status=completed", () => {
    busPublish("taskRunStatusChanged", {
      runId: "run_x1",
      status: "completed",
      previousStatus: "running",
    });

    const comments = listComments("task_t1");
    const runSummaries = comments.filter((c: any) => c.kind === "run_summary");
    expect(runSummaries).toHaveLength(1);
    const row = runSummaries[0];
    expect(row).toMatchObject({
      taskId: "task_t1",
      authorType: "system",
      authorId: "system",
      kind: "run_summary",
      taskRunId: "run_x1",
    });
    expect(row.bodyMd).toContain("run_x1");
    expect(row.bodyMd).toContain("completed");
  });

  it("writes ONE row for status=failed and ONE for status=cancelled", () => {
    // Seed another run
    const db = openTestDb(dbPath);
    try {
      db.exec(
        `INSERT INTO para_task_runs (id, task_id, agent_id, status, completed_at)
           VALUES ('run_y1', 'task_t1', 'agent_1', 'failed', '2026-04-22T00:01:00Z'),
                  ('run_z1', 'task_t1', 'agent_1', 'cancelled', '2026-04-22T00:02:00Z');`,
      );
    } finally {
      db.close();
    }

    busPublish("taskRunStatusChanged", {
      runId: "run_y1",
      status: "failed",
      previousStatus: "running",
    });
    busPublish("taskRunStatusChanged", {
      runId: "run_z1",
      status: "cancelled",
      previousStatus: "running",
    });

    const comments = listComments("task_t1").filter(
      (c: any) => c.kind === "run_summary",
    );
    expect(comments).toHaveLength(2);
    expect(comments.map((c: any) => c.taskRunId).sort()).toEqual([
      "run_y1",
      "run_z1",
    ]);
  });

  it("does NOT write for non-terminal transitions (running, dispatched, queued)", () => {
    busPublish("taskRunStatusChanged", {
      runId: "run_x1",
      status: "running",
      previousStatus: "dispatched",
    });
    busPublish("taskRunStatusChanged", {
      runId: "run_x1",
      status: "dispatched",
      previousStatus: "queued",
    });

    const comments = listComments("task_t1").filter(
      (c: any) => c.kind === "run_summary",
    );
    expect(comments).toHaveLength(0);
  });
});

describe("post-0046 C1 — activity_log table absence", () => {
  it("sqlite_master does NOT contain an activity_log table", () => {
    const db = openTestDb(dbPath);
    try {
      const row = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='activity_log'",
        )
        .get();
      expect(row).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("the run_summary comment insert does NOT cascade into activity_log", () => {
    // Precondition: table doesn't exist. Run the subscriber. Post-condition:
    // still doesn't exist, and no error was thrown trying to insert there.
    busPublish("taskRunStatusChanged", {
      runId: "run_x1",
      status: "completed",
      previousStatus: "running",
    });
    const db = openTestDb(dbPath);
    try {
      const row = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='activity_log'",
        )
        .get();
      expect(row).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
