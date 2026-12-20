/**
 * Migrations against a POOLED connection, the way the app really runs them.
 *
 * In the app, migrations go through tauri-plugin-sql, whose SQLite backend is an sqlx pool
 * (up to 10 connections; tauri-plugin-sql 2.4 `Pool::connect`). Each `db.execute()` may land on
 * a different connection. A connection that last read the schema before another connection
 * dropped a table still has the old schema cached, and SQLite raises some errors while
 * *preparing* a statement, from that cache. So the table-rebuild dance
 *   CREATE x_new → COPY → DROP x → ALTER TABLE x_new RENAME TO x
 * split over separate execute() calls could fail at the RENAME with "there is already another
 * table or index with this name: x", leaving x dropped and x_new orphaned. A brand-new profile
 * then failed migration 0019 every launch ("Database Error: Failed to initialize database").
 * Found by the Linux E2E run (PR #702).
 *
 * Every other migration spec uses ONE better-sqlite3 connection, which can't show this. This one
 * round-robins execute()/select() over two connections to the same file.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LATEST_MIGRATION_VERSION } from '@/db/migrations/runner';
import { initializeDatabaseWithConnection } from '@/db/init';

interface IDatabase {
  execute(query: string, params?: unknown[]): Promise<void>;
  select<T>(query: string, params?: unknown[]): Promise<T[]>;
}

function run(conn: Database.Database, query: string, params?: unknown[]): void {
  if (params && params.length > 0) conn.prepare(query).run(...(params as unknown[]));
  else conn.exec(query);
}

/** Two connections, alternated per call, like sqlx handing out pooled connections. */
function pooledAdapter(conns: Database.Database[]): IDatabase {
  let next = 0;
  const pick = () => conns[next++ % conns.length];
  return {
    async execute(query, params) {
      run(pick(), query, params);
    },
    async select<T>(query: string, params?: unknown[]) {
      const stmt = pick().prepare(query);
      return (params && params.length > 0 ? stmt.all(...(params as unknown[])) : stmt.all()) as T[];
    },
  };
}

