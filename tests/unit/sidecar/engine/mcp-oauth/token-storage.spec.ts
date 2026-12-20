/**
 * Tests for engine/mcp-oauth/token-storage.mjs (IMPL-003).
 *
 * Covers IMPL-003 convergence criteria:
 *   - 10 methods exposed on TokenStorage
 *   - All write methods produce mode 0600 files
 *   - Parent dir created with mode 0700
 *   - Atomic writes (temp + rename, no .tmp residue)
 *   - Read returns undefined when missing (not null)
 *   - Path resolution uses requireVaultRoot() (throws when vault unset)
 *   - Corrupt JSON throws McpToolError code='OAUTH_STORAGE_CORRUPT'
 *   - Granular clears: clearTokens / clearClient / clearCodeVerifier each
 *     remove only their own file, idempotent on second call
 *   - clear() removes the entire server-scoped directory recursively
 *   - P0-12 atomic verifier overwrite (write A, then write B without clear)
 *
 * The .mjs module exports JS code; we cast the namespace import to `any` to
 * bypass TS option-shape inference (matches the pattern in mcp-bridge.spec.ts).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import * as tokenStorageMod from '../../../../../src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs';
import * as mcpBridgeMod from '../../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const { TokenStorage } = tokenStorageMod as any;
const { McpToolError } = mcpBridgeMod as any;

// ---------------------------------------------------------------------------
// Test scaffolding — isolated tmp vault per test
// ---------------------------------------------------------------------------

let testRoot: string;
let vaultRoot: string;
let originalVaultEnv: string | undefined;
let testCounter = 0;

beforeEach(() => {
  testCounter += 1;
  originalVaultEnv = process.env.ORION_VAULT_ROOT;
  testRoot = join(
    tmpdir(),
    `token-storage-test-${Date.now()}-${testCounter}-${Math.random().toString(36).slice(2, 8)}`,
  );
  vaultRoot = join(testRoot, 'vault');
  mkdirSync(vaultRoot, { recursive: true });
  // Most tests pass `vaultRoot` explicitly; clearing the env keeps the
  // requireVaultRoot() fallback path testable in isolation.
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

function newStore(serverName = 'linear') {
  return new TokenStorage({ vaultRoot, serverName });
}

function fileMode(path: string): number {
  // Lower 9 bits = rwx triplet for owner/group/other.
  return statSync(path).mode & 0o777;
}

// ---------------------------------------------------------------------------
// Surface — 10 methods exposed
// ---------------------------------------------------------------------------

describe('TokenStorage: surface', () => {
  it('exposes the 10 contract methods', () => {
    const store = newStore();
    const methods = [
      'readTokens',
      'writeTokens',
      'readClient',
      'writeClient',
      'readCodeVerifier',
      'writeCodeVerifier',
      'clearCodeVerifier',
      'clearTokens',
      'clearClient',
      'clear',
    ];
    for (const m of methods) {
      expect(typeof store[m]).toBe('function');
    }
  });

  it('throws clear error when no vault is available', () => {
    expect(() => new TokenStorage({ serverName: 'linear' })).toThrow(McpToolError);
    try {
      // eslint-disable-next-line no-new
      new TokenStorage({ serverName: 'linear' });
    } catch (err: any) {
      expect(err.code).toBe('OAUTH_STORAGE_NO_VAULT');
      expect(err.retryable).toBe(false);
      expect(err.source).toBe('mcp-oauth');
    }
  });

  it('falls back to requireVaultRoot() / ORION_VAULT_ROOT env var', async () => {
    process.env.ORION_VAULT_ROOT = vaultRoot;
    const store = new TokenStorage({ serverName: 'linear' });
    await store.writeTokens({ access_token: 'x' });
    expect(existsSync(join(vaultRoot, '.orion', 'mcp-oauth', 'linear', 'tokens.json'))).toBe(true);
  });

  it('requires a serverName', () => {
    expect(() => new TokenStorage({ vaultRoot })).toThrow(McpToolError);
  });
});

// ---------------------------------------------------------------------------
// Reads — undefined on missing, structured throw on corrupt
// ---------------------------------------------------------------------------

describe('TokenStorage: reads', () => {
  it('returns undefined (not null) when tokens.json is missing', async () => {
    const store = newStore();
    const result = await store.readTokens();
    expect(result).toBeUndefined();
  });

  it('returns undefined when client.json is missing', async () => {
    const store = newStore();
    expect(await store.readClient()).toBeUndefined();
  });

  it('returns undefined when code-verifier.json is missing', async () => {
    const store = newStore();
    expect(await store.readCodeVerifier()).toBeUndefined();
  });

  it('round-trips tokens unchanged when no relative expiry is present', async () => {
    const store = newStore();
    const tokens = { access_token: 'abc', refresh_token: 'def' };
    await store.writeTokens(tokens);
    expect(await store.readTokens()).toEqual(tokens);
  });

  it('stamps obtained_at when tokens carry only a relative expires_in', async () => {
    const store = newStore();
    const before = Date.now();
    const tokens = { access_token: 'abc', refresh_token: 'def', expires_in: 3600 };
    await store.writeTokens(tokens);
    const read = (await store.readTokens()) as Record<string, unknown>;
    expect(read).toMatchObject(tokens);
    expect(typeof read.obtained_at).toBe('number');
    expect(read.obtained_at as number).toBeGreaterThanOrEqual(before);
    expect(read.obtained_at as number).toBeLessThanOrEqual(Date.now());
  });

  it('never overwrites a server-provided expiry anchor', async () => {
    const store = newStore();
    const withObtained = { access_token: 'a', expires_in: 3600, obtained_at: 12345 };
    await store.writeTokens(withObtained);
    expect(await store.readTokens()).toEqual(withObtained);

    const withExpiresAt = { access_token: 'b', expires_in: 3600, expires_at: 99999 };
    await store.writeTokens(withExpiresAt);
    expect(await store.readTokens()).toEqual(withExpiresAt);
  });

  it('round-trips client info unchanged', async () => {
    const store = newStore();
    const info = { client_id: 'cid', client_secret: 'csec', redirect_uris: ['http://localhost:19876/callback'] };
    await store.writeClient(info);
    expect(await store.readClient()).toEqual(info);
  });

  it('readCodeVerifier returns the raw verifier string', async () => {
    const store = newStore();
    await store.writeCodeVerifier('abc123-PKCE-verifier');
    expect(await store.readCodeVerifier()).toBe('abc123-PKCE-verifier');
  });

  it('throws McpToolError code=OAUTH_STORAGE_CORRUPT on malformed JSON', async () => {
    const store = newStore();
    // Force-create a corrupt tokens.json
    mkdirSync(store.dir, { recursive: true });
    writeFileSync(store.tokensPath, '{ this is not json', 'utf8');
    let caught: any = null;
    try {
      await store.readTokens();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_STORAGE_CORRUPT');
    expect(caught.retryable).toBe(false);
    expect(caught.source).toBe('mcp-oauth');
    // Cause should be the underlying SyntaxError from JSON.parse.
    expect(caught.cause).toBeInstanceOf(Error);
  });

  it('throws OAUTH_STORAGE_CORRUPT when verifier file is malformed shape', async () => {
    const store = newStore();
    mkdirSync(store.dir, { recursive: true });
    // Valid JSON but wrong shape — missing the `verifier` field
    writeFileSync(store.verifierPath, '{"unrelated":"field"}', 'utf8');
    let caught: any = null;
    try {
      await store.readCodeVerifier();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.code).toBe('OAUTH_STORAGE_CORRUPT');
  });
});

// ---------------------------------------------------------------------------
// Writes — atomic, mode 0600, parent 0700, no temp residue
// ---------------------------------------------------------------------------

describe('TokenStorage: writes', () => {
  it('creates server-scoped dir at {vault}/.orion/mcp-oauth/<server>/', async () => {
    const store = newStore('linear');
    await store.writeTokens({ access_token: 'x' });
    const expectedDir = join(vaultRoot, '.orion', 'mcp-oauth', 'linear');
    expect(existsSync(expectedDir)).toBe(true);
    expect(statSync(expectedDir).isDirectory()).toBe(true);
  });

  it('writes tokens.json with mode 0600', async () => {
    const store = newStore();
    await store.writeTokens({ access_token: 'x' });
    expect(fileMode(store.tokensPath)).toBe(0o600);
  });

  it('writes client.json with mode 0600', async () => {
    const store = newStore();
    await store.writeClient({ client_id: 'x' });
    expect(fileMode(store.clientPath)).toBe(0o600);
  });

  it('writes code-verifier.json with mode 0600', async () => {
    const store = newStore();
    await store.writeCodeVerifier('verifier-string');
    expect(fileMode(store.verifierPath)).toBe(0o600);
  });

  it('creates parent directory with mode 0700', async () => {
    const store = newStore('lineardir');
    await store.writeTokens({ access_token: 'x' });
    // mkdirSync's mode is masked by process umask; some CI environments
    // strip group+other bits but leave others. The HARD invariant is that
    // group and world bits are NOT set (no leakage). 0700 is the intent;
    // we tolerate `mode & 0o077 === 0`.
    const mode = statSync(store.dir).mode & 0o777;
    expect(mode & 0o077).toBe(0);
  });

  it('atomic write: leaves no .tmp residue on success', async () => {
    const store = newStore();
    await store.writeTokens({ access_token: 'first' });
    await store.writeTokens({ access_token: 'second' });
    const files = readdirSync(store.dir);
    // Only the final file should remain
    expect(files).toContain('tokens.json');
    const tmpFiles = files.filter((f) => f.includes('.tmp.'));
    expect(tmpFiles).toEqual([]);
  });

  it('atomic write goes through temp+rename (no partial writes on overwrite)', async () => {
    const store = newStore();
    await store.writeTokens({ access_token: 'old' });
    const oldContents = readFileSync(store.tokensPath, 'utf8');
    expect(JSON.parse(oldContents)).toEqual({ access_token: 'old' });

    // Overwrite with new contents — file should be fully replaced atomically
    await store.writeTokens({ access_token: 'new', refresh_token: 'rt' });
    const newContents = readFileSync(store.tokensPath, 'utf8');
    expect(JSON.parse(newContents)).toEqual({ access_token: 'new', refresh_token: 'rt' });

    // Mode is preserved (atomic write doesn't degrade perms)
    expect(fileMode(store.tokensPath)).toBe(0o600);
  });

  it('writeCodeVerifier rejects empty / non-string input', async () => {
    const store = newStore();
    await expect(store.writeCodeVerifier('')).rejects.toBeInstanceOf(McpToolError);
    await expect(store.writeCodeVerifier(null as any)).rejects.toBeInstanceOf(McpToolError);
    await expect(store.writeCodeVerifier(undefined as any)).rejects.toBeInstanceOf(McpToolError);
  });

  it('P0-12 atomic verifier overwrite: write A, then write B without clear', async () => {
    const store = newStore();
    await store.writeCodeVerifier('verifier-A');
    expect(await store.readCodeVerifier()).toBe('verifier-A');

    // Second write WITHOUT calling clearCodeVerifier first — must succeed
    await store.writeCodeVerifier('verifier-B');
    expect(await store.readCodeVerifier()).toBe('verifier-B');

    // No .tmp residue
    const files = readdirSync(store.dir);
    expect(files).toContain('code-verifier.json');
    expect(files.filter((f) => f.includes('.tmp.'))).toEqual([]);
    // Mode preserved
    expect(fileMode(store.verifierPath)).toBe(0o600);
  });
});

// ---------------------------------------------------------------------------
// Granular clears — each removes ONLY its own file, idempotent
// ---------------------------------------------------------------------------

describe('TokenStorage: granular clears', () => {
  async function seedAll(store: any) {
    await store.writeTokens({ access_token: 'a' });
    await store.writeClient({ client_id: 'c' });
    await store.writeCodeVerifier('v');
    expect(existsSync(store.tokensPath)).toBe(true);
    expect(existsSync(store.clientPath)).toBe(true);
    expect(existsSync(store.verifierPath)).toBe(true);
  }

  it('clearTokens removes ONLY tokens.json', async () => {
    const store = newStore();
    await seedAll(store);
    await store.clearTokens();
    expect(existsSync(store.tokensPath)).toBe(false);
    expect(existsSync(store.clientPath)).toBe(true);
    expect(existsSync(store.verifierPath)).toBe(true);
  });

  it('clearClient removes ONLY client.json', async () => {
    const store = newStore();
    await seedAll(store);
    await store.clearClient();
    expect(existsSync(store.clientPath)).toBe(false);
    expect(existsSync(store.tokensPath)).toBe(true);
    expect(existsSync(store.verifierPath)).toBe(true);
  });

  it('clearCodeVerifier removes ONLY code-verifier.json', async () => {
    const store = newStore();
    await seedAll(store);
    await store.clearCodeVerifier();
    expect(existsSync(store.verifierPath)).toBe(false);
    expect(existsSync(store.tokensPath)).toBe(true);
    expect(existsSync(store.clientPath)).toBe(true);
  });

  it('clearTokens is idempotent (no throw on second call when file already absent)', async () => {
    const store = newStore();
    await store.writeTokens({ access_token: 'a' });
    await store.clearTokens();
    // Second call must not throw
    await expect(store.clearTokens()).resolves.toBeUndefined();
  });

  it('clearClient is idempotent', async () => {
    const store = newStore();
    await store.writeClient({ client_id: 'c' });
    await store.clearClient();
    await expect(store.clearClient()).resolves.toBeUndefined();
  });

  it('clearCodeVerifier is idempotent', async () => {
    const store = newStore();
    await store.writeCodeVerifier('v');
    await store.clearCodeVerifier();
    await expect(store.clearCodeVerifier()).resolves.toBeUndefined();
  });

  it('clearCodeVerifier called twice in sequence on empty disk does not throw', async () => {
    const store = newStore();
    await expect(store.clearCodeVerifier()).resolves.toBeUndefined();
    await expect(store.clearCodeVerifier()).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Full clear — removes the entire server-scoped directory
// ---------------------------------------------------------------------------

describe('TokenStorage: full clear()', () => {
  it('removes the entire server-scoped directory recursively', async () => {
    const store = newStore('linear');
    await store.writeTokens({ access_token: 'a' });
    await store.writeClient({ client_id: 'c' });
    await store.writeCodeVerifier('v');
    expect(existsSync(store.dir)).toBe(true);

    await store.clear();
    expect(existsSync(store.dir)).toBe(false);
    // Sibling vault dirs untouched (only this server's dir is removed)
    expect(existsSync(join(vaultRoot, '.orion', 'mcp-oauth'))).toBe(true);
  });

  it('clear() is idempotent on empty disk', async () => {
    const store = newStore();
    await expect(store.clear()).resolves.toBeUndefined();
    await expect(store.clear()).resolves.toBeUndefined();
  });

  it('clear() leaves OTHER servers untouched', async () => {
    const linear = newStore('linear');
    const github = newStore('github');
    await linear.writeTokens({ access_token: 'lin' });
    await github.writeTokens({ access_token: 'gh' });

    await linear.clear();

    expect(existsSync(linear.dir)).toBe(false);
    expect(existsSync(github.dir)).toBe(true);
    expect(await github.readTokens()).toEqual({ access_token: 'gh' });
  });
});

// ---------------------------------------------------------------------------
// Path resolution — vault-scoped layout
// ---------------------------------------------------------------------------

describe('TokenStorage: path layout', () => {
  it('uses {vaultRoot}/.orion/mcp-oauth/<server>/ layout', () => {
    const store = newStore('linear');
    expect(store.dir).toBe(join(vaultRoot, '.orion', 'mcp-oauth', 'linear'));
    expect(store.tokensPath).toBe(join(store.dir, 'tokens.json'));
    expect(store.clientPath).toBe(join(store.dir, 'client.json'));
    expect(store.verifierPath).toBe(join(store.dir, 'code-verifier.json'));
  });
});
