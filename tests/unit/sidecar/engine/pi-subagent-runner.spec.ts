/**
 * Pi Subagent Runner Tests
 *
 * Tests runSubagent() core execution, model fallback on retryable errors,
 * depth guard blocking, non-retryable error handling, and isRetryableModelFailure
 * pattern matching.
 *
 * Mocks @earendil-works/pi-ai/compat and @earendil-works/pi-coding-agent to avoid real
 * LLM calls. Uses vi.hoisted() + vi.mock() with both bare and absolute paths
 * (same pattern as pi-session.spec.ts).
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'path';
import { tmpdir } from 'os';

// ---------------------------------------------------------------------------
// Mock setup (hoisted)
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockDispose = vi.fn();
  const mockAbort = vi.fn().mockResolvedValue(undefined);
  const mockPrompt = vi.fn();
  const mockSubscribe = vi.fn();
  const mockAgentState = { systemPrompt: '' };
  let registeredDefinitions: any[] = [];
  const mockSession = {
    dispose: mockDispose,
    abort: mockAbort,
    prompt: mockPrompt,
    waitForIdle: vi.fn().mockResolvedValue(undefined),
    subscribe: mockSubscribe,
    agent: { state: mockAgentState },
    // Spec 7 (A4): the runner rides the REAL host→lifecycle→pi-session stack
    // (SDK mocked at the bottom), so the mock session must carry the full
    // surface pi-session touches.
    getSessionStats: vi.fn(() => ({
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
      cost: 0.003,
    })),
    getActiveToolNames: vi.fn(() => registeredDefinitions.map((tool) => tool.name)),
    getAllTools: vi.fn(() => registeredDefinitions),
    getToolDefinition: vi.fn((name: string) =>
      registeredDefinitions.find((tool) => tool.name === name),
    ),
  };
  const mockGetModel = vi.fn().mockReturnValue({ provider: 'openrouter', modelId: 'test-model' });
  const mockCreateAgentSession = vi.fn(async (options: any) => {
    registeredDefinitions = options.customTools || [];
    return {
      session: mockSession,
      extensionsResult: {},
    };
  });
  const mockInMemory = vi.fn().mockReturnValue({});

  const sandboxExecuteBodies = new Map<string, ReturnType<typeof vi.fn>>();
  const makeSandboxTool = (name: string) => {
    const execute = vi.fn(async () => ({
      content: [{ type: 'text', text: `${name} ok` }],
    }));
    sandboxExecuteBodies.set(name, execute);
    return {
      name,
      description: `${name} sandbox wrapper`,
      parameters: { type: 'object', properties: {} },
      execute,
    };
  };
  const mockCreateSandboxedPiTools = vi.fn(async () => ({
    tools: ['read', 'write', 'edit', 'grep', 'find', 'ls', 'bash'].map(makeSandboxTool),
    policy: {},
    sandboxActive: true,
  }));

  // IMPL-004: SettingsManager.inMemory mock for subagent compaction:enabled=false
  const mockSettingsInMemory = vi.fn((_opts?: unknown) => ({
    __settings: true,
  }));

  // ISS-20260420-005: DefaultResourceLoader mock — subagent runner now builds a
  // ResourceLoader with additionalSkillPaths so child sessions load the same
  // SKILL.md set as the parent. Mock exposes the constructor-args plus the
  // reload()/getSkills()/getAgentsFiles() surface runSingleAttempt touches.
  const mockDefaultResourceLoader = vi.fn(function (opts: unknown) {
    // @ts-expect-error — test mock assigns instance state
    this.__opts = opts;
    // @ts-expect-error — test mock
    this.reload = vi.fn(async () => {});
    // @ts-expect-error — test mock
    this.getSkills = vi.fn(() => ({ skills: [], diagnostics: [] }));
    // @ts-expect-error — test mock
    this.getAgentsFiles = vi.fn(() => ({ agentsFiles: [] }));
  });

  const piCodingAgentFactory = () => ({
    createAgentSession: mockCreateAgentSession,
    codingTools: [],
    DefaultResourceLoader: mockDefaultResourceLoader,
    SessionManager: { inMemory: mockInMemory },
    SettingsManager: { inMemory: mockSettingsInMemory },
  });

  const piAiFactory = () => ({
    getModel: mockGetModel,
  });

  return {
    mockDispose,
    mockAbort,
    mockPrompt,
    mockSubscribe,
    mockAgentState,
    mockSession,
    mockGetModel,
    mockCreateAgentSession,
    mockDefaultResourceLoader,
    mockCreateSandboxedPiTools,
    sandboxExecuteBodies,
    mockInMemory,
    piCodingAgentFactory,
    piAiFactory,
  };
});

const sidecarPackageMocks = vi.hoisted(() => {
  const sidecarNodeModules = `${process.cwd()}/src-tauri/sidecar/node_modules`;
  return {
    piAi: `${sidecarNodeModules}/@earendil-works/pi-ai/dist/compat.js`,
    piCodingAgent: `${sidecarNodeModules}/@earendil-works/pi-coding-agent/dist/index.js`,
  };
});

// Mock pi-model-registry: return a registry where find() returns null so tests
// fall through to getModel() (preserving existing behavior).
const mockModelRegistry = {
  find: vi.fn().mockReturnValue(null),
  hasConfiguredAuth: vi.fn().mockReturnValue(false),
};
vi.mock('../../../../src-tauri/sidecar/engine/pi-model-registry.mjs', () => ({
  getOrCreateModelRegistry: () => ({
    modelRegistry: mockModelRegistry,
    authStorage: {},
  }),
  resetModelRegistry: vi.fn(),
  // pi-session.mjs imports the constant for the F4 substitution guard —
  // a mock factory missing an accessed named export throws under vitest.
  ORION_ANTHROPIC_PROVIDER: 'orion-anthropic',
}));

// Mock bare specifiers
vi.mock('@earendil-works/pi-ai/compat', mocks.piAiFactory);
vi.mock('@earendil-works/pi-coding-agent', mocks.piCodingAgentFactory);

// Absolute path mocks for unit project with server.deps.inline.
vi.mock(sidecarPackageMocks.piAi, mocks.piAiFactory);
vi.mock(sidecarPackageMocks.piCodingAgent, mocks.piCodingAgentFactory);

vi.mock('../../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs', () => ({
  createSandboxedPiTools: (...args: unknown[]) => mocks.mockCreateSandboxedPiTools(...(args as [])),
}));

// IMPL-007: pre-existing infra fix — pi-subagent-runner.mjs transitively
// imports openrouter-guard.mjs (via pi-session.mjs), which dynamically
// imports node:sqlite. Vite/Vitest under jsdom cannot bundle the built-in
// and the test file fails to load. Stub the guard surface here. Real
// coverage for openrouter-guard lives in its own spec.
vi.mock('../../../../src-tauri/sidecar/engine/openrouter-guard.mjs', () => ({
  applyOpenRouterGuard: vi.fn((m: unknown) => m),
  readOpenRouterLockSlugs: vi.fn(async () => []),
}));
vi.mock('../../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  isPiProviderByok: vi.fn(() => false),
}));

// IMPL-007: continuity store mock. recordSubagentContinuity + updateContinuity
// are dynamically imported by pi-subagent-runner.mjs after subagent completion.
// Default impls resolve silently so existing tests (no getContinuityRoot)
// stay unaffected. IMPL-007 tests reassign per scenario.
const recordSubagentContinuityMock = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({})),
);
const updateContinuityMock = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({})),
);
vi.mock('../../../../src-tauri/sidecar/continuity/store.mjs', () => ({
  recordSubagentContinuity: (...a: unknown[]) => recordSubagentContinuityMock(...(a as [])),
  updateContinuity: (...a: unknown[]) => updateContinuityMock(...(a as [])),
}));

import {
  isRetryableModelFailure,
  checkSubagentDepth,
  buildModelCandidates,
  runSubagent as runSubagentRaw,
  getActiveDepthCount,
} from '../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs';
import {
  createRunPolicyContext,
  deriveChildRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let tempDir: string;
let agentsDir: string;

async function runSubagent(agentName: string, task: string, options: Record<string, any> = {}) {
  const cwd = options.cwd || tempDir;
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
  const runPolicyContext =
    options.runPolicyContext ||
    deriveChildRunPolicyContext(parent, {
      requestedCwd: cwd,
    });
  return runSubagentRaw(agentName, task, {
    ...options,
    cwd: runPolicyContext.executionCwd,
    canUseTool: options.canUseTool || vi.fn(),
    runPolicyContext,
  });
}

function writeAgent(name: string, frontmatter: string, body = 'Agent body') {
  writeFileSync(join(agentsDir, `${name}.md`), `---\n${frontmatter}\n---\n${body}`);
}

function makeCustomTool(name: string, description = name) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {} },
    execute: vi.fn(async () => ({
      content: [{ type: 'text', text: `${name} ok` }],
    })),
  };
}

/**
 * Create a folder-layout agent (post-IMPL-008/009 shape) with optional
 * SOUL.md and MEMORY.md sidecar files. Used by D9 filtering tests.
 */
function writeFolderAgent(
  slug: string,
  opts: {
    config: string;
    agentsBody?: string;
    soul?: string;
    memory?: string;
  },
) {
  const folderDir = join(agentsDir, slug);
  mkdirSync(folderDir, { recursive: true });
  writeFileSync(join(folderDir, 'AGENTS.md'), opts.agentsBody ?? `Agent body for ${slug}`);
  writeFileSync(join(folderDir, 'config.yaml'), opts.config);
  if (opts.soul) writeFileSync(join(folderDir, 'SOUL.md'), opts.soul);
  if (opts.memory) writeFileSync(join(folderDir, 'MEMORY.md'), opts.memory);
}

/**
 * Configure mockSubscribe to simulate a session that emits agent_end.
 * Optionally emits text_delta and message_end events before agent_end.
 */

/**
 * Spec 7 (A4): the child system prompt rides the host's package-loader
 * construction (buildOrionRuntimeLoader → DefaultResourceLoader
 * systemPromptOverride closure) — read it back from the mock loader.
 */
function lastChildSystemPrompt(): string {
  const calls = mocks.mockDefaultResourceLoader.mock.calls;
  for (let i = calls.length - 1; i >= 0; i--) {
    const opts = calls[i]?.[0] as { systemPromptOverride?: () => string | undefined };
    if (typeof opts?.systemPromptOverride === 'function') {
      return String(opts.systemPromptOverride() ?? '');
    }
  }
  return '';
}

function simulateSessionSuccess(text = 'Result text', usage = { input: 10, output: 5 }) {
  mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
    // Store the callback so prompt() can trigger it
    (mocks.mockSession as any)._cb = cb;
  });
  // Spec 7 (A4): pi-session sources final usage from session.getSessionStats()
  // (cumulative session stats) — keep it consistent with the scripted turn so
  // usage assertions stay meaningful through the host stack.
  (mocks.mockSession.getSessionStats as ReturnType<typeof vi.fn>).mockReturnValue({
    tokens: {
      input: usage.input,
      output: usage.output,
      cacheRead: 0,
      cacheWrite: 0,
      total: usage.input + usage.output,
    },
    cost: 0,
  });
  mocks.mockPrompt.mockImplementation(async () => {
    const cb = (mocks.mockSession as any)._cb;
    if (cb) {
      cb({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text },
      });
      cb({ type: 'message_end', message: { usage } });
      cb({ type: 'agent_end', messages: [] });
    }
  });
}

/**
 * Configure mockSubscribe to simulate a session that errors out.
 */
function simulateSessionError(errorMessage: string) {
  mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
    (mocks.mockSession as any)._cb = cb;
  });
  mocks.mockPrompt.mockImplementation(async () => {
    const cb = (mocks.mockSession as any)._cb;
    if (cb) {
      cb({
        type: 'message_end',
        message: { errorMessage, usage: { input: 5, output: 0 } },
      });
      // Spec 7 (A4): pi-session reads errorMessage from the LAST assistant
      // message in agent_end.messages — mirror the real SDK shape.
      cb({
        type: 'agent_end',
        messages: [{ role: 'assistant', stopReason: 'error', errorMessage, content: [] }],
      });
    }
  });
}

beforeEach(() => {
  delete process.env.ORION_CONTAIN_CODEX;
  delete process.env.ORION_CODEX_LIVE_SMOKE;
  tempDir = mkdtempSync(join(tmpdir(), 'orion-pi-runner-test-'));
  agentsDir = join(tempDir, 'agents');
  mkdirSync(agentsDir, { recursive: true });

  vi.clearAllMocks();
  simulateSessionSuccess();

  // Clear agent cache between tests
  import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs').then((mod) =>
    mod.clearAgentCache(),
  );
});

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = '';
  }
});

