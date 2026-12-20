/**
 * Sandbox Runtime Wrapper
 *
 * Thin wrapper around @carderne/sandbox-runtime (Anthropic Sandbox Runtime).
 * Provides platform detection, singleton lifecycle, and a narrow public API
 * used by the bash-wrapper and (eventually) network-sensitive tools.
 *
 * Platform support:
 *   - macOS (darwin): sandbox-exec — native
 *   - Linux: bubblewrap — requires `bwrap` on PATH
 *   - Windows: unsupported; callers must fall back to canUseTool prompts
 *
 * @module engine/pi-sandbox/sandbox-runtime
 */

import { createHash } from 'crypto';
import { SandboxManager } from '@carderne/sandbox-runtime';
import { log as defaultLog } from '../../protocol/emit.mjs';
import {
  CREDENTIAL_PATH_FLOOR,
  SECRET_PATH_FLOOR,
} from '../../config/secret-path-floor.mjs';

let initialized = false;
let initPromise = null;
let currentConfigHash = null;  // Detects config drift across sessions

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function patternToRegexSource(pattern) {
  const normalized = String(pattern).replace(/\\/g, '/');
  const pathPattern = normalized.includes('/')
    ? normalized
    : `**/${normalized}`;
  let result = '^';
  for (let i = 0; i < pathPattern.length;) {
    if (pathPattern.slice(i, i + 3) === '**/') {
      result += '(.*/)?';
      i += 3;
    } else if (pathPattern.slice(i, i + 2) === '**') {
      result += '.*';
      i += 2;
    } else if (pathPattern[i] === '*') {
      result += '[^/]*';
      i += 1;
    } else if (pathPattern[i] === '?') {
      result += '[^/]';
      i += 1;
    } else {
      result += pathPattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  return `${result}$`;
}

/**
 * Whether the standalone credential floor (`wrapWithCredentialFloor`) can be
 * applied on this platform. It is a macOS sandbox-exec profile, so only
 * darwin qualifies. Callers check this BEFORE prompting so a user is never
 * asked to approve a command that cannot then run.
 *
 * @returns {boolean}
 */
export function isCredentialFloorAvailable() {
  return process.platform === 'darwin';
}

/**
 * Add a final, nested macOS Seatbelt layer whose only purpose is the
 * credential floor. Nested sandboxes compose, so ordinary allowRead rules in
 * sandbox-runtime cannot re-allow these paths. Unsupported platforms fail
 * closed until an equivalent non-overridable adapter is available.
 */
export function wrapWithCredentialFloor(command) {
  if (process.platform !== 'darwin') {
    throw new Error('[pi-sandbox] mandatory credential floor unavailable on this platform');
  }
  const lines = ['(version 1)', '(allow default)'];
  for (const pattern of CREDENTIAL_PATH_FLOOR) {
    lines.push(`(deny file-read* (regex #${JSON.stringify(patternToRegexSource(pattern))}))`);
  }
  for (const pattern of SECRET_PATH_FLOOR) {
    lines.push(`(deny file-write* (regex #${JSON.stringify(patternToRegexSource(pattern))}))`);
  }
  return `/usr/bin/sandbox-exec -p ${shellQuote(lines.join('\n'))} /bin/sh -c ${shellQuote(command)}`;
}

/**
 * Compute a stable hash of the sandbox config so we can detect when a new
 * session needs re-initialization (vault switch, policy edit, etc.) vs
 * reusing the singleton safely.
 */
function hashConfig(config) {
  return createHash('sha256')
    .update(JSON.stringify(config, Object.keys(config).sort()))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Check whether sandbox-runtime supports the current platform.
 * Returns false on Windows and on Linux without bwrap.
 *
 * @returns {boolean}
 */
export function isSandboxAvailable() {
  if (!SandboxManager.isSupportedPlatform()) return false;
  // On Linux, sandbox-runtime needs bwrap. checkDependencies() validates this.
  const deps = SandboxManager.checkDependencies();
  return deps.satisfied !== false;
}

/**
 * Human-readable reason why the sandbox is unavailable, or null when available.
 * Used to populate canUseTool prompts + telemetry.
 *
 * @returns {string | null}
 */
export function getSandboxUnavailableReason() {
  if (!SandboxManager.isSupportedPlatform()) {
    return `platform ${process.platform} not supported by sandbox-runtime`;
  }
  const deps = SandboxManager.checkDependencies();
  if (deps.satisfied === false) {
    return deps.reason || 'sandbox dependencies not satisfied';
  }
  return null;
}

/**
 * Initialize the SandboxManager singleton exactly once.
 * Safe to call repeatedly — subsequent calls return the first init promise.
 *
 * Idempotent. Callers MUST await before invoking wrapCommand().
 *
 * @param {object} params
 * @param {import('@carderne/sandbox-runtime').SandboxRuntimeConfig} params.config - Runtime policy (fs + network)
 * @param {Function} [params.askCallback] - Sandbox-runtime's "ask user" callback (path/network prompts)
 * @param {Function} [params.log] - Logger
 * @returns {Promise<boolean>} true if sandbox is ready; false if unavailable
 */
export async function initSandbox({ config, askCallback, log = defaultLog }) {
  if (!isSandboxAvailable()) {
    log(`[pi-sandbox] Sandbox unavailable: ${getSandboxUnavailableReason()}`);
    return false;
  }

  const incomingHash = hashConfig(config);

  // Singleton safety: if already initialized with the SAME config, reuse.
  // If the config changed (vault switch, policy edit, new session), RESET
  // the runtime before re-initializing. Otherwise the next session runs
  // under the previous session's policy.
  if (initialized && currentConfigHash === incomingHash) {
    return true;
  }
  if (initialized && currentConfigHash !== incomingHash) {
    log(`[pi-sandbox] Config hash changed (${currentConfigHash} → ${incomingHash}) — resetting`);
    try { await SandboxManager.reset(); } catch (err) {
      log(`[pi-sandbox] Reset failed (non-fatal): ${err?.message || err}`);
    }
    initialized = false;
    initPromise = null;
    currentConfigHash = null;
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      await SandboxManager.initialize(config, askCallback, /* enableLogMonitor */ false);
      initialized = true;
      currentConfigHash = incomingHash;
      log(`[pi-sandbox] Initialized on ${process.platform} (hash=${incomingHash}) — sandboxing ENABLED`);
      return true;
    } catch (err) {
      log(`[pi-sandbox] Initialization failed: ${err?.message || err}`);
      initPromise = null;
      return false;
    }
  })();

  return initPromise;
}

/**
 * Wrap a shell command with sandbox-exec (macOS) or bubblewrap (Linux).
 * Returns the wrapped command string ready to pass to `child_process.spawn`
 * (typically via `sh -c <wrapped>` or equivalent).
 *
 * The caller is responsible for:
 *   - ensuring initSandbox() has resolved successfully
 *   - invoking the returned command via spawn/exec
 *   - handling the violations surfaced via sandbox-runtime's ask callback
 *
 * @param {string} command - Shell command to sandbox
 * @param {object} [opts]
 * @param {string} [opts.binShell] - Shell binary (default /bin/sh)
 * @param {import('@carderne/sandbox-runtime').SandboxRuntimeConfig} [opts.customConfig]
 *   Optional per-call policy override. When provided, this policy is used
 *   INSTEAD of the singleton's init-time policy for this single wrap call.
 *   Useful when the same query needs different sandbox policies per tool
 *   (e.g., F-002 mode-aware CCW CLI policy: analysis vs write mode per spawn).
 *   The singleton is NOT re-initialized — per-call override only.
 * @param {AbortSignal} [opts.abortSignal]
 * @returns {Promise<string>} Wrapped command ready to execute
 * @throws If sandbox is not initialized or platform unsupported
 */
export async function wrapCommand(command, { binShell, customConfig, abortSignal } = {}) {
  if (!initialized) {
    throw new Error('[pi-sandbox] wrapCommand called before initSandbox resolved');
  }
  return SandboxManager.wrapWithSandbox(command, binShell, customConfig, abortSignal);
}

/**
 * Access the live violation store — useful for surfacing block events to
 * Langfuse / session logs / UI telemetry.
 */
export function getViolationStore() {
  if (!initialized) return null;
  return SandboxManager.getSandboxViolationStore();
}

/**
 * Clean up per-command sandbox state. Should be called after each Bash
 * invocation completes so state doesn't leak across tool calls.
 */
export function cleanupAfterCommand() {
  if (initialized) SandboxManager.cleanupAfterCommand();
}

/**
 * Full reset — tears down sandbox. Called on vault switch / sign-out.
 */
export async function resetSandbox() {
  if (initialized) {
    await SandboxManager.reset();
    initialized = false;
    initPromise = null;
    currentConfigHash = null;
  }
}

/**
 * Re-export the annotated-stderr helper so callers can decorate error output
 * with human-readable sandbox violation explanations.
 *
 * @param {string} command
 * @param {string} stderr
 * @returns {string}
 */
export function annotateStderr(command, stderr) {
  if (!initialized) return stderr;
  return SandboxManager.annotateStderrWithSandboxFailures(command, stderr);
}
