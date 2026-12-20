/**
 * Tests for runPiEngine + runPiEngineCached + runPiEngineFresh + createPiEmit
 * extracted from handleQueryInternal in WFS-handler-decompose step 8.
 *
 * Coverage targets (helper inventory: docs/architecture/query-helper-inventory.md):
 *   D2 — Two-tier shape: cached path returns BEFORE expensive setup. Provider
 *        mismatch invalidates the cache and falls through to fresh.
 *   D3 — subagentWriter is forwarded into buildPiCustomTools (NOT recreated).
 *   D4 — boundCanUseTool reaches runPiAgentQuery on BOTH cached and fresh
 *        paths, even when permissionMode === 'bypassPermissions'.
 *   D5 — (amended by P2.2/G5, PLAN-mcp-dual-engine-alignment-2026-06-12)
 *        FRESH path keeps the per-turn closeAll-in-finally (transport-only)
 *        and hands the manager to pi-live-session-cache via attachManager
 *        (session-scoped ownership; closed on eviction). CACHED path builds
 *        NO per-turn manager — it refreshes the session-scoped manager's
 *        defs (updateServerDefs) and applies the zero→nonzero eviction rule.
 *   piEmit — modelChange events with source !== 'initial' fire trackModelSwitch.
 *
 * IMPL-006 (2026-05-27): adds structured-first cross-engine continuity tests.
 * `runPiEngineFresh` now prefers `formatContinuityPrompt(record, { mode:
 * 'pi-cross-engine' })` when `deps.getContinuityRoot()` returns a non-null
 * root AND `loadContinuity` returns a non-empty record. Falls back to the
 * legacy `buildCrossEngineContext(turns)` formatter when continuity is not
 * wired / record is empty / loader rejects / formatter renders blank.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';

// --- Mock module surface BEFORE importing the SUT --------------------------
const emitMock = vi.fn();
const logMock = vi.fn();
const RUN_POLICY_ID = 'policy-ctx-1';
const turnBindingState = new WeakMap<object, Record<string, any>>();
const activeTurnBindings = new WeakSet<object>();

function createMockPiTurnBinding(turn: Record<string, any>) {
  let binding: Record<string, any>;
  binding = Object.freeze({
    emit: (...args: unknown[]) => turnBindingState.get(binding)!.emit(...args),
    getRequestId: () => turnBindingState.get(binding)!.requestId,
    getConversationId: () => turnBindingState.get(binding)!.conversationId,
    canUseTool: (...args: unknown[]) => turnBindingState.get(binding)!.canUseTool(...args),
    getRunPolicyContext: () => turnBindingState.get(binding)!.runPolicyContext,
    getSubagentWriter: () => turnBindingState.get(binding)!.subagentWriter,
    getMemoryInvoke: () => turnBindingState.get(binding)!.memoryInvoke,
    getCliConfigPath: () => turnBindingState.get(binding)!.cliConfigPath,
    getMediaCredsPath: () => turnBindingState.get(binding)!.mediaCredsPath,
    invokeMemory: (...args: unknown[]) => turnBindingState.get(binding)!.memoryInvoke(...args),
  });
  turnBindingState.set(binding, { ...turn });
  return binding;
}

function refreshMockPiTurnBinding(binding: object, turn: Record<string, any>) {
  const current = turnBindingState.get(binding);
  if (!current) throw new TypeError('Invalid Pi turn binding');
  if (activeTurnBindings.has(binding)) throw new Error('Cannot refresh an active Pi turn');
  if (current.runPolicyContext.policyIdentity !== turn.runPolicyContext.policyIdentity) {
    throw new TypeError('Pi turn binding policy identity cannot change');
  }
  turnBindingState.set(binding, { ...turn });
  return binding;
}

function activateMockPiTurnBinding(binding: object) {
  if (activeTurnBindings.has(binding)) throw new Error('Cannot activate an active Pi turn');
  activeTurnBindings.add(binding);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeTurnBindings.delete(binding);
  };
}

const getSessionMock = vi.fn();
const removeSessionMock = vi.fn();
// P2.2 (G5): fresh path hands the session-scoped manager to the cache.
const attachManagerMock = vi.fn();
// Spec 5 (M14): host-owned cache writes.
const cacheSessionMock = vi.fn();
const updateLastUsedMock = vi.fn();
const removeAllMock = vi.fn();
const externalMcpManagerCtorMock = vi.fn();
const closeAllMock = vi.fn(() => Promise.resolve());
// Variadic-typed so vi.mock factories spread `...args: unknown[]` cleanly
// AND `.mock.calls[i]?.[0]` resolves as a known type, not `[]`.
const runPiAgentQueryMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  responseText: 'OK',
  sessionId: 'sid_pi',
}));
const buildPiCustomToolsMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  tools: [
    { name: 'Bash', description: 'shell' },
    { name: 'spawn_subagent', description: 'spawn' },
  ],
  toolsRef: { current: null },
  sessionRef: { current: null },
  mcpToolDefs: {},
}));
const composePiToolMiddlewareMock = vi.fn<(...a: unknown[]) => Promise<unknown[]>>(async () => []);
const loadAgentCatalogMock = vi.fn<(...a: unknown[]) => Array<Record<string, unknown>>>(() => []);
const loadFullSystemPromptMock = vi.fn(() => 'PERSONALITY');
const loadToolsDocMock = vi.fn(() => 'PI_TOOLS');
const buildOrionSystemPromptMock = vi.fn<(...a: unknown[]) => string>(() => 'ORION_SYSTEM_PROMPT');
const hasSessionFilesMock = vi.fn(() => true);
const probePiSessionMock = vi.fn<(...a: unknown[]) => unknown>(() => ({
  valid: true,
  runtimeSessionId: 'pi-probed-session',
}));
const getSessionDirMock = vi.fn<(conversationId: string) => string>(
  (conversationId) => `/tmp/orion-test-pi-sessions/${conversationId}`,
);
const hasContextMock = vi.fn(() => false);
const buildCrossEngineContextMock = vi.fn<(...a: unknown[]) => string | null>(() => null);
const registerAgentKeywordsMock = vi.fn();
// IMPL-006: controllable _getContext mock (was hard-coded vi.fn(() => null)).
const _getContextMock = vi.fn<(id?: unknown) => unknown>(() => null);
const resolveLegacyConversationHistoryMock = vi.fn<(...a: unknown[]) => unknown>();
const actualLegacyResolver = vi.hoisted(() => ({
  resolve: null as ((params: Record<string, unknown>) => unknown) | null,
}));
// IMPL-006: continuity store + formatter mocks for the new structured-first
// branch in runPiEngineFresh. Defaults below keep the legacy fallback active.
const loadContinuityMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => null);
const formatContinuityPromptMock = vi.fn<(...a: unknown[]) => string>(() => '');
const isEmptyContinuityMock = vi.fn<(...a: unknown[]) => boolean>(() => true);

class MockExternalMcpManager {
  closeAll = closeAllMock;
  constructor(...args: unknown[]) {
    externalMcpManagerCtorMock(...args);
  }
}

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...a: unknown[]) => emitMock(...a),
  log: (...a: unknown[]) => logMock(...a),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs', () => ({
  getSession: (...a: unknown[]) => {
    const entry = getSessionMock(...(a as []));
    if (
      entry?.metadata &&
      !Object.prototype.hasOwnProperty.call(entry.metadata, 'runPolicyIdentity')
    ) {
      entry.metadata.runPolicyIdentity = RUN_POLICY_ID;
    }
    if (entry?.metadata && !Object.prototype.hasOwnProperty.call(entry.metadata, 'turnBinding')) {
      entry.metadata.turnBinding = createMockPiTurnBinding({
        requestId: 'request-1',
        conversationId: 'conv_x',
        emit: vi.fn(),
        canUseTool: vi.fn(),
        runPolicyContext: { policyIdentity: entry.metadata.runPolicyIdentity },
        memoryInvoke: null,
        subagentWriter: null,
      });
    }
    // Spec 5 (Step 4): auto-fingerprint entries AS IF the host had created
    // them under their own metadata (route/agent/access derived from the
    // metadata; everything else from baseCtx). Entries with an explicitly
    // null runPolicyIdentity stay fingerprint-less (legacy/corrupt entries
    // must evict fail-closed as `fingerprint_missing`).
    if (
      entry?.metadata &&
      entry.metadata.runPolicyIdentity != null &&
      !entry.metadata.authorityFingerprint
    ) {
      try {
        const md = entry.metadata as Record<string, any>;
        const synthPolicy = {
          ...baseCtx.runPolicyContext,
          ...(md.accessMode != null ? { accessMode: md.accessMode } : {}),
          ...(md.securityProfileRevision != null
            ? { securityRevision: md.securityProfileRevision }
            : {}),
        };
        const synthCtx = {
          ...baseCtx,
          runPolicyContext: synthPolicy,
          route: {
            engine: 'pi',
            provider: md.provider,
            modelId: md.modelId,
            ...(md.wants1M !== undefined ? { wants1M: md.wants1M } : {}),
          },
          options: {
            ...baseCtx.options,
            ...(md.agentSlug !== undefined ? { agentSlug: md.agentSlug } : {}),
          },
          mcpSurfaceDigest: md.mcpSurfaceDigest ?? null,
        };
        const fp = computePiSessionFingerprints(synthCtx, {
          boundCanUseTool,
          runPolicyContext: synthPolicy,
        });
        md.authorityFingerprint = fp.authority.fingerprint;
        md.executionFingerprint = fp.execution.fingerprint;
        md.fingerprintComponents = {
          authority: fp.authority.components,
          execution: fp.execution.components,
        };
      } catch {
        /* leave fingerprint-less — evicts as fingerprint_missing */
      }
    }
    return entry;
  },
  removeSession: (...a: unknown[]) => removeSessionMock(...(a as [])),
  attachManager: (...a: unknown[]) => attachManagerMock(...(a as [])),
  // Spec 5 (M14): the host statically imports the full cache surface.
  cacheSession: (...a: unknown[]) => cacheSessionMock(...(a as [])),
  updateLastUsed: (...a: unknown[]) => updateLastUsedMock(...(a as [])),
  removeAll: (...a: unknown[]) => removeAllMock(...(a as [])),
  markSessionCreating: vi.fn(() => ({ resolve: vi.fn(), reject: vi.fn() })),
  getOrWaitForSession: vi.fn(async () => null),
  clearPendingCreation: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/run-policy-context.mjs', () => ({
  assertTrustedRunPolicyContext: (context: unknown) => context,
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-turn-binding.mjs', () => ({
  activatePiTurnBinding: (binding: object) => activateMockPiTurnBinding(binding),
  createPiTurnBinding: (turn: Record<string, any>) => createMockPiTurnBinding(turn),
  refreshPiTurnBinding: (binding: object, turn: Record<string, any>) =>
    refreshMockPiTurnBinding(binding, turn),
  assertPiTurnBinding: (binding: object) => {
    if (!turnBindingState.has(binding)) throw new TypeError('Invalid Pi turn binding');
    return binding;
  },
  isPiTurnBinding: (binding: object) => turnBindingState.has(binding),
}));
vi.mock('../../../../src-tauri/sidecar/engine/external-mcp-manager.mjs', () => ({
  ExternalMcpManager: MockExternalMcpManager,
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-query-lifecycle.mjs', () => ({
  runPiAgentQuery: (...a: unknown[]) => runPiAgentQueryMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  buildPiCustomTools: (...a: unknown[]) => buildPiCustomToolsMock(...(a as [])),
}));
// P1.4 (PLAN-mcp-dual-engine-alignment): run-pi-engine.mjs imports the shared
// populateChildToolset from pi-tools.mjs. Mock the module — the real one's
// static import chain pulls @earendil-works/pi-coding-agent → pi-tui (crashes
// under Vitest, ISS-20260419-015) and would also need bridgeMcpTools from the
// mcp-bridge mock above. The mock mirrors the real UNSAFE_FOR_CHILDREN filter
// so toolsRef semantics in this spec stay truthful; the helper's behavior is
// locked by the autopilot dispatcher spec against the REAL module.
vi.mock('../../../../src-tauri/sidecar/engine/pi-tools.mjs', () => {
  const UNSAFE_FOR_CHILDREN = new Set([
    'ask_user_question',
    'TodoWrite',
    'spawn_subagent',
    'switch_model',
  ]);
  return {
    UNSAFE_FOR_CHILDREN,
    populateChildToolset: vi.fn(
      (
        toolsRef: { current: unknown } | null | undefined,
        wrappedTools: Array<{ name: string }>,
      ) => {
        const childToolset = (wrappedTools || []).filter((t) => !UNSAFE_FOR_CHILDREN.has(t.name));
        if (toolsRef) toolsRef.current = childToolset;
        return childToolset;
      },
    ),
  };
});
vi.mock('../../../../src-tauri/sidecar/query/compose-pi-tool-middleware.mjs', () => ({
  composePiToolMiddleware: (...a: unknown[]) => composePiToolMiddlewareMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs', () => ({
  loadAgentCatalog: (...a: unknown[]) => loadAgentCatalogMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/subagent/detection.mjs', () => ({
  registerAgentKeywords: (...a: unknown[]) => registerAgentKeywordsMock(...(a as [string[]])),
}));
vi.mock('../../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: (...a: unknown[]) => loadFullSystemPromptMock(...(a as [])),
  loadToolsDoc: (...a: unknown[]) => loadToolsDocMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs', () => ({
  buildOrionSystemPrompt: (...a: unknown[]) => buildOrionSystemPromptMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs', () => ({
  hasSessionFiles: (...a: unknown[]) => hasSessionFilesMock(...(a as [])),
  // #613: the host's recovery gate uses the content-validating classifier.
  // These tests mean "persistence present/missing", so it tracks the same
  // mock as the filename check.
  hasUsableSessionFiles: (...a: unknown[]) => hasSessionFilesMock(...(a as [])),
  probePiSession: (...a: unknown[]) => probePiSessionMock(...(a as [])),
  getSessionDir: (...a: unknown[]) => getSessionDirMock(...(a as [string])),
  buildCrossEngineContext: (...a: unknown[]) => buildCrossEngineContextMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/query/conversation-context.mjs', () => ({
  hasContext: (...a: unknown[]) => hasContextMock(...(a as [])),
  _getContext: (...a: unknown[]) => _getContextMock(...(a as [])),
}));
vi.mock(
  '../../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs',
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    actualLegacyResolver.resolve = actual.resolveLegacyConversationHistory as (
      params: Record<string, unknown>,
    ) => unknown;
    return {
      ...actual,
      resolveLegacyConversationHistory: (...a: unknown[]) =>
        resolveLegacyConversationHistoryMock(...(a as [])),
    };
  },
);
vi.mock('../../../../src-tauri/sidecar/engine/pi-hooks.mjs', () => ({
  applyMiddleware: vi.fn((tools: unknown) => tools),
}));
// IMPL-006: continuity store mock — `loadContinuity` is consumed by the new
// structured-first branch in runPiEngineFresh's cross-engine block.
vi.mock('../../../../src-tauri/sidecar/continuity/store.mjs', () => ({
  loadContinuity: (...a: unknown[]) => loadContinuityMock(...(a as [])),
}));
// IMPL-006: continuity formatter mock — `formatContinuityPrompt` +
// `isEmptyContinuity` are both consumed by the new structured-first branch.
// The factored `isEmptyContinuity` (IMPL-006 moved this out of the per-
// consumer copies in conversation-context.mjs and lifecycle-hooks.mjs) is
// also exported here.
vi.mock('../../../../src-tauri/sidecar/continuity/formatter.mjs', () => ({
  formatContinuityPrompt: (...a: unknown[]) => formatContinuityPromptMock(...(a as [])),
  isEmptyContinuity: (...a: unknown[]) => isEmptyContinuityMock(...(a as [])),
  FORMATTER_OUTPUT_CAP_BYTES: 16 * 1024,
}));
// VAL-A5: shared loader Pi path calls when ctx.options.agentSlug is set.
const resolveTopLevelAgentBodyMock = vi.fn<(...a: unknown[]) => unknown>();
vi.mock('../../../../src-tauri/sidecar/agents/loader.mjs', () => ({
  resolveTopLevelAgentBody: (...a: unknown[]) => resolveTopLevelAgentBodyMock(...(a as [])),
}));
// VAL-001: process-scoped OAuth singleton forwarded into ExternalMcpManager so
// its #getOAuthProvider becomes non-null for Pi models. The sentinel below is
// asserted to reach the manager constructor verbatim (same instance).
const oauthSingletonSentinel = { kind: 'oauth-singleton-sentinel' };
const getOAuthSingletonMock = vi.fn<(...a: unknown[]) => unknown>(() => oauthSingletonSentinel);
vi.mock('../../../../src-tauri/sidecar/engine/mcp-oauth/index.mjs', () => ({
  getOAuthSingleton: (...a: unknown[]) => getOAuthSingletonMock(...(a as [])),
}));
// Phase 5b: pi-mcp-proxy-translation reminder read. Mock node:fs's
// readFileSync (same module also exports existsSync used elsewhere in the
// SUT) so we can verify the reminder body reaches `personality`.
const readFileSyncMock = vi.fn<(...a: unknown[]) => string>();
const existsSyncMock = vi.fn<(...a: unknown[]) => boolean>(() => false);
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const actualWithDefault = actual as typeof actual & { default?: typeof actual };
  const fns = {
    readFileSync: (...a: unknown[]) => readFileSyncMock(...(a as [])),
    existsSync: (...a: unknown[]) => existsSyncMock(...(a as [])),
  };
  // node:fs is also default-imported by indirect dependencies (e.g.
  // graceful-fs); expose the same callable surface as default.
  return {
    ...actual,
    ...fns,
    default: { ...(actualWithDefault.default ?? actual), ...fns },
  };
});

