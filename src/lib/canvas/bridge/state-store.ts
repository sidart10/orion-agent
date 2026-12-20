/**
 * OrionBridge — IndexedDB-backed state store (P7c-2 / IMPL-019b)
 *
 * A tiny key-value store over IndexedDB, used by the bridge's state.save /
 * state.load handlers to persist artifact-scoped state from in-iframe canvas
 * code. The `idb` library (library-first per AGENTS.md (Repo workflow) —
 * "check what a library already ships") wraps the raw IndexedDB API in promises — we
 * never hand-roll the open/transaction/cursor dance.
 *
 * API SHAPE: four standalone exported functions — save / load / delete / list —
 * each taking a `StateStoreCtx` as the first argument. `createStateStore(opts)`
 * builds the ctx (lazily opening the DB) and binds the four functions into a
 * `StateStore` object the handlers consume. Both surfaces are exported: the
 * standalone functions are unit-testable in isolation; the bound object is the
 * ergonomic surface for createParentEndpoint(deps).
 *
 * SCOPING (FIND-015/016): the bridge handlers prefix every user key as
 * `canvas:{sessionId}:{artifactId}:{userKey}` BEFORE delegating here, so one
 * artifact can never read another's state. This module is scope-agnostic — it
 * stores whatever scoped key string it is handed. The prefix discipline lives in
 * handlers.ts (createSaveStateHandler / createLoadStateHandler).
 *
 * 5 MB CAP (FIND-020): save() rejects a value whose JSON serialization exceeds
 * MAX_STATE_VALUE_BYTES. 5 MB matches typical canvas-artifact size and the
 * SQLite row-update perf budget; quota-aware LRU eviction is the N+1 follow-up
 * (see IMPL-019b risks[]).
 *
 * INERT-UNTIL-WIRED (guardrail G-B): this module is imported by handlers.ts only;
 * the handlers stay `notImplemented` until createParentEndpoint(deps) is given a
 * stateStore. No live runtime path touches IndexedDB until then.
 *
 * @see ./handlers — createSaveStateHandler / createLoadStateHandler delegate here
 * @see ./index — createParentEndpoint wires a StateStore instance into deps
 */

import { openDB, type IDBPDatabase } from 'idb';

// =============================================================================
// Constants
// =============================================================================

/** The IndexedDB database name. One DB for all bridge state. */
export const DB_NAME = 'canvas-bridge';

/** The single object store: a string key -> arbitrary JSON value. */
export const STORE_NAME = 'canvas-bridge-state';

/** Schema version. Bump + add an upgrade branch when the store shape changes. */
export const DB_VERSION = 1;

/**
 * Hard cap on the serialized byte size of a single state value (FIND-020).
 * A value larger than this is rejected by save() with `valueTooLarge` so the
 * caller knows to shrink it rather than silently overflowing the quota.
 */
export const MAX_STATE_VALUE_BYTES = 5 * 1024 * 1024; // 5 MB

// =============================================================================
// Types
// =============================================================================

/** Result of a load(): `found:false` distinguishes "absent" from a stored null. */
export interface StateLoadResult {
  found: boolean;
  value?: unknown;
}

/**
 * The context the standalone functions operate over: a lazy getter for the
 * shared IndexedDB connection. `createStateStore` builds one; tests can build a
 * trivial ctx that resolves a fake-indexeddb-backed connection.
 */
export interface StateStoreCtx {
  /** Resolve the (memoized) IndexedDB connection. */
  getDb(): Promise<IDBPDatabase>;
}

/**
 * The public StateStore surface the bridge handlers consume — the four
 * standalone functions pre-bound to a ctx. Kept minimal + Promise-based so it
 * can be backed by IndexedDB in production OR by an in-memory fake in tests
 * without the handlers caring which.
 */
