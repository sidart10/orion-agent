import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => {
  const promptHooks: Array<(ctx: any) => Promise<void> | void> = [];
  const promptCalls: Array<{
    sessionId: string | null;
    prompt: string;
    systemPrompt: string;
  }> = [];
  const preflightAcceptances: boolean[] = [];
  const toolDefinition = (name: string) => ({
    name,
    label: name,
    description: `${name} tool`,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: vi.fn(),
  });

  const mockGetModel = vi.fn((_provider: string, modelId: string) => ({
    provider: 'google',
    modelId,
    name: modelId,
    api: 'google',
    reasoning: false,
    contextWindow: 1_000_000,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }));

  function readHeaderId(path: string) {
    const firstLine = readFileSync(path, 'utf8').split('\n')[0];
    const parsed = JSON.parse(firstLine);
    return parsed?.id ?? null;
  }

  class MockDefaultResourceLoader {
    private readonly opts: any;

    constructor(opts: any) {
      this.opts = opts;
    }

    reload() {
      return Promise.resolve();
    }

    getAgentsFiles() {
      return this.opts.agentsFilesOverride?.() ?? { agentsFiles: [] };
    }

    getSkills() {
      return { skills: [], diagnostics: [] };
    }

    getSystemPrompt() {
      return this.opts.systemPromptOverride?.() ?? undefined;
    }

    getAppendSystemPrompt() {
      return [];
    }

    getExtensions() {
      return { extensions: [] };
    }

    getPrompts() {
      return { prompts: [], diagnostics: [] };
    }

    getThemes() {
      return { themes: [], diagnostics: [] };
    }

    extendResources() {}
  }

  const SessionManager = {
    inMemory: vi.fn(() => ({
      getSessionId: () => null,
    })),
    open: vi.fn((path: string) => ({
      getSessionId: () => readHeaderId(path),
    })),
    continueRecent: vi.fn((_cwd: string, sessionDir: string) => {
      const names = readdirSync(sessionDir).filter((name) => name.endsWith('.jsonl')).sort();
      const latest = join(sessionDir, names.at(-1)!);
      return { getSessionId: () => readHeaderId(latest) };
    }),
    create: vi.fn((cwd: string, sessionDir: string) => {
      const runtimeSessionId = 'created-runtime-session';
      const path = join(sessionDir, `2026-07-23T00-00-00-000Z_${runtimeSessionId}.jsonl`);
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(
        path,
        `${JSON.stringify({
          type: 'session',
          version: 3,
          id: runtimeSessionId,
          timestamp: '2026-07-23T00:00:00.000Z',
          cwd,
        })}\n`,
      );
      return { getSessionId: () => runtimeSessionId };
    }),
  };

  const SettingsManager = {
    inMemory: vi.fn(() => ({})),
  };

  const AuthStorage = {
    inMemory: vi.fn(() => ({
      get: vi.fn(() => null),
      set: vi.fn(),
      setRuntimeApiKey: vi.fn(),
    })),
    create: vi.fn(() => ({
      get: vi.fn(() => null),
      set: vi.fn(),
      setRuntimeApiKey: vi.fn(),
    })),
  };

  const ModelRegistry = {
    inMemory: vi.fn((_authStorage: unknown) => ({
      find: vi.fn(() => null),
      hasConfiguredAuth: vi.fn(() => false),
      registerProvider: vi.fn(),
    })),
  };

  const createReadTool = vi.fn((cwd: string) => ({ ...toolDefinition('read'), cwd }));
  const createWriteTool = vi.fn((cwd: string) => ({ ...toolDefinition('write'), cwd }));
  const createEditTool = vi.fn((cwd: string) => ({ ...toolDefinition('edit'), cwd }));
  const createGrepTool = vi.fn((cwd: string) => ({ ...toolDefinition('grep'), cwd }));
  const createFindTool = vi.fn((cwd: string) => ({ ...toolDefinition('find'), cwd }));
  const createLsTool = vi.fn((cwd: string) => ({ ...toolDefinition('ls'), cwd }));
  const createBashTool = vi.fn((cwd: string) => ({ ...toolDefinition('bash'), cwd }));

  const createAgentSession = vi.fn(async (options: any) => {
    let subscriber: ((event: any) => void) | null = null;
    const toolNames = Array.isArray(options.tools) ? [...options.tools] : [];
    const customTools = Array.isArray(options.customTools) ? [...options.customTools] : [];
    const definitionByName = new Map(
      customTools.map((tool: any) => [tool.name, tool]),
    );
    const sessionId = options.sessionManager?.getSessionId?.() ?? null;
    const session = {
      agent: { state: { systemPrompt: options.resourceLoader.getSystemPrompt?.() ?? '' } },
      sessionManager: { sessionId },
      isStreaming: false,
      dispose: vi.fn(),
      abort: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn((listener: any) => {
        subscriber = listener;
        return () => {
          subscriber = null;
        };
      }),
      prompt: vi.fn(async (prompt: string) => {
        const systemPrompt = options.resourceLoader.getSystemPrompt?.() ?? '';
        const sessionId = options.sessionManager?.getSessionId?.() ?? null;
        promptCalls.push({ sessionId, prompt, systemPrompt });
        const hook = promptHooks.shift();
        if (!hook) {
          throw new Error('No prompt hook configured for integration prompt');
        }
        await hook({ sessionId, prompt, systemPrompt, subscriber });
      }),
      waitForIdle: vi.fn().mockResolvedValue(undefined),
      getSessionStats: vi.fn(() => ({
        tokens: { input: 10, output: 6, cacheRead: 0, cacheWrite: 0, total: 16 },
        cost: 0,
        contextUsage: { tokens: 16 },
      })),
      getActiveToolNames: vi.fn(() => [...toolNames]),
      getAllTools: vi.fn(() =>
        toolNames.map((name) => ({
          name,
          sourceInfo: { source: 'sdk', path: `<sdk:${name}>` },
        })),
      ),
      getToolDefinition: vi.fn((name: string) => definitionByName.get(name) ?? sdk.toolDefinition(name)),
    };
    return { session, extensionsResult: {} };
  });

  return {
    promptHooks,
    promptCalls,
    preflightAcceptances,
    toolDefinition,
    mockGetModel,
    createAgentSession,
    MockDefaultResourceLoader,
    SessionManager,
    SettingsManager,
    AuthStorage,
    ModelRegistry,
    createReadTool,
    createWriteTool,
    createEditTool,
    createGrepTool,
    createFindTool,
    createLsTool,
    createBashTool,
  };
});