// SUT
import {
  runPiEngine,
  runPiEngineCached,
  runPiEngineFresh,
  createPiEmit,
  // TASK-003 (F1): multimodal attachment pass-through + fail-loud backstop.
  normalizeContentBlocksForPi,
  resolvePiAttachments,
} from '../../../../src-tauri/sidecar/query/run-pi-engine.mjs';
import {
  buildPiSecurityFingerprint,
  PI_SECURITY_PROFILE_REVISION,
} from '../../../../src-tauri/sidecar/engine/pi-access-profile.mjs';
// Spec 5 (Step 4): the host's exact fingerprint derivation — used to
// fabricate cached metadata that matches (HIT) or drifts (typed reason).
import {
  computePiSessionFingerprints,
  runPiSession,
} from '../../../../src-tauri/sidecar/engine/pi-session-host.mjs';

const subagentWriterStub = { append: vi.fn(), kind: 'subagent-writer' };

const baseCtx = {
  id: 'req_1',
  command: { prompt: 'hi' },
  options: { conversationId: 'conv_x' },
  route: { engine: 'pi', provider: 'google', modelId: 'gemini-2.5-flash' },
  startTime: 0,
  effectiveCwd: '/work',
  runPolicyContext: {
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
  },
  orionDir: '/orion',
  orionHome: '/Users/example/Orion',
  cliConfigPath: '/tmp/cli.json',
  mcpConfig: { mcpServers: { someServer: { command: 'x' } } },
  subagentWriter: subagentWriterStub,
  webServersEnabled: [],
  activeMemoryBridges: new Map(),
  langfuseEnabled: false,
  startObs: vi.fn(),
};

const boundCanUseTool = vi.fn();
const basePerms = { boundCanUseTool, runPolicyContext: baseCtx.runPolicyContext };

const baseDeps = {
  setActiveQuery: vi.fn(),
  deleteActiveQuery: vi.fn(),
  generateTitle: vi.fn(),
  checkBalanceWarning: vi.fn(),
  getTurnCount: vi.fn(() => 1),
  getAndIncrementTurn: vi.fn(() => 1),
  trackModelSwitch: vi.fn(),
};

const piEmit = vi.fn();

function hostInput(
  ctx: Record<string, any>,
  entrypoint = 'chat',
  overrides: Record<string, unknown> = {},
) {
  return {
    entrypoint,
    command: ctx.command,
    route: ctx.route,
    runPolicyContext: ctx.runPolicyContext,
    cwd: ctx.effectiveCwd,
    sessionType: ctx.options?.sessionType,
    userAvailable: ctx.runPolicyContext?.userAvailable,
    conversationHistory: null,
    toolProfile: 'standard',
    packageProfile: 'standard',
    hookProfile: 'standard',
    deps: { ctx, perms: basePerms, engine: baseDeps, piEmit },
    ...overrides,
  };
}

async function mintActualLegacyReceipt(
  conversationId: string,
  legacySdkSessionId: string,
  turns: Array<{ role: 'user' | 'assistant'; content: string }>,
) {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  const os = await vi.importActual<typeof import('node:os')>('node:os');
  const path = await vi.importActual<typeof import('node:path')>('node:path');
  const appData = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'orion-bound-receipt-')),
  );
  try {
    const projectDir = path.join(
      appData,
      'sdk-sessions',
      conversationId,
      'projects',
      '-project',
    );
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, `${legacySdkSessionId}.jsonl`),
      `${turns
        .map((turn) =>
          JSON.stringify({
            type: turn.role,
            message: {
              role: turn.role,
              content: [{ type: 'text', text: turn.content }],
            },
          }),
        )
        .join('\n')}\n`,
    );
    if (typeof actualLegacyResolver.resolve !== 'function') {
      throw new Error('actual durable legacy resolver is unavailable');
    }
    const databasePath = path.join(
      appData,
      'profiles',
      'active-user',
      'orion.db',
    );
    return actualLegacyResolver.resolve({
      conversationId,
      sessionId: legacySdkSessionId,
      runtimeKind: 'unknown',
      runtimeSessionId: null,
      legacySdkSessionId,
      queryLegacySdkSessionId: legacySdkSessionId,
      dbPath: databasePath,
      appDataDir: appData,
      databaseFallback: {
        conversationId,
        identityStatus: 'authoritative',
        runtimeKind: 'unknown',
        sdkSessionId: legacySdkSessionId,
        sessionId: legacySdkSessionId,
        runtimeSessionId: null,
        legacySdkSessionId,
        databasePath,
        databaseStatus: 'unavailable',
        turns: [],
      },
    });
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
}

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  delete process.env.ORION_VAULT_ROOT;
  emitMock.mockReset();
  logMock.mockReset();
  getSessionMock.mockReset();
  removeSessionMock.mockReset();
  attachManagerMock.mockReset();
  externalMcpManagerCtorMock.mockReset();
  closeAllMock.mockReset();
  closeAllMock.mockResolvedValue(undefined);
  runPiAgentQueryMock.mockReset();
  runPiAgentQueryMock.mockResolvedValue({
    responseText: 'OK',
    sessionId: 'sid_pi',
  });
  buildPiCustomToolsMock.mockReset();
  buildPiCustomToolsMock.mockResolvedValue({
    tools: [
      { name: 'Bash', description: 'shell' },
      { name: 'spawn_subagent', description: 'spawn' },
    ],
    toolsRef: { current: null },
    sessionRef: { current: null },
    mcpToolDefs: {},
  });
  composePiToolMiddlewareMock.mockReset();
  composePiToolMiddlewareMock.mockResolvedValue([]);
  loadAgentCatalogMock.mockReset();
  loadAgentCatalogMock.mockReturnValue([]);
  registerAgentKeywordsMock.mockReset();
  loadFullSystemPromptMock.mockReset();
  loadFullSystemPromptMock.mockReturnValue('PERSONALITY');
  buildOrionSystemPromptMock.mockReset();
  buildOrionSystemPromptMock.mockReturnValue('ORION_SYSTEM_PROMPT');
  hasSessionFilesMock.mockReset();
  hasSessionFilesMock.mockReturnValue(true);
  probePiSessionMock.mockReset();
  probePiSessionMock.mockReturnValue({
    valid: true,
    runtimeSessionId: 'pi-probed-session',
  });
  getSessionDirMock.mockReset();
  getSessionDirMock.mockImplementation(
    (conversationId) => `/tmp/orion-test-pi-sessions/${conversationId}`,
  );
  hasContextMock.mockReset();
  hasContextMock.mockReturnValue(false);
  buildCrossEngineContextMock.mockReset();
  // _getContext default: empty (no turns).
  _getContextMock.mockReset();
  _getContextMock.mockReturnValue(null);
  resolveLegacyConversationHistoryMock.mockReset();
  resolveLegacyConversationHistoryMock.mockReturnValue({
    turns: [{ role: 'user', content: 'durable legacy turn' }],
    evidence: {
      sourceKind: 'database',
      turnCount: 1,
      turnsSha256: 'a'.repeat(64),
      aliases: [],
    },
  });
  // Continuity defaults: legacy fallback wins (no root wired).
  loadContinuityMock.mockReset();
  loadContinuityMock.mockResolvedValue(null);
  formatContinuityPromptMock.mockReset();
  formatContinuityPromptMock.mockReturnValue('');
  isEmptyContinuityMock.mockReset();
  isEmptyContinuityMock.mockReturnValue(true);
  boundCanUseTool.mockReset();
  baseDeps.setActiveQuery.mockReset();
  baseDeps.deleteActiveQuery.mockReset();
  baseDeps.trackModelSwitch.mockReset();
  piEmit.mockReset();
  resolveTopLevelAgentBodyMock.mockReset();
  readFileSyncMock.mockReset();
  getOAuthSingletonMock.mockReset();
  getOAuthSingletonMock.mockReturnValue(oauthSingletonSentinel);
});
afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

