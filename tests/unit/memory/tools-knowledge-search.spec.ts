/**
 * Memory MCP Tools -- knowledge_search Tool Tests (Epic 6, Phase 4)
 *
 * Tests the knowledge_search MCP tool that searches memory via Rust IPC.
 * Verifies correct invoke calls, response formatting, and edge cases.
 *
 * Uses the canvas-tools DI pattern: createMemoryMcpServer({ log, tool, createSdkMcpServer, invoke })
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryMcpServer } from '../../../src-tauri/sidecar/memory/tools.mjs';

/** Mock SDK dependencies (same pattern as canvas-tools tests) */
function createMockDeps(invoke: ReturnType<typeof vi.fn>) {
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
    invoke,
    tools, // for test access
  };
}

/** Get a tool handler by name from the created deps */
function getToolHandler(deps: ReturnType<typeof createMockDeps>, toolName: string) {
  const toolDef = deps.tools.find(t => t.name === toolName);
  if (!toolDef) throw new Error(`Tool ${toolName} not found`);
  return toolDef.handler;
}

/** Extract text from a CallToolResult-shaped response */
function extractText(result: unknown): string {
  const r = result as { content: Array<{ type: string; text: string }> };
  return r.content[0].text;
}

describe('Memory MCP Tools -- knowledge_search (Epic 6, Phase 4)', () => {
  let mockInvoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke = vi.fn();
  });

  describe('T1: knowledge_search tool definition', () => {
    it('MEM-TOOL-001: creates knowledge_search tool with name and description', () => {
      const deps = createMockDeps(mockInvoke);
      const server = createMemoryMcpServer(deps) as { name: string; version: string };
      const recallTool = deps.tools.find(t => t.name === 'knowledge_search');

      expect(recallTool).toBeDefined();
      expect(recallTool!.name).toBe('knowledge_search');
      expect(server.name).toBe('orion');
      expect(server.version).toBe('1.0.0');
    });

    it('MEM-TOOL-002: handler uses default maxResults of 5 when not provided', async () => {
      mockInvoke.mockResolvedValue([]);
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const handler = getToolHandler(deps, 'knowledge_search');

      await handler({ query: 'test' });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', expect.objectContaining({
        query: 'test',
        maxResults: 5,
      }));
    });
  });

  describe('T2: knowledge_search IPC calls', () => {
    it('MEM-TOOL-003: invokes memory_search with correct parameters', async () => {
      mockInvoke.mockResolvedValue([]);
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const handler = getToolHandler(deps, 'knowledge_search');

      await handler({
        query: 'tauri setup',
        maxResults: 3,
        source: 'para',
        entityId: 'proj_myapp',
      });
      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'tauri setup',
        maxResults: 3,
        source: 'para',
        entityId: 'proj_myapp',
      });
    });

    it('MEM-TOOL-004: passes source as undefined when all is selected', async () => {
      mockInvoke.mockResolvedValue([]);
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const handler = getToolHandler(deps, 'knowledge_search');

      await handler({ query: 'test', maxResults: 5, source: 'all' });
      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'test',
        maxResults: 5,
        source: undefined,
        entityId: undefined,
      });
    });
  });

  describe('T3: knowledge_search response formatting', () => {
    it('MEM-TOOL-005: formats results as numbered list with scores', async () => {
      mockInvoke.mockResolvedValue([
        {
          chunkId: 'chk_abc123',
          path: '/projects/myapp/_meta.yaml',
          source: 'para',
          snippet: 'Tauri configuration guide...',
          score: 0.85,
        },
        {
          chunkId: 'chk_def456',
          path: null,
          source: 'session',
          snippet: 'Discussion about window setup...',
          score: 0.72,
        },
      ]);
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const handler = getToolHandler(deps, 'knowledge_search');

      const result = await handler({
        query: 'tauri setup',
        maxResults: 5,
        source: 'all',
      });
      const text = extractText(result);
      expect(text).toContain('[1]');
      expect(text).toContain('(score: 0.85');
      expect(text).toContain('source: para');
      expect(text).toContain('[/projects/myapp/_meta.yaml]');
      expect(text).toContain('Tauri configuration guide...');
      expect(text).toContain('[2]');
      expect(text).toContain('(score: 0.72');
      expect(text).toContain('source: session');
      expect(text).not.toContain('[null]');
    });

    it('MEM-TOOL-006: returns empty message for no results', async () => {
      mockInvoke.mockResolvedValue([]);
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const handler = getToolHandler(deps, 'knowledge_search');

      const result = await handler({
        query: 'nonexistent topic',
        maxResults: 5,
        source: 'all',
      });
      expect(result).toEqual({ content: [{ type: 'text', text: 'No relevant memories found.' }] });
    });
  });

  describe('T4: recall alias removed (2026-05-28 tool-cleanup bucket A)', () => {
    it('MEM-TOOL-007: recall alias tool is no longer registered', () => {
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const aliasTool = deps.tools.find(t => t.name === 'recall');
      expect(aliasTool).toBeUndefined();
    });
  });
});
