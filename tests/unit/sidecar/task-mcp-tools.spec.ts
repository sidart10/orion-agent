/**
 * Task MCP Tools — registration surface tests.
 *
 * HISTORY: this spec originally covered a consolidated `para` tool with an
 * `operation` discriminator (create_task / list_tasks / ...). That tool was
 * split into the current 5-tool PARA surface (query_para, manage_task,
 * manage_entity, link_entities, manage_inbox) — behavioral coverage for the
 * task operations now lives in tests/unit/sidecar/para-mcp-tools.spec.ts.
 *
 * This file keeps the REGISTRATION-level fence on the real module: the orion
 * MCP server must expose the task-management tools, and the H1 spawn gate
 * (allowSpawn) must control spawn_session's presence in the served tool list.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemoryMcpServer } from '../../../src-tauri/sidecar/memory/tools.mjs';

type ToolHandler = (input: Record<string, unknown>) => Promise<unknown>;

interface ToolDef {
  name: string;
  handler: ToolHandler;
}

function createMockDeps(invoke: ReturnType<typeof vi.fn>, extra: Record<string, unknown> = {}) {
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
    emit: vi.fn(),
    getRequestId: vi.fn().mockReturnValue('req_test_123'),
    getConversationId: vi.fn().mockReturnValue('conv_test_456'),
    tools,
    ...extra,
  };
}

// The canonical served surface (gatedTools) with allowSpawn=false.
// `remember` added Phase 3a / MEM-01 (2026-06-17) — per-agent MARKDOWN
// accumulation write tool, positioned right after knowledge_search.
// `reindex` added R9 / Phase 8 (2026-06-20) — enqueue-only index_path signal
// for CLI-captured files, positioned right after remember.
const EXPECTED_SERVED_TOOLS = [
  'knowledge_search',
  'remember',
  'reindex',
  'user_profile',
  'select_project',
  'query_para',
  'manage_task',
  'manage_entity',
  'link_entities',
  'knowledge_graph',
  'manage_inbox',
  'proactive_context',
  'list_sessions',
  'session_transcript',
  'session_summary',
  'peek_session',
  'cross_project_feed',
  'manage_task_run',
  'create_task_comment',
];

describe('Task MCP Tools (orion server registration surface)', () => {
  let mockInvoke: ReturnType<typeof vi.fn>;

  const originalHome = process.env.HOME;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke = vi.fn();
    process.env.HOME = '/home/user';
  });

  afterEach(() => {
    process.env.HOME = originalHome;
  });

  it('TASK-REG-001: registers the task-management tools (manage_task + query_para)', () => {
    const deps = createMockDeps(mockInvoke);
    createMemoryMcpServer(deps);
    const toolNames = deps.tools.map((t) => t.name);
    expect(toolNames).toContain('manage_task');
    expect(toolNames).toContain('query_para');
    expect(toolNames).toContain('manage_entity');
    expect(toolNames).toContain('link_entities');
    expect(toolNames).toContain('manage_inbox');
    expect(toolNames).toContain('select_project');
    expect(toolNames).toContain('knowledge_search');
  });

  it('TASK-REG-002: served tools array matches the canonical 19-tool surface (allowSpawn=false)', () => {
    const deps = createMockDeps(mockInvoke);
    const server = createMemoryMcpServer(deps) as { tools: ToolDef[] };
    expect(server.tools.map((t) => t.name)).toEqual(EXPECTED_SERVED_TOOLS);
  });

  it('TASK-REG-003: log line names the task tools', () => {
    const deps = createMockDeps(mockInvoke);
    createMemoryMcpServer(deps);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('manage_task'),
    );
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('query_para'),
    );
  });

  it('TASK-REG-004: H1 spawn gate — spawn_session served ONLY when allowSpawn=true', () => {
    const gatedDeps = createMockDeps(mockInvoke, { allowSpawn: false });
    const gatedServer = createMemoryMcpServer(gatedDeps) as { tools: ToolDef[] };
    expect(gatedServer.tools.map((t) => t.name)).not.toContain('spawn_session');

    const openDeps = createMockDeps(mockInvoke, { allowSpawn: true });
    const openServer = createMemoryMcpServer(openDeps) as { tools: ToolDef[] };
    expect(openServer.tools.map((t) => t.name)).toContain('spawn_session');
  });

  it('TASK-REG-005: the legacy consolidated `para` tool stays retired', () => {
    const deps = createMockDeps(mockInvoke);
    createMemoryMcpServer(deps);
    const toolNames = deps.tools.map((t) => t.name);
    expect(toolNames).not.toContain('para');
  });
});
