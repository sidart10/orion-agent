/**
 * Integration — multica v2 task-pipeline smoke test (F-005 IMPL-004 / task A.5).
 *
 * A LEAN COMPOSITE smoke: it runs one representative call per pipeline stage
 * AFTER migration 0050 re-enables `feature_agents_v2`. Its unique value is
 * proving the v2 task pipeline still works end-to-end with the flag flipped
 * ON — not re-testing every sub-system (each stage already has dedicated
 * coverage in task-run-persistence.spec.ts / comment-mention-flow.spec.ts).
 *
 * Pipeline stages exercised:
 *   1. create-task     — createRun() → para_task_runs row
 *   2. status-change   — updateStatus() → completeRun() → terminal state final
 *   3. comment         — createComment() → flat para_task_comments row
 *   4. mention         — @agent:<slug> comment → mentions rows + mention:created bus event
 *   5. message-log seq — appendMessage() ×3 → gap-free seq (1,2,3)
 *
 * Harness reuse (per IMPL-004 spec):
 *   • setupSchema — extends the helper from tests/integration/task-run-persistence.spec.ts
 *     (agents + para_tasks + conversations + para_task_runs + task_run_messages),
 *     adding para_task_comments + mentions + user_preferences so the v2 pipeline
 *     and the migration-0050 flag assertion both have their tables.
 *   • bus-subscriber harness — busSubscribe / initDefaultSubscribers, copied from
 *     tests/integration/comment-mention-flow.spec.ts:19-26.
 *
 * NOTE: all sidecar modules + this test use node:sqlite's DatabaseSync — there
 * is no better-sqlite3 dependency, so no NODE_MODULE_VERSION ABI risk.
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
  completeRun,
  getRun,
  assertValidTransition,
} from "../../../src-tauri/sidecar/tasks/runs.mjs";
import {
  configure,
  appendMessage,
  flush,
  shutdown,
  getMessages,
  _internals as msgInternals,
} from "../../../src-tauri/sidecar/tasks/message-log.mjs";
import { createComment } from "../../../src-tauri/sidecar/tasks/comments.mjs";
import {
  subscribe as busSubscribe,
  _reset as busReset,
} from "../../../src-tauri/sidecar/events/bus.mjs";
import {
  initDefaultSubscribers,
  _resetSubscribers,
} from "../../../src-tauri/sidecar/events/subscribers.mjs";

let tempDir: string;
let dbPath: string;
let prevDbPath: string | undefined;

function openRawDb(): any {
  const { DatabaseSync } = require_("node:sqlite");
  return new DatabaseSync(dbPath);
}

/**
 * Apply the migration-0045+0046 v2 task schema. The agents / para_tasks /
 * conversations / para_task_runs / task_run_messages block is copied verbatim
 * from task-run-persistence.spec.ts's setupSchema; para_task_comments + mentions
 * are copied from comment-mention-flow.spec.ts; user_preferences is added so the
 * migration-0050 flag flip has a table to write to.
 */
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
      model TEXT, custom_env TEXT, custom_args TEXT, mcp_config TEXT,
      max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE para_tasks (
      id TEXT PRIMARY KEY, title TEXT, status TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT);
    CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      sdk_session_id TEXT, work_dir TEXT,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'dispatched', 'running', 'completed', 'failed', 'cancelled')),
      source TEXT NOT NULL DEFAULT 'manual'
        CHECK (source IN ('manual', 'autopilot', 'mention', 'webhook', 'api')),
      error TEXT, result_json TEXT,
      dispatched_at TEXT, started_at TEXT, completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE task_run_messages (
      id TEXT PRIMARY KEY,
      task_run_id TEXT NOT NULL REFERENCES para_task_runs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL
        CHECK (type IN ('tool_use', 'tool_result', 'thinking', 'text', 'error')),
      tool TEXT, input_json TEXT, output_json TEXT,
      content TEXT, is_error INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(task_run_id, seq)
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
    CREATE TABLE user_preferences (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    INSERT INTO agents (id, name, slug, source_path)
      VALUES ('agent_general', 'General', 'general', '/tmp/general.md');
    INSERT INTO para_tasks (id, title) VALUES ('task_v2_smoke', 'v2 smoke task');
    -- Mirror the migration-0045 seed: feature_agents_v2 starts 'false'.
    INSERT INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'false');
  `);
}

/**
 * Replay migration 0050's body against the temp DB. Mirrors
 * applyMigration0050() in src/db/migrations/runner.ts exactly: a guarded
 * UPDATE that only re-flips the canonical 'false', plus a defensive
 * INSERT OR IGNORE seed.
 */
function applyMigration0050(db: any): void {
  db.exec(`
    UPDATE user_preferences SET value = 'true'
      WHERE key = 'feature_agents_v2' AND value = 'false';
    INSERT OR IGNORE INTO user_preferences (key, value)
      VALUES ('feature_agents_v2', 'true');
  `);
}

function readFlag(db: any): string | null {
  const row = db
    .prepare("SELECT value FROM user_preferences WHERE key = 'feature_agents_v2'")
    .get();
  return row ? String(row.value) : null;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-int-multica-v2-smoke-"));
  dbPath = join(tempDir, "vault.db");
  const db = openRawDb();
  try {
    setupSchema(db);
  } finally {
    db.close();
  }
  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;

  // message-log: reset in-memory seq state + interval, then configure quietly.
  msgInternals._resetState();
  configure({ log: () => {} });

  // events bus + default subscribers (comment:created → mentions parse).
  busReset();
  _resetSubscribers();
  initDefaultSubscribers();
});

afterEach(() => {
  shutdown();
  msgInternals._resetState();
  _resetSubscribers();
  busReset();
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

describe("multica v2 pipeline — smoke (after migration 0050)", () => {
  it("flag flips, then create-task → status-change → comment → mention → seq-gap-free all work", () => {
    // ---- Migration 0050 — re-flip feature_agents_v2 ON --------------------
    {
      const db = openRawDb();
      try {
        expect(readFlag(db)).toBe("false"); // 0045 seed baseline
        applyMigration0050(db);
        expect(readFlag(db)).toBe("true"); // pipeline only runs once flag is ON
      } finally {
        db.close();
      }
    }

    // ---- Stage 1 — create-task -------------------------------------------
    // The transition the run starts from must be a legal one — assert the
    // queued→running edge createRun + updateStatus rely on is whitelisted.
    expect(() => assertValidTransition("queued", "running")).not.toThrow();

    const runId = createRun({
      taskId: "task_v2_smoke",
      agentId: "agent_general",
      source: "manual",
      conversationId: null as any,
    });
    {
      const db = openRawDb();
      try {
        const runRow = db
          .prepare("SELECT id, status, source FROM para_task_runs WHERE id = ?")
          .get(runId);
        expect(runRow).toBeTruthy();
        expect(runRow.status).toBe("queued"); // createRun starts queued (DB default)
        expect(runRow.source).toBe("manual");
      } finally {
        db.close();
      }
    }

    // ---- Stage 2 — status-change ----------------------------------------
    updateStatus(runId, "running");
    completeRun(runId, { status: "completed", finalOutput: { costUsd: 0.01 } });

    const runAfter = getRun(runId) as any;
    expect(runAfter.status).toBe("completed");
    expect(runAfter.completedAt).toBeTruthy();
    // Terminal state is FINAL — any further transition must throw.
    expect(() => assertValidTransition("completed", "running")).toThrow();
    expect(() => updateStatus(runId, "running")).toThrow();

    // ---- Stage 3 — comment ----------------------------------------------
    const commentId = createComment({
      taskId: "task_v2_smoke",
      authorType: "user",
      authorId: "alice",
      bodyMd: "v2 pipeline smoke — a plain comment.",
    });
    {
      const db = openRawDb();
      try {
        const cRow = db
          .prepare(
            "SELECT id, task_id, author_type, parent_id FROM para_task_comments WHERE id = ?",
          )
          .get(commentId);
        expect(cRow).toBeTruthy();
        expect(cRow.task_id).toBe("task_v2_smoke");
        expect(cRow.author_type).toBe("user");
        // Flat comments v1 — parent_id is always NULL.
        expect(cRow.parent_id).toBeNull();
      } finally {
        db.close();
      }
    }

    // ---- Stage 4 — mention ----------------------------------------------
    // Post a comment with @agent:general; the comment:created subscriber
    // parses it, writes a mentions row, and publishes 'mention:created'.
    const mentionEvents: any[] = [];
    const off = busSubscribe("mention:created", (p: any) =>
      mentionEvents.push(p),
    );
    let mentionCommentId = "";
    try {
      mentionCommentId = createComment({
        taskId: "task_v2_smoke",
        authorType: "user",
        authorId: "alice",
        bodyMd: "ping @agent:general for review",
      });
    } finally {
      off();
    }
    {
      const db = openRawDb();
      try {
        const mRows = db
          .prepare(
            "SELECT source_type, source_id, mentioned_type, mentioned_id FROM mentions WHERE source_id = ?",
          )
          .all(mentionCommentId);
        expect(mRows).toHaveLength(1);
        expect(mRows[0]).toMatchObject({
          source_type: "comment",
          source_id: mentionCommentId,
          mentioned_type: "agent",
          mentioned_id: "agent_general", // slug 'general' → agents.id
        });
      } finally {
        db.close();
      }
    }
    // The mention:created bus event fired exactly once for the inserted row.
    expect(mentionEvents).toHaveLength(1);
    expect(mentionEvents[0]).toMatchObject({
      commentId: mentionCommentId,
      recipientType: "agent",
      recipientId: "agent_general",
    });
    expect(mentionEvents[0].mentionId).toMatch(/^mnt_/);

    // ---- Stage 5 — message-log seq (gap-free) ---------------------------
    appendMessage({
      taskRunId: runId,
      type: "text",
      content: "message one",
    });
    appendMessage({
      taskRunId: runId,
      type: "text",
      content: "message two",
    });
    appendMessage({
      taskRunId: runId,
      type: "text",
      content: "message three",
    });
    flush();

    const messages = getMessages(runId, { limit: 100 }) as Array<{
      seq: number;
      content: string;
    }>;
    expect(messages).toHaveLength(3);
    // Gap-free seq contract (docs/architecture/task-runs.md):
    // seq starts at 1, increments by 1, never skips.
    expect(messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(messages.map((m) => m.content)).toEqual([
      "message one",
      "message two",
      "message three",
    ]);
  });
});
