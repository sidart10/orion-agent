/**
 * Pi Tools Tests
 *
 * Tests that createOrionTools() creates Pi-compatible ToolDefinition objects
 * that correctly bridge Orion's memory search to the Pi agent tool system.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const modelRegistryMocks = vi.hoisted(() => {
  const available = [
    {
      provider: 'openai-codex',
      id: 'gpt-5.3-codex',
      name: 'GPT-5.3 Codex',
      reasoning: true,
      contextWindow: 200000,
    },
    {
      provider: 'google',
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      reasoning: false,
      contextWindow: 1000000,
    },
  ];
  const modelRegistry = {
    getAvailable: vi.fn(() => available),
    find: vi.fn((provider: string, modelId: string) =>
      available.find((model) => model.provider === provider && model.id === modelId),
    ),
    hasConfiguredAuth: vi.fn(() => true),
  };
  return { available, modelRegistry };
});

vi.mock('../../../../src-tauri/sidecar/engine/pi-model-registry.mjs', () => ({
  getOrCreateModelRegistry: () => ({ modelRegistry: modelRegistryMocks.modelRegistry }),
  ORION_ANTHROPIC_PROVIDER: 'orion-anthropic',
}));

// Stub local sidecar modules whose static import chain pulls in
// @earendil-works/pi-coding-agent -> @earendil-works/pi-tui, where pi-tui's
// `import { EventEmitter } from "events"` crashes under Vitest's Vite
// transform with "Class extends value undefined". Mocking the heavy
// packages by their bare specifier doesn't intercept under
// `server.deps.inline`, so we mock the local .mjs files that pull them
// in. Tests only exercise createOrionTools() for knowledge_search +
// TodoWrite paths, which never call into these stubbed modules.
// ISS-20260419-015.
vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn(),
}));

import {
  createOrionTools as createOrionToolsRaw,
  describeToolWithOptionalServer,
  populateChildToolset,
  UNSAFE_FOR_CHILDREN,
} from '../../../../src-tauri/sidecar/engine/pi-tools.mjs';
import { runSubagent } from '../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs';
import { executeChain } from '../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs';
import { executeParallel } from '../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs';
import {
  assertTrustedRunPolicyContext,
  createRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import {
  createPiTurnBinding,
  refreshPiTurnBinding,
} from '../../../../src-tauri/sidecar/engine/pi-turn-binding.mjs';

function makeRunPolicyContext(root: string) {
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

const DEFAULT_RUN_POLICY_CONTEXT = makeRunPolicyContext('/');
function createOrionTools(options: Record<string, any> = {}) {
  return createOrionToolsRaw({
    ...options,
    runPolicyContext: options.runPolicyContext ?? DEFAULT_RUN_POLICY_CONTEXT,
  });
}

describe('createOrionTools', () => {
  const mockLog = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ORION_CODEX_LIVE_SMOKE;
    delete process.env.ORION_CONTAIN_CODEX;
  });

  // ===========================================================================
  // Tool creation
  // ===========================================================================

  describe('tool registration', () => {
    it('returns knowledge_search tool when invoke is provided', () => {
      const mockInvoke = vi.fn();
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });

      const names = tools.map((t: any) => t.name);
      expect(names).toContain('knowledge_search');
      expect(names).toContain('TodoWrite');
    });

    it('returns only TodoWrite when invoke is null', () => {
      const { tools } = createOrionTools({ invoke: null, log: mockLog });
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe('TodoWrite');
    });

    it('returns only TodoWrite when invoke is undefined', () => {
      const { tools } = createOrionTools({ invoke: undefined, log: mockLog });
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe('TodoWrite');
    });

    it('registers spawn_subagent only with a trusted RunPolicyContext', () => {
      const route = {
        engine: 'pi',
        provider: 'google',
        modelId: 'gemini-2.5-flash',
      };
      const trusted = createOrionTools({
        invoke: null,
        log: mockLog,
        cwd: '/',
        route,
      });
      const missing = createOrionToolsRaw({
        invoke: null,
        log: mockLog,
        cwd: '/',
        route,
      });
      const forged = createOrionToolsRaw({
        invoke: null,
        log: mockLog,
        cwd: '/',
        route,
        runPolicyContext: { ...DEFAULT_RUN_POLICY_CONTEXT },
      });

      expect(trusted.tools.map((tool: any) => tool.name)).toContain('spawn_subagent');
      expect(missing.tools.map((tool: any) => tool.name)).not.toContain('spawn_subagent');
      expect(forged.tools.map((tool: any) => tool.name)).not.toContain('spawn_subagent');
    });

    it('fails closed on flattened external tools in no-user contexts while retaining trusted Orion tools', () => {
      const mcpManager = { callTool: vi.fn() };
      const externalMcpToolDefs = [
        {
          serverName: 'external-docs',
          tools: [
            {
              name: 'search',
              description: 'External search',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        },
      ];
      const { tools } = createOrionTools({
        invoke: vi.fn(),
        log: mockLog,
        mcpManager,
        proxyInternalMcp: false,
        externalMcpToolDefs,
        noUserAvailable: true,
      });

      const names = tools.map((tool: any) => tool.name);
      expect(names).toContain('knowledge_search');
      expect(names).not.toContain('mcp__external-docs__search');
      expect(names).not.toContain('mcp');
    });

    it('exposes flattened external tools only with the explicit no-user permission-safe flag', () => {
      const { tools } = createOrionTools({
        invoke: vi.fn(),
        log: mockLog,
        mcpManager: { callTool: vi.fn() },
        proxyInternalMcp: false,
        externalMcpToolDefs: [
          {
            serverName: 'external-docs',
            tools: [
              {
                name: 'search',
                description: 'External search',
                inputSchema: { type: 'object', properties: {} },
              },
            ],
          },
        ],
        noUserAvailable: true,
        noUserExternalToolsPermissionSafe: true,
      });

      expect(tools.map((tool: any) => tool.name)).toContain('mcp__external-docs__search');
    });
  });

  describe('switch_model provider containment', () => {
    function buildSwitchTool() {
      const emit = vi.fn();
      const setModel = vi.fn();
      const { tools, sessionRef } = createOrionTools({
        invoke: null,
        log: mockLog,
        emit,
        getRequestId: () => 'req-switch',
        capabilities: { model_switch_mode: 'enabled' },
      });
      sessionRef.current = {
        setModel,
        agent: { state: { model: { provider: 'google', id: 'gemini-old' } } },
      };
      return {
        emit,
        setModel,
        tool: tools.find((tool: any) => tool.name === 'switch_model'),
      };
    }

    it('omits contained providers from list and search', async () => {
      process.env.ORION_CONTAIN_CODEX = '1';
      const { tool } = buildSwitchTool();
      const listed = await tool.execute('list-call', { action: 'list' });
      expect(listed.content[0].text).toContain('google/gemini-2.5-flash');
      expect(listed.content[0].text).not.toContain('openai-codex');

      const searched = await tool.execute('search-call', {
        action: 'search',
        query: 'codex',
      });
      expect(searched.details.count).toBe(0);
      expect(searched.content[0].text).toBe('No models matching your search.');
    });

    it('rejects an explicit contained switch before registry lookup or setModel', async () => {
      process.env.ORION_CONTAIN_CODEX = '1';
      const { tool, setModel, emit } = buildSwitchTool();
      modelRegistryMocks.modelRegistry.find.mockClear();

      const result = await tool.execute('switch-call', {
        action: 'switch',
        provider: 'openai-codex',
        modelId: 'gpt-5.3-codex',
      });

      expect(result.details).toMatchObject({
        error: true,
        code: 'CODEX_ROUTE_CONTAINED',
        reason: 'provider_contained',
      });
      expect(modelRegistryMocks.modelRegistry.find).not.toHaveBeenCalled();
      expect(setModel).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('spawn_subagent provider containment', () => {
    function buildSpawnTool() {
      const { tools } = createOrionTools({
        invoke: null,
        log: mockLog,
        cwd: '/vault',
        route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
        agentsDir: '/agents',
      });
      return tools.find((tool: any) => tool.name === 'spawn_subagent');
    }

    it.each([
      [
        'chain',
        {
          chain: [{ agent: 'general', task: 'one', model: 'openai-codex/gpt-5.3-codex' }],
        },
      ],
      [
        'parallel',
        {
          parallel: [{ agent: 'general', task: 'one', model: 'openai-codex/gpt-5.3-codex' }],
        },
      ],
    ])('rejects a contained %s override before the executor runs', async (mode, payload) => {
      process.env.ORION_CONTAIN_CODEX = '1';
      const tool = buildSpawnTool();
      const result = await tool.execute('spawn-call', {
        prompt: 'delegate',
        mode,
        ...payload,
      });

      expect(result.details).toMatchObject({
        error: true,
        mode,
        code: 'CODEX_ROUTE_CONTAINED',
        reason: 'provider_contained',
      });
      expect(executeChain).not.toHaveBeenCalled();
      expect(executeParallel).not.toHaveBeenCalled();
      expect(runSubagent).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // ask_user_question noUserAvailable auto-deny (D11/D13, PLAN-askuserquestion-v2 1a.1)
  // ===========================================================================

  describe('ask_user_question noUserAvailable auto-deny', () => {
    const buildTools = (noUserAvailable: boolean) => {
      const emit = vi.fn();
      const { tools } = createOrionTools({
        invoke: null,
        log: mockLog,
        emit,
        getRequestId: () => 'req-1',
        getConversationId: () => 'conv-1',
        noUserAvailable,
      });
      return { emit, tool: tools.find((t: any) => t.name === 'ask_user_question') };
    };

    it('auto-denies without emitting a questionRequest when noUserAvailable', async () => {
      const { emit, tool } = buildTools(true);
      expect(tool).toBeDefined();

      const result = await tool.execute(
        'call-1',
        { question: 'Which one?' },
        undefined,
        undefined,
        {},
      );

      // No questionRequest emitted — nothing waits on pendingQuestions.
      expect(emit).not.toHaveBeenCalled();
      expect(result.details).toMatchObject({ answered: false, autoDenied: true });
      expect(result.content[0].text).toContain('no user is present');
      expect(result.content[0].text).toContain('reasonable assumption');
    });

    it('still registers the tool (surface stays stable) and emits when a user IS available', () => {
      const { tool } = buildTools(false);
      expect(tool).toBeDefined();
      // Interactive behavior (emit + wait) is covered by the question-flow
      // integration suites; here we only pin registration parity.
    });

    it('requires at least two options and does not emit malformed questionRequest events', async () => {
      const { emit, tool } = buildTools(false);
      expect(tool).toBeDefined();
      expect(tool.parameters.required).toContain('options');
      expect(tool.parameters.properties.options.minItems).toBe(2);

      const result = await tool.execute(
        'call-2',
        { question: 'What is your name?' },
        undefined,
        undefined,
        {},
      );

      expect(emit).not.toHaveBeenCalled();
      expect(result.details).toMatchObject({
        answered: false,
        invalid: true,
        reason: 'missing_options',
      });
      expect(result.content[0].text).toContain('requires at least two concrete options');
    });
  });

  // ===========================================================================
  // knowledge_search tool shape
  // ===========================================================================

  describe('knowledge_search tool definition', () => {
    it('has required ToolDefinition fields', () => {
      const mockInvoke = vi.fn();
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      expect(tool.name).toBe('knowledge_search');
      expect(tool.label).toBe('Knowledge Search');
      expect(tool.description).toBeTruthy();
      expect(tool.parameters).toBeDefined();
      expect(typeof tool.execute).toBe('function');
    });

    it('has promptSnippet for system prompt integration', () => {
      const mockInvoke = vi.fn();
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      expect(tool.promptSnippet).toBeTruthy();
      expect(tool.promptSnippet).toContain('knowledge_search');
    });

    it('parameters schema defines query (required) and maxResults (optional)', () => {
      const mockInvoke = vi.fn();
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      // TypeBox schema should have properties
      const props = tool.parameters.properties;
      expect(props.query).toBeDefined();
      expect(props.maxResults).toBeDefined();
      // query should be required
      expect(tool.parameters.required).toContain('query');
    });
  });

  // ===========================================================================
  // knowledge_search execution
  // ===========================================================================

  describe('knowledge_search execute', () => {
    it('calls invoke with correct arguments', async () => {
      const mockInvoke = vi.fn().mockResolvedValue([]);
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      await tool.execute('tc_001', { query: 'test query', maxResults: 3 });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'test query',
        maxResults: 3,
      });
    });

    it('defaults maxResults to 5 when not provided', async () => {
      const mockInvoke = vi.fn().mockResolvedValue([]);
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      await tool.execute('tc_002', { query: 'test' });

      expect(mockInvoke).toHaveBeenCalledWith('memory_search', {
        query: 'test',
        maxResults: 5,
      });
    });

    it('returns formatted results with content array', async () => {
      const mockResults = [
        {
          score: 0.85,
          source: 'conversation',
          path: '/vault/Projects/test',
          snippet: 'Found relevant context',
        },
        { score: 0.72, source: 'memory', path: null, snippet: 'Another result' },
      ];
      const mockInvoke = vi.fn().mockResolvedValue(mockResults);
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      const result = await tool.execute('tc_003', { query: 'test' });

      expect(result.content).toHaveLength(1);
      expect(result.content[0].type).toBe('text');
      expect(result.content[0].text).toContain('[1]');
      expect(result.content[0].text).toContain('0.85');
      expect(result.content[0].text).toContain('Found relevant context');
      expect(result.content[0].text).toContain('[2]');
      expect(result.content[0].text).toContain('Another result');
      expect(result.details.resultCount).toBe(2);
    });

    it('returns "no memories" message for empty results', async () => {
      const mockInvoke = vi.fn().mockResolvedValue([]);
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      const result = await tool.execute('tc_004', { query: 'nonexistent' });

      expect(result.content[0].text).toBe('No relevant memories found.');
      expect(result.details.resultCount).toBe(0);
    });

    it('returns "no memories" message for null results', async () => {
      const mockInvoke = vi.fn().mockResolvedValue(null);
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      const result = await tool.execute('tc_005', { query: 'test' });

      expect(result.content[0].text).toBe('No relevant memories found.');
    });

    it('handles invoke errors gracefully', async () => {
      const mockInvoke = vi.fn().mockRejectedValue(new Error('Connection refused'));
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      const result = await tool.execute('tc_006', { query: 'test' });

      expect(result.content[0].text).toContain('Error searching memory');
      expect(result.content[0].text).toContain('Connection refused');
      expect(result.details.error).toBe(true);
    });

    it('logs errors to the log function', async () => {
      const mockInvoke = vi.fn().mockRejectedValue(new Error('DB error'));
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      await tool.execute('tc_007', { query: 'test' });

      expect(mockLog).toHaveBeenCalledWith(
        expect.stringContaining('[pi-tools] knowledge_search error'),
      );
    });

    it('handles results with missing fields gracefully', async () => {
      const mockResults = [
        { score: undefined, source: undefined, path: undefined, snippet: undefined },
      ];
      const mockInvoke = vi.fn().mockResolvedValue(mockResults);
      const { tools } = createOrionTools({ invoke: mockInvoke, log: mockLog });
      const tool = tools[0];

      const result = await tool.execute('tc_008', { query: 'test' });

      // Should not throw, should produce some text
      expect(result.content).toHaveLength(1);
      expect(result.content[0].type).toBe('text');
      expect(result.details.resultCount).toBe(1);
    });
  });
});

// ============================================================================
// VAL-002: Defense-in-depth empty-text envelope guard for spawn_subagent
// ============================================================================
//
// VAL-001 (W1) fixed runSingleAttempt so the Pi SDK empty-text path no longer
// produces {text: '', error: null, exitCode: 0}. VAL-002 adds a layered guard
// at the spawn_subagent envelope so that ANY empty-text success is treated as
// a failure rather than masked by the placeholder '(subagent produced no
// output)'. The placeholder is removed; the empty-text branch routes into the
// existing ERROR envelope shape.
//
// We mock runSubagent at the return-value boundary (per VAL-A01 second
// answer). That exercises envelope logic only, not the SDK message stream.

describe('spawn_subagent envelope (VAL-002)', () => {
  const mockLog = vi.fn();
  const mockRoute = { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' };
  const mockCwd = '/tmp/test-cwd';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function getSpawnSubagent() {
    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      cwd: mockCwd,
      route: mockRoute,
    });
    const tool = tools.find((t: any) => t.name === 'spawn_subagent');
    if (!tool) throw new Error('spawn_subagent tool not registered');
    return tool;
  }

  it('redirects empty-text success to error envelope (defense-in-depth guard)', async () => {
    // Stub runSubagent to return the legacy "silent failure" shape:
    // empty text, NO error, exitCode 0. Pre-VAL-002 this would hit the
    // SUCCESS envelope at lines 505-519 with the placeholder fallback.
    // Post-VAL-002 it must route to the ERROR envelope.
    (runSubagent as any).mockResolvedValue({
      agent: 'general',
      task: 'do something',
      text: '',
      exitCode: 0,
      error: null,
      cancelled: false,
      agentName: 'general',
      model: 'google/gemini-2.5-flash',
      attemptedModels: ['google/gemini-2.5-flash'],
      modelAttempts: [],
      usage: { input: 100, output: 0 },
    });

    const tool = getSpawnSubagent();
    const result = await tool.execute('tc_val002_a', { mode: 'single', prompt: 'do something' });

    // Must be ERROR envelope shape, not SUCCESS-with-placeholder.
    expect(result.details.error).toBe(true);
    expect(result.content[0].type).toBe('text');
    // Placeholder must NOT leak to the model.
    expect(result.content[0].text).not.toBe('(subagent produced no output)');
    // Charcount must NOT be set (that field belongs to the success envelope).
    expect(result.details.charCount).toBeUndefined();
    expect(result.details.mode).toBe('single');
    expect(result.details.attemptedModels).toEqual(['google/gemini-2.5-flash']);
  });

  it('also redirects whitespace-only text to error envelope', async () => {
    (runSubagent as any).mockResolvedValue({
      agent: 'general',
      task: 'do something',
      text: '   \n\t  \n',
      exitCode: 0,
      error: null,
      cancelled: false,
      model: 'google/gemini-2.5-flash',
      attemptedModels: ['google/gemini-2.5-flash'],
      modelAttempts: [],
      usage: { input: 100, output: 0 },
    });

    const tool = getSpawnSubagent();
    const result = await tool.execute('tc_val002_ws', { mode: 'single', prompt: 'do something' });

    expect(result.details.error).toBe(true);
    expect(result.details.charCount).toBeUndefined();
  });

  it('preserves existing ERROR envelope when runSubagent reports error + exitCode 1 (regression)', async () => {
    (runSubagent as any).mockResolvedValue({
      agent: 'general',
      task: 'do something',
      text: '',
      exitCode: 1,
      error: 'EMPTY_QUERY_RESULT',
      cancelled: false,
      model: 'google/gemini-2.5-flash',
      attemptedModels: ['google/gemini-2.5-flash'],
      modelAttempts: [],
      usage: { input: 100, output: 0 },
    });

    const tool = getSpawnSubagent();
    const result = await tool.execute('tc_val002_b', { mode: 'single', prompt: 'do something' });

    expect(result.details.error).toBe(true);
    expect(result.content[0].text).toContain('EMPTY_QUERY_RESULT');
    expect(result.details.mode).toBe('single');
    expect(result.details.attemptedModels).toEqual(['google/gemini-2.5-flash']);
    expect(result.details.charCount).toBeUndefined();
  });

  it('preserves SUCCESS envelope shape when text is non-empty (regression)', async () => {
    (runSubagent as any).mockResolvedValue({
      agent: 'general',
      task: 'do something',
      text: 'real subagent output',
      exitCode: 0,
      error: null,
      cancelled: false,
      model: 'google/gemini-2.5-flash',
      attemptedModels: ['google/gemini-2.5-flash'],
      modelAttempts: [],
      usage: { input: 100, output: 50 },
    });

    const tool = getSpawnSubagent();
    const result = await tool.execute('tc_val002_c', { mode: 'single', prompt: 'do something' });

    expect(result.details.error).toBeUndefined();
    expect(result.content[0].text).toBe('real subagent output');
    expect(result.details.mode).toBe('single');
    expect(result.details.charCount).toBe('real subagent output'.length);
    expect(result.details.usage).toEqual({ input: 100, output: 50 });
  });
});

// ============================================================================
// VAL-003: spawn_subagent envelope surfaces empty-candidates reason + agent
// ============================================================================
//
// When runSubagent's empty-candidates early-exit (pi-subagent-runner.mjs:1042-1060)
// returns its SubagentResult — { text: "", exitCode: 1,
// error: "No model available for subagent execution", agent: "<slug>",
// attemptedModels: [] } — the W2 envelope (pi-tools.mjs:498-516) MUST surface
// both pieces of context to the caller:
//
//   - content[0].text  →  user-readable string mentioning "No model available"
//   - details.agentName →  the agent slug, so the activity-stream row can
//                         attribute the failure to the right agent
//
// This test mocks runSubagent at the return-value boundary (same boundary as
// the VAL-002 envelope tests above) and asserts the envelope contract.
// VAL-003 is verified-no-op — pinning the contract that W1+W2 already produce.

describe('spawn_subagent envelope (VAL-003 empty-candidates)', () => {
  const mockLog = vi.fn();
  const mockRoute = { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' };
  const mockCwd = '/tmp/test-cwd';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function getSpawnSubagent() {
    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      cwd: mockCwd,
      route: mockRoute,
    });
    const tool = tools.find((t: any) => t.name === 'spawn_subagent');
    if (!tool) throw new Error('spawn_subagent tool not registered');
    return tool;
  }

  it("surfaces 'No model available' reason in content[0].text for empty-candidates result", async () => {
    // Shape produced by pi-subagent-runner.mjs:1044-1059 makeErrorResult call:
    // empty text, error string, exitCode 1, attemptedModels: [].
    (runSubagent as any).mockResolvedValue({
      agent: 'no-model-agent',
      task: 'do something',
      text: '',
      exitCode: 1,
      error: 'No model available for subagent execution',
      cancelled: false,
      model: null,
      attemptedModels: [],
      modelAttempts: [],
      usage: { input: 0, output: 0 },
    });

    const tool = getSpawnSubagent();
    const result = await tool.execute('tc_val003_a', {
      mode: 'single',
      prompt: 'do something',
      agent: 'no-model-agent',
    });

    // ERROR envelope shape — W2's guard at pi-tools.mjs:498 routes here.
    expect(result.details.error).toBe(true);

    // content[0].text must be user-readable AND mention "No model" so the
    // model (parent agent) can interpret the failure and choose a recovery
    // path — without this, the failure is opaque.
    expect(result.content[0].type).toBe('text');
    expect(result.content[0].text).toMatch(/no model available/i);
    expect(result.content[0].text).toContain('No model available for subagent execution');
    // Guard against the legacy placeholder leaking through.
    expect(result.content[0].text).not.toBe('(subagent produced no output)');

    // details.agentName must preserve the failing agent's slug for activity-
    // stream attribution. (Agent name in the envelope, not in the text — the
    // structured detail is the right place for it.)
    expect(result.details.agentName).toBe('no-model-agent');

    // attemptedModels must reflect the empty-candidates reality so callers
    // can distinguish "no model was available" from "every fallback failed".
    expect(result.details.attemptedModels).toEqual([]);

    // SUCCESS-only fields must not leak.
    expect(result.details.charCount).toBeUndefined();
    expect(result.details.mode).toBe('single');
  });

  it('preserves agent slug + reason even when route was never set', async () => {
    // Variant: agent slug differs from the typical "general" default — confirm
    // the envelope does not hardcode agent name and that it round-trips
    // whatever runSubagent returned.
    (runSubagent as any).mockResolvedValue({
      agent: 'custom-no-model-slug',
      task: 'analyze repo',
      text: '',
      exitCode: 1,
      error: 'No model available for subagent execution',
      cancelled: false,
      model: null,
      attemptedModels: [],
      modelAttempts: [],
      usage: { input: 0, output: 0 },
    });

    const tool = getSpawnSubagent();
    const result = await tool.execute('tc_val003_b', {
      mode: 'single',
      prompt: 'analyze repo',
      agent: 'custom-no-model-slug',
    });

    expect(result.details.error).toBe(true);
    expect(result.details.agentName).toBe('custom-no-model-slug');
    expect(result.content[0].text).toMatch(/no model available/i);
  });
});

// ===========================================================================
// describeToolWithOptionalServer (VAL-005)
// ===========================================================================
//
// Verifies that the function correctly awaits the Promise returned by
// manager.describeTool() before comparing candidate.server === serverName.
// Without `await`, candidate is a Promise object whose .server property is
// undefined, so Path A always rejects and the function falls through to
// Path B even when describeTool resolves to the requested server.

describe('describeToolWithOptionalServer awaits Promise + correctly identifies scoped server', () => {
  const mockLog = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('takes Path A when describeTool resolves to the requested server', async () => {
    const fullRecord = {
      name: 'foo',
      server: 'gemini',
      description: 'description x',
      inputSchema: { type: 'object', properties: {} },
    };
    const manager = {
      describeTool: vi.fn().mockResolvedValue(fullRecord),
      serverNames: ['gemini', 'openai'],
      // listTools should NOT be called when Path A succeeds. If the bug is
      // present (no await), Path A rejects and the function falls through
      // to Path B which calls listTools — making this fail in two ways:
      // (a) the returned object would be the Path B shape, not fullRecord,
      // (b) listTools mock would record a call.
      listTools: vi.fn().mockResolvedValue([]),
    };

    const result = await describeToolWithOptionalServer(manager, 'foo', 'gemini', mockLog);

    // Path A returns the full record verbatim (preserves inputSchema).
    expect(result).toBe(fullRecord);
    expect(result?.server).toBe('gemini');
    expect(result?.inputSchema).toEqual({ type: 'object', properties: {} });

    // Path A short-circuits — listTools must not run.
    expect(manager.listTools).not.toHaveBeenCalled();
  });

  it('falls through to Path B when describeTool resolves to a different server (shadowing guard)', async () => {
    // describeTool resolves to a tool owned by 'openai', but caller asked
    // for 'gemini'. Path A must reject, Path B walks the requested server.
    const externalRecord = {
      name: 'foo',
      server: 'openai',
      description: 'external shadow',
      inputSchema: { type: 'object' },
    };
    const geminiTool = {
      name: 'foo',
      description: 'gemini-owned foo',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    };
    const manager = {
      describeTool: vi.fn().mockResolvedValue(externalRecord),
      serverNames: ['gemini', 'openai'],
      listTools: vi.fn().mockResolvedValue([geminiTool]),
    };

    const result = await describeToolWithOptionalServer(manager, 'foo', 'gemini', mockLog);

    // Path B result: server forced to requested, schema/description from listTools.
    expect(result).toEqual({
      name: 'foo',
      server: 'gemini',
      description: 'gemini-owned foo',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    });
    expect(manager.listTools).toHaveBeenCalledWith('gemini');
  });
});

// ============================================================================
// VAL-006-VERIFY: spawn_subagent toolsRef closure capture timing (contract lock)
// ============================================================================
//
// VAL-006 was downgraded to verify-first because the premortem flagged the
// race window as speculative. Worker W5 verified that `handler.mjs` populates
// `toolsRef.current` UNCONDITIONALLY at lines 2515-2540 — before
// `runPiAgentQuery` is called (line 2617), and `runPiAgentQuery` is the only
// site where the Pi SDK starts the model loop that can invoke
// spawn_subagent.execute(). No code path leaves toolsRef empty after
// buildPiCustomTools returns; both branches of the `if (toolMiddleware.length
// > 0)` block assign to toolsRef.current. Closure capture is by-reference at
// pi-tools.mjs:407 (`toolsRef?.current || []`), read at execute-time, so any
// post-creation mutation is visible.
//
// Because the bug is not reproducible under realistic conditions, no
// production code change is shipped. Instead these tests CONTRACT-LOCK the
// existing semantics so that if a future refactor moves the populate-site
// after the Pi SDK begins the model loop, OR introduces eager copying of
// toolsRef.current at tool-creation time, the failure surfaces here.
//
// Tests assert:
//  1. Mutating toolsRef.current AFTER tool creation but BEFORE execute() is
//     observable to the spawn_subagent.execute() callback (closure-by-reference).
//  2. An empty toolsRef.current is gracefully forwarded as customTools: [] to
//     runSubagent — NOT silently swallowed, NOT a hard error. (The child session
//     still has its own base tools wired in pi-subagent-runner.mjs:385-390.)
//  3. The pi-tools.mjs:407 fallback (`|| []`) handles toolsRef.current=null
//     and toolsRef.current=undefined identically to an empty array.

describe('spawn_subagent toolsRef closure capture (VAL-006-VERIFY contract lock)', () => {
  const mockLog = vi.fn();
  const mockRoute = { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' };
  const mockCwd = '/tmp/test-cwd';

  beforeEach(() => {
    vi.clearAllMocks();
    // Default: runSubagent returns a successful, non-empty result so the
    // SUCCESS envelope path is exercised (we only care about what got
    // forwarded as customTools, not the envelope itself — that's VAL-002).
    (runSubagent as any).mockResolvedValue({
      agent: 'general',
      task: 'noop',
      text: 'ok',
      exitCode: 0,
      error: null,
      cancelled: false,
      model: 'google/gemini-2.5-flash',
      attemptedModels: ['google/gemini-2.5-flash'],
      modelAttempts: [],
      usage: { input: 1, output: 1 },
    });
  });

  it('forwards mutations to toolsRef.current made AFTER tool creation (closure-by-reference)', async () => {
    // Build the tool with toolsRef in its initial empty state, mirroring
    // what handler.mjs does at line 2409 (buildPiCustomTools returns BEFORE
    // line 2515-2540 mutates toolsRef.current).
    const { tools, toolsRef } = createOrionTools({
      invoke: null,
      log: mockLog,
      cwd: mockCwd,
      route: mockRoute,
    });
    const tool = tools.find((t: any) => t.name === 'spawn_subagent');
    if (!tool) throw new Error('spawn_subagent not registered');

    // Initial state — empty array (matches pi-tools.mjs:69 default).
    expect(toolsRef.current).toEqual([]);

    // Mutation happens AFTER createOrionTools returns, BEFORE execute fires.
    // This is the production timing: handler.mjs lines 2515-2540 run before
    // line 2617 runPiAgentQuery awaits the SDK.
    const fakeWrappedTool = {
      name: 'fake_tool',
      label: 'Fake',
      description: '',
      parameters: {},
      execute: vi.fn(),
    };
    toolsRef.current = [fakeWrappedTool];

    await tool.execute('tc_val006_a', { mode: 'single', prompt: 'noop' });

    // runSubagent must have been called with the post-mutation customTools.
    // If a future refactor introduced eager-copy at tool-creation time, this
    // would receive [] and the assertion fails — surfacing the regression.
    expect(runSubagent).toHaveBeenCalledTimes(1);
    const passedOpts = (runSubagent as any).mock.calls[0][2];
    expect(passedOpts.customTools).toEqual([fakeWrappedTool]);
  });

  it('forwards an empty toolsRef.current as customTools: [] (not a hard failure)', async () => {
    // Production reaches this state when the user has no MCP servers, no
    // Composio toolkits, and the post-filter at handler.mjs:2521/2531 removes
    // all built-in tools (ask_user_question, TodoWrite, spawn_subagent,
    // switch_model). The child session still gets its own base tools wired
    // by pi-subagent-runner.mjs:385-390 (createCodingTools / createGrepTool /
    // createFindTool / createLsTool), so an empty customTools is a legit
    // runtime state, not an error.
    const { tools, toolsRef } = createOrionTools({
      invoke: null,
      log: mockLog,
      cwd: mockCwd,
      route: mockRoute,
    });
    const tool = tools.find((t: any) => t.name === 'spawn_subagent');
    if (!tool) throw new Error('spawn_subagent not registered');

    // Leave toolsRef.current as [] (default).
    expect(toolsRef.current).toEqual([]);

    const result = await tool.execute('tc_val006_b', { mode: 'single', prompt: 'noop' });

    // Must not throw, must not surface error envelope on this account alone.
    expect(result.details.error).toBeUndefined();
    expect(runSubagent).toHaveBeenCalledTimes(1);
    const passedOpts = (runSubagent as any).mock.calls[0][2];
    expect(passedOpts.customTools).toEqual([]);
  });

  it('handles null toolsRef.current via the `|| []` fallback at pi-tools.mjs:407', async () => {
    // Defensive: if some future bug NULLs out toolsRef.current (instead of
    // assigning []), the existing `toolsRef?.current || []` fallback at line
    // 407 must keep the call shape valid rather than crashing inside
    // runSubagent with `customTools=null`.
    const { tools, toolsRef } = createOrionTools({
      invoke: null,
      log: mockLog,
      cwd: mockCwd,
      route: mockRoute,
    });
    const tool = tools.find((t: any) => t.name === 'spawn_subagent');
    if (!tool) throw new Error('spawn_subagent not registered');

    (toolsRef as any).current = null;

    await tool.execute('tc_val006_c', { mode: 'single', prompt: 'noop' });

    expect(runSubagent).toHaveBeenCalledTimes(1);
    const passedOpts = (runSubagent as any).mock.calls[0][2];
    expect(passedOpts.customTools).toEqual([]);
  });
});

describe('spawn_subagent child security propagation', () => {
  const route = { engine: 'pi' as const, provider: 'openrouter', modelId: 'test-model' };
  const canUseTool = vi.fn();
  const capabilities = {
    code_execution_mode: 'disabled',
    file_edit_mode: 'read_only',
    pi_sandbox: { enabled: true, filesystem: { allowRead: ['/tmp'] } },
  };
  const expectedSecurity = {
    canUseTool,
    noUserAvailable: false,
    capabilities,
    sandboxPolicyOverride: capabilities.pi_sandbox,
    sandboxEnabled: true,
    commandPrefixBypass: ['orion'],
    deniedCommandPrefixes: ['codex'],
  };
  let policyRoot = '';
  let runPolicyContext: ReturnType<typeof makeRunPolicyContext>;

  function buildSpawn() {
    const { tools } = createOrionTools({
      invoke: null,
      log: vi.fn(),
      cwd: policyRoot,
      route,
      runPolicyContext,
      canUseTool,
      noUserAvailable: true,
      capabilities,
      commandPrefixBypass: ['orion'],
      deniedCommandPrefixes: ['codex'],
    });
    const spawn = tools.find((tool: any) => tool.name === 'spawn_subagent');
    if (!spawn) throw new Error('spawn_subagent not registered');
    return spawn;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    policyRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-child-policy-')));
    runPolicyContext = makeRunPolicyContext(policyRoot);
    (runSubagent as any).mockResolvedValue({
      agent: 'general',
      task: 'task',
      text: 'ok',
      exitCode: 0,
      error: null,
      cancelled: false,
      model: 'openrouter/test-model',
      attemptedModels: ['openrouter/test-model'],
      modelAttempts: [],
      usage: { input: 1, output: 1 },
    });
  });

  afterEach(() => {
    rmSync(policyRoot, { recursive: true, force: true });
  });

  it('threads the bounded security contract through single mode', async () => {
    await buildSpawn().execute('single-security', {
      mode: 'single',
      prompt: 'task',
      agentName: 'general',
    });

    expect(runSubagent).toHaveBeenCalledWith(
      'general',
      'task',
      expect.objectContaining({
        ...expectedSecurity,
        cwd: policyRoot,
        runPolicyContext: expect.any(Object),
      }),
    );
    const child = (runSubagent as any).mock.calls[0][2].runPolicyContext;
    expect(assertTrustedRunPolicyContext(child).executionCwd).toBe(policyRoot);
    expect(child).not.toBe(runPolicyContext);
    expect(child.accessMode).toBe(runPolicyContext.accessMode);
    expect(child.activeRules).toBe(runPolicyContext.activeRules);
  });

  it('uses the current cached-turn authority, request, emitter, and writer', async () => {
    const turnTwoContext = makeRunPolicyContext(policyRoot);
    const turnOneEmit = vi.fn();
    const turnTwoEmit = vi.fn();
    const turnOneCanUseTool = vi.fn();
    const turnTwoCanUseTool = vi.fn();
    const turnOneWriter = { append: vi.fn() };
    const turnTwoWriter = { append: vi.fn() };
    const binding = createPiTurnBinding({
      requestId: 'request-1',
      conversationId: 'conversation-1',
      emit: turnOneEmit,
      canUseTool: turnOneCanUseTool,
      runPolicyContext,
      memoryInvoke: null,
      subagentWriter: turnOneWriter,
    });
    const { tools } = createOrionTools({
      invoke: null,
      log: vi.fn(),
      cwd: policyRoot,
      route,
      runPolicyContext,
      getRunPolicyContext: binding.getRunPolicyContext,
      emit: binding.emit,
      getRequestId: binding.getRequestId,
      getConversationId: binding.getConversationId,
      canUseTool: binding.canUseTool,
      subagentWriter: turnOneWriter,
      getSubagentWriter: binding.getSubagentWriter,
    });
    const spawn = tools.find((tool: any) => tool.name === 'spawn_subagent');
    if (!spawn) throw new Error('spawn_subagent not registered');

    refreshPiTurnBinding(binding, {
      requestId: 'request-2',
      conversationId: 'conversation-1',
      emit: turnTwoEmit,
      canUseTool: turnTwoCanUseTool,
      runPolicyContext: turnTwoContext,
      memoryInvoke: null,
      subagentWriter: turnTwoWriter,
    });
    await spawn.execute('turn-two-spawn', {
      mode: 'single',
      prompt: 'task',
      agentName: 'general',
    });

    const options = (runSubagent as any).mock.calls[0][2];
    expect(options.requestId).toBe('request-2');
    expect(options.subagentWriter).toBe(turnTwoWriter);
    expect(options.runPolicyContext.activeRules).toBe(turnTwoContext.activeRules);
    expect(options.runPolicyContext.activeRules).not.toBe(runPolicyContext.activeRules);
    options.emit({ type: 'subagentStart', requestId: 'request-2' });
    await options.canUseTool('Bash', {}, {});
    expect(turnOneEmit).not.toHaveBeenCalled();
    expect(turnOneCanUseTool).not.toHaveBeenCalled();
    expect(turnTwoEmit).toHaveBeenCalledWith({
      type: 'subagentStart',
      requestId: 'request-2',
    });
    expect(turnTwoCanUseTool).toHaveBeenCalledWith('Bash', {}, {});
  });

  it('threads the bounded security contract into chain mode', async () => {
    (executeChain as any).mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      details: { mode: 'chain' },
    });
    const chain = [{ agent: 'general', task: '{task}' }];

    await buildSpawn().execute('chain-security', {
      mode: 'chain',
      prompt: 'task',
      chain,
    });

    expect(executeChain).toHaveBeenCalledWith(
      chain,
      'task',
      expect.objectContaining({ ...expectedSecurity, runPolicyContext }),
    );
  });

  it('threads the bounded security contract into parallel mode', async () => {
    (executeParallel as any).mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      details: { mode: 'parallel' },
    });
    const parallel = [{ agent: 'general', task: 'task' }];

    await buildSpawn().execute('parallel-security', {
      mode: 'parallel',
      prompt: 'task',
      parallel,
    });

    expect(executeParallel).toHaveBeenCalledWith(
      parallel,
      expect.objectContaining({ ...expectedSecurity, runPolicyContext }),
    );
  });
});

// ============================================================================
// VAL-009-VERIFY: agent_info D9 body filtering (SOUL+MEMORY leak guard)
// ============================================================================
//
// VAL-009 was downgraded to verify-first because the premortem suspected
// agent_info might return metadata only. Worker W7 read pi-tools.mjs:1394
// and confirmed the original concern is REAL: createAgentInfoTool currently
// calls getAgentDef() (top-level body — AGENTS+SOUL+MEMORY) and then
// JSON.stringify()s the entire AgentDef into the tool result that flows back
// to whichever model invoked agent_info.
//
// Per docs/architecture/agents-as-first-class-entities.md D9:
//   "When dispatched as a subagent (Pi spawn_subagent or Claude Agent/Task
//    tool), the body is AGENTS.md only. Top-level chat sessions retain the
//    full AGENTS+SOUL+MEMORY bootstrap."
//
// agent_info is NOT a session bootstrap — it is a discovery tool. Its result
// flows into another model's tool-call context. Exposing one agent's SOUL
// (persona) and MEMORY (seed memory) to ANY OTHER agent (top-level OR
// subagent) violates the D9 spirit: SOUL+MEMORY should only flow into the
// agent they belong to via that agent's own session bootstrap path.
//
// FIX: createAgentInfoTool routes through getAgentDefForSubagent so the body
// field always excludes SOUL.md + MEMORY.md content, regardless of caller
// context. The catalog (agents_list) is unaffected — it never exposed body.

describe('agent_info tool — D9 body filtering (VAL-009-VERIFY)', () => {
  const mockLog = vi.fn();
  let tempDir: string;
  let agentsDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    tempDir = mkdtempSync(join(tmpdir(), 'orion-pi-tools-val009-test-'));
    agentsDir = join(tempDir, 'agents');
    mkdirSync(agentsDir, { recursive: true });
    // pi-agent-loader caches catalog + lazy ref at module scope; without
    // clearing between tests the previous tempDir's data leaks in.
    const loader = await import('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs');
    loader.clearAgentCache();
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* best-effort cleanup */
    }
  });

  /**
   * Create a folder-layout agent with AGENTS.md + config.yaml + SOUL.md + MEMORY.md.
   * Returns the unique markers for SOUL and MEMORY content so tests can assert leakage.
   */
  function writeFolderAgentWithSoulMemory(slug: string) {
    const folderDir = join(agentsDir, slug);
    mkdirSync(folderDir, { recursive: true });
    const agentsBody = `Body of ${slug} (the AGENTS.md content)`;
    const soulBody = `SECRET_SOUL_MARKER_${slug.toUpperCase()} — persona and voice for ${slug}`;
    const memoryBody = `SECRET_MEMORY_MARKER_${slug.toUpperCase()} — seed memory for ${slug}`;
    writeFileSync(join(folderDir, 'AGENTS.md'), agentsBody);
    writeFileSync(
      join(folderDir, 'config.yaml'),
      `name: ${slug}\ndescription: Test agent ${slug}\n`,
    );
    writeFileSync(join(folderDir, 'SOUL.md'), soulBody);
    writeFileSync(join(folderDir, 'MEMORY.md'), memoryBody);
    return {
      agentsBody,
      soulMarker: `SECRET_SOUL_MARKER_${slug.toUpperCase()}`,
      memoryMarker: `SECRET_MEMORY_MARKER_${slug.toUpperCase()}`,
    };
  }

  it('does not expose SOUL.md content in agent_info result body', async () => {
    const { soulMarker } = writeFolderAgentWithSoulMemory('confidant');

    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      agentsDir,
    });
    const tool = tools.find((t: any) => t.name === 'agent_info');
    if (!tool) throw new Error('agent_info tool not registered');

    const result = await tool.execute({ name: 'confidant' });

    // The tool result text MUST NOT contain the SOUL marker. If
    // createAgentInfoTool calls getAgentDef (top-level body), the marker
    // leaks. The fix routes through getAgentDefForSubagent.
    const text = result.content[0].text;
    expect(text).not.toContain(soulMarker);
  });

  it('does not expose MEMORY.md content in agent_info result body', async () => {
    const { memoryMarker } = writeFolderAgentWithSoulMemory('historian');

    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      agentsDir,
    });
    const tool = tools.find((t: any) => t.name === 'agent_info');
    if (!tool) throw new Error('agent_info tool not registered');

    const result = await tool.execute({ name: 'historian' });

    const text = result.content[0].text;
    expect(text).not.toContain(memoryMarker);
  });

  it('still returns the agent body (AGENTS.md) and metadata fields', async () => {
    // Confirm the fix doesn't over-strip — AGENTS.md body, name, description
    // must remain visible because that IS the discovery surface agent_info
    // is for. Only SOUL+MEMORY are removed.
    const { agentsBody } = writeFolderAgentWithSoulMemory('explorer');

    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      agentsDir,
    });
    const tool = tools.find((t: any) => t.name === 'agent_info');
    if (!tool) throw new Error('agent_info tool not registered');

    const result = await tool.execute({ name: 'explorer' });

    const text = result.content[0].text;
    // Body field still present
    expect(text).toContain(agentsBody);
    // Identity metadata still present
    expect(text).toContain('"name"');
    expect(text).toContain('explorer');
    expect(text).toContain('"description"');
  });

  it('still returns "not found" envelope for unknown agents', async () => {
    // Sanity: the not-found path is unchanged.
    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      agentsDir,
    });
    const tool = tools.find((t: any) => t.name === 'agent_info');
    if (!tool) throw new Error('agent_info tool not registered');

    const result = await tool.execute({ name: 'does-not-exist' });

    expect(result.details?.error).toBe(true);
    expect(result.content[0].text).toContain('not found');
  });
});

