/**
 * BYOK credential-failure detection (VAL-031).
 *
 * When a query fails with an auth (401 / 403 / invalid-key) or quota
 * (quota-exceeded / rate-limit) error AND the failing provider was in BYOK
 * (bring-your-own-key) mode, the sidecar emits a `byokCredentialFailure` IPC
 * event so the frontend can offer a one-click "use Orion Credits for the rest
 * of this session" fallback.
 *
 * This module is the single source of truth for that classification — it is
 * imported by BOTH the orchestrator error path (`query/handle-engine-error.mjs`)
 * and the Pi provider error path (`engine/pi-query-lifecycle.mjs`). Keeping the
 * predicate here means the two call paths never drift.
 *
 * Spec 9 note — TWO Claude transports reach this module, and they are NOT
 * interchangeable (see docs/adr/ADR-008-pi-only-runtime.md):
 *
 *   - `orion-anthropic` — the INTERNAL transport (Orion Credits pooled-key
 *     Worker proxy, or Anthropic BYOK). Every bare `claude-*` id resolves here.
 *     BYOK-ness is the `ANTHROPIC_API_KEY`-without-`ANTHROPIC_BASE_URL` env
 *     signature, NOT membership in `ORION_PI_BYOK`.
 *   - `anthropic` — Pi's built-in provider, the Claude-subscription OAuth
 *     route. No Orion-held key; never emits a BYOK banner.
 *
 * Since Spec 9 every query runs on Pi, so `engine: 'pi'` is the live path;
 * `engine: 'claude'` survives only as the pre-route-resolution default in
 * handle-engine-error.mjs (a throw before the route is known), where the same
 * Anthropic env signature is the only signal available.
 *
 * IMPORTANT: this module classifies ONLY. It never auto-falls-back — per the
 * AI-WITH-YOU gate, the user owns the decision. The banner the event drives is
 * the user-owned seam.
 */

import { isPiProviderByok } from "../usage-reporter.mjs";

/**
 * The INTERNAL Claude transport slug — Orion Credits (pooled-key Worker proxy)
 * or Anthropic BYOK. Every bare `claude-*` id resolves here under Spec 9.
 * Never user-selectable and never a member of `ORION_PI_BYOK`.
 */
const ORION_ANTHROPIC_PROVIDER = "orion-anthropic";

/**
 * The Anthropic CREDENTIAL-store slug (`credentials::KNOWN_PROVIDERS`). This is
 * the vocabulary the emitted event speaks: the frontend banner labels it and
 * `credentials_session_fallback` validates against it. It is ALSO the Pi
 * built-in provider name for the Claude-subscription OAuth route — the two
 * meanings are disambiguated by which side of the wire the string is on.
 */
const ANTHROPIC_CREDENTIAL_SLUG = "anthropic";

/**
 * Is the internal Claude transport (`orion-anthropic`) currently in BYOK /
 * DirectApi mode?
 *
 * The VAL-011 DirectApi signature: `ANTHROPIC_API_KEY` is set and
 * `ANTHROPIC_BASE_URL` is NOT (the Worker proxy is unreachable). When Anthropic
 * routes through Orion Credits, `configure_sidecar_env` sets `ANTHROPIC_BASE_URL`
 * + `ANTHROPIC_AUTH_TOKEN` and does NOT set `ANTHROPIC_API_KEY`.
 *
 * This is the SAME env signature `engine/pi-model-registry.mjs` reads to build
 * the `orion-anthropic` transport and `pi-session-host.mjs::derivePiTransport
 * Descriptor` reads to label it `'byok'` vs `'credits'`. Kept as a local leaf
 * predicate rather than an import: byok-failure.mjs is imported by BOTH engine
 * error paths and must not pull in the Pi host module graph (pi-session-host
 * itself only reaches pi-query-lifecycle via a dynamic import to break that
 * exact cycle).
 *
 * @param {Record<string, string|undefined>} [env=process.env]
 * @returns {boolean}
 */
