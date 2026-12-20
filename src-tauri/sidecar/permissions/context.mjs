/**
 * Permission Context - Minimal request ID tracking
 *
 * ARCHITECTURE: Most per-query context is now captured in closures via
 * createCanUseTool(ctx). Only currentRequestId remains as module-level
 * state for best-effort hook error routing (sdk-runner.mjs:265).
 *
 * CRITICAL: This module has NO dependencies on emit or permissions modules.
 * It breaks the circular dependency between canUseTool <-> emit.
 */

let currentRequestId = null;

export function setCurrentRequestId(id) {
  currentRequestId = id;
}

export function getCurrentRequestId() {
  return currentRequestId;
}
