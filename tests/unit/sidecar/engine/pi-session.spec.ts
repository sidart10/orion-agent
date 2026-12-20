/**
 * Pi Agent Session Tests
 *
 * Tests piAgentQuery() lifecycle: session creation, event translation,
 * dispose on success/error, and abort signal handling.
 *
 * @mariozechner packages live in src-tauri/sidecar/node_modules/.
 * We mock them via vi.hoisted() + vi.mock() with both bare specifiers
 * and absolute paths to handle all Vitest project configurations.
 */

import { tmpdir } from 'node:os';
import { mintBackgroundRunPolicyContext } from '../../../../src-tauri/sidecar/permissions/background-policy.mjs';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const toolDefinition = (name: string, description: string) => ({
    name,
    label: name,
    description,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: vi.fn(),
  });
  const mockDispose = vi.fn();
  const mockAbort = vi.fn().mockResolvedValue(undefined);
  const mockPrompt = vi.fn();
  const mockWaitForIdle = vi.fn().mockResolvedValue(undefined);
  const mockSubscribe = vi.fn();
  const mockGetSessionStats = vi.fn().mockReturnValue({
    tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
    cost: 0.003,
  });
  const mockAgentState = { systemPrompt: '' };
  const registeredToolsRef = { current: [] as any[] };
  const mockGetActiveToolNames = vi.fn(() => registeredToolsRef.current.map((tool) => tool.name));
  const mockGetAllTools = vi.fn(() =>
    registeredToolsRef.current.map((tool) => ({
      name: tool.name,
      sourceInfo: { source: 'sdk', path: `<sdk:${tool.name}>` },
    })),
  );
  const mockGetToolDefinition = vi.fn((name: string) =>
    registeredToolsRef.current.find((tool) => tool.name === name),
  );
  const mockSession = {
    dispose: mockDispose,
    abort: mockAbort,
    prompt: mockPrompt,
    waitForIdle: mockWaitForIdle,
    subscribe: mockSubscribe,
    getSessionStats: mockGetSessionStats,
    getActiveToolNames: mockGetActiveToolNames,
    getAllTools: mockGetAllTools,
    getToolDefinition: mockGetToolDefinition,
    agent: { state: mockAgentState },
  };
  const mockGetModel = vi.fn().mockReturnValue({ provider: 'google', modelId: 'gemini-2.5-pro' });
  const mockCreateAgentSession = vi.fn(async (options: any) => {
    registeredToolsRef.current = options.customTools || [];
    return { session: mockSession, extensionsResult: {} };
  });
  const mockInMemory = vi.fn().mockReturnValue({});
  const subscriberRef = { current: null as ((event: any) => void) | null };

  const mockResourceLoader = {
    reload: vi.fn().mockResolvedValue(undefined),
    getAgentsFiles: vi.fn().mockReturnValue({ agentsFiles: [] }),
    getSkills: vi.fn().mockReturnValue({ skills: [], diagnostics: [] }),
    getSystemPrompt: vi.fn().mockReturnValue(undefined),
    getAppendSystemPrompt: vi.fn().mockReturnValue([]),
    getExtensions: vi.fn().mockReturnValue({ extensions: [] }),
    getPrompts: vi.fn().mockReturnValue({ prompts: [], diagnostics: [] }),
    getThemes: vi.fn().mockReturnValue({ themes: [], diagnostics: [] }),
    extendResources: vi.fn(),
  };
  const MockDefaultResourceLoader = vi.fn().mockImplementation(function (this: any) {
    Object.assign(this, mockResourceLoader);
    return this;
  });

  const MockModelRegistry = {
    create: vi.fn().mockReturnValue({ find: vi.fn() }),
  };
  const MockAuthStorage = { create: vi.fn().mockReturnValue({}) };

  // Pi tool factories — each returns a cwd-bound ToolDefinition.
  // After IMPL-001 + IMPL-002, pi-session.mjs and pi-subagent-runner.mjs use these
  // factories instead of the legacy `codingTools` singleton.
  const mockCreateCodingTools = vi.fn((_cwd: string) => [
    toolDefinition('read', 'Read files'),
    toolDefinition('bash', 'Run commands'),
    toolDefinition('write', 'Write files'),
    toolDefinition('edit', 'Edit files'),
  ]);
  const mockCreateGrepTool = vi.fn((_cwd: string) => toolDefinition('grep', 'Search content'));
  const mockCreateFindTool = vi.fn((_cwd: string) => toolDefinition('find', 'Find files'));
  const mockCreateLsTool = vi.fn((_cwd: string) => toolDefinition('ls', 'List directory'));
  const mockCreateSandboxedPiTools = vi.fn().mockResolvedValue({
    tools: [
      toolDefinition('read', 'Read files'),
      toolDefinition('bash', 'Run commands'),
      toolDefinition('write', 'Write files'),
      toolDefinition('edit', 'Edit files'),
      toolDefinition('grep', 'Search content'),
      toolDefinition('find', 'Find files'),
      toolDefinition('ls', 'List directory'),
    ],
    sandboxActive: true,
  });

  // IMPL-004: SettingsManager.inMemory mock — returns a minimal fake manager.
  const mockSettingsInMemory = vi.fn((_opts?: unknown) => ({
    __settings: true,
  }));
  const mockCacheSession = vi.fn();

  const piCodingAgentFactory = () => ({
    createAgentSession: mockCreateAgentSession,
    DefaultResourceLoader: MockDefaultResourceLoader,
    // Legacy singleton kept as a no-op for any transitive consumer — production code
    // no longer imports it.
    codingTools: [],
    createCodingTools: mockCreateCodingTools,
    createGrepTool: mockCreateGrepTool,
    createFindTool: mockCreateFindTool,
    createLsTool: mockCreateLsTool,
    SessionManager: { inMemory: mockInMemory },
    SettingsManager: { inMemory: mockSettingsInMemory },
    ModelRegistry: MockModelRegistry,
    AuthStorage: MockAuthStorage,
  });

  const piAiFactory = () => ({
    getModel: mockGetModel,
  });

  return {
    mockDispose,
    mockAbort,
    mockPrompt,
    mockWaitForIdle,
    mockSubscribe,
    mockGetSessionStats,
    mockAgentState,
    registeredToolsRef,
    mockGetActiveToolNames,
    mockGetAllTools,
    mockGetToolDefinition,
    mockSession,
    mockGetModel,
    mockCreateAgentSession,
    mockInMemory,
    subscriberRef,
    piCodingAgentFactory,
    piAiFactory,
    MockDefaultResourceLoader,
    mockResourceLoader,
    mockCreateCodingTools,
    mockCreateGrepTool,
    mockCreateFindTool,
    mockCreateLsTool,
    mockCreateSandboxedPiTools,
    mockSettingsInMemory,
    mockCacheSession,
    toolDefinition,
  };
});

// Bare specifiers suffice: vitest.config.ts aliases the pi packages to a single
// physical copy, so test-side and sidecar-side resolution share one module id
// regardless of checkout location or node_modules provenance.
vi.mock('@earendil-works/pi-ai/compat', mocks.piAiFactory);
vi.mock('@earendil-works/pi-coding-agent', mocks.piCodingAgentFactory);

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  log: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-model-registry.mjs', () => ({
  getOrCreateModelRegistry: () => ({
    modelRegistry: { find: vi.fn().mockReturnValue(null) },
    authStorage: {},
  }),
  ORION_ANTHROPIC_PROVIDER: 'orion-anthropic',
  applyOrionAnthropicContextVariant: (model: unknown) => model,
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs', () => ({
  createOrResumeSession: vi.fn().mockReturnValue({}),
  disposeSession: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-hook-adapter.mjs', () => ({
  createOrionHookExtension: vi.fn().mockReturnValue(() => {}),
  loadHooksConfig: vi.fn().mockReturnValue({}),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs', () => ({
  createSandboxedPiTools: (...a: unknown[]) => mocks.mockCreateSandboxedPiTools(...(a as [])),
}));
// Spec 5 (M14): pi-session no longer imports pi-live-session-cache — the
// host's cacheHooks carry the cache callbacks through the call contract.
// mocks.mockCacheSession now backs cacheHooks.noteFreshSession.
// IMPL-007: pre-existing infra fix — pi-session.mjs statically imports
// openrouter-guard.mjs, which dynamically imports node:sqlite. Vite/Vitest
// tries to bundle node:sqlite under jsdom and fails. Stub the guard surface
// here so this spec can load. Real coverage for openrouter-guard lives in
// tests/unit/sidecar/engine/openrouter-guard.spec.ts (when fixed).
vi.mock('../../../../src-tauri/sidecar/engine/openrouter-guard.mjs', () => ({
  applyOpenRouterGuard: vi.fn((m: unknown) => m),
  readOpenRouterLockSlugs: vi.fn(async () => []),
}));
vi.mock('../../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  isPiProviderByok: vi.fn(() => false),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-skills-budget.mjs', () => ({
  createSkillsBudgetFilter: vi.fn().mockReturnValue((skills: any[]) => skills),
}));

// IMPL-007: continuity store mock — `recordCompactEvent` is dynamically
// imported by pi-session.mjs’s compaction_start / compaction_end handlers.
// Default impl resolves silently so existing tests (which don’t supply
// getContinuityRoot) stay unaffected. Tests in the IMPL-007 describe block
// at the bottom of this file reassign the impl per scenario.
const recordCompactEventMock = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<void>>(async () => undefined),
);
const recordCompactSummaryMock = vi.hoisted(() =>
  vi.fn<(...a: unknown[]) => Promise<void>>(async () => undefined),
);
vi.mock('../../../../src-tauri/sidecar/continuity/store.mjs', () => ({
  recordCompactEvent: (...a: unknown[]) => recordCompactEventMock(...(a as [])),
  recordCompactSummary: (...a: unknown[]) => recordCompactSummaryMock(...(a as [])),
}));

import {
  piAgentQuery,
  // Spec 7 (A2): compat re-export — the canonical home is pi-errors.mjs.
  classifyErrorCode as classifyErrorCodeCompat,
} from '../../../../src-tauri/sidecar/engine/pi-session.mjs';
// Spec 7 (A2/M11): classifyErrorCode moved into the pi-errors leaf.
import { classifyErrorCode } from '../../../../src-tauri/sidecar/engine/pi-errors.mjs';

