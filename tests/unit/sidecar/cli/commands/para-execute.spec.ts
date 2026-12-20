/**
 * Tests for `orion para execute` — DAG Dispatch & Tracking.
 *
 * The execute command dispatches queued tasks through the QueueScheduler,
 * tracks progress via PARA activity entries, and handles completion/failure.
 *
 * Test scenarios:
 *   1. No queued tasks → error "Run queue first"
 *   2. Lock file prevents concurrent execution (live PID)
 *   3. Stale lock file → overwrites if PID is dead
 *   4. Successful execution → calls execute, writes progress, completes
 *   5. Failed execution → writes failed entry, sets status to blocked
 *   6. Multiple batches → sequential batch execution
 *   7. Cancelled tasks from dependency failures
 *
 * Mocking strategy: vi.mock() for DB, output, errors, para-write/db, executor,
 * QueueScheduler, and node:fs for lock file operations.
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
  id: 'task_1', title: 'Test', action: 'execution_started', by: 'orion', at: '2026-03-22T00:00:00Z',
}));
const mockUpdateTask = vi.fn(() => ({ id: 'task_1', status: 'paused' }));
const mockCompleteTask = vi.fn(() => ({ id: 'task_1', status: 'completed' }));
const mockGetTaskStatus = vi.fn();
const mockListTasks = vi.fn();
const mockExecute = vi.fn();

// ── QueueScheduler mock ────────────────────────────────────────────────

let capturedExecuteQuery: ((prompt: string, context: Record<string, unknown>) => Promise<unknown>) | null = null;
let schedulerItems: Array<Record<string, unknown>> = [];

const mockSchedulerState = {
  status: 'completed',
  items: [] as Array<Record<string, unknown>>,
  currentConcurrency: 0,
  maxConcurrency: 2,
};

const mockSchedulerInstance = {
  start: vi.fn((items: Array<Record<string, unknown>>) => {
    schedulerItems = items;
    mockSchedulerState.status = 'running';
    mockSchedulerState.items = items.map(i => ({ ...i, status: 'queued' }));
  }),
  tick: vi.fn(async () => {
    // Simulate executing all items through the captured executeQuery
    if (capturedExecuteQuery && schedulerItems.length > 0) {
      for (const item of schedulerItems) {
        try {
          await capturedExecuteQuery(
            item.prompt as string,
            { metadata: item.metadata, itemId: item.id },
          );
          const stateItem = mockSchedulerState.items.find((i: Record<string, unknown>) => i.id === item.id);
          if (stateItem) stateItem.status = 'completed';
        } catch {
          const stateItem = mockSchedulerState.items.find((i: Record<string, unknown>) => i.id === item.id);
          if (stateItem) stateItem.status = 'failed';
        }
      }
    }
    mockSchedulerState.status = 'completed';
  }),
  getState: vi.fn(() => mockSchedulerState),
  stop: vi.fn(),
};

// Use a class mock so `new QueueScheduler(...)` works correctly
const MockQueueScheduler = vi.fn(function(this: Record<string, unknown>, deps: Record<string, unknown>) {
  capturedExecuteQuery = deps.executeQuery as typeof capturedExecuteQuery;
  Object.assign(this, mockSchedulerInstance);
  return this;
}) as unknown as ReturnType<typeof vi.fn>;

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
  updateTask: mockUpdateTask,
  completeTask: mockCompleteTask,
  getTaskStatus: mockGetTaskStatus,
}));

vi.mock('../../../../../src-tauri/sidecar/cli/lib/para-db.mjs', () => ({
  listTasks: mockListTasks,
}));

vi.mock('../../../../../src-tauri/sidecar/ccw/cli/executor.mjs', () => ({
  execute: mockExecute,
}));

vi.mock('../../../../../src-tauri/sidecar/ccw/services/queue-scheduler.mjs', () => ({
  QueueScheduler: MockQueueScheduler,
}));

// NOTE: We use real filesystem for lock file operations (real temp directories).
// This avoids the ESM mock interception issue with node: prefix modules in .mjs files.

// ── Module under test ──────────────────────────────────────────────────

let handleExecute: (flags: Record<string, string | boolean>, jsonMode: boolean) => Promise<void>;

// Real temp directory for project path validation (avoids mocking node:fs)
import { mkdirSync, rmSync, existsSync, writeFileSync as fsWriteFileSync, unlinkSync as fsUnlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let testProjectPath: string;

// ── Test helpers ───────────────────────────────────────────────────────

function makeQueuedTask(
  id: string,
  title: string,
  priority: number | string,
  batchId: string,
  order: number,
  dependsOn: string[] = [],
) {
  return {
    id,
    title,
    status: 'executing',
    priority,
    sourcePath: testProjectPath,
    projectId: null,
    activity: [
      {
        at: '2026-03-22T00:00:00Z',
        action: 'queued',
        by: 'orion',
        detail: {
          batch_id: batchId,
          order,
          depends_on: dependsOn,
          parallel_group: batchId,
        },
      },
    ],
  };
}

function makeTaskEnvelopeWithSolution(id: string, title: string) {
  return {
    task: { id, title, status: 'executing', priority: 3, sourcePath: testProjectPath, activity: [] },
    solution: {
      approach: 'Fix the thing',
      files: [{ path: 'src/thing.ts', action: 'modify' }],
      subtasks: [],
      estimated_minutes: 30,
      commit_spec: { type: 'fix', scope: 'thing', message: 'fix thing' },
      test_spec: { unit: ['thing.test.ts'], commands: ['npm test'] },
    },
    context: null,
    progress: [],
    review: null,
    subtasks: [],
    pipeline_stage: 'planned',
  };
}

// ── Setup & teardown ───────────────────────────────────────────────────

beforeEach(async () => {
  vi.resetAllMocks();

  // Create a real temp directory so existsSync passes
  testProjectPath = join(tmpdir(), `execute-test-${process.pid}-${Date.now()}`);
  mkdirSync(testProjectPath, { recursive: true });

  // Re-apply default implementations after reset
  mockOpenDb.mockReturnValue(mockDb);
  mockExitWithError.mockImplementation(() => { throw new Error('EXIT_ERROR'); });
  mockExitWithUsage.mockImplementation(() => { throw new Error('EXIT_USAGE'); });
  mockAddActivity.mockReturnValue({
    id: 'task_1', title: 'Test', action: 'execution_started', by: 'orion', at: '2026-03-22T00:00:00Z',
  });
  mockUpdateTask.mockReturnValue({ id: 'task_1', status: 'paused' });
  mockCompleteTask.mockReturnValue({ id: 'task_1', status: 'completed' });
  MockQueueScheduler.mockImplementation(function(this: Record<string, unknown>, deps: Record<string, unknown>) {
    capturedExecuteQuery = deps.executeQuery as typeof capturedExecuteQuery;
    Object.assign(this, mockSchedulerInstance);
    return this;
  });

  // Reset scheduler state
  capturedExecuteQuery = null;
  schedulerItems = [];
  mockSchedulerState.status = 'completed';
  mockSchedulerState.items = [];
  mockSchedulerInstance.start.mockImplementation((items: Array<Record<string, unknown>>) => {
    schedulerItems = items;
    mockSchedulerState.status = 'running';
    mockSchedulerState.items = items.map(i => ({ ...i, status: 'queued' }));
  });
  mockSchedulerInstance.tick.mockImplementation(async () => {
    if (capturedExecuteQuery && schedulerItems.length > 0) {
      for (const item of schedulerItems) {
        try {
          await capturedExecuteQuery(
            item.prompt as string,
            { metadata: item.metadata, itemId: item.id },
          );
          const stateItem = mockSchedulerState.items.find((i: Record<string, unknown>) => i.id === item.id);
          if (stateItem) stateItem.status = 'completed';
        } catch {
          const stateItem = mockSchedulerState.items.find((i: Record<string, unknown>) => i.id === item.id);
          if (stateItem) stateItem.status = 'failed';
        }
      }
    }
    mockSchedulerState.status = 'completed';
  });
  mockSchedulerInstance.getState.mockImplementation(() => mockSchedulerState);

  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

  // Default: executor returns success
  mockExecute.mockResolvedValue({
    success: true,
    status: 'completed',
    exitCode: 0,
    stdout: 'Changes applied',
    stderr: '',
    executionId: 'exec-001',
    durationMs: 5000,
  });

  const mod = await import('../../../../../src-tauri/sidecar/cli/commands/para-execute.mjs');
  handleExecute = mod.handleExecute;
});

afterEach(() => {
  vi.restoreAllMocks();
  // Clean up lock file and temp dir
  try {
    const lockPath = join(testProjectPath, '.orion', 'execute.lock');
    if (existsSync(lockPath)) fsUnlinkSync(lockPath);
  } catch { /* ignore */ }
  try { rmSync(testProjectPath, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ═══════════════════════════════════════════════════════════════════════
// Input validation
// ═══════════════════════════════════════════════════════════════════════

describe('input validation', () => {
  it('exits with usage error when --project is missing', async () => {
    await expect(handleExecute({}, true)).rejects.toThrow('EXIT_USAGE');
    expect(mockExitWithUsage).toHaveBeenCalledWith(
      'para execute',
      expect.stringContaining('Usage'),
      true,
    );
  });

  it('exits with error when project path does not exist', async () => {
    await expect(handleExecute({ project: '/nonexistent/execute-test-xyz' }, true)).rejects.toThrow('EXIT_ERROR');
    expect(mockExitWithError).toHaveBeenCalledWith(
      expect.stringContaining('does not exist'),
      true,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// No queued tasks
// ═══════════════════════════════════════════════════════════════════════

describe('no queued tasks', () => {
  it('outputs message when no doing tasks exist', async () => {
    mockListTasks.mockReturnValue({ tasks: [], total: 0 });

    await handleExecute({ project: testProjectPath }, true);

    expect(mockOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        total: 0,
        message: expect.stringContaining('queue'),
      }),
      true,
    );
  });

  it('outputs message when tasks exist but none have queued activity', async () => {
    // Tasks exist but have no 'queued' activity entries
    mockListTasks.mockReturnValue({
      tasks: [{
        id: 'task_1',
        title: 'Unqueued Task',
        status: 'executing',
        priority: 3,
        sourcePath: testProjectPath,
        projectId: null,
        activity: [{ at: '2026-03-22T00:00:00Z', action: 'solution', by: 'orion' }],
      }],
      total: 1,
    });

    await handleExecute({ project: testProjectPath }, true);

    expect(mockOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        total: 0,
        message: expect.stringContaining('queue'),
      }),
      true,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Lock file management
// ═══════════════════════════════════════════════════════════════════════

describe('lock file management', () => {
  it('prevents concurrent execution when lock file has live PID', async () => {
    // Create a real lock file with the current process PID (always alive)
    const lockDir = join(testProjectPath, '.orion');
    mkdirSync(lockDir, { recursive: true });
    fsWriteFileSync(
      join(lockDir, 'execute.lock'),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    );

    await expect(handleExecute({ project: testProjectPath }, true)).rejects.toThrow('EXIT_ERROR');
    expect(mockExitWithError).toHaveBeenCalledWith(
      expect.stringContaining('already running'),
      true,
    );
  });

  it('overwrites stale lock file when PID is dead', async () => {
    // Create a real lock file with a PID that almost certainly doesn't exist
    const lockDir = join(testProjectPath, '.orion');
    mkdirSync(lockDir, { recursive: true });
    fsWriteFileSync(
      join(lockDir, 'execute.lock'),
      JSON.stringify({ pid: 999999999, startedAt: '2026-03-20T00:00:00Z' }),
    );

    // Set up tasks so execution can proceed
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    // Should proceed past lock acquisition (stale lock overwritten)
    expect(mockExitWithError).not.toHaveBeenCalledWith(
      expect.stringContaining('already running'),
      true,
    );
  });

  it('acquires lock when no lock file exists', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    // Lock file should have been created with real filesystem
    const lockPath = join(testProjectPath, '.orion', 'execute.lock');
    expect(existsSync(lockPath)).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Successful execution
// ═══════════════════════════════════════════════════════════════════════

describe('successful execution', () => {
  it('dispatches queued tasks through the scheduler', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    // QueueScheduler should have been instantiated
    expect(MockQueueScheduler).toHaveBeenCalledWith(
      expect.objectContaining({
        maxConcurrency: 2,
      }),
    );

    // start() and tick() should have been called
    expect(mockSchedulerInstance.start).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 'task_1' }),
      ]),
    );
    expect(mockSchedulerInstance.tick).toHaveBeenCalled();
  });

  it('writes execution_started activity when task begins', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    expect(mockAddActivity).toHaveBeenCalledWith(
      mockDb, 'task_1', 'execution_started', 'orion',
      expect.objectContaining({
        tool: 'codex',
      }),
    );
  });

  it('writes progress activity and completes task on success', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    // Should write progress activity
    expect(mockAddActivity).toHaveBeenCalledWith(
      mockDb, 'task_1', 'progress', 'orion',
      expect.objectContaining({
        message: expect.stringContaining('completed successfully'),
      }),
    );

    // Should complete the task
    expect(mockCompleteTask).toHaveBeenCalledWith(mockDb, 'task_1', 'orion');
  });

  it('uses the selected --tool flag', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath, tool: 'gemini' }, true);

    // The executeQuery callback in the scheduler should use 'gemini'
    expect(mockAddActivity).toHaveBeenCalledWith(
      mockDb, 'task_1', 'execution_started', 'orion',
      expect.objectContaining({ tool: 'gemini' }),
    );
  });

  it('defaults to codex tool when --tool not specified', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    expect(mockAddActivity).toHaveBeenCalledWith(
      mockDb, 'task_1', 'execution_started', 'orion',
      expect.objectContaining({ tool: 'codex' }),
    );
  });

  it('outputs summary with completed count', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    // Find the final summary output (not the scheduler event outputs)
    const summaryCall = mockOutput.mock.calls.find(
      (c: unknown[]) => {
        const arg = c[0] as Record<string, unknown>;
        return arg && typeof arg === 'object' && 'completed' in arg && 'total' in arg;
      },
    );
    expect(summaryCall).toBeDefined();
    const summary = summaryCall![0] as Record<string, unknown>;
    expect(summary.completed).toBe(1);
    expect(summary.failed).toBe(0);
    expect(summary.total).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Failed execution
// ═══════════════════════════════════════════════════════════════════════

describe('failed execution', () => {
  it('writes failed activity entry and sets status to blocked', async () => {
    mockExecute.mockResolvedValue({
      success: false,
      status: 'error',
      exitCode: 1,
      stdout: '',
      stderr: 'Compilation error: cannot find module',
      executionId: 'exec-fail-001',
      durationMs: 2000,
    });

    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    // Should write failed activity
    expect(mockAddActivity).toHaveBeenCalledWith(
      mockDb, 'task_1', 'failed', 'orion',
      expect.objectContaining({
        retryable: true,
        reason: expect.stringContaining('Compilation error'),
      }),
    );

    // Should set status to blocked (migration-0034 vocabulary)
    expect(mockUpdateTask).toHaveBeenCalledWith(
      mockDb, 'task_1', { status: 'blocked' },
    );
  });

  it('includes error in summary output', async () => {
    mockExecute.mockResolvedValue({
      success: false,
      status: 'error',
      exitCode: 1,
      stdout: '',
      stderr: 'Test failure',
      executionId: 'exec-fail-002',
      durationMs: 1000,
    });

    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    // Set up scheduler to report failure
    mockSchedulerState.items = [{ id: 'task_1', status: 'failed', error: 'Test failure' }];

    await handleExecute({ project: testProjectPath }, true);

    const summaryCall = mockOutput.mock.calls.find(
      (c: unknown[]) => {
        const arg = c[0] as Record<string, unknown>;
        return arg && typeof arg === 'object' && 'failed' in arg && 'total' in arg;
      },
    );
    expect(summaryCall).toBeDefined();
    const summary = summaryCall![0] as Record<string, unknown>;
    expect(summary.failed).toBe(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Multiple batches
// ═══════════════════════════════════════════════════════════════════════

describe('multiple batches', () => {
  it('dispatches tasks from multiple batches in order', async () => {
    const tasks = [
      makeQueuedTask('task_1', 'Task A', 2, 'batch-0', 0),
      makeQueuedTask('task_2', 'Task B', 3, 'batch-1', 0, ['task_1']),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 2 });

    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelopeWithSolution('task_1', 'Task A'))
      .mockReturnValueOnce(makeTaskEnvelopeWithSolution('task_2', 'Task B'));

    await handleExecute({ project: testProjectPath }, true);

    // Both tasks should be passed to the scheduler
    expect(mockSchedulerInstance.start).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 'task_1' }),
        expect.objectContaining({ id: 'task_2' }),
      ]),
    );

    // Items should have correct dependency metadata
    const startCall = mockSchedulerInstance.start.mock.calls[0][0];
    const item2 = startCall.find((i: Record<string, unknown>) => i.id === 'task_2');
    expect(item2!.dependsOn).toContain('task_1');
  });

  it('reconstructs batch order from queued activity entries', async () => {
    // Tasks from batch-1 listed before batch-0 (out of order)
    const tasks = [
      makeQueuedTask('task_2', 'Task B', 3, 'batch-1', 0, ['task_1']),
      makeQueuedTask('task_1', 'Task A', 2, 'batch-0', 0),
    ];
    mockListTasks.mockReturnValue({ tasks, total: 2 });

    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelopeWithSolution('task_2', 'Task B'))
      .mockReturnValueOnce(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    // Should still work — reconstructBatches sorts by batch index
    expect(mockSchedulerInstance.start).toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Cancelled tasks (dependency failures)
// ═══════════════════════════════════════════════════════════════════════

describe('cancelled tasks from dependency failures', () => {
  it('includes cancelled tasks in the summary', async () => {
    mockListTasks.mockReturnValue({
      tasks: [
        makeQueuedTask('task_1', 'Task A', 2, 'batch-0', 0),
        makeQueuedTask('task_2', 'Task B', 3, 'batch-1', 0, ['task_1']),
      ],
      total: 2,
    });

    mockGetTaskStatus
      .mockReturnValueOnce(makeTaskEnvelopeWithSolution('task_1', 'Task A'))
      .mockReturnValueOnce(makeTaskEnvelopeWithSolution('task_2', 'Task B'));

    // First task fails
    mockExecute.mockResolvedValue({
      success: false,
      status: 'error',
      exitCode: 1,
      stdout: '',
      stderr: 'Build failed',
      executionId: 'exec-003',
      durationMs: 1000,
    });

    // Override tick to simulate: task_1 fails, task_2 gets cancelled by scheduler
    mockSchedulerInstance.tick.mockImplementation(async () => {
      // Only execute task_1 (task_2 depends on it and would be cancelled)
      if (capturedExecuteQuery && schedulerItems.length > 0) {
        const item = schedulerItems[0]; // Only execute first item
        try {
          await capturedExecuteQuery(
            item.prompt as string,
            { metadata: item.metadata, itemId: item.id },
          );
        } catch {
          // Task 1 fails
        }
      }
      // Set final state: task_1 failed, task_2 cancelled
      mockSchedulerState.status = 'failed';
      mockSchedulerState.items = [
        { id: 'task_1', status: 'failed', error: 'Build failed', metadata: { title: 'Task A' } },
        { id: 'task_2', status: 'cancelled', error: 'Dependency failed', metadata: { title: 'Task B' } },
      ];
    });

    await handleExecute({ project: testProjectPath }, true);

    const summaryCall = mockOutput.mock.calls.find(
      (c: unknown[]) => {
        const arg = c[0] as Record<string, unknown>;
        return arg && typeof arg === 'object' && 'cancelled' in arg;
      },
    );
    expect(summaryCall).toBeDefined();
    const summary = summaryCall![0] as Record<string, unknown>;
    expect(summary.cancelled).toBeGreaterThanOrEqual(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Max concurrency
// ═══════════════════════════════════════════════════════════════════════

describe('max concurrency', () => {
  it('passes --max-concurrency flag to the scheduler', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath, 'max-concurrency': '4' }, true);

    expect(MockQueueScheduler).toHaveBeenCalledWith(
      expect.objectContaining({ maxConcurrency: 4 }),
    );
  });

  it('defaults to max concurrency of 2', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });
    mockGetTaskStatus.mockReturnValue(makeTaskEnvelopeWithSolution('task_1', 'Task A'));

    await handleExecute({ project: testProjectPath }, true);

    expect(MockQueueScheduler).toHaveBeenCalledWith(
      expect.objectContaining({ maxConcurrency: 2 }),
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// Cleanup
// ═══════════════════════════════════════════════════════════════════════

describe('cleanup', () => {
  it('closes db in finally block', async () => {
    mockListTasks.mockReturnValue({ tasks: [], total: 0 });

    await handleExecute({ project: testProjectPath }, true);

    expect(mockDbClose).toHaveBeenCalled();
  });

  it('skips tasks without solutions during execution', async () => {
    mockListTasks.mockReturnValue({
      tasks: [makeQueuedTask('task_1', 'Task A', 3, 'batch-0', 0)],
      total: 1,
    });

    mockGetTaskStatus.mockReturnValue({
      ...makeTaskEnvelopeWithSolution('task_1', 'Task A'),
      solution: null, // No solution
    });

    // Should exit with error since no valid items to execute
    await expect(handleExecute({ project: testProjectPath }, true)).rejects.toThrow('EXIT_ERROR');
    expect(mockExitWithError).toHaveBeenCalledWith(
      expect.stringContaining('No tasks with valid solutions'),
      true,
    );
  });
});
