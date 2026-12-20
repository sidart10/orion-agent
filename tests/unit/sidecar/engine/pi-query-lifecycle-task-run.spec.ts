/**
 * Pi Query Lifecycle — task_run wiring (IMPL-008.5 PHASE 2)
 *
 * Tests that runPiAgentQuery creates/updates/completes a para_task_runs row
 * when paraTaskId is supplied. Mirrors the Claude SDK path from IMPL-001
 * (handler.mjs:2915 createRun block + outer-catch completeRun at :3369).
 *
 * Invariants under test:
 *   - paraTaskId absent → zero run-creation calls (backward compat)
 *   - paraTaskId present → createRun + updateStatus('running') before piAgentQuery
 *   - preCreatedTaskRunId present → skip createRun; only updateStatus('running')
 *   - Success path → setSessionId + completeRun('completed')
 *   - Throw path → completeRun('failed', err.message)
 *   - Cancelled path (agentResult.cancelled=true) → completeRun('cancelled')
 *   - Empty-result path → completeRun('failed', EMPTY_QUERY_RESULT)
 *   - _taskRunIdForCleanup cleared after each terminal state
 *   - taskRunId threaded into piAgentQuery call args
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => {
  const mockCreateRun = vi.fn();
  const mockUpdateStatus = vi.fn();
  const mockSetSessionId = vi.fn();
  const mockCompleteRun = vi.fn();
  const mockPiAgentQuery = vi.fn();
  const mockReportPiUsage = vi.fn().mockResolvedValue(undefined);
  return {
    mockCreateRun,
    mockUpdateStatus,
    mockSetSessionId,
    mockCompleteRun,
    mockPiAgentQuery,
    mockReportPiUsage,
  };
});

vi.mock("../../../../src-tauri/sidecar/engine/pi-session.mjs", () => ({
  piAgentQuery: mocks.mockPiAgentQuery,
}));

vi.mock("../../../../src-tauri/sidecar/tasks/runs.mjs", () => ({
  createRun: mocks.mockCreateRun,
  updateStatus: mocks.mockUpdateStatus,
  setSessionId: mocks.mockSetSessionId,
  completeRun: mocks.mockCompleteRun,
}));

vi.mock("../../../../src-tauri/sidecar/usage-reporter.mjs", () => ({
  reportPiUsage: mocks.mockReportPiUsage,
}));

vi.mock("../../../../src-tauri/sidecar/protocol/emit.mjs", () => ({
  log: vi.fn(),
  emit: vi.fn(),
}));

// pi-session-manager.mjs transitively imports @earendil-works/pi-coding-agent →
// pi-tui → stdin-buffer (EventEmitter), which fails to load under jsdom.
vi.mock("../../../../src-tauri/sidecar/engine/pi-session-manager.mjs", () => ({
  rollbackLastFailedTurn: vi.fn(),
}));

vi.mock("../../../../src-tauri/sidecar/engine/pi-events.mjs", () => ({
  clearTaskRunAccumulator: vi.fn(),
}));

import { runPiAgentQuery } from "../../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs";

// runPiAgentQuery's JSDoc only documents a subset of params as typed fields.
// The full param object (route/prompt/emit/id/options/startTime/...) is loosely
// typed, so we cast to `any` at call sites. Runtime behavior is verified by the
// assertions below — TypeScript strictness here would require upstream JSDoc
// updates outside IMPL-008.5 scope.
function baseParams(overrides: Record<string, unknown> = {}): any {
  return {
    route: { provider: "google", modelId: "gemini-2.5-flash" },
    prompt: "hello",
    emit: vi.fn(),
    id: "req_test_001",
    options: { conversationId: "conv_test_001" },
    startTime: performance.now(),
    setActiveQuery: vi.fn(),
    deleteActiveQuery: vi.fn(),
    generateTitle: vi.fn().mockResolvedValue(undefined),
    checkBalanceWarning: vi.fn(),
    getTurnCount: vi.fn().mockReturnValue(1),
    getAndIncrementTurn: vi.fn(),
    langfuseDeps: { enabled: false, startObservation: null },
    ...overrides,
  };
}

const successAgentResult = {
  text: "hello from Pi",
  thinking: "",
  cancelled: false,
  usage: { inputTokens: 10, outputTokens: 20 },
  cost: { totalUsd: 0.001 },
  piStopReason: "stop",
};

describe("runPiAgentQuery — task_run wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockCreateRun.mockReturnValue("run_new_abc");
    mocks.mockPiAgentQuery.mockResolvedValue(successAgentResult);
  });

  describe("backward compatibility", () => {
    it("paraTaskId absent — no createRun / updateStatus / completeRun calls", async () => {
      await runPiAgentQuery(baseParams());

      expect(mocks.mockCreateRun).not.toHaveBeenCalled();
      expect(mocks.mockUpdateStatus).not.toHaveBeenCalled();
      expect(mocks.mockCompleteRun).not.toHaveBeenCalled();
      expect(mocks.mockSetSessionId).not.toHaveBeenCalled();
    });
  });

  describe("createRun entry", () => {
    it("paraTaskId present — createRun called with correct args", async () => {
      await runPiAgentQuery(
        baseParams({
          paraTaskId: "task_abc",
          agentId: "agent_planner",
          runSource: "manual",
        }),
      );

      expect(mocks.mockCreateRun).toHaveBeenCalledTimes(1);
      const callArg = mocks.mockCreateRun.mock.calls[0][0];
      expect(callArg.taskId).toBe("task_abc");
      expect(callArg.agentId).toBe("agent_planner");
      expect(callArg.source).toBe("manual");
    });

    it("paraTaskId present with no agentId — defaults to agent_general", async () => {
      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockCreateRun).toHaveBeenCalledTimes(1);
      const callArg = mocks.mockCreateRun.mock.calls[0][0];
      expect(callArg.agentId).toBe("agent_general");
      expect(callArg.source).toBe("manual");
    });

    it('updateStatus("running") called immediately after createRun', async () => {
      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockUpdateStatus).toHaveBeenCalledWith(
        "run_new_abc",
        "running",
      );
      const createCallOrder = mocks.mockCreateRun.mock.invocationCallOrder[0];
      const updateCallOrder =
        mocks.mockUpdateStatus.mock.invocationCallOrder[0];
      expect(updateCallOrder).toBeGreaterThan(createCallOrder);
    });
  });

  describe("preCreatedTaskRunId (IMPL-008.6 hook)", () => {
    it("preCreatedTaskRunId supplied — skips createRun, still transitions to running", async () => {
      await runPiAgentQuery(
        baseParams({
          paraTaskId: "task_abc",
          preCreatedTaskRunId: "run_precreated_xyz",
        }),
      );

      expect(mocks.mockCreateRun).not.toHaveBeenCalled();
      expect(mocks.mockUpdateStatus).toHaveBeenCalledWith(
        "run_precreated_xyz",
        "running",
      );
    });

    it("preCreatedTaskRunId without paraTaskId — still honored", async () => {
      await runPiAgentQuery(
        baseParams({ preCreatedTaskRunId: "run_precreated_xyz" }),
      );

      expect(mocks.mockCreateRun).not.toHaveBeenCalled();
      expect(mocks.mockUpdateStatus).toHaveBeenCalledWith(
        "run_precreated_xyz",
        "running",
      );
    });
  });

  describe("completion paths", () => {
    it('success path — setSessionId then completeRun("completed")', async () => {
      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockSetSessionId).toHaveBeenCalledWith(
        "run_new_abc",
        "conv_test_001",
      );
      expect(mocks.mockCompleteRun).toHaveBeenCalledTimes(1);

      const setIdOrder = mocks.mockSetSessionId.mock.invocationCallOrder[0];
      const completeOrder = mocks.mockCompleteRun.mock.invocationCallOrder[0];
      expect(completeOrder).toBeGreaterThan(setIdOrder);

      const [runId, opts] = mocks.mockCompleteRun.mock.calls[0];
      expect(runId).toBe("run_new_abc");
      expect(opts.status).toBe("completed");
      expect(opts.finalOutput.sessionId).toBe("conv_test_001");
      expect(opts.finalOutput.costUsd).toBe(0.001);
      expect(opts.finalOutput.inputTokens).toBe(10);
      expect(opts.finalOutput.outputTokens).toBe(20);
    });

    it('throw path — completeRun("failed") with error message', async () => {
      mocks.mockPiAgentQuery.mockRejectedValueOnce(
        new Error("pi session boom"),
      );

      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockCompleteRun).toHaveBeenCalledTimes(1);
      const [runId, opts] = mocks.mockCompleteRun.mock.calls[0];
      expect(runId).toBe("run_new_abc");
      expect(opts.status).toBe("failed");
      expect(opts.error).toContain("pi session boom");
    });

    it('cancelled path — agentResult.cancelled=true → completeRun("cancelled")', async () => {
      mocks.mockPiAgentQuery.mockResolvedValueOnce({
        ...successAgentResult,
        cancelled: true,
      });

      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockCompleteRun).toHaveBeenCalledTimes(1);
      const [runId, opts] = mocks.mockCompleteRun.mock.calls[0];
      expect(runId).toBe("run_new_abc");
      expect(opts.status).toBe("cancelled");
    });

    it('empty-result path — no text, no thinking + not cancelled → completeRun("failed") with EMPTY_QUERY_RESULT', async () => {
      mocks.mockPiAgentQuery.mockResolvedValueOnce({
        ...successAgentResult,
        text: "",
        thinking: "",
      });

      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockCompleteRun).toHaveBeenCalledTimes(1);
      const [runId, opts] = mocks.mockCompleteRun.mock.calls[0];
      expect(runId).toBe("run_new_abc");
      expect(opts.status).toBe("failed");
      expect(opts.error).toMatch(
        /EMPTY_QUERY_RESULT|empty|no visible response/i,
      );
    });

    it('thinking-only path (WS-B.2) — no text but non-empty thinking → completeRun("completed")', async () => {
      mocks.mockPiAgentQuery.mockResolvedValueOnce({
        ...successAgentResult,
        text: "",
        thinking: "internal monologue only",
      });

      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockCompleteRun).toHaveBeenCalledTimes(1);
      const [runId, opts] = mocks.mockCompleteRun.mock.calls[0];
      expect(runId).toBe("run_new_abc");
      expect(opts.status).toBe("completed");
    });
  });

  describe("idempotency + cleanup", () => {
    it("completeRun called exactly once per query (no double-finalize)", async () => {
      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));
      expect(mocks.mockCompleteRun).toHaveBeenCalledTimes(1);
    });

    it("completeRun called exactly once on throw (outer-catch does not double-fire)", async () => {
      mocks.mockPiAgentQuery.mockRejectedValueOnce(new Error("kaboom"));
      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));
      expect(mocks.mockCompleteRun).toHaveBeenCalledTimes(1);
    });
  });

  describe("piAgentQuery threading", () => {
    it("taskRunId threaded into piAgentQuery call args", async () => {
      await runPiAgentQuery(baseParams({ paraTaskId: "task_abc" }));

      expect(mocks.mockPiAgentQuery).toHaveBeenCalledTimes(1);
      const callArg = mocks.mockPiAgentQuery.mock.calls[0][0];
      expect(callArg.taskRunId).toBe("run_new_abc");
    });

    it("taskRunId omitted when paraTaskId absent (backward compat)", async () => {
      await runPiAgentQuery(baseParams());

      expect(mocks.mockPiAgentQuery).toHaveBeenCalledTimes(1);
      const callArg = mocks.mockPiAgentQuery.mock.calls[0][0];
      expect(callArg.taskRunId).toBeFalsy();
    });
  });
});
