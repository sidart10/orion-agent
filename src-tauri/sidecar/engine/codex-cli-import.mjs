/**
 * Import the OFFICIAL Codex CLI token — engine core (IMP-001).
 *
 * The official `codex login` (and the Codex VS Code extension) write
 * `~/.codex/auth.json` (with `CODEX_HOME` overriding `~/.codex`). That file holds
 * a ChatGPT-subscription OAuth token whose JWT carries `chatgpt_plan_type='plus'`
 * (the real Plus entitlement). pi-coding-agent's own in-app PKCE login mints a
 * DIFFERENT token that OpenAI tags `chatgpt_plan_type='prolite'` and throttles.
 *
 * This module reads the official file and maps it to Orion's pi-format
 * credential so the Plus token can replace the self-minted prolite one. It is
 * the Node port of Hermes `hermes_cli/auth.py::_import_codex_cli_tokens`:
 *   - resolves `CODEX_HOME||~/.codex` + `/auth.json`,
 *   - requires `auth_mode === 'chatgpt'` + a `tokens` object with access+refresh,
 *   - rejects an EXPIRED access token (decoded via the JWT `exp` claim),
 *   - NEVER writes back to the shared file (read-only — codex CLI keeps it fresh).
 *
 * PURE module: ONLY node:fs + node:os + node:path. No @mariozechner/* import — so
 * its consumers' tests do not need to mock the pi-coding-agent barrel.
 *
 * SECURITY: the access/refresh tokens are NEVER logged or returned in any error
 * path — only non-secret fields (planType, expires, source, accountId).
 *
 * @module engine/codex-cli-import
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The OpenAI custom-claim namespace nested inside the access-token JWT payload. */
const OPENAI_AUTH_NAMESPACE = 'https://api.openai.com/auth';

/**
 * Decode the claims (payload) of a JWT WITHOUT verifying its signature.
 *
 * A JWT is `header.payload.signature`; the payload is base64url-encoded JSON.
 * This is pure and never throws — returns the parsed payload object, or `null`
 * on any error (non-string input, wrong segment count, bad base64url, bad JSON).
 *
 * Shared helper: IMP-003 (codex-oauth status) imports this too.
 *
 * @param {string} jwt - the JWT string.
 * @returns {Record<string, any> | null} the decoded payload, or null.
 */
export function decodeJwtClaims(jwt) {
  try {
    if (typeof jwt !== 'string') return null;
    const segments = jwt.split('.');
    if (segments.length < 2) return null;
    const payloadSegment = segments[1];
    if (!payloadSegment) return null;
    const json = Buffer.from(payloadSegment, 'base64url').toString('utf8');
    const claims = JSON.parse(json);
    // A JWT payload must be a plain object.
    if (claims === null || typeof claims !== 'object' || Array.isArray(claims)) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

/**
 * Resolve the OFFICIAL Codex CLI auth.json path.
 *
 * `CODEX_HOME` (trimmed, non-empty) overrides the default `~/.codex` directory.
 * Cross-platform via node:os/node:path.
 *
 * @returns {string} absolute path to the codex CLI auth.json.
 */
export function getCodexCliAuthPath() {
  const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex');
  return join(codexHome, 'auth.json');
}

/**
 * Read the official Codex CLI token file and map it to Orion's pi-format
 * credential.
 *
 * Returns null (fails SAFE — never throws) when:
 *   - the file is missing,
 *   - the file is unparseable JSON,
 *   - `auth_mode` !== 'chatgpt' or there is no `tokens` object,
 *   - `access_token` or `refresh_token` is absent,
 *   - the access token is not a decodable JWT, has no `exp`, or is EXPIRED.
 *
 * On success returns:
 *   {
 *     access:    tokens.access_token,
 *     refresh:   tokens.refresh_token,
 *     expires:   decodeJwtClaims(access_token).exp * 1000,   // epoch ms
 *     planType:  <auth-namespace chatgpt_plan_type, lowercased>,  // e.g. 'plus'
 *     accountId: tokens.account_id ?? <auth-namespace chatgpt_account_id>,
 *     source:    'codex-cli',
 *   }
 *
 * @returns {{ access: string, refresh: string, expires: number, planType: string|undefined, accountId: string|undefined, source: 'codex-cli' } | null}
 */
export function resolveCodexCliCredential() {
  try {
    const authPath = getCodexCliAuthPath();
    if (!existsSync(authPath)) return null;

    let parsed;
    try {
      parsed = JSON.parse(readFileSync(authPath, 'utf8'));
    } catch {
      return null; // malformed JSON
    }

    if (parsed === null || typeof parsed !== 'object') return null;
    if (parsed.auth_mode !== 'chatgpt') return null;

    const tokens = parsed.tokens;
    if (tokens === null || typeof tokens !== 'object') return null;

    const access = tokens.access_token;
    const refresh = tokens.refresh_token;
    if (typeof access !== 'string' || access.length === 0) return null;
    if (typeof refresh !== 'string' || refresh.length === 0) return null;

    // Decode the access token to read exp + plan/account claims.
    const claims = decodeJwtClaims(access);
    if (!claims) return null;

    // We require a known expiry; reject if missing or already expired.
    const exp = claims.exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) return null;
    const expires = exp * 1000; // JWT exp is in seconds; pi expects epoch ms.
    if (expires <= Date.now()) return null; // expired

    const authClaims =
      claims[OPENAI_AUTH_NAMESPACE] && typeof claims[OPENAI_AUTH_NAMESPACE] === 'object'
        ? claims[OPENAI_AUTH_NAMESPACE]
        : {};

    const rawPlan = authClaims.chatgpt_plan_type;
    const planType = typeof rawPlan === 'string' ? rawPlan.toLowerCase() : undefined;

    const accountId =
      (typeof tokens.account_id === 'string' && tokens.account_id) ||
      (typeof authClaims.chatgpt_account_id === 'string' && authClaims.chatgpt_account_id) ||
      undefined;

    return { access, refresh, expires, planType, accountId, source: 'codex-cli' };
  } catch {
    // Defensive: any unexpected error fails SAFE.
    return null;
  }
}
