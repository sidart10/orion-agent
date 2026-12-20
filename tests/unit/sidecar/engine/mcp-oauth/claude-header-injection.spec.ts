/**
 * Tests for engine/mcp-oauth/claude-header-injection.mjs (P1.2, G2+G3 —
 * PLAN-mcp-dual-engine-alignment-2026-06-12).
 *
 * Contract under test:
 *   - eligible def + valid tokens → Authorization header on a CLONED def,
 *     original config object UNTOUCHED (runtime decoration only)
 *   - ineligible / plain-url / stdio defs untouched (reference identity)
 *   - no tokens on disk → untouched
 *   - expired token + NO pre-registered provider (claude-*-only session) →
 *     provider is registered on the singleton and refresh attempted
 *     (the load-bearing G2/G3 case)
 *   - refresh failure → no header, no throw, tokens NOT cleared on disk
 *     (Hard Rule 9, mcp-oauth-singleton-ownership.md)
 *
 * Uses a REAL TokenStorage against an isolated tmp vault (Tier 4 temp-file
 * convention) so the vault read path is exercised, and a fake singleton +
 * injectable `attemptRefresh` seam so no network is touched.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import * as injectionMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/claude-header-injection.mjs';
import * as tokenStorageMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs';

const { injectOAuthHeaders, getValidAccessToken } = injectionMod as any;
const { TokenStorage } = tokenStorageMod as any;

// ---------------------------------------------------------------------------
// Test scaffolding — isolated tmp vault per test
// ---------------------------------------------------------------------------

let testRoot: string;
let vaultRoot: string;
let testCounter = 0;

beforeEach(() => {
  testCounter += 1;
  testRoot = join(
    tmpdir(),
    `orion-test-claude-header-injection-${Date.now()}-${testCounter}-${Math.random().toString(36).slice(2, 8)}`,
  );
  vaultRoot = join(testRoot, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
});

afterEach(() => {
  try {
    rmSync(testRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

/** Fake singleton — vaultRoot + provider registry, registerProvider tracked. */
function makeSingleton() {
  const providers = new Map<string, unknown>();
  const singleton = {
    vaultRoot,
    // SID-174: Claude-path failures report needs_auth to the status overlay.
    noteStatus: vi.fn(),
    getProvider: vi.fn((name: string) => providers.get(name) ?? null),
    registerProvider: vi.fn(async (name: string) => {
      const provider = {
        clientInformation: vi.fn(async () => ({ client_id: 'dcr-client' })),
        saveTokens: vi.fn(async () => undefined),
      };
      providers.set(name, provider);
      return provider;
    }),
    _providers: providers,
  };
  return singleton;
}

async function writeTokens(serverName: string, tokens: Record<string, unknown>) {
  const store = new TokenStorage({ vaultRoot, serverName });
  await store.writeTokens(tokens);
  return join(vaultRoot, '.orion', 'mcp-oauth', serverName, 'tokens.json');
}

const oauthDef = () => ({
  type: 'http',
  url: 'https://mcp.example.com/mcp',
  auth: 'oauth',
});

// ---------------------------------------------------------------------------
// (1) Eligible def + valid tokens → header on CLONE, original untouched
// ---------------------------------------------------------------------------
describe('injectOAuthHeaders — valid tokens', () => {
  it('adds Authorization to a cloned def and never mutates the input map/def', async () => {
    const def = oauthDef();
    const input = { notion: def };
    await writeTokens('notion', {
      access_token: 'valid-token',
      refresh_token: 'rt-1',
      expires_at: Date.now() + 3_600_000,
    });

    const singleton = makeSingleton();
    const { servers: out } = await injectOAuthHeaders(input, { oauthSingleton: singleton });

    expect(out.notion.headers).toEqual({ Authorization: 'Bearer valid-token' });
    // Cloned — never the same object.
    expect(out.notion).not.toBe(def);
    // ORIGINAL UNTOUCHED — no headers key sneaked onto the loaded config.
    expect(def).toEqual({
      type: 'http',
      url: 'https://mcp.example.com/mcp',
      auth: 'oauth',
    });
    expect(input.notion).toBe(def);
    // Valid token path needs no provider at all.
    expect(singleton.registerProvider).not.toHaveBeenCalled();
  });

  it('preserves pre-existing headers on the cloned def', async () => {
    const def = { ...oauthDef(), headers: { 'X-Custom': 'keep-me' } };
    await writeTokens('notion', {
      access_token: 'valid-token',
      expires_at: Date.now() + 3_600_000,
    });

    const { servers: out } = await injectOAuthHeaders(
      { notion: def },
      { oauthSingleton: makeSingleton() },
    );

    expect(out.notion.headers).toEqual({
      'X-Custom': 'keep-me',
      Authorization: 'Bearer valid-token',
    });
    // Original headers object untouched.
    expect(def.headers).toEqual({ 'X-Custom': 'keep-me' });
  });
});

