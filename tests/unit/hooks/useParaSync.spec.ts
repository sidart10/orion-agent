/**
 * useParaSync Hook Unit Tests
 *
 * Phase 10: useParaSync Frontend Hook
 * P0 Issue #1: Add database persistence for synced PARA entities
 *
 * Tests the hook that listens for orion://para/sync Tauri events
 * and triggers the sync_para_entity IPC command with database persistence.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, cleanup, waitFor } from '@testing-library/react';

// Mock Tauri APIs
const mockListen = vi.fn();
const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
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
  checkConflict: vi.fn((fileMtime: number, dbSyncedAt: number | null) => ({
    shouldSync: true,
    hasConflict: dbSyncedAt !== null && fileMtime < dbSyncedAt,
    fileMtime,
    dbSyncedAt,
  })),
}));

// Import after mocks
import { useParaSync } from '@/hooks/useParaSync';

describe('useParaSync hook', () => {
  let unlistenFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    unlistenFn = vi.fn();
    mockListen.mockResolvedValue(unlistenFn);
    mockInvoke.mockResolvedValue({ ok: true });
    mockDbSelect.mockResolvedValue([]);
    mockDbExecute.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  // 10.1: Hook listens for paraSync events
  it('should listen for orion://para/sync events', async () => {
    renderHook(() => useParaSync());

    await waitFor(() => {
      expect(mockListen).toHaveBeenCalledWith(
        'orion://para/sync',
        expect.any(Function)
      );
    });
  });

  // 10.2: Hook calls syncParaEntity IPC on event
  it('should invoke sync_para_entity on event', async () => {
    renderHook(() => useParaSync());

    // Get the listener callback
    await waitFor(() => expect(mockListen).toHaveBeenCalled());
    const callback = mockListen.mock.calls[0][1];

    // Simulate event
    await callback({
      payload: {
        id: 'req_123',
        entityType: 'project',
        filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
        fileMtime: 1706889600000,
      },
    });

    // NOTE: fileMtime is NOT passed to Rust - the Rust command reads mtime internally via std::fs
    expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', {
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
    });
  });

  // 10.3: Hook handles errors gracefully
  it('should log error on sync failure without crashing', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockInvoke.mockRejectedValue(new Error('FILE_NOT_FOUND'));

    renderHook(() => useParaSync());

    await waitFor(() => expect(mockListen).toHaveBeenCalled());
    const callback = mockListen.mock.calls[0][1];

    // Simulate event that causes error
    await callback({
      payload: {
        id: 'req_456',
        entityType: 'project',
        filePath: '/nonexistent.yaml',
        fileMtime: 0,
      },
    });

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('[PARA]'),
        expect.stringContaining('FILE_NOT_FOUND')
      );
    });

    consoleSpy.mockRestore();
  });

  // 10.4: Hook unsubscribes on unmount
  it('should unsubscribe on unmount', async () => {
    const { unmount } = renderHook(() => useParaSync());

    await waitFor(() => expect(mockListen).toHaveBeenCalled());

    unmount();

    // Give time for cleanup
    await waitFor(() => {
      expect(unlistenFn).toHaveBeenCalled();
    });
  });

  // 10.5: Hook logs success for synced entities
  it('should log success message when sync completes', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockInvoke.mockResolvedValue({
      ok: true,
      entity: {
        name: 'My Project',
        status: 'active',
        path: '/Users/test/Orion/Projects/my-project/_meta.yaml',
        fileMtime: 1706889600000,
        syncedAt: Date.now(),
      },
    });

    renderHook(() => useParaSync());

    await waitFor(() => expect(mockListen).toHaveBeenCalled());
    const callback = mockListen.mock.calls[0][1];

    await callback({
      payload: {
        id: 'req_789',
        entityType: 'project',
        filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
        fileMtime: 1706889600000,
      },
    });

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('[PARA] Synced project: My Project')
      );
    });

    consoleSpy.mockRestore();
  });

  // 10.6: Hook handles sync result with ok=false
  it('should log error when result has ok=false', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockInvoke.mockResolvedValue({
      ok: false,
      error: 'YAML_PARSE_ERROR: Invalid syntax',
    });

    renderHook(() => useParaSync());

    await waitFor(() => expect(mockListen).toHaveBeenCalled());
    const callback = mockListen.mock.calls[0][1];

    await callback({
      payload: {
        id: 'req_999',
        entityType: 'project',
        filePath: '/Users/test/Orion/Projects/broken/_meta.yaml',
        fileMtime: 1706889600000,
      },
    });

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        '[ERROR] [PARA] Sync failed:',
        'YAML_PARSE_ERROR: Invalid syntax'
      );
    });

    consoleSpy.mockRestore();
  });

  // 10.7: Hook handles multiple events in sequence
  it('should handle multiple events in sequence', async () => {
    mockInvoke.mockResolvedValue({
      ok: true,
      entity: {
        name: 'Test Entity',
        path: '/test/path',
        fileMtime: Date.now(),
        syncedAt: Date.now(),
      },
    });

    renderHook(() => useParaSync());

    await waitFor(() => expect(mockListen).toHaveBeenCalled());
    const callback = mockListen.mock.calls[0][1];

    // Simulate multiple events
    await callback({
      payload: {
        id: 'req_001',
        entityType: 'project',
        filePath: '/Users/test/Orion/Projects/project1/_meta.yaml',
        fileMtime: 1706889600000,
      },
    });

    await callback({
      payload: {
        id: 'req_002',
        entityType: 'area',
        filePath: '/Users/test/Orion/Areas/health/_meta.yaml',
        fileMtime: 1706889700000,
      },
    });

    await callback({
      payload: {
        id: 'req_003',
        entityType: 'resource',
        filePath: '/Users/test/Orion/Resources/templates/_meta.yaml',
        fileMtime: 1706889800000,
      },
    });

    // NOTE: fileMtime is NOT passed to Rust - the Rust command reads mtime internally via std::fs
    expect(mockInvoke).toHaveBeenCalledTimes(3);
    expect(mockInvoke).toHaveBeenNthCalledWith(1, 'sync_para_entity', {
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/project1/_meta.yaml',
    });
    expect(mockInvoke).toHaveBeenNthCalledWith(2, 'sync_para_entity', {
      entityType: 'area',
      filePath: '/Users/test/Orion/Areas/health/_meta.yaml',
    });
    expect(mockInvoke).toHaveBeenNthCalledWith(3, 'sync_para_entity', {
      entityType: 'resource',
      filePath: '/Users/test/Orion/Resources/templates/_meta.yaml',
    });
  });

  // =========================================================================
  // P0 Issue #1: Database Persistence Tests
  // =========================================================================

  describe('database persistence (P0 Issue #1)', () => {
    it('should persist project entity to database on successful sync', async () => {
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

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_persist_1',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
          fileMtime: now,
        },
      });

      // Should query for existing record
      await waitFor(() => {
        expect(mockDbSelect).toHaveBeenCalledWith(
          expect.stringContaining('SELECT synced_at FROM para_projects'),
          ['/Users/test/Orion/Projects/my-project/_meta.yaml']
        );
      });

      // Should insert/update the record
      expect(mockDbExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO para_projects'),
        expect.arrayContaining([
          expect.stringContaining('proj'), // ID starts with proj_
          '/Users/test/Orion/Projects/my-project/_meta.yaml',
          'My Project',
          'active',
          'medium', // default priority
        ])
      );
    });

    it('should persist area entity to database on successful sync', async () => {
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
          id: 'req_persist_2',
          entityType: 'area',
          filePath: '/Users/test/Orion/Areas/health/_meta.yaml',
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalledWith(
          expect.stringContaining('INSERT INTO para_areas'),
          expect.arrayContaining([
            expect.stringContaining('area'), // ID starts with area_
            '/Users/test/Orion/Areas/health/_meta.yaml',
            'Health',
            'active',
          ])
        );
      });
    });

    it('should persist resource entity to database on successful sync', async () => {
      const now = Date.now();
      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Cooking Templates',
          status: 'active',
          path: '/Users/test/Orion/Resources/cooking/_meta.yaml',
          fileMtime: now,
          syncedAt: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_persist_3',
          entityType: 'resource',
          filePath: '/Users/test/Orion/Resources/cooking/_meta.yaml',
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalledWith(
          expect.stringContaining('INSERT INTO para_resources'),
          expect.arrayContaining([
            expect.stringContaining('res'), // ID starts with res_
            '/Users/test/Orion/Resources/cooking/_meta.yaml',
            'Cooking Templates',
            'active',
          ])
        );
      });
    });

    it('should persist inbox entity to database on successful sync', async () => {
      const now = Date.now();
      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Quick Note',
          path: '/Users/test/Orion/Inbox/quick-note.yaml',
          fileMtime: now,
          syncedAt: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_persist_4',
          entityType: 'inbox',
          filePath: '/Users/test/Orion/Inbox/quick-note.yaml',
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalledWith(
          expect.stringContaining('INSERT INTO para_inbox_items'),
          expect.arrayContaining([
            expect.stringContaining('inboxItem'), // ID starts with inbox_
            '/Users/test/Orion/Inbox/quick-note.yaml',
            'capture', // default type
          ])
        );
      });
    });

    it('should check for conflicts before persisting', async () => {
      const now = Date.now();
      const dbSyncedAt = new Date(now - 10000).toISOString(); // 10 seconds earlier

      // Existing record in DB
      mockDbSelect.mockResolvedValue([{ synced_at: dbSyncedAt }]);

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Existing Project',
          status: 'active',
          path: '/Users/test/Orion/Projects/existing/_meta.yaml',
          fileMtime: now,
          syncedAt: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_conflict',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/existing/_meta.yaml',
          fileMtime: now,
        },
      });

      // Should still persist (file-wins policy)
      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalled();
      });
    });

    it('should log warning when conflict detected', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const now = Date.now();
      const dbSyncedAt = new Date(now + 10000).toISOString(); // DB is 10 seconds newer

      // Existing record in DB that's newer than file
      mockDbSelect.mockResolvedValue([{ synced_at: dbSyncedAt }]);

      // File mtime is older than DB
      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Old Project',
          status: 'active',
          path: '/Users/test/Orion/Projects/old/_meta.yaml',
          fileMtime: now - 20000, // File is 20 seconds old
          syncedAt: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_conflict_warn',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/old/_meta.yaml',
          fileMtime: now - 20000,
        },
      });

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('[PARA] Conflict detected')
        );
      });

      consoleSpy.mockRestore();
    });

    it('should not persist when sync returns no entity', async () => {
      mockInvoke.mockResolvedValue({
        ok: true,
        // No entity returned
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_no_entity',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/empty/_meta.yaml',
          fileMtime: Date.now(),
        },
      });

      // Give time for any async operations
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(mockDbExecute).not.toHaveBeenCalled();
    });

    it('should warn and skip unknown entity types', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Unknown Thing',
          path: '/Users/test/Orion/Unknown/thing.yaml',
          fileMtime: Date.now(),
          syncedAt: Date.now(),
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_unknown',
          entityType: 'unknown_type',
          filePath: '/Users/test/Orion/Unknown/thing.yaml',
          fileMtime: Date.now(),
        },
      });

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('Unknown entity type')
        );
      });

      expect(mockDbExecute).not.toHaveBeenCalled();

      consoleSpy.mockRestore();
    });

    it('should handle database errors gracefully', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'DB Error Test',
          path: '/Users/test/Orion/Projects/db-error/_meta.yaml',
          fileMtime: Date.now(),
          syncedAt: Date.now(),
        },
      });

      // Database error on execute
      mockDbExecute.mockRejectedValue(new Error('SQLITE_CONSTRAINT'));

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_db_error',
          entityType: 'project',
          filePath: '/Users/test/Orion/Projects/db-error/_meta.yaml',
          fileMtime: Date.now(),
        },
      });

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('[PARA]'),
          expect.stringContaining('SQLITE_CONSTRAINT')
        );
      });

      consoleSpy.mockRestore();
    });
  });
});
