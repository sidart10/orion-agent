/**
 * OAuthSingleton unit tests — registerProvider emit forwarding (VAL-002).
 *
 * VAL-002 assertion: the OAuth provider's browser-open emit MUST flow through
 * the SINGLETON's translating emit (mcpOAuthRedirect -> mcpOAuthLaunchBrowser),
 * NOT a per-turn manager's raw emit. The mechanism is registerProvider
 * forwarding the singleton's #emit into the provider factory's args object so
 * every factory (including the per-turn ExternalMcpManager factory) builds its
 * OrionOAuthProvider with the translating emit.
 *
 * These tests pin the forwarding contract at the registerProvider level: the
 * factory receives an `emit` arg that is EXACTLY the emit fn the singleton was
 * constructed with.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

import { OAuthSingleton } from '../../../../../src-tauri/sidecar/engine/mcp-oauth/oauth-singleton.mjs';

/**
 * Shape of the args object the singleton forwards into the provider factory.
 * Typing the factory mock with this makes `factory.mock.calls[N][0]` a typed
 * tuple element instead of `vi.fn()`'s default empty-args tuple (which fails
 * TS2493 on index access).
 */
type ProviderFactoryArgs = {
  serverName: string;
  vaultRoot: string | null;
  registerState: (...args: unknown[]) => unknown;
  emit: unknown;
};

describe('OAuthSingleton.registerProvider — emit forwarding (VAL-002)', () => {
  const singletons: any[] = [];

  function makeSingleton(opts: Record<string, any> = {}) {
    const s = new (OAuthSingleton as any)({
      vaultRoot: '/tmp/oauth-singleton-test-vault',
      ...opts,
    });
    singletons.push(s);
    return s;
  }

  afterEach(async () => {
    // Tear down sweepers + callback server so the process does not hang.
    while (singletons.length) {
      const s = singletons.pop();
      if (s && typeof s.shutdown === 'function') {
        await s.shutdown().catch(() => {});
      }
    }
    vi.clearAllMocks();
  });

  it('invokes the providerFactory with an args object that includes emit === the singleton #emit', async () => {
    // Sentinel emit fn: identity-comparable so we can assert it was forwarded.
    const sentinelEmit = vi.fn();
    const singleton = makeSingleton({ emit: sentinelEmit });

    const factory = vi.fn(async (_args: ProviderFactoryArgs) => ({
      setVaultRoot: () => undefined,
    }));

    await singleton.registerProvider('linear', factory as any);

    expect(factory).toHaveBeenCalledTimes(1);
    const args = factory.mock.calls[0][0];
    expect(args).toHaveProperty('emit');
    // The forwarded emit MUST be exactly the singleton's construction emit —
    // this is the translating emit (mcpOAuthRedirect -> mcpOAuthLaunchBrowser).
    expect(args.emit).toBe(sentinelEmit);
  });

  it('forwards emit alongside the existing serverName / vaultRoot / registerState args (additive contract)', async () => {
    const sentinelEmit = vi.fn();
    const singleton = makeSingleton({
      emit: sentinelEmit,
      vaultRoot: '/tmp/oauth-vault-forward',
    });

    const factory = vi.fn(async (_args: ProviderFactoryArgs) => ({
      setVaultRoot: () => undefined,
    }));

    await singleton.registerProvider('notion', factory as any);

    const args = factory.mock.calls[0][0];
    expect(args.serverName).toBe('notion');
    expect(args.vaultRoot).toBe('/tmp/oauth-vault-forward');
    expect(typeof args.registerState).toBe('function');
    expect(args.emit).toBe(sentinelEmit);
  });
});

describe('OAuthSingleton.hasActiveFlow — pending-state scan (P3.4 G21)', () => {
  const STATE_TTL_MS = 10 * 60_000;
  const singletons: any[] = [];

  function makeStubCallbackServer() {
    return {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      // Never resolves — the pending state stays registered until consumed.
      waitForCallback: vi.fn(() => new Promise(() => {})),
      cancelWaiter: vi.fn(),
    };
  }

  function makeSingleton(opts: Record<string, any> = {}) {
    const s = new (OAuthSingleton as any)({
      vaultRoot: '/tmp/oauth-singleton-test-vault',
      callbackServerFactory: () => makeStubCallbackServer(),
      ...opts,
    });
    singletons.push(s);
    return s;
  }

  afterEach(async () => {
    while (singletons.length) {
      const s = singletons.pop();
      if (s && typeof s.shutdown === 'function') {
        await s.shutdown().catch(() => {});
      }
    }
    vi.clearAllMocks();
  });

  it('returns false when no state is registered for the server', () => {
    const singleton = makeSingleton();
    expect(singleton.hasActiveFlow('notion')).toBe(false);
  });

  it('returns true while a registered state is within TTL, scoped per server', async () => {
    const singleton = makeSingleton();
    await singleton.registerState('state-1', 'notion');

    expect(singleton.hasActiveFlow('notion')).toBe(true);
    // Other servers are unaffected by notion's pending flow.
    expect(singleton.hasActiveFlow('linear')).toBe(false);
  });

  it('returns false after the state is consumed (flow completed)', async () => {
    const singleton = makeSingleton();
    await singleton.registerState('state-2', 'notion');
    expect(singleton.hasActiveFlow('notion')).toBe(true);

    singleton.consumeState('state-2');
    expect(singleton.hasActiveFlow('notion')).toBe(false);
  });

  it('returns false once the state has aged past the 10-minute TTL', async () => {
    let t = 1_000_000;
    const singleton = makeSingleton({ now: () => t });
    await singleton.registerState('state-3', 'notion');
    expect(singleton.hasActiveFlow('notion')).toBe(true);

    t += STATE_TTL_MS + 1;
    expect(singleton.hasActiveFlow('notion')).toBe(false);
  });

  it('returns false for a missing/empty server name', async () => {
    const singleton = makeSingleton();
    await singleton.registerState('state-4', 'notion');
    expect(singleton.hasActiveFlow('')).toBe(false);
    expect(singleton.hasActiveFlow(undefined)).toBe(false);
  });
});

