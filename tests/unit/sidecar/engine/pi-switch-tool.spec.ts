/**
 * Pi switch_model Tool Tests
 *
 * Focused tests for the switch_model tool created by createOrionTools:
 * - Capability gate: model_switch_mode='disabled' hides tool
 * - list action: returns available models
 * - search action: filters by provider/query
 * - switch action: calls session.setModel + emits modelChange
 * - switch action: allows Pi-routed Anthropic OAuth models
 * - switch action: errors on unknown model
 *
 * NOTE: There is a separate pi-tools.spec.ts that covers knowledge_search
 * and MCP bridging. This file is a NEW focused spec for the switch_model
 * tool only (per task instructions: do NOT modify pi-tools.spec.ts).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  // Model data used by the mock registry
  const mockModels = [
    {
      provider: 'google',
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      reasoning: false,
      contextWindow: 1000000,
    },
    {
      provider: 'google',
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro',
      reasoning: true,
      contextWindow: 1000000,
    },
    { provider: 'openai', id: 'gpt-4o', name: 'GPT-4o', reasoning: false, contextWindow: 128000 },
    { provider: 'openai', id: 'o3-mini', name: 'O3 Mini', reasoning: true, contextWindow: 200000 },
    {
      provider: 'deepseek',
      id: 'deepseek-chat',
      name: 'DeepSeek Chat',
      reasoning: false,
      contextWindow: 64000,
    },
    {
      provider: 'anthropic',
      id: 'claude-sonnet-4-6',
      name: 'Claude Sonnet 4.6',
      reasoning: true,
      contextWindow: 200000,
    },
  ];

  const mockModelRegistry = {
    getAvailable: vi.fn(() => mockModels),
    find: vi.fn((provider: string, modelId: string) => {
      return mockModels.find((m) => m.provider === provider && m.id === modelId) || null;
    }),
    hasConfiguredAuth: vi.fn(() => true),
    registerProvider: vi.fn(),
  };

  const mockAuthStorage = {};

  return {
    mockModels,
    mockModelRegistry,
    mockAuthStorage,
  };
});

// ---------------------------------------------------------------------------
// Mock Pi SDK (for the dynamic import inside createOrionTools)
// ---------------------------------------------------------------------------

vi.mock('@earendil-works/pi-coding-agent', () => ({
  ModelRegistry: { inMemory: vi.fn(() => mocks.mockModelRegistry) },
  AuthStorage: { inMemory: vi.fn(() => mocks.mockAuthStorage) },
}));

vi.mock('../../../../src-tauri/sidecar/node_modules/@earendil-works/pi-coding-agent', () => ({
  ModelRegistry: { inMemory: vi.fn(() => mocks.mockModelRegistry) },
  AuthStorage: { inMemory: vi.fn(() => mocks.mockAuthStorage) },
}));

// Mock pi-model-registry.mjs (dynamically imported by switch_model execute)
vi.mock('../../../../src-tauri/sidecar/engine/pi-model-registry.mjs', () => ({
  getOrCreateModelRegistry: vi.fn(() => ({
    modelRegistry: mocks.mockModelRegistry,
    authStorage: mocks.mockAuthStorage,
  })),
  resetModelRegistry: vi.fn(),
  getConfiguredProviderCount: vi.fn(() => 5),
  ORION_ANTHROPIC_PROVIDER: 'orion-anthropic',
}));

// Mock other transitive deps of pi-tools.mjs
vi.mock('../../../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  bridgeMcpTools: vi.fn(() => []),
}));

vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForQuestionResponse: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Module under test
// ---------------------------------------------------------------------------

import { createOrionTools } from '../../../../src-tauri/sidecar/engine/pi-tools.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildDeps(overrides: Record<string, any> = {}) {
  return {
    invoke: vi.fn(),
    log: vi.fn(),
    mcpToolDefs: [],
    cwd: '/test/cwd',
    route: { engine: 'pi' as const, provider: 'google', modelId: 'gemini-2.5-flash' },
    effort: 'high',
    agentsDir: '/test/agents',
    emit: vi.fn(),
    getRequestId: vi.fn(() => 'req-test-123'),
    getConversationId: vi.fn(() => 'conv-test-456'),
    mcpManager: null,
    capabilities: {},
    ...overrides,
  };
}

function findSwitchModelTool(tools: any[]) {
  return tools.find((t: any) => t.name === 'switch_model');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('switch_model tool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Re-establish mock defaults after clearAllMocks
    mocks.mockModelRegistry.getAvailable.mockReturnValue(mocks.mockModels);
    mocks.mockModelRegistry.find.mockImplementation((provider: string, modelId: string) => {
      return mocks.mockModels.find((m) => m.provider === provider && m.id === modelId) || null;
    });
    mocks.mockModelRegistry.hasConfiguredAuth.mockReturnValue(true);
  });

  // ===========================================================================
  // Capability Gate
  // ===========================================================================

  describe('capability gate', () => {
    it('includes switch_model when capabilities is empty', () => {
      const { tools } = createOrionTools(buildDeps({ capabilities: {} }));
      expect(findSwitchModelTool(tools)).toBeDefined();
    });

    it('includes switch_model when model_switch_mode is not "disabled"', () => {
      const { tools } = createOrionTools(
        buildDeps({
          capabilities: { model_switch_mode: 'enabled' },
        }),
      );
      expect(findSwitchModelTool(tools)).toBeDefined();
    });

    it('excludes switch_model when model_switch_mode is "disabled"', () => {
      const { tools } = createOrionTools(
        buildDeps({
          capabilities: { model_switch_mode: 'disabled' },
        }),
      );
      expect(findSwitchModelTool(tools)).toBeUndefined();
    });

    it('includes switch_model when capabilities is undefined', () => {
      const { tools } = createOrionTools(buildDeps({ capabilities: undefined }));
      expect(findSwitchModelTool(tools)).toBeDefined();
    });

    it('excludes switch_model when emit is missing (regardless of capabilities)', () => {
      const { tools } = createOrionTools(buildDeps({ emit: null }));
      expect(findSwitchModelTool(tools)).toBeUndefined();
    });
  });

  // ===========================================================================
  // list action
  // ===========================================================================

  describe('list action', () => {
    it('returns all available models', async () => {
      const { tools } = createOrionTools(buildDeps());
      const tool = findSwitchModelTool(tools);

      const result = await tool.execute('call-1', { action: 'list' });

      expect(result.content[0].text).toContain('Available models (6)');
      expect(result.content[0].text).toContain('google/gemini-2.5-flash');
      expect(result.content[0].text).toContain('openai/gpt-4o');
      expect(result.details.count).toBe(6);
    });

    it('shows reasoning tag for reasoning models', async () => {
      const { tools } = createOrionTools(buildDeps());
      const tool = findSwitchModelTool(tools);

      const result = await tool.execute('call-1', { action: 'list' });

      expect(result.content[0].text).toContain('[reasoning]');
    });

    it('returns empty message when no models configured', async () => {
      mocks.mockModelRegistry.getAvailable.mockReturnValue([]);

      const { tools } = createOrionTools(buildDeps());
      const tool = findSwitchModelTool(tools);

      const result = await tool.execute('call-1', { action: 'list' });

      expect(result.content[0].text).toContain('No models with configured API keys');
      expect(result.details.count).toBe(0);
    });
  });

  // ===========================================================================
  // search action
  // ===========================================================================

  describe('search action', () => {
    it('filters by provider', async () => {
      const { tools } = createOrionTools(buildDeps());
      const tool = findSwitchModelTool(tools);

      const result = await tool.execute('call-1', {
        action: 'search',
        provider: 'google',
      });

      expect(result.content[0].text).toContain('Found 2 model(s)');
      expect(result.content[0].text).toContain('google/gemini-2.5-flash');
      expect(result.content[0].text).toContain('google/gemini-2.5-pro');
      expect(result.content[0].text).not.toContain('openai/gpt-4o');
    });

    it('filters by query string', async () => {
      const { tools } = createOrionTools(buildDeps());
      const tool = findSwitchModelTool(tools);

      const result = await tool.execute('call-1', {
        action: 'search',
        query: 'flash',
      });

      expect(result.content[0].text).toContain('Found 1 model(s)');
      expect(result.content[0].text).toContain('gemini-2.5-flash');
    });

    it('returns "No models matching" when nothing matches', async () => {
      const { tools } = createOrionTools(buildDeps());
      const tool = findSwitchModelTool(tools);

      const result = await tool.execute('call-1', {
        action: 'search',
        query: 'nonexistent',
      });

      expect(result.content[0].text).toContain('No models matching your search');
      expect(result.details.count).toBe(0);
    });
  });

  // ===========================================================================
  // switch action
  // ===========================================================================

  describe('switch action', () => {
    it('switches model and emits modelChange event', async () => {
      const emit = vi.fn();
      const mockSetModel = vi.fn();
      const deps = buildDeps({ emit });
      const { tools, sessionRef } = createOrionTools(deps);

      // Simulate session being set (handler.mjs does this after createAgentSession)
      sessionRef.current = {
        setModel: mockSetModel,
        agent: { state: { model: { provider: 'google', id: 'gemini-2.5-flash' } } },
      };

      const tool = findSwitchModelTool(tools);
      const result = await tool.execute('call-1', {
        action: 'switch',
        provider: 'openai',
        modelId: 'gpt-4o',
      });

      // Verify emit was called with modelChange
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'modelChange',
          provider: 'openai',
          modelId: 'gpt-4o',
          modelName: 'GPT-4o',
          previousProvider: 'google',
          previousModelId: 'gemini-2.5-flash',
          source: 'set',
        }),
      );

      // Verify session.setModel was called
      expect(mockSetModel).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'openai', id: 'gpt-4o' }),
      );

      // Verify success response
      expect(result.content[0].text).toContain('Switched to GPT-4o');
      expect(result.details.switched).toBe(true);
    });

    it('resolves provider/modelId from query string "provider/modelId"', async () => {
      const emit = vi.fn();
      const mockSetModel = vi.fn();
      const deps = buildDeps({ emit });
      const { tools, sessionRef } = createOrionTools(deps);

      sessionRef.current = {
        setModel: mockSetModel,
        agent: { state: { model: null } },
      };

      const tool = findSwitchModelTool(tools);
      const result = await tool.execute('call-1', {
        action: 'switch',
        query: 'deepseek/deepseek-chat',
      });

      expect(result.details.switched).toBe(true);
      expect(result.details.provider).toBe('deepseek');
      expect(result.details.modelId).toBe('deepseek-chat');
    });

    it('allows switching to Pi-routed Anthropic OAuth models', async () => {
      const deps = buildDeps();
      const mockSetModel = vi.fn();
      const { tools, sessionRef } = createOrionTools(deps);

      sessionRef.current = {
        setModel: mockSetModel,
        agent: { state: { model: null } },
      };

      const tool = findSwitchModelTool(tools);
      const result = await tool.execute('call-1', {
        action: 'switch',
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-6',
      });

      expect(result.details.switched).toBe(true);
      expect(result.details.provider).toBe('anthropic');
      expect(result.details.modelId).toBe('claude-sonnet-4-6');
      expect(mockSetModel).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'anthropic', id: 'claude-sonnet-4-6' }),
      );
    });

    it('errors when model is not found in registry', async () => {
      mocks.mockModelRegistry.find.mockReturnValue(null);

      const deps = buildDeps();
      const { tools, sessionRef } = createOrionTools(deps);

      sessionRef.current = {
        setModel: vi.fn(),
        agent: { state: { model: null } },
      };

      const tool = findSwitchModelTool(tools);
      const result = await tool.execute('call-1', {
        action: 'switch',
        provider: 'openai',
        modelId: 'nonexistent-model',
      });

      expect(result.details.error).toBe(true);
      expect(result.content[0].text).toContain('Model not found');
    });

    it('errors when no API key configured for the provider', async () => {
      mocks.mockModelRegistry.hasConfiguredAuth.mockReturnValue(false);

      const deps = buildDeps();
      const { tools, sessionRef } = createOrionTools(deps);

      sessionRef.current = {
        setModel: vi.fn(),
        agent: { state: { model: null } },
      };

      const tool = findSwitchModelTool(tools);
      const result = await tool.execute('call-1', {
        action: 'switch',
        provider: 'openai',
        modelId: 'gpt-4o',
      });

      expect(result.details.error).toBe(true);
      expect(result.content[0].text).toContain('No API key configured');
    });

    it('errors when session is not available', async () => {
      const deps = buildDeps();
      const { tools, sessionRef } = createOrionTools(deps);

      // sessionRef.current remains null (not set)
      sessionRef.current = null;

      const tool = findSwitchModelTool(tools);
      const result = await tool.execute('call-1', {
        action: 'switch',
        provider: 'openai',
        modelId: 'gpt-4o',
      });

      expect(result.details.error).toBe(true);
      expect(result.content[0].text).toContain('Session not available');
    });

    it('errors when provider/modelId cannot be resolved', async () => {
      const deps = buildDeps();
      const { tools, sessionRef } = createOrionTools(deps);

      sessionRef.current = {
        setModel: vi.fn(),
        agent: { state: { model: null } },
      };

      const tool = findSwitchModelTool(tools);
      const result = await tool.execute('call-1', {
        action: 'switch',
        // No provider, no modelId, no query
      });

      expect(result.details.error).toBe(true);
      expect(result.content[0].text).toContain('Could not resolve model');
    });
  });

  // ===========================================================================
  // Unified Claude label — switch_model presents ONE `anthropic/claude-*` view
  // for both transports (Option B), flag-INDEPENDENT.
  //
  // Claude reaches Pi two ways that register the SAME claude-* catalog ids:
  //   - `anthropic`        — the subscription OAuth route (only present when the
  //                          user has signed in to their Claude subscription).
  //   - `orion-anthropic`  — the Orion-owned Credits / BYOK transport (present
  //                          for every proxy-mode user; also where bare claude-*
  //                          strings route post Pi-migration).
  //
  // switch_model collapses both onto the single `anthropic/claude-*` slug:
  //   - DISPLAY (list/search): de-dupe (prefer subscription) THEN relabel any
  //     remaining orion-anthropic row to `anthropic` — the internal transport
  //     slug never surfaces, and no Claude id is ever shown twice.
  //   - SWITCH: `anthropic/<id>` resolves to the subscription provider when it
  //     has the id, else falls back transparently to the orion-anthropic
  //     transport. session.setModel gets the REAL model; the modelChange event
  //     reports the REAL provider (telemetry / metadata.liveModel truth), while
  //     the agent-facing result echoes the unified `anthropic/` label.
  //
  // switch_model routing does not branch on any runtime flag.
  // ===========================================================================

  describe('unified Claude label', () => {
    // orion-anthropic offers the same catalog ids as `anthropic`. In this
    // fixture claude-sonnet-4-6 is a DUPLICATE (mocks.mockModels already carries
    // `anthropic/claude-sonnet-4-6`), while claude-opus-4-8 is UNIQUE to
    // orion-anthropic (no subscription counterpart).
    const internalModels = [
      {
        provider: 'orion-anthropic',
        id: 'claude-opus-4-8',
        name: 'Claude Opus 4.8',
        reasoning: true,
        contextWindow: 200000,
      },
      {
        provider: 'orion-anthropic',
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6 (Orion)',
        reasoning: true,
        contextWindow: 200000,
      },
    ];
    // "User has both": subscription anthropic/claude-sonnet-4-6 (from mockModels)
    // PLUS the two orion-anthropic entries.
    const bothTransportsModels = [...mocks.mockModels, ...internalModels];
    // "Credits only": no subscription anthropic model at all — orion-anthropic is
    // the sole Claude route.
    const orionOnlyModels = [
      ...mocks.mockModels.filter((m) => m.provider !== 'anthropic'),
      ...internalModels,
    ];
    const mockAvailable = (models: typeof bothTransportsModels) => {
      mocks.mockModelRegistry.getAvailable.mockReturnValue(models);
      mocks.mockModelRegistry.find.mockImplementation(
        (provider: string, modelId: string) =>
          models.find((m) => m.provider === provider && m.id === modelId) || null,
      );
    };

    describe('across transport availability', () => {
        describe('user has both subscription + orion-anthropic transports', () => {
          beforeEach(() => mockAvailable(bothTransportsModels));

          it('list presents ONE anthropic/claude-* row per id, no orion-anthropic slug', async () => {
            const { tools } = createOrionTools(buildDeps());
            const tool = findSwitchModelTool(tools);

            const result = await tool.execute('call-1', { action: 'list' });

            // sonnet (on both) → single subscription row; opus (orion-only) →
            // relabeled to the unified slug. The internal slug never surfaces.
            expect(result.content[0].text).toContain('anthropic/claude-sonnet-4-6');
            expect(result.content[0].text).toContain('anthropic/claude-opus-4-8');
            expect(result.content[0].text).not.toContain('orion-anthropic/');
            // Exactly one row (the sonnet dup) was collapsed.
            expect(result.details.count).toBe(bothTransportsModels.length - 1);
          });

          it('search presents the same unified view', async () => {
            const { tools } = createOrionTools(buildDeps());
            const tool = findSwitchModelTool(tools);

            const result = await tool.execute('call-1', {
              action: 'search',
              query: 'claude',
            });

            expect(result.content[0].text).toContain('anthropic/claude-sonnet-4-6');
            expect(result.content[0].text).toContain('anthropic/claude-opus-4-8');
            expect(result.content[0].text).not.toContain('orion-anthropic/');
          });

          it('switch anthropic/<id> present on the subscription uses the subscription transport', async () => {
            const emit = vi.fn();
            const mockSetModel = vi.fn();
            const { tools, sessionRef } = createOrionTools(buildDeps({ emit }));
            sessionRef.current = {
              setModel: mockSetModel,
              agent: { state: { model: null } },
            };

            const tool = findSwitchModelTool(tools);
            const result = await tool.execute('call-1', {
              action: 'switch',
              query: 'anthropic/claude-sonnet-4-6',
            });

            expect(result.details.switched).toBe(true);
            expect(result.details.provider).toBe('anthropic');
            // The native subscription model was set (not the orion-anthropic dup).
            expect(mockSetModel).toHaveBeenCalledWith(
              expect.objectContaining({ provider: 'anthropic', id: 'claude-sonnet-4-6' }),
            );
            // Real transport reported on the telemetry event.
            expect(emit).toHaveBeenCalledWith(
              expect.objectContaining({ type: 'modelChange', provider: 'anthropic' }),
            );
          });

          it('switch anthropic/<id> present only on orion-anthropic falls back transparently', async () => {
            const emit = vi.fn();
            const mockSetModel = vi.fn();
            const { tools, sessionRef } = createOrionTools(buildDeps({ emit }));
            sessionRef.current = {
              setModel: mockSetModel,
              agent: { state: { model: null } },
            };

            const tool = findSwitchModelTool(tools);
            // claude-opus-4-8 lives ONLY on orion-anthropic — the user still
            // targets the unified `anthropic/` slug they saw in list.
            const result = await tool.execute('call-1', {
              action: 'switch',
              query: 'anthropic/claude-opus-4-8',
            });

            expect(result.details.switched).toBe(true);
            // Agent-facing: unified label.
            expect(result.details.provider).toBe('anthropic');
            expect(result.content[0].text).toContain('anthropic/claude-opus-4-8');
            // The REAL orion-anthropic transport was set + reported on telemetry.
            expect(mockSetModel).toHaveBeenCalledWith(
              expect.objectContaining({ provider: 'orion-anthropic', id: 'claude-opus-4-8' }),
            );
            expect(emit).toHaveBeenCalledWith(
              expect.objectContaining({ type: 'modelChange', provider: 'orion-anthropic' }),
            );
          });
        });

        describe('orion-anthropic is the only Claude route (no subscription)', () => {
          beforeEach(() => mockAvailable(orionOnlyModels));

          it('list relabels orion-anthropic to anthropic — never hides the only Claude', async () => {
            const { tools } = createOrionTools(buildDeps());
            const tool = findSwitchModelTool(tools);

            const result = await tool.execute('call-1', { action: 'list' });

            expect(result.content[0].text).toContain('anthropic/claude-sonnet-4-6');
            expect(result.content[0].text).toContain('anthropic/claude-opus-4-8');
            expect(result.content[0].text).not.toContain('orion-anthropic/');
            // No dup to collapse — every model is kept (just relabeled).
            expect(result.details.count).toBe(orionOnlyModels.length);
          });

          it('switch anthropic/<id> routes to orion-anthropic (the only transport)', async () => {
            const emit = vi.fn();
            const mockSetModel = vi.fn();
            const { tools, sessionRef } = createOrionTools(buildDeps({ emit }));
            sessionRef.current = {
              setModel: mockSetModel,
              agent: { state: { model: null } },
            };

            const tool = findSwitchModelTool(tools);
            const result = await tool.execute('call-1', {
              action: 'switch',
              query: 'anthropic/claude-sonnet-4-6',
            });

            expect(result.details.switched).toBe(true);
            expect(result.details.provider).toBe('anthropic');
            expect(mockSetModel).toHaveBeenCalledWith(
              expect.objectContaining({ provider: 'orion-anthropic', id: 'claude-sonnet-4-6' }),
            );
            expect(emit).toHaveBeenCalledWith(
              expect.objectContaining({ type: 'modelChange', provider: 'orion-anthropic' }),
            );
          });

          it('a bare name-match still resolves and switches', async () => {
            const mockSetModel = vi.fn();
            const { tools, sessionRef } = createOrionTools(buildDeps());
            sessionRef.current = {
              setModel: mockSetModel,
              agent: { state: { model: null } },
            };

            const tool = findSwitchModelTool(tools);
            const result = await tool.execute('call-1', {
              action: 'switch',
              query: 'claude-opus-4-8',
            });

            expect(result.details.switched).toBe(true);
            expect(result.details.provider).toBe('anthropic');
            expect(mockSetModel).toHaveBeenCalledWith(
              expect.objectContaining({ provider: 'orion-anthropic', id: 'claude-opus-4-8' }),
            );
          });
        });
      });
  });

  // ===========================================================================
  // Unknown action
  // ===========================================================================

  describe('unknown action', () => {
    it('returns error for unrecognized action', async () => {
      const { tools } = createOrionTools(buildDeps());
      const tool = findSwitchModelTool(tools);

      const result = await tool.execute('call-1', { action: 'invalid' });

      expect(result.details.error).toBe(true);
      expect(result.content[0].text).toContain('Unknown action: invalid');
    });
  });
});
