/**
 * Message-log tests — monotonic seq, batch-flush timing, redaction.
 *
 * IMPL-001, plan §5 Phase 1. Pre-mortem risk #1 (seq gaps) lives here.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  configure,
  appendMessage,
  flush,
  shutdown,
  forgetRun,
  getMessages,
  _internals,
} from "../../../../src-tauri/sidecar/tasks/message-log.mjs";

import { createRun } from "../../../../src-tauri/sidecar/tasks/runs.mjs";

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
      tool TEXT,
      input_json TEXT,
      output_json TEXT,
      content TEXT,
      is_error INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(task_run_id, seq)
    );
    INSERT INTO agents (id, name, slug, source_path) VALUES ('agent_test', 'Test', 'test', '/tmp/t.md');
    INSERT INTO para_tasks (id, title) VALUES ('task_abc', 'T');
  `);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-msglog-test-"));
  dbPath = join(tempDir, "msglog.db");
  const { DatabaseSync } = require_("node:sqlite");
  const db = new DatabaseSync(dbPath);
  setupSchema(db);
  db.close();
  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;
  _internals._resetState();
  configure({ log: () => {} });
});

afterEach(() => {
  shutdown();
  _internals._resetState();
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

describe("tasks/message-log — seq allocator", () => {
  it("allocates monotonic gap-free seq under synchronous burst", () => {
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });

    const seqs: number[] = [];
    for (let i = 0; i < 50; i++) {
      const { seq } = appendMessage({
        taskRunId: runId,
        type: "text",
        content: `msg ${i}`,
      });
      seqs.push(seq);
    }
    expect(seqs).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));

    // Flush to disk and read back — DB rows should also be 1..50.
    flush();
    const rows = getMessages(runId, { limit: 100 }) as Array<{ seq: number }>;
    expect(rows.map((r) => r.seq)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1),
    );
  });

  it("allocates per-run (no cross-run interference)", () => {
    const a = createRun({ taskId: "task_abc", agentId: "agent_test" });
    const b = createRun({ taskId: "task_abc", agentId: "agent_test" });

    const aSeq1 = appendMessage({
      taskRunId: a,
      type: "text",
      content: "a1",
    }).seq;
    const bSeq1 = appendMessage({
      taskRunId: b,
      type: "text",
      content: "b1",
    }).seq;
    const aSeq2 = appendMessage({
      taskRunId: a,
      type: "text",
      content: "a2",
    }).seq;
    const bSeq2 = appendMessage({
      taskRunId: b,
      type: "text",
      content: "b2",
    }).seq;

    expect(aSeq1).toBe(1);
    expect(aSeq2).toBe(2);
    expect(bSeq1).toBe(1);
    expect(bSeq2).toBe(2);
  });

  it("survives sidecar restart — resumes from DB max seq", () => {
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });
    appendMessage({ taskRunId: runId, type: "text", content: "first" });
    flush();

    // Simulate sidecar restart by wiping the in-memory seq map.
    _internals._resetState();
    configure({ log: () => {} });

    const { seq } = appendMessage({
      taskRunId: runId,
      type: "text",
      content: "second",
    });
    expect(seq).toBe(2);
  });
});

describe("tasks/message-log — batch flush timing", () => {
  it("flushes pending rows within ~60ms via the interval timer", async () => {
    configure({ log: () => {}, flushIntervalMs: 50 });
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });
    appendMessage({ taskRunId: runId, type: "text", content: "a" });
    appendMessage({ taskRunId: runId, type: "text", content: "b" });

    // Wait for the periodic flush.
    await new Promise((resolve) => setTimeout(resolve, 80));

    const rows = getMessages(runId, { limit: 10 }) as unknown[];
    expect(rows.length).toBe(2);
  });

  it("explicit flush() returns the rowcount written", () => {
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });
    appendMessage({ taskRunId: runId, type: "text", content: "a" });
    appendMessage({ taskRunId: runId, type: "text", content: "b" });
    appendMessage({ taskRunId: runId, type: "text", content: "c" });
    expect(flush()).toBe(3);
    expect(flush()).toBe(0);
  });
});

describe("tasks/message-log — redaction on persist", () => {
  it("redacts sk-* keys in content", () => {
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });
    appendMessage({
      taskRunId: runId,
      type: "text",
      content: "Leaked: sk-ant-api03-abc1234567890abcdef123",
    });
    flush();
    const rows = getMessages(runId, { limit: 10 }) as Array<{
      content: string;
    }>;
    expect(rows[0].content).not.toContain("sk-ant-api03-abc");
  });

  it("redacts Bearer tokens in tool output", () => {
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });
    appendMessage({
      taskRunId: runId,
      type: "tool_result",
      tool: "Bash",
      output: { stdout: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.xyz.abc" },
    });
    flush();
    const rows = getMessages(runId, { limit: 10 }) as Array<{
      outputJson: string;
    }>;
    expect(rows[0].outputJson).not.toContain("eyJhbGci");
  });
});

describe("tasks/message-log — validation", () => {
  it("rejects unknown type", () => {
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });
    expect(() =>
      appendMessage({ taskRunId: runId, type: "bogus" as any, content: "x" }),
    ).toThrow(/invalid type/);
  });

  it("rejects missing taskRunId", () => {
    expect(() =>
      appendMessage({ taskRunId: "", type: "text", content: "x" } as any),
    ).toThrow(/taskRunId/);
  });

  it("forgetRun clears cached seq", () => {
    const runId = createRun({ taskId: "task_abc", agentId: "agent_test" });
    appendMessage({ taskRunId: runId, type: "text", content: "a" });
    expect(_internals._seqByRun.has(runId)).toBe(true);
    forgetRun(runId);
    expect(_internals._seqByRun.has(runId)).toBe(false);
  });
});