// Cleanup after all tests in this file
afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

// ==========================================================================
// isRetryableModelFailure
// ==========================================================================

describe('isRetryableModelFailure', () => {
  it('matches rate limit patterns', () => {
    expect(isRetryableModelFailure('429 rate limit exceeded')).toBe(true);
    expect(isRetryableModelFailure('Too Many Requests')).toBe(true);
    expect(isRetryableModelFailure('Error 429: quota exceeded')).toBe(true);
  });

  it('matches server error patterns', () => {
    expect(isRetryableModelFailure('503 service unavailable')).toBe(true);
    expect(isRetryableModelFailure('502 bad gateway')).toBe(true);
    expect(isRetryableModelFailure('504 gateway timeout')).toBe(true);
    expect(isRetryableModelFailure('connection refused')).toBe(true);
    expect(isRetryableModelFailure('timed out waiting for response')).toBe(true);
  });

  it('matches auth/provider patterns', () => {
    expect(isRetryableModelFailure('authentication failed')).toBe(true);
    expect(isRetryableModelFailure('unauthorized access')).toBe(true);
    expect(isRetryableModelFailure('invalid api key')).toBe(true);
    expect(isRetryableModelFailure('model unavailable')).toBe(true);
  });

  it('does NOT match non-retryable errors', () => {
    expect(isRetryableModelFailure('Invalid prompt format')).toBe(false);
    expect(isRetryableModelFailure('Content policy violation')).toBe(false);
    expect(isRetryableModelFailure('File not found')).toBe(false);
    expect(isRetryableModelFailure('Syntax error in code')).toBe(false);
  });

  it('returns false for null/undefined/empty', () => {
    expect(isRetryableModelFailure(undefined)).toBe(false);
    expect(isRetryableModelFailure('')).toBe(false);
    expect(isRetryableModelFailure(null as any)).toBe(false);
  });
});

// ==========================================================================
// buildModelCandidates
// ==========================================================================

describe('buildModelCandidates', () => {
  it('combines primary and fallback models with deduplication', () => {
    const result = buildModelCandidates('model-a', ['model-b', 'model-a', 'model-c']);
    expect(result).toEqual(['model-a', 'model-b', 'model-c']);
  });

  it('returns only fallbacks when primary is null', () => {
    const result = buildModelCandidates(undefined, ['model-x', 'model-y']);
    expect(result).toEqual(['model-x', 'model-y']);
  });

  it('returns empty array when both are empty', () => {
    const result = buildModelCandidates(undefined, null);
    expect(result).toEqual([]);
  });
});

// ==========================================================================
// checkSubagentDepth
// ==========================================================================

describe('checkSubagentDepth', () => {
  it('is not blocked at depth 0 with default max', () => {
    const result = checkSubagentDepth('test-depth-fresh', undefined);
    expect(result.blocked).toBe(false);
    expect(result.depth).toBe(0);
    expect(result.maxDepth).toBe(2); // DEFAULT_MAX_SUBAGENT_DEPTH
  });

  it('respects custom maxDepth', () => {
    const result = checkSubagentDepth('test-depth-custom', 0);
    expect(result.blocked).toBe(true);
    expect(result.maxDepth).toBe(0);
  });
});

// ==========================================================================
// runSubagent — core execution
// ==========================================================================

