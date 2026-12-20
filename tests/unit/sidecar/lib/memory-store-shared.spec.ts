/**
 * Unit tests for src-tauri/sidecar/lib/memory-store-shared.mjs
 *
 * ELEPHANT-1 / M4 resolution (WFS-bg-services-phase-b-2026-05-03 IMPL-001).
 * Covers storeChunk + deleteChunk + dedup-by-hash + transaction rollback +
 * model param preservation across the three caller-equivalent invocations.
 *
 * Uses node:sqlite in-memory DBs — same pattern as para-capture-cli.spec.ts.
 */

import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import { createRequire } from 'module';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

let mod: any;

beforeAll(async () => {
  mod = await import('../../../../src-tauri/sidecar/lib/memory-store-shared.mjs');
});

// --- helpers --------------------------------------------------------------

function makeDb({ withFts = true }: { withFts?: boolean } = {}): any {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE memory_chunks (
      id TEXT PRIMARY KEY,
      entity_id TEXT,
      entity_type TEXT,
      source TEXT NOT NULL DEFAULT 'memory',
      path TEXT,
      start_line INTEGER NOT NULL DEFAULT 0,
      end_line INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL,
      embedding_json TEXT,
      model TEXT NOT NULL DEFAULT 'multilingual-e5-small',
      hash TEXT NOT NULL,
      memory_type TEXT,
      tags TEXT,
      conversation_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  if (withFts) {
    // node:sqlite ships with FTS5 enabled on macOS — same as the existing knowledge.spec.ts harness.
    db.exec(`
      CREATE VIRTUAL TABLE memory_fts USING fts5(
        text, id UNINDEXED, path UNINDEXED, source UNINDEXED,
        entity_id UNINDEXED, entity_type UNINDEXED, memory_type UNINDEXED,
        tokenize = 'porter'
      );
    `);
  }
  return db;
}

let db: any;

beforeEach(() => {
  db = makeDb();
});

afterEach(() => {
  try { db?.close(); } catch { /* already closed */ }
});

// --- canonical SQL constant ----------------------------------------------

describe('MEMORY_STORE_INSERT_SQL', () => {
  it('exports the canonical 10-parameter INSERT shape with datetime("now") literals', () => {
    expect(mod.MEMORY_STORE_INSERT_SQL).toBe(
      "INSERT INTO memory_chunks (id, entity_id, entity_type, source, path, text, hash, memory_type, tags, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))",
    );
  });
});

// --- storeChunk happy path -----------------------------------------------

describe('storeChunk happy path', () => {
  it('inserts a new chunk into memory_chunks + memory_fts and returns inserted:true', () => {
    const result = mod.storeChunk({
      db,
      id: 'chk_test_0001',
      source: 'learning',
      text: 'happy-path content',
      hash: 'hash_0001',
      memoryType: 'TIP',
      tags: 'one,two',
      model: 'none',
    });

    expect(result.inserted).toBe(true);
    expect(result.existingId).toBeUndefined();

    const row = db.prepare('SELECT * FROM memory_chunks WHERE id = ?').get('chk_test_0001');
    expect(row).toBeDefined();
    expect(row.text).toBe('happy-path content');
    expect(row.hash).toBe('hash_0001');
    expect(row.memory_type).toBe('TIP');
    expect(row.tags).toBe('one,two');
    expect(row.model).toBe('none');
    expect(row.source).toBe('learning');

    const ftsRow = db.prepare("SELECT * FROM memory_fts WHERE id = 'chk_test_0001'").get();
    expect(ftsRow).toBeDefined();
    expect(ftsRow.text).toBe('happy-path content');
  });
});

// --- dedup-by-hash --------------------------------------------------------

describe('storeChunk dedup-by-hash', () => {
  it('skips INSERT and returns existingId when hash already exists', () => {
    mod.storeChunk({
      db, id: 'chk_first', source: 'learning', text: 'first', hash: 'duplicate_hash',
      memoryType: 'TIP', tags: null, model: 'none',
    });

    const result = mod.storeChunk({
      db, id: 'chk_second', source: 'learning', text: 'first', hash: 'duplicate_hash',
      memoryType: 'TIP', tags: null, model: 'none',
    });

    expect(result.inserted).toBe(false);
    expect(result.existingId).toBe('chk_first');

    const count = db.prepare("SELECT COUNT(*) AS n FROM memory_chunks WHERE hash = 'duplicate_hash'").get();
    expect(count.n).toBe(1);
  });
});

// --- deleteChunk happy path -----------------------------------------------

describe('deleteChunk happy path', () => {
  it('removes the chunk + FTS row and returns deleted:true', () => {
    mod.storeChunk({
      db, id: 'chk_del_1', source: 'learning', text: 'to be deleted', hash: 'hash_del',
      memoryType: 'TIP', tags: null, model: 'none',
    });
    expect(db.prepare("SELECT id FROM memory_chunks WHERE id = 'chk_del_1'").get()).toBeDefined();

    const res = mod.deleteChunk({ db, id: 'chk_del_1' });
    expect(res.deleted).toBe(true);

    expect(db.prepare("SELECT id FROM memory_chunks WHERE id = 'chk_del_1'").get()).toBeUndefined();
    expect(db.prepare("SELECT id FROM memory_fts WHERE id = 'chk_del_1'").get()).toBeUndefined();
  });

  it('returns deleted:false (no error) when id does not exist', () => {
    const res = mod.deleteChunk({ db, id: 'chk_nonexistent' });
    expect(res.deleted).toBe(false);
  });
});

// --- transaction rollback -------------------------------------------------

describe('storeChunk rollback on FTS failure', () => {
  it('rolls back memory_chunks insert when memory_fts insert fails (FTS5 type mismatch)', () => {
    // Create a non-FTS5 stand-in for memory_fts that REJECTS our insert by
    // exposing a column with NOT NULL we can't satisfy. This forces the inner
    // FTS insert to throw with a non-"no such table" error, exercising the
    // M3 rethrow + ROLLBACK path.
    const tightDb = new DatabaseSync(':memory:');
    tightDb.exec(`
      CREATE TABLE memory_chunks (
        id TEXT PRIMARY KEY, entity_id TEXT, entity_type TEXT,
        source TEXT, path TEXT, start_line INTEGER DEFAULT 0,
        end_line INTEGER DEFAULT 0, text TEXT NOT NULL,
        embedding_json TEXT, model TEXT, hash TEXT NOT NULL,
        memory_type TEXT, tags TEXT, conversation_id TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE memory_fts (
        text TEXT, id TEXT, path TEXT, source TEXT,
        entity_id TEXT, entity_type TEXT, memory_type TEXT,
        forced_not_null TEXT NOT NULL
      );
    `);

    expect(() =>
      mod.storeChunk({
        db: tightDb,
        id: 'chk_rollback',
        source: 'learning',
        text: 'rollback test',
        hash: 'hash_rollback',
        memoryType: 'TIP',
        tags: null,
        model: 'none',
      }),
    ).toThrow();

    // memory_chunks insert MUST have been rolled back.
    const row = tightDb.prepare("SELECT id FROM memory_chunks WHERE id = 'chk_rollback'").get();
    expect(row).toBeUndefined();

    tightDb.close();
  });
});

// --- model param preservation --------------------------------------------

describe('storeChunk preserves model param verbatim across the 3 caller-equivalent invocations', () => {
  it('para-capture-equivalent: model="multilingual-e5-small" + memory_type="USER_PREFERENCE" + bound path', () => {
    mod.storeChunk({
      db,
      id: 'chk_para',
      source: 'learning',
      path: '/some/vault/Resources/preferences.yaml',
      text: 'User preference: foo = bar',
      hash: 'hash_para',
      memoryType: 'USER_PREFERENCE',
      tags: 'preference,foo',
      model: 'multilingual-e5-small',
    });
    const row = db.prepare("SELECT * FROM memory_chunks WHERE id = 'chk_para'").get();
    expect(row.model).toBe('multilingual-e5-small');
    expect(row.memory_type).toBe('USER_PREFERENCE');
    expect(row.path).toBe('/some/vault/Resources/preferences.yaml');
  });

  it('knowledge-equivalent: model="none" + entity_id/entity_type bound + NULL path', () => {
    mod.storeChunk({
      db,
      id: 'chk_know',
      entityId: 'proj_abc',
      entityType: 'project',
      source: 'learning',
      text: 'project learning content',
      hash: 'hash_know',
      memoryType: 'PROJECT_LEARNING',
      tags: 'testing',
      model: 'none',
    });
    const row = db.prepare("SELECT * FROM memory_chunks WHERE id = 'chk_know'").get();
    expect(row.model).toBe('none');
    expect(row.entity_id).toBe('proj_abc');
    expect(row.entity_type).toBe('project');
    expect(row.path).toBeNull();
  });

  it('rust-handler-equivalent: model="none" + NULL entity + NULL path', () => {
    mod.storeChunk({
      db,
      id: 'chk_rust',
      source: 'learning',
      text: 'rust handler equivalent',
      hash: 'hash_rust',
      memoryType: 'OBSERVATION',
      tags: null,
      model: 'none',
    });
    const row = db.prepare("SELECT * FROM memory_chunks WHERE id = 'chk_rust'").get();
    expect(row.model).toBe('none');
    expect(row.entity_id).toBeNull();
    expect(row.entity_type).toBeNull();
    expect(row.path).toBeNull();
  });
});

// --- argument validation --------------------------------------------------

describe('storeChunk argument validation', () => {
  it.each([
    ['db', { id: 'x', source: 's', text: 't', hash: 'h', memoryType: 'm', model: 'none' }],
    ['id', { db: makeDb(), source: 's', text: 't', hash: 'h', memoryType: 'm', model: 'none' }],
    ['hash', { db: makeDb(), id: 'x', source: 's', text: 't', memoryType: 'm', model: 'none' }],
    ['model', { db: makeDb(), id: 'x', source: 's', text: 't', hash: 'h', memoryType: 'm' }],
  ])('throws when required arg %s is missing', (label: string, args: any) => {
    expect(() => mod.storeChunk(args)).toThrow(new RegExp(label));
  });
});