describe('piAgentQuery', () => {
  const makeParams = () => ({
    route: {
      engine: 'pi' as const,
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    },
    prompt: 'Read the file src/index.ts',
    emit: vi.fn(),
    requestId: 'req_test_001',
    cwd: '/tmp/test-project',
    effort: 'high',
  });

  let params: ReturnType<typeof makeParams>;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ORION_CODEX_LIVE_SMOKE;
    delete process.env.ORION_CONTAIN_CODEX;
    params = makeParams();
    mocks.subscriberRef.current = null;
    mocks.mockAgentState.systemPrompt = '';
    mocks.registeredToolsRef.current = [];

    mocks.mockGetModel.mockReturnValue({
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    });
    mocks.mockCreateAgentSession.mockImplementation(async (options: any) => {
      mocks.registeredToolsRef.current = options.customTools || [];
      return { session: mocks.mockSession, extensionsResult: {} };
    });
    mocks.mockCreateSandboxedPiTools.mockResolvedValue({
      tools: [
        mocks.toolDefinition('read', 'Read files'),
        mocks.toolDefinition('bash', 'Run commands'),
        mocks.toolDefinition('write', 'Write files'),
        mocks.toolDefinition('edit', 'Edit files'),
        mocks.toolDefinition('grep', 'Search content'),
        mocks.toolDefinition('find', 'Find files'),
        mocks.toolDefinition('ls', 'List directory'),
      ],
      sandboxActive: true,
    });
    mocks.mockInMemory.mockReturnValue({});
    mocks.MockDefaultResourceLoader.mockImplementation(function (this: any) {
      Object.assign(this, mocks.mockResourceLoader);
      return this;
    });
    mocks.mockResourceLoader.reload.mockResolvedValue(undefined);
    mocks.mockResourceLoader.getAgentsFiles.mockReturnValue({
      agentsFiles: [],
    });

    mocks.mockSubscribe.mockImplementation((listener: any) => {
      mocks.subscriberRef.current = listener;
      return () => {
        mocks.subscriberRef.current = null;
      };
    });

    mocks.mockPrompt.mockImplementation(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text: 'Hello' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    mocks.mockWaitForIdle.mockResolvedValue(undefined);
  });

  describe('session creation', () => {
    it('uses the explicit policy project binding rather than the session cwd as a write root', async () => {
      const projectPath = '/trusted/user-project';
      await piAgentQuery({ ...params, runPolicyContext: { projectPath, sandboxProjectRoot: projectPath } });
      expect(mocks.mockCreateSandboxedPiTools).toHaveBeenCalledWith(
        expect.objectContaining({ projectRoot: projectPath }),
      );
    });

    it('does not grant a real background policy fallback write access to its runtime cwd', async () => {
      const runPolicyContext = mintBackgroundRunPolicyContext({ containmentRoot: tmpdir(), entrypoint: 'cron' });
      await piAgentQuery({ ...params, runPolicyContext });
      expect(mocks.mockCreateSandboxedPiTools).toHaveBeenCalledWith(
        expect.objectContaining({ projectRoot: null }),
      );
    });

    it('does not promote an unbound session cwd to a project write root', async () => {
      await piAgentQuery(params);
      expect(mocks.mockCreateSandboxedPiTools).toHaveBeenCalledWith(
        expect.objectContaining({ projectRoot: null }),
      );
    });

    it('rejects contained Codex routes before model or session construction', async () => {
      process.env.ORION_CONTAIN_CODEX = '1';
      const result = await piAgentQuery({
        ...params,
        route: {
          engine: 'pi' as const,
          provider: 'openai-codex',
          modelId: 'gpt-5.4',
        },
      });

      expect(mocks.mockGetModel).not.toHaveBeenCalled();
      expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
      expect(params.emit).toHaveBeenCalledWith({
        type: 'error',
        id: 'req_test_001',
        code: 'CODEX_ROUTE_CONTAINED',
        message: expect.stringContaining('temporarily unavailable'),
        recoverable: false,
      });
      expect(result).toMatchObject({
        errorCode: 'CODEX_ROUTE_CONTAINED',
        usage: null,
        cost: null,
      });
    });

    it('allows the explicit exact-candidate Codex live-smoke override', async () => {
      process.env.ORION_CONTAIN_CODEX = '1';
      process.env.ORION_CODEX_LIVE_SMOKE = '1';
      await piAgentQuery({
        ...params,
        route: {
          engine: 'pi' as const,
          provider: 'openai-codex',
          modelId: 'gpt-5.4',
        },
      });

      expect(mocks.mockGetModel).toHaveBeenCalledWith('openai-codex', 'gpt-5.4');
      expect(mocks.mockCreateAgentSession).toHaveBeenCalledOnce();
    });

    it('calls createAgentSession with correct cwd, tools, and resourceLoader', async () => {
      await piAgentQuery(params);
      expect(mocks.mockCreateAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: '/tmp/test-project',
          tools: ['read', 'bash', 'write', 'edit', 'grep', 'find', 'ls'],
          customTools: expect.arrayContaining([
            expect.objectContaining({ name: 'read' }),
            expect.objectContaining({ name: 'bash' }),
            expect.objectContaining({ name: 'write' }),
            expect.objectContaining({ name: 'edit' }),
            expect.objectContaining({ name: 'grep' }),
            expect.objectContaining({ name: 'find' }),
            expect.objectContaining({ name: 'ls' }),
          ]),
          resourceLoader: mocks.mockResourceLoader,
        }),
      );
    });

    it('passes model from getModel()', async () => {
      await piAgentQuery(params);
      expect(mocks.mockGetModel).toHaveBeenCalledWith('google', 'gemini-2.5-pro');
    });

    it('uses SessionManager.inMemory()', async () => {
      await piAgentQuery(params);
      expect(mocks.mockInMemory).toHaveBeenCalled();
    });

    it('Spec 7 (F1/B3): the REAL fresh path returns runtimeSessionId from the persistent session manager', async () => {
      // The block-scope regression made this a swallowed ReferenceError —
      // only a REAL-return assertion on the fresh persistent path locks it
      // (a mocked-piAgentQuery test cannot).
      const sessionManagerModule =
        await import('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs');
      (sessionManagerModule.createOrResumeSession as ReturnType<typeof vi.fn>)
        .mockClear()
        .mockReturnValue({ getSessionId: () => 'real-id' });
      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv_f1_runtime_identity',
      });
      expect(sessionManagerModule.createOrResumeSession).toHaveBeenCalled();
      expect(result.runtimeSessionId).toBe('real-id');
      (sessionManagerModule.createOrResumeSession as ReturnType<typeof vi.fn>).mockReturnValue({});
    });

    it('validates project-switch preflight before prompt dispatch and durably resolves immediately after prompt completion', async () => {
      const order: string[] = [];
      const preflight = vi.fn((accepted: boolean) => {
        order.push(`preflight:${accepted}`);
        return true;
      });
      const promptResolved = vi.fn(() => {
        order.push('promptResolved');
        return true;
      });
      mocks.mockPrompt.mockImplementationOnce(async () => {
        order.push('prompt');
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });

      await piAgentQuery({
        ...params,
        conversationId: 'conv_project_switch_seed',
        projectSwitchPreflightResult: preflight,
        projectSwitchPromptResolved: promptResolved,
      } as any);

      expect(order).toEqual(['preflight:true', 'prompt', 'promptResolved']);
      expect(preflight).toHaveBeenCalledTimes(1);
      expect(promptResolved).toHaveBeenCalledTimes(1);
      expect(mocks.mockPrompt).toHaveBeenCalledTimes(1);
    });

    it('releases the pending project-switch attempt when session setup fails before preflight acceptance', async () => {
      const releaseBeforeAcceptance = vi.fn(() => false);
      const sessionManagerModule =
        await import('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs');
      (sessionManagerModule.createOrResumeSession as ReturnType<typeof vi.fn>)
        .mockImplementationOnce(() => {
          throw new Error('setup failed');
        });

      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv_project_switch_setup_fail',
        projectSwitchReleaseBeforeAcceptance: releaseBeforeAcceptance,
      } as any);

      expect(releaseBeforeAcceptance).toHaveBeenCalledWith('pi_session_error');
      expect(result.errorCode).toBe('PI_SESSION_STALE');
      (sessionManagerModule.createOrResumeSession as ReturnType<typeof vi.fn>).mockReturnValue({});
    });

    it('releases the pending project-switch attempt when preflight refuses acceptance synchronously', async () => {
      const preflight = vi.fn(() => false);
      const releaseBeforeAcceptance = vi.fn(() => false);

      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv_project_switch_preflight_false',
        projectSwitchPreflightResult: preflight,
        projectSwitchReleaseBeforeAcceptance: releaseBeforeAcceptance,
      } as any);

      expect(preflight).toHaveBeenCalledWith(true);
      expect(mocks.mockPrompt).not.toHaveBeenCalled();
      expect(releaseBeforeAcceptance).toHaveBeenCalledWith('pi_session_error');
      expect(result.errorCode).toBe('PI_SESSION_STALE');
    });

    it('releases the pending project-switch attempt when preflight throws before acceptance', async () => {
      const releaseBeforeAcceptance = vi.fn(() => false);
      const preflight = vi.fn(() => {
        throw new Error('preflight exploded');
      });

      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv_project_switch_preflight_throw',
        projectSwitchPreflightResult: preflight,
        projectSwitchReleaseBeforeAcceptance: releaseBeforeAcceptance,
      } as any);

      expect(preflight).toHaveBeenCalledWith(true);
      expect(mocks.mockPrompt).not.toHaveBeenCalled();
      expect(releaseBeforeAcceptance).toHaveBeenCalledWith('pi_session_error');
      expect(result.errorCode).toBe('PI_SESSION_ERROR');
    });

    it('releases the project-switch attempt when the prompt throws synchronously before prompt resolution', async () => {
      const preflight = vi.fn(() => true);
      const releaseBeforeAcceptance = vi.fn(() => false);
      const promptResolved = vi.fn(() => true);
      mocks.mockPrompt.mockImplementationOnce(() => {
        throw new Error('prompt exploded synchronously');
      });

      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv_project_switch_prompt_sync_throw',
        projectSwitchPreflightResult: preflight,
        projectSwitchPromptResolved: promptResolved,
        projectSwitchReleaseBeforeAcceptance: releaseBeforeAcceptance,
      } as any);

      expect(preflight).toHaveBeenCalledWith(true);
      expect(promptResolved).not.toHaveBeenCalled();
      expect(releaseBeforeAcceptance).toHaveBeenCalledWith('pi_session_error');
      expect(result.errorCode).toBe('PI_SESSION_ERROR');
    });

    it('releases the project-switch attempt when the prompt rejects before prompt resolution', async () => {
      const preflight = vi.fn(() => true);
      const releaseBeforeAcceptance = vi.fn(() => false);
      const promptResolved = vi.fn(() => true);
      mocks.mockPrompt.mockImplementationOnce(async () => {
        throw new Error('prompt exploded');
      });

      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv_project_switch_prompt_throw',
        projectSwitchPreflightResult: preflight,
        projectSwitchPromptResolved: promptResolved,
        projectSwitchReleaseBeforeAcceptance: releaseBeforeAcceptance,
      } as any);

      expect(preflight).toHaveBeenCalledWith(true);
      expect(promptResolved).not.toHaveBeenCalled();
      expect(releaseBeforeAcceptance).toHaveBeenCalledWith('pi_session_error');
      expect(result.errorCode).toBe('PI_SESSION_ERROR');
    });

    it('does not release the project-switch attempt after prompt resolution when the turn is later cancelled', async () => {
      const controller = new AbortController();
      const preflight = vi.fn(() => true);
      const releaseBeforeAcceptance = vi.fn(() => false);
      const promptResolved = vi.fn(() => true);
      mocks.mockPrompt.mockImplementationOnce(async () => {
        controller.abort();
        await new Promise((resolveAbort) => setTimeout(resolveAbort, 10));
      });

      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv_project_switch_cancelled',
        abortSignal: controller.signal,
        projectSwitchPreflightResult: preflight,
        projectSwitchPromptResolved: promptResolved,
        projectSwitchReleaseBeforeAcceptance: releaseBeforeAcceptance,
      } as any);

      expect(preflight).toHaveBeenCalledWith(true);
      expect(promptResolved).toHaveBeenCalledTimes(1);
      expect(releaseBeforeAcceptance).not.toHaveBeenCalled();
      expect(result.cancelled).toBe(true);
    });

    it("Spec 7 (A3/M2): sessionPersistence 'memory' forces the in-memory home even WITH a conversationId", async () => {
      const sessionManagerModule =
        await import('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs');
      (sessionManagerModule.createOrResumeSession as ReturnType<typeof vi.fn>).mockClear();
      await piAgentQuery({
        ...params,
        conversationId: 'subagent_m2',
        sessionType: 'subagent',
        sessionPersistence: 'memory',
      });
      // Children never write {appData}/pi-sessions/ — the persistent
      // session-manager path must not even be consulted.
      expect(sessionManagerModule.createOrResumeSession).not.toHaveBeenCalled();
      expect(mocks.mockInMemory).toHaveBeenCalled();
    });

    it('Spec 7 (A3/M3): baseToolsOverride replaces the inline sandbox construction', async () => {
      const override = [
        {
          name: 'read',
          description: 'runner-built child read wrapper',
          parameters: { type: 'object', properties: {} },
          execute: vi.fn(),
        },
      ];
      await piAgentQuery({ ...params, baseToolsOverride: override });
      expect(mocks.mockCreateSandboxedPiTools).not.toHaveBeenCalled();
      const options = mocks.mockCreateAgentSession.mock.calls[0][0];
      expect(options.tools).toEqual(['read']);
    });

    it('passes custom tools', async () => {
      const ct = {
        name: 'knowledge_search',
        label: 'KS',
        description: 'Search',
        parameters: {},
        execute: vi.fn(),
      };
      await piAgentQuery({ ...params, customTools: [ct] });
      const options = mocks.mockCreateAgentSession.mock.calls[0][0];
      expect(options.tools).toEqual([
        'read',
        'bash',
        'write',
        'edit',
        'grep',
        'find',
        'ls',
        'knowledge_search',
      ]);
      expect(options.customTools.at(-1)).toBe(ct);
    });

    it('falls back to process.cwd() when cwd not provided', async () => {
      await piAgentQuery({ ...params, cwd: undefined });
      expect(mocks.mockCreateAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: process.cwd() }),
      );
    });

    it("toolProfile 'none' skips sandbox base-tool construction entirely (Spec 5 M20)", async () => {
      await piAgentQuery({ ...params, toolProfile: 'none', customTools: [] });
      expect(mocks.mockCreateSandboxedPiTools).not.toHaveBeenCalled();
      const options = mocks.mockCreateAgentSession.mock.calls[0][0];
      expect(options.tools).toEqual([]);
    });

    it('a host-provided settingsManager reaches createAgentSession as the SAME instance (Spec 5 shared-SettingsManager seam)', async () => {
      const shared = { __sharedSettings: true };
      await piAgentQuery({ ...params, settingsManager: shared });
      expect(mocks.mockCreateAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({ settingsManager: shared }),
      );
      // The inline SettingsManager.inMemory fallback is NOT built.
      expect(mocks.mockSettingsInMemory).not.toHaveBeenCalled();
    });

    // ─── Spec 6 (A4): runtimePackage seam — M13 + M9 ───
    // The legacy (runtimePackage: null) branch above stays VERBATIM; these
    // tests cover the package branch only (locked spec EXTENDED, Contract 8).
    describe('runtimePackage seam (Spec 6 M13/M9)', () => {
      const makeRuntimePackage = () => {
        const packageLoader = {
          reload: vi.fn().mockResolvedValue(undefined),
          getAgentsFiles: vi.fn().mockReturnValue({ agentsFiles: [] }),
          getSkills: vi.fn().mockReturnValue({ skills: [], diagnostics: [] }),
        };
        const extensionDef = {
          name: 'mcp__orion__query_para',
          description: 'package-registered proxy tool',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ content: [] }),
        };
        return {
          loader: packageLoader,
          settingsManager: { __packageSettings: true },
          extensionToolDefs: [extensionDef],
          extensionDef,
        };
      };

      const withExtensionRegistration = (rp: ReturnType<typeof makeRuntimePackage>) => {
        mocks.mockCreateAgentSession.mockImplementation(async (options: any) => {
          // Pi registers base+custom AND the package extension tools.
          mocks.registeredToolsRef.current = [
            ...(options.customTools || []),
            ...rp.extensionToolDefs,
          ];
          return { session: mocks.mockSession, extensionsResult: {} };
        });
      };

      it('uses the provided PRE-LOADED loader — no inline DefaultResourceLoader, no bare reload, shared settingsManager (M13)', async () => {
        const rp = makeRuntimePackage();
        withExtensionRegistration(rp);
        await piAgentQuery({ ...params, runtimePackage: rp } as any);
        expect(mocks.MockDefaultResourceLoader).not.toHaveBeenCalled();
        // The host already loaded via loadOrionRuntimePackage (mutex +
        // frozen context); pi-session must NEVER call a bare reload.
        expect(rp.loader.reload).not.toHaveBeenCalled();
        expect(mocks.mockCreateAgentSession).toHaveBeenCalledWith(
          expect.objectContaining({
            resourceLoader: rp.loader,
            settingsManager: rp.settingsManager,
          }),
        );
        expect(mocks.mockSettingsInMemory).not.toHaveBeenCalled();
      });

      it('registers NO inline Orion hook factory — the package extension is the single hook home (M9)', async () => {
        const rp = makeRuntimePackage();
        withExtensionRegistration(rp);
        const { createOrionHookExtension } =
          await import('../../../../src-tauri/sidecar/engine/pi-hook-adapter.mjs');
        await piAgentQuery({ ...params, runtimePackage: rp } as any);
        expect(createOrionHookExtension).not.toHaveBeenCalled();
      });

      it('extends the registration assert + cached metadata with the package extension tools', async () => {
        const rp = makeRuntimePackage();
        withExtensionRegistration(rp);
        mocks.mockCacheSession.mockReturnValue(true);
        await piAgentQuery({
          ...params,
          conversationId: 'conv-package-registration',
          runtimePackage: rp,
          cacheHooks: { noteFreshSession: mocks.mockCacheSession },
        } as any);
        const [, metadata] = mocks.mockCacheSession.mock.calls[0];
        expect(metadata.toolRegistration.expectedActiveToolNames).toContain(
          'mcp__orion__query_para',
        );
        // Definition identity: the SINK's guard-wrapped object (M4 leg 4).
        expect(metadata.toolRegistration.definitionByName.get('mcp__orion__query_para')).toBe(
          rp.extensionDef,
        );
      });

      it('fails closed with PI_TOOL_SURFACE_MISMATCH when the session lacks the package tools', async () => {
        const rp = makeRuntimePackage();
        // Session registers ONLY base+custom — the extension tools never
        // arrived (partial cutover shape). The assert must throw.
        const result = await piAgentQuery({ ...params, runtimePackage: rp } as any);
        expect(result?.errorCode).toBe('PI_TOOL_SURFACE_MISMATCH');
        expect(mocks.mockDispose).toHaveBeenCalled();
      });
    });

    it("hookProfile 'none' registers no Orion hook extension (Spec 5 M20)", async () => {
      const { createOrionHookExtension } =
        await import('../../../../src-tauri/sidecar/engine/pi-hook-adapter.mjs');
      await piAgentQuery({ ...params, hookProfile: 'none' });
      expect(createOrionHookExtension).not.toHaveBeenCalled();
      const loaderOptions = (mocks.MockDefaultResourceLoader as any).mock.calls[0][0];
      expect(loaderOptions.extensionFactories).toEqual([]);
    });

    it('asserts before caching and retains the exact registration contract', async () => {
      const sessionRef = { current: null as any };
      const runPolicyContext = Object.freeze({ policyIdentity: 'policy-ctx-1' });
      const turnBinding = Object.freeze({ getRequestId: () => 'request-1' });

      mocks.mockCacheSession.mockReturnValue(true);
      await piAgentQuery({
        ...params,
        conversationId: 'conv-registration',
        sessionRef,
        runPolicyContext,
        turnBinding,
        cacheHooks: { noteFreshSession: mocks.mockCacheSession },
      });

      expect(mocks.mockCacheSession).toHaveBeenCalledOnce();
      const [cachedSession, metadata] = mocks.mockCacheSession.mock.calls[0];
      const options = mocks.mockCreateAgentSession.mock.calls[0][0];
      expect(metadata.conversationId).toBe('conv-registration');
      expect(cachedSession).toBe(mocks.mockSession);
      expect(metadata.toolRegistration).toMatchObject({
        contractVersion: 1,
        expectedActiveToolNames: options.tools,
        fingerprint: expect.stringMatching(/^pi-tool-registration\/v1\/[a-f0-9]{64}$/),
      });
      expect(metadata.toolRegistration.definitionByName.get('read')).toBe(options.customTools[0]);
      expect(metadata.runPolicyIdentity).toBe(runPolicyContext.policyIdentity);
      expect(metadata.turnBinding).toBe(turnBinding);
      expect(sessionRef.current).toBe(mocks.mockSession);
    });

    it('disposes and reports a sanitized mismatch before cache/sessionRef/modelChange', async () => {
      mocks.mockGetActiveToolNames.mockReturnValueOnce([]);
      const sessionRef = { current: null as any };

      const result = await piAgentQuery({
        ...params,
        conversationId: 'conv-mismatch',
        sessionRef,
      });

      expect(mocks.mockDispose).toHaveBeenCalledOnce();
      expect(mocks.mockCacheSession).not.toHaveBeenCalled();
      expect(sessionRef.current).toBeNull();
      expect(params.emit).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'modelChange' }),
      );
      expect(params.emit).toHaveBeenCalledWith({
        type: 'error',
        id: 'req_test_001',
        code: 'PI_TOOL_SURFACE_MISMATCH',
        message: 'Pi tool surface initialization failed.',
        recoverable: false,
        diagnostic: {
          registrationVersion: 1,
          stage: 'pi-session:fresh',
          route: 'google/gemini-2.5-pro',
          apiFamily: null,
          expectedToolCount: 7,
          registeredToolCount: 7,
          activeToolCount: 0,
          sdkToolCount: 7,
          toolNameFingerprint: expect.stringMatching(/^pi-tool-registration\/v1\/[a-f0-9]{64}$/),
          toolNames: ['read', 'bash', 'write', 'edit', 'grep', 'find', 'ls'],
          cacheReuse: false,
        },
      });
      expect(result).toMatchObject({
        error: 'Pi tool surface initialization failed.',
        errorCode: 'PI_TOOL_SURFACE_MISMATCH',
        diagnostic: {
          registrationVersion: 1,
          expectedToolCount: 7,
          activeToolCount: 0,
          cacheReuse: false,
        },
      });
    });
  });

  describe('event emission (Rust SidecarEvent contract)', () => {
    it('emits text events with content+isPartial (Rust ::Text shape)', async () => {
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'text',
          id: 'req_test_001',
          content: 'Hello',
          isPartial: true,
        }),
      );
    });

    it('emits thinking events with content+isPartial (Rust ::Thinking shape)', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'message_update',
          assistantMessageEvent: { type: 'thinking_delta', text: 'Hmm...' },
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'thinking',
          content: 'Hmm...',
          isPartial: true,
        }),
      );
    });

    it('emits toolStart with toolId+name+input (Rust ::ToolStart shape)', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'tool_execution_start',
          toolCallId: 'tc_42',
          toolName: 'bash',
          args: { command: 'ls' },
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'toolStart',
          toolId: 'tc_42',
          name: 'bash',
          input: { command: 'ls' },
        }),
      );
    });

    it('emits toolComplete with toolId+result+isError (Rust ::ToolComplete shape)', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: 'tc_42',
          toolName: 'bash',
          result: { exitCode: 0 },
          isError: false,
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'toolComplete',
          toolId: 'tc_42',
          result: { exitCode: 0 },
          isError: false,
        }),
      );
    });

    it('correlates toolStart and toolComplete with matching toolId (IMPL-026)', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        // Simulate a full tool lifecycle: start → end with same toolCallId
        mocks.subscriberRef.current?.({
          type: 'tool_execution_start',
          toolCallId: 'tc_corr_1',
          toolName: 'read',
          args: { file: 'foo.ts' },
        });
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: 'tc_corr_1',
          toolName: 'read',
          result: 'file contents',
          isError: false,
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });
      await piAgentQuery(params);
      const starts = params.emit.mock.calls.filter((c: any) => c[0].type === 'toolStart');
      const completes = params.emit.mock.calls.filter((c: any) => c[0].type === 'toolComplete');
      expect(starts).toHaveLength(1);
      expect(completes).toHaveLength(1);
      expect(starts[0][0].toolId).toBe(completes[0][0].toolId);
    });

    it('waits for SDK idle and returns a tool completion delivered after agent_end', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'tool_execution_start',
          toolCallId: 'tc_late',
          toolName: 'read',
          args: { path: '/tmp/late.txt' },
        });
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [{ role: 'assistant', content: [], stopReason: 'stop' }],
        });
      });
      mocks.mockWaitForIdle.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: 'tc_late',
          toolName: 'read',
          result: { ok: true },
          isError: false,
        });
      });

      const result = await piAgentQuery(params);
      const events = params.emit.mock.calls.map((call: any[]) => call[0]);

      expect(mocks.mockWaitForIdle).toHaveBeenCalledTimes(1);
      expect(events.filter((event: any) => event.type === 'toolComplete')).toEqual([
        expect.objectContaining({ toolId: 'tc_late', result: { ok: true } }),
      ]);
      expect(result.terminalToolSummaries).toEqual([
        {
          name: 'read',
          input: { path: '/tmp/late.txt' },
          result: { ok: true },
          isError: false,
        },
      ]);
    });

    it('correlates multiple concurrent tool calls with distinct toolIds (IMPL-026)', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        // Two tools start before either finishes (interleaved)
        mocks.subscriberRef.current?.({
          type: 'tool_execution_start',
          toolCallId: 'tc_a',
          toolName: 'read',
          args: {},
        });
        mocks.subscriberRef.current?.({
          type: 'tool_execution_start',
          toolCallId: 'tc_b',
          toolName: 'bash',
          args: {},
        });
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: 'tc_a',
          toolName: 'read',
          result: 'a',
          isError: false,
        });
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: 'tc_b',
          toolName: 'bash',
          result: 'b',
          isError: false,
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });
      await piAgentQuery(params);
      const starts = params.emit.mock.calls.filter((c: any) => c[0].type === 'toolStart');
      const completes = params.emit.mock.calls.filter((c: any) => c[0].type === 'toolComplete');
      expect(starts).toHaveLength(2);
      expect(completes).toHaveLength(2);
      // Each start matches its corresponding complete
      expect(starts[0][0].toolId).toBe(completes[0][0].toolId);
      expect(starts[1][0].toolId).toBe(completes[1][0].toolId);
      // The two tool chains have different IDs
      expect(starts[0][0].toolId).not.toBe(starts[1][0].toolId);
    });

    it('generates stable fallback toolId when toolCallId is empty (IMPL-026)', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        // Empty toolCallId — should get a deterministic fallback, not Date.now()
        mocks.subscriberRef.current?.({
          type: 'tool_execution_start',
          toolCallId: '',
          toolName: 'bash',
          args: {},
        });
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: '',
          toolName: 'bash',
          result: 'ok',
          isError: false,
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });
      await piAgentQuery(params);
      const starts = params.emit.mock.calls.filter((c: any) => c[0].type === 'toolStart');
      const completes = params.emit.mock.calls.filter((c: any) => c[0].type === 'toolComplete');
      expect(starts).toHaveLength(1);
      expect(completes).toHaveLength(1);
      // Fallback ID should be deterministic (includes requestId)
      expect(starts[0][0].toolId).toContain('pi-tool-');
      expect(starts[0][0].toolId).toBe(completes[0][0].toolId);
    });

    it('emits toolComplete with isError: true for failed tools', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: 'tc_err',
          toolName: 'bash',
          result: {},
          isError: true,
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'toolComplete',
          toolId: 'tc_err',
          isError: true,
        }),
      );
    });
  });

  describe('result data', () => {
    it('returns accumulated text and engine metadata', async () => {
      const r = await piAgentQuery(params);
      expect(r.text).toBe('Hello');
      expect(r.engine).toBe('pi-agent');
      expect(r.provider).toBe('google');
      expect(r.modelId).toBe('gemini-2.5-pro');
      expect(r.cancelled).toBe(false);
    });

    it('returns usage from session stats', async () => {
      const r = await piAgentQuery(params);
      expect(r.usage).toEqual({ inputTokens: 100, outputTokens: 50 });
    });

    it('returns cost from session stats', async () => {
      const r = await piAgentQuery(params);
      expect(r.cost).toEqual({ totalUsd: 0.003 });
    });

    it('returns null cost when stats cost is null', async () => {
      mocks.mockGetSessionStats.mockReturnValueOnce({
        tokens: { input: 10, output: 5 },
        cost: null,
      });
      const r = await piAgentQuery(params);
      expect(r.cost).toBeNull();
    });
  });

  describe('dispose lifecycle (CRITICAL)', () => {
    it('disposes session on success', async () => {
      await piAgentQuery(params);
      expect(mocks.mockDispose).toHaveBeenCalledTimes(1);
    });

    it('disposes session when prompt() throws', async () => {
      mocks.mockPrompt.mockRejectedValueOnce(new Error('Prompt failed'));
      const r = await piAgentQuery(params);
      expect(mocks.mockDispose).toHaveBeenCalledTimes(1);
      expect(r.error).toContain('Prompt failed');
    });

    it('does not dispose when createAgentSession fails', async () => {
      mocks.mockCreateAgentSession.mockRejectedValueOnce(new Error('Init failed'));
      await piAgentQuery(params);
      expect(mocks.mockDispose).not.toHaveBeenCalled();
    });
  });

  describe('error handling', () => {
    it('returns error result when createAgentSession fails', async () => {
      mocks.mockCreateAgentSession.mockRejectedValueOnce(new Error('Session init failed'));
      const r = await piAgentQuery(params);
      expect(r.error).toContain('Session init failed');
      expect(r.engine).toBe('pi-agent');
    });

    it('emits error event on failure', async () => {
      mocks.mockPrompt.mockRejectedValueOnce(new Error('Network error'));
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          code: 'PI_SESSION_ERROR',
          message: 'Network error',
          recoverable: false,
        }),
      );
    });

    it('preserves accumulated text on mid-stream error', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', text: 'Partial' },
        });
        throw new Error('Mid-stream');
      });
      const r = await piAgentQuery(params);
      expect(r.text).toBe('Partial');
      expect(r.error).toContain('Mid-stream');
    });
  });

  describe('orion-anthropic unresolved-route guard (F4, Spec 8 fix round)', () => {
    it('fails typed PI_MODEL_UNRESOLVED — never createAgentSession(model: undefined) substitution', async () => {
      // Registry find() is mocked null and the whole fallback chain is forced
      // dry (getModel -> undefined; orion-anthropic is in no extra-model map).
      // Pre-guard, this fell through to createAgentSession with model:
      // undefined and pi-coding-agent's findInitialModel silently substituted
      // another authed provider's default model.
      mocks.mockGetModel.mockReturnValue(undefined);
      const r = await piAgentQuery({
        ...params,
        route: {
          engine: 'pi' as const,
          provider: 'orion-anthropic',
          modelId: 'claude-sonnet-4-6',
        },
      });
      expect(r.errorCode).toBe('PI_MODEL_UNRESOLVED');
      expect(r.error).toMatch(/orion-anthropic/);
      expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'error', code: 'PI_MODEL_UNRESOLVED' }),
      );
    });

    it('a non-internal provider that resolves nothing keeps its pre-existing fallthrough', async () => {
      mocks.mockGetModel.mockReturnValue(undefined);
      const r = await piAgentQuery(params); // google route
      expect(mocks.mockCreateAgentSession).toHaveBeenCalled();
      expect(r.errorCode ?? null).not.toBe('PI_MODEL_UNRESOLVED');
    });
  });

  describe('abort signal', () => {
    it('calls session.abort() when aborted during prompt', async () => {
      const controller = new AbortController();
      mocks.mockPrompt.mockImplementationOnce(async () => {
        controller.abort();
        await new Promise((r) => setTimeout(r, 10));
      });
      await piAgentQuery({ ...params, abortSignal: controller.signal });
      expect(mocks.mockAbort).toHaveBeenCalled();
      expect(mocks.mockDispose).toHaveBeenCalledTimes(1);
    });
  });

  describe('system prompt via ResourceLoader', () => {
    it('creates DefaultResourceLoader with systemPromptOverride', async () => {
      await piAgentQuery({ ...params, orionSystemPrompt: 'Be helpful.' });
      expect(mocks.MockDefaultResourceLoader).toHaveBeenCalledTimes(1);
      const opts = mocks.MockDefaultResourceLoader.mock.calls[0][0];
      expect(opts.systemPromptOverride).toBeTypeOf('function');
      expect(opts.systemPromptOverride()).toBe('Be helpful.');
    });

    it('passes resourceLoader to createAgentSession', async () => {
      await piAgentQuery({ ...params, orionSystemPrompt: 'Test' });
      expect(mocks.mockCreateAgentSession).toHaveBeenCalledWith(
        expect.objectContaining({ resourceLoader: mocks.mockResourceLoader }),
      );
    });

    it('passes skillsPaths as additionalSkillPaths', async () => {
      const skillsPaths = ['/orion/prompts/skills', '/vault/.orion/skills'];
      await piAgentQuery({ ...params, skillsPaths, orionSystemPrompt: 'Test' });
      const opts = mocks.MockDefaultResourceLoader.mock.calls[0][0];
      expect(opts.additionalSkillPaths).toEqual(skillsPaths);
    });

    it('sets noExtensions, noThemes, noPromptTemplates', async () => {
      await piAgentQuery({ ...params, orionSystemPrompt: 'Test' });
      const opts = mocks.MockDefaultResourceLoader.mock.calls[0][0];
      expect(opts.noExtensions).toBe(true);
      expect(opts.noThemes).toBe(true);
      expect(opts.noPromptTemplates).toBe(true);
    });

    it('passes extensionFactories with Orion hook extension (IMPL-3.5)', async () => {
      await piAgentQuery({ ...params, orionSystemPrompt: 'Test' });
      const opts = mocks.MockDefaultResourceLoader.mock.calls[0][0];
      expect(opts.extensionFactories).toBeDefined();
      expect(opts.extensionFactories).toHaveLength(1);
      expect(typeof opts.extensionFactories[0]).toBe('function');
    });

    it('controls context files via agentsFilesOverride', async () => {
      await piAgentQuery({ ...params, orionSystemPrompt: 'Test' });
      const opts = mocks.MockDefaultResourceLoader.mock.calls[0][0];
      expect(opts.agentsFilesOverride).toBeTypeOf('function');
      const result = opts.agentsFilesOverride();
      expect(result).toHaveProperty('agentsFiles');
    });
  });

  describe('capability restrictions (C2 fix)', () => {
    it('filters out bash tool when code_execution_mode is disabled', async () => {
      await piAgentQuery({
        ...params,
        capabilities: { code_execution_mode: 'disabled' },
      });
      const sessionCall = mocks.mockCreateAgentSession.mock.calls[0][0];
      const toolNames = sessionCall.tools;
      expect(toolNames).not.toContain('bash');
    });

    it('filters out write/edit tools when file_edit_mode is read_only', async () => {
      await piAgentQuery({
        ...params,
        capabilities: { file_edit_mode: 'read_only' },
      });
      const sessionCall = mocks.mockCreateAgentSession.mock.calls[0][0];
      const toolNames = sessionCall.tools;
      expect(toolNames).not.toContain('write');
      expect(toolNames).not.toContain('edit');
      expect(toolNames).toContain('read');
    });

    it('fails closed on unnamed sandbox tool entries after applying filters', async () => {
      mocks.mockCreateSandboxedPiTools.mockResolvedValueOnce({
        tools: [
          mocks.toolDefinition('read', 'Read files'),
          null,
          { description: 'Missing name' },
          mocks.toolDefinition('bash', 'Run commands'),
          mocks.toolDefinition('write', 'Write files'),
        ],
        sandboxActive: true,
      });

      await piAgentQuery({
        ...params,
        capabilities: {
          code_execution_mode: 'disabled',
          file_edit_mode: 'read_only',
        },
      });

      expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          code: 'PI_TOOL_REGISTRATION_INVALID',
        }),
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Regression: text recovery fallback (2026-04-23)
  //
  // Guards against the EMPTY_QUERY_RESULT sentinel firing when the final
  // AssistantMessage.content DOES contain text that the streaming subscriber
  // missed. See pi-session.mjs:~979 for the recovery logic.
  //
  // Three scenarios covered:
  //   1. Stream race — text_delta never fires but final message has text
  //   2. Multiple text blocks — concatenated in order
  //   3. Genuinely empty — no text anywhere, recovery declines gracefully
  // ─────────────────────────────────────────────────────────────────────────
  describe('text recovery fallback (final-message walk)', () => {
    it('recovers text from final AssistantMessage.content when stream missed it', async () => {
      // Simulate the race: agent_end fires with messages carrying TextContent
      // but NO text_delta/text_end ever reached the subscriber.
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            { role: 'user', content: 'hey' },
            {
              role: 'assistant',
              stopReason: 'stop',
              content: [{ type: 'text', text: 'Hello there — how can I help?' }],
            },
          ],
        });
      });

      const result = await piAgentQuery(params);

      // A text event must have been emitted so the UI renders the recovered content.
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'text',
          id: 'req_test_001',
          content: 'Hello there — how can I help?',
          isPartial: true,
        }),
      );
      // The returned result must carry the recovered text so the
      // EMPTY_QUERY_RESULT sentinel upstream doesn't fire.
      expect(result?.text).toBe('Hello there — how can I help?');
    });

    it('concatenates multiple TextContent blocks in order', async () => {
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'stop',
              content: [
                { type: 'thinking', thinking: 'internal reasoning' },
                { type: 'text', text: 'First. ' },
                { type: 'text', text: 'Second.' },
              ],
            },
          ],
        });
      });

      const result = await piAgentQuery(params);
      expect(result?.text).toBe('First. Second.');
    });

    it('does NOT recover when streaming already produced text (no-op path)', async () => {
      // Normal happy-path: text_delta fires AND final message has text.
      // Accumulated text should win; recovery should NOT fire.
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: 'Streamed' },
        });
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'stop',
              content: [{ type: 'text', text: 'Streamed' }],
            },
          ],
        });
      });

      const result = await piAgentQuery(params);
      expect(result?.text).toBe('Streamed');
      // Only ONE text event (from the text_delta), not a second recovery emission.
      const textEmits = (params.emit as any).mock.calls.filter((c: any[]) => c[0]?.type === 'text');
      expect(textEmits).toHaveLength(1);
    });

    it('leaves result.text empty when final message has no text blocks', async () => {
      // Thinking-only or tool-only response: recovery must decline gracefully
      // so the EMPTY_QUERY_RESULT sentinel fires normally upstream.
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'stop',
              content: [{ type: 'thinking', thinking: 'thought but did not answer' }],
            },
          ],
        });
      });

      const result = await piAgentQuery(params);
      expect(result?.text).toBe('');
      // No text event should be emitted when recovery fails.
      const textEmits = (params.emit as any).mock.calls.filter((c: any[]) => c[0]?.type === 'text');
      expect(textEmits).toHaveLength(0);
    });

    it('skips recovery when abortSignal was fired (user cancelled)', async () => {
      const controller = new AbortController();
      mocks.mockPrompt.mockImplementation(async () => {
        controller.abort();
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'aborted',
              content: [{ type: 'text', text: 'half-formed response' }],
            },
          ],
        });
      });

      const result = await piAgentQuery({
        ...params,
        abortSignal: controller.signal,
      });
      // Do not recover text on a user-cancelled turn — it would confuse the UI
      // which already transitioned to cancelled state.
      expect(result?.text).toBe('');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Regression: ISS-20260424-001 Tier 1 — provider error surfacing
  //
  // Every Pi provider (google, xai, openai, groq, mistral, openrouter, zai)
  // captures the real upstream API error on `AssistantMessage.errorMessage`
  // when the provider-side stream catches. Before this fix, pi-session.mjs
  // dropped those fields and we emitted a generic "no visible response"
  // banner with zero actionable information. pi-session must now propagate
  // `errorMessage` and `errorCode` onto the returned sessionResult so
  // pi-query-lifecycle can forward them on the error event to the frontend.
  // ─────────────────────────────────────────────────────────────────────────
  describe('provider error propagation (ISS-20260424-001 Tier 1)', () => {
    it('carries errorMessage from final AssistantMessage + classifies errorCode into PROVIDER_ERROR bucket', async () => {
      const upstreamError =
        'Invalid JSON payload received. Unknown name "$ref" at \'tools[0].function_declarations[3].parameters\'';
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'error',
              content: [],
              errorMessage: upstreamError,
              // ISS-20260424-001: Pi's AssistantMessage type has no errorCode
              // field. Classifier regex-buckets the raw errorMessage instead;
              // 'Invalid JSON ...' matches no keyword → PROVIDER_ERROR bucket.
              errorCode: 'INVALID_ARGUMENT',
            },
          ],
        });
      });

      const result = await piAgentQuery(params);

      expect(result?.errorMessage).toBe(upstreamError);
      expect(result?.errorCode).toBe('PROVIDER_ERROR');
      // Still empty text (there was no recoverable content) — downstream
      // pi-query-lifecycle will emit the error event using errorMessage.
      expect(result?.text).toBe('');
      expect(result?.piStopReason).toBe('error');
    });

    it('leaves errorMessage + errorCode null on happy path (provider populated neither)', async () => {
      // Happy path — streaming produces text, provider never set errorMessage.
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: 'Hello' },
        });
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'stop',
              content: [{ type: 'text', text: 'Hello' }],
              // No errorMessage / errorCode on happy-path messages.
            },
          ],
        });
      });

      const result = await piAgentQuery(params);

      expect(result?.errorMessage).toBeNull();
      expect(result?.errorCode).toBeNull();
      expect(result?.text).toBe('Hello');
    });

    it('tolerates errorMessage without errorCode (not all providers set both)', async () => {
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'error',
              content: [],
              errorMessage: 'Connection reset by peer',
              // errorCode intentionally omitted — provider didn't populate it.
            },
          ],
        });
      });

      const result = await piAgentQuery(params);
      expect(result?.errorMessage).toBe('Connection reset by peer');
      // D1 classifier falls through unknown strings to PROVIDER_ERROR (previously
      // this read `lastMsg.errorCode` which was always null).
      expect(result?.errorCode).toBe('PROVIDER_ERROR');
    });

    it('classifies errorMessage into AUTH_ERROR on auth-related strings', async () => {
      mocks.mockPrompt.mockImplementation(async () => {
        mocks.subscriberRef.current?.({
          type: 'agent_end',
          messages: [
            {
              role: 'assistant',
              stopReason: 'error',
              content: [],
              errorMessage: 'Invalid API key provided',
            },
          ],
        });
      });

      const result = await piAgentQuery(params);
      expect(result?.errorMessage).toBe('Invalid API key provided');
      expect(result?.errorCode).toBe('AUTH_ERROR');
    });
  });

  // ISS-20260424-001 (Tier 1, D1) — classifyErrorCode regex buckets.
  describe('classifyErrorCode (ISS-20260424-001 Tier 1, D1)', () => {
    it('returns AUTH_ERROR for auth-related strings', () => {
      expect(classifyErrorCode('Invalid API key')).toBe('AUTH_ERROR');
      expect(classifyErrorCode('unauthorized request')).toBe('AUTH_ERROR');
      expect(classifyErrorCode('no auth header provided')).toBe('AUTH_ERROR');
      expect(classifyErrorCode('Invalid credential detected')).toBe('AUTH_ERROR');
    });

    it('returns SAFETY_FILTER for safety/policy strings', () => {
      expect(classifyErrorCode('Response blocked by safety filter')).toBe('SAFETY_FILTER');
      expect(classifyErrorCode('Content policy violation')).toBe('SAFETY_FILTER');
      expect(classifyErrorCode('request was BLOCKED due to policy')).toBe('SAFETY_FILTER');
    });

    it('returns RATE_LIMIT for quota / rate-limit strings', () => {
      expect(classifyErrorCode('Rate limit exceeded')).toBe('RATE_LIMIT');
      expect(classifyErrorCode('Quota exceeded: try again later')).toBe('RATE_LIMIT');
      expect(classifyErrorCode('Too many requests')).toBe('RATE_LIMIT');
    });

    it('returns PROVIDER_ERROR for any other non-empty string', () => {
      expect(classifyErrorCode('Gemini: internal error 500')).toBe('PROVIDER_ERROR');
      expect(classifyErrorCode('Invalid JSON payload received')).toBe('PROVIDER_ERROR');
      expect(classifyErrorCode('Connection reset by peer')).toBe('PROVIDER_ERROR');
    });

    it('returns null for null / undefined / empty-string input', () => {
      expect(classifyErrorCode(null)).toBeNull();
      expect(classifyErrorCode(undefined)).toBeNull();
      expect(classifyErrorCode('')).toBeNull();
    });

    it('Spec 7 (A2): pi-session re-exports the pi-errors implementation (same function)', () => {
      expect(classifyErrorCodeCompat).toBe(classifyErrorCode);
    });
  });
});