// ---------------------------------------------------------------------------
// (2) Ineligible defs untouched
// ---------------------------------------------------------------------------
describe('injectOAuthHeaders — ineligible defs', () => {
  it('plain-url (no auth marker) and stdio defs pass through by reference', async () => {
    const plainUrl = { type: 'http', url: 'https://api.example.com/mcp' };
    const stdio = { command: 'npx', args: ['-y', 'some-mcp'] };
    const optedOut = { url: 'https://x.example.com/mcp', oauth: false };
    // Even with tokens on disk, ineligible defs must not be decorated.
    await writeTokens('plain', { access_token: 'tok', expires_at: Date.now() + 3_600_000 });

    const { servers: out } = await injectOAuthHeaders(
      { plain: plainUrl, local: stdio, opted: optedOut },
      { oauthSingleton: makeSingleton() },
    );

    expect(out.plain).toBe(plainUrl);
    expect(out.local).toBe(stdio);
    expect(out.opted).toBe(optedOut);
  });
});

// ---------------------------------------------------------------------------
// (3) No tokens on disk → untouched
// ---------------------------------------------------------------------------
describe('injectOAuthHeaders — no tokens', () => {
  it('eligible def with no tokens.json stays header-free (same reference)', async () => {
    const def = oauthDef();
    const singleton = makeSingleton();

    const { servers: out } = await injectOAuthHeaders(
      { notion: def },
      { oauthSingleton: singleton },
    );

    expect(out.notion).toBe(def);
    expect(out.notion.headers).toBeUndefined();
  });

  it('no active vault (singleton.vaultRoot null) → untouched, no throw', async () => {
    const def = oauthDef();
    const singleton = { ...makeSingleton(), vaultRoot: null };
    // requireVaultRoot() fallback must not see a real vault either.
    const saved = process.env.ORION_VAULT_ROOT;
    delete process.env.ORION_VAULT_ROOT;
    try {
      const { servers: out } = await injectOAuthHeaders(
        { notion: def },
        { oauthSingleton: singleton },
      );
      expect(out.notion).toBe(def);
    } finally {
      if (saved === undefined) delete process.env.ORION_VAULT_ROOT;
      else process.env.ORION_VAULT_ROOT = saved;
    }
  });
});

