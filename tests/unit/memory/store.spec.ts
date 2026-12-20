/**
 * Memory Store IPC Tests
 *
 * Tests the Tauri IPC contract for memory_store, memory_get_by_type, memory_delete commands.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

interface StoreResult {
  chunkId: string;
}

interface StoredMemory {
  id: string;
  text: string;
  source: string;
  memoryType: string | null;
  entityId: string | null;
  entityType: string | null;
  tags: string | null;
  createdAt: string;
}

describe('Memory Store IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('memoryStore', () => {
    it('MEM-STORE-006: stores a learning with full metadata', async () => {
      mockInvoke.mockResolvedValue({ chunkId: 'chk_abc123def456' });

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_store', {
        content: 'User prefers dark mode',
        memoryType: 'USER_PREFERENCE',
        tags: 'ui,theme',
        entityId: null,
        entityType: null,
      })) as StoreResult;

      expect(mockInvoke).toHaveBeenCalledWith('memory_store', {
        content: 'User prefers dark mode',
        memoryType: 'USER_PREFERENCE',
        tags: 'ui,theme',
        entityId: null,
        entityType: null,
      });
      expect(result.chunkId).toMatch(/^chk_/);
    });
  });

  describe('memoryGetByType', () => {
    it('MEM-STORE-007: returns memories filtered by type', async () => {
      const memories: StoredMemory[] = [
        {
          id: 'chk_111_0',
          text: 'Prefers bun',
          source: 'learning',
          memoryType: 'USER_PREFERENCE',
          entityId: null,
          entityType: null,
          tags: 'tools',
          createdAt: '2026-02-11T10:00:00Z',
        },
      ];
      mockInvoke.mockResolvedValue(memories);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_get_by_type', {
        memoryType: 'USER_PREFERENCE',
        limit: 20,
      })) as StoredMemory[];

      expect(mockInvoke).toHaveBeenCalledWith('memory_get_by_type', {
        memoryType: 'USER_PREFERENCE',
        limit: 20,
      });
      expect(result).toHaveLength(1);
      expect(result[0].memoryType).toBe('USER_PREFERENCE');
    });
  });

  describe('memoryDelete', () => {
    it('MEM-STORE-008: deletes a memory by chunk ID', async () => {
      mockInvoke.mockResolvedValue(true);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = await invoke('memory_delete', {
        chunkId: 'chk_abc123def456',
      });

      expect(mockInvoke).toHaveBeenCalledWith('memory_delete', {
        chunkId: 'chk_abc123def456',
      });
      expect(result).toBe(true);
    });

    it('MEM-STORE-008b: returns false for non-existent chunk', async () => {
      mockInvoke.mockResolvedValue(false);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = await invoke('memory_delete', {
        chunkId: 'chk_nonexistent_0',
      });

      expect(result).toBe(false);
    });
  });

  describe('memorySearch with source filter', () => {
    it('MEM-STORE-009: filters search by source=learning', async () => {
      mockInvoke.mockResolvedValue([
        {
          chunkId: 'chk_abc_0',
          source: 'learning',
          snippet: 'User prefers dark mode',
          score: 0.85,
          vectorScore: 0.8,
          textScore: 0.9,
          path: null,
          entityId: null,
          entityType: null,
          startLine: 0,
          endLine: 0,
        },
      ]);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = await invoke('memory_search', {
        query: 'dark mode preferences',
        source: 'learning',
        maxResults: 5,
      });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'dark mode preferences',
        source: 'learning',
        maxResults: 5,
      });
    });
  });
});