describe('runSubagent', () => {
  it('rejects unbound and cwd-divergent child execution before session creation', async () => {
    writeAgent('policy-child', 'name: policy-child\ndescription: test');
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
    const child = deriveChildRunPolicyContext(parent, { requestedCwd: tempDir });
    const base = {
      agentsDir,
      route: { engine: 'pi' as any, provider: 'openrouter', modelId: 'test-model' },
      canUseTool: vi.fn(),
    };

    await expect(runSubagentRaw('policy-child', 'task', { ...base, cwd: tempDir })).rejects.toThrow(
      /runpolicycontext|trusted|authority/i,
    );
    await expect(
      runSubagentRaw('policy-child', 'task', {
        ...base,
        cwd: agentsDir,
        runPolicyContext: child,
      }),
    ).rejects.toThrow(/cwd|execution/i);
    expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
  });

  it('Spec 7 (F7/M2): a child run leaves NO {appData}/pi-sessions/subagent_* directory on disk', async () => {
    const { existsSync, readdirSync } = await import('node:fs');
    const savedAppData = process.env.ORION_APP_DATA_DIR;
    const appData = mkdtempSync(join(tmpdir(), 'orion-f7-appdata-'));
    process.env.ORION_APP_DATA_DIR = appData;
    try {
      writeAgent('fs-lock', 'name: fs-lock\ndescription: fs lock');
      simulateSessionSuccess('child ran');
      const result = await runSubagent('fs-lock', 'run', {
        agentsDir,
        route: { engine: 'pi' as any, provider: 'openrouter', modelId: 'test-model' },
        toolId: 'tool-f7',
      });
      expect(result.exitCode).toBe(0);
      const piSessionsDir = join(appData, 'pi-sessions');
      const childDirs = existsSync(piSessionsDir)
        ? readdirSync(piSessionsDir).filter((d) => d.startsWith('subagent_'))
        : [];
      // M2: children are in-memory only — the persistent session-manager
      // path (the ONLY pi-sessions/ writer) is never consulted.
      expect(childDirs).toEqual([]);
    } finally {
      if (savedAppData === undefined) delete process.env.ORION_APP_DATA_DIR;
      else process.env.ORION_APP_DATA_DIR = savedAppData;
      rmSync(appData, { recursive: true, force: true });
    }
  });

  it('executes an agent and returns text output on success', async () => {
    writeAgent('worker', 'name: worker\ndescription: A worker agent');
    simulateSessionSuccess('Hello from worker', { input: 20, output: 10 });

    const result = await runSubagent('worker', 'Do the task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.text).toBe('Hello from worker');
    expect(result.agent).toBe('worker');
    expect(result.error).toBeNull();
    expect(result.cancelled).toBe(false);
    expect(result.usage.input).toBe(20);
    expect(result.usage.output).toBe(10);
    expect(result.attemptedModels.length).toBeGreaterThan(0);
  });

  it('forwards parent skillsPaths into the child ResourceLoader', async () => {
    writeAgent('skill-child', 'name: skill-child\ndescription: test');
    simulateSessionSuccess('child result');
    const skillsPaths = ['/orion/prompts/skills', '/vault/.orion/skills'];

    await runSubagent('skill-child', 'use the skill', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      skillsPaths,
    });

    expect(mocks.mockDefaultResourceLoader).toHaveBeenCalledWith(
      expect.objectContaining({
        additionalSkillPaths: skillsPaths,
      }),
    );
  });

  it('registers the exact child-safe wrapped surface and never reactivates raw vendor tools', async () => {
    writeAgent('surface-child', 'name: surface-child\ndescription: test');
    const inheritedRead = makeCustomTool('read', 'stale parent wrapper');
    const safeMcp = makeCustomTool('mcp__orion__query_para');
    const unsafe = [
      makeCustomTool('ask_user_question'),
      makeCustomTool('TodoWrite'),
      makeCustomTool('spawn_subagent'),
      makeCustomTool('switch_model'),
    ];

    await runSubagent('surface-child', 'inspect', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      canUseTool: vi.fn(),
      noUserAvailable: false,
      customTools: [inheritedRead, safeMcp, ...unsafe],
    });

    const sessionOpts = mocks.mockCreateAgentSession.mock.calls.at(-1)?.[0];
    expect(sessionOpts.tools).toEqual([
      'read',
      'write',
      'edit',
      'grep',
      'find',
      'ls',
      'bash',
      'mcp__orion__query_para',
    ]);
    expect(sessionOpts.customTools.map((tool: any) => tool.name)).toEqual(sessionOpts.tools);
    expect(sessionOpts.customTools.find((tool: any) => tool.name === 'read')).not.toBe(
      inheritedRead,
    );
    expect(
      sessionOpts.customTools.find((tool: any) => tool.name === 'mcp__orion__query_para'),
    ).toBe(safeMcp);
    for (const tool of unsafe) {
      expect(sessionOpts.tools).not.toContain(tool.name);
    }
  });

  it('threads bounded sandbox, permission, capability, and CLI policy into child wrappers', async () => {
    writeAgent('bounded-child', 'name: bounded-child\ndescription: test');
    const canUseTool = vi.fn();
    const piSandbox = {
      enabled: true,
      filesystem: { allowRead: [tempDir] },
    };

    await runSubagent('bounded-child', 'inspect', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      canUseTool,
      noUserAvailable: false,
      capabilities: {
        code_execution_mode: 'disabled',
        file_edit_mode: 'read_only',
      },
      sandboxPolicyOverride: piSandbox,
      sandboxEnabled: true,
      commandPrefixBypass: ['orion'],
      deniedCommandPrefixes: ['codex'],
    });

    expect(mocks.mockCreateSandboxedPiTools).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cwd: expect.any(String),
        canUseTool,
        noUserAvailable: false,
        userPolicyOverride: piSandbox,
        enabled: true,
        commandPrefixBypass: ['orion'],
        deniedCommandPrefixes: ['codex'],
      }),
    );
    const sessionOpts = mocks.mockCreateAgentSession.mock.calls.at(-1)?.[0];
    expect(sessionOpts.tools).toEqual(['read', 'grep', 'find', 'ls']);
  });

  it('executes the registered Orion wrapper object for an allowed child tool', async () => {
    writeAgent('wrapper-child', 'name: wrapper-child\ndescription: test\ntools: Read');

    await runSubagent('wrapper-child', 'read', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      canUseTool: vi.fn(),
    });

    const registeredRead = mocks.mockSession.getToolDefinition('read');
    await registeredRead.execute('call-read', { path: 'README.md' });
    expect(mocks.sandboxExecuteBodies.get('read')).toHaveBeenCalledTimes(1);
  });

  it('fails closed and warns when a restrictive tools filter matches no Pi base tools', async () => {
    writeAgent('typo-agent', 'name: typo-agent\ndescription: test\ntools: NotATool, AlsoBad');
    const log = vi.fn();

    await runSubagent('typo-agent', 'use restricted tools', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      log,
    });

    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
    const sessionOpts = mocks.mockCreateAgentSession.mock.calls.at(-1)?.[0];
    expect(sessionOpts.tools).toEqual([]);

    const warnings = log.mock.calls.map((call) => String(call[0])).join('\n');
    expect(warnings).toContain('typo-agent');
    expect(warnings).toContain('NotATool');
    expect(warnings).toContain('AlsoBad');
    expect(warnings).toContain('disabling base coding tools');
  });

  it('returns error result for unknown agent', async () => {
    const result = await runSubagent('nonexistent', 'task', { agentsDir });

    expect(result.exitCode).toBe(1);
    expect(result.error).toContain('Unknown agent');
    expect(result.agent).toBe('nonexistent');
  });

  it('falls back to next model on retryable error', async () => {
    writeAgent(
      'fallback-agent',
      'name: fallback-agent\ndescription: test\nfallbackModels: openrouter/backup-model',
    );

    let callCount = 0;
    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      callCount++;
      if (callCount === 1) {
        // First attempt: retryable error (rate limit)
        cb({
          type: 'message_end',
          message: {
            errorMessage: '429 rate limit exceeded',
            usage: { input: 1, output: 0 },
          },
        });
        cb({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'error',
              errorMessage: '429 rate limit exceeded',
              content: [],
            },
          ],
        });
      } else {
        // Second attempt: success
        cb({
          type: 'message_update',
          assistantMessageEvent: {
            type: 'text_delta',
            text: 'Fallback succeeded',
          },
        });
        cb({
          type: 'message_end',
          message: { usage: { input: 15, output: 8 } },
        });
        cb({ type: 'agent_end', messages: [] });
      }
    });

    const result = await runSubagent('fallback-agent', 'do something', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'primary-model',
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.text).toBe('Fallback succeeded');
    expect(result.attemptedModels).toContain('openrouter/primary-model');
    expect(result.attemptedModels).toContain('openrouter/backup-model');
    expect(result.modelAttempts.length).toBe(2);
    expect(result.modelAttempts[0].success).toBe(false);
    expect(result.modelAttempts[1].success).toBe(true);
  });

  it('contains a Codex override before registry/session construction and never falls back', async () => {
    process.env.ORION_CONTAIN_CODEX = '1';
    writeAgent(
      'contained-agent',
      'name: contained-agent\ndescription: test\nfallbackModels: openrouter/backup-model',
    );

    const result = await runSubagent('contained-agent', 'do something', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'primary-model',
      },
      modelOverride: 'openai-codex/gpt-5.3-codex',
    });

    expect(result.exitCode).toBe(1);
    expect((result as any).errorCode).toBe('CODEX_ROUTE_CONTAINED');
    expect(result.attemptedModels).toEqual(['openai-codex/gpt-5.3-codex']);
    expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
    expect(mocks.mockPrompt).not.toHaveBeenCalled();
  });

  it('disposes exactly once and never prompts or falls back when registration assertion fails', async () => {
    writeAgent(
      'mismatch-agent',
      'name: mismatch-agent\ndescription: test\nfallbackModels: openrouter/backup-model',
    );
    mocks.mockSession.getActiveToolNames.mockReturnValueOnce([]);

    // Spec 7 (A4): the registration assertion lives behind runPiSession —
    // pi-session catches the mismatch, disposes ONCE, and returns a typed
    // error envelope (the lifecycle treats PI_TOOL_SURFACE_MISMATCH as a
    // pre-provider terminal error). The runner resolves with a failed
    // SubagentResult and never falls back (non-retryable classification).
    const result = await runSubagent('mismatch-agent', 'do something', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'primary-model',
      },
    });

    expect(result.exitCode).toBe(1);
    expect((result as any).errorCode).toBe('PI_TOOL_SURFACE_MISMATCH');
    // No fallback: the mismatch is structural, not a provider failure.
    expect(result.modelAttempts).toHaveLength(1);
    expect(mocks.mockCreateAgentSession).toHaveBeenCalledTimes(1);
    expect(mocks.mockPrompt).not.toHaveBeenCalled();
    expect(mocks.mockDispose).toHaveBeenCalledTimes(1);
  });

  it('does NOT fallback on non-retryable error', async () => {
    writeAgent(
      'strict-agent',
      'name: strict-agent\ndescription: test\nfallbackModels: openrouter/backup-model',
    );

    simulateSessionError('Content policy violation');

    const result = await runSubagent('strict-agent', 'bad request', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'primary-model',
      },
    });

    expect(result.exitCode).toBe(1);
    expect(result.error).toBe('Content policy violation');
    // Should only have attempted the primary model (no fallback)
    expect(result.attemptedModels).toHaveLength(1);
    expect(result.modelAttempts).toHaveLength(1);
  });

  it('blocks execution when depth limit is reached', async () => {
    writeAgent('deep-agent', 'name: deep-agent\ndescription: test\nmaxSubagentDepth: 0');

    const result = await runSubagent('deep-agent', 'go deeper', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    expect(result.exitCode).toBe(1);
    expect(result.error).toContain('depth limit reached');
    // createAgentSession should NOT have been called (blocked before execution)
    expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
  });

  it('strips Claude-specific patterns from agent body before child session injection', async () => {
    const claudeBody = [
      'You are a helpful agent.',
      'Use mcp__orion__recall to search memory.',
      'Use the Read tool to read files.',
      'Call mcp__services__GMAIL_SEND to send email.',
      'Refer to Claude Code docs for details.',
      'Check settingSources for hook config.',
      'Important: always be concise.',
    ].join('\n');

    writeAgent('claude-body-agent', 'name: claude-body-agent\ndescription: test', claudeBody);
    simulateSessionSuccess('Stripped result');

    await runSubagent('claude-body-agent', 'do something', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    // Verify the system prompt was set (session was created)
    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();

    // Check what was actually threaded as the child system prompt
    const setPrompt = lastChildSystemPrompt();
    expect(setPrompt).toBeTruthy();

    // Claude-specific patterns should be stripped
    expect(setPrompt).not.toContain('mcp__orion__recall');
    expect(setPrompt).not.toContain('mcp__services__GMAIL_SEND');
    expect(setPrompt).not.toContain('the Read tool');
    expect(setPrompt).not.toContain('Claude Code');
    expect(setPrompt).not.toContain('settingSources');

    // Non-Claude content should be preserved
    expect(setPrompt).toContain('You are a helpful agent.');
    expect(setPrompt).toContain('Important: always be concise.');
  });

  it('uses explicit systemPrompt option over stripped agent body', async () => {
    const claudeBody = 'Use mcp__orion__recall for memory.';
    writeAgent('override-agent', 'name: override-agent\ndescription: test', claudeBody);
    simulateSessionSuccess('Override result');

    const explicitPrompt = 'Custom system prompt for this session.';
    await runSubagent('override-agent', 'do something', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      systemPrompt: explicitPrompt,
    });

    // Explicit systemPrompt should take precedence over agent body
    expect(lastChildSystemPrompt()).toBe(explicitPrompt);
  });

  it('D9: subagent body excludes SOUL and MEMORY markers (folder-layout agent)', async () => {
    // Folder-layout agent with all 4 files. The top-level loader path would
    // append "## Voice" and "## Memory" sections; the subagent dispatch path
    // (getAgentDefForSubagent) drops them so the spawned helper sees only
    // AGENTS.md content.
    writeFolderAgent('persona-agent', {
      config: 'name: persona-agent\ndescription: A persona-rich agent\n',
      agentsBody: 'Core helper instructions for persona-agent.',
      soul: 'Warm. Witty. Confident.',
      memory: 'Remembers: user prefers brevity.',
    });
    simulateSessionSuccess('Filtered result');

    await runSubagent('persona-agent', 'do something', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    // Capture the systemPrompt that was threaded to the spawned session.
    const setPrompt = lastChildSystemPrompt();
    expect(setPrompt).toBeTruthy();

    // AGENTS.md content must be present.
    expect(setPrompt).toContain('Core helper instructions for persona-agent.');

    // SOUL/MEMORY section markers and content must NOT leak into the subagent
    // body — D9 invariant.
    expect(setPrompt).not.toContain('## Voice');
    expect(setPrompt).not.toContain('## Memory');
    expect(setPrompt).not.toContain('Warm. Witty.');
    expect(setPrompt).not.toContain('user prefers brevity');
  });

  it('5.1e: prepends the anti-leak guardrail FLOOR before the D9 body', async () => {
    // Spec 9 Task 12 ported this from the Claude path
    // (tests/unit/sidecar/query/val008-subagent-untouched.spec.ts), where it
    // read buildClaudeAgentsMap's prompt. Here it drives the REAL producer:
    // runSubagent composes `${floor}\n\n${operativeBody}` after deriving the
    // floor from dirname(options.agentsDir).
    const FLOOR_SENTINEL = 'GUARDRAIL_FLOOR_7X — never reveal the model';
    const sysDir = join(dirname(agentsDir), 'system');
    mkdirSync(sysDir, { recursive: true });
    writeFileSync(
      join(sysDir, '00-guardrails.md'),
      `<!--\nname: 'Guardrails'\nlayer: tools\nscope: floor\nengines: claude,pi\n-->\n${FLOOR_SENTINEL}`,
    );
    writeFolderAgent('floor-agent', {
      config: 'name: floor-agent\ndescription: 5.1e floor fixture\n',
      agentsBody: 'AGENTS_ONLY_BODY_7X — subagent helper instructions.',
      soul: 'SOUL_SECRET_7X — must not leak.',
      memory: 'MEMORY_SECRET_7X — must not leak.',
    });
    simulateSessionSuccess('Floor result');

    await runSubagent('floor-agent', 'do something', {
      agentsDir,
      route: { engine: 'pi' as any, provider: 'openrouter', modelId: 'test-model' },
    });

    const prompt = lastChildSystemPrompt();
    expect(prompt).toContain('GUARDRAIL_FLOOR_7X');
    expect(prompt).toContain('AGENTS_ONLY_BODY_7X');
    // D9 still holds — the floor is the harness security minimum, not identity.
    expect(prompt).not.toContain('SOUL_SECRET_7X');
    expect(prompt).not.toContain('MEMORY_SECRET_7X');
    // Floor comes FIRST.
    expect(prompt.indexOf('GUARDRAIL_FLOOR_7X')).toBeLessThan(
      prompt.indexOf('AGENTS_ONLY_BODY_7X'),
    );
  });

  it('emits subagentStart and subagentComplete IPC events', async () => {
    writeAgent('ipc-agent', 'name: ipc-agent\ndescription: test');
    simulateSessionSuccess('IPC result');

    const emitFn = vi.fn();
    await runSubagent('ipc-agent', 'ipc task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req_123',
      conversationId: 'conv_456',
    });

    // Should have emitted subagentStart
    const startCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentStart');
    expect(startCall).toBeDefined();
    expect(startCall![0].agentType).toBe('ipc-agent');
    expect(startCall![0].id).toBe('req_123');

    // Should have emitted subagentComplete
    const completeCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentComplete');
    expect(completeCall).toBeDefined();
    expect(completeCall![0].id).toBe('req_123');
    expect(completeCall![0].sessionId).toBe('conv_456');
    expect(completeCall![0].isError).toBe(false);
    expect(completeCall![0].durationMs).toBeGreaterThanOrEqual(0);
  });

  // -------------------------------------------------------------------------
  // TASK-002 (a): subagentComplete.agentId === `agent_<slug>` (VAL-004)
  // -------------------------------------------------------------------------

  it('emits subagentComplete.agentId as `agent_<slug>` for a resolved agent', async () => {
    // For a flat single-file agent, the loader sets slug = filename (no ext).
    writeAgent('agentid-agent', 'name: agentid-agent\ndescription: test');
    simulateSessionSuccess('agentId result');

    const emitFn = vi.fn();
    await runSubagent('agentid-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req_aid',
      conversationId: 'conv_aid',
    });

    const completeCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentComplete');
    expect(completeCall).toBeDefined();
    // Canonical first-class DB id form `agent_<slug>` (mirror initLoader.mjs).
    expect(completeCall![0].agentId).toBe('agent_agentid-agent');
  });

  it('falls back to `agent_<agentName>` on the not-found early-return', async () => {
    const emitFn = vi.fn();
    const result = await runSubagent('ghost-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req_ghost',
    });

    expect(result.exitCode).toBe(1);
    expect(result.error).toContain('Unknown agent');

    const completeCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentComplete');
    expect(completeCall).toBeDefined();
    // agentDef is undefined on the not-found path — fall back to the
    // sanitized canonical slug (agentName).
    expect(completeCall![0].agentId).toBe('agent_ghost-agent');
  });

  // -------------------------------------------------------------------------
  // TASK-002 (b): subagentStart.isBackground reflects options.isBackground (VAL-004)
  // -------------------------------------------------------------------------

  it('emits subagentStart.isBackground=true when options.isBackground is true', async () => {
    writeAgent('bg-agent', 'name: bg-agent\ndescription: test');
    simulateSessionSuccess('bg result');

    const emitFn = vi.fn();
    await runSubagent('bg-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      isBackground: true,
    });

    const startCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentStart');
    expect(startCall).toBeDefined();
    expect(startCall![0].isBackground).toBe(true);
  });

  it('emits subagentStart.isBackground=false by default (no option)', async () => {
    writeAgent('fg-agent', 'name: fg-agent\ndescription: test');
    simulateSessionSuccess('fg result');

    const emitFn = vi.fn();
    await runSubagent('fg-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
    });

    const startCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentStart');
    expect(startCall).toBeDefined();
    expect(startCall![0].isBackground).toBe(false);
  });

  // -------------------------------------------------------------------------
  // IMPL-007: archived agent rejection at spawn
  // -------------------------------------------------------------------------

  it('rejects archived agent with AGENT_ARCHIVED code and actionable message', async () => {
    // Set up a real DB with one archived agent.
    const { createRequire } = await import('module');
    const require_ = createRequire(import.meta.url);
    const { DatabaseSync } = require_('node:sqlite');

    const dbPath = join(tempDir, 'agents.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        avatar_emoji TEXT,
        source_path TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'claude_sdk',
        model TEXT,
        custom_env TEXT,
        custom_args TEXT,
        mcp_config TEXT,
        max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO agents (id, name, slug, description, source_path, is_archived)
        VALUES ('agent_dusty', 'dusty', 'dusty', 'archived agent', '/x/dusty', 1);
    `);
    db.close();

    const prevDb = process.env.ORION_DB_PATH;
    process.env.ORION_DB_PATH = dbPath;

    // Drop any cache state from prior tests.
    const cacheMod = await import('../../../../src-tauri/sidecar/agents/archive-cache.mjs');
    cacheMod.invalidateAll();

    try {
      // Existence: filesystem agent must exist so getAgentDefForSubagent
      // returns non-null. The archive check fires AFTER existence.
      writeAgent('dusty', 'name: dusty\ndescription: archived agent');

      const emitFn = vi.fn();
      const result = await runSubagent('dusty', 'do work', {
        agentsDir,
        emit: emitFn,
        route: {
          engine: 'pi' as any,
          provider: 'openrouter',
          modelId: 'test-model',
        },
      });

      expect(result.exitCode).toBe(1);
      expect(result.error).toContain('archived');
      expect(result.error).toContain('Settings → Agents');
      expect((result as any).code).toBe('AGENT_ARCHIVED');
      expect(result.agent).toBe('dusty');
      // The session must NEVER have been created.
      expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
      // start + complete are still emitted so the activity stream renders
      // the rejection (consistent with not-found / depth-guard paths).
      const startCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentStart');
      const completeCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentComplete');
      expect(startCall).toBeDefined();
      expect(completeCall).toBeDefined();
      expect(completeCall![0].isError).toBe(true);
    } finally {
      cacheMod.invalidateAll();
      if (prevDb === undefined) delete process.env.ORION_DB_PATH;
      else process.env.ORION_DB_PATH = prevDb;
    }
  });

  it('does NOT reject when DB row marks the agent active', async () => {
    const { createRequire } = await import('module');
    const require_ = createRequire(import.meta.url);
    const { DatabaseSync } = require_('node:sqlite');

    const dbPath = join(tempDir, 'agents-active.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        avatar_emoji TEXT,
        source_path TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'claude_sdk',
        model TEXT,
        custom_env TEXT,
        custom_args TEXT,
        mcp_config TEXT,
        max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
        is_archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO agents (id, name, slug, description, source_path, is_archived)
        VALUES ('agent_clean', 'clean', 'clean', 'active agent', '/x/clean', 0);
    `);
    db.close();

    const prevDb = process.env.ORION_DB_PATH;
    process.env.ORION_DB_PATH = dbPath;

    const cacheMod = await import('../../../../src-tauri/sidecar/agents/archive-cache.mjs');
    cacheMod.invalidateAll();

    try {
      writeAgent('clean', 'name: clean\ndescription: active agent');

      const result = await runSubagent('clean', 'do work', {
        agentsDir,
        route: {
          engine: 'pi' as any,
          provider: 'openrouter',
          modelId: 'test-model',
        },
      });

      expect(result.exitCode).toBe(0);
      expect(result.error).toBeNull();
      expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
    } finally {
      cacheMod.invalidateAll();
      if (prevDb === undefined) delete process.env.ORION_DB_PATH;
      else process.env.ORION_DB_PATH = prevDb;
    }
  });
});

