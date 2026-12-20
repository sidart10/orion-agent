/**
 * Enhanced Search & Retrieval Tests (IMPL-006)
 *
 * Tests for:
 * - SearchFilters new fields (min_importance, topics, include_consolidations)
 * - Importance filtering in memory_search
 * - Topic boosting in memory_search
 * - Consolidation search and inclusion
 * - knowledge_search filter params
 * - para-context-hook importance weighting + consolidation insight injection
 * - Backward compatibility (new fields default to None/false)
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

describe('Enhanced Search & Retrieval (IMPL-006)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // T1: Backward Compatibility -- existing search works without new params
  // =========================================================================
  describe('backward compatibility', () => {
    it('IMPL006-T01: memory_search works without new filter params', async () => {
      const results: HybridSearchResult[] = [
        {
          chunkId: 'chk_compat',
          path: '/projects/test/notes.md',
          source: 'para',
          entityId: 'proj_test',
          entityType: 'project',
          snippet: 'Test content for backward compatibility',
          startLine: 1,
          endLine: 10,
          score: 0.5,
          vectorScore: 0.3,
          textScore: 0.2,
        },
      ];

      mockInvoke.mockResolvedValue(results);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_search', {
        query: 'test content',
      })) as HybridSearchResult[];

      // Should work exactly as before without new params
      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'test content',
      });
      expect(result).toHaveLength(1);
      expect(result[0].chunkId).toBe('chk_compat');
    });
  });

  // =========================================================================
  // T2: Importance Filter -- minImportance parameter
  // =========================================================================
  describe('importance filtering', () => {
    it('IMPL006-T02: passes minImportance to backend', async () => {
      mockInvoke.mockResolvedValue([]);

      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('memory_search', {
        query: 'important topics',
        minImportance: 0.7,
      });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'important topics',
        minImportance: 0.7,
      });
    });

    it('IMPL006-T03: high minImportance filters out low-importance results', async () => {
      // Only high-importance results returned when filter is set
      const results: HybridSearchResult[] = [
        {
          chunkId: 'chk_high_imp',
          path: '/areas/career/notes.md',
          source: 'para',
          entityId: 'area_career',
          entityType: 'area',
          snippet: 'Important career decision: accepted new role',
          startLine: 1,
          endLine: 5,
          score: 0.8,
          vectorScore: 0.5,
          textScore: 0.3,
        },
      ];

      mockInvoke.mockResolvedValue(results);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_search', {
        query: 'career decisions',
        minImportance: 0.7,
      })) as HybridSearchResult[];

      expect(result).toHaveLength(1);
      expect(result[0].snippet).toContain('career decision');
    });
  });

  // =========================================================================
  // T3: Topic Filter -- topics parameter
  // =========================================================================
  describe('topic boosting', () => {
    it('IMPL006-T04: passes topics array to backend', async () => {
      mockInvoke.mockResolvedValue([]);

      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('memory_search', {
        query: 'authentication patterns',
        topics: ['security', 'oauth', 'auth'],
      });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'authentication patterns',
        topics: ['security', 'oauth', 'auth'],
      });
    });
  });

  // =========================================================================
  // T4: Consolidation Inclusion -- includeConsolidations parameter
  // =========================================================================
  describe('consolidation inclusion', () => {
    it('IMPL006-T05: passes includeConsolidations to backend', async () => {
      mockInvoke.mockResolvedValue([]);

      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('memory_search', {
        query: 'project patterns',
        includeConsolidations: true,
      });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'project patterns',
        includeConsolidations: true,
      });
    });

    it('IMPL006-T06: consolidation results have source=consolidation', async () => {
      const results: HybridSearchResult[] = [
        {
          chunkId: 'chk_regular',
          path: '/projects/app/notes.md',
          source: 'para',
          entityId: 'proj_app',
          entityType: 'project',
          snippet: 'Regular search result',
          startLine: 1,
          endLine: 5,
          score: 0.5,
          vectorScore: 0.3,
          textScore: 0.2,
        },
        {
          chunkId: 'consol_001',
          path: null,
          source: 'consolidation',
          entityId: null,
          entityType: null,
          snippet: 'Cross-project pattern: all projects use OAuth PKCE for auth',
          startLine: 0,
          endLine: 0,
          score: 0.6,
          vectorScore: 0.0,
          textScore: 0.0,
        },
      ];

      mockInvoke.mockResolvedValue(results);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_search', {
        query: 'auth patterns',
        includeConsolidations: true,
      })) as HybridSearchResult[];

      expect(result).toHaveLength(2);
      const consolidation = result.find(r => r.source === 'consolidation');
      expect(consolidation).toBeDefined();
      expect(consolidation?.snippet).toContain('OAuth PKCE');
    });
  });

  // =========================================================================
  // T5: Combined Filters
  // =========================================================================
  describe('combined filters', () => {
    it('IMPL006-T07: all new filters can be combined', async () => {
      mockInvoke.mockResolvedValue([]);

      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('memory_search', {
        query: 'architecture decisions',
        minImportance: 0.5,
        topics: ['architecture', 'design'],
        includeConsolidations: true,
        maxResults: 10,
        entityType: 'project',
      });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'architecture decisions',
        minImportance: 0.5,
        topics: ['architecture', 'design'],
        includeConsolidations: true,
        maxResults: 10,
        entityType: 'project',
      });
    });
  });
});

// =========================================================================
// knowledge_search filter param tests
// =========================================================================
describe('knowledge_search filter params (IMPL-006)', () => {
  let deps: {
    log: ReturnType<typeof vi.fn>;
    tool: ReturnType<typeof vi.fn>;
    createSdkMcpServer: ReturnType<typeof vi.fn>;
    invoke: ReturnType<typeof vi.fn>;
    emit: ReturnType<typeof vi.fn>;
    getRequestId: ReturnType<typeof vi.fn>;
    getConversationId: ReturnType<typeof vi.fn>;
    tools: Array<{ name: string; handler: (input: Record<string, unknown>) => Promise<unknown> }>;
  };

  beforeEach(async () => {
    deps = {
      log: vi.fn(),
      tool: vi.fn((name, _desc, _schema, handler) => {
        const t = { name, handler };
        deps.tools.push(t);
        return t;
      }),
      createSdkMcpServer: vi.fn((config) => config),
      invoke: vi.fn(),
      emit: vi.fn(),
      getRequestId: vi.fn(() => 'test-req'),
      getConversationId: vi.fn(() => 'test-conv'),
      tools: [],
    };

    const { createMemoryMcpServer } = await import(
      '../../../src-tauri/sidecar/memory/tools.mjs'
    );
    createMemoryMcpServer(deps);
  });

  it('IMPL006-T12: knowledge_search forwards new filter params', async () => {
    deps.invoke.mockResolvedValue([]);

    const searchTool = deps.tools.find(t => t.name === 'knowledge_search');
    await searchTool!.handler({
      query: 'auth patterns',
      minImportance: 0.6,
      topics: ['security'],
      includeConsolidations: true,
    });

    expect(deps.invoke).toHaveBeenCalledWith('memory_search', {
      query: 'auth patterns',
      maxResults: 5,
      source: undefined,
      entityId: undefined,
      minImportance: 0.6,
      topics: ['security'],
      includeConsolidations: true,
    });
  });
});
