/**
 * Pi Chain Executor Tests
 *
 * Tests executeChain() sequential pipeline: template variable substitution
 * ({previous}, {task}, {chain_dir}), partial failure handling, empty chain
 * validation, and progress callbacks.
 *
 * Mocks pi-subagent-runner.mjs to return controlled SubagentResult objects
 * so tests verify orchestration logic without real LLM calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// ---------------------------------------------------------------------------
// Mock runSubagent from pi-subagent-runner.mjs
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockRunSubagent = vi.fn();
  return { mockRunSubagent };
});

// NOTE: runSubagent is mocked here, so the synthesized task-progress IPC events
// (taskStarted / taskProgress / taskNotification) are never produced in this
// spec. Per-step task-event parity (one taskStarted + one taskNotification per
// chain step, each with a distinct toolUseId) is covered end-to-end by the
// runner spec: tests/unit/sidecar/engine/pi-subagent-runner.spec.ts
// ("runSubagent - task progress events").
vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: mocks.mockRunSubagent,
}));

import {
  executeChain as executeChainRaw,
  resolveStepTask,
  resolveChainTemplates,
} from '../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs';
import {
  assertTrustedRunPolicyContext,
  createRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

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

function executeChain(steps: any[], task: string, options: Record<string, any> = {}) {
  if (options.runPolicyContext) return executeChainRaw(steps, task, options);
  return executeChainRaw(steps, task, {
    ...options,
    cwd: tempDir,
    runPolicyContext: makePolicyContext(tempDir),
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSuccessResult(agent: string, text: string, task = '') {
  return {
    agent,
    task,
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

function makeFailureResult(agent: string, error: string, task = '') {
  return {
    agent,
    task,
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

let tempDir = '';
let prevAppDataDir: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  prevAppDataDir = process.env.ORION_APP_DATA_DIR;
  tempDir = mkdtempSync(join(tmpdir(), 'orion-pi-chain-executor-test-'));
  process.env.ORION_APP_DATA_DIR = tempDir;
});

afterEach(() => {
  if (prevAppDataDir === undefined) {
    delete process.env.ORION_APP_DATA_DIR;
  } else {
    process.env.ORION_APP_DATA_DIR = prevAppDataDir;
  }
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = '';
  }
});

// ==========================================================================
// resolveStepTask (exported utility)
// ==========================================================================

describe('resolveStepTask', () => {
  it('substitutes {previous}, {task}, and {chain_dir} placeholders', () => {
    const result = resolveStepTask(
      'Review {previous} for {task} in {chain_dir}',
      'prior output',
      'original task',
      '/tmp/chain-123'
    );
    expect(result).toBe('Review prior output for original task in /tmp/chain-123');
  });
});

// ==========================================================================
// resolveChainTemplates (exported utility)
// ==========================================================================

describe('resolveChainTemplates', () => {
  it('defaults first step to {task} and subsequent to {previous}', () => {
    const templates = resolveChainTemplates([
      { agent: 'a' },
      { agent: 'b' },
      { agent: 'c' },
    ]);
    expect(templates).toEqual(['{task}', '{previous}', '{previous}']);
  });

  it('preserves explicit task templates', () => {
    const templates = resolveChainTemplates([
      { agent: 'a', task: 'custom: {task}' },
      { agent: 'b' },
    ]);
    expect(templates).toEqual(['custom: {task}', '{previous}']);
  });
});

// ==========================================================================
// executeChain
// ==========================================================================

describe('executeChain', () => {
  it('derives an exact non-widening child context for every step', async () => {
    const childDir = mkdtempSync(join(tempDir, 'child-'));
    const activeRules: unknown[] = [];
    const parent = createRunPolicyContext({
      schemaVersion: 2,
      processGeneration: 42,
      accessMode: 'sandboxed',
      workspaceRoot: tempDir,
      containmentRoot: tempDir,
      projectPath: tempDir,
      ruleRevision: 1,
      ruleGeneration: createHash('sha256').update(JSON.stringify(activeRules)).update('\n').update('[]').digest('hex'),
      securityRevision: 2,
      activeRules,
      pathGrants: [],
      userAvailable: true,
    });
    mocks.mockRunSubagent.mockResolvedValue(makeSuccessResult('worker', 'done'));

    await executeChain([{ agent: 'worker', task: '{task}', cwd: childDir }], 'inspect', {
      cwd: tempDir,
      runPolicyContext: parent,
    } as any);

    const options = mocks.mockRunSubagent.mock.calls[0][2];
    expect(options.cwd).toBe(realpathSync(childDir));
    expect(assertTrustedRunPolicyContext(options.runPolicyContext).executionCwd).toBe(realpathSync(childDir));
    expect(options.runPolicyContext).not.toBe(parent);
    expect(options.runPolicyContext.activeRules).toBe(parent.activeRules);
  });

  it('rejects a step cwd outside the parent context before dispatch', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'orion-pi-chain-outside-'));
    const activeRules: unknown[] = [];
    const parent = createRunPolicyContext({
      schemaVersion: 2,
      processGeneration: 42,
      accessMode: 'sandboxed',
      workspaceRoot: tempDir,
      containmentRoot: tempDir,
      projectPath: tempDir,
      ruleRevision: 1,
      ruleGeneration: createHash('sha256').update(JSON.stringify(activeRules)).update('\n').update('[]').digest('hex'),
      securityRevision: 2,
      activeRules,
      pathGrants: [],
      userAvailable: true,
    });
    try {
      await expect(executeChain([{ agent: 'worker', cwd: outside }], 'inspect', {
        cwd: tempDir,
        runPolicyContext: parent,
      } as any)).rejects.toThrow(/cannot widen/i);
      expect(mocks.mockRunSubagent).not.toHaveBeenCalled();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('forwards the complete bounded child-security contract to every step', async () => {
    mocks.mockRunSubagent.mockResolvedValue(makeSuccessResult('worker', 'done'));
    const canUseTool = vi.fn();
    const customTools = [{ name: 'mcp__orion__query_para' }];
    const capabilities = { pi_sandbox: { enabled: true } };

    await executeChain(
      [{ agent: 'worker', task: '{task}' }],
      'inspect',
      {
        cwd: tempDir,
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
      expect.any(String),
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
  it('runs a 2-step chain passing {previous} from step 1 to step 2', async () => {
    mocks.mockRunSubagent
      .mockResolvedValueOnce(makeSuccessResult('planner', 'Step 1 plan output'))
      .mockResolvedValueOnce(makeSuccessResult('worker', 'Step 2 result'));

    const result = await executeChain(
      [
        { agent: 'planner', task: 'Plan: {task}' },
        { agent: 'worker', task: 'Execute based on: {previous}' },
      ],
      'Build a feature',
      { cwd: '/tmp/test' }
    );

    expect(result.isError).toBeUndefined(); // no error
    expect(result.details.mode).toBe('chain');
    expect(result.details.results).toHaveLength(2);
    expect(result.details.chainAgents).toEqual(['planner', 'worker']);
    expect(result.details.totalSteps).toBe(2);

    // Verify step 1 received the original task
    const step1Call = mocks.mockRunSubagent.mock.calls[0];
    expect(step1Call[1]).toContain('Plan: Build a feature');

    // Verify step 2 received step 1's output as {previous}
    const step2Call = mocks.mockRunSubagent.mock.calls[1];
    expect(step2Call[1]).toContain('Execute based on: Step 1 plan output');
  });

  it('stops on step 2 failure and returns partial results with isError', async () => {
    mocks.mockRunSubagent
      .mockResolvedValueOnce(makeSuccessResult('planner', 'Plan done'))
      .mockResolvedValueOnce(makeFailureResult('worker', 'Model crashed'));

    const result = await executeChain(
      [
        { agent: 'planner' },
        { agent: 'worker' },
        { agent: 'reviewer' }, // should never run
      ],
      'Build it',
      { cwd: '/tmp/test' }
    );

    expect(result.isError).toBe(true);
    expect(result.details.results).toHaveLength(2);
    expect(result.details.totalSteps).toBe(3);
    expect(result.content[0].text).toContain('stopped after 2/3 steps');
    // Step 3 (reviewer) should NOT have been called
    expect(mocks.mockRunSubagent).toHaveBeenCalledTimes(2);
  });

  it('substitutes {chain_dir} in task templates', async () => {
    mocks.mockRunSubagent.mockResolvedValueOnce(makeSuccessResult('writer', 'wrote file'));

    const result = await executeChain(
      [{ agent: 'writer', task: 'Write output to {chain_dir}/result.txt' }],
      'Generate report',
      { cwd: '/tmp/test' }
    );

    expect(result.isError).toBeUndefined();
    // Verify {chain_dir} was replaced with an actual path
    const callArgs = mocks.mockRunSubagent.mock.calls[0];
    const taskSent = callArgs[1] as string;
    expect(taskSent).not.toContain('{chain_dir}');
    // The chain dir should be a real path (contains either tmp or app data)
    expect(taskSent).toMatch(/Write output to .*\/result\.txt/);
  });

  it('returns error for empty chain', async () => {
    const result = await executeChain([], 'do nothing');

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('no steps');
    expect(result.details.results).toHaveLength(0);
    expect(result.details.totalSteps).toBe(0);
    expect(mocks.mockRunSubagent).not.toHaveBeenCalled();
  });

  it('calls onUpdate progress callback after each step', async () => {
    mocks.mockRunSubagent
      .mockResolvedValueOnce(makeSuccessResult('a', 'Step A done'))
      .mockResolvedValueOnce(makeSuccessResult('b', 'Step B done'));

    const onUpdate = vi.fn();
    await executeChain(
      [{ agent: 'a' }, { agent: 'b' }],
      'multi-step',
      { cwd: '/tmp/test', onUpdate }
    );

    expect(onUpdate).toHaveBeenCalledTimes(2);
    // First callback after step 1
    expect(onUpdate.mock.calls[0][0].details.currentStepIndex).toBe(0);
    // Second callback after step 2
    expect(onUpdate.mock.calls[1][0].details.currentStepIndex).toBe(1);
  });

  // ------------------------------------------------------------------------
  // TASK-002 (c): deterministic per-step toolId derived from parentToolCallId
  // (VAL-005). runSubagent is mocked here, so the mock emits start/complete
  // events using the toolId the executor passed in options — verifying the
  // executor derives `${parentToolCallId}-chain-${i}` and that the pair
  // shares it.
  // ------------------------------------------------------------------------

  it('injects deterministic `${parentToolCallId}-chain-${i}` toolIds that pair start/complete', async () => {
    // Mock implementation mirrors the real runner's emit behavior: it emits a
    // subagentStart + subagentComplete carrying the received options.toolId.
    mocks.mockRunSubagent.mockImplementation(
      async (agent: string, _task: string, options: any) => {
        if (options?.emit) {
          options.emit({ type: 'subagentStart', toolId: options.toolId, agentType: agent });
          options.emit({ type: 'subagentComplete', toolId: options.toolId, isError: false });
        }
        return makeSuccessResult(agent, `${agent} done`);
      },
    );

    const emitFn = vi.fn();
    await executeChain(
      [
        { agent: 'planner', task: 'Plan: {task}' },
        { agent: 'worker', task: 'Execute: {previous}' },
      ],
      'Build a feature',
      { cwd: '/tmp/test', emit: emitFn, parentToolCallId: 'TC1' },
    );

    const startCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'subagentStart',
    );
    const completeCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'subagentComplete',
    );

    expect(startCalls).toHaveLength(2);
    expect(completeCalls).toHaveLength(2);

    // Step toolIds are exactly TC1-chain-0 / TC1-chain-1 (deterministic).
    expect(startCalls[0][0].toolId).toBe('TC1-chain-0');
    expect(startCalls[1][0].toolId).toBe('TC1-chain-1');

    // start.toolId === complete.toolId per step (pairing holds).
    expect(completeCalls[0][0].toolId).toBe(startCalls[0][0].toolId);
    expect(completeCalls[1][0].toolId).toBe(startCalls[1][0].toolId);

    // Same id is also threaded into runSubagent's options.toolId per step.
    expect(mocks.mockRunSubagent.mock.calls[0][2].toolId).toBe('TC1-chain-0');
    expect(mocks.mockRunSubagent.mock.calls[1][2].toolId).toBe('TC1-chain-1');
  });

  it('omits toolId (runner randomUUID fallback) when parentToolCallId is absent', async () => {
    mocks.mockRunSubagent.mockResolvedValue(makeSuccessResult('a', 'done'));

    await executeChain(
      [{ agent: 'a' }],
      'task',
      { cwd: '/tmp/test' },
    );

    // No parentToolCallId → executor must NOT pass a toolId, leaving the
    // runner's `options.toolId || randomUUID()` fallback intact.
    expect(mocks.mockRunSubagent.mock.calls[0][2].toolId).toBeUndefined();
  });
});