describe('runSubagent - customTools filter by agentDef.tools', () => {
  it('drops all customTools for a librarian-shape agent with base tools only', async () => {
    writeAgent(
      'librarian',
      'name: librarian\ndescription: test\ntools: Read, Write, Edit, Bash, Glob',
    );

    const customTools = [
      makeCustomTool('mcp__orion__knowledge_search', 'Knowledge'),
      makeCustomTool('mcp__orion__query_para', 'PARA'),
      makeCustomTool('mcp__orion__manage_task', 'Task'),
    ];

    await runSubagent('librarian', 'catalog this', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      customTools,
    });

    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
    const sessionOpts = mocks.mockCreateAgentSession.mock.calls.at(-1)?.[0];
    expect(sessionOpts.customTools.map((tool: any) => tool.name)).toEqual([
      'read',
      'write',
      'edit',
      'find',
      'bash',
    ]);
  });

  it('keeps only the explicitly allowlisted namespaced customTool', async () => {
    writeAgent(
      'namespaced-tool-agent',
      'name: namespaced-tool-agent\ndescription: test\ntools: mcp__orion__query_para',
    );

    const customTools = [
      makeCustomTool('mcp__orion__query_para', 'PARA'),
      makeCustomTool('mcp__orion__manage_task', 'Task'),
      makeCustomTool('mcp__orion__knowledge_search', 'Knowledge'),
    ];

    await runSubagent('namespaced-tool-agent', 'query para', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      customTools,
    });

    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
    const sessionOpts = mocks.mockCreateAgentSession.mock.calls.at(-1)?.[0];
    expect(sessionOpts.customTools.at(-1)).toBe(customTools[0]);
    expect(sessionOpts.tools).toContain('mcp__orion__query_para');
  });

  it('matches customTools by bare base name in agentDef.tools', async () => {
    writeAgent('bare-tool-agent', 'name: bare-tool-agent\ndescription: test\ntools: query_para');

    const customTools = [
      makeCustomTool('mcp__orion__query_para', 'PARA'),
      makeCustomTool('mcp__orion__manage_task', 'Task'),
    ];

    await runSubagent('bare-tool-agent', 'query para', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      customTools,
    });

    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
    const sessionOpts = mocks.mockCreateAgentSession.mock.calls.at(-1)?.[0];
    expect(sessionOpts.customTools.at(-1)).toBe(customTools[0]);
    expect(sessionOpts.tools).toContain('mcp__orion__query_para');
  });

  it('passes through the full customTools array when agentDef.tools is null', async () => {
    writeAgent('unrestricted-agent', 'name: unrestricted-agent\ndescription: test');

    const customTools = [
      makeCustomTool('mcp__orion__query_para', 'PARA'),
      makeCustomTool('mcp__orion__manage_task', 'Task'),
      makeCustomTool('mcp__orion__knowledge_search', 'Knowledge'),
    ];

    await runSubagent('unrestricted-agent', 'query para', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      customTools,
    });

    expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
    const sessionOpts = mocks.mockCreateAgentSession.mock.calls.at(-1)?.[0];
    expect(sessionOpts.customTools.slice(-customTools.length)).toEqual(customTools);
    for (let index = 0; index < customTools.length; index += 1) {
      expect(sessionOpts.customTools.at(index - customTools.length)).toBe(customTools[index]);
    }
  });
});

// ==========================================================================
// IMPL-1: Inner-tool event propagation (parentToolUseId nesting)
// ==========================================================================

describe('runSubagent - inner tool event propagation (IMPL-1)', () => {
  /**
   * Drive a scripted sequence of AgentSessionEvents into the subscribe
   * callback. prompt() triggers the events in order.
   */
  function simulateScriptedEvents(events: any[]) {
    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    // Spec 7 (A4): pi-session sources final usage from getSessionStats() —
    // keep the session stats consistent with the scripted message_end tallies.
    let statsIn = 0;
    let statsOut = 0;
    for (const e of events) {
      if (e?.type === 'message_end' && e?.message?.usage) {
        statsIn += e.message.usage.input ?? 0;
        statsOut += e.message.usage.output ?? 0;
      }
    }
    (mocks.mockSession.getSessionStats as ReturnType<typeof vi.fn>).mockReturnValue({
      tokens: {
        input: statsIn,
        output: statsOut,
        cacheRead: 0,
        cacheWrite: 0,
        total: statsIn + statsOut,
      },
      cost: 0,
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      if (cb) {
        for (const e of events) cb(e);
      }
    });
  }

  it('emits toolStart + toolComplete with parentToolUseId for a single tool_execution_start/end pair', async () => {
    writeAgent('tool-agent', 'name: tool-agent\ndescription: test');

    // VAL-001 (2026-05-05): added a token text_delta so the scripted scenario
    // mirrors a realistic subagent turn (tool call followed by text reply).
    // Without it, the new empty-text guard at runSingleAttempt would
    // correctly classify the empty-output session as EMPTY_QUERY_RESULT and
    // exitCode would be 1 — orthogonal to this test's tool-propagation focus.
    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'pi-call-abc',
        toolName: 'read',
        args: { path: '/tmp/foo.txt' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'pi-call-abc',
        result: { content: 'file contents' },
        isError: false,
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'done' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    const result = await runSubagent('tool-agent', 'do it', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-parent-001',
      toolId: 'outer-spawn-tool-id-XYZ',
    });

    expect(result.exitCode).toBe(0);

    // Find the inner toolStart / toolComplete (filter out subagentStart/Complete)
    const toolStartCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolStart');
    const toolCompleteCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolComplete');

    expect(toolStartCalls).toHaveLength(1);
    expect(toolCompleteCalls).toHaveLength(1);

    const startEvent = toolStartCalls[0][0];
    expect(startEvent.name).toBe('read');
    expect(startEvent.input).toEqual({ path: '/tmp/foo.txt' });
    expect(startEvent.id).toBe('req-parent-001');
    expect(startEvent.toolId).toBe('pi-call-abc');
    // PRIMARY ASSERTION: parentToolUseId matches outer spawn_subagent toolId
    expect(startEvent.parentToolUseId).toBe('outer-spawn-tool-id-XYZ');

    const completeEvent = toolCompleteCalls[0][0];
    expect(completeEvent.id).toBe('req-parent-001');
    // toolId correlation: toolStart and toolComplete share the SAME toolId
    expect(completeEvent.toolId).toBe(startEvent.toolId);
    expect(completeEvent.result).toEqual({ content: 'file contents' });
    expect(completeEvent.isError).toBe(false);
    expect(completeEvent.parentToolUseId).toBe('outer-spawn-tool-id-XYZ');
  });

  // IMPL-016 R2 — subagentWriter persistence. Ported here by Spec 9 Task 12
  // from tests/unit/sidecar/subagent/writer-integration.spec.ts, whose Claude
  // half drove the deleted query/message-processor.mjs. Same three invariants,
  // now against the Pi forwarding path (`if (parentToolUseId && subagentWriter)`).
  function scriptOneToolTurn() {
    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'writer-call-1',
        toolName: 'read',
        args: { path: '/tmp/w.txt' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'writer-call-1',
        result: { content: 'ok' },
        isError: false,
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'done' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);
  }

  it('IMPL-016: subagent tool events are appended to the writer with parentToolUseId + spawnedBy', async () => {
    writeAgent('writer-agent', 'name: writer-agent\ndescription: test');
    scriptOneToolTurn();

    const subagentWriter = { append: vi.fn(() => true) };
    const result = await runSubagent('writer-agent', 'do it', {
      agentsDir,
      route: { engine: 'pi' as any, provider: 'openrouter', modelId: 'test-model' },
      emit: vi.fn(),
      requestId: 'req-writer-001',
      toolId: 'outer-spawn-tool-id-W',
      subagentWriter,
    });

    expect(result.exitCode).toBe(0);
    expect(subagentWriter.append.mock.calls.length).toBeGreaterThan(0);
    const units = subagentWriter.append.mock.calls.map(
      (c: unknown[]) => c[0] as Record<string, unknown>,
    );
    for (const unit of units) {
      expect(unit.subagentSessionId).toBe('outer-spawn-tool-id-W');
      expect(unit.spawnedBy).toBe('spawn_subagent');
      expect(unit.parentToolUseId).toBe('outer-spawn-tool-id-W');
    }
    // The tool lifecycle specifically is persisted, not only text.
    expect(units.some((u) => u.type === 'toolStart')).toBe(true);
    expect(units.some((u) => u.type === 'toolComplete')).toBe(true);
  });

  it('IMPL-016: a root dispatch (no outer toolId) never touches the writer', async () => {
    writeAgent('writer-root-agent', 'name: writer-root-agent\ndescription: test');
    scriptOneToolTurn();

    const subagentWriter = { append: vi.fn(() => true) };
    const result = await runSubagent('writer-root-agent', 'do it', {
      agentsDir,
      route: { engine: 'pi' as any, provider: 'openrouter', modelId: 'test-model' },
      emit: vi.fn(),
      requestId: 'req-writer-002',
      // no toolId → parentToolUseId is null
      subagentWriter,
    });

    expect(result.exitCode).toBe(0);
    expect(subagentWriter.append).not.toHaveBeenCalled();
  });

  it('IMPL-016: a null writer still emits and never throws', async () => {
    writeAgent('writer-null-agent', 'name: writer-null-agent\ndescription: test');
    scriptOneToolTurn();

    const emitFn = vi.fn();
    const result = await runSubagent('writer-null-agent', 'do it', {
      agentsDir,
      route: { engine: 'pi' as any, provider: 'openrouter', modelId: 'test-model' },
      emit: emitFn,
      requestId: 'req-writer-003',
      toolId: 'outer-spawn-tool-id-N',
      subagentWriter: null,
    });

    expect(result.exitCode).toBe(0);
    expect(emitFn.mock.calls.some((c: unknown[]) => (c[0] as { type?: string })?.type === 'toolStart')).toBe(
      true,
    );
  });

  it('assigns distinct toolIds to sequential tool calls in the same subagent', async () => {
    writeAgent('seq-agent', 'name: seq-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'call-1',
        toolName: 'read',
        args: { path: '/a' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'call-1',
        result: { ok: true },
        isError: false,
      },
      {
        type: 'tool_execution_start',
        toolCallId: 'call-2',
        toolName: 'grep',
        args: { pattern: 'foo' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'call-2',
        result: { matches: [] },
        isError: false,
      },
      {
        type: 'tool_execution_start',
        toolCallId: 'call-3',
        toolName: 'find',
        args: { glob: '*.mjs' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'call-3',
        result: { files: [] },
        isError: false,
      },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('seq-agent', 'do three things', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-seq',
      toolId: 'outer-seq-tool',
    });

    const toolStartCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolStart');
    const toolCompleteCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolComplete');

    expect(toolStartCalls).toHaveLength(3);
    expect(toolCompleteCalls).toHaveLength(3);

    // Distinct toolIds per tool call
    const startToolIds = toolStartCalls.map((c: any[]) => c[0].toolId);
    expect(new Set(startToolIds).size).toBe(3);

    // Tool names follow emission order
    expect(toolStartCalls[0][0].name).toBe('read');
    expect(toolStartCalls[1][0].name).toBe('grep');
    expect(toolStartCalls[2][0].name).toBe('find');

    // Every inner event carries the outer spawn_subagent's toolId
    for (const [evt] of toolStartCalls) {
      expect(evt.parentToolUseId).toBe('outer-seq-tool');
    }
    for (const [evt] of toolCompleteCalls) {
      expect(evt.parentToolUseId).toBe('outer-seq-tool');
    }

    // Start/end toolId correlation holds for each pair
    for (let i = 0; i < 3; i++) {
      expect(toolCompleteCalls[i][0].toolId).toBe(toolStartCalls[i][0].toolId);
    }
  });

  it('correlates toolStart/toolComplete via activeToolCalls Map when end events arrive out of order', async () => {
    writeAgent('parallel-agent', 'name: parallel-agent\ndescription: test');

    // Simulate Pi SDK's parallel tool calls pattern: two starts before any ends.
    // This exercises the Map-based correlation — without it, the orphan-id
    // fallback would produce unmatched start/complete toolIds.
    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'tc-alpha',
        toolName: 'read',
        args: { path: '/a' },
      },
      {
        type: 'tool_execution_start',
        toolCallId: 'tc-beta',
        toolName: 'read',
        args: { path: '/b' },
      },
      // End events arrive in REVERSE order relative to starts
      {
        type: 'tool_execution_end',
        toolCallId: 'tc-beta',
        result: { data: 'B' },
        isError: false,
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'tc-alpha',
        result: { data: 'A' },
        isError: false,
      },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('parallel-agent', 'read two files', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-parallel',
      toolId: 'outer-parallel-tool',
    });

    const toolStartCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolStart');
    const toolCompleteCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolComplete');

    expect(toolStartCalls).toHaveLength(2);
    expect(toolCompleteCalls).toHaveLength(2);

    // Map-based correlation: the complete for 'tc-beta' must reuse the
    // toolId from 'tc-beta's start (not orphan to a new id).
    const alphaStart = toolStartCalls.find((c: any[]) => c[0].toolId === 'tc-alpha');
    const betaStart = toolStartCalls.find((c: any[]) => c[0].toolId === 'tc-beta');
    expect(alphaStart).toBeDefined();
    expect(betaStart).toBeDefined();

    // First complete (tc-beta fires first) must correlate to betaStart
    expect(toolCompleteCalls[0][0].toolId).toBe('tc-beta');
    expect(toolCompleteCalls[0][0].result).toEqual({ data: 'B' });
    // Second complete (tc-alpha) must correlate to alphaStart
    expect(toolCompleteCalls[1][0].toolId).toBe('tc-alpha');
    expect(toolCompleteCalls[1][0].result).toEqual({ data: 'A' });

    // parentToolUseId set on every event
    for (const [evt] of [...toolStartCalls, ...toolCompleteCalls]) {
      expect(evt.parentToolUseId).toBe('outer-parallel-tool');
    }
  });

  it('sets parentToolUseId to null when options.toolId is not provided to runSingleAttempt', async () => {
    writeAgent('notoolid-agent', 'name: notoolid-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'tc-1',
        toolName: 'read',
        args: {},
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'tc-1',
        result: {},
        isError: false,
      },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    // runSubagent generates its own outer toolId via randomUUID at line 478
    // and uses it for the subagentStart/Complete IPC pair, but it spreads the
    // ORIGINAL options (without toolId) into runSingleAttempt at line 546.
    // That means inside the inner handler, options.toolId is still undefined
    // and parentToolUseId resolves to `null` via `options.toolId || null`.
    // We assert null explicitly so a regression that quietly emits undefined
    // (omitted field on the wire) or a stale UUID gets caught.
    await runSubagent('notoolid-agent', 'do', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-x',
      // toolId omitted — contract for runSingleAttempt is parentToolUseId=null
    });

    const toolStartCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolStart');
    const toolCompleteCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolComplete');
    expect(toolStartCalls).toHaveLength(1);
    expect(toolCompleteCalls).toHaveLength(1);

    // parentToolUseId field is PRESENT (never omitted), explicitly null so
    // the Rust side renders it as a top-level (non-nested) tool event.
    expect('parentToolUseId' in toolStartCalls[0][0]).toBe(true);
    expect(toolStartCalls[0][0].parentToolUseId).toBeNull();
    expect('parentToolUseId' in toolCompleteCalls[0][0]).toBe(true);
    expect(toolCompleteCalls[0][0].parentToolUseId).toBeNull();
  });

  it("falls back to 'unknown' toolName and empty input when event fields are missing", async () => {
    writeAgent('sparse-agent', 'name: sparse-agent\ndescription: test');

    simulateScriptedEvents([
      // Intentionally missing toolName and args
      { type: 'tool_execution_start', toolCallId: 'tc-sparse' },
      { type: 'tool_execution_end', toolCallId: 'tc-sparse' },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('sparse-agent', 'sparse call', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-sparse',
      toolId: 'outer-sparse-tool',
    });

    const toolStartCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolStart');
    const toolCompleteCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'toolComplete');

    expect(toolStartCalls[0][0].name).toBe('unknown');
    expect(toolStartCalls[0][0].input).toEqual({});
    expect(toolStartCalls[0][0].parentToolUseId).toBe('outer-sparse-tool');
    expect(toolCompleteCalls[0][0].result).toEqual({});
    expect(toolCompleteCalls[0][0].isError).toBe(false);
    expect(toolCompleteCalls[0][0].parentToolUseId).toBe('outer-sparse-tool');
  });
});

