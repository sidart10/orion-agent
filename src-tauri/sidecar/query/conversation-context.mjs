/**
 * Conversation Context Accumulator
 *
 * Maintains a rolling summary of conversation turns for resilient session recovery.
 * When a stale session forces a fresh runtime session, this context is injected
 * into the system prompt so the model retains the conversation history.
 *
 * Storage: In-memory Map (primary) + debounced JSON files on disk (backup).
 * Lifecycle: populated by `recordPiCompletedTurn` (engine/pi-query-lifecycle.mjs)
 * and `persistConversationSeed` (sessions/pi-lineage-bridge.mjs).
 *
 * Disk persistence: Context is written to `{contextDir}/{conversationId}.json` via
 * debounced writes (default 2s). On sidecar restart, context is lazy-loaded from disk
 * when first accessed. Legacy persistence remains best-effort; a present strict
 * Pi/lineage target that cannot be safely loaded records retryable blocked state
 * so mutations fail closed until the target is repaired.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';

import * as _continuityStoreReal from '../continuity/store.mjs';
import { extractFromTranscript } from '../continuity/extractors.mjs';

const require = createRequire(import.meta.url);

function syncRequirePiSessionManager() {
  return require('../engine/pi-session-manager.mjs');
}
import { formatContinuityPrompt, isEmptyContinuity } from '../continuity/formatter.mjs';

// Map<conversationId, ConversationContext>
const contextMap = new Map();

const MAX_TURNS = 20;            // Keep last 20 turns (40 messages)
const MAX_CONTENT_LENGTH = 2000; // Truncate long messages (Phase 2C: increased from 500)
const MAX_TOOL_RESULTS = 1000;   // Truncate tool results (Phase 2C: increased from 200)
const MAX_SUMMARY_CHARS = 8000;  // Cap total summary size (Phase 2C: prevents oversized prompts)
const MAX_TOOLS_PER_TURN = 100;
const MAX_TOOL_NAME_LENGTH = 256;
const MAX_FILES_TOUCHED_PER_TURN = 100;
const MAX_CONTEXT_FILE_BYTES = 1024 * 1024;
const MAX_REQUEST_ID_BYTES = 256;
const PI_MIRROR_SCHEMA_VERSION = 1;
const PI_MIRROR_OWNER = 'pi';
const PI_TRANSITION_SCHEMA_VERSION = 1;
const PI_LINEAGE_TRANSITION_SCHEMA_VERSION = 2;
const PI_PROJECT_SWITCH_TRANSITION_INPUT_SCHEMA = 'orion.pi-project-switch.canonical-transition-input';
const PI_PROJECT_SWITCH_TRANSITION_RECEIPT_SCHEMA = 'orion.pi-project-switch.canonical-transition-receipt';
const PI_PROJECT_SWITCH_TRANSITION_VERSION = 1;
const PI_PROJECT_SWITCH_OPERATION_KEY_SCHEMA = 'orion.pi-project-switch.operation-key';
const PI_TRANSITION_FROM_OWNER = 'pi';
const PI_TRANSITION_FROM_LINEAGE_OWNER = 'lineage';
const LINEAGE_RECEIPT_SCHEMA = 'orion.pi-lineage.seed-receipt';
const LINEAGE_RECEIPT_VERSION = 2;
const TRUNCATION_SUFFIX = '... [truncated]';
const SAFE_DURABLE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_HEX = /^[a-f0-9]{64}$/;
const MAX_LINEAGE_SEED_TURNS = MAX_TURNS * 2;

const STALE_FILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_LINEAGE_STALE_TEMP_CANDIDATES = 32;
const MAX_SNAPSHOT_STALE_TEMP_CANDIDATES = 32;

// --- Persistence configuration (injectable for testing) ---

let _contextDir = null;
let _fs = { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, readdirSync, statSync, lstatSync };
const SNAPSHOT_FS_DEFAULTS = {
  closeSync,
  fstatSync,
  fsyncSync,
  unlinkSync,
  writeFileSync,
};
let _snapshotFs = { ...SNAPSHOT_FS_DEFAULTS };
let _strictDeleteFsync = fsyncDirectory;
let _debounceMs = 2000;

// --- Structured continuity mirror configuration (IMPL-002) ---
// When _continuityRoot is null, mirroring is disabled (legacy-only behavior).
// _continuityStore is injectable so tests can substitute a spy/mock.
let _continuityRoot = null;
let _continuityStore = _continuityStoreReal;

// Track dirty state and debounce timers per conversationId
const _dirtySet = new Set();
const _debounceTimers = new Map();
const _dirtyVersions = new Map();
const _canonicalPublishers = new Map();
const _recoverableSnapshotLinks = new Map();
// A present safe-id target that fails descriptor or schema validation must not
// be mistaken for absence. Read-only callers may degrade to null/false, while
// every mutation remains blocked until a later strict retry observes a repaired
// target (or verified absence).
const _blockedLoads = new Map();
// The immutable Task 4A seed remains outside the rolling context. During
// compatibility adoption this map remembers the immutable seed plus how many
// leading rolling turns still equal its retained suffix until the next strict
// mutation persists the count explicitly in piTransition/piMirror.
const _lineageProofs = new Map();
// Exact first on-disk state observed by an unflushed Pi commit. Canonical
// publication compares the same parent, path identity/state, and raw bytes
// immediately before rename. A post-rename failure replaces this with an
// adoptable proof for the bytes that are now at the final path.
const _piDirtyBases = new Map();

/**
 * Configure disk persistence.
 * Called by handler.mjs on startup, or by tests with a mock filesystem.
 *
 * @param {{
 *   contextDir?: string,
 *   fs?: object,
 *   snapshotFs?: Partial<typeof SNAPSHOT_FS_DEFAULTS>,
 *   strictDeleteFsync?: (path: string) => void,
 *   debounceMs?: number,
 *   continuityRoot?: string|null,
 *   continuityStore?: { updateContinuity: Function },
 * }} opts
 */
export function _configure(opts) {
  if (opts.contextDir !== undefined) _contextDir = opts.contextDir;
  if (opts.fs !== undefined) _fs = opts.fs;
  if (opts.snapshotFs !== undefined) {
    _snapshotFs = { ...SNAPSHOT_FS_DEFAULTS, ...opts.snapshotFs };
  }
  if (opts.strictDeleteFsync !== undefined) {
    _strictDeleteFsync = opts.strictDeleteFsync;
  }
  if (opts.debounceMs !== undefined) _debounceMs = opts.debounceMs;
  if (opts.continuityRoot !== undefined) _continuityRoot = opts.continuityRoot;
  if (opts.continuityStore !== undefined) _continuityStore = opts.continuityStore;
}

/**
 * Reset all internal state. Used by tests to get a clean slate.
 */
export function _reset() {
  contextMap.clear();
  _dirtySet.clear();
  _dirtyVersions.clear();
  _piDirtyBases.clear();
  _canonicalPublishers.clear();
  _recoverableSnapshotLinks.clear();
  _blockedLoads.clear();
  _lineageProofs.clear();
  for (const timer of _debounceTimers.values()) {
    clearTimeout(timer);
  }
  _debounceTimers.clear();
  _contextDir = null;
  _fs = { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync, readdirSync, statSync, lstatSync };
  _snapshotFs = { ...SNAPSHOT_FS_DEFAULTS };
  _strictDeleteFsync = fsyncDirectory;
  _debounceMs = 2000;
  _continuityRoot = null;
  _continuityStore = _continuityStoreReal;
}

// --- Disk I/O helpers ---

/**
 * Get the disk path for a conversationId.
 * Returns null if persistence is not configured.
 */
function getDiskPath(conversationId) {
  if (!_contextDir) return null;
  return join(_contextDir, `${conversationId}.json`);
}

/**
 * Try to load context from disk for a given conversationId. Read-only callers
 * receive null on failure; a present safe-id target also records distinguished
 * blocked state that mutation paths must honor until a strict retry succeeds.
 */
function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value || {}, key);
}

function rememberBlockedLoad(conversationId, cause) {
  const error = new Error(
    `PI_CONTEXT_LOAD_BLOCKED: strict context load blocked for ${conversationId}`,
    { cause },
  );
  error.code = 'PI_CONTEXT_LOAD_BLOCKED';
  _blockedLoads.set(conversationId, error);
  console.warn(
    `[conversation-context] Failed to load strict context for ${conversationId}: ${cause?.message ?? cause}`,
  );
}

function throwIfLoadBlocked(conversationId) {
  const blocked = _blockedLoads.get(conversationId);
  if (blocked) throw blocked;
}

function validateStrictLoadContext(data, conversationId = null) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.turns)) {
    throw new Error('INVALID_PI_CONTEXT: malformed conversation context');
  }
  if (hasOwn(data, 'piMirror') || hasOwn(data, 'piTransition')) {
    assertCanonicalContext(data, { allowEmpty: true });
    return data;
  }
  if (hasOwn(data, 'lineageReceipt')) {
    try {
      assertLineageSeedContext(data);
      return data;
    } catch {
      // Older strict lineage seeds may already be canonical legacy contexts
      // with timestamps/tool evidence. They remain valid only if the complete
      // canonical schema accepts them.
      try {
        assertCanonicalContext(data, { allowEmpty: true });
        return data;
      } catch (canonicalError) {
        const proof = conversationId ? _lineageProofs.get(conversationId) : null;
        if (!proof) throw canonicalError;
        validateMutableLineageContext(
          data,
          proof.originalTurns,
          proof.lineageReceipt,
          conversationId,
        );
        return data;
      }
    }
  }
  return data;
}

function loadFromDisk(conversationId) {
  const diskPath = getDiskPath(conversationId);
  if (!diskPath) return null;

  _blockedLoads.delete(conversationId);

  if (SAFE_DURABLE_ID.test(conversationId)) {
    let realTarget;
    try {
      realTarget = lstatOrNull(diskPath);
    } catch (error) {
      rememberBlockedLoad(conversationId, error);
      return null;
    }
    if (realTarget) {
      try {
        const record = readStrictContextRecordSync({
          finalPath: diskPath,
          contextDir: _contextDir,
          requirePiMirror: false,
          allowEmpty: true,
          validateCanonical: false,
        });
        const context = validateStrictLoadContext(record.context, conversationId);
        if (
          hasOwn(context, 'piMirror') ||
          hasOwn(context, 'piTransition') ||
          hasOwn(context, 'lineageReceipt')
        ) {
          _piDirtyBases.set(conversationId, {
            ...publicationProofFromRecord(record),
            verifyOnNextMutation: true,
          });
        }
        return context;
      } catch (error) {
        rememberBlockedLoad(conversationId, error);
        return null;
      }
    }
  }

  try {
    // Durable Pi ownership (active mirror or transition marker) is never
    // loaded through the permissive legacy reader. For a real on-disk safe-id
    // target, descriptor-read without following links first; marker/mirror
    // bytes then receive the full strict schema validation before entering
    // memory. Mock-only legacy persistence still falls back below when no real
    // target exists.
    const filePath = diskPath;
    if (!_fs.existsSync(filePath)) return null;
    const raw = _fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.turns)) {
      return data;
    }
    return null;
  } catch (err) {
    // Corrupt JSON, permission errors, etc. — silently fall back
    console.warn(`[conversation-context] Failed to load from disk for ${conversationId}: ${err.message}`);
    return null;
  }
}

/**
 * Write a legacy-only context to disk. Canonical Pi contexts must use the
 * strict atomic publisher below.
 */
function writeToDisk(conversationId) {
  const diskPath = getDiskPath(conversationId);
  if (!diskPath) return;

  const ctx = contextMap.get(conversationId);
  if (!ctx) return false;
  throwIfLoadBlocked(conversationId);
  if (
    hasOwn(ctx, 'piMirror') ||
    hasOwn(ctx, 'piTransition') ||
    hasOwn(ctx, 'lineageReceipt')
  ) {
    throw new Error('UNSAFE_PI_CONTEXT: strict owned context requires atomic publication');
  }

  try {
    // Ensure directory exists
    try {
      _fs.mkdirSync(_contextDir, { recursive: true });
    } catch (_) {
      // Directory may already exist
    }
    _fs.writeFileSync(diskPath, JSON.stringify(ctx));
    return true;
  } catch (err) {
    console.warn(`[conversation-context] Failed to write to disk for ${conversationId}: ${err.message}`);
    return false;
  }
}

/**
 * Delete the disk file for a conversationId. Best-effort.
 */
function deleteFromDisk(conversationId) {
  const diskPath = getDiskPath(conversationId);
  if (!diskPath) return;

  throwIfLoadBlocked(conversationId);
  try {
    _fs.unlinkSync(diskPath);
  } catch (err) {
    // ENOENT is fine (file doesn't exist), other errors are logged
    if (err.code !== 'ENOENT') {
      console.warn(`[conversation-context] Failed to delete disk file for ${conversationId}: ${err.message}`);
    }
  }
}

function deleteStrictOwnedContext(
  conversationId,
  context,
  { allowStaleTimestampDrift = false } = {},
) {
  const finalPath = getDiskPath(conversationId);
  if (!finalPath) return;
  const contextDir = _contextDir;
  const dirtyBase = _piDirtyBases.get(conversationId);
  let expectedIdentity;
  let expectedParentIdentity;
  if (dirtyBase) {
    if (allowStaleTimestampDrift && dirtyBase.existed) {
      const record = readStrictContextRecordSync({
        finalPath,
        contextDir,
        requirePiMirror: false,
        allowEmpty: true,
        validateCanonical: false,
      });
      validateStrictLoadContext(record.context, conversationId);
      if (
        !sameFileIdentity(record.identity, dirtyBase.identity) ||
        !sameFileIdentity(record.parentIdentity, dirtyBase.parentIdentity) ||
        !record.bytes.equals(dirtyBase.bytes) ||
        !sameJsonValue(record.context, context) ||
        Date.now() - record.identity.mtimeMs <= STALE_FILE_MAX_AGE_MS
      ) {
        throw new Error('PI_CONTEXT_RACE: stale context changed before cleanup');
      }
      expectedIdentity = record.identity;
      expectedParentIdentity = record.parentIdentity;
    } else {
      assertPublicationPreimage({
        conversationId,
        contextDir,
        finalPath,
        dirtyBase,
      });
      if (!dirtyBase.existed) return;
      expectedIdentity = dirtyBase.identity;
      expectedParentIdentity = dirtyBase.parentIdentity;
    }
  } else {
    const record = readStrictContextRecordSync({
      finalPath,
      contextDir,
      requirePiMirror: false,
      allowEmpty: true,
      allowMissing: true,
      validateCanonical: false,
    });
    if (!record) return;
    validateStrictLoadContext(record.context, conversationId);
    if (!sameJsonValue(record.context, context)) {
      throw new Error('PI_CONTEXT_RACE: context target changed before clear');
    }
    if (
      allowStaleTimestampDrift &&
      Date.now() - record.identity.mtimeMs <= STALE_FILE_MAX_AGE_MS
    ) {
      throw new Error('PI_CONTEXT_RACE: context is no longer stale');
    }
    expectedIdentity = record.identity;
    expectedParentIdentity = record.parentIdentity;
  }
  const immediatelyBeforeUnlink = lstatSync(finalPath);
  assertStrictRegularFile(immediatelyBeforeUnlink, 'context target');
  if (!sameFileState(immediatelyBeforeUnlink, expectedIdentity)) {
    throw new Error('PI_CONTEXT_RACE: context target changed immediately before clear');
  }
  unlinkSync(finalPath);
  try {
    _strictDeleteFsync(contextDir);
    return null;
  } catch (error) {
    const parentAfter = assertStrictContextDirectory(contextDir);
    if (
      !sameFileIdentity(parentAfter, expectedParentIdentity) ||
      lstatOrNull(finalPath) !== null
    ) {
      throw new Error('PI_CONTEXT_RACE: context deletion state is unknown', {
        cause: error,
      });
    }
    // Unlink converged in this process, even though directory durability is
    // uncertain. Let clearContext discard stale memory/proofs before surfacing
    // the durability error so a retry observes verified absence.
    return error;
  }
}

