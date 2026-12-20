/**
 * CLI Cron Command Tests
 *
 * Tests the `orion cron` CLI command group via subprocess execution:
 * - cron list: List enabled jobs
 * - cron create: Create a new job with schedule config
 * - cron update: Update job fields (name, enabled, schedule)
 * - cron delete: Delete a job by ID
 *
 * Uses a real SQLite database to verify full CRUD operations.
 * The cron module imports `croner` for schedule computation,
 * so the sidecar node_modules must be installed.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { join } from 'path';
import { execSync } from 'child_process';
import {
  createTestDir,
  createTestDb,
  writeConfig,
  runCliJson,
  execSql,
  cleanupTestDir,
} from './helpers';

let testDir: string;
let dbPath: string;
let configPath: string;

const SEED_DATA = `
  -- Pre-existing enabled job
  INSERT INTO cron_jobs (id, name, description, schedule_kind, schedule_config, payload, enabled, created_by, created_at, updated_at, next_run_at)
    VALUES ('cjob_existing1', 'Daily Digest', 'Send a daily summary', 'every', '{"everyMs":86400000}', '{"message":"summarize today"}', 1, 'user', '2026-03-19T08:00:00Z', '2026-03-19T08:00:00Z', '2026-03-20T08:00:00Z');

  -- Pre-existing disabled job (should not appear in list)
  INSERT INTO cron_jobs (id, name, description, schedule_kind, schedule_config, payload, enabled, created_by, created_at, updated_at, next_run_at)
    VALUES ('cjob_disabled1', 'Old Job', 'Disabled job', 'every', '{"everyMs":3600000}', '{"message":"old"}', 0, 'user', '2026-03-18T08:00:00Z', '2026-03-18T08:00:00Z', NULL);
`;

beforeAll(() => {
  testDir = createTestDir('cron');
  dbPath = join(testDir, 'orion.db');
  createTestDb(dbPath, SEED_DATA);
  configPath = writeConfig(testDir, dbPath);
});

afterAll(() => {
  cleanupTestDir(testDir);
});

// =========================================================================
// list
// =========================================================================

describe('orion cron list', () => {
  it('returns only enabled jobs', () => {
    const { data, code } = runCliJson(['cron', 'list'], configPath);
    expect(code).toBe(0);

    const jobs = data as Array<Record<string, unknown>>;
    expect(Array.isArray(jobs)).toBe(true);
    expect(jobs.length).toBe(1);
    expect(jobs[0].name).toBe('Daily Digest');
    expect(jobs[0].enabled).toBe(1);
  });
});

// =========================================================================
// create
// =========================================================================

describe('orion cron create', () => {
  it('creates a new job with --kind every and returns success', () => {
    const { data, code } = runCliJson(
      [
        'cron', 'create',
        '--name', 'Test Every Job',
        '--kind', 'every',
        '--config', '{"everyMs":3600000}',
        '--message', 'run hourly check',
      ],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as { success: boolean; id: string; name: string; nextRunAt: string };
    expect(result.success).toBe(true);
    expect(result.id).toMatch(/^cjob_/);
    expect(result.name).toBe('Test Every Job');
    expect(result.nextRunAt).toBeTruthy();
    // nextRunAt should be a valid ISO date in the future
    const nextRun = new Date(result.nextRunAt);
    expect(nextRun.getTime()).toBeGreaterThan(Date.now() - 5000);
  });

  it('new job appears in cron list after creation', () => {
    const { data, code } = runCliJson(['cron', 'list'], configPath);
    expect(code).toBe(0);

    const jobs = data as Array<{ name: string }>;
    const names = jobs.map(j => j.name);
    expect(names).toContain('Test Every Job');
  });

  it('returns error when --name is missing', () => {
    const { data, code } = runCliJson(
      ['cron', 'create', '--kind', 'every', '--config', '{"everyMs":3600000}'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('--name is required');
  });

  it('returns error when --kind is missing', () => {
    const { data, code } = runCliJson(
      ['cron', 'create', '--name', 'No Kind Job'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('--kind is required');
  });

  it('returns error when --config is invalid JSON', () => {
    const { data, code } = runCliJson(
      ['cron', 'create', '--name', 'Bad Config', '--kind', 'every', '--config', 'not-json'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('--config must be valid JSON');
  });

  it('rejects --kind trigger (no firing path)', () => {
    const { data, code } = runCliJson(
      ['cron', 'create', '--name', 'Trigger Job', '--kind', 'trigger', '--message', 'never fires'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain("'trigger' is not supported");
  });

  it('writes --effort and --session-mode into the payload', () => {
    const { data, code } = runCliJson(
      [
        'cron', 'create',
        '--name', 'Effort Job',
        '--kind', 'every',
        '--config', '{"everyMs":3600000}',
        '--message', 'check things',
        '--effort', 'medium',
        '--session-mode', 'persistent',
      ],
      configPath,
    );
    expect(code).toBe(0);
    const created = data as { id: string };
    const payloadJson = execSql(dbPath, `SELECT payload FROM cron_jobs WHERE id = '${created.id}'`);
    const payload = JSON.parse(payloadJson);
    expect(payload.effort).toBe('medium');
    expect(payload.sessionMode).toBe('persistent');
  });

  it('rejects invalid --effort values', () => {
    const { data, code } = runCliJson(
      [
        'cron', 'create',
        '--name', 'Bad Effort', '--kind', 'every',
        '--config', '{"everyMs":3600000}', '--effort', 'turbo',
      ],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid --effort');
  });

  it('rejects invalid --session-mode values', () => {
    const { data, code } = runCliJson(
      [
        'cron', 'create',
        '--name', 'Bad Mode', '--kind', 'every',
        '--config', '{"everyMs":3600000}', '--session-mode', 'shared',
      ],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid --session-mode');
  });
});

// =========================================================================
// update
// =========================================================================

describe('orion cron update', () => {
  it('updates the name of an existing job', () => {
    const { data, code } = runCliJson(
      ['cron', 'update', 'cjob_existing1', '--name', 'Updated Digest'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as { success: boolean; id: string };
    expect(result.success).toBe(true);
    expect(result.id).toBe('cjob_existing1');

    // Verify the name was updated in the DB
    const name = execSql(dbPath, "SELECT name FROM cron_jobs WHERE id = 'cjob_existing1'");
    expect(name).toBe('Updated Digest');
  });

  it('can disable a job via --enabled false', () => {
    // First re-enable it for this test
    execSql(dbPath, "UPDATE cron_jobs SET enabled = 1 WHERE id = 'cjob_existing1'");

    const { data, code } = runCliJson(
      ['cron', 'update', 'cjob_existing1', '--enabled', 'false'],
      configPath,
    );
    expect(code).toBe(0);

    const enabled = execSql(dbPath, "SELECT enabled FROM cron_jobs WHERE id = 'cjob_existing1'");
    expect(enabled).toBe('0');

    // Re-enable for subsequent tests
    execSql(dbPath, "UPDATE cron_jobs SET enabled = 1 WHERE id = 'cjob_existing1'");
  });

  it('returns error when job ID is missing', () => {
    const { data, code } = runCliJson(['cron', 'update'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid usage');
  });

  it('returns error for nonexistent job', () => {
    const { data, code } = runCliJson(
      ['cron', 'update', 'cjob_nonexistent', '--name', 'Nope'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Job not found');
  });

  it('rejects switching a job to --kind trigger', () => {
    const { data, code } = runCliJson(
      ['cron', 'update', 'cjob_existing1', '--kind', 'trigger'],
      configPath,
    );
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain("'trigger' is not supported");
  });

  it('merges --effort and --session-mode into the existing payload', () => {
    const { code } = runCliJson(
      ['cron', 'update', 'cjob_existing1', '--effort', 'high', '--session-mode', 'project'],
      configPath,
    );
    expect(code).toBe(0);
    const payloadJson = execSql(dbPath, "SELECT payload FROM cron_jobs WHERE id = 'cjob_existing1'");
    const payload = JSON.parse(payloadJson);
    expect(payload.effort).toBe('high');
    expect(payload.sessionMode).toBe('project');
    // Pre-existing payload fields survive the merge
    expect(payload.message).toBe('summarize today');
  });
});

// =========================================================================
// delete
// =========================================================================

describe('orion cron delete', () => {
  it('returns error for nonexistent job', () => {
    const { data, code } = runCliJson(['cron', 'delete', 'cjob_nonexistent'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Job not found');
  });

  it('deletes an existing job and returns success', () => {
    // Create a job to delete
    const createResult = runCliJson(
      [
        'cron', 'create',
        '--name', 'To Be Deleted',
        '--kind', 'every',
        '--config', '{"everyMs":7200000}',
        '--message', 'delete me',
      ],
      configPath,
    );
    expect(createResult.code).toBe(0);
    const created = createResult.data as { id: string };
    const jobId = created.id;

    // Verify it exists in list
    const listBefore = runCliJson(['cron', 'list'], configPath);
    const jobsBefore = listBefore.data as Array<{ id: string }>;
    expect(jobsBefore.some(j => j.id === jobId)).toBe(true);

    // Delete it
    const { data, code } = runCliJson(['cron', 'delete', jobId], configPath);
    expect(code).toBe(0);
    const result = data as { success: boolean; id: string };
    expect(result.success).toBe(true);
    expect(result.id).toBe(jobId);

    // Verify it's gone from list
    const listAfter = runCliJson(['cron', 'list'], configPath);
    const jobsAfter = listAfter.data as Array<{ id: string }>;
    expect(jobsAfter.some(j => j.id === jobId)).toBe(false);
  });

  it('returns error when job ID is missing', () => {
    const { data, code } = runCliJson(['cron', 'delete'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid usage');
  });
});

// =========================================================================
// Full lifecycle
// =========================================================================

describe('orion cron lifecycle', () => {
  it('create -> list -> update -> list -> delete -> list flow', () => {
    // 1. Create
    const createResult = runCliJson(
      [
        'cron', 'create',
        '--name', 'Lifecycle Job',
        '--kind', 'every',
        '--config', '{"everyMs":1800000}',
        '--message', 'lifecycle test',
      ],
      configPath,
    );
    expect(createResult.code).toBe(0);
    const jobId = (createResult.data as { id: string }).id;

    // 2. List — should include the new job
    const list1 = runCliJson(['cron', 'list'], configPath);
    const jobs1 = list1.data as Array<{ id: string; name: string }>;
    const found1 = jobs1.find(j => j.id === jobId);
    expect(found1).toBeDefined();
    expect(found1!.name).toBe('Lifecycle Job');

    // 3. Update name
    const updateResult = runCliJson(
      ['cron', 'update', jobId, '--name', 'Renamed Lifecycle Job'],
      configPath,
    );
    expect(updateResult.code).toBe(0);

    // 4. List — should show updated name
    const list2 = runCliJson(['cron', 'list'], configPath);
    const jobs2 = list2.data as Array<{ id: string; name: string }>;
    const found2 = jobs2.find(j => j.id === jobId);
    expect(found2!.name).toBe('Renamed Lifecycle Job');

    // 5. Delete
    const deleteResult = runCliJson(['cron', 'delete', jobId], configPath);
    expect(deleteResult.code).toBe(0);

    // 6. List — should not include the job
    const list3 = runCliJson(['cron', 'list'], configPath);
    const jobs3 = list3.data as Array<{ id: string }>;
    expect(jobs3.some(j => j.id === jobId)).toBe(false);
  });
});

// =========================================================================
// Router
// =========================================================================

describe('orion cron router', () => {
  it('returns usage error for unknown subcommand', () => {
    const { data, code } = runCliJson(['cron', 'bogus'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid usage');
  });
});
