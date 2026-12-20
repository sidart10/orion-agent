/**
 * VAL-005 — Pi external-MCP OAuth wiring: boundary-event integration suite.
 *
 * This is the assertion that catches the premortem-2 tiger. A unit-level
 * "an emit was passed to the manager" check would go GREEN on the broken path
 * (the provider would still be constructed with *some* emit). The bug under
 * test is subtler: the provider's browser-open emit MUST be the SINGLETON's
 * TRANSLATING emit (mcpOAuthRedirect -> mcpOAuthLaunchBrowser, as sdk-runner
 * wires it), NOT the per-turn manager emit (on Pi this is raw `piEmit`, which
 * does NOT translate -> the browser never opens).
 *
 * VERIFIED EVENT CHAIN (the thing under test):
 *   provider.redirectToAuthorization
 *     -> this._emit({type:'mcpOAuthRedirect', server, authUrl})   (orion-oauth-provider.mjs:361-365)
 *   -> the SINGLETON's emit translates it to
 *        {type:'mcpOAuthLaunchBrowser', server, authUrl}          (sdk-runner.mjs:1330-1336)
 *   -> Rust app.shell().open(authUrl)                             (routing.rs:413-423)
 * The provider's emit reaches the singleton's #emit because registerProvider
 * forwards `emit: this.#emit` into the factory args (oauth-singleton.mjs:181),
 * and #getOAuthProvider builds `OrionOAuthProvider({ emit: emit ?? this.#emit })`
 * preferring the forwarded singleton emit (external-mcp-manager.mjs:607-630).
 *
 * What already shipped (committed; NOT re-implemented here, only tested):
 *   - run-pi-engine.mjs: interactive Pi sites construct
 *       new ExternalMcpManager(servers, { oauthSingleton: getOAuthSingleton({cacheKey:'default'}), emit: piEmit })
 *     (run-pi-engine.mjs:197-200, :309-312). Cron (sessionType==='cron') gets mcpManager:null.
 *   - oauth-singleton.registerProvider forwards `emit: this.#emit` to the factory.
 *   - external-mcp-manager #getOAuthProvider prefers the forwarded singleton emit.
 *   - pi-tools mcpConnect/mcpCall return the "Approve it in the browser" re-ask
 *     message when getOAuthStatus(name).status === 'authenticating'.
 *
 * Harness pattern is borrowed wholesale from mcp-http-oauth.spec.ts and
 * mcp-oauth-singleton-lifecycle.spec.ts (vi.hoisted SDK transport mocks + stub
 * callbackServer). The `emit:` is the documented browser-launch test seam.
 *
 * Coverage:
 *   (a) PRIMARY — boundary-event integration (premortem-2 tiger guard).
 *   (c) REGRESSION — autopilot/cron headless-browser suppression (premortem-3 item A):
 *       filterCronUnsafeServers strips the OAuth-eligible server before any
 *       manager sees it (the primary guard now that T1b widened the provider
 *       emit from noop to the translating singleton emit).
 *   (b) REGRESSION — cron mcpManager:null is already covered by
 *       tests/unit/sidecar/query/run-pi-engine.spec.ts (VAL-001) — noted, not duplicated.
 *   (d) VERIFY-only — exactly 3 `new ExternalMcpManager` sites repo-wide
 *       (run-pi-engine.mjs:197/:309, autopilot/dispatcher.mjs:163) and Pi
 *       subagents inherit toolsRef.current (no 4th manager) — verified by the
 *       orchestrator; recorded as a `checks` note, not a brittle grep test.
 *
 * NON-COVERAGE (intentional): real network, real port-bind, the Rust shell.open
 * half of the chain. Those are out-of-process and covered elsewhere.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Repo-relative absolute paths (computed at hoist time so vi.mock() can use
// them). process.cwd() is the repo root when vitest runs from package.json.
// Mirrors mcp-http-oauth.spec.ts so the SDK import is mocked regardless of
// whether vitest resolves the bare specifier or the absolute sidecar path.
// ---------------------------------------------------------------------------
const paths = vi.hoisted(() => {
  const repoRoot = process.cwd();
  const sidecarMcp = `${repoRoot}/src-tauri/sidecar/node_modules/@modelcontextprotocol/sdk/dist/esm/client`;
  const rootMcp = `${repoRoot}/node_modules/@modelcontextprotocol/sdk/dist/esm/client`;
  return {
    sidecarClientIndex: `${sidecarMcp}/index.js`,
    sidecarClientHttp: `${sidecarMcp}/streamableHttp.js`,
    sidecarClientStdio: `${sidecarMcp}/stdio.js`,
    sidecarClientSse: `${sidecarMcp}/sse.js`,
    rootClientIndex: `${rootMcp}/index.js`,
    rootClientHttp: `${rootMcp}/streamableHttp.js`,
    rootClientStdio: `${rootMcp}/stdio.js`,
    rootClientSse: `${rootMcp}/sse.js`,
  };
});

// ---------------------------------------------------------------------------
// Hoisted SDK mocks — pattern from mcp-http-oauth.spec.ts.
// MockClient.connect: no tokens -> provider.redirectToAuthorization + throw
// UnauthorizedError (the SDK first-time-auth path). With tokens -> succeed.
// ---------------------------------------------------------------------------
const hoisted = vi.hoisted(() => {
  let stateCounter = 0;

  class UnauthorizedError extends Error {
    constructor(message = 'Unauthorized') {
      super(message);
      this.name = 'UnauthorizedError';
    }
  }

  class MockClient {
    async connect(transport: any) {
      const provider = transport.__authProvider;
      const tokens = provider ? await provider.tokens() : null;

      if (!tokens) {
        if (provider) {
          stateCounter += 1;
          const state = provider._lastState || `state-${stateCounter}`;
          await provider.redirectToAuthorization(
            new URL(`https://auth.example/authorize?state=${state}`),
          );
        }
        throw new UnauthorizedError('First-time auth required');
      }

      // Authenticated — no-op success.
      return undefined;
    }

    async close() {
      return undefined;
    }

    async listTools() {
      return { tools: [{ name: 'mock_tool', description: 'mock' }] };
    }

    async callTool() {
      return { content: [{ type: 'text', text: 'ok' }] };
    }
  }

  class MockStreamableHTTPClientTransport {
    __url: URL;
    __authProvider: any;
    __finishAuth = vi.fn(async (code: string) => {
      // Simulate the auth-code -> tokens exchange the real SDK performs.
      await this.__authProvider.saveTokens({
        access_token: `access-${code}`,
        refresh_token: `refresh-${code}`,
        expires_in: 3600,
      });
    });

    constructor(url: URL, opts: any = {}) {
      this.__url = url;
      this.__authProvider = opts.authProvider;
    }

    async finishAuth(code: string) {
      return this.__finishAuth(code);
    }
  }

  class MockStdioClientTransport {
    constructor(_opts: any) {}
  }

  class MockSSEClientTransport {
    constructor(_url: URL) {}
  }

  return {
    UnauthorizedError,
    MockClient,
    MockStreamableHTTPClientTransport,
    MockStdioClientTransport,
    MockSSEClientTransport,
    resetCounters: () => {
      stateCounter = 0;
    },
  };
});

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: hoisted.MockClient,
}));
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: hoisted.MockStreamableHTTPClientTransport,
}));
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: hoisted.MockStdioClientTransport,
}));
vi.mock('@modelcontextprotocol/sdk/client/sse.js', () => ({
  SSEClientTransport: hoisted.MockSSEClientTransport,
}));

vi.mock(paths.sidecarClientIndex, () => ({ Client: hoisted.MockClient }));
vi.mock(paths.sidecarClientHttp, () => ({
  StreamableHTTPClientTransport: hoisted.MockStreamableHTTPClientTransport,
}));
vi.mock(paths.sidecarClientStdio, () => ({
  StdioClientTransport: hoisted.MockStdioClientTransport,
}));
vi.mock(paths.sidecarClientSse, () => ({
  SSEClientTransport: hoisted.MockSSEClientTransport,
}));
vi.mock(paths.rootClientIndex, () => ({ Client: hoisted.MockClient }));
vi.mock(paths.rootClientHttp, () => ({
  StreamableHTTPClientTransport: hoisted.MockStreamableHTTPClientTransport,
}));
vi.mock(paths.rootClientStdio, () => ({
  StdioClientTransport: hoisted.MockStdioClientTransport,
}));
vi.mock(paths.rootClientSse, () => ({
  SSEClientTransport: hoisted.MockSSEClientTransport,
}));

// ---------------------------------------------------------------------------
// Stub CallbackServer — captures pending state, resolves on demand.
// (Real callback-server bind is covered by callback-server.spec.ts unit suite.)
// ---------------------------------------------------------------------------
type StubCallbackServer = {
  isListening: boolean;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  waitForCallback: ReturnType<typeof vi.fn>;
  cancelWaiter: ReturnType<typeof vi.fn>;
  resolveState: (state: string, code: string) => void;
  pendingStates: () => string[];
};

function makeStubCallbackServer(): StubCallbackServer {
  const pending = new Map<string, (value: { state: string; code: string }) => void>();
  return {
    isListening: false,
    start: vi.fn(async function (this: StubCallbackServer) {
      this.isListening = true;
      return 19876;
    }),
    stop: vi.fn(async function (this: StubCallbackServer) {
      this.isListening = false;
    }),
    waitForCallback: vi.fn(async (state: string) => {
      return await new Promise<{ state: string; code: string }>((resolve) => {
        pending.set(state, resolve);
      });
    }),
    cancelWaiter: vi.fn((state: string) => pending.delete(state)),
    resolveState(state: string, code: string) {
      const resolve = pending.get(state);
      if (!resolve) {
        throw new Error(`No pending state ${state}`);
      }
      pending.delete(state);
      resolve({ state, code });
    },
    pendingStates: () => [...pending.keys()],
  };
}

// ---------------------------------------------------------------------------
// Lazy module loaders. getOAuthSingleton is used (not `new OAuthSingleton`) so
// the test exercises the SAME construction path run-pi-engine uses. We pass a
// DEDICATED cacheKey per test (premortem-3 item C) so the module-global
// INSTANCE_CACHE never hands us a singleton bound to another test's emit.
// ---------------------------------------------------------------------------
async function loadModules() {
  const singletonMod = await import(
    '../../../src-tauri/sidecar/engine/mcp-oauth/oauth-singleton.mjs'
  );
  const managerMod = await import(
    '../../../src-tauri/sidecar/engine/external-mcp-manager.mjs'
  );
  const filterMod = await import('../../../src-tauri/sidecar/lib/mcp-cron-filter.mjs');
  const eligMod = await import('../../../src-tauri/sidecar/lib/mcp-oauth-eligibility.mjs');
  return {
    getOAuthSingleton: (singletonMod as any).getOAuthSingleton,
    ExternalMcpManager: (managerMod as any).ExternalMcpManager,
    filterCronUnsafeServers: (filterMod as any).filterCronUnsafeServers,
    isOAuthEligible: (eligMod as any).isOAuthEligible,
  };
}

// ---------------------------------------------------------------------------
// Per-test temp vault scaffolding + the translating emit sdk-runner installs.
// ---------------------------------------------------------------------------
let tempRoots: string[] = [];

function makeVaultRoot() {
  const root = join(tmpdir(), `orion-pi-mcp-oauth-${crypto.randomUUID()}`);
  mkdirSync(root, { recursive: true });
  tempRoots.push(root);
  return root;
}

function tokensPath(vaultRoot: string, server: string) {
  return join(vaultRoot, '.orion', 'mcp-oauth', server, 'tokens.json');
}

/**
 * Mirror of the sdk-runner translation seam (sdk-runner.mjs:1330-1336): the
 * provider fires `mcpOAuthRedirect`; the singleton's emit translates it to
 * `mcpOAuthLaunchBrowser` (the only event Rust acts on — it carries authUrl).
 * `mcpOAuthRedirect` MUST NOT survive to the boundary.
 */
