// @vitest-environment node
/**
 * Stale Run Cleanup Tests
 *
 * Tests for Phase 2 of the Automation Dashboard Remaining plan:
 * - On cron-service startup, runs stuck as 'running' for >15min are marked 'error'
 * - On each timer tick, stale runs are auto-marked as 'error'
 * - Runs younger than 15min are NOT marked as error
 * - completed_at and error message are set correctly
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

function createService() {
  return new CronService({ dbPath: ':memory:' });
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Stale Run Cleanup', () => {
  let service: InstanceType<typeof CronService>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-19T12:00:00Z'));
    mockStmtAll.mockReturnValue([]);
    mockStmtGet.mockReturnValue(undefined);
    service = createService();
  });

  afterEach(() => {
    service.stop();
    vi.useRealTimers();
  });

  // =========================================================================
  // Startup cleanup
  // =========================================================================

  describe('marks stale runs as error on startup', () => {
    it('marks runs older than 15min as error on startup', async () => {
      // A stale run that started 20 minutes ago
      const staleRun = {
        id: 'run_stale_001',
        job_id: 'cjob_001',
        started_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      };

      let callCount = 0;
      mockStmtAll.mockImplementation((arg?: string) => {
        callCount++;
        // Call 1: running_at_ms jobs (existing start() logic)
        if (callCount === 1) return [];
        // Call 2: stale cron_runs query (our new code)
        if (callCount === 2) return [staleRun];
        // Call 3: missed jobs
        if (callCount === 3) return [];
        // Call 4: all enabled jobs
        if (callCount === 4) return [];
        return [];
      });

      await service.start();

      // Verify an UPDATE was called to mark the stale run as error
      const prepareCalls = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0]) as string[];
      const hasStaleRunUpdate = prepareCalls.some(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('UPDATE cron_runs') &&
          sql.includes("status = 'error'") &&
          sql.includes('Stale'),
      );
      expect(hasStaleRunUpdate).toBe(true);

      // Verify the run() was called with the correct run id
      const runCallsWithRunId = mockStmtRun.mock.calls.filter((call: unknown[]) =>
        call.includes('run_stale_001'),
      );
      expect(runCallsWithRunId.length).toBeGreaterThan(0);
    });

    it('does not mark runs younger than 15min on startup', async () => {
      // A fresh run that started 5 minutes ago (should NOT be cleaned)
      const freshRun = {
        id: 'run_fresh_001',
        job_id: 'cjob_002',
        started_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      };

      let callCount = 0;
      mockStmtAll.mockImplementation(() => {
        callCount++;
        // The stale runs query should use a threshold, so fresh runs
        // won't be returned by the WHERE clause
        if (callCount === 1) return []; // running_at_ms jobs
        if (callCount === 2) return []; // stale runs: empty because our fresh run doesn't match threshold
        if (callCount === 3) return []; // missed jobs
        if (callCount === 4) return []; // all enabled jobs
        return [];
      });

      await service.start();

      // The stale run SELECT should use a threshold that excludes fresh runs
      const prepareCalls = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0]) as string[];
      const staleSelectCalls = prepareCalls.filter(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('cron_runs') &&
          sql.includes("status = 'running'") &&
          sql.includes('started_at'),
      );
      // The query should exist (it's the SELECT for stale runs)
      expect(staleSelectCalls.length).toBeGreaterThan(0);

      // No runs should have been updated since none matched the threshold
      const updateCalls = prepareCalls.filter(
        (sql: string) =>
          typeof sql === 'string' && sql.includes('UPDATE cron_runs') && sql.includes('Stale'),
      );
      // If staleRuns array is empty, no UPDATE calls for individual runs
      const runCallsWithFreshId = mockStmtRun.mock.calls.filter((call: unknown[]) =>
        call.includes('run_fresh_001'),
      );
      expect(runCallsWithFreshId.length).toBe(0);
    });

    it('sets completed_at and error message on stale runs during startup', async () => {
      const staleRun = {
        id: 'run_stale_002',
        job_id: 'cjob_003',
        started_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      };

      let callCount = 0;
      mockStmtAll.mockImplementation(() => {
        callCount++;
        if (callCount === 1) return []; // running_at_ms jobs
        if (callCount === 2) return [staleRun]; // stale cron_runs
        if (callCount === 3) return []; // missed jobs
        if (callCount === 4) return []; // all enabled jobs
        return [];
      });

      await service.start();

      // Find the UPDATE call for the stale run
      const prepareCalls = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0]) as string[];
      const staleUpdateSql = prepareCalls.find(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('UPDATE cron_runs') &&
          sql.includes('completed_at') &&
          sql.includes('Stale'),
      );
      expect(staleUpdateSql).toBeDefined();

      // The UPDATE should set both completed_at and error
      expect(staleUpdateSql).toContain('completed_at');
      expect(staleUpdateSql).toContain('error');
      expect(staleUpdateSql).toContain("status = 'error'");
    });
  });

  // =========================================================================
  // Timer tick cleanup
  // =========================================================================

  describe('marks stale runs as error on timer tick', () => {
    // The tick sweep is per-job: SELECT running runs (joined to cron_jobs for
    // timeout_seconds), threshold = max(15min, timeout_seconds * 1.5), then a
    // per-row UPDATE. Install a prepare implementation that feeds ONLY the
    // running-runs SELECT.
    function installRunningRuns(rows: Array<Record<string, unknown>>) {
      mockDbPrepare.mockImplementation((sql: string) => ({
        all: () => (typeof sql === 'string' && sql.includes('FROM cron_runs r') ? rows : []),
        run: mockStmtRun,
        get: mockStmtGet,
      }));
    }

    afterEach(() => {
      // Restore the shared default stmt so other describes are unaffected.
      mockDbPrepare.mockImplementation(() => ({
        all: mockStmtAll,
        run: mockStmtRun,
        get: mockStmtGet,
      }));
    });

    it('marks runs past their per-job threshold as error on timer tick', async () => {
      installRunningRuns([
        {
          id: 'run_stale_tick',
          started_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
          timeout_seconds: 600, // threshold = max(15min, 600s*1.5) → 15min
        },
      ]);

      await service.onTimer();

      const prepareCalls = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0]) as string[];
      const staleUpdateSql = prepareCalls.find(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('UPDATE cron_runs') &&
          sql.includes("status = 'error'") &&
          sql.includes("status = 'running'"),
      );
      expect(staleUpdateSql).toBeDefined();
      expect(staleUpdateSql).toContain('Stale');
      const markedStale = mockStmtRun.mock.calls.some((call: unknown[]) =>
        call.includes('run_stale_tick'),
      );
      expect(markedStale).toBe(true);
    });

    it('does NOT mark runs younger than their threshold', async () => {
      installRunningRuns([
        {
          id: 'run_young',
          started_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
          timeout_seconds: 600,
        },
      ]);

      await service.onTimer();

      const markedStale = mockStmtRun.mock.calls.some((call: unknown[]) =>
        call.includes('run_young'),
      );
      expect(markedStale).toBe(false);
    });

    it('respects long per-job timeouts (dream-cycle 900s regression)', async () => {
      // 20 min elapsed, but timeout_seconds=900 → threshold = 900*1.5 = 22.5min.
      // The old fixed 15-min sweep mislabeled this run as stale mid-execution.
      installRunningRuns([
        {
          id: 'run_dream_cycle',
          started_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
          timeout_seconds: 900,
        },
      ]);

      await service.onTimer();

      const markedStale = mockStmtRun.mock.calls.some((call: unknown[]) =>
        call.includes('run_dream_cycle'),
      );
      expect(markedStale).toBe(false);
    });

    it('timer tick cleanup runs after stuck job detection', async () => {
      installRunningRuns([]);

      await service.onTimer();

      const prepareCalls = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0]) as string[];

      // Stuck job detection queries cron_jobs WHERE running_at_ms IS NOT NULL
      const stuckJobIdx = prepareCalls.findIndex(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('cron_jobs') &&
          sql.includes('running_at_ms IS NOT NULL'),
      );

      // Stale run sweep SELECTs running runs joined to cron_jobs
      const staleSweepIdx = prepareCalls.findIndex(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('FROM cron_runs r') &&
          sql.includes("status = 'running'"),
      );

      expect(stuckJobIdx).toBeGreaterThanOrEqual(0);
      expect(staleSweepIdx).toBeGreaterThanOrEqual(0);
      // Stale sweep should come AFTER stuck job detection
      expect(staleSweepIdx).toBeGreaterThan(stuckJobIdx);
    });
  });
});
