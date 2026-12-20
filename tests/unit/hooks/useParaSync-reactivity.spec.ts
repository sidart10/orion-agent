/**
 * useParaSync Reactivity Tests
 *
 * TDD RED Phase: Tests for P0 sidebar reactivity fix
 * These tests verify that useParaSync dispatches a custom event
 * after successful entity sync, enabling reactive UI updates.
 *
 * Test IDs: P0-TEST-001, P0-TEST-002
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// Mocks
// =============================================================================

// Mock Tauri APIs
const mockListen = vi.fn();
const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

// Mock Tauri filesystem APIs (for initial sync)
vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: vi.fn().mockResolvedValue([]),
  BaseDirectory: { Home: 'Home' },
}));

vi.mock('@tauri-apps/api/path', () => ({}));

vi.mock('@/lib/path-service', () => ({
  ORION_ROOT: 'Orion',
  PROJECTS_DIR: 'Projects',
  AREAS_DIR: 'Areas',
  RESOURCES_DIR: 'Resources',
  ARCHIVE_DIR: 'Archive',
  INBOX_DIR: 'Inbox',
  ORION_SYSTEM_DIR: '.orion',
  META_YAML: '_meta.yaml',
  CLAUDE_MD: 'CLAUDE.md',
  CONFIG_YAML: 'config.yaml',
  getHomeDir: vi.fn().mockReturnValue('/Users/test'),
  getOrionRoot: vi.fn(() => '/Users/test/Orion'),
  getProjectsDir: vi.fn(() => '/Users/test/Orion/Projects'),
  getAreasDir: vi.fn(() => '/Users/test/Orion/Areas'),
  getResourcesDir: vi.fn(() => '/Users/test/Orion/Resources'),
  getArchiveDir: vi.fn(() => '/Users/test/Orion/Archive'),
  getInboxDir: vi.fn(() => '/Users/test/Orion/Inbox'),
  resolve: vi.fn((...segs: string[]) => `/Users/test/Orion/${segs.join('/')}`),
  resolveTilde: vi.fn((p: string) => p.startsWith('~/') ? `/Users/test/${p.slice(2)}` : p),
  isPathServiceReady: vi.fn(() => true),
  initPathService: vi.fn().mockResolvedValue(undefined),
  _resetPathService: vi.fn(),
  _setHomeDir: vi.fn(),
  buildOrionPath: (...segments: string[]) => ['Orion', ...segments].join('/'),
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

// Mock project store to prevent dynamic import issues
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: vi.fn(() => ({
      loadAllProjects: vi.fn().mockResolvedValue(undefined),
    })),
  },
}));

// Import after mocks
import { useParaSync } from '@/hooks/useParaSync';

// =============================================================================
// Test Suite: Event Emission on Entity Sync
// =============================================================================

describe('useParaSync Reactivity', () => {
  let unlistenFn: ReturnType<typeof vi.fn>;
  let dispatchedEvents: CustomEvent[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    dispatchedEvents = [];

    // Setup listener mock
    unlistenFn = vi.fn();
    mockListen.mockResolvedValue(unlistenFn);

    // Default successful invoke
    mockInvoke.mockResolvedValue({ ok: true });

    // Default empty DB (no existing records)
    mockDbSelect.mockResolvedValue([]);
    mockDbExecute.mockResolvedValue(undefined);

    // Capture dispatched events
    const originalDispatch = window.dispatchEvent.bind(window);
    vi.spyOn(window, 'dispatchEvent').mockImplementation((event) => {
      if (event instanceof CustomEvent && event.type === 'para-entity-synced') {
        dispatchedEvents.push(event);
      }
      return originalDispatch(event);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // P0-TEST-001: Event emission on entity sync
  // ===========================================================================
  describe('P0-TEST-001: Event emission on entity sync', () => {
    it('should dispatch para-entity-synced event after successful project upsert', async () => {
      const now = Date.now();
      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'My Project',
          status: 'active',
          path: '/Users/test/Orion/Projects/my-project/_meta.yaml',
          fileMtime: now,
          syncedAt: now,
        },
      });

      renderHook(() => useParaSync());

      // Wait for listener to be set up
      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      // Simulate para sync event
      await callback({
        payload: {
          id: 'req_001',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
          fileMtime: now,
        },
      });

      // Wait for upsert to complete
      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalled();
      });

      // FAILING ASSERTION: Event should be dispatched after successful upsert
      // This will fail because the feature doesn't exist yet
      await waitFor(() => {
        expect(dispatchedEvents).toHaveLength(1);
        expect(dispatchedEvents[0].type).toBe('para-entity-synced');
        expect(dispatchedEvents[0].detail).toMatchObject({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/my-project/_meta.yaml',
        });
      });
    });

    it('should dispatch para-entity-synced event after successful area upsert', async () => {
      const now = Date.now();
      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Health',
          status: 'active',
          path: '/Users/test/Orion/Areas/health/_meta.yaml',
          fileMtime: now,
          syncedAt: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_002',
          entityType: 'area',
          filePath: '/Users/test/Orion/Areas/health/_meta.yaml',
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalled();
      });

      // FAILING ASSERTION: Event should be dispatched for area entities too
      await waitFor(() => {
        expect(dispatchedEvents).toHaveLength(1);
        expect(dispatchedEvents[0].detail).toMatchObject({
          entityType: 'area',
        });
      });
    });

    it('should include entity name in event detail', async () => {
      const now = Date.now();
      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Special Project',
          status: 'active',
          path: '/Users/test/Orion/Projects/special/_meta.yaml',
          fileMtime: now,
          syncedAt: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_003',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/special/_meta.yaml',
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalled();
      });

      // FAILING ASSERTION: Event detail should contain entity name
      await waitFor(() => {
        expect(dispatchedEvents[0].detail).toMatchObject({
          entityType: 'project',
          entityName: 'Special Project',
        });
      });
    });
  });

  // ===========================================================================
  // P0-TEST-002: No event on sync failure
  // ===========================================================================
  describe('P0-TEST-002: No event on sync failure', () => {
    it('should not dispatch event when invoke returns ok=false', async () => {
      mockInvoke.mockResolvedValue({
        ok: false,
        error: 'YAML_PARSE_ERROR: Invalid syntax',
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_fail_1',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/broken/_meta.yaml',
          fileMtime: Date.now(),
        },
      });

      // Give time for any async operations
      await new Promise((r) => setTimeout(r, 100));

      // Should NOT dispatch event on failure
      expect(dispatchedEvents).toHaveLength(0);
    });

    it('should not dispatch event when invoke throws error', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockInvoke.mockRejectedValue(new Error('Network error'));

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_fail_2',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/error/_meta.yaml',
          fileMtime: Date.now(),
        },
      });

      // Give time for any async operations
      await new Promise((r) => setTimeout(r, 100));

      // Should NOT dispatch event on error
      expect(dispatchedEvents).toHaveLength(0);

      consoleSpy.mockRestore();
    });

    it('should not dispatch event when database upsert fails', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const now = Date.now();

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'DB Error Project',
          status: 'active',
          path: '/Users/test/Orion/Projects/db-fail/_meta.yaml',
          fileMtime: now,
          syncedAt: now,
        },
      });

      // Database fails
      mockDbExecute.mockRejectedValue(new Error('SQLITE_CONSTRAINT'));

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_fail_3',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/db-fail/_meta.yaml',
          fileMtime: now,
        },
      });

      // Wait for error to be logged
      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalled();
      });

      // Should NOT dispatch event when DB upsert fails
      expect(dispatchedEvents).toHaveLength(0);

      consoleSpy.mockRestore();
    });

    it('should not dispatch event when sync returns no entity', async () => {
      mockInvoke.mockResolvedValue({
        ok: true,
        // No entity returned
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_fail_4',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/empty/_meta.yaml',
          fileMtime: Date.now(),
        },
      });

      // Give time for any async operations
      await new Promise((r) => setTimeout(r, 100));

      // Should NOT dispatch event when no entity returned
      expect(dispatchedEvents).toHaveLength(0);
    });
  });
});
