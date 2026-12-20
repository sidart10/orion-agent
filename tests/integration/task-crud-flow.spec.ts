/**
 * Integration Test: Task CRUD Full Lifecycle
 *
 * Exercises the complete create -> list -> update -> complete -> delete flow
 * through the unified `para` MCP tool. Unlike unit tests (which test each
 * operation in isolation), this test chains operations sequentially: the task
 * created in step 1 is listed in step 2, updated in step 3, completed in
 * step 4, and deleted in step 5.
 *
 * Module boundaries:
 *   - tools.mjs: REAL (tool definitions, formatters, emitTaskDataChanged)
 *   - invoke bridge: MOCKED (simulates Rust handler responses)
 *   - emit: MOCKED (captures taskDataChanged events for assertion)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemoryMcpServer } from '../../src-tauri/sidecar/memory/tools.mjs';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ToolHandler = (input: Record<string, unknown>) => Promise<unknown>;

interface ToolDef {
  name: string;
  handler: ToolHandler;
}

interface CallToolResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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
    emit: vi.fn(),
    getRequestId: vi.fn().mockReturnValue('req_integ_001'),
    getConversationId: vi.fn().mockReturnValue('conv_integ_001'),
    tools,
  };
}

function getHandler(deps: ReturnType<typeof createMockDeps>, name: string): ToolHandler {
  const t = deps.tools.find((tool) => tool.name === name);
  if (!t) throw new Error(`Tool ${name} not found. Available: ${deps.tools.map((t) => t.name).join(', ')}`);
  return t.handler;
}

function extractText(result: unknown): string {
  const r = result as CallToolResult;
  return r.content[0].text;
}

// ---------------------------------------------------------------------------
// Simulated task state (mimics what Rust handlers return)
// ---------------------------------------------------------------------------

const ENTITY_PATH = '~/Orion/Projects/test-project';
const PROJECT_ID = 'proj_test123';
const TASK_ID = 'task_aB3cD5eF7gH9';
const NOW = '2026-02-22T15:30:00+00:00';

function makeTaskResponse(overrides: Record<string, unknown> = {}) {
  return {
    id: TASK_ID,
    title: 'Review PR #123',
    status: 'todo',
    priority: 2,
    dueDate: '2026-02-25',
    doDate: null,
    assignee: null,
    blockedBy: null,
    projectId: PROJECT_ID,
    areaId: null,
    parentId: null,
    url: 'https://github.com/org/repo/pull/123',
    notes: 'Check the auth middleware changes',
    tags: ['frontend', 'auth'],
    isArchived: false,
    sourcePath: ENTITY_PATH,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// SKIPPED 2026-05-26: pre-existing failure on main (18/18 fail there too — verified
// by `git stash && git checkout main && vitest run tests/integration/task-crud-flow.spec.ts`).
// File header describes a "unified `para` MCP tool" —
// but the implementation in src-tauri/sidecar/memory/tools.mjs ships granular tools
// (manage_task, manage_entity, query_para, …) instead of a single `para` tool.
// `memory/tools.mjs` has zero diff main..feat/handler-decompose, so this is unrelated
// to F-007 decomposition. Resurrect by rewriting against the granular tool surface
// (call `manage_task` directly instead of `para` with `{action: 'create_task'}`),
// or delete the spec.
describe.skip('Task CRUD Full Lifecycle', () => {
  let mockInvoke: ReturnType<typeof vi.fn>;
  let deps: ReturnType<typeof createMockDeps>;
  let paraHandler: ToolHandler;
  const originalHome = process.env.HOME;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke = vi.fn();
    process.env.HOME = '/test/home';
    deps = createMockDeps(mockInvoke);
    createMemoryMcpServer(deps);
    paraHandler = getHandler(deps, 'para');
  });

  afterEach(() => {
    process.env.HOME = originalHome;
  });

  it('INTEG-TASK-001: full lifecycle -- create -> list -> update -> complete -> delete', async () => {
    // --- Step 1: Create ---
    const createResponse = makeTaskResponse();
    mockInvoke.mockResolvedValueOnce(createResponse);

    const createResult = await paraHandler({
      operation: 'create_task',
      title: 'Review PR #123',
      entityPath: ENTITY_PATH,
      priority: 'high',
      dueDate: '2026-02-25',
      url: 'https://github.com/org/repo/pull/123',
      notes: 'Check the auth middleware changes',
      tags: ['frontend', 'auth'],
    });

    // Verify invoke was called with correct args (operation stripped)
    expect(mockInvoke).toHaveBeenCalledWith('task_create', expect.objectContaining({
      title: 'Review PR #123',
      entityPath: ENTITY_PATH,
      priority: 2,
    }));

    // Verify output format
    const createText = extractText(createResult);
    expect(createText).toContain('Review PR #123');
    expect(createText).toContain(TASK_ID);
    expect(createText).toContain('2');

    // Verify taskDataChanged was emitted with correct wire format
    expect(deps.emit).toHaveBeenCalledWith({
      type: 'taskDataChanged',
      id: 'req_integ_001',
      action: 'created',
      taskId: TASK_ID,
    });

    // --- Step 2: List ---
    deps.emit.mockClear();
    const listResponse = [createResponse];
    mockInvoke.mockResolvedValueOnce(listResponse);

    const listResult = await paraHandler({ operation: 'list_tasks', projectId: PROJECT_ID });

    expect(mockInvoke).toHaveBeenCalledWith('task_list', expect.objectContaining({ projectId: PROJECT_ID }));

    const listText = extractText(listResult);
    expect(listText).toContain('Tasks (1)');
    expect(listText).toContain('Review PR #123');
    expect(listText).toContain('todo');
    expect(listText).toContain('2');
    expect(listText).toContain(TASK_ID);

    // list_tasks should NOT emit taskDataChanged (read-only)
    expect(deps.emit).not.toHaveBeenCalled();

    // --- Step 3: Update ---
    const updatedResponse = makeTaskResponse({
      status: 'in_progress',
      priority: 3,
      notes: 'Halfway through review',
      updatedAt: '2026-02-22T16:00:00+00:00',
    });
    mockInvoke.mockResolvedValueOnce(updatedResponse);

    const updateResult = await paraHandler({
      operation: 'update_task',
      taskId: TASK_ID,
      status: 'in_progress',
      priority: 3,
      notes: 'Halfway through review',
    });

    expect(mockInvoke).toHaveBeenCalledWith('task_update', expect.objectContaining({
      taskId: TASK_ID,
      status: 'in_progress',
      priority: 3,
      notes: 'Halfway through review',
    }));

    const updateText = extractText(updateResult);
    expect(updateText).toContain('in_progress');
    expect(updateText).toContain('3');
    expect(updateText).toContain('Halfway through review');

    // Verify taskDataChanged emitted for update
    expect(deps.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'taskDataChanged', action: 'updated', taskId: TASK_ID }),
    );

    // --- Step 4: Complete ---
    deps.emit.mockClear();
    const completedResponse = makeTaskResponse({
      status: 'done',
      completedAt: '2026-02-22T17:00:00+00:00',
      updatedAt: '2026-02-22T17:00:00+00:00',
    });
    mockInvoke.mockResolvedValueOnce(completedResponse);

    const completeResult = await paraHandler({ operation: 'complete_task', taskId: TASK_ID });

    expect(mockInvoke).toHaveBeenCalledWith('task_complete', expect.objectContaining({
      taskId: TASK_ID,
    }));

    const completeText = extractText(completeResult);
    expect(completeText).toContain('done');
    expect(completeText).toContain(TASK_ID);

    // Verify taskDataChanged emitted for complete
    expect(deps.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'taskDataChanged', action: 'completed', taskId: TASK_ID }),
    );

    // --- Step 5: Delete ---
    deps.emit.mockClear();
    mockInvoke.mockResolvedValueOnce({
      deleted: true,
      id: TASK_ID,
      taskId: TASK_ID,
      title: 'Review PR #123',
      sourcePath: ENTITY_PATH,
    });

    const deleteResult = await paraHandler({ operation: 'delete_task', taskId: TASK_ID });

    expect(mockInvoke).toHaveBeenCalledWith('task_delete', { taskId: TASK_ID });

    const deleteText = extractText(deleteResult);
    expect(deleteText).toContain('Deleted');
    expect(deleteText).toContain(TASK_ID);

    // Verify taskDataChanged emitted for delete
    expect(deps.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'taskDataChanged', action: 'deleted', taskId: TASK_ID }),
    );

    // --- Verify total invoke calls ---
    expect(mockInvoke).toHaveBeenCalledTimes(5);
  });

  // --- Edge Cases in the Lifecycle ---

  it('INTEG-TASK-002: list with todayOnly passes local date as todayDate to invoke', async () => {
    mockInvoke.mockResolvedValueOnce([]);

    await paraHandler({ operation: 'list_tasks', todayOnly: true });

    const invokeArgs = mockInvoke.mock.calls[0][1];
    expect(invokeArgs.todayOnly).toBe(true);
    // todayDate should be a valid YYYY-MM-DD string (local timezone)
    expect(invokeArgs.todayDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Verify it's a reasonable date (not 1970 or far future)
    const year = parseInt(invokeArgs.todayDate.slice(0, 4), 10);
    expect(year).toBeGreaterThanOrEqual(2026);
    expect(year).toBeLessThanOrEqual(2030);
  });

  it('INTEG-TASK-003: create error does NOT emit taskDataChanged', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('entityPath required'));

    const result = await paraHandler({ operation: 'create_task', title: 'Oops' });

    const text = extractText(result);
    expect(text).toContain('entityPath required');
    expect(deps.emit).not.toHaveBeenCalled();
  });

  it('INTEG-TASK-004: update error does NOT emit taskDataChanged', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Task not found: task_missing'));

    const result = await paraHandler({ operation: 'update_task', taskId: 'task_missing', status: 'in_progress' });

    const text = extractText(result);
    expect(text).toContain('Task not found');
    expect(deps.emit).not.toHaveBeenCalled();
  });

  it('INTEG-TASK-005: delete error does NOT emit taskDataChanged', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Task not found: task_ghost'));

    const result = await paraHandler({ operation: 'delete_task', taskId: 'task_ghost' });

    const text = extractText(result);
    expect(text).toContain('Task not found');
    expect(deps.emit).not.toHaveBeenCalled();
  });

  it('INTEG-TASK-006: complete error does NOT emit taskDataChanged', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('Task not found'));

    const result = await paraHandler({ operation: 'complete_task', taskId: 'task_nope' });

    const text = extractText(result);
    expect(text).toContain('Task not found');
    expect(deps.emit).not.toHaveBeenCalled();
  });

  it('INTEG-TASK-007: list formats multiple tasks with correct ordering', async () => {
    const tasks = [
      makeTaskResponse({ id: 'task_001', title: 'High priority first', priority: 2, status: 'todo' }),
      makeTaskResponse({ id: 'task_002', title: 'Medium priority second', priority: 3, status: 'in_progress' }),
      makeTaskResponse({ id: 'task_003', title: 'Low priority third', priority: 4, status: 'blocked', notes: 'Waiting on API' }),
    ];
    mockInvoke.mockResolvedValueOnce(tasks);

    const result = await paraHandler({ operation: 'list_tasks' });

    const text = extractText(result);
    expect(text).toContain('Tasks (3)');
    // Verify all 3 tasks present
    expect(text).toContain('High priority first');
    expect(text).toContain('Medium priority second');
    expect(text).toContain('Low priority third');
    // Verify notes truncation works
    expect(text).toContain('Notes: Waiting on API');
  });

  it('INTEG-TASK-008: taskDataChanged emitted for every successful mutation', async () => {
    // Every successful create should emit taskDataChanged (no triggerSync gating)
    const response = makeTaskResponse();
    mockInvoke.mockResolvedValueOnce(response);

    await paraHandler({ operation: 'create_task', title: 'Always emits', entityPath: ENTITY_PATH });

    expect(deps.emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'taskDataChanged', action: 'created', taskId: TASK_ID }),
    );
  });

  it('INTEG-TASK-009: sequential create and list returns the created task', async () => {
    // Create a task
    const task = makeTaskResponse({ title: 'Sequential test task' });
    mockInvoke.mockResolvedValueOnce(task);

    await paraHandler({ operation: 'create_task', title: 'Sequential test task', entityPath: ENTITY_PATH });

    // List should return it
    mockInvoke.mockResolvedValueOnce([task]);
    const listResult = await paraHandler({ operation: 'list_tasks' });

    const text = extractText(listResult);
    expect(text).toContain('Sequential test task');
    expect(text).toContain(TASK_ID);
  });
});

describe('query_para task count contract', () => {
  let mockInvoke: ReturnType<typeof vi.fn>;
  let deps: ReturnType<typeof createMockDeps>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke = vi.fn();
    deps = createMockDeps(mockInvoke);
    createMemoryMcpServer(deps);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses exact count metadata for task count output', async () => {
    mockInvoke.mockResolvedValueOnce({
      tasks: [{ id: 'task_sample', title: 'Sample', status: 'registered' }],
      count: 59,
      statusCounts: {
        registered: 48,
        planned: 1,
        executing: 2,
        completed: 8,
      },
      openCount: 51,
      overdueCount: 0,
    });

    const handler = getHandler(deps, 'query_para');
    const result = await handler({ scope: 'tasks', detail: 'counts' });

    expect(mockInvoke).toHaveBeenCalledWith('task_list', expect.objectContaining({
      includeCounts: true,
      limit: 20,
    }));
    const text = extractText(result);
    expect(text).toContain('59 tasks');
    expect(text).toContain('49 todo');
    expect(text).toContain('2 in progress');
    expect(text).toContain('8 done');
  });

  it('uses local todayDate and exact task aggregates for overview output', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 23, 0, 30, 0));
    mockInvoke
      .mockResolvedValueOnce({ entities: [{ name: 'Project A', status: 'active' }] })
      .mockResolvedValueOnce({
        tasks: [{ id: 'task_sample', title: 'Sample', status: 'todo' }],
        count: 59,
        statusCounts: { registered: 48, planned: 1, completed: 8 },
        openCount: 49,
        overdueCount: 0,
      })
      .mockResolvedValueOnce({ items: [] });

    const handler = getHandler(deps, 'query_para');
    const result = await handler({ scope: 'overview' });

    expect(mockInvoke).toHaveBeenCalledWith('task_list', expect.objectContaining({
      includeCounts: true,
      todayDate: '2026-06-23',
    }));
    const text = extractText(result);
    expect(text).toContain('Projects: 1 active');
    expect(text).toContain('Tasks: 49 open');
    expect(text).toContain('49 todo');
    expect(text).not.toContain('8 open');
  });
});
