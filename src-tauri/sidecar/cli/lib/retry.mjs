/**
 * Retry with exponential backoff for async API calls.
 * Port of tools/_shared/retry.py to Node.js.
 */

/**
 * Wrap an async function with retry logic.
 * @param {Function} fn - Async function to wrap
 * @param {{ maxAttempts?: number, baseDelay?: number, maxDelay?: number, retryableCodes?: number[] }} opts
 * @returns {Function} Wrapped async function with retry
 */
export function withRetry(fn, { maxAttempts = 3, baseDelay = 2.0, maxDelay = 30.0, retryableCodes = [429, 500, 502, 503] } = {}) {
  return async function (...args) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await fn.apply(this, args);
      } catch (e) {
        const errorStr = String(e);
        const isRetryable = retryableCodes.some(code => errorStr.includes(String(code)));
        if (!isRetryable || attempt === maxAttempts - 1) throw e;
        const delay = Math.min(baseDelay * (2 ** attempt) + Math.random(), maxDelay);
        await new Promise(r => setTimeout(r, delay * 1000));
      }
    }
  };
}
