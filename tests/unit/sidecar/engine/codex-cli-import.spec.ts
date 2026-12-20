/**
 * engine/codex-cli-import — reading the OFFICIAL Codex CLI token (IMP-001).
 *
 * The official `codex login` writes `~/.codex/auth.json` (CODEX_HOME overrides
 * `~/.codex`) with shape:
 *   { auth_mode:'chatgpt', OPENAI_API_KEY:null,
 *     tokens:{ id_token, access_token:<JWT>, refresh_token, account_id }, last_refresh }
 * The access_token's JWT payload has `exp` (seconds) + a nested object
 * payload["https://api.openai.com/auth"] carrying `chatgpt_plan_type`
 * (e.g. "plus", "prolite") + `chatgpt_account_id`.
 *
 * `resolveCodexCliCredential()` maps that to Orion's pi-format credential, or
 * returns null on any failure (missing/malformed/wrong-mode/expired). It is PURE
 * (node:fs + node:os + node:path only) — no pi-coding-agent dep, so this test
 * does NOT need to mock the @mariozechner barrel.
 *
 * Mirrors Hermes `hermes_cli/auth.py::_import_codex_cli_tokens` (read-only; never
 * writes back to the shared file; rejects expired tokens by JWT exp).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

import {
  decodeJwtClaims,
  getCodexCliAuthPath,
  resolveCodexCliCredential,
} from '../../../../src-tauri/sidecar/engine/codex-cli-import.mjs';

// ---------------------------------------------------------------------------
// Test helper: mint a minimal JWT (header.payload.sig). Decoding does NOT verify
// the signature, so a dummy sig is fine. payload is base64url-encoded JSON.
// ---------------------------------------------------------------------------
function b64url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}
function mintJwt(payload: Record<string, unknown>): string {
  const header = b64url({ alg: 'RS256', typ: 'JWT' });
  return `${header}.${b64url(payload)}.dummy-signature`;
}
/** Mint an access token with a chosen expiry (epoch seconds) + plan/account claims. */
function mintAccessToken(opts: {
  expSeconds: number;
  planType?: string;
  accountId?: string;
}): string {
  const auth: Record<string, unknown> = {};
  if (opts.planType !== undefined) auth.chatgpt_plan_type = opts.planType;
  if (opts.accountId !== undefined) auth.chatgpt_account_id = opts.accountId;
  return mintJwt({
    exp: opts.expSeconds,
    'https://api.openai.com/auth': auth,
  });
}

