/**
 * Spec 8 (Task 14, B1) — the 20-row Orion feature-parity ledger on Pi.
 *
 * Pi is the only runtime, so this suite runs unconditionally in the default
 * integration project (no ORION_PI_ONLY gate).
 *
 * CONSOLIDATION SUITE (brief M6): each mega-plan Task-14 capability row is
 * one `describe` block that either (a) exercises the capability through the
 * real host/runner surfaces (pi-subagent-effects style — module-seam
 * mocks only, real production code in between, real on-disk effects), or
 * (b) re-executes a thin re-assertion of an observable an existing
 * blocking-matrix spec proves end-to-end. Never `expect(true)` pointers.
 *
 * Expected event/effect shapes are pinned in
 * tests/fixtures/pi-feature-parity/expected-events.json (the
 * neutral-mcp-parity fixture pattern).
 *
 * No Claude-SDK dual-path is imported here: no routeModel dual-path
 * semantics, no ENGINE_SDK, no buildCronPiToolset, no prompts/settings.json
 * evaluator shims, no executor post-hoc usage reporting. Assertions run
 * through resolvePiModelRoute / runPiSession / runPiCompletion (module-seam
 * mocked where a live model would be reached).
 *
 * HERMETIC: every row that needs a vault/app-data root uses created temp
 * dirs (ORION_VAULT_ROOT / ORION_APP_DATA_DIR) — never the real ~/Orion.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// Module-seam mocks (single module graph — every seam here is one an existing
// blocking spec already uses; production code between seams stays REAL).
// ---------------------------------------------------------------------------

const seams = vi.hoisted(() => {
  const emitMock = vi.fn();
  const logMock = vi.fn();
  const invokeBridgeMock = vi.fn<(method: string, params?: unknown) => Promise<unknown>>(
    async () => [],
  );
  const loadMcpConfigMock = vi.fn(() => ({ mcpServers: {} }));
  const loadPluginToolsMock = vi.fn(() => new Map());
  const mockRunPiSession = vi.fn();
  const mockRunPiCompletion = vi.fn();
  const mockPiAgentQuery = vi.fn();
  const byokProviders = new Set<string>();
  return {
    emitMock,
    logMock,
    invokeBridgeMock,
    loadMcpConfigMock,
    loadPluginToolsMock,
    mockRunPiSession,
    mockRunPiCompletion,
    mockPiAgentQuery,
    byokProviders,
  };
});

// PiSessionHost module seam — the SINGLE construction path; a live session
// would reach a model, so the host mock plays the agent role (pi-subagent-
// effects / pi-background-entrypoints pattern). Everything BELOW the seam
// (mint, ingress composition, tool threading) is real.
vi.mock('../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: seams.mockRunPiSession,
  runPiCompletion: seams.mockRunPiCompletion,
}));

// IPC emit seam (neutral-mcp-parity pattern).
vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...a: unknown[]) => seams.emitMock(...a),
  log: (...a: unknown[]) => seams.logMock(...a),
  debugLog: (...a: unknown[]) => seams.logMock(...a),
}));

// Neutral-catalog collaborators (identical policy to neutral-mcp-parity —
// the four tool factories stay REAL so every invocation runs real defs).
vi.mock('../../../src-tauri/sidecar/config/mcp-loader.mjs', () => ({
  loadMcpConfig: (...a: unknown[]) => seams.loadMcpConfigMock(...(a as [])),
  serverHasRequiredEnvVars: () => true,
}));
vi.mock('../../../src-tauri/sidecar/config/mcp-probe-store.mjs', () => ({
  loadMcpProbeHealthSnapshot: () => ({ dbAvailable: true, statuses: new Map(), total: 0 }),
}));
vi.mock('../../../src-tauri/sidecar/plugins/plugin-loader.mjs', () => ({
  seedBundledPlugins: async () => undefined,
  syncBundledPlugins: async () => undefined,
  discoverPlugins: async () => [],
}));
vi.mock('../../../src-tauri/sidecar/plugins/tool-loader.mjs', () => ({
  loadPluginTools: (...a: unknown[]) => seams.loadPluginToolsMock(...(a as [])),
}));
vi.mock('../../../src-tauri/sidecar/subagent/detection.mjs', () => ({
  registerAgentKeywords: () => undefined,
}));
vi.mock('../../../src-tauri/sidecar/memory/invoke.mjs', () => ({
  createInvokeBridge: () => ({
    invoke: (...a: unknown[]) =>
      seams.invokeBridgeMock(...(a as [method: string, params?: unknown])),
    handleResult: () => undefined,
  }),
}));
vi.mock('../../../src-tauri/sidecar/ccw/services/mode-registry.mjs', () => ({
  createModeRegistry: () => ({ kind: 'mode-registry' }),
}));
vi.mock('../../../src-tauri/sidecar/engine/mcp-oauth/claude-header-injection.mjs', () => ({
  detectBrokenOAuth: async () => new Set(),
  injectOAuthHeaders: async (servers: Record<string, unknown>) => ({
    servers,
    brokenAuth: new Set(),
  }),
}));

// Sandbox runtime unavailable → REAL wrappers fall to in-process policy
// checks + canUseTool; bash execution path stays live (identity floor).
vi.mock('../../../src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs', () => ({
  isSandboxAvailable: vi.fn(() => false),
  isCredentialFloorAvailable: vi.fn(() => true),
  initSandbox: vi.fn(async () => false),
  wrapCommand: vi.fn(),
  annotateStderr: vi.fn((value: string) => value),
  cleanupAfterCommand: vi.fn(),
  resetSandbox: vi.fn(),
  getSandboxUnavailableReason: vi.fn(() => 'test'),
  getViolationStore: vi.fn(),
  wrapWithCredentialFloor: vi.fn((command: string) => command),
}));

// Transitive node:sqlite import cannot bundle in Vitest (effects-spec seam).
vi.mock('../../../src-tauri/sidecar/engine/openrouter-guard.mjs', () => ({
  applyOpenRouterGuard: vi.fn((m: unknown) => m),
  readOpenRouterLockSlugs: vi.fn(async () => []),
}));
vi.mock('../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  isPiProviderByok: (provider: string) => seams.byokProviders.has(provider),
  reportPiUsage: vi.fn(async () => undefined),
}));
vi.mock('../../../src-tauri/sidecar/continuity/store.mjs', () => ({
  recordSubagentContinuity: vi.fn(async () => ({})),
  updateContinuity: vi.fn(async () => ({})),
}));

// Live-model seam for the lifecycle rows (pi-query-lifecycle unit-spec
// pattern): piAgentQuery is where a real provider call would happen.
vi.mock('../../../src-tauri/sidecar/engine/pi-session.mjs', () => ({
  piAgentQuery: seams.mockPiAgentQuery,
}));
vi.mock('../../../src-tauri/sidecar/engine/pi-session-manager.mjs', () => ({
  rollbackLastFailedTurn: vi.fn(),
}));

// DB seams (no SQLite in the fixture world).
vi.mock('../../../src-tauri/sidecar/tasks/runs.mjs', () => ({
  createRun: vi.fn(() => 'run_parity'),
  updateStatus: vi.fn(),
  setSessionId: vi.fn(),
  completeRun: vi.fn(),
  getRun: vi.fn(() => ({ status: 'running' })),
}));
vi.mock('../../../src-tauri/sidecar/tasks/message-log.mjs', () => ({
  appendMessage: vi.fn(),
}));

// Prompts-dir seam (pi-background-entrypoints pattern — no prompts/ dir
// dependency; buildOrionSystemPrompt itself stays REAL above this seam).
vi.mock('../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: vi.fn(() => 'personality'),
  loadToolsDoc: vi.fn(() => 'tools'),
  loadGuardrails: vi.fn(() => ''),
}));

// ---------------------------------------------------------------------------
// Real production imports (nothing here is on the Spec-9 deletion list).
// ---------------------------------------------------------------------------

import {
  resolvePiModelRoute,
  PiModelRouteError,
} from '../../../src-tauri/sidecar/engine/pi-model-resolver.mjs';
import {
  buildAuthorityFingerprint,
  buildExecutionFingerprint,
  diffFingerprintComponents,
} from '../../../src-tauri/sidecar/engine/pi-session-fingerprint.mjs';
import { createSandboxedFsTools } from '../../../src-tauri/sidecar/engine/pi-sandbox/fs-wrappers.mjs';
import { createSandboxedBashTool } from '../../../src-tauri/sidecar/engine/pi-sandbox/bash-wrapper.mjs';
import { createNoUserBridge } from '../../../src-tauri/sidecar/engine/pi-sandbox/prompt-bridge.mjs';
import { buildPolicy } from '../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';

/**
 * #587 Phase C (D2): the OS temp dir is a BUILT-IN writable root, so a temp
 * sibling is not "outside the workspace" any more. To prove the outside-root
 * denial on a real filesystem, keep ONLY the workspace root as an allow root.
 */
