// @vitest-environment node
/**
 * Cron Service Bug Fix Tests
 *
 * Tests for 4 specific fixes in cron-service.mjs:
 * - Task 2: computeNextRunAt rewrite (schedule_config instead of cron_expr)
 * - Task 3: SQL .run() positional parameter fixes
 * - Task 5: Exponential backoff on job errors
 * - Task 7: Per-job run limit cleanup (keep newest 100 per job)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve as pathResolve } from 'path';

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
  executeIsolated: mockExecuteIsolated,
  // IMPL-000b: buildSystemPromptForJob now returns a plain string
  buildSystemPromptForJob: vi.fn().mockReturnValue(''),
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
    id: 'cjob_fix_001',
    name: 'Fix Test Job',
    enabled: 1,
    schedule_kind: 'every',
    schedule_config: JSON.stringify({ everyMs: 3_600_000 }),
    payload: JSON.stringify({ message: 'test', model: 'claude-sonnet-4-5-20250929' }),
    cron_expr: null,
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

function createService() {
  return new CronService({ dbPath: ':memory:' });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('CronService Bug Fixes', () => {
  let service: InstanceType<typeof CronService>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-15T12:00:00Z'));
    mockStmtAll.mockReturnValue([]);
    mockStmtGet.mockReturnValue(undefined);
    mockExecuteIsolated.mockResolvedValue({
      sessionId: 'sess_mock',
      costUsd: 0.01,
      inputTokens: 500,
      outputTokens: 200,
    });
    service = createService();
  });

  describe('user-skill path parity', () => {
    it('caches canonical vault .orion/skills for cron, never bare vault skills', () => {
      const testRoot = mkdtempSync(join(tmpdir(), 'cron-skill-path-parity-'));
      const orionDir = join(testRoot, 'orion');
      const vaultRoot = join(testRoot, 'vault');
      mkdirSync(join(orionDir, 'prompts', 'skills'), { recursive: true });
      mkdirSync(join(vaultRoot, '.orion', 'skills'), { recursive: true });
      mkdirSync(join(vaultRoot, 'skills'), { recursive: true });

      const prevProjectDir = process.env.CLAUDE_PROJECT_DIR;
      const prevVaultRoot = process.env.ORION_VAULT_ROOT;
      process.env.CLAUDE_PROJECT_DIR = orionDir;
      process.env.ORION_VAULT_ROOT = vaultRoot;

      let scopedService: InstanceType<typeof CronService> | null = null;
      try {
        scopedService = createService();
        const skillsPaths = (scopedService as any)._skillsPaths as string[];
        expect(skillsPaths).toContain(pathResolve(join(orionDir, 'prompts', 'skills')));
        expect(skillsPaths).toContain(pathResolve(join(vaultRoot, '.orion', 'skills')));
        expect(skillsPaths).not.toContain(pathResolve(join(vaultRoot, 'skills')));
      } finally {
        scopedService?.stop();
        if (prevProjectDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
        else process.env.CLAUDE_PROJECT_DIR = prevProjectDir;
        if (prevVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT;
        else process.env.ORION_VAULT_ROOT = prevVaultRoot;
        rmSync(testRoot, { recursive: true, force: true });
      }
    });
  });

  afterEach(() => {
    service.stop();
    vi.useRealTimers();
  });

  // =========================================================================
  // Task 2: computeNextRunAt rewrite
  // =========================================================================

  describe('Task 2: computeNextRunAt handles schedule_config', () => {
    it('handles schedule_kind "every" with everyMs', async () => {
      const job = makeJob({
        schedule_kind: 'every',
        schedule_config: JSON.stringify({ everyMs: 3_600_000 }), // 1 hour
      });

      await service.executeJob(job);

      // After successful execution, the next_run_at in the UPDATE should be ~1 hour from now
      const updateCalls = mockDbPrepare.mock.calls
        .map((c) => c[0])
        .filter(
          (sql: string) =>
            typeof sql === 'string' &&
            sql.includes('UPDATE cron_jobs') &&
            sql.includes('next_run_at'),
        );
      expect(updateCalls.length).toBeGreaterThan(0);
    });

    it('handles schedule_kind "at" with future time', async () => {
      const futureTime = '2026-03-01T09:00:00Z';
      const job = makeJob({
        schedule_kind: 'at',
        schedule_config: JSON.stringify({ at: futureTime }),
      });

      await service.executeJob(job);

      // The success UPDATE should contain the "at" time as next_run_at
      // We check the positional params passed to .run()
      const runCalls = mockStmtRun.mock.calls;
      const hasNextRunAtUpdate = runCalls.some((call: unknown[]) =>
        call.some((arg) => arg === futureTime),
      );
      expect(hasNextRunAtUpdate).toBe(true);
    });

    it('completes one-shot "at" jobs with past time — disables instead of re-arming', async () => {
      const pastTime = '2026-01-01T09:00:00Z';
      const job = makeJob({
        schedule_kind: 'at',
        schedule_config: JSON.stringify({ at: pastTime }),
        delete_after_run: 0,
      });

      await service.executeJob(job);

      // computeNextRunAt returns null for a past 'at' time. The old behavior
      // fell back to now+60s, which re-fired the one-shot forever. Now the
      // job must be disabled and NOT re-armed.
      const runCalls = mockStmtRun.mock.calls;
      const hasMaxDelayFallback = runCalls.some((call: unknown[]) =>
        call.some((arg) => {
          if (typeof arg !== 'string') return false;
          try {
            const t = new Date(arg).getTime();
            const now = Date.now();
            return Math.abs(t - (now + 60_000)) < 2000;
          } catch {
            return false;
          }
        }),
      );
      expect(hasMaxDelayFallback).toBe(false);

      const disableSql = mockDbPrepare.mock.calls
        .map((c) => c[0])
        .find((sql: string) => typeof sql === 'string' && sql.includes('SET enabled = 0'));
      expect(disableSql).toBeDefined();
      expect(mockNotifier.jobAutoDisabled).toHaveBeenCalledWith(
        expect.objectContaining({ id: job.id }),
        'One-shot schedule completed',
      );
    });

    it('deletes one-shot "at" jobs with delete_after_run=1 after completion', async () => {
      const job = makeJob({
        schedule_kind: 'at',
        schedule_config: JSON.stringify({ at: '2026-01-01T09:00:00Z' }),
        delete_after_run: 1,
      });

      await service.executeJob(job);

      const deleteSql = mockDbPrepare.mock.calls
        .map((c) => c[0])
        .find((sql: string) => typeof sql === 'string' && sql.startsWith('DELETE FROM cron_jobs'));
      expect(deleteSql).toBeDefined();
      expect(mockNotifier.jobAutoDisabled).not.toHaveBeenCalled();
    });

    it('records Pi timeout results as failures with status timeout (backoff + counter)', async () => {
      mockExecuteIsolated.mockResolvedValue({
        sessionId: null,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        responseText: '',
        status: 'timeout',
        error: 'Pi path exceeded 120000ms (effort=low)',
      });
      const job = makeJob({ consecutive_errors: 2 });

      await expect(service.executeJob(job)).rejects.toThrow('Pi path exceeded');

      // Failure UPDATE must carry status 'timeout' and the incremented counter
      const timeoutRun = mockStmtRun.mock.calls.find(
        (call: unknown[]) => call.includes('timeout') && call.includes(3),
      );
      expect(timeoutRun).toBeDefined();
      expect(mockNotifier.jobFailed).toHaveBeenCalled();
      expect(mockNotifier.jobCompleted).not.toHaveBeenCalled();
    });

    it('handles schedule_kind "cron" with expression and timezone', async () => {
      const job = makeJob({
        schedule_kind: 'cron',
        schedule_config: JSON.stringify({ expr: '*/15 * * * *', tz: 'UTC' }),
      });

      await service.executeJob(job);

      // Should have computed next_run_at based on cron expression
      const runCalls = mockStmtRun.mock.calls;
      // At least one call should contain an ISO date string for next_run_at
      const hasIsoDate = runCalls.some((call: unknown[]) =>
        call.some(
          (arg) => typeof arg === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(arg),
        ),
      );
      expect(hasIsoDate).toBe(true);
    });

    it('enforces 5-minute minimum interval for "every" schedule', async () => {
      const job = makeJob({
        schedule_kind: 'every',
        schedule_config: JSON.stringify({ everyMs: 60_000 }), // 1 min (too small)
      });

      await service.executeJob(job);

      // next_run_at should be ~5 minutes from now, not 1 minute
      const runCalls = mockStmtRun.mock.calls;
      const hasMinInterval = runCalls.some((call: unknown[]) =>
        call.some((arg) => {
          if (typeof arg !== 'string') return false;
          try {
            const t = new Date(arg).getTime();
            const now = Date.now();
            // Should be approximately now + 300000ms (5 min), not now + 60000 (1 min)
            return Math.abs(t - (now + 300_000)) < 2000;
          } catch {
            return false;
          }
        }),
      );
      expect(hasMinInterval).toBe(true);
    });

    it('falls back to MAX_TIMER_DELAY_MS when schedule_config is invalid JSON', async () => {
      const job = makeJob({
        schedule_kind: 'every',
        schedule_config: 'not-json{{{',
      });

      await service.executeJob(job);

      // computeNextRunAt returns null for invalid JSON
      // Should fall back to MAX_TIMER_DELAY_MS from now
      const runCalls = mockStmtRun.mock.calls;
      const hasFallback = runCalls.some((call: unknown[]) =>
        call.some((arg) => {
          if (typeof arg !== 'string') return false;
          try {
            const t = new Date(arg).getTime();
            const now = Date.now();
            return Math.abs(t - (now + 60_000)) < 2000;
          } catch {
            return false;
          }
        }),
      );
      expect(hasFallback).toBe(true);
    });
  });

  // =========================================================================
  // Task 3: SQL .run() positional parameter fixes
  // =========================================================================

  describe('Task 3: SQL .run() uses positional params, not objects', () => {
    it('executeJob calls .run() with positional args, never with objects', async () => {
      const job = makeJob();

      await service.executeJob(job);

      // Every call to .run() should use positional args, not objects
      for (const call of mockStmtRun.mock.calls) {
        for (const arg of call) {
          if (arg !== null && arg !== undefined) {
            // None of the arguments should be a plain object with named properties
            // (Positional args are strings, numbers, or null)
            expect(typeof arg).not.toBe('object');
          }
        }
      }
    });

    it('mark-as-running UPDATE passes (now, job.id) positionally', async () => {
      const job = makeJob({ id: 'cjob_pos_001' });

      await service.executeJob(job);

      // The first .run() call should be the mark-as-running UPDATE
      // SQL: UPDATE cron_jobs SET running_at_ms = ? WHERE id = ?
      // Args should be: (now_ms, job.id)
      const firstRun = mockStmtRun.mock.calls[0];
      expect(firstRun).toBeDefined();
      expect(typeof firstRun[0]).toBe('number'); // running_at_ms timestamp
      expect(firstRun[1]).toBe('cjob_pos_001'); // job id
    });

    it('INSERT cron_runs uses positional params with 5 values including id and status', async () => {
      const job = makeJob({ id: 'cjob_pos_002' });

      await service.executeJob(job);

      // Find the INSERT INTO cron_runs call
      const insertCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' && (c[0] as string).includes('INSERT INTO cron_runs'),
      );
      expect(insertCalls.length).toBe(1);

      // The SQL should include id, job_id, started_at, status, created_at
      const insertSql = insertCalls[0][0] as string;
      expect(insertSql).toContain('id');
      expect(insertSql).toContain('job_id');
      expect(insertSql).toContain('started_at');
      expect(insertSql).toContain('status');
      expect(insertSql).toContain('created_at');

      // The .run() call for this INSERT should have 5 positional args
      // We find the run() call that happens right after this prepare()
      const prepareIdx = mockDbPrepare.mock.calls.indexOf(insertCalls[0]);
      const runCall = mockStmtRun.mock.calls[1]; // second run() call (after mark-as-running)
      expect(runCall.length).toBe(5);
      // First arg should be a UUID string
      expect(typeof runCall[0]).toBe('string');
      expect(runCall[0]).toMatch(/^[0-9a-f-]{36}$/); // UUID format
      expect(runCall[1]).toBe('cjob_pos_002'); // job_id
      expect(typeof runCall[2]).toBe('string'); // started_at ISO
      expect(runCall[3]).toBe('running'); // status
      expect(typeof runCall[4]).toBe('string'); // created_at ISO
    });

    it('success UPDATE cron_jobs uses 5 positional params', async () => {
      const job = makeJob({ id: 'cjob_pos_003' });

      await service.executeJob(job);

      // Find the success UPDATE cron_jobs call (has last_status, last_duration_ms, etc.)
      const successUpdateCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('UPDATE cron_jobs') &&
          (c[0] as string).includes('last_status'),
      );
      expect(successUpdateCalls.length).toBe(1);

      // The .run() for this should have positional params matching the ? placeholders
      // SQL: UPDATE cron_jobs SET running_at_ms = NULL, consecutive_errors = 0, last_status = ?, last_duration_ms = ?, last_run_at = ?, next_run_at = ? WHERE id = ?
      // Args: ('ok', durationMs, startedAtIso, nextRunAt, job.id)
      const runCall = mockStmtRun.mock.calls[2]; // third run() call
      expect(runCall.length).toBe(5);
      expect(runCall[0]).toBe('ok'); // last_status
      expect(typeof runCall[1]).toBe('number'); // last_duration_ms
      expect(typeof runCall[2]).toBe('string'); // last_run_at ISO
      expect(typeof runCall[3]).toBe('string'); // next_run_at ISO
      expect(runCall[4]).toBe('cjob_pos_003'); // id
    });

    it('success UPDATE cron_runs uses 11 positional params', async () => {
      const job = makeJob({ id: 'cjob_pos_004' });

      await service.executeJob(job);

      // Find the success UPDATE cron_runs call
      const updateRunCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('UPDATE cron_runs') &&
          (c[0] as string).includes('sdk_session_id'),
      );
      expect(updateRunCalls.length).toBe(1);

      // Args: (completedAt, 'ok', durationMs, sessionId, inputTokens, outputTokens, costUsd, summary, eventsJsonlPath, job.id, startedAtIso)
      const runCall = mockStmtRun.mock.calls[3]; // fourth run() call
      expect(runCall.length).toBe(11);
      expect(typeof runCall[0]).toBe('string'); // completed_at
      expect(runCall[1]).toBe('ok'); // status
      expect(typeof runCall[2]).toBe('number'); // duration_ms
      expect(runCall[3]).toBe('sess_mock'); // sdk_session_id
      expect(runCall[4]).toBe(500); // input_tokens
      expect(runCall[5]).toBe(200); // output_tokens
      expect(typeof runCall[6]).toBe('string'); // cost_usd (stringified)
      // runCall[7] is summary (responseText || null)
      // runCall[8] is events_jsonl_path (IMPL-4 — Pi executor only; null on Claude path)
      expect(runCall[9]).toBe('cjob_pos_004'); // job_id
      expect(typeof runCall[10]).toBe('string'); // started_at
    });

    it('error path UPDATE cron_jobs uses 7 positional params', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('test error'));
      const job = makeJob({ id: 'cjob_pos_005', consecutive_errors: 1 });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      // Find the error UPDATE cron_jobs call (has consecutive_errors, last_error)
      const errorUpdateCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('UPDATE cron_jobs') &&
          (c[0] as string).includes('last_error'),
      );
      expect(errorUpdateCalls.length).toBe(1);

      // Args: (newErrors, 'error', errorMsg, durationMs, startedAtIso, nextRunAt, job.id)
      const runCall = mockStmtRun.mock.calls[2]; // third run() call
      expect(runCall.length).toBe(7);
      expect(runCall[0]).toBe(2); // consecutive_errors (1 + 1)
      expect(runCall[1]).toBe('error'); // last_status
      expect(runCall[2]).toBe('test error'); // last_error
      expect(typeof runCall[3]).toBe('number'); // last_duration_ms
      expect(typeof runCall[4]).toBe('string'); // last_run_at
      expect(typeof runCall[5]).toBe('string'); // next_run_at
      expect(runCall[6]).toBe('cjob_pos_005'); // id
    });

    it('error path UPDATE cron_runs uses 7 positional params', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('test error 2'));
      const job = makeJob({ id: 'cjob_pos_006', consecutive_errors: 0 });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      // Find the error UPDATE cron_runs call (has error column)
      const errorRunCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('UPDATE cron_runs') &&
          (c[0] as string).includes('error'),
      );
      expect(errorRunCalls.length).toBe(1);

      // Args: (completedAt, 'error', durationMs, errorMsg, eventsJsonlPath, job.id, startedAtIso)
      const runCall = mockStmtRun.mock.calls[3]; // fourth run() call
      expect(runCall.length).toBe(7);
      expect(typeof runCall[0]).toBe('string'); // completed_at
      expect(runCall[1]).toBe('error'); // status
      expect(typeof runCall[2]).toBe('number'); // duration_ms
      expect(runCall[3]).toBe('test error 2'); // error message
      // runCall[4] is events_jsonl_path (IMPL-4 — Pi executor only; null on Claude path)
      expect(runCall[5]).toBe('cjob_pos_006'); // job_id
      expect(typeof runCall[6]).toBe('string'); // started_at
    });

    it('auto-disable .run() uses positional param (job.id)', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('fatal'));
      const job = makeJob({
        id: 'cjob_pos_007',
        consecutive_errors: 9,
        max_consecutive_errors: 10,
      });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      // Find the auto-disable UPDATE call
      const disableCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' && (c[0] as string).includes('UPDATE cron_jobs SET enabled = 0'),
      );
      expect(disableCalls.length).toBe(1);

      // The .run() for disable should pass just the job id
      // Find the corresponding run call (it's the one after the error updates)
      const allRunCalls = mockStmtRun.mock.calls;
      const disableRunCall = allRunCalls[allRunCalls.length - 1]; // last run call
      expect(disableRunCall).toEqual(['cjob_pos_007']);
    });

    it('stuck job clear .run() passes just job.id', async () => {
      const stuckJob = makeJob({
        id: 'cjob_stuck_001',
        running_at_ms: Date.now() - 700_000,
        timeout_seconds: 600,
      });

      let callCount = 0;
      mockStmtAll.mockImplementation(() => {
        callCount++;
        if (callCount === 1) return []; // due jobs
        if (callCount === 2) return [stuckJob]; // stuck jobs
        return [];
      });

      await service.onTimer();

      // The stuck job clear should call .run(stuck.id)
      expect(mockStmtRun).toHaveBeenCalledWith('cjob_stuck_001');
    });

    it('start() stale clear .run() passes just job.id', async () => {
      const staleJob = makeJob({
        id: 'cjob_stale_001',
        running_at_ms: Date.now() - 120_000,
      });

      let callCount = 0;
      mockStmtAll.mockImplementation(() => {
        callCount++;
        if (callCount === 1) return [staleJob]; // running jobs
        if (callCount === 2) return []; // stale cron_runs (Phase 2 cleanup)
        if (callCount === 3) return []; // missed jobs
        if (callCount === 4) return []; // all enabled
        return [];
      });

      await service.start();

      // The stale clear should call .run(job.id)
      expect(mockStmtRun).toHaveBeenCalledWith('cjob_stale_001');
    });

    it('start() recompute next_run_at .run() passes (nextRunAt, job.id)', async () => {
      const job = makeJob({
        id: 'cjob_recompute_001',
        schedule_kind: 'every',
        schedule_config: JSON.stringify({ everyMs: 3_600_000 }),
      });

      let callCount = 0;
      mockStmtAll.mockImplementation(() => {
        callCount++;
        if (callCount === 1) return []; // running jobs
        if (callCount === 2) return []; // stale cron_runs (Phase 2 cleanup)
        if (callCount === 3) return []; // missed jobs
        if (callCount === 4) return [job]; // all enabled
        return [];
      });

      await service.start();

      // The recompute call should be .run(nextRunAt, job.id)
      const lastRunCall = mockStmtRun.mock.calls[mockStmtRun.mock.calls.length - 1];
      expect(typeof lastRunCall[0]).toBe('string'); // nextRunAt ISO string
      expect(lastRunCall[1]).toBe('cjob_recompute_001'); // job.id
      expect(lastRunCall.length).toBe(2);
    });
  });

  // =========================================================================
  // Task 5: Exponential backoff on job errors
  // =========================================================================

  describe('Task 5: Exponential backoff on errors', () => {
    it('applies 30s backoff on 1st error', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('fail'));
      const job = makeJob({ id: 'cjob_backoff_1', consecutive_errors: 0 });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      // next_run_at in the error UPDATE should be ~30s from now
      const errorUpdateCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('UPDATE cron_jobs') &&
          (c[0] as string).includes('last_error'),
      );
      expect(errorUpdateCalls.length).toBe(1);

      // Find the next_run_at value in the positional args (6th arg, index 5)
      const runCall = mockStmtRun.mock.calls[2]; // error update call
      const nextRunAt = runCall[5]; // next_run_at is the 6th positional arg
      const nextMs = new Date(nextRunAt).getTime();
      const expectedMs = Date.now() + 30_000;
      expect(Math.abs(nextMs - expectedMs)).toBeLessThan(2000);
    });

    it('applies 60s backoff on 2nd error', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('fail'));
      const job = makeJob({ id: 'cjob_backoff_2', consecutive_errors: 1 });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      const runCall = mockStmtRun.mock.calls[2];
      const nextRunAt = runCall[5];
      const nextMs = new Date(nextRunAt).getTime();
      const expectedMs = Date.now() + 60_000;
      expect(Math.abs(nextMs - expectedMs)).toBeLessThan(2000);
    });

    it('applies 5min backoff on 3rd error', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('fail'));
      const job = makeJob({ id: 'cjob_backoff_3', consecutive_errors: 2 });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      const runCall = mockStmtRun.mock.calls[2];
      const nextRunAt = runCall[5];
      const nextMs = new Date(nextRunAt).getTime();
      const expectedMs = Date.now() + 300_000;
      expect(Math.abs(nextMs - expectedMs)).toBeLessThan(2000);
    });

    it('applies 15min backoff on 4th error', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('fail'));
      const job = makeJob({ id: 'cjob_backoff_4', consecutive_errors: 3 });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      const runCall = mockStmtRun.mock.calls[2];
      const nextRunAt = runCall[5];
      const nextMs = new Date(nextRunAt).getTime();
      const expectedMs = Date.now() + 900_000;
      expect(Math.abs(nextMs - expectedMs)).toBeLessThan(2000);
    });

    it('caps backoff at 60min for 5+ errors', async () => {
      mockExecuteIsolated.mockRejectedValueOnce(new Error('fail'));
      const job = makeJob({ id: 'cjob_backoff_5', consecutive_errors: 7 });

      try {
        await service.executeJob(job);
      } catch {
        // expected
      }

      const runCall = mockStmtRun.mock.calls[2];
      const nextRunAt = runCall[5];
      const nextMs = new Date(nextRunAt).getTime();
      const expectedMs = Date.now() + 3_600_000;
      expect(Math.abs(nextMs - expectedMs)).toBeLessThan(2000);
    });

    it('success path uses normal schedule, not backoff', async () => {
      const job = makeJob({
        id: 'cjob_no_backoff',
        schedule_kind: 'every',
        schedule_config: JSON.stringify({ everyMs: 3_600_000 }),
        consecutive_errors: 3, // had errors before, but this run succeeds
      });

      await service.executeJob(job);

      // next_run_at should be ~1 hour from now (normal schedule), not backoff
      const successUpdateCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('UPDATE cron_jobs') &&
          (c[0] as string).includes('last_status') &&
          !(c[0] as string).includes('last_error'),
      );
      expect(successUpdateCalls.length).toBe(1);

      const runCall = mockStmtRun.mock.calls[2]; // success update call
      const nextRunAt = runCall[3]; // next_run_at is the 4th positional arg
      const nextMs = new Date(nextRunAt).getTime();
      const expectedMs = Date.now() + 3_600_000;
      expect(Math.abs(nextMs - expectedMs)).toBeLessThan(5000);
    });
  });

  // =========================================================================
  // Task 7: Per-job run limit cleanup
  // =========================================================================

  describe('Task 7: Per-job run limit cleanup (keep newest 100)', () => {
    it('runs per-job count cleanup on every 100th tick', async () => {
      service._tickCount = 99;

      mockStmtAll.mockReturnValue([]);
      mockStmtGet.mockReturnValue(undefined);

      await service.onTimer();

      // Should have called DELETE with ROW_NUMBER and PARTITION BY
      const prepareArgs = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0]);
      const hasPerJobCleanup = (prepareArgs as string[]).some(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('ROW_NUMBER') &&
          sql.includes('PARTITION BY job_id') &&
          sql.includes('> 100'),
      );
      expect(hasPerJobCleanup).toBe(true);
    });

    it('does not run per-job count cleanup on non-100th ticks', async () => {
      service._tickCount = 50;

      mockStmtAll.mockReturnValue([]);
      mockStmtGet.mockReturnValue(undefined);

      const prepareBefore = mockDbPrepare.mock.calls.length;
      await service.onTimer();

      const newCalls = mockDbPrepare.mock.calls.slice(prepareBefore);
      const hasPerJobCleanup = newCalls.some(
        (c: unknown[]) => typeof c[0] === 'string' && (c[0] as string).includes('ROW_NUMBER'),
      );
      expect(hasPerJobCleanup).toBe(false);
    });

    it('per-job cleanup runs AFTER age-based cleanup (both in same tick)', async () => {
      service._tickCount = 99;

      mockStmtAll.mockReturnValue([]);
      mockStmtGet.mockReturnValue(undefined);

      await service.onTimer();

      // Both should be present: age-based (created_at < ?) and count-based (ROW_NUMBER)
      const prepareArgs = mockDbPrepare.mock.calls.map((c: unknown[]) => c[0]) as string[];
      const ageIdx = prepareArgs.findIndex(
        (sql: string) =>
          typeof sql === 'string' &&
          sql.includes('DELETE FROM cron_runs') &&
          sql.includes('created_at'),
      );
      const countIdx = prepareArgs.findIndex(
        (sql: string) => typeof sql === 'string' && sql.includes('ROW_NUMBER'),
      );

      expect(ageIdx).toBeGreaterThanOrEqual(0);
      expect(countIdx).toBeGreaterThanOrEqual(0);
      expect(countIdx).toBeGreaterThan(ageIdx); // count cleanup comes after age cleanup
    });
  });

  // =========================================================================
  // Bug 2: sync command computes next_run_at for UI-created jobs
  // =========================================================================

  describe('Bug 2: sync command computes next_run_at for new jobs', () => {
    it('sync command with action=create computes next_run_at for new job', async () => {
      const job = makeJob({
        id: 'cjob_sync_001',
        schedule_kind: 'every',
        schedule_config: JSON.stringify({ everyMs: 3_600_000 }),
        next_run_at: null, // UI-created job has no next_run_at
      });

      // When processCommand calls db.prepare('SELECT * FROM cron_jobs WHERE id = ?').get(...)
      // it should return our job
      mockStmtGet.mockReturnValueOnce(job);

      await service.processCommand({
        type: 'sync',
        action: 'create',
        jobId: 'cjob_sync_001',
      });

      // Should have prepared a SELECT to fetch the job
      const selectCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('SELECT') &&
          (c[0] as string).includes('cron_jobs') &&
          (c[0] as string).includes('id = ?'),
      );
      expect(selectCalls.length).toBeGreaterThan(0);

      // Should have prepared an UPDATE to set next_run_at
      const updateCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' &&
          (c[0] as string).includes('UPDATE cron_jobs SET next_run_at') &&
          (c[0] as string).includes('WHERE id = ?'),
      );
      expect(updateCalls.length).toBe(1);

      // The UPDATE .run() should have been called with (nextRunAt, jobId)
      // Find the run call that has our job id and an ISO date
      const runCallsWithJobId = mockStmtRun.mock.calls.filter((call: unknown[]) =>
        call.includes('cjob_sync_001'),
      );
      expect(runCallsWithJobId.length).toBeGreaterThan(0);

      // The next_run_at value should be a valid ISO date ~1 hour from now
      const updateRunCall = runCallsWithJobId[runCallsWithJobId.length - 1];
      const nextRunAtValue = updateRunCall[0];
      expect(typeof nextRunAtValue).toBe('string');
      const nextMs = new Date(nextRunAtValue).getTime();
      const expectedMs = Date.now() + 3_600_000;
      // Allow 5s tolerance for test execution time
      expect(Math.abs(nextMs - expectedMs)).toBeLessThan(5000);
    });

    it('sync command with action=create skips trigger-kind jobs', async () => {
      const job = makeJob({
        id: 'cjob_sync_trigger',
        schedule_kind: 'trigger',
        schedule_config: JSON.stringify({}),
        next_run_at: null,
      });

      mockStmtGet.mockReturnValueOnce(job);

      await service.processCommand({
        type: 'sync',
        action: 'create',
        jobId: 'cjob_sync_trigger',
      });

      // Should NOT have prepared an UPDATE for next_run_at
      // (trigger jobs don't use schedule-based next_run_at)
      const updateCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' && (c[0] as string).includes('UPDATE cron_jobs SET next_run_at'),
      );
      expect(updateCalls.length).toBe(0);
    });

    it('sync command with action=create skips jobs that already have next_run_at', async () => {
      const existingNextRun = '2026-02-15T13:00:00.000Z';
      const job = makeJob({
        id: 'cjob_sync_existing',
        schedule_kind: 'every',
        schedule_config: JSON.stringify({ everyMs: 3_600_000 }),
        next_run_at: existingNextRun,
      });

      mockStmtGet.mockReturnValueOnce(job);

      await service.processCommand({
        type: 'sync',
        action: 'create',
        jobId: 'cjob_sync_existing',
      });

      // Should NOT have prepared an UPDATE for next_run_at
      // (job already has a next_run_at value)
      const updateCalls = mockDbPrepare.mock.calls.filter(
        (c: unknown[]) =>
          typeof c[0] === 'string' && (c[0] as string).includes('UPDATE cron_jobs SET next_run_at'),
      );
      expect(updateCalls.length).toBe(0);
    });
  });
});
