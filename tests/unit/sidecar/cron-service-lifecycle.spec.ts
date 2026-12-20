// @vitest-environment node
/**
 * Cron Service Lifecycle Tests - TDD RED Phase
 *
 * Tests for the cron-service.mjs standalone Node.js process that manages
 * background scheduled jobs in Orion Butler.
 *
 * The cron service is a timer-loop process that:
 * - Arms a setTimeout to the nearest due job (not setInterval)
 * - On each tick, finds due jobs and executes them sequentially
 * - Recovers from unclean shutdown (stale running markers, missed jobs)
 * - Accepts commands via stdin (shutdown, sync, runNow)
 * - Periodically prunes old run history
 *
 * NOTE: The implementation file does NOT exist yet. All tests should FAIL
 * with import errors until src-tauri/sidecar/cron/cron-service.mjs is created.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

// ---------------------------------------------------------------------------
// Mocks - hoisted so they are available before module imports
// ---------------------------------------------------------------------------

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

vi.mock('node:sqlite', () => {
  class DatabaseSync {
    exec = mockDbExec;
    prepare = mockDbPrepare;
    close = vi.fn();
  }
  return { DatabaseSync, default: { DatabaseSync } };
});

// Mock executor (executeIsolated spawns child processes — not wanted in tests)
const { mockExecuteIsolated, mockBuildSystemPromptForJob } = vi.hoisted(() => ({
  mockExecuteIsolated: vi.fn().mockResolvedValue({
    sessionId: 'sess_mock',
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
  }),
  mockBuildSystemPromptForJob: vi.fn().mockReturnValue({
    type: 'preset',
    preset: 'claude_code',
    append: '',
  }),
}));

vi.mock('../../../src-tauri/sidecar/cron/executor.mjs', () => ({
  CRON_TOOLS_CHEATSHEET: '',
  executeIsolated: mockExecuteIsolated,
  buildSystemPromptForJob: mockBuildSystemPromptForJob,
}));

// Mock notifications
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

vi.mock('../../../src-tauri/sidecar/cron/notifications.mjs', () => ({
  createCronNotifier: mockCreateCronNotifier,
}));

// ---------------------------------------------------------------------------
// Import from the non-existent module (will cause import error in RED phase)
// ---------------------------------------------------------------------------

import {
  CronService,
  armTimer,
  onTimer,
  executeJob,
  processCommand,
  MAX_TIMER_DELAY_MS,
  createCronHostController,
  createCronCommandIngress,
} from '../../../src-tauri/sidecar/cron/cron-service.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Creates a mock job row as it would come from SQLite. */
function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job_test_1',
    name: 'test-job',
    enabled: 1,
    schedule_kind: 'cron',
    schedule_config: JSON.stringify({ expr: '*/5 * * * *', tz: 'UTC' }),
    payload: JSON.stringify({ task: 'para-review' }),
    next_run_at: new Date(Date.now() + 30_000).toISOString(), // 30s from now
    running_at_ms: null,
    timeout_seconds: 300,
    consecutive_errors: 0,
    max_consecutive_errors: 5,
    last_run_at: null,
    created_at: new Date(Date.now() - 86_400_000).toISOString(),
    ...overrides,
  };
}

const HOST_PUBLICATION =
  '{"schemaVersion":1,"profileGeneration":"17","authority":{"schemaVersion":1,"databasePath":"/vault/orion.db","fileIdentity":{"kind":"node-stat-v1","dev":"1","ino":"2"},"databaseInstanceId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}';

async function runPreparedCronHostWithInheritedTestFlags(
  commandAfterReady = JSON.stringify({ type: 'shutdown' }),
) {
  const child = spawn(
    process.execPath,
    [resolve(process.cwd(), 'src-tauri/sidecar/cron/cron-service.mjs')],
    {
      env: {
        ...process.env,
        VITEST: '1',
        NODE_TEST: '1',
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'cron',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );

  const events: Array<Record<string, unknown>> = [];
  let stdout = '';
  let stderr = '';

  return await new Promise<{
    events: Array<Record<string, unknown>>;
    stderr: string;
  }>((resolvePromise, reject) => {
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`prepared cron host timed out: ${stderr}`));
    }, 10_000);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      for (;;) {
        const newline = stdout.indexOf('\n');
        if (newline < 0) break;
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (!line) continue;
        events.push(JSON.parse(line));
        if (events.at(-1)?.type === 'ready') {
          child.stdin.write(`${commandAfterReady}\n`);
        }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      if (events.some((event) => event.type === 'ready')) {
        resolvePromise({ events, stderr });
        return;
      }
      reject(
        new Error(
          `cron host exited before ready (code=${code}, signal=${signal}): ${stderr}`,
        ),
      );
    });
  });
}

// ===========================================================================
// Tests
// ===========================================================================

