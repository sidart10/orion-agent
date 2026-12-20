/**
 * Integration — Pi engine task_run + message-log end-to-end persistence.
 *
 * Mirrors tests/integration/task-run-persistence.spec.ts (Claude path) but
 * exercises runPiAgentQuery with a mocked pi-session to verify the Pi-side
 * lifecycle (createRun, state machine, appendMessage hooks, completeRun)
 * drives the full stack: real DB writes, real redaction, real seq allocator.
 *
 * Scenarios:
 *   1. Success path — mocked Pi session fires simulated tool_use + tool_result
 *      + text appendMessage calls that would flow from pi-session.mjs:
 *      tool_execution_start → tool_execution_end, and pi-events.mjs text_end.
 *      Expected: para_task_runs.status='completed', gap-free seq, redacted
 *      sk-* / Bearer / AKIA payloads.
 *   2. Failure path — mocked Pi session throws. Expected: completeRun with
 *      status='failed' + error message preserved.
 *   3. Cancellation path — mocked Pi session resolves with cancelled:true.
 *      Expected: completeRun with status='cancelled'.
 *
 * IMPL-008.5 PHASE 6.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

// Hoisted mock for pi-session.mjs (piAgentQuery). Each test assigns a
// per-scenario implementation via mocks.mockPiAgentQuery.mockImplementationOnce.
const mocks = vi.hoisted(() => ({
  mockPiAgentQuery: vi.fn(),
  mockReportPiUsage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../src-tauri/sidecar/engine/pi-session.mjs", () => ({
  piAgentQuery: mocks.mockPiAgentQuery,
}));

vi.mock("../../src-tauri/sidecar/usage-reporter.mjs", () => ({
  reportPiUsage: mocks.mockReportPiUsage,
}));

import { runPiAgentQuery } from "../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs";
import {
  configure,
  appendMessage,
  flush,
  shutdown,
  getMessages,
  _internals,
} from "../../src-tauri/sidecar/tasks/message-log.mjs";
import { getRun } from "../../src-tauri/sidecar/tasks/runs.mjs";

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
      id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '', avatar_emoji TEXT,
      source_path TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'pi',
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
    INSERT INTO agents (id, name, slug, source_path, provider)
      VALUES ('agent_general', 'General', 'general', '/tmp/general.md', 'pi');
    INSERT INTO para_tasks (id, title) VALUES ('task_pi_int', 'Pi integration task');
    INSERT INTO conversations (id, title) VALUES ('conv_pi_int_001', 'Pi int conv');
  `);
}

function baseLifecycleParams(overrides: Record<string, unknown> = {}): any {
  return {
    route: { provider: "google", modelId: "gemini-2.5-flash" },
    prompt: "integration test prompt",
    emit: vi.fn(),
    id: "req_pi_int_001",
    options: { conversationId: "conv_pi_int_001" },
    startTime: performance.now(),
    setActiveQuery: vi.fn(),
    deleteActiveQuery: vi.fn(),
    generateTitle: vi.fn().mockResolvedValue(undefined),
    checkBalanceWarning: vi.fn(),
    getTurnCount: vi.fn().mockReturnValue(1),
    getAndIncrementTurn: vi.fn(),
    langfuseDeps: { enabled: false, startObservation: null },
    paraTaskId: "task_pi_int",
    agentId: "agent_general",
    runSource: "manual",
    ...overrides,
  };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-int-pi-taskrun-"));
  dbPath = join(tempDir, "int.db");
  const db = openRawDb();
  setupSchema(db);
  db.close();
  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;
  _internals._resetState();
  configure({ log: () => {} });
  vi.clearAllMocks();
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

describe("integration — Pi engine task_run persistence", () => {
  it("success path — tool events + text persist with redaction; run completes", async () => {
    // Simulate pi-session.mjs's tool_execution_start → tool_execution_end
    // appendMessage calls (PHASE 4) and pi-events.mjs text_end flush
    // (PHASE 3) by invoking appendMessage directly inside the mock — this
    // exercises the real redaction + seq allocator path that PHASE 4 code
    // would also go through.
    mocks.mockPiAgentQuery.mockImplementationOnce(
      async ({ taskRunId }: { taskRunId?: string }) => {
        if (taskRunId) {
          appendMessage({
            taskRunId,
            type: "tool_use",
            tool: "Bash",
            input: {
              command:
                'curl -H "Authorization: Bearer sk-ant-api03-secret12345abcdef67890" api.example.com',
            },
          });
          appendMessage({
            taskRunId,
            type: "tool_result",
            tool: "Bash",
            output: {
              stdout: "AKIAIOSFODNN7EXAMPLE was in the env",
              exitCode: 0,
            },
          });
          appendMessage({
            taskRunId,
            type: "text",
            content: "Completed the curl call.",
          });
        }
        return {
          text: "Completed the curl call.",
          thinking: "",
          cancelled: false,
          usage: { inputTokens: 42, outputTokens: 18 },
          cost: { totalUsd: 0.0012 },
          piStopReason: "stop",
        };
      },
    );

    const result = await runPiAgentQuery(baseLifecycleParams());
    expect(result).toBeTruthy();

    flush();

    // Find the run row by joining through para_tasks — don't hardcode id.
    const db = openRawDb();
    const runRows = db
      .prepare(
        "SELECT id, status, sdk_session_id, result_json FROM para_task_runs WHERE task_id = ?",
      )
      .all("task_pi_int");
    db.close();

    expect(runRows.length).toBe(1);
    const run = runRows[0] as {
      id: string;
      status: string;
      sdk_session_id: string | null;
      result_json: string | null;
    };
    expect(run.status).toBe("completed");
    expect(run.sdk_session_id).toBe("conv_pi_int_001");
    expect(run.result_json).toContain('"costUsd":0.0012');

    const messages = getMessages(run.id, { limit: 100 }) as Array<{
      seq: number;
      type: string;
      tool: string | null;
      inputJson: string | null;
      outputJson: string | null;
      content: string | null;
    }>;
    expect(messages.length).toBe(3);
    expect(messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(messages.map((m) => m.type)).toEqual([
      "tool_use",
      "tool_result",
      "text",
    ]);

    // Redaction: sk-* key scrubbed from input_json, AKIA key from output_json.
    expect(String(messages[0].inputJson)).not.toContain("sk-ant-api03-secret");
    expect(String(messages[1].outputJson)).not.toContain(
      "AKIAIOSFODNN7EXAMPLE",
    );
  });

  it("failure path — mocked piAgentQuery throws; run finalizes as failed with error", async () => {
    mocks.mockPiAgentQuery.mockImplementationOnce(async () => {
      throw new Error("upstream provider boom");
    });

    const result = await runPiAgentQuery(baseLifecycleParams());
    expect(result).toBeNull();

    flush();

    const db = openRawDb();
    const rows = db
      .prepare("SELECT id, status, error FROM para_task_runs WHERE task_id = ?")
      .all("task_pi_int");
    db.close();
    expect(rows.length).toBe(1);
    const run = rows[0] as { id: string; status: string; error: string | null };
    expect(run.status).toBe("failed");
    expect(run.error).toContain("upstream provider boom");
  });

  it("cancellation path — agentResult.cancelled=true finalizes run as cancelled", async () => {
    mocks.mockPiAgentQuery.mockImplementationOnce(async () => ({
      text: "partial",
      thinking: "",
      cancelled: true,
      usage: { inputTokens: 5, outputTokens: 0 },
      cost: { totalUsd: 0 },
      piStopReason: "aborted",
    }));

    await runPiAgentQuery(baseLifecycleParams());
    flush();

    const db = openRawDb();
    const rows = db
      .prepare("SELECT id, status FROM para_task_runs WHERE task_id = ?")
      .all("task_pi_int");
    db.close();
    expect(rows.length).toBe(1);
    expect((rows[0] as any).status).toBe("cancelled");
  });
});