vi.mock('@earendil-works/pi-ai/compat', () => ({
  getModel: sdk.mockGetModel,
}));

vi.mock('@earendil-works/pi-coding-agent', () => ({
  createAgentSession: sdk.createAgentSession,
  DefaultResourceLoader: sdk.MockDefaultResourceLoader,
  SessionManager: sdk.SessionManager,
  SettingsManager: sdk.SettingsManager,
  AuthStorage: sdk.AuthStorage,
  ModelRegistry: sdk.ModelRegistry,
  createReadTool: sdk.createReadTool,
  createWriteTool: sdk.createWriteTool,
  createEditTool: sdk.createEditTool,
  createGrepTool: sdk.createGrepTool,
  createFindTool: sdk.createFindTool,
  createLsTool: sdk.createLsTool,
  createBashTool: sdk.createBashTool,
}));

import { archivePiProjectSwitchPersistence } from '../../../../src-tauri/sidecar/engine/pi-project-switch-state.mjs';
import { removeAll as removeAllPiSessions } from '../../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs';
import { runPiSession } from '../../../../src-tauri/sidecar/engine/pi-session-host.mjs';
import {
  _configure as configureContext,
  _reset as resetContext,
  flushAll,
  recordPiCompletedTurn,
  snapshotPiConversationContextSync,
} from '../../../../src-tauri/sidecar/query/conversation-context.mjs';
import { resolveContinuityRoot, saveContinuity } from '../../../../src-tauri/sidecar/continuity/store.mjs';
import {
  RUN_POLICY_CONTEXT_SCHEMA_VERSION,
  RULE_SNAPSHOT_REVISION,
  computeRuleGeneration,
  createRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import { ACCESS_POLICY_REVISION } from '../../../../src-tauri/sidecar/permissions/access-policy-rollout.mjs';

function sessionBytes(id: string, cwd: string) {
  return Buffer.from(
    `${JSON.stringify({
      type: 'session',
      version: 3,
      id,
      timestamp: '2026-07-23T00:00:00.000Z',
      cwd,
    })}\n${JSON.stringify({
      type: 'message',
      id: 'msg_1',
      parentId: null,
      timestamp: '2026-07-23T00:00:01.000Z',
      message: { role: 'user', content: 'before switch', timestamp: 1 },
    })}\n`,
    'utf8',
  );
}

function writePersistentSession(appDataDir: string, conversationId: string, runtimeSessionId: string, cwd: string) {
  const dir = join(appDataDir, 'pi-sessions', conversationId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `2026-07-23T00-00-00-000Z_${runtimeSessionId}.jsonl`);
  writeFileSync(path, sessionBytes(runtimeSessionId, cwd), { mode: 0o600 });
  utimesSync(path, 1_753_232_400, 1_753_232_400);
  return path;
}

function readProjectSwitchState(appDataDir: string, conversationId: string) {
  const stateRoot = join(appDataDir, 'pi-project-switch', conversationId);
  const names = existsSync(stateRoot) ? readdirSync(stateRoot).sort() : [];
  return {
    names,
    preparedExists: names.some((name) => name.endsWith('.prepared.json')),
    retiredExists: names.some((name) => name.endsWith('.retired-claim.json')),
    activeExists: existsSync(join(stateRoot, 'active.claim.json')),
  };
}

function countConsumedReceipts(appDataDir: string, conversationId: string) {
  const consumeDir = join(appDataDir, 'pi-project-switch-consume', conversationId);
  if (!existsSync(consumeDir)) return 0;
  return readdirSync(consumeDir).filter((name) => name.endsWith('.consumed.json')).length;
}

function consumeAttemptOrdinals(appDataDir: string, conversationId: string) {
  const consumeDir = join(appDataDir, 'pi-project-switch-consume', conversationId);
  if (!existsSync(consumeDir)) return [];
  return [...new Set(
    readdirSync(consumeDir)
      .map((name) => /^([a-f0-9]{64})\.([1-9]\d*)\.attempt\.json$/.exec(name))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => Number(match[2])),
  )].sort((left, right) => left - right);
}

