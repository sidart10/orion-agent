/**
 * Status Migration Integration Test (0034_para_status_simplification)
 *
 * Verifies the UP and DOWN migration round-trip:
 * - Seeds DB with old status values
 * - Runs UP migration
 * - Verifies all tasks have new status values
 * - Runs DOWN migration
 * - Verifies reverse mapping (lossy: todo->registered, blocked->paused)
 *
 * Uses better-sqlite3 with an in-memory DB to avoid touching real databases.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import Database from 'better-sqlite3';
import { applyMigrations } from '@/db/migrations/runner';

const MIGRATIONS_DIR = join(__dirname, '../../../src/db/migrations');

// Read migration SQL files
const upSQL = readFileSync(join(MIGRATIONS_DIR, '0034_para_status_simplification.sql'), 'utf-8');
const downSQL = readFileSync(join(MIGRATIONS_DIR, '0034_para_status_simplification_down.sql'), 'utf-8');

// =============================================================================
// Test data: old status values covering all migration paths
// =============================================================================

const OLD_STATUS_TASKS = [
  { id: 'task_reg', title: 'Registered task', status: 'registered' },
  { id: 'task_plan', title: 'Planned task', status: 'planned' },
  { id: 'task_queue', title: 'Queued task', status: 'queued' },
  { id: 'task_exec', title: 'Executing task', status: 'executing' },
  { id: 'task_pause', title: 'Paused task', status: 'paused' },
  { id: 'task_comp', title: 'Completed task', status: 'completed' },
  { id: 'task_fail', title: 'Failed task', status: 'failed' },
];

// Expected new statuses after UP migration
const EXPECTED_UP = new Map([
  ['task_reg', 'todo'],
  ['task_plan', 'todo'],
  ['task_queue', 'queued'],
  ['task_exec', 'in_progress'],
  ['task_pause', 'blocked'],
  ['task_comp', 'done'],
  ['task_fail', 'blocked'],
]);

// Expected statuses after DOWN migration (lossy)
const EXPECTED_DOWN = new Map([
  ['task_reg', 'registered'],       // todo -> registered (canonical)
  ['task_plan', 'registered'],      // todo -> registered (lossy: was planned)
  ['task_queue', 'queued'],         // queued stays queued
  ['task_exec', 'executing'],       // in_progress -> executing
  ['task_pause', 'paused'],         // blocked -> paused (canonical)
  ['task_comp', 'completed'],       // done -> completed
  ['task_fail', 'paused'],          // blocked -> paused (lossy: was failed)
]);

interface MigrationAdapter {
  execute(query: string, params?: unknown[]): Promise<void>;
  select<T>(query: string, params?: unknown[]): Promise<T[]>;
}

function makeMigrationAdapter(db: Database.Database): MigrationAdapter {
  return {
    async execute(query: string, params?: unknown[]): Promise<void> {
      if (params && params.length > 0) {
        db.prepare(query).run(...params);
      } else {
        db.exec(query);
      }
    },
    async select<T>(query: string, params?: unknown[]): Promise<T[]> {
      const stmt = db.prepare(query);
      return (params && params.length > 0
        ? stmt.all(...params)
        : stmt.all()) as T[];
    },
  };
}

function createSentinelRegressionSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE entity_changes (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      field_name TEXT,
      old_value TEXT,
      new_value TEXT,
      change_type TEXT NOT NULL,
      detected_at TEXT NOT NULL DEFAULT (datetime('now')),
      source TEXT NOT NULL DEFAULT 'system',
      conversation_id TEXT
    );
  `);
}

function seedSentinelVersions(db: Database.Database): void {
  const insert = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
  // Keep every current migration except the two this regression test is
  // designed to backfill. Later migrations may depend on historical tables
  // that this deliberately minimal sentinel schema does not model
  // (0061 ALTERs `conversations`, which this fixture never creates).
  for (const version of [48, 49, 54, 55, 58, 59, 60, 61, 9009]) {
    insert.run(version);
  }
}

function seedSentinelTask(db: Database.Database, id: string, status: string): void {
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, created_at, updated_at)
     VALUES (?, ?, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
  ).run(id, `Task ${id}`, status);
}

function sentinelStatusOf(db: Database.Database, id: string): string | undefined {
  const row = db
    .prepare('SELECT status FROM para_tasks WHERE id = ?')
    .get(id) as { status: string } | undefined;
  return row?.status;
}

function sentinelTableExists(db: Database.Database, name: string): boolean {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(name) !== undefined
  );
}

function sentinelTriggerNames(db: Database.Database): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name")
      .all() as { name: string }[]
  ).map((row) => row.name);
}

function sentinelMigrationStamps(db: Database.Database): number[] {
  return (
    db
      .prepare(
        'SELECT version FROM schema_migrations WHERE version IN (56, 57) ORDER BY version',
      )
      .all() as { version: number }[]
  ).map((row) => row.version);
}

// =============================================================================
// Tests
// =============================================================================

describe('Status Migration 0034 — round-trip', () => {
  let db: InstanceType<typeof Database>;

  beforeEach(() => {
    db = new Database(':memory:');

    // Create a minimal para_tasks table matching the schema
    db.exec(`
      CREATE TABLE para_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'registered',
        priority INTEGER DEFAULT 3,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      )
    `);

    // Seed with old status values
    const insert = db.prepare('INSERT INTO para_tasks (id, title, status) VALUES (?, ?, ?)');
    for (const task of OLD_STATUS_TASKS) {
      insert.run(task.id, task.title, task.status);
    }
  });

  afterEach(() => {
    db.close();
  });

  it('UP migration converts all old statuses to new vocabulary', () => {
    // Run UP migration
    db.exec(upSQL);

    // Verify each task has the expected new status
    const tasks = db.prepare('SELECT id, status FROM para_tasks ORDER BY id').all() as Array<{ id: string; status: string }>;

    for (const task of tasks) {
      expect(task.status).toBe(EXPECTED_UP.get(task.id));
    }
  });

  it('UP migration produces only valid new statuses', () => {
    db.exec(upSQL);

    const validStatuses = new Set(['todo', 'queued', 'in_progress', 'done', 'blocked']);
    const tasks = db.prepare('SELECT id, status FROM para_tasks').all() as Array<{ id: string; status: string }>;

    for (const task of tasks) {
      expect(validStatuses.has(task.status)).toBe(true);
    }
  });

  it('UP migration preserves queued status unchanged', () => {
    db.exec(upSQL);

    const task = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_queue'").get() as { status: string };
    expect(task.status).toBe('queued');
  });

  it('UP migration maps both paused and failed to blocked', () => {
    db.exec(upSQL);

    const paused = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_pause'").get() as { status: string };
    const failed = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_fail'").get() as { status: string };

    expect(paused.status).toBe('blocked');
    expect(failed.status).toBe('blocked');
  });

  it('DOWN migration reverses the mapping (lossy for todo/blocked)', () => {
    // Run UP then DOWN
    db.exec(upSQL);
    db.exec(downSQL);

    const tasks = db.prepare('SELECT id, status FROM para_tasks ORDER BY id').all() as Array<{ id: string; status: string }>;

    for (const task of tasks) {
      expect(task.status).toBe(EXPECTED_DOWN.get(task.id));
    }
  });

  it('DOWN migration: todo->registered is canonical (planned is lost)', () => {
    db.exec(upSQL);
    db.exec(downSQL);

    // Both registered and planned became todo in UP, then both become registered in DOWN
    const reg = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_reg'").get() as { status: string };
    const plan = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_plan'").get() as { status: string };

    expect(reg.status).toBe('registered');
    expect(plan.status).toBe('registered'); // lossy: was 'planned' originally
  });

  it('DOWN migration: blocked->paused is canonical (failed is lost)', () => {
    db.exec(upSQL);
    db.exec(downSQL);

    // Both paused and failed became blocked in UP, then both become paused in DOWN
    const paused = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_pause'").get() as { status: string };
    const failed = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_fail'").get() as { status: string };

    expect(paused.status).toBe('paused');
    expect(failed.status).toBe('paused'); // lossy: was 'failed' originally
  });

  it('UP migration is idempotent (running twice is safe)', () => {
    db.exec(upSQL);
    db.exec(upSQL); // second run should be no-op (no rows match old statuses)

    const tasks = db.prepare('SELECT id, status FROM para_tasks ORDER BY id').all() as Array<{ id: string; status: string }>;
    for (const task of tasks) {
      expect(task.status).toBe(EXPECTED_UP.get(task.id));
    }
  });

  it('migration preserves task count (no rows deleted)', () => {
    const countBefore = (db.prepare('SELECT COUNT(*) as c FROM para_tasks').get() as { c: number }).c;

    db.exec(upSQL);
    const countAfterUp = (db.prepare('SELECT COUNT(*) as c FROM para_tasks').get() as { c: number }).c;

    db.exec(downSQL);
    const countAfterDown = (db.prepare('SELECT COUNT(*) as c FROM para_tasks').get() as { c: number }).c;

    expect(countBefore).toBe(OLD_STATUS_TASKS.length);
    expect(countAfterUp).toBe(OLD_STATUS_TASKS.length);
    expect(countAfterDown).toBe(OLD_STATUS_TASKS.length);
  });

  it('migration does not affect tasks already in new status', () => {
    // Add a task already in 'done' status before UP
    db.prepare("INSERT INTO para_tasks (id, title, status) VALUES ('task_already_done', 'Already done', 'done')").run();

    db.exec(upSQL);

    const task = db.prepare("SELECT status FROM para_tasks WHERE id = 'task_already_done'").get() as { status: string };
    expect(task.status).toBe('done'); // unchanged
  });
});

describe('Migration runner fast-path completeness gate', () => {
  it('runs required 0056 and 0057 migrations when a future sentinel version is present', async () => {
    const db = new Database(':memory:');
    try {
      createSentinelRegressionSchema(db);
      seedSentinelVersions(db);
      seedSentinelTask(db, 'task_registered', 'registered');
      seedSentinelTask(db, 'task_executing', 'executing');
      seedSentinelTask(db, 'task_completed', 'completed');
      seedSentinelTask(db, 'task_queued', 'queued');

      await applyMigrations(makeMigrationAdapter(db));

      expect(sentinelMigrationStamps(db)).toEqual([56, 57]);
      // 0056 ran (stamp above), then 0066 dropped the social publishing
      // tables again — the feature was removed.
      expect(sentinelTableExists(db, 'social_scheduled_posts')).toBe(false);
      expect(sentinelTableExists(db, 'social_connected_accounts')).toBe(false);
      expect(sentinelStatusOf(db, 'task_registered')).toBe('todo');
      expect(sentinelStatusOf(db, 'task_executing')).toBe('in_progress');
      expect(sentinelStatusOf(db, 'task_completed')).toBe('done');
      expect(sentinelStatusOf(db, 'task_queued')).toBe('queued');
      expect(sentinelTriggerNames(db)).toContain('trg_para_tasks_status_audit');
    } finally {
      db.close();
    }
  });
});
