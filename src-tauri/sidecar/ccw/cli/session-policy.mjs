/**
 * CCW CLI Session Policy
 *
 * Controls concurrency limits, idle timeouts, and tool allowlists
 * for CLI executor sessions. Env-configurable via CCW_MAX_SESSIONS,
 * CCW_IDLE_TIMEOUT_MS, CCW_ALLOWED_TOOLS.
 */

// ── Defaults ──────────────────────────────────────────────────────────────

const DEFAULT_MAX_SESSIONS = 3;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const DEFAULT_ALLOWED_TOOLS = ['gemini', 'qwen', 'codex', 'claude', 'opencode'];

// ── SessionPolicy ─────────────────────────────────────────────────────────

export class SessionPolicy {
  /**
   * @param {object} [overrides]
   * @param {number} [overrides.maxSessions]
   * @param {number} [overrides.idleTimeoutMs]
   * @param {string[]} [overrides.allowedTools]
   */
  constructor(overrides = {}) {
    this.maxSessions = overrides.maxSessions
      ?? (parseInt(process.env.CCW_MAX_SESSIONS, 10) || DEFAULT_MAX_SESSIONS);

    this.idleTimeoutMs = overrides.idleTimeoutMs
      ?? (parseInt(process.env.CCW_IDLE_TIMEOUT_MS, 10) || DEFAULT_IDLE_TIMEOUT_MS);

    this.allowedTools = overrides.allowedTools
      ?? (process.env.CCW_ALLOWED_TOOLS
        ? process.env.CCW_ALLOWED_TOOLS.split(',').map(t => t.trim())
        : DEFAULT_ALLOWED_TOOLS);
  }

  /** Check if a tool is allowed by policy. */
  isToolAllowed(tool) {
    return this.allowedTools.includes(tool);
  }

  /** Check if we can start a new session given current active count. */
  canStartSession(activeCount) {
    return activeCount < this.maxSessions;
  }

  /** Check if a session has exceeded the idle timeout. */
  isIdle(lastActivityMs) {
    return (Date.now() - lastActivityMs) > this.idleTimeoutMs;
  }

  /** Get policy summary for logging/status. */
  toJSON() {
    return {
      maxSessions: this.maxSessions,
      idleTimeoutMs: this.idleTimeoutMs,
      allowedTools: this.allowedTools,
    };
  }
}

// ── ActiveSessionTracker ──────────────────────────────────────────────────

export class ActiveSessionTracker {
  /**
   * @param {SessionPolicy} [policy]
   */
  constructor(policy = new SessionPolicy()) {
    this.policy = policy;
    /** @type {Map<string, { tool: string, pid: number, startedAt: number, lastActivityAt: number }>} */
    this.sessions = new Map();
  }

  /**
   * Register a new active session.
   * Throws if policy limit exceeded or tool is disallowed.
   *
   * @param {string} executionId
   * @param {{ tool: string, pid: number }} info
   */
  register(executionId, { tool, pid }) {
    if (!this.policy.canStartSession(this.sessions.size)) {
      throw new Error(
        `Session limit reached (${this.policy.maxSessions}). ` +
        `Active: ${this.sessions.size}. Wait for a session to complete.`
      );
    }
    if (!this.policy.isToolAllowed(tool)) {
      throw new Error(`Tool '${tool}' is not allowed by session policy.`);
    }
    const now = Date.now();
    this.sessions.set(executionId, {
      tool,
      pid,
      startedAt: now,
      lastActivityAt: now,
    });
  }

  /** Update last activity timestamp for a session. */
  touch(executionId) {
    const session = this.sessions.get(executionId);
    if (session) {
      session.lastActivityAt = Date.now();
    }
  }

  /** Update the PID for a session (set after spawn). */
  updatePid(executionId, pid) {
    const session = this.sessions.get(executionId);
    if (session) {
      session.pid = pid;
    }
  }

  /** Remove a session (on completion or cleanup). */
  unregister(executionId) {
    this.sessions.delete(executionId);
  }

  /** Get count of active sessions. */
  get activeCount() {
    return this.sessions.size;
  }

  /**
   * Clean up idle sessions.
   * @returns {string[]} Array of cleaned up execution IDs.
   */
  cleanupIdle() {
    const cleaned = [];
    for (const [id, session] of this.sessions) {
      if (this.policy.isIdle(session.lastActivityAt)) {
        cleaned.push(id);
        this.sessions.delete(id);
      }
    }
    return cleaned;
  }

  /** Get status summary for diagnostics/logging. */
  getStatus() {
    const now = Date.now();
    return {
      active: this.sessions.size,
      limit: this.policy.maxSessions,
      sessions: Array.from(this.sessions.entries()).map(([id, s]) => ({
        id,
        tool: s.tool,
        pid: s.pid,
        runningMs: now - s.startedAt,
      })),
    };
  }
}

// ── Module-level singleton ────────────────────────────────────────────────

/** @type {ActiveSessionTracker | null} */
let _sharedTracker = null;

/**
 * Get the shared session tracker (singleton per sidecar process).
 * Policy overrides are only applied on first call.
 *
 * @param {object} [policyOverrides]
 * @returns {ActiveSessionTracker}
 */
export function getSessionTracker(policyOverrides) {
  if (!_sharedTracker) {
    _sharedTracker = new ActiveSessionTracker(new SessionPolicy(policyOverrides));
  }
  return _sharedTracker;
}
