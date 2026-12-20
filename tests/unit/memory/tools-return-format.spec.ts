/**
 * Memory MCP Tools — Return Format Contract Tests
 *
 * Validates that all memory tool handlers return MCP CallToolResult format:
 * { content: [{ type: 'text', text: string }], isError?: boolean }
 *
 * This catches the "expected object, received string" runtime error
 * that occurs when handlers return bare strings.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryMcpServer } from '../../../src-tauri/sidecar/memory/tools.mjs';

type ToolHandler = (input: Record<string, unknown>) => Promise<unknown>;

interface ToolDef {
  name: string;
  handler: ToolHandler;
}

function createMockDeps(invoke: ReturnType<typeof vi.fn>) {
  const tools: ToolDef[] = [];
  const mockTool = (
    name: string,
    _desc: string,
    _schema: unknown,
    handler: ToolHandler,
  ) => {
    const def = { name, handler };
    tools.push(def);
    return def;
  };
  const mockCreateSdkMcpServer = (config: {
    name: string;
    version: string;
    tools: unknown[];
  }) => ({ ...config });
  return {
    tool: mockTool,
    createSdkMcpServer: mockCreateSdkMcpServer,
    log: vi.fn(),
    invoke,
    tools,
  };
}

function getHandler(deps: ReturnType<typeof createMockDeps>, name: string) {
  const t = deps.tools.find((tool) => tool.name === name);
  if (!t) throw new Error(`Tool ${name} not found. Available: ${deps.tools.map((t) => t.name).join(', ')}`);
  return t.handler;
}

/** Validate a return value matches CallToolResult shape */
function assertCallToolResult(result: unknown, description: string) {
  expect(result, `${description}: must be an object`).toBeTypeOf('object');
  expect(result, `${description}: must not be null`).not.toBeNull();
  const r = result as Record<string, unknown>;
  expect(r, `${description}: must have content array`).toHaveProperty('content');
  expect(Array.isArray(r.content), `${description}: content must be array`).toBe(true);
  const content = r.content as Array<Record<string, unknown>>;
  expect(content.length, `${description}: content must not be empty`).toBeGreaterThan(0);
  expect(content[0], `${description}: first block must have type`).toHaveProperty('type', 'text');
  expect(content[0], `${description}: first block must have text`).toHaveProperty('text');
  expect(typeof content[0].text, `${description}: text must be string`).toBe('string');
}

describe('Memory tools return MCP CallToolResult format', () => {
  let mockInvoke: ReturnType<typeof vi.fn>;
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    mockInvoke = vi.fn();
    deps = createMockDeps(mockInvoke);
    createMemoryMcpServer(deps);
  });

  it('knowledge_search: returns CallToolResult with results', async () => {
    mockInvoke.mockResolvedValue([
      { score: 0.8, source: 'para', path: '/test', snippet: 'test memory' },
    ]);
    const result = await getHandler(deps, 'knowledge_search')({ query: 'test' });
    assertCallToolResult(result, 'knowledge_search with results');
  });

  it('knowledge_search: returns CallToolResult when empty', async () => {
    mockInvoke.mockResolvedValue([]);
    const result = await getHandler(deps, 'knowledge_search')({ query: 'test' });
    assertCallToolResult(result, 'knowledge_search empty');
  });

  // remember test REMOVED — tool deleted, writes moved to CLI: `orion knowledge store`

  it('user_profile: returns CallToolResult with data', async () => {
    mockInvoke.mockResolvedValueOnce([{ text: 'Prefers dark mode' }]);
    mockInvoke.mockResolvedValueOnce([
      { source: 'learning', snippet: 'Uses TypeScript' },
    ]);
    const result = await getHandler(deps, 'user_profile')({});
    assertCallToolResult(result, 'user_profile with data');
  });

  it('user_profile: returns CallToolResult when empty', async () => {
    mockInvoke.mockResolvedValue([]);
    const result = await getHandler(deps, 'user_profile')({});
    assertCallToolResult(result, 'user_profile empty');
  });

  // sessions_list, session_history, session_context tests REMOVED in Phase 6.
  // Session read tools migrated to CLI: `orion session list|history|context`.

  it('server is named orion', () => {
    const server = createMemoryMcpServer(deps) as { name: string };
    expect(server.name).toBe('orion');
  });

  it('registers kept tools and excludes removed session tools', () => {
    const toolNames = deps.tools.map((t) => t.name);
    expect(toolNames).toContain('knowledge_search');
    expect(toolNames).not.toContain('recall');  // recall alias removed 2026-05-28 (tool-cleanup bucket A)
    expect(toolNames).toContain('remember');  // Phase 3a (MEM-01) — re-added as MARKDOWN write (not memory_chunks)
    expect(toolNames).toContain('user_profile');
    expect(toolNames).toContain('select_project');
    // Session read tools REMOVED in Phase 6
    expect(toolNames).not.toContain('sessions_list');
    expect(toolNames).not.toContain('session_history');
    expect(toolNames).not.toContain('session_context');
  });
});