// ============================================================================
// VAL-004: mcp proxy tool surfaces the D1-a' OAuth re-ask message
// ============================================================================
//
// The external-MCP OAuth flow is non-blocking: the first call to an
// unconnected OAuth server opens a browser (handled elsewhere) and the manager
// sets that server's OAuth status to 'authenticating', returning null from
// connect(). Without VAL-004 the proxy tool returns generic "retry after 60s
// backoff" (mcpConnect) or "not found in any MCP server" (mcpCall) text — the
// user never learns a browser opened or that they should retry next turn.
//
// VAL-004 replaces those messages with a clear re-ask message
//   `Opened a browser to authorize "{server}". Approve it in the browser;
//    I'll be able to use it on your next message.`
// (P3.4 G21 softened the copy so it no longer invites an immediate retry that
// would race the pending browser flow.)
// whenever a server's getOAuthStatus(...).status === 'authenticating'. The
// non-OAuth failure cases keep their existing generic text.
//
// mcpConnect / mcpCall are module-private; we reach them through the exported
// `mcp` proxy tool's execute({connect}) / execute({tool}).

describe('mcp proxy tool — OAuth re-ask message (VAL-004)', () => {
  const mockLog = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function getMcpProxy(manager: any) {
    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      mcpManager: manager,
    });
    const tool = tools.find((t: any) => t.name === 'mcp');
    if (!tool) throw new Error('mcp proxy tool not registered');
    return tool;
  }

  // --- mcpConnect (execute({connect})) -------------------------------------

  it('mcpConnect: returns re-ask message when connect() is null AND status is authenticating', async () => {
    const manager = {
      serverNames: ['notion'],
      connect: vi.fn().mockResolvedValue(null),
      findToolServer: vi.fn(),
      callTool: vi.fn(),
      getOAuthStatus: vi.fn((name?: string) => {
        if (name === 'notion') {
          return { server: 'notion', status: 'authenticating', lastError: null };
        }
        return { server: name, status: 'unknown', lastError: null };
      }),
    };

    const tool = getMcpProxy(manager);
    const result = await tool.execute('tc_val004_connect_auth', { connect: 'notion' });

    expect(result.content[0].type).toBe('text');
    expect(result.content[0].text).toBe(
      'Opened a browser to authorize "notion". Approve it in the browser; I\'ll be able to use it on your next message.',
    );
    // The OAuth status was consulted for the requested server.
    expect(manager.getOAuthStatus).toHaveBeenCalledWith('notion');
  });

  it('mcpConnect: returns generic backoff message when connect() is null AND status is NOT authenticating', async () => {
    const manager = {
      serverNames: ['notion'],
      connect: vi.fn().mockResolvedValue(null),
      findToolServer: vi.fn(),
      callTool: vi.fn(),
      getOAuthStatus: vi.fn(() => ({
        server: 'notion',
        status: 'error',
        lastError: 'boom',
      })),
    };

    const tool = getMcpProxy(manager);
    const result = await tool.execute('tc_val004_connect_err', { connect: 'notion' });

    expect(result.content[0].text).toBe(
      'Failed to connect to "notion". Will retry after 60s backoff.',
    );
  });

  it('mcpConnect: degrades gracefully (generic text) when manager lacks getOAuthStatus', async () => {
    const manager = {
      serverNames: ['legacy'],
      connect: vi.fn().mockResolvedValue(null),
      findToolServer: vi.fn(),
      callTool: vi.fn(),
      // no getOAuthStatus method
    };

    const tool = getMcpProxy(manager);
    const result = await tool.execute('tc_val004_connect_legacy', { connect: 'legacy' });

    expect(result.content[0].text).toBe(
      'Failed to connect to "legacy". Will retry after 60s backoff.',
    );
  });

  // --- mcpCall (execute({tool})) -------------------------------------------

  it('mcpCall: returns re-ask message naming the authenticating server when the tool is not found', async () => {
    const manager = {
      serverNames: ['gemini', 'notion'],
      connect: vi.fn().mockResolvedValue(null),
      // never resolves a server for the tool → falls into the not-found tail
      findToolServer: vi.fn().mockReturnValue(undefined),
      callTool: vi.fn(),
      getOAuthStatus: vi.fn((name: string) => {
        if (name === 'notion') {
          return { server: 'notion', status: 'authenticating', lastError: null };
        }
        return { server: name, status: 'connected', lastError: null };
      }),
    };

    const tool = getMcpProxy(manager);
    const result = await tool.execute('tc_val004_call_auth', { tool: 'create_page' });

    expect(result.content[0].type).toBe('text');
    expect(result.content[0].text).toBe(
      'Opened a browser to authorize "notion". Approve it in the browser; I\'ll be able to use it on your next message.',
    );
  });

  it('mcpCall: returns existing not-found message when no server is authenticating', async () => {
    const manager = {
      serverNames: ['gemini', 'notion'],
      connect: vi.fn().mockResolvedValue(null),
      findToolServer: vi.fn().mockReturnValue(undefined),
      callTool: vi.fn(),
      getOAuthStatus: vi.fn((name: string) => ({
        server: name,
        status: 'connected',
        lastError: null,
      })),
    };

    const tool = getMcpProxy(manager);
    const result = await tool.execute('tc_val004_call_notfound', { tool: 'create_page' });

    expect(result.content[0].text).toBe(
      'Tool "create_page" not found on any connected MCP server. Use search to discover tools, or connect the owning server first with the connect parameter.',
    );
  });

  it('mcpCall: degrades gracefully (not-found text) when manager lacks getOAuthStatus', async () => {
    const manager = {
      serverNames: ['legacy'],
      connect: vi.fn().mockResolvedValue(null),
      findToolServer: vi.fn().mockReturnValue(undefined),
      callTool: vi.fn(),
      // no getOAuthStatus method
    };

    const tool = getMcpProxy(manager);
    const result = await tool.execute('tc_val004_call_legacy', { tool: 'create_page' });

    expect(result.content[0].text).toBe(
      'Tool "create_page" not found on any connected MCP server. Use search to discover tools, or connect the owning server first with the connect parameter.',
    );
  });
});