function makeRunPolicyContext(workspaceRoot: string, projectDir: string) {
  return createRunPolicyContext({
    schemaVersion: RUN_POLICY_CONTEXT_SCHEMA_VERSION,
    processGeneration: 7,
    accessMode: 'unrestricted',
    workspaceRoot,
    containmentRoot: projectDir,
    projectPath: projectDir,
    ruleRevision: RULE_SNAPSHOT_REVISION,
    ruleGeneration: computeRuleGeneration([], projectDir),
    securityRevision: ACCESS_POLICY_REVISION,
    activeRules: [],
    pathGrants: [],
    userAvailable: true,
  });
}

function makeSessionInput({
  requestId,
  prompt,
  conversationId,
  runtimeSessionId,
  projectDir,
  vaultDir,
  runPolicyContext,
  getContinuityRoot,
  piEmit,
}: {
  requestId: string;
  prompt: string;
  conversationId: string;
  runtimeSessionId?: string | null;
  projectDir: string;
  vaultDir: string;
  runPolicyContext: ReturnType<typeof createRunPolicyContext>;
  getContinuityRoot: () => string;
  piEmit: ReturnType<typeof vi.fn>;
}) {
  const ctx = {
    id: requestId,
    command: { prompt },
    options: {
      conversationId,
      ...(runtimeSessionId ? { runtimeSessionId } : {}),
      capabilities: {
        pi_sandbox: { enabled: false },
      },
    },
    route: { engine: 'pi' as const, provider: 'google', modelId: 'gemini-2.5-pro' },
    startTime: performance.now(),
    effectiveCwd: projectDir,
    runPolicyContext,
    orionDir: process.cwd(),
    orionHome: vaultDir,
    cliConfigPath: join(projectDir, 'cli-config.json'),
    mcpConfig: null,
    subagentWriter: null,
    webServersEnabled: [],
    activeMemoryBridges: new Map(),
    langfuseEnabled: false,
    startObs: vi.fn(),
    usageReportPrefix: false,
  };

  const engine = {
    setActiveQuery: vi.fn(),
    deleteActiveQuery: vi.fn(),
    generateTitle: vi.fn().mockResolvedValue(undefined),
    checkBalanceWarning: vi.fn(),
    getTurnCount: vi.fn(() => 1),
    getAndIncrementTurn: vi.fn(() => 1),
    trackModelSwitch: vi.fn(),
    getContinuityRoot,
  };

  return {
    input: {
      entrypoint: 'chat',
      command: ctx.command,
      route: ctx.route,
      runPolicyContext,
      cwd: projectDir,
      sessionType: undefined,
      userAvailable: true,
      conversationHistory: null,
      toolProfile: 'none',
      packageProfile: 'none',
      hookProfile: 'none',
      deps: {
        ctx,
        perms: {
          boundCanUseTool: vi.fn(async () => true),
          runPolicyContext,
        },
        engine,
        piEmit,
      },
    },
  };
}