function withoutBuiltInRoots(policy: any, root: string) {
  return { ...policy, filesystem: { ...policy.filesystem, allowRead: [root], allowWrite: [root] } };
}
import { getToolHardDenyReason } from '../../../src-tauri/sidecar/permissions/hard-floor.mjs';
import {
  buildPiAccessProfile,
  PI_SECURITY_PROFILE_REVISION,
} from '../../../src-tauri/sidecar/engine/pi-access-profile.mjs';
import { buildNeutralMcpCatalog } from '../../../src-tauri/sidecar/query/neutral-mcp-catalog.mjs';
import {
  buildPiMcpServicesSurface,
  callTool as callCatalogTool,
  listMcpServers,
} from '../../../src-tauri/sidecar/engine/pi-mcp-services.mjs';
import {
  registerOrionAdapters,
  SOURCE_PACKAGE,
} from '../../../src-tauri/sidecar/orion-pi-runtime/adapters/adapter-registry.mjs';
import { createAskUserQuestionTool } from '../../../src-tauri/sidecar/engine/pi-tools.mjs';
import { handleQuestionResponse } from '../../../src-tauri/sidecar/permissions/pending.mjs';
import {
  resolveAgentLayered,
  resolveTopLevelAgentBody,
} from '../../../src-tauri/sidecar/agents/loader.mjs';
import { clearAgentCache } from '../../../src-tauri/sidecar/engine/pi-agent-loader.mjs';
import { runSubagent } from '../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs';
import {
  createRunPolicyContext,
  deriveChildRunPolicyContext,
  isTrustedRunPolicyContext,
} from '../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import { executeIsolated } from '../../../src-tauri/sidecar/cron/executor.mjs';
import { executeCcwSubquery } from '../../../src-tauri/sidecar/ccw/services/ccw-subquery.mjs';
import {
  createTrustedEvaluatorService,
  _resetTrustedEvaluatorServiceForTests,
} from '../../../src-tauri/sidecar/hooks/trusted-evaluator-service.mjs';
import { generateTitle } from '../../../src-tauri/sidecar/query/title-generator.mjs';
import { generateTaskPrompt } from '../../../src-tauri/sidecar/query/task-prompt-generator.mjs';
import {
  composeBotRunPolicyAuthority,
  buildBotQueryCommand,
} from '../../../src-tauri/sidecar/bot/bot-service.mjs';
import {
  registerOrionAnthropicProvider,
  applyOrionAnthropicContextVariant,
  ORION_ANTHROPIC_PROVIDER,
} from '../../../src-tauri/sidecar/engine/pi-model-registry.mjs';
import {
  ORION_ANTHROPIC_BASE_CONTEXT,
  ORION_ANTHROPIC_1M_CONTEXT,
  ORION_ANTHROPIC_1M_BETA,
  DEFAULT_MODEL,
  PI_PROVIDERS,
} from '../../../src-tauri/sidecar/config/constants.mjs';
import { runPiAgentQuery } from '../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs';
import { classifyPiProviderForGate } from '../../../src-tauri/sidecar/query/pi-billing-gate.mjs';
import { hasProviderKey } from '../../../src-tauri/sidecar/engine/pi-auth.mjs';
import { stageOrionPiRuntime } from '../../../scripts/stage-orion-pi-runtime.mjs';

// ---------------------------------------------------------------------------
// Fixture (pinned expected event/effect shapes)
// ---------------------------------------------------------------------------

const FIXTURE = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../fixtures/pi-feature-parity/expected-events.json'),
    'utf-8',
  ),
);

const ROOT = resolve(__dirname, '..', '..', '..');
const SIDECAR_ROOT = join(ROOT, 'src-tauri', 'sidecar');
const PACKAGE_ROOT = join(SIDECAR_ROOT, 'orion-pi-runtime');

// ---------------------------------------------------------------------------
// Hermetic env (NEVER the real ~/Orion — bit CI twice in Specs 6/7)
// ---------------------------------------------------------------------------

let suiteRoot = '';
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'ORION_VAULT_ROOT',
  'ORION_APP_DATA_DIR',
  'EXA_API_KEY',
  'FIRECRAWL_API_KEY',
  'ORION_CRON_JOB',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
];

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  suiteRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-parity-')));
  process.env.ORION_VAULT_ROOT = join(suiteRoot, 'vault');
  process.env.ORION_APP_DATA_DIR = join(suiteRoot, 'app-data');
  mkdirSync(process.env.ORION_VAULT_ROOT, { recursive: true });
  mkdirSync(process.env.ORION_APP_DATA_DIR, { recursive: true });
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  if (suiteRoot) rmSync(suiteRoot, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  seams.byokProviders.clear();
  seams.invokeBridgeMock.mockImplementation(async () => []);
  seams.loadMcpConfigMock.mockReturnValue({ mcpServers: {} });
  seams.loadPluginToolsMock.mockReturnValue(new Map());
  seams.mockRunPiSession.mockResolvedValue({
    engine: 'pi-agent',
    text: 'parity done',
    responseText: 'parity done',
    thinking: '',
    cancelled: false,
    usage: { inputTokens: 3, outputTokens: 2 },
    cost: { totalUsd: 0 },
    inputTokens: 3,
    outputTokens: 2,
    costUsd: 0,
  });
  seams.mockRunPiCompletion.mockResolvedValue({ engine: 'pi-agent', text: 'ok' });
  delete process.env.EXA_API_KEY;
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.ORION_CRON_JOB;
  // M2: rows 15/16 set transport env — never let it leak into later rows.
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
});

const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempRoots.push(dir);
  return dir;
}

const abortSignal = () => new AbortController().signal;
const onUpdate = () => {};
const textOf = (result: unknown) => JSON.stringify(result);

// Shared catalog builder (neutral-mcp-parity ctx shape).
async function buildCatalog(
  overrides: Record<string, unknown> = {},
  options: Record<string, unknown> = {},
) {
  return buildNeutralMcpCatalog(
    {
      id: 'req_parity_ledger',
      options: {
        conversationId: 'conv_parity_ledger',
        sessionType: 'chat',
        spawnDepth: 1,
        ...options,
      },
      orionDir: process.env.ORION_VAULT_ROOT,
      effectiveCwd: process.cwd(),
      registryCliSlugs: [],
      disabledCliTools: new Set(),
      ...overrides,
    },
    { activeMemoryBridges: new Map() },
  );
}

/** Compose the REAL catalog → REAL services surface → REAL package adapters. */
async function registerPackageOverRealCatalog(opts: { effectiveCwd?: string } = {}) {
  const catalog = await buildCatalog(opts.effectiveCwd ? { effectiveCwd: opts.effectiveCwd } : {});
  const mcp = buildPiMcpServicesSurface(catalog, { log: seams.logMock });
  const questionsRequest = vi.fn(async () => ({
    content: [{ type: 'text', text: 'Q: q0\nA: yes' }],
    details: { answered: true, answers: { q0: 'yes' } },
  }));
  const requestSwitch = vi.fn<
    (payload: { model: string; previousModel?: string }) => Promise<void>
  >(async () => undefined);
  const services = {
    mcp,
    permissions: {
      authorize: vi.fn(async (_toolName: string, input: unknown) => ({
        behavior: 'allow',
        updatedInput: input,
      })),
    },
    usage: { report: vi.fn(async () => undefined) },
    models: { requestSwitch },
    questions: {
      request: questionsRequest,
      describeTool: () => ({
        name: 'ask_user_question',
        label: 'Ask User Question',
        description: 'ask',
        promptSnippet: 'ask',
        parameters: { type: 'object', properties: { question: { type: 'string' } } },
      }),
    },
    agents: { list: vi.fn(async () => [{ name: 'general', description: 'General' }]) },
    subagents: {
      spawn: vi.fn(async () => ({ content: [{ type: 'text', text: 'sub done' }], details: {} })),
      describeTool: () => ({
        name: 'spawn_subagent',
        label: 'Spawn Subagent',
        description: 'spawn',
        promptSnippet: 'spawn',
        parameters: { type: 'object', properties: { prompt: { type: 'string' } } },
      }),
    },
    ipc: { emit: seams.emitMock },
    lifecycle: { onTerminal: vi.fn(() => () => {}) },
  };
  const tools = new Map<string, any>();
  const piEventHandlers = new Map<string, Array<(event: any) => unknown>>();
  const pi = {
    registerTool: (tool: any) => tools.set(tool.name, tool),
    on: (event: string, handler: (event: any) => unknown) => {
      const list = piEventHandlers.get(event) ?? [];
      list.push(handler);
      piEventHandlers.set(event, list);
    },
    registerCommand: vi.fn(),
  };
  const registrationReceipt: any[] = [];
  await registerOrionAdapters({ pi, services, registrationReceipt });
  return {
    catalog,
    services,
    tools,
    piEventHandlers,
    registrationReceipt,
    questionsRequest,
    requestSwitch,
  };
}

// ===========================================================================
// Row 1 — Native read/write/edit/bash: actual filesystem/command effects
// ===========================================================================

describe('row 1 — native read/write/edit/bash (real fs/command effects)', () => {
  it('write → edit → read produce real on-disk effects through the sandboxed Pi fs toolset', async () => {
    const row = FIXTURE.row01_native_tools;
    const root = makeTempDir('parity-row1-');
    const tools = createSandboxedFsTools({
      cwd: root,
      policy: buildPolicy({ fileRoot: root, log: seams.logMock }),
      accessMode: 'sandboxed',
      promptBridge: {
        promptRead: vi.fn(async () => ({ allowed: true })),
        promptWrite: vi.fn(async () => ({ allowed: true })),
      },
      log: seams.logMock,
    });
    const tool = (name: string) => tools.find((t: any) => t.name === name) as any;

    const file = join(root, 'row1.txt');
    await tool('write').execute(
      'r1w',
      { path: file, content: row.writeContent },
      abortSignal(),
      onUpdate,
    );
    expect(readFileSync(file, 'utf8')).toBe(row.writeContent);

    await tool('edit').execute(
      'r1e',
      { path: file, edits: [{ oldText: row.writeContent, newText: row.editedContent }] },
      abortSignal(),
      onUpdate,
    );
    expect(readFileSync(file, 'utf8')).toBe(row.editedContent);

    const read = await tool('read').execute('r1r', { path: file }, abortSignal(), onUpdate);
    expect(textOf(read)).toContain(row.editedContent.trim());
  });

  it('bash executes a real command with a real filesystem effect in the workspace', async () => {
    const row = FIXTURE.row01_native_tools;
    const root = makeTempDir('parity-row1b-');
    const bash = createSandboxedBashTool({
      cwd: root,
      accessMode: 'sandboxed',
      promptBridge: { promptBash: vi.fn(async () => ({ allowed: true })) },
      log: seams.logMock,
    }) as any;
    const target = join(root, 'bash-effect.txt');
    await bash.execute(
      'r1x',
      { command: `printf ${row.bashEffect} > ${JSON.stringify(target)}` },
      abortSignal(),
      onUpdate,
    );
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(row.bashEffect);
  });

  it('a sandboxed write outside the workspace stays denied and creates nothing', async () => {
    const row = FIXTURE.row01_native_tools;
    const root = makeTempDir('parity-row1d-');
    const outside = makeTempDir('parity-row1d-out-');
    // #587 Phase C: outside every root → PROMPT; with no user (background)
    // the no-user bridge denies and nothing is created.
    const tools = createSandboxedFsTools({
      cwd: root,
      policy: withoutBuiltInRoots(buildPolicy({ fileRoot: root, log: seams.logMock }), root),
      accessMode: 'sandboxed',
      promptBridge: createNoUserBridge(),
      log: seams.logMock,
    });
    const write = tools.find((t: any) => t.name === 'write') as any;
    const escape = join(outside, 'escape.txt');
    await expect(
      write.execute('r1o', { path: escape, content: 'nope' }, abortSignal(), onUpdate),
    ).rejects.toThrow(new RegExp(row.outsideDenyPattern));
    expect(existsSync(escape)).toBe(false);
  });
});

