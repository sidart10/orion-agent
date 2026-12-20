/**
 * User Abort Detector
 *
 * Detects when a Claude session was stopped by user action (Ctrl+C, cancel button).
 * Distinguished from context limits, errors, or normal completion.
 * Pure functions — no side effects, no DI dependencies.
 *
 * SDK StopHookInput fields: stop_hook_active (boolean), last_assistant_message (string|undefined)
 * + BaseHookInput (session_id, transcript_path, cwd, permission_mode, agent_id, agent_type)
 *
 * Ported from CCW: ccw/src/core/hooks/user-abort-detector.ts
 * Updated 2026-03-24: Aligned with Claude Agent SDK 0.2.76 (runtime removed in Spec 9) — uses stop_hook_active
 * instead of phantom fields (stop_reason, user_requested).
 */

/**
 * Extract abort signals from StopHookInput.
 *
 * SDK provides: stop_hook_active (false = user stopped, true = agent decided to stop).
 * SDK does NOT provide: stop_reason, user_requested (phantom fields from CCW port).
 *
 * Detection: stop_hook_active === false means the user interrupted.
 *
 * @param {object} [context]
 * @returns {{ stopHookActive: boolean, lastMessage: string }}
 */
function extractAbortContext(context) {
  if (!context) return { stopHookActive: true, lastMessage: '' };
  const stopHookActive = context.stop_hook_active !== false; // Default true if missing
  const lastMessage = (context.last_assistant_message || '').toLowerCase();
  return { stopHookActive, lastMessage };
}

/**
 * Check if a stop event was caused by user abort (Ctrl+C, cancel, etc.).
 *
 * SDK: stop_hook_active === false means user interrupted (Ctrl+C, cancel button).
 *
 * @param {object} [context] - StopHookInput context from the SDK
 * @returns {boolean}
 */
export function isUserAbort(context) {
  const { stopHookActive } = extractAbortContext(context);
  // SDK: stop_hook_active === false means user interrupted (Ctrl+C, cancel button)
  return !stopHookActive;
}

/**
 * Whether continuation should be allowed after this stop event.
 * Continuation is blocked when the user explicitly aborted.
 *
 * @param {object} [context]
 * @returns {boolean}
 */
export function shouldAllowContinuation(context) {
  return !isUserAbort(context);
}

/**
 * Get the abort signal description, or null if not a user abort.
 *
 * @param {object} [context]
 * @returns {string|null}
 */
export function getMatchingAbortPattern(context) {
  if (isUserAbort(context)) return 'stop_hook_active_false';
  return null;
}

/**
 * Get all matching abort indicators.
 *
 * @param {object} [context]
 * @returns {string[]}
 */
export function getAllMatchingAbortPatterns(context) {
  if (isUserAbort(context)) return ['stop_hook_active_false'];
  return [];
}