// Env this spec owns for the duration of a test. Saved and RESTORED (not just
// deleted) so an ambient developer environment neither leaks in nor is clobbered.
// The ANTHROPIC_* trio matters most: a shell carrying ANTHROPIC_BASE_URL without
// its counterpart is a "partial Credits pair", which makes pi-model-registry
// throw ORION_ANTHROPIC_TRANSPORT_CONFLICT and register ZERO providers — every
// turn below then returns an empty response. Same list as pi-session-host.spec.ts.
const TOUCHED_ENV = [
  'ORION_APP_DATA_DIR',
  'ORION_PROCESS_GENERATION',
  'ORION_DEVICE_ID',
  'DEVICE_ID',
  'ORION_PI_BYOK',
  'ORION_PI_PROXY_PROVIDERS',
  'ORION_PROXY_URL',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
];

describe('Spec 9 Task 8B.3 wiring', () => {
  let root: string;
  let appDataDir: string;
  let continuityBaseDir: string;
  let projectDir: string;
  let vaultDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of TOUCHED_ENV) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    root = mkdtempSync(join(tmpdir(), 'orion-pi-project-switch-wiring-'));
    appDataDir = join(root, 'appdata');
    continuityBaseDir = join(root, 'continuity-base');
    projectDir = join(root, 'project');
    vaultDir = join(root, 'vault');
    mkdirSync(appDataDir, { recursive: true });
    mkdirSync(continuityBaseDir, { recursive: true });
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });
    root = realpathSync(root);
    appDataDir = realpathSync(appDataDir);
    continuityBaseDir = realpathSync(continuityBaseDir);
    projectDir = realpathSync(projectDir);
    vaultDir = realpathSync(vaultDir);

    process.env.ORION_APP_DATA_DIR = appDataDir;
    process.env.ORION_PROCESS_GENERATION = '7';

    resetContext();
    configureContext({ contextDir: join(root, 'context'), debounceMs: 60_000 });

    sdk.promptHooks.length = 0;
    sdk.promptCalls.length = 0;
    sdk.preflightAcceptances.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetContext();
    removeAllPiSessions();
    for (const key of TOUCHED_ENV) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(root, { recursive: true, force: true });
  });

  // Pi reuse is unconditional now, so a follow-up turn on the SAME conversation
  // reuses the live cached session (covered by the reuse test below) or reopens
  // the JSONL after cache loss (the cache-loss test below). This test therefore
  // focuses on its unique contribution: the first-turn project-switch adoption
  // through the real host -> lifecycle -> session chain.
  it('runs the real host -> lifecycle -> session chain for project-switch adoption', async () => {
    const conversationId = 'conv_project_switch_wiring';
    const oldRuntimeSessionId = '019f9aaa-0000-7222-8333-444455556666';
    const structuredContinuityMarker = 'STRUCTURED_CONTINUITY_MUST_LOSE';
    const runPolicyContext = makeRunPolicyContext(root, projectDir);
    let adoptedRuntimeSessionId: string | null = null;

    recordPiCompletedTurn({
      conversationId,
      requestId: 'request_old',
      runtimeSessionId: oldRuntimeSessionId,
      userContent: 'before switch',
      assistantContent: 'before answer',
    });
    await flushAll();
    writePersistentSession(appDataDir, conversationId, oldRuntimeSessionId, projectDir);

    const continuityRoot = resolveContinuityRoot({ appDataDir: continuityBaseDir });
    await saveContinuity(continuityRoot, conversationId, {
      conversationId,
      currentObjective: structuredContinuityMarker,
    });

    const archived = await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: oldRuntimeSessionId,
    });
    expect(archived.receipt.expectedRuntimeSessionId).toBe(oldRuntimeSessionId);

    sdk.promptHooks.push(async ({ sessionId, systemPrompt, subscriber }) => {
      expect(typeof sessionId).toBe('string');
      adoptedRuntimeSessionId = sessionId;
      expect(systemPrompt).toContain('before switch');
      expect(systemPrompt).toContain('before answer');
      expect(systemPrompt).not.toContain(structuredContinuityMarker);
      expect(countConsumedReceipts(appDataDir, conversationId)).toBe(0);

      const state = readProjectSwitchState(appDataDir, conversationId);
      expect(state.preparedExists).toBe(true);
      expect(state.retiredExists).toBe(true);
      expect(state.activeExists).toBe(false);

      const strictOldSnapshot = snapshotPiConversationContextSync(conversationId, {
        expectedRuntimeSessionId: oldRuntimeSessionId,
      });
      expect(strictOldSnapshot.runtimeSessionId).toBe(oldRuntimeSessionId);
      expect(strictOldSnapshot.turnCount).toBe(2);

      sdk.preflightAcceptances.push(true);
      subscriber?.({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text: 'after switch' },
      });
      subscriber?.({
        type: 'agent_end',
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'after switch' }],
            stopReason: 'stop',
          },
        ],
      });
    });

    const firstEmit = vi.fn();
    const firstInput = makeSessionInput({
      requestId: 'req_switch_1',
      prompt: 'continue after switch',
      conversationId,
      projectDir,
      vaultDir,
      runPolicyContext,
      getContinuityRoot: () => continuityRoot,
      piEmit: firstEmit,
    });

    const firstResult = await runPiSession(firstInput.input);
    expect(firstResult?.responseText).toBe('after switch');
    expect(typeof adoptedRuntimeSessionId).toBe('string');
    expect(adoptedRuntimeSessionId?.length).toBeGreaterThan(0);
    await flushAll();

    const adoptedSnapshot = snapshotPiConversationContextSync(conversationId, {
      expectedRuntimeSessionId: adoptedRuntimeSessionId!,
    });
    expect(adoptedSnapshot.runtimeSessionId).toBe(adoptedRuntimeSessionId);
    expect(adoptedSnapshot.turnCount).toBe(4);
    expect(adoptedSnapshot.turns.map((turn: any) => turn.content)).toEqual([
      'before switch',
      'before answer',
      'continue after switch',
      'after switch',
    ]);
    // The receipt is consumed exactly once by the adopting first turn.
    expect(countConsumedReceipts(appDataDir, conversationId)).toBe(1);
    expect(sdk.promptCalls.map((call) => call.sessionId)).toEqual([adoptedRuntimeSessionId]);
  });

  it('reuses the exact adopted cached session on a null-runtime retry without reopening or reseeding', async () => {
    const conversationId = 'conv_project_switch_cached_reuse';
    const oldRuntimeSessionId = '019f9aaa-0000-7222-8333-444455556666';
    const structuredContinuityMarker = 'STRUCTURED_CONTINUITY_CACHE_REUSE';
    const runPolicyContext = makeRunPolicyContext(root, projectDir);
    let adoptedRuntimeSessionId: string | null = null;

    recordPiCompletedTurn({
      conversationId,
      requestId: 'request_old_cached',
      runtimeSessionId: oldRuntimeSessionId,
      userContent: 'before switch',
      assistantContent: 'before answer',
    });
    await flushAll();
    writePersistentSession(appDataDir, conversationId, oldRuntimeSessionId, projectDir);

    const continuityRoot = resolveContinuityRoot({ appDataDir: continuityBaseDir });
    await saveContinuity(continuityRoot, conversationId, {
      conversationId,
      currentObjective: structuredContinuityMarker,
    });

    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: oldRuntimeSessionId,
    });

    sdk.promptHooks.push(async ({ sessionId, systemPrompt, subscriber }) => {
      adoptedRuntimeSessionId = sessionId;
      expect(systemPrompt).not.toContain(structuredContinuityMarker);
      subscriber?.({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text: 'after switch' },
      });
      subscriber?.({
        type: 'agent_end',
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'after switch' }],
            stopReason: 'stop',
          },
        ],
      });
    });

    const firstInput = makeSessionInput({
      requestId: 'req_cache_reuse_1',
      prompt: 'continue after switch',
      conversationId,
      projectDir,
      vaultDir,
      runPolicyContext,
      getContinuityRoot: () => continuityRoot,
      piEmit: vi.fn(),
    });

    const firstResult = await runPiSession(firstInput.input);
    expect(firstResult?.responseText).toBe('after switch');
    expect(adoptedRuntimeSessionId).toMatch(/^[0-9a-f-]{36}$/);
    await flushAll();

    const openCountAfterFirst = sdk.SessionManager.open.mock.calls.length;
    const continueRecentCountAfterFirst = sdk.SessionManager.continueRecent.mock.calls.length;
    const createCountAfterFirst = sdk.SessionManager.create.mock.calls.length;
    const createAgentSessionCountAfterFirst = sdk.createAgentSession.mock.calls.length;

    sdk.promptHooks.push(async ({ sessionId, subscriber }) => {
      expect(sessionId).toBe(adoptedRuntimeSessionId);
      expect(countConsumedReceipts(appDataDir, conversationId)).toBe(1);
      expect(consumeAttemptOrdinals(appDataDir, conversationId)).toEqual([1]);
      subscriber?.({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text: 'cached adopted turn' },
      });
      subscriber?.({
        type: 'agent_end',
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'cached adopted turn' }],
            stopReason: 'stop',
          },
        ],
      });
    });

    const secondInput = makeSessionInput({
      requestId: 'req_cache_reuse_2',
      prompt: 'continue adopted runtime from null',
      conversationId,
      projectDir,
      vaultDir,
      runPolicyContext,
      getContinuityRoot: () => continuityRoot,
      piEmit: vi.fn(),
    });

    const secondResult = await runPiSession(secondInput.input);
    expect(secondResult?.responseText).toBe('cached adopted turn');
    expect(countConsumedReceipts(appDataDir, conversationId)).toBe(1);
    expect(consumeAttemptOrdinals(appDataDir, conversationId)).toEqual([1]);
    expect(sdk.SessionManager.open.mock.calls.length).toBe(openCountAfterFirst);
    expect(sdk.SessionManager.continueRecent.mock.calls.length).toBe(continueRecentCountAfterFirst);
    expect(sdk.SessionManager.create.mock.calls.length).toBe(createCountAfterFirst);
    expect(sdk.createAgentSession.mock.calls.length).toBe(createAgentSessionCountAfterFirst);
    await flushAll();

    const adoptedSnapshot = snapshotPiConversationContextSync(conversationId, {
      expectedRuntimeSessionId: adoptedRuntimeSessionId!,
    });
    expect(adoptedSnapshot.turns.map((turn: any) => turn.content)).toEqual([
      'before switch',
      'before answer',
      'continue after switch',
      'after switch',
      'continue adopted runtime from null',
      'cached adopted turn',
    ]);
    expect(sdk.promptCalls.map((call) => call.sessionId)).toEqual([
      adoptedRuntimeSessionId,
      adoptedRuntimeSessionId,
    ]);
  });

  it('reopens the exact adopted JSONL after cache loss on a null-runtime retry without allocating a new consume ordinal', async () => {
    const conversationId = 'conv_project_switch_cache_loss';
    const oldRuntimeSessionId = '019f9aaa-0000-7222-8333-444455556777';
    const structuredContinuityMarker = 'STRUCTURED_CONTINUITY_CACHE_LOSS';
    const runPolicyContext = makeRunPolicyContext(root, projectDir);
    let adoptedRuntimeSessionId: string | null = null;

    recordPiCompletedTurn({
      conversationId,
      requestId: 'request_old_cache_loss',
      runtimeSessionId: oldRuntimeSessionId,
      userContent: 'before switch',
      assistantContent: 'before answer',
    });
    await flushAll();
    writePersistentSession(appDataDir, conversationId, oldRuntimeSessionId, projectDir);

    const continuityRoot = resolveContinuityRoot({ appDataDir: continuityBaseDir });
    await saveContinuity(continuityRoot, conversationId, {
      conversationId,
      currentObjective: structuredContinuityMarker,
    });

    await archivePiProjectSwitchPersistence({
      conversationId,
      expectedRuntimeSessionId: oldRuntimeSessionId,
    });

    sdk.promptHooks.push(async ({ sessionId, systemPrompt, subscriber }) => {
      adoptedRuntimeSessionId = sessionId;
      expect(systemPrompt).not.toContain(structuredContinuityMarker);
      subscriber?.({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text: 'after switch' },
      });
      subscriber?.({
        type: 'agent_end',
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'after switch' }],
            stopReason: 'stop',
          },
        ],
      });
    });

    const firstInput = makeSessionInput({
      requestId: 'req_cache_loss_1',
      prompt: 'continue after switch',
      conversationId,
      projectDir,
      vaultDir,
      runPolicyContext,
      getContinuityRoot: () => continuityRoot,
      piEmit: vi.fn(),
    });

    const firstResult = await runPiSession(firstInput.input);
    expect(firstResult?.responseText).toBe('after switch');
    expect(adoptedRuntimeSessionId).toMatch(/^[0-9a-f-]{36}$/);
    await flushAll();

    removeAllPiSessions();
    const openCountAfterFirst = sdk.SessionManager.open.mock.calls.length;
    const continueRecentCountAfterFirst = sdk.SessionManager.continueRecent.mock.calls.length;
    const createCountAfterFirst = sdk.SessionManager.create.mock.calls.length;
    const createAgentSessionCountAfterFirst = sdk.createAgentSession.mock.calls.length;

    sdk.promptHooks.push(async ({ sessionId, systemPrompt, subscriber }) => {
      expect(sessionId).toBe(adoptedRuntimeSessionId);
      expect(systemPrompt).toContain(structuredContinuityMarker);
      expect(countConsumedReceipts(appDataDir, conversationId)).toBe(1);
      expect(consumeAttemptOrdinals(appDataDir, conversationId)).toEqual([1]);
      subscriber?.({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', text: 'reopened adopted turn' },
      });
      subscriber?.({
        type: 'agent_end',
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'reopened adopted turn' }],
            stopReason: 'stop',
          },
        ],
      });
    });

    const secondInput = makeSessionInput({
      requestId: 'req_cache_loss_2',
      prompt: 'continue adopted runtime after cache loss',
      conversationId,
      projectDir,
      vaultDir,
      runPolicyContext,
      getContinuityRoot: () => continuityRoot,
      piEmit: vi.fn(),
    });

    const secondResult = await runPiSession(secondInput.input);
    expect(secondResult?.responseText).toBe('reopened adopted turn');
    expect(countConsumedReceipts(appDataDir, conversationId)).toBe(1);
    expect(consumeAttemptOrdinals(appDataDir, conversationId)).toEqual([1]);
    expect(sdk.SessionManager.open.mock.calls.length).toBe(openCountAfterFirst + 1);
    expect(sdk.SessionManager.continueRecent.mock.calls.length).toBe(continueRecentCountAfterFirst);
    expect(sdk.SessionManager.create.mock.calls.length).toBe(createCountAfterFirst);
    expect(sdk.createAgentSession.mock.calls.length).toBe(createAgentSessionCountAfterFirst + 1);
    await flushAll();

    const adoptedSnapshot = snapshotPiConversationContextSync(conversationId, {
      expectedRuntimeSessionId: adoptedRuntimeSessionId!,
    });
    expect(adoptedSnapshot.turns.map((turn: any) => turn.content)).toEqual([
      'before switch',
      'before answer',
      'continue after switch',
      'after switch',
      'continue adopted runtime after cache loss',
      'reopened adopted turn',
    ]);
    expect(sdk.promptCalls.map((call) => call.sessionId)).toEqual([
      adoptedRuntimeSessionId,
      adoptedRuntimeSessionId,
    ]);
  });
});
