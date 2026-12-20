/**
 * Pi Live Session Cache
 *
 * In-memory Map holding live Pi AgentSession objects keyed by conversationId.
 * This is the foundation for session reuse: on subsequent turns for the same
 * conversation, we reuse the existing AgentSession (and its accumulated context)
 * instead of creating a new one from scratch.
 *
 * Concurrency: If two turns arrive for the same conversationId simultaneously,
 * the second waits for the first's session creation via a pending-promise guard
 * (markSessionCreating / getOrWaitForSession).
 *
 * Idle cleanup: A module-level interval (every 5 min) disposes sessions that
 * haven't been used in 30 minutes.
 *
 * Reference: OpenClaw's ACTIVE_EMBEDDED_RUNS Map (runs.ts:60).
 *
 * @module engine/pi-live-session-cache
 */

import {
  PI_TOOL_DIAGNOSTIC_NAME_LIMIT,
  PI_TOOL_REGISTRATION_CONTRACT_VERSION,
  PiToolSurfaceMismatchError,
  assertPiToolRegistration,
  buildPiToolRegistrationFingerprint,
} from "./pi-tool-registration.mjs";

/** @type {Map<string, { session: object, metadata: SessionMetadata, manager: object|null }>} */
const sessions = new Map();
// Project-switch archive eviction has a stronger contract than ordinary
// best-effort eviction: cache visibility disappears immediately, while any
// resource that fails to close remains retryable on the next archive attempt.
const archiveDisposals = new Map();
const pendingCreationTombstones = new Set();

function assertArchiveDisposalNotPending(conversationId) {
  if (archiveDisposals.has(conversationId)) {
    const error = new Error('PI_ARCHIVE_DISPOSAL_PENDING: cached session is being archived');
    error.code = 'PI_ARCHIVE_DISPOSAL_PENDING';
    throw error;
  }
}

function assertPendingCreationNotInvalidated(conversationId) {
  if (pendingCreationTombstones.has(conversationId)) {
    const error = new Error(
      'PI_SESSION_CREATION_INVALIDATED: pending session creation was invalidated',
    );
    error.code = 'PI_SESSION_CREATION_INVALIDATED';
    throw error;
  }
}

function assertCachePublishAllowed(conversationId) {
  assertArchiveDisposalNotPending(conversationId);
  assertPendingCreationNotInvalidated(conversationId);
}

/** @type {Map<string, { promise: Promise<{ session: object, metadata: SessionMetadata }>, resolve: Function, reject: Function }>} */
const pendingCreations = new Map();

/**
 * @typedef {Object} SessionMetadata
 * @property {number} createdAt    - Date.now() at session creation
 * @property {number} lastUsedAt   - Date.now() at last prompt()
 * @property {string} provider     - e.g. 'google'
 * @property {string} modelId      - e.g. 'gemini-2.5-pro'
 * @property {string} conversationId
 * @property {string|null} [agentSlug] - agent binding at session creation
 *   (system prompt is frozen per-session; runPiEngineCached evicts on
 *   mismatch — Stage C, PLAN-agent-picker-selection-fix)
 * @property {boolean} [hadExternalServers] - P2.2 (G5): whether the session
 *   was created with a NON-empty external MCP server set. A session created
 *   with zero servers has no `mcp` proxy tool at all (pi-tools.mjs gate), so
 *   runPiEngineCached evicts it when the config later becomes non-empty
 *   (zero→nonzero transition) — the fresh path then re-evaluates the tool
 *   gate. Recorded via attachManager on the fresh turn; absent on entries
 *   created by paths that do not annotate (cron/autopilot) → no eviction.
 * @property {'sandboxed'|'unrestricted'} [accessMode]
 * @property {number} [securityProfileRevision]
 * @property {string} [securityFingerprint]
 * @property {object} [turnBinding] - Branded stable delegates whose private
 *   snapshot is refreshed only after cached policy identity validation.
 * @property {{ contractVersion: number, expectedActiveToolNames: string[],
 *   fingerprint: string, definitionByName: Map<string, object> }} [toolRegistration]
 *   Pi 0.80 registration contract retained in memory so cached sessions can be
 *   revalidated before reuse. definitionByName intentionally keeps the exact
 *   Orion-wrapped ToolDefinition object references used during construction.
 */

/** Idle cleanup interval handle. */
let cleanupTimer = null;

/** Default idle threshold: 30 minutes. */
const DEFAULT_MAX_IDLE_MS = 1_800_000;

/** Cleanup check interval: 5 minutes. */
const CLEANUP_INTERVAL_MS = 300_000;

