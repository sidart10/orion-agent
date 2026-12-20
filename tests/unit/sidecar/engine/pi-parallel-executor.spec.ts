/**
 * Pi Parallel Executor Tests
 *
 * Tests executeParallel() concurrent dispatch: independent task completion,
 * partial failure handling, failFast cancellation, concurrency bounding,
 * and mapConcurrent utility.
 *
 * Mocks pi-subagent-runner.mjs to return controlled SubagentResult objects
 * so tests verify orchestration logic without real LLM calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Mock runSubagent from pi-subagent-runner.mjs
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockRunSubagent = vi.fn();
  return { mockRunSubagent };
});

// NOTE: runSubagent is mocked here, so the synthesized task-progress IPC events
// (taskStarted / taskProgress / taskNotification) are never produced in this
// spec. Per-task task-event parity (one taskStarted + one taskNotification per
// dispatched task, each with a distinct toolUseId) is covered end-to-end by
// the runner spec: tests/unit/sidecar/engine/pi-subagent-runner.spec.ts
// ("runSubagent - task progress events").
vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: mocks.mockRunSubagent,
}));

import {
  executeParallel as executeParallelRaw,
  mapConcurrent,
  MAX_CONCURRENCY,
  aggregateParallelOutputs,
} from '../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs';
import {
  assertTrustedRunPolicyContext,
  createRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

let policyRoot = '';

function makePolicyContext(root: string) {
  const activeRules: unknown[] = [];
  return createRunPolicyContext({
    schemaVersion: 2,
    processGeneration: 42,
    accessMode: 'sandboxed',
    workspaceRoot: root,
    containmentRoot: root,
    projectPath: root,
    ruleRevision: 1,
    ruleGeneration: createHash('sha256').update(JSON.stringify(activeRules)).update('\n').update('[]').digest('hex'),
    securityRevision: 2,
    activeRules,
    pathGrants: [],
    userAvailable: true,
  });
}

function executeParallel(tasks: any[], options: Record<string, any> = {}) {
  if (options.runPolicyContext || tasks.length === 0) {
    return tasks.length === 0
      ? executeParallelRaw(tasks, options)
      : executeParallelRaw(tasks, options);
  }
  return executeParallelRaw(tasks, {
    ...options,
    cwd: policyRoot,
    runPolicyContext: makePolicyContext(policyRoot),
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSuccessResult(agent: string, text: string) {
  return {
    agent,
    task: 'test task',
    text,
    exitCode: 0,
    usage: { input: 10, output: 5 },
    model: 'openrouter/test-model',
    attemptedModels: ['openrouter/test-model'],
    modelAttempts: [{ model: 'openrouter/test-model', success: true }],
    error: null,
    cancelled: false,
  };
}

function makeFailureResult(agent: string, error: string) {
  return {
    agent,
    task: 'test task',
    text: '',
    exitCode: 1,
    usage: { input: 5, output: 0 },
    model: 'openrouter/test-model',
    attemptedModels: ['openrouter/test-model'],
    modelAttempts: [{ model: 'openrouter/test-model', success: false, error }],
    error,
    cancelled: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  policyRoot = mkdtempSync(join(tmpdir(), 'orion-pi-parallel-default-'));
});

afterEach(() => {
  rmSync(policyRoot, { recursive: true, force: true });
});

// ==========================================================================
// mapConcurrent
// ==========================================================================

describe('mapConcurrent', () => {
  it('preserves result order regardless of completion time', async () => {
    const results = await mapConcurrent(
      ['a', 'b', 'c'],
      3,
      async (item: string, i: number) => {
        // Different completion times
        await new Promise((r) => setTimeout(r, (3 - i) * 10));
        return `result-${item}`;
      },
      0, // no stagger for test speed
    );

    expect(results).toEqual(['result-a', 'result-b', 'result-c']);
  });

  it('bounds concurrency to the specified limit', async () => {
    let peakConcurrent = 0;
    let currentConcurrent = 0;

    const results = await mapConcurrent(
      [1, 2, 3, 4, 5],
      2,
      async (item: number) => {
        currentConcurrent++;
        peakConcurrent = Math.max(peakConcurrent, currentConcurrent);
        await new Promise((r) => setTimeout(r, 20));
        currentConcurrent--;
        return item * 10;
      },
      0, // no stagger for test speed
    );

    expect(results).toEqual([10, 20, 30, 40, 50]);
    expect(peakConcurrent).toBeLessThanOrEqual(2);
  });
});

// ==========================================================================
// executeParallel
// ==========================================================================

describe('executeParallel', () => {
  it('derives exact non-widening child contexts before parallel dispatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-pi-parallel-policy-'));
    const childDir = mkdtempSync(join(root, 'child-'));
    const activeRules: unknown[] = [];
    const parent = createRunPolicyContext({
      schemaVersion: 2,
      processGeneration: 42,
      accessMode: 'sandboxed',
      workspaceRoot: root,
      containmentRoot: root,
      projectPath: root,
      ruleRevision: 1,
      ruleGeneration: createHash('sha256').update(JSON.stringify(activeRules)).update('\n').update('[]').digest('hex'),
      securityRevision: 2,
      activeRules,
      pathGrants: [],
      userAvailable: true,
    });
    mocks.mockRunSubagent.mockResolvedValue(makeSuccessResult('worker', 'done'));
    try {
      await executeParallel([{ agent: 'worker', task: 'inspect', cwd: childDir }], {
        cwd: root,
        runPolicyContext: parent,
      } as any);
      const options = mocks.mockRunSubagent.mock.calls[0][2];
      expect(options.cwd).toBe(realpathSync(childDir));
      expect(assertTrustedRunPolicyContext(options.runPolicyContext).executionCwd).toBe(realpathSync(childDir));
      expect(options.runPolicyContext.activeRules).toBe(parent.activeRules);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects any parallel cwd escape before dispatching siblings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-pi-parallel-parent-'));
    const outside = mkdtempSync(join(tmpdir(), 'orion-pi-parallel-outside-'));
    const activeRules: unknown[] = [];
    const parent = createRunPolicyContext({
      schemaVersion: 2,
      processGeneration: 42,
      accessMode: 'sandboxed',
      workspaceRoot: root,
      containmentRoot: root,
      projectPath: root,
      ruleRevision: 1,
      ruleGeneration: createHash('sha256').update(JSON.stringify(activeRules)).update('\n').update('[]').digest('hex'),
      securityRevision: 2,
      activeRules,
      pathGrants: [],
      userAvailable: true,
    });
    try {
      await expect(executeParallel([
        { agent: 'worker', task: 'inside', cwd: root },
        { agent: 'worker', task: 'escape', cwd: outside },
      ], { cwd: root, runPolicyContext: parent } as any)).rejects.toThrow(/cannot widen/i);
      expect(mocks.mockRunSubagent).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('forwards the complete bounded child-security contract to every task', async () => {
    mocks.mockRunSubagent.mockResolvedValue(makeSuccessResult('worker', 'done'));
    const canUseTool = vi.fn();
    const customTools = [{ name: 'mcp__orion__query_para' }];
    const capabilities = { pi_sandbox: { enabled: true } };

    await executeParallel(
      [{ agent: 'worker', task: 'inspect' }],
      {
        additionalAgentsDirs: ['/vault/agents'],
        customTools,
        skillsPaths: ['/orion/skills'],
        subagentWriter: vi.fn(),
        canUseTool,
        noUserAvailable: true,
        capabilities,
        sandboxPolicyOverride: capabilities.pi_sandbox,
        sandboxEnabled: true,
        commandPrefixBypass: ['orion'],
        deniedCommandPrefixes: ['codex'],
      },
    );

    expect(mocks.mockRunSubagent).toHaveBeenCalledWith(
      'worker',
      'inspect',
      expect.objectContaining({
        additionalAgentsDirs: ['/vault/agents'],
        customTools,
        skillsPaths: ['/orion/skills'],
        canUseTool,
        noUserAvailable: true,
        capabilities,
        sandboxPolicyOverride: capabilities.pi_sandbox,
        sandboxEnabled: true,
        commandPrefixBypass: ['orion'],
        deniedCommandPrefixes: ['codex'],
      }),
    );
  });
  it('runs 2 independent tasks and returns both results', async () => {
    mocks.mockRunSubagent
      .mockResolvedValueOnce(makeSuccessResult('scout', 'Scout result'))
      .mockResolvedValueOnce(makeSuccessResult('researcher', 'Research result'));

    const result = await executeParallel(
      [
        { agent: 'scout', task: 'Explore codebase' },
        { agent: 'researcher', task: 'Research patterns' },
      ],
      { cwd: '/tmp/test' }
    );

    expect(result.details.mode).toBe('parallel');
    expect(result.details.results).toHaveLength(2);
    expect(result.details.totalTasks).toBe(2);
    expect(result.details.results[0].agent).toBe('scout');
    expect(result.details.results[1].agent).toBe('researcher');
    expect(result.isError).toBeUndefined(); // both succeeded
    expect(result.content[0].text).toContain('2/2 succeeded');
  });

  it('returns partial failure when 1 succeeds and 1 fails (no failFast)', async () => {
    mocks.mockRunSubagent
      .mockResolvedValueOnce(makeSuccessResult('scout', 'Scout found it'))
      .mockResolvedValueOnce(makeFailureResult('worker', 'Model crashed'));

    const result = await executeParallel(
      [
        { agent: 'scout', task: 'Find files' },
        { agent: 'worker', task: 'Build feature' },
      ],
      { cwd: '/tmp/test', failFast: false }
    );

    expect(result.details.results).toHaveLength(2);
    expect(result.details.results[0].exitCode).toBe(0);
    expect(result.details.results[1].exitCode).toBe(1);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('1/2 succeeded');
  });

  it('skips remaining tasks on failFast when first task fails', async () => {
    // Use concurrency=1 to ensure sequential execution so failFast triggers
    // before the second task starts
    mocks.mockRunSubagent
      .mockResolvedValueOnce(makeFailureResult('planner', 'Planner died'));
    // Second call should not happen, but if it does:
    mocks.mockRunSubagent
      .mockResolvedValueOnce(makeSuccessResult('worker', 'Should not run'));

    const result = await executeParallel(
      [
        { agent: 'planner', task: 'Plan the work' },
        { agent: 'worker', task: 'Do the work' },
      ],
      { cwd: '/tmp/test', failFast: true, concurrency: 1 }
    );

    expect(result.isError).toBe(true);
    // First task ran and failed
    expect(result.details.results[0].exitCode).toBe(1);
    expect(result.details.results[0].agent).toBe('planner');
    // Second task should be skipped (exitCode -1)
    expect(result.details.results[1].exitCode).toBe(-1);
    expect(result.details.results[1].cancelled).toBe(true);
  });

  it('respects concurrency limit from options', async () => {
    let peakConcurrent = 0;
    let currentConcurrent = 0;

    mocks.mockRunSubagent.mockImplementation(async (agent: string) => {
      currentConcurrent++;
      peakConcurrent = Math.max(peakConcurrent, currentConcurrent);
      // Simulate some work
      await new Promise((r) => setTimeout(r, 30));
      currentConcurrent--;
      return makeSuccessResult(agent, `Result from ${agent}`);
    });

    await executeParallel(
      [
        { agent: 'a', task: 't1' },
        { agent: 'b', task: 't2' },
        { agent: 'c', task: 't3' },
        { agent: 'd', task: 't4' },
      ],
      { cwd: '/tmp/test', concurrency: 2 }
    );

    // With stagger delay (150ms default), peak should be bounded
    expect(peakConcurrent).toBeLessThanOrEqual(2);
  });

  it('validates tasks and returns error for empty array', async () => {
    const result = await executeParallel([], { cwd: '/tmp/test' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('non-empty');
    expect(result.details.results).toHaveLength(0);
    expect(mocks.mockRunSubagent).not.toHaveBeenCalled();
  });

  it('validates tasks and returns error for missing agent field', async () => {
    const result = await executeParallel(
      [{ agent: '', task: 'do something' }] as any,
      { cwd: '/tmp/test' }
    );

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('agent');
    expect(mocks.mockRunSubagent).not.toHaveBeenCalled();
  });

  // ------------------------------------------------------------------------
  // TASK-002 (c): deterministic per-task toolId derived from parentToolCallId
  // (VAL-005). runSubagent is mocked here, so the mock emits start/complete
  // events using the toolId the executor passed in options — under interleaved
  // concurrency the start/complete pair must still share the per-index id.
  // ------------------------------------------------------------------------

  it('injects deterministic `${parentToolCallId}-parallel-${index}` toolIds that pair under interleaved concurrency', async () => {
    // Interleave start/complete across both tasks: emit BOTH starts before
    // EITHER complete, so pairing can only hold via the per-index toolId.
    mocks.mockRunSubagent.mockImplementation(
      async (agent: string, _task: string, options: any) => {
        if (options?.emit) {
          options.emit({ type: 'subagentStart', toolId: options.toolId, agentType: agent });
        }
        // Stagger completes so the two tasks' events interleave.
        await new Promise((r) => setTimeout(r, agent === 'scout' ? 30 : 10));
        if (options?.emit) {
          options.emit({ type: 'subagentComplete', toolId: options.toolId, isError: false });
        }
        return makeSuccessResult(agent, `${agent} done`);
      },
    );

    const emitFn = vi.fn();
    await executeParallel(
      [
        { agent: 'scout', task: 'task A' },
        { agent: 'researcher', task: 'task B' },
      ],
      { cwd: '/tmp/test', emit: emitFn, parentToolCallId: 'TC2', concurrency: 2 },
    );

    const startCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'subagentStart',
    );
    const completeCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'subagentComplete',
    );

    expect(startCalls).toHaveLength(2);
    expect(completeCalls).toHaveLength(2);

    // Per-index deterministic ids (index 0 = scout, index 1 = researcher).
    const startIds = startCalls.map((c: any[]) => c[0].toolId).sort();
    expect(startIds).toEqual(['TC2-parallel-0', 'TC2-parallel-1']);

    // Each complete pairs with a start sharing the exact same id, even though
    // both starts fired before either complete.
    for (const id of ['TC2-parallel-0', 'TC2-parallel-1']) {
      const start = startCalls.find((c: any[]) => c[0].toolId === id);
      const complete = completeCalls.find((c: any[]) => c[0].toolId === id);
      expect(start).toBeDefined();
      expect(complete).toBeDefined();
    }

    // The executor threaded the per-index id into runSubagent options.toolId.
    const passedToolIds = mocks.mockRunSubagent.mock.calls
      .map((c: any[]) => c[2].toolId)
      .sort();
    expect(passedToolIds).toEqual(['TC2-parallel-0', 'TC2-parallel-1']);
  });

  it('omits toolId (runner randomUUID fallback) when parentToolCallId is absent', async () => {
    mocks.mockRunSubagent.mockResolvedValue(makeSuccessResult('a', 'done'));

    await executeParallel(
      [{ agent: 'a', task: 't' }],
      { cwd: '/tmp/test' },
    );

    // No parentToolCallId → executor must NOT pass a toolId, leaving the
    // runner's `options.toolId || randomUUID()` fallback intact.
    expect(mocks.mockRunSubagent.mock.calls[0][2].toolId).toBeUndefined();
  });
});

// ==========================================================================
// aggregateParallelOutputs
// ==========================================================================

describe('aggregateParallelOutputs', () => {
  it('formats results with headers and status annotations', () => {
    const results = [
      makeSuccessResult('scout', 'Found 3 files'),
      makeFailureResult('worker', 'Timeout'),
    ];

    const output = aggregateParallelOutputs(results as any);

    expect(output).toContain('=== Task 1: scout ===');
    expect(output).toContain('Found 3 files');
    expect(output).toContain('=== Task 2: worker ===');
    expect(output).toContain('FAILED');
    expect(output).toContain('Timeout');
  });
});
