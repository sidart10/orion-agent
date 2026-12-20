import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';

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
      stateCounter += 1;
      const state = `state-${stateCounter}`;
      await transport.__authProvider.redirectToAuthorization(
        new URL(`https://auth.example/authorize?state=${state}`),
      );
      throw new UnauthorizedError();
    }

    async close() {
      return undefined;
    }
  }

  class MockStreamableHTTPClientTransport {
    __url: URL;
    __authProvider: any;
    __finishAuth = vi.fn(async (code: string) => {
      await this.__authProvider.saveTokens({
        access_token: `access-${code}`,
        refresh_token: `refresh-${code}`,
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
vi.mock(
  '/Users/example/Desktop/orion-butler/.ccw/worktrees/queue-exec-QUE-20260429053233/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js',
  () => ({ Client: hoisted.MockClient }),
);
vi.mock(
  '/Users/example/Desktop/orion-butler/.ccw/worktrees/queue-exec-QUE-20260429053233/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js',
  () => ({ StreamableHTTPClientTransport: hoisted.MockStreamableHTTPClientTransport }),
);
vi.mock(
  '/Users/example/Desktop/orion-butler/.ccw/worktrees/queue-exec-QUE-20260429053233/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js',
  () => ({ StdioClientTransport: hoisted.MockStdioClientTransport }),
);
vi.mock(
  '/Users/example/Desktop/orion-butler/.ccw/worktrees/queue-exec-QUE-20260429053233/node_modules/@modelcontextprotocol/sdk/dist/esm/client/sse.js',
  () => ({ SSEClientTransport: hoisted.MockSSEClientTransport }),
);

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

async function loadModules() {
  const singletonMod =
    await import('../../../src-tauri/sidecar/engine/mcp-oauth/oauth-singleton.mjs');
  const managerMod = await import('../../../src-tauri/sidecar/engine/external-mcp-manager.mjs');
  const providerMod =
    await import('../../../src-tauri/sidecar/engine/mcp-oauth/orion-oauth-provider.mjs');
  return {
    OAuthSingleton: (singletonMod as any).OAuthSingleton,
    ExternalMcpManager: (managerMod as any).ExternalMcpManager,
    OrionOAuthProvider: (providerMod as any).OrionOAuthProvider,
  };
}

let tempRoots: string[] = [];

beforeEach(() => {
  vi.useRealTimers();
  tempRoots = [];
});

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempRoots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeVaultRoot() {
  const root = join(tmpdir(), `orion-mcp-oauth-${crypto.randomUUID()}`);
  mkdirSync(root, { recursive: true });
  tempRoots.push(root);
  return root;
}

describe('mcp OAuth singleton lifecycle', () => {
  it('idle_state_oauth_works', async () => {
    const { OAuthSingleton } = await loadModules();
    const callbackServer = makeStubCallbackServer();
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      callbackServerFactory: () => callbackServer,
      clientFactory: () => new hoisted.MockClient(),
      transportFactory: ({ url, provider }: any) =>
        new hoisted.MockStreamableHTTPClientTransport(url, { authProvider: provider }),
    });

    const result = await singleton.startFlow('test-srv', {
      url: 'https://mcp.example.test',
      oauth: { enabled: true },
    });

    expect(result).toEqual({ status: 'started', server: 'test-srv' });
    expect(callbackServer.start).toHaveBeenCalledTimes(1);
    expect(callbackServer.pendingStates()).toHaveLength(1);

    await singleton.shutdown();
  }, 30_000);

  it('oauth_survives_turn_cancel', async () => {
    const { OAuthSingleton, ExternalMcpManager, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const emitted: any[] = [];
    const singleton = new OAuthSingleton({
      vaultRoot,
      emit: (event: any) => emitted.push(event),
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
          onAuthorizationUrl: ({ state }: any) => registerState(state),
        }),
    );

    const transport = new hoisted.MockStreamableHTTPClientTransport(
      new URL('https://mcp.example.test'),
      { authProvider: provider },
    );
    singleton.trackPendingTransport('linear', transport as any);
    await provider.redirectToAuthorization(
      new URL('https://auth.example/authorize?state=cancel-flow-state'),
    );

    const manager = new ExternalMcpManager({}, { log: () => {}, oauthSingleton: singleton });
    await manager.closeAll();

    callbackServer.resolveState('cancel-flow-state', 'code-123');
    await vi.waitFor(() => {
      expect(transport.__finishAuth).toHaveBeenCalledWith('code-123');
    });

    const tokens = JSON.parse(
      readFileSync(join(vaultRoot, '.orion', 'mcp-oauth', 'linear', 'tokens.json'), 'utf8'),
    );
    expect(tokens.access_token).toBe('access-code-123');
    expect(emitted.some((event) => event.type === 'mcpOAuthSuccess')).toBe(true);

    await singleton.shutdown();
  }, 30_000);

  it('auth_change_resets_singleton', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const callbackServer = makeStubCallbackServer();
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      callbackServerFactory: () => callbackServer,
    });

    await singleton.registerProvider(
      'linear',
      ({ registerState, vaultRoot }: any) =>
        new OrionOAuthProvider({
          serverName: 'linear',
          vaultRoot,
          log: () => {},
          awaitCallbackInRedirect: false,
          onAuthorizationUrl: ({ state }: any) => registerState(state),
        }),
    );
    await singleton.registerState('reset-state', 'linear');

    expect(callbackServer.pendingStates()).toEqual(['reset-state']);
    await singleton.reset({ newVaultRoot: makeVaultRoot() });

    expect(singleton.getProvider('linear')).toBeNull();
    expect(singleton.consumeState('reset-state')).toBeNull();
    expect(callbackServer.isListening).toBe(true);

    await singleton.shutdown();
  }, 30_000);

  it('emits_mcp_oauth_redirect_event_on_redirect_to_authorization', async () => {
    // F2 (2026-04-30): provider's redirectToAuthorization fires
    // {type: 'mcpOAuthRedirect', server, authUrl} through the singleton's
    // emit channel. The Rust routing handler then opens the browser via
    // tauri-plugin-opener. This test asserts the sidecar half of the chain.
    const { OAuthSingleton } = await loadModules();
    const callbackServer = makeStubCallbackServer();
    const emitted: any[] = [];
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      emit: (event: any) => emitted.push(event),
      callbackServerFactory: () => callbackServer,
    });

    // Use the singleton's DEFAULT provider factory (no explicit factory).
    // The default factory wires emit: this.#emit into the provider.
    const provider = await singleton.registerProvider('linear');

    await provider.redirectToAuthorization(
      new URL('https://auth.example/authorize?state=redirect-emit-state'),
    );

    const redirectEvents = emitted.filter((e) => e.type === 'mcpOAuthRedirect');
    expect(redirectEvents).toHaveLength(1);
    expect(redirectEvents[0]).toEqual({
      type: 'mcpOAuthRedirect',
      server: 'linear',
      authUrl: 'https://auth.example/authorize?state=redirect-emit-state',
    });

    await singleton.shutdown();
  }, 30_000);

  it('stale_state_evicted_after_ttl', async () => {
    vi.useFakeTimers();
    const { OAuthSingleton } = await loadModules();
    const callbackServer = makeStubCallbackServer();
    let now = 0;
    const logs: string[] = [];
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      now: () => now,
      log: (message: string) => logs.push(message),
      callbackServerFactory: () => callbackServer,
    });

    await singleton.registerState('ttl-state', 'linear');
    expect(callbackServer.pendingStates()).toEqual(['ttl-state']);

    now = 9 * 60_000 + 59_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callbackServer.pendingStates()).toEqual(['ttl-state']);

    now = 10 * 60_000 + 2_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(callbackServer.pendingStates()).toEqual([]);
    expect(logs.some((line) => line.includes('Evicted stale state ttl-state'))).toBe(true);

    await singleton.shutdown();
  }, 30_000);

  it('provider_survives_transport_close', async () => {
    const { OAuthSingleton, ExternalMcpManager, OrionOAuthProvider } = await loadModules();
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      callbackServerFactory: () => makeStubCallbackServer(),
    });

    const provider = await singleton.registerProvider(
      'linear',
      ({ vaultRoot }: any) =>
        new OrionOAuthProvider({
          serverName: 'linear',
          vaultRoot,
          log: () => {},
          awaitCallbackInRedirect: false,
        }),
    );

    const manager = new ExternalMcpManager({}, { log: () => {}, oauthSingleton: singleton });
    await manager.closeAll();

    expect(singleton.getProvider('linear')).toBe(provider);

    await singleton.shutdown();
  }, 30_000);

  // F4 — registerProvider dedup on concurrent same-name calls.
  it('register_provider_dedups_concurrent_calls', async () => {
    const { OAuthSingleton } = await loadModules();
    const factory = vi.fn(async () => ({
      setVaultRoot: () => undefined,
      invalidateCredentials: vi.fn(),
    }));
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      callbackServerFactory: () => makeStubCallbackServer(),
    });

    const [a, b, c] = await Promise.all([
      singleton.registerProvider('linear', factory as any),
      singleton.registerProvider('linear', factory as any),
      singleton.registerProvider('linear', factory as any),
    ]);

    expect(factory).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
    await singleton.shutdown();
  }, 30_000);

  // F6 — handleCallback on finishAuth failure clears the on-disk verifier.
  it('callback_failure_sweeps_stale_verifier', async () => {
    const { OAuthSingleton } = await loadModules();
    const callbackServer = makeStubCallbackServer();
    const provider = {
      invalidateCredentials: vi.fn(async () => undefined),
      setVaultRoot: () => undefined,
    };
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      callbackServerFactory: () => callbackServer,
    });
    await singleton.registerProvider('linear', () => provider as any);

    const failingTransport = {
      finishAuth: vi.fn(async () => {
        throw new Error('upstream 5xx during token exchange');
      }),
    };
    singleton.trackPendingTransport('linear', failingTransport as any);
    await singleton.registerState('cb-fail-state', 'linear');

    const ok = await singleton.handleCallback('cb-fail-state', 'code-xyz');
    expect(ok).toBe(false);
    expect(failingTransport.finishAuth).toHaveBeenCalledOnce();
    expect(provider.invalidateCredentials).toHaveBeenCalledWith('verifier');

    await singleton.shutdown();
  }, 30_000);

  // F1 — RFC 7009 revocation endpoint is hit when revokeTokens is called.
  it('revoke_tokens_posts_to_revocation_endpoint', async () => {
    const { OAuthSingleton } = await loadModules();
    const vaultRoot = makeVaultRoot();
    // Pre-seed tokens.json + client.json
    const dir = join(vaultRoot, '.orion', 'mcp-oauth', 'linear');
    mkdirSync(dir, { recursive: true });
    // Use the production storage path so we exercise the real read code.
    const { TokenStorage } =
      await import('../../../src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs');
    const storage = new (TokenStorage as any)({ vaultRoot, serverName: 'linear', log: () => {} });
    await storage.writeTokens({
      access_token: 'access-abc',
      refresh_token: 'refresh-xyz',
    });
    await storage.writeClient({ client_id: 'orion-linear-client' });

    const fetchFn = vi.fn(async (url: string, opts: any) => {
      const body = new URLSearchParams(opts.body as string);
      return {
        status: 200,
        ok: true,
        text: async () => '',
        __url: url,
        __body: body,
      } as any;
    });
    const discoverMetadataFn = vi.fn(async () => ({
      revocation_endpoint: 'https://auth.example.test/oauth/revoke',
    }));

    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => makeStubCallbackServer(),
      fetchFn,
      discoverMetadataFn,
    });

    const result = await singleton.revokeTokens('linear', {
      url: 'https://mcp.example.test',
    });

    expect(result.revoked).toBe(true);
    expect(discoverMetadataFn).toHaveBeenCalledWith(
      'https://mcp.example.test',
      expect.objectContaining({ fetchFn }),
    );
    expect(fetchFn).toHaveBeenCalledOnce();
    const [calledUrl, calledOpts] = fetchFn.mock.calls[0];
    expect(calledUrl).toBe('https://auth.example.test/oauth/revoke');
    const sentBody = new URLSearchParams(calledOpts.body as string);
    // RFC 7009: prefers refresh_token, includes client_id when known.
    expect(sentBody.get('token')).toBe('refresh-xyz');
    expect(sentBody.get('token_type_hint')).toBe('refresh_token');
    expect(sentBody.get('client_id')).toBe('orion-linear-client');

    await singleton.shutdown();
  }, 30_000);

  it('revoke_tokens_skips_when_no_revocation_endpoint', async () => {
    const { OAuthSingleton } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const dir = join(vaultRoot, '.orion', 'mcp-oauth', 'linear');
    mkdirSync(dir, { recursive: true });
    const { TokenStorage } =
      await import('../../../src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs');
    const storage = new (TokenStorage as any)({ vaultRoot, serverName: 'linear', log: () => {} });
    await storage.writeTokens({ access_token: 'a', refresh_token: 'r' });

    const fetchFn = vi.fn();
    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => makeStubCallbackServer(),
      fetchFn,
      discoverMetadataFn: async () => ({/* no revocation_endpoint */}),
    });

    const result = await singleton.revokeTokens('linear', {
      url: 'https://mcp.example.test',
    });

    expect(result.revoked).toBe(false);
    expect(result.reason).toBe('no_revocation_endpoint');
    expect(fetchFn).not.toHaveBeenCalled();

    await singleton.shutdown();
  }, 30_000);

  it('revoke_tokens_swallows_network_failure', async () => {
    const { OAuthSingleton } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const dir = join(vaultRoot, '.orion', 'mcp-oauth', 'linear');
    mkdirSync(dir, { recursive: true });
    const { TokenStorage } =
      await import('../../../src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs');
    const storage = new (TokenStorage as any)({ vaultRoot, serverName: 'linear', log: () => {} });
    await storage.writeTokens({ refresh_token: 'r' });

    const fetchFn = vi.fn(async () => {
      throw Object.assign(new Error('connection refused'), { name: 'TypeError' });
    });
    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => makeStubCallbackServer(),
      fetchFn,
      discoverMetadataFn: async () => ({
        revocation_endpoint: 'https://auth.example.test/oauth/revoke',
      }),
    });

    const result = await singleton.revokeTokens('linear', {
      url: 'https://mcp.example.test',
    });

    expect(result.revoked).toBe(false);
    expect(result.reason).toBe('network_error');

    await singleton.shutdown();
  }, 30_000);

  it('revoke_tokens_skips_when_no_tokens_on_disk', async () => {
    const { OAuthSingleton } = await loadModules();
    const fetchFn = vi.fn();
    const singleton = new OAuthSingleton({
      vaultRoot: makeVaultRoot(),
      callbackServerFactory: () => makeStubCallbackServer(),
      fetchFn,
      discoverMetadataFn: async () => {
        throw new Error('discovery should not be called when no tokens');
      },
    });

    const result = await singleton.revokeTokens('linear', {
      url: 'https://mcp.example.test',
    });

    expect(result.revoked).toBe(false);
    expect(result.reason).toBe('no_tokens');
    expect(fetchFn).not.toHaveBeenCalled();

    await singleton.shutdown();
  }, 30_000);
});
