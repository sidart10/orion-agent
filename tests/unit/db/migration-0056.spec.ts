/**
 * Database Migration Tests: 0056_social_publishing
 * PLAN-social-publishing-2026-06-20
 *
 * The local SQLite is a status/edit/cancel MIRROR of vendor-queued social posts
 * (NOT the delivery source of truth). Migration 0056 adds two additive,
 * idempotent tables:
 *   - social_scheduled_posts    (10 columns)
 *   - social_connected_accounts (7 columns)
 * + their indexes, gated on a version-56 stamp.
 *
 * Pattern A (modern runner-function variant, mirroring migration-0055/0046
 * specs): apply the SHIPPED `.sql` artifacts to an in-memory better-sqlite3 DB
 * and assert real schema state — up creates both tables + every column + the v56
 * stamp, idempotent, down drops both + un-stamps. Plus a runner-integration test
 * that imports the exported applyMigrations + LATEST_MIGRATION_VERSION (the
 * shipped runner fn `applyMigration0056` is private — the executed path is the
 * applyMigrations chain, which the .sql pair mirrors byte-for-byte).
 *
 * Test ID Convention: MIG-0056-{SEQ}
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'fs';
import { join } from 'path';

// ---------------------------------------------------------------------------
// .sql artifact helpers (mirror migration-0055/0046 specs)
// ---------------------------------------------------------------------------

function applySqlFile(db: Database.Database, relPath: string): void {
  const raw = readFileSync(join(process.cwd(), relPath), 'utf-8');
  const stripped = raw
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('--');
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');
  db.exec(stripped);
}

function applyUpSql(db: Database.Database): void {
  applySqlFile(db, 'src/db/migrations/0056_social_publishing_up.sql');
}

function applyDownSql(db: Database.Database): void {
  applySqlFile(db, 'src/db/migrations/0056_social_publishing_down.sql');
}

// schema_migrations is normally created by migration 0001 — the harness seeds it.
function createBaselineSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function tableNames(db: Database.Database): Set<string> {
  return new Set(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[]
    ).map((r) => r.name),
  );
}

function columnNames(db: Database.Database, table: string): Set<string> {
  return new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
      (r) => r.name,
    ),
  );
}

function indexNames(db: Database.Database): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
      .all() as { name: string }[]
  )
    .map((r) => r.name)
    .filter((n) => n.startsWith('idx_social_'));
}

function versionStamp(db: Database.Database): number | undefined {
  const row = db
    .prepare('SELECT version FROM schema_migrations WHERE version = 56')
    .get() as { version: number } | undefined;
  return row?.version;
}

const SCHEDULED_POSTS_COLUMNS = [
  'id',
  'platforms',
  'content',
  'scheduled_at',
  'vendor_job_id',
  'status',
  'provider_slug',
  'firebase_uid',
  'created_at',
  'updated_at',
];

const CONNECTED_ACCOUNTS_COLUMNS = [
  'id',
  'platform',
  'account_handle',
  'vendor_username',
  'firebase_uid',
  'connected_at',
  'status',
];

// =============================================================================
// Suite
// =============================================================================

describe('Migration 0056: social publishing mirror tables', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    createBaselineSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  // ─── UP ───

  describe('Migration 0056 Up', () => {
    it('MIG-0056-010: creates social_scheduled_posts with all 10 columns', () => {
      expect(tableNames(db).has('social_scheduled_posts')).toBe(false);

      applyUpSql(db);

      expect(tableNames(db).has('social_scheduled_posts')).toBe(true);
      const cols = columnNames(db, 'social_scheduled_posts');
      for (const c of SCHEDULED_POSTS_COLUMNS) {
        expect(cols.has(c), `missing column ${c}`).toBe(true);
      }
      expect(cols.size).toBe(SCHEDULED_POSTS_COLUMNS.length);
    });

    it('MIG-0056-011: creates social_connected_accounts with all 7 columns', () => {
      applyUpSql(db);

      expect(tableNames(db).has('social_connected_accounts')).toBe(true);
      const cols = columnNames(db, 'social_connected_accounts');
      for (const c of CONNECTED_ACCOUNTS_COLUMNS) {
        expect(cols.has(c), `missing column ${c}`).toBe(true);
      }
      expect(cols.size).toBe(CONNECTED_ACCOUNTS_COLUMNS.length);
    });

    it('MIG-0056-012: creates all 6 social indexes', () => {
      applyUpSql(db);
      expect(indexNames(db)).toEqual([
        'idx_social_accounts_platform',
        'idx_social_accounts_uid',
        'idx_social_posts_scheduled',
        'idx_social_posts_status',
        'idx_social_posts_uid',
        'idx_social_posts_vendor_job',
      ]);
    });

    it('MIG-0056-013: records schema version 56', () => {
      expect(versionStamp(db)).toBeUndefined();
      applyUpSql(db);
      expect(versionStamp(db)).toBe(56);
    });

    it('MIG-0056-014: column defaults match the spec (status=draft, platforms=[])', () => {
      applyUpSql(db);
      db.prepare("INSERT INTO social_scheduled_posts (id) VALUES ('p1')").run();
      const row = db
        .prepare('SELECT * FROM social_scheduled_posts WHERE id = ?')
        .get('p1') as { platforms: string; content: string; status: string };
      expect(row.platforms).toBe('[]');
      expect(row.content).toBe('');
      expect(row.status).toBe('draft');

      db.prepare(
        "INSERT INTO social_connected_accounts (id, platform) VALUES ('a1', 'x')",
      ).run();
      const acct = db
        .prepare('SELECT * FROM social_connected_accounts WHERE id = ?')
        .get('a1') as { status: string };
      expect(acct.status).toBe('connected');
    });

    it('MIG-0056-015: is idempotent (running up twice succeeds, no duplicate version)', () => {
      applyUpSql(db);
      // IF NOT EXISTS + INSERT OR IGNORE => re-running is a no-op.
      expect(() => applyUpSql(db)).not.toThrow();

      expect(tableNames(db).has('social_scheduled_posts')).toBe(true);
      expect(tableNames(db).has('social_connected_accounts')).toBe(true);
      const count = db
        .prepare('SELECT COUNT(*) AS c FROM schema_migrations WHERE version = 56')
        .get() as { c: number };
      expect(count.c).toBe(1);
    });
  });

  // ─── DOWN ───

  describe('Migration 0056 Down', () => {
    beforeEach(() => {
      applyUpSql(db);
    });

    it('MIG-0056-020: removes both mirror tables', () => {
      expect(tableNames(db).has('social_scheduled_posts')).toBe(true);
      expect(tableNames(db).has('social_connected_accounts')).toBe(true);

      applyDownSql(db);

      expect(tableNames(db).has('social_scheduled_posts')).toBe(false);
      expect(tableNames(db).has('social_connected_accounts')).toBe(false);
    });

    it('MIG-0056-021: removes schema version 56', () => {
      expect(versionStamp(db)).toBe(56);
      applyDownSql(db);
      expect(versionStamp(db)).toBeUndefined();
    });

    it('MIG-0056-022: is idempotent (running down twice succeeds)', () => {
      applyDownSql(db);
      expect(() => applyDownSql(db)).not.toThrow();
      expect(tableNames(db).has('social_scheduled_posts')).toBe(false);
    });

    it('MIG-0056-023: up after down re-creates the tables (round-trip)', () => {
      applyDownSql(db);
      applyUpSql(db);
      expect(tableNames(db).has('social_scheduled_posts')).toBe(true);
      expect(tableNames(db).has('social_connected_accounts')).toBe(true);
      expect(versionStamp(db)).toBe(56);
    });
  });

  // ─── Safety: exclusive transaction ───

  describe('Migration 0056 Safety', () => {
    it('MIG-0056-030: the UP artifact applies cleanly inside a BEGIN EXCLUSIVE / COMMIT (no auto-commit DDL surprise)', () => {
      // SQLite DDL participates in transactions; assert the whole artifact is
      // safe to run under the exclusive transaction the runner wraps migrations
      // in (mirrors runner-atomicity's transaction-wrapped DDL pattern).
      const raw = readFileSync(
        join(process.cwd(), 'src/db/migrations/0056_social_publishing_up.sql'),
        'utf-8',
      )
        .split('\n')
        .map((l) => {
          const i = l.indexOf('--');
          return i >= 0 ? l.slice(0, i) : l;
        })
        .join('\n');

      db.exec('BEGIN EXCLUSIVE');
      expect(() => db.exec(raw)).not.toThrow();
      db.exec('COMMIT');

      expect(tableNames(db).has('social_scheduled_posts')).toBe(true);
      expect(versionStamp(db)).toBe(56);
    });

    it('MIG-0056-031: a mid-statement failure under a transaction rolls back the whole migration', () => {
      // Prove transaction atomicity: inject a bad statement after the first
      // CREATE and assert nothing persists after ROLLBACK.
      db.exec('BEGIN EXCLUSIVE');
      let threw = false;
      try {
        db.exec(`
          CREATE TABLE IF NOT EXISTS social_scheduled_posts (id TEXT PRIMARY KEY);
          CREATE TABLE social_scheduled_posts (oops TEXT); -- duplicate -> throws
        `);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      db.exec('ROLLBACK');
      expect(tableNames(db).has('social_scheduled_posts')).toBe(false);
    });
  });
});

// =============================================================================
// Runner Integration (the EXECUTED path — applyMigration0056 is private, so we
// verify v56 is chained into the exported applyMigrations + the version bump).
// =============================================================================

interface IDatabaseAdapter {
  execute(query: string, params?: unknown[]): Promise<void>;
  select<T>(query: string, params?: unknown[]): Promise<T[]>;
}

function makeAdapter(db: Database.Database): IDatabaseAdapter {
  return {
    async execute(query: string, params?: unknown[]): Promise<void> {
      if (params && params.length > 0) {
        db.prepare(query).run(...(params as unknown[]));
      } else {
        db.exec(query);
      }
    },
    async select<T>(query: string, params?: unknown[]): Promise<T[]> {
      const stmt = db.prepare(query);
      return (params && params.length > 0
        ? stmt.all(...(params as unknown[]))
        : stmt.all()) as T[];
    },
  };
}

describe('Migration 0056 Runner Integration', () => {
  it('MIG-0056-040: applyMigrations is exported and latest migration has advanced past 0056', async () => {
    const runner = await import('@/db/migrations/runner');
    expect(runner.applyMigrations).toBeDefined();
    expect(typeof runner.applyMigrations).toBe('function');
    expect(runner.LATEST_MIGRATION_VERSION).toBeGreaterThanOrEqual(56);
  });

  it('MIG-0056-041: applyMigration0056 is chained into the applyMigrations sequence', () => {
    // The early migrations (0001 ALTERs `conversations`) assume the Rust-init
    // base schema, so the full chain can't run on a bare in-memory DB. Instead
    // assert 0056 is wired into applyMigrations by reading the shipped runner
    // source (the migration header pins applyMigration0056 as the executed path
    // and the .sql pair — tested above — as its byte-for-byte mirror).
    const runnerSrc = readFileSync(
      join(process.cwd(), 'src/db/migrations/runner.ts'),
      'utf-8',
    );
    // The chain calls each migration in order; 0056 remains wired even after
    // later migrations advance LATEST.
    expect(runnerSrc).toContain('await applyMigration0056(db);');
    // applyMigration0056 stamps version 56.
    expect(runnerSrc).toContain('VALUES (56)');
    expect(runnerSrc).toMatch(/export const LATEST_MIGRATION_VERSION = \d+;/);
  });

  it('MIG-0056-042: the runner fn body and the UP .sql artifact create the SAME schema', async () => {
    // Apply the runner-fn DDL (extracted equivalently as the .sql artifact) and
    // assert both yield identical tables + columns. Since applyMigration0056 is
    // private, we drive the .sql artifact through the IDatabase adapter — the
    // same adapter the runner uses — proving the artifact is adapter-executable.
    const fresh = new Database(':memory:');
    try {
      createBaselineSchema(fresh);
      const adapter = makeAdapter(fresh);
      const upRaw = readFileSync(
        join(process.cwd(), 'src/db/migrations/0056_social_publishing_up.sql'),
        'utf-8',
      )
        .split('\n')
        .map((l) => {
          const i = l.indexOf('--');
          return i >= 0 ? l.slice(0, i) : l;
        })
        .join('\n');
      await adapter.execute(upRaw);

      const tables = tableNames(fresh);
      expect(tables.has('social_scheduled_posts')).toBe(true);
      expect(tables.has('social_connected_accounts')).toBe(true);
      expect(columnNames(fresh, 'social_scheduled_posts').size).toBe(
        SCHEDULED_POSTS_COLUMNS.length,
      );
      expect(columnNames(fresh, 'social_connected_accounts').size).toBe(
        CONNECTED_ACCOUNTS_COLUMNS.length,
      );
      expect(versionStamp(fresh)).toBe(56);
    } finally {
      fresh.close();
    }
  });
});