describe('piAgentQuery — VAL-B1/B2 streaming usage + context tokens', () => {
  const makeParams = () => ({
    route: {
      engine: 'pi' as const,
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    },
    prompt: 'test prompt',
    emit: vi.fn(),
    requestId: 'req_B1_001',
    cwd: '/tmp/test-project',
    effort: 'high',
  });

  let params: ReturnType<typeof makeParams>;

  beforeEach(() => {
    vi.clearAllMocks();
    params = makeParams();
    mocks.subscriberRef.current = null;
    mocks.mockAgentState.systemPrompt = '';

    mocks.mockGetModel.mockReturnValue({
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    });
    mocks.mockCreateAgentSession.mockImplementation(async (options: any) => {
      mocks.registeredToolsRef.current = options.customTools || [];
      return { session: mocks.mockSession, extensionsResult: {} };
    });
    mocks.mockInMemory.mockReturnValue({});
    mocks.MockDefaultResourceLoader.mockImplementation(function (this: any) {
      Object.assign(this, mocks.mockResourceLoader);
      return this;
    });
    mocks.mockResourceLoader.reload.mockResolvedValue(undefined);
    mocks.mockResourceLoader.getAgentsFiles.mockReturnValue({
      agentsFiles: [],
    });

    mocks.mockSubscribe.mockImplementation((listener: any) => {
      mocks.subscriberRef.current = listener;
      return () => {
        mocks.subscriberRef.current = null;
      };
    });
    // Reset getSessionStats to the default values for each test
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
      cost: 0.003,
    });
  });

  it('emits usageUpdate at message_end with outputTokens delta', async () => {
    mocks.mockPrompt.mockImplementationOnce(async () => {
      // Fire message_end with an assistant message; the subscriber should
      // emit usageUpdate from session.getSessionStats().
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: 'hello',
        },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    await piAgentQuery(params);

    const usageCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'usageUpdate');
    expect(usageCalls.length).toBeGreaterThanOrEqual(1);
    // First-turn: prePromptStats is null, so delta = post.output - 0 = 50.
    expect(usageCalls[0]).toMatchObject({
      type: 'usageUpdate',
      id: 'req_B1_001',
      outputTokens: 50,
    });
  });

  it('emits contextTokens at message_end with inputTokens', async () => {
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'hi' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    await piAgentQuery(params);

    const contextCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'contextTokens');
    expect(contextCalls.length).toBeGreaterThanOrEqual(1);
    expect(contextCalls[0]).toMatchObject({
      type: 'contextTokens',
      id: 'req_B1_001',
      inputTokens: 100,
    });
  });

  it('emits contextTokens as current-window occupancy (contextUsage.tokens), NOT the uncached input slice', async () => {
    // pi-context-gauge-undercount fix: when getSessionStats() reports the
    // library's contextUsage occupancy, the gauge must emit that absolute
    // value (cached system prompt + skills + tool defs + history) instead of
    // the uncached `tokens.input` slice.
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
      contextUsage: { tokens: 50000, contextWindow: 1000000, percent: 5 },
      cost: 0.001,
    });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'hi' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    await piAgentQuery(params);

    const contextCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'contextTokens');
    expect(contextCalls.length).toBeGreaterThanOrEqual(1);
    // Occupancy (50000), NOT the uncached input slice (10).
    expect(contextCalls[0].inputTokens).toBe(50000);
  });

  it('falls back to tokens.input for contextTokens when contextUsage is absent/null', async () => {
    // No contextUsage (e.g. no model resolved, or immediately post-compaction
    // where contextUsage.tokens is null) — the gauge must still advance using
    // the uncached input slice rather than going blank.
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
      contextUsage: { tokens: null, contextWindow: 1000000, percent: 0 },
      cost: 0.003,
    });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'hi' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    await piAgentQuery(params);

    const contextCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'contextTokens');
    expect(contextCalls.length).toBeGreaterThanOrEqual(1);
    // Fallback to tokens.input (100) since contextUsage.tokens is null.
    expect(contextCalls[0].inputTokens).toBe(100);
  });

  it('does NOT emit contextTokens when inputTokens is 0 (matches Claude SDK)', async () => {
    // Override stats so input = 0 — should suppress contextTokens emit.
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 0, output: 10, cacheRead: 0, cacheWrite: 0, total: 10 },
      cost: 0,
    });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: '' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    await piAgentQuery(params);

    const contextCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'contextTokens');
    expect(contextCalls).toHaveLength(0);
  });

  it('does NOT emit usageUpdate when outputTokens delta is 0', async () => {
    // Override stats so output = 0 — delta against (null) pre is 0, so
    // the emit should be suppressed.
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 50, output: 0, cacheRead: 0, cacheWrite: 0, total: 50 },
      cost: 0,
    });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: '' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    await piAgentQuery(params);

    const usageCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'usageUpdate');
    expect(usageCalls).toHaveLength(0);
  });

  it('emits usageUpdate + contextTokens once per message_end (multi-turn tool-using agent)', async () => {
    // Simulate two message_end events (tool-loop pattern). Each one returns
    // a different cumulative stat snapshot to model real Pi accounting.
    mocks.mockGetSessionStats
      .mockReturnValueOnce({ tokens: { input: 100, output: 50 }, cost: 0.001 }) // first message_end
      .mockReturnValueOnce({ tokens: { input: 200, output: 120 }, cost: 0.002 }) // second message_end
      .mockReturnValue({ tokens: { input: 200, output: 120 }, cost: 0.002 }); // final accounting
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'first' },
      });
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'second' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
    await piAgentQuery(params);

    const usageCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'usageUpdate');
    const contextCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'contextTokens');

    expect(usageCalls).toHaveLength(2);
    expect(contextCalls).toHaveLength(2);
    expect(usageCalls[0].outputTokens).toBe(50);
    expect(usageCalls[1].outputTokens).toBe(120);
    expect(contextCalls[0].inputTokens).toBe(100);
    expect(contextCalls[1].inputTokens).toBe(200);
  });
});

