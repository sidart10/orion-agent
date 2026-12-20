/**
 * OrionOAuthProvider — implements MCP SDK's OAuthClientProvider interface.
 *
 * Path C architecture (PLAN-mcp-http-oauth, IMPL-002): the SDK's `auth()`
 * orchestrator handles the OAuth 2.1 protocol heavy-lift (PKCE generation,
 * RFC 7591 DCR, RFC 9728 discovery, refresh-token exchange, error
 * classification). This provider is a THIN bridge between SDK callbacks and
 * Orion's vault-scoped storage + browser launcher + callback server.
 *
 * ## SDK interface methods (10 implemented)
 *
 *   1.  get redirectUrl                — pinned `http://localhost:19876/callback`
 *   2.  get clientMetadata             — RFC 7591 DCR registration shape
 *   3.  state()                        — crypto-random hex CSRF nonce
 *   4.  clientInformation()            — read DCR client.json
 *   5.  saveClientInformation(info)    — write DCR client.json
 *   6.  tokens()                       — read tokens.json
 *   7.  saveTokens(tokens)             — write tokens.json + clear verifier (P0-8)
 *   8.  redirectToAuthorization(url)   — open browser + await callback
 *   9.  saveCodeVerifier(v)            — write code-verifier.json
 *   10. codeVerifier()                 — read code-verifier.json
 *   PLUS invalidateCredentials(scope)  — P0-15 cleanup entrypoint
 *
 * ## P0-7 (executor)
 * code-developer / kraken / spark / sleuth subagents are FORBIDDEN per HARD
 * DIRECTIVE 2026-04-27. This file
 * is implemented directly by the CCW orchestrator's chosen executor (claude).
 *
 * ## P0-8 (RFC 7636 §4.5 verifier one-shot)
 * The PKCE code_verifier is a one-shot secret. After the auth server exchanges
 * it for tokens (saveTokens success), the verifier MUST be deleted. Reusing
 * a verifier across flows is rejected by RFC 7636-compliant servers AND opens
 * a replay window. Cleanup happens on:
 *   - saveTokens success            -> via invalidateCredentials('verifier')
 *   - flow rejection (any throw)    -> via invalidateCredentials('verifier')
 *
 * ## P0-9 / SOL-ISS-20260427-005 (CallbackServer ownership)
 * The CallbackServer is process-scoped and owned by OAuthSingleton. This
 * provider may receive a reference when the caller wants the legacy
 * "open browser and wait inline" flow, OR it may run in non-blocking mode
 * where redirectToAuthorization() only opens the browser and notifies the
 * singleton about the authorization URL/state.
 *
 * ## P0-12 (stale-verifier on flow START)
 * Sidecar crash mid-OAuth leaves a stale code-verifier.json on disk. The next
 * flow MUST clear it BEFORE saving the new verifier — otherwise the on-disk
 * write race could leave stale contents. Handled in redirectToAuthorization.
 *
 * ## P0-15 (invalidateCredentials scope contract — SDK auto-fires)
 * The SDK's `auth()` orchestrator (auth.js:149,153) auto-fires
 * `provider.invalidateCredentials?.(scope)` on:
 *   - InvalidClientError       -> scope='all'
 *   - UnauthorizedClientError  -> scope='all'
 *   - InvalidGrantError        -> scope='tokens'
 *
 * This is the canonical cleanup entrypoint. The manager (P0-11 refresh-failure
 * handler) MUST go through this method, never call TokenStorage.clear*()
 * directly. Otherwise SDK auto-fire and manager fire would race / double-fire.
 *
 * @module engine/mcp-oauth/orion-oauth-provider
 */

import { randomBytes } from 'node:crypto';

import { McpToolError } from '../mcp-bridge.mjs';
import { TokenStorage } from './token-storage.mjs';
import { OAUTH_CALLBACK_PORT, OAUTH_CALLBACK_REDIRECT_URI } from './callback-server.mjs';

