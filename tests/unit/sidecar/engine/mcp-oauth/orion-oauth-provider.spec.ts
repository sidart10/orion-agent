/**
 * Tests for engine/mcp-oauth/orion-oauth-provider.mjs (IMPL-002).
 *
 * Covers IMPL-002 convergence criteria:
 *   - 10 SDK methods (9 mandatory + invalidateCredentials per P0-15)
 *   - redirectUrl returns http://localhost:19876/callback EXACTLY (D8 Option A)
 *   - clientMetadata uses token_endpoint_auth_method='none', single redirect_uri
 *   - state() returns crypto-random hex >= 32 chars
 *   - tokens() / saveTokens() round-trip via TokenStorage
 *   - All errors are McpToolError with OAUTH_* codes + source='mcp-oauth'
 *   - P0-8: code-verifier one-shot lifecycle (cleared on success AND failure)
 *   - P0-12: stale-verifier-on-flow-START sweep
 *   - P0-15: invalidateCredentials 4 scopes (verifier/tokens/client/all)
 *   - P0-15: idempotency on repeated invalidate
 *   - P0-15: SDK auto-fire integration (no double-fire)
 *   - redirectToAuthorization launches browser via injected seam
 *   - constructor rejects callbackPort != 19876 (D8 Option A)
 *
 * Pattern: namespace import + `as any` cast (matches mcp-bridge.spec.ts and
 * token-storage.spec.ts) — bypasses TS option-shape inference on .mjs imports.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import * as providerMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/orion-oauth-provider.mjs';
import * as storageMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs';
import * as cbMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/callback-server.mjs';
import * as mcpBridgeMod from '../../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const { OrionOAuthProvider } = providerMod as any;
const { TokenStorage } = storageMod as any;
const { OAUTH_CALLBACK_PORT, OAUTH_CALLBACK_REDIRECT_URI } = cbMod as any;
const { McpToolError } = mcpBridgeMod as any;

// ---------------------------------------------------------------------------
// Test scaffolding — isolated tmp vault per test, NO real CallbackServer
// (we stub it; real binding is covered by callback-server.spec.ts)
// ---------------------------------------------------------------------------

let testRoot: string;
let vaultRoot: string;
let originalVaultEnv: string | undefined;
let testCounter = 0;

/** Stub CallbackServer — captures register/cancel calls + lets tests resolve/reject the waiter. */
interface StubCallbackServer {
  waitForCallback: (state: string, timeoutMs?: number) => Promise<{ code: string; state: string }>;
  cancelWaiter: (state: string) => boolean;
  __pending: Map<
    string,
    {
      resolve: (v: { code: string; state: string }) => void;
      reject: (e: Error) => void;
    }
  >;
  __cancelCalls: string[];
  __waitCalls: Array<{ state: string; timeoutMs: number | undefined }>;
}

function makeStubCallbackServer(): StubCallbackServer {
  const stub: StubCallbackServer = {
    __pending: new Map(),
    __cancelCalls: [],
    __waitCalls: [],
    waitForCallback(state: string, timeoutMs?: number) {
      stub.__waitCalls.push({ state, timeoutMs });
      return new Promise((resolve, reject) => {
        stub.__pending.set(state, { resolve, reject });
      });
    },
    cancelWaiter(state: string) {
      stub.__cancelCalls.push(state);
      return stub.__pending.delete(state);
    },
  };
  return stub;
}

