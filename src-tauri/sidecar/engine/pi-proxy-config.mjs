/**
 * pi-proxy-config.mjs — Phase 2 Worker Pi proxy: client-side wiring signal.
 * (PLAN-billing-enforcement-hardening-2026-07-01 §7 2.2/2.3)
 *
 * `ORION_PI_PROXY_PROVIDERS` is a comma-separated list of pooled Pi provider
 * slugs whose traffic routes through the Worker's `/pi/:provider/*` proxy.
 * It originates from the Worker `/config` endpoint (KV `pi_proxy_v1`, with
 * optional per-uid canary) and is forwarded by Rust `configure_sidecar_env()`
 * — so a KV flip takes effect on the next app launch.
 *
 * For a PROXIED provider the Pi model registry:
 *   - overrides the provider baseUrl to `${ORION_PROXY_URL}/pi/<provider><basePath>`
 *   - sends the DEVICE identity as the api key (the Worker swaps in the real
 *     pooled key server-side)
 * and the client-side `reportPiUsage` is DISABLED for it (Inv 1 — the Worker
 * meters server-side with the `pi-proxy-` request-id prefix), and the Phase-1
 * `/pi/gate` pre-flight is skipped (the proxy gates unskippably server-side —
 * this IS the per-provider "delete the Phase 1 gate" from plan §6).
 *
 * BYOK always wins (E3): a provider in `ORION_PI_BYOK` is never proxied —
 * the user's own key stays direct-to-provider and is never gated or billed.
 *
 * All helpers re-read `process.env` per call: the VAL-013 credential hot-swap
 * mutates env at runtime and rebuilds the registry (E4).
 */

import { isPiProviderByok } from '../usage-reporter.mjs';

/**
 * Upstream base-URL PATH per pooled provider, mirroring each provider's
 * default baseUrl in the pi-ai models catalog (verified 2026-07-02) and the
 * Worker-side `PI_PROXY_PROVIDERS[provider].basePath`
 * (orion-worker/src/piProxy.ts) — the two MUST stay in sync.
 *
 * google embeds `/v1beta` here because `@google/genai` blanks apiVersion when
 * baseUrl is set (plan E13); minimax's `/anthropic` targets its
 * anthropic-messages-compatible endpoint.
 */
export const PROVIDER_PROXY_BASE_PATHS = {
  openai: '/v1',
  groq: '/openai/v1',
  xai: '/v1',
  openrouter: '/api/v1',
  mistral: '',
  cerebras: '/v1',
  deepseek: '',
  minimax: '/anthropic',
  google: '/v1beta',
  zai: '/api/coding/paas/v4',
};

/**
 * Parse `ORION_PI_PROXY_PROVIDERS` into a Set of lowercased slugs.
 * Unset/empty => empty Set (no provider proxied).
 *
 * @param {string|undefined|null} [raw=process.env.ORION_PI_PROXY_PROVIDERS]
 * @returns {Set<string>}
 */
export function parseProxiedPiProviders(raw = process.env.ORION_PI_PROXY_PROVIDERS) {
  if (typeof raw !== 'string' || raw.trim() === '') return new Set();
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0),
  );
}

/**
 * The proxy URL + device identity the proxied registration needs.
 * Returns null when either is missing (dev without a device identity — the
 * provider then stays on its direct baseUrl with the local env key).
 *
 * @param {NodeJS.ProcessEnv} [env=process.env] - Injectable env (test seam,
 *   mirrors isPiProviderContained; also used by the orion-anthropic Credits
 *   identity-agreement check with an explicit env object).
 * @returns {{ proxyUrl: string, deviceId: string } | null}
 */
export function getPiProxyIdentity(env = process.env) {
  const proxyUrl = env.ORION_PROXY_URL;
  const deviceId = env.ORION_DEVICE_ID || env.DEVICE_ID;
  if (!proxyUrl || !deviceId) return null;
  return { proxyUrl: proxyUrl.replace(/\/+$/, ''), deviceId };
}

/**
 * Is this provider currently routed through the Worker /pi proxy?
 * True only when ALL hold:
 *   1. the provider is one of the ten poolable slugs,
 *   2. it appears in ORION_PI_PROXY_PROVIDERS,
 *   3. it is NOT in BYOK mode (E3 — BYOK always wins),
 *   4. a proxy URL + device identity are available.
 *
 * @param {string|undefined|null} provider
 * @returns {boolean}
 */
export function isPiProviderProxied(provider) {
  if (typeof provider !== 'string' || !provider) return false;
  const p = provider.trim().toLowerCase();
  if (!(p in PROVIDER_PROXY_BASE_PATHS)) return false;
  if (!parseProxiedPiProviders().has(p)) return false;
  if (isPiProviderByok(p)) return false;
  return getPiProxyIdentity() !== null;
}

/**
 * Build the proxied baseUrl for a provider:
 *   `${ORION_PROXY_URL}/pi/<provider><basePath>`
 * e.g. google → https://orion-api…/pi/google/v1beta
 *      groq   → https://orion-api…/pi/groq/openai/v1
 *
 * @param {string} provider
 * @returns {string|null} null when identity/provider unavailable
 */
export function buildProxiedPiBaseUrl(provider) {
  const identity = getPiProxyIdentity();
  if (!identity) return null;
  const p = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  const basePath = PROVIDER_PROXY_BASE_PATHS[p];
  if (basePath === undefined) return null;
  return `${identity.proxyUrl}/pi/${p}${basePath}`;
}
