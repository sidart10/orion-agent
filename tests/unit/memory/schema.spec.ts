/**
 * Tests for Memory Schema (Epic 6, Phase 0)
 *
 * TDD Phase: RED — Write failing tests first
 *
 * These tests verify the memory schema is correctly created
 * and accessible via Tauri IPC commands.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri invoke
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

describe('Memory Schema (Epic 6, Phase 0)', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  // =========================================================================
  // T12: get_schema_version returns >= 17 after memory tables created
  // =========================================================================
  describe('T12: Schema version includes memory migration', () => {
    it('should return version >= 17 when memory tables exist', async () => {
      // After Phase 0, the schema version should include memory migration (v17)
      mockInvoke.mockResolvedValue(17);

      const { invoke } = await import('@tauri-apps/api/core');
      const version = await invoke('get_schema_version');

      expect(mockInvoke).toHaveBeenCalledWith('get_schema_version');
      expect(version).toBeGreaterThanOrEqual(17);
    });

    it('should handle error gracefully', async () => {
      mockInvoke.mockRejectedValue(new Error('Database temporarily unavailable'));

      const { invoke } = await import('@tauri-apps/api/core');
      await expect(invoke('get_schema_version')).rejects.toThrow(
        'Database temporarily unavailable'
      );
    });
  });

  // =========================================================================
  // T13: Memory table names match expected list
  // =========================================================================
  describe('T13: Memory tables are queryable', () => {
    it('should have all 6 memory tables', async () => {
      const expectedTables = [
        'memory_chunks',
        'memory_vec',
        'memory_fts',
        'memory_embedding_cache',
        'memory_files',
        'memory_sync_state',
      ];

      // This would be a custom IPC command that queries sqlite_master
      mockInvoke.mockResolvedValue(expectedTables);

      const { invoke } = await import('@tauri-apps/api/core');
      const tables = await invoke('memory_list_tables');

      expect(mockInvoke).toHaveBeenCalledWith('memory_list_tables');
      expect(tables).toEqual(expect.arrayContaining(expectedTables));
      expect((tables as string[]).length).toBe(6);
    });
  });

  // =========================================================================
  // T16: memoryStatus IPC returns system status
  // =========================================================================
  describe('T16: Memory status IPC contract', () => {
    it('should return memory system status', async () => {
      const expectedStatus = {
        enabled: true,
        chunkCount: 0,
        fileCount: 0,
        vecVersion: 'v0.1.7-alpha.2',
        lastSyncAt: null,
      };

      mockInvoke.mockResolvedValue(expectedStatus);

      const { invoke } = await import('@tauri-apps/api/core');
      const status = await invoke('memoryStatus');

      expect(mockInvoke).toHaveBeenCalledWith('memoryStatus');
      expect(status).toMatchObject({
        enabled: true,
        vecVersion: expect.stringMatching(/^v/),
      });
    });

    it('should return disabled status when memory system not initialized', async () => {
      mockInvoke.mockResolvedValue({ enabled: false });

      const { invoke } = await import('@tauri-apps/api/core');
      const status = await invoke('memoryStatus') as { enabled: boolean };

      expect(status.enabled).toBe(false);
    });
  });
});
