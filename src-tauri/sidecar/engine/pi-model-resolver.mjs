/**
 * Pi Model Resolver — fail-closed Pi-only routing.
 *
 * Every model string must resolve to a Pi route or throw. There is NO silent
 * Claude-SDK fallback here — that is the point: "absent = default;
 * present-but-garbage = loud typed error".
 *
 *   - missing / non-string / empty  -> DEFAULT_MODEL (orion-anthropic)
 *   - trailing '[1m]'               -> stripped, wants1M: true; THROWS when
 *     the claude id is not in ORION_ANTHROPIC_1M_CAPABLE_IDS (fail closed —
 *     never send context-1m to a non-1M model)
 *   - 'claude' / 'claude-*'         -> provider 'orion-anthropic'
 *   - 'pi:provider/model'           -> Pi passthrough; malformed 'pi:' throws
 *   - 'provider/model' (known)      -> Pi passthrough
 *   - anything else                 -> PiModelRouteError (PI_MODEL_ROUTE_INVALID)
 *
 * The resolver OWNS the '[1m]' strip: only the interactive path
 * (query/build-query-context.mjs) pre-strips the suffix before routing —
 * cron, autopilot, ccw-subquery, and memory-distillation pass the raw id
 * straight to routeModel. Double-stripping is a harmless no-op on an
 * already-bare id; the interactive caller rehydrates route.wants1M from its
 * own parse (see build-query-context.mjs).
 *
 * `wants1M` is CONSUMED only on the 'orion-anthropic' path (descriptor clone
 * + anthropic-beta header, see pi-session.mjs); on every other provider it is
 * carried-but-inert so the route shape stays stable for destructurers.
 *
 * Bare `claude-*` deliberately routes to the INTERNAL 'orion-anthropic'
 * provider, never to Pi's built-in 'anthropic' provider: 'anthropic/...' is
 * the explicit Claude-subscription OAuth route (D2) with its own credential
 * store and billing semantics, and the two account routes must never mix.
 *
 * @module engine/pi-model-resolver
 */

import {
  ENGINE_PI,
  PI_PROVIDERS,
  DEFAULT_MODEL,
  ORION_ANTHROPIC_1M_CAPABLE_IDS,
} from '../config/constants.mjs';

/** Suffix that requests the 1M-token context variant of a Claude model. */
const CONTEXT_1M_SUFFIX = '[1m]';

/**
 * Typed fail-closed routing error. `code` is stable for programmatic
 * classification; `model` carries the offending input for diagnostics.
 */
export class PiModelRouteError extends Error {
  /**
   * @param {string} message
   * @param {unknown} model - The original (unmodified) input model string.
   */
  constructor(message, model) {
    super(message);
    this.name = 'PiModelRouteError';
    this.code = 'PI_MODEL_ROUTE_INVALID';
    this.model = model;
  }
}

/**
 * Fail closed when '[1m]' is requested on a claude id outside the 1M-capable
 * allowlist (verify finding 2): a non-capable model (e.g. claude-haiku-4-5-*,
 * bundled 200K without compat.forceAdaptiveThinking) would get a clone whose
 * model-owned `anthropic-beta` header CLOBBERS pi-ai's interleaved-thinking
 * beta on the API-key branch, send context-1m-2025-08-07 to a 200K model,
 * and report a 1M gauge against 200K wire reality.
 *
 * @param {string} modelId - Suffix-stripped claude id.
 * @param {boolean} wants1M
 * @param {unknown} originalInput - The raw input for the error payload.
 */
function assert1mCapable(modelId, wants1M, originalInput) {
  if (wants1M && !ORION_ANTHROPIC_1M_CAPABLE_IDS.has(modelId)) {
    throw new PiModelRouteError(
      `Model ${modelId} does not support the [1m] context variant ` +
        `(not 1M-capable per the pinned pi-ai catalog)`,
      originalInput,
    );
  }
}

/**
 * Parse a 'provider/model' string on the FIRST slash (same semantics as
 * model-router.mjs::parseProviderModel — embedded slashes stay in modelId).
 *
 * @param {string} str
 * @returns {{ provider: string, modelId: string } | null}
 */
