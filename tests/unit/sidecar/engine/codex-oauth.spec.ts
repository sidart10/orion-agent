/**
 * Codex (ChatGPT subscription) "Sign in with ChatGPT" interactive OAuth — VAL-002.
 *
 * The sidecar engine module `engine/codex-oauth.mjs` drives pi-coding-agent's
 * file-backed `AuthStorage.login('openai-codex', callbacks)` which INTERNALLY runs
 * the provider PKCE flow + its OWN localhost:1455 callback server AND persists the
 * rotated `{access,refresh,expires}` to the token file. Our module only:
 *   - resolves the token path + mkdir(0o700) the parent dir,
 *   - in onAuth -> emit `codexOAuthLaunchBrowser {url}` (Orion opens the browser),
 *   - emit `codexOAuthComplete {success:true}` on success / `codexOAuthError` on fail,
 *   - supports cancel + timeout + an in-flight guard.
 *
 * The @earendil-works/pi-coding-agent barrel crashes under Vitest (pi-tui
 * "Class extends undefined"), so per the established sidecar-test convention
 * (credential-hotswap.spec.ts / pi-model-registry-codex-oauth.spec.ts) we MOCK it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Hoisted mocks — declared before vi.mock calls (factories must be inline).
// A fake AuthStorage whose `.login(id, cb)` synchronously calls
// cb.onAuth({url}) then resolves; `.get(id)` returns a stored oauth cred.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const state: {
    loginUrl: string;
    loginShouldThrow: boolean;
    storedCred: unknown;
    createdPaths: string[];
    loginCalls: Array<{ id: string; selectedMethod?: string }>;
  } = {
    loginUrl: 'https://auth.openai.com/oauth/authorize?client_id=app_EMoamEEZ73f0CkXaXp7hrann',
    loginShouldThrow: false,
    storedCred: undefined,
    createdPaths: [],
    loginCalls: [],
  };

  const makeStore = (authPath?: string) => {
    if (authPath) state.createdPaths.push(authPath);
    return {
      login: vi.fn(
        async (
          id: string,
          cb: {
            onAuth: (i: { url: string }) => void;
            onProgress?: (m: string) => void;
            onSelect: (p: {
              message: string;
              options: Array<{ id: string; label: string }>;
            }) => Promise<string | undefined>;
          },
        ) => {
          const selectedMethod = await cb.onSelect({
            message: 'Select OpenAI Codex login method:',
            options: [
              { id: 'browser', label: 'Browser login (default)' },
              { id: 'device_code', label: 'Device code login (headless)' },
            ],
          });
          state.loginCalls.push({ id, selectedMethod });
          // Provider fires onAuth synchronously to hand back the browser URL.
          cb.onAuth({ url: state.loginUrl });
          if (cb.onProgress) cb.onProgress('exchanging code');
          if (state.loginShouldThrow) throw new Error('user cancelled');
          // On success the real login() persists the cred to the file.
          state.storedCred = { type: 'oauth', access: 'a', refresh: 'r', expires: 9999 };
        },
      ),
      get: vi.fn(() => state.storedCred),
      remove: vi.fn((id: string) => {
        if (id === 'openai-codex') state.storedCred = undefined;
      }),
      list: vi.fn(() => (state.storedCred ? ['openai-codex'] : [])),
      logout: vi.fn(),
    };
  };

  return {
    state,
    createSpy: vi.fn((authPath?: string) => makeStore(authPath)),
    inMemorySpy: vi.fn(() => makeStore()),
  };
});

vi.mock('@earendil-works/pi-coding-agent', () => ({
  AuthStorage: { create: mocks.createSpy, inMemory: mocks.inMemorySpy },
}));

// IMP-003: codex-oauth imports decodeJwtClaims + getCodexCliAuthPath from the
// pure codex-cli-import module to enrich status with plan type + token source.
// Mock both so we control the decoded plan claim and the official-file presence.
const cliMocks = vi.hoisted(() => ({
  decodeJwtClaims: vi.fn<(jwt: string) => Record<string, unknown> | null>(() => null),
  getCodexCliAuthPath: vi.fn<() => string>(() => '/__nonexistent__/.codex/auth.json'),
}));
vi.mock('../../../../src-tauri/sidecar/engine/codex-cli-import.mjs', () => ({
  decodeJwtClaims: cliMocks.decodeJwtClaims,
  getCodexCliAuthPath: cliMocks.getCodexCliAuthPath,
}));

import {
  startCodexLogin,
  getCodexConnectionStatus,
  disconnectCodex,
} from '../../../../src-tauri/sidecar/engine/codex-oauth.mjs';
import {
  getCodexAuthPath,
  resetModelRegistry,
} from '../../../../src-tauri/sidecar/engine/pi-model-registry.mjs';

describe('engine/codex-oauth — startCodexLogin (VAL-002)', () => {
  let vault: string;
  const savedVault = process.env.ORION_VAULT_ROOT;

  beforeEach(() => {
    vi.clearAllMocks();
    resetModelRegistry();
    mocks.state.loginShouldThrow = false;
    mocks.state.storedCred = undefined;
    mocks.state.createdPaths = [];
    mocks.state.loginCalls = [];
    vault = mkdtempSync(join(tmpdir(), 'orion-codex-login-'));
    process.env.ORION_VAULT_ROOT = vault;
  });

  afterEach(() => {
    if (savedVault === undefined) delete process.env.ORION_VAULT_ROOT;
    else process.env.ORION_VAULT_ROOT = savedVault;
    rmSync(vault, { recursive: true, force: true });
  });

  it('emits codexOAuthLaunchBrowser with the auth url, then codexOAuthComplete on success, and mkdirs the auth dir', async () => {
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const emit = (e: { type: string; [k: string]: unknown }) => {
      events.push(e);
    };
    const log = vi.fn();

    await startCodexLogin({ emit, log });

    // (a) browser-launch event carries the provider url
    const launch = events.find((e) => e.type === 'codexOAuthLaunchBrowser');
    expect(launch).toBeTruthy();
    expect(launch?.url).toBe(mocks.state.loginUrl);

    // (b) success event
    const complete = events.find((e) => e.type === 'codexOAuthComplete');
    expect(complete).toBeTruthy();
    expect(complete?.success).toBe(true);

    // No error event on the happy path.
    expect(events.find((e) => e.type === 'codexOAuthError')).toBeUndefined();

    // (c) the file-backed AuthStorage was created at the codex token path
    expect(mocks.createSpy).toHaveBeenCalledWith(getCodexAuthPath());

    // (c cont.) mkdir for the parent dir actually happened on disk
    expect(existsSync(join(vault, '.orion', 'codex-oauth'))).toBe(true);
  });

  it('selects the browser login method required by Pi before launching OAuth', async () => {
    const events: Array<{ type: string; [k: string]: unknown }> = [];

    await startCodexLogin({
      emit: (e: { type: string; [k: string]: unknown }) => {
        events.push(e);
      },
      log: vi.fn(),
    });

    expect(mocks.state.loginCalls).toEqual([{ id: 'openai-codex', selectedMethod: 'browser' }]);
    expect(events.find((e) => e.type === 'codexOAuthError')).toBeUndefined();
    expect(events.find((e) => e.type === 'codexOAuthLaunchBrowser')).toBeTruthy();
  });

  it('emits codexOAuthError (not Complete) when login fails/cancels', async () => {
    mocks.state.loginShouldThrow = true;
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const emit = (e: { type: string; [k: string]: unknown }) => {
      events.push(e);
    };

    await startCodexLogin({ emit, log: vi.fn() });

    expect(events.find((e) => e.type === 'codexOAuthLaunchBrowser')).toBeTruthy();
    expect(events.find((e) => e.type === 'codexOAuthError')).toBeTruthy();
    expect(events.find((e) => e.type === 'codexOAuthComplete')).toBeUndefined();
  });

  it('never logs the access/refresh tokens', async () => {
    const log = vi.fn();
    await startCodexLogin({ emit: () => {}, log });
    const logged = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).not.toContain('"access"');
    expect(logged).not.toMatch(/\baccess['"]?:/);
    expect(logged).not.toContain('refresh');
  });

  it('rejects/no-ops a concurrent login while one is in flight (in-flight guard)', async () => {
    // Make the first login hang until we release it so the second overlaps.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const store = {
      login: vi.fn(async (_id: string, cb: { onAuth: (i: { url: string }) => void }) => {
        cb.onAuth({ url: mocks.state.loginUrl });
        await gate;
      }),
      get: vi.fn(),
      logout: vi.fn(),
    };
    mocks.createSpy.mockReturnValueOnce(store as never);

    const eventsA: Array<{ type: string }> = [];
    const first = startCodexLogin({
      emit: (e: { type: string }) => {
        eventsA.push(e);
      },
      log: vi.fn(),
    });

    // Second call while the first is pending — must NOT start another login.
    const eventsB: Array<{ type: string; [k: string]: unknown }> = [];
    await startCodexLogin({
      emit: (e: { type: string }) => {
        eventsB.push(e);
      },
      log: vi.fn(),
    });

    expect(store.login).toHaveBeenCalledTimes(1);
    // The second call surfaces an error rather than silently starting a flow.
    expect(eventsB.some((e) => e.type === 'codexOAuthError')).toBe(true);

    release();
    await first;
  });
});

describe('engine/codex-oauth — status & disconnect', () => {
  let vault: string;
  const savedVault = process.env.ORION_VAULT_ROOT;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.storedCred = undefined;
    // Default: undecodable JWT + official file absent → planType omitted, source 'in-app'.
    cliMocks.decodeJwtClaims.mockReturnValue(null);
    cliMocks.getCodexCliAuthPath.mockReturnValue('/__nonexistent__/.codex/auth.json');
    vault = mkdtempSync(join(tmpdir(), 'orion-codex-status-'));
    process.env.ORION_VAULT_ROOT = vault;
  });
  afterEach(() => {
    if (savedVault === undefined) delete process.env.ORION_VAULT_ROOT;
    else process.env.ORION_VAULT_ROOT = savedVault;
    rmSync(vault, { recursive: true, force: true });
  });

  it('getCodexConnectionStatus reports disconnected when no token file exists', () => {
    const status = getCodexConnectionStatus();
    expect(status.connected).toBe(false);
  });

  it('getCodexConnectionStatus reports connected + expires when the token file holds an oauth cred', async () => {
    // Write a token file so existsSync passes, and have the fake store return a cred.
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getCodexAuthPath(), '{"openai-codex":{"type":"oauth"}}');
    mocks.state.storedCred = { type: 'oauth', access: 'a', refresh: 'r', expires: 4242 };

    const status = getCodexConnectionStatus();
    expect(status.connected).toBe(true);
    expect(status.expires).toBe(4242);
  });

  it('getCodexConnectionStatus reports planType + source=codex-cli when the official file exists and the token decodes to plus', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getCodexAuthPath(), '{"openai-codex":{"type":"oauth"}}');
    mocks.state.storedCred = { type: 'oauth', access: 'a.b.c', refresh: 'r', expires: 4242 };

    // The official codex CLI auth.json exists → source should be 'codex-cli'.
    const officialFile = join(vault, '.orion', 'codex-oauth'); // any existing path
    cliMocks.getCodexCliAuthPath.mockReturnValue(officialFile);
    // The stored access token decodes to a 'plus' entitlement.
    cliMocks.decodeJwtClaims.mockReturnValue({
      'https://api.openai.com/auth': { chatgpt_plan_type: 'Plus' },
    });

    const status = getCodexConnectionStatus();
    expect(status).toEqual({
      connected: true,
      expires: 4242,
      planType: 'plus',
      source: 'codex-cli',
    });
    // The token was passed to the decoder; the secret never leaks elsewhere.
    expect(cliMocks.decodeJwtClaims).toHaveBeenCalledWith('a.b.c');
  });

  it('getCodexConnectionStatus reports source=in-app when the official codex CLI file is absent', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getCodexAuthPath(), '{"openai-codex":{"type":"oauth"}}');
    mocks.state.storedCred = { type: 'oauth', access: 'a.b.c', refresh: 'r', expires: 7 };

    // Official file does NOT exist (default mock points at a nonexistent path).
    cliMocks.decodeJwtClaims.mockReturnValue({
      'https://api.openai.com/auth': { chatgpt_plan_type: 'prolite' },
    });

    const status = getCodexConnectionStatus();
    expect(status).toEqual({
      connected: true,
      expires: 7,
      planType: 'prolite',
      source: 'in-app',
    });
  });

  it('getCodexConnectionStatus omits planType when the token is undecodable, keeps connected/expires', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getCodexAuthPath(), '{"openai-codex":{"type":"oauth"}}');
    mocks.state.storedCred = { type: 'oauth', access: 'not-a-jwt', refresh: 'r', expires: 99 };
    cliMocks.decodeJwtClaims.mockReturnValue(null); // undecodable

    const status = getCodexConnectionStatus();
    expect(status.connected).toBe(true);
    expect(status.expires).toBe(99);
    expect(status.planType).toBeUndefined();
    expect(status.source).toBe('in-app');
  });

  it('disconnectCodex deletes the token file', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getCodexAuthPath(), '{"openai-codex":{"type":"oauth"}}');
    expect(existsSync(getCodexAuthPath())).toBe(true);

    disconnectCodex();
    expect(existsSync(getCodexAuthPath())).toBe(false);
  });
});
