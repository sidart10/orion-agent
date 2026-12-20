/**
 * Pi Session Reuse Tests
 *
 * Tests the session reuse path in piAgentQuery(): when an existingSession
 * is provided, setup is skipped and the cached session is reused directly.
 * Verifies: no createAgentSession, no ResourceLoader, proper unsubscribe,
 * conditional dispose, cache integration, and error-path cache removal.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    tokens: { input: 200, output: 100, cacheRead: 50, cacheWrite: 0, total: 350 },
    cost: 0.006,
  });
  const mockAgentState = { systemPrompt: '' };
  const registeredToolsRef = { current: [] as any[] };
  const mockSession = {
    dispose: mockDispose,
    abort: mockAbort,
    prompt: mockPrompt,
    waitForIdle: mockWaitForIdle,
    subscribe: mockSubscribe,
    getSessionStats: mockGetSessionStats,
    getActiveToolNames: vi.fn(() => registeredToolsRef.current.map((tool) => tool.name)),
    getAllTools: vi.fn(() =>
      registeredToolsRef.current.map((tool) => ({
        name: tool.name,
        sourceInfo: { source: 'sdk', path: `<sdk:${tool.name}>` },
      })),
    ),
    getToolDefinition: vi.fn((name: string) =>
      registeredToolsRef.current.find((tool) => tool.name === name),
    ),
    agent: { state: mockAgentState },
    isStreaming: false,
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
  const MockDefaultResourceLoader = vi.fn().mockImplementation(function () {
    Object.assign(this, mockResourceLoader);
    return this;
  });

  const MockModelRegistry = { create: vi.fn().mockReturnValue({ find: vi.fn() }) };
  const MockAuthStorage = { create: vi.fn().mockReturnValue({}) };
  const mockSettingsInMemory = vi.fn((_opts?: unknown) => ({ __settings: true }));

  // Cache mocks
  const mockCacheSession = vi.fn();
  const mockUpdateLastUsed = vi.fn();
  const mockRemoveSession = vi.fn();

  const piCodingAgentFactory = () => ({
    createAgentSession: mockCreateAgentSession,
    DefaultResourceLoader: MockDefaultResourceLoader,
    codingTools: [],
    createCodingTools: vi.fn(() => []),
    createGrepTool: vi.fn(() => ({ name: 'grep' })),
    createFindTool: vi.fn(() => ({ name: 'find' })),
    createLsTool: vi.fn(() => ({ name: 'ls' })),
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
    mockSession,
    mockGetModel,
    mockCreateAgentSession,
    mockInMemory,
    subscriberRef,
    piCodingAgentFactory,
    piAiFactory,
    MockDefaultResourceLoader,
    mockResourceLoader,
    mockSettingsInMemory,
    mockCacheSession,
    mockUpdateLastUsed,
    mockRemoveSession,
    toolDefinition,
  };
});

// Bare specifiers suffice: vitest.config.ts aliases the pi packages to a single
// physical copy, so test-side and sidecar-side resolution share one module id.
vi.mock('@earendil-works/pi-ai/compat', mocks.piAiFactory);
vi.mock('@earendil-works/pi-coding-agent', mocks.piCodingAgentFactory);

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({ log: vi.fn() }));
vi.mock('../../../../src-tauri/sidecar/engine/pi-model-registry.mjs', () => ({
  getOrCreateModelRegistry: () => ({
    modelRegistry: { find: vi.fn().mockReturnValue(null) },
    authStorage: {},
  }),
  // pi-session.mjs imports the constant for the F4 substitution guard —
  // a mock factory missing an accessed named export throws under vitest.
  ORION_ANTHROPIC_PROVIDER: 'orion-anthropic',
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
  createSandboxedPiTools: vi.fn().mockResolvedValue({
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
  }),
}));
// Spec 5 (M14): pi-session no longer imports pi-live-session-cache — the
// host passes cacheHooks through the call contract instead. The old cache
// mocks now back the cacheHooks callbacks (assertions migrated, not
// deleted — Contract 8):
//   mockCacheSession  → cacheHooks.noteFreshSession(session, metadata)
//   mockUpdateLastUsed → cacheHooks.touchReuse()
//   mockRemoveSession → cacheHooks.evictOnError(reason)
vi.mock('../../../../src-tauri/sidecar/engine/pi-skills-budget.mjs', () => ({
  createSkillsBudgetFilter: vi.fn().mockReturnValue((skills: any[]) => skills),
}));

import { piAgentQuery } from '../../../../src-tauri/sidecar/engine/pi-session.mjs';

describe('piAgentQuery — session reuse', () => {
  const makeCacheHooks = () => ({
    noteFreshSession: mocks.mockCacheSession,
    touchReuse: mocks.mockUpdateLastUsed,
    evictOnError: mocks.mockRemoveSession,
  });

  const makeBaseParams = () => ({
    route: { engine: 'pi' as const, provider: 'google', modelId: 'gemini-2.5-pro' },
    prompt: 'Tell me about the project',
    emit: vi.fn(),
    requestId: 'req_reuse_001',
    cwd: '/tmp/test-project',
    effort: 'high',
    conversationId: 'conv_reuse_test',
    cacheHooks: makeCacheHooks(),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Host cacheHooks contract: noteFreshSession returns true when the
    // cache took ownership of the fresh session.
    mocks.mockCacheSession.mockReturnValue(true);
    mocks.subscriberRef.current = null;
    mocks.mockAgentState.systemPrompt = '';
    mocks.mockSession.isStreaming = false;

    mocks.mockGetModel.mockReturnValue({
      provider: 'google',
      modelId: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro',
    });
    mocks.mockCreateAgentSession.mockImplementation(async (options: any) => {
      mocks.registeredToolsRef.current = options.customTools || [];
      return { session: mocks.mockSession, extensionsResult: {} };
    });
    mocks.mockInMemory.mockReturnValue({});
    mocks.MockDefaultResourceLoader.mockImplementation(function () {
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

    mocks.mockPrompt.mockImplementation(async () => {
      mocks.subscriberRef.current?.({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Reused response' },
      });
      mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
    });
  });

  describe('first turn — caching', () => {
    it('offers the session to the host cacheHooks when conversationId is provided', async () => {
      const params = makeBaseParams();
      await piAgentQuery(params);
      expect(mocks.mockCacheSession).toHaveBeenCalledTimes(1);
      expect(mocks.mockCacheSession).toHaveBeenCalledWith(
        mocks.mockSession,
        expect.objectContaining({
          provider: 'google',
          modelId: 'gemini-2.5-pro',
          conversationId: 'conv_reuse_test',
          createdAt: expect.any(Number),
          lastUsedAt: expect.any(Number),
        }),
      );
    });

    it('records the agent binding in cache metadata (Stage C, agent-change eviction)', async () => {
      const params = { ...makeBaseParams(), agentSlug: 'librarian' };
      await piAgentQuery(params);
      expect(mocks.mockCacheSession).toHaveBeenCalledWith(
        mocks.mockSession,
        expect.objectContaining({ agentSlug: 'librarian' }),
      );
    });

    it('records agentSlug: null when no agent is bound', async () => {
      const params = makeBaseParams();
      await piAgentQuery(params);
      expect(mocks.mockCacheSession).toHaveBeenCalledWith(
        mocks.mockSession,
        expect.objectContaining({ agentSlug: null }),
      );
    });

    it('records access mode and security profile revision in cache metadata', async () => {
      await piAgentQuery({
        ...makeBaseParams(),
        accessMode: 'unrestricted',
        securityProfileRevision: 7,
      });
      expect(mocks.mockCacheSession).toHaveBeenCalledWith(
        mocks.mockSession,
        expect.objectContaining({
          accessMode: 'unrestricted',
          securityProfileRevision: 7,
        }),
      );
    });

    it('does not cache when conversationId is absent', async () => {
      const params = { ...makeBaseParams(), conversationId: undefined };
      await piAgentQuery(params);
      expect(mocks.mockCacheSession).not.toHaveBeenCalled();
    });

    it('does not cache — and disposes — when the host passes no cacheHooks (M15 leak fix)', async () => {
      // Cron/autopilot/subagent paths: conversationId set, no hooks. The
      // old `!conversationId`-only dispose check leaked these sessions.
      const params = { ...makeBaseParams(), cacheHooks: undefined };
      await piAgentQuery(params);
      expect(mocks.mockCacheSession).not.toHaveBeenCalled();
      expect(mocks.mockDispose).toHaveBeenCalledTimes(1);
    });

    it('disposes the fresh session when noteFreshSession declines ownership', async () => {
      mocks.mockCacheSession.mockReturnValue(false);
      const params = makeBaseParams();
      await piAgentQuery(params);
      expect(mocks.mockDispose).toHaveBeenCalledTimes(1);
    });

    it('runs full setup (createAgentSession, ResourceLoader) on first turn', async () => {
      const params = makeBaseParams();
      await piAgentQuery(params);
      expect(mocks.mockCreateAgentSession).toHaveBeenCalledTimes(1);
      expect(mocks.MockDefaultResourceLoader).toHaveBeenCalledTimes(1);
    });

    it('does not dispose session when conversationId exists (cache owns it)', async () => {
      const params = makeBaseParams();
      await piAgentQuery(params);
      // Session is cached, so dispose should NOT be called
      expect(mocks.mockDispose).not.toHaveBeenCalled();
    });

    it('emits modelChange on first turn', async () => {
      const params = makeBaseParams();
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'modelChange',
          provider: 'google',
          modelId: 'gemini-2.5-pro',
          source: 'initial',
        }),
      );
    });
  });

  describe('subsequent turn — reuse', () => {
    it('skips createAgentSession when existingSession is provided', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockCreateAgentSession).not.toHaveBeenCalled();
    });

    it('skips ResourceLoader when existingSession is provided', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.MockDefaultResourceLoader).not.toHaveBeenCalled();
    });

    it('signals touchReuse (host updateLastUsed) on the reused turn', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockUpdateLastUsed).toHaveBeenCalledTimes(1);
    });

    it('does NOT call cacheSession (already cached)', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockCacheSession).not.toHaveBeenCalled();
    });

    it('still calls session.prompt() with the user message', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockPrompt).toHaveBeenCalledWith('Tell me about the project');
    });

    it('queues reused prompts as follow-up when the cached session is still streaming', async () => {
      mocks.mockSession.isStreaming = true;
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockPrompt).toHaveBeenCalledWith(
        'Tell me about the project',
        expect.objectContaining({ streamingBehavior: 'followUp' }),
      );
    });

    it('returns accumulated text from reused session', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      const result = await piAgentQuery(params);
      expect(result.text).toBe('Reused response');
      expect(result.engine).toBe('pi-agent');
    });

    it('does NOT dispose session after reused turn (cache owns it)', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockDispose).not.toHaveBeenCalled();
    });

    it('does not emit modelChange on reused turn', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      const modelChangeCalls = params.emit.mock.calls.filter(
        (c: any) => c[0].type === 'modelChange',
      );
      expect(modelChangeCalls).toHaveLength(0);
    });

    it('sets sessionRef.current for reused session', async () => {
      const sessionRef = { current: null };
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
        sessionRef,
      };
      await piAgentQuery(params);
      expect(sessionRef.current).toBe(mocks.mockSession);
    });
  });

  describe('per-turn event subscription', () => {
    it('subscribes to events on each turn (reused)', async () => {
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockSubscribe).toHaveBeenCalledTimes(1);
    });

    it('calls unsubscribe after turn completes (reused)', async () => {
      // Track the unsubscribe function
      const mockUnsubscribe = vi.fn();
      mocks.mockSubscribe.mockImplementation((listener: any) => {
        mocks.subscriberRef.current = listener;
        return mockUnsubscribe;
      });

      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    });

    it('calls unsubscribe on first turn too', async () => {
      const mockUnsubscribe = vi.fn();
      mocks.mockSubscribe.mockImplementation((listener: any) => {
        mocks.subscriberRef.current = listener;
        return mockUnsubscribe;
      });

      const params = makeBaseParams();
      await piAgentQuery(params);
      expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    });

    it('has fresh toolCallCounter per turn', async () => {
      // First turn — tool uses counter starting at 0
      mocks.mockPrompt.mockImplementationOnce(async () => {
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

      const params1 = makeBaseParams();
      await piAgentQuery(params1);
      const starts1 = params1.emit.mock.calls.filter((c: any) => c[0].type === 'toolStart');
      const toolId1 = starts1[0][0].toolId;

      // Second turn (reused) — fresh counter, same pattern
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'tool_execution_start',
          toolCallId: '',
          toolName: 'read',
          args: {},
        });
        mocks.subscriberRef.current?.({
          type: 'tool_execution_end',
          toolCallId: '',
          toolName: 'read',
          result: 'content',
          isError: false,
        });
        mocks.subscriberRef.current?.({ type: 'agent_end', messages: [] });
      });

      const params2 = {
        ...makeBaseParams(),
        requestId: 'req_reuse_002',
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params2);
      const starts2 = params2.emit.mock.calls.filter((c: any) => c[0].type === 'toolStart');
      const toolId2 = starts2[0][0].toolId;

      // Both used counter=1, so pattern is `pi-tool-{requestId}-1`
      expect(toolId1).toContain('req_reuse_001');
      expect(toolId2).toContain('req_reuse_002');
    });
  });

  describe('error handling — reused session', () => {
    it('removes session from cache on error during reused turn', async () => {
      mocks.mockPrompt.mockRejectedValueOnce(new Error('Reuse error'));

      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(mocks.mockRemoveSession).toHaveBeenCalledWith('error');
    });

    it('emits PI_SESSION_ERROR on reused session failure', async () => {
      mocks.mockPrompt.mockRejectedValueOnce(new Error('Network timeout'));

      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      await piAgentQuery(params);
      expect(params.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          code: 'PI_SESSION_ERROR',
          message: 'Network timeout',
        }),
      );
    });

    it('does NOT remove from cache on first-turn error (session never cached)', async () => {
      mocks.mockPrompt.mockRejectedValueOnce(new Error('First turn error'));

      const params = makeBaseParams();
      await piAgentQuery(params);
      // removeSession should not be called because isReusedSession is false
      expect(mocks.mockRemoveSession).not.toHaveBeenCalled();
    });

    it('preserves accumulated text on mid-stream error (reused)', async () => {
      mocks.mockPrompt.mockImplementationOnce(async () => {
        mocks.subscriberRef.current?.({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: 'Partial reuse' },
        });
        throw new Error('Mid-stream reuse');
      });

      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      const result = await piAgentQuery(params);
      expect(result.text).toBe('Partial reuse');
      expect(result.error).toContain('Mid-stream reuse');
    });
  });

  describe('abort signal — reused session', () => {
    it('calls session.abort() on reused session when aborted', async () => {
      const controller = new AbortController();
      mocks.mockPrompt.mockImplementationOnce(async () => {
        controller.abort();
        await new Promise((r) => setTimeout(r, 10));
      });

      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
        abortSignal: controller.signal,
      };
      await piAgentQuery(params);
      expect(mocks.mockAbort).toHaveBeenCalled();
      // Reused session should NOT be disposed (cache owns it)
      expect(mocks.mockDispose).not.toHaveBeenCalled();
    });
  });

  describe('usage stats — reused session', () => {
    it('returns usage from reused session stats (delta accounting)', async () => {
      // IMPL-5: Reused sessions compute delta (post - pre prompt stats).
      // First call (pre-prompt): baseline. Second call (post-prompt): updated.
      let callCount = 0;
      mocks.mockGetSessionStats.mockImplementation(() => {
        callCount++;
        if (callCount === 1) return { tokens: { input: 100, output: 50 }, cost: 0.003 };
        return { tokens: { input: 300, output: 150 }, cost: 0.009 };
      });
      const params = {
        ...makeBaseParams(),
        existingSession: mocks.mockSession,
      };
      const result = await piAgentQuery(params);
      // Delta: 300-100=200, 150-50=100, 0.009-0.003≈0.006
      expect(result.usage).toEqual({ inputTokens: 200, outputTokens: 100 });
      expect(result.cost.totalUsd).toBeCloseTo(0.006, 10);
    });
  });
});