// ---------------------------------------------------------------------------
// 1. createPiEmit — modelChange interception
// ---------------------------------------------------------------------------
describe('createPiEmit (modelChange interception)', () => {
  it("forwards modelChange events with source !== 'initial' to trackModelSwitch", () => {
    const trackMock = vi.fn();
    const wrapped = createPiEmit(trackMock);
    wrapped({
      type: 'modelChange',
      source: 'switch_model',
      previousProvider: 'google',
      previousModelId: 'gemini-2.5-flash',
      provider: 'openai',
      modelId: 'gpt-5',
    });
    expect(trackMock).toHaveBeenCalledWith({
      fromProvider: 'google',
      fromModel: 'gemini-2.5-flash',
      toProvider: 'openai',
      toModel: 'gpt-5',
      source: 'switch_model',
    });
    expect(emitMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT call trackModelSwitch when source === 'initial'", () => {
    const trackMock = vi.fn();
    const wrapped = createPiEmit(trackMock);
    wrapped({
      type: 'modelChange',
      source: 'initial',
      provider: 'google',
      modelId: 'gemini-2.5-flash',
    });
    expect(trackMock).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledTimes(1);
  });

  it('forwards non-modelChange events untouched', () => {
    const trackMock = vi.fn();
    const wrapped = createPiEmit(trackMock);
    wrapped({ type: 'text', content: 'hello' });
    expect(trackMock).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledWith({ type: 'text', content: 'hello' });
  });
});

// ---------------------------------------------------------------------------
// 2. runPiEngineCached — D2 cache hit / miss / provider mismatch
// ---------------------------------------------------------------------------
describe('runPiEngineCached (D2 fast path)', () => {
  it('returns null when cache lookup misses', async () => {
    getSessionMock.mockReturnValue(null);
    const r = await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('evicts a legacy cache entry without immutable policy identity', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        runPolicyIdentity: null,
      },
    });
    expect(await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit)).toBeNull();
    // Spec 5: legacy/corrupt entries (no immutable policy identity → no
    // fingerprints) evict fail-closed.
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'fingerprint_missing');
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it.each([
    ['processGeneration', 2],
    ['accessMode', 'unrestricted'],
    ['workspaceRoot', '/other'],
    ['ruleRevision', 2],
    ['ruleGeneration', 'rules-2'],
    ['securityRevision', 99],
  ] as const)('evicts before dispatch when %s drifts', async (field, value) => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        runPolicyIdentity: RUN_POLICY_ID,
      },
    });
    const drifted = {
      ...baseCtx.runPolicyContext,
      [field]: value,
      policyIdentity: `drift-${field}`,
    };
    const ctx = { ...baseCtx, runPolicyContext: drifted };
    const perms = { ...basePerms, runPolicyContext: drifted };
    expect(await runPiEngineCached(ctx, perms, baseDeps, piEmit)).toBeNull();
    // Spec 5: authority drift is named by its first differing component.
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', expect.stringMatching(/^authority:/));
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('passes the exact immutable context on a valid cache hit', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        runPolicyIdentity: RUN_POLICY_ID,
      },
    });
    await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ runPolicyContext: baseCtx.runPolicyContext }),
    );
  });

  it('refreshes the cached turn binding only after policy identity validation', async () => {
    const oldEmit = vi.fn();
    const oldCanUseTool = vi.fn();
    const turnBinding = createMockPiTurnBinding({
      requestId: 'request-1',
      conversationId: 'conv_x',
      emit: oldEmit,
      canUseTool: oldCanUseTool,
      runPolicyContext: baseCtx.runPolicyContext,
      memoryInvoke: null,
      subagentWriter: null,
    });
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        runPolicyIdentity: RUN_POLICY_ID,
        turnBinding,
      },
    });

    await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);

    expect(turnBinding.getRequestId()).toBe(baseCtx.id);
    expect(turnBinding.getRunPolicyContext()).toBe(baseCtx.runPolicyContext);
    turnBinding.emit({ type: 'text', content: 'turn two' });
    await turnBinding.canUseTool('Bash', {}, {});
    expect(oldEmit).not.toHaveBeenCalled();
    expect(oldCanUseTool).not.toHaveBeenCalled();
    expect(piEmit).toHaveBeenCalledWith({ type: 'text', content: 'turn two' });
    expect(boundCanUseTool).toHaveBeenCalledWith('Bash', {}, {});
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ turnBinding, canUseTool: turnBinding.canUseTool }),
    );
  });

  it('evicts a cache entry without a genuine turn binding', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        runPolicyIdentity: RUN_POLICY_ID,
        turnBinding: null,
      },
    });

    expect(await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit)).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'turn_binding_missing');
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('rejects a permission bundle bound to a different context', async () => {
    getSessionMock.mockReturnValue(null);
    await expect(
      runPiEngineCached(
        baseCtx,
        { ...basePerms, runPolicyContext: { ...baseCtx.runPolicyContext } },
        baseDeps,
        piEmit,
      ),
    ).rejects.toThrow(/permission context/i);
  });

  it('invalidates and returns null on provider mismatch', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'openai', modelId: 'gpt-5' }, // ≠ route.provider
    });
    const r = await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    // Spec 5: provider drift names the first differing execution component
    // (modelId/orionModelId encode the provider difference too).
    expect(removeSessionMock).toHaveBeenCalledWith(
      'conv_x',
      expect.stringMatching(/^execution:(provider|modelId|orionModelId)$/),
    );
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  // The orion-anthropic context variant (bare vs [1m]) and claude model id
  // are frozen into the session at creation (descriptor clone: window +
  // anthropic-beta header) — toggling either must force the fresh path.
  it('invalidates on orion-anthropic wants1M toggle (bare -> [1m])', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
      },
    });
    const ctx = {
      ...baseCtx,
      route: {
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: true,
      },
    };
    expect(await runPiEngineCached(ctx, basePerms, baseDeps, piEmit)).toBeNull();
    // Spec 5: the context variant is the wants1M execution component.
    expect(removeSessionMock).toHaveBeenCalledWith(
      'conv_x',
      expect.stringMatching(/^execution:(wants1M|orionModelId)$/),
    );
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('invalidates on orion-anthropic claude model switch (same provider, different id)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'orion-anthropic',
        modelId: 'claude-sonnet-4-6',
        wants1M: false,
      },
    });
    const ctx = {
      ...baseCtx,
      route: {
        engine: 'pi',
        provider: 'orion-anthropic',
        modelId: 'claude-opus-4-8',
        wants1M: false,
      },
    };
    expect(await runPiEngineCached(ctx, basePerms, baseDeps, piEmit)).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith(
      'conv_x',
      expect.stringMatching(/^execution:(modelId|orionModelId)$/),
    );
  });

  it('does NOT apply the context-variant eviction to non-orion-anthropic providers (flag-off untouched)', async () => {
    // Legacy google metadata (no wants1M field) with an agent-binding
    // mismatch: the eviction reason must be the agent binding — never a
    // wants1M/context-variant component (route.wants1M is undefined on
    // flag-off routes → false both sides).
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        agentSlug: 'helper',
      },
    });
    expect(await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit)).toBeNull();
    expect(removeSessionMock).not.toHaveBeenCalledWith('conv_x', 'execution:wants1M');
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:agentSlug');
  });

  it.each([
    ['sandboxed', 'unrestricted'],
    ['unrestricted', 'sandboxed'],
  ] as const)(
    'invalidates cached wrappers when access mode changes %s -> %s',
    async (cachedMode, requestedMode) => {
      getSessionMock.mockReturnValue({
        session: { kind: 'cached' },
        metadata: {
          provider: 'google',
          modelId: 'gemini-2.5-flash',
          accessMode: cachedMode,
          securityProfileRevision: PI_SECURITY_PROFILE_REVISION,
        },
      });
      // Spec 5: access mode is an AUTHORITY component sourced from the
      // trusted RunPolicyContext (options.accessMode is no longer an
      // eviction input) — drift the policy itself.
      const drifted = { ...baseCtx.runPolicyContext, accessMode: requestedMode };
      const ctx = { ...baseCtx, runPolicyContext: drifted };
      const perms = { ...basePerms, runPolicyContext: drifted };

      expect(await runPiEngineCached(ctx, perms, baseDeps, piEmit)).toBeNull();
      expect(removeSessionMock).toHaveBeenCalledWith(
        'conv_x',
        expect.stringMatching(/^authority:(accessMode|activeRulesDigest)$/),
      );
      expect(runPiAgentQueryMock).not.toHaveBeenCalled();
    },
  );

  it('invalidates a cached session when the security profile revision changes', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        accessMode: 'sandboxed',
        securityProfileRevision: 0,
      },
    });

    expect(await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit)).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'authority:securityProfileRevision');
  });

  it.each([
    {
      label: 'rule revocation',
      cached: {
        projectPath: '/work',
        effectiveCwd: '/work',
        activeRules: [
          {
            toolKey: 'builtin::Bash',
            decision: 'allow',
            scopeKind: 'project',
            projectPath: '/work',
          },
        ],
      },
      requested: { projectPath: '/work', effectiveCwd: '/work', activeRules: [] },
    },
  ])('invalidates captured authorization state on $label', async ({ cached, requested }) => {
    // Spec 5: rules ride the trusted RunPolicyContext (activeRules), whose
    // digest is an authority component. Fabricate a cached entry created
    // under the RULES-BEARING policy, then arrive with the revoked set.
    const rulesPolicy = { ...baseCtx.runPolicyContext, activeRules: cached.activeRules };
    const fp = computePiSessionFingerprints(
      { ...baseCtx, runPolicyContext: rulesPolicy },
      { boundCanUseTool, runPolicyContext: rulesPolicy },
    );
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        accessMode: 'sandboxed',
        securityProfileRevision: PI_SECURITY_PROFILE_REVISION,
        authorityFingerprint: fp.authority.fingerprint,
        executionFingerprint: fp.execution.fingerprint,
        fingerprintComponents: {
          authority: fp.authority.components,
          execution: fp.execution.components,
        },
      },
    });
    const revokedPolicy = { ...baseCtx.runPolicyContext, activeRules: requested.activeRules };
    const ctx = { ...baseCtx, runPolicyContext: revokedPolicy };
    const perms = { ...basePerms, runPolicyContext: revokedPolicy };
    expect(await runPiEngineCached(ctx, perms, baseDeps, piEmit)).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'authority:activeRulesDigest');
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it.each(['/other', '/work/subdir'])(
    'rejects legacy effectiveCwd scalar %s when authority remains bound to /work',
    async (effectiveCwd) => {
      await expect(
        runPiEngineCached({ ...baseCtx, effectiveCwd }, basePerms, baseDeps, piEmit),
      ).rejects.toThrow(/execution cwd/i);
      expect(runPiAgentQueryMock).not.toHaveBeenCalled();
    },
  );

  // Stage C (PLAN-agent-picker-selection-fix): agent-binding changes evict the
  // cached session so the fresh path re-runs VAL-A5 with the new binding.
  it('invalidates and returns null when an agent is bound mid-conversation (null -> slug)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      // Pre-existing cache entry without agentSlug (undefined → null-normalized).
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const ctx = {
      ...baseCtx,
      options: { ...baseCtx.options, agentSlug: 'librarian' },
    };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:agentSlug');
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('invalidates when the bound agent changes (slug -> different slug)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        agentSlug: 'librarian',
      },
    });
    const ctx = {
      ...baseCtx,
      options: { ...baseCtx.options, agentSlug: 'architect' },
    };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:agentSlug');
  });

  it('invalidates when the binding is cleared (slug -> null)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        agentSlug: 'librarian',
      },
    });
    const r = await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:agentSlug');
  });

  it('does NOT invalidate when the binding is unchanged', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached', id: 'abc' },
      metadata: {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        agentSlug: 'librarian',
      },
    });
    const ctx = {
      ...baseCtx,
      options: { ...baseCtx.options, agentSlug: 'librarian' },
    };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(removeSessionMock).not.toHaveBeenCalled();
    expect(r).toEqual({
      result: { responseText: 'OK', sessionId: 'sid_pi' },
    });
  });

  it('returns { result } on cache hit; runPiAgentQuery sees existingSession + isContinue=true', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached', id: 'abc' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const r = await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    expect(r).toEqual({
      result: { responseText: 'OK', sessionId: 'sid_pi' },
    });
    expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.existingSession).toEqual({ kind: 'cached', id: 'abc' });
    expect(call.isContinue).toBe(true);
    // Skips the fresh-setup helpers entirely.
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();
    expect(composePiToolMiddlewareMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3. D4 — boundCanUseTool reaches runPiAgentQuery (cached + fresh)
// ---------------------------------------------------------------------------
describe('runPiEngine (D4 boundCanUseTool dispatch)', () => {
  it('cached path passes the stable turn-bound canUseTool delegate', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.canUseTool).toBe((call.turnBinding as Record<string, any>).canUseTool);
    expect(call.runPolicyContext).toBe(baseCtx.runPolicyContext);
  });

  it('fresh path passes the stable turn-bound canUseTool delegate', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.canUseTool).toBe((call.turnBinding as Record<string, any>).canUseTool);
    expect(call.runPolicyContext).toBe(baseCtx.runPolicyContext);
    expect(buildPiCustomToolsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runPolicyContext: baseCtx.runPolicyContext,
        emit: expect.any(Function),
        canUseTool: expect.any(Function),
        getRequestId: expect.any(Function),
        getRunPolicyContext: expect.any(Function),
      }),
    );
    const lifecycleTurnBinding = call.turnBinding as Record<string, any>;
    expect(lifecycleTurnBinding.getRequestId()).toBe(baseCtx.id);
    expect(call.canUseTool).toBe(lifecycleTurnBinding.canUseTool);
  });

  it("Pi keeps boundCanUseTool even with permissionMode='bypassPermissions'", async () => {
    await runPiEngineFresh(
      { ...baseCtx, options: { ...baseCtx.options, permissionMode: 'bypassPermissions' } },
      basePerms,
      baseDeps,
      piEmit,
    );
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.canUseTool).toBe((call.turnBinding as Record<string, any>).canUseTool);
  });

  it('cached path refreshes the current media creds path on the reused turn binding', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const ctx = { ...baseCtx, mediaCredsPath: '/tmp/media-turn-2.json' };

    await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);

    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(call.turnBinding.getMediaCredsPath()).toBe('/tmp/media-turn-2.json');
  });

  it('fresh path threads the current media creds getter into middleware and lifecycle', async () => {
    const ctx = { ...baseCtx, mediaCredsPath: '/tmp/media-turn-1.json' };

    await runPiEngineFresh(ctx, basePerms, baseDeps, piEmit);

    const middlewareArgs = composePiToolMiddlewareMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(middlewareArgs.getMediaCredsPath()).toBe('/tmp/media-turn-1.json');
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(call.turnBinding.getMediaCredsPath()).toBe('/tmp/media-turn-1.json');
  });
});

