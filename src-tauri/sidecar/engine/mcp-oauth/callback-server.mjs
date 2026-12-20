/**
 * OAuth Callback HTTP Server — port 19876 PINNED.
 *
 * Catches the redirect-back leg of the OAuth 2.1 / RFC 7591 DCR flow for
 * external (HTTP/SSE) MCP servers. Single shared listener per sidecar process;
 * multiple concurrent OAuth flows multiplex by the `state` query parameter
 * (RFC 6749 §10.12 — also our CSRF guard).
 *
 * ## Port discipline (D8 Option A — 2026-04-28, ISS-20260427-006)
 *
 * Port 19876 is hard-pinned. We do NOT scan to 19877+ on collision. Rationale:
 * RFC 7591 Dynamic Client Registration writes `redirect_uris` into the
 * authorization server at registration time. A scanned-up port would mean
 * subsequent flows on the saved client get rejected with `invalid_redirect_uri`
 * — silent failure. Pinning keeps `clientMetadata.redirect_uris` stable across
 * sidecar restarts. On EADDRINUSE we fail loud with an actionable error naming
 * the typical port holders (Claude Code, Cursor, another Orion instance).
 *
 * ## Ownership contract (P0-9)
 *
 * `OAuthSingleton` (engine/mcp-oauth/oauth-singleton.mjs) owns the ONE
 * `CallbackServer` per sidecar process. It is lazily started by
 * `#ensureCallbackServer()`, kept listening across `reset()` (which only
 * cancels pending waiters), and stopped only by `shutdown()`.
 * `OrionOAuthProvider` instances receive a reference and register their
 * in-flight `state` entries via `waitForCallback()` — but providers never
 * call `server.stop()`. `ExternalMcpManager.closeAll()` is transport-only and
 * does not touch the server. This prevents one provider's or one manager's
 * cleanup from stranding concurrent flows from other servers.
 * See docs/architecture/mcp-oauth-singleton-ownership.md.
 *
 * ## Security
 *
 *   - Binds 127.0.0.1 ONLY (NOT 0.0.0.0). Loopback-only — no LAN exposure.
 *   - Never logs `code` or `state` values (sensitive — code is a one-time
 *     authorization grant; state is the CSRF nonce).
 *   - On state mismatch the request is rejected and any pending entry is
 *     left untouched (caller's timeout will fire if its own state never
 *     arrives).
 *
 * @module engine/mcp-oauth/callback-server
 */

import { createServer } from 'node:http';
import { McpToolError } from '../mcp-bridge.mjs';

const CALLBACK_PORT = 19876;
const CALLBACK_HOST = '127.0.0.1';
const DEFAULT_TIMEOUT_MS = 300_000; // 5 minutes — typical OAuth user-facing pause

const SUCCESS_HTML = [
  '<!DOCTYPE html>',
  '<html lang="en"><head><meta charset="utf-8"><title>Authorization successful</title>',
  '<style>',
  'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;',
  'background:#FAF8F5;color:#1A1A1A;display:flex;align-items:center;',
  'justify-content:center;height:100vh;margin:0;}',
  '.card{text-align:center;padding:40px;}',
  'h1{font-size:24px;font-weight:500;margin:0 0 12px;}',
  'p{font-size:14px;color:#6B6B6B;margin:0;}',
  '</style></head><body>',
  '<div class="card">',
  '<h1>Authorization successful</h1>',
  '<p>You can close this window.</p>',
  '</div>',
  '<script>setTimeout(function(){window.close();},800);</script>',
  '</body></html>',
].join('');

function errorHtml(message) {
  // message is a static string we control (never user-supplied + never the
  // raw `error_description` value), so no XSS risk. We still HTML-escape
  // to be safe.
  const safe = String(message).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
  return [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8"><title>Authorization failed</title>',
    '<style>',
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;',
    'background:#FAF8F5;color:#1A1A1A;display:flex;align-items:center;',
    'justify-content:center;height:100vh;margin:0;}',
    '.card{text-align:center;padding:40px;max-width:480px;}',
    'h1{font-size:24px;font-weight:500;margin:0 0 12px;color:#B23A48;}',
    'p{font-size:14px;color:#6B6B6B;margin:0;}',
    '</style></head><body>',
    '<div class="card">',
    '<h1>Authorization failed</h1>',
    `<p>${safe}</p>`,
    '<p style="margin-top:12px;">You can close this window and retry from Orion.</p>',
    '</div>',
    '</body></html>',
  ].join('');
}

/**
 * Single shared HTTP listener that catches OAuth `redirect_uri` callbacks for
 * any number of concurrent flows multiplexed by the `state` query parameter.
 *
 * Lifecycle: `start()` -> (many `waitForCallback()` registrations) -> `stop()`.
 *
 * `start()` is idempotent; calling it twice resolves to 19876 without
 * re-binding. `stop()` rejects every pending waiter with a server-stopped
 * error and releases the port.
 */
