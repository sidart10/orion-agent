/**
 * Pi typed error taxonomy — the single code registry for Pi runtime errors
 * (Spec 7, Task 13 Step 1; mega-plan L1282-1296).
 *
 * DESIGN: this module is a LEAF — it may import only other leaf modules
 * (pi-model-resolver, pi-provider-containment, pi-tool-registration,
 * permissions/run-policy-context). It must NEVER import pi-session /
 * pi-session-host / pi-query-lifecycle (they import IT).
 *
 * THE NINE PLAN CLASSES → stable codes (each emitted error carries a stable
 * `.code` and a user-safe message; credentials are never embedded):
 *
 *  1. Invalid Pi route            → `PI_MODEL_ROUTE_INVALID` (PiModelRouteError,
 *                                   re-exported from pi-model-resolver.mjs).
 *  2. Orion Credits auth failure  → the B4 billing pipeline's Worker codes
 *                                   4002-4007 ARE its stable codes (rendered by
 *                                   query/handle-engine-error.mjs::getBillingErrorMessage;
 *                                   deliberately NOT re-typed here — B4 ordering
 *                                   is a locked banner contract).
 *  3. Anthropic BYOK failure      → `ORION_ANTHROPIC_TRANSPORT_CONFLICT` /
 *                                   `ORION_ANTHROPIC_NO_TRANSPORT` /
 *                                   `ORION_ANTHROPIC_IDENTITY_MISMATCH` /
 *                                   `ORION_ANTHROPIC_MODEL_UNKNOWN`
 *                                   (thrown by engine/pi-model-registry.mjs —
 *                                   heavy module, documented not re-exported)
 *                                   + the BYOK banner via byok-failure.mjs.
 *  4. Pi OAuth failure            → `PI_OAUTH_FAILURE` (PiOAuthError, here).
 *  5. Stale/invalid Pi session    → `PI_SESSION_STALE` (PiSessionStaleError,
 *                                   here — thrown by probePiSession invalid
 *                                   persistence + lifecycle resume failure).
 *  6. Permission denial           → `PI_PERMISSION_DENIED` (PiPermissionDeniedError,
 *                                   here — constructed at the emit boundary from
 *                                   canUseTool deny results; the deny FLOW itself
 *                                   is unchanged).
 *  7. Cancellation                → the query-level `cancelled` event (unchanged)
 *                                   + `PI_COMMAND_CANCELLED` (bash layer,
 *                                   engine/pi-sandbox/bash-wrapper.mjs::PiCommandCancelledError;
 *                                   code constant re-declared here so this leaf
 *                                   never imports the sandbox graph).
 *  8. Missing package context     → `PI_PACKAGE_CONTEXT_MISSING`
 *                                   (PiPackageContextError, here — replaces the
 *                                   host's bare TypeErrors, message text preserved).
 *  9. Provider/network/rate-limit → the `classifyErrorCode` regex buckets
 *                                   `AUTH_ERROR` / `SAFETY_FILTER` / `RATE_LIMIT` /
 *                                   `PROVIDER_ERROR` (moved here from
 *                                   pi-session.mjs) + `EMPTY_QUERY_RESULT`
 *                                   (lifecycle empty-result synthesis).
 *
 * Related codes re-exported for ONE import surface: `CODEX_ROUTE_CONTAINED`
 * (provider containment), `BACKGROUND_RUN_POLICY_UNAVAILABLE` (background
 * authority), the PI_TOOL_REGISTRATION_* family.
 *
 * @module engine/pi-errors
 */

// --- Re-exports: one import surface for the existing typed classes ---------
export { PiModelRouteError } from "./pi-model-resolver.mjs";
export {
  PI_PROVIDER_CONTAINMENT_ERROR_CODE,
  PiProviderContainedError,
} from "./pi-provider-containment.mjs";
export {
  BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE,
  BackgroundRunPolicyUnavailableError,
} from "../permissions/run-policy-context.mjs";

/**
 * Bash-layer cancellation code (class lives in
 * engine/pi-sandbox/bash-wrapper.mjs — not imported here so this module
 * stays a leaf). Kept in sync by pi-errors.spec.ts.
 */
export const PI_COMMAND_CANCELLED = "PI_COMMAND_CANCELLED";

/**
 * The stable Pi error-code registry (Task 13 Step 1). Every code emitted by
 * the Pi runtime's typed classes appears here; billing 4002-4007 stay in the
 * Worker/B4 pipeline (see module doc).
 */
