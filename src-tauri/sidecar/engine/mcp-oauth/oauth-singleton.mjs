/**
 * OAuthSingleton — process-scoped owner of MCP OAuth lifecycle.
 *
 * One sidecar process owns:
 *   - one shared CallbackServer
 *   - one OrionOAuthProvider per server_name
 *   - one pending state registry for finishAuth(code) completion
 *
 * Per-turn ExternalMcpManager instances borrow providers from here; they do
 * not own provider or callback-server teardown.
 *
 * @module engine/mcp-oauth/oauth-singleton
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { McpToolError } from '../mcp-bridge.mjs';
import { CallbackServer } from './callback-server.mjs';
import { OrionOAuthProvider } from './orion-oauth-provider.mjs';

const STATE_TTL_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
const INSTANCE_CACHE = new Map();

function noop() {}

function isUnauthorizedError(err) {
  return (
    err?.name === 'UnauthorizedError' ||
    err?.constructor?.name === 'UnauthorizedError' ||
    err?.code === 'UNAUTHORIZED'
  );
}

function coerceError(err) {
  if (err instanceof Error) return err;
  return new Error(String(err ?? 'Unknown OAuth error'));
}

/**
 * @typedef {{
 *   serverName: string,
 *   provider: OrionOAuthProvider,
 *   transport?: StreamableHTTPClientTransport | null,
 *   createdAt: number,
 *   expiresAt: number,
 * }} OAuthStateEntry
 */

export class OAuthSingleton {
  #vaultRoot;

  #log;

  #emit;

  #callbackServerFactory;

  #providerFactory;

  #clientFactory;

  #transportFactory;

  #now;

  #callbackServer = null;

  #providers = new Map();

  #registerPromises = new Map();

  #stateRegistry = new Map();

  // #pendingTransports: Map<serverName, transport>
  // Single-flight invariant — at most ONE in-flight OAuth transport per
  // server at any time. trackPendingTransport rejects
  // (OAUTH_FLOW_IN_PROGRESS) if already set; cleared by registerState
  // (consume) or clearPendingTransport (cancel/teardown).
  #pendingTransports = new Map();

  // P5.1 (G7) — process-scoped status overlay: Map<serverName,
  // { status, lastError, updatedAt }>. Written by ExternalMcpManager status
  // transitions (forwarded from its #setOAuthStatus) and by this singleton's
  // own callback success/failure paths. Read by collectOAuthStatuses
  // (engine/mcp-oauth/status-snapshot.mjs) so 'error' / 'needs_auth' /
  // 'unreachable' survive into the Settings snapshot after the per-turn
  // manager is gone. Pi-manager-sourced ONLY — Claude-only sessions construct
  // no manager and never populate it (known limitation, by design).
  #statusOverlay = new Map();

  #sweeper = null;

  #fetchFn;

  #discoverMetadataFn;

  // Bounds startFlow's connect so a hung / slow / non-conformant server can't
  // strand the pending transport indefinitely (default 10s; the Rust IPC times
  // out at 15s, and the #sweep TTL never evicts pending transports).
  #connectTimeoutMs;

