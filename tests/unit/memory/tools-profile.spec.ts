/**
 * Memory MCP Tools -- User Profile Tool Tests (Epic 6, Phase 4)
 *
 * Tests the user_profile MCP tool that aggregates user preferences
 * and context from memory.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryMcpServer } from '../../../src-tauri/sidecar/memory/tools.mjs';

/** DI mock following canvas-tools pattern */
function createMockDeps(mockInvoke: ReturnType<typeof vi.fn>) {
  const tools: Array<{ name: string; handler: (input: Record<string, unknown>) => Promise<unknown> }> = [];

  const mockTool = (
    name: string,
    _description: string,
    _schema: Record<string, string>,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
  ) => {
    const toolDef = { name, handler };
    tools.push(toolDef);
    return toolDef;
  };

  const mockCreateSdkMcpServer = (config: { name: string; version: string; tools: unknown[] }) => ({
    ...config,
    _type: 'mock-mcp-server',
  });

  return {
    tool: mockTool,
    createSdkMcpServer: mockCreateSdkMcpServer,
    log: vi.fn(),
    invoke: mockInvoke,
    tools, // for test access
  };
}

describe('Memory MCP Tools -- user_profile (Epic 6, Phase 4)', () => {
  let mockInvoke: ReturnType<typeof vi.fn>;
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke = vi.fn();
    deps = createMockDeps(mockInvoke);
    createMemoryMcpServer(deps);
  });

  /** Extract text from a CallToolResult-shaped response */
  function extractText(result: unknown): string {
    const r = result as { content: Array<{ type: string; text: string }> };
    return r.content[0].text;
  }

  function getProfileHandler() {
    const profile = deps.tools.find(t => t.name === 'user_profile');
    expect(profile).toBeDefined();
    return profile!.handler;
  }

  describe('T7: user_profile tool definition', () => {
    it('MEM-TOOL-015: creates user_profile tool with name and description', () => {
      const profile = deps.tools.find(t => t.name === 'user_profile');
      expect(profile).toBeDefined();
      expect(profile!.name).toBe('user_profile');
    });

    it('MEM-TOOL-016: user_profile handler works when called with empty object', async () => {
      mockInvoke.mockResolvedValue([]);
      const handler = getProfileHandler();
      const result = await handler({});
      // Should return CallToolResult object
      expect(typeof result).toBe('object');
      const r = result as { content: Array<{ type: string; text: string }> };
      expect(r.content[0].type).toBe('text');
    });
  });

  describe('T8: user_profile IPC calls', () => {
    it('MEM-TOOL-017: calls memory_get_by_type for USER_PREFERENCE', async () => {
      mockInvoke.mockResolvedValue([]);
      const handler = getProfileHandler();
      await handler({});
      // Should call memory_get_by_type first
      expect(mockInvoke).toHaveBeenCalledWith('memory_get_by_type', {
        memoryType: 'USER_PREFERENCE',
        limit: 20,
      });
    });

    it('MEM-TOOL-018: calls memory_search for related context', async () => {
      mockInvoke.mockResolvedValue([]);
      const handler = getProfileHandler();
      await handler({});
      // Should also call memory_search
      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'user preferences patterns routines',
        maxResults: 10,
        source: 'learning',
        minScore: 0,
      });
    });
  });

  describe('T9: user_profile response formatting', () => {
    it('MEM-TOOL-019: formats preferences and search results', async () => {
      // First call: memory_get_by_type
      mockInvoke
        .mockResolvedValueOnce([
          { id: 'mem_1', text: 'Prefers dark mode', source: 'learning' },
          { id: 'mem_2', text: 'Uses vim keybindings', source: 'learning' },
        ])
        // Second call: memory_search
        .mockResolvedValueOnce([
          { chunkId: 'chk_1', source: 'session', snippet: 'Discussed preference for TypeScript over JavaScript' },
        ]);

      const handler = getProfileHandler();
      const result = await handler({});
      const text = extractText(result);
      expect(text).toContain('## User Profile');
      expect(text).toContain('### Preferences');
      expect(text).toContain('Prefers dark mode');
      expect(text).toContain('Uses vim keybindings');
      expect(text).toContain('### Related Context');
      expect(text).toContain('TypeScript over JavaScript');
    });

    it('MEM-TOOL-020: returns empty profile message when no data', async () => {
      mockInvoke.mockResolvedValue([]);
      const handler = getProfileHandler();
      const result = await handler({});
      expect(result).toEqual({ content: [{ type: 'text', text: 'No user profile data found.' }] });
    });

    it('MEM-TOOL-021: shows only preferences when no search results', async () => {
      mockInvoke
        .mockResolvedValueOnce([
          { id: 'mem_1', text: 'Likes concise responses', source: 'learning' },
        ])
        .mockResolvedValueOnce([]);

      const handler = getProfileHandler();
      const result = await handler({});
      const text = extractText(result);
      expect(text).toContain('### Preferences');
      expect(text).toContain('Likes concise responses');
      expect(text).not.toContain('### Related Context');
    });
  });
});
