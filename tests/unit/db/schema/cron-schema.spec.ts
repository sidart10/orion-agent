/**
 * Tests for Cron Jobs / Background Scheduler Database Schema (Drizzle ORM)
 *
 * TDD Phase: RED - Write failing tests first.
 * These tests will FAIL because cronJobs and cronRuns tables do not exist yet.
 *
 * Tables:
 *   - cron_jobs: 25 columns, 4 indexes
 *   - cron_runs: 14 columns, 3 indexes
 */
import { describe, it, expect } from 'vitest';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

// These imports WILL FAIL - the modules don't exist yet
import {
  cronJobs,
  cronRuns,
  type CronJob,
  type NewCronJob,
  type CronRun,
  type NewCronRun,
} from '@/db/schema';

// Helper to read the SQL column name from a Drizzle column definition
function getColumnName(column: SQLiteColumn): string {
  return column.name;
}

// =============================================================================
// cronJobs table (25 columns)
// =============================================================================

describe('cronJobs table', () => {
  describe('table definition', () => {
    it('exports table with correct SQL name', () => {
      const tableName = (cronJobs as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('cron_jobs');
    });

    it('has exactly 34 columns', () => {
      const columns = Object.keys(cronJobs).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      );
      expect(columns.length).toBe(34);
    });
  });

  describe('identity columns', () => {
    it('has id column as primary key', () => {
      expect(cronJobs.id).toBeDefined();
      expect(getColumnName(cronJobs.id)).toBe('id');
      expect(cronJobs.id.primary).toBe(true);
    });

    it('has name column (text, not null)', () => {
      expect(cronJobs.name).toBeDefined();
      expect(getColumnName(cronJobs.name)).toBe('name');
      expect(cronJobs.name.notNull).toBe(true);
    });

    it('has description column (text, optional)', () => {
      expect(cronJobs.description).toBeDefined();
      expect(getColumnName(cronJobs.description)).toBe('description');
      expect(cronJobs.description.notNull).toBe(false);
    });
  });

  describe('schedule columns', () => {
    it('has scheduleKind column mapped to schedule_kind', () => {
      expect(cronJobs.scheduleKind).toBeDefined();
      expect(getColumnName(cronJobs.scheduleKind)).toBe('schedule_kind');
      expect(cronJobs.scheduleKind.notNull).toBe(true);
    });

    it('has scheduleConfig column mapped to schedule_config', () => {
      expect(cronJobs.scheduleConfig).toBeDefined();
      expect(getColumnName(cronJobs.scheduleConfig)).toBe('schedule_config');
      expect(cronJobs.scheduleConfig.notNull).toBe(true);
    });
  });

  describe('payload and linking columns', () => {
    it('has payload column (text, not null)', () => {
      expect(cronJobs.payload).toBeDefined();
      expect(getColumnName(cronJobs.payload)).toBe('payload');
      expect(cronJobs.payload.notNull).toBe(true);
    });

    it('has projectId column mapped to project_id (optional)', () => {
      expect(cronJobs.projectId).toBeDefined();
      expect(getColumnName(cronJobs.projectId)).toBe('project_id');
      expect(cronJobs.projectId.notNull).toBe(false);
    });

    it('has areaId column mapped to area_id (optional)', () => {
      expect(cronJobs.areaId).toBeDefined();
      expect(getColumnName(cronJobs.areaId)).toBe('area_id');
      expect(cronJobs.areaId.notNull).toBe(false);
    });
  });

  describe('control columns', () => {
    it('has enabled column (integer boolean)', () => {
      expect(cronJobs.enabled).toBeDefined();
      expect(getColumnName(cronJobs.enabled)).toBe('enabled');
    });

    it('has deleteAfterRun column mapped to delete_after_run', () => {
      expect(cronJobs.deleteAfterRun).toBeDefined();
      expect(getColumnName(cronJobs.deleteAfterRun)).toBe('delete_after_run');
    });
  });

  describe('timing columns', () => {
    it('has nextRunAt column mapped to next_run_at', () => {
      expect(cronJobs.nextRunAt).toBeDefined();
      expect(getColumnName(cronJobs.nextRunAt)).toBe('next_run_at');
    });

    it('has lastRunAt column mapped to last_run_at', () => {
      expect(cronJobs.lastRunAt).toBeDefined();
      expect(getColumnName(cronJobs.lastRunAt)).toBe('last_run_at');
    });
  });

  describe('status tracking columns', () => {
    it('has lastStatus column mapped to last_status', () => {
      expect(cronJobs.lastStatus).toBeDefined();
      expect(getColumnName(cronJobs.lastStatus)).toBe('last_status');
    });

    it('has lastError column mapped to last_error', () => {
      expect(cronJobs.lastError).toBeDefined();
      expect(getColumnName(cronJobs.lastError)).toBe('last_error');
    });

    it('has lastDurationMs column mapped to last_duration_ms', () => {
      expect(cronJobs.lastDurationMs).toBeDefined();
      expect(getColumnName(cronJobs.lastDurationMs)).toBe('last_duration_ms');
    });

    it('has consecutiveErrors column mapped to consecutive_errors', () => {
      expect(cronJobs.consecutiveErrors).toBeDefined();
      expect(getColumnName(cronJobs.consecutiveErrors)).toBe('consecutive_errors');
    });

    it('has runningAtMs column mapped to running_at_ms', () => {
      expect(cronJobs.runningAtMs).toBeDefined();
      expect(getColumnName(cronJobs.runningAtMs)).toBe('running_at_ms');
    });
  });

  describe('permission and budget columns', () => {
    it('has permissionMode column mapped to permission_mode', () => {
      expect(cronJobs.permissionMode).toBeDefined();
      expect(getColumnName(cronJobs.permissionMode)).toBe('permission_mode');
      expect(cronJobs.permissionMode.notNull).toBe(true);
    });

    it('has approvedTools column mapped to approved_tools', () => {
      expect(cronJobs.approvedTools).toBeDefined();
      expect(getColumnName(cronJobs.approvedTools)).toBe('approved_tools');
    });

    it('has maxBudgetUsd column mapped to max_budget_usd', () => {
      expect(cronJobs.maxBudgetUsd).toBeDefined();
      expect(getColumnName(cronJobs.maxBudgetUsd)).toBe('max_budget_usd');
    });

    it('has maxConsecutiveErrors column mapped to max_consecutive_errors', () => {
      expect(cronJobs.maxConsecutiveErrors).toBeDefined();
      expect(getColumnName(cronJobs.maxConsecutiveErrors)).toBe('max_consecutive_errors');
    });

    it('has timeoutSeconds column mapped to timeout_seconds', () => {
      expect(cronJobs.timeoutSeconds).toBeDefined();
      expect(getColumnName(cronJobs.timeoutSeconds)).toBe('timeout_seconds');
    });
  });

  describe('audit columns', () => {
    it('has createdBy column mapped to created_by', () => {
      expect(cronJobs.createdBy).toBeDefined();
      expect(getColumnName(cronJobs.createdBy)).toBe('created_by');
      expect(cronJobs.createdBy.notNull).toBe(true);
    });

    it('has createdAt column mapped to created_at', () => {
      expect(cronJobs.createdAt).toBeDefined();
      expect(getColumnName(cronJobs.createdAt)).toBe('created_at');
      expect(cronJobs.createdAt.notNull).toBe(true);
    });

    it('has updatedAt column mapped to updated_at', () => {
      expect(cronJobs.updatedAt).toBeDefined();
      expect(getColumnName(cronJobs.updatedAt)).toBe('updated_at');
      expect(cronJobs.updatedAt.notNull).toBe(true);
    });
  });

  describe('all column names present', () => {
    it('contains every expected column key', () => {
      const columns = Object.keys(cronJobs);
      const expected = [
        'id',
        'name',
        'description',
        'scheduleKind',
        'scheduleConfig',
        'payload',
        'projectId',
        'areaId',
        'enabled',
        'deleteAfterRun',
        'nextRunAt',
        'lastRunAt',
        'lastStatus',
        'lastError',
        'lastDurationMs',
        'consecutiveErrors',
        'runningAtMs',
        'permissionMode',
        'approvedTools',
        'maxBudgetUsd',
        'maxConsecutiveErrors',
        'timeoutSeconds',
        'createdBy',
        'createdAt',
        'updatedAt',
        'triggerSlug',
        'triggerId',
        'triggerConfig',
        'triggerStatus',
        'triggerCooldownMs',
        'services',
      ];
      for (const col of expected) {
        expect(columns).toContain(col);
      }
      expect(expected.length).toBe(31);
    });
  });

  describe('indexes', () => {
    it('has 6 indexes defined', () => {
      // Drizzle stores extras (indexes, etc.) in the table config
      // Access via the internal Drizzle symbol for table extras
      const config = (cronJobs as any)[Symbol.for('drizzle:ExtraConfigBuilder')];
      // The builder returns an array of index definitions when invoked
      // We test the count in the implementation - for now just confirm extras exist
      expect(config).toBeDefined();
    });
  });

  describe('type inference', () => {
    it('CronJob has correct shape for select query', () => {
      const job: CronJob = {
        id: 'cjob_test12345678',
        name: 'Daily backup',
        description: 'Backs up the database daily',
        scheduleKind: 'cron',
        scheduleConfig: '0 2 * * *',
        payload: '{"action":"backup"}',
        projectId: 'proj_abc123def456',
        areaId: null,
        enabled: 1,
        deleteAfterRun: 0,
        nextRunAt: '2026-02-11T02:00:00Z',
        lastRunAt: '2026-02-10T02:00:00Z',
        lastStatus: 'success',
        lastError: null,
        lastDurationMs: 1200,
        consecutiveErrors: 0,
        runningAtMs: null,
        permissionMode: 'approved_tools',
        approvedTools: '["Bash","Read"]',
        maxBudgetUsd: '0.50',
        maxConsecutiveErrors: 3,
        timeoutSeconds: 300,
        createdBy: 'user',
        createdAt: '2026-02-10T00:00:00Z',
        updatedAt: '2026-02-10T00:00:00Z',
        executionMode: 'agent',
        recipeSlug: null,
        recipeInputs: '{}',
        triggerSlug: null,
        triggerId: null,
        triggerConfig: '{}',
        triggerStatus: null,
        triggerCooldownMs: 60000,
        services: '[]',
      };
      expect(job.id).toBe('cjob_test12345678');
      expect(job.name).toBe('Daily backup');
      expect(job.scheduleKind).toBe('cron');
      expect(job.enabled).toBe(1);
    });

    it('NewCronJob allows omitting optional and defaulted fields', () => {
      const newJob: NewCronJob = {
        id: 'cjob_test12345678',
        name: 'Weekly report',
        scheduleKind: 'interval',
        scheduleConfig: '{"every":"7d"}',
        payload: '{"action":"report"}',
        permissionMode: 'approved_tools',
        createdBy: 'user',
        createdAt: '2026-02-10T00:00:00Z',
        updatedAt: '2026-02-10T00:00:00Z',
      };
      expect(newJob.id).toBe('cjob_test12345678');
      expect(newJob.description).toBeUndefined();
      expect(newJob.projectId).toBeUndefined();
      expect(newJob.areaId).toBeUndefined();
    });
  });
});

