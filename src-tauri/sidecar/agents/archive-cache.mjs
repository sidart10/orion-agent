/**
 * Agent Archive Cache — 5s TTL in-memory cache for `is_archived` lookups.
 *
 * WFS-agent-folder-unification IMPL-007.
 *
 * Why a cache: every subagent spawn (Pi side via `runSubagent`) and every
 * Claude SDK agents-map build issues an archive check. Without a cache,
 * each spawn opens the SQLite DB, runs a SELECT, and closes it. The TTL
 * keeps repeated spawns within a single conversation sub-millisecond
 * while keeping data fresh enough to honour CRUD mutations.
 *
 * Why DB-backed (not config.yaml-backed): `is_archived` is a runtime DB
 * flag set by the `archive_agent` IPC (see commands/agents.rs:704). It
 * is NOT persisted in config.yaml — config.yaml carries authoring fields
 * (name, description, model, tools); archive is purely a runtime "hide
 * from pickers" toggle. The agents table is therefore the single source
 * of truth.
 *
 * Invariants:
 *   - Built-in archived agents and vault archived agents behave
 *     identically — the DB flag is layer-agnostic.
 *   - Cache TTL = 5_000ms (configurable via opts for tests).
 *   - `invalidateAll()` is called from `sdk-runner.mjs` on every
 *     `agents_reload` stdin command (broadcast by Rust after every CRUD
 *     mutation), which keeps invalidation sub-second.
 *   - The 5s TTL is a backstop for unexpected drift; the IPC
 *     invalidation path is the primary refresh trigger.
 *   - Module state is process-local (Map<slug, …>); no cross-process
 *     races because the sidecar is single-threaded JS.
 *
 * @module agents/archive-cache
 */

import { createRequire } from "module";

const _require = createRequire(import.meta.url);

/** Default TTL — 5 seconds. */
const DEFAULT_TTL_MS = 5_000;

/**
 * @typedef {Object} CacheEntry
 * @property {boolean} isArchived
 * @property {number} fetchedAt - epoch ms
 */

/** @type {Map<string, CacheEntry>} */
const _cache = new Map();

/** Override TTL — used by tests via `__setTtlForTest`. */
let _ttlMs = DEFAULT_TTL_MS;

/**
 * Error thrown when a spawn is requested for an archived agent.
 *
 * Carries `code = 'AGENT_ARCHIVED'` so callers can distinguish from
 * generic errors and produce actionable UX messages.
 */
export class AgentArchivedError extends Error {
  /**
   * @param {string} message
   * @param {string} [slug]
   */
  constructor(message, slug) {
    super(message);
    this.name = "AgentArchivedError";
    this.code = "AGENT_ARCHIVED";
    if (slug) this.slug = slug;
  }
}

/**
 * Open a read-only SQLite handle to the agents DB.
 *
 * Mirrors `agents/resolver.mjs::openDb` so this module never needs the
 * resolver as a dependency (keeps the cache standalone for testing).
 *
 * @param {string} [explicitDbPath]
 * @returns {import('node:sqlite').DatabaseSync | null}
 */
function openDbReadOnly(explicitDbPath) {
  const dbPath = explicitDbPath || process.env.ORION_DB_PATH;
  if (!dbPath) return null;
  try {
    const { DatabaseSync } = _require("node:sqlite");
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

/**
 * Read the `is_archived` flag for a slug from the agents DB.
 *
 * Returns:
 *   - `true`  → row exists and is_archived = 1
 *   - `false` → row exists and is_archived = 0
 *   - `null`  → no row, no DB, or table missing (unknown slug treated as
 *     "not archived" by callers; the existence check is the spawn-time
 *     responsibility of `getAgentDefForSubagent`, NOT the cache)
 *
 * @param {string} slug
 * @param {string} [explicitDbPath]
 * @returns {boolean|null}
 */
function readArchiveFlagFromDb(slug, explicitDbPath) {
  const db = openDbReadOnly(explicitDbPath);
  if (!db) return null;
  try {
    // Tolerate fresh installs where migration 0045 has not run yet.
    const tableRow = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='agents'",
      )
      .get();
    if (!tableRow) return null;

    const row = db
      .prepare("SELECT is_archived AS isArchived FROM agents WHERE slug = ?")
      .get(slug);
    if (!row) return null;
    return row.isArchived === 1 || row.isArchived === true;
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Check whether an agent is archived.
 *
 * Cache-hit (entry younger than TTL): O(1) Map read, no DB I/O.
 * Cache-miss / expired: opens read-only DB, runs SELECT, populates cache.
 * Unknown slug (no row): returns `false` and does NOT populate the cache
 * (so a freshly-created agent is visible immediately on next spawn
 * without waiting for TTL or invalidation).
 *
 * @param {string} slug
 * @param {object} [opts]
 * @param {string} [opts.dbPath] - Override ORION_DB_PATH (tests)
 * @param {number} [opts.now] - Inject timestamp (tests)
 * @returns {boolean}
 */
export function isArchived(slug, opts = {}) {
  if (typeof slug !== "string" || slug.length === 0) return false;
  const now = typeof opts.now === "number" ? opts.now : Date.now();

  const cached = _cache.get(slug);
  if (cached && now - cached.fetchedAt < _ttlMs) {
    return cached.isArchived;
  }

  const fromDb = readArchiveFlagFromDb(slug, opts.dbPath);
  if (fromDb === null) {
    // Unknown slug or DB unavailable — don't cache, treat as "not archived".
    // (The unknown-slug case is already rejected upstream by the loader.)
    return false;
  }
  _cache.set(slug, { isArchived: fromDb, fetchedAt: now });
  return fromDb;
}

/**
 * Invalidate a single slug. Called when a specific agent is mutated.
 *
 * @param {string} slug
 */
export function invalidate(slug) {
  if (typeof slug !== "string") return;
  _cache.delete(slug);
}

/**
 * Invalidate the entire cache.
 *
 * Hooked from `sdk-runner.mjs` on every `agents_reload` stdin command —
 * broadcast by Rust after `archive_agent`, `update_agent`, `delete_agent`,
 * and `create_agent`. Sub-second invalidation; the 5s TTL is just a
 * backstop.
 */
export function invalidateAll() {
  _cache.clear();
}

/**
 * Test helper — override TTL. Restores via the returned cleanup fn.
 * @param {number} ms
 * @returns {() => void}
 */
export function __setTtlForTest(ms) {
  const prev = _ttlMs;
  _ttlMs = ms;
  return () => {
    _ttlMs = prev;
  };
}

/**
 * Test helper — read current cache size without exposing the Map.
 * @returns {number}
 */
export function __cacheSize() {
  return _cache.size;
}