export interface StateStore {
  /**
   * Persist `value` under `scopedKey`. Resolves on success; rejects with a
   * StateStoreError when the value exceeds the 5 MB cap or IDB write fails.
   */
  save(scopedKey: string, value: unknown): Promise<void>;
  /**
   * Read the value at `scopedKey`. Resolves to `{ found: false }` when the key
   * is absent (distinct from a stored `null`, which is `{ found: true, value: null }`).
   */
  load(scopedKey: string): Promise<StateLoadResult>;
  /** Delete the value at `scopedKey` (no-op if absent). */
  delete(scopedKey: string): Promise<void>;
  /** List all keys that start with `prefix` (e.g. one artifact's keys). */
  list(prefix: string): Promise<string[]>;
}

/**
 * Distinguishable error for cap violations vs. underlying IDB failures, so the
 * handler can map them onto the right BridgeError code (`invalidInput` vs.
 * `internal`).
 */
export class StateStoreError extends Error {
  constructor(
    message: string,
    /** Discriminator the handler maps onto a BridgeError code. */
    readonly kind: 'valueTooLarge' | 'serialization' | 'io',
  ) {
    super(message);
    this.name = 'StateStoreError';
  }
}

// =============================================================================
// Internal helpers
// =============================================================================

/**
 * Measure the serialized byte size of a JSON value. Uses TextEncoder when
 * available (jsdom + browsers + Node) for an exact UTF-8 byte count; falls back
 * to `Buffer.byteLength` (Node) — the fallback path is never reached in any
 * supported runtime because TextEncoder is a global everywhere.
 */
function serializedByteSize(json: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(json).length;
  }
  return typeof Buffer !== 'undefined' ? Buffer.byteLength(json, 'utf8') : json.length;
}

// =============================================================================
// Standalone functions (the grep-discoverable surface)
// =============================================================================

/**
 * Persist `value` under `scopedKey` in the bridge state store.
 *
 * Serializes + enforces the 5 MB cap (FIND-020) BEFORE touching IndexedDB, so an
 * oversized value never writes. `undefined` is normalized to `null` (IndexedDB
 * cannot store `undefined`).
 *
 * @throws StateStoreError('valueTooLarge') when serialized size > 5 MB
 * @throws StateStoreError('serialization') when value is not JSON-serializable
 * @throws StateStoreError('io') when the IndexedDB write fails
 */
export async function save(
  ctx: StateStoreCtx,
  scopedKey: string,
  value: unknown,
): Promise<void> {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new StateStoreError('value is not JSON-serializable', 'serialization');
  }
  // `undefined` serializes to `undefined` (not a string) — store as null.
  const payload = json === undefined ? null : value;
  const size = serializedByteSize(json ?? 'null');
  if (size > MAX_STATE_VALUE_BYTES) {
    throw new StateStoreError(
      `state value ${size} bytes exceeds ${MAX_STATE_VALUE_BYTES} byte cap`,
      'valueTooLarge',
    );
  }
  try {
    const db = await ctx.getDb();
    await db.put(STORE_NAME, payload, scopedKey);
  } catch (err) {
    throw new StateStoreError(
      err instanceof Error ? err.message : 'IndexedDB write failed',
      'io',
    );
  }
}

/**
 * Read the value at `scopedKey`.
 *
 * Returns `{ found: false }` when the key is absent, distinct from a stored
 * `null` which returns `{ found: true, value: null }`. Membership is checked via
 * `count()` (returns 1 for a present key even if its value is null).
 *
 * @throws StateStoreError('io') when the IndexedDB read fails
 */
export async function load(
  ctx: StateStoreCtx,
  scopedKey: string,
): Promise<StateLoadResult> {
  try {
    const db = await ctx.getDb();
    const present = (await db.count(STORE_NAME, scopedKey)) > 0;
    if (!present) return { found: false };
    const value = await db.get(STORE_NAME, scopedKey);
    return { found: true, value };
  } catch (err) {
    throw new StateStoreError(
      err instanceof Error ? err.message : 'IndexedDB read failed',
      'io',
    );
  }
}