/**
 * Schedule a debounced disk write for a conversationId.
 * Resets the timer if a write is already pending.
 */
function scheduleDiskWrite(conversationId) {
  if (!_contextDir) return;
  throwIfLoadBlocked(conversationId);

  _dirtySet.add(conversationId);
  _dirtyVersions.set(conversationId, (_dirtyVersions.get(conversationId) || 0) + 1);

  // Cancel existing timer
  if (_debounceTimers.has(conversationId)) {
    clearTimeout(_debounceTimers.get(conversationId));
  }

  const timer = setTimeout(() => {
    _debounceTimers.delete(conversationId);
    if (_dirtySet.has(conversationId)) {
      try {
        const pending = persistDirtyConversation(conversationId);
        if (pending && typeof pending.then === 'function') {
          pending.catch((error) => {
            console.warn(
              `[conversation-context] Failed to publish canonical context for ${conversationId}: ${error.message}`,
            );
          });
        }
      } catch (error) {
        console.warn(
          `[conversation-context] Failed to publish canonical context for ${conversationId}: ${error.message}`,
        );
      }
    }
  }, _debounceMs);

  _debounceTimers.set(conversationId, timer);
}

function prepareLegacyMutationCandidate(conversationId, context, nextRole = null) {
  const strictOwnership =
    hasOwn(context, 'piMirror') ||
    hasOwn(context, 'piTransition') ||
    hasOwn(context, 'lineageReceipt');
  if (!strictOwnership) {
    return { candidate: context, strict: false };
  }
  const candidate = JSON.parse(JSON.stringify(context));
  let retainedLineageTurnCount = null;
  if (hasOwn(candidate, 'lineageReceipt')) {
    retainedLineageTurnCount = retainedLineageCountForMutation(
      conversationId,
      context,
    );
  }
  if (hasOwn(candidate, 'piMirror')) {
    const mirror = candidate.piMirror;
    delete candidate.piMirror;
    candidate.piTransition = hasOwn(candidate, 'lineageReceipt')
      ? {
          schemaVersion: PI_LINEAGE_TRANSITION_SCHEMA_VERSION,
          fromOwner: PI_TRANSITION_FROM_OWNER,
          baseTurnCount: candidate.turns.length,
          committedRequests: mirror.committedRequests,
          retainedLineageTurnCount,
        }
      : {
          schemaVersion: PI_TRANSITION_SCHEMA_VERSION,
          fromOwner: PI_TRANSITION_FROM_OWNER,
        };
  } else if (!hasOwn(candidate, 'piTransition')) {
    candidate.piTransition = {
      schemaVersion: PI_LINEAGE_TRANSITION_SCHEMA_VERSION,
      fromOwner: PI_TRANSITION_FROM_LINEAGE_OWNER,
      baseTurnCount: retainedLineageTurnCount,
      committedRequests: [],
      retainedLineageTurnCount,
    };
  } else if (
    hasOwn(candidate, 'lineageReceipt') &&
    candidate.piTransition?.schemaVersion === PI_LINEAGE_TRANSITION_SCHEMA_VERSION &&
    !hasOwn(candidate.piTransition, 'retainedLineageTurnCount')
  ) {
    candidate.piTransition.retainedLineageTurnCount = retainedLineageTurnCount;
  }
  if (nextRole) {
    const transitionBaseTurnCount =
      hasOwn(candidate, 'piTransition') &&
        candidate.piTransition?.schemaVersion === PI_LINEAGE_TRANSITION_SCHEMA_VERSION
        ? candidate.piTransition.baseTurnCount
        : 0;
    const expectedRole =
      (candidate.turns.length - transitionBaseTurnCount) % 2 === 0
        ? 'user'
        : 'assistant';
    if (nextRole !== expectedRole) {
      throw new Error(
        `INVALID_PI_CONTEXT: expected ${expectedRole} before ${nextRole}`,
      );
    }
  }
  // Capture or retain the exact pre-mutation disk proof. Never let a dirty
  // flag authorize adopting whatever valid file happens to be at the path.
  assertCanonicalContext(candidate, { allowEmpty: true });
  capturePiDirtyBase(conversationId, context);
  return { candidate, strict: true };
}

function commitLegacyMutationCandidate(conversationId, candidate, strict) {
  if (strict) {
    assertCanonicalContext(candidate, { allowEmpty: true });
    contextMap.set(conversationId, candidate);
    consumeRetainedMutationProof(conversationId);
  }
  scheduleDiskWrite(conversationId);
}

/**
 * Best-effort mirror of the legacy in-memory transcript into the structured
 * continuity store (IMPL-002).
 *
 * - No-op when `_continuityRoot` is null (mirroring not configured).
 * - Runs `extractFromTranscript()` over the current turns and merges via
 *   `_continuityStore.updateContinuity(...)`. The store's mutex chain handles
 *   concurrent writers safely.
 * - Fire-and-forget: callers do NOT await. Any error — invalid root, disk I/O,
 *   schema failure, mutator throw — is caught and logged via console.warn so a
 *   broken continuity surface NEVER breaks legacy transcript recovery.
 *
 * Phase B Claude migration: this is the only producer wired so far. IMPL-003+
 * adds compact summaries; IMPL-004 makes `buildContextSummary()` prefer the
 * structured record. Until then both surfaces coexist.
 *
 * @param {string} conversationId
 */
// Spec 9 Task 15: the default was 'claude'. NO production caller relies on it
// — the live producer (`recordPiCompletedTurn`) passes 'pi' explicitly below,
// and recordUserMessage/recordAssistantMessage/recordToolResult have no
// production callers. Changed to 'pi' so the default is accurate if they are
// ever revived. Legacy records keep their 'claude' tag — continuity/schema.mjs
// still accepts it on READ, deliberately (narrowing VALID_ENGINES would
// silently drop existing compactEvents).
function _mirrorToContinuity(conversationId, engine = 'pi') {
  if (!_continuityRoot) return;
  if (!conversationId) return;

  const root = _continuityRoot;
  const store = _continuityStore;
  // Snapshot the turns inside the synchronous prelude so any later in-memory
  // mutations don't race with the extractor.
  const ctx = contextMap.get(conversationId);
  if (!ctx || !Array.isArray(ctx.turns) || ctx.turns.length === 0) return;
  const turnsSnapshot = ctx.turns.slice();

  // Async IIFE so the call site is non-blocking. All failures are swallowed.
  (async () => {
    try {
      const extracted = extractFromTranscript(turnsSnapshot);
      await store.updateContinuity(root, conversationId, (current = {}) => ({
        ...extracted,
        conversationId,
        engines: [...new Set([...(Array.isArray(current.engines) ? current.engines : []), engine])],
        updatedAt: new Date().toISOString(),
      }));
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err);
      console.warn(`[conversation-context] continuity mirror failed for ${conversationId}: ${msg}`);
    }
  })();
}

function sha256Utf8(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isNonEmptyBoundedString(value, maxBytes) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    Buffer.byteLength(value, 'utf8') <= maxBytes
  );
}

function assertSafeConversationId(conversationId) {
  if (typeof conversationId !== 'string' || !SAFE_DURABLE_ID.test(conversationId)) {
    throw new Error('INVALID_PI_CONTEXT: unsafe conversation id');
  }
}

function assertRuntimeSessionId(runtimeSessionId, label = 'runtime session id') {
  if (!isNonEmptyBoundedString(runtimeSessionId, MAX_REQUEST_ID_BYTES)) {
    throw new Error(`INVALID_PI_CONTEXT: ${label} is required`);
  }
}

function assertRequestId(requestId) {
  if (!isNonEmptyBoundedString(requestId, MAX_REQUEST_ID_BYTES)) {
    throw new Error('INVALID_PI_CONTEXT: request id is required');
  }
}

