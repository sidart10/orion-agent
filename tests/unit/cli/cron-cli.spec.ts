// @vitest-environment node

/**
 * Tests for `orion cron` CLI command group.
 *
 * Tests the CLI module directly by calling the exported `run()` function
 * with mocked database operations. Uses a real in-memory SQLite database
 * with the cron_jobs schema to verify SQL queries work correctly.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

// We'll test by importing the module and calling run() directly
// But first we need to set up the environment for it

// Mock getConfig to return a config with a valid dbPath
vi.mock('../../../src-tauri/sidecar/cli/config.mjs', () => ({
  getConfig: vi.fn(() => ({
    dbPath: ':memory:',
    vaultRoot: '/mock/vault',
    firebaseUid: 'test-uid',
    appDataDir: '/mock/appdata',
    toolsDir: '/mock/tools',
    sidecarDir: '/mock/sidecar',
  })),
}));

// Capture stdout/stderr writes and process.exit calls
let stdoutCapture: string[] = [];
let stderrCapture: string[] = [];
let exitCode: number | null = null;

// In-memory database for tests
let testDb: InstanceType<typeof DatabaseSync>;

// The cron module uses openDb() from cli/db.mjs which creates its own DatabaseSync.
// We need to mock it to return our test database.
vi.mock('../../../src-tauri/sidecar/cli/db.mjs', () => ({
  openDb: vi.fn(),
}));

// Mock computeNextRunAt from schedule-helpers
vi.mock('../../../src-tauri/sidecar/cron/schedule-helpers.mjs', () => ({
  computeNextRunAt: vi.fn((kind: string, config: unknown, _lastRun: unknown) => {
    if (kind === 'every') return '2026-04-01T00:05:00.000Z';
    if (kind === 'cron') return '2026-04-01T09:00:00.000Z';
    if (kind === 'at') return null; // at-type can return null
    return null;
  }),
  MIN_INTERVAL_MS: 300_000,
}));

// We need to mock crypto.randomUUID
vi.mock('crypto', async () => {
  const actual = await vi.importActual('crypto');
  return {
    ...actual as object,
    randomUUID: vi.fn(() => 'aaaabbbbcccc-dddd-eeee-ffff-111122223333'),
  };
});

const CRON_JOBS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS cron_jobs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    schedule_kind TEXT,
    schedule_config TEXT DEFAULT '{}',
    payload TEXT DEFAULT '{}',
    project_id TEXT,
    area_id TEXT,
    enabled INTEGER DEFAULT 1,
    delete_after_run INTEGER DEFAULT 0,
    next_run_at TEXT,
    last_run_at TEXT,
    last_status TEXT,
    last_error TEXT,
    last_duration_ms INTEGER,
    consecutive_errors INTEGER DEFAULT 0,
    running_at_ms INTEGER,
    permission_mode TEXT DEFAULT 'restricted',
    approved_tools TEXT DEFAULT '[]',
    max_budget_usd REAL,
    max_consecutive_errors INTEGER DEFAULT 10,
    timeout_seconds INTEGER DEFAULT 600,
    created_by TEXT DEFAULT 'user',
    created_at TEXT,
    updated_at TEXT,
    execution_mode TEXT DEFAULT 'agent',
    recipe_slug TEXT,
    recipe_inputs TEXT DEFAULT '{}',
    trigger_slug TEXT,
    trigger_id TEXT,
    trigger_config TEXT DEFAULT '{}',
    trigger_status TEXT,
    trigger_cooldown_ms INTEGER DEFAULT 60000,
    services TEXT DEFAULT '[]'
  )
`;

function createTestDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(CRON_JOBS_SCHEMA);
  return db;
}

function insertTestJob(db: InstanceType<typeof DatabaseSync>, overrides: Record<string, unknown> = {}) {
  const defaults = {
    id: 'cjob_test123456',
    name: 'Test Job',
    description: 'A test cron job',
    schedule_kind: 'every',
    schedule_config: JSON.stringify({ everyMs: 300000 }),
    payload: JSON.stringify({ message: 'Do the thing' }),
    project_id: null,
    area_id: null,
    enabled: 1,
    created_by: 'user',
    created_at: '2026-03-19T10:00:00.000Z',
    updated_at: '2026-03-19T10:00:00.000Z',
    next_run_at: '2026-03-19T10:05:00.000Z',
    execution_mode: 'agent',
    services: '[]',
  };
  const row = { ...defaults, ...overrides };
  const cols = Object.keys(row).join(', ');
  const placeholders = Object.keys(row).map(() => '?').join(', ');
  db.prepare(`INSERT INTO cron_jobs (${cols}) VALUES (${placeholders})`).run(
    ...Object.values(row)
  );
}

describe('orion cron CLI', () => {
  beforeEach(async () => {
    stdoutCapture = [];
    stderrCapture = [];
    exitCode = null;

    // Create fresh in-memory DB for each test
    testDb = createTestDb();

    // Mock openDb to return a proxy that delegates to testDb but makes close() a no-op.
    // This prevents the implementation's db.close() from closing the test's in-memory DB
    // (which we still need for assertions after run() returns).
    const { openDb } = await import('../../../src-tauri/sidecar/cli/db.mjs');
    const dbProxy = new Proxy(testDb, {
      get(target, prop) {
        if (prop === 'close') return () => {}; // no-op
        const val = (target as any)[prop];
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    (openDb as ReturnType<typeof vi.fn>).mockReturnValue(dbProxy);

    // Spy on process.stdout/stderr/exit
    vi.spyOn(process.stdout, 'write').mockImplementation((data: string | Uint8Array) => {
      stdoutCapture.push(String(data));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((data: string | Uint8Array) => {
      stderrCapture.push(String(data));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCode = code ?? 0;
      throw new Error(`process.exit(${code})`);
    }) as unknown as typeof process.exit);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try { testDb?.close(); } catch { /* ignore */ }
  });

  // =========================================================================
  // LIST
  // =========================================================================

  describe('cron list', () => {
    it('returns empty table when no jobs exist', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('list', [], {}, false);
      const out = stdoutCapture.join('');
      expect(out).toContain('no results');
    });

    it('returns enabled jobs in table format', async () => {
      insertTestJob(testDb, { id: 'cjob_aaa111', name: 'Morning Report', schedule_kind: 'cron' });
      insertTestJob(testDb, { id: 'cjob_bbb222', name: 'Backup', schedule_kind: 'every' });
      // disabled job should NOT appear
      insertTestJob(testDb, { id: 'cjob_ccc333', name: 'Disabled', enabled: 0 });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('list', [], {}, false);
      const out = stdoutCapture.join('');
      expect(out).toContain('Morning Report');
      expect(out).toContain('Backup');
      expect(out).not.toContain('Disabled');
    });

    it('returns JSON array in json mode', async () => {
      insertTestJob(testDb, { id: 'cjob_json1', name: 'JSON Job' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('list', [], {}, true);
      const out = stdoutCapture.join('');
      const parsed = JSON.parse(out);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed.length).toBe(1);
      expect(parsed[0].name).toBe('JSON Job');
    });
  });

  // =========================================================================
  // CREATE
  // =========================================================================

  describe('cron create', () => {
    it('creates a job with required fields', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('create', [], {
        name: 'My New Job',
        kind: 'every',
        config: JSON.stringify({ everyMs: 600000 }),
        message: 'Run this task',
      }, false);

      const out = stdoutCapture.join('');
      expect(out).toContain('Created job:');

      // Verify it was inserted in DB
      const rows = testDb.prepare('SELECT * FROM cron_jobs').all() as Array<Record<string, unknown>>;
      expect(rows.length).toBe(1);
      expect(rows[0].name).toBe('My New Job');
      expect(rows[0].schedule_kind).toBe('every');
      const payload = JSON.parse(rows[0].payload as string);
      expect(payload.message).toBe('Run this task');
    });

    it('generates a unique job ID', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('create', [], {
        name: 'ID Test',
        kind: 'cron',
        config: JSON.stringify({ expr: '0 9 * * 1-5' }),
        message: 'Test',
      }, false);

      const rows = testDb.prepare('SELECT id FROM cron_jobs').all() as Array<Record<string, unknown>>;
      expect(rows.length).toBe(1);
      // ID should start with cjob_
      expect((rows[0].id as string).startsWith('cjob_')).toBe(true);
    });

    it('returns JSON result with jobId in json mode', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('create', [], {
        name: 'JSON Create',
        kind: 'every',
        config: JSON.stringify({ everyMs: 600000 }),
        message: 'Test',
      }, true);

      const out = stdoutCapture.join('');
      const parsed = JSON.parse(out);
      expect(parsed.id).toBeDefined();
      expect(parsed.name).toBe('JSON Create');
    });

    it('enforces agent rate limit of 20 jobs', async () => {
      // Insert 20 agent-created jobs
      for (let i = 0; i < 20; i++) {
        insertTestJob(testDb, {
          id: `cjob_agent${i.toString().padStart(3, '0')}`,
          name: `Agent Job ${i}`,
          created_by: 'agent',
        });
      }

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('create', [], {
          name: 'One Too Many',
          kind: 'every',
          config: JSON.stringify({ everyMs: 600000 }),
          message: 'Should fail',
        }, false);
      } catch (e) {
        // process.exit throws
      }

      // Should have error output
      expect(exitCode).toBe(1);
    });

    it('sets created_by to "agent" for CLI-created jobs', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('create', [], {
        name: 'User Job',
        kind: 'every',
        config: JSON.stringify({ everyMs: 600000 }),
        message: 'Test',
      }, false);

      const rows = testDb.prepare('SELECT created_by FROM cron_jobs').all() as Array<Record<string, unknown>>;
      expect(rows[0].created_by).toBe('agent');
    });

    it('stores model and workflow in payload', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('create', [], {
        name: 'Full Payload',
        kind: 'every',
        config: JSON.stringify({ everyMs: 600000 }),
        message: 'Main message',
        // Bare ids like 'sonnet' are rejected at create (resolvePiModelRoute would
        // throw PiModelRouteError at dispatch) — use a real route.
        model: 'google/gemini-2.5-flash',
        workflow: 'review',
      }, false);

      const rows = testDb.prepare('SELECT payload FROM cron_jobs').all() as Array<Record<string, unknown>>;
      const payload = JSON.parse(rows[0].payload as string);
      expect(payload.message).toBe('Main message');
      expect(payload.model).toBe('google/gemini-2.5-flash');
      expect(payload.workflow).toBe('review');
    });

    it('rejects provider-less Pi model ids at create', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await expect(
        run('create', [], {
          name: 'Bad Model',
          kind: 'every',
          config: JSON.stringify({ everyMs: 600000 }),
          message: 'x',
          model: 'sonnet',
        }, false),
      ).rejects.toThrow();
      const rows = testDb.prepare('SELECT id FROM cron_jobs').all();
      expect(rows).toHaveLength(0);
    });

    it('validates schedule and errors on invalid config', async () => {
      // computeNextRunAt returns null for invalid configs
      const { computeNextRunAt } = await import('../../../src-tauri/sidecar/cron/schedule-helpers.mjs');
      (computeNextRunAt as ReturnType<typeof vi.fn>).mockReturnValueOnce(null);

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('create', [], {
          name: 'Bad Schedule',
          kind: 'every',
          config: JSON.stringify({ everyMs: -1 }),
          message: 'Test',
        }, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('errors when --name is missing', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('create', [], {
          kind: 'every',
          config: JSON.stringify({ everyMs: 600000 }),
          message: 'Test',
        }, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('errors when --kind is missing', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('create', [], {
          name: 'Missing Kind',
          config: JSON.stringify({ everyMs: 600000 }),
          message: 'Test',
        }, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('ignores removed recipe flags — jobs are always agent mode', async () => {
      // The recipe CLI surface was removed 2026-07-04 (Composio execution
      // machinery is gone). Passing the old flags must not create a recipe
      // row — the guard in executor.mjs stays for legacy DB rows only.
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('create', [], {
        name: 'Recipe Job',
        kind: 'every',
        config: JSON.stringify({ everyMs: 600000 }),
        message: 'Ignored for recipe',
        'execution-mode': 'recipe',
        'recipe-slug': 'my-recipe',
        'recipe-inputs': JSON.stringify({ key: 'value' }),
      }, false);

      const rows = testDb.prepare('SELECT * FROM cron_jobs').all() as Array<Record<string, unknown>>;
      expect(rows[0].execution_mode).toBe('agent');
      expect(rows[0].recipe_slug).toBeNull();
      expect(JSON.parse(rows[0].recipe_inputs as string)).toEqual({});
    });

    it('handles approved-tools and services flags', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('create', [], {
        name: 'Tools Job',
        kind: 'every',
        config: JSON.stringify({ everyMs: 600000 }),
        message: 'Test',
        'approved-tools': JSON.stringify(['GMAIL_SEND_EMAIL', 'SLACK_POST_MESSAGE']),
        services: JSON.stringify(['gmail', 'slack']),
      }, false);

      const rows = testDb.prepare('SELECT * FROM cron_jobs').all() as Array<Record<string, unknown>>;
      expect(JSON.parse(rows[0].approved_tools as string)).toEqual(['GMAIL_SEND_EMAIL', 'SLACK_POST_MESSAGE']);
      expect(JSON.parse(rows[0].services as string)).toEqual(['gmail', 'slack']);
    });
  });

  // =========================================================================
  // UPDATE
  // =========================================================================

  describe('cron update', () => {
    it('updates job name', async () => {
      insertTestJob(testDb, { id: 'cjob_upd001' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('update', ['cjob_upd001'], { name: 'Updated Name' }, false);

      const out = stdoutCapture.join('');
      expect(out).toContain('Updated job:');
      expect(out).toContain('cjob_upd001');

      const row = testDb.prepare('SELECT name FROM cron_jobs WHERE id = ?').get('cjob_upd001') as Record<string, unknown>;
      expect(row.name).toBe('Updated Name');
    });

    it('updates enabled flag', async () => {
      insertTestJob(testDb, { id: 'cjob_upd002', enabled: 1 });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('update', ['cjob_upd002'], { enabled: 'false' }, false);

      const row = testDb.prepare('SELECT enabled FROM cron_jobs WHERE id = ?').get('cjob_upd002') as Record<string, unknown>;
      expect(row.enabled).toBe(0);
    });

    it('merges message into existing payload', async () => {
      insertTestJob(testDb, {
        id: 'cjob_upd003',
        payload: JSON.stringify({ message: 'Original', model: 'opus' }),
      });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('update', ['cjob_upd003'], { message: 'Updated message' }, false);

      const row = testDb.prepare('SELECT payload FROM cron_jobs WHERE id = ?').get('cjob_upd003') as Record<string, unknown>;
      const payload = JSON.parse(row.payload as string);
      expect(payload.message).toBe('Updated message');
      expect(payload.model).toBe('opus'); // preserved
    });

    it('errors when job not found', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('update', ['cjob_nonexistent'], { name: 'New Name' }, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('errors when no job-id provided', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('update', [], { name: 'New Name' }, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('returns JSON on success in json mode', async () => {
      insertTestJob(testDb, { id: 'cjob_upd005' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('update', ['cjob_upd005'], { name: 'JSON Updated' }, true);

      const out = stdoutCapture.join('');
      const parsed = JSON.parse(out);
      expect(parsed.id).toBe('cjob_upd005');
      expect(parsed.success).toBe(true);
    });

    it('recomputes next_run_at when schedule changes', async () => {
      insertTestJob(testDb, {
        id: 'cjob_upd006',
        schedule_kind: 'every',
        schedule_config: JSON.stringify({ everyMs: 300000 }),
        next_run_at: '2026-03-19T10:05:00.000Z',
      });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('update', ['cjob_upd006'], {
        kind: 'cron',
        config: JSON.stringify({ expr: '0 9 * * 1-5' }),
      }, false);

      const row = testDb.prepare('SELECT next_run_at, schedule_kind FROM cron_jobs WHERE id = ?').get('cjob_upd006') as Record<string, unknown>;
      expect(row.schedule_kind).toBe('cron');
      // computeNextRunAt mock returns '2026-04-01T09:00:00.000Z' for cron
      expect(row.next_run_at).toBe('2026-04-01T09:00:00.000Z');
    });
  });

  // =========================================================================
  // DELETE
  // =========================================================================

  describe('cron delete', () => {
    it('deletes an existing job', async () => {
      insertTestJob(testDb, { id: 'cjob_del001' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('delete', ['cjob_del001'], {}, false);

      const out = stdoutCapture.join('');
      expect(out).toContain('Deleted job:');
      expect(out).toContain('cjob_del001');

      const row = testDb.prepare('SELECT * FROM cron_jobs WHERE id = ?').get('cjob_del001');
      expect(row).toBeUndefined();
    });

    it('errors when job not found', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('delete', ['cjob_nonexistent'], {}, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('errors when no job-id provided', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('delete', [], {}, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('returns JSON on success in json mode', async () => {
      insertTestJob(testDb, { id: 'cjob_del003' });

      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      await run('delete', ['cjob_del003'], {}, true);

      const out = stdoutCapture.join('');
      const parsed = JSON.parse(out);
      expect(parsed.id).toBe('cjob_del003');
      expect(parsed.success).toBe(true);
    });
  });

  // =========================================================================
  // UNKNOWN COMMAND
  // =========================================================================

  describe('unknown command', () => {
    it('exits with error for unknown subcommand', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run('frobnicate', [], {}, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });

    it('exits with error when no subcommand given', async () => {
      const { run } = await import('../../../src-tauri/sidecar/cli/commands/cron.mjs');
      try {
        await run(null, [], {}, false);
      } catch (e) {
        // process.exit throws
      }

      expect(exitCode).toBe(1);
    });
  });
});
