/**
 * Continuity Store (IMPL-001)
 *
 * Path-safe persistence for continuity records under a profile-aware runtime root.
 *
 * Invariants (enforced or this module throws):
 *   1. The root must NEVER resolve under the source repo, thoughts/, prompts/,
 *      .workflow/, or process.cwd(). The sidecar caller injects the root.
 *   2. conversationId / subagentRunId must be validated; path separators, '..',
 *      leading dots, and any byte outside [A-Za-z0-9._-] are rejected.
 *   3. Per-record writes are serialized via an in-process Map<key, Promise> chain.
 *      Concurrent writers MERGE (read → merge → write) rather than overwrite.
 *   4. Atomic file replacement: write to a tmp/ sibling, then rename into place.
 *   5. loadContinuity() never throws on missing/corrupt JSON — it returns
 *      emptyRecord() and (optionally) calls an injected logger.
 *
 * Production importers: run `rg -n "continuity/store.mjs" src-tauri/sidecar -g "!continuity/**"`.
 */

import { mkdir, readFile, writeFile, rename, unlink, rm, readdir, stat } from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve as pathResolve, join, dirname, sep } from 'node:path';
import { randomBytes } from 'node:crypto';

import { emptyRecord, normalize, SCHEMA_VERSION } from './schema.mjs';

// ---------------------------------------------------------------------------
// IMPL-008 retention defaults (exported so user-preference plumbing can read
// them, and so tests can reason about the cap thresholds without duplicating
// magic numbers). Caps are best-effort — pruneCompactEvents / pruneSubagents
// trim oldest-first until BOTH count and byte caps hold.
// ---------------------------------------------------------------------------
export const DEFAULT_COMPACT_EVENTS_MAX_COUNT = 50;
export const DEFAULT_COMPACT_EVENTS_MAX_BYTES = 256 * 1024;
export const DEFAULT_SUBAGENT_MAX_CHILDREN = 20;
export const DEFAULT_SUBAGENT_MAX_BYTES = 1024 * 1024;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ContinuityRootError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContinuityRootError';
  }
}

export class ContinuityIdError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContinuityIdError';
  }
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ID_MAX_LEN = 128;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Forbidden ancestor path SEGMENTS. The resolved root must not match these
 * absolute paths or have them as an ancestor.
 *
 * Note: cwd is added dynamically because it changes at runtime.
 */
const FORBIDDEN_SEGMENTS = ['thoughts', '.workflow', 'prompts'];

// ---------------------------------------------------------------------------
// Root resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the continuity root path.
 *
 * Preference order:
 *   1. profileRoot/continuity — when caller supplies it. Profile-scoped storage
 *      keeps runtime continuity per user, alongside other vault profile data.
 *   2. appDataDir/continuity — fallback. Matches ${ORION_APP_DATA_DIR}/continuity.
 *
 * Rejects roots that resolve under the source repo, thoughts/, .workflow/,
 * prompts/, or the current working directory.
 *
 * @param {{ profileRoot?: string|null, appDataDir?: string|null, logger?: (msg: string) => void }} opts
 * @returns {string} absolute path to the continuity root
 */
export function resolveContinuityRoot({ profileRoot = null, appDataDir = null } = {}) {
  let base = null;
  if (typeof profileRoot === 'string' && profileRoot.length > 0) {
    base = profileRoot;
  } else if (typeof appDataDir === 'string' && appDataDir.length > 0) {
    base = appDataDir;
  } else {
    throw new ContinuityRootError(
      'resolveContinuityRoot requires either profileRoot or appDataDir',
    );
  }

  const root = pathResolve(base, 'continuity');
  assertSafeRoot(root);
  return root;
}

function assertSafeRoot(rootAbs) {
  const cwd = pathResolve(process.cwd());

  // Forbid: anywhere inside cwd. Sidecars must not write into the project tree.
  if (isWithin(rootAbs, cwd)) {
    throw new ContinuityRootError(
      `Continuity root ${rootAbs} resolves under the project cwd (${cwd}); refuse.`,
    );
  }

  // Forbid: any path that contains a forbidden segment anywhere in its path.
  // This catches both "/repo/thoughts/x" and "/anywhere/thoughts/inner".
  const parts = rootAbs.split(sep);
  for (const seg of FORBIDDEN_SEGMENTS) {
    if (parts.includes(seg)) {
      throw new ContinuityRootError(
        `Continuity root ${rootAbs} contains forbidden segment '${seg}'; refuse.`,
      );
    }
  }
}

function isWithin(child, parent) {
  const c = pathResolve(child);
  const p = pathResolve(parent);
  if (c === p) return true;
  return c.startsWith(p + sep);
}

// ---------------------------------------------------------------------------
// ID validation
// ---------------------------------------------------------------------------

/**
 * Validate a conversationId / subagentRunId.
 *
 * Rejects:
 *   - non-strings
 *   - empty strings
 *   - leading '.'
 *   - any path separator (/, \) or ':'
 *   - '..' segments
 *   - whitespace
 *   - length > ID_MAX_LEN
 *
 * Accepts: [A-Za-z0-9][A-Za-z0-9._-]*, max 128 chars.
 *
 * @param {string} id
 * @returns {string} the validated id
 */
export function validateId(id) {
  if (typeof id !== 'string') {
    throw new ContinuityIdError(`id must be a string, got ${typeof id}`);
  }
  if (id.length === 0) {
    throw new ContinuityIdError('id must not be empty');
  }
  if (id.length > ID_MAX_LEN) {
    throw new ContinuityIdError(`id exceeds max length ${ID_MAX_LEN}`);
  }
  if (id === '..' || id.includes('..')) {
    throw new ContinuityIdError(`id must not contain '..'`);
  }
  if (id.startsWith('.')) {
    throw new ContinuityIdError(`id must not start with '.'`);
  }
  if (!ID_RE.test(id)) {
    throw new ContinuityIdError(`id contains invalid characters: ${JSON.stringify(id)}`);
  }
  return id;
}