const DEFAULT_CALLBACK_TIMEOUT_MS = 300_000; // 5 min — matches CallbackServer

/**
 * OAuth 2.1 provider for one MCP server's session.
 *
 * @example
 *   const provider = new OrionOAuthProvider({
 *     serverName: 'linear',
 *     vaultRoot: process.env.ORION_VAULT_ROOT, // optional in production
 *     callbackPort: 19876,                      // pinned per D8
 *     callbackServer,                           // shared from OAuthSingleton (P0-9)
 *     log: (level, msg, meta) => sidecarLog(level, msg, meta),
 *   });
 *   // SDK consumes the provider via the auth() orchestrator:
 *   await auth(provider, { serverUrl, ... });
 */
export class OrionOAuthProvider {
  /**
   * @param {object} opts
   * @param {string} opts.serverName              MCP server identifier (filesystem-safe)
   * @param {string} [opts.vaultRoot]             Vault root override (tests)
   * @param {number} [opts.callbackPort=19876]    MUST equal 19876 per D8 Option A
   * @param {object} [opts.callbackServer]        Shared CallbackServer (P0-9)
   * @param {Function} [opts.log]                 Logger; sensitive content NEVER logged
   * @param {Function} [opts.emit]                F2 (2026-04-30) — IPC emit channel. Fires `mcpOAuthRedirect {server, authUrl}` so the Rust routing handler launches the browser via tauri-plugin-opener. Defaults to noop. See `docs/architecture/mcp-oauth-singleton-ownership.md` Hard Rule #8.
   * @param {number} [opts.callbackTimeoutMs]     Override callback wait timeout (default 5min)
   * @param {boolean} [opts.awaitCallbackInRedirect=true]
   *   When true, redirectToAuthorization() waits on callbackServer.waitForCallback().
   *   When false, it only opens the browser and returns immediately; the caller
   *   is responsible for finishing the OAuth flow later (via transport.finishAuth()).
   * @param {(ctx: { serverName: string, state: string, authorizationUrl: string }) => (void|Promise<void>)} [opts.onAuthorizationUrl]
   *   Optional hook fired after the state is parsed from the authorization URL
   *   and before the browser is opened. Used by OAuthSingleton to register the
   *   pending state/transport mapping.
   */
  constructor({
    serverName,
    vaultRoot,
    callbackPort = OAUTH_CALLBACK_PORT,
    callbackServer = null,
    log,
    emit,
    callbackTimeoutMs = DEFAULT_CALLBACK_TIMEOUT_MS,
    awaitCallbackInRedirect = true,
    onAuthorizationUrl = null,
  } = {}) {
    if (!serverName || typeof serverName !== 'string') {
      throw new McpToolError('OrionOAuthProvider: serverName is required', {
        code: 'OAUTH_CONFIG_INVALID',
        source: 'mcp-oauth',
        retryable: false,
      });
    }

    // D8 Option A: port 19876 is hard-pinned. The CallbackServer also pins it,
    // but we assert here so a mis-configured caller is rejected loudly with the
    // correct error code BEFORE the SDK's auth() flow tries to construct
    // clientMetadata with an inconsistent redirect_uri.
    if (callbackPort !== OAUTH_CALLBACK_PORT) {
      throw new McpToolError(
        `OrionOAuthProvider: callbackPort must equal ${OAUTH_CALLBACK_PORT} (got ${callbackPort}). ` +
          'Port 19876 is pinned per D8 Option A — DCR redirect_uri stability requires a fixed port.',
        {
          code: 'OAUTH_CONFIG_INVALID',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }

    this.serverName = serverName;
    this.callbackPort = callbackPort;
    this._callbackServer = callbackServer;
    this._callbackTimeoutMs = callbackTimeoutMs;
    this._log = typeof log === 'function' ? log : () => {};
    this._emit = typeof emit === 'function' ? emit : () => {};
    this._awaitCallbackInRedirect = awaitCallbackInRedirect !== false;
    this._onAuthorizationUrl =
      typeof onAuthorizationUrl === 'function' ? onAuthorizationUrl : null;
    this._tokenStorage = new TokenStorage({ vaultRoot, serverName, log: this._log });

    // Track the most recently issued state so redirectToAuthorization can
    // register a waiter for it. The SDK calls state() then immediately calls
    // redirectToAuthorization with the URL it built using that state.
    this._lastState = null;
  }

  // ---------------------------------------------------------------------------
  // SDK OAuthClientProvider interface
  // ---------------------------------------------------------------------------

  /**
   * The redirect URI the auth server will send the user agent back to.
   * Pinned per D8 Option A.
   *
   * @returns {string}
   */
  get redirectUrl() {
    return OAUTH_CALLBACK_REDIRECT_URI;
  }

  /**
   * RFC 7591 Dynamic Client Registration metadata.
   *
   * `token_endpoint_auth_method: 'none'` (D2 decision) — public client; PKCE
   * provides the security guarantee, no client_secret on token exchange.
   *
   * `redirect_uris` is a SINGLE-element array (D8 Option A) — multi-URI DCR
   * is not used; the registered redirect_uri is pinned to the callback URL.
   *
   * @returns {import('@modelcontextprotocol/sdk/shared/auth.js').OAuthClientMetadata}
   */
  get clientMetadata() {
    return {
      client_name: 'Orion-Butler',
      redirect_uris: [OAUTH_CALLBACK_REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  /**
   * Generate a fresh CSRF nonce for the authorization request. The SDK calls
   * this once per flow, embeds it in the authorization URL, then expects the
   * matching value back on the callback.
   *
   * crypto.randomBytes(32) -> 64-char hex string. >= 32 chars per convergence.
   *
   * @returns {string}
   */
  state() {
    const value = randomBytes(32).toString('hex');
    this._lastState = value;
    return value;
  }

  /**
   * Read DCR-registered client info, or undefined if not yet registered.
   *
   * @returns {Promise<object|undefined>}
   */
  async clientInformation() {
    return this._tokenStorage.readClient();
  }

  /**
   * Save DCR-registered client info after a successful registration.
   *
   * @param {object} info
   * @returns {Promise<void>}
   */
  async saveClientInformation(info) {
    await this._tokenStorage.writeClient(info);
  }

  /**
   * Read OAuth tokens, or undefined if no session yet.
   *
   * @returns {Promise<object|undefined>}
   */
  async tokens() {
    return this._tokenStorage.readTokens();
  }

  /**
   * Persist tokens after a successful authorization-code or refresh exchange.
   *
   * RFC 7636 §4.5 (P0-8): the code_verifier is a one-shot secret. Once the
   * server has issued tokens, the verifier MUST be deleted. We route through
   * `invalidateCredentials('verifier')` so SDK-auto-fire and manager-side
   * cleanup share the same code path (P0-15).
   *
   * @param {object} tokens
   * @returns {Promise<void>}
   */
  async saveTokens(tokens) {
    await this._tokenStorage.writeTokens(tokens);
    // P0-8: delete the now-spent verifier. Idempotent — if cleanup ran on the
    // error path first it's a no-op.
    await this.invalidateCredentials('verifier');
  }

  /**
   * Open the system browser at the authorization URL and await the callback.
   *
   * P0-12 (corrected 2026-06-12): the bundled @modelcontextprotocol/sdk
   * auth.js calls `saveCodeVerifier` BEFORE `redirectToAuthorization`
   * (auth.js:309-310), so the on-disk order for one flow is:
   *   1. saveCodeVerifier(<new>)              <- SDK, atomic overwrite
   *   2. <this method>                        <- MUST NOT touch the verifier
   *   3. ...wait for callback...
   *   4. saveTokens(<new>)                    <- SDK callback
   *   5. invalidateCredentials('verifier')   <- saveTokens (P0-8)
   *
   * This method previously swept the verifier at step 2 under the inverted
   * assumption that the SDK saves AFTER redirect — which deleted the FRESH
   * verifier one await after the SDK wrote it and made every token exchange
   * fail with OAUTH_VERIFIER_MISSING. Crash-orphaned verifiers need no sweep
   * here: saveCodeVerifier's atomic overwrite (step 1) replaces any stale
   * file at the start of the next flow.
   *
   * On flow rejection (timeout, CSRF, user-cancel), we MUST clean up the
   * verifier on the way out — otherwise the next retry hits an auth server
   * with a fresh code but a stale verifier.
   *
   * P0-9: this method does NOT call server.stop() — only OAuthSingleton.shutdown() does.
   *
   * @param {URL} authorizationUrl
   * @returns {Promise<void>}
   */
  async redirectToAuthorization(authorizationUrl) {
    if (!authorizationUrl) {
      throw new McpToolError(
        'OrionOAuthProvider: redirectToAuthorization requires authorizationUrl',
        {
          code: 'OAUTH_REDIRECT_INVALID',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }

    // The SDK passes a URL object; coerce to string for browser launch + URL
    // parsing for state extraction.
    const urlString = String(authorizationUrl);
    let url;
    try {
      url = authorizationUrl instanceof URL ? authorizationUrl : new URL(urlString);
    } catch (err) {
      throw new McpToolError(
        `OrionOAuthProvider: invalid authorizationUrl: ${err.message}`,
        {
          code: 'OAUTH_REDIRECT_INVALID',
          source: 'mcp-oauth',
          retryable: false,
          cause: err,
        },
      );
    }

    // Trust the URL's own state parameter over our cached lastState — the SDK
    // is the authority on what state it embedded into the redirect.
    const state = url.searchParams.get('state') || this._lastState;
    if (!state) {
      throw new McpToolError(
        'OrionOAuthProvider: authorizationUrl missing state parameter',
        {
          code: 'OAUTH_REDIRECT_INVALID',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }

    if (this._awaitCallbackInRedirect && !this._callbackServer) {
      throw new McpToolError(
        'OrionOAuthProvider: no callbackServer configured — caller must wire OAuthSingleton/CallbackServer before waiting inline for a callback',
        {
          code: 'OAUTH_CALLBACK_SERVER_MISSING',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }

    // P0-12 (corrected): the SDK saved THIS flow's verifier immediately
    // before calling us (auth.js:309-310) — sweeping here destroyed it and
    // broke every token exchange. Stale crash-orphans are handled by the
    // atomic overwrite in saveCodeVerifier; do NOT touch the verifier here.

    if (this._onAuthorizationUrl) {
      await this._onAuthorizationUrl({
        serverName: this.serverName,
        state,
        authorizationUrl: urlString,
      });
    }

    let waiter = null;
    if (this._awaitCallbackInRedirect) {
      // Register the waiter BEFORE opening the browser. The browser launch is
      // synchronous but the user may complete the auth flow extremely fast on a
      // pre-authorized client (instant 302 back to localhost).
      waiter = this._callbackServer.waitForCallback(state, this._callbackTimeoutMs);
    }

    // F2 (2026-04-30): emit `mcpOAuthRedirect` so the Rust routing handler
    // launches the browser via tauri-plugin-opener (Rust-owned per
    // docs/architecture/mcp-oauth-singleton-ownership.md Hard Rule #8). Order
    // matters — emit AFTER state registration (onAuthorizationUrl above) and
    // AFTER waiter arming, so the instant-pre-authorized 302 case still finds
    // a registered state. _emit is effectively non-throwing for plain string
    // payloads (see protocol/emit.mjs — EPIPE caught, future calls no-op);
    // browser-launch failures now surface as orion://mcpOAuth/error from
    // routing.rs, NOT as McpToolError(OAUTH_BROWSER_LAUNCH_FAILED) from here.
    this._log(`[mcp-oauth] ${this.serverName}: requesting browser open via Rust shell`);
    this._emit({
      type: 'mcpOAuthRedirect',
      server: this.serverName,
      authUrl: urlString,
    });

    if (!waiter) {
      return;
    }

    try {
      await waiter;
      // Success path: SDK will call saveTokens shortly which clears verifier.
      // Do NOT clear here or we race ourselves.
    } catch (err) {
      // Flow rejection (timeout, CSRF, server-stopped, OAuth ?error=...).
      // Verifier is now stale-on-disk; sweep it so the next retry starts clean.
      try {
        await this.invalidateCredentials('verifier');
      } catch (cleanupErr) {
        // Best-effort: log but don't mask the original failure.
        this._log(
          `[mcp-oauth] ${this.serverName}: verifier cleanup after flow rejection failed (errCode=${cleanupErr?.code ?? 'unknown'})`,
        );
      }
      throw err;
    }
  }

  /**
   * Save the PKCE code_verifier the SDK generated for this flow.
   *
   * @param {string} verifier
   * @returns {Promise<void>}
   */
  async saveCodeVerifier(verifier) {
    await this._tokenStorage.writeCodeVerifier(verifier);
  }

  /**
   * Read the previously-saved code_verifier. Per the SDK contract, returns a
   * string (never undefined) — if no verifier is on disk we throw, because
   * codeVerifier() is only called during token exchange, where the verifier
   * MUST exist.
   *
   * @returns {Promise<string>}
   */
  async codeVerifier() {
    const v = await this._tokenStorage.readCodeVerifier();
    if (typeof v !== 'string' || v.length === 0) {
      throw new McpToolError(
        'OrionOAuthProvider: code_verifier missing — flow state inconsistent (sidecar crash mid-flow?)',
        {
          code: 'OAUTH_VERIFIER_MISSING',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }
    return v;
  }

  /**
   * P0-15 — canonical credential cleanup entrypoint.
   *
   * The SDK's `auth()` orchestrator (auth.js:149,153) auto-fires this on
   * recoverable error paths:
   *   - InvalidClientError       -> scope='all'
   *   - UnauthorizedClientError  -> scope='all'
   *   - InvalidGrantError        -> scope='tokens'
   *
   * The manager's P0-11 refresh-failure handler MUST also route through this
   * method (never call TokenStorage.clear*() directly) so SDK auto-fire and
   * manager fire share the same code path. Each scope branch is idempotent.
   *
   * @param {'all'|'client'|'tokens'|'verifier'} scope
   * @returns {Promise<void>}
   */
  async invalidateCredentials(scope) {
    switch (scope) {
      case 'verifier':
        await this._tokenStorage.clearCodeVerifier();
        return;
      case 'tokens':
        await this._tokenStorage.clearTokens();
        return;
      case 'client':
        await this._tokenStorage.clearClient();
        return;
      case 'all':
        await this._tokenStorage.clear();
        return;
      default:
        throw new McpToolError(
          `OrionOAuthProvider: invalidateCredentials scope must be 'all'|'client'|'tokens'|'verifier' (got ${String(scope)})`,
          {
            code: 'OAUTH_INVALIDATE_BAD_SCOPE',
            source: 'mcp-oauth',
            retryable: false,
          },
        );
    }
  }

  /**
   * Re-root this provider's storage to a new vault root.
   *
   * Used by OAuthSingleton.reset({ newVaultRoot }) on auth/account changes so
   * future token writes land under the current user's vault.
   *
   * @param {string|undefined|null} vaultRoot
   */
  setVaultRoot(vaultRoot) {
    this._tokenStorage = new TokenStorage({
      vaultRoot,
      serverName: this.serverName,
      log: this._log,
    });
  }
}

// F2 (2026-04-30): the platform-spawn `defaultOpenBrowser` helper was deleted.
// Browser launch is now Rust-owned via tauri-plugin-opener — the sidecar
// emits `mcpOAuthRedirect {server, authUrl}` and the Rust routing handler
// (`registry/routing.rs::McpOAuthRedirect` arm) calls `app.opener().open_url()`.
// See `docs/architecture/mcp-oauth-singleton-ownership.md` Hard Rule #8.
