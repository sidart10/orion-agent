/**
 * claude-header-injection — Claude-path OAuth token injection (P1.2, G2+G3).
 *
 * The removed Claude Agent SDK subprocess connected to external HTTP MCP servers from
 * the raw `.mcp.json` defs — it had no access to the singleton's
 * OrionOAuthProvider machinery, so a server the user authorized via Settings
 * (tokens on disk in the vault TokenStorage) would connect UNAUTHENTICATED on
 * `claude-*` models. This helper decorates a runtime CLONE of each
 * OAuth-eligible def with `Authorization: Bearer <access_token>` before
 * `buildNeutralMcpCatalog` spreads the config into the per-query catalog.
 *
 * Invariants (PLAN-mcp-dual-engine-alignment-2026-06-12 §4):
 *   - NEVER mutates the loaded config object — runtime decoration of a clone
 *     only (AI-WITH-YOU: surface, don't rewrite the user's entry on disk).
 *   - Hard Rule 8 (mcp-oauth-singleton-ownership.md): any provider this module
 *     causes to exist is registered through `oauthSingleton.registerProvider`
 *     with NO custom factory, so it is singleton-OWNED and carries the
 *     singleton's translating emit.
 *   - Hard Rule 9: refresh failure NEVER clears on-disk tokens. We return null
 *     and leave the def header-free; the `needs_auth` status overlay surfaces
 *     the state to Settings.
 *
 * Load-bearing case (G2/G3): on a `claude-*`-only session NO
 * `ExternalMcpManager` is ever constructed (it is a Pi-path construct), so the
 * singleton holds no provider for these servers. `getValidAccessToken` must
 * therefore ensure a provider exists BEFORE attempting refresh — otherwise
 * expired-token Claude sessions silently get no header.
 *
 * @module engine/mcp-oauth/claude-header-injection
 */

import { isOAuthEligible } from '../../lib/mcp-oauth-eligibility.mjs';
import { TokenStorage } from './token-storage.mjs';

const noop = () => {};

// Treat tokens expiring within this window as already expired so a token that
// dies mid-handshake doesn't produce a 401 the user can't explain.
const EXPIRY_SKEW_MS = 30_000;

/**
 * Derive the absolute expiry (ms epoch) from a tokens.json shape, or null
 * when the file carries NO expiry information at all (treat as non-expiring).
 *
 * Legacy-file rule (2026-06-12 fix): a file with `expires_in` but no anchor
 * (`obtained_at` / `expires_at`) was written before TokenStorage stamped the
 * write time. The token expires `expires_in` seconds after some UNKNOWN past
 * moment — it may already be dead — so it is treated as already-expired
 * (return 0) to force the silent-refresh path. The refresh re-persists via
 * `provider.saveTokens` → `TokenStorage.writeTokens`, which stamps
 * `obtained_at`, self-healing the file. (Deliberately STRICTER than the
 * display-only derivation in status-snapshot.mjs, which omits an unknown
 * expiry rather than guessing.)
 *
 * @param {object} tokens
 * @returns {number|null}
 */
function tokenExpiryMs(tokens) {
  if (typeof tokens?.expires_at === 'number') return tokens.expires_at;
  if (typeof tokens?.expires_in === 'number') {
    if (typeof tokens?.obtained_at === 'number') {
      return tokens.obtained_at + tokens.expires_in * 1000;
    }
    return 0; // relative expiry with no anchor — assume already expired
  }
  return null;
}

/**
 * Default refresh implementation — reuses the provider's machinery
 * (clientInformation / saveTokens) with the SDK's refreshAuthorization.
 *
 * Deliberately NOT the SDK's full `auth()` orchestrator: on refresh failure
 * `auth()` falls through to a fresh authorization-code flow, which would pop a
 * browser mid-query. A silent pre-query refresh must fail closed (return null)
 * instead. Discovery mirrors `OAuthSingleton.revokeTokens` (server URL treated
 * as the authorization-server URL).
 *
 * Token values are NEVER logged.
 *
 * @param {{ serverName: string, serverDef: object|null, provider: object, tokens: object, log: Function }} ctx
 * @returns {Promise<string|null>} fresh access_token or null
 */
async function refreshViaProvider({ serverName, serverDef, provider, tokens, log }) {
  if (!serverDef?.url) {
    log(`[mcp-oauth] ${serverName}: cannot refresh without a server url`);
    return null;
  }
  const clientInformation = await provider.clientInformation?.();
  if (!clientInformation) {
    log(`[mcp-oauth] ${serverName}: cannot refresh without DCR client info`);
    return null;
  }

  const { discoverAuthorizationServerMetadata, refreshAuthorization } =
    await import('@modelcontextprotocol/sdk/client/auth.js');
  const metadata = await discoverAuthorizationServerMetadata(serverDef.url);
  const newTokens = await refreshAuthorization(serverDef.url, {
    metadata,
    clientInformation,
    refreshToken: tokens.refresh_token,
    addClientAuthentication: provider.addClientAuthentication,
  });
  // saveTokens persists + clears the spent verifier (P0-8) — provider-owned.
  await provider.saveTokens(newTokens);
  return typeof newTokens?.access_token === 'string' && newTokens.access_token
    ? newTokens.access_token
    : null;
}