// ---------------------------------------------------------------------------
// Path construction (always under the resolved root)
// ---------------------------------------------------------------------------

export function conversationFilePath(root, conversationId) {
  validateId(conversationId);
  const dir = join(root, 'conversations');
  const file = join(dir, `${conversationId}.json`);
  assertChildOf(root, file);
  return file;
}

export function subagentFilePath(root, conversationId, subagentRunId) {
  validateId(conversationId);
  validateId(subagentRunId);
  const dir = join(root, 'subagents', conversationId);
  const file = join(dir, `${subagentRunId}.json`);
  assertChildOf(root, file);
  return file;
}

function assertChildOf(root, candidate) {
  const r = pathResolve(root);
  const c = pathResolve(candidate);
  if (!(c === r || c.startsWith(r + sep))) {
    throw new ContinuityIdError(
      `Resolved path escapes the continuity root: ${c} not under ${r}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Load / Save (load never throws; save is atomic; updates are serialized)
// ---------------------------------------------------------------------------

/**
 * Load a continuity record. Returns `emptyRecord(conversationId)` for missing
 * or corrupt files. Never throws.
 *
 * @param {string} root  resolved continuity root
 * @param {string} conversationId
 * @param {{ logger?: (msg: string) => void }} [opts]
 * @returns {Promise<object>}
 */
export async function loadContinuity(root, conversationId, opts = {}) {
  const logger = opts.logger || (() => {});
  let filePath;
  try {
    filePath = conversationFilePath(root, conversationId);
  } catch (err) {
    // Invalid id is a programming error, but per the spec loadContinuity
    // must not throw. Return empty + log.
    logger(`[continuity-store] loadContinuity invalid id: ${err.message}`);
    return emptyRecord(typeof conversationId === 'string' ? conversationId : null);
  }

  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const { record } = normalize(parsed);
    // Force the id to match the requested key (defensive — disk could be wrong)
    record.conversationId = conversationId;
    return record;
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return emptyRecord(conversationId);
    }
    logger(`[continuity-store] loadContinuity fallback for ${conversationId}: ${err.message}`);
    return emptyRecord(conversationId);
  }
}

/**
 * Save a continuity record to disk atomically.
 *
 * Writes are normalized + size-capped before serializing. Uses tmp/ + rename
 * for crash safety. Per-record concurrent writes must go through
 * `updateContinuity()` — direct `saveContinuity()` is a last-writer-wins API
 * intended for single-writer flows (e.g., the in-process mutex callback).
 *
 * @param {string} root
 * @param {string} conversationId
 * @param {object} record
 * @returns {Promise<void>}
 */
export async function saveContinuity(root, conversationId, record) {
  const filePath = conversationFilePath(root, conversationId);
  const { record: normalized } = normalize(record);
  // Force id consistency and bump updatedAt.
  normalized.conversationId = conversationId;
  normalized.updatedAt = new Date().toISOString();

  await ensureDir(dirname(filePath));
  const tmpDir = join(root, 'tmp');
  await ensureDir(tmpDir);

  const suffix = randomBytes(8).toString('hex');
  const tmpPath = join(tmpDir, `${conversationId}.${suffix}.json`);

  let renamed = false;
  try {
    await writeFile(tmpPath, JSON.stringify(normalized), 'utf8');
    await rename(tmpPath, filePath);
    renamed = true;
  } finally {
    if (!renamed) {
      try { await unlink(tmpPath); } catch { /* best effort */ }
    }
  }
}

async function ensureDir(dir) {
  if (existsSync(dir)) return;
  try {
    await mkdir(dir, { recursive: true });
  } catch (err) {
    // EEXIST is fine — a sibling create raced us.
    if (!err || err.code !== 'EEXIST') {
      // Fallback to sync mkdir; if that fails, propagate.
      mkdirSync(dir, { recursive: true });
    }
  }
}

// ---------------------------------------------------------------------------
// Merge (used by mutex-gated updaters)
// ---------------------------------------------------------------------------

/**
 * Merge `patch` into `base`. Returns a NEW record (does not mutate inputs).
 *
 * Strategy:
 *   - Scalar fields (currentObjective, sdkSessionId): patch overrides if non-null.
 *   - Engines / userDirectives: union by string identity.
 *   - decisions / pendingActions / openQuestions / verification / compactSummaries:
 *     merge by `id` when present; on duplicate id, the entry with the LATER `ts`
 *     wins. Otherwise concatenate and normalize will dedupe-cap.
 *   - filesTouched: merge by `path`; union operations; later `lastTouchedAt` wins.
 *   - recentExchange: concatenate sorted by ts (or insertion order), capped by normalize().
 *   - artifacts / sourceOfTruth: merge by `path`; patch wins on conflict.
 *
 * @param {object} base
 * @param {object} patch
 * @returns {object}
 */
export function mergeContinuity(base, patch) {
  const a = base || emptyRecord();
  const b = patch || emptyRecord();

  const merged = {
    schemaVersion: SCHEMA_VERSION,
    conversationId: b.conversationId || a.conversationId || null,
    sdkSessionId: b.sdkSessionId || a.sdkSessionId || null,
    createdAt: a.createdAt || b.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    engines: unionStrings(a.engines, b.engines),
    currentObjective: chooseScalar(a.currentObjective, b.currentObjective),
    userDirectives: unionStrings(a.userDirectives, b.userDirectives),
    sourceOfTruth: mergeByPath(a.sourceOfTruth, b.sourceOfTruth),
    decisions: mergeByIdNewest(a.decisions, b.decisions),
    filesTouched: mergeFilesTouched(a.filesTouched, b.filesTouched),
    artifacts: mergeByPath(a.artifacts, b.artifacts),
    pendingActions: mergeByIdNewest(a.pendingActions, b.pendingActions),
    openQuestions: mergeByIdNewest(a.openQuestions, b.openQuestions),
    verification: mergeByIdNewest(a.verification, b.verification, 'command'),
    compactSummaries: mergeAppend(a.compactSummaries, b.compactSummaries),
    // IMPL-007: append-only event log; normalize() will dedupe-cap.
    compactEvents: mergeAppend(a.compactEvents, b.compactEvents),
    recentExchange: mergeAppend(a.recentExchange, b.recentExchange),
  };
  // Normalize trims/caps; we drop the warnings array (logged at update site).
  return normalize(merged).record;
}

function unionStrings(a, b) {
  const set = new Set();
  if (Array.isArray(a)) for (const s of a) if (typeof s === 'string') set.add(s);
  if (Array.isArray(b)) for (const s of b) if (typeof s === 'string') set.add(s);
  return [...set];
}

function chooseScalar(a, b) {
  if (b !== null && b !== undefined && b !== '') return b;
  return a ?? null;
}

function mergeByIdNewest(a, b, fallbackKey = 'text') {
  const arrA = Array.isArray(a) ? a : [];
  const arrB = Array.isArray(b) ? b : [];
  const byKey = new Map();
  const insertOrder = [];

  const accept = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    const key = entry.id || `__noid__:${entry[fallbackKey]}:${entry.ts || ''}`;
    if (!byKey.has(key)) {
      byKey.set(key, entry);
      insertOrder.push(key);
      return;
    }
    const prev = byKey.get(key);
    if (compareTs(entry.ts, prev.ts) > 0) {
      byKey.set(key, entry);
    }
  };

  for (const e of arrA) accept(e);
  for (const e of arrB) accept(e);

  return insertOrder.map(k => byKey.get(k));
}

function mergeFilesTouched(a, b) {
  const arrA = Array.isArray(a) ? a : [];
  const arrB = Array.isArray(b) ? b : [];
  const byPath = new Map();
  const insertOrder = [];

  const accept = (entry) => {
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') return;
    const prev = byPath.get(entry.path);
    if (!prev) {
      byPath.set(entry.path, { ...entry, operations: [...(entry.operations || [])] });
      insertOrder.push(entry.path);
      return;
    }
    const ops = new Set([...(prev.operations || []), ...(entry.operations || [])]);
    const lastTouchedAt = compareTs(entry.lastTouchedAt, prev.lastTouchedAt) > 0
      ? entry.lastTouchedAt
      : prev.lastTouchedAt;
    byPath.set(entry.path, { ...prev, operations: [...ops], lastTouchedAt });
  };

  for (const e of arrA) accept(e);
  for (const e of arrB) accept(e);

  return insertOrder.map(p => byPath.get(p));
}

function mergeByPath(a, b) {
  const arrA = Array.isArray(a) ? a : [];
  const arrB = Array.isArray(b) ? b : [];
  const byPath = new Map();
  const insertOrder = [];
  for (const e of [...arrA, ...arrB]) {
    if (!e || typeof e !== 'object' || typeof e.path !== 'string') continue;
    if (!byPath.has(e.path)) insertOrder.push(e.path);
    byPath.set(e.path, e);
  }
  return insertOrder.map(p => byPath.get(p));
}

function mergeAppend(a, b) {
  const arrA = Array.isArray(a) ? a : [];
  const arrB = Array.isArray(b) ? b : [];
  return [...arrA, ...arrB];
}

function compareTs(a, b) {
  const ta = typeof a === 'string' ? Date.parse(a) : NaN;
  const tb = typeof b === 'string' ? Date.parse(b) : NaN;
  if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
  if (Number.isNaN(ta)) return -1;
  if (Number.isNaN(tb)) return 1;
  return ta - tb;
}

// ---------------------------------------------------------------------------
// updateContinuity — the serialized read-merge-write API
// ---------------------------------------------------------------------------

/**
 * In-process per-key mutex. Key shape: `${root}::${conversationId}`.
 * Value: a Promise chain. New callers `.then` onto the tail and replace it.
 * Drops the chain when settled to avoid unbounded memory growth.
 */
const _chains = new Map();

/**
 * Serialized update of a continuity record.
 *
 * Pattern: read → mutator → merge → write, all inside an in-process mutex
 * keyed by `${root}::${conversationId}`. N parallel callers see no data loss.
 *
 * The mutator may return a full record OR a patch object. Whatever it returns
 * is merged with the latest-read base via `mergeContinuity()`.
 *
 * @param {string} root
 * @param {string} conversationId
 * @param {(record: object) => (object | Promise<object>)} mutator
 * @param {{ logger?: (msg: string) => void }} [opts]
 * @returns {Promise<object>} the saved record
 */
export async function updateContinuity(root, conversationId, mutator, opts = {}) {
  validateId(conversationId);
  const key = `${root}::${conversationId}`;

  const prev = _chains.get(key) || Promise.resolve();
  let releaseRef;
  const release = new Promise((r) => { releaseRef = r; });

  // Chain my work after prev, then release the lock for the next caller.
  const myTurn = prev.then(async () => {
    const base = await loadContinuity(root, conversationId, opts);
    let patch;
    try {
      patch = await mutator(base);
    } catch (err) {
      // Mutator failed — release the lock and rethrow.
      releaseRef();
      throw err;
    }
    const merged = mergeContinuity(base, patch || {});
    try {
      await saveContinuity(root, conversationId, merged);
      return merged;
    } finally {
      releaseRef();
    }
  });

  _chains.set(key, release);
  try {
    return await myTurn;
  } finally {
    // If we are the tail of the chain, drop the entry to free memory.
    if (_chains.get(key) === release) {
      _chains.delete(key);
    }
  }
}

/**
 * Internal test hook — clears the per-key mutex map. Tests may call this
 * between scenarios to start from a clean slate.
 *
 * IMPL-008: Accepts an optional `conversationId` to clear ONLY the chains
 * for that conversation (both its parent record key AND its subagent keys
 * are scrubbed in one pass). This is used by `deleteContinuity` so the
 * per-key mutex map does not leak a stale entry after the conversation's
 * files are deleted. Called without arguments, clears the entire map (the
 * pre-IMPL-008 behaviour).
 *
 * @param {string} [conversationId]
 */
export function _resetUpdateChains(conversationId) {
  if (typeof conversationId !== 'string' || conversationId.length === 0) {
    _chains.clear();
    return;
  }
  // Drop every key that mentions this conversationId. The parent record key
  // is `${root}::${conversationId}`. Subagent keys live on a separate map
  // (_subagentChains) — `_resetSubagentChains(conversationId)` handles those.
  const suffix = `::${conversationId}`;
  for (const key of [..._chains.keys()]) {
    if (key.endsWith(suffix)) _chains.delete(key);
  }
}

// ---------------------------------------------------------------------------
// recordCompactSummary (IMPL-003)
// ---------------------------------------------------------------------------

const VALID_RECORD_COMPACT_TRIGGERS = new Set(['manual', 'auto', 'provider', 'unknown']);

/**
 * Persist a compact-event summary into a conversation's continuity record.
 *
 * Best-effort but NOT silent — errors propagate so the caller (e.g., the
 * PostCompact hook) can decide whether to swallow them. The PostCompact path
 * wraps this in its own try/catch so a persist failure never blocks the
 * downstream `contextSummaryUpdated` UI emit.
 *
 * Trigger handling: missing or unrecognized triggers are normalized to
 * `'unknown'` BEFORE the store layer sees them. The schema's
 * `coerceCompactSummary` would otherwise replace any unknown value with the
 * default `'auto'`; the IMPL-003 schema update added `'unknown'` to
 * `VALID_COMPACT_TRIGGERS` so trigger fidelity is preserved end-to-end.
 *
 * The actual write goes through `updateContinuity` so:
 *   - per-record concurrent writes are serialized via the in-process mutex;
 *   - the merge layer + `coerceCompactSummary` produce a normalized entry;
 *   - `CAP_COMPACT_SUMMARIES = 8` is enforced (oldest trimmed first).
 *
 * @param {object} args
 * @param {string} args.root              Continuity root (from resolveContinuityRoot)
 * @param {string} args.conversationId
 * @param {'claude'|'pi'} args.engine
 * @param {string} args.requestId         Log-correlation only; not stored verbatim
 * @param {string} args.summary
 * @param {string} [args.trigger]         'manual' | 'auto' | 'provider' | 'unknown'
 * @param {string} [args.ts]              ISO-8601; defaults to now
 * @returns {Promise<void>}
 */
export async function recordCompactSummary(args = {}) {
  const { root, conversationId, engine, requestId, summary, trigger, ts } = args;

  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError('recordCompactSummary: root must be a non-empty string');
  }
  validateId(conversationId);
  if (engine !== 'claude' && engine !== 'pi') {
    throw new TypeError(`recordCompactSummary: engine must be 'claude' or 'pi', got ${JSON.stringify(engine)}`);
  }
  if (typeof summary !== 'string' || summary.length === 0) {
    throw new TypeError('recordCompactSummary: summary must be a non-empty string');
  }

  // Normalize trigger: missing/invalid -> 'unknown' so coerceCompactSummary
  // preserves it (schema now permits 'unknown').
  const normalizedTrigger = VALID_RECORD_COMPACT_TRIGGERS.has(trigger) ? trigger : 'unknown';
  const normalizedTs = (typeof ts === 'string' && ts.length > 0) ? ts : new Date().toISOString();

  // requestId is intentionally unreferenced after this point — it is for log
  // correlation only. Reference it once so static analyzers don't trip.
  void requestId;

  // Return ONLY the new entry as the patch. `mergeContinuity` uses
  // `mergeAppend(base.compactSummaries, patch.compactSummaries)` so returning
  // [...existing, new] here would double-count the base. The merge layer
  // handles concatenation; `coerceCompactSummary` + `CAP_COMPACT_SUMMARIES`
  // normalize and trim.
  await updateContinuity(root, conversationId, () => ({
    compactSummaries: [
      {
        trigger: normalizedTrigger,
        engine,
        summary,
        ts: normalizedTs,
      },
    ],
  }));
}

// ---------------------------------------------------------------------------
// recordCompactEvent (IMPL-007)
// ---------------------------------------------------------------------------

const VALID_RECORD_COMPACT_EVENT_PHASES = new Set(['start', 'end']);

/**
 * Persist a compaction LIFECYCLE event (no summary body) to continuity.
 *
 * Used by the Pi `compaction_start` / `compaction_end` event handlers in
 * `engine/pi-session.mjs` for phase + trigger + timestamp evidence. Successful
 * non-empty `compaction_end.result.summary` text is persisted separately
 * through `recordCompactSummary({engine: 'pi', ...})`; this helper remains for
 * lifecycle evidence only.
 *
 * Best-effort but NOT silent: the caller wraps this in try/catch so a persist
 * failure never blocks the downstream UI emission.
 *
 * @param {object} args
 * @param {string} args.root              Continuity root
 * @param {string} args.conversationId
 * @param {'claude'|'pi'} args.engine
 * @param {'start'|'end'} args.phase
 * @param {string} [args.trigger]         'manual' | 'auto' | 'provider' | 'unknown'
 * @param {string} [args.ts]              ISO-8601; defaults to now
 * @returns {Promise<void>}
 */
export async function recordCompactEvent(args = {}) {
  const { root, conversationId, engine, phase, trigger, ts } = args;

  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError('recordCompactEvent: root must be a non-empty string');
  }
  validateId(conversationId);
  if (engine !== 'claude' && engine !== 'pi') {
    throw new TypeError(`recordCompactEvent: engine must be 'claude' or 'pi', got ${JSON.stringify(engine)}`);
  }
  if (!VALID_RECORD_COMPACT_EVENT_PHASES.has(phase)) {
    throw new TypeError(`recordCompactEvent: phase must be 'start' or 'end', got ${JSON.stringify(phase)}`);
  }

  const normalizedTrigger = VALID_RECORD_COMPACT_TRIGGERS.has(trigger) ? trigger : 'unknown';
  const normalizedTs = (typeof ts === 'string' && ts.length > 0) ? ts : new Date().toISOString();

  // Return ONLY the new entry. Merge layer + coerceCompactEvent + CAP_COMPACT_EVENTS
  // handle concatenation, normalization, and oldest-trim.
  await updateContinuity(root, conversationId, () => ({
    compactEvents: [
      {
        phase,
        engine,
        trigger: normalizedTrigger,
        ts: normalizedTs,
      },
    ],
  }));
}

// ---------------------------------------------------------------------------
// recordSubagentContinuity (IMPL-007)
// ---------------------------------------------------------------------------

/**
 * In-process per-key mutex chain for subagent records. Keyed by
 * `${root}::sub::${parentConversationId}::${subagentRunId}` so it does NOT
 * collide with the parent's `${root}::${conversationId}` chain — subagent
 * writes must not block parent writes (different concurrency domains).
 */
const _subagentChains = new Map();

/**
 * Persist a bounded child continuity record for a subagent run under the
 * parent conversation's namespace at:
 *
 *     {root}/subagents/{parentConversationId}/{subagentRunId}.json
 *
 * Behaviour:
 *   - When BOTH `parentConversationId` and `subagentRunId` are valid IDs, the
 *     mutator runs against the loaded-from-disk record (empty if no file yet),
 *     merges, normalizes, and atomically writes via tmp/+rename. Returns the
 *     saved record.
 *   - When EITHER `parentConversationId` OR `subagentRunId` is missing
 *     (null/empty/undefined), returns `null` immediately — NO durable child
 *     file is written. Callers are expected to still emit UI events.
 *
 * `validateId` is called on both IDs when both are present; invalid IDs throw
 * `ContinuityIdError`.
 *
 * Concurrency is isolated from the parent record's mutex chain (separate
 * keyspace) so a long-running subagent write does not block parent updates
 * for the same conversation.
 *
 * @param {object} args
 * @param {string} args.root
 * @param {string|null|undefined} args.parentConversationId
 * @param {string|null|undefined} args.subagentRunId
 * @param {(record: object) => (object | Promise<object>)} args.mutator
 * @param {{ logger?: (msg: string) => void }} [args.opts]
 * @returns {Promise<object|null>}
 */
export async function recordSubagentContinuity(args = {}) {
  const { root, parentConversationId, subagentRunId, mutator, opts = {} } = args;

  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError('recordSubagentContinuity: root must be a non-empty string');
  }
  if (typeof mutator !== 'function') {
    throw new TypeError('recordSubagentContinuity: mutator must be a function');
  }

  // AC: missing parent identity → no durable write. UI events still emit
  // upstream (caller responsibility).
  if (
    !parentConversationId ||
    typeof parentConversationId !== 'string' ||
    !subagentRunId ||
    typeof subagentRunId !== 'string'
  ) {
    return null;
  }

  // Sanitize both IDs. Throws ContinuityIdError on path-traversal / invalid chars.
  validateId(parentConversationId);
  validateId(subagentRunId);

  const filePath = subagentFilePath(root, parentConversationId, subagentRunId);
  const key = `${root}::sub::${parentConversationId}::${subagentRunId}`;

  const prev = _subagentChains.get(key) || Promise.resolve();
  let releaseRef;
  const release = new Promise((r) => { releaseRef = r; });

  const myTurn = prev.then(async () => {
    let base;
    try {
      const raw = await readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      base = normalize(parsed).record;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        base = emptyRecord(parentConversationId);
      } else {
        (opts.logger || (() => {}))(
          `[continuity-store] recordSubagentContinuity load fallback for ${parentConversationId}/${subagentRunId}: ${err.message}`,
        );
        base = emptyRecord(parentConversationId);
      }
    }

    let patch;
    try {
      patch = await mutator(base);
    } catch (err) {
      releaseRef();
      throw err;
    }

    const merged = mergeContinuity(base, patch || {});
    // Force IDs on the persisted shape so the child record always carries
    // its own identity even if the patch returned a partial object.
    merged.conversationId = parentConversationId;
    merged.subagentRunId = subagentRunId;
    merged.updatedAt = new Date().toISOString();

    try {
      // Atomic write via tmp + rename, mirroring saveContinuity().
      await ensureDir(dirname(filePath));
      const tmpDir = join(root, 'tmp');
      await ensureDir(tmpDir);

      const suffix = randomBytes(8).toString('hex');
      const tmpPath = join(tmpDir, `sub-${parentConversationId}-${subagentRunId}.${suffix}.json`);

      let renamed = false;
      try {
        await writeFile(tmpPath, JSON.stringify(merged), 'utf8');
        await rename(tmpPath, filePath);
        renamed = true;
      } finally {
        if (!renamed) {
          try { await unlink(tmpPath); } catch { /* best effort */ }
        }
      }
      return merged;
    } finally {
      releaseRef();
    }
  });

  _subagentChains.set(key, release);
  try {
    return await myTurn;
  } finally {
    if (_subagentChains.get(key) === release) {
      _subagentChains.delete(key);
    }
  }
}

/**
 * Internal test hook — clears the subagent per-key mutex map. Tests may call
 * this between scenarios to start from a clean slate.
 *
 * IMPL-008: Accepts an optional `parentConversationId` to clear ONLY the
 * subagent chains for that parent conversation. Called without arguments,
 * clears the entire map (the pre-IMPL-008 behaviour).
 *
 * @param {string} [parentConversationId]
 */
export function _resetSubagentChains(parentConversationId) {
  if (typeof parentConversationId !== 'string' || parentConversationId.length === 0) {
    _subagentChains.clear();
    return;
  }
  // Subagent key shape: `${root}::sub::${parentConversationId}::${subagentRunId}`.
  const needle = `::sub::${parentConversationId}::`;
  for (const key of [..._subagentChains.keys()]) {
    if (key.includes(needle)) _subagentChains.delete(key);
  }
}

// ===========================================================================
// IMPL-008: deleteContinuity, pruneCompactEvents, pruneSubagents
// ===========================================================================

/**
 * Remove all structured continuity artifacts for a conversation.
 *
 * Deletes (best-effort):
 *  - The parent record file: `{root}/conversations/{conversationId}.json`
 *  - The entire subagent-records directory: `{root}/subagents/{conversationId}/`
 *    (recursively — IMPL-007 stores child records here)
 *  - Any `*.tmp`-style artifacts for the conversation in `{root}/tmp/`
 *    (i.e., files named `{conversationId}.<hex>.json` or
 *    `sub-{conversationId}-<runId>.<hex>.json`, which `saveContinuity`
 *    /`recordSubagentContinuity` create as rename-into-place staging files —
 *    a sweep just in case one was left behind by a crash mid-rename).
 *
 * Also calls `_resetUpdateChains(conversationId)` + `_resetSubagentChains(
 * conversationId)` so the per-key mutex maps do not leak stale entries
 * (IMPL-001/IMPL-007 introduced these maps; cleaning them up here keeps
 * memory bounded across many delete cycles).
 *
 * Best-effort: per-file failures are logged and recorded on `errors[]`,
 * the function never throws (unless the `conversationId` is structurally
 * invalid — `validateId` rejects path-traversal etc. synchronously, which
 * is a programming error, not a cleanup failure).
 *
 * @param {string} root            Resolved continuity root
 * @param {string} conversationId  Validated id
 * @param {{ logger?: (msg: string) => void }} [opts]
 * @returns {Promise<{ parentDeleted: boolean, subagentsDeleted: number, tmpDeleted: number, errors: Array<{ path: string, error: string }> }>}
 */
export async function deleteContinuity(root, conversationId, opts = {}) {
  const logger = typeof opts?.logger === 'function' ? opts.logger : () => {};
  const result = { parentDeleted: false, subagentsDeleted: 0, tmpDeleted: 0, errors: [] };

  if (typeof root !== 'string' || root.length === 0) {
    throw new TypeError('deleteContinuity: root must be a non-empty string');
  }

  // validateId throws ContinuityIdError synchronously on path-traversal /
  // invalid characters. That's a programming bug at the caller — we WANT it
  // to surface, not be swallowed. The function below is best-effort for fs
  // errors only, NOT for "you handed me a bad id".
  validateId(conversationId);

  // ---- 1. Delete the parent record file -----------------------------------
  let parentPath;
  try {
    parentPath = conversationFilePath(root, conversationId);
  } catch (err) {
    // conversationFilePath calls validateId + assertChildOf; either failing
    // here is bad input, not a runtime error. Surface to errors[].
    result.errors.push({ path: '<parent>', error: err?.message || String(err) });
    return result;
  }
  try {
    await unlink(parentPath);
    result.parentDeleted = true;
    logger(`deleted parent record ${parentPath}`);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      // Not an error: nothing to delete.
      result.parentDeleted = false;
    } else {
      result.errors.push({ path: parentPath, error: err?.message || String(err) });
      logger(`parent record unlink failed: ${err?.message}`);
    }
  }

  // ---- 2. Delete the subagent-records directory --------------------------
  // The directory is `{root}/subagents/{conversationId}/`. We have to count
  // entries BEFORE removal so the caller can see how many child records
  // existed (useful for log correlation).
  let subagentsDir;
  try {
    // Re-use subagentFilePath's path-resolution invariants by computing the
    // parent dir explicitly. We don't call subagentFilePath() because that
    // requires a runId; we want the conversation-scoped parent.
    subagentsDir = join(root, 'subagents', conversationId);
    // Defensive: assertChildOf style — make sure this is under root.
    const r = pathResolve(root);
    const c = pathResolve(subagentsDir);
    if (!(c === r || c.startsWith(r + sep))) {
      result.errors.push({
        path: subagentsDir,
        error: `Resolved path escapes the continuity root: ${c} not under ${r}`,
      });
      subagentsDir = null;
    }
  } catch (err) {
    result.errors.push({ path: '<subagents-dir>', error: err?.message || String(err) });
    subagentsDir = null;
  }

  if (subagentsDir) {
    try {
      if (existsSync(subagentsDir)) {
        // Count entries first so we can report subagentsDeleted accurately.
        let count = 0;
        try {
          const entries = await readdir(subagentsDir);
          count = entries.length;
        } catch (err) {
          // Could not list — don't bail; still attempt the rm.
          logger(`subagent readdir failed (proceeding with rm): ${err?.message}`);
        }
        await rm(subagentsDir, { recursive: true, force: true });
        result.subagentsDeleted = count;
        logger(`deleted ${count} subagent record(s) under ${subagentsDir}`);
      }
    } catch (err) {
      result.errors.push({ path: subagentsDir, error: err?.message || String(err) });
      logger(`subagent dir rm failed: ${err?.message}`);
    }
  }

  // ---- 3. Sweep any *.tmp staging artifacts ------------------------------
  // Both saveContinuity (line ~264) and recordSubagentContinuity (line ~753)
  // write to `{root}/tmp/` then atomically rename into place. A crash mid-
  // rename can leave a stale tmp file behind. We sweep two name patterns:
  //   - `{conversationId}.<hex>.json`           (parent record staging)
  //   - `sub-{conversationId}-<runId>.<hex>.json` (subagent staging)
  // Anything matching gets unlinked. Best-effort — readdir/unlink failures
  // are logged, not thrown.
  try {
    const tmpDir = join(root, 'tmp');
    if (existsSync(tmpDir)) {
      let entries = [];
      try {
        entries = await readdir(tmpDir);
      } catch (err) {
        logger(`tmp readdir failed: ${err?.message}`);
      }
      const parentPrefix = `${conversationId}.`;
      const subPrefix = `sub-${conversationId}-`;
      for (const name of entries) {
        if (typeof name !== 'string') continue;
        if (!(name.startsWith(parentPrefix) || name.startsWith(subPrefix))) continue;
        const p = join(tmpDir, name);
        try {
          await unlink(p);
          result.tmpDeleted += 1;
          logger(`deleted tmp artifact ${p}`);
        } catch (err) {
          if (err && err.code === 'ENOENT') continue;
          result.errors.push({ path: p, error: err?.message || String(err) });
          logger(`tmp unlink failed for ${p}: ${err?.message}`);
        }
      }
    }
  } catch (err) {
    // Unknown failure walking the tmp dir — log and move on.
    logger(`tmp sweep failed (non-fatal): ${err?.message}`);
  }

  // ---- 4. Drop per-key mutex chain entries -------------------------------
  // Best-effort; the reset functions never throw. This is fire-and-forget
  // memory hygiene so the maps don't accumulate stale entries.
  try {
    _resetUpdateChains(conversationId);
  } catch (err) {
    logger(`_resetUpdateChains failed: ${err?.message}`);
  }
  try {
    _resetSubagentChains(conversationId);
  } catch (err) {
    logger(`_resetSubagentChains failed: ${err?.message}`);
  }

  return result;
}

/**
 * Trim a conversation's `compactEvents[]` to fit BOTH a max-count cap and a
 * max-bytes cap. Oldest entries (lowest array index) are trimmed first. Both
 * caps must hold simultaneously — the loop trims until count ≤ maxCount AND
 * `Buffer.byteLength(JSON.stringify(compactEvents))` ≤ maxBytes.
 *
 * Implementation note: writes through `updateContinuity` so the per-record
 * mutex serializes the read-modify-write against any concurrent writer
 * (e.g., a Pi compaction event still firing). The mutator returns a FULL
 * `compactEvents` array (not a patch-append) because we need to REPLACE the
 * array, not append. `mergeContinuity`'s `mergeAppend` would otherwise undo
 * the trim. To achieve replacement, the mutator returns
 * `{compactEvents: trimmedArray}` AND the caller MUST handle the merge
 * shape carefully: we trick `mergeContinuity` by first emptying the base
 * inside the mutator (mutating the base record handed by `updateContinuity`)
 * then returning the trimmed patch — the merged result is exactly the
 * trimmed array. This is a documented pattern; see comment inline below.
 *
 * Best-effort: load/save failures are caught and logged via `opts.logger`;
 * the function returns normally even on failure.
 *
 * @param {object} args
 * @param {string} args.root
 * @param {string} args.conversationId
 * @param {number} [args.maxCount=DEFAULT_COMPACT_EVENTS_MAX_COUNT]
 * @param {number} [args.maxBytes=DEFAULT_COMPACT_EVENTS_MAX_BYTES]
 * @param {{ logger?: (msg: string) => void }} [args.opts]
 * @returns {Promise<{ trimmed: number, remaining: number, sizeBytes: number }>}
 */
export async function pruneCompactEvents(args = {}) {
  const {
    root,
    conversationId,
    maxCount = DEFAULT_COMPACT_EVENTS_MAX_COUNT,
    maxBytes = DEFAULT_COMPACT_EVENTS_MAX_BYTES,
    opts = {},
  } = args;
  const logger = typeof opts?.logger === 'function' ? opts.logger : () => {};
  const result = { trimmed: 0, remaining: 0, sizeBytes: 0 };

  if (typeof root !== 'string' || root.length === 0) {
    logger('pruneCompactEvents: invalid root (skipped)');
    return result;
  }
  if (typeof conversationId !== 'string' || conversationId.length === 0) {
    logger('pruneCompactEvents: invalid conversationId (skipped)');
    return result;
  }
  // Validate id; on invalid, log and return (best-effort contract).
  try {
    validateId(conversationId);
  } catch (err) {
    logger(`pruneCompactEvents: invalid id (${err?.message}); skipping`);
    return result;
  }

  try {
    await updateContinuity(root, conversationId, (base) => {
      const events = Array.isArray(base.compactEvents) ? base.compactEvents.slice() : [];
      const startLen = events.length;

      // Trim until BOTH caps hold (or array is empty).
      while (events.length > 0) {
        const overCount = events.length > maxCount;
        const overBytes =
          Buffer.byteLength(JSON.stringify(events), 'utf8') > maxBytes;
        if (!overCount && !overBytes) break;
        events.shift(); // oldest-first
      }

      const trimmed = startLen - events.length;
      result.trimmed = trimmed;
      result.remaining = events.length;
      result.sizeBytes = Buffer.byteLength(JSON.stringify(events), 'utf8');

      // CRITICAL: replace base.compactEvents with the trimmed array so
      // `mergeContinuity`'s `mergeAppend(base.compactEvents, patch.compactEvents)`
      // does NOT re-add the trimmed entries. The patch passes [] to keep
      // mergeAppend a no-op for this field; the base mutation is the
      // authoritative trim.
      base.compactEvents = events;
      return { compactEvents: [] };
    });
  } catch (err) {
    logger(`pruneCompactEvents: updateContinuity failed: ${err?.message}`);
  }
  return result;
}

/**
 * Trim a parent conversation's subagent-records directory to fit BOTH a
 * max-children cap and a max-total-bytes cap. Oldest child files (by mtime,
 * ascending) are deleted first. Both caps must hold simultaneously.
 *
 * Best-effort:
 *   - Returns immediately when the directory does not exist.
 *   - Per-file stat/unlink failures are logged and recorded on `errors[]`;
 *     the loop continues.
 *   - The function never throws (except on a structurally invalid id —
 *     same contract as `deleteContinuity`).
 *
 * @param {object} args
 * @param {string} args.root
 * @param {string} args.parentConversationId
 * @param {number} [args.maxChildren=DEFAULT_SUBAGENT_MAX_CHILDREN]
 * @param {number} [args.maxBytes=DEFAULT_SUBAGENT_MAX_BYTES]
 * @param {{ logger?: (msg: string) => void }} [args.opts]
 * @returns {Promise<{ deleted: number, remaining: number, totalBytes: number, errors: Array<{ path: string, error: string }> }>}
 */
export async function pruneSubagents(args = {}) {
  const {
    root,
    parentConversationId,
    maxChildren = DEFAULT_SUBAGENT_MAX_CHILDREN,
    maxBytes = DEFAULT_SUBAGENT_MAX_BYTES,
    opts = {},
  } = args;
  const logger = typeof opts?.logger === 'function' ? opts.logger : () => {};
  const result = { deleted: 0, remaining: 0, totalBytes: 0, errors: [] };

  if (typeof root !== 'string' || root.length === 0) {
    logger('pruneSubagents: invalid root (skipped)');
    return result;
  }
  if (typeof parentConversationId !== 'string' || parentConversationId.length === 0) {
    logger('pruneSubagents: invalid parentConversationId (skipped)');
    return result;
  }
  try {
    validateId(parentConversationId);
  } catch (err) {
    logger(`pruneSubagents: invalid parent id (${err?.message}); skipping`);
    return result;
  }

  const dir = join(root, 'subagents', parentConversationId);
  // assertChildOf-style guard.
  {
    const r = pathResolve(root);
    const c = pathResolve(dir);
    if (!(c === r || c.startsWith(r + sep))) {
      logger(`pruneSubagents: resolved dir escapes root (skipped): ${c}`);
      return result;
    }
  }
  if (!existsSync(dir)) {
    return result;
  }

  // Collect file stats. Skip non-files and unreadable entries.
  let entries;
  try {
    entries = await readdir(dir);
  } catch (err) {
    logger(`pruneSubagents: readdir failed: ${err?.message}`);
    return result;
  }

  const files = [];
  for (const name of entries) {
    if (typeof name !== 'string') continue;
    const p = join(dir, name);
    try {
      const st = await stat(p);
      if (!st.isFile()) continue;
      files.push({ path: p, mtimeMs: st.mtimeMs ?? 0, size: st.size ?? 0 });
    } catch (err) {
      // Stat failure on one file — log + record, don't bail.
      result.errors.push({ path: p, error: err?.message || String(err) });
      logger(`pruneSubagents: stat failed for ${p}: ${err?.message}`);
    }
  }

  // Sort ascending by mtime so oldest is at index 0.
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);

  let totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);

  // Delete oldest until BOTH caps hold (or list empties).
  while (files.length > 0) {
    const overCount = files.length > maxChildren;
    const overBytes = totalBytes > maxBytes;
    if (!overCount && !overBytes) break;
    const victim = files.shift();
    try {
      await unlink(victim.path);
      totalBytes -= victim.size || 0;
      result.deleted += 1;
      logger(`pruneSubagents: deleted oldest ${victim.path}`);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        // Already gone — don't count it but don't error either.
        totalBytes -= victim.size || 0;
        continue;
      }
      result.errors.push({ path: victim.path, error: err?.message || String(err) });
      logger(`pruneSubagents: unlink failed for ${victim.path}: ${err?.message}`);
      // Break to avoid infinite loop if every unlink fails.
      break;
    }
  }

  result.remaining = files.length;
  result.totalBytes = totalBytes;
  return result;
}