function parseProviderModel(str) {
  const slashIdx = str.indexOf('/');
  if (slashIdx <= 0 || slashIdx === str.length - 1) {
    return null;
  }
  return {
    provider: str.slice(0, slashIdx),
    modelId: str.slice(slashIdx + 1),
  };
}

/**
 * Runtime-neutral preflight predicate for query-context assembly.
 *
 * Returns true when the model string resolves to a Pi route. It is
 * intentionally non-throwing so shared setup can branch without changing the
 * later fail-closed routing path. Every query runs on Pi, so this is simply
 * "does this string resolve?" — true for any routable model, false for an
 * unroutable one.
 *
 * @param {string|null|undefined} modelString
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {boolean}
 */
export function usesPiRuntimeForQuery(modelString, env = process.env) {
  try {
    resolvePiModelRoute(modelString, env);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a model string to a Pi-only route. Fail-closed: throws
 * PiModelRouteError for any present-but-unroutable input.
 *
 * @param {string|null|undefined} modelString - Raw model id (may carry '[1m]').
 * @param {NodeJS.ProcessEnv} [env=process.env] - Injectable env (test seam;
 *   currently unused by the resolution rules themselves, accepted for
 *   signature parity with routeModel's flag wiring).
 * @returns {{ engine: 'pi', provider: string, modelId: string, wants1M: boolean }}
 * @throws {PiModelRouteError}
 */
// eslint-disable-next-line no-unused-vars
export function resolvePiModelRoute(modelString, env = process.env) {
  // Absent = default. Every other runtime caller defaults BEFORE routing
  // (`options?.model || DEFAULT_MODEL`, cron's 3-level precedence); only
  // memory-distillation passes raw undefined — its sweep must not crash.
  if (!modelString || typeof modelString !== 'string' || modelString.trim() === '') {
    return {
      engine: ENGINE_PI,
      provider: 'orion-anthropic',
      modelId: DEFAULT_MODEL,
      wants1M: false,
    };
  }

  let trimmed = modelString.trim();

  // Strip exactly ONE trailing '[1m]' suffix. The suffix is a UI/settings
  // identity — it must never reach a provider model id on the wire.
  let wants1M = false;
  if (trimmed.endsWith(CONTEXT_1M_SUFFIX)) {
    trimmed = trimmed.slice(0, -CONTEXT_1M_SUFFIX.length);
    wants1M = true;
  }

  // Bare Claude ids -> internal orion-anthropic provider (never 'anthropic').
  if (trimmed === 'claude') {
    return { engine: ENGINE_PI, provider: 'orion-anthropic', modelId: DEFAULT_MODEL, wants1M };
  }
  if (trimmed.startsWith('claude-')) {
    assert1mCapable(trimmed, wants1M, modelString);
    return { engine: ENGINE_PI, provider: 'orion-anthropic', modelId: trimmed, wants1M };
  }

  // Explicit 'pi:' prefix — parseable or LOUD (the dual-engine router's
  // silent SDK fallback for malformed 'pi:' strings is exactly the failure
  // mode this resolver exists to kill).
  if (trimmed.startsWith('pi:')) {
    const parsed = parseProviderModel(trimmed.slice(3));
    if (!parsed) {
      throw new PiModelRouteError(
        `Unroutable Pi model string (malformed 'pi:' prefix): ${JSON.stringify(modelString)}`,
        modelString,
      );
    }
    return { engine: ENGINE_PI, provider: parsed.provider, modelId: parsed.modelId, wants1M };
  }

  // 'provider/model' with a known Pi provider. 'orion-anthropic' is accepted
  // on input so already-routed strings are idempotent on re-entry; it is
  // deliberately NOT a member of PI_PROVIDERS (not user-selectable).
  const parsed = parseProviderModel(trimmed);
  if (parsed && (PI_PROVIDERS.has(parsed.provider) || parsed.provider === 'orion-anthropic')) {
    if (parsed.provider === 'orion-anthropic') {
      assert1mCapable(parsed.modelId, wants1M, modelString);
    }
    return { engine: ENGINE_PI, provider: parsed.provider, modelId: parsed.modelId, wants1M };
  }

  throw new PiModelRouteError(
    `Unroutable model string: ${JSON.stringify(modelString)} ` +
      `(unknown provider or bare non-Claude id)`,
    modelString,
  );
}
