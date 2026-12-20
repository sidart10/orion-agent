/**
 * Anthropic ("Claude Pro/Max") interactive OAuth - sidecar engine core.
 *
 * Uses pi-coding-agent's built-in `AuthStorage.login('anthropic', ...)` provider
 * rather than hand-rolling OAuth. Pi handles PKCE, the localhost callback server
 * at http://localhost:53692/callback, token exchange/refresh metadata, and
 * persists `{ type:'oauth', access, refresh, expires }` into Orion's shared Pi
 * OAuth auth file.
 *
 * SECURITY: access/refresh tokens are never logged or returned to the renderer.
 *
 * @module engine/anthropic-oauth
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { AuthStorage } from '@earendil-works/pi-coding-agent';
import { getPiOAuthAuthPath, resetModelRegistry } from './pi-model-registry.mjs';
// Spec 7 (D1/M11): typed OAuth-path failure (PI_OAUTH_FAILURE).
import { PiOAuthError, scrubCredentialShapes } from './pi-errors.mjs';

/** The built-in Pi OAuth provider id for Claude Pro/Max login. */
const ANTHROPIC_PROVIDER_ID = 'anthropic';

/** Login timeout: a never-completed sign-in must not hang forever. */
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/** @type {{ controller: AbortController, timer: ReturnType<typeof setTimeout>, reject: (err: Error) => void } | null} */
let _inFlight = null;

/**
 * Start interactive Anthropic OAuth login.
 *
 * Emits:
 *   - anthropicOAuthLaunchBrowser { url } -> Rust opens browser
 *   - anthropicOAuthProgress { message }
 *   - anthropicOAuthComplete { success: true }
 *   - anthropicOAuthError { message }
 *
 * @param {{ emit: (event: object) => void, log?: (msg: string) => void }} deps
 * @returns {Promise<void>}
 */
export async function startAnthropicLogin({ emit, log = () => {} } = {}) {
  if (typeof emit !== 'function') {
    log('anthropic login: refused - no emit channel');
    return;
  }

  if (_inFlight) {
    log('anthropic login: already in progress - second request rejected');
    emit({ type: 'anthropicOAuthError', message: 'An Anthropic sign-in is already in progress.' });
    return;
  }

  const controller = new AbortController();
  let rejectLogin = () => {};
  const abortPromise = new Promise((_, reject) => {
    rejectLogin = (err) => reject(err);
  });
  const timer = setTimeout(() => {
    log('anthropic login: timed out');
    try {
      controller.abort();
    } catch {
      /* tolerate */
    }
    rejectLogin(new Error('Anthropic sign-in was cancelled or timed out.'));
  }, LOGIN_TIMEOUT_MS);
  if (typeof timer?.unref === 'function') timer.unref();

  _inFlight = { controller, timer, reject: rejectLogin };

  try {
    const authPath = getPiOAuthAuthPath();
    mkdirSync(dirname(authPath), { recursive: true, mode: 0o700 });

    const authStorage = AuthStorage.create(authPath);

    /** @type {import('@earendil-works/pi-ai/compat').OAuthLoginCallbacks} */
    const callbacks = {
      onAuth: (info) => {
        const url = info?.url;
        if (url) {
          log('anthropic login: browser launch requested');
          emit({ type: 'anthropicOAuthLaunchBrowser', url });
        }
      },
      onPrompt: async () => {
        throw new PiOAuthError('Interactive prompt is not supported for Anthropic sign-in.');
      },
      onProgress: (message) => {
        if (typeof message === 'string' && message.length > 0) {
          emit({ type: 'anthropicOAuthProgress', message });
        }
      },
      signal: controller.signal,
    };

    const loginPromise = authStorage.login(ANTHROPIC_PROVIDER_ID, callbacks).catch((err) => {
      if (controller.signal.aborted) return undefined;
      throw err;
    });

    await Promise.race([loginPromise, abortPromise]);

    try {
      resetModelRegistry();
    } catch (resetErr) {
      log(`anthropic login: registry reset warning: ${resetErr?.message ?? resetErr}`);
    }

    log('anthropic login: complete');
    emit({ type: 'anthropicOAuthComplete', success: true });
  } catch (err) {
    // Task 9: the failure can originate in Pi's authStorage.login (token
    // exchange / refresh) — the highest-risk credential path. Scrub before emit.
    const message =
      controller.signal.aborted
        ? 'Anthropic sign-in was cancelled or timed out.'
        : scrubCredentialShapes(String(err?.message ?? err));
    log(`anthropic login: failed (${controller.signal.aborted ? 'aborted' : 'error'})`);
    emit({ type: 'anthropicOAuthError', message });
  } finally {
    clearTimeout(timer);
    _inFlight = null;
  }
}

/**
 * Abort an in-flight Anthropic login.
 *
 * @param {{ log?: (msg: string) => void }} [deps]
 * @returns {boolean} true if a pending login was aborted
 */
export function cancelAnthropicLogin({ log = () => {} } = {}) {
  if (!_inFlight) {
    log('anthropic login: cancel requested but none in progress');
    return false;
  }
  log('anthropic login: cancelled by user');
  try {
    _inFlight.controller.abort();
  } catch {
    /* tolerate */
  }
  _inFlight.reject(new Error('Anthropic sign-in was cancelled or timed out.'));
  return true;
}

/**
 * Read Anthropic connection status from the shared Pi OAuth auth file.
 *
 * @returns {{ connected: boolean, expires?: number }}
 */
export function getAnthropicConnectionStatus() {
  const authPath = getPiOAuthAuthPath();
  if (!existsSync(authPath)) return { connected: false };
  try {
    const cred = AuthStorage.create(authPath).get(ANTHROPIC_PROVIDER_ID);
    if (cred?.type !== 'oauth') return { connected: false };

    /** @type {{ connected: true, expires?: number }} */
    const status = { connected: true };
    const expires = typeof cred.expires === 'number' ? cred.expires : undefined;
    if (expires != null) status.expires = expires;
    return status;
  } catch {
    return { connected: false };
  }
}

/**
 * Disconnect Anthropic by removing only the `anthropic` credential from the
 * shared Pi OAuth auth file.
 *
 * @param {{ log?: (msg: string) => void }} [deps]
 * @returns {{ removed: boolean }}
 */
export function disconnectAnthropic({ log = () => {} } = {}) {
  const authPath = getPiOAuthAuthPath();
  let removed = false;
  try {
    if (existsSync(authPath)) {
      const store = AuthStorage.create(authPath);
      removed = store.get(ANTHROPIC_PROVIDER_ID)?.type === 'oauth';
      store.remove(ANTHROPIC_PROVIDER_ID);
      if (store.list().length === 0) {
        rmSync(authPath, { force: true });
      }
    }
  } catch (err) {
    log(`anthropic disconnect: failed to remove credential: ${err?.message ?? err}`);
  }
  try {
    resetModelRegistry();
  } catch {
    /* tolerate */
  }
  log(`anthropic disconnect: credential ${removed ? 'removed' : 'absent'}`);
  return { removed };
}
