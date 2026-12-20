// @vitest-environment node
/**
 * Cron Batch C Bug Fix Tests (BUG-7)
 *
 * Tests for bug fixes that affect cron-service.mjs:
 * - BUG-7: Concurrency cap on cron job execution
 *
 * BUG-4 tests are in a separate file to avoid vi.mock conflict between
 * real executor import and mocked executor.
 *
 * BUG-8 ("Startup cascade timing") has no tests here: the timers it covered
 * (_armExtractionTimer + _armSessionLogTimer) do not exist in
 * cron/cron-service.mjs.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// =============================================================================
// Mock Setup (matching cron-service-lifecycle.spec.ts patterns)
// =============================================================================

const { mockDbExec, mockDbPrepare, mockStmtAll, mockStmtRun, mockStmtGet } =
  vi.hoisted(() => {
    const mockStmtAll = vi.fn().mockReturnValue([]);
    const mockStmtRun = vi.fn();
    const mockStmtGet = vi.fn().mockReturnValue(undefined);

    return {
      mockDbExec: vi.fn(),
      mockDbPrepare: vi.fn().mockReturnValue({
        all: mockStmtAll,
        run: mockStmtRun,
        get: mockStmtGet,
      }),
      mockStmtAll,
      mockStmtRun,
      mockStmtGet,
    };
  });

vi.mock("node:sqlite", () => {
  class DatabaseSync {
    exec = mockDbExec;
    prepare = mockDbPrepare;
    close = vi.fn();
  }
  return { DatabaseSync, default: { DatabaseSync } };
});

const { mockExecuteIsolated, mockBuildSystemPromptForJob } = vi.hoisted(() => ({
  mockExecuteIsolated: vi.fn().mockResolvedValue({
    sessionId: "sess_mock",
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
  }),
  // IMPL-000b: buildSystemPromptForJob now returns a plain string
  mockBuildSystemPromptForJob: vi.fn().mockReturnValue(""),
}));

vi.mock("../../../src-tauri/sidecar/cron/executor.mjs", () => ({
  executeIsolated: mockExecuteIsolated,
  buildSystemPromptForJob: mockBuildSystemPromptForJob,
}));

const { mockNotifier, mockCreateCronNotifier } = vi.hoisted(() => {
  const mockNotifier = {
    jobStarted: vi.fn(),
    jobCompleted: vi.fn(),
    jobFailed: vi.fn(),
    jobAutoDisabled: vi.fn(),
    serviceReady: vi.fn(),
  };
  return {
    mockNotifier,
    mockCreateCronNotifier: vi.fn().mockReturnValue(mockNotifier),
  };
});

vi.mock("../../../src-tauri/sidecar/cron/notifications.mjs", () => ({
  createCronNotifier: mockCreateCronNotifier,
}));

import { CronService } from "../../../src-tauri/sidecar/cron/cron-service.mjs";

// =============================================================================
// Helpers
// =============================================================================

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: "job_test_1",
    name: "test-job",
    enabled: 1,
    schedule_kind: "cron",
    schedule_config: JSON.stringify({ expr: "*/5 * * * *", tz: "UTC" }),
    payload: JSON.stringify({ task: "para-review" }),
    next_run_at: new Date(Date.now() + 30_000).toISOString(),
    running_at_ms: null,
    timeout_seconds: 300,
    consecutive_errors: 0,
    max_consecutive_errors: 5,
    last_run_at: null,
    created_at: new Date(Date.now() - 86_400_000).toISOString(),
    ...overrides,
  };
}

function resetAllMocks() {
  mockDbExec.mockClear();
  mockDbPrepare.mockClear();
  mockStmtAll.mockClear();
  mockStmtRun.mockClear();
  mockStmtGet.mockClear();
  mockDbPrepare.mockReturnValue({
    all: mockStmtAll,
    run: mockStmtRun,
    get: mockStmtGet,
  });
  mockStmtAll.mockReturnValue([]);
  mockStmtGet.mockReturnValue(undefined);
  mockExecuteIsolated.mockClear();
  mockExecuteIsolated.mockResolvedValue({
    sessionId: "sess_mock",
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
  });
  mockNotifier.jobStarted.mockClear();
  mockNotifier.jobCompleted.mockClear();
  mockNotifier.jobFailed.mockClear();
  mockNotifier.jobAutoDisabled.mockClear();
  mockNotifier.serviceReady.mockClear();
  mockCreateCronNotifier.mockClear();
  mockCreateCronNotifier.mockReturnValue(mockNotifier);
}

// =============================================================================
// BUG-7: Concurrency cap on cron job execution
// =============================================================================

