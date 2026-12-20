/**
 * IMPL-004 — sessionMode + effort wiring tests
 *
 * Verifies that `payload.sessionMode` and `payload.effort` propagate from the
 * cron job payload through `executeIsolated()` into the underlying engine call:
 *
 *   - Pi path (executePiIsolated): `effort` and `isContinue` reach piAgentQuery
 *   - sessionMode='persistent'  → isContinue: true
 *   - sessionMode='isolated'    → isContinue: false (default)
 *   - sessionMode omitted       → isContinue: false (default)
 *   - sessionMode='persistent'  → conversationId stable across two runs
 *                                 (cron_${jobId}; the persistence is provided
 *                                 by Pi's session manager keyed on conversationId)
 *   - effort omitted            → 'low' (cron default)
 *   - effort='high'             → 'high' (passed through verbatim)
 *
 * Mocks follow the pattern from executor-routing.spec.ts so the dispatcher
 * runs against thin stubs (no real sandbox / Pi SDK).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const { mockSpawn, mockPiAgentQuery, mockRunPiSession } = vi.hoisted(() => ({
  mockRunPiSession: vi.fn(),
  mockSpawn: vi.fn(),
  mockPiAgentQuery: vi.fn(),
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

vi.mock('../../../src-tauri/sidecar/observability/langfuse-helpers.mjs', () => ({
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
}));
vi.mock('../../../src-tauri/sidecar/observability/index.mjs', () => ({
  isLangfuseEnabled: vi.fn().mockReturnValue(false),
  startObservation: vi.fn(),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-session.mjs', () => ({
  piAgentQuery: mockPiAgentQuery,
}));
// Spec 6 (B3): cron dispatches through the PiSessionHost; sessionMode
// continuity rides ctx.isContinue and effort rides ctx.options.effort.
vi.mock('../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: mockRunPiSession,
}));
vi.mock('../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: vi.fn((input: any) => ({
    __minted: true,
    policyIdentity: 'bg-policy-1',
    executionCwd: input?.containmentRoot,
    userAvailable: false,
    accessMode: 'sandboxed',
  })),
  buildBackgroundCanUseTool: vi.fn(() => vi.fn(async () => ({ behavior: 'deny' }))),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs', () => ({
  createSandboxedPiTools: vi.fn().mockResolvedValue({
    tools: [],
    sandboxActive: false,
    policy: {},
  }),
  isSandboxAvailable: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  buildPiCustomTools: vi.fn().mockResolvedValue({
    tools: [],
    toolsRef: { current: [] },
    sessionRef: { current: null },
  }),
  extractMcpToolDefs: vi.fn().mockReturnValue([]),
}));

vi.mock('../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: vi.fn().mockReturnValue('mock personality'),
  loadToolsDoc: vi.fn().mockReturnValue('mock tools'),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-system-prompt.mjs', () => ({
  buildOrionSystemPrompt: vi.fn().mockReturnValue('mock orion system prompt'),
}));

// usage-reporter is imported eagerly by executor.mjs; stub the call so we
// don't try to hit the network when piAgentQuery returns usage+cost.
vi.mock('../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  reportPiUsage: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// SUT — imported AFTER hoisted mocks
// ---------------------------------------------------------------------------

import { executeIsolated } from '../../../src-tauri/sidecar/cron/executor.mjs';

beforeEach(() => {
  mockRunPiSession.mockResolvedValue({
    engine: 'pi-agent',
    provider: 'google',
    modelId: 'gemini-2.5-flash',
    responseText: 'pi reply text',
    usage: { inputTokens: 100, outputTokens: 50 },
    cost: { totalUsd: 0.001 },
  });
  mockPiAgentQuery.mockResolvedValue({
    engine: 'pi-agent',
    provider: 'google',
    modelId: 'gemini-2.5-flash',
    text: 'pi reply text',
    thinking: '',
    cancelled: false,
    piStopReason: 'stop',
    usage: { inputTokens: 100, outputTokens: 50 },
    cost: { totalUsd: 0.001 },
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

function makeJob(payloadOverrides: Record<string, unknown> = {}) {
  return {
    id: 'job_session_mode_test',
    payload: JSON.stringify({
      message: 'hi',
      model: 'google/gemini-2.5-flash',
      ...payloadOverrides,
    }),
    permission_mode: 'sandbox',
    timeout_seconds: 10,
  };
}

function makeDeps() {
  return {
    log: vi.fn(),
    projectDir: '/mock/project',
    orionDir: '/mock/project',
    skillsPaths: [],
    buildSystemPrompt: vi.fn().mockResolvedValue('claude system prompt'),
  };
}

// ===========================================================================
// sessionMode → isContinue mapping (Pi path)
// ===========================================================================

describe('IMPL-004: sessionMode → Pi isContinue', () => {
  it("sessionMode omitted → isContinue: false (isolated default)", async () => {
    await executeIsolated(makeJob(), makeDeps());

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.isContinue).toBe(false);
  });

  it("sessionMode: 'isolated' → isContinue: false", async () => {
    await executeIsolated(makeJob({ sessionMode: 'isolated' }), makeDeps());

    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.isContinue).toBe(false);
  });

  it("sessionMode: 'persistent' → isContinue: true", async () => {
    await executeIsolated(makeJob({ sessionMode: 'persistent' }), makeDeps());

    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.isContinue).toBe(true);
  });

  it("sessionMode: 'project' → isContinue: false (project mode keeps fresh session)", async () => {
    await executeIsolated(makeJob({ sessionMode: 'project' }), makeDeps());

    // 'project' is not 'persistent' so isContinue stays false. The mode's
    // distinction is cwd / CLAUDE.md loading, not session continuity.
    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.isContinue).toBe(false);
  });
});

// ===========================================================================
// sessionMode='persistent' → conversationId stable across runs
// ===========================================================================

describe('IMPL-004: persistent sessionMode keeps conversationId across runs', () => {
  it('two consecutive runs of the same job share conversationId', async () => {
    const job = makeJob({ sessionMode: 'persistent' });
    const deps = makeDeps();

    await executeIsolated(job, deps);
    await executeIsolated(job, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(2);
    const cid1 = mockRunPiSession.mock.calls[0][0].deps.ctx.options.conversationId;
    const cid2 = mockRunPiSession.mock.calls[1][0].deps.ctx.options.conversationId;
    expect(cid1).toBe(`cron_${job.id}`);
    expect(cid2).toBe(`cron_${job.id}`);
    expect(cid1).toBe(cid2);

    // Both runs request continuation
    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.isContinue).toBe(true);
    expect(mockRunPiSession.mock.calls[1][0].deps.ctx.isContinue).toBe(true);
  });
});

// ===========================================================================
// effort default + passthrough (Pi path)
// ===========================================================================

describe('IMPL-004: effort default + passthrough (Pi path)', () => {
  it("effort omitted → 'low' (cron default)", async () => {
    await executeIsolated(makeJob(), makeDeps());

    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.options.effort).toBe('low');
  });

  it("effort: 'high' → passed through verbatim", async () => {
    await executeIsolated(makeJob({ effort: 'high' }), makeDeps());

    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.options.effort).toBe('high');
  });

  it("effort: 'max' → passed through verbatim", async () => {
    await executeIsolated(makeJob({ effort: 'max' }), makeDeps());

    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.options.effort).toBe('max');
  });
});

// ===========================================================================
// Validation gate at dispatch time
// ===========================================================================

describe('IMPL-004: executeIsolated rejects invalid effort/sessionMode', () => {
  it('invalid effort throws before piAgentQuery is called', async () => {
    const job = makeJob({ effort: 'extreme' });

    await expect(executeIsolated(job, makeDeps())).rejects.toThrow(
      /Invalid effort "extreme"/,
    );
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
  });

  it('invalid sessionMode throws before piAgentQuery is called', async () => {
    const job = makeJob({ sessionMode: 'shared' });

    await expect(executeIsolated(job, makeDeps())).rejects.toThrow(
      /Invalid sessionMode "shared"/,
    );
    expect(mockPiAgentQuery).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Bare Claude labels preserve effort through the Pi lifecycle
// ===========================================================================

describe('Spec 9: bare Claude label effort propagation', () => {
  function makeClaudeJob(payloadOverrides: Record<string, unknown> = {}) {
    return {
      id: 'job_claude_effort',
      payload: JSON.stringify({
        message: 'hi',
        model: 'claude-sonnet-4-6',
        ...payloadOverrides,
      }),
      permission_mode: 'sandbox',
      timeout_seconds: 10,
    };
  }

  it("effort omitted → Pi ctx effort = 'low'", async () => {
    await executeIsolated(makeClaudeJob(), makeDeps());

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.options.effort).toBe('low');
    expect(mockSpawn).not.toHaveBeenCalled();
  });

  it("effort: 'high' → Pi ctx effort = 'high'", async () => {
    await executeIsolated(makeClaudeJob({ effort: 'high' }), makeDeps());

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockRunPiSession.mock.calls[0][0].deps.ctx.options.effort).toBe('high');
    expect(mockSpawn).not.toHaveBeenCalled();
  });
});
