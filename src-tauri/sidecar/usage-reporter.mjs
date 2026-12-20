/**
 * Usage Reporter
 * POSTs token usage data to the Worker /usage/report endpoint
 * after each completed query or media generation.
 *
 * Fire-and-forget: never blocks query responses.
 * Retry once on failure, then drop.
 */

const log = (...args) => console.error('[usage-reporter]', ...args);

let workerBaseUrl = null;
let deviceId = null;

// ---------------------------------------------------------------------------
// BYOK (Bring Your Own Key) helpers — VAL-014
//
// `ORION_PI_BYOK` is a comma-separated list of Pi provider slugs currently in
// BYOK mode, e.g. "openrouter,google". Unset or empty = NO Pi provider is BYOK.
// This is per-provider, NOT a global boolean. The Rust side sets it (and the
// matching `GEMINI_API_KEY` for the `google` provider) when it spawns a host;
// a credential change cold-restarts the hosts. Callers still re-parse
// `process.env` per call rather than caching at module load.
// ---------------------------------------------------------------------------

/**
 * Parse the `ORION_PI_BYOK` env var into a Set of lowercased provider slugs.
 * Tolerates surrounding whitespace and empty entries. Unset/empty => empty Set.
 *
 * @param {string|undefined|null} [raw=process.env.ORION_PI_BYOK]
 * @returns {Set<string>}
 */
export function parsePiByokProviders(raw = process.env.ORION_PI_BYOK) {
  if (typeof raw !== 'string' || raw.trim() === '') return new Set();
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0),
  );
}

/**
 * Is the given Pi provider slug currently in BYOK mode?
 *
 * @param {string|undefined|null} provider
 * @returns {boolean}
 */
export function isPiProviderByok(provider) {
  if (typeof provider !== 'string' || !provider) return false;
  return parsePiByokProviders().has(provider.trim().toLowerCase());
}

/**
 * Is Gemini (the `google` Pi provider) currently configured for BYOK?
 *
 * The BYOK signal requires BOTH:
 *   1. `ORION_PI_BYOK` contains `google`, AND
 *   2. `process.env.GEMINI_API_KEY` is a non-empty string.
 *
 * Defensive: if the list claims google-BYOK but no key is present, this returns
 * false (callers fall back to the Worker proxy) and emits a one-line warning —
 * never crashes, never logs key material.
 *
 * Shared by the enrichment + consolidation cron pipelines so all callers use
 * identical logic (single source of truth — do not duplicate the parsing).
 *
 * @returns {boolean}
 */
export function isGeminiByok() {
  if (!parsePiByokProviders().has('google')) return false;
  const key = process.env.GEMINI_API_KEY;
  if (typeof key !== 'string' || key.trim() === '') {
    log('ORION_PI_BYOK lists google but GEMINI_API_KEY is empty — falling back to Worker proxy');
    return false;
  }
  return true;
}

/**
 * Initialize the usage reporter from environment variables.
 * Must be called once before any reporting functions are used.
 */
let firebaseUid = null;

export function initUsageReporter() {
  workerBaseUrl = process.env.ANTHROPIC_BASE_URL || null;
  deviceId = process.env.DEVICE_ID || process.env.ANTHROPIC_AUTH_TOKEN || null;
  firebaseUid = process.env.FIREBASE_UID || null;

  if (!workerBaseUrl || !deviceId) {
    workerBaseUrl = null;
    deviceId = null;
    firebaseUid = null;
    log('Disabled -- no ANTHROPIC_BASE_URL or device ID');
    return;
  }

  // Direct API mode check -- no Worker proxy to report to
  if (workerBaseUrl === 'https://api.anthropic.com') {
    workerBaseUrl = null;
    deviceId = null;
    log('Disabled -- direct API mode (no Worker proxy)');
    return;
  }

  // Strip trailing /v1/messages path and trailing slash
  workerBaseUrl = workerBaseUrl.replace(/\/v1\/messages\/?$/, '').replace(/\/$/, '');

  log(`Initialized: ${workerBaseUrl} (device: ${deviceId.slice(0, 8)}...)`);
}

