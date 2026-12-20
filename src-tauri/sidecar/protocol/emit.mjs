/**
 * Event Emitter - IPC Protocol Output
 * Extracted from sdk-runner.mjs (TD-009)
 *
 * Handles all communication from the Node.js sidecar to the Rust backend:
 * - emit(): Write JSON events to stdout (IPC protocol)
 * - log(): Write debug info to stderr (doesn't interfere with IPC)
 * - debugLog(): Conditional debug logging via ORION_SDK_DEBUG env var
 *
 * CRITICAL: Event types must remain camelCase (toolStart, toolComplete, etc.)
 */

// Once an EPIPE is detected on stdout, the pipe is permanently broken.
// All future emit() calls must be no-ops to prevent recursive death spirals
// where uncaughtException → emit() → EPIPE → uncaughtException → ...
let _pipeDead = false;

/** @returns {boolean} Whether the stdout pipe is known to be broken */
export function isPipeDead() { return _pipeDead; }

// Guard against async EPIPE errors on stdout.
// process.stdout.write() can fire an async 'error' event via WriteWrap.onWriteComplete
// when the Rust parent has closed the read end. Without this handler, the error
// propagates as an uncaughtException and kills the sidecar.
process.stdout.on('error', (err) => {
  if (err?.code === 'EPIPE') {
    _pipeDead = true;
    console.error('[sdk-runner] [stdout] Async EPIPE — pipe marked dead');
  } else {
    console.error(`[sdk-runner] [stdout] Unexpected error: ${err?.message || err}`);
  }
});

// Protocol-3 boot buffer. The Rust host readers (Spec 9 snapshot hardening,
// PR #584) require the child's FIRST TWO stdout lines to be exactly the
// birth-attested hello/ready pair — any other event between them fails the
// handshake and the host is terminated. Boot init between hello and ready
// (agents/mcp reconcile, OAuth singleton) legitimately produces events, so a
// protocol host arms this buffer before hello and flushes right after ready.
// Opt-in: standalone scripts that import emit() are unaffected.
let _bootBuffering = false;
let _bootBuffer = [];

/** Arm the boot buffer. Call before emitting hello; hello/ready always pass. */
export function beginHostProtocolBootBuffer() {
  _bootBuffering = true;
}

/** Stop buffering and emit everything held back, in order. */
export function flushHostProtocolBootBuffer() {
  _bootBuffering = false;
  const queued = _bootBuffer;
  _bootBuffer = [];
  for (const event of queued) emit(event);
}

/**
 * Send JSON event to stdout (IPC to Rust)
 * @param {object} event - Event object with type and data
 */
export function emit(event) {
  if (_pipeDead) return; // Pipe is broken — no-op to prevent recursive EPIPE
  if (_bootBuffering && event?.type !== 'hello' && event?.type !== 'ready') {
    _bootBuffer.push(event);
    debugLog(`BOOT-BUFFERED: ${event?.type}`);
    return;
  }
  const json = JSON.stringify(event);
  debugLog(`EMIT: ${json}`);
  try {
    process.stdout.write(json + '\n');
  } catch (err) {
    if (err?.code === 'EPIPE') {
      _pipeDead = true;
      console.error(`[sdk-runner] [emit] EPIPE — pipe marked dead (event type=${event?.type})`);
    } else {
      throw err;
    }
  }
}

/**
 * Log to stderr (doesn't interfere with IPC protocol)
 * @param {string} message - Log message
 */
export function log(message) {
  console.error(`[sdk-runner] ${message}`);
}

/** Debug-only log - only emits when ORION_SDK_DEBUG=true */
const debugEnabled = process.env.ORION_SDK_DEBUG === 'true';

/**
 * Debug log - only outputs when ORION_SDK_DEBUG=true
 * @param {string} message - Debug message
 */
export function debugLog(message) {
  if (debugEnabled) {
    console.error(`[sdk-runner:debug] ${message}`);
  }
}
