/**
 * PARA MCP Tool Handler Tests
 *
 * Tests the 5 PARA tools registered in memory/tools.mjs via mock invoke.
 * Uses the same DI pattern as memory-tools.spec.ts.
 *
 * Covers: query_para, manage_task, manage_entity, link_entities, manage_inbox
 * Focus: Zod schema validation, invoke routing, scope mapping, vaultRoot guard
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock getOrionHome before importing tools.mjs
vi.mock('../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  getOrionHome: vi.fn(() => '/mock/vault/root'),
}));

// Mock operations.mjs — tools.mjs delegates entity CRUD here
vi.mock('../../../src-tauri/sidecar/para/operations.mjs', () => ({
  createEntity: vi.fn(async () => ({ name: 'Test Entity', path: '/mock/path' })),
  updateEntity: vi.fn(async () => ({})),
  archiveEntity: vi.fn(async () => ({ archivedFrom: 'Projects' })),
  linkEntities: vi.fn(async () => ({})),
  findEntityBySlug: vi.fn(() => ({ entityDir: '/mock/dir', currentMeta: { id: 'proj_resolved' } })),
  addToInbox: vi.fn(async () => ({ filename: 'inbox_item.md', type: 'capture' })),
  processInboxItem: vi.fn(async () => ({})),
}));

// =============================================================================
// Mock factories (same pattern as memory-tools.spec.ts)
// =============================================================================

function createMockDeps() {
  const tools: Array<{
    name: string;
    handler: (input: Record<string, unknown>) => Promise<unknown>;
  }> = [];

  const mockTool = (
    name: string,
    _description: string,
    schema: unknown,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
    _options?: unknown,
  ) => {
    // Validate schema is a Zod object (has safeParseAsync)
    if (schema && typeof schema === 'object' && typeof (schema as any).safeParseAsync !== 'function') {
      throw new Error(
        `Tool "${name}" schema must be a z.object() instance. Got: ${JSON.stringify(schema).substring(0, 100)}`
      );
    }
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
    invoke: vi.fn(),
    emit: vi.fn(),
    getRequestId: vi.fn(() => 'req_test'),
    getConversationId: vi.fn(() => 'conv_test'),
    tools,
  };
}

function getToolHandler(deps: ReturnType<typeof createMockDeps>, toolName: string) {
  const toolDef = deps.tools.find(t => t.name === toolName);
  if (!toolDef) throw new Error(`Tool "${toolName}" not found. Available: ${deps.tools.map(t => t.name).join(', ')}`);
  return toolDef.handler;
}

/** Extract text from a CallToolResult */
function extractText(result: any): string {
  return result?.content?.[0]?.text || '';
}

/** Check if result is an error */
function isError(result: any): boolean {
  return result?.isError === true;
}

// =============================================================================
// Tests
// =============================================================================