// ===========================================================================
// Row 2 — Orion MCP: memory and PARA tool invocation
// ===========================================================================

describe('row 2 — Orion MCP (memory + PARA invocation through the package)', () => {
  it('memory (knowledge_search, remember) and PARA (query_para) invoke through the real package tools', async () => {
    const row = FIXTURE.row02_orion_mcp;
    const { tools } = await registerPackageOverRealCatalog();

    seams.invokeBridgeMock.mockImplementation(async (method: string) => {
      if (String(method).includes('search')) {
        // memory/tools.mjs handleKnowledgeSearch renders `snippet` (not
        // `content`) into the tool result text.
        return [{ id: 'm1', snippet: row.memoryHitMarker, score: 0.9, source: 'memory' }];
      }
      return { ok: true };
    });

    const search = tools.get(`mcp__${row.server}__${row.memoryTool}`);
    expect(search, `package tool mcp__${row.server}__${row.memoryTool}`).toBeTruthy();
    const searchResult = await search.execute('r2s', { query: 'parity' });
    // The mocked bridge payload must ROUND-TRIP into the tool result — a
    // bare "content is an array" check would pass on an error envelope too.
    expect(
      seams.invokeBridgeMock.mock.calls.some((call) => /search/.test(String(call[0]))),
      'invoke bridge must be called with a search method',
    ).toBe(true);
    expect(Array.isArray(searchResult?.content)).toBe(true);
    expect(searchResult?.isError).toBeFalsy();
    expect(textOf(searchResult)).toContain(row.memoryHitMarker);

    const remember = tools.get(`mcp__${row.server}__${row.memoryWriteTool}`);
    expect(remember).toBeTruthy();
    const rememberResult = await remember.execute('r2m', { content: 'parity fact' });
    expect(Array.isArray(rememberResult?.content)).toBe(true);
    expect(rememberResult?.isError).toBeFalsy();

    const para = tools.get(`mcp__${row.server}__${row.paraTool}`);
    expect(para).toBeTruthy();
    seams.invokeBridgeMock.mockClear();
    // para_list_entities envelope shape (memory/tools.mjs query_para reads
    // `result.entities`); the same object satisfies the task_list enrichment.
    seams.invokeBridgeMock.mockImplementation(async () => ({
      entities: [{ id: 'p1', name: row.paraProjectMarker, status: 'active' }],
      tasks: [],
    }));
    const paraResult = await para.execute('r2p', { scope: 'projects' });
    // Direct-SQLite reads fall back to the IPC invoke bridge in this
    // DB-less fixture world (createParaRead contract) — the invocation is
    // real either way and returns a structured envelope carrying the data.
    expect(Array.isArray(paraResult?.content)).toBe(true);
    expect(paraResult?.isError).toBeFalsy();
    expect(textOf(paraResult)).toContain(row.paraProjectMarker);
  });
});

// ===========================================================================
// Row 3 — Canvas MCP: canvas tool result
// ===========================================================================

describe('row 3 — Canvas MCP (tool result through the package)', () => {
  it('the canvas server invokes through the package and returns its action descriptor', async () => {
    const row = FIXTURE.row03_canvas_mcp;
    const { tools } = await registerPackageOverRealCatalog();
    const sheet = tools.get(`mcp__${row.server}__${row.tool}`);
    expect(sheet, `package tool mcp__${row.server}__${row.tool}`).toBeTruthy();
    const result = await sheet.execute('r3', { operation: 'get_data' });
    expect(textOf(result)).toContain(row.expectedActionMarker);
  });
});

// ===========================================================================
// Row 4 — orion-tools MCP through the package
// ===========================================================================

describe('row 4 — orion-tools MCP (every neutral-catalog server through the package)', () => {
  it('all three internal servers appear on the Pi surface and orion-tools invokes with a real file effect', async () => {
    const row = FIXTURE.row04_orion_tools_mcp;
    const workspace = makeTempDir('parity-row4-ws-');
    const { catalog, tools } = await registerPackageOverRealCatalog({ effectiveCwd: workspace });

    const servers = listMcpServers(catalog).filter((s: string) =>
      (row.piInternalServers as string[]).includes(s),
    );
    expect(servers.sort()).toEqual([...row.piInternalServers].sort());

    // Every internal server contributes at least one registered package tool
    // under the fixture-pinned package namespace prefix.
    for (const server of row.piInternalServers as string[]) {
      const names = [...tools.keys()].filter((n) =>
        n.startsWith(`${row.packageToolNamePrefix}${server}__`),
      );
      expect(names.length, `no package tools for ${server}`).toBeGreaterThan(0);
    }

    // orion-tools read_file: real invocation with a real on-disk source
    // INSIDE the vault root (read_file is vault-contained by contract —
    // ccw/orion-tools-mcp-server.mjs binds baseDir: vaultRoot).
    const vaultRoot = process.env.ORION_VAULT_ROOT as string;
    const src = join(vaultRoot, 'parity-row4-readme.txt');
    writeFileSync(src, 'orion-tools parity read\n');
    const readFile = tools.get(`mcp__orion-tools__${row.orionToolsTool}`);
    expect(readFile).toBeTruthy();
    const result = await readFile.execute('r4', { path: src, absolute_path: src, file_path: src });
    expect(textOf(result)).toContain('orion-tools parity read');
  });
});

// ===========================================================================
// Row 5 — Plugins/web/external MCP + surface digest
// ===========================================================================

describe('row 5 — plugins/web/external MCP + surface digest', () => {
  it('enabled web + external servers appear, contribute to the surface digest, and web calls without a manager fail TYPED', async () => {
    const row = FIXTURE.row05_plugins_web_external;
    const bare = await buildCatalog();

    process.env.EXA_API_KEY = 'parity-key';
    seams.loadMcpConfigMock.mockReturnValue({
      mcpServers: { [row.externalStdioServer]: { command: 'node', args: ['s.mjs'] } },
    });
    const enriched = await buildCatalog();

    expect(Object.keys(enriched.externalConfig.mcpServers)).toContain(row.externalStdioServer);
    expect(enriched.webServersEnabled).toContain(row.webServerWhenKeyPresent);
    // Both contribute to the surface digest (a real capability delta).
    expect(enriched.surfaceDigest).not.toBe(bare.surfaceDigest);
    // Digest is deterministic for an identical surface.
    const enrichedAgain = await buildCatalog();
    expect(enrichedAgain.surfaceDigest).toBe(enriched.surfaceDigest);

    // Web/external invocation without a session manager is a TYPED failure,
    // never a silent one (manager lifecycle stays with the session).
    const outcome = await callCatalogTool(
      enriched,
      row.webServerWhenKeyPresent,
      'web_search_exa',
      { query: 'x' },
      { log: seams.logMock },
    ).then(
      (value: unknown) => ({ kind: 'result', value }),
      (err: unknown) => ({ kind: 'error', value: err }),
    );
    // TYPED failure: a thrown McpToolError with the pinned code — never a
    // resolved value that merely mentions the source string somewhere.
    expect(outcome.kind).toBe('error');
    expect((outcome.value as any)?.code).toBe(row.typedManagerErrorCode);
    expect((outcome.value as any)?.source).toBe(row.typedManagerErrorSource);
    expect(textOf(outcome.value)).toContain(row.typedManagerErrorSource);
  });
});

// ===========================================================================
// Row 6 — Skills/system/prompts (hermetic package loader, real Node child)
// ===========================================================================

