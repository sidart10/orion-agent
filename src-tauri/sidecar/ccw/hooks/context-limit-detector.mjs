/**
 * Context Limit Detector
 *
 * Detects when a Claude session stops due to context window limits.
 * Pure functions — no side effects, no DI dependencies.
 *
 * SDK StopHookInput fields: stop_hook_active (boolean), last_assistant_message (string|undefined)
 * + BaseHookInput (session_id, transcript_path, cwd, permission_mode, agent_id, agent_type)
 *
 * Ported from CCW: ccw/src/core/hooks/context-limit-detector.ts
 * Updated 2026-03-24: Aligned with Claude Agent SDK 0.2.76 (runtime removed in Spec 9) — replaced machine-code
 * patterns with natural language fragments that match Claude's prose in last_assistant_message.
 */

// Natural language fragments Claude uses when approaching context limits.
// These match against last_assistant_message (Claude's actual prose), NOT machine codes.
const CONTEXT_LIMIT_PATTERNS = [
  'running low on context',
  'context window',
  'context limit',
  'running out of context',
  'conversation is getting long',
  'approaching the limit',
  'nearing the end of',
  'context is getting full',
  'token limit',
  'won\'t be able to continue much longer',
];

/**
 * Extract context-limit signals from StopHookInput.
 *
 * SDK provides: stop_hook_active, last_assistant_message, session_id, cwd.
 * SDK does NOT provide: stop_reason, end_turn_reason (these are phantom fields from CCW port).
 *
 * Detection strategy: Check last_assistant_message for context-limit patterns.
 * The SDK's cli.js sets stop_hook_active=true when the stop was NOT user-initiated.
 *
 * @param {object} [context]
 * @returns {{ lastMessage: string, stopHookActive: boolean }}
 */
function extractReasons(context) {
  if (!context) return { lastMessage: '', stopHookActive: false };
  const lastMessage = (context.last_assistant_message || '').toLowerCase();
  const stopHookActive = !!context.stop_hook_active;
  return { lastMessage, stopHookActive };
}

/**
 * Check if a stop event was caused by context window limits.
 *
 * @param {object} [context] - StopHookInput context from the SDK
 * @returns {boolean}
 */
export function isContextLimitStop(context) {
  const { lastMessage, stopHookActive } = extractReasons(context);
  // If stop_hook_active is false, the user explicitly stopped — not a context limit
  if (!stopHookActive) return false;
  if (!lastMessage) return false;

  return CONTEXT_LIMIT_PATTERNS.some(pattern => lastMessage.includes(pattern));
}

/**
 * Get the first matching context-limit pattern, or null.
 *
 * @param {object} [context]
 * @returns {string|null}
 */
export function getMatchingContextPattern(context) {
  const { lastMessage, stopHookActive } = extractReasons(context);
  if (!stopHookActive || !lastMessage) return null;

  for (const pattern of CONTEXT_LIMIT_PATTERNS) {
    if (lastMessage.includes(pattern)) {
      return pattern;
    }
  }
  return null;
}

/**
 * Get all matching context-limit patterns.
 *
 * @param {object} [context]
 * @returns {string[]}
 */
export function getAllMatchingContextPatterns(context) {
  const { lastMessage, stopHookActive } = extractReasons(context);
  if (!stopHookActive || !lastMessage) return [];

  return CONTEXT_LIMIT_PATTERNS.filter(pattern => lastMessage.includes(pattern));
}