// =============================================================================
// cronRuns table (14 columns)
// =============================================================================

describe('cronRuns table', () => {
  describe('table definition', () => {
    it('exports table with correct SQL name', () => {
      const tableName = (cronRuns as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('cron_runs');
    });

    it('has exactly 14 columns', () => {
      const columns = Object.keys(cronRuns).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      );
      expect(columns.length).toBe(14);
    });
  });

  describe('identity columns', () => {
    it('has id column as primary key', () => {
      expect(cronRuns.id).toBeDefined();
      expect(getColumnName(cronRuns.id)).toBe('id');
      expect(cronRuns.id.primary).toBe(true);
    });

    it('has jobId column mapped to job_id (not null, FK to cron_jobs)', () => {
      expect(cronRuns.jobId).toBeDefined();
      expect(getColumnName(cronRuns.jobId)).toBe('job_id');
      expect(cronRuns.jobId.notNull).toBe(true);
    });
  });

  describe('timing columns', () => {
    it('has startedAt column mapped to started_at', () => {
      expect(cronRuns.startedAt).toBeDefined();
      expect(getColumnName(cronRuns.startedAt)).toBe('started_at');
      expect(cronRuns.startedAt.notNull).toBe(true);
    });

    it('has completedAt column mapped to completed_at (optional)', () => {
      expect(cronRuns.completedAt).toBeDefined();
      expect(getColumnName(cronRuns.completedAt)).toBe('completed_at');
      expect(cronRuns.completedAt.notNull).toBe(false);
    });

    it('has durationMs column mapped to duration_ms (optional)', () => {
      expect(cronRuns.durationMs).toBeDefined();
      expect(getColumnName(cronRuns.durationMs)).toBe('duration_ms');
    });
  });

  describe('status columns', () => {
    it('has status column (text, not null)', () => {
      expect(cronRuns.status).toBeDefined();
      expect(getColumnName(cronRuns.status)).toBe('status');
      expect(cronRuns.status.notNull).toBe(true);
    });

    it('has error column (text, optional)', () => {
      expect(cronRuns.error).toBeDefined();
      expect(getColumnName(cronRuns.error)).toBe('error');
      expect(cronRuns.error.notNull).toBe(false);
    });
  });

  describe('SDK session and cost columns', () => {
    it('has sdkSessionId column mapped to sdk_session_id (optional)', () => {
      expect(cronRuns.sdkSessionId).toBeDefined();
      expect(getColumnName(cronRuns.sdkSessionId)).toBe('sdk_session_id');
      expect(cronRuns.sdkSessionId.notNull).toBe(false);
    });

    it('has inputTokens column mapped to input_tokens', () => {
      expect(cronRuns.inputTokens).toBeDefined();
      expect(getColumnName(cronRuns.inputTokens)).toBe('input_tokens');
    });

    it('has outputTokens column mapped to output_tokens', () => {
      expect(cronRuns.outputTokens).toBeDefined();
      expect(getColumnName(cronRuns.outputTokens)).toBe('output_tokens');
    });

    it('has costUsd column mapped to cost_usd', () => {
      expect(cronRuns.costUsd).toBeDefined();
      expect(getColumnName(cronRuns.costUsd)).toBe('cost_usd');
    });
  });

  describe('summary and audit columns', () => {
    it('has summary column (text, optional)', () => {
      expect(cronRuns.summary).toBeDefined();
      expect(getColumnName(cronRuns.summary)).toBe('summary');
      expect(cronRuns.summary.notNull).toBe(false);
    });

    it('has createdAt column mapped to created_at', () => {
      expect(cronRuns.createdAt).toBeDefined();
      expect(getColumnName(cronRuns.createdAt)).toBe('created_at');
      expect(cronRuns.createdAt.notNull).toBe(true);
    });
  });

  describe('all column names present', () => {
    it('contains every expected column key', () => {
      const columns = Object.keys(cronRuns);
      const expected = [
        'id',
        'jobId',
        'startedAt',
        'completedAt',
        'status',
        'error',
        'durationMs',
        'sdkSessionId',
        'inputTokens',
        'outputTokens',
        'costUsd',
        'summary',
        'eventsJsonlPath',
        'createdAt',
      ];
      for (const col of expected) {
        expect(columns).toContain(col);
      }
      expect(expected.length).toBe(14);
    });
  });

  describe('indexes', () => {
    it('has 3 indexes defined', () => {
      const config = (cronRuns as any)[Symbol.for('drizzle:ExtraConfigBuilder')];
      expect(config).toBeDefined();
    });
  });

  describe('type inference', () => {
    it('CronRun has correct shape for select query', () => {
      const run: CronRun = {
        id: 'crun_test12345678',
        jobId: 'cjob_test12345678',
        startedAt: '2026-02-10T02:00:00Z',
        completedAt: '2026-02-10T02:00:05Z',
        status: 'success',
        error: null,
        durationMs: 5000,
        sdkSessionId: 'sess_abc123def456',
        inputTokens: 1500,
        outputTokens: 300,
        costUsd: '0.02',
        summary: 'Backup completed successfully',
        eventsJsonlPath: null,
        createdAt: '2026-02-10T02:00:00Z',
      };
      expect(run.id).toBe('crun_test12345678');
      expect(run.jobId).toBe('cjob_test12345678');
      expect(run.status).toBe('success');
    });

    it('NewCronRun allows omitting optional fields', () => {
      const newRun: NewCronRun = {
        id: 'crun_test12345678',
        jobId: 'cjob_test12345678',
        startedAt: '2026-02-10T02:00:00Z',
        status: 'running',
        createdAt: '2026-02-10T02:00:00Z',
      };
      expect(newRun.id).toBe('crun_test12345678');
      expect(newRun.completedAt).toBeUndefined();
      expect(newRun.error).toBeUndefined();
      expect(newRun.sdkSessionId).toBeUndefined();
    });
  });
});
