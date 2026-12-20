/**
 * CCW Subquery Executor Tests
 *
 * Tests the executeCcwSubquery() function that spawns Pi agent sessions
 * for CCW workflow steps. Uses DI (ctx.queryFn) to inject a mock
 * piAgentQuery function.
 *
 * IMPL-4: Migrated from Claude SDK query() mocks to Pi piAgentQuery() mocks.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock dependencies that ccw-subquery.mjs imports ─────────────────────

vi.mock('../../../../src-tauri/sidecar/engine/pi-session.mjs', () => ({
  piAgentQuery: vi.fn(),
}));

// Spec 6 (B5 — M22): CCW subqueries enter the PiSessionHost as utility
// sessions with minted background authority. The legacy queryFn DI is
// retired — the host module seam is the injection point. `hostCalls`
// projects each runPiSession input onto the legacy arg shape so the
// behavioral assertions below stay anchored on the SAME contract.
const { mockRunPiSessionRaw } = vi.hoisted(() => ({
  mockRunPiSessionRaw: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: (input: any) =>
    mockRunPiSessionRaw({
      __input: input,
      prompt: input.command?.prompt,
      route: input.route,
      emit: input.deps?.piEmit,
      effort: input.deps?.ctx?.options?.effort,
      capabilities: input.deps?.ctx?.options?.capabilities,
      cwd: input.cwd,
      abortSignal: input.abortSignal,
      requestId: input.deps?.ctx?.id,
      conversationId: input.deps?.ctx?.options?.conversationId ?? null,
      systemPrompt: input.deps?.ctx?.systemPromptOverride,
      entrypoint: input.entrypoint,
      sessionType: input.sessionType,
      toolProfile: input.toolProfile,
      packageProfile: input.packageProfile,
      hookProfile: input.hookProfile,
      userAvailable: input.userAvailable,
      runPolicyContext: input.runPolicyContext,
    }),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: vi.fn((input: any) => ({
    __minted: true,
    policyIdentity: 'bg-policy-ccw',
    executionCwd: input?.containmentRoot,
    userAvailable: false,
    accessMode: 'sandboxed',
  })),
  buildBackgroundCanUseTool: vi.fn(() => vi.fn(async () => ({ behavior: 'deny' }))),
}));

vi.mock('../../../../src-tauri/sidecar/engine/model-router.mjs', () => ({
  routeModel: vi.fn((model: string) => ({
    engine: 'pi',
    provider: 'anthropic',
    modelId: model || 'claude-sonnet-4-6',
  })),
}));

vi.mock('../../../../src-tauri/sidecar/config/constants.mjs', () => ({
  DEFAULT_MODEL: 'claude-sonnet-4-6',
}));

// ── Helpers ─────────────────────────────────────────────────────────────

/** Create a mock Pi result (success) */
function piResult(text: string, cost = 0): any {
  return {
    engine: 'pi-agent',
    provider: 'anthropic',
    modelId: 'claude-sonnet-4-6',
    text,
    thinking: '',
    cancelled: false,
    usage: { inputTokens: 100, outputTokens: 50 },
    cost: { totalUsd: cost },
  };
}

/** Create a mock Pi result (error) */
function piError(errorMsg: string): any {
  return {
    engine: 'pi-agent',
    provider: 'anthropic',
    modelId: 'claude-sonnet-4-6',
    text: '',
    thinking: '',
    cancelled: false,
    error: errorMsg,
    usage: null,
    cost: null,
  };
}

/** The DI-injected mock query function */
let mockQueryFn: ReturnType<typeof vi.fn>;

function makeCtx(overrides: Record<string, any> = {}) {
  return {
    effectiveCwd: '/tmp/test-project',
    orionDir: '/tmp/orion-butler',
    appDataDir: '/tmp/app-data',
    log: vi.fn(),
    ...overrides,
  };
}

// ── Import module under test ────────────────────────────────────────────

import { executeCcwSubquery } from '../../../../src-tauri/sidecar/ccw/services/ccw-subquery.mjs';

// ── Test suite ──────────────────────────────────────────────────────────

beforeEach(() => {
  mockQueryFn = mockRunPiSessionRaw;
  mockQueryFn.mockReset();
});

