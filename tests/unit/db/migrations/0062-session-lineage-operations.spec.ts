/**
 * Spec 9 (Task 4B.1) — migration 0062: durable Pi lineage operation journal.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseLatestMigrationVersion } from '../../../helpers/migration-runner-source';
import { applyMigration0062 } from '@/db/migrations/runner';
import type { IDatabase } from '@/db/types';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

const upPath = join(
  process.cwd(),
  'src/db/migrations/0062_session_lineage_operations_up.sql',
);
const downPath = join(
  process.cwd(),
  'src/db/migrations/0062_session_lineage_operations_down.sql',
);
const upSql = existsSync(upPath) ? readFileSync(upPath, 'utf8') : '';
const downSql = existsSync(downPath) ? readFileSync(downPath, 'utf8') : '';
const runnerSource = readFileSync(join(process.cwd(), 'src/db/migrations/runner.ts'), 'utf8');

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);

type Operation = {
  operationId: string;
  targetSessionId: string;
  targetConversationId: string;
  mode: string;
  canonicalParentSessionId: string;
  canonicalParentConversationId: string;
  orderedSourceConversationIdsJson: string;
  orderedSourceConversationIdsDigest: string;
  sourceSnapshotJson: string;
  boundedTranscriptJson: string;
  targetCwd: string;
  displayName: string;
  requestSnapshotDigest: string;
  status: string;
  sidecarInputDigest: string | null;
  preparedAction: string | null;
  preparedRuntimeKind: string | null;
  preparedRuntimeSessionId: string | null;
  createdAt: string;
  adoptedAt: string | null;
};

function pendingOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    operationId: 'session-target-1',
    targetSessionId: 'session-target-1',
    targetConversationId: 'conversation-target-1',
    mode: 'fork',
    canonicalParentSessionId: 'session-source-1',
    canonicalParentConversationId: 'conversation-source-1',
    orderedSourceConversationIdsJson: '["conversation-source-1"]',
    orderedSourceConversationIdsDigest: SHA_A,
    sourceSnapshotJson:
      '[{"conversationId":"conversation-source-1","runtimeKind":"pi","runtimeSessionId":"pi-source-1"}]',
    boundedTranscriptJson: '[]',
    targetCwd: '/Users/example/Orion/vaults/test',
    displayName: 'Forked session',
    requestSnapshotDigest: SHA_B,
    status: 'pending',
    sidecarInputDigest: null,
    preparedAction: null,
    preparedRuntimeKind: null,
    preparedRuntimeSessionId: null,
    createdAt: '2026-07-21T12:00:00.000Z',
    adoptedAt: null,
    ...overrides,
  };
}

function adoptedOperation(overrides: Partial<Operation> = {}): Operation {
  return pendingOperation({
    status: 'adopted',
    sidecarInputDigest: SHA_C,
    preparedAction: 'cloned',
    preparedRuntimeKind: 'pi',
    preparedRuntimeSessionId: 'pi-target-1',
    adoptedAt: '2026-07-21T12:00:01.000Z',
    ...overrides,
  });
}

function fixtureDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);');
  db.exec(upSql);
  return db;
}

function writeOperation(
  db: InstanceType<typeof DatabaseSync>,
  operation: Operation,
  conflictClause = '',
) {
  return db
    .prepare(`
      INSERT ${conflictClause} INTO session_lineage_operations (
        operation_id,
        target_session_id,
        target_conversation_id,
        mode,
        canonical_parent_session_id,
        canonical_parent_conversation_id,
        ordered_source_conversation_ids_json,
        ordered_source_conversation_ids_digest,
        source_snapshot_json,
        bounded_transcript_json,
        target_cwd,
        display_name,
        request_snapshot_digest,
        status,
        sidecar_input_digest,
        prepared_action,
        prepared_runtime_kind,
        prepared_runtime_session_id,
        created_at,
        adopted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(...Object.values(operation));
}

function insertOperation(db: InstanceType<typeof DatabaseSync>, operation: Operation) {
  return writeOperation(db, operation);
}

function replaceOperation(db: InstanceType<typeof DatabaseSync>, operation: Operation) {
  return writeOperation(db, operation, 'OR REPLACE');
}

function replaceOperationByHiddenRowid(
  db: InstanceType<typeof DatabaseSync>,
  operation: Operation,
) {
  const placeholders = Object.keys(operation)
    .map(() => '?')
    .join(', ');
  return db
    .prepare(`
      INSERT OR REPLACE INTO session_lineage_operations (
        rowid,
        operation_id,
        target_session_id,
        target_conversation_id,
        mode,
        canonical_parent_session_id,
        canonical_parent_conversation_id,
        ordered_source_conversation_ids_json,
        ordered_source_conversation_ids_digest,
        source_snapshot_json,
        bounded_transcript_json,
        target_cwd,
        display_name,
        request_snapshot_digest,
        status,
        sidecar_input_digest,
        prepared_action,
        prepared_runtime_kind,
        prepared_runtime_session_id,
        created_at,
        adopted_at
      )
      SELECT rowid, ${placeholders}
      FROM session_lineage_operations
      WHERE operation_id = 'session-target-1'
    `)
    .run(...Object.values(operation));
}

function runnerAdapter(sqlite: InstanceType<typeof DatabaseSync>): IDatabase {
  return {
    execute: async (sql: string) => {
      sqlite.exec(sql);
    },
    select: async <T>(sql: string) => sqlite.prepare(sql).all() as T[],
  };
}

describe('migration 0062 session lineage operations', () => {
  it('creates the migration artifacts', () => {
    expect(existsSync(upPath)).toBe(true);
    expect(existsSync(downPath)).toBe(true);
  });

  it('persists a pending request before either target row exists and has no foreign keys', () => {
    const db = fixtureDb();
    insertOperation(db, pendingOperation());

    expect(
      db.prepare(`
        SELECT operation_id, target_session_id, target_conversation_id, status,
               sidecar_input_digest, prepared_action, prepared_runtime_kind,
               prepared_runtime_session_id, adopted_at
        FROM session_lineage_operations
      `).get(),
    ).toEqual({
      operation_id: 'session-target-1',
      target_session_id: 'session-target-1',
      target_conversation_id: 'conversation-target-1',
      status: 'pending',
      sidecar_input_digest: null,
      prepared_action: null,
      prepared_runtime_kind: null,
      prepared_runtime_session_id: null,
      adopted_at: null,
    });
    expect(db.prepare("PRAGMA foreign_key_list('session_lineage_operations')").all()).toEqual([]);
    expect(upSql).not.toMatch(/CREATE\s+(?:UNIQUE\s+)?INDEX/i);
  });

  it('keeps operation and target identities unique and binds operation_id to target_session_id', () => {
    const db = fixtureDb();
    insertOperation(db, pendingOperation());

    expect(() =>
      insertOperation(
        db,
        pendingOperation({ targetConversationId: 'conversation-target-2' }),
      ),
    ).toThrow();
    expect(() =>
      insertOperation(
        db,
        pendingOperation({
          operationId: 'session-target-2',
          targetSessionId: 'session-target-2',
          targetConversationId: 'conversation-target-1',
        }),
      ),
    ).toThrow();
    expect(() =>
      insertOperation(
        db,
        pendingOperation({
          operationId: 'operation-not-target',
          targetSessionId: 'session-target-3',
          targetConversationId: 'conversation-target-3',
        }),
      ),
    ).toThrow();
  });

  it('uses only the operation PK and target-conversation UNIQUE indexes', () => {
    const db = fixtureDb();
    const indexes = db
      .prepare("PRAGMA index_list('session_lineage_operations')")
      .all()
      .map((row: { origin: string; unique: number }) => ({
        origin: row.origin,
        unique: row.unique,
      }))
      .sort((left, right) => left.origin.localeCompare(right.origin));

    expect(indexes).toEqual([
      { origin: 'pk', unique: 1 },
      { origin: 'u', unique: 1 },
    ]);
  });

  it('checks mode, ordered source count, canonical JSON arrays, identity text, and lowercase SHA-256 digests', () => {
    const invalidOperations: Operation[] = [
      pendingOperation({ mode: 'copy' }),
      pendingOperation({ status: 'failed' }),
      pendingOperation({ orderedSourceConversationIdsJson: '[]' }),
      pendingOperation({ orderedSourceConversationIdsJson: '["one","two"]' }),
      pendingOperation({ orderedSourceConversationIdsJson: '{"source":"one"}' }),
      pendingOperation({ sourceSnapshotJson: '[]' }),
      pendingOperation({ sourceSnapshotJson: '{"source":"one"}' }),
      pendingOperation({ boundedTranscriptJson: '{}' }),
      pendingOperation({ canonicalParentSessionId: ' ' }),
      pendingOperation({ canonicalParentConversationId: '' }),
      pendingOperation({ targetCwd: '' }),
      pendingOperation({ displayName: '  ' }),
      pendingOperation({ orderedSourceConversationIdsDigest: 'A'.repeat(64) }),
      pendingOperation({ orderedSourceConversationIdsDigest: 'a'.repeat(63) }),
      pendingOperation({ requestSnapshotDigest: 'g'.repeat(64) }),
    ];

    for (const invalid of invalidOperations) {
      const db = fixtureDb();
      expect(() => insertOperation(db, invalid)).toThrow();
    }

    const mergeDb = fixtureDb();
    insertOperation(
      mergeDb,
      pendingOperation({
        mode: 'merge',
        orderedSourceConversationIdsJson: '["conversation-source-1","conversation-source-2"]',
        sourceSnapshotJson:
          '[{"conversationId":"conversation-source-1"},{"conversationId":"conversation-source-2"}]',
      }),
    );
  });

  it('requires pending rows to have no prepared or adopted result fields', () => {
    for (const override of [
      { sidecarInputDigest: SHA_C },
      { preparedAction: 'cloned' },
      { preparedRuntimeKind: 'pi' },
      { preparedRuntimeSessionId: 'pi-target-1' },
      { adoptedAt: '2026-07-21T12:00:01.000Z' },
    ]) {
      const db = fixtureDb();
      expect(() => insertOperation(db, pendingOperation(override))).toThrow();
    }
  });

  it('accepts only valid adopted cloned, seeded, and existing result pairings', () => {
    const valid: Operation[] = [
      adoptedOperation(),
      adoptedOperation({
        preparedAction: 'seeded',
        preparedRuntimeKind: 'unknown',
        preparedRuntimeSessionId: null,
      }),
      adoptedOperation({ preparedAction: 'existing' }),
      adoptedOperation({
        preparedAction: 'existing',
        preparedRuntimeKind: 'unknown',
        preparedRuntimeSessionId: null,
      }),
    ];
    for (const operation of valid) {
      const db = fixtureDb();
      insertOperation(
        db,
        operation,
      );
      expect(db.prepare('SELECT status FROM session_lineage_operations').get()).toEqual({
        status: 'adopted',
      });
    }

    const invalid: Operation[] = [
      adoptedOperation({ sidecarInputDigest: null }),
      adoptedOperation({ sidecarInputDigest: 'C'.repeat(64) }),
      adoptedOperation({ preparedAction: null }),
      adoptedOperation({ preparedAction: 'copied' }),
      adoptedOperation({ preparedRuntimeKind: null }),
      adoptedOperation({ adoptedAt: null }),
      adoptedOperation({ preparedAction: 'cloned', preparedRuntimeKind: 'unknown', preparedRuntimeSessionId: null }),
      adoptedOperation({ preparedAction: 'cloned', preparedRuntimeSessionId: '' }),
      adoptedOperation({ preparedAction: 'seeded', preparedRuntimeKind: 'pi', preparedRuntimeSessionId: 'pi-target-1' }),
      adoptedOperation({ preparedAction: 'existing', preparedRuntimeKind: 'unknown', preparedRuntimeSessionId: 'pi-target-1' }),
      adoptedOperation({ preparedAction: 'existing', preparedRuntimeKind: 'legacy' }),
    ];
    for (const operation of invalid) {
      const db = fixtureDb();
      expect(
        () => insertOperation(db, operation),
        JSON.stringify(operation),
      ).toThrow();
    }
  });

  it('allows only the pending-to-adopted result transition while request snapshot fields stay immutable', () => {
    const db = fixtureDb();
    insertOperation(db, pendingOperation());
    db.prepare(`
      UPDATE session_lineage_operations
      SET status = 'adopted',
          sidecar_input_digest = ?,
          prepared_action = 'cloned',
          prepared_runtime_kind = 'pi',
          prepared_runtime_session_id = 'pi-target-1',
          adopted_at = '2026-07-21T12:00:01.000Z'
      WHERE operation_id = 'session-target-1'
    `).run(SHA_C);
    expect(() =>
      db.prepare(`
        UPDATE session_lineage_operations
        SET bounded_transcript_json = '[{"role":"user","content":"changed"}]'
        WHERE operation_id = 'session-target-1'
      `).run(),
    ).toThrow();
  });

  it('rejects INSERT OR REPLACE for an existing operation without changing its immutable request', () => {
    const db = fixtureDb();
    insertOperation(db, adoptedOperation());

    expect(() =>
      replaceOperation(db, adoptedOperation({ displayName: 'replaced' })),
    ).toThrow();
    expect(
      db.prepare('SELECT display_name FROM session_lineage_operations').get(),
    ).toEqual({ display_name: 'Forked session' });
  });

  it('rejects INSERT OR REPLACE when a different operation reuses a target ID', () => {
    const db = fixtureDb();
    insertOperation(db, pendingOperation());

    expect(() =>
      replaceOperation(
        db,
        pendingOperation({
          operationId: 'session-target-2',
          targetSessionId: 'session-target-2',
          targetConversationId: 'conversation-target-1',
        }),
      ),
    ).toThrow();
    expect(
      db.prepare('SELECT operation_id FROM session_lineage_operations').all(),
    ).toEqual([{ operation_id: 'session-target-1' }]);
  });

  it('has no hidden rowid', () => {
    const db = fixtureDb();
    expect(() =>
      db.prepare('SELECT rowid FROM session_lineage_operations').get(),
    ).toThrow();
  });

  it('rejects explicit-rowid REPLACE with entirely new IDs', () => {
    const db = fixtureDb();
    db.exec('PRAGMA recursive_triggers = OFF;');
    insertOperation(db, adoptedOperation());

    expect(() =>
      replaceOperationByHiddenRowid(
        db,
        adoptedOperation({
          operationId: 'session-target-2',
          targetSessionId: 'session-target-2',
          targetConversationId: 'conversation-target-2',
        }),
      ),
    ).toThrow();
    expect(
      db.prepare('SELECT operation_id FROM session_lineage_operations').all(),
    ).toEqual([{ operation_id: 'session-target-1' }]);
  });

  it('rejects direct deletion of pending and adopted journal rows', () => {
    for (const operation of [pendingOperation(), adoptedOperation()]) {
      const db = fixtureDb();
      insertOperation(db, operation);
      expect(() =>
        db
          .prepare('DELETE FROM session_lineage_operations WHERE operation_id = ?')
          .run(operation.operationId),
      ).toThrow();
      expect(
        db.prepare('SELECT COUNT(*) AS count FROM session_lineage_operations').get(),
      ).toEqual({ count: 1 });
    }
  });

  it('does not depend on source or target rows surviving', () => {
    const db = fixtureDb();
    db.exec(`
      CREATE TABLE conversations (id TEXT PRIMARY KEY);
      INSERT INTO conversations (id) VALUES ('conversation-source-1');
    `);
    insertOperation(db, pendingOperation());
    db.exec("DELETE FROM conversations WHERE id = 'conversation-source-1'");
    expect(db.prepare('SELECT COUNT(*) AS count FROM session_lineage_operations').get()).toEqual({
      count: 1,
    });
  });

  it('records version 62, removes all guards on down, and reapplies cleanly', () => {
    const db = fixtureDb();
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version = 62').get()).toEqual({
      version: 62,
    });
    db.exec(downSql);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_lineage_operations'").get(),
    ).toBeUndefined();
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version = 62').get()).toBeUndefined();

    db.exec(upSql);
    insertOperation(db, pendingOperation());
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version = 62').get()).toEqual({
      version: 62,
    });
  });

  it('unstamps before destructive down steps and recovers after interruption', async () => {
    const unstampOffset = downSql.indexOf(
      'DELETE FROM schema_migrations WHERE version = 62',
    );
    const firstDropOffset = downSql.indexOf('DROP TRIGGER');
    expect(unstampOffset).toBeGreaterThanOrEqual(0);
    expect(unstampOffset).toBeLessThan(firstDropOffset);

    const sqlite = fixtureDb();
    insertOperation(sqlite, pendingOperation());
    sqlite.exec('DELETE FROM schema_migrations WHERE version = 62;');

    await applyMigration0062(runnerAdapter(sqlite));

    expect(sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 62').get()).toEqual({
      version: 62,
    });
    expect(
      sqlite.prepare('SELECT COUNT(*) AS count FROM session_lineage_operations').get(),
    ).toEqual({ count: 1 });
  });

  it('executes the inlined runner migration and remains idempotent', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);');
    const db = runnerAdapter(sqlite);

    await applyMigration0062(db);
    await applyMigration0062(db);

    expect(
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_lineage_operations'").get(),
    ).toEqual({ name: 'session_lineage_operations' });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 62').get()).toEqual({
      count: 1,
    });
  });

  it('direct applyMigration0062 reconciles missing guards on a stamped schema', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);');
    const db = runnerAdapter(sqlite);
    await applyMigration0062(db);
    sqlite.exec(`
      DROP TRIGGER IF EXISTS trg_session_lineage_operations_insert_collision;
      DROP TRIGGER IF EXISTS trg_session_lineage_operations_delete_protected;
    `);

    await applyMigration0062(db);

    const triggers = sqlite
      .prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'trigger' AND tbl_name = 'session_lineage_operations'
        ORDER BY name
      `)
      .all();
    expect(triggers).toEqual([
      { name: 'trg_session_lineage_operations_adoption_immutable' },
      { name: 'trg_session_lineage_operations_delete_protected' },
      { name: 'trg_session_lineage_operations_insert_collision' },
      { name: 'trg_session_lineage_operations_request_immutable' },
    ]);
  });

  it('chains migration 0062 in both repair and full paths and bumps the latest version', () => {
    expect(runnerSource).toContain('export async function applyMigration0062');
    expect(runnerSource.match(/await applyMigration0062\(db\);/g)).toHaveLength(2);
    expect(parseLatestMigrationVersion(runnerSource)).toBeGreaterThanOrEqual(62);
    const migration0062 = runnerSource.slice(
      runnerSource.indexOf('Migration 0062'),
      runnerSource.indexOf('// Public API'),
    );
    expect(upSql).toMatch(/\) WITHOUT ROWID;/);
    expect(migration0062).toMatch(/\) WITHOUT ROWID;/);
    const stampOffset = migration0062.lastIndexOf(
      'INSERT OR IGNORE INTO schema_migrations (version) VALUES (62)',
    );
    expect(stampOffset).toBeGreaterThan(
      migration0062.indexOf('trg_session_lineage_operations_adoption_immutable'),
    );
    expect(migration0062).not.toContain('transaction_id');
  });
});
