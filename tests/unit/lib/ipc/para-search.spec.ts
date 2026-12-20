/**
 * Unit tests for PARA Search IPC
 * Epic B1: PARA Filesystem - Phase 3
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { paraSearch, type ParaSearchResult, type ParaSearchOptions } from '@/lib/ipc/para';

// Mock tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

describe('para-search IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('paraSearch', () => {
    it('should call invoke with correct parameters', async () => {
      vi.mocked(invoke).mockResolvedValue([]);

      await paraSearch('test query');

      expect(invoke).toHaveBeenCalledWith('para_search', {
        query: 'test query',
        entityTypes: undefined,
        maxResults: 50,
      });
    });

    it('should pass entity type filter', async () => {
      vi.mocked(invoke).mockResolvedValue([]);

      await paraSearch('test', { entityTypes: ['project', 'area'] });

      expect(invoke).toHaveBeenCalledWith('para_search', {
        query: 'test',
        entityTypes: ['project', 'area'],
        maxResults: 50,
      });
    });

    it('should respect max results option', async () => {
      vi.mocked(invoke).mockResolvedValue([]);

      await paraSearch('test', { maxResults: 10 });

      expect(invoke).toHaveBeenCalledWith('para_search', {
        query: 'test',
        entityTypes: undefined,
        maxResults: 10,
      });
    });

    it('should return search results', async () => {
      const mockResults: ParaSearchResult[] = [
        {
          entityType: 'project',
          entityId: 'proj_abc123',
          name: 'Test Project',
          snippet: 'This is a <mark>test</mark> snippet',
          rank: 0.95,
        },
        {
          entityType: 'area',
          entityId: 'area_def456',
          name: 'Health',
          snippet: '<mark>Test</mark> for health area',
          rank: 0.85,
        },
      ];

      vi.mocked(invoke).mockResolvedValue(mockResults);

      const results = await paraSearch('test');

      expect(results).toEqual(mockResults);
      expect(results).toHaveLength(2);
    });

    it('should return empty array when no results', async () => {
      vi.mocked(invoke).mockResolvedValue([]);

      const results = await paraSearch('nonexistent');

      expect(results).toEqual([]);
    });

    it('should propagate errors from invoke', async () => {
      vi.mocked(invoke).mockRejectedValue(new Error('FTS5 syntax error'));

      await expect(paraSearch('bad* query')).rejects.toThrow('FTS5 syntax error');
    });
  });
});
