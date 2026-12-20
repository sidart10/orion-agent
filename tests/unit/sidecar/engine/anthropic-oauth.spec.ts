/**
 * Anthropic (Claude Pro/Max) OAuth sidecar wiring.
 *
 * The sidecar module delegates to pi-coding-agent's file-backed
 * `AuthStorage.login('anthropic', callbacks)`. We mock AuthStorage here because
 * the pi-coding-agent barrel pulls in TUI code that is not stable under Vitest.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, existsSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = vi.hoisted(() => {
  const state: {
    loginUrl: string;
    loginShouldThrow: boolean;
    loginError: string | null;
    creds: Record<string, unknown>;
    loginCalls: Array<{ id: string }>;
  } = {
    loginUrl: 'https://claude.ai/oauth/authorize?client_id=anthropic',
    loginShouldThrow: false,
    loginError: null,
    creds: {},
    loginCalls: [],
  };

  const makeStore = () => ({
    login: vi.fn(
      async (
        id: string,
        cb: { onAuth: (i: { url: string }) => void; onProgress?: (m: string) => void },
      ) => {
        state.loginCalls.push({ id });
        cb.onAuth({ url: state.loginUrl });
        cb.onProgress?.('exchanging code');
        if (state.loginShouldThrow) throw new Error(state.loginError ?? 'user cancelled');
        state.creds[id] = { type: 'oauth', access: 'a', refresh: 'r', expires: 4242 };
      },
    ),
    get: vi.fn((id: string) => state.creds[id]),
    remove: vi.fn((id: string) => {
      delete state.creds[id];
    }),
    list: vi.fn(() => Object.keys(state.creds)),
  });

  return {
    state,
    createSpy: vi.fn(() => makeStore()),
    inMemorySpy: vi.fn(() => makeStore()),
  };
});

vi.mock('@earendil-works/pi-coding-agent', () => ({
  AuthStorage: { create: mocks.createSpy, inMemory: mocks.inMemorySpy },
}));

import {
  startAnthropicLogin,
  cancelAnthropicLogin,
  getAnthropicConnectionStatus,
  disconnectAnthropic,
} from '../../../../src-tauri/sidecar/engine/anthropic-oauth.mjs';
import {
  getPiOAuthAuthPath,
  resetModelRegistry,
} from '../../../../src-tauri/sidecar/engine/pi-model-registry.mjs';

describe('engine/anthropic-oauth', () => {
  let vault: string;
  const savedVault = process.env.ORION_VAULT_ROOT;

  beforeEach(() => {
    vi.clearAllMocks();
    resetModelRegistry();
    mocks.state.loginShouldThrow = false;
    mocks.state.loginError = null;
    mocks.state.creds = {};
    mocks.state.loginCalls = [];
    vault = mkdtempSync(join(tmpdir(), 'orion-anthropic-login-'));
    process.env.ORION_VAULT_ROOT = vault;
  });

  afterEach(() => {
    if (savedVault === undefined) delete process.env.ORION_VAULT_ROOT;
    else process.env.ORION_VAULT_ROOT = savedVault;
    rmSync(vault, { recursive: true, force: true });
  });

  it('emits launch/progress/complete and logs in with provider id anthropic', async () => {
    const events: Array<{ type: string; [k: string]: unknown }> = [];

    await startAnthropicLogin({
      emit: (event: { type: string; [k: string]: unknown }) => events.push(event),
      log: vi.fn(),
    });

    expect(mocks.state.loginCalls).toEqual([{ id: 'anthropic' }]);
    expect(mocks.createSpy).toHaveBeenCalledWith(getPiOAuthAuthPath());
    expect(existsSync(join(vault, '.orion', 'codex-oauth'))).toBe(true);
    expect(events.find((e) => e.type === 'anthropicOAuthLaunchBrowser')?.url).toBe(
      mocks.state.loginUrl,
    );
    expect(events.find((e) => e.type === 'anthropicOAuthProgress')?.message).toBe(
      'exchanging code',
    );
    expect(events.find((e) => e.type === 'anthropicOAuthComplete')?.success).toBe(true);
    expect(events.find((e) => e.type === 'anthropicOAuthError')).toBeUndefined();
  });

  it('emits anthropicOAuthError when login fails', async () => {
    mocks.state.loginShouldThrow = true;
    const events: Array<{ type: string; [k: string]: unknown }> = [];

    await startAnthropicLogin({
      emit: (event: { type: string; [k: string]: unknown }) => events.push(event),
      log: vi.fn(),
    });

    expect(events.find((e) => e.type === 'anthropicOAuthLaunchBrowser')).toBeTruthy();
    expect(events.find((e) => e.type === 'anthropicOAuthError')).toBeTruthy();
    expect(events.find((e) => e.type === 'anthropicOAuthComplete')).toBeUndefined();
  });

  it('Task 9: scrubs credential shapes from the anthropicOAuthError message', async () => {
    mocks.state.loginShouldThrow = true;
    mocks.state.loginError =
      'token exchange rejected: Authorization: Bearer eyJhbGciOi.super-secret-token (key sk-abcd1234EFGH5678ijkl)';
    const events: Array<{ type: string; [k: string]: unknown }> = [];

    await startAnthropicLogin({
      emit: (event: { type: string; [k: string]: unknown }) => events.push(event),
      log: vi.fn(),
    });

    const err = events.find((e) => e.type === 'anthropicOAuthError') as
      | { message: string }
      | undefined;
    expect(err).toBeTruthy();
    expect(err!.message).not.toContain('eyJhbGciOi.super-secret-token');
    expect(err!.message).not.toContain('sk-abcd1234EFGH5678ijkl');
    expect(err!.message).toContain('Bearer [redacted]');
    expect(err!.message).toContain('sk-[redacted]');
  });

  it('cancel aborts a pending login and emits anthropicOAuthError', async () => {
    let loginStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      loginStarted = resolve;
    });
    const store = {
      login: vi.fn(async (id: string, cb: { onAuth: (i: { url: string }) => void }) => {
        mocks.state.loginCalls.push({ id });
        cb.onAuth({ url: mocks.state.loginUrl });
        loginStarted();
        await new Promise(() => {});
      }),
      get: vi.fn(),
      remove: vi.fn(),
      list: vi.fn(() => []),
    };
    mocks.createSpy.mockReturnValueOnce(store as never);
    const events: Array<{ type: string; [k: string]: unknown }> = [];

    const login = startAnthropicLogin({
      emit: (event: { type: string; [k: string]: unknown }) => events.push(event),
      log: vi.fn(),
    });
    await started;

    expect(cancelAnthropicLogin({ log: vi.fn() })).toBe(true);
    await login;

    expect(store.login).toHaveBeenCalledTimes(1);
    expect(events.find((e) => e.type === 'anthropicOAuthLaunchBrowser')).toBeTruthy();
    expect(events.find((e) => e.type === 'anthropicOAuthError')?.message).toBe(
      'Anthropic sign-in was cancelled or timed out.',
    );
    expect(events.find((e) => e.type === 'anthropicOAuthComplete')).toBeUndefined();
  });

  it('reports connected status from the shared auth file without returning tokens', () => {
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(getPiOAuthAuthPath(), '{"anthropic":{"type":"oauth"}}');
    mocks.state.creds.anthropic = {
      type: 'oauth',
      access: 'secret',
      refresh: 'secret',
      expires: 99,
    };

    expect(getAnthropicConnectionStatus()).toEqual({
      connected: true,
      expires: 99,
    });
  });

  it('disconnect removes only the anthropic credential and preserves other providers', () => {
    mkdirSync(join(vault, '.orion', 'codex-oauth'), { recursive: true });
    writeFileSync(
      getPiOAuthAuthPath(),
      '{"anthropic":{"type":"oauth"},"openai-codex":{"type":"oauth"}}',
    );
    mocks.state.creds = {
      anthropic: { type: 'oauth', access: 'a' },
      'openai-codex': { type: 'oauth', access: 'c' },
    };

    const result = disconnectAnthropic();

    expect(result.removed).toBe(true);
    expect(mocks.state.creds.anthropic).toBeUndefined();
    expect(mocks.state.creds['openai-codex']).toBeTruthy();
    expect(existsSync(getPiOAuthAuthPath())).toBe(true);
  });
});