export class CallbackServer {
  /**
   * @param {object} [opts]
   * @param {(level: 'info'|'warn'|'error', msg: string, meta?: object) => void} [opts.log]
   *   Optional logger. Default is a no-op. NEVER passes `code` or `state`
   *   values to the logger.
   */
  constructor({ log } = {}) {
    /** @type {(level: string, msg: string, meta?: object) => void} */
    this._log = typeof log === 'function' ? log : () => {};
    /** @type {import('node:http').Server | null} */
    this._server = null;
    /**
     * Multiplex registry. Key = `state` parameter. Value = pending waiter
     * record. We keep the timer ID so `stop()` and `_resolveEntry()` can
     * both clear it cleanly (no leaked timers).
     *
     * @type {Map<string, {
     *   resolve: (v: { code: string, state: string }) => void,
     *   reject: (e: Error) => void,
     *   timer: NodeJS.Timeout,
     * }>}
     */
    this._pending = new Map();
    /** @type {Promise<number> | null} */
    this._startPromise = null;
  }

  /**
   * Whether the server is currently listening. Useful for tests and for the
   * manager's lazy-start guard.
   */
  get isListening() {
    return !!(this._server && this._server.listening);
  }

  /**
   * Bind the HTTP listener on `127.0.0.1:19876`. Idempotent — if already
   * started, resolves with 19876 without rebinding.
   *
   * On EADDRINUSE throws `McpToolError` with `code: 'OAUTH_CALLBACK_PORT_HELD'`
   * and a message naming Claude Code / Cursor / 19876 so the UI can render
   * an actionable banner.
   *
   * @returns {Promise<number>} Resolves to 19876 on success.
   * @throws {McpToolError} On EADDRINUSE or unrecoverable bind failure.
   */
  async start() {
    if (this._server && this._server.listening) {
      return CALLBACK_PORT;
    }
    if (this._startPromise) {
      return this._startPromise;
    }

    this._startPromise = new Promise((resolve, reject) => {
      const server = createServer((req, res) => this._handleRequest(req, res));

      const onError = (err) => {
        // Listener-level error during the bind handshake. Detach so a later
        // request-level error doesn't double-reject.
        server.removeListener('listening', onListening);
        this._server = null;
        this._startPromise = null;

        if (err && err.code === 'EADDRINUSE') {
          reject(
            new McpToolError(
              'OAuth callback port 19876 is in use. Another tool ' +
                '(Claude Code, Cursor, or another Orion instance) is holding it. ' +
                'Close that tool and retry, or restart Orion.',
              {
                code: 'OAUTH_CALLBACK_PORT_HELD',
                source: 'mcp-oauth',
                retryable: true,
                cause: err,
              },
            ),
          );
          return;
        }

        reject(
          new McpToolError(
            `OAuth callback server failed to start: ${err && err.message ? err.message : String(err)}`,
            {
              code: 'OAUTH_CALLBACK_START_FAILED',
              source: 'mcp-oauth',
              retryable: false,
              cause: err,
            },
          ),
        );
      };

      const onListening = () => {
        server.removeListener('error', onError);
        // Replace the bind-time handler with a longer-lived one that just
        // logs unexpected runtime errors without crashing the sidecar.
        server.on('error', (runtimeErr) => {
          this._log('error', 'callback-server runtime error', {
            errCode: runtimeErr && runtimeErr.code,
          });
        });
        this._server = server;
        this._startPromise = null;
        this._log('info', 'callback-server listening', { port: CALLBACK_PORT });
        resolve(CALLBACK_PORT);
      };

      server.once('error', onError);
      server.once('listening', onListening);

      // Bind 127.0.0.1 ONLY — never 0.0.0.0. Loopback-only by design.
      server.listen(CALLBACK_PORT, CALLBACK_HOST);
    });

    return this._startPromise;
  }