function hasExactKeys(value, allowedKeys, requiredKeys = allowedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const allowed = [...allowedKeys].sort();
  if (actual.some((key) => !allowed.includes(key))) return false;
  return requiredKeys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function assertStoredTool(tool) {
  if (!hasExactKeys(tool, ['name', 'result', 'isError'])) {
    throw new Error('INVALID_PI_CONTEXT: malformed conversation context tool');
  }
  if (
    typeof tool.name !== 'string' ||
    tool.name.length === 0 ||
    tool.name.length > MAX_TOOL_NAME_LENGTH ||
    typeof tool.result !== 'string' ||
    tool.result.length > MAX_TOOL_RESULTS + TRUNCATION_SUFFIX.length ||
    typeof tool.isError !== 'boolean'
  ) {
    throw new Error('INVALID_PI_CONTEXT: out-of-bound conversation context tool');
  }
}

function assertFilesTouched(filesTouched) {
  if (
    !Array.isArray(filesTouched) ||
    filesTouched.length > MAX_FILES_TOUCHED_PER_TURN
  ) {
    throw new Error('INVALID_PI_CONTEXT: out-of-bound conversation context files');
  }
  for (const file of filesTouched) {
    if (
      !hasExactKeys(file, ['path', 'tool']) ||
      typeof file.path !== 'string' ||
      file.path.length === 0 ||
      file.path.length > MAX_CONTENT_LENGTH + TRUNCATION_SUFFIX.length ||
      typeof file.tool !== 'string' ||
      file.tool.length === 0 ||
      file.tool.length > MAX_TOOL_NAME_LENGTH
    ) {
      throw new Error('INVALID_PI_CONTEXT: malformed conversation context files');
    }
  }
}

function assertStoredTurn(turn, expectedRole) {
  if (
    !hasExactKeys(
      turn,
      ['role', 'content', 'timestamp', 'tools', 'filesTouched'],
      ['role', 'content'],
    ) ||
    turn.role !== expectedRole ||
    typeof turn.content !== 'string' ||
    turn.content.length > MAX_CONTENT_LENGTH + TRUNCATION_SUFFIX.length
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed or unordered conversation context');
  }
  if (
    Object.prototype.hasOwnProperty.call(turn, 'timestamp') &&
    (!Number.isFinite(turn.timestamp) || turn.timestamp < 0)
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed conversation context timestamp');
  }
  if (Object.prototype.hasOwnProperty.call(turn, 'tools')) {
    if (
      expectedRole !== 'assistant' ||
      !Array.isArray(turn.tools) ||
      turn.tools.length > MAX_TOOLS_PER_TURN
    ) {
      throw new Error('INVALID_PI_CONTEXT: out-of-bound conversation context tools');
    }
    for (const tool of turn.tools) assertStoredTool(tool);
  }
  if (Object.prototype.hasOwnProperty.call(turn, 'filesTouched')) {
    if (expectedRole !== 'assistant') {
      throw new Error('INVALID_PI_CONTEXT: malformed conversation context files');
    }
    assertFilesTouched(turn.filesTouched);
  }
}

function normalizeEvidenceTurns(turns) {
  return turns.map((turn) => {
    const normalized = {
      role: turn.role,
      content: turn.content,
    };
    if (Array.isArray(turn.tools) && turn.tools.length > 0) {
      normalized.tools = turn.tools.map((tool) => ({
        name: tool.name,
        result: tool.result,
        isError: tool.isError,
      }));
    }
    if (Array.isArray(turn.filesTouched) && turn.filesTouched.length > 0) {
      normalized.filesTouched = turn.filesTouched.map((file) => ({
        path: file.path,
        tool: file.tool,
      }));
    }
    return normalized;
  });
}

function pairSha256(turns) {
  return sha256Utf8(JSON.stringify(normalizeEvidenceTurns(turns)));
}

function projectSwitchOperationKeyFor(conversationId, expectedRuntimeSessionId) {
  return sha256Utf8(JSON.stringify({
    schema: PI_PROJECT_SWITCH_OPERATION_KEY_SCHEMA,
    version: PI_PROJECT_SWITCH_TRANSITION_VERSION,
    conversationId,
    expectedRuntimeSessionId,
  }));
}

function buildStrictMirrorSnapshot(turns, runtimeSessionId, latestProjectSwitchTransition = null) {
  const evidence = normalizeEvidenceTurns(turns);
  const canonicalEvidenceBytes = JSON.stringify(evidence);
  const { buildCrossEngineContext } = syncRequirePiSessionManager();
  const seedPayload = buildCrossEngineContext(evidence);
  if (typeof seedPayload !== 'string' || seedPayload.length === 0) {
    throw new Error('INVALID_PI_CONTEXT: existing seed renderer returned no payload');
  }
  const snapshot = {
    schemaVersion: PI_MIRROR_SCHEMA_VERSION,
    owner: PI_MIRROR_OWNER,
    runtimeSessionId,
    turnCount: evidence.length,
    turns: evidence,
    turnsSha256: sha256Utf8(canonicalEvidenceBytes),
    seedPayload,
    seedPayloadSha256: sha256Utf8(seedPayload),
  };
  if (latestProjectSwitchTransition) {
    snapshot.latestProjectSwitchTransition = latestProjectSwitchTransition;
  }
  return snapshot;
}

function projectSwitchTransitionReceiptHashInput(receipt) {
  return {
    schema: receipt.schema,
    version: receipt.version,
    operationKey: receipt.operationKey,
    expectedRuntimeSessionId: receipt.expectedRuntimeSessionId,
    adoptedRuntimeSessionId: receipt.adoptedRuntimeSessionId,
    preparedTurnCount: receipt.preparedTurnCount,
    preparedTurnsSha256: receipt.preparedTurnsSha256,
    preparedSeedPayloadSha256: receipt.preparedSeedPayloadSha256,
    transitionRequestId: receipt.transitionRequestId,
    transitionPairSha256: receipt.transitionPairSha256,
    resultingRuntimeSessionId: receipt.resultingRuntimeSessionId,
    resultingCommittedRequest: receipt.resultingCommittedRequest,
  };
}

function projectSwitchTransitionReceiptSha256(receipt) {
  return sha256Utf8(JSON.stringify(projectSwitchTransitionReceiptHashInput(receipt)));
}

function assertCommittedRequestIdentity(receipt) {
  if (
    !hasExactKeys(receipt, ['requestId', 'pairSha256']) ||
    !isNonEmptyBoundedString(receipt.requestId, MAX_REQUEST_ID_BYTES) ||
    !SHA256_HEX.test(receipt.pairSha256 ?? '')
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed project-switch committed request');
  }
}

function assertProjectSwitchTransitionReceipt(receipt) {
  if (
    !hasExactKeys(receipt, [
      'schema',
      'version',
      'operationKey',
      'expectedRuntimeSessionId',
      'adoptedRuntimeSessionId',
      'preparedTurnCount',
      'preparedTurnsSha256',
      'preparedSeedPayloadSha256',
      'transitionRequestId',
      'transitionPairSha256',
      'resultingRuntimeSessionId',
      'resultingCommittedRequest',
      'receiptSha256',
    ]) ||
    receipt.schema !== PI_PROJECT_SWITCH_TRANSITION_RECEIPT_SCHEMA ||
    receipt.version !== PI_PROJECT_SWITCH_TRANSITION_VERSION ||
    !SHA256_HEX.test(receipt.operationKey ?? '') ||
    !isNonEmptyBoundedString(receipt.expectedRuntimeSessionId, MAX_REQUEST_ID_BYTES) ||
    !isNonEmptyBoundedString(receipt.adoptedRuntimeSessionId, MAX_REQUEST_ID_BYTES) ||
    !Number.isSafeInteger(receipt.preparedTurnCount) ||
    receipt.preparedTurnCount < 1 ||
    receipt.preparedTurnCount > MAX_TURNS * 2 ||
    !SHA256_HEX.test(receipt.preparedTurnsSha256 ?? '') ||
    !SHA256_HEX.test(receipt.preparedSeedPayloadSha256 ?? '') ||
    !isNonEmptyBoundedString(receipt.transitionRequestId, MAX_REQUEST_ID_BYTES) ||
    !SHA256_HEX.test(receipt.transitionPairSha256 ?? '') ||
    !isNonEmptyBoundedString(receipt.resultingRuntimeSessionId, MAX_REQUEST_ID_BYTES) ||
    !SHA256_HEX.test(receipt.receiptSha256 ?? '')
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed project-switch transition receipt');
  }
  assertCommittedRequestIdentity(receipt.resultingCommittedRequest);
  if (
    receipt.expectedRuntimeSessionId === receipt.adoptedRuntimeSessionId ||
    receipt.adoptedRuntimeSessionId !== receipt.resultingRuntimeSessionId ||
    receipt.transitionRequestId !== receipt.resultingCommittedRequest.requestId ||
    receipt.transitionPairSha256 !== receipt.resultingCommittedRequest.pairSha256 ||
    projectSwitchTransitionReceiptSha256(receipt) !== receipt.receiptSha256
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed project-switch transition receipt');
  }
}

function assertProjectSwitchCanonicalTransitionInput(
  transition,
  {
    conversationId,
    expectedRuntimeSessionId,
    adoptedRuntimeSessionId,
    baseSnapshot,
  },
) {
  if (
    !hasExactKeys(transition, [
      'schema',
      'version',
      'operationKey',
      'expectedRuntimeSessionId',
      'adoptedRuntimeSessionId',
      'turnCount',
      'turnsSha256',
      'seedPayloadSha256',
    ]) ||
    transition.schema !== PI_PROJECT_SWITCH_TRANSITION_INPUT_SCHEMA ||
    transition.version !== PI_PROJECT_SWITCH_TRANSITION_VERSION ||
    !SHA256_HEX.test(transition.operationKey ?? '') ||
    transition.operationKey !== projectSwitchOperationKeyFor(
      conversationId,
      expectedRuntimeSessionId,
    ) ||
    transition.expectedRuntimeSessionId !== expectedRuntimeSessionId ||
    transition.adoptedRuntimeSessionId !== adoptedRuntimeSessionId ||
    transition.expectedRuntimeSessionId === transition.adoptedRuntimeSessionId ||
    !Number.isSafeInteger(transition.turnCount) ||
    transition.turnCount !== baseSnapshot.turnCount ||
    !SHA256_HEX.test(transition.turnsSha256 ?? '') ||
    transition.turnsSha256 !== baseSnapshot.turnsSha256 ||
    !SHA256_HEX.test(transition.seedPayloadSha256 ?? '') ||
    transition.seedPayloadSha256 !== baseSnapshot.seedPayloadSha256
  ) {
    throw new Error('INVALID_PI_CONTEXT: project-switch canonical transition is invalid');
  }
  return transition;
}

function buildProjectSwitchTransitionReceipt(
  transition,
  { requestId, pairDigest, runtimeSessionId, committedRequest },
) {
  const receipt = {
    schema: PI_PROJECT_SWITCH_TRANSITION_RECEIPT_SCHEMA,
    version: PI_PROJECT_SWITCH_TRANSITION_VERSION,
    operationKey: transition.operationKey,
    expectedRuntimeSessionId: transition.expectedRuntimeSessionId,
    adoptedRuntimeSessionId: transition.adoptedRuntimeSessionId,
    preparedTurnCount: transition.turnCount,
    preparedTurnsSha256: transition.turnsSha256,
    preparedSeedPayloadSha256: transition.seedPayloadSha256,
    transitionRequestId: requestId,
    transitionPairSha256: pairDigest,
    resultingRuntimeSessionId: runtimeSessionId,
    resultingCommittedRequest: committedRequest,
    receiptSha256: '',
  };
  receipt.receiptSha256 = projectSwitchTransitionReceiptSha256(receipt);
  assertProjectSwitchTransitionReceipt(receipt);
  return receipt;
}

function assertLineageReceipt(lineageReceipt) {
  if (
    !lineageReceipt ||
    typeof lineageReceipt !== 'object' ||
    Array.isArray(lineageReceipt)
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed lineage receipt');
  }
}

function assertLineagePrefixTurn(turn) {
  if (turn?.role !== 'user' && turn?.role !== 'assistant') {
    throw new Error('INVALID_PI_CONTEXT: malformed lineage prefix');
  }
  assertStoredTurn(turn, turn.role);
}

function assertLineageSeedContext(context) {
  if (
    !hasExactKeys(context, ['turns', 'lineageReceipt']) ||
    !Array.isArray(context.turns) ||
    context.turns.length > MAX_LINEAGE_SEED_TURNS
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed lineage seed');
  }
  assertLineageReceipt(context.lineageReceipt);
  for (const turn of context.turns) {
    if (
      !hasExactKeys(turn, ['role', 'content']) ||
      (turn.role !== 'user' && turn.role !== 'assistant') ||
      typeof turn.content !== 'string' ||
      turn.content.length > MAX_CONTENT_LENGTH + TRUNCATION_SUFFIX.length
    ) {
      throw new Error('INVALID_PI_CONTEXT: malformed lineage seed turn');
    }
  }
  return context;
}

function assertProductionLineageReceipt(lineageReceipt, originalTurns, conversationId) {
  if (
    !hasExactKeys(lineageReceipt, [
      'schema',
      'version',
      'claimId',
      'inputDigest',
      'executionOwnerConversationId',
      'processGeneration',
      'targetConversationId',
      'prefixTurnCount',
      'prefixSha256',
    ]) ||
    lineageReceipt.schema !== LINEAGE_RECEIPT_SCHEMA ||
    lineageReceipt.version !== LINEAGE_RECEIPT_VERSION ||
    !isNonEmptyBoundedString(lineageReceipt.claimId, MAX_REQUEST_ID_BYTES) ||
    !SHA256_HEX.test(lineageReceipt.inputDigest ?? '') ||
    !SAFE_DURABLE_ID.test(lineageReceipt.executionOwnerConversationId ?? '') ||
    typeof lineageReceipt.processGeneration !== 'string' ||
    !/^[1-9]\d*$/.test(lineageReceipt.processGeneration) ||
    lineageReceipt.processGeneration.length > MAX_REQUEST_ID_BYTES ||
    lineageReceipt.targetConversationId !== conversationId ||
    !Number.isSafeInteger(lineageReceipt.prefixTurnCount) ||
    lineageReceipt.prefixTurnCount < 1 ||
    lineageReceipt.prefixTurnCount !== originalTurns.length ||
    !SHA256_HEX.test(lineageReceipt.prefixSha256 ?? '') ||
    lineageReceipt.prefixSha256 !== sha256Utf8(JSON.stringify(originalTurns))
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed lineage receipt provenance');
  }
}

function sameJsonValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function assertRetainedLineageLayout(
  turns,
  retainedLineageTurnCount,
  legacyMiddleEnd,
) {
  if (
    !Number.isSafeInteger(retainedLineageTurnCount) ||
    retainedLineageTurnCount < 0 ||
    retainedLineageTurnCount > legacyMiddleEnd ||
    legacyMiddleEnd > turns.length
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed retained lineage boundary');
  }
  for (let index = 0; index < retainedLineageTurnCount; index += 1) {
    assertLineagePrefixTurn(turns[index]);
  }
  const legacyMiddleLength = legacyMiddleEnd - retainedLineageTurnCount;
  if (legacyMiddleLength % 2 !== 0) {
    throw new Error('INVALID_PI_CONTEXT: malformed historical legacy pairs');
  }
  assertAlternatingTurns(turns, retainedLineageTurnCount, legacyMiddleEnd);
}

function inferRetainedLineageTurnCount({
  turns,
  originalTurns,
  legacyMiddleEnd,
}) {
  const maxRetained = Math.min(originalTurns.length, legacyMiddleEnd);
  for (let retained = maxRetained; retained >= 1; retained -= 1) {
    if (
      !sameJsonValue(
        turns.slice(0, retained),
        originalTurns.slice(originalTurns.length - retained),
      )
    ) {
      continue;
    }
    try {
      assertRetainedLineageLayout(turns, retained, legacyMiddleEnd);
      return retained;
    } catch {
      // Try the next shorter retained suffix before failing the rolling shape.
    }
  }
  throw new Error('INVALID_PI_CONTEXT: retained lineage prefix does not match seed');
}

function assertAlternatingTurns(turns, start = 0, end = turns.length) {
  for (let index = start; index < end; index += 1) {
    assertStoredTurn(turns[index], (index - start) % 2 === 0 ? 'user' : 'assistant');
  }
}

function assertCommittedRequests(
  committedRequests,
  turns,
  suffixStart,
  { allowEmpty = false } = {},
) {
  if (
    !Array.isArray(committedRequests) ||
    (!allowEmpty && committedRequests.length === 0) ||
    committedRequests.length > MAX_TURNS ||
    !Number.isSafeInteger(suffixStart) ||
    suffixStart < 0 ||
    suffixStart > turns.length ||
    turns.length - suffixStart !== committedRequests.length * 2
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed Pi request provenance');
  }
  const seen = new Set();
  for (let index = 0; index < committedRequests.length; index += 1) {
    const committed = committedRequests[index];
    if (
      !hasExactKeys(committed, ['requestId', 'pairSha256']) ||
      !isNonEmptyBoundedString(committed.requestId, MAX_REQUEST_ID_BYTES) ||
      !SHA256_HEX.test(committed.pairSha256) ||
      seen.has(committed.requestId)
    ) {
      throw new Error('INVALID_PI_CONTEXT: malformed Pi request provenance');
    }
    const pairOffset = suffixStart + index * 2;
    if (pairSha256(turns.slice(pairOffset, pairOffset + 2)) !== committed.pairSha256) {
      throw new Error('INVALID_PI_CONTEXT: Pi request provenance does not match turns');
    }
    seen.add(committed.requestId);
  }
}

function assertCanonicalContext(context, { requirePiMirror = false, allowEmpty = false } = {}) {
  const hasPiMirror = hasOwn(context, 'piMirror');
  const hasPiTransition = hasOwn(context, 'piTransition');
  if (
    !hasExactKeys(
      context,
      ['turns', 'piMirror', 'piTransition', 'lineageReceipt'],
      ['turns'],
    ) ||
    !Array.isArray(context.turns) ||
    (!allowEmpty && context.turns.length === 0) ||
    (hasPiMirror && hasPiTransition)
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed conversation context');
  }
  const hasLineageReceipt = hasOwn(context, 'lineageReceipt');
  if (hasLineageReceipt) assertLineageReceipt(context.lineageReceipt);

  if (hasPiTransition) {
    const transition = context.piTransition;
    if (transition?.schemaVersion === PI_LINEAGE_TRANSITION_SCHEMA_VERSION) {
      const hasRetainedLineageCount = hasOwn(
        transition,
        'retainedLineageTurnCount',
      );
      if (
        !hasLineageReceipt ||
        !hasExactKeys(
          transition,
          [
            'schemaVersion',
            'fromOwner',
            'baseTurnCount',
            'committedRequests',
            'retainedLineageTurnCount',
          ],
          ['schemaVersion', 'fromOwner', 'baseTurnCount', 'committedRequests'],
        ) ||
        ![
          PI_TRANSITION_FROM_OWNER,
          PI_TRANSITION_FROM_LINEAGE_OWNER,
        ].includes(transition.fromOwner) ||
        !Number.isSafeInteger(transition.baseTurnCount) ||
        !Array.isArray(transition.committedRequests) ||
        transition.baseTurnCount < 0 ||
        transition.baseTurnCount > context.turns.length ||
        context.turns.length > MAX_TURNS * 2
      ) {
        throw new Error('INVALID_PI_CONTEXT: malformed Pi lineage transition');
      }
      const piSuffixStart =
        transition.baseTurnCount - transition.committedRequests.length * 2;
      if (
        piSuffixStart < 0 ||
        piSuffixStart > MAX_TURNS * 2
      ) {
        throw new Error('INVALID_PI_CONTEXT: malformed Pi lineage transition');
      }
      if (hasRetainedLineageCount) {
        assertRetainedLineageLayout(
          context.turns,
          transition.retainedLineageTurnCount,
          piSuffixStart,
        );
      } else {
        // Read-only compatibility for pass-3 v2 state. Every new publication
        // and every subsequent mutation writes the explicit boundary.
        for (let index = 0; index < piSuffixStart; index += 1) {
          assertLineagePrefixTurn(context.turns[index]);
        }
      }
      if (
        transition.fromOwner === PI_TRANSITION_FROM_LINEAGE_OWNER &&
        (!hasRetainedLineageCount ||
          transition.committedRequests.length !== 0 ||
          transition.baseTurnCount !== transition.retainedLineageTurnCount)
      ) {
        throw new Error('INVALID_PI_CONTEXT: malformed lineage-owned transition');
      }
      assertAlternatingTurns(context.turns, piSuffixStart, transition.baseTurnCount);
      assertCommittedRequests(
        transition.committedRequests,
        context.turns.slice(0, transition.baseTurnCount),
        piSuffixStart,
        { allowEmpty: true },
      );
      assertAlternatingTurns(context.turns, transition.baseTurnCount);
      if (requirePiMirror) {
        throw new Error('INVALID_PI_CONTEXT: canonical Pi mirror is missing');
      }
      return context;
    }
    if (
      !hasExactKeys(transition, ['schemaVersion', 'fromOwner']) ||
      transition.schemaVersion !== PI_TRANSITION_SCHEMA_VERSION ||
      transition.fromOwner !== PI_TRANSITION_FROM_OWNER ||
      context.turns.length > MAX_TURNS * 2
    ) {
      throw new Error('INVALID_PI_CONTEXT: malformed Pi ownership transition');
    }
    assertAlternatingTurns(context.turns);
    if (requirePiMirror) {
      throw new Error('INVALID_PI_CONTEXT: canonical Pi mirror is missing');
    }
    return context;
  }

  if (!hasPiMirror) {
    if (requirePiMirror) {
      throw new Error('INVALID_PI_CONTEXT: canonical Pi mirror is missing');
    }
    if (
      context.turns.length > MAX_TURNS * 2 ||
      context.turns.length % 2 !== 0
    ) {
      throw new Error('INVALID_PI_CONTEXT: malformed conversation context');
    }
    assertAlternatingTurns(context.turns);
    return context;
  }
  const mirror = context.piMirror;
  if (
    !hasExactKeys(
      mirror,
      [
        'schemaVersion',
        'owner',
        'runtimeSessionId',
        'committedRequests',
        'retainedLineageTurnCount',
        'latestProjectSwitchTransition',
      ],
      ['schemaVersion', 'owner', 'runtimeSessionId', 'committedRequests'],
    ) ||
    mirror.schemaVersion !== PI_MIRROR_SCHEMA_VERSION ||
    mirror.owner !== PI_MIRROR_OWNER
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed Pi mirror schema');
  }
  assertRuntimeSessionId(mirror.runtimeSessionId);
  if (!Array.isArray(mirror.committedRequests)) {
    throw new Error('INVALID_PI_CONTEXT: malformed Pi request provenance');
  }
  if (hasOwn(mirror, 'latestProjectSwitchTransition')) {
    assertProjectSwitchTransitionReceipt(mirror.latestProjectSwitchTransition);
    if (
      mirror.latestProjectSwitchTransition.resultingRuntimeSessionId !==
        mirror.runtimeSessionId
    ) {
      throw new Error('INVALID_PI_CONTEXT: malformed project-switch transition receipt');
    }
  }
  const lineagePrefixLength =
    context.turns.length - mirror.committedRequests.length * 2;
  if (
    lineagePrefixLength < 0 ||
    lineagePrefixLength > MAX_TURNS * 2 ||
    context.turns.length > MAX_TURNS * 2
  ) {
    throw new Error('INVALID_PI_CONTEXT: malformed Pi request provenance');
  }
  if (hasLineageReceipt) {
    if (hasOwn(mirror, 'retainedLineageTurnCount')) {
      assertRetainedLineageLayout(
        context.turns,
        mirror.retainedLineageTurnCount,
        lineagePrefixLength,
      );
    } else {
      // Pass-3 compatibility. Mutable retry can infer the truthful boundary
      // against the immutable seed and the next write makes it explicit.
      for (let index = 0; index < lineagePrefixLength; index += 1) {
        assertLineagePrefixTurn(context.turns[index]);
      }
    }
    assertAlternatingTurns(context.turns, lineagePrefixLength);
  } else {
    if (hasOwn(mirror, 'retainedLineageTurnCount')) {
      throw new Error('INVALID_PI_CONTEXT: retained lineage boundary lacks receipt');
    }
    if (lineagePrefixLength % 2 !== 0) {
      throw new Error('INVALID_PI_CONTEXT: malformed Pi legacy prefix');
    }
    assertAlternatingTurns(context.turns);
  }
  assertCommittedRequests(
    mirror.committedRequests,
    context.turns,
    lineagePrefixLength,
  );
  return context;
}

function validateMutableLineageContext(
  context,
  originalTurns,
  lineageReceipt,
  conversationId,
) {
  assertLineageSeedContext({ turns: originalTurns, lineageReceipt });
  assertProductionLineageReceipt(lineageReceipt, originalTurns, conversationId);
  if (!sameJsonValue(context?.lineageReceipt, lineageReceipt)) {
    throw new Error('INVALID_PI_CONTEXT: lineage receipt changed');
  }

  const hasPiMirror = hasOwn(context, 'piMirror');
  const hasPiTransition = hasOwn(context, 'piTransition');
  if (!hasPiMirror && !hasPiTransition) {
    if (!hasExactKeys(context, ['turns', 'lineageReceipt'])) {
      throw new Error('INVALID_PI_CONTEXT: malformed mutable lineage context');
    }
    // An unmarked file has no strict-publisher boundary proving which bytes
    // were appended after the immutable seed. Accept only the exact seed; old
    // rolling state must have a marker/hash-bearing shape to be attestable.
    if (!sameJsonValue(context.turns, originalTurns)) {
      throw new Error('INVALID_PI_CONTEXT: unmarked lineage seed changed');
    }
    return {
      retainedLineageTurnCount: originalTurns.length,
      kind: 'unmarked',
    };
  }

  assertCanonicalContext(context, { allowEmpty: true });
  let legacyMiddleEnd;
  let owner;
  let declaredRetained;
  if (hasPiMirror) {
    legacyMiddleEnd = context.turns.length - context.piMirror.committedRequests.length * 2;
    owner = 'mirror';
    declaredRetained = hasOwn(context.piMirror, 'retainedLineageTurnCount')
      ? context.piMirror.retainedLineageTurnCount
      : null;
  } else {
    if (context.piTransition.schemaVersion !== PI_LINEAGE_TRANSITION_SCHEMA_VERSION) {
      throw new Error('INVALID_PI_CONTEXT: stale lineage transition marker');
    }
    legacyMiddleEnd =
      context.piTransition.baseTurnCount -
      context.piTransition.committedRequests.length * 2;
    owner = 'transition';
    declaredRetained = hasOwn(context.piTransition, 'retainedLineageTurnCount')
      ? context.piTransition.retainedLineageTurnCount
      : null;
  }

  const retainedLineageTurnCount = declaredRetained ?? inferRetainedLineageTurnCount({
    turns: context.turns,
    originalTurns,
    legacyMiddleEnd,
  });
  if (
    retainedLineageTurnCount > originalTurns.length ||
    !sameJsonValue(
      context.turns.slice(0, retainedLineageTurnCount),
      originalTurns.slice(originalTurns.length - retainedLineageTurnCount),
    )
  ) {
    throw new Error('INVALID_PI_CONTEXT: retained lineage prefix does not match seed');
  }
  return { retainedLineageTurnCount, kind: owner };
}

function rememberLineageProof(
  conversationId,
  originalTurns,
  lineageReceipt,
  retainedLineageTurnCount,
  observedRecord = null,
) {
  const retainedProof = _piDirtyBases.get(conversationId);
  if (observedRecord && retainedProof) {
    assertRetainedPublicationProof(conversationId, observedRecord);
  }
  _lineageProofs.set(conversationId, {
    originalTurns: JSON.parse(JSON.stringify(originalTurns)),
    lineageReceipt: JSON.parse(JSON.stringify(lineageReceipt)),
    retainedLineageTurnCount,
  });
  if (observedRecord && !retainedProof) {
    _piDirtyBases.set(conversationId, {
      ...publicationProofFromRecord(observedRecord),
      verifyOnNextMutation: true,
    });
  }
}

function assertRetainedPublicationProof(conversationId, observedRecord) {
  const retainedProof = _piDirtyBases.get(conversationId);
  if (!retainedProof) return;
  if (
    !retainedProof.existed ||
    !observedRecord ||
    !sameFileState(observedRecord.identity, retainedProof.identity) ||
    !sameFileIdentity(
      observedRecord.parentIdentity,
      retainedProof.parentIdentity,
    ) ||
    !observedRecord.bytes.equals(retainedProof.bytes)
  ) {
    throw new Error('PI_CONTEXT_RACE: lineage retry target changed since adoption');
  }
}

function consumeRetainedMutationProof(conversationId) {
  const proof = _piDirtyBases.get(conversationId);
  if (proof?.verifyOnNextMutation) proof.verifyOnNextMutation = false;
}

function retainedLineageCountForMutation(conversationId, context) {
  const marker = hasOwn(context, 'piMirror')
    ? context.piMirror
    : hasOwn(context, 'piTransition')
      ? context.piTransition
      : null;
  if (marker && hasOwn(marker, 'retainedLineageTurnCount')) {
    return marker.retainedLineageTurnCount;
  }
  const proof = _lineageProofs.get(conversationId);
  if (proof && sameJsonValue(proof.lineageReceipt, context.lineageReceipt)) {
    return proof.retainedLineageTurnCount;
  }
  if (!marker) {
    // A freshly loaded untouched Task 4A seed can re-establish its own proof
    // from the receipt digest. A pre-pass4 rolling seed must first be attested
    // by persistConversationSeed(...allowMutableExisting:true).
    if (context.lineageReceipt?.schema === LINEAGE_RECEIPT_SCHEMA) {
      assertProductionLineageReceipt(
        context.lineageReceipt,
        context.turns,
        conversationId,
      );
    } else {
      try {
        assertLineageSeedContext(context);
      } catch {
        assertCanonicalContext(context, { allowEmpty: true });
      }
    }
    return context.turns.length;
  }
  if (context.lineageReceipt?.schema === LINEAGE_RECEIPT_SCHEMA) {
    throw new Error('INVALID_PI_CONTEXT: retained lineage proof is missing');
  }
  // Compatibility for synthetic/unit lineage receipts that predate Task 4A.
  if (hasOwn(context, 'piMirror')) {
    return context.turns.length - context.piMirror.committedRequests.length * 2;
  }
  return context.piTransition.baseTurnCount -
    context.piTransition.committedRequests.length * 2;
}

function normalizeToolUses(toolUses) {
  if (toolUses == null) return [];
  if (!Array.isArray(toolUses)) {
    throw new Error('INVALID_PI_CONTEXT: tool summaries must be an array');
  }
  return toolUses.slice(0, MAX_TOOLS_PER_TURN).map((tool) => {
    const name = String(tool?.name || '').slice(0, MAX_TOOL_NAME_LENGTH);
    if (!name) throw new Error('INVALID_PI_CONTEXT: tool summary name is required');
    return {
      name,
      result: truncate(tool?.result == null ? '' : String(tool.result), MAX_TOOL_RESULTS),
      isError: tool?.isError === true,
    };
  });
}

function normalizeFilesTouched(filesTouched) {
  if (filesTouched == null) return [];
  if (!Array.isArray(filesTouched)) {
    throw new Error('INVALID_PI_CONTEXT: files touched must be an array');
  }
  return filesTouched.slice(0, MAX_FILES_TOUCHED_PER_TURN).map((file) => {
    const path = truncate(String(file?.path || ''), MAX_CONTENT_LENGTH);
    const tool = String(file?.tool || '').slice(0, MAX_TOOL_NAME_LENGTH);
    if (!path || !tool) {
      throw new Error('INVALID_PI_CONTEXT: file path and tool are required');
    }
    return { path, tool };
  });
}

function cancelPendingWrite(conversationId) {
  if (_debounceTimers.has(conversationId)) {
    clearTimeout(_debounceTimers.get(conversationId));
    _debounceTimers.delete(conversationId);
  }
}

function capturePiDirtyBase(conversationId, base, observedRecord = undefined) {
  const diskPath = getDiskPath(conversationId);
  if (!diskPath) {
    throw new Error('PI_CONTEXT_UNAVAILABLE: conversation context is not configured');
  }
  const contextDir = _contextDir;
  const retainedProof = _piDirtyBases.get(conversationId);
  if (retainedProof) {
    if (retainedProof.verifyOnNextMutation) {
      assertPublicationPreimage({
        conversationId,
        contextDir,
        finalPath: diskPath,
        dirtyBase: retainedProof,
      });
    }
    return;
  }
  const parentIdentity = ensureStrictContextDirectory(contextDir);
  const observed = observedRecord === undefined
    ? readStrictContextRecordSync({
        finalPath: diskPath,
        contextDir,
        requirePiMirror: false,
        allowEmpty: true,
        allowMissing: true,
        validateCanonical: false,
      })
    : observedRecord;
  if (!observed) {
    _piDirtyBases.set(conversationId, {
      existed: false,
      parentIdentity,
    });
    return;
  }
  validateStrictLoadContext(observed.context, conversationId);
  if (JSON.stringify(observed.context) !== JSON.stringify(base)) {
    throw new Error('PI_CONTEXT_RACE: conversation context changed before commit');
  }
  _piDirtyBases.set(conversationId, publicationProofFromRecord(observed));
}

function validatePiRecordBase(base) {
  if (hasOwn(base, 'piMirror') || hasOwn(base, 'piTransition')) {
    assertCanonicalContext(base, { allowEmpty: true });
    if (
      hasOwn(base, 'lineageReceipt') &&
      hasOwn(base, 'piTransition') &&
      base.piTransition.schemaVersion !== PI_LINEAGE_TRANSITION_SCHEMA_VERSION
    ) {
      throw new Error('INVALID_PI_CONTEXT: stale lineage transition marker');
    }
    return 'canonical';
  }
  if (hasOwn(base, 'lineageReceipt')) {
    try {
      assertLineageSeedContext(base);
      return 'lineageSeed';
    } catch {
      assertCanonicalContext(base, { allowEmpty: true });
      return 'lineageCanonical';
    }
  }
  assertCanonicalContext(base, { allowEmpty: true });
  return 'canonical';
}

/**
 * Commit one completed top-level interactive Pi exchange to the canonical
 * conversation mirror. The request receipt is persisted with the pair so an
 * exact replay is idempotent after restart and a conflicting replay fails closed.
 */
export function recordPiCompletedTurn({
  conversationId,
  requestId,
  runtimeSessionId,
  userContent,
  assistantContent,
  toolUses = [],
  filesTouched = [],
  projectSwitchCanonicalTransition = null,
}) {
  assertSafeConversationId(conversationId);
  assertRequestId(requestId);
  assertRuntimeSessionId(runtimeSessionId);
  if (typeof userContent !== 'string' || typeof assistantContent !== 'string') {
    throw new Error('INVALID_PI_CONTEXT: user and assistant content must be strings');
  }

  let existing = contextMap.get(conversationId) || null;
  let observedBaseRecord;
  if (!existing) {
    const diskPath = getDiskPath(conversationId);
    if (!diskPath) {
      throw new Error('PI_CONTEXT_UNAVAILABLE: conversation context is not configured');
    }
    ensureStrictContextDirectory(_contextDir);
    observedBaseRecord = readStrictContextRecordSync({
      finalPath: diskPath,
      contextDir: _contextDir,
      requirePiMirror: false,
      allowEmpty: true,
      allowMissing: true,
      validateCanonical: false,
    });
    existing = observedBaseRecord?.context || null;
  }
  const base = existing || { turns: [] };
  const baseKind = validatePiRecordBase(base);
  _blockedLoads.delete(conversationId);
  if (Buffer.byteLength(JSON.stringify(base), 'utf8') > MAX_CONTEXT_FILE_BYTES) {
    throw new Error('INVALID_PI_CONTEXT: conversation context is too large');
  }

  const now = Date.now();
  const assistantTurn = {
    role: 'assistant',
    content: truncate(String(assistantContent || ''), MAX_CONTENT_LENGTH),
    timestamp: now,
  };
  const tools = normalizeToolUses(toolUses);
  if (tools.length > 0) assistantTurn.tools = tools;
  const normalizedFiles = normalizeFilesTouched(filesTouched);
  if (normalizedFiles.length > 0) assistantTurn.filesTouched = normalizedFiles;
  const pair = [
    {
      role: 'user',
      content: truncate(String(userContent || ''), MAX_CONTENT_LENGTH),
      timestamp: now,
    },
    assistantTurn,
  ];
  const digest = pairSha256(pair);
  let validatedProjectSwitchTransition = null;

  if (hasOwn(base, 'piMirror')) {
    if (projectSwitchCanonicalTransition !== null) {
      validatedProjectSwitchTransition = assertProjectSwitchCanonicalTransitionInput(
        projectSwitchCanonicalTransition,
        {
          conversationId,
          expectedRuntimeSessionId: base.piMirror.runtimeSessionId,
          adoptedRuntimeSessionId: runtimeSessionId,
          baseSnapshot: buildStrictMirrorSnapshot(
            base.turns,
            base.piMirror.runtimeSessionId,
            hasOwn(base.piMirror, 'latestProjectSwitchTransition')
              ? base.piMirror.latestProjectSwitchTransition
              : null,
          ),
        },
      );
    }
    if (
      base.piMirror.runtimeSessionId !== runtimeSessionId &&
      !validatedProjectSwitchTransition
    ) {
      throw new Error('INVALID_PI_CONTEXT: runtime session id conflicts with Pi mirror');
    }
    const prior = base.piMirror.committedRequests.find(
      (committed) => committed.requestId === requestId,
    );
    if (prior) {
      if (prior.pairSha256 !== digest) {
        throw new Error('INVALID_PI_CONTEXT: conflicting duplicate Pi request');
      }
      if (!contextMap.has(conversationId)) contextMap.set(conversationId, base);
      return 'duplicate';
    }
  } else if (projectSwitchCanonicalTransition !== null) {
    throw new Error('INVALID_PI_CONTEXT: project-switch canonical transition requires a Pi mirror');
  }

  capturePiDirtyBase(conversationId, base, observedBaseRecord);

  let nextTurns;
  let committedRequests;
  let nextRetainedLineageTurnCount = null;
  const nextReceipt = { requestId, pairSha256: digest };
  if (hasOwn(base, 'piMirror')) {
    const priorRequests = base.piMirror.committedRequests;
    const prefixLength = base.turns.length - priorRequests.length * 2;
    const prefix = base.turns.slice(0, prefixLength);
    const suffix = [...base.turns.slice(prefixLength), ...pair];
    let retainedLineageTurnCount = hasOwn(base, 'lineageReceipt')
      ? retainedLineageCountForMutation(conversationId, base)
      : 0;
    let historicalLegacyLength = prefix.length - retainedLineageTurnCount;
    committedRequests = [...priorRequests, nextReceipt];
    while (prefix.length + suffix.length > MAX_TURNS * 2) {
      if (retainedLineageTurnCount > 0) {
        prefix.shift();
        retainedLineageTurnCount -= 1;
      } else if (historicalLegacyLength >= 2) {
        prefix.splice(0, 2);
        historicalLegacyLength -= 2;
      } else {
        committedRequests.shift();
        suffix.splice(0, 2);
      }
    }
    nextTurns = [...prefix, ...suffix];
    if (hasOwn(base, 'lineageReceipt')) {
      nextRetainedLineageTurnCount = retainedLineageTurnCount;
    }
  } else if (baseKind === 'lineageSeed' || baseKind === 'lineageCanonical') {
    if (base.turns.length > MAX_TURNS * 2) {
      throw new Error('INVALID_PI_CONTEXT: lineage prefix is too large');
    }
    // A true-merge lineage transcript is ordered evidence, not a synthetic
    // chat dialogue. Keep the retained ordered evidence byte-for-byte and bind
    // only the newly completed Pi pair to a request receipt.
    const retainedPrefix = base.turns.slice();
    let retainedLineageTurnCount = retainedLineageCountForMutation(
      conversationId,
      base,
    );
    const legacyTailLength = base.turns.length - retainedLineageTurnCount;
    if (legacyTailLength % 2 !== 0) {
      retainedPrefix.push({ role: 'assistant', content: '', timestamp: now });
    }
    while (retainedPrefix.length + pair.length > MAX_TURNS * 2) {
      if (retainedLineageTurnCount > 0) {
        retainedPrefix.shift();
        retainedLineageTurnCount -= 1;
      } else if (retainedPrefix.length >= 2) {
        retainedPrefix.splice(0, 2);
      } else {
        throw new Error('INVALID_PI_CONTEXT: lineage history cannot be safely trimmed');
      }
    }
    nextTurns = [...retainedPrefix, ...pair];
    committedRequests = [nextReceipt];
    nextRetainedLineageTurnCount = retainedLineageTurnCount;
  } else if (
    hasOwn(base, 'piTransition') &&
    base.piTransition.schemaVersion === PI_LINEAGE_TRANSITION_SCHEMA_VERSION
  ) {
    const retainedPrefix = base.turns.slice();
    let retainedLineageTurnCount = retainedLineageCountForMutation(
      conversationId,
      base,
    );
    const legacyTailLength = base.turns.length - base.piTransition.baseTurnCount;
    if (legacyTailLength % 2 !== 0) {
      retainedPrefix.push({ role: 'assistant', content: '', timestamp: now });
    }
    while (retainedPrefix.length + pair.length > MAX_TURNS * 2) {
      if (retainedLineageTurnCount > 0) {
        retainedPrefix.shift();
        retainedLineageTurnCount -= 1;
      } else if (retainedPrefix.length >= 2) {
        retainedPrefix.splice(0, 2);
      } else {
        throw new Error('INVALID_PI_CONTEXT: lineage history cannot be safely trimmed');
      }
    }
    nextTurns = [...retainedPrefix, ...pair];
    committedRequests = [nextReceipt];
    nextRetainedLineageTurnCount = retainedLineageTurnCount;
  } else {
    const transitionClosure =
      hasOwn(base, 'piTransition') && base.turns.length % 2 !== 0
        ? [{ role: 'assistant', content: '', timestamp: now }]
        : [];
    nextTurns = [
      ...base.turns,
      ...transitionClosure,
      ...pair,
    ].slice(-(MAX_TURNS * 2));
    committedRequests = [nextReceipt];
  }
  const next = {
    turns: nextTurns,
    piMirror: {
      schemaVersion: PI_MIRROR_SCHEMA_VERSION,
      owner: PI_MIRROR_OWNER,
      runtimeSessionId,
      committedRequests,
      ...(validatedProjectSwitchTransition
        ? {
            latestProjectSwitchTransition: buildProjectSwitchTransitionReceipt(
              validatedProjectSwitchTransition,
              {
                requestId,
                pairDigest: digest,
                runtimeSessionId,
                committedRequest: nextReceipt,
              },
            ),
          }
        : hasOwn(base, 'piMirror') && hasOwn(base.piMirror, 'latestProjectSwitchTransition')
          ? { latestProjectSwitchTransition: base.piMirror.latestProjectSwitchTransition }
          : {}),
      ...(hasOwn(base, 'lineageReceipt')
        ? { retainedLineageTurnCount: nextRetainedLineageTurnCount }
        : {}),
    },
    ...(hasOwn(base, 'lineageReceipt')
      ? { lineageReceipt: base.lineageReceipt }
      : {}),
  };
  assertCanonicalContext(next, { requirePiMirror: true });
  if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_CONTEXT_FILE_BYTES) {
    throw new Error('INVALID_PI_CONTEXT: conversation context is too large');
  }

  contextMap.set(conversationId, next);
  consumeRetainedMutationProof(conversationId);
  scheduleDiskWrite(conversationId);
  _mirrorToContinuity(conversationId, 'pi');
  return 'recorded';
}

