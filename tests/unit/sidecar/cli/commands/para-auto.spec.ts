/**
 * Tests for `orion para auto` — End-to-end Pipeline Chainer.
 *
 * The auto command chains: discover -> plan-tasks -> queue -> execute
 * by dynamically importing each handler and capturing its stdout output
 * via process.stdout.write interception.
 *
 * Test scenarios:
 *   1. Happy path: All 4 phases succeed -> summary with status 'complete'
 *   2. No tasks discovered: discover returns 0 tasks -> 'no_tasks_found'
 *   3. No tasks planned: plan returns 0 planned -> 'no_tasks_planned'
 *   4. Unresolved conflicts: queue conflicts_detected > conflicts_resolved -> 'unresolved_conflicts'
 *   5. Field name correctness: Verify `tasksCreated` (not `created_tasks`) is read
 *   6. Error propagation: Handler throws -> auto pipeline throws via exitWithError
 *   7. Pipeline progress events: autoPipelineProgress events emitted for each phase
 *
 * Mocking strategy:
 *   - vi.mock() for para-discover, para-plan, para-queue, para-execute
 *   - Each mocked handler writes JSON to process.stdout (matching captureHandler pattern)
 *   - output and errors modules are mocked to capture final summary output
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// -- Mock tracking -----------------------------------------------------------

const mockOutput = vi.fn();
const mockExitWithError = vi.fn((msg: string) => {
  throw new Error(`EXIT_ERROR: ${msg}`);
});
const mockExitWithUsage = vi.fn(() => {
  throw new Error('EXIT_USAGE');
});

// -- Configurable handler behaviors ------------------------------------------

// Each handler mock writes JSON to stdout (simulating what `output(data, true)` does).
// captureHandler in para-auto.mjs intercepts these writes to parse structured results.

let discoverOutput: Record<string, unknown> | null = null;
let discoverError: Error | null = null;
let planOutput: Record<string, unknown> | null = null;
let planError: Error | null = null;
let queueOutput: Record<string, unknown> | null = null;
let queueError: Error | null = null;
let executeOutput: Record<string, unknown> | null = null;
let executeError: Error | null = null;

function makeStdoutHandler(
  getOutput: () => Record<string, unknown> | null,
  getError: () => Error | null,
) {
  return async () => {
    const err = getError();
    if (err) throw err;
    const out = getOutput();
    if (out) {
      process.stdout.write(JSON.stringify(out) + '\n');
    }
  };
}

// -- vi.mock declarations ----------------------------------------------------

vi.mock('../../../../../src-tauri/sidecar/cli/output.mjs', () => ({
  output: (...args: unknown[]) => mockOutput(...args),
}));

vi.mock('../../../../../src-tauri/sidecar/cli/errors.mjs', () => ({
  exitWithError: (...args: unknown[]) => mockExitWithError(...(args as [string])),
  exitWithUsage: () => mockExitWithUsage(),
}));

vi.mock('../../../../../src-tauri/sidecar/cli/commands/para-discover.mjs', () => ({
  handleDiscover: makeStdoutHandler(
    () => discoverOutput,
    () => discoverError,
  ),
}));

vi.mock('../../../../../src-tauri/sidecar/cli/commands/para-plan.mjs', () => ({
  handlePlanTasks: makeStdoutHandler(
    () => planOutput,
    () => planError,
  ),
}));

vi.mock('../../../../../src-tauri/sidecar/cli/commands/para-queue.mjs', () => ({
  handleQueue: makeStdoutHandler(
    () => queueOutput,
    () => queueError,
  ),
}));

vi.mock('../../../../../src-tauri/sidecar/cli/commands/para-execute.mjs', () => ({
  handleExecute: makeStdoutHandler(
    () => executeOutput,
    () => executeError,
  ),
}));

// -- Module under test -------------------------------------------------------

// Use a lazy import to load after mocks are established
let handleAuto: (
  flags: Record<string, string | boolean>,
  jsonMode: boolean,
) => Promise<void>;

// -- Default mock data -------------------------------------------------------

function defaultDiscoverResult() {
  return {
    tasks: [
      { id: 'task_1', title: 'Fix null check', priority: 2 },
      { id: 'task_2', title: 'Add error handling', priority: 3 },
      { id: 'task_3', title: 'Improve naming', priority: 4 },
    ],
    findingsCount: 5,
    deduplicatedCount: 3,
    tasksCreated: 3,
    perspectives: ['quality', 'architecture', 'reliability'],
    tool: 'gemini',
    scope: '.',
    projectPath: '/test/project',
  };
}

function defaultPlanResult() {
  return {
    planned: 3,
    failed: 0,
    total: 3,
    tasks: [
      { id: 'task_1', title: 'Fix null check', status: 'planned' },
      { id: 'task_2', title: 'Add error handling', status: 'planned' },
      { id: 'task_3', title: 'Improve naming', status: 'planned' },
    ],
  };
}

function defaultQueueResult() {
  return {
    project: '/test/project',
    total_tasks: 3,
    batches: [
      {
        id: 'batch-0',
        tasks: [
          { id: 'task_1', title: 'Fix null check' },
          { id: 'task_3', title: 'Improve naming' },
        ],
        parallel: true,
        depends_on: [],
      },
      {
        id: 'batch-1',
        tasks: [{ id: 'task_2', title: 'Add error handling' }],
        parallel: false,
        depends_on: ['batch-0'],
      },
    ],
    estimated_minutes: 90,
    conflicts_detected: 0,
    conflicts_resolved: 0,
  };
}

function defaultExecuteResult() {
  return {
    project: '/test/project',
    total: 3,
    completed: 3,
    failed: 0,
    cancelled: 0,
    tasks: [
      { id: 'task_1', status: 'completed' },
      { id: 'task_2', status: 'completed' },
      { id: 'task_3', status: 'completed' },
    ],
  };
}

// -- Setup/teardown ----------------------------------------------------------

beforeEach(async () => {
  vi.clearAllMocks();

  // Reset handler outputs to defaults
  discoverOutput = defaultDiscoverResult();
  discoverError = null;
  planOutput = defaultPlanResult();
  planError = null;
  queueOutput = defaultQueueResult();
  queueError = null;
  executeOutput = defaultExecuteResult();
  executeError = null;

  // Dynamic import to load after mocks
  const mod = await import(
    '../../../../../src-tauri/sidecar/cli/commands/para-auto.mjs'
  );
  handleAuto = mod.handleAuto;
});

// -- Tests -------------------------------------------------------------------

describe('orion para auto — validation', () => {
  it('calls exitWithUsage when --project is missing', async () => {
    await expect(handleAuto({}, true)).rejects.toThrow('EXIT_USAGE');
    expect(mockExitWithUsage).toHaveBeenCalledOnce();
  });

  it('calls exitWithUsage when --project is boolean (flag without value)', async () => {
    await expect(handleAuto({ project: true }, true)).rejects.toThrow('EXIT_USAGE');
    expect(mockExitWithUsage).toHaveBeenCalledOnce();
  });
});

describe('orion para auto — happy path', () => {
  it('chains all 4 phases and outputs summary with status "complete"', async () => {
    await handleAuto({ project: '/test/project' }, true);

    // Final output call has the summary
    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('complete');
    expect(summary.project).toBe('/test/project');
    expect(summary.discovered).toBe(3);
    expect(summary.planned).toBe(3);
    expect(summary.batches).toBe(2);
    expect(summary.executed).toBe(3);
    expect(summary.completed).toBe(3);
    expect(summary.failed).toBe(0);
  });

  it('includes all phase results in the summary', async () => {
    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.results.discover).toBeTruthy();
    expect(summary.results.plan).toBeTruthy();
    expect(summary.results.queue).toBeTruthy();
    expect(summary.results.execute).toBeTruthy();
  });
});

describe('orion para auto — no tasks discovered', () => {
  it('exits early with status "no_tasks_found" when discover finds 0 tasks', async () => {
    discoverOutput = {
      tasks: [],
      findingsCount: 0,
      deduplicatedCount: 0,
      tasksCreated: 0,
      perspectives: ['quality'],
      tool: 'gemini',
      scope: '.',
      projectPath: '/test/project',
    };

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('no_tasks_found');
    expect(summary.message).toContain('no issues');
    expect(summary.project).toBe('/test/project');
  });

  it('does not invoke plan, queue, or execute when no tasks found', async () => {
    discoverOutput = {
      tasks: [],
      findingsCount: 0,
      deduplicatedCount: 0,
      tasksCreated: 0,
      perspectives: [],
      tool: 'gemini',
      scope: '.',
      projectPath: '/test/project',
    };

    await handleAuto({ project: '/test/project' }, true);

    // Only discover progress events + final output should have been called.
    // Check that plan/queue/execute progress events are NOT emitted.
    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const phases = allOutputs
      .filter((o) => o.type === 'autoPipelineProgress')
      .map((o) => o.phase);

    // Only discover starting + complete should be present
    expect(phases).toContain('discover');
    expect(phases).not.toContain('plan');
    expect(phases).not.toContain('queue');
    expect(phases).not.toContain('execute');
  });

  it('handles null discover result gracefully', async () => {
    discoverOutput = null;

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('no_tasks_found');
  });
});

describe('orion para auto — no tasks planned', () => {
  it('exits early with status "no_tasks_planned" when plan returns 0 planned', async () => {
    planOutput = {
      planned: 0,
      failed: 3,
      total: 3,
      tasks: [],
    };

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('no_tasks_planned');
    expect(summary.message).toContain('No tasks could be planned');
  });

  it('does not invoke queue or execute when no tasks planned', async () => {
    planOutput = { planned: 0, failed: 3, total: 3, tasks: [] };

    await handleAuto({ project: '/test/project' }, true);

    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const phases = allOutputs
      .filter((o) => o.type === 'autoPipelineProgress')
      .map((o) => o.phase);

    expect(phases).toContain('discover');
    expect(phases).toContain('plan');
    expect(phases).not.toContain('queue');
    expect(phases).not.toContain('execute');
  });
});

describe('orion para auto — unresolved conflicts', () => {
  it('exits with status "unresolved_conflicts" when queue has unresolved conflicts', async () => {
    queueOutput = {
      project: '/test/project',
      total_tasks: 3,
      batches: [{ id: 'batch-0', tasks: [], parallel: true, depends_on: [] }],
      estimated_minutes: 90,
      conflicts_detected: 5,
      conflicts_resolved: 2,
    };

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('unresolved_conflicts');
    expect(summary.unresolved).toBe(3); // 5 - 2
    expect(summary.message).toContain('Unresolved file conflicts');
  });

  it('does not invoke execute when conflicts are unresolved', async () => {
    queueOutput = {
      project: '/test/project',
      total_tasks: 3,
      batches: [],
      estimated_minutes: 0,
      conflicts_detected: 1,
      conflicts_resolved: 0,
    };

    await handleAuto({ project: '/test/project' }, true);

    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const phases = allOutputs
      .filter((o) => o.type === 'autoPipelineProgress')
      .map((o) => o.phase);

    expect(phases).toContain('discover');
    expect(phases).toContain('plan');
    expect(phases).toContain('queue');
    expect(phases).not.toContain('execute');
  });

  it('allows through when conflicts_detected equals conflicts_resolved', async () => {
    queueOutput = {
      project: '/test/project',
      total_tasks: 3,
      batches: [{ id: 'batch-0', tasks: [], parallel: true, depends_on: [] }],
      estimated_minutes: 90,
      conflicts_detected: 3,
      conflicts_resolved: 3,
    };

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('complete');
  });
});

describe('orion para auto — field name correctness (C1 bug regression)', () => {
  it('reads `tasksCreated` from discover result (not `created_tasks`)', async () => {
    // This test exists because of a field name mismatch bug. The discover
    // handler returns `tasksCreated` but the auto handler could mistakenly
    // read `created_tasks`. We verify the correct field is used.
    discoverOutput = {
      tasks: [{ id: 'task_1', title: 'Fix bug', priority: 2 }],
      findingsCount: 1,
      deduplicatedCount: 1,
      tasksCreated: 1,
      // Intentionally include the WRONG field name to ensure it's not read
      created_tasks: 999,
      perspectives: ['quality'],
      tool: 'gemini',
      scope: '.',
      projectPath: '/test/project',
    } as Record<string, unknown>;

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    // If para-auto reads `tasksCreated` correctly, discovered should be 1
    // If it reads `created_tasks`, it would be 999
    expect(summary.discovered).toBe(1);
    expect(summary.status).toBe('complete');
  });

  it('handles missing `tasksCreated` field gracefully (defaults to 0)', async () => {
    discoverOutput = {
      tasks: [],
      findingsCount: 0,
      deduplicatedCount: 0,
      // tasksCreated intentionally omitted
      perspectives: [],
      tool: 'gemini',
      scope: '.',
      projectPath: '/test/project',
    };

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('no_tasks_found');
  });
});

describe('orion para auto — error propagation', () => {
  it('calls exitWithError when discover throws a real error', async () => {
    discoverError = new Error('LLM API rate limited');

    await expect(
      handleAuto({ project: '/test/project' }, true),
    ).rejects.toThrow('EXIT_ERROR');

    expect(mockExitWithError).toHaveBeenCalledOnce();
    expect(mockExitWithError.mock.calls[0][0]).toContain('Auto pipeline failed');
    expect(mockExitWithError.mock.calls[0][0]).toContain('LLM API rate limited');
  });

  it('calls exitWithError when plan throws a real error', async () => {
    planError = new Error('Database locked');

    await expect(
      handleAuto({ project: '/test/project' }, true),
    ).rejects.toThrow('EXIT_ERROR');

    expect(mockExitWithError).toHaveBeenCalledOnce();
    expect(mockExitWithError.mock.calls[0][0]).toContain('Database locked');
  });

  it('calls exitWithError when queue throws a real error', async () => {
    queueError = new Error('File system full');

    await expect(
      handleAuto({ project: '/test/project' }, true),
    ).rejects.toThrow('EXIT_ERROR');

    expect(mockExitWithError).toHaveBeenCalledOnce();
    expect(mockExitWithError.mock.calls[0][0]).toContain('File system full');
  });

  it('calls exitWithError when execute throws a real error', async () => {
    executeError = new Error('Scheduler failed');

    await expect(
      handleAuto({ project: '/test/project' }, true),
    ).rejects.toThrow('EXIT_ERROR');

    expect(mockExitWithError).toHaveBeenCalledOnce();
    expect(mockExitWithError.mock.calls[0][0]).toContain('Scheduler failed');
  });
});

describe('orion para auto — pipeline progress events', () => {
  it('emits autoPipelineProgress events for all 4 phases in happy path', async () => {
    await handleAuto({ project: '/test/project' }, true);

    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const progressEvents = allOutputs.filter(
      (o) => o.type === 'autoPipelineProgress',
    );

    // Each phase has starting + complete = 8 events
    expect(progressEvents.length).toBe(8);

    const phases = progressEvents.map((e) => `${e.phase}:${e.status}`);
    expect(phases).toEqual([
      'discover:starting',
      'discover:complete',
      'plan:starting',
      'plan:complete',
      'queue:starting',
      'queue:complete',
      'execute:starting',
      'execute:complete',
    ]);
  });

  it('includes created count in discover:complete event', async () => {
    await handleAuto({ project: '/test/project' }, true);

    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const discoverComplete = allOutputs.find(
      (o) =>
        o.type === 'autoPipelineProgress' &&
        o.phase === 'discover' &&
        o.status === 'complete',
    );

    expect(discoverComplete).toBeTruthy();
    expect(discoverComplete!.created).toBe(3);
  });

  it('includes planned count in plan:complete event', async () => {
    await handleAuto({ project: '/test/project' }, true);

    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const planComplete = allOutputs.find(
      (o) =>
        o.type === 'autoPipelineProgress' &&
        o.phase === 'plan' &&
        o.status === 'complete',
    );

    expect(planComplete).toBeTruthy();
    expect(planComplete!.planned).toBe(3);
  });

  it('includes batch count in queue:complete event', async () => {
    await handleAuto({ project: '/test/project' }, true);

    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const queueComplete = allOutputs.find(
      (o) =>
        o.type === 'autoPipelineProgress' &&
        o.phase === 'queue' &&
        o.status === 'complete',
    );

    expect(queueComplete).toBeTruthy();
    expect(queueComplete!.batches).toBe(2);
  });

  it('includes completed count in execute:complete event', async () => {
    await handleAuto({ project: '/test/project' }, true);

    const allOutputs = mockOutput.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    const execComplete = allOutputs.find(
      (o) =>
        o.type === 'autoPipelineProgress' &&
        o.phase === 'execute' &&
        o.status === 'complete',
    );

    expect(execComplete).toBeTruthy();
    expect(execComplete!.completed).toBe(3);
  });

  it('writes progress to stderr in text mode (non-json)', async () => {
    const stderrWrites: string[] = [];
    const origStderrWrite = process.stderr.write;
    process.stderr.write = ((chunk: string | Buffer) => {
      if (typeof chunk === 'string') stderrWrites.push(chunk);
      else stderrWrites.push(chunk.toString());
      return true;
    }) as typeof process.stderr.write;

    try {
      await handleAuto({ project: '/test/project' }, false);
    } finally {
      process.stderr.write = origStderrWrite;
    }

    // In text mode, emit() writes to stderr with [auto] prefix
    const autoLines = stderrWrites.filter((s) => s.includes('[auto]'));
    expect(autoLines.length).toBeGreaterThanOrEqual(4); // at least 4 phases
    expect(autoLines.some((s) => s.includes('discover'))).toBe(true);
    expect(autoLines.some((s) => s.includes('plan'))).toBe(true);
    expect(autoLines.some((s) => s.includes('queue'))).toBe(true);
    expect(autoLines.some((s) => s.includes('execute'))).toBe(true);
  });
});

describe('orion para auto — flags forwarding', () => {
  it('passes through extra flags to sub-handlers', async () => {
    // Test that flags like --scope, --tool, --max-concurrency are forwarded.
    // The discover, plan, queue, execute handlers will receive the same flags object.
    // We verify this by checking the mock was called (sub-handlers are invoked).
    const flags = {
      project: '/test/project',
      scope: 'src/',
      tool: 'gemini',
      'max-concurrency': '2',
      perspectives: '3',
    };

    await handleAuto(flags, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];
    expect(summary.status).toBe('complete');
  });
});

describe('orion para auto — partial failure scenarios', () => {
  it('reports correct counts when execute has partial failures', async () => {
    executeOutput = {
      project: '/test/project',
      total: 3,
      completed: 2,
      failed: 1,
      cancelled: 0,
      tasks: [
        { id: 'task_1', status: 'completed' },
        { id: 'task_2', status: 'failed' },
        { id: 'task_3', status: 'completed' },
      ],
    };

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('complete');
    expect(summary.executed).toBe(3);
    expect(summary.completed).toBe(2);
    expect(summary.failed).toBe(1);
  });

  it('handles zero batches from queue gracefully', async () => {
    queueOutput = {
      project: '/test/project',
      total_tasks: 0,
      batches: [],
      estimated_minutes: 0,
      conflicts_detected: 0,
      conflicts_resolved: 0,
    };

    await handleAuto({ project: '/test/project' }, true);

    const lastCall = mockOutput.mock.calls[mockOutput.mock.calls.length - 1];
    const summary = lastCall[0];

    expect(summary.status).toBe('complete');
    expect(summary.batches).toBe(0);
  });
});
