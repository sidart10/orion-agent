import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
  return {
    OAuthSingleton: (singletonMod as any).OAuthSingleton,
    OrionOAuthProvider: (providerMod as any).OrionOAuthProvider,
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

function tokensDir(vaultRoot: string, serverName: string) {
  return join(vaultRoot, '.orion', 'mcp-oauth', serverName);
}

function tokensPath(vaultRoot: string, serverName: string) {
  return join(tokensDir(vaultRoot, serverName), 'tokens.json');
}

function seedTokens(vaultRoot: string, serverName: string) {
  mkdirSync(tokensDir(vaultRoot, serverName), { recursive: true });
  writeFileSync(
    tokensPath(vaultRoot, serverName),
    JSON.stringify({
      access_token: 'fake-access-token-abc123',
      refresh_token: 'fake-refresh-token-def456',
      expires_at: Date.now() + 60_000,
    }),
    { mode: 0o600 },
  );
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
      awaitCallbackInRedirect: false,
      emit: () => {},
      onAuthorizationUrl: ({ state }: any) => registerState(state),
    }),
  );
}

describe('mcp OAuth shutdown persistence', () => {
  it('preserves_tokens_on_shutdown', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();

    seedTokens(vaultRoot, 'test-server');

    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => callbackServer,
    });
    await registerProvider(singleton, OrionOAuthProvider, 'test-server', vaultRoot);

    await singleton.shutdown();

    expect(existsSync(tokensPath(vaultRoot, 'test-server'))).toBe(true);
    expect(existsSync(tokensDir(vaultRoot, 'test-server'))).toBe(true);
  });

  it('reset_still_clears_original_vault_tokens', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const newVaultRoot = makeVaultRoot();

    seedTokens(vaultRoot, 'test-server');

    const singleton = new OAuthSingleton({ vaultRoot });
    await registerProvider(singleton, OrionOAuthProvider, 'test-server', vaultRoot);

    await singleton.reset({ newVaultRoot });

    expect(existsSync(tokensPath(vaultRoot, 'test-server'))).toBe(false);

    await singleton.shutdown();
  });

  it('shutdown_clears_in_memory_state_and_restarts_cleanly', async () => {
    const { OAuthSingleton, OrionOAuthProvider } = await loadModules();
    const vaultRoot = makeVaultRoot();
    const callbackServer = makeStubCallbackServer();
    const staleTransport = { finishAuth: vi.fn() };

    const singleton = new OAuthSingleton({
      vaultRoot,
      callbackServerFactory: () => callbackServer,
    });

    await registerProvider(singleton, OrionOAuthProvider, 'server-a', vaultRoot);
    await registerProvider(singleton, OrionOAuthProvider, 'server-b', vaultRoot);
    singleton.trackPendingTransport('server-a', staleTransport as any);
    await singleton.registerState('shutdown-state', 'server-a');

    expect(callbackServer.pendingStates()).toEqual(['shutdown-state']);

    await singleton.shutdown();

    await vi.waitFor(() => {
      expect(callbackServer.pendingStates()).toEqual([]);
    });
    expect(singleton.getProvider('server-a')).toBeNull();
    expect(singleton.getProvider('server-b')).toBeNull();
    expect(singleton.consumeState('shutdown-state')).toBeNull();

    const freshProvider = {
      invalidateCredentials: vi.fn(),
      setVaultRoot: vi.fn(),
    };
    await singleton.registerProvider('server-a', () => freshProvider as any);
    await singleton.registerState('fresh-state', 'server-a');

    expect(callbackServer.start).toHaveBeenCalledTimes(2);
    expect(singleton.consumeState('fresh-state')).toMatchObject({
      serverName: 'server-a',
      transport: null,
    });

    await singleton.shutdown();
  });
});