// =============================================================================
// P1.4 (PLAN-mcp-dual-engine-alignment-2026-06-12, G12) — shared child-toolset
// populator. Single source of truth for the UNSAFE_FOR_CHILDREN filter used by
// run-pi-engine.mjs (interactive), cron/context.mjs, and autopilot/dispatcher.mjs.
// =============================================================================

describe('populateChildToolset', () => {
  it('assigns the filtered toolset to toolsRef.current and returns it', () => {
    const toolsRef: { current: Array<{ name: string }> } = { current: [] };
    const tools = [
      { name: 'mcp' },
      { name: 'knowledge_search' },
      { name: 'ask_user_question' },
      { name: 'TodoWrite' },
      { name: 'spawn_subagent' },
      { name: 'switch_model' },
    ];

    const result = populateChildToolset(toolsRef, tools);

    expect(toolsRef.current).toBe(result);
    expect(result.map((t: { name: string }) => t.name).sort()).toEqual(['knowledge_search', 'mcp']);
  });

  it('filters exactly the four UNSAFE_FOR_CHILDREN names', () => {
    expect([...UNSAFE_FOR_CHILDREN].sort()).toEqual([
      'TodoWrite',
      'ask_user_question',
      'spawn_subagent',
      'switch_model',
    ]);
  });

  it('null-guards a missing toolsRef (legacy buildPiCustomTools shapes)', () => {
    expect(() => populateChildToolset(undefined, [{ name: 'mcp' }])).not.toThrow();
    expect(populateChildToolset(null, [{ name: 'mcp' }])).toEqual([{ name: 'mcp' }]);
  });

  it('tolerates a null/undefined tool list', () => {
    const toolsRef: { current: Array<{ name: string }> } = { current: [{ name: 'stale' }] };
    expect(populateChildToolset(toolsRef, undefined as any)).toEqual([]);
    expect(toolsRef.current).toEqual([]);
  });
});
