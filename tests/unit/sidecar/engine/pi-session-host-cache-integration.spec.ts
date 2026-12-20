/**
 * Spec 5 (F9/SPEC5-BEH-4) — PiSessionHost × REAL pi-live-session-cache
 * integration.
 *
 * The main host suite mocks the cache, so the M19 composition
 * (markSessionCreating / getOrWaitForSession serialization) was untested
 * end-to-end. This file loads the REAL cache module (`_reset()` between
 * tests) with everything else mocked, and exercises:
 *
 *   1. two concurrent runPiSession calls on one conversation — the waiter
 *      receives the creator's entry, single construction;
 *   2. failed construction — rejection propagates, pending cleared (F5),
 *      the next turn recovers fresh;
 *   3. aborted/uncached construction — nothing cached, pending cleared
 *      (dispose-of-the-uncached-session itself is locked in
 *      pi-session-reuse.spec.ts — pi-session is mocked here);
 *   4. overwrite-dispose with a real entry — old session + retained
 *      manager closed exactly once.
 *
 * NOTE: this lives in its own file (not pi-session-host.spec.ts) because
 * vi.mock is file-scoped — the main suite's cache mock cannot be undone
 * per-describe.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const runPiAgentQueryMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  responseText: 'OK',
}));
const buildPiCustomToolsMock = vi.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({
  tools: [{ name: 'Bash', description: 'shell' }],
  toolsRef: { current: null },
  sessionRef: { current: null },
  mcpToolDefs: {},
}));

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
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
  piAgentQuery: vi.fn(),
  mapEffortToThinking: () => 'medium',
}));
vi.mock('../../../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  buildPiCustomTools: (...a: unknown[]) => buildPiCustomToolsMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/query/compose-pi-tool-middleware.mjs', () => ({
  composePiToolMiddleware: vi.fn(async () => []),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs', () => ({
  loadAgentCatalog: vi.fn(() => []),
}));
vi.mock('../../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: vi.fn(() => 'PERSONALITY'),
  loadToolsDoc: vi.fn(() => 'PI_TOOLS'),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs', () => ({
  buildOrionSystemPrompt: vi.fn(() => 'ORION_SYSTEM_PROMPT'),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-manager.mjs', () => ({
  hasSessionFiles: vi.fn(() => true),
  // #613: the host's recovery gate uses the content-validating classifier.
  hasUsableSessionFiles: vi.fn(() => true),
  buildCrossEngineContext: vi.fn(() => null),
}));
vi.mock('../../../../src-tauri/sidecar/query/conversation-context.mjs', () => ({
  hasContext: vi.fn(() => false),
  _getContext: vi.fn(() => null),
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
vi.mock('node:fs', () => {
  const fns = {
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
  };
  return { ...fns, default: fns };
});

// REAL cache — the whole point of this suite.
import {
  getSession as cacheGetSession,
  getOrWaitForSession,
  attachManager,
  _reset as cacheReset,
} from '../../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs';
import {
  runPiSession,
  setCachedSession,
  _resetPiHostFingerprintCaches,
} from '../../../../src-tauri/sidecar/engine/pi-session-host.mjs';
import { PI_SECURITY_PROFILE_REVISION } from '../../../../src-tauri/sidecar/engine/pi-access-profile.mjs';

const CONV = 'conv_integration';

function trustedPolicyContext() {
  return {
    __trusted: true,
    policyIdentity: 'policy-int-1',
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
  };
}

function makeSessionInput() {
  const runPolicyContext = trustedPolicyContext();
  const ctx = {
    id: `req_${Math.random().toString(36).slice(2, 8)}`,
    command: { prompt: 'hi' },
    options: { conversationId: CONV },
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
  };
  const perms = { boundCanUseTool: vi.fn(), runPolicyContext };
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
    entrypoint: 'chat',
    command: ctx.command,
    route: ctx.route,
    runPolicyContext,
    cwd: '/work',
    userAvailable: true,
    conversationHistory: null,
    toolProfile: 'standard' as const,
    packageProfile: 'standard' as const,
    hookProfile: 'standard' as const,
    deps: { ctx, perms, engine: engineDeps, piEmit: vi.fn() },
  };
}

/** Simulate pi-session's noteFreshSession offer (the real call contract). */
function offerSession(args: Record<string, any>, session: object) {
  args.cacheHooks?.noteFreshSession(session, {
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
}

beforeEach(() => {
  vi.clearAllMocks();
  cacheReset();
  _resetPiHostFingerprintCaches();
});

afterEach(() => {
  cacheReset();
});

describe('PiSessionHost × real cache — M19 construction serialization (F9)', () => {
  it('two concurrent turns on one conversation: waiter receives the creator entry, single construction', async () => {
    const sessionOne = { dispose: vi.fn() };
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    runPiAgentQueryMock.mockImplementation(async (raw: unknown) => {
      const args = raw as Record<string, any>;
      if (!args.existingSession) {
        await firstGate; // hold the FIRST construction open
        offerSession(args, sessionOne);
        return { turn: 'fresh' };
      }
      return { turn: 'cached' };
    });

    const p1 = runPiSession(makeSessionInput());
    await new Promise((resolve) => setTimeout(resolve, 25)); // p1 reaches markSessionCreating
    const p2 = runPiSession(makeSessionInput());
    await new Promise((resolve) => setTimeout(resolve, 25)); // p2 parks on getOrWaitForSession
    releaseFirst();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ turn: 'fresh' });
    expect(r2).toEqual({ turn: 'cached' });
    // ONE construction: the second turn reused the creator's entry.
    expect(buildPiCustomToolsMock).toHaveBeenCalledTimes(1);
    const secondArgs = runPiAgentQueryMock.mock.calls[1]?.[0] as Record<string, any>;
    expect(secondArgs.existingSession).toBe(sessionOne);
    expect(cacheGetSession(CONV)?.session).toBe(sessionOne);
  });

  it('failed construction: rejection propagates, pending cleared (F5), next turn recovers fresh', async () => {
    runPiAgentQueryMock.mockRejectedValueOnce(new Error('construction failed'));
    await expect(runPiSession(makeSessionInput())).rejects.toThrow('construction failed');

    // F5: no stale pending entry — a later wait resolves null instead of
    // retaining the settled-rejected promise.
    await expect(getOrWaitForSession(CONV)).resolves.toBeNull();
    expect(cacheGetSession(CONV)).toBeNull();

    // The next turn constructs fresh and succeeds.
    const recovered = { dispose: vi.fn() };
    runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
      const args = raw as Record<string, any>;
      offerSession(args, recovered);
      return { turn: 'recovered' };
    });
    await expect(runPiSession(makeSessionInput())).resolves.toEqual({ turn: 'recovered' });
    expect(cacheGetSession(CONV)?.session).toBe(recovered);
  });

  it('aborted/uncached construction: nothing cached, pending cleared, next turn fresh', async () => {
    // An aborted turn never offers the session back (pi-session disposes
    // the uncached session — locked in pi-session-reuse.spec.ts).
    runPiAgentQueryMock.mockImplementationOnce(async () => ({ cancelled: true }));
    await expect(runPiSession(makeSessionInput())).resolves.toEqual({ cancelled: true });
    expect(cacheGetSession(CONV)).toBeNull();
    await expect(getOrWaitForSession(CONV)).resolves.toBeNull();

    // Next turn is a fresh construction (no poisoned pending state).
    runPiAgentQueryMock.mockImplementationOnce(async (raw: unknown) => {
      const args = raw as Record<string, any>;
      expect(args.existingSession).toBeUndefined();
      return { turn: 'fresh-again' };
    });
    await expect(runPiSession(makeSessionInput())).resolves.toEqual({ turn: 'fresh-again' });
  });

  it('overwrite-dispose with a REAL entry: old session + retained manager closed exactly once', () => {
    const oldSession = { dispose: vi.fn() };
    const oldManager = { closeAll: vi.fn(async () => {}) };
    setCachedSession(CONV, oldSession, {
      provider: 'google',
      modelId: 'gemini-2.5-flash',
      conversationId: CONV,
      lastUsedAt: Date.now(),
    });
    attachManager(CONV, oldManager, { hadExternalServers: true });

    const newSession = { dispose: vi.fn() };
    setCachedSession(CONV, newSession, {
      provider: 'google',
      modelId: 'gemini-2.5-flash',
      conversationId: CONV,
      lastUsedAt: Date.now(),
    });

    expect(oldSession.dispose).toHaveBeenCalledTimes(1);
    expect(oldManager.closeAll).toHaveBeenCalledTimes(1);
    expect(newSession.dispose).not.toHaveBeenCalled();
    expect(cacheGetSession(CONV)?.session).toBe(newSession);
  });
});
