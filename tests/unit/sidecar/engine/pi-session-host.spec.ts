/**
 * Spec 5 — PiSessionHost (engine/pi-session-host.mjs).
 *
 * The SINGLE construction path for Pi sessions (mega-plan Task 7):
 *   - runPiSession(): authority-first rejection, cached-vs-fresh
 *     orchestration, cache ownership.
 *   - runPiCompletion(): utility completion wrapper — command 'complete',
 *     sessionType 'utility', userAvailable false, all profiles 'none',
 *     no agent tools, no lifecycle wrapper, no package load, never cached
 *     (M20 — ships consumer-less; Spec 6 migrates callers).
 *
 * Step-4 additions: the dual-fingerprint invalidation matrix lives in this
 * file too (table-driven, mega-plan L851-864).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const emitMock = vi.fn();
const logMock = vi.fn();
const RUN_POLICY_ID = 'policy-ctx-1';

const getSessionMock = vi.fn();
const removeSessionMock = vi.fn();
const disposeCachedSessionForArchiveMock = vi.fn(async () => {});
const cacheSessionMock = vi.fn();
const updateLastUsedMock = vi.fn();
const attachManagerMock = vi.fn();
const removeAllMock = vi.fn();
const markSessionCreatingMock = vi.fn(() => ({ resolve: vi.fn(), reject: vi.fn() }));
const getOrWaitForSessionMock = vi.fn(async () => null);
const consumePreparedReceiptMock = vi.fn(async () => ({ status: 'none' as const }));
const runPiAgentQueryMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  responseText: 'OK',
}));
const piAgentQueryMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  engine: 'pi-agent',
  text: 'completion',
}));
const buildPiCustomToolsMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  tools: [{ name: 'Bash', description: 'shell' }],
  toolsRef: { current: null },
  sessionRef: { current: null },
  mcpToolDefs: {},
}));
const composePiToolMiddlewareMock = vi.fn(async () => []);
const loadContinuityMock = vi.fn(async () => null);
const formatContinuityPromptMock = vi.fn(() => 'STRUCTURED_CONTINUITY');
const isEmptyContinuityMock = vi.fn(() => false);

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...a: unknown[]) => emitMock(...a),
  log: (...a: unknown[]) => logMock(...a),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs', () => ({
  getSession: (...a: unknown[]) => getSessionMock(...(a as [])),
  removeSession: (...a: unknown[]) => removeSessionMock(...(a as [])),
  disposeCachedSessionForArchive: (...a: unknown[]) =>
    disposeCachedSessionForArchiveMock(...(a as [])),
  cacheSession: (...a: unknown[]) => cacheSessionMock(...(a as [])),
  updateLastUsed: (...a: unknown[]) => updateLastUsedMock(...(a as [])),
  attachManager: (...a: unknown[]) => attachManagerMock(...(a as [])),
  removeAll: (...a: unknown[]) => removeAllMock(...(a as [])),
  markSessionCreating: (...a: unknown[]) => markSessionCreatingMock(...(a as [])),
  getOrWaitForSession: (...a: unknown[]) => getOrWaitForSessionMock(...(a as [])),
  clearPendingCreation: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/run-policy-context.mjs', () => ({
  assertTrustedRunPolicyContext: (context: { __trusted?: boolean } | null | undefined) => {
    if (!context || context.__trusted !== true) {
      throw new Error('Invalid RunPolicyContext: untrusted');
    }
    return context;
  },
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs', () => ({
  runPiAgentQuery: (...a: unknown[]) => runPiAgentQueryMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session.mjs', () => ({
  piAgentQuery: (...a: unknown[]) => piAgentQueryMock(...(a as [])),
  mapEffortToThinking: (effort: string | undefined) => {
    switch (effort) {
      case 'low':
        return 'low';
      case 'medium':
        return 'medium';
      case 'high':
        return 'high';
      case 'max':
        return 'xhigh';
      default:
        return 'medium';
    }
  },
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-project-switch-state.mjs', () => ({
  consumePiProjectSwitchPreparedReceipt: (...a: unknown[]) =>
    consumePreparedReceiptMock(...(a as [])),
  PROJECT_SWITCH_PENDING: 'PROJECT_SWITCH_PENDING',
}));
vi.mock('../../../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  buildPiCustomTools: (...a: unknown[]) => buildPiCustomToolsMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/query/compose-pi-tool-middleware.mjs', () => ({
  composePiToolMiddleware: (...a: unknown[]) => composePiToolMiddlewareMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/continuity/store.mjs', () => ({
  loadContinuity: (...a: unknown[]) => loadContinuityMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/continuity/formatter.mjs', () => ({
  formatContinuityPrompt: (...a: unknown[]) => formatContinuityPromptMock(...(a as [])),
  isEmptyContinuity: (...a: unknown[]) => isEmptyContinuityMock(...(a as [])),
}));
// Spec 6 (A5): the package loader seam — the REAL load is covered by the
// parity oracle, the canary, and orion-runtime-package.spec.ts; this suite
// asserts the HOST orchestration (this spec mocks node:fs, which would
// hollow a real package resolution).
const PACKAGE_ADAPTER_IDS = [
  'memory-para',
  'canvas-mcp',
  'mcp-surface',
  'permissions',
  'billing-models',
  'ask-user-question',
  'agents-subagents',
  'lifecycle-ipc',
];
const packageSinkDef = {
  name: 'mcp__orion__query_para',
  description: 'pkg tool',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ content: [] }),
};
const buildOrionRuntimeLoaderMock = vi.fn((options: Record<string, unknown>) => ({
  loader: { __pkgLoader: true, options },
  settingsManager: { __pkgSettings: true },
  packageRoot: '/pkg',
}));
const loadOrionRuntimePackageMock = vi.fn(
  async (_loader: unknown, context: { registrationReceipt: any[]; registeredToolDefs: any[] }) => {
    for (const adapter of PACKAGE_ADAPTER_IDS) {
      context.registrationReceipt.push({
        adapter,
        sourcePackage: '@orion/pi-runtime',
        capabilities: [],
      });
    }
    context.registeredToolDefs.push(packageSinkDef);
  },
);
vi.mock('../../../../src-tauri/sidecar/engine/orion-runtime-package.mjs', () => ({
  buildOrionRuntimeLoader: (...a: unknown[]) => buildOrionRuntimeLoaderMock(...(a as [])),
  loadOrionRuntimePackage: (...a: unknown[]) => loadOrionRuntimePackageMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-hook-adapter.mjs', () => ({
  loadHooksConfig: vi.fn(() => ({})),
  createOrionHookExtension: vi.fn(() => () => {}),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs', () => ({
  loadAgentCatalog: vi.fn(() => []),
}));
vi.mock('../../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: vi.fn(() => 'PERSONALITY'),
  loadToolsDoc: vi.fn(() => 'PI_TOOLS'),
}));
const buildOrionSystemPromptMock = vi.fn(() => 'ORION_SYSTEM_PROMPT');
vi.mock('../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs', () => ({
  buildOrionSystemPrompt: (...a: unknown[]) => buildOrionSystemPromptMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs', async (importOriginal) => ({
  ...(await importOriginal()),
  hasSessionFiles: vi.fn(() => true),
  // #613: the host's recovery gate uses the content-validating classifier.
  hasUsableSessionFiles: vi.fn(() => true),
}));
vi.mock('../../../../src-tauri/sidecar/query/conversation-context.mjs', async (importOriginal) => ({
  ...(await importOriginal()),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-hooks.mjs', () => ({
  applyMiddleware: vi.fn((tools: unknown) => tools),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-tools.mjs', () => ({
  UNSAFE_FOR_CHILDREN: new Set(['spawn_subagent']),
  populateChildToolset: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/external-mcp-manager.mjs', () => ({
  ExternalMcpManager: class {
    closeAll = vi.fn(async () => {});
    updateServerDefs = vi.fn();
  },
}));
vi.mock('../../../../src-tauri/sidecar/engine/mcp-oauth/index.mjs', () => ({
  getOAuthSingleton: vi.fn(() => ({})),
}));
vi.mock('../../../../src-tauri/sidecar/agents/loader.mjs', () => ({
  resolveTopLevelAgentBody: vi.fn(() => null),
}));
const existsSyncMock = vi.fn<(...a: unknown[]) => boolean>(() => false);
const readFileSyncMock = vi.fn<(...a: unknown[]) => string>(() => '');
var actualExistsSync: typeof import('node:fs').existsSync;
var actualReadFileSync: typeof import('node:fs').readFileSync;
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  actualExistsSync = actual.existsSync;
  actualReadFileSync = actual.readFileSync;
  const fns = {
    ...actual,
    existsSync: (...a: unknown[]) => existsSyncMock(...(a as [])),
    readFileSync: (...a: unknown[]) => readFileSyncMock(...(a as [])),
  };
  return { ...fns, default: fns };
});

import {
  runPiSession,
  runPiCompletion,
  setCachedSession,
  evictPiSession,
  evictPiSessionForProjectSwitchArchive,
  PiArchiveEvictionError,
  PI_ARCHIVE_EVICTION_ERROR_MESSAGE,
  removeAllPiSessions,
  noteModelSwitch,
  derivePiTransportDescriptor,
  computePiSessionFingerprints,
  _resetPiHostFingerprintCaches,
} from '../../../../src-tauri/sidecar/engine/pi-session-host.mjs';
import { refreshPiTurnBinding } from '../../../../src-tauri/sidecar/engine/pi-turn-binding.mjs';
import { hasUsableSessionFiles } from '../../../../src-tauri/sidecar/engine/pi-session-manager.mjs';
import {
  publish as busPublish,
  _reset as busReset,
} from '../../../../src-tauri/sidecar/events/bus.mjs';
import { _resetPiHostLifecycleForTests } from '../../../../src-tauri/sidecar/engine/pi-host-services.mjs';
import * as fingerprintModule from '../../../../src-tauri/sidecar/engine/pi-session-fingerprint.mjs';
import { PI_SECURITY_PROFILE_REVISION } from '../../../../src-tauri/sidecar/engine/pi-access-profile.mjs';
import {
  resolveTurnMediaCredsPath,
  _resetTurnMediaCredsGettersForTests,
} from '../../../../src-tauri/sidecar/query/live-turn-media-creds.mjs';
import {
  _configure as configureContext,
  _reset as resetContext,
  flushAll,
  recordPiCompletedTurn,
} from '../../../../src-tauri/sidecar/query/conversation-context.mjs';

const EXPECTED_RUNTIME_SESSION_ID = '019f9000-1111-7222-8333-444455556666';

function trustedPolicyContext(overrides: Record<string, unknown> = {}) {
  return {
    __trusted: true,
    policyIdentity: RUN_POLICY_ID,
    processGeneration: 1,
    accessMode: 'sandboxed',
    workspaceRoot: '/work',
    containmentRoot: '/work',
    projectPath: '/work',
    executionCwd: '/work',
    ruleRevision: 1,
    ruleGeneration: 'rules-1',
    securityRevision: PI_SECURITY_PROFILE_REVISION,
    activeRules: [],
    userAvailable: true,
    ...overrides,
  };
}

function makeCtx(overrides: Record<string, unknown> = {}) {
  const runPolicyContext = trustedPolicyContext();
  return {
    id: 'req_1',
    command: { prompt: 'hi' },
    options: { conversationId: 'conv_host' },
    route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
    startTime: 0,
    effectiveCwd: '/work',
    runPolicyContext,
    orionDir: '/orion',
    orionHome: '/vault',
    cliConfigPath: '/tmp/cli.json',
    mcpConfig: null,
    subagentWriter: null,
    webServersEnabled: [],
    activeMemoryBridges: new Map(),
    langfuseEnabled: false,
    startObs: vi.fn(),
    ...overrides,
  };
}

function makeSessionInput(ctxOverrides: Record<string, unknown> = {}) {
  const ctx = makeCtx(ctxOverrides);
  const perms = { boundCanUseTool: vi.fn(), runPolicyContext: ctx.runPolicyContext };
  const engineDeps = {
    setActiveQuery: vi.fn(),
    deleteActiveQuery: vi.fn(),
    generateTitle: vi.fn(),
    checkBalanceWarning: vi.fn(),
    getTurnCount: vi.fn(() => 1),
    getAndIncrementTurn: vi.fn(() => 1),
    trackModelSwitch: vi.fn(),
  };
  return {
    input: {
      entrypoint: 'chat',
      command: ctx.command,
      route: ctx.route,
      runPolicyContext: ctx.runPolicyContext,
      cwd: ctx.effectiveCwd,
      sessionType: ctx.options.sessionType,
      userAvailable: true,
      conversationHistory: null,
      toolProfile: 'standard',
      packageProfile: 'standard',
      hookProfile: 'standard',
      abortSignal: undefined,
      deps: { ctx, perms, engine: engineDeps, piEmit: vi.fn() },
    },
    ctx,
    perms,
    engineDeps,
  };
}

function sessionDir(root: string, conversationId: string) {
  return join(root, 'pi-sessions', conversationId);
}

function consumeDir(root: string, conversationId: string) {
  return join(root, 'pi-project-switch-consume', conversationId);
}

function sessionBytes(id: string, cwd = '/tmp/orion-project') {
  return Buffer.from(
    `${JSON.stringify({
      type: 'session',
      version: 3,
      id,
      timestamp: '2026-07-22T00:00:00.000Z',
      cwd,
    })}\n${JSON.stringify({
      type: 'message',
      id: 'a1b2c3d4',
      parentId: null,
      timestamp: '2026-07-22T00:00:01.000Z',
      message: { role: 'user', content: 'hello', timestamp: 1 },
    })}\n`,
  );
}

function writeSession(
  root: string,
  conversationId: string,
  id = EXPECTED_RUNTIME_SESSION_ID,
  cwd = '/tmp/orion-project',
) {
  const dir = sessionDir(root, conversationId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `2026-07-22T00-00-00-000Z_${id}.jsonl`);
  writeFileSync(path, sessionBytes(id, cwd), { mode: 0o600 });
  const seconds = 1_750_000_000_000 / 1000;
  utimesSync(path, seconds, seconds);
  return path;
}

async function writeCanonicalContext(
  root: string,
  conversationId: string,
  runtimeSessionId = EXPECTED_RUNTIME_SESSION_ID,
) {
  const contextDir = join(root, 'context');
  mkdirSync(contextDir, { recursive: true });
  configureContext({ contextDir, debounceMs: 60_000 });
  recordPiCompletedTurn({
    conversationId,
    requestId: 'request_1',
    runtimeSessionId,
    userContent: 'hello',
    assistantContent: 'hi',
  });
  await flushAll();
}

function readConsumeEntries(root: string, conversationId: string) {
  const dir = consumeDir(root, conversationId);
  if (!existsSync(dir)) return [];
  const pattern = /^([a-f0-9]{64})\.([1-9]\d*)\.(attempt|claim|consumed|released)\.json$/;
  return readdirSync(dir)
    .sort()
    .map((name) => {
      const match = pattern.exec(name);
      if (!match) return null;
      return {
        operationKey: match[1],
        ordinal: Number(match[2]),
        kind: match[3] as 'attempt' | 'claim' | 'consumed' | 'released',
        path: join(dir, name),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
}

function consumeFamilyKinds(root: string, conversationId: string, ordinal: number) {
  return readConsumeEntries(root, conversationId)
    .filter((entry) => entry.ordinal === ordinal)
    .map((entry) => entry.kind)
    .sort();
}

async function loadActualProjectSwitchState() {
  return vi.importActual<typeof import('../../../../src-tauri/sidecar/engine/pi-project-switch-state.mjs')>(
    '../../../../src-tauri/sidecar/engine/pi-project-switch-state.mjs',
  );
}

async function loadActualPiQueryLifecycle() {
  return vi.importActual<typeof import('../../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs')>(
    '../../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs',
  );
}

const TOUCHED_ENV = [
  'ORION_APP_DATA_DIR',
  'ORION_DEVICE_ID',
  'ORION_PROCESS_GENERATION',
  'DEVICE_ID',
  'ORION_PI_BYOK',
  'ORION_PI_PROXY_PROVIDERS',
  'ORION_PROXY_URL',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  getSessionMock.mockReturnValue(null);
  getOrWaitForSessionMock.mockResolvedValue(null);
  consumePreparedReceiptMock.mockResolvedValue({ status: 'none' });
  loadContinuityMock.mockResolvedValue(null);
  formatContinuityPromptMock.mockReturnValue('STRUCTURED_CONTINUITY');
  isEmptyContinuityMock.mockReturnValue(false);
  for (const key of TOUCHED_ENV) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  _resetPiHostFingerprintCaches();
  _resetTurnMediaCredsGettersForTests();
  resetContext();
  existsSyncMock.mockImplementation((...args: Parameters<typeof actualExistsSync>) =>
    actualExistsSync(...args),
  );
  readFileSyncMock.mockImplementation((...args: Parameters<typeof actualReadFileSync>) =>
    actualReadFileSync(...args),
  );
});

afterEach(() => {
  for (const key of TOUCHED_ENV) {
    if (savedEnv[key] !== undefined) process.env[key] = savedEnv[key];
    else delete process.env[key];
  }
  resetContext();
  _resetTurnMediaCredsGettersForTests();
});

describe('runPiSession — authority-first rejection', () => {
  it('rejects a missing runPolicyContext BEFORE any model or tool creation', async () => {
    const { input } = makeSessionInput();
    input.runPolicyContext = null as never;
    input.deps.ctx.runPolicyContext = null;
    await expect(runPiSession(input)).rejects.toThrow(/RunPolicyContext/);
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
    expect(getSessionMock).not.toHaveBeenCalled();
  });

  it('rejects an untrusted (unbranded lookalike) context before tool creation', async () => {
    const { input } = makeSessionInput();
    const fake = { ...trustedPolicyContext(), __trusted: false };
    input.runPolicyContext = fake as never;
    input.deps.ctx.runPolicyContext = fake;
    input.deps.perms.runPolicyContext = fake;
    await expect(runPiSession(input)).rejects.toThrow(/untrusted/);
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['non-string', 42],
  ])('rejects an explicit %s entrypoint violation before model or tool creation', async (_label, entrypoint) => {
    const { input } = makeSessionInput();
    if (entrypoint === undefined) {
      delete (input as { entrypoint?: unknown }).entrypoint;
    } else {
      (input as { entrypoint?: unknown }).entrypoint = entrypoint;
    }

    await expect(runPiSession(input)).rejects.toThrow(/entrypoint provenance/i);
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });
});

describe('runPiSession — fresh construction (behavior-preserving delegation)', () => {
  it('builds the session once through the existing orchestration and dispatches the turn', async () => {
    const { input } = makeSessionInput();
    const result = await runPiSession(input);
    expect(buildPiCustomToolsMock).toHaveBeenCalledTimes(1);
    expect(composePiToolMiddlewareMock).toHaveBeenCalledTimes(1);
    expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ responseText: 'OK' });
  });

  it('runs the M4 package cutover: packageMode residue build + REAL runtime package threaded into dispatch (Spec 6 A5)', async () => {
    const { input } = makeSessionInput();
    await runPiSession(input);
    const buildArgs = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(buildArgs.packageMode).toBe(true);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    // The host PRE-LOADS the @orion/pi-runtime package (hermetic loader +
    // frozen context — loadOrionRuntimePackage is the only reload route)
    // and threads the handle into pi-session.
    expect(buildOrionRuntimeLoaderMock).toHaveBeenCalledTimes(1);
    expect(loadOrionRuntimePackageMock).toHaveBeenCalledTimes(1);
    const loadContext = loadOrionRuntimePackageMock.mock.calls[0]?.[1] as Record<string, any>;
    expect(loadContext.services).toBeTruthy();
    expect(loadContext.hooksConfig).toBeTruthy();
    expect(args.runtimePackage).toBeTruthy();
    expect(args.runtimePackage.loader).toBeTruthy();
    expect(args.runtimePackage.settingsManager).toEqual({ __pkgSettings: true });
    expect(args.runtimePackage.extensionToolDefs).toEqual([packageSinkDef]);
    expect(
      (args.runtimePackage.registrationReceipt as Array<{ adapter: string }>).map(
        (entry) => entry.adapter,
      ),
    ).toEqual(PACKAGE_ADAPTER_IDS);
  });

  it('M16: autopilot entrypoint builds the external MCP manager under sessionType cron; plain cron does not', async () => {
    const mcpConfig = { mcpServers: { fsx: { command: 'npx', args: ['-y', '@mcp/fs'] } } };

    const cron = makeSessionInput({
      options: { conversationId: 'cron_m16', sessionType: 'cron' },
      mcpConfig,
    });
    (cron.input as Record<string, any>).entrypoint = 'cron';
    (cron.input as Record<string, any>).sessionType = 'cron';
    await runPiSession(cron.input);
    let args = runPiAgentQueryMock.mock.calls.at(-1)?.[0] as Record<string, any>;
    // Plain cron: no manager — the G9 gate stands (no external surface).
    expect(args.toolMiddleware).toBeDefined();

    const autopilot = makeSessionInput({
      options: { conversationId: 'autopilot_m16', sessionType: 'cron' },
      mcpConfig,
    });
    (autopilot.input as Record<string, any>).entrypoint = 'autopilot';
    (autopilot.input as Record<string, any>).sessionType = 'cron';
    await runPiSession(autopilot.input);
    // Autopilot: the entrypoint-aware gate constructs the manager and the
    // buildPiCustomTools call receives it (external tools reachable).
    const autopilotBuild = buildPiCustomToolsMock.mock.calls.at(-1)?.[0] as Record<string, any>;
    expect(autopilotBuild.mcpManager).toBeTruthy();
    const cronBuild = buildPiCustomToolsMock.mock.calls.at(-2)?.[0] as Record<string, any>;
    expect(cronBuild.mcpManager ?? null).toBeNull();
  });

  it("packageProfile 'none' skips the package load entirely (M3 gating)", async () => {
    const { input } = makeSessionInput();
    (input as Record<string, any>).packageProfile = 'none';
    await runPiSession(input);
    const buildArgs = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(buildArgs.packageMode).toBe(false);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.runtimePackage ?? null).toBeNull();
  });

  it('threads a pending project-switch adoption into the fresh lifecycle', async () => {
    process.env.ORION_APP_DATA_DIR = '/tmp/orion-app-data';
    process.env.ORION_PROCESS_GENERATION = '7';
    const preflight = vi.fn(() => true);
    const promptResolved = vi.fn(() => true);
    const releaseBeforeAcceptance = vi.fn(() => false);
    const canonicalTransition = {
      schema: 'orion.pi-project-switch.canonical-transition-input',
      version: 1,
      operationKey: 'b'.repeat(64),
      expectedRuntimeSessionId: '019f8b3a-0000-7222-8333-444455556666',
      adoptedRuntimeSessionId: '019f8b3a-1111-7222-8333-444455556666',
      turnCount: 2,
      turnsSha256: 'a'.repeat(64),
      seedPayloadSha256: 'c'.repeat(64),
    };
    consumePreparedReceiptMock.mockResolvedValueOnce({
      status: 'seed',
      adoptedRuntimeSessionId: '019f8b3a-1111-7222-8333-444455556666',
      seedPayload: 'seed payload',
      preflightResult: preflight,
      promptResolved,
      releaseBeforeAcceptance,
      canonicalTransition,
    });

    const { input } = makeSessionInput();
    await runPiSession(input);

    expect(consumePreparedReceiptMock).toHaveBeenCalledWith({
      conversationId: 'conv_host',
      incomingRuntimeSessionId: null,
      effectiveCwd: '/work',
    });
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.runtimeSessionIdOverride).toBe('019f8b3a-1111-7222-8333-444455556666');
    expect(args.projectSwitchPreflightResult).toBe(preflight);
    expect(args.projectSwitchPromptResolved).toBe(promptResolved);
    expect(args.projectSwitchReleaseBeforeAcceptance).toBe(releaseBeforeAcceptance);
    expect(args.projectSwitchCanonicalTransition).toEqual(canonicalTransition);
    expect(buildOrionSystemPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ crossEngineContext: 'seed payload' }),
    );
  });

  it('propagates ordinary fresh construction failures unchanged when no project-switch receipt exists', async () => {
    process.env.ORION_APP_DATA_DIR = '/tmp/orion-app-data';
    process.env.ORION_PROCESS_GENERATION = '7';
    consumePreparedReceiptMock.mockResolvedValueOnce({ status: 'none' });
    buildPiCustomToolsMock.mockRejectedValueOnce(
      new Error('forced build failure without receipt'),
    );

    const { input } = makeSessionInput();
    await expect(runPiSession(input)).rejects.toThrow(
      'forced build failure without receipt',
    );
    expect(consumePreparedReceiptMock).toHaveBeenCalledWith({
      conversationId: 'conv_host',
      incomingRuntimeSessionId: null,
      effectiveCwd: '/work',
    });
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('releases a claimed project-switch receipt when fresh construction fails before lifecycle dispatch, then reseeds on null retry', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-pi-session-host-'));
    const conversationId = 'conv_host_project_switch_release';
    const effectiveCwd = '/tmp/orion-project';
    process.env.ORION_APP_DATA_DIR = root;
    process.env.ORION_PROCESS_GENERATION = '7';

    try {
      await writeCanonicalContext(root, conversationId);
      writeSession(root, conversationId, EXPECTED_RUNTIME_SESSION_ID, effectiveCwd);

      const actualProjectSwitchState = await loadActualProjectSwitchState();
      await actualProjectSwitchState.archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_RUNTIME_SESSION_ID,
      });
      consumePreparedReceiptMock.mockImplementation((input) =>
        actualProjectSwitchState.consumePiProjectSwitchPreparedReceipt(input as never),
      );
      buildPiCustomToolsMock.mockRejectedValueOnce(
        new Error('forced build failure after claim'),
      );

      const runPolicyContext = trustedPolicyContext({
        workspaceRoot: effectiveCwd,
        containmentRoot: effectiveCwd,
        projectPath: effectiveCwd,
        executionCwd: effectiveCwd,
      });
      const firstRun = makeSessionInput({
        options: { conversationId },
        effectiveCwd,
        runPolicyContext,
      });
      firstRun.input.runPolicyContext = runPolicyContext;
      firstRun.input.deps.ctx.runPolicyContext = runPolicyContext;
      firstRun.input.deps.perms.runPolicyContext = runPolicyContext;

      await expect(runPiSession(firstRun.input)).rejects.toThrow(
        'forced build failure after claim',
      );
      expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
        'attempt',
        'claim',
        'released',
      ]);
      const sessionNamesAfterFailure = existsSync(sessionDir(root, conversationId))
        ? readdirSync(sessionDir(root, conversationId)).sort()
        : [];
      expect(sessionNamesAfterFailure).toEqual([]);

      runPiAgentQueryMock.mockClear();
      const retryRun = makeSessionInput({
        options: { conversationId },
        effectiveCwd,
        runPolicyContext,
      });
      retryRun.input.runPolicyContext = runPolicyContext;
      retryRun.input.deps.ctx.runPolicyContext = runPolicyContext;
      retryRun.input.deps.perms.runPolicyContext = runPolicyContext;

      await expect(runPiSession(retryRun.input)).resolves.toEqual({
        responseText: 'OK',
      });
      expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
        'attempt',
        'claim',
        'released',
      ]);
      expect(consumeFamilyKinds(root, conversationId, 2)).toEqual([
        'attempt',
        'claim',
      ]);
      const ordinals = [...new Set(readConsumeEntries(root, conversationId).map((entry) => entry.ordinal))];
      expect(ordinals).toEqual([1, 2]);
      expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
      const retryArgs = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
      expect(retryArgs.runtimeSessionIdOverride).toMatch(
        /^[0-9a-f-]{36}$/,
      );
      expect(retryArgs.runtimeSessionIdOverride).not.toBe(
        EXPECTED_RUNTIME_SESSION_ID,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps consumed project-switch evidence intact when a post-acceptance lifecycle failure bubbles to the host catch, and resumes only through the adopted runtime id', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-pi-session-host-'));
    const conversationId = 'conv_host_project_switch_consumed';
    const effectiveCwd = '/tmp/orion-project';
    process.env.ORION_APP_DATA_DIR = root;
    process.env.ORION_PROCESS_GENERATION = '7';

    let acceptedPreflightCalls = 0;
    let adoptedRuntimeSessionId: string | null = null;

    try {
      await writeCanonicalContext(root, conversationId);
      writeSession(root, conversationId, EXPECTED_RUNTIME_SESSION_ID, effectiveCwd);

      const actualProjectSwitchState = await loadActualProjectSwitchState();
      const actualPiQueryLifecycle = await loadActualPiQueryLifecycle();
      await actualProjectSwitchState.archivePiProjectSwitchPersistence({
        conversationId,
        expectedRuntimeSessionId: EXPECTED_RUNTIME_SESSION_ID,
      });
      consumePreparedReceiptMock.mockImplementation((input) =>
        actualProjectSwitchState.consumePiProjectSwitchPreparedReceipt(input as never),
      );
      piAgentQueryMock.mockImplementationOnce(async (input: any) => {
        expect(input.projectSwitchPreflightResult?.(true)).toBe(true);
        expect(input.projectSwitchPromptResolved?.()).toBe(true);
        acceptedPreflightCalls += 1;
        throw new Error('provider rejected after acceptance');
      });
      runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
        const args = raw as Record<string, any>;
        adoptedRuntimeSessionId = args.runtimeSessionIdOverride ?? null;
        const result = await actualPiQueryLifecycle.runPiAgentQuery(args as never);
        if (result === null) {
          throw new Error('post-acceptance lifecycle failed');
        }
        return result;
      });

      const runPolicyContext = trustedPolicyContext({
        workspaceRoot: effectiveCwd,
        containmentRoot: effectiveCwd,
        projectPath: effectiveCwd,
        executionCwd: effectiveCwd,
      });
      const firstRun = makeSessionInput({
        options: { conversationId },
        effectiveCwd,
        runPolicyContext,
      });
      firstRun.input.runPolicyContext = runPolicyContext;
      firstRun.input.deps.ctx.runPolicyContext = runPolicyContext;
      firstRun.input.deps.perms.runPolicyContext = runPolicyContext;

      await expect(runPiSession(firstRun.input)).rejects.toThrow(
        'post-acceptance lifecycle failed',
      );
      expect(acceptedPreflightCalls).toBe(1);
      expect(adoptedRuntimeSessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
        'attempt',
        'claim',
        'consumed',
      ]);
      expect(readConsumeEntries(root, conversationId).some((entry) => entry.kind === 'released')).toBe(false);
      const sessionNamesAfterAcceptedFailure = existsSync(sessionDir(root, conversationId))
        ? readdirSync(sessionDir(root, conversationId)).sort()
        : [];
      expect(sessionNamesAfterAcceptedFailure).toHaveLength(1);
      expect(sessionNamesAfterAcceptedFailure[0]).toContain(adoptedRuntimeSessionId!);

      runPiAgentQueryMock.mockClear();
      const nullRetry = makeSessionInput({
        options: { conversationId },
        effectiveCwd,
        runPolicyContext,
      });
      nullRetry.input.runPolicyContext = runPolicyContext;
      nullRetry.input.deps.ctx.runPolicyContext = runPolicyContext;
      nullRetry.input.deps.perms.runPolicyContext = runPolicyContext;

      await expect(runPiSession(nullRetry.input)).resolves.toEqual({
        responseText: 'OK',
      });
      expect(acceptedPreflightCalls).toBe(1);
      expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
      const nullRetryArgs = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
      expect(nullRetryArgs.runtimeSessionIdOverride).toBe(adoptedRuntimeSessionId);
      expect(nullRetryArgs.projectSwitchPreflightResult ?? null).toBeNull();
      expect(typeof nullRetryArgs.projectSwitchPromptResolved).toBe('function');
      expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
        'attempt',
        'claim',
        'consumed',
      ]);

      piAgentQueryMock.mockImplementationOnce(async () => ({
        text: 'resume ok',
        thinking: '',
        cancelled: false,
        usage: { inputTokens: 1, outputTokens: 1 },
        cost: { totalUsd: 0 },
        piStopReason: 'stop',
        runtimeSessionId: adoptedRuntimeSessionId,
        errorMessage: null,
        errorCode: null,
      }));
      runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
        const args = raw as Record<string, any>;
        expect(args.runtimeSessionIdOverride).toBe(adoptedRuntimeSessionId);
        expect(args.projectSwitchPreflightResult ?? null).toBeNull();
        expect(typeof args.projectSwitchPromptResolved).toBe('function');
        return await actualPiQueryLifecycle.runPiAgentQuery(args as never);
      });
      const resumeRun = makeSessionInput({
        options: {
          conversationId,
          runtimeSessionId: adoptedRuntimeSessionId,
        },
        effectiveCwd,
        runPolicyContext,
      });
      resumeRun.input.runPolicyContext = runPolicyContext;
      resumeRun.input.deps.ctx.runPolicyContext = runPolicyContext;
      resumeRun.input.deps.perms.runPolicyContext = runPolicyContext;
      resumeRun.input.deps.engine.generateTitle = vi.fn(async () => undefined);

      await expect(runPiSession(resumeRun.input)).resolves.toMatchObject({
        responseText: 'resume ok',
      });
      expect(acceptedPreflightCalls).toBe(1);
      expect([...new Set(readConsumeEntries(root, conversationId).map((entry) => entry.ordinal))]).toEqual([1]);
      expect(consumeFamilyKinds(root, conversationId, 1)).toEqual([
        'attempt',
        'claim',
        'consumed',
      ]);
      const sessionNamesAfterResume = existsSync(sessionDir(root, conversationId))
        ? readdirSync(sessionDir(root, conversationId)).sort()
        : [];
      expect(sessionNamesAfterResume).toEqual(sessionNamesAfterAcceptedFailure);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the verified receipt seed ahead of structured continuity on the first adopted turn', async () => {
    process.env.ORION_APP_DATA_DIR = '/tmp/orion-app-data';
    process.env.ORION_PROCESS_GENERATION = '7';
    consumePreparedReceiptMock.mockResolvedValueOnce({
      status: 'seed',
      adoptedRuntimeSessionId: '019f8b3a-1111-7222-8333-444455556666',
      seedPayload: 'seed payload',
      preflightResult: vi.fn(() => true),
    });
    loadContinuityMock.mockResolvedValueOnce({ summary: 'structured' });
    formatContinuityPromptMock.mockReturnValueOnce('STRUCTURED_CONTINUITY');

    const { input } = makeSessionInput();
    input.deps.getContinuityRoot = () => '/tmp/continuity';
    await runPiSession(input);

    expect(loadContinuityMock).not.toHaveBeenCalled();
    expect(buildOrionSystemPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ crossEngineContext: 'seed payload' }),
    );
  });

  it('fresh path exposes the live creds getter during execution and clears it on settle', async () => {
    const { input } = makeSessionInput({ mediaCredsPath: '/tmp/fresh-media.json' });
    runPiAgentQueryMock.mockImplementationOnce(async () => {
      expect(resolveTurnMediaCredsPath('conv_host')).toBe('/tmp/fresh-media.json');
      return { responseText: 'OK' };
    });

    await runPiSession(input);

    expect(resolveTurnMediaCredsPath('conv_host')).toBeNull();
  });

  it('direct background callers clear the live creds getter on settle', async () => {
    const { input } = makeSessionInput({
      mediaCredsPath: '/tmp/autopilot-media.json',
      options: { conversationId: 'autopilot_media', sessionType: 'cron' },
    });
    (input as Record<string, any>).entrypoint = 'autopilot';
    (input as Record<string, any>).sessionType = 'cron';
    runPiAgentQueryMock.mockImplementationOnce(async () => {
      expect(resolveTurnMediaCredsPath('autopilot_media')).toBe('/tmp/autopilot-media.json');
      return { responseText: 'OK' };
    });

    await runPiSession(input);

    expect(resolveTurnMediaCredsPath('autopilot_media')).toBeNull();
  });
});

describe('runPiSession — cached path live creds cleanup', () => {
  it('cached path exposes the current getter during execution and clears it on settle', async () => {
    const fakeSession = { dispose: vi.fn() };
    runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
      const args = raw as Record<string, any>;
      args.cacheHooks?.noteFreshSession(fakeSession, {
        provider: args.route.provider,
        modelId: args.route.modelId,
        wants1M: args.route.wants1M ?? false,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        conversationId: args.conversationId,
        agentSlug: args.options.agentSlug ?? null,
        accessMode: args.accessMode,
        securityProfileRevision: args.securityProfileRevision,
        securityFingerprint: args.securityFingerprint,
        runPolicyIdentity: args.runPolicyContext.policyIdentity,
        turnBinding: args.turnBinding,
      });
      return { responseText: 'FIRST' };
    });
    await runPiSession(makeSessionInput().input);
    const [conversationId, session, metadata] = cacheSessionMock.mock.calls.at(-1) as [
      string,
      object,
      Record<string, any>,
    ];
    getSessionMock.mockImplementation((lookupId: string) =>
      lookupId === conversationId ? { session, metadata, manager: null } : null,
    );

    const { input } = makeSessionInput({ mediaCredsPath: '/tmp/cached-media.json' });
    runPiAgentQueryMock.mockImplementationOnce(async () => {
      expect(resolveTurnMediaCredsPath('conv_host')).toBe('/tmp/cached-media.json');
      return { responseText: 'CACHED' };
    });

    await runPiSession(input);

    expect(resolveTurnMediaCredsPath('conv_host')).toBeNull();
  });
});

// ─── Spec 6 (B1): first-class inputs live + cross-entrypoint lock ───
describe('runPiSession — first-class inputs (M2) + host lock (M23)', () => {
  it('abortSignal closes the active query handle and the listener is removed on settle', async () => {
    const { input, engineDeps } = makeSessionInput();
    const controller = new AbortController();
    (input as Record<string, any>).abortSignal = controller.signal;
    const close = vi.fn();
    runPiAgentQueryMock.mockImplementationOnce(async (args: any) => {
      // The lifecycle registers its cancel handle through the (wrapped)
      // setActiveQuery dep — the host's abort listener must reach it.
      args.setActiveQuery('req_1', { close });
      controller.abort();
      return { responseText: 'aborted-ok' };
    });
    await runPiSession(input);
    expect(close).toHaveBeenCalledTimes(1);
    // The original engine dep still observed the registration (pass-through).
    expect(engineDeps.setActiveQuery).toHaveBeenCalledWith('req_1', { close });
    // Settled: a later abort must not fire the (removed) listener again.
    expect(() => controller.abort()).not.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('abort DURING the construction window: the handle closes as soon as it registers (BR-2a)', async () => {
    const { input } = makeSessionInput();
    const controller = new AbortController();
    (input as Record<string, any>).abortSignal = controller.signal;
    const close = vi.fn();
    runPiAgentQueryMock.mockImplementationOnce(async (args: any) => {
      // Abort fires BEFORE the lifecycle registers its handle (the host's
      // once-listener has already fired with a null handle). Origin/main's
      // call sites guarded exactly this inside setActiveQuery.
      controller.abort();
      args.setActiveQuery('req_1', { close });
      return { responseText: 'late-registration' };
    });
    await runPiSession(input);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('pre-aborted signal: typed cancelled result, ZERO construction, ZERO lifecycle dispatch (BR-2b)', async () => {
    const { input } = makeSessionInput();
    const controller = new AbortController();
    controller.abort();
    (input as Record<string, any>).abortSignal = controller.signal;

    const result = await runPiSession(input);

    expect(result).toMatchObject({ cancelled: true });
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();
  });

  it('userAvailable input is the AUTHORITATIVE source of noUserAvailable (M2c)', async () => {
    const { input } = makeSessionInput();
    (input as Record<string, any>).userAvailable = false;
    await runPiSession(input);
    const buildArgs = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(buildArgs.noUserAvailable).toBe(true);
  });

  it('userAvailable undefined falls back to the legacy derivation (sessionType cron ⇒ noUser) — equality assert', async () => {
    const { input } = makeSessionInput({
      options: { conversationId: 'cron_legacy', sessionType: 'cron' },
    });
    (input as Record<string, any>).entrypoint = 'cron';
    (input as Record<string, any>).userAvailable = undefined;
    (input as Record<string, any>).sessionType = 'cron';
    await runPiSession(input);
    const buildArgs = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, any>;
    const legacyDerivation =
      buildArgs.sessionType === 'cron' || process.env.ORION_BOT_SESSION === '1';
    expect(buildArgs.noUserAvailable).toBe(legacyDerivation);
    expect(buildArgs.noUserAvailable).toBe(true);
  });

  it('background entrypoints REQUIRE namespaced conversation ids; chat ids must not collide (M23 invariant)', async () => {
    const bad = makeSessionInput({ options: { conversationId: 'plain_conv' } });
    (bad.input as Record<string, any>).entrypoint = 'cron';
    await expect(runPiSession(bad.input)).rejects.toThrow(/conversation id/i);

    const collide = makeSessionInput({ options: { conversationId: 'cron_42' } });
    (collide.input as Record<string, any>).entrypoint = 'chat';
    await expect(runPiSession(collide.input)).rejects.toThrow(/conversation id/i);
  });

  it('serializes same-conversation turns across entrypoints via the pi-namespaced lock (M23)', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    runPiAgentQueryMock.mockImplementationOnce(async () => {
      order.push('first:start');
      await firstGate;
      order.push('first:end');
      return { responseText: 'one' };
    });
    runPiAgentQueryMock.mockImplementationOnce(async () => {
      order.push('second:start');
      return { responseText: 'two' };
    });
    const a = makeSessionInput();
    const b = makeSessionInput();
    const p1 = runPiSession(a.input);
    // Give the first turn time to take the lock + dispatch.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const p2 = runPiSession(b.input);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(['first:start']);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(order).toEqual(['first:start', 'first:end', 'second:start']);
  });
});

describe('runPiCompletion — utility completion wrapper (M20)', () => {
  it('derives command complete / utility session / no tools / no lifecycle / never cached', async () => {
    const runPolicyContext = trustedPolicyContext();
    const result = await runPiCompletion({
      prompt: 'score this',
      route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
      runPolicyContext,
      cwd: '/work',
      deps: { requestId: 'util_1', emit: vi.fn() },
    });
    // Direct piAgentQuery — never the pi-query-lifecycle wrapper (no task
    // runs, no terminal lifecycle events, evaluator-hook-recursion safe).
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
    expect(piAgentQueryMock).toHaveBeenCalledTimes(1);
    const args = piAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args.conversationId).toBeUndefined();
    expect(args.customTools).toEqual([]);
    expect(args.toolMiddleware).toEqual([]);
    expect(args.sessionType).toBe('utility');
    expect(args.hookProfile).toBe('none');
    expect(args.toolProfile).toBe('none');
    expect(args.cwd).toBe('/work');
    // No package load, no cache writes.
    expect(cacheSessionMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ engine: 'pi-agent' });
  });

  it('rejects missing authority before dispatch', async () => {
    await expect(
      runPiCompletion({
        prompt: 'x',
        route: { engine: 'pi', provider: 'google', modelId: 'g' },
        runPolicyContext: null,
        cwd: '/work',
        deps: {},
      }),
    ).rejects.toThrow(/RunPolicyContext/);
    expect(piAgentQueryMock).not.toHaveBeenCalled();
  });
});

describe('runPiSession — uncached-session settle releases lifecycle handlers (SPEC6-V2, M11b settle leg)', () => {
  // Faithful lifecycle-ipc registration: the package load registers ONE
  // onTerminal handler through the host-built services surface.
  function packageLoadWithTerminalProbe(seen: string[]) {
    return async (
      _loader: unknown,
      context: {
        services: { lifecycle: { onTerminal: (h: (run: { runId: string }) => void) => void } };
        registrationReceipt: Array<Record<string, unknown>>;
        registeredToolDefs: Array<Record<string, unknown>>;
      },
    ) => {
      context.services.lifecycle.onTerminal((run) => seen.push(run.runId));
      for (const adapter of PACKAGE_ADAPTER_IDS) {
        context.registrationReceipt.push({
          adapter,
          sourcePackage: '@orion/pi-runtime',
          capabilities: [],
        });
      }
      context.registeredToolDefs.push(packageSinkDef);
    };
  }

  beforeEach(() => {
    busReset();
    _resetPiHostLifecycleForTests();
  });

  it('autopilot-shaped fresh run (never cached): the handler set is EMPTY after settle — later terminal events never reach it', async () => {
    const seen: string[] = [];
    loadOrionRuntimePackageMock.mockImplementationOnce(packageLoadWithTerminalProbe(seen));
    const { input } = makeSessionInput({
      options: { conversationId: 'autopilot_settle_1', sessionType: 'cron' },
    });
    (input as Record<string, unknown>).entrypoint = 'autopilot';
    (input as Record<string, unknown>).userAvailable = false;

    await runPiSession(input);

    // A leaked handler would still execute on every later terminal event
    // (autopilot ids are unique per dispatch — the leak is permanent).
    busPublish('taskRunStatusChanged', {
      runId: 'r-after-settle',
      status: 'completed',
      previousStatus: 'running',
    });
    expect(seen).toEqual([]);
  });

  it('cached chat session: handlers SURVIVE settle and release on eviction (existing M11 rows stay green)', async () => {
    const seen: string[] = [];
    loadOrionRuntimePackageMock.mockImplementationOnce(packageLoadWithTerminalProbe(seen));
    // Stateful cache mocks: the fresh turn stores the offered session, so
    // the settle check sees a LIVE cached entry for this conversation.
    const stored = new Map<string, unknown>();
    cacheSessionMock.mockImplementation((id: string, session: unknown, metadata: unknown) => {
      stored.set(id, { session, metadata });
    });
    removeSessionMock.mockImplementation((id: string) => {
      stored.delete(id);
    });
    getSessionMock.mockImplementation((id: string) => stored.get(id) ?? null);
    runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
      const args = raw as {
        cacheHooks?: { noteFreshSession?: (s: object, m: object) => void };
      };
      args.cacheHooks?.noteFreshSession?.({ dispose: vi.fn() }, {});
      return { responseText: 'OK' };
    });
    const { input } = makeSessionInput({ options: { conversationId: 'conv_settle_chat' } });

    await runPiSession(input);

    // Cached session: handlers must survive the turn...
    busPublish('taskRunStatusChanged', {
      runId: 'r-live',
      status: 'completed',
      previousStatus: 'running',
    });
    expect(seen).toEqual(['r-live']);

    // ...and release exactly on eviction.
    evictPiSession('conv_settle_chat', 'test-evict');
    busPublish('taskRunStatusChanged', {
      runId: 'r-post-evict',
      status: 'failed',
      previousStatus: 'running',
    });
    expect(seen).toEqual(['r-live']);
  });
});

describe('cache ownership (M14/M15) — host is the sole cache caller', () => {
  it('setCachedSession disposes any existing entry BEFORE caching (overwrite leak fix)', () => {
    const session = { dispose: vi.fn() };
    setCachedSession('conv_ow', session, { provider: 'google', modelId: 'g' });
    expect(removeSessionMock).toHaveBeenCalledWith('conv_ow', 'replaced');
    expect(cacheSessionMock).toHaveBeenCalledWith(
      'conv_ow',
      session,
      expect.objectContaining({ provider: 'google' }),
    );
    // Dispose-of-old runs BEFORE the new entry is written.
    const removeOrder = removeSessionMock.mock.invocationCallOrder[0];
    const cacheOrder = cacheSessionMock.mock.invocationCallOrder[0];
    expect(removeOrder).toBeLessThan(cacheOrder);
  });

  it('evictPiSession delegates to the cache with the reason', () => {
    evictPiSession('conv_e', 'conversation_deleted');
    expect(removeSessionMock).toHaveBeenCalledWith('conv_e', 'conversation_deleted');
  });

  it('awaits archive disposal and reports a typed failure without changing ordinary eviction', async () => {
    disposeCachedSessionForArchiveMock.mockRejectedValueOnce(new Error('dispose failed'));

    await expect(
      evictPiSessionForProjectSwitchArchive('conv_archive', 'project_switch_archive'),
    ).rejects.toMatchObject({
      name: 'PiArchiveEvictionError',
      code: 'PI_ARCHIVE_EVICTION_FAILED',
      message: PI_ARCHIVE_EVICTION_ERROR_MESSAGE,
    });
    expect(PiArchiveEvictionError).toBeTypeOf('function');
    expect(disposeCachedSessionForArchiveMock).toHaveBeenCalledWith('conv_archive');
    expect(removeSessionMock).not.toHaveBeenCalledWith(
      'conv_archive',
      'project_switch_archive',
    );

    await expect(
      evictPiSessionForProjectSwitchArchive('conv_archive', 'project_switch_archive'),
    ).resolves.toBeUndefined();
  });

  it('removeAllPiSessions delegates to the cache removeAll', () => {
    removeAllPiSessions('shutdown');
    expect(removeAllMock).toHaveBeenCalledTimes(1);
  });

  it('fresh path threads host cacheHooks into runPiAgentQuery (pi-session no longer self-caches)', async () => {
    const { input } = makeSessionInput();
    await runPiSession(input);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.cacheHooks).toBeTruthy();
    expect(typeof args.cacheHooks.noteFreshSession).toBe('function');
    expect(typeof args.cacheHooks.touchReuse).toBe('function');
    expect(typeof args.cacheHooks.evictOnError).toBe('function');
    // noteFreshSession routes through the overwrite-disposing wrapper and
    // reports cacheable=true for the interactive chat entrypoint.
    const session = { dispose: vi.fn() };
    const cached = args.cacheHooks.noteFreshSession(session, {
      provider: 'google',
      modelId: 'gemini-2.5-flash',
      conversationId: 'conv_host',
    });
    expect(cached).toBe(true);
    expect(cacheSessionMock).toHaveBeenCalledWith(
      'conv_host',
      session,
      expect.objectContaining({ provider: 'google' }),
    );
    // evictOnError delegates to the cache.
    args.cacheHooks.evictOnError('error');
    expect(removeSessionMock).toHaveBeenCalledWith('conv_host', 'error');
    // touchReuse delegates to updateLastUsed.
    args.cacheHooks.touchReuse();
    expect(updateLastUsedMock).toHaveBeenCalledWith('conv_host');
  });

  it('cron sessions get NO cacheHooks (cache pollution fix — M15b)', async () => {
    const { input } = makeSessionInput({
      options: { conversationId: 'cron_job1', sessionType: 'cron' },
    });
    input.sessionType = 'cron';
    // Spec 6 (M23) re-anchor: background-namespaced ids now REQUIRE the
    // matching background entrypoint (the M15b assertion is unchanged).
    (input as Record<string, any>).entrypoint = 'cron';
    await runPiSession(input);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.cacheHooks ?? null).toBeNull();
  });
});

describe('derivePiTransportDescriptor (M9 — non-secret transport identity)', () => {
  it('detects orion-anthropic Credits vs BYOK from the same env pair the registry uses', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://proxy.example';
    process.env.ANTHROPIC_AUTH_TOKEN = 'device-uuid-1';
    process.env.ORION_DEVICE_ID = 'device-uuid-1';
    expect(derivePiTransportDescriptor('orion-anthropic')).toEqual({
      mode: 'credits',
      accountIdentity: 'device-uuid-1',
    });
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-user-key';
    expect(derivePiTransportDescriptor('orion-anthropic')).toEqual({
      mode: 'byok',
      accountIdentity: null, // key rotation covered by hot-swap eviction — never key-derived
    });
  });

  it('pooled proxied providers carry the device identity; BYOK always wins', () => {
    process.env.ORION_PI_PROXY_PROVIDERS = 'google';
    process.env.ORION_PROXY_URL = 'https://orion-api.example';
    process.env.ORION_DEVICE_ID = 'device-uuid-2';
    expect(derivePiTransportDescriptor('google')).toEqual({
      mode: 'pooled-proxy',
      accountIdentity: 'device-uuid-2',
    });
    process.env.ORION_PI_BYOK = 'google';
    expect(derivePiTransportDescriptor('google')).toEqual({
      mode: 'byok',
      accountIdentity: null,
    });
  });

  it('explicit anthropic / openai-codex routes are oauth-subscription transport', () => {
    expect(derivePiTransportDescriptor('anthropic').mode).toBe('oauth-subscription');
    expect(derivePiTransportDescriptor('openai-codex').mode).toBe('oauth-subscription');
  });
});

describe('capability payload normalization (F4 — raw override must never crash the fingerprint)', () => {
  const messyCapabilities = () => ({
    pi_sandbox: {
      enabled: true,
      // Duplicate set entries + undefined fields — a future producer bug
      // must NOT hard-fail every Pi query for the user (the canonicalizer
      // itself stays strict; the host normalizes before hashing).
      allowRead: ['/vault/a', '/vault/a', '/vault/b'],
      futureField: undefined,
      nested: { paths: ['/x', '/x'], gone: undefined },
    },
  });

  it('computes deterministic fingerprints from a duplicated/undefined-bearing pi_sandbox override', () => {
    const { input } = makeSessionInput({
      options: { conversationId: 'conv_host', capabilities: messyCapabilities() },
    });
    const a = computePiSessionFingerprints(input.deps.ctx, input.deps.perms);
    const b = computePiSessionFingerprints(input.deps.ctx, input.deps.perms);
    expect(a.execution.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(a.execution.fingerprint).toBe(b.execution.fingerprint);
    // Normalized: deduped + sorted, undefined stripped.
    const sandbox = a.execution.components.capabilityProfile.piSandbox as Record<string, any>;
    expect(sandbox.allowRead).toEqual(['/vault/a', '/vault/b']);
    expect('futureField' in sandbox).toBe(false);
    expect(sandbox.nested.paths).toEqual(['/x']);
  });

  it('runPiSession survives the override end-to-end (fresh dispatch, no PiFingerprintInputError)', async () => {
    const { input } = makeSessionInput({
      options: { conversationId: 'conv_host', capabilities: messyCapabilities() },
    });
    await expect(runPiSession(input)).resolves.toBeDefined();
    expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
  });
});

describe('dual-fingerprint invalidation matrix (Step 4 — mega-plan L851-864)', () => {
  const fakeSession = { dispose: vi.fn() };

  /** First turn: fresh build; runPiAgentQuery simulates pi-session's
   *  noteFreshSession offer (the exact metadata contract pi-session passes). */
  async function firstTurn(
    ctxOverrides: Record<string, unknown> = {},
    tweak?: (input: any) => void,
  ) {
    runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
      const args = raw as Record<string, any>;
      args.cacheHooks?.noteFreshSession(fakeSession, {
        provider: args.route.provider,
        modelId: args.route.modelId,
        wants1M: args.route.wants1M ?? false,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        conversationId: args.conversationId,
        agentSlug: args.options.agentSlug ?? null,
        accessMode: args.accessMode,
        securityProfileRevision: args.securityProfileRevision,
        securityFingerprint: args.securityFingerprint,
        runPolicyIdentity: args.runPolicyContext.policyIdentity,
        turnBinding: args.turnBinding,
      });
      return { responseText: 'FIRST' };
    });
    const { input } = makeSessionInput(ctxOverrides);
    tweak?.(input);
    await runPiSession(input);
    expect(cacheSessionMock).toHaveBeenCalled();
    const [id, session, metadata] = cacheSessionMock.mock.calls.at(-1) as [
      string,
      object,
      Record<string, any>,
    ];
    // Arm the cache mock with the captured entry for the second turn.
    getSessionMock.mockImplementation((lookupId: string) =>
      lookupId === id ? { session, metadata, manager: null } : null,
    );
    return metadata;
  }

  async function secondTurn(
    ctxOverrides: Record<string, unknown> = {},
    tweak?: (input: any) => void,
  ) {
    runPiAgentQueryMock.mockClear();
    removeSessionMock.mockClear();
    const { input } = makeSessionInput(ctxOverrides);
    tweak?.(input);
    await runPiSession(input);
    return runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
  }

  it('CONTROL: no drift reuses the cached session (mega-plan L864)', async () => {
    await firstTurn();
    const args = await secondTurn();
    expect(removeSessionMock).not.toHaveBeenCalled();
    expect(args.existingSession).toBe(fakeSession);
  });

  it('threads ctx.usageReportPrefix:false STRICTLY into runPiAgentQuery on BOTH host sites (re-verify RV-1)', async () => {
    // GATE-1's structural-unbill pin has two outer links (ccw sets false;
    // the lifecycle suppresses on false) — this is the MIDDLE link: the
    // host's `usageReportPrefix: ctx.usageReportPrefix ?? null` threading
    // (fresh runPiEngineFresh site + cached runPiEngineCached site). A
    // future `|| null` (or truthiness spread) would silently degrade ccw to
    // the default interactive 'pi' billing report — `.toBe(false)` is
    // strict so exactly that edit goes red here.
    await firstTurn({ usageReportPrefix: false });
    const freshArgs = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(freshArgs.usageReportPrefix).toBe(false);

    const cachedArgs = await secondTurn({ usageReportPrefix: false });
    expect(cachedArgs.existingSession).toBe(fakeSession);
    expect(cachedArgs.usageReportPrefix).toBe(false);
  });

  it('stores BOTH fingerprints + the secret-free component map in metadata', async () => {
    const metadata = await firstTurn();
    expect(metadata.authorityFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(metadata.executionFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(metadata.fingerprintComponents.authority.policyIdentity).toBe(RUN_POLICY_ID);
    expect(metadata.fingerprintComponents.execution.provider).toBe('google');
    const json = JSON.stringify(metadata.fingerprintComponents);
    expect(json).not.toMatch(/sk-|Bearer /);
  });

  interface MatrixRow {
    name: string;
    reason: RegExp;
    first?: Record<string, unknown>;
    firstTweak?: (input: any) => void;
    second?: Record<string, unknown>;
    secondTweak?: (input: any) => void;
    beforeSecond?: (metadata: Record<string, any>) => void;
  }

  const orionAnthropicEnv = () => {
    process.env.ANTHROPIC_BASE_URL = 'https://proxy.example';
    process.env.ANTHROPIC_AUTH_TOKEN = 'device-uuid-1';
    process.env.ORION_DEVICE_ID = 'device-uuid-1';
  };

  const rows: MatrixRow[] = [
    {
      name: 'Sonnet -> Opus within orion-anthropic (M10)',
      reason: /^execution:(modelId|orionModelId)$/,
      firstTweak: (input) => {
        orionAnthropicEnv();
        input.route = { engine: 'pi', provider: 'orion-anthropic', modelId: 'claude-sonnet-4-5' };
        input.deps.ctx.route = input.route;
      },
      secondTweak: (input) => {
        orionAnthropicEnv();
        input.route = { engine: 'pi', provider: 'orion-anthropic', modelId: 'claude-opus-4-1' };
        input.deps.ctx.route = input.route;
      },
    },
    {
      name: 'generic same-provider model switch (M10 bug fix)',
      reason: /^execution:(modelId|orionModelId)$/,
      secondTweak: (input) => {
        input.route = { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-pro' };
        input.deps.ctx.route = input.route;
      },
    },
    {
      name: 'bare 200K -> [1m] context variant (Contract 1 / Spec 3)',
      reason: /^execution:(wants1M|orionModelId|modelId)$/,
      firstTweak: (input) => {
        orionAnthropicEnv();
        input.route = { engine: 'pi', provider: 'orion-anthropic', modelId: 'claude-sonnet-4-5' };
        input.deps.ctx.route = input.route;
      },
      secondTweak: (input) => {
        orionAnthropicEnv();
        input.route = {
          engine: 'pi',
          provider: 'orion-anthropic',
          modelId: 'claude-sonnet-4-5',
          wants1M: true,
        };
        input.deps.ctx.route = input.route;
      },
    },
    {
      name: 'Credits -> Anthropic BYOK transport swap (M9)',
      reason: /^execution:(transportMode|accountIdentity)$/,
      firstTweak: (input) => {
        orionAnthropicEnv();
        input.route = { engine: 'pi', provider: 'orion-anthropic', modelId: 'claude-sonnet-4-5' };
        input.deps.ctx.route = input.route;
      },
      secondTweak: (input) => {
        delete process.env.ANTHROPIC_BASE_URL;
        delete process.env.ANTHROPIC_AUTH_TOKEN;
        process.env.ANTHROPIC_API_KEY = 'sk-ant-user';
        input.route = { engine: 'pi', provider: 'orion-anthropic', modelId: 'claude-sonnet-4-5' };
        input.deps.ctx.route = input.route;
      },
    },
    {
      name: 'BYOK -> explicit Anthropic OAuth route (M12 — provider difference, zero new OAuth code)',
      // The provider difference IS the eviction (M12); the first differing
      // sorted component is orionModelId (which encodes the provider).
      reason: /^execution:(provider|orionModelId|transportMode)$/,
      firstTweak: (input) => {
        process.env.ANTHROPIC_API_KEY = 'sk-ant-user';
        input.route = { engine: 'pi', provider: 'orion-anthropic', modelId: 'claude-sonnet-4-5' };
        input.deps.ctx.route = input.route;
      },
      secondTweak: (input) => {
        process.env.ANTHROPIC_API_KEY = 'sk-ant-user';
        input.route = { engine: 'pi', provider: 'anthropic', modelId: 'claude-sonnet-4-5' };
        input.deps.ctx.route = input.route;
      },
    },
    {
      name: 'account identity change on a pooled transport (M9)',
      reason: /^execution:accountIdentity$/,
      firstTweak: () => {
        process.env.ORION_PI_PROXY_PROVIDERS = 'google';
        process.env.ORION_PROXY_URL = 'https://orion-api.example';
        process.env.ORION_DEVICE_ID = 'device-A';
      },
      secondTweak: () => {
        process.env.ORION_PI_PROXY_PROVIDERS = 'google';
        process.env.ORION_PROXY_URL = 'https://orion-api.example';
        process.env.ORION_DEVICE_ID = 'device-B';
      },
    },
    {
      name: 'reasoning effort change (M11)',
      reason: /^execution:reasoning$/,
      first: { options: { conversationId: 'conv_host', effort: 'high' } },
      second: { options: { conversationId: 'conv_host', effort: 'low' } },
    },
    {
      name: 'output-limit change (M11 — synthetic null->value transition)',
      reason: /^execution:outputLimit$/,
      beforeSecond: (metadata) => {
        // No Orion Pi-path output-limit override exists today (field
        // reserved); simulate a stored session built WITH one.
        const components = {
          ...metadata.fingerprintComponents.execution,
          outputLimit: 4096,
        };
        // Recompute the stored fingerprint exactly as the host would.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const rebuilt = fingerprintModule.buildExecutionFingerprint(components);
        metadata.fingerprintComponents = {
          ...metadata.fingerprintComponents,
          execution: rebuilt.components,
        };
        metadata.executionFingerprint = rebuilt.fingerprint;
      },
    },
    {
      name: 'agent bind (null -> slug) forces fresh (Stage C)',
      reason: /^execution:agentSlug$/,
      second: { options: { conversationId: 'conv_host', agentSlug: 'zoe' } },
    },
    {
      name: 'agent clear (slug -> null) forces fresh (Stage C)',
      reason: /^execution:agentSlug$/,
      first: { options: { conversationId: 'conv_host', agentSlug: 'zoe' } },
      second: { options: { conversationId: 'conv_host' } },
    },
    {
      name: 'assembled system-prompt / design-template digest change (M17)',
      reason: /^execution:systemPromptDigest$/,
      secondTweak: () => {
        buildOrionSystemPromptMock.mockReturnValue('DIFFERENT_PROMPT');
      },
    },
    {
      name: 'package manifest digest change (Contract 7 detached sha256)',
      reason: /^execution:packageManifestDigest$/,
      firstTweak: () => {
        readFileSyncMock.mockReturnValue('a'.repeat(64));
      },
      secondTweak: () => {
        _resetPiHostFingerprintCaches(); // restage => re-read
        readFileSyncMock.mockReturnValue('b'.repeat(64));
      },
    },
    {
      name: 'tool-surface epoch change (Spec 6 A5 — pre-cutover cached session evicts deterministically at the flip)',
      reason: /^execution:toolSurfaceDigest$/,
      beforeSecond: (metadata) => {
        // A session cached BEFORE the package cutover carries no
        // toolSurfaceDigest (the slot was reserved-null). Rebuild its
        // stored fingerprint exactly as the pre-cutover host would have.
        const components = {
          ...metadata.fingerprintComponents.execution,
          toolSurfaceDigest: null,
        };
        const rebuilt = fingerprintModule.buildExecutionFingerprint(components);
        metadata.fingerprintComponents = {
          ...metadata.fingerprintComponents,
          execution: rebuilt.components,
        };
        metadata.executionFingerprint = rebuilt.fingerprint;
      },
    },
    {
      name: 'MCP surface digest change — def change (M18)',
      reason: /^execution:mcpSurfaceDigest$/,
      first: { mcpSurfaceDigest: 'd1' },
      second: { mcpSurfaceDigest: 'd2' },
    },
    {
      name: 'MCP surface zero -> nonzero (M18)',
      reason: /^execution:mcpSurfaceDigest$/,
      first: { mcpSurfaceDigest: null },
      second: { mcpSurfaceDigest: 'd2' },
    },
    {
      name: 'MCP surface nonzero -> zero (M18)',
      reason: /^execution:mcpSurfaceDigest$/,
      first: { mcpSurfaceDigest: 'd1' },
      second: { mcpSurfaceDigest: null },
    },
    {
      name: 'capability change: code execution disabled',
      reason: /^execution:capabilityProfile\.codeExecutionMode$/,
      second: {
        options: {
          conversationId: 'conv_host',
          capabilities: { code_execution_mode: 'disabled' },
        },
      },
    },
    {
      // #587 Phase B (D4): Settings → File Editing → Read-only must evict the
      // cached session on the next turn, not silently keep write/edit tools.
      name: 'capability change: file editing read-only',
      reason: /^execution:capabilityProfile\.fileEditMode$/,
      second: {
        options: {
          conversationId: 'conv_host',
          capabilities: { file_edit_mode: 'read_only' },
        },
      },
    },
    {
      name: 'memory-bridge availability flip (named reason — brief §3.6.5)',
      reason: /^execution:capabilityProfile\.memoryBridgeAvailable$/,
      secondTweak: (input) => {
        input.deps.ctx.activeMemoryBridges = new Map([['req_1', { invoke: vi.fn() }]]);
      },
    },
    {
      name: 'policy identity change (authority — Spec 0 anchor)',
      reason: /^authority:policyIdentity$/,
      secondTweak: (input) => {
        const next = trustedPolicyContext({ policyIdentity: 'policy-ctx-2' });
        input.runPolicyContext = next;
        input.deps.ctx.runPolicyContext = next;
        input.deps.perms.runPolicyContext = next;
      },
    },
    {
      name: 'access mode drift (authority)',
      reason: /^authority:accessMode$/,
      secondTweak: (input) => {
        const next = trustedPolicyContext({ accessMode: 'unrestricted' });
        input.runPolicyContext = next;
        input.deps.ctx.runPolicyContext = next;
        input.deps.perms.runPolicyContext = next;
      },
    },
    {
      name: 'workspace root drift (authority)',
      reason: /^authority:workspaceRoot$/,
      secondTweak: (input) => {
        const next = trustedPolicyContext({ workspaceRoot: '/work2' });
        input.runPolicyContext = next;
        input.deps.ctx.runPolicyContext = next;
        input.deps.perms.runPolicyContext = next;
      },
    },
    {
      name: 'project path drift (authority)',
      reason: /^authority:projectPath$/,
      secondTweak: (input) => {
        const next = trustedPolicyContext({ projectPath: null });
        input.runPolicyContext = next;
        input.deps.ctx.runPolicyContext = next;
        input.deps.perms.runPolicyContext = next;
      },
    },
    {
      name: 'rule revision / active-rules drift (authority)',
      reason: /^authority:activeRulesDigest$/,
      secondTweak: (input) => {
        const next = trustedPolicyContext({
          activeRules: [
            {
              toolKey: 'builtin::Bash',
              decision: 'block',
              scopeKind: 'global',
              projectPath: '__global__',
            },
          ],
        });
        input.runPolicyContext = next;
        input.deps.ctx.runPolicyContext = next;
        input.deps.perms.runPolicyContext = next;
      },
    },
    {
      name: 'security revision drift (authority)',
      reason: /^authority:securityProfileRevision$/,
      secondTweak: (input) => {
        const next = trustedPolicyContext({
          securityRevision: PI_SECURITY_PROFILE_REVISION + 1,
        });
        input.runPolicyContext = next;
        input.deps.ctx.runPolicyContext = next;
        input.deps.perms.runPolicyContext = next;
      },
    },
    {
      name: 'user-availability drift (authority)',
      reason: /^authority:userAvailable$/,
      secondTweak: (input) => {
        const next = trustedPolicyContext({ userAvailable: false });
        input.runPolicyContext = next;
        input.deps.ctx.runPolicyContext = next;
        input.deps.perms.runPolicyContext = next;
      },
    },
  ];

  for (const row of rows) {
    it(`EVICTS: ${row.name}`, async () => {
      const metadata = await firstTurn(row.first ?? {}, row.firstTweak);
      const oldBinding = metadata.turnBinding;
      row.beforeSecond?.(metadata);
      const args = await secondTurn(row.second ?? {}, row.secondTweak);
      // Old session + retained manager disposed exactly once (the cache's
      // removeSession owns the dispose — locked by pi-live-session-cache.spec).
      expect(removeSessionMock).toHaveBeenCalledTimes(1);
      const [, reason] = removeSessionMock.mock.calls[0] as [string, string];
      expect(reason).toMatch(row.reason);
      // The prompt reached ONLY the rebuilt (fresh) session.
      expect(args.existingSession).toBeUndefined();
      // The old turn binding can no longer execute (poisoned on eviction).
      if (oldBinding) {
        expect(() =>
          refreshPiTurnBinding(oldBinding, {
            requestId: 'late',
            conversationId: 'conv_host',
            emit: vi.fn(),
            canUseTool: vi.fn(),
            runPolicyContext: trustedPolicyContext(),
            memoryInvoke: null,
            subagentWriter: null,
          }),
        ).toThrow();
      }
    });
  }

  // F1 (SPEC5-BEH-1): the frontend NEVER follows a switch_model — modelChange
  // only feeds the display-only modelStore; the send path is
  // chatSettingsStore → useSessionIPC → options.model → build-query-context.
  // So the next turn's incoming route still carries the composer's PRE-switch
  // model. The stored fingerprint components must therefore stay at the
  // creation/incoming route (legacy provider-only comparison REUSED here);
  // noteModelSwitch records the live model as a DIAGNOSTIC-ONLY field that
  // the fingerprint match never reads.
  it('switch_model persists: next turn with the UNCHANGED composer model REUSES (F1 — legacy parity)', async () => {
    const metadata = await firstTurn();
    const storedExecutionFP = metadata.executionFingerprint;
    // switch_model mutated the LIVE session google/gemini-2.5-flash -> google/gemini-2.5-pro.
    noteModelSwitch('conv_host', 'google', 'gemini-2.5-pro');
    // Stored identity untouched — liveModel is diagnostic-only.
    expect(metadata.executionFingerprint).toBe(storedExecutionFP);
    expect(metadata.fingerprintComponents.execution.modelId).toBe('gemini-2.5-flash');
    expect(metadata.liveModel).toMatchObject({ provider: 'google', modelId: 'gemini-2.5-pro' });
    // Next turn: UNCHANGED composer route → REUSE (the live session keeps
    // the switched model for its whole cached lifetime — legacy parity).
    const args = await secondTurn();
    expect(removeSessionMock).not.toHaveBeenCalled();
    expect(args.existingSession).toBe(fakeSession);
  });

  it('cross-provider switch_model also persists across turns (F1)', async () => {
    const metadata = await firstTurn();
    noteModelSwitch('conv_host', 'openai', 'gpt-5');
    expect(metadata.liveModel).toMatchObject({ provider: 'openai', modelId: 'gpt-5' });
    const args = await secondTurn();
    expect(removeSessionMock).not.toHaveBeenCalled();
    expect(args.existingSession).toBe(fakeSession);
  });

  it('composer-driven model change still evicts after a switch_model (M10 preserved)', async () => {
    await firstTurn();
    noteModelSwitch('conv_host', 'google', 'gemini-2.5-pro');
    // The USER now changes the composer model → incoming route differs from
    // the stored creation route → evict + rebuild (M10 bug fix intact).
    const args = await secondTurn({}, (input) => {
      input.route = { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-pro' };
      input.deps.ctx.route = input.route;
    });
    expect(removeSessionMock).toHaveBeenCalledTimes(1);
    const [, reason] = removeSessionMock.mock.calls[0] as [string, string];
    expect(reason).toMatch(/^execution:(modelId|orionModelId)$/);
    expect(args.existingSession).toBeUndefined();
  });

  // ACCEPTED BEHAVIOR (verify note, no code change): a session CREATED on a
  // design-template turn embeds the template section in its assembled
  // prompt, so the next PLAIN turn's canonical prompt digest differs and
  // the session is evicted + rebuilt (M17 digest semantics). Legacy
  // behavior REUSED the template-created session on plain turns (the ad-hoc
  // check only evicted when a template was newly REQUESTED); the digest
  // trade is accepted: correctness (the plain turn gets a template-free
  // prompt) over one extra rebuild after each template turn.
  it('DOCUMENTED: a template-turn-created session is evicted on the next plain turn (M17 — accepted)', async () => {
    // Simulate the template section via the prompt-builder seam: the
    // creation turn assembles WITH the template block…
    buildOrionSystemPromptMock.mockReturnValue('ORION_SYSTEM_PROMPT+TEMPLATE_SECTION');
    await firstTurn();
    // …and the next plain turn assembles without it.
    buildOrionSystemPromptMock.mockReturnValue('ORION_SYSTEM_PROMPT');
    const args = await secondTurn();
    expect(removeSessionMock).toHaveBeenCalledTimes(1);
    const [, reason] = removeSessionMock.mock.calls[0] as [string, string];
    expect(reason).toBe('execution:systemPromptDigest');
    expect(args.existingSession).toBeUndefined();
  });

});

// ─── Spec 7 (A3) — subagent sessions through the host (M1/M2/M3/M17) ───
describe('runPiSession — subagent sessions (Spec 7 A3)', () => {
  function makeChildTools() {
    const childBaseTools = ['read', 'write', 'edit', 'bash'].map((name) => ({
      name,
      description: `${name} child wrapper`,
      parameters: { type: 'object', properties: {} },
      execute: vi.fn(async () => ({ content: [{ type: 'text', text: `${name} ok` }] })),
    }));
    const childCustomTools = [
      {
        name: 'mcp__orion__memory_search',
        description: 'inherited package def',
        parameters: { type: 'object', properties: {} },
        execute: vi.fn(async () => ({ content: [{ type: 'text', text: 'pkg ok' }] })),
      },
    ];
    return { childBaseTools, childCustomTools };
  }

  function makeSubagentInput(
    optionOverrides: Record<string, unknown> = {},
    ctxOverrides: Record<string, unknown> = {},
  ) {
    const { childBaseTools, childCustomTools } = makeChildTools();
    const made = makeSessionInput({
      options: {
        conversationId: 'subagent_tool-a3',
        sessionType: 'subagent',
        childBaseTools,
        childCustomTools,
        skillsPaths: ['/skills'],
        effort: 'high',
        ...optionOverrides,
      },
      systemPromptOverride: 'CHILD SYSTEM PROMPT',
      usageReportPrefix: false,
      ...ctxOverrides,
    });
    (made.input as Record<string, unknown>).entrypoint = 'subagent';
    (made.input as Record<string, unknown>).sessionType = 'subagent';
    (made.input as Record<string, unknown>).userAvailable = false;
    return { ...made, childBaseTools, childCustomTools };
  }

  it('M17: entrypoint "subagent" REQUIRES the subagent_ conversation-id prefix', async () => {
    const { input } = makeSubagentInput({ conversationId: 'conv_not_namespaced' });
    await expect(runPiSession(input)).rejects.toThrow(/subagent.*requires.*subagent_/i);
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('M17: non-subagent entrypoints REJECT subagent_-namespaced ids', async () => {
    const { input } = makeSessionInput({
      options: { conversationId: 'subagent_hijack' },
    });
    await expect(runPiSession(input)).rejects.toThrow(/must not use.*subagent/i);
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('M1: subagent sessions are NEVER cached — null cacheHooks, zero cacheSession, no cache read', async () => {
    const { input } = makeSubagentInput();
    runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
      const args = raw as { cacheHooks?: { noteFreshSession?: (s: object, m: object) => void } | null };
      // A live session offer must find NO hooks to store through.
      expect(args.cacheHooks ?? null).toBeNull();
      return { responseText: 'child ok' };
    });
    await runPiSession(input);
    expect(cacheSessionMock).not.toHaveBeenCalled();
    expect(getSessionMock).not.toHaveBeenCalled();
    // The cache module's manager attach is also off-limits for children.
    expect(attachManagerMock).not.toHaveBeenCalled();
  });

  it('M1 settle leg: the child handler set is EMPTY after settle (never-cached class)', async () => {
    busReset();
    _resetPiHostLifecycleForTests();
    const seen: string[] = [];
    loadOrionRuntimePackageMock.mockImplementationOnce(
      async (
        _loader: unknown,
        context: {
          services: { lifecycle: { onTerminal: (h: (run: { runId: string }) => void) => void } };
          registrationReceipt: Array<Record<string, unknown>>;
          registeredToolDefs: Array<Record<string, unknown>>;
        },
      ) => {
        context.services.lifecycle.onTerminal((run) => seen.push(run.runId));
        for (const adapter of PACKAGE_ADAPTER_IDS) {
          context.registrationReceipt.push({
            adapter,
            sourcePackage: '@orion/pi-runtime',
            capabilities: [],
          });
        }
      },
    );
    const { input } = makeSubagentInput({ conversationId: 'subagent_settle_1' });
    await runPiSession(input);
    busPublish('taskRunStatusChanged', {
      runId: 'r-child-after-settle',
      status: 'completed',
      previousStatus: 'running',
    });
    expect(seen).toEqual([]);
  });

  it('M3: skips the residual custom-tool build and threads the runner-supplied child tools', async () => {
    const { input, childBaseTools, childCustomTools } = makeSubagentInput();
    await runPiSession(input);

    // No second surface build — the runner-owned pipeline is authoritative.
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();

    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.customTools).toEqual(childCustomTools);
    expect(args.baseToolsOverride).toEqual(childBaseTools);
    expect(args.orionSystemPrompt).toBe('CHILD SYSTEM PROMPT');
    expect(args.usageReportPrefix).toBe(false);
    expect(args.conversationId).toBe('subagent_tool-a3');
    expect(args.sessionType ?? args.options?.sessionType).toBe('subagent');
  });

  it('M3: the package loads for the child via the host loader path (hooks none, receipt 8)', async () => {
    const { input } = makeSubagentInput();
    await runPiSession(input);

    // The single loader path built the child resource layer in the child cwd.
    expect(buildOrionRuntimeLoaderMock).toHaveBeenCalledTimes(1);
    const loaderArgs = buildOrionRuntimeLoaderMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(loaderArgs.cwd).toBe('/work');
    expect(loaderArgs.additionalSkillPaths).toEqual(['/skills']);

    // hookProfile 'none' for children — no evaluator hooks in helpers.
    const loadArgs = loadOrionRuntimePackageMock.mock.calls[0]?.[1] as Record<string, any>;
    expect(loadArgs.hooksConfig).toEqual({});

    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.runtimePackage?.registrationReceipt?.length).toBe(8);
  });

  it("M2: the child session home is in-memory — sessionPersistence 'memory' reaches the lifecycle", async () => {
    const { input } = makeSubagentInput();
    await runPiSession(input);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.sessionPersistence).toBe('memory');
  });
});

// ─── Spec 7 (B2/M5a) — input.conversationHistory is LIVE ───
describe('runPiSession — conversationHistory input (Spec 7 B2, M5a)', () => {
  it('a provided conversationHistory REPLACES the host-local cross-engine computation and reaches the lifecycle', async () => {
    const bridged = [
      { role: 'user', content: 'legacy question' },
      { role: 'assistant', content: 'legacy answer' },
    ];
    const { input } = makeSessionInput();
    (input as Record<string, unknown>).conversationHistory = bridged;
    await runPiSession(input);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(args.conversationHistory).toEqual(bridged);
  });

  it('absent conversationHistory keeps the legacy local computation path (null on hasSessionFiles=true)', async () => {
    const { input } = makeSessionInput();
    await runPiSession(input);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    // hasSessionFiles mock returns true — the local computation stays null.
    expect(args.conversationHistory ?? null).toBeNull();
  });
});

// ─── Spec 7 (C3/M13) — deterministic handler release on failed construction ───
describe('runPiSession — cacheable construction failure releases lifecycle handlers (Spec 7 C3, M13)', () => {
  beforeEach(() => {
    busReset();
    _resetPiHostLifecycleForTests();
  });

  it('a CACHEABLE chat construction that throws after handler registration (never stored) leaves ZERO handlers', async () => {
    const seen: string[] = [];
    loadOrionRuntimePackageMock.mockImplementationOnce(
      async (
        _loader: unknown,
        context: {
          services: { lifecycle: { onTerminal: (h: (run: { runId: string }) => void) => void } };
          registrationReceipt: Array<Record<string, unknown>>;
          registeredToolDefs: Array<Record<string, unknown>>;
        },
      ) => {
        context.services.lifecycle.onTerminal((run) => seen.push(run.runId));
        for (const adapter of PACKAGE_ADAPTER_IDS) {
          context.registrationReceipt.push({
            adapter,
            sourcePackage: '@orion/pi-runtime',
            capabilities: [],
          });
        }
      },
    );
    // Construction fails AFTER services build + handler registration but
    // BEFORE any noteFreshSession store (no evictOnError targets this id).
    runPiAgentQueryMock.mockRejectedValueOnce(
      new Error('session construction failed after services build'),
    );
    const { input } = makeSessionInput({ options: { conversationId: 'conv_c3_leak' } });

    await expect(runPiSession(input)).rejects.toThrow(/construction failed/);
    expect(cacheSessionMock).not.toHaveBeenCalled();

    // A leaked handler set would keep executing on every later terminal
    // event for this abandoned conversation until same-id reconstruction.
    busPublish('taskRunStatusChanged', {
      runId: 'r-after-abandoned-construction',
      status: 'completed',
      previousStatus: 'running',
    });
    expect(seen).toEqual([]);
  });

  it('a cached-turn error that keeps the session cached does NOT release its handlers', async () => {
    const seen: string[] = [];
    loadOrionRuntimePackageMock.mockImplementationOnce(
      async (
        _loader: unknown,
        context: {
          services: { lifecycle: { onTerminal: (h: (run: { runId: string }) => void) => void } };
          registrationReceipt: Array<Record<string, unknown>>;
          registeredToolDefs: Array<Record<string, unknown>>;
        },
      ) => {
        context.services.lifecycle.onTerminal((run) => seen.push(run.runId));
        for (const adapter of PACKAGE_ADAPTER_IDS) {
          context.registrationReceipt.push({
            adapter,
            sourcePackage: '@orion/pi-runtime',
            capabilities: [],
          });
        }
      },
    );
    const stored = new Map<string, unknown>();
    cacheSessionMock.mockImplementation((id: string, session: unknown, metadata: unknown) => {
      stored.set(id, { session, metadata });
    });
    getSessionMock.mockImplementation((id: string) => stored.get(id) ?? null);
    // Fresh turn stores the session, then a LATER error propagates while the
    // session remains cached — handlers must SURVIVE (released on eviction).
    runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
      const args = raw as {
        cacheHooks?: { noteFreshSession?: (s: object, m: object) => void };
      };
      args.cacheHooks?.noteFreshSession?.({ dispose: vi.fn() }, {});
      throw new Error('post-store turn error');
    });
    const { input } = makeSessionInput({ options: { conversationId: 'conv_c3_kept' } });

    await expect(runPiSession(input)).rejects.toThrow(/post-store/);
    busPublish('taskRunStatusChanged', {
      runId: 'r-live-after-error',
      status: 'completed',
      previousStatus: 'running',
    });
    expect(seen).toEqual(['r-live-after-error']);
  });
});

