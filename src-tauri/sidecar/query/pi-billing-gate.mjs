/**
 * pi-billing-gate.mjs — Phase 1 interim Pi enforcement gate.
 * (PLAN-billing-enforcement-hardening-2026-07-01 §6)
 *
 * Blocking pre-flight for POOLED-provider Pi queries: asks the Worker
 * (`GET /pi/gate`) for the authoritative balance/subscription decision
 * BEFORE the query starts. Fails CLOSED for pooled providers — a Worker
 * outage blocks pooled Pi usage exactly like it already blocks Claude
 * (which proxies every request). BYOK and non-poolable providers are
 * NEVER gated: Orion has no standing to block a user's own key, and a
 * Worker outage must never brick BYOK.
 *
 * TEMPORARY BY DESIGN: delete per provider once the Phase 2 Worker proxy
 * (`/pi/:provider/*`) covers it — the proxy gates server-side, unskippably.
 *
 * Error contract: throws Error with `.status` + `.body` set so
 * query/handle-engine-error.mjs (B4 billing classifier) emits the
 * canonical 402 error event (FREE_QUOTA_EXCEEDED → 4003, CREDITS_EXHAUSTED
 * → 4005, … — same shape the Claude path produces).
 *
 * Known coverage gap (plan §6 1.4): cron/autopilot Pi runs call
 * piAgentQuery via pi-session.mjs directly and bypass run-pi-engine.mjs —
 * they are NOT gated by Phase 1 (accepted; Phase 2 closes it structurally).
 */

import { log } from "../protocol/emit.mjs";
import { isPiProviderByok } from "../usage-reporter.mjs";
import { isPiProviderProxied } from "../engine/pi-proxy-config.mjs";

/**
 * The TEN pooled providers whose keys are served from /config (worker
 * index.ts `piProviderKeys`). Anything NOT in this set is never gated:
 * that automatically excludes `openai-codex` (ChatGPT OAuth), `ollama`
 * (local), and Pi-`anthropic` (OAuth-subscription-only) per plan §7 2.2.
 * Note: the /config key name for google is `gemini`; the ROUTE provider
 * name (routeModel) is `google` — this set uses route provider names.
 */
export const POOLED_PI_PROVIDERS = new Set([
  "openai",
  "groq",
  "xai",
  "openrouter",
  "mistral",
  "cerebras",
  "deepseek",
  "minimax",
  "google",
  "zai",
]);

/** Bound gate latency; on timeout we fail CLOSED for pooled providers. */
const GATE_TIMEOUT_MS = 8000;

/**
 * Decide whether the gate applies to this provider.
 * Exported for unit tests.
 *
 * @param {string|undefined} provider  route.provider from routeModel()
 * @returns {"pooled"|"byok"|"excluded"|"proxied"} classification
 */
export function classifyPiProviderForGate(provider) {
  const p = typeof provider === "string" ? provider.trim().toLowerCase() : "";
  if (!p || !POOLED_PI_PROVIDERS.has(p)) return "excluded";
  if (isPiProviderByok(p)) return "byok";
  // Phase 2 coverage: the Worker /pi/:provider proxy gates this provider
  // server-side, unskippably — the interim client-side pre-flight is
  // redundant latency. This is the plan's "delete the Phase 1 gate per
  // provider once its Phase 2 proxy is confirmed" (§12), enacted per
  // provider by the same rollout signal that flips the baseUrl.
  if (isPiProviderProxied(p)) return "proxied";
  return "pooled";
}

/**
 * Blocking pre-flight billing gate for pooled-provider Pi queries.
 * Resolves (returning a small telemetry object) when the query may start;
 * THROWS a 402/503-shaped error when it must not.
 *
 * @param {object} route            routeModel(model) result ({ provider, … })
 * @param {object} [opts]
 * @param {typeof fetch} [opts.fetchImpl]  injectable for tests
 * @returns {Promise<{gated: boolean, reason?: string}>}
 */
export async function assertPiBillingGate(route, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;

  const classification = classifyPiProviderForGate(route?.provider);
  if (classification !== "pooled") {
    return { gated: false, reason: classification };
  }

  const proxyUrl = (process.env.ORION_PROXY_URL || "").trim();
  if (!proxyUrl) {
    // Local-first standalone mode: no hosted billing proxy configured.
    return { gated: false, reason: "local-standalone" };
  }
  const deviceId = process.env.ORION_DEVICE_ID;
  if (!deviceId) {
    return { gated: false, reason: "no-device-id" };
  }

  let resp;
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), GATE_TIMEOUT_MS);
    try {
      resp = await fetchImpl(`${proxyUrl}/pi/gate`, {
        headers: {
          Authorization: `Bearer ${deviceId}`,
          "X-Orion-Device-ID": deviceId,
        },
        signal: ac.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    // FAIL CLOSED for pooled providers (plan §6 1.2). BYOK never reaches here.
    log(
      `[pi-gate] Billing gate unreachable for pooled ${route.provider} — failing closed: ${err?.message || err}`,
    );
    const e = new Error(
      '{"error":{"type":"billing_error","code":"BALANCE_UNKNOWN","message":"Unable to verify credit balance — pooled-model usage is paused until the billing service is reachable."}}',
    );
    e.status = 503;
    throw e;
  }

  if (resp.ok) {
    return { gated: true, reason: "allowed" };
  }

  // Denials (402) and hard failures (503 BALANCE_UNKNOWN, 401) propagate as
  // a thrown error carrying the Worker body — handle-engine-error.mjs's B4
  // classifier extracts the code and emits the canonical billing event.
  const bodyText = await resp.text().catch(() => "");
  log(
    `[pi-gate] Blocked pooled ${route.provider} query: HTTP ${resp.status} ${bodyText.slice(0, 200)}`,
  );
  const e = new Error(bodyText || `Billing gate returned HTTP ${resp.status}`);
  e.status = resp.status;
  e.body = bodyText;
  throw e;
}