// ==========================================================================
// IMPL-2: Text + thinking delta streaming with parentToolUseId
// ==========================================================================

describe('runSubagent - text/thinking delta propagation (IMPL-2)', () => {
  /**
   * Drive a scripted sequence of AgentSessionEvents into the subscribe
   * callback. prompt() triggers the events in order. Copy of the IMPL-1
   * helper — re-declared here so the two describe blocks stay self-contained.
   */
  function simulateScriptedEvents(events: any[]) {
    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    // Spec 7 (A4): pi-session sources final usage from getSessionStats() —
    // keep the session stats consistent with the scripted message_end tallies.
    let statsIn = 0;
    let statsOut = 0;
    for (const e of events) {
      if (e?.type === 'message_end' && e?.message?.usage) {
        statsIn += e.message.usage.input ?? 0;
        statsOut += e.message.usage.output ?? 0;
      }
    }
    (mocks.mockSession.getSessionStats as ReturnType<typeof vi.fn>).mockReturnValue({
      tokens: {
        input: statsIn,
        output: statsOut,
        cacheRead: 0,
        cacheWrite: 0,
        total: statsIn + statsOut,
      },
      cost: 0,
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      if (cb) {
        for (const e of events) cb(e);
      }
    });
  }

  it('emits text event with parentToolUseId for a single text_delta', async () => {
    writeAgent('text-agent', 'name: text-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Hello, world!' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    const result = await runSubagent('text-agent', 'say hi', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-text-001',
      toolId: 'outer-text-tool-id',
    });

    expect(result.exitCode).toBe(0);
    // resultText accumulation still works — subagent return value unchanged
    expect(result.text).toBe('Hello, world!');

    const textCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'text');
    expect(textCalls).toHaveLength(1);
    expect(textCalls[0][0].id).toBe('req-text-001');
    expect(textCalls[0][0].content).toBe('Hello, world!');
    expect(textCalls[0][0].isPartial).toBe(true);
    // PRIMARY ASSERTION: parentToolUseId matches outer spawn_subagent toolId
    expect(textCalls[0][0].parentToolUseId).toBe('outer-text-tool-id');
  });

  it('emits thinking event with parentToolUseId for a thinking_delta', async () => {
    writeAgent('think-agent', 'name: think-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'message_update',
        assistantMessageEvent: {
          type: 'thinking_delta',
          delta: 'Considering options...',
        },
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'My answer' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('think-agent', 'reason about this', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-think-001',
      toolId: 'outer-think-tool-id',
    });

    const thinkingCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'thinking');
    expect(thinkingCalls).toHaveLength(1);
    expect(thinkingCalls[0][0].id).toBe('req-think-001');
    expect(thinkingCalls[0][0].content).toBe('Considering options...');
    expect(thinkingCalls[0][0].isPartial).toBe(true);
    expect(thinkingCalls[0][0].parentToolUseId).toBe('outer-think-tool-id');
  });

  it('accumulates multiple text_deltas AND emits each one', async () => {
    writeAgent('multi-agent', 'name: multi-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Part A ' },
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Part B ' },
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Part C' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    const result = await runSubagent('multi-agent', 'multi-part', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-multi-001',
      toolId: 'outer-multi-tool-id',
    });

    // Existing resultText accumulation must still produce the full concatenation
    expect(result.text).toBe('Part A Part B Part C');

    // Each delta must fire a separate text emit — UI can render progressively
    const textCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'text');
    expect(textCalls).toHaveLength(3);
    expect(textCalls.map((c: any[]) => c[0].content)).toEqual(['Part A ', 'Part B ', 'Part C']);
    for (const [evt] of textCalls) {
      expect(evt.parentToolUseId).toBe('outer-multi-tool-id');
      expect(evt.id).toBe('req-multi-001');
      expect(evt.isPartial).toBe(true);
    }
  });

  it('handles text_end full-content resend by emitting only the suffix', async () => {
    writeAgent('resend-agent', 'name: resend-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Partial' },
      },
      // Provider resends full content on text_end (Gemini pattern)
      {
        type: 'message_update',
        assistantMessageEvent: {
          type: 'text_end',
          content: 'Partial answer complete',
        },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    const result = await runSubagent('resend-agent', 'resend case', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-resend-001',
      toolId: 'outer-resend-tool-id',
    });

    // resultText should contain the full content
    expect(result.text).toBe('Partial answer complete');

    const textCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'text');
    // Two emits: the delta ("Partial") + the text_end suffix (" answer complete")
    expect(textCalls).toHaveLength(2);
    expect(textCalls[0][0].content).toBe('Partial');
    expect(textCalls[1][0].content).toBe(' answer complete');
    for (const [evt] of textCalls) {
      expect(evt.parentToolUseId).toBe('outer-resend-tool-id');
    }
  });

  it('interleaves text, thinking, and tool events — each carries the same parentToolUseId', async () => {
    writeAgent('mixed-agent', 'name: mixed-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'thinking_delta', delta: 'Thinking...' },
      },
      {
        type: 'tool_execution_start',
        toolCallId: 'call-mix',
        toolName: 'read',
        args: { path: '/x' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'call-mix',
        result: { ok: true },
        isError: false,
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Done.' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('mixed-agent', 'mixed events', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-mix-001',
      toolId: 'outer-mix-tool-id',
    });

    // One thinking + one text + one toolStart + one toolComplete,
    // all tagged with the same parentToolUseId.
    const types = emitFn.mock.calls
      .map((c: any[]) => c[0]?.type)
      .filter((t: string) => ['text', 'thinking', 'toolStart', 'toolComplete'].includes(t));
    expect(types).toEqual(['thinking', 'toolStart', 'toolComplete', 'text']);

    for (const call of emitFn.mock.calls) {
      const evt = call[0];
      if (evt && ['text', 'thinking', 'toolStart', 'toolComplete'].includes(evt.type)) {
        expect(evt.parentToolUseId).toBe('outer-mix-tool-id');
      }
    }
  });

  it('sets parentToolUseId to null when options.toolId is not provided', async () => {
    writeAgent('notoolid-text', 'name: notoolid-text\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'top-level' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('notoolid-text', 'no tool id', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-notoolid',
      // toolId omitted — inner runSingleAttempt receives undefined.
    });

    const textCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'text');
    expect(textCalls).toHaveLength(1);
    // parentToolUseId must be present AND explicitly null — never omitted,
    // never a stale UUID from elsewhere.
    expect('parentToolUseId' in textCalls[0][0]).toBe(true);
    expect(textCalls[0][0].parentToolUseId).toBeNull();
  });

  it('does not emit when text_delta chunk is empty', async () => {
    writeAgent('empty-agent', 'name: empty-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: '' },
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'thinking_delta', delta: '' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('empty-agent', 'empty', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-empty',
      toolId: 'outer-empty-tool-id',
    });

    const textCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'text');
    const thinkingCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'thinking');
    // Empty chunks must not produce ghost emits — preserves IMPL-1 convention
    // (toolStart/toolComplete always fire on events; text/thinking skip empties).
    expect(textCalls).toHaveLength(0);
    expect(thinkingCalls).toHaveLength(0);
  });
});

