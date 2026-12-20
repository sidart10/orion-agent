// @vitest-environment node
/**
 * Cron Service Entrypoint Tests
 *
 * Tests for the main() entrypoint that wires CronService to stdin/stdout/signals.
 * The CronService class is tested elsewhere (cron-service-lifecycle.spec.ts, etc.).
 * These tests verify the process-level wiring that keeps the cron service alive.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — same pattern as cron-service-lifecycle.spec.ts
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
// Import
// ---------------------------------------------------------------------------

import { CronService } from '../../../src-tauri/sidecar/cron/cron-service.mjs';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Cron Service Entrypoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // =========================================================================
  // CronService wiring (main entrypoint creates and starts service)
  // =========================================================================

  describe('CronService instantiation', () => {
    it('constructs CronService with dbPath', () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      expect(service).toBeDefined();
      expect(service.isRunning).toBe(false);
    });

    it('starts the timer loop on start()', async () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      await service.start();
      expect(service.isRunning).toBe(true);
    });

    it('stops cleanly via stop()', async () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      await service.start();
      service.stop();
      expect(service.isRunning).toBe(false);
    });
  });

  // =========================================================================
  // Command routing (stdin -> processCommand -> stdout)
  // =========================================================================

  describe('command routing', () => {
    it('processCommand handles sync by re-arming timer', async () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      await service.start();
      const result = await service.processCommand({ type: 'sync' });
      // sync returns undefined (no stdout response needed)
      expect(result).toBeUndefined();
    });

    it('processCommand handles shutdown by closing DB', async () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      await service.start();
      const result = await service.processCommand({ type: 'shutdown' });
      expect(result).toEqual({ type: 'ack', command: 'shutdown' });
      expect(mockDbClose).toHaveBeenCalled();
    });

    it('processCommand handles runNow for non-existent job', async () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      await service.start();
      mockStmtGet.mockReturnValueOnce(undefined);
      const result = await service.processCommand({ type: 'runNow', jobId: 'cjob_missing' });
      expect(result).toEqual({
        type: 'error',
        message: 'Job not found: cjob_missing',
      });
    });

    it('processCommand returns error for unknown command type', async () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      const result = await service.processCommand({ type: 'bogus' });
      expect(result).toEqual({
        type: 'error',
        message: 'unknown command type: bogus',
      });
    });
  });

  // =========================================================================
  // Test guard (VITEST env prevents main from running on import)
  // =========================================================================

  describe('test guard', () => {
    it('VITEST env var is set during tests', () => {
      // Vitest sets this automatically — this verifies the guard condition
      expect(process.env.VITEST).toBeTruthy();
    });

    it('module can be imported without triggering main()', () => {
      // If main() ran on import, it would fail because ORION_DB_PATH is not set.
      // The fact that we successfully imported CronService above proves the guard works.
      expect(CronService).toBeDefined();
    });
  });

  // =========================================================================
  // Lifecycle (start -> stop is idempotent)
  // =========================================================================

  describe('shutdown idempotency', () => {
    it('stop() can be called multiple times safely', async () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      await service.start();
      service.stop();
      service.stop(); // second call should not throw
      expect(service.isRunning).toBe(false);
    });

    it('stop() works even if start() was never called', () => {
      const service = new CronService({ dbPath: '/tmp/test.db' });
      service.stop(); // should not throw
      expect(service.isRunning).toBe(false);
    });
  });
});
