import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import crypto from 'node:crypto';

type StubCallbackServer = {
  isListening: boolean;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  waitForCallback: ReturnType<typeof vi.fn>;
  cancelWaiter: ReturnType<typeof vi.fn>;
  resolveState: (state: string, code: string) => void;
  pendingStates: () => string[];
};

async function loadModules() {
  const singletonMod = await import(
    '../../../src-tauri/sidecar/engine/mcp-oauth/oauth-singleton.mjs'
  );
  const providerMod = await import(
    '../../../src-tauri/sidecar/engine/mcp-oauth/orion-oauth-provider.mjs'
  );
  const bridgeMod = await import(
    '../../../src-tauri/sidecar/engine/mcp-bridge.mjs'
  );
  return {
    OAuthSingleton: (singletonMod as any).OAuthSingleton,
    OrionOAuthProvider: (providerMod as any).OrionOAuthProvider,
    McpToolError: (bridgeMod as any).McpToolError,
  };
}

function makeStubCallbackServer(): StubCallbackServer {
  const pending = new Map<
    string,
    {
      resolve: (value: { state: string; code: string }) => void;
      reject: (error: Error) => void;
    }
  >();

  return {
    isListening: false,
    start: vi.fn(async function (this: StubCallbackServer) {
      this.isListening = true;
      return 19876;
    }),
    stop: vi.fn(async function (this: StubCallbackServer) {
      this.isListening = false;
      for (const [state, entry] of pending) {
        entry.reject(new Error('OAuth callback server stopped before callback arrived'));
        pending.delete(state);
      }
    }),
    waitForCallback: vi.fn(async (state: string) => {
      return await new Promise<{ state: string; code: string }>((resolve, reject) => {
        pending.set(state, { resolve, reject });
      });
    }),
    cancelWaiter: vi.fn((state: string) => pending.delete(state)),
    resolveState(state: string, code: string) {
      const entry = pending.get(state);
      if (!entry) {
        throw new Error(`No pending state ${state}`);
      }
      pending.delete(state);
      entry.resolve({ state, code });
    },
    pendingStates: () => [...pending.keys()],
  };
}

let tempRoots: string[] = [];

beforeEach(() => {
  tempRoots = [];
});

afterEach(() => {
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

function makeTransport() {
  return { finishAuth: vi.fn() };
}

async function registerProvider(
  singleton: any,
  OrionOAuthProvider: any,
  serverName: string,
  vaultRoot: string,
) {
  return await singleton.registerProvider(serverName, ({ registerState }: any) =>
    new OrionOAuthProvider({
      serverName,
      vaultRoot,
      log: () => {},
      emit: () => {},
      awaitCallbackInRedirect: false,
      onAuthorizationUrl: ({ state }: any) => registerState(state),
    }),
  );
}

describe('mcp OAuth concurrent flow guard', () => {
  it('rejects a second pending transport for the same server without overwriting the first', async () => {
    const { OAuthSingleton, OrionOAuthProvider, McpToolError } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => callbackServer,
    });

    await registerProvider(singleton, OrionOAuthProvider, 'test-server', vaultRoot);

    const transport1 = makeTransport();
    const transport2 = makeTransport();

    singleton.trackPendingTransport('test-server', transport1 as any);

    let error: any = null;
    try {
      singleton.trackPendingTransport('test-server', transport2 as any);
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(McpToolError);
    expect(error).toMatchObject({
      code: 'OAUTH_FLOW_IN_PROGRESS',
      source: 'mcp-oauth',
      retryable: false,
    });

    await singleton.registerState('single-flight-state', 'test-server');
    expect(singleton.consumeState('single-flight-state')).toMatchObject({
      serverName: 'test-server',
      transport: transport1,
    });

    await singleton.shutdown();
  });

  it('clearPendingTransport unblocks a replacement flow for the same server', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => callbackServer,
    });

    await registerProvider(singleton, OrionOAuthProvider, 'test-server', vaultRoot);

    const transport1 = makeTransport();
    const transport2 = makeTransport();

    singleton.trackPendingTransport('test-server', transport1 as any);
    singleton.clearPendingTransport('test-server');
    singleton.trackPendingTransport('test-server', transport2 as any);

    await singleton.registerState('cleared-state', 'test-server');
    expect(singleton.consumeState('cleared-state')).toMatchObject({
      serverName: 'test-server',
      transport: transport2,
    });

    await singleton.shutdown();
  });

  it('registerState consumes the pending transport and allows the next flow', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => callbackServer,
    });

    await registerProvider(singleton, OrionOAuthProvider, 'test-server', vaultRoot);

    const transport1 = makeTransport();
    const transport2 = makeTransport();

    singleton.trackPendingTransport('test-server', transport1 as any);
    await singleton.registerState('consumed-state', 'test-server');

    singleton.trackPendingTransport('test-server', transport2 as any);

    expect(singleton.consumeState('consumed-state')).toMatchObject({
      serverName: 'test-server',
      transport: transport1,
    });

    await singleton.registerState('replacement-state', 'test-server');
    expect(singleton.consumeState('replacement-state')).toMatchObject({
      serverName: 'test-server',
      transport: transport2,
    });

    await singleton.shutdown();
  });

  it('allows concurrent pending transports for different servers', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => callbackServer,
    });

    await registerProvider(singleton, OrionOAuthProvider, 'server-a', vaultRoot);
    await registerProvider(singleton, OrionOAuthProvider, 'server-b', vaultRoot);

    const transportA = makeTransport();
    const transportB = makeTransport();

    singleton.trackPendingTransport('server-a', transportA as any);
    singleton.trackPendingTransport('server-b', transportB as any);

    await singleton.registerState('state-a', 'server-a');
    await singleton.registerState('state-b', 'server-b');

    expect(singleton.consumeState('state-a')).toMatchObject({
      serverName: 'server-a',
      transport: transportA,
    });
    expect(singleton.consumeState('state-b')).toMatchObject({
      serverName: 'server-b',
      transport: transportB,
    });

    await singleton.shutdown();
  });
});