const tableExists = (conn: Database.Database, name: string) =>
  Boolean(conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

describe('migrations over a pooled connection', () => {
  let dir: string;
  let conns: Database.Database[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orion-pooled-mig-'));
    const file = join(dir, 'orion.db');
    conns = [new Database(file), new Database(file)];
    for (const c of conns) c.pragma('journal_mode = WAL');
    // In the app Rust opens the profile DB first and creates these tables; migrations read them.
    conns[0].exec(`
      CREATE TABLE IF NOT EXISTS mcp_tool_permissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server_name TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        permission TEXT NOT NULL DEFAULT 'ask' CHECK (permission IN ('allow', 'ask', 'block')),
        project_path TEXT NOT NULL DEFAULT '__global__',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(server_name, tool_name, project_path)
      );
      -- Rust creates this too (src-tauri/src/memory/schema.rs); PARA audit triggers write to it.
      CREATE TABLE IF NOT EXISTS entity_changes (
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
      )`);
    // Both connections load the (empty) schema up front, as pooled connections that have
    // served earlier queries would have.
    for (const c of conns) c.prepare('SELECT count(*) FROM sqlite_master').get();
  });

  afterEach(() => {
    for (const c of conns) c.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('POOL-001: a fresh profile migrates to the latest version', async () => {
    await initializeDatabaseWithConnection(pooledAdapter(conns));

    const fresh = conns[0];
    const max = fresh.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number };
    expect(max.v).toBe(LATEST_MIGRATION_VERSION);
    for (const t of ['cron_jobs', 'slash_commands']) expect(tableExists(fresh, t)).toBe(true);
    for (const t of ['cron_jobs_new', 'slash_commands_new', 'slash_commands_v3', 'para_tasks_new']) {
      expect(tableExists(fresh, t)).toBe(false);
    }
  });

  it('POOL-002: a profile left half-rebuilt by an earlier launch recovers on the next launch', async () => {
    // First launch: reproduce the failure the Linux E2E run found. 0019 runs CREATE, COPY and
    // DROP, then its RENAME fails, leaving cron_jobs dropped and cron_jobs_new orphaned.
    const RENAME = /ALTER TABLE cron_jobs_new RENAME TO cron_jobs;?/;
    const pooled = pooledAdapter(conns);
    let injected = false;
    const crashingRename: IDatabase = {
      async execute(query, params) {
        if (!injected && RENAME.test(query)) {
          injected = true;
          // A user's existing cron job, which must survive the crash and the recovery.
          conns[0].exec(`INSERT INTO cron_jobs
            (id, name, schedule_kind, schedule_config, payload, created_at, updated_at)
            VALUES ('job-1', 'Morning brief', 'cron', '{"expr":"0 8 * * *"}', '{}',
                    datetime('now'), datetime('now'))`);
          await pooled.execute(query.replace(RENAME, ''), params);
          throw new Error('there is already another table or index with this name: cron_jobs');
        }
        await pooled.execute(query, params);
      },
      select: (q, p) => pooled.select(q, p),
    };
    await expect(initializeDatabaseWithConnection(crashingRename)).rejects.toThrow();
    const c = conns[0];
    expect(injected).toBe(true);
    expect(tableExists(c, 'cron_jobs')).toBe(false);
    expect(tableExists(c, 'cron_jobs_new')).toBe(true);

    // Next launch: migrates to the latest version without losing the job. (0015 re-creates an
    // empty cron_jobs, and 0019's rebuild copies it into the leftover cron_jobs_new, which still
    // holds the user's rows, before renaming.)
    await initializeDatabaseWithConnection(pooledAdapter(conns));

    expect(tableExists(c, 'cron_jobs')).toBe(true);
    expect(tableExists(c, 'cron_jobs_new')).toBe(false);
    const cols = (c.pragma('table_info(cron_jobs)') as { name: string }[]).map((r) => r.name);
    expect(cols).toContain('trigger_slug');
    const job = c.prepare("SELECT name FROM cron_jobs WHERE id = 'job-1'").get() as { name: string } | undefined;
    expect(job?.name).toBe('Morning brief');
    const max = c.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number };
    expect(max.v).toBe(LATEST_MIGRATION_VERSION);
  });

  it('POOL-003: a launch killed mid-0036 (after DROP, before RENAME) keeps the tasks', async () => {
    // First launch: 0036's batch runs CREATE para_tasks_new, COPY and DROP para_tasks, then the
    // process dies before the RENAME. A user task inserted just before the batch must survive.
    const RENAME = /ALTER TABLE para_tasks_new RENAME TO para_tasks;?/;
    const pooled = pooledAdapter(conns);
    let injected = false;
    const killedBeforeRename: IDatabase = {
      async execute(query, params) {
        if (!injected && RENAME.test(query) && /DROP TABLE para_tasks;/.test(query)) {
          injected = true;
          conns[0].exec(`INSERT INTO para_tasks (id, title, status, priority, source_path, created_at, updated_at)
            VALUES ('task-1', 'File taxes', 'todo', 'high', 'Projects/home/tasks.md', datetime('now'), datetime('now'))`);
          await pooled.execute(query.replace(RENAME, ''), params);
          throw new Error('SIGKILL');
        }
        await pooled.execute(query, params);
      },
      select: (q, p) => pooled.select(q, p),
    };
    await expect(initializeDatabaseWithConnection(killedBeforeRename)).rejects.toThrow('SIGKILL');
    const c = conns[0];
    expect(injected).toBe(true);
    expect(tableExists(c, 'para_tasks')).toBe(false);
    expect(tableExists(c, 'para_tasks_new')).toBe(true);

    // Next launch: recovers to the latest version with the task in para_tasks, migrated values.
    await initializeDatabaseWithConnection(pooledAdapter(conns));

    expect(tableExists(c, 'para_tasks')).toBe(true);
    expect(tableExists(c, 'para_tasks_new')).toBe(false);
    const task = c.prepare("SELECT title, status, priority FROM para_tasks WHERE id = 'task-1'").get() as
      | { title: string; status: string; priority: number }
      | undefined;
    // 0036 maps 'high' → 2; 0057 later re-sweeps statuses to the canonical 'todo'.
    expect(task).toEqual({ title: 'File taxes', status: 'todo', priority: 2 });
    const max = c.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number };
    expect(max.v).toBe(LATEST_MIGRATION_VERSION);
  });
});
