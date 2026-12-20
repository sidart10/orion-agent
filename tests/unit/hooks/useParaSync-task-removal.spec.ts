/**
 * useParaSync Task YAML Removal Tests (Phase 3D)
 *
 * Verifies that all task-related YAML sync code has been removed from useParaSync.ts
 * while entity (_meta.yaml) sync remains intact.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, cleanup, waitFor } from '@testing-library/react';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Mock Tauri APIs
const mockListen = vi.fn();
const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

// Mock readDir from Tauri plugin-fs
const mockReadDir = vi.fn();
vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: (...args: unknown[]) => mockReadDir(...args),
}));

// Mock database
const mockDbSelect = vi.fn();
const mockDbExecute = vi.fn();

vi.mock('@/db', () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    execute: (...args: unknown[]) => mockDbExecute(...args),
  },
}));

// Mock ID generator
vi.mock('@/db/schema', () => ({
  generateId: vi.fn((type: string) => `${type}_test123`),
}));

// Mock conflict detection
vi.mock('@/lib/para/conflict-detection', () => ({
  checkConflict: vi.fn(() => ({
    shouldSync: true,
    hasConflict: false,
    fileMtime: Date.now(),
    dbSyncedAt: null,
  })),
}));

// Mock path-service
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: () => '/mock/orion/root',
  META_YAML: '_meta.yaml',
}));

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Import after mocks
import { useParaSync } from '@/hooks/useParaSync';

// ============================================================================
// Source code analysis tests: verify task YAML code is absent from source
// ============================================================================

describe('Phase 3D: Task YAML removal from useParaSync', () => {
  const sourceFilePath = resolve(__dirname, '../../../src/hooks/useParaSync.ts');
  const sourceCode = readFileSync(sourceFilePath, 'utf-8');

  describe('source code does not contain task YAML sync artifacts', () => {
    it('should not contain ParaTaskResult interface', () => {
      // ParaTaskResult was the return type of sync_para_tasks — should be removed
      expect(sourceCode).not.toContain('interface ParaTaskResult');
    });

    it('should not invoke sync_para_tasks', () => {
      // The sync_para_tasks IPC call should be completely removed
      expect(sourceCode).not.toContain("'sync_para_tasks'");
      expect(sourceCode).not.toContain('"sync_para_tasks"');
    });

    it('should not reference tasks.yaml in executable code', () => {
      // Filter out comments — only check non-comment lines
      const executableLines = sourceCode
        .split('\n')
        .filter(line => {
          const trimmed = line.trim();
          return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
        })
        .join('\n');

      expect(executableLines).not.toContain('tasks.yaml');
    });

    it('should not contain tasksSynced counter', () => {
      expect(sourceCode).not.toContain('tasksSynced');
    });

    it('should not contain fileKind in executable code', () => {
      // fileKind has been fully removed — not just the tasks branch
      const executableLines = sourceCode
        .split('\n')
        .filter(line => {
          const trimmed = line.trim();
          return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
        })
        .join('\n');

      expect(executableLines).not.toContain('fileKind');
    });
  });

  describe('source code preserves entity sync artifacts', () => {
    it('should still contain ParaSyncEvent interface', () => {
      expect(sourceCode).toContain('interface ParaSyncEvent');
    });

    it('should still contain ParaSyncResult interface', () => {
      expect(sourceCode).toContain('interface ParaSyncResult');
    });

    it('should still invoke sync_para_entity', () => {
      expect(sourceCode).toContain("'sync_para_entity'");
    });

    it('should still contain performInitialSync function', () => {
      expect(sourceCode).toContain('async function performInitialSync');
    });

    it('should still contain useParaSync export', () => {
      expect(sourceCode).toContain('export function useParaSync');
    });

    it('should still contain upsertParaEntity function', () => {
      expect(sourceCode).toContain('async function upsertParaEntity');
    });

    it('should still contain dispatchParaEntitySynced function', () => {
      expect(sourceCode).toContain('function dispatchParaEntitySynced');
    });

    it('should still listen for orion://para/sync events', () => {
      expect(sourceCode).toContain('orion://para/sync');
    });
  });
});

// ============================================================================
// Behavioral tests: verify runtime behavior after task removal
// ============================================================================

describe('Phase 3D: Runtime behavior after task removal', () => {
  let unlistenFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    unlistenFn = vi.fn();

    // Default: listen resolves with unlisten function
    mockListen.mockResolvedValue(unlistenFn);

    // Default: readDir returns entities with _meta.yaml (no tasks.yaml)
    mockReadDir.mockResolvedValue([
      { name: 'my-project', isDirectory: true },
    ]);

    // Default: sync_para_entity succeeds
    mockInvoke.mockResolvedValue({
      ok: true,
      entity: {
        name: 'my-project',
        path: '/mock/orion/root/Projects/my-project/_meta.yaml',
        fileMtime: Date.now(),
        syncedAt: Date.now(),
      },
    });

    // Default: DB select returns empty (no existing entries)
    mockDbSelect.mockResolvedValue([]);
    mockDbExecute.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('initial sync should NOT call sync_para_tasks', async () => {
    renderHook(() => useParaSync(true));

    // Wait for initial sync to complete
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalled();
    });

    // Verify sync_para_entity was called (entity sync works)
    const invokeCalls = mockInvoke.mock.calls.map(call => call[0]);
    expect(invokeCalls).toContain('sync_para_entity');

    // Verify sync_para_tasks was NEVER called
    expect(invokeCalls).not.toContain('sync_para_tasks');
  });

  it('event listener should NOT call sync_para_tasks for task events', async () => {
    renderHook(() => useParaSync(true));

    // Wait for setup
    await waitFor(() => {
      expect(mockListen).toHaveBeenCalled();
    });

    // Get the event handler
    const [, eventHandler] = mockListen.mock.calls.find(
      (call: unknown[]) => call[0] === 'orion://para/sync'
    ) || [];

    expect(eventHandler).toBeDefined();

    // Clear previous invoke calls from initial sync
    mockInvoke.mockClear();

    // Simulate a task sync event (should be ignored or at least not call sync_para_tasks)
    await eventHandler({
      payload: {
        id: 'test-1',
        entityType: 'project',
        filePath: '/mock/orion/root/Projects/my-project/tasks.yaml',
        fileMtime: Date.now(),
      },
    });

    // sync_para_tasks should NOT have been called
    const invokeCalls = mockInvoke.mock.calls.map(call => call[0]);
    expect(invokeCalls).not.toContain('sync_para_tasks');
  });

  it('event listener should still handle meta entity sync events', async () => {
    renderHook(() => useParaSync(true));

    // Wait for setup
    await waitFor(() => {
      expect(mockListen).toHaveBeenCalled();
    });

    // Get the event handler
    const [, eventHandler] = mockListen.mock.calls.find(
      (call: unknown[]) => call[0] === 'orion://para/sync'
    ) || [];

    expect(eventHandler).toBeDefined();

    // Clear previous invoke calls
    mockInvoke.mockClear();
    mockInvoke.mockResolvedValue({
      ok: true,
      entity: {
        name: 'my-project',
        path: '/mock/orion/root/Projects/my-project/_meta.yaml',
        fileMtime: Date.now(),
        syncedAt: Date.now(),
      },
    });

    // Simulate a meta sync event (should still work)
    await eventHandler({
      payload: {
        id: 'test-2',
        entityType: 'project',
        filePath: '/mock/orion/root/Projects/my-project/_meta.yaml',
        fileMtime: Date.now(),
      },
    });

    // sync_para_entity SHOULD have been called
    const invokeCalls = mockInvoke.mock.calls.map(call => call[0]);
    expect(invokeCalls).toContain('sync_para_entity');
  });
});