/**
 * Delete the value at `scopedKey` (no-op when absent).
 *
 * Exported as `deleteKey` (not `delete` — a reserved word); the StateStore
 * object binds it as the `delete` method.
 *
 * @throws StateStoreError('io') when the IndexedDB delete fails
 */
export async function deleteKey(ctx: StateStoreCtx, scopedKey: string): Promise<void> {
  try {
    const db = await ctx.getDb();
    await db.delete(STORE_NAME, scopedKey);
  } catch (err) {
    throw new StateStoreError(
      err instanceof Error ? err.message : 'IndexedDB delete failed',
      'io',
    );
  }
}

/**
 * List every key whose string starts with `prefix`, sorted ascending.
 *
 * Used to enumerate one artifact's keys (the handler passes the
 * `canvas:{sessionId}:{artifactId}:` prefix).
 *
 * @throws StateStoreError('io') when the IndexedDB read fails
 */
export async function list(ctx: StateStoreCtx, prefix: string): Promise<string[]> {
  try {
    const db = await ctx.getDb();
    const allKeys = await db.getAllKeys(STORE_NAME);
    return allKeys
      .filter((k): k is string => typeof k === 'string' && k.startsWith(prefix))
      .sort();
  } catch (err) {
    throw new StateStoreError(
      err instanceof Error ? err.message : 'IndexedDB list failed',
      'io',
    );
  }
}

// =============================================================================
// Factory — binds the standalone functions to a lazily-opened ctx
// =============================================================================

/**
 * Build the shared lazy DB getter. The open promise is memoized so all calls
 * share one connection; a failed open is NOT cached (the next call retries) so a
 * transient open failure cannot permanently brick state.
 *
 * When `factory` is injected (tests pass fake-indexeddb's IDBFactory), it is set
 * on the GLOBAL `indexedDB` ONCE and left for the connection's lifetime. `idb`'s
 * openDB always reads the global, and its transaction/cursor machinery keeps
 * referencing the global IndexedDB constructors after open — so restoring the
 * global mid-life would break subsequent put/get. The injected-factory path is
 * TEST-ONLY; production passes nothing and uses the real global untouched.
 */
function makeGetDb(factory?: IDBFactory): () => Promise<IDBPDatabase> {
  let dbPromise: Promise<IDBPDatabase> | null = null;

  if (factory) {
    (globalThis as { indexedDB?: IDBFactory }).indexedDB = factory;
  }

  const open = (): Promise<IDBPDatabase> =>
    openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      },
    }) as Promise<IDBPDatabase>;

  return function getDb(): Promise<IDBPDatabase> {
    if (dbPromise) return dbPromise;
    dbPromise = open().catch((err) => {
      dbPromise = null; // do not cache a failed open — next call retries
      throw err;
    }) as Promise<IDBPDatabase>;
    return dbPromise;
  };
}

/**
 * Create an IndexedDB-backed StateStore: a `{ save, load, delete, list }` object
 * with each method pre-bound to a lazily-opened DB connection.
 *
 * @param opts.indexedDB - optional IDBFactory; production omits it (uses the
 *   global `indexedDB`), tests pass fake-indexeddb's factory. Injecting the
 *   factory keeps the store unit-testable in jsdom (which lacks IndexedDB).
 * @returns a StateStore with save / load / delete / list.
 */
export function createStateStore(opts?: { indexedDB?: IDBFactory }): StateStore {
  const ctx: StateStoreCtx = { getDb: makeGetDb(opts?.indexedDB) };
  return {
    save: (scopedKey, value) => save(ctx, scopedKey, value),
    load: (scopedKey) => load(ctx, scopedKey),
    delete: (scopedKey) => deleteKey(ctx, scopedKey),
    list: (prefix) => list(ctx, prefix),
  };
}