function makeLoaderFixture(workDir: string, opts: { promptTemplates?: boolean } = {}) {
  const sourceRoot = join(workDir, 'source');
  const parent = join(workDir, 'pkg-parent');
  const packageRoot = join(parent, 'orion-pi-runtime');
  mkdirSync(parent, { recursive: true });
  symlinkSync(join(SIDECAR_ROOT, 'engine'), join(parent, 'engine'));
  for (const rel of ['package.json', 'runtime-context.mjs', 'extensions', 'adapters']) {
    cpSync(join(PACKAGE_ROOT, rel), join(packageRoot, rel), { recursive: true });
  }
  const write = (rel: string, content: string) => {
    const abs = join(sourceRoot, rel);
    mkdirSync(resolve(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  };
  const skillMd = (name: string) =>
    `---\nname: ${name}\ndescription: Fixture skill ${name}\n---\n# ${name}\n`;
  write('prompts/skills/alpha-skill/SKILL.md', skillMd('alpha-skill'));
  write('prompts/system/system-decoy-4b2c.md', 'OPAQUE SYSTEM FRAGMENT\n');
  write('prompts/system-reminders/reminder-decoy-9d1e.md', 'REMINDER PAYLOAD\n');
  write('prompts/agents/general/AGENTS.md', 'General agent body\n');
  write('prompts/agents/general/config.yaml', 'name: general\n');
  if (opts.promptTemplates) {
    write('prompts/prompt-templates/fixture-template-77aa.md', 'TEMPLATE BODY\n');
  }
  stageOrionPiRuntime({ sourceRoot, packageRoot });
  return { sourceRoot, packageRoot };
}

function runLoaderDriver(workDir: string, config: Record<string, unknown>) {
  const driverPath = join(workDir, 'parity-loader-driver.mjs');
  const configPath = join(workDir, 'parity-driver-config.json');
  writeFileSync(configPath, JSON.stringify(config));
  writeFileSync(
    driverPath,
    `
    import { readFileSync } from 'node:fs'
    import { pathToFileURL } from 'node:url'

    const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
    const engine = await import(pathToFileURL(config.engineModule).href)

    const services = {
      mcp: {
        listServers: async () => ['orion'],
        listTools: async () => [{ name: 'query_para', description: 'Query PARA' }],
        callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
        surfaceDigest: () => 'digest-parity',
      },
      permissions: { authorize: async (_n, input) => ({ behavior: 'allow', updatedInput: input }) },
      usage: { report: async () => {} },
      models: { requestSwitch: async () => {} },
      questions: { request: async () => ({ answered: false }) },
      agents: { list: async () => [{ name: 'general', description: 'General' }] },
      subagents: { spawn: async () => ({ text: 'ok' }) },
      ipc: { emit: () => {} },
      lifecycle: { onTerminal: () => () => {} },
    }

    const registrationReceipt = []
    const { loader, settingsManager } = engine.buildOrionRuntimeLoader({
      cwd: config.cwd,
      packageRoot: config.packageRoot,
      agentDir: config.agentDir,
      additionalSkillPaths: [],
      noPromptTemplates: config.noPromptTemplates ?? true,
      systemPromptOverride: () =>
        config.sentinel + '\\n' + readFileSync(config.systemFragmentFile, 'utf8'),
      agentsFilesOverride: () => ({ agentsFiles: [] }),
    })
    await engine.loadOrionRuntimePackage(loader, {
      hooksConfig: {},
      hookOptions: { log: () => {} },
      services,
      registrationReceipt,
    })

    const skillsResult = loader.getSkills()
    const promptsResult = loader.getPrompts()
    const prompts = (promptsResult?.prompts ?? promptsResult ?? [])
    console.log(JSON.stringify({
      skillNames: (skillsResult?.skills ?? []).map((s) => s.name),
      promptInventory: Array.isArray(prompts)
        ? prompts.map((p) => p?.filePath ?? p?.path ?? p?.name ?? String(p))
        : [],
      systemPrompt: String(loader.getSystemPrompt() ?? ''),
      receiptAdapters: registrationReceipt.map((entry) => entry.adapter),
    }))
    void settingsManager
    `,
  );
  const stdout = execFileSync(process.execPath, [driverPath, configPath], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env },
  });
  return JSON.parse(stdout.trim().split('\n').pop() as string);
}

describe('row 6 — skills/system/prompts (hermetic package loader)', () => {
  it('skill discoverable; opaque fragment affects assembly; production prompt inventory EMPTY', () => {
    const row = FIXTURE.row06_skills_system_prompts;
    const workDir = makeTempDir('parity-row6a-');
    const { packageRoot } = makeLoaderFixture(workDir);
    const cwd = join(workDir, 'cwd');
    const agentDir = join(workDir, 'agent');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });

    const report = runLoaderDriver(workDir, {
      engineModule: join(SIDECAR_ROOT, 'engine', 'orion-runtime-package.mjs'),
      packageRoot,
      cwd,
      agentDir,
      sentinel: row.sentinel,
      systemFragmentFile: join(packageRoot, 'generated', 'system', 'system-decoy-4b2c.md'),
    });

    expect(report.skillNames).toContain(row.discoverableSkill);
    expect(report.systemPrompt).toContain(row.sentinel);
    expect(report.systemPrompt).toContain(row.opaqueFragmentMarker);
    expect(report.promptInventory).toEqual(row.productionPromptInventory);
    expect(report.receiptAdapters).toEqual(FIXTURE.row07_package_adapters.adapterIds);
  }, 180_000);

  it('a synthetic explicit canonical-source prompt fixture is discoverable exactly ONCE', () => {
    const row = FIXTURE.row06_skills_system_prompts;
    const workDir = makeTempDir('parity-row6b-');
    const { packageRoot } = makeLoaderFixture(workDir, { promptTemplates: true });
    const cwd = join(workDir, 'cwd');
    const agentDir = join(workDir, 'agent');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });

    const report = runLoaderDriver(workDir, {
      engineModule: join(SIDECAR_ROOT, 'engine', 'orion-runtime-package.mjs'),
      packageRoot,
      cwd,
      agentDir,
      noPromptTemplates: false,
      sentinel: row.sentinel,
      systemFragmentFile: join(packageRoot, 'generated', 'system', 'system-decoy-4b2c.md'),
    });

    const templateEntries = report.promptInventory.filter((p: string) =>
      p.includes(row.canonicalSourceTemplate),
    );
    expect(templateEntries).toHaveLength(row.canonicalSourceCount);
  }, 180_000);
});

// ===========================================================================
// Row 7 — Package adapters: every registration receipt from @orion/pi-runtime
// ===========================================================================

describe('row 7 — package adapters (registration receipts from @orion/pi-runtime)', () => {
  it('every adapter receipt originates from the package, in fixed order, with capabilities', async () => {
    const row = FIXTURE.row07_package_adapters;
    const { registrationReceipt } = await registerPackageOverRealCatalog();
    expect(SOURCE_PACKAGE).toBe(row.sourcePackage);
    expect(registrationReceipt.map((e) => e.adapter)).toEqual(row.adapterIds);
    for (const entry of registrationReceipt) {
      expect(entry.sourcePackage).toBe(row.sourcePackage);
      expect(entry.capabilities.length).toBeGreaterThan(0);
    }
  });
});

// ===========================================================================
// Row 8 — Agent folders: layered load + D9 subagent body filtering
// ===========================================================================

describe('row 8 — agent folders (layered load + D9 filtering)', () => {
  function writeFolderAgent(
    dir: string,
    slug: string,
    opts: { body: string; soul?: string; memory?: string },
  ) {
    const agentDir = join(dir, slug);
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, 'AGENTS.md'), opts.body);
    writeFileSync(join(agentDir, 'config.yaml'), `name: ${slug}\ndescription: ${slug}\n`);
    if (opts.soul) writeFileSync(join(agentDir, 'SOUL.md'), opts.soul);
    if (opts.memory) writeFileSync(join(agentDir, 'MEMORY.md'), opts.memory);
  }

  it('the vault layer REPLACES a same-slug builtin agent entirely (D4)', () => {
    const row = FIXTURE.row08_agent_folders;
    const builtinDir = makeTempDir('parity-row8-builtin-');
    const vaultDir = makeTempDir('parity-row8-vault-');
    writeFolderAgent(builtinDir, 'shadowed', { body: 'BUILTIN-BODY' });
    writeFolderAgent(vaultDir, 'shadowed', { body: 'VAULT-BODY' });

    const { bySlug } = resolveAgentLayered({ builtinDir, vaultDir });
    expect(bySlug.get('shadowed')?.sourceLayer).toBe(row.layerWinner);

    const top = resolveTopLevelAgentBody('shadowed', { builtinDir, vaultDir });
    expect(top?.body).toContain('VAULT-BODY');
    expect(top?.body).not.toContain('BUILTIN-BODY');
  });

  it('top-level bootstrap keeps SOUL+MEMORY; D9 subagent dispatch threads AGENTS.md ONLY', async () => {
    const row = FIXTURE.row08_agent_folders;
    const agentsDir = makeTempDir('parity-row8-d9-');
    const childCwd = join(agentsDir, 'child-ws');
    mkdirSync(childCwd, { recursive: true });
    writeFolderAgent(agentsDir, 'persona', {
      body: `${row.agentsBodyMarker} instructions`,
      soul: `${row.soulMarker} voice`,
      memory: `${row.memoryMarker} seed`,
    });
    clearAgentCache();

    // Top-level (chat) resolution retains the full identity.
    const top = resolveTopLevelAgentBody('persona', { builtinDir: agentsDir });
    expect(top?.body).toContain(row.agentsBodyMarker);
    expect(top?.body).toContain(row.soulMarker);
    expect(top?.body).toContain(row.memoryMarker);

    // Subagent dispatch (through the host seam) is AGENTS.md only. The
    // child cwd narrows INSIDE the parent workspace (non-widening contract).
    const parent = createRunPolicyContext({
      schemaVersion: 2,
      processGeneration: 8,
      accessMode: 'sandboxed',
      workspaceRoot: agentsDir,
      containmentRoot: agentsDir,
      projectPath: agentsDir,
      ruleRevision: 1,
      ruleGeneration: createHash('sha256').update('[]').update('\n').update('[]').digest('hex'),
      securityRevision: 2,
      activeRules: [],
      pathGrants: [],
      userAvailable: true,
    });
    const child = deriveChildRunPolicyContext(parent, { requestedCwd: childCwd });
    await runSubagent('persona', 'persona work', {
      agentsDir,
      cwd: child.executionCwd,
      runPolicyContext: child,
      canUseTool: vi.fn(async () => ({ behavior: 'allow' })),
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-scripted' },
      emit: vi.fn(),
      requestId: 'req-row8',
      toolId: 'tool-row8',
      log: seams.logMock,
    });

    expect(seams.mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = seams.mockRunPiSession.mock.calls[0];
    const prompt = String(input.deps.ctx.systemPromptOverride ?? '');
    expect(prompt).toContain(row.agentsBodyMarker);
    expect(prompt).not.toContain(row.soulMarker);
    expect(prompt).not.toContain(row.memoryMarker);
  });
});

