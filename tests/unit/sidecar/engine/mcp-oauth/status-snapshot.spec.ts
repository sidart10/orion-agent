/**
 * Tests for engine/mcp-oauth/status-snapshot.mjs — `collectOAuthStatuses`
 * (P5.1, G7 — PLAN-mcp-dual-engine-alignment-2026-06-12).
 *
 * Covers the three merged sources and their precedence:
 *   1. Tokens-on-disk base   → 'connected' / 'needs_auth'
 *   2. Singleton status overlay (Pi-manager-sourced) — NEGATIVE states
 *      ('error' / 'needs_auth' / 'unreachable') override the base;
 *      non-negative overlay states ('connected' / 'authenticating') do NOT.
 *   3. Pending-flow registry (hasActiveFlow, P3.4) → 'authenticating' wins LAST.
 *
 * Plus the OAuthSingleton overlay surface itself (noteStatus / getStatusOverlay,
 * reset clears the overlay) and graceful degradation when the singleton lacks
 * the new methods (legacy doubles).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import * as snapshotMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/status-snapshot.mjs';
import * as singletonMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/oauth-singleton.mjs';

const { collectOAuthStatuses } = snapshotMod as any;
const { OAuthSingleton } = singletonMod as any;

// ---------------------------------------------------------------------------
// Scaffolding — isolated tmp vault per test (Tier 4 temp-file convention)
// ---------------------------------------------------------------------------

let testRoot: string;
let vaultRoot: string;
let testCounter = 0;

beforeEach(() => {
  testCounter += 1;
  testRoot = join(
    tmpdir(),
    `orion-test-status-snapshot-${Date.now()}-${testCounter}-${Math.random().toString(36).slice(2, 8)}`,
  );
  vaultRoot = join(testRoot, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
});

afterEach(() => {
  rmSync(testRoot, { recursive: true, force: true });
});

function writeTokens(serverName: string, tokens: Record<string, unknown>) {
  const dir = join(vaultRoot, '.orion', 'mcp-oauth', serverName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'tokens.json'), JSON.stringify(tokens), 'utf8');
}

/**
 * Minimal singleton double: vaultRoot + the two P5.1 read surfaces.
 * `overlay` maps serverName → { status, lastError, updatedAt }.
 */
function makeSingleton({
  overlay = {},
  activeFlows = [],
}: {
  overlay?: Record<string, { status: string; lastError: string | null; updatedAt?: number }>;
  activeFlows?: string[];
} = {}) {
  return {
    vaultRoot,
    hasActiveFlow: (name: string) => activeFlows.includes(name),
    getStatusOverlay: (name: string) => overlay[name] || null,
  };
}

const OAUTH_DEF = { url: 'https://api.example.com/mcp', auth: 'oauth' };

// ---------------------------------------------------------------------------
// Source 1 — tokens-on-disk base
// ---------------------------------------------------------------------------