describe('PARA MCP Tools', () => {
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(async () => {
    vi.clearAllMocks();
    deps = createMockDeps();
    const { createMemoryMcpServer } = await import(
      '../../../src-tauri/sidecar/memory/tools.mjs'
    );
    createMemoryMcpServer(deps);
  });

  // =========================================================================
  // Zod schema validation (all 5 tools pass safeParseAsync check in mockTool)
  // =========================================================================

  it('all 5 PARA tools registered with valid Zod schemas', () => {
    const paraTools = ['query_para', 'manage_task', 'manage_entity', 'link_entities', 'manage_inbox'];
    const registeredNames = deps.tools.map(t => t.name);
    for (const name of paraTools) {
      expect(registeredNames).toContain(name);
    }
  });

  // =========================================================================
  // query_para
  // =========================================================================

  describe('query_para', () => {
    it('scope=tasks routes to invoke("task_list")', async () => {
      deps.invoke.mockResolvedValue({ tasks: [{ status: 'todo', title: 'Task 1' }] });

      const handler = getToolHandler(deps, 'query_para');
      const result = await handler({ scope: 'tasks', detail: 'summary' });

      expect(deps.invoke).toHaveBeenCalledWith('task_list', expect.objectContaining({
        limit: 20,
      }));
      expect(extractText(result)).toContain('Task 1');
    });

    it('scope=projects maps to type="project" for invoke("para_list_entities")', async () => {
      deps.invoke.mockResolvedValue({ entities: [] });

      const handler = getToolHandler(deps, 'query_para');
      await handler({ scope: 'projects', detail: 'counts' });

      expect(deps.invoke).toHaveBeenCalledWith('para_list_entities', expect.objectContaining({
        type: 'project',
      }));
    });

    it('scope=areas maps to type="area"', async () => {
      deps.invoke.mockResolvedValue({ entities: [] });

      const handler = getToolHandler(deps, 'query_para');
      await handler({ scope: 'areas', detail: 'counts' });

      expect(deps.invoke).toHaveBeenCalledWith('para_list_entities', expect.objectContaining({
        type: 'area',
      }));
    });

    it('scope=resources maps to type="resource"', async () => {
      deps.invoke.mockResolvedValue({ entities: [] });

      const handler = getToolHandler(deps, 'query_para');
      await handler({ scope: 'resources', detail: 'counts' });

      expect(deps.invoke).toHaveBeenCalledWith('para_list_entities', expect.objectContaining({
        type: 'resource',
      }));
    });

    it('scope=inbox routes to invoke("para_list_inbox")', async () => {
      deps.invoke.mockResolvedValue({ items: [] });

      const handler = getToolHandler(deps, 'query_para');
      const result = await handler({ scope: 'inbox', detail: 'summary' });

      expect(deps.invoke).toHaveBeenCalledWith('para_list_inbox', expect.objectContaining({
        limit: 20,
      }));
      expect(extractText(result)).toContain('Inbox is empty');
    });

    it('scope=overview calls 3 invokes in parallel', async () => {
      deps.invoke
        .mockResolvedValueOnce({ entities: [] })  // projects
        .mockResolvedValueOnce({ tasks: [] })      // tasks
        .mockResolvedValueOnce({ items: [] });     // inbox

      const handler = getToolHandler(deps, 'query_para');
      const result = await handler({ scope: 'overview' });

      expect(deps.invoke).toHaveBeenCalledWith('para_list_entities', expect.objectContaining({ type: 'project' }));
      expect(deps.invoke).toHaveBeenCalledWith('task_list', expect.anything());
      expect(deps.invoke).toHaveBeenCalledWith('para_list_inbox', expect.anything());
      expect(extractText(result)).toContain('Projects:');
    });

    it('passes filter.status through to task_list', async () => {
      deps.invoke.mockResolvedValue({ tasks: [] });

      const handler = getToolHandler(deps, 'query_para');
      await handler({ scope: 'tasks', detail: 'summary', filter: { status: 'blocked' } });

      expect(deps.invoke).toHaveBeenCalledWith('task_list', expect.objectContaining({
        status: 'blocked',
      }));
    });

    it('returns error result on invoke failure', async () => {
      deps.invoke.mockRejectedValue(new Error('DB connection failed'));

      const handler = getToolHandler(deps, 'query_para');
      const result = await handler({ scope: 'tasks', detail: 'summary' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('DB connection failed');
    });
  });

  // =========================================================================
  // manage_task
  // =========================================================================

  describe('manage_task', () => {
    it('action=create calls invoke("task_create") with title', async () => {
      deps.invoke.mockResolvedValue({ id: 'task_new_123' });

      const handler = getToolHandler(deps, 'manage_task');
      const result = await handler({
        action: 'create',
        title: 'Write tests',
        status: 'todo',
        priority: 2,
      });

      expect(deps.invoke).toHaveBeenCalledWith('task_create', expect.objectContaining({
        title: 'Write tests',
        status: 'todo',
        priority: 2,
      }));
      expect(extractText(result)).toContain('Created task');
      expect(extractText(result)).toContain('Write tests');
    });

    it('action=create requires title', async () => {
      const handler = getToolHandler(deps, 'manage_task');
      const result = await handler({ action: 'create' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('title is required');
      expect(deps.invoke).not.toHaveBeenCalled();
    });

    it('action=update calls invoke("task_update") with taskId + changes', async () => {
      deps.invoke.mockResolvedValue({});

      const handler = getToolHandler(deps, 'manage_task');
      const result = await handler({
        action: 'update',
        taskId: 'task_abc',
        status: 'in_progress',
        priority: 1,
      });

      expect(deps.invoke).toHaveBeenCalledWith('task_update', expect.objectContaining({
        taskId: 'task_abc',
        status: 'in_progress',
        priority: 1,
      }));
      expect(extractText(result)).toContain('Updated task task_abc');
    });

    it('action=update requires taskId', async () => {
      const handler = getToolHandler(deps, 'manage_task');
      const result = await handler({ action: 'update', status: 'done' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('taskId is required');
    });

    it('action=complete calls invoke("task_complete")', async () => {
      deps.invoke.mockResolvedValue({});

      const handler = getToolHandler(deps, 'manage_task');
      const result = await handler({ action: 'complete', taskId: 'task_fin' });

      expect(deps.invoke).toHaveBeenCalledWith('task_complete', { taskId: 'task_fin' });
      expect(extractText(result)).toContain('Completed task task_fin');
    });

    it('action=archive calls invoke("task_delete")', async () => {
      deps.invoke.mockResolvedValue({});

      const handler = getToolHandler(deps, 'manage_task');
      const result = await handler({ action: 'archive', taskId: 'task_old' });

      expect(deps.invoke).toHaveBeenCalledWith('task_delete', { taskId: 'task_old' });
      expect(extractText(result)).toContain('Archived task task_old');
    });

    it('returns error on invoke failure', async () => {
      deps.invoke.mockRejectedValue(new Error('Task not found'));

      const handler = getToolHandler(deps, 'manage_task');
      const result = await handler({ action: 'complete', taskId: 'task_missing' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('Task not found');
    });
  });

  // =========================================================================
  // manage_entity
  // =========================================================================

  describe('manage_entity', () => {
    it('action=create delegates to createEntity from operations.mjs', async () => {
      const { createEntity } = await import('../../../src-tauri/sidecar/para/operations.mjs');

      const handler = getToolHandler(deps, 'manage_entity');
      const result = await handler({
        action: 'create',
        type: 'project',
        name: 'New Project',
        description: 'A test project',
      });

      expect(createEntity).toHaveBeenCalledWith(
        deps.invoke,
        deps.log,
        expect.objectContaining({
          type: 'project',
          name: 'New Project',
          metadata: expect.objectContaining({
            description: 'A test project',
          }),
        }),
      );
      expect(extractText(result)).toContain('Created project');
    });

    it('action=create requires type and name', async () => {
      const handler = getToolHandler(deps, 'manage_entity');
      const result = await handler({ action: 'create', type: 'project' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('type and name required');
    });

    it('action=update requires slug', async () => {
      const handler = getToolHandler(deps, 'manage_entity');
      const result = await handler({ action: 'update', name: 'Renamed' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('slug required');
    });

    it('action=archive requires slug', async () => {
      const handler = getToolHandler(deps, 'manage_entity');
      const result = await handler({ action: 'archive' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('slug required');
    });

    it('vaultRoot guard returns error when getOrionHome is falsy', async () => {
      // Override getOrionHome to return falsy
      const { getOrionHome } = await import('../../../src-tauri/sidecar/lib/paths.mjs');
      (getOrionHome as any).mockReturnValueOnce(null);

      const handler = getToolHandler(deps, 'manage_entity');
      const result = await handler({ action: 'create', type: 'project', name: 'NoVault' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('no active vault');
    });
  });

  // =========================================================================
  // link_entities
  // =========================================================================

  describe('link_entities', () => {
    it('calls linkEntities from operations.mjs with resolved IDs', async () => {
      const { linkEntities: linkEntitiesOp } = await import('../../../src-tauri/sidecar/para/operations.mjs');

      const handler = getToolHandler(deps, 'link_entities');
      const result = await handler({
        fromId: 'proj_abc',
        toId: 'res_def',
        relationship: 'references',
      });

      expect(linkEntitiesOp).toHaveBeenCalledWith(
        deps.invoke,
        expect.objectContaining({
          fromId: 'proj_abc',
          toId: 'res_def',
          relationship: 'references',
        }),
      );
      expect(extractText(result)).toContain('Linked');
    });

    it('resolves slugs to IDs via findEntityBySlug', async () => {
      const { linkEntities: linkEntitiesOp, findEntityBySlug } = await import('../../../src-tauri/sidecar/para/operations.mjs');

      const handler = getToolHandler(deps, 'link_entities');
      await handler({
        fromId: 'my-project-slug',
        toId: 'my-resource-slug',
      });

      // Both slugs should trigger findEntityBySlug
      expect(findEntityBySlug).toHaveBeenCalledWith('my-project-slug');
      expect(findEntityBySlug).toHaveBeenCalledWith('my-resource-slug');

      // The resolved IDs should be passed to linkEntitiesOp
      expect(linkEntitiesOp).toHaveBeenCalledWith(
        deps.invoke,
        expect.objectContaining({
          fromId: 'proj_resolved',
          toId: 'proj_resolved',
        }),
      );
    });

    it('returns error on invoke failure', async () => {
      const { linkEntities: linkEntitiesOp } = await import('../../../src-tauri/sidecar/para/operations.mjs');
      (linkEntitiesOp as any).mockRejectedValueOnce(new Error('Junction table error'));

      const handler = getToolHandler(deps, 'link_entities');
      const result = await handler({ fromId: 'proj_1', toId: 'res_2' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('Junction table error');
    });
  });

  // =========================================================================
  // manage_inbox
  // =========================================================================

  describe('manage_inbox', () => {
    it('action=add calls addToInbox with content', async () => {
      const { addToInbox } = await import('../../../src-tauri/sidecar/para/operations.mjs');

      const handler = getToolHandler(deps, 'manage_inbox');
      const result = await handler({
        action: 'add',
        type: 'idea',
        content: 'Build a kanban view',
        title: 'Kanban idea',
      });

      expect(addToInbox).toHaveBeenCalledWith(
        deps.invoke,
        deps.log,
        expect.objectContaining({
          type: 'idea',
          content: 'Build a kanban view',
          title: 'Kanban idea',
          source: 'conversation',
        }),
      );
      expect(extractText(result)).toContain('Added to inbox');
    });

    it('action=add requires content', async () => {
      const handler = getToolHandler(deps, 'manage_inbox');
      const result = await handler({ action: 'add', type: 'note' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('content is required');
    });

    it('action=process calls processInboxItem with itemId', async () => {
      const { processInboxItem } = await import('../../../src-tauri/sidecar/para/operations.mjs');

      const handler = getToolHandler(deps, 'manage_inbox');
      const result = await handler({
        action: 'process',
        itemId: 'inbox_item_123',
        targetEntitySlug: 'my-project',
      });

      expect(processInboxItem).toHaveBeenCalledWith(
        deps.invoke,
        deps.log,
        expect.objectContaining({
          itemId: 'inbox_item_123',
          targetEntitySlug: 'my-project',
        }),
      );
      expect(extractText(result)).toContain('Processed inbox item');
      expect(extractText(result)).toContain('filed to my-project');
    });

    it('action=process requires itemId', async () => {
      const handler = getToolHandler(deps, 'manage_inbox');
      const result = await handler({ action: 'process' });

      expect(isError(result)).toBe(true);
      expect(extractText(result)).toContain('itemId is required');
    });
  });
});