/**
 * Report Anthropic API usage (token counts + cost).
 * Has no caller and must keep none: the Worker's Anthropic text proxy is the
 * sole write path for Anthropic text usage (Invariant 1,
 * docs/architecture/billing-pipeline-invariants.md).
 *
 * @param {object} data - Usage data
 * @param {string} data.model - Model name
 * @param {number} [data.inputTokens] - Input token count
 * @param {number} [data.outputTokens] - Output token count
 * @param {number} [data.cacheCreationTokens] - Cache creation input tokens
 * @param {number} [data.cacheReadTokens] - Cache read input tokens
 * @param {number} [data.costUsd] - Total cost in USD
 * @param {string} [data.requestId] - Request ID for correlation
 */
export async function reportAnthropicUsage(data) {
  if (!workerBaseUrl || !deviceId) return;

  const payload = {
    deviceId,
    firebaseUid: firebaseUid || null,
    model: data.model || 'unknown',
    provider: 'anthropic',
    inputTokens: data.inputTokens || 0,
    outputTokens: data.outputTokens || 0,
    cacheCreationTokens: data.cacheCreationTokens || 0,
    cacheReadTokens: data.cacheReadTokens || 0,
    costUsd: data.costUsd || 0,
    requestId: data.requestId || null,
  };

  await postUsageReport(payload);
}

/**
 * Report media generation usage (image/video).
 * Called after each successful media generation.
 *
 * @param {object} data - Media usage data
 * @param {string} data.mediaType - 'image', 'video', or 'audio'
 * @param {string} [data.model] - Model name (e.g., 'imagen-3', 'veo-2', 'suno-create-music')
 * @param {string} [data.provider] - Provider name (default: 'google')
 * @param {number} [data.count] - Number of items generated (default 1)
 */
export async function reportMediaUsage(data) {
  if (!workerBaseUrl || !deviceId) return;

  const payload = {
    deviceId,
    firebaseUid: firebaseUid || null,
    model: data.model || 'unknown',
    provider: data.provider || 'google',
    inputTokens: 0,
    outputTokens: 0,
    mediaType: data.mediaType,
    mediaCount: data.count || 1,
    durationSeconds: data.durationSeconds || null,
  };

  await postUsageReport(payload);
}

/**
 * Report Pi AI usage (token counts + cost from Pi's streamSimple() result).
 * Called after each completed Pi query.
 *
 * @param {object} data - Pi usage data
 * @param {string} data.model - Model name (e.g., 'gpt-4o', 'gemini-2.5-pro')
 * @param {string} [data.provider] - Provider name (e.g., 'openai', 'google')
 * @param {number} [data.inputTokens] - Input token count (from Pi usage.input)
 * @param {number} [data.outputTokens] - Output token count (from Pi usage.output)
 * @param {number} [data.costUsd] - Total cost in USD (from Pi usage.cost.total)
 * @param {string} [data.requestIdPrefix='pi'] - Request ID prefix used to
 *   distinguish billing channels in the D1 usage table (e.g. 'cron-pi' for
 *   background cron Pi runs vs the default 'pi' for interactive Pi queries).
 *   See `docs/architecture/billing-pipeline-invariants.md` — each billing path MUST
 *   use a distinct prefix so the unique partial index on `request_id` can keep
 *   double-billing impossible.
 */