export const PI_ERROR_CODES = Object.freeze({
  PI_MODEL_ROUTE_INVALID: "PI_MODEL_ROUTE_INVALID",
  PI_MODEL_UNRESOLVED: "PI_MODEL_UNRESOLVED",
  PI_OAUTH_FAILURE: "PI_OAUTH_FAILURE",
  PI_SESSION_STALE: "PI_SESSION_STALE",
  PI_PERMISSION_DENIED: "PI_PERMISSION_DENIED",
  PI_PACKAGE_CONTEXT_MISSING: "PI_PACKAGE_CONTEXT_MISSING",
  PI_COMMAND_CANCELLED,
  CODEX_ROUTE_CONTAINED: "CODEX_ROUTE_CONTAINED",
  BACKGROUND_RUN_POLICY_UNAVAILABLE: "BACKGROUND_RUN_POLICY_UNAVAILABLE",
  AUTH_ERROR: "AUTH_ERROR",
  SAFETY_FILTER: "SAFETY_FILTER",
  RATE_LIMIT: "RATE_LIMIT",
  PROVIDER_ERROR: "PROVIDER_ERROR",
  EMPTY_QUERY_RESULT: "EMPTY_QUERY_RESULT",
});

// --- New typed classes (Spec 7 D1 swaps the raw throw sites onto these) ----

/**
 * Pi OAuth failure — the Pi-side auth route (OAuth token refresh/exchange)
 * failed. User-safe: constructors must never embed tokens or headers.
 */