describe('engine/codex-cli-import', () => {
  let codexHome: string;
  const savedCodexHome = process.env.CODEX_HOME;

  beforeEach(() => {
    codexHome = mkdtempSync(join(tmpdir(), 'orion-test-codex-home-'));
    process.env.CODEX_HOME = codexHome;
  });

  afterEach(() => {
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedCodexHome;
    rmSync(codexHome, { recursive: true, force: true });
  });

  // -------------------------------------------------------------------------
  // getCodexCliAuthPath — CODEX_HOME override + default
  // -------------------------------------------------------------------------
  describe('getCodexCliAuthPath', () => {
    it('honors the CODEX_HOME override (g)', () => {
      expect(getCodexCliAuthPath()).toBe(join(codexHome, 'auth.json'));
    });

    it('falls back to ~/.codex/auth.json when CODEX_HOME is unset', () => {
      delete process.env.CODEX_HOME;
      expect(getCodexCliAuthPath()).toBe(join(homedir(), '.codex', 'auth.json'));
    });

    it('falls back to ~/.codex/auth.json when CODEX_HOME is whitespace-only', () => {
      process.env.CODEX_HOME = '   ';
      expect(getCodexCliAuthPath()).toBe(join(homedir(), '.codex', 'auth.json'));
    });
  });

  // -------------------------------------------------------------------------
  // decodeJwtClaims — pure, no throw (f)
  // -------------------------------------------------------------------------
  describe('decodeJwtClaims', () => {
    it('decodes the nested chatgpt_plan_type claim correctly (f)', () => {
      const jwt = mintAccessToken({ expSeconds: 1_900_000_000, planType: 'plus', accountId: 'acc-1' });
      const claims = decodeJwtClaims(jwt);
      expect(claims).toBeTruthy();
      expect(claims?.exp).toBe(1_900_000_000);
      expect(claims?.['https://api.openai.com/auth']?.chatgpt_plan_type).toBe('plus');
      expect(claims?.['https://api.openai.com/auth']?.chatgpt_account_id).toBe('acc-1');
    });

    it('returns null on garbage (f)', () => {
      expect(decodeJwtClaims('not-a-jwt')).toBeNull();
      expect(decodeJwtClaims('')).toBeNull();
      // valid base64url but not JSON
      expect(decodeJwtClaims(`a.${Buffer.from('plain', 'utf8').toString('base64url')}.c`)).toBeNull();
      // non-string input must not throw (shim types these as `any`)
      expect(decodeJwtClaims(null)).toBeNull();
      expect(decodeJwtClaims(undefined)).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // resolveCodexCliCredential
  // -------------------------------------------------------------------------
  describe('resolveCodexCliCredential', () => {
    const writeAuth = (obj: unknown) => {
      writeFileSync(getCodexCliAuthPath(), JSON.stringify(obj));
    };

    it('maps a valid future-exp plus token to the pi-format credential (a)', () => {
      const expSeconds = Math.floor(Date.now() / 1000) + 3600; // +1h
      const access = mintAccessToken({ expSeconds, planType: 'plus', accountId: 'acc-uuid' });
      writeAuth({
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        tokens: {
          id_token: 'id-tok',
          access_token: access,
          refresh_token: 'refresh-tok',
          account_id: 'acc-uuid',
        },
        last_refresh: new Date().toISOString(),
      });

      const cred = resolveCodexCliCredential();
      expect(cred).toEqual({
        access,
        refresh: 'refresh-tok',
        expires: expSeconds * 1000,
        planType: 'plus',
        accountId: 'acc-uuid',
        source: 'codex-cli',
      });
    });

    it('lowercases the plan type claim', () => {
      const expSeconds = Math.floor(Date.now() / 1000) + 3600;
      const access = mintAccessToken({ expSeconds, planType: 'Plus', accountId: 'acc' });
      writeAuth({
        auth_mode: 'chatgpt',
        tokens: { access_token: access, refresh_token: 'r', account_id: 'acc' },
      });
      expect(resolveCodexCliCredential()?.planType).toBe('plus');
    });

    it('falls back to the chatgpt_account_id auth claim when tokens.account_id is absent', () => {
      const expSeconds = Math.floor(Date.now() / 1000) + 3600;
      const access = mintAccessToken({ expSeconds, planType: 'plus', accountId: 'claim-acc' });
      writeAuth({
        auth_mode: 'chatgpt',
        tokens: { access_token: access, refresh_token: 'r' },
      });
      expect(resolveCodexCliCredential()?.accountId).toBe('claim-acc');
    });

    it('returns null for an EXPIRED access token (b)', () => {
      const expSeconds = Math.floor(Date.now() / 1000) - 60; // 60s in the past
      const access = mintAccessToken({ expSeconds, planType: 'plus', accountId: 'acc' });
      writeAuth({
        auth_mode: 'chatgpt',
        tokens: { access_token: access, refresh_token: 'r', account_id: 'acc' },
      });
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null when the access token has no exp claim (we require a known expiry)', () => {
      const access = mintJwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } });
      writeAuth({
        auth_mode: 'chatgpt',
        tokens: { access_token: access, refresh_token: 'r', account_id: 'acc' },
      });
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null when the auth.json file is missing (c)', () => {
      // beforeEach made an empty CODEX_HOME dir — no auth.json inside it.
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null on malformed JSON (d)', () => {
      writeFileSync(getCodexCliAuthPath(), '{ this is not valid json');
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null when auth_mode is not "chatgpt" (e)', () => {
      const expSeconds = Math.floor(Date.now() / 1000) + 3600;
      const access = mintAccessToken({ expSeconds, planType: 'plus', accountId: 'acc' });
      writeAuth({
        auth_mode: 'apikey',
        tokens: { access_token: access, refresh_token: 'r', account_id: 'acc' },
      });
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null when the tokens object is missing (e)', () => {
      writeAuth({ auth_mode: 'chatgpt', OPENAI_API_KEY: 'sk-...' });
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null when access_token is missing', () => {
      writeAuth({ auth_mode: 'chatgpt', tokens: { refresh_token: 'r', account_id: 'acc' } });
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null when refresh_token is missing', () => {
      const expSeconds = Math.floor(Date.now() / 1000) + 3600;
      const access = mintAccessToken({ expSeconds, planType: 'plus', accountId: 'acc' });
      writeAuth({ auth_mode: 'chatgpt', tokens: { access_token: access, account_id: 'acc' } });
      expect(resolveCodexCliCredential()).toBeNull();
    });

    it('returns null when the access token is not a decodable JWT', () => {
      writeAuth({
        auth_mode: 'chatgpt',
        tokens: { access_token: 'opaque-not-a-jwt', refresh_token: 'r', account_id: 'acc' },
      });
      expect(resolveCodexCliCredential()).toBeNull();
    });
  });
});