/**
 * Read tokens.json for a server and return a currently-valid access token,
 * refreshing through a singleton-owned provider when expired.
 *
 * Never throws. Returns null on: no vault, no tokens, expired with no
 * refresh path, or refresh failure (Hard Rule 9 — tokens stay on disk).
 *
 * @param {string} serverName
 * @param {object} opts — see resolveValidAccessToken
 * @returns {Promise<string|null>}
 */
export async function getValidAccessToken(serverName, opts = {}) {
  const { token } = await resolveValidAccessToken(serverName, opts);
  return token;
}

/**
 * Internal resolver behind getValidAccessToken that ALSO reports whether the
 * server has KNOWN-BROKEN auth (SID-174 health-gate signal).
 *
 * `broken === true` ⇔ a token file EXISTS for the server but no valid access
 * token could be produced (read failure, expired with no refresh path, or
 * refresh failure). Never-authed servers (no token file) are NOT broken —
 * they are first-time-auth candidates.
 *
 * Read/refresh failures additionally report `needs_auth` to the singleton's
 * status overlay via `noteStatus` so Claude-path failures become visible in
 * Studio → Tools (previously silent — the overlay only saw Pi-path failures).
 *
 * @param {string} serverName
 * @param {object} opts
 * @param {object|null} [opts.oauthSingleton]  OAuthSingleton (vaultRoot + provider registry)
 * @param {object|null} [opts.serverDef]       .mcp.json def (url needed for refresh)
 * @param {Function} [opts.log]
 * @param {Function} [opts.now]                clock injection (tests)
 * @param {Function|null} [opts.tokenStorageFactory]  ({serverName}) => TokenStorage-like (tests)
 * @param {Function} [opts.attemptRefresh]     refresh seam (tests); default SDK-backed
 * @returns {Promise<{ token: string|null, broken: boolean }>}
 */
async function resolveValidAccessToken(
  serverName,
  {
    oauthSingleton = null,
    serverDef = null,
    log = noop,
    now = Date.now,
    tokenStorageFactory = null,
    attemptRefresh = refreshViaProvider,
  } = {},
) {
  let storage;
  try {
    storage = tokenStorageFactory
      ? tokenStorageFactory({ serverName })
      : new TokenStorage({
          vaultRoot: oauthSingleton?.vaultRoot || undefined,
          serverName,
          log,
        });
  } catch {
    // No active vault (or storage init failure) — nothing to inject.
    return { token: null, broken: false };
  }

  let tokens;
  try {
    tokens = await storage.readTokens();
  } catch (err) {
    log(
      `[mcp-oauth] ${serverName}: token read failed (${err?.message ?? err}) — connecting without Authorization`,
    );
    // SID-174: surface the Claude-path failure to the Studio status overlay.
    // Hard Rule 9: report only — the token file stays on disk untouched.
    oauthSingleton?.noteStatus?.(serverName, 'needs_auth', String(err?.message ?? err));
    return { token: null, broken: true };
  }
  if (!tokens || typeof tokens !== 'object') {
    // Never-authed (no token file) — first-time-auth candidate, NOT broken.
    return { token: null, broken: false };
  }

  const expiry = tokenExpiryMs(tokens);
  const expired = expiry !== null && expiry - EXPIRY_SKEW_MS <= now();
  if (!expired && typeof tokens.access_token === 'string' && tokens.access_token) {
    return { token: tokens.access_token, broken: false };
  }

  // Expired (or access_token absent) — attempt a silent refresh. A token file
  // exists from here on, so every null outcome is a KNOWN-BROKEN auth state.
  if (!tokens.refresh_token || !oauthSingleton) return { token: null, broken: true };

  let provider = null;
  try {
    provider =
      typeof oauthSingleton.getProvider === 'function'
        ? oauthSingleton.getProvider(serverName)
        : null;
    if (!provider && typeof oauthSingleton.registerProvider === 'function') {
      // LOAD-BEARING (G2/G3): a claude-*-only session constructs no
      // ExternalMcpManager, so no provider exists yet. Register one through
      // the singleton's OWN default factory — singleton-owned lifecycle with
      // the singleton's translating emit (Hard Rule 8).
      provider = await oauthSingleton.registerProvider(serverName);
    }
  } catch (err) {
    log(
      `[mcp-oauth] ${serverName}: provider registration for refresh failed (${err?.message ?? err})`,
    );
    return { token: null, broken: true };
  }
  if (!provider) return { token: null, broken: true };

  try {
    const accessToken = await attemptRefresh({
      serverName,
      serverDef,
      provider,
      tokens,
      log,
    });
    if (typeof accessToken === 'string' && accessToken) {
      return { token: accessToken, broken: false };
    }
    return { token: null, broken: true };
  } catch (err) {
    // Hard Rule 9: NEVER clear tokens here. The def stays header-free and the
    // needs_auth status overlay surfaces re-auth to Settings.
    log(
      `[mcp-oauth] ${serverName}: token refresh failed (${err?.message ?? err}) — connecting without Authorization`,
    );
    // SID-174: report to the overlay so Studio shows needs_auth for the
    // Claude path too (previously Pi-only).
    oauthSingleton?.noteStatus?.(serverName, 'needs_auth', String(err?.message ?? err));
    return { token: null, broken: true };
  }
}