// ===========================================================================
// Row 9 — Ask User Question: request event + resumed answer
// ===========================================================================

describe('row 9 — Ask User Question (request event + resumed answer)', () => {
  it('emits questionRequest over IPC and resumes with the delivered answer', async () => {
    const row = FIXTURE.row09_ask_user_question;
    const emitted: any[] = [];
    const tool = createAskUserQuestionTool({
      emit: (event: any) => emitted.push(event),
      getRequestId: () => 'req-row9',
      getConversationId: () => 'conv-row9',
      log: seams.logMock,
    });

    const pending = tool.execute(
      'r9',
      {
        question: 'Which option?',
        options: [{ label: 'Option A' }, { label: 'Option B' }],
      },
      abortSignal(),
      onUpdate,
      {},
    );

    // The request event reaches the IPC pipeline with the frontend shape.
    await vi.waitFor(() => {
      expect(emitted.some((e) => e.type === row.requestEventType)).toBe(true);
    });
    const request = emitted.find((e) => e.type === row.requestEventType);
    expect(request.conversationId).toBe('conv-row9');
    expect(request.questions[0].options.length).toBe(2);

    // Resume: the answer path completes the SAME tool call.
    handleQuestionResponse({
      requestId: request.requestId,
      answers: { 'Which option?': row.answer },
    });
    const result = await pending;
    expect(result.details.answered).toBe(true);
    expect(textOf(result)).toContain(row.answer);
  });

  it('the package ask-user-question adapter delegates to the questions service (full envelope)', async () => {
    const { tools, questionsRequest } = await registerPackageOverRealCatalog();
    const ask = tools.get('ask_user_question');
    expect(ask).toBeTruthy();
    const result = await ask.execute('r9p', {
      question: 'Proceed?',
      options: [{ label: 'Yes' }, { label: 'No' }],
    });
    expect(questionsRequest).toHaveBeenCalledTimes(1);
    expect(result.details.answered).toBe(true);
  });
});

// ===========================================================================
// Row 10 — Model switching: both stay Pi; same-provider switch rebuilds
// ===========================================================================

describe('row 10 — model switching (Claude + non-Claude both Pi; same-provider rebuild)', () => {
  it('Claude and non-Claude selections BOTH resolve to the Pi engine (no SDK fallback)', () => {
    const row = FIXTURE.row10_model_switching;
    const claude = resolvePiModelRoute('claude-sonnet-4-6');
    expect(claude).toMatchObject(row.claudeRoute);
    const gemini = resolvePiModelRoute('google/gemini-3-pro-preview');
    expect(gemini).toMatchObject(row.nonClaudeRoute);
    // Present-but-garbage is LOUD, never a silent Claude-SDK fallback.
    expect(() => resolvePiModelRoute('gpt-definitely-not-routable')).toThrow(PiModelRouteError);
  });

  it('the package billing-models adapter routes a model_select event to the models service (switch request)', async () => {
    const row = FIXTURE.row10_model_switching;
    const { piEventHandlers, requestSwitch } = await registerPackageOverRealCatalog();
    const handlers = piEventHandlers.get(row.switchEvent) ?? [];
    expect(handlers.length, `no package handler for ${row.switchEvent}`).toBeGreaterThan(0);
    await Promise.all(
      handlers.map((handler) =>
        handler({ model: 'google/gemini-3-flash', previousModel: 'google/gemini-3-pro-preview' }),
      ),
    );
    expect(requestSwitch).toHaveBeenCalledTimes(1);
    expect(requestSwitch.mock.calls[0][0]).toMatchObject({ model: 'google/gemini-3-flash' });
  });

  it('a same-provider model switch flips the execution fingerprint (session rebuild identity)', () => {
    const base = executionComponents();
    const a = buildExecutionFingerprint(base);
    const b = buildExecutionFingerprint({
      ...base,
      modelId: 'gemini-3-flash',
      orionModelId: 'google/gemini-3-flash',
    });
    expect(b.fingerprint).not.toBe(a.fingerprint);
    expect(diffFingerprintComponents('execution', a.components, b.components)).toBe(
      'execution:modelId',
    );
  });
});

// ===========================================================================
// Row 11 — Claude context variants: 200K/no-beta vs [1m] 1M/one-beta
// ===========================================================================

describe('row 11 — Claude context variants (bare 200K/no-beta vs [1m] 1M/one-beta)', () => {
  it('route → registry descriptor → per-query clone agree for bare and [1m]; suffix never reaches the wire id', async () => {
    const row = FIXTURE.row11_claude_context_variants;
    expect(ORION_ANTHROPIC_BASE_CONTEXT).toBe(row.baseContext);
    expect(ORION_ANTHROPIC_1M_CONTEXT).toBe(row.context1m);
    expect(ORION_ANTHROPIC_1M_BETA).toBe(row.oneMBeta);

    const codingAgent = await import(
      /* @vite-ignore */
      pathToFileURL(
        resolve(
          SIDECAR_ROOT,
          'node_modules',
          '@earendil-works/pi-coding-agent',
          'dist',
          'index.js',
        ),
      ).href
    );
    const registry = codingAgent.ModelRegistry.inMemory(codingAgent.AuthStorage.inMemory());
    registerOrionAnthropicProvider(registry, {
      ANTHROPIC_BASE_URL: 'https://worker.example.com',
      ANTHROPIC_AUTH_TOKEN: 'device-test-identity',
    });

    const base = DEFAULT_MODEL;
    for (const wants1M of [false, true]) {
      const id = wants1M ? `${base}[1m]` : base;
      const route = resolvePiModelRoute(id);
      expect(route).toEqual({
        engine: 'pi',
        provider: ORION_ANTHROPIC_PROVIDER,
        modelId: base,
        wants1M,
      });
      const descriptor = registry.find(route.provider, route.modelId);
      expect(descriptor).toBeTruthy();
      expect(descriptor.id).toBe(base);
      expect(descriptor.contextWindow).toBe(row.baseContext);

      const resolved = applyOrionAnthropicContextVariant(descriptor, route);
      if (wants1M) {
        expect(resolved.contextWindow).toBe(row.context1m);
        expect(resolved.headers?.['anthropic-beta']).toBe(row.oneMBeta);
        // The clone never mutates the shared descriptor.
        expect(descriptor.contextWindow).toBe(row.baseContext);
        expect(descriptor.headers?.['anthropic-beta']).toBeUndefined();
      } else {
        expect(resolved).toBe(descriptor);
        expect(String(resolved.headers?.['anthropic-beta'] ?? '')).not.toContain('context-1m');
      }
    }

    // Fail-closed: [1m] on a non-capable id throws (never a 200K wire lie).
    expect(() => resolvePiModelRoute('claude-haiku-4-5-20251001[1m]')).toThrow(PiModelRouteError);
  });

  it('a bare↔[1m] toggle flips the execution fingerprint (never shares one live session)', () => {
    const base = executionComponents({
      provider: 'orion-anthropic',
      modelId: DEFAULT_MODEL,
      orionModelId: DEFAULT_MODEL,
    });
    const bare = buildExecutionFingerprint(base);
    const oneM = buildExecutionFingerprint({ ...base, wants1M: true });
    expect(oneM.fingerprint).not.toBe(bare.fingerprint);
  });
});

// ===========================================================================
// Row 12 — Fresh/cache: unchanged reuse + EVERY invalidation row
// ===========================================================================

function policyContextComponents(overrides: Record<string, unknown> = {}) {
  return {
    policyIdentity: 'parity-policy-1',
    accessMode: 'sandboxed',
    workspaceRoot: '/vault',
    projectPath: '/vault/Projects/x',
    executionCwd: '/vault/Projects/x',
    securityRevision: 3,
    activeRules: [
      {
        toolKey: 'builtin::Bash',
        decision: 'allow',
        scopeKind: 'global',
        projectPath: '__global__',
      },
    ],
    userAvailable: true,
    ...overrides,
  };
}

function accessProfileComponents(overrides: Record<string, unknown> = {}) {
  return {
    accessMode: 'sandboxed',
    userAvailable: true,
    securityProfileRevision: 3,
    securityFingerprint: 'a'.repeat(64),
    ...overrides,
  };
}

function executionComponents(overrides: Record<string, unknown> = {}) {
  return {
    provider: 'google',
    modelId: 'gemini-3-pro-preview',
    orionModelId: 'google/gemini-3-pro-preview',
    wants1M: false,
    transportMode: 'pooled-proxy',
    accountIdentity: 'device-uuid-1',
    reasoning: 'high',
    outputLimit: null,
    agentSlug: null,
    systemPromptDigest: 'b'.repeat(64),
    packageManifestDigest: 'c'.repeat(64),
    toolProfile: 'standard',
    packageProfile: 'standard',
    hookProfile: 'standard',
    toolSurfaceDigest: null,
    mcpSurfaceDigest: 'd'.repeat(64),
    capabilityProfile: {
      codeExecutionMode: 'enabled',
      fileEditMode: 'full',
      modelSwitchMode: 'enabled',
      piSandbox: null,
      commandPrefixBypass: [],
      deniedCommandPrefixes: [],
      memoryBridgeAvailable: false,
    },
    ...overrides,
  };
}