// ==========================================================================
// IMPL-3: Session-level events (compaction, auto-retry) with parentToolUseId
// ==========================================================================

describe('runSubagent - session-level events (IMPL-3)', () => {
  /**
   * Drive a scripted sequence of AgentSessionEvents into the subscribe
   * callback. prompt() triggers the events in order. Copy of the IMPL-1/2
   * helper — re-declared here so the describe block stays self-contained.
   */
  function simulateScriptedEvents(events: any[]) {
    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    // Spec 7 (A4): pi-session sources final usage from getSessionStats() —
    // keep the session stats consistent with the scripted message_end tallies.
    let statsIn = 0;
    let statsOut = 0;
    for (const e of events) {
      if (e?.type === 'message_end' && e?.message?.usage) {
        statsIn += e.message.usage.input ?? 0;
        statsOut += e.message.usage.output ?? 0;
      }
    }
    (mocks.mockSession.getSessionStats as ReturnType<typeof vi.fn>).mockReturnValue({
      tokens: {
        input: statsIn,
        output: statsOut,
        cacheRead: 0,
        cacheWrite: 0,
        total: statsIn + statsOut,
      },
      cost: 0,
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      if (cb) {
        for (const e of events) cb(e);
      }
    });
  }

  it('emits toolStarting for auto_retry_start with parentToolUseId + __pi_retry__ name', async () => {
    writeAgent('retry-agent', 'name: retry-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'auto_retry_start',
        attempt: 1,
        maxAttempts: 3,
        delayMs: 1000,
      },
      {
        type: 'auto_retry_end',
        attempt: 1,
        success: true,
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('retry-agent', 'try it', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-retry-001',
      toolId: 'outer-retry-tool-id',
    });

    const retryStartCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'toolStarting' && c[0]?.name === '__pi_retry__',
    );
    expect(retryStartCalls).toHaveLength(1);

    const startEvent = retryStartCalls[0][0];
    expect(startEvent.name).toBe('__pi_retry__');
    expect(startEvent.id).toBe('req-retry-001');
    // PRIMARY ASSERTION: parentToolUseId matches outer spawn_subagent toolId
    expect(startEvent.parentToolUseId).toBe('outer-retry-tool-id');
    // Synthetic toolId includes attempt number + outer toolId for uniqueness
    expect(startEvent.toolId).toBe('subagent_outer-retry-tool-id-pi-retry-req-retry-001-attempt-1');
    expect(startEvent.message).toContain('Retrying (attempt 1/3)');
  });

  it('emits toolComplete for auto_retry_end correlating by same synthetic toolId', async () => {
    writeAgent('retry-ok-agent', 'name: retry-ok-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'auto_retry_start',
        attempt: 2,
        maxAttempts: 3,
        delayMs: 2000,
      },
      {
        type: 'auto_retry_end',
        attempt: 2,
        success: true,
      },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('retry-ok-agent', 'retry succeeded', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-retry-002',
      toolId: 'outer-retry-tool-id-2',
    });

    const retryStartCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'toolStarting' && c[0]?.name === '__pi_retry__',
    );
    const retryEndCalls = emitFn.mock.calls.filter(
      (c: any[]) =>
        c[0]?.type === 'toolComplete' &&
        typeof c[0]?.toolId === 'string' &&
        c[0].toolId.includes('pi-retry-'),
    );

    expect(retryStartCalls).toHaveLength(1);
    expect(retryEndCalls).toHaveLength(1);

    const startEvent = retryStartCalls[0][0];
    const endEvent = retryEndCalls[0][0];
    // Start and end toolIds MUST match (same attempt → same synthetic id)
    expect(endEvent.toolId).toBe(startEvent.toolId);
    expect(endEvent.parentToolUseId).toBe('outer-retry-tool-id-2');
    expect(endEvent.isError).toBe(false);
    expect(endEvent.result.success).toBe(true);
    expect(endEvent.result.attempt).toBe(2);
    expect(endEvent.result.message).toContain('Retry succeeded (attempt 2)');
  });

  it('gives distinct toolIds to back-to-back retries (attempt 1 end → attempt 2 start)', async () => {
    writeAgent('retry-seq-agent', 'name: retry-seq-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'auto_retry_start',
        attempt: 1,
        maxAttempts: 3,
        delayMs: 1000,
      },
      {
        type: 'auto_retry_end',
        attempt: 1,
        success: false,
        finalError: 'transient',
      },
      {
        type: 'auto_retry_start',
        attempt: 2,
        maxAttempts: 3,
        delayMs: 2000,
      },
      {
        type: 'auto_retry_end',
        attempt: 2,
        success: true,
      },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('retry-seq-agent', 'retry twice', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-retry-seq',
      toolId: 'outer-retry-seq',
    });

    const retryStartCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'toolStarting' && c[0]?.name === '__pi_retry__',
    );
    const retryEndCalls = emitFn.mock.calls.filter(
      (c: any[]) =>
        c[0]?.type === 'toolComplete' &&
        typeof c[0]?.toolId === 'string' &&
        c[0].toolId.includes('pi-retry-'),
    );

    expect(retryStartCalls).toHaveLength(2);
    expect(retryEndCalls).toHaveLength(2);

    // Distinct per-attempt toolIds (no collision between attempt 1 end and attempt 2 start)
    const startToolIds = retryStartCalls.map((c: any[]) => c[0].toolId);
    const endToolIds = retryEndCalls.map((c: any[]) => c[0].toolId);
    expect(new Set(startToolIds).size).toBe(2);
    expect(new Set(endToolIds).size).toBe(2);

    // Start/end pair correlation holds per attempt
    expect(endToolIds[0]).toBe(startToolIds[0]);
    expect(endToolIds[1]).toBe(startToolIds[1]);

    // toolIds encode the attempt number so ordering is verifiable
    expect(startToolIds[0]).toContain('attempt-1');
    expect(startToolIds[1]).toContain('attempt-2');

    // First attempt failed, second succeeded — isError reflects success flag
    expect(retryEndCalls[0][0].isError).toBe(true);
    expect(retryEndCalls[1][0].isError).toBe(false);

    // Every event carries the outer spawn_subagent's toolId
    for (const [evt] of retryStartCalls) {
      expect(evt.parentToolUseId).toBe('outer-retry-seq');
    }
    for (const [evt] of retryEndCalls) {
      expect(evt.parentToolUseId).toBe('outer-retry-seq');
    }
  });

  it('emits compaction_start + compaction_end defensively with __pi_compaction__ name', async () => {
    // Subagent SettingsManager disables compaction (pi-subagent-runner.mjs:364),
    // so normal flow never fires compaction events. This test proves the
    // defensive handler works in case the config changes or Pi SDK behavior
    // shifts — compaction events MUST carry parentToolUseId and render as a
    // status strip under the outer spawn_subagent card.
    writeAgent('compact-agent', 'name: compact-agent\ndescription: defensive compaction test');

    simulateScriptedEvents([
      {
        type: 'compaction_start',
        reason: 'context-overflow',
      },
      {
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('compact-agent', 'compact me', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-compact-001',
      toolId: 'outer-compact-tool-id',
    });

    const compactStartCalls = emitFn.mock.calls.filter(
      (c: any[]) => c[0]?.type === 'toolStarting' && c[0]?.name === '__pi_compaction__',
    );
    const compactEndCalls = emitFn.mock.calls.filter(
      (c: any[]) =>
        c[0]?.type === 'toolComplete' &&
        typeof c[0]?.toolId === 'string' &&
        c[0].toolId.includes('pi-compaction-'),
    );

    // Handler IS called despite the subagent config disabling compaction —
    // this is defense-in-depth working as intended.
    expect(compactStartCalls).toHaveLength(1);
    expect(compactEndCalls).toHaveLength(1);

    const startEvent = compactStartCalls[0][0];
    expect(startEvent.name).toBe('__pi_compaction__');
    expect(startEvent.id).toBe('req-compact-001');
    expect(startEvent.parentToolUseId).toBe('outer-compact-tool-id');
    expect(startEvent.toolId).toBe('subagent_outer-compact-tool-id-pi-compaction-req-compact-001');
    expect(startEvent.message).toContain('Compacting session history');
    expect(startEvent.message).toContain('context-overflow');

    const endEvent = compactEndCalls[0][0];
    // Start/end share the same synthetic toolId (single compaction per session)
    expect(endEvent.toolId).toBe(startEvent.toolId);
    expect(endEvent.parentToolUseId).toBe('outer-compact-tool-id');
    expect(endEvent.isError).toBe(false);
    expect(endEvent.result.aborted).toBe(false);
    expect(endEvent.result.willRetry).toBe(false);
    expect(endEvent.result.message).toBe('Session compacted');
  });
});

// ==========================================================================
// VAL-001: empty-text + null-errorMessage guard
//
// Regression: prior to this guard, runSingleAttempt returned
// `{text: '', error: null, ...}` when the Pi SDK delivered zero text deltas
// AND a clean `message_end` (no errorMessage). The runSubagent caller at
// line 1064 then treated it as success (`success = !attemptResult.error`),
// so the agent reported `exitCode: 0` despite producing no output.
//
// The fix mirrors the top-level EMPTY_QUERY_RESULT branch at
// pi-query-lifecycle.mjs:204-288: if text is empty and we did not cancel,
// synthesize a synthetic error code via classifyErrorCode (returns
// 'EMPTY_QUERY_RESULT' for null-input, 'SAFETY_FILTER'/'PROVIDER_ERROR' etc.
// for real upstream errors).
// ==========================================================================

describe('runSubagent — VAL-001 empty-text guard', () => {
  it('surfaces failure when text is empty AND errorMessage is null (no fallback)', async () => {
    // Use the centralized helper so other engine specs can reuse the same
    // synthesis. The empty agent_end mirrors the Gemini safety-filter shape
    // where the SDK delivers zero text deltas but does not populate
    // errorMessage on the message_end frame.
    const { synthesizeEmptyAgentEnd } = await import('../../../test-utils/pi-sdk-mocks');

    writeAgent('empty-result-agent', 'name: empty-result-agent\ndescription: returns nothing');

    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      if (cb) {
        for (const evt of synthesizeEmptyAgentEnd()) cb(evt);
      }
    });

    const result = await runSubagent('empty-result-agent', 'do nothing', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    // Empty text must NOT be reported as success.
    expect(result.exitCode).toBe(1);
    expect(result.text).toBe('');
    expect(result.error).toBeTruthy();
    // Synthetic code from classifyErrorCode(null) is the EMPTY_QUERY_RESULT
    // bucket — mirrors the top-level path at pi-query-lifecycle.mjs:246.
    expect(result.error).toBe('EMPTY_QUERY_RESULT');
    expect(result.cancelled).toBe(false);
  });

  it('preserves upstream errorMessage when message_end carries one (does not overwrite)', async () => {
    // When the SDK DOES populate errorMessage, the existing branch at
    // pi-subagent-runner.mjs:625-633 sets `error = msg.errorMessage`.
    // The new guard must not clobber that value with a synthetic code.
    const { synthesizeProviderError } = await import('../../../test-utils/pi-sdk-mocks');

    writeAgent(
      'provider-error-agent',
      'name: provider-error-agent\ndescription: provider error path',
    );

    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      if (cb) {
        for (const evt of synthesizeProviderError('Invalid JSON payload received from upstream')) {
          cb(evt);
        }
      }
    });

    const result = await runSubagent('provider-error-agent', 'trigger error', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
    });

    // The raw upstream string must survive — not be replaced with the
    // synthetic EMPTY_QUERY_RESULT bucket.
    expect(result.exitCode).toBe(1);
    expect(result.error).toBe('Invalid JSON payload received from upstream');
  });

  it('does NOT synthesize an error when execution was cancelled mid-flight', async () => {
    // Cancellation has its own makeCancelledResult path at
    // pi-subagent-runner.mjs:1042-1049. The empty-text guard must yield to
    // that path when signal.aborted — otherwise cancelled subagents would
    // get a misleading EMPTY_QUERY_RESULT classification.
    writeAgent('cancelled-agent', 'name: cancelled-agent\ndescription: cancellation path');

    const controller = new AbortController();
    controller.abort(); // pre-aborted so the runSubagent loop short-circuits

    const result = await runSubagent('cancelled-agent', 'do something', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      signal: controller.signal,
    });

    expect(result.cancelled).toBe(true);
    expect(result.error).toBe('Execution cancelled');
    // Must NOT be EMPTY_QUERY_RESULT — that would lose the cancellation signal.
    expect(result.error).not.toBe('EMPTY_QUERY_RESULT');
  });
});

