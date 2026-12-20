/**
 * Integration — task-run + message-log end-to-end persistence.
 *
 * Verifies that a created run persists across sidecar restarts and that
 * streamed events land in the message log in gap-free seq order with their
 * secret payloads redacted.
 *
 * IMPL-001, plan §5 Phase 1.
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
} from "../../src-tauri/sidecar/tasks/runs.mjs";
import {
  configure,
  appendMessage,
  flush,
  shutdown,
  getMessages,
  _internals,
} from "../../src-tauri/sidecar/tasks/message-log.mjs";

let tempDir: string;
let dbPath: string;
let prevDbPath: string | undefined;

function openRawDb(): any {
  const { DatabaseSync } = require_("node:sqlite");
  return new DatabaseSync(dbPath);
}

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
    INSERT INTO agents (id, name, slug, source_path) VALUES ('agent_general', 'General', 'general', '/tmp/general.md');
    INSERT INTO para_tasks (id, title) VALUES ('task_integration', 'Integration test task');
  `);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-int-taskrun-"));
  dbPath = join(tempDir, "int.db");
  const db = openRawDb();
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

describe("integration — task-run + message-log end-to-end", () => {
  it("createRun → append 3 messages → gap-free seq, redacted content, completed status", () => {
    const runId = createRun({
      taskId: "task_integration",
      agentId: "agent_general",
      source: "manual",
      conversationId: null as any,
    });
    updateStatus(runId, "running");

    appendMessage({
      taskRunId: runId,
      type: "tool_use",
      tool: "Bash",
      input: {
        command:
          'curl -H "Authorization: Bearer sk-ant-api03-abc123456789abcdef0" api.example.com',
      },
    });
    appendMessage({
      taskRunId: runId,
      type: "tool_result",
      tool: "Bash",
      output: { stdout: "AKIAIOSFODNN7EXAMPLE returned", exitCode: 0 },
    });
    appendMessage({
      taskRunId: runId,
      type: "text",
      content: "Task complete.",
    });

    completeRun(runId, {
      status: "completed",
      finalOutput: { costUsd: 0.01 },
    });

    // Flush writes and re-read from DB.
    flush();

    const rows = getMessages(runId, { limit: 100 }) as Array<{
      seq: number;
      type: string;
      tool: string | null;
      inputJson: string | null;
      outputJson: string | null;
      content: string | null;
    }>;

    expect(rows.length).toBe(3);
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.type)).toEqual([
      "tool_use",
      "tool_result",
      "text",
    ]);

    // Redaction holds end-to-end: sk-* key scrubbed from input_json, AKIA key from output_json.
    expect(String(rows[0].inputJson)).not.toContain("sk-ant-api03-abc123");
    expect(String(rows[1].outputJson)).not.toContain("AKIAIOSFODNN7EXAMPLE");

    // Run row is in final state.
    const runRow = getRun(runId);
    expect(runRow.status).toBe("completed");
    expect(runRow.completedAt).toBeTruthy();
    expect(runRow.resultJson).toBe('{"costUsd":0.01}');
  });

  it("message log survives sidecar restart — seq resumes monotonically", () => {
    const runId = createRun({
      taskId: "task_integration",
      agentId: "agent_general",
    });
    appendMessage({
      taskRunId: runId,
      type: "text",
      content: "before restart",
    });
    flush();

    // Simulate sidecar restart — drop in-memory state, re-init module.
    shutdown();
    _internals._resetState();
    configure({ log: () => {} });

    const { seq } = appendMessage({
      taskRunId: runId,
      type: "text",
      content: "after restart",
    });
    expect(seq).toBe(2);
    flush();

    const rows = getMessages(runId, { limit: 10 }) as Array<{
      seq: number;
      content: string;
    }>;
    expect(rows.map((r) => r.seq)).toEqual([1, 2]);
    expect(rows.map((r) => r.content)).toEqual([
      "before restart",
      "after restart",
    ]);
  });
});
