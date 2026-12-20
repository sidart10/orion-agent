/**
 * Session MCP Tools Tests (B1.20-B1.22)
 *
 * UPDATED: Session tools (sessions_list, session_history, session_context) were
 * removed from MCP in Phase 6 of the MCP-to-CLI migration. They are now CLI
 * commands: `orion session list`, `orion session history`, `orion session context`.
 *
 * This file now verifies that the removed tools do NOT exist in the MCP server,
 * and that the remaining tools still register correctly.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryMcpServer } from '../../../src-tauri/sidecar/memory/tools.mjs';

function createMockDeps(invoke: ReturnType<typeof vi.fn>) {
  const tools: Array<{
    name: string;
    handler: (input: Record<string, unknown>) => Promise<unknown>;
  }> = [];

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

  const mockCreateSdkMcpServer = (config: {
    name: string;
    version: string;
    tools: unknown[];
  }) => ({
    ...config,
    _type: 'mock-mcp-server',
  });

  return {
    tool: mockTool,
    createSdkMcpServer: mockCreateSdkMcpServer,
    log: vi.fn(),
    invoke,
    tools,
  };
}

describe('Session MCP Tools (B1.20-B1.22) -- Post-Migration', () => {
  let mockInvoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke = vi.fn();
  });

  describe('tool registration after session tool removal', () => {
    it('SESSION-001: registers the memory tool set incl. knowledge_search/user_profile/select_project, recall alias removed', () => {
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const toolNames = deps.tools.map((t) => t.name);
      expect(toolNames).toContain('knowledge_search');
      expect(toolNames).not.toContain('recall');  // recall alias removed 2026-05-28 (tool-cleanup bucket A)
      expect(toolNames).toContain('user_profile');
      expect(toolNames).toContain('select_project');
      expect(deps.tools).toHaveLength(20);  // 18 after recall+knowledge_insights removal (2026-05-28); +1 remember (Phase 3a MEM-01, 2026-06-17); +1 reindex (R9 / Phase 8, 2026-06-20)
    });

    it('SESSION-002: session tools are no longer registered', () => {
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      const toolNames = deps.tools.map((t) => t.name);
      // These were migrated to CLI in Phase 6
      expect(toolNames).not.toContain('sessions_list');
      expect(toolNames).not.toContain('session_history');
      expect(toolNames).not.toContain('session_context');
    });

    it('SESSION-003: log line does not reference removed session tools', () => {
      const deps = createMockDeps(mockInvoke);
      createMemoryMcpServer(deps);
      // Should log tool names but NOT the removed session tools
      const logCalls = deps.log.mock.calls.map((c: unknown[]) => String(c[0]));
      const toolLogLine = logCalls.find((l: string) => l.includes('knowledge_search'));
      if (toolLogLine) {
        expect(toolLogLine).not.toContain('sessions_list');
        expect(toolLogLine).not.toContain('session_history');
        expect(toolLogLine).not.toContain('session_context');
      }
    });
  });
});
