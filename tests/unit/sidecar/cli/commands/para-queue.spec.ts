/**
 * Tests for `orion para queue` — DAG Builder for Task Execution.
 *
 * The queue command analyzes file conflicts between planned tasks and builds
 * an execution DAG with maximum parallelism using a greedy first-fit algorithm.
 *
 * This test file focuses on the PURE COMPUTATIONAL aspects:
 *   - File conflict detection (setsOverlap, extractFileSet)
 *   - DAG construction (buildBatches — greedy first-fit)
 *   - Conflict counting (countConflicts)
 *   - Priority ordering within batches
 *   - Deadlock prevention (force-add when all remaining conflict)
 *   - Activity entry writes (queued entries with batch metadata)
 *   - Edge cases (empty project, no solutions, single task)
 *
 * The 5 canonical scenarios from Plan G are all tested here:
 *   1. No conflicts → 1 batch (all parallel)
 *   2. All conflict → N sequential batches
 *   3. Mixed → partial parallelism
 *   4. Deadlock prevention → forced sequential
 *   5. Empty project → error message
 *
 * Mocking strategy: vi.mock() for DB, output, errors modules.
 * The source module exports handleQueue(flags, jsonMode).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mock tracking ──────────────────────────────────────────────────────

const mockDbClose = vi.fn();
const mockDb = { close: mockDbClose, prepare: vi.fn(), exec: vi.fn() };

const mockOpenDb = vi.fn(() => mockDb);
const mockOutput = vi.fn();
const mockExitWithError = vi.fn(() => { throw new Error('EXIT_ERROR'); });
const mockExitWithUsage = vi.fn(() => { throw new Error('EXIT_USAGE'); });
const mockAddActivity = vi.fn(() => ({
  id: 'task_1', title: 'Test', action: 'queued', by: 'orion', at: '2026-03-22T00:00:00Z',
}));
const mockGetTaskStatus = vi.fn();
const mockListTasks = vi.fn();

// ── vi.mock declarations ───────────────────────────────────────────────

vi.mock('../../../../../src-tauri/sidecar/cli/db.mjs', () => ({
  openDb: mockOpenDb,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/output.mjs', () => ({
  output: mockOutput,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/errors.mjs', () => ({
  exitWithError: mockExitWithError,
  exitWithUsage: mockExitWithUsage,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/lib/para-write.mjs', () => ({
  addActivity: mockAddActivity,
  getTaskStatus: mockGetTaskStatus,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/lib/para-db.mjs', () => ({
  listTasks: mockListTasks,
}));

// NOTE: We do NOT mock node:fs — instead we use real paths (e.g., /tmp/test-project)
// that are created in beforeEach. This avoids the ESM mock interception issue
// with node: prefix modules in .mjs files.

// ── Module under test ──────────────────────────────────────────────────

let handleQueue: (flags: Record<string, string | boolean>, jsonMode: boolean) => Promise<void>;

// Real temp directory for project path validation (avoids mocking node:fs)
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let testProjectPath: string;

// ── Test helpers ───────────────────────────────────────────────────────

interface SolutionFile {
  path: string;
  action: string;
}

function makeTaskEnvelope(
  taskId: string,
  title: string,
  priority: number | string,
  files: SolutionFile[],
  estimatedMinutes = 30,
) {
  return {
    task: {
      id: taskId,
      title,
      status: 'executing',
      priority,
      sourcePath: testProjectPath,
      activity: [],
    },
    solution: {
      approach: 'Some approach',
      files,
      subtasks: [],
      estimated_minutes: estimatedMinutes,
    },
    context: null,
    progress: [],
    review: null,
    subtasks: [],
    pipeline_stage: 'planned',
  };
}

function makeTask(id: string, title: string, priority: number | string, sourcePath?: string) {
  return {
    id, title, status: 'executing', priority,
    sourcePath: sourcePath ?? testProjectPath,
    projectId: null, activity: [],
  };
}

// ── Setup & teardown ───────────────────────────────────────────────────

beforeEach(async () => {
  // resetAllMocks clears both call history AND mockReturnValueOnce queues
  vi.resetAllMocks();

  // Re-apply default implementations after reset
  mockOpenDb.mockReturnValue(mockDb);
  mockExitWithError.mockImplementation(() => { throw new Error('EXIT_ERROR'); });
  mockExitWithUsage.mockImplementation(() => { throw new Error('EXIT_USAGE'); });
  mockAddActivity.mockReturnValue({
    id: 'task_1', title: 'Test', action: 'queued', by: 'orion', at: '2026-03-22T00:00:00Z',
  });

  // Create a real temp directory so existsSync passes
  testProjectPath = join(tmpdir(), `queue-test-${process.pid}-${Date.now()}`);
  mkdirSync(testProjectPath, { recursive: true });

  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

  const mod = await import('../../../../../src-tauri/sidecar/cli/commands/para-queue.mjs');
  handleQueue = mod.handleQueue;
});

afterEach(() => {
  vi.restoreAllMocks();
  try { rmSync(testProjectPath, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ═══════════════════════════════════════════════════════════════════════
// Input validation
// ═══════════════════════════════════════════════════════════════════════

describe('input validation', () => {
  it('exits with usage error when --project is missing', async () => {
    await expect(handleQueue({}, true)).rejects.toThrow('EXIT_USAGE');
    expect(mockExitWithUsage).toHaveBeenCalledWith(
      'para queue',
      expect.stringContaining('Usage'),
      true,
    );
  });

  it('exits with error when project path does not exist', async () => {
    await expect(handleQueue({ project: '/nonexistent/queue-test-path-xyz' }, true)).rejects.toThrow('EXIT_ERROR');
    expect(mockExitWithError).toHaveBeenCalledWith(
      expect.stringContaining('does not exist'),
      true,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Scenario 5: Empty project (no matching tasks)
// ═══════════════════════════════════════════════════════════════════════

describe('Scenario 5: empty project', () => {
  it('outputs message when no doing tasks found for project', async () => {
    mockListTasks.mockReturnValue({ tasks: [], total: 0 });

    await handleQueue({ project: testProjectPath }, true);

    expect(mockOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        total_tasks: 0,
        batches: [],
        message: expect.stringContaining('No planned tasks'),
      }),
      true,
    );
  });

  it('skips tasks without solutions (writes warning)', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeTask('task_1', 'No Solution Task', 3)],
      total: 1,
    });

    mockGetTaskStatus.mockReturnValue({
      ...makeTaskEnvelope('task_1', 'No Solution Task', 3, []),
      solution: null, // No solution!
    });

    await handleQueue({ project: testProjectPath }, true);

    expect(mockOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        total_tasks: 0,
        warnings: expect.arrayContaining([
          expect.stringContaining('no solution'),
        ]),
      }),
      true,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Scenario 1: No conflicts — all tasks in 1 batch (parallel)
// ═══════════════════════════════════════════════════════════════════════

describe('Scenario 1: no conflicts', () => {
  it('puts all tasks in a single batch when files do not overlap', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 3),
      makeTask('task_b', 'Task B', 3),
      makeTask('task_c', 'Task C', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 3 });

    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 3, [{ path: 'auth.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [{ path: 'ui.tsx', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_c', 'Task C', 3, [{ path: 'api.ts', action: 'modify' }]));

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    expect(outputCall.total_tasks).toBe(3);
    expect(outputCall.batches).toHaveLength(1);
    expect(outputCall.batches[0].id).toBe('batch-0');
    expect(outputCall.batches[0].tasks).toHaveLength(3);
    expect(outputCall.batches[0].parallel).toBe(true);
    expect(outputCall.batches[0].depends_on).toEqual([]);
    expect(outputCall.conflicts_detected).toBe(0);
  });

  it('writes queued activity entries for all tasks in the batch', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 3),
      makeTask('task_b', 'Task B', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 2 });

    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 3, [{ path: 'a.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [{ path: 'b.ts', action: 'modify' }]));

    await handleQueue({ project: testProjectPath }, true);

    expect(mockAddActivity).toHaveBeenCalledTimes(2);
    expect(mockAddActivity).toHaveBeenCalledWith(
      mockDb, 'task_a', 'queued', 'orion',
      expect.objectContaining({
        batch_id: 'batch-0',
        order: 0,
        depends_on: [],
        parallel_group: 'batch-0',
      }),
    );
    expect(mockAddActivity).toHaveBeenCalledWith(
      mockDb, 'task_b', 'queued', 'orion',
      expect.objectContaining({
        batch_id: 'batch-0',
        order: 1,
        depends_on: [],
        parallel_group: 'batch-0',
      }),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Scenario 2: All conflict — sequential batches
// ═══════════════════════════════════════════════════════════════════════

describe('Scenario 2: all tasks conflict (same file)', () => {
  it('creates N sequential batches when all tasks touch the same file', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 2),
      makeTask('task_b', 'Task B', 3),
      makeTask('task_c', 'Task C', 4),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 3 });

    // All tasks touch auth.ts
    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 2, [{ path: 'auth.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [{ path: 'auth.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_c', 'Task C', 4, [{ path: 'auth.ts', action: 'modify' }]));

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    expect(outputCall.total_tasks).toBe(3);
    expect(outputCall.batches).toHaveLength(3);
    expect(outputCall.conflicts_detected).toBe(3); // 3 pairs: A-B, A-C, B-C

    // Each batch has exactly 1 task
    for (const batch of outputCall.batches) {
      expect(batch.tasks).toHaveLength(1);
      expect(batch.parallel).toBe(false);
    }

    // Dependency chain: batch-0 → batch-1 → batch-2
    expect(outputCall.batches[0].depends_on).toEqual([]);
    expect(outputCall.batches[1].depends_on).toEqual(['batch-0']);
    expect(outputCall.batches[2].depends_on).toEqual(['batch-1']);
  });

  it('sorts by priority within batches (urgent first)', async () => {
    const tasks = [
      makeTask('task_low', 'Low Prio', 4),
      makeTask('task_urgent', 'Urgent', 1),
      makeTask('task_high', 'High Prio', 2),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 3 });

    // All touch same file -> sequential, sorted by priority
    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_low', 'Low Prio', 4, [{ path: 'shared.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_urgent', 'Urgent', 1, [{ path: 'shared.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_high', 'High Prio', 2, [{ path: 'shared.ts', action: 'modify' }]));

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    const batchTaskIds = outputCall.batches.map((b: { tasks: Array<{ id: string }> }) => b.tasks[0].id);

    // Should be sorted: urgent, high, low
    expect(batchTaskIds).toEqual(['task_urgent', 'task_high', 'task_low']);
  });

  it('writes depends_on correctly for queued activity entries', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 2),
      makeTask('task_b', 'Task B', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 2 });

    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 2, [{ path: 'x.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [{ path: 'x.ts', action: 'modify' }]));

    await handleQueue({ project: testProjectPath }, true);

    // Task B's queued entry should depend on Task A
    const taskBCall = mockAddActivity.mock.calls.find(
      (c: unknown[]) => c[1] === 'task_b',
    );
    expect(taskBCall).toBeDefined();
    expect((taskBCall as unknown[])[4]).toHaveProperty('depends_on');
    expect(((taskBCall as unknown[])[4] as Record<string, unknown>).depends_on).toContain('task_a');
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Scenario 3: Mixed conflicts — partial parallelism
// ═══════════════════════════════════════════════════════════════════════

describe('Scenario 3: mixed conflicts', () => {
  it('groups non-conflicting tasks together and separates conflicting ones', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 2),
      makeTask('task_b', 'Task B', 3),
      makeTask('task_c', 'Task C', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 3 });

    // A: [auth.ts, types.ts], B: [ui.tsx], C: [auth.ts]
    // A and C conflict (both touch auth.ts), B conflicts with neither
    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 2, [
        { path: 'auth.ts', action: 'modify' },
        { path: 'types.ts', action: 'modify' },
      ]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [
        { path: 'ui.tsx', action: 'modify' },
      ]))
      .mockReturnValueOnce(makeTaskEnvelope('task_c', 'Task C', 3, [
        { path: 'auth.ts', action: 'modify' },
      ]));

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    expect(outputCall.batches).toHaveLength(2);

    // Batch 0: A (high priority, goes first) + B (no conflict with A)
    const batch0TaskIds = outputCall.batches[0].tasks.map((t: { id: string }) => t.id);
    expect(batch0TaskIds).toContain('task_a');
    expect(batch0TaskIds).toContain('task_b');
    expect(outputCall.batches[0].parallel).toBe(true);

    // Batch 1: C (conflicts with A's auth.ts)
    expect(outputCall.batches[1].tasks).toHaveLength(1);
    expect(outputCall.batches[1].tasks[0].id).toBe('task_c');
    expect(outputCall.batches[1].parallel).toBe(false);

    // Conflict count: A-C = 1 pair
    expect(outputCall.conflicts_detected).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Scenario 4: Deadlock prevention — all pairs conflict
// ═══════════════════════════════════════════════════════════════════════

describe('Scenario 4: deadlock prevention', () => {
  it('force-adds tasks to break circular conflicts', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 3),
      makeTask('task_b', 'Task B', 3),
      makeTask('task_c', 'Task C', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 3 });

    // Circular file dependencies:
    // A: [a.ts, b.ts], B: [b.ts, c.ts], C: [c.ts, a.ts]
    // All pairs conflict: A-B (b.ts), A-C (a.ts), B-C (c.ts)
    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 3, [
        { path: 'a.ts', action: 'modify' },
        { path: 'b.ts', action: 'modify' },
      ]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [
        { path: 'b.ts', action: 'modify' },
        { path: 'c.ts', action: 'modify' },
      ]))
      .mockReturnValueOnce(makeTaskEnvelope('task_c', 'Task C', 3, [
        { path: 'c.ts', action: 'modify' },
        { path: 'a.ts', action: 'modify' },
      ]));

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];

    // All 3 conflict pairs means sequential execution
    expect(outputCall.conflicts_detected).toBe(3);
    expect(outputCall.batches).toHaveLength(3);

    // Each batch should have exactly 1 task (forced sequential)
    for (const batch of outputCall.batches) {
      expect(batch.tasks).toHaveLength(1);
      expect(batch.parallel).toBe(false);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Edge cases
// ═══════════════════════════════════════════════════════════════════════

describe('edge cases', () => {
  it('single task produces a single non-parallel batch', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeTask('task_only', 'Only Task', 2)],
      total: 1,
    });

    mockGetTaskStatus.mockReturnValue(
      makeTaskEnvelope('task_only', 'Only Task', 2, [{ path: 'x.ts', action: 'modify' }]),
    );

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    expect(outputCall.batches).toHaveLength(1);
    expect(outputCall.batches[0].tasks).toHaveLength(1);
    expect(outputCall.batches[0].parallel).toBe(false);
    expect(outputCall.conflicts_detected).toBe(0);
  });

  it('tasks with no files (empty solution.files) can join any batch', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 3),
      makeTask('task_b', 'No Files Task', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 2 });

    // A has files, B has no files (e.g., documentation-only task)
    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 3, [{ path: 'x.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'No Files Task', 3, []));

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    expect(outputCall.batches).toHaveLength(1);
    expect(outputCall.batches[0].tasks).toHaveLength(2);
    expect(outputCall.batches[0].parallel).toBe(true);
  });

  it('respects --max-concurrency flag to limit tasks per batch', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 3),
      makeTask('task_b', 'Task B', 3),
      makeTask('task_c', 'Task C', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 3 });

    // All different files (no conflicts), but max-concurrency=1
    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 3, [{ path: 'a.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [{ path: 'b.ts', action: 'modify' }]))
      .mockReturnValueOnce(makeTaskEnvelope('task_c', 'Task C', 3, [{ path: 'c.ts', action: 'modify' }]));

    await handleQueue({ project: testProjectPath, 'max-concurrency': '1' }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    // Should be forced into 3 batches even though no file conflicts
    expect(outputCall.batches).toHaveLength(3);
    for (const batch of outputCall.batches) {
      expect(batch.tasks).toHaveLength(1);
    }
  });

  it('filters tasks by project path (ignores tasks from other projects)', async () => {
    mockListTasks.mockReturnValue({
      tasks: [
        makeTask('task_a', 'Task A', 3, testProjectPath + '/src'),
        makeTask('task_b', 'Task B', 3, '/other/project/src'),
      ],
      total: 2,
    });

    mockGetTaskStatus.mockReturnValue(
      makeTaskEnvelope('task_a', 'Task A', 3, [{ path: 'x.ts', action: 'modify' }]),
    );

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    expect(outputCall.total_tasks).toBe(1);
  });

  it('computes total estimated_minutes across all tasks', async () => {
    const tasks = [
      makeTask('task_a', 'Task A', 3),
      makeTask('task_b', 'Task B', 3),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 2 });

    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelope('task_a', 'Task A', 3, [{ path: 'a.ts', action: 'modify' }], 45))
      .mockReturnValueOnce(makeTaskEnvelope('task_b', 'Task B', 3, [{ path: 'b.ts', action: 'modify' }], 30));

    await handleQueue({ project: testProjectPath }, true);

    const outputCall = mockOutput.mock.calls[0][0];
    expect(outputCall.estimated_minutes).toBe(75);
  });

  it('closes db in finally block', async () => {
    mockListTasks.mockReturnValue({ tasks: [], total: 0 });

    await handleQueue({ project: testProjectPath }, true);

    expect(mockDbClose).toHaveBeenCalled();
  });
});