describe("BUG-7: Concurrency cap on cron job execution", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("has _maxConcurrentChildren property set to 2", () => {
    const service = new CronService({ dbPath: ":memory:" });
    expect((service as any)._maxConcurrentChildren).toBe(2);
  });

  it("executes jobs when under concurrency cap", async () => {
    const job1 = makeJob({
      id: "job_1",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });
    const job2 = makeJob({
      id: "job_2",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });

    // Due jobs query returns 2 jobs
    mockStmtAll.mockReturnValueOnce([job1, job2]);
    // Stuck jobs query
    mockStmtAll.mockReturnValueOnce([]);

    const service = new CronService({ dbPath: ":memory:" });
    const executeSpy = vi
      .spyOn(service, "executeJob")
      .mockResolvedValue(undefined);

    await service.onTimer();

    // Both jobs should execute since cap is 2 and no existing children
    expect(executeSpy).toHaveBeenCalledTimes(2);
  });

  it("skips ALL due jobs when at concurrency cap and logs the skip", async () => {
    const job1 = makeJob({
      id: "job_1",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });
    const job2 = makeJob({
      id: "job_2",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });
    const job3 = makeJob({
      id: "job_3",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });

    // Due jobs query returns 3 jobs
    mockStmtAll.mockReturnValueOnce([job1, job2, job3]);
    // Stuck jobs query
    mockStmtAll.mockReturnValueOnce([]);

    const service = new CronService({ dbPath: ":memory:" });

    // Simulate 2 already-running children
    const runningMap = (service as any)._runningChildren as Map<
      string,
      unknown
    >;
    runningMap.set("existing_run_1", { process: null, aborted: false });
    runningMap.set("existing_run_2", { process: null, aborted: false });

    const logSpy = vi.fn();
    (service as any)._log = logSpy;

    const executeSpy = vi
      .spyOn(service, "executeJob")
      .mockResolvedValue(undefined);

    await service.onTimer();

    // All 3 should be skipped since we already have 2 running (at cap)
    expect(executeSpy).toHaveBeenCalledTimes(0);
    // Should have logged skip messages for all 3
    const concurrencyLogs = logSpy.mock.calls.filter(
      (call: any[]) =>
        typeof call[0] === "string" && call[0].includes("concurrency cap"),
    );
    expect(concurrencyLogs.length).toBe(3);
  });

  it("allows execution up to cap when some slots are taken", async () => {
    const service = new CronService({ dbPath: ":memory:" });

    // Add 1 running child (cap is 2, so 1 slot available)
    const runningMap = (service as any)._runningChildren as Map<
      string,
      unknown
    >;
    runningMap.set("existing_run_1", { process: null, aborted: false });

    const job1 = makeJob({
      id: "job_1",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });
    const job2 = makeJob({
      id: "job_2",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });

    // Due jobs query returns 2 jobs
    mockStmtAll.mockReturnValueOnce([job1, job2]);
    // Stuck jobs query
    mockStmtAll.mockReturnValueOnce([]);

    const logSpy = vi.fn();
    (service as any)._log = logSpy;

    // Mock executeJob to simulate adding to _runningChildren (like real executeJob does)
    let execCallCount = 0;
    vi.spyOn(service, "executeJob").mockImplementation(async () => {
      execCallCount++;
      runningMap.set(`mock_run_${execCallCount}`, {
        process: null,
        aborted: false,
      });
    });

    await service.onTimer();

    // Job 1 fires (map size was 1, cap 2 -> allowed), map becomes size 2
    // Job 2 should be skipped (map size 2, cap 2 -> at cap)
    expect(execCallCount).toBe(1);
  });

  it("skipped jobs are retried on next timer tick when slots free up", async () => {
    const service = new CronService({ dbPath: ":memory:" });

    // Add 2 running children (at cap)
    const runningMap = (service as any)._runningChildren as Map<
      string,
      unknown
    >;
    runningMap.set("existing_run_1", { process: null, aborted: false });
    runningMap.set("existing_run_2", { process: null, aborted: false });

    const job1 = makeJob({
      id: "job_1",
      next_run_at: new Date(Date.now() - 1000).toISOString(),
    });

    // Tick 1: job is due but skipped (at cap)
    mockStmtAll.mockReturnValueOnce([job1]);
    mockStmtAll.mockReturnValueOnce([]); // stuck jobs
    const executeSpy = vi
      .spyOn(service, "executeJob")
      .mockResolvedValue(undefined);

    await service.onTimer();
    expect(executeSpy).toHaveBeenCalledTimes(0);

    // Clear the running children (simulating completion)
    runningMap.clear();

    // Tick 2: same job is still due, now slots are free
    mockStmtAll.mockReturnValueOnce([job1]);
    mockStmtAll.mockReturnValueOnce([]); // stuck jobs

    await service.onTimer();
    expect(executeSpy).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
// BUG-8: Startup cascade timing — no tests
// =============================================================================
// The tests in this block asserted that CronService.start() arms
// _armExtractionTimer (180s startup delay, 15min interval) and
// _armSessionLogTimer (300s startup delay, 60s interval). Neither timer
// exists in cron/cron-service.mjs, so there is nothing left to assert.
