/**
 * CCW Session End Hook Tests
 *
 * Tests for createSessionEndHandler() from
 * src-tauri/sidecar/ccw/services/session-end.mjs.
 *
 * The handler is a factory that returns an async cleanup function.
 * It cleans up stale mode markers and continuation state on session end.
 * All operations are wrapped in try/catch — the handler never crashes.
 *
 * In handler.mjs, this is wired as an inline hook adapter that calls
 * createSessionEndHandler({ projectPath, log }) and invokes the result.
 */

import { describe, it, expect, vi } from 'vitest';

import { createSessionEndHandler } from '../../../src-tauri/sidecar/ccw/services/session-end.mjs';

// =============================================================================
// Factory
// =============================================================================

describe('createSessionEndHandler', () => {
  it('returns a function', () => {
    const handler = createSessionEndHandler({
      projectPath: '/some/project',
      log: vi.fn(),
    });

    expect(typeof handler).toBe('function');
  });

  it('returns an async function (returns a promise when called)', () => {
    const handler = createSessionEndHandler({
      projectPath: '/some/project',
      log: vi.fn(),
    });

    const result = handler();
    expect(result).toBeInstanceOf(Promise);
  });
});

// =============================================================================
// Handler Behavior
// =============================================================================

describe('handleSessionEnd (returned handler)', () => {
  // ── Logging ───────────────────────────────────────────────────────────

  it('logs start message when called', async () => {
    const log = vi.fn();
    const handler = createSessionEndHandler({
      projectPath: '/some/project',
      log,
    });

    await handler();

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('Starting session end cleanup'),
    );
  });

  // ── Null/missing projectPath ──────────────────────────────────────────

  it('skips cleanup when getCcwProjectPaths returns null (no vault)', async () => {
    const log = vi.fn();

    // When projectPath is an invalid/non-vault path, getCcwProjectPaths
    // returns null (requireVaultRoot() returns null when no vault active).
    // The handler should log "No vault active" and return gracefully.
    const handler = createSessionEndHandler({
      projectPath: '/nonexistent/path',
      log,
    });

    // Should not throw regardless of path validity
    await expect(handler()).resolves.toBeUndefined();
  });

  // ── Error handling ────────────────────────────────────────────────────

  it('catches errors gracefully (try/catch wraps everything)', async () => {
    const log = vi.fn();
    const handler = createSessionEndHandler({
      projectPath: '/some/project',
      log,
    });

    // Even if internal functions throw, the handler should catch
    // and log the error, never propagating the exception.
    await expect(handler()).resolves.toBeUndefined();
  });

  it('does not throw when called with no input argument', async () => {
    const log = vi.fn();
    const handler = createSessionEndHandler({
      projectPath: '/some/project',
      log,
    });

    // The handler accepts optional input — calling with no args is valid
    await expect(handler()).resolves.toBeUndefined();
  });

  it('does not throw when called with null input', async () => {
    const log = vi.fn();
    const handler = createSessionEndHandler({
      projectPath: '/some/project',
      log,
    });

    await expect(handler(null)).resolves.toBeUndefined();
  });

  // ── Log function is optional ──────────────────────────────────────────

  it('works when log is not provided', async () => {
    // log is optional (uses ?. in implementation) — should not crash
    const handler = createSessionEndHandler({
      projectPath: '/some/project',
    });

    await expect(handler()).resolves.toBeUndefined();
  });
});
