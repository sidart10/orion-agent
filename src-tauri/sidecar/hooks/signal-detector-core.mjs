/**
 * signal-detector-core — the MODEL leg of passive signal extraction
 * (Spec 6 C1, brief M21).
 *
 * The legacy wrapper's raw `/v1/messages` fetch moves here as ONE injected
 * `complete` callback (bound by hooks/trusted-evaluator-service.mjs to
 * runPiCompletion). Deterministic extraction stays in the wrapper module
 * (it has no transport) and remains the fallback on every failure path.
 */

export const SIGNAL_EXTRACTION_TIMEOUT_MS = 2500;

/** The verbatim extraction instruction from the legacy fetch body. */
export function buildSignalExtractionPrompt(prompt) {
  return (
    'Extract durable user ideas and notable entity mentions from this prompt. ' +
    "Preserve the user's exact phrasing for ideas. Skip operational commands, " +
    'vague chatter, and non-notable one-offs. Return JSON only: ' +
    '{"ideas":["exact quote"],"entities":[{"name":"Name","context":"why it matters"}]}.\n\n' +
    prompt
  );
}

/**
 * Model-backed signal extraction via the injected completion callback.
 *
 * @param {string} prompt
 * @param {{
 *   complete?: ((prompt: string, opts: { timeoutMs: number }) => Promise<string>)|null,
 *   fallback: (prompt: string) => { ideas: string[], entities: Array<{name: string, context: string}> },
 *   normalize: (parsed: unknown) => { ideas: string[], entities: Array<{name: string, context: string}> },
 * }} deps
 */
export async function extractSignalsViaComplete(prompt, deps) {
  const { complete, fallback, normalize } = deps;
  if (typeof complete !== 'function') return fallback(prompt);
  try {
    const text = await complete(buildSignalExtractionPrompt(prompt), {
      timeoutMs: SIGNAL_EXTRACTION_TIMEOUT_MS,
    });
    const parsed = JSON.parse(String(text ?? ''));
    return normalize(parsed);
  } catch {
    return fallback(prompt);
  }
}
