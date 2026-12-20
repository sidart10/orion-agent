/**
 * Migration 0066: drop the social publishing mirror tables that 0056 created.
 *
 * The feature was removed. 0056 stays shipped (existing installs already ran
 * it); 0066 removes its tables + indexes. This spec pins the runner side, the
 * .sql artifact pair, and the chaining.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyMigration0066, LATEST_MIGRATION_VERSION } from '@/db/migrations/runner';
import type { IDatabase } from '@/db/types';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
const upSql = read('src/db/migrations/0066_drop_social_publishing_up.sql');
const downSql = read('src/db/migrations/0066_drop_social_publishing_down.sql');
const up0056Sql = read('src/db/migrations/0056_social_publishing_up.sql');
const runnerSource = read('src/db/migrations/runner.ts');

function runnerAdapter(sqlite: InstanceType<typeof DatabaseSync>): IDatabase {
  return {
    execute: async (sql: string) => {
      sqlite.exec(sql);
    },
    select: async <T>(sql: string) => sqlite.prepare(sql).all() as T[],
  };
}

function emptyDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);');
  return sqlite;
}

const socialObjects = (sqlite: InstanceType<typeof DatabaseSync>) =>
  (
    sqlite
      .prepare("SELECT name FROM sqlite_master WHERE name LIKE '%social%' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((r) => r.name);

const stamped = (sqlite: InstanceType<typeof DatabaseSync>, version: number) =>
  sqlite.prepare(`SELECT version FROM schema_migrations WHERE version = ${version}`).all().length;

describe('migration 0066 — drop social publishing tables', () => {
  it('drops every table + index 0056 created, stamps 66, and is idempotent', async () => {
    const sqlite = emptyDatabase();
    // applyMigration0056 is private; its .sql artifact mirrors it byte-for-byte.
    sqlite.exec(up0056Sql);
    sqlite.exec("INSERT INTO social_scheduled_posts (id) VALUES ('p1')");
    expect(socialObjects(sqlite).length).toBeGreaterThan(0);

    await applyMigration0066(runnerAdapter(sqlite));
    await applyMigration0066(runnerAdapter(sqlite));

    expect(socialObjects(sqlite)).toEqual([]);
    expect(stamped(sqlite, 66)).toBe(1);
  });

  it('is a no-op on a database that never had the tables', async () => {
    const sqlite = emptyDatabase();
    await applyMigration0066(runnerAdapter(sqlite));
    expect(socialObjects(sqlite)).toEqual([]);
    expect(stamped(sqlite, 66)).toBe(1);
  });

  it('the up.sql artifact matches the runner', async () => {
    const fromSql = emptyDatabase();
    fromSql.exec(up0056Sql);
    fromSql.exec(upSql);
    expect(socialObjects(fromSql)).toEqual([]);
    expect(stamped(fromSql, 66)).toBe(1);
  });

  it('down recreates the 0056 schema and removes the 66 stamp', () => {
    const reference = emptyDatabase();
    reference.exec(up0056Sql);

    const sqlite = emptyDatabase();
    sqlite.exec(up0056Sql);
    sqlite.exec(upSql);
    sqlite.exec(downSql);

    expect(socialObjects(sqlite)).toEqual(socialObjects(reference));
    for (const table of ['social_scheduled_posts', 'social_connected_accounts']) {
      expect(sqlite.prepare(`PRAGMA table_info(${table})`).all()).toEqual(
        reference.prepare(`PRAGMA table_info(${table})`).all(),
      );
    }
    expect(stamped(sqlite, 66)).toBe(0);
    expect(downSql.indexOf('DELETE FROM schema_migrations')).toBeLessThan(
      downSql.indexOf('CREATE TABLE'),
    );
  });

  it('is chained in every runner path and the latest version covers it', () => {
    expect(LATEST_MIGRATION_VERSION).toBeGreaterThanOrEqual(66);
    expect(runnerSource).toContain('export async function applyMigration0066');
    expect(runnerSource.match(/await applyMigration0066\(db\);/g)).toHaveLength(3);
  });
});