describe('Cron Service Lifecycle', () => {
  let setTimeoutSpy: ReturnType<typeof vi.spyOn>;
  let clearTimeoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    // Reset all DB mocks
    mockDbExec.mockClear();
    mockDbPrepare.mockClear();
    mockStmtAll.mockClear();
    mockStmtRun.mockClear();
    mockStmtGet.mockClear();

    // Re-wire prepare -> statement (restoreAllMocks clears mockReturnValue)
    mockDbPrepare.mockReturnValue({
      all: mockStmtAll,
      run: mockStmtRun,
      get: mockStmtGet,
    });

    // Default: no jobs in DB
    mockStmtAll.mockReturnValue([]);
    mockStmtGet.mockReturnValue(undefined);

    // Reset executor and notifier mocks
    mockExecuteIsolated.mockClear();
    mockExecuteIsolated.mockResolvedValue({
      sessionId: 'sess_mock',
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
    mockBuildSystemPromptForJob.mockClear();
    mockNotifier.jobStarted.mockClear();
    mockNotifier.jobCompleted.mockClear();
    mockNotifier.jobFailed.mockClear();
    mockNotifier.jobAutoDisabled.mockClear();
    mockNotifier.serviceReady.mockClear();
    mockCreateCronNotifier.mockClear();
    mockCreateCronNotifier.mockReturnValue(mockNotifier);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // Module existence
  // =========================================================================

  describe('module exports', () => {
    it('exports CronService class', () => {
      expect(CronService).toBeDefined();
      expect(typeof CronService).toBe('function');
    });

    it('exports armTimer function', () => {
      expect(armTimer).toBeDefined();
      expect(typeof armTimer).toBe('function');
    });

    it('exports onTimer function', () => {
      expect(onTimer).toBeDefined();
      expect(typeof onTimer).toBe('function');
    });

    it('exports MAX_TIMER_DELAY_MS constant equal to 60000', () => {
      expect(MAX_TIMER_DELAY_MS).toBe(60_000);
    });
  });

  describe('protocol-3 prepared entrypoint', () => {
    it('runs directly with inherited test flags and stays inert until activation', async () => {
      vi.useRealTimers();

      const { events } = await runPreparedCronHostWithInheritedTestFlags();

      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        type: 'hello',
        protocolVersion: 3,
        processGeneration: 42,
        profileGeneration: '17',
        hostRole: 'cron',
      });
      expect(events[1]).toEqual({
        type: 'ready',
        protocolVersion: 3,
        processGeneration: 42,
        profileGeneration: '17',
        hostRole: 'cron',
        activeDatabasePublicationDigest:
          '1b88b704079ea930103cda2c3c49eadb814746e1d9a54fa5361da78bd285e9b1',
      });
    });

    it('fails closed on malformed wire JSON without echoing the input', async () => {
      vi.useRealTimers();
      const secret = 'sk-ant-malformed-wire-secret';
      const { events, stderr } = await runPreparedCronHostWithInheritedTestFlags(
        `{"type":"activate","credential":"${secret}"`,
      );

      expect(events.map((event) => event.type)).toEqual(['hello', 'ready']);
      expect(stderr).not.toContain(secret);
      expect(stderr).toContain('Malformed command input; shutting down');
    });

    it('constructs and starts once on activation, then writes ACK before startup events', async () => {
      const events: Array<Record<string, unknown>> = [];
      const start = vi.fn();
      const shutdown = vi.fn();
      const route = vi.fn().mockResolvedValue({
        type: 'ack',
        command: 'sync',
        requestId: 'sync-1',
      });
      const createRuntime = vi.fn(({ emit }) => ({
        start: async () => {
          start();
          emit({ type: 'cronServiceReady', jobCount: 0 });
        },
        processCommand: route,
        shutdown,
      }));
      const controller = createCronHostController({
        env: {
          ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
          ORION_HOST_ROLE: 'cron',
          ORION_PROCESS_GENERATION: '42',
          ORION_DB_PATH: '/vault/orion.db',
        },
        emitEvent: (event: Record<string, unknown>) => events.push(event),
        logEvent: vi.fn(),
        createRuntime,
      });

      controller.emitHello();
      controller.emitReady();
      expect(createRuntime).not.toHaveBeenCalled();

      const activate = {
        type: 'activate',
        requestId: 'activate-1',
        processGeneration: 42,
      };
      await controller.handleCommand(activate);

      expect(createRuntime).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
      expect(events.slice(2)).toEqual([
        {
          type: 'ack',
          command: 'activate',
          requestId: 'activate-1',
          ok: true,
          processGeneration: 42,
        },
        { type: 'cronServiceReady', jobCount: 0 },
      ]);

      await controller.handleCommand(activate);
      expect(createRuntime).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
      expect(events.at(-1)).toEqual(events[2]);

      await controller.handleCommand({ type: 'sync', requestId: 'sync-1' });
      expect(route).toHaveBeenCalledWith({ type: 'sync', requestId: 'sync-1' });
      expect(events.at(-1)).toEqual({
        type: 'ack',
        command: 'sync',
        requestId: 'sync-1',
      });
    });

    it('acks before one nonsettling post-activation catch-up and preserves event order', async () => {
      let releaseCatchUp!: () => void;
      const catchUpBarrier = new Promise<void>((resolveCatchUp) => {
        releaseCatchUp = resolveCatchUp;
      });
      const events: Array<Record<string, unknown>> = [];
      const startCatchUp = vi.fn();
      const shutdown = vi.fn(async () => {
        releaseCatchUp();
      });
      const controller = createCronHostController({
        env: {
          ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
          ORION_HOST_ROLE: 'cron',
          ORION_PROCESS_GENERATION: '42',
          ORION_DB_PATH: '/vault/orion.db',
        },
        emitEvent: (event: Record<string, unknown>) => events.push(event),
        logEvent: vi.fn(),
        createRuntime: ({ emit }: { emit: (event: Record<string, unknown>) => void }) => ({
          start: async () => {
            emit({ type: 'cronServiceReady', jobCount: 1 });
          },
          startCatchUp: () => {
            startCatchUp();
            emit({ type: 'cronCatchUpStarted' });
            return catchUpBarrier;
          },
          processCommand: vi.fn(),
          shutdown,
        }),
      });
      const activate = {
        type: 'activate',
        requestId: 'activate-catch-up',
        processGeneration: 42,
      };

      await controller.handleCommand(activate);
      await vi.waitFor(() => expect(startCatchUp).toHaveBeenCalledOnce());

      expect(events).toEqual([
        {
          type: 'ack',
          command: 'activate',
          requestId: 'activate-catch-up',
          ok: true,
          processGeneration: 42,
        },
        { type: 'cronServiceReady', jobCount: 1 },
        { type: 'cronCatchUpStarted' },
      ]);

      await controller.handleCommand(activate);
      expect(startCatchUp).toHaveBeenCalledOnce();
      await controller.handleCommand({ type: 'shutdown' });
      expect(shutdown).toHaveBeenCalledOnce();
    });

    it('contains a rejected catch-up and joins it during shutdown', async () => {
      let rejectCatchUp!: (error: Error) => void;
      const catchUpBarrier = new Promise<void>((_resolve, reject) => {
        rejectCatchUp = reject;
      });
      const logEvent = vi.fn();
      const startCatchUp = vi.fn(() => catchUpBarrier);
      const shutdown = vi.fn(async () => {
        rejectCatchUp(new Error('catch-up cancelled for shutdown'));
      });
      const controller = createCronHostController({
        env: {
          ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
          ORION_HOST_ROLE: 'cron',
          ORION_PROCESS_GENERATION: '42',
          ORION_DB_PATH: '/vault/orion.db',
        },
        emitEvent: vi.fn(),
        logEvent,
        createRuntime: () => ({
          start: vi.fn(),
          startCatchUp,
          processCommand: vi.fn(),
          shutdown,
        }),
      });

      await controller.handleCommand({
        type: 'activate',
        requestId: 'activate-catch-up-error',
        processGeneration: 42,
      });
      await vi.waitFor(() => expect(startCatchUp).toHaveBeenCalledOnce());

      await expect(controller.handleCommand({ type: 'shutdown' })).resolves.toBeDefined();
      expect(shutdown).toHaveBeenCalledOnce();
      expect(logEvent).toHaveBeenCalledWith(
        'Cron post-activation catch-up failed: catch-up cancelled for shutdown',
      );
    });

    it('rejects ordinary prepared commands and shuts down without creating a runtime', async () => {
      const createRuntime = vi.fn();
      const controller = createCronHostController({
        env: {
          ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
          ORION_HOST_ROLE: 'cron',
          ORION_PROCESS_GENERATION: '42',
          ORION_DB_PATH: '/vault/orion.db',
        },
        emitEvent: vi.fn(),
        logEvent: vi.fn(),
        createRuntime,
      });

      await expect(controller.handleCommand({ type: 'sync' })).rejects.toMatchObject({
        code: 'COMMAND_BEFORE_ACTIVATION',
      });
      await controller.handleCommand({ type: 'shutdown' });

      expect(createRuntime).not.toHaveBeenCalled();
    });

    it('tears down a pending runtime when a conflicting activation poisons the gate', async () => {
      let releaseStart!: () => void;
      const startBarrier = new Promise<void>((resolveStart) => {
        releaseStart = resolveStart;
      });
      const shutdown = vi.fn();
      const events: Array<Record<string, unknown>> = [];
      const controller = createCronHostController({
        env: {
          ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
          ORION_HOST_ROLE: 'cron',
          ORION_PROCESS_GENERATION: '42',
          ORION_DB_PATH: '/vault/orion.db',
        },
        emitEvent: (event: Record<string, unknown>) => events.push(event),
        logEvent: vi.fn(),
        createRuntime: () => ({
          start: () => startBarrier,
          processCommand: vi.fn(),
          shutdown,
        }),
      });
      const first = controller.handleCommand({
        type: 'activate',
        requestId: 'activate-first',
        processGeneration: 42,
      });

      await vi.waitFor(() => expect(shutdown).not.toHaveBeenCalled());
      await expect(controller.handleCommand({
        type: 'activate',
        requestId: 'activate-conflict',
        processGeneration: 42,
      })).rejects.toMatchObject({ code: 'ACTIVATION_IDENTITY_CONFLICT' });
      expect(shutdown).toHaveBeenCalledTimes(1);

      releaseStart();
      await first;
      expect(events).toEqual([{
        type: 'ack',
        command: 'activate',
        requestId: 'activate-first',
        ok: false,
        processGeneration: 42,
      }]);
      expect(controller.isActivated()).toBe(false);
      expect(shutdown).toHaveBeenCalledTimes(1);
    });

    it('retains a poisoned runtime handle so failed cleanup can be retried by shutdown', async () => {
      const shutdown = vi
        .fn()
        .mockRejectedValueOnce(new Error('first cleanup failed'))
        .mockResolvedValueOnce(undefined);
      const controller = createCronHostController({
        env: {
          ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
          ORION_HOST_ROLE: 'cron',
          ORION_PROCESS_GENERATION: '42',
          ORION_DB_PATH: '/vault/orion.db',
        },
        emitEvent: vi.fn(),
        logEvent: vi.fn(),
        createRuntime: () => ({
          start: vi.fn(),
          processCommand: vi.fn(),
          shutdown,
        }),
      });
      await controller.handleCommand({
        type: 'activate',
        requestId: 'activate-first',
        processGeneration: 42,
      });

      await expect(controller.handleCommand({
        type: 'activate',
        requestId: 'activate-conflict',
        processGeneration: 42,
      })).rejects.toMatchObject({
        code: 'ACTIVATION_IDENTITY_CONFLICT',
        terminalHostFailure: true,
      });
      expect(shutdown).toHaveBeenCalledTimes(1);

      await controller.handleCommand({ type: 'shutdown' });
      expect(shutdown).toHaveBeenCalledTimes(2);
    });

    it('bounds a nonsettling poisoned-runtime cleanup so the process can force-exit', async () => {
      const shutdown = vi.fn(() => new Promise<void>(() => {}));
      const controller = createCronHostController({
        env: {
          ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
          ORION_HOST_ROLE: 'cron',
          ORION_PROCESS_GENERATION: '42',
          ORION_DB_PATH: '/vault/orion.db',
        },
        emitEvent: vi.fn(),
        logEvent: vi.fn(),
        cleanupTimeoutMs: 5,
        createRuntime: () => ({
          start: vi.fn(),
          processCommand: vi.fn(),
          shutdown,
        }),
      });
      await controller.handleCommand({
        type: 'activate',
        requestId: 'activate-first',
        processGeneration: 42,
      });

      const conflict = controller.handleCommand({
        type: 'activate',
        requestId: 'activate-conflict',
        processGeneration: 42,
      });
      const conflictAssertion = expect(conflict).rejects.toMatchObject({
        code: 'ACTIVATION_IDENTITY_CONFLICT',
        terminalHostFailure: true,
        cleanupFailure: expect.objectContaining({
          code: 'HOST_RUNTIME_CLEANUP_TIMEOUT',
        }),
      });
      await vi.advanceTimersByTimeAsync(5);
      await conflictAssertion;
      expect(shutdown).toHaveBeenCalledTimes(1);
    });

    it('routes cancellation and bridge replies around an in-flight manual run', async () => {
      let releaseRun!: () => void;
      const runBarrier = new Promise<void>((resolveRun) => {
        releaseRun = resolveRun;
      });
      const calls: string[] = [];
      const controller = {
        isActivated: () => true,
        handleCommand: vi.fn(async (command: { type: string }) => {
          calls.push(command.type);
          if (command.type === 'runNow') await runBarrier;
          return { handled: false, response: null };
        }),
      };
      const ingress = createCronCommandIngress({
        controller,
        onTerminalFailure: vi.fn(),
        onCommandFailure: vi.fn(),
      });

      const run = ingress.dispatch({ type: 'runNow', jobId: 'job-1' });
      await vi.waitFor(() => expect(calls).toEqual(['runNow']));
      await ingress.dispatch({ type: 'cancelJob', jobId: 'job-1' });
      await ingress.dispatch({ type: 'invokeMemoryResult', requestId: 'memory-1' });

      expect(calls).toEqual(['runNow', 'cancelJob', 'invokeMemoryResult']);
      releaseRun();
      await run;
    });
  });

  // =========================================================================
  // Timer arming
  // =========================================================================

  describe('armTimer', () => {
    it('delays by MAX_TIMER_DELAY_MS (60s) when no jobs exist', () => {
      // No jobs in DB
      mockStmtGet.mockReturnValue(undefined);

      const service = new CronService({ dbPath: ':memory:' });
      service.armTimer();

      expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
      const delay = setTimeoutSpy.mock.calls[0][1];
      expect(delay).toBe(60_000);
    });

    it('delays by exact milliseconds until the nearest job next_run_at', () => {
      const now = Date.now();
      const thirtySecondsFromNow = new Date(now + 30_000).toISOString();

      // Nearest job is 30s away
      mockStmtGet.mockReturnValue({ next_run_at: thirtySecondsFromNow });

      const service = new CronService({ dbPath: ':memory:' });
      service.armTimer();

      expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
      const delay = setTimeoutSpy.mock.calls[0][1];
      // Allow small tolerance for execution time
      expect(delay).toBeGreaterThanOrEqual(29_900);
      expect(delay).toBeLessThanOrEqual(30_100);
    });

    it('delays by 0 when a job is overdue (next_run_at in the past)', () => {
      const fiveMinutesAgo = new Date(Date.now() - 300_000).toISOString();

      mockStmtGet.mockReturnValue({ next_run_at: fiveMinutesAgo });

      const service = new CronService({ dbPath: ':memory:' });
      service.armTimer();

      expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
      const delay = setTimeoutSpy.mock.calls[0][1];
      expect(delay).toBe(0);
    });

    it('caps delay at MAX_TIMER_DELAY_MS even if job is farther out', () => {
      const twoHoursFromNow = new Date(Date.now() + 7_200_000).toISOString();

      mockStmtGet.mockReturnValue({ next_run_at: twoHoursFromNow });

      const service = new CronService({ dbPath: ':memory:' });
      service.armTimer();

      expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
      const delay = setTimeoutSpy.mock.calls[0][1];
      expect(delay).toBe(60_000);
    });

    it('clears previous timer before arming a new one', () => {
      mockStmtGet.mockReturnValue(undefined);

      const service = new CronService({ dbPath: ':memory:' });
      service.armTimer(); // First arm
      service.armTimer(); // Second arm should clear first

      expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);
      expect(setTimeoutSpy).toHaveBeenCalledTimes(2);
    });

    it('uses setTimeout, not setInterval', () => {
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      mockStmtGet.mockReturnValue(undefined);

      const service = new CronService({ dbPath: ':memory:' });
      service.armTimer();

      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

      setIntervalSpy.mockRestore();
    });
  });

  // =========================================================================
  // onTimer - due job detection and execution
  // =========================================================================

  describe('onTimer', () => {
    it('finds and executes due jobs where next_run_at <= now', async () => {
      const overdueJob = makeJob({ next_run_at: new Date(Date.now() - 1000).toISOString() });
      mockStmtAll.mockReturnValueOnce([overdueJob]); // getDueJobs query

      const service = new CronService({ dbPath: ':memory:' });
      const executeSpy = vi.spyOn(service, 'executeJob').mockResolvedValue(undefined);

      await service.onTimer();

      expect(executeSpy).toHaveBeenCalledTimes(1);
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'job_test_1' }),
      );
    });

    it('executes multiple due jobs sequentially, not in parallel', async () => {
      const job1 = makeJob({ id: 'job_1', next_run_at: new Date(Date.now() - 2000).toISOString() });
      const job2 = makeJob({ id: 'job_2', next_run_at: new Date(Date.now() - 1000).toISOString() });
      mockStmtAll.mockReturnValueOnce([job1, job2]);

      const executionOrder: string[] = [];
      const service = new CronService({ dbPath: ':memory:' });
      vi.spyOn(service, 'executeJob').mockImplementation(async (job: any) => {
        executionOrder.push(job.id);
        // Simulate async work
        await new Promise((r) => setTimeout(r, 10));
      });

      await service.onTimer();

      expect(executionOrder).toEqual(['job_1', 'job_2']);
    });

    it('skips jobs that already have running_at_ms set (in-progress)', async () => {
      const runningJob = makeJob({
        running_at_ms: Date.now() - 5000,
        next_run_at: new Date(Date.now() - 1000).toISOString(),
      });
      // Due jobs query should not return already-running jobs
      mockStmtAll.mockReturnValueOnce([]);

      const service = new CronService({ dbPath: ':memory:' });
      const executeSpy = vi.spyOn(service, 'executeJob').mockResolvedValue(undefined);

      await service.onTimer();

      expect(executeSpy).not.toHaveBeenCalled();
    });

    it('detects stuck jobs exceeding timeout_seconds', async () => {
      const stuckJob = makeJob({
        id: 'job_stuck',
        running_at_ms: Date.now() - 600_000, // Running for 10 minutes
        timeout_seconds: 300, // 5 minute timeout
        next_run_at: new Date(Date.now() - 600_000).toISOString(),
      });
      // First call: getDueJobs (none due since stuck is "running")
      mockStmtAll.mockReturnValueOnce([]);
      // Second call: getStuckJobs
      mockStmtAll.mockReturnValueOnce([stuckJob]);

      const service = new CronService({ dbPath: ':memory:' });
      await service.onTimer();

      // Should have called .run(stuck.id) to clear running_at_ms
      expect(mockStmtRun).toHaveBeenCalledWith('job_stuck');
    });

    it('auto-disables job when consecutive_errors >= max_consecutive_errors', async () => {
      // Make executeIsolated fail so executeJob triggers the error path
      mockExecuteIsolated.mockRejectedValue(new Error('handler failed'));

      const failingJob = makeJob({
        id: 'job_fragile',
        consecutive_errors: 4, // Will become 5 after increment
        max_consecutive_errors: 5,
        next_run_at: new Date(Date.now() - 1000).toISOString(),
      });
      mockStmtAll.mockReturnValueOnce([failingJob]);
      // Stuck jobs query
      mockStmtAll.mockReturnValueOnce([]);

      const service = new CronService({ dbPath: ':memory:' });

      await service.onTimer();

      // Should have disabled the job via .run(job.id)
      expect(mockStmtRun).toHaveBeenCalledWith('job_fragile');
    });

    it('re-arms timer after processing all due jobs', async () => {
      mockStmtAll.mockReturnValueOnce([]); // No due jobs

      const service = new CronService({ dbPath: ':memory:' });
      const armSpy = vi.spyOn(service, 'armTimer');

      await service.onTimer();

      expect(armSpy).toHaveBeenCalledTimes(1);
    });

    it('re-arms timer even if job execution throws', async () => {
      const failJob = makeJob({ next_run_at: new Date(Date.now() - 1000).toISOString() });
      mockStmtAll.mockReturnValueOnce([failJob]);

      const service = new CronService({ dbPath: ':memory:' });
      vi.spyOn(service, 'executeJob').mockRejectedValue(new Error('boom'));
      const armSpy = vi.spyOn(service, 'armTimer');

      await service.onTimer();

      // Timer must re-arm regardless of errors
      expect(armSpy).toHaveBeenCalledTimes(1);
    });

    it('does not execute disabled jobs even if next_run_at is past', async () => {
      // Disabled jobs should be filtered out by the SQL query
      mockStmtAll.mockReturnValueOnce([]);

      const service = new CronService({ dbPath: ':memory:' });
      const executeSpy = vi.spyOn(service, 'executeJob').mockResolvedValue(undefined);

      await service.onTimer();

      expect(executeSpy).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Startup recovery
  // =========================================================================

  describe('startup recovery', () => {
    it('clears stale running_at_ms markers on start', async () => {
      // Simulate jobs left in "running" state from unclean shutdown
      const staleJob = makeJob({
        id: 'job_stale',
        running_at_ms: Date.now() - 120_000,
      });
      mockStmtAll.mockReturnValueOnce([staleJob]); // getRunningJobs

      const service = new CronService({ dbPath: ':memory:' });
      await service.start();

      // Should clear running_at_ms via .run(job.id)
      expect(mockStmtRun).toHaveBeenCalledWith('job_stale');
    });

    it('defers missed jobs until the post-activation catch-up phase', async () => {
      const missedJob = makeJob({
        id: 'job_missed',
        next_run_at: new Date(Date.now() - 60_000).toISOString(), // Missed by 1 minute
        running_at_ms: null,
      });
      // First call: getRunningJobs (none after clear)
      mockStmtAll.mockReturnValueOnce([]);
      // Second call: stale cron_runs (Phase 2 cleanup)
      mockStmtAll.mockReturnValueOnce([]);
      // Third call: getMissedJobs
      mockStmtAll.mockReturnValueOnce([missedJob]);

      const service = new CronService({ dbPath: ':memory:' });
      const executeSpy = vi.spyOn(service, 'executeJob').mockResolvedValue(undefined);

      await service.start();

      expect(executeSpy).not.toHaveBeenCalled();
      await service.startCatchUp();

      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'job_missed' }),
      );
    });

    it('cancels and joins an in-flight catch-up during stop', async () => {
      const service = new CronService({ dbPath: ':memory:' });
      await service.start();
      (service as any)._pendingMissedJobs = [makeJob({ id: 'job_catch_up' })];
      const abortController = new AbortController();
      const executeSpy = vi.spyOn(service, 'executeJob').mockImplementation(async () => {
        (service as any)._runningChildren.set('catch-up-run', {
          abortController,
          aborted: false,
        });
        await new Promise<void>((resolveAbort) => {
          abortController.signal.addEventListener('abort', () => resolveAbort(), { once: true });
        });
      });

      const catchUp = service.startCatchUp();
      await vi.waitFor(() => expect(executeSpy).toHaveBeenCalledOnce());
      await service.stop();
      await catchUp;

      expect(abortController.signal.aborted).toBe(true);
      expect(service.isRunning).toBe(false);
    });

    it('loads all enabled jobs from the database', async () => {
      const jobs = [
        makeJob({ id: 'job_a', enabled: 1 }),
        makeJob({ id: 'job_b', enabled: 1 }),
      ];
      mockStmtAll.mockReturnValueOnce([]); // getRunningJobs
      mockStmtAll.mockReturnValueOnce([]); // stale cron_runs (Phase 2 cleanup)
      mockStmtAll.mockReturnValueOnce([]); // getMissedJobs
      mockStmtAll.mockReturnValueOnce(jobs); // getAllEnabledJobs

      const service = new CronService({ dbPath: ':memory:' });
      await service.start();

      // Should have loaded jobs into memory
      expect(service.jobCount).toBe(2);
    });

    it('recomputes nextRunAt for all jobs on startup', async () => {
      const job = makeJob({
        id: 'job_recompute',
        schedule_kind: 'cron',
        schedule_config: JSON.stringify({ expr: '0 * * * *', tz: 'UTC' }), // every hour
        next_run_at: new Date(Date.now() - 7_200_000).toISOString(), // 2 hours stale
      });
      mockStmtAll.mockReturnValueOnce([]); // getRunningJobs
      mockStmtAll.mockReturnValueOnce([]); // stale cron_runs (Phase 2 cleanup)
      mockStmtAll.mockReturnValueOnce([]); // getMissedJobs
      mockStmtAll.mockReturnValueOnce([job]); // getAllEnabledJobs

      const service = new CronService({ dbPath: ':memory:' });
      await service.start();

      // Should have updated next_run_at via .run(nextRunAt, job.id)
      const recomputeCall = mockStmtRun.mock.calls.find(
        (call: any[]) => call[1] === 'job_recompute' && typeof call[0] === 'string',
      );
      expect(recomputeCall).toBeDefined();
    });

    it('arms timer after recovery completes', async () => {
      mockStmtAll.mockReturnValue([]); // All queries return empty

      const service = new CronService({ dbPath: ':memory:' });
      const armSpy = vi.spyOn(service, 'armTimer');

      await service.start();

      expect(armSpy).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // Command processing (stdin protocol)
  // =========================================================================

  describe('command processing', () => {
    it('handles shutdown command: stops timer, closes DB, signals exit', async () => {
      const service = new CronService({ dbPath: ':memory:' });
      // Arm a timer first so we can verify it gets cleared
      service.armTimer();

      const result = await service.processCommand({ type: 'shutdown' });

      expect(result).toEqual({ type: 'ack', command: 'shutdown' });
      expect(clearTimeoutSpy).toHaveBeenCalled();
    });

    it('handles sync command by re-arming timer', async () => {
      const service = new CronService({ dbPath: ':memory:' });
      const armSpy = vi.spyOn(service, 'armTimer');

      await service.processCommand({ type: 'sync' });

      expect(armSpy).toHaveBeenCalledTimes(1);
    });

    it('handles runNow command: fetches job by ID and executes immediately', async () => {
      const job = makeJob({ id: 'job_run_now' });
      mockStmtGet.mockReturnValueOnce(job);

      const service = new CronService({ dbPath: ':memory:' });
      const executeSpy = vi.spyOn(service, 'executeJob').mockResolvedValue(undefined);

      await service.processCommand({ type: 'runNow', jobId: 'job_run_now' });

      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'job_run_now' }),
      );
    });

    it('runNow returns error if job not found', async () => {
      mockStmtGet.mockReturnValueOnce(undefined);

      const service = new CronService({ dbPath: ':memory:' });

      const result = await service.processCommand({
        type: 'runNow',
        jobId: 'nonexistent',
      });

      expect(result).toEqual(
        expect.objectContaining({ type: 'error', message: expect.stringContaining('not found') }),
      );
    });

    it('rejects unknown command types', async () => {
      const service = new CronService({ dbPath: ':memory:' });

      const result = await service.processCommand({ type: 'dance' });

      expect(result).toEqual(
        expect.objectContaining({ type: 'error', message: expect.stringContaining('unknown') }),
      );
    });
  });

  // =========================================================================
  // Job execution
  // =========================================================================

  describe('executeJob', () => {
    it('sets running_at_ms before execution', async () => {
      const job = makeJob({ id: 'job_exec' });

      const service = new CronService({ dbPath: ':memory:' });
      // We need the real executeJob, so don't mock it -- but we need to mock the handler
      // Since handler invocation is internal, we just test that DB was updated
      mockStmtGet.mockReturnValue(job);

      // executeJob should set running_at_ms
      try {
        await service.executeJob(job);
      } catch {
        // Handler will fail since it doesn't exist yet - that's fine
      }

      // .run(now, job.id) - first arg is a number (timestamp), second is job id
      const markRunningCall = mockStmtRun.mock.calls.find(
        (call: any[]) => typeof call[0] === 'number' && call[1] === 'job_exec',
      );
      expect(markRunningCall).toBeDefined();
    });

    it('clears running_at_ms after successful execution', async () => {
      const job = makeJob({ id: 'job_success' });

      const service = new CronService({ dbPath: ':memory:' });

      await service.executeJob(job);

      // Success path: .run('ok', durationMs, startedAtIso, nextRunAt, job.id)
      const clearCall = mockStmtRun.mock.calls.find(
        (call: any[]) => call[0] === 'ok' && call[4] === 'job_success',
      );
      expect(clearCall).toBeDefined();
    });

    it('increments consecutive_errors on failure', async () => {
      mockExecuteIsolated.mockRejectedValue(new Error('execution failed'));
      const job = makeJob({ id: 'job_fail', consecutive_errors: 2 });

      const service = new CronService({ dbPath: ':memory:' });

      // Force handler to throw
      try {
        await service.executeJob(job);
      } catch {
        // Expected — executeJob re-throws
      }

      // Error path: .run(newErrors, 'error', errorMsg, durationMs, startedAtIso, nextRunAt, job.id)
      const errorCall = mockStmtRun.mock.calls.find(
        (call: any[]) => call[0] === 3 && call[1] === 'error' && call[6] === 'job_fail',
      );
      expect(errorCall).toBeDefined();
    });

    it('resets consecutive_errors to 0 on success', async () => {
      const job = makeJob({ id: 'job_recover', consecutive_errors: 3 });

      const service = new CronService({ dbPath: ':memory:' });

      await service.executeJob(job);

      // Success path: .run('ok', durationMs, startedAtIso, nextRunAt, job.id)
      const successCall = mockStmtRun.mock.calls.find(
        (call: any[]) => call[0] === 'ok' && call[4] === 'job_recover',
      );
      expect(successCall).toBeDefined();
    });

    it('records run in history table', async () => {
      const job = makeJob({ id: 'job_history' });

      const service = new CronService({ dbPath: ':memory:' });

      await service.executeJob(job);

      // Should insert into cron_runs table
      expect(mockDbPrepare).toHaveBeenCalledWith(
        expect.stringContaining('cron_runs'),
      );
    });

    it('advances next_run_at based on schedule_config after execution', async () => {
      const job = makeJob({
        id: 'job_advance',
        schedule_kind: 'cron',
        schedule_config: JSON.stringify({ expr: '*/5 * * * *', tz: 'UTC' }),
        next_run_at: new Date(Date.now() - 1000).toISOString(),
      });

      const service = new CronService({ dbPath: ':memory:' });

      await service.executeJob(job);

      // Success path: .run('ok', durationMs, startedAtIso, nextRunAt, job.id)
      // nextRunAt is call[3], job.id is call[4]
      const updateCall = mockStmtRun.mock.calls.find(
        (call: any[]) =>
          call[0] === 'ok' &&
          call[4] === 'job_advance' &&
          typeof call[3] === 'string' &&
          new Date(call[3]).getTime() > Date.now(),
      );
      expect(updateCall).toBeDefined();
    });
  });

  // =========================================================================
  // Run history cleanup
  // =========================================================================

  describe('run history cleanup', () => {
    it('prunes old run records every 100th tick', async () => {
      const service = new CronService({ dbPath: ':memory:' });
      vi.spyOn(service, 'executeJob').mockResolvedValue(undefined);
      mockStmtAll.mockReturnValue([]); // No due jobs each tick

      // Simulate 100 ticks
      for (let i = 0; i < 100; i++) {
        await service.onTimer();
      }

      // Should have called prune at tick 100
      expect(mockDbPrepare).toHaveBeenCalledWith(
        expect.stringContaining('DELETE'),
      );
    });

    it('does not prune on non-100th ticks', async () => {
      const service = new CronService({ dbPath: ':memory:' });
      mockStmtAll.mockReturnValue([]);

      // Simulate 99 ticks
      for (let i = 0; i < 99; i++) {
        await service.onTimer();
      }

      // DELETE should not have been called for pruning
      const deleteCalls = mockDbPrepare.mock.calls.filter(
        (call: any[]) => typeof call[0] === 'string' && call[0].includes('DELETE'),
      );
      expect(deleteCalls.length).toBe(0);
    });
  });

  // =========================================================================
  // Edge cases
  // =========================================================================

  describe('edge cases', () => {
    it('handles empty database gracefully on startup', async () => {
      mockStmtAll.mockReturnValue([]);
      mockStmtGet.mockReturnValue(undefined);

      const service = new CronService({ dbPath: ':memory:' });

      // Should not throw
      await expect(service.start()).resolves.not.toThrow();
    });

    it('handles DB errors during onTimer without crashing', async () => {
      mockStmtAll.mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });

      const service = new CronService({ dbPath: ':memory:' });
      const armSpy = vi.spyOn(service, 'armTimer');

      // Should not throw, should still re-arm
      await service.onTimer();

      expect(armSpy).toHaveBeenCalledTimes(1);
    });

    it('tick counter persists across onTimer calls', async () => {
      const service = new CronService({ dbPath: ':memory:' });
      mockStmtAll.mockReturnValue([]);

      await service.onTimer();
      await service.onTimer();
      await service.onTimer();

      expect(service.tickCount).toBe(3);
    });

    it('multiple rapid sync commands do not cause timer thrashing', async () => {
      const service = new CronService({ dbPath: ':memory:' });

      await service.processCommand({ type: 'sync' });
      await service.processCommand({ type: 'sync' });
      await service.processCommand({ type: 'sync' });

      // Each sync should clear previous timer before arming
      // Net: 3 arms, at least 2 clears
      expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });
});
