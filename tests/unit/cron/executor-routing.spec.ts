/**
 * IMPL-001 — executor.executeIsolated() engine-routing tests
 *
 * Verifies that:
 *   T1. Every model label is routed to executePiIsolated → runPiSession
 *       (in-process, no spawn), including bare Claude labels and defaults.
 *   T3. Pi path populates the sole childRef.abortController cancellation seam.
 *   T4. Pi return shape is mapped to the cron contract:
 *       { sessionId, costUsd, inputTokens, outputTokens, responseText, engine,
 *         provider, modelId }.
 *   T5. Recipe-mode uses the same single Pi lifecycle as generic cron work.
 *   T6. Cancel-before-start: childRef.aborted=true at entry causes Pi path to
 *       throw 'Job cancelled by user' before piAgentQuery is invoked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const {
  mockSpawn,
  mockPiAgentQuery,
  mockLifecyclePiAgentQuery,
  mockRunPiSession,
  mockMintBackgroundPolicy,
  mockBuildBackgroundCanUseTool,
  mockCreateSandboxedPiTools,
  mockBuildPiCustomTools,
  mockBuildCronPiToolset,
  mockBuildCronSystemPrompt,
  mockIsLangfuseEnabled,
  mockStartObservation,
} =
  vi.hoisted(() => ({
    mockSpawn: vi.fn(),
    mockPiAgentQuery: vi.fn(),
    mockLifecyclePiAgentQuery: vi.fn(),
    mockRunPiSession: vi.fn(),
    mockMintBackgroundPolicy: vi.fn(),
    mockBuildBackgroundCanUseTool: vi.fn(),
    mockCreateSandboxedPiTools: vi.fn(),
    mockBuildPiCustomTools: vi.fn(),
    mockBuildCronPiToolset: vi.fn(),
    mockBuildCronSystemPrompt: vi.fn(),
    mockIsLangfuseEnabled: vi.fn(),
    mockStartObservation: vi.fn(),
  }));

vi.mock('child_process', () => ({
  spawn: mockSpawn,
  default: { spawn: mockSpawn },
}));

vi.mock('fs', () => ({
  existsSync: vi.fn().mockReturnValue(false),
  readFileSync: vi.fn().mockReturnValue(''),
  readdirSync: vi.fn().mockReturnValue([]),
  default: {
    existsSync: vi.fn().mockReturnValue(false),
    readFileSync: vi.fn().mockReturnValue(''),
    readdirSync: vi.fn().mockReturnValue([]),
  },
}));

vi.mock('os', () => ({
  homedir: vi.fn().mockReturnValue('/mock/home'),
  tmpdir: vi.fn().mockReturnValue('/mock/tmp'),
  default: {
    homedir: vi.fn().mockReturnValue('/mock/home'),
    tmpdir: vi.fn().mockReturnValue('/mock/tmp'),
  },
}));

vi.mock(
  '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs',
  () => ({
    getDefaultSystemPrompt: vi.fn().mockReturnValue({
      type: 'preset',
      preset: 'claude_code',
      append: '',
    }),
    default: {
      getDefaultSystemPrompt: vi.fn().mockReturnValue({
        type: 'preset',
        preset: 'claude_code',
        append: '',
      }),
    },
  })
);

// Lazy mock for pi-session.mjs — only loaded when executePiIsolated runs.
vi.mock('../../../src-tauri/sidecar/engine/pi-session.mjs', () => ({
  piAgentQuery: mockPiAgentQuery,
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs', () => ({
  runPiAgentQuery: mockLifecyclePiAgentQuery,
}));
// Spec 6 (B3): cron enters the PiSessionHost — the executor's dispatch
// target is runPiSession; authority comes from the background-policy mint.
vi.mock('../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: mockRunPiSession,
}));
vi.mock('../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: mockMintBackgroundPolicy,
  buildBackgroundCanUseTool: mockBuildBackgroundCanUseTool,
}));

// buildCronPiToolset internally pulls pi-sandbox + mcp-bridge + Pi SDK; stub the
// dependencies so we can test the routing dispatcher without wiring real sandbox.
vi.mock('../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs', () => ({
  createSandboxedPiTools: mockCreateSandboxedPiTools,
  isSandboxAvailable: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  buildPiCustomTools: mockBuildPiCustomTools,
  extractMcpToolDefs: vi.fn().mockReturnValue([]),
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-tools.mjs', () => ({
  populateChildToolset: vi.fn((toolsRef, tools) => {
    const filtered = (tools || []).filter(
      (tool) => !['ask_user_question', 'TodoWrite', 'spawn_subagent', 'switch_model'].includes(tool.name),
    );
    if (toolsRef) toolsRef.current = filtered;
    return filtered;
  }),
}));
vi.mock('../../../src-tauri/sidecar/observability/index.mjs', () => ({
  isLangfuseEnabled: mockIsLangfuseEnabled,
  startObservation: mockStartObservation,
}));

// buildCronSystemPrompt loads prompts/loader.mjs + engine/pi-system-prompt.mjs.
// Stub both so we don't need real prompts on disk in test env.
vi.mock('../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: vi.fn().mockReturnValue('mock personality'),
  loadToolsDoc: vi.fn().mockReturnValue('mock tools'),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-system-prompt.mjs', () => ({
  buildOrionSystemPrompt: vi.fn().mockReturnValue('mock orion system prompt'),
}));

// ---------------------------------------------------------------------------
// SUT
// ---------------------------------------------------------------------------

// Import AFTER hoisted mocks. The dependency mocks above intercept the heavy
// initialization (sandbox, mcp bridge, Pi SDK), so the dispatcher logic runs
// against thin stubs instead of real wiring.
import { executeIsolated } from '../../../src-tauri/sidecar/cron/executor.mjs';

// Suppress unused-symbol lint for hoisted mock vars not directly referenced.
void mockBuildCronPiToolset;
void mockBuildCronSystemPrompt;

beforeEach(() => {
  const queryResult = {
    engine: 'pi-agent',
    provider: 'google',
    modelId: 'gemini-2.5-flash',
    responseText: 'pi reply text',
    text: 'pi reply text',
    thinking: '',
    cancelled: false,
    piStopReason: 'stop',
    usage: { inputTokens: 123, outputTokens: 45 },
    cost: { totalUsd: 0.0042 },
  };
  mockPiAgentQuery.mockResolvedValue(queryResult);
  mockLifecyclePiAgentQuery.mockResolvedValue(queryResult);
  mockRunPiSession.mockResolvedValue(queryResult);
  mockMintBackgroundPolicy.mockImplementation((input: any) => ({
    __minted: true,
    policyIdentity: 'bg-policy-1',
    executionCwd: input?.containmentRoot,
    containmentRoot: input?.containmentRoot,
    projectPath: input?.projectPath ?? input?.containmentRoot,
    accessMode: 'sandboxed',
    userAvailable: false,
    activeRules: input?.activeRules ?? [],
  }));
  mockBuildBackgroundCanUseTool.mockReturnValue(
    vi.fn(async () => ({ behavior: 'deny', message: 'no user' })),
  );
  mockCreateSandboxedPiTools.mockResolvedValue({
    tools: [{
      name: 'read',
      description: 'sandbox read',
      parameters: { type: 'object', properties: {} },
      execute: vi.fn(),
    }],
    sandboxActive: true,
    policy: { enabled: true },
  });
  mockBuildPiCustomTools.mockResolvedValue({
    tools: [{
      name: 'spawn_subagent',
      description: 'custom tool',
      parameters: { type: 'object', properties: {} },
      execute: vi.fn(),
    }],
    toolsRef: { current: [] },
    sessionRef: { current: null },
  });
  mockIsLangfuseEnabled.mockReturnValue(true);
  mockStartObservation.mockReturnValue({ end: vi.fn() });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job_test_routing',
    payload: JSON.stringify({ message: 'hello' }),
    permission_mode: 'sandbox',
    timeout_seconds: 10,
    ...overrides,
  };
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  return {
    log: vi.fn(),
    projectDir: '/mock/project',
    orionDir: '/mock/project',
    skillsPaths: [],
    buildSystemPrompt: vi.fn().mockResolvedValue('claude system prompt'),
    ...overrides,
  };
}

// ===========================================================================
// T1. Pi model string → executePiIsolated (in-process)
// ===========================================================================

describe('IMPL-001: routing — Pi model strings', () => {
  it('routes google/gemini-2.5-flash to piAgentQuery (no spawn)', async () => {
    const job = makeJob({
      payload: JSON.stringify({
        message: 'hi',
        model: 'google/gemini-2.5-flash',
      }),
    });
    const deps = makeDeps();

    const result = await executeIsolated(job, deps);

    // Spec 6 (B3): cron dispatches through the PiSessionHost.
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
    expect(mockSpawn).not.toHaveBeenCalled();

    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.entrypoint).toBe('cron');
    expect(input.sessionType).toBe('cron');
    expect(input.userAvailable).toBe(false);
    expect(input.route).toMatchObject({
      engine: 'pi',
      provider: 'google',
      modelId: 'gemini-2.5-flash',
    });
    const ctx = input.deps.ctx;
    expect(ctx.options.conversationId).toBe(`cron_${job.id}`);
    expect(ctx.id).toBe(`cron_${job.id}`);
    expect(ctx.usageReportPrefix).toBe('cron-pi');
    // M14 — the minted policy + typed no-user closure replace canUseTool:null.
    expect(mockMintBackgroundPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ entrypoint: 'cron', sessionType: 'cron' }),
    );
    expect(typeof input.deps.perms.boundCanUseTool).toBe('function');
    expect(typeof input.deps.piEmit).toBe('function');
    expect(ctx.options.capabilities).toEqual({});

    // Result mapped to cron contract
    expect(result).toMatchObject({
      sessionId: null,
      costUsd: 0.0042,
      inputTokens: 123,
      outputTokens: 45,
      responseText: 'pi reply text',
      engine: 'pi',
      provider: 'google',
      modelId: 'gemini-2.5-flash',
    });
  });

  it('keeps duplicate sandbox base tools out of the pre-created task-run lifecycle branch', async () => {
    const job = makeJob({
      payload: JSON.stringify({
        message: 'hi',
        model: 'google/gemini-2.5-flash',
        taskRunId: 'task_run_existing',
      }),
    });

    await executeIsolated(job, makeDeps({
      sandboxPolicy: { filesystem: { denyWrite: true } },
    }));

    // Spec 6 (B3): both legacy branches (direct + taskRunId lifecycle hook)
    // collapse into ONE runPiSession call.
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
    expect(mockLifecyclePiAgentQuery).not.toHaveBeenCalled();
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.deps.ctx.options.preCreatedTaskRunId).toBe('task_run_existing');
    expect(input.deps.ctx.options.capabilities).toEqual({
      pi_sandbox: { filesystem: { denyWrite: true } },
    });
  });

  it('threads per-job Langfuse trace metadata into the Pi host ctx', async () => {
    const job = makeJob({
      name: 'Nightly Sync',
      execution_mode: 'agent',
      payload: JSON.stringify({
        message: 'hi',
        model: 'google/gemini-2.5-flash',
      }),
    });

    await executeIsolated(job, makeDeps());

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.deps.ctx).toMatchObject({
      langfuseEnabled: true,
      startObs: mockStartObservation,
      cronTraceMetadata: {
        jobId: job.id,
        jobName: 'Nightly Sync',
        executionMode: 'agent',
      },
    });
  });

  it("routes 'pi:openai/gpt-4o' prefix correctly", async () => {
    const job = makeJob({
      payload: JSON.stringify({ message: 'hi', model: 'pi:openai/gpt-4o' }),
    });
    const deps = makeDeps();

    await executeIsolated(job, deps);

    expect(mockRunPiSession).toHaveBeenCalled();
    expect(mockSpawn).not.toHaveBeenCalled();
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.route).toMatchObject({
      engine: 'pi',
      provider: 'openai',
      modelId: 'gpt-4o',
    });
  });
});

// ===========================================================================
// T2. Bare Claude labels and defaults → the same single Pi lifecycle
// ===========================================================================

describe('Spec 9: routing — Claude labels enter Pi exactly once', () => {
  it('routes claude-sonnet-4-6 through one Pi host call without spawning', async () => {
    const job = makeJob({
      payload: JSON.stringify({ message: 'hi', model: 'claude-sonnet-4-6' }),
    });
    const result = await executeIsolated(job, makeDeps());

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.route).toMatchObject({
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: 'claude-sonnet-4-6',
    });
    expect(result.engine).toBe('pi');
  });

  it('routes payload without model (DEFAULT_MODEL) through one Pi host call', async () => {
    const job = makeJob({ payload: JSON.stringify({ message: 'no model' }) });
    await executeIsolated(job, makeDeps());

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// T3. childRef shape — Pi sets the sole AbortController handle
// ===========================================================================

describe('IMPL-001: T3 — childRef cancellation handle', () => {
  it('Pi path populates childRef.abortController without a process slot', async () => {
    const job = makeJob({
      payload: JSON.stringify({ message: 'hi', model: 'google/gemini-2.5-flash' }),
    });
    const childRef: {
      abortController: AbortController | null;
      aborted: boolean;
    } = { abortController: null, aborted: false };
    const deps = makeDeps({ childRef });

    await executeIsolated(job, deps);

    expect(childRef.abortController).toBeInstanceOf(AbortController);
    expect(childRef).not.toHaveProperty('process');

    // The same controller's signal is what the host receives (B1 seam).
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.abortSignal).toBe(childRef.abortController!.signal);
  });

  it('bare Claude labels use the Pi AbortController and never set a process', async () => {
    const job = makeJob({
      payload: JSON.stringify({ message: 'hi', model: 'claude-sonnet-4-6' }),
    });
    const childRef: {
      abortController: AbortController | null;
      aborted: boolean;
    } = { abortController: null, aborted: false };
    await executeIsolated(job, makeDeps({ childRef }));

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(childRef).not.toHaveProperty('process');
    expect(childRef.abortController).toBeInstanceOf(AbortController);
  });
});

// ===========================================================================
// T4. Pi return shape mapping (T6 from plan)
// ===========================================================================

describe('IMPL-001: T6 — Pi return shape mapped to cron contract', () => {
  it('maps result.text → responseText (heartbeat dependency)', async () => {
    mockRunPiSession.mockResolvedValue({
      engine: 'pi-agent',
      provider: 'google',
      modelId: 'gemini-2.5-flash',
      text: 'HEARTBEAT_OK',
      thinking: '',
      cancelled: false,
      piStopReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
      cost: { totalUsd: 0.0001 },
    });

    const job = makeJob({
      payload: JSON.stringify({ message: 'hi', model: 'google/gemini-2.5-flash' }),
    });
    const result = await executeIsolated(job, makeDeps());

    expect(result.responseText).toBe('HEARTBEAT_OK');
  });

  it('handles missing usage/cost (Pi error path) without crashing', async () => {
    mockRunPiSession.mockResolvedValue({
      engine: 'pi-agent',
      provider: 'google',
      modelId: 'gemini-2.5-flash',
      text: '',
      thinking: '',
      cancelled: false,
      usage: null,
      cost: null,
    });

    const job = makeJob({
      payload: JSON.stringify({ message: 'hi', model: 'google/gemini-2.5-flash' }),
    });
    const result = await executeIsolated(job, makeDeps());

    expect(result).toMatchObject({
      sessionId: null,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      responseText: '',
      engine: 'pi',
    });
  });
});

// ===========================================================================
// T5. Recipe-mode uses the single Pi lifecycle
// ===========================================================================

describe('Spec 9: recipe-mode Pi routing', () => {
  it('preserves recipe prompt, system prompt, tools, and lifecycle inputs in one Pi host call', async () => {
    const workflow = `1. Read the daily brief with Read.\n2. Publish the exact summary with mcp__services__send.`;
    const expectedPrompt = `Execute the following automation workflow. Follow each step exactly as described.

<automation-workflow>
${workflow}
</automation-workflow>

IMPORTANT: Follow the steps in order. Use the exact tools and parameters specified. Do not improvise or add extra steps. If a step fails, follow the error handling instructions in the workflow.`;
    const job = makeJob({
      execution_mode: 'recipe',
      payload: JSON.stringify({
        message: 'Run the daily publishing recipe',
        workflow,
        model: 'claude-haiku-4-5-20251001',
        executionMode: 'recipe',
        effort: 'high',
        needsComposio: true,
      }),
    });
    const buildSystemPrompt = vi.fn().mockResolvedValue('exact recipe system prompt');

    await executeIsolated(job, makeDeps({ buildSystemPrompt }));

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input).toMatchObject({
      entrypoint: 'cron',
      command: { prompt: expectedPrompt },
      route: {
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-haiku-4-5-20251001',
      },
      sessionType: 'cron',
      userAvailable: false,
      toolProfile: 'standard',
      packageProfile: 'standard',
      hookProfile: 'standard',
    });
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);
    expect(input.deps.ctx).toMatchObject({
      command: { prompt: expectedPrompt },
      options: {
        conversationId: `cron_${job.id}`,
        sessionType: 'cron',
        effort: 'high',
        capabilities: {},
      },
      systemPromptOverride: 'exact recipe system prompt',
      needsComposio: true,
      usageReportPrefix: 'cron-pi',
      isContinue: false,
      mcpConfig: null,
      installedPlugins: [],
      pluginToolDefs: [],
    });
    expect(input.deps.perms.runPolicyContext).toBe(input.runPolicyContext);
    expect(buildSystemPrompt).toHaveBeenCalledOnce();
    expect(buildSystemPrompt).toHaveBeenCalledWith(job);
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// T6. Cancel-before-start
// ===========================================================================

describe('IMPL-001: cancel-before-start (Pi path)', () => {
  it('throws "Job cancelled by user" if childRef.aborted is true at entry', async () => {
    const job = makeJob({
      payload: JSON.stringify({ message: 'hi', model: 'google/gemini-2.5-flash' }),
    });
    const childRef: {
      abortController: AbortController | null;
      aborted: boolean;
    } = { abortController: null, aborted: true };
    const deps = makeDeps({ childRef });

    await expect(executeIsolated(job, deps)).rejects.toThrow('Job cancelled by user');
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
    // The controller is still wired so cron-service.delete() works correctly
    expect(childRef.abortController).toBeInstanceOf(AbortController);
    expect(childRef.abortController!.signal.aborted).toBe(true);
  });
});