describe('piAgentQuery — VAL-B3 toolProgress synthesis', () => {
  const makeParams = () => ({
    route: {
      engine: 'pi' as const,
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    },
    prompt: 'test',
    emit: vi.fn(),
    requestId: 'req_B3_001',
    cwd: '/tmp/test-project',
    effort: 'high',
  });

  let params: ReturnType<typeof makeParams>;

  beforeEach(() => {
    vi.clearAllMocks();
    params = makeParams();
    mocks.subscriberRef.current = null;
    mocks.mockAgentState.systemPrompt = '';

    mocks.mockGetModel.mockReturnValue({
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    });
    mocks.mockCreateAgentSession.mockImplementation(async (options: any) => {
      mocks.registeredToolsRef.current = options.customTools || [];
      return { session: mocks.mockSession, extensionsResult: {} };
    });
    mocks.mockInMemory.mockReturnValue({});
    mocks.MockDefaultResourceLoader.mockImplementation(function (this: any) {
      Object.assign(this, mocks.mockResourceLoader);
      return this;
    });
    mocks.mockResourceLoader.reload.mockResolvedValue(undefined);
    mocks.mockResourceLoader.getAgentsFiles.mockReturnValue({
      agentsFiles: [],
    });
    mocks.mockSubscribe.mockImplementation((listener: any) => {
      mocks.subscriberRef.current = listener;
      return () => {
        mocks.subscriberRef.current = null;
      };
    });
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
      cost: 0.003,
    });
  });

  afterEach(() => {
    // Restore real timers between tests so vi.useFakeTimers in one test
    // doesn't bleed into the next.
    vi.useRealTimers();
  });

  it('emits toolProgress every 1s while tool is running (fake timers)', async () => {
    vi.useFakeTimers();
    // Resolve the agent_end via a small deferred so the test can advance timers
    // BEFORE the lifecycle finishes.
    let resolveAgentEnd: (() => void) | undefined;
    const agentEndDeferred = new Promise<void>((res) => {
      resolveAgentEnd = res;
    });

    mocks.mockPrompt.mockImplementationOnce(async () => {
      // Fire start, then yield so the test can advance timers.
      mocks.subscriberRef.current?.({
        type: 'tool_execution_start',
        toolCallId: 'tc_progress_1',
        toolName: 'bash',
        args: { command: 'sleep 3' },
      });
      // Wait until the test signals it's done advancing timers.
      await agentEndDeferred;
      mocks.subscriberRef.current?.({
        type: 'tool_execution_end',
        toolCallId: 'tc_progress_1',
        toolName: 'bash',
        result: { exitCode: 0 },
        isError: false,
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    const queryPromise = piAgentQuery(params);
    // Allow the promise microtasks to flush so the subscriber registers + start fires.
    await vi.advanceTimersByTimeAsync(0);

    // Before any time has elapsed, no toolProgress should have fired
    let progressCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolProgress');
    expect(progressCalls).toHaveLength(0);

    // Advance 1000ms → first tick should fire
    await vi.advanceTimersByTimeAsync(1000);
    progressCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolProgress');
    expect(progressCalls).toHaveLength(1);
    expect(progressCalls[0]).toMatchObject({
      type: 'toolProgress',
      id: 'req_B3_001',
      toolId: 'tc_progress_1',
      toolName: 'bash',
      parentToolUseId: null,
    });
    expect(progressCalls[0].elapsedSeconds).toBeGreaterThanOrEqual(0.99);

    // Advance another 1000ms → second tick should fire
    await vi.advanceTimersByTimeAsync(1000);
    progressCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolProgress');
    expect(progressCalls).toHaveLength(2);
    expect(progressCalls[1].elapsedSeconds).toBeGreaterThan(progressCalls[0].elapsedSeconds);

    // Resolve agent_end and run the rest of the lifecycle
    resolveAgentEnd?.();
    await vi.advanceTimersByTimeAsync(1000);
    await queryPromise;

    // After tool_execution_end + agent_end, NO additional ticks should fire
    // even after advancing more time.
    const afterCount = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolProgress').length;
    await vi.advanceTimersByTimeAsync(3000);
    const finalCount = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolProgress').length;
    expect(finalCount).toBe(afterCount);
  });

  it('does NOT emit toolProgress for __pi_* synthetic tools', async () => {
    vi.useFakeTimers();
    let resolveAgentEnd: (() => void) | undefined;
    const agentEndDeferred = new Promise<void>((res) => {
      resolveAgentEnd = res;
    });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      // Synthetic compaction event via tool_execution_start with __pi_ name
      mocks.subscriberRef.current?.({
        type: 'tool_execution_start',
        toolCallId: 'tc_synth_1',
        toolName: '__pi_compaction__',
        args: {},
      });
      await agentEndDeferred;
      mocks.subscriberRef.current?.({
        type: 'tool_execution_end',
        toolCallId: 'tc_synth_1',
        toolName: '__pi_compaction__',
        result: {},
        isError: false,
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    const queryPromise = piAgentQuery(params);
    await vi.advanceTimersByTimeAsync(0);
    // Advance well past the tick threshold — no progress should ever fire.
    await vi.advanceTimersByTimeAsync(5000);
    const progressCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolProgress');
    expect(progressCalls).toHaveLength(0);

    resolveAgentEnd?.();
    await vi.advanceTimersByTimeAsync(1000);
    await queryPromise;
  });

  it('clears interval on tool_execution_end so no late ticks fire', async () => {
    vi.useFakeTimers();
    let resolveAgentEnd: (() => void) | undefined;
    const agentEndDeferred = new Promise<void>((res) => {
      resolveAgentEnd = res;
    });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'tool_execution_start',
        toolCallId: 'tc_short',
        toolName: 'read',
        args: { file: 'foo.ts' },
      });
      // Tool completes before any tick (sub-second)
      mocks.subscriberRef.current?.({
        type: 'tool_execution_end',
        toolCallId: 'tc_short',
        toolName: 'read',
        result: 'contents',
        isError: false,
      });
      await agentEndDeferred;
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    const queryPromise = piAgentQuery(params);
    await vi.advanceTimersByTimeAsync(0);
    // Advance past the 1s tick boundary — interval was cleared at end so no fire.
    await vi.advanceTimersByTimeAsync(3000);

    const progressCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolProgress');
    expect(progressCalls).toHaveLength(0);

    resolveAgentEnd?.();
    await vi.advanceTimersByTimeAsync(1000);
    await queryPromise;
  });
});

describe('piAgentQuery — VAL-C1/C2 Langfuse per-turn spans', () => {
  type SpanLike = {
    update: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  };
  type TrackerLike = {
    turnIndex: number;
    currentTurnSpan: SpanLike | null;
    currentTurnStartTime: number | null;
    currentTurnInputTokens: number;
    currentTurnCacheCreation: number;
    currentTurnCacheRead: number;
  };

  const makeSpan = (): SpanLike => ({
    update: vi.fn(),
    end: vi.fn(),
  });

  const makeTracker = (): TrackerLike => ({
    turnIndex: 0,
    currentTurnSpan: null,
    currentTurnStartTime: null,
    currentTurnInputTokens: 0,
    currentTurnCacheCreation: 0,
    currentTurnCacheRead: 0,
  });

  const makeParams = (overrides: any = {}) => ({
    route: {
      engine: 'pi' as const,
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    },
    prompt: 'test prompt',
    emit: vi.fn(),
    requestId: 'req_C1_001',
    cwd: '/tmp/test-project',
    effort: 'high',
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.subscriberRef.current = null;
    mocks.mockAgentState.systemPrompt = '';

    mocks.mockGetModel.mockReturnValue({
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    });
    mocks.mockCreateAgentSession.mockImplementation(async (options: any) => {
      mocks.registeredToolsRef.current = options.customTools || [];
      return { session: mocks.mockSession, extensionsResult: {} };
    });
    mocks.mockInMemory.mockReturnValue({});
    mocks.MockDefaultResourceLoader.mockImplementation(function (this: any) {
      Object.assign(this, mocks.mockResourceLoader);
      return this;
    });
    mocks.mockResourceLoader.reload.mockResolvedValue(undefined);
    mocks.mockResourceLoader.getAgentsFiles.mockReturnValue({
      agentsFiles: [],
    });

    mocks.mockSubscribe.mockImplementation((listener: any) => {
      mocks.subscriberRef.current = listener;
      return () => {
        mocks.subscriberRef.current = null;
      };
    });
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
      cost: 0.003,
    });
  });

  it('VAL-C1: opens api-turn-1 generation span on first message_end', async () => {
    const span = makeSpan();
    const tracker = makeTracker();
    const startObservation = vi.fn().mockReturnValue(span);
    const langfuseDeps = { enabled: true, startObservation };

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'hello' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ langfuseDeps, apiTurnTracker: tracker }));

    expect(startObservation).toHaveBeenCalledTimes(1);
    const [name, opts, options] = startObservation.mock.calls[0];
    expect(name).toBe('api-turn-1');
    expect(options).toEqual({ asType: 'generation' });
    expect(opts.model).toBe('gemini-2.5-pro');
    expect(opts.metadata?.model).toBeUndefined();
    expect(opts.metadata?.engine).toBe('pi-agent');
    expect(opts.metadata?.provider).toBe('google');
  });

  it('VAL-C2: model is passed at top level of startObservation opts (NOT in metadata)', async () => {
    const span = makeSpan();
    const tracker = makeTracker();
    const startObservation = vi.fn().mockReturnValue(span);
    const langfuseDeps = { enabled: true, startObservation };

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'hi' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(
      makeParams({
        route: {
          engine: 'pi' as const,
          provider: 'openai',
          modelId: 'gpt-5-mini',
        },
        langfuseDeps,
        apiTurnTracker: tracker,
      }),
    );

    expect(startObservation).toHaveBeenCalledTimes(1);
    const [, opts] = startObservation.mock.calls[0];
    expect(Object.keys(opts)).toContain('model');
    expect(opts.model).toBe('gpt-5-mini');
    expect(opts.metadata).toBeDefined();
    expect('model' in opts.metadata).toBe(false);
  });

  it('VAL-C1: closes span with usageDetails containing input/output/total', async () => {
    const span = makeSpan();
    const tracker = makeTracker();
    const startObservation = vi.fn().mockReturnValue(span);
    const langfuseDeps = { enabled: true, startObservation };

    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
      cost: 0.003,
    });

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'done' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ langfuseDeps, apiTurnTracker: tracker }));

    expect(span.update).toHaveBeenCalledTimes(1);
    const updateArg = span.update.mock.calls[0][0];
    expect(updateArg.usageDetails).toBeDefined();
    expect(updateArg.usageDetails.input).toBe(100);
    expect(updateArg.usageDetails.output).toBe(50);
    expect(updateArg.usageDetails.total).toBe(150);
    expect(updateArg.metadata?.durationMs).toBeTypeOf('number');
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('VAL-C1: subsequent message_end events increment turnIndex (api-turn-2, api-turn-3)', async () => {
    const spans = [makeSpan(), makeSpan(), makeSpan()];
    const tracker = makeTracker();
    const startObservation = vi.fn();
    spans.forEach((s) => startObservation.mockReturnValueOnce(s));
    const langfuseDeps = { enabled: true, startObservation };

    mocks.mockGetSessionStats
      .mockReturnValueOnce({ tokens: { input: 100, output: 50 }, cost: 0.001 })
      .mockReturnValueOnce({ tokens: { input: 200, output: 120 }, cost: 0.002 })
      .mockReturnValueOnce({ tokens: { input: 300, output: 200 }, cost: 0.003 })
      .mockReturnValue({ tokens: { input: 300, output: 200 }, cost: 0.003 });

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'first' },
      });
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'second' },
      });
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'third' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ langfuseDeps, apiTurnTracker: tracker }));

    expect(startObservation).toHaveBeenCalledTimes(3);
    expect(startObservation.mock.calls[0][0]).toBe('api-turn-1');
    expect(startObservation.mock.calls[1][0]).toBe('api-turn-2');
    expect(startObservation.mock.calls[2][0]).toBe('api-turn-3');
    expect(spans[0].end).toHaveBeenCalledTimes(1);
    expect(spans[1].end).toHaveBeenCalledTimes(1);
    expect(spans[2].end).toHaveBeenCalledTimes(1);
  });

  it('VAL-C1: when langfuseDeps disabled, NO span creation calls happen', async () => {
    const tracker = makeTracker();
    const startObservation = vi.fn();
    const langfuseDeps = { enabled: false, startObservation };

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'nope' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ langfuseDeps, apiTurnTracker: tracker }));

    expect(startObservation).not.toHaveBeenCalled();
    expect(tracker.turnIndex).toBe(0);
    expect(tracker.currentTurnSpan).toBeNull();
  });

  it('VAL-C1: when langfuseDeps is missing entirely, NO span creation calls happen', async () => {
    const tracker = makeTracker();
    const startObservation = vi.fn();

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'ok' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams());

    expect(startObservation).not.toHaveBeenCalled();
    expect(tracker.turnIndex).toBe(0);
  });

  it('VAL-C1: span operations are wrapped — failure in startObservation does not break query', async () => {
    const tracker = makeTracker();
    const startObservation = vi.fn().mockImplementation(() => {
      throw new Error('simulated langfuse failure');
    });
    const langfuseDeps = { enabled: true, startObservation };

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'still works' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    const params = makeParams({ langfuseDeps, apiTurnTracker: tracker });
    const result = await piAgentQuery(params);

    expect(result).toBeDefined();
    expect(result?.text).toBeDefined();
    const usageCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'usageUpdate');
    expect(usageCalls.length).toBeGreaterThanOrEqual(1);
    expect(tracker.currentTurnSpan).toBeNull();
  });

  it('VAL-C1: span.end called even when span.update throws (close in finally)', async () => {
    const span: SpanLike = {
      update: vi.fn().mockImplementation(() => {
        throw new Error('update failed');
      }),
      end: vi.fn(),
    };
    const tracker = makeTracker();
    const startObservation = vi.fn().mockReturnValue(span);
    const langfuseDeps = { enabled: true, startObservation };

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_end',
        message: { role: 'assistant', content: 'ok' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ langfuseDeps, apiTurnTracker: tracker }));

    expect(startObservation).toHaveBeenCalledTimes(1);
    expect(tracker.currentTurnSpan).toBeNull();
  });
});

