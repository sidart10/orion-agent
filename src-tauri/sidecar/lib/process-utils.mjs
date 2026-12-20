/**
 * Cross-platform process management utilities.
 * On Windows, SIGTERM is not reliably emitted by Node.js — use SIGINT
 * (mapped to Ctrl+C) for graceful shutdown, with SIGKILL force fallback.
 */

const isWindows = process.platform === 'win32';

/**
 * Gracefully kill a child process (cross-platform).
 * On macOS/Linux: SIGTERM → wait → SIGKILL
 * On Windows: SIGINT (Ctrl+C) → wait → SIGKILL
 * @param {import('child_process').ChildProcess} child
 * @param {{ forceDelayMs?: number }} options
 */
export function gracefulKill(child, { forceDelayMs = 5000 } = {}) {
  if (!child || child.killed) return;

  try {
    child.kill(isWindows ? 'SIGINT' : 'SIGTERM');
  } catch {
    // already dead
    return;
  }

  const forceTimer = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch { /* already dead */ }
  }, forceDelayMs);

  // Don't keep the process alive just for the timer
  if (forceTimer.unref) forceTimer.unref();
}

/**
 * Register graceful shutdown handlers (cross-platform).
 * On macOS/Linux: SIGTERM + SIGINT
 * On Windows: SIGINT + SIGHUP (console close)
 * @param {() => void} handler
 */
export function onShutdown(handler) {
  process.on('SIGTERM', handler);
  process.on('SIGINT', handler);
  if (isWindows) {
    process.on('SIGHUP', handler);
  }
}
