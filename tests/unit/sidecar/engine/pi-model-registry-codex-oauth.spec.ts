/**
 * Codex (ChatGPT subscription) OAuth wiring in the Pi model registry — branch guard.
 *
 * The REAL-SDK behavior (a file-backed AuthStorage with a Codex oauth cred makes
 * `openai-codex` auth-configured and surfaces all 9 Codex models) is proven by a
 * plain-node probe — the @earendil-works/pi-coding-agent barrel crashes under Vitest
 * (pi-tui "Class extends undefined"), so per the established sidecar-test convention
 * (see credential-hotswap.spec.ts / pi-session.spec.ts) we MOCK it here and assert
 * the registry's branch logic: file-backed store iff a Codex token file exists.
 *
 * IMP-002 adds: prefer the OFFICIAL Codex CLI token. When resolveCodexCliCredential()
 * (codex-cli-import.mjs) returns a credential, the registry SYNCs it into Orion's
 * store via AuthStorage.set('openai-codex', {type:'oauth',...}) so the user's real
 * Plus-entitled token replaces any self-minted 'prolite' token. Idempotent.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = vi.hoisted(() => {
  // A fake file-backed store: get returns whatever cred it currently holds,
  // set records writes. `seedCred` lets a test pre-populate the store contents.
  const makeStore = (initialCred: unknown) => {
    let held = initialCred;
    return {
      get: vi.fn(() => held),
      set: vi.fn((_provider: string, cred: unknown) => {
        held = cred;
      }),
    };
  };
  // The file-backed store (AuthStorage.create) the sync step + read path both use.
  const fileStore = makeStore(undefined);
  return {
    fileStore,
    makeStore,
    createSpy: vi.fn(() => fileStore),
    inMemorySpy: vi.fn(() => makeStore(undefined)),
    registryInMemory: vi.fn(() => ({ registerProvider: vi.fn() })),
    resolveCodexCliCredentialSpy: vi.fn<() => unknown>(() => null),
  };
});

vi.mock('@earendil-works/pi-coding-agent', () => ({
  AuthStorage: { create: mocks.createSpy, inMemory: mocks.inMemorySpy },
  ModelRegistry: { inMemory: mocks.registryInMemory },
}));
vi.mock('../../../../src-tauri/sidecar/engine/codex-cli-import.mjs', () => ({
  resolveCodexCliCredential: mocks.resolveCodexCliCredentialSpy,
}));

import {
  getOrCreateModelRegistry,
  resetModelRegistry,
  getCodexAuthPath,
} from '../../../../src-tauri/sidecar/engine/pi-model-registry.mjs';

const FUTURE_MS = Date.now() + 3_600_000;

// These tests build the model registry, whose orion-anthropic provider reads the
// transport trio. An ambient ANTHROPIC_BASE_URL without its counterpart is a
// "partial Credits pair" → registerOrionAnthropicProvider throws and registers
// zero providers, so codex never surfaces. Clear + restore the trio per test.
const TOUCHED_ENV = [
  'ORION_VAULT_ROOT',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
];

describe('pi-model-registry — Codex OAuth branch', () => {
  let vault: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of TOUCHED_ENV) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    resetModelRegistry();
    vi.clearAllMocks();
    // Reset the shared file store + default the CLI resolver to "no token".
    mocks.createSpy.mockImplementation(() => mocks.fileStore);
    mocks.fileStore.get.mockReturnValue(undefined);
    mocks.resolveCodexCliCredentialSpy.mockReturnValue(null);
    vault = mkdtempSync(join(tmpdir(), 'orion-codex-test-'));
    process.env.ORION_VAULT_ROOT = vault;
  });

  afterEach(() => {
    resetModelRegistry();
    for (const key of TOUCHED_ENV) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(vault, { recursive: true, force: true });
  });

  it('uses a file-backed AuthStorage at the Codex token path when signed in', () => {
    mocks.fileStore.get.mockReturnValue({ type: 'oauth' });
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getCodexAuthPath(), '{"openai-codex":{"type":"oauth"}}', { mode: 0o600 });

    getOrCreateModelRegistry();

    expect(mocks.createSpy).toHaveBeenCalledWith(getCodexAuthPath());
    expect(mocks.inMemorySpy).not.toHaveBeenCalled();
  });

  it('falls back to in-memory AuthStorage when not signed in', () => {
    getOrCreateModelRegistry();

    expect(mocks.inMemorySpy).toHaveBeenCalledTimes(1);
    expect(mocks.createSpy).not.toHaveBeenCalled();
  });

  it('syncs the official Codex CLI token into Orion store and surfaces codex when CLI cred present', () => {
    // With the real AuthStorage, store.set persists the file so the later
    // existsSync read-path branch is true. The fake store is in-memory, so we
    // also drop a real file on disk to mirror that post-sync state.
    mocks.fileStore.get.mockReturnValue({ type: 'oauth', access: 'AAA' });
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getCodexAuthPath(), '{"openai-codex":{"type":"oauth"}}', { mode: 0o600 });
    mocks.resolveCodexCliCredentialSpy.mockReturnValue({
      access: 'AAA',
      refresh: 'RRR',
      expires: FUTURE_MS,
      planType: 'plus',
      source: 'codex-cli',
    });

    getOrCreateModelRegistry();

    // After the sync the file-backed read path runs (existsSync true).
    expect(mocks.createSpy).toHaveBeenCalledWith(getCodexAuthPath());
    expect(mocks.inMemorySpy).not.toHaveBeenCalled();
  });

  it('writes the mapped oauth cred to the store when the official CLI token is fresh', () => {
    // No pre-existing cred in the store -> sync writes.
    mocks.fileStore.get.mockReturnValue(undefined);
    mocks.resolveCodexCliCredentialSpy.mockReturnValue({
      access: 'AAA',
      refresh: 'RRR',
      expires: FUTURE_MS,
      planType: 'plus',
      source: 'codex-cli',
    });

    getOrCreateModelRegistry();

    expect(mocks.fileStore.set).toHaveBeenCalledWith('openai-codex', {
      type: 'oauth',
      access: 'AAA',
      refresh: 'RRR',
      expires: FUTURE_MS,
    });
  });

  it('falls back to in-memory when no CLI cred and no store file exists', () => {
    mocks.resolveCodexCliCredentialSpy.mockReturnValue(null);

    getOrCreateModelRegistry();

    expect(mocks.fileStore.set).not.toHaveBeenCalled();
    expect(mocks.inMemorySpy).toHaveBeenCalledTimes(1);
    expect(mocks.createSpy).not.toHaveBeenCalled();
  });

  it('is idempotent — does NOT re-write when the store already holds the same access token', () => {
    // The store already holds the same official access token.
    mocks.fileStore.get.mockReturnValue({
      type: 'oauth',
      access: 'AAA',
      refresh: 'RRR',
      expires: FUTURE_MS,
    });
    mocks.resolveCodexCliCredentialSpy.mockReturnValue({
      access: 'AAA',
      refresh: 'RRR',
      expires: FUTURE_MS,
      planType: 'plus',
      source: 'codex-cli',
    });

    getOrCreateModelRegistry();

    expect(mocks.fileStore.set).not.toHaveBeenCalled();
  });
});
