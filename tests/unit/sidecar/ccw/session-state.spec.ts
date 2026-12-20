/**
 * CCW Session State Service Tests
 *
 * Tests load/save/delete, null vault handling, session ID validation,
 * update merging, and increment logic.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

// ── Test helpers ─────────────────────────────────────────────────────────

function makeTmpDir(): string {
  const dir = join(tmpdir(), `ccw-session-state-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

let mod: any;
let tmpVault: string;

beforeEach(async () => {
  vi.resetModules();
  tmpVault = makeTmpDir();
  process.env.ORION_VAULT_ROOT = tmpVault;
  mod = await import('../../../../src-tauri/sidecar/ccw/services/session-state.mjs');
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
});

// ── validateSessionId ────────────────────────────────────────────────────

describe('validateSessionId', () => {
  it('accepts valid alphanumeric session IDs', () => {
    expect(mod.validateSessionId('abc123')).toBe(true);
    expect(mod.validateSessionId('session_01')).toBe(true);
    expect(mod.validateSessionId('test-session-42')).toBe(true);
  });

  it('rejects empty/null/undefined', () => {
    expect(mod.validateSessionId('')).toBe(false);
    expect(mod.validateSessionId(null)).toBe(false);
    expect(mod.validateSessionId(undefined)).toBe(false);
  });

  it('rejects path traversal attempts', () => {
    expect(mod.validateSessionId('../../../etc')).toBe(false);
    expect(mod.validateSessionId('..%2F..%2F')).toBe(false);
    expect(mod.validateSessionId('.hidden')).toBe(false);
    expect(mod.validateSessionId('-startsWithDash')).toBe(false);
  });

  it('rejects non-string types', () => {
    expect(mod.validateSessionId(123 as any)).toBe(false);
    expect(mod.validateSessionId({} as any)).toBe(false);
  });
});

// ── getSessionStatePath ──────────────────────────────────────────────────

describe('getSessionStatePath', () => {
  it('returns a vault-rooted path for valid session ID', () => {
    const path = mod.getSessionStatePath('sess01', '/projects/foo');
    expect(path).toBeTruthy();
    expect(path).toContain(tmpVault);
    expect(path).toContain('session-sess01.json');
  });

  it('returns null for invalid session ID', () => {
    expect(mod.getSessionStatePath('../bad', '/projects/foo')).toBeNull();
  });

  it('returns null when no vault is active', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const m = await import('../../../../src-tauri/sidecar/ccw/services/session-state.mjs');
    expect(m.getSessionStatePath('sess01', '/projects/foo')).toBeNull();
  });
});

// ── save / load / delete ─────────────────────────────────────────────────

describe('save and load', () => {
  const projectPath = '/Users/example/projects/myapp';
  const sessionId = 'test123';

  it('saves and loads session state', () => {
    const state = { firstLoad: new Date().toISOString(), loadCount: 3, lastPrompt: 'hello' };

    const saved = mod.saveSessionState(sessionId, state, projectPath);
    expect(saved).toBe(true);

    const loaded = mod.loadSessionState(sessionId, projectPath);
    expect(loaded).not.toBeNull();
    expect(loaded.firstLoad).toBe(state.firstLoad);
    expect(loaded.loadCount).toBe(3);
    expect(loaded.lastPrompt).toBe('hello');
  });

  it('returns null when loading non-existent state', () => {
    const loaded = mod.loadSessionState('nonexistent', projectPath);
    expect(loaded).toBeNull();
  });

  it('returns null when state file has invalid fields', () => {
    // Write a state file with missing required fields
    const state = { someOtherField: 'value' };
    mod.saveSessionState(sessionId, state, projectPath);

    const loaded = mod.loadSessionState(sessionId, projectPath);
    expect(loaded).toBeNull();
  });

  it('deletes session state', () => {
    const state = { firstLoad: new Date().toISOString(), loadCount: 1 };
    mod.saveSessionState(sessionId, state, projectPath);

    const deleted = mod.deleteSessionState(sessionId, projectPath);
    expect(deleted).toBe(true);

    const loaded = mod.loadSessionState(sessionId, projectPath);
    expect(loaded).toBeNull();
  });

  it('returns false when deleting non-existent state', () => {
    const deleted = mod.deleteSessionState('nonexistent', projectPath);
    expect(deleted).toBe(false);
  });
});

// ── Null vault handling ──────────────────────────────────────────────────

describe('null vault handling', () => {
  it('saveSessionState returns false when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const m = await import('../../../../src-tauri/sidecar/ccw/services/session-state.mjs');

    const saved = m.saveSessionState('sess01', { firstLoad: 'x', loadCount: 1 }, '/projects/foo');
    expect(saved).toBe(false);
  });

  it('deleteSessionState returns false when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const m = await import('../../../../src-tauri/sidecar/ccw/services/session-state.mjs');

    expect(m.deleteSessionState('sess01', '/projects/foo')).toBe(false);
  });
});

// ── updateSessionState ───────────────────────────────────────────────────

describe('updateSessionState', () => {
  const projectPath = '/Users/example/projects/myapp';

  it('creates new state when none exists', () => {
    const result = mod.updateSessionState('new01', { activeMode: 'write' }, projectPath);
    expect(result).not.toBeNull();
    expect(result.loadCount).toBe(1);
    expect(result.activeMode).toBe('write');
    expect(result.firstLoad).toBeTruthy();
  });

  it('merges with existing state', () => {
    const state = { firstLoad: '2026-01-01T00:00:00Z', loadCount: 5 };
    mod.saveSessionState('merge01', state, projectPath);

    const result = mod.updateSessionState('merge01', { loadCount: 6, activeMode: 'review' }, projectPath);
    expect(result).not.toBeNull();
    expect(result.firstLoad).toBe('2026-01-01T00:00:00Z'); // Preserved
    expect(result.loadCount).toBe(6); // Updated
    expect(result.activeMode).toBe('review'); // Added
  });
});

// ── incrementSessionLoad ─────────────────────────────────────────────────

describe('incrementSessionLoad', () => {
  const projectPath = '/Users/example/projects/myapp';

  it('creates state on first load', () => {
    const result = mod.incrementSessionLoad('inc01', projectPath, 'first prompt');
    expect(result).not.toBeNull();
    expect(result.isFirstPrompt).toBe(true);
    expect(result.state.loadCount).toBe(1);
    expect(result.state.lastPrompt).toBe('first prompt');
  });

  it('increments on subsequent loads', () => {
    mod.incrementSessionLoad('inc02', projectPath, 'prompt1');
    const result = mod.incrementSessionLoad('inc02', projectPath, 'prompt2');
    expect(result).not.toBeNull();
    expect(result.isFirstPrompt).toBe(false);
    expect(result.state.loadCount).toBe(2);
    expect(result.state.lastPrompt).toBe('prompt2');
  });

  it('returns null when no vault', async () => {
    delete process.env.ORION_VAULT_ROOT;
    vi.resetModules();
    const m = await import('../../../../src-tauri/sidecar/ccw/services/session-state.mjs');

    expect(m.incrementSessionLoad('inc03', '/projects/foo', 'prompt')).toBeNull();
  });
});
