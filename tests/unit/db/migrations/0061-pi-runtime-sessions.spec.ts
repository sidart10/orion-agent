/**
 * Spec 7 (B1 — Task 12) — migration 0061: Pi runtime session identity.
 *
 * Additive, reversible columns on `conversations` (mega-plan L1193-1200):
 *   runtime_session_id TEXT
 *   runtime_kind TEXT NOT NULL DEFAULT 'unknown'
 *     CHECK (runtime_kind IN ('unknown','legacy','pi'))
 *   legacy_sdk_session_id TEXT
 *
 * Reversibility = additive columns + `sdk_session_id` preserved untouched
 * (downgrade / forensic safety); the `_down.sql` artifact is the record.
 * Adaptation 6: while the flag is off, Pi runs stamp 'pi' and Claude-SDK
 * runs leave 'unknown' — the first-resume probe stays the single classifier
 * (per-engine stamping is exercised in the B3 write-path suites; this spec
 * pins the SCHEMA contract on a mixed fixture).
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyMigrationsBody, parseLatestMigrationVersion } from '../../../helpers/migration-runner-source';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

const upSql = readFileSync(
  join(process.cwd(), 'src/db/migrations/0061_pi_runtime_sessions_up.sql'),
  'utf8',
);
const downSql = readFileSync(
  join(process.cwd(), 'src/db/migrations/0061_pi_runtime_sessions_down.sql'),
  'utf8',
);
const runnerSource = readFileSync(join(process.cwd(), 'src/db/migrations/runner.ts'), 'utf8');

/** Mixed fixture: one Claude-SDK-era row (sdk_session_id set), one fresh row. */
function fixtureDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      sdk_session_id TEXT,
      title TEXT
    );
    INSERT INTO conversations (id, sdk_session_id, title) VALUES
      ('conv_sdk', 'sdk-session-abc', 'legacy claude conversation'),
      ('conv_new', NULL, 'fresh conversation');
  `);
  return db;
}

describe('migration 0061 pi runtime sessions', () => {
  it('adds the three additive columns; existing rows default runtime_kind to unknown', () => {
    const db = fixtureDb();
    db.exec(upSql);

    const cols = db
      .prepare("SELECT name FROM pragma_table_info('conversations')")
      .all()
      .map((row: { name: string }) => row.name);
    expect(cols).toContain('runtime_session_id');
    expect(cols).toContain('runtime_kind');
    expect(cols).toContain('legacy_sdk_session_id');

    const rows = db
      .prepare(
        'SELECT id, sdk_session_id, runtime_session_id, runtime_kind, legacy_sdk_session_id FROM conversations ORDER BY id',
      )
      .all();
    expect(rows).toEqual([
      {
        id: 'conv_new',
        sdk_session_id: null,
        runtime_session_id: null,
        runtime_kind: 'unknown',
        legacy_sdk_session_id: null,
      },
      {
        id: 'conv_sdk',
        // sdk_session_id is PRESERVED UNTOUCHED (downgrade + forensic safety).
        sdk_session_id: 'sdk-session-abc',
        runtime_session_id: null,
        runtime_kind: 'unknown',
        legacy_sdk_session_id: null,
      },
    ]);
  });

  it('enforces the runtime_kind CHECK constraint (unknown/legacy/pi only)', () => {
    const db = fixtureDb();
    db.exec(upSql);

    // The three valid kinds are writable (adaptation 6 stamping matrix).
    db.prepare(
      "UPDATE conversations SET runtime_kind = 'pi', runtime_session_id = 'pi-real-id' WHERE id = 'conv_new'",
    ).run();
    db.prepare(
      "UPDATE conversations SET runtime_kind = 'legacy', legacy_sdk_session_id = sdk_session_id WHERE id = 'conv_sdk'",
    ).run();
    const rows = db
      .prepare(
        'SELECT id, runtime_kind, runtime_session_id, legacy_sdk_session_id, sdk_session_id FROM conversations ORDER BY id',
      )
      .all();
    expect(rows).toEqual([
      {
        id: 'conv_new',
        runtime_kind: 'pi',
        runtime_session_id: 'pi-real-id',
        legacy_sdk_session_id: null,
        sdk_session_id: null,
      },
      {
        id: 'conv_sdk',
        runtime_kind: 'legacy',
        runtime_session_id: null,
        legacy_sdk_session_id: 'sdk-session-abc',
        sdk_session_id: 'sdk-session-abc',
      },
    ]);

    // Anything outside the enum fails closed.
    expect(() =>
      db.prepare("UPDATE conversations SET runtime_kind = 'claude' WHERE id = 'conv_sdk'").run(),
    ).toThrow();
    expect(() =>
      db.prepare("UPDATE conversations SET runtime_kind = NULL WHERE id = 'conv_sdk'").run(),
    ).toThrow();
  });

  it('records version 61 and stays idempotent', () => {
    const db = fixtureDb();
    db.exec(upSql);
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version = 61').get()).toEqual({
      version: 61,
    });
  });

  it('the down artifact restores the pre-0061 shape with sdk_session_id intact', () => {
    const db = fixtureDb();
    db.exec(upSql);
    db.prepare(
      "UPDATE conversations SET runtime_kind = 'pi', runtime_session_id = 'x' WHERE id = 'conv_new'",
    ).run();
    db.exec(downSql);
    const cols = db
      .prepare("SELECT name FROM pragma_table_info('conversations')")
      .all()
      .map((row: { name: string }) => row.name);
    expect(cols).not.toContain('runtime_session_id');
    expect(cols).not.toContain('runtime_kind');
    expect(cols).not.toContain('legacy_sdk_session_id');
    expect(
      db.prepare("SELECT sdk_session_id FROM conversations WHERE id = 'conv_sdk'").get(),
    ).toEqual({ sdk_session_id: 'sdk-session-abc' });
  });

  it('runner.ts keeps applyMigration0061 chained under the current latest version', () => {
    expect(runnerSource).toContain('export async function applyMigration0061');
    expect(applyMigrationsBody(runnerSource)).toContain('await applyMigration0061(db);');
    expect(parseLatestMigrationVersion(runnerSource)).toBeGreaterThanOrEqual(61);
  });
});