describe('OAuthSingleton.startFlow — honesty + deadline (P0b)', () => {
  const singletons: any[] = [];

  function makeSingleton(opts: Record<string, any> = {}) {
    const s = new (OAuthSingleton as any)({
      vaultRoot: '/tmp/oauth-startflow-test-vault',
      emit: vi.fn(),
      ...opts,
    });
    singletons.push(s);
    return s;
  }

  afterEach(async () => {
    while (singletons.length) {
      const s = singletons.pop();
      if (s && typeof s.shutdown === 'function') await s.shutdown().catch(() => {});
    }
    vi.clearAllMocks();
  });

  // Pre-register a mock provider so startFlow's inline registerProvider returns
  // it (the `existing` short-circuit) instead of constructing a real
  // OrionOAuthProvider — lets us control tokens().
  const mockProvider = (tokens: any) => ({
    setVaultRoot: () => undefined,
    tokens: vi.fn(async () => tokens),
  });
  const clientFactory = (connectImpl: () => Promise<void>) => () => ({
    connect: vi.fn(connectImpl),
    close: vi.fn(async () => undefined),
  });
  const transportFactory = () => ({});

  it("returns 'already_authorized' when connect succeeds AND tokens exist", async () => {
    const s = makeSingleton({ clientFactory: clientFactory(async () => undefined), transportFactory });
    await s.registerProvider('srv', () => mockProvider({ access_token: 'tok' }));
    const r = await s.startFlow('srv', { url: 'https://example.com/mcp' });
    expect(r.status).toBe('already_authorized');
    // pending transport cleared
    expect(() => s.trackPendingTransport('srv', {})).not.toThrow();
  });

  it("returns 'requires_registered_client' on a no-challenge 200 (connect ok, NO tokens) — never a false success", async () => {
    const s = makeSingleton({ clientFactory: clientFactory(async () => undefined), transportFactory });
    await s.registerProvider('srv', () => mockProvider(null));
    const r = await s.startFlow('srv', { url: 'https://example.com/mcp' });
    expect(r.status).toBe('requires_registered_client');
    // honest overlay surfaced (snapshot's negative bucket)
    expect(s.getStatusOverlay('srv')?.status).toBe('error');
    // pending transport cleared
    expect(() => s.trackPendingTransport('srv', {})).not.toThrow();
  });

  it("returns 'started' on a 401 UnauthorizedError and KEEPS the pending transport for finishAuth", async () => {
    const unauth = Object.assign(new Error('unauthorized'), { code: 'UNAUTHORIZED' });
    const s = makeSingleton({
      clientFactory: clientFactory(async () => {
        throw unauth;
      }),
      transportFactory,
    });
    await s.registerProvider('srv', () => mockProvider(null));
    const r = await s.startFlow('srv', { url: 'https://example.com/mcp' });
    expect(r.status).toBe('started');
    // pending transport RETAINED — a re-track must throw OAUTH_FLOW_IN_PROGRESS
    expect(() => s.trackPendingTransport('srv', {})).toThrow(/in progress/i);
  });

  it('rejects within the deadline on a hung connect AND clears the pending transport (no leak)', async () => {
    const hung = () => new Promise<void>(() => {});
    const s = makeSingleton({ clientFactory: clientFactory(hung), transportFactory, connectTimeoutMs: 40 });
    await s.registerProvider('srv', () => mockProvider(null));
    await expect(s.startFlow('srv', { url: 'https://example.com/mcp' })).rejects.toThrow(/timed out/i);
    // cleared so a retry is not blocked by OAUTH_FLOW_IN_PROGRESS
    expect(() => s.trackPendingTransport('srv', {})).not.toThrow();
  });
});
