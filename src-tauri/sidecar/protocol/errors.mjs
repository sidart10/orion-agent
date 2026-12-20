/**
 * Error Helpers - Error code mapping and classification
 * Extracted from tool-handler.mjs (TD-009)
 */

// Error code registry:
// 1001 = SDK_ERROR, 1002 = NETWORK_ERROR, 1003 = TIMEOUT_ERROR
// 2001 = AUTH_REQUIRED
// 3001 = RATE_LIMITED, 3003 = BUDGET_EXCEEDED
// 4002 = SUBSCRIPTION_REQUIRED (no active subscription)
// 4003 = FREE_QUOTA_EXCEEDED (free tier credits depleted)
// 4004 = MODEL_RESTRICTED (model requires higher tier)
// 4005 = CREDITS_EXHAUSTED (pro tier, extra usage off or depleted)
// 4006 = NO_PAYMENT_METHOD (pro tier, extra usage on but no PM)
// 4007 = RELOAD_FAILED (pro tier, 3+ consecutive reload failures)
// 9001 = FATAL_ERROR, 9002 = CLI_NOT_FOUND

/**
 * Extract Worker-specific error code from error text.
 * Worker responses embed JSON like {"code":"FREE_QUOTA_EXCEEDED"} in the error body.
 * Returns the code string or null if not found.
 */
export function extractWorkerCode(text) {
  if (!text) return null;
  try {
    const match = String(text).match(/"code"\s*:\s*"([A-Z_]+)"/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Map SDK error subtype to error code
 */
export function getErrorCode(subtype) {
  switch (subtype) {
    case 'error_max_budget_usd':
      return '3003'; // BUDGET_EXCEEDED
    case 'error_max_turns':
      return '1001'; // SDK_ERROR
    case 'error_during_execution':
      return '1001'; // SDK_ERROR
    default:
      return '9001'; // FATAL_ERROR
  }
}

/**
 * Check if error is recoverable
 */
export function isRecoverable(subtype) {
  return subtype === 'error_max_turns';
}

export function detectErrorCode(error) {
  const msg = error.message?.toLowerCase() || '';

  if (msg.includes('rate limit') || msg.includes('429')) {
    return '3001'; // RATE_LIMITED
  }
  if (msg.includes('authentication') || msg.includes('401')) {
    return '2001'; // AUTH_REQUIRED
  }
  if (msg.includes('network') || msg.includes('econnrefused')) {
    return '1002'; // NETWORK_ERROR
  }
  if (msg.includes('timeout')) {
    return '1003'; // TIMEOUT_ERROR
  }
  if (msg.includes('not found') || msg.includes('enoent')) {
    return '9002'; // CLI_NOT_FOUND
  }
  // Worker-specific billing codes (more specific checks before general 402)
  if (msg.includes('credits_exhausted')) {
    return '4005'; // CREDITS_EXHAUSTED
  }
  if (msg.includes('no_payment_method')) {
    return '4006'; // NO_PAYMENT_METHOD
  }
  if (msg.includes('reload_failed')) {
    return '4007'; // RELOAD_FAILED
  }
  if (msg.includes('free_quota_exceeded')) {
    return '4003'; // FREE_QUOTA_EXCEEDED
  }
  if (msg.includes('model_restricted')) {
    return '4004'; // MODEL_RESTRICTED
  }
  if (msg.includes('402') || msg.includes('subscription required') ||
      msg.includes('subscription_required')) {
    return '4002'; // SUBSCRIPTION_REQUIRED
  }

  return '1001'; // SDK_ERROR
}

/**
 * Check if error is network or rate limit related
 */
export function isNetworkOrRateLimit(error) {
  const msg = error.message?.toLowerCase() || '';
  return (
    msg.includes('network') ||
    msg.includes('rate limit') ||
    msg.includes('timeout') ||
    msg.includes('econnrefused')
  );
}
