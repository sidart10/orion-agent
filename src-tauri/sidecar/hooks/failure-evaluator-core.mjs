/**
 * failure-evaluator-core — pure PostToolUseFailure-evaluation logic
 * (Spec 6 C1, brief M21 / mega-plan L1033-1041).
 *
 * Deterministic guards + verbatim prompt + verdict parsing; the MODEL leg
 * rides ONE injected `complete` callback (bound by
 * hooks/trusted-evaluator-service.mjs to runPiCompletion — all profiles
 * 'none', cannot re-trigger a hook). Null callback ⇒ guards run, fail OPEN.
 */

import { parseEvaluatorJson } from './capture-evaluator-core.mjs';

export const FAILURE_EVALUATOR_TIMEOUT_MS = 8000; // 2s margin inside the 10s hook timeout

/** Build the evaluation prompt (verbatim from the legacy subprocess). */
export function buildFailureEvaluationPrompt(input) {
  return `You evaluate whether a tool failure reveals a pattern worth remembering. Most errors are transient.\n\nInput: ${JSON.stringify(input)}\n\nFlag ONLY errors indicating: (1) SYSTEMATIC issue — wrong API, missing dep, architectural mismatch; (2) REPEATING pattern — wrong path convention, mismatched types; (3) CONFIGURATION problem — permission issue, missing env var.\n\nDo NOT flag: network timeouts, file not found for user paths, syntax errors, user interrupts (is_interrupt: true).\n\nIf transient: {"ok": true}\nIf worth remembering: {"ok": false, "reason": "This error pattern is worth noting: [tool] failed because [cause]. Consider using the para tool's learn_preference operation to record this for future sessions."}`;
}

/**
 * Evaluate a PostToolUseFailure payload.
 *
 * @param {object} input - SDK PostToolUseFailure hook payload shape
 * @param {{
 *   complete?: ((prompt: string, opts: { timeoutMs: number }) => Promise<string>)|null,
 *   log?: (msg: string) => void,
 * }} [deps]
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function evaluateFailureSignals(input, deps = {}) {
  if (!input || typeof input !== 'object') return { ok: true };

  // Skip user interrupts (both field spellings).
  if (input.is_interrupt || input.isInterrupt) return { ok: true };

  const complete = deps.complete;
  if (typeof complete !== 'function') return { ok: true };

  try {
    const text = await complete(buildFailureEvaluationPrompt(input), {
      timeoutMs: FAILURE_EVALUATOR_TIMEOUT_MS,
    });
    return parseEvaluatorJson(text);
  } catch (err) {
    deps.log?.(`[failure-evaluator] completion failed (fail open): ${err?.message}`);
    return { ok: true };
  }
}