// ---------------------------------------------------------------------------
// (4) LOAD-BEARING: expired token + NO pre-registered provider → provider
//     registered on the singleton, refresh attempted
// ---------------------------------------------------------------------------
describe('injectOAuthHeaders — expired token on a claude-*-only session', () => {
  it('registers a singleton-owned provider and attempts refresh', async () => {
    const def = oauthDef();
    await writeTokens('notion', {
      access_token: 'stale-token',
      refresh_token: 'rt-1',
      expires_at: Date.now() - 1_000,
    });

    const singleton = makeSingleton();
    const attemptRefresh = vi.fn(async (_ctx: Record<string, unknown>) => 'fresh-token');

    const { servers: out } = await injectOAuthHeaders(
      { notion: def },
      { oauthSingleton: singleton, attemptRefresh },
    );

    // No provider existed (Pi-path ExternalMcpManager never ran) — the helper
    // must register one via the singleton BEFORE refreshing.
    expect(singleton.registerProvider).toHaveBeenCalledTimes(1);
    expect(singleton.registerProvider).toHaveBeenCalledWith('notion');
    expect(attemptRefresh).toHaveBeenCalledTimes(1);
    const refreshCtx = attemptRefresh.mock.calls[0][0] as Record<string, unknown>;
    expect(refreshCtx.serverName).toBe('notion');
    expect(refreshCtx.serverDef).toBe(def);
    expect(refreshCtx.provider).toBe(singleton._providers.get('notion'));

    expect(out.notion.headers).toEqual({ Authorization: 'Bearer fresh-token' });
    expect(def).not.toHaveProperty('headers');
  });

  it('reuses an already-registered provider without re-registering', async () => {
    await writeTokens('notion', {
      access_token: 'stale-token',
      refresh_token: 'rt-1',
      expires_at: Date.now() - 1_000,
    });
    const singleton = makeSingleton();
    const preRegistered = await singleton.registerProvider('notion');
    singleton.registerProvider.mockClear();

    const attemptRefresh = vi.fn(async (_ctx: Record<string, unknown>) => 'fresh-token');
    await injectOAuthHeaders({ notion: oauthDef() }, { oauthSingleton: singleton, attemptRefresh });

    expect(singleton.registerProvider).not.toHaveBeenCalled();
    expect((attemptRefresh.mock.calls[0][0] as Record<string, unknown>).provider).toBe(
      preRegistered,
    );
  });

  it('derives expiry from expires_in + obtained_at when expires_at is absent', async () => {
    await writeTokens('notion', {
      access_token: 'stale-token',
      refresh_token: 'rt-1',
      expires_in: 3600,
      obtained_at: Date.now() - 7_200_000, // obtained 2h ago, 1h lifetime
    });
    const attemptRefresh = vi.fn(async () => 'fresh-token');

    const { servers: out } = await injectOAuthHeaders(
      { notion: oauthDef() },
      { oauthSingleton: makeSingleton(), attemptRefresh },
    );

    expect(attemptRefresh).toHaveBeenCalledTimes(1);
    expect(out.notion.headers).toEqual({ Authorization: 'Bearer fresh-token' });
  });

  it('treats a LEGACY tokens.json (expires_in, no anchor) as already expired and refreshes', async () => {
    // Pre-fix files were written without `obtained_at` — write the raw file
    // directly, bypassing TokenStorage so no anchor is stamped. This is the
    // exact shape that caused the 2026-06-12 "Claude sees no Notion tools
    // after 1h" bug: the stale access_token was injected as non-expiring.
    const dir = join(vaultRoot, '.orion', 'mcp-oauth', 'notion');
    mkdirSync(dir, { recursive: true });
    const { writeFileSync } = await import('fs');
    writeFileSync(
      join(dir, 'tokens.json'),
      JSON.stringify({
        access_token: 'possibly-dead-token',
        refresh_token: 'rt-1',
        expires_in: 3600,
        token_type: 'bearer',
        scope: '',
      }),
    );
    const attemptRefresh = vi.fn(async () => 'fresh-token');

    const { servers: out } = await injectOAuthHeaders(
      { notion: oauthDef() },
      { oauthSingleton: makeSingleton(), attemptRefresh },
    );

    // Must NOT inject the possibly-dead token — must refresh instead.
    expect(attemptRefresh).toHaveBeenCalledTimes(1);
    expect(out.notion.headers).toEqual({ Authorization: 'Bearer fresh-token' });
  });

  it('still treats anchor-free tokens WITHOUT expires_in as non-expiring', async () => {
    await writeTokens('notion', {
      access_token: 'long-lived-token',
      refresh_token: 'rt-1',
    });
    const attemptRefresh = vi.fn();

    const { servers: out } = await injectOAuthHeaders(
      { notion: oauthDef() },
      { oauthSingleton: makeSingleton(), attemptRefresh },
    );

    expect(attemptRefresh).not.toHaveBeenCalled();
    expect(out.notion.headers).toEqual({ Authorization: 'Bearer long-lived-token' });
  });
});

