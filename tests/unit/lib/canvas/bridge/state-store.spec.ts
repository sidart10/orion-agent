/**
 * IMPL-019b — IndexedDB-backed StateStore tests.
 *
 * Exercises the four standalone functions (save / load / deleteKey / list) and
 * the bound `createStateStore()` surface over a fresh fake-indexeddb factory per
 * test (so tests are isolated and jsdom — which lacks IndexedDB — still works).
 *
 * Covers:
 *   - save/load round-trip (object, primitive, null)
 *   - found:false vs. stored-null distinction
 *   - 5 MB cap rejection (6 MB value -> StateStoreError 'valueTooLarge')
 *   - non-serializable value rejection ('serialization')
 *   - list(prefix) filtering + sort
 *   - delete (present + absent)
 *   - IDB error fallback (a getDb that rejects -> StateStoreError 'io')
 *
 * NOTE: scoping (the `canvas:{sessionId}:{artifactId}:` prefix) is the HANDLER's
 * job, asserted in handlers-state-events.spec.ts. This store is scope-agnostic.
 */

import { describe, it, expect, beforeEach, beforeAll } from 'vitest';
import * as fakeIdb from 'fake-indexeddb';
import { IDBFactory } from 'fake-indexeddb';
import { openDB, type IDBPDatabase } from 'idb';

import {
  createStateStore,
  save,
  load,
  deleteKey,
  list,
  StateStoreError,
  MAX_STATE_VALUE_BYTES,
  DB_NAME,
  STORE_NAME,
  DB_VERSION,
  type StateStore,
  type StateStoreCtx,
} from '@/lib/canvas/bridge/state-store';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * jsdom lacks IndexedDB AND its companion globals (IDBRequest, IDBKeyRange, …)
 * which `idb` 8.x references internally (instanceof checks during wrapping).
 * Install the full fake-indexeddb global set once; each test still passes a
 * fresh IDBFactory for data isolation.
 */
function installIdbGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  for (const name of [
    'IDBRequest',
    'IDBOpenDBRequest',
    'IDBDatabase',
    'IDBTransaction',
    'IDBObjectStore',
    'IDBIndex',
    'IDBCursor',
    'IDBCursorWithValue',
    'IDBKeyRange',
    'IDBVersionChangeEvent',
    'IDBFactory',
  ] as const) {
    if (g[name] === undefined) {
      g[name] = (fakeIdb as unknown as Record<string, unknown>)[name];
    }
  }
}

beforeAll(() => {
  installIdbGlobals();
});

/** Build a store backed by a brand-new in-memory IndexedDB. */
function freshStore(): StateStore {
  return createStateStore({ indexedDB: new IDBFactory() });
}

/** Build a raw ctx over a fresh fake-indexeddb for the standalone-function tests. */
function freshCtx(): StateStoreCtx {
  const factory = new IDBFactory();
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = factory;
  let dbPromise: Promise<IDBPDatabase> | null = null;
  return {
    getDb() {
      if (!dbPromise) {
        dbPromise = openDB(DB_NAME, DB_VERSION, {
          upgrade(db) {
            if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
          },
        }) as Promise<IDBPDatabase>;
      }
      return dbPromise;
    },
  };
}

// ---------------------------------------------------------------------------
// createStateStore — bound surface
// ---------------------------------------------------------------------------

describe('createStateStore (bound surface)', () => {
  let store: StateStore;
  beforeEach(() => {
    store = freshStore();
  });

  it('round-trips an object through save -> load', async () => {
    await store.save('foo', { bar: 1, nested: { ok: true } });
    const result = await store.load('foo');
    expect(result.found).toBe(true);
    expect(result.value).toEqual({ bar: 1, nested: { ok: true } });
  });

  it('round-trips a primitive and an array', async () => {
    await store.save('num', 42);
    await store.save('arr', [1, 'two', false]);
    expect((await store.load('num')).value).toBe(42);
    expect((await store.load('arr')).value).toEqual([1, 'two', false]);
  });

  it('returns { found: false } for an absent key', async () => {
    const result = await store.load('never-written');
    expect(result.found).toBe(false);
    expect(result.value).toBeUndefined();
  });

  it('distinguishes a stored null from an absent key', async () => {
    await store.save('explicit-null', null);
    const result = await store.load('explicit-null');
    expect(result.found).toBe(true);
    expect(result.value).toBeNull();
  });

  it('overwrites an existing key', async () => {
    await store.save('k', 'first');
    await store.save('k', 'second');
    expect((await store.load('k')).value).toBe('second');
  });

  it('deletes a key (and is a no-op for an absent key)', async () => {
    await store.save('to-delete', 1);
    await store.delete('to-delete');
    expect((await store.load('to-delete')).found).toBe(false);
    // No-op delete must not throw.
    await expect(store.delete('never-existed')).resolves.toBeUndefined();
  });

  it('lists keys by prefix, sorted ascending', async () => {
    await store.save('canvas:s1:a1:zeta', 1);
    await store.save('canvas:s1:a1:alpha', 2);
    await store.save('canvas:s1:a2:other', 3); // different artifact prefix
    await store.save('unrelated', 4);
    const keys = await store.list('canvas:s1:a1:');
    expect(keys).toEqual(['canvas:s1:a1:alpha', 'canvas:s1:a1:zeta']);
  });
});

