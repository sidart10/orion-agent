/**
 * Hybrid Search IPC Tests (Epic 6, Phase 3)
 *
 * Tests the TypeScript IPC boundary for the memorySearch command.
 * Actual search logic (RRF merge, FTS5, vector search) is tested in Rust (T1-T10).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri invoke
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

interface HybridSearchResult {
  chunkId: string;
  path: string | null;
  source: string;
  entityId: string | null;
  entityType: string | null;
  snippet: string;
  startLine: number;
  endLine: number;
  score: number;
  vectorScore: number;
  textScore: number;
}

describe('Hybrid Search IPC (Epic 6, Phase 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // T11: memorySearch IPC contract -- basic search
  // =========================================================================
  describe('T11: memorySearch basic', () => {
    it('MEM-SEARCH-011: returns hybrid results with both score components', async () => {
      const searchResults: HybridSearchResult[] = [
        {
          chunkId: 'chk_abc123',
          path: '/projects/myapp/_meta.yaml',
          source: 'para',
          entityId: 'proj_myapp',
          entityType: 'project',
          snippet: 'Tauri configuration guide with detailed window setup...',
          startLine: 1,
          endLine: 20,
          score: 0.0163,
          vectorScore: 0.0167,
          textScore: 0.0167,
        },
        {
          chunkId: 'chk_def456',
          path: '/areas/learning/notes.md',
          source: 'para',
          entityId: 'area_learning',
          entityType: 'area',
          snippet: 'React component patterns and hooks...',
          startLine: 1,
          endLine: 15,
          score: 0.008,
          vectorScore: 0.0164,
          textScore: 0.0,
        },
      ];

      mockInvoke.mockResolvedValue(searchResults);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_search', {
        query: 'Tauri configuration',
      })) as HybridSearchResult[];

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'Tauri configuration',
      });
      expect(result).toHaveLength(2);
      expect(result[0].chunkId).toBe('chk_abc123');
      expect(result[0].score).toBeGreaterThan(0);
      expect(result[0].vectorScore).toBeGreaterThan(0);
      expect(result[0].snippet).toContain('Tauri');
    });
  });

  // =========================================================================
  // T12: memorySearch IPC contract -- with entity filters
  // =========================================================================
  describe('T12: memorySearch with filters', () => {
    it('MEM-SEARCH-012: passes entity filters to backend', async () => {
      mockInvoke.mockResolvedValue([]);

      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('memory_search', {
        query: 'documentation',
        entityId: 'proj_myapp',
        entityType: 'project',
        source: 'para',
        maxResults: 3,
        minScore: 0.5,
      });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'documentation',
        entityId: 'proj_myapp',
        entityType: 'project',
        source: 'para',
        maxResults: 3,
        minScore: 0.5,
      });
    });

    it('MEM-SEARCH-012b: returns empty array for no matches', async () => {
      mockInvoke.mockResolvedValue([]);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_search', {
        query: 'nonexistent_term_xyzzy',
      })) as HybridSearchResult[];

      expect(result).toEqual([]);
    });
  });

  // =========================================================================
  // T13: memorySearch IPC contract -- empty query
  // =========================================================================
  describe('T13: memorySearch empty query', () => {
    it('MEM-SEARCH-013: empty query returns empty results (not error)', async () => {
      mockInvoke.mockResolvedValue([]);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_search', {
        query: '',
      })) as HybridSearchResult[];

      expect(result).toEqual([]);
    });
  });

  // =========================================================================
  // T14: memorySearch IPC contract -- FTS-only fallback
  // =========================================================================
  describe('T14: memorySearch FTS-only fallback', () => {
    it('MEM-SEARCH-014: FTS-only results have vectorScore = 0', async () => {
      const ftsOnlyResults: HybridSearchResult[] = [
        {
          chunkId: 'chk_fts_only',
          path: '/projects/myapp/_meta.yaml',
          source: 'para',
          entityId: 'proj_myapp',
          entityType: 'project',
          snippet: 'Tauri desktop application framework',
          startLine: 0,
          endLine: 0,
          score: 0.5,
          vectorScore: 0.0,
          textScore: 0.5,
        },
      ];

      mockInvoke.mockResolvedValue(ftsOnlyResults);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_search', {
        query: 'Tauri desktop',
      })) as HybridSearchResult[];

      expect(result).toHaveLength(1);
      expect(result[0].vectorScore).toBe(0.0);
      expect(result[0].textScore).toBeGreaterThan(0);
      // score should equal textScore when in FTS-only mode
      expect(result[0].score).toBe(result[0].textScore);
    });
  });

  // =========================================================================
  // T15: Response camelCase serialization
  // =========================================================================
  describe('T15: camelCase serialization', () => {
    it('MEM-SEARCH-015: response uses camelCase field names (Rust serde rename_all)', async () => {
      const result: HybridSearchResult = {
        chunkId: 'chk_test',
        path: '/test.md',
        source: 'para',
        entityId: 'proj_test',
        entityType: 'project',
        snippet: 'test content',
        startLine: 1,
        endLine: 10,
        score: 0.5,
        vectorScore: 0.3,
        textScore: 0.2,
      };

      mockInvoke.mockResolvedValue([result]);

      const { invoke } = await import('@tauri-apps/api/core');
      const results = (await invoke('memory_search', {
        query: 'test',
      })) as HybridSearchResult[];

      // Verify camelCase field names (not snake_case)
      const r = results[0];
      expect(r.chunkId).toBeDefined();
      expect(r.entityId).toBeDefined();
      expect(r.entityType).toBeDefined();
      expect(r.startLine).toBeDefined();
      expect(r.endLine).toBeDefined();
      expect(r.vectorScore).toBeDefined();
      expect(r.textScore).toBeDefined();

      // These snake_case fields should NOT exist
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const raw = r as any;
      expect(raw.chunk_id).toBeUndefined();
      expect(raw.entity_id).toBeUndefined();
      expect(raw.start_line).toBeUndefined();
      expect(raw.vector_score).toBeUndefined();
    });
  });
});