/**
 * Get a cached session by conversationId.
 *
 * @param {string} conversationId
 * @returns {{ session: object, metadata: SessionMetadata } | null}
 */
export function getSession(conversationId) {
  const entry = sessions.get(conversationId);
  if (!entry) return null;
  if (entry.metadata?.toolRegistration) {
    return validateCachedSessionRegistration(conversationId);
  }
  return entry;
}

function cachedRegistrationDiagnostic(registration) {
  const names = Array.isArray(registration?.expectedActiveToolNames)
    ? registration.expectedActiveToolNames.filter((name) => typeof name === "string")
    : [];
  return {
    registrationVersion: registration?.contractVersion ?? null,
    expectedToolCount: names.length,
    registeredToolCount: 0,
    activeToolCount: 0,
    sdkToolCount: 0,
    toolNameFingerprint:
      typeof registration?.fingerprint === "string" ? registration.fingerprint : null,
    toolNames: names.slice(0, PI_TOOL_DIAGNOSTIC_NAME_LIMIT),
  };
}

function preparedFromCacheMetadata(registration) {
  const diagnostic = cachedRegistrationDiagnostic(registration);
  const names = registration?.expectedActiveToolNames;
  const validNames =
    Array.isArray(names) &&
    names.every(
      (name) =>
        typeof name === "string" && name.length > 0 && name === name.trim(),
    ) &&
    new Set(names).size === names.length;
  const validDefinitions =
    registration?.definitionByName instanceof Map &&
    validNames &&
    names.every((name) => registration.definitionByName.has(name));
  const expectedFingerprint = validNames
    ? buildPiToolRegistrationFingerprint(names, registration?.contractVersion)
    : null;

  if (
    registration?.contractVersion !== PI_TOOL_REGISTRATION_CONTRACT_VERSION ||
    !validNames ||
    !validDefinitions ||
    registration?.fingerprint !== expectedFingerprint
  ) {
    throw new PiToolSurfaceMismatchError(
      "Cached Pi tool registration metadata is invalid.",
      { contextLabel: "pi-live-session-cache", diagnostic },
    );
  }

  return {
    contractVersion: registration.contractVersion,
    expectedActiveToolNames: [...names],
    definitionByName: registration.definitionByName,
    fingerprint: registration.fingerprint,
  };
}

/**
 * Validate a cached Pi session against the exact registration contract stored
 * at fresh creation. Invalid entries are disposed and evicted before reuse.
 * Legacy entries without registration metadata remain readable for in-process
 * backwards compatibility; all sessions created by the current pi-session path
 * record the contract.
 *
 * @param {string} conversationId
 * @param {{ log?: ((message: string, diagnostic: object) => void)|null }} [options]
 * @returns {{ session: object, metadata: SessionMetadata, manager: object|null } | null}
 */
export function validateCachedSessionRegistration(
  conversationId,
  { log = null } = {},
) {
  const entry = sessions.get(conversationId);
  if (!entry) return null;
  const registration = entry.metadata?.toolRegistration;
  if (!registration) return entry;

  try {
    const prepared = preparedFromCacheMetadata(registration);
    assertPiToolRegistration(entry.session, prepared, {
      contextLabel: "pi-live-session-cache",
    });
    return entry;
  } catch (error) {
    const diagnostic = error?.diagnostic || cachedRegistrationDiagnostic(registration);
    removeSession(conversationId, "tool_surface_mismatch");
    if (typeof log === "function") {
      log("Cached Pi tool surface failed validation and was evicted.", diagnostic);
    }
    return null;
  }
}

/**
 * Cache a session with its metadata.
 *
 * @param {string} conversationId
 * @param {object} session - Pi AgentSession object
 * @param {SessionMetadata} metadata
 */
export function cacheSession(conversationId, session, metadata) {
  assertCachePublishAllowed(conversationId);
  sessions.set(conversationId, { session, metadata, manager: null });
}

/**
 * P2.2 (G5, PLAN-mcp-dual-engine-alignment) — attach the session-scoped
 * ExternalMcpManager to a cached entry. Interactive cached Pi sessions own
 * ONE manager for their whole lifetime: the fresh turn that creates the
 * session threads its manager in here; eviction (removeSession / cleanupIdle
 * / removeAll) closes it via manager.closeAll(). Also records the
 * creation-time `hadExternalServers` flag consumed by runPiEngineCached's
 * zero→nonzero eviction check.
 *
 * @param {string} conversationId
 * @param {object|null} manager - ExternalMcpManager (null when the session
 *   was created with zero external servers)
 * @param {{ hadExternalServers?: boolean }} [opts]
 * @returns {boolean} true when an entry existed and was annotated
 */