// --- Public API ---

/**
 * Record a user message turn.
 * NOTE (Spec 9 Task 15): no production caller — retained for tests and for the
 * per-message recording path. The live producer is `recordPiCompletedTurn`.
 */
export function recordUserMessage(conversationId, content) {
  if (!conversationId) return;
  const current = getOrCreate(conversationId);
  const { candidate, strict } = prepareLegacyMutationCandidate(
    conversationId,
    current,
    'user',
  );
  candidate.turns.push({
    role: 'user',
    content: truncate(content, MAX_CONTENT_LENGTH),
    timestamp: Date.now(),
  });
  if (strict) trimCanonicalPairs(candidate);
  else trimTurns(candidate);
  commitLegacyMutationCandidate(conversationId, candidate, strict);
  // best-effort structured continuity mirror — never blocks or throws
  _mirrorToContinuity(conversationId);
}

/**
 * Record an assistant message turn with optional tool usage.
 * NOTE (Spec 9 Task 15): no production caller — see recordUserMessage.
 */
export function recordAssistantMessage(conversationId, content, toolUses) {
  if (!conversationId) return;
  const current = getOrCreate(conversationId);
  const { candidate, strict } = prepareLegacyMutationCandidate(
    conversationId,
    current,
    'assistant',
  );
  const turn = {
    role: 'assistant',
    content: truncate(content, MAX_CONTENT_LENGTH),
    timestamp: Date.now(),
  };
  if (toolUses && toolUses.length > 0) {
    turn.tools = toolUses.map(t => ({
      name: t.name,
      result: truncate(String(t.result || ''), MAX_TOOL_RESULTS),
      isError: t.isError || false,
    }));
    // Phase 2C: Track file paths from filesystem tools for context quality
    const filePaths = toolUses
      .filter(t => ['Read', 'Edit', 'Write'].includes(t.name) && t.input?.file_path)
      .map(t => ({ path: t.input.file_path, tool: t.name }));
    if (filePaths.length > 0) {
      if (!turn.filesTouched) turn.filesTouched = [];
      turn.filesTouched.push(...filePaths);
    }
  }
  candidate.turns.push(turn);
  if (strict) trimCanonicalPairs(candidate);
  else trimTurns(candidate);
  commitLegacyMutationCandidate(conversationId, candidate, strict);
  // best-effort structured continuity mirror — never blocks or throws
  _mirrorToContinuity(conversationId);
}