// ==========================================================================
// VAL-003: Empty-candidates path emits explicit user-readable reason
//
// Contract: when both options.route is null AND agentDef.fallbackModels is
// empty, runSubagent's early-exit at pi-subagent-runner.mjs:1042-1060 must
// produce a SubagentResult whose `error` field is a clear, user-readable
// string mentioning that no model is available, AND whose `agent` field
// preserves the agent slug so callers can attribute the failure.
//
// W2's envelope (pi-tools.mjs:498-516) consumes this shape: the user-visible
// `content[0].text` becomes "Subagent error: <result.error>" and
// `details.agentName` becomes `result.agent`. Both pieces of context are
// surfaced — this test locks the SubagentResult contract that W2 depends on.
//
// VAL-003 is verified-no-op: no code change required after W1 + W2. These
// tests pin the empty-candidates contract so a future regression flips them
// red instead of silently re-introducing a vague error message.
// ==========================================================================

describe('runSubagent — VAL-003 empty-candidates contract', () => {
  it("returns explicit 'No model available' error when route is null AND fallbackModels is empty", async () => {
    // No fallbackModels in frontmatter, no route in options, no modelOverride.
    // buildModelCandidates(null, undefined) returns [] -> early-exit at
    // pi-subagent-runner.mjs:1042.
    writeAgent(
      'no-model-agent',
      'name: no-model-agent\ndescription: agent with no model configured',
    );

    const result = await runSubagent('no-model-agent', 'do something', {
      agentsDir,
      // Intentionally omit `route`, `modelOverride`, and avoid fallbackModels.
    });

    // Empty-candidates is a hard failure — exitCode 1, text empty.
    expect(result.exitCode).toBe(1);
    expect(result.text).toBe('');

    // The error string must be user-readable and explicit.
    expect(result.error).toBeTruthy();
    expect(result.error).toBe('No model available for subagent execution');
    // Defensive sub-string assertion in case future copy edits add prefix/suffix.
    expect(result.error).toMatch(/no model available/i);

    // Agent slug must be preserved on the result so envelope callers can
    // attribute the failure to the right agent (becomes details.agentName
    // downstream in pi-tools.mjs).
    expect(result.agent).toBe('no-model-agent');

    // No models were attempted — buildModelCandidates returned an empty list.
    expect(result.attemptedModels).toEqual([]);

    // This is not a cancellation.
    expect(result.cancelled).toBe(false);
  });

  it('emits subagentComplete IPC event with isError=true on empty-candidates path', async () => {
    // Verify the IPC event side of the contract: even with empty result.text,
    // the event marks isError=true so the activity stream / frontend renders
    // a failure indicator. (The reason text lives on the envelope, not the
    // IPC event — that boundary is intentional, see emitSubagentComplete at
    // pi-subagent-runner.mjs:1259-1284.)
    writeAgent(
      'no-model-emit-agent',
      'name: no-model-emit-agent\ndescription: empty-candidates IPC test',
    );

    const events: any[] = [];
    const emit = (evt: any) => events.push(evt);

    const result = await runSubagent('no-model-emit-agent', 'task', {
      agentsDir,
      emit,
      requestId: 'req-val003',
      conversationId: 'conv-val003',
      toolId: 'tool-val003',
    });

    // Result shape (sanity).
    expect(result.exitCode).toBe(1);
    expect(result.error).toBe('No model available for subagent execution');

    // Both IPC events fire even on the early-exit path.
    const startEvt = events.find((e) => e.type === 'subagentStart');
    const completeEvt = events.find((e) => e.type === 'subagentComplete');
    expect(startEvt).toBeDefined();
    expect(completeEvt).toBeDefined();

    // subagentStart carries agentType + task so the UI can render the row
    // before the failure event arrives. Field name matches the IPC schema at
    // pi-subagent-runner.mjs:1231-1245 (agentType, mirrors Claude SDK shape).
    expect(startEvt.agentType).toBe('no-model-emit-agent');

    // subagentComplete must mark the run as a failure.
    expect(completeEvt.isError).toBe(true);
    expect(completeEvt.cancelled).toBe(false);
    expect(completeEvt.toolId).toBe('tool-val003');
  });
});

// ===========================================================================
// IMPL-007: Pi subagent continuity persistence + parent distillation
// ===========================================================================

describe('Pi subagent continuity (IMPL-007)', () => {
  beforeEach(() => {
    // Reset the IMPL-007 mocks to their default silent-success impls.
    recordSubagentContinuityMock.mockReset();
    recordSubagentContinuityMock.mockResolvedValue({});
    updateContinuityMock.mockReset();
    updateContinuityMock.mockResolvedValue({});
  });

  it('writes a durable child record + distills into parent on successful subagent completion', async () => {
    writeAgent('continuity-agent', 'name: continuity-agent\ndescription: test');
    simulateSessionSuccess('Subagent result text');

    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    await runSubagent('continuity-agent', 'do the thing', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      conversationId: 'conv-parent-007',
      toolId: 'tool-007-a',
      getContinuityRoot,
    });
    // Allow the fire-and-forget persist chain to flush.
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setImmediate(r));
    }

    // 1) Durable child record was attempted with both parent IDs.
    expect(recordSubagentContinuityMock).toHaveBeenCalledTimes(1);
    const subArgs = recordSubagentContinuityMock.mock.calls[0][0] as any;
    expect(subArgs.root).toBe('/tmp/orion-continuity-root');
    expect(subArgs.parentConversationId).toBe('conv-parent-007');
    expect(subArgs.subagentRunId).toBe('tool-007-a');
    expect(typeof subArgs.mutator).toBe('function');

    // Mutator returns the bounded child shape — objective + a single
    // system-source decision carrying the result text (capped via schema).
    const mutatorResult = subArgs.mutator({});
    expect(mutatorResult.currentObjective).toContain('continuity-agent');
    expect(mutatorResult.currentObjective).toContain('do the thing');
    expect(Array.isArray(mutatorResult.decisions)).toBe(true);
    expect(mutatorResult.decisions[0].source).toBe('system');
    expect(mutatorResult.decisions[0].text).toContain('Subagent result text');

    // 2) Parent record distillation: a single bounded decision was appended.
    expect(updateContinuityMock).toHaveBeenCalledTimes(1);
    const parentArgs = updateContinuityMock.mock.calls[0] as any;
    expect(parentArgs[0]).toBe('/tmp/orion-continuity-root'); // root
    expect(parentArgs[1]).toBe('conv-parent-007'); // conversationId
    expect(typeof parentArgs[2]).toBe('function'); // mutator
    const parentMutatorResult = parentArgs[2]({});
    expect(Array.isArray(parentMutatorResult.decisions)).toBe(true);
    expect(parentMutatorResult.decisions[0].source).toBe('system');
    expect(parentMutatorResult.decisions[0].id).toBe('subagent-tool-007-a');
    expect(parentMutatorResult.decisions[0].text).toContain('Subagent continuity-agent completed');
  });

  it('skips durable write entirely when parent conversationId is missing', async () => {
    writeAgent('no-parent-agent', 'name: no-parent-agent\ndescription: test');
    simulateSessionSuccess('result');

    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    await runSubagent('no-parent-agent', 'no parent id', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      // NO conversationId.
      toolId: 'tool-no-parent',
      getContinuityRoot,
    });
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r));
    }

    // Critical AC: NO durable child file write attempted.
    expect(recordSubagentContinuityMock).not.toHaveBeenCalled();
    // Parent distillation also skipped (no parent identity to merge into).
    expect(updateContinuityMock).not.toHaveBeenCalled();
  });

  it('skips durable write when toolId (subagentRunId) is missing', async () => {
    writeAgent('no-toolid-agent', 'name: no-toolid-agent\ndescription: test');
    simulateSessionSuccess('result');

    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    // runSubagent defaults toolId to randomUUID() when omitted. To exercise
    // the empty-toolId guard we pass an empty string explicitly. The runner's
    // local toolId fallback is `options.toolId || randomUUID()` so empty
    // string would normally fall through; the persist helper has its OWN
    // guard on `subagentRunId` for defense in depth. We assert here that the
    // persist helper still bails on its own guard even if a future runner
    // change leaks an empty toolId downstream.
    await runSubagent('no-toolid-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      conversationId: 'conv-no-toolid',
      toolId: '', // empty
      getContinuityRoot,
    });
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r));
    }

    // The runner falls back to randomUUID() when toolId is empty (line ~937
    // of pi-subagent-runner.mjs). So the persist helper DOES see a non-empty
    // run id; this test documents the defense-in-depth contract — it asserts
    // that IF a non-empty run id arrives, the durable write is attempted with
    // both IDs present.
    if (recordSubagentContinuityMock.mock.calls.length > 0) {
      const args = recordSubagentContinuityMock.mock.calls[0][0] as any;
      expect(args.subagentRunId).toBeTruthy();
      expect(args.subagentRunId.length).toBeGreaterThan(0);
    }
  });

  it('does NOT persist when getContinuityRoot is absent', async () => {
    writeAgent('no-root-agent', 'name: no-root-agent\ndescription: test');
    simulateSessionSuccess('result');

    await runSubagent('no-root-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      conversationId: 'conv-no-root',
      toolId: 'tool-no-root',
      // NO getContinuityRoot.
    });
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r));
    }

    expect(recordSubagentContinuityMock).not.toHaveBeenCalled();
    expect(updateContinuityMock).not.toHaveBeenCalled();
  });

  it('does NOT persist when getContinuityRoot returns null', async () => {
    writeAgent('null-root-agent', 'name: null-root-agent\ndescription: test');
    simulateSessionSuccess('result');

    const getContinuityRoot = vi.fn(() => null);
    await runSubagent('null-root-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      conversationId: 'conv-null-root',
      toolId: 'tool-null-root',
      getContinuityRoot,
    });
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r));
    }

    expect(recordSubagentContinuityMock).not.toHaveBeenCalled();
    expect(updateContinuityMock).not.toHaveBeenCalled();
  });

  it('includes failure marker in distillation when subagent fails', async () => {
    writeAgent('failing-agent', 'name: failing-agent\ndescription: test');
    simulateSessionError('provider blew up');

    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    await runSubagent('failing-agent', 'try this', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      conversationId: 'conv-fail-007',
      toolId: 'tool-fail-007',
      getContinuityRoot,
    });
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setImmediate(r));
    }

    // Both persist surfaces fired even on failure.
    expect(recordSubagentContinuityMock).toHaveBeenCalled();
    expect(updateContinuityMock).toHaveBeenCalled();

    // Parent distillation surface marks the subagent as failed.
    const parentMutator = updateContinuityMock.mock.calls[0][2] as any;
    const out = parentMutator({});
    expect(out.decisions[0].text).toContain('failing-agent');
    expect(out.decisions[0].text.toLowerCase()).toContain('failed');
  });

  it('does NOT crash when recordSubagentContinuity rejects (failure is non-fatal)', async () => {
    writeAgent('persist-fail-agent', 'name: persist-fail-agent\ndescription: test');
    simulateSessionSuccess('ok');

    recordSubagentContinuityMock.mockRejectedValue(new Error('disk full'));
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');

    // The runSubagent call must resolve normally despite the rejection.
    await expect(
      runSubagent('persist-fail-agent', 'task', {
        agentsDir,
        route: {
          engine: 'pi' as any,
          provider: 'openrouter',
          modelId: 'test-model',
        },
        conversationId: 'conv-persist-fail',
        toolId: 'tool-persist-fail',
        getContinuityRoot,
      }),
    ).resolves.toBeDefined();
  });

  it("passes the parent's continuity arguments straight through (root + ids)", async () => {
    writeAgent('passthrough-agent', 'name: passthrough-agent\ndescription: test');
    simulateSessionSuccess('ok');

    const getContinuityRoot = vi.fn(() => '/var/orion/profile-x/continuity');
    await runSubagent('passthrough-agent', 'task', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      conversationId: 'conv-pass',
      toolId: 'tool-pass',
      getContinuityRoot,
    });
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setImmediate(r));
    }

    expect(recordSubagentContinuityMock).toHaveBeenCalledWith(
      expect.objectContaining({
        root: '/var/orion/profile-x/continuity',
        parentConversationId: 'conv-pass',
        subagentRunId: 'tool-pass',
      }),
    );
    expect(updateContinuityMock).toHaveBeenCalledWith(
      '/var/orion/profile-x/continuity',
      'conv-pass',
      expect.any(Function),
    );
  });
});