export class PiOAuthError extends Error {
  /**
   * @param {string} message - user-safe description (no credentials)
   * @param {{cause?: unknown, provider?: string|null}} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "PiOAuthError";
    this.code = PI_ERROR_CODES.PI_OAUTH_FAILURE;
    this.provider = options.provider ?? null;
  }
}

/**
 * Unresolved model on an Orion-internal route (Spec 8, F4) — the route names
 * a provider Orion owns (orion-anthropic) but the model registry could not
 * resolve a descriptor for it (transport unregistered flag-off, or an id the
 * pinned catalog does not know). Fail-closed: without this, the fallthrough
 * hands createAgentSession `model: undefined` and pi-coding-agent's
 * findInitialModel silently substitutes another authed provider's default —
 * wrong model AND wrong billing channel. Utility callers catch and fall
 * open to their deterministic pre-network fallbacks.
 */
export class PiModelUnresolvedError extends Error {
  /**
   * @param {string} message - user-safe description (no credentials)
   * @param {{provider?: string|null, modelId?: string|null, cause?: unknown}} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "PiModelUnresolvedError";
    this.code = PI_ERROR_CODES.PI_MODEL_UNRESOLVED;
    this.provider = options.provider ?? null;
    this.modelId = options.modelId ?? null;
  }
}

/**
 * Stale/invalid Pi session — on-disk persistence exists but does not
 * validate as a resumable Pi session (probePiSession), or a resume attempt
 * failed in the lifecycle.
 */
export class PiSessionStaleError extends Error {
  /**
   * @param {string} message
   * @param {{cause?: unknown, conversationId?: string|null}} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "PiSessionStaleError";
    this.code = PI_ERROR_CODES.PI_SESSION_STALE;
    this.conversationId = options.conversationId ?? null;
  }
}

/**
 * Missing package/query context — the host's fail-closed construction
 * asserts (permission context mismatch, missing canUseTool, cwd divergence,
 * policy-identity mismatch, namespace violations). Replaces the host's bare
 * TypeErrors with a typed class; MESSAGE TEXT IS PRESERVED verbatim at each
 * swap site (D1). Extends TypeError so existing instanceof checks hold.
 */
export class PiPackageContextError extends TypeError {
  /**
   * @param {string} message - the preserved host message text
   * @param {{cause?: unknown}} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "PiPackageContextError";
    this.code = PI_ERROR_CODES.PI_PACKAGE_CONTEXT_MISSING;
  }
}

/**
 * Permission denial — constructed at the EMIT boundary from a canUseTool
 * deny result for diagnostics/observability. The deny FLOW itself (deny
 * result returned to the tool pipeline) is unchanged; this class never
 * alters a permission decision.
 */
export class PiPermissionDeniedError extends Error {
  /**
   * @param {string} message - user-safe deny message
   * @param {{toolName?: string|null, cause?: unknown}} [options]
   */
  constructor(message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = "PiPermissionDeniedError";
    this.code = PI_ERROR_CODES.PI_PERMISSION_DENIED;
    this.toolName = options.toolName ?? null;
  }
}

// --- D1 helpers: emit-boundary denial wrap + credential scrub -------------

/**
 * Wrap a canUseTool DENY decision into the typed diagnostics class. The
 * deny FLOW itself is unchanged — this never alters a decision; non-deny
 * inputs return null.
 *
 * @param {string} toolName
 * @param {{behavior?: string, message?: string}|null|undefined} decision
 * @returns {PiPermissionDeniedError|null}
 */
export function permissionDeniedFromDecision(toolName, decision) {
  if (!decision || decision.behavior !== "deny") return null;
  return new PiPermissionDeniedError(
    decision.message || `Tool "${toolName}" was denied`,
    { toolName },
  );
}

/**
 * Credential-exclusion scrub (Task 13 Step 1 + Task 9: "must exclude
 * credentials"). Redacts credentials by KNOWN SHAPE before any text enters an
 * emitted error event or a typed diagnostic. Null-safe passthrough for
 * non-strings.
 *
 * Task 9 decision (shape-based only): we redact provider key prefixes
 * (`sk-…`, Google `AIza…`, xAI `xai-…`), `Bearer …` tokens (this already covers
 * the Credits device-bearer header form `Authorization: Bearer <device-uuid>`),
 * and `key: value` / `key=value` forms for the sensitive env/header names
 * (incl. `ANTHROPIC_AUTH_TOKEN=<device-uuid>`, the Credits device token's env
 * form). We deliberately do NOT redact bare UUIDs — `conversationId` /
 * `requestId` are UUIDs that legitimately appear in error text; the device
 * token is protected at source + Pi's own scrub boundary and by the `Bearer` /
 * `ANTHROPIC_AUTH_TOKEN=` forms here.
 *
 * @param {unknown} text
 * @returns {unknown}
 */
export function scrubCredentialShapes(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{30,}/g, "[redacted-api-key]")
    .replace(/\bxai-[A-Za-z0-9]{16,}/g, "[redacted-api-key]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]")
    .replace(
      /(\b(?:x-api-key|api[_-]?key|anthropic_auth_token|anthropic_api_key)\b\s*[:=]\s*)['"]?[^\s'"]+['"]?/gi,
      "$1[redacted]",
    );
}

/**
 * Task 9: map a typed Pi auth/transport/permission error to a provider-aware,
 * scrubbed, user-facing diagnostic `{ code, message }` — WITHOUT changing the
 * error's `code` or any allow/deny decision. Pure classifier (leaf module):
 * matches known code strings (including the `ORION_ANTHROPIC_*` transport codes
 * declared in pi-model-registry.mjs, matched as literals so this stays a leaf).
 * Returns null for codes with no provider-aware guidance so callers fall back
 * to the existing scrubbed raw message.
 *
 * @param {{code?: string, provider?: string, message?: string}|null|undefined} err
 * @param {{provider?: string|null}} [context]
 * @returns {{code: string, message: string}|null}
 */
export function diagnosticForPiError(err, context = {}) {
  const code = err?.code;
  if (!code) return null;
  const provider = context.provider ?? err?.provider ?? null;
  const who = provider ? `the ${provider} account` : "your account";
  let message;
  switch (code) {
    case PI_ERROR_CODES.PI_OAUTH_FAILURE:
      message = `Sign-in for ${who} did not complete. Reconnect it in Settings and try again.`;
      break;
    case "ORION_ANTHROPIC_NO_TRANSPORT":
      message =
        "Anthropic access is not configured. Connect Anthropic Credits or add your own Anthropic API key in Settings.";
      break;
    case "ORION_ANTHROPIC_TRANSPORT_CONFLICT":
      message =
        "Anthropic has both pooled Credits and a personal API key configured at once. Keep exactly one and remove the other in Settings.";
      break;
    case "ORION_ANTHROPIC_IDENTITY_MISMATCH":
      message =
        "Your Anthropic session no longer matches the signed-in account. Reconnect Anthropic in Settings.";
      break;
    case "ORION_ANTHROPIC_MODEL_UNKNOWN":
      message = "The requested model is not available on this Anthropic plan.";
      break;
    case PI_ERROR_CODES.PI_MODEL_UNRESOLVED:
      message = `No model could be resolved for ${who}. Check the model selection and provider connection.`;
      break;
    case PI_ERROR_CODES.PI_PERMISSION_DENIED:
      message = err?.message || "That action was blocked by your permission settings.";
      break;
    default:
      return null;
  }
  return { code, message: scrubCredentialShapes(message) };
}

// --- classifyErrorCode (moved verbatim from pi-session.mjs, Spec 7 A2) -----

/**
 * Classify an upstream Pi provider error string into one of four coarse
 * buckets. ISS-20260424-001 Tier 1, decision D1.
 *
 * Pi's AssistantMessage type has no structured errorCode field — only the raw
 * errorMessage string surfaces from the provider. We regex-classify here so
 * downstream consumers (heartbeat fallback, analytics, UI branches) get a
 * stable enum they can switch on.
 *
 * Returns null for null / undefined / empty-string inputs so callers can
 * cleanly distinguish "no error" from "unclassified error".
 *
 * @param {string|null|undefined} errorMessage - Raw upstream provider error
 * @returns {string|null} One of AUTH_ERROR / SAFETY_FILTER / RATE_LIMIT /
 *   PROVIDER_ERROR, or null when the input was null / empty.
 */
export function classifyErrorCode(errorMessage) {
  if (!errorMessage) return null;
  const s = String(errorMessage);
  if (!s) return null;
  if (/API key|unauthorized|no auth|invalid.*credential/i.test(s))
    return "AUTH_ERROR";
  if (/safety|blocked|content policy/i.test(s)) return "SAFETY_FILTER";
  if (/quota|rate limit|too many requests/i.test(s)) return "RATE_LIMIT";
  return "PROVIDER_ERROR";
}
