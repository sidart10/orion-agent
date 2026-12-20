/**
 * Active Queries - Track running query generators + per-conversation mutex
 * Extracted from sdk-runner.mjs (TD-009)
 * Phase 2A: Per-conversation locking to prevent concurrent SDK queries
 *           from racing on the same session files.
 */

import { log } from "../protocol/emit.mjs";

/** Active query generators indexed by request ID */
const activeQueries = new Map();

export function getActiveQuery(id) { return activeQueries.get(id); }
export function setActiveQuery(id, q) { activeQueries.set(id, q); }
export function deleteActiveQuery(id) { activeQueries.delete(id); }
export function getActiveQueries() { return activeQueries; }

/**
 * Safely close a query generator to terminate the underlying cli.js subprocess.
 * Non-fatal — logs errors but does not throw.
 *
 * Moved here from query/handler.mjs (WFS-handler-decompose step 1) so the new
 * error-helper modules can import without a cycle through handler.mjs.
 */
export function safeCloseQuery(q, id) {
  if (q && typeof q.close === "function") {
    try {
      q.close();
      log(`[query-close] Closed query ${id}`);
    } catch (err) {
      log(
        `[query-close] Error closing query ${id} (non-fatal): ${err?.message || err}`,
      );
    }
  }
}

/**
 * Unwrap an active-query handle stored in the activeQueries map. Handles can
 * be wrapped (createActiveQueryHandle in handler.mjs) or raw query generators.
 * Returns the inner query in either case so safeCloseQuery can call .close().
 *
 * Moved here from query/handler.mjs (WFS-handler-decompose step 1).
 */
export function unwrapActiveQueryHandle(q) {
  if (q && typeof q === "object" && "query" in q) {
    return q.query;
  }
  return q;
}

// --- Per-conversation mutex (Phase 2A) ---

/** Map<conversationId, Promise> — tracks the current lock holder */
const conversationLocks = new Map();

/** Safety timer state per conversation — allows pause/resume during user prompts */
const safetyTimerState = new Map();

const LOCK_TIMEOUT_MS = 120_000;

/**
 * Start or restart the safety timer for a conversation lock.
 * @param {string} conversationId
 */
function startSafetyTimer(conversationId) {
  const state = safetyTimerState.get(conversationId);
  if (!state || state.released) return;
  // Clear any existing timer before starting a new one
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    if (state.released) return;
    state.released = true;
    console.error(`[active-queries] SAFETY: Force-releasing lock for ${conversationId} after ${LOCK_TIMEOUT_MS / 1000}s`);
    if (conversationLocks.get(conversationId) === state.lockPromise) {
      conversationLocks.delete(conversationId);
    }
    state.releaseFn();
  }, LOCK_TIMEOUT_MS);
}

/**
 * Pause the safety timer for a conversation.
 * Call this when the query is waiting for user input (AskUserQuestion, permission prompts)
 * so that user think-time doesn't count toward the 120s safety timeout.
 *
 * @param {string} conversationId
 */
export function pauseLockTimer(conversationId) {
  const state = safetyTimerState.get(conversationId);
  if (!state || state.released || !state.timer) return;
  clearTimeout(state.timer);
  state.timer = null;
}

/**
 * Resume the safety timer for a conversation with a fresh 120s window.
 * Call this after the user responds to AskUserQuestion or a permission prompt.
 *
 * @param {string} conversationId
 */
export function resumeLockTimer(conversationId) {
  const state = safetyTimerState.get(conversationId);
  if (!state || state.released) return;
  // Only restart if currently paused (no timer running)
  if (!state.timer) {
    startSafetyTimer(conversationId);
  }
}

/**
 * Acquire an exclusive lock for a conversation.
 *
 * If another query for the same conversationId is in progress, this function
 * waits until it completes. Different conversationIds proceed in parallel.
 *
 * Returns an unlock function that MUST be called in a finally block.
 *
 * Tiger 1 mitigation: A 120s safety timeout prevents permanent deadlocks
 * if the caller crashes without calling unlock. The timer pauses during
 * AskUserQuestion waits so user think-time doesn't trigger force-release.
 *
 * @param {string} conversationId
 * @returns {Promise<() => void>} unlock function
 */
export async function acquireConversationLock(conversationId) {
  // Wait for existing lock holder to finish
  while (conversationLocks.has(conversationId)) {
    await conversationLocks.get(conversationId);
  }

  let releaseFn;
  const lockPromise = new Promise(resolve => { releaseFn = resolve; });
  conversationLocks.set(conversationId, lockPromise);

  // Track safety timer state for pause/resume
  const state = { timer: null, released: false, releaseFn, lockPromise };
  safetyTimerState.set(conversationId, state);
  startSafetyTimer(conversationId);

  return () => {
    if (state.released) return; // Idempotent — safe to call after safety timeout or multiple times
    state.released = true;
    if (state.timer) clearTimeout(state.timer);
    safetyTimerState.delete(conversationId);
    // Only delete if we still own the slot (defensive — safety timer may have cleared it)
    if (conversationLocks.get(conversationId) === lockPromise) {
      conversationLocks.delete(conversationId);
    }
    releaseFn();
  };
}

/**
 * Reset all conversation locks. Used by tests only.
 */
export function _resetLocks() {
  conversationLocks.clear();
}