export function isAnthropicByok(env = process.env) {
  const apiKey = env?.ANTHROPIC_API_KEY;
  const baseUrl = env?.ANTHROPIC_BASE_URL;
  const hasKey = typeof apiKey === "string" && apiKey.trim().length > 0;
  const hasBaseUrl = typeof baseUrl === "string" && baseUrl.trim().length > 0;
  return hasKey && !hasBaseUrl;
}

/**
 * Classify an error string / object as an auth or quota failure.
 *
 * Returns:
 *   - `'auth'`  — 401 / 403 / invalid-key / unauthorized
 *   - `'quota'` — quota-exceeded / rate-limit / 429 / too-many-requests
 *   - `null`    — anything else (network, timeout, generic provider error, …)
 *
 * @param {unknown} err - An Error, a string, or any value with a `.message`.
 * @param {string|number|null} [statusCode] - Optional explicit HTTP status.
 * @returns {'auth'|'quota'|null}
 */
export function classifyCredentialFailure(err, statusCode = null) {
  // Collect every text fragment that may carry the upstream error signal.
  const parts = [];
  if (typeof err === "string") {
    parts.push(err);
  } else if (err && typeof err === "object") {
    if (typeof err.message === "string") parts.push(err.message);
    if (typeof err.body === "string") parts.push(err.body);
    if (typeof err.errorMessage === "string") parts.push(err.errorMessage);
    if (typeof err.upstreamErrorMessage === "string")
      parts.push(err.upstreamErrorMessage);
    if (Array.isArray(err.sdkErrors)) parts.push(err.sdkErrors.join(" "));
  } else if (err != null) {
    parts.push(String(err));
  }
  const text = parts.join(" ");

  // Resolve an explicit numeric status from the error object or the param.
  const numStatus =
    typeof statusCode === "number"
      ? statusCode
      : typeof statusCode === "string" && /^\d+$/.test(statusCode)
        ? Number(statusCode)
        : typeof err === "object" && err && typeof err.status === "number"
          ? err.status
          : null;

  // Quota / rate-limit takes precedence — a 429 with "rate limit" wording must
  // not be mis-bucketed as auth.
  const isQuota =
    numStatus === 429 ||
    /\b429\b/.test(text) ||
    /quota[ _-]?exceeded/i.test(text) ||
    /\bquota\b/i.test(text) ||
    /rate[ _-]?limit/i.test(text) ||
    /too many requests/i.test(text) ||
    /insufficient[_ ]?quota/i.test(text) ||
    /resource[_ ]?exhausted/i.test(text);
  if (isQuota) return "quota";

  const isAuth =
    numStatus === 401 ||
    numStatus === 403 ||
    /\b401\b/.test(text) ||
    /\b403\b/.test(text) ||
    /status 401/i.test(text) ||
    /status 403/i.test(text) ||
    /unauthorized/i.test(text) ||
    /forbidden/i.test(text) ||
    /invalid[ _-]?api[ _-]?key/i.test(text) ||
    /invalid[ _-]?x?[ -]?api[ -]?key/i.test(text) ||
    /\bAUTH_ERROR\b/.test(text) ||
    /authentication[ _-]?(failed|error|required)/i.test(text) ||
    /invalid.*credential/i.test(text) ||
    /\bapi key\b/i.test(text);
  if (isAuth) return "auth";

  return null;
}

/**
 * Decide whether a failed query should emit a `byokCredentialFailure` event.
 *
 * Returns a `{ provider, reason }` payload when BOTH hold:
 *   1. the error classifies as `auth` or `quota`, AND
 *   2. the failing provider was in BYOK mode.
 * Returns `null` otherwise — caller emits nothing extra.
 *
 * The returned `provider` is always a CREDENTIAL slug (what the banner and
 * `credentials_session_fallback` understand), which is not always the routed
 * transport name — `orion-anthropic` reports as `anthropic`.
 *
 * @param {object} args
 * @param {'claude'|'pi'} args.engine - Which engine raised the error.
 * @param {string|null} [args.provider] - Routed provider slug (required for
 *   engine='pi'). May be a Pi provider, or the internal `orion-anthropic`
 *   transport that every bare `claude-*` id resolves to.
 * @param {unknown} args.error - The error to classify.
 * @param {string|number|null} [args.statusCode] - Optional explicit HTTP status.
 * @param {Record<string, string|undefined>} [args.env=process.env] - Env (overridable for tests).
 * @returns {{provider: string, reason: 'auth'|'quota'}|null}
 */
