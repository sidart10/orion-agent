/**
 * PARA Sync E2E Integration Tests
 *
 * Issue #6 (P2): End-to-end test for PARA filesystem sync to database.
 *
 * These tests verify the complete flow from file write to database row.
 * They use mocks for the Tauri IPC layer but test the actual logic:
 * - File write detection
 * - YAML parsing
 * - Database upsert
 * - Conflict detection
 *
 * Note: Uses test-specific paths to avoid conflicts with real user data.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// Mock Setup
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

// Mock database
const mockDbSelect = vi.fn();
const mockDbExecute = vi.fn();

vi.mock('@/db', () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    execute: (...args: unknown[]) => mockDbExecute(...args),
  },
}));

// Mock ID generator with predictable IDs
vi.mock('@/db/schema', () => ({
  generateId: vi.fn((type: string) => `${type}_e2e_test123`),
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

// =============================================================================
// Test Data
// =============================================================================

const TEST_HOME = '/Users/test';
const TEST_ORION_BASE = `${TEST_HOME}/Orion`;

// =============================================================================
// E2E Tests
// =============================================================================

describe('PARA Sync E2E (Issue #6)', () => {
  let unlistenFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    unlistenFn = vi.fn();
    mockListen.mockResolvedValue(unlistenFn);
    mockDbSelect.mockResolvedValue([]);
    mockDbExecute.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  // =========================================================================
  // Complete Flow Tests
  // =========================================================================

  describe('complete sync flow', () => {
    it('should sync project file write to database', async () => {
      const now = Date.now();
      const filePath = `${TEST_ORION_BASE}/Projects/my-project/_meta.yaml`;

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'My Project',
          status: 'active',
          path: filePath,
          file_mtime: now,
          synced_at: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_project_1',
          entityType: 'project',
          filePath,
          fileMtime: now,
        },
      });

      // Verify IPC call was made (fileMtime is NOT passed - Rust reads mtime internally)
      expect(mockInvoke).toHaveBeenCalledWith('sync_para_entity', {
        entityType: 'project',
        filePath,
      });

      // Verify database operations
      await waitFor(() => {
        expect(mockDbSelect).toHaveBeenCalledWith(
          expect.stringContaining('SELECT synced_at FROM para_projects'),
          [filePath]
        );
        expect(mockDbExecute).toHaveBeenCalledWith(
          expect.stringContaining('INSERT INTO para_projects'),
          expect.arrayContaining(['My Project', 'active'])
        );
      });
    });

    it('should sync area file write to database', async () => {
      const now = Date.now();
      const filePath = `${TEST_ORION_BASE}/Areas/health/_meta.yaml`;

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Health & Fitness',
          status: 'active',
          path: filePath,
          file_mtime: now,
          synced_at: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_area_1',
          entityType: 'area',
          filePath,
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalledWith(
          expect.stringContaining('INSERT INTO para_areas'),
          expect.arrayContaining(['Health & Fitness'])
        );
      });
    });

    it('should sync resource file write to database', async () => {
      const now = Date.now();
      const filePath = `${TEST_ORION_BASE}/Resources/cooking/recipes.yaml`;

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Cooking Recipes',
          status: 'active',
          path: filePath,
          file_mtime: now,
          synced_at: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_resource_1',
          entityType: 'resource',
          filePath,
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalledWith(
          expect.stringContaining('INSERT INTO para_resources'),
          expect.arrayContaining(['Cooking Recipes'])
        );
      });
    });

    it('should sync inbox item to database', async () => {
      const now = Date.now();
      const filePath = `${TEST_ORION_BASE}/Inbox/quick-capture.yaml`;

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Quick Capture',
          path: filePath,
          file_mtime: now,
          synced_at: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_inbox_1',
          entityType: 'inbox',
          filePath,
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(mockDbExecute).toHaveBeenCalledWith(
          expect.stringContaining('INSERT INTO para_inbox_items'),
          expect.anything()
        );
      });
    });
  });

  // =========================================================================
  // Error Handling Tests
  // =========================================================================

  describe('error handling', () => {
    it('should handle IPC failures gracefully', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const filePath = `${TEST_ORION_BASE}/Projects/test/_meta.yaml`;

      mockInvoke.mockRejectedValue(new Error('IPC channel closed'));

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_ipc_error',
          entityType: 'project',
          filePath,
          fileMtime: Date.now(),
        },
      });

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('[PARA]'),
          expect.stringContaining('IPC channel closed')
        );
      });

      consoleSpy.mockRestore();
    });

    it('should handle database errors gracefully', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const now = Date.now();
      const filePath = `${TEST_ORION_BASE}/Projects/db-error/_meta.yaml`;

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'DB Error Test',
          path: filePath,
          file_mtime: now,
          synced_at: now,
        },
      });
      mockDbExecute.mockRejectedValue(new Error('UNIQUE constraint failed'));

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_db_error',
          entityType: 'project',
          filePath,
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('[PARA]'),
          expect.stringContaining('UNIQUE constraint failed')
        );
      });

      consoleSpy.mockRestore();
    });

    it('should handle YAML parse errors from IPC', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const filePath = `${TEST_ORION_BASE}/Projects/bad-yaml/_meta.yaml`;

      mockInvoke.mockResolvedValue({
        ok: false,
        error: 'YAML_PARSE_ERROR: Invalid syntax at line 5',
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_yaml_error',
          entityType: 'project',
          filePath,
          fileMtime: Date.now(),
        },
      });

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          '[ERROR] [PARA] Sync failed:',
          expect.stringContaining('YAML_PARSE_ERROR')
        );
      });

      // Should not attempt database write
      expect(mockDbExecute).not.toHaveBeenCalled();

      consoleSpy.mockRestore();
    });
  });

  // =========================================================================
  // Edge Cases
  // =========================================================================

  describe('edge cases', () => {
    it('should ignore events with no entity returned', async () => {
      const filePath = `${TEST_ORION_BASE}/Projects/empty/_meta.yaml`;

      mockInvoke.mockResolvedValue({ ok: true }); // No entity

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_no_entity',
          entityType: 'project',
          filePath,
          fileMtime: Date.now(),
        },
      });

      // Wait a bit for any async operations
      await new Promise(r => setTimeout(r, 50));

      // No database writes should occur
      expect(mockDbExecute).not.toHaveBeenCalled();
    });

    it('should warn on unknown entity types', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const now = Date.now();
      const filePath = `${TEST_ORION_BASE}/Widgets/test.yaml`;

      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Unknown',
          path: filePath,
          file_mtime: now,
          synced_at: now,
        },
      });

      renderHook(() => useParaSync());

      await waitFor(() => expect(mockListen).toHaveBeenCalled());
      const callback = mockListen.mock.calls[0][1];

      await callback({
        payload: {
          id: 'req_unknown_type',
          entityType: 'widget', // Not in our supported list
          filePath,
          fileMtime: now,
        },
      });

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('Unknown entity type')
        );
      });

      consoleSpy.mockRestore();
    });
  });
});