/**
 * detectBrokenOAuth — resolution/status pass WITHOUT header decoration
 * (Spec 2 / mega-plan Task 5 extraction).
 *
 * The neutral catalog (query/neutral-mcp-catalog.mjs) needs the SID-174
 * `brokenAuth` health-gate signal for BOTH engines' curated server sets,
 * while header injection itself is Claude-only and lives in
 * the deleted query/claude-mcp-adapter.mjs (Spec 9 Task 12). This export shares the exact
 * `resolveValidAccessToken` pass `injectOAuthHeaders` uses — same broken
 * semantics (token file EXISTS but read/refresh failed), same `needs_auth`
 * status-overlay reporting, same Hard Rule 9 (never clears on-disk tokens).
 *
 * A refresh performed here PERSISTS via `provider.saveTokens`, so the
 * adapter's later `injectOAuthHeaders` call on the surviving servers reads
 * the fresh token from disk and does NOT double-refresh.
 *
 * Never throws per-server; the caller treats a thrown iteration as fail-open.
 *
 * @param {Object<string, object>|null|undefined} mcpServers
 * @param {object} opts — see resolveValidAccessToken (oauthSingleton, log, + test seams)
 * @returns {Promise<Set<string>>} names with KNOWN-BROKEN auth
 */
export async function detectBrokenOAuth(mcpServers, opts = {}) {
  const brokenAuth = new Set();
  if (!mcpServers || typeof mcpServers !== 'object') return brokenAuth;
  for (const [name, def] of Object.entries(mcpServers)) {
    if (!isOAuthEligible(def)) continue;
    const { broken } = await resolveValidAccessToken(name, {
      ...opts,
      serverDef: def,
    });
    if (broken) brokenAuth.add(name);
  }
  return brokenAuth;
}

/**
 * Decorate OAuth-eligible servers in an `.mcp.json`-shaped map with
 * `Authorization: Bearer <token>` headers from the vault TokenStorage.
 *
 * Returns `{ servers, brokenAuth }` (SID-174 return-shape change — the sole
 * caller is query/neutral-mcp-catalog.mjs):
 *   - `servers` — a NEW top-level map. Decorated defs are shallow CLONES with
 *     a cloned `headers` object; untouched defs keep reference identity. The
 *     input map and its defs are never mutated.
 *   - `brokenAuth` — Set of OAuth-eligible server names with KNOWN-BROKEN
 *     auth: a token file EXISTS but read/refresh failed. Never-authed servers
 *     (no token file) are NOT included — they are first-time-auth candidates.
 *     The assemble health-gate excludes these names from the session.
 *
 * @param {Object<string, object>|null|undefined} mcpServers
 * @param {object} opts — see resolveValidAccessToken (oauthSingleton, log, + test seams)
 * @returns {Promise<{ servers: Object<string, object>, brokenAuth: Set<string> }>}
 */
export async function injectOAuthHeaders(mcpServers, opts = {}) {
  const { log = noop } = opts;
  const brokenAuth = new Set();
  if (!mcpServers || typeof mcpServers !== 'object') {
    return { servers: {}, brokenAuth };
  }

  const out = {};
  for (const [name, def] of Object.entries(mcpServers)) {
    out[name] = def;
    if (!isOAuthEligible(def)) continue;

    const { token: accessToken, broken } = await resolveValidAccessToken(name, {
      ...opts,
      serverDef: def,
    });
    if (broken) brokenAuth.add(name);
    if (!accessToken) continue;

    out[name] = {
      ...def,
      headers: {
        ...(def.headers || {}),
        Authorization: `Bearer ${accessToken}`,
      },
    };
    log(`[mcp-oauth] ${name}: injected Authorization header for Claude path`);
  }
  return { servers: out, brokenAuth };
}
