/**
 * Integration tests for the full MCP HTTP+OAuth round-trip (IMPL-008).
 *
 * Coverage matrix (vs IMPL-008 convergence criteria):
 *   1. Full HTTP+OAuth round-trip with a mocked authorization server:
 *      - configure server with {url, auth:'oauth'}
 *      - instantiate OAuthSingleton + ExternalMcpManager
 *      - first connect -> UnauthorizedError -> singleton-driven OAuth flow
 *      - simulate user authorization -> callback -> finishAuth(code) -> tokens persist
 *      - second connect succeeds (transparent reuse)
 *      - emit chain: mcpOAuthSuccess fires server-scoped
 *
 *   2. P0-11 refresh-failure -> needs-auth transition:
 *      - successful flow saves tokens
 *      - refresh-token endpoint stubbed to return invalid_grant
 *      - tool call forces refresh
 *      - asserts: tokens.json removed, getOAuthStatus() === 'needs-auth',
 *        mcpOAuthError {code:'needs_reauth'} emitted exactly once
 *
 *   3. P0-13 concurrent two-server demux:
 *      - two mock OAuth-protected servers (A, B)
 *      - both fail with UnauthorizedError on first call
 *      - simulate user authorizing BOTH in arbitrary interleaved order
 *      - asserts: each server gets ONE mcpOAuthSuccess event with its OWN
 *        server name, no cross-talk in state-multiplex
 *      - both tokens persist to their own per-server vault dirs
 *
 *   4. P0-12 stale-verifier sweep on flow START:
 *      - pre-seed {vault}/.orion/mcp-oauth/<server>/code-verifier.json with stale value
 *      - trigger fresh OAuth flow
 *      - asserts: stale verifier NOT used (would have rejected); on-disk verifier
 *        is the NEW one (or absent post-saveTokens cleanup)
 *
 *   5. P0-15 SDK-contract no-double-fire:
 *      - extends P0-11 — spies on tokenStorage.clear* AND provider.invalidateCredentials
 *      - asserts: invalidateCredentials('tokens') called once (by SDK auto-fire),
 *        Manager NEVER called clear*() directly
 *
 *   6. Cron filter integration:
 *      - filterCronUnsafeServers excludes OAuth servers from cron mcpServers map
 *
 *   7. Langfuse mask security gate:
 *      - scrubAlwaysSensitive redacts Authorization headers / access_token /
 *        refresh_token / code_verifier from Langfuse trace payloads regardless
 *        of MASK_LEVEL. (Verifies the P0-5 contract end-to-end.)
 *
 * NON-COVERAGE (intentionally):
 *   - Real network calls — all auth server interactions mocked at the SDK
 *     transport boundary. Real-server smoke is in mcp-linear-smoke.spec.ts.
 *   - Browser launch — F2 (2026-04-30): the provider's `openBrowser` seam was
 *     deleted; browser launch is Rust-owned via tauri-plugin-opener. The test
 *     seam is now `emit:` — provider emits `mcpOAuthRedirect` events that the
 *     test ignores (or captures via an emit stub when needed).
 *   - Callback HTTP server real port bind — replaced with a stub callbackServer
 *     that captures pending state and resolves on demand. (Real port-binding
 *     is covered by tests/unit/sidecar/engine/mcp-oauth/callback-server.spec.ts.)
 *
 * Pattern: vi.hoisted mocks for SDK transport classes (matches the existing
 * mcp-oauth-singleton-lifecycle.spec.ts pattern).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Repo-relative absolute paths (computed at hoist time so vi.mock() can use
// them). process.cwd() is the repo root when vitest runs from package.json.
// Hoisting these via vi.hoisted ensures they're available before vi.mock().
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
// Hoisted SDK mocks — must be declared before any module-import that loads the
// SDK. Pattern follows mcp-oauth-singleton-lifecycle.spec.ts.
// ---------------------------------------------------------------------------

const hoisted = vi.hoisted(() => {
  let stateCounter = 0;
  let nextRefreshShouldFail = false;

  class UnauthorizedError extends Error {
    constructor(message = 'Unauthorized') {
      super(message);
      this.name = 'UnauthorizedError';
    }
  }

  /**
   * Mock SDK Client. On connect():
   *   - reads tokens via the transport's authProvider.tokens()
   *   - if no tokens -> trigger redirectToAuthorization + throw UnauthorizedError
   *     (mirrors SDK's first-time auth path)
   *   - if tokens AND nextRefreshShouldFail -> auto-fire
   *     invalidateCredentials('tokens') (matches SDK auth.js:153 InvalidGrantError)
   *     then throw UnauthorizedError
   *   - else succeed
   */
  class MockClient {
    __serverName: string | null = null;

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

      if (nextRefreshShouldFail) {
        nextRefreshShouldFail = false;
        // Matches SDK auth.js:153 — on InvalidGrantError, auto-fire
        // invalidateCredentials('tokens') BEFORE throwing UnauthorizedError.
        if (provider && typeof provider.invalidateCredentials === 'function') {
          await provider.invalidateCredentials('tokens');
        }
        throw new UnauthorizedError('Refresh token rejected (invalid_grant)');
      }

      // Authenticated — no-op success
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
      // Simulate auth-code -> tokens exchange.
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
    setNextRefreshShouldFail: (v: boolean) => {
      nextRefreshShouldFail = v;
    },
    resetCounters: () => {
      stateCounter = 0;
      nextRefreshShouldFail = false;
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

// Absolute path mocks — vitest's resolver loads the SDK from the sidecar's
// node_modules via server.deps.inline; the bare-specifier alias above does not
// always intercept the absolute resolution. Mirror the unit-spec pattern so the
// manager's `import { Client } from '@modelcontextprotocol/sdk/...'` is mocked
// regardless of the resolution path.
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
// Lazy module loaders — one per spec to ensure clean state via vi.resetModules.
// ---------------------------------------------------------------------------

async function loadModules() {
  const singletonMod =
    await import('../../../src-tauri/sidecar/engine/mcp-oauth/oauth-singleton.mjs');
  const managerMod = await import('../../../src-tauri/sidecar/engine/external-mcp-manager.mjs');
  const providerMod =
    await import('../../../src-tauri/sidecar/engine/mcp-oauth/orion-oauth-provider.mjs');
  const filterMod = await import('../../../src-tauri/sidecar/lib/mcp-cron-filter.mjs');
  const langfuseMod = await import('../../../src-tauri/sidecar/observability/langfuse-init.mjs');
  return {
    OAuthSingleton: (singletonMod as any).OAuthSingleton,
    ExternalMcpManager: (managerMod as any).ExternalMcpManager,
    OrionOAuthProvider: (providerMod as any).OrionOAuthProvider,
    filterCronUnsafeServers: (filterMod as any).filterCronUnsafeServers,
    scrubAlwaysSensitive: (langfuseMod as any)._scrubAlwaysSensitive,
    maskProductionData: (langfuseMod as any)._maskProductionData,
  };
}

// ---------------------------------------------------------------------------
// Per-test temp vault scaffolding
// ---------------------------------------------------------------------------

let tempRoots: string[] = [];

function makeVaultRoot() {
  const root = join(tmpdir(), `orion-mcp-http-oauth-${crypto.randomUUID()}`);
  mkdirSync(root, { recursive: true });
  tempRoots.push(root);
  return root;
}

function tokensPath(vaultRoot: string, server: string) {
  return join(vaultRoot, '.orion', 'mcp-oauth', server, 'tokens.json');
}

function verifierPath(vaultRoot: string, server: string) {
  return join(vaultRoot, '.orion', 'mcp-oauth', server, 'code-verifier.json');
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
// Test 1 — Full HTTP + OAuth round-trip
// ---------------------------------------------------------------------------

describe('mcp-http-oauth integration — full round-trip', () => {
  it('completes a full OAuth flow: UnauthorizedError -> browser redirect -> callback -> tokens persisted', async () => {
    const { OAuthSingleton, ExternalMcpManager, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const emitted: any[] = [];

    const singleton = new OAuthSingleton({
      vaultRoot,
      emit: (e: any) => emitted.push(e),
      callbackServerFactory: () => callbackServer,
    });

    // Pre-register the provider with non-blocking redirect (singleton owns waiter).
    const provider = await singleton.registerProvider(
      'linear',
      ({ registerState }: any) =>
        new OrionOAuthProvider({
          serverName: 'linear',
          vaultRoot,
          log: () => {},
          awaitCallbackInRedirect: false,
          emit: () => {}, // F2: no-op IPC emit (Rust opener.open_url is the real launcher; not exercised in this unit test)
          onAuthorizationUrl: ({ state }: any) => registerState(state),
        }),
    );

    // Construct the per-turn manager with an OAuth-protected HTTP server config.
    const manager = new ExternalMcpManager(
      { linear: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' } },
      {
        log: () => {},
        emit: (e: any) => emitted.push(e),
        oauthSingleton: singleton,
      },
    );

    // First connect — no tokens on disk -> SDK fires Unauthorized -> singleton
    // queues a pending state. Manager classifies as 'authenticating' (P0-11).
    const conn1 = await manager.connect('linear');
    expect(conn1).toBeNull(); // OAuth flow in flight
    expect(callbackServer.pendingStates()).toHaveLength(1);

    const status1 = manager.getOAuthStatus('linear');
    expect(status1).toMatchObject({ server: 'linear', status: 'authenticating' });

    // Pretend the user authorized in browser; mock the auth server's callback.
    const [pendingState] = callbackServer.pendingStates();
    callbackServer.resolveState(pendingState, 'auth-code-success');

    // Wait until the singleton's handleCallback has finished the exchange.
    await vi.waitFor(() => {
      expect(emitted.some((e) => e.type === 'mcpOAuthSuccess')).toBe(true);
    });

    // Tokens MUST be persisted at the canonical vault path.
    const persisted = JSON.parse(readFileSync(tokensPath(vaultRoot, 'linear'), 'utf8'));
    expect(persisted.access_token).toBe('access-auth-code-success');
    expect(persisted.refresh_token).toBe('refresh-auth-code-success');

    // Success event is server-scoped per P0-13.
    const successEvt = emitted.find((e) => e.type === 'mcpOAuthSuccess');
    expect(successEvt).toEqual({ type: 'mcpOAuthSuccess', server: 'linear' });

    // Provider survives across managers (process-scoped).
    expect(singleton.getProvider('linear')).toBe(provider);

    await singleton.shutdown();
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Test 2 — P0-11 + P0-15: refresh-failure -> needs-auth + no-double-fire
// ---------------------------------------------------------------------------

describe('mcp-http-oauth integration — P0-11 refresh-failure (+ P0-15 no-double-fire)', () => {
  it('on refresh-failure: tokens.json removed, getOAuthStatus -> needs-auth, mcpOAuthError emitted once, manager NEVER calls tokenStorage.clear*()', async () => {
    const { OAuthSingleton, ExternalMcpManager, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const emitted: any[] = [];

    const singleton = new OAuthSingleton({
      vaultRoot,
      emit: (e: any) => emitted.push(e),
      callbackServerFactory: () => callbackServer,
    });

    const provider = await singleton.registerProvider(
      'linear',
      ({ registerState }: any) =>
        new OrionOAuthProvider({
          serverName: 'linear',
          vaultRoot,
          log: () => {},
          awaitCallbackInRedirect: false,
          emit: () => {},
          onAuthorizationUrl: ({ state }: any) => registerState(state),
        }),
    );

    // === Phase 1: complete a successful auth flow ===
    // Manager connects, MockClient throws Unauthorized + redirect, callback
    // resolves -> tokens persisted via singleton.handleCallback.
    const manager = new ExternalMcpManager(
      { linear: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' } },
      {
        log: () => {},
        emit: (e: any) => emitted.push(e),
        oauthSingleton: singleton,
      },
    );

    const firstConnect = manager.connect('linear');
    await vi.waitFor(() => {
      expect(callbackServer.pendingStates().length).toBe(1);
    });
    const [pendingState] = callbackServer.pendingStates();
    callbackServer.resolveState(pendingState, 'phase-1-code');
    await firstConnect;
    await vi.waitFor(() => expect(emitted.some((e) => e.type === 'mcpOAuthSuccess')).toBe(true));
    expect(existsSync(tokensPath(vaultRoot, 'linear'))).toBe(true);

    // Second manager (fresh transport, bypasses #failureTracker / cached
    // conn) — connect succeeds because tokens are now on disk.
    const manager2 = new ExternalMcpManager(
      { linear: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' } },
      {
        log: () => {},
        emit: (e: any) => emitted.push(e),
        oauthSingleton: singleton,
      },
    );
    const conn = await manager2.connect('linear');
    expect(conn).not.toBeNull();
    expect(manager2.getOAuthStatus('linear')).toMatchObject({
      status: 'connected',
    });

    // === Phase 2: induce refresh failure ===
    // The singleton's registerProvider() calls provider.setVaultRoot() each
    // time, which REPLACES provider._tokenStorage with a fresh instance.
    // To keep our spies attached, we neutralize setVaultRoot before
    // installing spies so `_tokenStorage` stays put across the upcoming
    // connect call (manager2 will re-register the provider, but the
    // tokenStorage instance won't change).
    (provider as any).setVaultRoot = () => {};

    const tokenStorage = (provider as any)._tokenStorage;
    const origInvalidate = (provider as any).invalidateCredentials.bind(provider);
    const origClearTokens = tokenStorage.clearTokens.bind(tokenStorage);
    const origClearAll = tokenStorage.clear.bind(tokenStorage);
    const origClearClient = tokenStorage.clearClient.bind(tokenStorage);
    const origClearVerifier = tokenStorage.clearCodeVerifier.bind(tokenStorage);

    const invalidateSpy = vi
      .spyOn(provider as any, 'invalidateCredentials')
      .mockImplementation((scope: any) => origInvalidate(scope));
    const clearTokensSpy = vi
      .spyOn(tokenStorage, 'clearTokens')
      .mockImplementation(() => origClearTokens());
    const clearAllSpy = vi.spyOn(tokenStorage, 'clear').mockImplementation(() => origClearAll());
    const clearClientSpy = vi
      .spyOn(tokenStorage, 'clearClient')
      .mockImplementation(() => origClearClient());
    const clearVerifierSpy = vi
      .spyOn(tokenStorage, 'clearCodeVerifier')
      .mockImplementation(() => origClearVerifier());

    const emittedBeforeRefresh = emitted.length;

    // Tell MockClient: next connect should fail with InvalidGrant ->
    // SDK auto-fires invalidateCredentials('tokens') -> throws Unauthorized.
    hoisted.setNextRefreshShouldFail(true);

    // Drop manager2's cached connection so the next connect re-runs the
    // transport setup.
    await manager2.closeAll();

    const conn2 = await manager2.connect('linear');
    expect(conn2).toBeNull();

    // Assert the refresh-failure event was emitted exactly once.
    const refreshErrorEvents = emitted
      .slice(emittedBeforeRefresh)
      .filter((e) => e.type === 'mcpOAuthError' && e.code === 'needs_reauth');
    expect(refreshErrorEvents).toHaveLength(1);
    expect(refreshErrorEvents[0]).toMatchObject({
      type: 'mcpOAuthError',
      server: 'linear',
      code: 'needs_reauth',
    });

    // Tokens removed from disk by SDK auto-fire path.
    expect(existsSync(tokensPath(vaultRoot, 'linear'))).toBe(false);

    // Status flipped to 'needs_auth' (underscore per F3 standardization, commit c8cd383e).
    expect(manager2.getOAuthStatus('linear')).toMatchObject({
      status: 'needs_auth',
    });

    // P0-15 contract verification:
    //   - provider.invalidateCredentials('tokens') called exactly once (by SDK auto-fire mock)
    //   - tokenStorage.clearTokens called exactly once (by the provider, via spy passthrough)
    //   - Manager NEVER called any other tokenStorage.clear*() directly
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith('tokens');
    expect(clearTokensSpy).toHaveBeenCalledTimes(1);
    expect(clearAllSpy).not.toHaveBeenCalled();
    expect(clearClientSpy).not.toHaveBeenCalled();
    expect(clearVerifierSpy).not.toHaveBeenCalled();

    invalidateSpy.mockRestore();
    clearTokensSpy.mockRestore();
    clearAllSpy.mockRestore();
    clearClientSpy.mockRestore();
    clearVerifierSpy.mockRestore();
    await singleton.shutdown();
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Test 3 — P0-13 concurrent two-server demux
// ---------------------------------------------------------------------------

describe('mcp-http-oauth integration — P0-13 concurrent two-server demux', () => {
  it('two OAuth servers authorize in interleaved order: each gets ONE mcpOAuthSuccess with own server name, no cross-talk', async () => {
    const { OAuthSingleton, ExternalMcpManager, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const emitted: any[] = [];

    const singleton = new OAuthSingleton({
      vaultRoot,
      emit: (e: any) => emitted.push(e),
      callbackServerFactory: () => callbackServer,
    });

    // Pre-register both providers.
    for (const name of ['serverA', 'serverB']) {
      await singleton.registerProvider(
        name,
        ({ registerState }: any) =>
          new OrionOAuthProvider({
            serverName: name,
            vaultRoot,
            log: () => {},
            awaitCallbackInRedirect: false,
            emit: () => {},
            onAuthorizationUrl: ({ state }: any) => registerState(state),
          }),
      );
    }

    const manager = new ExternalMcpManager(
      {
        serverA: { url: 'https://a.example/mcp', auth: 'oauth' },
        serverB: { url: 'https://b.example/mcp', auth: 'oauth' },
      },
      {
        log: () => {},
        emit: (e: any) => emitted.push(e),
        oauthSingleton: singleton,
      },
    );

    // Trigger BOTH OAuth flows; manager.connect returns null for OAuth-pending.
    const [respA, respB] = await Promise.all([
      manager.connect('serverA'),
      manager.connect('serverB'),
    ]);
    expect(respA).toBeNull();
    expect(respB).toBeNull();

    // Two pending states should be queued (one per server).
    await vi.waitFor(() => {
      expect(callbackServer.pendingStates().length).toBe(2);
    });
    const pendingStates = callbackServer.pendingStates();
    expect(pendingStates.length).toBe(2);

    // Resolve B FIRST, then A (interleaved order).
    // We don't know which state belongs to which server from outside the
    // singleton, so we resolve both with distinct codes; each server's
    // success event identifies the server and tokens land in distinct dirs.
    callbackServer.resolveState(pendingStates[0], 'code-first');
    callbackServer.resolveState(pendingStates[1], 'code-second');

    // Wait for both success events.
    await vi.waitFor(() => {
      const successes = emitted.filter((e) => e.type === 'mcpOAuthSuccess');
      expect(successes.length).toBe(2);
    });

    const successes = emitted.filter((e) => e.type === 'mcpOAuthSuccess');
    const successServerNames = successes.map((e) => e.server).sort();
    expect(successServerNames).toEqual(['serverA', 'serverB']);

    // Each server name MUST appear exactly once in mcpOAuthSuccess emissions
    // (no cross-talk / double emit).
    const serverACount = successes.filter((e) => e.server === 'serverA').length;
    const serverBCount = successes.filter((e) => e.server === 'serverB').length;
    expect(serverACount).toBe(1);
    expect(serverBCount).toBe(1);

    // Tokens persisted to per-server dirs (no overwrite/merge bug).
    expect(existsSync(tokensPath(vaultRoot, 'serverA'))).toBe(true);
    expect(existsSync(tokensPath(vaultRoot, 'serverB'))).toBe(true);

    const tokensA = JSON.parse(readFileSync(tokensPath(vaultRoot, 'serverA'), 'utf8'));
    const tokensB = JSON.parse(readFileSync(tokensPath(vaultRoot, 'serverB'), 'utf8'));
    // Both have a real access token; the codes are distinct.
    expect(tokensA.access_token).toMatch(/^access-/);
    expect(tokensB.access_token).toMatch(/^access-/);
    expect(tokensA.access_token).not.toBe(tokensB.access_token);

    await singleton.shutdown();
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Test 4 — P0-12 stale-verifier sweep on flow START
// ---------------------------------------------------------------------------

describe('mcp-http-oauth integration — P0-12 stale-verifier sweep', () => {
  it('pre-seeded stale code-verifier.json is swept BEFORE the SDK lands a fresh verifier', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();

    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => callbackServer,
    });

    // Pre-seed a stale verifier file as if a prior sidecar crashed mid-flow.
    const dir = join(vaultRoot, '.orion', 'mcp-oauth', 'linear');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      verifierPath(vaultRoot, 'linear'),
      JSON.stringify({ verifier: 'STALE-FROM-PRIOR-CRASH' }),
      { mode: 0o600 },
    );
    expect(existsSync(verifierPath(vaultRoot, 'linear'))).toBe(true);

    // Construct a fresh provider tied to this vault.
    const provider = await singleton.registerProvider(
      'linear',
      ({ registerState }: any) =>
        new OrionOAuthProvider({
          serverName: 'linear',
          vaultRoot,
          log: () => {},
          awaitCallbackInRedirect: false,
          emit: () => {},
          onAuthorizationUrl: ({ state }: any) => registerState(state),
        }),
    );

    // P0-12 (corrected 2026-06-12): the bundled SDK saves the FRESH
    // verifier immediately BEFORE redirectToAuthorization (auth.js:309-310),
    // so the stale crash-orphan is replaced by atomic overwrite at save
    // time — and redirect MUST NOT touch the verifier (the old in-redirect
    // sweep deleted the fresh verifier and broke every token exchange).
    await provider.saveCodeVerifier('FRESH-SDK-VERIFIER');
    const flowState = 'p012-fresh-state';
    const flow = provider.redirectToAuthorization(
      new URL(`https://auth.example/authorize?state=${flowState}`),
    );

    // Allow the register microtasks to run.
    await new Promise((r) => setImmediate(r));
    // The FRESH verifier must still be on disk (exchange reads it after
    // the callback); the stale value must be gone (overwritten at save).
    const onDisk = readFileSync(verifierPath(vaultRoot, 'linear'), 'utf8');
    expect(onDisk).toContain('FRESH-SDK-VERIFIER');
    expect(onDisk).not.toContain('STALE-FROM-PRIOR-CRASH');

    // Settle the flow cleanly so the test promise resolves.
    callbackServer.resolveState(flowState, 'p012-fresh-code');
    // Wait for the singleton handleCallback path; at that point tokens may
    // or may not be on disk depending on whether we wired a transport — for
    // this test we don't (we're only validating the pre-redirect sweep).
    // Cancel the waiter to prevent leaked timers and ensure the flow's
    // awaitCallbackInRedirect=false path returns promptly.
    try {
      await flow;
    } catch {
      /* ignore — provider only opened browser, didn't await */
    }

    await singleton.shutdown();
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Test 5 — Cron filter integration
// ---------------------------------------------------------------------------

describe('mcp-http-oauth integration — cron filter excludes OAuth servers', () => {
  it('filterCronUnsafeServers drops HTTP/OAuth servers from a mixed mcpServers map (sessionType=cron parity)', async () => {
    const { filterCronUnsafeServers } = await loadModules();
    const log = vi.fn();
    const { filtered, removed } = filterCronUnsafeServers(
      {
        // SAFE — stdio
        filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
        github: { command: 'npx', args: ['-y', '@mcp/github'] },
        // UNSAFE — OAuth
        linear: { url: 'https://mcp.linear.app/mcp', auth: 'oauth' },
        // UNSAFE — plain HTTP (broader-than-D5 deny)
        plain_http: { url: 'https://example.com/mcp' },
      },
      log,
    );

    expect(Object.keys(filtered).sort()).toEqual(['filesystem', 'github']);
    expect(removed.sort()).toEqual(['linear', 'plain_http']);
    expect(log).toHaveBeenCalledTimes(1);
    const logMsg = String(log.mock.calls[0][0]);
    expect(logMsg).toMatch(/Removed 2 HTTP\/OAuth server/i);
    expect(logMsg).toContain('linear');
    expect(logMsg).toContain('plain_http');
  }, 30_000);
});

// ---------------------------------------------------------------------------
// Test 6 — Langfuse mask security gate
// ---------------------------------------------------------------------------

describe('mcp-http-oauth integration — Langfuse mask redacts OAuth fields', () => {
  it('scrubAlwaysSensitive redacts Authorization headers / access_token / refresh_token / code_verifier at every level', async () => {
    const { scrubAlwaysSensitive } = await loadModules();

    // Simulate a Langfuse trace payload that an MCP HTTP+OAuth call could
    // produce — request headers + token storage round-trip.
    const trace = {
      request: {
        method: 'POST',
        url: 'https://mcp.linear.app/mcp',
        headers: {
          Authorization: 'Bearer ya29.access-token-LEAK',
          'content-type': 'application/json',
        },
      },
      oauth: {
        access_token: 'ya29.access-token-LEAK-2',
        refresh_token: '1//refresh-token-LEAK',
        code_verifier: 'PKCE-VERIFIER-46-CHARS-ABCDEFGHIJKLMNOPQRSTUV',
        state: 'csrf-1234',
        client_id: 'client-public-id', // public per RFC 7591 — not in scrub list
      },
      innerArray: [
        { headers: { Authorization: 'Bearer secret-1' }, ok: true },
        { headers: { Authorization: 'Bearer secret-2' }, ok: false },
      ],
    };

    const scrubbed = scrubAlwaysSensitive(trace);

    // Top-level Authorization redacted.
    expect(scrubbed.request.headers.Authorization).toBe('[REDACTED]');
    // Public fields preserved.
    expect(scrubbed.request.headers['content-type']).toBe('application/json');
    expect(scrubbed.request.url).toBe('https://mcp.linear.app/mcp');

    // OAuth bag scrubbed.
    expect(scrubbed.oauth.access_token).toBe('[REDACTED]');
    expect(scrubbed.oauth.refresh_token).toBe('[REDACTED]');
    expect(scrubbed.oauth.code_verifier).toBe('[REDACTED]');
    // Non-secret fields preserved.
    expect(scrubbed.oauth.state).toBe('csrf-1234');
    expect(scrubbed.oauth.client_id).toBe('client-public-id');

    // Array elements scrubbed.
    expect(scrubbed.innerArray[0].headers.Authorization).toBe('[REDACTED]');
    expect(scrubbed.innerArray[1].headers.Authorization).toBe('[REDACTED]');
    expect(scrubbed.innerArray[0].ok).toBe(true);
    expect(scrubbed.innerArray[1].ok).toBe(false);

    // No mutation of the input.
    expect(trace.request.headers.Authorization).toBe('Bearer ya29.access-token-LEAK');
  }, 30_000);
});