describe('runPiEngineFresh — user-skills path parity (2026-06-16 fix)', () => {
  it('threads the canonical {vault}/.orion/skills dir into skillsPaths, NOT bare {vault}/skills', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    const skillsPaths = call.skillsPaths as string[];
    // baseCtx.orionHome = "/Users/example/Orion" → user skills at {vault}/.orion/skills,
    // matching the Claude engine + Studio + every real vault on disk.
    expect(skillsPaths).toContain('/Users/example/Orion/.orion/skills');
    // Regression: the old bare {vault}/skills/ is always empty — user skills never
    // loaded on Pi. It must NOT be the user-skills root.
    expect(skillsPaths).not.toContain('/Users/example/Orion/skills');
    // The bundled skills root (prompts/skills) is still present.
    expect(skillsPaths).toContain('/orion/prompts/skills');
  });

  it('passes the same canonical skillsPaths to spawn_subagent tool construction', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    const queryCall = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    const toolCall = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(toolCall.skillsPaths).toEqual(queryCall.skillsPaths);
    expect(toolCall.skillsPaths).toContain('/Users/example/Orion/.orion/skills');
    expect(toolCall.skillsPaths).not.toContain('/Users/example/Orion/skills');
  });
});

describe('runPiEngineFresh — Pi agent keyword registration', () => {
  it('registers vault agent slug and display name from the Pi-native layered catalog', async () => {
    process.env.ORION_VAULT_ROOT = '/Users/example/Orion';
    existsSyncMock.mockImplementation((path: unknown) => path === '/Users/example/Orion/agents');
    loadAgentCatalogMock.mockReturnValue([
      {
        slug: 'vault-helper',
        name: 'Vault Helper',
        sourceLayer: 'vault',
      },
    ]);

    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);

    expect(loadAgentCatalogMock).toHaveBeenCalledWith('/orion/prompts/agents', {
      additionalAgentsDirs: ['/Users/example/Orion/agents'],
    });
    expect(registerAgentKeywordsMock).toHaveBeenCalledWith([
      'vault-helper',
      'Vault Helper',
    ]);
  });
});

