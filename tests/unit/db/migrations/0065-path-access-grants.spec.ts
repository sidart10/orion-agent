/**
 * #587 Phase C2 (D2) — migration 0065: durable, operation-bound path grants.
 *
 * The table is ALSO created defensively by Rust (`path_grants::ensure_table`),
 * so the two DDLs must agree; this spec pins the runner side and the
 * invariants the CHECK constraints enforce (one resource × one capability ×
 * one scope; global rows carry the `__global__` sentinel; nothing but
 * `allow`).
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyMigration0065, LATEST_MIGRATION_VERSION } from '@/db/migrations/runner';
import type { IDatabase } from '@/db/types';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

const upSql = readFileSync(join(process.cwd(), 'src/db/migrations/0065_path_access_grants_up.sql'), 'utf8');
const downSql = readFileSync(join(process.cwd(), 'src/db/migrations/0065_path_access_grants_down.sql'), 'utf8');
const runnerSource = readFileSync(join(process.cwd(), 'src/db/migrations/runner.ts'), 'utf8');
const rustSource = readFileSync(join(process.cwd(), 'src-tauri/src/path_grants.rs'), 'utf8');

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

const columns = (sqlite: InstanceType<typeof DatabaseSync>) =>
  (sqlite.prepare('PRAGMA table_info(path_access_grants)').all() as Array<{ name: string }>).map((c) => c.name);

describe('migration 0065 — path_access_grants', () => {
  it('creates the table + indexes, stamps 65, and is idempotent', async () => {
    const sqlite = emptyDatabase();
    await applyMigration0065(runnerAdapter(sqlite));
    await applyMigration0065(runnerAdapter(sqlite));

    expect(columns(sqlite)).toEqual([
      'id', 'resource_path', 'capability', 'kind', 'recursive', 'scope_kind', 'project_path',
      'decision', 'state', 'revision', 'request_id', 'source', 'created_at', 'updated_at',
    ]);
    expect(
      (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'path_access_grants'").all() as Array<{ name: string }>)
        .map((i) => i.name)
        .sort(),
    ).toEqual(expect.arrayContaining(['idx_path_grants_lookup', 'idx_path_grants_request']));
    expect(sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 65').all()).toHaveLength(1);
  });

  it('enforces one resource × one capability × one scope, and the scope sentinel', async () => {
    const sqlite = emptyDatabase();
    await applyMigration0065(runnerAdapter(sqlite));
    const insert = sqlite.prepare(
      `INSERT INTO path_access_grants (resource_path, capability, kind, recursive, scope_kind, project_path)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insert.run('/Users/me/Pictures', 'write', 'directory', 1, 'global', '__global__');
    // Same resource, different capability = a distinct row (never implied).
    insert.run('/Users/me/Pictures', 'read', 'directory', 1, 'global', '__global__');
    // Same resource + capability + scope = duplicate.
    expect(() => insert.run('/Users/me/Pictures', 'write', 'directory', 1, 'global', '__global__')).toThrow();
    // Global rows must carry the sentinel; project rows must not.
    expect(() => insert.run('/x', 'write', 'file', 0, 'global', '/vault/p')).toThrow();
    expect(() => insert.run('/x', 'write', 'file', 0, 'project', '__global__')).toThrow();
    expect(() => insert.run('/x', 'execute', 'file', 0, 'global', '__global__')).toThrow();
    expect(() => insert.run('', 'write', 'file', 0, 'global', '__global__')).toThrow();
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO path_access_grants (resource_path, capability, kind, recursive, scope_kind, project_path, decision)
           VALUES ('/x', 'write', 'file', 0, 'global', '__global__', 'block')`,
        )
        .run(),
    ).toThrow();
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM path_access_grants').get()).toEqual({ n: 2 });
  });

  it('the up.sql artifact matches the runner and the Rust defensive DDL', async () => {
    const fromSql = emptyDatabase();
    fromSql.exec(upSql);
    const fromRunner = emptyDatabase();
    await applyMigration0065(runnerAdapter(fromRunner));
    expect(columns(fromSql)).toEqual(columns(fromRunner));
    expect(fromSql.prepare('SELECT version FROM schema_migrations WHERE version = 65').all()).toHaveLength(1);
    // Rust creates the same table defensively (send_message reads grants on every query).
    expect(rustSource).toContain('CREATE TABLE IF NOT EXISTS path_access_grants');
    expect(rustSource).toContain("UNIQUE(resource_path, capability, project_path)");
  });

  it('down removes its stamp before dropping the table (everyone prompts again — the safe direction)', () => {
    const sqlite = emptyDatabase();
    sqlite.exec(upSql);
    sqlite.exec(downSql);
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'path_access_grants'").get()).toBeUndefined();
    expect(sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 65').get()).toBeUndefined();
    expect(downSql.indexOf('DELETE FROM schema_migrations')).toBeLessThan(downSql.indexOf('DROP TABLE'));
  });

  it('is chained in every runner path and the latest version covers it', () => {
    expect(LATEST_MIGRATION_VERSION).toBeGreaterThanOrEqual(65);
    expect(runnerSource).toContain('export async function applyMigration0065');
    expect(runnerSource.match(/await applyMigration0065\(db\);/g)).toHaveLength(3);
  });
});