// ---------------------------------------------------------------------------
// (5) Refresh failure → no header, no throw, tokens NOT cleared (Hard Rule 9)
// ---------------------------------------------------------------------------
describe('injectOAuthHeaders — refresh failure', () => {
  it('leaves the def header-free, never throws, and never clears tokens.json', async () => {
    const def = oauthDef();
    const tokensOnDisk = {
      access_token: 'stale-token',
      refresh_token: 'rt-1',
      expires_at: Date.now() - 1_000,
    };
    const tokensPath = await writeTokens('notion', tokensOnDisk);

    const singleton = makeSingleton();
    const attemptRefresh = vi.fn(async () => {
      throw new Error('invalid_grant: refresh denied');
    });

    const { servers: out } = await injectOAuthHeaders(
      { notion: def },
      { oauthSingleton: singleton, attemptRefresh },
    );

    // No header injected; def passes through untouched.
    expect(out.notion).toBe(def);
    expect(out.notion.headers).toBeUndefined();
    // Hard Rule 9 — tokens stay on disk, byte-identical.
    expect(existsSync(tokensPath)).toBe(true);
    expect(JSON.parse(readFileSync(tokensPath, 'utf-8'))).toEqual(tokensOnDisk);
  });

  it('expired token with no refresh_token → null, no refresh attempted, tokens kept', async () => {
    const tokensPath = await writeTokens('notion', {
      access_token: 'stale-token',
      expires_at: Date.now() - 1_000,
    });
    const singleton = makeSingleton();
    const attemptRefresh = vi.fn();

    const token = await getValidAccessToken('notion', {
      oauthSingleton: singleton,
      serverDef: oauthDef(),
      attemptRefresh,
    });

    expect(token).toBeNull();
    expect(attemptRefresh).not.toHaveBeenCalled();
    expect(singleton.registerProvider).not.toHaveBeenCalled();
    expect(existsSync(tokensPath)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// (6) SID-174 — brokenAuth reporting contract (health-gate signal)
// ---------------------------------------------------------------------------
describe('injectOAuthHeaders — SID-174 brokenAuth reporting', () => {
  it('refresh failure → noteStatus(needs_auth) + server in brokenAuth, def header-free', async () => {
    const def = oauthDef();
    await writeTokens('notion', {
      access_token: 'stale-token',
      refresh_token: 'rt-1',
      expires_at: Date.now() - 1_000,
    });
    const singleton = makeSingleton();
    const attemptRefresh = vi.fn(async () => {
      throw new Error('invalid_grant: refresh denied');
    });

    const { servers, brokenAuth } = await injectOAuthHeaders(
      { notion: def },
      { oauthSingleton: singleton, attemptRefresh },
    );

    expect(brokenAuth.has('notion')).toBe(true);
    expect(servers.notion).toBe(def); // header-less, untouched
    expect(singleton.noteStatus).toHaveBeenCalledWith(
      'notion',
      'needs_auth',
      expect.stringContaining('invalid_grant'),
    );
  });

  it('never-authed server (no token file) is NOT in brokenAuth', async () => {
    const singleton = makeSingleton();
    const { brokenAuth } = await injectOAuthHeaders(
      { notion: oauthDef() },
      { oauthSingleton: singleton },
    );
    expect(brokenAuth.size).toBe(0);
    expect(singleton.noteStatus).not.toHaveBeenCalled();
  });

  it('valid-token success is NOT in brokenAuth', async () => {
    await writeTokens('notion', {
      access_token: 'valid-token',
      expires_at: Date.now() + 3_600_000,
    });
    const { servers, brokenAuth } = await injectOAuthHeaders(
      { notion: oauthDef() },
      { oauthSingleton: makeSingleton() },
    );
    expect(brokenAuth.size).toBe(0);
    expect(servers.notion.headers).toEqual({ Authorization: 'Bearer valid-token' });
  });

  it('expired token with no refresh path IS in brokenAuth (existing-but-unrefreshable)', async () => {
    await writeTokens('notion', {
      access_token: 'stale-token',
      expires_at: Date.now() - 1_000,
    });
    const { brokenAuth } = await injectOAuthHeaders(
      { notion: oauthDef() },
      { oauthSingleton: makeSingleton() },
    );
    expect(brokenAuth.has('notion')).toBe(true);
  });

  it('successful refresh is NOT in brokenAuth', async () => {
    await writeTokens('notion', {
      access_token: 'stale-token',
      refresh_token: 'rt-1',
      expires_at: Date.now() - 1_000,
    });
    const { servers, brokenAuth } = await injectOAuthHeaders(
      { notion: oauthDef() },
      { oauthSingleton: makeSingleton(), attemptRefresh: vi.fn(async () => 'fresh-token') },
    );
    expect(brokenAuth.size).toBe(0);
    expect(servers.notion.headers).toEqual({ Authorization: 'Bearer fresh-token' });
  });
});
