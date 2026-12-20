/**
 * Cron Notification Tests - TDD Phase
 *
 * These tests verify:
 * - createCronNotifier() - Emits structured events to Rust via stdout JSON protocol
 *   when cron jobs start, complete, fail, get auto-disabled, or when the service is ready.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Import
// =============================================================================

import { createCronNotifier } from '../../../src-tauri/sidecar/cron/notifications.mjs';

// =============================================================================
// Type Definitions
// =============================================================================

interface CronJob {
  id: string;
  name: string;
}

interface JobResult {
  durationMs: number;
  summary?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: string;
}

// =============================================================================
// Helpers
// =============================================================================

function makeJob(overrides?: Partial<CronJob>): CronJob {
  return {
    id: 'cjob_test123',
    name: 'Morning Briefing',
    ...overrides,
  };
}

function makeResult(overrides?: Partial<JobResult>): JobResult {
  return {
    durationMs: 12345,
    summary: 'Completed in 12s',
    inputTokens: 500,
    outputTokens: 200,
    costUsd: '0.003',
    ...overrides,
  };
}

// =============================================================================
// Tests: createCronNotifier
// =============================================================================

describe('createCronNotifier', () => {
  let mockEmit: ReturnType<typeof vi.fn>;
  let mockLog: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockEmit = vi.fn();
    mockLog = vi.fn();
  });

  // ---------------------------------------------------------------------------
  // Module Exports
  // ---------------------------------------------------------------------------

  describe('module exports', () => {
    it('exports createCronNotifier as a function', () => {
      expect(typeof createCronNotifier).toBe('function');
    });
  });

  // ---------------------------------------------------------------------------
  // jobStarted
  // ---------------------------------------------------------------------------

  describe('jobStarted', () => {
    it('emits cronJobStarted event with jobId and jobName', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob({ id: 'cjob_abc', name: 'Daily Review' });

      notifier.jobStarted(job, 'crun_001');

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'cronJobStarted',
          jobId: 'cjob_abc',
          jobName: 'Daily Review',
        })
      );
    });

    it('includes runId in the event', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();

      notifier.jobStarted(job, 'crun_unique_42');

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: 'crun_unique_42',
        })
      );
    });

    it('calls emit exactly once', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();

      notifier.jobStarted(job, 'crun_001');

      expect(mockEmit).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // jobCompleted
  // ---------------------------------------------------------------------------

  describe('jobCompleted', () => {
    it('emits cronJobCompleted event with all result fields', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob({ id: 'cjob_done', name: 'Evening Summary' });
      const result = makeResult();

      notifier.jobCompleted(job, 'crun_002', result);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'cronJobCompleted',
          jobId: 'cjob_done',
          jobName: 'Evening Summary',
          runId: 'crun_002',
        })
      );
    });

    it('includes durationMs from result', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();
      const result = makeResult({ durationMs: 45000 });

      notifier.jobCompleted(job, 'crun_003', result);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          durationMs: 45000,
        })
      );
    });

    it('includes token counts and cost', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();
      const result = makeResult({
        inputTokens: 1500,
        outputTokens: 800,
        costUsd: '0.025',
      });

      notifier.jobCompleted(job, 'crun_004', result);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          inputTokens: 1500,
          outputTokens: 800,
          costUsd: '0.025',
        })
      );
    });

    it('generates summary string from durationMs', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();
      const result = makeResult({ durationMs: 12345 });

      notifier.jobCompleted(job, 'crun_005', result);

      const emittedEvent = mockEmit.mock.calls[0][0];
      expect(typeof emittedEvent.summary).toBe('string');
      expect(emittedEvent.summary.length).toBeGreaterThan(0);
    });

    it('calls emit exactly once per jobCompleted call', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();
      const result = makeResult();

      notifier.jobCompleted(job, 'crun_single', result);

      expect(mockEmit).toHaveBeenCalledTimes(1);
    });

    it('handles missing optional fields in result (costUsd defaults to null)', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();
      const result: JobResult = {
        durationMs: 5000,
      };

      notifier.jobCompleted(job, 'crun_006', result);

      const emittedEvent = mockEmit.mock.calls[0][0];
      expect(emittedEvent.type).toBe('cronJobCompleted');
      expect(emittedEvent.costUsd).toBeNull();
      expect(emittedEvent.inputTokens).toBe(0);
      expect(emittedEvent.outputTokens).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // jobFailed
  // ---------------------------------------------------------------------------

  describe('jobFailed', () => {
    it('emits cronJobFailed event with error message', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob({ id: 'cjob_fail' });

      notifier.jobFailed(job, 'crun_err1', 'Connection timeout', 1);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'cronJobFailed',
          jobId: 'cjob_fail',
          error: 'Connection timeout',
        })
      );
    });

    it('includes consecutiveErrors count', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();

      notifier.jobFailed(job, 'crun_err2', 'API error', 5);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          consecutiveErrors: 5,
        })
      );
    });

    it('includes jobName for display', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob({ name: 'Inbox Triage' });

      notifier.jobFailed(job, 'crun_err3', 'timeout', 2);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          jobName: 'Inbox Triage',
        })
      );
    });

    it('includes runId in the event', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob();

      notifier.jobFailed(job, 'crun_specific_run', 'error msg', 1);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: 'crun_specific_run',
        })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // jobAutoDisabled
  // ---------------------------------------------------------------------------

  describe('jobAutoDisabled', () => {
    it('emits cronJobAutoDisabled with reason', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob({ id: 'cjob_disabled' });

      notifier.jobAutoDisabled(job, 'Exceeded 10 consecutive errors');

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'cronJobAutoDisabled',
          reason: 'Exceeded 10 consecutive errors',
        })
      );
    });

    it('includes jobId and jobName', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });
      const job = makeJob({ id: 'cjob_xyz', name: 'Weekly Report' });

      notifier.jobAutoDisabled(job, 'Too many failures');

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          jobId: 'cjob_xyz',
          jobName: 'Weekly Report',
        })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // serviceReady
  // ---------------------------------------------------------------------------

  describe('serviceReady', () => {
    it('emits cronServiceReady with jobCount', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });

      notifier.serviceReady(5);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'cronServiceReady',
          jobCount: 5,
        })
      );
    });

    it('works with zero jobs', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });

      notifier.serviceReady(0);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'cronServiceReady',
          jobCount: 0,
        })
      );
    });

    it('works with a large number of jobs', () => {
      const notifier = createCronNotifier({ emit: mockEmit, log: mockLog });

      notifier.serviceReady(250);

      expect(mockEmit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'cronServiceReady',
          jobCount: 250,
        })
      );
    });
  });
});