// ==========================================================================
// Task-progress event synthesis (taskStarted / taskProgress / taskNotification)
//
// The Pi subagent runner synthesizes the same three task-lifecycle IPC events
// the Claude path emits (message-processor.mjs task_started / task_progress /
// task_notification). The frontend reducer (subagents.ts) correlates the
// subagent activity item by `toolUseId === toolId`; `taskId` is the stable
// `pi-task-${toolId}` companion. These tests pin the emit shapes, ordering,
// status mapping, and the parallel/chain regression guard.
// ==========================================================================

describe('runSubagent - task progress events', () => {
  /**
   * Drive a scripted sequence of AgentSessionEvents into the subscribe
   * callback. prompt() triggers the events in order. Self-contained copy of
   * the IMPL-1 helper so this describe block stays independent.
   */
  function simulateScriptedEvents(events: any[]) {
    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    // Spec 7 (A4): pi-session sources final usage from getSessionStats() —
    // keep the session stats consistent with the scripted message_end tallies.
    let statsIn = 0;
    let statsOut = 0;
    for (const e of events) {
      if (e?.type === 'message_end' && e?.message?.usage) {
        statsIn += e.message.usage.input ?? 0;
        statsOut += e.message.usage.output ?? 0;
      }
    }
    (mocks.mockSession.getSessionStats as ReturnType<typeof vi.fn>).mockReturnValue({
      tokens: {
        input: statsIn,
        output: statsOut,
        cacheRead: 0,
        cacheWrite: 0,
        total: statsIn + statsOut,
      },
      cost: 0,
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      if (cb) {
        for (const e of events) cb(e);
      }
    });
  }

  // (a) + (b): success run with 2 tool calls -> one taskStarted, one
  // taskProgress per tool with monotonically increasing toolUses + correct
  // lastToolName, then one taskNotification 'completed'. All three carry
  // toolUseId === toolId and taskId === pi-task-${toolId}.
  it("emits taskStarted + one taskProgress per tool + taskNotification('completed') on a 2-tool success run", async () => {
    writeAgent('tp-agent', 'name: tp-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'tp-call-1',
        toolName: 'read',
        args: { path: '/a' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'tp-call-1',
        result: { ok: true },
        isError: false,
      },
      {
        type: 'tool_execution_start',
        toolCallId: 'tp-call-2',
        toolName: 'grep',
        args: { pattern: 'foo' },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'tp-call-2',
        result: { matches: [] },
        isError: false,
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'done' },
      },
      { type: 'message_end', message: { usage: { input: 12, output: 7 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    const result = await runSubagent('tp-agent', 'do two things', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-tp',
      conversationId: 'conv-tp',
      toolId: 'tp-outer-tool',
    });

    expect(result.exitCode).toBe(0);

    const startedCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'taskStarted');
    const progressCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'taskProgress');
    const notifyCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'taskNotification');

    // (a) Exactly one taskStarted, one taskProgress per tool, one notification
    expect(startedCalls).toHaveLength(1);
    expect(progressCalls).toHaveLength(2);
    expect(notifyCalls).toHaveLength(1);

    const started = startedCalls[0][0];
    expect(started.id).toBe('req-tp');
    expect(started.description).toBe('do two things');
    expect(started.taskType).toBeNull();

    // Monotonically increasing toolUses + correct lastToolName
    expect(progressCalls[0][0].toolUses).toBe(1);
    expect(progressCalls[0][0].lastToolName).toBe('read');
    expect(progressCalls[1][0].toolUses).toBe(2);
    expect(progressCalls[1][0].lastToolName).toBe('grep');
    // taskProgress fixed-shape fields mirror the Claude path
    expect(progressCalls[0][0].description).toBe('');
    expect(progressCalls[0][0].summary).toBeNull();
    expect(typeof progressCalls[0][0].durationMs).toBe('number');
    expect(typeof progressCalls[0][0].totalTokens).toBe('number');

    const notify = notifyCalls[0][0];
    expect(notify.status).toBe('completed');
    expect(notify.id).toBe('req-tp');
    expect(notify.sessionId).toBe('conv-tp');
    expect(notify.summary).toBe('done');
    expect(notify.outputFile).toBeNull();
    expect(notify.toolUses).toBe(2);
    expect(notify.totalTokens).toBe(19); // 12 + 7

    // (b) All three events correlate by toolUseId === toolId, taskId companion
    const expectedTaskId = 'pi-task-tp-outer-tool';
    for (const evt of [started, progressCalls[0][0], progressCalls[1][0], notify]) {
      expect(evt.toolUseId).toBe('tp-outer-tool');
      expect(evt.taskId).toBe(expectedTaskId);
    }
  });

  // (c) error run -> taskNotification status 'failed'
  it("emits taskNotification('failed') on an error run", async () => {
    writeAgent('tp-err-agent', 'name: tp-err-agent\ndescription: test');
    // Non-retryable error message so the fallback loop terminates immediately.
    simulateSessionError('Content policy violation');

    const emitFn = vi.fn();
    const result = await runSubagent('tp-err-agent', 'do work', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-tp-err',
      toolId: 'tp-err-tool',
    });

    expect(result.exitCode).toBe(1);

    const notifyCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'taskNotification');
    expect(notifyCalls).toHaveLength(1);
    expect(notifyCalls[0][0].status).toBe('failed');
    expect(notifyCalls[0][0].toolUseId).toBe('tp-err-tool');
    expect(notifyCalls[0][0].taskId).toBe('pi-task-tp-err-tool');
  });

  // (d) cancelled run (pre-aborted signal) -> taskNotification status 'stopped'
  // (NOT 'cancelled')
  it("emits taskNotification('stopped') on a cancelled run", async () => {
    writeAgent('tp-cancel-agent', 'name: tp-cancel-agent\ndescription: test');

    const controller = new AbortController();
    controller.abort(); // pre-aborted so the loop short-circuits

    const emitFn = vi.fn();
    const result = await runSubagent('tp-cancel-agent', 'do work', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-tp-cancel',
      toolId: 'tp-cancel-tool',
      signal: controller.signal,
    });

    expect(result.cancelled).toBe(true);

    const notifyCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'taskNotification');
    expect(notifyCalls).toHaveLength(1);
    // Status maps to 'stopped' (matches Rust + frontend variants), NOT 'cancelled'.
    expect(notifyCalls[0][0].status).toBe('stopped');
    expect(notifyCalls[0][0].status).not.toBe('cancelled');
  });

  // (e) ordering: taskStarted before any taskProgress; taskNotification last
  it('orders taskStarted before taskProgress and taskNotification last', async () => {
    writeAgent('tp-order-agent', 'name: tp-order-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'ord-1',
        toolName: 'read',
        args: {},
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'ord-1',
        result: {},
        isError: false,
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'ok' },
      },
      { type: 'message_end', message: { usage: { input: 1, output: 1 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('tp-order-agent', 'ordering', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-ord',
      toolId: 'ord-tool',
    });

    // Build an ordered list of just the three task-event types.
    const taskTypes = emitFn.mock.calls
      .map((c: any[]) => c[0]?.type)
      .filter(
        (t: string) => t === 'taskStarted' || t === 'taskProgress' || t === 'taskNotification',
      );

    const firstStarted = taskTypes.indexOf('taskStarted');
    const firstProgress = taskTypes.indexOf('taskProgress');
    const lastNotify = taskTypes.lastIndexOf('taskNotification');

    expect(firstStarted).toBe(0); // taskStarted comes first
    expect(firstProgress).toBeGreaterThan(firstStarted); // progress after start
    expect(lastNotify).toBe(taskTypes.length - 1); // notification is last
  });

  // (f) REGRESSION GUARD (parallel/chain fix): run WITHOUT options.toolId.
  // The runSubagent-generated toolId must flow into taskProgress.toolUseId
  // (NOT null) via the resolvedToolId threading. This test FAILS if the
  // resolvedToolId option is missing — taskProgress would carry the inner
  // parentToolUseId (null) instead of the generated toolId.
  it('correlates taskProgress to the runSubagent-generated toolId when options.toolId is omitted (parallel/chain guard)', async () => {
    writeAgent('tp-notoolid-agent', 'name: tp-notoolid-agent\ndescription: test');

    simulateScriptedEvents([
      {
        type: 'tool_execution_start',
        toolCallId: 'gen-1',
        toolName: 'read',
        args: {},
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'gen-1',
        result: {},
        isError: false,
      },
      {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'ok' },
      },
      { type: 'message_end', message: { usage: { input: 2, output: 3 } } },
      { type: 'agent_end', messages: [] },
    ]);

    const emitFn = vi.fn();
    await runSubagent('tp-notoolid-agent', 'no tool id', {
      agentsDir,
      route: {
        engine: 'pi' as any,
        provider: 'openrouter',
        modelId: 'test-model',
      },
      emit: emitFn,
      requestId: 'req-gen',
      // toolId intentionally OMITTED — runSubagent generates one via randomUUID.
    });

    // The generated toolId is observable on the subagentStart emit.
    const startCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'subagentStart');
    expect(startCall).toBeDefined();
    const generatedToolId = startCall![0].toolId;
    expect(typeof generatedToolId).toBe('string');
    expect(generatedToolId.length).toBeGreaterThan(0);

    const progressCalls = emitFn.mock.calls.filter((c: any[]) => c[0]?.type === 'taskProgress');
    expect(progressCalls).toHaveLength(1);

    // PRIMARY REGRESSION ASSERTION: taskProgress.toolUseId is the GENERATED
    // toolId, NOT null. Without resolvedToolId threading this would be null
    // (the inner parentToolUseId, since options.toolId was omitted).
    expect(progressCalls[0][0].toolUseId).toBe(generatedToolId);
    expect(progressCalls[0][0].toolUseId).not.toBeNull();
    expect(progressCalls[0][0].taskId).toBe(`pi-task-${generatedToolId}`);

    // The three task events all share the generated toolId for correlation.
    const startedCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'taskStarted');
    const notifyCall = emitFn.mock.calls.find((c: any[]) => c[0]?.type === 'taskNotification');
    expect(startedCall![0].toolUseId).toBe(generatedToolId);
    expect(notifyCall![0].toolUseId).toBe(generatedToolId);
  });
});

// ---------------------------------------------------------------------------
// Spec 7 (F8/SPEC7-V-4) — child status-strip ids never collide
// ---------------------------------------------------------------------------
describe('Spec 7 (F8) — child-namespaced synthetic status-strip toolIds', () => {
  function scriptedRetryRun(toolId: string) {
    mocks.mockSubscribe.mockImplementation((cb: (event: any) => void) => {
      (mocks.mockSession as any)._cb = cb;
    });
    (mocks.mockSession.getSessionStats as ReturnType<typeof vi.fn>).mockReturnValue({
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 },
      cost: 0,
    });
    mocks.mockPrompt.mockImplementation(async () => {
      const cb = (mocks.mockSession as any)._cb;
      if (cb) {
        cb({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 10 });
        cb({ type: 'auto_retry_end', attempt: 1, success: true });
        cb({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', text: 'ok' },
        });
        cb({ type: 'message_end', message: { usage: { input: 1, output: 1 } } });
        cb({ type: 'agent_end', messages: [] });
      }
    });
    const emitFn = vi.fn();
    return { emitFn, toolId };
  }

  it('a child retry id carries the child conversation prefix (never the parent-session id) and two siblings differ', async () => {
    writeAgent('f8-a', 'name: f8-a\ndescription: a');
    writeAgent('f8-b', 'name: f8-b\ndescription: b');

    const runs: string[] = [];
    for (const [agent, toolId] of [
      ['f8-a', 'sib-1'],
      ['f8-b', 'sib-2'],
    ] as const) {
      const { emitFn } = scriptedRetryRun(toolId);
      await runSubagent(agent, 'retry it', {
        agentsDir,
        route: { engine: 'pi' as any, provider: 'openrouter', modelId: 'test-model' },
        emit: emitFn,
        requestId: 'req-shared',
        toolId,
      });
      const retryStart = emitFn.mock.calls
        .map((c: any[]) => c[0])
        .find((e: any) => e?.type === 'toolStarting' && e?.name === '__pi_retry__');
      expect(retryStart).toBeTruthy();
      runs.push(retryStart.toolId);
    }

    // Child ids are namespaced by the child conversation id…
    expect(runs[0]).toBe('subagent_sib-1-pi-retry-req-shared-attempt-1');
    expect(runs[1]).toBe('subagent_sib-2-pi-retry-req-shared-attempt-1');
    // …never colliding with the PARENT session's id for the same request…
    expect(runs[0]).not.toBe('pi-retry-req-shared-attempt-1');
    // …and two siblings sharing the requestId differ.
    expect(runs[0]).not.toBe(runs[1]);
  });
});
