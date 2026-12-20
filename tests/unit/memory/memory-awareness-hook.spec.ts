/**
 * Memory Awareness Hook Tests (Epic 6, Phase 4)
 *
 * Tests the getMemoryContext and extractPromptKeywords functions
 * that will be used by the para-context-hook for automatic
 * memory context injection.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('Memory Awareness Hook (Epic 6, Phase 4)', () => {
  let extractPromptKeywords: (prompt: string) => string[];
  let getMemoryContext: (prompt: string, invoke: any) => Promise<string | null>;
  let mockInvoke: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockInvoke = vi.fn();
    const mod = await import('../../../src-tauri/sidecar/memory/tools.mjs');
    extractPromptKeywords = mod.extractPromptKeywords;
    getMemoryContext = mod.getMemoryContext;
  });

  // =========================================================================
  // Keyword Extraction
  // =========================================================================
  describe('extractPromptKeywords', () => {
    it('MEM-HOOK-001: extracts meaningful keywords from prompt', () => {
      const keywords = extractPromptKeywords('How do I configure Tauri window settings?');
      expect(keywords).toContain('configure');
      expect(keywords).toContain('tauri');
      expect(keywords).toContain('window');
      expect(keywords).toContain('settings');
    });

    it('MEM-HOOK-002: removes stopwords', () => {
      const keywords = extractPromptKeywords('What is the best way to handle this?');
      expect(keywords).not.toContain('what');
      expect(keywords).not.toContain('the');
      expect(keywords).not.toContain('this');
    });

    it('MEM-HOOK-003: returns empty array for empty/null input', () => {
      expect(extractPromptKeywords('')).toEqual([]);
      expect(extractPromptKeywords(null as any)).toEqual([]);
      expect(extractPromptKeywords(undefined as any)).toEqual([]);
    });

    it('MEM-HOOK-004: limits to 8 keywords', () => {
      const longPrompt = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu';
      const keywords = extractPromptKeywords(longPrompt);
      expect(keywords.length).toBeLessThanOrEqual(8);
    });

    it('MEM-HOOK-005: deduplicates keywords', () => {
      const keywords = extractPromptKeywords('tauri tauri tauri setup');
      const unique = new Set(keywords);
      expect(keywords.length).toBe(unique.size);
    });

    it('MEM-HOOK-006: filters short words (< 3 chars)', () => {
      const keywords = extractPromptKeywords('I am ok to go do it');
      // All words are <= 2 chars or stopwords
      expect(keywords.length).toBe(0);
    });
  });

  // =========================================================================
  // getMemoryContext
  // =========================================================================
  describe('getMemoryContext', () => {
    it('MEM-HOOK-007: returns XML-formatted memory context', async () => {
      mockInvoke.mockResolvedValue([
        {
          chunkId: 'chk_1',
          source: 'para',
          entityId: 'proj_app',
          snippet: 'Tauri window configuration with custom title bar',
        },
        {
          chunkId: 'chk_2',
          source: 'session',
          entityId: null,
          snippet: 'Previously discussed Tauri setup',
        },
      ]);

      const result = await getMemoryContext('configure tauri window', mockInvoke);
      expect(result).not.toBeNull();
      expect(result).toContain('<memory-context>');
      expect(result).toContain('</memory-context>');
      expect(result).toContain('[para:proj_app]');
      expect(result).toContain('Tauri window configuration');
      expect(result).toContain('[session]');
    });

    it('MEM-HOOK-008: returns null for empty results', async () => {
      mockInvoke.mockResolvedValue([]);
      const result = await getMemoryContext('configure tauri window', mockInvoke);
      expect(result).toBeNull();
    });

    it('MEM-HOOK-009: returns null when no keywords extracted', async () => {
      const result = await getMemoryContext('', mockInvoke);
      expect(result).toBeNull();
      expect(mockInvoke).not.toHaveBeenCalled();
    });

    it('MEM-HOOK-010: returns null on invoke error (graceful failure)', async () => {
      mockInvoke.mockRejectedValue(new Error('DB locked'));
      const result = await getMemoryContext('configure tauri window', mockInvoke);
      expect(result).toBeNull();
    });

    it('MEM-HOOK-011: passes correct search parameters', async () => {
      mockInvoke.mockResolvedValue([]);
      await getMemoryContext('tauri window configuration', mockInvoke);
      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: expect.any(String),
        maxResults: 3,
        minScore: 0,
      });
    });

    it('MEM-HOOK-012: truncates snippets to 200 chars', async () => {
      const longSnippet = 'A'.repeat(300);
      mockInvoke.mockResolvedValue([
        { chunkId: 'chk_1', source: 'para', entityId: null, snippet: longSnippet },
      ]);
      const result = await getMemoryContext('test query content', mockInvoke);
      expect(result).not.toBeNull();
      // Each line should have snippet truncated to 200
      const lines = result!.split('\n').filter((l: string) => l.startsWith('- ['));
      expect(lines[0].length).toBeLessThan(250); // 200 chars + prefix
    });
  });
});