export async function reportPiUsage(data) {
  if (!workerBaseUrl || !deviceId) return;

  // VAL-004 / Anthropic OAuth: skip usage reporting for Pi subscription-auth
  // providers. These providers bill the user's ChatGPT / Claude account
  // directly, so Orion must never write a Worker billing row for them. This
  // skip is UNCONDITIONAL (independent of the ORION_PI_BYOK list) because the
  // auth mode itself, not a config flag, means Orion never sees the spend.
  const subscriptionAuthProvider =
    data.provider === 'openai-codex' || data.provider === 'anthropic';
  if (subscriptionAuthProvider) {
    const account = data.provider === 'anthropic' ? 'Claude' : 'ChatGPT';
    log(`Skipped usage report — ${data.provider} bills the user ${account} subscription`);
    return;
  }

  // orion-anthropic: skip client reporting for the
  // internal bare-claude transport UNCONDITIONALLY — a property of the
  // provider itself, like the VAL-004 skip above, and NEVER keyed off the
  // ORION_PI_BYOK / ORION_PI_PROXY_PROVIDERS lists (staged in the env at host
  // spawn). In
  // Credits mode the request rides the Worker Anthropic TEXT proxy
  // (ANTHROPIC_BASE_URL), whose server-side SSE metering with the `proxy-`
  // prefix is the SOLE text write path (Invariant 1) — a client report here
  // would double-bill. In BYOK mode the spend is on the user's own Anthropic
  // key and is never Orion-billed (Invariant 5, Claude-BYOK parity). No new
  // request-id prefix exists because no new write path exists.
  if (data.provider === 'orion-anthropic') {
    log('Skipped usage report — orion-anthropic is metered server-side (Credits) or BYOK');
    return;
  }

  // VAL-014: skip usage reporting when the provider being billed is in BYOK
  // mode. BYOK requests bill the user's own provider account directly — Orion
  // never sees that spend, so reporting it to the Worker would be wrong.
  // Per-provider: only skip when THIS provider is in the ORION_PI_BYOK list.
  if (isPiProviderByok(data.provider)) {
    log(`Skipped usage report — ${data.provider} is BYOK`);
    return;
  }

  // Invariant 4b (docs/architecture/billing-pipeline-invariants.md): when
  // this provider routes through the Worker /pi/:provider proxy, metering is
  // SERVER-side (request-id prefix `pi-proxy-`) — a client report here would
  // double-bill. Server-side metering is the sole write path for proxied
  // pooled Pi, mirroring reportAnthropicUsage being disabled for text.
  // (Dynamic import: pi-proxy-config imports isPiProviderByok from this
  // module — the lazy load keeps the cycle out of module init.)
  const { isPiProviderProxied } = await import('./engine/pi-proxy-config.mjs');
  if (isPiProviderProxied(data.provider)) {
    log(`Skipped usage report — ${data.provider} is Worker-proxied (metered server-side)`);
    return;
  }

  const prefix = data.requestIdPrefix || 'pi';

  const payload = {
    deviceId,
    firebaseUid: firebaseUid || null,
    model: data.model || 'unknown',
    provider: data.provider || 'unknown',
    inputTokens: data.inputTokens || 0,
    outputTokens: data.outputTokens || 0,
    costUsd: data.costUsd || 0,
    requestId: `${prefix}-${crypto.randomUUID()}`,
  };

  await postUsageReport(payload);
}

/**
 * POST a usage report to the Worker endpoint.
 * Retries once on 5xx or network error, then drops silently.
 *
 * @param {object} payload - The usage payload to send
 * @param {number} [retryCount=0] - Current retry attempt
 */
async function postUsageReport(payload, retryCount = 0) {
  const url = `${workerBaseUrl}/usage/report`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${deviceId}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      log(`Report failed: ${response.status} ${text.slice(0, 200)}`);

      // Only retry on server errors (5xx), not client errors (4xx)
      if (retryCount === 0 && response.status >= 500) {
        await new Promise(r => setTimeout(r, 1000));
        return postUsageReport(payload, 1);
      }
    }
  } catch (err) {
    log(`Report error: ${err.message}`);

    // Retry once on network/timeout errors
    if (retryCount === 0) {
      await new Promise(r => setTimeout(r, 1000));
      return postUsageReport(payload, 1);
    }
  }
}