export function detectByokCredentialFailure({
  engine,
  provider = null,
  error,
  statusCode = null,
  env = process.env,
}) {
  const reason = classifyCredentialFailure(error, statusCode);
  if (reason === null) return null;

  if (engine === "claude") {
    if (!isAnthropicByok(env)) return null;
    return { provider: "anthropic", reason };
  }

  if (engine === "pi") {
    if (typeof provider !== "string" || !provider) return null;

    // ── The INTERNAL Claude transport (Credits / BYOK via the pooled-key
    // Worker proxy). Spec 9 rewrites every bare `claude-*` id to provider
    // 'orion-anthropic' (engine/pi-model-resolver.mjs), so this — not the
    // engine==='claude' branch — is where an Anthropic BYOK failure now
    // lands.
    //
    // It must NOT be tested against ORION_PI_BYOK: that list holds Pi
    // provider slugs only, and Anthropic is excluded from it BY CONSTRUCTION
    // (src-tauri/src/sidecar/config.rs::PI_PROVIDER_ENV, guarded by the
    // `pi_provider_env_maps_google_to_gemini_api_key` test). Checking it here
    // is unsatisfiable, which is exactly how the banner regressed.
    //
    // Reported under the 'anthropic' CREDENTIAL slug, not the transport name:
    // the banner's one-click action calls `credentials_session_fallback(
    // provider)`, which validates against credentials::KNOWN_PROVIDERS — that
    // set has 'anthropic' and no 'orion-anthropic'. Emitting the transport
    // name would render a banner whose button throws UnknownProvider.
    if (provider === ORION_ANTHROPIC_PROVIDER) {
      if (!isAnthropicByok(env)) return null;
      return { provider: ANTHROPIC_CREDENTIAL_SLUG, reason };
    }

    // ── Pi's built-in 'anthropic' provider is the OTHER Claude transport: the
    // Claude-subscription OAuth route (ADR-008 / D2). Both transports are
    // deliberately retained and must stay distinct — do NOT collapse them.
    //
    // Deliberately silent. It holds no Orion-managed key (pi-providers.mjs
    // excludes 'anthropic' from PROVIDER_ENV_MAP — it authenticates from the
    // file-backed OAuth credential in AuthStorage), so there is no BYOK key
    // to blame; and the session-fallback the banner offers only un-stages the
    // orion-anthropic BYOK key, leaving an explicit `anthropic/<id>` request
    // still routed to OAuth. Offering "use Orion Credits" here would be a
    // dead affordance — the user must re-auth or pick another model instead.
    if (provider === ANTHROPIC_CREDENTIAL_SLUG) return null;

    // The Pi BYOK set lives in ORION_PI_BYOK; isPiProviderByok re-reads env.
    if (!isPiProviderByok(provider)) return null;
    return { provider, reason };
  }

  return null;
}

/**
 * Emit a `byokCredentialFailure` IPC event when the failure qualifies.
 *
 * Convenience wrapper used by the two engine error paths: classify, and if it
 * qualifies, call `emit` with the camelCase event. The emit is wrapped so a
 * downstream emit error never masks the original query failure.
 *
 * @param {(event: object) => void} emit - The IPC emit function.
 * @param {object} args - Same shape as {@link detectByokCredentialFailure}.
 * @param {(msg: string) => void} [log] - Optional logger for non-fatal emit errors.
 * @returns {{provider: string, reason: 'auth'|'quota'}|null} The payload, or null.
 */
export function maybeEmitByokCredentialFailure(emit, args, log) {
  let payload = null;
  try {
    payload = detectByokCredentialFailure(args);
  } catch {
    // Classification must never throw into the caller's catch block.
    return null;
  }
  if (!payload) return null;
  try {
    emit({
      type: "byokCredentialFailure",
      provider: payload.provider,
      reason: payload.reason,
    });
  } catch (emitErr) {
    log?.(
      `[byok] byokCredentialFailure emit failed (non-fatal): ${emitErr?.message ?? emitErr}`,
    );
  }
  return payload;
}
