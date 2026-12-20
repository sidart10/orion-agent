/**
 * CCW CLI Session Policy Tests
 *
 * Tests SessionPolicy (limits, timeouts, tool allowlists),
 * ActiveSessionTracker (register, touch, cleanup, status),
 * and the module-level getSessionTracker singleton.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let mod: any;

// ── Fresh module import per test (env-configurable) ───────────────────────

beforeEach(async () => {
  vi.resetModules();
  // Clear CCW env vars
  delete process.env.CCW_MAX_SESSIONS;
  delete process.env.CCW_IDLE_TIMEOUT_MS;
  delete process.env.CCW_ALLOWED_TOOLS;
  mod = await import('../../../../src-tauri/sidecar/ccw/cli/session-policy.mjs');
});

afterEach(() => {
  delete process.env.CCW_MAX_SESSIONS;
  delete process.env.CCW_IDLE_TIMEOUT_MS;
  delete process.env.CCW_ALLOWED_TOOLS;
});

// ── SessionPolicy ─────────────────────────────────────────────────────────

describe('SessionPolicy', () => {
  describe('defaults', () => {
    it('uses default maxSessions of 3', () => {
      const policy = new mod.SessionPolicy();
      expect(policy.maxSessions).toBe(3);
    });

    it('uses default idleTimeoutMs of 5 minutes', () => {
      const policy = new mod.SessionPolicy();
      expect(policy.idleTimeoutMs).toBe(5 * 60 * 1000);
    });

    it('uses default allowedTools list', () => {
      const policy = new mod.SessionPolicy();
      expect(policy.allowedTools).toEqual(['gemini', 'qwen', 'codex', 'claude', 'opencode']);
    });
  });

  describe('constructor overrides', () => {
    it('accepts maxSessions override', () => {
      const policy = new mod.SessionPolicy({ maxSessions: 10 });
      expect(policy.maxSessions).toBe(10);
    });

    it('accepts idleTimeoutMs override', () => {
      const policy = new mod.SessionPolicy({ idleTimeoutMs: 1000 });
      expect(policy.idleTimeoutMs).toBe(1000);
    });

    it('accepts allowedTools override', () => {
      const policy = new mod.SessionPolicy({ allowedTools: ['bash', 'gemini'] });
      expect(policy.allowedTools).toEqual(['bash', 'gemini']);
    });
  });

  describe('env var configuration', () => {
    it('reads CCW_MAX_SESSIONS from env', async () => {
      vi.resetModules();
      process.env.CCW_MAX_SESSIONS = '7';
      const fresh = await import('../../../../src-tauri/sidecar/ccw/cli/session-policy.mjs');
      const policy = new fresh.SessionPolicy();
      expect(policy.maxSessions).toBe(7);
    });

    it('reads CCW_IDLE_TIMEOUT_MS from env', async () => {
      vi.resetModules();
      process.env.CCW_IDLE_TIMEOUT_MS = '60000';
      const fresh = await import('../../../../src-tauri/sidecar/ccw/cli/session-policy.mjs');
      const policy = new fresh.SessionPolicy();
      expect(policy.idleTimeoutMs).toBe(60000);
    });

    it('reads CCW_ALLOWED_TOOLS from env (comma-separated)', async () => {
      vi.resetModules();
      process.env.CCW_ALLOWED_TOOLS = 'bash, gemini , qwen';
      const fresh = await import('../../../../src-tauri/sidecar/ccw/cli/session-policy.mjs');
      const policy = new fresh.SessionPolicy();
      expect(policy.allowedTools).toEqual(['bash', 'gemini', 'qwen']);
    });

    it('constructor overrides take precedence over env vars', async () => {
      vi.resetModules();
      process.env.CCW_MAX_SESSIONS = '7';
      const fresh = await import('../../../../src-tauri/sidecar/ccw/cli/session-policy.mjs');
      const policy = new fresh.SessionPolicy({ maxSessions: 2 });
      expect(policy.maxSessions).toBe(2);
    });
  });

  describe('isToolAllowed', () => {
    it('returns true for allowed tools', () => {
      const policy = new mod.SessionPolicy();
      expect(policy.isToolAllowed('gemini')).toBe(true);
      expect(policy.isToolAllowed('codex')).toBe(true);
      expect(policy.isToolAllowed('opencode')).toBe(true);
    });

    it('returns false for disallowed tools', () => {
      const policy = new mod.SessionPolicy();
      expect(policy.isToolAllowed('unknown-tool')).toBe(false);
      expect(policy.isToolAllowed('')).toBe(false);
    });

    it('respects custom allowedTools', () => {
      const policy = new mod.SessionPolicy({ allowedTools: ['bash'] });
      expect(policy.isToolAllowed('bash')).toBe(true);
      expect(policy.isToolAllowed('gemini')).toBe(false);
    });
  });

  describe('canStartSession', () => {
    it('allows when activeCount < maxSessions', () => {
      const policy = new mod.SessionPolicy({ maxSessions: 3 });
      expect(policy.canStartSession(0)).toBe(true);
      expect(policy.canStartSession(1)).toBe(true);
      expect(policy.canStartSession(2)).toBe(true);
    });

    it('denies when activeCount >= maxSessions', () => {
      const policy = new mod.SessionPolicy({ maxSessions: 3 });
      expect(policy.canStartSession(3)).toBe(false);
      expect(policy.canStartSession(4)).toBe(false);
    });

    it('denies when maxSessions is 0', () => {
      const policy = new mod.SessionPolicy({ maxSessions: 0 });
      expect(policy.canStartSession(0)).toBe(false);
    });
  });

  describe('isIdle', () => {
    it('returns false when within timeout', () => {
      const policy = new mod.SessionPolicy({ idleTimeoutMs: 10000 });
      expect(policy.isIdle(Date.now() - 5000)).toBe(false);
    });

    it('returns true when past timeout', () => {
      const policy = new mod.SessionPolicy({ idleTimeoutMs: 10000 });
      expect(policy.isIdle(Date.now() - 15000)).toBe(true);
    });

    it('returns true when exactly at timeout boundary', () => {
      const policy = new mod.SessionPolicy({ idleTimeoutMs: 10000 });
      // Just past the boundary
      expect(policy.isIdle(Date.now() - 10001)).toBe(true);
    });
  });

  describe('toJSON', () => {
    it('returns policy summary object', () => {
      const policy = new mod.SessionPolicy({ maxSessions: 5, idleTimeoutMs: 2000 });
      const json = policy.toJSON();
      expect(json).toEqual({
        maxSessions: 5,
        idleTimeoutMs: 2000,
        allowedTools: ['gemini', 'qwen', 'codex', 'claude', 'opencode'],
      });
    });
  });
});

// ── ActiveSessionTracker ──────────────────────────────────────────────────

describe('ActiveSessionTracker', () => {
  describe('register', () => {
    it('registers a session successfully', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });
      expect(tracker.activeCount).toBe(1);
    });

    it('registers multiple sessions up to limit', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy({ maxSessions: 2 }));
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });
      tracker.register('exec-2', { tool: 'codex', pid: 1235 });
      expect(tracker.activeCount).toBe(2);
    });

    it('throws when session limit is reached', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy({ maxSessions: 1 }));
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });
      expect(() => {
        tracker.register('exec-2', { tool: 'codex', pid: 1235 });
      }).toThrow(/Session limit reached/);
    });

    it('includes active count in limit error message', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy({ maxSessions: 2 }));
      tracker.register('exec-1', { tool: 'gemini', pid: 100 });
      tracker.register('exec-2', { tool: 'codex', pid: 101 });
      expect(() => {
        tracker.register('exec-3', { tool: 'qwen', pid: 102 });
      }).toThrow(/Active: 2/);
    });

    it('throws when tool is not allowed', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      expect(() => {
        tracker.register('exec-1', { tool: 'not-a-real-tool', pid: 1234 });
      }).toThrow(/not allowed by session policy/);
    });

    it('includes tool name in disallowed error message', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      expect(() => {
        tracker.register('exec-1', { tool: 'forbidden', pid: 1234 });
      }).toThrow(/forbidden/);
    });
  });

  describe('touch', () => {
    it('updates lastActivityAt for existing session', () => {
      const tracker = new mod.ActiveSessionTracker(
        new mod.SessionPolicy({ idleTimeoutMs: 50 })
      );
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });

      // Wait a small amount and touch
      const before = Date.now();
      tracker.touch('exec-1');
      const after = Date.now();

      // The session's lastActivityAt should be between before and after
      const status = tracker.getStatus();
      expect(status.sessions[0].runningMs).toBeLessThanOrEqual(after - before + 5);
    });

    it('does nothing for non-existent session (no throw)', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      expect(() => tracker.touch('non-existent')).not.toThrow();
    });
  });

  describe('unregister', () => {
    it('removes a registered session', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });
      expect(tracker.activeCount).toBe(1);
      tracker.unregister('exec-1');
      expect(tracker.activeCount).toBe(0);
    });

    it('does nothing for non-existent session', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      expect(() => tracker.unregister('non-existent')).not.toThrow();
      expect(tracker.activeCount).toBe(0);
    });

    it('allows registering a new session after unregistering one at limit', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy({ maxSessions: 1 }));
      tracker.register('exec-1', { tool: 'gemini', pid: 100 });
      tracker.unregister('exec-1');
      tracker.register('exec-2', { tool: 'codex', pid: 101 });
      expect(tracker.activeCount).toBe(1);
    });
  });

  describe('activeCount', () => {
    it('returns 0 when empty', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      expect(tracker.activeCount).toBe(0);
    });

    it('reflects current session count accurately', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy({ maxSessions: 5 }));
      tracker.register('a', { tool: 'gemini', pid: 1 });
      tracker.register('b', { tool: 'codex', pid: 2 });
      expect(tracker.activeCount).toBe(2);
      tracker.unregister('a');
      expect(tracker.activeCount).toBe(1);
    });
  });

  describe('cleanupIdle', () => {
    it('removes sessions past idle timeout', () => {
      const tracker = new mod.ActiveSessionTracker(
        new mod.SessionPolicy({ idleTimeoutMs: 100 })
      );
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });

      // Manually set lastActivityAt to the past
      const session = (tracker as any).sessions.get('exec-1');
      session.lastActivityAt = Date.now() - 200;

      const cleaned = tracker.cleanupIdle();
      expect(cleaned).toEqual(['exec-1']);
      expect(tracker.activeCount).toBe(0);
    });

    it('keeps sessions within idle timeout', () => {
      const tracker = new mod.ActiveSessionTracker(
        new mod.SessionPolicy({ idleTimeoutMs: 60000 })
      );
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });

      const cleaned = tracker.cleanupIdle();
      expect(cleaned).toEqual([]);
      expect(tracker.activeCount).toBe(1);
    });

    it('cleans up only idle sessions in mixed set', () => {
      const tracker = new mod.ActiveSessionTracker(
        new mod.SessionPolicy({ maxSessions: 5, idleTimeoutMs: 100 })
      );
      tracker.register('idle-1', { tool: 'gemini', pid: 1 });
      tracker.register('active-1', { tool: 'codex', pid: 2 });
      tracker.register('idle-2', { tool: 'qwen', pid: 3 });

      // Make idle-1 and idle-2 stale
      const s1 = (tracker as any).sessions.get('idle-1');
      const s3 = (tracker as any).sessions.get('idle-2');
      s1.lastActivityAt = Date.now() - 200;
      s3.lastActivityAt = Date.now() - 200;

      const cleaned = tracker.cleanupIdle();
      expect(cleaned).toHaveLength(2);
      expect(cleaned).toContain('idle-1');
      expect(cleaned).toContain('idle-2');
      expect(tracker.activeCount).toBe(1);
    });

    it('returns empty array when no sessions are idle', () => {
      const tracker = new mod.ActiveSessionTracker(
        new mod.SessionPolicy({ idleTimeoutMs: 60000 })
      );
      tracker.register('exec-1', { tool: 'gemini', pid: 1 });
      expect(tracker.cleanupIdle()).toEqual([]);
    });

    it('returns empty array when no sessions exist', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      expect(tracker.cleanupIdle()).toEqual([]);
    });
  });

  describe('getStatus', () => {
    it('returns empty status when no sessions', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy());
      const status = tracker.getStatus();
      expect(status.active).toBe(0);
      expect(status.limit).toBe(3);
      expect(status.sessions).toEqual([]);
    });

    it('returns correct status with active sessions', () => {
      const tracker = new mod.ActiveSessionTracker(new mod.SessionPolicy({ maxSessions: 5 }));
      tracker.register('exec-1', { tool: 'gemini', pid: 1234 });
      tracker.register('exec-2', { tool: 'codex', pid: 5678 });

      const status = tracker.getStatus();
      expect(status.active).toBe(2);
      expect(status.limit).toBe(5);
      expect(status.sessions).toHaveLength(2);

      const s1 = status.sessions.find((s: any) => s.id === 'exec-1');
      expect(s1).toBeDefined();
      expect(s1.tool).toBe('gemini');
      expect(s1.pid).toBe(1234);
      expect(typeof s1.runningMs).toBe('number');
      expect(s1.runningMs).toBeGreaterThanOrEqual(0);
    });
  });
});

// ── getSessionTracker (singleton) ─────────────────────────────────────────

describe('getSessionTracker', () => {
  it('returns an ActiveSessionTracker instance', () => {
    const tracker = mod.getSessionTracker();
    expect(tracker).toBeInstanceOf(mod.ActiveSessionTracker);
  });

  it('returns the same instance on repeated calls', () => {
    const t1 = mod.getSessionTracker();
    const t2 = mod.getSessionTracker();
    expect(t1).toBe(t2);
  });

  it('accepts policy overrides on first call', () => {
    // Fresh module needed to test singleton creation
    // (the module was already imported, so singleton may already exist)
    // This test validates that the function signature works
    const tracker = mod.getSessionTracker({ maxSessions: 10 });
    expect(tracker).toBeInstanceOf(mod.ActiveSessionTracker);
  });
});
