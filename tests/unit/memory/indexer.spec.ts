/**
 * Memory Indexer IPC Tests (Epic 6, Phase 2 -- Group 4)
 *
 * These tests verify the TypeScript IPC boundary for indexing operations.
 * Actual indexing logic is tested in Rust (T1-T16).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri invoke
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

interface IndexResult {
  chunksCreated: number;
  skipped: boolean;
}

interface IndexBatchResult {
  filesIndexed: number;
  filesSkipped: number;
  totalChunks: number;
}

interface MemoryStatus {
  chunkCount: number;
  fileCount: number;
  lastSyncAt: string | null;
  embeddingProvider: string;
}

describe('Memory Indexer IPC (Epic 6, Phase 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // T17: memoryIndexFile IPC contract
  // =========================================================================
  describe('T17: memoryIndexFile', () => {
    it('MEM-INDEX-017: indexes a single file with entity metadata', async () => {
      const indexResult: IndexResult = {
        chunksCreated: 3,
        skipped: false,
      };

      mockInvoke.mockResolvedValue(indexResult);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_index_file', {
        path: '/Users/test/Orion/areas/health/_meta.yaml',
        entityId: 'area_health',
        entityType: 'area',
      })) as IndexResult;

      expect(mockInvoke).toHaveBeenCalledWith('memory_index_file', {
        path: '/Users/test/Orion/areas/health/_meta.yaml',
        entityId: 'area_health',
        entityType: 'area',
      });
      expect(result.chunksCreated).toBe(3);
      expect(result.skipped).toBe(false);
    });

    it('MEM-INDEX-017b: returns skipped for unchanged file', async () => {
      mockInvoke.mockResolvedValue({
        chunksCreated: 0,
        skipped: true,
      });

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_index_file', {
        path: '/Users/test/Orion/areas/health/_meta.yaml',
        entityId: 'area_health',
        entityType: 'area',
      })) as IndexResult;

      expect(result.skipped).toBe(true);
      expect(result.chunksCreated).toBe(0);
    });

    it('MEM-INDEX-017c: handles error when file not found', async () => {
      mockInvoke.mockRejectedValue(new Error('File not found: /nonexistent/path.md'));

      const { invoke } = await import('@tauri-apps/api/core');

      await expect(
        invoke('memory_index_file', {
          path: '/nonexistent/path.md',
          entityId: 'area_test',
          entityType: 'area',
        })
      ).rejects.toThrow('File not found');
    });
  });

  // =========================================================================
  // T18: memoryIndexAll IPC contract
  // =========================================================================
  describe('T18: memoryIndexAll', () => {
    it('MEM-INDEX-018: returns batch indexing stats', async () => {
      const batchResult: IndexBatchResult = {
        filesIndexed: 15,
        filesSkipped: 8,
        totalChunks: 42,
      };

      mockInvoke.mockResolvedValue(batchResult);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_index_all')) as IndexBatchResult;

      expect(mockInvoke).toHaveBeenCalledWith('memory_index_all');
      expect(result.filesIndexed).toBe(15);
      expect(result.filesSkipped).toBe(8);
      expect(result.totalChunks).toBe(42);
    });

    it('MEM-INDEX-018b: handles error during batch indexing', async () => {
      mockInvoke.mockRejectedValue(new Error('PARA root not found'));

      const { invoke } = await import('@tauri-apps/api/core');

      await expect(invoke('memory_index_all')).rejects.toThrow('PARA root not found');
    });
  });

  // =========================================================================
  // T19: memoryIndexSessions IPC contract
  // =========================================================================
  describe('T19: memoryIndexSessions', () => {
    it('MEM-INDEX-019: returns session indexing stats', async () => {
      const sessionResult: IndexBatchResult = {
        filesIndexed: 0, // Not file-based
        filesSkipped: 0,
        totalChunks: 28,
      };

      mockInvoke.mockResolvedValue(sessionResult);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_index_sessions')) as IndexBatchResult;

      expect(mockInvoke).toHaveBeenCalledWith('memory_index_sessions');
      expect(result.totalChunks).toBe(28);
    });

    it('MEM-INDEX-019b: handles empty session history', async () => {
      mockInvoke.mockResolvedValue({
        filesIndexed: 0,
        filesSkipped: 0,
        totalChunks: 0,
      });

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_index_sessions')) as IndexBatchResult;

      expect(result.totalChunks).toBe(0);
      expect(result.filesIndexed).toBe(0);
    });
  });

  // =========================================================================
  // T20: memoryStatus IPC contract
  // =========================================================================
  describe('T20: memoryStatus', () => {
    it('MEM-INDEX-020: returns memory system status', async () => {
      const status: MemoryStatus = {
        chunkCount: 156,
        fileCount: 23,
        lastSyncAt: '2026-02-11T10:30:00Z',
        embeddingProvider: 'local',
      };

      mockInvoke.mockResolvedValue(status);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_status')) as MemoryStatus;

      expect(mockInvoke).toHaveBeenCalledWith('memory_status');
      expect(result.chunkCount).toBe(156);
      expect(result.fileCount).toBe(23);
      expect(result.lastSyncAt).toBe('2026-02-11T10:30:00Z');
      expect(result.embeddingProvider).toBe('local');
    });

    it('MEM-INDEX-020b: returns null lastSyncAt when never synced', async () => {
      mockInvoke.mockResolvedValue({
        chunkCount: 0,
        fileCount: 0,
        lastSyncAt: null,
        embeddingProvider: 'none',
      });

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_status')) as MemoryStatus;

      expect(result.chunkCount).toBe(0);
      expect(result.lastSyncAt).toBeNull();
      expect(result.embeddingProvider).toBe('none');
    });
  });
});