  /**
   * Register a pending waiter for a given OAuth `state` value. Resolves with
   * `{ code, state }` when a matching `GET /callback?code=...&state=<state>`
   * arrives. Rejects on:
   *   - timeout (after `timeoutMs`)
   *   - authorization-server error response (`?error=...`)
   *   - duplicate state registration (caller bug; surfaced loudly)
   *   - server stop()
   *
   * The waiter's Map entry and its timer are cleared on every terminal path.
   *
   * @param {string} state Opaque CSRF nonce supplied to the auth server.
   * @param {number} [timeoutMs=300000] Wait timeout in ms (default 5min).
   * @returns {Promise<{ code: string, state: string }>}
   */
  waitForCallback(state, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (typeof state !== 'string' || state.length === 0) {
      return Promise.reject(
        new McpToolError('OAuth callback state must be a non-empty string', {
          code: 'OAUTH_CALLBACK_INVALID_STATE',
          source: 'mcp-oauth',
        }),
      );
    }

    if (this._pending.has(state)) {
      return Promise.reject(
        new McpToolError(
          'Duplicate OAuth state registration — caller must use a unique state per flow',
          {
            code: 'OAUTH_CALLBACK_DUPLICATE_STATE',
            source: 'mcp-oauth',
          },
        ),
      );
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pending.has(state)) {
          this._pending.delete(state);
          reject(
            new McpToolError(
              `OAuth callback timed out after ${timeoutMs}ms`,
              {
                code: 'OAUTH_CALLBACK_TIMEOUT',
                source: 'mcp-oauth',
                retryable: true,
              },
            ),
          );
        }
      }, timeoutMs);

      // Allow the sidecar process to exit cleanly even if a waiter is
      // outstanding (rare, but better than blocking shutdown forever).
      if (typeof timer.unref === 'function') {
        timer.unref();
      }

      this._pending.set(state, { resolve, reject, timer });
    });
  }

  /**
   * Remove a pending waiter without resolving/rejecting it. Used by the
   * provider when its outer flow aborts (e.g. user navigates away mid-flow)
   * so the timer is cleared promptly.
   *
   * @param {string} state
   * @returns {boolean} `true` if an entry was removed, `false` otherwise.
   */
  cancelWaiter(state) {
    const entry = this._pending.get(state);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this._pending.delete(state);
    return true;
  }

  /**
   * Stop the listener and reject every pending waiter. Idempotent.
   *
   * @returns {Promise<void>}
   */
  async stop() {
    // Drain pending waiters first so the manager doesn't leak promises if
    // the server.close() callback never fires for some reason.
    for (const [state, entry] of this._pending) {
      clearTimeout(entry.timer);
      entry.reject(
        new McpToolError(
          'OAuth callback server stopped before callback arrived',
          {
            code: 'OAUTH_CALLBACK_SERVER_STOPPED',
            source: 'mcp-oauth',
            retryable: true,
          },
        ),
      );
      this._pending.delete(state);
    }

    const server = this._server;
    this._server = null;
    this._startPromise = null;

    if (!server) return;

    await new Promise((resolve) => {
      server.close(() => resolve());
      // server.close() waits for in-flight connections to drain. The OAuth
      // callback handler always calls res.end() synchronously after writing
      // the response body, so this normally resolves within a tick. We don't
      // force-destroy because that would interrupt the success-page response.
    });
  }

  // ───── private ─────────────────────────────────────────────────────────

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  _handleRequest(req, res) {
    // Reject anything that isn't GET /callback?... — keeps the surface area
    // tiny and matches the OAuth 2.1 redirect contract (always a GET).
    if (!req.url || req.method !== 'GET') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(errorHtml('Method not allowed.'));
      return;
    }

    let url;
    try {
      url = new URL(req.url, `http://${CALLBACK_HOST}:${CALLBACK_PORT}`);
    } catch {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(errorHtml('Malformed callback URL.'));
      return;
    }

    if (url.pathname !== '/callback') {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(errorHtml('Unknown path. Expected /callback.'));
      return;
    }

    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const errParam = url.searchParams.get('error');
    const errDesc = url.searchParams.get('error_description');

    if (!state) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(errorHtml('Missing state parameter.'));
      return;
    }

    const entry = this._pending.get(state);

    // Authorization server error response (RFC 6749 §4.1.2.1).
    if (errParam) {
      if (entry) {
        clearTimeout(entry.timer);
        this._pending.delete(state);
        entry.reject(
          new McpToolError(
            `OAuth authorization failed: ${errParam}${errDesc ? ` — ${errDesc}` : ''}`,
            {
              code: 'OAUTH_AUTHORIZATION_DENIED',
              source: 'mcp-oauth',
              retryable: false,
            },
          ),
        );
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(errorHtml('The authorization server returned an error.'));
      return;
    }

    if (!code) {
      if (entry) {
        clearTimeout(entry.timer);
        this._pending.delete(state);
        entry.reject(
          new McpToolError('OAuth callback missing authorization code', {
            code: 'OAUTH_CALLBACK_MISSING_CODE',
            source: 'mcp-oauth',
            retryable: false,
          }),
        );
      }
      res.statusCode = 400;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(errorHtml('Missing authorization code.'));
      return;
    }

    if (!entry) {
      // Mismatched / stale state — the request is not for any in-flight flow.
      // RFC 6749 §10.12 names this a CSRF signal; we refuse and let any
      // legitimate waiter time out on its own. We do NOT log the state
      // value (sensitive).
      res.statusCode = 400;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(errorHtml('State mismatch — this callback does not match any active authorization flow.'));
      return;
    }

    // Happy path. Resolve the waiter, write the success page, and clean up.
    clearTimeout(entry.timer);
    this._pending.delete(state);
    entry.resolve({ code, state });

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(SUCCESS_HTML);
  }
}

/**
 * The pinned port. Exported so callers can pass it to clientMetadata
 * `redirect_uris` without hard-coding a literal in two places.
 */
export const OAUTH_CALLBACK_PORT = CALLBACK_PORT;

/**
 * The pinned redirect URI. Single source of truth for DCR registration.
 */
export const OAUTH_CALLBACK_REDIRECT_URI = `http://localhost:${CALLBACK_PORT}/callback`;