describe('row 12 — fresh/cache (unchanged reuse + every invalidation row)', () => {
  it('unchanged inputs reuse the same identity on BOTH fingerprints', () => {
    const row = FIXTURE.row12_fresh_cache;
    const auth1 = buildAuthorityFingerprint(policyContextComponents(), accessProfileComponents());
    const auth2 = buildAuthorityFingerprint(policyContextComponents(), accessProfileComponents());
    expect(auth2.fingerprint).toBe(auth1.fingerprint);
    expect(diffFingerprintComponents('authority', auth1.components, auth2.components)).toBeNull();
    // M4 authority completeness: pin the FULL authority component key set
    // (mirrors the execution side's strict EXECUTION_COMPONENT_KEYS) — a
    // 9th production authority input must force a fixture update here.
    expect(Object.keys(auth1.components).sort()).toEqual([...row.authorityComponentKeys].sort());

    const exec1 = buildExecutionFingerprint(executionComponents());
    const exec2 = buildExecutionFingerprint(executionComponents());
    expect(exec2.fingerprint).toBe(exec1.fingerprint);
    expect(diffFingerprintComponents('execution', exec1.components, exec2.components)).toBeNull();
  });

  it('EVERY authority invalidation row flips the authority fingerprint', () => {
    const row = FIXTURE.row12_fresh_cache;
    const base = buildAuthorityFingerprint(policyContextComponents(), accessProfileComponents());
    const flips: Record<string, [Record<string, unknown>, Record<string, unknown>]> = {
      policyIdentity: [{ policyIdentity: 'parity-policy-2' }, {}],
      workspaceRoot: [{ workspaceRoot: '/vault2' }, {}],
      projectPath: [{ projectPath: null }, {}],
      executionCwd: [{ executionCwd: '/vault' }, {}],
      activeRules: [{ activeRules: [] }, {}],
      accessMode: [{ accessMode: 'unrestricted' }, { accessMode: 'unrestricted' }],
      securityProfileRevision: [{}, { securityProfileRevision: 4 }],
      userAvailable: [{ userAvailable: false }, { userAvailable: false }],
    };
    expect(Object.keys(flips).sort()).toEqual([...row.authorityFlipRows].sort());
    for (const [name, [ctxOver, profOver]] of Object.entries(flips)) {
      const flipped = buildAuthorityFingerprint(
        policyContextComponents(ctxOver),
        accessProfileComponents(profOver),
      );
      expect(flipped.fingerprint, `authority row ${name} must invalidate`).not.toBe(
        base.fingerprint,
      );
    }
  });

  it('EVERY execution invalidation row flips the execution fingerprint', () => {
    const row = FIXTURE.row12_fresh_cache;
    const base = buildExecutionFingerprint(executionComponents());
    const flips: Record<string, Record<string, unknown>> = {
      provider: {
        provider: 'orion-anthropic',
        modelId: DEFAULT_MODEL,
        orionModelId: DEFAULT_MODEL,
      },
      modelId: { modelId: 'gemini-3-flash' },
      orionModelId: { orionModelId: 'google/gemini-3-flash' },
      wants1M: { wants1M: true },
      transportMode: { transportMode: 'byok' },
      accountIdentity: { accountIdentity: null },
      reasoning: { reasoning: 'low' },
      outputLimit: { outputLimit: 4096 },
      agentSlug: { agentSlug: 'zoe' },
      systemPromptDigest: { systemPromptDigest: 'e'.repeat(64) },
      packageManifestDigest: { packageManifestDigest: null },
      toolProfile: { toolProfile: 'none' },
      packageProfile: { packageProfile: 'none' },
      hookProfile: { hookProfile: 'none' },
      toolSurfaceDigest: { toolSurfaceDigest: 'f'.repeat(64) },
      mcpSurfaceDigest: { mcpSurfaceDigest: '0'.repeat(64) },
      capabilityProfile: {
        capabilityProfile: {
          ...(executionComponents().capabilityProfile as Record<string, unknown>),
          memoryBridgeAvailable: true,
        },
      },
    };
    expect(Object.keys(flips).sort()).toEqual([...row.executionFlipRows].sort());
    for (const [name, over] of Object.entries(flips)) {
      const flipped = buildExecutionFingerprint(executionComponents(over));
      expect(flipped.fingerprint, `execution row ${name} must invalidate`).not.toBe(
        base.fingerprint,
      );
    }
  });
});

// ===========================================================================
// Row 13 — Sandboxed/Unrestricted: expected widening + hard floors
// ===========================================================================

describe('row 13 — Sandboxed/Unrestricted (widening + hard floors)', () => {
  it('unrestricted mode widens fs access outside the workspace; sandboxed does not', async () => {
    const root = makeTempDir('parity-row13-');
    const outside = makeTempDir('parity-row13-out-');
    const target = join(outside, 'widened.txt');

    // #587 Phase C (D2): Sandboxed PROMPTS for an outside-root write (Allow
    // once); a declined / no-user prompt denies and creates nothing.
    // Unrestricted skips containment (floors still apply).
    const make = (accessMode: 'sandboxed' | 'unrestricted') =>
      createSandboxedFsTools({
        cwd: root,
        policy: withoutBuiltInRoots(buildPolicy({ fileRoot: root, log: seams.logMock }), root),
        accessMode,
        promptBridge:
          accessMode === 'sandboxed'
            ? {
                promptRead: vi.fn(async () => ({ allowed: false })),
                promptWrite: vi.fn(async () => ({ allowed: false })),
              }
            : {
                promptRead: vi.fn(async () => ({ allowed: true })),
                promptWrite: vi.fn(async () => ({ allowed: true })),
              },
        log: seams.logMock,
      });

    const sandboxedWrite = make('sandboxed').find((t: any) => t.name === 'write') as any;
    await expect(
      sandboxedWrite.execute('r13s', { path: target, content: 'x' }, abortSignal(), onUpdate),
    ).rejects.toThrow(/write denied by policy/);
    expect(existsSync(target)).toBe(false);

    const unrestrictedWrite = make('unrestricted').find((t: any) => t.name === 'write') as any;
    await unrestrictedWrite.execute(
      'r13u',
      { path: target, content: 'widened' },
      abortSignal(),
      onUpdate,
    );
    expect(readFileSync(target, 'utf8')).toBe('widened');
  });

  it('hard floors hold in BOTH modes (credential paths never readable/writable)', () => {
    const row = FIXTURE.row13_access_modes;
    const home = makeTempDir('parity-row13-floor-');
    const credentials = join(home, '.aws', 'credentials');
    mkdirSync(join(home, '.aws'), { recursive: true });
    writeFileSync(credentials, 'aws_secret\n');
    const reason = getToolHardDenyReason('Read', { file_path: credentials });
    expect(reason).toMatch(new RegExp(row.hardFloorReasonPattern));
    const writeReason = getToolHardDenyReason('Write', { file_path: credentials });
    expect(writeReason).toMatch(new RegExp(row.hardFloorReasonPattern));
  });

  it('the access profile brands both modes distinctly (fingerprint carries the mode)', () => {
    const row = FIXTURE.row13_access_modes;
    const profiles = (row.modes as string[]).map((accessMode) =>
      buildPiAccessProfile({ accessMode, userAvailable: true }),
    );
    expect(profiles.map((p) => p.accessMode)).toEqual(row.modes);
    expect(profiles[0].securityFingerprint).not.toBe(profiles[1].securityFingerprint);
    expect(profiles[0].securityProfileRevision).toBe(PI_SECURITY_PROFILE_REVISION);
  });
});

// ===========================================================================
// Row 14 — Cron/recipe/dream/memory/autopilot/CCW: same host, persistence,
//          cancellation
// ===========================================================================