beforeEach(() => {
  testCounter += 1;
  originalVaultEnv = process.env.ORION_VAULT_ROOT;
  testRoot = join(
    tmpdir(),
    `orion-oauth-provider-test-${Date.now()}-${testCounter}-${Math.random().toString(36).slice(2, 8)}`,
  );
  vaultRoot = join(testRoot, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
  // Clear env so requireVaultRoot fallback path is testable in isolation.
  delete process.env.ORION_VAULT_ROOT;
});

afterEach(() => {
  if (originalVaultEnv === undefined) {
    delete process.env.ORION_VAULT_ROOT;
  } else {
    process.env.ORION_VAULT_ROOT = originalVaultEnv;
  }
  try {
    rmSync(testRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

function newProvider(opts: any = {}) {
  return new OrionOAuthProvider({
    serverName: 'linear',
    vaultRoot,
    callbackPort: OAUTH_CALLBACK_PORT,
    callbackServer: opts.callbackServer ?? makeStubCallbackServer(),
    // F2 (2026-04-30): `openBrowser` was removed. Default test seam is `emit`,
    // a noop. Tests that need to capture redirect events override `emit:`.
    emit: opts.emit ?? (() => {}),
    log: opts.log ?? (() => {}),
    callbackTimeoutMs: opts.callbackTimeoutMs,
    ...opts,
  });
}

function verifierPath(serverName = 'linear') {
  return join(vaultRoot, '.orion', 'mcp-oauth', serverName, 'code-verifier.json');
}
function tokensPath(serverName = 'linear') {
  return join(vaultRoot, '.orion', 'mcp-oauth', serverName, 'tokens.json');
}
function clientPath(serverName = 'linear') {
  return join(vaultRoot, '.orion', 'mcp-oauth', serverName, 'client.json');
}

// ---------------------------------------------------------------------------
// Construction + interface surface
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — construction', () => {
  it('rejects missing serverName with OAUTH_CONFIG_INVALID', () => {
    let caught: any = null;
    try {
      new OrionOAuthProvider({ vaultRoot });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_CONFIG_INVALID');
    expect(caught.source).toBe('mcp-oauth');
    expect(caught.retryable).toBe(false);
  });

  it('rejects callbackPort != 19876 (D8 Option A pin)', () => {
    let caught: any = null;
    try {
      new OrionOAuthProvider({
        serverName: 'linear',
        vaultRoot,
        callbackPort: 19877,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_CONFIG_INVALID');
    expect(caught.source).toBe('mcp-oauth');
    expect(String(caught.message)).toContain('19876');
  });

  it('exposes all 10 SDK methods (9 mandatory + invalidateCredentials)', () => {
    const provider = newProvider();
    // get redirectUrl — accessor, not function
    expect(typeof provider.redirectUrl).toBe('string');
    // get clientMetadata — accessor
    expect(typeof provider.clientMetadata).toBe('object');
    // 8 methods
    expect(typeof provider.state).toBe('function');
    expect(typeof provider.clientInformation).toBe('function');
    expect(typeof provider.saveClientInformation).toBe('function');
    expect(typeof provider.tokens).toBe('function');
    expect(typeof provider.saveTokens).toBe('function');
    expect(typeof provider.redirectToAuthorization).toBe('function');
    expect(typeof provider.saveCodeVerifier).toBe('function');
    expect(typeof provider.codeVerifier).toBe('function');
    // P0-15 method
    expect(typeof provider.invalidateCredentials).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// redirectUrl + clientMetadata — RFC 7591 / D8 shape
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — redirectUrl + clientMetadata', () => {
  it('redirectUrl returns http://localhost:19876/callback EXACTLY', () => {
    const provider = newProvider();
    expect(provider.redirectUrl).toBe('http://localhost:19876/callback');
    expect(provider.redirectUrl).toBe(OAUTH_CALLBACK_REDIRECT_URI);
  });

  it('clientMetadata is RFC 7591 DCR shape with token_endpoint_auth_method=none', () => {
    const provider = newProvider();
    const md = provider.clientMetadata;
    expect(md.client_name).toBe('Orion-Butler');
    expect(md.token_endpoint_auth_method).toBe('none');
    expect(md.grant_types).toEqual(['authorization_code', 'refresh_token']);
    expect(md.response_types).toEqual(['code']);
  });

  it('clientMetadata.redirect_uris is single-element array per D8 Option A', () => {
    const provider = newProvider();
    expect(provider.clientMetadata.redirect_uris).toEqual(['http://localhost:19876/callback']);
    expect(provider.clientMetadata.redirect_uris.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// state() — CSRF nonce
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — state()', () => {
  it('returns crypto-random hex >= 32 chars and varies between calls', () => {
    const provider = newProvider();
    const s1 = provider.state();
    const s2 = provider.state();
    expect(typeof s1).toBe('string');
    expect(s1.length).toBeGreaterThanOrEqual(32);
    expect(/^[0-9a-f]+$/i.test(s1)).toBe(true);
    expect(s1).not.toBe(s2);
  });
});

// ---------------------------------------------------------------------------
// tokens()/saveTokens() round-trip + clientInformation round-trip + verifier
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — TokenStorage round-trip', () => {
  it('tokens() returns undefined when no tokens persisted yet', async () => {
    const provider = newProvider();
    expect(await provider.tokens()).toBeUndefined();
  });

  it('saveTokens then tokens() round-trips (+ obtained_at expiry anchor)', async () => {
    const provider = newProvider();
    const t = { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 };
    await provider.saveTokens(t);
    const loaded = (await provider.tokens()) as Record<string, unknown>;
    // writeTokens stamps `obtained_at` when only a relative expiry is present
    // (2026-06-12 fix — anchor-free files caused stale Claude-path Bearers).
    expect(loaded).toMatchObject(t);
    expect(typeof loaded.obtained_at).toBe('number');
  });

  it('saveClientInformation then clientInformation() round-trips', async () => {
    const provider = newProvider();
    const c = { client_id: 'cid-1', redirect_uris: [OAUTH_CALLBACK_REDIRECT_URI] };
    await provider.saveClientInformation(c);
    const loaded = await provider.clientInformation();
    expect(loaded).toEqual(c);
  });

  it('saveCodeVerifier then codeVerifier() round-trips', async () => {
    const provider = newProvider();
    await provider.saveCodeVerifier('verifier-abc-123');
    expect(await provider.codeVerifier()).toBe('verifier-abc-123');
  });

  it('codeVerifier() throws OAUTH_VERIFIER_MISSING when none on disk', async () => {
    const provider = newProvider();
    let caught: any = null;
    try {
      await provider.codeVerifier();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_VERIFIER_MISSING');
  });
});

// ---------------------------------------------------------------------------
// P0-8: RFC 7636 §4.5 verifier one-shot (success + failure paths)
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — P0-8 verifier one-shot lifecycle', () => {
  it('saveTokens success deletes the code-verifier file (RFC 7636 §4.5)', async () => {
    const provider = newProvider();
    await provider.saveCodeVerifier('verifier-success-path');
    expect(existsSync(verifierPath())).toBe(true);

    await provider.saveTokens({ access_token: 'at', refresh_token: 'rt' });
    expect(existsSync(verifierPath())).toBe(false);
    // tokens still present
    expect(existsSync(tokensPath())).toBe(true);
  });

  it('redirectToAuthorization rejection deletes verifier on the way out', async () => {
    const stub = makeStubCallbackServer();
    const provider = newProvider({ callbackServer: stub, openBrowser: () => {} });

    // Pre-seed a verifier as if SDK had already saveCodeVerifier'd before the
    // authorization redirect.
    await provider.saveCodeVerifier('verifier-fail-path');
    expect(existsSync(verifierPath())).toBe(true);

    // Trigger the redirect with a fixed state so we can reject the waiter.
    const state = 'state-fail-path';
    const url = new URL(`https://auth.example.com/authorize?state=${state}&client_id=cid`);
    const flow = provider.redirectToAuthorization(url);

    // Allow the synchronous P0-12 sweep + waiter-register microtasks to run
    // before we look up the waiter entry to reject it.
    await new Promise((r) => setImmediate(r));

    // Reject the waiter as if the auth server returned ?error=access_denied
    const entry = stub.__pending.get(state);
    expect(entry).toBeTruthy();
    entry!.reject(
      new McpToolError('user denied', { code: 'OAUTH_AUTHORIZATION_DENIED', source: 'mcp-oauth' }),
    );

    let caught: any = null;
    try {
      await flow;
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(existsSync(verifierPath())).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// P0-12: stale-verifier-on-flow-START sweep
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — P0-12 (corrected) verifier survives redirect', () => {
  // The bundled @modelcontextprotocol/sdk auth.js calls saveCodeVerifier
  // IMMEDIATELY BEFORE redirectToAuthorization (auth.js:309-310). The
  // provider previously swept the verifier inside redirect under the
  // inverted ordering assumption, deleting the FRESH verifier and failing
  // every token exchange with OAUTH_VERIFIER_MISSING. This fence locks the
  // corrected contract: redirect must NOT touch a verifier saved before it.
  it('redirectToAuthorization does NOT delete the verifier the SDK just saved', async () => {
    const stub = makeStubCallbackServer();
    const provider = newProvider({ callbackServer: stub });

    // SDK order: saveCodeVerifier(<fresh>) ...
    await provider.saveCodeVerifier('FRESH-VERIFIER-THIS-FLOW');
    expect(readFileSync(verifierPath(), 'utf8')).toContain('FRESH-VERIFIER-THIS-FLOW');

    // ... then redirectToAuthorization(url).
    const state = 'fresh-state-12';
    const url = new URL(`https://auth.example.com/authorize?state=${state}`);
    const flow = provider.redirectToAuthorization(url);
    await new Promise((r) => setImmediate(r));

    // The fresh verifier MUST still be on disk — the token exchange after
    // the callback reads it via codeVerifier().
    expect(existsSync(verifierPath())).toBe(true);
    expect(readFileSync(verifierPath(), 'utf8')).toContain('FRESH-VERIFIER-THIS-FLOW');

    const entry = stub.__pending.get(state);
    expect(entry).toBeTruthy();
    entry!.resolve({ code: 'auth-code-fresh', state });
    await flow;

    // Still present after a successful waiter resolution: clearing is
    // saveTokens' job (P0-8), not redirect's.
    expect(existsSync(verifierPath())).toBe(true);
  });

  it('a crash-orphaned stale verifier is replaced by the next flow saveCodeVerifier (atomic overwrite)', async () => {
    const provider = newProvider({ callbackServer: makeStubCallbackServer() });

    await provider.saveCodeVerifier('STALE-FROM-CRASHED-FLOW');
    expect(readFileSync(verifierPath(), 'utf8')).toContain('STALE-FROM-CRASHED-FLOW');

    // Next flow start: the SDK saves the new verifier first — overwrite IS
    // the sweep.
    await provider.saveCodeVerifier('NEW-FLOW-VERIFIER');
    const onDisk = readFileSync(verifierPath(), 'utf8');
    expect(onDisk).toContain('NEW-FLOW-VERIFIER');
    expect(onDisk).not.toContain('STALE-FROM-CRASHED-FLOW');
  });
});

// ---------------------------------------------------------------------------
// P0-15: invalidateCredentials scope contract
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — P0-15 invalidateCredentials scopes', () => {
  it("scope='verifier' removes ONLY code-verifier.json", async () => {
    const provider = newProvider();
    await provider.saveCodeVerifier('v');
    await provider.saveTokens({ access_token: 'at' });
    await provider.saveClientInformation({ client_id: 'cid' });
    expect(existsSync(verifierPath())).toBe(false); // saveTokens cleared it (P0-8)
    // re-seed
    await provider.saveCodeVerifier('v2');
    expect(existsSync(verifierPath())).toBe(true);
    expect(existsSync(tokensPath())).toBe(true);
    expect(existsSync(clientPath())).toBe(true);

    await provider.invalidateCredentials('verifier');

    expect(existsSync(verifierPath())).toBe(false);
    expect(existsSync(tokensPath())).toBe(true);
    expect(existsSync(clientPath())).toBe(true);
  });

  it("scope='tokens' removes ONLY tokens.json", async () => {
    const provider = newProvider();
    await provider.saveTokens({ access_token: 'at' });
    await provider.saveClientInformation({ client_id: 'cid' });
    await provider.saveCodeVerifier('vvv');
    expect(existsSync(tokensPath())).toBe(true);

    await provider.invalidateCredentials('tokens');

    expect(existsSync(tokensPath())).toBe(false);
    expect(existsSync(clientPath())).toBe(true);
    expect(existsSync(verifierPath())).toBe(true);
  });

  it("scope='client' removes ONLY client.json", async () => {
    const provider = newProvider();
    await provider.saveTokens({ access_token: 'at' });
    await provider.saveClientInformation({ client_id: 'cid' });
    await provider.saveCodeVerifier('vvv');
    expect(existsSync(clientPath())).toBe(true);

    await provider.invalidateCredentials('client');

    expect(existsSync(clientPath())).toBe(false);
    expect(existsSync(tokensPath())).toBe(true);
    expect(existsSync(verifierPath())).toBe(true);
  });

  it("scope='all' removes the entire server-scoped directory recursively", async () => {
    const provider = newProvider();
    await provider.saveTokens({ access_token: 'at' });
    await provider.saveClientInformation({ client_id: 'cid' });
    await provider.saveCodeVerifier('vvv');
    expect(existsSync(tokensPath())).toBe(true);

    await provider.invalidateCredentials('all');

    expect(existsSync(tokensPath())).toBe(false);
    expect(existsSync(clientPath())).toBe(false);
    expect(existsSync(verifierPath())).toBe(false);
    // Directory itself should also be gone
    const dir = join(vaultRoot, '.orion', 'mcp-oauth', 'linear');
    expect(existsSync(dir)).toBe(false);
  });

  it("invalidateCredentials('all') is idempotent on already-empty disk", async () => {
    const provider = newProvider();
    // No files seeded — both calls must resolve without throwing.
    await expect(provider.invalidateCredentials('all')).resolves.toBeUndefined();
    await expect(provider.invalidateCredentials('all')).resolves.toBeUndefined();
  });

  it('invalid scope throws OAUTH_INVALIDATE_BAD_SCOPE', async () => {
    const provider = newProvider();
    let caught: any = null;
    try {
      await provider.invalidateCredentials('bogus' as any);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_INVALIDATE_BAD_SCOPE');
  });
});

// ---------------------------------------------------------------------------
// P0-15 SDK auto-cleanup integration: no double-fire
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — P0-15 SDK auto-cleanup no-double-fire', () => {
  it("scope='tokens' invokes clearTokens exactly once (matches SDK auth.js:153 InvalidGrantError path)", async () => {
    const provider = newProvider();
    await provider.saveTokens({ access_token: 'at' });
    await provider.saveClientInformation({ client_id: 'cid' });

    // Spy on the underlying TokenStorage so we can assert no other clear*()
    // method is invoked when scope='tokens' fires.
    const ts = (provider as any)._tokenStorage;
    const clearTokensSpy = vi.spyOn(ts, 'clearTokens');
    const clearClientSpy = vi.spyOn(ts, 'clearClient');
    const clearVerifierSpy = vi.spyOn(ts, 'clearCodeVerifier');
    const clearAllSpy = vi.spyOn(ts, 'clear');

    await provider.invalidateCredentials('tokens');

    expect(clearTokensSpy).toHaveBeenCalledTimes(1);
    expect(clearClientSpy).not.toHaveBeenCalled();
    expect(clearVerifierSpy).not.toHaveBeenCalled();
    expect(clearAllSpy).not.toHaveBeenCalled();

    clearTokensSpy.mockRestore();
    clearClientSpy.mockRestore();
    clearVerifierSpy.mockRestore();
    clearAllSpy.mockRestore();
  });

  it("scope='all' invokes clear() exactly once and skips granular clears", async () => {
    const provider = newProvider();
    await provider.saveTokens({ access_token: 'at' });

    const ts = (provider as any)._tokenStorage;
    const clearAllSpy = vi.spyOn(ts, 'clear');
    const clearTokensSpy = vi.spyOn(ts, 'clearTokens');
    const clearClientSpy = vi.spyOn(ts, 'clearClient');
    const clearVerifierSpy = vi.spyOn(ts, 'clearCodeVerifier');

    await provider.invalidateCredentials('all');

    expect(clearAllSpy).toHaveBeenCalledTimes(1);
    expect(clearTokensSpy).not.toHaveBeenCalled();
    expect(clearClientSpy).not.toHaveBeenCalled();
    expect(clearVerifierSpy).not.toHaveBeenCalled();

    clearAllSpy.mockRestore();
    clearTokensSpy.mockRestore();
    clearClientSpy.mockRestore();
    clearVerifierSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// redirectToAuthorization — browser launch + waiter registration
// ---------------------------------------------------------------------------

describe('OrionOAuthProvider — redirectToAuthorization', () => {
  it('emits mcpOAuthRedirect once with {type, server, authUrl} and registers a waiter for state', async () => {
    // F2 (2026-04-30): browser launch is now Rust-owned via tauri-plugin-opener.
    // The provider emits `mcpOAuthRedirect` carrying the authUrl; the Rust
    // routing handler (registry/routing.rs) calls app.opener().open_url(authUrl).
    // This test asserts the emit contract — the Rust-side launch is covered
    // separately by the cargo unit test in routing.rs.
    const stub = makeStubCallbackServer();
    const emitted: any[] = [];
    const provider = newProvider({
      callbackServer: stub,
      emit: (event: any) => {
        emitted.push(event);
      },
    });

    const state = 'state-launch-1';
    const url = new URL(`https://auth.example.com/authorize?state=${state}&client_id=cid`);
    const flow = provider.redirectToAuthorization(url);

    // Wait for the synchronous portion (sweep + register + emit) to settle.
    await new Promise((r) => setImmediate(r));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toEqual({
      type: 'mcpOAuthRedirect',
      server: 'linear',
      authUrl: url.toString(),
    });
    expect(stub.__waitCalls.length).toBe(1);
    expect(stub.__waitCalls[0].state).toBe(state);

    // Resolve cleanly so the test promise settles.
    stub.__pending.get(state)!.resolve({ code: 'c', state });
    await flow;
  });

  it('throws OAUTH_REDIRECT_INVALID when authorizationUrl is missing', async () => {
    const provider = newProvider();
    let caught: any = null;
    try {
      await provider.redirectToAuthorization(undefined as any);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_REDIRECT_INVALID');
  });

  it('throws OAUTH_REDIRECT_INVALID when URL has no state parameter and no cached state exists', async () => {
    const stub = makeStubCallbackServer();
    const provider = newProvider({ callbackServer: stub });
    // Note: never call provider.state(), so this._lastState is null.
    const url = new URL('https://auth.example.com/authorize?client_id=cid');
    let caught: any = null;
    try {
      await provider.redirectToAuthorization(url);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_REDIRECT_INVALID');
  });

  it('throws OAUTH_CALLBACK_SERVER_MISSING when no callbackServer wired', async () => {
    // Bypass newProvider helper to avoid auto-stub.
    const provider = new OrionOAuthProvider({
      serverName: 'linear',
      vaultRoot,
      callbackPort: OAUTH_CALLBACK_PORT,
      // no callbackServer
    });
    const url = new URL('https://auth.example.com/authorize?state=abc');
    let caught: any = null;
    try {
      await provider.redirectToAuthorization(url);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_CALLBACK_SERVER_MISSING');
  });

  // F2 (2026-04-30): The OAUTH_BROWSER_LAUNCH_FAILED test was deleted with the
  // sidecar's `defaultOpenBrowser` and the surrounding try/catch. Browser-launch
  // failures are now Rust-owned: tauri-plugin-opener's `app.opener().open_url()` Err
  // path triggers `orion://mcpOAuth/error` with `code: 'browser_launch_failed'`
  // from `registry/routing.rs`. That contract is covered by the cargo unit
  // test in routing.rs (TASK-004 Rust spike), not by this provider spec.
});