describe('executeCcwSubquery', () => {
  // ── Happy path ──────────────────────────────────────────────────────

  it('returns success with collected text on happy path', async () => {
    mockQueryFn.mockResolvedValue(piResult('Task completed successfully.', 0.0042));

    const result = await executeCcwSubquery(
      'Implement the feature',
      { nodeId: 'node-1' },
      makeCtx(),
    );

    expect(result.success).toBe(true);
    expect(result.output).toBe('Task completed successfully.');
    expect(result.error).toBeNull();
    expect(result.exitCode).toBe(0);
    expect(result.costUsd).toBe(0.0042);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('passes prompt and route to Pi agent query', async () => {
    mockQueryFn.mockResolvedValue(piResult('Done'));

    await executeCcwSubquery('Do the thing', { nodeId: 'n1', model: 'claude-opus-4-6' }, makeCtx());

    expect(mockQueryFn).toHaveBeenCalledTimes(1);
    const callArgs = mockQueryFn.mock.calls[0][0];
    expect(callArgs.prompt).toBe('Do the thing');
    expect(callArgs.route).toEqual({
      engine: 'pi',
      provider: 'anthropic',
      modelId: 'claude-opus-4-6',
    });
    expect(callArgs.effort).toBe('high');
  });

  // ── No output ───────────────────────────────────────────────────────

  it('returns null output when Pi returns empty text', async () => {
    mockQueryFn.mockResolvedValue(piResult('', 0.001));

    const result = await executeCcwSubquery('Tool-only task', {}, makeCtx());

    expect(result.success).toBe(true);
    expect(result.output).toBeNull();
  });

  // ── Error result ────────────────────────────────────────────────────

  it('returns failure when Pi result has error field', async () => {
    mockQueryFn.mockResolvedValue(piError('Rate limit exceeded'));

    const result = await executeCcwSubquery('Failing task', {}, makeCtx());

    expect(result.success).toBe(false);
    expect(result.error).toBe('Rate limit exceeded');
    expect(result.exitCode).toBe(1);
  });

  // ── Thrown error ────────────────────────────────────────────────────

  it('catches thrown errors and returns failure', async () => {
    mockQueryFn.mockRejectedValue(new Error('Pi initialization failed'));

    const result = await executeCcwSubquery('Crash task', {}, makeCtx());

    expect(result.success).toBe(false);
    expect(result.output).toBeNull();
    expect(result.error).toBe('Pi initialization failed');
    expect(result.exitCode).toBe(1);
  });

  it('handles non-Error throws gracefully', async () => {
    mockQueryFn.mockRejectedValue('string error');

    const result = await executeCcwSubquery('String throw', {}, makeCtx());

    expect(result.success).toBe(false);
    expect(result.error).toBe('string error');
  });

  // ── Timeout ─────────────────────────────────────────────────────────

  it('times out and returns exitCode 124', async () => {
    // Create a query function that hangs until the abort signal fires
    mockQueryFn.mockImplementation(({ abortSignal }: { abortSignal: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        if (abortSignal) {
          abortSignal.addEventListener('abort', () => {
            reject(new Error('Aborted'));
          });
        }
      });
    });

    // Use a very short timeout (50ms) so the test runs fast
    const result = await executeCcwSubquery('Slow task', { timeoutMs: 50 }, makeCtx());

    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(124);
    expect(result.error).toContain('timed out');
  });

  // ── Pi options verification ────────────────────────────────────────

  it('uses default model when none specified', async () => {
    mockQueryFn.mockResolvedValue(piResult('Done'));

    await executeCcwSubquery('Test', {}, makeCtx());

    const callArgs = mockQueryFn.mock.calls[0][0];
    expect(callArgs.route.modelId).toBe('claude-sonnet-4-6');
  });

  it('uses projectPath as cwd when provided', async () => {
    mockQueryFn.mockResolvedValue(piResult('Done'));

    await executeCcwSubquery('Test', { projectPath: '/custom/project' }, makeCtx());

    const callArgs = mockQueryFn.mock.calls[0][0];
    expect(callArgs.cwd).toBe('/custom/project');
  });

  it('sets read-only capabilities for analysis mode', async () => {
    mockQueryFn.mockResolvedValue(piResult('Done'));

    await executeCcwSubquery('Test', { mode: 'analysis' }, makeCtx());

    const callArgs = mockQueryFn.mock.calls[0][0];
    expect(callArgs.capabilities).toEqual({ file_edit_mode: 'read_only' });
  });

  it('sets empty capabilities for write mode', async () => {
    mockQueryFn.mockResolvedValue(piResult('Done'));

    await executeCcwSubquery('Test', { mode: 'write' }, makeCtx());

    const callArgs = mockQueryFn.mock.calls[0][0];
    expect(callArgs.capabilities).toEqual({});
  });

  it('uses silent emit (no frontend events)', async () => {
    mockQueryFn.mockResolvedValue(piResult('Done'));

    await executeCcwSubquery('Test', {}, makeCtx());

    const callArgs = mockQueryFn.mock.calls[0][0];
    // emit should be a no-op function
    expect(typeof callArgs.emit).toBe('function');
    // Calling it should not throw
    callArgs.emit({ type: 'text', content: 'test' });
  });

  // ── Logging ─────────────────────────────────────────────────────────

  it('logs start and completion', async () => {
    mockQueryFn.mockResolvedValue(piResult('Done', 0.01));

    const ctx = makeCtx();
    await executeCcwSubquery('Do it', { nodeId: 'step-A' }, ctx);

    const logs = ctx.log.mock.calls.map((c: any[]) => c[0]);
    expect(logs.some((l: string) => l.includes('[ccw-subquery] Starting: step-A'))).toBe(true);
    expect(logs.some((l: string) => l.includes('[ccw-subquery] Completed: step-A'))).toBe(true);
  });

  it('logs errors on failure', async () => {
    mockQueryFn.mockRejectedValue(new Error('Boom'));

    const ctx = makeCtx();
    await executeCcwSubquery('Fail', { itemId: 'q-1' }, ctx);

    const logs = ctx.log.mock.calls.map((c: any[]) => c[0]);
    expect(logs.some((l: string) => l.includes('[ccw-subquery] Error: q-1'))).toBe(true);
  });
});

// Spec 6 fix round (SPEC6-GATE-1): ccw is unbilled STRUCTURALLY, not by
// provider-config accident — the explicit false sentinel suppresses the
// lifecycle reporter (pi-query-lifecycle skips reportPiUsage entirely).
describe('executeCcwSubquery — structurally unbilled (SPEC6-GATE-1)', () => {
  it('threads usageReportPrefix:false (lifecycle suppress sentinel) on the host ctx', async () => {
    mockRunPiSessionRaw.mockResolvedValue(piResult('done'));
    await executeCcwSubquery('x', { nodeId: 'n-billing' }, makeCtx());
    const callArgs = mockRunPiSessionRaw.mock.calls[0][0];
    expect(callArgs.__input.deps.ctx.usageReportPrefix).toBe(false);
  });
});