/**
 * Record a tool use completion.
 * Called when tool_result blocks arrive in user messages.
 */
export function recordToolResult(conversationId, toolName, result, isError) {
  if (!conversationId) return;
  const current = getOrCreate(conversationId);
  const hadDirtyBase = _piDirtyBases.has(conversationId);
  const { candidate, strict } = prepareLegacyMutationCandidate(conversationId, current);
  // Never mutate retained immutable lineage evidence or a receipt-backed Pi
  // pair. Tool results may attach only to the unreceipted legacy tail.
  const mutableTailStart =
    hasOwn(candidate, 'piTransition') &&
    candidate.piTransition?.schemaVersion === PI_LINEAGE_TRANSITION_SCHEMA_VERSION
      ? candidate.piTransition.baseTurnCount
      : 0;
  let lastAssistant = null;
  for (let index = candidate.turns.length - 1; index >= mutableTailStart; index -= 1) {
    if (candidate.turns[index]?.role === 'assistant') {
      lastAssistant = candidate.turns[index];
      break;
    }
  }
  if (lastAssistant) {
    if (!lastAssistant.tools) lastAssistant.tools = [];
    lastAssistant.tools.push({
      name: toolName,
      result: truncate(String(result || ''), MAX_TOOL_RESULTS),
      isError,
    });
    commitLegacyMutationCandidate(conversationId, candidate, strict);
    // best-effort structured continuity mirror — never blocks or throws
    _mirrorToContinuity(conversationId);
  } else if (!hadDirtyBase) {
    // prepareLegacyMutationCandidate captured an exact proof, but a no-op must
    // not pin it across a later external path/link/byte change.
    _piDirtyBases.delete(conversationId);
  }
}

/**
 * Build a formatted conversation context string for system prompt injection.
 *
 * IMPL-004: Prefers the structured continuity record (rendered through
 * `formatContinuityPrompt(record, { mode: 'claude-stale-session' })`) when a
 * continuity root is configured AND the record is non-empty. Falls back to the
 * legacy in-memory transcript rendering when:
 *   - continuity is not configured (`_continuityRoot` is null), OR
 *   - `loadContinuity()` resolves with an effectively-empty record, OR
 *   - `loadContinuity()` rejects (defensive — current impl never throws), OR
 *   - the formatter returns an empty string for an edge-case record.
 *
 * Either path appends a one-line hint instructing the model to prefer current
 * filesystem / source-of-truth files over the snapshot above. The hint is
 * embedded directly in the legacy block (existing wording) and appended as a
 * trailing line when structured continuity wins.
 *
 * Returns null if no context exists at all (first message in conversation +
 * no structured record on disk).
 *
 * @param {string} conversationId
 * @returns {Promise<string|null>}
 */
export async function buildContextSummary(conversationId) {
  if (!conversationId) return null;

  // Prefer structured continuity when configured.
  if (_continuityRoot && _continuityStore && typeof _continuityStore.loadContinuity === 'function') {
    try {
      const record = await _continuityStore.loadContinuity(_continuityRoot, conversationId);
      if (record && !isEmptyContinuity(record)) {
        const rendered = formatContinuityPrompt(record, { mode: 'claude-stale-session' });
        if (rendered && rendered.trim().length > 0) {
          return appendSourceOfTruthHint(rendered);
        }
      }
      // record empty / rendered empty -> fall through to legacy
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err);
      console.warn(`[conversation-context] structured continuity load failed for ${conversationId}: ${msg}`);
      // fall through to legacy
    }
  }

  return buildLegacyContextSummary(conversationId);
}

/**
 * Legacy in-memory transcript renderer. Preserved verbatim from the pre-IMPL-004
 * `buildContextSummary` body so existing surface tests keep passing — DO NOT
 * change the wording without updating every legacy assertion in
 * `conversation-context.spec.ts` and `conversation-context-persistence.spec.ts`.
 *
 * Synchronous. Used both as the IMPL-004 fallback path and (by future callers)
 * as a sync escape hatch if needed. Exported as a private helper via the
 * `buildContextSummarySync` alias below.
 *
 * @param {string} conversationId
 * @returns {string|null}
 */
function buildLegacyContextSummary(conversationId) {
  // Ensure we try disk load if not in memory
  if (!contextMap.has(conversationId)) {
    const diskCtx = loadFromDisk(conversationId);
    if (diskCtx) {
      contextMap.set(conversationId, diskCtx);
    }
  }

  const ctx = contextMap.get(conversationId);
  if (!ctx || ctx.turns.length === 0) return null;

  const lines = [
    '',
    '---',
    'CONVERSATION CONTEXT (Session Recovery)',
    'The previous SDK session was lost. Below is a summary of the conversation so far.',
    'Use this as best-effort recovery context. Prefer explicit user instructions, repo-local files, and current filesystem state over stale transcript details.',
    'Preserve named decisions, files touched, open questions, and pending actions when continuing.',
    '---',
    '',
  ];

  // Phase 2C: Collect all files touched across all turns for structured summary
  const allFiles = new Map();
  for (const turn of ctx.turns) {
    if (turn.filesTouched) {
      for (const f of turn.filesTouched) {
        if (!allFiles.has(f.path)) allFiles.set(f.path, new Set());
        allFiles.get(f.path).add(f.tool);
      }
    }
  }

  if (allFiles.size > 0) {
    lines.push('## Files Touched This Session');
    for (const [path, tools] of allFiles) {
      lines.push(`- ${path} (${[...tools].join(', ')})`);
    }
    lines.push('');
  }

  lines.push('## Recent Exchange');
  lines.push('');

  for (const turn of ctx.turns) {
    if (turn.role === 'user') {
      lines.push(`[User]: ${turn.content}`);
    } else {
      lines.push(`[Assistant]: ${turn.content}`);
      if (turn.tools && turn.tools.length > 0) {
        for (const t of turn.tools) {
          const status = t.isError ? 'ERROR' : 'OK';
          lines.push(`  - Tool: ${t.name} [${status}]: ${t.result}`);
        }
      }
    }
    lines.push('');
  }

  lines.push('---');
  lines.push(`(${ctx.turns.length} messages recovered from session history)`);
  lines.push('Continue the conversation from where it left off.');
  lines.push('---');

  // Phase 2C: Cap summary size to prevent oversized system prompts
  const summary = lines.join('\n');
  if (summary.length > MAX_SUMMARY_CHARS) {
    // Truncate at last newline before the limit for clean output
    const truncated = summary.slice(0, MAX_SUMMARY_CHARS);
    const lastNewline = truncated.lastIndexOf('\n');
    return (lastNewline > 0 ? truncated.slice(0, lastNewline) : truncated) + '\n... (truncated)';
  }
  return summary;
}

/**
 * Synchronous escape hatch — exposed for callers that genuinely cannot await
 * (e.g. log-line builders running inside a synchronous code path). Returns the
 * legacy transcript rendering ONLY; never consults structured continuity.
 *
 * Prefer `buildContextSummary(conversationId)` (the async path) for normal use.
 *
 * @param {string} conversationId
 * @returns {string|null}
 */
export function buildContextSummarySync(conversationId) {
  return buildLegacyContextSummary(conversationId);
}

/**
 * Append a one-line source-of-truth reminder to a structured continuity render.
 * The hint instructs the model to prefer current filesystem state over the
 * (potentially stale) snapshot above. Short and unambiguous on purpose — the
 * formatter already emits its own preamble.
 *
 * @param {string} rendered
 * @returns {string}
 */
function appendSourceOfTruthHint(rendered) {
  return `${rendered}\n\nNote: prefer current filesystem/source-of-truth files over any stale continuity snapshot above.`;
}

/**
 * Clear context for a conversation (e.g., on explicit session reset).
 * Also deletes the disk file and cancels any pending debounce timer.
 */
export function clearContext(conversationId) {
  // A restart-time strict rejection is not absence. Re-probe on every clear
  // attempt so a repaired target is retryable, but never unlink the rejected
  // path or bytes while validation still fails.
  if (!contextMap.has(conversationId)) loadFromDisk(conversationId);
  throwIfLoadBlocked(conversationId);
  const current = contextMap.get(conversationId) || null;
  const strictOwnership =
    current &&
    (hasOwn(current, 'piMirror') ||
      hasOwn(current, 'piTransition') ||
      hasOwn(current, 'lineageReceipt'));
  let deleteDurabilityError = null;
  if (strictOwnership) {
    deleteDurabilityError = deleteStrictOwnedContext(conversationId, current);
  }
  if (!strictOwnership) deleteFromDisk(conversationId);
  forgetConversationContext(conversationId);
  if (deleteDurabilityError) throw deleteDurabilityError;
}