describe('row 14 — background entrypoints (same host, cancellation, typed no-user policy)', () => {
  it('cron enters the SAME PiSessionHost with real minted authority, namespaced id, and cron-pi billing prefix', async () => {
    const row = FIXTURE.row14_background_entrypoints.cron;
    const root = makeTempDir('parity-row14-cron-');
    const job = {
      id: 'job_parity_row14',
      payload: JSON.stringify({ message: 'hi', model: 'google/gemini-2.5-flash' }),
      permission_mode: 'sandbox',
      timeout_seconds: 10,
    };
    const result = await executeIsolated(job, {
      log: seams.logMock,
      projectDir: root,
      orionDir: root,
      skillsPaths: [],
    });

    expect(seams.mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = seams.mockRunPiSession.mock.calls[0];
    expect(input.entrypoint).toBe(row.entrypoint);
    expect(input.sessionType).toBe(row.sessionType);
    expect(input.userAvailable).toBe(row.userAvailable);
    expect(isTrustedRunPolicyContext(input.runPolicyContext)).toBe(true);
    expect(input.runPolicyContext.userAvailable).toBe(false);
    expect(input.deps.ctx.options.conversationId).toBe(`${row.conversationIdPrefix}${job.id}`);
    expect(input.deps.ctx.usageReportPrefix).toBe(row.usageReportPrefix);
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);

    // The typed background closure denies prompt-requiring tools loudly.
    const decision = await input.deps.perms.boundCanUseTool('SomeApprovalTool', {});
    expect(decision.behavior).toBe('deny');
    expect(String(decision.message)).toMatch(/no user is available/i);
    expect(result.engine).toBe('pi');
  });

  it('CCW subqueries enter the SAME host as utility sessions (profiles pinned, structurally unbilled)', async () => {
    const row = FIXTURE.row14_background_entrypoints.ccw;
    const root = makeTempDir('parity-row14-ccw-');
    const result = await executeCcwSubquery(
      'summarize the module',
      { model: 'google/gemini-2.5-flash', timeoutMs: 10_000 },
      { effectiveCwd: root, orionDir: root, log: seams.logMock },
    );

    expect(seams.mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = seams.mockRunPiSession.mock.calls[0];
    expect(input.entrypoint).toBe(row.entrypoint);
    expect(input.sessionType).toBe(row.sessionType);
    expect(input.userAvailable).toBe(row.userAvailable);
    expect(input.toolProfile).toBe(row.toolProfile);
    expect(input.packageProfile).toBe(row.packageProfile);
    expect(input.hookProfile).toBe(row.hookProfile);
    // Documented deviation encoded as EXPECTED: ccw children are
    // structurally unbilled — usageReportPrefix false, NOT null.
    expect(input.deps.ctx.usageReportPrefix).toBe(row.usageReportPrefix);
    expect(result.success).toBe(true);
  });

  it('cancellation: a background host run that only ends on abort is cancelled by the entrypoint timeout', async () => {
    const root = makeTempDir('parity-row14-abort-');
    seams.mockRunPiSession.mockImplementation(
      (input: any) =>
        new Promise((resolvePromise) => {
          input.abortSignal.addEventListener('abort', () =>
            resolvePromise({
              engine: 'pi-agent',
              text: '',
              responseText: '',
              cancelled: true,
              usage: { inputTokens: 0, outputTokens: 0 },
              cost: { totalUsd: 0 },
            }),
          );
        }),
    );
    const result = await executeCcwSubquery(
      'never finishes',
      { model: 'google/gemini-2.5-flash', timeoutMs: 50 },
      { effectiveCwd: root, orionDir: root, log: seams.logMock },
    );
    expect(result.success).toBe(false);
    expect(String(result.error)).toMatch(/timed out/i);
  });

  it('subagent children enter the host with the subagent contract (namespaced id, unbilled)', async () => {
    const row = FIXTURE.row14_background_entrypoints.subagent;
    const agentsDir = makeTempDir('parity-row14-sub-');
    const childCwd = join(agentsDir, 'child-ws');
    mkdirSync(childCwd, { recursive: true });
    writeFileSync(join(agentsDir, 'helper.md'), '---\ndescription: helper agent\n---\nHelper body');
    clearAgentCache();
    const parent = createRunPolicyContext({
      schemaVersion: 2,
      processGeneration: 9,
      accessMode: 'sandboxed',
      workspaceRoot: agentsDir,
      containmentRoot: agentsDir,
      projectPath: agentsDir,
      ruleRevision: 1,
      ruleGeneration: createHash('sha256').update('[]').update('\n').update('[]').digest('hex'),
      securityRevision: 2,
      activeRules: [],
      pathGrants: [],
      userAvailable: true,
    });
    const child = deriveChildRunPolicyContext(parent, { requestedCwd: childCwd });
    await runSubagent('helper', 'do the thing', {
      agentsDir,
      cwd: child.executionCwd,
      runPolicyContext: child,
      canUseTool: vi.fn(async () => ({ behavior: 'allow' })),
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-scripted' },
      emit: vi.fn(),
      requestId: 'req-row14-sub',
      toolId: 'tool-row14',
      log: seams.logMock,
    });
    const [input] = seams.mockRunPiSession.mock.calls[0];
    expect(input.entrypoint).toBe(row.entrypoint);
    expect(input.sessionType).toBe(row.sessionType);
    expect(input.deps.ctx.options.conversationId).toBe(`${row.conversationIdPrefix}tool-row14`);
    // Documented deviation encoded as EXPECTED: children are structurally
    // unbilled (usage rides the parent envelope).
    expect(input.deps.ctx.usageReportPrefix).toBe(row.usageReportPrefix);
  });
});

// ===========================================================================
// Row 15 — Title/task-prompt generation: Pi utility completion through the
//          trusted host
// ===========================================================================

describe('row 15 — title/task-prompt generation (Pi utility completion through the trusted host)', () => {
  it('generateTitle rides runPiCompletion on the orion-anthropic route with minted utility authority', async () => {
    const row = FIXTURE.row15_utility_generation;
    process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
    process.env.ANTHROPIC_AUTH_TOKEN = 'device-token';
    seams.mockRunPiCompletion.mockResolvedValue({ engine: 'pi-agent', text: 'Parity Title' });

    await generateTitle('req-row15', 'user message', 'assistant response');

    expect(seams.mockRunPiCompletion).toHaveBeenCalledTimes(1);
    const input = seams.mockRunPiCompletion.mock.calls[0][0];
    expect(input.route).toMatchObject({ engine: 'pi', provider: row.titleRouteProvider });
    expect(input.runPolicyContext).toBeTruthy();
    expect(input.runPolicyContext.userAvailable).toBe(false);
    expect(String(input.deps?.requestId ?? '')).toMatch(new RegExp(`^${row.requestIdPrefix}`));
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);

    // The generated title reaches the IPC pipeline.
    const titleEvents = seams.emitMock.mock.calls
      .map((c) => c[0] as any)
      .filter((e) => e?.type === row.titleEventType);
    expect(titleEvents).toHaveLength(1);
    expect(titleEvents[0].title).toBe('Parity Title');
  });

  it('generateTaskPrompt rides the same trusted utility completion (never a raw fetch)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    process.env.ANTHROPIC_BASE_URL = 'https://worker.example.com';
    process.env.ANTHROPIC_AUTH_TOKEN = 'device-token';
    seams.mockRunPiCompletion.mockResolvedValue({
      engine: 'pi-agent',
      text: 'Do the task well.',
    });

    const prompt = await generateTaskPrompt(
      { title: 'Parity task', description: 'prove it' },
      'project context',
    );

    expect(seams.mockRunPiCompletion).toHaveBeenCalledTimes(1);
    const input = seams.mockRunPiCompletion.mock.calls[0][0];
    expect(input.route).toMatchObject({ engine: 'pi', provider: 'orion-anthropic' });
    expect(fetchSpy).not.toHaveBeenCalled();
    // The mocked completion text must round-trip into the returned prompt.
    expect(prompt).toContain('Do the task well.');
    fetchSpy.mockRestore();
  });
});

// ===========================================================================
// Row 16 — Capture/signal/failure evaluators: parent-owned policy,
//          in-process completion, no child spawn / direct fetch
// ===========================================================================

describe('row 16 — evaluators (parent-owned policy, in-process, TRANSPORT-PARITY-ONLY)', () => {
  beforeEach(() => {
    _resetTrustedEvaluatorServiceForTests();
  });

  const LONG = 'x'.repeat(240);

  it('capture/failure/signal verdicts ride runPiCompletion in-process with the EXACT parent-owned minted policy — no direct fetch', async () => {
    const row = FIXTURE.row16_evaluators;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    seams.mockRunPiCompletion.mockResolvedValue({
      text: '{"ok": false, "reason": "worth capturing"}',
    });
    const service = createTrustedEvaluatorService();

    const capture = await service.evaluateCapture({ last_assistant_message: LONG });
    expect(capture.ok).toBe(false);

    seams.mockRunPiCompletion.mockResolvedValueOnce({
      text: '{"ok": false, "reason": "failure worth noting"}',
    });
    const failure = await service.evaluateFailure({ tool: 'Bash', error: 'ENOENT' });
    expect(failure.ok).toBe(false);

    seams.mockRunPiCompletion.mockResolvedValueOnce({
      text: '{"ideas":["adopt the host"],"entities":[]}',
    });
    const signals = await service.extractSignals(
      'I think we should adopt the host everywhere because it centralizes authority.',
    );
    expect(signals.ideas).toEqual(['adopt the host']);

    expect(fetchSpy).not.toHaveBeenCalled();
    for (const call of seams.mockRunPiCompletion.mock.calls) {
      const input = call[0];
      // The route is the UNCONDITIONAL orion-anthropic utility route.
      expect(input.route).toMatchObject({ engine: 'pi', provider: row.routeProvider });
      // Parent-owned, sidecar-minted, no-user policy (REAL mint — branded).
      expect(isTrustedRunPolicyContext(input.runPolicyContext)).toBe(true);
      expect(input.runPolicyContext.userAvailable).toBe(false);
      expect(String(input.deps?.requestId ?? '')).toMatch(new RegExp(`^${row.requestIdPrefix}`));
    }
    fetchSpy.mockRestore();
  });

  it('TRANSPORT-PARITY-ONLY as-is: verdicts are advisory — never decision:"block" — and completion failures fail OPEN', async () => {
    const row = FIXTURE.row16_evaluators;
    const service = createTrustedEvaluatorService();

    seams.mockRunPiCompletion.mockResolvedValueOnce({
      text: '{"ok": false, "reason": "verdict"}',
    });
    const verdict = await service.evaluateCapture({ last_assistant_message: LONG });
    expect('decision' in (verdict as Record<string, unknown>)).toBe(!row.neverDecisionBlock);

    seams.mockRunPiCompletion.mockRejectedValueOnce(new Error('transport down'));
    expect(await service.evaluateCapture({ last_assistant_message: LONG })).toEqual(
      row.failOpenVerdict,
    );
    seams.mockRunPiCompletion.mockRejectedValueOnce(new Error('transport down'));
    expect(await service.evaluateFailure({ tool: 'Bash' })).toEqual(row.failOpenVerdict);
  });
});

// ===========================================================================
// Row 17 — Bot/mobile: trusted bind-or-reject + Pi execution
// ===========================================================================