  constructor({
    vaultRoot,
    log,
    emit,
    callbackServerFactory,
    providerFactory,
    clientFactory,
    transportFactory,
    fetchFn,
    discoverMetadataFn,
    now,
    connectTimeoutMs,
  } = {}) {
    this.#vaultRoot = vaultRoot || process.env.ORION_VAULT_ROOT || null;
    this.#log = typeof log === 'function' ? log : noop;
    this.#emit = typeof emit === 'function' ? emit : noop;
    this.#callbackServerFactory =
      typeof callbackServerFactory === 'function'
        ? callbackServerFactory
        : () => new CallbackServer({ log: this.#log });
    this.#providerFactory =
      typeof providerFactory === 'function'
        ? providerFactory
        : ({ serverName, serverUrl }) =>
            new OrionOAuthProvider({
              serverName,
              serverUrl,
              vaultRoot: this.#vaultRoot || undefined,
              log: this.#log,
              emit: this.#emit,
              awaitCallbackInRedirect: false,
              onAuthorizationUrl: ({ state }) =>
                this.registerState(state, serverName),
            });
    this.#clientFactory =
      typeof clientFactory === 'function'
        ? clientFactory
        : ({ serverName }) => new Client({ name: `orion-oauth-${serverName}`, version: '1.0.0' });
    this.#transportFactory =
      typeof transportFactory === 'function'
        ? transportFactory
        : ({ url, provider, serverDef }) => {
            // P1a: mint the token over the SAME transport the runtime will use.
            // An sse+oauth server (e.g. make, whose GET /sse returns 401) must
            // get its OAuth challenge via SSE — a StreamableHTTP POST to an SSE
            // endpoint would 404 and never surface the challenge.
            if (
              serverDef &&
              (serverDef.type === 'sse' || serverDef.transport === 'sse')
            ) {
              return new SSEClientTransport(url, { authProvider: provider });
            }
            return new StreamableHTTPClientTransport(url, {
              authProvider: provider,
            });
          };
    this.#fetchFn = typeof fetchFn === 'function' ? fetchFn : globalThis.fetch?.bind(globalThis);
    this.#discoverMetadataFn = typeof discoverMetadataFn === 'function' ? discoverMetadataFn : null;
    this.#now = typeof now === 'function' ? now : Date.now;
    const envTimeout = Number(process.env.ORION_MCP_OAUTH_CONNECT_TIMEOUT_MS);
    this.#connectTimeoutMs =
      Number.isFinite(connectTimeoutMs) && connectTimeoutMs > 0
        ? connectTimeoutMs
        : Number.isFinite(envTimeout) && envTimeout > 0
          ? envTimeout
          : 10000;
    this.#startSweeper();
  }

  get vaultRoot() {
    return this.#vaultRoot;
  }

  /**
   * Ensure a provider exists for the given server.
   *
   * Concurrent calls for the same serverName are deduped via the
   * `#registerPromises` map (mirrors `ExternalMcpManager.connect()` pattern):
   * the first caller wins, subsequent in-flight callers receive the same
   * promise. Without this, two concurrent calls could both pass the
   * `existing === undefined` check, both run their factory, and the second
   * `set` would clobber the first — leaving an orphaned provider that
   * `reset()` cannot reach.
   *
   * @param {string} serverName
   * @param {(ctx: { serverName: string, vaultRoot: string|null, registerState: (state: string) => Promise<void> }) => OrionOAuthProvider|Promise<OrionOAuthProvider>} [providerFactory]
   * @returns {Promise<OrionOAuthProvider>}
   */
  async registerProvider(serverName, providerFactory) {
    if (!serverName || typeof serverName !== 'string') {
      throw new Error('OAuthSingleton.registerProvider: serverName is required');
    }

    const existing = this.#providers.get(serverName);
    if (existing) {
      if (typeof existing.setVaultRoot === 'function') {
        existing.setVaultRoot(this.#vaultRoot || undefined);
      }
      return existing;
    }

    const inflight = this.#registerPromises.get(serverName);
    if (inflight) {
      return inflight;
    }

    const factory = providerFactory || this.#providerFactory;
    const promise = (async () => {
      const provider = await factory({
        serverName,
        vaultRoot: this.#vaultRoot,
        registerState: (state) => this.registerState(state, serverName),
        emit: this.#emit,
      });

      if (typeof provider?.setVaultRoot === 'function') {
        provider.setVaultRoot(this.#vaultRoot || undefined);
      }

      this.#providers.set(serverName, provider);
      return provider;
    })();

    this.#registerPromises.set(serverName, promise);
    try {
      return await promise;
    } finally {
      this.#registerPromises.delete(serverName);
    }
  }

  getProvider(serverName) {
    return this.#providers.get(serverName) || null;
  }

  /**
   * Track the transport that is about to trigger an OAuth redirect.
   *
   * The next registerState(state, serverName) call consumes this transport and
   * binds it to the state entry so callback handling can later call
   * transport.finishAuth(code) after the original turn/manager has gone away.
   *
   * @param {string} serverName
   * @param {StreamableHTTPClientTransport} transport
   */
  trackPendingTransport(serverName, transport) {
    if (this.#pendingTransports.has(serverName)) {
      throw new McpToolError(
        `OAuth flow already in progress for server '${serverName}'. Wait for the existing flow to complete or cancel via disconnect.`,
        {
          code: 'OAUTH_FLOW_IN_PROGRESS',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }
    this.#pendingTransports.set(serverName, transport);
  }

  clearPendingTransport(serverName) {
    this.#pendingTransports.delete(serverName);
  }

  /**
   * Register an in-flight OAuth state and arm the callback waiter.
   *
   * @param {string} state
   * @param {string} serverName
   */
  async registerState(state, serverName) {
    await this.#ensureCallbackServer();

    const provider = this.#providers.get(serverName);
    const transport = this.#pendingTransports.get(serverName) || null;
    const createdAt = this.#now();
    const entry = {
      serverName,
      provider,
      transport,
      createdAt,
      expiresAt: createdAt + STATE_TTL_MS,
    };

    this.#stateRegistry.set(state, entry);
    this.#pendingTransports.delete(serverName);

    this.#callbackServer
      .waitForCallback(state, STATE_TTL_MS)
      .then(({ code }) => this.handleCallback(state, code))
      .catch((err) => {
        if (!this.#stateRegistry.has(state)) return;
        this.#stateRegistry.delete(state);
        this.#emitError(serverName, coerceError(err), 'callback_wait_failed');
      });
  }

  consumeState(state) {
    const entry = this.#stateRegistry.get(state) || null;
    if (entry) {
      this.#stateRegistry.delete(state);
    }
    return entry;
  }

  /**
   * P3.4 (G21) — true when this server has an in-flight OAuth flow: an
   * unexpired pending-state entry in the registry (browser tab opened,
   * callback not yet consumed). ExternalMcpManager.connect() consults this to
   * avoid re-driving the flow (second browser window + P0-12 verifier sweep
   * breaking the FIRST tab's exchange) on a retry. Guard is connect-path
   * ONLY — startFlow (Settings explicit sign-in) and disconnect stay
   * un-guarded so a user who closed the tab is never locked out
   * (replacement-flow contract).
   *
   * @param {string} serverName
   * @returns {boolean}
   */
  hasActiveFlow(serverName) {
    if (!serverName) return false;
    const now = this.#now();
    for (const entry of this.#stateRegistry.values()) {
      if (entry.serverName === serverName && now <= entry.expiresAt) {
        return true;
      }
    }
    return false;
  }

  /**
   * P5.1 (G7) — record a server's latest health/OAuth state into the
   * process-scoped status overlay so it survives the per-turn manager's
   * lifetime and reaches the Settings snapshot (collectOAuthStatuses).
   *
   * Writers: ExternalMcpManager.#setOAuthStatus (every status transition —
   * connected / authenticating / needs_auth / error / unreachable) and this
   * singleton's own callback paths (success → 'connected', failure →
   * 'error'). A 'connected' write is the clear-signal: collectOAuthStatuses
   * only applies NEGATIVE overlay states, so 'connected' restores the
   * tokens-on-disk base.
   *
   * NEVER pass header/token values in lastError — message text only.
   *
   * @param {string} serverName
   * @param {string} status
   * @param {string|null} [lastError]
   */
  noteStatus(serverName, status, lastError = null) {
    if (!serverName || typeof serverName !== 'string') return;
    if (!status || typeof status !== 'string') return;
    this.#statusOverlay.set(serverName, {
      status,
      lastError: lastError || null,
      updatedAt: this.#now(),
    });
  }

  /**
   * P5.1 (G7) — read one server's overlay entry (or null when never noted).
   * @param {string} serverName
   * @returns {{ status: string, lastError: string|null, updatedAt: number } | null}
   */
  getStatusOverlay(serverName) {
    return this.#statusOverlay.get(serverName) || null;
  }

  /**
   * Complete the OAuth exchange for a previously-registered state.
   *
   * On any failure path (missing transport, finishAuth throw), the on-disk
   * code-verifier becomes stale: the SDK saved it on the way out via
   * `saveCodeVerifier`, but no token exchange will consume it. We sweep it
   * here so the next flow doesn't run with a stale-but-on-disk verifier.
   * Provider's P0-12 sweep (at next flow start) is a backstop; this is the
   * primary cleanup point in the non-blocking (singleton-owned) path.
   *
   * @param {string} state
   * @param {string} code
   * @returns {Promise<boolean>}
   */
  async handleCallback(state, code) {
    const entry = this.consumeState(state);
    if (!entry) return false;

    if (!entry.transport || typeof entry.transport.finishAuth !== 'function') {
      this.#emitError(
        entry.serverName,
        new Error('No pending transport available to finish OAuth'),
        'finish_auth_missing_transport',
      );
      await this.#cleanupVerifierBestEffort(entry);
      return false;
    }

    try {
      await entry.transport.finishAuth(code);
      // P5.1 — clear any negative overlay marker: a completed re-auth must
      // let the next snapshot fall back to the tokens-on-disk 'connected' base.
      this.noteStatus(entry.serverName, 'connected', null);
      this.#emit({
        type: 'mcpOAuthSuccess',
        server: entry.serverName,
      });
      return true;
    } catch (err) {
      this.#emitError(entry.serverName, coerceError(err), 'finish_auth_failed');
      await this.#cleanupVerifierBestEffort(entry);
      return false;
    }
  }

  async #cleanupVerifierBestEffort(entry) {
    if (!entry?.provider?.invalidateCredentials) return;
    try {
      await entry.provider.invalidateCredentials('verifier');
    } catch (err) {
      this.#log(
        `[mcp-oauth-singleton] verifier cleanup after callback failure failed for ${entry.serverName}: ${err?.message ?? err}`,
      );
    }
  }