function makeTranslatingEmit(rawEmit: (e: any) => void) {
  return (e: any) => {
    if (e?.type === 'mcpOAuthRedirect') {
      rawEmit({ ...e, type: 'mcpOAuthLaunchBrowser' });
      return;
    }
    rawEmit(e);
  };
}

beforeEach(() => {
  hoisted.resetCounters();
  vi.useRealTimers();
  tempRoots = [];
});

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempRoots) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

// ---------------------------------------------------------------------------
// (a) PRIMARY — boundary-event integration (the premortem-2 tiger guard).
// ---------------------------------------------------------------------------
describe('pi-external-mcp-oauth — boundary-event integration (premortem-2 tiger guard)', () => {
  it(
    'provider browser-open reaches the SINGLETON translating emit as mcpOAuthLaunchBrowser (NOT the manager piEmit)',
    async () => {
      const { getOAuthSingleton, ExternalMcpManager } = await loadModules();
      const vaultRoot = makeVaultRoot();
      const callbackServer = makeStubCallbackServer();

      // The boundary: what the Rust-facing protocol emit sees. The translating
      // wrapper stands in for sdk-runner's mcpOAuthRedirect -> LaunchBrowser xform.
      const boundaryEvents: any[] = [];
      const rawEmit = vi.fn((e: any) => boundaryEvents.push(e));
      const translatingEmit = makeTranslatingEmit(rawEmit);

      // DEDICATED cacheKey (premortem-3 item C) — NEVER 'default'. The
      // module-global INSTANCE_CACHE ignores deps on cache-hit, so reusing
      // 'default' could bind a noop emit from another test → false confidence.
      const singleton = getOAuthSingleton({
        cacheKey: `val005-primary-${crypto.randomUUID()}`,
        vaultRoot,
        log: () => {},
        emit: translatingEmit,
        callbackServerFactory: () => callbackServer,
      });

      // The manager is given a DIFFERENT marker emit. If the provider ever used
      // THIS emit, the browser would never open on Pi (raw piEmit doesn't
      // translate). The whole point of the test is to prove it does NOT.
      const piEmitSpy = vi.fn();
      const manager = new ExternalMcpManager(
        { linear: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' } },
        {
          log: () => {},
          oauthSingleton: singleton,
          emit: piEmitSpy,
        },
      );

      // First connect — no tokens on disk. MockClient.connect drives the
      // provider's redirectToAuthorization (via the manager's #getOAuthProvider
      // -> singleton.registerProvider path), then throws UnauthorizedError. The
      // manager classifies it as 'authenticating' and returns null.
      const conn1 = await manager.connect('linear');
      expect(conn1).toBeNull();

      // === TIGER ASSERTION 1: the boundary saw mcpOAuthLaunchBrowser w/ authUrl ===
      const launchEvents = boundaryEvents.filter(
        (e) => e.type === 'mcpOAuthLaunchBrowser',
      );
      expect(launchEvents).toHaveLength(1);
      expect(launchEvents[0].server).toBe('linear');
      expect(typeof launchEvents[0].authUrl).toBe('string');
      expect(launchEvents[0].authUrl.length).toBeGreaterThan(0);

      // The raw (untranslated) mcpOAuthRedirect MUST NOT survive at the boundary
      // — the singleton emit must have translated it.
      expect(
        boundaryEvents.some((e) => e.type === 'mcpOAuthRedirect'),
      ).toBe(false);

      // === TIGER ASSERTION 2: the manager piEmit NEVER saw a redirect/launch ===
      // This is the assertion a "an emit was passed" unit check would miss: the
      // provider uses the SINGLETON emit, not the manager emit.
      const piEmitTypes = piEmitSpy.mock.calls.map((c) => c[0]?.type);
      expect(piEmitTypes).not.toContain('mcpOAuthRedirect');
      expect(piEmitTypes).not.toContain('mcpOAuthLaunchBrowser');

      // === ASSERTION 3: status is 'authenticating' (so pi-tools re-ask fires) ===
      const status1 = manager.getOAuthStatus('linear');
      expect(status1).toMatchObject({ server: 'linear', status: 'authenticating' });

      // === Now complete the flow: user authorizes -> callback -> tokens persist ===
      await vi.waitFor(() => {
        expect(callbackServer.pendingStates().length).toBe(1);
      });
      const [pendingState] = callbackServer.pendingStates();
      callbackServer.resolveState(pendingState, 'auth-code-success');

      await vi.waitFor(() => {
        expect(boundaryEvents.some((e) => e.type === 'mcpOAuthSuccess')).toBe(true);
      });

      // Tokens persisted at the canonical vault path.
      expect(existsSync(tokensPath(vaultRoot, 'linear'))).toBe(true);
      const persisted = JSON.parse(readFileSync(tokensPath(vaultRoot, 'linear'), 'utf8'));
      expect(persisted.access_token).toBe('access-auth-code-success');

      // === SECOND connect succeeds (tokens now on disk) + carries the Bearer ===
      // A fresh manager bypasses the per-server failure backoff and cached conn.
      const manager2 = new ExternalMcpManager(
        { linear: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' } },
        {
          log: () => {},
          oauthSingleton: singleton,
          emit: vi.fn(),
        },
      );
      const conn2 = await manager2.connect('linear');
      expect(conn2).not.toBeNull();
      expect(manager2.getOAuthStatus('linear')).toMatchObject({ status: 'connected' });

      // The transport's authProvider holds the persisted tokens — i.e. the
      // SECOND connect carries credentials (the SDK injects them as the Bearer).
      const tokensOnTransport = await (conn2 as any).transport.__authProvider.tokens();
      expect(tokensOnTransport?.access_token).toBe('access-auth-code-success');

      await singleton.shutdown();
    },
    30_000,
  );
});

// ---------------------------------------------------------------------------
// (c) REGRESSION — autopilot/cron headless-browser suppression (premortem-3 item A).
//
// T1b widened the provider emit from noop to the singleton's translating emit.
// The ONLY thing preventing a spurious browser-open during a headless
// autopilot/cron run is now the filter + #requiresOAuth double-gate (both keyed
// on isOAuthEligible). Assert the PRIMARY guard holds: an OAuth-eligible server
// is stripped from the map before any ExternalMcpManager is constructed.
// ---------------------------------------------------------------------------
describe('pi-external-mcp-oauth — autopilot/cron headless-browser suppression (premortem-3 item A)', () => {
  it(
    'filterCronUnsafeServers strips the OAuth-eligible server before any manager sees it',
    async () => {
      const { filterCronUnsafeServers, isOAuthEligible } = await loadModules();

      // Confirm the fixture's OAuth server is genuinely OAuth-eligible per the
      // ground-truth predicate (auth:'oauth' -> true; see mcp-oauth-eligibility.mjs).
      const oauthDef = { url: 'https://mcp.linear.app/mcp', auth: 'oauth' };
      expect(isOAuthEligible(oauthDef)).toBe(true);
      // Stdio is NOT OAuth-eligible (no url, has command).
      const stdioDef = { command: 'node', args: ['server.js'] };
      expect(isOAuthEligible(stdioDef)).toBe(false);

      const log = vi.fn();
      const { filtered, removed } = filterCronUnsafeServers(
        { oauthSrv: oauthDef, stdioSrv: stdioDef },
        log,
      );

      // OAuth-eligible server stripped; stdio passes through.
      expect(filtered).not.toHaveProperty('oauthSrv');
      expect(filtered).toHaveProperty('stdioSrv');
      expect(removed).toContain('oauthSrv');
      expect(removed).not.toContain('stdioSrv');
    },
    30_000,
  );
});

// ---------------------------------------------------------------------------
// (b) REGRESSION — cron mcpManager:null.
//
// The cron path (sessionType==='cron') gates ExternalMcpManager construction
// entirely (run-pi-engine.mjs:190/:302 — `ctx.options.sessionType !== 'cron'`),
// so mcpManager stays null and no OAuth/browser flow can be reached in cron.
// This is ALREADY covered by tests/unit/sidecar/query/run-pi-engine.spec.ts
// (VAL-001). NOT duplicated here to avoid re-staging the heavy run-pi-engine
// fixture; the (c) filter test above is the complementary defense-in-depth
// guard for the autopilot-dispatch path that DOES construct a manager.
// ---------------------------------------------------------------------------