// ===========================================================================
// IMPL-007: Pi compaction lifecycle continuity persistence
// ===========================================================================

describe('Pi compaction continuity (IMPL-007)', () => {
  const makeParams = (overrides: any = {}) => ({
    route: {
      engine: 'pi' as const,
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    },
    prompt: 'test compaction',
    emit: vi.fn(),
    requestId: 'req_007_001',
    cwd: '/tmp/test-project',
    effort: 'high',
    conversationId: 'conv-pi-007',
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.subscriberRef.current = null;
    mocks.mockAgentState.systemPrompt = '';

    mocks.mockGetModel.mockReturnValue({
      provider: 'google',
      modelId: 'gemini-2.5-pro',
    });
    mocks.mockCreateAgentSession.mockImplementation(async (options: any) => {
      mocks.registeredToolsRef.current = options.customTools || [];
      return { session: mocks.mockSession, extensionsResult: {} };
    });
    mocks.mockInMemory.mockReturnValue({});
    mocks.MockDefaultResourceLoader.mockImplementation(function (this: any) {
      Object.assign(this, mocks.mockResourceLoader);
      return this;
    });
    mocks.mockResourceLoader.reload.mockResolvedValue(undefined);
    mocks.mockResourceLoader.getAgentsFiles.mockReturnValue({ agentsFiles: [] });
    mocks.mockSubscribe.mockImplementation((listener: any) => {
      mocks.subscriberRef.current = listener;
      return () => {
        mocks.subscriberRef.current = null;
      };
    });
    mocks.mockGetSessionStats.mockReturnValue({
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
      cost: 0.003,
    });
    // Reset the IMPL-007 mock to its default (silent success).
    recordCompactEventMock.mockReset();
    recordCompactEventMock.mockResolvedValue(undefined);
    recordCompactSummaryMock.mockReset();
    recordCompactSummaryMock.mockResolvedValue(undefined);
  });

  it("compaction_start records phase='start' with engine='pi' and trigger from SDK event", async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_start',
        reason: 'manual',
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ getContinuityRoot }));
    // Allow the fire-and-forget persist microtask to flush.
    await new Promise((r) => setImmediate(r));

    // Existing UI emit is still produced (toolStarting with __pi_compaction__).
    expect(recordCompactEventMock).toHaveBeenCalledTimes(1);
    const args = recordCompactEventMock.mock.calls[0][0] as any;
    expect(args.engine).toBe('pi');
    expect(args.phase).toBe('start');
    expect(args.conversationId).toBe('conv-pi-007');
    expect(args.root).toBe('/tmp/orion-continuity-root');
    // Pi SDK emits `reason` on the event; pi-session.mjs forwards it as the
    // trigger value.
    expect(args.trigger).toBe('manual');
  });

  it("compaction_end records phase='end' with engine='pi'", async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
        reason: 'auto',
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ getContinuityRoot }));
    await new Promise((r) => setImmediate(r));

    expect(recordCompactEventMock).toHaveBeenCalledTimes(1);
    const args = recordCompactEventMock.mock.calls[0][0] as any;
    expect(args.engine).toBe('pi');
    expect(args.phase).toBe('end');
    expect(args.conversationId).toBe('conv-pi-007');
    expect(args.trigger).toBe('auto');
  });

  it('compaction_end records a successful non-empty summary', async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
        reason: 'auto',
        result: {
          summary: '  condensed session summary  ',
        },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ getContinuityRoot }));
    await new Promise((r) => setImmediate(r));

    expect(recordCompactSummaryMock).toHaveBeenCalledTimes(1);
    const args = recordCompactSummaryMock.mock.calls[0][0] as any;
    expect(args.engine).toBe('pi');
    expect(args.conversationId).toBe('conv-pi-007');
    expect(args.root).toBe('/tmp/orion-continuity-root');
    expect(args.trigger).toBe('auto');
    expect(args.summary).toBe('condensed session summary');
  });

  it('does NOT record a compact summary for aborted, missing, or empty end results', async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    const cases = [
      {
        type: 'compaction_end',
        aborted: true,
        willRetry: false,
        result: { summary: 'should skip aborted' },
      },
      {
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
      },
      {
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
        result: { summary: '   ' },
      },
    ];

    for (const event of cases) {
      recordCompactSummaryMock.mockClear();
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.(event);
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });

      await piAgentQuery(makeParams({ getContinuityRoot }));
      await new Promise((r) => setImmediate(r));

      expect(recordCompactSummaryMock).not.toHaveBeenCalled();
    }
  });

  it('does NOT fail the session when compact summary persistence rejects', async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    recordCompactSummaryMock.mockRejectedValue(new Error('disk full'));
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
        result: {
          summary: 'compact me',
        },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await expect(piAgentQuery(makeParams({ getContinuityRoot }))).resolves.toBeDefined();
    await new Promise((r) => setImmediate(r));
    expect(recordCompactSummaryMock).toHaveBeenCalledTimes(1);
  });

  it('emits the UI tool card even when persist call rejects (failure is non-fatal)', async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    recordCompactEventMock.mockRejectedValue(new Error('disk full'));
    const params = makeParams({ getContinuityRoot });

    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_start',
        reason: 'manual',
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    // Should NOT throw despite the rejection.
    await expect(piAgentQuery(params)).resolves.toBeDefined();
    await new Promise((r) => setImmediate(r));

    // UI tool-card emit must still fire (the existing emit path).
    const startingCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolStarting' && e.name === '__pi_compaction__');
    expect(startingCalls).toHaveLength(1);
  });

  it('does NOT call recordCompactEvent when getContinuityRoot is absent', async () => {
    // No getContinuityRoot supplied — legacy UI-only path.
    const params = makeParams();
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_start',
        reason: 'manual',
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(params);
    await new Promise((r) => setImmediate(r));

    expect(recordCompactEventMock).not.toHaveBeenCalled();
    // UI tool-card emit still fires.
    const startingCalls = params.emit.mock.calls
      .map((c: any) => c[0])
      .filter((e: any) => e.type === 'toolStarting' && e.name === '__pi_compaction__');
    expect(startingCalls).toHaveLength(1);
  });

  it('does NOT call recordCompactEvent when getContinuityRoot returns null', async () => {
    const getContinuityRoot = vi.fn(() => null);
    const params = makeParams({ getContinuityRoot });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(params);
    await new Promise((r) => setImmediate(r));

    expect(recordCompactEventMock).not.toHaveBeenCalled();
  });

  it('does NOT call recordCompactEvent when conversationId is missing', async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    const params = makeParams({ getContinuityRoot, conversationId: undefined });
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_start',
        reason: 'manual',
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(params);
    await new Promise((r) => setImmediate(r));

    expect(recordCompactEventMock).not.toHaveBeenCalled();
  });

  it('records both start AND end when both events fire in one turn', async () => {
    const getContinuityRoot = vi.fn(() => '/tmp/orion-continuity-root');
    mocks.mockPrompt.mockImplementationOnce(async () => {
      mocks.subscriberRef.current?.({
        type: 'compaction_start',
        reason: 'manual',
      });
      mocks.subscriberRef.current?.({
        type: 'compaction_end',
        aborted: false,
        willRetry: false,
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });

    await piAgentQuery(makeParams({ getContinuityRoot }));
    // Allow multiple microtask flushes so both dynamic-import resolutions land.
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setImmediate(r));
    }

    expect(recordCompactEventMock).toHaveBeenCalledTimes(2);
    const phases = recordCompactEventMock.mock.calls.map((c: any) => c[0].phase);
    expect(phases).toEqual(['start', 'end']);
  });
});