describe('row 17 — bot/mobile (trusted bind-or-reject ingress)', () => {
  it('composes an EXACT brandable raw authority from trusted sidecar state (bind succeeds)', () => {
    const row = FIXTURE.row17_bot_mobile;
    const root = makeTempDir('parity-row17-');
    const raw = composeBotRunPolicyAuthority({ vaultRoot: root, toolAccessRules: [] });
    const branded = createRunPolicyContext(raw);
    expect(isTrustedRunPolicyContext(branded)).toBe(true);
    expect(branded.userAvailable).toBe(row.userAvailable);
    expect(branded.accessMode).toBe(row.accessMode);
    expect(branded.executionCwd).toBe(root);
  });

  it('REJECTS un-brandable ingress before any child could spawn (fail closed)', () => {
    expect(() =>
      composeBotRunPolicyAuthority({ vaultRoot: 'relative/never', toolAccessRules: [] }),
    ).toThrow();
  });

  it('the query command carries RAW (never branded) authority + the serialized sessionId wire field', () => {
    const row = FIXTURE.row17_bot_mobile;
    const root = makeTempDir('parity-row17b-');
    const command = buildBotQueryCommand({
      prompt: 'hello',
      conversationId: 'bot_telegram_parity',
      sessionId: 'runtime-session-parity',
      platform: 'telegram',
      vaultRoot: root,
    });
    expect(command.type).toBe(row.commandType);
    expect(isTrustedRunPolicyContext(command.options.runPolicyContext)).toBe(false);
    expect(() => createRunPolicyContext(command.options.runPolicyContext)).not.toThrow();
    expect(command.options.sessionId).toBe('runtime-session-parity');
    expect(command.options.userAvailable).toBe(row.userAvailable);
    expect(command.options.accessMode).toBe(row.accessMode);
  });
});

// ===========================================================================
// Row 18 — Billing/auth: Credits/BYOK/OAuth remain separate
// ===========================================================================

describe('row 18 — billing/auth (Credits/BYOK/OAuth stay separate)', () => {
  it('bare claude = internal Credits provider; explicit anthropic/openai-codex = subscription OAuth routes; never mixed', () => {
    const row = FIXTURE.row18_billing_auth;
    // Credits: bare claude routes to the INTERNAL provider…
    expect(resolvePiModelRoute('claude-sonnet-4-6').provider).toBe(row.creditsProvider);
    // …which is deliberately NOT user-selectable as a Pi provider.
    expect(PI_PROVIDERS.has(row.creditsProvider)).toBe(false);
    // OAuth subscription routes are their OWN providers.
    for (const provider of row.oauthProviders as string[]) {
      const route = resolvePiModelRoute(`${provider}/some-model`);
      expect(route.provider).toBe(provider);
      expect(route.provider).not.toBe(row.creditsProvider);
    }
  });

  it('the billing gate classifies BYOK separately from pooled Credits metering, and Credits routes are excluded', () => {
    const row = FIXTURE.row18_billing_auth;
    // BYOK: a pooled provider with a user key is classified 'byok'.
    seams.byokProviders.add('openai');
    expect(classifyPiProviderForGate('openai')).toBe(row.gateClassifications.byok);
    // The internal Credits provider never enters the pooled gate.
    expect(classifyPiProviderForGate(row.creditsProvider)).toBe(
      row.gateClassifications.excludedForCredits,
    );
  });

  it('BYOK credential presence is provider-scoped env state (pi-auth), independent of the Credits pair', () => {
    delete process.env.OPENAI_API_KEY;
    expect(hasProviderKey('openai')).toBe(false);
    process.env.OPENAI_API_KEY = 'sk-parity-test';
    expect(hasProviderKey('openai')).toBe(true);
    delete process.env.OPENAI_API_KEY;
  });
});

// ===========================================================================
// Row 19 — Usage/context: correct context window + usage event
// ===========================================================================

function lifecycleParams(overrides: Record<string, unknown> = {}): any {
  return {
    route: { engine: 'pi', provider: 'orion-anthropic', modelId: DEFAULT_MODEL, wants1M: false },
    prompt: 'hello',
    emit: vi.fn(),
    id: 'req_parity_lifecycle',
    options: { conversationId: 'conv_parity_lifecycle' },
    runPolicyContext: Object.freeze({ policyIdentity: 'parity-policy-lifecycle' }),
    securityFingerprint: 'security-fingerprint-parity',
    startTime: performance.now(),
    setActiveQuery: vi.fn(),
    deleteActiveQuery: vi.fn(),
    generateTitle: vi.fn().mockResolvedValue(undefined),
    checkBalanceWarning: vi.fn(),
    getTurnCount: vi.fn().mockReturnValue(1),
    getAndIncrementTurn: vi.fn(),
    langfuseDeps: { enabled: false, startObservation: null },
    ...overrides,
  };
}

const successAgentResult = (overrides: Record<string, unknown> = {}) => ({
  text: 'parity answer',
  thinking: '',
  cancelled: false,
  usage: { inputTokens: 42, outputTokens: 17 },
  cost: { totalUsd: 0.0002 },
  piStopReason: 'stop',
  contextTokens: 1234,
  ...overrides,
});

describe('row 19 — usage/context (correct window + usage event on the IPC surface)', () => {
  it('bare Claude: complete carries the 200K window; the final usageUpdate carries canonical output tokens', async () => {
    const row = FIXTURE.row19_usage_context;
    seams.mockPiAgentQuery.mockResolvedValueOnce(successAgentResult());
    const emit = vi.fn();
    await runPiAgentQuery(lifecycleParams({ emit }));

    const events = emit.mock.calls.map((c) => c[0] as any);
    const completes = events.filter((e) => e?.type === row.completeEventType);
    expect(completes).toHaveLength(1);
    expect(completes[0].contextWindow).toBe(row.bareContextWindow);

    const usage = events.filter((e) => e?.type === row.usageEventType);
    expect(usage.length).toBeGreaterThan(0);
    expect(usage[usage.length - 1].outputTokens).toBe(17);
  });

  it('[1m] Claude: the SAME lifecycle emits the 1M window (gauge matches the wire variant)', async () => {
    const row = FIXTURE.row19_usage_context;
    seams.mockPiAgentQuery.mockResolvedValueOnce(successAgentResult());
    const emit = vi.fn();
    await runPiAgentQuery(
      lifecycleParams({
        emit,
        route: { engine: 'pi', provider: 'orion-anthropic', modelId: DEFAULT_MODEL, wants1M: true },
      }),
    );
    const completes = emit.mock.calls
      .map((c) => c[0] as any)
      .filter((e) => e?.type === row.completeEventType);
    expect(completes).toHaveLength(1);
    expect(completes[0].contextWindow).toBe(row.oneMContextWindow);
  });
});

// ===========================================================================
// Row 20 — Cancellation/error: ONE terminal event with a typed status
// ===========================================================================

describe('row 20 — cancellation/error (one terminal event, typed status)', () => {
  function terminalEvents(emit: ReturnType<typeof vi.fn>) {
    const row = FIXTURE.row20_cancellation_error;
    return emit.mock.calls
      .map((c) => c[0] as any)
      .filter((e) => (row.terminalEventTypes as string[]).includes(e?.type));
  }

  it('cancellation yields EXACTLY ONE terminal event: cancelled (no complete, no error)', async () => {
    const row = FIXTURE.row20_cancellation_error;
    seams.mockPiAgentQuery.mockResolvedValueOnce(
      successAgentResult({ cancelled: true, text: '', piStopReason: 'aborted' }),
    );
    const emit = vi.fn();
    await runPiAgentQuery(lifecycleParams({ emit }));
    const terminals = terminalEvents(emit);
    expect(terminals).toHaveLength(1);
    expect(terminals[0].type).toBe(row.cancelledEventType);
  });

  it('a provider failure yields EXACTLY ONE typed error + EXACTLY ONE unwind complete (stopReason error) — never duplicates', async () => {
    const row = FIXTURE.row20_cancellation_error;
    seams.mockPiAgentQuery.mockResolvedValueOnce(
      successAgentResult({
        text: '',
        piStopReason: 'error',
        usage: { inputTokens: 0, outputTokens: 0 },
        cost: { totalUsd: 0 },
        contextTokens: 0,
        errorMessage: 'upstream provider exploded',
        errorCode: row.typedErrorCode,
      }),
    );
    const emit = vi.fn();
    await runPiAgentQuery(lifecycleParams({ emit }));
    const terminals = terminalEvents(emit);

    // Documented production contract (fixture _errorPathNote): the typed
    // error event carries the status; ONE terminal complete with
    // stopReason 'error' unwinds the frontend machine. No cancelled, no
    // duplicate of either.
    const errors = terminals.filter((e) => e.type === row.errorEventType);
    const completes = terminals.filter((e) => e.type === 'complete');
    expect(terminals).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(completes).toHaveLength(1);
    expect(errors[0].code).toBe(row.typedErrorCode);
    expect(typeof errors[0].recoverable).toBe('boolean');
    expect(errors[0].provider).toBe('orion-anthropic');
    expect(completes[0].stopReason).toBe(row.errorPathStopReason);
  });

  it('an empty result without upstream detail falls back to the typed EMPTY_QUERY_RESULT code (same single-pair shape)', async () => {
    const row = FIXTURE.row20_cancellation_error;
    seams.mockPiAgentQuery.mockResolvedValueOnce(
      successAgentResult({
        text: '',
        piStopReason: 'error',
        usage: { inputTokens: 0, outputTokens: 0 },
        cost: { totalUsd: 0 },
        contextTokens: 0,
        errorMessage: null,
        errorCode: null,
      }),
    );
    const emit = vi.fn();
    await runPiAgentQuery(lifecycleParams({ emit }));
    const terminals = terminalEvents(emit);
    const errors = terminals.filter((e) => e.type === row.errorEventType);
    const completes = terminals.filter((e) => e.type === 'complete');
    expect(errors).toHaveLength(1);
    expect(completes).toHaveLength(1);
    expect(errors[0].code).toBe(row.emptyFallbackCode);
    expect(completes[0].stopReason).toBe(row.errorPathStopReason);
  });
});