// ---------------------------------------------------------------------------
// 4. D5 (amended by P2.2/G5) — fresh path keeps per-turn closeAll-in-finally;
//    cached path builds NO per-turn manager (session-scoped, owned by the
//    pi-live-session-cache and closed on eviction).
// ---------------------------------------------------------------------------
describe('runPiEngine (D5/P2.2 manager lifetime)', () => {
  it('cached path builds NO per-turn manager and never calls closeAll (P2.2 G5)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const r = await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    expect(r).toEqual({ result: { responseText: 'OK', sessionId: 'sid_pi' } });
    expect(externalMcpManagerCtorMock).not.toHaveBeenCalled();
    expect(closeAllMock).not.toHaveBeenCalled();
  });

  it('cached path propagates a runPiAgentQuery throw with no manager cleanup (none was built)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    runPiAgentQueryMock.mockRejectedValueOnce(new Error('boom'));
    await expect(runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit)).rejects.toThrow('boom');
    expect(externalMcpManagerCtorMock).not.toHaveBeenCalled();
    expect(closeAllMock).not.toHaveBeenCalled();
  });

  it('fresh path runs closeAll even when runPiAgentQuery throws', async () => {
    runPiAgentQueryMock.mockRejectedValueOnce(new Error('boom-fresh'));
    await expect(runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit)).rejects.toThrow(
      'boom-fresh',
    );
    expect(closeAllMock).toHaveBeenCalledTimes(1);
  });

  it('fresh path SKIPS closeAll when no MCP servers are configured', async () => {
    const noMcpCtx = { ...baseCtx, mcpConfig: { mcpServers: {} } };
    await runPiEngineFresh(noMcpCtx, basePerms, baseDeps, piEmit);
    expect(closeAllMock).not.toHaveBeenCalled();
    expect(externalMcpManagerCtorMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 5. D3 — subagentWriter forwarded into buildPiCustomTools (NOT recreated)
// ---------------------------------------------------------------------------
describe('runPiEngineFresh (D3 subagentWriter forwarded)', () => {
  it('buildPiCustomTools receives the same subagentWriter instance', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    const call = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.subagentWriter).toBe(subagentWriterStub);
  });

  it('builds null-safe custom tool docs for the Pi system prompt', async () => {
    buildPiCustomToolsMock.mockResolvedValueOnce({
      tools: [
        null,
        { name: 'knowledge_search', description: 'Search memory' },
        { description: undefined },
      ],
      toolsRef: { current: null },
      sessionRef: { current: null },
      mcpToolDefs: {},
    });

    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);

    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.customToolDocs).toEqual([
      { name: 'knowledge_search', description: 'Search memory' },
      { name: '<unnamed>', description: '' },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 6. runPiEngine top-level dispatcher
// ---------------------------------------------------------------------------
describe('runPiEngine (top-level dispatcher)', () => {
  it('uses cached path when cache hit, returning the result directly', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const r = await runPiEngine(baseCtx, basePerms, baseDeps);
    expect(r).toEqual({ responseText: 'OK', sessionId: 'sid_pi' });
    // Fresh-setup helpers NOT called.
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();
    expect(composePiToolMiddlewareMock).not.toHaveBeenCalled();
  });

  it('falls through to fresh path on cache miss', async () => {
    getSessionMock.mockReturnValue(null);
    const r = await runPiEngine(baseCtx, basePerms, baseDeps);
    expect(r).toEqual({ responseText: 'OK', sessionId: 'sid_pi' });
    expect(buildPiCustomToolsMock).toHaveBeenCalledTimes(1);
    expect(composePiToolMiddlewareMock).toHaveBeenCalledTimes(1);
  });

  it('falls through to fresh path on provider mismatch', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'openai', modelId: 'gpt-5' },
    });
    await runPiEngine(baseCtx, basePerms, baseDeps);
    expect(buildPiCustomToolsMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// VAL-A5 — agentSlug → resolveTopLevelAgentBody → buildOrionSystemPrompt
// ---------------------------------------------------------------------------
describe('runPiEngineFresh (VAL-A5 agentSlug wiring)', () => {
  it('does NOT call resolveTopLevelAgentBody when ctx.options.agentSlug is unset', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    expect(resolveTopLevelAgentBodyMock).not.toHaveBeenCalled();
    // buildOrionSystemPrompt called with agentBody: null (back-compat).
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.agentBody).toBeNull();
  });

  it('resolves agentSlug and threads body to buildOrionSystemPrompt({agentBody})', async () => {
    resolveTopLevelAgentBodyMock.mockReturnValue({
      slug: 'orion',
      body: 'PI_AGENT_BODY_TOKEN_VAL_A5',
      sourceLayer: 'builtin',
      soulMemoryTokens: 555,
    });
    await runPiEngineFresh(
      {
        ...baseCtx,
        options: { ...baseCtx.options, agentSlug: 'orion' },
      },
      basePerms,
      baseDeps,
      piEmit,
    );
    expect(resolveTopLevelAgentBodyMock).toHaveBeenCalled();
    expect(resolveTopLevelAgentBodyMock.mock.calls[0]?.[0]).toBe('orion');
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.agentBody).toBe('PI_AGENT_BODY_TOKEN_VAL_A5');
  });

  it('unresolved agentSlug → agentBody=null + warn log; back-compat preserved', async () => {
    resolveTopLevelAgentBodyMock.mockReturnValue(null);
    await runPiEngineFresh(
      {
        ...baseCtx,
        options: { ...baseCtx.options, agentSlug: 'no-such-pi-agent' },
      },
      basePerms,
      baseDeps,
      piEmit,
    );
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.agentBody).toBeNull();
    expect(logMock.mock.calls.some((c) => String(c[0]).includes('[VAL-A5][pi] WARN'))).toBe(true);
  });

  // Stage D (PLAN-agent-picker-selection-fix): bind outcomes surface via the
  // agentBindResult event — dual-engine parity with the Claude path.
  it('emits agentBindResult resolved=true on successful bind', async () => {
    resolveTopLevelAgentBodyMock.mockReturnValue({
      slug: 'librarian',
      body: 'BODY',
      sourceLayer: 'builtin',
      soulMemoryTokens: 1,
    });
    await runPiEngineFresh(
      {
        ...baseCtx,
        options: { ...baseCtx.options, agentSlug: 'librarian' },
      },
      basePerms,
      baseDeps,
      piEmit,
    );
    expect(piEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'agentBindResult',
        agentSlug: 'librarian',
        resolved: true,
        sourceLayer: 'builtin',
        reason: null,
      }),
    );
  });

  it('emits agentBindResult resolved=false with reason on unresolved slug', async () => {
    resolveTopLevelAgentBodyMock.mockReturnValue(null);
    await runPiEngineFresh(
      {
        ...baseCtx,
        options: { ...baseCtx.options, agentSlug: 'no-such-pi-agent' },
      },
      basePerms,
      baseDeps,
      piEmit,
    );
    expect(piEmit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'agentBindResult',
        agentSlug: 'no-such-pi-agent',
        resolved: false,
        sourceLayer: null,
        reason: expect.stringContaining('not found in builtin layer'),
      }),
    );
  });

  it('does NOT emit agentBindResult when agentSlug is unset', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    expect(
      piEmit.mock.calls.some(
        (c: unknown[]) => (c[0] as Record<string, unknown>)?.type === 'agentBindResult',
      ),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Phase 5b — proxyInternalMcp gates internal-MCP proxy + reminder injection
// ---------------------------------------------------------------------------
describe('runPiEngineFresh (Phase 5b internal-MCP proxy gating)', () => {
  it('non-OpenAI route (google) → proxyInternalMcp=false; no reminder; no internalToolCatalog', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    // buildPiCustomTools receives proxyInternalMcp=false
    const buildToolsArg = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(buildToolsArg.proxyInternalMcp).toBe(false);
    // buildOrionSystemPrompt receives hasInternalProxy=false +
    // internalToolCatalog=undefined
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.hasInternalProxy).toBe(false);
    expect(promptArg.internalToolCatalog).toBeUndefined();
    // Reminder readFileSync NOT called (the M17 prompt-digest pass may read
    // OTHER files, e.g. generated/manifest.sha256 — filter to the reminder).
    const reminderReads = readFileSyncMock.mock.calls.filter((c) =>
      String(c[0]).includes('pi-mcp-proxy-translation'),
    );
    expect(reminderReads).toHaveLength(0);
  });

  it('OpenAI Responses-API route (openai) → proxyInternalMcp=true; reminder injected; catalog surfaced', async () => {
    readFileSyncMock.mockReturnValue('PI_MCP_PROXY_TRANSLATION_REMINDER_BODY');
    const mcpDefs = { some: 'catalog' };
    buildPiCustomToolsMock.mockResolvedValue({
      tools: [{ name: 'Bash', description: 'shell' }],
      toolsRef: { current: null },
      sessionRef: { current: null },
      mcpToolDefs: mcpDefs,
    });
    await runPiEngineFresh(
      {
        ...baseCtx,
        route: { engine: 'pi', provider: 'openai', modelId: 'gpt-5' },
      },
      basePerms,
      baseDeps,
      piEmit,
    );
    const buildToolsArg = buildPiCustomToolsMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(buildToolsArg.proxyInternalMcp).toBe(true);
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.hasInternalProxy).toBe(true);
    expect(promptArg.internalToolCatalog).toBe(mcpDefs);
    // Personality gained the reminder body.
    expect(promptArg.personality as string).toContain('PI_MCP_PROXY_TRANSLATION_REMINDER_BODY');
    // The reminder is read on the real assembly AND on the M17 digest pass.
    const reminderReads = readFileSyncMock.mock.calls.filter((c) =>
      String(c[0]).includes('pi-mcp-proxy-translation'),
    );
    expect(reminderReads.length).toBeGreaterThanOrEqual(1);
  });

  it('missing pi-mcp-proxy-translation.md is non-fatal (warn log, no throw)', async () => {
    readFileSyncMock.mockImplementation(() => {
      throw new Error('ENOENT: reminder file gone');
    });
    await expect(
      runPiEngineFresh(
        {
          ...baseCtx,
          route: { engine: 'pi', provider: 'openai', modelId: 'gpt-5' },
        },
        basePerms,
        baseDeps,
        piEmit,
      ),
    ).resolves.toBeDefined();
    expect(
      logMock.mock.calls.some((c) =>
        String(c[0]).includes('pi-mcp-proxy-translation reminder unavailable'),
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #540: direct fresh-host durable legacy history
// ---------------------------------------------------------------------------
describe('runPiEngineFresh (durable legacy history fallback)', () => {
  it('rejects a genuine receipt bound to another conversation and legacy id', async () => {
    const receiptATurns = [
      { role: 'user' as const, content: 'receipt A must never render for B' },
      { role: 'assistant' as const, content: 'receipt A answer' },
    ];
    const receiptA = (await mintActualLegacyReceipt(
      'conv_bound_host_a',
      'sdk-bound-host-a',
      receiptATurns,
    )) as any;
    const durableBTurns = [
      { role: 'user', content: 'durable B question' },
      { role: 'assistant', content: 'durable B answer' },
    ];
    hasSessionFilesMock.mockReturnValue(false);
    resolveLegacyConversationHistoryMock.mockReturnValue({
      turns: durableBTurns,
      evidence: {
        sourceKind: 'database',
        turnCount: 2,
        turnsSha256: createHash('sha256')
          .update(JSON.stringify(durableBTurns))
          .digest('hex'),
        aliases: [],
      },
    });
    buildCrossEngineContextMock.mockImplementation((...args: unknown[]) => {
      const turns = args[0] as Array<{ content?: string }>;
      return `BOUND_RENDER:${turns.map((turn) => turn.content).join('|')}`;
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        conversationId: 'conv_bound_host_b',
        sessionId: 'sdk-bound-host-b',
        runtimeSessionId: 'pi-bound-host-b',
      },
    };

    await runPiSession(
      hostInput(ctx, 'chat', {
        conversationHistory: receiptA.turns,
        legacyHistoryResolution: receiptA,
      }),
    );

    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv_bound_host_b',
        sessionId: 'sdk-bound-host-b',
        runtimeKind: 'unknown',
        runtimeSessionId: 'pi-bound-host-b',
        legacySdkSessionId: 'sdk-bound-host-b',
        queryLegacySdkSessionId: null,
        dbPath: undefined,
      }),
    );
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationHistory: durableBTurns }),
    );
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    expect(promptArg.crossEngineContext).toBe(
      'BOUND_RENDER:durable B question|durable B answer',
    );
    expect(String(promptArg.crossEngineContext)).not.toContain('receipt A');
  });

  it('accepts a matching genuine receipt once, then resolves durably on replay', async () => {
    const receiptTurns = [
      { role: 'user' as const, content: 'one-shot receipt question' },
      { role: 'assistant' as const, content: 'one-shot receipt answer' },
    ];
    const receipt = (await mintActualLegacyReceipt(
      'conv_one_shot_host',
      'sdk-one-shot-host',
      receiptTurns,
    )) as any;
    const replayResolvedTurns = [
      { role: 'user', content: 'fresh replay resolution' },
      { role: 'assistant', content: 'fresh replay answer' },
    ];
    hasSessionFilesMock.mockReturnValue(false);
    resolveLegacyConversationHistoryMock.mockReturnValue({
      turns: replayResolvedTurns,
      evidence: {
        sourceKind: 'database',
        turnCount: 2,
        turnsSha256: createHash('sha256')
          .update(JSON.stringify(replayResolvedTurns))
          .digest('hex'),
        aliases: [],
      },
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        conversationId: 'conv_one_shot_host',
        sessionId: 'sdk-one-shot-host',
        runtimeSessionId: 'pi-one-shot-host',
      },
    };
    const input = hostInput(ctx, 'chat', {
      conversationHistory: receipt.turns,
      legacyHistoryResolution: receipt,
    });

    await runPiSession(input);
    expect(resolveLegacyConversationHistoryMock).not.toHaveBeenCalled();
    expect(runPiAgentQueryMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ conversationHistory: receipt.turns }),
    );

    await runPiSession(input);
    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledTimes(1);
    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv_one_shot_host',
        sessionId: 'sdk-one-shot-host',
        runtimeKind: 'legacy',
        runtimeSessionId: 'pi-one-shot-host',
        legacySdkSessionId: 'sdk-one-shot-host',
        queryLegacySdkSessionId: 'sdk-one-shot-host',
        dbPath: undefined,
      }),
    );
    expect(runPiAgentQueryMock.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ conversationHistory: replayResolvedTurns }),
    );
  });

  it('carries one genuine durable receipt adapter-to-host and emits one matching telemetry event', async () => {
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    const os = await vi.importActual<typeof import('node:os')>('node:os');
    const path = await vi.importActual<typeof import('node:path')>('node:path');
    const appData = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'orion-adapter-host-receipt-')),
    );
    try {
      const conversationId = 'conv_adapter_host_receipt';
      const legacySdkSessionId = 'sdk-adapter-host-receipt';
      const projectDir = path.join(
        appData,
        'sdk-sessions',
        conversationId,
        'projects',
        '-project',
      );
      fs.mkdirSync(projectDir, { recursive: true });
      const durableTurns = [
        { role: 'user', content: 'adapter host question' },
        { role: 'assistant', content: 'adapter host answer' },
      ];
      const transcript = [
        {
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'text', text: durableTurns[0].content }],
          },
        },
        {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: durableTurns[1].content }],
          },
        },
      ];
      fs.writeFileSync(
        path.join(projectDir, `${legacySdkSessionId}.jsonl`),
        `${transcript.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
      );
      process.env.ORION_APP_DATA_DIR = appData;
      process.env.ORION_DB_PATH = path.join(appData, 'profiles', 'active-user', 'orion.db');
      hasSessionFilesMock.mockReturnValue(false);
      probePiSessionMock.mockReturnValue({
        valid: true,
        runtimeSessionId: 'pi-adapter-host-receipt',
      });
      expect(typeof actualLegacyResolver.resolve).toBe('function');
      resolveLegacyConversationHistoryMock.mockImplementation((params) =>
        actualLegacyResolver.resolve!(params as Record<string, unknown>),
      );
      buildCrossEngineContextMock.mockImplementation((...args: unknown[]) => {
        const turns = args[0] as Array<{ content?: string }>;
        return `ACTUAL_DURABLE_RENDER:${turns.map((turn) => turn.content).join('|')}`;
      });
      const ctx = {
        ...baseCtx,
        id: 'request-adapter-host-receipt',
        options: {
          ...baseCtx.options,
          conversationId,
          sessionId: legacySdkSessionId,
          legacySdkSessionId,
          legacyHistoryFallback: {
            conversationId,
            identityStatus: 'authoritative',
            runtimeKind: 'unknown',
            sdkSessionId: legacySdkSessionId,
            sessionId: legacySdkSessionId,
            runtimeSessionId: null,
            legacySdkSessionId,
            databasePath: process.env.ORION_DB_PATH,
            databaseStatus: 'unavailable',
            turns: [],
          },
        },
      };

      await runPiEngine(ctx, basePerms, baseDeps);

      expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledTimes(1);
      expect(runPiAgentQueryMock).toHaveBeenCalledWith(
        expect.objectContaining({ conversationHistory: durableTurns }),
      );
      const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<
        string,
        unknown
      >;
      expect(promptArg.crossEngineContext).toBe(
        'ACTUAL_DURABLE_RENDER:adapter host question|adapter host answer',
      );

      const telemetryEvents = emitMock.mock.calls
        .map(([event]) => event)
        .filter(
          (event) => event?.type === 'telemetry' && event?.event === 'legacyHistoryResolved',
        );
      expect(telemetryEvents).toEqual([
        {
          type: 'telemetry',
          event: 'legacyHistoryResolved',
          sourceKind: 'device-jsonl',
          turnCount: 2,
          turnsSha256: createHash('sha256')
            .update(JSON.stringify(durableTurns))
            .digest('hex'),
          aliases: [],
        },
      ]);
      expect(JSON.stringify(telemetryEvents)).not.toContain('adapter host question');
      expect(JSON.stringify(telemetryEvents)).not.toContain(appData);
      expect(JSON.stringify(telemetryEvents)).not.toContain(conversationId);
      expect(JSON.stringify(telemetryEvents)).not.toContain(legacySdkSessionId);
    } finally {
      fs.rmSync(appData, { recursive: true, force: true });
    }
  });

  it('uses the shared durable resolver for an explicit legacy identity instead of cache', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    hasContextMock.mockReturnValue(true);
    _getContextMock.mockReturnValue({
      turns: [{ role: 'user', content: 'poisoned cache turn' }],
    });
    const durableTurns = [
      { role: 'user', content: 'durable question' },
      { role: 'assistant', content: 'durable answer' },
    ];
    const durableDigest = createHash('sha256')
      .update(JSON.stringify(durableTurns))
      .digest('hex');
    resolveLegacyConversationHistoryMock.mockReturnValue({
      turns: durableTurns,
      evidence: {
        sourceKind: 'profile-jsonl',
        turnCount: 2,
        turnsSha256: durableDigest,
        aliases: [],
      },
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        legacySdkSessionId: 'sdk-host-legacy',
      },
    };

    await runPiEngineFresh(ctx, basePerms, baseDeps, piEmit);

    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv_x',
        sessionId: null,
        runtimeKind: 'unknown',
        runtimeSessionId: null,
        legacySdkSessionId: 'sdk-host-legacy',
        queryLegacySdkSessionId: 'sdk-host-legacy',
        dbPath: undefined,
      }),
    );
    expect(_getContextMock).not.toHaveBeenCalled();
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationHistory: durableTurns }),
    );
    expect(piEmit).toHaveBeenCalledWith({
      type: 'telemetry',
      event: 'legacyHistoryResolved',
      sourceKind: 'profile-jsonl',
      turnCount: 2,
      turnsSha256: durableDigest,
      aliases: [],
    });
    const telemetryEvents = piEmit.mock.calls
      .map(([event]) => event)
      .filter(
        (event) => event?.type === 'telemetry' && event?.event === 'legacyHistoryResolved',
      );
    expect(telemetryEvents).toHaveLength(1);
    expect(JSON.stringify(piEmit.mock.calls)).not.toContain('durable question');
    expect(JSON.stringify(piEmit.mock.calls)).not.toContain('/work');
    expect(JSON.stringify(piEmit.mock.calls)).not.toContain('sdk-host-legacy');
    expect(JSON.stringify(piEmit.mock.calls)).not.toContain('conv_x');
    expect(piEmit.mock.invocationCallOrder[0]).toBeLessThan(
      runPiAgentQueryMock.mock.invocationCallOrder[0],
    );
  });

  it('chat provenance requires durable recovery even when the conversation id starts with bot_', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    const durableTurns = [
      { role: 'user', content: 'authoritative bot-prefix question' },
      { role: 'assistant', content: 'authoritative bot-prefix answer' },
    ];
    resolveLegacyConversationHistoryMock.mockReturnValue({
      turns: durableTurns,
      evidence: {
        sourceKind: 'database',
        turnCount: 2,
        turnsSha256: 'b'.repeat(64),
        aliases: [],
      },
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        conversationId: 'bot_telegram_raw_chat',
        // This deliberately exercises runPiEngine's already-classified
        // adapter branch: the host remains the final fail-closed seam.
        runtimeKind: 'pi',
        sessionId: 'sdk-contradictory-bot-prefix',
        runtimeSessionId: null,
      },
    };

    await runPiEngine(ctx, basePerms, baseDeps);

    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'bot_telegram_raw_chat',
        runtimeKind: 'pi',
        legacySdkSessionId: 'sdk-contradictory-bot-prefix',
      }),
    );
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationHistory: durableTurns }),
    );
    expect(ctx.options.runtimeKind).toBe('legacy');
    expect(
      (
        ctx.options as typeof ctx.options & {
          legacySdkSessionId?: string;
        }
      ).legacySdkSessionId,
    ).toBe('sdk-contradictory-bot-prefix');
  });

  it('adapter fails closed on an ordinary resolver Error once legacy identity is recognized', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    probePiSessionMock.mockReturnValue({
      valid: false,
      runtimeSessionId: null,
      matchesCandidate: null,
    });
    resolveLegacyConversationHistoryMock.mockImplementation(() => {
      throw new Error('ordinary adapter recovery failure');
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        conversationId: 'conv_adapter_plain_error',
        sessionId: 'sdk-adapter-plain-error',
        runtimeKind: 'unknown',
        runtimeSessionId: null,
      },
    };

    await expect(runPiEngine(ctx, basePerms, baseDeps)).rejects.toThrow(
      'ordinary adapter recovery failure',
    );
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('host fails closed on an ordinary resolver Error once legacy identity is recognized', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    resolveLegacyConversationHistoryMock.mockImplementation(() => {
      throw new Error('ordinary host recovery failure');
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        conversationId: 'conv_host_plain_error',
        sessionId: 'sdk-host-plain-error',
        runtimeKind: 'legacy',
        runtimeSessionId: null,
        legacySdkSessionId: 'sdk-host-plain-error',
      },
    };

    await expect(runPiSession(hostInput(ctx, 'chat'))).rejects.toThrow(
      'ordinary host recovery failure',
    );
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it.each([
    ['cron', 'cron_release_probe', 'cron'],
    ['autopilot', 'autopilot_release_probe', 'cron'],
    ['subagent', 'subagent_release_probe', 'subagent'],
    ['ccw', 'ccw_release_probe', undefined],
  ] as const)(
    'keeps the trusted Pi-only %s entrypoint out of interactive legacy recovery',
    async (entrypoint, conversationId, sessionType) => {
      hasSessionFilesMock.mockReturnValue(false);
      resolveLegacyConversationHistoryMock.mockImplementation(() => {
        throw Object.assign(new Error('namespaced history must not resolve'), {
          code: 'LEGACY_HISTORY_UNAVAILABLE',
        });
      });
      const ctx = {
        ...baseCtx,
        id: `request-${entrypoint}`,
        options: {
          ...baseCtx.options,
          conversationId,
          sessionId: conversationId,
          ...(sessionType ? { sessionType } : {}),
          ...(sessionType === 'subagent'
            ? { childBaseTools: [], childCustomTools: [] }
            : {}),
        },
      };

      await expect(
        runPiSession(hostInput(ctx, entrypoint, { packageProfile: 'none' })),
      ).resolves.toMatchObject({ responseText: 'OK' });

      expect(resolveLegacyConversationHistoryMock).not.toHaveBeenCalled();
      expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a fabricated direct bot entrypoint because real bots enter through serialized chat queries', async () => {
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        conversationId: 'bot_release_probe',
      },
    };

    await expect(runPiSession(hostInput(ctx, 'bot'))).rejects.toThrow(
      /unsupported in-process entrypoint provenance/i,
    );
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('rejects caller cache and a forged receipt as proof, then seeds the host from durable history', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    const cacheTurns = [{ role: 'user', content: 'caller cache must not seed' }];
    const durableTurns = [
      { role: 'user', content: 'durable receipt question' },
      { role: 'assistant', content: 'durable receipt answer' },
    ];
    resolveLegacyConversationHistoryMock.mockReturnValue({
      turns: durableTurns,
      evidence: {
        sourceKind: 'database',
        turnCount: 2,
        turnsSha256: createHash('sha256').update(JSON.stringify(durableTurns)).digest('hex'),
        aliases: [],
      },
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        runtimeKind: 'legacy',
        runtimeSessionId: 'runtime-host-forged',
      },
    };
    const forgedReceipt = {
      turns: cacheTurns,
      evidence: {
        sourceKind: 'profile-jsonl',
        turnCount: 1,
        turnsSha256: 'f'.repeat(64),
        aliases: [],
      },
    };

    await runPiSession(
      hostInput(ctx, 'chat', {
        conversationHistory: cacheTurns,
        legacyHistoryResolution: forgedReceipt,
      }),
    );

    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv_x',
        sessionId: null,
        runtimeKind: 'legacy',
        runtimeSessionId: 'runtime-host-forged',
        legacySdkSessionId: null,
        queryLegacySdkSessionId: null,
        dbPath: undefined,
      }),
    );
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationHistory: durableTurns }),
    );
  });

  it('uses durable legacy turns in the actual system preamble even when structured continuity exists', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    const durableTurns = [
      { role: 'user', content: 'durable preamble question' },
      { role: 'assistant', content: 'durable preamble answer' },
    ];
    resolveLegacyConversationHistoryMock.mockReturnValue({
      turns: durableTurns,
      evidence: {
        sourceKind: 'database',
        turnCount: 2,
        turnsSha256: createHash('sha256').update(JSON.stringify(durableTurns)).digest('hex'),
        aliases: [],
      },
    });
    loadContinuityMock.mockResolvedValue({ currentObjective: 'stale structured summary' });
    isEmptyContinuityMock.mockReturnValue(false);
    formatContinuityPromptMock.mockReturnValue('STRUCTURED_MUST_NOT_REPLACE_DURABLE');
    buildCrossEngineContextMock.mockImplementation((...args: unknown[]) => {
      const turns = args[0] as Array<{ content?: string }>;
      return `DURABLE_RENDER:${turns.map((turn) => turn.content).join('|')}`;
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        runtimeKind: 'legacy',
        runtimeSessionId: 'runtime-structured-conflict',
      },
    };
    const deps = { ...baseDeps, getContinuityRoot: vi.fn(() => '/continuity-root') };

    await runPiEngineFresh(ctx, basePerms, deps, piEmit);

    expect(buildCrossEngineContextMock).toHaveBeenCalledWith(durableTurns, {
      recoverySeed: true,
    });
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<
      string,
      unknown
    >;
    expect(promptArg.crossEngineContext).toBe(
      'DURABLE_RENDER:durable preamble question|durable preamble answer',
    );
    expect(formatContinuityPromptMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a distinct wire legacy id',
      { sessionId: 'sdk-direct-stamp', runtimeSessionId: 'pi-direct-runtime' },
      'sdk-direct-stamp',
    ],
    [
      'an already-stamped equal runtime id',
      {
        runtimeKind: 'legacy',
        sessionId: 'runtime-equal-stamp',
        runtimeSessionId: 'runtime-equal-stamp',
      },
      null,
    ],
  ] as const)(
    'stamps runtime identity before lifecycle completion for %s',
    async (_label, options, expectedLegacyId) => {
      hasSessionFilesMock.mockReturnValue(false);
      const durableTurns = [{ role: 'user', content: 'direct host recovery' }];
      resolveLegacyConversationHistoryMock.mockReturnValue({
        turns: durableTurns,
        evidence: {
          sourceKind: 'database',
          turnCount: 1,
          turnsSha256: createHash('sha256').update(JSON.stringify(durableTurns)).digest('hex'),
          aliases: [],
        },
      });
      let optionsAtLifecycle: Record<string, unknown> | null = null;
      runPiAgentQueryMock.mockImplementation(async (args: any) => {
        optionsAtLifecycle = { ...args.options };
        args.emit({
          type: 'complete',
          runtimeKind: args.options.runtimeKind ?? null,
          legacySdkSessionId: args.options.legacySdkSessionId ?? null,
        });
        return { responseText: 'OK', sessionId: 'sid_pi' };
      });
      const ctx = {
        ...baseCtx,
        options: { ...baseCtx.options, ...options } as Record<string, unknown>,
      };

      await runPiEngineFresh(ctx, basePerms, baseDeps, piEmit);

      const capturedOptions = optionsAtLifecycle as unknown as Record<string, unknown>;
      expect(optionsAtLifecycle).toMatchObject({ runtimeKind: 'legacy' });
      expect(capturedOptions.legacySdkSessionId).toBe(expectedLegacyId);
      expect(ctx.options.runtimeKind).toBe('legacy');
      expect(ctx.options.legacySdkSessionId).toBe(expectedLegacyId);
      expect(piEmit).toHaveBeenCalledWith({
        type: 'complete',
        runtimeKind: 'legacy',
        legacySdkSessionId: expectedLegacyId,
      });
    },
  );

  it('checks Pi persistence before durable resolution when a stale legacy id remains', async () => {
    hasSessionFilesMock.mockReturnValue(true);
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        runtimeKind: 'unknown',
        runtimeSessionId: 'pi-live',
        legacySdkSessionId: 'sdk-old',
      },
    };

    await runPiEngineFresh(ctx, basePerms, baseDeps, piEmit);

    expect(resolveLegacyConversationHistoryMock).not.toHaveBeenCalled();
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationHistory: null }),
    );
  });

  it('recognizes runtimeKind legacy without a distinct legacy id and seeds DB history', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    const durableTurns = [
      { role: 'user', content: 'database-only question' },
      { role: 'assistant', content: 'database-only answer' },
    ];
    resolveLegacyConversationHistoryMock.mockReturnValue({
      turns: durableTurns,
      evidence: {
        sourceKind: 'database',
        turnCount: 2,
        turnsSha256: 'c'.repeat(64),
        aliases: [],
      },
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        runtimeKind: 'legacy',
        runtimeSessionId: 'runtime-only',
      },
    };

    await runPiEngineFresh(ctx, basePerms, baseDeps, piEmit);

    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv_x',
        sessionId: null,
        runtimeKind: 'legacy',
        runtimeSessionId: 'runtime-only',
        legacySdkSessionId: null,
        queryLegacySdkSessionId: null,
        dbPath: undefined,
      }),
    );
    expect(runPiAgentQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ conversationHistory: durableTurns }),
    );
  });

  it('fails closed for runtimeKind legacy with an equal session id and no durable history', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    resolveLegacyConversationHistoryMock.mockImplementation(() => {
      throw Object.assign(new Error('Legacy conversation history is unavailable'), {
        code: 'LEGACY_HISTORY_UNAVAILABLE',
      });
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        runtimeKind: 'legacy',
        sessionId: 'runtime-equal',
        runtimeSessionId: 'runtime-equal',
      },
    };

    await expect(runPiEngineFresh(ctx, basePerms, baseDeps, piEmit)).rejects.toMatchObject({
      code: 'LEGACY_HISTORY_UNAVAILABLE',
    });
    expect(resolveLegacyConversationHistoryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv_x',
        sessionId: 'runtime-equal',
        runtimeKind: 'legacy',
        runtimeSessionId: 'runtime-equal',
        legacySdkSessionId: null,
        queryLegacySdkSessionId: null,
        dbPath: undefined,
      }),
    );
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('does not suppress a typed durable-history failure', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    resolveLegacyConversationHistoryMock.mockImplementation(() => {
      throw Object.assign(new Error('Legacy conversation history is unavailable'), {
        code: 'LEGACY_HISTORY_UNAVAILABLE',
      });
    });
    const ctx = {
      ...baseCtx,
      options: {
        ...baseCtx.options,
        legacySdkSessionId: 'sdk-host-missing',
      },
    };

    await expect(runPiEngineFresh(ctx, basePerms, baseDeps, piEmit)).rejects.toMatchObject({
      code: 'LEGACY_HISTORY_UNAVAILABLE',
    });
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// IMPL-006: structured-first cross-engine continuity
// ---------------------------------------------------------------------------
//
// `runPiEngineFresh` now prefers `formatContinuityPrompt(record, { mode:
// 'pi-cross-engine' })` over the legacy `buildCrossEngineContext(turns)`
// formatter, gated on:
//   - `deps.getContinuityRoot` returning a non-null root, AND
//   - `loadContinuity` resolving with a non-empty record, AND
//   - the formatter rendering a non-whitespace string.
//
// Every other branch (no root, empty record, loader rejects, blank render)
// falls back to the legacy `buildCrossEngineContext(turns)` path. Both
// surfaces feed into `buildOrionSystemPrompt({ crossEngineContext })` so
// the assertions here read that property to verify which path won.
//
// The cross-engine block only fires when `hasSessionFiles === false` (Pi
// has no native JSONL yet — i.e. the conversation just switched from
// Claude → Pi), so all IMPL-006 tests below set `hasSessionFilesMock` to
// false explicitly.

describe('runPiEngineFresh (cross-engine continuity (IMPL-006))', () => {
  // Helper: deps with a getContinuityRoot accessor.
  function depsWithRoot(root: string | null) {
    return {
      ...baseDeps,
      getContinuityRoot: vi.fn(() => root),
    };
  }

  it('(a) structured continuity preferred when root + non-empty record present', async () => {
    hasSessionFilesMock.mockReturnValue(false); // Pi has no native session
    hasContextMock.mockReturnValue(false); // legacy turns absent
    // _getContext should remain null/empty so legacy fallback can't fire.

    const fakeRecord = {
      currentObjective: 'Continue Pi cross-engine work',
      decisions: [{ id: 'D-1', text: 'Prefer structured continuity', source: 'user' }],
    };
    loadContinuityMock.mockResolvedValueOnce(fakeRecord);
    isEmptyContinuityMock.mockReturnValueOnce(false);
    formatContinuityPromptMock.mockReturnValueOnce('STRUCTURED_PI_CROSS_ENGINE_RENDER');

    const deps = depsWithRoot('/fake-continuity-root');
    await runPiEngineFresh(baseCtx, basePerms, deps, piEmit);

    // Loader called with the wired root + conversationId.
    expect(loadContinuityMock).toHaveBeenCalledWith('/fake-continuity-root', 'conv_x');
    // Formatter called with the pi-cross-engine mode.
    expect(formatContinuityPromptMock).toHaveBeenCalledWith(fakeRecord, {
      mode: 'pi-cross-engine',
    });
    // Legacy fallback formatter was NOT consulted.
    expect(buildCrossEngineContextMock).not.toHaveBeenCalled();
    // The system prompt builder receives the structured render.
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.crossEngineContext).toBe('STRUCTURED_PI_CROSS_ENGINE_RENDER');
    // Log line confirming structured continuity was used.
    expect(
      logMock.mock.calls.some((c) =>
        String(c[0]).includes('[pi][cross-engine] Using structured continuity'),
      ),
    ).toBe(true);
  });

  it('(b) no continuity root → legacy turn-array formatter used', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    hasContextMock.mockReturnValue(true);
    _getContextMock.mockReturnValue({
      turns: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
    });
    buildCrossEngineContextMock.mockReturnValueOnce('LEGACY_RENDER_BODY');

    // No getContinuityRoot on deps at all.
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);

    // Structured path NOT consulted.
    expect(loadContinuityMock).not.toHaveBeenCalled();
    expect(formatContinuityPromptMock).not.toHaveBeenCalled();
    // Legacy fallback fires with the turn array.
    expect(buildCrossEngineContextMock).toHaveBeenCalledTimes(1);
    const legacyArgs = buildCrossEngineContextMock.mock.calls[0]?.[0];
    expect(legacyArgs).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]);
    // Fresh-session seeds render with the wider recovery budget.
    expect(buildCrossEngineContextMock.mock.calls[0]?.[1]).toEqual({
      recoverySeed: true,
    });
    // System prompt builder receives the legacy render.
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.crossEngineContext).toBe('LEGACY_RENDER_BODY');
  });

  it('(c) structured record empty → falls back to legacy turn-array formatter', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    hasContextMock.mockReturnValue(true);
    _getContextMock.mockReturnValue({
      turns: [{ role: 'user', content: 'carry on' }],
    });
    // Loader returns SOMETHING, but isEmptyContinuity says it's empty.
    loadContinuityMock.mockResolvedValueOnce({ currentObjective: null });
    isEmptyContinuityMock.mockReturnValueOnce(true);
    buildCrossEngineContextMock.mockReturnValueOnce('LEGACY_FROM_EMPTY_RECORD');

    const deps = depsWithRoot('/fake-continuity-root');
    await runPiEngineFresh(baseCtx, basePerms, deps, piEmit);

    expect(loadContinuityMock).toHaveBeenCalledTimes(1);
    // Formatter NOT called — gate failed at isEmptyContinuity.
    expect(formatContinuityPromptMock).not.toHaveBeenCalled();
    // Legacy formatter took over.
    expect(buildCrossEngineContextMock).toHaveBeenCalledTimes(1);
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.crossEngineContext).toBe('LEGACY_FROM_EMPTY_RECORD');
  });

  it('(d) structured loadContinuity rejects → falls back to legacy + logs warning', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    hasContextMock.mockReturnValue(true);
    _getContextMock.mockReturnValue({
      turns: [{ role: 'user', content: 'still here' }],
    });
    loadContinuityMock.mockRejectedValueOnce(new Error('simulated load failure'));
    buildCrossEngineContextMock.mockReturnValueOnce('LEGACY_AFTER_REJECT');

    const deps = depsWithRoot('/fake-continuity-root');
    await runPiEngineFresh(baseCtx, basePerms, deps, piEmit);

    expect(loadContinuityMock).toHaveBeenCalledTimes(1);
    // Formatter never reached because load rejected.
    expect(formatContinuityPromptMock).not.toHaveBeenCalled();
    // Legacy fallback ran.
    expect(buildCrossEngineContextMock).toHaveBeenCalledTimes(1);
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.crossEngineContext).toBe('LEGACY_AFTER_REJECT');
    // Failure log line fired.
    expect(
      logMock.mock.calls.some((c) =>
        String(c[0]).includes('[pi][cross-engine] Structured continuity load failed'),
      ),
    ).toBe(true);
  });

  it('(e) no turns AND no structured root → crossEngineContext is null', async () => {
    hasSessionFilesMock.mockReturnValue(false);
    hasContextMock.mockReturnValue(false); // legacy absent
    // _getContext default null/empty.

    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);

    expect(loadContinuityMock).not.toHaveBeenCalled();
    expect(formatContinuityPromptMock).not.toHaveBeenCalled();
    expect(buildCrossEngineContextMock).not.toHaveBeenCalled();
    const promptArg = buildOrionSystemPromptMock.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(promptArg.crossEngineContext).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// VAL-001 — ExternalMcpManager constructed WITH OAuth singleton + piEmit
// ---------------------------------------------------------------------------
//
// The interactive-Pi construction site (runPiEngineFresh — P2.2/G5 deleted the
// dead cached-path site) must build ExternalMcpManager with `{ log,
// oauthSingleton, emit }` so its private #getOAuthProvider becomes non-null
// and OAuth-protected remote MCP servers work for Pi models. `oauthSingleton`
// MUST be the SAME instance returned by getOAuthSingleton({ cacheKey:
// 'default' }). REGRESSION: cron sessions must keep getting mcpManager: null
// (no manager constructed).

describe('runPiEngine (VAL-001 OAuth singleton wiring)', () => {
  it('(a) cached path constructs NO ExternalMcpManager at all (P2.2 G5 — session-scoped manager owned by the cache)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);

    expect(externalMcpManagerCtorMock).not.toHaveBeenCalled();
    expect(getOAuthSingletonMock).not.toHaveBeenCalled();
  });

  it("(a) fresh path constructs ExternalMcpManager with the 'default' OAuth singleton + piEmit", async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);

    expect(getOAuthSingletonMock).toHaveBeenCalledWith({ cacheKey: 'default' });
    expect(externalMcpManagerCtorMock).toHaveBeenCalledTimes(1);
    const opts = externalMcpManagerCtorMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(opts.oauthSingleton).toBe(oauthSingletonSentinel);
    expect(opts.oauthSingleton).not.toBeNull();
    expect(opts.emit).toBe(piEmit);
  });

  it('(b) REGRESSION: cron session constructs NO ExternalMcpManager (cached path)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    await runPiEngineCached(
      { ...baseCtx, options: { ...baseCtx.options, sessionType: 'cron' } },
      basePerms,
      baseDeps,
      piEmit,
    );
    expect(externalMcpManagerCtorMock).not.toHaveBeenCalled();
    expect(getOAuthSingletonMock).not.toHaveBeenCalled();
  });

  it('(b) REGRESSION: cron session constructs NO ExternalMcpManager (fresh path)', async () => {
    await runPiEngineFresh(
      { ...baseCtx, options: { ...baseCtx.options, sessionType: 'cron' } },
      basePerms,
      baseDeps,
      piEmit,
    );
    expect(externalMcpManagerCtorMock).not.toHaveBeenCalled();
    expect(getOAuthSingletonMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// P2.2 (G5, PLAN-mcp-dual-engine-alignment-2026-06-12) — session-scoped
// manager lifetime: zero→nonzero eviction, per-turn def refresh, and the
// fresh path's attachManager handoff to pi-live-session-cache.
// ---------------------------------------------------------------------------
describe('runPiEngine (P2.2 G5 session-scoped manager lifetime)', () => {
  const cachedEntry = (
    metaOverrides: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ) => ({
    session: { kind: 'cached' },
    metadata: {
      provider: 'google',
      modelId: 'gemini-2.5-flash',
      ...metaOverrides,
    },
    ...extra,
  });

  // Spec 5 (M18): the `hadExternalServers` zero→nonzero check AND the
  // `updateServerDefs` soft-refresh are RETIRED on the host path —
  // `mcpSurfaceDigest` (the neutral catalog's secret-free surface digest)
  // is an execution-fingerprint input, so ANY def change — internal,
  // plugin, web, external, both zero↔nonzero directions — forces the
  // fresh path, and an unchanged digest means identical defs (no refresh
  // needed). Assertions migrated, not deleted (Contract 8).

  it('EVICTS when the MCP surface goes zero -> nonzero (M18 digest, subsumes external_servers_added)', async () => {
    getSessionMock.mockReturnValue(cachedEntry({ mcpSurfaceDigest: null }));
    const ctx = { ...baseCtx, mcpSurfaceDigest: 'digest-nonzero' };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:mcpSurfaceDigest');
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('EVICTS when the MCP surface goes nonzero -> zero (M18 — the direction the legacy check missed)', async () => {
    getSessionMock.mockReturnValue(cachedEntry({ mcpSurfaceDigest: 'digest-a' }));
    const r = await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:mcpSurfaceDigest');
  });

  it('EVICTS on any def change (digest differs) — internal/plugin/web/external alike (M18)', async () => {
    getSessionMock.mockReturnValue(cachedEntry({ mcpSurfaceDigest: 'digest-a' }));
    const ctx = { ...baseCtx, mcpSurfaceDigest: 'digest-b' };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:mcpSurfaceDigest');
  });

  it('unchanged digest + rotated SECRET value → reuse AND updateServerDefs re-sync (F3/SPEC5-BEH-2)', async () => {
    // The surface digest is deliberately SECRET-FREE (headers dropped, env
    // VALUES reduced to sorted key names, url query stripped) — a rotated
    // credential moves nothing in the fingerprint. Shape changes evict via
    // execution:mcpSurfaceDigest (M18); value-only changes must re-sync
    // into the session-scoped manager or a live cached session keeps
    // calling with dead credentials.
    const updateServerDefs = vi.fn();
    getSessionMock.mockReturnValue(
      cachedEntry(
        { mcpSurfaceDigest: 'digest-a' },
        { manager: { updateServerDefs, closeAll: vi.fn() } },
      ),
    );
    const rotatedConfig = {
      mcpServers: {
        someServer: { command: 'x', env: { API_KEY: 'rotated-value' } },
      },
    };
    const ctx = { ...baseCtx, mcpConfig: rotatedConfig, mcpSurfaceDigest: 'digest-a' };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(removeSessionMock).not.toHaveBeenCalled();
    expect(r).toEqual({ result: { responseText: 'OK', sessionId: 'sid_pi' } });
    expect(updateServerDefs).toHaveBeenCalledTimes(1);
    expect(updateServerDefs).toHaveBeenCalledWith(rotatedConfig.mcpServers);
  });

  it('does not mutate cached MCP definitions while another turn owns the binding', async () => {
    const updateServerDefs = vi.fn();
    const turnBinding = createMockPiTurnBinding({
      requestId: 'request-1',
      conversationId: 'conv_x',
      emit: vi.fn(),
      canUseTool: vi.fn(),
      runPolicyContext: baseCtx.runPolicyContext,
      memoryInvoke: null,
      subagentWriter: null,
    });
    const release = activateMockPiTurnBinding(turnBinding);
    getSessionMock.mockReturnValue(
      cachedEntry(
        {
          hadExternalServers: true,
          runPolicyIdentity: RUN_POLICY_ID,
          turnBinding,
        },
        { manager: { updateServerDefs, closeAll: vi.fn() } },
      ),
    );

    await expect(runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit)).rejects.toThrow(
      /active Pi turn/i,
    );
    expect(updateServerDefs).not.toHaveBeenCalled();
    release();
  });

  it('cron reuse: NO eviction, and defs re-sync with the EMPTY set (G9 gate, F3)', async () => {
    const updateServerDefs = vi.fn();
    getSessionMock.mockReturnValue(
      cachedEntry({}, { manager: { updateServerDefs, closeAll: vi.fn() } }),
    );
    const ctx = {
      ...baseCtx,
      options: { ...baseCtx.options, sessionType: 'cron' },
    };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(removeSessionMock).not.toHaveBeenCalled();
    expect(r).toEqual({ result: { responseText: 'OK', sessionId: 'sid_pi' } });
    // G9 gate (legacy parity, F3): cron turns re-sync with the EMPTY set —
    // external servers are stripped for cron, never fed into the manager.
    expect(updateServerDefs).toHaveBeenCalledWith({});
  });

  it('dispatcher: zero→nonzero digest eviction falls through to fresh, which builds the manager + attaches it', async () => {
    getSessionMock.mockReturnValue(cachedEntry({ mcpSurfaceDigest: null }));
    await runPiEngine({ ...baseCtx, mcpSurfaceDigest: 'digest-new' }, basePerms, baseDeps);
    expect(removeSessionMock).toHaveBeenCalledWith('conv_x', 'execution:mcpSurfaceDigest');
    // Fresh path constructed the manager (the session is rebuilt WITH the
    // `mcp` proxy tool) and handed it to the cache, flag true.
    expect(externalMcpManagerCtorMock).toHaveBeenCalledTimes(1);
    expect(attachManagerMock).toHaveBeenCalledWith('conv_x', expect.any(MockExternalMcpManager), {
      hadExternalServers: true,
    });
  });

  it('fresh path with servers → attachManager(conv, manager, { hadExternalServers: true })', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    expect(attachManagerMock).toHaveBeenCalledTimes(1);
    expect(attachManagerMock).toHaveBeenCalledWith('conv_x', expect.any(MockExternalMcpManager), {
      hadExternalServers: true,
    });
  });

  it('keeps the fresh turn binding active through cache-manager handoff', async () => {
    let bindingWasActiveDuringHandoff = false;
    attachManagerMock.mockImplementationOnce(() => {
      const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
      try {
        refreshMockPiTurnBinding(call.turnBinding, {
          ...turnBindingState.get(call.turnBinding),
          requestId: 'overlap',
        });
      } catch (error) {
        bindingWasActiveDuringHandoff = /active Pi turn/i.test(String(error));
      }
    });

    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);

    expect(bindingWasActiveDuringHandoff).toBe(true);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, any>;
    expect(() =>
      refreshMockPiTurnBinding(call.turnBinding, {
        ...turnBindingState.get(call.turnBinding),
        requestId: 'after-release',
      }),
    ).not.toThrow();
  });

  it('fresh path logs the Pi runtime MCP exposure parity snapshot when available', async () => {
    buildPiCustomToolsMock.mockResolvedValueOnce({
      tools: [
        { name: 'Bash', description: 'shell' },
        { name: 'mcp', description: 'proxy' },
      ],
      toolsRef: { current: null },
      sessionRef: { current: null },
      mcpToolDefs: {},
      mcpExposure: {
        byServer: {
          someServer: {
            exposure: 'equivalent_via_proxy',
            visibleTools: ['mcp'],
            parityLabel: 'equivalent_via_proxy',
          },
        },
      },
    });

    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);

    const exposureLog = logMock.mock.calls
      .map((call) => String(call[0]))
      .find((msg) => msg.includes('[mcp-runtime-exposure]'));
    expect(exposureLog).toContain('1 external server(s)');
    expect(exposureLog).toContain('proxy=1');
    expect(exposureLog).toContain('mismatch=0');
  });

  it('fresh path with NO servers → attachManager(conv, null, { hadExternalServers: false })', async () => {
    const noMcpCtx = { ...baseCtx, mcpConfig: { mcpServers: {} } };
    await runPiEngineFresh(noMcpCtx, basePerms, baseDeps, piEmit);
    expect(attachManagerMock).toHaveBeenCalledWith('conv_x', null, {
      hadExternalServers: false,
    });
  });

  it('fresh path cron → attachManager NOT called (cron never owns cached external managers)', async () => {
    await runPiEngineFresh(
      { ...baseCtx, options: { ...baseCtx.options, sessionType: 'cron' } },
      basePerms,
      baseDeps,
      piEmit,
    );
    expect(attachManagerMock).not.toHaveBeenCalled();
  });

  it('fresh path attaches in finally — a runPiAgentQuery throw still annotates the cache entry', async () => {
    runPiAgentQueryMock.mockRejectedValueOnce(new Error('boom-attach'));
    await expect(runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit)).rejects.toThrow(
      'boom-attach',
    );
    expect(attachManagerMock).toHaveBeenCalledWith('conv_x', expect.any(MockExternalMcpManager), {
      hadExternalServers: true,
    });
  });
});