  /**
   * Start an OAuth flow outside a query turn (Settings / IDLE path).
   *
   * @param {string} serverName
   * @param {object} serverDef
   * @returns {Promise<{ status: 'started'|'already_authorized'|'requires_registered_client', server: string }>}
   */
  async startFlow(serverName, serverDef) {
    if (!serverDef?.url) {
      throw new Error(`OAuthSingleton.startFlow: server "${serverName}" has no url`);
    }

    const provider = await this.registerProvider(serverName, ({ registerState }) =>
      new OrionOAuthProvider({
        serverName,
        serverUrl: serverDef.url,
        vaultRoot: this.#vaultRoot || undefined,
        log: this.#log,
        emit: this.#emit,
        awaitCallbackInRedirect: false,
        onAuthorizationUrl: ({ state }) => registerState(state),
      }),
    );

    const url = new URL(serverDef.url);
    const transport = this.#transportFactory({ url, provider, serverName, serverDef });
    this.trackPendingTransport(serverName, transport);

    const client = this.#clientFactory({ serverName, serverDef });

    // Bound the connect. A hung / non-conformant server never sends the 401 that
    // would trigger redirectToAuthorization, so without a deadline the pending
    // transport leaks (the #sweep TTL only evicts state entries) until the Rust
    // IPC 15s timeout returns an opaque error. On timeout: abort, clear the
    // pending transport (so a retry isn't blocked by OAUTH_FLOW_IN_PROGRESS),
    // and surface a clean error.
    let timer = null;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(
          `OAuth connect to "${serverName}" timed out after ${this.#connectTimeoutMs}ms`,
        );
        err.code = 'oauth_connect_timeout';
        reject(err);
      }, this.#connectTimeoutMs);
    });

    try {
      await Promise.race([client.connect(transport), deadline]);
      // Connect returned WITHOUT a 401 challenge. Two cases:
      //   (a) we already hold valid tokens → genuine no-op re-auth, OR
      //   (b) the server issued NO OAuth challenge at all (e.g. Google's
      //       API-key-gated MCP returns 200 with no WWW-Authenticate) → NO
      //       browser opened and NO tokens were minted.
      // Distinguish by token presence so we NEVER report a false
      // 'already_authorized' (the bug that made Google adds look successful).
      await client.close().catch(() => {});
      this.clearPendingTransport(serverName);
      const tokens = await this.#safeTokens(provider);
      if (tokens && tokens.access_token) {
        this.noteStatus(serverName, 'connected', null);
        return { status: 'already_authorized', server: serverName };
      }
      // No challenge AND no tokens → this endpoint does not speak the anonymous
      // DCR OAuth flow Orion drives; it needs a pre-registered OAuth client.
      // Surface honestly (overlay 'error' is the snapshot's negative bucket;
      // the precise status flows to the UI via the command return).
      this.noteStatus(
        serverName,
        'error',
        'Server returned no OAuth challenge — this connector needs its own registered OAuth client.',
      );
      return { status: 'requires_registered_client', server: serverName };
    } catch (err) {
      await client.close().catch(() => {});
      if (isUnauthorizedError(err)) {
        // 401 → provider.redirectToAuthorization fired → mcpOAuthRedirect emitted
        // → browser opening; KEEP the pending transport for finishAuth(code).
        return { status: 'started', server: serverName };
      }
      // Timeout / hard connect error: clear the pending transport, mark the
      // server unreachable, surface cleanly.
      this.clearPendingTransport(serverName);
      this.noteStatus(serverName, 'unreachable', String(err?.message ?? err));
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Read a provider's persisted tokens without throwing (used by startFlow to
   * distinguish a genuine re-auth no-op from a no-challenge false success).
   * @param {object} provider
   * @returns {Promise<object|null>}
   */
  async #safeTokens(provider) {
    try {
      if (!provider || typeof provider.tokens !== 'function') return null;
      return (await provider.tokens()) || null;
    } catch {
      return null;
    }
  }

  /**
   * RFC 7009 token revocation. Best-effort — caller proceeds with local
   * cleanup regardless of return value. Never throws (errors logged).
   *
   * Discovery → POST /revoke flow:
   *   1. Read tokens.json + client.json from vault.
   *   2. Discover authorization-server metadata (`.well-known/oauth-authorization-server`)
   *      from the MCP server URL. Skip if no `revocation_endpoint`.
   *   3. POST `token=<refresh|access>&token_type_hint=<hint>&client_id=<id>`
   *      to the revocation endpoint. Per RFC 7009 §2.2, 200 OK is success
   *      (even for already-revoked / unknown tokens).
   *
   * @param {string} serverName
   * @param {object} serverDef - .mcp.json entry; must contain `url`.
   * @returns {Promise<{ revoked: boolean, reason?: string }>}
   */
  async revokeTokens(serverName, serverDef) {
    if (!serverName || typeof serverName !== 'string') {
      return { revoked: false, reason: 'no_server_name' };
    }
    if (!serverDef?.url) {
      return { revoked: false, reason: 'no_server_url' };
    }
    if (!this.#fetchFn) {
      return { revoked: false, reason: 'no_fetch_impl' };
    }

    let storage;
    try {
      const { TokenStorage } = await import('./token-storage.mjs');
      storage = new TokenStorage({
        vaultRoot: this.#vaultRoot || undefined,
        serverName,
        log: this.#log,
      });
    } catch (err) {
      this.#log(
        `[mcp-oauth-singleton] revoke: TokenStorage init failed for ${serverName}: ${err?.message ?? err}`,
      );
      return { revoked: false, reason: 'token_storage_init_failed' };
    }

    const tokens = await storage.readTokens().catch(() => undefined);
    if (!tokens || !(tokens.access_token || tokens.refresh_token)) {
      return { revoked: false, reason: 'no_tokens' };
    }
    const client = await storage.readClient().catch(() => undefined);

    let metadata;
    try {
      const discoverFn =
        this.#discoverMetadataFn ||
        (await import('@modelcontextprotocol/sdk/client/auth.js')).discoverAuthorizationServerMetadata;
      metadata = await discoverFn(serverDef.url, { fetchFn: this.#fetchFn });
    } catch (err) {
      this.#log(
        `[mcp-oauth-singleton] revoke: discovery failed for ${serverName}: ${err?.message ?? err}`,
      );
      return { revoked: false, reason: 'discovery_failed' };
    }

    if (!metadata?.revocation_endpoint) {
      return { revoked: false, reason: 'no_revocation_endpoint' };
    }

    // RFC 7009 §2.1: revoking a refresh_token also invalidates derived
    // access_tokens; prefer refresh_token when available.
    const tokenValue = tokens.refresh_token || tokens.access_token;
    const tokenHint = tokens.refresh_token ? 'refresh_token' : 'access_token';
    const body = new URLSearchParams();
    body.set('token', tokenValue);
    body.set('token_type_hint', tokenHint);
    if (client?.client_id) {
      body.set('client_id', client.client_id);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);

    try {
      const resp = await this.#fetchFn(metadata.revocation_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: controller.signal,
      });
      if (resp && resp.status >= 200 && resp.status < 300) {
        this.#log(`[mcp-oauth-singleton] revoke: ${serverName} OK (HTTP ${resp.status})`);
        return { revoked: true };
      }
      const status = resp?.status ?? 'unknown';
      this.#log(`[mcp-oauth-singleton] revoke: ${serverName} HTTP ${status}`);
      return { revoked: false, reason: `http_${status}` };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { revoked: false, reason: 'timeout' };
      }
      this.#log(
        `[mcp-oauth-singleton] revoke: ${serverName} network error: ${err?.message ?? err}`,
      );
      return { revoked: false, reason: 'network_error' };
    } finally {
      clearTimeout(timer);
    }
  }

  async unregisterServer(serverName) {
    const provider = this.#providers.get(serverName);
    if (provider?.invalidateCredentials) {
      await provider.invalidateCredentials('all');
    }
    this.#providers.delete(serverName);
    this.#pendingTransports.delete(serverName);
    this.#clearStatesForServer(serverName);
  }

  async reset({ newVaultRoot } = {}) {
    // Per-provider work is wrapped in try/catch so one failing provider
    // (e.g. setVaultRoot throws because TokenStorage's requireVaultRoot
    // returns null on a sign-out edge case) does not strand the rest of
    // the cleanup. Each provider gets its own attempt; the loop always
    // completes and the maps below are always cleared.
    const providers = [...this.#providers.values()];
    for (const provider of providers) {
      try {
        if (typeof provider.invalidateCredentials === 'function') {
          await provider.invalidateCredentials('all');
        }
      } catch (err) {
        this.#log(
          `[mcp-oauth-singleton] reset: invalidateCredentials failed (continuing): ${err?.message ?? err}`,
        );
      }
      try {
        if (typeof provider.setVaultRoot === 'function') {
          provider.setVaultRoot(newVaultRoot || undefined);
        }
      } catch (err) {
        this.#log(
          `[mcp-oauth-singleton] reset: setVaultRoot failed (continuing): ${err?.message ?? err}`,
        );
      }
    }

    this.#vaultRoot = newVaultRoot || null;
    this.#providers.clear();
    this.#registerPromises.clear();
    this.#pendingTransports.clear();
    // P5.1 — overlay entries describe the OLD vault's servers; clear on
    // vault switch alongside the other in-memory maps.
    this.#statusOverlay.clear();

    for (const state of this.#stateRegistry.keys()) {
      this.#callbackServer?.cancelWaiter(state);
    }
    this.#stateRegistry.clear();
  }

  async shutdown() {
    // Stop sweeper + callback listener — DO NOT touch persistent token storage.
    // shutdown() is invoked from sdk-runner on every normal process exit;
    // calling reset()/invalidateCredentials here would delete tokens.json from
    // disk on each restart, forcing the user to re-authorize every MCP server.
    // Vault switch is a separate concern — handled via reset({newVaultRoot}) from auth.rs.
    if (this.#sweeper) {
      clearInterval(this.#sweeper);
      this.#sweeper = null;
    }
    if (this.#callbackServer) {
      await this.#callbackServer.stop();
      this.#callbackServer = null;
    }
    // In-memory maps must clear (process is exiting; references should not leak).
    // Persistent on-disk token storage is left untouched.
    this.#providers.clear();
    this.#registerPromises.clear();
    this.#pendingTransports.clear();
    this.#statusOverlay.clear();
    for (const state of this.#stateRegistry.keys()) {
      this.#callbackServer?.cancelWaiter(state);
    }
    this.#stateRegistry.clear();
    this.#vaultRoot = null;
  }

  async #ensureCallbackServer() {
    if (!this.#callbackServer) {
      this.#callbackServer = this.#callbackServerFactory();
    }
    await this.#callbackServer.start();
    return this.#callbackServer;
  }

  #clearStatesForServer(serverName) {
    for (const [state, entry] of this.#stateRegistry) {
      if (entry.serverName !== serverName) continue;
      this.#callbackServer?.cancelWaiter(state);
      this.#stateRegistry.delete(state);
    }
  }

  #startSweeper() {
    if (this.#sweeper) return;
    this.#sweeper = setInterval(() => this.#sweep(), SWEEP_INTERVAL_MS);
    if (typeof this.#sweeper.unref === 'function') {
      this.#sweeper.unref();
    }
  }

  #sweep() {
    const now = this.#now();
    for (const [state, entry] of this.#stateRegistry) {
      if (now <= entry.expiresAt) continue;
      this.#callbackServer?.cancelWaiter(state);
      this.#stateRegistry.delete(state);
      this.#log(
        `[mcp-oauth-singleton] Evicted stale state ${state} for ${entry.serverName} (age=${now - entry.createdAt}ms)`,
      );
    }
  }

  #emitError(serverName, err, code) {
    const message = err?.message || String(err);
    this.#log(`[mcp-oauth-singleton] ${serverName}: ${message}`);
    // P5.1 — persist the failure into the status overlay so the Settings
    // snapshot (collectOAuthStatuses) reflects it after the event has passed.
    this.noteStatus(serverName, 'error', message);
    this.#emit({
      type: 'mcpOAuthError',
      server: serverName,
      code,
      message,
    });
  }
}

export function getOAuthSingleton(deps = {}) {
  const key = deps.cacheKey || 'default';
  if (!INSTANCE_CACHE.has(key)) {
    INSTANCE_CACHE.set(key, new OAuthSingleton(deps));
  }
  return INSTANCE_CACHE.get(key);
}