// ─── Re-verify SPEC7-FIX-N1 — the child path INVOKES the extension filter ───
describe('runPiSubagentFresh — filterChildExtensionToolDefs composition link (re-verify FIX-N1)', () => {
  function packageLoadWithAdapterNames() {
    return async (
      _loader: unknown,
      context: {
        registrationReceipt: Array<Record<string, unknown>>;
        registeredToolDefs: Array<Record<string, unknown>>;
      },
    ) => {
      for (const adapter of PACKAGE_ADAPTER_IDS) {
        context.registrationReceipt.push({
          adapter,
          sourcePackage: '@orion/pi-runtime',
          capabilities: [],
        });
      }
      // The adapter registry stages BOTH bare adapter names plus a normal
      // package def — exactly what the real load produces.
      context.registeredToolDefs.push(
        { name: 'spawn_subagent', description: 'adapter delegate' },
        { name: 'ask_user_question', description: 'adapter delegate' },
        packageSinkDef,
      );
    };
  }

  it('the CHILD construction filters the registered defs BEFORE the session allowlist (spawn/ask suppressed; normal defs pass)', async () => {
    loadOrionRuntimePackageMock.mockImplementationOnce(packageLoadWithAdapterNames());
    const childBaseTools = [
      {
        name: 'read',
        description: 'child read',
        parameters: { type: 'object', properties: {} },
        execute: vi.fn(),
      },
    ];
    const made = makeSessionInput({
      options: {
        conversationId: 'subagent_fixn1',
        sessionType: 'subagent',
        childBaseTools,
        childCustomTools: [],
      },
      systemPromptOverride: 'CHILD PROMPT',
    });
    (made.input as Record<string, unknown>).entrypoint = 'subagent';
    (made.input as Record<string, unknown>).sessionType = 'subagent';
    (made.input as Record<string, unknown>).userAvailable = false;

    await runPiSession(made.input);

    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    const names = (args.runtimePackage?.extensionToolDefs ?? []).map(
      (d: { name?: string }) => d.name,
    );
    // Deleting the filterChildExtensionToolDefs call at the host child path
    // would flip these two assertions — this row pins the LINK (the name-set
    // OUTCOME is real-surface-pinned in pi-tool-registration-real-package).
    expect(names).not.toContain('spawn_subagent');
    expect(names).not.toContain('ask_user_question');
    expect(names).toContain(packageSinkDef.name);
  });

  it('the CHAT construction does NOT filter — both adapter names ride the expected surface', async () => {
    loadOrionRuntimePackageMock.mockImplementationOnce(packageLoadWithAdapterNames());
    const { input } = makeSessionInput();
    await runPiSession(input);
    const args = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    const names = (args.runtimePackage?.extensionToolDefs ?? []).map(
      (d: { name?: string }) => d.name,
    );
    expect(names).toContain('spawn_subagent');
    expect(names).toContain('ask_user_question');
    expect(names).toContain(packageSinkDef.name);
  });
});