// ---------------------------------------------------------------------------
// 5 MB cap (FIND-020)
// ---------------------------------------------------------------------------

describe('5 MB cap', () => {
  it('rejects a 6 MB value with StateStoreError("valueTooLarge")', async () => {
    const store = freshStore();
    // A 6 MB string (> the 5 MB MAX_STATE_VALUE_BYTES cap).
    const sixMB = 'x'.repeat(6 * 1024 * 1024);
    await expect(store.save('big', sixMB)).rejects.toBeInstanceOf(StateStoreError);
    try {
      await store.save('big', sixMB);
    } catch (err) {
      expect(err).toBeInstanceOf(StateStoreError);
      expect((err as StateStoreError).kind).toBe('valueTooLarge');
      expect((err as StateStoreError).message).toContain(String(MAX_STATE_VALUE_BYTES));
    }
  });

  it('accepts a value just under the cap', async () => {
    const store = freshStore();
    // ~1 MB string is comfortably under 5 MB.
    const oneMB = 'y'.repeat(1 * 1024 * 1024);
    await expect(store.save('ok', oneMB)).resolves.toBeUndefined();
    expect((await store.load('ok')).value).toBe(oneMB);
  });

  it('confirms the cap constant is exactly 5 MB', () => {
    expect(MAX_STATE_VALUE_BYTES).toBe(5 * 1024 * 1024);
  });
});

// ---------------------------------------------------------------------------
// Serialization + IDB error mapping
// ---------------------------------------------------------------------------

describe('error mapping', () => {
  it('rejects a non-serializable value with StateStoreError("serialization")', async () => {
    const store = freshStore();
    const circular: Record<string, unknown> = {};
    circular.self = circular; // JSON.stringify throws on a circular ref
    try {
      await store.save('bad', circular);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(StateStoreError);
      expect((err as StateStoreError).kind).toBe('serialization');
    }
  });

  it('maps an underlying IDB failure to StateStoreError("io") on save', async () => {
    // A ctx whose getDb rejects simulates a closed/blocked IndexedDB.
    const brokenCtx: StateStoreCtx = {
      getDb: () => Promise.reject(new Error('IDB unavailable')),
    };
    await expect(save(brokenCtx, 'k', { a: 1 })).rejects.toMatchObject({
      name: 'StateStoreError',
      kind: 'io',
    });
  });

  it('maps an underlying IDB failure to StateStoreError("io") on load', async () => {
    const brokenCtx: StateStoreCtx = {
      getDb: () => Promise.reject(new Error('IDB unavailable')),
    };
    await expect(load(brokenCtx, 'k')).rejects.toMatchObject({ kind: 'io' });
  });
});

// ---------------------------------------------------------------------------
// Standalone functions (ctx-first)
// ---------------------------------------------------------------------------

describe('standalone functions', () => {
  it('save/load/deleteKey/list operate over an injected ctx', async () => {
    const ctx = freshCtx();
    await save(ctx, 'p:1', { v: 'a' });
    await save(ctx, 'p:2', { v: 'b' });
    expect((await load(ctx, 'p:1')).value).toEqual({ v: 'a' });
    expect(await list(ctx, 'p:')).toEqual(['p:1', 'p:2']);
    await deleteKey(ctx, 'p:1');
    expect((await load(ctx, 'p:1')).found).toBe(false);
    expect(await list(ctx, 'p:')).toEqual(['p:2']);
  });
});