export function attachManager(conversationId, manager, { hadExternalServers } = {}) {
  const entry = sessions.get(conversationId);
  if (!entry) return false;
  entry.manager = manager ?? null;
  if (typeof hadExternalServers === 'boolean') {
    entry.metadata.hadExternalServers = hadExternalServers;
  }
  return true;
}

/**
 * Dispose a cache entry's owned resources: the Pi AgentSession AND (P2.2 G5)
 * the session-scoped ExternalMcpManager. manager.closeAll() is TRANSPORT-ONLY
 * — it must never touch the process-scoped OAuth singleton (no reset() /
 * shutdown(); Hard Rule 1, docs/architecture/mcp-oauth-singleton-ownership.md).
 * Fire-and-forget: closeAll is async but eviction paths are sync.
 *
 * @param {{ session: object, manager?: object|null }} entry
 */
function closeEntryResources(entry) {
  try {
    if (typeof entry.session?.dispose === 'function') {
      entry.session.dispose();
    }
  } catch (_err) {
    // Disposing an already-disposed session should not throw.
  }
  try {
    if (entry.manager && typeof entry.manager.closeAll === 'function') {
      const p = entry.manager.closeAll();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  } catch (_err) {
    // Transport close failures must never break eviction.
  }
}

/**
 * Remove and dispose a cached session.
 *
 * @param {string} conversationId
 * @param {string} reason - Why the session is being removed (logged)
 */
export function removeSession(conversationId, reason) {
  // F5 (SPEC5-BEH-3): clear any pending creation FIRST — the old
  // early-return skipped this when no session entry existed (failed/aborted
  // construction), leaking a settled-rejected promise in the map forever.
  // Waiters already hold the promise reference, so their settlement is
  // unaffected.
  pendingCreations.delete(conversationId);

  const entry = sessions.get(conversationId);
  if (!entry) return;

  closeEntryResources(entry);

  sessions.delete(conversationId);
  console.log(`[pi-live-session-cache] Removed session: ${conversationId} (${reason})`);
}

/**
 * Remove a cached session from visibility and await all resources owned by it.
 * Successful components are never re-run; failed components remain in a
 * private retry record until a later call closes them successfully.
 *
 * This is intentionally separate from removeSession(), whose established
 * callers require dispose-error-tolerant, fire-and-forget behavior.
 *
 * @param {string} conversationId
 * @returns {Promise<void>}
 */
export async function disposeCachedSessionForArchive(conversationId) {
  if (pendingCreations.has(conversationId)) {
    const error = new Error(
      'PI_ARCHIVE_PENDING_CREATION: cached session construction is still pending',
    );
    error.code = 'PI_ARCHIVE_PENDING_CREATION';
    throw error;
  }

  let state = archiveDisposals.get(conversationId);
  if (!state) {
    const entry = sessions.get(conversationId);
    if (!entry) return;
    // Poison cache visibility before either disposer is invoked or awaited.
    sessions.delete(conversationId);
    state = {
      session: entry.session,
      manager: entry.manager ?? null,
      sessionDone: typeof entry.session?.dispose !== 'function',
      managerDone: typeof entry.manager?.closeAll !== 'function',
      inFlight: null,
    };
    archiveDisposals.set(conversationId, state);
  }

  if (state.inFlight) return state.inFlight;

  const runAttempt = async () => {
    const attempts = [];
    if (!state.sessionDone) {
      try {
        attempts.push({
          component: 'session',
          promise: Promise.resolve(state.session.dispose()),
        });
      } catch (error) {
        attempts.push({ component: 'session', promise: Promise.reject(error) });
      }
    }
    if (!state.managerDone) {
      try {
        attempts.push({
          component: 'manager',
          promise: Promise.resolve(state.manager.closeAll()),
        });
      } catch (error) {
        attempts.push({ component: 'manager', promise: Promise.reject(error) });
      }
    }

    const settled = await Promise.allSettled(attempts.map(({ promise }) => promise));
    let firstFailure = null;
    for (let index = 0; index < settled.length; index += 1) {
      const result = settled[index];
      const component = attempts[index].component;
      if (result.status === 'fulfilled') {
        if (component === 'session') state.sessionDone = true;
        if (component === 'manager') state.managerDone = true;
      } else if (firstFailure === null) {
        firstFailure = result.reason;
      }
    }

    if (state.sessionDone && state.managerDone) {
      archiveDisposals.delete(conversationId);
    }
    if (firstFailure !== null) throw firstFailure;
  };
  // Install the shared promise before invoking either component so a
  // synchronous disposer re-entry observes the in-flight sentinel.
  const attempt = Promise.resolve().then(runAttempt);
  state.inFlight = attempt;
  try {
    await attempt;
  } finally {
    if (archiveDisposals.get(conversationId) === state) state.inFlight = null;
  }
}

/**
 * F5 — drop a pending-creation entry WITHOUT touching a cached session.
 * Called by the host after a construction settles (resolve or reject) so
 * the map never retains a stale promise; `getOrWaitForSession` then
 * consults only the live session entry.
 *
 * @param {string} conversationId
 */
export function clearPendingCreation(conversationId) {
  pendingCreations.delete(conversationId);
  pendingCreationTombstones.delete(conversationId);
}

/**
 * Dispose and remove all cached sessions. Called on sidecar shutdown.
 */
export function removeAll() {
  for (const conversationId of pendingCreations.keys()) {
    pendingCreationTombstones.add(conversationId);
  }
  for (const [, entry] of sessions) {
    closeEntryResources(entry);
  }
  const count = sessions.size;
  sessions.clear();
  pendingCreations.clear();
  if (count > 0) {
    console.log(`[pi-live-session-cache] Removed all ${count} session(s)`);
  }
}

/**
 * Dispose sessions that have been idle longer than maxIdleMs.
 *
 * @param {number} [maxIdleMs=1800000] - Maximum idle time in milliseconds (default 30 min)
 */
export function cleanupIdle(maxIdleMs = DEFAULT_MAX_IDLE_MS) {
  const now = Date.now();
  for (const [conversationId, entry] of sessions) {
    const idleMs = now - entry.metadata.lastUsedAt;
    if (idleMs > maxIdleMs) {
      const idleMinutes = Math.round(idleMs / 60_000);
      closeEntryResources(entry);
      sessions.delete(conversationId);
      pendingCreations.delete(conversationId);
      console.log(
        `[pi-live-session-cache] Cleaned up idle session: ${conversationId} (idle ${idleMinutes}m)`,
      );
    }
  }
}

/**
 * Update the lastUsedAt timestamp for a cached session.
 *
 * @param {string} conversationId
 */
export function updateLastUsed(conversationId) {
  const entry = sessions.get(conversationId);
  if (entry) {
    entry.metadata.lastUsedAt = Date.now();
  }
}

/**
 * Get the number of active (cached) sessions.
 *
 * @returns {number}
 */
export function getActiveCount() {
  return sessions.size;
}

// --- Concurrency: pending-promise pattern ---

/**
 * Signal that a session is being created for a conversationId.
 * Returns a deferred { resolve, reject } that the creator calls when done.
 *
 * @param {string} conversationId
 * @returns {{ resolve: (entry: { session: object, metadata: SessionMetadata }) => void, reject: (err: Error) => void }}
 */
export function markSessionCreating(conversationId) {
  assertCachePublishAllowed(conversationId);
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  pendingCreations.set(conversationId, { promise, resolve, reject });
  return { resolve, reject };
}

/**
 * Get a session if cached, or wait for a pending creation to complete.
 * Returns null if neither cached nor pending.
 *
 * @param {string} conversationId
 * @returns {Promise<{ session: object, metadata: SessionMetadata } | null>}
 */
export async function getOrWaitForSession(conversationId) {
  // Check cache first.
  const cached = getSession(conversationId);
  if (cached) return cached;

  // Check if creation is in progress.
  const pending = pendingCreations.get(conversationId);
  if (pending) {
    return pending.promise;
  }

  return null;
}

// --- Idle cleanup interval ---

function startCleanupInterval() {
  if (cleanupTimer != null) return;
  cleanupTimer = setInterval(() => cleanupIdle(), CLEANUP_INTERVAL_MS);
  // Allow the process to exit even if the interval is active.
  if (cleanupTimer && typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }
}

startCleanupInterval();

// --- Test helper ---

/**
 * Reset all internal state. For tests only.
 */
export function _reset() {
  // Dispose sessions (and their session-scoped managers) without logging.
  for (const [, entry] of sessions) {
    closeEntryResources(entry);
  }
  sessions.clear();
  archiveDisposals.clear();
  pendingCreationTombstones.clear();
  pendingCreations.clear();
  if (cleanupTimer != null) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}

/**
 * Restart the cleanup interval (e.g. after _reset() in tests).
 */
export function _startCleanup() {
  startCleanupInterval();
}