function forgetConversationContext(conversationId) {
  contextMap.delete(conversationId);
  _dirtySet.delete(conversationId);
  _dirtyVersions.delete(conversationId);
  _piDirtyBases.delete(conversationId);
  _recoverableSnapshotLinks.delete(conversationId);

  // Cancel pending debounce timer
  if (_debounceTimers.has(conversationId)) {
    clearTimeout(_debounceTimers.get(conversationId));
    _debounceTimers.delete(conversationId);
  }

  _blockedLoads.delete(conversationId);
  _lineageProofs.delete(conversationId);
}

/**
 * Check if context exists for a conversation.
 * Tries disk load if not in memory (lazy recovery after restart).
 */
export function hasContext(conversationId) {
  if (contextMap.has(conversationId) && contextMap.get(conversationId).turns.length > 0) {
    return true;
  }

  // Try loading from disk
  if (!contextMap.has(conversationId)) {
    const diskCtx = loadFromDisk(conversationId);
    if (diskCtx && diskCtx.turns.length > 0) {
      contextMap.set(conversationId, diskCtx);
      return true;
    }
  }

  return false;
}

/**
 * Flush all dirty contexts to disk immediately.
 * Call on graceful sidecar shutdown to ensure no data loss.
 */
export function flushAll() {
  for (const conversationId of [..._dirtySet]) {
    if (_debounceTimers.has(conversationId)) {
      clearTimeout(_debounceTimers.get(conversationId));
      _debounceTimers.delete(conversationId);
    }
    try {
      const pending = persistDirtyConversation(conversationId);
      if (pending && typeof pending.then === 'function') {
        pending.catch((error) => {
          console.warn(
            `[conversation-context] Failed to publish canonical context for ${conversationId}: ${error.message}`,
          );
        });
      }
    } catch (error) {
      console.warn(
        `[conversation-context] Failed to flush context for ${conversationId}: ${error.message}`,
      );
    }
  }
}

/**
 * Remove context files older than 7 days.
 * Call on sidecar startup to prevent unbounded disk usage.
 */
export function cleanupStaleFiles() {
  if (!_contextDir) return;

  try {
    if (!_fs.existsSync(_contextDir)) return;

    const files = _fs.readdirSync(_contextDir);
    const now = Date.now();

    for (const file of files) {
      if (!file.endsWith('.json')) continue;

      const filePath = join(_contextDir, file);
      try {
        const stat = _fs.statSync(filePath);
        if (now - stat.mtimeMs > STALE_FILE_MAX_AGE_MS) {
          const conversationId = file.slice(0, -'.json'.length);
          if (!SAFE_DURABLE_ID.test(conversationId)) {
            _fs.unlinkSync(filePath);
            continue;
          }

          let current = contextMap.get(conversationId) || null;
          if (!current) {
            current = loadFromDisk(conversationId);
            if (current) contextMap.set(conversationId, current);
          }
          throwIfLoadBlocked(conversationId);

          const strictOwnership =
            current &&
            (hasOwn(current, 'piMirror') ||
              hasOwn(current, 'piTransition') ||
              hasOwn(current, 'lineageReceipt'));
          if (!strictOwnership) {
            _fs.unlinkSync(filePath);
            forgetConversationContext(conversationId);
            continue;
          }

          const deleteDurabilityError = deleteStrictOwnedContext(
            conversationId,
            current,
            { allowStaleTimestampDrift: true },
          );
          // The exact owned inode was verified and unlinked. Converge every
          // in-memory proof only after that succeeds so later lineage
          // recreation starts from verified absence; raced replacements keep
          // their proof and remain mutation-blocked.
          forgetConversationContext(conversationId);
          if (deleteDurabilityError) throw deleteDurabilityError;
        }
      } catch (err) {
        console.warn(`[conversation-context] Failed to check/remove stale file ${file}: ${err.message}`);
      }
    }
  } catch (err) {
    console.warn(`[conversation-context] Failed to cleanup stale files: ${err.message}`);
  }
}

/**
 * Get the raw context object for a conversation.
 * Used by Pi session manager for cross-engine context injection (IMPL-006).
 * Returns null if no context exists.
 *
 * @param {string} conversationId
 * @returns {{ turns: Array }|null}
 */
/**
 * Get conversation turns for a given ID. Returns the turns array or null.
 * @param {string} conversationId
 * @returns {Array|null}
 */
export function getContextTurns(conversationId) {
  const ctx = _getContext(conversationId);
  return ctx?.turns?.length > 0 ? ctx.turns : null;
}

function sameFileIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameFileState(left, right) {
  return (
    sameFileIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function assertStrictContextDirectory(contextDir) {
  if (!contextDir) {
    throw new Error('PI_CONTEXT_UNAVAILABLE: conversation context is not configured');
  }
  const identity = lstatOrNull(contextDir);
  if (!identity || !identity.isDirectory() || identity.isSymbolicLink()) {
    throw new Error('UNSAFE_PI_CONTEXT: context parent must be a real directory');
  }
  return identity;
}

function ensureStrictContextDirectory(contextDir) {
  if (!contextDir) {
    throw new Error('PI_CONTEXT_UNAVAILABLE: conversation context is not configured');
  }
  if (!lstatOrNull(contextDir)) {
    mkdirSync(contextDir, { recursive: true, mode: 0o700 });
  }
  return assertStrictContextDirectory(contextDir);
}

function assertStrictRegularFile(identity, label) {
  if (
    !identity ||
    !identity.isFile() ||
    identity.isSymbolicLink() ||
    identity.nlink !== 1
  ) {
    throw new Error(`UNSAFE_PI_CONTEXT: ${label} must be one regular, unlinked file`);
  }
}

function isUnsupportedWindowsDirectoryFsync(error) {
  return process.platform === 'win32' && error?.code === 'EPERM';
}

function fsyncDirectory(path) {
  const pathBefore = assertStrictContextDirectory(path);
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const openedBefore = _snapshotFs.fstatSync(fd);
    if (
      !openedBefore.isDirectory() ||
      !sameFileIdentity(pathBefore, openedBefore)
    ) {
      throw new Error(
        'PI_CONTEXT_RACE: opened context parent must remain the same directory',
      );
    }
    try {
      _snapshotFs.fsyncSync(fd);
    } catch (error) {
      if (!isUnsupportedWindowsDirectoryFsync(error)) throw error;
    }
    const openedAfter = _snapshotFs.fstatSync(fd);
    const pathAfter = assertStrictContextDirectory(path);
    if (
      !openedAfter.isDirectory() ||
      !sameFileIdentity(openedBefore, openedAfter) ||
      !sameFileIdentity(pathBefore, pathAfter)
    ) {
      throw new Error('PI_CONTEXT_RACE: context parent changed during directory fsync');
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function removeOwnedSnapshotTemp(tempPath, expectedIdentity) {
  try {
    const current = lstatSync(tempPath);
    if (
      sameFileIdentity(current, expectedIdentity) &&
      current.isFile() &&
      !current.isSymbolicLink() &&
      current.nlink === 1
    ) {
      unlinkSync(tempPath);
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('[conversation-context] Failed to remove owned snapshot temp');
    }
  }
}

function rememberRecoverableSnapshotLink({
  conversationId,
  contextDir,
  finalPath,
  tempPath,
  tempIdentity,
  parentIdentity,
  bytes,
  requirePiMirror,
}) {
  try {
    const currentParent = assertStrictContextDirectory(contextDir);
    const finalIdentity = lstatSync(finalPath);
    const currentTempIdentity = lstatSync(tempPath);
    if (
      !sameFileIdentity(currentParent, parentIdentity) ||
      !finalIdentity.isFile() ||
      finalIdentity.isSymbolicLink() ||
      finalIdentity.nlink !== 2 ||
      !currentTempIdentity.isFile() ||
      currentTempIdentity.isSymbolicLink() ||
      currentTempIdentity.nlink !== 2 ||
      !sameFileIdentity(finalIdentity, currentTempIdentity) ||
      !sameFileIdentity(finalIdentity, tempIdentity) ||
      finalIdentity.size !== bytes.length
    ) {
      return false;
    }
    _recoverableSnapshotLinks.set(conversationId, {
      finalPath,
      tempPath,
      identity: finalIdentity,
      parentIdentity: currentParent,
      bytes: Buffer.from(bytes),
      requirePiMirror,
    });
    return true;
  } catch {
    return false;
  }
}

function adoptRecoverableSnapshotLink({
  conversationId,
  finalPath,
  contextDir,
  dirtyBase,
}) {
  const recovery = _recoverableSnapshotLinks.get(conversationId);
  if (!recovery || dirtyBase.existed) return false;
  const currentParent = assertStrictContextDirectory(contextDir);
  const finalIdentity = lstatOrNull(finalPath);
  const tempIdentity = lstatOrNull(recovery.tempPath);
  if (
    recovery.finalPath !== finalPath ||
    !sameFileIdentity(currentParent, dirtyBase.parentIdentity) ||
    !sameFileIdentity(currentParent, recovery.parentIdentity) ||
    !finalIdentity ||
    !finalIdentity.isFile() ||
    finalIdentity.isSymbolicLink() ||
    finalIdentity.nlink !== 2 ||
    !tempIdentity ||
    !tempIdentity.isFile() ||
    tempIdentity.isSymbolicLink() ||
    tempIdentity.nlink !== 2 ||
    !sameFileState(finalIdentity, recovery.identity) ||
    !sameFileIdentity(tempIdentity, recovery.identity)
  ) {
    _recoverableSnapshotLinks.delete(conversationId);
    return false;
  }

  _snapshotFs.unlinkSync(recovery.tempPath);
  let record;
  try {
    record = readStrictContextRecordSync({
      finalPath,
      contextDir,
      requirePiMirror: recovery.requirePiMirror,
    });
    if (
      !sameFileIdentity(record.identity, recovery.identity) ||
      !sameFileIdentity(record.parentIdentity, recovery.parentIdentity) ||
      !record.bytes.equals(recovery.bytes)
    ) {
      throw new Error('PI_CONTEXT_RACE: recoverable publication bytes changed');
    }
  } catch (error) {
    _recoverableSnapshotLinks.delete(conversationId);
    throw error;
  }

  const adoptedProof = publicationProofFromRecord(record);
  Object.assign(dirtyBase, adoptedProof);
  _piDirtyBases.set(conversationId, dirtyBase);
  _recoverableSnapshotLinks.delete(conversationId);
  // The exact published final is now the adopted preimage. Retain that proof
  // even if directory durability fails so another same-process retry remains
  // safe and cannot overwrite an unknown target.
  fsyncDirectory(contextDir);
  return true;
}

function cleanupRecoverableSnapshotLink(finalPath, contextDir) {
  const finalIdentity = lstatOrNull(finalPath);
  if (
    !finalIdentity ||
    !finalIdentity.isFile() ||
    finalIdentity.isSymbolicLink() ||
    finalIdentity.nlink !== 2
  ) {
    return;
  }
  const filename = basename(finalPath);
  if (!filename.endsWith('.json')) return;
  const conversationId = filename.slice(0, -'.json'.length);
  const pattern = new RegExp(
    `^\\.${escapeRegExp(conversationId)}\\.([1-9]\\d*)\\.([a-zA-Z0-9-]+)\\.snapshot\\.tmp$`,
  );
  const candidates = readdirSync(contextDir)
    .filter((entry) => pattern.test(entry))
    .sort()
    .slice(0, MAX_SNAPSHOT_STALE_TEMP_CANDIDATES);
  for (const entry of candidates) {
    const match = pattern.exec(entry);
    if (!match) continue;
    const ownerPid = Number(match[1]);
    if (
      !Number.isSafeInteger(ownerPid) ||
      (ownerPid !== process.pid && processIsAlive(ownerPid))
    ) {
      continue;
    }
    const tempPath = join(contextDir, entry);
    try {
      const tempIdentity = lstatSync(tempPath);
      if (
        !tempIdentity.isFile() ||
        tempIdentity.isSymbolicLink() ||
        tempIdentity.nlink !== 2 ||
        !sameFileIdentity(tempIdentity, finalIdentity)
      ) {
        continue;
      }
      unlinkSync(tempPath);
      fsyncDirectory(contextDir);
      return;
    } catch {
      // Unknown or swapped candidates remain fail-closed.
    }
  }
}

function readStrictContextRecordSync({
  finalPath,
  contextDir,
  requirePiMirror = true,
  allowEmpty = false,
  allowMissing = false,
  validateCanonical = true,
}) {
  const parentBefore = assertStrictContextDirectory(contextDir);
  cleanupRecoverableSnapshotLink(finalPath, contextDir);
  const pathBefore = lstatOrNull(finalPath);
  if (!pathBefore) {
    if (!allowMissing) {
      throw new Error('PI_CONTEXT_MISSING: conversation context is absent');
    }
    const parentAfter = assertStrictContextDirectory(contextDir);
    if (
      !sameFileIdentity(parentBefore, parentAfter) ||
      lstatOrNull(finalPath) !== null
    ) {
      throw new Error('PI_CONTEXT_RACE: context parent or absence changed during read');
    }
    return null;
  }
  assertStrictRegularFile(pathBefore, 'context target');
  if (pathBefore.size === 0) {
    throw new Error('INVALID_PI_CONTEXT: conversation context is empty');
  }
  if (pathBefore.size > MAX_CONTEXT_FILE_BYTES) {
    throw new Error('INVALID_PI_CONTEXT: conversation context size is too large');
  }

  let fd;
  try {
    const noFollow = fsConstants.O_NOFOLLOW || 0;
    fd = openSync(finalPath, fsConstants.O_RDONLY | noFollow);
    const openedBefore = fstatSync(fd);
    assertStrictRegularFile(openedBefore, 'opened context');
    if (!sameFileState(pathBefore, openedBefore)) {
      throw new Error('PI_CONTEXT_RACE: context identity changed before open');
    }
    const bytes = Buffer.alloc(openedBefore.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== bytes.length) {
      throw new Error('PI_CONTEXT_RACE: short read from conversation context');
    }
    const openedAfter = fstatSync(fd);
    if (!sameFileState(openedBefore, openedAfter)) {
      throw new Error('PI_CONTEXT_RACE: context identity, size, or time changed during read');
    }
    const pathAfter = lstatSync(finalPath);
    assertStrictRegularFile(pathAfter, 'context target');
    if (!sameFileState(openedAfter, pathAfter)) {
      throw new Error('PI_CONTEXT_RACE: context path identity changed after read');
    }
    const parentAfter = assertStrictContextDirectory(contextDir);
    if (!sameFileIdentity(parentBefore, parentAfter)) {
      throw new Error('PI_CONTEXT_RACE: context parent identity changed during read');
    }
    let context;
    try {
      context = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      throw new Error('CORRUPT_PI_CONTEXT: conversation context contains invalid JSON', {
        cause: error,
      });
    }
    if (validateCanonical) {
      assertCanonicalContext(context, { requirePiMirror, allowEmpty });
    }
    return {
      context,
      bytes,
      identity: openedAfter,
      parentIdentity: parentAfter,
    };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function publicationProofFromRecord(record) {
  return {
    existed: true,
    parentIdentity: record.parentIdentity,
    identity: record.identity,
    bytes: Buffer.from(record.bytes),
  };
}

function assertPublicationPreimage({
  conversationId,
  contextDir,
  finalPath,
  dirtyBase,
}) {
  const parent = assertStrictContextDirectory(contextDir);
  if (!sameFileIdentity(parent, dirtyBase.parentIdentity)) {
    throw new Error('PI_CONTEXT_RACE: context parent identity changed before publish');
  }
  if (!dirtyBase.existed) {
    adoptRecoverableSnapshotLink({
      conversationId,
      finalPath,
      contextDir,
      dirtyBase,
    });
  }
  if (!dirtyBase.existed) {
    if (lstatOrNull(finalPath)) {
      throw new Error('PI_CONTEXT_RACE: unexpected context target appeared before publish');
    }
    return;
  }
  const current = readStrictContextRecordSync({
    finalPath,
    contextDir,
    requirePiMirror: false,
    allowEmpty: true,
    validateCanonical: false,
  });
  validateStrictLoadContext(current.context, conversationId);
  if (
    !sameFileState(current.identity, dirtyBase.identity) ||
    !sameFileIdentity(current.parentIdentity, dirtyBase.parentIdentity) ||
    !current.bytes.equals(dirtyBase.bytes)
  ) {
    throw new Error('PI_CONTEXT_RACE: context target changed since Pi commit');
  }
  const immediatelyBeforeRename = lstatSync(finalPath);
  if (!sameFileState(immediatelyBeforeRename, dirtyBase.identity)) {
    throw new Error('PI_CONTEXT_RACE: context target changed immediately before publish');
  }
}

function runPublicationStage(onStage, stage, paths, continuation) {
  if (!onStage) return continuation();
  const result = onStage(stage, paths);
  if (result && typeof result.then === 'function') {
    return Promise.resolve(result).then(continuation);
  }
  return continuation();
}

function publishCanonicalContextAtomically({
  conversationId,
  context,
  contextDir,
  finalPath,
  dirtyBase,
  onStage,
}) {
  assertCanonicalContext(context);
  if (!hasOwn(context, 'piMirror') && !hasOwn(context, 'piTransition')) {
    throw new Error('INVALID_PI_CONTEXT: strict persistence ownership is missing');
  }
  const requirePiMirror = hasOwn(context, 'piMirror');
  const parentIdentity = assertStrictContextDirectory(contextDir);
  if (!sameFileIdentity(parentIdentity, dirtyBase.parentIdentity)) {
    throw new Error('PI_CONTEXT_RACE: context parent identity changed before staging');
  }

  const serialized = JSON.stringify(context);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_CONTEXT_FILE_BYTES) {
    throw new Error('INVALID_PI_CONTEXT: conversation context is too large');
  }
  const tempPath = join(
    contextDir,
    `.${conversationId}.${process.pid}.${randomUUID()}.snapshot.tmp`,
  );
  let fd;
  let tempIdentity;
  let stagingError = null;
  try {
    const noFollow = fsConstants.O_NOFOLLOW || 0;
    fd = openSync(
      tempPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );
    // Capture an owned path identity immediately so every later write/fsync/
    // fstat/close failure can remove only this exact O_EXCL-created temp.
    tempIdentity = lstatSync(tempPath);
    assertStrictRegularFile(tempIdentity, 'snapshot temp');
    const openedIdentity = _snapshotFs.fstatSync(fd);
    assertStrictRegularFile(openedIdentity, 'opened snapshot temp');
    if (!sameFileState(tempIdentity, openedIdentity)) {
      throw new Error('PI_CONTEXT_RACE: snapshot temp identity changed after open');
    }
    tempIdentity = openedIdentity;
    _snapshotFs.writeFileSync(fd, serialized, 'utf8');
    _snapshotFs.fsyncSync(fd);
    const flushedIdentity = _snapshotFs.fstatSync(fd);
    if (
      !sameFileIdentity(tempIdentity, flushedIdentity) ||
      flushedIdentity.size !== Buffer.byteLength(serialized, 'utf8')
    ) {
      throw new Error('PI_CONTEXT_RACE: snapshot temp identity changed during flush');
    }
    tempIdentity = flushedIdentity;
  } catch (error) {
    stagingError = error;
  } finally {
    if (fd !== undefined) {
      try {
        _snapshotFs.closeSync(fd);
      } catch (error) {
        if (!stagingError) stagingError = error;
        try {
          closeSync(fd);
        } catch {
          // The owned path is still safe to unlink even if close remains failed.
        }
      }
    }
  }
  if (stagingError) {
    if (tempIdentity) removeOwnedSnapshotTemp(tempPath, tempIdentity);
    throw stagingError;
  }

  const paths = { tempPath, finalPath };
  const verifyPublication = (adoptedIdentity) => {
    const verified = readStrictContextRecordSync({
      finalPath,
      contextDir,
      requirePiMirror,
    });
    if (
      !sameFileIdentity(verified.identity, adoptedIdentity) ||
      !verified.bytes.equals(Buffer.from(serialized, 'utf8'))
    ) {
      throw new Error('PI_CONTEXT_RACE: published context bytes changed');
    }
    if (!sameFileIdentity(verified.parentIdentity, parentIdentity)) {
      throw new Error('PI_CONTEXT_RACE: context parent identity changed after publish');
    }
  };
  const publish = () => {
    const stagedIdentity = lstatSync(tempPath);
    if (!sameFileState(stagedIdentity, tempIdentity)) {
      throw new Error('PI_CONTEXT_RACE: snapshot temp identity changed');
    }
    assertStrictRegularFile(stagedIdentity, 'snapshot temp');
    const currentParent = assertStrictContextDirectory(contextDir);
    if (!sameFileIdentity(currentParent, parentIdentity)) {
      throw new Error('PI_CONTEXT_RACE: context parent identity changed');
    }
    assertPublicationPreimage({
      conversationId,
      contextDir,
      finalPath,
      dirtyBase,
    });

    if (dirtyBase.existed) {
      renameSync(tempPath, finalPath);
    } else {
      // link(2) is the portable same-filesystem no-clobber primitive: if a
      // target appears after the absence proof, EEXIST wins instead of
      // rename(2) silently overwriting foreign bytes.
      linkSync(tempPath, finalPath);
      try {
        _snapshotFs.unlinkSync(tempPath);
      } catch (error) {
        const linkedFinal = lstatOrNull(finalPath);
        if (linkedFinal && sameFileIdentity(linkedFinal, tempIdentity)) {
          try {
            _snapshotFs.unlinkSync(finalPath);
            fsyncDirectory(contextDir);
          } catch {
            rememberRecoverableSnapshotLink({
              conversationId,
              contextDir,
              finalPath,
              tempPath,
              tempIdentity,
              parentIdentity,
              bytes: Buffer.from(serialized, 'utf8'),
              requirePiMirror,
            });
          }
        }
        throw error;
      }
    }
    const adoptedIdentity = lstatSync(finalPath);
    assertStrictRegularFile(adoptedIdentity, 'published context');
    if (
      !sameFileIdentity(adoptedIdentity, tempIdentity) ||
      adoptedIdentity.size !== Buffer.byteLength(serialized, 'utf8')
    ) {
      throw new Error('PI_CONTEXT_RACE: published context identity changed after rename');
    }
    _piDirtyBases.set(conversationId, {
      existed: true,
      parentIdentity: assertStrictContextDirectory(contextDir),
      identity: adoptedIdentity,
      bytes: Buffer.from(serialized, 'utf8'),
      verifyOnNextMutation: true,
    });
    _recoverableSnapshotLinks.delete(conversationId);
    return runPublicationStage(onStage, 'snapshotRenamed', paths, () => {
      fsyncDirectory(contextDir);
      return runPublicationStage(onStage, 'snapshotPublished', paths, () => {
        verifyPublication(adoptedIdentity);
      });
    });
  };

  let result;
  try {
    result = runPublicationStage(onStage, 'snapshotTempFlushed', paths, publish);
  } catch (error) {
    if (tempIdentity) removeOwnedSnapshotTemp(tempPath, tempIdentity);
    throw error;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(() => {
      if (tempIdentity) removeOwnedSnapshotTemp(tempPath, tempIdentity);
    });
  }
  if (tempIdentity) removeOwnedSnapshotTemp(tempPath, tempIdentity);
  return null;
}

function persistDirtyConversation(conversationId, { onStage = null } = {}) {
  throwIfLoadBlocked(conversationId);
  if (!_dirtySet.has(conversationId)) return null;
  const context = contextMap.get(conversationId);
  if (!context) return null;
  const dirtyVersion = _dirtyVersions.get(conversationId) || 0;

  if (!hasOwn(context, 'piMirror') && !hasOwn(context, 'piTransition')) {
    if (writeToDisk(conversationId) && _dirtyVersions.get(conversationId) === dirtyVersion) {
      _dirtySet.delete(conversationId);
      _dirtyVersions.delete(conversationId);
      _piDirtyBases.delete(conversationId);
    }
    return null;
  }

  const currentPublisher = _canonicalPublishers.get(conversationId);
  if (currentPublisher) return currentPublisher;
  const dirtyBase = _piDirtyBases.get(conversationId);
  if (!dirtyBase) {
    return Promise.reject(
      new Error('INVALID_PI_CONTEXT: canonical dirty-base proof is missing'),
    );
  }
  const contextDir = _contextDir;
  const finalPath = getDiskPath(conversationId);
  let publisher;
  try {
    publisher = publishCanonicalContextAtomically({
      conversationId,
      context,
      contextDir,
      finalPath,
      dirtyBase,
      onStage,
    });
  } catch (error) {
    throw error;
  }
  if (!publisher || typeof publisher.then !== 'function') {
    if (_dirtyVersions.get(conversationId) === dirtyVersion) {
      _dirtySet.delete(conversationId);
      _dirtyVersions.delete(conversationId);
    }
    return null;
  }
  let tracked;
  tracked = publisher
    .then(() => {
      if (_dirtyVersions.get(conversationId) === dirtyVersion) {
        _dirtySet.delete(conversationId);
        _dirtyVersions.delete(conversationId);
      }
    })
    .finally(() => {
      if (_canonicalPublishers.get(conversationId) === tracked) {
        _canonicalPublishers.delete(conversationId);
      }
    });
  // Timer/flush callers attach their own logging handler; this immediate noop
  // prevents a fast rejection from becoming process-level unhandled state.
  tracked.catch(() => {});
  _canonicalPublishers.set(conversationId, tracked);
  return tracked;
}

async function coordinatePendingPublisher(conversationId) {
  const pending = _canonicalPublishers.get(conversationId);
  if (!pending) return;
  try {
    await pending;
  } catch {
    // Exact proof and dirty state are deliberately retained for this retry.
  }
}

async function readStrictContextFile({
  finalPath,
  contextDir,
  onStage,
  requirePiMirror = true,
}) {
  const parentBefore = assertStrictContextDirectory(contextDir);
  cleanupRecoverableSnapshotLink(finalPath, contextDir);
  const pathBefore = lstatOrNull(finalPath);
  if (!pathBefore) throw new Error('PI_CONTEXT_MISSING: conversation context is absent');
  assertStrictRegularFile(pathBefore, 'context target');
  if (pathBefore.size === 0) {
    throw new Error('INVALID_PI_CONTEXT: conversation context is empty');
  }
  if (pathBefore.size > MAX_CONTEXT_FILE_BYTES) {
    throw new Error('INVALID_PI_CONTEXT: conversation context size is too large');
  }

  await onStage?.('afterSnapshotPathStat', { finalPath });
  let fd;
  try {
    const noFollow = fsConstants.O_NOFOLLOW || 0;
    fd = openSync(finalPath, fsConstants.O_RDONLY | noFollow);
    const openedBefore = fstatSync(fd);
    assertStrictRegularFile(openedBefore, 'opened context');
    if (!sameFileState(pathBefore, openedBefore)) {
      throw new Error('PI_CONTEXT_RACE: context identity changed before open');
    }
    await onStage?.('afterSnapshotOpen', { finalPath, fd });

    const bytes = Buffer.alloc(pathBefore.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== bytes.length) {
      throw new Error('PI_CONTEXT_RACE: short read from conversation context');
    }
    await onStage?.('afterSnapshotRead', { finalPath, fd });

    const openedAfter = fstatSync(fd);
    if (!sameFileState(openedBefore, openedAfter)) {
      throw new Error('PI_CONTEXT_RACE: context identity, size, or time changed during read');
    }
    const pathAfter = lstatSync(finalPath);
    assertStrictRegularFile(pathAfter, 'context target');
    if (!sameFileState(openedAfter, pathAfter)) {
      throw new Error('PI_CONTEXT_RACE: context path identity changed after read');
    }
    const parentAfter = assertStrictContextDirectory(contextDir);
    if (!sameFileIdentity(parentBefore, parentAfter)) {
      throw new Error('PI_CONTEXT_RACE: context parent identity changed during read');
    }

    let parsed;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      throw new Error('CORRUPT_PI_CONTEXT: conversation context contains invalid JSON', {
        cause: error,
      });
    }
    assertCanonicalContext(parsed, { requirePiMirror });
    return parsed;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readStrictContextFileSync({
  finalPath,
  contextDir,
  requirePiMirror = true,
}) {
  const parentBefore = assertStrictContextDirectory(contextDir);
  cleanupRecoverableSnapshotLink(finalPath, contextDir);
  const pathBefore = lstatOrNull(finalPath);
  if (!pathBefore) throw new Error('PI_CONTEXT_MISSING: conversation context is absent');
  assertStrictRegularFile(pathBefore, 'context target');
  if (pathBefore.size === 0) {
    throw new Error('INVALID_PI_CONTEXT: conversation context is empty');
  }
  if (pathBefore.size > MAX_CONTEXT_FILE_BYTES) {
    throw new Error('INVALID_PI_CONTEXT: conversation context size is too large');
  }

  let fd;
  try {
    const noFollow = fsConstants.O_NOFOLLOW || 0;
    fd = openSync(finalPath, fsConstants.O_RDONLY | noFollow);
    const openedBefore = fstatSync(fd);
    assertStrictRegularFile(openedBefore, 'opened context');
    if (!sameFileState(pathBefore, openedBefore)) {
      throw new Error('PI_CONTEXT_RACE: context identity changed before open');
    }

    const bytes = Buffer.alloc(pathBefore.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== bytes.length) {
      throw new Error('PI_CONTEXT_RACE: short read from conversation context');
    }

    const openedAfter = fstatSync(fd);
    if (!sameFileState(openedBefore, openedAfter)) {
      throw new Error('PI_CONTEXT_RACE: context identity, size, or time changed during read');
    }
    const pathAfter = lstatSync(finalPath);
    assertStrictRegularFile(pathAfter, 'context target');
    if (!sameFileState(openedAfter, pathAfter)) {
      throw new Error('PI_CONTEXT_RACE: context path identity changed after read');
    }
    const parentAfter = assertStrictContextDirectory(contextDir);
    if (!sameFileIdentity(parentBefore, parentAfter)) {
      throw new Error('PI_CONTEXT_RACE: context parent identity changed during read');
    }

    let parsed;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      throw new Error('CORRUPT_PI_CONTEXT: conversation context contains invalid JSON', {
        cause: error,
      });
    }
    assertCanonicalContext(parsed, { requirePiMirror });
    return parsed;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

/**
 * Strictly snapshot canonical Pi context for a project switch.
 *
 * PRECONDITION: the caller owns the Pi conversation lock and the Task 8C query
 * lease for `conversationId`. This function intentionally does not introduce a
 * competing lock. It cancels the pending debounce, atomically publishes dirty
 * in-memory Pi state, then performs a descriptor-based, no-follow verified read.
 */
export async function snapshotPiConversationContext(
  conversationId,
  { expectedRuntimeSessionId, onStage } = {},
) {
  assertSafeConversationId(conversationId);
  assertRuntimeSessionId(expectedRuntimeSessionId, 'expected runtime session id');
  const contextDir = _contextDir;
  cancelPendingWrite(conversationId);
  await coordinatePendingPublisher(conversationId);
  const parentIdentity = assertStrictContextDirectory(contextDir);
  const finalPath = join(contextDir, `${conversationId}.json`);

  const inMemory = contextMap.get(conversationId) || null;
  if (inMemory) {
    assertCanonicalContext(inMemory, { requirePiMirror: true });
    if (inMemory.piMirror.runtimeSessionId !== expectedRuntimeSessionId) {
      throw new Error('INVALID_PI_CONTEXT: expected runtime session id does not match');
    }
  }

  if (_dirtySet.has(conversationId)) {
    await persistDirtyConversation(conversationId, { onStage });
  }

  const currentParent = assertStrictContextDirectory(contextDir);
  if (!sameFileIdentity(currentParent, parentIdentity)) {
    throw new Error('PI_CONTEXT_RACE: context parent identity changed before snapshot');
  }
  const stored = await readStrictContextFile({ finalPath, contextDir, onStage });
  if (stored.piMirror.runtimeSessionId !== expectedRuntimeSessionId) {
    throw new Error('INVALID_PI_CONTEXT: expected runtime session id does not match');
  }
  return deepFreeze(buildStrictMirrorSnapshot(
    stored.turns,
    stored.piMirror.runtimeSessionId,
    hasOwn(stored.piMirror, 'latestProjectSwitchTransition')
      ? stored.piMirror.latestProjectSwitchTransition
      : null,
  ));
}

export function snapshotPiConversationContextSync(
  conversationId,
  { expectedRuntimeSessionId } = {},
) {
  assertSafeConversationId(conversationId);
  assertRuntimeSessionId(expectedRuntimeSessionId, 'expected runtime session id');
  const contextDir = _contextDir;
  const pending = _canonicalPublishers.get(conversationId);
  if (pending || _dirtySet.has(conversationId)) {
    throw new Error('INVALID_PI_CONTEXT: conversation context has a pending strict mutation');
  }

  const inMemory = contextMap.get(conversationId) || null;
  if (inMemory) {
    assertCanonicalContext(inMemory, { requirePiMirror: true });
    if (inMemory.piMirror.runtimeSessionId !== expectedRuntimeSessionId) {
      throw new Error('INVALID_PI_CONTEXT: expected runtime session id does not match');
    }
  }

  const finalPath = join(contextDir, `${conversationId}.json`);
  const currentParent = assertStrictContextDirectory(contextDir);
  const stored = readStrictContextFileSync({ finalPath, contextDir });
  if (!sameFileIdentity(currentParent, assertStrictContextDirectory(contextDir))) {
    throw new Error('PI_CONTEXT_RACE: context parent identity changed before snapshot');
  }
  if (stored.piMirror.runtimeSessionId !== expectedRuntimeSessionId) {
    throw new Error('INVALID_PI_CONTEXT: expected runtime session id does not match');
  }
  return deepFreeze(buildStrictMirrorSnapshot(
    stored.turns,
    stored.piMirror.runtimeSessionId,
    hasOwn(stored.piMirror, 'latestProjectSwitchTransition')
      ? stored.piMirror.latestProjectSwitchTransition
      : null,
  ));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function cleanupStaleSeedTemps({
  contextDir,
  conversationId,
  finalPath,
  serializedExpected,
}) {
  const pattern = new RegExp(
    `^\\.${escapeRegExp(conversationId)}\\.([1-9]\\d*)\\.([a-zA-Z0-9-]+)\\.seed\\.tmp$`,
  );
  let finalIdentity = null;
  try {
    finalIdentity = lstatSync(finalPath);
    if (!finalIdentity.isFile() || finalIdentity.isSymbolicLink()) return;
  } catch (error) {
    if (error?.code !== 'ENOENT') return;
  }
  let removed = false;
  const candidates = readdirSync(contextDir)
    .filter((entry) => pattern.test(entry))
    .sort()
    .slice(0, MAX_LINEAGE_STALE_TEMP_CANDIDATES);
  for (const entry of candidates) {
    const match = pattern.exec(entry);
    const tempPath = join(contextDir, entry);
    try {
      const ownerPid = Number(match[1]);
      if (!Number.isSafeInteger(ownerPid) || processIsAlive(ownerPid)) continue;
      const identity = lstatSync(tempPath);
      if (!identity.isFile() || identity.isSymbolicLink()) continue;
      if (readFileSync(tempPath, 'utf8') !== serializedExpected) continue;
      if (
        finalIdentity &&
        (identity.dev !== finalIdentity.dev || identity.ino !== finalIdentity.ino)
      ) {
        continue;
      }
      const current = lstatSync(tempPath);
      if (
        current.dev !== identity.dev ||
        current.ino !== identity.ino ||
        !current.isFile() ||
        current.isSymbolicLink()
      ) {
        continue;
      }
      unlinkSync(tempPath);
      removed = true;
    } catch {
      // Unknown, malformed, or swapped paths are not ours to remove.
    }
  }
  if (!removed) return;
  let dirFd;
  try {
    dirFd = openSync(contextDir, 'r');
    fsyncSync(dirFd);
  } finally {
    if (dirFd !== undefined) closeSync(dirFd);
  }
}

/**
 * Atomically publish a complete lineage transcript as conversation context.
 * This strict path is intentionally separate from the normal debounced,
 * best-effort accumulator: lineage preparation must either publish the whole
 * bounded transcript or leave no final target context.
 *
 * @param {string} conversationId
 * @param {Array<{role: 'user'|'assistant', content: string}>} turns
 * @param {{ attemptId: string, allowExisting?: boolean, allowMutableExisting?: boolean, lineageReceipt: object, onStage?: Function }} options
 * @returns {Promise<'published'|'existing'>}
 */
export async function persistConversationSeed(
  conversationId,
  turns,
  {
    attemptId,
    allowExisting = false,
    allowMutableExisting = false,
    lineageReceipt,
    onStage,
  } = {},
) {
  if (!conversationId || /[\/\\]|\.\./.test(conversationId)) {
    throw new Error('INVALID_LINEAGE_TARGET: invalid conversation id');
  }
  if (!attemptId || typeof attemptId !== 'string') {
    throw new Error('INVALID_LINEAGE_TARGET: attempt id is required');
  }
  if (!lineageReceipt || typeof lineageReceipt !== 'object' || Array.isArray(lineageReceipt)) {
    throw new Error('INVALID_LINEAGE_TARGET: lineage receipt is required');
  }
  const contextDir =
    _contextDir ||
    (process.env.ORION_APP_DATA_DIR
      ? join(process.env.ORION_APP_DATA_DIR, 'context')
      : null);
  if (!contextDir) {
    throw new Error('LINEAGE_UNAVAILABLE: conversation context is not configured');
  }
  const finalPath = join(contextDir, `${conversationId}.json`);
  const tempPath = join(
    contextDir,
    `.${conversationId}.${process.pid}.${attemptId}.seed.tmp`,
  );
  const expected = { turns, lineageReceipt };
  const serializedExpected = `${JSON.stringify(expected)}\n`;
  assertLineageSeedContext(expected);
  assertProductionLineageReceipt(lineageReceipt, turns, conversationId);
  const assertNoPendingMutation = () => {
    if (_dirtySet.has(conversationId) || _canonicalPublishers.has(conversationId)) {
      throw new Error(
        'CORRUPT_LINEAGE_TARGET: conversation context has a pending strict mutation',
      );
    }
  };
  assertNoPendingMutation();
  const validateExisting = (existing) => {
    if (!allowMutableExisting) {
      if (!sameJsonValue(existing, expected)) {
        throw new Error('INVALID_PI_CONTEXT: immutable lineage seed changed');
      }
      return turns.length;
    }
    return validateMutableLineageContext(
      existing,
      turns,
      lineageReceipt,
      conversationId,
    ).retainedLineageTurnCount;
  };
  const readExistingRecord = (allowMissing) => {
    try {
      return readStrictContextRecordSync({
        finalPath,
        contextDir,
        requirePiMirror: false,
        allowEmpty: true,
        allowMissing,
        validateCanonical: false,
      });
    } catch (error) {
      throw new Error('CORRUPT_LINEAGE_TARGET: conversation context is corrupt', {
        cause: error,
      });
    }
  };
  mkdirSync(contextDir, { recursive: true });
  const seedParentIdentity = ensureStrictContextDirectory(contextDir);
  cleanupStaleSeedTemps({
    contextDir,
    conversationId,
    finalPath,
    serializedExpected,
  });

  const initialExistingRecord = readExistingRecord(true);
  assertRetainedPublicationProof(conversationId, initialExistingRecord);
  if (initialExistingRecord) {
    if (!allowExisting) {
      throw new Error('CORRUPT_LINEAGE_TARGET: conversation context already exists');
    }
    let retainedLineageTurnCount;
    try {
      retainedLineageTurnCount = validateExisting(initialExistingRecord.context);
    } catch (error) {
      throw new Error('CORRUPT_LINEAGE_TARGET: conversation context already exists', {
        cause: error,
      });
    }
    const existing = initialExistingRecord.context;
    rememberLineageProof(
      conversationId,
      turns,
      lineageReceipt,
      retainedLineageTurnCount,
      initialExistingRecord,
    );
    _blockedLoads.delete(conversationId);
    contextMap.set(conversationId, existing);
    return 'existing';
  }

  let fd;
  let tempIdentity;
  try {
    fd = openSync(tempPath, 'wx', 0o600);
    tempIdentity = fstatSync(fd);
    writeFileSync(fd, serializedExpected);
    fsyncSync(fd);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }

  try {
    await onStage?.('seedStaged', { tempPath, finalPath });
    const stagedIdentity = lstatSync(tempPath);
    if (
      stagedIdentity.dev !== tempIdentity.dev ||
      stagedIdentity.ino !== tempIdentity.ino ||
      !stagedIdentity.isFile() ||
      stagedIdentity.isSymbolicLink()
    ) {
      throw new Error('CORRUPT_LINEAGE_TARGET: conversation seed stage identity changed');
    }
    if (readFileSync(tempPath, 'utf8') !== serializedExpected) {
      throw new Error('CORRUPT_LINEAGE_TARGET: conversation seed stage content changed');
    }
    try {
      linkSync(tempPath, finalPath);
    } catch (error) {
      if (error?.code !== 'EEXIST' || !allowExisting) throw error;
      let existingRecord;
      try {
        existingRecord = readExistingRecord(false);
      } catch (readError) {
        throw new Error('CORRUPT_LINEAGE_TARGET: conversation context is corrupt', {
          cause: readError,
        });
      }
      let retainedLineageTurnCount;
      try {
        assertNoPendingMutation();
        retainedLineageTurnCount = validateExisting(existingRecord.context);
      } catch {
        throw new Error('CORRUPT_LINEAGE_TARGET: conversation context already exists');
      }
      const existing = existingRecord.context;
      rememberLineageProof(
        conversationId,
        turns,
        lineageReceipt,
        retainedLineageTurnCount,
        existingRecord,
      );
      _blockedLoads.delete(conversationId);
      contextMap.set(conversationId, existing);
      return 'existing';
    }
    let dirFd;
    try {
      dirFd = openSync(contextDir, 'r');
      fsyncSync(dirFd);
    } finally {
      if (dirFd !== undefined) closeSync(dirFd);
    }
    await onStage?.('seedArtifactPublished', { tempPath, finalPath });
    const finalIdentity = lstatSync(finalPath);
    const currentTempIdentity = lstatSync(tempPath);
    if (
      finalIdentity.dev !== tempIdentity.dev ||
      finalIdentity.ino !== tempIdentity.ino ||
      !finalIdentity.isFile() ||
      finalIdentity.isSymbolicLink() ||
      currentTempIdentity.dev !== tempIdentity.dev ||
      currentTempIdentity.ino !== tempIdentity.ino ||
      !currentTempIdentity.isFile() ||
      currentTempIdentity.isSymbolicLink() ||
      readFileSync(finalPath, 'utf8') !== serializedExpected ||
      readFileSync(tempPath, 'utf8') !== serializedExpected
    ) {
      throw new Error('CORRUPT_LINEAGE_TARGET: published conversation seed changed');
    }
  } finally {
    if (tempIdentity) {
      try {
        const current = lstatSync(tempPath);
        if (
          current.dev === tempIdentity.dev &&
          current.ino === tempIdentity.ino &&
          current.isFile() &&
          !current.isSymbolicLink()
        ) {
          unlinkSync(tempPath);
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          console.warn('[conversation-context] Failed to remove owned seed temp');
        }
      }
    }
  }
  const publishedRecord = readExistingRecord(false);
  assertNoPendingMutation();
  if (
    !sameJsonValue(publishedRecord.context, expected) ||
    !sameFileIdentity(publishedRecord.identity, tempIdentity) ||
    !sameFileIdentity(publishedRecord.parentIdentity, seedParentIdentity) ||
    !publishedRecord.bytes.equals(Buffer.from(serializedExpected, 'utf8'))
  ) {
    throw new Error('CORRUPT_LINEAGE_TARGET: published conversation seed changed');
  }
  rememberLineageProof(
    conversationId,
    turns,
    lineageReceipt,
    turns.length,
    publishedRecord,
  );
  _blockedLoads.delete(conversationId);
  contextMap.set(conversationId, expected);
  return 'published';
}

export function _getContext(conversationId) {
  if (!contextMap.has(conversationId)) {
    const diskCtx = loadFromDisk(conversationId);
    if (diskCtx) {
      contextMap.set(conversationId, diskCtx);
    }
  }
  return contextMap.get(conversationId) || null;
}

// --- Internal helpers ---

function getOrCreate(conversationId) {
  if (!contextMap.has(conversationId)) {
    // Try loading from disk first (lazy recovery after restart)
    const diskCtx = loadFromDisk(conversationId);
    if (diskCtx) {
      contextMap.set(conversationId, diskCtx);
    } else {
      throwIfLoadBlocked(conversationId);
      contextMap.set(conversationId, { turns: [] });
    }
  }
  return contextMap.get(conversationId);
}

function trimTurns(ctx) {
  while (ctx.turns.length > MAX_TURNS * 2) { // *2 for user + assistant pairs
    ctx.turns.shift();
  }
}

function trimCanonicalPairs(ctx) {
  if (
    hasOwn(ctx, 'piTransition') &&
    ctx.piTransition?.schemaVersion === PI_LINEAGE_TRANSITION_SCHEMA_VERSION
  ) {
    const transition = ctx.piTransition;
    if (!hasOwn(transition, 'retainedLineageTurnCount')) {
      throw new Error('INVALID_PI_CONTEXT: retained lineage boundary is missing');
    }
    while (ctx.turns.length > MAX_TURNS * 2) {
      const piSuffixStart =
        transition.baseTurnCount - transition.committedRequests.length * 2;
      const historicalLegacyLength =
        piSuffixStart - transition.retainedLineageTurnCount;
      if (transition.retainedLineageTurnCount > 0) {
        ctx.turns.shift();
        transition.baseTurnCount -= 1;
        transition.retainedLineageTurnCount -= 1;
        continue;
      }
      if (historicalLegacyLength >= 2) {
        ctx.turns.splice(0, 2);
        transition.baseTurnCount -= 2;
        continue;
      }
      if (transition.committedRequests.length > 0) {
        ctx.turns.splice(0, 2);
        transition.committedRequests.shift();
        transition.baseTurnCount -= 2;
        continue;
      }
      if (ctx.turns.length - transition.baseTurnCount >= 2) {
        ctx.turns.splice(transition.baseTurnCount, 2);
        continue;
      }
      throw new Error('INVALID_PI_CONTEXT: lineage transition cannot be safely trimmed');
    }
    return;
  }
  while (ctx.turns.length > MAX_TURNS * 2) {
    ctx.turns.splice(0, 2);
  }
}

function truncate(str, maxLen) {
  if (!str || str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '... [truncated]';
}
