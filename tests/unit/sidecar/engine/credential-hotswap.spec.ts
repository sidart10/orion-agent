/**
 * Pi Credential Hot-Swap Tests (VAL-013)
 *
 * Covers `applyCredentialHotswap(cmd)` — the shared `.mjs` helper every one of
 * the three long-lived sidecar processes (main sidecar, cron service, bot
 * service) calls when Rust fans out a `credentials_apply` IPC command.
 *
 * The premortem (T2) named this the CORE regression test: it proves a Pi key
 * change takes effect with NO sidecar restart. The contract under test:
 *
 *   - cmd.value set      -> process.env[cmd.envVar] = cmd.value
 *   - cmd.value == null  -> delete process.env[cmd.envVar]
 *   - cmd.orionPiByok    -> process.env.ORION_PI_BYOK updated (empty allowed)
 *   - resetModelRegistry() is called every time (so the next Pi query re-reads
 *     the new env)
 *   - the raw key (cmd.value) is NEVER logged
 *
 * Mocks @earendil-works/pi-coding-agent (same pattern as pi-model-registry.spec).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Hoisted mocks — must be declared before vi.mock calls
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockModelRegistry = {
    registerProvider: vi.fn(),
    getAvailable: vi.fn(() => []),
  };
  const mockAuthStorage = {
    get: vi.fn(() => undefined),
    set: vi.fn(),
  };
  return {
    mockModelRegistry,
    mockAuthStorage,
    ModelRegistry: { inMemory: vi.fn(() => mockModelRegistry) },
    AuthStorage: {
      inMemory: vi.fn(() => mockAuthStorage),
      create: vi.fn(() => mockAuthStorage),
    },
  };
});

vi.mock('@earendil-works/pi-coding-agent', () => ({
  ModelRegistry: mocks.ModelRegistry,
  AuthStorage: mocks.AuthStorage,
}));

vi.mock('../../../../src-tauri/sidecar/engine/codex-cli-import.mjs', () => ({
  resolveCodexCliCredential: vi.fn(() => null),
}));

vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => ({
  getOrionHome: vi.fn(() => '/tmp/orion-credential-hotswap-test'),
}));

vi.mock('../../../../src-tauri/sidecar/node_modules/@earendil-works/pi-coding-agent', () => ({
  ModelRegistry: mocks.ModelRegistry,
  AuthStorage: mocks.AuthStorage,
}));

// Spec 5 (M9): applyCredentialHotswap fire-and-forget-imports the host to
// evict every live cached Pi session at swap time (stale-transport fix).
const removeAllPiSessionsMock = vi.fn();
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  removeAllPiSessions: (...a: unknown[]) => removeAllPiSessionsMock(...(a as [])),
}));

// ---------------------------------------------------------------------------
// Module under test (imported AFTER mocks)
// ---------------------------------------------------------------------------

import {
  applyCredentialHotswap,
  getOrCreateModelRegistry,
} from '../../../../src-tauri/sidecar/engine/pi-model-registry.mjs';

// ---------------------------------------------------------------------------
// Env management — every test starts from a known-clean slate
// ---------------------------------------------------------------------------

const TOUCHED_ENV = [
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'ORION_PI_BYOK',
  // orion-anthropic transport trio: the "resets the model registry" test rebuilds
  // the registry, and an ambient ANTHROPIC_BASE_URL without its counterpart makes
  // registerOrionAnthropicProvider throw (partial Credits pair). Clear it so a dev
  // shell can't turn a registry rebuild into a phantom failure.
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
];
const savedEnv: Record<string, string | undefined> = {};

describe('applyCredentialHotswap (VAL-013)', () => {
  let errSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const key of TOUCHED_ENV) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    mocks.ModelRegistry.inMemory.mockClear();
    mocks.AuthStorage.inMemory.mockClear();
    mocks.AuthStorage.create.mockClear();
    mocks.mockAuthStorage.get.mockClear();
    mocks.mockAuthStorage.set.mockClear();
    // Silence + capture the helper's log line so we can assert no key leaks.
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errSpy.mockRestore();
    for (const key of TOUCHED_ENV) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key];
      } else {
        delete process.env[key];
      }
    }
  });

  // ===========================================================================
  // SET — a BYOK key was set
  // ===========================================================================

  it('SET: writes the env var to cmd.value', () => {
    applyCredentialHotswap({
      envVar: 'OPENROUTER_API_KEY',
      value: 'sk-or-v1-user-key',
      orionPiByok: 'openrouter',
    });

    expect(process.env.OPENROUTER_API_KEY).toBe('sk-or-v1-user-key');
    expect(process.env.ORION_PI_BYOK).toBe('openrouter');
  });

  it('evicts ALL live cached Pi sessions at swap time (Spec 5 M9 — stale transport)', async () => {
    removeAllPiSessionsMock.mockClear();
    applyCredentialHotswap({
      envVar: 'GEMINI_API_KEY',
      value: 'new-key',
    });
    // Fire-and-forget dynamic import → settle on the microtask queue.
    await vi.waitFor(() =>
      expect(removeAllPiSessionsMock).toHaveBeenCalledWith('credential_hotswap'),
    );
  });

  it('SET: overwrites an existing env var value', () => {
    process.env.GEMINI_API_KEY = 'old-pool-key';

    applyCredentialHotswap({
      envVar: 'GEMINI_API_KEY',
      value: 'new-byok-key',
      orionPiByok: 'google',
    });

    expect(process.env.GEMINI_API_KEY).toBe('new-byok-key');
  });

  it('SET: resets the model registry so the next build re-reads env', () => {
    // Build the registry once so a cached instance exists.
    getOrCreateModelRegistry();
    expect(mocks.ModelRegistry.inMemory).toHaveBeenCalledTimes(1);

    applyCredentialHotswap({
      envVar: 'OPENROUTER_API_KEY',
      value: 'sk-or-v1-user-key',
      orionPiByok: 'openrouter',
    });

    // The cache was dropped — a fresh build re-runs ModelRegistry.inMemory()
    // and so re-reads process.env (the proof that the swap takes effect with
    // no restart).
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-user-key';
    getOrCreateModelRegistry();
    expect(mocks.ModelRegistry.inMemory).toHaveBeenCalledTimes(2);
  });

  // ===========================================================================
  // DELETE — value == null removes the env var
  // ===========================================================================

  it('DELETE: removes the env var when cmd.value is null', () => {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-stale-byok';

    applyCredentialHotswap({
      envVar: 'OPENROUTER_API_KEY',
      value: null,
      orionPiByok: '',
    });

    expect(process.env.OPENROUTER_API_KEY).toBeUndefined();
  });

  it('DELETE: removes the env var when cmd.value is undefined', () => {
    process.env.GEMINI_API_KEY = 'stale';

    applyCredentialHotswap({
      envVar: 'GEMINI_API_KEY',
      value: undefined as unknown as null,
      orionPiByok: '',
    });

    expect(process.env.GEMINI_API_KEY).toBeUndefined();
  });

  it('DELETE: a delete with a pool-key fallback SETS the env var', () => {
    // Rust resolved the Orion-Credits pool key for the deleted provider — the
    // helper sees a non-null value and applies it (running processes keep
    // working on Orion Credits).
    process.env.GEMINI_API_KEY = 'old-byok';

    applyCredentialHotswap({
      envVar: 'GEMINI_API_KEY',
      value: 'pool-key-from-worker',
      orionPiByok: '',
    });

    expect(process.env.GEMINI_API_KEY).toBe('pool-key-from-worker');
  });

  // ===========================================================================
  // ORION_PI_BYOK update — empty string is a valid value
  // ===========================================================================

  it('ORION_PI_BYOK: updates to the provided non-empty list', () => {
    applyCredentialHotswap({
      envVar: 'GEMINI_API_KEY',
      value: 'g-key',
      orionPiByok: 'google,openrouter',
    });

    expect(process.env.ORION_PI_BYOK).toBe('google,openrouter');
  });

  it('ORION_PI_BYOK: the empty string clears the list (no Pi BYOK)', () => {
    process.env.ORION_PI_BYOK = 'openrouter';

    applyCredentialHotswap({
      envVar: 'OPENROUTER_API_KEY',
      value: null,
      orionPiByok: '',
    });

    // Empty string is a valid value — the helper must apply it, NOT skip it.
    expect(process.env.ORION_PI_BYOK).toBe('');
  });

  it('ORION_PI_BYOK: left untouched when cmd.orionPiByok is absent', () => {
    process.env.ORION_PI_BYOK = 'pre-existing';

    applyCredentialHotswap({
      envVar: 'GEMINI_API_KEY',
      value: 'g-key',
      // no orionPiByok field
    });

    expect(process.env.ORION_PI_BYOK).toBe('pre-existing');
  });

  // ===========================================================================
  // SECURITY — the raw key is never logged
  // ===========================================================================

  it('SECURITY: never logs the raw key value', () => {
    const SECRET = 'sk-or-v1-SUPER-SECRET-KEY-MARKER';

    applyCredentialHotswap({
      envVar: 'OPENROUTER_API_KEY',
      value: SECRET,
      orionPiByok: 'openrouter',
    });

    const allLogs = errSpy.mock.calls.flat().join(' ');
    expect(allLogs).not.toContain(SECRET);
    // The env var NAME is fine to log — confirm the log line did fire.
    expect(allLogs).toContain('OPENROUTER_API_KEY');
  });

  // ===========================================================================
  // ROBUSTNESS — a malformed command must not throw
  // ===========================================================================

  it('ROBUSTNESS: a missing envVar is ignored, not thrown', () => {
    expect(() => applyCredentialHotswap({ value: 'x' } as never)).not.toThrow();
  });
});