// ─── #609 FM-C — missing-JSONL recovery seeds from the SQLite tail ──────────

describe('runPiSession — #609 FM-C: live-Pi conversation with missing JSONL reseeds from SQLite', () => {
  it('threads the legacyHistoryFallback turns into the cross-engine context', async () => {
    vi.mocked(hasUsableSessionFiles).mockReturnValueOnce(false);
    const { input } = makeSessionInput({
      options: {
        conversationId: 'conv_fmc',
        runtimeKind: 'pi',
        legacyHistoryFallback: {
          conversationId: 'conv_fmc',
          identityStatus: 'authoritative',
          runtimeKind: 'pi',
          databaseStatus: 'available',
          turns: [
            { role: 'user', content: 'seed turn one' },
            { role: 'assistant', content: 'seed reply one' },
          ],
        },
      },
    });
    await runPiSession(input);
    const promptArgs = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, any>;
    expect(promptArgs.crossEngineContext).toContain('seed turn one');
    expect(promptArgs.crossEngineContext).toContain('seed reply one');
    expect(promptArgs.crossEngineContext).toContain('PREVIOUS CONVERSATION CONTEXT');
  });

  it('keeps the NEWEST turns of a full 20-turn SQLite tail (recovery seed budget)', async () => {
    // The 6,000-char contract cap kept only the oldest ~3 of 20 full-length
    // turns and dropped the newest — the opposite of what a recovery needs.
    vi.mocked(hasUsableSessionFiles).mockReturnValueOnce(false);
    const turns = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      content: `TAIL${i}-${'z'.repeat(1490)}`,
    }));
    const { input } = makeSessionInput({
      options: {
        conversationId: 'conv_fmc_full_tail',
        runtimeKind: 'pi',
        legacyHistoryFallback: {
          conversationId: 'conv_fmc_full_tail',
          identityStatus: 'authoritative',
          runtimeKind: 'pi',
          databaseStatus: 'available',
          turns,
        },
      },
    });
    await runPiSession(input);
    const promptArgs = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, any>;
    for (let i = 0; i < 20; i++) {
      expect(promptArgs.crossEngineContext).toContain(`TAIL${i}-`);
    }
  });

  it('#613: reseeds a never-stamped runtime_kind=unknown row (the sweep-damaged population)', async () => {
    // The old `runtimeKind === "pi"` gate excluded exactly the rows the 7-day
    // sweep damaged before their identity stamp landed — DB kind 'unknown',
    // all session ids NULL, real SQLite messages, no JSONL. They silently
    // started empty and were then stamped 'pi', locking the amnesia in.
    vi.mocked(hasUsableSessionFiles).mockReturnValueOnce(false);
    const { input } = makeSessionInput({
      options: {
        conversationId: 'conv_fmc_unknown',
        runtimeKind: 'unknown',
        legacyHistoryFallback: {
          conversationId: 'conv_fmc_unknown',
          identityStatus: 'authoritative',
          runtimeKind: 'unknown',
          databaseStatus: 'available',
          turns: [
            { role: 'user', content: 'unknown-kind seed turn' },
            { role: 'assistant', content: 'unknown-kind seed reply' },
          ],
        },
      },
    });
    await runPiSession(input);
    const promptArgs = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, any>;
    expect(promptArgs.crossEngineContext).toContain('unknown-kind seed turn');
    expect(promptArgs.crossEngineContext).toContain('unknown-kind seed reply');
  });

  it('does NOT reseed when the transcript exists (normal resume path wins)', async () => {
    // hasUsableSessionFiles default-mocked true: the resume path replays the
    // JSONL, so no cross-engine seed is injected.
    const { input } = makeSessionInput({
      options: {
        conversationId: 'conv_fmc_resume',
        runtimeKind: 'pi',
        legacyHistoryFallback: {
          conversationId: 'conv_fmc_resume',
          databaseStatus: 'available',
          turns: [{ role: 'user', content: 'should not seed' }],
        },
      },
    });
    await runPiSession(input);
    const promptArgs = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, any>;
    expect(promptArgs.crossEngineContext ?? null).toBeNull();
  });
});
