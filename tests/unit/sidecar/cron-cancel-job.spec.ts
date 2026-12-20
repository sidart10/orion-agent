// @vitest-environment node
/**
 * Cron Cancel Job Tests
 *
 * Tests for the cancelJob command in cron-service.mjs:
 * - Aborts the in-process Pi controller and updates the run record
 * - Handles missing run gracefully (no running run for job)
 * - Handles missing cancellation refs gracefully (orphaned DB record)
 * - Clears running_at_ms on the job
 * - childRef.aborted flag prevents re-execution after cancellation
 * - _runningChildren map lifecycle (set on start, deleted on finish/cancel)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks - hoisted before imports
// ---------------------------------------------------------------------------

const { mockDbExec, mockDbPrepare, mockStmtAll, mockStmtRun, mockStmtGet, mockDbClose } =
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
      mockDbClose: vi.fn(),
    };
  });

vi.mock('node:sqlite', () => {
  class DatabaseSync {
    exec = mockDbExec;
    prepare = mockDbPrepare;
    close = mockDbClose;
  }
  return { DatabaseSync, default: { DatabaseSync } };
});

// Mock executor
const { mockExecuteIsolated } = vi.hoisted(() => ({
  mockExecuteIsolated: vi.fn().mockResolvedValue({
    sessionId: 'sess_mock',
    costUsd: 0.01,
    inputTokens: 500,
    outputTokens: 200,
  }),
}));

vi.mock('../../../src-tauri/sidecar/cron/executor.mjs', () => ({
  CRON_TOOLS_CHEATSHEET: '',
  executeIsolated: mockExecuteIsolated,
  buildSystemPromptForJob: vi.fn().mockReturnValue({
    type: 'preset',
    preset: 'claude_code',
    append: '',
  }),
}));

// Mock notifications
const { mockNotifier } = vi.hoisted(() => ({
  mockNotifier: {
    jobStarted: vi.fn(),
    jobCompleted: vi.fn(),
    jobFailed: vi.fn(),
    jobAutoDisabled: vi.fn(),
    serviceReady: vi.fn(),
  },
}));

vi.mock('../../../src-tauri/sidecar/cron/notifications.mjs', () => ({
  createCronNotifier: vi.fn().mockReturnValue(mockNotifier),
}));

// Import after mocks
import { CronService } from '../../../src-tauri/sidecar/cron/cron-service.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cjob_cancel_001',
    name: 'Cancel Test Job',
    enabled: 1,
    schedule_kind: 'every',
    schedule_config: JSON.stringify({ everyMs: 3_600_000 }),
    payload: JSON.stringify({ message: 'test', model: 'claude-sonnet-4-5-20250929' }),
    next_run_at: new Date(Date.now() - 60_000).toISOString(),
    last_run_at: null,
    running_at_ms: null,
    consecutive_errors: 0,
    max_consecutive_errors: 10,
    timeout_seconds: 600,
    permission_mode: 'restricted',
    ...overrides,
  };
}

function createService(): InstanceType<typeof CronService> {
  return new CronService({ dbPath: ':memory:' });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('cancelJob command', () => {
  let service: InstanceType<typeof CronService>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    service = createService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // 1. _runningChildren Map existence
  // -------------------------------------------------------------------------

  it('has _runningChildren map initialized in constructor', () => {
    expect(service._runningChildren).toBeInstanceOf(Map);
    expect(service._runningChildren.size).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 2. cancelJob: no running run found
  // -------------------------------------------------------------------------

  it('returns error when no running run exists for the job', async () => {
    // Mock: no running run found
    mockStmtGet.mockReturnValueOnce(undefined);

    const result = await service.processCommand({
      type: 'cancelJob',
      jobId: 'cjob_nonexistent',
      requestId: 'req_001',
    });

    expect(result).toEqual({
      type: 'error',
      requestId: 'req_001',
      message: 'No running run found for job cjob_nonexistent',
    });
  });

  // -------------------------------------------------------------------------
  // 3. cancelJob: running run but no cancellation ref (orphaned DB record)
  // -------------------------------------------------------------------------

  it('handles missing cancellation ref gracefully', async () => {
    const runId = 'run_orphaned_001';

    // Mock: running run found in DB
    mockStmtGet.mockReturnValueOnce({ id: runId });

    // No entry in _runningChildren (orphaned DB record)

    const result = await service.processCommand({
      type: 'cancelJob',
      jobId: 'cjob_cancel_001',
      requestId: 'req_002',
    });

    expect(result).toEqual({
      type: 'ack',
      requestId: 'req_002',
      command: 'cancelJob',
    });

    // Verify DB updates: run status set to error
    const runCalls = mockStmtRun.mock.calls;
    const cancelledRunUpdate = runCalls.find(
      (call: unknown[]) =>
        call.length >= 2 &&
        typeof call[1] === 'string' &&
        call[1] === runId
    );
    expect(cancelledRunUpdate).toBeDefined();

    // Verify running_at_ms cleared
    const jobClearCalls = mockDbPrepare.mock.calls.filter(
      (call: unknown[]) =>
        typeof call[0] === 'string' &&
        (call[0] as string).includes('running_at_ms = NULL')
    );
    expect(jobClearCalls.length).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // 4. cancelJob: aborts the Pi controller and updates records
  // -------------------------------------------------------------------------

  it('aborts the Pi controller and updates the run record', async () => {
    const runId = 'run_active_001';
    const controller = new AbortController();
    const abortSpy = vi.spyOn(controller, 'abort');
    const childRef = {
      abortController: controller,
      aborted: false,
    };

    // Mock: running run found in DB
    mockStmtGet.mockReturnValueOnce({ id: runId });

    service._runningChildren.set(runId, childRef);

    const result = await service.processCommand({
      type: 'cancelJob',
      jobId: 'cjob_cancel_001',
      requestId: 'req_003',
    });

    expect(result).toEqual({
      type: 'ack',
      requestId: 'req_003',
      command: 'cancelJob',
    });

    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(controller.signal.aborted).toBe(true);
    expect(childRef.aborted).toBe(true);
    expect(childRef).not.toHaveProperty('process');
    expect(service._runningChildren.has(runId)).toBe(false);

    // Verify DB: run status updated to error with 'Cancelled by user'
    const prepCalls = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0] as string);
    const cancelUpdate = prepCalls.find(
      (sql: string) => sql.includes("status = 'error'") && sql.includes('cron_runs')
    );
    expect(cancelUpdate).toBeDefined();

    // Verify running_at_ms cleared on job
    const clearRunning = prepCalls.find(
      (sql: string) => sql.includes('running_at_ms = NULL') && sql.includes('cron_jobs')
    );
    expect(clearRunning).toBeDefined();
  });

  // -------------------------------------------------------------------------
  // 5. cancelJob: clears running_at_ms on the job
  // -------------------------------------------------------------------------

  it('clears running_at_ms on the job after cancel', async () => {
    const runId = 'run_clear_001';
    const controller = new AbortController();

    mockStmtGet.mockReturnValueOnce({ id: runId });
    service._runningChildren.set(runId, {
      abortController: controller,
      aborted: false,
    });

    await service.processCommand({
      type: 'cancelJob',
      jobId: 'cjob_clear_test',
      requestId: 'req_004',
    });

    // Verify that running_at_ms = NULL was called with the correct jobId
    const runCalls = mockStmtRun.mock.calls;
    const clearCalls = mockDbPrepare.mock.calls.filter(
      (call: unknown[]) =>
        typeof call[0] === 'string' &&
        (call[0] as string).includes('running_at_ms = NULL')
    );
    expect(clearCalls.length).toBeGreaterThan(0);

    // Check the run call used the correct jobId
    const jobIdRunCalls = runCalls.filter(
      (call: unknown[]) => call.includes('cjob_clear_test')
    );
    expect(jobIdRunCalls.length).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // 6. default case includes requestId (PRE-MORTEM TIGER #4)
  // -------------------------------------------------------------------------

  it('default case returns error with requestId', async () => {
    const result = await service.processCommand({
      type: 'unknownCommand',
      requestId: 'req_007',
    });

    expect(result).toEqual({
      type: 'error',
      requestId: 'req_007',
      message: 'unknown command type: unknownCommand',
    });
  });

  // -------------------------------------------------------------------------
  // 7. executeJob stores childRef in _runningChildren
  // -------------------------------------------------------------------------

  it('executeJob stores childRef in _runningChildren during execution', async () => {
    const job = makeJob();

    // Capture the _runningChildren state during execution
    let childRefDuringExec: any = null;
    mockExecuteIsolated.mockReset();
    mockExecuteIsolated.mockImplementation(async (_job: any, _deps: any) => {
      // During execution, _runningChildren should have an entry
      childRefDuringExec = [...service._runningChildren.entries()];
      return {
        sessionId: 'sess_001',
        costUsd: 0.01,
        inputTokens: 100,
        outputTokens: 50,
        responseText: 'done',
      };
    });

    await service.executeJob(job);

    // During execution, there should have been a childRef
    expect(childRefDuringExec).not.toBeNull();
    expect(childRefDuringExec.length).toBe(1);
    expect(childRefDuringExec[0][1]).not.toHaveProperty('process');
    expect(childRefDuringExec[0][1]).toHaveProperty('abortController', null);
    expect(childRefDuringExec[0][1]).toHaveProperty('aborted', false);

    // After execution, the entry should be cleaned up
    expect(service._runningChildren.size).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 8. executeJob cleans up _runningChildren on error
  // -------------------------------------------------------------------------

  it('executeJob cleans up _runningChildren on error', async () => {
    const job = makeJob();

    mockExecuteIsolated.mockReset();
    mockExecuteIsolated.mockRejectedValue(new Error('Execution failed'));

    try {
      await service.executeJob(job);
    } catch {
      // Expected to throw
    }

    // After failure, the entry should still be cleaned up
    expect(service._runningChildren.size).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 9. executeJob passes childRef to executeIsolated deps
  // -------------------------------------------------------------------------

  it('executeJob passes childRef to executeIsolated deps', async () => {
    const job = makeJob();

    let capturedDeps: any = null;
    mockExecuteIsolated.mockReset();
    mockExecuteIsolated.mockImplementation(async (_job: any, deps: any) => {
      capturedDeps = deps;
      return {
        sessionId: 'sess_002',
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        responseText: '',
      };
    });

    await service.executeJob(job);

    expect(capturedDeps).not.toBeNull();
    expect(capturedDeps.childRef).toBeDefined();
    expect(capturedDeps.childRef).not.toHaveProperty('process');
    expect(capturedDeps.childRef.aborted).toBe(false);
    // IMPL-001 (T3): childRef now also carries abortController slot for Pi path.
    expect(capturedDeps.childRef.abortController).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 10. cancelJob aborts Pi-backed run via AbortController
  // -------------------------------------------------------------------------

  it('cancels Pi-backed run via abortController.abort()', async () => {
    const runId = 'run_pi_001';
    mockStmtGet.mockReturnValueOnce({ id: runId });

    const controller = new AbortController();
    const abortSpy = vi.spyOn(controller, 'abort');
    service._runningChildren.set(runId, {
      abortController: controller,
      aborted: false,
    });

    const result = await service.processCommand({
      type: 'cancelJob',
      jobId: 'cjob_pi',
      requestId: 'req_pi_cancel',
    });

    expect(result).toEqual({
      type: 'ack',
      requestId: 'req_pi_cancel',
      command: 'cancelJob',
    });

    // AbortController.abort() invoked — Pi's session.abort() chain triggers
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(controller.signal.aborted).toBe(true);

    // Map cleaned up
    expect(service._runningChildren.has(runId)).toBe(false);

    // DB updates are preserved for Pi cancellation.
    const prepCalls = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0] as string);
    expect(
      prepCalls.find(
        (sql: string) => sql.includes("status = 'error'") && sql.includes('cron_runs')
      )
    ).toBeDefined();
    expect(
      prepCalls.find(
        (sql: string) => sql.includes('running_at_ms = NULL') && sql.includes('cron_jobs')
      )
    ).toBeDefined();
  });

  // -------------------------------------------------------------------------
  // 11. cancellation wins the pre-controller installation race
  // -------------------------------------------------------------------------

  it('marks a present pre-controller ref aborted before the Pi lifecycle can start', async () => {
    const job = makeJob({ id: 'cjob_pre_controller' });
    const lifecycleStarted = vi.fn();
    let capturedChildRef: any = null;
    let installedController: AbortController | null = null;
    let signalEntered!: () => void;
    let allowControllerInstall!: () => void;
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    const controllerInstallGate = new Promise<void>((resolve) => {
      allowControllerInstall = resolve;
    });

    mockExecuteIsolated.mockReset();
    mockExecuteIsolated.mockImplementation(async (_job: any, deps: any) => {
      capturedChildRef = deps.childRef;
      signalEntered();
      await controllerInstallGate;

      // Deterministic model of executePiIsolated's controller-install seam:
      // cancellation observed before installation must abort locally and keep
      // runPiSession from starting.
      installedController = new AbortController();
      capturedChildRef.abortController = installedController;
      if (capturedChildRef.aborted) {
        installedController.abort();
        throw new Error('Job cancelled by user');
      }

      lifecycleStarted();
      return {
        sessionId: 'must_not_complete',
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        responseText: '',
      };
    });

    const execution = service.executeJob(job);
    await entered;

    const [runId] = service._runningChildren.keys();
    expect(runId).toBeDefined();
    expect(capturedChildRef).toMatchObject({
      abortController: null,
      aborted: false,
    });
    mockStmtGet.mockReturnValueOnce({ id: runId });

    const result = await service.processCommand({
      type: 'cancelJob',
      jobId: job.id,
      requestId: 'req_pre_controller',
    });
    allowControllerInstall();

    expect(result).toEqual({
      type: 'ack',
      requestId: 'req_pre_controller',
      command: 'cancelJob',
    });
    await expect(execution).rejects.toThrow('Job cancelled by user');
    expect(capturedChildRef.aborted).toBe(true);
    expect(installedController?.signal.aborted).toBe(true);
    expect(lifecycleStarted).not.toHaveBeenCalled();
  });
});