// ---------------------------------------------------------------------------
// TASK-003 (F1) — Pi multimodal attachment pass-through + fail-loud backstop
// ---------------------------------------------------------------------------

// Claude-shaped content blocks (snake_case — mirrors Rust types.rs ContentBlock).
const imageBlock = (data = 'BASE64DATA', media_type = 'image/png') => ({
  type: 'image',
  source: { type: 'base64', media_type, data },
});
const urlImageBlock = () => ({
  type: 'image',
  source: { type: 'url', url: 'https://example.com/a.png' },
});
const documentBlock = (media_type = 'application/pdf') => ({
  type: 'document',
  source: { type: 'base64', media_type, data: 'PDFBASE64' },
});
const textBlock = (text = 'look at this') => ({ type: 'text', text });

describe('normalizeContentBlocksForPi (block conversion)', () => {
  it('returns hasBlocks=false for empty / missing arrays (text-only)', () => {
    for (const input of [undefined, null, []]) {
      const r = normalizeContentBlocksForPi(input as unknown as object[] | null | undefined);
      expect(r.hasBlocks).toBe(false);
      expect(r.images).toEqual([]);
      expect(r.undeliverable).toEqual([]);
    }
  });

  it('converts base64 image blocks to Pi ImageContent { type, data, mimeType }', () => {
    const r = normalizeContentBlocksForPi([
      textBlock(),
      imageBlock('AAAA', 'image/jpeg'),
      imageBlock('BBBB', 'image/webp'),
    ]);
    expect(r.hasBlocks).toBe(true);
    expect(r.undeliverable).toEqual([]);
    // media_type (snake) → mimeType (camel); text block is NOT an image.
    expect(r.images).toEqual([
      { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' },
      { type: 'image', data: 'BBBB', mimeType: 'image/webp' },
    ]);
  });

  it('flags document/PDF blocks as undeliverable (no Pi channel)', () => {
    const r = normalizeContentBlocksForPi([documentBlock()]);
    expect(r.images).toEqual([]);
    expect(r.undeliverable).toHaveLength(1);
    expect(r.undeliverable[0]?.type).toBe('document');
  });

  it('flags url-source images as undeliverable (Pi only carries base64)', () => {
    const r = normalizeContentBlocksForPi([urlImageBlock()]);
    expect(r.images).toEqual([]);
    expect(r.undeliverable).toHaveLength(1);
    expect(r.undeliverable[0]?.type).toBe('image');
  });

  it('flags unknown block types as undeliverable (fail-loud, never silent)', () => {
    const r = normalizeContentBlocksForPi([
      { type: 'video', source: { type: 'base64', media_type: 'video/mp4', data: 'X' } },
    ]);
    expect(r.images).toEqual([]);
    expect(r.undeliverable).toHaveLength(1);
    expect(r.undeliverable[0]?.type).toBe('video');
  });

  it('mixes images + an undeliverable block (both surfaced)', () => {
    const r = normalizeContentBlocksForPi([imageBlock(), documentBlock()]);
    expect(r.images).toHaveLength(1);
    expect(r.undeliverable).toHaveLength(1);
    expect(r.undeliverable[0]?.type).toBe('document');
  });
});

describe('resolvePiAttachments (backstop decision)', () => {
  const emitSpy = vi.fn();
  beforeEach(() => emitSpy.mockReset());

  it('text-only → proceed:true, images:[], no error emitted', () => {
    const r = resolvePiAttachments({ ...baseCtx, command: { prompt: 'hi' } }, emitSpy);
    expect(r).toEqual({ proceed: true, images: [] });
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('image-only → proceed:true with converted ImageContent[]', () => {
    const r = resolvePiAttachments(
      { ...baseCtx, command: { prompt: 'look', content_blocks: [imageBlock('ZZZ')] } },
      emitSpy,
    );
    expect(r.proceed).toBe(true);
    expect(r.images).toEqual([{ type: 'image', data: 'ZZZ', mimeType: 'image/png' }]);
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('document → proceed:false + user-facing error event (fail-loud)', () => {
    const r = resolvePiAttachments(
      { ...baseCtx, command: { prompt: 'read this', content_blocks: [documentBlock()] } },
      emitSpy,
    );
    expect(r.proceed).toBe(false);
    expect(emitSpy).toHaveBeenCalledTimes(1);
    const evt = emitSpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(evt.type).toBe('error');
    expect(evt.code).toBe('ATTACHMENT_UNSUPPORTED');
    expect(String(evt.message)).toContain('document');
    expect(evt.recoverable).toBe(true);
  });

  it('url-image → proceed:false + error (never silent text-only)', () => {
    const r = resolvePiAttachments(
      { ...baseCtx, command: { prompt: 'x', content_blocks: [urlImageBlock()] } },
      emitSpy,
    );
    expect(r.proceed).toBe(false);
    expect(emitSpy).toHaveBeenCalledTimes(1);
    expect((emitSpy.mock.calls[0]?.[0] as Record<string, unknown>).type).toBe('error');
  });

  it('reads SNAKE_CASE content_blocks; camelCase contentBlocks is ignored (F1 guard)', () => {
    const r = resolvePiAttachments(
      // camelCase would re-create the F1 silent-drop bug — must be ignored.
      { ...baseCtx, command: { prompt: 'x', contentBlocks: [imageBlock()] } },
      emitSpy,
    );
    expect(r).toEqual({ proceed: true, images: [] });
    expect(emitSpy).not.toHaveBeenCalled();
  });
});

describe('runPiEngine multimodal dispatch (cached + fresh)', () => {
  it('CACHED: image block threads images into runPiAgentQuery', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const ctx = {
      ...baseCtx,
      command: { prompt: 'describe', content_blocks: [imageBlock('IMG1', 'image/png')] },
    };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    expect(r).toEqual({ result: { responseText: 'OK', sessionId: 'sid_pi' } });
    expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.images).toEqual([{ type: 'image', data: 'IMG1', mimeType: 'image/png' }]);
    expect(call.prompt).toBe('describe');
  });

  it('FRESH: image block threads images into runPiAgentQuery', async () => {
    const ctx = {
      ...baseCtx,
      command: { prompt: 'describe', content_blocks: [imageBlock('IMG2', 'image/gif')] },
    };
    await runPiEngineFresh(ctx, basePerms, baseDeps, piEmit);
    expect(runPiAgentQueryMock).toHaveBeenCalledTimes(1);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.images).toEqual([{ type: 'image', data: 'IMG2', mimeType: 'image/gif' }]);
  });

  it('CACHED: document block → error emitted, runPiAgentQuery NOT called, no per-turn manager to close', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const ctx = {
      ...baseCtx,
      command: { prompt: 'read', content_blocks: [documentBlock()] },
    };
    const r = await runPiEngineCached(ctx, basePerms, baseDeps, piEmit);
    // Returns { result: null } so the dispatcher does NOT fall through to fresh.
    expect(r).toEqual({ result: null });
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
    const errEvt = piEmit.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>)?.type === 'error',
    )?.[0] as Record<string, unknown>;
    expect(errEvt?.code).toBe('ATTACHMENT_UNSUPPORTED');
    // P2.2 (G5): the cached path builds no per-turn manager — there is
    // nothing to close on the backstop (the session-scoped manager stays
    // owned by the cache).
    expect(externalMcpManagerCtorMock).not.toHaveBeenCalled();
    expect(closeAllMock).not.toHaveBeenCalled();
  });

  it('FRESH: document block → error emitted, runPiAgentQuery NOT called, closeAll runs', async () => {
    const ctx = {
      ...baseCtx,
      command: { prompt: 'read', content_blocks: [documentBlock()] },
    };
    const r = await runPiEngineFresh(ctx, basePerms, baseDeps, piEmit);
    expect(r).toBeNull();
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
    const errEvt = piEmit.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>)?.type === 'error',
    )?.[0] as Record<string, unknown>;
    expect(errEvt?.code).toBe('ATTACHMENT_UNSUPPORTED');
    expect(closeAllMock).toHaveBeenCalledTimes(1);
  });

  it('top-level runPiEngine: document block on cache hit does NOT fall through to fresh', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    const ctx = {
      ...baseCtx,
      command: { prompt: 'read', content_blocks: [documentBlock()] },
    };
    const result = await runPiEngine(ctx, basePerms, baseDeps);
    expect(result).toBeNull();
    // Fresh-setup helpers never run — backstop short-circuits at the cached path.
    expect(buildPiCustomToolsMock).not.toHaveBeenCalled();
    expect(runPiAgentQueryMock).not.toHaveBeenCalled();
  });

  it('CACHED: text-only passes images:[] (downstream text-only unchanged)', async () => {
    getSessionMock.mockReturnValue({
      session: { kind: 'cached' },
      metadata: { provider: 'google', modelId: 'gemini-2.5-flash' },
    });
    await runPiEngineCached(baseCtx, basePerms, baseDeps, piEmit);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.images).toEqual([]);
  });

  it('FRESH: text-only passes images:[] (downstream text-only unchanged)', async () => {
    await runPiEngineFresh(baseCtx, basePerms, baseDeps, piEmit);
    const call = runPiAgentQueryMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.images).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Spec 5 Step 7 — run-pi-engine is a THIN adapter over PiSessionHost.
// ---------------------------------------------------------------------------
describe('runPiEngine — thin adapter responsibility (Spec 5 Step 7)', () => {
  it('owns no second resource loader, policy object, turn binding, or cache import (mega-plan L913-915)', async () => {
    // Source-level gate: the adapter translates QueryContext → runPiSession
    // input and re-exports host helpers — every session-construction
    // responsibility lives in engine/pi-session-host.mjs exactly once.
    const { readFileSync: realReadFileSync } = await import('fs');
    const { resolve: resolvePath } = await import('path');
    const src = realReadFileSync(
      resolvePath(__dirname, '../../../../src-tauri/sidecar/query/run-pi-engine.mjs'),
      'utf8',
    );
    expect(src).not.toMatch(/DefaultResourceLoader/);
    expect(src).not.toMatch(/buildPiAccessProfile/);
    expect(src).not.toMatch(/createPiTurnBinding/);
    expect(src).not.toMatch(/pi-live-session-cache/);
    expect(src).not.toMatch(/buildPiCustomTools/);
    // The billing gate stays adapter-side (untouched — Contract 8).
    expect(src).toMatch(/assertPiBillingGate/);
    expect(src).toMatch(/runPiSession/);
  });

  it('post-A5 host shape: the retired MCP groups never re-enter via direct bridge composition (Spec 6 §4.1)', async () => {
    const { readFileSync: realReadFileSync } = await import('fs');
    const { resolve: resolvePath } = await import('path');
    const hostSrc = realReadFileSync(
      resolvePath(
        __dirname,
        '../../../../src-tauri/sidecar/engine/pi-session-host.mjs',
      ),
      'utf8',
    );
    // The host composes the residue through buildPiCustomTools packageMode —
    // never by re-invoking the bridge composers for the retired groups.
    expect(hostSrc).not.toMatch(/bridgeMcpTools\s*\(/);
    expect(hostSrc).not.toMatch(/bridgeExternalMcpTools\s*\(/);
    expect(hostSrc).toMatch(/packageMode: hostPackageMode/);
    expect(hostSrc).toMatch(/loadOrionRuntimePackage\(/);
    expect(hostSrc).toMatch(/buildPiHostServices\(/);
  });
});
