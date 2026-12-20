/**
 * Structured logger for Orion Agent.
 * Replaces raw console.log with environment-aware logging.
 *
 * - debug/info: Only emit in development (NODE_ENV !== 'production')
 * - warn/error: Always emit regardless of environment
 */

function isDev(): boolean {
  if (typeof process !== 'undefined' && process.env) {
    return process.env.NODE_ENV !== 'production';
  }
  // Fail-safe: suppress debug logs if environment is unknown
  return false;
}

export const logger = {
  debug(msg: string, ...args: unknown[]): void {
    if (isDev()) {
      // eslint-disable-next-line no-console -- Logger wraps console by design
      console.log(`[DEBUG] ${msg}`, ...args);
    }
  },

  info(msg: string, ...args: unknown[]): void {
    if (isDev()) {
      // eslint-disable-next-line no-console -- Logger wraps console by design
      console.log(`[INFO] ${msg}`, ...args);
    }
  },

  warn(msg: string, ...args: unknown[]): void {
    console.warn(`[WARN] ${msg}`, ...args);
  },

  error(msg: string, ...args: unknown[]): void {
    console.error(`[ERROR] ${msg}`, ...args);
  },
};