describe('collectOAuthStatuses — tokens-on-disk base', () => {
  it('tokens on disk → connected (with expiresAt from expires_at)', async () => {
    const expiresAt = Date.now() + 3_600_000;
    writeTokens('notion', { access_token: 'tok', expires_at: expiresAt });
    const out = await collectOAuthStatuses(makeSingleton(), { notion: OAUTH_DEF });
    expect(out).toHaveLength(1);
    expect(out[0].server).toBe('notion');
    expect(out[0].status).toBe('connected');
    expect(out[0].expiresAt).toBe(new Date(expiresAt).toISOString());
  });

  it('no tokens → needs_auth', async () => {
    const out = await collectOAuthStatuses(makeSingleton(), { notion: OAUTH_DEF });
    expect(out[0].status).toBe('needs_auth');
  });

  it('non-OAuth-eligible servers are excluded (D1 strict)', async () => {
    const out = await collectOAuthStatuses(makeSingleton(), {
      stdio_server: { command: 'npx', args: ['-y', '@mcp/fs'] },
      plain_http: { url: 'https://api.example.com' },
      opted_out: { url: 'https://api.example.com', oauth: false },
      oauth_server: OAUTH_DEF,
    });
    expect(out.map((s: any) => s.server)).toEqual(['oauth_server']);
  });

  it('returns [] for a null/non-object server map', async () => {
    expect(await collectOAuthStatuses(makeSingleton(), null)).toEqual([]);
    expect(await collectOAuthStatuses(makeSingleton(), undefined)).toEqual([]);
  });

  it('P1a: oauth-marked SSE entry is now SUPPORTED — normal token-based status, not unsupported_transport', async () => {
    // sse+oauth now carries the authProvider (external-mcp-manager + the
    // OAuthSingleton transport factory), so the snapshot treats it like http:
    // tokens on disk → 'connected'; absent tokens → 'needs_auth'.
    writeTokens('sse_connected', { access_token: 'tok' });
    const servers = {
      sse_connected: { url: 'https://mcp.example.com/sse', type: 'sse', auth: 'oauth' },
      sse_needs_auth: { url: 'https://mcp.example.com/sse', transport: 'sse', auth: 'oauth' },
      http_ok: { url: 'https://mcp.example.com/mcp', type: 'http', auth: 'oauth' },
    };
    const before = JSON.parse(JSON.stringify(servers));
    const out = await collectOAuthStatuses(makeSingleton(), servers);
    const byName = Object.fromEntries(out.map((s: any) => [s.server, s]));
    // tokens on disk → connected (no longer the over-cautious unsupported_transport)
    expect(byName.sse_connected.status).toBe('connected');
    expect(byName.sse_needs_auth.status).toBe('needs_auth');
    expect(byName.http_ok.status).toBe('needs_auth');
    // No 'unsupported_transport' is produced anymore.
    expect(out.some((s: any) => s.status === 'unsupported_transport')).toBe(false);
    // Non-mutating loader contract — config entries untouched.
    expect(servers).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Source 2 — overlay (Pi-manager-sourced negative states override the base)
// ---------------------------------------------------------------------------

describe('collectOAuthStatuses — status overlay merge', () => {
  it("overlay 'error' overrides a tokens-on-disk 'connected' base (and carries lastError)", async () => {
    writeTokens('notion', { access_token: 'tok' });
    const out = await collectOAuthStatuses(
      makeSingleton({
        overlay: { notion: { status: 'error', lastError: 'connect blew up' } },
      }),
      { notion: OAUTH_DEF },
    );
    expect(out[0].status).toBe('error');
    expect(out[0].lastError).toBe('connect blew up');
  });

  it("P5.1 task 5 — overlay 'needs_auth' (non-InvalidGrant 401-after-connected, tokens NOT cleared per P0-15) keeps the pill off 'connected'", async () => {
    // Tokens intentionally still on disk — the base alone would say connected.
    writeTokens('notion', { access_token: 'tok' });
    const out = await collectOAuthStatuses(
      makeSingleton({
        overlay: { notion: { status: 'needs_auth', lastError: '401 from server' } },
      }),
      { notion: OAUTH_DEF },
    );
    expect(out[0].status).toBe('needs_auth');
  });

  it("overlay 'unreachable' overrides the base", async () => {
    writeTokens('notion', { access_token: 'tok' });
    const out = await collectOAuthStatuses(
      makeSingleton({
        overlay: { notion: { status: 'unreachable', lastError: 'Connect timed out after 8000ms' } },
      }),
      { notion: OAUTH_DEF },
    );
    expect(out[0].status).toBe('unreachable');
    expect(out[0].lastError).toBe('Connect timed out after 8000ms');
  });

  it("non-negative overlay states ('connected'/'authenticating') do NOT override the base", async () => {
    // No tokens — base is needs_auth; a stale 'connected' overlay must not lie.
    const out = await collectOAuthStatuses(
      makeSingleton({
        overlay: { notion: { status: 'connected', lastError: null } },
      }),
      { notion: OAUTH_DEF },
    );
    expect(out[0].status).toBe('needs_auth');
  });
});

// ---------------------------------------------------------------------------
// Source 3 — pending flow wins last ('authenticating')
// ---------------------------------------------------------------------------

describe('collectOAuthStatuses — pending flow (hasActiveFlow, P3.4)', () => {
  it("active flow → 'authenticating' even with tokens on disk", async () => {
    writeTokens('notion', { access_token: 'tok' });
    const out = await collectOAuthStatuses(
      makeSingleton({ activeFlows: ['notion'] }),
      { notion: OAUTH_DEF },
    );
    expect(out[0].status).toBe('authenticating');
  });

  it("active flow outranks a negative overlay state (re-auth in progress)", async () => {
    const out = await collectOAuthStatuses(
      makeSingleton({
        overlay: { notion: { status: 'error', lastError: 'boom' } },
        activeFlows: ['notion'],
      }),
      { notion: OAUTH_DEF },
    );
    expect(out[0].status).toBe('authenticating');
  });

  it('graceful degradation: singleton without hasActiveFlow/getStatusOverlay (legacy double) → base only, no throw', async () => {
    writeTokens('notion', { access_token: 'tok' });
    const out = await collectOAuthStatuses({ vaultRoot }, { notion: OAUTH_DEF });
    expect(out[0].status).toBe('connected');
  });
});

// ---------------------------------------------------------------------------
// OAuthSingleton overlay surface (noteStatus / getStatusOverlay / reset)
// ---------------------------------------------------------------------------

describe('OAuthSingleton status overlay (P5.1)', () => {
  let singleton: any;

  beforeEach(() => {
    singleton = new OAuthSingleton({
      vaultRoot,
      log: () => {},
      emit: () => {},
    });
  });

  afterEach(async () => {
    await singleton.shutdown();
  });

  it('noteStatus + getStatusOverlay round-trip (with updatedAt)', () => {
    singleton.noteStatus('notion', 'error', 'boom');
    const entry = singleton.getStatusOverlay('notion');
    expect(entry).toMatchObject({ status: 'error', lastError: 'boom' });
    expect(typeof entry.updatedAt).toBe('number');
  });

  it('getStatusOverlay returns null for never-noted servers', () => {
    expect(singleton.getStatusOverlay('unknown')).toBeNull();
  });

  it('noteStatus ignores missing serverName/status (no throw, no entry)', () => {
    singleton.noteStatus('', 'error');
    singleton.noteStatus('notion', '');
    expect(singleton.getStatusOverlay('notion')).toBeNull();
  });

  it('reset() clears the overlay (vault switch)', async () => {
    singleton.noteStatus('notion', 'needs_auth', '401');
    await singleton.reset({ newVaultRoot: vaultRoot });
    expect(singleton.getStatusOverlay('notion')).toBeNull();
  });

  it('the overlay feeds collectOAuthStatuses end-to-end', async () => {
    writeTokens('notion', { access_token: 'tok' });
    singleton.noteStatus('notion', 'needs_auth', '401 after connected');
    const out = await collectOAuthStatuses(singleton, { notion: OAUTH_DEF });
    expect(out[0].status).toBe('needs_auth');
    expect(out[0].lastError).toBe('401 after connected');
  });
});
