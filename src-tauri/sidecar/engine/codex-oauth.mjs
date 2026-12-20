/**
 * Codex ("Sign in with ChatGPT") interactive OAuth — sidecar engine core (VAL-002).
 *
 * Mirrors the MCP-OAuth architecture: the SIDECAR does the OAuth heavy lifting and
 * EMITS a browser-open event; Rust (`registry/routing.rs`) is the one that calls
 * `app.shell().open(url)`. (This is NOT the OpenRouter model, which runs full PKCE
 * in Rust.)
 *
 * pi-coding-agent's file-backed `AuthStorage.login('openai-codex', callbacks)` does
 * EVERYTHING internally: it resolves the BUILT-IN `openai-codex` OAuth provider,
 * runs `loginOpenAICodex` (PKCE + its OWN local callback server on
 * http://localhost:1455/auth/callback, client_id app_EMoamEEZ73f0CkXaXp7hrann),
 * AND persists `{ type:'oauth', access, refresh, expires }` to the token file via
 * `set()` -> `persistProviderChange` -> `withLock`. So ONE call does login + persist.
 * We do NOT call `loginOpenAICodex`, `registerOAuthProvider`, or `set()` ourselves.
 *
 * This module is ONLY ever loaded via a dynamic `await import()` from
 * sdk-runner.mjs (so the pi-coding-agent barrel stays out of sdk-runner's static
 * module graph), therefore a top-level static import of AuthStorage here is fine.
 *
 * SECURITY: the access/refresh tokens are NEVER logged — only non-secret status.
 *
 * @module engine/codex-oauth
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { AuthStorage } from '@earendil-works/pi-coding-agent';
import { getCodexAuthPath, resetModelRegistry } from './pi-model-registry.mjs';
import { decodeJwtClaims, getCodexCliAuthPath } from './codex-cli-import.mjs';

/** The OpenAI custom-claim namespace nested inside the access-token JWT payload. */
const OPENAI_AUTH_NAMESPACE = 'https://api.openai.com/auth';

/** The BUILT-IN pi OAuth provider id for ChatGPT-subscription (Codex) login. */
const CODEX_PROVIDER_ID = 'openai-codex';

/** The Pi OpenAI Codex OAuth login method Orion supports in this UI. */
const CODEX_BROWSER_LOGIN_METHOD = 'browser';

/** Login timeout — a never-completed sign-in must not hang forever. */
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/**
 * In-flight login state. Only ONE Codex login may run at a time across this
 * process; a second `startCodexLogin` while one is pending is rejected (no-op),
 * and `cancelCodexLogin` aborts the pending one.
 *
 * @type {{ controller: AbortController, timer: ReturnType<typeof setTimeout> } | null}
 */
let _inFlight = null;

/**
 * Start the interactive Codex ("Sign in with ChatGPT") OAuth login.
 *
 * Emits (camelCase IPC contract — the Rust worker matches these):
 *   - codexOAuthLaunchBrowser { url }   -> Rust app.shell().open(url)
 *   - codexOAuthProgress      { message } (optional, only if pi calls onProgress)
 *   - codexOAuthComplete      { success: true }
 *   - codexOAuthError         { message }
 *
 * @param {{ emit: (event: object) => void, log?: (msg: string) => void, signal?: AbortSignal }} deps
 * @returns {Promise<void>}
 */
export async function startCodexLogin({ emit, log = () => {} } = {}) {
  if (typeof emit !== 'function') {
    // Without an emit channel there is no way to drive the UI — refuse loudly.
    log('codex login: refused — no emit channel');
    return;
  }

  // In-flight guard: reject a second concurrent login.
  if (_inFlight) {
    log('codex login: already in progress — second request rejected');
    emit({ type: 'codexOAuthError', message: 'A Codex sign-in is already in progress.' });
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    log('codex login: timed out');
    try {
      controller.abort();
    } catch {
      /* tolerate */
    }
  }, LOGIN_TIMEOUT_MS);
  // Don't let the timeout keep the event loop alive on its own.
  if (typeof timer?.unref === 'function') timer.unref();

  _inFlight = { controller, timer };

  try {
    const authPath = getCodexAuthPath();

    // Ensure the parent dir exists with restrictive perms (0700) BEFORE the
    // file-backed store tries to write. Cross-platform via node:path/node:fs.
    mkdirSync(dirname(authPath), { recursive: true, mode: 0o700 });

    // File-backed store so the rotated refresh token survives sidecar restarts.
    const authStorage = AuthStorage.create(authPath);

    /** @type {import('@earendil-works/pi-ai/compat').OAuthLoginCallbacks} */
    const callbacks = {
      // The provider hands back the authorize URL — this is where Orion opens
      // the browser (Rust does the actual shell().open()).
      onAuth: (info) => {
        const url = info?.url;
        if (url) {
          log('codex login: browser launch requested');
          emit({ type: 'codexOAuthLaunchBrowser', url });
        }
      },
      // Pi 0.80+ asks the host to select a login method before launching OAuth.
      // Orion's current card has one action, so choose the browser flow that
      // matches the existing "Sign in with ChatGPT" UX.
      onSelect: async (prompt) => {
        const hasBrowserLogin = Array.isArray(prompt?.options)
          && prompt.options.some((option) => option?.id === CODEX_BROWSER_LOGIN_METHOD);
        if (!hasBrowserLogin) {
          throw new Error('Codex browser login method is unavailable.');
        }
        return CODEX_BROWSER_LOGIN_METHOD;
      },
      // Device-code login requires a renderer surface to show the user code; the
      // current Settings card does not provide one, so fail closed if Pi ever
      // reaches this callback unexpectedly.
      onDeviceCode: () => {
        throw new Error('Device-code Codex sign-in is not supported in Orion yet.');
      },
      // onPrompt is REQUIRED by the OAuthLoginCallbacks type. The browser flow uses
      // a local callback server and should not prompt; if it ever does, we have no
      // interactive channel here, so fail closed rather than hang.
      onPrompt: async () => {
        throw new Error('Interactive prompt is not supported for Codex sign-in.');
      },
      // Optional progress relay.
      onProgress: (message) => {
        if (typeof message === 'string' && message.length > 0) {
          emit({ type: 'codexOAuthProgress', message });
        }
      },
      signal: controller.signal,
    };

    // ONE call: runs PKCE + local callback server + persists the token file.
    await authStorage.login(CODEX_PROVIDER_ID, callbacks);

    // Drop the cached Pi model registry so the next (re)build picks up the new
    // token file and surfaces the openai-codex models with no sidecar restart.
    try {
      resetModelRegistry();
    } catch (resetErr) {
      log(`codex login: registry reset warning: ${resetErr?.message ?? resetErr}`);
    }

    log('codex login: complete');
    emit({ type: 'codexOAuthComplete', success: true });
  } catch (err) {
    // NEVER log the error verbatim if it could carry secrets — pi errors are
    // status messages, but stay conservative and emit a clean message.
    const message =
      controller.signal.aborted
        ? 'Codex sign-in was cancelled or timed out.'
        : String(err?.message ?? err);
    log(`codex login: failed (${controller.signal.aborted ? 'aborted' : 'error'})`);
    emit({ type: 'codexOAuthError', message });
  } finally {
    clearTimeout(timer);
    _inFlight = null;
  }
}

