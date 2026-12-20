/**
 * Pending Permissions - Async permission/question Maps and handlers
 * Extracted from tool-handler.mjs (TD-009)
 */

import { log, debugLog } from '../protocol/emit.mjs';
import { COMPLETED_PERMISSION_TTL_MS } from '../config/constants.mjs';

const PERMISSION_RESPONSE_TIMEOUT_MS = 15 * 60 * 1000;

// =============================================================================
// Permission State
// =============================================================================

const pendingPermissions = new Map();
const completedPermissions = new Map();
const completedPermissionsCleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [id, completedAt] of completedPermissions.entries()) {
    if (now - completedAt > COMPLETED_PERMISSION_TTL_MS) {
      completedPermissions.delete(id);
    }
  }
}, 60000);

const pendingQuestions = new Map();

// =============================================================================
// Wait Functions
// =============================================================================

export function waitForPermissionResponse(requestId, context = {}) {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const timeout = setTimeout(() => {
      const pending = pendingPermissions.get(requestId);
      if (!pending) return;
      pendingPermissions.delete(requestId);
      completedPermissions.set(requestId, Date.now());
      pending.resolve({
        requestId,
        allowed: false,
        decision: 'deny',
        message: 'Permission request expired before it was answered',
      });
    }, PERMISSION_RESPONSE_TIMEOUT_MS);
    timeout.unref?.();
    debugLog(`Permission request ${requestId} started`);
    pendingPermissions.set(requestId, {
      resolve,
      startTime,
      timeout,
      ownerRequestId: context.ownerRequestId ?? null,
      conversationId: context.conversationId ?? null,
      state: 'waiting',
      prepareToken: null,
    });
  });
}

export function waitForQuestionResponse(requestId) {
  return new Promise((resolve) => {
    debugLog(`Question request ${requestId} started (no timeout — waits for user)`);
    pendingQuestions.set(requestId, { resolve });
  });
}

// =============================================================================
// Response Handlers
// =============================================================================

export function handlePermissionResponse(data) {
  debugLog(`Received permission response: requestId=${data.requestId}, allowed=${data.allowed}`);
  if (completedPermissions.has(data.requestId)) {
    debugLog(`Ignoring late permission response for completed request ${data.requestId}`);
    return false;
  }
  const pending = pendingPermissions.get(data.requestId);
  if (pending) {
    if (pending.state === 'prepared' && data.prepareToken !== pending.prepareToken) {
      debugLog(`Ignoring permission response with invalid prepare token for ${data.requestId}`);
      return false;
    }
    if (pending.state === 'waiting' && data.prepareToken) {
      debugLog(`Ignoring unprepared permission response for ${data.requestId}`);
      return false;
    }
    const elapsed = pending.startTime ? Date.now() - pending.startTime : 'unknown';
    clearTimeout(pending.timeout);
    pendingPermissions.delete(data.requestId);
    completedPermissions.set(data.requestId, Date.now());
    debugLog(`Permission response for ${data.requestId}: ${data.allowed ? 'ALLOW' : 'DENY'} (took ${elapsed}ms)`);
    pending.resolve(data);
    return true;
  } else {
    debugLog(`WARNING: Permission response for UNKNOWN request ${data.requestId}`);
    return false;
  }
}

/** Claim the exact waiter for a durable response. A claim is single-use. */
export function preparePermissionResponse(requestId) {
  const pending = pendingPermissions.get(requestId);
  if (!pending || pending.state !== 'waiting' || completedPermissions.has(requestId)) {
    return { accepted: false, prepareToken: null };
  }
  const prepareToken = crypto.randomUUID();
  pending.state = 'prepared';
  pending.prepareToken = prepareToken;
  return { accepted: true, prepareToken };
}

/** Release an exact durable claim without resolving or consuming its waiter. */
export function abortPermissionResponse(requestId, prepareToken) {
  if (completedPermissions.has(requestId)) return false;
  const pending = pendingPermissions.get(requestId);
  if (!pending || pending.state !== 'prepared' || pending.prepareToken !== prepareToken) {
    return false;
  }
  pending.state = 'waiting';
  pending.prepareToken = null;
  return true;
}

export function cancelPermissionResponsesForOwner(ownerRequestId, message = 'Permission request cancelled') {
  let cancelled = 0;
  for (const [requestId, pending] of pendingPermissions.entries()) {
    if (pending.ownerRequestId !== ownerRequestId) continue;
    clearTimeout(pending.timeout);
    pendingPermissions.delete(requestId);
    completedPermissions.set(requestId, Date.now());
    pending.resolve({ requestId, allowed: false, decision: 'deny', message });
    cancelled += 1;
  }
  return cancelled;
}

export function handleQuestionResponse(data) {
  const pending = pendingQuestions.get(data.requestId);
  if (pending) {
    pendingQuestions.delete(data.requestId);
    log(`Question response for ${data.requestId}: ${Object.keys(data.answers || {}).length} answers`);
    pending.resolve({ answered: true, answers: data.answers || {} });
  } else {
    log(`Warning: Question response for unknown request ${data.requestId}`);
  }
}

// =============================================================================
// Cleanup
// =============================================================================

export function cleanupPending() {
  for (const [requestId, pending] of pendingPermissions.entries()) {
    clearTimeout(pending.timeout);
    pending.resolve({
      requestId,
      allowed: false,
      decision: 'deny',
      message: 'Permission request cancelled because the runtime stopped',
    });
  }
  pendingPermissions.clear();
  for (const pending of pendingQuestions.values()) {
    pending.resolve({ answered: false, answers: {} });
  }
  pendingQuestions.clear();
  completedPermissions.clear();
  clearInterval(completedPermissionsCleanupInterval);
}
