/**
 * CCW Session Stats Service Tests
 *
 * Tests for ccw/services/session-stats.mjs — plain service function (not MCP tool).
 * Returns aggregated statistics about CCW sessions.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let sessionStats: (params: Record<string, never>, deps: { projectPath: string }) => Promise<any>;

let TEST_DIR: string;
let VAULT_ROOT: string;
let PROJECT_PATH: string;

vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  getOrionHome: () => VAULT_ROOT,
  requireVaultRoot: () => VAULT_ROOT,
}));

beforeEach(async () => {
  TEST_DIR = join(tmpdir(), `ccw-session-stats-svc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  VAULT_ROOT = join(TEST_DIR, 'vault');
  PROJECT_PATH = join(TEST_DIR, 'project');
  mkdirSync(PROJECT_PATH, { recursive: true });
  mkdirSync(VAULT_ROOT, { recursive: true });

  const mod = await import('../../../../src-tauri/sidecar/ccw/services/session-stats.mjs');
  sessionStats = mod.sessionStats;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sessionStats export', () => {
  it('exports a sessionStats function', () => {
    expect(typeof sessionStats).toBe('function');
  });
});

describe('sessionStats: empty state', () => {
  it('returns zero counts when no sessions exist', async () => {
    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.totalSessions).toBe(0);
    expect(result.activeSessions).toBe(0);
    expect(result.archivedSessions).toBe(0);
    expect(result.totalTasks).toBe(0);
    expect(result.tasksByMode).toEqual({});
    expect(result.tasksByStatus).toEqual({});
  });

  it('returns a plain object, not MCP content blocks', async () => {
    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    // Must NOT have MCP tool result shape
    expect(result.content).toBeUndefined();
    expect(result.isError).toBeUndefined();

    // Must have direct stat fields
    expect(typeof result.totalSessions).toBe('number');
    expect(typeof result.activeSessions).toBe('number');
    expect(typeof result.archivedSessions).toBe('number');
  });
});

describe('sessionStats: active sessions', () => {
  it('counts active sessions correctly', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 'sess-1.json'), JSON.stringify({
      id: 'sess-1', name: 'test-1', mode: 'autopilot',
      status: 'created', createdAt: new Date().toISOString(), tasks: [],
    }));

    writeFileSync(join(paths.activeDir, 'sess-2.json'), JSON.stringify({
      id: 'sess-2', name: 'test-2', mode: 'tdd',
      status: 'running', createdAt: new Date().toISOString(),
      tasks: [{ id: 't1', status: 'completed' }],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.activeSessions).toBe(2);
    expect(result.totalSessions).toBe(2);
    expect(result.archivedSessions).toBe(0);
  });
});

describe('sessionStats: archived sessions', () => {
  it('counts archived sessions correctly', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.archiveDir, { recursive: true });

    writeFileSync(join(paths.archiveDir, 'arch-1.json'), JSON.stringify({
      id: 'arch-1', name: 'archived-sess', mode: 'plan',
      status: 'archived',
      createdAt: '2026-03-20T10:00:00Z',
      completedAt: '2026-03-20T12:00:00Z',
      tasks: [{ id: 't1', status: 'completed' }],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.archivedSessions).toBe(1);
    expect(result.totalSessions).toBe(1);
    expect(result.activeSessions).toBe(0);
  });
});

describe('sessionStats: task aggregation', () => {
  it('aggregates total tasks across sessions', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 'sess-1.json'), JSON.stringify({
      id: 'sess-1', name: 'multi-task', mode: 'autopilot',
      status: 'running', createdAt: new Date().toISOString(),
      tasks: [
        { id: 't1', status: 'completed' },
        { id: 't2', status: 'completed' },
        { id: 't3', status: 'pending' },
      ],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.totalTasks).toBe(3);
  });

  it('tracks sessions by mode', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 's1.json'), JSON.stringify({
      id: 's1', name: 'a', mode: 'autopilot', status: 'created',
      createdAt: new Date().toISOString(), tasks: [],
    }));
    writeFileSync(join(paths.activeDir, 's2.json'), JSON.stringify({
      id: 's2', name: 'b', mode: 'tdd', status: 'created',
      createdAt: new Date().toISOString(), tasks: [],
    }));
    writeFileSync(join(paths.activeDir, 's3.json'), JSON.stringify({
      id: 's3', name: 'c', mode: 'autopilot', status: 'running',
      createdAt: new Date().toISOString(), tasks: [],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.tasksByMode['autopilot']).toBe(2);
    expect(result.tasksByMode['tdd']).toBe(1);
  });

  it('tracks sessions by status', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 's1.json'), JSON.stringify({
      id: 's1', name: 'a', mode: 'autopilot', status: 'running',
      createdAt: new Date().toISOString(), tasks: [],
    }));
    writeFileSync(join(paths.activeDir, 's2.json'), JSON.stringify({
      id: 's2', name: 'b', mode: 'tdd', status: 'created',
      createdAt: new Date().toISOString(), tasks: [],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.tasksByStatus['running']).toBe(1);
    expect(result.tasksByStatus['created']).toBe(1);
  });
});

describe('sessionStats: resilience', () => {
  it('skips non-JSON files in session directories', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 'README.md'), '# Not a session');
    writeFileSync(join(paths.activeDir, 'sess-1.json'), JSON.stringify({
      id: 'sess-1', name: 'valid', mode: 'autopilot',
      status: 'created', createdAt: new Date().toISOString(), tasks: [],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.activeSessions).toBe(1);
    expect(result.totalSessions).toBe(1);
  });

  it('skips corrupt JSON files without throwing', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 'corrupt.json'), '{{{not valid json');
    writeFileSync(join(paths.activeDir, 'valid.json'), JSON.stringify({
      id: 'valid', name: 'ok', mode: 'autopilot',
      status: 'created', createdAt: new Date().toISOString(), tasks: [],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.activeSessions).toBe(1);
    expect(result.totalSessions).toBe(1);
  });

  it('defaults mode to "default" when missing', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 'no-mode.json'), JSON.stringify({
      id: 'no-mode', name: 'no-mode-sess',
      status: 'created', createdAt: new Date().toISOString(), tasks: [],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.tasksByMode['default']).toBe(1);
  });

  it('defaults status to "unknown" when missing', async () => {
    const { getCcwProjectPaths } = await import('../../../../src-tauri/sidecar/ccw/config/paths.mjs');
    const paths = getCcwProjectPaths(PROJECT_PATH);
    if (!paths) throw new Error('Expected paths to be non-null in test');

    mkdirSync(paths.activeDir, { recursive: true });

    writeFileSync(join(paths.activeDir, 'no-status.json'), JSON.stringify({
      id: 'no-status', name: 'no-status-sess', mode: 'autopilot',
      createdAt: new Date().toISOString(), tasks: [],
    }));

    const result = await sessionStats({}, { projectPath: PROJECT_PATH });

    expect(result.tasksByStatus['unknown']).toBe(1);
  });
});
