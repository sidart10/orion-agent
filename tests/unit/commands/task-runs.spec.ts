/**
 * Task Runs IPC Tests (WFS-multica-backend-port, IMPL-002)
 *
 * Verifies that the TypeScript wrappers in src/lib/ipc/agents.ts and
 * src/lib/ipc/taskRuns.ts:
 *
 *  1. Call the correct Tauri command with the exact argument shape
 *     (camelCase; Rust side uses serde rename_all = "camelCase").
 *  2. Pass through the Rust return value unchanged (so callers receive
 *     the already-camelCase shape the UI expects).
 *  3. Propagate errors as thrown Errors (not silent returns).
 *  4. Event subscription registers listeners against the camelCase
 *     event channel names and returns a working unlisten.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// -----------------------------------------------------------------------------
// Mocks — must be set BEFORE any module imports that pull @tauri-apps
// -----------------------------------------------------------------------------

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { listAgents, getAgent, type Agent } from "@/lib/ipc/agents";
import {
  listTaskRuns,
  getActiveTaskRuns,
  listTaskRunMessages,
  cancelTaskRun,
  subscribeTaskRunEvents,
  TASK_RUN_EVENT_NAMES,
  type TaskRun,
  type TaskRunMessage,
  type TaskRunCreatedEvent,
  type TaskRunStatusChangedEvent,
  type TaskRunMessageAppendedEvent,
} from "@/lib/ipc/taskRuns";

// -----------------------------------------------------------------------------
// Test fixtures — camelCase shapes the Rust side emits
// -----------------------------------------------------------------------------

const sampleAgent: Agent = {
  id: "agent_1",
  name: "Scout",
  slug: "scout",
  description: "exploration",
  avatarEmoji: "🔎",
  sourcePath: "prompts/agents/scout.md",
  provider: "claude_sdk",
  model: null,
  customEnv: null,
  customArgs: null,
  mcpConfig: null,
  maxConcurrentRuns: 1,
  visibility: "both",
  isArchived: false,
  createdAt: "2026-04-22T00:00:00Z",
  updatedAt: "2026-04-22T00:00:00Z",
};

const sampleRun: TaskRun = {
  id: "run_1",
  taskId: "task_1",
  agentId: "agent_1",
  conversationId: null,
  sdkSessionId: null,
  workDir: null,
  status: "running",
  source: "manual",
  error: null,
  resultJson: null,
  dispatchedAt: null,
  startedAt: "2026-04-22T00:00:00Z",
  completedAt: null,
  createdAt: "2026-04-22T00:00:00Z",
  updatedAt: "2026-04-22T00:00:00Z",
};

const sampleMessage: TaskRunMessage = {
  id: "msg_1",
  taskRunId: "run_1",
  seq: 1,
  type: "tool_use",
  tool: "Read",
  inputJson: '{"path":"/tmp/x"}',
  outputJson: null,
  content: null,
  isError: false,
  createdAt: "2026-04-22T00:00:00Z",
};

// -----------------------------------------------------------------------------
// Agent wrapper tests
// -----------------------------------------------------------------------------

describe("agents IPC wrappers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('listAgents → invoke("list_agents") with no args, returns rows unchanged', async () => {
    vi.mocked(invoke).mockResolvedValueOnce([sampleAgent]);
    const rows = await listAgents();
    expect(invoke).toHaveBeenCalledWith("list_agents");
    expect(rows).toEqual([sampleAgent]);
  });

  it('getAgent → invoke("get_agent", {slug}) and returns a single row', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(sampleAgent);
    const row = await getAgent("scout");
    expect(invoke).toHaveBeenCalledWith("get_agent", { slug: "scout" });
    expect(row).toEqual(sampleAgent);
  });

  it("getAgent returns null when Rust returns null (slug not found)", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);
    const row = await getAgent("missing");
    expect(row).toBeNull();
  });

  it("listAgents throws descriptive error on invoke rejection", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("db locked"));
    await expect(listAgents()).rejects.toThrow(/Failed to list agents/);
  });
});

// -----------------------------------------------------------------------------
// TaskRun wrapper tests
// -----------------------------------------------------------------------------

describe("taskRuns IPC wrappers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("listTaskRuns → invoke with camelCase taskId", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([sampleRun]);
    const rows = await listTaskRuns("task_abc");
    expect(invoke).toHaveBeenCalledWith("list_task_runs", {
      taskId: "task_abc",
    });
    expect(rows).toEqual([sampleRun]);
  });

  it("getActiveTaskRuns uses the get_active_task_runs command name", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await getActiveTaskRuns("task_abc");
    expect(invoke).toHaveBeenCalledWith("get_active_task_runs", {
      taskId: "task_abc",
    });
  });

  it("listTaskRunMessages passes sinceSeq = null when omitted", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([sampleMessage]);
    const rows = await listTaskRunMessages("run_1");
    expect(invoke).toHaveBeenCalledWith("list_task_run_messages", {
      runId: "run_1",
      sinceSeq: null,
    });
    expect(rows).toEqual([sampleMessage]);
  });

  it("listTaskRunMessages forwards sinceSeq when provided (exclusive cursor)", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await listTaskRunMessages("run_1", 42);
    expect(invoke).toHaveBeenCalledWith("list_task_run_messages", {
      runId: "run_1",
      sinceSeq: 42,
    });
  });

  it('cancelTaskRun → invoke("cancel_task_run", {runId})', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await cancelTaskRun("run_1");
    expect(invoke).toHaveBeenCalledWith("cancel_task_run", { runId: "run_1" });
  });

  it("wrappers propagate errors as thrown Errors", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("boom"));
    await expect(listTaskRuns("task_abc")).rejects.toThrow(
      /Failed to list task runs/,
    );
  });
});

// -----------------------------------------------------------------------------
// Event subscription tests
// -----------------------------------------------------------------------------

describe("subscribeTaskRunEvents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("registers camelCase event channels (sdk-ipc-naming-convention)", async () => {
    const unlistenFn = vi.fn();
    vi.mocked(listen).mockResolvedValue(unlistenFn);

    const teardown = subscribeTaskRunEvents({
      onCreated: () => {},
      onStatusChanged: () => {},
      onMessageAppended: () => {},
    });

    // Unlisten is a Promise returning void — await it so listen() promises resolve.
    await teardown();

    const calls = vi.mocked(listen).mock.calls.map((c) => c[0]);
    expect(calls).toContain(TASK_RUN_EVENT_NAMES.CREATED);
    expect(calls).toContain(TASK_RUN_EVENT_NAMES.STATUS_CHANGED);
    expect(calls).toContain(TASK_RUN_EVENT_NAMES.MESSAGE_APPENDED);

    // All three camelCase. Never snake_case.
    for (const name of calls) {
      expect(name).not.toMatch(/task_run/);
    }
  });

  it("dispatches payloads to the correct handler", async () => {
    const received: Array<["c" | "s" | "m", unknown]> = [];
    const unlistenFn = vi.fn();

    // Capture the handler each listen() is given, so we can fire it manually.
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    vi.mocked(listen).mockImplementation(async (name: string, cb: unknown) => {
      handlers.set(name, cb as (event: { payload: unknown }) => void);
      return unlistenFn;
    });

    subscribeTaskRunEvents({
      onCreated: (p: TaskRunCreatedEvent) => received.push(["c", p]),
      onStatusChanged: (p: TaskRunStatusChangedEvent) =>
        received.push(["s", p]),
      onMessageAppended: (p: TaskRunMessageAppendedEvent) =>
        received.push(["m", p]),
    });

    // Flush microtasks so listen() promises resolve and handlers populate.
    await Promise.resolve();
    await Promise.resolve();

    handlers.get(TASK_RUN_EVENT_NAMES.CREATED)?.({
      payload: {
        runId: "r1",
        taskId: "t1",
        agentId: "a1",
        createdAt: null,
        source: null,
      },
    });
    handlers.get(TASK_RUN_EVENT_NAMES.STATUS_CHANGED)?.({
      payload: { runId: "r1", status: "running", previousStatus: "queued" },
    });
    handlers.get(TASK_RUN_EVENT_NAMES.MESSAGE_APPENDED)?.({
      payload: {
        runId: "r1",
        messages: [
          {
            seq: 1,
            type: "text",
            tool: null,
            inputJson: null,
            outputJson: null,
            content: "hi",
            isError: false,
            createdAt: "2026-04-22T00:00:00Z",
          },
        ],
      },
    });

    expect(received).toHaveLength(3);
    expect(received[0][0]).toBe("c");
    expect(received[1][0]).toBe("s");
    expect(received[2][0]).toBe("m");
    // Batched shape: array of messages, never a singleton.
    const msgEvt = received[2][1] as TaskRunMessageAppendedEvent;
    expect(Array.isArray(msgEvt.messages)).toBe(true);
    expect(msgEvt.messages.length).toBe(1);
  });

  it("only subscribes to channels with a handler", async () => {
    const unlistenFn = vi.fn();
    vi.mocked(listen).mockResolvedValue(unlistenFn);

    subscribeTaskRunEvents({
      onMessageAppended: () => {},
    });
    // Flush microtasks so the listen() calls queue
    await Promise.resolve();

    const calls = vi.mocked(listen).mock.calls.map((c) => c[0]);
    expect(calls).toEqual([TASK_RUN_EVENT_NAMES.MESSAGE_APPENDED]);
  });
});
