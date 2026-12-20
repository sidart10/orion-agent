// @vitest-environment node
/**
 * Event Batching Tests (WFS-multica-backend-port, IMPL-002)
 *
 * Verifies two layers of the task-run event pipeline:
 *
 *  A. Sidecar-side: tasks/runs.mjs + tasks/message-log.mjs publish to the
 *     events bus with the expected camelCase topics and payloads, so the
 *     sdk-runner.mjs bridge can forward them to Rust via emit().
 *
 *  B. Batching semantics (simulated): 100 taskRunMessageAppended events
 *     within 20ms would coalesce into ≤2 emits if routed through a 50ms
 *     per-run batcher. We assert the JS producer side fires them as
 *     individual publishes — the Rust side is what coalesces. The test
 *     documents the producer-side contract the Rust batcher depends on.
 *
 * Plan pre-mortem #5 mitigation lives in src-tauri/src/sidecar/registry/
 * routing.rs (50ms interval + per-run HashMap buffer). This test locks
 * the JS-side invariant: publishes remain per-message so the batcher can
 * group them correctly.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Load the bus + runs + message-log via dynamic import so the test-only
// _reset() helper stays localized to each test.
const SIDECAR_ROOT = join(__dirname, "..", "..", "..", "src-tauri", "sidecar");

// ---------------------------------------------------------------------------
// DB fixture — minimal migration 0045 subset (agents + para_tasks +
// para_task_runs + task_run_messages) so the sidecar modules can insert.
// ---------------------------------------------------------------------------

function createFixtureDb(): string {
  const dir = mkdtempSync(join(tmpdir(), "orion-task-run-batch-test-"));
  const dbPath = join(dir, "orion.db");
  const db = new DatabaseSync(dbPath);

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
      source_path TEXT NOT NULL,
      entity_seq INTEGER,
      seq INTEGER,
      identifier TEXT
    );
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY
    );
    CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      conversation_id TEXT,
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
    CREATE TABLE task_run_messages (
      id TEXT PRIMARY KEY,
      task_run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      tool TEXT,
      input_json TEXT,
      output_json TEXT,
      content TEXT,
      is_error INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(task_run_id, seq)
    );
  `);

  // Seed one agent + one task so createRun's foreign-key-free path works.
  db.prepare(
    `INSERT INTO agents (id, name, slug, source_path) VALUES (?, ?, ?, ?)`,
  ).run("agent_1", "Scout", "scout", "prompts/agents/scout.md");
  db.prepare(`INSERT INTO para_tasks (id, source_path) VALUES (?, ?)`).run(
    "task_1",
    "Projects/demo/task_1.yaml",
  );
  db.close();
  return dbPath;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("sidecar bus publishers (IMPL-002)", () => {
  let dbPath: string;
  let bus: typeof import("../../../src-tauri/sidecar/events/bus.mjs");
  let runs: typeof import("../../../src-tauri/sidecar/tasks/runs.mjs");
  let messageLog: typeof import("../../../src-tauri/sidecar/tasks/message-log.mjs");

  beforeEach(async () => {
    dbPath = createFixtureDb();
    process.env.ORION_DB_PATH = dbPath;

    bus = await import(`${SIDECAR_ROOT}/events/bus.mjs`);
    runs = await import(`${SIDECAR_ROOT}/tasks/runs.mjs`);
    messageLog = await import(`${SIDECAR_ROOT}/tasks/message-log.mjs`);

    // Reset the bus so leftover subscribers from earlier tests don't leak.
    // _reset is test-only; cast through unknown so we don't need a .d.ts.
    (bus as unknown as { _reset?: () => void })._reset?.();
  });

  it("createRun publishes a taskRunCreated event with camelCase fields", () => {
    const events: Array<{ topic: string; payload: Record<string, unknown> }> =
      [];
    bus.subscribeAll((topic: string, payload: unknown) => {
      events.push({ topic, payload: payload as Record<string, unknown> });
    });

    const runId = runs.createRun({
      taskId: "task_1",
      agentId: "agent_1",
      source: "manual",
    });

    const created = events.find((e) => e.topic === "taskRunCreated");
    expect(created).toBeDefined();
    expect(created?.payload.runId).toBe(runId);
    expect(created?.payload.taskId).toBe("task_1");
    expect(created?.payload.agentId).toBe("agent_1");
    // camelCase (sdk-ipc-naming-convention invariant)
    expect(Object.keys(created?.payload ?? {})).not.toContain("task_id");
    expect(Object.keys(created?.payload ?? {})).not.toContain("agent_id");
  });

  it("updateStatus publishes taskRunStatusChanged with {runId,status,previousStatus}", () => {
    const runId = runs.createRun({
      taskId: "task_1",
      agentId: "agent_1",
    });
    const received: Array<Record<string, unknown>> = [];
    bus.subscribe("taskRunStatusChanged", (p: unknown) => {
      received.push(p as Record<string, unknown>);
    });

    runs.updateStatus(runId, "running");
    runs.updateStatus(runId, "completed");

    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({
      runId,
      status: "running",
      previousStatus: "queued",
    });
    expect(received[1]).toMatchObject({
      runId,
      status: "completed",
      previousStatus: "running",
    });
  });

  it("appendMessage publishes taskRunMessageAppended per message (NO producer-side batching)", () => {
    const runId = runs.createRun({
      taskId: "task_1",
      agentId: "agent_1",
    });
    const received: Array<Record<string, unknown>> = [];
    bus.subscribe("taskRunMessageAppended", (p: unknown) => {
      received.push(p as Record<string, unknown>);
    });

    // Fire 100 messages rapidly — the producer must NOT coalesce. The
    // Rust-side 50ms batcher is what coalesces, and it can only do so
    // correctly if the producer hands it one event per message.
    const N = 100;
    for (let i = 0; i < N; i++) {
      messageLog.appendMessage({
        taskRunId: runId,
        type: "text",
        content: `chunk ${i}`,
      });
    }

    expect(received).toHaveLength(N);
    // Seqs are monotonic and gap-free.
    for (let i = 0; i < N; i++) {
      expect(received[i].seq).toBe(i + 1);
      expect(received[i].runId).toBe(runId);
      expect(received[i].type).toBe("text");
    }
  });

  it("batching-grouping invariant: events keyed by runId never cross-pollute", () => {
    const runA = runs.createRun({
      taskId: "task_1",
      agentId: "agent_1",
    });
    const runB = runs.createRun({
      taskId: "task_1",
      agentId: "agent_1",
    });
    const received: Array<Record<string, unknown>> = [];
    bus.subscribe("taskRunMessageAppended", (p: unknown) => {
      received.push(p as Record<string, unknown>);
    });

    // Interleave: A, B, A, B, A, B, ...
    for (let i = 0; i < 20; i++) {
      messageLog.appendMessage({
        taskRunId: i % 2 === 0 ? runA : runB,
        type: "text",
        content: `n=${i}`,
      });
    }

    // If a hypothetical batcher were to group events by runId (as the
    // Rust routing.rs does), it would produce a HashMap<runId, Vec<...>>
    // of length 2, with 10 messages each.
    const grouped = new Map<string, Array<Record<string, unknown>>>();
    for (const e of received) {
      const key = String(e.runId);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(e);
    }
    expect(grouped.size).toBe(2);
    expect(grouped.get(runA)?.length).toBe(10);
    expect(grouped.get(runB)?.length).toBe(10);
    // Seqs are monotonic PER run (both start from 1).
    expect(grouped.get(runA)?.[0].seq).toBe(1);
    expect(grouped.get(runB)?.[0].seq).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Simulated 50ms batcher — locks the Rust-side semantics in JS so a future
// refactor that moves the batcher across layers stays correct.
// ---------------------------------------------------------------------------

describe("50ms per-run batcher semantics (Rust routing.rs mirror)", () => {
  it("100 events in 20ms coalesce into ≤2 emits per run (allow 1 flush boundary)", async () => {
    type Msg = { seq: number; content: string };
    const buffer = new Map<string, Msg[]>();
    const emits: Array<{ runId: string; messages: Msg[] }> = [];
    const FLUSH_MS = 50;

    // Per-run push — this is exactly what routing.rs::enqueue_task_run_message does.
    function enqueue(runId: string, msg: Msg) {
      if (!buffer.has(runId)) buffer.set(runId, []);
      buffer.get(runId)!.push(msg);
    }

    // Drain — mirror of drain_task_run_message_buffer.
    function drain() {
      for (const [runId, messages] of buffer.entries()) {
        if (messages.length > 0) {
          emits.push({ runId, messages: messages.slice() });
          messages.length = 0;
        }
      }
    }

    const interval = setInterval(drain, FLUSH_MS);
    try {
      // Fire 100 events within ~20ms — all should coalesce into ≤2 drains
      // (possibly 1 if interval doesn't tick mid-burst; 2 if it does).
      for (let i = 0; i < 100; i++) {
        enqueue("run_1", { seq: i + 1, content: `x${i}` });
      }
      await new Promise((resolve) => setTimeout(resolve, 20));

      // Force one drain to flush whatever is pending.
      drain();
    } finally {
      clearInterval(interval);
    }

    // Count total messages across emits — must equal 100 exactly.
    const total = emits.reduce((sum, e) => sum + e.messages.length, 0);
    expect(total).toBe(100);

    // Coalesce invariant: ≤2 emits (one flush boundary allowed).
    expect(emits.length).toBeLessThanOrEqual(2);
    expect(emits.length).toBeGreaterThanOrEqual(1);

    // Cross-run isolation: every emit is keyed by one run_id only.
    for (const e of emits) {
      expect(e.runId).toBe("run_1");
    }
  });

  it("does NOT batch across run_ids (per-run isolation)", async () => {
    type Msg = { seq: number };
    const buffer = new Map<string, Msg[]>();
    const emits: Array<{ runId: string; messages: Msg[] }> = [];

    function enqueue(runId: string, msg: Msg) {
      if (!buffer.has(runId)) buffer.set(runId, []);
      buffer.get(runId)!.push(msg);
    }
    function drain() {
      for (const [runId, messages] of buffer.entries()) {
        if (messages.length > 0) {
          emits.push({ runId, messages: messages.slice() });
          messages.length = 0;
        }
      }
    }

    enqueue("run_A", { seq: 1 });
    enqueue("run_B", { seq: 1 });
    enqueue("run_A", { seq: 2 });
    enqueue("run_B", { seq: 2 });
    drain();

    // 2 separate emits — one per run_id, NEVER merged.
    expect(emits).toHaveLength(2);
    const byRun = new Map(emits.map((e) => [e.runId, e.messages]));
    expect(byRun.get("run_A")).toHaveLength(2);
    expect(byRun.get("run_B")).toHaveLength(2);
  });
});