/**
 * Abort an in-flight Codex login (cancel from the UI). No-op if none pending.
 *
 * @param {{ log?: (msg: string) => void }} [deps]
 * @returns {boolean} true if a pending login was aborted
 */
export function cancelCodexLogin({ log = () => {} } = {}) {
  if (!_inFlight) {
    log('codex login: cancel requested but none in progress');
    return false;
  }
  log('codex login: cancelled by user');
  try {
    _inFlight.controller.abort();
  } catch {
    /* tolerate */
  }
  return true;
}

/**
 * Read the Codex connection status from the token file on disk.
 * Used by the Rust `codex_oauth_status` command.
 *
 * Also reports the entitlement plan + token source so the UI can render
 * "Connected · Plus · via Codex CLI" — the visibility that makes the
 * prolite-vs-plus distinction obvious:
 *   - `planType`: decoded from the stored access token's
 *     `chatgpt_plan_type` claim (lowercased). Omitted when undecodable.
 *   - `source`: `'codex-cli'` when the OFFICIAL codex CLI auth.json exists,
 *     else `'in-app'`. Omitted when not connected.
 *
 * SECURITY: the access token is only ever passed to the pure local JWT decoder
 * — neither the token nor its raw claims are returned or logged.
 *
 * @returns {{ connected: boolean, expires?: number, planType?: string, source?: 'codex-cli' | 'in-app' }}
 */
export function getCodexConnectionStatus() {
  const authPath = getCodexAuthPath();
  if (!existsSync(authPath)) return { connected: false };
  try {
    const cred = AuthStorage.create(authPath).get(CODEX_PROVIDER_ID);
    if (cred?.type !== 'oauth') return { connected: false };

    /** @type {{ connected: true, expires?: number, planType?: string, source: 'codex-cli' | 'in-app' }} */
    const status = { connected: true, source: 'in-app' };

    const expires = typeof cred.expires === 'number' ? cred.expires : undefined;
    if (expires != null) status.expires = expires;

    // Source: the OFFICIAL codex CLI file overrides the self-minted in-app token.
    try {
      if (existsSync(getCodexCliAuthPath())) status.source = 'codex-cli';
    } catch {
      /* fail safe — keep 'in-app' */
    }

    // Plan type: decode the stored access token (pure, never throws).
    const claims = typeof cred.access === 'string' ? decodeJwtClaims(cred.access) : null;
    const authClaims =
      claims && typeof claims[OPENAI_AUTH_NAMESPACE] === 'object' && claims[OPENAI_AUTH_NAMESPACE] !== null
        ? claims[OPENAI_AUTH_NAMESPACE]
        : null;
    const rawPlan = authClaims?.chatgpt_plan_type;
    if (typeof rawPlan === 'string' && rawPlan.length > 0) {
      status.planType = rawPlan.toLowerCase();
    }

    return status;
  } catch {
    return { connected: false };
  }
}

/**
 * Disconnect Codex by deleting only the `openai-codex` credential from the
 * shared Pi OAuth token file. Used by `codex_oauth_disconnect`.
 * Also resets the cached Pi model registry so the openai-codex models disappear
 * without disturbing other signed-in Pi OAuth providers such as Anthropic.
 *
 * @param {{ log?: (msg: string) => void }} [deps]
 * @returns {{ removed: boolean }}
 */
export function disconnectCodex({ log = () => {} } = {}) {
  const authPath = getCodexAuthPath();
  let removed = false;
  try {
    if (existsSync(authPath)) {
      const store = AuthStorage.create(authPath);
      removed = store.get(CODEX_PROVIDER_ID)?.type === 'oauth';
      store.remove(CODEX_PROVIDER_ID);
      if (store.list().length === 0) {
        rmSync(authPath, { force: true });
      }
    }
  } catch (err) {
    log(`codex disconnect: failed to remove credential: ${err?.message ?? err}`);
  }
  try {
    resetModelRegistry();
  } catch {
    /* tolerate */
  }
  log(`codex disconnect: credential ${removed ? 'removed' : 'absent'}`);
  return { removed };
}
