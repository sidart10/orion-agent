/**
 * Ticket 2A — migration 0063: immutable database instance identity.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseLatestMigrationVersion } from '../../../helpers/migration-runner-source';
import {
  applyMigration0063,
  applyMigrations,
  canonicalizeDatabaseIdentityTriggerSql,
} from '@/db/migrations/runner';
import type { IDatabase } from '@/db/types';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

const upPath = join(process.cwd(), 'src/db/migrations/0063_active_database_identity_up.sql');
const downPath = join(process.cwd(), 'src/db/migrations/0063_active_database_identity_down.sql');
const upSql = existsSync(upPath) ? readFileSync(upPath, 'utf8') : '';
const downSql = existsSync(downPath) ? readFileSync(downPath, 'utf8') : '';
const runnerSource = readFileSync(join(process.cwd(), 'src/db/migrations/runner.ts'), 'utf8');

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

function rotatingRunnerAdapter(connections: Array<InstanceType<typeof DatabaseSync>>): {
  db: IDatabase;
  connectionIndexes: number[];
} {
  let callIndex = 0;
  const connectionIndexes: number[] = [];
  const nextConnection = () => {
    const connectionIndex = callIndex % connections.length;
    callIndex += 1;
    connectionIndexes.push(connectionIndex);
    return connections[connectionIndex];
  };
  return {
    connectionIndexes,
    db: {
      execute: async (sql: string) => {
        nextConnection().exec(sql);
      },
      select: async <T>(sql: string) => nextConnection().prepare(sql).all() as T[],
    },
  };
}

function canBeginAndRollback(sqlite: InstanceType<typeof DatabaseSync>): boolean {
  try {
    sqlite.exec('BEGIN; ROLLBACK;');
    return true;
  } catch {
    try {
      sqlite.exec('ROLLBACK;');
    } catch {
      // The connection may already have rolled back while reporting failure.
    }
    return false;
  }
}

function seedStampedIdentityWithTriggers(
  sqlite: InstanceType<typeof DatabaseSync>,
  triggerSql: string,
): string {
  const originalIdentity = 'a'.repeat(64);
  sqlite.exec(`
    CREATE TABLE orion_database_identity (
      singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
      instance_id TEXT NOT NULL UNIQUE
    ) WITHOUT ROWID;
    INSERT INTO orion_database_identity (singleton, instance_id)
    VALUES (1, '${originalIdentity}');
    ${triggerSql}
    INSERT INTO schema_migrations (version) VALUES (63);
  `);
  return originalIdentity;
}

describe('migration 0063 immutable active database identity', () => {
  it('ships paired up and down artifacts', () => {
    expect(existsSync(upPath)).toBe(true);
    expect(existsSync(downPath)).toBe(true);
  });

  it('creates exactly one valid lower-hex identity and stamps version 63', async () => {
    const sqlite = emptyDatabase();
    await applyMigration0063(runnerAdapter(sqlite));

    const rows = sqlite
      .prepare('SELECT singleton, instance_id FROM orion_database_identity')
      .all() as Array<{ singleton: number; instance_id: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ singleton: 1 });
    expect(rows[0].instance_id).toMatch(/^[0-9a-f]{64}$/);
    expect(
      sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 63').get(),
    ).toEqual({ version: 63 });
  });

  it('makes the singleton immutable against update, delete, and replace', async () => {
    const sqlite = emptyDatabase();
    await applyMigration0063(runnerAdapter(sqlite));
    const original = sqlite
      .prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1')
      .get() as { instance_id: string };

    expect(() =>
      sqlite
        .prepare('UPDATE orion_database_identity SET instance_id = ? WHERE singleton = 1')
        .run('b'.repeat(64)),
    ).toThrow();
    expect(() =>
      sqlite.prepare('DELETE FROM orion_database_identity WHERE singleton = 1').run(),
    ).toThrow();
    expect(() =>
      sqlite
        .prepare(
          'INSERT OR REPLACE INTO orion_database_identity (singleton, instance_id) VALUES (1, ?)',
        )
        .run('c'.repeat(64)),
    ).toThrow();
    expect(
      sqlite.prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1').get(),
    ).toEqual(original);
    expect(() => sqlite.exec('BEGIN; ROLLBACK;')).not.toThrow();
  });

  it('is idempotent and reconciles missing immutable guards without rotating identity', async () => {
    const sqlite = emptyDatabase();
    const db = runnerAdapter(sqlite);
    await applyMigration0063(db);
    const original = sqlite
      .prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1')
      .get() as { instance_id: string };
    sqlite.exec(`
      DROP TRIGGER trg_orion_database_identity_insert_immutable;
      DROP TRIGGER trg_orion_database_identity_update_immutable;
      DROP TRIGGER trg_orion_database_identity_delete_immutable;
    `);

    await applyMigration0063(db);

    expect(
      sqlite.prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1').get(),
    ).toEqual(original);
    expect(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'orion_database_identity' ORDER BY name",
        )
        .all(),
    ).toEqual([
      { name: 'trg_orion_database_identity_delete_immutable' },
      { name: 'trg_orion_database_identity_insert_immutable' },
      { name: 'trg_orion_database_identity_update_immutable' },
    ]);
  });

  it('rejects a malformed pre-existing identity instead of silently rotating it', async () => {
    const sqlite = emptyDatabase();
    sqlite.exec(`
      CREATE TABLE orion_database_identity (
        singleton INTEGER PRIMARY KEY,
        instance_id TEXT NOT NULL
      ) WITHOUT ROWID;
      INSERT INTO orion_database_identity (singleton, instance_id)
      VALUES (1, 'NOT-A-VALID-DATABASE-IDENTITY');
      INSERT INTO schema_migrations (version) VALUES (63);
    `);

    await expect(applyMigration0063(runnerAdapter(sqlite))).rejects.toThrow(/database identity/i);
    expect(
      sqlite.prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1').get(),
    ).toEqual({ instance_id: 'NOT-A-VALID-DATABASE-IDENTITY' });
  });

  it('fails closed without creating an identity table when version 63 is already stamped', async () => {
    const sqlite = emptyDatabase();
    sqlite.exec('INSERT INTO schema_migrations (version) VALUES (63);');

    await expect(applyMigration0063(runnerAdapter(sqlite))).rejects.toThrow(/database identity/i);

    expect(
      sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orion_database_identity'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 63').get(),
    ).toEqual({ version: 63 });
  });

  it('fails closed without minting an identity when a stamped singleton table is empty', async () => {
    const sqlite = emptyDatabase();
    sqlite.exec(`
      CREATE TABLE orion_database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        instance_id TEXT NOT NULL UNIQUE
      ) WITHOUT ROWID;
      INSERT INTO schema_migrations (version) VALUES (63);
    `);

    await expect(applyMigration0063(runnerAdapter(sqlite))).rejects.toThrow(/database identity/i);

    expect(
      sqlite.prepare('SELECT singleton, instance_id FROM orion_database_identity').all(),
    ).toEqual([]);
    expect(
      sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 63').get(),
    ).toEqual({ version: 63 });
  });

  it('rejects correctly named no-op guards without rotating the valid identity', async () => {
    const sqlite = emptyDatabase();
    const originalIdentity = 'a'.repeat(64);
    sqlite.exec(`
      CREATE TABLE orion_database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        instance_id TEXT NOT NULL UNIQUE
      ) WITHOUT ROWID;
      INSERT INTO orion_database_identity (singleton, instance_id)
      VALUES (1, '${originalIdentity}');
      CREATE TRIGGER trg_orion_database_identity_insert_immutable
      BEFORE INSERT ON orion_database_identity BEGIN SELECT 1; END;
      CREATE TRIGGER trg_orion_database_identity_update_immutable
      BEFORE UPDATE ON orion_database_identity BEGIN SELECT 1; END;
      CREATE TRIGGER trg_orion_database_identity_delete_immutable
      BEFORE DELETE ON orion_database_identity BEGIN SELECT 1; END;
      INSERT INTO schema_migrations (version) VALUES (63);
    `);

    await expect(applyMigration0063(runnerAdapter(sqlite))).rejects.toThrow(/database identity/i);

    expect(
      sqlite.prepare('SELECT singleton, instance_id FROM orion_database_identity').all(),
    ).toEqual([{ singleton: 1, instance_id: originalIdentity }]);
    expect(() => sqlite.exec('BEGIN; ROLLBACK;')).not.toThrow();
  });

  it('does not rely on IDatabase calls being served by one SQLite connection', async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'orion-0063-pool-'));
    const databasePath = join(tempRoot, 'orion.db');
    const first = new DatabaseSync(databasePath);
    const second = new DatabaseSync(databasePath);
    const connections = [first, second];
    const originalIdentity = 'a'.repeat(64);
    let rejection: unknown;
    let observedIdentity = '';
    let transactionsClean: boolean[] = [];
    let connectionIndexes: number[] = [];

    try {
      first.exec(`
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
        CREATE TABLE orion_database_identity (
          singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
          instance_id TEXT NOT NULL UNIQUE
        ) WITHOUT ROWID;
        INSERT INTO orion_database_identity (singleton, instance_id)
        VALUES (1, '${originalIdentity}');
        CREATE TRIGGER trg_orion_database_identity_insert_immutable
        BEFORE INSERT ON orion_database_identity BEGIN SELECT 1; END;
        CREATE TRIGGER trg_orion_database_identity_update_immutable
        BEFORE UPDATE ON orion_database_identity BEGIN SELECT 1; END;
        CREATE TRIGGER trg_orion_database_identity_delete_immutable
        BEFORE DELETE ON orion_database_identity BEGIN SELECT 1; END;
        INSERT INTO schema_migrations (version) VALUES (63);
      `);
      const rotating = rotatingRunnerAdapter(connections);
      connectionIndexes = rotating.connectionIndexes;
      try {
        await applyMigration0063(rotating.db);
      } catch (error) {
        rejection = error;
      }
      observedIdentity = (
        first
          .prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1')
          .get() as { instance_id: string }
      ).instance_id;
      transactionsClean = connections.map(canBeginAndRollback);
    } finally {
      first.close();
      second.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }

    expect(rejection).toBeInstanceOf(Error);
    expect(new Set(connectionIndexes)).toEqual(new Set([0, 1]));
    expect({ observedIdentity, transactionsClean }).toEqual({
      observedIdentity: originalIdentity,
      transactionsClean: [true, true],
    });
  });

  it('attests guards without mutation or savepoint statements through IDatabase', async () => {
    const sqlite = emptyDatabase();
    const adapter = runnerAdapter(sqlite);
    const executedSql: string[] = [];
    const db: IDatabase = {
      execute: async (sql, params) => {
        executedSql.push(sql);
        await adapter.execute(sql, params);
      },
      select: adapter.select,
    };

    await applyMigration0063(db);

    expect(
      executedSql.filter(
        (sql) =>
          /\bSAVEPOINT\b/i.test(sql) ||
          /^\s*UPDATE\s+orion_database_identity\b/i.test(sql) ||
          /^\s*DELETE\s+FROM\s+orion_database_identity\b/i.test(sql) ||
          /^\s*INSERT\s+OR\s+REPLACE\s+INTO\s+orion_database_identity\b/i.test(sql),
      ),
    ).toEqual([]);
  });

  it('attests migration 0063 even when the complete-stamp fast path is eligible', async () => {
    const sqlite = emptyDatabase();
    const allowedIdentity = 'b'.repeat(64);
    const originalIdentity = seedStampedIdentityWithTriggers(
      sqlite,
      `
        CREATE TRIGGER trg_orion_database_identity_insert_immutable
        BEFORE INSERT ON orion_database_identity
        FOR EACH ROW
        WHEN EXISTS (SELECT 1 FROM orion_database_identity)
        BEGIN
          SELECT RAISE(ABORT, 'Orion database identity is immutable');
        END;
        CREATE TRIGGER trg_orion_database_identity_update_immutable
        BEFORE UPDATE ON orion_database_identity
        FOR EACH ROW
        WHEN NEW.instance_id <> '${allowedIdentity}'
        BEGIN
          SELECT RAISE(ABORT, 'Orion database identity is immutable');
        END;
        CREATE TRIGGER trg_orion_database_identity_delete_immutable
        BEFORE DELETE ON orion_database_identity
        FOR EACH ROW
        BEGIN
          SELECT RAISE(ABORT, 'Orion database identity is immutable');
        END;
      `,
    );
    // Versions 64 + 65 (#587 Phases B/C2) + 66 are stamped too so MAX(version) reaches
    // LATEST_MIGRATION_VERSION and the complete-stamp fast path stays eligible.
    sqlite.exec(`
      INSERT INTO schema_migrations (version)
      VALUES (48), (49), (56), (57), (58), (59), (60), (61), (62), (64), (65), (66);
    `);

    await expect(applyMigrations(runnerAdapter(sqlite))).rejects.toThrow(/database identity/i);
    expect(
      sqlite.prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1').get(),
    ).toEqual({ instance_id: originalIdentity });
  });

  it.each([
    ['double-space', 'Orion  database identity is immutable'],
    ['newline', 'Orion\ndatabase identity is immutable'],
  ])('rejects %s changes inside a trigger string literal', async (_label, message) => {
    const sqlite = emptyDatabase();
    const originalIdentity = seedStampedIdentityWithTriggers(
      sqlite,
      `
        CREATE TRIGGER trg_orion_database_identity_insert_immutable
        BEFORE INSERT ON orion_database_identity
        FOR EACH ROW
        WHEN EXISTS (SELECT 1 FROM orion_database_identity)
        BEGIN
          SELECT RAISE(ABORT, 'Orion database identity is immutable');
        END;
        CREATE TRIGGER trg_orion_database_identity_update_immutable
        BEFORE UPDATE ON orion_database_identity
        FOR EACH ROW
        BEGIN
          SELECT RAISE(ABORT, '${message}');
        END;
        CREATE TRIGGER trg_orion_database_identity_delete_immutable
        BEFORE DELETE ON orion_database_identity
        FOR EACH ROW
        BEGIN
          SELECT RAISE(ABORT, 'Orion database identity is immutable');
        END;
      `,
    );

    await expect(applyMigration0063(runnerAdapter(sqlite))).rejects.toThrow(/database identity/i);
    expect(
      sqlite.prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1').get(),
    ).toEqual({ instance_id: originalIdentity });
  });

  it('accepts formatting-only whitespace outside trigger literals', async () => {
    const sqlite = emptyDatabase();
    const originalIdentity = seedStampedIdentityWithTriggers(
      sqlite,
      `
        CREATE     TRIGGER trg_orion_database_identity_insert_immutable
        BEFORE   INSERT   ON   orion_database_identity
        FOR   EACH   ROW
        WHEN   EXISTS   (SELECT   1   FROM   orion_database_identity)
        BEGIN
          SELECT   RAISE(ABORT,   'Orion database identity is immutable');
        END;
        CREATE     TRIGGER trg_orion_database_identity_update_immutable
        BEFORE   UPDATE   ON   orion_database_identity
        FOR   EACH   ROW
        BEGIN
          SELECT   RAISE(ABORT,   'Orion database identity is immutable');
        END;
        CREATE     TRIGGER trg_orion_database_identity_delete_immutable
        BEFORE   DELETE   ON   orion_database_identity
        FOR   EACH   ROW
        BEGIN
          SELECT   RAISE(ABORT,   'Orion database identity is immutable');
        END;
      `,
    );

    await expect(applyMigration0063(runnerAdapter(sqlite))).resolves.toBeUndefined();
    expect(
      sqlite.prepare('SELECT instance_id FROM orion_database_identity WHERE singleton = 1').get(),
    ).toEqual({ instance_id: originalIdentity });
  });

  it.each([
    ['case', 'orion database identity is immutable'],
    ['punctuation', 'Orion database identity is immutable!'],
  ])('does not normalize away trigger literal %s changes', async (_label, message) => {
    const sqlite = emptyDatabase();
    seedStampedIdentityWithTriggers(
      sqlite,
      `
        CREATE TRIGGER trg_orion_database_identity_insert_immutable
        BEFORE INSERT ON orion_database_identity
        FOR EACH ROW
        WHEN EXISTS (SELECT 1 FROM orion_database_identity)
        BEGIN
          SELECT RAISE(ABORT, 'Orion database identity is immutable');
        END;
        CREATE TRIGGER trg_orion_database_identity_update_immutable
        BEFORE UPDATE ON orion_database_identity
        FOR EACH ROW
        BEGIN
          SELECT RAISE(ABORT, '${message}');
        END;
        CREATE TRIGGER trg_orion_database_identity_delete_immutable
        BEFORE DELETE ON orion_database_identity
        FOR EACH ROW
        BEGIN
          SELECT RAISE(ABORT, 'Orion database identity is immutable');
        END;
      `,
    );

    await expect(applyMigration0063(runnerAdapter(sqlite))).rejects.toThrow(/database identity/i);
  });

  it.each([
    ['single-quoted literal', "SELECT 'a  ''b'", "SELECT 'a ''b'"],
    ['double-quoted identifier', 'SELECT "a  ""b"', 'SELECT "a ""b"'],
    ['backtick identifier', 'SELECT `a  ``b`', 'SELECT `a ``b`'],
    ['bracket identifier', 'SELECT [a  ]]b]', 'SELECT [a ]]b]'],
  ])('preserves bytes inside a %s', (_label, preserved, changed) => {
    const wrap = (body: string) =>
      `CREATE TRIGGER IF NOT EXISTS quoted_guard BEFORE UPDATE ON guarded BEGIN ${body}; END;`;
    expect(canonicalizeDatabaseIdentityTriggerSql(wrap(preserved))).not.toBe(
      canonicalizeDatabaseIdentityTriggerSql(wrap(changed)),
    );
    expect(canonicalizeDatabaseIdentityTriggerSql(wrap(preserved))).toContain(preserved);
  });

  it('does not normalize away comments or extra tokens', () => {
    const canonical = 'CREATE TRIGGER guard BEFORE UPDATE ON guarded BEGIN SELECT 1; END;';
    expect(
      canonicalizeDatabaseIdentityTriggerSql(
        'CREATE TRIGGER guard BEFORE UPDATE ON guarded BEGIN /* keep  bytes */ SELECT 1; END;',
      ),
    ).not.toBe(canonicalizeDatabaseIdentityTriggerSql(canonical));
    expect(canonicalizeDatabaseIdentityTriggerSql(`${canonical} -- trailing  comment`)).not.toBe(
      canonicalizeDatabaseIdentityTriggerSql(canonical),
    );
    expect(canonicalizeDatabaseIdentityTriggerSql(`${canonical} extra`)).not.toBe(
      canonicalizeDatabaseIdentityTriggerSql(canonical),
    );
  });

  it('keeps the standalone up artifact bootstrap-only on stamped state', () => {
    const missing = emptyDatabase();
    missing.exec('INSERT INTO schema_migrations (version) VALUES (63);');
    expect(() => missing.exec(upSql)).toThrow();
    expect(
      missing
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orion_database_identity'",
        )
        .get(),
    ).toBeUndefined();

    const squatted = emptyDatabase();
    const originalIdentity = 'a'.repeat(64);
    squatted.exec(`
      CREATE TABLE orion_database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        instance_id TEXT NOT NULL UNIQUE
      ) WITHOUT ROWID;
      INSERT INTO orion_database_identity (singleton, instance_id)
      VALUES (1, '${originalIdentity}');
      CREATE TRIGGER trg_orion_database_identity_insert_immutable
      BEFORE INSERT ON orion_database_identity BEGIN SELECT 1; END;
      INSERT INTO schema_migrations (version) VALUES (63);
    `);
    expect(() => squatted.exec(upSql)).toThrow();
    expect(
      squatted.prepare('SELECT singleton, instance_id FROM orion_database_identity').all(),
    ).toEqual([{ singleton: 1, instance_id: originalIdentity }]);
  });

  it('down migration removes its stamp before dropping guards and table', () => {
    const sqlite = emptyDatabase();
    sqlite.exec(upSql);
    sqlite.exec(downSql);

    expect(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'orion_database_identity'").get(),
    ).toBeUndefined();
    expect(
      sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 63').get(),
    ).toBeUndefined();
    expect(downSql.indexOf('DELETE FROM schema_migrations')).toBeLessThan(
      downSql.indexOf('DROP TRIGGER'),
    );
    expect(downSql.indexOf('DROP TRIGGER')).toBeLessThan(downSql.indexOf('DROP TABLE'));
  });

  it('chains migration 0063 in repair and full paths and bumps latest version', () => {
    expect(runnerSource).toContain('export async function applyMigration0063');
    expect(runnerSource.match(/await applyMigration0063\(db\);/g)).toHaveLength(3);
    expect(parseLatestMigrationVersion(runnerSource)).toBeGreaterThanOrEqual(63);
    expect(runnerSource).toContain('56, 57, 58, 59, 60, 61, 62, 63');
    expect(runnerSource).toContain('requiredCurrentCount >= 8');
  });
});
